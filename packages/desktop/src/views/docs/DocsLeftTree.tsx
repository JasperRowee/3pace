import type { DocItem, DocKind, MountedFolder, Project } from "@3pace/shared";
import { Button, ContextMenu, Modal, cn } from "@3pace/ui";
import {
  FolderPlus,
  Globe,
  Layers,
  Lock,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useRef, useState, type ChangeEvent } from "react";
import { ProjectLogo } from "../../components/ProjectLogo.tsx";
import { desktopApi, normalizeNodeId } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { HostedFolderTree, MountedFolderTree } from "./files/FolderTree.tsx";
import {
  getDefaultDocCreatePayload,
  isDocVisibleInCategory,
  isRemoteSharedDoc,
  readFileAsBase64,
} from "./docTemplates.ts";

export type DocsNavFilter =
  | { kind: "all" }
  | { kind: "private" }
  | { kind: "shared" }
  | { kind: "project"; projectId: string }
  /** Standalone trash page in the file wall (not a modal). */
  | { kind: "trash" };

/** Doc category a nav filter lists (the trash page lists no live docs, so it behaves like "all" for counts). */
export function navCategory(filter: DocsNavFilter): Exclude<DocsNavFilter, { kind: "trash" }> {
  return filter.kind === "trash" ? { kind: "all" } : filter;
}

/**
 * Strictly returns true ONLY for documents explicitly shared by another peer/friend,
 * never for documents created locally by the current user.
 */
export function isDocSharedWithMe(doc: DocItem, localNodeId?: string | null): boolean {
  return isRemoteSharedDoc(doc, localNodeId);
}

export function isDocReadOnlyForLocalUser(
  doc: DocItem,
  me: { id?: string; name?: string; irohNodeId?: string; nodeId?: string | null },
  projects: Project[],
): boolean {
  const localNodeId = me.irohNodeId ?? me.nodeId ?? null;
  if (!isDocSharedWithMe(doc, localNodeId)) return false;

  const project = doc.projectId ? projects.find((p) => p.id === doc.projectId) : null;
  if (project?.contentPolicy) {
    const policyAllows =
      doc.kind === "sheet"
        ? project.contentPolicy.allowMemberSheetWrite
        : project.contentPolicy.allowMemberDocEdit;
    if (!policyAllows) return true;
  }

  const myIds = new Set(
    [me.id, me.irohNodeId, me.nodeId, me.name]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .flatMap((v) => {
        const trimmed = v.trim().toLowerCase();
        const normNode = normalizeNodeId(v);
        return normNode && normNode !== trimmed ? [trimmed, normNode] : [trimmed];
      }),
  );
  const grants = Array.isArray(doc.grants) ? doc.grants : [];
  const matchingSelfGrants = grants.filter((g) => {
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
  if (matchingSelfGrants.length > 0) {
    return !matchingSelfGrants.some((g) => g.access === "write");
  }

  const matchingProjectGrants = grants.filter(
    (g) => g.targetKind === "project" && Boolean(doc.projectId) && g.targetId === doc.projectId,
  );
  if (matchingProjectGrants.length > 0) {
    return !matchingProjectGrants.some((g) => g.access === "write");
  }

  // Mirror server crud-studio.ts: shared project/group docs are collaboratively editable
  // when project.contentPolicy permits and no explicit read-only self-grant restricts them.
  if (doc.visibility === "shared" && (Boolean(doc.projectId) || Boolean(doc.groupId))) {
    return false;
  }

  return true;
}

interface ThreePaceBridge {
  pickFolder?: () => Promise<string | null>;
}

export interface DocsLeftTreeProps {
  navFilter: DocsNavFilter;
  inWall: boolean;
  activeFolderId?: string | null;
  onSelectFilter: (filter: DocsNavFilter) => void;
  onOpenFolder: (folder: MountedFolder) => void;
  onDocCreated?: (docId: string, createdDoc?: DocItem) => void;
}

export function DocsLeftTree({
  navFilter,
  inWall,
  activeFolderId,
  onSelectFilter,
  onOpenFolder,
  onDocCreated,
}: DocsLeftTreeProps) {
  const { snapshot, openDocInWorkspace, openLocalFileInWorkspace, refreshSnapshot } = useAppState();

  const [newDocMenu, setNewDocMenu] = useState<{ x: number; y: number } | null>(null);
  const [mountModal, setMountModal] = useState(false);
  const [mountName, setMountName] = useState("");
  const [mountPath, setMountPath] = useState("");
  const [mountError, setMountError] = useState<string | null>(null);
  const [mounting, setMounting] = useState(false);
  const [folderActionError, setFolderActionError] = useState<string | null>(null);
  const [confirmUnmountId, setConfirmUnmountId] = useState<string | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);

  const activeProjectId = navFilter.kind === "project" ? navFilter.projectId : null;

  const localNodeId =
    snapshot.me.irohNodeId ?? (snapshot.me as typeof snapshot.me & { nodeId?: string | null }).nodeId ?? null;
  const totalCount = snapshot.docs.length;
  const sharedCount = snapshot.docs.filter((d) => isDocVisibleInCategory(d, "shared", localNodeId)).length;
  const privateCount = snapshot.docs.filter((d) => isDocVisibleInCategory(d, "private", localNodeId)).length;

  const handleMountFolderClick = async () => {
    setMountError(null);
    setFolderActionError(null);
    const picker = (window as unknown as { threePace?: ThreePaceBridge }).threePace?.pickFolder;
    if (typeof picker === "function") {
      try {
        const pickedPath = await picker();
        if (!pickedPath) return;
        const normalized = pickedPath.trim().replace(/\/+$/, "");
        if (!normalized) return;
        const folderName = normalized.split("/").filter(Boolean).pop() || "repo";
        const ok = await desktopApi.mountFolder({ name: folderName, rootPath: normalized });
        if (!ok) {
          setFolderActionError(`挂载文件夹「${folderName}」失败，请检查路径权限或服务连接`);
          return;
        }
        await refreshSnapshot();
        return;
      } catch {
        // Fall back to path modal when native picker is unavailable or errors
      }
    }
    setMountModal(true);
  };

  const handleUnmountFolder = async (folder: MountedFolder) => {
    setConfirmUnmountId(null);
    setFolderActionError(null);
    const res = await desktopApi.unmountFolder(folder.id);
    if (!res.ok) {
      setFolderActionError(res.error ?? "取消挂载失败，请稍后重试");
      return;
    }
    await refreshSnapshot();
  };

  const handleCreateDoc = async (kind: DocKind, title?: string) => {
    const payload = getDefaultDocCreatePayload(kind, title, activeProjectId);
    const created = await desktopApi.createDoc(payload);
    if (created?.id) {
      if (onDocCreated) {
        onDocCreated(created.id, created);
      } else {
        openDocInWorkspace(created.id);
      }
    }
    void refreshSnapshot();
  };

  const handleUploadPdfFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataBase64 = await readFileAsBase64(file);
      const created = await desktopApi.createDoc({
        title: file.name.replace(/\.pdf$/i, "") || "未命名 PDF",
        kind: "pdf",
        projectId: activeProjectId,
        dataBase64,
        fileName: file.name,
      });
      if (created?.id) {
        if (onDocCreated) {
          onDocCreated(created.id, created);
        } else {
          openDocInWorkspace(created.id);
        }
      }
      void refreshSnapshot();
    } catch {
      setFolderActionError("上传 PDF 失败，请重试");
    }
  };

  const isPrimaryActive = (kind: "all" | "private" | "shared") =>
    inWall && navFilter.kind === kind;

  return (
    <aside
      className="flex h-full w-[240px] shrink-0 flex-col select-none"
      style={{ background: "var(--bg-panel)", borderRight: "0.5px solid var(--edge-hairline)" }}
    >
      {/* Top Header: 文档 + clean + 新建 button */}
      <div className="app-drag-region flex shrink-0 items-center justify-between px-4 pt-6 pb-3">
        <h1 className="tp-title" style={{ fontSize: 19, fontWeight: 600 }}>
          文档
        </h1>
        <button
          type="button"
          className="tp-press app-no-drag inline-flex h-[28px] items-center gap-1 rounded-[8px] px-2.5 transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 12,
            fontWeight: 500,
            color: "var(--ink-primary)",
          }}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setNewDocMenu({ x: r.left, y: r.bottom + 6 });
          }}
        >
          <Plus size={13.5} strokeWidth={1.8} />
          <span>新建</span>
        </button>
      </div>

      {/* Level-1 Navigation Only */}
      <div className="flex flex-1 flex-col overflow-y-auto px-2.5 pb-4">
        {/* Primary Views */}
        <nav className="flex flex-col gap-0.5" aria-label="文档视图">
          {(
            [
              { kind: "all" as const, label: "全部文档", count: totalCount, Icon: Layers },
              { kind: "private" as const, label: "我的文档", count: privateCount, Icon: Lock },
              { kind: "shared" as const, label: "共享给我", count: sharedCount, Icon: Globe },
            ] as const
          ).map(({ kind, label, count, Icon }) => {
            const active = isPrimaryActive(kind);
            return (
              <button
                key={kind}
                type="button"
                onClick={() => onSelectFilter({ kind })}
                className={cn("tp-list-item gap-2.5 py-2", active && "tp-is-active")}
                style={{ color: active ? "var(--ink-primary)" : "var(--ink-secondary)" }}
              >
                <Icon
                  size={15}
                  strokeWidth={1.65}
                  className="shrink-0"
                  style={{ color: active ? "var(--ink-primary)" : "var(--ink-tertiary)" }}
                />
                <span
                  className="min-w-0 flex-1 truncate text-left"
                  style={{ fontSize: 13.5, fontWeight: active ? 550 : 450 }}
                >
                  {label}
                </span>
                <span
                  className="tp-tabular shrink-0"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 450,
                    color: active ? "var(--ink-secondary)" : "var(--ink-muted)",
                  }}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Divider + 项目 Section */}
        <div
          className="mt-3.5 pt-3.5"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div
            className="px-2.5 pb-1.5"
            style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)" }}
          >
            项目
          </div>
          {snapshot.projects.length === 0 ? (
            <div className="px-2.5 py-1.5" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              暂无项目
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {snapshot.projects.map((proj) => {
                const active = inWall && navFilter.kind === "project" && navFilter.projectId === proj.id;
                const docCount = snapshot.docs.filter((d) => d.projectId === proj.id).length;
                return (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => onSelectFilter({ kind: "project", projectId: proj.id })}
                    className={cn("tp-list-item gap-2.5 py-1.5", active && "tp-is-active")}
                    style={{ color: active ? "var(--ink-primary)" : "var(--ink-secondary)" }}
                  >
                    <ProjectLogo project={proj} size={20} />
                    <span
                      className="min-w-0 flex-1 truncate text-left"
                      style={{ fontSize: 13, fontWeight: active ? 550 : 450 }}
                    >
                      {proj.name}
                    </span>
                    <span
                      className="tp-tabular shrink-0"
                      style={{
                        fontSize: 11.5,
                        fontWeight: 450,
                        color: active ? "var(--ink-secondary)" : "var(--ink-muted)",
                      }}
                    >
                      {docCount}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Track 9: hosted folder tree (vault docs nested by parentId; drop docs to move) */}
        {snapshot.docs.some((d) => (d.kind as string) === "folder") ? (
          <div className="mt-3.5 pt-3.5" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
            <div className="px-2.5 pb-1.5" style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)" }}>
              文件夹
            </div>
            <HostedFolderTree
              docs={snapshot.docs.filter((d) => isDocVisibleInCategory(d, navCategory(navFilter), localNodeId))}
              onOpen={(folderId) => openDocInWorkspace(folderId)}
              onDropDocs={(ids, folderId) => {
                if (ids.length === 0) return;
                void desktopApi.batchDocs({ ids, action: "move_folder", parentId: folderId }).then((res) => {
                  if (!res.ok) setFolderActionError(res.error ?? "移动失败");
                  void refreshSnapshot();
                });
              }}
            />
          </div>
        ) : null}

        {/* Mounted local folders: lazy tree with Git status */}
        {snapshot.mountedFolders.length > 0 ? (
          <div
            className="mt-3.5 pt-3.5"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex items-center justify-between px-2.5 pb-1.5">
              <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                本地文件夹
              </span>
              <button
                type="button"
                aria-label="挂载本地文件夹"
                title="挂载本地文件夹"
                className="tp-icon-btn"
                style={{ width: 22, height: 22, borderRadius: 6 }}
                onClick={() => void handleMountFolderClick()}
              >
                <FolderPlus size={13} strokeWidth={1.65} />
              </button>
            </div>
            <div className="flex flex-col gap-0.5">
              {snapshot.mountedFolders.map((folder) => {
                const active = !inWall && activeFolderId === folder.id;
                return (
                  <div key={folder.id} className={cn("rounded-[8px]", active && "tp-is-active")} style={{ background: active ? "var(--bg-raised)" : undefined }}>
                    <MountedFolderTree
                      folder={folder}
                      fetchTree={(id) => desktopApi.fetchFolderTree(id)}
                      fetchLevel={(id, rel) => desktopApi.fetchFolderLevel(id, rel)}
                      onOpenRoot={onOpenFolder}
                      onOpenFile={(f, node) => openLocalFileInWorkspace({ folderId: f.id, folderName: f.name, node })}
                      trailing={
                        confirmUnmountId === folder.id ? (
                          <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => void handleUnmountFolder(folder)}
                              className="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-white cursor-pointer border-0"
                              style={{ background: "var(--status-danger)" }}
                            >
                              移除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmUnmountId(null)}
                              className="rounded px-1.5 py-0.5 text-[10.5px] cursor-pointer border-0 bg-transparent"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            aria-label={`取消挂载 ${folder.name}`}
                            title="取消挂载"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmUnmountId(folder.id);
                            }}
                            className="hidden h-5 w-5 shrink-0 items-center justify-center rounded border-0 bg-transparent p-0 opacity-65 hover:opacity-100 group-hover:inline-flex cursor-pointer"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <X size={11.5} />
                          </button>
                        )
                      }
                    />
                  </div>
                );
              })}
            </div>
            {folderActionError ? (
              <div className="mt-1.5 px-2.5" style={{ fontSize: 11, color: "var(--status-danger)" }}>
                {folderActionError}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="mt-auto pt-4">
            <button
              type="button"
              onClick={() => void handleMountFolderClick()}
              className="tp-list-item gap-2 py-2"
              style={{ color: "var(--ink-tertiary)", fontSize: 12.5, fontWeight: 450 }}
            >
              <FolderPlus size={14} strokeWidth={1.6} />
              <span>挂载本地文件夹…</span>
            </button>
          </div>
        )}
        <button
          type="button"
          data-nav="trash"
          aria-current={inWall && navFilter.kind === "trash" ? "page" : undefined}
          onClick={() => onSelectFilter({ kind: "trash" })}
          className="tp-list-item mt-1 gap-2 py-2"
          style={{
            color: inWall && navFilter.kind === "trash" ? "var(--ink-primary)" : "var(--ink-tertiary)",
            background: inWall && navFilter.kind === "trash" ? "var(--bg-raised)" : undefined,
            fontSize: 12.5,
            fontWeight: 450,
          }}
        >
          <Trash2 size={14} strokeWidth={1.6} />
          <span>回收站</span>
        </button>
      </div>

      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => void handleUploadPdfFile(e)}
      />

      <ContextMenu
        open={Boolean(newDocMenu)}
        x={newDocMenu?.x ?? 0}
        y={newDocMenu?.y ?? 0}
        onClose={() => setNewDocMenu(null)}
        items={[
          { id: "doc", label: "文档", onSelect: () => void handleCreateDoc("doc", "未命名文档") },
          { id: "sheet", label: "表格", onSelect: () => void handleCreateDoc("sheet", "未命名表格") },
          { id: "upload_pdf", label: "上传 PDF 文件…", onSelect: () => pdfInputRef.current?.click() },
          { id: "pdf_template", label: "PDF 模板（发票 / 报价单）", onSelect: () => void handleCreateDoc("pdf_template", "商业发票 / 报价单") },
          { id: "slide", label: "演示文稿（幻灯片）", onSelect: () => void handleCreateDoc("slide", "未命名演示文稿") },
          { id: "code", label: "代码片段", onSelect: () => void handleCreateDoc("code", "未命名代码片段") },
          { id: "board", label: "白板（流程图）", onSelect: () => void handleCreateDoc("board", "未命名白板") },
          { id: "design", label: "UI 画布", onSelect: () => void handleCreateDoc("design", "未命名 UI 画布") },
          { id: "media", label: "媒体导演（分镜脚本）", onSelect: () => void handleCreateDoc("media", "未命名媒体分镜") },
        ]}
      />

      <Modal
        open={mountModal}
        onClose={() => {
          setMountModal(false);
          setMountError(null);
        }}
        title="挂载本地文件夹"
        subtitle="在 3pace 里查看和编辑本地代码，Bot 改动前会先给你过目。"
        footer={
          <>
            <Button
              variant="ghost"
              disabled={mounting}
              onClick={() => {
                setMountModal(false);
                setMountError(null);
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              disabled={mounting || !mountPath.trim()}
              onClick={async () => {
                const trimmedPath = mountPath.trim();
                if (!trimmedPath || mounting) return;
                setMounting(true);
                setMountError(null);
                try {
                  const ok = await desktopApi.mountFolder({
                    name: mountName.trim() || trimmedPath.split("/").filter(Boolean).pop() || "repo",
                    rootPath: trimmedPath,
                  });
                  if (!ok) {
                    setMountError("挂载失败，请确认路径存在且本机服务正常运行");
                    return;
                  }
                  await refreshSnapshot();
                  setMountName("");
                  setMountPath("");
                  setMountModal(false);
                } finally {
                  setMounting(false);
                }
              }}
            >
              {mounting ? "挂载中…" : "挂载"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <input
            type="text"
            value={mountName}
            onChange={(e) => setMountName(e.target.value)}
            placeholder="显示名称（选填）"
            className="tp-input w-full"
          />
          <input
            type="text"
            value={mountPath}
            onChange={(e) => setMountPath(e.target.value)}
            placeholder="/Users/..."
            className="tp-input font-mono-code w-full"
          />
          {mountError ? (
            <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{mountError}</div>
          ) : null}
        </div>
      </Modal>
    </aside>
  );
}
