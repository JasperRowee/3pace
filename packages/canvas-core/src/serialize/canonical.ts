/**
 * Canonical JSONL body of a design doc (`DocItem.content`): ONE entity per line, in a deterministic order
 * (header · pages by z, each followed by its nodes in tree DFS paint order · assets by id · end), fixed key order and
 * numbers rounded to 0.01. The same scene always serialises to the same bytes, so a plain line diff of two bodies is
 * exactly "which entities changed" — the Track 0 review splits it into one hunk per entity, and the Vault's per-hunk
 * revert keeps working unchanged.
 *
 * `parseScene` is tolerant: it never throws, skips (and counts) malformed lines, re-attaches orphans / cycle members
 * to the first page and drops only nodes whose bitmap / mosaic target is gone.
 */
import { compareZ } from "../model/fractional-index.ts";
import { newId } from "../model/ids.ts";
import { childIndex, sortedPages } from "../model/tree.ts";
import type { DesignAsset, DesignNode, DesignPage, DesignScene, FrameNode, SceneMeta, SceneMode } from "../model/types.ts";
import { MASK_SHAPE_TYPES, isContainer } from "../model/types.ts";
import { inCycle, validateAsset, validateNode, validatePage } from "../model/validate.ts";
import { isLegacyHtmlDesign } from "./legacy.ts";

export const DESIGN_HEADER_PREFIX = '{"v":1,"kind":"3pace-design"';
const END_LINE = '{"t":"end"}';
const META_ID_RE = /^[A-Za-z0-9_.-]{1,200}$/;

/** Global key order: every key of every entity / nested value, in output order. */
const KEY_ORDER = [
  "t", "v", "kind", "mode", "meta", "sourceDocId",
  "id", "type", "parentId", "z", "name",
  "x", "y", "w", "h", "rotation", "opacity", "visible", "locked",
  "fills", "color", "alpha", "stroke", "width", "dash", "shadow", "blur",
  "clip", "radius", "preset", "maskId",
  "points", "heads", "d", "vw", "vh",
  "text", "fontFamily", "fontSize", "fontWeight", "italic", "lineHeight", "letterSpacing", "align",
  "assetId", "crop", "adjust", "brightness", "contrast", "saturation",
  "targetId", "cell", "role", "attachmentId", "mime",
];
const RANK = new Map(KEY_ORDER.map((k, i) => [k, i]));
const rank = (k: string) => RANK.get(k) ?? KEY_ORDER.length;

export function roundNum(n: number): number {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

const compareKeys = (a: string, b: string) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);

/**
 * Canonical key order per object shape: scene entities share a handful of shapes, so the sort runs once per shape
 * instead of once per entity. A cached order is only used when it is exactly a permutation of this object's own keys
 * (same count, every key present), so two shapes whose joined signatures collide can never borrow each other's order.
 */
const ORDER_CACHE = new Map<string, readonly string[]>();
function orderedKeys(o: Record<string, unknown>): readonly string[] {
  const keys = Object.keys(o);
  const sig = keys.join("\u0000");
  const hit = ORDER_CACHE.get(sig);
  if (hit && hit.length === keys.length && hit.every((k) => Object.prototype.hasOwnProperty.call(o, k))) return hit;
  const ord = keys.sort(compareKeys);
  if (ORDER_CACHE.size < 4096) ORDER_CACHE.set(sig, ord);
  return ord;
}

/** Stable key order, numbers rounded to 0.01, `undefined` members dropped — then serialised by JSON.stringify. */
function canonical(v: unknown): unknown {
  if (typeof v === "number") return roundNum(v);
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    const src = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of orderedKeys(src)) {
      const val = src[k];
      if (val !== undefined) out[k] = canonical(val);
    }
    return out;
  }
  return v;
}

/**
 * True when `canonical(v)` would be a structural no-op: plain objects / arrays only, keys already in canonical order,
 * every number already rounded. Validated entities are built in canonical order, so for them the (allocation-free)
 * check replaces the rebuild and JSON.stringify writes the same bytes directly.
 */
function isCanonical(v: unknown): boolean {
  if (typeof v === "number") return !Number.isFinite(v) || Math.round(v * 100) / 100 === v;
  if (v === null || typeof v !== "object") return true;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) if (!isCanonical(v[i])) return false;
    return true;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return false;
  let prev: string | null = null;
  for (const k of Object.keys(v)) {
    if (prev !== null && compareKeys(prev, k) >= 0) return false;
    if (!isCanonical((v as Record<string, unknown>)[k])) return false;
    prev = k;
  }
  return true;
}

const canonicalJson = (v: unknown): string | undefined => JSON.stringify(isCanonical(v) ? v : canonical(v));

function line(t: string, entity: object): string {
  // "t" ranks first: a canonical entity without its own "t" only needs the tag prepended
  if (!Object.prototype.hasOwnProperty.call(entity, "t") && isCanonical(entity)) {
    const body = JSON.stringify(entity);
    return body === "{}" ? `{"t":${JSON.stringify(t)}}` : `{"t":${JSON.stringify(t)},${body.slice(1)}`;
  }
  return JSON.stringify(canonical({ t, ...entity }));
}

/** Canonical JSON of any entity / value (stable key order, rounded numbers) — for equality checks. */
export function entityJson(v: unknown): string {
  return canonicalJson(v) ?? "undefined";
}

export function serializeScene(scene: DesignScene): string {
  const meta: SceneMeta = scene.meta.sourceDocId ? { sourceDocId: scene.meta.sourceDocId } : {};
  const out: string[] = [canonicalJson({ v: 1, kind: "3pace-design", mode: scene.mode, meta })!];
  const idx = childIndex(scene);
  const emitted = new Set<string>();
  const walk = (parentId: string) => {
    for (const n of idx.get(parentId) ?? []) {
      if (emitted.has(n.id)) continue;
      emitted.add(n.id);
      out.push(line("node", n));
      walk(n.id);
    }
  };
  for (const p of sortedPages(scene)) {
    out.push(line("page", p));
    walk(p.id);
  }
  // never lose an entity: anything unreachable (only in an unchecked scene) is kept, by id
  for (const n of [...scene.nodes.values()].filter((x) => !emitted.has(x.id)).sort((a, b) => (a.id < b.id ? -1 : 1))) out.push(line("node", n));
  for (const a of [...scene.assets.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) out.push(line("asset", a));
  out.push(END_LINE);
  return out.join("\n");
}

/** Entity key of one canonical line (`page:<id>` / `node:<id>` / `asset:<id>`); null for header / end / junk. */
export function designEntityKey(text: string): string | null {
  const m = /^\{"t":"(page|node|asset)","id":"([A-Za-z0-9_-]{1,64})"/.exec(text.trim());
  return m ? `${m[1]}:${m[2]}` : null;
}

export function isDesignContent(text: string | null | undefined): boolean {
  return typeof text === "string" && text.trimStart().startsWith(DESIGN_HEADER_PREFIX);
}

export interface ParseReport {
  /** malformed / invalid / duplicate lines skipped */
  badLines: number;
  /** nodes re-attached to the first page (missing parent, non-container parent or parent cycle) */
  orphans: string[];
  /** nodes dropped because their bitmap or mosaic target is gone */
  dropped: string[];
  /** containers whose invalid `maskId` was removed */
  repaired: string[];
  /** the body is a legacy HTML design (not this format) */
  legacy: boolean;
}

export function emptyScene(mode: SceneMode = "design", pageId = "pg_main"): DesignScene {
  return { v: 1, mode, meta: {}, pages: new Map([[pageId, { id: pageId, name: "Page 1", z: "V" }]]), nodes: new Map(), assets: new Map() };
}

/** A new design: one page holding one 1440 × 900 artboard. */
export function emptyDesignScene(): DesignScene {
  const s = emptyScene("design", newId("pg"));
  const pageId = [...s.pages.keys()][0]!;
  const frame: FrameNode = {
    id: newId("nd"),
    type: "frame",
    parentId: pageId,
    z: "V",
    name: "Frame 1",
    x: 0,
    y: 0,
    w: 1440,
    h: 900,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    fills: [{ type: "solid", color: "#ffffff", alpha: 1 }],
    clip: true,
    radius: [0, 0, 0, 0],
    preset: "desktop-1440",
  };
  s.nodes.set(frame.id, frame);
  return s;
}

export function parseScene(text: string): { scene: DesignScene; report: ParseReport } {
  const report: ParseReport = { badLines: 0, orphans: [], dropped: [], repaired: [], legacy: false };
  const body = typeof text === "string" ? text : "";
  if (!isDesignContent(body)) {
    report.legacy = isLegacyHtmlDesign(body);
    return { scene: emptyScene(), report };
  }
  let mode: SceneMode = "design";
  const meta: SceneMeta = {};
  const pages = new Map<string, DesignPage>();
  const nodes = new Map<string, DesignNode>();
  const assets = new Map<string, DesignAsset>();
  for (const raw of body.split("\n")) {
    const l = raw.trim();
    if (!l || l === END_LINE) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(l);
    } catch {
      report.badLines++;
      continue;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      report.badLines++;
      continue;
    }
    // validators build fresh whitelisted entities (the "t" tag is ignored), so the parsed line is passed as is
    const rest = obj as Record<string, unknown>;
    const t = rest.t;
    if (t === undefined && rest.kind === "3pace-design") {
      if (rest.mode === "image") mode = "image";
      const m = rest.meta as Record<string, unknown> | undefined;
      if (m && typeof m.sourceDocId === "string" && META_ID_RE.test(m.sourceDocId)) meta.sourceDocId = m.sourceDocId;
      continue;
    }
    const target = t === "page" ? pages : t === "node" ? nodes : t === "asset" ? assets : null;
    const res = t === "page" ? validatePage(rest) : t === "node" ? validateNode(rest) : t === "asset" ? validateAsset(rest) : null;
    if (!target || !res || !res.ok) {
      report.badLines++;
      continue;
    }
    const entity = "page" in res ? res.page : "node" in res ? res.node : res.asset;
    if (target.has(entity.id)) {
      report.badLines++;
      continue;
    }
    (target as Map<string, typeof entity>).set(entity.id, entity);
  }
  const scene: DesignScene = { v: 1, mode, meta, pages, nodes, assets };
  if (pages.size === 0) pages.set("pg_main", { id: "pg_main", name: "Page 1", z: "V" });
  repairScene(scene, report);
  return { scene, report };
}

/** Makes a parsed scene pass `checkScene` without dropping anything that can still be shown. */
function repairScene(scene: DesignScene, report: ParseReport): void {
  const firstPage = [...scene.pages.values()].sort(compareZ)[0]!.id;
  const reattach = (n: DesignNode) => {
    scene.nodes.set(n.id, { ...n, parentId: firstPage } as DesignNode);
    report.orphans.push(n.id);
  };
  for (const n of [...scene.nodes.values()]) {
    if (scene.pages.has(n.parentId)) continue;
    const parent = scene.nodes.get(n.parentId);
    if (!parent || !isContainer(parent)) reattach(n);
  }
  for (const n of [...scene.nodes.values()]) {
    if (inCycle(scene, n.id)) reattach(scene.nodes.get(n.id)!);
  }
  const drop = (id: string) => {
    scene.nodes.delete(id);
    report.dropped.push(id);
  };
  for (const n of [...scene.nodes.values()]) if (n.type === "image" && !scene.assets.has(n.assetId)) drop(n.id);
  for (const n of [...scene.nodes.values()]) {
    if (n.type !== "mosaic") continue;
    const t = scene.nodes.get(n.targetId);
    if (!t || t.type !== "image" || t.parentId !== n.parentId) drop(n.id);
  }
  for (const n of [...scene.nodes.values()]) {
    if ((n.type === "frame" || n.type === "group") && n.maskId) {
      const m = scene.nodes.get(n.maskId);
      if (!m || m.parentId !== n.id || !MASK_SHAPE_TYPES.has(m.type)) {
        const { maskId: _gone, ...rest } = n;
        void _gone;
        scene.nodes.set(n.id, rest as DesignNode);
        report.repaired.push(n.id);
      }
    }
  }
}
