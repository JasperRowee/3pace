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
 * Track 8 · 6.2 Astra closure: generic doc entry points (share / transfer-owner / DELETE / append / PATCH) on media
 * projects, project content policy on every media write route + hunk accept, AI dubbing as a pending proposal, and
 * the original v1 storyboard checkpointed before ANY first v2 write.
 */
const LAN_HEADER = "x-test-lan-ip";
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-close-"));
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

/* ------------------------------------------------------------------ */
/* #1 generic doc entry points                                         */
/* ------------------------------------------------------------------ */

describe("#1 generic doc entry points on media projects", () => {
  it("share / transfer-owner / DELETE: unpaired → 401, restricted bot and read-only member → approval card; nothing changes", async () => {
    seedBot("bot_lim", { read: true, write: true });
    const doc = seedClipDoc();
    const routes: Array<[string, string, unknown]> = [
      ["POST", `/api/docs/${doc.id}/share`, { grants: [{ targetKind: "friend", targetId: "u_eve", access: "write" }], visibility: "shared" }],
      ["POST", `/api/docs/${doc.id}/transfer-owner`, { newOwnerFriendId: "u_eve" }],
      ["DELETE", `/api/docs/${doc.id}`, undefined],
    ];
    for (const [m, p, b] of routes) {
      const lan = await call(m, p, b, LAN);
      expect(lan.status, `${m} ${p}`).toBe(401);
      expect(lan.json.code).toBe("PAIRING_REQUIRED");
      // a bot may write the doc but never re-share / give away / delete it on its own
      const viaBot = await call(m, p, b, bot("bot_lim"));
      expect(viaBot.json, `${m} ${p}`).toMatchObject(approval);
    }
    const after = docOf(doc.id)!;
    expect(after.grants ?? []).toEqual([]);
    expect(after.ownerId).toBe(doc.ownerId);
    expect(after.content).toBe(doc.content);
  });

  it("a read-only member cannot share, transfer or delete a friend's media project", async () => {
    const doc = seedClipDoc({ owner: "friend", grant: "read" });
    for (const [m, p, b] of [
      ["POST", `/api/docs/${doc.id}/share`, { grants: [], visibility: "private" }],
      ["POST", `/api/docs/${doc.id}/transfer-owner`, { newOwnerFriendId: "u_eve" }],
      ["DELETE", `/api/docs/${doc.id}`, undefined],
    ] as Array<[string, string, unknown]>) {
      const r = await call(m, p, b);
      expect(r.json, `${m} ${p}`).toMatchObject(approval);
    }
    const after = docOf(doc.id)!;
    expect(after.grants).toHaveLength(1);
    expect(after.ownerId).toBe("u_friend");
  });

  it("the local owner can still share and delete", async () => {
    const doc = seedClipDoc();
    const s = await call("POST", `/api/docs/${doc.id}/share`, { grants: [{ targetKind: "friend", targetId: "u_eve", access: "read" }], visibility: "shared" });
    expect(s.json, JSON.stringify(s.json)).toMatchObject({ ok: true });
    expect(docOf(doc.id)!.grants!.map((g) => g.targetId)).toEqual(["u_eve"]);
    const d = await call("DELETE", `/api/docs/${doc.id}`);
    expect(d.json).toMatchObject({ ok: true });
    expect(docOf(doc.id)).toBeUndefined();
  });

  it("text append never lands in a media project (not even for the owner)", async () => {
    const doc = seedClipDoc();
    const r = await call("POST", `/api/docs/${doc.id}/append`, { heading: "注入", content: "## 不是 JSON" });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, code: "MEDIA_APPEND_UNSUPPORTED" });
    expect(contentOf(doc.id)).toBe(doc.content);
    expect((await call("POST", `/api/docs/${doc.id}/append`, { content: "x" }, LAN)).status).toBe(401);
  });

  it("PATCH: only whitelisted fields; grants / owner / visibility / kind can never be patched", async () => {
    const doc = seedClipDoc();
    for (const forged of [
      { grants: [{ id: "g", targetKind: "friend", targetId: "u_eve", access: "admin" }] },
      { ownerId: "u_eve" },
      { visibility: "shared" },
      { kind: "doc" },
      { projectId: "prj_x" },
      { isRemoteShared: true },
    ]) {
      const r = await call("PATCH", `/api/docs/${doc.id}`, { title: "改名", ...forged });
      expect(r.status, JSON.stringify(forged)).toBe(400);
      expect(r.json).toMatchObject({ ok: false, code: "MEDIA_PATCH_FIELD_FORBIDDEN" });
    }
    const after = docOf(doc.id)!;
    expect(after).toMatchObject({ title: "短片", ownerId: doc.ownerId, kind: "media", visibility: "private" });
    expect(after.grants ?? []).toEqual([]);
    // whitelisted fields still work
    const ok = await call("PATCH", `/api/docs/${doc.id}`, { title: "新片名", pinned: true });
    expect(ok.json, JSON.stringify(ok.json)).toMatchObject({ ok: true });
    expect(docOf(doc.id)!.title).toBe("新片名");
  });

  it("PATCH content must be a valid v2 project (no markdown, no dangling references)", async () => {
    const doc = seedClipDoc();
    const bad1 = await call("PATCH", `/api/docs/${doc.id}`, { content: "# just markdown" });
    expect(bad1.status).toBe(400);
    expect(bad1.json).toMatchObject({ ok: false, code: "MEDIA_CONTENT_INVALID" });
    const p = projectOf(doc.id);
    p.timeline.clips.push({ id: "clp_bad", trackId: "trk_nope", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 100, gainDb: 0 });
    const bad2 = await call("PATCH", `/api/docs/${doc.id}`, { content: serializeMediaProject(p) });
    expect(bad2.status).toBe(400);
    expect(bad2.json.code).toBe("MEDIA_CONTENT_INVALID");
    const v1 = JSON.stringify({ version: 1, title: "旧", scenes: [] });
    const bad3 = await call("PATCH", `/api/docs/${doc.id}`, { content: v1 });
    expect(bad3.json.code).toBe("MEDIA_CONTENT_INVALID");
    expect(contentOf(doc.id)).toBe(doc.content);
  });

  it("a bot never writes the formal timeline through PATCH (AI edits are proposals)", async () => {
    seedBot("bot_w");
    const doc = seedClipDoc();
    const p = projectOf(doc.id);
    p.timeline.clips[0]!.outMs = 5000;
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: serializeMediaProject(p) }, bot("bot_w"));
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, code: "MEDIA_PROPOSAL_REQUIRED" });
    expect(contentOf(doc.id)).toBe(doc.content);
  });
});

/* ------------------------------------------------------------------ */
/* #2 project policy + per-hunk review                                 */
/* ------------------------------------------------------------------ */

describe("#2 project content policy on media write routes and hunk accept", () => {
  it("a bot in a project that forbids edits: ai-ops / tts / assets / transcribe write nothing (approval card)", async () => {
    seedLockedProject();
    seedBot("bot_p");
    const doc = seedClipDoc({ projectId: "prj_locked" });
    await tick();
    const head0 = headOf(doc.id);
    const reviews0 = srv.store.getSnapshot().reviewDiffs.length;
    setMediaRuntimeSeamsForTests({ synthesize: async () => ({ audioBuffer: Buffer.from("ID3fake"), mimeType: "audio/mpeg" }) });
    const attBefore = fs.existsSync(path.join(dataDir, "attachments")) ? fs.readdirSync(path.join(dataDir, "attachments")).length : 0;
    for (const [sub, body] of [
      ["ai-ops", { baseVersionId: head0, ops: [{ op: "trim_clip", clipId: "clp_1", outMs: 8000 }] }],
      ["tts", { text: "你好", startMs: 0 }],
      ["assets", { src: "/api/attachments/att_v/talk.mp4" }],
      ["transcribe", { assetId: "ast_v" }],
    ] as Array<[string, unknown]>) {
      const r = await call("POST", `/api/docs/${doc.id}/media/${sub}`, body, bot("bot_p"));
      expect(r.json, `${sub}: ${JSON.stringify(r.json)}`).toMatchObject(approval);
    }
    expect(contentOf(doc.id)).toBe(doc.content);
    expect(srv.store.getSnapshot().reviewDiffs.length).toBe(reviews0);
    const attAfter = fs.existsSync(path.join(dataDir, "attachments")) ? fs.readdirSync(path.join(dataDir, "attachments")).length : 0;
    expect(attAfter).toBe(attBefore);
  });

  it("accepting a hunk re-checks the project policy inside the transaction: locked after proposing → zero writes", async () => {
    seedBot("bot_ai");
    const doc = seedClipDoc({ projectId: "prj_soon_locked" });
    srv.store.mutate("seed_project", (snap) => {
      snap.projects.push({ id: "prj_soon_locked", name: "将锁定", memberFriendIds: [], createdAt: Date.now(), contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: true, allowMemberMiniAppWrite: true, allowMemberExport: true, allowExternalShare: true } } as never);
    });
    await tick();
    const ai = await call("POST", `/api/docs/${doc.id}/media/ai-ops`, { baseVersionId: headOf(doc.id), ops: [{ op: "trim_clip", clipId: "clp_1", outMs: 8000 }] }, bot("bot_ai"));
    expect(ai.json, JSON.stringify(ai.json)).toMatchObject({ ok: true });
    const reviewId = (ai.json.reviewDiff as { id: string }).id;
    srv.store.mutate("lock", (snap) => {
      snap.projects.find((p) => p.id === "prj_soon_locked")!.contentPolicy.allowMemberDocEdit = false;
    });
    const hunkId = srv.store.getSnapshot().reviewDiffs.find((r) => r.id === reviewId)!.hunks![0]!.id;
    const acc = await call("POST", `/api/reviews/${reviewId}/hunks/${hunkId}`, { decision: "accept" }, bot("bot_ai"));
    expect(acc.json, JSON.stringify(acc.json)).toMatchObject(approval);
    const resolve = await call("POST", `/api/reviews/${reviewId}/resolve`, { action: "accept" }, bot("bot_ai"));
    expect(resolve.json).toMatchObject(approval);
    expect(contentOf(doc.id)).toBe(doc.content);
    expect(srv.store.getSnapshot().reviewDiffs.find((r) => r.id === reviewId)!.hunks!.every((h) => h.status === "pending")).toBe(true);
    // the local owner (policy author) may still accept it
    const own = await call("POST", `/api/reviews/${reviewId}/hunks/${hunkId}`, { decision: "accept" });
    expect(own.status, JSON.stringify(own.json)).toBe(200);
    expect(projectOf(doc.id).timeline.clips[0]!.outMs).toBe(8000);
  });

  it("generic doc_edit / update_doc never write a media project's formal timeline", () => {
    seedBot("bot_t");
    const doc = seedClipDoc();
    const p = projectOf(doc.id);
    p.timeline.clips[0]!.outMs = 1000;
    const threadId = srv.store.getSnapshot().threads[0]?.id ?? "th_x";
    for (const tool of ["doc_edit", "update_doc"]) {
      const res = invokeRegisteredTool(srv.store, { tool, botId: "bot_t", threadId, args: { docId: doc.id, content: serializeMediaProject(p) } } as never);
      expect(res.ok, tool).toBe(false);
      expect(res.code, tool).toBe("MEDIA_PROPOSAL_REQUIRED");
    }
    expect(contentOf(doc.id)).toBe(doc.content);
  });

  it("pending proposals never reach the formal project used for preview and export", async () => {
    seedBot("bot_ai");
    const doc = seedClipDoc();
    await tick();
    const edl0 = computeEdl(projectOf(doc.id));
    const ai = await call("POST", `/api/docs/${doc.id}/media/ai-ops`, { baseVersionId: headOf(doc.id), ops: [{ op: "cut_ranges", assetId: "ast_v", ranges: [{ startMs: 100, endMs: 900 }], reason: "silence" }] }, bot("bot_ai"));
    expect(ai.json.ok).toBe(true);
    const got = await call("GET", `/api/docs/${doc.id}`);
    const served = parseMediaContent(String((got.json.doc as DocItem | undefined)?.content ?? got.json.content)).project;
    expect(served.timeline.cuts).toHaveLength(0);
    expect(computeEdl(projectOf(doc.id))).toEqual(edl0);
  });
});

/* ------------------------------------------------------------------ */
/* #5b AI dubbing → pending proposal                                    */
/* ------------------------------------------------------------------ */

describe("#5 AI dubbing is a pending proposal aligned to the selected scene / range", () => {
  it("tts creates a proposal (asset + clip on the 配音 track at the scene start); the formal timeline is unchanged until accepted", async () => {
    seedBot("bot_dub");
    const doc = seedClipDoc();
    srv.store.mutate("scene", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      const p = parseMediaContent(d.content).project;
      p.scenes = [{ id: "scene-1", title: "开场", durationSec: 2 }, { id: "scene-2", title: "转折", durationSec: 3 }] as typeof p.scenes;
      p.timeline.clips.push({ id: "clp_s2", trackId: "trk_v1", assetId: "ast_v", startMs: 10_000, inMs: 0, outMs: 3000, gainDb: 0, sceneId: "scene-2" });
      d.content = serializeMediaProject(p);
    });
    const before = contentOf(doc.id);
    // fixed audio fixture (mp3 frame header); ffprobe may be missing → duration from text length
    setMediaRuntimeSeamsForTests({ synthesize: async () => ({ audioBuffer: Buffer.from("ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000fixture"), mimeType: "audio/mpeg" }) });
    const r = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "第二幕旁白", sceneId: "scene-2", botId: "bot_dub" });
    expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true });
    expect(contentOf(doc.id)).toBe(before);
    const review = srv.store.getSnapshot().reviewDiffs.find((x) => x.id === (r.json.reviewDiff as { id: string }).id)!;
    expect(review.mediaProposal).toBeTruthy();
    expect(review.status).toBe("pending");
    const after = parseMediaContent(review.afterText).project;
    const ttsAsset = after.timeline.assets.find((a) => a.kind === "tts")!;
    const clip = after.timeline.clips.find((c) => c.assetId === ttsAsset.id)!;
    expect(clip).toMatchObject({ startMs: 10_000, sceneId: "scene-2" });
    expect(after.timeline.tracks.find((t) => t.id === clip.trackId)!).toMatchObject({ kind: "audio", name: "配音" });
    // the formal project / EDL never contains the pending dub
    expect(projectOf(doc.id).timeline.assets.some((a) => a.kind === "tts")).toBe(false);
    // accept → lands
    const ok = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(projectOf(doc.id).timeline.clips.find((c) => c.assetId === ttsAsset.id)).toMatchObject({ startMs: 10_000 });
  });

  it("a selected time range bounds the dub: starts at the range start, trimmed to the range length", async () => {
    const doc = seedClipDoc();
    setMediaRuntimeSeamsForTests({ synthesize: async () => ({ audioBuffer: Buffer.from("ID3\u0003\u0000fixture"), mimeType: "audio/mpeg" }) });
    const r = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "这是一段相当长的旁白文本用于测试裁剪", startMs: 4000, endMs: 5000 });
    expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true });
    const review = srv.store.getSnapshot().reviewDiffs.find((x) => x.id === (r.json.reviewDiff as { id: string }).id)!;
    const after = parseMediaContent(review.afterText).project;
    const clip = after.timeline.clips.find((c) => after.timeline.assets.find((a) => a.id === c.assetId)?.kind === "tts")!;
    expect(clip.startMs).toBe(4000);
    expect(clip.outMs - clip.inMs).toBeLessThanOrEqual(1000);
    expect(contentOf(doc.id)).toBe(doc.content);
  });
});

/* ------------------------------------------------------------------ */
/* #6 v1 → v2 checkpoint on every first v2 write                        */
/* ------------------------------------------------------------------ */

const V1 = JSON.stringify({ version: 1, title: "旧分镜", aspectRatio: "16:9", stylePreset: "cinematic", fps: 24, characters: [], renderedVideo: null, scenes: [{ id: "scene-1", title: "开场", durationSec: 3 }] });

async function expectV1Restorable(docId: string) {
  await tick();
  const vault = srv.store.vault!;
  const versions = vault.listVersions(docId); // newest first
  const bodyOf = (id: string) => (vault.getVersion(docId, id)!.body as { content: string }).content;
  // the head is the first v2 body (own version, never coalesced into the v1 one) …
  expect(isMediaV2Content(bodyOf(versions[0]!.id))).toBe(true);
  // … and the original v1 storyboard is a version right behind it
  const v1 = versions.find((v) => bodyOf(v.id) === V1);
  expect(v1, JSON.stringify(versions.map((v) => (v as { reason?: string }).reason))).toBeTruthy();
  const restored = await call("POST", `/api/docs/${docId}/versions/${v1!.id}/restore`, {});
  expect(restored.status, JSON.stringify(restored.json)).toBe(200);
  expect(contentOf(docId)).toBe(V1);
}

describe("#6 the original v1 storyboard is checkpointed before any first v2 write", () => {
  // boot-time vault reconcile finished first: it must not be what versions the v1 body
  beforeEach(tick);

  it("generic PATCH (editor / director save)", async () => {
    const doc = seedClipDoc({ content: V1 });
    const v2 = serializeMediaProject(parseMediaContent(V1).project);
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: v2 });
    expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true });
    await expectV1Restorable(doc.id);
  });

  it("AI proposal format normalization (ai-ops)", async () => {
    seedBot("bot_ai");
    const doc = seedClipDoc({ content: V1 });
    await tick();
    const r = await call("POST", `/api/docs/${doc.id}/media/ai-ops`, { baseVersionId: headOf(doc.id), ops: [{ op: "add_track", track: { id: "trk_en", kind: "subtitle", name: "English", lang: "en" } }] }, bot("bot_ai"));
    expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true });
    await expectV1Restorable(doc.id);
  });

  it("cut workspace route write (TTS proposal)", async () => {
    const doc = seedClipDoc({ content: V1 });
    setMediaRuntimeSeamsForTests({ synthesize: async () => ({ audioBuffer: Buffer.from("ID3fixture"), mimeType: "audio/mpeg" }) });
    const r = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "旁白", startMs: 0 });
    expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true });
    await expectV1Restorable(doc.id);
  });

  it("a v1 body that was coalesced into an older version (never its own version) gets a media_migrate_v2 checkpoint", async () => {
    const older = JSON.stringify({ version: 1, title: "更早", scenes: [] });
    const doc = seedClipDoc({ content: older });
    srv.store.mutate("seed_media_edit", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = V1; // same actor, inside the coalesce window: no own version
    });
    await tick();
    const v2 = serializeMediaProject(parseMediaContent(V1).project);
    expect((await call("PATCH", `/api/docs/${doc.id}`, { content: v2 })).json).toMatchObject({ ok: true });
    await tick();
    const cp = srv.store.vault!.listVersions(doc.id).find((v) => (v as { reason?: string }).reason === "media_migrate_v2");
    expect(cp, JSON.stringify(srv.store.vault!.listVersions(doc.id).map((v) => [(v as { reason?: string }).reason, (srv.store.vault!.getVersion(doc.id, v.id)!.body as { content: string }).content.slice(0, 40)]))).toBeTruthy();
    await expectV1Restorable(doc.id);
  });

  it("any store-level write that turns v1 into v2 (e.g. P2P / internal) is checkpointed", async () => {
    const doc = seedClipDoc({ content: V1 });
    srv.store.mutate("internal_write", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = serializeMediaProject(parseMediaContent(V1).project);
    });
    await expectV1Restorable(doc.id);
  });
});
