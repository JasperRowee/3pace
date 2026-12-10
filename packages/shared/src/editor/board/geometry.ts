/**
 * Geometry helpers shared by the legacy migration, the AI ops and the auto layout: bound labels stay centred in
 * their container, bound arrows run border-to-border between their two containers.
 */
import { BOARD_FONT_FAMILY, BOARD_LINE_HEIGHT, makeElement, measureText, type BoardElement } from "./scene.ts";

export const LABEL_FONT_SIZE = 16;

/** Centre a bound label inside its container (or on the middle of its arrow). */
export function placeBoundText(text: BoardElement, host: BoardElement): void {
  const size = measureText(text.text ?? "", text.fontSize ?? LABEL_FONT_SIZE, text.lineHeight ?? BOARD_LINE_HEIGHT);
  if (host.type === "arrow" || host.type === "line") {
    const pts = host.points ?? [[0, 0]];
    const last = pts[pts.length - 1] ?? [0, 0];
    const mx = host.x + last[0] / 2;
    const my = host.y + last[1] / 2;
    const width = size.width;
    text.width = width;
    text.height = size.height;
    text.x = mx - width / 2;
    text.y = my - size.height / 2;
    return;
  }
  const width = Math.min(size.width, Math.max(1, host.width - 16));
  text.width = width;
  text.height = size.height;
  text.x = host.x + (host.width - width) / 2;
  text.y = host.y + (host.height - size.height) / 2;
}

export function makeBoundText(id: string, host: BoardElement, value: string): BoardElement {
  const text = makeElement("text", id, {
    text: value,
    originalText: value,
    fontSize: LABEL_FONT_SIZE,
    fontFamily: BOARD_FONT_FAMILY,
    textAlign: "center",
    verticalAlign: "middle",
    containerId: host.id,
    lineHeight: BOARD_LINE_HEIGHT,
    autoResize: true,
  });
  placeBoundText(text, host);
  return text;
}

function borderPoint(box: BoardElement, toward: { x: number; y: number }): { x: number; y: number } {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const hw = Math.max(box.width / 2, 1);
  const hh = Math.max(box.height / 2, 1);
  const t = Math.min(hw / Math.abs(dx || 1e-9), hh / Math.abs(dy || 1e-9));
  return { x: cx + dx * t, y: cy + dy * t };
}

/** Straight border-to-border route between the two bound containers. */
export function routeArrow(arrow: BoardElement, src: BoardElement, dst: BoardElement): void {
  const sc = { x: src.x + src.width / 2, y: src.y + src.height / 2 };
  const dc = { x: dst.x + dst.width / 2, y: dst.y + dst.height / 2 };
  const gap = 4;
  const a = borderPoint(src, dc);
  const b = borderPoint(dst, sc);
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const start = { x: a.x + ux * gap, y: a.y + uy * gap };
  const end = { x: b.x - ux * gap, y: b.y - uy * gap };
  arrow.x = start.x;
  arrow.y = start.y;
  arrow.points = [
    [0, 0],
    [end.x - start.x, end.y - start.y],
  ];
  arrow.width = Math.abs(end.x - start.x);
  arrow.height = Math.abs(end.y - start.y);
}

export function makeArrow(id: string, src: BoardElement, dst: BoardElement, opts: { line?: boolean; dashed?: boolean } = {}): BoardElement {
  const arrow = makeElement(opts.line ? "line" : "arrow", id, {
    points: [
      [0, 0],
      [1, 0],
    ],
    startBinding: { elementId: src.id, focus: 0, gap: 4 },
    endBinding: { elementId: dst.id, focus: 0, gap: 4 },
    startArrowhead: null,
    endArrowhead: opts.line ? null : "arrow",
    elbowed: false,
    strokeStyle: opts.dashed ? "dashed" : "solid",
    roundness: { type: 2 },
  });
  routeArrow(arrow, src, dst);
  return arrow;
}

export function addBound(host: BoardElement, ref: { id: string; type: "arrow" | "text" }): void {
  const list = host.boundElements ?? [];
  if (!list.some((b) => b.id === ref.id)) host.boundElements = [...list, ref];
}

export function removeBound(host: BoardElement, id: string): void {
  if (!host.boundElements) return;
  const next = host.boundElements.filter((b) => b.id !== id);
  host.boundElements = next.length ? next : null;
}

/** Re-route every live bound arrow touching `id` and re-centre the arrows' labels. */
export function rerouteArrowsOf(els: BoardElement[], id: string): void {
  const byId = new Map(els.map((e) => [e.id, e]));
  for (const a of els) {
    if (a.isDeleted || (a.type !== "arrow" && a.type !== "line")) continue;
    if (a.startBinding?.elementId !== id && a.endBinding?.elementId !== id) continue;
    const s = byId.get(a.startBinding?.elementId ?? "");
    const d = byId.get(a.endBinding?.elementId ?? "");
    if (!s || !d) continue;
    routeArrow(a, s, d);
    const label = els.find((t) => t.type === "text" && t.containerId === a.id && !t.isDeleted);
    if (label) placeBoundText(label, a);
  }
}

export function contentBounds(els: readonly BoardElement[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let b: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  for (const e of els) {
    if (e.isDeleted) continue;
    const x2 = e.x + Math.max(e.width, 0);
    const y2 = e.y + Math.max(e.height, 0);
    b = b
      ? { minX: Math.min(b.minX, e.x), minY: Math.min(b.minY, e.y), maxX: Math.max(b.maxX, x2), maxY: Math.max(b.maxY, y2) }
      : { minX: e.x, minY: e.y, maxX: x2, maxY: y2 };
  }
  return b;
}
