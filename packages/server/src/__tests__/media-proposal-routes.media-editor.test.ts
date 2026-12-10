import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { computeEdl, createDefaultMediaProject, parseMediaContent, serializeMediaProject, type Bot, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";

/**
 * Track 8 · Astra REJECT round 2 · #6: AI media edits are proposals. The formal project (playback / export source)
 * stays untouched until the user accepts hunks; accept / reject go through the shared review routes with media
 * time anchors, the doc ACL from the request identity, and an atomic, validated, stale-checked landing.
 */
const LAN_HEADER = "x-test-lan-ip";
let dataDir: string;
let outside: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-prop-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-prop-out-"));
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
const _png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0f01f0005000201e5273fdb0000000049454e44ae426082", "hex");

function seedClipDoc(): DocItem {
  const doc = seedMediaDoc();
  srv.store.mutate("seed_clip", (snap) => {
    const d = snap.docs.find((x) => x.id === doc.id)!;
    const p = parseMediaContent(d.content).project;
    p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true });
    p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 10_000, gainDb: 0 });
    d.content = serializeMediaProject(p);
  });
  return srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!;
}
const headOf = (docId: string) => srv.store.vault?.getHead(docId)?.versionId ?? null;
const projectOf = (docId: string) => parseMediaContent(contentOf(docId)).project;
const reviewOf = (id: string) => srv.store.getSnapshot().reviewDiffs.find((r) => r.id === id)!;

async function propose(docId: string) {
  seedBot("bot_ai");
  await new Promise((r) => setTimeout(r, 30));
  const ai = await call("POST", `/api/docs/${docId}/media/ai-ops`, {
    baseVersionId: headOf(docId),
    botId: "bot_ai",
    summary: "去气口 + 英文字幕",
    ops: [
      { op: "cut_ranges", assetId: "ast_v", ranges: [{ startMs: 450, endMs: 800 }], reason: "silence", cutIds: ["cut_a"] },
      { op: "add_track", track: { id: "trk_en", kind: "subtitle", name: "English", lang: "en" } },
      { op: "set_subtitle_cues", trackId: "trk_en", mode: "replace", cues: [{ id: "cue_1", startMs: 0, endMs: 900, text: "Hello" }] },
    ],
  });
  expect(ai.json, JSON.stringify(ai.json)).toMatchObject({ ok: true });
  const review = reviewOf((ai.json.reviewDiff as { id: string }).id);
  const hunk = (entity: string) => review.hunks!.find((h) => h.after.includes(`"${entity}"`) || h.before.includes(`"${entity}"`))!;
  return { review, hunk, ai };
}

describe("AI media proposal: the formal project is untouched until accepted", () => {
  it("ai-ops stores a pending proposal (media time anchors); content, EDL and head are unchanged", async () => {
    const doc = seedClipDoc();
    await new Promise((r) => setTimeout(r, 30));
    const before = contentOf(doc.id);
    const edl0 = computeEdl(projectOf(doc.id));
    const { review, hunk, ai } = await propose(doc.id);
    expect(contentOf(doc.id)).toBe(before);
    expect(computeEdl(projectOf(doc.id))).toEqual(edl0);
    expect(review.status).toBe("pending");
    expect(review.hunks).toHaveLength(3);
    expect(review.hunks!.every((h) => h.anchor.kind === "media" && h.status === "pending")).toBe(true);
    expect(hunk("cut_a").anchor).toEqual({ kind: "media", trackId: "trk_v1", startMs: 450, endMs: 800 });
    // the route answers with the formal project, not the AI result
    expect((ai.json.project as { timeline: { cuts: unknown[] } }).timeline.cuts).toHaveLength(0);
    // pre-AI checkpoint recorded
    expect(review.baseVersionId).toBeTruthy();
  });

  it("accepting hunks lands exactly those entities on the formal project (new version); dependency order is enforced", async () => {
    const doc = seedClipDoc();
    const { review, hunk } = await propose(doc.id);
    const before = contentOf(doc.id);
    const lone = await call("POST", `/api/reviews/${review.id}/hunks/${hunk("cue_1").id}`, { decision: "accept" });
    expect(lone.status).toBe(409);
    expect(lone.json).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(contentOf(doc.id)).toBe(before);
    expect(reviewOf(review.id).hunks!.every((h) => h.status === "pending")).toBe(true);

    const head0 = headOf(doc.id);
    const cut = await call("POST", `/api/reviews/${review.id}/hunks/${hunk("cut_a").id}`, { decision: "accept" });
    expect(cut.status, JSON.stringify(cut.json)).toBe(200);
    expect(projectOf(doc.id).timeline.cuts.map((c) => c.id)).toEqual(["cut_a"]);
    expect(projectOf(doc.id).timeline.cues).toHaveLength(0);
    expect(computeEdl(projectOf(doc.id)).durationMs).toBe(10_000 - 350);
    await new Promise((r) => setTimeout(r, 30));
    expect(headOf(doc.id)).not.toBe(head0);
    expect(reviewOf(review.id).status).toBe("pending");

    expect((await call("POST", `/api/reviews/${review.id}/hunks/${hunk("trk_en").id}`, { decision: "accept" })).status).toBe(200);
    expect((await call("POST", `/api/reviews/${review.id}/hunks/${hunk("cue_1").id}`, { decision: "accept" })).status).toBe(200);
    expect(projectOf(doc.id).timeline.cues.map((c) => c.id)).toEqual(["cue_1"]);
    expect(reviewOf(review.id).status).toBe("accepted");
  });

  it("rejecting writes nothing; all rejected → review reverted", async () => {
    const doc = seedClipDoc();
    const { review } = await propose(doc.id);
    const before = contentOf(doc.id);
    for (const h of review.hunks!) expect((await call("POST", `/api/reviews/${review.id}/hunks/${h.id}`, { decision: "reject" })).status).toBe(200);
    expect(contentOf(doc.id)).toBe(before);
    expect(reviewOf(review.id).status).toBe("reverted");
  });

  it("a hunk whose entity the user edited after the proposal is stale on accept (user edit wins)", async () => {
    const doc = seedClipDoc();
    seedBot("bot_ai");
    await new Promise((r) => setTimeout(r, 30));
    const ai = await call("POST", `/api/docs/${doc.id}/media/ai-ops`, { baseVersionId: headOf(doc.id), botId: "bot_ai", ops: [{ op: "trim_clip", clipId: "clp_1", outMs: 8000 }] });
    expect(ai.json).toMatchObject({ ok: true });
    const review = reviewOf((ai.json.reviewDiff as { id: string }).id);
    const p = projectOf(doc.id);
    p.timeline.clips[0]!.gainDb = -6;
    expect((await call("PATCH", `/api/docs/${doc.id}`, { content: serializeMediaProject(p) })).status).toBe(200);
    const out = await call("POST", `/api/reviews/${review.id}/hunks/${review.hunks![0]!.id}`, { decision: "accept" });
    expect(out.status).toBe(409);
    expect(projectOf(doc.id).timeline.clips[0]).toMatchObject({ outMs: 10_000, gainDb: -6 });
  });

  it("resolving the whole review accepts every pending hunk atomically", async () => {
    const doc = seedClipDoc();
    const { review } = await propose(doc.id);
    const out = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" });
    expect(out.status, JSON.stringify(out.json)).toBe(200);
    const p = projectOf(doc.id);
    expect(p.timeline.cuts).toHaveLength(1);
    expect(p.timeline.cues).toHaveLength(1);
    expect(reviewOf(review.id).status).toBe("accepted");
  });

  it("deciding requires a trusted caller with write access to the media doc", async () => {
    const doc = seedClipDoc();
    const { review, hunk } = await propose(doc.id);
    const before = contentOf(doc.id);
    const lan = await call("POST", `/api/reviews/${review.id}/hunks/${hunk("cut_a").id}`, { decision: "accept" }, { [LAN_HEADER]: "192.168.1.30" });
    expect(lan.status).toBe(401);
    seedBot("bot_ro", { write: false });
    srv.store.mutate("friend_bot", (snap) => {
      snap.bots.find((b) => b.id === "bot_ro")!.ownerId = "u_friend";
    });
    const ro = await call("POST", `/api/reviews/${review.id}/hunks/${hunk("cut_a").id}`, { decision: "accept" }, bot("bot_ro"));
    expect(ro.json.ok).toBe(false);
    expect(contentOf(doc.id)).toBe(before);
    expect(reviewOf(review.id).hunks!.every((h) => h.status === "pending")).toBe(true);
  });
});
