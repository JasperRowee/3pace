import type { DocItem, DocKind, MountedFolder } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clapperboard,
  ClipboardCopy,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  FolderGit2,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Loader2,
  MoreHorizontal,
  PenTool,
  Pencil,
  Plus,
  Presentation,
  Search,
  Shapes,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import { ShareAccessModal } from "../../components/ShareAccessModal.tsx";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { isDocSharedWithMe } from "./DocsLeftTree.tsx";
import { newDesignContent } from "./design/newDesignScene.ts";
import { type DocCardPreviewData, FileCardPreviewSurface } from "./FileCardPreviewSurface.tsx";
import {
  getDefaultDocCreatePayload,
  getDocFileExtension,
  isFolderDoc,
  readFileAsBase64,
  resolveDocAssetUrl,
} from "./docTemplates.ts";

/* -------------------------------------------------------------------------- */
/* Types & Helpers                                                            */
/* -------------------------------------------------------------------------- */

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

type ExtendedDoc = DocItem & {
  fileUrl?: string | null;
  fileName?: string | null;
  fileSizeBytes?: number | null;
  fileMime?: string | null;
  pdfUrl?: string | null;
  pdfFileName?: string | null;
  pdfSizeBytes?: number | null;
  category?: string | null;
  deletedAt?: number | null;
};

type KindScope = "all" | "folder" | "file";
type FileTypeFilter = "all" | "docs" | "ui-present" | "board" | "code" | "media";
type SortBy = "updated" | "name" | "size";

export interface FilesHubShellProps {
  initialFolderId?: string | null;
  requestedFolderId?: string | null;
  onClearRequestedFolderId?: () => void;
  onFolderChange?: (folderId: string | null) => void;
  onOpenDoc: (doc: DocItem) => void;
  onOpenMountedFolder: (folder: MountedFolder) => void;
}

interface CreateActionTile {
  id: string;
  kind: DocKind;
  title: string;
  sub: string;
  bg: string;
  iconColor: string;
  icon: typeof FileText;
}

const CREATE_TILES: CreateActionTile[] = [
  {
    id: "doc",
    kind: "doc",
    title: "文档",
    sub: "文字 · 表格 · PDF 多页合一",
    bg: "linear-gradient(135deg, #F5F6F8 0%, #EBEDF2 100%)",
    iconColor: "#18181B",
    icon: FileText,
  },
  {
    id: "slide",
    kind: "slide",
    title: "演示与 UI",
    sub: "PPT 幻灯片 · Figma 多画板",
    bg: "linear-gradient(135deg, #FFF7ED 0%, #FFEDD5 100%)",
    iconColor: "#D97706",
    icon: Presentation,
  },
  {
    id: "board",
    kind: "board",
    title: "画板",
    sub: "矢量路径 · 锚点编辑 · 组件库",
    bg: "linear-gradient(135deg, #ECFDF5 0%, #D5F5E7 100%)",
    iconColor: "#059669",
    icon: Shapes,
  },
  {
    id: "code",
    kind: "code",
    title: "代码",
    sub: "IDE · 终端 · 工程预览",
    bg: "linear-gradient(135deg, #232429 0%, #141518 100%)",
    iconColor: "#FAFAFA",
    icon: Code2,
  },
  {
    id: "media",
    kind: "media",
    title: "媒体",
    sub: "素材库 · 图片/视频编辑 · AI 导演",
    bg: "linear-gradient(135deg, #FDF2F8 0%, #F9DFEE 100%)",
    iconColor: "#BE185D",
    icon: Clapperboard,
  },
];

function inferUploadMime(file: File): string {
  if (file.type && file.type.trim()) return file.type;
  const ext = getDocFileExtension(file.name);
  switch (ext) {
    case "pdf":
      return "application/pdf";
    case "zip":
      return "application/zip";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case "csv":
      return "text/csv";
    case "md":
      return "text/markdown";
    case "txt":
      return "text/plain";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

function stripFileExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0) return trimmed || "未命名文件";
  return trimmed.slice(0, dot) || trimmed;
}

function isImageDoc(doc: ExtendedDoc): boolean {
  const mime = (doc.fileMime || "").toLowerCase();
  const name = (doc.fileName || doc.title || "").toLowerCase();
  return mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg|heic)$/i.test(name);
}

function getFileSize(doc: ExtendedDoc): number {
  return doc.pdfSizeBytes || doc.fileSizeBytes || (doc.content ? doc.content.length : 0);
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRelativeDate(ts?: number): string {
  if (!ts) return "";
  const diff = Date.now() - ts;
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const days = Math.floor(diff / 86_400_000);
  if (days <= 7) return `${days} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function getKindMeta(doc: ExtendedDoc): { label: string; dot: string } {
  if (doc.kind === "pdf") return { label: "PDF", dot: "#DC2626" };
  if (doc.kind === "pdf_template") return { label: "PDF 模板", dot: "#DC2626" };
  if (isImageDoc(doc)) return { label: "图片", dot: "#7C3AED" };
  if (doc.kind === "sheet") return { label: "表格", dot: "#059669" };
  if (doc.kind === "slide") return { label: "PPT", dot: "#D97706" };
  if (doc.kind === "design") return { label: "UI", dot: "#4F46E5" };
  if (doc.kind === "board") return { label: "画板", dot: "#059669" };
  if (doc.kind === "code") return { label: "代码", dot: "#18181B" };
  if (doc.kind === "media") return { label: "媒体", dot: "#BE185D" };
  const ext = (doc.fileName || "").split(".").pop()?.toUpperCase();
  if (ext && ext.length <= 5 && ext !== (doc.fileName || "").toUpperCase()) {
    return { label: ext, dot: "#52525B" };
  }
  return { label: "文档", dot: "#52525B" };
}

function matchesTypeFilter(doc: ExtendedDoc, filter: FileTypeFilter): boolean {
  if (filter === "all") return true;
  if (filter === "docs") {
    return (
      doc.kind === "doc" ||
      doc.kind === "sheet" ||
      doc.kind === "pdf" ||
      doc.kind === "pdf_template" ||
      (doc.kind === "file" && !isImageDoc(doc))
    );
  }
  if (filter === "ui-present") return doc.kind === "slide" || doc.kind === "design";
  if (filter === "board") return doc.kind === "board";
  if (filter === "code") return doc.kind === "code";
  if (filter === "media") return doc.kind === "media" || isImageDoc(doc);
  return true;
}

function extractTextSnippet(content?: string): string {
  if (!content) return "";
  const trimmed = content.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed.title === "string") return parsed.title;
      return "";
    } catch {
      return "";
    }
  }
  return trimmed.replace(/[#*`>_]/g, "").replace(/\s+/g, " ").slice(0, 120);
}

/* -------------------------------------------------------------------------- */
/* Sculptural Neutral Folder & Crisp Editorial File Cards                     */
/* -------------------------------------------------------------------------- */

function SculpturalFolderCard({
  childrenDocs,
  isMounted,
  mountedPath,
}: {
  childrenDocs: ExtendedDoc[];
  isMounted?: boolean;
  mountedPath?: string;
}) {
  const count = childrenDocs.length;
  const hasPdf = childrenDocs.some((c) => c.kind === "pdf");
  const hasImg = childrenDocs.some((c) => isImageDoc(c));
  const hasSheet = childrenDocs.some((c) => c.kind === "sheet" || /\.xlsx?$/i.test(c.fileName || ""));
  const hasSub = childrenDocs.some((c) => c.kind === "folder");

  const typeHints: string[] = [];
  if (hasSub) typeHints.push("子目录");
  if (hasPdf) typeHints.push("PDF");
  if (hasImg) typeHints.push("图片");
  if (hasSheet) typeHints.push("表格");

  return (
    <div className="relative h-[136px] w-full pt-3">
      {/* Folder Back Shell + Top-Left Tab */}
      <div
        className="absolute top-0 left-0 h-[24px] w-[44%] rounded-t-[10px]"
        style={{ background: isMounted ? "#E2E5EE" : "#E8E9EE" }}
      />
      <div
        className="absolute inset-x-0 top-[12px] bottom-0 rounded-[16px] rounded-tl-[6px]"
        style={{
          background: isMounted
            ? "linear-gradient(180deg, #E7EAF3 0%, #DCE0EC 100%)"
            : "linear-gradient(180deg, #ECEEF2 0%, #E3E5EA 100%)",
        }}
      />

      {/* Peeking Crisp White Paper Sheets inside the folder pocket */}
      {(count > 0 || isMounted) && (
        <>
          <div
            className="absolute right-4 left-6 top-[16px] h-[54px] -rotate-[2deg] rounded-[9px] bg-white/85 transition-transform duration-300 ease-out group-hover:-translate-y-1.5 group-hover:-rotate-[3deg]"
            style={{ boxShadow: "0 2px 8px rgba(15, 23, 42, 0.05)" }}
          />
          <div
            className="absolute right-6 left-4 top-[20px] h-[54px] rotate-[1.4deg] rounded-[9px] bg-white p-2.5 transition-transform duration-300 ease-out group-hover:-translate-y-2.5 group-hover:rotate-[2deg]"
            style={{ boxShadow: "0 3px 10px rgba(15, 23, 42, 0.06)" }}
          >
            <div className="h-1 w-10 rounded-full bg-[#E4E4E7]" />
            <div className="mt-1.5 h-1 w-16 rounded-full bg-[#F4F4F5]" />
          </div>
        </>
      )}

      {/* Front Frosted Neutral Pocket */}
      <div
        className="absolute inset-x-0 top-[34px] bottom-0 flex flex-col justify-between rounded-[15px] px-4 py-3 transition-shadow duration-200 group-hover:shadow-[0_12px_28px_-10px_rgba(15,23,42,0.12)]"
        style={{
          background: "linear-gradient(180deg, #FBFBFD 0%, #F3F4F7 100%)",
          boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 1px 2px rgba(15, 23, 42, 0.05)",
        }}
      >
        <div className="flex items-center justify-between">
          {isMounted ? (
            <div className="flex items-center gap-1 text-[#4F46E5]">
              <FolderGit2 size={12} strokeWidth={2} />
              <span className="text-[10.5px] font-medium">本地代码</span>
            </div>
          ) : (
            <div className="flex items-center gap-1">
              {hasPdf && <span className="h-1.5 w-1.5 rounded-full bg-[#DC2626]/70" title="含 PDF" />}
              {hasImg && <span className="h-1.5 w-1.5 rounded-full bg-[#7C3AED]/70" title="含图片" />}
              {hasSheet && <span className="h-1.5 w-1.5 rounded-full bg-[#059669]/70" title="含表格" />}
              {!hasPdf && !hasImg && !hasSheet && (
                <span className="h-1.5 w-1.5 rounded-full bg-[#D4D4D8]" />
              )}
            </div>
          )}
          <span className="tp-tabular text-[11px] font-medium text-[#71717A]">
            {isMounted ? "IDE" : `${count} 项`}
          </span>
        </div>

        <div className="truncate text-[11px] text-[#A1A1AA]">
          {isMounted
            ? mountedPath || "已挂载本地目录"
            : count === 0
              ? "空文件夹"
              : typeHints.length > 0
                ? typeHints.join(" · ")
                : `${count} 份文件`}
        </div>
      </div>
    </div>
  );
}

function EditorialFileCardSurface({
  doc,
  preview,
}: {
  doc: ExtendedDoc;
  preview?: DocCardPreviewData | null;
}) {
  const meta = getKindMeta(doc);
  return (
    <FileCardPreviewSurface
      doc={doc}
      preview={preview}
      isImage={isImageDoc(doc)}
      metaLabel={meta.label}
      metaDot={meta.dot}
      sizeBytes={getFileSize(doc)}
      resolveAssetUrl={resolveDocAssetUrl}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Main Page                                                                  */
/* -------------------------------------------------------------------------- */

export function FilesHubShell({
  initialFolderId = null,
  requestedFolderId = null,
  onClearRequestedFolderId,
  onFolderChange,
  onOpenDoc,
  onOpenMountedFolder,
}: FilesHubShellProps) {
  const { snapshot, updateDocOptimistic, refreshSnapshot } = useAppState();

  const [kindScope, setKindScope] = useState<KindScope>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<FileTypeFilter>("all");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [sharedOnly, setSharedOnly] = useState<boolean>(false);
  const [pinnedOnly, setPinnedOnly] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<SortBy>("updated");
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(initialFolderId);
  const [search, setSearch] = useState("");
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<ExtendedDoc | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [previewsById, setPreviewsById] = useState<Record<string, DocCardPreviewData>>({});
  const fetchedPreviewRevRef = useRef<Map<string, number>>(new Map());

  // Action states
  const [uploading, setUploading] = useState(false);
  const [syncingMirror, setSyncingMirror] = useState(false);
  const [draggingFile, setDraggingFile] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "err"; text: string } | null>(null);
  const [cardMenuId, setCardMenuId] = useState<string | null>(null);
  const [categoryMenuDocId, setCategoryMenuDocId] = useState<string | null>(null);
  const [customCategoryDraft, setCustomCategoryDraft] = useState("");
  const [renamingDocId, setRenamingDocId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [moveDoc, setMoveDoc] = useState<ExtendedDoc | null>(null);
  const [shareDoc, setShareDoc] = useState<ExtendedDoc | null>(null);
  const [mountModalOpen, setMountModalOpen] = useState(false);
  const [mountPathDraft, setMountPathDraft] = useState("");
  const [mountNameDraft, setMountNameDraft] = useState("");
  const [mountBusy, setMountBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const addMenuRef = useRef<HTMLDivElement | null>(null);
  const filterPopoverRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);
  const materializedPathCacheRef = useRef<Map<string, string>>(new Map());
  const materializingInflightRef = useRef<Map<string, Promise<string | null>>>(new Map());

  const showNotice = useCallback((tone: "info" | "err", text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => {
      setNotice((curr) => (curr?.text === text ? null : curr));
    }, 3400);
  }, []);

  const prewarmDocPath = useCallback(async (docId: string): Promise<string | null> => {
    const cached = materializedPathCacheRef.current.get(docId);
    if (cached) return cached;
    const inflight = materializingInflightRef.current.get(docId);
    if (inflight) return inflight;

    const req = (async () => {
      try {
        const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/materialize-path`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          filePath?: string;
        } | null;
        if (res.ok && data?.ok && data.filePath) {
          materializedPathCacheRef.current.set(docId, data.filePath);
          return data.filePath;
        }
        return null;
      } catch {
        return null;
      } finally {
        materializingInflightRef.current.delete(docId);
      }
    })();

    materializingInflightRef.current.set(docId, req);
    return req;
  }, []);

  // Sync requested folder navigation from parent (e.g. returning from an editor or clicking a folder link)
  useEffect(() => {
    if (requestedFolderId !== null && requestedFolderId !== undefined) {
      setCurrentFolderId(requestedFolderId);
      onClearRequestedFolderId?.();
    }
  }, [requestedFolderId, onClearRequestedFolderId]);

  useEffect(() => {
    onFolderChange?.(currentFolderId);
  }, [currentFolderId, onFolderChange]);

  // Close menus on outside click or Escape
  useEffect(() => {
    if (!addMenuOpen && !filterPopoverOpen && !cardMenuId) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (addMenuOpen && addMenuRef.current && !addMenuRef.current.contains(target)) {
        setAddMenuOpen(false);
      }
      if (filterPopoverOpen && filterPopoverRef.current && !filterPopoverRef.current.contains(target)) {
        setFilterPopoverOpen(false);
      }
      if (cardMenuId) {
        const el = e.target as HTMLElement | null;
        if (!el?.closest("[data-card-menu-root]")) {
          setCardMenuId(null);
          setCategoryMenuDocId(null);
        }
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAddMenuOpen(false);
        setFilterPopoverOpen(false);
        setCardMenuId(null);
        setCategoryMenuDocId(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [addMenuOpen, filterPopoverOpen, cardMenuId]);

  const localNodeId =
    snapshot.me.irohNodeId ?? (snapshot.me as typeof snapshot.me & { nodeId?: string | null }).nodeId ?? null;

  const allDocs = useMemo<ExtendedDoc[]>(
    () => ((snapshot.docs ?? []) as ExtendedDoc[]).filter((d) => !d.deletedAt),
    [snapshot.docs],
  );

  const docById = useMemo(() => {
    const m = new Map<string, ExtendedDoc>();
    for (const d of allDocs) m.set(d.id, d);
    return m;
  }, [allDocs]);

  const childrenByParent = useMemo(() => {
    const m = new Map<string, ExtendedDoc[]>();
    for (const d of allDocs) {
      const pid = d.parentId || "__root__";
      const arr = m.get(pid);
      if (arr) arr.push(d);
      else m.set(pid, [d]);
    }
    for (const arr of m.values()) {
      arr.sort((a, b) => {
        if (a.kind === "folder" && b.kind !== "folder") return -1;
        if (a.kind !== "folder" && b.kind === "folder") return 1;
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
      });
    }
    return m;
  }, [allDocs]);

  const projectNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of snapshot.projects ?? []) m.set(p.id, p.name);
    return m;
  }, [snapshot.projects]);

  const activeProjects = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of allDocs) {
      if (d.projectId) counts.set(d.projectId, (counts.get(d.projectId) ?? 0) + 1);
    }
    return (snapshot.projects ?? [])
      .map((p) => ({ id: p.id, name: p.name, count: counts.get(p.id) ?? 0 }))
      .filter((p) => p.count > 0)
      .sort((a, b) => b.count - a.count);
  }, [allDocs, snapshot.projects]);

  const categoryStats = useMemo(() => {
    const counts = new Map<string, number>();
    let uncategorizedCount = 0;
    let totalFiles = 0;
    for (const d of allDocs) {
      if (d.kind === "folder") continue;
      totalFiles += 1;
      const cat = (d.category ?? "").trim();
      if (cat) {
        counts.set(cat, (counts.get(cat) ?? 0) + 1);
      } else {
        uncategorizedCount += 1;
      }
    }
    const items = Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));

    const allKnownNames = new Set<string>(items.map((i) => i.name));
    for (const saved of snapshot.docCategories ?? []) {
      const trimmed = saved.trim();
      if (trimmed) allKnownNames.add(trimmed);
    }

    return {
      items,
      uncategorizedCount,
      totalFiles,
      allCategoryNames: Array.from(allKnownNames),
    };
  }, [allDocs, snapshot.docCategories]);

  const breadcrumbs = useMemo(() => {
    const trail: ExtendedDoc[] = [];
    let cur = currentFolderId ? docById.get(currentFolderId) : undefined;
    let guard = 0;
    while (cur && guard++ < 8) {
      trail.unshift(cur);
      cur = cur.parentId ? docById.get(cur.parentId) : undefined;
    }
    return trail;
  }, [currentFolderId, docById]);

  const activeFilterCount =
    (typeFilter !== "all" ? 1 : 0) +
    (projectFilter !== "all" ? 1 : 0) +
    (sharedOnly ? 1 : 0) +
    (pinnedOnly ? 1 : 0) +
    (sortBy !== "updated" ? 1 : 0);

  // Live data for the 3-card Bot Collaboration Activity strip
  const botActivity = useMemo(() => {
    const bots = snapshot.bots ?? [];
    const primaryBot =
      (snapshot.me.assistantBotId
        ? bots.find((b) => b.id === snapshot.me.assistantBotId)
        : null) ??
      bots.find((b) => !b.isRemoteFriendBot) ??
      bots[0] ??
      null;

    const nonFolders = allDocs
      .filter((d) => d.kind !== "folder")
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const botDoc = nonFolders.find((d) => d.createdBy === "bot" || d.createdByBotId) ?? nonFolders[0] ?? null;
    const docBot =
      (botDoc?.createdByBotId ? bots.find((b) => b.id === botDoc.createdByBotId) : null) ?? primaryBot;

    const rootFolders = (childrenByParent.get("__root__") ?? []).filter((d) => d.kind === "folder");
    const reviewFolder =
      rootFolders.find((f) => (childrenByParent.get(f.id)?.length ?? 0) >= 7) ?? rootFolders[0] ?? null;
    const reviewFolderCount = reviewFolder ? childrenByParent.get(reviewFolder.id)?.length ?? 0 : 0;

    const now = Date.now();
    const recentCount = nonFolders.filter((d) => now - (d.updatedAt ?? 0) <= 7 * 86_400_000).length;
    const folderCount = allDocs.filter((d) => d.kind === "folder").length + (snapshot.mountedFolders?.length ?? 0);

    return {
      botDoc,
      docBot,
      reviewFolder,
      reviewFolderCount,
      recentCount: recentCount || nonFolders.length,
      totalFiles: nonFolders.length,
      folderCount,
    };
  }, [allDocs, childrenByParent, snapshot.bots, snapshot.me.assistantBotId, snapshot.mountedFolders]);

  const visibleMountedFolders = useMemo<MountedFolder[]>(() => {
    if (
      currentFolderId ||
      kindScope === "file" ||
      categoryFilter !== "all" ||
      sharedOnly ||
      pinnedOnly ||
      typeFilter !== "all"
    ) {
      return [];
    }
    const q = search.trim().toLowerCase();
    return (snapshot.mountedFolders ?? []).filter((f) => {
      if (projectFilter !== "all" && f.projectId !== projectFilter) return false;
      if (!q) return true;
      return f.name.toLowerCase().includes(q) || f.rootPath.toLowerCase().includes(q);
    });
  }, [
    snapshot.mountedFolders,
    currentFolderId,
    kindScope,
    categoryFilter,
    sharedOnly,
    pinnedOnly,
    typeFilter,
    projectFilter,
    search,
  ]);

  const visibleItems = useMemo<ExtendedDoc[]>(() => {
    const q = search.trim().toLowerCase();
    let pool: ExtendedDoc[];

    if (q) {
      pool = allDocs.filter((d) => {
        const proj = d.projectId ? projectNameById.get(d.projectId) || "" : "";
        return `${d.title} ${d.fileName || ""} ${d.pdfFileName || ""} ${d.category || ""} ${proj}`
          .toLowerCase()
          .includes(q);
      });
    } else if ((typeFilter !== "all" || categoryFilter !== "all") && !currentFolderId) {
      pool = allDocs.filter((d) => d.kind !== "folder" && matchesTypeFilter(d, typeFilter));
    } else if (currentFolderId) {
      pool = childrenByParent.get(currentFolderId) ?? [];
      if (typeFilter !== "all") {
        pool = pool.filter((d) => d.kind === "folder" || matchesTypeFilter(d, typeFilter));
      }
    } else {
      pool = childrenByParent.get("__root__") ?? [];
    }

    if (categoryFilter === "__uncategorized__") {
      pool = pool.filter((d) => d.kind !== "folder" && !(d.category ?? "").trim());
    } else if (categoryFilter !== "all") {
      pool = pool.filter((d) => d.kind !== "folder" && (d.category ?? "").trim() === categoryFilter);
    }

    if (kindScope === "folder") {
      pool = pool.filter((d) => d.kind === "folder");
    } else if (kindScope === "file") {
      pool = pool.filter((d) => d.kind !== "folder");
    }

    if (projectFilter !== "all") {
      pool = pool.filter((d) => d.projectId === projectFilter);
    }

    if (sharedOnly) {
      pool = pool.filter((d) => d.visibility === "shared" || (d.grants?.length ?? 0) > 0 || isDocSharedWithMe(d, localNodeId));
    }

    if (pinnedOnly) {
      pool = pool.filter((d) => Boolean(d.pinned));
    }

    return [...pool].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      if (sortBy === "name") {
        return (a.title || "").localeCompare(b.title || "", "zh-CN");
      }
      if (sortBy === "size") {
        const sa =
          a.kind === "folder" ? (childrenByParent.get(a.id)?.length ?? 0) * 1000 : getFileSize(a);
        const sb =
          b.kind === "folder" ? (childrenByParent.get(b.id)?.length ?? 0) * 1000 : getFileSize(b);
        return sb - sa;
      }
      if (a.kind === "folder" && b.kind !== "folder") return -1;
      if (a.kind !== "folder" && b.kind === "folder") return 1;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });
  }, [
    allDocs,
    childrenByParent,
    currentFolderId,
    typeFilter,
    categoryFilter,
    kindScope,
    projectFilter,
    sharedOnly,
    pinnedOnly,
    sortBy,
    search,
    projectNameById,
    localNodeId,
  ]);

  const allFoldersForMove = useMemo(() => {
    if (!moveDoc) return [] as Array<{ id: string; title: string; depth: number }>;
    const blocked = new Set<string>([moveDoc.id]);
    if (isFolderDoc(moveDoc)) {
      const queue = [moveDoc.id];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const child of childrenByParent.get(cur) ?? []) {
          if (isFolderDoc(child) && !blocked.has(child.id)) {
            blocked.add(child.id);
            queue.push(child.id);
          }
        }
      }
    }
    const out: Array<{ id: string; title: string; depth: number }> = [];
    const walk = (parentKey: string, depth: number) => {
      for (const child of childrenByParent.get(parentKey) ?? []) {
        if (!isFolderDoc(child) || blocked.has(child.id)) continue;
        out.push({ id: child.id, title: child.title, depth });
        walk(child.id, depth + 1);
      }
    };
    walk("__root__", 0);
    return out;
  }, [moveDoc, childrenByParent]);

  const currentFolder = currentFolderId ? docById.get(currentFolderId) ?? null : null;

  // Fetch real lightweight card previews for visible non-folder docs (bootstrap strips doc.content)
  useEffect(() => {
    const missingIds: string[] = [];
    for (const item of visibleItems) {
      if (item.kind === "folder") continue;
      if (item.kind === "pdf" || isImageDoc(item)) continue;
      const rev = item.updatedAt ?? 0;
      if (fetchedPreviewRevRef.current.get(item.id) === rev) continue;
      missingIds.push(item.id);
      if (missingIds.length >= 80) break;
    }
    if (missingIds.length === 0) return;

    for (const id of missingIds) {
      const item = docById.get(id);
      fetchedPreviewRevRef.current.set(id, item?.updatedAt ?? 0);
    }

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${API_ORIGIN}/api/docs/previews`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ docIds: missingIds }),
        });
        if (!res.ok) {
          for (const id of missingIds) fetchedPreviewRevRef.current.delete(id);
          return;
        }
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          previews?: Record<string, DocCardPreviewData>;
        } | null;
        if (!cancelled && data?.ok && data.previews) {
          setPreviewsById((prev) => ({ ...prev, ...data.previews }));
        }
      } catch {
        for (const id of missingIds) fetchedPreviewRevRef.current.delete(id);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visibleItems, docById]);

  const goParentFolder = () => {
    if (!currentFolderId) return;
    setCurrentFolderId(currentFolder?.parentId ?? null);
  };

  const exitToRoot = () => {
    setCurrentFolderId(null);
    setCategoryFilter("all");
    setTypeFilter("all");
    setKindScope("all");
    setProjectFilter("all");
    setSharedOnly(false);
    setPinnedOnly(false);
  };

  /* ------------------------------------------------------------------------ */
  /* Real Mutations                                                           */
  /* ------------------------------------------------------------------------ */

  const startInlineRename = (doc: ExtendedDoc) => {
    setCardMenuId(null);
    setRenamingDocId(doc.id);
    setRenameDraft(doc.title);
  };

  const commitInlineRename = async (doc: ExtendedDoc) => {
    const nextTitle = renameDraft.trim();
    setRenamingDocId(null);
    if (!nextTitle || nextTitle === doc.title) return;
    await updateDocOptimistic(doc.id, { title: nextTitle });
    void refreshSnapshot();
  };

  const handleCreateDoc = async (kind: DocKind) => {
    setAddMenuOpen(false);
    const activeProjectId = projectFilter !== "all" ? projectFilter : null;
    if (kind === "folder") {
      const created = await desktopApi.createDoc({
        title: "新建文件夹",
        kind: "folder",
        parentId: currentFolderId,
        projectId: activeProjectId,
        visibility: "private",
        content: "",
      });
      if (!created) {
        showNotice("err", "新建文件夹失败，请检查本机服务连接");
        return;
      }
      await refreshSnapshot();
      startInlineRename(created as ExtendedDoc);
      return;
    }

    const base = getDefaultDocCreatePayload(kind, undefined, activeProjectId);
    const payload = {
      ...base,
      ...(kind === "design" ? { content: newDesignContent() } : {}),
      parentId: currentFolderId,
    };
    const created = await desktopApi.createDoc(payload);
    if (!created) {
      showNotice("err", "创建文件失败，请检查本机服务连接");
      return;
    }
    onOpenDoc(created);
    void refreshSnapshot();
  };

  const uploadLocalFiles = async (files: File[]) => {
    if (files.length === 0 || uploading) return;
    setUploading(true);
    const activeProjectId = projectFilter !== "all" ? projectFilter : null;
    const createdList: DocItem[] = [];
    try {
      for (const file of files) {
        const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
        const dataBase64 = await readFileAsBase64(file);
        if (isPdf) {
          const created = await desktopApi.createDoc({
            title: file.name.replace(/\.pdf$/i, "") || "未命名 PDF",
            kind: "pdf",
            projectId: activeProjectId,
            parentId: currentFolderId,
            dataBase64,
            fileName: file.name,
          });
          if (created) createdList.push(created);
        } else {
          const mimeType = inferUploadMime(file);
          const att = await desktopApi.uploadAttachment({
            name: file.name,
            mimeType,
            sizeBytes: file.size,
            dataBase64,
          });
          if (att?.url) {
            const created = await desktopApi.createDoc({
              title: stripFileExtension(file.name),
              kind: "file",
              projectId: activeProjectId,
              parentId: currentFolderId,
              fileUrl: att.url,
              fileAttachmentId: att.id,
              fileName: file.name,
              fileSizeBytes: att.sizeBytes ?? file.size,
              fileMime: att.mimeType || mimeType,
            });
            if (created) createdList.push(created);
          }
        }
      }
      await refreshSnapshot();
      if (createdList.length === 1 && files.length === 1) {
        onOpenDoc(createdList[0]!);
      } else if (createdList.length > 0) {
        showNotice("info", `已上传 ${createdList.length} 份文件`);
      } else {
        showNotice("err", "上传失败，请检查本机服务连接");
      }
    } catch {
      showNotice("err", "上传文件失败，请稍后重试");
    } finally {
      setUploading(false);
    }
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length > 0) void uploadLocalFiles(picked);
  };

  const handleMountFolderTrigger = async () => {
    setAddMenuOpen(false);
    const picker = window.threePace?.pickFolder;
    if (typeof picker === "function") {
      try {
        const picked = await picker();
        if (!picked) return;
        const normalized = picked.trim().replace(/\/+$/, "");
        if (!normalized) return;
        const name = normalized.split("/").filter(Boolean).pop() || normalized;
        const ok = await desktopApi.mountFolder({
          rootPath: normalized,
          name,
          projectId: projectFilter !== "all" ? projectFilter : null,
        });
        if (!ok) {
          showNotice("err", `挂载文件夹「${name}」失败`);
          return;
        }
        await refreshSnapshot();
        showNotice("info", `已挂载本地目录「${name}」`);
        return;
      } catch {
        // Fallback to path input modal
      }
    }
    setMountPathDraft("");
    setMountNameDraft("");
    setMountModalOpen(true);
  };

  const handleSubmitMountModal = async () => {
    const normalized = mountPathDraft.trim().replace(/\/+$/, "");
    if (!normalized || mountBusy) return;
    setMountBusy(true);
    try {
      const name = mountNameDraft.trim() || normalized.split("/").filter(Boolean).pop() || normalized;
      const ok = await desktopApi.mountFolder({
        rootPath: normalized,
        name,
        projectId: projectFilter !== "all" ? projectFilter : null,
      });
      if (!ok) {
        showNotice("err", `挂载目录「${name}」失败，请检查路径是否存在`);
        return;
      }
      setMountModalOpen(false);
      await refreshSnapshot();
      showNotice("info", `已挂载本地目录「${name}」`);
    } finally {
      setMountBusy(false);
    }
  };

  const handleTogglePin = async (doc: ExtendedDoc) => {
    setCardMenuId(null);
    const nextPinned = !doc.pinned;
    await updateDocOptimistic(doc.id, { pinned: nextPinned });
    if (previewDoc?.id === doc.id) {
      setPreviewDoc({ ...previewDoc, pinned: nextPinned });
    }
    showNotice("info", nextPinned ? `已星标置顶「${doc.title}」` : `已取消置顶「${doc.title}」`);
  };

  const handleDuplicateDoc = async (doc: ExtendedDoc) => {
    setCardMenuId(null);
    if (isFolderDoc(doc)) return;
    const created = await desktopApi.createDoc({
      title: `${doc.title} 副本`,
      kind: doc.kind,
      parentId: doc.parentId ?? currentFolderId,
      projectId: doc.projectId ?? null,
      visibility: "private",
      content: doc.content ?? "",
      ...(doc.sheets ? { sheets: doc.sheets } : {}),
      ...(doc.slides ? { slides: doc.slides } : {}),
      ...(doc.boardNodes ? { boardNodes: doc.boardNodes } : {}),
      ...(doc.fileUrl ? { fileUrl: doc.fileUrl } : {}),
      ...(doc.fileName ? { fileName: doc.fileName } : {}),
      ...(doc.fileSizeBytes ? { fileSizeBytes: doc.fileSizeBytes } : {}),
      ...(doc.fileMime ? { fileMime: doc.fileMime } : {}),
    });
    if (!created) {
      showNotice("err", "创建副本失败，请稍后重试");
      return;
    }
    await refreshSnapshot();
    showNotice("info", `已创建「${created.title}」`);
  };

  const handleMoveToFolder = async (targetParentId: string | null) => {
    if (!moveDoc) return;
    const targetDoc = moveDoc;
    setMoveDoc(null);
    const res = await desktopApi.batchDocs({
      ids: [targetDoc.id],
      action: "move_folder",
      parentId: targetParentId,
    });
    if (!res.ok) {
      showNotice("err", res.error || "移动失败");
      return;
    }
    await refreshSnapshot();
    showNotice("info", `已移动「${targetDoc.title}」`);
  };

  const handleDeleteDoc = async (doc: ExtendedDoc) => {
    setCardMenuId(null);
    if (isDocSharedWithMe(doc, localNodeId)) {
      showNotice("err", "他人共享的文件无法直接删除");
      return;
    }
    const ok = await desktopApi.deleteDoc(doc.id, { deleteChildren: false });
    if (!ok) {
      showNotice("err", "删除失败，请稍后重试");
      return;
    }
    if (previewDoc?.id === doc.id) setPreviewDoc(null);
    if (currentFolderId === doc.id) setCurrentFolderId(doc.parentId ?? null);
    await refreshSnapshot();
    showNotice("info", `已移入回收站「${doc.title}」`);
  };

  const handleUnmountFolder = async (folder: MountedFolder) => {
    setCardMenuId(null);
    const res = await desktopApi.unmountFolder(folder.id);
    if (!res.ok) {
      showNotice("err", res.error || "取消挂载失败");
      return;
    }
    await refreshSnapshot();
    showNotice("info", `已取消挂载「${folder.name}」`);
  };

  const handleChangeCategory = async (doc: ExtendedDoc, rawCategory: string | null) => {
    const nextCategory = rawCategory && rawCategory.trim() ? rawCategory.trim() : null;
    setCardMenuId(null);
    setCategoryMenuDocId(null);
    setCustomCategoryDraft("");
    const ok = await desktopApi.patchDoc(doc.id, { category: nextCategory });
    if (!ok) {
      showNotice("err", "修改分类失败，请稍后重试");
      return;
    }
    await updateDocOptimistic(doc.id, { category: nextCategory ?? undefined });
    void refreshSnapshot();
    showNotice("info", `已将「${doc.title}」归入「${nextCategory || "未分类"}」`);
  };

  const handleCopyFileToClipboard = useCallback(
    async (doc: ExtendedDoc) => {
      setCardMenuId(null);
      setCategoryMenuDocId(null);
      if (isFolderDoc(doc)) return;
      try {
        const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(doc.id)}/materialize-path`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          filePath?: string;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok || !data.filePath) {
          showNotice("err", data?.error || "无法准备本地文件路径");
          return;
        }
        materializedPathCacheRef.current.set(doc.id, data.filePath);

        let copied = false;
        if (typeof window.threePace?.copyFileToClipboard === "function") {
          copied = await window.threePace.copyFileToClipboard(data.filePath);
        } else if (typeof window.threePace?.copyFilesToClipboard === "function") {
          const multi = await window.threePace.copyFilesToClipboard([data.filePath]);
          copied = Boolean(multi?.ok);
        }

        if (copied) {
          showNotice("info", "已复制文件，可直接粘贴到 Telegram / 微信 / 访达");
        } else {
          showNotice("err", "复制文件到系统剪贴板失败（仅支持桌面端）");
        }
      } catch {
        showNotice("err", "复制文件失败，请稍后重试");
      }
    },
    [showNotice],
  );

  const handleOpenFinderMirror = async () => {
    if (syncingMirror) return;
    setSyncingMirror(true);
    try {
      const res = await fetch(`${API_ORIGIN}/api/files/sync-mirror`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        mirrorDir?: string;
        syncedCount?: number;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.mirrorDir) {
        showNotice("err", data?.error || "同步 ~/3pace Files 目录失败");
        return;
      }
      const bridge = window.threePace as
        | (NonNullable<Window["threePace"]> & {
            pinToFinderSidebar?: (dirPath?: string) => Promise<{ ok: boolean; dirPath?: string }>;
          })
        | undefined;
      if (typeof bridge?.pinToFinderSidebar === "function") {
        void bridge.pinToFinderSidebar(data.mirrorDir).catch(() => {});
      }
      if (typeof bridge?.revealInFinder === "function") {
        await bridge.revealInFinder(data.mirrorDir);
        showNotice("info", `已同步 ${data.syncedCount ?? 0} 份文件，并在访达中打开 ~/3pace Files`);
      } else {
        showNotice("info", `已同步 ${data.syncedCount ?? 0} 份文件到 ${data.mirrorDir}`);
      }
    } catch {
      showNotice("err", "同步访达目录失败，请检查本机服务连接");
    } finally {
      setSyncingMirror(false);
    }
  };

  // Wire Cmd+C / Ctrl+C to copy selected (or previewed) file to native OS pasteboard
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "c") return;

      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      const selectionText = window.getSelection?.()?.toString();
      if (selectionText && selectionText.trim().length > 0) return;

      const targetDoc =
        previewDoc ?? (selectedDocId ? docById.get(selectedDocId) ?? null : null);
      if (!targetDoc || isFolderDoc(targetDoc)) return;

      e.preventDefault();
      void handleCopyFileToClipboard(targetDoc);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewDoc, selectedDocId, docById, handleCopyFileToClipboard]);

  /* ------------------------------------------------------------------------ */
  /* Drag & Drop External File Upload                                         */
  /* ------------------------------------------------------------------------ */

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDraggingFile(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingFile(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDraggingFile(false);
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) void uploadLocalFiles(dropped);
  };

  const totalDisplayedCount = visibleItems.length + visibleMountedFolders.length;
  const previewImageSrc = previewDoc && isImageDoc(previewDoc) ? resolveDocAssetUrl(previewDoc.fileUrl) : "";
  const previewPdfSrc = previewDoc && previewDoc.kind === "pdf" ? resolveDocAssetUrl(previewDoc.pdfUrl || previewDoc.fileUrl) : "";

  // Ensure API_ORIGIN is referenced cleanly if needed for future direct API calls
  void API_ORIGIN;

  return (
    <div
      className="relative h-full w-full overflow-y-auto bg-white px-11 py-9 text-[#18181B]"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFileInputChange}
      />

      {/* Drag-and-drop Upload Overlay */}
      {draggingFile && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-white/80 backdrop-blur-[2px]">
          <div className="flex flex-col items-center gap-2 rounded-[20px] border-2 border-dashed border-[#18181B]/30 bg-white px-10 py-8 shadow-xl">
            <Upload size={26} className="text-[#18181B]" />
            <div className="text-[14px] font-semibold text-[#18181B]">松开即可上传到当前目录</div>
            <div className="text-[12px] text-[#71717A]">支持 PDF、图片、文档、表格、压缩包等任意文件</div>
          </div>
        </div>
      )}

      {/* Subtle Toast Notice */}
      {notice && (
        <div
          className="fixed right-8 bottom-6 z-50 flex items-center gap-2 rounded-full px-4 py-2 text-[12.5px] font-medium shadow-lg"
          style={{
            background: notice.tone === "err" ? "#FEF2F2" : "#18181B",
            color: notice.tone === "err" ? "#DC2626" : "#FFFFFF",
            border: notice.tone === "err" ? "0.5px solid #FECACA" : "none",
          }}
        >
          <span>{notice.text}</span>
        </div>
      )}

      {/* Top Header: Always Anchored */}
      <div className="app-drag-region flex items-center justify-between gap-4 select-none">
        <button
          type="button"
          onClick={exitToRoot}
          className="app-no-drag cursor-pointer border-0 bg-transparent p-0 text-[26px] font-semibold tracking-[-0.03em] text-[#18181B]"
        >
          文件
        </button>

        {/* Upload / Create Menu Trigger */}
        <div ref={addMenuRef} className="app-no-drag relative">
          <button
            type="button"
            onClick={() => setAddMenuOpen((v) => !v)}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#18181B] px-3.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
          >
            {uploading ? (
              <Loader2 size={13.5} className="animate-spin" />
            ) : (
              <Plus size={13.5} strokeWidth={2.2} />
            )}
            <span>{uploading ? "上传中…" : "上传 / 新建"}</span>
          </button>

          {addMenuOpen && (
            <div
              className="absolute top-full right-0 z-30 mt-2 w-[236px] rounded-[16px] bg-white p-1.5 shadow-[0_16px_44px_rgba(15,23,42,0.14)]"
              style={{ border: "0.5px solid rgba(15, 23, 42, 0.08)" }}
            >
              <button
                type="button"
                onClick={() => {
                  setAddMenuOpen(false);
                  fileInputRef.current?.click();
                }}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] border-0 bg-transparent px-2.5 py-2 text-left text-[12.5px] font-medium text-[#18181B] hover:bg-[#F4F4F5]"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[#F4F4F5] text-[#18181B]">
                  <Upload size={13.5} />
                </span>
                <span>上传本地文件</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCreateDoc("folder")}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] border-0 bg-transparent px-2.5 py-2 text-left text-[12.5px] font-medium text-[#18181B] hover:bg-[#F4F4F5]"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[#F4F4F5] text-[#18181B]">
                  <FolderPlus size={13.5} />
                </span>
                <span>新建文件夹</span>
              </button>
              <button
                type="button"
                onClick={() => void handleMountFolderTrigger()}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] border-0 bg-transparent px-2.5 py-2 text-left text-[12.5px] font-medium text-[#18181B] hover:bg-[#F4F4F5]"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[#EEF2FF] text-[#4F46E5]">
                  <FolderGit2 size={13.5} />
                </span>
                <span>挂载本地代码目录</span>
              </button>

              <div className="my-1.5 h-[0.5px] bg-[#F4F4F5]" />
              <div className="px-2.5 py-1 text-[10.5px] font-medium text-[#A1A1AA]">
                新建创作
              </div>

              {CREATE_TILES.map((tile) => {
                const Icon = tile.icon;
                return (
                  <button
                    key={tile.id}
                    type="button"
                    onClick={() => void handleCreateDoc(tile.kind)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border-0 bg-transparent px-2.5 py-1.5 text-left transition-colors hover:bg-[#F4F4F5]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                        style={{ background: tile.bg, color: tile.iconColor }}
                      >
                        <Icon size={13.5} strokeWidth={1.9} />
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium text-[#18181B]">
                          {tile.title}
                        </div>
                        <div className="truncate text-[10.5px] text-[#A1A1AA]">{tile.sub}</div>
                      </div>
                    </div>
                    <ArrowUpRight size={12} className="shrink-0 text-[#D4D4D8]" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bot Collaboration Activity Strip (Always Anchored) */}
      <div className="mt-5 grid grid-cols-3 gap-3.5 select-none">
        {/* Card 1: Bot Latest Output / Update */}
        <button
          type="button"
          onClick={() => {
            if (botActivity.botDoc) onOpenDoc(botActivity.botDoc);
          }}
          className="group relative flex h-[108px] min-w-0 cursor-pointer flex-col justify-between overflow-hidden rounded-[18px] border-0 p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-12px_rgba(79,70,229,0.16)]"
          style={{
            background: "linear-gradient(145deg, #F5F7FF 0%, #EBEEFE 100%)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#4F46E5]" />
              <span className="text-[11px] font-medium text-[#4338CA]/80">
                {botActivity.docBot?.name || "Luna"} 协作动态
              </span>
            </div>
            <ArrowUpRight
              size={14}
              className="text-[#4338CA] opacity-40 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
            />
          </div>

          <div className="flex items-center gap-2.5">
            {botActivity.docBot && (
              <div className="shrink-0">
                <BotAvatar bot={botActivity.docBot} size={32} state="idle" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold text-[#1E1B4B]">
                {botActivity.botDoc?.title || "暂无最新产出"}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[#312E81]/60">
                {botActivity.botDoc
                  ? `最近更新 · ${formatRelativeDate(botActivity.botDoc.updatedAt)} · 点击打开`
                  : "Bot 产出的文档会第一时间出现在这里"}
              </div>
            </div>
          </div>
        </button>

        {/* Card 2: Pending Review / Folder Inspection */}
        <button
          type="button"
          onClick={() => {
            if (botActivity.reviewFolder) setCurrentFolderId(botActivity.reviewFolder.id);
          }}
          className="group relative flex h-[108px] min-w-0 cursor-pointer flex-col justify-between overflow-hidden rounded-[18px] border-0 p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-12px_rgba(217,119,6,0.16)]"
          style={{
            background: "linear-gradient(145deg, #FFFBF2 0%, #FEF3DB 100%)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#D97706]" />
              <span className="text-[11px] font-medium text-[#B45309]/85">待你核查</span>
            </div>
            <ArrowUpRight
              size={14}
              className="text-[#B45309] opacity-40 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
            />
          </div>

          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-white/85 text-[#D97706]">
              <FileCheck2 size={16} strokeWidth={1.9} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold text-[#451A03]">
                {botActivity.reviewFolder
                  ? `${botActivity.reviewFolder.title} 等目录`
                  : "全部资料已核查"}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[#78350F]/65">
                {botActivity.reviewFolder
                  ? `含 ${botActivity.reviewFolderCount} 份材料 · 点击进入查看`
                  : "暂无待审核文件"}
              </div>
            </div>
          </div>
        </button>

        {/* Card 3: Recent Files Pulse */}
        <button
          type="button"
          onClick={() => {
            setCurrentFolderId(null);
            setKindScope("file");
            setSortBy("updated");
          }}
          className="group relative flex h-[108px] min-w-0 cursor-pointer flex-col justify-between overflow-hidden rounded-[18px] border-0 p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-12px_rgba(5,150,105,0.16)]"
          style={{
            background: "linear-gradient(145deg, #F2FCF7 0%, #E2F7EC 100%)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#059669]" />
              <span className="text-[11px] font-medium text-[#047857]/85">近期同步</span>
            </div>
            <ArrowUpRight
              size={14}
              className="text-[#047857] opacity-40 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
            />
          </div>

          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-white/85 text-[#059669]">
              <Sparkles size={15.5} strokeWidth={1.9} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold text-[#064E3B]">
                近 7 天活跃 {botActivity.recentCount} 份
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[#065F46]/65">
                共 {botActivity.folderCount} 个文件夹 · {botActivity.totalFiles} 份文件
              </div>
            </div>
          </div>
        </button>
      </div>

      {/* Editorial Toolbar Row */}
      <div
        className="mt-6 mb-4 flex items-center justify-between gap-4 pb-2.5"
        style={{ borderBottom: "0.5px solid rgba(15, 23, 42, 0.08)" }}
      >
        {currentFolderId ? (
          <div className="flex min-w-0 items-center gap-2 select-none">
            <button
              type="button"
              onClick={goParentFolder}
              title="返回上一级文件夹"
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#F4F4F5] px-2.5 text-[12px] font-medium text-[#18181B] transition-colors hover:bg-[#E4E4E7]"
            >
              <ArrowLeft size={13} strokeWidth={2} />
              <span>上一级</span>
            </button>
            <button
              type="button"
              onClick={exitToRoot}
              title="直接退出到根目录"
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2 text-[12px] font-medium text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#18181B]"
            >
              <X size={12.5} strokeWidth={2} />
              <span>直接退出</span>
            </button>

            <span className="h-3.5 w-[1px] shrink-0 bg-[#E4E4E7]" />

            <div className="flex min-w-0 items-center gap-1 overflow-x-auto text-[13px]">
              <button
                type="button"
                onClick={exitToRoot}
                className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[#8E8E93] hover:text-[#18181B]"
              >
                全部
              </button>
              {breadcrumbs.map((b, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <span key={b.id} className="inline-flex shrink-0 items-center gap-1">
                    <ChevronRight size={13} className="text-[#A1A1AA]" />
                    <button
                      type="button"
                      onClick={() => setCurrentFolderId(b.id)}
                      className="max-w-[160px] cursor-pointer truncate border-0 bg-transparent p-0 transition-colors hover:underline"
                      style={{
                        color: isLast ? "#18181B" : "#8E8E93",
                        fontWeight: isLast ? 600 : 450,
                      }}
                    >
                      {b.title}
                    </button>
                  </span>
                );
              })}
              <span className="tp-tabular ml-1.5 shrink-0 text-[12px] text-[#A1A1AA]">
                {totalDisplayedCount} 项
              </span>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-6 select-none">
            {(
              [
                { id: "all" as KindScope, label: "全部" },
                { id: "folder" as KindScope, label: "文件夹" },
                { id: "file" as KindScope, label: "文件" },
              ] as const
            ).map((tab) => {
              const active = kindScope === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setKindScope(tab.id)}
                  className="relative cursor-pointer border-0 bg-transparent px-0 py-1 text-[13px] transition-colors"
                  style={{
                    color: active ? "#18181B" : "#8E8E93",
                    fontWeight: active ? 600 : 450,
                  }}
                >
                  {tab.label}
                  {active && (
                    <span className="absolute right-0 -bottom-[11px] left-0 h-[1.5px] rounded-full bg-[#18181B]" />
                  )}
                </button>
              );
            })}
            <span className="tp-tabular text-[12px] text-[#A1A1AA]">
              {totalDisplayedCount} 项
            </span>
          </div>
        )}

        {/* Right: Minimal Search + Single Clean Filter Popover + Finder Mirror */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={syncingMirror}
            onClick={() => void handleOpenFinderMirror()}
            title="在访达中打开 ~/3pace Files（可拖入边栏，供 Telegram / 微信直接选文件）"
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#F5F5F7] px-3 text-[12px] font-medium text-[#3F3F46] transition-colors hover:bg-[#ECEEF2] hover:text-[#18181B] disabled:opacity-60"
          >
            {syncingMirror ? (
              <Loader2 size={12.5} className="animate-spin" />
            ) : (
              <FolderOpen size={12.5} />
            )}
            <span>访达目录</span>
          </button>

          <div className="flex h-8 w-[196px] items-center gap-1.5 rounded-full bg-[#F5F5F7] px-3 transition-colors focus-within:bg-[#ECEEF2]">
            <Search size={12.5} className="shrink-0 text-[#A1A1AA]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索…"
              className="min-w-0 flex-1 border-0 bg-transparent text-[12px] text-[#18181B] outline-none placeholder:text-[#A1A1AA]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="cursor-pointer border-0 bg-transparent p-0 text-[#A1A1AA] hover:text-[#18181B]"
              >
                <X size={12} />
              </button>
            )}
          </div>

          <div ref={filterPopoverRef} className="relative">
            <button
              type="button"
              onClick={() => setFilterPopoverOpen((v) => !v)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium transition-colors"
              style={{
                background: activeFilterCount > 0 ? "#18181B" : "#F5F5F7",
                color: activeFilterCount > 0 ? "#FFFFFF" : "#3F3F46",
              }}
            >
              <SlidersHorizontal size={12.5} />
              <span>筛选</span>
              {activeFilterCount > 0 && (
                <span className="ml-0.5 text-[10.5px] opacity-80">{activeFilterCount}</span>
              )}
            </button>

            {filterPopoverOpen && (
              <div
                className="absolute top-full right-0 z-30 mt-2 w-[276px] rounded-[16px] bg-white p-4 shadow-[0_16px_44px_rgba(15,23,42,0.14)]"
                style={{ border: "0.5px solid rgba(15, 23, 42, 0.08)" }}
              >
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-[#18181B]">筛选与排序</span>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setTypeFilter("all");
                        setProjectFilter("all");
                        setSharedOnly(false);
                        setPinnedOnly(false);
                        setSortBy("updated");
                      }}
                      className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] text-[#71717A] hover:text-[#18181B]"
                    >
                      重置
                    </button>
                  )}
                </div>

                {/* Type Filter */}
                <div className="mb-3">
                  <div className="mb-1.5 text-[11px] text-[#A1A1AA]">类型</div>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: "all", label: "全部" },
                        { id: "docs", label: "文档/表格" },
                        { id: "ui-present", label: "PPT/UI" },
                        { id: "board", label: "画板" },
                        { id: "code", label: "代码" },
                        { id: "media", label: "媒体" },
                      ] as Array<{ id: FileTypeFilter; label: string }>
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTypeFilter(t.id)}
                        className="cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium"
                        style={{
                          background: typeFilter === t.id ? "#18181B" : "#F4F4F5",
                          color: typeFilter === t.id ? "#FFFFFF" : "#52525B",
                        }}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Project */}
                {activeProjects.length > 0 && (
                  <div className="mb-3">
                    <div className="mb-1.5 text-[11px] text-[#A1A1AA]">项目</div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setProjectFilter("all")}
                        className="cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium"
                        style={{
                          background: projectFilter === "all" ? "#18181B" : "#F4F4F5",
                          color: projectFilter === "all" ? "#FFFFFF" : "#52525B",
                        }}
                      >
                        全部
                      </button>
                      {activeProjects.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setProjectFilter(p.id)}
                          className="cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium"
                          style={{
                            background: projectFilter === p.id ? "#18181B" : "#F4F4F5",
                            color: projectFilter === p.id ? "#FFFFFF" : "#52525B",
                          }}
                        >
                          {p.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Sort + Quick Toggles */}
                <div className="flex items-center justify-between gap-2 border-t border-[#F4F4F5] pt-3">
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: "updated", label: "最新" },
                        { id: "name", label: "名称" },
                        { id: "size", label: "大小" },
                      ] as Array<{ id: SortBy; label: string }>
                    ).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSortBy(s.id)}
                        className="cursor-pointer rounded-md border-0 px-2 py-1 text-[11px] font-medium"
                        style={{
                          background: sortBy === s.id ? "#18181B" : "transparent",
                          color: sortBy === s.id ? "#FFFFFF" : "#71717A",
                        }}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setPinnedOnly((v) => !v)}
                      className="cursor-pointer rounded-md border-0 px-2 py-1 text-[11px] font-medium"
                      style={{
                        background: pinnedOnly ? "#18181B" : "#F4F4F5",
                        color: pinnedOnly ? "#FFFFFF" : "#52525B",
                      }}
                    >
                      星标
                    </button>
                    <button
                      type="button"
                      onClick={() => setSharedOnly((v) => !v)}
                      className="cursor-pointer rounded-md border-0 px-2 py-1 text-[11px] font-medium"
                      style={{
                        background: sharedOnly ? "#18181B" : "#F4F4F5",
                        color: sharedOnly ? "#FFFFFF" : "#52525B",
                      }}
                    >
                      仅共享
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Horizontal Category Filter Bar */}
      {(categoryStats.items.length > 0 || categoryStats.uncategorizedCount > 0) && (
        <div className="mb-5 flex items-center gap-1.5 overflow-x-auto pb-1 select-none">
          <button
            type="button"
            onClick={() => setCategoryFilter("all")}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium transition-colors"
            style={{
              background: categoryFilter === "all" ? "#18181B" : "#F5F5F7",
              color: categoryFilter === "all" ? "#FFFFFF" : "#52525B",
            }}
          >
            <span>全部</span>
            <span className="tp-tabular text-[11px] opacity-70">{categoryStats.totalFiles}</span>
          </button>
          {categoryStats.items.map((cat) => {
            const active = categoryFilter === cat.name;
            return (
              <button
                key={cat.name}
                type="button"
                onClick={() => setCategoryFilter(active ? "all" : cat.name)}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium transition-colors"
                style={{
                  background: active ? "#18181B" : "#F5F5F7",
                  color: active ? "#FFFFFF" : "#52525B",
                }}
              >
                <span>{cat.name}</span>
                <span className="tp-tabular text-[11px] opacity-70">{cat.count}</span>
              </button>
            );
          })}
          {categoryStats.uncategorizedCount > 0 && (
            <button
              type="button"
              onClick={() =>
                setCategoryFilter(
                  categoryFilter === "__uncategorized__" ? "all" : "__uncategorized__",
                )
              }
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium transition-colors"
              style={{
                background: categoryFilter === "__uncategorized__" ? "#18181B" : "#F5F5F7",
                color: categoryFilter === "__uncategorized__" ? "#FFFFFF" : "#71717A",
              }}
            >
              <span>未分类</span>
              <span className="tp-tabular text-[11px] opacity-70">
                {categoryStats.uncategorizedCount}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Sculptural Neutral Folders & Clean Editorial Files Grid */}
      {totalDisplayedCount === 0 ? (
        <div className="py-20 text-center text-[13px] text-[#A1A1AA]">暂无匹配的文件</div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(196px,1fr))] gap-x-5 gap-y-6 pb-14">
          {/* Mounted Local Code Folders */}
          {visibleMountedFolders.map((folder) => {
            const menuKey = `mounted:${folder.id}`;
            const menuOpen = cardMenuId === menuKey;
            const projName = folder.projectId ? projectNameById.get(folder.projectId) : null;
            return (
              <div
                key={menuKey}
                className="group relative flex min-w-0 flex-col text-left"
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCardMenuId(menuKey);
                }}
              >
                <button
                  type="button"
                  onClick={() => onOpenMountedFolder(folder)}
                  className="flex min-w-0 cursor-pointer flex-col border-0 bg-transparent p-0 text-left"
                >
                  <SculpturalFolderCard
                    childrenDocs={[]}
                    isMounted
                    mountedPath={folder.rootPath}
                  />
                  <div className="mt-2.5 px-1">
                    <div className="truncate text-[13px] font-medium text-[#18181B]">
                      {folder.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#A1A1AA]">
                      {projName && (
                        <>
                          <span>{projName}</span>
                          <span>·</span>
                        </>
                      )}
                      <span>本地目录</span>
                    </div>
                  </div>
                </button>

                <div data-card-menu-root className="absolute top-2.5 right-2.5 z-10">
                  <button
                    type="button"
                    aria-label="目录操作"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCardMenuId(menuOpen ? null : menuKey);
                    }}
                    className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-white/90 text-[#52525B] shadow-sm transition-opacity hover:bg-white hover:text-[#18181B] ${
                      menuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                    }`}
                  >
                    <MoreHorizontal size={13} />
                  </button>
                  {menuOpen && (
                    <div
                      className="absolute top-7 right-0 z-30 w-[144px] rounded-[12px] bg-white p-1 shadow-[0_12px_32px_rgba(15,23,42,0.14)]"
                      style={{ border: "0.5px solid rgba(15, 23, 42, 0.08)" }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setCardMenuId(null);
                          onOpenMountedFolder(folder);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                      >
                        <ExternalLink size={12.5} />
                        <span>在 IDE 中打开</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleUnmountFolder(folder)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#DC2626] hover:bg-[#FEF2F2]"
                      >
                        <Trash2 size={12.5} />
                        <span>取消挂载</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {/* Workspace Folders & Files */}
          {visibleItems.map((item) => {
            const kids = item.kind === "folder" ? childrenByParent.get(item.id) ?? [] : [];
            const projName = item.projectId ? projectNameById.get(item.projectId) : null;
            const meta = item.kind !== "folder" ? getKindMeta(item) : null;
            const sizeStr = item.kind !== "folder" ? formatBytes(getFileSize(item)) : "";
            const menuOpen = cardMenuId === item.id;
            const categorySubmenuOpen = categoryMenuDocId === item.id;
            const isSelected = selectedDocId === item.id;
            const isRenaming = renamingDocId === item.id;
            const isRemote = isDocSharedWithMe(item, localNodeId);

            return (
              <div
                key={item.id}
                draggable={item.kind !== "folder" && !isRenaming}
                className={`group relative flex min-w-0 flex-col rounded-[16px] text-left transition-shadow ${
                  isSelected && item.kind !== "folder" ? "ring-2 ring-[#18181B]/20 ring-offset-2" : ""
                }`}
                onPointerEnter={() => {
                  if (item.kind !== "folder") void prewarmDocPath(item.id);
                }}
                onMouseDown={() => {
                  if (item.kind !== "folder") {
                    setSelectedDocId(item.id);
                    void prewarmDocPath(item.id);
                  }
                }}
                onDragStart={(e) => {
                  if (item.kind === "folder" || isRenaming) return;
                  const bridge = window.threePace as
                    | (NonNullable<Window["threePace"]> & {
                        startFileDrag?: (filePath: string) => void;
                      })
                    | undefined;
                  if (typeof bridge?.startFileDrag !== "function") return;
                  const cachedPath = materializedPathCacheRef.current.get(item.id);
                  e.preventDefault();
                  if (cachedPath) {
                    bridge.startFileDrag(cachedPath);
                  } else {
                    void prewarmDocPath(item.id);
                    showNotice("info", "正在准备文件，请稍候再拖出");
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (item.kind !== "folder") setSelectedDocId(item.id);
                  setCategoryMenuDocId(null);
                  setCardMenuId(item.id);
                }}
              >
                <button
                  type="button"
                  onFocus={() => {
                    if (item.kind !== "folder") setSelectedDocId(item.id);
                  }}
                  onClick={() => {
                    if (isRenaming) return;
                    if (item.kind === "folder") {
                      setCurrentFolderId(item.id);
                    } else {
                      setSelectedDocId(item.id);
                      onOpenDoc(item);
                    }
                  }}
                  className="flex min-w-0 cursor-pointer flex-col border-0 bg-transparent p-0 text-left"
                >
                  {item.kind === "folder" ? (
                    <SculpturalFolderCard childrenDocs={kids} />
                  ) : (
                    <EditorialFileCardSurface doc={item} preview={previewsById[item.id]} />
                  )}
                </button>

                {/* Pinned Star Badge */}
                {item.pinned && (
                  <span
                    title="已星标置顶"
                    className="pointer-events-none absolute top-2.5 left-2.5 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-white/90 text-[#D97706] shadow-sm"
                  >
                    <Star size={10.5} fill="#D97706" strokeWidth={1.8} />
                  </span>
                )}

                {/* Card Hover Action Menu */}
                <div data-card-menu-root className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1">
                  {item.kind !== "folder" && (
                    <>
                      <button
                        type="button"
                        title="复制文件 (⌘C)"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedDocId(item.id);
                          void handleCopyFileToClipboard(item);
                        }}
                        className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-white/90 text-[#52525B] shadow-sm transition-opacity hover:bg-white hover:text-[#18181B] ${
                          menuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                        }`}
                      >
                        <ClipboardCopy size={11.5} />
                      </button>
                      <button
                        type="button"
                        title="快速预览"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedDocId(item.id);
                          setPreviewDoc(item);
                        }}
                        className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-white/90 text-[#52525B] shadow-sm transition-opacity hover:bg-white hover:text-[#18181B] ${
                          menuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                        }`}
                      >
                        <Eye size={12} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    aria-label="更多操作"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (item.kind !== "folder") setSelectedDocId(item.id);
                      setCategoryMenuDocId(null);
                      setCardMenuId(menuOpen ? null : item.id);
                    }}
                    className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-white/90 text-[#52525B] shadow-sm transition-opacity hover:bg-white hover:text-[#18181B] ${
                      menuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                    }`}
                  >
                    <MoreHorizontal size={13} />
                  </button>

                  {menuOpen && (
                    <div
                      className="absolute top-7 right-0 z-30 w-[184px] rounded-[12px] bg-white p-1 shadow-[0_12px_32px_rgba(15,23,42,0.14)]"
                      style={{ border: "0.5px solid rgba(15, 23, 42, 0.08)" }}
                    >
                      {item.kind !== "folder" && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setCardMenuId(null);
                              onOpenDoc(item);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                          >
                            <ExternalLink size={12.5} />
                            <span>打开编辑</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCardMenuId(null);
                              setPreviewDoc(item);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                          >
                            <Eye size={12.5} />
                            <span>快速预览</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyFileToClipboard(item)}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                          >
                            <span className="flex items-center gap-2">
                              <ClipboardCopy size={12.5} />
                              <span>复制文件</span>
                            </span>
                            <span className="text-[10.5px] text-[#A1A1AA]">⌘C</span>
                          </button>
                        </>
                      )}
                      {!isRemote && item.kind !== "folder" && (
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => {
                              setCategoryMenuDocId(categorySubmenuOpen ? null : item.id);
                              setCustomCategoryDraft("");
                            }}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                          >
                            <span className="flex items-center gap-2">
                              <Tag size={12.5} />
                              <span>修改分类</span>
                            </span>
                            <ChevronRight
                              size={12}
                              className={`text-[#A1A1AA] transition-transform ${categorySubmenuOpen ? "rotate-90" : ""}`}
                            />
                          </button>
                          {categorySubmenuOpen && (
                            <div
                              className="mt-1 mb-1 rounded-[10px] bg-[#FAFAFA] p-1.5"
                              style={{ border: "0.5px solid rgba(15, 23, 42, 0.08)" }}
                            >
                              <div className="max-h-[140px] space-y-0.5 overflow-y-auto">
                                {categoryStats.allCategoryNames.map((catName) => {
                                  const isCurr = (item.category ?? "").trim() === catName;
                                  return (
                                    <button
                                      key={catName}
                                      type="button"
                                      onClick={() => void handleChangeCategory(item, catName)}
                                      className="flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-[7px] border-0 bg-transparent px-2 py-1 text-left text-[11.5px] text-[#18181B] hover:bg-[#ECEEF2]"
                                    >
                                      <span className="truncate">{catName}</span>
                                      {isCurr && <Check size={11.5} className="shrink-0 text-[#18181B]" />}
                                    </button>
                                  );
                                })}
                                {(item.category ?? "").trim() && (
                                  <button
                                    type="button"
                                    onClick={() => void handleChangeCategory(item, null)}
                                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2 py-1 text-left text-[11.5px] text-[#71717A] hover:bg-[#ECEEF2] hover:text-[#18181B]"
                                  >
                                    <span>移至未分类</span>
                                  </button>
                                )}
                              </div>
                              <div className="mt-1.5 flex items-center gap-1 border-t border-[#E4E4E7] pt-1.5">
                                <input
                                  value={customCategoryDraft}
                                  onChange={(e) => setCustomCategoryDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    e.stopPropagation();
                                    if (e.key === "Enter" && customCategoryDraft.trim()) {
                                      e.preventDefault();
                                      void handleChangeCategory(item, customCategoryDraft.trim());
                                    }
                                  }}
                                  placeholder="新分类名称…"
                                  className="min-w-0 flex-1 rounded-[6px] border border-[#E4E4E7] bg-white px-2 py-1 text-[11px] text-[#18181B] outline-none focus:border-[#18181B]"
                                />
                                <button
                                  type="button"
                                  disabled={!customCategoryDraft.trim()}
                                  onClick={() => {
                                    if (customCategoryDraft.trim()) {
                                      void handleChangeCategory(item, customCategoryDraft.trim());
                                    }
                                  }}
                                  className="shrink-0 cursor-pointer rounded-[6px] border-0 bg-[#18181B] px-2 py-1 text-[10.5px] font-medium text-white disabled:opacity-40"
                                >
                                  确定
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleTogglePin(item)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                      >
                        <Star size={12.5} fill={item.pinned ? "#D97706" : "none"} className={item.pinned ? "text-[#D97706]" : ""} />
                        <span>{item.pinned ? "取消星标" : "星标置顶"}</span>
                      </button>
                      {!isRemote && (
                        <button
                          type="button"
                          onClick={() => startInlineRename(item)}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                        >
                          <Pencil size={12.5} />
                          <span>重命名</span>
                        </button>
                      )}
                      {!isRemote && (
                        <button
                          type="button"
                          onClick={() => {
                            setCardMenuId(null);
                            setMoveDoc(item);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                        >
                          <FolderInput size={12.5} />
                          <span>移动到…</span>
                        </button>
                      )}
                      {item.kind !== "folder" && (
                        <button
                          type="button"
                          onClick={() => void handleDuplicateDoc(item)}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                        >
                          <Copy size={12.5} />
                          <span>创建副本</span>
                        </button>
                      )}
                      {!isRemote && (
                        <button
                          type="button"
                          onClick={() => {
                            setCardMenuId(null);
                            setShareDoc(item);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#18181B] hover:bg-[#F4F4F5]"
                        >
                          <Share2 size={12.5} />
                          <span>分享权限</span>
                        </button>
                      )}
                      {!isRemote && (
                        <>
                          <div className="my-1 h-[0.5px] bg-[#F4F4F5]" />
                          <button
                            type="button"
                            onClick={() => void handleDeleteDoc(item)}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#DC2626] hover:bg-[#FEF2F2]"
                          >
                            <Trash2 size={12.5} />
                            <span>移入回收站</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Title & Subtitle */}
                <div className="mt-2.5 px-1">
                  {isRenaming ? (
                    <input
                      autoFocus
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => void commitInlineRename(item)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void commitInlineRename(item);
                        } else if (e.key === "Escape") {
                          setRenamingDocId(null);
                        }
                      }}
                      className="w-full rounded-[6px] border border-[#18181B]/30 bg-white px-1.5 py-0.5 text-[13px] font-medium text-[#18181B] outline-none"
                    />
                  ) : (
                    <div
                      onDoubleClick={() => {
                        if (!isRemote) startInlineRename(item);
                      }}
                      className="truncate text-[13px] font-medium text-[#18181B]"
                    >
                      {item.title}
                    </div>
                  )}
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#A1A1AA]">
                    {item.kind === "folder" ? (
                      <>
                        {projName && <span>{projName}</span>}
                        {projName && <span>·</span>}
                        <span>{formatRelativeDate(item.updatedAt)}</span>
                      </>
                    ) : (
                      <>
                        {meta && <span>{meta.label}</span>}
                        {sizeStr && (
                          <>
                            <span>·</span>
                            <span>{sizeStr}</span>
                          </>
                        )}
                        <span>·</span>
                        <span>{formatRelativeDate(item.updatedAt)}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Instant File Preview Lightbox Modal */}
      {previewDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-6 backdrop-blur-[3px]"
          onClick={() => setPreviewDoc(null)}
        >
          <div
            className="flex h-[82vh] w-full max-w-[820px] flex-col overflow-hidden rounded-[20px] bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex h-12 shrink-0 items-center justify-between px-5"
              style={{ borderBottom: "0.5px solid rgba(15, 23, 42, 0.08)" }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-[14px] font-semibold text-[#18181B]">
                  {previewDoc.title}
                </span>
                {getFileSize(previewDoc) > 0 && (
                  <span className="shrink-0 text-[11.5px] text-[#A1A1AA]">
                    {formatBytes(getFileSize(previewDoc))}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyFileToClipboard(previewDoc)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#F4F4F5] px-3 py-1.5 text-[12px] font-medium text-[#18181B] hover:bg-[#E4E4E7]"
                >
                  <ClipboardCopy size={12} />
                  复制文件
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = previewDoc;
                    setPreviewDoc(null);
                    onOpenDoc(target);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#18181B] px-3.5 py-1.5 text-[12px] font-medium text-white"
                >
                  <ExternalLink size={12} />
                  完整编辑
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-[#F4F4F5] text-[#52525B] hover:text-[#18181B]"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#FAFAFA] p-4">
              {previewImageSrc ? (
                <img
                  src={previewImageSrc}
                  alt={previewDoc.title}
                  className="max-h-full max-w-full rounded-[12px] object-contain shadow-sm"
                />
              ) : previewPdfSrc ? (
                <iframe
                  title={previewDoc.title}
                  src={`${previewPdfSrc}#toolbar=1`}
                  className="h-full w-full rounded-[12px] border-0 bg-white"
                />
              ) : previewDoc.content ? (
                <div className="h-full w-full overflow-y-auto rounded-[12px] bg-white p-6 text-[13.5px] leading-[1.7] text-[#18181B]">
                  <pre className="m-0 whitespace-pre-wrap break-words font-sans">
                    {previewDoc.content}
                  </pre>
                </div>
              ) : (
                <div className="text-center text-[13px] text-[#71717A]">
                  点击右上角「完整编辑」查看此文件
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Move-to-Folder Modal */}
      {moveDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
          onClick={() => setMoveDoc(null)}
        >
          <div
            className="w-full max-w-[380px] overflow-hidden rounded-[18px] bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="truncate text-[14px] font-semibold text-[#18181B]">
                移动「{moveDoc.title}」
              </div>
              <button
                type="button"
                onClick={() => setMoveDoc(null)}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#F4F4F5] text-[#52525B]"
              >
                <X size={14} />
              </button>
            </div>
            <div className="max-h-[280px] space-y-1 overflow-y-auto">
              <button
                type="button"
                onClick={() => void handleMoveToFolder(null)}
                className="flex w-full cursor-pointer items-center justify-between rounded-[10px] border-0 bg-transparent px-3 py-2 text-left text-[12.5px] font-medium text-[#18181B] hover:bg-[#F4F4F5]"
              >
                <span>根目录（全部文件）</span>
                {!moveDoc.parentId && <span className="text-[11px] text-[#A1A1AA]">当前位置</span>}
              </button>
              {allFoldersForMove.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => void handleMoveToFolder(f.id)}
                  style={{ paddingLeft: 12 + f.depth * 14 }}
                  className="flex w-full cursor-pointer items-center justify-between rounded-[10px] border-0 bg-transparent py-2 pr-3 text-left text-[12.5px] text-[#18181B] hover:bg-[#F4F4F5]"
                >
                  <span className="truncate">{f.title}</span>
                  {moveDoc.parentId === f.id && <span className="text-[11px] text-[#A1A1AA]">当前位置</span>}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Manual Mount Local Folder Modal (fallback when native picker unavailable) */}
      {mountModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
          onClick={() => setMountModalOpen(false)}
        >
          <div
            className="w-full max-w-[400px] rounded-[18px] bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="text-[14px] font-semibold text-[#18181B]">挂载本地代码目录</div>
              <button
                type="button"
                onClick={() => setMountModalOpen(false)}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#F4F4F5] text-[#52525B]"
              >
                <X size={14} />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11.5px] text-[#71717A]">本地目录绝对路径</label>
                <input
                  autoFocus
                  value={mountPathDraft}
                  onChange={(e) => setMountPathDraft(e.target.value)}
                  placeholder="/Users/you/Code/my-project"
                  className="w-full rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-2 text-[12.5px] text-[#18181B] outline-none focus:border-[#18181B]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] text-[#71717A]">显示名称（可选）</label>
                <input
                  value={mountNameDraft}
                  onChange={(e) => setMountNameDraft(e.target.value)}
                  placeholder="留空则使用目录名"
                  className="w-full rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-2 text-[12.5px] text-[#18181B] outline-none focus:border-[#18181B]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setMountModalOpen(false)}
                  className="cursor-pointer rounded-full border-0 bg-[#F4F4F5] px-4 py-1.5 text-[12px] font-medium text-[#52525B]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!mountPathDraft.trim() || mountBusy}
                  onClick={() => void handleSubmitMountModal()}
                  className="cursor-pointer rounded-full border-0 bg-[#18181B] px-4 py-1.5 text-[12px] font-medium text-white disabled:opacity-40"
                >
                  {mountBusy ? "挂载中…" : "挂载"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Share Access Modal */}
      {shareDoc && (
        <ShareAccessModal
          open={Boolean(shareDoc)}
          resourceKind="doc"
          resourceId={shareDoc.id}
          resourceTitle={shareDoc.title}
          visibility={shareDoc.visibility}
          accessGrants={shareDoc.grants ?? []}
          friends={snapshot.friends}
          projects={snapshot.projects}
          ownerId={shareDoc.ownerId}
          ownerName={shareDoc.ownerName}
          isOwner={!isDocSharedWithMe(shareDoc, localNodeId)}
          onClose={() => setShareDoc(null)}
          onSaved={async ({ visibility, accessGrants }) => {
            if (shareDoc.kind !== "media") {
              await updateDocOptimistic(shareDoc.id, { visibility, grants: accessGrants });
            }
            await refreshSnapshot();
          }}
        />
      )}
    </div>
  );
}
