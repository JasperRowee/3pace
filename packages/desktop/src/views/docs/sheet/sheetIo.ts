/** Sheet import / export helpers (server xlsx via ExcelJS, local CSV / PDF), moved out of the editor component. */
import type { DocItem, SheetEngine, SheetTab } from "@3pace/shared";
import { usedSize } from "@3pace/shared";
import { exportHtmlAsVectorPdf } from "../docTemplates.ts";

export const API_ORIGIN = typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const i = result.indexOf(",");
      resolve(i >= 0 ? result.slice(i + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function download(href: string, name: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.click();
}

/** Displayed values (formulas evaluated, formats applied) as RFC 4180 CSV with a UTF-8 BOM. */
export function sheetToCsv(tab: SheetTab, engine: SheetEngine): string {
  const { rows, cols } = usedSize(tab);
  const lines: string[] = [];
  for (let r = 0; r < rows; r++) {
    const vals: string[] = [];
    for (let c = 0; c < cols; c++) {
      const cell = tab.rows[r]?.[c];
      const v = cell && cell.raw !== "" ? engine.display(tab.id, r, c, cell.displayFormat ?? cell.format) : "";
      vals.push(/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    }
    lines.push(vals.join(","));
  }
  return `﻿${lines.join("\n")}`;
}

export function downloadCsv(doc: DocItem, tab: SheetTab, engine: SheetEngine) {
  const url = URL.createObjectURL(new Blob([sheetToCsv(tab, engine)], { type: "text/csv;charset=utf-8;" }));
  download(url, `${doc.title || "sheet"}-${tab.title}.csv`);
  URL.revokeObjectURL(url);
}

/** Server export of every sheet (ExcelJS); returns a user-facing notice. */
export async function downloadXlsx(doc: DocItem, activeIndex: number): Promise<{ ok: boolean; notice: string }> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(doc.id)}/export-xlsx?download=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sheetIndex: activeIndex }),
    });
    const type = res.headers.get("content-type") ?? "";
    if (res.ok && !type.includes("application/json")) {
      const url = URL.createObjectURL(await res.blob());
      download(url, `${doc.title || "sheet"}.xlsx`);
      URL.revokeObjectURL(url);
      return { ok: true, notice: "已导出 Excel (.xlsx)，包含全部工作表" };
    }
    const data = (await res.json().catch(() => ({}))) as { status?: string; message?: string; error?: string; reason?: string };
    if (data.status === "confirmation_required") return { ok: false, notice: "导出需要授权，已发送确认请求" };
    return { ok: false, notice: data.message || data.error || "导出失败" };
  } catch {
    return { ok: false, notice: "无法连接本机服务，导出失败" };
  }
}

export async function downloadPdf(doc: DocItem, tab: SheetTab, engine: SheetEngine): Promise<string> {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const { rows, cols } = usedSize(tab);
  const body = Array.from({ length: Math.min(rows, 2000) }, (_, r) => {
    const cells = Array.from({ length: cols }, (__, c) => {
      const cell = tab.rows[r]?.[c];
      const v = cell && cell.raw !== "" ? engine.display(tab.id, r, c, cell.displayFormat ?? cell.format) : "";
      const tag = r < Math.max(1, tab.frozenRows) ? "th" : "td";
      return `<${tag}>${esc(v)}</${tag}>`;
    }).join("");
    return `<tr>${cells}</tr>`;
  }).join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(doc.title || "表格")}</title><style>body{font-family:-apple-system,"PingFang SC",sans-serif;padding:24px;color:#0d0d0d}h1{font-size:18px;margin:0 0 14px}table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}th,td{border:0.5px solid #d6d6d6;padding:6px 8px;text-align:left}th{background:#f7f7f7;font-weight:600}</style></head><body><h1>${esc(doc.title || tab.title)}</h1><table>${body}</table></body></html>`;
  const res = await exportHtmlAsVectorPdf({ docId: doc.id, html, landscape: true, filename: `${(doc.title || tab.title || "sheet").trim()}.pdf` });
  return res.ok ? (res.savedPath ? "已导出 PDF" : "PDF 已开始下载") : res.canceled ? "" : "PDF 导出失败";
}

/** POST /api/docs/import-xlsx: a new private sheet doc with every worksheet. */
export async function importSpreadsheet(file: File, projectId: string | null): Promise<{ ok: true; doc: DocItem; warnings: string[] } | { ok: false; message: string }> {
  try {
    const base64 = await readFileAsBase64(file);
    const res = await fetch(`${API_ORIGIN}/api/docs/import-xlsx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: file.name.replace(/\.(xlsx|xls|csv)$/i, "").trim() || "导入表格", projectId, base64, filename: file.name }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; doc?: DocItem; warnings?: string[]; message?: string; error?: string };
    if (res.ok && data.ok && data.doc) return { ok: true, doc: data.doc, warnings: data.warnings ?? [] };
    return { ok: false, message: data.message || data.error || "导入失败，请检查文件格式" };
  } catch {
    return { ok: false, message: "导入失败，无法连接本机服务" };
  }
}

/** TSV of displayed values (copy / forward previews). */
export function sheetPlainSummary(tab: SheetTab, engine: SheetEngine, maxRows = 60): string {
  const { rows, cols } = usedSize(tab);
  const lines: string[] = [];
  for (let r = 0; r < Math.min(rows, maxRows); r++) {
    const vals = Array.from({ length: cols }, (_, c) => {
      const cell = tab.rows[r]?.[c];
      return cell && cell.raw !== "" ? engine.display(tab.id, r, c, cell.displayFormat ?? cell.format) : "";
    });
    if (vals.some(Boolean)) lines.push(vals.join("\t"));
  }
  return lines.join("\n");
}
