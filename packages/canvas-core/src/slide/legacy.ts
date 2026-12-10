/**
 * Lossless migration of the pre-Track-6 slide formats (`slideSource.ts`): `doc.slides` (SlidePage[]), the
 * `<section class="tp-slide">` HTML the old editor wrote, a JSON SlidePage[] body, Markdown split by `---`, and any
 * other HTML / text (kept verbatim as a `legacy:html` text node — never dropped). Plus the reverse projection
 * `deckToLegacySlides` the server stores in `doc.slides` (search, P2P peers, old clients, text export).
 * DOM-free: runs on the server and in the desktop.
 */
import { ATTACHMENT_ID_RE } from "../model/ids.ts";
import { DESIGN_LIMITS } from "../model/limits.ts";
import { childrenOf, sortedPages } from "../model/tree.ts";
import type { AssetMime, TextNode } from "../model/types.ts";
import type { DesignOp } from "../ops/schema.ts";
import { SLIDE_LIMITS, checkDeckIntegrity, emptyDeck, isSlideContent, parseDeck, serializeDeck, slideFrameOf, slideOrder, type SlideDeck, type SlideLayout } from "./deck.ts";
import { placeholderRole } from "./layouts.ts";
import { applySlideOps, type SlideOp } from "./ops.ts";

/** Structural twin of `@3pace/shared` SlidePage (canvas-core does not depend on shared). */
export interface LegacySlidePage {
  id: string;
  title: string;
  subtitle?: string;
  bullets: string[];
  notes?: string;
  /** every other text of a legacy `<section>` (extra paragraphs, second headings, tables, text between sections) */
  extra?: string;
  /** `<img>` / Markdown images of the slide (attachment images migrate as image nodes; others are a reported loss) */
  images?: LegacyImage[];
}

/** An image of a legacy slide body. */
export interface LegacyImage {
  src: string;
  alt: string;
  w?: number;
  h?: number;
  /** a responsive `srcset` candidate: kept as a hidden image node next to the visible one */
  hidden?: boolean;
}

const ATT_SRC_RE = /^\/api\/attachments\/([A-Za-z0-9_.-]{1,200})\/([^/?#]{1,200})$/;
const MIME_OF_EXT: Record<string, AssetMime> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp", avif: "image/avif", svg: "image/svg+xml" };

/** A legacy image that can live in the deck: a same-origin attachment URL with a known bitmap type. */
export function legacyAttachmentImage(src: string): { attachmentId: string; name: string; mime: AssetMime } | null {
  const m = ATT_SRC_RE.exec(src.trim());
  if (!m || !ATTACHMENT_ID_RE.test(m[1]!)) return null;
  let name: string;
  try {
    name = decodeURIComponent(m[2]!);
  } catch {
    return null;
  }
  const mime = MIME_OF_EXT[(/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? "").toLowerCase()];
  return mime ? { attachmentId: m[1]!, name: name.slice(0, 200), mime } : null;
}

const positiveInt = (v: string | undefined) => {
  const n = v === undefined ? NaN : Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 && n <= 100_000 ? n : undefined;
};

/** URLs of a `srcset` value (`url 1x, url 2x` / `url 480w`). */
const srcsetUrls = (v: string | undefined) =>
  (v ?? "")
    .split(/,(?=\s*\S)/)
    .map((c) => c.trim().split(/\s+/))
    .filter((p) => p[0])
    .map((p) => ({ url: p[0]!, descriptor: p.slice(1).join(" ") }));

/** HTML comments are invisible in the old editor; they are never parsed as slide content (see `legacyToDeck`). */
const stripComments = (html: string) => html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");

/** `<img>` tags of an HTML fragment (src / alt / width / height) + every other `srcset` candidate (hidden). */
function htmlImages(html: string): LegacyImage[] {
  return [...stripComments(html).matchAll(/<img\b[^>]*>/gi)].flatMap((m) => {
    const tag = m[0];
    const w = positiveInt(attrOf(tag, "width"));
    const h = positiveInt(attrOf(tag, "height"));
    const src = attrOf(tag, "src") ?? "";
    const alt = (attrOf(tag, "alt") ?? "").trim();
    const main: LegacyImage[] = src || !attrOf(tag, "srcset") ? [{ src, alt, ...(w ? { w } : {}), ...(h ? { h } : {}) }] : [];
    const seen = new Set([src]);
    const candidates = srcsetUrls(attrOf(tag, "srcset"))
      .filter((c) => !seen.has(c.url) && (seen.add(c.url), true))
      .map((c, i): LegacyImage => ({ src: c.url, alt: `${alt || "图片"}（srcset ${c.descriptor || i + 1}）`, ...(w ? { w } : {}), ...(h ? { h } : {}), hidden: main.length > 0 || i > 0 }));
    return [...main, ...candidates];
  });
}

/** Embedded media the deck cannot hold (inline svg, video, audio, iframe, object, embed, canvas, CSS images). */
function htmlUnsupportedMedia(raw: string): string[] {
  const html = stripComments(raw);
  const out = [...html.matchAll(/<(svg|video|audio|iframe|object|embed|canvas|picture|source|track|math)\b/gi)].map((m) => m[1]!.toLowerCase());
  // CSS images only count inside markup (style attributes / <style> blocks), not in prose that says "url("
  const markup = [...html.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>|<[A-Za-z][^>]*>/gi)].map((m) => m[0]).join("\n");
  for (const m of markup.matchAll(/url\(\s*['"]?[^'")\s]+/gi)) out.push(`css ${m[0].slice(0, 40)}`);
  return out;
}

const MD_IMG_RE = /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const mdImages = (md: string): LegacyImage[] => [...md.matchAll(MD_IMG_RE)].map((m) => ({ src: m[2]!, alt: m[1]!.trim() }));

export type LegacySource = "deck" | "slides" | "html" | "json" | "markdown" | "raw" | "empty";

/**
 * Result of a legacy → deck migration. `losses` lists everything the deck model cannot carry (too many slides,
 * over-long speaker notes, a body over the deck size limit, any legacy text missing from the deck). A non-empty
 * list means the migration is a PREVIEW only: callers must keep the original and refuse a lossy save.
 */
export interface LegacyMigration {
  deck: SlideDeck;
  source: LegacySource;
  losses: string[];
}

const decodeEntities = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Math.min(0x10ffff, Number(d))))
    .replace(/&amp;/g, "&");
/** `<a href="X">T</a>` → `T (X)`: a link's target survives as text next to its label. */
const linkify = (s: string) =>
  s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_m, attrs: string, inner: string) => {
    const href = attrOf(` ${attrs}`, "href")?.trim();
    const label = decodeEntities(inner.replace(/<[^>]*>/g, "")).trim();
    return href && href !== label ? `${inner} (${href.replace(/[<>]/g, "")})` : inner;
  });
const stripTags = (s: string) => decodeEntities(linkify(stripComments(s)).replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|h[1-6]|li|tr|td|th|blockquote|section|footer|header|pre)>/gi, (m) => `${m}\n`).replace(/<[^>]*>/g, ""));
/** Non-blank trimmed text lines of an HTML fragment. */
const htmlLines = (html: string) =>
  stripTags(html)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

function attrOf(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? decodeEntities(m[2] ?? m[3] ?? "") : undefined;
}

function joinExtra(...parts: Array<string | undefined>): string | undefined {
  const t = parts.filter((x) => x && x.trim()).join("\n");
  return t ? t : undefined;
}

/**
 * DOM-free reader of the `<section>` HTML the legacy editor wrote (`slideContent`). Same mapping as the old
 * DOMParser version: h1/h2 → title, `.subtitle` (else first p) → subtitle, li → bullets, data-id / data-notes.
 * Nothing else is dropped: any other text of a section — and text before / between / after sections — is kept in
 * `extra` of the nearest slide.
 */
/** Pages whose title the parser made up (an empty `<section>` / title-less Markdown chunk): not legacy content. */
const PLACEHOLDER_TITLE = new WeakSet<LegacySlidePage>();
/** Pages whose id the parser generated (`sl-N` / `md-N` for a section / entry without one): never an identity. */
const GENERATED_ID = new WeakSet<LegacySlidePage>();
const hasExplicitId = (p: LegacySlidePage) => !GENERATED_ID.has(p);

export function parseLegacySlideHtml(source: string): LegacySlidePage[] | null {
  if (typeof source !== "string") return null;
  const html = stripComments(source);
  if (!/<section[\s>]/i.test(html)) return null;
  const out: LegacySlidePage[] = [];
  const re = /<section\b([^>]*)>([\s\S]*?)<\/section>/gi;
  let m: RegExpExecArray | null;
  let idx = 0;
  let cursor = 0;
  let before = "";
  let beforeImages: LegacyImage[] = [];
  while ((m = re.exec(html))) {
    const outsideHtml = html.slice(cursor, m.index);
    const outside = htmlLines(outsideHtml).join("\n");
    cursor = m.index + m[0].length;
    if (!out.length) {
      before = outside;
      beforeImages = htmlImages(outsideHtml);
    } else {
      const last = out[out.length - 1]!;
      if (outside) last.extra = joinExtra(last.extra, outside);
      const imgs = htmlImages(outsideHtml);
      if (imgs.length) last.images = [...(last.images ?? []), ...imgs];
    }
    idx++;
    const open = `<section${m[1]}>`;
    let inner = m[2]!;
    const images = htmlImages(inner);
    const h = /<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i.exec(inner);
    if (h) inner = inner.slice(0, h.index) + inner.slice(h.index + h[0].length);
    const sub = /<p\b[^>]*class\s*=\s*["'][^"']*\bsubtitle\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(inner) ?? /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(inner);
    if (sub) inner = inner.slice(0, sub.index) + inner.slice(sub.index + sub[0].length);
    const lis = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((x) => stripTags(x[1]!));
    inner = inner.replace(/<li\b[^>]*>[\s\S]*?<\/li>/gi, "");
    const heading = stripTags(h?.[1] ?? "").trim();
    out.push({
      id: attrOf(open, "data-id") || `sl-${idx}`,
      title: heading || `幻灯片 ${idx}`,
      subtitle: stripTags(sub?.[1] ?? "").trim(),
      bullets: lis.length ? lis : [""],
      notes: attrOf(open, "data-notes") ?? "",
      ...(htmlLines(inner).length ? { extra: htmlLines(inner).join("\n") } : {}),
      ...(images.length ? { images } : {}),
    });
    if (!heading) PLACEHOLDER_TITLE.add(out[out.length - 1]!);
    if (!attrOf(open, "data-id")) GENERATED_ID.add(out[out.length - 1]!);
  }
  if (!out.length) return null;
  const last = out[out.length - 1]!;
  const after = htmlLines(html.slice(cursor)).join("\n");
  if (after) last.extra = joinExtra(last.extra, after);
  const afterImages = htmlImages(html.slice(cursor));
  if (afterImages.length) last.images = [...(last.images ?? []), ...afterImages];
  if (before) out[0]!.extra = joinExtra(before, out[0]!.extra);
  if (beforeImages.length) out[0]!.images = [...beforeImages, ...(out[0]!.images ?? [])];
  return out;
}

function asLegacyPages(v: unknown): LegacySlidePage[] | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const out: LegacySlidePage[] = [];
  for (const [i, x] of v.entries()) {
    if (!x || typeof x !== "object") return null;
    const o = x as Record<string, unknown>;
    if (typeof o.title !== "string") return null;
    const explicit = typeof o.id === "string" && o.id !== "";
    const page: LegacySlidePage = {
      id: explicit ? (o.id as string) : `sl-${i + 1}`,
      title: o.title,
      ...(typeof o.subtitle === "string" ? { subtitle: o.subtitle } : {}),
      bullets: Array.isArray(o.bullets) ? o.bullets.map((b) => String(b)) : [],
      ...(typeof o.notes === "string" ? { notes: o.notes } : {}),
    };
    if (!explicit) GENERATED_ID.add(page);
    out.push(page);
  }
  return out;
}

/** Markdown deck: pages split by a `---` line (same rule as the legacy PDF export); `#` title, `-`/`*` bullets. */
export function parseLegacySlideMarkdown(md: string): LegacySlidePage[] | null {
  const chunks = md.replace(/\r\n/g, "\n").split(/\n-{3,}\n/);
  if (chunks.length < 2 && !/^#\s/m.test(md)) return null;
  return chunks.map((c, i) => {
    const images = [...mdImages(c), ...htmlImages(c)];
    const lines = stripComments(c).replace(MD_IMG_RE, "").replace(/<img\b[^>]*>/gi, "").split("\n");
    let title = "";
    const bullets: string[] = [];
    const rest: string[] = [];
    for (const l of lines) {
      const h = /^#{1,6}\s+(.*)$/.exec(l);
      const b = /^\s*[-*+]\s+(.*)$/.exec(l);
      if (h && !title) title = h[1]!;
      else if (b) bullets.push(b[1]!);
      else if (l.trim()) rest.push(l);
    }
    const real = title || rest.shift() || "";
    const page: LegacySlidePage = { id: `md-${i + 1}`, title: real || `幻灯片 ${i + 1}`, subtitle: rest.join("\n"), bullets, notes: "", ...(images.length ? { images } : {}) };
    if (!real) PLACEHOLDER_TITLE.add(page);
    GENERATED_ID.add(page);
    return page;
  });
}

const LEGACY_ID_RE = /^[A-Za-z0-9_-]{1,37}$/;
/** Stable page id for a legacy slide id (index-based when the legacy id is not id-safe or repeats). */
export function legacyPageId(legacyId: string, index: number, taken: Set<string>): string {
  let id = LEGACY_ID_RE.test(legacyId) ? `pg_${legacyId}` : `pg_s${index + 1}`;
  if (taken.has(id)) id = `pg_s${index + 1}`;
  let n = 0;
  while (taken.has(id)) id = `pg_s${index + 1}_${++n}`;
  taken.add(id);
  return id;
}

const TEXT_MAX = DESIGN_LIMITS.maxTextChars;

/** Split text into node-sized pieces, preferring line boundaries (a single over-long line is hard-split). */
function splitText(s: string, max = TEXT_MAX): string[] {
  if (s.length <= max) return [s];
  const out: string[] = [];
  let cur = "";
  for (const line of s.split("\n")) {
    const pieces = line.length > max ? Array.from({ length: Math.ceil(line.length / max) }, (_, i) => line.slice(i * max, (i + 1) * max)) : [line];
    for (const piece of pieces) {
      if (!cur) cur = piece;
      else if (cur.length + 1 + piece.length <= max) cur += `\n${piece}`;
      else {
        out.push(cur);
        cur = piece;
      }
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Deterministic ids for migration, so the same legacy body always migrates identically. */
function idGen(): (p: "pg" | "nd") => string {
  let n = 0;
  return (p) => `${p}_m${(++n).toString(36)}`;
}

const hasBulletsOf = (p: LegacySlidePage) => p.bullets.length > 0 && !(p.bullets.length === 1 && p.bullets[0] === "");

/**
 * Build a deck from legacy pages: first page → title layout (when it has no bullets), the others → title + content.
 * Text that does not fit a placeholder (over-long title / bullet body, a subtitle on a layout without a subtitle
 * slot, `extra`) becomes free text nodes on the same slide — never dropped. Slides beyond the deck limit and notes
 * beyond the notes limit cannot be carried: `legacyToDeck` reports them as losses.
 */
export function deckFromLegacyPages(pages: readonly LegacySlidePage[]): SlideDeck {
  const kept = pages.slice(0, SLIDE_LIMITS.maxSlides);
  if (!kept.length) return emptyDeck();
  const taken = new Set<string>();
  const gen = idGen();
  const ids = kept.map((p, i) => legacyPageId(p.id, i, taken));
  const layouts: SlideLayout[] = kept.map((p, i) => (i === 0 && !hasBulletsOf(p) ? "title" : "title_content"));
  const ops: SlideOp[] = kept.map((p, i) => {
    const body = hasBulletsOf(p) ? p.bullets : [];
    const subtitle = p.subtitle ?? "";
    return {
      op: "add_slide",
      id: ids[i]!,
      layout: layouts[i]!,
      title: p.title.length <= TEXT_MAX ? p.title : "",
      subtitle: layouts[i] === "title" && subtitle.length <= TEXT_MAX ? subtitle : "",
      bullets: body.join("\n").length <= TEXT_MAX ? body : [],
      notes: (p.notes ?? "").slice(0, SLIDE_LIMITS.maxNotesChars),
    };
  });
  // the seed page is deleted right after the first slide exists, so it never takes one of the deck's slots
  const seed = emptyDeck({}, "pg_mig_seed", "nd_mig_seed");
  const r = applySlideOps(seed, [ops[0]!, { op: "delete_slide", id: "pg_mig_seed" }, ...ops.slice(1)], { newId: gen, force: true });
  if (!r.ok) throw new Error(`legacy slide migration failed: ${r.reason}`);
  const deck = r.deck;
  kept.forEach((p, i) => {
    const id = ids[i]!;
    const m = deck.slides.get(id)!;
    if (p.id !== id.slice(3)) m.ref = p.id.slice(0, 200).replace(/[^A-Za-z0-9_.:-]/g, "_") || undefined;
    if (!m.ref) delete m.ref;
    const free: Array<{ text: string; name: string }> = [];
    if (p.title.length > TEXT_MAX) free.push({ text: p.title, name: "legacy:title" });
    const subtitle = p.subtitle ?? "";
    // title_content has no subtitle slot: keep it as a free text node (never dropped)
    if (subtitle && (layouts[i] !== "title" || subtitle.length > TEXT_MAX)) free.push({ text: subtitle, name: subtitle.length <= TEXT_MAX ? "ph:subtitle" : "legacy:subtitle" });
    const body = hasBulletsOf(p) ? p.bullets.join("\n") : "";
    if (body.length > TEXT_MAX) free.push({ text: body, name: "legacy:body" });
    if (p.extra) free.push({ text: p.extra, name: "legacy:html" });
    if (free.length) addFreeText(deck, id, free, gen);
    if (p.images?.length) addLegacyImages(deck, id, p.images, gen);
  });
  return deck;
}

/**
 * Legacy images of one slide: attachment images become image nodes (+ a shared asset per attachment), named by their
 * alt text; images the deck cannot reference (data: / remote / relative URLs) keep their alt text as a text node and
 * are reported as a loss by `legacyToDeck`.
 */
function addLegacyImages(deck: SlideDeck, pageId: string, images: readonly LegacyImage[], gen: (p: "pg" | "nd") => string) {
  const f = slideFrameOf(deck, pageId)!;
  const ops: DesignOp[] = [];
  const altText: Array<{ text: string; name: string }> = [];
  const assetOf = new Map([...deck.scene.assets.values()].map((a) => [a.attachmentId, a.id]));
  let n = deck.scene.assets.size;
  images.forEach((img, i) => {
    const att = legacyAttachmentImage(img.src);
    if (!att) {
      if (img.alt) altText.push({ text: img.alt, name: "legacy:alt" });
      return;
    }
    let assetId = assetOf.get(att.attachmentId);
    const w0 = img.w ?? 640;
    const h0 = img.h ?? 360;
    if (!assetId) {
      do assetId = `as_m${(++n).toString(36)}`;
      while (deck.scene.assets.has(assetId));
      assetOf.set(att.attachmentId, assetId);
      ops.push({ op: "add_asset", asset: { id: assetId, attachmentId: att.attachmentId, name: att.name, mime: att.mime, w: w0, h: h0 } });
    }
    const k = Math.min(1, (f.w - 240) / w0, (f.h - 240) / h0);
    const w = Math.max(1, Math.round(w0 * k));
    const h = Math.max(1, Math.round(h0 * k));
    ops.push({ op: "create_node", node: { id: gen("nd"), type: "image", parentId: f.id, name: (img.alt || "legacy:img").slice(0, 200), x: Math.min(120 + i * 24, f.w - w), y: Math.min(240 + i * 24, f.h - h), w, h, assetId, ...(img.hidden ? { visible: false } : {}) } });
    if (img.alt.length > 200) altText.push({ text: img.alt, name: "legacy:alt" });
  });
  if (ops.length) {
    const r = applySlideOps(deck, [{ op: "scene", ops }], { newId: gen, force: true });
    if (!r.ok) throw new Error(`legacy slide migration failed: ${r.reason}`);
    deck.scene = r.deck.scene;
    deck.slides = r.deck.slides;
  }
  if (altText.length) addFreeText(deck, pageId, altText, gen);
}

function addFreeText(deck: SlideDeck, pageId: string, items: Array<{ text: string; name: string }>, gen: (p: "pg" | "nd") => string) {
  const f = slideFrameOf(deck, pageId)!;
  const nodes = items.flatMap(({ text, name }) => splitText(text).map((t) => ({ t, name })));
  const r = applySlideOps(
    deck,
    [
      {
        op: "scene",
        ops: nodes.map(({ t, name }, i) => ({
          op: "create_node" as const,
          node: { id: gen("nd"), type: "text", parentId: f.id, name, x: 120, y: Math.min(200 + i * 40, f.h - 80), w: f.w - 240, h: 60, text: t, fontFamily: "Geist", fontSize: 28, fontWeight: 400, lineHeight: 1.4, fills: [{ type: "solid", color: "#6b6b6b", alpha: 1 }] },
        })),
      },
    ],
    { newId: gen, force: true },
  );
  if (!r.ok) throw new Error(`legacy slide migration failed: ${r.reason}`);
  deck.scene = r.deck.scene;
  deck.slides = r.deck.slides;
}

/** Unstructured legacy body (custom HTML / text): one slide, the whole body kept verbatim as `legacy:html` text. */
function deckFromRaw(body: string, title = "旧版幻灯片内容"): SlideDeck {
  const gen = idGen();
  const images = htmlImages(body);
  const deck = deckFromLegacyPages([{ id: "legacy", title, bullets: [], ...(images.length ? { images } : {}) }]);
  const pageId = [...deck.slides.keys()][0]!;
  const f = slideFrameOf(deck, pageId)!;
  const parts = splitText(body);
  const r = applySlideOps(
    deck,
    [
      {
        op: "scene",
        ops: parts.map((t, i) => ({
          op: "create_node" as const,
          node: { id: `nd_raw${(i + 1).toString(36)}`, type: "text", parentId: f.id, name: "legacy:html", x: 120, y: Math.min(260 + i * 4, f.h - 80), w: f.w - 240, h: 700, text: t, fontFamily: "Geist Mono", fontSize: 18, fontWeight: 400, lineHeight: 1.4, fills: [{ type: "solid", color: "#0d0d0d", alpha: 1 }] },
        })),
      },
    ],
    { newId: gen, force: true },
  );
  if (!r.ok) throw new Error(`legacy slide migration failed: ${r.reason}`);
  return r.deck;
}

/** Text of one slide (all text nodes, any depth, + notes) — the corpus a legacy page's text must be found in. */
function slideCorpus(deck: SlideDeck, pageId: string): string {
  const out: string[] = [];
  const walk = (pid: string) => {
    for (const c of childrenOf(deck.scene, pid)) {
      if (c.type === "text") out.push(c.text);
      else if (c.type === "image") out.push(c.name);
      walk(c.id);
    }
  };
  walk(pageId);
  out.push(deck.slides.get(pageId)?.notes ?? "");
  return out.join("\n");
}

/** Every non-blank text unit of a legacy page (title / subtitle / bullet / notes / extra lines / alt text). */
function pageUnits(p: LegacySlidePage, opts: { notes?: boolean; alts?: boolean } = {}): string[] {
  const { notes = true, alts = true } = opts;
  return [PLACEHOLDER_TITLE.has(p) ? "" : p.title, p.subtitle ?? "", ...p.bullets, notes ? (p.notes ?? "") : "", p.extra ?? "", ...(alts ? (p.images ?? []).map((img) => img.alt) : [])].flatMap((t) => t.split("\n")).map((t) => t.trim()).filter(Boolean);
}

/** Attachment ids of the image nodes on one slide (any depth, hidden ones included). */
function slideImageAttachments(deck: SlideDeck, pageId: string): string[] {
  const out: string[] = [];
  const walk = (pid: string) => {
    for (const c of childrenOf(deck.scene, pid)) {
      if (c.type === "image") {
        const a = deck.scene.assets.get(c.assetId);
        if (a) out.push(a.attachmentId);
      }
      walk(c.id);
    }
  };
  walk(pageId);
  return out;
}

/** A legacy page placed on a deck slide: what the per-slide verification checks. */
interface Placement {
  page: LegacySlidePage;
  pageId: string;
}


/** Explicit page ids that occur more than once (generated ids never count): an ambiguous legacy doc. */
function duplicateIdConflict(...lists: ReadonlyArray<readonly LegacySlidePage[]>): string[] {
  const dupes = lists.flatMap((list) => {
    const ids = list.filter(hasExplicitId).map((p) => p.id);
    return ids.filter((id, i) => ids.indexOf(id) !== i);
  });
  return dupes.length ? [`旧稿页面 id 重复（${[...new Set(dupes)].slice(0, 3).join("、")}），无法确定页面对应关系`] : [];
}

/**
 * `doc.slides` (the structure the old editor showed) + a `<section>` body (its source view), merged one to one by
 * the identity of the ORIGINAL `doc.slides` entries (never by indices of an array that grows while merging):
 *   1. explicit ids — an HTML slide with a `data-id` matches only the structured slide with that explicit id
 *      (ids the parser generated, `sl-N` / `md-N`, are never an identity on either side);
 *   2. unique titles — an HTML slide without an id matches the structured slide whose title it shares, when that
 *      title is unique among the structured slides and among the id-less HTML slides; a shared title is ambiguous;
 *   3. id-less HTML slides still unmatched are never paired by position: only by content identity (shared content
 *      with exactly one unclaimed original page) or by elimination (exactly one unmatched HTML slide — explicit-id
 *      ones counted — against exactly one unclaimed original page); any other id-less slide left while an original
 *      page is unclaimed could be that page → unconfirmed (only once every original page is matched is it new);
 *   no id-less match may carry content (notes / bullets / text / alt) that belongs only to another original page;
 *   then the matched slides must keep the order of `doc.slides`. Unmatched HTML slides become their own slides where
 *   they stand; structured slides the HTML lacks stay between their structured neighbours. Duplicate explicit ids,
 *   ambiguous titles and an order conflict are `conflicts` (reported as losses → the save is refused, nothing guessed).
 */
function combineSlidesAndHtml(slides: readonly LegacySlidePage[], html: readonly LegacySlidePage[]): { pages: LegacySlidePage[]; matched: Array<{ html: LegacySlidePage; index: number }>; conflicts: string[] } {
  const conflicts = duplicateIdConflict(slides, html);
  const byId = new Map<string, number>();
  slides.forEach((p, k) => hasExplicitId(p) && !byId.has(p.id) && byId.set(p.id, k));
  const target: number[] = html.map(() => -1);
  const claimed = new Set<number>();
  const claim = (i: number, k: number) => {
    target[i] = k;
    claimed.add(k);
  };

  // 1. explicit ids
  html.forEach((hp, i) => {
    const k = hasExplicitId(hp) ? byId.get(hp.id) : undefined;
    if (k !== undefined && !claimed.has(k)) claim(i, k);
  });

  // 2. unique titles (id-less HTML slides only)
  const titleOf = (p: LegacySlidePage) => (PLACEHOLDER_TITLE.has(p) ? "" : p.title.trim());
  const count = (titles: string[]) => titles.reduce((m, t) => (t ? m.set(t, (m.get(t) ?? 0) + 1) : m), new Map<string, number>());
  const slideTitles = count(slides.map(titleOf));
  const idlessHtml = html.map((hp, i) => ({ hp, i })).filter(({ hp }) => !hasExplicitId(hp));
  const htmlTitles = count(idlessHtml.map(({ hp }) => titleOf(hp)));
  const ambiguous: string[] = [];
  for (const { hp, i } of idlessHtml) {
    const t = titleOf(hp);
    if (!t || !slideTitles.has(t)) continue;
    const k = slides.findIndex((p) => titleOf(p) === t);
    if (slideTitles.get(t)! > 1 || htmlTitles.get(t)! > 1 || claimed.has(k)) ambiguous.push(t);
    else claim(i, k);
  }
  if (ambiguous.length) conflicts.push(`没有页面 id 的 HTML 页与多页同名（${[...new Set(ambiguous)].slice(0, 3).join("、")}），无法确定页面对应关系`);

  // what each original page holds: a text unit seen on exactly one original page identifies that page
  const slideUnits = slides.map((p) => new Set(pageUnits(p)));
  const htmlUnits = html.map((hp) => new Set(pageUnits(hp)));
  const owners = new Map<string, number[]>();
  slideUnits.forEach((units, k) => units.forEach((u) => owners.set(u, [...(owners.get(u) ?? []), k])));
  /** the HTML slide i carries content of another original page than k, or page k's content sits on another HTML slide */
  const contradicts = (i: number, k: number) =>
    [...htmlUnits[i]!].some((u) => !slideUnits[k]!.has(u) && (owners.get(u) ?? []).some((j) => j !== k)) ||
    [...slideUnits[k]!].some((u) => !htmlUnits[i]!.has(u) && (owners.get(u) ?? []).length === 1 && htmlUnits.some((units, m) => m !== i && units.has(u)));
  const shares = (i: number, k: number) => [...htmlUnits[i]!].some((u) => slideUnits[k]!.has(u));
  const unconfirmed: string[] = [];

  // 3. id-less HTML slides still unmatched: never by position — by content identity, or by elimination
  const unclaimedSlides = () => slides.map((_, k) => k).filter((k) => !claimed.has(k));
  const unmatchedHtml = () => html.map((_, i) => i).filter((i) => target[i]! < 0);
  const pending = () => idlessHtml.map(({ i }) => i).filter((i) => target[i]! < 0);
  //  3a. content identity: the slide shares content with exactly one unclaimed original page, contradicting none
  for (const i of pending()) {
    const hits = unclaimedSlides().filter((k) => shares(i, k) && !contradicts(i, k));
    if (hits.length === 1) claim(i, hits[0]!);
    else if (hits.length > 1) unconfirmed.push(`第 ${i + 1} 页`);
  }
  //  3b. elimination: exactly ONE unmatched HTML slide (explicit-id ones included) and ONE unclaimed original page
  const left = pending().filter((i) => !unconfirmed.includes(`第 ${i + 1} 页`));
  if (left.length === 1 && unmatchedHtml().length === 1 && unclaimedSlides().length === 1 && !contradicts(left[0]!, unclaimedSlides()[0]!)) claim(left[0]!, unclaimedSlides()[0]!);
  //  3c. anything id-less still unmatched while an original page is unclaimed could be that page: never guessed
  if (unclaimedSlides().length)
    for (const i of pending()) if (!unconfirmed.includes(`第 ${i + 1} 页`)) unconfirmed.push(`第 ${i + 1} 页`);

  // every id-less match (by title or position) must agree with the content it carries
  idlessHtml.forEach(({ i }) => {
    const k = target[i]!;
    if (k >= 0 && contradicts(i, k) && !unconfirmed.includes(`第 ${i + 1} 页`)) unconfirmed.push(`第 ${i + 1} 页`);
  });
  if (unconfirmed.length) conflicts.push(`没有页面 id 的 HTML 页（${unconfirmed.slice(0, 3).join("、")}）无法确认与 doc.slides 的页面对应关系`);

  const matchedOrder = target.filter((k) => k >= 0);
  if (matchedOrder.some((k, i) => i > 0 && k < matchedOrder[i - 1]!)) conflicts.push("HTML 与 doc.slides 的页序不一致，无法无损合并");

  const pages: LegacySlidePage[] = [];
  const matched: Array<{ html: LegacySlidePage; index: number }> = [];
  if (conflicts.length) {
    // never guessed: every page of both sources kept (unmerged) for the read-only preview; the save is refused
    pages.push(...slides, ...html.filter((_, i) => target[i]! < 0));
    target.forEach((k, i) => k >= 0 && matched.push({ html: html[i]!, index: k }));
    return { pages, matched, conflicts };
  }
  let next = 0; // first original slide not emitted yet
  html.forEach((hp, i) => {
    const k = target[i]!;
    if (k < 0) {
      pages.push(hp);
      return;
    }
    while (next < k) pages.push(slides[next++]!); // structured-only slides before it keep their place
    pages.push(slides[k]!);
    next = k + 1;
    matched.push({ html: hp, index: pages.length - 1 });
  });
  while (next < slides.length) pages.push(slides[next++]!);
  return { pages, matched, conflicts };
}

/** Add to a slide whatever of a matched HTML slide it does not carry yet (text, notes, images). */
function supplementSlide(deck: SlideDeck, pageId: string, hp: LegacySlidePage, gen: (p: "pg" | "nd") => string) {
  const meta = deck.slides.get(pageId)!;
  const hn = (hp.notes ?? "").trim();
  if (hn && !meta.notes.includes(hn)) meta.notes = meta.notes ? `${meta.notes}\n\n${hn}` : hn;
  const corpus = slideCorpus(deck, pageId);
  const missing = pageUnits(hp, { notes: false, alts: false }).filter((u) => !corpus.includes(u));
  if (missing.length) addFreeText(deck, pageId, [{ text: missing.join("\n"), name: "legacy:html" }], gen);
  const have = new Set(slideImageAttachments(deck, pageId));
  const after = slideCorpus(deck, pageId);
  const images = (hp.images ?? []).filter((img) => {
    const att = legacyAttachmentImage(img.src);
    return att ? !have.has(att.attachmentId) : Boolean(img.alt) && !after.includes(img.alt);
  });
  if (images.length) addLegacyImages(deck, pageId, images, gen);
}

/** URL-like attribute values (other than image sources and link targets, handled on their own). */
const URLISH_RE = /^(?:data:|[a-z][a-z0-9+.-]*:|\/|\.{1,2}\/)|\/api\/attachments\//i;
const HANDLED_ATTRS = new Set(["src", "srcset", "href", "alt", "class", "id", "data-id", "data-notes", "style", "width", "height"]);

/** Every reference a legacy body makes, by kind — the inventory the migrated deck must account for. */
function bodyInventory(body: string) {
  const structured = /<[A-Za-z!]/.test(body);
  const clean = stripComments(body);
  const images = structured ? [...htmlImages(body), ...(/!\[/.test(body) ? mdImages(clean) : [])] : mdImages(body);
  const otherUrls: string[] = [];
  for (const m of clean.matchAll(/<[A-Za-z][^>]*>/g)) {
    for (const a of m[0].matchAll(/\s([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
      const name = a[1]!.toLowerCase();
      const value = decodeEntities(a[3] ?? a[4] ?? "").trim();
      if (!HANDLED_ATTRS.has(name) && value && URLISH_RE.test(value)) otherUrls.push(value);
    }
  }
  const hrefs = [...clean.matchAll(/<a\b[^>]*>/gi)].map((m) => attrOf(m[0], "href")?.trim() ?? "").filter(Boolean);
  const comments = [...body.matchAll(/<!--([\s\S]*?)(?:-->|$)/g)].map((m) => m[1]!.trim()).filter(Boolean);
  const attachmentMentions = [...body.matchAll(/\/api\/attachments\/([A-Za-z0-9_.-]{1,200})\//g)].map((m) => m[1]!);
  return { images, unsupported: structured ? htmlUnsupportedMedia(body) : [], otherUrls, hrefs, comments, attachmentMentions };
}

/**
 * What the deck cannot carry of the legacy doc (empty = lossless), checked two ways:
 *   1. per slide — every legacy slide's text, notes and attachment images are on the deck slide it was placed on;
 *   2. per reference — every image source (src / srcset / Markdown), link target, URL-bearing attribute, embedded
 *      medium, HTML comment and attachment mention anywhere in the body is accounted for.
 */
function migrationLosses(doc: { content?: string | null; slides?: readonly LegacySlidePage[] | null }, deck: SlideDeck, counted: readonly LegacySlidePage[], placements: readonly Placement[], verbatim: boolean): string[] {
  const losses: string[] = [];
  if (counted.length > SLIDE_LIMITS.maxSlides) losses.push(`旧稿共 ${counted.length} 页，超过 ${SLIDE_LIMITS.maxSlides} 页上限`);
  const longNotes = placements.filter((p) => (deck.slides.get(p.pageId)?.notes ?? "").length > SLIDE_LIMITS.maxNotesChars || (p.page.notes ?? "").length > SLIDE_LIMITS.maxNotesChars).length;
  if (longNotes) losses.push(`${longNotes} 页演讲者备注超过 ${SLIDE_LIMITS.maxNotesChars} 字上限`);
  const integrity = checkDeckIntegrity(serializeDeck(deck), { canonical: true });
  if (!integrity.ok) losses.push(`迁移后的幻灯片无法保存：${integrity.reason}`);
  if (losses.length) return losses;

  const order = slideOrder(deck);
  const corpusAll = order.map((id) => slideCorpus(deck, id)).join("\n");
  const has = (corpus: string, u: string) => corpus.includes(u) || corpus.replace(/\n/g, "").includes(u.replace(/\n/g, ""));

  // 1. per slide
  let missingText = 0;
  let misplacedImages = 0;
  let example = "";
  for (const { page, pageId } of placements) {
    const corpus = slideCorpus(deck, pageId);
    for (const u of pageUnits(page)) {
      if (!has(corpus, u)) {
        missingText++;
        example ||= u;
      }
    }
    const imgs = new Set(slideImageAttachments(deck, pageId));
    for (const img of page.images ?? []) {
      const att = legacyAttachmentImage(img.src);
      if (att && !imgs.has(att.attachmentId)) misplacedImages++;
    }
  }
  // text of the doc.slides array (when the body was the primary source) and of a verbatim raw body
  for (const u of [...(asLegacyPages(doc.slides) ?? []).flatMap((p) => pageUnits(p))]) {
    if (!has(corpusAll, u)) {
      missingText++;
      example ||= u;
    }
  }
  const body = typeof doc.content === "string" && !isSlideContent(doc.content) ? doc.content : "";
  if (verbatim) {
    for (const u of body.split("\n").map((l) => l.trim()).filter(Boolean)) {
      if (!has(corpusAll, u)) {
        missingText++;
        example ||= u;
      }
    }
  }
  if (missingText) losses.push(`${missingText} 段旧稿文字无法迁移（例如「${example.slice(0, 40)}」）`);
  if (misplacedImages) losses.push(`${misplacedImages} 张附件图片未能迁移到原来所在的页`);

  // 2. per reference
  const inv = bodyInventory(body);
  const deckAttachments = new Set(order.flatMap((id) => slideImageAttachments(deck, id)));
  const badImages = inv.images.filter((img) => !legacyAttachmentImage(img.src)).length;
  if (badImages) losses.push(`${badImages} 张图片无法迁移（内嵌 / 外链 / 相对路径图片需先上传为附件）`);
  const lostAtt = inv.images.map((img) => legacyAttachmentImage(img.src)?.attachmentId).filter((a): a is string => Boolean(a) && !deckAttachments.has(a!));
  if (lostAtt.length) losses.push(`${lostAtt.length} 张附件图片未能迁移（${[...new Set(lostAtt)].slice(0, 3).join("、")}）`);
  if (inv.unsupported.length) losses.push(`${inv.unsupported.length} 个嵌入媒体无法迁移（${[...new Set(inv.unsupported.map((m) => m.split(" ")[0]))].join("、")}）`);
  const lostRefs = [...inv.otherUrls, ...inv.hrefs].filter((u) => !has(corpusAll, u));
  if (lostRefs.length) losses.push(`${lostRefs.length} 个链接 / 资源引用无法迁移（例如 ${lostRefs[0]!.slice(0, 60)}）`);
  if (!verbatim && inv.comments.length) losses.push(`${inv.comments.length} 处 HTML 注释（旧编辑器中不可见）无法迁移`);
  const strayAtt = inv.attachmentMentions.filter((a) => !deckAttachments.has(a) && !corpusAll.includes(`/api/attachments/${a}/`));
  if (strayAtt.length) losses.push(`${new Set(strayAtt).size} 个附件引用无法迁移（${[...new Set(strayAtt)].slice(0, 3).join("、")}）`);
  return losses;
}

/**
 * Deck for any slide doc body, in priority order: deck body → `doc.slides` (+ everything only the `<section>` body
 * has, slide by slide) → `<section>` HTML → JSON SlidePage[] → Markdown → verbatim raw text. Pure and total (never
 * throws); the caller writes the migration (with a checkpoint) only on the first save, and only when `losses` is empty.
 */
export function legacyToDeck(doc: { content?: string | null; slides?: readonly LegacySlidePage[] | null }): LegacyMigration {
  const body = typeof doc.content === "string" ? doc.content : "";
  if (isSlideContent(body)) return { deck: parseDeck(body).deck, source: "deck", losses: [] };
  let source: LegacySource = "empty";
  try {
    const fromSlides = asLegacyPages(doc.slides);
    const html = parseLegacySlideHtml(body);
    const trimmed = body.trim();
    let json: LegacySlidePage[] | null = null;
    if (!html && trimmed.startsWith("[")) {
      try {
        json = asLegacyPages(JSON.parse(trimmed));
      } catch {
        json = null;
      }
    }
    const md = html || json ? null : parseLegacySlideMarkdown(body);
    const placed = (deck: SlideDeck, pages: readonly LegacySlidePage[]): Placement[] => {
      const order = slideOrder(deck);
      return pages.slice(0, SLIDE_LIMITS.maxSlides).map((page, i) => ({ page, pageId: order[i]! }));
    };
    if (fromSlides) {
      source = "slides";
      const bodyPages = html ?? json ?? md;
      const combined = bodyPages ? combineSlidesAndHtml(fromSlides, bodyPages) : { pages: [...fromSlides], matched: [], conflicts: [] as string[] };
      const deck = deckFromLegacyPages(combined.pages);
      const placements = placed(deck, combined.pages);
      const gen = (() => {
        let n = 0;
        return (p: "pg" | "nd") => `${p}_mx${(++n).toString(36)}`;
      })();
      for (const m of combined.matched) {
        const pageId = placements[m.index]?.pageId;
        if (!pageId) continue;
        supplementSlide(deck, pageId, m.html, gen);
        placements.push({ page: m.html, pageId });
      }
      // a body that is neither slides HTML nor JSON / Markdown slides: kept verbatim on its own slide
      let out = deck;
      let verbatimBody = false;
      if (!bodyPages && trimmed) {
        out = appendVerbatimSlide(deck, body, gen);
        verbatimBody = true;
      }
      return { deck: out, source, losses: [...combined.conflicts, ...migrationLosses(doc, out, combined.pages, placements, verbatimBody)] };
    }
    if (html || json || md) {
      source = html ? "html" : json ? "json" : "markdown";
      const pages = (html ?? json ?? md)!;
      const deck = deckFromLegacyPages(pages);
      return { deck, source, losses: [...duplicateIdConflict(pages), ...migrationLosses(doc, deck, pages, placed(deck, pages), false)] };
    }
    if (trimmed) {
      source = "raw";
      const deck = deckFromRaw(body);
      return { deck, source, losses: migrationLosses(doc, deck, [], [], true) };
    }
    const pages = [{ id: "s1", title: "封面", subtitle: "", bullets: [] }];
    const deck = deckFromLegacyPages(pages);
    return { deck, source, losses: migrationLosses(doc, deck, pages, placed(deck, pages), false) };
  } catch (err) {
    return { deck: emptyDeck(), source, losses: [`旧稿无法完整迁移：${err instanceof Error ? err.message : String(err)}`] };
  }
}

/** A body of no slide format beside `doc.slides`: one extra slide holding it verbatim (+ its attachment images). */
function appendVerbatimSlide(deck: SlideDeck, body: string, gen: (p: "pg" | "nd") => string): SlideDeck {
  const add = applySlideOps(deck, [{ op: "add_slide", id: "pg_legacy_body", layout: "blank", title: "" }], { newId: gen, force: true });
  if (!add.ok) return deck; // over the slide limit: reported as a loss
  const out = add.deck;
  addFreeText(out, "pg_legacy_body", [{ text: body, name: "legacy:html" }], gen);
  const images = htmlImages(body);
  if (images.length) addLegacyImages(out, "pg_legacy_body", images, gen);
  return out;
}

const textOf = (n: { type: string } | undefined) => (n && n.type === "text" ? (n as TextNode).text : undefined);

/** `doc.slides` projection of a deck (server-derived; never trusted from a client). */
export function deckToLegacySlides(deck: SlideDeck): LegacySlidePage[] {
  return sortedPages(deck.scene).map((p) => {
    const meta = deck.slides.get(p.id);
    const f = slideFrameOf(deck, p.id);
    const kids = f ? childrenOf(deck.scene, f.id) : [];
    const byRole = (r: string) => kids.find((k) => placeholderRole(k) === r);
    const firstText = kids.find((k) => k.type === "text");
    const title = textOf(byRole("title")) ?? textOf(firstText) ?? p.name;
    const subtitle = textOf(byRole("subtitle"));
    const body = textOf(byRole("body"));
    const bullets = body ? body.split("\n") : [];
    return {
      id: meta?.ref ?? p.id.slice(3),
      title,
      ...(subtitle !== undefined ? { subtitle } : {}),
      bullets,
      ...(meta?.notes ? { notes: meta.notes } : {}),
    };
  });
}

/** Plain text of a deck (search index / text export): titles, every text node and the speaker notes, slide by slide. */
export function deckPlainText(deck: SlideDeck): string {
  const out: string[] = [];
  sortedPages(deck.scene).forEach((p, i) => {
    out.push(`# ${i + 1}`);
    const walk = (pid: string) => {
      for (const c of childrenOf(deck.scene, pid)) {
        if (c.type === "text" && c.text.trim()) out.push(c.text);
        walk(c.id);
      }
    };
    walk(p.id);
    const notes = deck.slides.get(p.id)?.notes;
    if (notes) out.push(`备注：${notes}`);
  });
  return out.join("\n");
}
