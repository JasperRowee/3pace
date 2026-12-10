/** Track 6 client: deck autosave, PPTX download (server export, ACL enforced there). Structured results, never throws. */
import type { SlideSaveResult } from "./slideSync.ts";

const API_ORIGIN = typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

/** Exactly the fields a slide PATCH may carry: the canonical deck body and the base it was edited from. */
export function slidePatchBody(content: string, baseFingerprint: string): { content: string; baseFingerprint: string } {
  return { content, baseFingerprint };
}

export async function saveSlideContent(docId: string, content: string, baseFingerprint: string): Promise<SlideSaveResult> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(slidePatchBody(content, baseFingerprint)),
    });
    const text = await res.text();
    const data = (text ? JSON.parse(text) : {}) as { ok?: boolean; code?: string; error?: string; message?: string; reason?: string; doc?: { content?: unknown; docRev?: unknown } };
    const stamp = typeof data.doc?.docRev === "number" && Number.isFinite(data.doc.docRev) ? { stamp: data.doc.docRev } : {};
    if (res.status === 409 && data.code === "DIFF_STALE" && typeof data.doc?.content === "string") return { kind: "stale", serverContent: data.doc.content, ...stamp };
    if (!res.ok || data.ok === false) return { kind: "error", error: String(data.message ?? data.error ?? data.reason ?? `保存失败 (${res.status})`), ...(data.code ? { code: data.code } : {}) };
    return { kind: "saved", ...stamp };
  } catch (err) {
    return { kind: "error", error: err instanceof Error ? err.message : "连不上本机服务" };
  }
}

export function safeSlideFileBase(title: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\.{2,}/g, ".").replace(/^[.\s]+/, "").trim().slice(0, 120);
  return base || "slides";
}

function download(url: string, name: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** POST /api/docs/:id/export-pptx?download=1 → editable .pptx; returns a user-facing notice. */
export async function downloadPptx(docId: string, title: string): Promise<{ ok: boolean; notice: string }> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/export-pptx?download=1`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const type = res.headers.get("content-type") ?? "";
    if (res.ok && !type.includes("application/json")) {
      const url = URL.createObjectURL(await res.blob());
      download(url, `${safeSlideFileBase(title)}.pptx`);
      URL.revokeObjectURL(url);
      return { ok: true, notice: "已导出 PowerPoint (.pptx)" };
    }
    const data = (await res.json().catch(() => ({}))) as { status?: string; message?: string; error?: string; code?: string };
    if (data.status === "confirmation_required") return { ok: false, notice: "导出需要授权，已发送确认请求" };
    return { ok: false, notice: data.message || data.error || "导出失败" };
  } catch {
    return { ok: false, notice: "无法连接本机服务，导出失败" };
  }
}

/** Same-origin attachment path (thumbnails / presenter SVG only accept same-origin paths). */
export function slideAttachmentPath(attachmentId: string, name: string): string {
  return `/api/attachments/${encodeURIComponent(attachmentId)}/${encodeURIComponent(name.replace(/[^\w.\-一-龥]+/g, "_") || "image")}`;
}

/**
 * Vector PDF of the deck through the server's bounded headless-Chrome renderer (`/api/docs/:id/export-pdf`): no client
 * HTML is sent — the server renders the stored deck itself (one SVG page per slide, ACL + egress guard enforced there).
 */
export async function downloadSlidePdf(docId: string, title: string): Promise<{ ok: boolean; notice: string }> {
  const filename = `${safeSlideFileBase(title)}.pdf`;
  try {
    const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/export-pdf`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ landscape: true, filename }) });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; url?: string; filename?: string; engine?: string; status?: string; message?: string; error?: string };
    if (data.status === "confirmation_required") return { ok: false, notice: "导出需要授权，已发送确认请求" };
    if (!res.ok || !data.ok || !data.url) return { ok: false, notice: data.message || data.error || "PDF 导出失败" };
    if (data.engine && data.engine !== "chrome_pdf") return { ok: false, notice: "本机未找到 Chrome / Chromium，无法生成矢量 PDF" };
    download(/^https?:/i.test(data.url) ? data.url : `${API_ORIGIN}${data.url}`, data.filename || filename);
    return { ok: true, notice: "PDF 已开始下载" };
  } catch {
    return { ok: false, notice: "无法连接本机服务，导出失败" };
  }
}
