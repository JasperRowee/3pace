/** Track 5 client: system font families and lossless image revisions (structured results, never throws). */
import type { ImageRevisionRequest, ImageRevisionResponse, SystemFontListResponse } from "@3pace/shared";
import type { DesignSaveResult } from "./designSync.ts";

const API_ORIGIN = typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export type DesignApiResult<T> = ({ ok: true } & T) | { ok: false; status: number; code?: string; error: string };

async function call<T>(path: string, init?: RequestInit): Promise<DesignApiResult<T>> {
  try {
    const res = await fetch(`${API_ORIGIN}${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok || data.ok === false) {
      return { ok: false, status: res.status, code: typeof data.code === "string" ? data.code : undefined, error: String(data.error ?? data.message ?? `请求失败 (${res.status})`) };
    }
    return { ok: true, ...(data as T) };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : "连不上本机服务" };
  }
}

/** Families shown before / without the local list (always available on macOS). */
export const FALLBACK_FONTS = ["PingFang SC", "Geist", "Helvetica Neue", "Songti SC", "Kaiti SC", "Menlo", "Avenir Next", "Georgia"];

let fontsPromise: Promise<string[]> | null = null;

export function loadSystemFonts(): Promise<string[]> {
  fontsPromise ??= call<Omit<SystemFontListResponse, "ok">>("/api/system/fonts").then((r) => {
    if (!r.ok || !Array.isArray(r.families) || r.families.length === 0) {
      fontsPromise = null;
      return FALLBACK_FONTS;
    }
    return [...new Set([...r.families, ...FALLBACK_FONTS])].sort((a, b) => a.localeCompare(b, "en"));
  });
  return fontsPromise;
}

export function saveImageRevision(docId: string, body: ImageRevisionRequest): Promise<DesignApiResult<Omit<ImageRevisionResponse, "ok">>> {
  return call(`/api/docs/${encodeURIComponent(docId)}/image-revision`, { method: "POST", body: JSON.stringify(body) });
}

/**
 * Atomic batch decision on a pending design proposal (an artboard + the hunks it depends on): ONE request, ACL and
 * project policy checked by the server; any missing dependency / stale hunk refuses the whole batch (zero writes).
 */
export function decideHunksBatch(reviewId: string, hunkIds: string[], decision: "accept" | "reject"): Promise<DesignApiResult<{ review?: unknown }>> {
  return call(`/api/reviews/${encodeURIComponent(reviewId)}/hunks-batch`, { method: "POST", body: JSON.stringify({ decision, hunkIds }) });
}

/** Same-origin URL for an attachment id + name (what the renderer loads; never a remote URL). */
export function attachmentUrl(attachmentId: string, name: string): string {
  return `${API_ORIGIN}/api/attachments/${encodeURIComponent(attachmentId)}/${encodeURIComponent(name.replace(/[^\w.\-一-龥]+/g, "_") || "image")}`;
}

/**
 * Autosave of a design / image-layer body against the server body it was edited from (`baseFingerprint`): a moved
 * base comes back as `stale` with the live body (nothing was written), so the caller merges instead of overwriting.
 */
export async function saveDesignContent(docId: string, content: string, baseFingerprint: string): Promise<DesignSaveResult> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, baseFingerprint }),
    });
    const text = await res.text();
    const data = (text ? JSON.parse(text) : {}) as { ok?: boolean; code?: string; error?: string; reason?: string; doc?: { content?: unknown; docRev?: unknown } };
    // the server's monotonic revision (vault doc event sequence) — never the wall clock, which repeats within a ms
    const stamp = typeof data.doc?.docRev === "number" && Number.isFinite(data.doc.docRev) ? { stamp: data.doc.docRev } : {};
    if (res.status === 409 && data.code === "DIFF_STALE" && typeof data.doc?.content === "string") return { kind: "stale", serverContent: data.doc.content, ...stamp };
    if (!res.ok || data.ok === false) return { kind: "error", error: String(data.error ?? data.reason ?? `保存失败 (${res.status})`) };
    return { kind: "saved", ...stamp };
  } catch (err) {
    return { kind: "error", error: err instanceof Error ? err.message : "连不上本机服务" };
  }
}
