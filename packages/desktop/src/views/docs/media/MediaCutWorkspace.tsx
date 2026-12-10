/**
 * Pro edit mode: dark cinema workspace — library (top left), monitor (top middle), inspector + transcript + AI
 * director (top right), multitrack timeline (bottom). One project kernel (shared ops / EDL) for preview, export,
 * AI ops and the director mode.
 */
import {
  clipDurationMs,
  computeEdl,
  describeMediaHunk,
  toLegacyCapsule,
  type DocItem,
  type MediaAsset,
  type MediaOp,
  type MediaProjectV2,
} from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Download, Loader2, Minus, Pause, Play, Plus, Scissors, SkipBack, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { desktopApi } from "../../../lib/api.ts";
import { docVaultApi } from "../../../lib/docVaultApi.ts";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { EditorShellToolbar } from "../shell/editorShellBridge.tsx";
import { activeSegmentsAt, unmapTimelineMs } from "./edlPlayback.ts";
import { MediaAiPanel, type AiBusy } from "./MediaAiPanel.tsx";
import { mediaApi, type MediaCapabilities } from "./mediaApi.ts";
import { buildMediaCapsule } from "./mediaCapsule.ts";
import { dubTarget } from "./mediaDub.ts";
import { MediaLibrary } from "./MediaLibrary.tsx";
import { captureClipThumb, MediaMonitor } from "./MediaMonitor.tsx";
import { MediaTimeline, type GhostHunk } from "./MediaTimeline.tsx";
import { MediaTranscriptPane } from "./MediaTranscriptPane.tsx";
import { effectiveZoom, formatShort, formatTimecode, maxZoomFor, timelineSpanMs, ZOOM_DEFAULT } from "./timelineGeometry.ts";
import { useMediaProject } from "./useMediaProject.ts";

/** Dark cinema palette (neutral greys, no hue except the semantic "pending" amber). */
export const MEDIA_CINEMA_VARS = {
  "--m-bg": "#0e0e0e",
  "--m-panel": "#121212",
  "--m-raise": "#1c1c1c",
  "--m-clip": "#242424",
  "--m-line": "rgba(255,255,255,0.08)",
  "--m-line-strong": "rgba(255,255,255,0.16)",
  "--m-ink-1": "#f2f2f2",
  "--m-ink-2": "#c4c4c4",
  "--m-ink-3": "#939393",
  "--m-warn": "#e6b85c",
} as CSSProperties;

const MAX_BASE64_UPLOAD = 256 * 1024 * 1024;

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result ?? "");
      resolve(s.includes(",") ? s.slice(s.indexOf(",") + 1) : s);
    };
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(file);
  });
}

/** Duration / stream hints from the browser decoder (server ffprobe stays authoritative when present). */
function probeLocal(file: File): Promise<{ durationMs?: number; hasVideo?: boolean; hasAudio?: boolean }> {
  if (file.type.startsWith("image/") || typeof URL.createObjectURL !== "function") return Promise.resolve({});
  return new Promise((resolve) => {
    const isVideo = file.type.startsWith("video/");
    const el = document.createElement(isVideo ? "video" : "audio");
    const url = URL.createObjectURL(file);
    const done = (v: { durationMs?: number; hasVideo?: boolean; hasAudio?: boolean }) => {
      URL.revokeObjectURL(url);
      resolve(v);
    };
    const t = setTimeout(() => done({}), 5000);
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      clearTimeout(t);
      const d = Number.isFinite(el.duration) ? Math.round(el.duration * 1000) : undefined;
      done({ durationMs: d, hasVideo: isVideo && (el as HTMLVideoElement).videoWidth > 0, hasAudio: true });
    };
    el.onerror = () => {
      clearTimeout(t);
      done({});
    };
    el.src = url;
  });
}

function aiPrompt(kind: "ask" | "bilingual", text: string, label: string): string {
  const rule = "请先用 media_read_project 读取工程与 headVersionId，再用 media_apply_ops（带 baseVersionId）提交修改；所有修改会进入审阅，不要直接覆盖。";
  if (kind === "bilingual") return `为媒体工程选区 ${label} 生成英文字幕轨：add_track(kind=subtitle, lang=en) 后用 set_subtitle_cues 写入与中文字幕时间对齐的译文。${rule}`;
  return `${text || "看看这段素材，给出剪辑建议并直接提交可审阅的修改"}（选区 ${label}）。${rule}`;
}

export function MediaCutWorkspace({ doc, readOnly, headVersionId }: { doc: DocItem; readOnly: boolean; headVersionId: string | null }) {
  const app = useAppState();
  const { project, edit, adopt, flush, saving } = useMediaProject(doc, readOnly);
  const edl = useMemo(() => computeEdl(project), [project]);
  const [caps, setCaps] = useState<MediaCapabilities | null>(null);
  const [effMs, setEffMsState] = useState(0);
  const [playing, setPlaying] = useState(false);
  // every user seek starts a new clock generation: while playing the monitor restarts the audio master clock there,
  // and a clock report of an older generation (raf already in flight) can no longer move the playhead back
  const [seekSeq, setSeekSeq] = useState(0);
  const seekSeqRef = useRef(0);
  const setEffMs = useCallback((next: number | ((t: number) => number)) => {
    seekSeqRef.current += 1;
    setSeekSeq(seekSeqRef.current);
    setEffMsState(next);
  }, []);
  const onClock = useCallback((ms: number, seq: number) => {
    if (seq === seekSeqRef.current) setEffMsState(ms);
  }, []);
  const [zoom, setZoom] = useState(ZOOM_DEFAULT);
  // zoom steps from (and stays within) the effective max for this project, so ⌘= stops where the canvas cap is
  const spanMs = useMemo(() => timelineSpanMs(project), [project]);
  const zoomBy = useCallback((f: number) => setZoom((z) => effectiveZoom(effectiveZoom(z, spanMs) * f, spanMs)), [spanMs]);
  const atMaxZoom = effectiveZoom(zoom, spanMs) >= maxZoomFor(spanMs);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [range, setRange] = useState<{ startMs: number; endMs: number } | null>(null);
  // which of the two the user picked LAST (decides the AI dub target when both are set)
  const [lastPick, setLastPick] = useState<"clip" | "range" | null>(null);
  const pickClip = useCallback((id: string | null) => {
    setSelectedClipId(id);
    if (id) setLastPick("clip");
  }, []);
  const pickRange = useCallback((r: { startMs: number; endMs: number } | null) => {
    setRange(r);
    if (r) setLastPick("range");
  }, []);
  const [peaks, setPeaks] = useState<Record<string, { peaksPerSecond: number; values: number[] } | undefined>>({});
  const [thumbs, setThumbs] = useState<Record<string, string | undefined>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<AiBusy>(null);
  const [importing, setImporting] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [format, setFormat] = useState<"mp4" | "mov">("mp4");
  const headRef = useRef(headVersionId);
  headRef.current = headVersionId;
  const requested = useRef(new Set<string>());

  useEffect(() => {
    let alive = true;
    void mediaApi.capabilities().then((r) => {
      if (alive) setCaps(r.ok ? r : { ffmpegAvailable: false });
    });
    return () => {
      alive = false;
    };
  }, []);

  const ffmpegReady = Boolean(caps?.ffmpegAvailable);

  // real waveforms (server peaks, cached per file)
  useEffect(() => {
    if (!ffmpegReady) return;
    for (const a of project.timeline.assets) {
      if (!a.hasAudio || requested.current.has(`p:${a.id}`)) continue;
      requested.current.add(`p:${a.id}`);
      void mediaApi.peaks(doc.id, a.id, 100).then((r) => {
        if (r.ok) setPeaks((m) => ({ ...m, [a.id]: { peaksPerSecond: r.peaksPerSecond, values: r.values } }));
      });
    }
  }, [doc.id, ffmpegReady, project.timeline.assets]);

  // WebCodecs posters for video clips (real browser only)
  useEffect(() => {
    if (typeof navigator === "undefined" || /HappyDOM|jsdom/i.test(navigator.userAgent)) return;
    for (const c of project.timeline.clips) {
      const a = project.timeline.assets.find((x) => x.id === c.assetId);
      const k = `t:${c.id}:${c.inMs}`;
      if (!a?.hasVideo || a.kind === "image" || requested.current.has(k)) continue;
      requested.current.add(k);
      void captureClipThumb(a.src, c.inMs).then((url) => {
        if (url) setThumbs((m) => ({ ...m, [c.id]: url }));
      });
    }
  }, [project.timeline.clips, project.timeline.assets]);

  const playheadMs = useMemo(() => unmapTimelineMs(edl, effMs), [edl, effMs]);
  const reviews = useMemo(
    () => (app.snapshot?.reviewDiffs ?? []).filter((r) => r.docId === doc.id && (r.status === "pending" || r.status === "partial")),
    [app.snapshot?.reviewDiffs, doc.id],
  );
  const ghosts = useMemo<GhostHunk[]>(
    () => reviews.flatMap((r) => (r.hunks ?? []).filter((h) => h.status === "pending").map((h) => ({ reviewId: r.id, hunkId: h.id, target: describeMediaHunk(h, project) }))),
    [reviews, project],
  );

  const transcriptAssetId = useMemo(() => {
    const sel = selectedClipId ? project.timeline.clips.find((c) => c.id === selectedClipId) : undefined;
    const byId = (id?: string) => project.timeline.assets.find((a) => a.id === id && a.hasAudio && a.kind !== "tts");
    if (sel && byId(sel.assetId)) return sel.assetId;
    const withTranscript = project.timeline.transcripts.find((t) => project.timeline.clips.some((c) => c.assetId === t.assetId));
    if (withTranscript) return withTranscript.assetId;
    return project.timeline.clips.map((c) => byId(c.assetId)).find(Boolean)?.id ?? null;
  }, [project, selectedClipId]);

  const activeWordId = useMemo(() => {
    if (!transcriptAssetId) return null;
    const seg = activeSegmentsAt(edl, effMs).find((s) => s.assetId === transcriptAssetId);
    const tr = project.timeline.transcripts.find((t) => t.assetId === transcriptAssetId);
    if (!seg || !tr) return null;
    return tr.words.find((w) => seg.srcMs >= w.startMs && seg.srcMs < w.endMs)?.id ?? null;
  }, [edl, effMs, project, transcriptAssetId]);

  const run = useCallback(
    (ops: MediaOp[]) => {
      const r = edit(ops);
      if (!r.ok) setNotice(r.reason);
      return r.ok;
    },
    [edit],
  );

  const seekUncut = useCallback(
    (uncutMs: number) => {
      // uncut → effective: time inside a removed range lands at its start
      let shift = 0;
      for (const r of edl.removed) {
        if (r.startMs >= uncutMs) break;
        shift += Math.min(uncutMs, r.endMs) - r.startMs;
      }
      setEffMs(Math.max(0, Math.min(edl.durationMs, uncutMs - shift)));
    },
    [edl],
  );

  const seekSource = useCallback(
    (assetId: string, srcMs: number) => {
      const c = project.timeline.clips.find((x) => x.assetId === assetId && srcMs >= x.inMs && srcMs < x.outMs);
      if (c) seekUncut(c.startMs + (srcMs - c.inMs));
    },
    [project, seekUncut],
  );

  /* ---------- clip edits ---------- */
  const splitAtPlayhead = () => {
    const under = project.timeline.clips.filter((c) => playheadMs > c.startMs && playheadMs < c.startMs + clipDurationMs(c));
    const target = under.find((c) => c.id === selectedClipId) ?? under[0];
    if (!target) return setNotice("播放头下没有可分割的片段");
    run([{ op: "split_clip", clipId: target.id, atMs: Math.round(playheadMs) }]);
  };
  const deleteSelected = (ripple: boolean) => {
    if (!selectedClipId) return;
    if (run([{ op: "delete_clip", clipId: selectedClipId, ripple }])) setSelectedClipId(null);
  };
  const appendAsset = (a: MediaAsset) => {
    const kind = a.hasVideo || a.kind === "image" ? "video" : "audio";
    const track = project.timeline.tracks.find((t) => t.kind === kind && !t.locked);
    if (!track) return setNotice("没有可用的未锁定轨道");
    const end = project.timeline.clips.filter((c) => c.trackId === track.id).reduce((m, c) => Math.max(m, c.startMs + clipDurationMs(c)), 0);
    run([{ op: "insert_clip", clip: { trackId: track.id, assetId: a.id, startMs: end } }]);
  };

  const onTimelineKey = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === " ") {
      e.preventDefault();
      setPlaying((p) => !p);
    } else if (!mod && (e.key === "s" || e.key === "S") && !readOnly) {
      e.preventDefault();
      splitAtPlayhead();
    } else if ((e.key === "Delete" || e.key === "Backspace") && !readOnly && selectedClipId) {
      e.preventDefault();
      deleteSelected(e.shiftKey);
    } else if (mod && (e.key === "=" || e.key === "+")) {
      e.preventDefault();
      zoomBy(1.5);
    } else if (mod && e.key === "-") {
      e.preventDefault();
      zoomBy(1 / 1.5);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const frame = 1000 / Math.max(1, project.fps);
      setEffMs((t) => Math.max(0, Math.min(edl.durationMs, t + (e.key === "ArrowLeft" ? -frame : frame) * (e.shiftKey ? 10 : 1))));
    }
  };

  /* ---------- server-backed actions ---------- */
  const onImport = async (files: FileList) => {
    // server routes only see the project once the pending save is confirmed (a failed save aborts them)
    const saved = await flush();
    if (!saved.ok) return setNotice(saved.error);
    setImporting(true);
    setNotice(null);
    try {
      for (const file of Array.from(files)) {
        const electronPath = typeof window !== "undefined" ? window.threePace?.getPathForFile?.(file) : undefined;
        const mimeType = file.type || "application/octet-stream";
        let att = electronPath ? await desktopApi.uploadAttachment({ name: file.name, mimeType, sizeBytes: file.size, sourcePath: electronPath, docId: doc.id }) : null;
        if (!att) {
          if (file.size > MAX_BASE64_UPLOAD) {
            setNotice(`「${file.name}」过大，请在桌面版中导入`);
            continue;
          }
          att = await desktopApi.uploadAttachment({ name: file.name, mimeType, sizeBytes: file.size, dataBase64: await readAsBase64(file), docId: doc.id });
        }
        if (!att?.url) {
          setNotice(`「${file.name}」上传失败`);
          continue;
        }
        const hint = await probeLocal(file);
        const r = await mediaApi.addAsset(doc.id, { src: att.url, name: file.name, ...hint });
        if (r.ok) adopt(r.project);
        else setNotice(r.needsApproval ? `需要授权：${r.error}` : r.error);
      }
    } finally {
      setImporting(false);
    }
  };

  const onTranscribe = async (assetId: string) => {
    // server routes only see the project once the pending save is confirmed (a failed save aborts them)
    const saved = await flush();
    if (!saved.ok) return setNotice(saved.error);
    setTranscribing(true);
    const r = await mediaApi.transcribe(doc.id, assetId);
    setTranscribing(false);
    if (r.ok) {
      adopt(r.project);
      setNotice(`转写完成：${r.wordCount} 词（${r.engine}${r.precision === "segment" ? "，段落精度" : ""}）`);
    } else setNotice(r.error);
  };

  const aiOps = async (kind: "silence" | "subtitles", body: Omit<Parameters<typeof mediaApi.aiOps>[1], "baseVersionId">) => {
    // server routes only see the project once the pending save is confirmed (a failed save aborts them)
    const saved = await flush();
    if (!saved.ok) return setNotice(saved.error);
    setBusy(kind);
    setNotice(null);
    try {
      let r = await mediaApi.aiOps(doc.id, { ...body, baseVersionId: headRef.current });
      // our own debounced save may have just moved the head: retry once on the head the server reports
      if (!r.ok && r.code === "DIFF_STALE" && r.headVersionId !== undefined) r = await mediaApi.aiOps(doc.id, { ...body, baseVersionId: r.headVersionId ?? null });
      if (r.ok) {
        adopt(r.project);
        setNotice(`AI 提交了 ${r.reviewDiff.hunks?.length ?? 0} 处修改，已在时间轴上标出，逐处接受或拒绝`);
      } else setNotice(r.error);
    } finally {
      setBusy(null);
    }
  };

  const decideHunk = async (reviewId: string, hunkId: string, decision: "accept" | "reject") => {
    // server routes only see the project once the pending save is confirmed (a failed save aborts them)
    const saved = await flush();
    if (!saved.ok) return setNotice(saved.error);
    const r = await docVaultApi.decideHunk(reviewId, hunkId, decision);
    if (!r.ok) setNotice(r.error);
  };

  const askAi = async (kind: "ask" | "bilingual", text = "") => {
    const span = range ?? { startMs: 0, endMs: Math.max(1, ...project.timeline.clips.map((c) => c.startMs + clipDurationMs(c)), ...project.timeline.cues.map((c) => c.endMs)) };
    const cap = buildMediaCapsule({ doc, headVersionId: headRef.current, project, selection: { kind: "range", ...span, ...(selectedClipId ? { trackId: project.timeline.clips.find((c) => c.id === selectedClipId)?.trackId } : {}) } });
    app.setDocsSelectionLabel(cap.label);
    app.setCapsuleDetached(false);
    app.setDocsAiPanelOpen(true);
    const threadId = app.docsAiThreadId || "";
    if (!threadId) return setNotice("请先在 AI 面板选择群聊或 Bot，再发送选区");
    // server routes only see the project once the pending save is confirmed (a failed save aborts them)
    const saved = await flush();
    if (!saved.ok) return setNotice(saved.error);
    setBusy("ask");
    try {
      await app.sendMessage(threadId, aiPrompt(kind, text, cap.label), { contextCapsule: toLegacyCapsule(cap) });
      setNotice(`已把选区 ${cap.label} 交给 AI，修改会以审阅形式回到时间轴`);
    } finally {
      setBusy(null);
    }
  };

  // the dub is aligned to the selected scene / range (else clip span / playhead) and proposed, never written
  const dub = useMemo(() => dubTarget(project, { selectedClipId, range, playheadMs, latest: lastPick }), [project, selectedClipId, range, playheadMs, lastPick]);
  const onTts = async (text: string) => {
    // server routes only see the project once the pending save is confirmed (a failed save aborts them)
    const saved = await flush();
    if (!saved.ok) return setNotice(saved.error);
    setBusy("tts");
    const { label, ...target } = dub;
    const r = await mediaApi.tts(doc.id, { text, ...target });
    setBusy(null);
    if (r.ok) {
      adopt(r.project);
      setNotice(`配音提案已生成（${label}），在时间轴上接受后才进入正式时间轴`);
    } else setNotice(r.needsApproval ? `需要授权：${r.error}` : r.error);
  };

  const onExport = async () => {
    // server routes only see the project once the pending save is confirmed (a failed save aborts them)
    const saved = await flush();
    if (!saved.ok) return setNotice(saved.error);
    setExporting(true);
    setNotice(null);
    const subtitleTrack = project.timeline.tracks.find((t) => t.kind === "subtitle" && project.timeline.cues.some((c) => c.trackId === t.id));
    const r = await mediaApi.render(doc.id, { format, ...(subtitleTrack ? { subtitlesTrackId: subtitleTrack.id } : {}) });
    setExporting(false);
    if (r.ok) {
      setNotice(`已导出 ${r.filename}（${formatShort(r.durationMs)}，${r.mode === "lossless" ? "，无损直拷" : "，重新编码"}，字幕${r.subtitles === "burned" ? "已烧录" : r.subtitles === "soft" ? "为软字幕轨" : "无"}）`);
      window.open?.(r.url, "_blank");
    } else setNotice(r.error);
  };

  const selectedClip = selectedClipId ? project.timeline.clips.find((c) => c.id === selectedClipId) : undefined;
  const hasTranscript = project.timeline.transcripts.length > 0;
  const selectionLabel = range ? `${formatShort(range.startMs)}–${formatShort(range.endMs)}` : "整条时间轴";
  const ffmpegHint = caps === null ? "正在检测 FFmpeg…" : ffmpegReady ? null : "未检测到 FFmpeg（brew install ffmpeg），导出、波形与去气口暂不可用";

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--m-bg)] text-[var(--m-ink-1)]" style={MEDIA_CINEMA_VARS} data-testid="media-cut-workspace">
      <EditorShellToolbar className="flex h-11 shrink-0 items-center gap-2 border-b-[0.5px] border-[var(--m-line)] px-3">
        <div className="flex items-center gap-1">
          <button type="button" className="tp-press grid h-7 w-7 place-items-center rounded-[8px] hover:bg-[var(--m-raise)]" title="回到开头" onClick={() => setEffMs(0)}>
            <SkipBack size={14} />
          </button>
          <button type="button" className="tp-press grid h-7 w-7 place-items-center rounded-[8px] hover:bg-[var(--m-raise)]" title={playing ? "暂停（空格）" : "播放（空格）"} onClick={() => setPlaying((p) => !p)}>
            {playing ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <span className="tp-tabular ml-1 font-mono text-[11.5px] text-[var(--m-ink-2)]" data-testid="media-timecode">
            {formatTimecode(effMs, project.fps)} / {formatTimecode(edl.durationMs, project.fps)}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" className="tp-press grid h-7 w-7 place-items-center rounded-[8px] hover:bg-[var(--m-raise)] disabled:opacity-40" title="在播放头分割（S）" disabled={readOnly} onClick={splitAtPlayhead}>
            <Scissors size={14} />
          </button>
          <button type="button" className="tp-press grid h-7 w-7 place-items-center rounded-[8px] hover:bg-[var(--m-raise)] disabled:opacity-40" title="删除片段（⇧ 波纹删除）" disabled={readOnly || !selectedClipId} onClick={() => deleteSelected(false)}>
            <Trash2 size={14} />
          </button>
          <span className="mx-1 h-4 w-px bg-[var(--m-line-strong)]" />
          <button type="button" className="tp-press grid h-7 w-7 place-items-center rounded-[8px] hover:bg-[var(--m-raise)]" title="缩小（⌘−）" onClick={() => zoomBy(1 / 1.5)}>
            <Minus size={14} />
          </button>
          <button type="button" className="tp-press grid h-7 w-7 place-items-center rounded-[8px] hover:bg-[var(--m-raise)] disabled:opacity-40" title={atMaxZoom ? "已到最大缩放" : "放大（⌘=）"} data-testid="media-zoom-in" disabled={atMaxZoom} onClick={() => zoomBy(1.5)}>
            <Plus size={14} />
          </button>
          <span className="mx-1 h-4 w-px bg-[var(--m-line-strong)]" />
          <div className="flex rounded-full border-[0.5px] border-[var(--m-line-strong)] p-0.5" role="radiogroup" aria-label="导出格式">
            {(["mp4", "mov"] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={format === f} className={cn("h-6 rounded-full px-2 font-mono text-[10.5px] uppercase", format === f ? "bg-[var(--m-ink-1)] text-[var(--m-bg)]" : "text-[var(--m-ink-2)]")} onClick={() => setFormat(f)}>
                {f}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-testid="media-export"
            className="tp-press inline-flex h-7 items-center gap-1.5 rounded-full bg-[var(--m-ink-1)] px-3 text-[12px] font-medium text-[var(--m-bg)] disabled:opacity-35"
            disabled={!ffmpegReady || exporting || edl.durationMs === 0}
            title={ffmpegHint ?? "按时间轴导出（无损裁剪、多轨混音、字幕）"}
            onClick={() => void onExport()}
          >
            {exporting ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} 导出
          </button>
        </div>
      </EditorShellToolbar>
      {ffmpegHint ? <div className="shrink-0 border-b-[0.5px] border-[var(--m-line)] px-3 py-1 text-[11px] text-[var(--m-ink-3)]">{ffmpegHint}</div> : null}

      <div className="flex min-h-0 flex-[3] overflow-hidden">
        <MediaLibrary assets={project.timeline.assets} readOnly={readOnly} importing={importing} onImport={(f) => void onImport(f)} onAppend={appendAsset} />
        <MediaMonitor project={project} effMs={effMs} playing={playing} seekSeq={seekSeq} onClock={onClock} onEnded={() => setPlaying(false)} />
        <aside className="flex w-[320px] shrink-0 flex-col border-l-[0.5px] border-[var(--m-line)] bg-[var(--m-panel)]" aria-label="属性与 AI">
          {selectedClip ? (
            <section className="shrink-0 border-b-[0.5px] border-[var(--m-line)] px-3 py-2 text-[11.5px]" data-testid="media-inspector">
              <div className="mb-1 truncate text-[12px] font-medium">{project.timeline.assets.find((a) => a.id === selectedClip.assetId)?.name ?? selectedClip.assetId}</div>
              <dl className="tp-tabular grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-[var(--m-ink-2)]">
                <dt className="text-[var(--m-ink-3)]">位置</dt>
                <dd>{formatShort(selectedClip.startMs)}</dd>
                <dt className="text-[var(--m-ink-3)]">入 / 出</dt>
                <dd>
                  {formatShort(selectedClip.inMs)} / {formatShort(selectedClip.outMs)}
                </dd>
              </dl>
              <label className="mt-1.5 flex items-center gap-2 text-[11px] text-[var(--m-ink-3)]">
                增益
                <input type="range" min={-30} max={12} step={1} disabled={readOnly} value={selectedClip.gainDb} onChange={(e) => run([{ op: "set_clip_props", clipId: selectedClip.id, gainDb: Number(e.target.value) }])} className="flex-1 accent-[var(--m-ink-1)]" />
                <span className="tp-tabular w-10 text-right font-mono text-[var(--m-ink-2)]">{selectedClip.gainDb} dB</span>
              </label>
            </section>
          ) : null}
          <div className="flex h-8 shrink-0 items-center px-3 text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--m-ink-3)]">逐字稿</div>
          <MediaTranscriptPane
            project={project}
            assetId={transcriptAssetId}
            activeWordId={activeWordId}
            readOnly={readOnly}
            busy={transcribing}
            canTranscribe={ffmpegReady}
            onEdit={(ops) => run(ops)}
            onSeekSource={seekSource}
            onTranscribe={(id) => void onTranscribe(id)}
          />
          <MediaAiPanel
            readOnly={readOnly}
            busy={busy}
            ffmpegReady={ffmpegReady}
            hasTranscript={hasTranscript}
            selectionLabel={selectionLabel}
            pendingHunks={ghosts.length}
            notice={notice ?? (saving ? "保存中…" : null)}
            onRoughCut={() => void aiOps("silence", { summary: "一键去气口", macros: [{ macro: "auto_cut_silences" }] })}
            onSubtitles={() => {
              const sub = project.timeline.tracks.find((t) => t.kind === "subtitle" && !t.locked);
              if (transcriptAssetId) void aiOps("subtitles", { summary: "逐字稿生成字幕", macros: [{ macro: "subtitles_from_transcript", assetId: transcriptAssetId, ...(sub ? { trackId: sub.id } : {}) }] });
            }}
            onBilingual={() => void askAi("bilingual")}
            onAsk={(t) => void askAi("ask", t)}
            ttsTargetLabel={dub.label}
            onTts={(t) => void onTts(t)}
          />
        </aside>
      </div>

      <div className="flex min-h-[200px] flex-[2] flex-col outline-none" tabIndex={0} onKeyDown={onTimelineKey} aria-label="多轨时间轴（空格播放，S 分割，删除键删除片段）">
        <MediaTimeline
          project={project}
          zoom={zoom}
          playheadMs={playheadMs}
          selectedClipId={selectedClipId}
          selection={range}
          ghosts={ghosts}
          peaks={peaks}
          thumbs={thumbs}
          readOnly={readOnly}
          onSeek={(ms) => {
            setPlaying(false);
            seekUncut(ms);
          }}
          onSelectClip={pickClip}
          onSelectRange={pickRange}
          onMoveClip={(clipId, startMs, trackId) => run([{ op: "move_clip", clipId, startMs, trackId }])}
          onTrimClip={(clipId, next) => run([{ op: "trim_clip", clipId, ...next }])}
          onTrackFlag={(trackId, patch) => run([{ op: "set_track", trackId, ...patch }])}
          onDecideHunk={(r, h, d) => void decideHunk(r, h, d)}
        />
      </div>
    </div>
  );
}

export type { MediaProjectV2 };
