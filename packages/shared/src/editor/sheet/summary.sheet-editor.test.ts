import { describe, expect, it } from "vitest";
import type { SheetTab } from "../../models.ts";
import { renderRangeSummary, summarizeRange } from "./summary.ts";
import { evaluateConditionalFormats, filterHiddenRows } from "./decorate.ts";
import { migrateSheetColors } from "./model.ts";

const tab = (id: string, title: string, grid: string[][]): SheetTab => ({
  id, title, frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))),
});
const SALES = tab("s1", "销售 Q1", [
  ["日期", "地区", "金额", "占比", "已结"],
  ["2026-01-02", "华东", "1200", "=C2/SUM(C$2:C$4)", "TRUE"],
  ["2026-01-05", "华南", "800", "=C3/SUM(C$2:C$4)", "FALSE"],
  ["2026-01-09", "华东", "=Rates!A1*10", "=C4/SUM(C$2:C$4)", "TRUE"],
]);
const RATES = tab("r", "Rates", [["50"]]);

describe("summarizeRange", () => {
  it("extracts headers, column types and formula dependencies (incl. outside the range)", () => {
    const s = summarizeRange([SALES, RATES], "s1", "A1:E4");
    expect(s).not.toBeNull();
    expect(s!.label).toBe("'销售 Q1'!A1:E4");
    expect(s!.headers).toEqual(["日期", "地区", "金额", "占比", "已结"]);
    expect(s!.columns.map((c) => c.type)).toEqual(["date", "text", "number", "number", "boolean"]);
    expect(s!.formulas).toContainEqual({ cell: "C4", raw: "=Rates!A1*10", precedents: ["Rates!A1"], outside: ["Rates!A1"] });
    expect(s!.formulas.find((f) => f.cell === "D2")!.outside).toEqual([]);
    expect(s!.rowCount).toBe(4);
  });

  it("renders a bounded text block with values (not raw formulas) in the sample", () => {
    const text = renderRangeSummary(summarizeRange([SALES, RATES], "s1", "A1:E4")!);
    expect(text).toContain("'销售 Q1'!A1:E4");
    expect(text).toContain("金额(number)");
    expect(text).toContain("C4 =Rates!A1*10");
    expect(text).toContain("500");
    const huge = tab("h", "H", Array.from({ length: 2000 }, (_, i) => [String(i), "x".repeat(40)]));
    expect(renderRangeSummary(summarizeRange([huge], "h", "A1:B2000")!).length).toBeLessThanOrEqual(4000);
  });

  it("returns null for unknown sheets or malformed ranges", () => {
    expect(summarizeRange([SALES], "zzz", "A1")).toBeNull();
    expect(summarizeRange([SALES], "s1", "A0:B2")).toBeNull();
    expect(summarizeRange([SALES], "s1", "Other!A1")).toBeNull();
  });
});

describe("conditional formats & filters", () => {
  it("evaluates cell rules on computed values", () => {
    const t: SheetTab = { ...tab("s", "S", [["5"], ["=A1*4"], ["x"]]), conditionalFormats: [
      { id: "cf1", range: "A1:A3", rule: { kind: "cell", op: "gt", a: "10" }, style: { fill: "warn-soft" } },
      { id: "cf2", range: "A1:A3", rule: { kind: "text_contains", text: "x" }, style: { ink: "status-danger" } },
    ] };
    const deco = evaluateConditionalFormats([t], "s");
    expect(deco.get("1:0")).toEqual({ fill: "warn-soft" });
    expect(deco.get("2:0")).toEqual({ ink: "status-danger" });
    expect(deco.has("0:0")).toBe(false);
  });

  it("filters produce a hidden-row mask and never change data", () => {
    const t: SheetTab = { ...tab("s", "S", [["地区", "金额"], ["华东", "1"], ["华南", "2"], ["华东", "3"]]), filter: { range: "A1:B4", criteria: { 0: { values: ["华东"] }, 1: { op: "gt", arg: "1" } } } };
    const before = JSON.stringify(t);
    expect([...filterHiddenRows([t], "s")]).toEqual([1, 2]);
    expect(JSON.stringify(t)).toBe(before);
  });
});

describe("legacy colour migration", () => {
  it("maps legacy hex colours (incl. indigo) onto monochrome tokens", () => {
    const t = tab("s", "S", [["a"]]);
    (t.rows[0]![0] as unknown as Record<string, unknown>).textColor = "#3F51B5";
    (t.rows[0]![0] as unknown as Record<string, unknown>).bgColor = "#FFF3E0";
    const [m] = migrateSheetColors([t]);
    expect(m!.rows[0]![0]).toMatchObject({ textColor: "ink-secondary", bgColor: "warn-soft" });
    expect(JSON.stringify(m)).not.toMatch(/#[0-9a-f]{3,6}/i);
  });
});
