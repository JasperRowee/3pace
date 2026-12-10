/**
 * Pure timeline geometry for the media editor: zoom is `px per ms` on the uncut timeline.
 * Snapping (6px, playhead > clip / cue edges > origin, then the frame grid; a moved clip snaps by its best edge), the visible scroll window and ruler
 * ticks are derived here so the UI stays declarative and only renders what the viewport shows.
 */
import { clipDurationMs, type MediaProjectV2 } from "@3pace/shared";

export const SNAP_PX = 6;
export const ZOOM_MIN = 0.005; // 5 px / s
export const ZOOM_MAX = 2; // 2000 px / s
export const ZOOM_DEFAULT = 0.08;

export const msToPx = (ms: number, pxPerMs: number): number => ms * pxPerMs;
export const pxToMs = (px: number, pxPerMs: number): number => px / pxPerMs;

export function clampZoom(z: number): number {
  if (!Number.isFinite(z) || z <= 0) return ZOOM_MIN;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
}

/**
 * Physical canvas cap. Chrome lays out at most ~33.5M px (LayoutUnit), anything wider is silently clamped and the
 * tail becomes unreachable; 16M px keeps a 2× margin and sub-pixel precision. 12 h fits at ~0.37 px/ms (~15 px/frame).
 */
export const TIMELINE_MAX_PX = 16_000_000;

/** Timeline span: last clip / cue end (≥ 10 s) + a 5 s tail. Shared by the timeline and the zoom controls. */
export function timelineSpanMs(p: MediaProjectV2): number {
  let end = 10_000;
  for (const c of p.timeline.clips) end = Math.max(end, c.startMs + clipDurationMs(c));
  for (const c of p.timeline.cues) end = Math.max(end, c.endMs);
  return end + 5_000;
}

/** Highest zoom at which `spanMs` still fits the physical canvas cap. */
export function maxZoomFor(spanMs: number): number {
  return spanMs > 0 && Number.isFinite(spanMs) ? Math.min(ZOOM_MAX, TIMELINE_MAX_PX / spanMs) : ZOOM_MAX;
}

/** The zoom actually used for layout: clampZoom, then never wider than the canvas cap (may go below ZOOM_MIN for absurd spans). */
export function effectiveZoom(z: number, spanMs: number): number {
  return Math.min(clampZoom(z), maxZoomFor(spanMs));
}

export type SnapKind = "playhead" | "edge" | "origin";
export interface SnapTarget {
  ms: number;
  kind: SnapKind;
}
/** Lower wins when several targets are within the snap distance (then the nearest of that kind). */
export const SNAP_PRIORITY: Record<SnapKind, number> = { playhead: 0, edge: 1, origin: 2 };

/** Snap targets with their kind: the playhead, clip / cue edges, the timeline origin (optionally minus one clip). */
export function snapTargetsTyped(p: MediaProjectV2, opts: { playheadMs: number; excludeClipId: string | null }): SnapTarget[] {
  const out = new Map<number, SnapKind>();
  const add = (ms: number, kind: SnapKind) => {
    const cur = out.get(ms);
    if (cur === undefined || SNAP_PRIORITY[kind] < SNAP_PRIORITY[cur]) out.set(ms, kind);
  };
  add(0, "origin");
  for (const c of p.timeline.clips) {
    if (c.id === opts.excludeClipId) continue;
    add(c.startMs, "edge");
    add(c.startMs + clipDurationMs(c), "edge");
  }
  for (const c of p.timeline.cues) {
    add(c.startMs, "edge");
    add(c.endMs, "edge");
  }
  add(Math.round(opts.playheadMs), "playhead");
  return [...out].map(([ms, kind]) => ({ ms, kind })).sort((a, b) => a.ms - b.ms);
}

/** Clip / cue edges, the timeline origin and the playhead (optionally without the clip being dragged). */
export function snapTargets(p: MediaProjectV2, opts: { playheadMs: number; excludeClipId: string | null }): number[] {
  return snapTargetsTyped(p, opts).map((t) => t.ms);
}

/** Nearest frame boundary at `fps` (integer ms). */
export function snapToFrame(ms: number, fps: number): number {
  const frame = 1000 / Math.max(1, fps);
  return Math.max(0, Math.round(Math.round(ms / frame) * frame));
}

/**
 * Snaps `ms`: targets within `snapPx` win by priority (playhead > edge > origin, then distance); with `fps` and no
 * target in reach the value lands on the frame grid (`kind: "frame"`, no snap line).
 */
export function snapMs(
  ms: number,
  targets: ReadonlyArray<number | SnapTarget>,
  pxPerMs: number,
  opts: number | { snapPx?: number; fps?: number } = {},
): { ms: number; snappedTo: number | null; kind: SnapKind | "frame" | null } {
  const { snapPx = SNAP_PX, fps } = typeof opts === "number" ? { snapPx: opts } : opts;
  let best: SnapTarget | null = null;
  let bestDist = Infinity;
  for (const raw of targets) {
    const t: SnapTarget = typeof raw === "number" ? { ms: raw, kind: "edge" } : raw;
    const d = Math.abs(t.ms - ms) * pxPerMs;
    if (d > snapPx) continue;
    const better = !best || SNAP_PRIORITY[t.kind] < SNAP_PRIORITY[best.kind] || (SNAP_PRIORITY[t.kind] === SNAP_PRIORITY[best.kind] && d < bestDist);
    if (better) {
      best = t;
      bestDist = d;
    }
  }
  if (best) return { ms: best.ms, snappedTo: best.ms, kind: best.kind };
  if (fps) return { ms: snapToFrame(ms, fps), snappedTo: null, kind: "frame" };
  return { ms, snappedTo: null, kind: null };
}

/**
 * Snapping of a moved clip `[startMs, startMs + durMs]`: BOTH edges look for targets and compete as one candidate set
 * (priority first — playhead > edge > origin — then the smaller distance; a full tie keeps the start). With no
 * target in reach of either edge the start lands on the frame grid.
 */
export function snapClipMove(
  startMs: number,
  durMs: number,
  targets: ReadonlyArray<number | SnapTarget>,
  pxPerMs: number,
  opts: { snapPx?: number; fps?: number } = {},
): { startMs: number; snappedTo: number | null; kind: SnapKind | "frame" | null } {
  const pick = { snapPx: opts.snapPx };
  const a = snapMs(startMs, targets, pxPerMs, pick);
  const b = snapMs(startMs + durMs, targets, pxPerMs, pick);
  const rank = (s: ReturnType<typeof snapMs>, raw: number) =>
    s.snappedTo === null || s.kind === null || s.kind === "frame" ? null : { p: SNAP_PRIORITY[s.kind], d: Math.abs(s.ms - raw) };
  const ra = rank(a, startMs);
  const rb = rank(b, startMs + durMs);
  const useEnd = rb !== null && (ra === null || rb.p < ra.p || (rb.p === ra.p && rb.d < ra.d));
  if (useEnd) return { startMs: b.ms - durMs, snappedTo: b.snappedTo, kind: b.kind };
  if (ra) return { startMs: a.ms, snappedTo: a.snappedTo, kind: a.kind };
  if (opts.fps) return { startMs: snapToFrame(startMs, opts.fps), snappedTo: null, kind: "frame" };
  return { startMs, snappedTo: null, kind: null };
}

/** Time range the scroll viewport shows (plus `overscanPx` each side), clamped at 0. */
export function visibleWindow(v: { scrollLeft: number; viewportPx: number; pxPerMs: number; overscanPx?: number }): { startMs: number; endMs: number } {
  const over = v.overscanPx ?? 0;
  const z = v.pxPerMs > 0 ? v.pxPerMs : ZOOM_MIN;
  return { startMs: Math.max(0, Math.floor((v.scrollLeft - over) / z)), endMs: Math.ceil((v.scrollLeft + Math.max(0, v.viewportPx) + over) / z) };
}

/** [startMs, endMs) overlaps the window. */
export const inWindow = (startMs: number, endMs: number, win: { startMs: number; endMs: number }): boolean => endMs >= win.startMs && startMs <= win.endMs;

const STEPS = [100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000];

/** Ruler ticks of [startMs, endMs] (pass the VISIBLE window): majors ≥ 80px apart (labelled), 4–5 minors between. */
export function rulerTicks(startMs: number, endMs: number, pxPerMs: number): Array<{ ms: number; major: boolean }> {
  const step = STEPS.find((s) => s * pxPerMs >= 80) ?? STEPS[STEPS.length - 1]!;
  const minor = step % 5 === 0 ? step / 5 : step / 4;
  const out: Array<{ ms: number; major: boolean }> = [];
  const first = Math.floor(Math.max(0, startMs) / minor) * minor;
  for (let ms = first; ms <= endMs && out.length < 4000; ms += minor) out.push({ ms, major: ms % step === 0 });
  return out;
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** HH:MM:SS:FF */
export function formatTimecode(ms: number, fps: number): string {
  const t = Math.max(0, ms);
  const totalSec = Math.floor(t / 1000);
  const frames = Math.floor(((t % 1000) / 1000) * fps);
  return `${p2(Math.floor(totalSec / 3600))}:${p2(Math.floor((totalSec % 3600) / 60))}:${p2(totalSec % 60)}:${p2(frames)}`;
}

/** MM:SS.d (short labels); H:MM:SS.d from one hour on */
export function formatShort(ms: number): string {
  const t = Math.max(0, Math.round(ms / 100)) * 100;
  const totalSec = Math.floor(t / 1000);
  const tenth = Math.floor((t % 1000) / 100);
  if (totalSec >= 3600) return `${Math.floor(totalSec / 3600)}:${p2(Math.floor((totalSec % 3600) / 60))}:${p2(totalSec % 60)}.${tenth}`;
  return `${p2(Math.floor(totalSec / 60))}:${p2(totalSec % 60)}.${tenth}`;
}
