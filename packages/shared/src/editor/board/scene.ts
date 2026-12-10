/**
 * Track 4 · board canvas scene model.
 *
 * A board is a list of canvas elements (an Excalidraw-compatible subset — the desktop renders them with
 * Excalidraw, mobile / export / AI read them through the pure helpers in this folder). Elements persist on the
 * doc's existing `boardNodes` field (one carrier node per element, see legacy.ts), so versions, trash, search, P2P
 * and cloud sync keep working unchanged and old clients still see the legacy node / connection projection.
 *
 * `sanitizeBoardScene` is the one guard every board write and every untrusted load goes through.
 */

export type BoardElementType = "rectangle" | "ellipse" | "diamond" | "arrow" | "line" | "freedraw" | "text" | "frame";
export const BOARD_ELEMENT_TYPES: ReadonlySet<string> = new Set<BoardElementType>([
  "rectangle",
  "ellipse",
  "diamond",
  "arrow",
  "line",
  "freedraw",
  "text",
  "frame",
]);
/** Container shapes (can hold a bound label and be the end of a bound arrow). */
export const BOARD_CONTAINER_TYPES: ReadonlySet<string> = new Set(["rectangle", "ellipse", "diamond", "frame"]);

export type LegacyBoardKind = "rect" | "pill" | "note";

/** AI proposal marker: a ghost element is shown dashed / translucent until its review hunk is decided. */
export interface BoardGhostMark {
  reviewId: string;
  hunkId: string;
  op: "add" | "update" | "delete";
  /** update / delete: the live element this ghost replaces / removes */
  targetId?: string;
  /** update / delete: the target's `version` when the proposal was made (newer → the hunk is stale) */
  baseVersion?: number;
  /**
   * update / delete: the target's `versionNonce` at proposal time. A same-version copy with another nonce (a peer
   * edit that won the merge tie-break) also makes the hunk stale.
   */
  baseNonce?: number;
  /**
   * update / delete: content fingerprint of the target at proposal time (`boardContentBase`). The merge settles a
   * same version + nonce conflict by content, so a target the server replaced that way is stale as well.
   */
  baseSha?: string;
}

export interface BoardCustomData {
  /** legacy node fields that have no canvas equivalent (exact round trip) */
  legacy?: { kind: LegacyBoardKind; sublabel?: string };
  /** server-authored AI proposal marker (never accepted from clients) */
  ghost?: BoardGhostMark;
  /** author of a mobile annotation */
  by?: string;
}

export interface BoardBinding {
  elementId: string;
  focus: number;
  gap: number;
  fixedPoint?: [number, number] | null;
}

export interface BoardElement {
  id: string;
  type: BoardElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  strokeColor: string;
  backgroundColor: string;
  fillStyle: "solid" | "hachure" | "cross-hatch" | "zigzag";
  strokeWidth: number;
  strokeStyle: "solid" | "dashed" | "dotted";
  roughness: number;
  opacity: number;
  groupIds: string[];
  frameId: string | null;
  index: string | null;
  roundness: { type: number; value?: number } | null;
  seed: number;
  version: number;
  versionNonce: number;
  isDeleted: boolean;
  updated: number;
  boundElements: { id: string; type: "arrow" | "text" }[] | null;
  link: string | null;
  locked: boolean;
  customData?: BoardCustomData;
  // text
  text?: string;
  originalText?: string;
  fontSize?: number;
  fontFamily?: number;
  textAlign?: "left" | "center" | "right";
  verticalAlign?: "top" | "middle" | "bottom";
  containerId?: string | null;
  lineHeight?: number;
  autoResize?: boolean;
  // linear (arrow / line) and freedraw
  points?: [number, number][];
  startBinding?: BoardBinding | null;
  endBinding?: BoardBinding | null;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
  elbowed?: boolean;
  pressures?: number[];
  simulatePressure?: boolean;
  // frame
  name?: string | null;
}

export const BOARD_LIMITS = {
  maxElements: 5000,
  maxBytes: 2 * 1024 * 1024,
  maxTextLength: 10_000,
  maxPoints: 5000,
  maxCoord: 1e7,
} as const;

/** Monochrome defaults (light-mode ink; the canvas inverts them for the dark theme). */
export const BOARD_INK = "#0d0d0d";
export const BOARD_NOTE_FILL = "#f4f4f4";
/** export background (paper) */
export const BOARD_PAPER = "#ffffff";
/** Excalidraw FONT_FAMILY.Helvetica — a system font, no font file is ever fetched. */
export const BOARD_FONT_FAMILY = 2;
export const BOARD_LINE_HEIGHT = 1.15;

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|transparent)$/;
const ARROWHEADS = new Set(["arrow", "bar", "dot", "circle", "circle_outline", "triangle", "triangle_outline", "diamond", "diamond_outline", "crowfoot_one", "crowfoot_many", "crowfoot_one_or_many"]);

export interface SanitizeOptions {
  /** strict: any unsafe element rejects the write (server write paths); lenient: unsafe parts are dropped (loads) */
  mode: "strict" | "lenient";
  /** server-authored AI ghosts are allowed (never for client writes) */
  allowGhost?: boolean;
}

export type SanitizeResult = { ok: true; elements: BoardElement[] } | { ok: false; code: "BAD_BOARD"; reason: string };

class Reject extends Error {}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function coord(v: unknown, field: string, fallback?: number): number {
  if (v === undefined && fallback !== undefined) return fallback;
  if (!isNum(v) || Math.abs(v) > BOARD_LIMITS.maxCoord) throw new Reject(`${field} 不是有效数字`);
  return v;
}

function safeLink(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || v.length > 2048) throw new Reject("link 无效");
  if (/^https?:\/\/[^\s]+$/i.test(v) || /^3pace:\/\/[^\s]+$/.test(v) || /^\/docs\/[A-Za-z0-9_-]+$/.test(v)) return v;
  throw new Reject("link 只允许 http(s) / 3pace 文档链接");
}

function color(v: unknown, fallback: string): string {
  return typeof v === "string" && COLOR_RE.test(v) ? v : fallback;
}

function str(v: unknown, max: number, field: string): string {
  if (typeof v !== "string") throw new Reject(`${field} 必须是字符串`);
  if (v.length > max) throw new Reject(`${field} 超过 ${max} 字符`);
  return v;
}

function binding(v: unknown): BoardBinding | null {
  if (!v || typeof v !== "object") return null;
  const b = v as Record<string, unknown>;
  if (typeof b.elementId !== "string" || !ID_RE.test(b.elementId)) throw new Reject("binding 无效");
  const out: BoardBinding = { elementId: b.elementId, focus: isNum(b.focus) ? b.focus : 0, gap: isNum(b.gap) ? b.gap : 4 };
  if (Array.isArray(b.fixedPoint) && b.fixedPoint.length === 2 && b.fixedPoint.every(isNum)) out.fixedPoint = [b.fixedPoint[0] as number, b.fixedPoint[1] as number];
  return out;
}

function points(v: unknown, field: string): [number, number][] {
  if (!Array.isArray(v)) throw new Reject(`${field} 必须是数组`);
  if (v.length > BOARD_LIMITS.maxPoints) throw new Reject(`${field} 点数超过 ${BOARD_LIMITS.maxPoints}`);
  return v.map((p) => {
    if (!Array.isArray(p) || p.length < 2) throw new Reject(`${field} 点无效`);
    return [coord(p[0], field), coord(p[1], field)] as [number, number];
  });
}

function customData(v: unknown, allowGhost: boolean): BoardCustomData | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new Reject("customData 无效");
  const raw = v as Record<string, unknown>;
  const out: BoardCustomData = {};
  for (const key of Object.keys(raw)) {
    if (key === "legacy") {
      const l = raw.legacy as Record<string, unknown> | null;
      if (!l || !["rect", "pill", "note"].includes(String(l.kind))) throw new Reject("legacy 无效");
      out.legacy = { kind: l.kind as LegacyBoardKind, ...(typeof l.sublabel === "string" ? { sublabel: str(l.sublabel, BOARD_LIMITS.maxTextLength, "sublabel") } : {}) };
    } else if (key === "ghost") {
      if (!allowGhost) throw new Reject("客户端不能写入 AI 幽灵元素");
      const g = raw.ghost as Record<string, unknown> | null;
      if (!g || typeof g.reviewId !== "string" || typeof g.hunkId !== "string" || !["add", "update", "delete"].includes(String(g.op))) {
        throw new Reject("ghost 无效");
      }
      out.ghost = {
        reviewId: str(g.reviewId, 120, "reviewId"),
        hunkId: str(g.hunkId, 160, "hunkId"),
        op: g.op as BoardGhostMark["op"],
        ...(typeof g.targetId === "string" && ID_RE.test(g.targetId) ? { targetId: g.targetId } : {}),
        ...(isNum(g.baseVersion) ? { baseVersion: g.baseVersion } : {}),
        ...(isNum(g.baseNonce) ? { baseNonce: g.baseNonce } : {}),
        ...(typeof g.baseSha === "string" && /^[0-9a-z]{1,32}$/.test(g.baseSha) ? { baseSha: g.baseSha } : {}),
      };
    } else if (key === "by") {
      out.by = str(raw.by, 200, "by");
    } else {
      throw new Reject(`customData 不允许字段 ${key}`);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** One element → a fresh object holding only known, validated fields (throws Reject). */
function sanitizeElement(raw: unknown, allowGhost: boolean): BoardElement {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Reject("元素无效");
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== "string" || !ID_RE.test(e.id)) throw new Reject("元素 id 无效");
  if (typeof e.type !== "string" || !BOARD_ELEMENT_TYPES.has(e.type)) throw new Reject(`不支持的元素类型 ${String(e.type)}`);
  const type = e.type as BoardElementType;
  const out: BoardElement = {
    id: e.id,
    type,
    x: coord(e.x, "x"),
    y: coord(e.y, "y"),
    width: coord(e.width, "width", 0),
    height: coord(e.height, "height", 0),
    angle: coord(e.angle, "angle", 0),
    strokeColor: color(e.strokeColor, BOARD_INK),
    backgroundColor: color(e.backgroundColor, "transparent"),
    fillStyle: (["solid", "hachure", "cross-hatch", "zigzag"] as const).includes(e.fillStyle as never) ? (e.fillStyle as BoardElement["fillStyle"]) : "solid",
    strokeWidth: isNum(e.strokeWidth) && e.strokeWidth > 0 && e.strokeWidth <= 64 ? e.strokeWidth : 1,
    strokeStyle: (["solid", "dashed", "dotted"] as const).includes(e.strokeStyle as never) ? (e.strokeStyle as BoardElement["strokeStyle"]) : "solid",
    roughness: isNum(e.roughness) && e.roughness >= 0 && e.roughness <= 2 ? e.roughness : 0,
    opacity: isNum(e.opacity) && e.opacity >= 0 && e.opacity <= 100 ? e.opacity : 100,
    groupIds: Array.isArray(e.groupIds) ? e.groupIds.filter((g): g is string => typeof g === "string" && ID_RE.test(g)).slice(0, 32) : [],
    frameId: typeof e.frameId === "string" && ID_RE.test(e.frameId) ? e.frameId : null,
    index: typeof e.index === "string" && /^[A-Za-z0-9]{1,80}$/.test(e.index) ? e.index : null,
    roundness:
      e.roundness && typeof e.roundness === "object" && isNum((e.roundness as { type?: unknown }).type)
        ? {
            type: (e.roundness as { type: number }).type,
            ...(isNum((e.roundness as { value?: unknown }).value) ? { value: (e.roundness as { value: number }).value } : {}),
          }
        : null,
    seed: isNum(e.seed) ? Math.trunc(e.seed) : 1,
    version: isNum(e.version) && e.version >= 1 ? Math.trunc(e.version) : 1,
    versionNonce: isNum(e.versionNonce) ? Math.trunc(e.versionNonce) : 0,
    isDeleted: e.isDeleted === true,
    updated: isNum(e.updated) ? e.updated : 0,
    boundElements: Array.isArray(e.boundElements)
      ? e.boundElements
          .filter((b): b is { id: string; type: "arrow" | "text" } => {
            const r = b as Record<string, unknown> | null;
            return Boolean(r && typeof r.id === "string" && ID_RE.test(r.id) && (r.type === "arrow" || r.type === "text"));
          })
          .map((b) => ({ id: b.id, type: b.type }))
          .slice(0, 500)
      : null,
    link: safeLink(e.link),
    locked: e.locked === true,
  };
  const cd = customData(e.customData, allowGhost);
  if (cd) out.customData = cd;
  if (type === "text") {
    out.text = str(e.text ?? "", BOARD_LIMITS.maxTextLength, "text");
    out.originalText = typeof e.originalText === "string" ? str(e.originalText, BOARD_LIMITS.maxTextLength, "originalText") : out.text;
    out.fontSize = isNum(e.fontSize) && e.fontSize > 0 && e.fontSize <= 512 ? e.fontSize : 20;
    out.fontFamily = isNum(e.fontFamily) ? Math.trunc(e.fontFamily) : BOARD_FONT_FAMILY;
    out.textAlign = (["left", "center", "right"] as const).includes(e.textAlign as never) ? (e.textAlign as BoardElement["textAlign"]) : "left";
    out.verticalAlign = (["top", "middle", "bottom"] as const).includes(e.verticalAlign as never) ? (e.verticalAlign as BoardElement["verticalAlign"]) : "top";
    out.containerId = typeof e.containerId === "string" && ID_RE.test(e.containerId) ? e.containerId : null;
    out.lineHeight = isNum(e.lineHeight) && e.lineHeight > 0 && e.lineHeight < 5 ? e.lineHeight : BOARD_LINE_HEIGHT;
    out.autoResize = e.autoResize !== false;
  }
  if (type === "arrow" || type === "line" || type === "freedraw") {
    out.points = points(e.points ?? [], "points");
  }
  if (type === "arrow" || type === "line") {
    out.startBinding = binding(e.startBinding);
    out.endBinding = binding(e.endBinding);
    out.startArrowhead = typeof e.startArrowhead === "string" && ARROWHEADS.has(e.startArrowhead) ? e.startArrowhead : null;
    out.endArrowhead = typeof e.endArrowhead === "string" && ARROWHEADS.has(e.endArrowhead) ? e.endArrowhead : type === "arrow" && e.endArrowhead === undefined ? "arrow" : null;
    out.elbowed = e.elbowed === true;
  }
  if (type === "freedraw") {
    out.pressures = Array.isArray(e.pressures) ? e.pressures.filter(isNum).slice(0, BOARD_LIMITS.maxPoints) : [];
    out.simulatePressure = e.simulatePressure !== false;
  }
  if (type === "frame") out.name = typeof e.name === "string" ? str(e.name, 500, "name") : null;
  return out;
}

/**
 * Validates a whole scene. Strict mode (server write paths) rejects the write on the first unsafe element;
 * lenient mode (loading P2P / stored data) drops unsafe elements / links and keeps the rest.
 */
export function sanitizeBoardScene(raw: unknown, opts: SanitizeOptions): SanitizeResult {
  const strict = opts.mode === "strict";
  if (!Array.isArray(raw)) return { ok: false, code: "BAD_BOARD", reason: "白板元素必须是数组" };
  if (raw.length > BOARD_LIMITS.maxElements) {
    if (strict) return { ok: false, code: "BAD_BOARD", reason: `白板元素超过 ${BOARD_LIMITS.maxElements} 个` };
    raw = raw.slice(0, BOARD_LIMITS.maxElements);
  }
  const out: BoardElement[] = [];
  const seen = new Set<string>();
  for (const item of raw as unknown[]) {
    try {
      const el = sanitizeElement(item, opts.allowGhost === true);
      if (seen.has(el.id)) throw new Reject(`重复的元素 id ${el.id}`);
      seen.add(el.id);
      out.push(el);
    } catch (err) {
      if (!(err instanceof Reject)) throw err;
      if (strict) return { ok: false, code: "BAD_BOARD", reason: err.message };
      // lenient: an unsafe link alone is cleared, everything else drops the element
      if (/link/.test(err.message) && item && typeof item === "object") {
        try {
          const el = sanitizeElement({ ...(item as object), link: null }, opts.allowGhost === true);
          if (!seen.has(el.id)) {
            seen.add(el.id);
            out.push(el);
          }
        } catch {
          /* dropped */
        }
      }
    }
  }
  if (JSON.stringify(out).length > BOARD_LIMITS.maxBytes) {
    return { ok: false, code: "BAD_BOARD", reason: `白板超过 ${BOARD_LIMITS.maxBytes / 1024 / 1024}MB` };
  }
  return { ok: true, elements: out };
}

export const liveElements = (els: readonly BoardElement[]): BoardElement[] => els.filter((e) => !e.isDeleted);

export function ghostMark(el: BoardElement): BoardGhostMark | undefined {
  return el.customData?.ghost;
}

/** Ids of live container shapes (nodes of the topology). */
export function containerIds(els: readonly BoardElement[]): Set<string> {
  return new Set(els.filter((e) => !e.isDeleted && BOARD_CONTAINER_TYPES.has(e.type)).map((e) => e.id));
}

/** The bound label text of a container / arrow. */
export function boundTextOf(els: readonly BoardElement[], id: string): BoardElement | undefined {
  return els.find((e) => e.type === "text" && !e.isDeleted && e.containerId === id);
}

/** Element shell with sane defaults (version 1, monochrome ink, crisp vector style). */
export function makeElement(type: BoardElementType, id: string, fields: Partial<BoardElement>): BoardElement {
  return {
    id,
    type,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    angle: 0,
    strokeColor: BOARD_INK,
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: null,
    seed: seedOf(id),
    version: 1,
    versionNonce: 0,
    isDeleted: false,
    updated: 0,
    boundElements: null,
    link: null,
    locked: false,
    ...fields,
  };
}

/** Deterministic per-id seed (stable rough.js strokes without randomness in shared code). */
export function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % 2147483647 || 1;
}

/** Approximate text box (no DOM in shared code): CJK ≈ 1em, latin ≈ 0.6em per char. */
export function measureText(text: string, fontSize: number, lineHeight = BOARD_LINE_HEIGHT): { width: number; height: number } {
  const lines = text.split("\n");
  const w = Math.max(...lines.map((l) => [...l].reduce((s, ch) => s + (/[⺀-￿]/.test(ch) ? 1 : 0.6), 0)));
  return { width: Math.ceil(w * fontSize) || fontSize, height: Math.ceil(lines.length * fontSize * lineHeight) };
}
