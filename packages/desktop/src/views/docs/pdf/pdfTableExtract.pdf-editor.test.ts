import { describe, expect, it } from "vitest";
import { extractTable, tableToSheetTab, type PositionedText } from "./pdfTableExtract.ts";

/** PDF user space: y grows upwards, so the first row has the largest y. */
function cell(str: string, x: number, y: number): PositionedText {
  return { str, x, y, width: str.length * 6, height: 10 };
}

describe("pdfTableExtract", () => {
  it("clusters a 3×4 grid into rows top-to-bottom and columns left-to-right", () => {
    const items: PositionedText[] = [
      cell("单价", 200, 700), cell("品名", 50, 700.6), cell("数量", 130, 699.5), cell("小计", 300, 700),
      cell("笔记本", 50, 680), cell("2", 130, 680.4), cell("5000", 200, 679.8), cell("10000", 300, 680),
      cell("显示器", 50, 660), cell("1", 130, 660), cell("1500", 200, 660), cell("1500", 300, 660.3),
    ];
    expect(extractTable(items)).toEqual([
      ["品名", "数量", "单价", "小计"],
      ["笔记本", "2", "5000", "10000"],
      ["显示器", "1", "1500", "1500"],
    ]);
  });

  it("merges fragments within one cell and leaves gaps empty", () => {
    const items: PositionedText[] = [
      cell("A", 50, 700), cell("B", 150, 700), cell("C", 250, 700),
      cell("x", 50, 680), cell("y", 56, 680), cell("z", 250, 680),
    ];
    expect(extractTable(items)).toEqual([
      ["A", "B", "C"],
      ["xy", "", "z"],
    ]);
  });

  it("ignores blank fragments and returns [] for empty input", () => {
    expect(extractTable([])).toEqual([]);
    expect(extractTable([cell("  ", 1, 1)])).toEqual([]);
  });

  it("converts to a SheetTab with a frozen header row", () => {
    const tab = tableToSheetTab([["a", "b"], ["1", "2"]], "P3 表格");
    expect(tab.title).toBe("P3 表格");
    expect(tab.frozenRows).toBe(1);
    expect(tab.rows[0]!.map((c) => c.raw)).toEqual(["a", "b"]);
    expect(tab.rows[0]![0]!.bold).toBe(true);
    expect(tab.rows[1]!.map((c) => c.raw)).toEqual(["1", "2"]);
  });

  it("neutralises spreadsheet formula injection", () => {
    const tab = tableToSheetTab([["=HYPERLINK(\"http://x\")", "+1", "-2", "@cmd"]], "t");
    expect(tab.rows[0]!.map((c) => c.raw)).toEqual(["'=HYPERLINK(\"http://x\")", "'+1", "-2", "'@cmd"]);
  });
});
