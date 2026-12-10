import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { computeEdl, createDefaultMediaProject, isMediaV2Content, mergeStoryboardIntoMediaContent, parseMediaContent, serializeMediaProject, syncDirectorRenders, type Bot, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { setMediaRuntimeSeamsForTests } from "../runtime/media-director.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 8 · 6.2 Astra final review (round 5): the PATCH contract compares the ORIGINAL submitted JSON (not a cleaned
 * copy) with what the loader keeps — nothing truncated (depth), nulled, rewritten or dropped (forbidden keys) passes;
 * render metadata / scene / character known fields are type- and range-checked by the loader itself, so the director
 * merge path can never throw on them. (Round 4 header kept below.)
 *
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-r5-"));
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

/** `{ k: { k: … } }` nested `depth` levels */
const nest = (depth: number): Json => (depth <= 0 ? { leaf: "末端数据" } : { k: nest(depth - 1) });
const withScene = (j: Json, scene: Json): Json => ({ ...j, scenes: [{ id: "scene-1", title: "开场", durationSec: 3, ...scene }] });
const withRender = (j: Json, rv: Json): Json => ({ ...j, renderedVideo: { url: "/api/attachments/att_r/out.mp4", ...rv } });

describe("R5 #1 · data the loader would truncate, null or drop is refused (400, body + head unchanged)", () => {
  const cases: Array<[string, (j: Json) => Json | string]> = [
    ["a scene extension nested 25 levels deep (cut to null on load)", (j) => withScene(j, { ext: nest(25) })],
    ["a character extension nested 25 levels deep", (j) => ({ ...j, characters: [{ id: "c1", name: "甲", ext: nest(25) }] })],
    ["a deep array inside a scene", (j) => withScene(j, { ext: { list: [[[[[[[[[[[[[[[[[[[[[[["x"]]]]]]]]]]]]]]]]]]]]]]] } })],
    // JSON.parse keeps "__proto__" as an own key; the loader drops it
    ['a scene with a "__proto__" key', (j) => JSON.stringify(withScene(j, {})).replace('"id":"scene-1"', '"id":"scene-1","__proto__":{"polluted":true}')],
    ['a scene with a "constructor" key', (j) => withScene(j, { constructor: { x: 1 } })],
  ];
  for (const [name, mutate] of cases) {
    it(name, async () => {
      const doc = seedClipDoc();
      await tick();
      const head0 = headOf(doc.id);
      const next = mutate(JSON.parse(doc.content) as Json);
      const r = await call("PATCH", `/api/docs/${doc.id}`, { content: typeof next === "string" ? next : JSON.stringify(next) });
      expect(r.status, JSON.stringify(r.json)).toBe(400);
      expect(r.json).toMatchObject({ ok: false, code: "MEDIA_CONTENT_INVALID" });
      expect(contentOf(doc.id)).toBe(doc.content);
      await tick();
      expect(headOf(doc.id)).toBe(head0);
    });
  }

  it("moderately nested scene extensions survive exactly (saved and reloaded unchanged)", async () => {
    const doc = seedClipDoc();
    const next = withScene(JSON.parse(doc.content) as Json, { ext: nest(8), tags: ["a", { b: [1, 2, null] }], animation: { kind: "zoom", from: 1, to: 1.2 } });
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(next) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(projectOf(doc.id).scenes[0]).toEqual((next.scenes as Json[])[0]);
  });
});

describe("R5 #2 · render metadata / scene / character known fields are type- and range-checked", () => {
  const cases: Array<[string, (j: Json) => Json]> = [
    ['renderedVideo.durationSec: "12"', (j) => withRender(j, { durationSec: "12" })],
    ["renderedVideo.sceneCount: -1", (j) => withRender(j, { sceneCount: -1 })],
    ["renderedVideo.sceneCount: 1.5", (j) => withRender(j, { sceneCount: 1.5 })],
    ["renderedVideo.filename: 7", (j) => withRender(j, { filename: 7 })],
    ['renderedVideo.filename: ""', (j) => withRender(j, { filename: "" })],
    ["renderedVideo.bytes: -3", (j) => withRender(j, { bytes: -3 })],
    ['renderedVideo.encoder: 264', (j) => withRender(j, { encoder: 264 })],
    ["renderedVideo.renderedAt: Infinity-like string", (j) => withRender(j, { renderedAt: "Infinity" })],
    ['renderedVideo.url: ""', (j) => ({ ...j, renderedVideo: { url: "" } })],
    ["scene.durationSec: -2", (j) => withScene(j, { durationSec: -2 })],
    ['scene.durationSec: "3"', (j) => withScene(j, { durationSec: "3" })],
    ["scene.title: 5", (j) => withScene(j, { title: 5 })],
    ["scene.id: 9", (j) => withScene(j, { id: 9 })],
    ["scene.assetUrl: 1", (j) => withScene(j, { assetUrl: 1 })],
    ["character.name: false", (j) => ({ ...j, characters: [{ id: "c1", name: false }] })],
  ];
  for (const [name, mutate] of cases) {
    it(name, async () => {
      const doc = seedClipDoc();
      await tick();
      const head0 = headOf(doc.id);
      const r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(mutate(JSON.parse(doc.content) as Json)) });
      expect(r.status, JSON.stringify(r.json)).toBe(400);
      expect(r.json).toMatchObject({ ok: false, code: "MEDIA_CONTENT_INVALID" });
      expect(contentOf(doc.id)).toBe(doc.content);
      await tick();
      expect(headOf(doc.id)).toBe(head0);
    });
  }

  it("valid render metadata is saved as is", async () => {
    const doc = seedClipDoc();
    const rv = { url: "/api/attachments/att_r/out.mp4", filename: "out.mp4", bytes: 1024, durationSec: 12.5, encoder: "libx264", sceneCount: 3, renderedAt: 1_700_000_000_000 };
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(withRender(JSON.parse(doc.content) as Json, rv)) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(projectOf(doc.id).renderedVideo).toEqual(rv);
  });

  it("the director merge path never throws on malformed stored render metadata (numeric filename)", () => {
    const doc = seedClipDoc();
    const board = { title: "导演", scenes: [], renderedVideo: { url: "/api/attachments/att_r/out.mp4", filename: 7, durationSec: "x", sceneCount: -1 } };
    let merged = "";
    expect(() => (merged = mergeStoryboardIntoMediaContent(doc.content, board))).not.toThrow();
    const p = parseMediaContent(merged).project;
    expect(p.renderedVideo).toEqual({ url: "/api/attachments/att_r/out.mp4" });
    // the render lands as a director asset named by its url
    expect(p.timeline.assets.some((a) => a.src === "/api/attachments/att_r/out.mp4")).toBe(true);
  });
});

describe("R5 #4 · a dub for the SECOND clip of a scene lands on that clip (clipId / explicit range win over sceneId)", () => {
  function twoClipScene(): DocItem {
    const p = createDefaultMediaProject("双片段");
    p.scenes = [{ id: "scene-2", title: "转折", durationSec: 4 }] as typeof p.scenes;
    p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 20_000, hasAudio: true, hasVideo: true });
    p.timeline.clips.push(
      { id: "clp_a", trackId: "trk_v1", assetId: "ast_v", startMs: 1000, inMs: 0, outMs: 3000, gainDb: 0, sceneId: "scene-2" },
      { id: "clp_b", trackId: "trk_v1", assetId: "ast_v", startMs: 10_000, inMs: 5000, outMs: 9000, gainDb: 0, sceneId: "scene-2" },
    );
    return seedClipDoc({ content: serializeMediaProject(p) });
  }
  const dubClip = (docId: string, reviewId: string) => {
    const r = srv.store.getSnapshot().reviewDiffs.find((x) => x.id === reviewId)!;
    const after = parseMediaContent(r.afterText).project;
    const formal = projectOf(docId);
    return after.timeline.clips.find((c) => !formal.timeline.clips.some((f) => f.id === c.id))!;
  };
  const synth = () => setMediaRuntimeSeamsForTests({ synthesize: async () => ({ audioBuffer: Buffer.from("ID3fixture"), mimeType: "audio/mpeg" }) });

  it("desktop body for the second clip ({ sceneId, clipId }) → the proposal starts at 10 000 ms; formal timeline unchanged", async () => {
    const doc = twoClipScene();
    synth();
    const r = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "第二段旁白", sceneId: "scene-2", clipId: "clp_b" });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const clip = dubClip(doc.id, (r.json.reviewDiff as { id: string }).id);
    expect(clip.startMs).toBe(10_000);
    expect(clip.outMs - clip.inMs).toBeLessThanOrEqual(4000); // bounded by the selected clip's span
    expect(clip.sceneId).toBe("scene-2");
    expect(contentOf(doc.id)).toBe(doc.content); // pending until accepted
  });

  it("an explicit range wins over the scene's first clip", async () => {
    const doc = twoClipScene();
    synth();
    const r = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "选区旁白", sceneId: "scene-2", startMs: 12_000, endMs: 13_000 });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(dubClip(doc.id, (r.json.reviewDiff as { id: string }).id).startMs).toBe(12_000);
    expect(contentOf(doc.id)).toBe(doc.content);
  });

  it("an unknown clipId → 400 CLIP_NOT_FOUND, nothing written", async () => {
    const doc = twoClipScene();
    synth();
    const reviews0 = srv.store.getSnapshot().reviewDiffs.length;
    const r = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "x", clipId: "clp_nope" });
    expect(r.status, JSON.stringify(r.json)).toBe(400);
    expect(r.json.code).toBe("CLIP_NOT_FOUND");
    expect(srv.store.getSnapshot().reviewDiffs.length).toBe(reviews0);
    expect(contentOf(doc.id)).toBe(doc.content);
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* R6 · Astra re-review: only ONE trailing null marker per timeline list; durations bounded by the 12 h project cap */
/* ---------------------------------------------------------------------------------------------------------------- */

const LISTS = ["tracks", "assets", "clips", "cues", "cuts", "transcripts"] as const;
const entries = (j: Json, list: string) => ((tl(j)[list] as unknown[]) ?? []).filter((x) => x !== null);
const withList = (j: Json, list: string, arr: unknown[]): Json => ({ ...j, timeline: { ...tl(j), [list]: arr } });
const H12 = 12 * 60 * 60;

async function expectRefused(doc: DocItem, content: string) {
  await tick();
  const head0 = headOf(doc.id);
  const r = await call("PATCH", `/api/docs/${doc.id}`, { content });
  expect(r.status, JSON.stringify(r.json)).toBe(400);
  expect(r.json).toMatchObject({ ok: false, code: "MEDIA_CONTENT_INVALID" });
  expect(contentOf(doc.id)).toBe(doc.content);
  await tick();
  expect(headOf(doc.id)).toBe(head0);
}

describe("R6 #1 · a null that is not the single trailing marker of a timeline list is refused (400, zero writes)", () => {
  it("null between two clips", async () => {
    const doc = seedClipDoc();
    const j = JSON.parse(doc.content) as Json;
    const [c0] = entries(j, "clips") as Json[];
    await expectRefused(doc, JSON.stringify(withList(j, "clips", [c0, null, { ...c0!, id: "clp_2", startMs: 10_000 }, null])));
  });
  for (const list of LISTS) {
    it(`${list}: a second trailing null`, async () => {
      const doc = seedClipDoc();
      const j = JSON.parse(doc.content) as Json;
      await expectRefused(doc, JSON.stringify(withList(j, list, [...entries(j, list), null, null])));
    });
    it(`${list}: a leading null`, async () => {
      const doc = seedClipDoc();
      const j = JSON.parse(doc.content) as Json;
      if (entries(j, list).length === 0) return; // a lone [null] IS the trailing marker
      await expectRefused(doc, JSON.stringify(withList(j, list, [null, ...entries(j, list), null])));
    });
  }
  it("null inside a non-timeline array of known structure is still allowed only where the loader keeps it (scene ext)", async () => {
    const doc = seedClipDoc();
    const next = withScene(JSON.parse(doc.content) as Json, { tags: [null, "a", null] });
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(next) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(projectOf(doc.id).scenes[0]).toEqual((next.scenes as Json[])[0]);
  });
  it("the canonical form (one trailing null) and a form without the marker are both accepted", async () => {
    const doc = seedClipDoc();
    const j = JSON.parse(doc.content) as Json;
    const bare: Json = { ...j, timeline: Object.fromEntries(Object.entries(tl(j)).map(([k, v]) => [k, Array.isArray(v) ? v.filter((x) => x !== null) : v])) };
    let r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(bare) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    r = await call("PATCH", `/api/docs/${doc.id}`, { content: doc.content.replace('"startMs":0', '"startMs":5') });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  });
});

describe("R6 #2 · render / scene durations are bounded by the 12 h project cap; ms conversions never overflow", () => {
  const cases: Array<[string, (j: Json) => Json]> = [
    ["renderedVideo.durationSec: 1e308", (j) => withRender(j, { durationSec: 1e308 })],
    ["renderedVideo.durationSec: 12 h + 1 s", (j) => withRender(j, { durationSec: H12 + 1 })],
    ["renderedVideo.bytes beyond the safe-integer range", (j) => withRender(j, { bytes: 2 ** 60 })],
    ["renderedVideo.renderedAt: 1e308", (j) => withRender(j, { renderedAt: 1e308 })],
    ["renderedVideo.sceneCount: 1e308", (j) => withRender(j, { sceneCount: 1e308 })],
    ["scene.durationSec: 1e308", (j) => withScene(j, { durationSec: 1e308 })],
    ["scene.durationSec: 12 h + 1 s", (j) => withScene(j, { durationSec: H12 + 1 })],
  ];
  for (const [name, mutate] of cases) {
    it(name, async () => {
      const doc = seedClipDoc();
      await expectRefused(doc, JSON.stringify(mutate(JSON.parse(doc.content) as Json)));
    });
  }
  it("exactly 12 h is accepted", async () => {
    const doc = seedClipDoc();
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(withRender(JSON.parse(doc.content) as Json, { durationSec: H12 })) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  });
  it("director merge: an overflowing render duration never yields Infinity / null / 0 asset durations", () => {
    const doc = seedClipDoc();
    const merged = mergeStoryboardIntoMediaContent(doc.content, { title: "导演", scenes: [], renderedVideo: { url: "/api/attachments/att_r/out.mp4", filename: "out.mp4", durationSec: 1e308 } });
    const p = parseMediaContent(merged).project;
    const a = p.timeline.assets.find((x) => x.src === "/api/attachments/att_r/out.mp4")!;
    expect(Number.isFinite(a.durationMs) && a.durationMs >= 1 && a.durationMs <= H12 * 1000).toBe(true);
    // stable through serialize → parse
    expect(parseMediaContent(serializeMediaProject(p)).project.timeline.assets.find((x) => x.id === a.id)!.durationMs).toBe(a.durationMs);
  });
  it("director merge on an in-memory project with an overflowing duration clamps to the cap (no Infinity)", () => {
    const p = parseMediaContent(seedClipDoc().content).project;
    p.renderedVideo = { url: "/api/attachments/att_r/out.mp4", durationSec: 1e308 } as never;
    syncDirectorRenders(p);
    const a = p.timeline.assets.find((x) => x.src === "/api/attachments/att_r/out.mp4")!;
    expect(a.durationMs).toBe(H12 * 1000);
    const c = p.timeline.clips.find((x) => x.assetId === a.id)!;
    expect(c.outMs).toBe(H12 * 1000);
    expect(parseMediaContent(serializeMediaProject(p)).project.timeline.assets.find((x) => x.id === a.id)!.durationMs).toBe(H12 * 1000);
  });
  it("v1 migration: an overflowing scene duration never yields an Infinity clip", () => {
    const v1 = JSON.stringify({ version: 1, title: "旧", scenes: [{ id: "s1", title: "a", durationSec: 1e308, assetUrl: "/api/attachments/att_s/a.png" }, { id: "s2", title: "b", durationSec: 2, assetUrl: "/api/attachments/att_s/b.png" }] });
    const p = parseMediaContent(v1).project;
    for (const c of p.timeline.clips) {
      expect(Number.isFinite(c.startMs) && Number.isFinite(c.outMs), JSON.stringify(c)).toBe(true);
      expect(c.startMs + c.outMs - c.inMs).toBeLessThanOrEqual(H12 * 1000);
    }
  });
});
