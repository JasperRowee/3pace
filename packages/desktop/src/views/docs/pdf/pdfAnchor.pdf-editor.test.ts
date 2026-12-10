import { EDITOR_CAPSULE_EXCERPT_MAX, toLegacyCapsule } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { askExcerptSource, buildPdfAskPrompt, buildPdfCapsule, formatPageLabel, parsePageCitations, parsePageRangeInput } from "./pdfAnchor.ts";

describe("pdfAnchor", () => {
  it("labels single pages and ranges", () => {
    expect(formatPageLabel(3, 3)).toBe("P3");
    expect(formatPageLabel(3, 5)).toBe("P3–5");
    expect(formatPageLabel(5, 3)).toBe("P3–5");
  });

  it("builds an EditorSelectionCapsule for a cross-page selection", () => {
    const c = buildPdfCapsule({
      docId: "doc_pdf",
      title: "合同",
      fileName: "contract.pdf",
      baseVersionId: "ver_9",
      pageStart: 3,
      pageEnd: 5,
      text: "甲方".repeat(5000),
    });
    expect(c).toMatchObject({
      v: 1,
      editorKind: "file",
      targetId: "doc_pdf",
      source: "doc",
      title: "合同",
      baseVersionId: "ver_9",
      label: "P3–5",
      anchor: { kind: "file", relativePath: "contract.pdf#page=3-5", lineStart: 3, lineEnd: 5 },
    });
    expect(c.excerpt.length).toBeLessThanOrEqual(EDITOR_CAPSULE_EXCERPT_MAX);
    expect(toLegacyCapsule(c)).toEqual({ targetKind: "doc", targetId: "doc_pdf", title: "合同", selectionLabel: "P3–5", editor: expect.objectContaining({ targetId: "doc_pdf" }) });
  });

  it("parses [P3] / [P3-5] / [P3–5] citations from AI answers", () => {
    const cites = parsePageCitations("见 [P3]，另参考 [P10-12] 与 [p7–8]；[P0] 与 [Px] 无效。");
    expect(cites.map((c) => [c.page, c.pageEnd])).toEqual([
      [3, 3],
      [10, 12],
      [7, 8],
    ]);
    expect(cites[0]!.raw).toBe("[P3]");
  });

  it("parses a page-range input and clamps to the document", () => {
    expect(parsePageRangeInput("3-5", 10)).toEqual({ start: 3, end: 5 });
    expect(parsePageRangeInput(" 8 ", 10)).toEqual({ start: 8, end: 8 });
    expect(parsePageRangeInput("9-40", 10)).toEqual({ start: 9, end: 10 });
    expect(parsePageRangeInput("abc", 10)).toBeNull();
    expect(parsePageRangeInput("0", 10)).toBeNull();
  });

  it("builds a page-cited question prompt WITHOUT the excerpt", () => {
    const p = buildPdfAskPrompt({ label: "P3–5", question: "付款期限多久？" });
    expect(p).toContain("P3–5");
    // Track 7 #3: the excerpt is never copied into the message body (only the authorized capsule carries it).
    expect(p).not.toContain("付款期限为 30 日");
    expect(p).not.toContain(">");
    expect(p).toContain("[P页码]");
    expect(p).toContain("付款期限多久？");
  });

  it("a box selection is the excerpt only for the exact range it was taken from", () => {
    const sel = { text: "选中", start: 2, end: 3 };
    expect(askExcerptSource(sel, { start: 2, end: 3 })).toBe("selection");
    expect(askExcerptSource(sel, { start: 2, end: 2 })).toBe("pages");
    expect(askExcerptSource(sel, { start: 7, end: 7 })).toBe("pages");
    expect(askExcerptSource(null, { start: 2, end: 3 })).toBe("pages");
    expect(askExcerptSource({ text: "  ", start: 2, end: 3 }, { start: 2, end: 3 })).toBe("pages");
  });
});
