import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { Button, ContextMenu, Modal, cn } from "@3pace/ui";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Folder,
  Globe,
  FolderGit2,
  FolderPlus,
  LayoutTemplate,
  Plus,
  Presentation,
} from "lucide-react";
import { useEffect, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";

interface ThreePaceBridge {
  pickFolder?: () => Promise<string | null>;
}

function DocKindIcon({ kind }: { kind: DocItem["kind"] }) {
  if (kind === "sheet") return <FileSpreadsheet size={15} strokeWidth={1.6} />;
  if (kind === "board") return <LayoutTemplate size={15} strokeWidth={1.6} />;
  if (kind === "slide") return <Presentation size={15} strokeWidth={1.6} />;
  return <FileText size={15} strokeWidth={1.6} />;
}

export function DocsLeftTree() {
  const {
    snapshot,
    activeDocId,
    activeLocalFile,
    openDocInWorkspace,
    openLocalFileInWorkspace,
    createNewDoc,
    refreshSnapshot,
  } = useAppState();

  const [newDocMenu, setNewDocMenu] = useState<{ x: number; y: number } | null>(null);
  const [mountModal, setMountModal] = useState(false);
  const [mountName, setMountName] = useState("");
  const [mountPath, setMountPath] = useState("");

  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [treesByFolder, setTreesByFolder] = useState<Record<string, LocalFileNode[]>>({});

  useEffect(() => {
    const first = snapshot.mountedFolders[0];
    if (first && !treesByFolder[first.id]) {
      setExpandedFolders((p) => ({ ...p, [first.id]: true }));
      void desktopApi.fetchFolderTree(first.id).then((nodes) => {
        setTreesByFolder((p) => ({ ...p, [first.id]: nodes }));
      });
    }
  }, [snapshot.mountedFolders, treesByFolder]);

  const toggleMountedFolder = async (folder: MountedFolder) => {
    const next = !expandedFolders[folder.id];
    setExpandedFolders((p) => ({ ...p, [folder.id]: next }));
    if (next && !treesByFolder[folder.id]) {
      const nodes = await desktopApi.fetchFolderTree(folder.id);
      setTreesByFolder((p) => ({ ...p, [folder.id]: nodes }));
    }
  };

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

  const privateDocs = snapshot.docs.filter((d) => d.visibility === "private" && !d.projectId);
  const sharedDocs = snapshot.docs.filter((d) => d.visibility === "shared" && !d.projectId);
  const projectDocs = snapshot.docs.filter((d) => Boolean(d.projectId));

  const renderDocRow = (doc: DocItem) => {
    const active = !activeLocalFile && activeDocId === doc.id;
    return (
      <button
        key={doc.id}
        type="button"
        onClick={() => openDocInWorkspace(doc.id)}
        className={cn("tp-list-item gap-2.5 py-2", active && "tp-is-active")}
        style={{ color: active ? "var(--ink-primary)" : "var(--ink-secondary)" }}
      >
        <span className="shrink-0" style={{ color: "var(--ink-tertiary)" }}>
          <DocKindIcon kind={doc.kind} />
        </span>
        <span className="min-w-0 flex-1 truncate" style={{ fontSize: 13.5, fontWeight: active ? 550 : 450 }}>
          {doc.title}
        </span>
        {doc.visibility === "shared" ? <Globe size={12} className="shrink-0" style={{ color: "var(--ink-muted)" }} /> : null}
      </button>
    );
  };

  const renderFileNodes = (folder: MountedFolder, nodes: LocalFileNode[], depth = 0) =>
    nodes.map((node) => {
      const key = `${folder.id}:${node.relativePath}`;
      if (node.kind === "dir") {
        const open = expandedDirs[key] ?? depth < 1;
        return (
          <div key={key}>
            <button
              type="button"
              onClick={() => setExpandedDirs((p) => ({ ...p, [key]: !open }))}
              className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left"
              style={{ paddingLeft: 8 + depth * 14, fontSize: 13, color: "var(--ink-secondary)", borderRadius: 8 }}
            >
              {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              <Folder size={12} />
              <span className="truncate">{node.name}</span>
            </button>
            {open && node.children ? renderFileNodes(folder, node.children, depth + 1) : null}
          </div>
        );
      }

      const selected =
        activeLocalFile?.folderId === folder.id && activeLocalFile.node.relativePath === node.relativePath;
      return (
        <button
          key={key}
          type="button"
          onClick={() => openLocalFileInWorkspace({ folderId: folder.id, folderName: folder.name, node })}
          className="flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left"
          style={{
            paddingLeft: 20 + depth * 14,
            fontSize: 13,
            borderRadius: 8,
            background: selected ? "var(--bg-raised)" : "transparent",
            color: selected ? "var(--ink-primary)" : "var(--ink-secondary)",
            fontWeight: selected ? 600 : 450,
          }}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FileCode2 size={12} />
            <span className="truncate">{node.name}</span>
          </span>
          {node.gitStatus ? (
            <span
              className="font-mono-code shrink-0 px-1"
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: node.gitStatus === "M" ? "var(--status-warning)" : "var(--status-online)",
              }}
            >
              {node.gitStatus}
            </span>
          ) : null}
        </button>
      );
    });

  const section = (label: string, docs: DocItem[]) =>
    docs.length === 0 ? null : (
      <div>
        <div className="px-2.5 pb-1.5" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
          {label}
        </div>
        <div className="flex flex-col gap-px">{docs.map(renderDocRow)}</div>
      </div>
    );

  return (
    <aside className="flex h-full w-[256px] shrink-0 flex-col select-none" style={{ background: "var(--bg-panel)", borderRight: "0.5px solid var(--edge-hairline)" }}>
      <div className="app-drag-region flex shrink-0 items-center justify-between px-4 pt-6 pb-3">
        <h1 className="tp-title" style={{ fontSize: 20, fontWeight: 600 }}>
          文档
        </h1>
        <button
          type="button"
          aria-label="新建"
          title="新建"
          className="tp-icon-btn app-no-drag"
          style={{ width: 30, height: 30, borderRadius: 9 }}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setNewDocMenu({ x: r.left, y: r.bottom + 6 });
          }}
        >
          <Plus size={17} strokeWidth={1.75} />
        </button>
      </div>

      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-2.5 pb-3">
        {section("我的", privateDocs)}
        {section("分享给我的", sharedDocs)}
        {section("项目里的", projectDocs)}
        {snapshot.docs.length === 0 ? (
          <p className="tp-hint px-2.5">右上角 + 新建一份。</p>
        ) : null}

        <div>
          <div className="flex items-center justify-between px-2.5 pb-1.5">
            <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>代码文件夹</span>
            <button
              type="button"
              aria-label="挂一个文件夹"
              title="挂一个文件夹"
              className="tp-icon-btn"
              style={{ width: 24, height: 24, borderRadius: 7 }}
              onClick={() => void handleMountFolderClick()}
            >
              <FolderPlus size={14} strokeWidth={1.7} />
            </button>
          </div>
          {snapshot.mountedFolders.length === 0 ? (
            <button type="button" className="tp-list-item py-2" style={{ color: "var(--ink-tertiary)", fontSize: 13 }} onClick={() => void handleMountFolderClick()}>
              挂一个电脑上的文件夹…
            </button>
          ) : null}
          {snapshot.mountedFolders.map((folder) => {
            const open = expandedFolders[folder.id] ?? false;
            const nodes = treesByFolder[folder.id] ?? [];
            return (
              <div key={folder.id} className="mb-1">
                <button type="button" onClick={() => void toggleMountedFolder(folder)} className="tp-list-item gap-2 py-2">
                  {open ? <ChevronDown size={13} style={{ color: "var(--ink-muted)" }} /> : <ChevronRight size={13} style={{ color: "var(--ink-muted)" }} />}
                  <FolderGit2 size={15} strokeWidth={1.6} style={{ color: "var(--ink-tertiary)" }} />
                  <span className="truncate" style={{ fontSize: 13.5, fontWeight: 550 }}>
                    {folder.name}
                  </span>
                </button>
                {open ? <div className="mt-0.5">{renderFileNodes(folder, nodes)}</div> : null}
              </div>
            );
          })}
        </div>
      </div>

      <ContextMenu
        open={Boolean(newDocMenu)}
        x={newDocMenu?.x ?? 0}
        y={newDocMenu?.y ?? 0}
        onClose={() => setNewDocMenu(null)}
        items={[
          { id: "doc", label: "文档", onSelect: () => void createNewDoc("doc", "未命名文档") },
          { id: "sheet", label: "表格", onSelect: () => void createNewDoc("sheet", "未命名表格") },
          { id: "board", label: "白板", onSelect: () => void createNewDoc("board", "未命名白板") },
          { id: "slide", label: "幻灯片", onSelect: () => void createNewDoc("slide", "未命名幻灯片") },
        ]}
      />

      <Modal
        open={mountModal}
        onClose={() => setMountModal(false)}
        title="挂一个文件夹"
        subtitle="在 3pace 里看和改里面的代码，Bot 改动前会先给你看。"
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
              挂上
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <input
            type="text"
            value={mountName}
            onChange={(e) => setMountName(e.target.value)}
            placeholder="显示名字（选填）"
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
