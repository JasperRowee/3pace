import type { DocItem, MountedFolder } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  ClipboardCopy,
  Copy,
  ExternalLink,
  Eye,
  FileCheck2,
  Folder,
  FolderTree,
  LayoutGrid,
  List,
  FileSpreadsheet,
  FileText,
  FolderGit2,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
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
  Component,
  Suspense,
  lazy,
  memo,
  useLayoutEffect,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { type DocCardPreviewData, FileCardPreviewSurface } from "./FileCardPreviewSurface.tsx";
import {
  getDefaultDocCreatePayload,
  getDocFileExtension,
  isFolderDoc,
  isRemoteSharedDoc as isDocSharedWithMe,
  readFileAsBase64,
  resolveDocAssetUrl,
} from "./docTemplates.ts";

/* -------------------------------------------------------------------------- */
/* Types & Helpers                                                            */
/* -------------------------------------------------------------------------- */

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const ShareAccessModal = lazy(() =>
  import("../../components/ShareAccessModal.tsx").then((m) => ({ default: m.ShareAccessModal })),
);
const PdfPreview = lazy(() =>
  import("./PdfFileViewer.tsx").then((m) => ({ default: m.PdfFileViewer })),
);
const ArchivePreview = lazy(() =>
  import("./ArchiveFileViewer.tsx").then((m) => ({ default: m.ArchiveFileViewer })),
);

export class FilesErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? (
      <div role="alert" className="flex flex-1 items-center justify-center gap-2 text-[13px]">
        加载失败
        <button className="tp-btn tp-btn-secondary tp-btn-sm" onClick={() => this.setState({ failed: false })}>重试</button>
      </div>
    ) : this.props.children;
  }
}

// The desktop client exposes mutations but no getDoc. Keep the read abortable at the transport.
export async function getFullDoc(id: string, signal?: AbortSignal): Promise<DocItem | null> {
  try {
    const response = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(id)}`, { signal });
    if (!response.ok) return null;
    const data = await response.json();
    const doc: DocItem = data?.doc ?? data;
    if (data?.ok === false || doc?.id !== id || !doc.kind || isFolderDoc(doc)) return null;
    if (doc.kind === "file" && !doc.fileUrl && doc.fileAttachmentId) {
      return { ...doc, fileUrl: "/api/attachments/" + encodeURIComponent(doc.fileAttachmentId) };
    }
    if (doc.kind === "pdf" && !doc.pdfUrl) {
      const pdfUrl = doc.fileUrl || (doc.pdfAttachmentId && "/api/attachments/" + encodeURIComponent(doc.pdfAttachmentId));
      return pdfUrl ? { ...doc, pdfUrl } : null;
    }
    return doc;
  } catch {
    return null;
  }
}

export async function materializeDocPath(id: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(id)}/materialize-path`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal,
    });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.ok && typeof data.filePath === "string" ? data.filePath : null;
  } catch {
    return null;
  }
}

export type NativeAction = "open" | "reveal";

export async function runNativeAction(action: NativeAction, path: string): Promise<boolean> {
  try {
    const bridge = window.threePace;
    if (action === "reveal") return Boolean(await bridge?.revealInFinder?.(path));
    if (bridge?.openExternalPath) return await bridge.openExternalPath(path);
    const legacy = window.threePaceDesktop as { openPath?: (path: string) => Promise<boolean> } | undefined;
    return Boolean(await legacy?.openPath?.(path));
  } catch {
    return false;
  }
}

type DragBridge = NonNullable<Window["threePace"]> & { startFileDrag?: (path: string) => void };
type ExtendedDoc = DocItem & { deletedAt?: number | null };

const CARD_ACTION = "tp-icon-btn tp-icon-btn-sm !rounded-full !bg-[var(--bg-elevated)] shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100";

function filterStyle(active: boolean) {
  return {
    background: active ? "var(--accent)" : "var(--bg-card)",
    color: active ? "var(--accent-ink)" : "var(--ink-secondary)",
  };
}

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

const CREATE_TILES = [
  { kind: "doc", title: "文档", sub: "富文本与 Markdown", icon: FileText, color: "#4F46E5" },
  { kind: "sheet", title: "表格", sub: "数据与公式", icon: FileSpreadsheet, color: "#059669" },
  { kind: "pdf_template", title: "PDF 模板", sub: "发票与报价单", icon: FileCheck2, color: "#DC2626" },
] as const;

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
  if (doc.kind === "code") return { label: "代码", dot: "var(--ink-primary)" };
  if (doc.kind === "media") return { label: "媒体", dot: "#BE185D" };
  const ext = (doc.fileName || "").split(".").pop()?.toUpperCase();
  if (ext && ext.length <= 5 && ext !== (doc.fileName || "").toUpperCase()) {
    return { label: ext, dot: "var(--ink-secondary)" };
  }
  return { label: "文档", dot: "var(--ink-secondary)" };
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
        style={{ background: "color-mix(in srgb, #F59E0B 50%, var(--bg-card))" }}
      />
      <div
        className="absolute inset-x-0 top-[12px] bottom-0 rounded-[16px] rounded-tl-[6px]"
        style={{
          background: "color-mix(in srgb, #F59E0B 38%, var(--bg-card))",
        }}
      />

      {/* Peeking Crisp White Paper Sheets inside the folder pocket */}
      {(count > 0 || isMounted) && (
        <>
          <div
            className="absolute right-4 left-6 top-[16px] h-[54px] -rotate-[2deg] rounded-[9px] bg-[var(--bg-elevated)]/85 transition-transform duration-300 ease-out group-hover:-translate-y-1.5 group-hover:-rotate-[3deg]"
            style={{ boxShadow: "0 2px 8px rgba(15, 23, 42, 0.05)" }}
          />
          <div
            className="absolute right-6 left-4 top-[20px] h-[54px] rotate-[1.4deg] rounded-[9px] bg-[var(--bg-elevated)] p-2.5 transition-transform duration-300 ease-out group-hover:-translate-y-2.5 group-hover:rotate-[2deg]"
            style={{ boxShadow: "0 3px 10px rgba(15, 23, 42, 0.06)" }}
          >
            <div className="h-1 w-10 rounded-full bg-[var(--bg-raised)]" />
            <div className="mt-1.5 h-1 w-16 rounded-full bg-[var(--bg-card)]" />
          </div>
        </>
      )}

      {/* Front Frosted Neutral Pocket */}
      <div
        className="absolute inset-x-0 top-[34px] bottom-0 flex flex-col justify-between rounded-[15px] px-4 py-3 transition-shadow duration-200 group-hover:shadow-[0_12px_28px_-10px_rgba(15,23,42,0.12)]"
        style={{
          background: "linear-gradient(180deg, var(--bg-elevated), color-mix(in srgb, #F59E0B 10%, var(--bg-card)))",
          boxShadow: "var(--shadow-xs), inset 0 0 0 0.5px var(--edge-hairline)",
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
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--ink-muted)]" />
              )}
            </div>
          )}
          <span className="tp-tabular text-[11px] font-medium text-[var(--ink-tertiary)]">
            {isMounted ? "IDE" : `${count} 项`}
          </span>
        </div>

        <div className="truncate text-[11px] text-[var(--ink-tertiary)]">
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

type State = ReturnType<typeof useAppState>;
type HubData = Pick<State["snapshot"], "docs" | "docCategories" | "me" | "projects" | "bots" | "friends" | "mountedFolders">;

export function FilesHubShell(props: FilesHubShellProps) {
  const { snapshot, updateDocOptimistic, refreshSnapshot } = useAppState();
  const { docs, docCategories, me, projects, bots, friends, mountedFolders } = snapshot;
  const data = useMemo(() => ({ docs, docCategories, me, projects, bots, friends, mountedFolders }),
    [docs, docCategories, me, projects, bots, friends, mountedFolders]);
  return <Hub {...props} snapshot={data} updateDocOptimistic={updateDocOptimistic} refreshSnapshot={refreshSnapshot} />;
}

const Hub = memo(function Hub({
  snapshot,
  updateDocOptimistic,
  refreshSnapshot,
  initialFolderId = null,
  requestedFolderId = null,
  onClearRequestedFolderId,
  onFolderChange,
  onOpenDoc,
  onOpenMountedFolder,
}: FilesHubShellProps & Pick<State, "updateDocOptimistic" | "refreshSnapshot"> & { snapshot: HubData }) {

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
  const [listView, setListView] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const treeRef = useRef<HTMLDivElement>(null);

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
  // Keep just the current drag candidate. A rename or edit invalidates the prepared file.
  const dragPath = useRef<{
    key: string;
    controller: AbortController;
    pending: Promise<string | null>;
    path?: string;
  } | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    window.clearTimeout(noticeTimer.current);
    dragPath.current?.controller.abort();
    dragPath.current = null;
  }, []);

  const showNotice = useCallback((tone: "info" | "err", text: string) => {
    setNotice({ tone, text });
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 3400);
  }, []);

  const preparePath = useCallback((doc: DocItem) => {
    const key = JSON.stringify([doc.id, doc.docRev, doc.updatedAt, doc.title]);
    if (dragPath.current?.key === key) return dragPath.current;
    const controller = new AbortController();
    const pending = materializeDocPath(doc.id, controller.signal);
    const candidate: NonNullable<typeof dragPath.current> = { key, controller, pending };
    dragPath.current = candidate;
    void pending.then((path) => {
      if (path) candidate.path = path;
      else if (dragPath.current === candidate) dragPath.current = null;
    });
    return candidate;
  }, []);

  const dragBridge = typeof window === "undefined" ? undefined : window.threePace as DragBridge | undefined;
  const startDrag = (event: DragEvent, item: DocItem) => {
    if (!dragBridge?.startFileDrag) return;
    event.preventDefault();
    const candidate = preparePath(item);
    const start = (path: string | null) => {
      if (candidate.controller.signal.aborted || dragPath.current !== candidate) return;
      try {
        if (path) return dragBridge.startFileDrag!(path);
      } catch {
        // The preload may have disconnected while preparing the file.
      }
      showNotice("err", "无法拖出文件，请检查本地文件是否可用");
    };
    if (candidate.path) start(candidate.path);
    else void candidate.pending.then(start);
  };

  const reveal = async (item: DocItem | MountedFolder) => {
    setCardMenuId(null);
    const path = "rootPath" in item ? item.rootPath : await preparePath(item).pending;
    if (!path || !await runNativeAction("reveal", path)) showNotice("err", "无法在 Finder 中显示文件");
  };

  // Close menus on outside click or Escape
  useEffect(() => {
    if (!treeOpen && !previewDoc && !addMenuOpen && !filterPopoverOpen && !cardMenuId) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (treeOpen && !treeRef.current?.contains(target)) setTreeOpen(false);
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
        setPreviewDoc(null);
        setTreeOpen(false);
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
  }, [addMenuOpen, filterPopoverOpen, cardMenuId, treeOpen, previewDoc]);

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
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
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

    let latest: DocItem | null = null;
    let latestBot: DocItem | null = null;
    let recentCount = 0;
    const cutoff = Date.now() - 7 * 86_400_000;
    for (const doc of allDocs) {
      if (doc.kind === "folder") continue;
      if (doc.updatedAt >= cutoff) recentCount++;
      if (!latest || doc.updatedAt > latest.updatedAt) latest = doc;
      if ((doc.createdBy === "bot" || doc.createdByBotId) &&
          (!latestBot || doc.updatedAt > latestBot.updatedAt)) latestBot = doc;
    }
    const botDoc = latestBot ?? latest;
    const docBot =
      (botDoc?.createdByBotId ? bots.find((b) => b.id === botDoc.createdByBotId) : null) ?? primaryBot;

    const rootFolders = (childrenByParent.get("__root__") ?? []).filter((d) => d.kind === "folder");
    const reviewFolder =
      rootFolders.find((f) => (childrenByParent.get(f.id)?.length ?? 0) >= 7) ?? rootFolders[0] ?? null;
    const reviewFolderCount = reviewFolder ? childrenByParent.get(reviewFolder.id)?.length ?? 0 : 0;

    const folderCount = allDocs.length - categoryStats.totalFiles + (snapshot.mountedFolders?.length ?? 0);

    return {
      botDoc,
      docBot,
      reviewFolder,
      reviewFolderCount,
      recentCount,
      totalFiles: categoryStats.totalFiles,
      folderCount,
    };
  }, [allDocs, childrenByParent, categoryStats.totalFiles, snapshot.bots, snapshot.me.assistantBotId, snapshot.mountedFolders]);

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
        if (!matchesTypeFilter(d, typeFilter)) return false;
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

  const folderTree = useMemo(() => {
    if (!moveDoc && !treeOpen) return [] as Array<{ id: string; title: string; depth: number }>;
    const blocked = new Set<string>(moveDoc ? [moveDoc.id] : []);
    // Skipping a folder in the walk also skips all of its descendants.
    const out: Array<{ id: string; title: string; depth: number }> = [];
    const walk = (parentKey: string, depth: number) => {
      for (const child of childrenByParent.get(parentKey) ?? []) {
        if (!isFolderDoc(child) || blocked.has(child.id)) continue;
        blocked.add(child.id);
        out.push({ id: child.id, title: child.title, depth });
        walk(child.id, depth + 1);
      }
    };
    walk("__root__", 0);
    return out;
  }, [moveDoc, treeOpen, childrenByParent]);

  const currentFolder = currentFolderId ? docById.get(currentFolderId) ?? null : null;

  // The card wall and list share the same ordering. Mount only the visible rows and one
  // overscan row on either side. Keep the full scroll extent even when previews arrive.
  const gridRef = useRef<HTMLDivElement>(null);
  const totalDisplayedCount = visibleItems.length + visibleMountedFolders.length;
  const [viewport, setViewport] = useState({ top: -300, height: 800, width: 960 });
  const stride = listView ? 52 : 208; // 184px card + 24px gap
  const columns = listView ? 1 : Math.max(1, Math.floor((viewport.width + 20) / 216));
  const rowCount = Math.ceil(totalDisplayedCount / columns);
  const firstRow = Math.min(Math.max(0, rowCount - 1), Math.max(0, Math.floor(viewport.top / stride) - 1));
  const endRow = Math.min(rowCount, Math.max(firstRow + 1, Math.ceil((viewport.top + viewport.height) / stride) + 1));
  const start = firstRow * columns;
  const end = endRow * columns;
  const mounts = visibleMountedFolders.slice(start, end);
  const items = useMemo(() => visibleItems.slice(
    Math.max(0, start - visibleMountedFolders.length),
    Math.max(0, end - visibleMountedFolders.length),
  ), [visibleItems, start, end, visibleMountedFolders.length]);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    const scroller = grid?.parentElement;
    if (!grid || !scroller) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const width = grid.clientWidth;
      if (!width) return;
      const top = scroller.scrollTop - grid.offsetTop;
      const height = scroller.clientHeight;
      setViewport((prev) => {
        if (prev.width === width && prev.height === height &&
            Math.floor(prev.top / stride) === Math.floor(top / stride) &&
            Math.ceil((prev.top + height) / stride) === Math.ceil((top + height) / stride)) return prev;
        return { width, height, top };
      });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const resize = new ResizeObserver(schedule);
    resize.observe(scroller);
    resize.observe(grid);
    scroller.addEventListener("scroll", schedule, { passive: true });
    measure();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      scroller.removeEventListener("scroll", schedule);
    };
  }, [stride, totalDisplayedCount, currentFolderId, categoryStats.items.length]);

  const [previews, setPreviews] = useState(() => new Map<string, { rev: number; data: DocCardPreviewData }>());
  // Keep an equivalent batch stable across unrelated SSE snapshots. Only successful
  // responses count as cached, so an interrupted request never leaves a permanent blank card.
  const batch = JSON.stringify((listView ? [] : items).concat(previewDoc ? [previewDoc] : [])
    .filter((d) => d.kind !== "folder" && d.kind !== "pdf" && d.kind !== "file" && !isImageDoc(d))
    .map((d) => [d.id, d.updatedAt ?? 0]));
  useEffect(() => {
    const candidates: [string, number][] = JSON.parse(batch);
    const missing = new Map(candidates.filter(([id, rev]) => previews.get(id)?.rev !== rev));
    if (!missing.size) return;
    const controller = new AbortController();
    void (async () => {
      const ids = [...missing.keys()];
      const loaded = new Map<string, { rev: number; data: DocCardPreviewData }>();
      for (let i = 0; i < ids.length; i += 80) {
        const docIds = ids.slice(i, i + 80);
        const res = await fetch(`${API_ORIGIN}/api/docs/previews`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ docIds }),
          signal: controller.signal,
        });
        if (!res.ok) return;
        const body = await res.json();
        if (!body?.ok || !body.previews) return;
        for (const id of docIds) {
          const data = body.previews[id];
          if (data) loaded.set(id, { rev: missing.get(id)!, data });
        }
      }
      if (!controller.signal.aborted && loaded.size) {
        setPreviews((prev) => {
          const next = new Map(prev);
          for (const [id, value] of loaded) {
            next.delete(id);
            next.set(id, value);
          }
          while (next.size > Math.max(256, candidates.length)) next.delete(next.keys().next().value!);
          return next;
        });
      }
    })().catch(() => { /* A card still shows file metadata offline. */ });
    return () => controller.abort();
  }, [batch, previews]);

  const previewFor = (item: DocItem) => {
    const cached = previews.get(item.id);
    return cached?.rev === (item.updatedAt ?? 0) ? cached.data : undefined;
  };

  const navigateFolder = useCallback((id: string | null) => {
    setCurrentFolderId(id);
    setSearch("");
    setKindScope("all");
    setCategoryFilter("all");
    setTypeFilter("all");
    setProjectFilter("all");
    setSharedOnly(false);
    setPinnedOnly(false);
    setTreeOpen(false);
    setSelectedDocId(null);
    gridRef.current?.parentElement?.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    if (requestedFolderId) {
      navigateFolder(requestedFolderId);
      onClearRequestedFolderId?.();
    }
  }, [requestedFolderId, onClearRequestedFolderId, navigateFolder]);

  useEffect(() => {
    onFolderChange?.(currentFolderId);
  }, [currentFolderId, onFolderChange]);

  const goParentFolder = () => navigateFolder(currentFolder?.parentId ?? null);
  const exitToRoot = () => navigateFolder(null);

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

  const handleCreateDoc = async (kind: "folder" | (typeof CREATE_TILES)[number]["kind"]) => {
    setAddMenuOpen(false);
    const activeProjectId = projectFilter !== "all" ? projectFilter : null;
    const created = await desktopApi.createDoc({
      ...getDefaultDocCreatePayload(kind, undefined, activeProjectId),
      parentId: currentFolderId,
    });
    if (!created) {
      showNotice("err", "创建失败，请检查本机服务连接");
      return;
    }
    if (kind === "folder") {
      await refreshSnapshot();
      setKindScope("all");
      setSearch("");
      setCategoryFilter("all");
      setTypeFilter("all");
      setPinnedOnly(false);
      setSharedOnly(false);
      startInlineRename(created);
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
    const original = await getFullDoc(doc.id);
    if (!original) {
      showNotice("err", "无法获取原文件，已取消创建副本");
      return;
    }
    doc = original;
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
      ...(doc.unifiedPages ? { unifiedPages: doc.unifiedPages } : {}),
      ...(doc.pdfUrl ? { pdfUrl: doc.pdfUrl, pdfAttachmentId: doc.pdfAttachmentId, pdfFileName: doc.pdfFileName, pdfSizeBytes: doc.pdfSizeBytes } : {}),
      ...(doc.fileAttachmentId ? { fileAttachmentId: doc.fileAttachmentId } : {}),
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
        const path = await preparePath(doc).pending;
        if (!path) {
          showNotice("err", "无法准备本地文件路径");
          return;
        }
        let copied = false;
        if (typeof window.threePace?.copyFileToClipboard === "function") {
          copied = await window.threePace.copyFileToClipboard(path);
        } else if (typeof window.threePace?.copyFilesToClipboard === "function") {
          const multi = await window.threePace.copyFilesToClipboard([path]);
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
    [showNotice, preparePath],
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
        if (!await bridge.revealInFinder(data.mirrorDir)) {
          showNotice("err", "已同步文件，但无法打开访达目录");
          return;
        }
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


  const previewData = previewDoc ? previewFor(previewDoc) : undefined;
  const previewImageSrc = previewDoc && isImageDoc(previewDoc) ? resolveDocAssetUrl(previewDoc.fileUrl) : "";

  return (
    <div
      className="@container relative h-full w-full min-w-0 overflow-y-auto bg-[var(--bg-canvas)] px-[clamp(12px,4vw,44px)] py-9 text-[var(--ink-primary)]"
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
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-[var(--bg-elevated)]/80 backdrop-blur-[2px]">
          <div className="flex flex-col items-center gap-2 rounded-[20px] border-2 border-dashed border-[var(--ink-primary)]/30 bg-[var(--bg-elevated)] px-10 py-8 shadow-xl">
            <Upload size={26} className="text-[var(--ink-primary)]" />
            <div className="text-[14px] font-semibold text-[var(--ink-primary)]">松开即可上传到当前目录</div>
            <div className="text-[12px] text-[var(--ink-tertiary)]">支持 PDF、图片、文档、表格、压缩包等任意文件</div>
          </div>
        </div>
      )}

      {/* Subtle Toast Notice */}
      {notice && (
        <div
          className="fixed right-8 bottom-6 z-50 flex items-center gap-2 rounded-full px-4 py-2 text-[12.5px] font-medium shadow-lg"
          style={{
            background: notice.tone === "err" ? "var(--bg-elevated)" : "var(--ink-primary)",
            color: notice.tone === "err" ? "var(--status-danger)" : "var(--accent-ink)",
            border: notice.tone === "err" ? "0.5px solid var(--diff-del-edge)" : "none",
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
          className="app-no-drag cursor-pointer border-0 bg-transparent p-0 text-[26px] font-semibold tracking-[-0.03em] text-[var(--ink-primary)]"
        >
          文件
        </button>

        <div className="app-no-drag flex items-center gap-2">
          <div className="relative" ref={treeRef}>
            <button type="button" className="tp-icon-btn tp-icon-btn-md" aria-label="文件夹树"
              title="文件夹树" aria-expanded={treeOpen} onClick={() => setTreeOpen((v) => !v)}>
              <FolderTree size={15} />
            </button>
            {treeOpen && (
              <nav aria-label="文件夹树" className="tp-popover absolute top-full right-0 z-30 mt-2 max-h-[45vh] w-[238px] overflow-auto">
                <button className="tp-menu-item" onClick={exitToRoot}>全部文件</button>
                {folderTree.map(({ id, title, depth }) => (
                  <button key={id} className="tp-menu-item" data-highlighted={currentFolderId === id}
                    style={{ paddingLeft: 9 + Math.min(depth, 9) * 14 }} onClick={() => navigateFolder(id)}>
                    <Folder className="shrink-0" size={15} fill="#F59E0B" color="#D97706" />
                    <span className="flex-1 truncate">{title}</span>
                  </button>
                ))}
                {snapshot.mountedFolders?.map((folder) => (
                  <button key={folder.id} className="tp-menu-item" onClick={() => {
                    setTreeOpen(false);
                    onOpenMountedFolder(folder);
                  }}>
                    <FolderGit2 size={15} color="#D97706" />
                    <span className="flex-1 truncate">{folder.name}</span>
                  </button>
                ))}
              </nav>
            )}
          </div>
          <div role="group" aria-label="文件视图" className="flex shrink-0 items-center rounded-[9px] bg-[var(--bg-subtle)] p-0.5">
            <button type="button" className="tp-icon-btn tp-icon-btn-sm" title="卡片视图" aria-label="卡片视图"
              aria-pressed={!listView} style={!listView ? { background: "var(--bg-elevated)", boxShadow: "var(--shadow-xs)" } : undefined}
              onClick={() => setListView(false)}><LayoutGrid size={14} /></button>
            <button type="button" className="tp-icon-btn tp-icon-btn-sm" title="列表视图" aria-label="列表视图"
              aria-pressed={listView} style={listView ? { background: "var(--bg-elevated)", boxShadow: "var(--shadow-xs)" } : undefined}
              onClick={() => setListView(true)}><List size={15} /></button>
          </div>
          <div ref={addMenuRef} className="app-no-drag relative">
            <button
              type="button"
              onClick={() => setAddMenuOpen((v) => !v)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[var(--accent)] px-3.5 text-[12px] font-medium text-[var(--accent-ink)] transition-opacity hover:opacity-90"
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
                className="tp-popover absolute top-full right-0 z-30 mt-2 max-h-[70vh] w-[236px] overflow-auto"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setAddMenuOpen(false);
                    fileInputRef.current?.click();
                  }}
                  className="tp-menu-item !justify-start !text-[12.5px] font-medium"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[var(--bg-card)] text-[var(--ink-primary)]">
                    <Upload size={13.5} />
                  </span>
                  <span>上传文件</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCreateDoc("folder")}
                  className="tp-menu-item !justify-start !text-[12.5px] font-medium"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[var(--bg-card)] text-[#D97706]">
                    <FolderPlus size={13.5} />
                  </span>
                  <span>新建文件夹</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleMountFolderTrigger()}
                  className="tp-menu-item !justify-start !text-[12.5px] font-medium"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[var(--bg-card)] text-[#4F46E5]">
                    <FolderGit2 size={13.5} />
                  </span>
                  <span>挂载目录</span>
                </button>

                <div className="my-1.5 h-[0.5px] bg-[var(--bg-card)]" />
                <div className="px-2.5 py-1 text-[10.5px] font-medium text-[var(--ink-tertiary)]">
                  新建
                </div>

                {CREATE_TILES.map((tile) => {
                  const Icon = tile.icon;
                  return (
                    <button
                      key={tile.kind}
                      type="button"
                      onClick={() => void handleCreateDoc(tile.kind)}
                      className="tp-menu-item"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                          style={{ background: "var(--bg-card)", color: tile.color }}
                        >
                          <Icon size={13.5} strokeWidth={1.9} />
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                            {tile.title}
                          </div>
                          <div className="truncate text-[10.5px] text-[var(--ink-tertiary)]">{tile.sub}</div>
                        </div>
                      </div>
                      <ArrowUpRight size={12} className="shrink-0 text-[var(--ink-muted)]" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bot Collaboration Activity Strip (Always Anchored) */}
      <div className="mt-5 grid grid-cols-1 gap-3.5 select-none @md:grid-cols-3">
        {/* Card 1: Bot Latest Output / Update */}
        <button
          type="button"
          onClick={() => {
            if (botActivity.botDoc) onOpenDoc(botActivity.botDoc);
          }}
          className="group relative flex h-[108px] min-w-0 cursor-pointer flex-col justify-between overflow-hidden rounded-[18px] border-0 p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-12px_rgba(79,70,229,0.16)]"
          style={{
            background: "linear-gradient(145deg, color-mix(in srgb, #4F46E5 4%, var(--bg-canvas)), color-mix(in srgb, #4F46E5 10%, var(--bg-canvas)))",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#4F46E5]" />
              <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                {botActivity.docBot?.name || "Bot"} 协作动态
              </span>
            </div>
            <ArrowUpRight
              size={14}
              className="text-[var(--ink-secondary)] opacity-40 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
            />
          </div>

          <div className="flex items-center gap-2.5">
            {botActivity.docBot && (
              <div className="shrink-0">
                <BotAvatar bot={botActivity.docBot} size={32} state="idle" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
                {botActivity.botDoc?.title || "暂无最新产出"}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)]">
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
            if (botActivity.reviewFolder) navigateFolder(botActivity.reviewFolder.id);
          }}
          className="group relative flex h-[108px] min-w-0 cursor-pointer flex-col justify-between overflow-hidden rounded-[18px] border-0 p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-12px_rgba(217,119,6,0.16)]"
          style={{
            background: "linear-gradient(145deg, color-mix(in srgb, #F59E0B 4%, var(--bg-canvas)), color-mix(in srgb, #F59E0B 10%, var(--bg-canvas)))",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#D97706]" />
              <span className="text-[11px] font-medium text-[var(--ink-secondary)]">待你核查</span>
            </div>
            <ArrowUpRight
              size={14}
              className="text-[var(--ink-secondary)] opacity-40 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
            />
          </div>

          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--bg-elevated)]/85 text-[var(--status-warning)]">
              <FileCheck2 size={16} strokeWidth={1.9} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
                {botActivity.reviewFolder
                  ? `${botActivity.reviewFolder.title} 等目录`
                  : "全部资料已核查"}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)]">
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
            exitToRoot();
            setKindScope("file");
            setSortBy("updated");
          }}
          className="group relative flex h-[108px] min-w-0 cursor-pointer flex-col justify-between overflow-hidden rounded-[18px] border-0 p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-12px_rgba(5,150,105,0.16)]"
          style={{
            background: "linear-gradient(145deg, color-mix(in srgb, #059669 4%, var(--bg-canvas)), color-mix(in srgb, #059669 10%, var(--bg-canvas)))",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#059669]" />
              <span className="text-[11px] font-medium text-[var(--ink-secondary)]">近期同步</span>
            </div>
            <ArrowUpRight
              size={14}
              className="text-[var(--ink-secondary)] opacity-40 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
            />
          </div>

          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--bg-elevated)]/85 text-[#059669]">
              <Sparkles size={15.5} strokeWidth={1.9} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
                近 7 天活跃 {botActivity.recentCount} 份
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)]">
                共 {botActivity.folderCount} 个文件夹 · {botActivity.totalFiles} 份文件
              </div>
            </div>
          </div>
        </button>
      </div>

      {/* Editorial Toolbar Row */}
      <div
        className="mt-6 mb-4 flex flex-wrap items-center justify-between gap-3 pb-2.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        {currentFolderId ? (
          <div className="flex min-w-0 items-center gap-2 select-none">
            <button
              type="button"
              onClick={goParentFolder}
              title="返回上一级文件夹"
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-[var(--bg-card)] px-2.5 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <ArrowLeft size={13} strokeWidth={2} />
              <span>上一级</span>
            </button>
            <button
              type="button"
              onClick={exitToRoot}
              title="直接退出到根目录"
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2 text-[12px] font-medium text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <X size={12.5} strokeWidth={2} />
              <span>直接退出</span>
            </button>

            <span className="h-3.5 w-[1px] shrink-0 bg-[var(--bg-raised)]" />

            <div className="flex min-w-0 items-center gap-1 overflow-x-auto text-[13px]">
              <button
                type="button"
                onClick={exitToRoot}
                className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]"
              >
                全部
              </button>
              {breadcrumbs.map((b, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <span key={b.id} className="inline-flex shrink-0 items-center gap-1">
                    <ChevronRight size={13} className="text-[var(--ink-tertiary)]" />
                    <button
                      type="button"
                      onClick={() => navigateFolder(b.id)}
                      className="max-w-[160px] cursor-pointer truncate border-0 bg-transparent p-0 transition-colors hover:underline"
                      style={{
                        color: isLast ? "var(--ink-primary)" : "var(--ink-tertiary)",
                        fontWeight: isLast ? 600 : 450,
                      }}
                    >
                      {b.title}
                    </button>
                  </span>
                );
              })}
              <span className="tp-tabular ml-1.5 shrink-0 text-[12px] text-[var(--ink-tertiary)]">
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
                  onClick={() => {
                    setKindScope(tab.id);
                    if (tab.id === "folder") {
                      setCategoryFilter("all");
                      setTypeFilter("all");
                    }
                  }}
                  className="relative cursor-pointer border-0 bg-transparent px-0 py-1 text-[13px] transition-colors"
                  style={{
                    color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                    fontWeight: active ? 600 : 450,
                  }}
                >
                  {tab.label}
                  {active && (
                    <span className="absolute right-0 -bottom-[11px] left-0 h-[1.5px] rounded-full bg-[var(--accent)]" />
                  )}
                </button>
              );
            })}
            <span className="tp-tabular text-[12px] text-[var(--ink-tertiary)]">
              {totalDisplayedCount} 项
            </span>
          </div>
        )}

        {/* Right: Minimal Search + Single Clean Filter Popover + Finder Mirror */}
        <div className="flex min-w-0 max-w-full items-center gap-2">
          <button
            type="button"
            disabled={syncingMirror}
            onClick={() => void handleOpenFinderMirror()}
            title="在访达中打开 ~/3pace Files（可拖入边栏，供 Telegram / 微信直接选文件）"
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[var(--bg-card)] px-3 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-60"
          >
            {syncingMirror ? (
              <Loader2 size={12.5} className="animate-spin" />
            ) : (
              <FolderOpen size={12.5} />
            )}
            <span className="hidden whitespace-nowrap @md:inline">访达目录</span>
          </button>

          <div className="flex h-8 min-w-0 w-[196px] items-center gap-1.5 rounded-full bg-[var(--bg-card)] px-3 transition-colors focus-within:bg-[var(--bg-raised)]">
            <Search size={12.5} className="shrink-0 text-[var(--ink-tertiary)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="搜索文件"
              placeholder="搜索…"
              className="min-w-0 flex-1 border-0 bg-transparent text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-tertiary)]"
            />
            {search && (
              <button
                type="button"
                aria-label="清除搜索"
                onClick={() => setSearch("")}
                className="cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]"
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
              style={filterStyle(activeFilterCount > 0)}
            >
              <SlidersHorizontal size={12.5} />
              <span>筛选</span>
              {activeFilterCount > 0 && (
                <span className="ml-0.5 text-[10.5px] opacity-80">{activeFilterCount}</span>
              )}
            </button>

            {filterPopoverOpen && (
              <div
                className="absolute top-full right-0 z-30 mt-2 w-[276px] rounded-[16px] bg-[var(--bg-elevated)] p-4 shadow-[var(--shadow-popover)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">筛选与排序</span>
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
                      className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]"
                    >
                      重置
                    </button>
                  )}
                </div>

                {/* Type Filter */}
                <div className="mb-3">
                  <div className="mb-1.5 text-[11px] text-[var(--ink-tertiary)]">类型</div>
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
                        style={filterStyle(typeFilter === t.id)}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Project */}
                {activeProjects.length > 0 && (
                  <div className="mb-3">
                    <div className="mb-1.5 text-[11px] text-[var(--ink-tertiary)]">项目</div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setProjectFilter("all")}
                        className="cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium"
                        style={filterStyle(projectFilter === "all")}
                      >
                        全部
                      </button>
                      {activeProjects.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setProjectFilter(p.id)}
                          className="cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium"
                          style={filterStyle(projectFilter === p.id)}
                        >
                          {p.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Sort + Quick Toggles */}
                <div className="flex items-center justify-between gap-2 border-t border-[var(--edge-hairline)] pt-3">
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
                          background: sortBy === s.id ? "var(--ink-primary)" : "transparent",
                          color: sortBy === s.id ? "var(--accent-ink)" : "var(--ink-tertiary)",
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
                      style={filterStyle(pinnedOnly)}
                    >
                      星标
                    </button>
                    <button
                      type="button"
                      onClick={() => setSharedOnly((v) => !v)}
                      className="cursor-pointer rounded-md border-0 px-2 py-1 text-[11px] font-medium"
                      style={filterStyle(sharedOnly)}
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
            style={filterStyle(categoryFilter === "all")}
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
                onClick={() => { setKindScope("all"); setCategoryFilter(active ? "all" : cat.name); }}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium transition-colors"
                style={filterStyle(active)}
              >
                <span>{cat.name}</span>
                <span className="tp-tabular text-[11px] opacity-70">{cat.count}</span>
              </button>
            );
          })}
          {categoryStats.uncategorizedCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setKindScope("all");
                setCategoryFilter(categoryFilter === "__uncategorized__" ? "all" : "__uncategorized__");
              }}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium transition-colors"
              style={filterStyle(categoryFilter === "__uncategorized__")}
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
        <div className="py-20 text-center text-[13px] text-[var(--ink-tertiary)]">暂无匹配的文件</div>
      ) : (
        <div ref={gridRef}
          className={listView ? "grid grid-cols-1 auto-rows-[52px]" : "grid auto-rows-[184px] grid-cols-[repeat(auto-fill,minmax(min(196px,100%),1fr))] gap-x-5 gap-y-6"}
          style={{ paddingTop: firstRow * stride, paddingBottom: (rowCount - endRow) * stride + 56 }}
        >
          {/* Mounted Local Code Folders */}
          {mounts.map((folder) => {
            const menuKey = `mounted:${folder.id}`;
            const menuOpen = cardMenuId === menuKey;
            const projName = folder.projectId ? projectNameById.get(folder.projectId) : null;
            return (
              <div
                key={menuKey}
                className={`group relative flex min-w-0 flex-col text-left ${menuOpen ? "z-20" : ""}`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCardMenuId(menuKey);
                }}
              >
                <button
                  type="button"
                  onClick={() => onOpenMountedFolder(folder)}
                  className={listView
                    ? "tp-row flex h-full min-w-0 items-center gap-3 px-3 pr-12 text-left"
                    : "flex min-w-0 cursor-pointer flex-col border-0 bg-transparent p-0 text-left"}
                >
                  {listView ? <FolderGit2 size={22} color="#D97706" /> : (
                    <SculpturalFolderCard childrenDocs={[]} isMounted mountedPath={folder.rootPath} />
                  )}
                  <div className={listView ? "min-w-0 flex-1" : "mt-2.5 w-full px-1"}>
                    <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                      {folder.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-tertiary)]">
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
                    className={menuOpen ? CARD_ACTION : CARD_ACTION + " opacity-0"}
                  >
                    <MoreHorizontal size={13} />
                  </button>
                  {menuOpen && (
                    <div
                      className="tp-popover absolute top-7 right-0 z-30 w-[168px]"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setCardMenuId(null);
                          onOpenMountedFolder(folder);
                        }}
                        className="tp-menu-item !justify-start !text-[12px]"
                      >
                        <ExternalLink size={12.5} />
                        <span>在 IDE 中打开</span>
                      </button>
                      <button type="button" className="tp-menu-item" onClick={() => void reveal(folder)}>
                            <span className="flex items-center gap-2 text-[12px]">
                              <FolderOpen size={12.5} /> 在 Finder 中显示
                            </span>
                          </button>
                      <button
                        type="button"
                        onClick={() => void handleUnmountFolder(folder)}
                        className="tp-menu-item tp-menu-item-danger !justify-start !text-[12px]"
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
          {items.map((item) => {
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
                draggable={item.kind !== "folder" && !isRenaming && !!dragBridge?.startFileDrag}
                className={`group relative flex min-w-0 text-left transition-shadow ${menuOpen ? "z-20" : ""} ${listView
                  ? "items-center rounded-[10px] px-3 pr-28 hover:bg-[var(--bg-hover)]"
                  : "flex-col rounded-[16px]"} ${
                  isSelected && item.kind !== "folder" ? "ring-2 ring-[var(--ink-primary)]/20 ring-offset-2" : ""
                }`}
                onPointerEnter={() => {
                  if (dragBridge?.startFileDrag && item.kind !== "folder" && !isRenaming) preparePath(item);
                }}
                onMouseDown={(event) => {
                  if (event.button === 0 && dragBridge?.startFileDrag && item.kind !== "folder" && !isRenaming) preparePath(item);
                }}
                onDragStart={(event) => {
                  if (item.kind !== "folder" && !isRenaming) startDrag(event, item);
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
                  aria-label={item.title}
                  onFocus={() => {
                    if (item.kind !== "folder") setSelectedDocId(item.id);
                  }}
                  onClick={() => {
                    if (isRenaming) return;
                    if (item.kind === "folder") {
                      navigateFolder(item.id);
                    } else {
                      setSelectedDocId(item.id);
                      onOpenDoc(item);
                    }
                  }}
                  className={listView
                    ? "absolute inset-0 flex cursor-pointer items-center rounded-[10px] border-0 bg-transparent px-3"
                    : "flex min-w-0 cursor-pointer flex-col border-0 bg-transparent p-0 text-left"}
                >
                  {listView ? (
                    item.kind === "folder" ? <Folder size={22} fill="#F59E0B" color="#D97706" /> :
                    isImageDoc(item) && item.fileUrl ? (
                      <img src={resolveDocAssetUrl(item.fileUrl)} alt="" loading="lazy" decoding="async" draggable={false}
                        className="h-7 w-7 rounded-md object-cover ring-1 ring-[var(--edge-hairline)]" />
                    ) : item.kind === "sheet" ? <FileSpreadsheet size={21} color={meta?.dot} /> :
                      <FileText size={21} color={meta?.dot} />
                  ) : item.kind === "folder" ? (
                    <SculpturalFolderCard childrenDocs={kids} />
                  ) : (
                    <EditorialFileCardSurface doc={item} preview={previewFor(item)} />
                  )}
                </button>

                {/* Pinned Star Badge */}
                {item.pinned && (
                  <span
                    title="已星标置顶"
                    className={`pointer-events-none absolute z-10 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[#D97706] shadow-sm ${listView ? "top-4 right-24" : "top-2.5 left-2.5"}`}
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
                        className={menuOpen ? CARD_ACTION : CARD_ACTION + " opacity-0"}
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
                        className={menuOpen ? CARD_ACTION : CARD_ACTION + " opacity-0"}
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
                    className={menuOpen ? CARD_ACTION : CARD_ACTION + " opacity-0"}
                  >
                    <MoreHorizontal size={13} />
                  </button>

                  {menuOpen && (
                    <div
                      className="tp-popover absolute top-7 right-0 z-30 max-h-[min(440px,65vh)] w-[184px] overflow-y-auto"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      {item.kind !== "folder" && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setCardMenuId(null);
                              onOpenDoc(item);
                            }}
                            className="tp-menu-item !justify-start !text-[12px]"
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
                            className="tp-menu-item !justify-start !text-[12px]"
                          >
                            <Eye size={12.5} />
                            <span>快速预览</span>
                          </button>
                          <button type="button" className="tp-menu-item" onClick={() => void reveal(item)}>
                            <span className="flex items-center gap-2 text-[12px]">
                              <FolderOpen size={12.5} /> 在 Finder 中显示
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyFileToClipboard(item)}
                            className="tp-menu-item !text-[12px]"
                          >
                            <span className="flex items-center gap-2">
                              <ClipboardCopy size={12.5} />
                              <span>复制文件</span>
                            </span>
                            <span className="text-[10.5px] text-[var(--ink-tertiary)]">⌘C</span>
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
                            className="tp-menu-item !text-[12px]"
                          >
                            <span className="flex items-center gap-2">
                              <Tag size={12.5} />
                              <span>修改分类</span>
                            </span>
                            <ChevronRight
                              size={12}
                              className={`text-[var(--ink-tertiary)] transition-transform ${categorySubmenuOpen ? "rotate-90" : ""}`}
                            />
                          </button>
                          {categorySubmenuOpen && (
                            <div
                              className="mt-1 mb-1 rounded-[10px] bg-[var(--bg-panel)] p-1.5"
                              style={{ border: "0.5px solid var(--edge-hairline)" }}
                            >
                              <div className="max-h-[140px] space-y-0.5 overflow-y-auto">
                                {categoryStats.allCategoryNames.map((catName) => {
                                  const isCurr = (item.category ?? "").trim() === catName;
                                  return (
                                    <button
                                      key={catName}
                                      type="button"
                                      onClick={() => void handleChangeCategory(item, catName)}
                                      className="flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-[7px] border-0 bg-transparent px-2 py-1 text-left text-[11.5px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                                    >
                                      <span className="truncate">{catName}</span>
                                      {isCurr && <Check size={11.5} className="shrink-0 text-[var(--ink-primary)]" />}
                                    </button>
                                  );
                                })}
                                {(item.category ?? "").trim() && (
                                  <button
                                    type="button"
                                    onClick={() => void handleChangeCategory(item, null)}
                                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2 py-1 text-left text-[11.5px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                                  >
                                    <span>移至未分类</span>
                                  </button>
                                )}
                              </div>
                              <div className="mt-1.5 flex items-center gap-1 border-t border-[var(--edge-strong)] pt-1.5">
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
                                  className="min-w-0 flex-1 rounded-[6px] border border-[var(--edge-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                                />
                                <button
                                  type="button"
                                  disabled={!customCategoryDraft.trim()}
                                  onClick={() => {
                                    if (customCategoryDraft.trim()) {
                                      void handleChangeCategory(item, customCategoryDraft.trim());
                                    }
                                  }}
                                  className="shrink-0 cursor-pointer rounded-[6px] border-0 bg-[var(--accent)] px-2 py-1 text-[10.5px] font-medium text-[var(--accent-ink)] disabled:opacity-40"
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
                        className="tp-menu-item !justify-start !text-[12px]"
                      >
                        <Star size={12.5} fill={item.pinned ? "#D97706" : "none"} className={item.pinned ? "text-[#D97706]" : ""} />
                        <span>{item.pinned ? "取消星标" : "星标置顶"}</span>
                      </button>
                      {!isRemote && (
                        <button
                          type="button"
                          onClick={() => startInlineRename(item)}
                          className="tp-menu-item !justify-start !text-[12px]"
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
                          className="tp-menu-item !justify-start !text-[12px]"
                        >
                          <FolderInput size={12.5} />
                          <span>移动到…</span>
                        </button>
                      )}
                      {item.kind !== "folder" && (
                        <button
                          type="button"
                          onClick={() => void handleDuplicateDoc(item)}
                          className="tp-menu-item !justify-start !text-[12px]"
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
                          className="tp-menu-item !justify-start !text-[12px]"
                        >
                          <Share2 size={12.5} />
                          <span>分享权限</span>
                        </button>
                      )}
                      {!isRemote && (
                        <>
                          <div className="my-1 h-[0.5px] bg-[var(--bg-card)]" />
                          <button
                            type="button"
                            onClick={() => void handleDeleteDoc(item)}
                            className="tp-menu-item tp-menu-item-danger !justify-start !text-[12px]"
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
                <div className={listView
                  ? `ml-10 min-w-0 flex-1 ${isRenaming ? "relative" : "pointer-events-none"}`
                  : "mt-2.5 px-1"}>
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
                      className="w-full rounded-[6px] border border-[var(--ink-primary)]/30 bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[13px] font-medium text-[var(--ink-primary)] outline-none"
                    />
                  ) : (
                    <div
                      onDoubleClick={() => {
                        if (!isRemote) startInlineRename(item);
                      }}
                      className="truncate text-[13px] font-medium text-[var(--ink-primary)]"
                    >
                      {item.title}
                    </div>
                  )}
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-tertiary)]">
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
          className="tp-modal-backdrop"
          role="dialog" aria-modal="true" aria-label="快速预览"
          onClick={() => setPreviewDoc(null)}
        >
          <div
            className="tp-modal-panel h-[82vh] w-full max-w-[820px]"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex h-12 shrink-0 items-center justify-between px-5"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-[14px] font-semibold text-[var(--ink-primary)]">
                  {previewDoc.fileName || previewDoc.pdfFileName || previewDoc.title}
                </span>
                {getFileSize(previewDoc) > 0 && (
                  <span className="shrink-0 text-[11.5px] text-[var(--ink-tertiary)]">
                    {formatBytes(getFileSize(previewDoc))}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyFileToClipboard(previewDoc)}
                  className="tp-btn tp-btn-sm tp-btn-secondary"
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
                  className="tp-btn tp-btn-sm tp-btn-primary"
                >
                  <ExternalLink size={12} />
                  完整编辑
                </button>
                <button
                  type="button"
                  aria-label="关闭预览"
                  onClick={() => setPreviewDoc(null)}
                  className="tp-icon-btn tp-icon-btn-md"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[var(--bg-panel)] p-4">
              {previewImageSrc ? (
                <img
                  src={previewImageSrc}
                  alt={previewDoc.title}
                  className="max-h-full max-w-full rounded-[12px] object-contain shadow-sm"
                />
              ) : previewDoc.kind === "file" || previewDoc.kind === "pdf" ? (
                <FilesErrorBoundary>
                  <Suspense fallback={<span role="status">正在加载预览…</span>}>
                    {previewDoc.kind === "pdf"
                      ? <PdfPreview doc={previewDoc} readOnly />
                      : <ArchivePreview doc={previewDoc} readOnly />}
                  </Suspense>
                </FilesErrorBoundary>
              ) : (
                <div className="h-full w-full overflow-y-auto rounded-[12px] bg-[var(--bg-canvas)] p-6 text-[13.5px] leading-[1.7]">
                  {previewDoc.kind === "doc" || previewDoc.kind === "code" ? (
                    <pre className="m-0 whitespace-pre-wrap break-words font-sans">
                      {previewDoc.content && !/^[\s]*[\[{]/.test(previewDoc.content)
                        ? previewDoc.content.slice(0, 64000)
                        : [previewData?.heading, ...(previewData?.lines ?? previewData?.codeLines ?? [])]
                            .filter(Boolean).join("\n") || previewDoc.title}
                    </pre>
                  ) : previewData?.sheetRows?.length ? (
                    <table className="tp-tabular w-full border-collapse">
                      <tbody>{previewData.sheetRows.map((row, i) => (
                        <tr key={i}>{row.map((cell, j) => (
                          <td key={j} className="border border-[var(--edge-hairline)] p-2">{cell}</td>
                        ))}</tr>
                      ))}</tbody>
                    </table>
                  ) : (
                    <div className="mx-auto max-w-[400px]">
                      <EditorialFileCardSurface doc={previewDoc} preview={previewData} />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Move-to-Folder Modal */}
      {moveDoc && (
        <div
          className="tp-modal-backdrop"
          onClick={() => setMoveDoc(null)}
        >
          <div
            className="w-full max-w-[380px] overflow-hidden rounded-[18px] bg-[var(--bg-elevated)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="truncate text-[14px] font-semibold text-[var(--ink-primary)]">
                移动「{moveDoc.title}」
              </div>
              <button
                type="button"
                onClick={() => setMoveDoc(null)}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[var(--bg-card)] text-[var(--ink-secondary)]"
              >
                <X size={14} />
              </button>
            </div>
            <div className="max-h-[280px] space-y-1 overflow-y-auto">
              <button
                type="button"
                onClick={() => void handleMoveToFolder(null)}
                className="flex w-full cursor-pointer items-center justify-between rounded-[10px] border-0 bg-transparent px-3 py-2 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span>根目录（全部文件）</span>
                {!moveDoc.parentId && <span className="text-[11px] text-[var(--ink-tertiary)]">当前位置</span>}
              </button>
              {folderTree.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => void handleMoveToFolder(f.id)}
                  style={{ paddingLeft: 12 + f.depth * 14 }}
                  className="flex w-full cursor-pointer items-center justify-between rounded-[10px] border-0 bg-transparent py-2 pr-3 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <span className="truncate">{f.title}</span>
                  {moveDoc.parentId === f.id && <span className="text-[11px] text-[var(--ink-tertiary)]">当前位置</span>}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Manual Mount Local Folder Modal (fallback when native picker unavailable) */}
      {mountModalOpen && (
        <div
          className="tp-modal-backdrop"
          onClick={() => setMountModalOpen(false)}
        >
          <div
            className="w-full max-w-[400px] rounded-[18px] bg-[var(--bg-elevated)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="text-[14px] font-semibold text-[var(--ink-primary)]">挂载目录</div>
              <button
                type="button"
                onClick={() => setMountModalOpen(false)}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[var(--bg-card)] text-[var(--ink-secondary)]"
              >
                <X size={14} />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11.5px] text-[var(--ink-tertiary)]">本地目录绝对路径</label>
                <input
                  autoFocus
                  value={mountPathDraft}
                  onChange={(e) => setMountPathDraft(e.target.value)}
                  placeholder="/Users/you/Code/my-project"
                  className="w-full rounded-[10px] border border-[var(--edge-strong)] bg-[var(--bg-panel)] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] text-[var(--ink-tertiary)]">显示名称（可选）</label>
                <input
                  value={mountNameDraft}
                  onChange={(e) => setMountNameDraft(e.target.value)}
                  placeholder="留空则使用目录名"
                  className="w-full rounded-[10px] border border-[var(--edge-strong)] bg-[var(--bg-panel)] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setMountModalOpen(false)}
                  className="cursor-pointer rounded-full border-0 bg-[var(--bg-card)] px-4 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!mountPathDraft.trim() || mountBusy}
                  onClick={() => void handleSubmitMountModal()}
                  className="cursor-pointer rounded-full border-0 bg-[var(--accent)] px-4 py-1.5 text-[12px] font-medium text-[var(--accent-ink)] disabled:opacity-40"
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
        <FilesErrorBoundary>
          <Suspense fallback={<div role="status" className="tp-modal-backdrop">正在加载分享权限…</div>}>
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
          </Suspense>
        </FilesErrorBoundary>
      )}
    </div>
  );
});
