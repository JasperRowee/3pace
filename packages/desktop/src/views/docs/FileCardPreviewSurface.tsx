import { memo, useState } from "react";
import type { DocItem } from "@3pace/shared";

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

export type PreviewDocLike = DocItem;

function formatBytesShort(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Quick Look serves the first page as an image. Do not load a PDF renderer for thumbnails.
function pdfThumbnail(url: string) {
  const path = url.match(/^(?:https?:\/\/[^/]+)?\/api\/attachments\/[^/?#]+/)?.[0];
  return path ? path + "/thumb" : "";
}

// Structured previews come from /api/docs/previews. Never parse a full scene, board,
// or workbook just to draw a small card. A local text fallback is deliberately bounded.
function snippet(content?: string | null) {
  const sample = (content ?? "").slice(0, 1024).trim();
  if (!sample || sample.startsWith("{") || sample.startsWith("[")) return [];
  return sample.split(/\r?\n/, 6).map((line) => line.replace(/^[#>*\-\s]+/, "").trim()).filter(Boolean);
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

  const [brokenImage, setBrokenImage] = useState("");
  const pdf = doc.kind === "pdf" || doc.fileMime === "application/pdf";
  const src = pdf ? pdfThumbnail(resolveAssetUrl(doc.pdfUrl || doc.fileUrl)) :
    isImage ? resolveAssetUrl(doc.fileUrl) : "";
  if (src && brokenImage !== src) {
    return (
      <div className={`relative h-[136px] w-full overflow-hidden rounded-[15px] bg-[var(--bg-card)] ${pdf ? "px-3 pt-2.5" : ""}`}>
        <img
          src={src}
          onError={() => setBrokenImage(src)}
          alt={doc.title}
          loading="lazy"
          decoding="async"
          draggable={false}
          className={`h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03] ${pdf
            ? "rounded-t-[8px] object-top shadow-[var(--shadow-float)]"
            : "rounded-[15px] ring-1 ring-inset ring-[var(--edge-hairline)]"}`}
        />
        {pdf && <span className="absolute right-2.5 bottom-2 rounded-full bg-[var(--status-danger)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--accent-ink)]">PDF</span>}
      </div>
    );
  }

  // Code preview
  if (doc.kind === "code") {
    const codeLines = preview?.codeLines?.slice(0, 6) ?? snippet(doc.content);
    return (
      <div className="relative flex h-[136px] w-full flex-col overflow-hidden rounded-[15px] bg-[var(--bg-panel)] p-3 text-left transition-shadow duration-200 group-hover:shadow-[0_12px_28px_-10px_rgba(15,23,42,0.2)]">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--ink-secondary)]" />
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--ink-secondary)]" />
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--ink-secondary)]" />
          </div>
          <span className="text-[9.5px] font-semibold tracking-wider text-[var(--ink-tertiary)]">CODE</span>
        </div>
        {codeLines.length > 0 ? (
          <div className="flex-1 overflow-hidden font-mono text-[9.5px] leading-[1.55] text-[var(--ink-muted)]">
            {codeLines.map((line, i) => (
              <div key={i} className="truncate whitespace-pre">
                <span className="mr-2 inline-block w-3 text-right text-[var(--ink-secondary)]">{i + 1}</span>
                <span>{line || " "}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center font-mono text-[10px] text-[var(--ink-tertiary)]">
            {preview ? "空白代码文件" : doc.title}
          </div>
        )}
      </div>
    );
  }

  // Media collage
  if (doc.kind === "media") {
    const thumbs = (preview?.mediaThumbs ?? []).slice(0, 3).map(resolveAssetUrl).filter(Boolean);
    const assetCount = preview?.mediaCount ?? thumbs.length;
    return (
      <div className="relative flex h-[136px] w-full flex-col justify-between overflow-hidden rounded-[15px] bg-gradient-to-br from-[var(--bg-subtle)] to-[var(--bg-card)] p-2.5 transition-shadow duration-200 group-hover:shadow-[0_12px_28px_-10px_rgba(15,23,42,0.12)]">
        {thumbs.length > 0 ? (
          <div className={`grid h-full w-full gap-1.5 ${thumbs.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
            {thumbs.map((src, i) => (
              <div
                key={i}
                className={`overflow-hidden rounded-[9px] bg-[var(--bg-elevated)]/80 ${thumbs.length === 3 && i === 0 ? "row-span-2" : ""}`}
              >
                <img src={src} alt="" loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex h-full flex-col justify-between rounded-[10px] bg-[var(--bg-elevated)]/85 p-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold tracking-wider text-[#BE185D]">媒体素材库</span>
              <span className="tp-tabular text-[10px] text-[var(--ink-tertiary)]">{assetCount} 素材</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <div className="h-12 rounded-[7px] bg-[var(--bg-card)]" />
              <div className="h-12 rounded-[7px] bg-[var(--bg-subtle)]" />
              <div className="h-12 rounded-[7px] bg-[var(--bg-card)]" />
            </div>
          </div>
        )}
        <span
          className="pointer-events-none absolute right-2.5 bottom-2 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--accent-ink)]"
          style={{ background: "rgba(190, 24, 93, 0.86)", backdropFilter: "blur(6px)" }}
        >
          媒体{assetCount > 0 ? ` · ${assetCount}` : ""}
        </span>
      </div>
    );
  }

  // Spreadsheet
  if (doc.kind === "sheet") {
    const rows = preview?.sheetRows ?? doc.sheets?.[0]?.rows?.slice(0, 4)
      .map((row) => row.slice(0, 4).map((cell) => String(cell?.raw ?? "").slice(0, 24))) ?? [];
    const sheetCount = preview?.sheetCount ?? doc.sheets?.length ?? 1;
    const hasRealRows = rows.some((row) => row.some((cell) => String(cell ?? "").trim()));
    return (
      <div className="relative flex h-[136px] w-full items-end justify-center overflow-hidden rounded-[15px] bg-[color-mix(in_srgb,var(--status-online)_6%,var(--bg-canvas))] px-3 pt-3 transition-colors duration-200 group-hover:bg-[var(--bg-hover)]">
        <div
          className="flex h-full w-full flex-col overflow-hidden rounded-t-[10px] bg-[var(--bg-elevated)]"
          style={{ boxShadow: "0 4px 14px rgba(15, 23, 42, 0.06)" }}
        >
          <div className="flex items-center justify-between border-b border-[var(--edge-hairline)] px-2.5 py-1.5">
            <span className="text-[9.5px] font-semibold tracking-wider text-[#059669]">表格</span>
            <span className="tp-tabular text-[9.5px] text-[var(--ink-tertiary)]">
              {sheetCount > 0 ? `${sheetCount} 表` : sizeText}
            </span>
          </div>
          {hasRealRows ? (
            <div className="grid flex-1 grid-cols-4 divide-x divide-y divide-[var(--edge-hairline)] text-[9px]">
              {rows.slice(0, 4).flatMap((row, rIdx) =>
                Array.from({ length: 4 }, (_, cIdx) => (
                  <div
                    key={`${rIdx}-${cIdx}`}
                    className={`truncate px-1.5 py-1 ${rIdx === 0 ? "bg-[var(--bg-panel)] font-semibold text-[var(--ink-secondary)]" : "text-[var(--ink-tertiary)]"}`}
                  >
                    {row[cIdx] || ""}
                  </div>
                )),
              )}
            </div>
          ) : (
            <div className="relative flex flex-1 flex-col">
              <div className="grid grid-cols-4 divide-x divide-[var(--edge-hairline)] border-b border-[var(--edge-hairline)] bg-[var(--bg-panel)] text-center text-[8.5px] font-medium text-[var(--ink-tertiary)]">
                {["A", "B", "C", "D"].map((col) => (
                  <div key={col} className="py-0.5">
                    {col}
                  </div>
                ))}
              </div>
              <div className="grid flex-1 grid-cols-4 grid-rows-3 divide-x divide-y divide-[var(--bg-card)]">
                {Array.from({ length: 12 }, (_, idx) => (
                  <div key={idx} />
                ))}
              </div>
              <div className="pointer-events-none absolute inset-x-0 bottom-2.5 flex justify-center">
                <span className="rounded-full bg-[var(--bg-elevated)]/90 px-2 py-0.5 text-[9.5px] text-[var(--ink-tertiary)]">
                  {preview || doc.sheets?.length ? "空白表格" : doc.title}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Slide or design
  if (doc.kind === "slide" || doc.kind === "design") {
    const slidePrev = {
      bg: preview?.slideBg,
      headline: preview?.slideHeadline,
      sublines: preview?.slideSublines ?? [],
      count: preview?.slideCount ?? doc.slides?.length ?? 1,
      countUnit: doc.kind === "design" ? "画板" : "页",
    };
    const isDarkBg =
      slidePrev.bg &&
      /^#(?:0|1|2|3)/i.test(slidePrev.bg.trim());
    return (
      <div className="relative flex h-[136px] w-full items-center justify-center overflow-hidden rounded-[15px] bg-[var(--bg-card)] p-2.5 transition-colors duration-200 group-hover:bg-[var(--bg-active)]">
        <div
          className="relative flex h-full w-full flex-col justify-between overflow-hidden rounded-[10px] p-3 transition-transform duration-200 group-hover:scale-[1.015]"
          style={{
            backgroundColor: slidePrev.bg || "var(--bg-elevated)",
            color: slidePrev.bg ? (isDarkBg ? "white" : "black") : "var(--ink-primary)",
            boxShadow: "0 4px 14px rgba(15, 23, 42, 0.08)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-[9.5px] font-semibold tracking-wider"
              style={{ color: doc.kind === "design" ? "#4F46E5" : "#D97706" }}
            >
              {doc.kind === "design" ? "UI 画布" : "演示文稿"}
            </span>
            <span className="tp-tabular text-[9.5px] opacity-60">
              {slidePrev.count} {slidePrev.countUnit}
            </span>
          </div>
          {slidePrev.headline ? (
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
              <div className="col-span-2 h-10 rounded-[6px] bg-[var(--bg-hover)]" />
              <div className="h-10 rounded-[6px] bg-indigo-500/15" />
            </div>
          )}
        </div>
      </div>
    );
  }

  // Board
  if (doc.kind === "board") {
    const boardPrev = { boxes: preview?.boardBoxes?.slice(0, 32) ?? [], itemCount: preview?.itemCount ?? doc.boardNodes?.length ?? 0 };
    return (
      <div
        className="relative flex h-[136px] w-full items-center justify-center overflow-hidden rounded-[15px] bg-[var(--bg-card)] p-2 transition-shadow duration-200 group-hover:shadow-[0_10px_24px_-10px_rgba(15,23,42,0.12)]"
        style={{
          backgroundImage: "radial-gradient(circle at 1px 1px, rgba(15, 23, 42, 0.08) 1px, transparent 0)",
          backgroundSize: "14px 14px",
        }}
      >
        {boardPrev.boxes.length > 0 ? (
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
            <rect x="24" y="24" width="56" height="32" rx="8" fill="var(--bg-elevated)" stroke="var(--ink-primary)" strokeWidth="1.4" />
            <circle cx="144" cy="40" r="18" fill="var(--diff-add-bg)" stroke="#059669" strokeWidth="1.4" />
            <path d="M 80 40 C 102 40, 104 40, 126 40" fill="none" stroke="var(--ink-tertiary)" strokeWidth="1.3" strokeDasharray="3 3" />
            <rect x="74" y="72" width="64" height="22" rx="6" fill="var(--bg-elevated)" stroke="var(--ink-tertiary)" strokeWidth="1.2" />
          </svg>
        )}
        <span
          className="pointer-events-none absolute right-2.5 bottom-2 rounded-full bg-[var(--bg-elevated)]/90 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#059669]"
          style={{ border: "0.5px solid rgba(5, 150, 105, 0.2)" }}
        >
          画板{boardPrev ? ` · ${boardPrev.itemCount}` : ""}
        </span>
      </div>
    );
  }

  // Documents and file fallback
  const [heading, ...lines] = preview ? [] : snippet(doc.content);
  const docPrev = {
    heading: preview?.heading ?? heading,
    lines: preview?.lines?.slice(0, 4) ?? lines,
    pageCount: preview?.pageCount ?? 1,
  };
  return (
    <div className="relative flex h-[136px] w-full items-end justify-center overflow-hidden rounded-[15px] bg-[var(--bg-card)] px-3.5 pt-3 transition-colors duration-200 group-hover:bg-[var(--bg-active)]">
      <div
        className="flex h-full w-full flex-col justify-between rounded-t-[10px] bg-[var(--bg-elevated)] p-3 transition-transform duration-200 group-hover:-translate-y-0.5"
        style={{ boxShadow: "0 4px 16px rgba(15, 23, 42, 0.06)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: metaDot }} />
            <span className="text-[10px] font-semibold tracking-wider text-[var(--ink-tertiary)]">{metaLabel}</span>
          </div>
          <span className="tp-tabular text-[10px] text-[var(--ink-tertiary)]">
            {docPrev.pageCount > 1 ? `${docPrev.pageCount} 页` : sizeText}
          </span>
        </div>

        {docPrev.heading || docPrev.lines.length > 0 ? (
          <div className="mt-1.5 flex-1 overflow-hidden">
            {docPrev.heading && (
              <div className="truncate text-[11px] font-semibold text-[var(--ink-primary)]">
                {docPrev.heading}
              </div>
            )}
            {docPrev.lines.length > 0 && (
              <p className="m-0 mt-1 line-clamp-3 text-[10px] leading-[1.5] text-[var(--ink-tertiary)]">
                {docPrev.lines.join(" ")}
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 pb-1.5">
            <div className="h-1.5 w-4/5 rounded-full bg-[var(--bg-raised)]" />
            <div className="h-1.5 w-full rounded-full bg-[var(--bg-card)]" />
            <div className="h-1.5 w-3/5 rounded-full bg-[var(--bg-card)]" />
          </div>
        )}
      </div>
    </div>
  );
});
