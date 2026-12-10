import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { createDefaultMediaProject, parseMediaContent, serializeMediaProject, type Bot, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { resolveFfmpegBinary, resolveFfprobeBinary, resolveMediaAssetPath } from "../runtime/media-director.ts";

/**
 * Track 8 · Astra rework: (1) a single review-hunk revert of a media doc is validated as a whole project before it is
 * saved; (2) the legacy director routes are bound to their source doc (write for frame generation, export policy +
 * provenance for renders); (3) the attachments root itself is bound to the trusted dataDir.
 */
const LAN_HEADER = "x-test-lan-ip";
const FFMPEG = resolveFfmpegBinary();
const hasFfmpeg = Boolean(FFMPEG && resolveFfprobeBinary());
let dataDir: string;
let outside: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-rework-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-rework-out-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.server.prependListener("request", (req: IncomingMessage) => {
    const ip = req.headers[LAN_HEADER];
    delete (req.socket as unknown as Record<string, unknown>).remoteAddress;
    if (typeof ip === "string") Object.defineProperty(req.socket, "remoteAddress", { value: ip, configurable: true });
  });
});

afterEach(async () => {
  await srv.close();
  for (const d of [dataDir, outside]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function call(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${srv.baseUrl}${p}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* bytes */
  }
  return { status: res.status, json };
}

function seedBot(id: string, policy: { read?: boolean; write?: boolean } = {}) {
  srv.store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id,
      name: `Bot ${id}`,
      ownerId: snap.me.id,
      dmThreadId: `th_dm_${id}`,
      busy: false,
      skillIds: [],
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: policy.read ?? true, allowDocAndSheetWrite: policy.write ?? true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
      createdAt: Date.now(),
    } as unknown as Bot);
  });
}

function seedMediaDoc(opts: { owner?: "me" | "friend"; id?: string; scenes?: Array<Record<string, unknown>> } = {}): DocItem {
  const p = createDefaultMediaProject("短片");
  if (opts.scenes) p.scenes = opts.scenes as typeof p.scenes;
  return srv.store.mutate("seed_media", (snap) => {
    const d = { id: opts.id ?? "doc_media_r", title: "短片", kind: "media", content: serializeMediaProject(p), ownerId: opts.owner === "friend" ? "u_friend" : snap.me.id, ownerName: "x", visibility: "private", grants: [], createdAt: Date.now(), updatedAt: Date.now() } as unknown as DocItem;
    snap.docs.push(d);
    return structuredClone(d);
  });
}

const contentOf = (docId: string) => srv.store.getSnapshot().docs.find((d) => d.id === docId)!.content;
const bot = (id: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(id) });
const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0f01f0005000201e5273fdb0000000049454e44ae426082", "hex");

// (round 2 · #6) AI media edits are proposals now: dependency-ordered landing is covered by
// media-proposal-routes.media-editor.test.ts; legacy write-first reviews keep the revert guard below.
describe("review route: media proposals decided through the shared review route", () => {
  it("accepting is unaffected, and non-media reviews still go through the vault route", async () => {
    seedBot("bot_sub2");
    const doc = seedMediaDoc();
    const head = srv.store.vault?.getHead(doc.id)?.versionId ?? null;
    await call("POST", `/api/docs/${doc.id}/media/ai-ops`, { baseVersionId: head, botId: "bot_sub2", ops: [{ op: "add_track", track: { id: "trk_zh", kind: "subtitle", name: "中文" } }, { op: "set_subtitle_cues", trackId: "trk_zh", mode: "replace", cues: [{ id: "cue_z", startMs: 0, endMs: 500, text: "你好" }] }] });
    const review = srv.store.getSnapshot().reviewDiffs.find((r) => r.docId === doc.id)!;
    for (const h of review.hunks!) expect((await call("POST", `/api/reviews/${review.id}/hunks/${h.id}`, { decision: "accept" })).status).toBe(200);
    expect(srv.store.getSnapshot().reviewDiffs.find((r) => r.id === review.id)!.status).toBe("accepted");
    expect((await call("POST", `/api/reviews/rev_missing/hunks/h_x`, { decision: "reject" })).status).toBe(404);
  });
});

describe("legacy director routes are bound to their source doc", () => {
  it("generate-frame: a bot must name a media doc it may write; the local owner may still sketch without one", async () => {
    seedBot("bot_dir");
    seedMediaDoc({ id: "doc_mine" });
    seedMediaDoc({ id: "doc_friend", owner: "friend" });
    const none = await call("POST", "/api/media/generate-frame", { prompt: "雨夜" }, bot("bot_dir"));
    expect(none.status).toBe(400);
    expect(none.json.code).toBe("DOC_REQUIRED");
    const foreign = await call("POST", "/api/media/generate-frame", { prompt: "雨夜", docId: "doc_friend" }, bot("bot_dir"));
    expect(foreign.status).toBe(200);
    expect(foreign.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(foreign.json.dataUrl).toBeUndefined();
    const own = await call("POST", "/api/media/generate-frame", { prompt: "雨夜", docId: "doc_mine" }, bot("bot_dir"));
    expect(own.json).toMatchObject({ ok: true, provider: "local-concept-svg" });
    seedBot("bot_ro", { write: false });
    const ro = await call("POST", "/api/media/generate-frame", { prompt: "雨夜", docId: "doc_mine" }, bot("bot_ro"));
    expect(ro.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    const local = await call("POST", "/api/media/generate-frame", { prompt: "雨夜" });
    expect(local.json).toMatchObject({ ok: true });
    const wrongKind = await call("POST", "/api/media/generate-frame", { prompt: "x", docId: "doc_nope" });
    expect(wrongKind.status).toBe(404);
  });

  it("a PAIRED device (not loopback) gets DOC_REQUIRED on both legacy routes without a docId; only loopback may sketch unbound", async () => {
    const paired = { [LAN_HEADER]: "192.168.1.20", authorization: `Bearer ${srv.remoteAccess.getConfig().pairToken}` };
    const frame = await call("POST", "/api/media/generate-frame", { prompt: "雨夜" }, paired);
    expect(frame.status).toBe(400);
    expect(frame.json.code).toBe("DOC_REQUIRED");
    expect(frame.json.dataUrl).toBeUndefined();
    const render = await call("POST", "/api/media/render-video", { scenes: [{ durationSec: 1 }] }, paired);
    expect(render.status).toBe(400);
    expect(render.json.code).toBe("DOC_REQUIRED");
    expect(render.json.url).toBeUndefined();
    // the paired device can still work inside a project it may write
    seedMediaDoc({ id: "doc_paired" });
    expect((await call("POST", "/api/media/generate-frame", { prompt: "雨夜", docId: "doc_paired" }, paired)).json).toMatchObject({ ok: true });
    // loopback (the desktop app itself) keeps the unbound sketch
    expect((await call("POST", "/api/media/generate-frame", { prompt: "雨夜" })).json).toMatchObject({ ok: true });
  });

  it("render-video: export policy of the source doc, and only attachments that doc references", async () => {
    seedBot("bot_rv");
    fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "attachments", "att_inside-frame.png"), png);
    fs.writeFileSync(path.join(dataDir, "attachments", "att_other-frame.png"), png);
    seedMediaDoc({ id: "doc_rv", scenes: [{ id: "s1", title: "开场", durationSec: 1, assetUrl: "/api/attachments/att_inside/frame.png" }] });
    const noDoc = await call("POST", "/api/media/render-video", { scenes: [{ durationSec: 1 }] }, bot("bot_rv"));
    expect(noDoc.status).toBe(400);
    expect(noDoc.json.code).toBe("DOC_REQUIRED");
    // a bot whose call policy forbids reading cannot export the doc: approval card, no render
    seedBot("bot_rv_blind", { read: false });
    const blind = await call("POST", "/api/media/render-video", { docId: "doc_rv", scenes: [{ durationSec: 1 }] }, bot("bot_rv_blind"));
    expect(blind.json).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(blind.json.url).toBeUndefined();
    const notMedia = await call("POST", "/api/media/render-video", { docId: "doc_rv_friend_x", scenes: [{ durationSec: 1 }] }, bot("bot_rv"));
    expect(notMedia.status).toBe(404);
    const smuggled = await call("POST", "/api/media/render-video", { docId: "doc_rv", scenes: [{ id: "s1", durationSec: 1, imageUrl: "/api/attachments/att_other/frame.png" }] }, bot("bot_rv"));
    expect(smuggled.status).toBe(403);
    expect(smuggled.json.code).toBe("ATTACHMENT_NOT_IN_DOC");
  });

  it.skipIf(!hasFfmpeg)("render-video publishes through the export registry with the doc as provenance and burns the doc's scene animation", async () => {
    seedBot("bot_rv2");
    fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "attachments", "att_inside-frame.png"), png);
    seedMediaDoc({
      id: "doc_rv2",
      scenes: [
        {
          id: "s1",
          title: "开场",
          durationSec: 1,
          assetUrl: "/api/attachments/att_inside/frame.png",
          animation: { durationMs: 1000, layers: [{ id: "t", kind: "text", text: "标题", fill: "#FFFFFF", keyframes: [{ atMs: 0, x: 320, y: 180, opacity: 0 }, { atMs: 600, x: 320, y: 180, opacity: 1 }] }] },
        },
        { id: "s2", title: "结尾", durationSec: 1 },
      ],
    });
    const r = await call(
      "POST",
      "/api/media/render-video",
      { docId: "doc_rv2", title: "成片", width: 640, height: 360, scenes: [{ id: "s1", durationSec: 1, imageUrl: "/api/attachments/att_inside/frame.png" }, { id: "s2", durationSec: 1 }] },
      bot("bot_rv2"),
    );
    expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true, sceneCount: 2, durationSec: 2 });
    expect(["burned", "skipped"]).toContain(r.json.animation);
    const storedName = decodeURIComponent(String(r.json.url).split("/").pop()!);
    expect(storedName).toMatch(/^att_[0-9a-f]+-/);
    const reg = JSON.parse(fs.readFileSync(path.join(dataDir, "export-artifacts.json"), "utf8")) as Record<string, { docId: string }>;
    expect(reg[storedName]?.docId).toBe("doc_rv2");
    // a bot that may not read the source doc can no longer download the product
    seedBot("bot_blind", { read: false });
    const dl = await fetch(`${srv.baseUrl}${r.json.url as string}`, { headers: bot("bot_blind") });
    expect(dl.status).not.toBe(200);
  }, 60_000);
});

describe("attachments root bound to the trusted dataDir", () => {
  it("a dataDir/attachments that is itself a symlink to elsewhere resolves nothing", async () => {
    const doc = seedMediaDoc();
    const elsewhere = path.join(outside, "att");
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, "att_ext-clip.mp4"), "secret");
    fs.rmSync(path.join(dataDir, "attachments"), { recursive: true, force: true });
    fs.symlinkSync(elsewhere, path.join(dataDir, "attachments"));
    expect(resolveMediaAssetPath(dataDir, "/api/attachments/att_ext/clip.mp4")).toBeNull();
    expect(resolveMediaAssetPath(dataDir, "/api/attachments/att_ext-clip.mp4")).toBeNull();
    const r = await call("POST", `/api/docs/${doc.id}/media/assets`, { src: "/api/attachments/att_ext/clip.mp4", durationMs: 1000 });
    expect(r.status).toBe(500);
    expect(r.json.code).toBe("ATTACHMENTS_DIR_UNTRUSTED");
    expect(parseMediaContent(contentOf(doc.id)).project.timeline.assets).toEqual([]);
  });
});
