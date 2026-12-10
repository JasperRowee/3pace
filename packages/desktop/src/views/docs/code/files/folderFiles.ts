/**
 * Mounted-folder file IO for the IDE (content + `git diff` for the file).
 * Falls back to `desktopApi.fetchFolderFile` when the JSON endpoint is unreachable.
 */
import type { LocalFileNode } from "@3pace/shared";
import { desktopApi } from "../../../../lib/api.ts";
import type { WorkspaceReadOptions, WorkspaceReadResult } from "../search/workspaceSearch.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export function folderApiOrigin(): string {
  return API_ORIGIN;
}

export async function fetchFolderFileWithDiff(folderId: string, relativePath: string): Promise<{ content: string; gitDiff: string }> {
  const qs = new URLSearchParams({ path: relativePath });
  try {
    const res = await fetch(`${API_ORIGIN}/api/folders/${encodeURIComponent(folderId)}/file?${qs.toString()}`);
    if (res.ok) {
      const raw = await res.text();
      if (!raw) return { content: "", gitDiff: "" };
      try {
        const parsed = JSON.parse(raw) as { content?: unknown; gitDiff?: unknown } | string;
        if (typeof parsed === "string") return { content: parsed, gitDiff: "" };
        return {
          content: typeof parsed.content === "string" ? parsed.content : "",
          gitDiff: typeof parsed.gitDiff === "string" ? parsed.gitDiff : "",
        };
      } catch {
        return { content: raw, gitDiff: "" };
      }
    }
  } catch {
    // fall through to desktopApi
  }
  return { content: await desktopApi.fetchFolderFile(folderId, relativePath), gitDiff: "" };
}

/**
 * ⇧⌘F budgeted read: the server refuses over-budget (413) / binary (415) files before sending them, and the
 * AbortSignal cancels the in-flight request (rejects with AbortError). Missing file / network error → "".
 */
export async function fetchFolderFileForSearch(folderId: string, relativePath: string, opts: WorkspaceReadOptions): Promise<WorkspaceReadResult> {
  const qs = new URLSearchParams({ path: relativePath, maxBytes: String(Math.max(0, Math.floor(opts.maxBytes))) });
  try {
    const res = await fetch(`${API_ORIGIN}/api/folders/${encodeURIComponent(folderId)}/file?${qs.toString()}`, { signal: opts.signal });
    const body = (await res.json().catch(() => null)) as { content?: unknown; skipped?: unknown; size?: unknown } | null;
    const size = typeof body?.size === "number" ? body.size : undefined;
    if (res.status === 413) return { skipped: "tooLarge", ...(size !== undefined ? { size } : {}) };
    if (res.status === 415) return { skipped: "binary", ...(size !== undefined ? { size } : {}) };
    return res.ok && typeof body?.content === "string" ? body.content : "";
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      throw err instanceof DOMException && err.name === "AbortError" ? err : new DOMException("search aborted", "AbortError");
    }
    return "";
  }
}

export function flattenFileNodes(nodes: LocalFileNode[]): LocalFileNode[] {
  const out: LocalFileNode[] = [];
  const walk = (list: LocalFileNode[]) => {
    for (const n of list) {
      if (n.kind === "file") out.push(n);
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

export function filterTreeNodes(nodes: LocalFileNode[], query: string): LocalFileNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const out: LocalFileNode[] = [];
  for (const n of nodes) {
    if (n.kind === "dir") {
      const children = filterTreeNodes(n.children ?? [], q);
      if (children.length > 0 || n.name.toLowerCase().includes(q)) out.push({ ...n, children: children.length > 0 ? children : n.children });
    } else if (n.relativePath.toLowerCase().includes(q)) {
      out.push(n);
    }
  }
  return out;
}
