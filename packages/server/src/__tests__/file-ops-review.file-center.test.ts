import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot, ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra round 3 · #4: batch AI rename / move goes through the Track 0 review state (ReviewDiffItem + per-hunk
 * accept / reject) instead of pasted JSON and direct title patches. A proposal writes nothing; each accepted hunk
 * is applied server-side after a stale check; rejected hunks never touch the doc.
 */
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-fileops-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.server.prependListener("request", (req: IncomingMessage) => {
    const ip = req.headers["x-test-lan-ip"];
    delete (req.socket as unknown as Record<string, unknown>).remoteAddress;
    if (typeof ip === "string") Object.defineProperty(req.socket, "remoteAddress", { value: ip, configurable: true });
  });
});

afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function createDoc(title: string, extra: Record<string, unknown> = {}): string {
  const out = invokeRegisteredTool(srv.store, { tool: "create_doc", args: { title, kind: "doc", content: title, ...extra } });
  expect(out.ok).toBe(true);
  return (out.data as { doc: { id: string } }).doc.id;
}

function createFolder(title: string, parentId: string | null = null): string {
  const id = `fld_${Math.random().toString(36).slice(2, 8)}`;
  srv.store.mutate("test_folder", (snap) => {
    const now = Date.now();
    snap.docs.push({
      id, title, kind: "folder", content: "", ownerId: snap.me.id, visibility: "private", grants: [],
      parentId, createdAt: now, updatedAt: now,
    } as never);
  });
  return id;
}

async function createBot(): Promise<Bot> {
  const res = await fetch(`${srv.baseUrl}/api/bots`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "整理 Bot", title: "Tidy", engine: "claude", model: "claude-sonnet-4-5" }),
  });
  return ((await res.json()) as { bot: Bot }).bot;
}

const doc = (id: string) => srv.store.getSnapshot().docs.find((d) => d.id === id)!;

async function decide(reviewId: string, hunkId: string, decision: "accept" | "reject", headers: Record<string, string> = {}) {
  const res = await fetch(`${srv.baseUrl}/api/reviews/${reviewId}/hunks/${encodeURIComponent(hunkId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ decision }),
  });
  return { status: res.status, json: (await res.json()) as { ok: boolean; code?: string; review?: ReviewDiffItem } };
}

describe("file-center · AI rename / move through the Track 0 review flow", () => {
  it("a bot proposal creates a pending file_ops review with validated hunks and writes nothing", async () => {
    const bot = await createBot();
    const a = createDoc("合同 副本.pdf");
    const b = createDoc("发票.pdf");
    const folder = createFolder("财务");
    const out = invokeRegisteredTool(srv.store, {
      tool: "propose_file_ops",
      botId: bot.id,
      threadId: bot.dmThreadId,
      args: {
        ops: [
          { docId: a, newTitle: "合同.pdf" },
          { docId: b, newParentId: folder },
          { docId: a, newTitle: "../etc/passwd" },
          { docId: "doc_unknown", newTitle: "x" },
        ],
      },
    });
    expect(out.ok).toBe(true);
    const data = out.data as { review: ReviewDiffItem; rejected: Array<{ docId: string; reason: string }> };
    expect(data.review.kind).toBe("file_ops");
    expect(data.review.status).toBe("pending");
    expect(data.review.botId).toBe(bot.id);
    expect(data.review.hunks?.map((h) => [h.before, h.after, h.status])).toEqual([
      ["合同 副本.pdf", "合同.pdf", "pending"],
      ["/发票.pdf", "/财务/发票.pdf", "pending"],
    ]);
    expect(data.rejected.map((r) => r.docId)).toEqual([a, "doc_unknown"]);
    expect(srv.store.getSnapshot().reviewDiffs.some((r) => r.id === data.review.id)).toBe(true);
    expect(doc(a).title).toBe("合同 副本.pdf");
    expect(doc(b).parentId ?? null).toBeNull();
  });

  it("accepting applies only that hunk; rejecting leaves the doc untouched; the review ends partial", async () => {
    const a = createDoc("报价 (2).xlsx");
    const b = createDoc("草稿.md");
    const folder = createFolder("归档");
    const res = await fetch(`${srv.baseUrl}/api/reviews/file-ops`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops: [{ docId: a, newTitle: "报价.xlsx" }, { docId: b, newParentId: folder }] }),
    });
    const { review } = (await res.json()) as { review: ReviewDiffItem };
    const [h1, h2] = review.hunks!;
    const acc = await decide(review.id, h1!.id, "accept");
    expect(acc.status).toBe(200);
    expect(doc(a).title).toBe("报价.xlsx");
    const rej = await decide(review.id, h2!.id, "reject");
    expect(rej.status).toBe(200);
    expect(doc(b).parentId ?? null).toBeNull();
    expect(rej.json.review?.status).toBe("partial");
  });

  it("a hunk whose doc changed after the proposal is DIFF_STALE and writes nothing", async () => {
    const a = createDoc("旧名.txt");
    const res = await fetch(`${srv.baseUrl}/api/reviews/file-ops`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops: [{ docId: a, newTitle: "新名.txt" }] }),
    });
    const { review } = (await res.json()) as { review: ReviewDiffItem };
    srv.store.mutate("test_rename", (snap) => {
      snap.docs.find((d) => d.id === a)!.title = "别人改的.txt";
    });
    const out = await decide(review.id, review.hunks![0]!.id, "accept");
    expect(out.status).toBe(409);
    expect(out.json.code).toBe("DIFF_STALE");
    expect(doc(a).title).toBe("别人改的.txt");
  });

  it("refuses moves into the doc itself, a descendant, or a non-folder", async () => {
    const parent = createFolder("项目");
    const child = createFolder("子目录", parent);
    const plain = createDoc("普通.md");
    const out = invokeRegisteredTool(srv.store, {
      tool: "propose_file_ops",
      args: { ops: [{ docId: parent, newParentId: child }, { docId: parent, newParentId: parent }, { docId: child, newParentId: plain }] },
    });
    const data = out.data as { review: ReviewDiffItem | null; rejected: unknown[] };
    expect(data.review).toBeNull();
    expect(data.rejected).toHaveLength(3);
  });

  it("an unpaired LAN caller can neither propose nor decide", async () => {
    const a = createDoc("x.txt");
    const res = await fetch(`${srv.baseUrl}/api/reviews/file-ops`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-lan-ip": "192.168.1.50" },
      body: JSON.stringify({ ops: [{ docId: a, newTitle: "y.txt" }] }),
    });
    expect(res.status).toBe(401);
    expect(doc(a).title).toBe("x.txt");
    const own = await fetch(`${srv.baseUrl}/api/reviews/file-ops`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops: [{ docId: a, newTitle: "y.txt" }] }),
    });
    const { review } = (await own.json()) as { review: ReviewDiffItem };
    const lan = await decide(review.id, review.hunks![0]!.id, "accept", { "x-test-lan-ip": "192.168.1.50" });
    expect(lan.status).toBe(401);
    expect(doc(a).title).toBe("x.txt");
  });
});
