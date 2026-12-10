/**
 * Pure, inert SVG export of one artboard or a whole page. Everything user-controlled is XML-escaped; ids are
 * validated (`nd_…`) before they reach `id=` / `url(#…)`; bitmap hrefs come only from the caller's `assetHref`
 * and are kept only when they are same-origin paths (`/…`, not `//…`) or inline raster `data:image/…;base64`.
 * No scripts, event handlers, foreignObject or remote references are ever emitted. Selection masks and hidden
 * nodes are not exported. An image whose shown pixels differ from its source (crop, mosaic, adjustment, clipping
 * frame) is embedded ONLY as the caller's baked bitmap (`bakedImageHref`, see `export/bake.ts`) — without one it is
 * omitted, never embedded in full; mosaics over a baked image are already inside its pixels.
 */
import { childrenOf } from "../model/tree.ts";
import type { CornerRadii, DesignAsset, DesignNode, DesignScene, ImageNode, Paint } from "../model/types.ts";
import { imageNeedsBake } from "../export/bake.ts";
import { nodeBounds, unionBounds } from "../geometry/bounds.ts";
import { roundNum } from "./canonical.ts";

export interface SvgExportOptions {
  frameId?: string;
  pageId?: string;
  /** URL for a bitmap asset; anything that is not a same-origin path or raster data URL is dropped */
  assetHref?: (asset: DesignAsset) => string | null | undefined;
  /** baked bitmap (only the visible pixels, node-sized) for images that need baking; same URL rules as `assetHref` */
  bakedImageHref?: (node: ImageNode) => string | null | undefined;
}

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const RASTER_DATA_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;
const SAME_ORIGIN_RE = /^\/(?!\/)[A-Za-z0-9._~%/!$&'()*+,;=:@?-]*$/;

const n = (v: number) => String(roundNum(v));
export function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
const attr = (k: string, v: string | number) => ` ${k}="${typeof v === "number" ? n(v) : escapeXml(v)}"`;

export function safeAssetHref(href: string | null | undefined): string | null {
  if (typeof href !== "string" || href.length > 32 * 1024 * 1024) return null;
  if (RASTER_DATA_RE.test(href)) return href;
  if (SAME_ORIGIN_RE.test(href) && !/^\/[a-z]+:/i.test(href)) return href;
  return null;
}

/** Rounded rectangle path with four independent radii (tl, tr, br, bl), each clamped to half the short side. */
export function roundedRectPath(w: number, h: number, radius: CornerRadii): string {
  const max = Math.max(0, Math.min(w, h) / 2);
  const [tl, tr, br, bl] = radius.map((r) => Math.min(max, Math.max(0, Number.isFinite(r) ? r : 0)));
  const arc = (r: number, x: number, y: number) => (r > 0 ? ` A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y)}` : "");
  return (
    `M${n(tl!)} 0 H${n(w - tr!)}${arc(tr!, w, tr!)} V${n(h - br!)}${arc(br!, w - br!, h)}` +
    ` H${n(bl!)}${arc(bl!, 0, h - bl!)} V${n(tl!)}${arc(tl!, tl!, 0)} Z`
  );
}

interface Ctx {
  scene: DesignScene;
  defs: string[];
  opts: SvgExportOptions;
  baked: Map<string, string | null>;
}

function bakedHref(ctx: Ctx, node: ImageNode): string | null {
  if (!ctx.baked.has(node.id)) ctx.baked.set(node.id, safeAssetHref(ctx.opts.bakedImageHref?.(node)));
  return ctx.baked.get(node.id)!;
}

function paintAttrs(p: Paint): string {
  return attr("fill", p.color) + (p.alpha < 1 ? attr("fill-opacity", p.alpha) : "");
}

function strokeAttrs(node: DesignNode, fallbackColor?: string): string {
  const s = node.stroke;
  if (!s) return fallbackColor ? attr("stroke", fallbackColor) : "";
  let out = attr("stroke", s.color) + attr("stroke-width", s.width);
  if (s.alpha < 1) out += attr("stroke-opacity", s.alpha);
  if (s.dash?.length) out += attr("stroke-dasharray", s.dash.map(n).join(" "));
  return out;
}

/** The node's own shape in its local coordinates, painted once per fill, then stroked. */
function shapeMarkup(ctx: Ctx, node: DesignNode): string {
  const fills = node.fills ?? [];
  const paint = (el: (a: string) => string) => {
    let out = fills.map((f) => el(paintAttrs(f))).join("");
    if (node.stroke) out += el(attr("fill", "none") + strokeAttrs(node));
    return out;
  };
  switch (node.type) {
    case "rect":
    case "frame": {
      const r = node.radius;
      const rounded = r.some((v) => v > 0);
      return paint((a) => (rounded ? `<path${attr("d", roundedRectPath(node.w, node.h, r))}${a}/>` : `<rect${attr("width", node.w)}${attr("height", node.h)}${a}/>`));
    }
    case "ellipse":
      return paint((a) => `<ellipse${attr("cx", node.w / 2)}${attr("cy", node.h / 2)}${attr("rx", node.w / 2)}${attr("ry", node.h / 2)}${a}/>`);
    case "line":
    case "arrow": {
      const pts = node.points;
      let out = `<polyline${attr("points", pts.map(n).join(" "))}${attr("fill", "none")}${strokeAttrs(node, "#0d0d0d")} stroke-linecap="round"/>`;
      if (node.type === "arrow" && pts.length >= 4) {
        const color = node.stroke?.color ?? "#0d0d0d";
        const size = Math.max(6, (node.stroke?.width ?? 2) * 4);
        const head = (x: number, y: number, fx: number, fy: number) => {
          const a = Math.atan2(y - fy, x - fx);
          const p = (d: number) => `${n(x - size * Math.cos(a + d))},${n(y - size * Math.sin(a + d))}`;
          return `<polygon${attr("points", `${n(x)},${n(y)} ${p(Math.PI / 7)} ${p(-Math.PI / 7)}`)}${attr("fill", color)}/>`;
        };
        const L = pts.length;
        if (node.heads[0]) out += head(pts[0]!, pts[1]!, pts[2]!, pts[3]!);
        if (node.heads[1]) out += head(pts[L - 2]!, pts[L - 1]!, pts[L - 4]!, pts[L - 3]!);
      }
      return out;
    }
    case "path": {
      const sx = node.vw > 0 ? node.w / node.vw : 1;
      const sy = node.vh > 0 ? node.h / node.vh : 1;
      return `<g${attr("transform", `scale(${n(sx)} ${n(sy)})`)}>${paint((a) => `<path${attr("d", node.d)}${a} vector-effect="non-scaling-stroke"/>`)}</g>`;
    }
    case "brush": {
      const sx = node.vw > 0 ? node.w / node.vw : 1;
      const sy = node.vh > 0 ? node.h / node.vh : 1;
      const color = node.stroke?.color ?? node.fills[0]?.color ?? "#0d0d0d";
      return `<g${attr("transform", `scale(${n(sx)} ${n(sy)})`)}><path${attr("d", node.d)}${attr("fill", "none")}${attr("stroke", color)}${attr("stroke-width", node.width)} stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></g>`;
    }
    case "text": {
      const lh = node.fontSize * node.lineHeight;
      const anchor = node.align === "center" ? "middle" : node.align === "right" ? "end" : "start";
      const x = node.align === "center" ? node.w / 2 : node.align === "right" ? node.w : 0;
      const fill = node.fills[0];
      const lines = node.text.split("\n").map((t, i) => `<tspan${attr("x", x)}${attr("y", i * lh + (lh + node.fontSize * 0.7) / 2)}>${escapeXml(t)}</tspan>`);
      return (
        `<text${attr("font-family", node.fontFamily)}${attr("font-size", node.fontSize)}${attr("font-weight", node.fontWeight)}` +
        `${node.italic ? attr("font-style", "italic") : ""}${node.letterSpacing ? attr("letter-spacing", node.letterSpacing) : ""}` +
        `${attr("text-anchor", anchor)}${fill ? paintAttrs(fill) : attr("fill", "#0d0d0d")}${node.stroke ? strokeAttrs(node) : ""}>${lines.join("")}</text>`
      );
    }
    case "image": {
      const asset = ctx.scene.assets.get(node.assetId);
      if (!asset) return "";
      if (imageNeedsBake(ctx.scene, node)) {
        const baked = bakedHref(ctx, node);
        return baked ? `<image${attr("width", node.w)}${attr("height", node.h)}${attr("href", baked)} preserveAspectRatio="none"/>` : "";
      }
      const href = safeAssetHref(ctx.opts.assetHref?.(asset));
      return href ? `<image${attr("width", node.w)}${attr("height", node.h)}${attr("href", href)} preserveAspectRatio="none"/>` : "";
    }
    case "mosaic": {
      const target = ctx.scene.nodes.get(node.targetId);
      if (target?.type === "image" && bakedHref(ctx, target)) return "";
      return `<rect${attr("width", node.w)}${attr("height", node.h)}${attr("fill", "#808080")}/>`;
    }
    case "group":
      return "";
  }
}

function isPaintedMask(scene: DesignScene, node: DesignNode): boolean {
  const parent = scene.nodes.get(node.parentId);
  return !!parent && (parent.type === "frame" || parent.type === "group") && parent.maskId === node.id;
}

/** Container contents (in the container's local coordinates), clipped by the frame box and / or its mask shape. */
function childrenMarkup(ctx: Ctx, container: DesignNode): string {
  let inner = childrenOf(ctx.scene, container.id)
    .map((c) => nodeMarkup(ctx, c))
    .join("");
  if (!inner) return "";
  if ((container.type === "frame" || container.type === "group") && container.maskId) {
    const mask = ctx.scene.nodes.get(container.maskId);
    if (mask && SAFE_ID_RE.test(mask.id)) {
      const t = transformOf(mask);
      ctx.defs.push(`<clipPath id="m-${mask.id}"><g${t ? attr("transform", t) : ""}>${shapeMarkup(ctx, { ...mask, fills: [{ type: "solid", color: "#000000", alpha: 1 }], stroke: undefined } as DesignNode)}</g></clipPath>`);
      inner = `<g clip-path="url(#m-${mask.id})">${inner}</g>`;
    }
  }
  if (container.type === "frame" && container.clip && SAFE_ID_RE.test(container.id)) {
    ctx.defs.push(`<clipPath id="c-${container.id}"><path${attr("d", roundedRectPath(container.w, container.h, container.radius))}/></clipPath>`);
    inner = `<g clip-path="url(#c-${container.id})">${inner}</g>`;
  }
  return inner;
}

function transformOf(node: DesignNode): string {
  const parts: string[] = [];
  if (node.x || node.y) parts.push(`translate(${n(node.x)} ${n(node.y)})`);
  if (node.rotation) parts.push(`rotate(${n(node.rotation)})`);
  return parts.join(" ");
}

function ownMarkup(ctx: Ctx, node: DesignNode): string {
  let own = shapeMarkup(ctx, node);
  if (own && node.shadow && SAFE_ID_RE.test(node.id)) {
    const s = node.shadow;
    ctx.defs.push(
      `<filter id="s-${node.id}" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow${attr("dx", s.x)}${attr("dy", s.y)}${attr("stdDeviation", s.blur / 2)}${attr("flood-color", s.color)}${attr("flood-opacity", s.alpha)}/></filter>`,
    );
    own = `<g filter="url(#s-${node.id})">${own}</g>`;
  }
  return own;
}

function nodeMarkup(ctx: Ctx, node: DesignNode): string {
  if (!node.visible || isPaintedMask(ctx.scene, node)) return "";
  if (node.type === "brush" && node.role === "selection-mask") return "";
  const t = transformOf(node);
  const body = ownMarkup(ctx, node) + childrenMarkup(ctx, node);
  return `<g${attr("data-id", node.id)}${t ? attr("transform", t) : ""}${node.opacity < 1 ? attr("opacity", node.opacity) : ""}>${body}</g>`;
}

function wrap(ctx: Ctx, vb: { x: number; y: number; w: number; h: number }, body: string): string {
  const w = Math.max(1, vb.w);
  const h = Math.max(1, vb.h);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg"${attr("width", w)}${attr("height", h)}${attr("viewBox", `${n(vb.x)} ${n(vb.y)} ${n(w)} ${n(h)}`)}>` +
    (ctx.defs.length ? `<defs>${ctx.defs.join("")}</defs>` : "") +
    body +
    `</svg>`
  );
}

export function sceneToSvg(scene: DesignScene, opts: SvgExportOptions = {}): string {
  const ctx: Ctx = { scene, defs: [], opts, baked: new Map() };
  if (opts.frameId) {
    const f = scene.nodes.get(opts.frameId);
    if (!f) return wrap(ctx, { x: 0, y: 0, w: 1, h: 1 }, "");
    const body = `<g${attr("data-id", f.id)}${f.opacity < 1 ? attr("opacity", f.opacity) : ""}>${ownMarkup(ctx, f)}${childrenMarkup(ctx, f)}</g>`;
    return wrap(ctx, { x: 0, y: 0, w: f.w, h: f.h }, body);
  }
  const pageId = opts.pageId ?? [...scene.pages.keys()][0] ?? "";
  const top = childrenOf(scene, pageId).filter((c) => c.visible);
  const vb = unionBounds(top.map((c) => nodeBounds(c))) ?? { x: 0, y: 0, w: 1, h: 1 };
  return wrap(ctx, vb, top.map((c) => nodeMarkup(ctx, c)).join(""));
}
