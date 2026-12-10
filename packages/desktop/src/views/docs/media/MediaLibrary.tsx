/** Asset library: import local media (attachment upload → server probe → asset + clip) and append to the timeline. */
import type { MediaAsset } from "@3pace/shared";
import { AudioLines, Film, Image as ImageIcon, Loader2, Mic, Plus, Upload } from "lucide-react";
import { useRef } from "react";
import { formatShort } from "./timelineGeometry.ts";

const KIND_ICON = { video: Film, audio: AudioLines, image: ImageIcon, tts: Mic, render: Film } as const;

export function MediaLibrary({
  assets,
  readOnly,
  importing,
  onImport,
  onAppend,
}: {
  assets: MediaAsset[];
  readOnly: boolean;
  importing: boolean;
  onImport: (files: FileList) => void;
  onAppend: (asset: MediaAsset) => void;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <aside data-testid="media-library" className="flex w-[232px] shrink-0 flex-col border-r-[0.5px] border-[var(--m-line)] bg-[var(--m-panel)]">
      <div className="flex h-9 shrink-0 items-center justify-between px-3">
        <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--m-ink-3)]">素材</span>
        <button
          type="button"
          className="tp-press inline-flex h-7 items-center gap-1 rounded-full border-[0.5px] border-[var(--m-line-strong)] px-2.5 text-[11.5px] text-[var(--m-ink-1)] disabled:opacity-40"
          disabled={readOnly || importing}
          onClick={() => input.current?.click()}
        >
          {importing ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />} 导入
        </button>
        <input
          ref={input}
          type="file"
          multiple
          accept="video/*,audio/*,image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) onImport(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {assets.length === 0 ? <li className="px-2 py-6 text-center text-[11.5px] text-[var(--m-ink-3)]">导入视频、音频或图片开始剪辑</li> : null}
        {assets.map((a) => {
          const Icon = KIND_ICON[a.kind] ?? Film;
          return (
            <li key={a.id} className="group flex h-10 items-center gap-2 rounded-[10px] px-2 hover:bg-[var(--m-raise)]">
              <Icon size={14} className="shrink-0 text-[var(--m-ink-3)]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] text-[var(--m-ink-1)]" title={a.name}>
                  {a.name}
                </span>
                <span className="tp-tabular block font-mono text-[10px] text-[var(--m-ink-3)]">{formatShort(a.durationMs)}</span>
              </span>
              {!readOnly ? (
                <button type="button" className="tp-press grid h-6 w-6 place-items-center rounded-[7px] text-[var(--m-ink-2)] opacity-0 hover:bg-[var(--m-line)] group-hover:opacity-100 focus:opacity-100" title="追加到时间轴" onClick={() => onAppend(a)}>
                  <Plus size={13} />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
