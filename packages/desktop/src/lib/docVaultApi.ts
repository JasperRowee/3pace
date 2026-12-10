/**
 * Track 0 doc vault client: versions, trash, per-hunk AI review.
 * All calls resolve to structured results and never throw.
 */
import type { DocItem, DocVersionSnapshot, ReviewDiffItem, TrashMetadata } from "@3pace/shared";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export type VaultResult<T> = ({ ok: true } & T) | { ok: false; code?: string; error: string; status: number };

async function call<T>(path: string, init?: RequestInit): Promise<VaultResult<T>> {
  try {
    const res = await fetch(`${API_ORIGIN}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        status: res.status,
        code: typeof data.code === "string" ? data.code : undefined,
        error: String(data.message ?? data.error ?? `请求失败 (${res.status})`),
      };
    }
    return { ok: true, ...(data as T) };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : "连不上本机服务" };
  }
}

const enc = encodeURIComponent;

export const docVaultApi = {
  listVersions: (docId: string, opts: { before?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (opts.before !== undefined) qs.set("before", String(opts.before));
    if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
    const q = qs.toString();
    return call<{ versions: DocVersionSnapshot[] }>(`/api/docs/${enc(docId)}/versions${q ? `?${q}` : ""}`);
  },
  restoreVersion: (docId: string, versionId: string) =>
    call<{ headVersionId: string; doc: DocItem }>(`/api/docs/${enc(docId)}/versions/${enc(versionId)}/restore`, {
      method: "POST",
      headers: { "Idempotency-Key": `${docId}:${versionId}:${Date.now()}` },
      body: "{}",
    }),
  pinVersion: (docId: string, versionId: string, pinned: boolean) =>
    call<{ version: DocVersionSnapshot }>(`/api/docs/${enc(docId)}/versions/${enc(versionId)}`, {
      method: "PATCH",
      body: JSON.stringify({ pinned }),
    }),
  /** "加入项目上下文": pin hosted docs into a project's knowledge base. Denials come back as FORBIDDEN_NEEDS_APPROVAL. */
  addToProjectContext: (projectId: string, docIds: string[]) =>
    call<{ added: string[]; rejected: Array<{ docId: string; reason: string }> }>("/api/docs/project-context", {
      method: "POST",
      body: JSON.stringify({ projectId, docIds }),
    }),
  listTrash: () => call<{ items: TrashMetadata[] }>("/api/trash"),
  restoreTrash: (docId: string) =>
    call<{ restoredIds: string[]; alreadyRestored: boolean }>(`/api/trash/${enc(docId)}/restore`, { method: "POST", body: "{}" }),
  purgeTrash: (docId: string) => call<{ purgedIds: string[] }>(`/api/trash/${enc(docId)}`, { method: "DELETE" }),
  decideHunk: (reviewId: string, hunkId: string, decision: "accept" | "reject") =>
    call<{ review: ReviewDiffItem }>(`/api/reviews/${enc(reviewId)}/hunks/${enc(hunkId)}`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    }),
};

/** Number of AI hunks still awaiting a decision for a doc. */
export function countPendingHunks(reviews: readonly ReviewDiffItem[] | undefined, docId: string): number {
  let n = 0;
  for (const r of reviews ?? []) {
    if (r.docId !== docId || (r.status !== "pending" && r.status !== "partial")) continue;
    n += (r.hunks ?? []).filter((h) => h.status === "pending").length;
  }
  return n;
}
