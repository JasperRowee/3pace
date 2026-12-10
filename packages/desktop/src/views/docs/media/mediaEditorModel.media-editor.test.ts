import {
  applyMediaOps,
  computeEdl,
  createDefaultMediaProject,
  sanitizeEditorCapsule,
  toLegacyCapsule,
  type DocItem,
  type MediaOp,
  type MediaProjectV2,
} from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { clampZoom, formatTimecode, msToPx, pxToMs, rulerTicks, SNAP_PX, snapMs, snapTargets } from "./timelineGeometry.ts";
import { createMediaHistory, pushEdit, redoEdit, undoEdit } from "./mediaHistory.ts";
import { deleteWordsOps, restoreWordsOps, wordCutState } from "./transcriptOps.ts";
import { buildMediaCapsule } from "./mediaCapsule.ts";
import { activeSegmentsAt, unmapTimelineMs } from "./edlPlayback.ts";

function project(): MediaProjectV2 {
  const p = createDefaultMediaProject("访谈");
  const r = applyMediaOps(
    p,
    [
      { op: "add_asset", asset: { id: "ast_v", kind: "video", src: "/api/attachments/att_v/v.mp4", name: "v.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true } },
      { op: "insert_clip", clip: { id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0 } },
      {
        op: "set_transcript",
        transcript: {
          assetId: "ast_v",
          lang: "zh",
          engine: "t",
          precision: "word",
          words: [
            { id: "w_1", text: "大家", startMs: 0, endMs: 400 },
            { id: "w_2", text: "嗯", startMs: 500, endMs: 900 },
            { id: "w_3", text: "那个", startMs: 950, endMs: 1400 },
            { id: "w_4", text: "好", startMs: 3000, endMs: 3400 },
          ],
        },
      },
      { op: "set_subtitle_cues", trackId: "trk_s1", mode: "replace", cues: [{ id: "cue_1", startMs: 2800, endMs: 3600, text: "好" }] },
    ],
    { trusted: true },
  );
  if (!r.ok) throw new Error(r.reason);
  return r.project;
}

describe("timeline geometry", () => {
  it("converts ms ↔ px at the zoom and clamps zoom", () => {
    expect(msToPx(1500, 0.1)).toBe(150);
    expect(pxToMs(150, 0.1)).toBe(1500);
    expect(clampZoom(100)).toBeLessThanOrEqual(2);
    expect(clampZoom(0)).toBeGreaterThan(0);
  });

  it("snaps to clip edges, cue edges and the playhead within 6px only", () => {
    const p = project();
    const targets = snapTargets(p, { playheadMs: 4200, excludeClipId: null });
    expect(targets).toEqual(expect.arrayContaining([0, 10_000, 2800, 3600, 4200]));
    const z = 0.1; // 6px = 60ms
    expect(SNAP_PX).toBe(6);
    expect(snapMs(4250, targets, z)).toEqual({ ms: 4200, snappedTo: 4200, kind: "edge" });
    expect(snapMs(4270, targets, z)).toEqual({ ms: 4270, snappedTo: null, kind: null });
  });

  it("ruler ticks keep majors ≥ 80px apart and format timecodes with frames", () => {
    const ticks = rulerTicks(0, 60_000, 0.05);
    const majors = ticks.filter((t) => t.major);
    expect(majors.length).toBeGreaterThan(3);
    expect((majors[1]!.ms - majors[0]!.ms) * 0.05).toBeGreaterThanOrEqual(80);
    expect(formatTimecode(62_520, 25)).toBe("00:01:02:13");
  });
});

describe("undo / redo through inverse ops", () => {
  it("split → undo restores the clip → redo splits again; failed edits do not touch the stacks", () => {
    let h = createMediaHistory(project());
    const split = pushEdit(h, [{ op: "split_clip", clipId: "clp_1", atMs: 4000, newClipId: "clp_2" }]);
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    h = split.history;
    expect(h.project.timeline.clips.map((c) => c.id).sort()).toEqual(["clp_1", "clp_2"]);
    const bad = pushEdit(h, [{ op: "delete_clip", clipId: "clp_missing" }]);
    expect(bad.ok).toBe(false);
    const u = undoEdit(h);
    expect(u.ok && u.history.project.timeline.clips.map((c) => c.id)).toEqual(["clp_1"]);
    if (!u.ok) return;
    expect(u.history.project.timeline.clips[0]!.outMs).toBe(10_000);
    const r = redoEdit(u.history);
    expect(r.ok && r.history.project.timeline.clips.length).toBe(2);
  });

  it("user edits never accept trusted-only ops (assets / transcripts come from the server)", () => {
    const h = createMediaHistory(project());
    const r = pushEdit(h, [{ op: "add_asset", asset: { kind: "audio", src: "/api/attachments/att_x/x.wav", name: "x", durationMs: 1, hasAudio: true, hasVideo: false } } as MediaOp]);
    expect(r.ok).toBe(false);
  });
});

describe("Descript-style text editing", () => {
  it("deleting words becomes non-destructive cuts (one per contiguous run), restorable and undoable", () => {
    const p = project();
    const ops = deleteWordsOps(p, "ast_v", ["w_2", "w_3"]);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ op: "cut_ranges", assetId: "ast_v", reason: "text_delete", ranges: [{ startMs: 500, endMs: 1400 }], wordIds: ["w_2", "w_3"] });
    let h = createMediaHistory(p);
    const res = pushEdit(h, ops);
    if (!res.ok) throw new Error(res.reason);
    h = res.history;
    expect(wordCutState(h.project, "ast_v").get("w_2")).toBeTruthy();
    expect(wordCutState(h.project, "ast_v").get("w_1")).toBeUndefined();
    // the cut ripples: the edl is 900ms shorter, the subtitle after it moved left
    const edl = computeEdl(h.project);
    expect(edl.durationMs).toBe(9100);
    expect(edl.cues[0]).toMatchObject({ startMs: 1900, endMs: 2700 });
    // deleting an already-cut word is a no-op; restoring brings it back
    expect(deleteWordsOps(h.project, "ast_v", ["w_2"])).toEqual([]);
    const restore = restoreWordsOps(h.project, "ast_v", ["w_3"]);
    expect(restore).toEqual([{ op: "restore_cut", cutId: expect.stringMatching(/^cut_/) }]);
  });

  it("separate runs give separate cuts", () => {
    const ops = deleteWordsOps(project(), "ast_v", ["w_1", "w_4"]);
    expect(ops.map((o) => (o.op === "cut_ranges" ? o.ranges : null))).toEqual([[{ startMs: 0, endMs: 400 }], [{ startMs: 3000, endMs: 3400 }]]);
  });
});

describe("EDL playback mapping", () => {
  it("finds the source time of every track at an effective time and maps back to the uncut timeline", () => {
    const p = project();
    const h = pushEdit(createMediaHistory(p), deleteWordsOps(p, "ast_v", ["w_2", "w_3"]));
    if (!h.ok) throw new Error(h.reason);
    const edl = computeEdl(h.history.project);
    const at = activeSegmentsAt(edl, 600);
    expect(at).toEqual([expect.objectContaining({ trackId: "trk_v1", assetId: "ast_v", srcMs: 1500 })]);
    expect(unmapTimelineMs(edl, 600)).toBe(1500);
    expect(activeSegmentsAt(edl, 99_999)).toEqual([]);
  });
});

describe("selection capsule", () => {
  const doc = { id: "doc_m", title: "访谈", kind: "media" } as DocItem;
  it("a time range becomes a media-anchored capsule with transcript + subtitle excerpt and the head version", () => {
    const cap = buildMediaCapsule({ doc, headVersionId: "v_7", project: project(), selection: { kind: "range", startMs: 0, endMs: 3500, trackId: "trk_v1" } });
    expect(cap).toMatchObject({ v: 1, editorKind: "media", targetId: "doc_m", source: "doc", baseVersionId: "v_7", anchor: { kind: "media", startMs: 0, endMs: 3500, trackId: "trk_v1" } });
    expect(cap.label).toBe("00:00.0–00:03.5");
    expect(cap.excerpt).toContain("大家");
    expect(cap.excerpt).toContain("[字幕] 好");
    expect(sanitizeEditorCapsule(cap)).toEqual(cap);
    expect(toLegacyCapsule(cap).editor?.anchor).toEqual(cap.anchor);
  });

  it("a storyboard scene becomes a capsule over the scene's clip span", () => {
    const p = project();
    p.scenes = [{ id: "s1", title: "开场", narration: "欢迎", durationSec: 3 }];
    p.timeline.clips[0]!.sceneId = "s1";
    const cap = buildMediaCapsule({ doc, headVersionId: null, project: p, selection: { kind: "scene", sceneId: "s1" } });
    expect(cap.anchor).toEqual({ kind: "media", startMs: 0, endMs: 10_000, trackId: "trk_v1" });
    expect(cap.label).toBe("分镜 1 · 开场");
    expect(cap.excerpt).toContain("欢迎");
  });
});
