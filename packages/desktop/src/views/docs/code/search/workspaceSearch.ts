/**
 * ⇧⌘F workspace search — client-side fallback until a server `GET /api/folders/:id/search` exists.
 * Bounded so a huge repo can never freeze the renderer or pull big/binary files over the wire:
 * - budgets are UTF-8 BYTES and are enforced BEFORE transfer: files whose tree `size` exceeds the per-file
 *   budget or the remaining total budget are never read; every read gets `maxBytes = min(perFile, remaining)`
 *   so the server refuses (413/415) instead of sending; known binary extensions are never read;
 * - the AbortSignal is passed into every read (cancels the in-flight request); once aborted no further read is
 *   issued and the search rejects with AbortError (partial results are never reported as final).
 * Unsaved tab text wins over disk.
 */
import { isProbablyBinary } from "../files/fileGuards.ts";

export interface WorkspaceSearchLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxResults: number;
}

export const DEFAULT_SEARCH_LIMITS: WorkspaceSearchLimits = {
  maxFiles: 300,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
  maxResults: 500,
};

export interface WorkspaceSearchHit {
  relativePath: string;
  /** 1-based */
  line: number;
  /** 1-based */
  column: number;
  preview: string;
}

export interface WorkspaceSearchResult {
  results: WorkspaceSearchHit[];
  scannedFiles: number;
  truncated: boolean;
  skipped: { binary: number; tooLarge: number };
}

export interface WorkspaceReadOptions {
  /** The reader must not transfer more than this many bytes; over budget → `{ skipped: "tooLarge" }`. */
  maxBytes: number;
  signal?: AbortSignal;
}

/** File text, or a skip marker when the reader refused the file before transferring it. */
export type WorkspaceReadResult = string | { skipped: "tooLarge" | "binary"; size?: number };

const PREVIEW_MAX = 200;

const BINARY_EXTENSIONS = new Set(
  (
    "png jpg jpeg gif bmp ico icns webp tif tiff psd heic avif svgz mp3 mp4 m4a m4v mov avi mkv webm wav flac ogg aac " +
    "zip gz tgz bz2 xz 7z rar zst tar jar war ear dmg iso pkg deb rpm apk ipa exe dll so dylib a o obj lib bin dat " +
    "wasm class pyc pyo node woff woff2 ttf otf eot pdf doc docx xls xlsx ppt pptx key numbers pages sqlite sqlite3 db " +
    "pak asar lockb"
  ).split(" "),
);

export function hasBinaryExtension(relativePath: string): boolean {
  const base = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 && BINARY_EXTENSIONS.has(base.slice(dot + 1).toLowerCase());
}

const encoder = new TextEncoder();
const utf8Bytes = (text: string): number => encoder.encode(text).length;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("search aborted", "AbortError");
}

export async function searchWorkspace(input: {
  files: ReadonlyArray<{ relativePath: string; size?: number }>;
  query: string;
  readFile: (relativePath: string, opts: WorkspaceReadOptions) => Promise<WorkspaceReadResult>;
  openTexts?: ReadonlyMap<string, string>;
  caseSensitive?: boolean;
  signal?: AbortSignal;
  limits?: Partial<WorkspaceSearchLimits>;
}): Promise<WorkspaceSearchResult> {
  const limits = { ...DEFAULT_SEARCH_LIMITS, ...input.limits };
  const { signal } = input;
  const out: WorkspaceSearchResult = { results: [], scannedFiles: 0, truncated: false, skipped: { binary: 0, tooLarge: 0 } };
  const query = input.query.trim();
  if (!query) return out;
  throwIfAborted(signal);
  const needle = input.caseSensitive ? query : query.toLowerCase();
  const files = [...input.files].sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
  let totalBytes = 0;

  for (const file of files) {
    throwIfAborted(signal);
    if (out.scannedFiles >= limits.maxFiles) {
      out.truncated = true;
      break;
    }
    const remaining = limits.maxTotalBytes - totalBytes;
    const maxBytes = Math.min(limits.maxFileBytes, remaining);
    let text = input.openTexts?.get(file.relativePath);
    if (text === undefined) {
      // budget checks on metadata only — nothing is transferred for skipped files
      if (hasBinaryExtension(file.relativePath)) {
        out.skipped.binary += 1;
        continue;
      }
      if (file.size !== undefined && file.size > limits.maxFileBytes) {
        out.skipped.tooLarge += 1;
        out.truncated = true;
        continue;
      }
      if (maxBytes <= 0 || (file.size !== undefined && file.size > remaining)) {
        out.truncated = true;
        break;
      }
      const read = await input.readFile(file.relativePath, { maxBytes, signal });
      throwIfAborted(signal);
      if (typeof read !== "string") {
        if (read.skipped === "binary") {
          out.skipped.binary += 1;
          continue;
        }
        out.truncated = true;
        // refused because of the remaining TOTAL budget (not the per-file one) → stop reading
        if (maxBytes < limits.maxFileBytes && (read.size === undefined || read.size <= limits.maxFileBytes)) break;
        out.skipped.tooLarge += 1;
        continue;
      }
      text = read;
    }
    out.scannedFiles += 1;
    if (isProbablyBinary(text)) {
      out.skipped.binary += 1;
      continue;
    }
    const bytes = utf8Bytes(text);
    if (bytes > limits.maxFileBytes) {
      out.skipped.tooLarge += 1;
      out.truncated = true;
      continue;
    }
    totalBytes += bytes;
    if (totalBytes > limits.maxTotalBytes) {
      out.truncated = true;
      break;
    }
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i]!.replace(/\r$/, "");
      const hay = input.caseSensitive ? raw : raw.toLowerCase();
      let from = 0;
      for (;;) {
        const idx = hay.indexOf(needle, from);
        if (idx === -1) break;
        if (out.results.length >= limits.maxResults) {
          out.truncated = true;
          return out;
        }
        out.results.push({ relativePath: file.relativePath, line: i + 1, column: idx + 1, preview: raw.slice(0, PREVIEW_MAX) });
        from = idx + Math.max(1, needle.length);
      }
    }
  }
  return out;
}
