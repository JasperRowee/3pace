/**
 * Track 2 canvas virtual grid. Only the visible window is drawn (geometry is O(log n), 100k+ rows scroll natively);
 * frozen rows / cols, merges, conditional decorations and token colours come from the sheet model.
 *
 * Input: a single always-focused <textarea> sink sits over the active cell. Printable keys and IME composition go to
 * it natively (no preventDefault), so Chinese input typed into a selected cell starts the edit with nothing lost and
 * the candidate window appears next to the cell. Navigation / commands come from `keyToGridAction`.
 */
import type { SheetEngine, SheetTab } from "@3pace/shared";
import { colToLetters, formatA1Cell, type CellDecoration } from "@3pace/shared";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Axis, mergeIndex, type CellRect } from "./geometry.ts";
import { keyToGridAction, type GridAction } from "./keymap.ts";
import { fillPaint, readGridPalette, type GridPalette } from "./palette.ts";
import type { GhostCell } from "./ghostDiff.ts";

export const ROW_H = 28;
export const COL_W = 104;
export const HEAD_W = 48;
export const HEAD_H = 26;
const FONT = '"Geist Variable", "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif';
const MONO = '"Geist Mono Variable", "SF Mono", ui-monospace, monospace';

export interface GridPoint {
  r: number;
  c: number;
}
export interface GridSelection {
  anchor: GridPoint;
  focus: GridPoint;
}

export const selectionRect = (s: GridSelection): CellRect => ({
  r1: Math.min(s.anchor.r, s.focus.r),
  c1: Math.min(s.anchor.c, s.focus.c),
  r2: Math.max(s.anchor.r, s.focus.r),
  c2: Math.max(s.anchor.c, s.focus.c),
});

export interface CanvasGridProps {
  tab: SheetTab;
  engine: SheetEngine;
  rowCount: number;
  colCount: number;
  hiddenRows: ReadonlySet<number>;
  decorations: ReadonlyMap<string, CellDecoration>;
  ghosts: ReadonlyMap<string, GhostCell>;
  selection: GridSelection;
  editing: GridPoint | null;
  readOnly: boolean;
  sinkRef: RefObject<HTMLTextAreaElement | null>;
  /** bump to force a redraw (theme change) */
  themeKey?: string;
  onSelect: (sel: GridSelection) => void;
  /** typing / IME started an edit in the selected cell (seed = what is in the sink) */
  onBeginEdit: (seed: string) => void;
  onEditExisting: () => void;
  onDraft: (text: string) => void;
  onCommit: (dr: number, dc: number) => void;
  onCancel: () => void;
  onAction: (a: GridAction) => void;
  onColResize: (c: number, px: number) => void;
  /** while a formula is being typed, a click inserts a reference instead of moving; return true when consumed */
  onPickReference?: (sel: GridSelection) => boolean;
  onGhostHover: (g: GhostCell | null, rect: DOMRect | null) => void;
  onContextMenu?: (p: GridPoint, x: number, y: number) => void;
  /** clipboard in navigation mode: TSV of the selection / paste a TSV block at the active cell */
  onCopyText?: (cut: boolean) => string;
  onPasteText?: (text: string) => void;
  /** chart layer etc., positioned in content coordinates */
  children?: (geo: { cols: Axis; rows: Axis; headW: number; headH: number }) => ReactNode;
}

function useViewport(ref: RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState({ w: 960, h: 560 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = el.clientWidth || 960;
      const h = el.clientHeight || 560;
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

export function CanvasGrid(props: CanvasGridProps) {
  const { tab, engine, rowCount, colCount, hiddenRows, decorations, ghosts, selection, editing, readOnly, sinkRef } = props;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const view = useViewport(scrollRef);
  const [scroll, setScroll] = useState({ x: 0, y: 0 });
  const paletteRef = useRef<GridPalette | null>(null);
  const composingRef = useRef(false);
  const dragRef = useRef<{ kind: "select" | "resize"; c?: number; startX?: number; startW?: number } | null>(null);

  const rows = useMemo(
    () => new Axis({ count: rowCount, defaultSize: ROW_H, sizes: tab.rowHeights, hidden: [...hiddenRows, ...(tab.hiddenRows ?? [])] }),
    [rowCount, tab.rowHeights, tab.hiddenRows, hiddenRows],
  );
  const cols = useMemo(
    () => new Axis({ count: colCount, defaultSize: COL_W, sizes: tab.colWidths, hidden: tab.hiddenCols }),
    [colCount, tab.colWidths, tab.hiddenCols],
  );
  const merges = useMemo(() => mergeIndex(tab.merges), [tab.merges]);
  const frozenR = Math.min(tab.frozenRows ?? 0, rowCount);
  const frozenC = Math.min(tab.frozenCols ?? 0, colCount);
  const frozenH = rows.offset(frozenR);
  const frozenW = cols.offset(frozenC);

  /** content coordinate → screen coordinate inside the viewport */
  const screenX = useCallback((c: number) => HEAD_W + (c < frozenC ? cols.offset(c) : cols.offset(c) - scroll.x), [cols, frozenC, scroll.x]);
  const screenY = useCallback((r: number) => HEAD_H + (r < frozenR ? rows.offset(r) : rows.offset(r) - scroll.y), [rows, frozenR, scroll.y]);

  const hitTest = useCallback(
    (x: number, y: number): { r: number; c: number; area: "cell" | "colHead" | "rowHead" | "corner"; resizeCol?: number } => {
      const cx = x - HEAD_W;
      const cy = y - HEAD_H;
      const contentX = cx < frozenW ? cx : cx + scroll.x;
      const contentY = cy < frozenH ? cy : cy + scroll.y;
      const c = cols.indexAt(Math.max(0, contentX));
      const r = rows.indexAt(Math.max(0, contentY));
      if (y < HEAD_H && x < HEAD_W) return { r: 0, c: 0, area: "corner" };
      if (y < HEAD_H) {
        const right = screenX(c) + cols.size(c);
        const left = screenX(c);
        const resizeCol = Math.abs(x - right) <= 4 ? c : Math.abs(x - left) <= 4 && c > 0 ? c - 1 : undefined;
        return { r: 0, c, area: "colHead", resizeCol };
      }
      if (x < HEAD_W) return { r, c: 0, area: "rowHead" };
      return { r, c, area: "cell" };
    },
    [cols, rows, frozenW, frozenH, scroll.x, scroll.y, screenX],
  );

  /* ---------------------------------------------------------------- drawing */
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.("2d") ?? null;
    if (!canvas || !ctx) return;
    // paint duration, reported separately from the frame interval (viewport acceptance reads these measures)
    const paintStart = typeof performance !== "undefined" ? performance.now() : 0;
    const pal = (paletteRef.current ??= readGridPalette(scrollRef.current));
    const dpr = typeof window !== "undefined" ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const W = view.w;
    const H = view.h;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = pal.canvas;
    ctx.fillRect(0, 0, W, H);
    const sel = selectionRect(selection);

    const bodyW = W - HEAD_W;
    const bodyH = H - HEAD_H;
    const scrollCols = cols.visibleRange(frozenW + scroll.x, Math.max(0, bodyW - frozenW));
    const scrollRows = rows.visibleRange(frozenH + scroll.y, Math.max(0, bodyH - frozenH));
    const colRanges: Array<[number, number]> = [[0, frozenC - 1], [Math.max(frozenC, scrollCols.from), scrollCols.to]];
    const rowRanges: Array<[number, number]> = [[0, frozenR - 1], [Math.max(frozenR, scrollRows.from), scrollRows.to]];

    const cellText = (r: number, c: number): { text: string; numeric: boolean } => {
      const cell = tab.rows[r]?.[c];
      if (!cell || cell.raw === "") return { text: "", numeric: false };
      const v = engine.getValue(tab.id, r, c);
      return { text: engine.display(tab.id, r, c, cell.displayFormat ?? cell.format), numeric: typeof v === "number" };
    };

    const drawCell = (r: number, c: number, x: number, y: number, w: number, h: number) => {
      const cell = tab.rows[r]?.[c];
      const deco = decorations.get(`${r}:${c}`);
      const paint = fillPaint(pal, deco?.fill ?? cell?.bgColor);
      if (paint) {
        ctx.globalAlpha = paint[1];
        ctx.fillStyle = paint[0];
        ctx.fillRect(x, y, w, h);
        ctx.globalAlpha = 1;
      }
      if (deco?.shade !== undefined) {
        ctx.globalAlpha = 0.08 + deco.shade * 0.32;
        ctx.fillStyle = pal.ink["ink-tertiary"];
        ctx.fillRect(x, y, w, h);
        ctx.globalAlpha = 1;
      }
      if (deco?.bar !== undefined) {
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = pal.ink["ink-secondary"];
        ctx.fillRect(x + 2, y + 4, Math.max(0, (w - 4) * deco.bar), h - 8);
        ctx.globalAlpha = 1;
      }
      if (ghosts.has(`${r}:${c}`)) {
        ctx.fillStyle = pal.selectionFill;
        ctx.fillRect(x, y, w, h);
      }
      const { text, numeric } = cellText(r, c);
      if (text) {
        const bold = Boolean(cell?.bold || deco?.bold);
        ctx.font = `${cell?.italic ? "italic " : ""}${bold ? 600 : 400} 12.5px ${numeric ? MONO : FONT}`;
        ctx.fillStyle = deco?.ink ? pal.ink[deco.ink] : cell?.textColor ? pal.ink[cell.textColor] : cell?.tone === "muted" ? pal.ink["ink-secondary"] : pal.ink["ink-primary"];
        const align = cell?.align ?? (numeric ? "right" : "left");
        ctx.textAlign = align;
        ctx.textBaseline = "middle";
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 1, y, w - 2, h);
        ctx.clip();
        const tx = align === "right" ? x + w - 7 : align === "center" ? x + w / 2 : x + 7;
        if (cell?.wrap) {
          const lines = wrapText(ctx, text, w - 14).slice(0, Math.max(1, Math.floor(h / 16)));
          lines.forEach((line, i) => ctx.fillText(line, tx, y + h / 2 + (i - (lines.length - 1) / 2) * 16));
        } else ctx.fillText(text, tx, y + h / 2);
        ctx.restore();
      }
    };

    const region = (rr: [number, number], cr: [number, number], clipX: number, clipY: number, clipW: number, clipH: number) => {
      if (rr[1] < rr[0] || cr[1] < cr[0] || clipW <= 0 || clipH <= 0) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(clipX, clipY, clipW, clipH);
      ctx.clip();
      const drawnMerges = new Set<CellRect>();
      for (let r = rr[0]; r <= rr[1]; r++) {
        const h = rows.size(r);
        if (h === 0) continue;
        const y = screenY(r);
        for (let c = cr[0]; c <= cr[1]; c++) {
          const w = cols.size(c);
          if (w === 0) continue;
          const m = merges.at(r, c);
          if (m) {
            drawnMerges.add(m); // painted after the grid lines so no line crosses a merged cell
            continue;
          }
          const x = screenX(c);
          drawCell(r, c, x, y, w, h);
        }
      }
      // hairline grid
      ctx.strokeStyle = pal.hairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let r = rr[0]; r <= rr[1] + 1; r++) {
        if (r <= rr[1] && rows.size(r) === 0) continue;
        const y = Math.round(screenY(Math.min(r, rowCount))) + 0.5;
        ctx.moveTo(clipX, y);
        ctx.lineTo(clipX + clipW, y);
      }
      for (let c = cr[0]; c <= cr[1] + 1; c++) {
        if (c <= cr[1] && cols.size(c) === 0) continue;
        const x = Math.round(screenX(Math.min(c, colCount))) + 0.5;
        ctx.moveTo(x, clipY);
        ctx.lineTo(x, clipY + clipH);
      }
      ctx.stroke();
      // merged cells cover the grid lines inside them: one fill, one content draw, one border
      for (const m of drawnMerges) {
        const mx = Math.round(screenX(m.c1));
        const my = Math.round(screenY(m.r1));
        const mw = cols.offset(m.c2 + 1) - cols.offset(m.c1);
        const mh = rows.offset(m.r2 + 1) - rows.offset(m.r1);
        ctx.fillStyle = pal.canvas;
        ctx.fillRect(mx + 1, my + 1, mw - 1, mh - 1);
        drawCell(m.r1, m.c1, mx, my, mw, mh);
        ctx.strokeStyle = pal.hairline;
        ctx.lineWidth = 1;
        ctx.strokeRect(mx + 0.5, my + 0.5, mw, mh);
      }
      ctx.restore();
    };

    // quadrants: scrolling body first, then frozen strips on top
    region(rowRanges[1]!, colRanges[1]!, HEAD_W + frozenW, HEAD_H + frozenH, bodyW - frozenW, bodyH - frozenH);
    region(rowRanges[0]!, colRanges[1]!, HEAD_W + frozenW, HEAD_H, bodyW - frozenW, frozenH);
    region(rowRanges[1]!, colRanges[0]!, HEAD_W, HEAD_H + frozenH, frozenW, bodyH - frozenH);
    region(rowRanges[0]!, colRanges[0]!, HEAD_W, HEAD_H, frozenW, frozenH);

    // selection
    const sx = screenX(sel.c1);
    const sy = screenY(sel.r1);
    const sw = cols.offset(sel.c2 + 1) - cols.offset(sel.c1);
    const sh = rows.offset(sel.r2 + 1) - rows.offset(sel.r1);
    ctx.save();
    ctx.beginPath();
    ctx.rect(HEAD_W, HEAD_H, bodyW, bodyH);
    ctx.clip();
    if (sel.r1 !== sel.r2 || sel.c1 !== sel.c2) {
      ctx.fillStyle = pal.selectionFill;
      ctx.fillRect(sx, sy, sw, sh);
    }
    ctx.strokeStyle = pal.ink["ink-primary"];
    ctx.lineWidth = 1.5;
    ctx.strokeRect(sx + 0.75, sy + 0.75, sw - 1.5, sh - 1.5);
    const act = merges.at(selection.focus.r, selection.focus.c) ?? { r1: selection.focus.r, c1: selection.focus.c, r2: selection.focus.r, c2: selection.focus.c };
    ctx.lineWidth = 2;
    ctx.strokeRect(screenX(act.c1) + 1, screenY(act.r1) + 1, cols.offset(act.c2 + 1) - cols.offset(act.c1) - 2, rows.offset(act.r2 + 1) - rows.offset(act.r1) - 2);
    ctx.restore();

    // frozen separators
    ctx.strokeStyle = pal.strong;
    ctx.lineWidth = 1;
    if (frozenR > 0) {
      ctx.beginPath();
      ctx.moveTo(0, HEAD_H + frozenH + 0.5);
      ctx.lineTo(W, HEAD_H + frozenH + 0.5);
      ctx.stroke();
    }
    if (frozenC > 0) {
      ctx.beginPath();
      ctx.moveTo(HEAD_W + frozenW + 0.5, 0);
      ctx.lineTo(HEAD_W + frozenW + 0.5, H);
      ctx.stroke();
    }

    // headers
    ctx.fillStyle = pal.panel;
    ctx.fillRect(0, 0, W, HEAD_H);
    ctx.fillRect(0, 0, HEAD_W, H);
    ctx.font = `500 11px ${MONO}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    for (const cr of colRanges) {
      for (let c = cr[0]; c <= cr[1]; c++) {
        const w = cols.size(c);
        if (w === 0) continue;
        const x = screenX(c);
        if (c >= frozenC && x + w < HEAD_W + frozenW) continue;
        if (c >= sel.c1 && c <= sel.c2) {
          ctx.fillStyle = pal.raised;
          ctx.fillRect(x, 0, w, HEAD_H);
        }
        ctx.fillStyle = c >= sel.c1 && c <= sel.c2 ? pal.ink["ink-primary"] : pal.ink["ink-tertiary"];
        ctx.fillText(colToLetters(c), x + w / 2, HEAD_H / 2);
        ctx.strokeStyle = pal.hairline;
        ctx.beginPath();
        ctx.moveTo(Math.round(x + w) + 0.5, 0);
        ctx.lineTo(Math.round(x + w) + 0.5, HEAD_H);
        ctx.stroke();
      }
    }
    for (const rr of rowRanges) {
      for (let r = rr[0]; r <= rr[1]; r++) {
        const h = rows.size(r);
        if (h === 0) continue;
        const y = screenY(r);
        if (r >= frozenR && y + h < HEAD_H + frozenH) continue;
        if (r >= sel.r1 && r <= sel.r2) {
          ctx.fillStyle = pal.raised;
          ctx.fillRect(0, y, HEAD_W, h);
        }
        ctx.fillStyle = r >= sel.r1 && r <= sel.r2 ? pal.ink["ink-primary"] : pal.ink["ink-tertiary"];
        ctx.fillText(String(r + 1), HEAD_W / 2, y + h / 2);
      }
    }
    ctx.fillStyle = pal.panel;
    ctx.fillRect(0, 0, HEAD_W, HEAD_H);
    ctx.strokeStyle = pal.hairline;
    ctx.beginPath();
    ctx.moveTo(0, HEAD_H + 0.5);
    ctx.lineTo(W, HEAD_H + 0.5);
    ctx.moveTo(HEAD_W + 0.5, 0);
    ctx.lineTo(HEAD_W + 0.5, H);
    ctx.stroke();
    if (typeof performance !== "undefined" && typeof performance.measure === "function") {
      try {
        performance.measure("sheet-grid-paint", { start: paintStart, end: performance.now() });
      } catch {
        /* measure options unsupported (old runtimes): nothing to report */
      }
      performance.clearMeasures?.("sheet-grid-paint");
    }
  }, [cols, rows, colCount, rowCount, decorations, engine, frozenC, frozenR, frozenH, frozenW, ghosts, merges, screenX, screenY, scroll.x, scroll.y, selection, tab, view.h, view.w]);

  useEffect(() => {
    paletteRef.current = null; // theme change → re-read tokens
  }, [props.themeKey]);

  useEffect(() => {
    if (typeof requestAnimationFrame !== "function") {
      draw();
      return;
    }
    const id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, [draw, props.themeKey]);

  /* ---------------------------------------------------------------- keep the active cell visible */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const { r, c } = selection.focus;
    if (r >= frozenR) {
      const top = rows.offset(r) - frozenH;
      const bottom = rows.offset(r + 1) - frozenH;
      const visH = view.h - HEAD_H - frozenH;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (bottom > el.scrollTop + visH) el.scrollTop = bottom - visH;
    }
    if (c >= frozenC) {
      const left = cols.offset(c) - frozenW;
      const right = cols.offset(c + 1) - frozenW;
      const visW = view.w - HEAD_W - frozenW;
      if (left < el.scrollLeft) el.scrollLeft = left;
      else if (right > el.scrollLeft + visW) el.scrollLeft = right - visW;
    }
  }, [selection.focus, rows, cols, frozenR, frozenC, frozenH, frozenW, view.h, view.w]);

  /* ---------------------------------------------------------------- pointer */
  const pointFromEvent = (e: { clientX: number; clientY: number }) => {
    const rect = scrollRef.current?.getBoundingClientRect();
    return { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
  };

  const focusSink = () => sinkRef.current?.focus({ preventScroll: true });

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const { x, y } = pointFromEvent(e);
    const hit = hitTest(x, y);
    if (hit.area === "colHead" && hit.resizeCol !== undefined && !readOnly) {
      dragRef.current = { kind: "resize", c: hit.resizeCol, startX: e.clientX, startW: cols.size(hit.resizeCol) };
      (e.target as Element).setPointerCapture?.(e.pointerId);
      e.preventDefault();
      return;
    }
    let next: GridSelection;
    if (hit.area === "corner") next = { anchor: { r: 0, c: 0 }, focus: { r: rowCount - 1, c: colCount - 1 } };
    else if (hit.area === "colHead") next = e.shiftKey ? { anchor: { r: 0, c: selection.anchor.c }, focus: { r: rowCount - 1, c: hit.c } } : { anchor: { r: 0, c: hit.c }, focus: { r: rowCount - 1, c: hit.c } };
    else if (hit.area === "rowHead") next = e.shiftKey ? { anchor: { r: selection.anchor.r, c: 0 }, focus: { r: hit.r, c: colCount - 1 } } : { anchor: { r: hit.r, c: 0 }, focus: { r: hit.r, c: colCount - 1 } };
    else {
      const m = merges.at(hit.r, hit.c);
      const p = m ? { r: m.r1, c: m.c1 } : { r: hit.r, c: hit.c };
      next = e.shiftKey ? { anchor: selection.anchor, focus: p } : { anchor: p, focus: p };
    }
    e.preventDefault();
    if (editing && props.onPickReference?.(next)) {
      dragRef.current = { kind: "select" };
      return;
    }
    if (editing) props.onCommit(0, 0);
    props.onSelect(next);
    dragRef.current = { kind: "select" };
    (e.target as Element).setPointerCapture?.(e.pointerId);
    focusSink();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const { x, y } = pointFromEvent(e);
    if (!d) {
      const hit = hitTest(x, y);
      const el = scrollRef.current;
      if (el) el.style.cursor = hit.area === "colHead" && hit.resizeCol !== undefined && !readOnly ? "col-resize" : "default";
      const g = hit.area === "cell" ? ghosts.get(`${hit.r}:${hit.c}`) ?? null : null;
      if (!g) props.onGhostHover(null, null);
      return;
    }
    if (d.kind === "resize" && d.c !== undefined) {
      props.onColResize(d.c, Math.max(36, Math.min(800, (d.startW ?? COL_W) + e.clientX - (d.startX ?? 0))));
      return;
    }
    if (!(e.buttons & 1)) return;
    const hit = hitTest(x, y);
    if (hit.area !== "cell") return;
    if (editing && props.onPickReference) {
      props.onPickReference({ anchor: selection.anchor, focus: { r: hit.r, c: hit.c } });
      return;
    }
    if (hit.r !== selection.focus.r || hit.c !== selection.focus.c) props.onSelect({ anchor: selection.anchor, focus: { r: hit.r, c: hit.c } });
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  /* ---------------------------------------------------------------- input sink */
  const onSinkKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const native = e.nativeEvent;
    const a = keyToGridAction(
      { key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, isComposing: native.isComposing || composingRef.current, keyCode: native.keyCode },
      editing ? "edit" : "nav",
    );
    if (!a) return;
    e.preventDefault();
    if (a.type === "commit") props.onCommit(a.dr, a.dc);
    else if (a.type === "cancel") props.onCancel();
    else if (a.type === "edit") {
      if (!readOnly) props.onEditExisting();
    } else props.onAction(a);
  };

  const onSinkInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const value = e.currentTarget.value;
    if (readOnly) {
      e.currentTarget.value = "";
      return;
    }
    if (!editing) props.onBeginEdit(value);
    else props.onDraft(value);
  };

  const active = selection.focus;
  const activeMerge = merges.at(active.r, active.c);
  const ar = activeMerge ?? { r1: active.r, c1: active.c, r2: active.r, c2: active.c };
  const sinkLeft = screenX(ar.c1);
  const sinkTop = screenY(ar.r1);
  const sinkW = cols.offset(ar.c2 + 1) - cols.offset(ar.c1);
  const sinkH = rows.offset(ar.r2 + 1) - rows.offset(ar.r1);

  const visibleGhosts = useMemo(() => {
    const out: Array<{ g: GhostCell; x: number; y: number; w: number }> = [];
    for (const g of ghosts.values()) {
      const x = screenX(g.c);
      const y = screenY(g.r);
      const w = cols.size(g.c);
      if (w === 0 || rows.size(g.r) === 0) continue;
      if (x + w < HEAD_W || y < HEAD_H || x > view.w || y > view.h) continue;
      out.push({ g, x, y, w });
      if (out.length > 400) break;
    }
    return out;
  }, [ghosts, screenX, screenY, cols, rows, view.w, view.h]);

  return (
    <div
      ref={scrollRef}
      data-sheet-grid=""
      className="relative min-h-0 flex-1 overflow-auto"
      style={{ background: "var(--bg-canvas)", overscrollBehavior: "contain" }}
      onScroll={(e) => {
        const t = e.currentTarget;
        setScroll((s) => (s.x === t.scrollLeft && s.y === t.scrollTop ? s : { x: t.scrollLeft, y: t.scrollTop }));
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => props.onGhostHover(null, null)}
      onDoubleClick={(e) => {
        const { x, y } = pointFromEvent(e);
        if (hitTest(x, y).area === "cell" && !readOnly) props.onEditExisting();
      }}
      onContextMenu={(e) => {
        if (!props.onContextMenu) return;
        const { x, y } = pointFromEvent(e);
        const hit = hitTest(x, y);
        if (hit.area !== "cell") return;
        e.preventDefault();
        const inside = hit.r >= selectionRect(selection).r1 && hit.r <= selectionRect(selection).r2 && hit.c >= selectionRect(selection).c1 && hit.c <= selectionRect(selection).c2;
        if (!inside) props.onSelect({ anchor: { r: hit.r, c: hit.c }, focus: { r: hit.r, c: hit.c } });
        props.onContextMenu({ r: hit.r, c: hit.c }, e.clientX, e.clientY);
      }}
    >
      <div style={{ position: "relative", width: HEAD_W + cols.total(), height: HEAD_H + rows.total() }}>
        <div style={{ position: "sticky", top: 0, left: 0, width: view.w, height: view.h, zIndex: 1 }}>
          <canvas ref={canvasRef} aria-hidden style={{ width: view.w, height: view.h, display: "block" }} />
          {visibleGhosts.map(({ g, x, y, w }) => (
            <span
              key={g.hunkId}
              data-ghost-cell={formatA1Cell(g.r, g.c)}
              className="absolute"
              style={{
                left: x + w - 9,
                top: y + 1,
                width: 8,
                height: 8,
                background: "var(--ink-primary)",
                clipPath: "polygon(0 0, 100% 0, 100% 100%)",
                pointerEvents: "auto",
                cursor: "help",
              }}
              onPointerEnter={(e) => props.onGhostHover(g, (e.currentTarget as HTMLElement).getBoundingClientRect())}
              onPointerDown={(e) => e.stopPropagation()}
            />
          ))}
          <textarea
            ref={sinkRef}
            data-sheet-input-sink=""
            aria-label={`单元格 ${formatA1Cell(active.r, active.c)}`}
            spellCheck={false}
            autoComplete="off"
            onKeyDown={onSinkKeyDown}
            onInput={onSinkInput}
            onCompositionStart={(e) => {
              composingRef.current = true;
              if (!editing && !readOnly) props.onBeginEdit(e.currentTarget.value);
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              if (!readOnly) props.onDraft(e.currentTarget.value);
            }}
            onCopy={(e) => {
              if (editing || !props.onCopyText) return;
              e.preventDefault();
              e.clipboardData.setData("text/plain", props.onCopyText(false));
            }}
            onCut={(e) => {
              if (editing || !props.onCopyText || readOnly) return;
              e.preventDefault();
              e.clipboardData.setData("text/plain", props.onCopyText(true));
            }}
            onPaste={(e) => {
              if (editing || !props.onPasteText || readOnly) return;
              e.preventDefault();
              props.onPasteText(e.clipboardData.getData("text/plain"));
            }}
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute resize-none border-0 outline-none"
            style={{
              left: sinkLeft,
              top: sinkTop,
              minWidth: Math.max(sinkW, 24),
              width: editing ? undefined : Math.max(sinkW, 24),
              height: sinkH,
              padding: "6px 7px",
              fontSize: 12.5,
              lineHeight: "16px",
              fontFamily: FONT,
              background: editing ? "var(--bg-elevated)" : "transparent",
              color: editing ? "var(--ink-primary)" : "transparent",
              caretColor: editing ? "var(--ink-primary)" : "transparent",
              boxShadow: editing ? "0 0 0 2px var(--ink-primary)" : "none",
              zIndex: editing ? 3 : 0,
              overflow: "hidden",
              whiteSpace: "pre",
              fieldSizing: "content",
            } as React.CSSProperties}
          />
        </div>
        {props.children?.({ cols, rows, headW: HEAD_W, headH: HEAD_H })}
      </div>
    </div>
  );
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const ch of para) {
      const next = line + ch;
      if (line && ctx.measureText(next).width > max) {
        out.push(line);
        line = ch;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}
