import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { computeEdl, createDefaultMediaProject, isMediaV2Content, parseMediaContent, serializeMediaProject, type Bot, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { setMediaRuntimeSeamsForTests } from "../runtime/media-director.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 8 · 6.2 Astra REJECT round 4: the generic PATCH validates the v2 CONTRACT (enums, numeric ranges, nested
 * fields) before the lenient loader runs — a value the loader would silently rewrite or drop is refused with 400
 * MEDIA_CONTENT_INVALID and neither the body nor the version head changes. (Round 3 header kept below.)
 *
 * Track 8 · 6.2 Astra REJECT round 3:
 *   #1 generic PATCH validates the RAW v2 structure (types of every timeline array / entity) before saving;
 *   #2 the project content policy exempts only the PROJECT OWNER acting directly: a member with write access on their
 *      own desktop / paired device is restricted too (PATCH, hunk accept, director frame generation);
 *   #6 a first v1→v2 write is refused when the original v1 checkpoint cannot be persisted (vault unavailable).
 */
const LAN_HEADER = "x-test-lan-ip";
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-r4-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.server.prependListener("request", (req: IncomingMessage) => {
    const ip = req.headers[LAN_HEADER];
    delete (req.socket as unknown as Record<string, unknown>).remoteAddress;
    if (typeof ip === "string") Object.defineProperty(req.socket, "remoteAddress", { value: ip, configurable: true });
  });
});

afterEach(async () => {
  setMediaRuntimeSeamsForTests({});
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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

function seedLockedProject() {
  srv.store.mutate("seed_project", (snap) => {
    snap.projects.push({
      id: "prj_locked",
      name: "锁定项目",
      memberFriendIds: [],
      createdAt: Date.now(),
      contentPolicy: { allowMemberDocEdit: false, allowMemberSheetWrite: false, allowMemberMiniAppWrite: false, allowMemberExport: false, allowExternalShare: false },
    } as never);
  });
}

function seedClipDoc(opts: { owner?: "me" | "friend"; grant?: "read" | "write"; projectId?: string; content?: string } = {}): DocItem {
  const p = createDefaultMediaProject("短片");
  p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true });
  p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 10_000, gainDb: 0 });
  return srv.store.mutate("seed_media", (snap) => {
    const d = {
      id: "doc_media_c",
      title: "短片",
      kind: "media",
      content: opts.content ?? serializeMediaProject(p),
      ownerId: opts.owner === "friend" ? "u_friend" : snap.me.id,
      ownerName: "x",
      visibility: opts.projectId ? "shared" : "private",
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      grants: opts.grant ? [{ id: "gr_me", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: opts.grant }] : [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as unknown as DocItem;
    snap.docs.push(d);
    return structuredClone(d);
  });
}

const docOf = (docId: string) => srv.store.getSnapshot().docs.find((d) => d.id === docId);
const contentOf = (docId: string) => docOf(docId)!.content;
const projectOf = (docId: string) => parseMediaContent(contentOf(docId)).project;
const headOf = (docId: string) => srv.store.vault?.getHead(docId)?.versionId ?? null;
const bot = (id: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(id) });
const LAN = { [LAN_HEADER]: "192.168.1.41" };
const tick = () => new Promise((r) => setTimeout(r, 30));
const approval = { ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" };

const V1 = JSON.stringify({ version: 1, title: "旧分镜", aspectRatio: "16:9", stylePreset: "cinematic", fps: 24, characters: [], renderedVideo: null, scenes: [{ id: "scene-1", title: "开场", durationSec: 3 }] });

type Json = Record<string, unknown>;
const tl = (j: Json) => j.timeline as Record<string, unknown>;
const mapList = (j: Json, list: string, f: (e: Json) => Json): Json => ({
  ...j,
  timeline: { ...tl(j), [list]: (tl(j)[list] as unknown[]).map((e) => (e && typeof e === "object" ? f(e as Json) : e)) },
});

describe("R4 · generic PATCH refuses v2 values the loader would rewrite or drop (400, body + head unchanged)", () => {
  const cases: Array<[string, (j: Json) => Json]> = [
    // the four inputs from the Astra probe, one case each
    ["fps: 0", (j) => ({ ...j, fps: 0 })],
    ['aspectRatio: "invalid"', (j) => ({ ...j, aspectRatio: "invalid" })],
    ["timeline.settings.width: -1", (j) => ({ ...j, timeline: { ...tl(j), settings: { ...(tl(j).settings as Json), width: -1 } } })],
    ["renderedVideo: { url: 123 }", (j) => ({ ...j, renderedVideo: { url: 123 } })],
    // same class, other fields
    ["fps: 24.5", (j) => ({ ...j, fps: 24.5 })],
    ["fps: 500", (j) => ({ ...j, fps: 500 })],
    ['title: ""', (j) => ({ ...j, title: "" })],
    ["settings.sampleRate: 100", (j) => ({ ...j, timeline: { ...tl(j), settings: { ...(tl(j).settings as Json), sampleRate: 100 } } })],
    ["settings.height: 1.5", (j) => ({ ...j, timeline: { ...tl(j), settings: { ...(tl(j).settings as Json), height: 1.5 } } })],
    ["settings with an unknown key", (j) => ({ ...j, timeline: { ...tl(j), settings: { ...(tl(j).settings as Json), bitrate: 9 } } })],
    ["clip gainDb: 99 (clamped by the loader)", (j) => mapList(j, "clips", (c) => ({ ...c, gainDb: 99 }))],
    ["clip startMs: -5", (j) => mapList(j, "clips", (c) => ({ ...c, startMs: -5 }))],
    ["clip with an unknown key", (j) => mapList(j, "clips", (c) => ({ ...c, speed: 2 }))],
    ['asset kind: "hologram"', (j) => mapList(j, "assets", (a) => ({ ...a, kind: "hologram" }))],
    ['asset hasAudio: "yes"', (j) => mapList(j, "assets", (a) => ({ ...a, hasAudio: "yes" }))],
    ["asset width: 0", (j) => mapList(j, "assets", (a) => ({ ...a, width: 0 }))],
    ['track muted: "no"', (j) => mapList(j, "tracks", (t) => ({ ...t, muted: "no" }))],
    ["timeline with an unknown list", (j) => ({ ...j, timeline: { ...tl(j), effects: [] } })],
    ["unknown top-level key", (j) => ({ ...j, secret: "x" })],
  ];
  for (const [name, mutate] of cases) {
    it(name, async () => {
      const doc = seedClipDoc();
      await tick();
      const head0 = headOf(doc.id);
      const base = JSON.parse(doc.content) as Json;
      const r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(mutate(base)) });
      expect(r.status, JSON.stringify(r.json)).toBe(400);
      expect(r.json).toMatchObject({ ok: false, code: "MEDIA_CONTENT_INVALID" });
      expect(contentOf(doc.id)).toBe(doc.content);
      await tick();
      expect(headOf(doc.id)).toBe(head0);
    });
  }

  it("valid edits still save, and what is stored reloads unchanged", async () => {
    const doc = seedClipDoc();
    const j = JSON.parse(doc.content) as Json;
    const next: Json = { ...mapList(j, "clips", (c) => ({ ...c, outMs: 5000, gainDb: -3 })), fps: 30, aspectRatio: "9:16", renderedVideo: { url: "/api/attachments/att_r/out.mp4" } };
    (next.timeline as Json).settings = { width: 720, height: 1280, sampleRate: 44_100 };
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(next) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const p = projectOf(doc.id);
    expect([p.fps, p.aspectRatio, p.timeline.settings.width, p.timeline.settings.sampleRate, p.renderedVideo?.url, p.timeline.clips[0]!.gainDb]).toEqual([30, "9:16", 720, 44_100, "/api/attachments/att_r/out.mp4", -3]);
  });

  it("a canonical serialization of a full project (every entity kind) is accepted as is", async () => {
    const doc = seedClipDoc();
    const p = projectOf(doc.id);
    p.scenes = [{ id: "scene-1", title: "开场", durationSec: 3 }] as typeof p.scenes;
    p.timeline.assets.push({ id: "ast_i", kind: "image", src: "/api/attachments/att_i/a.png", name: "a.png", durationMs: 0, hasAudio: false, hasVideo: true, width: 640, height: 360 });
    p.timeline.cues.push({ id: "cue_1", trackId: "trk_s1", startMs: 0, endMs: 900, text: "你好" });
    p.timeline.cuts.push({ id: "cut_1", assetId: "ast_v", startMs: 100, endMs: 200, reason: "text_delete", wordIds: ["w_1"] });
    p.timeline.transcripts.push({ assetId: "ast_v", lang: "zh", engine: "faster-whisper", precision: "word", words: [{ id: "w_1", text: "嗯", startMs: 100, endMs: 200, speaker: "A" }] });
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: serializeMediaProject(p) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(contentOf(doc.id)).toBe(serializeMediaProject(p));
  });
});
