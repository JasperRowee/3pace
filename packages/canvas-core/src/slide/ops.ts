/**
 * Structured slide edits — ONE vocabulary for the slide editor (every gesture = a list of ops on the command stack)
 * and for AI (`slide_apply_ops`). Deck-level ops manage slides (pages + their artboard + metadata); `scene` carries
 * plain canvas-core `DesignOp`s for the content of the slides. Atomic and copy-on-write like `applyDesignOps`: either
 * every op applies and the result is a complete deck inside the limits, or nothing changes and the failing op index
 * is reported.
 */
import { keyBetween } from "../model/fractional-index.ts";
import { PAGE_ID_RE } from "../model/ids.ts";
import { childrenOf, sortedPages } from "../model/tree.ts";
import type { DesignNode, DesignScene } from "../model/types.ts";
import { applyDesignOps } from "../ops/apply.ts";
import { diffScenes } from "../ops/invert.ts";
import { parseDesignOps, type DesignOp } from "../ops/schema.ts";
import { entityJson } from "../serialize/canonical.ts";
import {
  SLIDE_ASPECTS,
  SLIDE_BGS,
  SLIDE_LAYOUTS,
  SLIDE_LIMITS,
  SLIDE_PALETTE,
  SLIDE_THEMES,
  SLIDE_TRANSITIONS,
  bgColor,
  cloneDeck,
  deckSize,
  defaultSlideMeta,
  serializeDeck,
  slideFrameOf,
  slideId,
  slideFrameNode,
  textColor,
  validateSlideMeta,
  type DeckSettings,
  type SlideAspect,
  type SlideBg,
  type SlideDeck,
  type SlideLayout,
  type SlideMeta,
  type SlideTheme,
  type SlideTransition,
} from "./deck.ts";
import { layoutOps, placeholderRole, type LayoutContent } from "./layouts.ts";

export interface OutlineItem {
  title: string;
  subtitle?: string;
  bullets?: string[];
  notes?: string;
  layout?: SlideLayout;
}

export type SlideOp =
  | { op: "add_slide"; id?: string; afterId?: string | null; layout?: SlideLayout; title?: string; subtitle?: string; bullets?: string[]; notes?: string; bg?: SlideBg }
  | { op: "duplicate_slide"; id: string; newId?: string; afterId?: string | null }
  | { op: "delete_slide"; id: string }
  | { op: "move_slide"; id: string; afterId: string | null }
  | { op: "set_slide_meta"; id: string; notes?: string; transition?: SlideTransition; bg?: SlideBg }
  | { op: "apply_layout"; id: string; layout: SlideLayout; title?: string; subtitle?: string; bullets?: string[]; bullets2?: string[]; metric?: string }
  | { op: "set_deck"; aspect?: SlideAspect; theme?: SlideTheme }
  | { op: "generate_outline"; outline: OutlineItem[]; replace?: boolean }
  | { op: "scene"; ops: DesignOp[] }
  /** internal (undo / redo / merge): raw scene ops incl. page ops + metadata writes; never accepted from AI */
  | { op: "patch_deck"; scene?: DesignOp[]; slides?: Record<string, SlideMeta | null>; deck?: DeckSettings };

export const SLIDE_OP_NAMES = ["add_slide", "duplicate_slide", "delete_slide", "move_slide", "set_slide_meta", "apply_layout", "set_deck", "generate_outline", "scene"] as const;

/** Scene ops a `scene` op may never carry: slides are created / removed / reordered by deck-level ops only. */
const PAGE_LEVEL = new Set(["create_page", "update_page", "delete_page", "set_scene"]);

export type SlideOpsFailure = { ok: false; code: "BAD_OPS"; reason: string; index?: number };

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const optStr = (v: unknown, max: number) => v === undefined || (typeof v === "string" && v.length <= max);
const optStrArr = (v: unknown, maxItems = 50, max = 2_000) => v === undefined || (Array.isArray(v) && v.length <= maxItems && v.every((x) => typeof x === "string" && x.length <= max));
const optPage = (v: unknown) => v === undefined || v === null || (typeof v === "string" && PAGE_ID_RE.test(v));

function shapeProblem(o: Record<string, unknown>): string | null {
  switch (o.op) {
    case "add_slide":
      if (o.id !== undefined && !(typeof o.id === "string" && PAGE_ID_RE.test(o.id))) return "add_slide.id 必须是 pg_ 开头";
      if (!optPage(o.afterId)) return "afterId 无效";
      if (o.layout !== undefined && !SLIDE_LAYOUTS.includes(o.layout as SlideLayout)) return "未知版式";
      if (o.bg !== undefined && !SLIDE_BGS.includes(o.bg as SlideBg)) return "bg 无效";
      if (!optStr(o.title, 2_000) || !optStr(o.subtitle, 2_000) || !optStrArr(o.bullets) || !optStr(o.notes, SLIDE_LIMITS.maxNotesChars)) return "add_slide 文本字段无效";
      return null;
    case "duplicate_slide":
      if (typeof o.id !== "string" || !PAGE_ID_RE.test(o.id)) return "duplicate_slide 需要 id";
      if (o.newId !== undefined && !(typeof o.newId === "string" && PAGE_ID_RE.test(o.newId))) return "newId 无效";
      return optPage(o.afterId) ? null : "afterId 无效";
    case "delete_slide":
      return typeof o.id === "string" && PAGE_ID_RE.test(o.id) ? null : "delete_slide 需要 id";
    case "move_slide":
      return typeof o.id === "string" && PAGE_ID_RE.test(o.id) && (o.afterId === null || (typeof o.afterId === "string" && PAGE_ID_RE.test(o.afterId))) ? null : "move_slide 需要 id 与 afterId（null = 移到最前）";
    case "set_slide_meta": {
      if (typeof o.id !== "string" || !PAGE_ID_RE.test(o.id)) return "set_slide_meta 需要 id";
      const extra = Object.keys(o).find((k) => !["op", "id", "notes", "transition", "bg"].includes(k));
      if (extra) return `set_slide_meta 不能修改 ${extra}（版式用 apply_layout）`;
      const v = validateSlideMeta({ id: o.id, notes: o.notes ?? "", transition: o.transition, bg: o.bg });
      return v.ok ? null : v.reason;
    }
    case "apply_layout":
      if (typeof o.id !== "string" || !PAGE_ID_RE.test(o.id)) return "apply_layout 需要 id";
      if (!SLIDE_LAYOUTS.includes(o.layout as SlideLayout)) return `未知版式（可用：${SLIDE_LAYOUTS.join(" / ")}）`;
      if (!optStr(o.title, 2_000) || !optStr(o.subtitle, 2_000) || !optStrArr(o.bullets) || !optStrArr(o.bullets2) || !optStr(o.metric, 200)) return "apply_layout 文本字段无效";
      return null;
    case "set_deck":
      if (o.aspect !== undefined && !SLIDE_ASPECTS.includes(o.aspect as SlideAspect)) return "aspect 只能是 16:9 / 4:3";
      if (o.theme !== undefined && !SLIDE_THEMES.includes(o.theme as SlideTheme)) return "theme 只能是 mono-light / mono-dark";
      return null;
    case "generate_outline": {
      if (!Array.isArray(o.outline) || o.outline.length === 0 || o.outline.length > SLIDE_LIMITS.maxOutline) return `outline 必须是 1–${SLIDE_LIMITS.maxOutline} 项`;
      for (let i = 0; i < o.outline.length; i++) {
        const it = o.outline[i];
        if (!isObj(it) || typeof it.title !== "string" || it.title.length > 2_000) return `outline[${i}].title 必须是字符串`;
        if (!optStr(it.subtitle, 2_000) || !optStrArr(it.bullets) || !optStr(it.notes, SLIDE_LIMITS.maxNotesChars)) return `outline[${i}] 字段无效`;
        if (it.layout !== undefined && !SLIDE_LAYOUTS.includes(it.layout as SlideLayout)) return `outline[${i}].layout 无效`;
      }
      return o.replace === undefined || typeof o.replace === "boolean" ? null : "replace 必须是布尔值";
    }
    case "scene": {
      const inner = parseDesignOps(o.ops);
      if (!inner.ok) return `scene.${inner.reason}`;
      const bad = inner.ops.find((x) => PAGE_LEVEL.has(x.op));
      return bad ? `scene 内不能使用 ${bad.op}（新增 / 删除 / 排序幻灯片请用 add_slide / delete_slide / move_slide）` : null;
    }
    default:
      return `unknown op ${JSON.stringify(o.op)}（可用：${SLIDE_OP_NAMES.join(" / ")}）`;
  }
}

/** Request-shape check of AI / editor ops (`patch_deck` is internal and refused here). */
export function parseSlideOps(raw: unknown): { ok: true; ops: SlideOp[] } | SlideOpsFailure {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, code: "BAD_OPS", reason: "ops 必须是非空数组" };
  if (raw.length > SLIDE_LIMITS.maxOps) return { ok: false, code: "BAD_OPS", reason: `一次最多 ${SLIDE_LIMITS.maxOps} 个操作` };
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i];
    if (!isObj(o)) return { ok: false, code: "BAD_OPS", reason: `ops[${i}] 必须是对象`, index: i };
    let size: number;
    try {
      size = JSON.stringify(o).length;
    } catch {
      return { ok: false, code: "BAD_OPS", reason: `ops[${i}] 无法序列化`, index: i };
    }
    if (size > 512 * 1024) return { ok: false, code: "BAD_OPS", reason: `ops[${i}] 过大`, index: i };
    const p = shapeProblem(o);
    if (p) return { ok: false, code: "BAD_OPS", reason: `ops[${i}]: ${p}`, index: i };
  }
  return { ok: true, ops: raw as SlideOp[] };
}

/* ------------------------------------------------------------------ */
/* apply                                                                */
/* ------------------------------------------------------------------ */

export type SlideApplyCode = "BAD_OPS" | "NOT_FOUND" | "CONFLICT" | "LIMIT" | "BAD_FIELD" | "LOCKED" | "STRUCTURE" | string;
export type SlideApplyResult = { ok: true; deck: SlideDeck } | { ok: false; code: SlideApplyCode; reason: string; index: number };

class SlideOpError extends Error {
  constructor(
    readonly code: SlideApplyCode,
    reason: string,
  ) {
    super(reason);
  }
}
const fail = (code: SlideApplyCode, reason: string): never => {
  throw new SlideOpError(code, reason);
};

export interface SlideApplyOptions {
  /** editor undo / redo: may edit locked nodes */
  force?: boolean;
  /** allow the internal `patch_deck` op */
  internal?: boolean;
  /** id factory (tests: deterministic) */
  newId?: (prefix: "pg" | "nd") => string;
}

function runScene(d: SlideDeck, ops: DesignOp[], force: boolean) {
  if (!ops.length) return;
  const r = applyDesignOps(d.scene, ops, { force, skipSizeCheck: true });
  if (!r.ok) fail(r.code, r.reason);
  d.scene = (r as { scene: DesignScene }).scene;
}

function mustSlide(d: SlideDeck, id: string): SlideMeta {
  return d.slides.get(id) ?? fail("NOT_FOUND", `幻灯片 ${id} 不存在`);
}

function frameOrFail(d: SlideDeck, pageId: string) {
  return slideFrameOf(d, pageId) ?? fail("STRUCTURE", `幻灯片 ${pageId} 缺少画布`);
}

function pageZAfter(scene: DesignScene, afterId: string | null | undefined): string {
  const pages = sortedPages(scene);
  if (afterId === null) return keyBetween(null, pages[0]?.z ?? null);
  const idx = afterId === undefined ? pages.length - 1 : pages.findIndex((p) => p.id === afterId);
  if (afterId !== undefined && idx < 0) fail("NOT_FOUND", `幻灯片 ${afterId} 不存在`);
  return keyBetween(pages[idx]?.z ?? null, pages[idx + 1]?.z ?? null);
}

function addSlide(d: SlideDeck, op: Extract<SlideOp, { op: "add_slide" }>, gen: (p: "pg" | "nd") => string) {
  if (d.scene.pages.size >= SLIDE_LIMITS.maxSlides) fail("LIMIT", `最多 ${SLIDE_LIMITS.maxSlides} 页`);
  const pageId = op.id ?? gen("pg");
  if (d.scene.pages.has(pageId)) fail("CONFLICT", `幻灯片 ${pageId} 已存在`);
  const layout = op.layout ?? "title_content";
  const bg = op.bg ?? "paper";
  const frameId = gen("nd");
  const frame = slideFrameNode(d.deck, pageId, frameId, bg);
  const n = d.scene.pages.size + 1;
  runScene(d, [{ op: "create_page", page: { id: pageId, name: `Slide ${n}`, z: pageZAfter(d.scene, op.afterId) } }, { op: "create_node", node: { ...frame } }], true);
  d.slides.set(pageId, { ...defaultSlideMeta(pageId, layout), bg, notes: op.notes ?? "" });
  const content: LayoutContent = { title: op.title, subtitle: op.subtitle, body: op.bullets };
  runScene(d, layoutOps(d.scene, frameOrFail(d, pageId), layout, d.deck, bg, content, () => gen("nd")), true);
}

function duplicateSlide(d: SlideDeck, op: Extract<SlideOp, { op: "duplicate_slide" }>, gen: (p: "pg" | "nd") => string) {
  const meta = mustSlide(d, op.id);
  if (d.scene.pages.size >= SLIDE_LIMITS.maxSlides) fail("LIMIT", `最多 ${SLIDE_LIMITS.maxSlides} 页`);
  const newPage = op.newId ?? gen("pg");
  if (d.scene.pages.has(newPage)) fail("CONFLICT", `幻灯片 ${newPage} 已存在`);
  const src = d.scene.pages.get(op.id)!;
  const ops: DesignOp[] = [{ op: "create_page", page: { id: newPage, name: `${src.name} 副本`.slice(0, 200), z: pageZAfter(d.scene, op.afterId === undefined ? op.id : op.afterId) } }];
  // copy the subtree of the page with fresh ids (parent / mask / mosaic references remapped)
  const ids: string[] = [];
  const walk = (pid: string) => {
    for (const c of childrenOf(d.scene, pid)) {
      ids.push(c.id);
      walk(c.id);
    }
  };
  walk(op.id);
  const map = new Map(ids.map((id) => [id, gen("nd")]));
  for (const id of ids) {
    const n = d.scene.nodes.get(id)! as DesignNode & Record<string, unknown>;
    const copy: Record<string, unknown> = { ...n, id: map.get(id), parentId: n.parentId === op.id ? newPage : map.get(n.parentId) ?? n.parentId };
    if (typeof n.maskId === "string") copy.maskId = map.get(n.maskId) ?? n.maskId;
    if (n.type === "mosaic") copy.targetId = map.get(n.targetId) ?? n.targetId;
    ops.push({ op: "create_node", node: copy });
  }
  runScene(d, ops, true);
  d.slides.set(newPage, { ...meta, id: newPage, transition: { ...meta.transition }, ref: undefined });
  const m = d.slides.get(newPage)!;
  if (!m.ref) delete m.ref;
}

function setBg(d: SlideDeck, pageId: string, bg: SlideBg) {
  const f = frameOrFail(d, pageId);
  const ops: DesignOp[] = [{ op: "set_props", id: f.id, props: { fills: [{ type: "solid", color: bgColor(d.deck.theme, bg), alpha: 1 }] } }];
  ops.push(...recolorPlaceholders(d, f.id, d.deck.theme, bg));
  runScene(d, ops, true);
}

/** Placeholder text keeps contrast with the background / theme (free elements are the author's choice). */
const MUTED_GREYS = new Set([SLIDE_PALETTE["mono-light"].muted, SLIDE_PALETTE["mono-dark"].muted]);
function recolorPlaceholders(d: SlideDeck, frameId: string, theme: SlideTheme, bg: SlideBg): DesignOp[] {
  const out: DesignOp[] = [];
  for (const k of childrenOf(d.scene, frameId)) {
    if (!placeholderRole(k) || k.type !== "text") continue;
    const muted = MUTED_GREYS.has(k.fills[0]?.color ?? "");
    const color = muted && bg !== "ink" ? SLIDE_PALETTE[theme].muted : textColor(theme, bg);
    out.push({ op: "set_props", id: k.id, props: { fills: [{ type: "solid", color, alpha: 1 }] } });
  }
  return out;
}

function setDeck(d: SlideDeck, op: { aspect?: SlideAspect; theme?: SlideTheme }) {
  const next: DeckSettings = { aspect: op.aspect ?? d.deck.aspect, theme: op.theme ?? d.deck.theme };
  if (next.aspect === d.deck.aspect && next.theme === d.deck.theme) return;
  const oldSize = deckSize(d.deck.aspect);
  const size = deckSize(next.aspect);
  d.deck = next;
  const ops: DesignOp[] = [];
  for (const pageId of d.scene.pages.keys()) {
    const f = frameOrFail(d, pageId);
    const meta = mustSlide(d, pageId);
    ops.push({ op: "set_props", id: f.id, props: { w: size.w, h: size.h, preset: size.preset, fills: [{ type: "solid", color: bgColor(next.theme, meta.bg), alpha: 1 }] } });
    if (size.w !== oldSize.w) {
      // keep content inside the new width: horizontal positions scale with the canvas
      const k = size.w / oldSize.w;
      for (const c of childrenOf(d.scene, f.id)) ops.push({ op: "set_props", id: c.id, props: { x: Math.round(c.x * k), w: Math.max(1, Math.round(c.w * k)) } });
    }
    ops.push(...recolorPlaceholders(d, f.id, next.theme, meta.bg));
  }
  runScene(d, ops, true);
}

function applyLayout(d: SlideDeck, op: Extract<SlideOp, { op: "apply_layout" }>, gen: (p: "pg" | "nd") => string) {
  const meta = mustSlide(d, op.id);
  const f = frameOrFail(d, op.id);
  const content: LayoutContent = { title: op.title, subtitle: op.subtitle, body: op.bullets, body2: op.bullets2, metric: op.metric };
  runScene(d, layoutOps(d.scene, f, op.layout, d.deck, meta.bg, content, () => gen("nd")), true);
  d.slides.set(op.id, { ...meta, layout: op.layout });
}

function moveSlide(d: SlideDeck, id: string, afterId: string | null) {
  mustSlide(d, id);
  if (afterId === id) return;
  if (afterId !== null) mustSlide(d, afterId);
  const without = { ...d.scene, pages: new Map([...d.scene.pages].filter(([k]) => k !== id)) };
  const z = pageZAfter(without, afterId);
  runScene(d, [{ op: "update_page", id, z }], true);
}

function applyOne(d: SlideDeck, op: SlideOp, o: Required<Pick<SlideApplyOptions, "force" | "internal">> & { gen: (p: "pg" | "nd") => string }) {
  switch (op.op) {
    case "add_slide":
      return addSlide(d, op, o.gen);
    case "duplicate_slide":
      return duplicateSlide(d, op, o.gen);
    case "delete_slide": {
      mustSlide(d, op.id);
      if (d.scene.pages.size <= 1) fail("BAD_FIELD", "不能删除最后一页幻灯片");
      runScene(d, [{ op: "delete_page", id: op.id }], true);
      d.slides.delete(op.id);
      return;
    }
    case "move_slide":
      return moveSlide(d, op.id, op.afterId);
    case "set_slide_meta": {
      const m = mustSlide(d, op.id);
      const next: SlideMeta = { ...m, transition: { ...m.transition } };
      if (op.notes !== undefined) next.notes = op.notes;
      if (op.transition !== undefined) next.transition = { kind: op.transition.kind, ms: op.transition.kind === "none" ? 0 : op.transition.ms ?? 300 };
      if (op.bg !== undefined && op.bg !== m.bg) {
        next.bg = op.bg;
        d.slides.set(op.id, next);
        setBg(d, op.id, op.bg);
      }
      d.slides.set(op.id, next);
      return;
    }
    case "apply_layout":
      return applyLayout(d, op, o.gen);
    case "set_deck":
      return setDeck(d, op);
    case "generate_outline": {
      const existing = sortedPages(d.scene).map((p) => p.id);
      let after: string | null | undefined = undefined;
      op.outline.forEach((it, i) => {
        const id = o.gen("pg");
        addSlide(d, { op: "add_slide", id, afterId: after, layout: it.layout ?? (i === 0 && op.replace ? "title" : "title_content"), title: it.title, subtitle: it.subtitle, bullets: it.bullets, notes: it.notes }, o.gen);
        after = id;
      });
      if (op.replace) {
        for (const id of existing) {
          runScene(d, [{ op: "delete_page", id }], true);
          d.slides.delete(id);
        }
      }
      return;
    }
    case "scene": {
      const bad = op.ops.find((x) => PAGE_LEVEL.has(x.op));
      if (bad && !o.internal) fail("BAD_OPS", `scene 内不能使用 ${bad.op}`);
      return runScene(d, op.ops, o.force);
    }
    case "patch_deck": {
      if (!o.internal) fail("BAD_OPS", "patch_deck 仅供撤销 / 重做内部使用");
      if (op.deck) d.deck = { ...op.deck };
      if (op.scene) runScene(d, op.scene, true);
      for (const [id, m] of Object.entries(op.slides ?? {})) {
        if (m === null) d.slides.delete(id);
        else d.slides.set(id, { ...m, transition: { ...m.transition } });
      }
      return;
    }
    default:
      fail("BAD_OPS", `unknown op ${JSON.stringify((op as { op?: unknown }).op)}`);
  }
}

/** Structural invariants every applied deck must keep. */
export function deckStructureProblem(d: SlideDeck): string | null {
  if (d.scene.pages.size === 0) return "至少需要一页幻灯片";
  if (d.scene.pages.size > SLIDE_LIMITS.maxSlides) return `最多 ${SLIDE_LIMITS.maxSlides} 页`;
  const size = deckSize(d.deck.aspect);
  for (const pageId of d.scene.pages.keys()) {
    if (!d.slides.has(pageId)) return `幻灯片 ${pageId} 缺少元数据`;
    const top = childrenOf(d.scene, pageId);
    if (top.length !== 1) return `幻灯片 ${pageId} 的元素必须位于幻灯片画布内`;
    const f = slideFrameOf(d, pageId);
    if (!f || f.x !== 0 || f.y !== 0 || f.w !== size.w || f.h !== size.h || f.rotation !== 0 || f.preset !== size.preset) return `幻灯片 ${pageId} 的画布不能被移动、缩放或删除`;
  }
  for (const id of d.slides.keys()) if (!d.scene.pages.has(id)) return `元数据 ${id} 没有对应页面`;
  return null;
}

export function applySlideOps(deck: SlideDeck, ops: readonly SlideOp[], opts: SlideApplyOptions = {}): SlideApplyResult {
  const d = cloneDeck(deck);
  const base = opts.newId ?? ((p: "pg" | "nd") => slideId(p));
  // generated ids never collide with entities that already exist in the working deck
  const gen = (p: "pg" | "nd") => {
    for (let i = 0; i < 10_000; i++) {
      const id = base(p);
      if (!d.scene.pages.has(id) && !d.scene.nodes.has(id)) return id;
    }
    return slideId(p);
  };
  const o = { force: Boolean(opts.force), internal: Boolean(opts.internal), gen };
  for (let i = 0; i < ops.length; i++) {
    try {
      applyOne(d, ops[i]!, o);
    } catch (e) {
      if (e instanceof SlideOpError) return { ok: false, code: e.code, reason: e.message, index: i };
      throw e;
    }
  }
  const problem = deckStructureProblem(d);
  if (problem) return { ok: false, code: "STRUCTURE", reason: problem, index: ops.length - 1 };
  if (serializeDeck(d).length > SLIDE_LIMITS.maxDeckBytes) return { ok: false, code: "LIMIT", reason: `演示文稿超过 ${SLIDE_LIMITS.maxDeckBytes} 字节上限`, index: ops.length - 1 };
  return { ok: true, deck: d };
}

/** The ops that turn deck a into deck b (exact; one internal `patch_deck`). */
export function diffDecks(a: SlideDeck, b: SlideDeck): SlideOp[] {
  const slides: Record<string, SlideMeta | null> = {};
  for (const [id, m] of b.slides) if (entityJson(a.slides.get(id)) !== entityJson(m)) slides[id] = m;
  for (const id of a.slides.keys()) if (!b.slides.has(id)) slides[id] = null;
  const scene = diffScenes(a.scene, b.scene);
  const deckChanged = a.deck.aspect !== b.deck.aspect || a.deck.theme !== b.deck.theme;
  if (!scene.length && !Object.keys(slides).length && !deckChanged) return [];
  return [{ op: "patch_deck", ...(deckChanged ? { deck: { ...b.deck } } : {}), ...(scene.length ? { scene } : {}), ...(Object.keys(slides).length ? { slides } : {}) }];
}

/** Ops that undo `ops` applied to `before` (for the command stack). */
export function invertSlideOps(before: SlideDeck, ops: readonly SlideOp[], opts: SlideApplyOptions = {}): SlideOp[] {
  const r = applySlideOps(before, ops, { ...opts, force: true, internal: true });
  if (!r.ok) return [];
  return diffDecks(r.deck, before);
}

/** Page id ↔ node id lookups for UI / review grouping. */
export function slideOfNode(deck: SlideDeck, nodeId: string): string | null {
  let cur = deck.scene.nodes.get(nodeId);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (deck.scene.pages.has(cur.parentId)) return cur.parentId;
    cur = deck.scene.nodes.get(cur.parentId);
  }
  return null;
}


/**
 * Apply + exact undo / redo pair for the command stack: `forward` and `inverse` are concrete `patch_deck` ops (generated
 * ids already resolved), so redo after undo reproduces the same deck byte for byte.
 */
export function applySlideOpsUndoable(
  deck: SlideDeck,
  ops: readonly SlideOp[],
  opts: SlideApplyOptions = {},
): { ok: true; deck: SlideDeck; forward: SlideOp[]; inverse: SlideOp[] } | { ok: false; code: SlideApplyCode; reason: string; index: number } {
  const r = applySlideOps(deck, ops, opts);
  if (!r.ok) return r;
  return { ok: true, deck: r.deck, forward: diffDecks(deck, r.deck), inverse: diffDecks(r.deck, deck) };
}
