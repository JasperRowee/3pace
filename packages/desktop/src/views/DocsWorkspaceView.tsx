import type { FileAccessGrant, LocalFileNode, MountedFolder } from "@3pace/shared";
import { Button, IconButton, Modal, SelectMenu, SplitPane, cn } from "@3pace/ui";
import {
  ArrowLeft,
  ExternalLink,
  FileText,
  Globe,
  Lock,
  MessageSquareShare,
  PanelLeft,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "../components/Page.tsx";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { BoardEditor, SlideEditor } from "./docs/BoardAndSlideEditors.tsx";
import { CodeIdeEditor } from "./docs/CodeIdeEditor.tsx";
import { DocEditor } from "./docs/DocEditor.tsx";
import { DocsAiSidePanel } from "./docs/DocsAiSidePanel.tsx";
import { DocsCardWall } from "./docs/DocsCardWall.tsx";
import { DocsLeftTree, isDocReadOnlyForLocalUser, isDocSharedWithMe, type DocsNavFilter } from "./docs/DocsLeftTree.tsx";
import { SheetEditor } from "./docs/SheetEditor.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const KIND_LABEL: Record<string, string> = {
  doc: "文档",
  sheet: "表格",
  board: "白板",
  slide: "幻灯片",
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
    createNewDoc,
    refreshSnapshot,
  } = useAppState();

  const [inWall, setInWall] = useState(!activeLocalFile);
  const [navFilter, setNavFilter] = useState<DocsNavFilter>({ kind: "all" });
  const [sharedQuery, setSharedQuery] = useState("");
  const [openedFolderId, setOpenedFolderId] = useState<string | null>(activeLocalFile?.folderId ?? null);
  const [leftTreeVisible, setLeftTreeVisible] = useState(!activeLocalFile);
  const [aiWidth, setAiWidth] = useState(344);
  const [shareOpen, setShareOpen] = useState(false);
  const [grantTarget, setGrantTarget] = useState<string>("");
  const [grantAccess, setGrantAccess] = useState<"read" | "write">("write");
  const [deletingDoc, setDeletingDoc] = useState(false);

  const prevDocIdRef = useRef<string | null>(activeDocId);

  // When a local file is opened from outside (e.g. RightDock or DocsLeftTree), leave card wall
  useEffect(() => {
    if (activeLocalFile) {
      setOpenedFolderId(activeLocalFile.folderId);
      setInWall(false);
    }
  }, [activeLocalFile]);

  // When user clicks a Doc in DocsLeftTree while in Code IDE mode, exit Code IDE mode cleanly
  useEffect(() => {
    if (activeDocId && activeDocId !== prevDocIdRef.current && !activeLocalFile) {
      setOpenedFolderId(null);
    }
    prevDocIdRef.current = activeDocId;
  }, [activeDocId, activeLocalFile]);

  const activeDoc = snapshot.docs.find((d) => d.id === activeDocId) ?? snapshot.docs[0];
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
  const activeDocReadOnly = useMemo(
    () => (activeDoc ? isDocReadOnlyForLocalUser(activeDoc, snapshot.me, snapshot.projects) : false),
    [activeDoc, snapshot.me, snapshot.projects],
  );

  const handleDeleteActiveDoc = async () => {
    if (!activeDoc || activeDocIsRemote || deletingDoc) return;
    if (!window.confirm(`确定删除文档「${activeDoc.title}」吗？此操作无法撤销。`)) return;
    setDeletingDoc(true);
    try {
      const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(activeDoc.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await refreshSnapshot();
        setInWall(true);
      } else {
        window.alert("删除文档失败，请稍后重试");
      }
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
                          <span className="truncate">来自 {doc.ownerName || "协作者"}</span>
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
            onOpenDoc={(doc) => {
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

  const shareCandidates = [
    ...snapshot.projects.map((p) => ({ value: `project:${p.id}:${p.name}`, label: `项目 · ${p.name}` })),
    ...snapshot.friends.map((f) => ({ value: `friend:${f.id}:${f.name}`, label: `好友 · ${f.name}` })),
  ];

  const handleAddGrant = () => {
    if (!activeDoc || !grantTarget) return;
    const [kind, id, name] = grantTarget.split(":");
    if (!kind || !id || !name) return;
    const nextGrant: FileAccessGrant = {
      id: `grant-${Date.now()}`,
      targetKind: kind === "project" ? "project" : "friend",
      targetId: id,
      targetName: name,
      access: grantAccess,
    };
    const nextGrants = [...activeDoc.grants.filter((g) => g.targetId !== id), nextGrant];
    void updateDocOptimistic(activeDoc.id, { visibility: "shared", grants: nextGrants });
  };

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
              className="tp-press inline-flex h-7 shrink-0 items-center gap-1 rounded-[7px] px-2 transition-colors hover:bg-[var(--bg-subtle)] whitespace-nowrap"
              style={{ fontSize: 12.5, fontWeight: 450, color: "var(--ink-secondary)" }}
              onClick={() => {
                setOpenedFolderId(null);
                if (activeDoc) openDocInWorkspace(activeDoc.id);
                setInWall(true);
              }}
            >
              <ArrowLeft size={13} strokeWidth={1.7} />
              <span>全部文档</span>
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
                  value={activeDoc.title}
                  readOnly={activeDocReadOnly}
                  onChange={(e) => {
                    if (!activeDocReadOnly) {
                      void updateDocOptimistic(activeDoc.id, { title: e.target.value });
                    }
                  }}
                  size={Math.max(4, Math.min(28, activeDoc.title.length + 2))}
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
                  {activeDocReadOnly ? " · 只读" : ""}
                </span>
              </>
            ) : null}
          </div>

          <div className="app-no-drag flex shrink-0 items-center gap-1">
            {activeLocalFile ? (
              <button
                type="button"
                className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
                style={{ fontSize: 12.5, fontWeight: 450, color: "var(--ink-secondary)" }}
                onClick={() =>
                  void desktopApi.execProcess({
                    command: `open "${activeLocalFile.node.absolutePath}"`,
                    title: `打开 ${activeLocalFile.node.name}`,
                  })
                }
              >
                <ExternalLink size={13.5} strokeWidth={1.65} />
                <span>外部打开</span>
              </button>
            ) : !isCodeMode && activeDoc ? (
              <>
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
                    <span>{activeDoc.visibility === "shared" ? `已共享 · ${activeDoc.grants.length}` : "仅自己可见"}</span>
                  </button>
                )}
                {!activeDocIsRemote ? (
                  <button
                    type="button"
                    disabled={deletingDoc}
                    title="删除文档"
                    className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2 transition-colors hover:bg-[var(--bg-subtle)]"
                    style={{ fontSize: 12, fontWeight: 450, color: "var(--ink-tertiary)" }}
                    onClick={() => void handleDeleteActiveDoc()}
                  >
                    <Trash2 size={13} strokeWidth={1.65} />
                    <span>删除</span>
                  </button>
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
            <SheetEditor doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "board" ? (
            <BoardEditor doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : activeDoc.kind === "slide" ? (
            <SlideEditor doc={activeDoc} readOnly={activeDocReadOnly} />
          ) : (
            <DocEditor doc={activeDoc} readOnly={activeDocReadOnly} />
          )
        ) : (
          <div className="flex-1 overflow-y-auto">
            <EmptyState
              icon={<FileText size={24} strokeWidth={1.6} />}
              title="还没有文档"
              body="文档、表格、白板和幻灯片都放在这里，也可以把电脑上的代码文件夹挂进来。Bot 能直接读写，改动先给你过目。"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {(["doc", "sheet", "board", "slide"] as const).map((kind) => (
                    <Button
                      key={kind}
                      variant={kind === "doc" ? "primary" : "secondary"}
                      onClick={() => void createNewDoc(kind, `未命名${KIND_LABEL[kind]}`)}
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

      {/* Google Workspace Style File Access Modal */}
      {!isCodeMode && activeDoc ? (
        <Modal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          title={`分享「${activeDoc.title}」`}
          subtitle="新建的文件只有你能看。加上谁，谁才能看或改。"
          footer={
            <Button variant="primary" onClick={() => setShareOpen(false)}>
              完成
            </Button>
          }
        >
          <div className="flex flex-col gap-3.5">
            <div className="flex items-center gap-2">
              <SelectMenu
                value={grantTarget || (shareCandidates[0]?.value ?? "")}
                onChange={setGrantTarget}
                options={shareCandidates}
                placeholder="选好友或项目…"
                className="flex-1"
              />
              <SelectMenu
                value={grantAccess}
                onChange={setGrantAccess}
                options={[
                  { value: "read", label: "能看" },
                  { value: "write", label: "能改" },
                ]}
              />
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  if (!grantTarget && shareCandidates[0]) {
                    const [kind, id, name] = shareCandidates[0].value.split(":");
                    if (kind && id && name) {
                      const g: FileAccessGrant = {
                        id: `grant-${Date.now()}`,
                        targetKind: kind === "project" ? "project" : "friend",
                        targetId: id,
                        targetName: name,
                        access: grantAccess,
                      };
                      void updateDocOptimistic(activeDoc.id, {
                        visibility: "shared",
                        grants: [...activeDoc.grants.filter((x) => x.targetId !== id), g],
                      });
                    }
                  } else {
                    handleAddGrant();
                  }
                }}
              >
                加上
              </Button>
            </div>

            <div className="flex flex-col gap-1.5">
              <div
                className="flex items-center justify-between rounded-[12px] px-3 py-2.5"
                style={{ background: "var(--bg-card)" }}
              >
                <span style={{ fontSize: 13.5, fontWeight: 550 }}>{activeDoc.ownerName}</span>
                <span style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>所有者</span>
              </div>
              {activeDoc.grants.map((g) => (
                <div
                  key={g.id}
                  className="flex items-center justify-between rounded-[12px] px-3 py-2.5"
                  style={{ background: "var(--bg-card)" }}
                >
                  <div>
                    <span style={{ fontSize: 12.5, fontWeight: 550 }}>{g.targetName}</span>
                    <span style={{ fontSize: 11, color: "var(--ink-tertiary)", marginLeft: 6 }}>
                      ({g.targetKind === "project" ? "项目全员" : "好友"})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                      {g.access === "write" ? "能改" : "能看"}
                    </span>
                    <IconButton
                      label="移除"
                      size="sm"
                      onClick={() => {
                        const rem = activeDoc.grants.filter((x) => x.id !== g.id);
                        void updateDocOptimistic(activeDoc.id, {
                          grants: rem,
                          visibility: rem.length === 0 ? "private" : "shared",
                        });
                      }}
                    >
                      <Trash2 size={12.5} />
                    </IconButton>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
