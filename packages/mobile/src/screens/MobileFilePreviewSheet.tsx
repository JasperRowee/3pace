import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactItem, ChatAttachment } from "@3pace/shared";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Folder,
  Forward,
  Globe,
  Loader2,
  RefreshCw,
  Share2,
} from "lucide-react";
import {
  getAuthHeaders,
  type ArtifactPreviewMeta,
  type MobileApiClient,
} from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import {
  buildMobileDownloadUrl,
  resolveAbsoluteFileUrl,
  resolveMobileFileUrl,
  shareExternally,
} from "../lib/nativeShare.ts";
import { downloadTrustedFile } from "../lib/trustedFileBlob.ts";
import { publicFileUrl, trustedFileFetch } from "../lib/trustedFileUrl.ts";
import {
  appendWindowPage,
  decodeAlignedPage,
  prependWindowPage,
  windowEnd,
  windowStart,
  windowText,
  type TextPage,
  type TextWindow,
} from "../lib/textWindow.ts";
import { copyMobileFilesToClipboard } from "../lib/mobileClipboard.ts";
import { CSV_SCAN_START, scanCsvPage, type CsvScanState } from "../lib/csvRecordScan.ts";
import { classifyUnifiedPreviewKind } from "../lib/nativeQuickLook.ts";
import { MobileRichFileBody } from "./MobileRichFileBody.tsx";

export interface MobileFilePreviewTarget {
  attachment?: ChatAttachment;
  artifact?: ArtifactItem;
  resolvedUrl?: string;
  localFilePath?: string;
  title?: string;
  /** Optional unified diff text to render in Diff view. */
  diffText?: string;
  /** Optional proxied localhost preview URL (/api/mobile/localhost-preview/:port/...). */
  webPreviewUrl?: string;
}

const LOCALHOST_PREVIEW_PATH_RE = /\/api\/mobile\/localhost-preview\/(\d+)(\/[^?#]*)?/;

function buildPreviewUrlWithTicket(rawUrl: string, ticket: string): string {
  try {
    const base = typeof window !== "undefined" ? window.location.href : "http://127.0.0.1";
    const parsed = new URL(rawUrl, base);
    parsed.searchParams.delete("token");
    parsed.searchParams.set("pt", ticket);
    if (/^https?:\/\//i.test(rawUrl)) {
      return parsed.toString();
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    const hashIdx = rawUrl.indexOf("#");
    const base = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
    const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
    const sep = base.includes("?") ? "&" : "?";
    return `${base}${sep}pt=${encodeURIComponent(ticket)}${hash}`;
  }
}

function looksLikeUnifiedDiff(text: string): boolean {
  if (!text) return false;
  const sample = text.slice(0, 4096);
  if (/^diff --git /m.test(sample)) return true;
  if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(sample)) return true;
  if (/^--- .+\n\+\+\+ /m.test(sample)) return true;
  return false;
}

function MobileUnifiedDiffView({ diffText }: { diffText: string }) {
  const { lines, additions, deletions } = useMemo(() => {
    const rawLines = diffText.replace(/\r\n/g, "\n").split("\n");
    let add = 0;
    let del = 0;
    const parsed = rawLines.map((line, idx) => {
      if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("diff --git ") || line.startsWith("index ")) {
        return { idx, kind: "meta" as const, text: line };
      }
      if (line.startsWith("@@")) {
        return { idx, kind: "hunk" as const, text: line };
      }
      if (line.startsWith("+")) {
        add += 1;
        return { idx, kind: "add" as const, text: line };
      }
      if (line.startsWith("-")) {
        del += 1;
        return { idx, kind: "del" as const, text: line };
      }
      return { idx, kind: "ctx" as const, text: line };
    });
    return { lines: parsed, additions: add, deletions: del };
  }, [diffText]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {(additions > 0 || deletions > 0) && (
        <div
          className="tp-tabular"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            fontSize: 11.5,
            fontWeight: 550,
            color: "var(--m-ink-3)",
          }}
        >
          <span>代码变更</span>
          {additions > 0 && (
            <span style={{ color: "var(--status-online, #1f9d55)" }}>+{additions}</span>
          )}
          {deletions > 0 && (
            <span style={{ color: "var(--status-danger, #d93a3a)" }}>-{deletions}</span>
          )}
        </div>
      )}
      <div
        data-mobile-diff-view
        style={{
          overflowX: "auto",
          WebkitOverflowScrolling: "touch",
          borderRadius: 12,
          border: "0.5px solid var(--m-border)",
          background: "var(--m-card-soft)",
          fontFamily: "var(--font-mono)",
          fontSize: 12,
          lineHeight: 1.55,
          userSelect: "text",
        }}
      >
        <div style={{ minWidth: "max-content", padding: "8px 0" }}>
          {lines.map((line) => {
            const bg =
              line.kind === "add"
                ? "rgba(31, 157, 85, 0.12)"
                : line.kind === "del"
                  ? "rgba(217, 58, 58, 0.11)"
                  : line.kind === "hunk"
                    ? "rgba(37, 99, 235, 0.08)"
                    : line.kind === "meta"
                      ? "var(--m-subtle)"
                      : "transparent";
            const color =
              line.kind === "add"
                ? "var(--status-online, #1f9d55)"
                : line.kind === "del"
                  ? "var(--status-danger, #d93a3a)"
                  : line.kind === "hunk"
                    ? "#2563EB"
                    : line.kind === "meta"
                      ? "var(--m-ink-3)"
                      : "var(--m-ink)";
            return (
              <div
                key={line.idx}
                data-diff-line={line.kind}
                style={{
                  padding: "0 12px",
                  background: bg,
                  color,
                  whiteSpace: "pre",
                  fontWeight: line.kind === "hunk" ? 600 : 400,
                }}
              >
                {line.text || " "}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export interface MobileFilePreviewSheetProps {
  target: MobileFilePreviewTarget | null;
  api: MobileApiClient;
  onForward: (target: MobileFilePreviewTarget) => void;
  onClose: () => void;
}

/**
 * Track 9 archive preview: lists ZIP (central directory) and TAR / TAR.GZ entries in-app from the raw file.
 * Replaces the old `/api/archives/list` call — that route never existed on the server.
 * Unsafe entry paths (absolute, `..`, NUL) are dropped and counted; entry count and download size are capped.
 * Kept inside this file because mobile cannot depend on desktop modules (Track 9 file boundary).
 */
export const MOBILE_ARCHIVE_MAX_BYTES = 64 * 1024 * 1024;
const MOBILE_ARCHIVE_MAX_ENTRIES = 10_000;

export interface MobileArchiveEntry {
  path: string;
  size: number;
  type: "file" | "dir";
}

function safeEntryPath(raw: string): string | null {
  if (!raw || raw.includes("\0")) return null;
  const p = raw.replace(/\\/g, "/");
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return null;
  const segs = p.split("/").filter((x) => x && x !== ".");
  if (segs.length === 0 || segs.includes("..")) return null;
  return segs.join("/");
}

function listZip(b: Uint8Array): { entries: MobileArchiveEntry[]; rejected: number } {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i -= 1) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 ZIP 文件");
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || off === 0xffffffff) throw new Error("ZIP64 压缩包暂不支持在线预览，请下载查看");
  if (count > MOBILE_ARCHIVE_MAX_ENTRIES) throw new Error(`条目超过 ${MOBILE_ARCHIVE_MAX_ENTRIES} 个，请下载查看`);
  const dec = new TextDecoder();
  const entries: MobileArchiveEntry[] = [];
  let rejected = 0;
  for (let i = 0; i < count; i += 1) {
    if (off + 46 > b.length || dv.getUint32(off, true) !== 0x02014b50) throw new Error("ZIP 目录已损坏");
    const size = dv.getUint32(off + 24, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const name = dec.decode(b.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
    if (name.startsWith("__MACOSX/") || name.endsWith(".DS_Store")) continue;
    const safe = safeEntryPath(name);
    if (!safe) {
      rejected += 1;
      continue;
    }
    entries.push({ path: safe, size, type: name.endsWith("/") ? "dir" : "file" });
  }
  return { entries, rejected };
}

function listTar(b: Uint8Array): { entries: MobileArchiveEntry[]; rejected: number } {
  const dec = new TextDecoder();
  const str = (o: number, n: number) => {
    let e = o;
    while (e < o + n && b[e] !== 0) e += 1;
    return dec.decode(b.subarray(o, e));
  };
  const entries: MobileArchiveEntry[] = [];
  let rejected = 0;
  let off = 0;
  let longName: string | null = null;
  while (off + 512 <= b.length) {
    let zero = true;
    for (let i = off; i < off + 512; i += 1) if (b[i] !== 0) { zero = false; break; }
    if (zero) break;
    const size = parseInt(str(off + 124, 12).trim() || "0", 8) || 0;
    const type = String.fromCharCode(b[off + 156] || 48);
    const next = off + 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = str(off + 512, size);
      off = next;
      continue;
    }
    if (type === "0" || type === "5" || type === "7") {
      if (entries.length + rejected >= MOBILE_ARCHIVE_MAX_ENTRIES) throw new Error(`条目超过 ${MOBILE_ARCHIVE_MAX_ENTRIES} 个，请下载查看`);
      let name = str(off, 100);
      const prefix = str(off + 257, 6).startsWith("ustar") ? str(off + 345, 155) : "";
      if (prefix) name = `${prefix}/${name}`;
      if (longName) name = longName;
      const safe = safeEntryPath(name);
      if (!safe) rejected += 1;
      else entries.push({ path: safe, size: type === "5" ? 0 : size, type: type === "5" ? "dir" : "file" });
    }
    longName = null;
    off = next;
  }
  return { entries, rejected };
}

async function gunzipCapped(b: Uint8Array): Promise<Uint8Array> {
  const reader = new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MOBILE_ARCHIVE_MAX_BYTES * 4) {
      await reader.cancel().catch(() => {});
      throw new Error("解压后体积过大，请下载查看");
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export async function listMobileArchive(bytes: Uint8Array, fileName: string): Promise<{ entries: MobileArchiveEntry[]; rejected: number }> {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) return listZip(bytes);
  const isGz = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGz) return listTar(await gunzipCapped(bytes));
  if (/\.tar$/i.test(fileName) || (bytes.length > 262 && new TextDecoder().decode(bytes.subarray(257, 262)) === "ustar")) return listTar(bytes);
  throw new Error("暂不支持该压缩格式，请下载查看");
}

export function MobileArchivePreview({ url, apiBase, fileName, sizeBytes }: { url: string; apiBase: string; fileName: string; sizeBytes?: number }) {
  const [state, setState] = useState<{ entries: MobileArchiveEntry[]; rejected: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    setState(null);
    setError(null);
    if (sizeBytes && sizeBytes > MOBILE_ARCHIVE_MAX_BYTES) {
      setError("压缩包较大，请下载后查看");
      return;
    }
    void (async () => {
      try {
        const res = await trustedFileFetch(url, { apiBase, signal: ctrl.signal });
        if (!res.ok) throw new Error(`读取失败 (${res.status})`);
        const { bytes, ended } = await readBodyWindow(res, 0, MOBILE_ARCHIVE_MAX_BYTES + 1);
        if (!ended || bytes.length > MOBILE_ARCHIVE_MAX_BYTES) throw new Error("压缩包较大，请下载后查看");
        const listing = await listMobileArchive(bytes, fileName);
        if (!ctrl.signal.aborted) setState(listing);
      } catch (err) {
        if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : "解析失败");
      }
    })();
    return () => ctrl.abort();
  }, [url, apiBase, fileName, sizeBytes]);

  if (error) {
    return <div style={{ padding: 24, textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>{error}</div>;
  }
  if (!state) {
    return (
      <div style={{ padding: 24, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, fontSize: 13, color: "var(--m-ink-3)" }}>
        <Loader2 size={16} className="animate-spin" /> 正在读取压缩包目录…
      </div>
    );
  }
  return (
    <div style={{ padding: "8px 0 24px" }}>
      <div className="tp-tabular" style={{ padding: "4px 16px 8px", fontSize: 12, color: "var(--m-ink-3)" }}>
        {state.entries.length} 项{state.rejected > 0 ? ` · 已拦截 ${state.rejected} 个不安全路径` : ""}
      </div>
      {state.entries.slice(0, 2000).map((e) => (
        <div
          key={e.path}
          data-archive-entry={e.path}
          style={{
            minHeight: 44,
            padding: "0 16px",
            paddingLeft: 16 + Math.min(6, e.path.split("/").length - 1) * 12,
            display: "flex",
            alignItems: "center",
            gap: 10,
            borderBottom: "0.5px solid var(--m-hairline)",
            fontSize: 13.5,
            color: "var(--m-ink)",
          }}
        >
          {e.type === "dir" ? <Folder size={15} style={{ color: "#D97706", flexShrink: 0 }} /> : <FileText size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />}
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.path.split("/").pop()}</span>
          {e.type === "file" ? <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>{formatBytes(e.size)}</span> : null}
        </div>
      ))}
    </div>
  );
}

/**
 * Track 9 bounded text reading: text / log / JSON previews are fetched page by page with HTTP Range and kept under
 * a fixed in-memory cap; a server that ignores Range is read only up to the page and then cancelled.
 */
export const MOBILE_TEXT_PAGE_BYTES = 256 * 1024;
/** Sliding-window cap: at most this many decoded bytes are held / rendered, at any offset of the file. */
export const MOBILE_TEXT_MAX_BYTES = 2 * 1024 * 1024;

/** Reads at most `skip + take` bytes of a body, returns the `take` part and cancels the rest of the download. */
async function readBodyWindow(res: Response, skip: number, take: number): Promise<{ bytes: Uint8Array; ended: boolean }> {
  const parts: Uint8Array[] = [];
  let fill = 0;
  let seen = 0;
  let ended = true;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      if (fill >= take) {
        ended = false;
        await reader.cancel().catch(() => {});
        break;
      }
      const { done, value } = await reader.read();
      if (done) break;
      const from = Math.max(0, skip - seen);
      seen += value.length;
      if (from >= value.length) continue;
      const part = value.subarray(from, from + (take - fill));
      parts.push(part);
      fill += part.length;
    }
  }
  const bytes = new Uint8Array(fill);
  let o = 0;
  for (const p of parts) {
    bytes.set(p, o);
    o += p.length;
  }
  return { bytes, ended };
}

export async function fetchTextPage(
  url: string,
  start: number,
  pageBytes: number,
  signal?: AbortSignal,
  apiBase = "",
): Promise<{ bytes: Uint8Array; totalBytes: number | null; eof: boolean }> {
  // same credential gate as preview / download: Bearer only for the paired server's file routes, no redirects
  const res = await trustedFileFetch(url, {
    apiBase,
    headers: { Range: `bytes=${start}-${start + pageBytes - 1}` },
    ...(signal ? { signal } : {}),
  });
  if (res.status === 416) return { bytes: new Uint8Array(), totalBytes: start, eof: true };
  if (!res.ok) throw new Error(`读取失败 (${res.status})`);
  if (res.status === 206) {
    const m = /\/(\d+)\s*$/.exec(res.headers.get("content-range") ?? "");
    const total = m ? Number(m[1]) : null;
    const { bytes, ended } = await readBodyWindow(res, 0, pageBytes);
    const eof = total !== null ? start + bytes.length >= total : ended && bytes.length < pageBytes;
    return { bytes, totalBytes: total, eof };
  }
  const len = Number(res.headers.get("content-length") ?? "");
  const total = Number.isFinite(len) && len > 0 ? len : null;
  const { bytes, ended } = await readBodyWindow(res, start, pageBytes);
  return { bytes, totalBytes: total, eof: total !== null ? start + bytes.length >= total : ended };
}

/** CSV rows rendered at once (DOM bound); more are revealed on demand. */
export const MOBILE_CSV_RENDER_ROWS = 500;

function detectCsvDelimiter(sample: string): string {
  const first = sample.split(/\r?\n/, 1)[0] ?? "";
  let best = ",";
  let bestCount = 0;
  for (const d of ["\t", ";", ","]) {
    const c = first.split(d).length - 1;
    if (c > bestCount) {
      best = d;
      bestCount = c;
    }
  }
  return best;
}

/**
 * RFC 4180 CSV / TSV for the paged preview: complete rows only; the trailing incomplete row is held back until
 * `eof` (the next page completes it).
 */
export function parseCsvPreview(text: string, eof: boolean): { delimiter: string; header: string[]; rows: string[][] } {
  const d = detectCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") inQuotes = true;
    else if (ch === d) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (eof && (field !== "" || row.length > 0)) {
    row.push(field);
    rows.push(row);
  }
  const [header = [], ...body] = rows;
  return { delimiter: d, header, rows: body };
}

function MobileCsvTable({ text, eof }: { text: string; eof: boolean }) {
  const parsed = useMemo(() => parseCsvPreview(text, eof), [text, eof]);
  const [limit, setLimit] = useState(MOBILE_CSV_RENDER_ROWS);
  const shown = parsed.rows.slice(0, limit);
  const cell = { padding: "7px 10px", fontSize: 12.5, whiteSpace: "nowrap" as const, borderBottom: "0.5px solid var(--m-border)", textAlign: "left" as const };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ overflow: "auto", maxHeight: "62vh", borderRadius: 12, border: "0.5px solid var(--m-border)", WebkitOverflowScrolling: "touch" }}>
        <table data-mobile-csv-table style={{ borderCollapse: "separate", borderSpacing: 0, minWidth: "100%", fontVariantNumeric: "tabular-nums" }}>
          <thead>
            <tr>
              {parsed.header.map((h, i) => (
                <th key={i} style={{ ...cell, position: "sticky", top: 0, background: "var(--m-subtle)", color: "var(--m-ink)", fontWeight: 600 }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => (
                  <td key={ci} style={{ ...cell, color: "var(--m-ink)", background: "var(--m-card-soft)" }}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
        {parsed.rows.length} 行{eof ? "" : "（已读取部分）"} · {parsed.header.length} 列
      </div>
      {parsed.rows.length > limit ? (
        <button
          type="button"
          data-mobile-csv-more
          onClick={() => setLimit((n) => n + MOBILE_CSV_RENDER_ROWS)}
          style={{ minHeight: 44, borderRadius: 999, border: "0.5px solid var(--m-border)", background: "var(--m-card-soft)", color: "var(--m-ink-2)", fontSize: 13 }}
        >
          再显示 {Math.min(MOBILE_CSV_RENDER_ROWS, parsed.rows.length - limit)} 行
        </button>
      ) : null}
    </div>
  );
}

/**
 * CSV logical-record index of the pages read so far (forward, in file order): for each page (keyed by its start
 * byte) the char index of the first record that starts in it. The sliding window is only ever cut there, so a
 * quoted field with embedded newlines that straddles an eviction boundary is never split into half-records.
 * O(pages) memory, independent of the row count.
 */
interface CsvPaging {
  delimiter: string;
  pages: ReadonlyMap<number, { end: number; recStart: number }>;
  /** scanner state at the end of the furthest page scanned */
  tail: { end: number; state: CsvScanState };
}

interface TextPaging {
  url: string;
  total: number | null;
  loading: boolean;
  win: TextWindow;
  /** first logical record of the file (CSV header, may span lines), kept while the window slides */
  headerLine: string | null;
  csv: CsvPaging | null;
}

/** Records a forward page in the CSV index (only the page right after the furthest scanned one can be scanned). */
/**
 * Fixed memory cap of the CSV record-start index (one entry per forward page). The oldest entries — farthest
 * behind the reader — are dropped; paging back past them falls back to the byte-window cut.
 */
export const MOBILE_CSV_PAGE_INDEX_MAX = 64;

function withCsvPage(csv: CsvPaging | null, page: TextPage): CsvPaging | null {
  if (!csv || csv.pages.has(page.start) || page.start !== csv.tail.end) return csv;
  const scan = scanCsvPage(page.text, csv.delimiter, csv.tail.state);
  const pages = new Map(csv.pages);
  pages.set(page.start, { end: page.end, recStart: scan.firstRecordStart });
  // Map keeps insertion order = forward reading order: evict from the front
  while (pages.size > MOBILE_CSV_PAGE_INDEX_MAX) pages.delete(pages.keys().next().value as number);
  return { ...csv, pages, tail: { end: page.end, state: scan.state } };
}

function firstPaging(url: string, page: { bytes: Uint8Array; totalBytes: number | null; eof: boolean }): TextPaging {
  const aligned = decodeAlignedPage(page.bytes, 0, page.eof);
  const delimiter = detectCsvDelimiter(aligned.text);
  const scan = scanCsvPage(aligned.text, delimiter, CSV_SCAN_START);
  return {
    url,
    total: page.totalBytes,
    loading: false,
    win: { pages: [aligned], eof: page.eof },
    headerLine: scan.firstRecordAfterBreak >= 0 ? aligned.text.slice(0, scan.firstRecordAfterBreak) : null,
    csv: {
      delimiter,
      pages: new Map([[aligned.start, { end: aligned.end, recStart: 0 }]]),
      tail: { end: aligned.end, state: scan.state },
    },
  };
}

/** Test-only access to the pure CSV paging helpers (index growth / cap). */
export const csvPagingForTests = {
  first: firstPaging,
  /** Appends the next contiguous forward page (starting at the index tail). */
  add(paging: TextPaging, text: string, start: number): TextPaging {
    const page = decodeAlignedPage(new TextEncoder().encode(text), paging.csv?.tail.end ?? start, false);
    return { ...paging, csv: withCsvPage(paging.csv, page) };
  },
};

/** CSV window text: header + the window cut at its first logical record start (null when the index can't tell). */
function csvWindowText(paging: TextPaging): string | null {
  const { csv, win } = paging;
  if (!csv) return null;
  for (let k = 0; k < win.pages.length; k += 1) {
    const page = win.pages[k]!;
    const meta = csv.pages.get(page.start);
    if (!meta || meta.end !== page.end) return null;
    if (meta.recStart >= 0) {
      return `${paging.headerLine ?? ""}${page.text.slice(meta.recStart)}${win.pages
        .slice(k + 1)
        .map((p) => p.text)
        .join("")}`;
    }
  }
  // the whole window lies inside one record (a giant quoted field): no complete row to show here
  return paging.headerLine ?? "";
}

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function MobileFilePreviewSheet({
  target,
  api,
  onForward,
  onClose,
}: MobileFilePreviewSheetProps) {
  const [meta, setMeta] = useState<ArtifactPreviewMeta | null>(null);
  const [textBody, setTextBody] = useState<string | null>(null);
  /** Paged text source (null when the text came from a preview API instead of the raw file). */
  const [textPaging, setTextPaging] = useState<TextPaging | null>(null);
  const textAbortRef = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [shareToast, setShareToast] = useState<string | null>(null);
  const [webFrameKey, setWebFrameKey] = useState(0);
  const [webPreviewTicket, setWebPreviewTicket] = useState<string | null>(null);
  const [webPreviewTicketLoading, setWebPreviewTicketLoading] = useState(false);
  const [webPreviewTicketError, setWebPreviewTicketError] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showShareToast = (msg: string) => {
    setShareToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setShareToast(null), 2200);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const fileName =
    target?.attachment?.name ||
    target?.artifact?.title ||
    target?.title ||
    (target?.localFilePath ? target.localFilePath.split("/").pop() || "本地文件" : "文件预览");
  const initialMime = target?.attachment?.mimeType || "";
  const lookupId = target?.artifact?.id || target?.attachment?.id || "";

  const webPreviewCandidate = useMemo(() => {
    if (target?.webPreviewUrl) return target.webPreviewUrl;
    if (initialMime === "text/x-3pace-web-preview") {
      return target?.resolvedUrl || target?.attachment?.url || "";
    }
    const candidate = target?.resolvedUrl || target?.attachment?.url || "";
    if (LOCALHOST_PREVIEW_PATH_RE.test(candidate)) return candidate;
    return "";
  }, [target?.webPreviewUrl, target?.resolvedUrl, target?.attachment?.url, initialMime]);

  const isLocalWebPreview = Boolean(webPreviewCandidate);
  const webPreviewPort = useMemo(() => {
    if (!webPreviewCandidate) return null;
    const m = webPreviewCandidate.match(LOCALHOST_PREVIEW_PATH_RE);
    if (!m) return null;
    const parsed = Number(m[1]);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, [webPreviewCandidate]);

  useEffect(() => {
    if (!target || !isLocalWebPreview) {
      setWebPreviewTicket(null);
      setWebPreviewTicketLoading(false);
      setWebPreviewTicketError(null);
      return;
    }
    if (webPreviewPort === null) {
      setWebPreviewTicket(null);
      setWebPreviewTicketLoading(false);
      setWebPreviewTicketError("无效的本地预览端口");
      return;
    }

    const ctrl = new AbortController();
    setWebPreviewTicket(null);
    setWebPreviewTicketLoading(true);
    setWebPreviewTicketError(null);

    void (async () => {
      try {
        const ticketUrl = resolveAbsoluteFileUrl("/api/mobile/localhost-preview/ticket", api.baseUrl);
        const res = await fetch(ticketUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify({ port: webPreviewPort }),
          signal: ctrl.signal,
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          ticket?: string;
          error?: string;
        } | null;
        if (ctrl.signal.aborted) return;
        if (!res.ok || !json?.ok || typeof json.ticket !== "string" || !json.ticket.trim()) {
          setWebPreviewTicketError(json?.error || `获取预览票据失败 (${res.status})`);
          return;
        }
        setWebPreviewTicket(json.ticket.trim());
      } catch {
        if (!ctrl.signal.aborted) {
          setWebPreviewTicketError("获取本地预览票据失败，请重试");
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setWebPreviewTicketLoading(false);
        }
      }
    })();

    return () => ctrl.abort();
  }, [target, isLocalWebPreview, webPreviewPort, api.baseUrl, webFrameKey]);

  const webPreviewSrc = useMemo(() => {
    if (!webPreviewCandidate || !webPreviewTicket) return "";
    const resolved = resolveAbsoluteFileUrl(webPreviewCandidate, api.baseUrl);
    return buildPreviewUrlWithTicket(resolved, webPreviewTicket);
  }, [webPreviewCandidate, webPreviewTicket, api.baseUrl]);

  const webPreviewDisplayLabel = useMemo(() => {
    const m = webPreviewCandidate.match(LOCALHOST_PREVIEW_PATH_RE);
    if (!m) return fileName;
    const port = m[1];
    const sub = m[2] && m[2] !== "/" ? m[2] : "";
    return `localhost:${port}${sub}`;
  }, [webPreviewCandidate, fileName]);

  const isExplicitDiff =
    Boolean(target?.diffText) ||
    initialMime === "text/x-diff" ||
    initialMime === "text/x-patch" ||
    /\.(diff|patch)$/i.test(fileName);

  const effectiveMime = meta?.mimeType || initialMime;
  const effectiveSize = meta?.sizeBytes ?? target?.attachment?.sizeBytes;
  const rawCandidate = useMemo(() => {
    if (meta?.rawUrl) return meta.rawUrl;
    if (target?.resolvedUrl) return target.resolvedUrl;
    if (target?.attachment?.url) return target.attachment.url;
    if (target?.localFilePath) return `/api/files/raw?path=${encodeURIComponent(target.localFilePath)}`;
    if (target?.attachment?.id) return `/api/files/raw?attachmentId=${encodeURIComponent(target.attachment.id)}`;
    return "";
  }, [meta?.rawUrl, target?.resolvedUrl, target?.attachment?.url, target?.attachment?.id, target?.localFilePath]);
  // Token-free: file bytes are fetched through the credential gate (Bearer, no redirects), never via a token URL.
  const rawUrl = useMemo(() => publicFileUrl(resolveMobileFileUrl(rawCandidate, api.baseUrl), api.baseUrl), [rawCandidate, api.baseUrl]);
  const downloadUrl = useMemo(() => publicFileUrl(buildMobileDownloadUrl(rawCandidate, api.baseUrl), api.baseUrl), [rawCandidate, api.baseUrl]);

  const previewKind = useMemo(() => {
    if (target?.localFilePath && !target.attachment && !target.artifact) {
      const classified = classifyUnifiedPreviewKind(fileName, effectiveMime);
      return classified === "binary" ? "text" : classified;
    }
    return classifyUnifiedPreviewKind(fileName, effectiveMime, target?.attachment?.kind);
  }, [fileName, effectiveMime, target?.attachment?.kind, target?.localFilePath, target?.attachment, target?.artifact]);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setMeta(null);
    setTextBody(null);
    setTextPaging(null);
    setError(null);
    textAbortRef.current?.abort();
    const textAbort = new AbortController();
    textAbortRef.current = textAbort;

    const run = async () => {
      // -2. Sandboxed localhost web preview iframe: no file fetch needed
      if (isLocalWebPreview) {
        setLoading(false);
        return;
      }

      // -1. Inline unified diff text (from target.diffText or synthetic diff attachment)
      if (typeof target.diffText === "string") {
        setTextBody(target.diffText);
        setLoading(false);
        return;
      }
      if (
        (initialMime === "text/x-diff" || initialMime === "text/x-patch") &&
        typeof target.attachment?.textPreview === "string" &&
        target.attachment.textPreview.length > 0
      ) {
        setTextBody(target.attachment.textPreview);
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        // 0. Local file path (from intercepted Markdown links)
        if (target.localFilePath && !lookupId) {
          const localKind = classifyUnifiedPreviewKind(fileName, initialMime, target.attachment?.kind);
          if (
            localKind === "image" ||
            localKind === "video" ||
            localKind === "audio" ||
            localKind === "pdf" ||
            localKind === "office" ||
            localKind === "archive"
          ) {
            setMeta({
              ok: true,
              title: fileName,
              filePath: target.localFilePath,
              rawUrl: `/api/files/raw?path=${encodeURIComponent(target.localFilePath)}`,
            });
            setLoading(false);
            return;
          }
          // On-demand: first page via HTTP Range on the raw route (same paging as attachments), never the whole file.
          const localUrl = `${api.baseUrl}/api/files/raw?path=${encodeURIComponent(target.localFilePath)}`;
          try {
            const page = await fetchTextPage(localUrl, 0, MOBILE_TEXT_PAGE_BYTES, textAbort.signal, api.baseUrl);
            if (cancelled) return;
            setMeta({ ok: true, title: fileName, filePath: target.localFilePath });
            setTextPaging(firstPaging(localUrl, page));
            setTextBody("");
          } catch {
            if (!cancelled) setError("无法读取该本地文件（可能不在已挂载工作区目录中）");
          }
          setLoading(false);
          return;
        }

        // 1. Try /api/artifacts/:id/content for artifacts and attachments (server resolves both)
        if (lookupId) {
          const fetched = await api.fetchArtifactContent(lookupId);
          if (cancelled) return;
          if (fetched && fetched.ok) {
            setMeta(fetched);
            // the server's text is a 512 KiB SUMMARY (`truncated: true`): with a usable raw URL continue into Range
            // paging from byte 0 (bounded window) instead of stopping at the summary
            const pagedUrl = fetched.truncated
              ? resolveMobileFileUrl(fetched.rawUrl || target.resolvedUrl || target.attachment?.url, api.baseUrl)
              : "";
            if (pagedUrl) {
              const page = await fetchTextPage(pagedUrl, 0, MOBILE_TEXT_PAGE_BYTES, textAbort.signal, api.baseUrl);
              if (!cancelled) {
                setTextPaging(firstPaging(pagedUrl, page));
                setTextBody("");
                setLoading(false);
              }
              return;
            }
            if (typeof fetched.textContent === "string") {
              setTextBody(fetched.textContent);
              setLoading(false);
              return;
            }
          }
        }

        // 2. If text-like and not loaded yet, fetch directly from attachment raw URL
        const kind = classifyUnifiedPreviewKind(fileName, initialMime, target.attachment?.kind);
        if (kind === "text") {
          if (target.attachment?.textPreview && !rawUrl) {
            setTextBody(target.attachment.textPreview);
          } else {
            const directUrl = resolveMobileFileUrl(target.resolvedUrl || target.attachment?.url, api.baseUrl);
            if (directUrl) {
              const page = await fetchTextPage(directUrl, 0, MOBILE_TEXT_PAGE_BYTES, textAbort.signal, api.baseUrl);
              if (!cancelled) {
                setTextPaging(firstPaging(directUrl, page));
                setTextBody("");
              }
            }
          }
        }
      } catch {
        if (!cancelled) {
          setError("文件预览加载失败");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
      textAbort.abort();
    };
  }, [target, lookupId, api, fileName, initialMime, rawUrl, isLocalWebPreview]);

  // Forward: next aligned page, oldest pages dropped beyond the window cap.
  const loadMoreText = async () => {
    const paging = textPaging;
    const ctrl = textAbortRef.current;
    if (!paging || paging.win.eof || paging.loading || !ctrl) return;
    setTextPaging({ ...paging, loading: true });
    try {
      const from = windowEnd(paging.win);
      const page = await fetchTextPage(paging.url, from, MOBILE_TEXT_PAGE_BYTES, ctrl.signal, api.baseUrl);
      if (ctrl.signal.aborted) return;
      const eof = page.eof || page.bytes.length === 0;
      const aligned = decodeAlignedPage(page.bytes, from, eof);
      setTextPaging({
        ...paging,
        total: page.totalBytes ?? paging.total,
        win: appendWindowPage(paging.win, aligned, eof, MOBILE_TEXT_MAX_BYTES),
        csv: withCsvPage(paging.csv, aligned),
        loading: false,
      });
    } catch {
      if (!ctrl.signal.aborted) setTextPaging({ ...paging, loading: false });
    }
  };
  // Backward: the page before the window (ends on the window's character boundary), newest pages dropped.
  const loadPrevText = async () => {
    const paging = textPaging;
    const ctrl = textAbortRef.current;
    const start = paging ? windowStart(paging.win) : 0;
    if (!paging || start <= 0 || paging.loading || !ctrl) return;
    setTextPaging({ ...paging, loading: true });
    try {
      // CSV: re-read exactly the indexed forward page that ends here, so its record-start index applies verbatim
      let from = Math.max(0, start - MOBILE_TEXT_PAGE_BYTES);
      if (paging.csv) {
        for (const [pageStart, meta] of paging.csv.pages) {
          if (meta.end === start) {
            from = pageStart;
            break;
          }
        }
      }
      const page = await fetchTextPage(paging.url, from, start - from, ctrl.signal, api.baseUrl);
      if (ctrl.signal.aborted) return;
      const aligned = decodeAlignedPage(page.bytes.subarray(0, start - from), from, true);
      setTextPaging({ ...paging, win: prependWindowPage(paging.win, aligned, MOBILE_TEXT_MAX_BYTES), loading: false });
    } catch {
      if (!ctrl.signal.aborted) setTextPaging({ ...paging, loading: false });
    }
  };

  const isJson = /\.json$/i.test(fileName) || effectiveMime.toLowerCase().includes("json");
  const isCsv = /\.(csv|tsv)$/i.test(fileName) || /text\/(csv|tab-separated-values)/i.test(effectiveMime);
  // Paged text = the current window; a CSV window past the start begins at a whole LOGICAL record (quoted fields
  // may contain newlines) and keeps the header.
  const pagedText = useMemo(() => {
    if (!textPaging) return null;
    const raw = windowText(textPaging.win);
    if (!isCsv || windowStart(textPaging.win) === 0) return raw;
    const cut = csvWindowText(textPaging);
    if (cut !== null) return cut;
    const nl = raw.indexOf("\n");
    return `${textPaging.headerLine ?? ""}${nl >= 0 ? raw.slice(nl + 1) : ""}`;
  }, [textPaging, isCsv]);
  const shownText = pagedText ?? textBody;
  const formattedText = useMemo(() => {
    const textBody = shownText;
    if (textBody === null) return null;
    if (isJson) {
      try {
        return JSON.stringify(JSON.parse(textBody), null, 2);
      } catch {
        return textBody;
      }
    }
    return textBody;
  }, [shownText, isJson]);

  const isDiffView = isExplicitDiff || (formattedText !== null && looksLikeUnifiedDiff(formattedText));

  if (!target) return null;

  const handleCopyFile = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const res = await copyMobileFilesToClipboard(
        [
          {
            url: rawCandidate || "",
            mimeType: effectiveMime || undefined,
            fileName,
            fallbackText: formattedText ?? (rawUrl ? publicFileUrl(rawUrl, api.baseUrl) : fileName),
          },
        ],
        { apiBase: api.baseUrl },
      );
      if (res.ok) {
        setCopied(true);
        showShareToast("已复制");
        window.setTimeout(() => setCopied(false), 2000);
      } else if (res.error) {
        showShareToast(res.error);
      }
    } finally {
      setCopying(false);
    }
  };

  const handleExternalShare = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const res = await shareExternally({
        title: fileName,
        fileName,
        mimeType: effectiveMime || undefined,
        fileUrl: rawCandidate || undefined,
        text: !rawCandidate && formattedText ? formattedText : undefined,
        apiBase: api.baseUrl,
      });
      if (!res.cancelled && res.message) {
        showShareToast(res.message);
      }
    } finally {
      setSharing(false);
    }
  };

  const handleDownload = async () => {
    const url = downloadUrl || rawUrl;
    if (downloading || !url) return;
    setDownloading(true);
    try {
      await downloadTrustedFile(url, { apiBase: api.baseUrl, fileName });
    } catch {
      showShareToast("下载失败");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <SwipeBackScreen onBack={onClose}>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          background: "var(--m-canvas)",
          color: "var(--m-ink)",
        }}
      >
        {/* Top Bar */}
        <header
          className="tp-safe-top tp-hairline-b"
          style={{ background: "var(--m-surface)", flexShrink: 0 }}
        >
          <div
            style={{
              height: 50,
              padding: "0 10px 0 8px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭预览"
                className="tp-tap"
                style={{
                  width: 34,
                  minWidth: 34,
                  height: 34,
                  minHeight: 34,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                  flexShrink: 0,
                }}
              >
                <ArrowLeft size={19} strokeWidth={2} />
              </button>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    fontSize: 14.5,
                    fontWeight: 500,
                    color: "var(--m-ink)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {fileName}
                </div>
                <div
                  className="tp-tabular"
                  style={{
                    fontSize: 11,
                    color: "var(--m-ink-3)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {isLocalWebPreview
                    ? `本地隧道预览 · ${webPreviewDisplayLabel}`
                    : isDiffView
                      ? "代码变更 Diff"
                      : [effectiveMime.split(";")[0], formatBytes(effectiveSize)].filter(Boolean).join(" · ") || "文件"}
                </div>
              </div>
            </div>

            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                disabled={copying}
                onClick={() => void handleCopyFile()}
                aria-label="复制文件"
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 12px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: copied ? "var(--status-online)" : "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 550,
                  gap: 4,
                  opacity: copying ? 0.65 : 1,
                }}
              >
                {copying ? (
                  <Loader2 size={12.5} className="animate-spin" />
                ) : copied ? (
                  <Check size={12.5} strokeWidth={2.3} />
                ) : (
                  <Copy size={12.5} />
                )}
                <span>{copied ? "已复制" : "复制"}</span>
              </button>

              <button
                type="button"
                onClick={() => onForward(target)}
                aria-label="转发"
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 12,
                  fontWeight: 500,
                  gap: 4,
                }}
              >
                <Forward size={12.5} />
                <span>转发</span>
              </button>
            </div>
          </div>
        </header>

        {/* Body */}
        <div
          className="tp-scroll-y"
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            background:
              previewKind === "video"
                ? "#0B0C0E"
                : previewKind === "image"
                  ? "var(--m-card-soft)"
                  : "var(--m-canvas)",
          }}
        >
          {isLocalWebPreview ? (
            <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
              <div
                className="tp-hairline-b"
                style={{
                  padding: "7px 12px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  background: "var(--m-panel, var(--m-subtle))",
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "4px 9px",
                    borderRadius: 8,
                    background: "var(--m-surface)",
                    border: "0.5px solid var(--m-border)",
                    fontSize: 12,
                    fontFamily: "var(--font-mono)",
                    color: "var(--m-ink-2)",
                  }}
                >
                  <Globe size={12.5} style={{ color: "#2563EB", flexShrink: 0 }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {webPreviewDisplayLabel}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setWebFrameKey((k) => k + 1)}
                  aria-label="刷新预览"
                  className="tp-tap"
                  style={{
                    height: 30,
                    minHeight: 30,
                    padding: "0 10px",
                    borderRadius: 8,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    fontSize: 12,
                    fontWeight: 500,
                    gap: 4,
                    flexShrink: 0,
                  }}
                >
                  <RefreshCw size={12.5} />
                  <span>刷新</span>
                </button>
                <button
                  type="button"
                  disabled={!webPreviewSrc}
                  onClick={() => {
                    if (webPreviewSrc) {
                      window.open(webPreviewSrc, "_blank", "noopener,noreferrer");
                    }
                  }}
                  aria-label="外部打开"
                  className="tp-tap"
                  style={{
                    height: 30,
                    minHeight: 30,
                    padding: "0 10px",
                    borderRadius: 8,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    fontSize: 12,
                    fontWeight: 500,
                    gap: 4,
                    flexShrink: 0,
                    opacity: webPreviewSrc ? 1 : 0.5,
                  }}
                >
                  <ExternalLink size={12.5} />
                  <span>外部打开</span>
                </button>
              </div>
              {webPreviewTicketLoading ? (
                <div
                  style={{
                    flex: 1,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                    color: "var(--m-ink-3)",
                    fontSize: 13,
                  }}
                >
                  <Loader2 size={18} className="animate-spin" />
                  <span>正在建立安全预览通道…</span>
                </div>
              ) : webPreviewTicketError || !webPreviewSrc ? (
                <div
                  style={{
                    flex: 1,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 10,
                    padding: 24,
                    textAlign: "center",
                    color: "var(--m-ink-3)",
                    fontSize: 13,
                  }}
                >
                  <span>{webPreviewTicketError || "无法加载本地预览"}</span>
                  <button
                    type="button"
                    onClick={() => setWebFrameKey((k) => k + 1)}
                    className="tp-tap"
                    style={{
                      height: 32,
                      minHeight: 32,
                      padding: "0 14px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      fontSize: 12.5,
                      fontWeight: 500,
                    }}
                  >
                    重试
                  </button>
                </div>
              ) : (
                <iframe
                  key={webFrameKey}
                  data-mobile-localhost-preview
                  src={webPreviewSrc}
                  title={fileName}
                  sandbox="allow-scripts allow-forms"
                  referrerPolicy="no-referrer"
                  style={{
                    flex: 1,
                    width: "100%",
                    minHeight: 0,
                    border: "none",
                    background: "var(--bg-canvas, #ffffff)",
                  }}
                />
              )}
            </div>
          ) : loading ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                color: "var(--m-ink-3)",
                fontSize: 13,
              }}
            >
              <Loader2 size={18} className="animate-spin" />
              <span>正在加载预览…</span>
            </div>
          ) : error ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
                padding: 24,
                textAlign: "center",
                color: "var(--m-ink-3)",
                fontSize: 13,
              }}
            >
              <span>{error}</span>
            </div>
          ) : previewKind === "archive" && rawUrl ? (
            <MobileArchivePreview url={rawUrl} apiBase={api.baseUrl} fileName={fileName} sizeBytes={effectiveSize} />
          ) : formattedText !== null ? (
            <div style={{ padding: "14px 16px 24px", display: "flex", flexDirection: "column", gap: 10 }}>
              {meta?.truncated && (
                <div
                  style={{
                    padding: "7px 10px",
                    borderRadius: 10,
                    background: "var(--m-subtle)",
                    fontSize: 11.5,
                    color: "var(--m-ink-2)",
                  }}
                >
                  文件较大，当前展示前 512 KB 内容。
                </div>
              )}
              {textPaging && windowStart(textPaging.win) > 0 ? (
                <button
                  type="button"
                  data-mobile-text-prev
                  disabled={textPaging.loading}
                  onClick={() => void loadPrevText()}
                  style={{ minHeight: 44, borderRadius: 999, border: "0.5px solid var(--m-border)", background: "var(--m-card-soft)", color: "var(--m-ink-2)", fontSize: 13 }}
                >
                  {textPaging.loading ? "正在读取…" : "加载前面的内容"}
                </button>
              ) : null}
              {isDiffView ? (
                <MobileUnifiedDiffView diffText={formattedText} />
              ) : isCsv && shownText !== null ? (
                <MobileCsvTable text={shownText} eof={!textPaging || textPaging.win.eof} />
              ) : (
              <pre
                style={{
                  margin: 0,
                  padding: "12px 13px",
                  borderRadius: 12,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-card-soft)",
                  color: "var(--m-ink)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 12.5,
                  lineHeight: 1.58,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  userSelect: "text",
                }}
              >
                {formattedText}
              </pre>
              )}
              {textPaging && !textPaging.win.eof ? (
                <button
                  type="button"
                  data-mobile-text-more
                  disabled={textPaging.loading}
                  onClick={() => void loadMoreText()}
                  style={{
                    minHeight: 44,
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-card-soft)",
                    color: "var(--m-ink-2)",
                    fontSize: 13,
                  }}
                >
                  {textPaging.loading ? "正在读取…" : "继续加载"}
                </button>
              ) : null}
              {textPaging && (windowStart(textPaging.win) > 0 || !textPaging.win.eof) ? (
                <div data-mobile-text-window className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                  当前显示 {formatBytes(windowStart(textPaging.win)) || "0 B"} – {formatBytes(windowEnd(textPaging.win))}
                  {textPaging.total ? ` / ${formatBytes(textPaging.total)}` : ""}（最多同时保留 {formatBytes(MOBILE_TEXT_MAX_BYTES)}）
                </div>
              ) : null}
            </div>
          ) : (
            <MobileRichFileBody
              apiBase={api.baseUrl}
              fileName={fileName}
              mimeType={effectiveMime}
              kindHint={target.attachment?.kind}
              rawUrl={rawUrl}
              downloadUrl={downloadUrl || rawUrl}
              attachmentId={target.attachment?.id || target.artifact?.id}
              localFilePath={target.localFilePath}
              sizeBytes={effectiveSize}
            />
          )}
        </div>

        {/* Share Toast */}
        {shareToast && (
          <div
            role="status"
            style={{
              position: "fixed",
              left: "50%",
              bottom: 84,
              transform: "translateX(-50%)",
              zIndex: 140,
              padding: "8px 14px",
              borderRadius: 999,
              background: "var(--m-capsule-bg, #111315)",
              color: "var(--m-capsule-ink, #FFFFFF)",
              fontSize: 12.5,
              fontWeight: 500,
              boxShadow: "0 6px 20px rgba(0,0,0,0.18)",
              whiteSpace: "nowrap",
              pointerEvents: "none",
            }}
          >
            {shareToast}
          </div>
        )}

        {/* Bottom Action Bar: Copy (Primary) + Forward + Share + Download */}
        <div
          className="tp-hairline-t tp-safe-bottom"
          style={{
            background: "var(--m-surface)",
            padding: "10px 12px",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            disabled={copying}
            onClick={() => void handleCopyFile()}
            className="tp-tap"
            style={{
              flex: 1,
              minWidth: 0,
              height: 40,
              minHeight: 40,
              padding: "0 12px",
              borderRadius: 12,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              color: copied ? "var(--status-online)" : "var(--m-ink)",
              fontSize: 13,
              fontWeight: 600,
              gap: 5,
              overflow: "hidden",
              opacity: copying ? 0.65 : 1,
            }}
          >
            {copying ? (
              <Loader2 size={14} className="animate-spin" style={{ flexShrink: 0 }} />
            ) : copied ? (
              <Check size={14} strokeWidth={2.4} style={{ flexShrink: 0 }} />
            ) : (
              <Copy size={14} style={{ flexShrink: 0 }} />
            )}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {copied ? "已复制" : "复制"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onForward(target)}
            className="tp-tap"
            style={{
              height: 40,
              minHeight: 40,
              padding: "0 12px",
              borderRadius: 12,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-subtle)",
              color: "var(--m-ink)",
              fontSize: 13,
              fontWeight: 500,
              gap: 5,
              flexShrink: 0,
            }}
          >
            <Forward size={14} style={{ flexShrink: 0 }} />
            <span>转发</span>
          </button>

          <button
            type="button"
            disabled={sharing}
            onClick={() => void handleExternalShare()}
            className="tp-tap"
            style={{
              height: 40,
              minHeight: 40,
              padding: "0 12px",
              borderRadius: 12,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-subtle)",
              color: "var(--m-ink)",
              fontSize: 13,
              fontWeight: 500,
              gap: 5,
              flexShrink: 0,
            }}
          >
            {sharing ? (
              <Loader2 size={14} className="animate-spin" style={{ flexShrink: 0 }} />
            ) : (
              <Share2 size={14} style={{ flexShrink: 0 }} />
            )}
            <span>{sharing ? "分享中…" : "分享"}</span>
          </button>

          {!isLocalWebPreview && (downloadUrl || rawUrl) && (
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownload()}
              aria-label="下载文件"
              className="tp-tap"
              style={{
                height: 40,
                minHeight: 40,
                padding: "0 12px",
                borderRadius: 12,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 13,
                fontWeight: 500,
                opacity: downloading ? 0.65 : 1,
                gap: 5,
                flexShrink: 0,
              }}
            >
              {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              <span>下载</span>
            </button>
          )}
        </div>
      </div>
    </SwipeBackScreen>
  );
}
