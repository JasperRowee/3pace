import { describe, expect, it } from "vitest";
import {
  ANNOTATION_TONE_VAR,
  MAX_ANNOTATIONS,
  MAX_ANNOTATION_BYTES,
  addAnnotation,
  annotationsOnPage,
  emptyAnnotationDoc,
  isSafeStampSrc,
  parseAnnotationDoc,
  removeAnnotation,
  serializeAnnotationDoc,
  simplifyStroke,
  toPdfPoint,
  toViewportPoint,
  type PdfAnnotation,
} from "./pdfAnnotations.ts";

const hl = (id: string, page = 1): PdfAnnotation => ({
  id,
  page,
  type: "highlight",
  rects: [[10, 20, 110, 32]],
  tone: "neutral",
  author: "me",
  createdAt: 1,
});

describe("pdfAnnotations schema v1", () => {
  it("round-trips through the doc content string", () => {
    const doc = addAnnotation(emptyAnnotationDoc(), hl("a1"));
    expect(doc.ok).toBe(true);
    if (!doc.ok) return;
    const text = serializeAnnotationDoc(doc.doc);
    const back = parseAnnotationDoc(text);
    expect(back.writable).toBe(true);
    expect(back.doc.items).toEqual(doc.doc.items);
    expect(JSON.parse(text)).toMatchObject({ v: 1, kind: "pdf-annotations" });
  });

  it("treats empty content as an empty writable set", () => {
    for (const raw of ["", "   ", undefined, null]) {
      const r = parseAnnotationDoc(raw);
      expect(r.writable).toBe(true);
      expect(r.doc.items).toEqual([]);
    }
  });

  it("never clobbers foreign / corrupt / future content: becomes read-only", () => {
    for (const raw of ["随手笔记，不是 JSON", "{broken", JSON.stringify({ v: 2, kind: "pdf-annotations", items: [] }), JSON.stringify({ hello: 1 })]) {
      const r = parseAnnotationDoc(raw);
      expect(r.writable).toBe(false);
      expect(r.doc.items).toEqual([]);
    }
  });

  it("drops malformed items instead of throwing", () => {
    const raw = JSON.stringify({
      v: 1,
      kind: "pdf-annotations",
      items: [hl("ok"), { id: "bad", page: -1, type: "highlight", rects: [] }, { id: "x", type: "evil" }, null],
    });
    const r = parseAnnotationDoc(raw);
    expect(r.writable).toBe(true);
    expect(r.doc.items.map((a) => a.id)).toEqual(["ok"]);
  });

  it("enforces count and size limits", () => {
    expect(MAX_ANNOTATIONS).toBe(5000);
    expect(MAX_ANNOTATION_BYTES).toBe(2 * 1024 * 1024);
    let doc = emptyAnnotationDoc();
    doc = { ...doc, items: Array.from({ length: MAX_ANNOTATIONS }, (_, i) => hl(`a${i}`)) };
    const over = addAnnotation(doc, hl("one-too-many"));
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.reason).toBe("too_many");
    const big: PdfAnnotation = { ...hl("big"), note: "x".repeat(MAX_ANNOTATION_BYTES) };
    const tooBig = addAnnotation(emptyAnnotationDoc(), big);
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.reason).toBe("too_large");
  });

  it("removes and filters by page", () => {
    const a = addAnnotation(emptyAnnotationDoc(), hl("a", 1));
    if (!a.ok) throw new Error("add");
    const b = addAnnotation(a.doc, hl("b", 3));
    if (!b.ok) throw new Error("add");
    expect(annotationsOnPage(b.doc, 3).map((x) => x.id)).toEqual(["b"]);
    expect(removeAnnotation(b.doc, "a").items.map((x) => x.id)).toEqual(["b"]);
  });

  it("maps tones to design tokens, never hex", () => {
    for (const v of Object.values(ANNOTATION_TONE_VAR)) {
      expect(v).toMatch(/^var\(--[a-z-]+\)$/);
    }
  });

  it("only accepts attachment urls or small raster data urls as stamps", () => {
    expect(isSafeStampSrc("/api/attachments/att_1/seal.png")).toBe(true);
    expect(isSafeStampSrc("data:image/png;base64,AAAA")).toBe(true);
    expect(isSafeStampSrc("data:image/svg+xml;base64,AAAA")).toBe(false);
    expect(isSafeStampSrc("javascript:alert(1)")).toBe(false);
    expect(isSafeStampSrc("https://evil.example/x.png")).toBe(false);
    expect(isSafeStampSrc("/api/attachments/../../etc/passwd")).toBe(false);
    expect(isSafeStampSrc(`data:image/png;base64,${"A".repeat(600 * 1024)}`)).toBe(false);
  });
});

describe("pdf user space <-> viewport", () => {
  const page = { width: 600, height: 800 };
  for (const rotation of [0, 90, 180, 270] as const) {
    it(`is invertible at rotation ${rotation}`, () => {
      const vp = { ...page, rotation, scale: 1.5 };
      for (const p of [[0, 0], [600, 800], [123.5, 456.25]] as [number, number][]) {
        const v = toViewportPoint(p, vp);
        const back = toPdfPoint(v, vp);
        expect(back[0]).toBeCloseTo(p[0], 6);
        expect(back[1]).toBeCloseTo(p[1], 6);
        const [vw, vh] = rotation % 180 === 0 ? [600 * 1.5, 800 * 1.5] : [800 * 1.5, 600 * 1.5];
        expect(v[0]).toBeGreaterThanOrEqual(-1e-9);
        expect(v[0]).toBeLessThanOrEqual(vw + 1e-9);
        expect(v[1]).toBeGreaterThanOrEqual(-1e-9);
        expect(v[1]).toBeLessThanOrEqual(vh + 1e-9);
      }
    });
  }

  it("puts PDF origin (bottom-left) at the viewport bottom-left when unrotated", () => {
    expect(toViewportPoint([0, 0], { ...page, rotation: 0, scale: 1 })).toEqual([0, 800]);
  });

  it("simplifies ink strokes without losing endpoints", () => {
    const pts: [number, number][] = Array.from({ length: 200 }, (_, i) => [i, i % 2 === 0 ? 0 : 0.01]);
    const out = simplifyStroke(pts, 0.5);
    expect(out.length).toBeLessThan(10);
    expect(out[0]).toEqual([0, 0]);
    expect(out[out.length - 1]).toEqual(pts[pts.length - 1]);
  });
});
