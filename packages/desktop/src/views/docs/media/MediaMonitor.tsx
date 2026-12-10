/**
 * A/V preview over the EDL — the same EDL and the same picture rule the exporter renders:
 *  - clock: the AudioContext is the ONE master clock (`PlaybackClock` over `audioContextTime`);
 *  - sound: every audible segment is scheduled on that context from decoded buffers (`planAudioPlayback`), so audio is
 *    sample-accurate; assets that cannot be decoded in memory fall back to media elements corrected beyond 40 ms.
 *    A buffer that finishes decoding while playing is scheduled from the clock position at its start time and the
 *    fallback element keeps playing until that moment (hand-over, never a silent gap);
 *  - loads (audio decodes, WebCodecs probes) live in a `PreloadRegistry`, not in an effect run: a timeline edit never
 *    strands an asset in a loading state, and outdated results are dropped by token;
 *  - picture: `flattenVideoSpans` (top-most unmuted track with picture wins) decides what is on screen; MP4/MOV H.264
 *    is decoded frame by frame with WebCodecs from our own MP4 index (bounded VideoFrame cache), anything else falls
 *    back to a `<video>` element slaved to the clock with the same 40 ms tolerance; images are drawn as stills.
 * Subtitles are overlaid from the EDL cues.
 */
import { computeEdl, flattenVideoSpans, videoSpanAt, type MediaAsset, type MediaProjectV2 } from "@3pace/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { readMp4VideoIndex, httpRangeSource } from "./decode/mp4Index.ts";
import { browserWebCodecsDeps, webCodecsSupported, WebCodecsVideoSource } from "./decode/webcodecsSource.ts";
import { planAudioPlayback } from "./playback/audioPlan.ts";
import { audioContextTime, driftCorrection, PlaybackClock } from "./playback/clock.ts";
import { PreloadRegistry } from "./playback/preload.ts";

const API_ORIGIN = typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";
/** decoded in memory up to this length; longer sound plays through a clock-slaved element */
const MAX_BUFFER_MS = 20 * 60_000;
/** scheduling lead so the first buffers start exactly on the clock */
const LEAD_SEC = 0.08;

type VideoSource = { kind: "webcodecs"; source: WebCodecsVideoSource<VideoFrame> } | { kind: "element" } | { kind: "pending" };
type WcSource = WebCodecsVideoSource<VideoFrame>;

const urlOf = (a: MediaAsset) => `${API_ORIGIN}${a.src}`;

function newAudioContext(): AudioContext | null {
  const Ctor = typeof window !== "undefined" ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) : undefined;
  if (!Ctor) return null;
  try {
    return new Ctor({ latencyHint: "interactive" });
  } catch {
    return null;
  }
}

export function MediaMonitor({
  project,
  effMs,
  playing,
  seekSeq = 0,
  onClock,
  onEnded,
}: {
  project: MediaProjectV2;
  effMs: number;
  playing: boolean;
  /**
   * Seek generation: bumped by the owner on every user seek (scrub, click, frame step). While playing, a new value
   * restarts the audio master clock at `effMs` and reschedules sound from there; clock reports carry the generation
   * they belong to so the owner can drop a report of the previous one.
   */
  seekSeq?: number;
  onClock: (effMs: number, seekSeq: number) => void;
  onEnded: () => void;
}) {
  const edl = useMemo(() => computeEdl(project), [project]);
  const assets = useMemo(() => new Map(project.timeline.assets.map((a) => [a.id, a])), [project]);
  const spans = useMemo(() => flattenVideoSpans(edl, (id) => Boolean(assets.get(id)?.hasVideo)), [edl, assets]);
  const { width: W, height: H } = project.timeline.settings;

  const ctxRef = useRef<AudioContext | null>(null);
  const clockRef = useRef<PlaybackClock | null>(null);
  const audioLoads = useRef(new PreloadRegistry<AudioBuffer>());
  /** AudioContext time at which a late-decoded buffer takes over from its fallback element */
  const handoff = useRef(new Map<string, number>());
  const nodes = useRef<AudioBufferSourceNode[]>([]);
  /** assets whose sound is scheduled from buffers in the current play session (the rest use elements) */
  const scheduled = useRef(new Set<string>());
  const painted = useRef<number | null>(null);
  const videoLoads = useRef(new PreloadRegistry<WcSource>());
  /** WebCodecs sources that have drawn a frame (until then a mounted fallback element keeps the picture) */
  const wcShown = useRef(new Set<string>());
  const videoOf = (id: string): VideoSource | undefined => {
    const e = videoLoads.current.get(id);
    if (!e) return undefined;
    return e.status === "ready" ? { kind: "webcodecs", source: e.value } : e.status === "fallback" ? { kind: "element" } : { kind: "pending" };
  };
  const elements = useRef(new Map<string, HTMLMediaElement>());
  const images = useRef(new Map<string, HTMLImageElement>());
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [elementAsset, setElementAsset] = useState<string | null>(null);
  const [, bump] = useState(0);
  const edlRef = useRef(edl);
  edlRef.current = edl;
  const effRef = useRef(effMs);
  effRef.current = effMs;
  const cbRef = useRef({ onClock, onEnded });
  cbRef.current = { onClock, onEnded };

  const audioCtx = (): AudioContext | null => {
    if (!ctxRef.current) {
      ctxRef.current = newAudioContext();
      clockRef.current = ctxRef.current ? new PlaybackClock(audioContextTime(ctxRef.current)) : null;
    }
    return ctxRef.current;
  };

  // which assets are heard / seen at all
  const audible = useMemo(() => {
    const ids = new Set<string>();
    for (const t of edl.tracks) if (!t.muted) for (const s of t.segments) if (assets.get(s.assetId)?.hasAudio) ids.add(s.assetId);
    return ids;
  }, [edl, assets]);
  const pictured = useMemo(() => new Set(spans.map((s) => s.assetId)), [spans]);

  const startBuffer = (ctx: AudioContext, buf: AudioBuffer, item: { whenSec: number; offsetSec: number; durationSec: number; gain: number }) => {
    const node = ctx.createBufferSource();
    node.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = item.gain;
    node.connect(gain).connect(ctx.destination);
    node.start(item.whenSec, item.offsetSec, item.durationSec);
    nodes.current.push(node);
  };

  /** A buffer decoded while playing: scheduled from where the clock will be when it starts; the element hands over then. */
  const onLateBuffer = (id: string, buf: AudioBuffer) => {
    const ctx = ctxRef.current;
    const clock = clockRef.current;
    if (!ctx || !clock?.playing || scheduled.current.has(id)) return;
    const startAt = ctx.currentTime + LEAD_SEC;
    const from = clock.timeAt(startAt);
    for (const item of planAudioPlayback(edlRef.current, (x) => x === id, from, startAt)) startBuffer(ctx, buf, item);
    scheduled.current.add(id);
    handoff.current.set(id, startAt);
  };

  // loads: decode sound into buffers, probe WebCodecs sources (kept across edits; unneeded ones are aborted)
  useEffect(() => {
    audioLoads.current.retain(audible);
    videoLoads.current.retain(pictured);
    for (const id of audible) {
      const a = assets.get(id);
      if (!a || audioLoads.current.get(id)) continue;
      const ctx = a.durationMs > MAX_BUFFER_MS ? null : audioCtx();
      if (!ctx) {
        audioLoads.current.setFallback(id);
        bump((n) => n + 1);
        continue;
      }
      audioLoads.current.begin(
        id,
        async (signal) => {
          const r = await fetch(urlOf(a), { signal });
          if (!r.ok) throw new Error(String(r.status));
          return ctx.decodeAudioData(await r.arrayBuffer());
        },
        (aid, buf) => {
          if (buf) onLateBuffer(aid, buf);
          bump((n) => n + 1);
        },
      );
    }
    for (const id of pictured) {
      const a = assets.get(id);
      if (!a || a.kind === "image" || videoLoads.current.get(id)) continue;
      if (!webCodecsSupported()) {
        videoLoads.current.setFallback(id);
        continue;
      }
      videoLoads.current.begin(
        id,
        async (signal) => {
          const src = await httpRangeSource(urlOf(a));
          const index = src && !signal.aborted ? await readMp4VideoIndex(src) : null;
          if (!src || !index || signal.aborted) return null;
          let supported = false;
          try {
            supported = Boolean((await VideoDecoder.isConfigSupported({ codec: index.codec, description: index.description, codedWidth: index.codedWidth, codedHeight: index.codedHeight })).supported);
          } catch {
            supported = false;
          }
          return supported ? new WebCodecsVideoSource(index, src, browserWebCodecsDeps()) : null;
        },
        () => bump((n) => n + 1),
        (source) => source.close(),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audible, pictured, assets]);

  /** Draws the picture at effective time `t`; slaves fallback elements to it. */
  const paint = (t: number, isPlaying: boolean) => {
    const span = videoSpanAt(spans, t);
    const asset = span ? assets.get(span.assetId) : undefined;
    const g = canvas.current?.getContext?.("2d") ?? null;
    let elementId: string | null = null;
    if (g) {
      g.fillStyle = "#000";
      g.fillRect(0, 0, W, H);
    }
    if (span && asset) {
      const drawFit = (img: CanvasImageSource, iw: number, ih: number) => {
        if (!g || !iw || !ih) return;
        const k = Math.min(W / iw, H / ih);
        g.drawImage(img, (W - iw * k) / 2, (H - ih * k) / 2, iw * k, ih * k);
      };
      if (asset.kind === "image") {
        let img = images.current.get(asset.id);
        if (!img && typeof Image !== "undefined") {
          img = new Image();
          img.crossOrigin = "anonymous";
          img.onload = () => bump((n) => n + 1);
          img.src = urlOf(asset);
          images.current.set(asset.id, img);
        }
        if (img?.complete && img.naturalWidth) drawFit(img, img.naturalWidth, img.naturalHeight);
      } else {
        const v = videoOf(asset.id);
        let useElement = v?.kind === "element" || v?.kind === "pending";
        if (v?.kind === "webcodecs") {
          const frame = v.source.peek(span.srcMs);
          if (frame) {
            drawFit(frame, frame.displayWidth, frame.displayHeight);
            if (!wcShown.current.has(asset.id)) {
              wcShown.current.add(asset.id);
              if (elements.current.has(`v:${asset.id}`)) bump((n) => n + 1); // the fallback element can go now
            }
          } else if (elements.current.has(`v:${asset.id}`)) useElement = true; // keep the picture until frames flow
          painted.current = frame?.timestamp ?? null;
          void v.source.frameAt(span.srcMs).then((f) => {
            // paused scrubbing: repaint once (only when a newer exact frame arrived)
            if (f && f.timestamp !== painted.current && !clockRef.current?.playing) bump((n) => n + 1);
          });
        }
        if (useElement) {
          elementId = asset.id;
          const el = elements.current.get(`v:${asset.id}`);
          if (el) {
            const target = driftCorrection(el.currentTime, span.srcMs);
            if (target !== null || !isPlaying) {
              try {
                el.currentTime = span.srcMs / 1000;
              } catch {
                /* metadata not loaded yet */
              }
            }
            if (isPlaying && el.paused) void el.play?.().catch(() => {});
            if (!isPlaying && !el.paused) el.pause();
          }
        }
      }
    }
    for (const [k, el] of elements.current) if (k.startsWith("v:") && k !== `v:${elementId}` && !el.paused) el.pause();
    setElementAsset((cur) => (cur === elementId ? cur : elementId));
  };

  /** Sound that could not be buffered: one element per asset, slaved to the clock (40 ms tolerance). */
  const slaveAudioElements = (t: number, isPlaying: boolean) => {
    const now = ctxRef.current?.currentTime ?? 0;
    for (const id of audible) {
      const el = elements.current.get(`a:${id}`);
      if (!el) continue;
      if (scheduled.current.has(id)) {
        const at = handoff.current.get(id);
        // buffered sound has started (or was there from the start): the element stops
        if (at === undefined || now >= at) {
          if (!el.paused) el.pause();
          continue;
        }
      }
      const seg = planAudioPlayback(edl, (x) => x === id, t, 0).find((p) => p.whenSec === 0);
      if (!seg || !isPlaying) {
        if (!el.paused) el.pause();
        continue;
      }
      const target = driftCorrection(el.currentTime, seg.offsetSec * 1000);
      if (target !== null) el.currentTime = target;
      el.volume = Math.min(1, seg.gain);
      if (el.paused) void el.play?.().catch(() => {});
    }
  };

  const stopNodes = () => {
    for (const n of nodes.current.splice(0)) {
      try {
        n.stop();
        n.disconnect();
      } catch {
        /* already stopped */
      }
    }
  };

  // transport: play schedules every buffered segment on the context and starts the clock with the same lead
  useEffect(() => {
    if (!playing) {
      const t = clockRef.current?.playing ? clockRef.current.pause() : effRef.current;
      stopNodes();
      paint(t, false);
      slaveAudioElements(t, false);
      return;
    }
    const ctx = audioCtx();
    const clock = clockRef.current;
    if (!ctx || !clock) {
      cbRef.current.onEnded(); // no audio clock available: nothing can play in sync
      return;
    }
    void ctx.resume?.();
    const from = effRef.current;
    const startAt = ctx.currentTime + LEAD_SEC;
    clock.start(from, startAt);
    handoff.current.clear();
    scheduled.current = new Set([...audible].filter((id) => audioLoads.current.ready(id) !== null));
    for (const item of planAudioPlayback(edl, (id) => scheduled.current.has(id), from, startAt)) {
      const buf = audioLoads.current.ready(item.assetId);
      if (buf) startBuffer(ctx, buf, item);
    }
    const seq = seekSeq;
    let raf = 0;
    const tick = () => {
      const t = clock.timeMs();
      // a late buffer took over: unmount its fallback element
      for (const [id, at] of handoff.current) {
        if (ctx.currentTime >= at) {
          handoff.current.delete(id);
          bump((n) => n + 1);
        }
      }
      if (t >= edl.durationMs) {
        clock.pause();
        stopNodes();
        paint(edl.durationMs, false);
        slaveAudioElements(edl.durationMs, false);
        cbRef.current.onClock(edl.durationMs, seq);
        cbRef.current.onEnded();
        return;
      }
      paint(t, true);
      slaveAudioElements(t, true);
      cbRef.current.onClock(t, seq);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      stopNodes();
    };
    // a new seek generation restarts the session from `effMs` (cleanup stops the old nodes and frame loop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, edl, seekSeq]);

  // scrubbing while paused (and repaint when a frame / image / source became available)
  useEffect(() => {
    if (!playing) paint(effMs, false);
  });

  useEffect(
    () => () => {
      stopNodes();
      for (const source of videoLoads.current.clear()) source.close();
      audioLoads.current.clear();
      wcShown.current.clear();
      for (const el of elements.current.values()) el.pause();
      void ctxRef.current?.close?.().catch(() => {});
      ctxRef.current = null;
      clockRef.current = null;
    },
    [],
  );

  // fallback pictures: no WebCodecs (or still probing), or WebCodecs that has not drawn yet while an element shows
  const elementVideos = [...pictured].filter((id) => {
    const v = videoOf(id);
    if (!v || assets.get(id)?.kind === "image") return false;
    if (v.kind !== "webcodecs") return true;
    return !wcShown.current.has(id) && elements.current.has(`v:${id}`);
  });
  // sound without a ready buffer (too long, undecodable, still decoding) plays through a clock-slaved element; a
  // buffer that arrived mid-play takes over only at its scheduled start
  const elementAudio = [...audible].filter((id) => {
    if (audioLoads.current.ready(id) === null) return true;
    return playing && handoff.current.has(id);
  });
  const cue = edl.cues.find((c) => effMs >= c.startMs && effMs < c.endMs);

  return (
    <div data-testid="media-monitor" className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-black p-3">
      <div className="relative max-h-full max-w-full overflow-hidden bg-[#050505]" style={{ aspectRatio: `${W} / ${H}`, height: "100%" }}>
        <canvas ref={canvas} data-testid="media-monitor-canvas" width={W} height={H} className="absolute inset-0 h-full w-full" />
        {elementVideos.map((id) => (
          <video
            key={id}
            ref={(el) => {
              if (el) elements.current.set(`v:${id}`, el);
              else elements.current.delete(`v:${id}`);
            }}
            src={urlOf(assets.get(id)!)}
            preload="auto"
            playsInline
            muted
            crossOrigin="anonymous"
            className="absolute inset-0 h-full w-full object-contain"
            style={{ opacity: elementAsset === id ? 1 : 0 }}
          />
        ))}
        {elementAudio.map((id) => (
          <audio
            key={id}
            ref={(el) => {
              if (el) elements.current.set(`a:${id}`, el);
              else elements.current.delete(`a:${id}`);
            }}
            src={urlOf(assets.get(id)!)}
            preload="auto"
            crossOrigin="anonymous"
          />
        ))}
        {edl.durationMs === 0 ? <div className="absolute inset-0 grid place-items-center text-[12px] text-[var(--m-ink-3)]">导入素材后在这里预览</div> : null}
        {cue ? (
          <div className="pointer-events-none absolute inset-x-6 bottom-[6%] text-center">
            <span className="rounded-[4px] bg-black/60 px-2 py-0.5 text-[15px] leading-snug text-white">{cue.text}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Poster for a video clip at its in-point (timeline thumbnails): a WebCodecs `VideoFrame` of a hidden element's
 * decoded frame; falls back to a plain canvas draw where VideoFrame is unavailable.
 */
export async function captureClipThumb(src: string, atMs: number, height = 48): Promise<string | null> {
  if (typeof document === "undefined") return null;
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";
  video.src = `${API_ORIGIN}${src}`;
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout")), 4000);
      video.onloadeddata = () => {
        video.currentTime = Math.max(0, atMs / 1000);
      };
      video.onseeked = () => {
        clearTimeout(t);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(t);
        reject(new Error("decode"));
      };
    });
    const w = Math.max(1, Math.round((video.videoWidth / Math.max(1, video.videoHeight)) * height));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = height;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    const VF = (globalThis as { VideoFrame?: new (src: CanvasImageSource) => VideoFrame & CanvasImageSource }).VideoFrame;
    if (VF) {
      const frame = new VF(video);
      try {
        ctx.drawImage(frame, 0, 0, w, height);
      } finally {
        frame.close();
      }
    } else ctx.drawImage(video, 0, 0, w, height);
    return c.toDataURL("image/jpeg", 0.7);
  } catch {
    return null;
  } finally {
    video.removeAttribute("src");
    video.load?.();
  }
}
