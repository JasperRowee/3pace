import { useDocDraft } from "./docs/DocSaveStatus";
import {
  canFileAccessManage,
  canFileAccessWrite,
  normalizeFileAccessLevel,
  type DocItem,
  type DocKind,
  type LocalFileNode,
  type MountedFolder,
  type Project,
  type UserProfile,
} from "@3pace/shared";
import { Button, IconButton, SplitPane, cn } from "@3pace/ui";
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Lock,
  MessageSquareShare,
  PanelLeft,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "../components/Page.tsx";
import { ShareAccessModal } from "../components/ShareAccessModal.tsx";
import { copyItemsToSystemClipboard, desktopApi, normalizeNodeId } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { ArchiveFileViewer } from "./docs/ArchiveFileViewer.tsx";
import { SlideEditor } from "./docs/BoardAndSlideEditors.tsx";
import { BoardEditor } from "./docs/BoardEditor.tsx";
import { CodeIdeEditor } from "./docs/CodeIdeEditor.tsx";
import { CodeInteractiveEditor } from "./docs/CodeInteractiveEditor.tsx";
import { DocEditor } from "./docs/DocEditor.tsx";
import { DocsAiSidePanel } from "./docs/DocsAiSidePanel.tsx";
import { DocsCardWall } from "./docs/DocsCardWall.tsx";
import { DocsLeftTree, isDocReadOnlyForLocalUser, isDocSharedWithMe, type DocsNavFilter } from "./docs/DocsLeftTree.tsx";
import { MediaDirectorStudio } from "./docs/MediaDirectorStudio.tsx";
import { PdfFileViewer } from "./docs/PdfFileViewer.tsx";
import { PdfTemplateEditor } from "./docs/PdfTemplateEditor.tsx";
import { SheetEditor } from "./docs/SheetEditor.tsx";
import { UiDesignCanvas } from "./docs/UiDesignCanvas.tsx";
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

  const [inWall, setInWall] = useState(!activeLocalFile);
  const [navFilter, setNavFilter] = useState<DocsNavFilter>({ kind: "all" });
  const [sharedQuery, setSharedQuery] = useState("");
  const [openedFolderId, setOpenedFolderId] = useState<string | null>(activeLocalFile?.folderId ?? null);
  const [activeDocFolderId, setActiveDocFolderId] = useState<string | null>(null);
  const [requestedDocFolderId, setRequestedDocFolderId] = useState<string | null>(null);
  const [leftTreeVisible, setLeftTreeVisible] = useState(!activeLocalFile);
  const [aiWidth, setAiWidth] = useState(344);
  const [shareOpen, setShareOpen] = useState(false);
  const [deletingDoc, setDeletingDoc] = useState(false);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState(false);
  const [copiedActiveDoc, setCopiedActiveDoc] = useState(false);
  const [workspaceNotice, setWorkspaceNotice] = useState<{ tone: "err" | "info"; text: string } | null>(null);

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

  // When user clicks a Doc in DocsLeftTree while in Code IDE mode, exit Code IDE mode cleanly.
  // If the target doc is a native folder, open it inside DocsCardWall rather than a doc editor.
  useEffect(() => {
    if (activeDocId && activeDocId !== prevDocIdRef.current && !activeLocalFile) {
      setOpenedFolderId(null);
      const targetDoc = snapshot.docs.find((d) => d.id === activeDocId);
      if (targetDoc && isFolderDoc(targetDoc)) {
        setRequestedDocFolderId(targetDoc.id);
        setInWall(true);
      }
    }
    prevDocIdRef.current = activeDocId;
  }, [activeDocId, activeLocalFile, snapshot.docs]);

  const serverDoc =
    snapshot.docs.find((d) => d.id === activeDocId && !isFolderDoc(d)) ??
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
    if (activeDoc) openDocInWorkspace(activeDoc.id);
    setInWall(true);
  }, [activeDoc, activeDocParentFolder, openDocInWorkspace]);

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
    setConfirmDeleteDoc(false);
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
      const payload = getDefaultDocCreatePayload(kind);
      const created = await desktopApi.createDoc(payload);
      await refreshSnapshot();
      if (created?.id) {
        setOpenedFolderId(null);
        openDocInWorkspace(created.id);
        setInWall(false);
      }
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
    (docId: string) => {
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

  const handleDeleteActiveDoc = async () => {
    if (!activeDoc || activeDocIsRemote || deletingDoc) return;
    setConfirmDeleteDoc(false);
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
  const sharedWithMeDocs = useMemo(() => {
    const q = sharedQuery.trim().toLowerCase();
    return snapshot.docs
      .filter((d) => {
        if (!isDocSharedWithMe(d, localNodeId)) return false;
        if (!q) return true;
        return (
          d.title.toLowerCase().includes(q) ||
          d.content.toLowerCase().includes(q) ||
          (d.ownerName ?? "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [snapshot.docs, localNodeId, sharedQuery]);

  if (inWall) {
    return (
      <div className="flex h-full w-full overflow-hidden">
        <DocsLeftTree
          navFilter={navFilter}
          inWall
          activeFolderId={activeFolder?.id ?? null}
          onSelectFilter={handleSelectNavFilter}
          onOpenFolder={(folder) => void handleOpenFolderFromWall(folder)}
          onDocCreated={handleOpenDocFromSidebar}
        />
        {navFilter.kind === "shared" ? (
          <div
            className="flex h-full min-w-0 flex-1 flex-col overflow-hidden"
            style={{ background: "var(--bg-canvas)" }}
          >
            <header
              className="app-drag-region shrink-0 px-8 pt-6 pb-4"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="mx-auto flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-4">
                <div className="min-w-0">
                  <h1 className="tp-title truncate" style={{ fontSize: 21, fontWeight: 500, lineHeight: 1.2 }}>
                    共享给我
                  </h1>
                  <p className="mt-1 m-0" style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                    仅显示好友或协作者主动共享给你的文档，不包含本地创建的文档。
                  </p>
                </div>
                <input
                  type="text"
                  value={sharedQuery}
                  onChange={(e) => setSharedQuery(e.target.value)}
                  placeholder="搜索共享给我的文档…"
                  className="app-no-drag tp-input h-8 w-[220px] px-3"
                  style={{ fontSize: 12 }}
                />
              </div>
            </header>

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

            <div className="flex-1 overflow-y-auto px-8 py-6">
              <div className="mx-auto w-full max-w-[1040px]">
                {sharedWithMeDocs.length === 0 ? (
                  <EmptyState
                    icon={<Globe size={24} strokeWidth={1.6} />}
                    title="暂无共享给我的文档"
                    body="当好友或团队成员通过 P2P 向你共享文档、表格或白板时，会显示在这里。"
                  />
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {sharedWithMeDocs.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => {
                          setOpenedFolderId(null);
                          setLeftTreeVisible(true);
                          openDocInWorkspace(doc.id);
                          setInWall(false);
                        }}
                        className="tp-press flex flex-col justify-between gap-3 rounded-[14px] p-4 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="truncate"
                              style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                            >
                              {doc.title}
                            </span>
                            <span
                              className="shrink-0 rounded-full px-2 py-0.5"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 400,
                                background: "var(--bg-subtle)",
                                color: "var(--ink-secondary)",
                              }}
                            >
                              {KIND_LABEL[doc.kind] ?? doc.kind}
                            </span>
                          </div>
                          {doc.content ? (
                            <p
                              className="m-0 line-clamp-2"
                              style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)", lineHeight: 1.5 }}
                            >
                              {doc.content.slice(0, 140)}
                            </p>
                          ) : null}
                        </div>
                        <div
                          className="flex items-center justify-between gap-2 pt-2"
                          style={{ borderTop: "0.5px solid var(--edge-hairline)", fontSize: 11, color: "var(--ink-muted)" }}
                        >
                          {(() => {
                            const meta = resolveDocOwnerMeta(doc, snapshot.me, snapshot.projects, localNodeId);
                            return (
                              <span className="flex min-w-0 items-center gap-1.5 truncate">
                                <span className="truncate">{meta.badgeText}</span>
                                {meta.roleLabel ? (
                                  <span
                                    className="shrink-0 rounded-full px-1.5 py-[1px]"
                                    style={{
                                      fontSize: 10,
                                      fontWeight: 500,
                                      background: "var(--bg-subtle)",
                                      color: "var(--ink-secondary)",
                                    }}
                                  >
                                    {meta.roleLabel}
                                  </span>
                                ) : null}
                              </span>
                            );
                          })()}
                          <span className="tp-tabular shrink-0">
                            {new Date(doc.updatedAt).toLocaleDateString()}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <DocsCardWall
            navFilter={navFilter}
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
              setOpenedFolderId(null);
              setLeftTreeVisible(true);
              openDocInWorkspace(doc.id);
              setInWall(false);
            }}
            onOpenFolder={(folder) => {
              void handleOpenFolderFromWall(folder);
            }}
          />
        )}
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
        <header
          className="app-drag-region flex h-[48px] shrink-0 items-center justify-between gap-3 pr-3 pl-3.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="app-no-drag flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            <IconButton
              label={leftTreeVisible ? "收起导航栏" : "展开导航栏"}
              size="sm"
              active={leftTreeVisible}
              onClick={() => setLeftTreeVisible((v) => !v)}
            >
              <PanelLeft size={14.5} />
            </IconButton>

            <button
              type="button"
              title={activeDocParentFolder ? `返回「${activeDocParentFolder.title}」(⌘[)` : "返回全部文档 (⌘[)"}
              className="tp-press inline-flex h-7 max-w-[180px] shrink-0 items-center gap-1 rounded-[7px] px-2 transition-colors hover:bg-[var(--bg-subtle)] whitespace-nowrap cursor-pointer"
              style={{ fontSize: 12.5, fontWeight: 480, color: "var(--ink-secondary)" }}
              onClick={handleReturnToWall}
            >
              <ArrowLeft size={13} strokeWidth={1.8} className="shrink-0" />
              <span className="truncate">{activeDocParentFolder ? activeDocParentFolder.title : "全部文档"}</span>
            </button>

            <span className="mx-0.5 h-3.5 w-[0.5px] shrink-0" style={{ background: "var(--edge-hairline)" }} />

            {isCodeMode ? (
              <>
                <span
                  className="min-w-0 truncate"
                  style={{ fontSize: 14, fontWeight: 550, letterSpacing: "-0.01em" }}
                >
                  {activeLocalFile ? activeLocalFile.node.name : (activeFolder?.name ?? "代码工作区")}
                </span>
                <span className="shrink-0" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                  代码 IDE · {activeLocalFile?.folderName ?? activeFolder?.name ?? ""}
                </span>
              </>
            ) : activeDoc ? (
              <>
                <input
                  type="text"
                  aria-label="标题"
                  value={titleDraft}
                  readOnly={activeDocReadOnly}
                  onChange={(e) => handleTitleChange(e.target.value)}
                  onBlur={flushTitleEdit}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      flushTitleEdit();
                      e.currentTarget.blur();
                    }
                  }}
                  size={Math.max(4, Math.min(28, titleDraft.length + 2))}
                  className="min-w-0 shrink truncate rounded-[7px] border-0 bg-transparent px-1.5 py-0.5 outline-none transition-colors hover:bg-[var(--bg-subtle)] focus:bg-[var(--bg-subtle)]"
                  style={{
                    fontSize: 14,
                    fontWeight: 550,
                    letterSpacing: "-0.01em",
                    color: "var(--ink-primary)",
                    maxWidth: 320,
                  }}
                />
                <span className="shrink-0" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                  {KIND_LABEL[activeDoc.kind] ?? activeDoc.kind}
                </span>
                {activeDocMeta ? (
                  <span
                    className="hidden shrink-0 items-center gap-1.5 sm:inline-flex"
                    style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                  >
                    <span>·</span>
                    <span>{activeDocMeta.badgeText}</span>
                    {activeDocMeta.roleLabel ? (
                      <span
                        className="rounded-full px-1.5 py-[1px]"
                        style={{
                          fontSize: 10.5,
                          fontWeight: 500,
                          background: "var(--bg-subtle)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {activeDocMeta.roleLabel}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </>
            ) : null}
          </div>

          <div className="app-no-drag flex shrink-0 items-center gap-1">
            {activeLocalFile ? (
              <button
                type="button"
                className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
                style={{ fontSize: 12.5, fontWeight: 450, color: "var(--ink-secondary)" }}
                onClick={() => void handleOpenExternalLocalFile(activeLocalFile.node.absolutePath)}
              >
                <ExternalLink size={13.5} strokeWidth={1.65} />
                <span>外部打开</span>
              </button>
            ) : !isCodeMode && activeDoc ? (
              <>
                <button
                  type="button"
                  title={copiedActiveDoc ? "已复制，可直接 ⌘V 粘贴" : "复制当前文件（可直接 ⌘V 粘贴）"}
                  className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2.5 transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                  style={{
                    fontSize: 12.5,
                    fontWeight: 450,
                    color: copiedActiveDoc ? "var(--status-online)" : "var(--ink-secondary)",
                    background: copiedActiveDoc ? "rgba(22, 163, 74, 0.08)" : undefined,
                  }}
                  onClick={async () => {
                    const res = await copyItemsToSystemClipboard({
                      docIds: [activeDoc.id],
                      fallbackText: activeDoc.content || activeDoc.title,
                    });
                    if (res.ok) {
                      setCopiedActiveDoc(true);
                      showWorkspaceNotice("info", "已复制 1 个文件，可直接 ⌘V 粘贴");
                      window.setTimeout(() => setCopiedActiveDoc(false), 1800);
                    } else {
                      showWorkspaceNotice("err", res.error || "复制失败");
                    }
                  }}
                >
                  {copiedActiveDoc ? <Check size={13} strokeWidth={2.2} /> : <Copy size={13} strokeWidth={1.65} />}
                  <span>{copiedActiveDoc ? "已复制" : "复制"}</span>
                </button>
                {activeDocReadOnly ? (
                  <span
                    className="inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5"
                    style={{
                      fontSize: 12,
                      fontWeight: 450,
                      color: "var(--ink-muted)",
                      background: "var(--bg-subtle)",
                    }}
                  >
                    <Lock size={12.5} strokeWidth={1.65} />
                    <span>只读共享</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
                    style={{ fontSize: 12.5, fontWeight: 450, color: "var(--ink-secondary)" }}
                    onClick={() => setShareOpen(true)}
                  >
                    {activeDoc.visibility === "shared" ? (
                      <Globe size={13.5} strokeWidth={1.65} />
                    ) : (
                      <Lock size={13.5} strokeWidth={1.65} />
                    )}
                    <span>
                      {activeDoc.visibility === "shared" && activeDoc.grants.length > 0
                        ? `分享 / 权限 · ${activeDoc.grants.length}`
                        : "分享 / 权限"}
                    </span>
                  </button>
                )}
                {!activeDocIsRemote ? (
                  confirmDeleteDoc ? (
                    <div className="inline-flex h-7 items-center gap-1 rounded-[7px] px-1.5" style={{ background: "var(--bg-subtle)" }}>
                      <span className="px-1 text-[11.5px]" style={{ color: "var(--ink-secondary)" }}>
                        确认删除？
                      </span>
                      <button
                        type="button"
                        disabled={deletingDoc}
                        onClick={() => void handleDeleteActiveDoc()}
                        className="rounded px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer border-0"
                        style={{ background: "var(--status-danger)" }}
                      >
                        {deletingDoc ? "删除中…" : "确认"}
                      </button>
                      <button
                        type="button"
                        disabled={deletingDoc}
                        onClick={() => setConfirmDeleteDoc(false)}
                        className="rounded px-1.5 py-0.5 text-[11px] cursor-pointer border-0 bg-transparent hover:bg-black/5"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={deletingDoc}
                      title="删除文档"
                      className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2 transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{ fontSize: 12, fontWeight: 450, color: "var(--ink-tertiary)" }}
                      onClick={() => setConfirmDeleteDoc(true)}
                    >
                      <Trash2 size={13} strokeWidth={1.65} />
                      <span>删除</span>
                    </button>
                  )
                ) : null}
              </>
            ) : null}
            {isCodeMode || activeDoc ? (
              <button
                type="button"
                className={cn(
                  "tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 transition-colors",
                  docsAiPanelOpen ? "bg-[var(--bg-raised)]" : "hover:bg-[var(--bg-subtle)]",
                )}
                style={{
                  fontSize: 12.5,
                  fontWeight: docsAiPanelOpen ? 500 : 450,
                  color: docsAiPanelOpen ? "var(--ink-primary)" : "var(--ink-secondary)",
                }}
                onClick={() => setDocsAiPanelOpen(!docsAiPanelOpen)}
              >
                <MessageSquareShare size={13.5} strokeWidth={1.65} />
                <span>问 AI</span>
              </button>
            ) : null}
          </div>
        </header>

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
          activeDoc.kind === "sheet" ? (
            <SheetEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "pdf" ? (
            <PdfFileViewer
              doc={activeDoc}
              readOnly={activeDocReadOnly}
              onOpenShare={!activeDocReadOnly ? () => setShareOpen(true) : undefined}
            />
          ) : isFileDoc(activeDoc) ? (
            <ArchiveFileViewer
              key={activeDoc.id}
              doc={activeDoc}
              readOnly={activeDocReadOnly}
              onOpenShare={!activeDocReadOnly ? () => setShareOpen(true) : undefined}
              onRenameTitle={async (nextTitle) => {
                setTitleDraft(nextTitle);
                await updateDocOptimistic(activeDoc.id, { title: nextTitle });
              }}
            />
          ) : activeDoc.kind === "pdf_template" ? (
            <PdfTemplateEditor doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "board" ? (
            <BoardEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "design" ? (
            <UiDesignCanvas doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "code" ? (
            <CodeInteractiveEditor doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "slide" ? (
            <SlideEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "media" ? (
            <MediaDirectorStudio key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : (
            <DocEditor key={activeDoc.id} doc={activeDoc} readOnly={activeDocReadOnly} />
          )
        ) : (
          <div className="flex-1 overflow-y-auto">
            <EmptyState
              icon={<FileText size={24} strokeWidth={1.6} />}
              title="还没有创作或办公文档"
              body="文档、表格、PDF 模板、代码与演示、UI 画布和媒体导演都放在这里，也可以挂载本地代码目录。"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {(["doc", "sheet", "pdf_template", "slide", "board", "design", "media"] as const).map((kind) => (
                    <Button
                      key={kind}
                      variant={kind === "doc" ? "primary" : "secondary"}
                      onClick={() => void handleCreateFromEmpty(kind)}
                    >
                      新建{KIND_LABEL[kind]}
                    </Button>
                  ))}
                </div>
              }
            />
          </div>
        )}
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
            await updateDocOptimistic(activeDoc.id, { visibility, grants: accessGrants });
            await refreshSnapshot();
          }}
        />
      ) : null}
    </div>
  );
}
