/**
 * Pure layout math for the virtualised PDF page list (no DOM, no pdf.js).
 * Sizes are PDF points at scale 1 (already rotation-applied, i.e. viewport width/height).
 */

export interface PageSize {
  width: number;
  height: number;
}

export interface PageLayout {
  /** Top offset (px) of each page inside the scroll content */
  offsets: number[];
  /** Rendered height (px) of each page */
  heights: number[];
  /** Rendered width (px) of each page */
  widths: number[];
  /** Total scroll height */
  total: number;
}

/** Vertical gap between pages (and above the first / below the last). */
export const PAGE_GAP = 16;
/** iOS Safari / WKWebView hard limit for a canvas backing store (4096 × 4096). */
export const MAX_CANVAS_PIXELS = 16_777_216;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;

export function computePageOffsets(sizes: readonly PageSize[], scale: number, gap = PAGE_GAP): PageLayout {
  const offsets: number[] = [];
  const heights: number[] = [];
  const widths: number[] = [];
  let y = gap;
  for (const s of sizes) {
    offsets.push(y);
    const h = s.height * scale;
    heights.push(h);
    widths.push(s.width * scale);
    y += h + gap;
  }
  return { offsets, heights, widths, total: y };
}

/** Index of the page whose box contains `y` (or the closest page before it). */
export function pageIndexAtOffset(layout: PageLayout, y: number): number {
  const { offsets } = layout;
  if (offsets.length === 0) return 0;
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Pages intersecting [scrollTop, scrollTop + viewportHeight], widened by `overscan` pages on each side. */
export function visiblePageRange(
  layout: PageLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = 2,
): { first: number; last: number } {
  const n = layout.offsets.length;
  if (n === 0) return { first: 0, last: -1 };
  const top = Math.max(0, scrollTop);
  const firstVisible = pageIndexAtOffset(layout, top);
  // A page whose bottom edge is above the viewport top is not visible.
  const fv =
    layout.offsets[firstVisible]! + layout.heights[firstVisible]! < top && firstVisible < n - 1 ? firstVisible + 1 : firstVisible;
  const lastVisible = pageIndexAtOffset(layout, top + Math.max(0, viewportHeight));
  return { first: Math.max(0, fv - overscan), last: Math.min(n - 1, lastVisible + overscan) };
}

/** Scroll position that puts `ratio` (0..1) of page `index` at the viewport top — used to keep the anchor page on zoom. */
export function scrollTopForPage(layout: PageLayout, index: number, ratio = 0): number {
  const i = Math.max(0, Math.min(layout.offsets.length - 1, index));
  const off = layout.offsets[i] ?? 0;
  const h = layout.heights[i] ?? 0;
  return off + h * Math.max(0, Math.min(1, ratio));
}

/**
 * Backing-store scale for a page canvas: css scale × device pixel ratio, capped by `maxDpr` and by the
 * MAX_CANVAS_PIXELS area budget (downsampled proportionally).
 */
export function outputScaleFor(
  size: PageSize,
  cssScale: number,
  dpr: number,
  opts: { maxDpr?: number; maxPixels?: number } = {},
): number {
  const maxDpr = opts.maxDpr ?? 2;
  const maxPixels = opts.maxPixels ?? MAX_CANVAS_PIXELS;
  const ratio = Math.max(1, Math.min(Number.isFinite(dpr) ? dpr : 1, maxDpr));
  const w = size.width * cssScale;
  const h = size.height * cssScale;
  const area = w * ratio * (h * ratio);
  if (area <= maxPixels || w <= 0 || h <= 0) return ratio;
  return Math.sqrt(maxPixels / (w * h));
}

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
}

/** Scale that makes a page of `pageWidth` points fill `containerWidth` minus horizontal `padding` on each side. */
export function fitWidthScale(pageWidth: number, containerWidth: number, padding = 24): number {
  if (pageWidth <= 0 || containerWidth <= 0) return 1;
  return clampZoom((containerWidth - padding * 2) / pageWidth);
}
