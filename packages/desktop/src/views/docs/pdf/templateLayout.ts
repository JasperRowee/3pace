import { bindTemplate, escapeTemplateValue } from "./templateBinding.ts";

/**
 * Professional layout settings for pdf_template (margins, local font, header/footer, logo, seal, variable
 * values). Persisted as a top-level `layout` key next to the PdfTemplateData payload so docTemplates.ts's
 * parser (which drops unknown keys) stays untouched; read back by the editor and the server renderer.
 */

export interface LayoutImage {
  /** Raster data url (png / jpeg / webp) — keeps the doc self-contained and the sandbox CSP at img-src data: */
  src: string;
  widthMm: number;
}

export interface PdfTemplateLayout {
  v: 1;
  marginsMm: { top: number; right: number; bottom: number; left: number };
  fontFamily?: string;
  headerText?: string;
  footerText?: string;
  logo?: LayoutImage;
  seal?: LayoutImage;
  /** Values for `{{field}}` placeholders */
  variables?: Record<string, string>;
}

export const DEFAULT_TEMPLATE_LAYOUT: PdfTemplateLayout = {
  v: 1,
  marginsMm: { top: 0, right: 0, bottom: 0, left: 0 },
};

export const MAX_LAYOUT_IMAGE_BYTES = 512 * 1024;
const MAX_MARGIN_MM = 60;
const MAX_IMAGE_MM = 80;
const MAX_TEXT = 200;
/** Same bound as an inline field edit (sandboxBridge BRIDGE_MAX_FIELD_VALUE). */
export const MAX_VARIABLE_VALUE = 10_000;

const RASTER_DATA_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

export function isSafeLayoutImage(src: unknown): src is string {
  return typeof src === "string" && src.length <= MAX_LAYOUT_IMAGE_BYTES && RASTER_DATA_RE.test(src);
}

/** Keep letters (incl. CJK), digits, spaces and hyphens — nothing that can break out of a CSS string. */
export function sanitizeFontFamily(name: string): string {
  return name
    .replace(/[^\p{L}\p{N} -]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
}

const clampNum = (v: unknown, fallback: number, max: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : fallback;

function readImage(raw: unknown): LayoutImage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (!isSafeLayoutImage(r.src)) return undefined;
  return { src: r.src, widthMm: clampNum(r.widthMm, 30, MAX_IMAGE_MM) };
}

const readText = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.slice(0, MAX_TEXT) : undefined);

export function normalizeTemplateLayout(raw: unknown): PdfTemplateLayout {
  if (!raw || typeof raw !== "object") return DEFAULT_TEMPLATE_LAYOUT;
  const r = raw as Record<string, unknown>;
  const m = (r.marginsMm && typeof r.marginsMm === "object" ? r.marginsMm : {}) as Record<string, unknown>;
  const d = DEFAULT_TEMPLATE_LAYOUT.marginsMm;
  const out: PdfTemplateLayout = {
    v: 1,
    marginsMm: {
      top: clampNum(m.top, d.top, MAX_MARGIN_MM),
      right: clampNum(m.right, d.right, MAX_MARGIN_MM),
      bottom: clampNum(m.bottom, d.bottom, MAX_MARGIN_MM),
      left: clampNum(m.left, d.left, MAX_MARGIN_MM),
    },
  };
  const font = typeof r.fontFamily === "string" ? sanitizeFontFamily(r.fontFamily) : "";
  if (font) out.fontFamily = font;
  const header = readText(r.headerText);
  if (header) out.headerText = header;
  const footer = readText(r.footerText);
  if (footer) out.footerText = footer;
  const logo = readImage(r.logo);
  if (logo) out.logo = logo;
  const seal = readImage(r.seal);
  if (seal) out.seal = seal;
  if (r.variables && typeof r.variables === "object" && !Array.isArray(r.variables)) {
    const vars: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.variables as Record<string, unknown>)) {
      if (typeof v === "string" || typeof v === "number") vars[k] = String(v).slice(0, MAX_VARIABLE_VALUE);
    }
    if (Object.keys(vars).length) out.variables = vars;
  }
  return out;
}

/** Layout stored in a pdf_template doc's content (JSON payload `layout` key); defaults otherwise. */
export function readTemplateLayout(content: string | null | undefined): PdfTemplateLayout {
  if (typeof content !== "string" || !content.trim().startsWith("{")) return DEFAULT_TEMPLATE_LAYOUT;
  try {
    const parsed = JSON.parse(content) as { layout?: unknown };
    return parsed && typeof parsed === "object" && parsed.layout ? normalizeTemplateLayout(parsed.layout) : DEFAULT_TEMPLATE_LAYOUT;
  } catch {
    return DEFAULT_TEMPLATE_LAYOUT;
  }
}

export function isDefaultLayout(l: PdfTemplateLayout): boolean {
  const m = l.marginsMm;
  const d = DEFAULT_TEMPLATE_LAYOUT.marginsMm;
  return (
    m.top === d.top &&
    m.right === d.right &&
    m.bottom === d.bottom &&
    m.left === d.left &&
    !l.fontFamily &&
    !l.headerText &&
    !l.footerText &&
    !l.logo &&
    !l.seal &&
    !(l.variables && Object.keys(l.variables).length)
  );
}

export function withTemplateLayout<T extends object>(payload: T, layout: PdfTemplateLayout): T & { layout?: PdfTemplateLayout } {
  if (isDefaultLayout(layout)) {
    const { layout: _drop, ...rest } = payload as T & { layout?: unknown };
    return rest as T;
  }
  return { ...payload, layout };
}

function injectIntoHead(html: string, snippet: string): string {
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${snippet}\n</head>`);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${snippet}</head>`);
  return `<!DOCTYPE html><html><head>${snippet}</head><body>${html}</body></html>`;
}

function injectIntoBody(html: string, snippet: string): string {
  if (/<body[^>]*>/i.test(html)) return html.replace(/<body[^>]*>/i, (m) => `${m}\n${snippet}`);
  return `${snippet}${html}`;
}

/** Applies layout (and binds variables) to printable HTML. Default layout without variables → unchanged. */
export function applyTemplateLayout(html: string, layout: PdfTemplateLayout): string {
  let out = layout.variables && Object.keys(layout.variables).length ? bindTemplate(html, layout.variables, { missing: "keep" }) : html;
  if (isDefaultLayout({ ...layout, variables: undefined })) return out;
  const m = layout.marginsMm;
  const hasMargins = m.top || m.right || m.bottom || m.left;
  const css: string[] = [];
  if (hasMargins) css.push(`@page { margin: ${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm; }`);
  if (layout.fontFamily) css.push(`body, body * { font-family: "${layout.fontFamily}", -apple-system, "PingFang SC", sans-serif !important; }`);
  css.push(
    `.tp-layout-header, .tp-layout-footer { position: fixed; left: 0; right: 0; text-align: center; font-size: 9px; color: #6b6b6b; letter-spacing: 0.02em; }`,
    `.tp-layout-header { top: 0; padding-top: 4mm; }`,
    `.tp-layout-footer { bottom: 0; padding-bottom: 4mm; }`,
    `.tp-layout-logo { position: absolute; top: 8mm; right: 10mm; height: auto; z-index: 5; }`,
    `.tp-layout-seal { position: fixed; bottom: 18mm; right: 18mm; height: auto; opacity: 0.92; mix-blend-mode: multiply; z-index: 5; }`,
  );
  out = injectIntoHead(out, `<style id="tp-layout-style">\n${css.join("\n")}\n</style>`);
  const parts: string[] = [];
  if (layout.headerText) parts.push(`<div class="tp-layout-header">${escapeTemplateValue(layout.headerText)}</div>`);
  if (layout.footerText) parts.push(`<div class="tp-layout-footer">${escapeTemplateValue(layout.footerText)}</div>`);
  if (layout.logo) parts.push(`<img class="tp-layout-logo" alt="" src="${layout.logo.src}" style="width:${layout.logo.widthMm}mm">`);
  if (layout.seal) parts.push(`<img class="tp-layout-seal" alt="" src="${layout.seal.src}" style="width:${layout.seal.widthMm}mm">`);
  if (parts.length) out = injectIntoBody(out, parts.join("\n"));
  return out;
}
