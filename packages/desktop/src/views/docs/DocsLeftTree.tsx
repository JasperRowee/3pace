import type { DocItem, MountedFolder } from "@3pace/shared";
import { Button, ContextMenu, Modal, cn } from "@3pace/ui";
import {
  FolderGit2,
  FolderPlus,
  Globe,
  Layers,
  Lock,
  Plus,
} from "lucide-react";
import { useState } from "react";
import { ProjectLogo } from "../../components/ProjectLogo.tsx";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";

export type DocsNavFilter =
  | { kind: "all" }
  | { kind: "private" }
  | { kind: "shared" }
  | { kind: "project"; projectId: string };

type ExtendedDocItem = DocItem & {
  sharedByFriendId?: string | null;
  ownerNodeId?: string | null;
  isRemoteShared?: boolean;
};

/**
 * Strictly returns true ONLY for documents explicitly shared by another peer/friend,
 * never for documents created locally by the current user.
 */
export function isDocSharedWithMe(doc: DocItem, localNodeId?: string | null): boolean {
  const d = doc as ExtendedDocItem;
  if (d.isRemoteShared === true) return true;
  if (typeof d.sharedByFriendId === "string" && d.sharedByFriendId.trim().length > 0) {
    return true;
  }
  if (
    typeof d.ownerNodeId === "string" &&
    d.ownerNodeId.trim().length > 0 &&
    (!localNodeId || d.ownerNodeId !== localNodeId)
  ) {
    return true;
  }
  return false;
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
  onDocCreated?: (docId: string) => void;
}

export function DocsLeftTree({
  navFilter,
  inWall,
  activeFolderId,
  onSelectFilter,
  onOpenFolder,
  onDocCreated,
}: DocsLeftTreeProps) {
  const { snapshot, createNewDoc, refreshSnapshot } = useAppState();

  const [newDocMenu, setNewDocMenu] = useState<{ x: number; y: number } | null>(null);
  const [mountModal, setMountModal] = useState(false);
  const [mountName, setMountName] = useState("");
  const [mountPath, setMountPath] = useState("");

  const activeProjectId = navFilter.kind === "project" ? navFilter.projectId : null;

  const localNodeId = (snapshot.me as typeof snapshot.me & { nodeId?: string | null }).nodeId ?? null;
  const totalCount = snapshot.docs.length;
  const sharedCount = snapshot.docs.filter((d) => isDocSharedWithMe(d, localNodeId)).length;
  const privateCount = snapshot.docs.filter(
    (d) => !isDocSharedWithMe(d, localNodeId) && d.visibility === "private",
  ).length;

  const handleMountFolderClick = async () => {
    const picker = (window as unknown as { threePace?: ThreePaceBridge }).threePace?.pickFolder;
    if (typeof picker === "function") {
      try {
        const pickedPath = await picker();
        if (!pickedPath) return;
        const normalized = pickedPath.trim().replace(/\/+$/, "");
        if (!normalized) return;
        const folderName = normalized.split("/").filter(Boolean).pop() || "repo";
        await desktopApi.mountFolder({ name: folderName, rootPath: normalized });
        await refreshSnapshot();
        return;
      } catch {
        // Fall back to path modal when native picker is unavailable or errors
      }
    }
    setMountModal(true);
  };

  const handleCreateDoc = async (kind: "doc" | "sheet" | "board" | "slide", title: string) => {
    const created = await desktopApi.createDoc({
      title,
      kind,
      projectId: activeProjectId,
      visibility: "private",
    });
    await refreshSnapshot();
    if (created?.id) {
      if (onDocCreated) {
        onDocCreated(created.id);
      } else {
        await createNewDoc(kind, title, activeProjectId);
      }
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

        {/* Mounted Local Folders (Single clean level-1 entry per folder, no tree!) */}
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
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() => onOpenFolder(folder)}
                    title={folder.rootPath}
                    className={cn("tp-list-item gap-2.5 py-1.5", active && "tp-is-active")}
                    style={{ color: active ? "var(--ink-primary)" : "var(--ink-secondary)" }}
                  >
                    <FolderGit2
                      size={15}
                      strokeWidth={1.65}
                      className="shrink-0"
                      style={{ color: active ? "var(--ink-primary)" : "var(--ink-tertiary)" }}
                    />
                    <span
                      className="min-w-0 flex-1 truncate text-left"
                      style={{ fontSize: 13, fontWeight: active ? 550 : 450 }}
                    >
                      {folder.name}
                    </span>
                  </button>
                );
              })}
            </div>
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
      </div>

      <ContextMenu
        open={Boolean(newDocMenu)}
        x={newDocMenu?.x ?? 0}
        y={newDocMenu?.y ?? 0}
        onClose={() => setNewDocMenu(null)}
        items={[
          { id: "doc", label: "文档", onSelect: () => void handleCreateDoc("doc", "未命名文档") },
          { id: "sheet", label: "表格", onSelect: () => void handleCreateDoc("sheet", "未命名表格") },
          { id: "board", label: "白板", onSelect: () => void handleCreateDoc("board", "未命名白板") },
          { id: "slide", label: "幻灯片", onSelect: () => void handleCreateDoc("slide", "未命名幻灯片") },
        ]}
      />

      <Modal
        open={mountModal}
        onClose={() => setMountModal(false)}
        title="挂载本地文件夹"
        subtitle="在 3pace 里查看和编辑本地代码，Bot 改动前会先给你过目。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setMountModal(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                if (!mountPath.trim()) return;
                await desktopApi.mountFolder({
                  name: mountName.trim() || mountPath.split("/").pop() || "repo",
                  rootPath: mountPath.trim(),
                });
                await refreshSnapshot();
                setMountModal(false);
              }}
            >
              挂载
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
        </div>
      </Modal>
    </aside>
  );
}
