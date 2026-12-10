/**
 * Pure helpers shared by the konva renderer, the image editor and the slide track: scene node → konva attrs,
 * transformer output → set_props patch, viewport math, ruler ticks, pen normalisation and the bitmap pixel ops used
 * for lossless raster export (brightness / contrast / saturation, mosaic). No konva / DOM import here.
 */
import { roundNum } from "../serialize/canonical.ts";
import type { AABB } from "../geometry/bounds.ts";
import type { DesignNode, ImageAdjust } from "../model/types.ts";

export interface Viewport {
  /** screen px of world origin */
  x: number;
  y: number;
  zoom: number;
}
export interface Point {
  x: number;
  y: number;
}

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 64;

export function rgba(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return `rgba(0,0,0,${roundNum(alpha)})`;
  return `rgba(${parseInt(m[1]!, 16)},${parseInt(m[2]!, 16)},${parseInt(m[3]!, 16)},${roundNum(alpha)})`;
}

export interface KonvaNodeAttrs {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  draggable: boolean;
  listening: boolean;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  dash?: number[];
  cornerRadius?: [number, number, number, number];
  shadowColor?: string;
  shadowOpacity?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  shadowBlur?: number;
  shadowEnabled?: boolean;
}

/** The node's own (non-geometry-specific) konva attributes. Konva paints one fill: the top-most (last) one. */
export function nodeKonvaAttrs(n: DesignNode): KonvaNodeAttrs {
  const top = n.fills.length ? n.fills[n.fills.length - 1] : undefined;
  const a: KonvaNodeAttrs = {
    id: n.id,
    name: n.type,
    x: n.x,
    y: n.y,
    width: n.w,
    height: n.h,
    rotation: n.rotation,
    opacity: n.opacity,
    visible: n.visible,
    draggable: !n.locked,
    listening: true,
  };
  if (top && n.type !== "group" && n.type !== "image" && n.type !== "mosaic") a.fill = rgba(top.color, top.alpha);
  if (n.stroke) {
    a.stroke = rgba(n.stroke.color, n.stroke.alpha);
    a.strokeWidth = n.stroke.width;
    if (n.stroke.dash?.length) a.dash = [...n.stroke.dash];
  }
  if (n.type === "rect" || n.type === "frame") a.cornerRadius = [...n.radius];
  if (n.shadow) {
    a.shadowEnabled = true;
    a.shadowColor = n.shadow.color;
    a.shadowOpacity = n.shadow.alpha;
    a.shadowOffsetX = n.shadow.x;
    a.shadowOffsetY = n.shadow.y;
    a.shadowBlur = n.shadow.blur;
  }
  return a;
}

export interface TransformAttrs {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

/** Konva transformer result → a `set_props` patch (scale folded into the size; konva scale is reset to 1). */
export function transformPatch(t: TransformAttrs): { x: number; y: number; w: number; h: number; rotation: number } {
  return {
    x: roundNum(t.x),
    y: roundNum(t.y),
    w: Math.max(1, roundNum(t.width * Math.abs(t.scaleX))),
    h: Math.max(1, roundNum(t.height * Math.abs(t.scaleY))),
    rotation: roundNum(t.rotation),
  };
}

export function screenToWorld(vp: Viewport, p: Point): Point {
  return { x: (p.x - vp.x) / vp.zoom, y: (p.y - vp.y) / vp.zoom };
}
export function worldToScreen(vp: Viewport, p: Point): Point {
  return { x: p.x * vp.zoom + vp.x, y: p.y * vp.zoom + vp.y };
}

/** Multiply the zoom by `factor` keeping the world point under `pointer` fixed. */
export function zoomAt(vp: Viewport, pointer: Point, factor: number): Viewport {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, vp.zoom * factor));
  const w = screenToWorld(vp, pointer);
  return { zoom, x: pointer.x - w.x * zoom, y: pointer.y - w.y * zoom };
}

/** Viewport that fits `bounds` into a `size` screen with `padding` px around, centred. */
export function fitViewport(bounds: AABB, size: { w: number; h: number }, padding = 40): Viewport {
  const bw = Math.max(1, bounds.w);
  const bh = Math.max(1, bounds.h);
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((size.w - padding * 2) / bw, (size.h - padding * 2) / bh)));
  return { zoom, x: size.w / 2 - (bounds.x + bw / 2) * zoom, y: size.h / 2 - (bounds.y + bh / 2) * zoom };
}

export interface RulerTick {
  px: number;
  value: number;
  major: boolean;
}

/** Ticks for a ruler of `length` screen px whose world origin sits at `offset` px. Majors use 1·2·5 steps ≥ 50px. */
export function rulerTicks(offset: number, zoom: number, length: number): RulerTick[] {
  if (!(zoom > 0) || !(length > 0)) return [];
  const minWorld = 50 / zoom;
  const pow = Math.pow(10, Math.floor(Math.log10(minWorld)));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= minWorld - 1e-9) ?? 10 * pow;
  const minor = step / 5;
  const start = Math.ceil((0 - offset) / zoom / minor) * minor;
  const end = (length - offset) / zoom;
  const out: RulerTick[] = [];
  for (let v = start, i = 0; v <= end && i < 2000; v += minor, i++) {
    const value = roundNum(v);
    out.push({ px: roundNum(v * zoom + offset), value, major: Math.abs(value / step - Math.round(value / step)) < 1e-6 });
  }
  return out;
}

/** Absolute pen points → a path node geometry in its own bbox (`d` in local coordinates). */
export function normalizePolyline(points: number[], closed: boolean): { x: number; y: number; w: number; h: number; d: string; vw: number; vh: number } | null {
  if (points.length < 4 || points.length % 2 !== 0) return null;
  const xs = points.filter((_, i) => i % 2 === 0);
  const ys = points.filter((_, i) => i % 2 === 1);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const w = Math.max(1, roundNum(Math.max(...xs) - x));
  const h = Math.max(1, roundNum(Math.max(...ys) - y));
  const segs: string[] = [];
  for (let i = 0; i < points.length; i += 2) segs.push(`${i === 0 ? "M" : "L"}${roundNum(points[i]! - x)} ${roundNum(points[i + 1]! - y)}`);
  return { x: roundNum(x), y: roundNum(y), w, h, d: segs.join(" ") + (closed ? " Z" : ""), vw: w, vh: h };
}

/** In-place brightness (−1…1) · contrast (−100…100) · saturation (−1…1) on RGBA pixels; identity at 0. */
export function adjustPixels(data: Uint8ClampedArray, adj: ImageAdjust): Uint8ClampedArray {
  const b = (adj.brightness || 0) * 255;
  const c = 1 + (adj.contrast || 0) / 100;
  const s = 1 + (adj.saturation || 0);
  if (!b && c === 1 && s === 1) return data;
  for (let i = 0; i + 3 < data.length; i += 4) {
    let r = data[i]!;
    let g = data[i + 1]!;
    let bl = data[i + 2]!;
    if (s !== 1) {
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
      r = l + (r - l) * s;
      g = l + (g - l) * s;
      bl = l + (bl - l) * s;
    }
    if (c !== 1) {
      r = (r - 128) * c + 128;
      g = (g - 128) * c + 128;
      bl = (bl - 128) * c + 128;
    }
    data[i] = r + b;
    data[i + 1] = g + b;
    data[i + 2] = bl + b;
  }
  return data;
}

/** In-place mosaic: each `cell` square inside `rect` (clamped to the image) becomes its average colour. */
export function pixelateRegion(data: Uint8ClampedArray, width: number, height: number, rect: AABB, cell: number): Uint8ClampedArray {
  const size = Math.max(1, Math.floor(cell));
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.h));
  for (let cy = y0; cy < y1; cy += size) {
    for (let cx = x0; cx < x1; cx += size) {
      const ex = Math.min(x1, cx + size);
      const ey = Math.min(y1, cy + size);
      const sum = [0, 0, 0, 0];
      let count = 0;
      for (let y = cy; y < ey; y++) {
        for (let x = cx; x < ex; x++) {
          const i = (y * width + x) * 4;
          for (let k = 0; k < 4; k++) sum[k]! += data[i + k]!;
          count++;
        }
      }
      if (!count) continue;
      const avg = sum.map((v) => Math.round(v / count));
      for (let y = cy; y < ey; y++) for (let x = cx; x < ex; x++) data.set(avg, (y * width + x) * 4);
    }
  }
  return data;
}
