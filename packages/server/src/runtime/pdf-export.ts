import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { DocItem, SheetTab, SlidePage } from "@3pace/shared";
import { deckSize, isSlideContent, parseDeck, slideOrder, slideToSvg, type DesignAsset } from "@3pace/canvas-core";
import { ChromeRunError, runChromePrintBounded } from "./chrome-bounded-exec.ts";
import { recordExportArtifact, removeExportArtifact } from "./pdf-export-access.ts";


const DEFAULT_CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

/** Headless print can take >15 s on a loaded machine (full test suite); 30 s before falling back to html_only. */
export const CHROME_PDF_TIMEOUT_MS = 30_000;

export type PdfTemplateType = "invoice" | "quotation" | "contract" | "weekly_report";

export interface PdfTemplatePayload {
  templateType?: PdfTemplateType | string;
  preset?: PdfTemplateType | string;
  version?: number;
  landscape?: boolean;
  currency?: string;
  taxRate?: number | string;
  docTitle?: string;
  docSubtitle?: string;
  docNo?: string;
  issueDate?: string;
  dueDate?: string;
  issuerName?: string;
  issuerMeta?: string;
  recipientName?: string;
  recipientMeta?: string;
  summaryText?: string;
  signatureLeftLabel?: string;
  signatureRightLabel?: string;
  header?:
    | string
    | {
        title?: string;
        subtitle?: string;
        company?: string;
        logoText?: string;
        badge?: string;
        documentNo?: string;
        date?: string;
        address?: string;
        contact?: string;
        status?: string;
      };
  meta?:
    | Array<{ label: string; value: string | number }>
    | Record<string, string | number | boolean | null | undefined>;
  items?: Array<Record<string, unknown> | string>;
  sections?: Array<{ heading?: string; title?: string; content?: string; body?: string; bullets?: string[] }>;
  totals?: {
    subtotal?: number | string;
    tax?: number | string;
    taxRate?: number | string;
    discount?: number | string;
    total?: number | string;
    currency?: string;
  };
  notes?: string | string[];
  footer?:
    | string
    | {
        text?: string;
        left?: string;
        right?: string;
        signatureLeft?: string;
        signatureRight?: string;
      };
}

export interface ExportPdfOptions {
  html?: string;
  landscape?: boolean;
  filename?: string;
  /**
   * template HTML: rendered under a CSP that blocks every script and all egress (always on for pdf_template docs).
   * (`--blink-settings=scriptEnabled=false` is NOT usable: headless print-to-pdf then produces no file.)
   */
  isolated?: boolean;
  /**
   * Track 6 · deck bitmaps: a raster `data:` URL for an asset the caller has already ACL-checked (anything else is
   * dropped by the SVG exporter). Without it deck images are left out — never fetched.
   */
  slideImageHref?: (asset: DesignAsset) => string | null;
}

/**
 * No template script, no network, no 3pace origin: only inline styles and data: / blob: images. Attachment images
 * are resolved server-side and inlined (`inlineTemplateAttachmentImages`) before rendering.
 */
export const TEMPLATE_EXPORT_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** Server-built document head: standards-mode doctype, charset and the template CSP, before ANY template byte. */
export const TEMPLATE_ISOLATED_HEAD = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${TEMPLATE_EXPORT_CSP}">`;

/**
 * Exact HTML tag names: `<script` / `<link` / `<base` count only when the name ENDS there (whitespace, `/`, `>`
 * or end of input), so custom elements such as `<script-note>` / `<link-card>` / `<base-line>` are ordinary
 * content and keep their text.
 */
const TAG_END = String.raw`(?=[\s/>]|$)`;
/** A script element with its content (to its end tag, or to the end of input when unclosed). */
const NEUTRALIZED_SCRIPT = new RegExp(String.raw`<script${TAG_END}[\s\S]*?(?:<\/script(?=[\s/>])[^>]*>|$)`, "gi");
/** A whole void `<base>` / `<link>` tag; quoted attribute values may contain `>`. */
const NEUTRALIZED_VOID = new RegExp(String.raw`<(?:base|link)${TAG_END}(?:[^>"']|"[^"]*"|'[^']*')*>?`, "gi");
const STILL_DANGEROUS = new RegExp(String.raw`http-equiv|<(?:script|base|link)${TAG_END}`, "i");

/** One cleaning step; `isolateTemplateHtml` repeats it until the text no longer changes. */
function cleanTemplateStep(input: string): string {
  return (
    input
      // 1. a pre-existing server head is never trusted: every copy is dropped (the server adds exactly one)
      .split(TEMPLATE_ISOLATED_HEAD)
      .join("")
      .replace(/^\uFEFF?\s*(?:<!doctype[^>]*>\s*)?/i, "")
      // 2. `http-equiv` is neutralised: a meta refresh is a top-level navigation CSP cannot stop (and a template
      //    meta can never set policy). Attribute names cannot be entity-encoded.
      .replace(/http-equiv/gi, "data-neutralized-equiv")
      // 3. scripts (with their content; an unclosed one up to the end, as the parser would read it), <base> and
      //    <link> (dns-prefetch / preconnect / prefetch / prerender reach the network outside CSP) are REMOVED —
      //    never rewritten into a container element: a void <link>/<base> has no end tag, so an opened
      //    `<template>` would swallow the whole following body into inert content.
      .replace(NEUTRALIZED_SCRIPT, "")
      .replace(NEUTRALIZED_VOID, "")
  );
}

/**
 * Wraps template HTML behind `TEMPLATE_ISOLATED_HEAD`. The CSP is effective because of its POSITION (first element
 * the parser sees), never because the template happens to contain the same text: a copy of the meta inside a
 * comment / textarea / attribute is just template content. The template's own leading doctype is dropped; its
 * `<html>` / `<head>` tags merge into the server head (HTML parser rules), so its styles keep applying while its
 * scripts, handlers and network loads run under the CSP. A pre-existing server head is never trusted (re-cleaned).
 *
 * Removing text can glue its neighbours into something already cleaned (`http-<script></script>equiv`), so the
 * whole step runs to a FIXED POINT and the final text is verified: one call is already final (idempotent), which is
 * exactly what the JSON htmlFallback returns. Input that does not converge is entity-escaped (inert text).
 */
export function isolateTemplateHtml(html: string): string {
  let body = html;
  for (let i = 0; i < 32; i++) {
    const next = cleanTemplateStep(body);
    if (next === body) break;
    body = next;
  }
  if (cleanTemplateStep(body) !== body || STILL_DANGEROUS.test(body) || body.includes(TEMPLATE_ISOLATED_HEAD)) {
    body = body.replace(/</g, "&lt;").replace(/http-equiv/gi, "data-neutralized-equiv");
  }
  return `${TEMPLATE_ISOLATED_HEAD}\n${body}`;
}

const INLINE_IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};
export const INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const INLINE_IMAGES_TOTAL_MAX_BYTES = 20 * 1024 * 1024;
const ATTACHMENT_REF_RE = /(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?)?\/api\/attachments\/([^"'()\s<>]+)/gi;

/** Normalised `<attId>/<name>` or `<file>` key of an attachment url path (query / fragment dropped). */
export function attachmentRefKey(ref: string): string | null {
  try {
    const key = decodeURIComponent(ref.split(/[?#]/)[0]!);
    return key && !key.includes("\0") ? key : null;
  } catch {
    return null;
  }
}

/** Attachment keys the doc itself references (its own images): the only ones an export may inline. */
export function docOwnAttachmentKeys(doc: DocItem): Set<string> {
  const out = new Set<string>();
  const text = typeof doc.content === "string" ? doc.content : JSON.stringify(doc.content ?? "");
  for (const m of text.matchAll(ATTACHMENT_REF_RE)) {
    const key = attachmentRefKey(m[1]!);
    if (key) out.add(key);
  }
  return out;
}

/** Resolves an attachment URL path ("<id>/<name>" or "<file>") to a real file inside `<dataDir>/attachments`. */
function resolveAttachmentImage(dataDir: string, ref: string): { file: string; mime: string } | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(ref.split(/[?#]/)[0]!);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const dir = path.resolve(dataDir, "attachments");
  let candidate: string | null = null;
  const parts = decoded.split("/");
  try {
    if (parts.length === 2) {
      const id = parts[0]!.replace(/[^a-zA-Z0-9_-]/g, "");
      if (!id || id !== parts[0]) return null;
      const match = fs.readdirSync(dir).find((f) => f.startsWith(`${id}-`));
      if (match) candidate = path.join(dir, match);
    } else if (parts.length === 1 && path.basename(decoded) === decoded && decoded !== "." && decoded !== "..") {
      candidate = path.join(dir, decoded);
    }
    if (!candidate) return null;
    const realDir = fs.realpathSync(dir);
    const real = fs.realpathSync(candidate);
    if (!real.startsWith(realDir + path.sep) || !fs.statSync(real).isFile()) return null;
    const mime = INLINE_IMAGE_MIME[path.extname(real).toLowerCase()];
    return mime ? { file: real, mime } : null;
  } catch {
    return null;
  }
}

/**
 * Template exports never reach the 3pace server: every attachment image reference is replaced by a data: URI of
 * the attachment (image types only, inside the attachments dir, size-capped) or dropped. Callers must already
 * have authorized the actor to read the doc being exported.
 */
export function inlineTemplateAttachmentImages(html: string, dataDir: string, allow?: (refKey: string) => boolean): string {
  let total = 0;
  const cache = new Map<string, string>();
  return html.replace(ATTACHMENT_REF_RE, (_m, ref: string) => {
    const hit = cache.get(ref);
    if (hit !== undefined) return hit;
    let out = "";
    // source authorization BEFORE the file is resolved or opened
    const key = attachmentRefKey(ref);
    const img = key && (!allow || allow(key)) ? resolveAttachmentImage(dataDir, ref) : null;
    if (img) {
      const size = fs.statSync(img.file).size;
      if (size <= INLINE_IMAGE_MAX_BYTES && total + size <= INLINE_IMAGES_TOTAL_MAX_BYTES) {
        total += size;
        out = `data:${img.mime};base64,${fs.readFileSync(img.file).toString("base64")}`;
      }
    }
    cache.set(ref, out);
    return out;
  });
}

export interface ExportPdfResult {
  ok: true;
  filename: string;
  url: string | null;
  filePath: string | null;
  pdfBuffer: Buffer | null;
  html: string;
  htmlFallback?: string;
  engine: "chrome_pdf" | "html_only";
  /** template export: `html` / `htmlFallback` are the CSP-isolated HTML (serve with TEMPLATE_EXPORT_CSP) */
  isolated: boolean;
  /** Why Chrome produced no PDF (html_only fallback): exit code / signal / timeout / stderr tail, never swallowed. */
  diagnostic?: ChromePdfDiagnostic;
}

/** One-line form for logs and the X-3pace-Pdf-Fallback-Reason header (ASCII-safe, bounded). */
export function formatChromePdfDiagnostic(d: ChromePdfDiagnostic | undefined): string {
  if (!d || d.reason === "no_chrome") return "chrome unavailable";
  const how = d.timedOut ? `timeout ${CHROME_PDF_TIMEOUT_MS}ms` : d.signal ? `signal ${d.signal}` : `exit ${d.exitCode ?? "?"}`;
  const tail = d.stderrTail.replace(/\s+/g, " ").trim().slice(-200);
  return `${how}; ${d.reason}; attempts ${d.attempts}${tail ? `; stderr: ${tail}` : ""}`.replace(/[^\x20-\x7e]/g, "?");
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizePdfFilename(raw: string, fallbackStem = "document"): string {
  const withoutExt = raw.trim().replace(/\.pdf$/i, "");
  const cleaned = path
    .basename(withoutExt || fallbackStem)
    .replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 72);
  const stem = cleaned || fallbackStem;
  return `${stem}.pdf`;
}

function renderInlineMarkdown(text: string): string {
  const codePlaceholders: string[] = [];
  let working = text.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  working = escapeHtml(working);

  // Links [label](url) - allow http(s), mailto, relative
  working = working.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, href: string) => {
    const safeHref = /^(https?:\/\/|mailto:|\/|#)/i.test(href.trim()) ? href.trim() : "#";
    return `<a href="${escapeHtml(safeHref)}">${label}</a>`;
  });

  // Bold, italic, strikethrough
  working = working.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  working = working.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  working = working.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  working = working.replace(/~~([^~]+)~~/g, "<del>$1</del>");

  working = working.replace(/\u0000CODE(\d+)\u0000/g, (_m, idxStr: string) => {
    return codePlaceholders[Number(idxStr)] ?? "";
  });

  return working;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

export function renderMarkdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([\w.+-]*)$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const langBadge = lang ? `<div class="code-lang">${escapeHtml(lang)}</div>` : "";
      out.push(`<div class="code-block">${langBadge}<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre></div>`);
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      out.push(`<h${level}>${renderInlineMarkdown(headingMatch[2]!.trim())}</h${level}>`);
      i += 1;
      continue;
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      const alignments = splitTableRow(lines[i + 1]!).map((sep) => {
        if (sep.startsWith(":") && sep.endsWith(":")) return "center";
        if (sep.endsWith(":")) return "right";
        return "left";
      });
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes("|") && lines[i]!.trim() !== "") {
        bodyRows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      const thead = `<thead><tr>${headers
        .map((h, idx) => `<th style="text-align:${alignments[idx] ?? "left"}">${renderInlineMarkdown(h)}</th>`)
        .join("")}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map(
          (row) =>
            `<tr>${headers
              .map(
                (_h, idx) =>
                  `<td style="text-align:${alignments[idx] ?? "left"}">${renderInlineMarkdown(row[idx] ?? "")}</td>`,
              )
              .join("")}</tr>`,
        )
        .join("")}</tbody>`;
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${quoteLines.map((l) => renderInlineMarkdown(l)).join("<br />")}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        const content = lines[i]!.replace(/^\s*[-*+]\s+/, "");
        const checkDone = content.match(/^\[[xX]\]\s+(.+)$/);
        const checkTodo = content.match(/^\[ \]\s+(.+)$/);
        if (checkDone) {
          items.push(`<li class="task-done">&#9745; ${renderInlineMarkdown(checkDone[1]!)}</li>`);
        } else if (checkTodo) {
          items.push(`<li class="task-todo">&#9744; ${renderInlineMarkdown(checkTodo[1]!)}</li>`);
        } else {
          items.push(`<li>${renderInlineMarkdown(content)}</li>`);
        }
        i += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        const content = lines[i]!.replace(/^\s*\d+\.\s+/, "");
        items.push(`<li>${renderInlineMarkdown(content)}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !/^#{1,6}\s+/.test(lines[i]!) &&
      !lines[i]!.trim().startsWith("```") &&
      !lines[i]!.trim().startsWith(">") &&
      !/^\s*[-*+]\s+/.test(lines[i]!) &&
      !/^\s*\d+\.\s+/.test(lines[i]!) &&
      !/^(?:---+|\*\*\*+|___+)$/.test(lines[i]!.trim())
    ) {
      if (lines[i]!.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]!)) {
        break;
      }
      paraLines.push(lines[i]!.trim());
      i += 1;
    }
    out.push(`<p>${paraLines.map((l) => renderInlineMarkdown(l)).join("<br />")}</p>`);
  }

  return out.join("\n");
}

const BASE_FONT_STACK =
  '"PingFang SC", "SF Pro Text", "SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Noto Sans SC", "Microsoft YaHei", sans-serif';
const MONO_FONT_STACK =
  '"SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

function buildA4BaseStyles(landscape = false): string {
  return `
    @page {
      size: ${landscape ? "A4 landscape" : "A4"};
      margin: 14mm;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      color: #111827;
      background: #ffffff;
      font-family: ${BASE_FONT_STACK};
      font-size: 10.5pt;
      line-height: 1.65;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .doc-shell {
      max-width: 100%;
    }
    .doc-header {
      border-bottom: 1.5px solid #e5e7eb;
      padding-bottom: 12px;
      margin-bottom: 18px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 16px;
    }
    .doc-title {
      font-size: 20pt;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: #0f172a;
      margin: 0;
      line-height: 1.25;
    }
    .doc-meta-line {
      font-size: 8.5pt;
      color: #64748b;
      margin-top: 4px;
    }
    .doc-badge {
      font-size: 8pt;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #334155;
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
      border-radius: 999px;
      padding: 3px 10px;
      white-space: nowrap;
    }
    h1, h2, h3, h4, h5, h6 {
      color: #0f172a;
      font-weight: 650;
      margin: 1.15em 0 0.45em;
      line-height: 1.3;
      break-after: avoid;
      page-break-after: avoid;
    }
    h1 { font-size: 17pt; border-bottom: 1px solid #e2e8f0; padding-bottom: 5px; }
    h2 { font-size: 13.5pt; }
    h3 { font-size: 11.5pt; }
    h4 { font-size: 10.5pt; }
    p { margin: 0 0 0.75em; }
    a { color: #2563eb; text-decoration: none; }
    ul, ol { margin: 0 0 0.8em; padding-left: 1.5em; }
    li { margin: 0.2em 0; }
    li.task-done, li.task-todo { list-style: none; margin-left: -1.1em; }
    hr { border: none; border-top: 1px solid #e2e8f0; margin: 16px 0; }
    blockquote {
      margin: 0.8em 0;
      padding: 8px 14px;
      border-left: 3px solid #0f172a;
      background: #f8fafc;
      color: #334155;
      border-radius: 0 6px 6px 0;
      break-inside: avoid;
    }
    code {
      font-family: ${MONO_FONT_STACK};
      font-size: 9pt;
      background: #f1f5f9;
      color: #0f172a;
      padding: 1px 5px;
      border-radius: 4px;
    }
    .code-block {
      margin: 0.9em 0;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      overflow: hidden;
      background: #f8fafc;
      break-inside: avoid;
    }
    .code-lang {
      font-family: ${MONO_FONT_STACK};
      font-size: 7.5pt;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #64748b;
      background: #f1f5f9;
      border-bottom: 1px solid #e2e8f0;
      padding: 4px 10px;
    }
    .code-block pre {
      margin: 0;
      padding: 10px 12px;
      overflow-x: auto;
      font-size: 8.5pt;
      line-height: 1.5;
    }
    .code-block pre code {
      background: transparent;
      padding: 0;
      font-size: inherit;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 0.9em 0 1.1em;
      font-size: 9.2pt;
      break-inside: auto;
    }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th, td {
      border: 1px solid #e2e8f0;
      padding: 7px 10px;
      vertical-align: top;
    }
    th {
      background: #f8fafc;
      font-weight: 600;
      color: #0f172a;
    }
    tbody tr:nth-child(even) td {
      background: #fcfdff;
    }
    .num {
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .tpl-banner {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      padding-bottom: 14px;
      border-bottom: 2px solid #0f172a;
      margin-bottom: 16px;
    }
    .tpl-brand {
      font-size: 16pt;
      font-weight: 700;
      color: #0f172a;
      letter-spacing: -0.02em;
    }
    .tpl-sub {
      font-size: 9pt;
      color: #475569;
      margin-top: 3px;
    }
    .tpl-type-pill {
      display: inline-block;
      font-size: 8.5pt;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: #ffffff;
      background: #0f172a;
      padding: 4px 12px;
      border-radius: 4px;
    }
    .tpl-meta-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px 18px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 12px 14px;
      margin-bottom: 16px;
      break-inside: avoid;
    }
    .tpl-meta-item {
      display: flex;
      justify-content: space-between;
      gap: 10px;
      font-size: 9pt;
      border-bottom: 1px dashed #e2e8f0;
      padding-bottom: 4px;
    }
    .tpl-meta-label { color: #64748b; font-weight: 500; }
    .tpl-meta-value { color: #0f172a; font-weight: 600; text-align: right; }
    .tpl-totals {
      margin-left: auto;
      width: 260px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      overflow: hidden;
      margin-top: 10px;
      break-inside: avoid;
    }
    .tpl-total-row {
      display: flex;
      justify-content: space-between;
      padding: 7px 12px;
      font-size: 9.5pt;
      border-bottom: 1px solid #e2e8f0;
      font-variant-numeric: tabular-nums;
    }
    .tpl-total-row:last-child { border-bottom: none; }
    .tpl-total-grand {
      background: #0f172a;
      color: #ffffff;
      font-weight: 700;
      font-size: 10.5pt;
    }
    .tpl-section {
      margin: 12px 0;
      padding: 11px 14px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      background: #ffffff;
      break-inside: avoid;
    }
    .tpl-section-title {
      font-size: 10.5pt;
      font-weight: 700;
      color: #0f172a;
      margin: 0 0 6px;
    }
    .tpl-notes {
      margin-top: 16px;
      padding: 10px 14px;
      background: #f8fafc;
      border-left: 3px solid #64748b;
      border-radius: 0 6px 6px 0;
      font-size: 9pt;
      color: #334155;
      break-inside: avoid;
    }
    .tpl-signatures {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 28px;
      margin-top: 28px;
      break-inside: avoid;
    }
    .tpl-sig-box {
      border-top: 1px solid #94a3b8;
      padding-top: 8px;
      font-size: 9pt;
      color: #475569;
    }
    .tpl-footer {
      margin-top: 22px;
      padding-top: 10px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 8.2pt;
      color: #64748b;
    }
  `;
}

function tryParsePdfTemplate(content: string): PdfTemplatePayload | null {
  const trimmed = content.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as PdfTemplatePayload;
    if (
      obj.templateType !== undefined ||
      obj.preset !== undefined ||
      obj.docTitle !== undefined ||
      obj.docNo !== undefined ||
      obj.issuerName !== undefined ||
      obj.recipientName !== undefined ||
      obj.summaryText !== undefined ||
      obj.header !== undefined ||
      obj.meta !== undefined ||
      obj.items !== undefined ||
      obj.sections !== undefined ||
      obj.notes !== undefined ||
      obj.footer !== undefined
    ) {
      return obj;
    }
    return null;
  } catch {
    return null;
  }
}

function formatMoney(value: number, currency: string): string {
  const formatted = value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency ? `${currency} ${formatted}` : formatted;
}

function parseNumericValue(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const cleaned = v.replace(/[,\s$¥€£]/g, "");
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function normalizeMetaEntries(meta: PdfTemplatePayload["meta"]): Array<{ label: string; value: string }> {
  if (!meta) return [];
  if (Array.isArray(meta)) {
    return meta
      .filter((m) => m && typeof m === "object")
      .map((m) => ({ label: String(m.label ?? ""), value: String(m.value ?? "") }))
      .filter((m) => m.label || m.value);
  }
  if (typeof meta === "object") {
    return Object.entries(meta)
      .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
      .map(([k, v]) => ({ label: k, value: String(v) }));
  }
  return [];
}

function templateTypeBadgeLabel(type: string): string {
  switch (type.toLowerCase()) {
    case "invoice":
      return "INVOICE · 发票";
    case "quotation":
      return "QUOTATION · 报价单";
    case "contract":
      return "CONTRACT · 合同协议";
    case "weekly_report":
      return "WEEKLY REPORT · 周报";
    default:
      return type.toUpperCase() || "DOCUMENT";
  }
}

function renderPdfTemplateDocument(doc: DocItem, payload: PdfTemplatePayload, landscape = false): string {
  const effectiveLandscape = landscape || Boolean(payload.landscape);
  const templateType = String(payload.templateType || payload.preset || "invoice").toLowerCase();
  const headerObj = typeof payload.header === "string" ? { title: payload.header } : (payload.header ?? {});
  const company = headerObj.company || payload.issuerName || "";
  const title = headerObj.title || payload.docTitle || doc.title || "Untitled Document";
  const subtitle = headerObj.subtitle || payload.docSubtitle || headerObj.company || "";
  const badge = headerObj.badge || templateTypeBadgeLabel(templateType);
  const metaEntries = normalizeMetaEntries(payload.meta);

  const documentNo = headerObj.documentNo || payload.docNo;
  if (documentNo && !metaEntries.some((m) => /no|编号/i.test(m.label))) {
    metaEntries.unshift({ label: "编号 / No.", value: documentNo });
  }
  const issueDate = headerObj.date || payload.issueDate;
  if (issueDate && !metaEntries.some((m) => /date|日期/i.test(m.label))) {
    metaEntries.push({ label: "日期 / Date", value: issueDate });
  }
  if (payload.dueDate && !metaEntries.some((m) => /due|到期|有效/i.test(m.label))) {
    metaEntries.push({ label: "到期日 / Due Date", value: payload.dueDate });
  }
  if (payload.issuerName && !metaEntries.some((m) => /issuer|出具|发件|甲方/i.test(m.label))) {
    metaEntries.push({
      label: "出具方 / From",
      value: [payload.issuerName, payload.issuerMeta].filter(Boolean).join(" · "),
    });
  }
  if (payload.recipientName && !metaEntries.some((m) => /recipient|bill to|客户|接收|乙方/i.test(m.label))) {
    metaEntries.push({
      label: "接收方 / Bill To",
      value: [payload.recipientName, payload.recipientMeta].filter(Boolean).join(" · "),
    });
  }

  const currency =
    payload.totals?.currency ||
    payload.currency ||
    metaEntries.find((m) => /currency|币种/i.test(m.label))?.value ||
    "";

  const items = Array.isArray(payload.items) ? payload.items : [];
  const itemsHaveFinancialFields = items.some(
    (it) => it && typeof it === "object" && ("unitPrice" in it || "price" in it || "amount" in it),
  );
  const itemsHaveClauseFields = items.some(
    (it) => it && typeof it === "object" && ("clause" in it || "content" in it || "body" in it),
  );
  const isFinancial =
    templateType === "invoice" ||
    templateType === "quotation" ||
    (templateType === "contract" && itemsHaveFinancialFields && !itemsHaveClauseFields);
  const sections = Array.isArray(payload.sections) ? payload.sections : [];

  let itemsHtml = "";
  let computedSubtotal = 0;
  let hasNumericLineAmount = false;

  if (items.length > 0) {
    if (isFinancial && typeof items[0] === "object" && items[0] !== null) {
      const rowsHtml = items
        .map((rawItem, idx) => {
          const item = (typeof rawItem === "object" && rawItem !== null ? rawItem : { description: String(rawItem) }) as Record<
            string,
            unknown
          >;
          const desc = String(item.description ?? item.name ?? item.title ?? item.item ?? `Item ${idx + 1}`);
          const detail = item.detail || item.spec ? `<div style="font-size:8.2pt;color:#64748b;margin-top:2px;">${escapeHtml(item.detail ?? item.spec)}</div>` : "";
          const qtyRaw = item.quantity ?? item.qty ?? 1;
          const qty = parseNumericValue(qtyRaw) ?? 1;
          const unit = item.unit ? ` ${escapeHtml(item.unit)}` : "";
          const unitPrice = parseNumericValue(item.unitPrice ?? item.price ?? item.rate);
          const explicitAmount = parseNumericValue(item.amount ?? item.total ?? item.subtotal);
          const lineAmount = explicitAmount ?? (unitPrice !== null ? qty * unitPrice : null);
          if (lineAmount !== null) {
            computedSubtotal += lineAmount;
            hasNumericLineAmount = true;
          }
          return `<tr>
            <td class="num" style="width:36px;color:#64748b;">${idx + 1}</td>
            <td><strong>${escapeHtml(desc)}</strong>${detail}</td>
            <td class="num" style="width:76px;">${escapeHtml(qtyRaw)}${unit}</td>
            <td class="num" style="width:110px;">${unitPrice !== null ? escapeHtml(formatMoney(unitPrice, currency)) : escapeHtml(item.unitPrice ?? item.price ?? "-")}</td>
            <td class="num" style="width:120px;"><strong>${lineAmount !== null ? escapeHtml(formatMoney(lineAmount, currency)) : escapeHtml(item.amount ?? item.total ?? "-")}</strong></td>
          </tr>`;
        })
        .join("\n");

      itemsHtml = `<table>
        <thead>
          <tr>
            <th style="width:36px;text-align:right;">#</th>
            <th>项目描述 / Description</th>
            <th style="width:76px;text-align:right;">数量 / Qty</th>
            <th style="width:110px;text-align:right;">单价 / Unit</th>
            <th style="width:120px;text-align:right;">金额 / Amount</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>`;
    } else if (typeof items[0] === "object" && items[0] !== null) {
      const allKeys = Array.from(
        new Set(
          items.flatMap((it) => (it && typeof it === "object" ? Object.keys(it as Record<string, unknown>) : [])),
        ),
      );
      const isClauseLike =
        templateType === "contract" ||
        allKeys.some((k) => /^(clause|content|body|summary)$/i.test(k));
      if (isClauseLike) {
        itemsHtml = items
          .map((rawItem, idx) => {
            const it = rawItem as Record<string, unknown>;
            const heading = String(it.title ?? it.heading ?? it.section ?? it.clause ?? `条款 ${idx + 1}`);
            const body = String(it.content ?? it.body ?? it.summary ?? it.detail ?? it.description ?? "");
            const metaLine = [it.owner, it.status, it.metric].filter(Boolean).map(String).join(" · ");
            return `<div class="tpl-section">
              <div class="tpl-section-title">${escapeHtml(heading)}${metaLine ? ` <span style="font-size:8.2pt;font-weight:500;color:#64748b;">(${escapeHtml(metaLine)})</span>` : ""}</div>
              <div>${renderMarkdownToHtml(body)}</div>
            </div>`;
          })
          .join("\n");
      } else {
        itemsHtml = `<table>
          <thead><tr>${allKeys.map((k) => `<th>${escapeHtml(k)}</th>`).join("")}</tr></thead>
          <tbody>${items
            .map((rawItem) => {
              const it = rawItem as Record<string, unknown>;
              return `<tr>${allKeys.map((k) => `<td>${escapeHtml(it[k] ?? "")}</td>`).join("")}</tr>`;
            })
            .join("")}</tbody>
        </table>`;
      }
    } else {
      itemsHtml = `<ul>${items.map((it) => `<li>${renderInlineMarkdown(String(it))}</li>`).join("")}</ul>`;
    }
  }

  let totalsHtml = "";
  if (isFinancial && (hasNumericLineAmount || payload.totals || payload.taxRate !== undefined)) {
    const subtotalVal = parseNumericValue(payload.totals?.subtotal) ?? computedSubtotal;
    const rawTaxRate = payload.totals?.taxRate ?? payload.taxRate;
    const taxRateNum = parseNumericValue(rawTaxRate);
    const explicitTaxVal = parseNumericValue(payload.totals?.tax);
    const taxVal =
      explicitTaxVal !== null
        ? explicitTaxVal
        : taxRateNum !== null && taxRateNum > 0
          ? Number(((subtotalVal * taxRateNum) / 100).toFixed(2))
          : null;
    const discountVal = parseNumericValue(payload.totals?.discount);
    const totalVal =
      parseNumericValue(payload.totals?.total) ??
      subtotalVal + (taxVal ?? 0) - (discountVal ?? 0);

    const rows: string[] = [
      `<div class="tpl-total-row"><span>小计 / Subtotal</span><span>${escapeHtml(formatMoney(subtotalVal, currency))}</span></div>`,
    ];
    if (discountVal !== null && discountVal !== 0) {
      rows.push(
        `<div class="tpl-total-row"><span>折扣 / Discount</span><span>-${escapeHtml(formatMoney(Math.abs(discountVal), currency))}</span></div>`,
      );
    }
    if (taxVal !== null) {
      const rateSuffix =
        rawTaxRate !== undefined && rawTaxRate !== null && String(rawTaxRate).trim() !== ""
          ? ` (${escapeHtml(typeof rawTaxRate === "number" ? `${rawTaxRate}%` : rawTaxRate)})`
          : "";
      rows.push(
        `<div class="tpl-total-row"><span>税费 / Tax${rateSuffix}</span><span>${escapeHtml(formatMoney(taxVal, currency))}</span></div>`,
      );
    }
    rows.push(
      `<div class="tpl-total-row tpl-total-grand"><span>合计 / Total</span><span>${escapeHtml(formatMoney(totalVal, currency))}</span></div>`,
    );
    totalsHtml = `<div class="tpl-totals">${rows.join("")}</div>`;
  }

  const summaryHtml =
    typeof payload.summaryText === "string" && payload.summaryText.trim()
      ? `<div class="tpl-section">
          <div class="tpl-section-title">摘要 / Summary</div>
          <div>${renderMarkdownToHtml(payload.summaryText.trim())}</div>
        </div>`
      : "";

  const sectionsHtml = sections
    .map((sec) => {
      const secTitle = sec.heading || sec.title || "";
      const secBody = sec.content || sec.body || "";
      const bulletsHtml =
        Array.isArray(sec.bullets) && sec.bullets.length > 0
          ? `<ul>${sec.bullets.map((b) => `<li>${renderInlineMarkdown(b)}</li>`).join("")}</ul>`
          : "";
      return `<div class="tpl-section">
        ${secTitle ? `<div class="tpl-section-title">${escapeHtml(secTitle)}</div>` : ""}
        ${secBody ? renderMarkdownToHtml(secBody) : ""}
        ${bulletsHtml}
      </div>`;
    })
    .join("\n");

  const notesHtml = payload.notes
    ? `<div class="tpl-notes"><strong>备注 / Notes</strong><div style="margin-top:4px;">${
        Array.isArray(payload.notes)
          ? payload.notes.map((n) => renderInlineMarkdown(n)).join("<br />")
          : renderMarkdownToHtml(String(payload.notes))
      }</div></div>`
    : "";

  const footerObj = typeof payload.footer === "string" ? { text: payload.footer } : (payload.footer ?? {});
  const sigLeft = footerObj.signatureLeft || payload.signatureLeftLabel;
  const sigRight = footerObj.signatureRight || payload.signatureRightLabel;
  const signaturesHtml =
    sigLeft || sigRight || templateType === "contract"
      ? `<div class="tpl-signatures">
          <div class="tpl-sig-box">${escapeHtml(sigLeft || "甲方签章 / Party A Signature")}</div>
          <div class="tpl-sig-box">${escapeHtml(sigRight || "乙方签章 / Party B Signature")}</div>
        </div>`
      : "";

  const footerLeft = footerObj.left || footerObj.text || `Generated by 3pace`;
  const footerRight = footerObj.right || new Date(doc.updatedAt || Date.now()).toISOString().slice(0, 10);
  const contactLine = [headerObj.address, headerObj.contact, !headerObj.company ? payload.issuerMeta : ""]
    .filter(Boolean)
    .join(" · ");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>${buildA4BaseStyles(effectiveLandscape)}</style>
</head>
<body>
  <div class="doc-shell">
    <div class="tpl-banner">
      <div>
        ${company && company !== title ? `<div style="font-size:9pt;color:#64748b;font-weight:600;margin-bottom:2px;">${escapeHtml(company)}</div>` : ""}
        <div class="tpl-brand">${escapeHtml(title)}</div>
        ${subtitle && subtitle !== company ? `<div class="tpl-sub">${escapeHtml(subtitle)}</div>` : ""}
        ${contactLine ? `<div class="tpl-sub">${escapeHtml(contactLine)}</div>` : ""}
      </div>
      <div style="text-align:right;">
        <span class="tpl-type-pill">${escapeHtml(badge)}</span>
        ${headerObj.status ? `<div style="font-size:8.5pt;color:#475569;margin-top:6px;">${escapeHtml(headerObj.status)}</div>` : ""}
      </div>
    </div>

    ${
      metaEntries.length > 0
        ? `<div class="tpl-meta-grid">${metaEntries
            .map(
              (m) =>
                `<div class="tpl-meta-item"><span class="tpl-meta-label">${escapeHtml(m.label)}</span><span class="tpl-meta-value">${escapeHtml(m.value)}</span></div>`,
            )
            .join("")}</div>`
        : ""
    }

    ${itemsHtml}
    ${totalsHtml}
    ${summaryHtml}
    ${sectionsHtml}
    ${notesHtml}
    ${signaturesHtml}

    <div class="tpl-footer">
      <span>${escapeHtml(footerLeft)}</span>
      <span>${escapeHtml(footerRight)}</span>
    </div>
  </div>
</body>
</html>`;
}

function renderSlideDeckHtml(doc: DocItem): string {
  let slides: SlidePage[] = Array.isArray(doc.slides) && doc.slides.length > 0 ? doc.slides : [];
  if (slides.length === 0 && doc.content?.trim()) {
    const chunks = doc.content.split(/\n---+\n/).map((s) => s.trim()).filter(Boolean);
    slides = chunks.map((chunk, idx) => {
      const lines = chunk.split("\n").map((l) => l.trim()).filter(Boolean);
      const firstLine = lines[0]?.replace(/^#+\s*/, "") || `${doc.title} (${idx + 1})`;
      const bullets = lines.slice(1).map((l) => l.replace(/^[-*+]\s+/, ""));
      return { id: `sl_${idx + 1}`, title: firstLine, bullets };
    });
  }
  if (slides.length === 0) {
    slides = [{ id: "sl_1", title: doc.title || "Presentation", bullets: [] }];
  }

  const pagesHtml = slides
    .map((slide, idx) => {
      const isCover = idx === 0;
      const bulletsHtml =
        slide.bullets && slide.bullets.length > 0
          ? `<ul class="slide-bullets">${slide.bullets.map((b) => `<li>${renderInlineMarkdown(b)}</li>`).join("")}</ul>`
          : "";
      const notesHtml = slide.notes
        ? `<div class="slide-notes">Notes: ${escapeHtml(slide.notes)}</div>`
        : "";
      return `<section class="slide-page ${isCover ? "slide-cover" : ""}">
        <div class="slide-inner">
          <div class="slide-kicker">${escapeHtml(doc.title)}</div>
          <h1 class="slide-title">${escapeHtml(slide.title)}</h1>
          ${slide.subtitle ? `<p class="slide-subtitle">${escapeHtml(slide.subtitle)}</p>` : ""}
          ${bulletsHtml}
          ${notesHtml}
        </div>
        <div class="slide-footer">
          <span>3pace Slides</span>
          <span>${idx + 1} / ${slides.length}</span>
        </div>
      </section>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(doc.title)}</title>
  <style>
    @page {
      size: 297mm 167mm;
      margin: 0;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      font-family: ${BASE_FONT_STACK};
      background: #ffffff;
      color: #0f172a;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .slide-page {
      width: 297mm;
      height: 167mm;
      padding: 18mm 22mm 14mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      position: relative;
      background: linear-gradient(135deg, #ffffff 0%, #f8fafc 100%);
      page-break-after: always;
      break-after: page;
      overflow: hidden;
    }
    .slide-page:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .slide-cover {
      background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
      color: #f8fafc;
    }
    .slide-cover .slide-kicker { color: #94a3b8; }
    .slide-cover .slide-title { color: #ffffff; font-size: 34pt; margin-top: 14mm; }
    .slide-cover .slide-subtitle { color: #cbd5e1; font-size: 16pt; }
    .slide-cover .slide-bullets { color: #e2e8f0; }
    .slide-cover .slide-footer { color: #94a3b8; border-top-color: rgba(255,255,255,0.14); }
    .slide-kicker {
      font-size: 9pt;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: #64748b;
    }
    .slide-title {
      font-size: 26pt;
      font-weight: 750;
      letter-spacing: -0.025em;
      margin: 6mm 0 4mm;
      line-height: 1.2;
      color: #0f172a;
    }
    .slide-subtitle {
      font-size: 13pt;
      color: #475569;
      margin: 0 0 8mm;
    }
    .slide-bullets {
      list-style: none;
      padding: 0;
      margin: 4mm 0 0;
      font-size: 14pt;
      line-height: 1.6;
    }
    .slide-bullets li {
      position: relative;
      padding-left: 18px;
      margin-bottom: 4mm;
    }
    .slide-bullets li::before {
      content: "•";
      position: absolute;
      left: 0;
      color: #3b82f6;
      font-weight: 700;
    }
    .slide-notes {
      margin-top: 8mm;
      font-size: 9pt;
      color: #64748b;
      padding-top: 6px;
      border-top: 1px dashed #cbd5e1;
    }
    .slide-footer {
      display: flex;
      justify-content: space-between;
      font-size: 8.5pt;
      color: #64748b;
      padding-top: 6px;
      border-top: 1px solid #e2e8f0;
    }
  </style>
</head>
<body>
  ${pagesHtml}
</body>
</html>`;
}

function renderSheetTabsHtml(tabs: SheetTab[]): string {
  return tabs
    .map((tab) => {
      const rows = tab.rows ?? [];
      if (rows.length === 0) return "";
      const headerRow = rows[0]!;
      const bodyRows = rows.slice(1);
      return `<h2>${escapeHtml(tab.title)}</h2>
        <table>
          <thead><tr>${headerRow.map((c) => `<th>${escapeHtml(c?.raw ?? "")}</th>`).join("")}</tr></thead>
          <tbody>${bodyRows
            .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c?.raw ?? "")}</td>`).join("")}</tr>`)
            .join("")}</tbody>
        </table>`;
    })
    .join("\n");
}

function renderStandardDocHtml(doc: DocItem, landscape = false): string {
  let bodyHtml = "";
  if (doc.kind === "sheet" && Array.isArray(doc.sheets) && doc.sheets.length > 0) {
    bodyHtml = renderSheetTabsHtml(doc.sheets);
  } else if (doc.kind === "code") {
    bodyHtml = `<div class="code-block"><pre><code>${escapeHtml(doc.content ?? "")}</code></pre></div>`;
  } else {
    bodyHtml = renderMarkdownToHtml(doc.content ?? "");
  }

  const dateStr = new Date(doc.updatedAt || Date.now()).toISOString().slice(0, 10);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(doc.title)}</title>
  <style>${buildA4BaseStyles(landscape)}</style>
</head>
<body>
  <div class="doc-shell">
    <header class="doc-header">
      <div>
        <h1 class="doc-title">${escapeHtml(doc.title)}</h1>
        <div class="doc-meta-line">${escapeHtml(doc.ownerName || "3pace")} · ${escapeHtml(dateStr)}</div>
      </div>
      <span class="doc-badge">${escapeHtml(doc.kind)}</span>
    </header>
    <main>${bodyHtml}</main>
  </div>
</body>
</html>`;
}

function wrapCustomHtml(rawHtml: string, title: string, landscape = false): string {
  const trimmed = rawHtml.trim();
  const hasFullDoc = /<!doctype\s+html|<html[\s>]/i.test(trimmed);
  if (hasFullDoc) {
    if (landscape && !/@page\b/i.test(trimmed)) {
      return trimmed.replace(/<\/head>/i, `<style>@page { size: A4 landscape; margin: 14mm; }</style></head>`);
    }
    return trimmed;
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>${buildA4BaseStyles(landscape)}</style>
</head>
<body>
  ${trimmed}
</body>
</html>`;
}

function prepareCustomA4PrintHtml(rawHtml: string, landscape = false): string {
  // Strip contenteditable attributes for crisp print output
  let html = rawHtml.replace(/\s+contenteditable(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, "");
  if (!/@page\b/i.test(html)) {
    const pageStyle = `<style>@page { size: A4${landscape ? " landscape" : ""}; margin: 0; }</style>`;
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${pageStyle}</head>`);
    } else if (/<head(\s[^>]*)?>/i.test(html)) {
      html = html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${pageStyle}`);
    } else if (/<html(\s[^>]*)?>/i.test(html)) {
      html = html.replace(/<html(\s[^>]*)?>/i, (m) => `${m}<head>${pageStyle}</head>`);
    } else {
      html = `${pageStyle}${html}`;
    }
  }
  return html;
}

/**
 * Track 6 · a canvas-core deck: one page per slide, each the inert SVG of its artboard (`sceneToSvg`: escaped text,
 * no scripts / foreignObject / remote refs), `@page` sized to the deck aspect. The server renders it from the stored
 * deck — client-supplied HTML is never used for a deck.
 */
export function renderSlideDeckSvgHtml(doc: DocItem, imageHref?: (asset: DesignAsset) => string | null): string {
  const deck = parseDeck(doc.content ?? "").deck;
  const size = deckSize(deck.deck.aspect);
  const wMm = 297;
  const hMm = Math.round((wMm * size.h) / size.w);
  const pages = slideOrder(deck)
    .map((id) => `<section class="slide">${slideToSvg(deck, id, { assetHref: (a) => imageHref?.(a) ?? null })}</section>`)
    .join("\n");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(doc.title)}</title>
  <style>
    @page { size: ${wMm}mm ${hMm}mm; margin: 0; }
    html, body { margin: 0; padding: 0; background: #ffffff; }
    .slide { width: ${wMm}mm; height: ${hMm}mm; page-break-after: always; break-after: page; overflow: hidden; }
    .slide:last-child { page-break-after: auto; break-after: auto; }
    .slide svg { width: 100%; height: 100%; display: block; }
  </style>
</head>
<body>
${pages}
</body>
</html>`;
}

export function renderDocToPrintHtml(doc: DocItem, opts?: Pick<ExportPdfOptions, "html" | "landscape" | "slideImageHref">): string {
  if (doc.kind === "slide" && isSlideContent(doc.content)) return renderSlideDeckSvgHtml(doc, opts?.slideImageHref);
  if (typeof opts?.html === "string" && opts.html.trim()) {
    return wrapCustomHtml(opts.html, doc.title || "Document", Boolean(opts.landscape));
  }
  if (doc.kind === "slide") {
    return renderSlideDeckHtml(doc);
  }
  if (doc.kind === "pdf_template") {
    const rawContent = doc.content ?? "";
    const trimmedStart = rawContent.trimStart();
    if (/^(?:<!doctype\s+html\b|<html[\s>])/i.test(trimmedStart)) {
      return prepareCustomA4PrintHtml(rawContent, Boolean(opts?.landscape));
    }
    let parsedJson: Record<string, unknown> | null = null;
    try {
      const candidate = JSON.parse(rawContent);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsedJson = candidate as Record<string, unknown>;
      }
    } catch {
      parsedJson = null;
    }
    if (
      parsedJson &&
      parsedJson.mode === "custom_html" &&
      typeof parsedJson.customHtml === "string" &&
      parsedJson.customHtml.trim().length > 0
    ) {
      const effectiveLandscape = Boolean(opts?.landscape ?? parsedJson.landscape);
      return prepareCustomA4PrintHtml(parsedJson.customHtml, effectiveLandscape);
    }
    const parsed = tryParsePdfTemplate(rawContent);
    if (parsed) {
      return renderPdfTemplateDocument(doc, parsed, Boolean(opts?.landscape));
    }
  }
  return renderStandardDocHtml(doc, Boolean(opts?.landscape));
}

export function resolveChromeBinaryPath(): string | null {
  if (process.env.THREE_PACE_DISABLE_CHROME_PDF === "1") return null;
  const envPath = process.env.THREE_PACE_CHROME_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) return envPath;
  for (const candidate of DEFAULT_CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export interface ChromePdfDiagnostic {
  reason: "no_chrome" | "chrome_failed" | "timeout" | "invalid_output";
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  outputBytes: number;
  stderrTail: string;
  elapsedMs: number;
  /** Chrome runs made: a transient failure is retried once (never after a timeout). */
  attempts: number;
}

export type RenderedPdf =
  | { buffer: Buffer; engine: "chrome_pdf"; diagnostic?: undefined }
  | { buffer: null; engine: "html_only"; diagnostic: ChromePdfDiagnostic };

function readPdfOutput(file: string): { buf: Buffer | null; bytes: number; isPdf: boolean } {
  try {
    const buf = fs.readFileSync(file);
    return { buf, bytes: buf.length, isPdf: buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-" };
  } catch {
    return { buf: null, bytes: 0, isPdf: false };
  }
}

type ChromeAttempt = { buffer: Buffer | null; aborted?: boolean; diagnostic: Omit<ChromePdfDiagnostic, "attempts" | "elapsedMs"> };

/**
 * One headless-Chrome print through the bounded runner (Track 7): Chrome runs in its own process group on a throwaway
 * profile; a COMPLETE PDF (header + %%EOF trailer, stable size) ends the run at once (Chrome often lingers or exits
 * non-zero after writing it), a half-written file is never taken, one deadline kills the group, and every live render
 * is killed on server close. Success is decided by the output file; failures keep exit code / signal / timeout /
 * output size / stderr tail.
 */
async function runChromePdfOnce(chromePath: string, html: string, isolated: boolean): Promise<ChromeAttempt> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pdf-"));
  const tmpHtml = path.join(tmpDir, "input.html");
  const tmpPdf = path.join(tmpDir, "output.pdf");
  let exit: { code: number | null; signal: string | null } | null = null;
  try {
    fs.writeFileSync(tmpHtml, isolated ? isolateTemplateHtml(html) : html, "utf8");
    let stderr = "";
    let failure: ChromeRunError | null = null;
    let pdfReady = false;
    try {
      const r = await runChromePrintBounded(
        chromePath,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
          // Throwaway profile per export: never share (and lock) the user's default Chrome profile.
          `--user-data-dir=${path.join(tmpDir, "profile")}`,
          "--no-first-run",
          "--no-default-browser-check",
          // throwaway profile never needs the user's keychain (and an isolated HOME has none to block on)
          "--use-mock-keychain",
          "--password-store=basic",
          // print is offline-only: every DNS lookup fails and every request goes to a dead proxy (loopback too)
          "--host-resolver-rules=MAP * ~NOTFOUND",
          "--proxy-server=http://127.0.0.1:9",
          "--proxy-bypass-list=<-loopback>",
          `--print-to-pdf=${tmpPdf}`,
          "--print-to-pdf-no-header",
          pathToFileURL(tmpHtml).href,
        ],
        {
          timeoutMs: CHROME_PDF_TIMEOUT_MS,
          onStage: (st) => {
            if (st.stage === "exited") exit = { code: st.code, signal: st.signal };
          },
        },
      );
      stderr = r.stderr;
      pdfReady = r.pdfReady;
    } catch (err) {
      failure = err instanceof ChromeRunError ? err : new ChromeRunError(err instanceof Error ? err.message : String(err), "SPAWN_FAILED", null, "");
      stderr = failure.stderr;
    }
    const out = readPdfOutput(tmpPdf);
    const exitCode = failure ? (typeof failure.code === "number" ? failure.code : null) : (exit as { code: number | null } | null)?.code ?? null;
    // a complete PDF (seen while running), or any %PDF- file after a clean exit (Chrome has finished writing it)
    if (!failure && out.isPdf && out.buf && (pdfReady || exitCode === 0)) return { buffer: out.buf, diagnostic: emptyDiagnostic() };
    const timedOut = failure?.code === "TIMEOUT";
    const spawnError = failure?.code === "SPAWN_FAILED" ? `${failure.message}\n` : "";
    return {
      buffer: null,
      aborted: failure?.code === "ABORTED",
      diagnostic: {
        reason: timedOut ? "timeout" : out.bytes > 0 ? "invalid_output" : "chrome_failed",
        exitCode,
        signal: failure ? (failure.signal ?? null) : ((exit as { signal: string | null } | null)?.signal ?? null),
        timedOut,
        outputBytes: out.bytes,
        stderrTail: (spawnError + stderr.split("\n").slice(-20).join("\n")).slice(-2000),
      },
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // a Chrome helper may still hold the profile; the OS temp reaper gets it
    }
  }
}

function emptyDiagnostic(): ChromeAttempt["diagnostic"] {
  return { reason: "chrome_failed", exitCode: null, signal: null, timedOut: false, outputBytes: 0, stderrTail: "" };
}

/**
 * Prints `html` with headless Chrome (`isolated`: the HTML is wrapped behind the server CSP head first). A transient
 * failure is retried once; a timeout or a server-close abort is not. A failure is never swallowed: html_only carries the diagnostic.
 */
export async function renderHtmlToPdfBuffer(html: string, opts: { isolated?: boolean } = {}): Promise<RenderedPdf> {
  const t0 = Date.now();
  const chromePath = resolveChromeBinaryPath();
  if (!chromePath) {
    return {
      buffer: null,
      engine: "html_only",
      diagnostic: { reason: "no_chrome", exitCode: null, signal: null, timedOut: false, outputBytes: 0, stderrTail: "", elapsedMs: 0, attempts: 0 },
    };
  }
  let last: ChromeAttempt | null = null;
  let attempts = 0;
  while (attempts < 2) {
    attempts += 1;
    last = await runChromePdfOnce(chromePath, html, Boolean(opts.isolated));
    if (last.buffer) return { buffer: last.buffer, engine: "chrome_pdf" };
    // a timeout or a render killed by server close is final — never restarted
    if (last.diagnostic.timedOut || last.aborted) break;
  }
  const diagnostic: ChromePdfDiagnostic = { ...last!.diagnostic, attempts, elapsedMs: Date.now() - t0 };
  console.warn(`[pdf-export] headless Chrome produced no PDF → html_only (${formatChromePdfDiagnostic(diagnostic)})`);
  return { buffer: null, engine: "html_only", diagnostic };
}

export async function exportDocToPdf(
  dataDir: string,
  doc: DocItem,
  opts?: ExportPdfOptions,
): Promise<ExportPdfResult> {
  const rawHtml = renderDocToPrintHtml(doc, opts);
  const suffix = crypto.randomBytes(3).toString("hex");
  const baseName = opts?.filename?.trim()
    ? sanitizePdfFilename(opts.filename)
    : sanitizePdfFilename(`${doc.title || doc.id}-${suffix}`);

  // Every export is isolated by the SERVER (client flags are irrelevant): one isolated HTML is the Chrome input, the
  // PDF-less fallback and the download; images are inlined only from the doc's own attachments.
  const isolated = true;
  const ownKeys = docOwnAttachmentKeys(doc);
  const html = isolateTemplateHtml(inlineTemplateAttachmentImages(rawHtml, dataDir, (key) => ownKeys.has(key)));
  const rendered = await renderHtmlToPdfBuffer(html, { isolated });
  if (rendered.engine === "chrome_pdf" && rendered.buffer) {
    const attachmentsDir = path.join(dataDir, "attachments");
    try {
      fs.mkdirSync(attachmentsDir, { recursive: true });
    } catch {
      // publishBufferExclusive reports the unusable directory
    }
    // Unique per export (same contract as pdf_template artifacts): attachments/<attId>-<filename>, served at
    // /api/attachments/<attId>/<filename>. A same-name export never replaces an older artifact or its source.
    const attId = `att_${crypto.randomBytes(8).toString("hex")}`;
    const storedName = `${attId}-${baseName}`;
    const targetPath = path.join(attachmentsDir, storedName);
    const unpublished = { ok: true as const, filename: baseName, url: null, filePath: null, pdfBuffer: rendered.buffer, html, engine: "chrome_pdf" as const, isolated };
    // the source record is committed BEFORE the file exists and rolled back if nothing was published
    try {
      recordExportArtifact(dataDir, storedName, { docId: doc.id });
    } catch (err) {
      console.warn("[pdf-export] source record failed, not publishing:", err instanceof Error ? err.message : err);
      return unpublished;
    }
    const { publishBufferExclusive } = await import("./pdf-template-render.ts");
    let refused: string | null;
    try {
      refused = publishBufferExclusive(rendered.buffer, targetPath, dataDir);
    } catch (err) {
      refused = err instanceof Error ? err.message : String(err);
    }
    if (refused) {
      console.warn("[pdf-export] publish refused:", refused);
      removeExportArtifact(dataDir, storedName);
      return unpublished;
    }
    return {
      ok: true,
      filename: baseName,
      url: `/api/attachments/${encodeURIComponent(attId)}/${encodeURIComponent(baseName)}`,
      filePath: targetPath,
      pdfBuffer: rendered.buffer,
      html,
      engine: "chrome_pdf",
      isolated,
    };
  }

  return {
    ok: true,
    filename: baseName,
    url: null,
    filePath: null,
    pdfBuffer: null,
    html,
    htmlFallback: html,
    engine: "html_only",
    isolated,
    ...(rendered.diagnostic ? { diagnostic: rendered.diagnostic } : {}),
  };
}
