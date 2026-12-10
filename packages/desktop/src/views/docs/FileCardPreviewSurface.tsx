import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { DocItem } from "@3pace/shared";
import { getPdfjs } from "./pdf/pdfjsRuntime.ts";

export interface DocCardPreviewData {
  kind: string;
  sheetRows?: string[][];
  sheetCount?: number;
  heading?: string;
  lines?: string[];
  pageCount?: number;
  slideBg?: string;
  slideHeadline?: string;
  slideSublines?: string[];
  slideCount?: number;
  boardBoxes?: Array<{ x: number; y: number; w: number; h: number; fill: string; stroke: string; rx: number }>;
  itemCount?: number;
  codeLines?: string[];
  mediaThumbs?: string[];
  mediaCount?: number;
}

export type PreviewDocLike = DocItem & {
  fileUrl?: string | null;
  fileName?: string | null;
  fileSizeBytes?: number | null;
  fileMime?: string | null;
  pdfUrl?: string | null;
  pdfFileName?: string | null;
  pdfSizeBytes?: number | null;
};

const pdfThumbCache = new Map<string, string>();

function formatBytesShort(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function safeParseJson(raw?: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Lazy first-page PDF thumbnail renderer with global memory cache */
const PdfThumbPreview = memo(function PdfThumbPreview({
  url,
  title,
  metaLabel,
  metaDot,
  sizeText,
}: {
  url: string;
  title: string;
  metaLabel: string;
  metaDot: string;
  sizeText: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [thumbUrl, setThumbUrl] = useState<string | null>(() => pdfThumbCache.get(url) ?? null);
  const [visible, setVisible] = useState(() => pdfThumbCache.has(url));

  useEffect(() => {
    if (visible) return;
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "220px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || thumbUrl) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const data = new Uint8Array(await res.arrayBuffer());
        if (cancelled) return;
        const pdfjs = await getPdfjs();
        const task = pdfjs.getDocument({ data });
        const pdf = await task.promise;
        const destroyPdf = () => {
          const maybeDestroy = (pdf as unknown as { destroy?: () => Promise<void> | void }).destroy;
          if (typeof maybeDestroy === "function") void maybeDestroy.call(pdf);
        };
        if (cancelled) {
          destroyPdf();
          return;
        }
        const page = await pdf.getPage(1);
        const baseViewport = page.getViewport({ scale: 1 });
        const targetWidth = 320;
        const scale = Math.min(1.5, Math.max(0.3, targetWidth / Math.max(1, baseViewport.width)));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvas, viewport }).promise;
          const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
          pdfThumbCache.set(url, dataUrl);
          if (!cancelled) setThumbUrl(dataUrl);
        }
        destroyPdf();
      } catch {
        // Keep clean fallback card on PDF load failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, url, thumbUrl]);

  return (
    <div
      ref={hostRef}
      className="relative flex h-[136px] w-full items-start justify-center overflow-hidden rounded-[15px] bg-[#F5F5F7] px-3 pt-2.5 transition-colors duration-200 group-hover:bg-[#EFEFF2]"
    >
      {thumbUrl ? (
        <img
          src={thumbUrl}
          alt={title}
          className="h-full w-full rounded-t-[8px] bg-white object-cover object-top transition-transform duration-300 ease-out group-hover:scale-[1.02]"
          style={{ boxShadow: "0 4px 16px rgba(15, 23, 42, 0.08)" }}
        />
      ) : (
        <div
          className="flex h-full w-full flex-col justify-between rounded-t-[10px] bg-white p-3.5"
          style={{ boxShadow: "0 4px 16px rgba(15, 23, 42, 0.06)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: metaDot }} />
              <span className="text-[10px] font-semibold tracking-wider text-[#71717A]">{metaLabel}</span>
            </div>
            {sizeText && <span className="tp-tabular text-[10px] text-[#A1A1AA]">{sizeText}</span>}
          </div>
          <div className="flex flex-col gap-1.5 pb-1.5">
            <div className="h-1.5 w-4/5 rounded-full bg-[#ECECEF]" />
            <div className="h-1.5 w-full rounded-full bg-[#F4F4F5]" />
            <div className="h-1.5 w-3/5 rounded-full bg-[#F4F4F5]" />
          </div>
        </div>
      )}
      <span
        className="pointer-events-none absolute right-2.5 bottom-2 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wider text-white"
        style={{ background: "rgba(220, 38, 38, 0.88)", backdropFilter: "blur(6px)" }}
      >
        PDF
      </span>
    </div>
  );
});

/** Extract real 4x4 grid preview from Sheet JSON or CSV */
function extractSheetGrid(raw?: string | null): { rows: string[][]; sheetCount: number } | null {
  if (!raw) return null;
  const parsed = safeParseJson(raw);
  if (parsed) {
    const sheets = Array.isArray(parsed.sheets) ? parsed.sheets : null;
    const firstSheet = (sheets?.[0] && typeof sheets[0] === "object" ? sheets[0] : parsed) as Record<string, unknown>;
    const cells = firstSheet.cells && typeof firstSheet.cells === "object" ? (firstSheet.cells as Record<string, unknown>) : null;
    if (cells) {
      const grid: string[][] = Array.from({ length: 4 }, () => ["", "", "", ""]);
      let found = 0;
      for (const [ref, val] of Object.entries(cells)) {
        const m = ref.match(/^([A-D])([1-4])$/i);
        if (!m) continue;
        const c = m[1]!.toUpperCase().charCodeAt(0) - 65;
        const r = Number(m[2]) - 1;
        let text = "";
        if (typeof val === "string" || typeof val === "number") text = String(val);
        else if (val && typeof val === "object") {
          const obj = val as Record<string, unknown>;
          text = String(obj.v ?? obj.value ?? obj.text ?? obj.raw ?? "");
        }
        if (text.trim()) {
          grid[r]![c] = text.trim().slice(0, 14);
          found += 1;
        }
      }
      if (found > 0) return { rows: grid, sheetCount: sheets?.length ?? 1 };
    }
    const rowsArr = Array.isArray(firstSheet.rows) ? firstSheet.rows : Array.isArray(parsed.data) ? parsed.data : null;
    if (rowsArr && rowsArr.length > 0) {
      const grid = rowsArr.slice(0, 4).map((row) =>
        Array.isArray(row) ? row.slice(0, 4).map((c) => String(c ?? "").trim().slice(0, 14)) : [],
      );
      if (grid.some((r) => r.some(Boolean))) {
        return { rows: grid, sheetCount: sheets?.length ?? 1 };
      }
    }
  }
  return null;
}

/** Extract real Slide / UI Design miniature data */
function extractSlideOrDesignPreview(raw?: string | null): {
  bg: string;
  headline: string;
  sublines: string[];
  blocks: Array<{ x: number; y: number; w: number; h: number; fill: string }>;
  count: number;
  countUnit: string;
} | null {
  const parsed = safeParseJson(raw);
  if (!parsed) return null;
  const slides = Array.isArray(parsed.slides) ? parsed.slides : null;
  const artboards = Array.isArray(parsed.artboards) ? parsed.artboards : Array.isArray(parsed.frames) ? parsed.frames : null;
  const pages = Array.isArray(parsed.pages) ? parsed.pages : null;
  const list = slides ?? artboards ?? pages;
  const first = (list?.[0] && typeof list[0] === "object" ? list[0] : parsed) as Record<string, unknown>;

  const bgRaw =
    (typeof first.background === "string" && first.background) ||
    (typeof first.bg === "string" && first.bg) ||
    (typeof first.fill === "string" && first.fill) ||
    "#FFFFFF";
  const bg = bgRaw.startsWith("#") || bgRaw.startsWith("rgb") || bgRaw.startsWith("linear-gradient") ? bgRaw : "#FFFFFF";

  const elements = (
    Array.isArray(first.elements)
      ? first.elements
      : Array.isArray(first.objects)
        ? first.objects
        : Array.isArray(first.nodes)
          ? first.nodes
          : Array.isArray(parsed.nodes)
            ? parsed.nodes
            : []
  ) as Array<Record<string, unknown>>;

  let headline = typeof first.title === "string" ? first.title : "";
  const sublines: string[] = [];
  const blocks: Array<{ x: number; y: number; w: number; h: number; fill: string }> = [];

  for (const el of elements) {
    const txt = String(el.text ?? el.content ?? el.label ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (txt) {
      if (!headline) headline = txt.slice(0, 36);
      else if (sublines.length < 2) sublines.push(txt.slice(0, 48));
    }
    const x = Number(el.x);
    const y = Number(el.y);
    const w = Number(el.w ?? el.width);
    const h = Number(el.h ?? el.height);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h) && w > 4 && h > 4 && blocks.length < 8) {
      const fill =
        typeof el.fill === "string" && el.fill !== "transparent"
          ? el.fill
          : typeof el.background === "string"
            ? el.background
            : "rgba(99, 102, 241, 0.14)";
      blocks.push({ x, y, w, h, fill });
    }
  }

  return {
    bg,
    headline,
    sublines,
    blocks,
    count: list ? list.length : 1,
    countUnit: slides ? "页" : "画板",
  };
}

/** Extract real Vector Board / Whiteboard SVG miniature */
function extractBoardSvgPreview(raw?: string | null): {
  boxes: Array<{ x: number; y: number; w: number; h: number; fill: string; stroke: string; rx: number }>;
  paths: Array<{ d: string; stroke: string; fill: string }>;
  itemCount: number;
} | null {
  const parsed = safeParseJson(raw);
  if (!parsed) return null;

  const nodes = (
    Array.isArray(parsed.shapes)
      ? parsed.shapes
      : Array.isArray(parsed.paths)
        ? parsed.paths
        : Array.isArray(parsed.elements)
          ? parsed.elements
          : Array.isArray(parsed.nodes)
            ? parsed.nodes
            : []
  ) as Array<Record<string, unknown>>;

  if (nodes.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const rawBoxes: Array<{ x: number; y: number; w: number; h: number; fill: string; stroke: string; rx: number }> = [];
  const rawPaths: Array<{ d: string; stroke: string; fill: string }> = [];

  for (const n of nodes.slice(0, 24)) {
    if (typeof n.d === "string" && n.d.trim()) {
      rawPaths.push({
        d: n.d.trim(),
        stroke: typeof n.stroke === "string" ? n.stroke : "#18181B",
        fill: typeof n.fill === "string" ? n.fill : "none",
      });
    }
    const x = Number(n.x ?? (n.bounds as Record<string, unknown> | undefined)?.x ?? 0);
    const y = Number(n.y ?? (n.bounds as Record<string, unknown> | undefined)?.y ?? 0);
    const w = Number(n.width ?? n.w ?? (n.bounds as Record<string, unknown> | undefined)?.width ?? 80);
    const h = Number(n.height ?? n.h ?? (n.bounds as Record<string, unknown> | undefined)?.height ?? 48);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + Math.max(12, w));
      maxY = Math.max(maxY, y + Math.max(12, h));
      rawBoxes.push({
        x,
        y,
        w: Math.max(12, w),
        h: Math.max(12, h),
        fill: typeof n.fill === "string" && n.fill !== "none" ? n.fill : "#FFFFFF",
        stroke: typeof n.stroke === "string" ? n.stroke : "#18181B",
        rx: n.type === "ellipse" || n.kind === "ellipse" ? 999 : 6,
      });
    }
  }

  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) {
    return rawPaths.length > 0 ? { boxes: [], paths: rawPaths, itemCount: nodes.length } : null;
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const pad = 12;
  const vbW = 200;
  const vbH = 110;
  const scale = Math.min((vbW - pad * 2) / spanX, (vbH - pad * 2) / spanY);
  const offX = (vbW - spanX * scale) / 2 - minX * scale;
  const offY = (vbH - spanY * scale) / 2 - minY * scale;

  return {
    boxes: rawBoxes.map((b) => ({
      ...b,
      x: b.x * scale + offX,
      y: b.y * scale + offY,
      w: Math.max(8, b.w * scale),
      h: Math.max(6, b.h * scale),
    })),
    paths: rawPaths,
    itemCount: nodes.length,
  };
}

/** Extract Media Studio asset URLs / counts */
function extractMediaPreview(
  raw: string | null | undefined,
  resolveUrl: (u?: string | null) => string,
): { thumbs: string[]; assetCount: number } | null {
  const parsed = safeParseJson(raw);
  if (!parsed) return null;
  const assets = (
    Array.isArray(parsed.assets)
      ? parsed.assets
      : Array.isArray(parsed.mediaAssets)
        ? parsed.mediaAssets
        : Array.isArray(parsed.clips)
          ? parsed.clips
          : []
  ) as Array<Record<string, unknown>>;
  const thumbs: string[] = [];
  for (const a of assets) {
    const candidate =
      (typeof a.thumbnailUrl === "string" && a.thumbnailUrl) ||
      (typeof a.posterUrl === "string" && a.posterUrl) ||
      (typeof a.previewUrl === "string" && a.previewUrl) ||
      (typeof a.url === "string" && /\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(a.url) ? a.url : "") ||
      (typeof a.src === "string" && /\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(a.src) ? a.src : "");
    const resolved = resolveUrl(candidate);
    if (resolved && thumbs.length < 3) thumbs.push(resolved);
  }
  return { thumbs, assetCount: assets.length };
}

/** Extract rich doc heading + body lines (supports UnifiedDocumentWorkspace JSON or Markdown) */
function extractRichDocPreview(raw?: string | null): { heading: string; lines: string[]; pageCount: number } | null {
  if (!raw) return null;
  const parsed = safeParseJson(raw);
  if (parsed && Array.isArray(parsed.pages) && parsed.pages.length > 0) {
    const first = parsed.pages[0] as Record<string, unknown>;
    const title = typeof first.title === "string" ? first.title : "";
    const content = typeof first.content === "string" ? first.content : "";
    const cleanLines = content
      .replace(/<[^>]+>/g, "\n")
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#>*\-\d.\s]+/, "").trim())
      .filter(Boolean);
    return {
      heading: title || cleanLines[0] || "",
      lines: (title ? cleanLines : cleanLines.slice(1)).slice(0, 4),
      pageCount: parsed.pages.length,
    };
  }
  const cleanLines = raw
    .replace(/<[^>]+>/g, "\n")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#>*\-\s]+/, "").replace(/[*`]/g, "").trim())
    .filter(Boolean);
  if (cleanLines.length === 0) return null;
  return {
    heading: cleanLines[0]!.slice(0, 40),
    lines: cleanLines.slice(1, 5),
    pageCount: 1,
  };
}

export const FileCardPreviewSurface = memo(function FileCardPreviewSurface({
  doc,
  preview,
  isImage,
  metaLabel,
  metaDot,
  sizeBytes,
  resolveAssetUrl,
}: {
  doc: PreviewDocLike;
  preview?: DocCardPreviewData | null;
  isImage: boolean;
  metaLabel: string;
  metaDot: string;
  sizeBytes: number;
  resolveAssetUrl: (url?: string | null) => string;
}) {
  const sizeText = formatBytesShort(sizeBytes);

  // 1. Direct Image files
  const imageSrc = isImage ? resolveAssetUrl(doc.fileUrl) : "";
  if (imageSrc) {
    return (
      <div className="relative h-[136px] w-full overflow-hidden rounded-[15px] bg-[#F5F5F7] transition-shadow duration-200 group-hover:shadow-[0_12px_28px_-10px_rgba(15,23,42,0.14)]">
        <img
          src={imageSrc}
          alt={doc.title}
          loading="lazy"
          className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
        />
      </div>
    );
  }

  // 2. Real PDF first-page canvas preview
  const pdfSrc = doc.kind === "pdf" ? resolveAssetUrl(doc.pdfUrl || doc.fileUrl) : "";
  if (pdfSrc) {
    return (
      <PdfThumbPreview
        url={pdfSrc}
        title={doc.title}
        metaLabel={metaLabel}
        metaDot={metaDot}
        sizeText={sizeText}
      />
    );
  }

  // 3. Code editor miniature dark IDE preview
  const codeLines = useMemo(() => {
    if (doc.kind !== "code") return null;
    if (preview?.kind === "code" && Array.isArray(preview.codeLines) && preview.codeLines.length > 0) {
      return preview.codeLines.slice(0, 6);
    }
    const raw = (doc.content || "").trim();
    if (!raw) return [];
    const parsed = safeParseJson(raw);
    const codeText =
      parsed && typeof parsed.code === "string"
        ? parsed.code
        : parsed && typeof parsed.html === "string"
          ? parsed.html
          : raw;
    return codeText.split(/\r?\n/).slice(0, 6);
  }, [doc.kind, doc.content, preview]);

  if (doc.kind === "code" && codeLines) {
    return (
      <div className="relative flex h-[136px] w-full flex-col overflow-hidden rounded-[15px] bg-[#18181B] p-3 text-left transition-shadow duration-200 group-hover:shadow-[0_12px_28px_-10px_rgba(15,23,42,0.2)]">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#3F3F46]" />
            <span className="h-1.5 w-1.5 rounded-full bg-[#3F3F46]" />
            <span className="h-1.5 w-1.5 rounded-full bg-[#3F3F46]" />
          </div>
          <span className="text-[9.5px] font-semibold tracking-wider text-[#A1A1AA]">CODE</span>
        </div>
        {codeLines.length > 0 ? (
          <div className="flex-1 overflow-hidden font-mono text-[9.5px] leading-[1.55] text-[#D4D4D8]">
            {codeLines.map((line, i) => (
              <div key={i} className="truncate whitespace-pre">
                <span className="mr-2 inline-block w-3 text-right text-[#52525B]">{i + 1}</span>
                <span>{line || " "}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center font-mono text-[10px] text-[#71717A]">
            空白代码文件
          </div>
        )}
      </div>
    );
  }

  // 4. Media Studio asset collage preview
  const mediaPrev = useMemo(() => {
    if (doc.kind !== "media") return null;
    if (preview?.kind === "media") {
      const thumbs = (preview.mediaThumbs ?? [])
        .map((u) => resolveAssetUrl(u))
        .filter(Boolean)
        .slice(0, 3);
      return { thumbs, assetCount: preview.mediaCount ?? thumbs.length };
    }
    return extractMediaPreview(doc.content, resolveAssetUrl);
  }, [doc.kind, doc.content, preview, resolveAssetUrl]);
  if (doc.kind === "media") {
    return (
      <div className="relative flex h-[136px] w-full flex-col justify-between overflow-hidden rounded-[15px] bg-gradient-to-br from-[#FDF2F8] via-[#FAF5FF] to-[#F4F4F5] p-2.5 transition-shadow duration-200 group-hover:shadow-[0_12px_28px_-10px_rgba(15,23,42,0.12)]">
        {mediaPrev && mediaPrev.thumbs.length > 0 ? (
          <div className={`grid h-full w-full gap-1.5 ${mediaPrev.thumbs.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
            {mediaPrev.thumbs.map((src, i) => (
              <div
                key={i}
                className={`overflow-hidden rounded-[9px] bg-white/80 ${mediaPrev.thumbs.length === 3 && i === 0 ? "row-span-2" : ""}`}
              >
                <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex h-full flex-col justify-between rounded-[10px] bg-white/85 p-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold tracking-wider text-[#BE185D]">媒体素材库</span>
              <span className="tp-tabular text-[10px] text-[#A1A1AA]">{mediaPrev?.assetCount ?? 0} 素材</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <div className="h-12 rounded-[7px] bg-[#FCE7F3]" />
              <div className="h-12 rounded-[7px] bg-[#EDE9FE]" />
              <div className="h-12 rounded-[7px] bg-[#F4F4F5]" />
            </div>
          </div>
        )}
        <span
          className="pointer-events-none absolute right-2.5 bottom-2 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold text-white"
          style={{ background: "rgba(190, 24, 93, 0.86)", backdropFilter: "blur(6px)" }}
        >
          媒体{mediaPrev && mediaPrev.assetCount > 0 ? ` · ${mediaPrev.assetCount}` : ""}
        </span>
      </div>
    );
  }

  // 5. Spreadsheet miniature grid preview
  const sheetGrid = useMemo(() => {
    if (doc.kind !== "sheet") return null;
    if (preview?.kind === "sheet") {
      const hasCells = Array.isArray(preview.sheetRows) && preview.sheetRows.some((r) => r.some((c) => Boolean(c?.trim())));
      if (hasCells) {
        return { rows: preview.sheetRows!, sheetCount: preview.sheetCount ?? 1 };
      }
      if (!doc.content) {
        return { rows: [], sheetCount: preview.sheetCount ?? 1 };
      }
    }
    return extractSheetGrid(doc.content);
  }, [doc.kind, doc.content, preview]);

  if (doc.kind === "sheet") {
    const hasRealRows = Boolean(sheetGrid && sheetGrid.rows.some((r) => r.some((c) => Boolean(c?.trim()))));
    return (
      <div className="relative flex h-[136px] w-full items-end justify-center overflow-hidden rounded-[15px] bg-[#F2FBF6] px-3 pt-3 transition-colors duration-200 group-hover:bg-[#E8F8EF]">
        <div
          className="flex h-full w-full flex-col overflow-hidden rounded-t-[10px] bg-white"
          style={{ boxShadow: "0 4px 14px rgba(15, 23, 42, 0.06)" }}
        >
          <div className="flex items-center justify-between border-b border-[#F4F4F5] px-2.5 py-1.5">
            <span className="text-[9.5px] font-semibold tracking-wider text-[#059669]">表格</span>
            <span className="tp-tabular text-[9.5px] text-[#A1A1AA]">
              {sheetGrid && sheetGrid.sheetCount > 0 ? `${sheetGrid.sheetCount} 表` : sizeText}
            </span>
          </div>
          {hasRealRows && sheetGrid ? (
            <div className="grid flex-1 grid-cols-4 divide-x divide-y divide-[#F1F5F9] text-[9px]">
              {sheetGrid.rows.slice(0, 4).flatMap((row, rIdx) =>
                Array.from({ length: 4 }, (_, cIdx) => (
                  <div
                    key={`${rIdx}-${cIdx}`}
                    className={`truncate px-1.5 py-1 ${rIdx === 0 ? "bg-[#F8FAFC] font-semibold text-[#3F3F46]" : "text-[#71717A]"}`}
                  >
                    {row[cIdx] || ""}
                  </div>
                )),
              )}
            </div>
          ) : (
            <div className="relative flex flex-1 flex-col">
              <div className="grid grid-cols-4 divide-x divide-[#F1F5F9] border-b border-[#F1F5F9] bg-[#F8FAFC] text-center text-[8.5px] font-medium text-[#A1A1AA]">
                {["A", "B", "C", "D"].map((col) => (
                  <div key={col} className="py-0.5">
                    {col}
                  </div>
                ))}
              </div>
              <div className="grid flex-1 grid-cols-4 grid-rows-3 divide-x divide-y divide-[#F4F4F5]">
                {Array.from({ length: 12 }, (_, idx) => (
                  <div key={idx} />
                ))}
              </div>
              <div className="pointer-events-none absolute inset-x-0 bottom-2.5 flex justify-center">
                <span className="rounded-full bg-white/90 px-2 py-0.5 text-[9.5px] text-[#A1A1AA]">
                  空白表格
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // 6. Slide / UI Design miniature stage preview
  const slidePrev = useMemo(() => {
    if (doc.kind !== "slide" && doc.kind !== "design") return null;
    if (preview && (preview.kind === "slide" || preview.kind === "design")) {
      return {
        bg: preview.slideBg || "#FFFFFF",
        headline: preview.slideHeadline || "",
        sublines: preview.slideSublines ?? [],
        blocks: [],
        count: preview.slideCount ?? 1,
        countUnit: doc.kind === "design" ? "画板" : "页",
      };
    }
    return extractSlideOrDesignPreview(doc.content);
  }, [doc.kind, doc.content, preview]);
  if (doc.kind === "slide" || doc.kind === "design") {
    const isDarkBg =
      slidePrev?.bg &&
      /^#(?:0|1|2|3)/i.test(slidePrev.bg.trim());
    return (
      <div className="relative flex h-[136px] w-full items-center justify-center overflow-hidden rounded-[15px] bg-[#F4F4F7] p-2.5 transition-colors duration-200 group-hover:bg-[#ECECF2]">
        <div
          className="relative flex h-full w-full flex-col justify-between overflow-hidden rounded-[10px] p-3 transition-transform duration-200 group-hover:scale-[1.015]"
          style={{
            background: slidePrev?.bg || "#FFFFFF",
            color: isDarkBg ? "#FAFAFA" : "#18181B",
            boxShadow: "0 4px 14px rgba(15, 23, 42, 0.08)",
            border: "0.5px solid rgba(15, 23, 42, 0.08)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-[9.5px] font-semibold tracking-wider"
              style={{ color: doc.kind === "design" ? "#4F46E5" : "#D97706" }}
            >
              {doc.kind === "design" ? "UI 画布" : "演示文稿"}
            </span>
            {slidePrev && (
              <span className="tp-tabular text-[9.5px] opacity-60">
                {slidePrev.count} {slidePrev.countUnit}
              </span>
            )}
          </div>
          {slidePrev?.headline ? (
            <div className="my-auto">
              <div className="line-clamp-2 text-[11.5px] font-bold leading-snug">
                {slidePrev.headline}
              </div>
              {slidePrev.sublines[0] && (
                <div className="mt-1 line-clamp-1 text-[9.5px] opacity-65">
                  {slidePrev.sublines[0]}
                </div>
              )}
            </div>
          ) : (
            <div className="my-auto grid grid-cols-3 gap-1.5">
              <div className="col-span-2 h-10 rounded-[6px] bg-black/[0.05]" />
              <div className="h-10 rounded-[6px] bg-indigo-500/15" />
            </div>
          )}
        </div>
      </div>
    );
  }

  // 7. Vector Board miniature SVG canvas preview
  const boardPrev = useMemo(() => {
    if (doc.kind !== "board") return null;
    if (preview?.kind === "board") {
      return {
        boxes: preview.boardBoxes ?? [],
        paths: [],
        itemCount: preview.itemCount ?? 0,
      };
    }
    return extractBoardSvgPreview(doc.content);
  }, [doc.kind, doc.content, preview]);
  if (doc.kind === "board") {
    return (
      <div
        className="relative flex h-[136px] w-full items-center justify-center overflow-hidden rounded-[15px] bg-[#FAFAFB] p-2 transition-shadow duration-200 group-hover:shadow-[0_10px_24px_-10px_rgba(15,23,42,0.12)]"
        style={{
          backgroundImage: "radial-gradient(circle at 1px 1px, rgba(15, 23, 42, 0.08) 1px, transparent 0)",
          backgroundSize: "14px 14px",
        }}
      >
        {boardPrev && (boardPrev.boxes.length > 0 || boardPrev.paths.length > 0) ? (
          <svg viewBox="0 0 200 110" className="h-full w-full">
            {boardPrev.boxes.map((b, i) => (
              <rect
                key={i}
                x={b.x}
                y={b.y}
                width={b.w}
                height={b.h}
                rx={Math.min(b.rx, b.h / 2)}
                fill={b.fill}
                stroke={b.stroke}
                strokeWidth="1.4"
                opacity="0.92"
              />
            ))}
          </svg>
        ) : (
          <svg viewBox="0 0 200 110" className="h-full w-full opacity-75">
            <rect x="24" y="24" width="56" height="32" rx="8" fill="#FFFFFF" stroke="#18181B" strokeWidth="1.4" />
            <circle cx="144" cy="40" r="18" fill="#ECFDF5" stroke="#059669" strokeWidth="1.4" />
            <path d="M 80 40 C 102 40, 104 40, 126 40" fill="none" stroke="#71717A" strokeWidth="1.3" strokeDasharray="3 3" />
            <rect x="74" y="72" width="64" height="22" rx="6" fill="#FFFFFF" stroke="#71717A" strokeWidth="1.2" />
          </svg>
        )}
        <span
          className="pointer-events-none absolute right-2.5 bottom-2 rounded-full bg-white/90 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#059669]"
          style={{ border: "0.5px solid rgba(5, 150, 105, 0.2)" }}
        >
          画板{boardPrev ? ` · ${boardPrev.itemCount}` : ""}
        </span>
      </div>
    );
  }

  // 8. Rich Document / Unified Doc / PDF Template miniature editorial paper preview
  const docPrev = useMemo(() => {
    if (preview && (preview.heading || (preview.lines && preview.lines.length > 0))) {
      return {
        heading: preview.heading ?? "",
        lines: preview.lines ?? [],
        pageCount: preview.pageCount ?? 1,
      };
    }
    return extractRichDocPreview(doc.content);
  }, [doc.content, preview]);
  return (
    <div className="relative flex h-[136px] w-full items-end justify-center overflow-hidden rounded-[15px] bg-[#F6F6F8] px-3.5 pt-3 transition-colors duration-200 group-hover:bg-[#F0F1F4]">
      <div
        className="flex h-full w-full flex-col justify-between rounded-t-[10px] bg-white p-3 transition-transform duration-200 group-hover:-translate-y-0.5"
        style={{ boxShadow: "0 4px 16px rgba(15, 23, 42, 0.06)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: metaDot }} />
            <span className="text-[10px] font-semibold tracking-wider text-[#71717A]">{metaLabel}</span>
          </div>
          <span className="tp-tabular text-[10px] text-[#A1A1AA]">
            {docPrev && docPrev.pageCount > 1 ? `${docPrev.pageCount} 页` : sizeText}
          </span>
        </div>

        {docPrev && (docPrev.heading || docPrev.lines.length > 0) ? (
          <div className="mt-1.5 flex-1 overflow-hidden">
            {docPrev.heading && (
              <div className="truncate text-[11px] font-semibold text-[#18181B]">
                {docPrev.heading}
              </div>
            )}
            {docPrev.lines.length > 0 && (
              <p className="m-0 mt-1 line-clamp-3 text-[10px] leading-[1.5] text-[#71717A]">
                {docPrev.lines.join(" ")}
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 pb-1.5">
            <div className="h-1.5 w-4/5 rounded-full bg-[#ECECEF]" />
            <div className="h-1.5 w-full rounded-full bg-[#F4F4F5]" />
            <div className="h-1.5 w-3/5 rounded-full bg-[#F4F4F5]" />
          </div>
        )}
      </div>
    </div>
  );
});
