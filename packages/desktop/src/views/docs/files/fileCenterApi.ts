/**
 * Track 9 client for the file center: vault FTS5 search and HTTP Range reads.
 * Trash / versions reuse docVaultApi. All calls resolve to structured results (no throws) except fetchByteRange,
 * whose callers (RangeTextReader) surface the error state themselves.
 */
import type { DocKind, DocSearchHit, ReviewDiffItem } from "@3pace/shared";

const API_ORIGIN =
  typeof window !== "undefined" && window.location?.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export function resolveApiUrl(url: string): string {
  return url.startsWith("/") ? `${API_ORIGIN}${url}` : url;
}

export type SearchResult =
  | { ok: true; hits: DocSearchHit[]; engine: "fts5" | "scan" }
  | { ok: false; status: number; code?: string; error: string };

export async function searchDocs(
  q: string,
  opts: { kind?: DocKind; limit?: number; signal?: AbortSignal } = {},
): Promise<SearchResult> {
  const qs = new URLSearchParams({ q });
  if (opts.kind) qs.set("kind", opts.kind);
  if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
  try {
    const res = await fetch(resolveApiUrl(`/api/docs/search?${qs.toString()}`), { signal: opts.signal });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      data = {};
    }
    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        status: res.status,
        code: typeof data.code === "string" ? data.code : undefined,
        error: String(data.message ?? data.error ?? `搜索失败 (${res.status})`),
      };
    }
    return {
      ok: true,
      hits: Array.isArray(data.hits) ? (data.hits as DocSearchHit[]) : [],
      engine: data.engine === "fts5" ? "fts5" : "scan",
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return { ok: false, status: 0, code: "ABORTED", error: "已取消" };
    return { ok: false, status: 0, error: err instanceof Error ? err.message : "连不上本机服务" };
  }
}

/** Reads bytes [start, endInclusive]. A 200 response (Range ignored) is sliced; anything else throws. */
export async function fetchByteRange(url: string, start: number, endInclusive: number, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(resolveApiUrl(url), { headers: { Range: `bytes=${start}-${endInclusive}` }, signal });
  if (res.status === 206) return new Uint8Array(await res.arrayBuffer());
  if (res.status === 200) return new Uint8Array(await res.arrayBuffer()).slice(start, endInclusive + 1);
  throw new Error(`Range 请求失败 (${res.status})`);
}

/** Total size of a remote file via a 1-byte Range probe (Content-Range) with Content-Length fallback. */
export async function fetchContentLength(url: string, signal?: AbortSignal): Promise<number | null> {
  try {
    const res = await fetch(resolveApiUrl(url), { headers: { Range: "bytes=0-0" }, signal });
    const cr = res.headers.get("content-range");
    const m = cr ? /\/(\d+)$/.exec(cr) : null;
    await res.body?.cancel().catch(() => {});
    if (m) return Number(m[1]);
    const len = res.headers.get("content-length");
    return res.status === 200 && len ? Number(len) : null;
  } catch {
    return null;
  }
}

/** FTS snippets carry highlight markup; render them as plain text only (never as HTML). */
export function stripSnippetMarkup(snippet: string): string {
  return snippet.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

export interface FileOpRequest {
  docId: string;
  newTitle?: string;
  newParentId?: string | null;
}

export type ProposeFileOpsResult =
  | { ok: true; review: ReviewDiffItem | null; rejected: Array<{ docId: string; reason: string }> }
  | { ok: false; status: number; code?: string; error: string };

/** Creates a pending Track 0 `file_ops` review; nothing is renamed / moved until a hunk is accepted. */
export async function proposeFileOps(ops: readonly FileOpRequest[], opts: { threadId?: string | null; summary?: string } = {}): Promise<ProposeFileOpsResult> {
  try {
    const res = await fetch(resolveApiUrl("/api/reviews/file-ops"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops, threadId: opts.threadId ?? null, summary: opts.summary }),
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      data = {};
    }
    if (!res.ok || data.ok === false) {
      return { ok: false, status: res.status, code: typeof data.code === "string" ? data.code : undefined, error: String(data.message ?? data.error ?? `请求失败 (${res.status})`) };
    }
    return {
      ok: true,
      review: (data.review as ReviewDiffItem | null) ?? null,
      rejected: Array.isArray(data.rejected) ? (data.rejected as Array<{ docId: string; reason: string }>) : [],
    };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : "连不上本机服务" };
  }
}
