import { describe, expect, it } from "vitest";
import {
  MAX_CANVAS_PIXELS,
  PAGE_GAP,
  clampZoom,
  computePageOffsets,
  fitWidthScale,
  outputScaleFor,
  pageIndexAtOffset,
  scrollTopForPage,
  visiblePageRange,
} from "./pdfLayout.ts";

const A4 = { width: 595, height: 842 };
const sizes = Array.from({ length: 50 }, () => A4);

describe("pdfLayout", () => {
  it("lays out every page (not just the first) with gaps", () => {
    const { offsets, heights, total } = computePageOffsets(sizes, 1);
    expect(offsets).toHaveLength(50);
    expect(offsets[0]).toBe(PAGE_GAP);
    expect(offsets[1]).toBe(PAGE_GAP + 842 + PAGE_GAP);
    expect(heights[49]).toBe(842);
    expect(total).toBe(PAGE_GAP + 50 * (842 + PAGE_GAP));
  });

  it("computes the visible window with overscan and clamps to the document", () => {
    const layout = computePageOffsets(sizes, 1);
    const top = layout.offsets[30]!;
    const r = visiblePageRange(layout, top, 900, 2);
    expect(r.first).toBe(28);
    expect(r.last).toBeLessThanOrEqual(33);
    expect(r.last).toBeGreaterThanOrEqual(31);
    expect(visiblePageRange(layout, 0, 900, 2).first).toBe(0);
    const end = visiblePageRange(layout, layout.total, 900, 2);
    expect(end.last).toBe(49);
  });

  it("maps a scroll offset back to a page and keeps the anchor page after zoom", () => {
    const l1 = computePageOffsets(sizes, 1);
    const y = l1.offsets[12]! + 842 * 0.5;
    const page = pageIndexAtOffset(l1, y);
    expect(page).toBe(12);
    const l2 = computePageOffsets(sizes, 2);
    const nextTop = scrollTopForPage(l2, 12, 0.5);
    expect(pageIndexAtOffset(l2, nextTop)).toBe(12);
    expect(nextTop).toBeCloseTo(l2.offsets[12]! + 842 * 2 * 0.5, 5);
  });

  it("caps the canvas backing store to MAX_CANVAS_PIXELS (iOS limit) by downsampling", () => {
    expect(MAX_CANVAS_PIXELS).toBe(16_777_216);
    expect(outputScaleFor(A4, 1, 2)).toBe(2);
    const huge = { width: 5000, height: 5000 };
    const s = outputScaleFor(huge, 1, 2);
    expect(5000 * s * 5000 * s).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(s).toBeLessThan(2);
    // dpr cap
    expect(outputScaleFor(A4, 1, 3, { maxDpr: 2 })).toBe(2);
  });

  it("clamps zoom and computes fit-width", () => {
    expect(clampZoom(10)).toBe(4);
    expect(clampZoom(0.01)).toBe(0.25);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(fitWidthScale(595, 595 + 48, 24)).toBeCloseTo(1, 5);
  });
});
