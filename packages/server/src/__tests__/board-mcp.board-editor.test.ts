import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { boardNodesToElements, commitBoardElements, ghostMark, type Bot, type BoardNode, type DocItem, type ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken } from "../runtime/mcp-session.ts";

/**
 * Track 4 · Astra REJECT round 2 · #2: a CLI bot reaches board_apply_ops through the real collab MCP server
 * (tools/list + tools/call with its signed session), end to end: read_doc → headVersionId → board_apply_ops →
 * pending ghost review; the doc ACL still applies to the MCP caller.
 */
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-board-mcp-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

type RpcResult = { result?: { tools?: Array<{ name: string; inputSchema: Record<string, unknown> }>; content?: Array<{ text: string }>; isError?: boolean } };

/** Runs the real collab-mcp-server.mjs as a bot session against the test server. */
async function mcp(bot: Bot, requests: Array<{ method: string; params?: unknown }>): Promise<RpcResult[]> {
  const scriptPath = path.resolve(import.meta.dirname, "../ai/collab-mcp-server.mjs");
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("THREEPACE_")) delete env[k];
  const child = spawn(process.execPath, [scriptPath], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...env,
      THREEPACE_SERVER_URL: srv.baseUrl,
      THREEPACE_BOT_ID: bot.id,
      THREEPACE_THREAD_ID: bot.dmThreadId,
      THREEPACE_MCP_SESSION_TOKEN: issueMcpSessionToken(bot.id, bot.dmThreadId),
    },
  });
  const out = new Map<number, RpcResult>();
  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("mcp timed out")), 15_000);
    let buf = "";
    child.stdout.on("data", (c: Buffer) => {
      buf += c.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as RpcResult & { id: number };
        out.set(msg.id, msg);
        if (out.size === requests.length) {
          clearTimeout(timer);
          resolve();
        }
      }
    });
    child.on("error", reject);
  });
  // sequential: each call waits for the previous answer
  for (let i = 0; i < requests.length; i++) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...requests[i] })}\n`);
    for (let t = 0; t < 300 && !out.has(i + 1); t++) await new Promise((r) => setTimeout(r, 20));
  }
  await done;
  child.kill();
  return requests.map((_, i) => out.get(i + 1)!);
}

const NODES: BoardNode[] = [
  { id: "n_api", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "API", connectToIds: ["n_db"] },
  { id: "n_db", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "DB" },
];

async function seed(opts: { foreignReadOnly?: boolean } = {}) {
  const bot = ((await (await fetch(`${srv.baseUrl}/api/bots`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "白板 Bot", title: "Architect", engine: "claude", model: "claude-sonnet-4-5" }),
  })).json()) as { bot: Bot }).bot;
  const doc = srv.store.mutate("seed_board", (snap) => {
    const d = {
      id: "doc_mcp_board", title: "系统架构", kind: "board", projectId: null, groupId: null, parentId: null, content: "",
      ...(opts.foreignReadOnly
        ? {
            // a friend's board shared with me read-only
            ownerId: "u_friend_owner", ownerName: "Mia", isRemoteShared: true, visibility: "shared",
            grants: [{ id: "gr_ro", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: "read" }],
          }
        : { ownerId: snap.me.id, ownerName: snap.me.name, visibility: "private", grants: [] }),
      ...commitBoardElements({}, boardNodesToElements(NODES)),
      createdBy: "user", createdAt: 1, updatedAt: 1,
    } as unknown as DocItem;
    snap.docs.unshift(d);
    return structuredClone(d);
  });
  await new Promise((r) => setTimeout(r, 50)); // vault baseline backfill
  return { bot, doc };
}
const payloadOf = <T,>(r: RpcResult) => JSON.parse(r.result!.content![0]!.text) as T;

describe("board_apply_ops through the collab MCP server", () => {
  it("is listed with its schema, and read_doc → board_apply_ops lands a pending ghost proposal as the bot", async () => {
    const { bot, doc } = await seed();
    const [, list, read] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/list" },
      { method: "tools/call", params: { name: "read_doc", arguments: { docId: doc.id } } },
    ]);
    const tool = list!.result!.tools!.find((t) => t.name === "board_apply_ops");
    expect(tool).toBeTruthy();
    const schema = tool!.inputSchema as { properties: Record<string, { items?: { properties?: Record<string, { enum?: string[] }> } }>; required: string[] };
    expect(schema.required).toEqual(expect.arrayContaining(["docId", "baseVersionId", "ops"]));
    expect(schema.properties.ops!.items!.properties!.op!.enum).toEqual(
      expect.arrayContaining(["add_node", "update_node", "move", "delete", "connect", "disconnect", "group", "ungroup", "auto_layout", "generate"]),
    );
    const readDoc = payloadOf<{ ok: boolean; data?: { doc?: { headVersionId?: string | null; topology?: string } }; doc?: { headVersionId?: string | null; topology?: string } }>(read!);
    const docView = readDoc.data?.doc ?? readDoc.doc!;
    expect(docView.topology).toContain("API");
    const head = docView.headVersionId ?? null;
    expect(head).toBe(srv.store.vault?.getHead(doc.id)?.versionId ?? null);

    const [, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      {
        method: "tools/call",
        params: {
          name: "board_apply_ops",
          arguments: { docId: doc.id, baseVersionId: head, summary: "加缓存层", ops: [{ op: "add_node", tempId: "cache", label: "Redis" }, { op: "connect", from: "n_api", to: "cache" }] },
        },
      },
    ]);
    expect(call!.result?.isError).toBeFalsy();
    const out = payloadOf<{ ok: boolean; status: string; data: { reviewDiff: ReviewDiffItem } }>(call!);
    expect(out).toMatchObject({ ok: true, status: "executed" });
    const review = srv.store.getSnapshot().reviewDiffs.find((r) => r.id === out.data.reviewDiff.id)!;
    expect(review).toMatchObject({ docId: doc.id, kind: "board", status: "pending", botId: bot.id });
    // live board untouched; the proposal sits in the ghost layer
    const els = boardNodesToElements(srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.boardNodes);
    expect(els.filter((e) => !ghostMark(e) && e.type === "rectangle").map((e) => e.id).sort()).toEqual(["n_api", "n_db"]);
    expect(els.some((e) => ghostMark(e)?.reviewId === review.id)).toBe(true);
  });

  it("a stale base comes back as an MCP error with the latest topology and head, nothing written", async () => {
    const { bot, doc } = await seed();
    const [, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/call", params: { name: "board_apply_ops", arguments: { docId: doc.id, baseVersionId: "ver_gone", ops: [{ op: "delete", ids: ["n_db"] }] } } },
    ]);
    expect(call!.result?.isError).toBe(true);
    const out = payloadOf<{ code: string; data: { topology: string; headVersionId: string | null } }>(call!);
    expect(out.code).toBe("DIFF_STALE");
    expect(out.data.topology).toContain("DB");
    expect(srv.store.getSnapshot().reviewDiffs.filter((r) => r.docId === doc.id)).toHaveLength(0);
  });

  it("the doc ACL applies to the MCP caller: a read-only shared board yields an approval card, not a write", async () => {
    const { bot, doc } = await seed({ foreignReadOnly: true });
    const head = srv.store.vault?.getHead(doc.id)?.versionId ?? null;
    const [, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/call", params: { name: "board_apply_ops", arguments: { docId: doc.id, baseVersionId: head, ops: [{ op: "delete", ids: ["n_db"] }] } } },
    ]);
    const out = payloadOf<{ ok: boolean; status: string }>(call!);
    expect(out.ok).toBe(false);
    expect(out.status).not.toBe("executed");
    expect(srv.store.getSnapshot().reviewDiffs.filter((r) => r.docId === doc.id && r.kind === "board")).toHaveLength(0);
  });
});
