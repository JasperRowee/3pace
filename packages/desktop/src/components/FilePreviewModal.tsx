import type { ChatAttachment, ThreadSummary } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  FolderOpen,
  Forward,
  Loader2,
  Maximize2,
  Music,
  Pencil,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../lib/api.ts";
import { Markdown } from "../lib/markdown.tsx";
import { useAppState } from "../state/AppStateContext.tsx";
import { formatFileSize, resolveAttachmentUrl } from "../views/messages/ComposerAttachmentBar.tsx";
import { ThreadFace } from "./ThreadFace.tsx";

export interface FilePreviewTarget {
  attachment?: ChatAttachment;
  path?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  url?: string;
}

export interface FilePreviewModalProps {
  target: FilePreviewTarget | null;
  onClose: () => void;
  onRenamed?: (next: { oldPath: string; newPath: string; name: string }) => void;
  onRefresh?: () => Promise<void>;
}

type PreviewKind =
  | "image"
  | "pdf"
  | "video"
  | "audio"
  | "markdown"
  | "csv"
  | "json"
  | "code"
  | "binary";

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|ogv)$/i;
const AUDIO_EXT_RE = /\.(mp3|wav|m4a|ogg|flac|aac)$/i;
const MARKDOWN_EXT_RE = /\.(md|markdown)$/i;
const CSV_EXT_RE = /\.(csv|tsv)$/i;
const JSON_EXT_RE = /\.json$/i;
const CODE_TEXT_EXT_RE =
  /\.(txt|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|c|cpp|h|hpp|css|scss|html|htm|xml|yaml|yml|toml|sql|sh|zsh|bash|log|ini|env|conf|gitignore|dockerfile)$/i;

function resolveApiUrl(pathname: string): string {
  if (typeof window !== "undefined" && window.location.protocol === "file:" && pathname.startsWith("/")) {
    return `http://127.0.0.1:19300${pathname}`;
  }
  return pathname;
}

function detectPreviewKind(name: string, mimeType: string, kindHint?: "image" | "file"): PreviewKind {
  const lowerMime = (mimeType || "").toLowerCase();
  if (kindHint === "image" || lowerMime.startsWith("image/") || IMAGE_EXT_RE.test(name)) return "image";
  if (lowerMime === "application/pdf" || PDF_EXT_RE.test(name)) return "pdf";
  if (lowerMime.startsWith("video/") || VIDEO_EXT_RE.test(name)) return "video";
  if (lowerMime.startsWith("audio/") || AUDIO_EXT_RE.test(name)) return "audio";
  if (lowerMime.includes("markdown") || MARKDOWN_EXT_RE.test(name)) return "markdown";
  if (lowerMime.includes("csv") || lowerMime.includes("tab-separated") || CSV_EXT_RE.test(name)) return "csv";
  if (lowerMime.includes("json") || JSON_EXT_RE.test(name)) return "json";
  if (lowerMime.startsWith("text/") || CODE_TEXT_EXT_RE.test(name)) return "code";
  return "binary";
}

function getFileExtensionLabel(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "FILE";
  return name.slice(idx + 1).toUpperCase().slice(0, 8);
}

function parseDelimitedRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (rows.length >= 200) break;
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function threadKindLabel(kind: ThreadSummary["kind"]): string {
  if (kind === "group") return "群聊";
  if (kind === "bot_dm") return "AI 成员";
  return "好友";
}

export function FilePreviewModal({
  target,
  onClose,
  onRenamed,
  onRefresh,
}: FilePreviewModalProps) {
  const { snapshot, refreshSnapshot } = useAppState();

  const initialName = target?.name ?? target?.attachment?.name ?? (target?.path ? target.path.split(/[\\/]/).pop() ?? "未命名文件" : "未命名文件");
  const initialPath = target?.path ?? target?.attachment?.localPath ?? "";
  const initialMime = target?.mimeType ?? target?.attachment?.mimeType ?? "application/octet-stream";
  const initialSize = target?.sizeBytes ?? target?.attachment?.sizeBytes ?? 0;
  const attachmentId = target?.attachment?.id;
  const isServerAttachment = Boolean(attachmentId && !attachmentId.startsWith("local-att-"));

  const [displayName, setDisplayName] = useState(initialName);
  const [localPath, setLocalPath] = useState(initialPath);
  const [cacheBust, setCacheBust] = useState(0);

  // Image zoom state
  const [zoomMode, setZoomMode] = useState<"fit" | number>("fit");

  // Text preview state
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);
  const [rawTextMode, setRawTextMode] = useState(false);

  // Rename state
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(initialName);
  const [renameBusy, setRenameBusy] = useState(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  // Forward popover state
  const [forwardOpen, setForwardOpen] = useState(false);
  const [forwardSearch, setForwardSearch] = useState("");
  const [forwardingThreadId, setForwardingThreadId] = useState<string | null>(null);
  const forwardPopoverRef = useRef<HTMLDivElement | null>(null);

  // Toast feedback
  const [toast, setToast] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (text: string, kind: "ok" | "error" = "ok") => {
    setToast({ kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Reset local state whenever target changes
  useEffect(() => {
    if (!target) return;
    const nextName =
      target.name ??
      target.attachment?.name ??
      (target.path ? target.path.split(/[\\/]/).pop() ?? "未命名文件" : "未命名文件");
    const nextPath = target.path ?? target.attachment?.localPath ?? "";
    setDisplayName(nextName);
    setLocalPath(nextPath);
    setRenameDraft(nextName);
    setRenaming(false);
    setForwardOpen(false);
    setForwardSearch("");
    setZoomMode("fit");
    setRawTextMode(false);
    setCacheBust(0);
    setTextContent(target.attachment?.textPreview ?? null);
    setTextError(null);
  }, [target]);

  const previewKind = useMemo(
    () => detectPreviewKind(displayName, initialMime, target?.attachment?.kind),
    [displayName, initialMime, target?.attachment?.kind],
  );

  const rawUrl = useMemo(() => {
    if (!target) return "";
    const directUrl = target.url ?? target.attachment?.url ?? "";
    if (directUrl.startsWith("data:") || directUrl.startsWith("blob:")) {
      return directUrl;
    }
    const bust = cacheBust > 0 ? `&v=${cacheBust}` : "";
    if (isServerAttachment && attachmentId) {
      return resolveApiUrl(`/api/files/raw?attachmentId=${encodeURIComponent(attachmentId)}${bust}`);
    }
    if (localPath) {
      return resolveApiUrl(`/api/files/raw?path=${encodeURIComponent(localPath)}${bust}`);
    }
    return resolveAttachmentUrl(directUrl);
  }, [target, isServerAttachment, attachmentId, localPath, cacheBust]);

  const downloadUrl = useMemo(() => {
    if (!rawUrl) return "";
    if (rawUrl.includes("/api/files/raw?")) {
      return `${rawUrl}&download=1`;
    }
    return rawUrl;
  }, [rawUrl]);

  const isTextPreviewable =
    previewKind === "markdown" ||
    previewKind === "csv" ||
    previewKind === "json" ||
    previewKind === "code";

  // Fetch text content for text-like files
  useEffect(() => {
    if (!target || !isTextPreviewable || !rawUrl) return;
    let cancelled = false;
    setTextLoading(true);
    setTextError(null);
    void fetch(rawUrl)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (!cancelled) {
          setTextContent(text);
          setTextLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          if (!target.attachment?.textPreview) {
            setTextError(err instanceof Error ? err.message : "加载文件内容失败");
          }
          setTextLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target, isTextPreviewable, rawUrl]);

  // Global keyboard shortcuts
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (renaming) {
          e.preventDefault();
          setRenaming(false);
          setRenameDraft(displayName);
          return;
        }
        if (forwardOpen) {
          e.preventDefault();
          setForwardOpen(false);
          return;
        }
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, renaming, forwardOpen, displayName, onClose]);

  // Close forward popover on outside click
  useEffect(() => {
    if (!forwardOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (forwardPopoverRef.current?.contains(e.target as Node | null)) return;
      setForwardOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [forwardOpen]);

  // Focus rename input when entering rename mode
  useEffect(() => {
    if (!renaming) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus();
    const dotIdx = input.value.lastIndexOf(".");
    if (dotIdx > 0) {
      input.setSelectionRange(0, dotIdx);
    } else {
      input.select();
    }
  }, [renaming]);

  const forwardThreads = useMemo(() => {
    const visible = snapshot.threads.filter((t) => !t.hidden);
    const q = forwardSearch.trim().toLowerCase();
    if (!q) return visible;
    return visible.filter((t) => t.title.toLowerCase().includes(q));
  }, [snapshot.threads, forwardSearch]);

  const formattedJson = useMemo(() => {
    if (previewKind !== "json" || textContent === null) return null;
    try {
      return JSON.stringify(JSON.parse(textContent), null, 2);
    } catch {
      return textContent;
    }
  }, [previewKind, textContent]);

  const parsedCsvRows = useMemo(() => {
    if (previewKind !== "csv" || textContent === null) return [];
    const delimiter = displayName.toLowerCase().endsWith(".tsv") ? "\t" : ",";
    return parseDelimitedRows(textContent, delimiter);
  }, [previewKind, textContent, displayName]);

  if (!target || typeof document === "undefined") return null;

  const canRename = Boolean(isServerAttachment || localPath);
  const canReveal = Boolean(localPath && window.threePace?.revealInFinder);
  const canNativeCopy = Boolean(localPath && window.threePace?.copyFileToClipboard);

  const handleConfirmRename = async () => {
    const nextName = renameDraft.trim();
    if (!nextName || nextName === displayName) {
      setRenaming(false);
      setRenameDraft(displayName);
      return;
    }
    if (renameBusy) return;
    setRenameBusy(true);
    try {
      const res = await fetch(resolveApiUrl("/api/files/rename"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isServerAttachment && attachmentId ? { attachmentId } : {}),
          ...(localPath ? { path: localPath } : {}),
          newName: nextName,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        oldPath?: string;
        newPath?: string;
        name?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        const msg =
          res.status === 409
            ? "同名文件已存在"
            : res.status === 403
              ? "无权重命名该路径的文件"
              : data?.error || "重命名失败";
        showToast(msg, "error");
        return;
      }

      const finalName = data.name || nextName;
      const finalPath = data.newPath || localPath;
      setDisplayName(finalName);
      setLocalPath(finalPath);
      setRenameDraft(finalName);
      setRenaming(false);
      setCacheBust((v) => v + 1);
      onRenamed?.({
        oldPath: data.oldPath || localPath,
        newPath: finalPath,
        name: finalName,
      });
      await (onRefresh ? onRefresh() : refreshSnapshot());
      showToast(`已重命名为 ${finalName}`);
    } catch {
      showToast("重命名请求失败", "error");
    } finally {
      setRenameBusy(false);
    }
  };

  const handleForwardToThread = async (thread: ThreadSummary) => {
    if (forwardingThreadId) return;
    setForwardingThreadId(thread.id);
    try {
      let forwardedAttachment: ChatAttachment | null = null;
      if (target.attachment) {
        forwardedAttachment = {
          ...target.attachment,
          name: displayName,
          localPath: localPath || target.attachment.localPath,
          url:
            isServerAttachment && attachmentId
              ? `/api/attachments/${encodeURIComponent(attachmentId)}/${encodeURIComponent(displayName)}`
              : target.attachment.url,
        };
      } else if (localPath) {
        forwardedAttachment = await desktopApi.uploadAttachment({
          name: displayName,
          mimeType: initialMime,
          sizeBytes: initialSize,
          sourcePath: localPath,
        });
      }

      if (!forwardedAttachment) {
        showToast("无法构造转发附件", "error");
        return;
      }

      const text =
        forwardedAttachment.kind === "image" ? "[图片]" : `[文件: ${displayName}]`;
      const ok = await desktopApi.sendMessage({
        threadId: thread.id,
        text,
        attachments: [forwardedAttachment],
      });
      if (ok) {
        setForwardOpen(false);
        showToast(`已转发到 ${thread.title}`);
        await (onRefresh ? onRefresh() : refreshSnapshot());
      } else {
        showToast("转发失败，请稍后重试", "error");
      }
    } finally {
      setForwardingThreadId(null);
    }
  };

  const handleCopyFile = async () => {
    if (canNativeCopy && localPath) {
      const ok = await window.threePace!.copyFileToClipboard!(localPath);
      if (ok) {
        showToast("已复制文件，可直接 ⌘V 粘贴到微信 / TG / WhatsApp");
        return;
      }
    }
    if (isTextPreviewable && textContent !== null) {
      try {
        await navigator.clipboard.writeText(textContent);
        showToast("已复制文件内容到剪贴板");
        return;
      } catch {
        // fall through
      }
    }
    try {
      await navigator.clipboard.writeText(localPath || rawUrl);
      showToast(localPath ? "已复制文件路径" : "已复制文件链接");
    } catch {
      showToast("复制失败", "error");
    }
  };

  const handleRevealInFinder = () => {
    if (!localPath || !window.threePace?.revealInFinder) return;
    void window.threePace.revealInFinder(localPath);
  };

  const handleDownload = () => {
    if (!downloadUrl) return;
    const a = document.createElement("a");
    a.href = downloadUrl;
    a.download = displayName;
    a.rel = "noopener noreferrer";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const headerIcon =
    previewKind === "code" || previewKind === "json" ? (
      <FileCode2 size={16} className="shrink-0 text-[var(--ink-secondary)]" />
    ) : previewKind === "csv" ? (
      <FileSpreadsheet size={16} className="shrink-0 text-[var(--ink-secondary)]" />
    ) : previewKind === "video" ? (
      <Film size={16} className="shrink-0 text-[var(--ink-secondary)]" />
    ) : previewKind === "audio" ? (
      <Music size={16} className="shrink-0 text-[var(--ink-secondary)]" />
    ) : previewKind === "binary" ? (
      <File size={16} className="shrink-0 text-[var(--ink-secondary)]" />
    ) : (
      <FileText size={16} className="shrink-0 text-[var(--ink-secondary)]" />
    );

  const zoomPercent = zoomMode === "fit" ? null : zoomMode;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={displayName}
      onClick={onClose}
      className="fixed inset-0 flex items-center justify-center p-4 sm:p-6"
      style={{
        zIndex: 9850,
        background: "rgba(12, 14, 18, 0.72)",
        backdropFilter: "blur(10px)",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative flex h-[86vh] w-[92vw] max-w-[1160px] flex-col overflow-hidden rounded-[16px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.36)",
        }}
      >
        {/* Top Swiss Toolbar */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2.5"
          style={{
            borderBottom: "0.5px solid var(--edge-hairline)",
            background: "var(--bg-elevated)",
          }}
        >
          {/* Left: File identity or inline rename input */}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {headerIcon}
            {renaming ? (
              <div className="flex min-w-0 flex-1 max-w-[420px] items-center gap-1.5">
                <input
                  ref={renameInputRef}
                  type="text"
                  value={renameDraft}
                  disabled={renameBusy}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleConfirmRename();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setRenaming(false);
                      setRenameDraft(displayName);
                    }
                  }}
                  aria-label="新文件名"
                  className="h-7 min-w-0 flex-1 rounded-[7px] px-2 text-[13px] font-medium outline-none"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "1px solid var(--ink-primary)",
                    color: "var(--ink-primary)",
                  }}
                />
                <button
                  type="button"
                  disabled={renameBusy || !renameDraft.trim()}
                  onClick={() => void handleConfirmRename()}
                  aria-label="确认重命名"
                  className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] border-0 px-2.5 text-[12px] font-medium cursor-pointer disabled:opacity-50"
                  style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)" }}
                >
                  {renameBusy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12.5} />}
                  保存
                </button>
                <button
                  type="button"
                  disabled={renameBusy}
                  onClick={() => {
                    setRenaming(false);
                    setRenameDraft(displayName);
                  }}
                  aria-label="取消重命名"
                  className="tp-press inline-flex h-7 items-center rounded-[7px] border-0 bg-transparent px-2 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
                  {displayName}
                </span>
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium tracking-wide"
                  style={{
                    background: "var(--bg-subtle)",
                    color: "var(--ink-tertiary)",
                  }}
                >
                  {getFileExtensionLabel(displayName)}
                </span>
                {initialSize > 0 ? (
                  <span className="tp-tabular shrink-0 text-[11.5px] text-[var(--ink-tertiary)]">
                    {formatFileSize(initialSize)}
                  </span>
                ) : null}
              </div>
            )}
          </div>

          {/* Right: Clean Swiss Action Controls */}
          <div className="flex shrink-0 items-center gap-1">
            {(previewKind === "markdown" || previewKind === "csv") && textContent !== null ? (
              <button
                type="button"
                onClick={() => setRawTextMode((v) => !v)}
                className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                {rawTextMode ? <Eye size={13} /> : <Code2 size={13} />}
                {rawTextMode ? "预览视图" : "源码"}
              </button>
            ) : null}

            {canRename && !renaming ? (
              <button
                type="button"
                onClick={() => {
                  setRenameDraft(displayName);
                  setRenaming(true);
                }}
                className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                <Pencil size={12.5} />
                重命名
              </button>
            ) : null}

            {/* Forward to 3pace popover */}
            <div ref={forwardPopoverRef} className="relative">
              <button
                type="button"
                onClick={() => setForwardOpen((v) => !v)}
                aria-expanded={forwardOpen}
                className={cn(
                  "tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] border-0 px-2.5 text-[12px] cursor-pointer transition-colors",
                  forwardOpen
                    ? "bg-[var(--bg-hover)] text-[var(--ink-primary)]"
                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                )}
              >
                <Forward size={13} />
                转发到 3pace
              </button>

              {forwardOpen ? (
                <div
                  role="menu"
                  aria-label="选择转发目标会话"
                  className="tp-popover absolute right-0 top-full z-50 mt-1.5 w-[264px] overflow-hidden rounded-[12px] p-1.5"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-strong)",
                    boxShadow: "var(--shadow-popover)",
                  }}
                >
                  <div
                    className="mb-1.5 flex items-center gap-1.5 rounded-[8px] px-2 py-1"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <Search size={12} className="shrink-0 text-[var(--ink-tertiary)]" />
                    <input
                      type="text"
                      value={forwardSearch}
                      onChange={(e) => setForwardSearch(e.target.value)}
                      placeholder="搜索群聊、AI 或好友..."
                      className="w-full border-0 bg-transparent text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                    />
                  </div>
                  <div className="max-h-[260px] overflow-y-auto">
                    {forwardThreads.length === 0 ? (
                      <div className="px-2 py-4 text-center text-[12px] text-[var(--ink-tertiary)]">
                        无匹配会话
                      </div>
                    ) : (
                      forwardThreads.map((thread) => {
                        const busy = forwardingThreadId === thread.id;
                        return (
                          <button
                            key={thread.id}
                            type="button"
                            role="menuitem"
                            disabled={Boolean(forwardingThreadId)}
                            onClick={() => void handleForwardToThread(thread)}
                            className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] disabled:opacity-50"
                          >
                            <ThreadFace thread={thread} snapshot={snapshot} size={22} />
                            <span className="min-w-0 flex-1 truncate font-medium text-[var(--ink-primary)]">
                              {thread.title}
                            </span>
                            {busy ? (
                              <Loader2 size={12} className="shrink-0 animate-spin text-[var(--ink-tertiary)]" />
                            ) : (
                              <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                                {threadKindLabel(thread.kind)}
                              </span>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => void handleCopyFile()}
              title={
                canNativeCopy
                  ? "复制文件（可直接 ⌘V 粘贴到微信 / TG / WhatsApp）"
                  : "复制文件链接或内容"
              }
              className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <Copy size={12.5} />
              复制文件
            </button>

            {canReveal ? (
              <button
                type="button"
                onClick={handleRevealInFinder}
                className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                <FolderOpen size={13} />
                在 Finder 中显示
              </button>
            ) : null}

            <button
              type="button"
              onClick={handleDownload}
              className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <Download size={13} />
              下载
            </button>

            <div
              className="mx-1 h-4 w-[0.5px]"
              style={{ background: "var(--edge-hairline)" }}
            />

            <button
              type="button"
              aria-label="关闭文件预览"
              onClick={onClose}
              className="tp-icon-btn"
              style={{ width: 28, height: 28 }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Main Preview Viewport */}
        <div
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          style={{ background: "var(--bg-canvas)" }}
        >
          {previewKind === "image" ? (
            <div className="relative flex h-full w-full items-center justify-center overflow-auto p-6">
              <img
                src={rawUrl}
                alt={displayName}
                className="rounded-[8px] shadow-sm transition-transform"
                style={
                  zoomMode === "fit"
                    ? { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }
                    : { width: `${zoomMode}%`, maxWidth: "none", height: "auto" }
                }
              />
              {/* Bottom floating zoom controls */}
              <div
                className="fixed bottom-10 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full px-2 py-1"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-popover)",
                }}
              >
                <button
                  type="button"
                  aria-label="缩小"
                  onClick={() =>
                    setZoomMode((cur) => {
                      const base = cur === "fit" ? 100 : cur;
                      return Math.max(25, base - 25);
                    })
                  }
                  className="tp-icon-btn"
                  style={{ width: 26, height: 26 }}
                >
                  <ZoomOut size={13.5} />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomMode("fit")}
                  className="tp-press tp-tabular inline-flex h-6 items-center gap-1 rounded-full border-0 bg-transparent px-2 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <Maximize2 size={11} />
                  {zoomPercent === null ? "适应窗口" : `${zoomPercent}%`}
                </button>
                <button
                  type="button"
                  aria-label="放大"
                  onClick={() =>
                    setZoomMode((cur) => {
                      const base = cur === "fit" ? 100 : cur;
                      return Math.min(300, base + 25);
                    })
                  }
                  className="tp-icon-btn"
                  style={{ width: 26, height: 26 }}
                >
                  <ZoomIn size={13.5} />
                </button>
              </div>
            </div>
          ) : previewKind === "pdf" ? (
            <iframe
              src={rawUrl}
              title={displayName}
              className="h-full w-full border-0 bg-white"
            />
          ) : previewKind === "video" ? (
            <div className="flex h-full w-full items-center justify-center bg-black/90 p-6">
              <video
                src={rawUrl}
                controls
                className="max-h-full max-w-full rounded-[10px] outline-none"
              />
            </div>
          ) : previewKind === "audio" ? (
            <div className="flex h-full w-full items-center justify-center p-6">
              <div
                className="flex w-full max-w-[440px] flex-col items-center gap-4 rounded-[16px] p-6"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-xs)",
                }}
              >
                <div
                  className="flex h-14 w-14 items-center justify-center rounded-full"
                  style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }}
                >
                  <Music size={24} strokeWidth={1.7} />
                </div>
                <div className="flex w-full flex-col items-center gap-1 text-center">
                  <div className="max-w-full truncate text-[14.5px] font-semibold text-[var(--ink-primary)]">
                    {displayName}
                  </div>
                  <div className="tp-tabular text-[12px] text-[var(--ink-tertiary)]">
                    {initialMime}
                    {initialSize > 0 ? ` · ${formatFileSize(initialSize)}` : ""}
                  </div>
                </div>
                <audio src={rawUrl} controls className="w-full" />
              </div>
            </div>
          ) : isTextPreviewable ? (
            <div className="flex h-full w-full flex-col overflow-auto">
              {textLoading && textContent === null ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-[var(--ink-tertiary)]">
                  <Loader2 size={15} className="animate-spin" />
                  正在加载文件内容...
                </div>
              ) : textError && textContent === null ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                  <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                    无法加载文本预览
                  </div>
                  <div className="text-[12px] text-[var(--ink-tertiary)]">{textError}</div>
                </div>
              ) : previewKind === "markdown" && !rawTextMode ? (
                <div className="mx-auto w-full max-w-[820px] px-8 py-6 text-[14.5px] leading-[1.7] text-[var(--ink-primary)]">
                  <Markdown text={textContent ?? ""} />
                </div>
              ) : previewKind === "csv" && !rawTextMode && parsedCsvRows.length > 0 ? (
                <div className="h-full w-full overflow-auto p-4">
                  <table
                    className="w-full border-collapse text-left text-[12.5px]"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <thead>
                      <tr style={{ background: "var(--bg-subtle)" }}>
                        {parsedCsvRows[0]!.map((cell, cIdx) => (
                          <th
                            key={cIdx}
                            className="whitespace-nowrap px-3 py-2 font-semibold text-[var(--ink-primary)]"
                            style={{ border: "0.5px solid var(--edge-hairline)" }}
                          >
                            {cell}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {parsedCsvRows.slice(1).map((row, rIdx) => (
                        <tr
                          key={rIdx}
                          className="hover:bg-[var(--bg-hover)]"
                          style={{ background: "var(--bg-elevated)" }}
                        >
                          {row.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className="whitespace-nowrap px-3 py-1.5 text-[var(--ink-secondary)]"
                              style={{ border: "0.5px solid var(--edge-hairline)" }}
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <pre className="font-mono-code m-0 min-h-full w-full overflow-auto px-6 py-5 text-[12.5px] leading-[1.65] text-[var(--ink-primary)] whitespace-pre">
                  {previewKind === "json" ? (formattedJson ?? "") : (textContent ?? "")}
                </pre>
              )}
            </div>
          ) : (
            /* Binary file fallback card */
            <div className="flex h-full w-full items-center justify-center p-6">
              <div
                className="flex w-full max-w-[420px] flex-col items-center gap-4 rounded-[16px] p-7 text-center"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-xs)",
                }}
              >
                <div
                  className="flex h-14 w-14 items-center justify-center rounded-[14px]"
                  style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }}
                >
                  <File size={26} strokeWidth={1.6} />
                </div>
                <div className="flex w-full flex-col gap-1">
                  <div className="break-all text-[15px] font-semibold text-[var(--ink-primary)]">
                    {displayName}
                  </div>
                  <div className="tp-tabular text-[12px] text-[var(--ink-tertiary)]">
                    {getFileExtensionLabel(displayName)}
                    {initialSize > 0 ? ` · ${formatFileSize(initialSize)}` : ""}
                    {initialMime ? ` · ${initialMime}` : ""}
                  </div>
                  <div className="mt-1 text-[12px] text-[var(--ink-muted)]">
                    暂不支持此二进制格式的直接预览，可复制文件或使用本机应用打开
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleCopyFile()}
                    className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full border-0 px-3.5 text-[12.5px] font-medium cursor-pointer"
                    style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)" }}
                  >
                    <Copy size={13} />
                    复制文件
                  </button>
                  {canReveal ? (
                    <button
                      type="button"
                      onClick={handleRevealInFinder}
                      className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] text-[var(--ink-primary)] cursor-pointer"
                      style={{
                        background: "transparent",
                        border: "0.5px solid var(--edge-strong)",
                      }}
                    >
                      <FolderOpen size={13} />
                      在 Finder 中显示
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "transparent",
                      border: "0.5px solid var(--edge-strong)",
                    }}
                  >
                    <Download size={13} />
                    下载
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Subtle bottom-right toast */}
          {toast ? (
            <div
              role="status"
              className="pointer-events-none absolute bottom-4 right-4 z-50 flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium"
              style={{
                background:
                  toast.kind === "error" ? "var(--status-danger)" : "var(--ink-primary)",
                color: "var(--bg-canvas)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              {toast.kind === "ok" ? <Check size={12.5} /> : null}
              <span>{toast.text}</span>
            </div>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
