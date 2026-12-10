import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDefaultMediaProject, serializeMediaProject, type Bot, type DocItem, type ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken } from "../runtime/mcp-session.ts";

/**
 * Track 8 · Astra REJECT round 2 · #3: a CLI bot reaches media_read_project and media_apply_ops through the real
 * collab MCP server (tools/list + tools/call, signed session): read the head → submit a rough cut / bilingual
 * subtitle proposal → a pending media review the user decides; the formal project is untouched until accepted.
 */
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-mcp-"));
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

function project() {
  const p = createDefaultMediaProject("访谈");
  p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true });
  p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 10_000, gainDb: 0 });
  p.timeline.transcripts.push({
    assetId: "ast_v", lang: "zh", engine: "test", precision: "word",
    words: [
      { id: "w_1", text: "大家", startMs: 0, endMs: 400 },
      { id: "w_2", text: "嗯", startMs: 450, endMs: 800 },
      { id: "w_3", text: "好。", startMs: 2000, endMs: 2400 },
    ],
  });
  return p;
}

async function seed() {
  const bot = ((await (await fetch(`${srv.baseUrl}/api/bots`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "剪辑 Bot", title: "Editor", engine: "claude", model: "claude-sonnet-4-5" }),
  })).json()) as { bot: Bot }).bot;
  const doc = srv.store.mutate("seed_media", (snap) => {
    const d = {
      id: "doc_mcp_media", title: "访谈", kind: "media", ownerId: snap.me.id, ownerName: snap.me.name, projectId: null,
      groupId: null, parentId: null, visibility: "private", grants: [], content: serializeMediaProject(project()), createdBy: "user", createdAt: 1, updatedAt: 1,
    } as unknown as DocItem;
    snap.docs.unshift(d);
    return structuredClone(d);
  });
  await new Promise((r) => setTimeout(r, 50)); // vault baseline backfill
  return { bot, doc };
}
const payloadOf = <T,>(r: RpcResult) => JSON.parse(r.result!.content![0]!.text) as T;

describe("media tools through the collab MCP server", () => {
  it("lists media_read_project + media_apply_ops; read → head → rough cut + subtitles lands as a pending proposal", async () => {
    const { bot, doc } = await seed();
    const contentBefore = srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.content;
    const [, list, read] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/list" },
      { method: "tools/call", params: { name: "media_read_project", arguments: { docId: doc.id } } },
    ]);
    const names = list!.result!.tools!.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["media_read_project", "media_apply_ops"]));
    const applyTool = list!.result!.tools!.find((t) => t.name === "media_apply_ops")!;
    const schema = applyTool.inputSchema as { properties: Record<string, unknown>; required: string[] };
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(["docId", "baseVersionId", "ops", "macros", "summary"]));
    expect(schema.required).toEqual(expect.arrayContaining(["docId", "baseVersionId"]));

    expect(read!.result?.isError).toBeFalsy();
    const readOut = payloadOf<{ ok: boolean; data: { headVersionId: string | null; project: { timeline: { transcripts: Array<{ words: unknown[] }> } } } }>(read!);
    expect(readOut.ok).toBe(true);
    expect(readOut.data.project.timeline.transcripts[0]!.words).toHaveLength(3);
    const head = readOut.data.headVersionId;
    expect(head).toBe(srv.store.vault?.getHead(doc.id)?.versionId ?? null);

    const [, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      {
        method: "tools/call",
        params: {
          name: "media_apply_ops",
          arguments: {
            docId: doc.id,
            baseVersionId: head,
            summary: "去口头禅 + 双语字幕",
            ops: [
              { op: "cut_ranges", assetId: "ast_v", ranges: [{ startMs: 450, endMs: 800 }], reason: "text_delete", wordIds: ["w_2"] },
              { op: "add_track", track: { id: "trk_en", kind: "subtitle", name: "English", lang: "en" } },
              { op: "set_subtitle_cues", trackId: "trk_en", mode: "replace", cues: [{ id: "cue_en1", startMs: 0, endMs: 2400, text: "Hello everyone." }] },
            ],
            macros: [{ macro: "subtitles_from_transcript", assetId: "ast_v" }],
          },
        },
      },
    ]);
    expect(call!.result?.isError).toBeFalsy();
    const out = payloadOf<{ ok: boolean; status: string; data: { reviewDiff: ReviewDiffItem } }>(call!);
    expect(out).toMatchObject({ ok: true, status: "executed" });
    const review = srv.store.getSnapshot().reviewDiffs.find((r) => r.id === out.data.reviewDiff.id)!;
    expect(review).toMatchObject({ docId: doc.id, status: "pending", botId: bot.id });
    expect(review.hunks!.length).toBeGreaterThanOrEqual(3);
    // a proposal: the formal project (playback / export source) is unchanged until the user accepts
    expect(srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe(contentBefore);
  });

  it("a stale base is an MCP error carrying the head and the current project", async () => {
    const { bot, doc } = await seed();
    const [, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/call", params: { name: "media_apply_ops", arguments: { docId: doc.id, baseVersionId: "ver_gone", ops: [{ op: "delete_clip", clipId: "clp_1" }] } } },
    ]);
    expect(call!.result?.isError).toBe(true);
    const out = payloadOf<{ code: string; data: { headVersionId: string | null; project: unknown } }>(call!);
    expect(out.code).toBe("DIFF_STALE");
    expect(out.data.project).toBeTruthy();
    expect(srv.store.getSnapshot().reviewDiffs.filter((r) => r.docId === doc.id)).toHaveLength(0);
  });
});
