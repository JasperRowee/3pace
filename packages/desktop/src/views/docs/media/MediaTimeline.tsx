/**
 * Magnetic multitrack timeline (video / audio / subtitle) on the uncut timeline: drag to move, edge handles to
 * trim, 6px snapping (playhead > clip / cue edges > origin, else the project's frame grid), cuts drawn as hatched
 * regions, AI review hunks as ghost regions with per-hunk accept / reject. Only the scroll viewport (plus one
 * viewport of overscan each side) is mounted — ruler ticks, cues, clips, cuts, waveforms and ghosts — so a long
 * project stays complete and light at any zoom.
 */
import { clipDurationMs, type MediaHunkTarget, type MediaProjectV2 } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Check, Lock, Unlock, Volume2, VolumeX, X } from "lucide-react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { MediaWaveform } from "./MediaWaveform.tsx";
import { effectiveZoom, formatShort, inWindow, msToPx, pxToMs, rulerTicks, snapClipMove, snapMs, snapTargetsTyped, snapToFrame, timelineSpanMs, visibleWindow } from "./timelineGeometry.ts";

export interface GhostHunk {
  reviewId: string;
  hunkId: string;
  target: MediaHunkTarget;
}

const HEADER_W = 132;
const RULER_H = 24;
const ROW_H = { video: 56, audio: 44, subtitle: 30 } as const;

type Drag =
  | { kind: "move"; clipId: string; originX: number; originStart: number; trackId: string; preview: number; previewTrack: string }
  | { kind: "trim-in" | "trim-out"; clipId: string; originX: number; inMs: number; outMs: number; startMs: number; preview: { inMs: number; outMs: number; startMs: number } }
  | { kind: "range"; originMs: number; preview: { startMs: number; endMs: number } };

export function MediaTimeline(props: {
  project: MediaProjectV2;
  zoom: number;
  playheadMs: number;
  selectedClipId: string | null;
  selection: { startMs: number; endMs: number } | null;
  ghosts: GhostHunk[];
  peaks: Record<string, { peaksPerSecond: number; values: number[] } | undefined>;
  thumbs: Record<string, string | undefined>;
  readOnly: boolean;
  onSeek: (uncutMs: number) => void;
  onSelectClip: (clipId: string | null) => void;
  onSelectRange: (range: { startMs: number; endMs: number } | null) => void;
  onMoveClip: (clipId: string, startMs: number, trackId: string) => void;
  onTrimClip: (clipId: string, next: { inMs: number; outMs: number; startMs: number }) => void;
  onTrackFlag: (trackId: string, patch: { muted?: boolean; locked?: boolean }) => void;
  onDecideHunk: (reviewId: string, hunkId: string, decision: "accept" | "reject") => void;
}) {
  const { project: p } = props;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const totalMs = useMemo(() => timelineSpanMs(p), [p]);
  // every position / hit-test uses the EFFECTIVE zoom, so the canvas never exceeds the browser's layout limit
  const zoom = effectiveZoom(props.zoom, totalMs);
  const width = msToPx(totalMs, zoom);
  // the scroll viewport: what is mounted is derived from it (virtual rendering)
  const [view, setView] = useState({ left: 0, width: 0 });
  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setView((v) => (v.left === el.scrollLeft && v.width === el.clientWidth ? v : { left: el.scrollLeft, width: el.clientWidth }));
  }, []);
  useLayoutEffect(() => {
    measure();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);
  useLayoutEffect(measure, [measure, zoom]);
  const viewportPx = view.width > 0 ? view.width : typeof window !== "undefined" ? window.innerWidth || 1600 : 1600;
  const win = useMemo(() => visibleWindow({ scrollLeft: view.left, viewportPx, pxPerMs: zoom, overscanPx: Math.max(600, viewportPx) }), [view.left, viewportPx, zoom]);
  const ticks = useMemo(() => rulerTicks(win.startMs, Math.min(win.endMs, totalMs), zoom), [win, totalMs, zoom]);
  const fps = p.fps;
  const assets = useMemo(() => new Map(p.timeline.assets.map((a) => [a.id, a])), [p]);

  const xToMs = useCallback(
    (clientX: number) => {
      const el = scrollRef.current;
      const left = el ? el.getBoundingClientRect().left - el.scrollLeft : 0;
      return Math.max(0, pxToMs(clientX - left, zoom));
    },
    [zoom],
  );

  const beginDrag = (e: ReactPointerEvent, next: Drag) => {
    if (props.readOnly && next.kind !== "range") return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setDrag(next);
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    if (!drag) return;
    if (drag.kind === "range") {
      const ms = snapToFrame(xToMs(e.clientX), fps);
      setDrag({ ...drag, preview: { startMs: Math.min(drag.originMs, ms), endMs: Math.max(drag.originMs, ms) } });
      return;
    }
    const clip = p.timeline.clips.find((c) => c.id === drag.clipId);
    if (!clip) return;
    const targets = snapTargetsTyped(p, { playheadMs: props.playheadMs, excludeClipId: clip.id });
    const dMs = pxToMs(e.clientX - drag.originX, zoom);
    if (drag.kind === "move") {
      const raw = Math.max(0, drag.originStart + dMs);
      // both edges compete by priority, then distance; none in reach → the frame grid
      const snapped = snapClipMove(raw, clipDurationMs(clip), targets, zoom, { fps });
      const start = snapped.startMs;
      setSnapLine(snapped.snappedTo);
      const row = (e.target as Element | null)?.closest?.("[data-track-id]")?.getAttribute("data-track-id");
      const tr = row ? p.timeline.tracks.find((t) => t.id === row) : undefined;
      const sameKind = tr && tr.kind === p.timeline.tracks.find((t) => t.id === drag.trackId)?.kind;
      setDrag({ ...drag, preview: Math.max(0, Math.round(start)), previewTrack: sameKind ? tr!.id : drag.previewTrack });
      return;
    }
    const asset = assets.get(clip.assetId);
    const maxOut = asset ? (asset.kind === "image" ? 3_600_000 : asset.durationMs) : drag.outMs;
    if (drag.kind === "trim-in") {
      const s = snapMs(drag.startMs + dMs, targets, zoom, { fps });
      const delta = Math.round(Math.min(drag.outMs - drag.inMs - 100, Math.max(-drag.inMs, s.ms - drag.startMs)));
      setSnapLine(s.snappedTo);
      setDrag({ ...drag, preview: { inMs: drag.inMs + delta, outMs: drag.outMs, startMs: drag.startMs + delta } });
    } else {
      const s = snapMs(drag.startMs + (drag.outMs - drag.inMs) + dMs, targets, zoom, { fps });
      const out = Math.round(Math.min(maxOut, Math.max(drag.inMs + 100, drag.inMs + (s.ms - drag.startMs))));
      setSnapLine(s.snappedTo);
      setDrag({ ...drag, preview: { inMs: drag.inMs, outMs: out, startMs: drag.startMs } });
    }
  };

  const onPointerUp = (e: ReactPointerEvent) => {
    const d = drag;
    setDrag(null);
    setSnapLine(null);
    if (!d) return;
    if (d.kind === "range") {
      const { startMs, endMs } = d.preview;
      if (endMs - startMs < pxToMs(4, zoom)) {
        props.onSelectRange(null);
        props.onSeek(snapToFrame(xToMs(e.clientX), fps));
      } else props.onSelectRange({ startMs: Math.round(startMs), endMs: Math.round(endMs) });
      return;
    }
    if (d.kind === "move") {
      if (d.preview !== d.originStart || d.previewTrack !== d.trackId) props.onMoveClip(d.clipId, d.preview, d.previewTrack);
      return;
    }
    if (d.preview.inMs !== d.inMs || d.preview.outMs !== d.outMs) props.onTrimClip(d.clipId, d.preview);
  };

  const sel = drag?.kind === "range" ? drag.preview : props.selection;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden border-t-[0.5px] border-[var(--m-line)] bg-[var(--m-bg)]" data-testid="media-timeline">
      {/* track headers */}
      <div className="shrink-0 border-r-[0.5px] border-[var(--m-line)]" style={{ width: HEADER_W }}>
        <div style={{ height: RULER_H }} className="border-b-[0.5px] border-[var(--m-line)]" />
        {p.timeline.tracks.map((t) => (
          <div key={t.id} className="flex items-center gap-1 border-b-[0.5px] border-[var(--m-line)] px-2 text-[11px] text-[var(--m-ink-2)]" style={{ height: ROW_H[t.kind] }}>
            <span className="w-4 font-mono text-[10px] uppercase text-[var(--m-ink-3)]">{t.kind === "video" ? "V" : t.kind === "audio" ? "A" : "S"}</span>
            <span className="min-w-0 flex-1 truncate" title={t.name}>
              {t.name}
              {t.lang ? <span className="ml-1 text-[var(--m-ink-3)]">{t.lang}</span> : null}
            </span>
            {t.kind !== "subtitle" ? (
              <button type="button" className="tp-press grid h-6 w-6 place-items-center rounded-[7px] hover:bg-[var(--m-raise)]" title={t.muted ? "取消静音" : "静音"} aria-pressed={t.muted} disabled={props.readOnly} onClick={() => props.onTrackFlag(t.id, { muted: !t.muted })}>
                {t.muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
              </button>
            ) : null}
            <button type="button" className="tp-press grid h-6 w-6 place-items-center rounded-[7px] hover:bg-[var(--m-raise)]" title={t.locked ? "解锁轨道" : "锁定轨道"} aria-pressed={t.locked} disabled={props.readOnly} onClick={() => props.onTrackFlag(t.id, { locked: !t.locked })}>
              {t.locked ? <Lock size={12} /> : <Unlock size={12} />}
            </button>
          </div>
        ))}
      </div>
      {/* lanes */}
      <div ref={scrollRef} data-testid="media-timeline-scroll" className="relative min-w-0 flex-1 overflow-auto" onScroll={measure} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        <div className="relative" style={{ width }} data-testid="media-timeline-canvas">
          {/* ruler */}
          <div
            className="sticky top-0 z-20 cursor-text border-b-[0.5px] border-[var(--m-line)] bg-[var(--m-bg)]"
            style={{ height: RULER_H }}
            data-testid="media-ruler"
            onPointerDown={(e) => {
              const ms = snapToFrame(xToMs(e.clientX), fps);
              beginDrag(e, { kind: "range", originMs: ms, preview: { startMs: ms, endMs: ms } });
            }}
          >
            {ticks.map((t) => (
              <div key={t.ms} className="absolute bottom-0" style={{ left: msToPx(t.ms, zoom) }}>
                <div className={cn("w-px bg-[var(--m-ink-3)]", t.major ? "h-2.5 opacity-80" : "h-1.5 opacity-40")} />
                {t.major ? <span className="tp-tabular absolute bottom-3 left-1 font-mono text-[10px] text-[var(--m-ink-3)]">{formatShort(t.ms)}</span> : null}
              </div>
            ))}
          </div>
          {p.timeline.tracks.map((t) => {
            const dragging = (c: { id: string }) => drag !== null && drag.kind !== "range" && drag.clipId === c.id;
            const clips = p.timeline.clips.filter(
              (c) =>
                (c.trackId === t.id || (drag?.kind === "move" && drag.clipId === c.id && drag.previewTrack === t.id)) &&
                (dragging(c) || inWindow(c.startMs, c.startMs + clipDurationMs(c), win)),
            );
            return (
              <div key={t.id} data-track-id={t.id} className={cn("relative border-b-[0.5px] border-[var(--m-line)]", t.locked && "opacity-60")} style={{ height: ROW_H[t.kind] }}>
                {t.kind === "subtitle"
                  ? p.timeline.cues
                      .filter((c) => c.trackId === t.id && inWindow(c.startMs, c.endMs, win))
                      .map((c) => (
                        <div key={c.id} data-cue-id={c.id} className="absolute top-1 bottom-1 truncate rounded-[5px] border-[0.5px] border-[var(--m-line-strong)] bg-[var(--m-raise)] px-1.5 text-[10.5px] leading-[20px] text-[var(--m-ink-1)]" style={{ left: msToPx(c.startMs, zoom), width: Math.max(2, msToPx(c.endMs - c.startMs, zoom)) }} title={c.text}>
                          {c.text}
                        </div>
                      ))
                  : clips.map((c) => {
                      const moving = drag?.kind === "move" && drag.clipId === c.id;
                      if (moving && drag.previewTrack !== t.id) return null;
                      const trim = (drag?.kind === "trim-in" || drag?.kind === "trim-out") && drag.clipId === c.id ? drag.preview : null;
                      const startMs = moving ? drag.preview : trim ? trim.startMs : c.startMs;
                      const inMs = trim ? trim.inMs : c.inMs;
                      const outMs = trim ? trim.outMs : c.outMs;
                      const w = Math.max(2, msToPx(outMs - inMs, zoom));
                      const asset = assets.get(c.assetId);
                      // only the part of the clip inside the window is drawn in detail (waveform, cut hatching)
                      const visStart = Math.max(startMs, win.startMs);
                      const visEnd = Math.min(startMs + (outMs - inMs), win.endMs);
                      const visIn = inMs + Math.max(0, visStart - startMs);
                      const visOut = inMs + Math.max(0, visEnd - startMs);
                      const cuts = p.timeline.cuts.filter((x) => x.assetId === c.assetId && x.endMs > Math.max(inMs, visIn) && x.startMs < Math.min(outMs, visOut));
                      const selected = props.selectedClipId === c.id;
                      return (
                        <div
                          key={c.id}
                          data-clip-id={c.id}
                          className={cn(
                            "absolute top-1 bottom-1 overflow-hidden rounded-[6px] border-[0.5px] bg-[var(--m-clip)] text-[10.5px] text-[var(--m-ink-1)]",
                            selected ? "border-[var(--m-ink-1)] shadow-[0_0_0_1px_var(--m-ink-1)]" : "border-[var(--m-line-strong)]",
                            !props.readOnly && !t.locked && "cursor-grab active:cursor-grabbing",
                          )}
                          style={{ left: msToPx(startMs, zoom), width: w }}
                          onPointerDown={(e) => {
                            props.onSelectClip(c.id);
                            if (t.locked) return;
                            beginDrag(e, { kind: "move", clipId: c.id, originX: e.clientX, originStart: c.startMs, trackId: t.id, preview: c.startMs, previewTrack: t.id });
                          }}
                        >
                          {t.kind === "video" && props.thumbs[c.id] ? <img src={props.thumbs[c.id]} alt="" className="pointer-events-none absolute inset-y-0 left-0 h-full w-auto opacity-70" /> : null}
                          {asset?.hasAudio && visOut > visIn ? (
                            <div className="pointer-events-none absolute inset-y-0" style={{ left: msToPx(visIn - inMs, zoom), width: Math.max(1, msToPx(visOut - visIn, zoom)) }}>
                              <MediaWaveform peaks={props.peaks[c.assetId] ?? null} inMs={visIn} outMs={visOut} width={Math.max(1, msToPx(visOut - visIn, zoom))} height={ROW_H[t.kind] - 8} />
                            </div>
                          ) : null}
                          <span className="pointer-events-none relative z-[1] block truncate px-1.5 pt-0.5 font-medium" style={visStart > startMs ? { marginLeft: msToPx(visStart - startMs, zoom) } : undefined}>
                            {asset?.name ?? c.assetId}
                          </span>
                          {cuts.map((x) => (
                            <div
                              key={x.id}
                              data-cut-id={x.id}
                              title={x.reason === "silence" ? "已去气口" : x.reason === "text_delete" ? "删字剪辑" : "剪除"}
                              className="pointer-events-none absolute inset-y-0 z-[2] border-x-[0.5px] border-[var(--m-ink-3)] bg-[repeating-linear-gradient(135deg,rgba(0,0,0,0.55)_0_3px,rgba(255,255,255,0.08)_3px_6px)]"
                              style={{ left: msToPx(Math.max(inMs, x.startMs) - inMs, zoom), width: Math.max(1, msToPx(Math.min(outMs, x.endMs) - Math.max(inMs, x.startMs), zoom)) }}
                            />
                          ))}
                          {!props.readOnly && !t.locked ? (
                            <>
                              <div className="absolute inset-y-0 left-0 z-[3] w-1.5 cursor-ew-resize hover:bg-[var(--m-ink-1)]/40" onPointerDown={(e) => beginDrag(e, { kind: "trim-in", clipId: c.id, originX: e.clientX, inMs: c.inMs, outMs: c.outMs, startMs: c.startMs, preview: { inMs: c.inMs, outMs: c.outMs, startMs: c.startMs } })} />
                              <div className="absolute inset-y-0 right-0 z-[3] w-1.5 cursor-ew-resize hover:bg-[var(--m-ink-1)]/40" onPointerDown={(e) => beginDrag(e, { kind: "trim-out", clipId: c.id, originX: e.clientX, inMs: c.inMs, outMs: c.outMs, startMs: c.startMs, preview: { inMs: c.inMs, outMs: c.outMs, startMs: c.startMs } })} />
                            </>
                          ) : null}
                        </div>
                      );
                    })}
                {props.ghosts
                  .filter((g) => g.target.trackId === t.id && g.target.startMs !== undefined && inWindow(g.target.startMs, g.target.endMs ?? g.target.startMs, win))
                  .map((g) => (
                    <GhostRegion key={g.hunkId} ghost={g} zoom={zoom} onDecide={props.onDecideHunk} />
                  ))}
              </div>
            );
          })}
          {/* hunks without a time anchor (tracks / assets / transcripts / project) */}
          {props.ghosts.some((g) => g.target.startMs === undefined || !p.timeline.tracks.some((t) => t.id === g.target.trackId)) ? (
            <div className="sticky left-0 flex flex-wrap gap-1.5 px-2 py-1.5">
              {props.ghosts
                .filter((g) => g.target.startMs === undefined || !p.timeline.tracks.some((t) => t.id === g.target.trackId))
                .map((g) => (
                  <GhostChip key={g.hunkId} ghost={g} onDecide={props.onDecideHunk} />
                ))}
            </div>
          ) : null}
          {sel ? <div className="pointer-events-none absolute bottom-0 z-10 bg-[var(--m-ink-1)]/10 outline outline-[0.5px] outline-[var(--m-ink-2)]" style={{ top: RULER_H, left: msToPx(sel.startMs, zoom), width: Math.max(1, msToPx(sel.endMs - sel.startMs, zoom)) }} data-testid="media-range" /> : null}
          {snapLine !== null ? <div className="pointer-events-none absolute top-0 bottom-0 z-30 w-px bg-[var(--m-warn)]" style={{ left: msToPx(snapLine, zoom) }} /> : null}
          <div className="pointer-events-none absolute top-0 bottom-0 z-30 w-px bg-[var(--m-ink-1)]" style={{ left: msToPx(props.playheadMs, zoom) }} data-testid="media-playhead">
            <div className="absolute -left-[4px] top-0 h-2 w-[9px] rounded-b-[2px] bg-[var(--m-ink-1)]" />
          </div>
        </div>
      </div>
    </div>
  );
}

function HunkButtons({ ghost, onDecide }: { ghost: GhostHunk; onDecide: (reviewId: string, hunkId: string, d: "accept" | "reject") => void }) {
  return (
    <span className="pointer-events-auto ml-auto flex shrink-0 gap-0.5">
      <button type="button" data-testid="hunk-accept" className="tp-press grid h-5 w-5 place-items-center rounded-[5px] bg-[var(--m-ink-1)] text-[var(--m-bg)]" title="接受这处 AI 修改" onClick={() => onDecide(ghost.reviewId, ghost.hunkId, "accept")}>
        <Check size={11} />
      </button>
      <button type="button" data-testid="hunk-reject" className="tp-press grid h-5 w-5 place-items-center rounded-[5px] border-[0.5px] border-[var(--m-line-strong)] text-[var(--m-ink-1)]" title="拒绝并回退这处修改" onClick={() => onDecide(ghost.reviewId, ghost.hunkId, "reject")}>
        <X size={11} />
      </button>
    </span>
  );
}

function GhostRegion({ ghost, zoom, onDecide }: { ghost: GhostHunk; zoom: number; onDecide: (reviewId: string, hunkId: string, d: "accept" | "reject") => void }) {
  const s = ghost.target.startMs ?? 0;
  const e = Math.max(s + 1, ghost.target.endMs ?? s + 1);
  return (
    <div data-ghost-hunk={ghost.hunkId} className="pointer-events-none absolute inset-y-0 z-[15] flex items-start rounded-[6px] border border-dashed border-[var(--m-warn)] bg-[var(--m-warn)]/10" style={{ left: msToPx(s, zoom), width: Math.max(44, msToPx(e - s, zoom)) }}>
      <span className="truncate px-1 text-[10px] leading-4 text-[var(--m-warn)]">AI · {ghost.target.label}</span>
      <HunkButtons ghost={ghost} onDecide={onDecide} />
    </div>
  );
}

function GhostChip({ ghost, onDecide }: { ghost: GhostHunk; onDecide: (reviewId: string, hunkId: string, d: "accept" | "reject") => void }) {
  return (
    <div data-ghost-hunk={ghost.hunkId} className="flex items-center gap-1.5 rounded-full border border-dashed border-[var(--m-warn)] px-2 py-0.5 text-[10.5px] text-[var(--m-warn)]">
      AI · {ghost.target.label}
      <HunkButtons ghost={ghost} onDecide={onDecide} />
    </div>
  );
}
