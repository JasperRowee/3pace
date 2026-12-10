/**
 * Track 8 · Astra rework round: review integrity, one video-track priority rule for preview and export, the
 * lossless export plan, and the code-driven scene animation model (director preview == director render).
 */
import { describe, expect, it } from "vitest";
import { applyHunkDecisions, diffLines } from "./diff.ts";
import {
  checkMediaContentIntegrity,
  computeEdl,
  createDefaultMediaProject,
  flattenVideoSpans,
  mergeStoryboardIntoMediaContent,
  parseMediaContent,
  losslessCutsExact,
  planLosslessExport,
  serializeMediaProject,
  videoSpanAt,
  type MediaProjectV2,
} from "./media.ts";
import { applyMediaOps } from "./media-ops.ts";
import { normalizeSceneAnimation, sampleSceneAnimation, sceneAnimationToAss } from "./media-animation.ts";

function project(ops: unknown[]): MediaProjectV2 {
  const r = applyMediaOps(createDefaultMediaProject("片"), ops, { trusted: true });
  if (!r.ok) throw new Error(r.reason);
  return r.project;
}

const video = (id: string, durationMs = 10_000) => ({ op: "add_asset", asset: { id, kind: "video", src: `/api/attachments/att_${id.slice(4)}/${id}.mp4`, name: `${id}.mp4`, durationMs, hasAudio: true, hasVideo: true } });

describe("review integrity: a single-hunk revert never saves a dangling project", () => {
  it("rejecting only the new subtitle-track hunk leaves cues on a missing track → DANGLING_REF; rejecting both is valid", () => {
    const before = project([video("ast_v")]);
    const r = applyMediaOps(before, [
      { op: "add_track", track: { id: "trk_en", kind: "subtitle", name: "English" } },
      { op: "set_subtitle_cues", trackId: "trk_en", mode: "replace", cues: [{ id: "cue_1", startMs: 0, endMs: 900, text: "Hello" }, { id: "cue_2", startMs: 1000, endMs: 1900, text: "World" }] },
    ]);
    if (!r.ok) throw new Error(r.reason);
    const beforeText = serializeMediaProject(before);
    const afterText = serializeMediaProject(r.project);
    const hunks = diffLines(beforeText, afterText, "rev_1");
    const trackHunk = hunks.find((h) => h.after.includes('"trk_en"') && h.after.includes('"subtitle"'))!;
    const cueHunk = hunks.find((h) => h.after.includes('"cue_1"'))!;
    expect(trackHunk).toBeTruthy();
    expect(cueHunk).toBeTruthy();
    expect(trackHunk.id).not.toBe(cueHunk.id);

    const onlyTrack = applyHunkDecisions(afterText, hunks, [trackHunk.id]);
    const bad = checkMediaContentIntegrity(onlyTrack);
    expect(bad).toMatchObject({ ok: false, code: "DANGLING_REF" });
    // the lenient parser would silently hide the cues — that is exactly what must not be saved
    expect(parseMediaContent(onlyTrack).project.timeline.cues).toHaveLength(0);

    expect(checkMediaContentIntegrity(applyHunkDecisions(afterText, hunks, [cueHunk.id]))).toEqual({ ok: true });
    expect(checkMediaContentIntegrity(applyHunkDecisions(afterText, hunks, [cueHunk.id, trackHunk.id]))).toEqual({ ok: true });
    expect(checkMediaContentIntegrity(afterText)).toEqual({ ok: true });
  });

  it("legacy v1 / empty content is not a v2 integrity failure; broken JSON is", () => {
    expect(checkMediaContentIntegrity("")).toEqual({ ok: true });
    expect(checkMediaContentIntegrity(JSON.stringify({ version: 1, title: "旧", scenes: [] }))).toEqual({ ok: true });
    expect(checkMediaContentIntegrity('{"version": 2, "timeline": {')).toMatchObject({ ok: false, code: "BAD_JSON" });
  });
});

describe("video track priority: the same rule decides the preview picture and the exported picture", () => {
  const p = project([
    video("ast_a"),
    video("ast_b"),
    { op: "add_track", track: { id: "trk_v2", kind: "video", name: "画中画" } },
    // trk_v1 is the first (top) video track, trk_v2 below it
    { op: "insert_clip", clip: { id: "clp_top", trackId: "trk_v1", assetId: "ast_a", startMs: 2000, inMs: 0, outMs: 3000 } },
    { op: "insert_clip", clip: { id: "clp_low", trackId: "trk_v2", assetId: "ast_b", startMs: 0, inMs: 0, outMs: 8000 } },
  ]);

  it("the top-most unmuted track wins where both have picture; lower tracks fill the rest; nothing is dropped", () => {
    const spans = flattenVideoSpans(computeEdl(p), () => true);
    expect(spans.map((s) => [s.assetId, s.startMs, s.endMs, s.srcStartMs])).toEqual([
      ["ast_b", 0, 2000, 0],
      ["ast_a", 2000, 5000, 0],
      ["ast_b", 5000, 8000, 5000],
    ]);
    expect(videoSpanAt(spans, 2500)?.assetId).toBe("ast_a");
    expect(videoSpanAt(spans, 6000)).toMatchObject({ assetId: "ast_b", srcMs: 6000 });
    expect(videoSpanAt(spans, 9000)).toBeNull();
  });

  it("a muted (hidden) top track and picture-less assets fall through to the track below", () => {
    const hidden = structuredClone(p);
    hidden.timeline.tracks.find((t) => t.id === "trk_v1")!.muted = true;
    expect(flattenVideoSpans(computeEdl(hidden), () => true).map((s) => s.assetId)).toEqual(["ast_b"]);
    expect(flattenVideoSpans(computeEdl(p), (id) => id !== "ast_a").map((s) => [s.assetId, s.startMs, s.endMs])).toEqual([["ast_b", 0, 8000]]);
  });
});

describe("lossless export plan (stream copy when nothing needs re-encoding)", () => {
  it("one video asset, cuts only (删字即剪) → concat inpoint/outpoint segments", () => {
    const p = project([video("ast_v"), { op: "insert_clip", clip: { id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 1000, outMs: 9000 } }]);
    p.timeline.cuts.push({ id: "cut_1", assetId: "ast_v", startMs: 3000, endMs: 4000, reason: "text_delete" });
    const plan = planLosslessExport(p, computeEdl(p), { subtitles: false });
    expect(plan).toEqual({ assetId: "ast_v", segments: [{ srcStartMs: 1000, srcEndMs: 3000 }, { srcStartMs: 4000, srcEndMs: 9000 }], durationMs: 7000 });
  });

  it("re-encode whenever the picture or the sound is composed", () => {
    const base = () => project([video("ast_v"), { op: "insert_clip", clip: { id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0 } }]);
    expect(planLosslessExport(base(), computeEdl(base()), { subtitles: true })).toBeNull(); // burn-in
    const gap = base();
    gap.timeline.clips[0]!.startMs = 500;
    expect(planLosslessExport(gap, computeEdl(gap), { subtitles: false })).toBeNull(); // black lead-in
    const gain = base();
    gain.timeline.clips[0]!.gainDb = -3;
    expect(planLosslessExport(gain, computeEdl(gain), { subtitles: false })).toBeNull();
    const music = project([video("ast_v"), { op: "add_asset", asset: { id: "ast_m", kind: "audio", src: "/api/attachments/att_m/m.wav", name: "m.wav", durationMs: 4000, hasAudio: true, hasVideo: false } }, { op: "insert_clip", clip: { id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0 } }, { op: "insert_clip", clip: { id: "clp_2", trackId: "trk_a1", assetId: "ast_m", startMs: 0 } }]);
    expect(planLosslessExport(music, computeEdl(music), { subtitles: false })).toBeNull();
    const two = project([video("ast_a", 2000), video("ast_b", 2000), { op: "insert_clip", clip: { id: "clp_1", trackId: "trk_v1", assetId: "ast_a", startMs: 0 } }, { op: "insert_clip", clip: { id: "clp_2", trackId: "trk_v1", assetId: "ast_b", startMs: 2000 } }]);
    expect(planLosslessExport(two, computeEdl(two), { subtitles: false })).toBeNull(); // mixed sources
  });

  it("stream copy only when every cut sits on a video keyframe AND an audio packet boundary (else re-encode)", () => {
    const plan = { assetId: "ast_v", segments: [{ srcStartMs: 1000, srcEndMs: 3000 }, { srcStartMs: 4000, srcEndMs: 9000 }], durationMs: 7000 };
    const kf = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000];
    // video only, keyframes at every cut (9000 = end of the asset)
    expect(losslessCutsExact(plan, { assetDurationMs: 9000, keyframesMs: kf, audioPacketsMs: null })).toBe(true);
    // a start between keyframes (long GOP): the copy would bring back the pictures before the cut
    expect(losslessCutsExact({ ...plan, segments: [{ srcStartMs: 1500, srcEndMs: 3000 }] }, { assetDurationMs: 9000, keyframesMs: kf, audioPacketsMs: null })).toBe(false);
    // an end between keyframes cannot be honoured exactly by copy either (except the asset end)
    expect(losslessCutsExact({ ...plan, segments: [{ srcStartMs: 1000, srcEndMs: 2500 }] }, { assetDurationMs: 9000, keyframesMs: kf, audioPacketsMs: null })).toBe(false);
    // audio: 1024-sample AAC packets at 48 kHz → boundaries every 21.333 ms; 1000 ms is not one of them
    const aac = Array.from({ length: 430 }, (_, i) => Math.round((i * 1024 * 1000) / 48000));
    expect(losslessCutsExact(plan, { assetDurationMs: 9000, keyframesMs: kf, audioPacketsMs: aac })).toBe(false);
    const aligned = { assetId: "ast_v", segments: [{ srcStartMs: 0, srcEndMs: 2000 }], durationMs: 2000 };
    const pkts = Array.from({ length: 200 }, (_, i) => i * 20); // 20 ms packets: 2000 is a boundary
    expect(losslessCutsExact(aligned, { assetDurationMs: 4000, keyframesMs: [0, 2000], audioPacketsMs: pkts })).toBe(true);
    // no boundary data → never claim lossless
    expect(losslessCutsExact(plan, { assetDurationMs: 9000, keyframesMs: [], audioPacketsMs: null })).toBe(false);
  });
});

describe("director: code-driven scene animation (one model → canvas preview and libass render)", () => {
  const raw = {
    durationMs: 3000,
    background: "#101010",
    layers: [
      { id: "title", kind: "text", text: "开场 {\\pos(0,0)} 标题", fill: "#F2F2F2", fontSize: 64, keyframes: [{ atMs: 0, x: 100, y: 360, opacity: 0 }, { atMs: 1000, x: 640, y: 360, opacity: 1, scale: 1.5, ease: "out" }] },
      { id: "bar", kind: "rect", fill: "#3FCF7F", w: 400, h: 8, keyframes: [{ atMs: 500, x: 640, y: 420 }] },
      { id: "x", kind: "script", code: "alert(1)", keyframes: [] },
    ],
  };

  it("normalizes: unknown layer kinds dropped, numbers clamped, colors validated, keyframes sorted", () => {
    const anim = normalizeSceneAnimation(raw)!;
    expect(anim.layers.map((l) => l.id)).toEqual(["title", "bar"]);
    expect(normalizeSceneAnimation({ layers: [{ id: "a", kind: "rect", fill: "url(javascript:x)", keyframes: [{ atMs: 5, x: 1e12, y: -1e12 }] }] })!.layers[0]).toMatchObject({ fill: "#FFFFFF", keyframes: [{ x: 100_000, y: -100_000 }] });
    expect(normalizeSceneAnimation("nope")).toBeNull();
    expect(normalizeSceneAnimation({ layers: Array.from({ length: 200 }, (_, i) => ({ id: `l${i}`, kind: "rect", keyframes: [{ atMs: 0, x: 0, y: 0 }] })) })!.layers.length).toBe(32);
  });

  it("samples linearly for position and with the libass accel curve for scale / opacity; holds outside the keys", () => {
    const anim = normalizeSceneAnimation(raw)!;
    const at = (t: number) => sampleSceneAnimation(anim, t).find((l) => l.id === "title")!;
    expect(at(0)).toMatchObject({ x: 100, opacity: 0, scale: 1 });
    expect(at(500).x).toBeCloseTo(370, 5);
    // ease "out" = accel 0.5 → progress sqrt(0.5)
    expect(at(500).opacity).toBeCloseTo(Math.sqrt(0.5), 5);
    expect(at(2500)).toMatchObject({ x: 640, opacity: 1, scale: 1.5 });
    expect(sampleSceneAnimation(anim, 100).find((l) => l.id === "bar")).toMatchObject({ x: 640, y: 420, opacity: 1 });
  });

  it("compiles to ASS events with \\move / \\t(accel); user text can never inject override tags", () => {
    const ass = sceneAnimationToAss([{ animation: normalizeSceneAnimation(raw)!, offsetMs: 2000 }], { width: 1280, height: 720 });
    expect(ass).toMatch(/PlayResX: 1280/);
    expect(ass).toMatch(/Dialogue: 0,0:00:02\.00,0:00:03\.00,.*\\move\(100,360,640,360\)/);
    expect(ass).toMatch(/\\t\(0,1000,0\.5,/);
    expect(ass).not.toMatch(/\\pos\(0,0\)/);
    expect(ass).toContain("开场 ＼pos(0,0) 标题");
    expect(ass).toMatch(/\{\\an5[^}]*\\p1\}m /); // rect drawn as an ASS vector drawing
    for (const line of ass.split("\n").filter((l) => l.startsWith("Dialogue:"))) expect(line.split(",").length).toBeGreaterThanOrEqual(10);
  });

  it("upsert_scene rejects an invalid animation and stores the normalized one", () => {
    const p = createDefaultMediaProject("导演");
    p.scenes.push({ id: "s1", title: "开场", durationSec: 3 });
    const bad = applyMediaOps(p, [{ op: "upsert_scene", scene: { id: "s1", animation: { layers: "x" } } }]);
    expect(bad.ok).toBe(false);
    const good = applyMediaOps(p, [{ op: "upsert_scene", scene: { id: "s1", animation: raw } }]);
    if (!good.ok) throw new Error(good.reason);
    expect((good.project.scenes[0]!.animation as { layers: unknown[] }).layers).toHaveLength(2);
  });

  it("the legacy studio saving its board never wipes an AI scene animation", () => {
    const p = createDefaultMediaProject("导演");
    p.scenes.push({ id: "s1", title: "开场", durationSec: 3, animation: normalizeSceneAnimation(raw) });
    const merged = mergeStoryboardIntoMediaContent(serializeMediaProject(p), { version: 1, title: "导演", scenes: [{ id: "s1", title: "开场（改）", durationSec: 3 }] });
    const s = parseMediaContent(merged).project.scenes[0]!;
    expect(s.title).toBe("开场（改）");
    expect((s.animation as { layers: unknown[] }).layers).toHaveLength(2);
  });
});
