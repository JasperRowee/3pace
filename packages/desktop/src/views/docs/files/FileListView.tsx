/**
 * Track 9 default view: Swiss high-density file list (Finder-style), virtualized for 10k+ rows.
 * Keyboard: ↑↓ focus · Enter open · Space quick look · ⌘A select all · ⌘⌫/Delete trash · F2 rename.
 */
import { cn } from "@3pace/ui";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { fileTypeVisual } from "./fileTypeVisual";
import { useVirtualWindow } from "./useVirtualWindow";
import { formatBytes, type FileRow, type SortKey, type SortSpec } from "./vfs";

export const LIST_ROW_HEIGHT = 36;
const COLUMNS = "minmax(220px, 1fr) 150px 128px 80px 76px";

const SORT_COLUMNS: Array<{ key: SortKey | null; label: string; align?: "right" }> = [
  { key: "name", label: "名称" },
  { key: null, label: "所有者 · 权限" },
  { key: "updatedAt", label: "修改时间" },
  { key: "size", label: "大小", align: "right" },
  { key: "kind", label: "类型" },
];

export function formatListTime(ts: number | null): string {
  if (!ts) return "—";
  const d = new Date(ts);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface FileListViewProps {
  rows: readonly FileRow[];
  selectedIds: ReadonlySet<string>;
  onSelectionChange: (next: Set<string>) => void;
  sort: SortSpec;
  onSortChange: (next: SortSpec) => void;
  onActivate: (row: FileRow) => void;
  onQuickLook?: (row: FileRow) => void;
  onDelete?: (ids: string[]) => void;
  onRename?: (row: FileRow) => void;
  /** Owner / access column content */
  renderMeta?: (row: FileRow) => ReactNode;
  /** Trailing inline status (version badge, hover actions…) */
  renderActions?: (row: FileRow) => ReactNode;
  /** Replaces the name label (inline rename input); return null to keep the default */
  renderName?: (row: FileRow) => ReactNode | null;
  /** Secondary line under the name (search snippet, folder path) */
  renderSubtitle?: (row: FileRow) => ReactNode;
  onRowDragStart?: (row: FileRow, e: DragEvent<HTMLDivElement>) => void;
  onRowDragEnd?: () => void;
  onFolderDragOver?: (row: FileRow, e: DragEvent<HTMLDivElement>) => void;
  onFolderDrop?: (row: FileRow, e: DragEvent<HTMLDivElement>) => void;
  dropTargetId?: string | null;
  viewportHeightFallback?: number;
}

export function FileListView(props: FileListViewProps) {
  const { rows, selectedIds, onSelectionChange, sort, onSortChange, onActivate } = props;
  const rowHeight = LIST_ROW_HEIGHT;
  const win = useVirtualWindow(rows.length, rowHeight, { fallbackHeight: props.viewportHeightFallback });
  const [focusIndex, setFocusIndex] = useState(-1);
  const anchorRef = useRef<number | null>(null);

  useEffect(() => {
    if (focusIndex >= rows.length) setFocusIndex(rows.length - 1);
  }, [rows.length, focusIndex]);

  const selectRange = (from: number, to: number, base: ReadonlySet<string>) => {
    const next = new Set(base);
    const [a, b] = from < to ? [from, to] : [to, from];
    for (let i = a; i <= b; i += 1) next.add(rows[i]!.id);
    return next;
  };

  const handleRowClick = (e: MouseEvent<HTMLDivElement>, index: number) => {
    const row = rows[index]!;
    setFocusIndex(index);
    if (e.shiftKey && anchorRef.current !== null) {
      onSelectionChange(selectRange(anchorRef.current, index, new Set()));
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(selectedIds);
      if (next.has(row.id)) next.delete(row.id);
      else next.add(row.id);
      anchorRef.current = index;
      onSelectionChange(next);
      return;
    }
    anchorRef.current = index;
    onSelectionChange(new Set([row.id]));
  };

  const moveFocus = (index: number, extend: boolean) => {
    const clamped = Math.max(0, Math.min(rows.length - 1, index));
    setFocusIndex(clamped);
    win.scrollToIndex(clamped);
    if (extend && anchorRef.current !== null) onSelectionChange(selectRange(anchorRef.current, clamped, new Set()));
    else {
      anchorRef.current = clamped;
      onSelectionChange(new Set([rows[clamped]!.id]));
    }
  };

  const selectedOrFocused = (): string[] => {
    if (selectedIds.size > 0) return rows.filter((r) => selectedIds.has(r.id)).map((r) => r.id);
    const f = rows[focusIndex];
    return f ? [f.id] : [];
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (rows.length === 0) return;
    const target = e.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;
    const meta = e.metaKey || e.ctrlKey;
    const focused = rows[focusIndex];
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveFocus(focusIndex + 1, e.shiftKey);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(focusIndex < 0 ? 0 : focusIndex - 1, e.shiftKey);
    } else if (e.key === "Home") {
      e.preventDefault();
      moveFocus(0, e.shiftKey);
    } else if (e.key === "End") {
      e.preventDefault();
      moveFocus(rows.length - 1, e.shiftKey);
    } else if (e.key === "Enter" && focused) {
      e.preventDefault();
      onActivate(focused);
    } else if (e.key === " " && focused) {
      e.preventDefault();
      props.onQuickLook?.(focused);
    } else if (e.key === "F2" && focused) {
      e.preventDefault();
      props.onRename?.(focused);
    } else if (meta && e.key.toLowerCase() === "a") {
      e.preventDefault();
      onSelectionChange(new Set(rows.map((r) => r.id)));
    } else if ((meta && e.key === "Backspace") || e.key === "Delete") {
      const ids = selectedOrFocused();
      if (ids.length > 0) {
        e.preventDefault();
        props.onDelete?.(ids);
      }
    } else if (e.key === "Escape") {
      onSelectionChange(new Set());
    }
  };

  const visible: ReactNode[] = [];
  for (let i = win.start; i < win.end; i += 1) {
    const row = rows[i]!;
    const v = fileTypeVisual(row);
    const selected = selectedIds.has(row.id);
    const focused = i === focusIndex;
    const isDrop = props.dropTargetId === row.id;
    visible.push(
      <div
        key={row.id}
        role="row"
        data-file-row={row.id}
        data-focused={focused ? "true" : undefined}
        aria-selected={selected}
        draggable={Boolean(props.onRowDragStart)}
        onDragStart={props.onRowDragStart ? (e) => props.onRowDragStart!(row, e) : undefined}
        onDragEnd={props.onRowDragEnd}
        onDragOver={row.isFolder && props.onFolderDragOver ? (e) => props.onFolderDragOver!(row, e) : undefined}
        onDrop={row.isFolder && props.onFolderDrop ? (e) => props.onFolderDrop!(row, e) : undefined}
        onClick={(e) => handleRowClick(e, i)}
        onDoubleClick={() => onActivate(row)}
        className="group absolute left-0 right-0 grid cursor-default items-center px-3"
        style={{
          top: i * rowHeight,
          height: rowHeight,
          gridTemplateColumns: COLUMNS,
          columnGap: 12,
          background: selected || isDrop ? "var(--bg-raised)" : focused ? "var(--bg-subtle)" : undefined,
          boxShadow: isDrop ? "inset 0 0 0 1px var(--ink-primary)" : focused ? "inset 2px 0 0 var(--ink-primary)" : undefined,
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div role="gridcell" className="flex min-w-0 items-center gap-2.5">
          <v.Icon size={15} strokeWidth={1.7} style={{ color: v.color, flexShrink: 0 }} aria-hidden />
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5">
              {props.renderName?.(row) ?? (
                <span className="truncate" style={{ fontSize: 13, color: "var(--ink-primary)", fontWeight: row.isFolder ? 550 : 450 }}>
                  {row.name}
                </span>
              )}
              {row.gitStatus ? (
                <span className="tp-tabular shrink-0" title="Git 状态" style={{ fontSize: 10.5, fontWeight: 600, color: row.gitStatus === "M" ? "var(--status-warning)" : "var(--status-online)" }}>
                  {row.gitStatus}
                </span>
              ) : null}
            </div>
            {props.renderSubtitle ? props.renderSubtitle(row) : null}
          </div>
        </div>
        <div role="gridcell" className="min-w-0 truncate" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
          {props.renderMeta ? props.renderMeta(row) : row.source === "doc" ? "我的" : "本机"}
        </div>
        <div role="gridcell" className="tp-tabular truncate" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
          {formatListTime(row.updatedAt)}
        </div>
        <div role="gridcell" className="tp-tabular truncate text-right" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
          {row.isFolder ? "—" : formatBytes(row.sizeBytes)}
        </div>
        <div role="gridcell" className="relative flex min-w-0 items-center justify-between gap-1">
          <span className="truncate" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
            {v.label}
          </span>
          {props.renderActions ? (
            <span className={cn("absolute right-0 flex items-center", "opacity-0 group-hover:opacity-100 focus-within:opacity-100")}>
              {props.renderActions(row)}
            </span>
          ) : null}
        </div>
      </div>,
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" style={{ overflowX: "auto" }}>
      <div
        role="row"
        className="sticky top-0 z-10 grid shrink-0 items-center px-3"
        style={{
          minWidth: 640,
          height: 30,
          gridTemplateColumns: COLUMNS,
          columnGap: 12,
          background: "var(--bg-canvas)",
          borderBottom: "0.5px solid var(--edge-strong)",
        }}
      >
        {SORT_COLUMNS.map((c) => {
          const active = c.key !== null && sort.key === c.key;
          const ariaSort = active ? (sort.dir === "asc" ? "ascending" : "descending") : c.key ? "none" : undefined;
          const Arrow = sort.dir === "asc" ? ArrowUp : ArrowDown;
          return (
            <div
              key={c.label}
              role="columnheader"
              aria-sort={ariaSort}
              data-sort-key={c.key ?? undefined}
              onClick={
                c.key
                  ? () =>
                      onSortChange({
                        key: c.key!,
                        dir: active ? (sort.dir === "asc" ? "desc" : "asc") : c.key === "name" || c.key === "kind" ? "asc" : "desc",
                      })
                  : undefined
              }
              className={cn("flex select-none items-center gap-1", c.key && "cursor-pointer", c.align === "right" && "justify-end")}
              style={{ fontSize: 11.5, fontWeight: 500, color: active ? "var(--ink-primary)" : "var(--ink-muted)" }}
            >
              {c.label}
              {active ? <Arrow size={11} strokeWidth={2} aria-hidden /> : null}
            </div>
          );
        })}
      </div>
      <div
        ref={win.ref}
        role="grid"
        aria-label="文件列表"
        aria-multiselectable="true"
        aria-rowcount={rows.length}
        tabIndex={0}
        onScroll={win.onScroll}
        onKeyDown={onKeyDown}
        className="relative min-h-0 flex-1 outline-none"
        style={{ overflowY: "auto", minWidth: 640 }}
      >
        <div data-list-spacer style={{ position: "relative", height: `${win.totalHeight}px` }}>
          {visible}
        </div>
      </div>
    </div>
  );
}
