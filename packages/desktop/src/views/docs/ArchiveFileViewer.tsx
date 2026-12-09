import type { DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { desktopApi, type DocArchiveEntry } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  formatPdfBytes,
  getDocFileExtension,
  isZipFileDoc,
  resolveDocAssetUrl,
  type DocItemWithFile,
} from "./docTemplates.ts";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"]);
const VIDEO_EXTS = new Set(["mp4", "mov", "webm", "m4v", "ogv"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "ogg", "aac", "flac"]);
const OFFICE_HTML_PREVIEW_EXTS = new Set(["docx", "doc", "rtf", "odt", "pptx"]);
const TEXT_EXTS = new Set([
  "md",
  "markdown",
  "txt",
  "json",
  "csv",
  "tsv",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "py",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "yml",
  "yaml",
  "xml",
  "sql",
  "sh",
  "bash",
  "zsh",
  "toml",
  "ini",
  "log",
  "env",
  "go",
  "rs",
  "java",
  "c",
  "cpp",
  "h",
  "hpp",
  "swift",
  "kt",
  "rb",
  "php",
]);
const SPREADSHEET_EXTS = new Set(["xlsx", "xls", "csv", "tsv", "numbers"]);
const CODE_EXTS = new Set([
  "js",
  "jsx",
  "ts",
  "tsx",
  "py",
  "html",
  "htm",
  "css",
  "scss",
  "json",
  "yml",
  "yaml",
  "xml",
  "sql",
  "sh",
  "go",
  "rs",
  "java",
  "c",
  "cpp",
  "swift",
  "kt",
]);

type PreviewKind = "image" | "pdf" | "text" | "binary";

function getPreviewKind(path: string): PreviewKind {
  const ext = getDocFileExtension(path);
  if (IMAGE_EXTS.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (TEXT_EXTS.has(ext)) return "text";
  return "binary";
}

function getFileIconComponent(fileName: string) {
  const ext = getDocFileExtension(fileName);
  if (ext === "zip" || ext === "tar" || ext === "gz" || ext === "rar" || ext === "7z") return FileArchive;
  if (IMAGE_EXTS.has(ext)) return FileImage;
  if (SPREADSHEET_EXTS.has(ext)) return FileSpreadsheet;
  if (CODE_EXTS.has(ext)) return FileCode2;
  if (ext === "pdf" || ext === "doc" || ext === "docx" || ext === "md" || ext === "txt") return FileText;
  return File;
}

interface ArchiveTreeNode {
  path: string;
  name: string;
  isDir: boolean;
  entry?: DocArchiveEntry;
  children: ArchiveTreeNode[];
}

function buildArchiveTree(entries: DocArchiveEntry[]): ArchiveTreeNode[] {
  const root: ArchiveTreeNode = { path: "", name: "", isDir: true, children: [] };
  const dirMap = new Map<string, ArchiveTreeNode>([["", root]]);

  const ensureDir = (dirPath: string): ArchiveTreeNode => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split("/").filter(Boolean);
    let currPath = "";
    let parent = root;
    for (const part of parts) {
      currPath = currPath ? `${currPath}/${part}` : part;
      let next = dirMap.get(currPath);
      if (!next) {
        next = { path: currPath, name: part, isDir: true, children: [] };
        dirMap.set(currPath, next);
        parent.children.push(next);
      }
      parent = next;
    }
    return parent;
  };

  for (const rawEntry of entries) {
    const cleanPath = rawEntry.path.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!cleanPath) continue;
    // Skip macOS metadata noise if present
    if (cleanPath === "__MACOSX" || cleanPath.startsWith("__MACOSX/")) continue;
    if (rawEntry.isDir) {
      const node = ensureDir(cleanPath);
      node.entry = rawEntry;
      continue;
    }
    const parts = cleanPath.split("/").filter(Boolean);
    const name = parts[parts.length - 1] ?? rawEntry.name;
    const parentPath = parts.slice(0, -1).join("/");
    const parent = ensureDir(parentPath);
    parent.children.push({
      path: cleanPath,
      name,
      isDir: false,
      entry: rawEntry,
      children: [],
    });
  }

  const sortNodes = (nodes: ArchiveTreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
    for (const n of nodes) {
      if (n.isDir) sortNodes(n.children);
    }
  };
  sortNodes(root.children);
  return root.children;
}

function triggerBrowserDownload(url: string, filename: string) {
  if (!url) return;
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export interface ArchiveFileViewerProps {
  doc: DocItem;
  readOnly?: boolean;
  onOpenShare?: () => void;
  onRenameTitle?: (nextTitle: string) => Promise<void> | void;
}

export function ArchiveFileViewer({
  doc,
  readOnly = false,
  onOpenShare,
  onRenameTitle,
}: ArchiveFileViewerProps) {
  const { refreshSnapshot } = useAppState();
  const fileDoc = doc as DocItemWithFile;
  const isZip = isZipFileDoc(doc);
  const rawFileUrl = resolveDocAssetUrl(fileDoc.fileUrl);
  const fileName = (fileDoc.fileName ?? "").trim() || doc.title || "未命名文件";
  const fileExt = getDocFileExtension(fileName);
  const fileSizeLabel = formatPdfBytes(fileDoc.fileSizeBytes);
  const HeaderIcon = getFileIconComponent(fileName);

  // Inline title rename state
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState(doc.title);
  const [savingTitle, setSavingTitle] = useState(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setTitleInput(doc.title);
    setEditingTitle(false);
  }, [doc.id, doc.title]);

  useEffect(() => {
    if (editingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [editingTitle]);

  const commitTitleRename = async () => {
    const trimmed = titleInput.trim();
    setEditingTitle(false);
    if (!trimmed || trimmed === doc.title || readOnly || savingTitle) {
      setTitleInput(doc.title);
      return;
    }
    setSavingTitle(true);
    try {
      if (onRenameTitle) {
        await onRenameTitle(trimmed);
      } else {
        const ok = await desktopApi.patchDoc(doc.id, { title: trimmed });
        if (ok) await refreshSnapshot();
      }
    } finally {
      setSavingTitle(false);
    }
  };

  // Zip archive listing state
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveEntries, setArchiveEntries] = useState<DocArchiveEntry[]>([]);
  const [archiveTotalFiles, setArchiveTotalFiles] = useState<number | null>(null);
  const [archiveTotalBytes, setArchiveTotalBytes] = useState<number | null>(null);
  const [archiveReloadKey, setArchiveReloadKey] = useState(0);
  const [entrySearch, setEntrySearch] = useState("");
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const [selectedEntryPath, setSelectedEntryPath] = useState<string | null>(null);

  // Office / rich document HTML preview state (.docx, .doc, .rtf, .odt, .pptx)
  const fileMimeLower = (fileDoc.fileMime ?? "").toLowerCase();
  const isOfficeHtmlPreview = !isZip && OFFICE_HTML_PREVIEW_EXTS.has(fileExt);
  const isVideoFile = !isZip && (VIDEO_EXTS.has(fileExt) || fileMimeLower.startsWith("video/"));
  const isAudioFile = !isZip && (AUDIO_EXTS.has(fileExt) || fileMimeLower.startsWith("audio/"));
  const isImageFile = !isZip && (IMAGE_EXTS.has(fileExt) || fileMimeLower.startsWith("image/"));
  const isPdfFile = !isZip && (fileExt === "pdf" || fileMimeLower === "application/pdf");
  const isStandaloneTextFile = !isZip && TEXT_EXTS.has(fileExt);

  const [officeHtmlPreview, setOfficeHtmlPreview] = useState<{
    loading: boolean;
    html: string | null;
    error: string | null;
  }>({ loading: false, html: null, error: null });

  const [standaloneTextPreview, setStandaloneTextPreview] = useState<{
    loading: boolean;
    content: string | null;
    error: string | null;
  }>({ loading: false, content: null, error: null });

  useEffect(() => {
    if (!isOfficeHtmlPreview) {
      setOfficeHtmlPreview({ loading: false, html: null, error: null });
      return;
    }
    let cancelled = false;
    setOfficeHtmlPreview({ loading: true, html: null, error: null });
    void desktopApi
      .fetchFilePreviewHtml({
        docId: doc.id,
        attachmentId: fileDoc.fileAttachmentId ?? undefined,
      })
      .then((res) => {
      if (cancelled) return;
      if (res.ok && res.html) {
        setOfficeHtmlPreview({ loading: false, html: res.html, error: null });
      } else {
        setOfficeHtmlPreview({
          loading: false,
          html: null,
          error: res.error ?? "暂时无法在线渲染此文档，可下载或在系统中打开查看。",
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [doc.id, isOfficeHtmlPreview]);

  useEffect(() => {
    if (!isStandaloneTextFile || !rawFileUrl) {
      setStandaloneTextPreview({ loading: false, content: null, error: null });
      return;
    }
    const controller = new AbortController();
    setStandaloneTextPreview({ loading: true, content: null, error: null });
    void fetch(rawFileUrl, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (controller.signal.aborted) return;
        const maxChars = 250_000;
        setStandaloneTextPreview({
          loading: false,
          content: text.length > maxChars ? `${text.slice(0, maxChars)}\n\n…（文件较大，已截断前 250,000 字符）` : text,
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setStandaloneTextPreview({
          loading: false,
          content: null,
          error: err instanceof Error ? err.message : "读取文本内容失败",
        });
      });
    return () => controller.abort();
  }, [doc.id, isStandaloneTextFile, rawFileUrl]);

  // Selected entry text preview state
  const [textPreview, setTextPreview] = useState<{
    path: string;
    loading: boolean;
    content: string | null;
    error: string | null;
  }>({ path: "", loading: false, content: null, error: null });
  const [copiedText, setCopiedText] = useState(false);

  useEffect(() => {
    if (!isZip) return;
    let cancelled = false;
    setArchiveLoading(true);
    setArchiveError(null);
    setArchiveEntries([]);
    setSelectedEntryPath(null);
    setCollapsedDirs(new Set());
    setEntrySearch("");

    void desktopApi.listDocArchive(doc.id).then((res) => {
      if (cancelled) return;
      setArchiveLoading(false);
      if (!res.ok) {
        setArchiveError(res.error ?? "无法解析压缩包内容");
        return;
      }
      const list = Array.isArray(res.entries) ? res.entries : [];
      setArchiveEntries(list);
      setArchiveTotalFiles(
        typeof res.totalFiles === "number"
          ? res.totalFiles
          : list.filter((e) => !e.isDir && !e.path.startsWith("__MACOSX/")).length,
      );
      setArchiveTotalBytes(typeof res.totalBytes === "number" ? res.totalBytes : null);

      // Auto-select first previewable file, or first file
      const validFiles = list.filter((e) => !e.isDir && !e.path.startsWith("__MACOSX/"));
      const firstPreviewable = validFiles.find((e) => getPreviewKind(e.path) !== "binary") ?? validFiles[0];
      if (firstPreviewable) {
        setSelectedEntryPath(firstPreviewable.path.replace(/^\/+/, ""));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [doc.id, isZip, archiveReloadKey]);

  const entryByCleanPath = useMemo(() => {
    const map = new Map<string, DocArchiveEntry>();
    for (const e of archiveEntries) {
      map.set(e.path.replace(/^\/+/, "").replace(/\/+$/, ""), e);
    }
    return map;
  }, [archiveEntries]);

  const selectedEntry = selectedEntryPath ? (entryByCleanPath.get(selectedEntryPath) ?? null) : null;
  const selectedPreviewKind: PreviewKind = selectedEntry ? getPreviewKind(selectedEntry.path) : "binary";
  const selectedEntryUrl = selectedEntry ? desktopApi.buildDocArchiveEntryUrl(doc.id, selectedEntry.path, false) : "";
  const selectedEntryDownloadUrl = selectedEntry
    ? desktopApi.buildDocArchiveEntryUrl(doc.id, selectedEntry.path, true)
    : "";

  // Fetch text content when a text/code entry is selected
  useEffect(() => {
    if (!selectedEntry || selectedPreviewKind !== "text" || !selectedEntryUrl) {
      setTextPreview({ path: "", loading: false, content: null, error: null });
      return;
    }
    const controller = new AbortController();
    const targetPath = selectedEntry.path;
    setTextPreview({ path: targetPath, loading: true, content: null, error: null });
    setCopiedText(false);

    void fetch(selectedEntryUrl, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (controller.signal.aborted) return;
        const maxChars = 250_000;
        const truncated = text.length > maxChars ? `${text.slice(0, maxChars)}\n\n…（文件较大，已截断前 250,000 字符，点击右上角「下载此文件」查看完整内容）` : text;
        setTextPreview({ path: targetPath, loading: false, content: truncated, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : "读取文本内容失败";
        setTextPreview({ path: targetPath, loading: false, content: null, error: msg });
      });

    return () => {
      controller.abort();
    };
  }, [selectedEntry?.path, selectedPreviewKind, selectedEntryUrl]);

  const archiveTree = useMemo(() => buildArchiveTree(archiveEntries), [archiveEntries]);

  const searchMatches = useMemo(() => {
    const q = entrySearch.trim().toLowerCase();
    if (!q) return null;
    return archiveEntries
      .filter((e) => !e.isDir && !e.path.startsWith("__MACOSX/"))
      .filter((e) => e.path.toLowerCase().includes(q) || e.name.toLowerCase().includes(q))
      .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }));
  }, [archiveEntries, entrySearch]);

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const handleDownloadOriginal = () => {
    if (!rawFileUrl) return;
    triggerBrowserDownload(rawFileUrl, fileName);
  };

  const handleOpenSystem = () => {
    if (!rawFileUrl) return;
    window.open(rawFileUrl, "_blank", "noopener,noreferrer");
  };

  const handleCopyTextPreview = async () => {
    if (!textPreview.content) return;
    try {
      await navigator.clipboard.writeText(textPreview.content);
      setCopiedText(true);
      window.setTimeout(() => setCopiedText(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const renderTreeNodes = (nodes: ArchiveTreeNode[], depth: number) => {
    return nodes.map((node) => {
      if (node.isDir) {
        const isCollapsed = collapsedDirs.has(node.path);
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => toggleDir(node.path)}
              className="flex w-full items-center gap-1.5 rounded-[7px] border-0 bg-transparent py-1.5 pr-2 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ paddingLeft: 8 + depth * 14 }}
            >
              {isCollapsed ? (
                <ChevronRight size={12} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
              ) : (
                <ChevronDown size={12} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
              )}
              {isCollapsed ? (
                <Folder size={13} strokeWidth={1.7} className="shrink-0" style={{ color: "var(--ink-secondary)" }} />
              ) : (
                <FolderOpen size={13} strokeWidth={1.7} className="shrink-0" style={{ color: "var(--ink-secondary)" }} />
              )}
              <span
                className="min-w-0 flex-1 truncate"
                style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}
                title={node.path}
              >
                {node.name}
              </span>
            </button>
            {!isCollapsed ? <div>{renderTreeNodes(node.children, depth + 1)}</div> : null}
          </div>
        );
      }

      const EntryIcon = getFileIconComponent(node.name);
      const isSelected = selectedEntryPath === node.path;
      const sizeStr = formatPdfBytes(node.entry?.size);
      return (
        <button
          key={node.path}
          type="button"
          onClick={() => setSelectedEntryPath(node.path)}
          className={cn(
            "flex w-full items-center gap-1.5 rounded-[7px] border-0 py-1.5 pr-2 text-left transition-colors cursor-pointer",
            isSelected ? "bg-[var(--bg-raised)]" : "bg-transparent hover:bg-[var(--bg-hover)]",
          )}
          style={{
            paddingLeft: 22 + depth * 14,
            boxShadow: isSelected ? "inset 0 0 0 0.5px var(--edge-hairline)" : undefined,
          }}
        >
          <EntryIcon
            size={13}
            strokeWidth={1.65}
            className="shrink-0"
            style={{ color: isSelected ? "var(--ink-primary)" : "var(--ink-tertiary)" }}
          />
          <span
            className="min-w-0 flex-1 truncate"
            style={{
              fontSize: 12,
              fontWeight: isSelected ? 550 : 420,
              color: isSelected ? "var(--ink-primary)" : "var(--ink-secondary)",
            }}
            title={node.path}
          >
            {node.name}
          </span>
          {sizeStr ? (
            <span className="tp-tabular shrink-0" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
              {sizeStr}
            </span>
          ) : null}
        </button>
      );
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Clean macOS hairline toolbar */}
      <div
        className="flex h-[42px] shrink-0 items-center justify-between gap-3 px-4"
        style={{
          background: "var(--bg-elevated)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-[5px] px-1.5 py-0.5 uppercase"
            style={{
              background: isZip ? "rgba(79, 70, 229, 0.09)" : "var(--bg-subtle)",
              color: isZip ? "#4338CA" : "var(--ink-secondary)",
              fontSize: 10.5,
              fontWeight: 650,
              letterSpacing: "0.03em",
            }}
          >
            <HeaderIcon size={11.5} strokeWidth={1.8} />
            <span>{fileExt ? `.${fileExt}` : "FILE"}</span>
          </span>

          {editingTitle && !readOnly ? (
            <input
              ref={titleInputRef}
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              onBlur={() => void commitTitleRename()}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void commitTitleRename();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setTitleInput(doc.title);
                  setEditingTitle(false);
                }
              }}
              className="h-6 min-w-[120px] max-w-[300px] rounded-[6px] px-2 outline-none"
              style={{
                fontSize: 13,
                fontWeight: 550,
                color: "var(--ink-primary)",
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-strong)",
              }}
            />
          ) : (
            <div className="group/title flex min-w-0 items-center gap-1">
              <span
                className={cn(
                  "truncate rounded-[5px] px-1 py-0.5",
                  !readOnly && "cursor-text hover:bg-[var(--bg-subtle)]",
                )}
                style={{ fontSize: 13, fontWeight: 550, color: "var(--ink-primary)" }}
                title={!readOnly ? `${doc.title}（双击重命名）` : doc.title}
                onDoubleClick={() => {
                  if (!readOnly) setEditingTitle(true);
                }}
              >
                {doc.title}
              </span>
              {!readOnly ? (
                <button
                  type="button"
                  title="重命名"
                  aria-label="重命名文档"
                  onClick={() => setEditingTitle(true)}
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border-0 bg-transparent opacity-0 transition-opacity group-hover/title:opacity-100 hover:bg-[var(--bg-subtle)] cursor-pointer"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <Pencil size={11} strokeWidth={1.7} />
                </button>
              ) : null}
            </div>
          )}

          {fileSizeLabel ? (
            <span
              className="tp-tabular shrink-0 rounded-full px-2 py-0.5"
              style={{
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 11,
                fontWeight: 450,
                color: "var(--ink-tertiary)",
              }}
            >
              {fileSizeLabel}
            </span>
          ) : null}

          {isZip && archiveTotalFiles !== null ? (
            <span
              className="tp-tabular shrink-0 rounded-full px-2 py-0.5"
              style={{
                background: "var(--bg-subtle)",
                fontSize: 11,
                fontWeight: 450,
                color: "var(--ink-secondary)",
              }}
            >
              {archiveTotalFiles} 个文件
              {archiveTotalBytes ? ` · 解压 ${formatPdfBytes(archiveTotalBytes)}` : ""}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={!rawFileUrl}
            onClick={handleDownloadOriginal}
            className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              border: "0.5px solid var(--edge-hairline)",
              fontSize: 12,
              fontWeight: 500,
              color: "var(--ink-primary)",
            }}
          >
            <Download size={13} strokeWidth={1.7} />
            <span>下载原文件</span>
          </button>

          {onOpenShare && !readOnly ? (
            <button
              type="button"
              onClick={onOpenShare}
              className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
              style={{
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                fontWeight: 450,
                color: "var(--ink-secondary)",
              }}
            >
              {doc.visibility === "shared" ? (
                <Globe size={13} strokeWidth={1.7} />
              ) : (
                <Share2 size={13} strokeWidth={1.7} />
              )}
              <span>共享</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Main Content */}
      {isZip ? (
        archiveLoading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5">
            <Loader2 size={20} className="animate-spin" style={{ color: "var(--ink-tertiary)" }} />
            <div style={{ fontSize: 13, color: "var(--ink-secondary)" }}>正在解析压缩包目录…</div>
          </div>
        ) : archiveError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <div
              className="flex h-12 w-12 items-center justify-center rounded-[14px]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                color: "var(--ink-tertiary)",
              }}
            >
              <FileArchive size={22} strokeWidth={1.55} />
            </div>
            <div style={{ fontSize: 14, fontWeight: 550, color: "var(--ink-primary)" }}>
              暂时无法展开压缩包
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-tertiary)", maxWidth: 360, lineHeight: 1.55 }}>
              {archiveError}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setArchiveReloadKey((k) => k + 1)}
                className="tp-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] px-3"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  color: "var(--ink-primary)",
                }}
              >
                <RefreshCw size={12.5} />
                <span>重新加载</span>
              </button>
              {rawFileUrl ? (
                <button
                  type="button"
                  onClick={handleDownloadOriginal}
                  className="tp-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border-0 px-3"
                  style={{
                    background: "var(--ink-primary)",
                    color: "var(--bg-canvas)",
                    fontSize: 12,
                    fontWeight: 500,
                  }}
                >
                  <Download size={12.5} />
                  <span>下载原文件</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Left pane: searchable file tree */}
            <aside
              className="flex w-[280px] shrink-0 flex-col overflow-hidden"
              style={{
                background: "var(--bg-elevated)",
                borderRight: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="shrink-0 p-2.5" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
                <div
                  className="flex h-[30px] items-center gap-1.5 rounded-[8px] px-2.5"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Search size={12.5} style={{ color: "var(--ink-muted)" }} />
                  <input
                    value={entrySearch}
                    onChange={(e) => setEntrySearch(e.target.value)}
                    placeholder="搜索压缩包内文件…"
                    className="min-w-0 flex-1 border-0 bg-transparent outline-none"
                    style={{ fontSize: 12, color: "var(--ink-primary)" }}
                  />
                  {entrySearch ? (
                    <button
                      type="button"
                      onClick={() => setEntrySearch("")}
                      className="inline-flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent p-0 cursor-pointer"
                      style={{ color: "var(--ink-muted)" }}
                    >
                      <X size={11} />
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-1.5">
                {searchMatches !== null ? (
                  searchMatches.length === 0 ? (
                    <div className="px-3 py-8 text-center" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                      没有匹配「{entrySearch}」的文件
                    </div>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      {searchMatches.map((entry) => {
                        const cleanPath = entry.path.replace(/^\/+/, "");
                        const EntryIcon = getFileIconComponent(entry.name);
                        const isSelected = selectedEntryPath === cleanPath;
                        const parentDir = cleanPath.includes("/") ? cleanPath.slice(0, cleanPath.lastIndexOf("/")) : "";
                        return (
                          <button
                            key={cleanPath}
                            type="button"
                            onClick={() => setSelectedEntryPath(cleanPath)}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-[7px] border-0 px-2 py-1.5 text-left transition-colors cursor-pointer",
                              isSelected ? "bg-[var(--bg-raised)]" : "bg-transparent hover:bg-[var(--bg-hover)]",
                            )}
                          >
                            <EntryIcon size={13} strokeWidth={1.65} className="shrink-0" style={{ color: "var(--ink-tertiary)" }} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate" style={{ fontSize: 12, fontWeight: isSelected ? 550 : 450, color: "var(--ink-primary)" }}>
                                {entry.name}
                              </div>
                              {parentDir ? (
                                <div className="truncate" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                                  {parentDir}
                                </div>
                              ) : null}
                            </div>
                            <span className="tp-tabular shrink-0" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                              {formatPdfBytes(entry.size)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )
                ) : archiveTree.length === 0 ? (
                  <div className="px-3 py-8 text-center" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                    压缩包内暂无文件
                  </div>
                ) : (
                  <div className="flex flex-col gap-0.5">{renderTreeNodes(archiveTree, 0)}</div>
                )}
              </div>
            </aside>

            {/* Right pane: inline entry preview */}
            <section className="flex min-w-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-subtle)" }}>
              {selectedEntry ? (
                <>
                  <div
                    className="flex h-[38px] shrink-0 items-center justify-between gap-3 px-4"
                    style={{
                      background: "var(--bg-canvas)",
                      borderBottom: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="font-mono-code truncate"
                        style={{ fontSize: 12, color: "var(--ink-primary)" }}
                        title={selectedEntry.path}
                      >
                        {selectedEntry.path}
                      </span>
                      {selectedEntry.size > 0 ? (
                        <span className="tp-tabular shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                          {formatPdfBytes(selectedEntry.size)}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {selectedPreviewKind === "text" && textPreview.content !== null ? (
                        <button
                          type="button"
                          onClick={() => void handleCopyTextPreview()}
                          className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2 transition-colors hover:bg-[var(--bg-subtle)]"
                          style={{
                            border: "0.5px solid var(--edge-hairline)",
                            fontSize: 11.5,
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {copiedText ? <Check size={12} /> : <Copy size={12} />}
                          <span>{copiedText ? "已复制" : "复制内容"}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => triggerBrowserDownload(selectedEntryDownloadUrl, selectedEntry.name)}
                        className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 11.5,
                          fontWeight: 500,
                          color: "var(--ink-primary)",
                        }}
                      >
                        <Download size={12} strokeWidth={1.7} />
                        <span>下载此文件</span>
                      </button>
                    </div>
                  </div>

                  {selectedPreviewKind === "image" ? (
                    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
                      <img
                        src={selectedEntryUrl}
                        alt={selectedEntry.name}
                        className="max-h-full max-w-full rounded-[10px] object-contain"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          boxShadow: "var(--shadow-sm)",
                        }}
                      />
                    </div>
                  ) : selectedPreviewKind === "pdf" ? (
                    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                      <iframe
                        src={selectedEntryUrl}
                        title={selectedEntry.name}
                        className="h-full w-full flex-1 border-0"
                        style={{ background: "var(--bg-subtle)" }}
                      />
                    </div>
                  ) : selectedPreviewKind === "text" ? (
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
                      {textPreview.loading ? (
                        <div className="flex flex-1 items-center justify-center gap-2" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                          <Loader2 size={15} className="animate-spin" />
                          <span>正在读取文件内容…</span>
                        </div>
                      ) : textPreview.error ? (
                        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                          <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                            无法预览文本内容
                          </div>
                          <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>{textPreview.error}</div>
                        </div>
                      ) : (
                        <pre
                          className="font-mono-code m-0 flex-1 overflow-auto p-5 whitespace-pre-wrap break-words"
                          style={{
                            fontSize: 12.5,
                            lineHeight: 1.65,
                            color: "var(--ink-primary)",
                            tabSize: 2,
                          }}
                        >
                          {textPreview.content ?? ""}
                        </pre>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-1 items-center justify-center p-6">
                      <div
                        className="flex w-full max-w-[360px] flex-col items-center gap-3 rounded-[16px] p-6 text-center"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          boxShadow: "var(--shadow-xs)",
                        }}
                      >
                        <div
                          className="flex h-12 w-12 items-center justify-center rounded-[12px]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {(() => {
                            const BinIcon = getFileIconComponent(selectedEntry.name);
                            return <BinIcon size={22} strokeWidth={1.6} />;
                          })()}
                        </div>
                        <div className="w-full">
                          <div className="truncate" style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }} title={selectedEntry.name}>
                            {selectedEntry.name}
                          </div>
                          <div className="tp-tabular mt-1" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                            {formatPdfBytes(selectedEntry.size) || "未知大小"} · 二进制文件暂不支持在线预览
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => triggerBrowserDownload(selectedEntryDownloadUrl, selectedEntry.name)}
                          className="tp-press mt-1 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border-0 px-4"
                          style={{
                            background: "var(--ink-primary)",
                            color: "var(--bg-canvas)",
                            fontSize: 12.5,
                            fontWeight: 500,
                          }}
                        >
                          <Download size={13.5} strokeWidth={1.7} />
                          <span>下载此文件</span>
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
                  <FileArchive size={24} strokeWidth={1.5} style={{ color: "var(--ink-muted)" }} />
                  <div style={{ fontSize: 13, color: "var(--ink-tertiary)" }}>在左侧选择压缩包内的文件进行预览</div>
                </div>
              )}
            </section>
          </div>
        )
      ) : isOfficeHtmlPreview ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-subtle)" }}>
          {officeHtmlPreview.loading ? (
            <div className="flex flex-1 items-center justify-center gap-2" style={{ fontSize: 13, color: "var(--ink-tertiary)" }}>
              <Loader2 size={16} className="animate-spin" />
              <span>正在转换并渲染文档预览…</span>
            </div>
          ) : officeHtmlPreview.html ? (
            <div className="flex min-h-0 flex-1 flex-col items-center overflow-hidden p-5">
              <div
                className="flex h-full w-full max-w-[920px] flex-col overflow-hidden rounded-[14px] bg-white"
                style={{
                  border: "0.5px solid var(--edge-hairline)",
                  boxShadow: "var(--shadow-sm)",
                }}
              >
                <iframe
                  title={fileName}
                  sandbox="allow-same-origin"
                  srcDoc={`<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:32px 40px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB",sans-serif;font-size:14.5px;line-height:1.7;color:#111827;background:#ffffff;word-break:break-word;}img{max-width:100%;height:auto;}table{border-collapse:collapse;width:100%;margin:12px 0;}th,td{border:1px solid #e5e7eb;padding:6px 10px;text-align:left;}h1,h2,h3,h4{color:#0f172a;margin-top:1.25em;}</style></head><body>${officeHtmlPreview.html}</body></html>`}
                  className="h-full w-full flex-1 border-0 bg-white"
                />
              </div>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center p-8">
              <div
                className="flex w-full max-w-[420px] flex-col items-center gap-3.5 rounded-[20px] p-7 text-center"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  boxShadow: "var(--shadow-sm)",
                }}
              >
                <HeaderIcon size={28} strokeWidth={1.55} style={{ color: "var(--ink-secondary)" }} />
                <div style={{ fontSize: 14.5, fontWeight: 600, color: "var(--ink-primary)" }}>{fileName}</div>
                <div style={{ fontSize: 12.5, color: "var(--ink-tertiary)", lineHeight: 1.6 }}>
                  {officeHtmlPreview.error || "暂时无法在线预览该文档"}
                </div>
                <div className="mt-1 flex w-full items-center justify-center gap-2.5">
                  <button
                    type="button"
                    disabled={!rawFileUrl}
                    onClick={handleDownloadOriginal}
                    className="tp-press inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border-0 px-4 disabled:opacity-45"
                    style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)", fontSize: 12.5, fontWeight: 550 }}
                  >
                    <Download size={14} strokeWidth={1.75} />
                    <span>下载文件</span>
                  </button>
                  <button
                    type="button"
                    disabled={!rawFileUrl}
                    onClick={handleOpenSystem}
                    className="tp-press inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] bg-transparent px-4 hover:bg-[var(--bg-subtle)] disabled:opacity-45"
                    style={{ border: "0.5px solid var(--edge-hairline)", color: "var(--ink-primary)", fontSize: 12.5, fontWeight: 500 }}
                  >
                    <ExternalLink size={14} strokeWidth={1.7} />
                    <span>系统打开</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : isVideoFile && rawFileUrl ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto p-6" style={{ background: "var(--bg-subtle)" }}>
          <video
            controls
            src={rawFileUrl}
            className="max-h-full max-w-full rounded-[14px] bg-black"
            style={{ boxShadow: "var(--shadow-sm)", border: "0.5px solid var(--edge-hairline)" }}
          />
        </div>
      ) : isAudioFile && rawFileUrl ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-8" style={{ background: "var(--bg-subtle)" }}>
          <div
            className="flex w-full max-w-[460px] flex-col items-center gap-4 rounded-[20px] p-7 text-center"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "var(--shadow-sm)",
            }}
          >
            <div
              className="flex h-14 w-14 items-center justify-center rounded-[16px]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                color: "var(--ink-primary)",
              }}
            >
              <HeaderIcon size={26} strokeWidth={1.55} />
            </div>
            <div className="w-full min-w-0">
              <div className="truncate" style={{ fontSize: 15, fontWeight: 600, color: "var(--ink-primary)" }}>
                {fileName}
              </div>
              <div className="tp-tabular mt-1" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                {fileSizeLabel || "音频文件"}
              </div>
            </div>
            <audio controls src={rawFileUrl} className="w-full" />
          </div>
        </div>
      ) : isPdfFile && rawFileUrl ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-subtle)" }}>
          <iframe
            src={rawFileUrl}
            title={fileName}
            className="h-full w-full flex-1 border-0"
            style={{ background: "var(--bg-subtle)" }}
          />
        </div>
      ) : isImageFile && rawFileUrl ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6" style={{ background: "var(--bg-subtle)" }}>
          <img
            src={rawFileUrl}
            alt={fileName}
            className="max-h-full max-w-full rounded-[12px] object-contain"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "var(--shadow-sm)",
            }}
          />
        </div>
      ) : isStandaloneTextFile && rawFileUrl ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
          {standaloneTextPreview.loading ? (
            <div className="flex flex-1 items-center justify-center gap-2" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
              <Loader2 size={15} className="animate-spin" />
              <span>正在读取文件内容…</span>
            </div>
          ) : standaloneTextPreview.error ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>无法预览文本内容</div>
              <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>{standaloneTextPreview.error}</div>
            </div>
          ) : (
            <pre
              className="font-mono-code m-0 flex-1 overflow-auto p-6 whitespace-pre-wrap break-words"
              style={{ fontSize: 12.5, lineHeight: 1.65, color: "var(--ink-primary)", tabSize: 2 }}
            >
              {standaloneTextPreview.content ?? ""}
            </pre>
          )}
        </div>
      ) : (
        /* General non-zip file centered card */
        <div className="flex flex-1 items-center justify-center overflow-y-auto p-8" style={{ background: "var(--bg-subtle)" }}>
          <div
            className="flex w-full max-w-[420px] flex-col items-center gap-4 rounded-[20px] p-7 text-center"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "var(--shadow-sm)",
            }}
          >
            {IMAGE_EXTS.has(fileExt) && rawFileUrl ? (
              <div
                className="flex max-h-[220px] w-full items-center justify-center overflow-hidden rounded-[12px] p-2"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <img src={rawFileUrl} alt={fileName} className="max-h-[200px] max-w-full rounded-[8px] object-contain" />
              </div>
            ) : (
              <div
                className="flex h-14 w-14 items-center justify-center rounded-[16px]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-primary)",
                }}
              >
                <HeaderIcon size={26} strokeWidth={1.55} />
              </div>
            )}

            <div className="w-full min-w-0">
              <div className="flex items-center justify-center gap-1.5">
                {fileExt ? (
                  <span
                    className="inline-flex shrink-0 items-center rounded-[5px] px-1.5 py-[1px] uppercase"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 10,
                      fontWeight: 650,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    .{fileExt}
                  </span>
                ) : null}
                <span
                  className="truncate"
                  style={{ fontSize: 15, fontWeight: 600, color: "var(--ink-primary)" }}
                  title={fileName}
                >
                  {fileName}
                </span>
              </div>
              <div className="tp-tabular mt-1.5 flex items-center justify-center gap-2" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                <span>{fileSizeLabel || "大小未知"}</span>
                {fileDoc.fileMime ? (
                  <>
                    <span>·</span>
                    <span className="truncate max-w-[200px]">{fileDoc.fileMime}</span>
                  </>
                ) : null}
              </div>
            </div>

            <div className="mt-1 flex w-full items-center justify-center gap-2.5">
              <button
                type="button"
                disabled={!rawFileUrl}
                onClick={handleDownloadOriginal}
                className="tp-press inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border-0 px-4 disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  background: "var(--ink-primary)",
                  color: "var(--bg-canvas)",
                  fontSize: 12.5,
                  fontWeight: 550,
                }}
              >
                <Download size={14} strokeWidth={1.75} />
                <span>下载文件</span>
              </button>
              <button
                type="button"
                disabled={!rawFileUrl}
                onClick={handleOpenSystem}
                className="tp-press inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] bg-transparent px-4 transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-primary)",
                  fontSize: 12.5,
                  fontWeight: 500,
                }}
              >
                <ExternalLink size={14} strokeWidth={1.7} />
                <span>系统打开</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
