import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra closing #4 — batch rename / move authorises sources AND targets for the caller:
 *  - proposal: every source doc (and target folder) must be readable by the proposing actor, else that op is
 *    rejected and never becomes a hunk;
 *  - accept: source write, target-folder write and the project content policy of source and target, checked again
 *    inside the commit; a denied accept leaves title, parent, content and the hunk state untouched.
 */
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fo-authz-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function addBot(id: string, read: boolean, write: boolean): Record<string, string> {
  srv.store.mutate("bot", (snap) => {
    snap.bots = snap.bots.filter((b) => b.id !== id);
    snap.bots.push({
      id, name: id, ownerId: snap.me.id, dmThreadId: `th_${id}`, busy: false, skillIds: [], createdAt: Date.now(),
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: write, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    } as never);
  });
  return { [MCP_SESSION_HEADER]: issueMcpSessionToken(id, "") };
}

function addDoc(over: Record<string, unknown>): string {
  const id = (over.id as string) ?? `d_${Math.random().toString(36).slice(2, 8)}`;
  srv.store.mutate("doc", (snap) => {
    snap.docs.push({
      id, title: "文档", kind: "doc", content: "正文", ownerId: snap.me.id, visibility: "private", grants: [], parentId: null,
      createdAt: Date.now(), updatedAt: Date.now(), ...over,
    } as never);
  });
  return id;
}

async function propose(ops: unknown[], headers: Record<string, string> = {}) {
  const res = await fetch(`${srv.baseUrl}/api/reviews/file-ops`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ ops }),
  });
  return (await res.json()) as { ok: boolean; review: ReviewDiffItem | null; rejected: Array<{ docId: string; reason: string }> };
}

async function decide(review: ReviewDiffItem, decision: "accept" | "reject", headers: Record<string, string> = {}) {
  const res = await fetch(`${srv.baseUrl}/api/reviews/${review.id}/hunks/${encodeURIComponent(review.hunks![0]!.id)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ decision }),
  });
  return (await res.json()) as Record<string, unknown>;
}

const snapDoc = (id: string) => structuredClone(srv.store.getSnapshotReadOnly().docs.find((d) => d.id === id)!);
const hunkStatus = (reviewId: string) => srv.store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === reviewId)!.hunks![0]!.status;

describe("file ops · proposal authorises sources and targets", () => {
  it("a caller that cannot read the source never gets a hunk for it", async () => {
    const src = addDoc({ title: "机密.pdf" });
    const noRead = addBot("bot_fo_noread", false, false);
    const out = await propose([{ docId: src, newTitle: "公开.pdf" }], noRead);
    expect(out.review).toBeNull();
    expect(out.rejected).toEqual([expect.objectContaining({ docId: src })]);
    expect(srv.store.getSnapshotReadOnly().reviewDiffs.some((r) => r.kind === "file_ops")).toBe(false);
  });

  it("the tool path (bot) applies the same read check", () => {
    const src = addDoc({ title: "机密2.pdf" });
    addBot("bot_fo_tool", false, false);
    const out = invokeRegisteredTool(srv.store, { tool: "propose_file_ops", botId: "bot_fo_tool", threadId: "th_bot_fo_tool", args: { ops: [{ docId: src, newTitle: "x.pdf" }] } });
    expect((out.data as { review: unknown } | undefined)?.review ?? null).toBeNull();
  });
});

describe("file ops · accept authorises source, target folder and project policy", () => {
  it("a target folder the caller may not write blocks the move; nothing changes", async () => {
    const src = addDoc({ title: "我的.pdf" });
    const target = addDoc({ id: "fld_foreign", title: "好友只读目录", kind: "folder", ownerId: "u_friend", ownerNodeId: "node_friend", isRemoteShared: true });
    const out = await propose([{ docId: src, newParentId: target }]);
    expect(out.review).not.toBeNull();
    const before = snapDoc(src);
    const res = await decide(out.review!, "accept");
    expect(res.ok).toBe(false);
    expect(snapDoc(src)).toMatchObject({ parentId: before.parentId, title: before.title, content: before.content });
    expect(hunkStatus(out.review!.id)).toBe("pending");
  });

  it("the project content policy of the target folder blocks a bot's move; nothing changes", async () => {
    srv.store.mutate("project", (snap) => {
      snap.projects.push({
        id: "prj_locked", name: "锁定项目", memberFriendIds: [], createdAt: Date.now(),
        contentPolicy: { allowMemberDocEdit: false, allowMemberSheetWrite: false, allowMemberMiniAppWrite: false, allowExport: true, allowExternalShare: true },
      } as never);
    });
    const src = addDoc({ title: "草稿.pdf" });
    const target = addDoc({ id: "fld_locked", title: "锁定目录", kind: "folder", projectId: "prj_locked", visibility: "shared" });
    const writer = addBot("bot_fo_writer", true, true);
    const out = await propose([{ docId: src, newParentId: target }], writer);
    expect(out.review).not.toBeNull();
    const res = await decide(out.review!, "accept", writer);
    expect(res.ok).toBe(false);
    expect(snapDoc(src).parentId ?? null).toBeNull();
    expect(hunkStatus(out.review!.id)).toBe("pending");
  });

  it("a bot without doc-write cannot apply a rename; title and hunk stay as they were", async () => {
    const src = addDoc({ title: "旧名.pdf" });
    const ro = addBot("bot_fo_ro", true, false);
    const out = await propose([{ docId: src, newTitle: "新名.pdf" }], ro);
    expect(out.review).not.toBeNull();
    const res = await decide(out.review!, "accept", ro);
    expect(res.ok).toBe(false);
    expect(snapDoc(src).title).toBe("旧名.pdf");
    expect(hunkStatus(out.review!.id)).toBe("pending");
  });

  it("an authorised move still applies (positive control)", async () => {
    const src = addDoc({ title: "可移动.pdf" });
    const target = addDoc({ id: "fld_mine", title: "我的目录", kind: "folder" });
    const out = await propose([{ docId: src, newParentId: target }]);
    const res = await decide(out.review!, "accept");
    expect(res.ok).toBe(true);
    expect(snapDoc(src).parentId).toBe(target);
  });
});
