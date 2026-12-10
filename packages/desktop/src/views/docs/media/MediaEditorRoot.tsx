/**
 * Media doc entry: one timeline project kernel, two modes — 剪辑 (pro multitrack edit) and 导演 (structured
 * storyboard + code-driven animation preview). Director output (renders, scenes) lands on the same timeline.
 */
import { parseMediaContent, type DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Clapperboard, Scissors } from "lucide-react";
import { useMemo, useState } from "react";
import { MediaDirectorStudio } from "../MediaDirectorStudio.tsx";
import { EditorShellToolbar } from "../shell/editorShellBridge.tsx";
import { MediaCutWorkspace } from "./MediaCutWorkspace.tsx";
import { DirectorDeck } from "./director/DirectorDeck.tsx";

export type MediaMode = "cut" | "director";

export function initialMediaMode(doc: Pick<DocItem, "content" | "title">): MediaMode {
  const { project } = parseMediaContent(doc.content, doc.title);
  const hasTimeline = project.timeline.clips.some((c) => project.timeline.assets.find((a) => a.id === c.assetId)?.kind !== "render");
  return hasTimeline || project.scenes.length === 0 ? "cut" : "director";
}

export function MediaEditorRoot({ doc, readOnly = false, headVersionId = null }: { doc: DocItem; readOnly?: boolean; headVersionId?: string | null }) {
  const [mode, setMode] = useState<MediaMode>(() => initialMediaMode(doc));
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
          {tab("cut", "剪辑", Scissors)}
          {tab("director", "导演", Clapperboard)}
        </div>
      </EditorShellToolbar>
      {mode === "cut" ? (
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
