import type { ArtifactItem, ChatAttachment } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  AlertCircle,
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
  Share,
  Table2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { formatFileSize, resolveAttachmentUrl } from "./ComposerAttachmentBar.tsx";
import { ForwardMessageModal, type ForwardMessageTarget } from "./ForwardMessageModal.tsx";

export interface FilePreviewTarget {
  attachment?: ChatAttachment;
  artifact?: ArtifactItem;
  artifactId?: string;
  sourceThreadId?: string;
  messageId?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  url?: string;
  localPath?: string;
}

export interface FilePreviewModalProps {
  target: FilePreviewTarget | null;
  onClose: () => void;
  onRefresh?: () => Promise<void>;
}

type NativeShareBridge = NonNullable<Window["threePace"]> & {
  showNativeShareMenu?: (payload: {
    filePath?: string;
    filePaths?: string[];
    texts?: string[];
    urls?: string[];
    x?: number;
    y?: number;
  }) => Promise<{ ok: boolean; error?: string }>;
};

type PreviewKind = "image" | "video" | "pdf" | "html" | "markdown" | "csv" | "json" | "code" | "binary";

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|ogv)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const HTML_EXT_RE = /\.html?$/i;
const MARKDOWN_EXT_RE = /\.(md|markdown|mdx)$/i;
const CSV_EXT_RE = /\.(csv|tsv)$/i;
const JSON_EXT_RE = /\.json$/i;
const CODE_TEXT_EXT_RE =
  /\.(txt|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|c|cpp|h|hpp|css|scss|less|xml|yaml|yml|toml|sql|sh|zsh|bash|log|ini|env|conf|gitignore|dockerfile|rb|php|lua)$/i;

function resolveApiUrl(pathname: string): string {
  if (!pathname) return "";
  if (/^(https?:|data:|blob:)/i.test(pathname)) return pathname;
  if (
    typeof window !== "undefined" &&
    window.location.protocol === "file:" &&
    pathname.startsWith("/")
  ) {
    return `http://127.0.0.1:19300${pathname}`;
  }
  return pathname;
}

function detectPreviewKind(
  name: string,
  mimeType: string,
  kindHint?: string,
): PreviewKind {
  const lowerMime = (mimeType || "").toLowerCase();
  if (kindHint === "image" || lowerMime.startsWith("image/") || IMAGE_EXT_RE.test(name)) {
    return "image";
  }
  if (kindHint === "video" || lowerMime.startsWith("video/") || VIDEO_EXT_RE.test(name)) {
    return "video";
  }
  if (kindHint === "pdf" || lowerMime === "application/pdf" || PDF_EXT_RE.test(name)) {
    return "pdf";
  }
  if (lowerMime.includes("text/html") || HTML_EXT_RE.test(name)) {
    return "html";
  }
  if (
    lowerMime.includes("markdown") ||
    MARKDOWN_EXT_RE.test(name) ||
    kindHint === "doc"
  ) {
    return "markdown";
  }
  if (
    lowerMime.includes("csv") ||
    lowerMime.includes("tab-separated") ||
    CSV_EXT_RE.test(name) ||
    kindHint === "sheet"
  ) {
    return "csv";
  }
  if (lowerMime.includes("json") || JSON_EXT_RE.test(name)) {
    return "json";
  }
  if (
    lowerMime.startsWith("text/") ||
    lowerMime.includes("javascript") ||
    lowerMime.includes("xml") ||
    kindHint === "code" ||
    CODE_TEXT_EXT_RE.test(name)
  ) {
    return "code";
  }
  return "binary";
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
      if (rows.length >= 250) break;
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

export function FilePreviewModal({ target, onClose }: FilePreviewModalProps) {
  const artifactId = target?.artifact?.id ?? target?.artifactId;
  const attachment = target?.attachment;

  const [resolvedName, setResolvedName] = useState<string>("");
  const [resolvedMime, setResolvedMime] = useState<string>("application/octet-stream");
  const [resolvedSize, setResolvedSize] = useState<number>(0);
  const [resolvedLocalPath, setResolvedLocalPath] = useState<string>("");
  const [resolvedRawUrl, setResolvedRawUrl] = useState<string>("");
  const [textContent, setTextContent] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<"rendered" | "source">("rendered");
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [copied, setCopied] = useState(false);
  const [copiedFile, setCopiedFile] = useState(false);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);
  const [toast, setToast] = useState<{ text: string; tone?: "ok" | "error" } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (text: string, tone: "ok" | "error" = "ok") => {
    setToast({ text, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2800);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Load metadata & content whenever target changes
  useEffect(() => {
    if (!target) return;

    let cancelled = false;
    const baseName =
      target.name ??
      target.artifact?.title ??
      target.attachment?.name ??
      (target.localPath ? target.localPath.split(/[\\/]/).pop() ?? "未命名文件" : "未命名文件");
    const baseMime = target.mimeType ?? target.attachment?.mimeType ?? "application/octet-stream";
    const baseSize = target.sizeBytes ?? target.attachment?.sizeBytes ?? 0;
    const baseLocalPath =
      target.localPath ?? target.artifact?.localFilePath ?? target.attachment?.localPath ?? "";

    const computeAttachmentUrl = (): string => {
      if (target.url) return resolveApiUrl(target.url);
      if (target.attachment?.url) {
        if (
          target.attachment.url.startsWith("data:") ||
          target.attachment.url.startsWith("blob:")
        ) {
          return target.attachment.url;
        }
        return resolveAttachmentUrl(target.attachment.url);
      }
      if (baseLocalPath) {
        return resolveApiUrl(`/api/files/raw?path=${encodeURIComponent(baseLocalPath)}`);
      }
      if (target.attachment?.id && !target.attachment.id.startsWith("local-att-")) {
        return resolveApiUrl(
          `/api/files/raw?attachmentId=${encodeURIComponent(target.attachment.id)}`,
        );
      }
      return "";
    };

    const initialRawUrl = computeAttachmentUrl();

    setResolvedName(baseName);
    setResolvedMime(baseMime);
    setResolvedSize(baseSize);
    setResolvedLocalPath(baseLocalPath);
    setResolvedRawUrl(initialRawUrl);
    setTextContent(target.attachment?.textPreview ?? null);
    setTruncated(false);
    setLoadError(null);
    setViewMode("rendered");
    setZoom("fit");
    setForwardTarget(null);

    const loadContent = async () => {
      // Path 1: Artifact (fetch via desktopApi.fetchArtifactContent)
      if (artifactId) {
        setLoading(true);
        try {
          const res = await desktopApi.fetchArtifactContent(artifactId);
          if (cancelled) return;
          if (!res.ok) {
            setLoadError(res.error || "无法读取产物文件内容");
            setLoading(false);
            return;
          }
          if (res.title) setResolvedName(res.title);
          if (res.mimeType) setResolvedMime(res.mimeType);
          if (typeof res.sizeBytes === "number") setResolvedSize(res.sizeBytes);
          if (res.filePath) setResolvedLocalPath(res.filePath);
          if (res.rawUrl) {
            setResolvedRawUrl(resolveApiUrl(res.rawUrl));
          } else if (res.filePath) {
            setResolvedRawUrl(resolveApiUrl(`/api/files/raw?path=${encodeURIComponent(res.filePath)}`));
          }
          if (typeof res.textContent === "string") {
            setTextContent(res.textContent);
          }
          setTruncated(Boolean(res.truncated));
          setLoading(false);
          return;
        } catch (err) {
          if (!cancelled) {
            setLoadError(err instanceof Error ? err.message : "加载文件内容失败");
            setLoading(false);
          }
          return;
        }
      }

      // Path 2: Attachment or direct URL / localPath
      const detected = detectPreviewKind(baseName, baseMime, target.attachment?.kind);
      const needsTextFetch =
        detected === "html" ||
        detected === "markdown" ||
        detected === "csv" ||
        detected === "json" ||
        detected === "code";

      if (!needsTextFetch) {
        setLoading(false);
        return;
      }

      setLoading(true);

      // Prefer /api/artifacts/:attId/content when server attachment ID exists so >512KB truncation metadata is accurate
      if (target.attachment?.id && !target.attachment.id.startsWith("local-att-")) {
        try {
          const res = await desktopApi.fetchArtifactContent(target.attachment.id);
          if (!cancelled && res.ok) {
            if (typeof res.sizeBytes === "number" && res.sizeBytes > 0) setResolvedSize(res.sizeBytes);
            if (res.mimeType) setResolvedMime(res.mimeType);
            if (res.filePath) setResolvedLocalPath(res.filePath);
            if (res.rawUrl) setResolvedRawUrl(resolveApiUrl(res.rawUrl));
            if (typeof res.textContent === "string") {
              setTextContent(res.textContent);
              setTruncated(Boolean(res.truncated));
              setLoading(false);
              return;
            }
          }
        } catch {
          // Fall through to raw URL fetch
        }
      }

      if (!initialRawUrl) {
        if (!cancelled) setLoading(false);
        return;
      }

      try {
        const res = await fetch(initialRawUrl);
        if (!res.ok) {
          throw new Error(
            res.status === 404
              ? "文件在磁盘上不存在或已被移动"
              : `读取失败 (HTTP ${res.status})`,
          );
        }
        const rawText = await res.text();
        if (!cancelled) {
          const maxBytes = 512 * 1024;
          if (rawText.length > maxBytes) {
            setTextContent(rawText.slice(0, maxBytes));
            setTruncated(true);
          } else {
            setTextContent(rawText);
            setTruncated(false);
          }
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          if (!target.attachment?.textPreview) {
            setLoadError(err instanceof Error ? err.message : "加载文件内容失败");
          }
          setLoading(false);
        }
      }
    };

    void loadContent();
    return () => {
      cancelled = true;
    };
  }, [target, artifactId]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (forwardTarget) return;
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, forwardTarget, onClose]);

  const previewKind = useMemo<PreviewKind>(
    () =>
      detectPreviewKind(
        resolvedName,
        resolvedMime,
        target?.artifact?.kind ?? target?.attachment?.kind,
      ),
    [resolvedName, resolvedMime, target?.artifact?.kind, target?.attachment?.kind],
  );

  const formattedJson = useMemo(() => {
    if (previewKind !== "json" || textContent === null) return null;
    try {
      return JSON.stringify(JSON.parse(textContent), null, 2);
    } catch {
      return textContent;
    }
  }, [previewKind, textContent]);

  const csvRows = useMemo(() => {
    if (previewKind !== "csv" || textContent === null) return [];
    const delimiter = resolvedName.toLowerCase().endsWith(".tsv") ? "\t" : ",";
    return parseDelimitedRows(textContent, delimiter);
  }, [previewKind, textContent, resolvedName]);

  if (!target || typeof document === "undefined") return null;

  const canToggleRendered =
    previewKind === "html" || previewKind === "markdown" || previewKind === "csv";
  const canCopyText =
    typeof textContent === "string" &&
    textContent.length > 0 &&
    previewKind !== "image" &&
    previewKind !== "video" &&
    previewKind !== "pdf" &&
    previewKind !== "binary";
  const nativeBridge = typeof window !== "undefined" ? (window.threePace as NativeShareBridge | undefined) : undefined;
  const canReveal = Boolean(resolvedLocalPath && nativeBridge?.revealInFinder);
  const canCopyFile = Boolean(
    (resolvedLocalPath && nativeBridge?.copyFileToClipboard) ||
      ((resolvedLocalPath || resolvedRawUrl) && window.threePace?.copyAttachmentToClipboard),
  );
  const canNativeShare = Boolean(
    nativeBridge?.showNativeShareMenu && (resolvedLocalPath || (textContent && textContent.trim().length > 0)),
  );

  const effectiveRawUrl =
    resolvedRawUrl ||
    (resolvedLocalPath
      ? resolveApiUrl(`/api/files/raw?path=${encodeURIComponent(resolvedLocalPath)}`)
      : "");

  const downloadHref = effectiveRawUrl
    ? effectiveRawUrl.includes("/api/files/raw?")
      ? effectiveRawUrl.includes("download=1")
        ? effectiveRawUrl
        : `${effectiveRawUrl}&download=1`
      : effectiveRawUrl
    : "";

  const handleCopyText = () => {
    const content = previewKind === "json" ? (formattedJson ?? textContent ?? "") : (textContent ?? "");
    if (!content) return;
    void navigator.clipboard.writeText(content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  const handleCopyFile = async () => {
    if (!window.threePace?.copyAttachmentToClipboard && (!resolvedLocalPath || !window.threePace?.copyFileToClipboard)) {
      return;
    }
    try {
      const ok = window.threePace?.copyAttachmentToClipboard
        ? await window.threePace.copyAttachmentToClipboard({
            localPath: resolvedLocalPath || undefined,
            url: effectiveRawUrl || resolvedRawUrl || undefined,
            name: resolvedName || undefined,
          })
        : await window.threePace!.copyFileToClipboard!(resolvedLocalPath!);
      if (ok) {
        setCopiedFile(true);
        window.setTimeout(() => setCopiedFile(false), 1600);
        showToast("已复制文件");
      } else {
        showToast("文件在磁盘上不存在或无法复制", "error");
      }
    } catch {
      showToast("复制文件失败", "error");
    }
  };

  const handleDownload = async () => {
    if (downloadHref) {
      if (downloadHref.includes("/api/files/raw?")) {
        try {
          const probe = await fetch(downloadHref, { method: "HEAD" });
          if (!probe.ok) {
            showToast(
              probe.status === 404
                ? "文件在磁盘上不存在或已被移动，无法下载"
                : `下载失败 (HTTP ${probe.status})`,
              "error",
            );
            return;
          }
        } catch {
          showToast("无法连接到本地文件服务，下载失败", "error");
          return;
        }
      }
      const a = document.createElement("a");
      a.href = downloadHref;
      a.download = resolvedName || "download";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return;
    }
    if (textContent !== null) {
      const blob = new Blob([textContent], { type: resolvedMime || "text/plain;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = resolvedName || "file.txt";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
    }
  };

  const handleNativeShare = async (e: MouseEvent<HTMLButtonElement>) => {
    const shareFn = nativeBridge?.showNativeShareMenu;
    if (!shareFn) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.bottom + 4);
    try {
      const res = await shareFn({
        ...(resolvedLocalPath ? { filePath: resolvedLocalPath } : {}),
        ...(!resolvedLocalPath && textContent?.trim() ? { texts: [textContent.trim().slice(0, 4000)] } : {}),
        x,
        y,
      });
      if (res && !res.ok && res.error) {
        showToast(res.error, "error");
      }
    } catch {
      showToast("无法打开 macOS 系统分享菜单", "error");
    }
  };

  const handleOpenForward = () => {
    setForwardTarget({
      sourceThreadId: target.sourceThreadId,
      messageId: artifactId ? undefined : target.messageId,
      artifactId: artifactId ?? undefined,
      attachments: attachment ? [attachment] : undefined,
      title: resolvedName,
      localPath: resolvedLocalPath || undefined,
    });
  };

  const renderKindIcon = () => {
    if (previewKind === "video") return <Film size={15} className="shrink-0 text-[var(--ink-secondary)]" />;
    if (previewKind === "csv") return <FileSpreadsheet size={15} className="shrink-0 text-[var(--ink-secondary)]" />;
    if (previewKind === "code" || previewKind === "json" || previewKind === "html") {
      return <FileCode2 size={15} className="shrink-0 text-[var(--ink-secondary)]" />;
    }
    if (previewKind === "binary") return <File size={15} className="shrink-0 text-[var(--ink-secondary)]" />;
    return <FileText size={15} className="shrink-0 text-[var(--ink-secondary)]" />;
  };

  const zoomPercent = zoom === "fit" ? 100 : Math.round(zoom * 100);

  return createPortal(
    <>
      <div
        className="tp-modal-backdrop fixed inset-0 z-[80] flex items-center justify-center p-5"
        style={{ background: "rgba(0, 0, 0, 0.42)", backdropFilter: "blur(4px)" }}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`预览文件：${resolvedName}`}
          className="flex h-[min(86vh,780px)] w-[min(92vw,980px)] flex-col overflow-hidden rounded-[16px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-strong)",
            boxShadow: "var(--shadow-popover)",
            color: "var(--ink-primary)",
          }}
        >
          {/* Header */}
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2.5"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {renderKindIcon()}
              <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                {resolvedName}
              </span>
              {resolvedSize > 0 ? (
                <span className="tp-tabular shrink-0 text-[11.5px] text-[var(--ink-muted)]">
                  {formatFileSize(resolvedSize)}
                </span>
              ) : null}
              {toast ? (
                <span
                  className="shrink-0 text-[11.5px]"
                  style={{
                    color: toast.tone === "error" ? "var(--status-danger)" : "var(--status-online)",
                  }}
                >
                  · {toast.text}
                </span>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {/* View Mode Switcher for HTML / Markdown / CSV */}
              {canToggleRendered ? (
                <div
                  className="mr-1 flex items-center rounded-full p-[2px]"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setViewMode("rendered")}
                    className={cn(
                      "inline-flex h-[22px] items-center gap-1 rounded-full border-0 px-2 text-[11px] cursor-pointer transition-colors",
                      viewMode === "rendered"
                        ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                        : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    {previewKind === "csv" ? <Table2 size={11} /> : <Eye size={11} />}
                    <span>{previewKind === "csv" ? "表格" : "预览"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("source")}
                    className={cn(
                      "inline-flex h-[22px] items-center gap-1 rounded-full border-0 px-2 text-[11px] cursor-pointer transition-colors",
                      viewMode === "source"
                        ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                        : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    <Code2 size={11} />
                    <span>源码</span>
                  </button>
                </div>
              ) : null}

              {/* Image Zoom Controls */}
              {previewKind === "image" ? (
                <div
                  className="mr-1 flex items-center gap-0.5 rounded-full px-1 py-[2px]"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <button
                    type="button"
                    aria-label="缩小"
                    onClick={() =>
                      setZoom((z) => {
                        const base = z === "fit" ? 1 : z;
                        return Math.max(0.25, Number((base - 0.25).toFixed(2)));
                      })
                    }
                    className="tp-icon-btn"
                    style={{ width: 22, height: 22 }}
                  >
                    <ZoomOut size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom("fit")}
                    title="重置为适应窗口"
                    className="tp-tabular border-0 bg-transparent px-1.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {zoom === "fit" ? "适应" : `${zoomPercent}%`}
                  </button>
                  <button
                    type="button"
                    aria-label="放大"
                    onClick={() =>
                      setZoom((z) => {
                        const base = z === "fit" ? 1 : z;
                        return Math.min(4, Number((base + 0.25).toFixed(2)));
                      })
                    }
                    className="tp-icon-btn"
                    style={{ width: 22, height: 22 }}
                  >
                    <ZoomIn size={12} />
                  </button>
                </div>
              ) : null}

              {canCopyText ? (
                <button
                  type="button"
                  onClick={handleCopyText}
                  className="tp-press inline-flex h-[28px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copied ? "已复制" : "复制"}</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={handleOpenForward}
                className="tp-press inline-flex h-[28px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                style={{
                  background: "transparent",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <Forward size={12} />
                <span>转发</span>
              </button>

              {canNativeShare ? (
                <button
                  type="button"
                  onClick={(e) => void handleNativeShare(e)}
                  title="调用 macOS 系统分享（隔空投送、信息、备忘录等）"
                  className="tp-press inline-flex h-[28px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Share size={12} />
                  <span>系统分享</span>
                </button>
              ) : null}

              {canCopyFile ? (
                <button
                  type="button"
                  onClick={() => void handleCopyFile()}
                  className="tp-press inline-flex h-[28px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {copiedFile ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedFile ? "已复制文件" : "复制文件"}</span>
                </button>
              ) : null}

              {canReveal ? (
                <button
                  type="button"
                  onClick={() => {
                    if (resolvedLocalPath) {
                      void window.threePace?.revealInFinder(resolvedLocalPath);
                    }
                  }}
                  className="tp-press inline-flex h-[28px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <FolderOpen size={12} />
                  <span>在访达中显示</span>
                </button>
              ) : null}

              {downloadHref || textContent !== null ? (
                <button
                  type="button"
                  onClick={() => void handleDownload()}
                  className="tp-press inline-flex h-[28px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Download size={12} />
                  <span>下载</span>
                </button>
              ) : null}

              <button
                type="button"
                aria-label="关闭预览"
                onClick={onClose}
                className="tp-icon-btn ml-0.5"
                style={{ width: 28, height: 28 }}
              >
                <X size={15} />
              </button>
            </div>
          </div>

          {/* Truncation Notice Banner (> 512KB) */}
          {truncated ? (
            <div
              className="flex shrink-0 items-center justify-between gap-2 px-4 py-1.5 text-[11.5px] text-[var(--ink-secondary)]"
              style={{
                background: "var(--bg-subtle)",
                borderBottom: "0.5px solid var(--edge-hairline)",
              }}
            >
              <span className="flex items-center gap-1.5">
                <AlertCircle size={12.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                <span>文件超过 512 KB，当前仅预览前 512 KB 内容。可点击右上角「下载」查看完整文件。</span>
              </span>
            </div>
          ) : null}

          {/* Content Body */}
          <div
            className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
            style={{ background: "var(--bg-canvas)" }}
          >
            {loading ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[12.5px] text-[var(--ink-tertiary)]">
                <Loader2 size={18} className="animate-spin text-[var(--ink-muted)]" />
                <span>正在加载文件内容…</span>
              </div>
            ) : loadError ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
                <AlertCircle size={20} className="text-[var(--ink-muted)]" />
                <div className="text-[13px] font-medium text-[var(--ink-primary)]">无法预览此文件</div>
                <div className="max-w-[380px] text-[12px] text-[var(--ink-tertiary)]">{loadError}</div>
              </div>
            ) : previewKind === "image" ? (
              <div className="flex flex-1 items-center justify-center overflow-auto p-6">
                {effectiveRawUrl ? (
                  <img
                    src={effectiveRawUrl}
                    alt={resolvedName}
                    onError={() => setLoadError("文件在磁盘上不存在或无法加载")}
                    style={
                      zoom === "fit"
                        ? { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }
                        : {
                            width: `${zoom * 100}%`,
                            maxWidth: "none",
                            height: "auto",
                          }
                    }
                    className="rounded-[10px] transition-all duration-150"
                  />
                ) : (
                  <div className="text-[12.5px] text-[var(--ink-tertiary)]">图片地址不可用</div>
                )}
              </div>
            ) : previewKind === "video" ? (
              <div className="flex flex-1 items-center justify-center overflow-auto p-6">
                {effectiveRawUrl ? (
                  <video
                    src={effectiveRawUrl}
                    controls
                    playsInline
                    onError={() => setLoadError("视频文件在磁盘上不存在或格式不受支持")}
                    className="max-h-full max-w-full rounded-[10px] bg-black"
                  />
                ) : (
                  <div className="text-[12.5px] text-[var(--ink-tertiary)]">视频地址不可用</div>
                )}
              </div>
            ) : previewKind === "pdf" ? (
              effectiveRawUrl ? (
                <iframe
                  title={resolvedName}
                  src={effectiveRawUrl}
                  className="h-full w-full flex-1 border-0 bg-white"
                />
              ) : (
                <div className="flex flex-1 items-center justify-center text-[12.5px] text-[var(--ink-tertiary)]">
                  PDF 地址不可用
                </div>
              )
            ) : previewKind === "html" ? (
              viewMode === "rendered" ? (
                <iframe
                  title={resolvedName}
                  sandbox="allow-scripts"
                  srcDoc={textContent ?? ""}
                  className="h-full w-full flex-1 border-0 bg-white"
                />
              ) : (
                <pre className="font-mono-code m-0 flex-1 overflow-auto p-5 text-[12px] leading-[1.65] whitespace-pre-wrap break-words text-[var(--ink-primary)]">
                  {textContent ?? ""}
                </pre>
              )
            ) : previewKind === "markdown" ? (
              viewMode === "rendered" ? (
                <div className="flex-1 overflow-y-auto px-8 py-6">
                  <div className="mx-auto max-w-[46rem] text-[14px] leading-[1.7] text-[var(--ink-primary)]">
                    <Markdown text={textContent ?? ""} />
                  </div>
                </div>
              ) : (
                <pre className="font-mono-code m-0 flex-1 overflow-auto p-5 text-[12px] leading-[1.65] whitespace-pre-wrap break-words text-[var(--ink-primary)]">
                  {textContent ?? ""}
                </pre>
              )
            ) : previewKind === "csv" && viewMode === "rendered" && csvRows.length > 0 ? (
              <div className="flex-1 overflow-auto">
                <table className="w-full border-collapse text-left text-[12px]">
                  <tbody>
                    {csvRows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        <td
                          className="tp-tabular w-[36px] select-none px-2 py-1.5 text-right text-[10.5px] text-[var(--ink-muted)]"
                          style={{
                            background: "var(--bg-subtle)",
                            borderRight: "0.5px solid var(--edge-hairline)",
                            borderBottom: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {rIdx + 1}
                        </td>
                        {row.map((cell, cIdx) => (
                          <td
                            key={cIdx}
                            className={cn(
                              "max-w-[280px] truncate px-3 py-1.5",
                              rIdx === 0
                                ? "font-medium text-[var(--ink-primary)]"
                                : "text-[var(--ink-secondary)]",
                            )}
                            style={{
                              background: rIdx === 0 ? "var(--bg-subtle)" : "var(--bg-canvas)",
                              borderRight: "0.5px solid var(--edge-hairline)",
                              borderBottom: "0.5px solid var(--edge-hairline)",
                            }}
                            title={cell}
                          >
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : previewKind === "json" || previewKind === "code" || previewKind === "csv" ? (
              <pre className="font-mono-code m-0 flex-1 overflow-auto p-5 text-[12px] leading-[1.65] whitespace-pre-wrap break-words text-[var(--ink-primary)]">
                {previewKind === "json" ? (formattedJson ?? textContent ?? "") : (textContent ?? "")}
              </pre>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                <div
                  className="flex h-12 w-12 items-center justify-center rounded-[14px]"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <File size={22} className="text-[var(--ink-secondary)]" />
                </div>
                <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {resolvedName}
                </div>
                <div className="text-[12px] text-[var(--ink-tertiary)]">
                  {resolvedMime}
                  {resolvedSize > 0 ? ` · ${formatFileSize(resolvedSize)}` : ""}
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  {downloadHref ? (
                    <button
                      type="button"
                      onClick={() => void handleDownload()}
                      className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-full border-0 px-3.5 text-[12px] font-medium cursor-pointer"
                      style={{
                        background: "var(--ink-primary)",
                        color: "var(--bg-canvas)",
                      }}
                    >
                      <Download size={12.5} />
                      <span>下载文件</span>
                    </button>
                  ) : null}
                  {canNativeShare ? (
                    <button
                      type="button"
                      onClick={(e) => void handleNativeShare(e)}
                      className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-full px-3.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{
                        background: "transparent",
                        border: "0.5px solid var(--edge-strong)",
                      }}
                    >
                      <Share size={12.5} />
                      <span>系统分享</span>
                    </button>
                  ) : null}
                  {canCopyFile ? (
                    <button
                      type="button"
                      onClick={() => void handleCopyFile()}
                      className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-full px-3.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{
                        background: "transparent",
                        border: "0.5px solid var(--edge-strong)",
                      }}
                    >
                      {copiedFile ? <Check size={12.5} /> : <Copy size={12.5} />}
                      <span>{copiedFile ? "已复制文件" : "复制文件"}</span>
                    </button>
                  ) : null}
                  {canReveal ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (resolvedLocalPath) {
                          void window.threePace?.revealInFinder(resolvedLocalPath);
                        }
                      }}
                      className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-full px-3.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{
                        background: "transparent",
                        border: "0.5px solid var(--edge-strong)",
                      }}
                    >
                      <FolderOpen size={12.5} />
                      <span>在访达中显示</span>
                    </button>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <ForwardMessageModal
        target={forwardTarget}
        currentThreadId={target.sourceThreadId}
        onClose={() => setForwardTarget(null)}
        onForwarded={(destTitle) => showToast(`已转发至「${destTitle}」`)}
      />
    </>,
    document.body,
  );
}
