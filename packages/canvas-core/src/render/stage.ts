/**
 * Imperative konva renderer + interaction kernel for a design / image scene (reused by Track 6 slides).
 *
 * The stage NEVER mutates the scene: every gesture is turned into `DesignOp`s and handed to `onOps`; the host
 * applies them (command stack · autosave · AI writes share one path) and calls `setScene` with the result.
 *
 * Layers: `content` (scene, viewport transform) · `overlay` (transformer, smart guides, drafts, review highlight;
 * viewport transform) · `ui` (rulers, screen space). Selection colour comes from the host theme (monochrome ink).
 */
import Konva from "konva";
import { siblingBounds, nodeBounds, unionBounds, type AABB } from "../geometry/bounds.ts";
import { snapMove } from "../geometry/snap.ts";
import { newId } from "../model/ids.ts";
import { absoluteOrigin, ancestorsOf, childrenOf, sortedPages } from "../model/tree.ts";
import type { DesignAsset, DesignNode, DesignScene, ImageNode, MosaicNode } from "../model/types.ts";
import { isContainer } from "../model/types.ts";
import type { DesignOp } from "../ops/schema.ts";
import { roundNum } from "../serialize/canonical.ts";
import { roundedRectPath } from "../serialize/svg.ts";
import {
  adjustPixels,
  fitViewport,
  nodeKonvaAttrs,
  normalizePolyline,
  rgba,
  rulerTicks,
  screenToWorld,
  transformPatch,
  zoomAt,
  type Viewport,
} from "./mapping.ts";

export type DesignTool =
  | "select"
  | "hand"
  | "frame"
  | "rect"
  | "ellipse"
  | "line"
  | "arrow"
  | "text"
  | "pen"
  | "brush"
  | "mask-brush"
  | "mosaic"
  | "crop";

export interface StageTheme {
  canvas: string;
  panel: string;
  ink: string;
  muted: string;
  hairline: string;
  /** selection / guide colour — monochrome ink, never a brand blue */
  accent: string;
}

export interface OpsMeta {
  label: string;
  mergeKey?: string;
  /** ids to select after the host applied the ops */
  select?: string[];
}

export interface DesignStageOptions {
  container: HTMLDivElement;
  theme: StageTheme;
  assetUrl: (asset: DesignAsset) => string | null;
  onOps: (ops: DesignOp[], meta: OpsMeta) => void;
  onSelectionChange?: (ids: string[]) => void;
  onViewportChange?: (vp: Viewport) => void;
  /** double click on a text node (host overlays an IME-safe textarea at `rect`, screen px relative to the container) */
  onTextEdit?: (id: string, rect: AABB) => void;
  /** crop tool: rectangle in the image's source pixels */
  onCrop?: (imageId: string, crop: AABB) => void;
  /** a creation tool finished (host usually returns to `select`) */
  onToolDone?: () => void;
  readOnly?: boolean;
  rulers?: boolean;
  strokeColor?: string;
  fillColor?: string;
}

export interface RasterExportOptions {
  mime: "image/png" | "image/webp";
  pixelRatio?: number;
}

export interface DesignStage {
  setScene(scene: DesignScene, pageId?: string): void;
  getScene(): DesignScene | null;
  pageId(): string | null;
  setSelection(ids: string[]): void;
  getSelection(): string[];
  setTool(tool: DesignTool): void;
  getTool(): DesignTool;
  setBrushWidth(width: number): void;
  setMosaicCell(cell: number): void;
  setViewport(vp: Viewport): void;
  getViewport(): Viewport;
  zoomBy(factor: number, pointer?: { x: number; y: number }): void;
  fit(target?: string | "page"): void;
  resize(width: number, height: number): void;
  setHighlight(ids: string[]): void;
  setTheme(theme: StageTheme): void;
  setReadOnly(readOnly: boolean): void;
  finishPen(): void;
  cancelDraft(): void;
  screenRectOf(id: string): AABB | null;
  exportRaster(frameId: string, opts: RasterExportOptions): Promise<Blob>;
  destroy(): void;
}

const RULER = 20;
const SNAP_PX = 5;
const CREATE_TOOLS = new Set<DesignTool>(["frame", "rect", "ellipse", "line", "arrow", "mosaic", "crop"]);

function cssFont(family: string): string {
  const q = /\s/.test(family) ? `"${family}"` : family;
  return `${q}, "PingFang SC", sans-serif`;
}

export function mountDesignStage(opts: DesignStageOptions): DesignStage {
  const { container } = opts;
  let theme = opts.theme;
  let readOnly = !!opts.readOnly;
  const stage = new Konva.Stage({ container, width: container.clientWidth || 800, height: container.clientHeight || 600 });
  const content = new Konva.Layer();
  const overlay = new Konva.Layer();
  const ui = new Konva.Layer({ listening: false });
  stage.add(content, overlay, ui);

  const transformer = new Konva.Transformer({
    rotateEnabled: true,
    flipEnabled: false,
    ignoreStroke: true,
    keepRatio: false,
    anchorSize: 8,
    anchorCornerRadius: 1,
    borderStrokeWidth: 1,
    rotationSnaps: [0, 45, 90, 135, 180, 225, 270, 315],
    rotationSnapTolerance: 4,
  });
  const guides = new Konva.Group({ listening: false });
  const highlight = new Konva.Group({ listening: false });
  const draftGroup = new Konva.Group({ listening: false });
  overlay.add(highlight, guides, draftGroup, transformer);

  let scene: DesignScene | null = null;
  let page: string | null = null;
  let selection: string[] = [];
  let highlighted: string[] = [];
  let tool: DesignTool = "select";
  let brushWidth = 8;
  let mosaicCell = 12;
  let scope: string | null = null;
  let vp: Viewport = { x: RULER + 40, y: RULER + 40, zoom: 1 };
  const shapes = new Map<string, Konva.Node>();
  const images = new Map<string, HTMLImageElement>();
  let destroyed = false;

  const applyTheme = () => {
    transformer.borderStroke(theme.accent);
    transformer.anchorStroke(theme.accent);
    transformer.anchorFill(theme.canvas);
  };
  applyTheme();

  // ---------- image loading ----------
  function imageFor(asset: DesignAsset | undefined): HTMLImageElement | null {
    if (!asset) return null;
    const url = opts.assetUrl(asset);
    if (!url) return null;
    const hit = images.get(url);
    if (hit) return hit.complete && hit.naturalWidth > 0 ? hit : null;
    const el = new Image();
    el.decoding = "async";
    el.onload = () => {
      if (!destroyed) render();
    };
    el.src = url;
    images.set(url, el);
    return null;
  }

  // ---------- scene → konva ----------
  /** Frame box clip (rounded by the frame's own radii). */
  function frameClip(n: DesignNode): ((ctx: Konva.Context) => void) | undefined {
    if (n.type !== "frame" || !n.clip) return undefined;
    return (ctx) => roundRect(ctx, 0, 0, n.w, n.h, n.radius);
  }

  /** Mask clip: the container's mask shape (rect / ellipse / path) in the container's local coordinates. */
  function maskClip(n: DesignNode): ((ctx: Konva.Context) => unknown) | undefined {
    if (!isContainer(n) || !n.maskId || !scene) return undefined;
    const mask = scene.nodes.get(n.maskId);
    if (!mask) return undefined;
    const m = new DOMMatrix().translate(mask.x, mask.y).rotate(mask.rotation);
    const p = new Path2D();
    if (mask.type === "ellipse") {
      const e = new Path2D();
      e.ellipse(mask.w / 2, mask.h / 2, Math.max(0, mask.w / 2), Math.max(0, mask.h / 2), 0, 0, Math.PI * 2);
      p.addPath(e, m);
    } else if (mask.type === "rect") {
      p.addPath(new Path2D(roundedRectPath(mask.w, mask.h, mask.radius)), m);
    } else if (mask.type === "path") {
      p.addPath(new Path2D(mask.d), m.scale(mask.vw ? mask.w / mask.vw : 1, mask.vh ? mask.h / mask.vh : 1));
    } else return undefined;
    return () => [p];
  }

  function buildLeaf(n: DesignNode): Konva.Shape | Konva.Group | null {
    const base = nodeKonvaAttrs(n);
    switch (n.type) {
      case "rect":
        return new Konva.Rect(base);
      case "ellipse":
        return new Konva.Shape({
          ...base,
          sceneFunc: (ctx, shape) => {
            ctx.beginPath();
            ctx.ellipse(n.w / 2, n.h / 2, Math.max(0, n.w / 2), Math.max(0, n.h / 2), 0, 0, Math.PI * 2);
            ctx.closePath();
            ctx.fillStrokeShape(shape);
          },
          hitFunc: (ctx, shape) => {
            ctx.beginPath();
            ctx.rect(0, 0, n.w, n.h);
            ctx.closePath();
            ctx.fillStrokeShape(shape);
          },
        });
      case "line":
        return new Konva.Line({ ...base, points: [...n.points], fill: undefined, lineCap: "round", lineJoin: "round", hitStrokeWidth: 12 });
      case "arrow":
        return new Konva.Arrow({
          ...base,
          points: [...n.points],
          pointerAtBeginning: n.heads[0],
          pointerAtEnding: n.heads[1],
          pointerLength: Math.max(6, (n.stroke?.width ?? 2) * 4),
          pointerWidth: Math.max(6, (n.stroke?.width ?? 2) * 3.5),
          fill: base.stroke ?? rgba("#0d0d0d", 1),
          hitStrokeWidth: 12,
        });
      case "path":
        return new Konva.Path({ ...base, data: n.d, scaleX: n.vw ? n.w / n.vw : 1, scaleY: n.vh ? n.h / n.vh : 1, strokeScaleEnabled: false });
      case "brush": {
        const color = n.stroke?.color ?? n.fills[0]?.color ?? "#0d0d0d";
        const isMask = n.role === "selection-mask";
        return new Konva.Path({
          ...base,
          fill: undefined,
          name: isMask ? "brush selection-mask" : "brush",
          data: n.d,
          stroke: isMask ? rgba(hexOf(theme.accent), 0.35) : rgba(color, n.stroke?.alpha ?? 1),
          strokeWidth: n.width,
          lineCap: "round",
          lineJoin: "round",
          scaleX: n.vw ? n.w / n.vw : 1,
          scaleY: n.vh ? n.h / n.vh : 1,
          strokeScaleEnabled: false,
          hitStrokeWidth: Math.max(12, n.width),
        });
      }
      case "text":
        return new Konva.Text({
          ...base,
          height: undefined,
          text: n.text,
          fontFamily: cssFont(n.fontFamily),
          fontSize: n.fontSize,
          fontStyle: `${n.italic ? "italic " : ""}${n.fontWeight}`,
          lineHeight: n.lineHeight,
          letterSpacing: n.letterSpacing,
          align: n.align,
          wrap: "word",
        });
      case "image":
        return buildImage(n, base);
      case "mosaic":
        return buildMosaic(n, base);
      default:
        return null;
    }
  }

  function buildImage(n: ImageNode, base: ReturnType<typeof nodeKonvaAttrs>): Konva.Shape {
    const asset = scene?.assets.get(n.assetId);
    const el = imageFor(asset);
    if (!el || !asset) return new Konva.Rect({ ...base, fill: rgba(hexOf(theme.muted), 0.25) });
    const img = new Konva.Image({ ...base, image: el, crop: n.crop ? { x: n.crop.x, y: n.crop.y, width: n.crop.w, height: n.crop.h } : undefined });
    const adj = n.adjust;
    if (adj && (adj.brightness || adj.contrast || adj.saturation || adj.blur)) {
      img.cache({ pixelRatio: Math.min(2, Math.max(1, asset.w / Math.max(1, n.w))) });
      const filters: Array<(d: ImageData) => void> = [(d) => void adjustPixels(d.data, adj)];
      if (adj.blur) filters.push(Konva.Filters.Blur);
      img.filters(filters);
      if (adj.blur) img.blurRadius(adj.blur);
    }
    return img;
  }

  function buildMosaic(n: MosaicNode, base: ReturnType<typeof nodeKonvaAttrs>): Konva.Shape {
    const target = scene?.nodes.get(n.targetId);
    const cover = () => new Konva.Rect({ ...base, fill: rgba("#808080", 1) });
    if (!target || target.type !== "image") return cover();
    const asset = scene?.assets.get(target.assetId);
    const el = imageFor(asset);
    if (!el || !asset) return cover();
    const crop = target.crop ?? { x: 0, y: 0, w: asset.w, h: asset.h };
    const x0 = Math.max(n.x, target.x);
    const y0 = Math.max(n.y, target.y);
    const x1 = Math.min(n.x + n.w, target.x + target.w);
    const y1 = Math.min(n.y + n.h, target.y + target.h);
    if (x1 <= x0 || y1 <= y0) return cover();
    const sx = crop.w / Math.max(1, target.w);
    const sy = crop.h / Math.max(1, target.h);
    const img = new Konva.Image({
      ...base,
      x: x0,
      y: y0,
      width: x1 - x0,
      height: y1 - y0,
      image: el,
      crop: { x: crop.x + (x0 - target.x) * sx, y: crop.y + (y0 - target.y) * sy, width: (x1 - x0) * sx, height: (y1 - y0) * sy },
    });
    img.cache({ pixelRatio: 1 });
    img.filters([Konva.Filters.Pixelate]);
    img.pixelSize(Math.max(2, Math.round(n.cell)));
    return img;
  }

  function buildNode(n: DesignNode): Konva.Node | null {
    if (!scene) return null;
    const parent = scene.nodes.get(n.parentId);
    if (parent && isContainer(parent) && parent.maskId === n.id) return null; // a mask shape is not painted
    if (isContainer(n)) {
      const g = new Konva.Group({ id: n.id, name: n.type, x: n.x, y: n.y, rotation: n.rotation, opacity: n.opacity, visible: n.visible, draggable: false });
      if (n.type === "frame") {
        const bg = new Konva.Rect({ ...nodeKonvaAttrs(n), id: undefined, name: "frame-bg", x: 0, y: 0, rotation: 0, opacity: 1, draggable: false });
        if (!n.fills.length) bg.fill(rgba("#ffffff", 0.001));
        g.add(bg);
      }
      const inner = new Konva.Group({ name: "inner" });
      const masked = new Konva.Group({ name: "masked" });
      const fc = frameClip(n);
      const mc = maskClip(n);
      if (fc) inner.clipFunc(fc as never);
      if (mc) masked.clipFunc(mc as never);
      for (const c of childrenOf(scene, n.id)) {
        const k = buildNode(c);
        if (k) masked.add(k as Konva.Group);
      }
      inner.add(masked);
      g.add(inner);
      shapes.set(n.id, g);
      return g;
    }
    const k = buildLeaf(n);
    if (!k) return null;
    k.draggable(false);
    shapes.set(n.id, k);
    return k;
  }

  function render() {
    if (destroyed) return;
    content.destroyChildren();
    shapes.clear();
    if (scene && page) for (const n of childrenOf(scene, page)) {
      const k = buildNode(n);
      if (k) content.add(k as Konva.Group);
    }
    applyViewport();
    syncTransformer();
    drawHighlight();
    content.batchDraw();
  }

  // ---------- viewport / rulers ----------
  function applyViewport() {
    for (const l of [content, overlay]) {
      l.position({ x: vp.x, y: vp.y });
      l.scale({ x: vp.zoom, y: vp.zoom });
    }
    drawRulers();
    overlay.batchDraw();
    content.batchDraw();
  }

  function drawRulers() {
    ui.destroyChildren();
    if (opts.rulers === false) return ui.batchDraw();
    const w = stage.width();
    const h = stage.height();
    ui.add(new Konva.Rect({ x: 0, y: 0, width: w, height: RULER, fill: theme.panel }));
    ui.add(new Konva.Rect({ x: 0, y: 0, width: RULER, height: h, fill: theme.panel }));
    ui.add(new Konva.Line({ points: [0, RULER - 0.25, w, RULER - 0.25], stroke: theme.hairline, strokeWidth: 0.5 }));
    ui.add(new Konva.Line({ points: [RULER - 0.25, 0, RULER - 0.25, h], stroke: theme.hairline, strokeWidth: 0.5 }));
    for (const t of rulerTicks(vp.x, vp.zoom, w)) {
      if (t.px < RULER) continue;
      ui.add(new Konva.Line({ points: [t.px, t.major ? 6 : 14, t.px, RULER], stroke: theme.muted, strokeWidth: 0.5 }));
      if (t.major) ui.add(new Konva.Text({ x: t.px + 2, y: 2, text: String(t.value), fontSize: 9, fontFamily: "Geist Mono, SF Mono, monospace", fill: theme.muted }));
    }
    for (const t of rulerTicks(vp.y, vp.zoom, h)) {
      if (t.px < RULER) continue;
      ui.add(new Konva.Line({ points: [t.major ? 6 : 14, t.px, RULER, t.px], stroke: theme.muted, strokeWidth: 0.5 }));
      if (t.major) ui.add(new Konva.Text({ x: 2, y: t.px + 2, text: String(t.value), fontSize: 9, fontFamily: "Geist Mono, SF Mono, monospace", fill: theme.muted, rotation: 90, offsetY: 9 }));
    }
    ui.add(new Konva.Rect({ x: 0, y: 0, width: RULER, height: RULER, fill: theme.panel }));
    ui.batchDraw();
  }

  function setVp(next: Viewport) {
    vp = next;
    applyViewport();
    opts.onViewportChange?.(vp);
  }

  // ---------- selection ----------
  function syncTransformer() {
    if (!scene) return transformer.nodes([]);
    const ks = selection.map((id) => shapes.get(id)).filter((k): k is Konva.Node => !!k);
    const nodes = selection.map((id) => scene!.nodes.get(id)).filter((n): n is DesignNode => !!n);
    const editable = !readOnly && nodes.every((n) => !n.locked);
    for (const k of shapes.values()) k.draggable(false);
    if (editable && tool === "select") ks.forEach((k) => k.draggable(true));
    transformer.nodes(ks);
    transformer.resizeEnabled(editable && nodes.every((n) => n.type !== "group"));
    transformer.rotateEnabled(editable);
    transformer.visible(ks.length > 0);
    overlay.batchDraw();
  }

  function select(ids: string[], emit = true) {
    selection = scene ? ids.filter((id) => scene!.nodes.has(id)) : [];
    syncTransformer();
    if (emit) opts.onSelectionChange?.([...selection]);
  }

  function drawHighlight() {
    highlight.destroyChildren();
    if (!scene) return;
    for (const id of highlighted) {
      const k = shapes.get(id);
      if (!k) continue;
      const r = k.getClientRect({ relativeTo: content as unknown as Konva.Container });
      highlight.add(new Konva.Rect({ x: r.x - 2, y: r.y - 2, width: r.width + 4, height: r.height + 4, stroke: theme.accent, strokeWidth: 1.5 / vp.zoom, dash: [4 / vp.zoom, 3 / vp.zoom] }));
    }
    overlay.batchDraw();
  }

  /** The node a click on `target` should select (Figma-like: direct children of the current scope / artboard). */
  function pickTarget(target: Konva.Node, deep: boolean): string | null {
    if (!scene) return null;
    let k: Konva.Node | null = target;
    while (k && k !== content && !(k.id() && scene.nodes.has(k.id()))) k = k.getParent();
    if (!k || k === content) return null;
    const deepest = k.id();
    if (deep) return deepest;
    const chain = [deepest, ...ancestorsOf(scene, deepest).map((a) => a.id)];
    if (scope) {
      const inScope = chain.find((id) => scene!.nodes.get(id)?.parentId === scope);
      if (inScope) return inScope;
    }
    const top = chain[chain.length - 1]!;
    const topNode = scene.nodes.get(top);
    if (topNode?.type === "frame" && chain.length >= 2) return chain[chain.length - 2]!;
    return top;
  }

  // ---------- drafts / tools ----------
  let draft: { kind: DesignTool; start: { x: number; y: number }; points: number[]; shape: Konva.Shape; targetImage?: string } | null = null;
  let pen: { points: number[]; shape: Konva.Line } | null = null;
  let panning: { x: number; y: number; vp: Viewport } | null = null;

  const pointerWorld = () => {
    const p = stage.getPointerPosition() ?? { x: 0, y: 0 };
    return screenToWorld(vp, p);
  };

  /** Container a new node at `p` (world) should go into: the top-most frame under the point, else the page. */
  function containerAt(p: { x: number; y: number }): string {
    if (!scene || !page) return page ?? "";
    let parent = page;
    let origin = { x: 0, y: 0 };
    for (;;) {
      const hit = childrenOf(scene, parent)
        .filter((n) => n.type === "frame" && n.visible)
        .reverse()
        .find((f) => p.x >= origin.x + f.x && p.x <= origin.x + f.x + f.w && p.y >= origin.y + f.y && p.y <= origin.y + f.y + f.h);
      if (!hit) return parent;
      origin = { x: origin.x + hit.x, y: origin.y + hit.y };
      parent = hit.id;
    }
  }
  const originOf = (parentId: string) => (scene && scene.nodes.has(parentId) ? absoluteOrigin(scene, parentId) : { x: 0, y: 0 });

  function imageAt(p: { x: number; y: number }): ImageNode | null {
    if (!scene) return null;
    const hits = [...scene.nodes.values()].filter((n): n is ImageNode => {
      if (n.type !== "image" || !n.visible) return false;
      const o = originOf(n.parentId);
      return p.x >= o.x + n.x && p.x <= o.x + n.x + n.w && p.y >= o.y + n.y && p.y <= o.y + n.y + n.h;
    });
    return hits[hits.length - 1] ?? null;
  }

  const ink = () => hexOf(opts.strokeColor ?? theme.ink);

  function startDraft(kind: DesignTool) {
    const p = pointerWorld();
    const strokeW = 1 / vp.zoom;
    let shape: Konva.Shape;
    if (kind === "brush" || kind === "mask-brush") {
      shape = new Konva.Line({ points: [p.x, p.y], stroke: kind === "mask-brush" ? rgba(hexOf(theme.accent), 0.35) : ink(), strokeWidth: brushWidth, lineCap: "round", lineJoin: "round", tension: 0.3 });
    } else if (kind === "line" || kind === "arrow") {
      shape = new Konva.Line({ points: [p.x, p.y, p.x, p.y], stroke: theme.accent, strokeWidth: strokeW * 1.5 });
    } else {
      shape = new Konva.Rect({ x: p.x, y: p.y, width: 0, height: 0, stroke: theme.accent, strokeWidth: strokeW, dash: kind === "crop" || kind === "mosaic" ? [4 * strokeW, 3 * strokeW] : undefined });
    }
    draftGroup.add(shape);
    draft = { kind, start: p, points: [p.x, p.y], shape, targetImage: kind === "mosaic" || kind === "crop" ? imageAt(p)?.id : undefined };
  }

  function moveDraft(shift: boolean) {
    if (!draft) return;
    const p = pointerWorld();
    if (draft.kind === "brush" || draft.kind === "mask-brush") {
      draft.points.push(p.x, p.y);
      (draft.shape as Konva.Line).points(draft.points);
    } else if (draft.kind === "line" || draft.kind === "arrow") {
      let { x, y } = p;
      if (shift) {
        const ang = Math.round(Math.atan2(y - draft.start.y, x - draft.start.x) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(x - draft.start.x, y - draft.start.y);
        x = draft.start.x + Math.cos(ang) * len;
        y = draft.start.y + Math.sin(ang) * len;
      }
      draft.points = [draft.start.x, draft.start.y, x, y];
      (draft.shape as Konva.Line).points(draft.points);
    } else {
      let w = p.x - draft.start.x;
      let h = p.y - draft.start.y;
      if (shift) {
        const s = Math.max(Math.abs(w), Math.abs(h));
        w = Math.sign(w || 1) * s;
        h = Math.sign(h || 1) * s;
      }
      draft.shape.setAttrs({ x: Math.min(draft.start.x, draft.start.x + w), y: Math.min(draft.start.y, draft.start.y + h), width: Math.abs(w), height: Math.abs(h) });
    }
    overlay.batchDraw();
  }

  function commitDraft() {
    if (!draft || !scene) return cancelDraft();
    const d = draft;
    cancelDraft();
    const r = { x: d.shape.x(), y: d.shape.y(), w: d.shape.width(), h: d.shape.height() };
    const id = newId("nd");
    const fill = hexOf(opts.fillColor ?? "#d9d9d9");
    const stroke = { color: ink(), width: 2, alpha: 1 };
    let node: Record<string, unknown> | null = null;
    let label = "创建";
    if (d.kind === "brush" || d.kind === "mask-brush") {
      const g = normalizePolyline(d.points.length >= 4 ? d.points : [...d.points, d.points[0]! + 0.5, d.points[1]! + 0.5], false);
      if (!g) return;
      const parent = containerAt({ x: d.points[0]!, y: d.points[1]! });
      const o = originOf(parent);
      const pad = brushWidth / 2;
      node = {
        id, type: "brush", parentId: parent, name: d.kind === "mask-brush" ? "选区蒙版" : "标注",
        x: g.x - o.x, y: g.y - o.y, w: g.w, h: g.h, d: g.d, vw: g.vw, vh: g.vh, width: brushWidth, fills: [],
        role: d.kind === "mask-brush" ? "selection-mask" : "annotation",
        ...(d.kind === "brush" ? { stroke: { color: ink(), width: brushWidth, alpha: 1 } } : {}),
      };
      void pad;
      label = d.kind === "mask-brush" ? "画笔选区" : "画笔标注";
    } else if (d.kind === "line" || d.kind === "arrow") {
      const [x0, y0, x1, y1] = d.points as [number, number, number, number];
      if (Math.hypot(x1 - x0, y1 - y0) < 2 / vp.zoom) return;
      const parent = containerAt({ x: x0, y: y0 });
      const o = originOf(parent);
      const bx = Math.min(x0, x1);
      const by = Math.min(y0, y1);
      node = {
        id, type: d.kind, parentId: parent, name: d.kind === "arrow" ? "箭头" : "直线",
        x: bx - o.x, y: by - o.y, w: Math.max(1, Math.abs(x1 - x0)), h: Math.max(1, Math.abs(y1 - y0)),
        points: [x0 - bx, y0 - by, x1 - bx, y1 - by].map(roundNum), fills: [], stroke,
        ...(d.kind === "arrow" ? { heads: [false, true] } : {}),
      };
    } else if (d.kind === "crop") {
      const target = d.targetImage ? scene.nodes.get(d.targetImage) : null;
      if (!target || target.type !== "image" || r.w < 2 || r.h < 2) return;
      const asset = scene.assets.get(target.assetId);
      if (!asset) return;
      const o = originOf(target.parentId);
      const crop = target.crop ?? { x: 0, y: 0, w: asset.w, h: asset.h };
      const sx = crop.w / target.w;
      const sy = crop.h / target.h;
      const x0 = Math.max(0, r.x - o.x - target.x);
      const y0 = Math.max(0, r.y - o.y - target.y);
      const x1 = Math.min(target.w, r.x + r.w - o.x - target.x);
      const y1 = Math.min(target.h, r.y + r.h - o.y - target.y);
      if (x1 <= x0 || y1 <= y0) return;
      opts.onCrop?.(target.id, { x: roundNum(crop.x + x0 * sx), y: roundNum(crop.y + y0 * sy), w: roundNum((x1 - x0) * sx), h: roundNum((y1 - y0) * sy) });
      opts.onToolDone?.();
      return;
    } else {
      if (r.w < 2 / vp.zoom || r.h < 2 / vp.zoom) {
        if (d.kind === "frame") Object.assign(r, { w: 390, h: 844 });
        else if (d.kind === "mosaic") return;
        else Object.assign(r, { w: 100, h: 100 });
      }
      if (d.kind === "mosaic") {
        const target = d.targetImage ? scene.nodes.get(d.targetImage) : null;
        if (!target || target.type !== "image") return;
        const o = originOf(target.parentId);
        node = { id, type: "mosaic", parentId: target.parentId, name: "马赛克", x: r.x - o.x, y: r.y - o.y, w: r.w, h: r.h, targetId: target.id, cell: mosaicCell, fills: [] };
        label = "马赛克";
      } else {
        const parent = d.kind === "frame" ? containerAt(d.start) : containerAt(d.start);
        const o = originOf(parent);
        const geom = { x: r.x - o.x, y: r.y - o.y, w: r.w, h: r.h };
        if (d.kind === "frame") node = { id, type: "frame", parentId: parent, name: "Frame", ...geom, fills: [{ type: "solid", color: "#ffffff", alpha: 1 }], clip: true, radius: [0, 0, 0, 0], preset: "free" };
        else if (d.kind === "rect") node = { id, type: "rect", parentId: parent, name: "矩形", ...geom, fills: [{ type: "solid", color: fill, alpha: 1 }], radius: [0, 0, 0, 0] };
        else if (d.kind === "ellipse") node = { id, type: "ellipse", parentId: parent, name: "椭圆", ...geom, fills: [{ type: "solid", color: fill, alpha: 1 }] };
      }
    }
    if (!node) return;
    for (const k of ["x", "y", "w", "h"]) node[k] = roundNum(node[k] as number);
    opts.onOps([{ op: "create_node", node }], { label, select: [id] });
    opts.onToolDone?.();
  }

  function cancelDraft() {
    draft = null;
    draftGroup.destroyChildren();
    overlay.batchDraw();
  }

  function commitPen(closed: boolean) {
    const p = pen;
    pen = null;
    draftGroup.destroyChildren();
    overlay.batchDraw();
    if (!p || !scene) return;
    const g = normalizePolyline(p.points, closed);
    if (!g) return;
    const id = newId("nd");
    const parent = containerAt({ x: p.points[0]!, y: p.points[1]! });
    const o = originOf(parent);
    opts.onOps(
      [{ op: "create_node", node: { id, type: "path", parentId: parent, name: "路径", x: roundNum(g.x - o.x), y: roundNum(g.y - o.y), w: g.w, h: g.h, d: g.d, vw: g.vw, vh: g.vh, fills: closed ? [{ type: "solid", color: hexOf(opts.fillColor ?? "#d9d9d9"), alpha: 1 }] : [], stroke: { color: ink(), width: 2, alpha: 1 } } }],
      { label: "钢笔路径", select: [id] },
    );
    opts.onToolDone?.();
  }

  // ---------- events ----------
  stage.on("mousedown touchstart", (e) => {
    if (!scene) return;
    const evt = e.evt as MouseEvent;
    if (tool === "hand" || evt.button === 1) {
      panning = { x: evt.clientX ?? 0, y: evt.clientY ?? 0, vp };
      return;
    }
    if (readOnly) {
      if (tool === "select") select([]);
      return;
    }
    if (tool === "pen") {
      const p = pointerWorld();
      if (!pen) {
        pen = { points: [p.x, p.y], shape: new Konva.Line({ points: [p.x, p.y], stroke: theme.accent, strokeWidth: 1.5 / vp.zoom }) };
        draftGroup.add(pen.shape);
      } else {
        const [fx, fy] = pen.points as [number, number];
        if (pen.points.length >= 6 && Math.hypot(p.x - fx, p.y - fy) < 6 / vp.zoom) return commitPen(true);
        pen.points.push(p.x, p.y);
        pen.shape.points(pen.points);
      }
      overlay.batchDraw();
      return;
    }
    if (tool === "text") {
      const p = pointerWorld();
      const parent = containerAt(p);
      const o = originOf(parent);
      const id = newId("nd");
      opts.onOps(
        [{ op: "create_node", node: { id, type: "text", parentId: parent, name: "文本", x: roundNum(p.x - o.x), y: roundNum(p.y - o.y), w: 240, h: 32, text: "文本", fontFamily: "PingFang SC", fontSize: 24, fontWeight: 500, fills: [{ type: "solid", color: ink(), alpha: 1 }] } }],
        { label: "文本", select: [id] },
      );
      opts.onToolDone?.();
      // the host applies the op asynchronously (state → setScene): open the inline editor once the node is rendered
      pendingTextEdit = id;
      queueMicrotask(openPendingTextEdit);
      return;
    }
    if (CREATE_TOOLS.has(tool) || tool === "brush" || tool === "mask-brush") {
      startDraft(tool);
      return;
    }
    // select
    if (e.target === stage || e.target.getLayer() !== content) {
      if (e.target === stage) select([]);
      return;
    }
    const id = pickTarget(e.target, evt.metaKey || evt.ctrlKey);
    if (!id) return select([]);
    if (evt.shiftKey) select(selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id]);
    else if (!selection.includes(id)) select([id]);
    // start dragging immediately on the newly selected node
    const k = shapes.get(id);
    if (k && k.draggable() && !evt.shiftKey) k.startDrag();
  });

  stage.on("mousemove touchmove", (e) => {
    const evt = e.evt as MouseEvent;
    if (panning) {
      setVp({ ...panning.vp, x: panning.vp.x + (evt.clientX - panning.x), y: panning.vp.y + (evt.clientY - panning.y) });
      return;
    }
    if (draft) moveDraft(evt.shiftKey);
    else if (pen) {
      const p = pointerWorld();
      pen.shape.points([...pen.points, p.x, p.y]);
      overlay.batchDraw();
    }
  });

  stage.on("mouseup touchend", () => {
    panning = null;
    if (draft) commitDraft();
  });

  stage.on("dblclick dbltap", (e) => {
    if (!scene) return;
    if (pen) return commitPen(false);
    if (readOnly || tool !== "select" || e.target.getLayer() !== content) return;
    const id = pickTarget(e.target, false);
    const n = id ? scene.nodes.get(id) : undefined;
    if (!n) return;
    if (n.type === "text" && !n.locked) {
      const rect = stageApi.screenRectOf(n.id);
      if (rect) opts.onTextEdit?.(n.id, rect);
    } else if (isContainer(n)) {
      scope = n.id;
      const inner = pickTarget(e.target, false);
      if (inner && inner !== n.id) select([inner]);
    }
  });

  stage.on("wheel", (e) => {
    const evt = e.evt as WheelEvent;
    evt.preventDefault();
    if (evt.ctrlKey || evt.metaKey) {
      const p = stage.getPointerPosition() ?? { x: stage.width() / 2, y: stage.height() / 2 };
      setVp(zoomAt(vp, p, Math.exp(-evt.deltaY * 0.01)));
    } else {
      setVp({ ...vp, x: vp.x - evt.deltaX, y: vp.y - evt.deltaY });
    }
    drawHighlight();
  });

  // smart guides while dragging
  content.on("dragmove", (e) => {
    if (!scene) return;
    const k = e.target;
    const n = scene.nodes.get(k.id());
    guides.destroyChildren();
    if (!n) return;
    const exclude = new Set(selection);
    const others = siblingBounds(scene, n.parentId, exclude);
    const parentFrame = scene.nodes.get(n.parentId);
    if (parentFrame) others.push({ id: parentFrame.id, x: 0, y: 0, w: parentFrame.w, h: parentFrame.h });
    const moving = nodeBounds({ x: k.x(), y: k.y(), w: n.w, h: n.h, rotation: k.rotation() });
    const snap = snapMove(moving, others, SNAP_PX / vp.zoom);
    if (snap.dx || snap.dy) {
      k.x(k.x() + snap.dx);
      k.y(k.y() + snap.dy);
    }
    const o = originOf(n.parentId);
    const span = 1e5;
    for (const g of snap.guides) {
      const pts = g.axis === "x" ? [o.x + g.pos, -span, o.x + g.pos, span] : [-span, o.y + g.pos, span, o.y + g.pos];
      guides.add(new Konva.Line({ points: pts, stroke: theme.accent, strokeWidth: 0.75 / vp.zoom, dash: g.kind === "gap" ? [3 / vp.zoom, 3 / vp.zoom] : undefined }));
    }
    overlay.batchDraw();
  });

  content.on("dragend", () => {
    guides.destroyChildren();
    overlay.batchDraw();
    if (!scene) return;
    const ops: DesignOp[] = [];
    for (const id of selection) {
      const k = shapes.get(id);
      const n = scene.nodes.get(id);
      if (!k || !n) continue;
      const x = roundNum(k.x());
      const y = roundNum(k.y());
      if (x !== n.x || y !== n.y) ops.push({ op: "set_props", id, props: { x, y } });
    }
    if (ops.length) opts.onOps(ops, { label: "移动", select: [...selection] });
  });

  transformer.on("transformend", () => {
    if (!scene) return;
    const ops: DesignOp[] = [];
    for (const k of transformer.nodes()) {
      const n = scene.nodes.get(k.id());
      if (!n) continue;
      const sx = k.scaleX();
      const sy = k.scaleY();
      const patch: Record<string, unknown> = transformPatch({ x: k.x(), y: k.y(), width: n.w, height: n.h, rotation: k.rotation(), scaleX: sx, scaleY: sy });
      if ((n.type === "line" || n.type === "arrow") && (sx !== 1 || sy !== 1)) patch.points = n.points.map((v, i) => roundNum(v * Math.abs(i % 2 === 0 ? sx : sy)));
      if (n.type === "text" && (sx !== 1 || sy !== 1)) delete patch.h;
      k.scale({ x: 1, y: 1 });
      ops.push({ op: "set_props", id: n.id, props: patch });
    }
    if (ops.length) opts.onOps(ops, { label: "变换", select: [...selection] });
  });

  /** a text node just created by the text tool: open its inline editor as soon as it is on the stage (once) */
  let pendingTextEdit: string | null = null;
  function openPendingTextEdit(): void {
    const id = pendingTextEdit;
    if (!id || readOnly) return;
    const rect = stageApi.screenRectOf(id);
    if (!rect) return;
    pendingTextEdit = null;
    opts.onTextEdit?.(id, rect);
  }

  // ---------- public api ----------
  const stageApi: DesignStage = {
    setScene(next, pageId) {
      scene = next;
      const pages = sortedPages(next);
      page = pageId && next.pages.has(pageId) ? pageId : page && next.pages.has(page) ? page : (pages[0]?.id ?? null);
      if (scope && !next.nodes.has(scope)) scope = null;
      selection = selection.filter((id) => next.nodes.has(id));
      render();
      openPendingTextEdit();
    },
    getScene: () => scene,
    pageId: () => page,
    setSelection(ids) {
      select(ids, false);
    },
    getSelection: () => [...selection],
    setTool(t) {
      if (pen && t !== "pen") commitPen(false);
      cancelDraft();
      tool = t;
      stage.container().style.cursor = t === "hand" ? "grab" : t === "select" ? "default" : "crosshair";
      syncTransformer();
    },
    getTool: () => tool,
    setBrushWidth(w) {
      brushWidth = Math.max(1, Math.min(200, w));
    },
    setMosaicCell(c) {
      mosaicCell = Math.max(2, Math.min(128, Math.round(c)));
    },
    setViewport(next) {
      setVp(next);
      drawHighlight();
    },
    getViewport: () => ({ ...vp }),
    zoomBy(factor, pointer) {
      setVp(zoomAt(vp, pointer ?? { x: stage.width() / 2, y: stage.height() / 2 }, factor));
      drawHighlight();
    },
    fit(target = "page") {
      if (!scene || !page) return;
      let b: AABB | null = null;
      if (target !== "page" && scene.nodes.has(target)) {
        const n = scene.nodes.get(target)!;
        const o = originOf(n.parentId);
        b = { x: o.x + n.x, y: o.y + n.y, w: n.w, h: n.h };
      } else b = unionBounds(childrenOf(scene, page).map((n) => nodeBounds(n)));
      if (!b) return;
      const fv = fitViewport(b, { w: stage.width() - RULER, h: stage.height() - RULER }, 48);
      setVp({ ...fv, x: fv.x + RULER, y: fv.y + RULER });
      drawHighlight();
    },
    resize(w, h) {
      stage.size({ width: Math.max(1, w), height: Math.max(1, h) });
      drawRulers();
    },
    setHighlight(ids) {
      highlighted = [...ids];
      drawHighlight();
    },
    setTheme(next) {
      theme = next;
      applyTheme();
      render();
    },
    setReadOnly(v) {
      readOnly = v;
      syncTransformer();
    },
    finishPen() {
      if (pen) commitPen(false);
    },
    cancelDraft() {
      pen = null;
      cancelDraft();
    },
    screenRectOf(id) {
      const k = shapes.get(id);
      if (!k) return null;
      const r = k.getClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    },
    async exportRaster(frameId, ro) {
      if (!scene) throw new Error("no scene");
      const f = scene.nodes.get(frameId);
      const k = shapes.get(frameId);
      if (!f || !k) throw new Error(`frame ${frameId} is not on this page`);
      const o = originOf(f.parentId);
      const masks = content.find(".selection-mask");
      masks.forEach((m) => m.visible(false));
      const saved = { x: content.x(), y: content.y(), s: content.scaleX() };
      content.position({ x: 0, y: 0 });
      content.scale({ x: 1, y: 1 });
      try {
        const canvas = content.toCanvas({ x: o.x + f.x, y: o.y + f.y, width: f.w, height: f.h, pixelRatio: ro.pixelRatio ?? 1 });
        return await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), ro.mime, ro.mime === "image/webp" ? 1 : undefined),
        );
      } finally {
        content.position({ x: saved.x, y: saved.y });
        content.scale({ x: saved.s, y: saved.s });
        masks.forEach((m) => m.visible(true));
        content.batchDraw();
      }
    },
    destroy() {
      destroyed = true;
      for (const el of images.values()) el.onload = null;
      images.clear();
      stage.destroy();
    },
  };
  applyViewport();
  return stageApi;
}

function hexOf(color: string): string {
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : "#0d0d0d";
}

function roundRect(ctx: Konva.Context, x: number, y: number, w: number, h: number, radius: readonly number[]) {
  const max = Math.min(w, h) / 2;
  const [tl, tr, br, bl] = radius.map((r) => Math.max(0, Math.min(max, r || 0))) as [number, number, number, number];
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr) ctx.arcTo(x + w, y, x + w, y + tr, tr);
  ctx.lineTo(x + w, y + h - br);
  if (br) ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
  ctx.lineTo(x + bl, y + h);
  if (bl) ctx.arcTo(x, y + h, x, y + h - bl, bl);
  ctx.lineTo(x, y + tl);
  if (tl) ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}
