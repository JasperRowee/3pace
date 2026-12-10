import ExcelJS from "exceljs";
import { applySheetOps, createSheetEngine, isError, type SheetTab } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { exportWorkbookXlsx, importWorkbookXlsx } from "../runtime/sheet/xlsx-exceljs.ts";

/**
 * 6.2 收口 · #4: XLSX export rewrites cross-sheet formulas to the Excel sheet names it writes (31-char truncation,
 * truncated-name collisions, escaped quotes) so the workbook still evaluates the same after export → import.
 */
const LONG_CN = "二零二六年度华东华南华北西南西北东北区域季度销售与回款汇总明细总账表"; // 34 chars
const TWIN = `${LONG_CN.slice(0, 31)}对照表`; // same first 31 chars
const tab = (id: string, title: string, grid: string[][]): SheetTab => ({
  id, title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))),
});
const value = (tabs: SheetTab[], id: string, r: number, c: number) => {
  const v = createSheetEngine(tabs).getValue(id, r, c);
  return isError(v) ? v.code : v;
};

function workbook(): SheetTab[] {
  const start = [
    tab("a", "数据", [["5", "7"]]),
    tab("t", "孪生", [["100", "200"]]),
    tab("q", "引号", [["1", "2"]]),
    tab("b", "汇总", [["=SUM(数据!A1:B1)", "=SUM(孪生!A1:B1)", "=引号!A1+引号!B1+9", "=数据!A1+孪生!A1"]]),
  ];
  const out = applySheetOps(start, [
    { op: "rename_sheet", sheet: { id: "a" }, title: LONG_CN },
    { op: "rename_sheet", sheet: { id: "t" }, title: TWIN },
    { op: "rename_sheet", sheet: { id: "q" }, title: "Bob's 表" },
  ]);
  if (!out.ok) throw new Error(out.reason);
  return out.sheets;
}

describe("#4 XLSX round trip keeps cross-sheet formula values", () => {
  it("editor rename: 34-char Chinese title, its truncated twin and an escaped quote all evaluate", () => {
    const tabs = workbook();
    expect(value(tabs, "b", 0, 0)).toBe(12);
    expect(value(tabs, "b", 0, 1)).toBe(300);
    expect(value(tabs, "b", 0, 2)).toBe(12);
    expect(value(tabs, "b", 0, 3)).toBe(105);
  });

  it("export writes formulas against the (truncated, de-duplicated) Excel names", async () => {
    const buf = await exportWorkbookXlsx(workbook());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const names = wb.worksheets.map((w) => w.name);
    expect(names.every((n) => [...n].length <= 31)).toBe(true);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    const sum = wb.getWorksheet(names[3]!)!.getCell("A1").value as { formula: string; result: unknown };
    expect(sum.formula).toContain(`${names[0]}!A1:B1`);
    expect(sum.result).toBe(12);
    for (const col of ["A1", "B1", "C1", "D1"]) {
      const f = (wb.getWorksheet(names[3]!)!.getCell(col).value as { formula: string }).formula;
      for (const ref of f.match(/(?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.~]*)(?=!)/gu) ?? []) {
        const n = ref.startsWith("'") ? ref.slice(1, -1).replace(/''/g, "'") : ref;
        expect(names).toContain(n);
      }
    }
  });

  it("export → import: every formula keeps its value (12, never #REF!)", async () => {
    const out = await importWorkbookXlsx(await exportWorkbookXlsx(workbook()), { timeoutMs: 60_000 });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const b = out.sheets[3]!;
    expect([0, 1, 2, 3].map((c) => value(out.sheets, b.id, 0, c))).toEqual([12, 300, 12, 105]);
  });
});
