/**
 * Left outline rail: one thumbnail per slide (inert SVG), click to open, pointer-drag to reorder (→ `move_slide`),
 * ⌘ / Ctrl-click toggles and Shift-click extends a multi-selection (sent to AI as one capsule; Delete removes it),
 * context menu (new / apply layout / duplicate / delete) and keyboard (↑ ↓ ⌘D Delete).
 */
import { SLIDE_LAYOUTS, type SlideDeck, type SlideLayout } from "@3pace/canvas-core";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { POPOVER_STYLE } from "../design/DesignToolbarParts.tsx";
import { SlideSvg } from "./SlideParts.tsx";
import { railKey } from "./slideModel.ts";

export const LAYOUT_LABEL: Record<SlideLayout, string> = {
  title: "标题页",
  title_content: "标题与内容",
  two_col: "双栏",
  image_text: "图文",
  data: "数据",
  summary: "总结",
  blank: "空白",
};

export interface ThumbRailProps {
  deck: SlideDeck;
  order: string[];
  current: string;
  /** rail multi-selection (deck order; contains `current`) */
  selected: readonly string[];
  readOnly: boolean;
  /** slide ids with pending AI changes */
  changed: ReadonlySet<string>;
  aspect: number;
  onSelect: (id: string) => void;
  /** ⌘ / Ctrl / Shift click: extend or toggle the selection */
  onPick: (id: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean }) => void;
  onMove: (from: number, to: number) => void;
  onAdd: (afterId: string | null, layout?: SlideLayout) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onLayout: (id: string, layout: SlideLayout) => void;
}

export function SlideThumbRail(p: ThumbRailProps) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number; startY: number; active: boolean } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const cb = useRef(p);
  cb.current = p;

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [menu]);

  const indexAt = (clientY: number): number => {
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-thumb]") ?? [])];
    for (let i = 0; i < items.length; i++) {
      const r = items[i]!.getBoundingClientRect();
      if (clientY < r.top + r.height / 2) return i;
    }
    return Math.max(0, items.length - 1);
  };

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const active = d.active || Math.abs(e.clientY - d.startY) > 6;
      setDrag({ ...d, active, to: active ? indexAt(e.clientY) : d.from });
    };
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      if (d?.active && d.to !== d.from) cb.current.onMove(d.from, d.to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [drag !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const idx = p.order.indexOf(p.current);
  return (
    <aside aria-label="幻灯片大纲" className="flex h-full w-full flex-col" style={{ background: "var(--bg-panel)" }}>
      <div className="flex h-9 shrink-0 items-center justify-between px-3" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <span className="text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
          幻灯片 <span className="tp-tabular">{p.order.length}</span>
        </span>
        {!p.readOnly ? (
          <button type="button" aria-label="新建幻灯片" onClick={() => p.onAdd(p.current)} className="tp-press flex h-6 w-6 items-center justify-center rounded-[7px] border-0 bg-transparent" style={{ color: "var(--ink-secondary)" }}>
            <Plus size={14} />
          </button>
        ) : null}
      </div>
      <ol
        ref={listRef}
        role="listbox"
        aria-multiselectable="true"
        aria-label="幻灯片"
        tabIndex={0}
        className="m-0 min-h-0 flex-1 overflow-y-auto p-2 outline-none"
        onKeyDown={(e) => {
          const a = railKey(e.nativeEvent, idx, p.order.length);
          if (!a) return;
          e.preventDefault();
          e.stopPropagation();
          if (a.kind === "select") p.onSelect(p.order[a.index]!);
          else if (p.readOnly) return;
          else if (a.kind === "duplicate") p.onDuplicate(p.current);
          else p.onDelete(p.current);
        }}
      >
        {p.order.map((id, i) => {
          const selected = p.selected.includes(id);
          const isCurrent = id === p.current;
          const dropHere = drag?.active && drag.to === i && drag.from !== i;
          return (
            <li
              key={id}
              data-thumb={id}
              role="option"
              aria-selected={selected}
              aria-current={isCurrent ? "true" : undefined}
              aria-label={`第 ${i + 1} 页`}
              className="mb-2 flex list-none gap-1.5"
              style={{ opacity: drag?.active && drag.from === i ? 0.45 : 1, borderTop: dropHere && drag.to < drag.from ? "1.5px solid var(--ink-primary)" : "1.5px solid transparent", borderBottom: dropHere && drag.to > drag.from ? "1.5px solid var(--ink-primary)" : "1.5px solid transparent" }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                if (e.metaKey || e.ctrlKey || e.shiftKey) {
                  p.onPick(id, { meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey });
                  return;
                }
                p.onSelect(id);
                if (!p.readOnly) setDrag({ from: i, to: i, startY: e.clientY, active: false });
              }}
              onContextMenu={(e) => {
                if (p.readOnly) return;
                e.preventDefault();
                if (!p.selected.includes(id)) p.onSelect(id);
                setMenu({ id, x: e.clientX, y: e.clientY });
              }}
            >
              <span className="tp-tabular w-4 shrink-0 pt-0.5 text-right text-[11px]" style={{ color: selected ? "var(--ink-primary)" : "var(--ink-muted)", fontWeight: isCurrent ? 600 : 400 }}>
                {i + 1}
              </span>
              <div className="relative min-w-0 flex-1 overflow-hidden rounded-[6px]" style={{ aspectRatio: String(p.aspect), boxShadow: isCurrent ? "0 0 0 1.5px var(--ink-primary)" : selected ? "0 0 0 1.5px var(--ink-tertiary)" : "0 0 0 0.5px var(--edge-strong)", background: "var(--bg-canvas)", cursor: p.readOnly ? "pointer" : "grab" }}>
                <SlideSvg deck={p.deck} pageId={id} className="pointer-events-none h-full w-full" />
                {p.changed.has(id) ? <span aria-label="有 AI 修改" className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full" style={{ background: "var(--ink-primary)" }} /> : null}
              </div>
            </li>
          );
        })}
      </ol>
      {menu ? (
        <div role="menu" aria-label="幻灯片操作" className="fixed z-50 w-[180px] rounded-[12px] p-1" style={{ ...POPOVER_STYLE, left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()}>
          <MenuItem label="新建幻灯片" onClick={() => (setMenu(null), p.onAdd(menu.id))} />
          <MenuItem label="复制" hint="⌘D" onClick={() => (setMenu(null), p.onDuplicate(menu.id))} />
          <MenuItem label="删除" hint="⌫" disabled={p.order.length <= 1} onClick={() => (setMenu(null), p.onDelete(menu.id))} />
          <div className="my-1 h-px" style={{ background: "var(--edge-hairline)" }} />
          <div className="px-2.5 py-1 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
            套用版式
          </div>
          {SLIDE_LAYOUTS.map((l) => (
            <MenuItem key={l} label={LAYOUT_LABEL[l]} onClick={() => (setMenu(null), p.onLayout(menu.id, l))} />
          ))}
        </div>
      ) : null}
    </aside>
  );
}

function MenuItem({ label, hint, disabled, onClick }: { label: string; hint?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick} className="flex h-8 w-full items-center justify-between rounded-[8px] border-0 bg-transparent px-2.5 text-left text-[12px] hover:bg-[var(--bg-hover)] disabled:opacity-40" style={{ color: "var(--ink-primary)" }}>
      {label}
      {hint ? <span style={{ color: "var(--ink-muted)" }}>{hint}</span> : null}
    </button>
  );
}
