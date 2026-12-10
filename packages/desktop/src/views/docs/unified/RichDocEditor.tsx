import { toLegacyCapsule, type DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { EditorContent, type JSONContent } from "@tiptap/react";
import {
  ArrowDown,
  ArrowUp,
  Bold,
  BookOpen,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Download,
  FileDown,
  FileSpreadsheet,
  FileText,
  FileType2,
  FileUp,
  Forward,
  GitBranch,
  GripVertical,
  Image as ImageIcon,
  Italic,
  List,
  ListChecks,
  ListOrdered,
  Maximize2,
  Minimize2,
  Minus,
  Palette,
  Pin,
  PinOff,
  Plus,
  Quote,
  Search,
  Sigma,
  Smile,
  Sparkles,
  Strikethrough,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { copyItemsToSystemClipboard, desktopApi } from "../../../lib/api.ts";
import { docVaultApi } from "../../../lib/docVaultApi.ts";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { ForwardMessageModal, type ForwardMessageTarget } from "../../messages/ForwardMessageModal.tsx";
import { BubbleBar } from "../doc/BubbleBar.tsx";
import { FindBar } from "../doc/FindBar.tsx";
import { SlashMenu, buildSlashCommands } from "../doc/SlashMenu.tsx";
import { buildDocAiPrompt, buildSelectionCapsule, type DocAiAction } from "../doc/aiCapsule.ts";
import { publishDocSelection } from "../doc/selectionStore.ts";
import "@3pace/ui/doc/doc-editor.css";
import "./rich-doc.css";
import {
  FindExtension,
  createInlineDiffExtension,
  createKeyBridgeExtension,
  refreshInlineDiff,
  type InlineDiffSource,
  type KeyBridge,
} from "../doc/plugins.ts";
import type { MdFrame } from "@3pace/ui/doc";
import { DocConflictBanner, useDocEngine } from "@3pace/ui/doc";
import { buildMarkdownPrintHtml, exportHtmlAsVectorPdf } from "../docTemplates.ts";
import {
  EditorShellPopover,
  EditorShellToolbar,
  isInEditorShellPopover,
  useEditorShellHistory,
} from "../shell/editorShellBridge.tsx";
import { useHeadVersionId } from "../shell/headVersion.ts";

type ColumnWidth = "focus" | "wide";
type SurfaceMode = "paper" | "canvas";

const WIDTH_KEY = "3pace-doc-width";
const SURFACE_KEY = "3pace-doc-surface";
const STALE_HUNK_MESSAGE = "文档在 AI 修改后又被编辑过，无法逐段驳回，请在版本历史中处理";

const COVER_PRESETS = [
  { id: "mist", label: "晨雾灰", bg: "linear-gradient(125deg, #F1F2F6 0%, #E4E6EE 55%, #ECEDF2 100%)" },
  { id: "sky", label: "极昼蓝", bg: "linear-gradient(125deg, #EBF3FF 0%, #DBEAFE 55%, #EFF6FF 100%)" },
  { id: "sand", label: "暖杏纸", bg: "linear-gradient(125deg, #FDF6EC 0%, #F7E8D0 55%, #FAF3E8 100%)" },
  { id: "sage", label: "苔藓绿", bg: "linear-gradient(125deg, #EDF7F1 0%, #D9F0E3 55%, #EFF9F3 100%)" },
  { id: "iris", label: "暮紫雾", bg: "linear-gradient(125deg, #F3F0FF 0%, #E5DEFF 55%, #F5F3FF 100%)" },
  { id: "ink", label: "深墨石", bg: "linear-gradient(125deg, #1E2028 0%, #2C303D 55%, #181920 100%)" },
] as const;

const ICON_PRESETS = ["📄", "📝", "✨", "📌", "🧭", "💡", "📐", "🚀", "📚", "🎯", "🧩", "🌿"];

const TEMPLATES: Record<"meeting" | "proposal", JSONContent> = {
  meeting: {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "会议纪要" }] },
      {
        type: "blockquote",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", marks: [{ type: "bold" }], text: "时间：" },
              { type: "text", text: `${new Date().toLocaleDateString("zh-CN")} · ` },
              { type: "text", marks: [{ type: "bold" }], text: "参与人：" },
              { type: "text", text: "待补充" },
            ],
          },
        ],
      },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "一、核心结论" }] },
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "结论 1：明确核心方向与边界" }] }] },
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "结论 2：确认下一阶段交付节奏" }] }] },
        ],
      },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "二、待办与负责人" }] },
      {
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "text", text: "行动项 1（负责人 / 截止日期）" }] }] },
          { type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "text", text: "行动项 2（负责人 / 截止日期）" }] }] },
        ],
      },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "三、补充讨论" }] },
      { type: "paragraph", content: [{ type: "text", text: "在此记录详细讨论背景、备选方案与潜在风险…" }] },
    ],
  },
  proposal: {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "项目方案" }] },
      {
        type: "blockquote",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", marks: [{ type: "bold" }], text: "核心目标：" },
              { type: "text", text: "用一句话概括本方案要解决的核心问题与预期收益。" },
            ],
          },
        ],
      },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "1. 背景与现状" }] },
      { type: "paragraph", content: [{ type: "text", text: "描述当前痛点、关键数据指标与约束条件。" }] },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "2. 核心设计" }] },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", marks: [{ type: "bold" }], text: "模块一：" },
                  { type: "text", text: "说明核心职责、交互体验与数据结构" },
                ],
              },
            ],
          },
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", marks: [{ type: "bold" }], text: "模块二：" },
                  { type: "text", text: "说明边界条件、协作方式与依赖关系" },
                ],
              },
            ],
          },
        ],
      },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "3. 里程碑与交付" }] },
      {
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph", content: [{ type: "text", text: "M1：原型设计与核心交互验收" }] }] },
          { type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "text", text: "M2：完整功能联调与正式上线" }] }] },
        ],
      },
    ],
  },
};

function readWidth(): ColumnWidth {
  try {
    return localStorage.getItem(WIDTH_KEY) === "wide" ? "wide" : "focus";
  } catch {
    return "focus";
  }
}

function readSurface(): SurfaceMode {
  try {
    return localStorage.getItem(SURFACE_KEY) === "canvas" ? "canvas" : "paper";
  } catch {
    return "paper";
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
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const words = (text.replace(/[\u4e00-\u9fff]/g, " ").match(/[A-Za-z0-9_]+/g) ?? []).length + cjk;
  const chars = text.replace(/\s/g, "").length;
  return { words, chars, readMins: words > 0 ? Math.max(1, Math.round(words / 400)) : 0 };
}

function formatRelTime(ts?: number): string {
  if (!ts) return "刚刚";
  const diff = Math.max(0, Date.now() - ts);
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚编辑";
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  return new Date(ts).toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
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

export interface HeadingOutlineItem {
  pos: number;
  level: number;
  text: string;
}

export interface RichDocEditorProps {
  doc: DocItem;
  readOnly?: boolean;
  pageTitle?: string;
  onPageTitleChange?: (nextTitle: string) => void;
  onSaveContent?: (content: string) => Promise<void>;
  onAddSiblingPage?: (kind: "doc" | "sheet" | "pdf") => void;
  onStatusSummaryChange?: (summary: { words: number; readMins: number; surface: SurfaceMode; toggleSurface: () => void }) => void;
}

interface PageMetaPrefs {
  icon: string | null;
  coverId: string | null;
  subtitle: string;
}

function loadPagePrefs(pageId: string): PageMetaPrefs {
  try {
    const raw = localStorage.getItem(`3pace-rdoc-meta:${pageId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PageMetaPrefs>;
      return {
        icon: typeof parsed.icon === "string" ? parsed.icon : null,
        coverId: typeof parsed.coverId === "string" ? parsed.coverId : null,
        subtitle: typeof parsed.subtitle === "string" ? parsed.subtitle : "",
      };
    }
  } catch {
    // ignore
  }
  return { icon: null, coverId: null, subtitle: "" };
}

export function RichDocEditor({
  doc,
  readOnly = false,
  pageTitle,
  onPageTitleChange,
  onSaveContent,
  onAddSiblingPage,
  onStatusSummaryChange,
}: RichDocEditorProps) {
  const app = useAppState();
  const { snapshot, updateDocOptimistic, setDocsSelectionLabel } = app;
  const isSyntheticPage = doc.id.startsWith("local_page_");
  const headVersionId = useHeadVersionId(isSyntheticPage ? null : doc.id);

  const [width, setWidth] = useState<ColumnWidth>(readWidth);
  const [surface, setSurface] = useState<SurfaceMode>(readSurface);
  const [headings, setHeadings] = useState<HeadingOutlineItem[]>([]);
  const [activeHeadingPos, setActiveHeadingPos] = useState<number | null>(null);
  const [outlineHovered, setOutlineHovered] = useState(false);
  const [outlinePinned, setOutlinePinned] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "pdf" | "docx-in" | "docx-out" | "image">(null);
  const [copied, setCopied] = useState(false);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);
  const [stats, setStats] = useState(() => countStats(doc.content));
  const [blockStyle, setBlockStyle] = useState<BlockStyleId>("p");

  // Page header aesthetic metadata (icon / cover / subtitle)
  const [prefs, setPrefs] = useState<PageMetaPrefs>(() => loadPagePrefs(doc.id));
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [showSubtitle, setShowSubtitle] = useState(() => Boolean(loadPagePrefs(doc.id).subtitle));
  const [localTitle, setLocalTitle] = useState(pageTitle ?? doc.title);

  // Tactile block-level hover gutter (+ / drag-menu)
  const [hoveredBlock, setHoveredBlock] = useState<{ top: number; pos: number } | null>(null);
  const [gutterMenuOpen, setGutterMenuOpen] = useState(false);

  const proseWrapRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const docxInputRef = useRef<HTMLInputElement | null>(null);
  const blockMenuRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const gutterMenuRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<string>("");
  const statsTimer = useRef<number | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const headRef = useRef(headVersionId);
  headRef.current = headVersionId;

  useEffect(() => {
    setLocalTitle(pageTitle ?? doc.title);
  }, [pageTitle, doc.title]);

  useEffect(() => {
    const next = loadPagePrefs(doc.id);
    setPrefs(next);
    setShowSubtitle(Boolean(next.subtitle));
  }, [doc.id]);

  const updatePrefs = useCallback(
    (patch: Partial<PageMetaPrefs>) => {
      setPrefs((prev) => {
        const next = { ...prev, ...patch };
        try {
          localStorage.setItem(`3pace-rdoc-meta:${doc.id}`, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [doc.id],
  );

  // Auto-resize title textarea
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [localTitle]);

  const flash = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 2800);
  }, []);

  const bridge = useRef<KeyBridge>({ current: null }).current;
  const reviews = useMemo(
    () =>
      (snapshot.reviewDiffs ?? []).filter(
        (r) => r.docId === doc.id && r.kind === "doc" && (r.status === "pending" || r.status === "partial"),
      ),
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

  const extensions = useMemo(
    () => [createKeyBridgeExtension(bridge), createInlineDiffExtension({ current: diffSource }), FindExtension],
    [bridge, diffSource],
  );

  const publishSelection = useCallback(
    (ed: NonNullable<ReturnType<typeof useDocEngine>["editor"]>) => {
      const sel = ed.state.selection;
      let label = "全文";
      let cap: ReturnType<typeof buildSelectionCapsule> = null;
      if (!sel.empty) {
        cap = buildSelectionCapsule(ed, { doc: docRef.current, baseVersionId: headRef.current, frame: frameRef.current });
        if (cap) label = cap.label;
      }
      publishDocSelection(docRef.current.id, cap);
      if (label !== labelRef.current) {
        labelRef.current = label;
        setDocsSelectionLabel(label);
      }
      const parent = sel.$from.parent;
      const style: BlockStyleId =
        parent.type.name === "heading" ? (`h${Math.min(3, Number(parent.attrs.level))}` as BlockStyleId) : "p";
      setBlockStyle((cur) => (cur === style ? cur : style));
    },
    [setDocsSelectionLabel],
  );

  const extractHeadings = useCallback(
    (ed: NonNullable<ReturnType<typeof useDocEngine>["editor"]>) => {
      const list: HeadingOutlineItem[] = [];
      ed.state.doc.descendants((node, pos) => {
        if (node.type.name === "heading") {
          const text = node.textContent.trim();
          if (text) list.push({ pos, level: Number(node.attrs.level ?? 1), text });
        }
      });
      setHeadings(list);
      const caret = ed.state.selection.from;
      let curPos: number | null = list[0]?.pos ?? null;
      for (const h of list) {
        if (h.pos <= caret) curPos = h.pos;
      }
      setActiveHeadingPos(curPos);
    },
    [],
  );

  const saveFn = useCallback(
    async (docId: string, content: string) => {
      if (onSaveContent) {
        await onSaveContent(content);
      } else {
        await updateDocOptimistic(docId, { content });
      }
    },
    [onSaveContent, updateDocOptimistic],
  );

  const engine = useDocEngine({
    doc,
    readOnly,
    save: saveFn,
    extensions,
    placeholder: readOnly ? "" : "输入正文，或按 / 插入内容块、呼出 AI 协作…",
    onTransaction: (ed) => {
      publishSelection(ed);
      if (statsTimer.current === null) {
        statsTimer.current = window.setTimeout(() => {
          statsTimer.current = null;
          if (!ed.isDestroyed) {
            setStats(countStats(ed.state.doc.textBetween(0, ed.state.doc.content.size, "\n", " ")));
            extractHeadings(ed);
          }
        }, 320);
      }
    },
    onReady: (ed) => {
      refreshInlineDiff(ed);
      extractHeadings(ed);
    },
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

  const scrollToHeading = useCallback(
    (pos: number) => {
      if (!editor || editor.isDestroyed) return;
      setActiveHeadingPos(pos);
      try {
        editor.chain().focus().setTextSelection(pos + 1).run();
        const dom = editor.view.nodeDOM(pos);
        if (dom instanceof HTMLElement) {
          dom.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } catch {
        // ignore invalid pos
      }
    },
    [editor],
  );

  useEffect(() => {
    labelRef.current = "全文";
    setDocsSelectionLabel("全文");
    return () => publishDocSelection(doc.id, null);
  }, [doc.id, setDocsSelectionLabel]);

  useEffect(() => () => {
    if (statsTimer.current !== null) window.clearTimeout(statsTimer.current);
  }, []);

  useEffect(() => {
    if (editor && !editor.isDestroyed) refreshInlineDiff(editor);
  }, [editor, reviews]);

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

  useEffect(() => {
    if (!blockMenuOpen && !exportMenuOpen && !gutterMenuOpen && !iconPickerOpen && !coverPickerOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (
        blockMenuRef.current?.contains(t) ||
        exportMenuRef.current?.contains(t) ||
        gutterMenuRef.current?.contains(t) ||
        isInEditorShellPopover(t as Element | null)
      ) {
        return;
      }
      setBlockMenuOpen(false);
      setExportMenuOpen(false);
      setGutterMenuOpen(false);
      setIconPickerOpen(false);
      setCoverPickerOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBlockMenuOpen(false);
        setExportMenuOpen(false);
        setGutterMenuOpen(false);
        setIconPickerOpen(false);
        setCoverPickerOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [blockMenuOpen, exportMenuOpen, gutterMenuOpen, iconPickerOpen, coverPickerOpen]);

  /* ---------------- AI ---------------- */

  const runAi = useCallback(
    async (action: DocAiAction, opts: { preset?: boolean } = { preset: true }) => {
      if (!editor) return;
      const cap = buildSelectionCapsule(
        editor,
        { doc: docRef.current, baseVersionId: headRef.current, frame: frameRef.current },
        { wholeBlockAtCaret: true },
      );
      if (!cap) {
        app.setDocsAiPanelOpen(true);
        flash("已打开 AI 协作侧栏，可直接让 Bot 帮你起草");
        return;
      }
      const threadId = app.docsAiThreadId || "";
      setDocsSelectionLabel(cap.label);
      labelRef.current = cap.label;
      app.setCapsuleDetached(false);
      app.setDocsAiPanelOpen(true);
      if (!opts.preset) return;
      if (!threadId) {
        flash("请先在右侧 AI 面板选择群聊或 Bot");
        return;
      }
      await app.sendMessage(threadId, buildDocAiPrompt(action, cap), { contextCapsule: toLegacyCapsule(cap) });
    },
    [app, editor, flash, setDocsSelectionLabel],
  );

  /* ---------------- Block Gutter Tracking ---------------- */

  const handleProseMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (readOnly || !editor || editor.isDestroyed || gutterMenuOpen) return;
      const wrap = proseWrapRef.current;
      if (!wrap) return;
      const proseEl = wrap.querySelector(".ProseMirror");
      if (!proseEl) return;

      const wrapRect = wrap.getBoundingClientRect();
      const children = Array.from(proseEl.children) as HTMLElement[];
      for (const child of children) {
        const r = child.getBoundingClientRect();
        if (e.clientY >= r.top - 6 && e.clientY <= r.bottom + 6) {
          try {
            const pos = editor.view.posAtDOM(child, 0);
            const resolved = editor.state.doc.resolve(Math.max(0, Math.min(pos, editor.state.doc.content.size)));
            const topPos = resolved.depth >= 1 ? resolved.before(1) : 0;
            const topOffset = Math.max(0, r.top - wrapRect.top + 3);
            setHoveredBlock((prev) =>
              prev && prev.pos === topPos && Math.abs(prev.top - topOffset) < 2 ? prev : { top: topOffset, pos: topPos },
            );
          } catch {
            // ignore
          }
          return;
        }
      }
    },
    [editor, readOnly, gutterMenuOpen],
  );

  const handleGutterAddBlock = useCallback(() => {
    if (!editor || !hoveredBlock) return;
    const node = editor.state.doc.nodeAt(hoveredBlock.pos);
    if (!node) return;
    const insertPos = hoveredBlock.pos + node.nodeSize;
    editor.chain().focus().insertContentAt(insertPos, { type: "paragraph", content: [{ type: "text", text: "/" }] }).run();
  }, [editor, hoveredBlock]);

  const handleGutterTransform = useCallback(
    (kind: "p" | "h1" | "h2" | "h3" | "bullet" | "task" | "quote" | "code") => {
      if (!editor || !hoveredBlock) return;
      setGutterMenuOpen(false);
      const targetPos = hoveredBlock.pos + 1;
      const c = editor.chain().focus().setTextSelection(targetPos);
      if (kind === "p") c.setParagraph().run();
      else if (kind === "h1") c.setHeading({ level: 1 }).run();
      else if (kind === "h2") c.setHeading({ level: 2 }).run();
      else if (kind === "h3") c.setHeading({ level: 3 }).run();
      else if (kind === "bullet") c.toggleBulletList().run();
      else if (kind === "task") c.toggleTaskList().run();
      else if (kind === "quote") c.toggleBlockquote().run();
      else if (kind === "code") c.toggleCodeBlock().run();
    },
    [editor, hoveredBlock],
  );

  const handleGutterMove = useCallback(
    (dir: -1 | 1) => {
      if (!editor || !hoveredBlock) return;
      setGutterMenuOpen(false);
      const { doc: pmDoc } = editor.state;
      const blocks: Array<{ pos: number; size: number; json: JSONContent }> = [];
      let offset = 0;
      pmDoc.forEach((child) => {
        blocks.push({ pos: offset, size: child.nodeSize, json: child.toJSON() as JSONContent });
        offset += child.nodeSize;
      });
      const idx = blocks.findIndex((b) => b.pos === hoveredBlock.pos);
      const swapIdx = idx + dir;
      if (idx < 0 || swapIdx < 0 || swapIdx >= blocks.length) return;
      const next = [...blocks];
      const [moved] = next.splice(idx, 1);
      if (!moved) return;
      next.splice(swapIdx, 0, moved);
      editor.commands.setContent({ type: "doc", content: next.map((b) => b.json) }, { emitUpdate: true });
    },
    [editor, hoveredBlock],
  );

  const handleGutterDuplicate = useCallback(() => {
    if (!editor || !hoveredBlock) return;
    setGutterMenuOpen(false);
    const node = editor.state.doc.nodeAt(hoveredBlock.pos);
    if (!node) return;
    editor.chain().focus().insertContentAt(hoveredBlock.pos + node.nodeSize, node.toJSON() as JSONContent).run();
  }, [editor, hoveredBlock]);

  const handleGutterDelete = useCallback(() => {
    if (!editor || !hoveredBlock) return;
    setGutterMenuOpen(false);
    const node = editor.state.doc.nodeAt(hoveredBlock.pos);
    if (!node) return;
    editor
      .chain()
      .focus()
      .deleteRange({ from: hoveredBlock.pos, to: hoveredBlock.pos + node.nodeSize })
      .run();
    setHoveredBlock(null);
  }, [editor, hoveredBlock]);

  /* ---------------- Images / Import / Export ---------------- */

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

  const handleImageFile = useCallback(
    async (file: File) => {
      if (!editor || readOnly) return;
      setBusy("image");
      try {
        const base64 = await readFileBase64(file);
        const url = await uploadImageData(file.name || "image.png", file.type || "image/png", base64, file.size);
        if (!url) throw new Error("图片上传失败");
        const alt = (file.name || "图片").replace(/\.[^.]+$/, "");
        editor.chain().focus().setImage({ src: url, alt }).run();
      } catch (err) {
        flash(err instanceof Error ? err.message : "图片上传失败");
      } finally {
        setBusy(null);
      }
    },
    [editor, readOnly, flash, uploadImageData],
  );

  const handleDocxFile = useCallback(
    async (file: File) => {
      if (!editor || readOnly) return;
      setBusy("docx-in");
      try {
        const { importDocx } = await import("../doc/docxIO.ts");
        const res = await importDocx(await file.arrayBuffer(), editor.schema, ({ contentType, base64 }) =>
          uploadImageData(`docx-image.${contentType.split("/")[1] ?? "png"}`, contentType, base64),
        );
        const json = res.doc.toJSON() as JSONContent;
        const nodes = (json.content ?? []) as JSONContent[];
        if (nodes.length > 0) editor.chain().focus().insertContent(nodes).run();
        flash(res.warnings.length > 0 ? `已导入 .docx（${res.warnings.length} 项格式已简化）` : "已导入 .docx");
      } catch (err) {
        flash(err instanceof Error ? err.message : "导入 .docx 失败");
      } finally {
        setBusy(null);
      }
    },
    [editor, readOnly, flash, uploadImageData],
  );

  const exportPdf = useCallback(async () => {
    setBusy("pdf");
    try {
      const title = (localTitle || doc.title || "document").trim();
      const html = buildMarkdownPrintHtml(title, engine.getMarkdown());
      const res = await exportHtmlAsVectorPdf({
        docId: doc.id,
        html,
        landscape: false,
        filename: `${title.replace(/[\\/:*?"<>|]/g, "_")}.pdf`,
      });
      if (res.ok) flash("已导出 PDF");
      else if (res.error && !res.canceled) flash(res.error);
    } finally {
      setBusy(null);
    }
  }, [doc.id, localTitle, doc.title, engine, flash]);

  const exportMarkdown = useCallback(() => {
    const md = engine.getMarkdown();
    downloadBlob(new Blob([md], { type: "text/markdown;charset=utf-8" }), `${(localTitle || doc.title || "document").replace(/[\\/:*?"<>|]/g, "_")}.md`);
  }, [localTitle, doc.title, engine]);

  const exportDocxFile = useCallback(async () => {
    if (!editor) return;
    setBusy("docx-out");
    try {
      const { exportDocx } = await import("../doc/docxIO.ts");
      const title = (localTitle || doc.title || "document").trim();
      const blob = await exportDocx(editor.state.doc, title);
      downloadBlob(blob, `${title.replace(/[\\/:*?"<>|]/g, "_")}.docx`);
      flash("已导出 .docx");
    } catch (err) {
      flash(err instanceof Error ? err.message : "导出 .docx 失败");
    } finally {
      setBusy(null);
    }
  }, [localTitle, doc.title, editor, flash]);

  const copyDoc = useCallback(async () => {
    const res = await copyItemsToSystemClipboard({
      docIds: isSyntheticPage ? undefined : [doc.id],
      fallbackText: engine.getMarkdown() || localTitle || doc.title,
    });
    if (res.ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  }, [doc.id, doc.title, engine, isSyntheticPage, localTitle]);

  const forwardDoc = useCallback(() => {
    const text = engine.getMarkdown().trim();
    const title = localTitle || doc.title || "未命名文档";
    setForwardTarget({ title, text: text ? `# ${title}\n\n${text.slice(0, 2400)}` : title });
  }, [localTitle, doc.title, engine]);

  const slashCommands = useMemo(
    () =>
      buildSlashCommands({
        onImage: () => imageInputRef.current?.click(),
        onAi: (a) => void runAi(a),
      }),
    [runAi],
  );

  const toggleWidth = () => {
    const next: ColumnWidth = width === "focus" ? "wide" : "focus";
    setWidth(next);
    try {
      localStorage.setItem(WIDTH_KEY, next);
    } catch {
      // ignore
    }
  };

  const toggleSurface = useCallback(() => {
    setSurface((prev) => {
      const next: SurfaceMode = prev === "paper" ? "canvas" : "paper";
      try {
        localStorage.setItem(SURFACE_KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  useEffect(() => {
    onStatusSummaryChange?.({
      words: stats.words,
      readMins: stats.readMins,
      surface,
      toggleSurface,
    });
  }, [stats.words, stats.readMins, surface, toggleSurface, onStatusSummaryChange]);

  const setBlock = (id: BlockStyleId) => {
    if (!editor) return;
    setBlockMenuOpen(false);
    const c = editor.chain().focus();
    if (id === "p") c.setParagraph().run();
    else c.setHeading({ level: Number(id.slice(1)) as 1 | 2 | 3 }).run();
  };

  const applyTemplate = (docJson: JSONContent) => {
    if (!editor || readOnly) return;
    editor.commands.setContent(docJson, { emitUpdate: true });
    editor.commands.focus("end");
    setStats(countStats(editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n", " ")));
    extractHeadings(editor);
  };

  const activeBlockLabel = BLOCK_STYLES.find((b) => b.id === blockStyle)?.label ?? "正文";
  const chain = () => editor!.chain().focus();
  const activeCover = COVER_PRESETS.find((c) => c.id === prefs.coverId) ?? null;
  const isEmptyBody = stats.chars === 0;

  return (
    <div className="tp-doc-root relative flex flex-1 flex-col min-h-0 overflow-hidden">
      {/* Toolbar portaled cleanly into EditorShell row 2 */}
      <EditorShellToolbar>
        <div className="flex items-center gap-0.5">
          {readOnly ? (
            <span className="tp-doc-readonly-pill">只读视图</span>
          ) : (
            <>
              <div className="relative" ref={blockMenuRef}>
                <button
                  type="button"
                  className="tp-doc-style-trigger"
                  aria-haspopup="menu"
                  aria-expanded={blockMenuOpen}
                  onClick={() => setBlockMenuOpen((v) => !v)}
                >
                  <span>{activeBlockLabel}</span>
                  <ChevronDown size={12} />
                </button>
                {blockMenuOpen ? (
                  <EditorShellPopover align="left" role="menu" className="tp-popover w-40">
                    {BLOCK_STYLES.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        role="menuitem"
                        className="tp-menu-item flex items-center justify-between"
                        onClick={() => setBlock(b.id)}
                      >
                        <span style={{ fontSize: b.size, fontWeight: b.weight }}>{b.label}</span>
                        {blockStyle === b.id ? <Check size={12} /> : null}
                      </button>
                    ))}
                  </EditorShellPopover>
                ) : null}
              </div>
              <span className="tp-doc-tool-sep" />
              <ToolButton label="加粗 ⌘B" active={editor?.isActive("bold")} onClick={() => chain().toggleBold().run()}>
                <Bold size={14} />
              </ToolButton>
              <ToolButton label="斜体 ⌘I" active={editor?.isActive("italic")} onClick={() => chain().toggleItalic().run()}>
                <Italic size={14} />
              </ToolButton>
              <ToolButton label="删除线" active={editor?.isActive("strike")} onClick={() => chain().toggleStrike().run()}>
                <Strikethrough size={14} />
              </ToolButton>
              <ToolButton label="行内代码" active={editor?.isActive("code")} onClick={() => chain().toggleCode().run()}>
                <Code2 size={14} />
              </ToolButton>
              <span className="tp-doc-tool-sep" />
              <ToolButton label="无序列表" active={editor?.isActive("bulletList")} onClick={() => chain().toggleBulletList().run()}>
                <List size={14} />
              </ToolButton>
              <ToolButton label="有序列表" active={editor?.isActive("orderedList")} onClick={() => chain().toggleOrderedList().run()}>
                <ListOrdered size={14} />
              </ToolButton>
              <ToolButton label="任务列表" active={editor?.isActive("taskList")} onClick={() => chain().toggleTaskList().run()}>
                <ListChecks size={14} />
              </ToolButton>
              <ToolButton label="引用" active={editor?.isActive("blockquote")} onClick={() => chain().toggleBlockquote().run()}>
                <Quote size={14} />
              </ToolButton>
              <ToolButton label="代码块" active={editor?.isActive("codeBlock")} onClick={() => chain().toggleCodeBlock().run()}>
                <Code2 size={14} />
              </ToolButton>
              <span className="tp-doc-tool-sep" />
              <ToolButton label="插入简易表格" onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>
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
          <ToolButton label={surface === "paper" ? "切换到无界画布" : "切换到纸张模式"} active={surface === "paper"} onClick={toggleSurface}>
            <BookOpen size={14} />
          </ToolButton>
          <ToolButton label={width === "wide" ? "切换到专注阅读宽" : "切换到宽幅"} active={width === "wide"} onClick={toggleWidth}>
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

      {/* Main Writing Desk + Elevated Paper Surface */}
      <div className="tp-rdoc-desk" data-surface={surface}>
        <div className="tp-rdoc-sheet" data-width={width}>
          {/* Optional tasteful Cover Banner */}
          {activeCover ? (
            <div className="tp-rdoc-cover group" style={{ background: activeCover.bg }}>
              {!readOnly ? (
                <div className="absolute right-3.5 bottom-3 flex items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => setCoverPickerOpen((v) => !v)}
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-white/85 px-2.5 text-[11.5px] font-medium text-zinc-800 shadow-xs backdrop-blur-sm hover:bg-white cursor-pointer border-0"
                  >
                    <Palette size={12} /> 换封面
                  </button>
                  <button
                    type="button"
                    onClick={() => updatePrefs({ coverId: null })}
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-white/85 px-2.5 text-[11.5px] font-medium text-zinc-700 shadow-xs backdrop-blur-sm hover:bg-white cursor-pointer border-0"
                  >
                    <X size={12} /> 移除
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="tp-rdoc-inner">
            {/* Document Header (Title + Icon + Cover/Subtitle actions + Quiet Meta Strip) */}
            <header className="group/header mb-7">
              {!readOnly ? (
                <div className="mb-3 flex flex-wrap items-center gap-1 opacity-60 transition-opacity group-hover/header:opacity-100">
                  {!prefs.icon ? (
                    <button
                      type="button"
                      onClick={() => {
                        setIconPickerOpen((v) => !v);
                        setCoverPickerOpen(false);
                      }}
                      className="inline-flex h-6 items-center gap-1 rounded-md border-0 bg-transparent px-2 text-[12px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Smile size={12.5} /> 添加图标
                    </button>
                  ) : null}
                  {!activeCover ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCoverPickerOpen((v) => !v);
                        setIconPickerOpen(false);
                      }}
                      className="inline-flex h-6 items-center gap-1 rounded-md border-0 bg-transparent px-2 text-[12px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Palette size={12.5} /> 添加封面
                    </button>
                  ) : null}
                  {!showSubtitle ? (
                    <button
                      type="button"
                      onClick={() => setShowSubtitle(true)}
                      className="inline-flex h-6 items-center gap-1 rounded-md border-0 bg-transparent px-2 text-[12px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <FileText size={12.5} /> 添加导语
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Inline Icon Picker */}
              {iconPickerOpen ? (
                <div className="mb-3 inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--edge-hairline)] bg-[var(--bg-elevated)] p-2 shadow-sm">
                  {ICON_PRESETS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => {
                        updatePrefs({ icon: em });
                        setIconPickerOpen(false);
                      }}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-transparent text-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      {em}
                    </button>
                  ))}
                  {prefs.icon ? (
                    <button
                      type="button"
                      onClick={() => {
                        updatePrefs({ icon: null });
                        setIconPickerOpen(false);
                      }}
                      className="ml-1 rounded-lg border-0 bg-[var(--bg-subtle)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      清除
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Inline Cover Picker */}
              {coverPickerOpen ? (
                <div className="mb-3 inline-flex flex-wrap items-center gap-2 rounded-xl border border-[var(--edge-hairline)] bg-[var(--bg-elevated)] p-2.5 shadow-sm">
                  {COVER_PRESETS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        updatePrefs({ coverId: c.id });
                        setCoverPickerOpen(false);
                      }}
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--edge-hairline)] bg-transparent px-2 py-1 text-[11.5px] text-[var(--ink-secondary)] hover:border-[var(--edge-strong)] cursor-pointer"
                    >
                      <span className="h-3.5 w-5 rounded-sm" style={{ background: c.bg }} />
                      {c.label}
                    </button>
                  ))}
                </div>
              ) : null}

              {/* Icon + Large Editable Page Title */}
              <div className="flex items-start gap-3">
                {prefs.icon ? (
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => setIconPickerOpen((v) => !v)}
                    className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--edge-hairline)] bg-[var(--bg-panel)] text-[24px] hover:bg-[var(--bg-subtle)] cursor-pointer"
                    title="更换图标"
                  >
                    {prefs.icon}
                  </button>
                ) : null}
                <textarea
                  ref={titleRef}
                  rows={1}
                  readOnly={readOnly}
                  value={localTitle}
                  placeholder="无标题文档"
                  onChange={(e) => {
                    const next = e.target.value.replace(/\n/g, "");
                    setLocalTitle(next);
                    onPageTitleChange?.(next);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      editor?.commands.focus("start");
                    }
                  }}
                  className="tp-rdoc-title-input"
                />
              </div>

              {/* Optional Subtitle / Lead */}
              {showSubtitle ? (
                <input
                  type="text"
                  readOnly={readOnly}
                  value={prefs.subtitle}
                  placeholder="写一句简短导语或摘要…"
                  onChange={(e) => updatePrefs({ subtitle: e.target.value })}
                  onBlur={() => {
                    if (!prefs.subtitle.trim()) setShowSubtitle(false);
                  }}
                  className="mt-2 w-full border-0 bg-transparent text-[14.5px] leading-relaxed text-[var(--ink-tertiary)] outline-none placeholder:text-[var(--ink-muted)]"
                />
              ) : null}

              {/* Quiet Meta Strip */}
              <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--edge-hairline)] pb-4 text-[12px] text-[var(--ink-muted)] tp-tabular">
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                  <FileText size={11} /> 文字页
                </span>
                <span>{doc.ownerName || snapshot.me.name || "我"}</span>
                <span>·</span>
                <span>{formatRelTime(doc.updatedAt)}</span>
                <span>·</span>
                <span>{stats.words} 字</span>
                {stats.readMins > 0 ? (
                  <>
                    <span>·</span>
                    <span>约 {stats.readMins} 分钟阅读</span>
                  </>
                ) : null}
              </div>
            </header>

            {/* Prose Body with Floating Tactile Block Gutter (+ and ⋮⋮) */}
            <div
              ref={proseWrapRef}
              className="tp-rdoc-prose-wrap"
              onMouseMove={handleProseMouseMove}
              onMouseLeave={() => {
                if (!gutterMenuOpen) setHoveredBlock(null);
              }}
            >
              {!readOnly && hoveredBlock ? (
                <div className="tp-rdoc-gutter" style={{ top: hoveredBlock.top }}>
                  <button
                    type="button"
                    className="tp-rdoc-gutter-btn"
                    title="在下方插入内容块 (/)"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={handleGutterAddBlock}
                  >
                    <Plus size={13.5} />
                  </button>
                  <div className="relative" ref={gutterMenuRef}>
                    <button
                      type="button"
                      className="tp-rdoc-gutter-btn"
                      title="块操作：转换 / 排序 / AI"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setGutterMenuOpen((v) => !v)}
                    >
                      <GripVertical size={13.5} />
                    </button>
                    {gutterMenuOpen ? (
                      <div className="tp-popover absolute left-0 top-7 z-[9500] w-48 p-1.5">
                        <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--ink-muted)]">转换为</div>
                        <div className="grid grid-cols-2 gap-0.5 px-1 pb-1">
                          {(
                            [
                              ["p", "正文"],
                              ["h1", "标题 1"],
                              ["h2", "标题 2"],
                              ["h3", "标题 3"],
                              ["bullet", "列表"],
                              ["task", "任务"],
                              ["quote", "引用"],
                              ["code", "代码"],
                            ] as const
                          ).map(([id, label]) => (
                            <button
                              key={id}
                              type="button"
                              onClick={() => handleGutterTransform(id)}
                              className="rounded-md border-0 bg-transparent px-2 py-1 text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <div className="my-1 border-t border-[var(--edge-hairline)]" />
                        <button type="button" className="tp-menu-item flex items-center gap-2" onClick={() => handleGutterMove(-1)}>
                          <ArrowUp size={12.5} /> 上移一段
                        </button>
                        <button type="button" className="tp-menu-item flex items-center gap-2" onClick={() => handleGutterMove(1)}>
                          <ArrowDown size={12.5} /> 下移一段
                        </button>
                        <button type="button" className="tp-menu-item flex items-center gap-2" onClick={handleGutterDuplicate}>
                          <Copy size={12.5} /> 复制此块
                        </button>
                        <button
                          type="button"
                          className="tp-menu-item flex items-center gap-2"
                          onClick={() => {
                            setGutterMenuOpen(false);
                            if (editor && hoveredBlock) {
                              editor.chain().focus().setTextSelection(hoveredBlock.pos + 1).run();
                            }
                            void runAi("rewrite");
                          }}
                        >
                          <Sparkles size={12.5} /> 让 AI 润色此段
                        </button>
                        <div className="my-1 border-t border-[var(--edge-hairline)]" />
                        <button
                          type="button"
                          className="tp-menu-item flex items-center gap-2"
                          style={{ color: "var(--status-danger)" }}
                          onClick={handleGutterDelete}
                        >
                          <Trash2 size={12.5} /> 删除此块
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <EditorContent editor={editor} />

              {/* Tasteful Quick-Start Guidance when the page is blank (vanishes as soon as user types) */}
              {!readOnly && isEmptyBody ? (
                <div className="mt-8 rounded-2xl border border-dashed border-[var(--edge-strong)] bg-[var(--bg-panel)]/60 p-4">
                  <div className="mb-2.5 text-[11.5px] font-medium text-[var(--ink-tertiary)]">
                    快速开始 · 输入正文或点选以下入口
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        app.setDocsAiPanelOpen(true);
                        flash("可在右侧 AI 面板直接让 Bot 起草本文档");
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 text-[12px] font-medium text-[var(--ink-primary)] shadow-2xs hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      <Sparkles size={13} /> AI 帮我起草
                    </button>
                    <button
                      type="button"
                      onClick={() => applyTemplate(TEMPLATES.meeting)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <FileText size={13} /> 会议纪要模板
                    </button>
                    <button
                      type="button"
                      onClick={() => applyTemplate(TEMPLATES.proposal)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <BookOpen size={13} /> 项目方案模板
                    </button>
                    {onAddSiblingPage ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onAddSiblingPage("sheet")}
                          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          <FileSpreadsheet size={13} className="text-emerald-600" /> 添加表格页
                        </button>
                        <button
                          type="button"
                          onClick={() => onAddSiblingPage("pdf")}
                          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          <FileType2 size={13} className="text-rose-500" /> 附加 PDF 页
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Floating Minimalist Outline Ticks (Linear / Craft style — zero heavy left sidebar) */}
      {headings.length > 0 ? (
        <div
          className="tp-rdoc-outline-anchor"
          onMouseEnter={() => setOutlineHovered(true)}
          onMouseLeave={() => setOutlineHovered(false)}
        >
          {outlineHovered || outlinePinned ? (
            <div className="tp-rdoc-outline-card">
              <div className="mb-2 flex items-center justify-between px-1.5">
                <span className="text-[11px] font-semibold tracking-wide text-[var(--ink-muted)]">本页大纲</span>
                <button
                  type="button"
                  onClick={() => setOutlinePinned((v) => !v)}
                  title={outlinePinned ? "取消固定大纲" : "固定大纲"}
                  className="flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  {outlinePinned ? <PinOff size={11.5} /> : <Pin size={11.5} />}
                </button>
              </div>
              <div className="flex flex-col gap-0.5">
                {headings.map((h, i) => (
                  <button
                    key={`${h.pos}-${i}`}
                    type="button"
                    onClick={() => scrollToHeading(h.pos)}
                    className={cn(
                      "tp-doc-outline-item",
                      activeHeadingPos === h.pos && "bg-[var(--bg-subtle)] font-semibold text-[var(--ink-primary)]",
                    )}
                    data-level={h.level}
                    style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
                  >
                    {h.text}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="tp-rdoc-ticks-rail" title="悬停展开本页大纲">
              {headings.map((h, i) => (
                <div
                  key={`${h.pos}-${i}`}
                  className={cn("tp-rdoc-tick", activeHeadingPos === h.pos && "is-active")}
                  style={{ width: h.level === 1 ? 18 : h.level === 2 ? 12 : 8 }}
                />
              ))}
            </div>
          )}
        </div>
      ) : null}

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
