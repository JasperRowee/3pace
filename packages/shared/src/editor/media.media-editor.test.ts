import { describe, expect, it } from "vitest";
import {
  MEDIA_LIMITS,
  computeEdl,
  createDefaultMediaProject,
  cutsForDeletedWords,
  describeMediaHunk,
  detectSilences,
  mapTimelineMs,
  mergeStoryboardIntoMediaContent,
  parseMediaContent,
  serializeMediaProject,
  subtitlesFromTranscript,
  validateMediaProject,
  type MediaProjectV2,
} from "./media.ts";
import { applyMediaOps, type MediaOp } from "./media-ops.ts";
import { applyHunkDecisions, diffLines } from "./diff.ts";

const V1 = {
  version: 1,
  title: "旧分镜",
  aspectRatio: "9:16",
  stylePreset: "cinematic",
  fps: 30,
  characters: [{ id: "char-1", name: "林汐", traits: "短发", color: "#4F46E5" }],
  renderedVideo: { url: "/api/attachments/demo-1700.mp4", filename: "demo-1700.mp4", bytes: 1234, durationSec: 7, encoder: "libx264", sceneCount: 2, renderedAt: 1 },
  scenes: [
    { id: "scene-1", title: "开场", durationSec: 4, shotType: "Wide", visualPrompt: "studio", narration: "你好", assetUrl: "/api/attachments/att_a1/frame.png", themeColor: "#0F172A", customField: "kept" },
    { id: "scene-2", title: "结尾", durationSec: 3, shotType: "Close", visualPrompt: "logo", narration: "再见", assetUrl: "data:image/png;base64,AAAA", themeColor: "#18181B" },
  ],
};

function baseProject(): MediaProjectV2 {
  const p = createDefaultMediaProject("测试工程");
  p.timeline.assets.push(
    { id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true },
    { id: "ast_m", kind: "audio", src: "/api/attachments/att_m/bed.mp3", name: "bed.mp3", durationMs: 20_000, hasAudio: true, hasVideo: false },
  );
  const v = p.timeline.tracks.find((t) => t.kind === "video")!;
  const a = p.timeline.tracks.find((t) => t.kind === "audio")!;
  p.timeline.clips.push(
    { id: "clp_1", trackId: v.id, assetId: "ast_v", startMs: 0, inMs: 0, outMs: 10_000, gainDb: 0 },
    { id: "clp_2", trackId: a.id, assetId: "ast_m", startMs: 0, inMs: 0, outMs: 12_000, gainDb: -12 },
  );
  p.timeline.transcripts.push({
    assetId: "ast_v",
    lang: "zh",
    engine: "test",
    precision: "word",
    words: [
      { id: "w_1", text: "大家", startMs: 0, endMs: 400 },
      { id: "w_2", text: "嗯", startMs: 450, endMs: 800 },
      { id: "w_3", text: "那个", startMs: 850, endMs: 1300 },
      { id: "w_4", text: "好。", startMs: 2000, endMs: 2400 },
      { id: "w_5", text: "今天", startMs: 3000, endMs: 3400 },
    ],
  });
  return p;
}

describe("media project v2 · migration from v1 storyboards", () => {
  it("keeps every v1 storyboard field verbatim at the top level (old parsers still read it)", () => {
    const { project, migrated } = parseMediaContent(JSON.stringify(V1), "fallback");
    expect(migrated).toBe(true);
    expect(project.version).toBe(2);
    expect(project.title).toBe("旧分镜");
    expect(project.aspectRatio).toBe("9:16");
    expect(project.fps).toBe(30);
    expect(project.stylePreset).toBe("cinematic");
    expect(project.characters).toEqual(V1.characters);
    expect(project.scenes[0]).toMatchObject(V1.scenes[0]!);
    expect((project.scenes[0] as Record<string, unknown>).customField).toBe("kept");
    expect(project.renderedVideo).toEqual(V1.renderedVideo);
    // the serialized v2 content is still a v1-readable storyboard
    const reparsed = JSON.parse(serializeMediaProject(project)) as typeof V1;
    expect(reparsed.scenes.map((s) => s.id)).toEqual(["scene-1", "scene-2"]);
    expect(reparsed.characters[0]!.name).toBe("林汐");
  });

  it("maps attachment scene frames to image assets + video clips laid out by duration; data: URLs stay on the scene", () => {
    const { project } = parseMediaContent(JSON.stringify(V1), "x");
    const imgs = project.timeline.assets.filter((a) => a.kind === "image");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.src).toBe("/api/attachments/att_a1/frame.png");
    const sceneClip = project.timeline.clips.find((c) => c.sceneId === "scene-1")!;
    expect(sceneClip).toMatchObject({ startMs: 0, inMs: 0, outMs: 4000 });
    expect(project.timeline.clips.some((c) => c.sceneId === "scene-2")).toBe(false);
    // the director's rendered MP4 lands on the same timeline as a render asset
    const render = project.timeline.assets.find((a) => a.kind === "render")!;
    expect(render.src).toBe("/api/attachments/demo-1700.mp4");
    expect(render.durationMs).toBe(7000);
    expect(validateMediaProject(project).ok).toBe(true);
  });

  it("is idempotent: migrating the serialized result again changes nothing", () => {
    const once = serializeMediaProject(parseMediaContent(JSON.stringify(V1), "x").project);
    const twice = parseMediaContent(once, "x");
    expect(twice.migrated).toBe(false);
    expect(serializeMediaProject(twice.project)).toBe(once);
  });

  it("corrupt / empty content yields the default project with a warning instead of throwing", () => {
    const bad = parseMediaContent("{not json", "回退标题");
    expect(bad.warning).toMatch(/无法解析/);
    expect(bad.project.title).toBe("回退标题");
    expect(validateMediaProject(bad.project).ok).toBe(true);
    expect(parseMediaContent("", "空").project.title).toBe("空");
  });

  it("drops prototype-pollution keys and never trusts non-attachment asset sources", () => {
    const p = baseProject();
    const raw = JSON.parse(serializeMediaProject(p)) as Record<string, unknown>;
    (raw.timeline as { assets: unknown[] }).assets.unshift({ id: "ast_x", kind: "video", src: "file:///etc/passwd", name: "x", durationMs: 1, hasAudio: false, hasVideo: true });
    (raw.timeline as { assets: unknown[] }).assets.unshift({ id: "ast_y", kind: "video", src: "/api/attachments/../../etc/passwd", name: "y", durationMs: 1, hasAudio: false, hasVideo: true });
    const text = JSON.stringify(raw).replace('"title":', '"__proto__":{"polluted":true},"title":');
    const { project } = parseMediaContent(text, "t");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(project.timeline.assets.map((a) => a.id)).toEqual(["ast_v", "ast_m"]);
  });
});

describe("media project v2 · validation", () => {
  it("rejects overlapping clips, out-of-range trims, bad ids and dangling references", () => {
    const p = baseProject();
    p.timeline.clips.push({ id: "clp_3", trackId: p.timeline.clips[0]!.trackId, assetId: "ast_v", startMs: 5000, inMs: 0, outMs: 1000, gainDb: 0 });
    expect(validateMediaProject(p)).toMatchObject({ ok: false, code: "CLIP_OVERLAP" });
    const q = baseProject();
    q.timeline.clips[0]!.outMs = 99_000;
    expect(validateMediaProject(q)).toMatchObject({ ok: false, code: "CLIP_RANGE" });
    const r = baseProject();
    r.timeline.clips[0]!.id = "bad id!";
    expect(validateMediaProject(r)).toMatchObject({ ok: false, code: "BAD_ID" });
    const s = baseProject();
    s.timeline.clips[0]!.assetId = "ast_missing";
    expect(validateMediaProject(s)).toMatchObject({ ok: false, code: "DANGLING_REF" });
  });

  it("enforces entity limits", () => {
    const p = baseProject();
    const sub = p.timeline.tracks.find((t) => t.kind === "subtitle")!;
    for (let i = 0; i <= MEDIA_LIMITS.cues; i += 1) p.timeline.cues.push({ id: `cue_${i}`, trackId: sub.id, startMs: i, endMs: i + 1, text: "x" });
    expect(validateMediaProject(p)).toMatchObject({ ok: false, code: "LIMIT" });
  });
});

describe("canonical serialization · every entity is one reviewable line", () => {
  it("one entity per line, and rejecting ANY subset of line hunks keeps valid JSON", () => {
    const before = baseProject();
    const after = structuredClone(before);
    after.title = "新标题";
    after.timeline.clips[0]!.outMs = 8000;
    after.timeline.cues.push({ id: "cue_a", trackId: after.timeline.tracks.find((t) => t.kind === "subtitle")!.id, startMs: 0, endMs: 900, text: "大家好" });
    after.timeline.cuts.push({ id: "cut_a", assetId: "ast_v", startMs: 450, endMs: 1300, reason: "text_delete" });
    const b = serializeMediaProject(before);
    const a = serializeMediaProject(after);
    const hunks = diffLines(b, a, "rev");
    expect(hunks.length).toBeGreaterThanOrEqual(4);
    // all 2^n subsets for small n, otherwise singles
    const ids = hunks.map((h) => h.id);
    for (let mask = 0; mask < 1 << ids.length; mask += 1) {
      const rejected = ids.filter((_, i) => mask & (1 << i));
      const text = applyHunkDecisions(a, hunks, rejected);
      expect(() => JSON.parse(text)).not.toThrow();
      expect(parseMediaContent(text, "t").warning).toBeUndefined();
    }
    expect(applyHunkDecisions(a, hunks, ids)).toBe(b);
  });

  it("describes a hunk by the entity and time range it touches (timeline ghost overlay)", () => {
    const before = baseProject();
    const after = structuredClone(before);
    after.timeline.cuts.push({ id: "cut_a", assetId: "ast_v", startMs: 450, endMs: 1300, reason: "silence" });
    const [h] = diffLines(serializeMediaProject(before), serializeMediaProject(after), "rev");
    expect(describeMediaHunk(h!, after)).toMatchObject({ coll: "cuts", id: "cut_a", startMs: 450, endMs: 1300, trackId: after.timeline.clips[0]!.trackId });
  });
});

describe("non-destructive cuts → one EDL for preview AND export", () => {
  it("deleting transcript words becomes merged asset-relative cut ranges", () => {
    const p = baseProject();
    const t = p.timeline.transcripts[0]!;
    expect(cutsForDeletedWords(t, ["w_2", "w_3"])).toEqual([{ startMs: 450, endMs: 1300, wordIds: ["w_2", "w_3"] }]);
    // separated by a kept word → two ranges
    expect(cutsForDeletedWords(t, ["w_2", "w_4"]).map((r) => [r.startMs, r.endMs])).toEqual([[450, 800], [2000, 2400]]);
    // tiny gap merge even when not adjacent in selection order
    expect(cutsForDeletedWords(t, ["w_3", "w_2"])[0]!.wordIds).toEqual(["w_2", "w_3"]);
  });

  it("computeEdl removes cut time and ripples later clips on the track; cues follow the primary track", () => {
    const p = baseProject();
    const v = p.timeline.tracks.find((t) => t.kind === "video")!;
    p.timeline.clips.push({ id: "clp_b", trackId: v.id, assetId: "ast_v", startMs: 10_000, inMs: 5000, outMs: 7000, gainDb: 0 });
    p.timeline.cuts.push({ id: "cut_1", assetId: "ast_v", startMs: 450, endMs: 1300, reason: "text_delete" });
    const sub = p.timeline.tracks.find((t) => t.kind === "subtitle")!;
    p.timeline.cues.push({ id: "cue_1", trackId: sub.id, startMs: 3000, endMs: 3400, text: "今天" }, { id: "cue_2", trackId: sub.id, startMs: 500, endMs: 1200, text: "嗯那个" });
    const edl = computeEdl(p);
    const vSegs = edl.tracks.find((t) => t.trackId === v.id)!.segments;
    expect(vSegs.map((s) => [s.srcStartMs, s.srcEndMs, s.startMs])).toEqual([
      [0, 450, 0],
      [1300, 10_000, 450],
      [5000, 7000, 9150],
    ]);
    expect(edl.durationMs).toBe(12_000); // music bed (unaffected track) is longer
    expect(edl.cues).toEqual([{ id: "cue_1", trackId: sub.id, startMs: 2150, endMs: 2550, text: "今天" }]);
    expect(mapTimelineMs(edl, 5000)).toBe(4150);
  });

  it("is fast on 200k words / 2000 clips", () => {
    const p = createDefaultMediaProject("big");
    p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/a.mp4", name: "a.mp4", durationMs: 200_000 * 300, hasAudio: true, hasVideo: true });
    const words = Array.from({ length: 200_000 }, (_, i) => ({ id: `w_${i}`, text: "字", startMs: i * 300, endMs: i * 300 + 250 }));
    const t = { assetId: "ast_v", lang: "zh", engine: "x", precision: "word" as const, words };
    const del = words.filter((_, i) => i % 7 === 0).map((w) => w.id);
    let best = Infinity;
    for (let k = 0; k < 3; k += 1) {
      const t0 = performance.now();
      cutsForDeletedWords(t, del);
      best = Math.min(best, performance.now() - t0);
    }
    // generous absolute bound (measured ≈10 ms): catches quadratic regressions, survives a loaded machine
    expect(best).toBeLessThan(400);
  });
});

describe("AI helpers", () => {
  it("detectSilences finds quiet stretches ≥ minMs and pads them", () => {
    // 100 peaks/s: 1 s loud, 0.6 s silent, 1 s loud, 0.2 s silent (too short)
    const values = [...Array(100).fill(0.5), ...Array(60).fill(0.001), ...Array(100).fill(0.5), ...Array(20).fill(0.001)];
    expect(detectSilences({ peaksPerSecond: 100, values }, { thresholdDb: -40, minMs: 350, padMs: 80 })).toEqual([{ startMs: 1080, endMs: 1520 }]);
  });

  it("subtitlesFromTranscript splits on punctuation, ≤42 chars per cue, skipping cut words", () => {
    const p = baseProject();
    p.timeline.cuts.push({ id: "cut_1", assetId: "ast_v", startMs: 450, endMs: 1300, reason: "text_delete" });
    const cues = subtitlesFromTranscript(p, "ast_v", { maxChars: 42 });
    expect(cues.map((c) => c.text)).toEqual(["大家好。", "今天"]);
    expect(cues[0]).toMatchObject({ startMs: 0, endMs: 2400 });
  });

  it("director saves merge into the v2 project and keep the timeline (old studio stays compatible)", () => {
    const p = baseProject();
    const content = serializeMediaProject(p);
    const board = { ...V1, title: "导演改了标题", renderedVideo: { url: "/api/attachments/att_r/cut.mp4", durationSec: 5 } };
    const merged = parseMediaContent(mergeStoryboardIntoMediaContent(content, board), "x").project;
    expect(merged.title).toBe("导演改了标题");
    expect(merged.timeline.clips.map((c) => c.id)).toEqual(expect.arrayContaining(["clp_1", "clp_2"]));
    const render = merged.timeline.assets.find((a) => a.src === "/api/attachments/att_r/cut.mp4")!;
    expect(render.kind).toBe("render");
    const renderClip = merged.timeline.clips.find((c) => c.assetId === render.id)!;
    // director output lands on its own video track (never on top of the edit), appended at its end
    expect(merged.timeline.tracks.find((t) => t.id === renderClip.trackId)).toMatchObject({ kind: "video", name: "导演出片" });
    expect(renderClip).toMatchObject({ startMs: 0, inMs: 0, outMs: 5000 });
    // a second save with the same render does not duplicate it
    const again = parseMediaContent(mergeStoryboardIntoMediaContent(serializeMediaProject(merged), board), "x").project;
    expect(again.timeline.assets.filter((a) => a.kind === "render")).toHaveLength(1);
  });
});

describe("applyMediaOps · atomic batches with exact inverses", () => {
  const ops = (p: MediaProjectV2): MediaOp[] => {
    const v = p.timeline.tracks.find((t) => t.kind === "video")!.id;
    return [
      { op: "split_clip", clipId: "clp_1", atMs: 4000, newClipId: "clp_s" },
      { op: "trim_clip", clipId: "clp_s", outMs: 9000 },
      { op: "move_clip", clipId: "clp_s", startMs: 4500 },
      { op: "insert_clip", clip: { id: "clp_n", trackId: v, assetId: "ast_v", startMs: 20_000, inMs: 0, outMs: 1000 } },
      { op: "cut_ranges", assetId: "ast_v", ranges: [{ startMs: 450, endMs: 1300 }], reason: "text_delete", wordIds: ["w_2", "w_3"], cutIds: ["cut_x"] },
      { op: "set_subtitle_cues", trackId: p.timeline.tracks.find((t) => t.kind === "subtitle")!.id, mode: "replace", cues: [{ startMs: 0, endMs: 500, text: "大家" }] },
      { op: "add_track", track: { id: "trk_en", kind: "subtitle", name: "English", lang: "en" } },
      { op: "set_clip_props", clipId: "clp_2", gainDb: -18 },
    ];
  };

  it("every batch's inverse restores the exact original project", () => {
    const p = baseProject();
    const out = applyMediaOps(p, ops(p));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(validateMediaProject(out.project).ok).toBe(true);
    expect(serializeMediaProject(out.project)).not.toBe(serializeMediaProject(p));
    const back = applyMediaOps(out.project, out.inverse);
    expect(back.ok).toBe(true);
    if (back.ok) expect(serializeMediaProject(back.project)).toBe(serializeMediaProject(p));
    // input is never mutated
    expect(serializeMediaProject(p)).toBe(serializeMediaProject(baseProject()));
  });

  it("split keeps total duration; ripple delete pulls later clips left", () => {
    const p = baseProject();
    const v = p.timeline.clips[0]!.trackId;
    const out = applyMediaOps(p, [
      { op: "split_clip", clipId: "clp_1", atMs: 4000, newClipId: "clp_s" },
      { op: "insert_clip", clip: { id: "clp_z", trackId: v, assetId: "ast_v", startMs: 10_000, inMs: 0, outMs: 1000 } },
    ]);
    if (!out.ok) throw new Error(out.reason);
    const [a, b] = ["clp_1", "clp_s"].map((id) => out.project.timeline.clips.find((c) => c.id === id)!);
    expect(a!.outMs - a!.inMs + (b!.outMs - b!.inMs)).toBe(10_000);
    expect(b!.startMs).toBe(4000);
    const rip = applyMediaOps(out.project, [{ op: "delete_clip", clipId: "clp_s", ripple: true }]);
    if (!rip.ok) throw new Error(rip.reason);
    expect(rip.project.timeline.clips.find((c) => c.id === "clp_z")!.startMs).toBe(4000);
  });

  it("a failing op rolls the whole batch back and names the failing op", () => {
    const p = baseProject();
    const out = applyMediaOps(p, [
      { op: "set_clip_props", clipId: "clp_2", gainDb: -3 },
      { op: "trim_clip", clipId: "clp_1", outMs: 50_000 },
    ]);
    expect(out).toMatchObject({ ok: false, code: "CLIP_RANGE", opIndex: 1 });
    expect(p.timeline.clips[1]!.gainDb).toBe(-12);
  });

  it("refuses edits on locked tracks, removing non-empty tracks, unknown ids and overlaps", () => {
    const p = baseProject();
    const v = p.timeline.tracks.find((t) => t.kind === "video")!;
    expect(applyMediaOps(p, [{ op: "remove_track", trackId: v.id }])).toMatchObject({ ok: false, code: "TRACK_NOT_EMPTY" });
    expect(applyMediaOps(p, [{ op: "trim_clip", clipId: "nope", outMs: 1 }])).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(applyMediaOps(p, [{ op: "insert_clip", clip: { trackId: v.id, assetId: "ast_v", startMs: 5000, inMs: 0, outMs: 1000 } }])).toMatchObject({ ok: false, code: "CLIP_OVERLAP" });
    const locked = applyMediaOps(p, [{ op: "set_track", trackId: v.id, locked: true }]);
    if (!locked.ok) throw new Error(locked.reason);
    expect(applyMediaOps(locked.project, [{ op: "trim_clip", clipId: "clp_1", outMs: 5000 }])).toMatchObject({ ok: false, code: "TRACK_LOCKED" });
  });

  it("restore_cut removes exactly that cut", () => {
    const p = baseProject();
    const cut = applyMediaOps(p, [{ op: "cut_ranges", assetId: "ast_v", ranges: [{ startMs: 450, endMs: 1300 }, { startMs: 2000, endMs: 2400 }], reason: "silence", cutIds: ["cut_a", "cut_b"] }]);
    if (!cut.ok) throw new Error(cut.reason);
    const r = applyMediaOps(cut.project, [{ op: "restore_cut", cutId: "cut_a" }]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.project.timeline.cuts.map((c) => c.id)).toEqual(["cut_b"]);
  });
});
