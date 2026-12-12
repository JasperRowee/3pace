import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { AlertTriangle, ArrowLeft, ExternalLink, FolderOpen, Loader2, RefreshCw } from "lucide-react";
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { isDocReadOnlyForLocalUser } from "./DocsLeftTree.tsx";
import { FilesHubShell } from "./FilesHubShell.tsx";
import { DOC_KIND_LABEL, isFileDoc, isFolderDoc } from "./docTemplates.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

/* -------------------------------------------------------------------------- */
/* Strictly Lazy-Loaded Editors & Viewers (ZERO eager heavy imports)          */
/* -------------------------------------------------------------------------- */

const LazyDocEditor = lazy(() =>
  import("./DocEditor.tsx").then((m) => ({ default: m.DocEditor })),
);
const LazySheetEditor = lazy(() =>
  import("./SheetEditor.tsx").then((m) => ({ default: m.SheetEditor })),
);
const LazyPdfFileViewer = lazy(() =>
  import("./PdfFileViewer.tsx").then((m) => ({ default: m.PdfFileViewer })),
);
const LazyPdfTemplateEditor = lazy(() =>
  import("./PdfTemplateEditor.tsx").then((m) => ({ default: m.PdfTemplateEditor })),
);
const LazyArchiveFileViewer = lazy(() =>
  import("./ArchiveFileViewer.tsx").then((m) => ({ default: m.ArchiveFileViewer })),
);
const LazyCodeIdeEditor = lazy(() =>
  import("./CodeIdeEditor.tsx").then((m) => ({ default: m.CodeIdeEditor })),
);
const LazyVectorBoardEditor = lazy(() =>
  import("./board-vector/VectorBoardEditor.tsx").then((m) => ({ default: m.VectorBoardEditor })),
);
const LazyUnifiedPresentUiEditor = lazy(() =>
  import("./present-ui/UnifiedPresentUiEditor.tsx").then((m) => ({ default: m.UnifiedPresentUiEditor })),
);
const LazyCodeInteractiveEditor = lazy(() =>
  import("./CodeInteractiveEditor.tsx").then((m) => ({ default: m.CodeInteractiveEditor })),
);
const LazyMediaEditorRoot = lazy(() =>
  import("./media/MediaEditorRoot.tsx").then((m) => ({ default: m.MediaEditorRoot })),
);

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

type ExtendedDocItem = DocItem & {
  fileUrl?: string | null;
  fileName?: string | null;
  fileAttachmentId?: string | null;
  pdfUrl?: string | null;
  pdfAttachmentId?: string | null;
};

function findFirstFileNode(nodes: LocalFileNode[]): LocalFileNode | null {
  for (const node of nodes) {
    if (node.kind === "file") return node;
  }
  for (const node of nodes) {
    if (node.kind === "dir" && node.children) {
      const found = findFirstFileNode(node.children);
      if (found) return found;
    }
  }
  return null;
}

function needsFullDocHydration(doc: DocItem): boolean {
  if (isFolderDoc(doc)) return false;
  if (doc.kind === "pdf" || isFileDoc(doc)) return false;
  if (doc.kind === "sheet") {
    return !Array.isArray(doc.sheets) || doc.sheets.length === 0;
  }
  return !doc.content || doc.content.length === 0;
}

function hasLocalOrAttachmentSource(doc: DocItem): boolean {
  const ext = doc as ExtendedDocItem;
  return Boolean(
    isFileDoc(doc) ||
      doc.kind === "pdf" ||
      ext.fileUrl ||
      ext.pdfUrl ||
      ext.fileAttachmentId ||
      ext.pdfAttachmentId,
  );
}

async function fetchFullDoc(docId: string, signal?: AbortSignal): Promise<DocItem | null> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}`, { signal });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as { doc?: DocItem } | DocItem | null;
    if (!data || typeof data !== "object") return null;
    if ("doc" in data && data.doc && typeof data.doc === "object") {
      return data.doc;
    }
    if ("id" in data && typeof data.id === "string") {
      return data as DocItem;
    }
    return null;
  } catch {
    return null;
  }
}

async function materializeDocPath(docId: string): Promise<string | null> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/materialize-path`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; filePath?: string } | null;
    if (res.ok && data?.ok && data.filePath) {
      return data.filePath;
    }
    return null;
  } catch {
    return null;
  }
}

async function openPathInSystemApp(absPath: string): Promise<boolean> {
  const desktopBridge = window.threePaceDesktop as
    | (typeof window.threePaceDesktop & { openPath?: (p: string) => Promise<boolean> })
    | undefined;
  if (typeof desktopBridge?.openPath === "function") {
    const ok = await desktopBridge.openPath(absPath).catch(() => false);
    if (ok) return true;
  }
  try {
    const res = await fetch(`${API_ORIGIN}/api/fs/open-path`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: absPath }),
    });
    if (res.ok) return true;
  } catch {
    // fall through to revealInFinder
  }
  if (typeof window.threePace?.revealInFinder === "function") {
    return window.threePace.revealInFinder(absPath).catch(() => false);
  }
  return false;
}

async function revealPathInFinder(absPath: string): Promise<boolean> {
  if (typeof window.threePace?.revealInFinder === "function") {
    return window.threePace.revealInFinder(absPath).catch(() => false);
  }
  return openPathInSystemApp(absPath);
}

/* -------------------------------------------------------------------------- */
/* Error Boundary                                                             */
/* -------------------------------------------------------------------------- */

interface EditorErrorBoundaryProps {
  resetKey: string;
  onBack: () => void;
  children: ReactNode;
}

interface EditorErrorBoundaryState {
  error: Error | null;
}

class EditorErrorBoundary extends Component<EditorErrorBoundaryProps, EditorErrorBoundaryState> {
  state: EditorErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): EditorErrorBoundaryState {
    return { error };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error is displayed gracefully in fallback UI
  }

  componentDidUpdate(prevProps: EditorErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
        style={{ background: "var(--bg-canvas)" }}
      >
        <div
          className="flex h-11 w-11 items-center justify-center rounded-[12px]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            color: "var(--status-danger)",
          }}
        >
          <AlertTriangle size={20} strokeWidth={1.7} />
        </div>
        <div className="text-[14px] font-medium" style={{ color: "var(--ink-primary)" }}>
          文件加载失败
        </div>
        <div className="max-w-[380px] text-[12.5px] leading-relaxed" style={{ color: "var(--ink-tertiary)" }}>
          {this.state.error.message || "该文件格式可能已损坏或暂不支持预览。"}
        </div>
        <div className="mt-1 flex items-center gap-2">
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="tp-press inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-medium cursor-pointer"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              color: "var(--ink-secondary)",
            }}
          >
            <RefreshCw size={13} strokeWidth={1.75} />
            <span>重试</span>
          </button>
          <button
            type="button"
            onClick={this.props.onBack}
            className="tp-press inline-flex h-8 items-center gap-1.5 rounded-[8px] border-0 px-3 text-[12.5px] font-medium cursor-pointer"
            style={{
              background: "var(--accent)",
              color: "var(--accent-ink)",
            }}
          >
            <ArrowLeft size={13} strokeWidth={1.75} />
            <span>返回文件</span>
          </button>
        </div>
      </div>
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Editor Suspense Fallback                                                   */
/* -------------------------------------------------------------------------- */

function EditorLoadingFallback({ label = "正在加载编辑器…" }: { label?: string }) {
  return (
    <div
      role="status"
      className="flex flex-1 flex-col items-center justify-center gap-2.5"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-tertiary)" }}
    >
      <Loader2 size={18} strokeWidth={1.8} className="animate-spin" />
      <span className="text-[12.5px]">{label}</span>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* LazyFilesWorkspace                                                         */
/* -------------------------------------------------------------------------- */

export default function LazyFilesWorkspace() {
  const {
    snapshot,
    activeDocId,
    activeLocalFile,
    openDocInWorkspace,
    closeDocInWorkspace,
    openLocalFileInWorkspace,
  } = useAppState();

  const [activeDocFolderId, setActiveDocFolderId] = useState<string | null>(null);
  const [requestedFolderId, setRequestedFolderId] = useState<string | null>(() => {
    if (activeDocId) {
      const target = snapshot.docs.find((d) => d.id === activeDocId);
      if (target && isFolderDoc(target)) return target.id;
    }
    return null;
  });

  const [optimisticDoc, setOptimisticDoc] = useState<DocItem | null>(null);
  const [hydratedDoc, setHydratedDoc] = useState<DocItem | null>(null);
  const [hydratingDocId, setHydratingDocId] = useState<string | null>(null);
  const [openedFolder, setOpenedFolder] = useState<MountedFolder | null>(() => {
    if (!activeLocalFile) return null;
    return snapshot.mountedFolders.find((f) => f.id === activeLocalFile.folderId) ?? null;
  });
  const [actionBusy, setActionBusy] = useState<"open" | "reveal" | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showActionNotice = useCallback((text: string) => {
    setActionNotice(text);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setActionNotice(null);
      noticeTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Sync mounted folder when activeLocalFile is triggered externally
  useEffect(() => {
    if (!activeLocalFile) return;
    const match = snapshot.mountedFolders.find((f) => f.id === activeLocalFile.folderId) ?? null;
    if (match) {
      setOpenedFolder(match);
    }
  }, [activeLocalFile, snapshot.mountedFolders]);

  // If external caller opened a folder doc via openDocInWorkspace, route into FilesHubShell folder view
  useEffect(() => {
    if (!activeDocId) return;
    const target = snapshot.docs.find((d) => d.id === activeDocId);
    if (target && isFolderDoc(target)) {
      setActiveDocFolderId(target.id);
      setRequestedFolderId(target.id);
      closeDocInWorkspace?.();
    }
  }, [activeDocId, snapshot.docs, closeDocInWorkspace]);

  // Clear optimisticDoc once it appears in snapshot
  useEffect(() => {
    if (optimisticDoc && snapshot.docs.some((d) => d.id === optimisticDoc.id)) {
      setOptimisticDoc(null);
    }
  }, [optimisticDoc, snapshot.docs]);

  const snapshotDoc = useMemo(() => {
    if (!activeDocId) return null;
    const found = snapshot.docs.find((d) => d.id === activeDocId && !isFolderDoc(d));
    if (found) return found;
    if (optimisticDoc && optimisticDoc.id === activeDocId && !isFolderDoc(optimisticDoc)) {
      return optimisticDoc;
    }
    return null;
  }, [activeDocId, snapshot.docs, optimisticDoc]);

  // Hydrate full doc body from GET /api/docs/:id when snapshot/lite stripped content/sheets
  useEffect(() => {
    if (!activeDocId || !snapshotDoc) {
      setHydratedDoc(null);
      setHydratingDocId(null);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const shouldBlock = needsFullDocHydration(snapshotDoc);

    if (shouldBlock) {
      setHydratingDocId(activeDocId);
    }

    void fetchFullDoc(activeDocId, controller.signal).then((full) => {
      if (cancelled) return;
      if (full) {
        setHydratedDoc(full);
      }
      setHydratingDocId((curr) => (curr === activeDocId ? null : curr));
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeDocId, snapshotDoc?.id]);

  // Merge hydrated full content with latest snapshot metadata
  const activeDoc = useMemo<DocItem | null>(() => {
    if (!snapshotDoc) return null;
    if (hydratedDoc && hydratedDoc.id === snapshotDoc.id) {
      return {
        ...hydratedDoc,
        ...snapshotDoc,
        content: snapshotDoc.content || hydratedDoc.content,
        sheets:
          Array.isArray(snapshotDoc.sheets) && snapshotDoc.sheets.length > 0
            ? snapshotDoc.sheets
            : hydratedDoc.sheets,
      };
    }
    return snapshotDoc;
  }, [snapshotDoc, hydratedDoc]);

  const activeDocReadOnly = useMemo(
    () => (activeDoc ? isDocReadOnlyForLocalUser(activeDoc, snapshot.me, snapshot.projects) : false),
    [activeDoc, snapshot.me, snapshot.projects],
  );

  const isFolderMode = Boolean(openedFolder || activeLocalFile);
  const isViewerOpen = Boolean(isFolderMode || activeDoc);

  const handleBackToFiles = useCallback(() => {
    if (activeDoc?.parentId?.trim()) {
      const parentId = activeDoc.parentId.trim();
      setActiveDocFolderId(parentId);
      setRequestedFolderId(parentId);
    }
    setOpenedFolder(null);
    setOptimisticDoc(null);
    setHydratedDoc(null);
    setHydratingDocId(null);
    setActionNotice(null);
    closeDocInWorkspace?.();
  }, [activeDoc?.parentId, closeDocInWorkspace]);

  // Cmd+[ / Ctrl+[ / Alt+ArrowLeft returns to FilesHubShell
  useEffect(() => {
    if (!isViewerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const isBackShortcut =
        (e.key === "[" && (e.metaKey || e.ctrlKey) && !e.altKey) ||
        (e.key === "ArrowLeft" && e.altKey && !e.metaKey && !e.ctrlKey);
      if (!isBackShortcut) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        Boolean(target?.isContentEditable);
      if (e.key === "ArrowLeft" && isEditable) return;
      e.preventDefault();
      handleBackToFiles();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isViewerOpen, handleBackToFiles]);

  const handleOpenDoc = useCallback(
    (doc: DocItem) => {
      if (isFolderDoc(doc)) {
        setActiveDocFolderId(doc.id);
        setRequestedFolderId(doc.id);
        return;
      }
      if (doc.parentId?.trim()) {
        setActiveDocFolderId(doc.parentId.trim());
      }
      setOpenedFolder(null);
      if (!snapshot.docs.some((d) => d.id === doc.id)) {
        setOptimisticDoc(doc);
      }
      openDocInWorkspace(doc.id);
    },
    [snapshot.docs, openDocInWorkspace],
  );

  const handleOpenMountedFolder = useCallback(
    async (folder: MountedFolder) => {
      closeDocInWorkspace?.();
      setHydratedDoc(null);
      setHydratingDocId(null);
      setOpenedFolder(folder);
      try {
        const nodes = await desktopApi.fetchFolderTree(folder.id);
        const firstFile = findFirstFileNode(nodes);
        if (firstFile) {
          openLocalFileInWorkspace({
            folderId: folder.id,
            folderName: folder.name,
            node: firstFile,
          });
        }
      } catch {
        // CodeIdeEditor can still open the folder cleanly
      }
    },
    [closeDocInWorkspace, openLocalFileInWorkspace],
  );

  const handleSystemOpen = useCallback(async () => {
    setActionBusy("open");
    try {
      let targetPath: string | null = null;
      if (isFolderMode) {
        targetPath = activeLocalFile?.node.absolutePath ?? openedFolder?.rootPath ?? null;
      } else if (activeDoc) {
        targetPath = await materializeDocPath(activeDoc.id);
      }
      if (!targetPath) {
        showActionNotice("暂无法获取本地文件路径");
        return;
      }
      const ok = await openPathInSystemApp(targetPath);
      if (!ok) {
        showActionNotice("无法使用系统应用打开该文件");
      }
    } finally {
      setActionBusy(null);
    }
  }, [isFolderMode, activeLocalFile, openedFolder, activeDoc, showActionNotice]);

  const handleRevealInFinder = useCallback(async () => {
    setActionBusy("reveal");
    try {
      let targetPath: string | null = null;
      if (isFolderMode) {
        targetPath = activeLocalFile?.node.absolutePath ?? openedFolder?.rootPath ?? null;
      } else if (activeDoc) {
        targetPath = await materializeDocPath(activeDoc.id);
      }
      if (!targetPath) {
        showActionNotice("暂无法定位本地文件");
        return;
      }
      const ok = await revealPathInFinder(targetPath);
      if (!ok) {
        showActionNotice("无法在 Finder 中显示该文件");
      }
    } finally {
      setActionBusy(null);
    }
  }, [isFolderMode, activeLocalFile, openedFolder, activeDoc, showActionNotice]);

  /* ------------------------------------------------------------------------ */
  /* Default View: 100% Original FilesHubShell (zero heavy editors loaded)    */
  /* ------------------------------------------------------------------------ */

  if (!isViewerOpen) {
    return (
      <div className="flex h-full w-full overflow-hidden">
        <FilesHubShell
          initialFolderId={activeDocFolderId}
          requestedFolderId={requestedFolderId}
          onClearRequestedFolderId={() => setRequestedFolderId(null)}
          onFolderChange={setActiveDocFolderId}
          onOpenDoc={handleOpenDoc}
          onOpenMountedFolder={(folder) => void handleOpenMountedFolder(folder)}
        />
      </div>
    );
  }

  /* ------------------------------------------------------------------------ */
  /* Active Viewer / Editor View                                              */
  /* ------------------------------------------------------------------------ */

  const headerTitle = isFolderMode
    ? activeLocalFile?.node.name || openedFolder?.name || "本地目录"
    : activeDoc?.title || "未命名文件";

  const headerKindLabel = isFolderMode
    ? "代码目录"
    : activeDoc
      ? (DOC_KIND_LABEL[activeDoc.kind] ?? activeDoc.kind)
      : "";

  const showSystemFileActions = isFolderMode || Boolean(activeDoc && hasLocalOrAttachmentSource(activeDoc));
  const isWaitingForHydration = !isFolderMode && Boolean(activeDoc && hydratingDocId === activeDoc.id);
  const errorResetKey = isFolderMode
    ? `folder:${openedFolder?.id ?? activeLocalFile?.folderId ?? ""}:${activeLocalFile?.node.absolutePath ?? ""}`
    : `doc:${activeDoc?.id ?? ""}`;

  const renderLazyEditor = () => {
    if (isFolderMode) {
      return (
        <LazyCodeIdeEditor
          selected={activeLocalFile}
          folder={openedFolder}
          onSelectFile={(sel) => {
            openLocalFileInWorkspace(sel);
          }}
        />
      );
    }

    if (!activeDoc) return null;

    if (isWaitingForHydration) {
      return <EditorLoadingFallback label="正在获取文档内容…" />;
    }

    if (activeDoc.kind === "pdf") {
      return <LazyPdfFileViewer key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />;
    }
    if (activeDoc.kind === "pdf_template") {
      return <LazyPdfTemplateEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />;
    }
    if (activeDoc.kind === "sheet") {
      return <LazySheetEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />;
    }
    if (isFileDoc(activeDoc)) {
      return <LazyArchiveFileViewer key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />;
    }
    if (activeDoc.kind === "board") {
      return <LazyVectorBoardEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />;
    }
    if (activeDoc.kind === "slide" || activeDoc.kind === "design") {
      return <LazyUnifiedPresentUiEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />;
    }
    if (activeDoc.kind === "code") {
      return <LazyCodeInteractiveEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />;
    }
    if (activeDoc.kind === "media") {
      return <LazyMediaEditorRoot key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />;
    }
    return <LazyDocEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />;
  };

  return (
    <div
      className="flex h-full w-full min-w-0 flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
    >
      {/* Crisp 44px single-row top bar */}
      <header
        className="flex h-[44px] shrink-0 items-center justify-between gap-3 px-3"
        style={{
          background: "var(--bg-canvas)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={handleBackToFiles}
            className="tp-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2 text-[12.5px] font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: "var(--ink-secondary)" }}
            title="返回文件列表 (⌘[)"
          >
            <ArrowLeft size={14} strokeWidth={1.8} />
            <span>返回文件</span>
          </button>

          <span
            aria-hidden="true"
            className="h-3.5 w-[0.5px] shrink-0"
            style={{ background: "var(--edge-strong)" }}
          />

          <span
            className="truncate text-[13px] font-medium"
            style={{ color: "var(--ink-primary)", maxWidth: "min(360px, 38vw)" }}
            title={headerTitle}
          >
            {headerTitle}
          </span>

          {headerKindLabel ? (
            <span
              className="shrink-0 rounded-[6px] px-1.5 py-0.5 text-[11px]"
              style={{
                background: "var(--bg-subtle)",
                color: "var(--ink-tertiary)",
              }}
            >
              {headerKindLabel}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {actionNotice ? (
            <span className="mr-1 text-[12px]" style={{ color: "var(--status-danger)" }}>
              {actionNotice}
            </span>
          ) : null}

          {showSystemFileActions ? (
            <>
              <button
                type="button"
                disabled={actionBusy !== null}
                onClick={() => void handleSystemOpen()}
                className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <ExternalLink size={13} strokeWidth={1.7} />
                <span>{actionBusy === "open" ? "打开中…" : "用系统应用打开"}</span>
              </button>
              <button
                type="button"
                disabled={actionBusy !== null}
                onClick={() => void handleRevealInFinder()}
                className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <FolderOpen size={13} strokeWidth={1.7} />
                <span>{actionBusy === "reveal" ? "定位中…" : "在 Finder 中显示"}</span>
              </button>
            </>
          ) : null}
        </div>
      </header>

      {/* Isolated Lazy Editor / Viewer Content */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <EditorErrorBoundary resetKey={errorResetKey} onBack={handleBackToFiles}>
          <Suspense fallback={<EditorLoadingFallback />}>{renderLazyEditor()}</Suspense>
        </EditorErrorBoundary>
      </div>
    </div>
  );
}
