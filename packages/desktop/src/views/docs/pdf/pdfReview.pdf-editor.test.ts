import { describe, expect, it } from "vitest";
import { diffLines, type InlineDiffHunk } from "@3pace/shared";
import { addAnnotation, emptyAnnotationDoc, parseAnnotationDoc, serializeAnnotationDoc, type PdfAnnotation } from "./pdfAnnotations.ts";
import { describeAnnotationHunk, describeFieldHunk, latestCitedReply } from "./pdfReview.ts";

const hl = (id: string, page: number): PdfAnnotation =>
  ({ id, page, type: "highlight", rects: [[10, 10, 100, 20]], tone: "neutral", createdAt: 1, author: "me" }) as PdfAnnotation;

function docWith(items: PdfAnnotation[]): string {
  let d = emptyAnnotationDoc();
  for (const a of items) {
    const r = addAnnotation(d, a);
    if (r.ok) d = r.doc;
  }
  return serializeAnnotationDoc(d);
}

describe("line-stable annotation serialization (one annotation per line → one Vault hunk per annotation)", () => {
  it("round-trips and keeps the doc parseable", () => {
    const text = docWith([hl("a", 1), hl("b", 2)]);
    expect(parseAnnotationDoc(text)).toMatchObject({ writable: true, doc: { items: [{ id: "a" }, { id: "b" }] } });
    expect(text.split("\n").filter((l) => l.includes('"id"'))).toHaveLength(2);
    expect(parseAnnotationDoc(docWith([]))).toMatchObject({ writable: true, doc: { items: [] } });
  });

  it("AI adding, removing or changing one annotation produces exactly one hunk describing it", () => {
    const base = docWith([hl("a", 1), hl("b", 2)]);
    const added = diffLines(base, docWith([hl("a", 1), hl("b", 2), hl("c", 5)]), "r1");
    expect(added).toHaveLength(1);
    expect(describeAnnotationHunk(added[0]!)).toMatchObject({ action: "add", page: 5, items: [{ id: "c", type: "highlight", page: 5 }] });

    const removedFirst = diffLines(base, docWith([hl("b", 2)]), "r2");
    expect(removedFirst).toHaveLength(1);
    expect(describeAnnotationHunk(removedFirst[0]!)).toMatchObject({ action: "remove", page: 1 });

    const changed = diffLines(base, docWith([hl("a", 1), { ...hl("b", 2), note: "核对金额" } as PdfAnnotation]), "r3");
    expect(changed).toHaveLength(1);
    expect(describeAnnotationHunk(changed[0]!)).toMatchObject({ action: "change", page: 2, label: expect.stringContaining("核对金额") });
  });

  it("non-annotation lines are not described (falls back to the generic gutter)", () => {
    const h = { before: "", after: "plain text", anchor: { kind: "text" } } as unknown as InlineDiffHunk;
    expect(describeAnnotationHunk(h)).toBeNull();
  });
});

describe("template field hunks", () => {
  it("maps a pretty-printed template JSON hunk to field-level before/after", () => {
    const before = JSON.stringify({ version: 1, mode: "custom_html", layout: { v: 1, variables: { 客户: "ACME", 金额: "100" } } }, null, 2);
    const after = JSON.stringify({ version: 1, mode: "custom_html", layout: { v: 1, variables: { 客户: "Beta 公司", 金额: "100" } } }, null, 2);
    const hunks = diffLines(before, after, "r");
    expect(hunks).toHaveLength(1);
    expect(describeFieldHunk(hunks[0]!)).toEqual([{ key: "客户", before: "ACME", after: "Beta 公司" }]);
  });
});

describe("latestCitedReply", () => {
  it("picks the newest bot text after the question and extracts its page citations", () => {
    const msgs = [
      { id: "1", role: "bot", kind: "text", text: "旧回答 [P9]", createdAt: 5 },
      { id: "2", role: "user", kind: "text", text: "问", createdAt: 10 },
      { id: "3", role: "bot", kind: "text", text: "付款条款见 [P3]，违约责任见 [P5-6]。", createdAt: 12 },
    ];
    const r = latestCitedReply(msgs, 10, 20)!;
    expect(r.messageId).toBe("3");
    expect(r.citations.map((c) => [c.page, c.pageEnd])).toEqual([[3, 3], [5, 6]]);
    expect(latestCitedReply(msgs, 13, 20)).toBeNull();
    // citations past the last page are dropped
    expect(latestCitedReply([{ id: "4", role: "bot", kind: "text", text: "[P99]", createdAt: 30 }], 10, 20)).toBeNull();
  });
});
