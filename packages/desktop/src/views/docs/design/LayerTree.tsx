/**
 * Collapsible page + layer tree (left column). Top-most layer first (Figma order). Rename on double click, eye /
 * lock toggles, drag to reorder (upper half = above, lower half = below, middle of a container = into it).
 */
import { childrenOf, isContainer, keyBetween, sortedPages, type DesignNode, type DesignOp, type DesignScene } from "@3pace/canvas-core";
import { ChevronDown, ChevronRight, Circle, Eye, EyeOff, Frame, Group, Image as ImageIcon, Lock, Minus, MoveUpRight, PenLine, Plus, Square, Type, Unlock, Brush, Grid3x3, Spline } from "lucide-react";
import { useState, type DragEvent, type ReactNode } from "react";
import type { OpsMeta } from "@3pace/canvas-core/render";

export interface LayerTreeProps {
  scene: DesignScene;
  pageId: string | null;
  selection: string[];
  collapsed: ReadonlySet<string>;
  onSelect: (ids: string[], additive: boolean) => void;
  onToggleCollapse: (id: string) => void;
  onOps: (ops: DesignOp[], meta: OpsMeta) => void;
  onPage: (pageId: string) => void;
  readOnly: boolean;
}

const ICONS: Record<DesignNode["type"], ReactNode> = {
  frame: <Frame size={12} />,
  group: <Group size={12} />,
  rect: <Square size={12} />,
  ellipse: <Circle size={12} />,
  line: <Minus size={12} />,
  arrow: <MoveUpRight size={12} />,
  path: <Spline size={12} />,
  text: <Type size={12} />,
  image: <ImageIcon size={12} />,
  mosaic: <Grid3x3 size={12} />,
  brush: <Brush size={12} />,
};

const DRAG_MIME = "application/x-3pace-design-node";

export function LayerTree(props: LayerTreeProps) {
  const { scene, pageId, readOnly } = props;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; where: "above" | "below" | "into" } | null>(null);
  const pages = sortedPages(scene);

  const addPage = () => {
    const id = `pg_${Math.random().toString(36).slice(2, 10)}`;
    props.onOps([{ op: "create_page", page: { id, name: `Page ${pages.length + 1}` } }], { label: "新建页面" });
    props.onPage(id);
  };

  const onDrop = (target: DesignNode, e: DragEvent) => {
    e.preventDefault();
    const where = drop?.where;
    setDrop(null);
    const id = e.dataTransfer.getData(DRAG_MIME);
    if (!id || id === target.id || readOnly || !where) return;
    if (where === "into" && isContainer(target)) {
      props.onOps([{ op: "move", id, parentId: target.id }], { label: "移入", select: [id] });
      return;
    }
    if (where === "below") {
      props.onOps([{ op: "move", id, parentId: target.parentId, beforeId: target.id }], { label: "调整层级", select: [id] });
      return;
    }
    const sibs = childrenOf(scene, target.parentId).filter((n) => n.id !== id);
    const above = sibs[sibs.findIndex((n) => n.id === target.id) + 1];
    let z: string;
    try {
      z = keyBetween(target.z, above?.z ?? null);
    } catch {
      props.onOps([{ op: "move", id, parentId: target.parentId }], { label: "调整层级", select: [id] });
      return;
    }
    props.onOps([{ op: "move", id, parentId: target.parentId, z }], { label: "调整层级", select: [id] });
  };

  const row = (n: DesignNode, depth: number): ReactNode => {
    const kids = isContainer(n) ? [...childrenOf(scene, n.id)].reverse() : [];
    const open = !props.collapsed.has(n.id);
    const selected = props.selection.includes(n.id);
    const marker = drop?.id === n.id ? drop.where : null;
    return (
      <li key={n.id} role="treeitem" aria-selected={selected} aria-expanded={kids.length ? open : undefined} className="list-none">
        <div
          draggable={!readOnly && !n.locked}
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_MIME, n.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragOver={(e) => {
            if (readOnly) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            const t = (e.clientY - r.top) / Math.max(1, r.height);
            setDrop({ id: n.id, where: isContainer(n) && t > 0.3 && t < 0.7 ? "into" : t < 0.5 ? "above" : "below" });
          }}
          onDragLeave={() => setDrop((d) => (d?.id === n.id ? null : d))}
          onDrop={(e) => onDrop(n, e)}
          onClick={(e) => props.onSelect([n.id], e.shiftKey || e.metaKey)}
          onDoubleClick={() => !readOnly && setRenaming(n.id)}
          className="group flex h-7 cursor-default items-center gap-1 pr-1.5 text-[12px]"
          style={{
            paddingLeft: 6 + depth * 12,
            background: selected ? "var(--bg-raised)" : marker === "into" ? "var(--bg-hover)" : undefined,
            color: n.visible ? "var(--ink-primary)" : "var(--ink-muted)",
            boxShadow: marker === "above" ? "inset 0 1px 0 var(--ink-primary)" : marker === "below" ? "inset 0 -1px 0 var(--ink-primary)" : undefined,
          }}
        >
          {kids.length ? (
            <button
              type="button"
              aria-label={open ? `折叠 ${n.name}` : `展开 ${n.name}`}
              onClick={(e) => {
                e.stopPropagation();
                props.onToggleCollapse(n.id);
              }}
              className="flex h-4 w-4 shrink-0 items-center justify-center border-0 bg-transparent p-0"
              style={{ color: "var(--ink-tertiary)" }}
            >
              {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}
          <span className="shrink-0" style={{ color: "var(--ink-tertiary)" }}>
            {n.type === "brush" && n.role === "selection-mask" ? <PenLine size={12} /> : ICONS[n.type]}
          </span>
          {renaming === n.id ? (
            <input
              autoFocus
              defaultValue={n.name}
              aria-label="图层名称"
              maxLength={200}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                setRenaming(null);
                const v = e.currentTarget.value.trim();
                if (v && v !== n.name) props.onOps([{ op: "set_props", id: n.id, props: { name: v } }], { label: "重命名" });
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setRenaming(null);
              }}
              className="h-5 min-w-0 flex-1 rounded-[4px] border-0 px-1 text-[12px] outline-none"
              style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }}
            />
          ) : (
            <span className="min-w-0 flex-1 truncate">{n.name || n.type}</span>
          )}
          <button
            type="button"
            aria-label={`${n.visible ? "隐藏" : "显示"} ${n.name}`}
            disabled={readOnly}
            onClick={(e) => {
              e.stopPropagation();
              props.onOps([{ op: "set_props", id: n.id, props: { visible: !n.visible } }], { label: n.visible ? "隐藏" : "显示" });
            }}
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border-0 bg-transparent p-0 ${n.visible ? "opacity-0 group-hover:opacity-100" : ""}`}
            style={{ color: "var(--ink-tertiary)" }}
          >
            {n.visible ? <Eye size={11} /> : <EyeOff size={11} />}
          </button>
          <button
            type="button"
            aria-label={`${n.locked ? "解锁" : "锁定"} ${n.name}`}
            disabled={readOnly}
            onClick={(e) => {
              e.stopPropagation();
              props.onOps([{ op: "set_props", id: n.id, props: { locked: !n.locked } }], { label: n.locked ? "解锁" : "锁定" });
            }}
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border-0 bg-transparent p-0 ${n.locked ? "" : "opacity-0 group-hover:opacity-100"}`}
            style={{ color: "var(--ink-tertiary)" }}
          >
            {n.locked ? <Lock size={11} /> : <Unlock size={11} />}
          </button>
        </div>
        {kids.length && open ? <ul role="group" className="m-0 p-0">{kids.map((k) => row(k, depth + 1))}</ul> : null}
      </li>
    );
  };

  const top = pageId ? [...childrenOf(scene, pageId)].reverse() : [];
  return (
    <div className="flex h-full min-h-0 flex-col" style={{ background: "var(--bg-panel)" }}>
      <div className="flex h-8 shrink-0 items-center justify-between px-3 text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
        <span>页面</span>
        {!readOnly ? (
          <button type="button" aria-label="新建页面" onClick={addPage} className="flex h-5 w-5 items-center justify-center rounded-[5px] border-0 bg-transparent p-0" style={{ color: "var(--ink-tertiary)" }}>
            <Plus size={12} />
          </button>
        ) : null}
      </div>
      <ul role="listbox" aria-label="页面" className="m-0 shrink-0 p-0 pb-1">
        {pages.map((p) => (
          <li
            key={p.id}
            role="option"
            aria-selected={p.id === pageId}
            onClick={() => props.onPage(p.id)}
            className="flex h-7 cursor-default list-none items-center px-3 text-[12px]"
            style={{ background: p.id === pageId ? "var(--bg-raised)" : undefined, color: "var(--ink-primary)" }}
          >
            <span className="truncate">{p.name}</span>
          </li>
        ))}
      </ul>
      <div className="h-8 shrink-0 px-3 pt-2 text-[11px] font-medium" style={{ color: "var(--ink-tertiary)", borderTop: "0.5px solid var(--edge-hairline)" }}>
        图层
      </div>
      <ul role="tree" aria-label="图层" className="m-0 min-h-0 flex-1 overflow-y-auto p-0 pb-4">
        {top.map((n) => row(n, 0))}
        {top.length === 0 ? (
          <li className="list-none px-3 py-2 text-[12px]" style={{ color: "var(--ink-muted)" }}>
            空页面 — 按 F 画画板
          </li>
        ) : null}
      </ul>
    </div>
  );
}
