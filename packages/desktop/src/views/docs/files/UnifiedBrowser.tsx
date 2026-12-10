/**
 * Track 9 unified browser: a mounted folder (any depth, fetched level by level for the current path — no depth cap)
 * or an archive (zip / tar) listed with the same FileListView
 * and one breadcrumb trail back to hosted folders. Files open in place: local files in the workspace, archive
 * entries in the archive viewer with the entry focused.
 */
import type { DocItem, LocalFileNode, MountedFolder } from "@3pace/shared";
import { ChevronRight, Code2, Home, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { requestArchiveEntryFocus } from "./archiveFocus";
import { FileListView } from "./FileListView";
import {
  archiveChildRows,
  locationCrumbs,
  locationForRow,
  mountedChildRows,
  type ArchiveEntryLike,
  type ArchiveKind,
  type FileLocation,
} from "./unifiedNav";
import { sortRows, type FileRow, type SortSpec } from "./vfs";

export interface UnifiedBrowserLoaders {
  /** Direct children of `relativePath` ("" = mount root) in a mounted folder. */
  fetchLevel: (folderId: string, relativePath: string) => Promise<LocalFileNode[]>;
  listArchive: (
    doc: DocItem,
    kind: ArchiveKind,
    signal: AbortSignal,
  ) => Promise<{ ok: true; entries: ArchiveEntryLike[] } | { ok: false; error: string }>;
}

export type BrowseLocation = Exclude<FileLocation, { kind: "docs" }>;


export function UnifiedBrowser({
  loc,
  docs,
  mountedFolders,
  loaders,
  onNavigate,
  onOpenLocalFile,
  onOpenDoc,
  onOpenInIde,
}: {
  loc: BrowseLocation;
  docs: readonly DocItem[];
  mountedFolders: readonly MountedFolder[];
  loaders: UnifiedBrowserLoaders;
  onNavigate: (next: FileLocation) => void;
  onOpenLocalFile: (folderId: string, node: LocalFileNode) => void;
  onOpenDoc: (docId: string) => void;
  onOpenInIde: (folderId: string) => void;
}) {
  const sourceKey = loc.kind === "mounted" ? `m:${loc.folderId}` : `a:${loc.docId}`;
  /** Mounted-folder levels loaded so far, keyed by `source + path` (so a source switch never reuses a level). */
  const [levels, setLevels] = useState<Map<string, LocalFileNode[]>>(() => new Map());
  const mountedPath = loc.kind === "mounted" ? loc.path.replace(/^\/+|\/+$/g, "") : "";
  const levelKey = `${sourceKey}\u0000${mountedPath}`;
  const tree = loc.kind === "mounted" ? (levels.get(levelKey) ?? null) : null;
  const [entries, setEntries] = useState<ArchiveEntryLike[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<SortSpec>({ key: "name", dir: "asc" });
  const archiveDoc = loc.kind === "archive" ? docs.find((d) => d.id === loc.docId) : undefined;

  // New source: drop the archive listing and any error.
  useEffect(() => {
    setEntries(null);
    setError(null);
  }, [sourceKey]);

  // Mounted folder: fetch the level of the current path on demand (cached per path).
  useEffect(() => {
    if (loc.kind !== "mounted" || levels.has(levelKey)) return;
    const ac = new AbortController();
    setError(null);
    void loaders
      .fetchLevel(loc.folderId, mountedPath)
      .then((nodes) => {
        if (!ac.signal.aborted) setLevels((prev) => new Map(prev).set(levelKey, nodes));
      })
      .catch((e: unknown) => !ac.signal.aborted && setError(e instanceof Error ? e.message : "读取文件夹失败"));
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levelKey, levels]);

  // Archive: listed once per source; sub-folder navigation reuses the listing.
  useEffect(() => {
    if (loc.kind === "mounted") return;
    const ac = new AbortController();
    if (archiveDoc) {
      void loaders.listArchive(archiveDoc, loc.archive, ac.signal).then((res) => {
        if (ac.signal.aborted) return;
        if (res.ok) setEntries(res.entries);
        else setError(res.error);
      });
    } else {
      setError("压缩包已不存在");
    }
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  const rows = useMemo(() => {
    const raw =
      loc.kind === "mounted"
        ? tree
          ? mountedChildRows(loc.folderId, tree, "")
          : []
        : entries
          ? archiveChildRows(loc.docId, entries, loc.path)
          : [];
    return sortRows(raw, sort);
  }, [loc, tree, entries, sort]);

  const crumbs = locationCrumbs(loc, { docs, mountedFolders });
  const loading = !error && (loc.kind === "mounted" ? tree === null : entries === null);

  const activate = (row: FileRow) => {
    const next = locationForRow(row, loc.kind === "archive" ? loc.archive : "zip");
    if (next) {
      setSelected(new Set());
      onNavigate(next);
      return;
    }
    if (loc.kind === "mounted" && tree) {
      const prefix = `local:${loc.folderId}:`;
      const rel = row.id.startsWith(prefix) ? row.id.slice(prefix.length) : "";
      const node = tree.find((x) => x.relativePath === rel) ?? null;
      if (node) onOpenLocalFile(loc.folderId, node);
      return;
    }
    if (loc.kind === "archive" && row.path) {
      requestArchiveEntryFocus(loc.docId, row.path);
      onOpenDoc(loc.docId);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-unified-browser={loc.kind}>
      <div className="flex min-w-0 items-center gap-2">
        <nav aria-label="文件路径" className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 text-[12px]">
          {crumbs.map((c, i) => {
            const last = i === crumbs.length - 1;
            return (
              <div key={`${i}:${c.label}`} className="flex min-w-0 items-center gap-0.5">
                {i > 0 ? <ChevronRight size={12} className="shrink-0" style={{ color: "var(--ink-muted)" }} /> : null}
                <button
                  type="button"
                  data-crumb
                  disabled={last}
                  aria-current={last ? "location" : undefined}
                  className="tp-press inline-flex h-[24px] max-w-[200px] cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2 font-medium disabled:cursor-default"
                  style={{ color: last ? "var(--ink-primary)" : "var(--ink-tertiary)" }}
                  onClick={() => onNavigate(c.loc)}
                >
                  {i === 0 ? <Home size={11.5} strokeWidth={1.8} /> : null}
                  <span className="truncate">{c.label}</span>
                </button>
              </div>
            );
          })}
        </nav>
        {loc.kind === "mounted" ? (
          <button
            type="button"
            data-action="open-in-ide"
            className="tp-press inline-flex h-[28px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-2.5"
            style={{ fontSize: 12, color: "var(--ink-primary)", background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
            onClick={() => onOpenInIde(loc.folderId)}
          >
            <Code2 size={13} strokeWidth={1.7} /> 在代码 IDE 中打开
          </button>
        ) : null}
      </div>
      {error ? (
        <div role="alert" className="rounded-[12px] px-3 py-2" style={{ fontSize: 12.5, color: "var(--status-danger)", background: "var(--bg-subtle)" }}>
          {error}
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-[12px]" style={{ border: "0.5px solid var(--edge-hairline)", background: "var(--bg-canvas)" }}>
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            <Loader2 size={14} className="animate-spin" /> 正在读取…
          </div>
        ) : (
          <FileListView
            rows={rows}
            selectedIds={selected}
            onSelectionChange={setSelected}
            sort={sort}
            onSortChange={setSort}
            onActivate={activate}
            onQuickLook={activate}
            viewportHeightFallback={640}
          />
        )}
      </div>
    </div>
  );
}
