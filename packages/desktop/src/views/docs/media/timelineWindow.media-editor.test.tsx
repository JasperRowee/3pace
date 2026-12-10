// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { applyMediaOps, createDefaultMediaProject, type MediaProjectV2 } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dubTarget } from "./mediaDub.ts";
import { MediaTimeline } from "./MediaTimeline.tsx";
import { effectiveZoom, formatShort, maxZoomFor, rulerTicks, snapClipMove, snapMs, snapTargetsTyped, TIMELINE_MAX_PX, timelineSpanMs, visibleWindow, ZOOM_MAX, ZOOM_MIN } from "./timelineGeometry.ts";

/**
 * Track 8 · 6.2 Astra closure · #4 / #5 (desktop): the timeline renders only what the scroll viewport shows (ruler
 * ticks, subtitles, clips, cuts), so a long project stays complete at high zoom (no tick cap stopping at 80 s);
 * snapping has an explicit priority (playhead > clip / cue edges > origin) and falls back to the frame grid; AI
 * dubbing targets the selected scene / range.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEN_MIN = 600_000;

function longProject(): MediaProjectV2 {
  const cues = Array.from({ length: 600 }, (_, i) => ({ id: `cue_${i}`, startMs: i * 1000 + 100, endMs: i * 1000 + 800, text: `第${i}句` }));
  const r = applyMediaOps(
    createDefaultMediaProject("长访谈"),
    [
      { op: "add_asset", asset: { id: "ast_long", kind: "video", src: "/api/attachments/att_l/long.mp4", name: "long.mp4", durationMs: TEN_MIN, hasAudio: false, hasVideo: true } },
      { op: "insert_clip", clip: { id: "clp_a", trackId: "trk_v1", assetId: "ast_long", startMs: 0, inMs: 0, outMs: 120_000 } },
      { op: "insert_clip", clip: { id: "clp_b", trackId: "trk_v1", assetId: "ast_long", startMs: 120_000, inMs: 120_000, outMs: TEN_MIN } },
      { op: "set_subtitle_cues", trackId: "trk_s1", mode: "replace", cues },
    ],
    { trusted: true },
  );
  if (!r.ok) throw new Error(r.reason);
  return r.project;
}

describe("geometry: visible window + ruler", () => {
  it("the visible window follows scroll position and viewport width (with overscan)", () => {
    const w = visibleWindow({ scrollLeft: 500_000, viewportPx: 1000, pxPerMs: 1, overscanPx: 200 });
    expect(w).toEqual({ startMs: 499_800, endMs: 501_200 });
    expect(visibleWindow({ scrollLeft: 0, viewportPx: 800, pxPerMs: 0.1, overscanPx: 0 })).toEqual({ startMs: 0, endMs: 8000 });
  });

  it("at 1 px/ms a 10-minute ruler still has ticks at 8:20 (no 80 s cap) when rendered for the visible window", () => {
    const win = visibleWindow({ scrollLeft: 500_000, viewportPx: 1280, pxPerMs: 1, overscanPx: 1280 });
    const ticks = rulerTicks(win.startMs, win.endMs, 1);
    expect(ticks.some((t) => t.major && t.ms === 500_000)).toBe(true);
    expect(ticks.length).toBeLessThan(200);
    // the whole ruler is reachable: the last window has its ticks too
    const end = rulerTicks(TEN_MIN - 1280, TEN_MIN, 1);
    expect(end.at(-1)!.ms).toBeGreaterThan(TEN_MIN - 200);
  });
});

describe("geometry: snapping priority + frame grid", () => {
  const p = longProject();

  it("targets carry their kind", () => {
    const t = snapTargetsTyped(p, { playheadMs: 4200, excludeClipId: null });
    expect(t).toEqual(expect.arrayContaining([{ ms: 4200, kind: "playhead" }, { ms: 0, kind: "edge" }, { ms: 120_000, kind: "edge" }, { ms: 4100, kind: "edge" }]));
    // a point that is both keeps its highest-priority kind; the bare origin is "origin"
    expect(snapTargetsTyped(p, { playheadMs: 4200, excludeClipId: "clp_a" })).toEqual(expect.arrayContaining([{ ms: 0, kind: "origin" }]));
  });

  it("within the snap distance the playhead beats a nearer edge; edges beat the origin", () => {
    const z = 0.1; // 6px = 60 ms
    const targets = [{ ms: 4200, kind: "playhead" as const }, { ms: 4230, kind: "edge" as const }];
    expect(snapMs(4228, targets, z, { fps: 25 })).toEqual({ ms: 4200, snappedTo: 4200, kind: "playhead" });
    const t2 = [{ ms: 0, kind: "origin" as const }, { ms: 40, kind: "edge" as const }];
    expect(snapMs(10, t2, z, { fps: 25 })).toEqual({ ms: 40, snappedTo: 40, kind: "edge" });
  });

  it("nothing in reach → the frame grid (fps of the project)", () => {
    expect(snapMs(4270, [{ ms: 9000, kind: "edge" }], 0.1, { fps: 25 })).toEqual({ ms: 4280, snappedTo: null, kind: "frame" });
    expect(snapMs(1010, [], 0.1, { fps: 30 })).toEqual({ ms: 1000, snappedTo: null, kind: "frame" });
    // without fps: unchanged (legacy behaviour)
    expect(snapMs(4270, [9000], 0.1)).toEqual({ ms: 4270, snappedTo: null, kind: null });
  });
});

describe("MediaTimeline renders only the visible window", () => {
  let host: HTMLDivElement;
  let root: Root;
  const widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1280 });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    if (widthDesc) Object.defineProperty(HTMLElement.prototype, "clientWidth", widthDesc);
  });

  const render = (p: MediaProjectV2, zoom: number) =>
    act(() =>
      root.render(
        <MediaTimeline
          project={p}
          zoom={zoom}
          playheadMs={0}
          selectedClipId={null}
          selection={null}
          ghosts={[]}
          peaks={{}}
          thumbs={{}}
          readOnly={false}
          onSeek={() => {}}
          onSelectClip={() => {}}
          onSelectRange={() => {}}
          onMoveClip={() => {}}
          onTrimClip={() => {}}
          onTrackFlag={() => {}}
          onDecideHunk={() => {}}
        />,
      ),
    );

  it("scrolled to 8:20 at 1 px/ms: ruler labels there, bounded DOM, far cues / clips not mounted", () => {
    const p = longProject();
    render(p, 1);
    const scroller = host.querySelector<HTMLElement>("[data-testid='media-timeline-scroll']")!;
    expect(scroller).toBeTruthy();
    // full width is still the whole project
    expect(parseFloat(host.querySelector<HTMLElement>("[data-testid='media-timeline-canvas']")!.style.width)).toBeGreaterThanOrEqual(TEN_MIN);
    act(() => {
      scroller.scrollLeft = 500_000;
      scroller.dispatchEvent(new Event("scroll"));
    });
    const labels = [...host.querySelectorAll("[data-testid='media-ruler'] span")].map((s) => s.textContent);
    expect(labels).toContain(formatShort(500_000));
    expect(host.querySelectorAll("[data-testid='media-ruler'] > div").length).toBeLessThan(400);
    const cues = [...host.querySelectorAll("[data-cue-id]")].map((c) => c.getAttribute("data-cue-id"));
    expect(cues).toContain("cue_500");
    expect(cues).not.toContain("cue_10");
    expect(cues).not.toContain("cue_590");
    expect(cues.length).toBeLessThan(20);
    const clips = [...host.querySelectorAll("[data-clip-id]")].map((c) => c.getAttribute("data-clip-id"));
    expect(clips).toEqual(["clp_b"]);
  });

  it("the last second of a 10-minute project is reachable at high zoom", () => {
    const p = longProject();
    render(p, 1);
    const scroller = host.querySelector<HTMLElement>("[data-testid='media-timeline-scroll']")!;
    act(() => {
      scroller.scrollLeft = TEN_MIN - 1000;
      scroller.dispatchEvent(new Event("scroll"));
    });
    const labels = [...host.querySelectorAll("[data-testid='media-ruler'] span")].map((s) => s.textContent);
    expect(labels).toContain(formatShort(TEN_MIN));
    expect([...host.querySelectorAll("[data-cue-id]")].map((c) => c.getAttribute("data-cue-id"))).toContain("cue_599");
  });
});

describe("AI dubbing target (#5)", () => {
  const p = longProject();
  p.timeline.clips[1]!.sceneId = "scene-2";

  it("selected clip with a scene → that scene", () => {
    // the selected clip is sent too: a scene with several clips dubs THIS clip, not the scene's first one
    expect(dubTarget(p, { selectedClipId: "clp_b", range: null, playheadMs: 0 })).toEqual({ sceneId: "scene-2", clipId: "clp_b", label: "分镜 scene-2" });
  });
  it("a selected range → that range", () => {
    expect(dubTarget(p, { selectedClipId: null, range: { startMs: 4000, endMs: 6000 }, playheadMs: 0 })).toMatchObject({ startMs: 4000, endMs: 6000 });
  });
  it("selected clip without a scene → the clip's span; nothing selected → the playhead", () => {
    expect(dubTarget(p, { selectedClipId: "clp_a", range: null, playheadMs: 0 })).toMatchObject({ startMs: 0, endMs: 120_000 });
    expect(dubTarget(p, { selectedClipId: null, range: null, playheadMs: 7300 })).toMatchObject({ startMs: 7300 });
  });
});

/* ------------------------------------------------------------------ */
/* R3 #4 · moving a clip: both edges compete by priority, then distance */
/* ------------------------------------------------------------------ */

function dragProject(): MediaProjectV2 {
  const r = applyMediaOps(
    createDefaultMediaProject("拖动"),
    [
      { op: "add_asset", asset: { id: "ast_v", kind: "video", src: "/api/attachments/att_v/v.mp4", name: "v.mp4", durationMs: 60_000, hasAudio: false, hasVideo: true } },
      { op: "add_asset", asset: { id: "ast_a", kind: "audio", src: "/api/attachments/att_a/a.wav", name: "a.wav", durationMs: 60_000, hasAudio: true, hasVideo: false } },
      // the dragged clip (2 s) and a clip on another track whose END edge is at 5 s
      { op: "insert_clip", clip: { id: "clp_x", trackId: "trk_v1", assetId: "ast_v", startMs: 20_000, inMs: 0, outMs: 2000 } },
      { op: "insert_clip", clip: { id: "clp_e", trackId: "trk_a1", assetId: "ast_a", startMs: 3000, inMs: 0, outMs: 2000 } },
      { op: "set_subtitle_cues", trackId: "trk_s1", mode: "replace", cues: [{ id: "cue_n", startMs: 5020, endMs: 5900, text: "近" }] },
    ],
    { trusted: true },
  );
  if (!r.ok) throw new Error(r.reason);
  return r.project;
}

describe("R3 #4 · clip move snapping compares both edges", () => {
  const zoom = 0.1; // 6 px snap = 60 ms
  it("start near an ordinary edge, end near the playhead → the playhead wins (end lands on it)", () => {
    const targets = snapTargetsTyped(dragProject(), { playheadMs: 7070, excludeClipId: "clp_x" });
    // raw start 5030: start edge 30 ms from the clip edge at 5000; end edge 7030 is 40 ms from the playhead
    expect(snapClipMove(5030, 2000, targets, zoom, { fps: 25 })).toMatchObject({ startMs: 5070, snappedTo: 7070, kind: "playhead" });
  });
  it("same priority on both edges → the nearer one wins (here the end)", () => {
    const targets = snapTargetsTyped(dragProject(), { playheadMs: 40_000, excludeClipId: "clp_x" });
    // raw start 3030: start is 30 ms from the clip edge 3000, end 5030 is 10 ms from the cue edge 5020
    expect(snapClipMove(3030, 2000, targets, zoom, { fps: 25 })).toMatchObject({ startMs: 3020, snappedTo: 5020, kind: "edge" });
    // raw start 3005: start 5 ms from 3000 beats end 5005 (15 ms from 5020)
    expect(snapClipMove(3005, 2000, targets, zoom, { fps: 25 })).toMatchObject({ startMs: 3000, snappedTo: 3000, kind: "edge" });
  });
  it("nothing in reach → the start lands on the frame grid", () => {
    const targets = snapTargetsTyped(dragProject(), { playheadMs: 40_000, excludeClipId: "clp_x" });
    expect(snapClipMove(12_345, 2000, targets, zoom, { fps: 25 })).toMatchObject({ startMs: 12_360, snappedTo: null, kind: "frame" });
  });

  it("UI: dragging the clip so its start nears an edge and its end nears the playhead moves it onto the playhead", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const moves: Array<[string, number, string | undefined]> = [];
    act(() =>
      root.render(
        <MediaTimeline
          project={dragProject()}
          zoom={zoom}
          playheadMs={7070}
          selectedClipId={null}
          selection={null}
          ghosts={[]}
          peaks={{}}
          thumbs={{}}
          readOnly={false}
          onSeek={() => {}}
          onSelectClip={() => {}}
          onSelectRange={() => {}}
          onMoveClip={(id, startMs, trackId) => moves.push([id, startMs, trackId])}
          onTrimClip={() => {}}
          onTrackFlag={() => {}}
          onDecideHunk={() => {}}
        />,
      ),
    );
    const clip = host.querySelector<HTMLElement>('[data-clip-id="clp_x"]')!;
    const x0 = 2000;
    act(() => {
      clip.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: x0 }));
    });
    act(() => {
      clip.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: x0 - 1497 })); // raw start 5030
    });
    act(() => {
      clip.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: x0 - 1497 }));
    });
    expect(moves).toEqual([["clp_x", 5070, "trk_v1"]]);
    act(() => root.unmount());
    host.remove();
  });
});

/**
 * Track 8 · final micro-fix #3: at max zoom a long project's tail was unreachable — 12 h at 2 px/ms is 86.4M px,
 * far above Chrome's ~33.5M px layout limit, so the canvas was silently clamped and the tail could not be scrolled
 * to, drawn or clicked. The effective zoom is now clamped so the physical canvas stays under TIMELINE_MAX_PX.
 */
const TWELVE_H = 12 * 3600_000;

function twelveHourProject(): MediaProjectV2 {
  const cues = Array.from({ length: 30 }, (_, i) => ({ id: `cue_t${i}`, startMs: TWELVE_H - 30_000 + i * 1000 + 100, endMs: TWELVE_H - 30_000 + i * 1000 + 800, text: `尾${i}` }));
  const r = applyMediaOps(
    createDefaultMediaProject("十二小时"),
    [
      { op: "add_asset", asset: { id: "ast_12h", kind: "video", src: "/api/attachments/att_12/12h.mp4", name: "12h.mp4", durationMs: TWELVE_H, hasAudio: false, hasVideo: true } },
      { op: "insert_clip", clip: { id: "clp_head", trackId: "trk_v1", assetId: "ast_12h", startMs: 0, inMs: 0, outMs: TWELVE_H - 60_000 } },
      { op: "insert_clip", clip: { id: "clp_tail", trackId: "trk_v1", assetId: "ast_12h", startMs: TWELVE_H - 60_000, inMs: TWELVE_H - 60_000, outMs: TWELVE_H } },
      { op: "set_subtitle_cues", trackId: "trk_s1", mode: "replace", cues },
    ],
    { trusted: true },
  );
  if (!r.ok) throw new Error(r.reason);
  return r.project;
}

describe("final #3 · geometry: effective zoom keeps the physical canvas under the browser limit", () => {
  it("the cap is safely below Chrome's ~33.5M px layout limit", () => {
    expect(TIMELINE_MAX_PX).toBeLessThanOrEqual(20_000_000);
    expect(TIMELINE_MAX_PX).toBeGreaterThanOrEqual(8_000_000);
  });
  it("span = last clip / cue end + 5 s tail (min 10 s)", () => {
    expect(timelineSpanMs(twelveHourProject())).toBe(TWELVE_H + 5000);
    expect(timelineSpanMs(longProject())).toBe(TEN_MIN + 5000);
    expect(timelineSpanMs(createDefaultMediaProject("空"))).toBe(15_000);
  });
  it("12 h at 2 px/ms → clamped so span × zoom ≤ cap; short projects keep the full 2 px/ms", () => {
    const span = TWELVE_H + 5000;
    const z = effectiveZoom(ZOOM_MAX, span);
    expect(z).toBeLessThan(ZOOM_MAX);
    expect(span * z).toBeLessThanOrEqual(TIMELINE_MAX_PX);
    expect(span * z).toBeGreaterThan(TIMELINE_MAX_PX * 0.99);
    expect(maxZoomFor(span)).toBe(z);
    expect(effectiveZoom(ZOOM_MAX, TEN_MIN + 5000)).toBe(ZOOM_MAX);
    expect(effectiveZoom(0.08, span)).toBe(0.08);
    // garbage → the min, still under the cap
    expect(effectiveZoom(Number.NaN, span)).toBe(ZOOM_MIN);
    // absurd span: under the cap even below ZOOM_MIN
    const huge = 10_000 * 3600_000;
    expect(huge * effectiveZoom(ZOOM_MAX, huge)).toBeLessThanOrEqual(TIMELINE_MAX_PX);
    expect(effectiveZoom(ZOOM_MAX, huge)).toBeGreaterThan(0);
  });
  it("labels past an hour carry the hour (11:59:50.0), under an hour unchanged", () => {
    expect(formatShort(TWELVE_H - 10_000)).toBe("11:59:50.0");
    expect(formatShort(3600_000)).toBe("1:00:00.0");
    expect(formatShort(500_000)).toBe("08:20.0");
    expect(formatShort(TEN_MIN)).toBe("10:00.0");
  });
});

describe("final #3 · MediaTimeline: 12 h tail at max zoom is scrollable, drawn and click-seekable", () => {
  let host: HTMLDivElement;
  let root: Root;
  const widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1280 });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    if (widthDesc) Object.defineProperty(HTMLElement.prototype, "clientWidth", widthDesc);
  });

  it("canvas ≤ cap; tail ruler / cue / clip mounted at the end; a ruler click there seeks to ~11:59:5x", () => {
    const seeks: number[] = [];
    const p = twelveHourProject();
    act(() =>
      root.render(
        <MediaTimeline
          project={p}
          zoom={ZOOM_MAX}
          playheadMs={0}
          selectedClipId={null}
          selection={null}
          ghosts={[]}
          peaks={{}}
          thumbs={{}}
          readOnly={false}
          onSeek={(ms) => seeks.push(ms)}
          onSelectClip={() => {}}
          onSelectRange={() => {}}
          onMoveClip={() => {}}
          onTrimClip={() => {}}
          onTrackFlag={() => {}}
          onDecideHunk={() => {}}
        />,
      ),
    );
    const canvasW = parseFloat(host.querySelector<HTMLElement>("[data-testid='media-timeline-canvas']")!.style.width);
    expect(canvasW).toBeLessThanOrEqual(TIMELINE_MAX_PX);
    const z = canvasW / (TWELVE_H + 5000);
    const scroller = host.querySelector<HTMLElement>("[data-testid='media-timeline-scroll']")!;
    act(() => {
      scroller.scrollLeft = canvasW - 1280;
      scroller.dispatchEvent(new Event("scroll"));
    });
    const labels = [...host.querySelectorAll("[data-testid='media-ruler'] span")].map((s) => s.textContent ?? "");
    expect(labels.some((l) => /^12:00:0\d/.test(l))).toBe(true);
    expect([...host.querySelectorAll("[data-cue-id]")].map((c) => c.getAttribute("data-cue-id"))).toContain("cue_t29");
    expect([...host.querySelectorAll("[data-clip-id]")].map((c) => c.getAttribute("data-clip-id"))).toContain("clp_tail");
    // the playhead / clip positions use the same effective zoom (tail clip ends at 12 h)
    const tail = host.querySelector<HTMLElement>("[data-clip-id='clp_tail']")!;
    expect(parseFloat(tail.style.left) + parseFloat(tail.style.width)).toBeCloseTo(TWELVE_H * z, 0);
    // click on the ruler at x where 11:59:55 sits (happy-dom rects are 0 → clientX = content x − scrollLeft)
    const ruler = host.querySelector<HTMLElement>("[data-testid='media-ruler']")!;
    const clientX = (TWELVE_H - 5000) * z - scroller.scrollLeft;
    act(() => {
      ruler.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX, pointerId: 1 }));
    });
    act(() => {
      scroller.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX, pointerId: 1 }));
    });
    expect(seeks).toHaveLength(1);
    expect(Math.abs(seeks[0]! - (TWELVE_H - 5000))).toBeLessThan(100);
  });
});
