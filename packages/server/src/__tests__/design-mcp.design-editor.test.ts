import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, ReviewDiffItem } from "@3pace/shared";
import { DESIGN_OP_NAMES } from "@3pace/canvas-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken } from "../runtime/mcp-session.ts";

/**
 * Track 5 · Astra rework round 3 (#5): a CLI bot reaches design_apply_ops through the real collab MCP server
 * (tools/list + tools/call with its signed session), end to end: read_doc → design.headVersionId →
 * design_apply_ops → pending design review; stale bases and the doc ACL hold for the MCP caller too.
 */
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-design-mcp-"));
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

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"Hero","x":0,"y":0,"w":1440,"h":900,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"desktop-1440"}',
  '{"t":"node","id":"nd_card","type":"rect","parentId":"nd_frame","z":"k","name":"Card","x":40,"y":120,"w":300,"h":200,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#f4f4f4","alpha":1}],"radius":[12,12,12,12]}',
  '{"t":"end"}',
].join("\n");

async function seed(opts: { foreignReadOnly?: boolean } = {}) {
  const bot = ((await (await fetch(`${srv.baseUrl}/api/bots`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "设计 Bot", title: "Designer", engine: "claude", model: "claude-sonnet-4-5" }),
  })).json()) as { bot: Bot }).bot;
  const doc = srv.store.mutate("seed_design", (snap) => {
    const d = {
      id: "doc_mcp_design", title: "Landing", kind: "design", projectId: null, groupId: null, parentId: null, content: SCENE,
      ...(opts.foreignReadOnly
        ? { ownerId: "u_friend_owner", ownerName: "Mia", isRemoteShared: true, visibility: "shared", grants: [{ id: "gr_ro", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: "read" }] }
        : { ownerId: snap.me.id, ownerName: snap.me.name, visibility: "private", grants: [] }),
      createdBy: "user", createdAt: 1, updatedAt: 1,
    } as unknown as DocItem;
    snap.docs.unshift(d);
    return structuredClone(d);
  });
  await new Promise((r) => setTimeout(r, 50));
  return { bot, doc };
}
const payloadOf = <T,>(r: RpcResult) => JSON.parse(r.result!.content![0]!.text) as T;

describe("design_apply_ops through the collab MCP server", () => {
  it("is listed with its op vocabulary; read_doc → design_apply_ops yields a pending review as the bot", async () => {
    const { bot, doc } = await seed();
    const [, list, read] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/list" },
      { method: "tools/call", params: { name: "read_doc", arguments: { docId: doc.id } } },
    ]);
    const tool = list!.result!.tools!.find((t) => t.name === "design_apply_ops");
    expect(tool).toBeTruthy();
    const schema = tool!.inputSchema as { properties: Record<string, { items?: { properties?: Record<string, { enum?: string[] }> } }>; required: string[] };
    expect(schema.required).toEqual(expect.arrayContaining(["docId", "baseVersionId", "ops"]));
    expect(schema.properties.ops!.items!.properties!.op!.enum).toEqual([...DESIGN_OP_NAMES]);
    const r = payloadOf<{ data: { design: { headVersionId: string | null; pages: unknown[] } } }>(read!);
    const head = r.data.design.headVersionId;
    expect(head).toBe(srv.store.vault?.getHead(doc.id)?.versionId ?? null);

    const [, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/call", params: { name: "design_apply_ops", arguments: { docId: doc.id, baseVersionId: head, summary: "放大卡片", ops: [{ op: "set_props", id: "nd_card", props: { w: 420 } }] } } },
    ]);
    expect(call!.result?.isError).toBeFalsy();
    const out = payloadOf<{ ok: boolean; status: string; data: { reviewDiff: ReviewDiffItem } }>(call!);
    expect(out).toMatchObject({ ok: true, status: "executed" });
    const review = srv.store.getSnapshot().reviewDiffs.find((x) => x.id === out.data.reviewDiff.id)!;
    expect(review).toMatchObject({ docId: doc.id, status: "pending", botId: bot.id });
    expect(review.hunks!.length).toBeGreaterThan(0);
  });

  it("a stale base comes back as an MCP error with the scene summary and head; nothing written", async () => {
    const { bot, doc } = await seed();
    const [, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/call", params: { name: "design_apply_ops", arguments: { docId: doc.id, baseVersionId: "ver_gone", ops: [{ op: "delete_node", id: "nd_card" }] } } },
    ]);
    expect(call!.result?.isError).toBe(true);
    expect(payloadOf<{ code: string }>(call!).code).toBe("DIFF_STALE");
    expect(srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe(SCENE);
    expect(srv.store.getSnapshot().reviewDiffs.filter((x) => x.docId === doc.id)).toHaveLength(0);
  });

  it("the doc ACL applies to the MCP caller: a read-only shared design yields an approval card, not a write", async () => {
    const { bot, doc } = await seed({ foreignReadOnly: true });
    const head = srv.store.vault?.getHead(doc.id)?.versionId ?? null;
    const [, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/call", params: { name: "design_apply_ops", arguments: { docId: doc.id, baseVersionId: head, ops: [{ op: "delete_node", id: "nd_card" }] } } },
    ]);
    const out = payloadOf<{ ok: boolean; status: string }>(call!);
    expect(out.ok).toBe(false);
    expect(out.status).not.toBe("executed");
    expect(srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe(SCENE);
  });
});
