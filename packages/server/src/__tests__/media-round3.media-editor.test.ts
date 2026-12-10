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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-r3-"));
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

/* ------------------------------------------------------------------ */
/* #1 raw v2 structure                                                 */
/* ------------------------------------------------------------------ */

describe("R3 #1 · generic PATCH refuses malformed v2 structure (HTTP 400, body unchanged)", () => {
  const valid = () => JSON.parse(serializeMediaProject(parseMediaContent(seedClipDoc().content).project)) as Record<string, unknown>;
  const cases: Array<[string, (j: Record<string, unknown>) => unknown]> = [
    ["empty timeline object", (j) => ({ ...j, timeline: {} })],
    ["timeline is an array", (j) => ({ ...j, timeline: [] })],
    ["assets is a string", (j) => ({ ...j, timeline: { ...(j.timeline as object), assets: "ast_v" } })],
    ["clips is a string", (j) => ({ ...j, timeline: { ...(j.timeline as object), clips: "clp_1" } })],
    ["a numeric tracks entry", (j) => ({ ...j, timeline: { ...(j.timeline as object), tracks: [1, 2] } })],
    ["a clip with a string startMs", (j) => {
      const t = j.timeline as Record<string, unknown[]>;
      return { ...j, timeline: { ...t, clips: t.clips!.map((c) => (c && typeof c === "object" ? { ...c, startMs: "0" } : c)) } };
    }],
    ["an asset missing its src", (j) => {
      const t = j.timeline as Record<string, unknown[]>;
      return { ...j, timeline: { ...t, assets: t.assets!.map((a) => (a && typeof a === "object" ? { ...a, src: 7 } : a)) } };
    }],
    ["settings missing", (j) => {
      const { settings: _s, ...rest } = j.timeline as Record<string, unknown>;
      return { ...j, timeline: rest };
    }],
    ["scenes is an object", (j) => ({ ...j, scenes: {} })],
    ["title is a number", (j) => ({ ...j, title: 3 })],
  ];
  for (const [name, mutate] of cases) {
    it(name, async () => {
      const base = valid();
      const doc = docOf("doc_media_c")!;
      const r = await call("PATCH", `/api/docs/${doc.id}`, { content: JSON.stringify(mutate(base)) });
      expect(r.status, JSON.stringify(r.json)).toBe(400);
      expect(r.json).toMatchObject({ ok: false, code: "MEDIA_CONTENT_INVALID" });
      expect(contentOf(doc.id)).toBe(doc.content);
    });
  }
  it("the canonical serialization (with null sentinels) is still accepted", async () => {
    const base = valid();
    (base.timeline as Record<string, unknown[]>).clips = [{ id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 5000, gainDb: 0 }, null];
    const r = await call("PATCH", `/api/docs/doc_media_c`, { content: JSON.stringify(base) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(projectOf("doc_media_c").timeline.clips[0]!.outMs).toBe(5000);
  });
});

/* ------------------------------------------------------------------ */
/* #2 policy exemption = project owner only                            */
/* ------------------------------------------------------------------ */

function seedMemberProject(locked: boolean) {
  srv.store.mutate("seed_member_project", (snap) => {
    snap.projects.push({
      id: "prj_member",
      name: "成员项目",
      memberFriendIds: [],
      ownerNodeId: "node_project_owner_friend",
      createdAt: Date.now(),
      contentPolicy: { allowMemberDocEdit: !locked, allowMemberSheetWrite: true, allowMemberMiniAppWrite: true, allowMemberExport: true, allowExternalShare: true },
    } as never);
  });
}
const lockMemberProject = () =>
  srv.store.mutate("lock", (snap) => {
    snap.projects.find((p) => p.id === "prj_member")!.contentPolicy.allowMemberDocEdit = false;
  });

describe("R3 #2 · a member with write access on their own desktop is bound by the project policy", () => {
  it("PATCH of a locked project's media doc from the member's own desktop → approval card, zero writes", async () => {
    seedMemberProject(true);
    const doc = seedClipDoc({ projectId: "prj_member", grant: "write" });
    const p = projectOf(doc.id);
    p.timeline.clips[0]!.outMs = 4000;
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: serializeMediaProject(p) });
    expect(r.json, JSON.stringify(r.json)).toMatchObject(approval);
    expect(contentOf(doc.id)).toBe(doc.content);
  });

  it("member submits through the cut route (tts) in a locked project → approval card, no review, no attachment", async () => {
    seedMemberProject(true);
    const doc = seedClipDoc({ projectId: "prj_member", grant: "write" });
    setMediaRuntimeSeamsForTests({ synthesize: async () => ({ audioBuffer: Buffer.from("ID3fake"), mimeType: "audio/mpeg" }) });
    const reviews0 = srv.store.getSnapshot().reviewDiffs.length;
    const r = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "旁白", startMs: 0 });
    expect(r.json, JSON.stringify(r.json)).toMatchObject(approval);
    expect(srv.store.getSnapshot().reviewDiffs.length).toBe(reviews0);
    expect(contentOf(doc.id)).toBe(doc.content);
  });

  it("member accepts a hunk after the project got locked → approval card, hunk stays pending, zero writes", async () => {
    seedBot("bot_ai");
    seedMemberProject(false);
    const doc = seedClipDoc({ projectId: "prj_member", grant: "write" });
    await tick();
    const ai = await call("POST", `/api/docs/${doc.id}/media/ai-ops`, { baseVersionId: headOf(doc.id), ops: [{ op: "trim_clip", clipId: "clp_1", outMs: 8000 }] }, bot("bot_ai"));
    expect(ai.json, JSON.stringify(ai.json)).toMatchObject({ ok: true });
    const reviewId = (ai.json.reviewDiff as { id: string }).id;
    lockMemberProject();
    const head0 = headOf(doc.id);
    const hunkId = srv.store.getSnapshot().reviewDiffs.find((r) => r.id === reviewId)!.hunks![0]!.id;
    const acc = await call("POST", `/api/reviews/${reviewId}/hunks/${hunkId}`, { decision: "accept" });
    expect(acc.json, JSON.stringify(acc.json)).toMatchObject(approval);
    const all = await call("POST", `/api/reviews/${reviewId}/resolve`, { action: "accept" });
    expect(all.json, JSON.stringify(all.json)).toMatchObject(approval);
    expect(contentOf(doc.id)).toBe(doc.content);
    expect(headOf(doc.id)).toBe(head0);
    expect(srv.store.getSnapshot().reviewDiffs.find((r) => r.id === reviewId)!.hunks!.every((h) => h.status === "pending")).toBe(true);
  });

  it("director frame generation for a locked project's doc → approval card (same write gate)", async () => {
    seedMemberProject(true);
    const doc = seedClipDoc({ projectId: "prj_member", grant: "write" });
    const r = await call("POST", "/api/media/generate-frame", { docId: doc.id, prompt: "海边日落" });
    expect(r.json, JSON.stringify(r.json)).toMatchObject(approval);
    seedBot("bot_f");
    const viaBot = await call("POST", "/api/media/generate-frame", { docId: doc.id, prompt: "海边日落" }, bot("bot_f"));
    expect(viaBot.json, JSON.stringify(viaBot.json)).toMatchObject(approval);
  });

  it("the project owner acting directly is still exempt (policy author)", async () => {
    seedLockedProject(); // no ownerNodeId → owned by this node
    const doc = seedClipDoc({ projectId: "prj_locked" });
    // (the generic doc PATCH keeps its stricter upstream rule: a locked project's docs are PATCHed by nobody)
    setMediaRuntimeSeamsForTests({ synthesize: async () => ({ audioBuffer: Buffer.from("ID3fake"), mimeType: "audio/mpeg" }) });
    const r = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "旁白", startMs: 0 });
    expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true });
    const frame = await call("POST", "/api/media/generate-frame", { docId: doc.id, prompt: "海边日落" });
    expect(frame.json.code).not.toBe("FORBIDDEN_NEEDS_APPROVAL");
  });
});

/* ------------------------------------------------------------------ */
/* #6 no checkpoint, no conversion                                     */
/* ------------------------------------------------------------------ */

describe("R3 #6 · a first v2 write is refused when the v1 checkpoint cannot be persisted", () => {
  const dropVault = () => Object.defineProperty(srv.store, "vault", { value: null, configurable: true });

  it("generic PATCH: vault unavailable → refused with a structured code, the v1 body is kept byte for byte", async () => {
    await tick();
    const doc = seedClipDoc({ content: V1 });
    dropVault();
    const v2 = serializeMediaProject(parseMediaContent(V1).project);
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: v2 });
    expect(r.status, JSON.stringify(r.json)).toBe(503);
    expect(r.json).toMatchObject({ ok: false, code: "MEDIA_CHECKPOINT_UNAVAILABLE" });
    expect(contentOf(doc.id)).toBe(V1);
  });

  it("cut route (tts) and any store-level conversion are refused the same way; v2→v2 edits still work", async () => {
    await tick();
    const doc = seedClipDoc({ content: V1 });
    dropVault();
    setMediaRuntimeSeamsForTests({ synthesize: async () => ({ audioBuffer: Buffer.from("ID3fake"), mimeType: "audio/mpeg" }) });
    const r = await call("POST", `/api/docs/${doc.id}/media/tts`, { text: "旁白", startMs: 0 });
    expect(r.json.ok, JSON.stringify(r.json)).toBe(false);
    expect(contentOf(doc.id)).toBe(V1);
    expect(() =>
      srv.store.mutate("internal_write", (snap) => {
        snap.docs.find((d) => d.id === doc.id)!.content = serializeMediaProject(parseMediaContent(V1).project);
      }),
    ).toThrow(/检查点|checkpoint/i);
    expect(contentOf(doc.id)).toBe(V1);
    // an already-v2 project is not a migration: editing it needs no checkpoint
    const v2doc = srv.store.mutate("seed_v2", (snap) => {
      const d = { ...structuredClone(snap.docs.find((x) => x.id === doc.id)!), id: "doc_media_v2", content: serializeMediaProject(parseMediaContent(V1).project) };
      snap.docs.push(d);
      return structuredClone(d);
    });
    const p = parseMediaContent(v2doc.content).project;
    p.title = "改名";
    const ok = await call("PATCH", `/api/docs/${v2doc.id}`, { content: serializeMediaProject(p) });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
  });
});
