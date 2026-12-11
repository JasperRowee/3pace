import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, FileText, Search, Share, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { pairAuthHeadersFor } from "../lib/nativeShare.ts";

/**
 * Mobile PDF reader (Track 7): pdf.js (legacy build for WKWebView) single-column virtual pages, pinch-zoom with
 * a CSS preview then crisp re-render, safe-area page capsule with 44pt targets, read-only annotation layer.
 * Real (transparent, selectable) text layer per live page and full-text search over every page. The pair token is
 * only sent to the trusted paired API (redirects refused) and the byte cap is enforced while streaming.
 * Self-contained on purpose: @3pace/mobile must not import desktop code.
 */

export const MOBILE_MAX_LIVE_PAGES = 4;
export const MOBILE_PDF_MAX_BYTES = 60 * 1024 * 1024;
/** iOS canvas backing-store limit (4096²). */
const MAX_CANVAS_PIXELS = 16_777_216;
const PAGE_GAP = 10;
const SIDE_PAD = 8;
const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

interface MViewport {
  width: number;
  height: number;
}
interface MPage {
  rotate: number;
  view: number[];
  getViewport(p: { scale: number; rotation?: number }): MViewport;
  render(p: { canvas: HTMLCanvasElement; viewport: MViewport; transform?: number[] }): { promise: Promise<void>; cancel(): void };
  cleanup(): unknown;
  getTextContent?(): Promise<{ items: unknown[] }>;
}
interface MDoc {
  numPages: number;
  getPage(n: number): Promise<MPage>;
}
export interface MobilePdfjsLike {
  getDocument(p: Record<string, unknown>): { promise: Promise<MDoc>; destroy(): Promise<void> };
}

async function defaultLoadPdfjs(): Promise<MobilePdfjsLike> {
  const [mod, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    // @ts-ignore -- Vite `?url` asset import (typed in the desktop build only)
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url") as Promise<{ default: string }>,
  ]);
  if (!mod.GlobalWorkerOptions.workerSrc) mod.GlobalWorkerOptions.workerSrc = worker.default;
  return mod as unknown as MobilePdfjsLike;
}

function hasPdfMagic(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length - 5, 1024);
  for (let i = 0; i <= end; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) return true;
  }
  return false;
}

/** Reads the body incrementally; cancels as soon as more than `maxBytes` arrived (Content-Length is only a hint). */
async function readBodyCapped(res: Response, maxBytes: number): Promise<{ bytes: Uint8Array } | { tooLarge: number }> {
  if (!res.body) {
    const whole = new Uint8Array(await res.arrayBuffer());
    return whole.byteLength > maxBytes ? { tooLarge: whole.byteLength } : { bytes: whole };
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
      return { tooLarge: total };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  return { bytes };
}

/* ---------------- text content + search (mirrors desktop pdf/pdfSearch.ts) ---------------- */

interface MTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

async function readTextItems(doc: MDoc, n: number): Promise<MTextItem[]> {
  const page = await doc.getPage(n);
  if (!page.getTextContent) return [];
  const content = await page.getTextContent();
  const out: MTextItem[] = [];
  for (const raw of content.items) {
    const it = raw as { str?: unknown; transform?: unknown; width?: unknown; height?: unknown };
    if (typeof it.str !== "string" || !Array.isArray(it.transform)) continue;
    const t = it.transform as number[];
    const h = typeof it.height === "number" && it.height > 0 ? it.height : Math.hypot(t[2] ?? 0, t[3] ?? 0);
    out.push({ str: it.str, x: t[4] ?? 0, y: t[5] ?? 0, width: typeof it.width === "number" ? it.width : 0, height: h || 10 });
  }
  return out;
}

export const MOBILE_SEARCH_HIT_LIMIT = 1000;
const normalizeSearch = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").toLowerCase();

interface MHit {
  page: number;
  itemStart: number;
  itemEnd: number;
}

/** Matches of `query` in one page's text items; a match may span several items. */
function searchItems(items: readonly string[], query: string, limit: number): Array<{ itemStart: number; itemEnd: number }> {
  const q = normalizeSearch(query).trim();
  if (!q || limit <= 0) return [];
  const starts: number[] = [];
  let text = "";
  for (const item of items) {
    starts.push(text.length);
    text += normalizeSearch(item);
  }
  const itemAt = (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const out: Array<{ itemStart: number; itemEnd: number }> = [];
  for (let from = 0; out.length < limit; ) {
    const at = text.indexOf(q, from);
    if (at < 0) break;
    out.push({ itemStart: itemAt(at), itemEnd: itemAt(at + q.length - 1) });
    from = at + q.length;
  }
  return out;
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** Horizontal stretch so a transparent span covers its glyph run (1 when canvas text metrics are unavailable). */
function stretchFor(str: string, fontPx: number, targetPx: number): number {
  if (measureCtx === undefined) {
    try {
      measureCtx = typeof document !== "undefined" ? (document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D | null) : null;
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx || typeof measureCtx.measureText !== "function" || !str || targetPx <= 0) return 1;
  measureCtx.font = `${fontPx}px sans-serif`;
  const w = measureCtx.measureText(str).width;
  return w > 0 ? targetPx / w : 1;
}

/* ---------------- read-only annotations (schema v1, see desktop pdf/pdfAnnotations.ts) ---------------- */

type Rect = [number, number, number, number];
type Ann =
  | { id: string; page: number; type: "highlight" | "underline"; rects: Rect[] }
  | { id: string; page: number; type: "ink"; strokes: [number, number][][]; width: number }
  | { id: string; page: number; type: "stamp"; src: string; rect: Rect };

const isNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const isRect = (r: unknown): r is Rect => Array.isArray(r) && r.length === 4 && r.every(isNum);
const SAFE_STAMP = /^(?:\/api\/attachments\/[A-Za-z0-9_-]+\/[^/?#\\.][^/?#\\]*|data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+)$/;

function parseAnnotations(json: string | null | undefined): Ann[] {
  if (!json || !json.trim()) return [];
  try {
    const d = JSON.parse(json) as { v?: unknown; kind?: unknown; items?: unknown };
    if (d?.v !== 1 || d.kind !== "pdf-annotations" || !Array.isArray(d.items)) return [];
    const out: Ann[] = [];
    for (const raw of d.items.slice(0, 5000)) {
      const a = raw as Record<string, unknown>;
      if (!a || typeof a.id !== "string" || !isNum(a.page) || a.page < 1) continue;
      if ((a.type === "highlight" || a.type === "underline") && Array.isArray(a.rects) && a.rects.every(isRect)) {
        out.push({ id: a.id, page: a.page, type: a.type, rects: a.rects as Rect[] });
      } else if (a.type === "ink" && Array.isArray(a.strokes)) {
        const strokes = (a.strokes as unknown[]).filter(
          (s): s is [number, number][] => Array.isArray(s) && s.every((p) => Array.isArray(p) && p.length === 2 && p.every(isNum)),
        );
        if (strokes.length) out.push({ id: a.id, page: a.page, type: "ink", strokes, width: isNum(a.width) ? Math.min(a.width, 24) : 1.5 });
      } else if (a.type === "stamp" && isRect(a.rect) && typeof a.src === "string" && a.src.length <= 512 * 1024 && SAFE_STAMP.test(a.src)) {
        out.push({ id: a.id, page: a.page, type: "stamp", src: a.src, rect: a.rect });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** PDF user space → page CSS px for an unrotated page (rotation handled by pdf.js viewport size only). */
const toView = (x: number, y: number, h: number, s: number): [number, number] => [x * s, (h - y) * s];

/* ---------------- page ---------------- */

function MobilePdfPage({
  doc,
  n,
  scale,
  pageH,
  annotations,
  hits,
}: {
  doc: MDoc;
  n: number;
  scale: number;
  pageH: number;
  annotations: Ann[];
  /** search hits on this page: inclusive text-item ranges */
  hits: ReadonlyArray<{ itemStart: number; itemEnd: number }>;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [textItems, setTextItems] = useState<MTextItem[]>([]);
  useEffect(() => {
    let cancelled = false;
    readTextItems(doc, n)
      .then((items) => {
        if (!cancelled) setTextItems(items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [doc, n]);
  const hitSet = useMemo(() => {
    const set = new Set<number>();
    for (const h of hits) for (let i = h.itemStart; i <= h.itemEnd; i++) set.add(i);
    return set;
  }, [hits]);
  useEffect(() => {
    let cancelled = false;
    let task: { cancel(): void } | null = null;
    let page: MPage | null = null;
    void (async () => {
      try {
        page = await doc.getPage(n);
      } catch {
        return;
      }
      if (cancelled) return;
      const viewport = page.getViewport({ scale, rotation: page.rotate ?? 0 });
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
      const area = viewport.width * viewport.height;
      const out = area * dpr * dpr > MAX_CANVAS_PIXELS ? Math.sqrt(MAX_CANVAS_PIXELS / area) : dpr;
      canvas.width = Math.max(1, Math.floor(viewport.width * out));
      canvas.height = Math.max(1, Math.floor(viewport.height * out));
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      const rt = page.render({ canvas, viewport, ...(out !== 1 ? { transform: [out, 0, 0, out, 0, 0] } : {}) });
      task = rt;
      await rt.promise.catch(() => {});
    })();
    return () => {
      cancelled = true;
      task?.cancel();
      try {
        page?.cleanup();
      } catch {
        // destroyed with the document
      }
    };
  }, [doc, n, scale]);

  return (
    <>
      <canvas ref={canvasRef} className="absolute left-0 top-0 block" aria-hidden="true" />
      {textItems.length ? (
        <div
          data-mobile-pdf-text-layer=""
          className="absolute inset-0 overflow-hidden"
          style={{ userSelect: "text", WebkitUserSelect: "text", lineHeight: 1 }}
        >
          {textItems.map((it, i) => {
            const fontPx = it.height * scale;
            const widthPx = it.width * scale;
            const hit = hitSet.has(i);
            return (
              <span
                key={i}
                {...(hit ? { "data-mobile-pdf-hit": "" } : {})}
                className="absolute whitespace-pre"
                style={{
                  left: `${it.x * scale}px`,
                  top: `${(pageH - it.y - it.height) * scale}px`,
                  fontSize: `${fontPx}px`,
                  color: "transparent",
                  transformOrigin: "0 0",
                  transform: `scaleX(${stretchFor(it.str, fontPx, widthPx)})`,
                  ...(hit ? { background: "color-mix(in srgb, var(--m-warn, var(--m-ink)) 32%, transparent)", borderRadius: 2 } : {}),
                }}
              >
                {it.str}
              </span>
            );
          })}
        </div>
      ) : null}
      {annotations.length ? (
        <div data-mobile-pdf-annotation-layer="" className="absolute inset-0" style={{ pointerEvents: "none" }}>
          {annotations.map((a) => {
            if (a.type === "highlight" || a.type === "underline") {
              return (
                <div key={a.id} data-mobile-pdf-annotation={a.type}>
                  {a.rects.map((r, i) => {
                    const [l, t] = toView(r[0], r[3], pageH, scale);
                    return (
                      <span
                        key={i}
                        className="absolute"
                        style={{
                          left: l,
                          top: t,
                          width: (r[2] - r[0]) * scale,
                          height: (r[3] - r[1]) * scale,
                          ...(a.type === "highlight"
                            ? { background: "color-mix(in srgb, var(--m-ink) 16%, transparent)", mixBlendMode: "multiply" as const }
                            : { borderBottom: "1.5px solid var(--m-ink)" }),
                        }}
                      />
                    );
                  })}
                </div>
              );
            }
            if (a.type === "ink") {
              return (
                <svg key={a.id} data-mobile-pdf-annotation="ink" className="absolute inset-0 h-full w-full overflow-visible">
                  {a.strokes.map((s, i) => (
                    <path
                      key={i}
                      d={s.map(([x, y], j) => `${j ? "L" : "M"}${toView(x, y, pageH, scale).join(" ")}`).join(" ")}
                      fill="none"
                      stroke="var(--m-ink)"
                      strokeWidth={a.width * scale}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))}
                </svg>
              );
            }
            if (a.type !== "stamp") return null;
            const [l, t] = toView(a.rect[0], a.rect[3], pageH, scale);
            return (
              <img
                key={a.id}
                data-mobile-pdf-annotation="stamp"
                alt=""
                src={a.src}
                className="absolute"
                style={{ left: l, top: t, width: (a.rect[2] - a.rect[0]) * scale, height: (a.rect[3] - a.rect[1]) * scale, objectFit: "contain", mixBlendMode: "multiply" }}
              />
            );
          })}
        </div>
      ) : null}
    </>
  );
}

/* ---------------- viewer ---------------- */

type LoadState =
  | { status: "loading" }
  | { status: "ready"; doc: MDoc; first: { width: number; height: number } }
  | { status: "too_large"; sizeBytes: number }
  | { status: "error" };

export interface MobilePdfViewerProps {
  /** Resolved PDF url (caller resolves relative /api urls with resolveMobileFileUrl) */
  src: string;
  title?: string;
  /** pdf doc.content: annotation JSON v1, rendered read-only */
  annotationsJson?: string | null;
  /** Native share / open-with fallback */
  onShare?: () => void;
  /**
   * Paired API base. The pair token (Bearer) is attached only when `src` is this API's origin + /api/ path; such
   * credentialed fetches refuse redirects. Cookies are never sent.
   */
  apiBase?: string;
  maxBytes?: number;
  loadPdfjs?: () => Promise<MobilePdfjsLike>;
  fetchImpl?: typeof fetch;
}

const capsuleBtn = { width: 44, height: 44 } as const;
const NO_HITS: ReadonlyArray<{ itemStart: number; itemEnd: number }> = [];

export function MobilePdfViewer({
  src,
  title,
  annotationsJson,
  onShare,
  apiBase = "",
  maxBytes = MOBILE_PDF_MAX_BYTES,
  loadPdfjs = defaultLoadPdfjs,
  fetchImpl,
}: MobilePdfViewerProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  // Injected loaders are read through refs so inline callbacks never re-trigger a reload.
  const loadersRef = useRef({ loadPdfjs, fetchImpl });
  loadersRef.current = { loadPdfjs, fetchImpl };

  useEffect(() => {
    const { loadPdfjs: loadLib, fetchImpl: doFetch } = loadersRef.current;
    const headers = pairAuthHeadersFor(src, apiBase);
    const credentialed = Object.keys(headers).length > 0;
    const ctrl = new AbortController();
    let destroy: (() => Promise<void>) | null = null;
    setState({ status: "loading" });
    void (async () => {
      try {
        const res = await (doFetch ?? fetch)(src, {
          signal: ctrl.signal,
          credentials: "omit",
          // A credentialed request must not be bounced elsewhere with the token attached.
          ...(credentialed ? { headers, redirect: "error" as const } : {}),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const declared = Number(res.headers.get("Content-Length") ?? "");
        if (Number.isFinite(declared) && declared > maxBytes) {
          void res.body?.cancel().catch(() => {});
          setState({ status: "too_large", sizeBytes: declared });
          return;
        }
        const read = await readBodyCapped(res, maxBytes);
        if (ctrl.signal.aborted) return;
        if ("tooLarge" in read) {
          setState({ status: "too_large", sizeBytes: read.tooLarge });
          return;
        }
        const bytes = read.bytes;
        if (!hasPdfMagic(bytes)) {
          setState({ status: "error" });
          return;
        }
        const pdfjs = await loadLib();
        if (ctrl.signal.aborted) return;
        const task = pdfjs.getDocument({ data: bytes, enableXfa: false, disableAutoFetch: true, stopAtErrors: false, verbosity: 0 });
        destroy = () => task.destroy();
        const doc = await task.promise;
        const p1 = await doc.getPage(1);
        const v = p1.getViewport({ scale: 1, rotation: p1.rotate ?? 0 });
        if (ctrl.signal.aborted) return;
        setState({ status: "ready", doc, first: { width: v.width, height: v.height } });
      } catch {
        if (!ctrl.signal.aborted) setState({ status: "error" });
      }
    })();
    return () => {
      ctrl.abort();
      void destroy?.().catch(() => {});
    };
  }, [src, apiBase, maxBytes]);

  if (state.status !== "ready") {
    const tooLarge = state.status === "too_large";
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-8 text-center" style={{ background: "var(--m-canvas)" }}>
        {state.status === "loading" ? (
          <div role="status" className="text-[13px]" style={{ color: "var(--m-ink-3)" }}>
            正在加载 PDF…
          </div>
        ) : (
          <>
            <div
              className="flex h-12 w-12 items-center justify-center rounded-[14px]"
              style={{ background: "var(--m-subtle)", color: "var(--m-ink-3)" }}
            >
              <FileText size={22} strokeWidth={1.6} />
            </div>
            <div className="text-[15px] font-medium" style={{ color: "var(--m-ink)" }}>
              {tooLarge ? `文件较大（${(state.sizeBytes / 1024 / 1024).toFixed(1)} MB）` : "无法在应用内预览该 PDF"}
            </div>
            <div className="text-[13px] leading-[1.55]" style={{ color: "var(--m-ink-3)" }}>
              {tooLarge ? "为节省内存，建议用其他应用打开。" : "可以用其他应用打开，或稍后重试。"}
            </div>
            {onShare ? (
              <button
                type="button"
                aria-label="用其他应用打开"
                onClick={onShare}
                className="mt-1 inline-flex items-center gap-1.5 rounded-full border-0 px-5 text-[14px] font-medium"
                style={{ height: 44, background: "var(--m-capsule-bg)", color: "var(--m-capsule-ink)" }}
              >
                <Share size={15} />
                <span>用其他应用打开</span>
              </button>
            ) : null}
          </>
        )}
      </div>
    );
  }
  return <MobilePdfPages doc={state.doc} first={state.first} title={title} annotationsJson={annotationsJson} onShare={onShare} />;
}

function MobilePdfPages({
  doc,
  first,
  title,
  annotationsJson,
  onShare,
}: {
  doc: MDoc;
  first: { width: number; height: number };
  title?: string;
  annotationsJson?: string | null;
  onShare?: () => void;
}) {
  const numPages = doc.numPages;
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const update = () => setBox({ width: el.clientWidth, height: el.clientHeight });
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const viewW = box.width || (typeof window !== "undefined" ? window.innerWidth : 0) || 390;
  const viewH = box.height || (typeof window !== "undefined" ? window.innerHeight : 0) || 760;

  const [zoom, setZoom] = useState(1);
  const fitScale = Math.max(0.1, (viewW - SIDE_PAD * 2) / first.width);
  const scale = fitScale * zoom;
  const pageW = first.width * scale;
  const pageH = first.height * scale;
  const stride = pageH + PAGE_GAP;
  const total = PAGE_GAP + numPages * stride;

  const [scrollTop, setScrollTop] = useState(0);
  const current = Math.min(numPages, Math.max(1, Math.floor((scrollTop + viewH * 0.35 - PAGE_GAP) / stride) + 1));
  const firstVisible = Math.max(0, Math.floor((scrollTop - PAGE_GAP) / stride));
  const lastVisible = Math.min(numPages - 1, Math.floor((scrollTop + viewH - PAGE_GAP) / stride));
  let liveFirst = Math.max(0, firstVisible - 1);
  let liveLast = Math.min(numPages - 1, lastVisible + 1);
  if (liveLast - liveFirst + 1 > MOBILE_MAX_LIVE_PAGES) {
    liveFirst = Math.max(liveFirst, Math.min(current - 1 - 1, liveLast - MOBILE_MAX_LIVE_PAGES + 1));
    liveLast = liveFirst + MOBILE_MAX_LIVE_PAGES - 1;
  }

  const setTop = useCallback((t: number) => {
    const v = Math.max(0, t);
    if (scrollerRef.current) scrollerRef.current.scrollTop = v;
    setScrollTop(v);
  }, []);
  const goTo = (n: number) => setTop(PAGE_GAP + (Math.max(1, Math.min(numPages, n)) - 1) * stride - 4);

  // Keep the reading position when the zoom changes.
  const prevStride = useRef(stride);
  useLayoutEffect(() => {
    const ps = prevStride.current;
    prevStride.current = stride;
    if (ps === stride) return;
    setTop(((scrollTop - PAGE_GAP) / ps) * stride + PAGE_GAP);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stride]);

  // Pinch: CSS scale preview while fingers move, crisp re-render at the new scale on release.
  const [pinchPreview, setPinchPreview] = useState<number | null>(null);
  const pinchRef = useRef<{ startDist: number; startZoom: number; ratio: number } | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    type T = { clientX: number; clientY: number };
    const dist = (t: ArrayLike<T>) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    const onStart = (e: Event) => {
      const touches = (e as TouchEvent).touches as unknown as ArrayLike<T>;
      if (touches.length === 2) pinchRef.current = { startDist: Math.max(1, dist(touches)), startZoom: zoomRef.current, ratio: 1 };
    };
    const onMove = (e: Event) => {
      const p = pinchRef.current;
      const touches = (e as TouchEvent).touches as unknown as ArrayLike<T>;
      if (!p || touches.length !== 2) return;
      e.preventDefault();
      const target = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, p.startZoom * (dist(touches) / p.startDist)));
      p.ratio = target / p.startZoom;
      setPinchPreview(p.ratio);
    };
    const onEnd = () => {
      const p = pinchRef.current;
      if (!p) return;
      pinchRef.current = null;
      setPinchPreview(null);
      if (Math.abs(p.ratio - 1) > 0.01) setZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, p.startZoom * p.ratio)));
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  /* ---- full-text search over every page (lazy per-page text, cached, cancellable, capped) ---- */
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ status: "idle" | "busy" | "done"; hits: MHit[]; index: number }>({ status: "idle", hits: [], index: 0 });
  const textCache = useRef(new Map<number, string[]>());
  const searchToken = useRef(0);
  useEffect(() => {
    textCache.current.clear();
    return () => {
      searchToken.current++;
    };
  }, [doc]);
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  const runSearch = async (e?: FormEvent) => {
    e?.preventDefault();
    const token = ++searchToken.current;
    if (!normalizeSearch(query).trim()) {
      setSearch({ status: "idle", hits: [], index: 0 });
      return;
    }
    setSearch({ status: "busy", hits: [], index: 0 });
    const hits: MHit[] = [];
    for (let n = 1; n <= numPages && hits.length < MOBILE_SEARCH_HIT_LIMIT; n++) {
      let items = textCache.current.get(n);
      if (!items) {
        try {
          items = (await readTextItems(doc, n)).map((t) => t.str);
        } catch {
          items = [];
        }
        textCache.current.set(n, items);
      }
      if (token !== searchToken.current) return; // superseded or unmounted
      for (const h of searchItems(items, query, MOBILE_SEARCH_HIT_LIMIT - hits.length)) hits.push({ page: n, ...h });
    }
    setSearch({ status: "done", hits, index: 0 });
    if (hits[0]) goToRef.current(hits[0].page);
  };
  const stepHit = (delta: number) => {
    setSearch((prev) => {
      if (!prev.hits.length) return prev;
      const index = (prev.index + delta + prev.hits.length) % prev.hits.length;
      goToRef.current(prev.hits[index]!.page);
      return { ...prev, index };
    });
  };
  const closeSearch = () => {
    searchToken.current++;
    setSearchOpen(false);
    setSearch({ status: "idle", hits: [], index: 0 });
  };
  const hitsByPage = useMemo(() => {
    const m = new Map<number, Array<{ itemStart: number; itemEnd: number }>>();
    for (const h of search.hits) m.set(h.page, [...(m.get(h.page) ?? []), h]);
    return m;
  }, [search.hits]);
  const countLabel =
    search.status === "busy" ? "搜索中…" : search.status === "done" ? (search.hits.length ? `${search.index + 1} / ${search.hits.length}` : "无结果") : "";

  const annotations = useMemo(() => parseAnnotations(annotationsJson), [annotationsJson]);
  const annByPage = useMemo(() => {
    const m = new Map<number, Ann[]>();
    for (const a of annotations) m.set(a.page, [...(m.get(a.page) ?? []), a]);
    return m;
  }, [annotations]);

  return (
    <div
      className="relative flex h-full w-full flex-col overflow-hidden"
      style={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        background: "var(--m-subtle)",
      }}
    >
      <div
        ref={scrollerRef}
        data-mobile-pdf-scroller=""
        aria-label={title ? `${title} PDF` : "PDF"}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="relative min-h-0 flex-1 overflow-auto"
        style={{
          position: "relative",
          minHeight: 0,
          flex: 1,
          overflow: "auto",
          overscrollBehavior: "contain",
          WebkitOverflowScrolling: "touch",
          touchAction: "pan-x pan-y",
        }}
      >
        <div
          data-mobile-pdf-content=""
          className="relative mx-auto"
          style={{
            position: "relative",
            marginLeft: "auto",
            marginRight: "auto",
            width: Math.max(viewW, pageW + SIDE_PAD * 2),
            height: total,
            transform: pinchPreview ? `scale(${Math.round(pinchPreview * 1000) / 1000})` : "",
            transformOrigin: `50% ${scrollTop + viewH / 2}px`,
          }}
        >
          {Array.from({ length: numPages }, (_, i) => {
            const n = i + 1;
            const live = i >= liveFirst && i <= liveLast;
            return (
              <div
                key={n}
                data-mobile-pdf-page={n}
                className="absolute overflow-hidden"
                style={{
                  position: "absolute",
                  overflow: "hidden",
                  top: PAGE_GAP + i * stride,
                  left: "50%",
                  width: pageW,
                  height: pageH,
                  transform: "translateX(-50%)",
                  background: "#ffffff", // tp-paper: PDF pages are white paper in both themes
                  boxShadow: "0 0 0 0.5px var(--m-border-strong)",
                }}
              >
                {live ? (
                  <MobilePdfPage doc={doc} n={n} scale={scale} pageH={first.height} annotations={annByPage.get(n) ?? []} hits={hitsByPage.get(n) ?? NO_HITS} />
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      {searchOpen ? (
        <form
          data-mobile-pdf-search=""
          role="search"
          onSubmit={(e) => void runSearch(e)}
          className="absolute left-2 right-2 flex items-center gap-1 rounded-full pl-3 pr-1"
          style={{
            top: "calc(8px + var(--tp-safe-top, env(safe-area-inset-top, 0px)))",
            background: "var(--m-capsule-bg)",
            color: "var(--m-capsule-ink)",
            boxShadow: "0 6px 24px rgba(0, 0, 0, 0.18)",
          }}
        >
          <Search size={15} className="shrink-0 opacity-70" />
          <input
            data-mobile-pdf-search-input=""
            type="search"
            enterKeyHint="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索全文"
            aria-label="搜索全文"
            className="min-w-0 flex-1 border-0 bg-transparent text-[15px] outline-none"
            style={{ height: 44, color: "inherit" }}
          />
          <span data-mobile-pdf-search-count="" className="shrink-0 text-[12px] opacity-75" style={{ fontVariantNumeric: "tabular-nums" }}>
            {countLabel}
          </span>
          <button type="button" aria-label="上一个结果" disabled={!search.hits.length} onClick={() => stepHit(-1)} className="inline-flex shrink-0 items-center justify-center border-0 bg-transparent disabled:opacity-35" style={{ ...capsuleBtn, color: "inherit" }}>
            <ChevronUp size={17} />
          </button>
          <button type="button" aria-label="下一个结果" disabled={!search.hits.length} onClick={() => stepHit(1)} className="inline-flex shrink-0 items-center justify-center border-0 bg-transparent disabled:opacity-35" style={{ ...capsuleBtn, color: "inherit" }}>
            <ChevronDown size={17} />
          </button>
          <button type="button" aria-label="关闭搜索" onClick={closeSearch} className="inline-flex shrink-0 items-center justify-center border-0 bg-transparent" style={{ ...capsuleBtn, color: "inherit" }}>
            <X size={16} />
          </button>
        </form>
      ) : null}

      <div
        data-mobile-pdf-capsule=""
        className="absolute left-1/2 flex -translate-x-1/2 items-center rounded-full px-1"
        style={{
          bottom: "calc(12px + var(--tp-safe-bottom, env(safe-area-inset-bottom, 0px)))",
          background: "var(--m-capsule-bg)",
          color: "var(--m-capsule-ink)",
          boxShadow: "0 6px 24px rgba(0, 0, 0, 0.18)",
        }}
      >
        <button
          type="button"
          aria-label="上一页"
          disabled={current <= 1}
          onClick={() => goTo(current - 1)}
          className="inline-flex items-center justify-center border-0 bg-transparent disabled:opacity-35"
          style={{ ...capsuleBtn, color: "inherit" }}
        >
          <ChevronLeft size={18} />
        </button>
        <span data-mobile-pdf-indicator="" className="min-w-[56px] text-center text-[13px] font-medium" style={{ fontVariantNumeric: "tabular-nums" }}>
          {current} / {numPages}
        </span>
        <button
          type="button"
          aria-label="下一页"
          disabled={current >= numPages}
          onClick={() => goTo(current + 1)}
          className="inline-flex items-center justify-center border-0 bg-transparent disabled:opacity-35"
          style={{ ...capsuleBtn, color: "inherit" }}
        >
          <ChevronRight size={18} />
        </button>
        <button
          type="button"
          aria-label="搜索"
          aria-pressed={searchOpen}
          onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
          className="inline-flex items-center justify-center border-0 bg-transparent"
          style={{ ...capsuleBtn, color: "inherit" }}
        >
          <Search size={16} />
        </button>
        <button
          type="button"
          aria-label="恢复适合宽度"
          onClick={() => setZoom(1)}
          className="border-0 bg-transparent px-2 text-[12px] opacity-80"
          style={{ height: 44, color: "inherit", fontVariantNumeric: "tabular-nums" }}
        >
          <span data-mobile-pdf-zoom="">{Math.round(zoom * 100)}%</span>
        </button>
        {onShare ? (
          <button
            type="button"
            aria-label="用其他应用打开"
            onClick={onShare}
            className="inline-flex items-center justify-center border-0 bg-transparent"
            style={{ ...capsuleBtn, color: "inherit" }}
          >
            <Share size={16} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
