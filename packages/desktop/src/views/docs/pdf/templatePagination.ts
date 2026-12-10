/**
 * pdf_template pagination — ONE plan shared by the on-screen preview and the printed PDF.
 *
 * 1. The sandboxed measuring frame (`buildMeasureSrcDoc`) lays the normalised template body out at the page's
 *    content width and reports each top-level block's height (tables: header + per-row heights).
 * 2. `paginateBlocks` turns those heights into a `PagePlan` (tables split by rows, header repeated).
 * 3. `paginateDocument` renders the plan as explicit fixed-size A4 pages (margins = page padding, header / footer
 *    bands with "n / N", logo on the first page, seal on the last). The preview shows exactly this document and
 *    the export sends exactly this document — so page breaks, margins and header / footer cannot drift apart.
 *
 * Without a measurement (bootstrap blocked) both sides fall back to the same un-paginated flow document.
 */
import { bindTemplate, escapeTemplateValue } from "./templateBinding.ts";
import type { PdfTemplateLayout } from "./templateLayout.ts";

export const MM_TO_PX = 96 / 25.4;
/** Header / footer band height (each) when header or footer text is set. */
export const BAND_MM = 10;
export const MAX_PLAN_BLOCKS = 5000;
export const MAX_PLAN_ROWS = 20000;

export interface MeasuredBlock {
  /** Full outer height incl. collapsed margins up to the next block (px). */
  h: number;
  /** Tables only: <thead> height and per-<tbody>-row heights. */
  headH?: number;
  rows?: number[];
  /**
   * Element-child indices from <body> to this block. Absent = a direct body child at its list index. The measuring
   * frame descends into oversized vertical containers (e.g. the built-in form's single `.page` wrapper), so blocks
   * can be nested; each output page re-creates the ancestor wrappers around its fragments.
   */
  path?: number[];
  /** Total vertical padding + border of the block's ancestor wrappers (re-applied on every page). */
  over?: number;
}
export interface PageSlice {
  block: number;
  rowStart?: number;
  rowEnd?: number;
}
export interface PagePlan {
  v: 1;
  pages: PageSlice[][];
  /** Block index → element path from <body> (absent = direct body children). */
  paths?: number[][];
}

export interface PageBox {
  width: number;
  height: number;
  contentWidth: number;
  contentHeight: number;
  bandHeight: number;
}

export function pageBox(layout: PdfTemplateLayout, landscape: boolean): PageBox {
  const wMm = landscape ? 297 : 210;
  const hMm = landscape ? 210 : 297;
  const m = layout.marginsMm;
  const bandHeight = layout.headerText || layout.footerText ? BAND_MM * MM_TO_PX : 0;
  return {
    width: wMm * MM_TO_PX,
    height: hMm * MM_TO_PX,
    contentWidth: Math.max(1, (wMm - m.left - m.right) * MM_TO_PX),
    contentHeight: Math.max(1, (hMm - m.top - m.bottom) * MM_TO_PX - 2 * bandHeight),
    bandHeight,
  };
}

/* ------------------------------------------------------------------ plan ------------------------------------------------------------------ */

const EPS = 0.5;

export function paginateBlocks(blocks: readonly MeasuredBlock[], pageContentH: number): PagePlan {
  const over = blocks.reduce((m, b) => Math.max(m, b.over ?? 0), 0);
  const contentH = Math.max(1, pageContentH - over);
  const pages: PageSlice[][] = [[]];
  let used = 0;
  const cur = () => pages[pages.length - 1]!;
  const newPage = () => {
    if (cur().length) pages.push([]);
    used = 0;
  };
  blocks.forEach((b, block) => {
    const h = Math.max(0, b.h);
    if (used + h <= contentH + EPS) {
      cur().push({ block });
      used += h;
      return;
    }
    const rows = b.rows ?? [];
    if (rows.length > 1) {
      const headH = Math.max(0, b.headH ?? 0);
      const extra = Math.max(0, h - headH - rows.reduce((a, r) => a + r, 0));
      let start = 0;
      while (start < rows.length) {
        let avail = contentH - used - headH;
        let end = start;
        while (end < rows.length && rows[end]! <= avail + EPS) {
          avail -= rows[end]!;
          end++;
        }
        if (end === start) {
          if (cur().length) {
            newPage();
            continue;
          }
          end = start + 1; // a single row taller than the page still gets placed
        }
        const isLast = end === rows.length;
        cur().push({ block, rowStart: start, rowEnd: end });
        used += headH + rows.slice(start, end).reduce((a, r) => a + r, 0) + (isLast ? extra : 0);
        start = end;
        if (!isLast) newPage();
      }
      return;
    }
    newPage();
    cur().push({ block });
    used = h;
  });
  const plan: PagePlan = { v: 1, pages };
  if (blocks.some((b) => b.path)) plan.paths = blocks.map((b, i) => (b.path ? [...b.path] : [i]));
  return plan;
}

/** Accepts only a structurally valid plan (anything else → null = flow fallback). */
export function isPagePlan(v: unknown): v is PagePlan {
  if (!v || typeof v !== "object") return false;
  const p = v as PagePlan;
  return (
    p.v === 1 &&
    Array.isArray(p.pages) &&
    p.pages.length <= MAX_PLAN_BLOCKS &&
    p.pages.every((pg) => Array.isArray(pg) && pg.every((s) => s && Number.isInteger(s.block) && s.block >= 0)) &&
    (p.paths === undefined ||
      (Array.isArray(p.paths) && p.paths.every((path) => Array.isArray(path) && path.length >= 1 && path.length <= 32 && path.every((n) => Number.isInteger(n) && n >= 0))))
  );
}

/* --------------------------------------------------------------- document --------------------------------------------------------------- */

/** Non-visual elements that belong in <head>, never counted as blocks. */
const NON_BLOCK = new Set(["STYLE", "SCRIPT", "META", "LINK", "TITLE", "TEMPLATE", "BASE", "NOSCRIPT"]);

function parse(html: string): Document {
  return new DOMParser().parseFromString(html || "", "text/html");
}

/**
 * Body = only top-level element blocks: stray text is wrapped in <div>, non-visual elements move to <head>.
 * The measuring frame and `paginateDocument` both read `body.children` of this normalised form.
 */
export function normalizeTemplateDocument(html: string): Document {
  const d = parse(html);
  for (const node of Array.from(d.body.childNodes)) {
    if (node.nodeType === 3) {
      if (!node.textContent?.trim()) node.remove();
      else {
        const div = d.createElement("div");
        node.replaceWith(div);
        div.appendChild(node);
      }
    } else if (node.nodeType === 1) {
      if (NON_BLOCK.has((node as Element).tagName)) d.head.appendChild(node);
    } else node.remove();
  }
  return d;
}

export function normalizeTemplateBody(html: string): string {
  const d = normalizeTemplateDocument(html);
  return `<!DOCTYPE html>\n${d.documentElement.outerHTML}`;
}

const childrenByTag = (el: Element, tag: string) => Array.from(el.children).filter((c) => c.tagName === tag);
/** <tbody> rows in document order (DOM queries rather than tBodies/rows: also works in non-browser DOMs). */
function bodyRows(table: Element): Element[] {
  return childrenByTag(table, "TBODY").flatMap((b) => childrenByTag(b, "TR"));
}

interface Leaf {
  el: Element;
}

function resolveLeaves(body: Element, plan: PagePlan): (Leaf | null)[] {
  if (!plan.paths) return Array.from(body.children).map((el) => ({ el }));
  return plan.paths.map((path) => {
    let el: Element | undefined = body;
    for (const i of path) el = el?.children[i];
    return el && el !== body ? { el } : null;
  });
}

function containsAny(el: Element, set: Set<Element>): boolean {
  for (const x of set) if (el === x || el.contains(x)) return true;
  return false;
}

/** Builds one page: fragments are placed inside shallow clones of their ancestor wrappers (shared per page). */
class PageBuilder {
  private clones = new Map<Element, Element>();
  constructor(
    private body: Element,
    readonly roots: Element[] = [],
  ) {}
  add(original: Element, fragment: Element) {
    const chain: Element[] = [];
    for (let p = original.parentElement; p && p !== this.body; p = p.parentElement) chain.unshift(p);
    let parentClone: Element | null = null;
    for (const anc of chain) {
      let c = this.clones.get(anc);
      if (!c) {
        c = anc.cloneNode(false) as Element;
        this.clones.set(anc, c);
        if (parentClone) parentClone.appendChild(c);
        else this.roots.push(c);
      }
      parentClone = c;
    }
    if (parentClone) parentClone.appendChild(fragment);
    else this.roots.push(fragment);
  }
}

function sliceBlock(el: Element, s: PageSlice, isLastSlice: boolean): Element {
  const clone = el.cloneNode(true) as Element;
  if (clone.tagName !== "TABLE" || s.rowStart === undefined || s.rowEnd === undefined) return clone;
  bodyRows(clone).forEach((r, i) => {
    if (i < s.rowStart! || i >= s.rowEnd!) r.remove();
  });
  if (!isLastSlice) for (const f of childrenByTag(clone, "TFOOT")) f.remove();
  if (s.rowStart > 0) for (const c of childrenByTag(clone, "CAPTION")) c.remove();
  return clone;
}

/** Local font rule — also injected into the measuring frame so measured line heights match the output. */
export function fontCss(layout: PdfTemplateLayout): string {
  return layout.fontFamily ? `body, body * { font-family: "${layout.fontFamily}", -apple-system, "PingFang SC", sans-serif !important; }` : "";
}

function pageCss(layout: PdfTemplateLayout, landscape: boolean): string {
  const box = pageBox(layout, landscape);
  const size = landscape ? "297mm 210mm" : "210mm 297mm";
  const css = [
    `@page { size: ${size}; margin: 0; }`,
    `html, body { margin: 0 !important; padding: 0 !important; }`,
    `.tp-page { box-sizing: border-box; width: ${landscape ? 297 : 210}mm; height: ${landscape ? 210 : 297}mm; position: relative; overflow: hidden; display: flex; flex-direction: column; background: #ffffff; break-after: page; page-break-after: always; }`,
    `.tp-page:last-child { break-after: auto; page-break-after: auto; }`,
    `.tp-page-body { flex: 1 1 auto; min-height: 0; }`,
    `.tp-page-header, .tp-page-footer { flex: 0 0 ${box.bandHeight.toFixed(3)}px; box-sizing: border-box; display: flex; align-items: center; justify-content: center; gap: 12px; font-size: 9px; color: #6b6b6b; letter-spacing: 0.02em; }`,
    `.tp-layout-logo { position: absolute; top: 8mm; right: 10mm; height: auto; z-index: 5; }`,
    `.tp-layout-seal { position: absolute; bottom: 18mm; right: 18mm; height: auto; opacity: 0.92; mix-blend-mode: multiply; z-index: 5; }`,
  ];
  if (layout.fontFamily) css.push(fontCss(layout));
  return css.join("\n");
}

function flowCss(layout: PdfTemplateLayout): string {
  const m = layout.marginsMm;
  const css = [`@page { margin: ${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm; }`];
  if (layout.fontFamily) css.push(fontCss(layout));
  css.push(
    `.tp-layout-logo { position: absolute; top: 8mm; right: 10mm; height: auto; z-index: 5; }`,
    `.tp-layout-seal { position: fixed; bottom: 18mm; right: 18mm; height: auto; opacity: 0.92; mix-blend-mode: multiply; z-index: 5; }`,
  );
  return css.join("\n");
}

const imgTag = (cls: string, img: { src: string; widthMm: number }) =>
  `<img class="${cls}" alt="" src="${img.src}" style="width:${img.widthMm}mm">`;

export interface TemplateSection {
  html: string;
  /** null / invalid → flow fallback for this section */
  plan: PagePlan | null;
}

/**
 * Renders one or more template sections (current page / all pages / batch rows) as one printable document.
 * Page numbers run across all sections. Variables in `layout.variables` are bound (missing kept).
 */
export function paginateSections(sections: readonly TemplateSection[], layout: PdfTemplateLayout, landscape: boolean): string {
  const vars = layout.variables && Object.keys(layout.variables).length ? layout.variables : null;
  const heads: string[] = [];
  const seenHead = new Set<string>();
  const out: { section: number; nodes: Element[] | null; flow?: Element[] }[] = [];
  sections.forEach((sec, si) => {
    const d = normalizeTemplateDocument(vars ? bindTemplate(sec.html, vars, { missing: "keep" }) : sec.html);
    const headHtml = Array.from(d.head.children)
      .filter((e) => e.tagName !== "TITLE" || si === 0)
      .map((e) => e.outerHTML)
      .join("\n");
    if (!seenHead.has(headHtml)) {
      seenHead.add(headHtml);
      heads.push(headHtml);
    }
    const plan = isPagePlan(sec.plan) ? sec.plan : null;
    if (!plan) {
      out.push({ section: si, nodes: null, flow: Array.from(d.body.children).map((b) => b.cloneNode(true) as Element) });
      return;
    }
    const leaves = resolveLeaves(d.body, plan);
    const placed = new Set<number>();
    const lastRowEnd = new Map<number, number>();
    plan.pages.forEach((pg) => pg.forEach((sl) => lastRowEnd.set(sl.block, Math.max(lastRowEnd.get(sl.block) ?? 0, sl.rowEnd ?? 0))));
    const pagesNodes: Element[][] = [];
    for (const pg of plan.pages) {
      const builder = new PageBuilder(d.body);
      for (const sl of pg) {
        const leaf = leaves[sl.block];
        if (!leaf) continue;
        const isTableSlice = sl.rowStart !== undefined && sl.rowEnd !== undefined && leaf.el.tagName === "TABLE";
        if (!isTableSlice && placed.has(sl.block)) continue;
        placed.add(sl.block);
        builder.add(leaf.el, sliceBlock(leaf.el, sl, !isTableSlice || sl.rowEnd! >= (lastRowEnd.get(sl.block) ?? 0)));
      }
      pagesNodes.push(builder.roots);
    }
    if (!pagesNodes.length) pagesNodes.push([]);
    // Blocks the plan forgot (stale plan) go onto the last page — never lost.
    const missing = leaves.map((l, i) => (l && !placed.has(i) ? l.el : null)).filter((e): e is Element => Boolean(e));
    const covered = new Set(leaves.filter(Boolean).map((l) => l!.el));
    for (const el of Array.from(d.body.children)) if (!containsAny(el, covered)) missing.push(el);
    if (missing.length) {
      const builder = new PageBuilder(d.body, pagesNodes[pagesNodes.length - 1]!);
      for (const el of missing) builder.add(el, el.cloneNode(true) as Element);
    }
    for (const nodes of pagesNodes) out.push({ section: si, nodes });
  });

  const flowOnly = out.every((p) => p.nodes === null);
  if (flowOnly) {
    const body: string[] = [];
    if (layout.headerText) body.push(`<div class="tp-layout-header" style="text-align:center;font-size:9px;color:#6b6b6b">${escapeTemplateValue(layout.headerText)}</div>`);
    if (layout.logo) body.push(imgTag("tp-layout-logo", layout.logo));
    out.forEach((p, i) => {
      body.push(`<section data-tp-flow data-tp-section="${p.section}"${i < out.length - 1 ? ' style="break-after:page;page-break-after:always"' : ""}>${p.flow!.map((e) => e.outerHTML).join("")}</section>`);
    });
    if (layout.footerText) body.push(`<div class="tp-layout-footer" style="text-align:center;font-size:9px;color:#6b6b6b">${escapeTemplateValue(layout.footerText)}</div>`);
    if (layout.seal) body.push(imgTag("tp-layout-seal", layout.seal));
    return `<!DOCTYPE html>\n<html lang="zh-CN"><head>${heads.join("\n")}<style id="tp-layout-style">\n${flowCss(layout)}\n</style></head><body>${body.join("\n")}</body></html>`;
  }

  // Mixed: a flow section inside a paged document becomes one (possibly overflowing) page — never dropped.
  const pages = out.map((p) => ({ section: p.section, nodes: p.nodes ?? p.flow ?? [] }));
  const total = pages.length;
  const box = pageBox(layout, landscape);
  const m = layout.marginsMm;
  const html = pages.map((p, i) => {
    const parts: string[] = [];
    if (box.bandHeight) parts.push(`<div class="tp-page-header" data-tp-page-header>${layout.headerText ? escapeTemplateValue(layout.headerText) : ""}</div>`);
    parts.push(`<div class="tp-page-body" data-tp-page-body>${p.nodes.map((e) => e.outerHTML).join("")}</div>`);
    if (box.bandHeight) {
      const footer = layout.footerText ? `<span>${escapeTemplateValue(layout.footerText)}</span>` : "";
      parts.push(`<div class="tp-page-footer" data-tp-page-footer>${footer}<span class="tp-tabular">${i + 1} / ${total}</span></div>`);
    }
    if (i === 0 && layout.logo) parts.push(imgTag("tp-layout-logo", layout.logo));
    if (i === total - 1 && layout.seal) parts.push(imgTag("tp-layout-seal", layout.seal));
    return `<section class="tp-page" data-tp-page="${i + 1}" data-tp-section="${p.section}" style="padding:${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm">${parts.join("")}</section>`;
  });
  return `<!DOCTYPE html>\n<html lang="zh-CN"><head>${heads.join("\n")}<style id="tp-page-style">\n${pageCss(layout, landscape)}\n</style></head><body>${html.join("\n")}</body></html>`;
}

export function paginateDocument(html: string, plan: PagePlan | null, layout: PdfTemplateLayout, landscape: boolean): string {
  return paginateSections([{ html, plan }], layout, landscape);
}

/** Pages in a paginated document (flow fallback → null: unknown until laid out). */
export function countPlanPages(sections: readonly TemplateSection[]): number | null {
  if (sections.some((s) => !isPagePlan(s.plan))) return null;
  return sections.reduce((n, s) => n + Math.max(1, s.plan!.pages.length), 0);
}
