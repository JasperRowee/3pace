/**
 * Untrusted (editor, AI, P2P, stored body) → bounded, whitelisted scene entities. Unknown keys are dropped, numbers
 * must be finite and are clamped into range, colours are `#rrggbb`, path data must match the SVG path grammar, and
 * bitmaps are referenced by attachment id only (no URL can ever reach a renderer or an exported file).
 */
import { isValidZKey } from "./fractional-index.ts";
import { ASSET_ID_RE, ATTACHMENT_ID_RE, NODE_ID_RE, PAGE_ID_RE } from "./ids.ts";
import { DESIGN_LIMITS as L } from "./limits.ts";
import {
  MASK_SHAPE_TYPES,
  isContainer,
  type AssetMime,
  type CornerRadii,
  type DesignAsset,
  type DesignNode,
  type DesignPage,
  type DesignScene,
  type FramePreset,
  type ImageAdjust,
  type NodeType,
  type Paint,
  type Shadow,
  type Stroke,
  type TextAlign,
} from "./types.ts";

export type DesignErrorCode = "BAD_ID" | "BAD_FIELD" | "BAD_COLOR" | "BAD_NUMBER" | "BAD_PATH" | "BAD_ASSET_REF" | "DANGLING_REF" | "CYCLE" | "LIMIT";
export type DesignFailure = { ok: false; code: DesignErrorCode; reason: string };

class Invalid extends Error {
  constructor(
    readonly code: DesignErrorCode,
    reason: string,
  ) {
    super(reason);
  }
}
const fail = (code: DesignErrorCode, reason: string): never => {
  throw new Invalid(code, reason);
};

export const NODE_TYPES: readonly NodeType[] = ["frame", "group", "rect", "ellipse", "line", "arrow", "path", "text", "image", "mosaic", "brush"];
const FRAME_PRESETS: readonly FramePreset[] = ["free", "desktop-1440", "tablet-768", "mobile-390", "slide-16x9", "slide-4x3", "a4"];
const TEXT_ALIGNS: readonly TextAlign[] = ["left", "center", "right", "justify"];
export const ASSET_MIMES: readonly AssetMime[] = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/avif", "image/svg+xml"];

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
/** SVG path grammar characters only (commands, numbers, separators). */
const PATH_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s+-]*$/;
/** No quotes / markup / CSS punctuation / control characters (it reaches CSS font shorthands and SVG attributes). */
const FONT_FAMILY_RE = /^[^"'<>\\;{}()\u0000-\u001f\u007f]+$/;

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function num(v: unknown, field: string, min: number, max: number, def?: number): number {
  if (v === undefined && def !== undefined) return def;
  if (typeof v !== "number" || !Number.isFinite(v)) fail("BAD_NUMBER", `${field} must be a finite number`);
  return Math.min(max, Math.max(min, v as number));
}
function bool(v: unknown, field: string, def: boolean): boolean {
  if (v === undefined) return def;
  if (typeof v !== "boolean") fail("BAD_FIELD", `${field} must be a boolean`);
  return v as boolean;
}
function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[], def?: T): T {
  if (v === undefined && def !== undefined) return def;
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) fail("BAD_FIELD", `${field} must be one of ${allowed.join(", ")}`);
  return v as T;
}
function str(v: unknown, field: string, max: number, def?: string): string {
  if (v === undefined && def !== undefined) return def;
  if (typeof v !== "string") fail("BAD_FIELD", `${field} must be a string`);
  return (v as string).slice(0, max);
}
function color(v: unknown, field: string): string {
  if (typeof v !== "string" || !COLOR_RE.test(v)) fail("BAD_COLOR", `${field} must be #rrggbb`);
  return (v as string).toLowerCase();
}
function id(v: unknown, field: string, re: RegExp): string {
  if (typeof v !== "string" || !re.test(v)) fail("BAD_ID", `${field} is not a valid id`);
  return v as string;
}
function pathData(v: unknown, field: string): string {
  if (typeof v !== "string") fail("BAD_PATH", `${field} must be a string`);
  const s = v as string;
  if (s.length > L.maxPathBytes) fail("LIMIT", `${field} longer than ${L.maxPathBytes}`);
  if (!PATH_RE.test(s)) fail("BAD_PATH", `${field} is not SVG path data`);
  return s.trim();
}

function paint(v: unknown, field: string): Paint {
  if (!isObj(v) || v.type !== "solid") fail("BAD_FIELD", `${field} must be a solid paint`);
  const p = v as Raw;
  return { type: "solid", color: color(p.color, `${field}.color`), alpha: num(p.alpha, `${field}.alpha`, 0, 1, 1) };
}
function stroke(v: unknown): Stroke | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) fail("BAD_FIELD", "stroke must be an object");
  const s = v as Raw;
  const out: Stroke = { color: color(s.color, "stroke.color"), width: num(s.width, "stroke.width", 0, 1000, 1), alpha: num(s.alpha, "stroke.alpha", 0, 1, 1) };
  if (s.dash !== undefined) {
    if (!Array.isArray(s.dash) || s.dash.length > 16) fail("BAD_FIELD", "stroke.dash must be ≤ 16 numbers");
    out.dash = (s.dash as unknown[]).map((d, i) => num(d, `stroke.dash[${i}]`, 0, 1000));
  }
  return out;
}
function shadow(v: unknown): Shadow | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) fail("BAD_FIELD", "shadow must be an object");
  const s = v as Raw;
  return {
    color: color(s.color, "shadow.color"),
    alpha: num(s.alpha, "shadow.alpha", 0, 1, 0.25),
    x: num(s.x, "shadow.x", -1000, 1000, 0),
    y: num(s.y, "shadow.y", -1000, 1000, 4),
    blur: num(s.blur, "shadow.blur", 0, 200, 12),
  };
}
function radii(v: unknown): CornerRadii {
  if (v === undefined) return [0, 0, 0, 0];
  if (typeof v === "number") {
    const r = num(v, "radius", 0, L.maxSize);
    return [r, r, r, r];
  }
  if (!Array.isArray(v) || v.length !== 4) fail("BAD_FIELD", "radius must be 4 numbers [tl, tr, br, bl]");
  return (v as unknown[]).map((r, i) => num(r, `radius[${i}]`, 0, L.maxSize)) as CornerRadii;
}
function points(v: unknown): number[] {
  if (!Array.isArray(v)) fail("BAD_FIELD", "points must be an array");
  const a = v as unknown[];
  if (a.length > L.maxPoints) fail("LIMIT", `at most ${L.maxPoints} point coordinates`);
  if (a.length < 4 || a.length % 2 !== 0) fail("BAD_FIELD", "points must be [x0, y0, x1, y1, …]");
  return a.map((p, i) => num(p, `points[${i}]`, -L.maxCoord, L.maxCoord));
}
function adjust(v: unknown): ImageAdjust | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) fail("BAD_FIELD", "adjust must be an object");
  const a = v as Raw;
  return {
    brightness: num(a.brightness, "adjust.brightness", -1, 1, 0),
    contrast: num(a.contrast, "adjust.contrast", -100, 100, 0),
    saturation: num(a.saturation, "adjust.saturation", -1, 1, 0),
    blur: num(a.blur, "adjust.blur", 0, 40, 0),
  };
}

function nodeOrThrow(raw: unknown): DesignNode {
  if (!isObj(raw)) fail("BAD_FIELD", "node must be an object");
  const r = raw as Raw;
  const type = oneOf(r.type, "type", NODE_TYPES);
  const parentId = typeof r.parentId === "string" && PAGE_ID_RE.test(r.parentId) ? r.parentId : id(r.parentId, "parentId", NODE_ID_RE);
  const nodeId = id(r.id, "id", NODE_ID_RE);
  if (!isValidZKey(r.z, L.maxZKey)) fail("BAD_FIELD", "z must be a fractional index key");
  if (r.fills !== undefined && (!Array.isArray(r.fills) || r.fills.length > L.maxFills)) {
    if (Array.isArray(r.fills)) fail("LIMIT", `at most ${L.maxFills} fills`);
    fail("BAD_FIELD", "fills must be an array");
  }
  const base = {
    id: nodeId,
    type,
    parentId,
    z: r.z as string,
    name: str(r.name, "name", L.maxNameChars, ""),
    x: num(r.x, "x", -L.maxCoord, L.maxCoord, 0),
    y: num(r.y, "y", -L.maxCoord, L.maxCoord, 0),
    w: num(r.w, "w", 0, L.maxSize, 100),
    h: num(r.h, "h", 0, L.maxSize, 100),
    rotation: num(r.rotation, "rotation", -3600, 3600, 0) % 360,
    opacity: num(r.opacity, "opacity", 0, 1, 1),
    visible: bool(r.visible, "visible", true),
    locked: bool(r.locked, "locked", false),
    fills: ((r.fills as unknown[] | undefined) ?? []).map((p, i) => paint(p, `fills[${i}]`)),
    ...(stroke(r.stroke) ? { stroke: stroke(r.stroke) } : {}),
    ...(shadow(r.shadow) ? { shadow: shadow(r.shadow) } : {}),
  };
  const maskId = r.maskId === undefined || r.maskId === null ? undefined : id(r.maskId, "maskId", NODE_ID_RE);
  switch (type) {
    case "frame":
      return { ...base, type, clip: bool(r.clip, "clip", true), radius: radii(r.radius), preset: oneOf(r.preset, "preset", FRAME_PRESETS, "free"), ...(maskId ? { maskId } : {}) };
    case "group":
      return { ...base, type, ...(maskId ? { maskId } : {}) };
    case "rect":
      return { ...base, type, radius: radii(r.radius) };
    case "ellipse":
      return { ...base, type };
    case "line":
      return { ...base, type, points: points(r.points) };
    case "arrow": {
      const heads = r.heads === undefined ? [false, true] : r.heads;
      if (!Array.isArray(heads) || heads.length !== 2 || heads.some((h) => typeof h !== "boolean")) fail("BAD_FIELD", "heads must be [boolean, boolean]");
      return { ...base, type, points: points(r.points), heads: heads as [boolean, boolean] };
    }
    case "path":
      return { ...base, type, d: pathData(r.d, "d"), vw: num(r.vw, "vw", 0.01, L.maxSize, base.w || 1), vh: num(r.vh, "vh", 0.01, L.maxSize, base.h || 1) };
    case "brush":
      return {
        ...base,
        type,
        d: pathData(r.d, "d"),
        vw: num(r.vw, "vw", 0.01, L.maxSize, base.w || 1),
        vh: num(r.vh, "vh", 0.01, L.maxSize, base.h || 1),
        width: num(r.width, "width", 0.5, 500, 8),
        role: oneOf(r.role, "role", ["annotation", "selection-mask"] as const, "annotation"),
      };
    case "text": {
      if (typeof r.text === "string" && r.text.length > L.maxTextChars) fail("LIMIT", `text longer than ${L.maxTextChars}`);
      const fontFamily = str(r.fontFamily, "fontFamily", L.maxFontFamilyChars, "Geist").trim();
      if (!fontFamily || !FONT_FAMILY_RE.test(fontFamily)) fail("BAD_FIELD", "fontFamily contains forbidden characters");
      return {
        ...base,
        type,
        text: str(r.text, "text", L.maxTextChars, ""),
        fontFamily,
        fontSize: num(r.fontSize, "fontSize", 1, 2000, 16),
        fontWeight: Math.round(num(r.fontWeight, "fontWeight", 100, 900, 400) / 100) * 100,
        italic: bool(r.italic, "italic", false),
        lineHeight: num(r.lineHeight, "lineHeight", 0.5, 5, 1.3),
        letterSpacing: num(r.letterSpacing, "letterSpacing", -100, 100, 0),
        align: oneOf(r.align, "align", TEXT_ALIGNS, "left"),
      };
    }
    case "image": {
      let crop;
      if (r.crop !== undefined && r.crop !== null) {
        if (!isObj(r.crop)) fail("BAD_FIELD", "crop must be an object");
        const c = r.crop as Raw;
        crop = { x: num(c.x, "crop.x", 0, 65535), y: num(c.y, "crop.y", 0, 65535), w: num(c.w, "crop.w", 1, 65535), h: num(c.h, "crop.h", 1, 65535) };
      }
      const adj = adjust(r.adjust);
      return { ...base, type, assetId: id(r.assetId, "assetId", ASSET_ID_RE), ...(crop ? { crop } : {}), ...(adj ? { adjust: adj } : {}) };
    }
    case "mosaic":
      return { ...base, type, targetId: id(r.targetId, "targetId", NODE_ID_RE), cell: Math.round(num(r.cell, "cell", 2, 128, 12)) };
  }
}

export function validateNode(raw: unknown): { ok: true; node: DesignNode } | DesignFailure {
  try {
    return { ok: true, node: nodeOrThrow(raw) };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, code: e.code, reason: e.message };
    throw e;
  }
}

export function validatePage(raw: unknown): { ok: true; page: DesignPage } | DesignFailure {
  try {
    if (!isObj(raw)) fail("BAD_FIELD", "page must be an object");
    const r = raw as Raw;
    if (!isValidZKey(r.z, L.maxZKey)) fail("BAD_FIELD", "page z must be a fractional index key");
    return { ok: true, page: { id: id(r.id, "page id", PAGE_ID_RE), name: str(r.name, "page name", L.maxNameChars, "Page"), z: r.z as string } };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, code: e.code, reason: e.message };
    throw e;
  }
}

export function validateAsset(raw: unknown): { ok: true; asset: DesignAsset } | DesignFailure {
  try {
    if (!isObj(raw)) fail("BAD_FIELD", "asset must be an object");
    const r = raw as Raw;
    if (typeof r.attachmentId !== "string" || !ATTACHMENT_ID_RE.test(r.attachmentId) || /^\.+$/.test(r.attachmentId)) {
      fail("BAD_ASSET_REF", "asset.attachmentId must be an attachment id (no URL, no path)");
    }
    return {
      ok: true,
      asset: {
        id: id(r.id, "asset id", ASSET_ID_RE),
        attachmentId: r.attachmentId as string,
        name: str(r.name, "asset name", L.maxNameChars, "image"),
        mime: oneOf(r.mime, "asset.mime", ASSET_MIMES),
        w: Math.round(num(r.w, "asset.w", 1, 65535)),
        h: Math.round(num(r.h, "asset.h", 1, 65535)),
      },
    };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, code: e.code, reason: e.message };
    throw e;
  }
}

/** Referential + structural checks of a whole scene (entities are assumed to be validated). */
export function checkScene(scene: DesignScene): { ok: true } | DesignFailure {
  if (scene.pages.size === 0) return { ok: false, code: "BAD_FIELD", reason: "a scene needs at least one page" };
  if (scene.pages.size > L.maxPages) return { ok: false, code: "LIMIT", reason: `at most ${L.maxPages} pages` };
  if (scene.nodes.size > L.maxNodes) return { ok: false, code: "LIMIT", reason: `at most ${L.maxNodes} nodes` };
  if (scene.assets.size > L.maxAssets) return { ok: false, code: "LIMIT", reason: `at most ${L.maxAssets} assets` };
  for (const n of scene.nodes.values()) {
    const ref = refProblem(scene, n);
    if (ref) return { ok: false, code: "DANGLING_REF", reason: ref };
  }
  for (const n of scene.nodes.values()) {
    if (inCycle(scene, n.id)) return { ok: false, code: "CYCLE", reason: `parent cycle at ${n.id}` };
  }
  return { ok: true };
}

/** Why a node's references are broken (null = fine). */
export function refProblem(scene: DesignScene, n: DesignNode): string | null {
  if (!scene.pages.has(n.parentId)) {
    const parent = scene.nodes.get(n.parentId);
    if (!parent) return `${n.id}: parent ${n.parentId} does not exist`;
    if (!isContainer(parent)) return `${n.id}: parent ${n.parentId} is a ${parent.type}, not a frame / group`;
  }
  if (n.type === "image" && !scene.assets.has(n.assetId)) return `${n.id}: asset ${n.assetId} does not exist`;
  if (n.type === "mosaic") {
    const t = scene.nodes.get(n.targetId);
    if (!t || t.type !== "image" || t.parentId !== n.parentId) return `${n.id}: mosaic target ${n.targetId} must be an image with the same parent`;
  }
  if ((n.type === "frame" || n.type === "group") && n.maskId) {
    const m = scene.nodes.get(n.maskId);
    if (!m || m.parentId !== n.id || !MASK_SHAPE_TYPES.has(m.type)) return `${n.id}: mask ${n.maskId} must be a direct rect / ellipse / path child`;
  }
  return null;
}

export function inCycle(scene: DesignScene, nodeId: string): boolean {
  const seen = new Set<string>();
  let cur: string | undefined = nodeId;
  while (cur && scene.nodes.has(cur)) {
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = scene.nodes.get(cur)!.parentId;
  }
  return false;
}
