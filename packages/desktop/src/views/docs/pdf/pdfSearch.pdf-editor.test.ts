import { describe, expect, it, vi } from "vitest";
import { PdfSearchIndex, normalizeSearchText, searchPageText } from "./pdfSearch.ts";

describe("pdfSearch", () => {
  it("normalizes NFKC, whitespace and case", () => {
    expect(normalizeSearchText("ＡＢＣ\n  def\tG")).toBe("abc def g");
  });

  it("finds matches that span text items", () => {
    const hits = searchPageText(["合同", "总", "金额：", "100 万"], "总金额");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ itemStart: 1, itemEnd: 2 });
  });

  it("caps the number of hits", () => {
    const items = Array.from({ length: 50 }, () => "aaaa");
    expect(searchPageText(items, "a", { limit: 7 })).toHaveLength(7);
  });

  it("searches every page lazily, caches text and respects the global limit", async () => {
    const getPageText = vi.fn(async (n: number) => [`第${n}页`, n % 2 === 0 ? "关键词" : "无关"]);
    const index = new PdfSearchIndex(getPageText, 40);
    const hits = await index.search("关键词");
    expect(hits.map((h) => h.page)).toEqual(Array.from({ length: 20 }, (_, i) => (i + 1) * 2));
    expect(getPageText).toHaveBeenCalledTimes(40);
    await index.search("第3页");
    expect(getPageText).toHaveBeenCalledTimes(40); // cached
    expect(await index.search("关键词", { limit: 3 })).toHaveLength(3);
  });

  it("is cancellable", async () => {
    const ctrl = new AbortController();
    const getPageText = vi.fn(async (n: number) => {
      if (n === 5) ctrl.abort();
      return ["x"];
    });
    const index = new PdfSearchIndex(getPageText, 100);
    await expect(index.search("x", { signal: ctrl.signal })).rejects.toThrow(/abort/i);
    expect(getPageText.mock.calls.length).toBeLessThan(100);
  });

  it("returns nothing for blank queries", async () => {
    const index = new PdfSearchIndex(async () => ["a"], 3);
    expect(await index.search("   ")).toEqual([]);
  });
});
