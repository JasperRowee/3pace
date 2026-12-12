import type { DocItem, MountedFolder } from "@3pace/shared";
import { ArrowLeft, ExternalLink, FolderOpen, Loader2, Redo2, Undo2 } from "lucide-react";
import { Activity, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  FilesHubShell,
  FilesErrorBoundary,
  getFullDoc,
  materializeDocPath,
  runNativeAction,
  type NativeAction,
} from "./FilesHubShell.tsx";
import { DOC_KIND_LABEL, isFolderDoc, isRemoteSharedDoc } from "./docTemplates.ts";
import {
  EditorShellPopoverLayerContext,
  EditorShellToolbarSlotContext,
  useEditorShellHistoryHost,
} from "./shell/editorShellBridge.tsx";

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

function Loading({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-[var(--ink-tertiary)]">
      <Loader2 size={16} className="motion-safe:animate-spin" />
      {children}
    </div>
  );
}

// The full grant resolver lives in a tree UI module. Local files need neither that UI
// nor its ProjectLogo dependency. Shared documents always wait for the permission check.
const SharedViewer = lazy(async () => {
  const { isDocReadOnlyForLocalUser } = await import("./DocsLeftTree.tsx");
  return {
    default: function SharedViewer({ doc }: { doc: DocItem }) {
      const { snapshot } = useAppState();
      return <DocViewer doc={doc} readOnly={isDocReadOnlyForLocalUser(doc, snapshot.me, snapshot.projects)} />;
    },
  };
});

function DocViewer({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const props = { doc, readOnly };
  switch (doc.kind) {
    case "pdf": return <LazyPdfFileViewer {...props} />;
    case "pdf_template": return <LazyPdfTemplateEditor {...props} />;
    case "sheet": return <LazySheetEditor {...props} />;
    case "file": return <LazyArchiveFileViewer {...props} />;
    case "board": return <LazyVectorBoardEditor {...props} />;
    case "slide":
    case "design": return <LazyUnifiedPresentUiEditor {...props} />;
    case "code": return <LazyCodeInteractiveEditor {...props} />;
    case "media": return <LazyMediaEditorRoot {...props} />;
    case "doc": return <LazyDocEditor {...props} />;
    default: throw new Error("暂不支持此文件类型");
  }
}

// Each opening owns its request. Never mount an editor over a stripped body, even for one frame.
function DocumentSession({ id, summary, onBack }: {
  id: string;
  summary?: DocItem;
  onBack: () => void;
}) {
  const { snapshot } = useAppState();
  const me = snapshot.me as typeof snapshot.me & { nodeId?: string | null };
  const [full, setFull] = useState<DocItem>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // PDFs store an annotation layer in content, in addition to the actual file URL.
  const needsBody = !summary || (summary.kind === "file"
    ? !summary.fileUrl
    : summary.kind === "sheet" ? !summary.sheets?.length : !summary.content);

  useEffect(() => {
    if (!needsBody || full) return;
    const controller = new AbortController();
    void getFullDoc(id, controller.signal).then((doc) => {
      if (controller.signal.aborted) return;
      if (doc) setFull(doc);
      else setFailed(true);
    });
    return () => controller.abort();
  }, [id, needsBody, full, attempt]);

  const doc = useMemo(() => {
    if (!needsBody) return summary;
    if (!full || !summary) return full;
    // Keep live permissions/title. Empty arrays and strings in lite snapshots are placeholders.
    return {
      ...full,
      ...summary,
      content: full.content,
      sheets: full.sheets,
      slides: full.slides,
      unifiedPages: full.unifiedPages,
      boardNodes: full.boardNodes,
      boardBase: full.boardBase,
      boardTombstones: full.boardTombstones,
      fileUrl: full.fileUrl || summary.fileUrl,
      pdfUrl: full.pdfUrl || summary.pdfUrl || full.fileUrl || summary.fileUrl,
      pdfFileName: full.pdfFileName || summary.pdfFileName,
      fileName: full.fileName || summary.fileName,
    };
  }, [full, needsBody, summary]);

  const Viewer = doc && isRemoteSharedDoc(doc, me.irohNodeId ?? me.nodeId) ? SharedViewer : DocViewer;
  const info = doc ?? summary;
  const attachment = info?.kind === "file" || info?.kind === "pdf" ||
    Boolean(info?.fileUrl || info?.pdfUrl || info?.fileAttachmentId || info?.pdfAttachmentId);
  return (
    <ViewerFrame
      title={info?.fileName || info?.pdfFileName || info?.title || "未命名文件"}
      kind={info ? DOC_KIND_LABEL[info.kind] : undefined}
      docId={id}
      canOpen={attachment}
      onBack={onBack}
    >
      {doc ? <Viewer doc={doc} /> : failed ? (
        <div role="alert" className="flex flex-1 items-center justify-center gap-3 text-[13px]">
          暂时无法获取文件内容
          <button className="tp-btn tp-btn-sm tp-btn-secondary" onClick={() => {
            setFailed(false);
            setAttempt((value) => value + 1);
          }}>重试</button>
        </div>
      ) : <Loading>正在获取文件内容…</Loading>}
    </ViewerFrame>
  );
}

function ViewerFrame({ title, kind, docId, localPath, canOpen, onBack, children }: {
  title: string;
  kind?: string;
  docId?: string;
  localPath?: string;
  canOpen: boolean;
  onBack: () => void;
  children: ReactNode;
}) {
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const { Provider, history } = useEditorShellHistoryHost();
  const [busy, setBusy] = useState<NativeAction | null>(null);
  const [notice, setNotice] = useState("");
  const action = useRef<AbortController | null>(null);

  useEffect(() => {
    setNotice("");
    setBusy(null);
    return () => action.current?.abort();
  }, [docId, localPath]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const back = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if (event.key === "[" && (event.metaKey || event.ctrlKey) && !event.altKey ||
          event.key === "ArrowLeft" && event.altKey && !event.ctrlKey && !event.metaKey &&
          !(target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea")))) {
        event.preventDefault();
        onBack();
      }
    };
    window.addEventListener("keydown", back);
    return () => window.removeEventListener("keydown", back);
  }, [onBack]);

  const perform = async (name: NativeAction) => {
    const controller = new AbortController();
    action.current = controller;
    setBusy(name);
    setNotice("");
    const path = localPath || (docId && await materializeDocPath(docId, controller.signal));
    if (controller.signal.aborted) return;
    const ok = path && await runNativeAction(name, path);
    if (controller.signal.aborted) return;
    if (!ok) setNotice(name === "open" ? "无法用系统应用打开文件" : "无法在 Finder 中显示文件");
    setBusy(null);
  };

  return (
    <div className="@container relative flex h-full min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]">
      <header data-editor-shell-bar className="flex h-[44px] shrink-0 items-center gap-1 px-2"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <button type="button" onClick={onBack} className="tp-btn tp-btn-sm tp-btn-ghost shrink-0"
          title="返回文件 (⌘[)" aria-label="返回文件">
          <ArrowLeft size={14} /><span className="hidden @md:inline">返回文件</span>
        </button>
        <span className="mx-1 h-3.5 w-px shrink-0 bg-[var(--edge-strong)]" />
        <span className="min-w-0 shrink-0 truncate text-[13px] font-medium" title={title}
          style={{ maxWidth: "min(360px, 32cqw)" }}>{title}</span>
        {kind && <span className="hidden shrink-0 rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--ink-tertiary)] @3xl:inline">{kind}</span>}
        <div ref={setToolbar} className="mx-1 flex h-full min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden [scrollbar-width:none]"
          onWheel={(event) => {
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
          }}
          onFocus={(event) => event.target.scrollIntoView({ block: "nearest", inline: "nearest" })}
        />
        {history.saving && <span role="status" className="text-[11px] text-[var(--ink-muted)]">保存中…</span>}
        {(history.canUndo || history.canRedo) && (
          <>
            <button type="button" className="tp-icon-btn tp-icon-btn-sm" title="撤销" disabled={!history.canUndo} onClick={history.onUndo}><Undo2 size={14} /></button>
            <button type="button" className="tp-icon-btn tp-icon-btn-sm" title="重做" disabled={!history.canRedo} onClick={history.onRedo}><Redo2 size={14} /></button>
          </>
        )}
        {canOpen && (
          <button type="button" className="tp-btn tp-btn-sm tp-btn-secondary shrink-0" disabled={!!busy}
            onClick={() => void perform("open")} aria-label="用系统应用打开" title="用系统应用打开">
            <ExternalLink size={13} /><span className="hidden @2xl:inline">{busy === "open" ? "打开中…" : "用系统应用打开"}</span>
          </button>
        )}
        <button type="button" className="tp-btn tp-btn-sm tp-btn-secondary shrink-0" disabled={!!busy}
          onClick={() => void perform("reveal")} aria-label="在 Finder 中显示" title="在 Finder 中显示">
          <FolderOpen size={13} /><span className="hidden @2xl:inline">{busy === "reveal" ? "定位中…" : "在 Finder 中显示"}</span>
        </button>
      </header>
      <div ref={setLayer} className="pointer-events-none absolute inset-0 z-50" />
      {notice && <span role="alert" className="tp-popover absolute top-12 right-2 z-50 text-[12px] text-[var(--status-danger)]">{notice}</span>}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <FilesErrorBoundary>
          <Suspense fallback={<Loading>正在打开文件…</Loading>}>
            <Provider>
              <EditorShellToolbarSlotContext.Provider value={toolbar}>
                <EditorShellPopoverLayerContext.Provider value={layer}>{children}</EditorShellPopoverLayerContext.Provider>
              </EditorShellToolbarSlotContext.Provider>
            </Provider>
          </Suspense>
        </FilesErrorBoundary>
      </div>
    </div>
  );
}

export default function LazyFilesWorkspace({ active = true }: { active?: boolean }) {
  const { snapshot, activeDocId, activeLocalFile, openDocInWorkspace, closeDocInWorkspace, openLocalFileInWorkspace } = useAppState();
  const [created, setCreated] = useState<DocItem>();
  const [mounted, setMounted] = useState<MountedFolder>();
  const [requestedFolder, setRequestedFolder] = useState<string | null>(null);

  const summary = useMemo(() => activeDocId ? snapshot.docs.find((doc) => doc.id === activeDocId) : undefined,
    [activeDocId, snapshot.docs]);
  const doc = summary ?? (created?.id === activeDocId ? created : undefined);
  const folderId = doc && isFolderDoc(doc) ? doc.id : null;

  useEffect(() => {
    if (!active) return;
    if (folderId) {
      setRequestedFolder(folderId);
      closeDocInWorkspace?.();
    }
    if (mounted && (activeDocId || activeLocalFile)) setMounted(undefined);
    if (created && (summary || created.id !== activeDocId)) setCreated(undefined);
  }, [active, folderId, closeDocInWorkspace, activeDocId, activeLocalFile, summary, created, mounted]);

  const clearFolder = useCallback(() => setRequestedFolder(null), []);
  const back = useCallback(() => {
    setCreated(undefined);
    setMounted(undefined);
    closeDocInWorkspace?.();
  }, [closeDocInWorkspace]);
  const open = useCallback((item: DocItem) => {
    if (isFolderDoc(item)) return setRequestedFolder(item.id);
    setMounted(undefined);
    if (!snapshot.docs.some((d) => d.id === item.id)) setCreated(item);
    openDocInWorkspace(item.id);
  }, [openDocInWorkspace, snapshot.docs]);
  // The IDE fetches its own tree. A second request here could reopen a folder after Back.
  const openMount = useCallback((folder: MountedFolder) => {
    closeDocInWorkspace?.();
    setMounted(folder);
  }, [closeDocInWorkspace]);

  const local = activeLocalFile;
  const folder = local ? snapshot.mountedFolders.find((f) => f.id === local.folderId) ?? null : mounted ?? null;
  const documentId = folderId ? null : activeDocId;
  const viewing = Boolean(documentId || local || folder);

  return (
    <>
      <Activity mode={active && !viewing ? "visible" : "hidden"}>
        <FilesHubShell
          requestedFolderId={requestedFolder}
          onClearRequestedFolderId={clearFolder}
          onOpenDoc={open}
          onOpenMountedFolder={openMount}
        />
      </Activity>
      {active && documentId ? (
        <DocumentSession key={documentId} id={documentId} summary={doc} onBack={back} />
      ) : active && (local || folder) ? (
        <ViewerFrame title={local?.node.name || folder?.name || "本地目录"} kind="代码目录"
          localPath={local?.node.absolutePath || folder?.rootPath} canOpen onBack={back}>
          <LazyCodeIdeEditor selected={local} folder={folder} onSelectFile={openLocalFileInWorkspace} />
        </ViewerFrame>
      ) : null}
    </>
  );
}
