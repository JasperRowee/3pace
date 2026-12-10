/**
 * Media doc entry: Asset-Library-First Media Studio on one timeline project kernel — three modes:
 * 素材库 (serene gallery + inline ImageEditor + AI creation), 剪辑 (pro multitrack edit), and 导演
 * (structured storyboard + code-driven animation preview). Director output lands on the same project kernel.
 */
import { parseMediaContent, type DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Clapperboard, LayoutGrid, Scissors } from "lucide-react";
import { useMemo, useState } from "react";
import { MediaDirectorStudio } from "../MediaDirectorStudio.tsx";
import { EditorShellToolbar } from "../shell/editorShellBridge.tsx";
import { MediaAssetHub } from "./MediaAssetHub.tsx";
import { MediaCutWorkspace } from "./MediaCutWorkspace.tsx";
import { DirectorDeck } from "./director/DirectorDeck.tsx";

export type MediaMode = "assets" | "cut" | "director";

export function initialMediaMode(_doc?: Pick<DocItem, "content" | "title">): MediaMode {
  return "assets";
}

export function MediaEditorRoot({
  doc,
  readOnly = false,
  headVersionId = null,
  initialMode,
}: {
  doc: DocItem;
  readOnly?: boolean;
  headVersionId?: string | null;
  initialMode?: MediaMode;
}) {
  const [mode, setMode] = useState<MediaMode>(() => initialMode ?? initialMediaMode(doc));
  const project = useMemo(() => parseMediaContent(doc.content, doc.title).project, [doc.content, doc.title]);
  const tab = (m: MediaMode, label: string, Icon: typeof Scissors) => (
    <button
      type="button"
      data-testid={`mode-${m}`}
      role="tab"
      aria-selected={mode === m}
      className={cn("tp-press inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px]", mode === m ? "bg-[var(--accent,#0d0d0d)] text-[var(--accent-ink,#fff)]" : "text-[var(--ink-secondary)] hover:bg-[var(--bg-raised)]")}
      onClick={() => setMode(m)}
    >
      <Icon size={12} /> {label}
    </button>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-media-mode={mode}>
      <EditorShellToolbar className="flex h-9 shrink-0 items-center px-3">
        <div role="tablist" aria-label="媒体模式" className="flex items-center gap-0.5 rounded-full border-[0.5px] border-[var(--edge-hairline)] p-0.5">
          {tab("assets", "素材库", LayoutGrid)}
          {tab("cut", "剪辑", Scissors)}
          {tab("director", "导演", Clapperboard)}
        </div>
      </EditorShellToolbar>
      {mode === "assets" ? (
        <MediaAssetHub doc={doc} readOnly={readOnly} onSwitchMode={setMode} />
      ) : mode === "cut" ? (
        <MediaCutWorkspace doc={doc} readOnly={readOnly} headVersionId={headVersionId} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <MediaDirectorStudio doc={doc} readOnly={readOnly} />
          </div>
          <DirectorDeck doc={doc} project={project} headVersionId={headVersionId} readOnly={readOnly} />
        </div>
      )}
    </div>
  );
}
