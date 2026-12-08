import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ChatAttachment, DocItem, Message } from "@3pace/shared";
import { pushMessageToP2pIfRegistered } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";

const execFileAsync = promisify(execFile);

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
  botId?: string;
  threadId?: string;
  projectId?: string | null;
}

export interface RenderPdfTemplateResult {
  ok: boolean;
  error?: string;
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
        return { pages, activePageId };
      }
    }
    const single = normalizePdfTemplateData(parsed, fallbackTitle);
    return {
      pages: [{ id: "page-1", name: single.docTitle || fallbackTitle || "第 1 页", data: single }],
      activePageId: "page-1",
    };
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
): PdfTemplateData {
  if (!overrides || typeof overrides !== "object") return { ...base, items: [...base.items] };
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
  return next;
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

async function renderHtmlToPdfFile(html: string, outputPdfPath: string): Promise<boolean> {
  const chromePath = detectHeadlessChromePath();
  if (!chromePath) return false;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pdf-"));
  const tmpHtmlPath = path.join(tmpDir, "template.html");
  try {
    fs.writeFileSync(tmpHtmlPath, html, "utf8");
    const fileUrl = `file://${encodeURI(tmpHtmlPath)}`;
    await execFileAsync(
      chromePath,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--no-pdf-header-footer",
        `--print-to-pdf=${outputPdfPath}`,
        fileUrl,
      ],
      { timeout: 25_000 },
    );
    if (!fs.existsSync(outputPdfPath)) return false;
    const headerBuf = Buffer.alloc(5);
    const fd = fs.openSync(outputPdfPath, "r");
    try {
      fs.readSync(fd, headerBuf, 0, 5, 0);
    } finally {
      fs.closeSync(fd);
    }
    return headerBuf.toString("ascii") === "%PDF-";
  } catch {
    return false;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

export async function renderPdfTemplateAndSend(
  store: ThreePaceStore,
  input: RenderPdfTemplateInput,
): Promise<RenderPdfTemplateResult> {
  const snap = store.getSnapshot();
  let selectedPages: PdfTemplateData[] = [];
  let resolvedPageName = "";
  let defaultTitle = "document";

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

    defaultTitle = doc.title || "document";
    const parsedDoc = parsePdfTemplateDocument(doc.content, doc.title);

    if (input.allPages === true || input.pageIndex === -1) {
      selectedPages = parsedDoc.pages.map((p) => applyPdfTemplateOverrides(p.data, input.overrides));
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
      selectedPages = [applyPdfTemplateOverrides(matched.data, input.overrides)];
      resolvedPageName = matched.name;
    } else if (typeof input.pageIndex === "number" && Number.isInteger(input.pageIndex) && input.pageIndex >= 0) {
      const matched = parsedDoc.pages[input.pageIndex];
      if (!matched) {
        return {
          ok: false,
          error: `pageIndex=${input.pageIndex} 超出范围（共 ${parsedDoc.pages.length} 页）`,
        };
      }
      selectedPages = [applyPdfTemplateOverrides(matched.data, input.overrides)];
      resolvedPageName = matched.name;
    } else {
      const active =
        parsedDoc.pages.find((p) => p.id === parsedDoc.activePageId) ?? parsedDoc.pages[0]!;
      selectedPages = [applyPdfTemplateOverrides(active.data, input.overrides)];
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

  const html = buildPdfDocumentHtml(selectedPages);

  const attId = `att_${crypto.randomBytes(6).toString("hex")}`;
  const attachmentsDir = path.join(store.dataDir, "attachments");
  fs.mkdirSync(attachmentsDir, { recursive: true });

  const baseNameHint =
    (typeof input.filename === "string" && input.filename.trim()) ||
    (selectedPages[0]?.docNo ? `${resolvedPageName || defaultTitle}-${selectedPages[0].docNo}` : resolvedPageName || defaultTitle);

  const pdfFilename = sanitizePdfFilename(baseNameHint, ".pdf");
  const pdfLocalPath = path.join(attachmentsDir, `${attId}-${pdfFilename}`);

  const renderedPdf = await renderHtmlToPdfFile(html, pdfLocalPath);

  let finalFilename = pdfFilename;
  let finalLocalPath = pdfLocalPath;
  let mimeType = "application/pdf";
  let fallback: "html" | undefined;

  if (!renderedPdf) {
    try {
      if (fs.existsSync(pdfLocalPath)) fs.unlinkSync(pdfLocalPath);
    } catch {
      // ignore
    }
    finalFilename = sanitizePdfFilename(baseNameHint, ".html");
    finalLocalPath = path.join(attachmentsDir, `${attId}-${finalFilename}`);
    fs.writeFileSync(finalLocalPath, html, "utf8");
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
    const bot =
      (input.botId ? snap.bots.find((b) => b.id === input.botId) : undefined) ??
      snap.bots[0];
    const candidateThreadId =
      (input.threadId && snap.threads.some((t) => t.id === input.threadId) ? input.threadId : null) ??
      (input.projectId
        ? snap.threads.find((t) => t.projectId === input.projectId && t.kind === "group")?.id ?? null
        : null) ??
      bot?.dmThreadId ??
      null;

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
