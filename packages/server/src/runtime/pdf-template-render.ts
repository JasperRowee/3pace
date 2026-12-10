import crypto from "node:crypto";
import fs from "node:fs";
import { isMainThread } from "node:worker_threads";
import { runChromePrintBounded } from "./chrome-bounded-exec.ts";
import os from "node:os";
import path from "node:path";
import type { ChatAttachment, DocItem, Message } from "@3pace/shared";
import { pushMessageToP2pIfRegistered } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import type { ExportPdfResult } from "./pdf-export.ts";
import {
  attachmentReadPolicy,
  authorizeBotTemplateRender,
  botRenderActor,
  recordExportArtifact,
  removeExportArtifact,
  type AttachmentReadCheck,
} from "./pdf-export-access.ts";
import { makeId } from "../permissions.ts";
import { isolateTemplateHtml, renderHtmlToPdfBuffer } from "./pdf-export.ts";


export type PdfTemplatePresetId = "invoice" | "quotation" | "contract" | "weekly_report";
export type PdfCurrency = "CNY" | "USD" | "EUR";
export type PdfTemplateMode = "form" | "custom_html";

export interface PdfLineItem {
  id: string;
  name: string;
  spec: string;
  qty: number;
  unitPrice: number;
}

export interface PdfTemplateData {
  version: 1;
  mode?: PdfTemplateMode;
  customHtml?: string;
  preset: PdfTemplatePresetId;
  landscape: boolean;
  currency: PdfCurrency;
  taxRate: number;
  docTitle: string;
  docSubtitle: string;
  docNo: string;
  issueDate: string;
  dueDate: string;
  issuerName: string;
  issuerMeta: string;
  recipientName: string;
  recipientMeta: string;
  items: PdfLineItem[];
  summaryText: string;
  notes: string;
  signatureLeftLabel: string;
  signatureRightLabel: string;
}

export interface PdfTemplatePage {
  id: string;
  name: string;
  data: PdfTemplateData;
}

export interface ParsedPdfTemplateDocument {
  pages: PdfTemplatePage[];
  activePageId: string;
  /** Professional layout saved by the desktop editor (top-level `layout` key); undefined = none */
  layout?: PdfTemplateLayout;
}

/** Mirror of desktop `views/docs/pdf/templateLayout.ts` (server cannot import desktop code). */
export interface PdfTemplateLayout {
  v: 1;
  marginsMm: { top: number; right: number; bottom: number; left: number };
  fontFamily?: string;
  headerText?: string;
  footerText?: string;
  logo?: { src: string; widthMm: number };
  seal?: { src: string; widthMm: number };
  variables?: Record<string, string>;
}

export interface RenderPdfTemplateInput {
  docId?: string;
  docTitle?: string;
  pageName?: string;
  pageIndex?: number;
  allPages?: boolean;
  overrides?: Record<string, unknown>;
  customHtml?: string;
  filename?: string;
  sendToThread?: boolean;
  messageText?: string;
  /** session-bound bot identity (required: renders are authorised for this bot) */
  botId?: string;
  threadId?: string;
  projectId?: string | null;
  /** test / caller override of the Chrome renderer */
  renderOptions?: { chromePath?: string | null; exec?: ChromeExec; timeoutMs?: number };
}

export interface RenderPdfTemplateResult {
  ok: boolean;
  error?: string;
  /** set when the render was refused for authorisation reasons */
  code?: string;
  approval?: Record<string, unknown>;
  attachmentId?: string;
  url?: string;
  localPath?: string;
  filename?: string;
  sizeBytes?: number;
  pageName?: string;
  postedMessageId?: string | null;
  fallback?: "html";
}

function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function nl2br(raw: string): string {
  return escapeHtml(raw).replace(/\r?\n/g, "<br/>");
}

function formatMoney(value: number, currency: PdfCurrency): string {
  const num = Number.isFinite(value) ? value : 0;
  const symbol = currency === "USD" ? "$" : currency === "EUR" ? "€" : "¥";
  return `${symbol}${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isRawHtmlDocument(rawContent: string): boolean {
  if (!rawContent) return false;
  return /^\s*(?:<!doctype\s+html\b|<html(?:\s|>))/i.test(rawContent);
}

function sanitizeCustomPdfHtml(html: string): string {
  if (!html) return "";
  return html
    .replace(/<style[^>]*\bid=["']__tp-a4-edit-style["'][^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/\s+contenteditable(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, "")
    .replace(/\s+data-tp-inline-edit(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, "");
}

function createDefaultPdfTemplateData(fallbackTitle?: string): PdfTemplateData {
  const today = todayIso();
  return {
    version: 1,
    mode: "form",
    preset: "invoice",
    landscape: false,
    currency: "CNY",
    taxRate: 0,
    docTitle: fallbackTitle || "商业发票 / 账单",
    docSubtitle: "COMMERCIAL INVOICE",
    docNo: `INV-${today.slice(0, 4)}-001`,
    issueDate: today,
    dueDate: today,
    issuerName: "",
    issuerMeta: "",
    recipientName: "",
    recipientMeta: "",
    items: [],
    summaryText: "",
    notes: "",
    signatureLeftLabel: "开票方经办（签章）",
    signatureRightLabel: "付款方确认",
  };
}

function normalizeLineItems(rawItems: unknown): PdfLineItem[] {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.map((raw, idx) => {
    const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const name =
      typeof item.name === "string"
        ? item.name
        : typeof item.description === "string"
          ? item.description
          : typeof item.title === "string"
            ? item.title
            : "";
    const spec =
      typeof item.spec === "string"
        ? item.spec
        : typeof item.detail === "string"
          ? item.detail
          : "";
    const rawQty = item.qty ?? item.quantity ?? 1;
    const rawPrice = item.unitPrice ?? item.price ?? item.amount ?? 0;
    const qty = typeof rawQty === "number" && Number.isFinite(rawQty) ? rawQty : Number(rawQty) || 0;
    const unitPrice = typeof rawPrice === "number" && Number.isFinite(rawPrice) ? rawPrice : Number(rawPrice) || 0;
    return {
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `it-${idx + 1}`,
      name,
      spec,
      qty,
      unitPrice,
    };
  });
}

function normalizePdfTemplateData(raw: unknown, fallbackTitle?: string): PdfTemplateData {
  const base = createDefaultPdfTemplateData(fallbackTitle);
  if (!raw || typeof raw !== "object") return base;
  const parsed = raw as Record<string, unknown>;
  const preset: PdfTemplatePresetId =
    parsed.preset === "invoice" ||
    parsed.preset === "quotation" ||
    parsed.preset === "contract" ||
    parsed.preset === "weekly_report"
      ? parsed.preset
      : "invoice";
  const currency: PdfCurrency =
    parsed.currency === "USD" || parsed.currency === "EUR" || parsed.currency === "CNY"
      ? parsed.currency
      : "CNY";
  const mode: PdfTemplateMode = parsed.mode === "custom_html" ? "custom_html" : "form";
  const customHtml = typeof parsed.customHtml === "string" ? parsed.customHtml : undefined;

  const issuerMetaParts = [parsed.fromEmail, parsed.fromAddress]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());
  const recipientMetaParts = [parsed.toEmail, parsed.toAddress]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());

  return {
    version: 1,
    mode,
    ...(customHtml !== undefined ? { customHtml } : {}),
    preset,
    landscape: Boolean(parsed.landscape),
    currency,
    taxRate: typeof parsed.taxRate === "number" && Number.isFinite(parsed.taxRate) ? parsed.taxRate : 0,
    docTitle:
      typeof parsed.docTitle === "string"
        ? parsed.docTitle
        : typeof parsed.title === "string"
          ? parsed.title
          : base.docTitle,
    docSubtitle: typeof parsed.docSubtitle === "string" ? parsed.docSubtitle : base.docSubtitle,
    docNo: typeof parsed.docNo === "string" ? parsed.docNo : base.docNo,
    issueDate: typeof parsed.issueDate === "string" ? parsed.issueDate : base.issueDate,
    dueDate: typeof parsed.dueDate === "string" ? parsed.dueDate : base.dueDate,
    issuerName:
      typeof parsed.issuerName === "string"
        ? parsed.issuerName
        : typeof parsed.fromName === "string"
          ? parsed.fromName
          : base.issuerName,
    issuerMeta:
      typeof parsed.issuerMeta === "string"
        ? parsed.issuerMeta
        : issuerMetaParts.length > 0
          ? issuerMetaParts.join(" · ")
          : base.issuerMeta,
    recipientName:
      typeof parsed.recipientName === "string"
        ? parsed.recipientName
        : typeof parsed.toName === "string"
          ? parsed.toName
          : base.recipientName,
    recipientMeta:
      typeof parsed.recipientMeta === "string"
        ? parsed.recipientMeta
        : recipientMetaParts.length > 0
          ? recipientMetaParts.join(" · ")
          : base.recipientMeta,
    items: Array.isArray(parsed.items) ? normalizeLineItems(parsed.items) : base.items,
    summaryText: typeof parsed.summaryText === "string" ? parsed.summaryText : base.summaryText,
    notes: typeof parsed.notes === "string" ? parsed.notes : base.notes,
    signatureLeftLabel:
      typeof parsed.signatureLeftLabel === "string" ? parsed.signatureLeftLabel : base.signatureLeftLabel,
    signatureRightLabel:
      typeof parsed.signatureRightLabel === "string" ? parsed.signatureRightLabel : base.signatureRightLabel,
  };
}

export function parsePdfTemplateDocument(rawContent: string, fallbackTitle?: string): ParsedPdfTemplateDocument {
  if (!rawContent || !rawContent.trim()) {
    const data = createDefaultPdfTemplateData(fallbackTitle);
    return {
      pages: [{ id: "page-1", name: fallbackTitle || "第 1 页", data }],
      activePageId: "page-1",
    };
  }
  if (isRawHtmlDocument(rawContent)) {
    const data: PdfTemplateData = {
      ...createDefaultPdfTemplateData(fallbackTitle),
      mode: "custom_html",
      customHtml: rawContent,
    };
    return {
      pages: [{ id: "page-1", name: fallbackTitle || "第 1 页", data }],
      activePageId: "page-1",
    };
  }
  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>;
    const layout = parsed && typeof parsed === "object" ? normalizeTemplateLayout(parsed.layout) : undefined;
    const withLayout = (doc: ParsedPdfTemplateDocument): ParsedPdfTemplateDocument => (layout ? { ...doc, layout } : doc);
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.pages) && parsed.pages.length > 0) {
      const pages: PdfTemplatePage[] = parsed.pages
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
        .map((p, idx) => {
          const id = typeof p.id === "string" && p.id.trim() ? p.id.trim() : `page-${idx + 1}`;
          const name = typeof p.name === "string" && p.name.trim() ? p.name.trim() : `第 ${idx + 1} 页`;
          const dataSource = p.data && typeof p.data === "object" ? p.data : p;
          return {
            id,
            name,
            data: normalizePdfTemplateData(dataSource, name || fallbackTitle),
          };
        });
      if (pages.length > 0) {
        const activePageId =
          typeof parsed.activePageId === "string" && pages.some((p) => p.id === parsed.activePageId)
            ? parsed.activePageId
            : pages[0]!.id;
        return withLayout({ pages, activePageId });
      }
    }
    const single = normalizePdfTemplateData(parsed, fallbackTitle);
    return withLayout({
      pages: [{ id: "page-1", name: single.docTitle || fallbackTitle || "第 1 页", data: single }],
      activePageId: "page-1",
    });
  } catch {
    const data = createDefaultPdfTemplateData(fallbackTitle);
    return {
      pages: [{ id: "page-1", name: fallbackTitle || "第 1 页", data }],
      activePageId: "page-1",
    };
  }
}

export function applyPdfTemplateOverrides(
  base: PdfTemplateData,
  overrides?: Record<string, unknown>,
  layout?: PdfTemplateLayout,
): PdfTemplateData {
  if (!overrides || typeof overrides !== "object") return bindPageVariables({ ...base, items: [...base.items] }, layout?.variables);
  const next: PdfTemplateData = { ...base, items: [...base.items] };

  if (typeof overrides.docTitle === "string") next.docTitle = overrides.docTitle;
  else if (typeof overrides.title === "string") next.docTitle = overrides.title;

  if (typeof overrides.docSubtitle === "string") next.docSubtitle = overrides.docSubtitle;
  if (typeof overrides.docNo === "string") next.docNo = overrides.docNo;
  if (typeof overrides.issueDate === "string") next.issueDate = overrides.issueDate;
  if (typeof overrides.dueDate === "string") next.dueDate = overrides.dueDate;

  if (typeof overrides.issuerName === "string") next.issuerName = overrides.issuerName;
  else if (typeof overrides.fromName === "string") next.issuerName = overrides.fromName;

  if (typeof overrides.issuerMeta === "string") {
    next.issuerMeta = overrides.issuerMeta;
  } else {
    const fromParts = [overrides.fromMeta, overrides.fromEmail, overrides.fromAddress]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    if (fromParts.length > 0) next.issuerMeta = fromParts.join(" · ");
  }

  if (typeof overrides.recipientName === "string") next.recipientName = overrides.recipientName;
  else if (typeof overrides.toName === "string") next.recipientName = overrides.toName;

  if (typeof overrides.recipientMeta === "string") {
    next.recipientMeta = overrides.recipientMeta;
  } else {
    const toParts = [overrides.toMeta, overrides.toEmail, overrides.toAddress]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    if (toParts.length > 0) next.recipientMeta = toParts.join(" · ");
  }

  if (overrides.currency === "CNY" || overrides.currency === "USD" || overrides.currency === "EUR") {
    next.currency = overrides.currency;
  }
  if (typeof overrides.taxRate === "number" && Number.isFinite(overrides.taxRate)) {
    next.taxRate = overrides.taxRate;
  }
  if (typeof overrides.landscape === "boolean") {
    next.landscape = overrides.landscape;
  }
  if (
    overrides.preset === "invoice" ||
    overrides.preset === "quotation" ||
    overrides.preset === "contract" ||
    overrides.preset === "weekly_report"
  ) {
    next.preset = overrides.preset;
  }
  if (typeof overrides.summaryText === "string") next.summaryText = overrides.summaryText;
  if (typeof overrides.notes === "string") next.notes = overrides.notes;
  if (typeof overrides.signatureLeftLabel === "string") next.signatureLeftLabel = overrides.signatureLeftLabel;
  if (typeof overrides.signatureRightLabel === "string") next.signatureRightLabel = overrides.signatureRightLabel;
  if (Array.isArray(overrides.items)) {
    next.items = normalizeLineItems(overrides.items);
  }
  if (typeof overrides.customHtml === "string" && overrides.customHtml.trim()) {
    next.mode = "custom_html";
    next.customHtml = overrides.customHtml;
  } else if (overrides.mode === "form" || overrides.mode === "custom_html") {
    next.mode = overrides.mode;
  }
  return bindPageVariables(next, { ...(layout?.variables ?? {}), ...readVariableMap(overrides.variables) });
}

/* ------------------------------------------------------------------ */
/* Track 7: {{field}} variables, batch output, layout, print hardening */
/* ------------------------------------------------------------------ */

const TEMPLATE_FIELD_RE = /\{\{\s*([\p{L}\p{N}_.-]+)\s*\}\}/gu;
const HAS_TEMPLATE_FIELD_RE = /\{\{\s*[\p{L}\p{N}_.-]+\s*\}\}/u;
export const MAX_BATCH_PAGES = 200;

function readVariableMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = String(v).slice(0, 10_000); // = editor inline field bound
  }
  return out;
}

/** Single-pass `{{field}}` binding; values HTML-escaped (newlines → <br>), missing fields blank. */
export function bindTemplateVariables(html: string, values: Readonly<Record<string, string>>): string {
  return html.replace(TEMPLATE_FIELD_RE, (_whole, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? escapeHtml(values[name] ?? "").replace(/\r?\n/g, "<br>") : "",
  );
}

function bindPageVariables(page: PdfTemplateData, values?: Record<string, string>): PdfTemplateData {
  if (page.mode !== "custom_html" || typeof page.customHtml !== "string") return page;
  if (!values || Object.keys(values).length === 0) {
    // No values at all: leave placeholders visible only if nothing ever binds them — blank them for print.
    return HAS_TEMPLATE_FIELD_RE.test(page.customHtml) ? { ...page, customHtml: bindTemplateVariables(page.customHtml, {}) } : page;
  }
  return { ...page, customHtml: bindTemplateVariables(page.customHtml, values) };
}

/**
 * `overrides.batch` (array of variable maps, e.g. filled in by a bot from chat) → one copy of the selected
 * page(s) per row, capped at MAX_BATCH_PAGES output pages. Bind happens on the raw template pages.
 */
export function expandBatchPages(
  templatePages: PdfTemplateData[],
  overrides?: Record<string, unknown>,
  layout?: PdfTemplateLayout,
): PdfTemplateData[] {
  const batch = overrides && Array.isArray(overrides.batch) ? (overrides.batch as unknown[]) : null;
  if (!batch || batch.length === 0) return templatePages;
  const out: PdfTemplateData[] = [];
  for (const row of batch) {
    for (const page of templatePages) {
      if (out.length >= MAX_BATCH_PAGES) return out;
      out.push(applyPdfTemplateOverrides(page, { ...overrides, batch: undefined, variables: { ...readVariableMap(overrides?.variables), ...readVariableMap(row) } }, layout));
    }
  }
  return out;
}

const RASTER_DATA_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_LAYOUT_IMAGE_BYTES = 512 * 1024;

function normalizeTemplateLayout(raw: unknown): PdfTemplateLayout | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const m = (r.marginsMm && typeof r.marginsMm === "object" ? r.marginsMm : {}) as Record<string, unknown>;
  const mm = (v: unknown, max: number, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : fallback);
  const img = (v: unknown) => {
    if (!v || typeof v !== "object") return undefined;
    const o = v as Record<string, unknown>;
    if (typeof o.src !== "string" || o.src.length > MAX_LAYOUT_IMAGE_BYTES || !RASTER_DATA_RE.test(o.src)) return undefined;
    return { src: o.src, widthMm: mm(o.widthMm, 80, 30) };
  };
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.slice(0, 200) : undefined);
  const font = typeof r.fontFamily === "string" ? r.fontFamily.replace(/[^\p{L}\p{N} -]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 64) : "";
  const layout: PdfTemplateLayout = {
    v: 1,
    marginsMm: { top: mm(m.top, 60), right: mm(m.right, 60), bottom: mm(m.bottom, 60), left: mm(m.left, 60) },
  };
  if (font) layout.fontFamily = font;
  const header = text(r.headerText);
  if (header) layout.headerText = header;
  const footer = text(r.footerText);
  if (footer) layout.footerText = footer;
  const logo = img(r.logo);
  if (logo) layout.logo = logo;
  const seal = img(r.seal);
  if (seal) layout.seal = seal;
  const vars = readVariableMap(r.variables);
  if (Object.keys(vars).length) layout.variables = vars;
  return layout;
}

/** Margins / font / header-footer / logo / seal onto the final print HTML (variables are bound per page). */
export function applyTemplateLayoutToHtml(html: string, layout?: PdfTemplateLayout): string {
  if (!layout) return html;
  const m = layout.marginsMm;
  const css: string[] = [];
  if (m.top || m.right || m.bottom || m.left) css.push(`@page { margin: ${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm; }`);
  if (layout.fontFamily) css.push(`body, body * { font-family: "${layout.fontFamily}", -apple-system, "PingFang SC", sans-serif !important; }`);
  const parts: string[] = [];
  if (layout.headerText) parts.push(`<div class="tp-layout-header">${escapeHtml(layout.headerText)}</div>`);
  if (layout.footerText) parts.push(`<div class="tp-layout-footer">${escapeHtml(layout.footerText)}</div>`);
  if (layout.logo) parts.push(`<img class="tp-layout-logo" alt="" src="${layout.logo.src}" style="width:${layout.logo.widthMm}mm">`);
  if (layout.seal) parts.push(`<img class="tp-layout-seal" alt="" src="${layout.seal.src}" style="width:${layout.seal.widthMm}mm">`);
  if (css.length === 0 && parts.length === 0) return html;
  css.push(
    ".tp-layout-header, .tp-layout-footer { position: fixed; left: 0; right: 0; text-align: center; font-size: 9px; color: #6b6b6b; }",
    ".tp-layout-header { top: 0; padding-top: 4mm; } .tp-layout-footer { bottom: 0; padding-bottom: 4mm; }",
    ".tp-layout-logo { position: absolute; top: 8mm; right: 10mm; z-index: 5; }",
    ".tp-layout-seal { position: fixed; bottom: 18mm; right: 18mm; opacity: 0.92; mix-blend-mode: multiply; z-index: 5; }",
  );
  const style = `<style id="tp-layout-style">${css.join("\n")}</style>`;
  let out = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${style}</head>`) : `${style}${html}`;
  if (parts.length) out = /<body[^>]*>/i.test(out) ? out.replace(/<body[^>]*>/i, (b) => `${b}${parts.join("")}`) : `${parts.join("")}${out}`;
  return out;
}

/**
 * CSP for every HTML handed to headless Chrome / stored as an HTML fallback: no scripts, no network, no
 * file:// — only inline styles and data: images / fonts.
 */
export const PRINT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

function stripActivePrintContent(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/<(iframe|object|embed|frame|frameset|applet|portal)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(iframe|object|embed|frame|frameset|applet|portal|base|link)\b[^>]*\/?>/gi, "")
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:refresh|content-security-policy)["']?[^>]*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(src|href|srcset|poster|background|action|formaction|xlink:href)\s*=\s*(["'])\s*(?:javascript|file|vbscript):[^"']*\2/gi, "")
    // CSS may only reference inline data: resources (print is offline; CSP blocks the rest, this removes it)
    .replace(/url\(\s*(["']?)\s*(?!data:)[^)]*\)/gi, "url()")
    .replace(/@import\b[^;]*;?/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/file:\/\//gi, "");
}

/** Strip active content and pin a strict CSP as the first element of <head>. */
export function hardenPrintableHtml(html: string): string {
  let doc = stripActivePrintContent(html || "");
  if (!/<html[\s>]/i.test(doc)) doc = `<!DOCTYPE html><html><head></head><body>${doc}</body></html>`;
  if (!/<head[\s>]/i.test(doc)) doc = doc.replace(/<html([^>]*)>/i, "<html$1><head></head>");
  if (!/^\s*<!DOCTYPE/i.test(doc)) doc = `<!DOCTYPE html>\n${doc}`;
  return doc.replace(/<head([^>]*)>/i, `<head$1><meta http-equiv="Content-Security-Policy" content="${PRINT_CSP}">`);
}

const ATTACHMENT_IMG_RE = /(\s(?:src|poster)\s*=\s*)(["'])([^"']*)\2/gi;
const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

const IMAGE_MAGIC: Record<string, (b: Buffer) => boolean> = {
  "image/png": (b) => b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  "image/jpeg": (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/gif": (b) => b.length >= 4 && b.toString("latin1", 0, 4) === "GIF8",
  "image/webp": (b) => b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP",
};

/**
 * Reads one attachment image through a single no-follow file handle: the final component must not be a symlink
 * (O_NOFOLLOW), the opened inode must be a regular, single-link file inside the real attachments root, and the
 * size / magic-byte checks run on the same handle the bytes are read from (no check-then-read race).
 */
function readAttachmentImage(realRoot: string, fileName: string, mime: string): Buffer | null {
  const filePath = path.join(realRoot, fileName);
  if (path.dirname(filePath) !== realRoot) return null;
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size === 0 || stat.size > MAX_INLINE_IMAGE_BYTES) return null;
    const buf = Buffer.alloc(stat.size);
    let off = 0;
    while (off < stat.size) {
      const n = fs.readSync(fd, buf, off, stat.size - off, off);
      if (n <= 0) break;
      off += n;
    }
    const bytes = buf.subarray(0, off);
    return IMAGE_MAGIC[mime]?.(bytes) ? bytes : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * `/api/attachments/<id>/<name>` image sources → inline data urls read from the attachments dir (basename-only,
 * real path inside the real attachments root, no symlink / hard link, raster magic bytes, ≤ 8MB). Any other
 * non-data source is dropped (CSP would block it anyway).
 */
export function inlineAttachmentImages(
  html: string,
  attachmentsDir: string,
  /** principal check, evaluated BEFORE the attachment file is opened (absent = trusted local owner) */
  canRead: (attId: string, name: string) => boolean = () => true,
): string {
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(path.resolve(attachmentsDir));
  } catch {
    realRoot = "";
  }
  return html.replace(ATTACHMENT_IMG_RE, (whole, attr: string, q: string, src: string) => {
    const value = src.trim();
    if (/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(value)) return whole;
    const m = /^\/api\/attachments\/([A-Za-z0-9_-]+)\/([^/?#]+)$/.exec(value);
    if (!m || !realRoot) return "";
    let name: string;
    try {
      name = decodeURIComponent(m[2]!);
    } catch {
      return "";
    }
    if (name !== path.basename(name) || name.includes("..") || name.includes("\\") || name.includes("\0")) return "";
    const mime = IMAGE_MIME[path.extname(name).toLowerCase()];
    if (!mime) return "";
    if (!canRead(m[1]!, name)) return "";
    const bytes = readAttachmentImage(realRoot, `${m[1]}-${name}`, mime);
    return bytes ? `${attr}${q}data:${mime};base64,${bytes.toString("base64")}${q}` : "";
  });
}

/**
 * Attachment images in `html` the render principal may NOT read (same parsing as `inlineAttachmentImages`, no file
 * is opened). A non-zero result refuses the whole export: an image is never silently dropped from a published file.
 */
export function deniedInlineImageCount(html: string, canRead: (attId: string, name: string) => boolean): number {
  let denied = 0;
  for (const m of html.matchAll(ATTACHMENT_IMG_RE)) {
    const ref = /^\/api\/attachments\/([A-Za-z0-9_-]+)\/([^/?#]+)$/.exec(m[3]!.trim());
    if (!ref) continue;
    let name: string;
    try {
      name = decodeURIComponent(ref[2]!);
    } catch {
      continue;
    }
    if (!IMAGE_MIME[path.extname(name).toLowerCase()]) continue;
    if (!canRead(ref[1]!, name)) denied += 1;
  }
  return denied;
}

/** Export refused before rendering (route maps it to `{ ok: false, code }`, never a partial artifact). */
export class PdfExportRefusedError extends Error {
  constructor(
    readonly code: "ATTACHMENT_IMAGE_DENIED",
    message: string,
  ) {
    super(message);
  }
}

const IMAGE_DENIED_MSG = (n: number) => `模板引用了 ${n} 张你无权读取的附件图片，已停止导出（不会去掉图片后继续发布）。`;

export function buildHeadlessChromeArgs(input: { htmlPath: string; pdfPath: string; userDataDir: string }): string[] {
  return [
    "--headless=new",
    "--disable-gpu",
    // Chrome's own sandbox cannot start inside some CI / container hosts; the page itself is inert
    // (CSP without script-src + scripts stripped + network black-holed), so this stays for compatibility.
    "--no-sandbox",
    "--disable-dev-shm-usage",
    // Throwaway profile per render: never share / lock the user's Chrome profile (hang → timeout).
    `--user-data-dir=${input.userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    // Never touch the user's login keychain / password store: on macOS headless Chrome otherwise blocks on the
    // keychain and its exit watchdog kills it (exit 2) after the PDF was written.
    "--use-mock-keychain",
    "--password-store=basic",
    "--disable-extensions",
    "--disable-sync",
    "--disable-background-networking",
    // NB: `--blink-settings=scriptEnabled=false` makes new-headless print-to-pdf produce nothing; scripts are
    // instead stripped and blocked by PRINT_CSP (no script-src ⇒ default-src 'none').
    // Black-hole every network request (DNS + a dead proxy, loopback included) — print is offline-only.
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "--proxy-server=http://127.0.0.1:9",
    "--proxy-bypass-list=<-loopback>",
    "--no-pdf-header-footer",
    `--print-to-pdf=${input.pdfPath}`,
    `file://${encodeURI(input.htmlPath)}`,
  ];
}

function buildSinglePageBodyHtml(data: PdfTemplateData, addPageBreakAfter: boolean): string {
  const isWeekly = data.preset === "weekly_report";
  const subtotal = data.items.reduce((sum, item) => sum + (Number(item.qty) || 0) * (Number(item.unitPrice) || 0), 0);
  const taxAmount = (subtotal * (Number(data.taxRate) || 0)) / 100;
  const grandTotal = subtotal + taxAmount;

  const rowsHtml = data.items
    .map((item, idx) => {
      const lineTotal = (Number(item.qty) || 0) * (Number(item.unitPrice) || 0);
      if (isWeekly) {
        const pct = Math.max(0, Math.min(100, Math.round(Number(item.qty) || 0)));
        return `
          <tr>
            <td class="num col-idx">${idx + 1}</td>
            <td>
              <div class="item-name">${escapeHtml(item.name || "—")}</div>
              ${item.spec ? `<div class="item-spec">${escapeHtml(item.spec)}</div>` : ""}
            </td>
            <td class="num right strong" style="width:120px;">${pct}%</td>
          </tr>`;
      }
      return `
        <tr>
          <td class="num col-idx">${idx + 1}</td>
          <td>
            <div class="item-name">${escapeHtml(item.name || "—")}</div>
            ${item.spec ? `<div class="item-spec">${escapeHtml(item.spec)}</div>` : ""}
          </td>
          <td class="num right">${item.qty}</td>
          <td class="num right">${escapeHtml(formatMoney(item.unitPrice, data.currency))}</td>
          <td class="num right strong">${escapeHtml(formatMoney(lineTotal, data.currency))}</td>
        </tr>`;
    })
    .join("");

  const totalsHtml = isWeekly
    ? ""
    : `
      <div class="totals-wrap">
        <div class="totals-box">
          <div class="totals-row">
            <span>小计 Subtotal</span>
            <span class="num">${escapeHtml(formatMoney(subtotal, data.currency))}</span>
          </div>
          ${
            data.taxRate > 0
              ? `<div class="totals-row">
                  <span>税费 Tax (${data.taxRate}%)</span>
                  <span class="num">${escapeHtml(formatMoney(taxAmount, data.currency))}</span>
                </div>`
              : ""
          }
          <div class="totals-row grand">
            <span>总计 Total</span>
            <span class="num">${escapeHtml(formatMoney(grandTotal, data.currency))}</span>
          </div>
        </div>
      </div>`;

  const breakStyle = addPageBreakAfter ? ' style="page-break-after: always; break-after: page;"' : "";
  return `
  <div class="page"${breakStyle}>
    <div>
      <div class="header">
        <div>
          <div class="subtitle">${escapeHtml(data.docSubtitle || "")}</div>
          <h1 class="title">${escapeHtml(data.docTitle || "3pace PDF")}</h1>
        </div>
        <div class="meta">
          <div class="meta-no">${escapeHtml(data.docNo || "")}</div>
          ${data.issueDate ? `<div>签发日期：${escapeHtml(data.issueDate)}</div>` : ""}
          ${data.dueDate ? `<div>到期 / 截止：${escapeHtml(data.dueDate)}</div>` : ""}
        </div>
      </div>

      <div class="parties">
        <div>
          <div class="party-label">${isWeekly ? "汇报方 FROM" : "开票方 / 甲方 FROM"}</div>
          <div class="party-name">${escapeHtml(data.issuerName || "—")}</div>
          <div class="party-meta">${nl2br(data.issuerMeta || "")}</div>
        </div>
        <div>
          <div class="party-label">${isWeekly ? "抄送 / 状态 TO" : "收票方 / 客户 TO"}</div>
          <div class="party-name">${escapeHtml(data.recipientName || "—")}</div>
          <div class="party-meta">${nl2br(data.recipientMeta || "")}</div>
        </div>
      </div>

      ${data.summaryText ? `<div class="summary-box">${nl2br(data.summaryText)}</div>` : ""}

      <table>
        <thead>
          ${
            isWeekly
              ? `<tr><th style="width:42px;">#</th><th>里程碑 / 工作项</th><th class="right" style="width:120px;">进度</th></tr>`
              : `<tr><th style="width:42px;">#</th><th>项目明细 Description</th><th class="right" style="width:72px;">数量</th><th class="right" style="width:110px;">单价</th><th class="right" style="width:120px;">小计</th></tr>`
          }
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>

      ${totalsHtml}
      ${data.notes ? `<div class="notes"><div class="notes-label">备注 / 条款 Notes</div><div>${nl2br(data.notes)}</div></div>` : ""}
    </div>

    <div class="footer">
      <div class="sig">
        <div class="sig-line"></div>
        <div class="sig-label">${escapeHtml(data.signatureLeftLabel || "")}</div>
      </div>
      <div class="sig">
        <div class="sig-line"></div>
        <div class="sig-label">${escapeHtml(data.signatureRightLabel || "")}</div>
      </div>
    </div>
  </div>`;
}

export function buildPdfDocumentHtml(pages: PdfTemplateData[]): string {
  if (pages.length === 1) {
    const only = pages[0]!;
    if (only.mode === "custom_html" && typeof only.customHtml === "string" && only.customHtml.trim()) {
      return sanitizeCustomPdfHtml(only.customHtml);
    }
  }

  const landscape = Boolean(pages[0]?.landscape);
  const pageOrient = landscape ? "landscape" : "portrait";
  const docTitle = pages[0]?.docTitle || "3pace PDF";

  const bodies = pages
    .map((page, idx) => {
      const hasNext = idx < pages.length - 1;
      if (page.mode === "custom_html" && typeof page.customHtml === "string" && page.customHtml.trim()) {
        const cleaned = sanitizeCustomPdfHtml(page.customHtml);
        const bodyMatch = cleaned.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
        const inner = bodyMatch ? bodyMatch[1]! : cleaned;
        return `<div class="custom-page"${hasNext ? ' style="page-break-after: always; break-after: page;"' : ""}>${inner}</div>`;
      }
      return buildSinglePageBodyHtml(page, hasNext);
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(docTitle)}</title>
<style>
  @page {
    size: A4 ${pageOrient};
    margin: 0;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #111827;
    font-family: "PingFang SC", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page {
    width: ${landscape ? "297mm" : "210mm"};
    min-height: ${landscape ? "210mm" : "297mm"};
    padding: 18mm 18mm 16mm 18mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    padding-bottom: 14px;
    border-bottom: 1.5px solid #111827;
  }
  .subtitle {
    font-size: 9.5px;
    letter-spacing: 0.14em;
    font-weight: 600;
    color: #6B7280;
    text-transform: uppercase;
  }
  .title {
    margin: 4px 0 0 0;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: #111827;
  }
  .meta {
    text-align: right;
    font-size: 11px;
    line-height: 1.65;
    color: #374151;
    font-variant-numeric: tabular-nums;
  }
  .meta-no {
    font-size: 13px;
    font-weight: 650;
    color: #111827;
  }
  .parties {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 20px;
    margin-top: 18px;
    padding: 12px 14px;
    background: #F9FAFB;
    border: 0.5px solid #E5E7EB;
    border-radius: 8px;
  }
  .party-label {
    font-size: 10px;
    font-weight: 600;
    color: #6B7280;
    letter-spacing: 0.04em;
    margin-bottom: 4px;
  }
  .party-name {
    font-size: 13px;
    font-weight: 600;
    color: #111827;
    margin-bottom: 3px;
  }
  .party-meta {
    font-size: 11px;
    color: #4B5563;
    line-height: 1.5;
  }
  .summary-box {
    margin-top: 16px;
    padding: 12px 14px;
    border-left: 2.5px solid #111827;
    background: #FAFAFA;
    font-size: 11.5px;
    line-height: 1.7;
    color: #374151;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 18px;
    font-size: 11.5px;
  }
  thead th {
    text-align: left;
    padding: 8px 10px;
    background: #F3F4F6;
    border-top: 0.75px solid #D1D5DB;
    border-bottom: 0.75px solid #D1D5DB;
    font-size: 10.5px;
    font-weight: 600;
    color: #374151;
  }
  tbody td {
    padding: 9px 10px;
    border-bottom: 0.5px solid #E5E7EB;
    vertical-align: top;
  }
  .col-idx { color: #9CA3AF; width: 42px; }
  .item-name { font-weight: 500; color: #111827; }
  .item-spec { font-size: 10.5px; color: #6B7280; margin-top: 2px; }
  .num { font-variant-numeric: tabular-nums; }
  .right { text-align: right; }
  .strong { font-weight: 600; color: #111827; }
  .totals-wrap {
    display: flex;
    justify-content: flex-end;
    margin-top: 16px;
  }
  .totals-box {
    width: 240px;
    font-size: 11.5px;
  }
  .totals-row {
    display: flex;
    justify-content: space-between;
    padding: 5px 0;
    color: #4B5563;
  }
  .totals-row.grand {
    margin-top: 6px;
    padding-top: 8px;
    border-top: 1.5px solid #111827;
    font-size: 14px;
    font-weight: 700;
    color: #111827;
  }
  .notes {
    margin-top: 20px;
    padding: 12px 14px;
    border-radius: 8px;
    background: #F9FAFB;
    border: 0.5px solid #E5E7EB;
    font-size: 11px;
    line-height: 1.65;
    color: #4B5563;
  }
  .notes-label {
    font-size: 10px;
    font-weight: 600;
    color: #6B7280;
    margin-bottom: 4px;
    letter-spacing: 0.04em;
  }
  .footer {
    margin-top: 28px;
    padding-top: 16px;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 40px;
  }
  .sig-line {
    height: 36px;
    border-bottom: 0.75px solid #9CA3AF;
    margin-bottom: 6px;
  }
  .sig-label {
    font-size: 10.5px;
    color: #6B7280;
  }
</style>
</head>
<body>
${bodies}
</body>
</html>`;
}

export function detectHeadlessChromePath(): string | null {
  // the same global switch as the doc export (`resolveChromeBinaryPath`): disabled → html_only fallback
  if (process.env.THREE_PACE_DISABLE_CHROME_PDF === "1") return null;
  const candidates = [
    process.env.CHROME_PATH?.trim() || "",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore inaccessible candidate
    }
  }
  return null;
}

function sanitizePdfFilename(raw: string, ext: ".pdf" | ".html"): string {
  const cleaned = path
    .basename(raw || "document")
    .replace(/\.(pdf|html?)$/i, "")
    .replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return `${cleaned || "document"}${ext}`;
}

function isPdfTemplateCandidateDoc(doc: DocItem): boolean {
  if (doc.kind === "pdf_template") return true;
  if (doc.kind !== "doc" || typeof doc.content !== "string") return false;
  const trimmed = doc.content.trim();
  if (!trimmed) return false;
  if (isRawHtmlDocument(trimmed)) return true;
  if (!trimmed.startsWith("{")) return false;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    return Boolean(
      parsed &&
        typeof parsed === "object" &&
        (Array.isArray(parsed.pages) ||
          typeof parsed.docNo === "string" ||
          typeof parsed.docTitle === "string" ||
          typeof parsed.preset === "string"),
    );
  } catch {
    return false;
  }
}

function resolveTargetDoc(docs: DocItem[], docId?: string, docTitle?: string): DocItem | null {
  const trimmedId = typeof docId === "string" ? docId.trim() : "";
  if (trimmedId) {
    return docs.find((d) => d.id === trimmedId) ?? null;
  }
  const trimmedTitle = typeof docTitle === "string" ? docTitle.trim().toLowerCase() : "";
  if (!trimmedTitle) return null;

  const candidates = docs.filter(isPdfTemplateCandidateDoc);
  const exact = candidates.find((d) => d.title.trim().toLowerCase() === trimmedTitle);
  if (exact) return exact;
  const partial = candidates.find(
    (d) =>
      d.title.trim().toLowerCase().includes(trimmedTitle) ||
      trimmedTitle.includes(d.title.trim().toLowerCase()),
  );
  if (partial) return partial;
  return docs.find((d) => d.title.trim().toLowerCase().includes(trimmedTitle)) ?? null;
}

export type ChromeExec = (bin: string, args: string[], opts: { timeout: number }) => Promise<unknown>;

// Bounded: a complete PDF ends the run (Chrome may linger after printing), one deadline kills the process group,
// and the stderr tail travels with the error into the `chrome_exit` diagnostic.
const defaultChromeExec: ChromeExec = (bin, args, opts) => runChromePrintBounded(bin, args, { timeoutMs: opts.timeout });

export interface ChromeRenderDiagnostic {
  stage: "chrome_exit" | "no_pdf" | "not_pdf" | "publish_refused";
  code?: unknown;
  signal?: unknown;
  message?: string;
  stderr?: string;
}

function readPdfMagic(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const headerBuf = Buffer.alloc(5);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, headerBuf, 0, 5, 0);
  } finally {
    fs.closeSync(fd);
  }
  return headerBuf.toString("ascii") === "%PDF-";
}

/**
 * Why a freshly rendered PDF may not be published at `dest`, or null when it may. The output directory must be a
 * real directory (not a symlink) and the destination must not exist at all (no overwrite, no write through a
 * symlink); the final `link` is exclusive as well, so a racing writer can only make the publish fail.
 */
export function outputDirBlocker(dir: string): string | null {
  let dirStat: fs.Stats;
  try {
    dirStat = fs.lstatSync(dir);
  } catch {
    return "output directory does not exist";
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return "output directory is not a real directory";
  return null;
}

/**
 * Why `dir` is not a directory under `root` reached through real directories only (no symlinked component, no
 * `..`), or null. `root` itself may sit behind symlinks (e.g. macOS /var → /private/var); only the part below it is
 * constrained.
 */
function rootBoundBlocker(dir: string, root: string): string | null {
  const absRoot = path.resolve(root);
  const rel = path.relative(absRoot, path.resolve(dir));
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return "output directory is outside the trusted data root";
  let cur = absRoot;
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch {
      return "output directory does not exist";
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return "output path has a symlinked or non-directory component";
  }
  try {
    if (fs.realpathSync(dir) !== path.join(fs.realpathSync(absRoot), rel)) return "output directory resolves outside the trusted data root";
  } catch {
    return "output directory does not exist";
  }
  return null;
}

function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function publishBlocker(dest: string, root?: string): string | null {
  const dir = path.dirname(dest);
  const dirRefusal = outputDirBlocker(dir);
  if (dirRefusal) return dirRefusal;
  if (root) {
    const bound = rootBoundBlocker(dir, root);
    if (bound) return bound;
  }
  try {
    fs.lstatSync(dest);
    return "destination already exists";
  } catch {
    return null;
  }
}

let publishRaceHook: (() => void) | null = null;
let publishRaceHookAfterLink: (() => void) | null = null;
let stagingRaceHook: (() => void) | null = null;
/**
 * Test-only: simulates a racing directory swap — right before the publishing link (after the final validation,
 * default), right after it, or right after the `.export-staging` directory was validated (before anything is
 * created or copied into it).
 */
export function setPublishRaceHookForTests(
  hook: (() => void) | null,
  phase: "before_link" | "after_link" | "after_staging_validate" = "before_link",
): void {
  if (!hook) {
    publishRaceHook = null;
    publishRaceHookAfterLink = null;
    stagingRaceHook = null;
    return;
  }
  if (phase === "after_link") publishRaceHookAfterLink = hook;
  else if (phase === "after_staging_validate") stagingRaceHook = hook;
  else publishRaceHook = hook;
}

type DirIdentity = { dev: number; ino: number };
function dirIdentityBlocker(dir: string, id: DirIdentity, root?: string): string | null {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch {
    return "output directory disappeared during publish";
  }
  if (st.isSymbolicLink() || !st.isDirectory() || st.dev !== id.dev || st.ino !== id.ino) return "output directory was replaced during publish";
  return root ? rootBoundBlocker(dir, root) : null;
}

/**
 * Exclusive, atomic publish of a validated file, bound to the validated output directory:
 *  1. `dest`'s directory is a real directory (under `root`, through real directories only) and `dest` is free;
 *  2. the content is staged in a private dir (under `root` when given: same filesystem, never inside `dest`'s dir);
 *  3. the directory identity (dev/ino) captured at validation is re-checked, then `dest` is hard-linked
 *     exclusively (EEXIST instead of overwrite) and the identity is checked again;
 *  4. on any mismatch the published link is removed (only if it is still OUR inode) and the publish is refused.
 * Readers never see a partial file at `dest`.
 */
function publishExclusive(src: string, dest: string, root?: string): string | null {
  const blocker = publishBlocker(dest, root);
  if (blocker) return blocker;
  // every step below uses process.chdir to bind relative names to validated directory OBJECTS
  if (!isMainThread) return "bound publish requires the main thread";
  const dir = path.dirname(dest);
  const dirStat = fs.lstatSync(dir);
  const id: DirIdentity = { dev: dirStat.dev, ino: dirStat.ino };
  const stagingParent = root ? path.join(root, ".export-staging") : dir;
  const name = path.basename(dest);
  const prevCwd = process.cwd();
  let stagingId: DirIdentity;
  let stagingName: string | null = null; // relative to the bound staging parent
  let stagedIno = -1;
  let linked = false;
  try {
    if (root) {
      // the staging dir gets the SAME binding as the output dir: a real directory under the trusted root, reached
      // through real directories only — checked before anything is created inside or copied into it
      if (!fs.existsSync(stagingParent) && !isSymlink(stagingParent)) fs.mkdirSync(stagingParent, { mode: 0o700 });
      const stagingRefusal = outputDirBlocker(stagingParent) ?? rootBoundBlocker(stagingParent, root);
      if (stagingRefusal) return `staging ${stagingRefusal}`;
    }
    const sp = fs.lstatSync(stagingParent);
    if (sp.isSymbolicLink() || !sp.isDirectory()) return "staging directory is not a real directory";
    stagingId = { dev: sp.dev, ino: sp.ino };
    stagingRaceHook?.();
    // Bind mkdtemp + copy to the validated staging directory OBJECT: enter it, prove it is the validated inode,
    // then use relative names only — a swap of the path after validation can no longer redirect any write.
    process.chdir(stagingParent);
    const st = fs.statSync(".");
    if (st.dev !== stagingId.dev || st.ino !== stagingId.ino) return "staging directory changed before staging";
    if (root && dirIdentityBlocker(stagingParent, stagingId, root)) return "staging directory changed before staging";
    stagingName = fs.mkdtempSync(root ? "pub-" : `.${name}.`);
    const stagedRel = path.join(stagingName, "staged");
    fs.copyFileSync(src, stagedRel, fs.constants.COPYFILE_EXCL);
    stagedIno = fs.lstatSync(stagedRel).ino;
    // the link source is addressed by path; it is accepted only if it still resolves to OUR staged inode in the
    // validated staging directory (checked here and again on the published name)
    const stagedAbs = path.join(stagingParent, stagingName, "staged");
    if (dirIdentityBlocker(stagingParent, stagingId, root)) return "staging directory changed during staging";
    // Bind every following operation to the validated output directory OBJECT: after chdir, relative names
    // resolve against the directory itself (its inode), not against `dir` as a path, so a later rename / symlink
    // swap of `dir` can neither redirect the link nor hide it from the rollback.
    process.chdir(dir);
    const here = fs.statSync(".");
    if (here.dev !== id.dev || here.ino !== id.ino) return "output directory changed before publish";
    const before = dirIdentityBlocker(dir, id, root);
    if (before) return before;
    if (fs.lstatSync(stagedAbs).ino !== stagedIno) return "staged file changed before publish";
    publishRaceHook?.();
    fs.linkSync(stagedAbs, name);
    linked = true;
    publishRaceHookAfterLink?.();
    const after = dirIdentityBlocker(dir, id, root);
    if (after) return after;
    if (fs.lstatSync(name).ino !== stagedIno) return "published file does not match the staged file";
    linked = false; // keep it
    return null;
  } catch (err) {
    return err instanceof Error ? err.message.slice(0, 200) : String(err);
  } finally {
    if (linked) {
      // refused after linking: remove OUR link from the validated directory object (cwd), wherever it now lives
      try {
        if (fs.lstatSync(name).ino === stagedIno) fs.unlinkSync(name);
      } catch {
        // nothing to remove
      }
    }
    if (stagingName) {
      // remove the private staging dir through the validated staging directory object only
      try {
        process.chdir(stagingParent);
        const st = fs.statSync(".");
        if (st.dev === stagingId!.dev && st.ino === stagingId!.ino) fs.rmSync(stagingName, { recursive: true, force: true });
      } catch {
        // ignore staging cleanup failure
      }
    }
    try {
      process.chdir(prevCwd);
    } catch {
      // previous cwd vanished; keep the process somewhere stable
      process.chdir(os.tmpdir());
    }
  }
}

/**
 * Exclusive, root-bound publish of an already rendered PDF buffer (ordinary doc export): same path as the
 * template artifacts — private temp file, then `publishExclusive` (never overwrite, directory identity bound).
 * Returns null on success or the refusal reason.
 */
export function publishBufferExclusive(content: Buffer, dest: string, root: string): string | null {
  const blocker = publishBlocker(dest, root);
  if (blocker) return blocker;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pdf-publish-"));
  try {
    const src = path.join(dir, "artifact.pdf");
    fs.writeFileSync(src, content, { flag: "wx" });
    return publishExclusive(src, dest, root);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Exclusive publish of in-memory content (the HTML fallback) through the SAME bound path as PDFs: written to a
 * private temp file first, then `publishExclusive` (real output directory under the trusted root, identity-bound,
 * never overwrite).
 */
function publishFileExclusive(content: string, dest: string, root?: string): string | null {
  const blocker = publishBlocker(dest, root);
  if (blocker) return blocker;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pdf-fallback-"));
  try {
    const src = path.join(dir, "fallback.html");
    fs.writeFileSync(src, content, { encoding: "utf8", flag: "wx" });
    return publishExclusive(src, dest, root);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Render HTML to a vector PDF with headless Chrome. The HTML is hardened (CSP, no scripts / file:// /
 * network) and written alone into a private per-render temp dir; Chrome prints into that same private dir with a
 * separate throwaway profile, and never touches `outputPdfPath`. Only a PDF produced by THIS render and validated
 * (`%PDF-` magic) is then published to `outputPdfPath` — exclusively (an existing file or symlink there is never
 * overwritten or followed) and atomically. Returns false (caller falls back) when Chrome is missing, nothing valid
 * was produced, or the publish was refused. A non-zero Chrome exit AFTER a valid PDF was written (headless exit
 * watchdog) still counts as success; every failure is reported through `onDiagnostic`.
 */
export async function renderHtmlToPdfFile(
  html: string,
  outputPdfPath: string,
  opts: {
    chromePath?: string | null;
    exec?: ChromeExec;
    timeoutMs?: number;
    onDiagnostic?: (d: ChromeRenderDiagnostic) => void;
    /** publish only into a directory under this root reached through real directories (the data dir) */
    trustedRoot?: string;
  } = {},
): Promise<boolean> {
  const chromePath = opts.chromePath === undefined ? detectHeadlessChromePath() : opts.chromePath;
  if (!chromePath) return false;
  const report = (d: ChromeRenderDiagnostic) => {
    if (opts.onDiagnostic) opts.onDiagnostic(d);
    else console.warn("[pdf-template-render] chrome", JSON.stringify(d));
  };
  // Fail fast (before spending a Chrome run) when the destination can never be published.
  const early = publishBlocker(outputPdfPath, opts.trustedRoot);
  if (early) {
    report({ stage: "publish_refused", message: early });
    return false;
  }

  const htmlDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pdf-html-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pdf-out-"));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pdf-profile-"));
  const tmpHtmlPath = path.join(htmlDir, "template.html");
  const tmpPdfPath = path.join(outDir, "render.pdf");
  try {
    fs.writeFileSync(tmpHtmlPath, hardenPrintableHtml(html), "utf8");
    try {
      await (opts.exec ?? defaultChromeExec)(
        chromePath,
        buildHeadlessChromeArgs({ htmlPath: tmpHtmlPath, pdfPath: tmpPdfPath, userDataDir: profileDir }),
        { timeout: opts.timeoutMs ?? 25_000 },
      );
    } catch (err) {
      const e = err as { code?: unknown; signal?: unknown; message?: string; stderr?: unknown };
      report({
        stage: "chrome_exit",
        code: e?.code,
        signal: e?.signal,
        message: e?.message?.slice(0, 300),
        stderr: typeof e?.stderr === "string" ? e.stderr.slice(-2000) : e?.stderr instanceof Buffer ? e.stderr.toString("utf8").slice(-2000) : undefined,
      });
    }
    let outStat: fs.Stats | null = null;
    try {
      outStat = fs.lstatSync(tmpPdfPath);
    } catch {
      outStat = null;
    }
    if (!outStat || !outStat.isFile()) {
      report({ stage: "no_pdf", message: `no output file at ${tmpPdfPath}` });
      return false;
    }
    if (!readPdfMagic(tmpPdfPath)) {
      report({ stage: "not_pdf", message: `output is not a PDF (${outStat.size} bytes)` });
      return false;
    }
    const refused = publishExclusive(tmpPdfPath, outputPdfPath, opts.trustedRoot);
    if (refused) {
      report({ stage: "publish_refused", message: refused });
      return false;
    }
    return true;
  } catch (err) {
    report({ stage: "no_pdf", message: err instanceof Error ? err.message.slice(0, 300) : String(err) });
    return false;
  } finally {
    for (const dir of [htmlDir, outDir, profileDir]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
}

/**
 * `/api/docs/:id/export-pdf` for pdf_template docs. The server is the trust boundary: request HTML is treated as
 * untrusted and goes through the same pipeline as the bot render tool — attachment images inlined only from the
 * real attachments dir, active content / remote + file:// URLs stripped, strict CSP — then the offline Chrome
 * renderer. Without a request body it renders the template's own pages (layout + saved variables).
 */
export async function exportPdfTemplateToPdf(
  dataDir: string,
  doc: DocItem,
  opts: { html?: string; filename?: string; canReadAttachment?: AttachmentReadCheck } = {},
  render: { chromePath?: string | null; exec?: ChromeExec; timeoutMs?: number } = {},
): Promise<ExportPdfResult> {
  const attachmentsDir = path.join(dataDir, "attachments");
  let source = typeof opts.html === "string" && opts.html.trim() ? opts.html : "";
  if (!source) {
    const parsed = parsePdfTemplateDocument(doc.content, doc.title);
    const pages = parsed.pages.map((p) => applyPdfTemplateOverrides(p.data, undefined, parsed.layout));
    source = applyTemplateLayoutToHtml(buildPdfDocumentHtml(pages), parsed.layout);
  }
  fs.mkdirSync(attachmentsDir, { recursive: true });
  // A symlinked / non-directory attachments dir: never read through it and never publish into it.
  const unsafeDir = outputDirBlocker(attachmentsDir) ?? rootBoundBlocker(attachmentsDir, dataDir);
  // Image authorization runs BEFORE any fallback: an unsafe dir must not turn a denied image into a silent drop.
  if (opts.canReadAttachment) {
    const denied = deniedInlineImageCount(source, opts.canReadAttachment);
    if (denied > 0) throw new PdfExportRefusedError("ATTACHMENT_IMAGE_DENIED", IMAGE_DENIED_MSG(denied));
  }
  // Track 7 hardening, then Track 1's fixed-point isolation (one server CSP head first; glued http-equiv / void
  // link-base / scripts removed) — the same isolated HTML is the Chrome input, the fallback and the download
  const html = isolateTemplateHtml(hardenPrintableHtml(inlineAttachmentImages(source, attachmentsDir, unsafeDir ? () => false : opts.canReadAttachment)));
  const filename = sanitizePdfFilename(opts.filename?.trim() || doc.title || doc.id, ".pdf");
  if (unsafeDir) {
    console.warn("[pdf-template-export] publish refused:", unsafeDir);
    return { ok: true, filename, url: null, filePath: null, pdfBuffer: null, html, htmlFallback: html, engine: "html_only", isolated: true };
  }
  // Unique per export (same storage / url contract as render_pdf_template): attachments/<attId>-<filename>,
  // served at /api/attachments/<attId>/<filename>. Same-name exports never collide with or replace older ones.
  const attId = `att_${crypto.randomBytes(8).toString("hex")}`;
  const filePath = path.join(attachmentsDir, `${attId}-${filename}`);
  let recorded = true;
  try {
    // committed before publish: an artifact never exists without its source record
    recordExportArtifact(dataDir, path.basename(filePath), { docId: doc.id });
  } catch (err) {
    recorded = false;
    console.warn("[pdf-template-export] source record failed, not publishing:", err instanceof Error ? err.message : err);
  }
  const ok = recorded && (await renderHtmlToPdfFile(html, filePath, { ...render, trustedRoot: dataDir }));
  if (!ok && recorded) removeExportArtifact(dataDir, path.basename(filePath));
  if (ok) {
    return {
      ok: true,
      filename,
      url: `/api/attachments/${encodeURIComponent(attId)}/${encodeURIComponent(filename)}`,
      filePath,
      pdfBuffer: fs.readFileSync(filePath),
      html,
      engine: "chrome_pdf",
      isolated: true,
    };
  }
  // Nothing was published by this export (publish is exclusive), so there is nothing of ours to remove.
  return { ok: true, filename, url: null, filePath: null, pdfBuffer: null, html, htmlFallback: html, engine: "html_only", isolated: true };
}

export async function renderPdfTemplateAndSend(
  store: ThreePaceStore,
  input: RenderPdfTemplateInput,
): Promise<RenderPdfTemplateResult> {
  const snap = store.getSnapshot();
  let selectedPages: PdfTemplateData[] = [];
  let resolvedPageName = "";
  let defaultTitle = "document";
  let layout: PdfTemplateLayout | undefined;

  // Identity: the session-bound bot (no "first bot" fallback). The receiving thread is resolved up front because
  // its members are part of the authorisation.
  const bot = input.botId ? snap.bots.find((b) => b.id === input.botId) : undefined;
  if (!bot) return { ok: false, code: "BOT_IDENTITY_REQUIRED", error: "render_pdf_template 需要已验证的 Bot 身份" };
  const candidateThreadId =
    input.sendToThread === false
      ? null
      : ((input.threadId && snap.threads.some((t) => t.id === input.threadId) ? input.threadId : null) ??
        (input.projectId
          ? snap.threads.find((t) => t.projectId === input.projectId && t.kind === "group")?.id ?? null
          : null) ??
        bot.dmThreadId ??
        null);
  let canReadAttachment: AttachmentReadCheck = attachmentReadPolicy(snap, {
    actor: botRenderActor(snap, bot),
    doc: null,
    threadId: candidateThreadId,
    dataDir: store.dataDir,
  });
  let sourceDocId: string | null = null;

  if (typeof input.customHtml === "string" && input.customHtml.trim() && !input.docId && !input.docTitle) {
    selectedPages = [
      {
        ...createDefaultPdfTemplateData("自定义文档"),
        mode: "custom_html",
        customHtml: input.customHtml,
      },
    ];
    resolvedPageName = "custom_html";
    defaultTitle = "document";
  } else {
    const doc = resolveTargetDoc(snap.docs, input.docId, input.docTitle);
    if (!doc) {
      const available = snap.docs
        .filter(isPdfTemplateCandidateDoc)
        .map((d) => `${d.title} (${d.id})`)
        .slice(0, 10);
      return {
        ok: false,
        error: `未找到匹配的 PDF 模板文档（docId=${input.docId ?? ""}, docTitle=${input.docTitle ?? ""}）。可用模板：${available.join("、") || "无"}`,
      };
    }

    // Authorise BEFORE the template is parsed, any attachment is opened or any artifact is written.
    const auth = authorizeBotTemplateRender(store, doc, bot, candidateThreadId);
    if (!auth.ok) {
      return {
        ok: false,
        code: typeof auth.body.code === "string" ? auth.body.code : "FORBIDDEN_NEEDS_APPROVAL",
        error: typeof auth.body.reason === "string" ? auth.body.reason : `无权渲染《${doc.title}》`,
        approval: auth.body,
      };
    }
    canReadAttachment = attachmentReadPolicy(snap, { actor: botRenderActor(snap, bot), doc, threadId: candidateThreadId, dataDir: store.dataDir });
    sourceDocId = doc.id;

    defaultTitle = doc.title || "document";
    const parsedDoc = parsePdfTemplateDocument(doc.content, doc.title);
    layout = parsedDoc.layout;

    if (input.allPages === true || input.pageIndex === -1) {
      selectedPages = parsedDoc.pages.map((p) => p.data);
      resolvedPageName = parsedDoc.pages.map((p) => p.name).join(" + ");
    } else if (typeof input.pageName === "string" && input.pageName.trim()) {
      const needle = input.pageName.trim().toLowerCase();
      const matched =
        parsedDoc.pages.find((p) => p.name.trim().toLowerCase() === needle) ??
        parsedDoc.pages.find(
          (p) =>
            p.name.trim().toLowerCase().includes(needle) ||
            needle.includes(p.name.trim().toLowerCase()),
        );
      if (!matched) {
        return {
          ok: false,
          error: `模板「${doc.title}」中未找到页面「${input.pageName}」。可用页面：${parsedDoc.pages.map((p) => p.name).join("、")}`,
        };
      }
      selectedPages = [matched.data];
      resolvedPageName = matched.name;
    } else if (typeof input.pageIndex === "number" && Number.isInteger(input.pageIndex) && input.pageIndex >= 0) {
      const matched = parsedDoc.pages[input.pageIndex];
      if (!matched) {
        return {
          ok: false,
          error: `pageIndex=${input.pageIndex} 超出范围（共 ${parsedDoc.pages.length} 页）`,
        };
      }
      selectedPages = [matched.data];
      resolvedPageName = matched.name;
    } else {
      const active =
        parsedDoc.pages.find((p) => p.id === parsedDoc.activePageId) ?? parsedDoc.pages[0]!;
      selectedPages = [active.data];
      resolvedPageName = active.name;
    }

    if (typeof input.customHtml === "string" && input.customHtml.trim()) {
      selectedPages = selectedPages.map((p) => ({
        ...p,
        mode: "custom_html",
        customHtml: input.customHtml,
      }));
    }
  }

  // Bind overrides / {{variables}} onto the raw template pages; `overrides.batch` → one copy per row.
  // An explicit input.customHtml keeps precedence over overrides.customHtml (pre-Track-7 behaviour).
  const effectiveOverrides =
    typeof input.customHtml === "string" && input.customHtml.trim() && input.overrides
      ? { ...input.overrides, customHtml: undefined }
      : input.overrides;
  selectedPages =
    effectiveOverrides && Array.isArray(effectiveOverrides.batch) && effectiveOverrides.batch.length > 0
      ? expandBatchPages(selectedPages, effectiveOverrides, layout)
      : selectedPages.map((p) => applyPdfTemplateOverrides(p, effectiveOverrides, layout));

  const attachmentsDirForInline = path.join(store.dataDir, "attachments");
  fs.mkdirSync(attachmentsDirForInline, { recursive: true });
  // Inline reads and both publishes (PDF and HTML fallback) go through this directory: if it is a symlink or not
  // a real directory, stop before reading anything through it.
  const dirRefusal = outputDirBlocker(attachmentsDirForInline) ?? rootBoundBlocker(attachmentsDirForInline, store.dataDir);
  if (dirRefusal) return { ok: false, code: "PUBLISH_REFUSED", error: `导出目录不安全，已停止：${dirRefusal}` };
  const templateHtml = applyTemplateLayoutToHtml(buildPdfDocumentHtml(selectedPages), layout);
  const deniedImages = deniedInlineImageCount(templateHtml, canReadAttachment);
  if (deniedImages > 0) return { ok: false, code: "ATTACHMENT_IMAGE_DENIED", error: IMAGE_DENIED_MSG(deniedImages) };
  const html = hardenPrintableHtml(inlineAttachmentImages(templateHtml, attachmentsDirForInline, canReadAttachment));

  const attId = `att_${crypto.randomBytes(6).toString("hex")}`;
  const attachmentsDir = path.join(store.dataDir, "attachments");
  fs.mkdirSync(attachmentsDir, { recursive: true });

  const baseNameHint =
    (typeof input.filename === "string" && input.filename.trim()) ||
    (selectedPages[0]?.docNo ? `${resolvedPageName || defaultTitle}-${selectedPages[0].docNo}` : resolvedPageName || defaultTitle);

  const pdfFilename = sanitizePdfFilename(baseNameHint, ".pdf");
  const pdfLocalPath = path.join(attachmentsDir, `${attId}-${pdfFilename}`);

  // The source record is committed BEFORE anything is published (an artifact never exists without it) and rolled
  // back when nothing was published.
  const recordOrFail = (file: string): RenderPdfTemplateResult | null => {
    try {
      recordExportArtifact(store.dataDir, path.basename(file), { docId: sourceDocId, threadId: candidateThreadId });
      return null;
    } catch (err) {
      return { ok: false, code: "EXPORT_RECORD_FAILED", error: `导出登记写入失败，已停止：${err instanceof Error ? err.message.slice(0, 160) : String(err)}` };
    }
  };
  const pdfRecordFailure = recordOrFail(pdfLocalPath);
  if (pdfRecordFailure) return pdfRecordFailure;

  let publishRefusal: string | null = null;
  const renderedPdf = await renderHtmlToPdfFile(html, pdfLocalPath, {
    ...input.renderOptions,
    trustedRoot: store.dataDir,
    onDiagnostic: (d) => {
      if (d.stage === "publish_refused") publishRefusal = d.message ?? "publish refused";
      else console.warn("[pdf-template-render] chrome", JSON.stringify(d));
    },
  });

  let finalFilename = pdfFilename;
  let finalLocalPath = pdfLocalPath;
  let mimeType = "application/pdf";
  let fallback: "html" | undefined;

  if (!renderedPdf) {
    removeExportArtifact(store.dataDir, path.basename(pdfLocalPath));
    // The output directory refused the PDF (symlink / not a real directory / existing name): stop — the HTML
    // fallback would go to the same place.
    if (publishRefusal) return { ok: false, code: "PUBLISH_REFUSED", error: `导出目录不安全，已停止：${publishRefusal}` };
    finalFilename = sanitizePdfFilename(baseNameHint, ".html");
    finalLocalPath = path.join(attachmentsDir, `${attId}-${finalFilename}`);
    const htmlRecordFailure = recordOrFail(finalLocalPath);
    if (htmlRecordFailure) return htmlRecordFailure;
    const refused = publishFileExclusive(html, finalLocalPath, store.dataDir);
    if (refused) {
      removeExportArtifact(store.dataDir, path.basename(finalLocalPath));
      return { ok: false, code: "PUBLISH_REFUSED", error: `导出目录不安全，已停止：${refused}` };
    }
    mimeType = "text/html; charset=utf-8";
    fallback = "html";
  }

  const stat = fs.statSync(finalLocalPath);
  const url = `/api/attachments/${encodeURIComponent(attId)}/${encodeURIComponent(finalFilename)}`;

  const attachment: ChatAttachment = {
    id: attId,
    name: finalFilename,
    mimeType,
    sizeBytes: stat.size,
    kind: "file",
    url,
    localPath: finalLocalPath,
  };

  let postedMessageId: string | null = null;
  let postedMsg: Message | null = null;
  let postedThreadId: string | null = null;

  if (input.sendToThread !== false) {
    if (candidateThreadId) {
      const caption =
        typeof input.messageText === "string" && input.messageText.trim()
          ? input.messageText.trim()
          : `已生成 ${fallback ? "HTML" : "PDF"} 文件：${finalFilename}`;

      const res = store.mutate<{ msg: Message; threadId: string } | null>(
        "render_pdf_template_post",
        (draft, helpers) => {
          const thread = draft.threads.find((t) => t.id === candidateThreadId);
          if (!thread) return null;
          const now = Date.now();
          const msg: Message = {
            id: makeId("msg"),
            threadId: candidateThreadId,
            role: "bot",
            senderBotId: bot?.id,
            senderName: bot?.name ?? "AI 助手",
            kind: "text",
            text: caption,
            attachments: [attachment],
            createdAt: now,
          };
          (draft.messagesByThread[candidateThreadId] ??= []).push(msg);
          thread.hidden = false;
          thread.lastMessagePreview = caption || `[附件] ${finalFilename}`;
          thread.lastMessageAt = now;
          helpers.emitMessage(msg);
          return { msg, threadId: candidateThreadId };
        },
      );

      if (res) {
        postedMessageId = res.msg.id;
        postedMsg = res.msg;
        postedThreadId = res.threadId;
      }
    }
  }

  if (postedMsg && postedThreadId) {
    pushMessageToP2pIfRegistered(store, postedThreadId, postedMsg);
  }

  return {
    ok: true,
    attachmentId: attId,
    url,
    localPath: finalLocalPath,
    filename: finalFilename,
    sizeBytes: stat.size,
    pageName: resolvedPageName,
    postedMessageId,
    ...(fallback ? { fallback } : {}),
  };
}
