/**
 * Track 9 left-rail trees: hosted folders (vault docs nested by parentId, drop target for moves) and mounted local
 * folders (lazy-loaded once on expand, Git status badges, files open in the code workspace).
 */
import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { ChevronRight, FileText, Folder, FolderGit2 } from "lucide-react";
import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import { buildFolderForest, summarizeGitStatus, type FolderNode } from "./vfs";

export const DOC_DRAG_MIME = "application/x-3pace-doc-ids";

function ancestorsOf(docs: readonly DocItem[], id: string | null | undefined): Set<string> {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const out = new Set<string>();
  let cursor = id ? byId.get(id)?.parentId : null;
  while (cursor && !out.has(cursor)) {
    out.add(cursor);
    cursor = byId.get(cursor)?.parentId ?? null;
  }
  return out;
}

const rowStyle = (depth: number, active: boolean) => ({
  minHeight: 28,
  paddingLeft: 6 + depth * 14,
  background: active ? "var(--bg-raised)" : undefined,
  color: active ? "var(--ink-primary)" : "var(--ink-secondary)",
  fontSize: 12.5,
});

function Chevron({ open, visible, onClick }: { open: boolean; visible: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-action="toggle"
      aria-label={open ? "折叠" : "展开"}
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="inline-flex h-5 w-4 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0"
      style={{ color: "var(--ink-muted)", visibility: visible ? "visible" : "hidden" }}
    >
      <ChevronRight size={12} style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform 120ms var(--ease-out)" }} />
    </button>
  );
}

export function HostedFolderTree({
  docs,
  activeFolderId,
  onOpen,
  onDropDocs,
}: {
  docs: readonly DocItem[];
  activeFolderId?: string | null;
  onOpen: (folderId: string) => void;
  onDropDocs?: (docIds: string[], folderId: string) => void;
}) {
  const forest = useMemo(() => buildFolderForest(docs), [docs]);
  const [expanded, setExpanded] = useState<Set<string>>(() => ancestorsOf(docs, activeFolderId));
  const [dropId, setDropId] = useState<string | null>(null);
  if (forest.length === 0) return null;

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const onDragOver = (e: DragEvent<HTMLElement>, id: string) => {
    if (!onDropDocs || !e.dataTransfer.types.includes(DOC_DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropId(id);
  };
  const onDrop = (e: DragEvent<HTMLElement>, id: string) => {
    setDropId(null);
    if (!onDropDocs) return;
    try {
      const ids = JSON.parse(e.dataTransfer.getData(DOC_DRAG_MIME)) as unknown;
      if (Array.isArray(ids)) {
        e.preventDefault();
        onDropDocs(ids.filter((x): x is string => typeof x === "string" && x !== id), id);
      }
    } catch {
      /* foreign drag payload */
    }
  };

  const render = (nodes: FolderNode[], depth: number): ReactNode =>
    nodes.map((n) => {
      const open = expanded.has(n.id);
      const active = activeFolderId === n.id;
      return (
        <li key={n.id} role="treeitem" aria-level={depth + 1} aria-expanded={n.children.length ? open : undefined} aria-selected={active} data-folder-id={n.id} className="list-none">
          <div
            className="flex items-center gap-1 rounded-[8px]"
            style={{ ...rowStyle(depth, active), boxShadow: dropId === n.id ? "inset 0 0 0 1px var(--ink-primary)" : undefined }}
            onDragOver={(e) => onDragOver(e, n.id)}
            onDragLeave={() => setDropId((c) => (c === n.id ? null : c))}
            onDrop={(e) => onDrop(e, n.id)}
          >
            <Chevron open={open} visible={n.children.length > 0} onClick={() => toggle(n.id)} />
            <button
              type="button"
              data-action="open"
              onClick={() => onOpen(n.id)}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
              style={{ color: "inherit", fontSize: "inherit", fontWeight: active ? 550 : 450 }}
            >
              <Folder size={13.5} strokeWidth={1.7} style={{ color: "#D97706", flexShrink: 0 }} />
              <span className="truncate">{n.title}</span>
            </button>
          </div>
          {open && n.children.length > 0 ? (
            <ul role="group" className="m-0 p-0">
              {render(n.children, depth + 1)}
            </ul>
          ) : null}
        </li>
      );
    });

  return (
    <ul role="tree" aria-label="文件夹" className="m-0 flex flex-col gap-px p-0">
      {render(forest, 0)}
    </ul>
  );
}

/** Returns `nodes` with the directory at `rel` given `children` (immutable path copy). */
function withChildren(nodes: LocalFileNode[], rel: string, children: LocalFileNode[]): LocalFileNode[] {
  return nodes.map((x) =>
    x.relativePath === rel
      ? { ...x, children }
      : x.children && rel.startsWith(`${x.relativePath}/`)
        ? { ...x, children: withChildren(x.children, rel, children) }
        : x,
  );
}

export function MountedFolderTree({
  folder,
  fetchTree,
  fetchLevel,
  onOpenFile,
  onOpenRoot,
  trailing,
}: {
  folder: MountedFolder;
  fetchTree: (folderId: string) => Promise<LocalFileNode[]>;
  /** Loads one level for directories the overview scan left unexpanded (deeper than its depth cap). */
  fetchLevel?: (folderId: string, relativePath: string) => Promise<LocalFileNode[]>;
  onOpenFile: (folder: MountedFolder, node: LocalFileNode) => void;
  onOpenRoot?: (folder: MountedFolder) => void;
  trailing?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [nodes, setNodes] = useState<LocalFileNode[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [openDirs, setOpenDirs] = useState<Set<string>>(new Set());

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && nodes === null && !loading) {
      setLoading(true);
      void fetchTree(folder.id)
        .then((tree) => setNodes(tree))
        .catch(() => setNodes([]))
        .finally(() => setLoading(false));
    }
  };

  const summary = nodes ? summarizeGitStatus(nodes) : null;
  const summaryText = summary ? (["M", "A", "U"] as const).filter((k) => summary[k] > 0).map((k) => `${k}${summary[k]}`).join(" ") : "";

  const render = (list: LocalFileNode[], depth: number): ReactNode =>
    [...list]
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1))
      .map((n) => {
        const isDir = n.kind === "dir";
        const dirOpen = openDirs.has(n.relativePath);
        return (
          <li key={n.relativePath} role="treeitem" aria-level={depth + 1} aria-expanded={isDir ? dirOpen : undefined} className="list-none">
            <div
              data-local-path={n.relativePath}
              onClick={() => {
                if (isDir && n.children === undefined && fetchLevel && !openDirs.has(n.relativePath)) {
                  void fetchLevel(folder.id, n.relativePath)
                    .then((children) => setNodes((prev) => (prev ? withChildren(prev, n.relativePath, children) : prev)))
                    .catch(() => setNodes((prev) => (prev ? withChildren(prev, n.relativePath, []) : prev)));
                }
                if (isDir)
                  setOpenDirs((prev) => {
                    const next = new Set(prev);
                    if (next.has(n.relativePath)) next.delete(n.relativePath);
                    else next.add(n.relativePath);
                    return next;
                  });
                else onOpenFile(folder, n);
              }}
              className="flex cursor-pointer items-center gap-1.5 rounded-[8px]"
              style={rowStyle(depth, false)}
            >
              <span className="inline-flex w-4 shrink-0 justify-center" style={{ color: "var(--ink-muted)" }}>
                {isDir ? <ChevronRight size={12} style={{ transform: dirOpen ? "rotate(90deg)" : undefined }} /> : null}
              </span>
              {isDir ? (
                <Folder size={13} strokeWidth={1.7} style={{ color: "#D97706", flexShrink: 0 }} />
              ) : (
                <FileText size={13} strokeWidth={1.7} style={{ color: "var(--ink-tertiary)", flexShrink: 0 }} />
              )}
              <span className="min-w-0 flex-1 truncate">{n.name}</span>
              {n.gitStatus ? (
                <span className="tp-tabular shrink-0 pr-1.5" style={{ fontSize: 10.5, fontWeight: 600, color: n.gitStatus === "M" ? "var(--status-warning)" : "var(--status-online)" }}>
                  {n.gitStatus}
                </span>
              ) : null}
            </div>
            {isDir && dirOpen && n.children?.length ? (
              <ul role="group" className="m-0 p-0">
                {render(n.children, depth + 1)}
              </ul>
            ) : null}
          </li>
        );
      });

  return (
    <div role="tree" aria-label={folder.name}>
      <div className="group flex items-center gap-1 rounded-[8px]" style={rowStyle(0, false)}>
        <Chevron open={open} visible onClick={toggle} />
        <button
          type="button"
          onClick={() => (onOpenRoot ? onOpenRoot(folder) : toggle())}
          title={folder.rootPath}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
          style={{ color: "inherit", fontSize: 13 }}
        >
          <FolderGit2 size={14} strokeWidth={1.6} style={{ color: "#D97706", flexShrink: 0 }} />
          <span className="truncate">{folder.name}</span>
        </button>
        {summaryText ? (
          <span data-git-summary className="tp-tabular shrink-0" style={{ fontSize: 10.5, color: "var(--status-warning)" }}>
            {summaryText}
          </span>
        ) : null}
        {trailing}
      </div>
      {open ? (
        loading ? (
          <div className="py-1 pl-9" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>加载中…</div>
        ) : nodes && nodes.length > 0 ? (
          <ul role="group" className="m-0 max-h-[320px] overflow-y-auto p-0">{render(nodes, 1)}</ul>
        ) : (
          <div className="py-1 pl-9" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>空目录</div>
        )
      ) : null}
    </div>
  );
}
