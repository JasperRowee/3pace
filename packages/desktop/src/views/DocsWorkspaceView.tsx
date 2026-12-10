import { useDocDraft } from "./docs/DocSaveStatus";
import {
  canFileAccessManage,
  canFileAccessWrite,
  normalizeFileAccessLevel,
  type DocItem,
  type DocKind,
  type EditorKind,
  type EditorSaveState,
  type EditorShellMoreAction,
  type LocalFileNode,
  type MountedFolder,
  type Project,
  type UserProfile,
} from "@3pace/shared";
import { Button, SplitPane } from "@3pace/ui";
import {
  ExternalLink,
  FileText,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "../components/Page.tsx";
import { ShareAccessModal } from "../components/ShareAccessModal.tsx";
import { copyItemsToSystemClipboard, desktopApi, normalizeNodeId } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { ArchiveFileViewer } from "./docs/ArchiveFileViewer.tsx";
import { VectorBoardEditor } from "./docs/board-vector/VectorBoardEditor.tsx";
import { CodeIdeEditor } from "./docs/CodeIdeEditor.tsx";
import { CodeInteractiveEditor } from "./docs/CodeInteractiveEditor.tsx";
import { DocEditor } from "./docs/DocEditor.tsx";
import { DocsAiSidePanel } from "./docs/DocsAiSidePanel.tsx";
import { FilesHubShell } from "./docs/FilesHubShell.tsx";
import { SlideEditorRoot, requestSlideExport } from "./docs/slide/SlideEditorRoot.tsx";
import { UnifiedPresentUiEditor } from "./docs/present-ui/UnifiedPresentUiEditor.tsx";
import { DocsLeftTree, isDocReadOnlyForLocalUser, isDocSharedWithMe, type DocsNavFilter } from "./docs/DocsLeftTree.tsx";
import { MediaEditorRoot } from "./docs/media/MediaEditorRoot.tsx";
import { UiDesignCanvas } from "./docs/UiDesignCanvas.tsx";
import { UnifiedDocumentWorkspace, isUnifiedDocumentKind } from "./docs/unified/UnifiedDocumentWorkspace.tsx";
import { ImageEditor } from "./docs/design/ImageEditor.tsx";
import { editableImageOf } from "./docs/design/imageModel.ts";
import { newDesignContent } from "./docs/design/newDesignScene.ts";
import { EditorShell } from "./docs/shell/EditorShell.tsx";
import { InlineDiffGutter } from "./docs/shell/InlineDiffGutter.tsx";
import { docUsesInPlaceReview } from "./docs/doc/reviewEntry.ts";
import { VersionsPopover } from "./docs/shell/VersionsPopover.tsx";
import { useEditorShellHistoryHost } from "./docs/shell/editorShellBridge.tsx";
import { useHeadVersionId } from "./docs/shell/headVersion.ts";
import { countPendingHunks } from "../lib/docVaultApi.ts";
import { DOC_KIND_LABEL, getDefaultDocCreatePayload, isFileDoc, isFolderDoc } from "./docs/docTemplates.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const KIND_LABEL: Record<string, string> = DOC_KIND_LABEL;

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

function resolveDocOwnerMeta(
  doc: DocItem,
  me: UserProfile,
  projects: Project[],
  localNodeId: string | null,
): {
  isOwner: boolean;
  ownerName: string;
  sharedByName?: string;
  badgeText: string;
  roleLabel?: "管理员" | "维护者" | "仅查看";
  canManageShare: boolean;
} {
  const isRemote = isDocSharedWithMe(doc, localNodeId);
  if (!isRemote) {
    const grantCount = doc.visibility === "shared" ? (doc.grants?.length ?? 0) : 0;
    return {
      isOwner: true,
      ownerName: doc.ownerName || me.name || "我",
      badgeText: grantCount > 0 ? `我的 · 已共享给 ${grantCount} 人` : "我的",
      canManageShare: true,
    };
  }
  const sharer = doc.sharedByName || doc.ownerName || "好友";
  const myIds = new Set(
    [me.id, me.irohNodeId, me.name]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .flatMap((v) => {
        const trimmed = v.trim().toLowerCase();
        const normNode = normalizeNodeId(v);
        return normNode && normNode !== trimmed ? [trimmed, normNode] : [trimmed];
      }),
  );
  const grants = Array.isArray(doc.grants) ? doc.grants : [];
  const selfGrant = grants.find((g) => {
    if (g.targetKind !== "friend") return false;
    const rawTarget = (g.targetId ?? "").trim().toLowerCase();
    const normTarget = normalizeNodeId(g.targetId);
    const normName = (g.targetName ?? "").trim().toLowerCase();
    return (
      rawTarget === "me" ||
      (rawTarget.length > 0 && myIds.has(rawTarget)) ||
      (normTarget.length > 0 && myIds.has(normTarget)) ||
      (normName.length > 0 && myIds.has(normName))
    );
  });
  const projectGrant =
    !selfGrant && doc.projectId
      ? grants.find((g) => g.targetKind === "project" && g.targetId === doc.projectId)
      : undefined;
  const matched = selfGrant ?? projectGrant;
  const project = doc.projectId ? projects.find((p) => p.id === doc.projectId) : null;
  const policyBlocksWrite =
    project?.contentPolicy &&
    !(doc.kind === "sheet"
      ? project.contentPolicy.allowMemberSheetWrite
      : project.contentPolicy.allowMemberDocEdit);

  let roleLabel: "管理员" | "维护者" | "仅查看" = "仅查看";
  let canManageShare = false;
  if (matched) {
    const norm = normalizeFileAccessLevel(matched.access);
    if (canFileAccessManage(norm)) {
      roleLabel = "管理员";
      canManageShare = true;
    } else if (canFileAccessWrite(norm) && !policyBlocksWrite) {
      roleLabel = "维护者";
    }
  } else if (doc.visibility === "shared" && (doc.projectId || doc.groupId) && !policyBlocksWrite) {
    roleLabel = "维护者";
  }

  return {
    isOwner: false,
    ownerName: doc.ownerName || sharer,
    sharedByName: sharer,
    badgeText: `来自 ${sharer}`,
    roleLabel,
    canManageShare,
  };
}

export function DocsWorkspaceView() {
  const {
    snapshot,
    activeDocId,
    activeLocalFile,
    openDocInWorkspace,
    closeDocInWorkspace,
    openLocalFileInWorkspace,
    docsAiPanelOpen,
    setDocsAiPanelOpen,
    docsAiThreadId,
    setDocsSelectionLabel,
    setCapsuleDetached,
    sendMessage,
    updateDocOptimistic,
    refreshSnapshot,
  } = useAppState();

  const [inWall, setInWall] = useState(() => {
    if (activeLocalFile) return false;
    if (activeDocId) {
      const target = snapshot.docs.find((d) => d.id === activeDocId);
      if (!target || !isFolderDoc(target)) return false;
    }
    return true;
  });
  const [navFilter, setNavFilter] = useState<DocsNavFilter>({ kind: "all" });
  const [openedFolderId, setOpenedFolderId] = useState<string | null>(activeLocalFile?.folderId ?? null);
  const [activeDocFolderId, setActiveDocFolderId] = useState<string | null>(null);
  const [requestedDocFolderId, setRequestedDocFolderId] = useState<string | null>(() => {
    if (activeDocId) {
      const target = snapshot.docs.find((d) => d.id === activeDocId);
      if (target && isFolderDoc(target)) return target.id;
    }
    return null;
  });
  const [leftTreeVisible, setLeftTreeVisible] = useState(false);
  const [aiWidth, setAiWidth] = useState(344);
  const [shareOpen, setShareOpen] = useState(false);
  const [deletingDoc, setDeletingDoc] = useState(false);
  const [workspaceNotice, setWorkspaceNotice] = useState<{ tone: "err" | "info"; text: string } | null>(null);
  const [optimisticCreatedDoc, setOptimisticCreatedDoc] = useState<DocItem | null>(null);

  const prevDocIdRef = useRef<string | null>(activeDocId);
  const titleTimerRef = useRef<number | null>(null);
  const pendingTitleRef = useRef<{ docId: string; title: string } | null>(null);

  const showWorkspaceNotice = useCallback((tone: "err" | "info", text: string) => {
    setWorkspaceNotice({ tone, text });
    window.setTimeout(() => {
      setWorkspaceNotice((curr) => (curr?.text === text ? null : curr));
    }, 3600);
  }, []);

  // When a local file is opened from outside (e.g. RightDock or DocsLeftTree), leave card wall
  useEffect(() => {
    if (activeLocalFile) {
      setOpenedFolderId(activeLocalFile.folderId);
      setInWall(false);
    }
  }, [activeLocalFile]);

  // When user opens a Doc from chat/cards/command palette, exit File Hub into the real editor.
  // If the target doc is a native folder, open it inside FilesHubShell rather than a doc editor.
  useEffect(() => {
    if (activeDocId && activeDocId !== prevDocIdRef.current && !activeLocalFile) {
      setOpenedFolderId(null);
      const targetDoc = snapshot.docs.find((d) => d.id === activeDocId);
      if (targetDoc && isFolderDoc(targetDoc)) {
        setRequestedDocFolderId(targetDoc.id);
        setInWall(true);
      } else {
        setInWall(false);
      }
    }
    prevDocIdRef.current = activeDocId;
  }, [activeDocId, activeLocalFile, snapshot.docs]);

  useEffect(() => {
    if (optimisticCreatedDoc && snapshot.docs.some((d) => d.id === optimisticCreatedDoc.id)) {
      setOptimisticCreatedDoc(null);
    }
  }, [optimisticCreatedDoc, snapshot.docs]);

  const serverDoc =
    snapshot.docs.find((d) => d.id === activeDocId && !isFolderDoc(d)) ??
    (optimisticCreatedDoc && optimisticCreatedDoc.id === activeDocId && !isFolderDoc(optimisticCreatedDoc)
      ? optimisticCreatedDoc
      : undefined) ??
    snapshot.docs.find((d) => !isFolderDoc(d)) ??
    snapshot.docs[0];
  const draft = useDocDraft(serverDoc?.id ?? "");
  const activeDoc = useMemo(() => serverDoc && draft ? { ...serverDoc, ...draft.patch } : serverDoc, [serverDoc, draft]);
  const [titleDraft, setTitleDraft] = useState(activeDoc?.title ?? "");

  const activeDocParentFolder = useMemo(() => {
    const candidateId = activeDoc?.parentId?.trim() || activeDocFolderId;
    if (!candidateId) return null;
    const match = snapshot.docs.find((d) => d.id === candidateId && isFolderDoc(d));
    return match ?? null;
  }, [activeDoc?.parentId, activeDocFolderId, snapshot.docs]);

  const handleReturnToWall = useCallback(() => {
    setOpenedFolderId(null);
    if (activeDocParentFolder) {
      setActiveDocFolderId(activeDocParentFolder.id);
      setRequestedDocFolderId(activeDocParentFolder.id);
    }
    closeDocInWorkspace?.();
    setInWall(true);
  }, [activeDocParentFolder, closeDocInWorkspace]);

  // Support Cmd+[ / Ctrl+[ / Alt+ArrowLeft inside an open doc/sheet to go back to its parent folder
  useEffect(() => {
    if (inWall) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || shareOpen) return;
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
      handleReturnToWall();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inWall, shareOpen, handleReturnToWall]);

  const flushTitleEdit = useCallback(() => {
    if (titleTimerRef.current !== null) {
      window.clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    const pending = pendingTitleRef.current;
    pendingTitleRef.current = null;
    if (pending) {
      void updateDocOptimistic(pending.docId, { title: pending.title });
    }
  }, [updateDocOptimistic]);

  useEffect(() => {
    flushTitleEdit();
    setTitleDraft(activeDoc?.title ?? "");
  }, [activeDoc?.id, flushTitleEdit]);

  useEffect(() => {
    if (!pendingTitleRef.current && activeDoc && activeDoc.title !== titleDraft) {
      setTitleDraft(activeDoc.title);
    }
  }, [activeDoc?.title]);

  useEffect(() => {
    return () => {
      if (titleTimerRef.current !== null) {
        window.clearTimeout(titleTimerRef.current);
        titleTimerRef.current = null;
      }
      const pending = pendingTitleRef.current;
      pendingTitleRef.current = null;
      if (pending) {
        void updateDocOptimistic(pending.docId, { title: pending.title });
      }
    };
  }, [updateDocOptimistic]);

  const handleTitleChange = (nextTitle: string) => {
    if (!activeDoc || activeDocReadOnly) return;
    setTitleDraft(nextTitle);
    pendingTitleRef.current = { docId: activeDoc.id, title: nextTitle };
    if (titleTimerRef.current !== null) {
      window.clearTimeout(titleTimerRef.current);
    }
    titleTimerRef.current = window.setTimeout(() => {
      titleTimerRef.current = null;
      const pending = pendingTitleRef.current;
      pendingTitleRef.current = null;
      if (pending) {
        void updateDocOptimistic(pending.docId, { title: pending.title });
      }
    }, 350);
  };

  const handleOpenExternalLocalFile = useCallback(
    async (absPath: string) => {
      const desktopBridge = window.threePaceDesktop as
        | (typeof window.threePaceDesktop & { openPath?: (p: string) => Promise<boolean> })
        | undefined;
      if (typeof desktopBridge?.openPath === "function") {
        const ok = await desktopBridge.openPath(absPath).catch(() => false);
        if (ok) return;
      }
      if (typeof window.threePace?.revealInFinder === "function") {
        const ok = await window.threePace.revealInFinder(absPath).catch(() => false);
        if (ok) return;
      }
      try {
        const res = await fetch(`${API_ORIGIN}/api/fs/open-path`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: absPath }),
        });
        if (!res.ok) {
          showWorkspaceNotice("err", "无法外部打开该文件，请在桌面客户端中操作");
        }
      } catch {
        showWorkspaceNotice("err", "无法外部打开该文件，请检查本机服务连接");
      }
    },
    [showWorkspaceNotice],
  );

  const handleCreateFromEmpty = useCallback(
    async (kind: DocKind) => {
      const base = getDefaultDocCreatePayload(kind);
      // design docs start as an empty vector scene (canonical JSONL), not the legacy starter HTML
      const payload = kind === "design" ? { ...base, content: newDesignContent() } : base;
      const created = await desktopApi.createDoc(payload);
      if (created?.id) {
        setOptimisticCreatedDoc(created);
        setOpenedFolderId(null);
        openDocInWorkspace(created.id);
        setInWall(false);
      }
      void refreshSnapshot();
    },
    [openDocInWorkspace, refreshSnapshot],
  );
  const activeFolder = useMemo(
    () =>
      snapshot.mountedFolders.find((f) => f.id === (activeLocalFile?.folderId ?? openedFolderId)) ?? null,
    [snapshot.mountedFolders, activeLocalFile?.folderId, openedFolderId],
  );
  const isCodeMode = Boolean(activeLocalFile || activeFolder);

  const handleOpenFolderFromWall = useCallback(
    async (folder: MountedFolder) => {
      setOpenedFolderId(folder.id);
      setLeftTreeVisible(false);
      setInWall(false);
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
        // Folder will still open cleanly inside CodeIdeEditor
      }
    },
    [openLocalFileInWorkspace],
  );

  const handleSummonAiFromCode = useCallback(
    (prompt: string, selectionLabel?: string) => {
      if (selectionLabel) setDocsSelectionLabel(selectionLabel);
      setCapsuleDetached(false);
      setDocsAiPanelOpen(true);

      const targetThreadId =
        docsAiThreadId ||
        snapshot.groups[0]?.threadId ||
        snapshot.bots[0]?.dmThreadId ||
        snapshot.threads[0]?.id ||
        "";
      if (!targetThreadId) return;

      const capsule = activeLocalFile
        ? {
            targetKind: "local_file" as const,
            targetId: activeLocalFile.node.absolutePath,
            title: activeLocalFile.node.name,
            selectionLabel: selectionLabel || "L1-40",
          }
        : null;

      void sendMessage(targetThreadId, prompt, { contextCapsule: capsule });
    },
    [
      activeLocalFile,
      docsAiThreadId,
      sendMessage,
      setCapsuleDetached,
      setDocsAiPanelOpen,
      setDocsSelectionLabel,
      snapshot.bots,
      snapshot.groups,
      snapshot.threads,
    ],
  );

  const handleSelectNavFilter = useCallback((next: DocsNavFilter) => {
    setNavFilter(next);
    setOpenedFolderId(null);
    setInWall(true);
  }, []);

  const handleOpenDocFromSidebar = useCallback(
    (docId: string, createdDoc?: DocItem) => {
      if (createdDoc) setOptimisticCreatedDoc(createdDoc);
      setOpenedFolderId(null);
      openDocInWorkspace(docId);
      setInWall(false);
    },
    [openDocInWorkspace],
  );

  const localNodeId =
    snapshot.me.irohNodeId ?? (snapshot.me as typeof snapshot.me & { nodeId?: string | null }).nodeId ?? null;
  const activeDocIsRemote = activeDoc ? isDocSharedWithMe(activeDoc, localNodeId) : false;
  const activeDocMeta = useMemo(
    () => (activeDoc ? resolveDocOwnerMeta(activeDoc, snapshot.me, snapshot.projects, localNodeId) : null),
    [activeDoc, snapshot.me, snapshot.projects, localNodeId],
  );
  const activeDocReadOnly = useMemo(
    () => (activeDoc ? isDocReadOnlyForLocalUser(activeDoc, snapshot.me, snapshot.projects) : false),
    [activeDoc, snapshot.me, snapshot.projects],
  );

  const [versionsOpen, setVersionsOpen] = useState(false);
  useEffect(() => setVersionsOpen(false), [activeDoc?.id]);
  const { history: shellHistory, Provider: ShellHistoryProvider } = useEditorShellHistoryHost();
  const activeDocDraft = draft;
  const shellDocId = isCodeMode ? (activeLocalFile?.node.absolutePath ?? activeFolder?.id ?? "") : (activeDoc?.id ?? "");
  const shellEditorKind: EditorKind = isCodeMode ? "code" : activeDoc && isFileDoc(activeDoc) ? "file" : ((activeDoc?.kind ?? "doc") as EditorKind);
  const shellSave: EditorSaveState =
    isCodeMode
      ? { status: "saved" }
      : activeDocDraft?.status === "failed"
        ? { status: "error", error: "保存失败" }
        : activeDocDraft?.status === "saving" || shellHistory.saving
          ? { status: "saving" }
          : { status: "saved" };
  const activeDocReviews = useMemo(
    () =>
      activeDoc
        ? // pending design / image-layer proposals are reviewed in the editor's Before / After layer, not as text lines
          (snapshot.reviewDiffs ?? []).filter((r) => r.docId === activeDoc.id && !r.pendingApply && (r.status === "pending" || r.status === "partial"))
        : [],
    [snapshot.reviewDiffs, activeDoc?.id],
  );
  const pendingReviewCount = activeDoc ? countPendingHunks(snapshot.reviewDiffs, activeDoc.id) : 0;

  const handleDeleteActiveDoc = async () => {
    if (!activeDoc || activeDocIsRemote || deletingDoc) return;
    setDeletingDoc(true);
    try {
      const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(activeDoc.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await refreshSnapshot();
        setInWall(true);
      } else {
        showWorkspaceNotice("err", "删除文档失败，请稍后重试");
      }
    } catch {
      showWorkspaceNotice("err", "删除文档失败，无法连接本机服务");
    } finally {
      setDeletingDoc(false);
    }
  };
  const handleCopyActiveDoc = async () => {
    if (!activeDoc) return;
    const res = await copyItemsToSystemClipboard({
      docIds: [activeDoc.id],
      fallbackText: activeDoc.content || activeDoc.title,
    });
    showWorkspaceNotice(res.ok ? "info" : "err", res.ok ? "已复制 1 个文件，可直接 ⌘V 粘贴" : res.error || "复制失败");
  };
  const headVersionId = useHeadVersionId(!isCodeMode && activeDoc ? activeDoc.id : null);

  const shellMoreActions: EditorShellMoreAction[] =
    isCodeMode || !activeDoc
      ? []
      : [
          { id: "copy", label: "复制文件", onSelect: () => void handleCopyActiveDoc() },
          // slides: the open editor saves first, then downloads (PPTX: editable text / shapes / notes; PDF: vector)
          ...(activeDoc.kind === "slide"
            ? [
                { id: "download" as const, label: "导出 PPTX", onSelect: () => requestSlideExport(activeDoc.id, "pptx") },
                { id: "export_pdf" as const, label: "导出 PDF", onSelect: () => requestSlideExport(activeDoc.id, "pdf") },
              ]
            : []),
          ...(!activeDocIsRemote
            ? [{ id: "delete" as const, label: deletingDoc ? "删除中…" : "移入回收站", danger: true, onSelect: () => void handleDeleteActiveDoc() }]
            : []),
        ];

  if (inWall) {
    return (
      <div className="flex h-full w-full overflow-hidden">
        <FilesHubShell
          initialFolderId={activeDocFolderId}
          requestedFolderId={requestedDocFolderId}
          onClearRequestedFolderId={() => setRequestedDocFolderId(null)}
          onFolderChange={setActiveDocFolderId}
          onOpenDoc={(doc) => {
            if (isFolderDoc(doc)) {
              setActiveDocFolderId(doc.id);
              setRequestedDocFolderId(doc.id);
              setInWall(true);
              return;
            }
            if (doc.parentId?.trim()) {
              setActiveDocFolderId(doc.parentId.trim());
            }
            if (!snapshot.docs.some((d) => d.id === doc.id)) {
              setOptimisticCreatedDoc(doc);
            }
            setOpenedFolderId(null);
            setLeftTreeVisible(false);
            openDocInWorkspace(doc.id);
            setInWall(false);
          }}
          onOpenMountedFolder={(folder) => {
            void handleOpenFolderFromWall(folder);
          }}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden">
      {leftTreeVisible ? (
        <DocsLeftTree
          navFilter={navFilter}
          inWall={false}
          activeFolderId={activeFolder?.id ?? null}
          onSelectFilter={handleSelectNavFilter}
          onOpenFolder={(folder) => void handleOpenFolderFromWall(folder)}
          onDocCreated={handleOpenDocFromSidebar}
        />
      ) : null}

      <div
        className="flex flex-1 min-w-0 flex-col h-full overflow-hidden"
        style={{ background: "var(--bg-canvas)" }}
      >
        <EditorShell
          docId={shellDocId}
          editorKind={shellEditorKind}
          title={isCodeMode ? (activeLocalFile ? activeLocalFile.node.name : (activeFolder?.name ?? "代码工作区")) : activeDoc ? titleDraft : "文档"}
          titleEditable={!isCodeMode && Boolean(activeDoc)}
          readOnly={!isCodeMode && activeDocReadOnly}
          readOnlyReason={activeDocIsRemote ? "remote" : activeDocReadOnly ? "shared_viewer" : null}
          save={shellSave}
          history={shellHistory}
          headVersionId={headVersionId}
          pendingReviewCount={isCodeMode ? 0 : pendingReviewCount}
          aiPanelOpen={docsAiPanelOpen}
          treeOpen={leftTreeVisible}
          kindLabel={isCodeMode ? "代码 IDE" : activeDoc ? (KIND_LABEL[activeDoc.kind] ?? activeDoc.kind) : undefined}
          metaText={
            isCodeMode
              ? (activeLocalFile?.folderName ?? activeFolder?.name ?? null)
              : activeDocMeta
                ? [activeDocMeta.badgeText, activeDocMeta.roleLabel].filter(Boolean).join(" · ")
                : null
          }
          backLabel={activeDocParentFolder?.title}
          onTitleInput={handleTitleChange}
          onTitleCommit={(next) => {
            handleTitleChange(next);
            flushTitleEdit();
          }}
          onToggleTree={() => setLeftTreeVisible((v) => !v)}
          onBack={handleReturnToWall}
          onToggleAi={() => setDocsAiPanelOpen(!docsAiPanelOpen)}
          onOpenVersions={() => {
            if (!isCodeMode && activeDoc) setVersionsOpen((v) => !v);
          }}
          onOpenShare={!isCodeMode && activeDoc && !activeDocReadOnly ? () => setShareOpen(true) : undefined}
          onRetrySave={activeDoc && activeDocDraft?.status === "failed" ? () => void updateDocOptimistic(activeDoc.id, activeDocDraft.patch) : undefined}
          moreActions={shellMoreActions}
          toolbar={
            activeLocalFile ? (
              <button
                type="button"
                className="tp-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
                style={{ fontSize: 12.5, fontWeight: 450, color: "var(--ink-secondary)" }}
                onClick={() => void handleOpenExternalLocalFile(activeLocalFile.node.absolutePath)}
              >
                <ExternalLink size={13.5} strokeWidth={1.65} />
                <span>外部打开</span>
              </button>
            ) : null
          }
        >
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {versionsOpen && !isCodeMode && activeDoc ? (
          <VersionsPopover
            docId={activeDoc.id}
            headVersionId={headVersionId}
            readOnly={activeDocReadOnly}
            onClose={() => setVersionsOpen(false)}
            onRestored={() => void refreshSnapshot()}
          />
        ) : null}
        {/* docs review in place inside DocEditor (single review entry); other editors keep the shell bar */}
        {!isCodeMode && activeDoc && !activeDocReadOnly && !docUsesInPlaceReview(activeDoc.kind) && activeDoc.kind !== "design" ? <InlineDiffGutter reviews={activeDocReviews} docKind={activeDoc.kind} /> : null}

        {workspaceNotice ? (
          <div
            className="flex shrink-0 items-center justify-between gap-2 px-4 py-1.5 text-[12px]"
            style={{
              background: "var(--bg-subtle)",
              borderBottom: "0.5px solid var(--edge-hairline)",
              color: workspaceNotice.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)",
            }}
          >
            <span>{workspaceNotice.text}</span>
            <button
              type="button"
              onClick={() => setWorkspaceNotice(null)}
              className="border-0 bg-transparent p-0 cursor-pointer"
              style={{ color: "var(--ink-muted)" }}
            >
              <X size={12.5} />
            </button>
          </div>
        ) : null}

        <ShellHistoryProvider>
        {isCodeMode ? (
          <CodeIdeEditor
            selected={activeLocalFile}
            folder={activeFolder}
            onSelectFile={(sel) => {
              setOpenedFolderId(sel.folderId);
              openLocalFileInWorkspace(sel);
            }}
            onSummonAi={handleSummonAiFromCode}
          />
        ) : activeDoc ? (
          editableImageOf(activeDoc) ? (
            <ImageEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : isUnifiedDocumentKind(activeDoc) ? (
            <UnifiedDocumentWorkspace
              key={activeDoc.id}
              rootDoc={activeDoc}
              readOnly={activeDocReadOnly}
              onRootTitleChange={handleTitleChange}
            />
          ) : isFileDoc(activeDoc) ? (
            <ArchiveFileViewer
              key={activeDoc.id}
              doc={activeDoc}
              readOnly={activeDocReadOnly}
            />
          ) : activeDoc.kind === "board" ? (
            <VectorBoardEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "design" || activeDoc.kind === "slide" ? (
            <UnifiedPresentUiEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "code" ? (
            <CodeInteractiveEditor doc={activeDoc} readOnly={activeDocReadOnly} headVersionId={headVersionId} />
          ) : activeDoc.kind === "media" ? (
            <MediaEditorRoot key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} headVersionId={headVersionId} />
          ) : (
            <DocEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />
          )
        ) : (
          <div className="flex-1 overflow-y-auto">
            <EmptyState
              icon={<FileText size={24} strokeWidth={1.6} />}
              title="还没有创作或办公文档"
              body="文档（文字/表格/PDF）、演示与 UI、矢量画板、代码 IDE 和媒体素材库都统一收在这里。"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {(
                    [
                      ["doc", "文档"],
                      ["slide", "演示与 UI"],
                      ["board", "画板"],
                      ["code", "代码"],
                      ["media", "媒体"],
                    ] as const
                  ).map(([kind, label]) => (
                    <Button
                      key={kind}
                      variant={kind === "doc" ? "primary" : "secondary"}
                      onClick={() => void handleCreateFromEmpty(kind)}
                    >
                      新建{label}
                    </Button>
                  ))}
                </div>
              }
            />
          </div>
        )}
        </ShellHistoryProvider>
        </div>
        </EditorShell>
      </div>

      {/* Right Side AI Panel (Directly Summon ANY Group or Bot DM!) */}
      {docsAiPanelOpen ? (
        <SplitPane side="right" width={aiWidth} minWidth={300} maxWidth={540} onWidthChange={setAiWidth}>
          <DocsAiSidePanel
            activeDoc={isCodeMode ? undefined : activeDoc}
            activeLocalFile={activeLocalFile}
          />
        </SplitPane>
      ) : null}

      {/* Google Workspace Style Active Sharing Modal */}
      {!isCodeMode && activeDoc ? (
        <ShareAccessModal
          open={shareOpen}
          resourceKind="doc"
          resourceId={activeDoc.id}
          resourceTitle={activeDoc.title}
          visibility={activeDoc.visibility}
          accessGrants={activeDoc.grants ?? []}
          friends={snapshot.friends}
          projects={snapshot.projects}
          ownerId={activeDoc.ownerId}
          ownerName={activeDocMeta?.ownerName ?? activeDoc.ownerName}
          sharedByName={activeDocMeta?.isOwner ? undefined : (activeDocMeta?.sharedByName ?? activeDoc.sharedByName ?? undefined)}
          isOwner={activeDocMeta?.isOwner ?? !activeDocIsRemote}
          onClose={() => setShareOpen(false)}
          onSaved={async ({ visibility, accessGrants }) => {
            // the share route already persisted it; media projects never take grants through the generic PATCH
            if (activeDoc.kind !== "media") await updateDocOptimistic(activeDoc.id, { visibility, grants: accessGrants });
            await refreshSnapshot();
          }}
        />
      ) : null}
    </div>
  );
}
