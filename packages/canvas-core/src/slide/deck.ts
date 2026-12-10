/**
 * Track 6 · slide deck model on top of the canvas-core scene graph.
 *
 * A deck is a design scene in which every page is one slide holding exactly ONE top-level artboard (`slide-16x9` /
 * `slide-4x3` frame at 0,0) — the slide canvas — plus the presentation metadata canvas-core itself does not model
 * (layout, speaker notes, transition, background) and the deck settings (aspect ratio, mono theme).
 *
 * The body (`DocItem.content`) is canonical JSONL, one entity per line:
 *
 *   {"v":1,"kind":"3pace-slide","deck":{"aspect":"16:9","theme":"mono-light"}}
 *   {"t":"slide","id":"pg_a","layout":"title","notes":"…","transition":{"kind":"fade","ms":300},"bg":"paper"}
 *   {"t":"page","id":"pg_a",…}                ← verbatim canvas-core entity lines (serializeScene)
 *   {"t":"node",…} …
 *   {"t":"asset",…} …
 *   {"t":"end"}
 *
 * Slide metadata lives in the envelope (`slide` lines), never inside the scene: canvas-core validators rebuild
 * entities from a whitelist, so extra page keys would silently vanish — the design format stays untouched.
 */
import { compareZ, keyBetween } from "../model/fractional-index.ts";
import { PAGE_ID_RE } from "../model/ids.ts";
import { childrenOf, sortedPages } from "../model/tree.ts";
import type { DesignScene, FrameNode, FramePreset, Hex } from "../model/types.ts";
import { DESIGN_HEADER_PREFIX, parseScene, serializeScene, designEntityKey } from "../serialize/canonical.ts";

export type SlideAspect = "16:9" | "4:3";
export type SlideTheme = "mono-light" | "mono-dark";
export type SlideLayout = "title" | "title_content" | "two_col" | "image_text" | "data" | "summary" | "blank";
export type SlideTransitionKind = "none" | "fade" | "push" | "dissolve";
export type SlideBg = "paper" | "ink" | "subtle";

export const SLIDE_ASPECTS: readonly SlideAspect[] = ["16:9", "4:3"];
export const SLIDE_THEMES: readonly SlideTheme[] = ["mono-light", "mono-dark"];
export const SLIDE_LAYOUTS: readonly SlideLayout[] = ["title", "title_content", "two_col", "image_text", "data", "summary", "blank"];
export const SLIDE_TRANSITIONS: readonly SlideTransitionKind[] = ["none", "fade", "push", "dissolve"];
export const SLIDE_BGS: readonly SlideBg[] = ["paper", "ink", "subtle"];

export const SLIDE_LIMITS = {
  maxSlides: 200,
  maxNotesChars: 20_000,
  /** serialized canonical JSONL */
  maxDeckBytes: 8 * 1024 * 1024,
  /** JSON nesting depth of one line */
  maxDepth: 32,
  /** one number token (digits / sign / exponent) */
  maxNumberChars: 32,
  maxOps: 100,
  maxTransitionMs: 2000,
  maxRefChars: 200,
  maxOutline: 200,
} as const;

export interface SlideTransition {
  kind: SlideTransitionKind;
  ms: number;
}

export interface SlideMeta {
  /** = the page id */
  id: string;
  layout: SlideLayout;
  notes: string;
  transition: SlideTransition;
  bg: SlideBg;
  /** id of the legacy `SlidePage` this slide was migrated from (kept so the projection stays lossless) */
  ref?: string;
}

export interface DeckSettings {
  aspect: SlideAspect;
  theme: SlideTheme;
}

export interface SlideDeck {
  v: 1;
  deck: DeckSettings;
  /** page id → metadata */
  slides: Map<string, SlideMeta>;
  scene: DesignScene;
}

export const SLIDE_HEADER_PREFIX = '{"v":1,"kind":"3pace-slide"';
const END_LINE = '{"t":"end"}';
const DECK_KEY = "deck:main";

/** Slide canvas size per aspect ratio (same height → same type scale on both ratios). */
export function deckSize(aspect: SlideAspect): { w: number; h: number; preset: FramePreset } {
  return aspect === "4:3" ? { w: 1440, h: 1080, preset: "slide-4x3" } : { w: 1920, h: 1080, preset: "slide-16x9" };
}

/** Mono palette — neutral greys only (no brand / Apple blue anywhere). */
export const SLIDE_PALETTE: Record<SlideTheme, { paper: Hex; ink: Hex; subtle: Hex; text: Hex; muted: Hex; inverse: Hex }> = {
  "mono-light": { paper: "#ffffff", ink: "#0d0d0d", subtle: "#f4f4f4", text: "#0d0d0d", muted: "#6b6b6b", inverse: "#ffffff" },
  "mono-dark": { paper: "#121212", ink: "#f2f2f2", subtle: "#1c1c1c", text: "#f2f2f2", muted: "#939393", inverse: "#121212" },
};

export function bgColor(theme: SlideTheme, bg: SlideBg): Hex {
  return SLIDE_PALETTE[theme][bg];
}
/** Text colour readable on the given background. */
export function textColor(theme: SlideTheme, bg: SlideBg): Hex {
  const p = SLIDE_PALETTE[theme];
  return bg === "ink" ? p.inverse : p.text;
}

export function defaultSlideMeta(id: string, layout: SlideLayout = "title_content"): SlideMeta {
  return { id, layout, notes: "", transition: { kind: "none", ms: 0 }, bg: "paper" };
}

export function isSlideContent(text: string | null | undefined): boolean {
  return typeof text === "string" && text.trimStart().startsWith(SLIDE_HEADER_PREFIX);
}

/* ------------------------------------------------------------------ */
/* lexical scan (before JSON.parse)                                     */
/* ------------------------------------------------------------------ */

export type JsonScanProblem = { code: "DEPTH" | "NUMBER" | "DUPLICATE_KEY" | "SYNTAX"; reason: string };

/**
 * Lexical check of one JSON text BEFORE `JSON.parse`: nesting depth (no recursion blow-up), number tokens that would
 * lose precision / overflow (`1e400`, 40-digit integers), and duplicate keys in one object (JSON.parse keeps the last
 * one silently). Linear, no recursion.
 */
export function scanJsonText(text: string, opts: { maxDepth?: number; maxNumberChars?: number } = {}): JsonScanProblem | null {
  const maxDepth = opts.maxDepth ?? SLIDE_LIMITS.maxDepth;
  const maxNum = opts.maxNumberChars ?? SLIDE_LIMITS.maxNumberChars;
  // stack of key sets (objects) / null (arrays)
  const stack: Array<Set<string> | null> = [];
  const expectKey: boolean[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      let out = "";
      while (j < n && text[j] !== '"') {
        if (text[j] === "\\") {
          out += text.slice(j, j + 2);
          j += 2;
        } else out += text[j++];
      }
      if (j >= n) return { code: "SYNTAX", reason: "未闭合的字符串" };
      const top = stack.length ? stack[stack.length - 1] : undefined;
      if (top && expectKey[expectKey.length - 1]) {
        if (top.has(out)) return { code: "DUPLICATE_KEY", reason: `重复的键 ${JSON.stringify(out).slice(0, 80)}` };
        top.add(out);
        expectKey[expectKey.length - 1] = false;
      }
      i = j + 1;
      continue;
    }
    if (c === "{" || c === "[") {
      stack.push(c === "{" ? new Set() : null);
      expectKey.push(c === "{");
      if (stack.length > maxDepth) return { code: "DEPTH", reason: `JSON 嵌套超过 ${maxDepth} 层` };
      i++;
      continue;
    }
    if (c === "}" || c === "]") {
      stack.pop();
      expectKey.pop();
      i++;
      continue;
    }
    if (c === ",") {
      if (stack.length && stack[stack.length - 1]) expectKey[expectKey.length - 1] = true;
      i++;
      continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      let j = i;
      while (j < n && /[-+0-9.eE]/.test(text[j]!)) j++;
      const tok = text.slice(i, j);
      if (tok.length > maxNum) return { code: "NUMBER", reason: `数字过长：${tok.slice(0, 40)}…` };
      const v = Number(tok);
      if (!Number.isFinite(v)) return { code: "NUMBER", reason: `数字溢出：${tok}` };
      if (/^-?\d+$/.test(tok) && !Number.isSafeInteger(v)) return { code: "NUMBER", reason: `整数超出安全精度：${tok}` };
      const digits = tok.replace(/^-/, "").split(/[eE]/)[0]!.replace(".", "").replace(/^0+/, "");
      if (digits.length > 17) return { code: "NUMBER", reason: `数字精度会丢失：${tok.slice(0, 40)}` };
      i = j;
      continue;
    }
    i++;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* parse / serialize                                                    */
/* ------------------------------------------------------------------ */

export interface DeckReport {
  /** the body is not a slide deck at all */
  notDeck: boolean;
  /** malformed / invalid / duplicate / unknown lines (deck envelope + scene) */
  badLines: number;
  /** canvas-core scene repairs */
  orphans: string[];
  dropped: string[];
  repaired: string[];
  /** slide lines whose page does not exist (dropped) */
  orphanSlides: string[];
  /** pages without a slide line (given default metadata) */
  missingMeta: string[];
  /** pages that do not hold exactly one top-level slide artboard */
  frameless: string[];
  /** slide lines whose unknown keys were dropped */
  strippedKeys: string[];
  /** first problem found (for messages) */
  problems: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const SLIDE_KEYS = new Set(["t", "id", "layout", "notes", "transition", "bg", "ref"]);
const REF_RE = /^[A-Za-z0-9_.:-]{1,200}$/;

export function validateSlideMeta(raw: unknown): { ok: true; meta: SlideMeta; stripped: boolean } | { ok: false; reason: string } {
  if (!isObj(raw)) return { ok: false, reason: "slide 必须是对象" };
  if (typeof raw.id !== "string" || !PAGE_ID_RE.test(raw.id)) return { ok: false, reason: "slide id 必须是 pg_ 开头的页面 id" };
  const layout = raw.layout === undefined ? "title_content" : raw.layout;
  if (!SLIDE_LAYOUTS.includes(layout as SlideLayout)) return { ok: false, reason: `未知版式 ${String(layout).slice(0, 40)}` };
  const notes = raw.notes === undefined ? "" : raw.notes;
  if (typeof notes !== "string") return { ok: false, reason: "notes 必须是字符串" };
  if (notes.length > SLIDE_LIMITS.maxNotesChars) return { ok: false, reason: `演讲者备注超过 ${SLIDE_LIMITS.maxNotesChars} 字` };
  let transition: SlideTransition = { kind: "none", ms: 0 };
  if (raw.transition !== undefined) {
    const t = raw.transition;
    if (!isObj(t) || !SLIDE_TRANSITIONS.includes(t.kind as SlideTransitionKind)) return { ok: false, reason: "transition.kind 无效" };
    const ms = t.ms === undefined ? 300 : t.ms;
    if (typeof ms !== "number" || !Number.isInteger(ms) || ms < 0 || ms > SLIDE_LIMITS.maxTransitionMs) return { ok: false, reason: `transition.ms 必须是 0–${SLIDE_LIMITS.maxTransitionMs} 的整数` };
    if (Object.keys(t).some((k) => k !== "kind" && k !== "ms")) return { ok: false, reason: "transition 含未知字段" };
    transition = { kind: t.kind as SlideTransitionKind, ms: t.kind === "none" ? 0 : ms };
  }
  const bg = raw.bg === undefined ? "paper" : raw.bg;
  if (!SLIDE_BGS.includes(bg as SlideBg)) return { ok: false, reason: "bg 无效" };
  let ref: string | undefined;
  if (raw.ref !== undefined) {
    if (typeof raw.ref !== "string" || !REF_RE.test(raw.ref)) return { ok: false, reason: "ref 无效" };
    ref = raw.ref;
  }
  const stripped = Object.keys(raw).some((k) => !SLIDE_KEYS.has(k));
  return { ok: true, meta: { id: raw.id, layout: layout as SlideLayout, notes, transition, bg: bg as SlideBg, ...(ref ? { ref } : {}) }, stripped };
}

function validateDeckSettings(raw: unknown): DeckSettings | null {
  if (!isObj(raw)) return null;
  const aspect = raw.aspect ?? "16:9";
  const theme = raw.theme ?? "mono-light";
  if (!SLIDE_ASPECTS.includes(aspect as SlideAspect) || !SLIDE_THEMES.includes(theme as SlideTheme)) return null;
  if (Object.keys(raw).some((k) => k !== "aspect" && k !== "theme")) return null;
  return { aspect: aspect as SlideAspect, theme: theme as SlideTheme };
}

export function slideLine(m: SlideMeta): string {
  const o: Record<string, unknown> = { t: "slide", id: m.id, layout: m.layout, notes: m.notes, transition: { kind: m.transition.kind, ms: m.transition.ms }, bg: m.bg };
  if (m.ref) o.ref = m.ref;
  return JSON.stringify(o);
}
export function deckHeaderLine(d: DeckSettings): string {
  return JSON.stringify({ v: 1, kind: "3pace-slide", deck: { aspect: d.aspect, theme: d.theme } });
}

/** The single top-level slide artboard of a page (null when the page has none / several). */
export function slideFrameOf(deck: SlideDeck, pageId: string): FrameNode | null {
  const top = childrenOf(deck.scene, pageId);
  if (top.length !== 1) return null;
  const f = top[0]!;
  return f.type === "frame" && (f.preset === "slide-16x9" || f.preset === "slide-4x3") ? f : null;
}

/** Page ids in presentation order. */
export function slideOrder(deck: SlideDeck): string[] {
  return sortedPages(deck.scene).map((p) => p.id);
}

/**
 * Tolerant parse: never throws. Non-deck bodies give an empty single-slide deck with `notDeck`. Unknown / malformed
 * lines are skipped and counted; slide lines whose page is gone are dropped; pages without a slide line get default
 * metadata. Every such repair is reported, so `checkDeckIntegrity` can refuse writes that would lose anything.
 */
export function parseDeck(text: string): { deck: SlideDeck; report: DeckReport } {
  const report: DeckReport = { notDeck: false, badLines: 0, orphans: [], dropped: [], repaired: [], orphanSlides: [], missingMeta: [], frameless: [], strippedKeys: [], problems: [] };
  const body = typeof text === "string" ? text : "";
  if (!isSlideContent(body)) {
    report.notDeck = true;
    return { deck: emptyDeck(), report };
  }
  const bad = (why: string) => {
    report.badLines++;
    if (report.problems.length < 8) report.problems.push(why);
  };
  if (body.length > SLIDE_LIMITS.maxDeckBytes) bad(`正文超过 ${SLIDE_LIMITS.maxDeckBytes} 字节`);
  let settings: DeckSettings | null = null;
  const metas = new Map<string, SlideMeta>();
  const sceneLines: string[] = [];
  const lines = body.split("\n");
  for (let li = 0; li < lines.length; li++) {
    const l = lines[li]!.trim();
    if (!l || l === END_LINE) continue;
    const scan = scanJsonText(l);
    if (scan) {
      bad(`第 ${li + 1} 行：${scan.reason}`);
      continue;
    }
    let obj: unknown;
    try {
      obj = JSON.parse(l);
    } catch {
      bad(`第 ${li + 1} 行不是 JSON`);
      continue;
    }
    if (!isObj(obj)) {
      bad(`第 ${li + 1} 行不是对象`);
      continue;
    }
    if (obj.t === undefined && obj.kind === "3pace-slide") {
      const s = obj.v === 1 && Object.keys(obj).every((k) => k === "v" || k === "kind" || k === "deck") ? validateDeckSettings(obj.deck) : null;
      if (!s || settings) bad(`第 ${li + 1} 行：演示文稿头无效或重复`);
      else settings = s;
      continue;
    }
    if (obj.t === "slide") {
      const v = validateSlideMeta(obj);
      if (!v.ok) {
        bad(`第 ${li + 1} 行：${v.reason}`);
        continue;
      }
      if (metas.has(v.meta.id)) {
        bad(`第 ${li + 1} 行：重复的 slide ${v.meta.id}`);
        continue;
      }
      if (v.stripped) report.strippedKeys.push(v.meta.id);
      metas.set(v.meta.id, v.meta);
      continue;
    }
    if (obj.t === "page" || obj.t === "node" || obj.t === "asset") {
      sceneLines.push(l);
      continue;
    }
    bad(`第 ${li + 1} 行：未知实体 ${String(obj.t).slice(0, 20)}`);
  }
  if (!settings) {
    settings = { aspect: "16:9", theme: "mono-light" };
  }
  const designText = [`${DESIGN_HEADER_PREFIX},"mode":"design","meta":{}}`, ...sceneLines, END_LINE].join("\n");
  const { scene, report: sr } = parseScene(designText);
  report.badLines += sr.badLines;
  if (sr.badLines && report.problems.length < 8) report.problems.push(`${sr.badLines} 个画布实体无效`);
  report.orphans.push(...sr.orphans);
  report.dropped.push(...sr.dropped);
  report.repaired.push(...sr.repaired);
  const hadPages = sceneLines.some((l) => l.startsWith('{"t":"page"'));
  if (!hadPages) {
    // parseScene invents pg_main; a deck without a single page line is broken
    report.frameless.push(...scene.pages.keys());
  }
  for (const id of [...metas.keys()]) {
    if (!scene.pages.has(id)) {
      metas.delete(id);
      report.orphanSlides.push(id);
    }
  }
  for (const id of scene.pages.keys()) {
    if (!metas.has(id)) {
      metas.set(id, defaultSlideMeta(id));
      report.missingMeta.push(id);
    }
  }
  const deck: SlideDeck = { v: 1, deck: settings, slides: metas, scene };
  if (scene.pages.size > SLIDE_LIMITS.maxSlides) bad(`超过 ${SLIDE_LIMITS.maxSlides} 页`);
  for (const id of scene.pages.keys()) {
    const f = slideFrameOf(deck, id);
    const size = deckSize(settings.aspect);
    if (!f || f.x !== 0 || f.y !== 0 || f.w !== size.w || f.h !== size.h || f.preset !== size.preset) {
      if (!report.frameless.includes(id)) report.frameless.push(id);
    }
  }
  return { deck, report };
}

export function serializeDeck(deck: SlideDeck): string {
  const scene = serializeScene(deck.scene).split("\n");
  const out: string[] = [deckHeaderLine(deck.deck)];
  // drop the design header (first) and end line (last); prefix each page with its slide line
  for (let i = 1; i < scene.length - 1; i++) {
    const l = scene[i]!;
    if (l.startsWith('{"t":"page"')) {
      const id = /"id":"([^"]+)"/.exec(l)?.[1];
      const m = id ? deck.slides.get(id) : undefined;
      if (m) out.push(slideLine(m));
    }
    out.push(l);
  }
  out.push(END_LINE);
  return out.join("\n");
}

/** Entity key of one canonical deck line: `deck:main` / `slide:<id>` / `page:` / `node:` / `asset:`; null otherwise. */
export function deckEntityKey(text: string): string | null {
  const l = text.trim();
  if (l.startsWith(SLIDE_HEADER_PREFIX)) return DECK_KEY;
  const m = /^\{"t":"slide","id":"([A-Za-z0-9_-]{1,64})"/.exec(l);
  if (m) return `slide:${m[1]}`;
  return designEntityKey(l);
}

export function slideEntityLineKeys(text: string): Array<string | null> {
  return text.split("\n").map(deckEntityKey);
}

export type DeckIntegrity = { ok: true } | { ok: false; code: "NOT_DECK" | "BAD_LINE" | "DANGLING_REF" | "NOT_CANONICAL" | "LIMIT"; reason: string; ids: string[] };

/**
 * Strict integrity for writes: the body must be a deck the loader reads back WITHOUT any repair (no skipped line, no
 * dropped / re-homed entity, no stripped key, every page with exactly one slide artboard and its metadata), inside the
 * limits — and, with `canonical`, byte-identical to its own canonical form (nothing the loader would rewrite).
 */
export function checkDeckIntegrity(text: string, opts: { canonical?: boolean } = {}): DeckIntegrity {
  if (!isSlideContent(text)) return { ok: false, code: "NOT_DECK", reason: "正文不是 3pace 幻灯片格式", ids: [] };
  if (text.length > SLIDE_LIMITS.maxDeckBytes) return { ok: false, code: "LIMIT", reason: `正文超过 ${SLIDE_LIMITS.maxDeckBytes} 字节`, ids: [] };
  const { deck, report } = parseDeck(text);
  if (report.badLines > 0) return { ok: false, code: "BAD_LINE", reason: report.problems[0] ?? `${report.badLines} 行无法解析`, ids: [] };
  const ids = [...new Set([...report.orphans, ...report.dropped, ...report.repaired, ...report.orphanSlides, ...report.missingMeta, ...report.frameless, ...report.strippedKeys])];
  if (ids.length) return { ok: false, code: "DANGLING_REF", reason: `幻灯片结构不完整：${ids.slice(0, 8).join(", ")}`, ids };
  if (opts.canonical) {
    const canon = serializeDeck(deck);
    if (canon !== text.replace(/\r\n/g, "\n").replace(/\n+$/, "")) return { ok: false, code: "NOT_CANONICAL", reason: "正文不是规范格式（含会被加载器改写的内容）", ids: [] };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* construction                                                         */
/* ------------------------------------------------------------------ */

let seq = 0;
/** Deterministic-enough id from a base (pg_/nd_) for generated entities. */
export function slideId(prefix: "pg" | "nd", hint?: string): string {
  seq = (seq + 1) % 1_000_000;
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${(hint ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 16)}${Date.now().toString(36)}${seq.toString(36)}${rnd}`.slice(0, 43);
}

export function slideFrameNode(deck: DeckSettings, pageId: string, frameId: string, bg: SlideBg = "paper"): FrameNode {
  const size = deckSize(deck.aspect);
  return {
    id: frameId,
    type: "frame",
    parentId: pageId,
    z: "V",
    name: "Slide",
    x: 0,
    y: 0,
    w: size.w,
    h: size.h,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    fills: [{ type: "solid", color: bgColor(deck.theme, bg), alpha: 1 }],
    clip: true,
    radius: [0, 0, 0, 0],
    preset: size.preset,
  };
}

/** A new deck: one blank title slide. */
export function emptyDeck(settings: Partial<DeckSettings> = {}, pageId = "pg_s1", frameId = "nd_s1"): SlideDeck {
  const deck: DeckSettings = { aspect: settings.aspect ?? "16:9", theme: settings.theme ?? "mono-light" };
  const scene: DesignScene = { v: 1, mode: "design", meta: {}, pages: new Map([[pageId, { id: pageId, name: "Slide 1", z: "V" }]]), nodes: new Map(), assets: new Map() };
  const f = slideFrameNode(deck, pageId, frameId);
  scene.nodes.set(f.id, f);
  return { v: 1, deck, slides: new Map([[pageId, defaultSlideMeta(pageId, "blank")]]), scene };
}

/** z key after the last page. */
export function nextPageZ(scene: DesignScene, afterId?: string | null): string {
  const pages = [...scene.pages.values()].sort(compareZ);
  if (afterId === null) return keyBetween(null, pages[0]?.z ?? null);
  const idx = afterId === undefined ? pages.length - 1 : pages.findIndex((p) => p.id === afterId);
  const a = idx >= 0 ? pages[idx]!.z : null;
  const b = idx >= 0 ? pages[idx + 1]?.z ?? null : pages[0]?.z ?? null;
  return keyBetween(a, b);
}

export function cloneDeck(d: SlideDeck): SlideDeck {
  return {
    v: 1,
    deck: { ...d.deck },
    slides: new Map([...d.slides].map(([k, v]) => [k, { ...v, transition: { ...v.transition } }])),
    scene: { v: 1, mode: d.scene.mode, meta: { ...d.scene.meta }, pages: new Map(d.scene.pages), nodes: new Map(d.scene.nodes), assets: new Map(d.scene.assets) },
  };
}
