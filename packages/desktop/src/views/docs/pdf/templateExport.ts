/**
 * pdf_template vector export — single path: the server's headless-Chrome renderer (`/api/docs/:id/export-pdf`).
 *
 * The Electron print bridge is deliberately NOT used: its print window runs with JavaScript and network on and
 * prints after a fixed delay. Here only HTML that passed `hardenForPrint` (strict CSP first in <head>: no
 * script-src, default-src 'none', images data: only; scripts / handlers / frames stripped) may leave the editor,
 * so the renderer can neither execute template code nor fetch anything, whichever Chrome prints it.
 */
import { PRINT_CSP } from "./sandboxBridge.ts";

export interface TemplateExportResult {
  ok: boolean;
  url?: string;
  engine?: string;
  code?: "NOT_HARDENED" | "HTTP_ERROR" | "HTML_ONLY" | "NETWORK";
  error?: string;
  /** kept for the editor's notice shape; the server path downloads instead of saving to a chosen path */
  savedPath?: string;
  canceled?: boolean;
}

const DEFAULT_API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const ACTIVE_CONTENT_RE =
  /<script\b|<(?:iframe|object|embed|frame|frameset|applet|portal|base|link)\b|\son[a-z]+\s*=|javascript:|file:\/\/|<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i;

/** True when the print CSP is the first element of <head> (exactly once) and no active content remains. */
export function isPrintHardened(html: string): boolean {
  if (!html || ACTIVE_CONTENT_RE.test(html)) return false;
  const csp = `<meta http-equiv="Content-Security-Policy" content="${PRINT_CSP}">`;
  const head = /<head\b[^>]*>/i.exec(html);
  if (!head) return false;
  if (!html.slice(head.index + head[0].length).startsWith(csp)) return false;
  return (html.match(/Content-Security-Policy/gi) ?? []).length === 1;
}

export async function exportTemplatePdfViaServer(options: {
  docId: string;
  html: string;
  landscape?: boolean;
  filename: string;
  fetchImpl?: typeof fetch;
  apiOrigin?: string;
}): Promise<TemplateExportResult> {
  if (!isPrintHardened(options.html)) {
    return { ok: false, code: "NOT_HARDENED", error: "导出内容未通过安全加固校验，已拒绝导出。" };
  }
  const origin = options.apiOrigin ?? DEFAULT_API_ORIGIN;
  const doFetch = options.fetchImpl ?? fetch;
  const filename = `${(options.filename || "document").trim().replace(/\.pdf$/i, "")}.pdf`;
  let res: Response;
  try {
    res = await doFetch(`${origin}/api/docs/${encodeURIComponent(options.docId)}/export-pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ html: options.html, landscape: Boolean(options.landscape), filename }),
    });
  } catch (err) {
    return { ok: false, code: "NETWORK", error: err instanceof Error ? err.message : "无法连接本机服务" };
  }
  if (!res.ok) return { ok: false, code: "HTTP_ERROR", error: `导出失败（HTTP ${res.status}）` };
  let data: { ok?: boolean; filename?: string; url?: string; engine?: string; error?: string };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    return { ok: false, code: "HTTP_ERROR", error: "导出服务返回了无法解析的结果" };
  }
  if (!data.ok || !data.url) return { ok: false, code: "HTTP_ERROR", error: data.error || "导出失败，请重试" };
  if (data.engine && data.engine !== "chrome_pdf") {
    return { ok: false, code: "HTML_ONLY", engine: data.engine, error: "本机未找到 Chrome / Chromium，无法生成矢量 PDF。" };
  }
  const downloadUrl = /^https?:/i.test(data.url) ? data.url : `${origin}${data.url}`;
  const a = document.createElement("a");
  a.href = downloadUrl;
  a.download = data.filename || filename;
  a.rel = "noopener noreferrer";
  a.click();
  return { ok: true, url: downloadUrl, engine: data.engine ?? "chrome_pdf" };
}
