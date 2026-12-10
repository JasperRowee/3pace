import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { docBlocksWithIds } from "../tool-doc-ops.ts";

/**
 * Astra rework #3: the bot write-back chain of the inline "/" AI. The prompt tells the bot to call doc_apply_ops
 * (aiCapsule.buildDocAiPrompt); this proves the real collab MCP server (the only tool surface a bot sees) lists
 * and forwards it, and that the resulting write lands as a pending per-block review the editor renders in place.
 */
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-doc-mcp-"));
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

const CONTENT = "# 计划\n\n第一段原文。\n\n第二段原文。\n";

async function seed() {
  const bot = ((await (await fetch(`${srv.baseUrl}/api/bots`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "写作 Bot", title: "Writer", engine: "claude", model: "claude-sonnet-4-5" }),
  })).json()) as { bot: Bot }).bot;
  const doc = srv.store.mutate("seed_doc", (snap) => {
    const d = {
      id: "doc_mcp_ops", title: "季度计划", kind: "doc", ownerId: snap.me.id, ownerName: snap.me.name, projectId: null,
      groupId: null, parentId: null, visibility: "private", grants: [], content: CONTENT, createdBy: "user", createdAt: 1, updatedAt: 1,
    } as unknown as DocItem;
    snap.docs.unshift(d);
    return structuredClone(d);
  });
  return { bot, doc };
}

describe("doc_apply_ops through the collab MCP server", () => {
  it("is listed with a block-op schema and executes as the bot, producing a pending per-block review", async () => {
    const { bot, doc } = await seed();
    const [, first] = docBlocksWithIds(CONTENT);
    const head = srv.store.vault?.getHead(doc.id)?.versionId ?? null;
    const [list, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/list" },
      {
        method: "tools/call",
        params: { name: "doc_apply_ops", arguments: { docId: doc.id, baseVersionId: head, summary: "AI 改写", ops: [{ op: "replace", blockId: first!.id, markdown: "第一段 AI 改写。" }] } },
      },
    ]).then((r) => [r[1]!, r[2]!] as const);

    const tool = list.result!.tools!.find((t) => t.name === "doc_apply_ops");
    expect(tool).toBeTruthy();
    const props = (tool!.inputSchema as { properties: Record<string, unknown>; required: string[] });
    expect(Object.keys(props.properties)).toEqual(expect.arrayContaining(["docId", "baseVersionId", "ops", "summary"]));
    expect(props.required).toEqual(expect.arrayContaining(["docId", "baseVersionId", "ops"]));

    expect(call.result?.isError).toBeFalsy();
    const payload = JSON.parse(call.result!.content![0]!.text) as { ok: boolean; status: string; data: { reviewDiff: ReviewDiffItem } };
    expect(payload).toMatchObject({ ok: true, status: "executed" });
    const after = srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.content;
    expect(after).toBe("# 计划\n\n第一段 AI 改写。\n\n第二段原文。\n");
    const review = srv.store.getSnapshot().reviewDiffs.find((r) => r.id === payload.data.reviewDiff.id)!;
    expect(review).toMatchObject({ docId: doc.id, kind: "doc", status: "pending", botId: bot.id });
    // exactly one hunk, on the rewritten block only → rendered in place by the editor's inline diff
    expect(review.hunks).toHaveLength(1);
    expect(review.hunks![0]).toMatchObject({ before: "第一段原文。", after: "第一段 AI 改写。", status: "pending" });
  });

  it("a stale call comes back as an MCP error with the latest blocks and head, nothing written", async () => {
    const { bot, doc } = await seed();
    const [, first] = docBlocksWithIds(CONTENT);
    const [, , call] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/list" },
      { method: "tools/call", params: { name: "doc_apply_ops", arguments: { docId: doc.id, baseVersionId: "ver_gone", ops: [{ op: "delete", blockId: first!.id }] } } },
    ]);
    expect(call!.result?.isError).toBe(true);
    const payload = JSON.parse(call!.result!.content![0]!.text) as { code: string; data: { blocks: unknown[] } };
    expect(payload.code).toBe("DIFF_STALE");
    expect(payload.data.blocks).toHaveLength(3);
    expect(srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe(CONTENT);
  });
});
