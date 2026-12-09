import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { decodeXlsx, parseCsvText, readZip } from "./xlsx-codec.ts";

const execFileAsync = promisify(execFile);

const TEXTUTIL_EXTS = new Set([".docx", ".doc", ".rtf", ".odt", ".webarchive"]);
const SPREADSHEET_EXTS = new Set([".xlsx", ".xls", ".csv"]);
const PRESENTATION_EXTS = new Set([".pptx"]);
const MAX_TABLE_ROWS = 200;

export type OfficePreviewResult =
  | { ok: true; html: string; title: string; ext: string }
  | { ok: false; status: number; error: string };

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Strip potentially dangerous active content (<script>, <iframe>, <object>, <embed>,
 * inline event handlers, and javascript: URLs) from converted HTML.
 */
export function sanitizePreviewHtml(rawHtml: string): string {
  let clean = rawHtml;
  clean = clean.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  clean = clean.replace(/<script\b[^>]*\/?>/gi, "");
  clean = clean.replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "");
  clean = clean.replace(/<iframe\b[^>]*\/?>/gi, "");
  clean = clean.replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, "");
  clean = clean.replace(/<embed\b[^>]*\/?>/gi, "");
  clean = clean.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  clean = clean.replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
  return clean;
}

async function convertWithTextutil(filePath: string): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error("当前平台不支持 textutil 文档转换（仅 macOS 可用）");
  }
  const { stdout } = await execFileAsync(
    "textutil",
    ["-convert", "html", "-stdout", filePath],
    {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 15_000,
    },
  );
  return sanitizePreviewHtml(String(stdout ?? ""));
}

function renderPptxToHtml(filePath: string, title: string): string {
  const buf = fs.readFileSync(filePath);
  const entries = readZip(buf);

  const slideEntries: Array<{ index: number; xml: string }> = [];
  for (const [entryName, data] of entries.entries()) {
    const m = entryName.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (!m) continue;
    const idx = Number.parseInt(m[1]!, 10);
    if (!Number.isFinite(idx)) continue;
    slideEntries.push({ index: idx, xml: data.toString("utf8") });
  }
  slideEntries.sort((a, b) => a.index - b.index);

  const sections: string[] = [];
  for (let i = 0; i < slideEntries.length; i += 1) {
    const slide = slideEntries[i]!;
    const paragraphs: string[] = [];
    const pMatches = slide.xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi);
    for (const pm of pMatches) {
      const pBody = pm[1] ?? "";
      const runs: string[] = [];
      for (const tm of pBody.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi)) {
        const text = decodeXmlEntities(tm[1] ?? "");
        if (text) runs.push(text);
      }
      const line = runs.join("").trim();
      if (line) paragraphs.push(line);
    }
    const contentHtml =
      paragraphs.length > 0
        ? paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n")
        : '<p class="empty">（空白幻灯片）</p>';
    sections.push(
      `<section class="slide"><h2>第 ${i + 1} 页</h2><div class="slide-body">${contentHtml}</div></section>`,
    );
  }

  const bodyHtml =
    sections.length > 0
      ? sections.join("\n")
      : '<section class="slide"><h2>演示文稿</h2><p class="empty">未解析到可显示的幻灯片文本</p></section>';

  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8" />',
    `<title>${escapeHtml(title)}</title>`,
    "<style>",
    "body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;margin:0;padding:24px;background:#f5f6f8;color:#1f2329;line-height:1.6;}",
    ".deck{max-width:860px;margin:0 auto;display:flex;flex-direction:column;gap:16px;}",
    ".slide{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:24px 28px;box-shadow:0 1px 3px rgba(0,0,0,0.04);}",
    ".slide h2{margin:0 0 12px 0;font-size:15px;font-weight:600;color:#4b5563;border-bottom:1px solid #f0f1f3;padding-bottom:8px;}",
    ".slide-body p{margin:6px 0;font-size:15px;white-space:pre-wrap;word-break:break-word;}",
    ".slide-body p.empty{color:#9ca3af;font-style:italic;}",
    "</style>",
    "</head>",
    `<body><div class="deck">${bodyHtml}</div></body>`,
    "</html>",
  ].join("\n");
}

function renderSpreadsheetTableHtml(
  title: string,
  sheets: Array<{ name: string; columns: string[]; rows: string[][] }>,
): string {
  const sheetBlocks = sheets.map((sheet) => {
    const totalRows = sheet.rows.length;
    const slicedRows = sheet.rows.slice(0, MAX_TABLE_ROWS);
    const colCount = Math.max(
      sheet.columns.length,
      ...slicedRows.map((r) => r.length),
      0,
    );
    const headerCells = Array.from({ length: colCount }, (_, idx) => {
      const label = sheet.columns[idx] ?? `列 ${idx + 1}`;
      return `<th>${escapeHtml(label)}</th>`;
    }).join("");
    const bodyRows = slicedRows
      .map((row) => {
        const tds = Array.from({ length: colCount }, (_, idx) => `<td>${escapeHtml(row[idx] ?? "")}</td>`).join("");
        return `<tr>${tds}</tr>`;
      })
      .join("\n");
    const truncatedNotice =
      totalRows > MAX_TABLE_ROWS
        ? `<p class="notice">仅预览前 ${MAX_TABLE_ROWS} 行（共 ${totalRows} 行）</p>`
        : "";
    return [
      '<section class="sheet">',
      `<h2>${escapeHtml(sheet.name)}</h2>`,
      '<div class="table-wrap"><table>',
      headerCells ? `<thead><tr>${headerCells}</tr></thead>` : "",
      `<tbody>${bodyRows}</tbody>`,
      "</table></div>",
      truncatedNotice,
      "</section>",
    ].join("\n");
  });

  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8" />',
    `<title>${escapeHtml(title)}</title>`,
    "<style>",
    "body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;margin:0;padding:20px;background:#f8f9fb;color:#1f2329;}",
    ".sheet{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:16px;margin-bottom:16px;}",
    ".sheet h2{margin:0 0 12px 0;font-size:15px;font-weight:600;color:#374151;}",
    ".table-wrap{overflow:auto;max-width:100%;}",
    "table{border-collapse:collapse;width:100%;font-size:13px;}",
    "th,td{border:1px solid #e5e7eb;padding:6px 10px;text-align:left;vertical-align:top;white-space:pre-wrap;word-break:break-word;}",
    "thead th{background:#f3f4f6;font-weight:600;color:#111827;}",
    "tbody tr:nth-child(even){background:#fafafa;}",
    ".notice{margin:10px 0 0 0;font-size:12px;color:#6b7280;}",
    "</style>",
    "</head>",
    `<body>${sheetBlocks.join("\n")}</body>`,
    "</html>",
  ].join("\n");
}

export async function convertOfficeFileToHtml(
  filePath: string,
  displayName?: string,
): Promise<OfficePreviewResult> {
  const title = (displayName && displayName.trim()) || path.basename(filePath);
  const ext = path.extname(title || filePath).toLowerCase() || path.extname(filePath).toLowerCase();

  if (TEXTUTIL_EXTS.has(ext)) {
    try {
      const html = await convertWithTextutil(filePath);
      return { ok: true, html, title, ext };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, status: 500, error: `文档转换为 HTML 失败：${message}` };
    }
  }

  if (PRESENTATION_EXTS.has(ext)) {
    try {
      const html = renderPptxToHtml(filePath, title);
      return { ok: true, html, title, ext };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, status: 500, error: `PPTX 解析失败：${message}` };
    }
  }

  if (SPREADSHEET_EXTS.has(ext)) {
    try {
      if (ext === ".csv") {
        const csvText = fs.readFileSync(filePath, "utf8");
        const parsed = parseCsvText(csvText);
        const sheetName = title.replace(/\.csv$/i, "") || "Sheet1";
        const html = renderSpreadsheetTableHtml(title, [
          { name: sheetName, columns: parsed.columns, rows: parsed.rows },
        ]);
        return { ok: true, html, title, ext };
      }
      if (ext === ".xlsx") {
        const buf = fs.readFileSync(filePath);
        const decoded = decodeXlsx(buf);
        const html = renderSpreadsheetTableHtml(title, [
          { name: decoded.sheetName || "Sheet1", columns: decoded.columns, rows: decoded.rows },
        ]);
        return { ok: true, html, title, ext };
      }
      // Legacy .xls: try macOS textutil if available
      const html = await convertWithTextutil(filePath);
      return { ok: true, html, title, ext };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, status: 500, error: `表格文件预览失败：${message}` };
    }
  }

  return {
    ok: false,
    status: 415,
    error: `暂不支持将 ${ext || "该"} 类型文件转换为 HTML 预览`,
  };
}
