/**
 * Structured doc editor for the mobile app (packages/mobile/src/screens/DocAndCodeViewer.tsx, doc edit branch),
 * shared through @3pace/ui/doc (mobile never imports desktop sources).
 *
 * Same engine as desktop (useDocEngine: TipTap/ProseMirror schema, lossless per-block markdown, IME composition and
 * undo grouping by ProseMirror's view + history). Mobile keeps its explicit 保存 button: the engine runs in manual-save
 * mode with the latest SERVER text as its input (`serverContent`, SSE updates are three-way merged into the editor)
 * and the parent's unsaved draft only as the initial editor text. 保存 calls `handleRef.save()`, which goes through
 * the same conflict gate as desktop autosave (refused while a remote conflict is pending) — a stale serialisation
 * can never overwrite a remote update. No slash menu / bubble bar on phones: a compact, touch-sized (≥ 44px) toolbar.
 */
import { EditorContent } from "@tiptap/react";
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import type { DocItem } from "@3pace/shared";
import { Bold, Heading2, List, ListChecks, Redo2, Undo2 } from "lucide-react";
import { DocConflictBanner } from "./DocConflictBanner";
import { useDocEngine } from "./useDocEngine";
import "./doc-editor.css";

export interface MobileDocEditorHandle {
  /** current markdown, serialised now (no debounce) */
  getMarkdown: () => string;
  /** explicit save through the engine's conflict gate (calls `onSave` with the current markdown) */
  save: () => Promise<{ ok: true } | { ok: false; reason: "conflict" | "readonly" | "failed" }>;
}

const DRAFT_DEBOUNCE_MS = 200;

export interface MobileDocEditorProps {
  doc: DocItem;
  /** latest server text (SSE); merged block-wise into unsaved local edits — never the local draft */
  serverContent: string;
  /** unsaved local draft to start from (read at mount; defaults to `serverContent`) */
  draft?: string;
  /** server text `draft` was edited from (read at mount; defaults to `serverContent`) */
  draftBase?: string;
  readOnly?: boolean;
  /** local markdown changed (for the parent's read view / clipboard); never a network save */
  onDraft: (markdown: string) => void;
  /** network save, only ever called through `handleRef.save()` */
  /** rejects when not saved (stale base / network): the draft stays dirty; `base` = server text it was edited from */
  onSave: (markdown: string, base: string) => Promise<unknown>;
  handleRef?: MutableRefObject<MobileDocEditorHandle | null>;
  /** same image policy as the read view (DocRichView.resolveImageSrc): paired attachments only get auth */
  resolveImageSrc?: (src: string) => string | null;
}

const TAP = 44;

export function MobileDocEditor({
  doc,
  serverContent,
  draft,
  draftBase,
  readOnly = false,
  onDraft,
  onSave,
  handleRef,
  resolveImageSrc,
}: MobileDocEditorProps) {
  const engineDoc = useMemo(() => ({ ...doc, content: serverContent }), [doc, serverContent]);
  const onDraftRef = useRef(onDraft);
  onDraftRef.current = onDraft;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const draftTimer = useRef<number | null>(null);
  const lastDraft = useRef<string | null>(null);
  const getMdRef = useRef<() => string>(() => "");
  const engine = useDocEngine({
    doc: engineDoc,
    readOnly,
    extensions: [],
    placeholder: "输入正文…",
    resolveImageSrc,
    autoSave: false,
    initialContent: draft ?? serverContent,
    initialBase: draftBase ?? serverContent,
    save: (_id, markdown, base) => onSaveRef.current(markdown, base),
    onTransaction: () => {
      if (draftTimer.current !== null) window.clearTimeout(draftTimer.current);
      draftTimer.current = window.setTimeout(() => {
        draftTimer.current = null;
        const md = getMdRef.current();
        if (md !== lastDraft.current) {
          lastDraft.current = md;
          onDraftRef.current(md);
        }
      }, DRAFT_DEBOUNCE_MS);
    },
  });
  const { editor, getMarkdown, canUndo, canRedo, saveNow } = engine;
  getMdRef.current = getMarkdown;

  useEffect(
    () => () => {
      if (draftTimer.current !== null) window.clearTimeout(draftTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      getMarkdown,
      save: async () => {
        const res = await saveNow();
        if (res.ok) {
          const md = getMarkdown();
          lastDraft.current = md;
          onDraftRef.current(md);
        }
        return res;
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef, getMarkdown, saveNow]);

  const tools: Array<{ label: string; icon: typeof Bold; run: () => void; disabled?: boolean; active?: boolean }> = editor
    ? [
        { label: "撤销", icon: Undo2, run: () => editor.chain().focus().undo().run(), disabled: !canUndo },
        { label: "重做", icon: Redo2, run: () => editor.chain().focus().redo().run(), disabled: !canRedo },
        { label: "标题", icon: Heading2, run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
        { label: "加粗", icon: Bold, run: () => editor.chain().focus().toggleBold().run() },
        { label: "列表", icon: List, run: () => editor.chain().focus().toggleBulletList().run() },
        { label: "待办", icon: ListChecks, run: () => editor.chain().focus().toggleTaskList().run() },
      ]
    : [];

  return (
    <div data-mobile-doc-editor="" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {engine.conflict ? <DocConflictBanner conflicts={engine.conflict.conflicts} onResolve={engine.resolveConflict} /> : null}
      {!readOnly && (
        <div
          role="toolbar"
          aria-label="文档编辑工具"
          style={{
            position: "sticky",
            top: 0,
            zIndex: 1,
            display: "flex",
            gap: 2,
            overflowX: "auto",
            padding: 2,
            borderRadius: 14,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-card-soft)",
          }}
        >
          {tools.map(({ label, icon: Icon, run, disabled }) => (
            <button
              key={label}
              type="button"
              aria-label={label}
              title={label}
              disabled={disabled}
              // keep the editor selection / soft keyboard while tapping the toolbar
              onPointerDown={(e) => e.preventDefault()}
              onClick={run}
              className="tp-tap"
              style={{
                minWidth: TAP,
                minHeight: TAP,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                border: "none",
                borderRadius: 10,
                background: "transparent",
                color: "var(--m-ink)",
                opacity: disabled ? 0.35 : 1,
              }}
            >
              <Icon size={17} />
            </button>
          ))}
        </div>
      )}
      <div
        className="tp-doc-mobile"
        style={{
          borderRadius: 14,
          padding: "4px 13px",
          border: "0.5px solid var(--m-border)",
          background: "var(--m-card-soft)",
          color: "var(--m-ink)",
          fontSize: 15,
          lineHeight: 1.65,
          minHeight: 280,
          WebkitUserSelect: "text",
          userSelect: "text",
        }}
      >
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
