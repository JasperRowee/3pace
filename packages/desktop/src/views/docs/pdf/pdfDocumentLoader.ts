import type { PositionedText } from "./pdfTableExtract.ts";

/**
 * Fetch + validate + open a hosted PDF with pdf.js. pdf.js is injected (lazy-loaded in the app, real
 * legacy build in tests) so this module stays free of worker / DOM setup.
 */

export const PDF_MAX_BYTES_DESKTOP = 200 * 1024 * 1024;
export const PDF_MAX_BYTES_MOBILE = 60 * 1024 * 1024;

/**
 * Hardened pdf.js options. pdf.js ≥ 4.2.67 fixes CVE-2024-4367 and v6 removed the eval font path entirely;
 * XFA (scripted forms) stays off and pages are fetched on demand.
 */
export const PDF_LOAD_OPTIONS = {
  enableXfa: false,
  disableAutoFetch: true,
  stopAtErrors: false,
  verbosity: 0,
} as const;

/* Minimal structural types of the pdf.js API surface we use (keeps tests and the mobile copy decoupled). */
export interface PdfViewportLike {
  width: number;
  height: number;
  rotation?: number;
  scale?: number;
  transform?: number[];
}
export interface PdfTextItemLike {
  str: string;
  transform: number[];
  width: number;
  height: number;
}
export interface PdfPageLike {
  rotate: number;
  view: number[];
  getViewport(params: { scale: number; rotation?: number }): PdfViewportLike;
  getTextContent(): Promise<{ items: unknown[] }>;
  render(params: { canvas: HTMLCanvasElement; viewport: PdfViewportLike; transform?: number[] }): {
    promise: Promise<void>;
    cancel(): void;
  };
  cleanup(): unknown;
}
export interface PdfOutlineNodeLike {
  title: string;
  dest: unknown;
  items: PdfOutlineNodeLike[];
}
export interface PdfDocumentLike {
  numPages: number;
  getPage(n: number): Promise<PdfPageLike>;
  getOutline?(): Promise<PdfOutlineNodeLike[] | null>;
  getDestination?(id: string): Promise<unknown[] | null>;
  getPageIndex?(ref: unknown): Promise<number>;
}
export interface PdfjsLike {
  getDocument(params: Record<string, unknown>): { promise: Promise<PdfDocumentLike>; destroy(): Promise<void> };
}

export type PdfLoadResult =
  | { kind: "ok"; doc: PdfDocumentLike; sizeBytes: number; bytes: Uint8Array; destroy: () => Promise<void> }
  | { kind: "too_large"; sizeBytes: number }
  | { kind: "invalid" }
  | { kind: "aborted" }
  | { kind: "error"; message: string };

const API_ORIGIN =
  typeof window !== "undefined" && window.location?.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export function resolvePdfUrl(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^(?:https?:|blob:|data:application\/pdf)/i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return ""; // javascript:, file:, … never
  return trimmed.startsWith("/") ? `${API_ORIGIN}${trimmed}` : `${API_ORIGIN}/${trimmed}`;
}

const MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

/** `%PDF-` within the first 1KB (spec allows leading junk). */
export function isPdfHeader(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length - MAGIC.length, 1024);
  outer: for (let i = 0; i <= end; i++) {
    for (let j = 0; j < MAGIC.length; j++) if (bytes[i + j] !== MAGIC[j]) continue outer;
    return true;
  }
  return false;
}

/**
 * Reads a response body incrementally and cancels it as soon as more than `maxBytes` arrived — Content-Length is
 * only a hint (absent for chunked responses, and may lie), so the cap is enforced on the bytes actually read.
 */
export async function readBodyCapped(
  res: Response,
  maxBytes: number,
): Promise<{ kind: "ok"; bytes: Uint8Array } | { kind: "too_large"; sizeBytes: number }> {
  if (!res.body) {
    const whole = new Uint8Array(await res.arrayBuffer());
    return whole.byteLength > maxBytes ? { kind: "too_large", sizeBytes: whole.byteLength } : { kind: "ok", bytes: whole };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { kind: "too_large", sizeBytes: total };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  return { kind: "ok", bytes };
}

const isAbort = (err: unknown) => err instanceof Error && (err.name === "AbortError" || /abort/i.test(err.message));

export async function loadPdfDocument(
  url: string,
  opts: { pdfjs: PdfjsLike; signal?: AbortSignal; maxBytes?: number; fetchImpl?: typeof fetch },
): Promise<PdfLoadResult> {
  const maxBytes = opts.maxBytes ?? PDF_MAX_BYTES_DESKTOP;
  const doFetch = opts.fetchImpl ?? fetch;
  if (opts.signal?.aborted) return { kind: "aborted" };
  let bytes: Uint8Array;
  try {
    const res = await doFetch(url, { signal: opts.signal });
    if (!res.ok) return { kind: "error", message: `HTTP ${res.status}` };
    const declared = Number(res.headers.get("Content-Length") ?? "");
    if (Number.isFinite(declared) && declared > maxBytes) {
      void res.body?.cancel().catch(() => {});
      return { kind: "too_large", sizeBytes: declared };
    }
    const read = await readBodyCapped(res, maxBytes);
    if (read.kind === "too_large") return { kind: "too_large", sizeBytes: read.sizeBytes };
    bytes = read.bytes;
  } catch (err) {
    if (opts.signal?.aborted || isAbort(err)) return { kind: "aborted" };
    return { kind: "error", message: err instanceof Error ? err.message : String(err) };
  }
  if (opts.signal?.aborted) return { kind: "aborted" };
  if (bytes.byteLength > maxBytes) return { kind: "too_large", sizeBytes: bytes.byteLength };
  if (!isPdfHeader(bytes)) return { kind: "invalid" };
  const sizeBytes = bytes.byteLength;
  // pdf.js transfers (detaches) the buffer it is given — keep our own copy for download / export.
  const task = opts.pdfjs.getDocument({ data: bytes.slice(), ...PDF_LOAD_OPTIONS });
  let destroyed = false;
  const destroy = async () => {
    if (destroyed) return;
    destroyed = true;
    await task.destroy().catch(() => {});
  };
  const onAbort = () => void destroy();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const doc = await task.promise;
    if (opts.signal?.aborted) {
      await destroy();
      return { kind: "aborted" };
    }
    return { kind: "ok", doc, sizeBytes, bytes, destroy };
  } catch (err) {
    await destroy();
    if (opts.signal?.aborted) return { kind: "aborted" };
    const name = err instanceof Error ? err.name : "";
    if (name === "InvalidPDFException") return { kind: "invalid" };
    return { kind: "error", message: err instanceof Error ? err.message : String(err) };
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

/** Text runs of a page with their PDF user-space positions. */
export async function readPageTextItems(doc: PdfDocumentLike, pageNumber: number): Promise<PositionedText[]> {
  const page = await doc.getPage(pageNumber);
  const content = await page.getTextContent();
  const out: PositionedText[] = [];
  for (const raw of content.items) {
    const it = raw as Partial<PdfTextItemLike>;
    if (typeof it.str !== "string" || !Array.isArray(it.transform)) continue;
    const t = it.transform;
    out.push({
      str: it.str,
      x: t[4] ?? 0,
      y: t[5] ?? 0,
      width: typeof it.width === "number" ? it.width : 0,
      height: typeof it.height === "number" && it.height > 0 ? it.height : Math.hypot(t[2] ?? 0, t[3] ?? 0),
    });
  }
  return out;
}
