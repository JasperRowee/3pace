/**
 * AI director panel: one-click rough cut (pause removal), subtitles from the transcript, bilingual subtitle and
 * free-form requests through the selection capsule, TTS voice-over aligned to the selected scene / range. Every AI
 * edit lands as a pending review (ghost hunks on the timeline), never silently.
 */
import { cn } from "@3pace/ui";
import { Languages, Loader2, MessageSquareText, Mic, Scissors, Sparkles, Subtitles } from "lucide-react";
import { useState } from "react";

export type AiBusy = null | "silence" | "subtitles" | "tts" | "ask";

export function MediaAiPanel({
  readOnly,
  busy,
  ffmpegReady,
  hasTranscript,
  selectionLabel,
  pendingHunks,
  notice,
  ttsTargetLabel,
  onRoughCut,
  onSubtitles,
  onBilingual,
  onAsk,
  onTts,
}: {
  readOnly: boolean;
  busy: AiBusy;
  ffmpegReady: boolean;
  hasTranscript: boolean;
  selectionLabel: string;
  pendingHunks: number;
  notice: string | null;
  /** where the dub will be aligned (scene / range / clip / playhead) */
  ttsTargetLabel?: string;
  onRoughCut: () => void;
  onSubtitles: () => void;
  onBilingual: () => void;
  onAsk: (prompt: string) => void;
  onTts: (text: string) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [tts, setTts] = useState("");
  const row = "tp-press flex h-8 w-full items-center gap-2 rounded-[10px] px-2.5 text-left text-[12px] text-[var(--m-ink-1)] hover:bg-[var(--m-raise)] disabled:opacity-40 disabled:hover:bg-transparent";
  return (
    <section className="flex shrink-0 flex-col gap-1 border-t-[0.5px] border-[var(--m-line)] px-2 py-2" aria-label="AI 导演">
      <div className="flex h-6 items-center justify-between px-1">
        <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--m-ink-3)]">AI 导演</span>
        {pendingHunks > 0 ? <span className="tp-tabular rounded-full border border-dashed border-[var(--m-warn)] px-1.5 text-[10px] text-[var(--m-warn)]">待审 {pendingHunks}</span> : null}
      </div>
      <button type="button" className={row} disabled={readOnly || busy !== null || !ffmpegReady} onClick={onRoughCut} title={ffmpegReady ? "分析波形，剪掉停顿" : "需要本机 FFmpeg"}>
        {busy === "silence" ? <Loader2 size={13} className="animate-spin" /> : <Scissors size={13} />} 一键去气口（粗剪）
      </button>
      <button type="button" className={row} disabled={readOnly || busy !== null || !hasTranscript} onClick={onSubtitles} title={hasTranscript ? "按逐字稿断句生成字幕轨" : "先转写逐字稿"}>
        {busy === "subtitles" ? <Loader2 size={13} className="animate-spin" /> : <Subtitles size={13} />} 逐字稿生成字幕
      </button>
      <button type="button" className={row} disabled={readOnly || busy !== null} onClick={onBilingual}>
        <Languages size={13} /> 双语字幕轨（AI 翻译）
      </button>
      <form
        className="mt-1 flex items-center gap-1.5 rounded-[12px] border-[0.5px] border-[var(--m-line-strong)] px-2"
        onSubmit={(e) => {
          e.preventDefault();
          onAsk(prompt.trim());
          setPrompt("");
        }}
      >
        <MessageSquareText size={13} className="shrink-0 text-[var(--m-ink-3)]" />
        <input value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={`对 ${selectionLabel} 说点什么…`} className="h-8 min-w-0 flex-1 bg-transparent text-[12px] text-[var(--m-ink-1)] outline-none placeholder:text-[var(--m-ink-3)]" />
        <button type="submit" data-testid="ai-ask-selection" className="tp-press inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-[var(--m-ink-1)] px-2 text-[11px] text-[var(--m-bg)] disabled:opacity-40" disabled={busy !== null} title="把选区作为上下文胶囊交给 AI">
          <Sparkles size={11} /> 选区
        </button>
      </form>
      <form
        className="flex items-center gap-1.5 rounded-[12px] border-[0.5px] border-[var(--m-line-strong)] px-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (tts.trim()) onTts(tts.trim());
          setTts("");
        }}
      >
        <Mic size={13} className="shrink-0 text-[var(--m-ink-3)]" />
        <input
          value={tts}
          onChange={(e) => setTts(e.target.value)}
          disabled={readOnly}
          title={`配音文本（对齐${ttsTargetLabel ?? "播放头"}，生成待审提案）`}
          placeholder={`配音文本 · ${ttsTargetLabel ?? "播放头"}`}
          className="h-8 min-w-0 flex-1 bg-transparent text-[12px] text-[var(--m-ink-1)] outline-none placeholder:text-[var(--m-ink-3)]"
        />
        <button type="submit" className={cn("tp-press h-6 shrink-0 rounded-full border-[0.5px] border-[var(--m-line-strong)] px-2 text-[11px] text-[var(--m-ink-1)] disabled:opacity-40")} disabled={readOnly || busy !== null || !tts.trim()}>
          {busy === "tts" ? <Loader2 size={11} className="animate-spin" /> : "TTS"}
        </button>
      </form>
      {notice ? <p className="px-1 pt-0.5 text-[11px] leading-snug text-[var(--m-ink-2)]" role="status">{notice}</p> : null}
    </section>
  );
}
