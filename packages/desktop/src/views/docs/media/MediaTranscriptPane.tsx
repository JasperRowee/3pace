/**
 * Transcript editing (Descript style): select words and press Delete / Backspace → non-destructive cuts on the
 * source asset (undoable, restorable). Click seeks; shift-click extends; ⌘-click toggles.
 */
import { type MediaOp, type MediaProjectV2 } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Loader2, RotateCcw, Scissors } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import { deleteWordsOps, restoreWordsOps, wordCutState } from "./transcriptOps.ts";

export function MediaTranscriptPane({
  project,
  assetId,
  activeWordId,
  readOnly,
  busy,
  canTranscribe,
  onEdit,
  onSeekSource,
  onTranscribe,
}: {
  project: MediaProjectV2;
  assetId: string | null;
  activeWordId: string | null;
  readOnly: boolean;
  busy: boolean;
  canTranscribe: boolean;
  onEdit: (ops: MediaOp[]) => void;
  onSeekSource: (assetId: string, srcMs: number) => void;
  onTranscribe: (assetId: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const transcript = assetId ? project.timeline.transcripts.find((t) => t.assetId === assetId) : undefined;
  const asset = assetId ? project.timeline.assets.find((a) => a.id === assetId) : undefined;
  const cutState = useMemo(() => (assetId ? wordCutState(project, assetId) : new Map<string, string>()), [project, assetId]);
  const selSet = useMemo(() => new Set(selected), [selected]);
  const selectedCut = selected.some((id) => cutState.has(id));

  if (!asset) return <div className="px-3 py-4 text-[12px] text-[var(--m-ink-3)]">选中时间轴上的音视频片段后在这里编辑逐字稿</div>;
  if (!transcript) {
    return (
      <div className="flex flex-col items-start gap-2 px-3 py-4 text-[12px] text-[var(--m-ink-3)]">
        <span>「{asset.name}」还没有逐字稿。</span>
        <button
          type="button"
          className="tp-press inline-flex h-7 items-center gap-1.5 rounded-full border-[0.5px] border-[var(--m-line-strong)] px-3 text-[12px] text-[var(--m-ink-1)] disabled:opacity-40"
          disabled={readOnly || busy || !canTranscribe || !asset.hasAudio}
          onClick={() => onTranscribe(asset.id)}
        >
          {busy ? <Loader2 size={12} className="animate-spin" /> : null}
          {busy ? "转写中…" : "Whisper 转写"}
        </button>
        {!asset.hasAudio ? <span>该素材没有音轨。</span> : !canTranscribe ? <span>需要本机 FFmpeg 抽取音轨。</span> : null}
      </div>
    );
  }

  const words = transcript.words;
  const indexOf = new Map(words.map((w, i) => [w.id, i]));
  const pick = (id: string, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    if (e.shiftKey && anchor && indexOf.has(anchor)) {
      const i = indexOf.get(anchor)!;
      const j = indexOf.get(id)!;
      setSelected(words.slice(Math.min(i, j), Math.max(i, j) + 1).map((w) => w.id));
      return;
    }
    if (e.metaKey || e.ctrlKey) setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
    else setSelected([id]);
    setAnchor(id);
  };
  const cutSelection = () => {
    if (readOnly || !selected.length) return;
    const ops = deleteWordsOps(project, transcript.assetId, selected);
    if (ops.length) onEdit(ops);
    setSelected([]);
  };
  const restoreSelection = () => {
    if (readOnly) return;
    const ops = restoreWordsOps(project, transcript.assetId, selected);
    if (ops.length) onEdit(ops);
    setSelected([]);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      cutSelection();
    } else if (e.key === "Escape") setSelected([]);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-[11px] text-[var(--m-ink-3)]">
        <span className="truncate">
          {transcript.engine} · {transcript.precision === "word" ? "逐词时间戳" : "段落插值"} · {words.length} 词
        </span>
        <span className="ml-auto flex gap-1">
          {selected.length && !readOnly ? (
            selectedCut ? (
              <button type="button" data-testid="restore-words" className="tp-press inline-flex h-6 items-center gap-1 rounded-full border-[0.5px] border-[var(--m-line-strong)] px-2 text-[var(--m-ink-1)]" onClick={restoreSelection}>
                <RotateCcw size={11} /> 恢复
              </button>
            ) : (
              <button type="button" data-testid="cut-words" className="tp-press inline-flex h-6 items-center gap-1 rounded-full bg-[var(--m-ink-1)] px-2 text-[var(--m-bg)]" onClick={cutSelection}>
                <Scissors size={11} /> 剪掉 {selected.length} 词
              </button>
            )
          ) : null}
        </span>
      </div>
      <div
        data-testid="media-transcript"
        tabIndex={0}
        role="textbox"
        aria-readonly={readOnly}
        aria-label="逐字稿（选中文字后按删除键剪掉对应画面）"
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 text-[13.5px] leading-[1.9] text-[var(--m-ink-1)] outline-none"
      >
        {words.map((w) => {
          const cut = cutState.has(w.id);
          return (
            <span
              key={w.id}
              data-word-id={w.id}
              data-cut={cut ? "true" : undefined}
              onClick={(e) => {
                pick(w.id, e);
                onSeekSource(transcript.assetId, w.startMs);
              }}
              className={cn(
                "cursor-text rounded-[3px] px-[1px]",
                cut && "text-[var(--m-ink-3)] line-through decoration-[var(--m-ink-3)]",
                selSet.has(w.id) && "bg-[var(--m-ink-1)] text-[var(--m-bg)]",
                activeWordId === w.id && !selSet.has(w.id) && "underline decoration-[var(--m-ink-1)] underline-offset-4",
              )}
            >
              {w.text}
              {/[A-Za-z0-9]$/.test(w.text) ? " " : ""}
            </span>
          );
        })}
      </div>
    </div>
  );
}
