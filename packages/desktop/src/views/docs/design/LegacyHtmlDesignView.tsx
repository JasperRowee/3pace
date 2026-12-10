/**
 * Legacy HTML design (pre-vector). Never rewritten: shown read-only in a script-less, opaque-origin sandbox with a
 * source view; "新建矢量副本" creates a NEW vector design doc that links back to this one.
 */
import type { DocItem } from "@3pace/shared";
import { Code2, CopyPlus, Monitor } from "lucide-react";
import { useState } from "react";
import { EditorShellToolbar } from "../shell/editorShellBridge.tsx";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { desktopApi } from "../../../lib/api.ts";
import { newVectorCopyContent } from "./newDesignScene.ts";

export function LegacyHtmlDesignView({ doc, html, readOnly }: { doc: DocItem; html: string; readOnly: boolean }) {
  const app = useAppState();
  const [view, setView] = useState<"preview" | "source">("preview");
  const [busy, setBusy] = useState(false);
  const createCopy = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const created = await desktopApi.createDoc({
        title: `${doc.title}（矢量）`.slice(0, 200),
        kind: "design",
        projectId: doc.projectId ?? null,
        visibility: "private",
        content: newVectorCopyContent(doc.id),
      });
      await app.refreshSnapshot();
      if (created?.id) app.openDocInWorkspace(created.id);
    } finally {
      setBusy(false);
    }
  };
  const tab = (id: "preview" | "source", label: string, icon: React.ReactNode) => (
    <button
      type="button"
      role="tab"
      aria-selected={view === id}
      onClick={() => setView(id)}
      className="tp-press flex h-7 items-center gap-1.5 rounded-[7px] border-0 px-2 text-[12px]"
      style={{ background: view === id ? "var(--bg-raised)" : "transparent", color: "var(--ink-primary)" }}
    >
      {icon}
      {label}
    </button>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col" style={{ background: "var(--bg-canvas)" }}>
      <EditorShellToolbar>
        <div role="tablist" aria-label="旧版设计稿视图" className="flex items-center gap-1">
          {tab("preview", "预览", <Monitor size={13} />)}
          {tab("source", "源码", <Code2 size={13} />)}
        </div>
        <span className="mx-2 h-4 w-px shrink-0" style={{ background: "var(--edge-hairline)" }} />
        <span className="shrink-0 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
          旧版 HTML 设计稿 · 只读
        </span>
        {!readOnly ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void createCopy()}
            className="tp-press ml-2 flex h-7 shrink-0 items-center gap-1.5 rounded-[999px] px-3 text-[12px] font-medium"
            style={{ background: "var(--accent)", color: "var(--accent-ink)", border: 0 }}
          >
            <CopyPlus size={13} />
            新建矢量副本
          </button>
        ) : null}
      </EditorShellToolbar>
      {view === "preview" ? (
        <div className="flex min-h-0 flex-1 justify-center overflow-auto p-6" style={{ background: "var(--bg-subtle)" }}>
          <iframe
            title={`${doc.title}（只读预览）`}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={html}
            className="h-full min-h-[600px] w-full max-w-[1440px] border-0"
            style={{ background: "#ffffff", boxShadow: "var(--shadow-float)" }}
          />
        </div>
      ) : (
        <pre className="m-0 min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all p-4 text-[12px]" style={{ fontFamily: "var(--font-mono)", color: "var(--ink-secondary)" }}>
          {html}
        </pre>
      )}
    </div>
  );
}
