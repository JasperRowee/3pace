import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDefaultMediaProject, parseMediaContent, serializeMediaProject, type Bot, type DocItem, type FileContextCapsule } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { decideMediaReview, normalizeIncomingContextCapsule, renderDocSelectionForBot } from "../tool-doc-ops.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 8 · media_apply_ops: AI timeline edits go through the same chain as doc_apply_ops (bot call policy → project
 * content policy → file access → strict approval), are refused when stale (baseVersionId ≠ head), checkpoint the
 * pre-AI version, link the forced after-version and record one review hunk per timeline entity.
 */
const BOT = "bot_media_ops";
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function project() {
  const p = createDefaultMediaProject("访谈粗剪");
  p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true });
  p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 10_000, gainDb: 0 });
  p.timeline.transcripts.push({
    assetId: "ast_v",
    lang: "zh",
    engine: "test",
    precision: "word",
    words: [
      { id: "w_1", text: "大家", startMs: 0, endMs: 400 },
      { id: "w_2", text: "嗯", startMs: 450, endMs: 800 },
      { id: "w_3", text: "好。", startMs: 2000, endMs: 2400 },
    ],
  });
  return p;
}

function setup(opts: { allowWrite?: boolean; owner?: "me" | "friend"; kind?: "media" | "doc"; content?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-media-ops-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT,
      name: "剪辑 Bot",
      ownerId: snap.me.id,
      dmThreadId: `th_dm_${BOT}`,
      busy: false,
      skillIds: [],
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: opts.allowWrite ?? true,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot);
  });
  const crud = handleAssetAndStudioMutations(store);
  const doc = crud.createDoc({ title: "访谈粗剪", kind: opts.kind ?? "media", content: opts.content ?? serializeMediaProject(project()) }).doc;
  if (opts.owner === "friend") {
    store.mutate("seed_owner", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.ownerId = "u_friend";
      d.ownerName = "Friend";
      d.grants = [];
    });
  }
  return { store, doc };
}

const docOf = (store: ThreePaceStore, id: string): DocItem => store.getSnapshot().docs.find((d) => d.id === id)!;
const headOf = (store: ThreePaceStore, docId: string): string | null => store.vault?.getHead(docId)?.versionId ?? null;
const projectOf = (store: ThreePaceStore, id: string) => parseMediaContent(docOf(store, id).content).project;

function apply(store: ThreePaceStore, args: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const withBase = "baseVersionId" in args ? args : { ...args, baseVersionId: headOf(store, String(args.docId)) };
  return invokeRegisteredTool(store, { tool: "media_apply_ops", botId: BOT, ...extra, args: withBase });
}

describe("media_apply_ops", () => {
  it("is registered on the doc_write surface; media_read_project is read-only", () => {
    expect(TOOL_DESCRIPTORS.find((d) => d.name === "media_apply_ops")).toMatchObject({ category: "media", surface: "doc_write" });
    expect(TOOL_DESCRIPTORS.find((d) => d.name === "media_read_project")).toMatchObject({ category: "media", surface: "read" });
  });

  it("applies a batch, checkpoints the pre-AI version and records one pending hunk per entity", () => {
    const { store, doc } = setup();
    const before = docOf(store, doc.id).content;
    const res = apply(store, {
      docId: doc.id,
      summary: "粗剪：删掉口头禅并加字幕",
      ops: [
        { op: "cut_ranges", assetId: "ast_v", ranges: [{ startMs: 450, endMs: 800 }], reason: "text_delete", wordIds: ["w_2"], cutIds: ["cut_um"] },
        { op: "set_subtitle_cues", trackId: "trk_s1", mode: "replace", cues: [{ id: "cue_1", startMs: 0, endMs: 2400, text: "大家好。" }] },
      ],
    });
    expect(res, String(res.reason)).toMatchObject({ ok: true, status: "executed", code: "OK" });
    // a proposal: the formal project is untouched
    expect(docOf(store, doc.id).content).toBe(before);
    const review = store.getSnapshot().reviewDiffs[0]!;
    expect(review).toMatchObject({ docId: doc.id, status: "pending", beforeText: before });
    expect(review.mediaProposal).toBeTruthy();
    expect(review.hunks).toHaveLength(2);
    expect(review.hunks!.every((h) => h.anchor.kind === "media")).toBe(true);
    expect(review.baseVersionId).toBeTruthy();
    // rejecting the subtitle hunk writes nothing; accepting the cut lands only the cut
    const subHunk = review.hunks!.find((h) => h.after.includes("cue_1"))!;
    const cutHunk = review.hunks!.find((h) => h.after.includes("cut_um"))!;
    const decide = (hunkId: string, decision: "accept" | "reject") =>
      store.mutate("decide", (s, helpers) => decideMediaReview(s, helpers, { reviewId: review.id, hunkIds: [hunkId], decision, actorId: s.me.id, actorKind: "person" }));
    expect(decide(subHunk.id, "reject").ok).toBe(true);
    expect(docOf(store, doc.id).content).toBe(before);
    expect(decide(cutHunk.id, "accept").ok).toBe(true);
    const after = projectOf(store, doc.id);
    expect(after.timeline.cues).toEqual([]);
    expect(after.timeline.cuts.map((c) => c.id)).toEqual(["cut_um"]);
    expect(store.getSnapshot().reviewDiffs[0]!.status).toBe("partial");
  });

  it("macros: subtitles_from_transcript and auto_cut_silences (from cached peaks) expand to plain ops", () => {
    const { store, doc } = setup();
    const res = apply(store, {
      docId: doc.id,
      ops: [],
      macros: [{ macro: "subtitles_from_transcript", assetId: "ast_v", trackId: "trk_s1" }],
    });
    expect(res, String(res.reason)).toMatchObject({ ok: true });
    expect(projectOf(store, doc.id).timeline.cues).toEqual([]);
    const rev = store.getSnapshot().reviewDiffs[0]!;
    store.mutate("accept_all", (s, helpers) => decideMediaReview(s, helpers, { reviewId: rev.id, hunkIds: null, decision: "accept", actorId: s.me.id, actorKind: "person" }));
    expect(projectOf(store, doc.id).timeline.cues.map((c) => c.text)).toEqual(["大家嗯好。"]);
    const silence = apply(store, { docId: doc.id, ops: [], macros: [{ macro: "auto_cut_silences", assetId: "ast_v" }] });
    // no peaks have been computed for this asset yet: explicit, nothing written
    expect(silence).toMatchObject({ ok: false, code: "PEAKS_NOT_READY" });
  });

  it("stale baseVersionId → DIFF_STALE with the head + current project, nothing written", () => {
    const { store, doc } = setup();
    const content = docOf(store, doc.id).content;
    const res = apply(store, { docId: doc.id, baseVersionId: "v_stale", ops: [{ op: "set_clip_props", clipId: "clp_1", gainDb: -3 }] });
    expect(res).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect((res.data as { headVersionId: string | null }).headVersionId).toBe(headOf(store, doc.id));
    expect((res.data as { project: { timeline: unknown } }).project.timeline).toBeTruthy();
    expect(docOf(store, doc.id).content).toBe(content);
  });

  it("refuses non-media docs, asset/transcript/patch ops from AI, and invalid batches (atomic)", () => {
    const { store, doc } = setup({ kind: "doc", content: "# x" });
    expect(apply(store, { docId: doc.id, ops: [] })).toMatchObject({ ok: false, code: "BAD_OPS" });
    const m = setup();
    const content = docOf(m.store, m.doc.id).content;
    for (const op of [
      { op: "add_asset", asset: { kind: "video", src: "/api/attachments/att_x/secret.mp4", name: "s", durationMs: 1, hasAudio: false, hasVideo: true } },
      { op: "set_transcript", transcript: { assetId: "ast_v", lang: "zh", engine: "x", precision: "word", words: [] } },
      { op: "_patch", changes: [] },
    ]) {
      expect(apply(m.store, { docId: m.doc.id, ops: [op] })).toMatchObject({ ok: false, code: "BAD_OPS" });
    }
    expect(apply(m.store, { docId: m.doc.id, ops: [{ op: "set_clip_props", clipId: "clp_1", gainDb: -3 }, { op: "trim_clip", clipId: "clp_1", outMs: 99_000 }] })).toMatchObject({ ok: false, code: "CLIP_RANGE" });
    expect(docOf(m.store, m.doc.id).content).toBe(content);
    expect(m.store.getSnapshot().reviewDiffs).toHaveLength(0);
  });

  it("a bot without doc-write policy (called by another member) and a caller without file access get an ActionCard (never a silent 403)", () => {
    const { store, doc } = setup({ allowWrite: false });
    store.mutate("seed_grant", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.grants = [{ targetKind: "friend", targetId: "u_friend", access: "write" } as never];
    });
    const content = docOf(store, doc.id).content;
    const res = apply(store, { docId: doc.id, ops: [{ op: "set_clip_props", clipId: "clp_1", gainDb: -3 }] }, { callerUserId: "u_friend" });
    expect(res).toMatchObject({ ok: false, status: "confirmation_required" });
    expect((res.actionCard as { id?: string })?.id).toBeTruthy();
    expect(docOf(store, doc.id).content).toBe(content);
    // the local owner asking about a doc owned by a friend (no grant): file access denies with a card
    const friend = setup({ owner: "friend" });
    const r2 = apply(friend.store, { docId: friend.doc.id, ops: [{ op: "set_clip_props", clipId: "clp_1", gainDb: -3 }] }, { callerUserId: friend.store.getSnapshot().me.id });
    expect(r2).toMatchObject({ ok: false, status: "confirmation_required" });
    expect(friend.store.getSnapshot().reviewDiffs).toHaveLength(0);
  });

  it("migrates a v1 storyboard on the first AI write; the original v1 body stays in the version history", () => {
    const v1 = JSON.stringify({ version: 1, title: "旧分镜", aspectRatio: "16:9", stylePreset: "x", fps: 24, characters: [], renderedVideo: null, scenes: [{ id: "scene-1", title: "开场", durationSec: 3 }] });
    const { store, doc } = setup({ content: v1 });
    const res = apply(store, { docId: doc.id, ops: [{ op: "add_track", track: { id: "trk_en", kind: "subtitle", name: "English", lang: "en" } }] });
    expect(res, String(res.reason)).toMatchObject({ ok: true });
    const review = store.getSnapshot().reviewDiffs[0]!;
    const versions = store.vault!.listVersions(doc.id);
    const base = versions.find((v) => v.id === review.baseVersionId)!;
    expect(base).toBeTruthy();
    expect((store.vault!.getVersion(doc.id, base.id)!.body as { content: string }).content).toBe(v1);
    expect(projectOf(store, doc.id).scenes[0]!.title).toBe("开场");
  });

  it("media_read_project returns the head + a bounded project summary", () => {
    const { store, doc } = setup();
    const res = invokeRegisteredTool(store, { tool: "media_read_project", botId: BOT, args: { docId: doc.id } });
    expect(res).toMatchObject({ ok: true });
    const data = res.data as { headVersionId: string | null; project: { timeline: { clips: unknown[] } }; edl: { durationMs: number } };
    expect(data.headVersionId).toBe(headOf(store, doc.id));
    expect(data.project.timeline.clips).toHaveLength(1);
    expect(data.edl.durationMs).toBe(10_000);
  });
});

describe("media selection capsule → bot turn", () => {
  it("server stamps the head for a media selection and renders the media_apply_ops contract", () => {
    const { store, doc } = setup();
    const raw: FileContextCapsule = {
      targetKind: "doc",
      targetId: doc.id,
      title: doc.title,
      serverHeadVersionId: "forged",
      authorizedReaders: ["forged-user"],
      editor: { v: 1, editorKind: "media", targetId: doc.id, source: "doc", title: doc.title, baseVersionId: headOf(store, doc.id), anchor: { kind: "media", trackId: "trk_v1", startMs: 0, endMs: 1000 }, excerpt: "大家 嗯", label: "0s-1s" },
    };
    const capsule = normalizeIncomingContextCapsule(raw, ["u_me"], {
      getDoc: (id) => store.getSnapshot().docs.find((d) => d.id === id),
      headOf: (id) => headOf(store, id),
      canRead: () => true,
    })!;
    expect(capsule.authorizedReaders).toEqual(["u_me"]);
    expect(capsule.serverHeadVersionId).toBe(headOf(store, doc.id));
    const text = renderDocSelectionForBot(docOf(store, doc.id), capsule)!;
    expect(text).toContain("media_apply_ops");
    expect(text).toContain(`docId="${doc.id}"`);
    expect(text).toContain("clp_1");
    expect(text).toContain("w_2");
    // a reader who may not read the doc gets no selection stamped
    const denied = normalizeIncomingContextCapsule(raw, ["u_x"], { getDoc: (id) => store.getSnapshot().docs.find((d) => d.id === id), headOf: () => "h", canRead: () => false })!;
    expect(denied.editor).toBeUndefined();
  });
});
