/**
 * Track 1 doc editor: ProseMirror / TipTap rich text over the markdown `DocItem.content`.
 *
 * - kernel: doc/useDocEngine.ts (incremental markdown, block-level byte fidelity, ProseMirror history)
 * - tools: portaled into the 44px EditorShell bar; undo / redo live in the shell (useEditorShellHistory)
 * - reading column: borderless, centred 720px focus column ⇄ wide layout; collapsible outline on the left
 * - "/" block menu, selection bubble bar, inline AI (EditorSelectionCapsule → doc thread → doc_apply_ops)
 * - AI review hunks rendered in place as decorations with per-block accept / reject (Track 0 InlineDiffHunk)
 */
import { toLegacyCapsule, type DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { EditorContent, type JSONContent } from "@tiptap/react";
import {
  Bold,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Download,
  FileDown,
  FileText,
  FileUp,
  Forward,
  GitBranch,
  ImageIcon,
  Italic,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  Maximize2,
  Minimize2,
  Minus,
  Quote,
  Search,
  Sigma,
  Strikethrough,
  Table2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { copyItemsToSystemClipboard, desktopApi } from "../../lib/api.ts";
import { docVaultApi } from "../../lib/docVaultApi.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { ForwardMessageModal, type ForwardMessageTarget } from "../messages/ForwardMessageModal.tsx";
import { BubbleBar } from "./doc/BubbleBar.tsx";
import { FindBar } from "./doc/FindBar.tsx";
import { OutlinePane } from "./doc/OutlinePane.tsx";
import { SlashMenu, buildSlashCommands } from "./doc/SlashMenu.tsx";
import { buildDocAiPrompt, buildSelectionCapsule, type DocAiAction } from "./doc/aiCapsule.ts";
import { publishDocSelection } from "./doc/selectionStore.ts";
import "@3pace/ui/doc/doc-editor.css";
import {
  FindExtension,
  createInlineDiffExtension,
  createKeyBridgeExtension,
  refreshInlineDiff,
  type InlineDiffSource,
  type KeyBridge,
} from "./doc/plugins.ts";
import type { MdFrame } from "@3pace/ui/doc";
import { DocConflictBanner, useDocEngine } from "@3pace/ui/doc";
import { buildMarkdownPrintHtml, exportHtmlAsVectorPdf } from "./docTemplates.ts";
import { EditorShellPopover, EditorShellToolbar, isInEditorShellPopover, useEditorShellHistory } from "./shell/editorShellBridge.tsx";
import { useHeadVersionId } from "./shell/headVersion.ts";

type ColumnWidth = "focus" | "wide";
const WIDTH_KEY = "3pace-doc-width";
const STALE_HUNK_MESSAGE = "文档在 AI 修改后又被编辑过，无法逐段驳回，请在版本历史中处理";

function readWidth(): ColumnWidth {
  try {
    return localStorage.getItem(WIDTH_KEY) === "wide" ? "wide" : "focus";
  } catch {
    return "focus";
  }
}

function readFileBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = typeof reader.result === "string" ? reader.result : "";
      resolve(s.slice(s.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function countStats(text: string) {
  const cjk = (text.match(/[一-鿿]/g) ?? []).length;
  const words = (text.replace(/[一-鿿]/g, " ").match(/[A-Za-z0-9_]+/g) ?? []).length + cjk;
  const chars = text.replace(/\s/g, "").length;
  return { words, chars, readMins: words > 0 ? Math.max(1, Math.round(words / 400)) : 0 };
}

function ToolButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={cn("tp-doc-tool", active && "is-active")}
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const BLOCK_STYLES = [
  { id: "p", label: "正文", size: 13, weight: 400 },
  { id: "h1", label: "标题 1", size: 18, weight: 650 },
  { id: "h2", label: "标题 2", size: 16, weight: 620 },
  { id: "h3", label: "标题 3", size: 14, weight: 600 },
] as const;
type BlockStyleId = (typeof BLOCK_STYLES)[number]["id"];

export function DocEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const app = useAppState();
  const { snapshot, updateDocOptimistic, setDocsSelectionLabel } = app;
  const headVersionId = useHeadVersionId(doc.id);

  const [width, setWidth] = useState<ColumnWidth>(readWidth);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** an incoming update overlapped the blocks being edited (persistent until dismissed) */
  const [busy, setBusy] = useState<null | "pdf" | "docx-in" | "docx-out" | "image">(null);
  const [copied, setCopied] = useState(false);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);
  const [stats, setStats] = useState(() => countStats(doc.content));
  const [blockStyle, setBlockStyle] = useState<BlockStyleId>("p");

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const docxInputRef = useRef<HTMLInputElement | null>(null);
  const blockMenuRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<string>("");
  const statsTimer = useRef<number | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const headRef = useRef(headVersionId);
  headRef.current = headVersionId;

  const flash = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 2800);
  }, []);

  const bridge = useRef<KeyBridge>({ current: null }).current;
  const reviews = useMemo(
    () => (snapshot.reviewDiffs ?? []).filter((r) => r.docId === doc.id && r.kind === "doc" && (r.status === "pending" || r.status === "partial")),
    [snapshot.reviewDiffs, doc.id],
  );
  const decide = useCallback(
    async (reviewId: string, hunkId: string, decision: "accept" | "reject") => {
      const res = (await docVaultApi.decideHunk(reviewId, hunkId, decision)) as { ok: boolean; code?: string; error?: string };
      if (!res.ok) flash(res.code === "DIFF_STALE" ? STALE_HUNK_MESSAGE : (res.error ?? "操作失败"));
    },
    [flash],
  );
  const frameRef = useRef<MdFrame>({ leading: "", trailing: "" });
  const diffSource = useRef<InlineDiffSource>({
    reviews,
    get frame() {
      return frameRef.current;
    },
    onDecide: () => undefined,
  }).current;
  diffSource.reviews = reviews;
  diffSource.onDecide = (...a) => void decide(...a);

  const extensions = useMemo(() => [createKeyBridgeExtension(bridge), createInlineDiffExtension({ current: diffSource }), FindExtension], [bridge, diffSource]);

  const publishSelection = useCallback(
    (ed: NonNullable<ReturnType<typeof useDocEngine>["editor"]>) => {
      const sel = ed.state.selection;
      let label = "全文";
      let cap: ReturnType<typeof buildSelectionCapsule> = null;
      if (!sel.empty) {
        cap = buildSelectionCapsule(ed, { doc: docRef.current, baseVersionId: headRef.current, frame: frameRef.current });
        if (cap) label = cap.label;
      }
      // the docs AI side panel sends exactly this capsule (block anchor + base version)
      publishDocSelection(docRef.current.id, cap);
      if (label !== labelRef.current) {
        labelRef.current = label;
        setDocsSelectionLabel(label);
      }
      const $from = sel.$from;
      const parent = $from.parent;
      const style: BlockStyleId = parent.type.name === "heading" ? (`h${Math.min(3, Number(parent.attrs.level))}` as BlockStyleId) : "p";
      setBlockStyle((cur) => (cur === style ? cur : style));
    },
    [setDocsSelectionLabel],
  );

  const engine = useDocEngine({
    doc,
    readOnly,
    save: (docId, content) => updateDocOptimistic(docId, { content }),
    extensions,
    placeholder: readOnly ? "" : "输入正文，或键入 / 插入块、调用 AI",
    onTransaction: (ed) => {
      publishSelection(ed);
      if (statsTimer.current === null) {
        statsTimer.current = window.setTimeout(() => {
          statsTimer.current = null;
          if (!ed.isDestroyed) setStats(countStats(ed.state.doc.textBetween(0, ed.state.doc.content.size, "\n", " ")));
        }, 400);
      }
    },
    onReady: (ed) => refreshInlineDiff(ed),
    frameRef,
  });
  const { editor } = engine;

  useEditorShellHistory({
    canUndo: !readOnly && engine.canUndo,
    canRedo: !readOnly && engine.canRedo,
    onUndo: () => editor?.chain().focus().undo().run(),
    onRedo: () => editor?.chain().focus().redo().run(),
    saving: engine.saving,
  });

  useEffect(() => {
    labelRef.current = "全文";
    setDocsSelectionLabel("全文");
    return () => publishDocSelection(doc.id, null);
  }, [doc.id, setDocsSelectionLabel]);

  useEffect(() => () => {
    if (statsTimer.current !== null) window.clearTimeout(statsTimer.current);
  }, []);

  // review hunks changed (new AI write, accept / reject elsewhere) → rebuild in-place decorations
  useEffect(() => {
    if (editor && !editor.isDestroyed) refreshInlineDiff(editor);
  }, [editor, reviews]);

  // ⌘F inside the doc editor
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // outside click for toolbar popovers (they render in the shell popover layer)
  useEffect(() => {
    if (!blockMenuOpen && !exportMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (blockMenuRef.current?.contains(t) || exportMenuRef.current?.contains(t) || isInEditorShellPopover(t as Element | null)) return;
      setBlockMenuOpen(false);
      setExportMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBlockMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [blockMenuOpen, exportMenuOpen]);

  /* ---------------- AI ---------------- */

  const runAi = useCallback(
    async (action: DocAiAction, opts: { preset?: boolean } = { preset: true }) => {
      if (!editor) return;
      const cap = buildSelectionCapsule(editor, { doc: docRef.current, baseVersionId: headRef.current, frame: frameRef.current }, { wholeBlockAtCaret: true });
      if (!cap) {
        flash("先选中段落或把光标放进要处理的块");
        return;
      }
      // Only an explicitly chosen AI conversation may receive the selection (never an implicit first group / bot).
      // docsAiThreadId is only ever set by the user picking a conversation in the AI panel.
      const threadId = app.docsAiThreadId || "";
      setDocsSelectionLabel(cap.label);
      labelRef.current = cap.label;
      app.setCapsuleDetached(false);
      app.setDocsAiPanelOpen(true);
      if (!opts.preset) return;
      if (!threadId) {
        flash("请先在 AI 面板选择群聊或 Bot，选好后再发送");
        return;
      }
      await app.sendMessage(threadId, buildDocAiPrompt(action, cap), { contextCapsule: toLegacyCapsule(cap) });
    },
    [app, editor, flash, setDocsSelectionLabel],
  );

  /* ---------------- images / import / export ---------------- */

  const uploadImageData = useCallback(async (name: string, mimeType: string, base64: string, sizeBytes?: number) => {
    try {
      const up = await desktopApi.uploadAttachment({ name, mimeType, sizeBytes, dataBase64: base64 });
      if (up?.url) return up.url;
      if (up?.id) return `/api/attachments/${encodeURIComponent(up.id)}/${encodeURIComponent(up.name || name)}`;
    } catch {
      // fall through
    }
    return null;
  }, []);

  const handleImageFile = async (file: File) => {
    if (!editor || readOnly) return;
    setBusy("image");
    try {
      const base64 = await readFileBase64(file);
      const mime = file.type || "image/png";
      let src = await uploadImageData(file.name || "image.png", mime, base64, file.size);
      if (!src && file.size <= 2 * 1024 * 1024 && /^image\/(png|jpe?g|gif|webp)$/.test(mime)) src = `data:${mime};base64,${base64}`;
      if (!src) {
        flash("图片上传失败，请重试");
        return;
      }
      editor.chain().focus().setImage({ src, alt: file.name.replace(/\.[^.]+$/, "") }).run();
    } finally {
      setBusy(null);
    }
  };

  const handleDocxFile = async (file: File) => {
    if (!editor || readOnly) return;
    setBusy("docx-in");
    try {
      const { importDocx } = await import("./doc/docxIO.ts");
      const res = await importDocx(await file.arrayBuffer(), editor.schema, ({ contentType, base64 }) =>
        uploadImageData(`docx-image.${contentType.split("/")[1] ?? "png"}`, contentType, base64),
      );
      const json = res.doc.toJSON() as JSONContent;
      const empty = editor.state.doc.childCount === 1 && editor.state.doc.firstChild!.content.size === 0;
      if (empty) editor.chain().focus().setContent(json, { emitUpdate: true }).run();
      else editor.chain().focus("end").insertContent(json.content ?? []).run();
      flash(res.warnings.length ? `已导入，${res.warnings.length} 处格式未完全保留` : "已导入 Word 文档");
    } catch (err) {
      flash(err instanceof Error ? `导入失败：${err.message}` : "导入失败");
    } finally {
      setBusy(null);
    }
  };

  const exportDocxFile = async () => {
    if (!editor) return;
    setBusy("docx-out");
    try {
      const { exportDocx } = await import("./doc/docxIO.ts");
      downloadBlob(await exportDocx(editor.state.doc, doc.title || "文档"), `${(doc.title || "document").trim()}.docx`);
    } catch (err) {
      flash(err instanceof Error ? `导出失败：${err.message}` : "导出失败");
    } finally {
      setBusy(null);
    }
  };

  const exportPdf = async () => {
    if (busy) return;
    setBusy("pdf");
    try {
      // built on demand from the current markdown — never re-rendered per keystroke
      const html = buildMarkdownPrintHtml(doc.title || "文档", engine.getMarkdown());
      const res = await exportHtmlAsVectorPdf({ docId: doc.id, html, landscape: false, filename: `${(doc.title || "document").trim()}.pdf` });
      if (res.ok) flash(res.savedPath ? "已导出 PDF" : "PDF 已开始下载");
      else if (!res.canceled) {
        const frame = document.createElement("iframe");
        frame.style.position = "fixed";
        frame.style.width = "0";
        frame.style.height = "0";
        frame.style.border = "0";
        frame.srcdoc = html;
        frame.onload = () => {
          frame.contentWindow?.print();
          window.setTimeout(() => frame.remove(), 1000);
        };
        document.body.appendChild(frame);
      }
    } finally {
      setBusy(null);
    }
  };

  const exportMarkdown = () => downloadBlob(new Blob([engine.getMarkdown()], { type: "text/markdown;charset=utf-8" }), `${(doc.title || "document").trim()}.md`);

  const copyDoc = async () => {
    const res = await copyItemsToSystemClipboard({ docIds: [doc.id], fallbackText: engine.getMarkdown() || doc.title });
    if (res.ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const forwardDoc = () => {
    const text = engine.getMarkdown().trim();
    const title = doc.title || "未命名文档";
    setForwardTarget({ title, text: text ? `# ${title}\n\n${text.slice(0, 2400)}` : title });
  };

  const slashCommands = useMemo(
    () =>
      buildSlashCommands({
        onAi: (a) => void runAi(a),
        onImage: () => imageInputRef.current?.click(),
      }),
    [runAi],
  );

  const setStyle = (id: BlockStyleId) => {
    if (!editor) return;
    const c = editor.chain().focus();
    if (id === "p") c.setParagraph().run();
    else c.setHeading({ level: Number(id.slice(1)) as 1 | 2 | 3 }).run();
    setBlockMenuOpen(false);
  };

  const toggleWidth = () =>
    setWidth((w) => {
      const next = w === "focus" ? "wide" : "focus";
      try {
        localStorage.setItem(WIDTH_KEY, next);
      } catch {
        // storage unavailable
      }
      return next;
    });

  const chain = () => editor!.chain().focus();
  const currentStyle = BLOCK_STYLES.find((s) => s.id === blockStyle) ?? BLOCK_STYLES[0];

  return (
    <div className="tp-doc-root flex flex-1 min-h-0 flex-col overflow-hidden">
      {/* Tools — portaled into the 44px EditorShell bar when hosted by the shell */}
      <EditorShellToolbar className="tp-doc-toolbar-row flex shrink-0 items-center justify-between gap-2 px-4">
        <div className="flex items-center gap-0.5">
          {readOnly ? (
            <span className="tp-doc-readonly-pill">只读</span>
          ) : (
            <>
              <div className="relative" ref={blockMenuRef}>
                <button
                  type="button"
                  className="tp-doc-style-trigger"
                  aria-haspopup="menu"
                  aria-expanded={blockMenuOpen}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setBlockMenuOpen((v) => !v)}
                >
                  {currentStyle.label}
                  <ChevronDown size={12} />
                </button>
                {blockMenuOpen ? (
                  <EditorShellPopover align="left" role="menu" className="tp-popover w-40">
                    {BLOCK_STYLES.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        role="menuitem"
                        className="tp-menu-item"
                        style={{ fontSize: s.size, fontWeight: s.weight }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setStyle(s.id)}
                      >
                        {s.label}
                        {s.id === blockStyle ? <Check size={13} /> : null}
                      </button>
                    ))}
                  </EditorShellPopover>
                ) : null}
              </div>
              <span className="tp-doc-tool-sep" />
              <ToolButton label="加粗 ⌘B" onClick={() => chain().toggleBold().run()}>
                <Bold size={14} />
              </ToolButton>
              <ToolButton label="斜体 ⌘I" onClick={() => chain().toggleItalic().run()}>
                <Italic size={14} />
              </ToolButton>
              <ToolButton label="删除线" onClick={() => chain().toggleStrike().run()}>
                <Strikethrough size={14} />
              </ToolButton>
              <span className="tp-doc-tool-sep" />
              <ToolButton label="无序列表" onClick={() => chain().toggleBulletList().run()}>
                <List size={14} />
              </ToolButton>
              <ToolButton label="有序列表" onClick={() => chain().toggleOrderedList().run()}>
                <ListOrdered size={14} />
              </ToolButton>
              <ToolButton label="任务列表" onClick={() => chain().toggleTaskList().run()}>
                <ListChecks size={14} />
              </ToolButton>
              <ToolButton label="引用" onClick={() => chain().toggleBlockquote().run()}>
                <Quote size={14} />
              </ToolButton>
              <ToolButton label="代码块" onClick={() => chain().toggleCodeBlock().run()}>
                <Code2 size={14} />
              </ToolButton>
              <span className="tp-doc-tool-sep" />
              <ToolButton label="插入表格" onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>
                <Table2 size={14} />
              </ToolButton>
              <ToolButton label="插入公式" onClick={() => chain().insertContent({ type: "mathBlock", attrs: { latex: "E = mc^2" } }).run()}>
                <Sigma size={14} />
              </ToolButton>
              <ToolButton
                label="插入 Mermaid 图表"
                onClick={() =>
                  chain()
                    .insertContent({ type: "codeBlock", attrs: { language: "mermaid" }, content: [{ type: "text", text: "graph TD\n  A[开始] --> B[完成]" }] })
                    .run()
                }
              >
                <GitBranch size={14} />
              </ToolButton>
              <ToolButton label="插入图片" disabled={busy === "image"} onClick={() => imageInputRef.current?.click()}>
                <ImageIcon size={14} />
              </ToolButton>
              <ToolButton label="分割线" onClick={() => chain().setHorizontalRule().run()}>
                <Minus size={14} />
              </ToolButton>
            </>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          <ToolButton label="目录大纲" active={outlineOpen} onClick={() => setOutlineOpen((v) => !v)}>
            <ListTree size={14} />
          </ToolButton>
          <ToolButton label="切换宽幅" active={width === "wide"} onClick={toggleWidth}>
            {width === "wide" ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </ToolButton>
          <ToolButton label="查找 ⌘F" active={findOpen} onClick={() => setFindOpen((v) => !v)}>
            <Search size={14} />
          </ToolButton>
          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              className="tp-doc-style-trigger"
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              onClick={() => setExportMenuOpen((v) => !v)}
            >
              导出 / 更多
              <ChevronDown size={12} />
            </button>
            {exportMenuOpen ? (
              <EditorShellPopover align="right" role="menu" className="tp-popover w-52">
                <button type="button" role="menuitem" className="tp-menu-item" disabled={busy === "pdf"} onClick={() => (setExportMenuOpen(false), void exportPdf())}>
                  <span className="flex items-center gap-2"><FileDown size={13} />导出 PDF</span>
                </button>
                <button type="button" role="menuitem" className="tp-menu-item" onClick={() => (setExportMenuOpen(false), exportMarkdown())}>
                  <span className="flex items-center gap-2"><FileText size={13} />导出 Markdown</span>
                </button>
                <button type="button" role="menuitem" className="tp-menu-item" disabled={busy === "docx-out"} onClick={() => (setExportMenuOpen(false), void exportDocxFile())}>
                  <span className="flex items-center gap-2"><Download size={13} />导出 Word（.docx）</span>
                </button>
                {!readOnly ? (
                  <button type="button" role="menuitem" className="tp-menu-item" disabled={busy === "docx-in"} onClick={() => (setExportMenuOpen(false), docxInputRef.current?.click())}>
                    <span className="flex items-center gap-2"><FileUp size={13} />导入 Word（.docx）</span>
                  </button>
                ) : null}
                <button type="button" role="menuitem" className="tp-menu-item" onClick={() => (setExportMenuOpen(false), void copyDoc())}>
                  <span className="flex items-center gap-2"><Copy size={13} />{copied ? "已复制" : "复制文档"}</span>
                </button>
                <button type="button" role="menuitem" className="tp-menu-item" onClick={() => (setExportMenuOpen(false), forwardDoc())}>
                  <span className="flex items-center gap-2"><Forward size={13} />转发到聊天</span>
                </button>
              </EditorShellPopover>
            ) : null}
          </div>
        </div>
      </EditorShellToolbar>

      {findOpen && editor ? <FindBar editor={editor} readOnly={readOnly} onClose={() => setFindOpen(false)} /> : null}
      {notice ? (
        <div className="tp-doc-notice" role="status">
          {notice}
        </div>
      ) : null}
      {engine.conflict ? <DocConflictBanner conflicts={engine.conflict.conflicts} onResolve={engine.resolveConflict} /> : null}

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {outlineOpen && editor ? <OutlinePane editor={editor} /> : null}
        <div className="tp-doc-scroll flex-1 min-w-0 overflow-y-auto">
          <div className="tp-doc-column" data-doc-column={width}>
            <EditorContent editor={editor} />
          </div>
        </div>
      </div>

      <div className="tp-doc-footer tp-tabular">
        <span>字数 {stats.words}</span>
        <span>字符 {stats.chars}</span>
        {stats.readMins > 0 ? <span>约 {stats.readMins} 分钟阅读</span> : null}
      </div>

      {editor ? <SlashMenu editor={editor} bridge={bridge} commands={slashCommands} /> : null}
      {editor ? <BubbleBar editor={editor} onAi={(a) => void runAi(a)} onAskAi={() => void runAi("rewrite", { preset: false })} /> : null}

      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void handleImageFile(f);
        }}
      />
      <input
        ref={docxInputRef}
        type="file"
        accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void handleDocxFile(f);
        }}
      />
      <ForwardMessageModal target={forwardTarget} onClose={() => setForwardTarget(null)} />
    </div>
  );
}
