import { applyHunkDecisions } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { canonicalPdfContent, pdfEntityLineKeys, pdfReviewHunks } from "./pdf-review-hunks.ts";

const subsets = <T,>(xs: T[]): T[][] => xs.reduce<T[][]>((acc, x) => [...acc, ...acc.map((s) => [...s, x])], [[]]);

describe("template field paths", () => {
  it("keys every leaf line by its JSON path; structural lines are null", () => {
    const text = canonicalPdfContent(JSON.stringify({ docTitle: "T", items: [{ name: "a", qty: 1 }, "x"], layout: { variables: { 客户: "A" }, empty: {} } }), "pdf_template");
    expect(pdfEntityLineKeys(text, "pdf_template").filter(Boolean)).toEqual(["docTitle", "items[0].name", "items[0].qty", "items[1]", "layout.variables.客户", "layout.empty"]);
  });
});

describe("every combination of decisions stays valid and per-entity (annotations)", () => {
  const ann = (id: string, note?: string) => ({ id, page: 1, type: "highlight", rects: [[1, 2, 3, 4]], tone: "neutral", author: "a", createdAt: 1, ...(note ? { note } : {}) });
  const doc = (items: object[]) => canonicalPdfContent(JSON.stringify({ v: 1, kind: "pdf-annotations", items }), "pdf");
  const before = doc([ann("a"), ann("b"), ann("c"), ann("d")]);
  const after = doc([ann("b", "改"), ann("x", "新"), ann("c"), ann("d", "改"), ann("y", "新")]);
  const hunks = pdfReviewHunks(before, after, "rev", "pdf");

  it("one hunk per touched id (a deleted, b / d changed, x / y added)", () => {
    expect(hunks).toHaveLength(5);
    for (const h of hunks) expect(new Set([...`${h.before}${h.after}`.matchAll(/"id":"(\w)"/g)].map((m) => m[1])).size).toBe(1);
  });

  it.each(subsets([0, 1, 2, 3, 4]))("rejecting %j", (...rejectIdx) => {
    const rejected = new Set(rejectIdx.map((i) => hunks[i]!.id));
    const out = applyHunkDecisions(after, hunks, rejected);
    const items = (JSON.parse(out) as { items: ({ id: string; note?: string } | null)[] }).items.filter(Boolean) as { id: string; note?: string }[];
    const ids = items.map((i) => i.id);
    const hunkOf = (id: string) => hunks.find((h) => h.before.includes(`"id":"${id}"`) || h.after.includes(`"id":"${id}"`))!;
    const rej = (id: string) => rejected.has(hunkOf(id).id);
    expect(ids.includes("a")).toBe(rej("a"));
    expect(ids.includes("x")).toBe(!rej("x"));
    expect(ids.includes("y")).toBe(!rej("y"));
    expect(items.find((i) => i.id === "b")!.note).toBe(rej("b") ? undefined : "改");
    expect(items.find((i) => i.id === "d")!.note).toBe(rej("d") ? undefined : "改");
    expect(ids.indexOf("b")).toBeLessThan(ids.indexOf("c"));
    if (rej("a")) expect(ids[0]).toBe("a");
  });
});

describe("every combination of decisions stays valid and per-field (templates)", () => {
  const tpl = (v: Record<string, string>, title: string) => canonicalPdfContent(JSON.stringify({ version: 1, docTitle: title, layout: { v: 1, variables: v } }), "pdf_template");
  const before = tpl({ 客户: "A", 金额: "1", 日期: "d" }, "T");
  const after = tpl({ 客户: "B", 金额: "2", 日期: "d" }, "T2");
  const hunks = pdfReviewHunks(before, after, "rev", "pdf_template");
  it.each(subsets([0, 1, 2]))("rejecting %j", (...rejectIdx) => {
    expect(hunks).toHaveLength(3);
    const rejected = new Set(rejectIdx.map((i) => hunks[i]!.id));
    const out = JSON.parse(applyHunkDecisions(after, hunks, rejected)) as { docTitle: string; layout: { variables: Record<string, string> } };
    const rej = (field: string) => rejected.has(hunks.find((h) => h.after.includes(`"${field}"`))!.id);
    expect(out.docTitle).toBe(rej("docTitle") ? "T" : "T2");
    expect(out.layout.variables).toEqual({ 客户: rej("客户") ? "A" : "B", 金额: rej("金额") ? "1" : "2", 日期: "d" });
  });
});

describe("fallbacks", () => {
  it("reordered entities inside one hunk stay one (correct) hunk", () => {
    const ann = (id: string) => ({ id, page: 1, type: "highlight", rects: [[1, 2, 3, 4]], tone: "neutral", author: "a", createdAt: 1 });
    const d = (ids: string[]) => canonicalPdfContent(JSON.stringify({ v: 1, kind: "pdf-annotations", items: ids.map(ann) }), "pdf");
    const before = d(["a", "b"]);
    const after = d(["b", "a"]);
    const hunks = pdfReviewHunks(before, after, "r", "pdf");
    expect(applyHunkDecisions(after, hunks, hunks.map((h) => h.id))).toBe(before);
  });
  it("non-JSON content is left as-is (plain line diff)", () => {
    expect(canonicalPdfContent("旧笔记", "pdf")).toBe("旧笔记");
    expect(pdfReviewHunks("a\nb", "a\nc", "r", "pdf")).toHaveLength(1);
  });
});
