import { describe, expect, it } from "vitest";
import type { SheetTab } from "../../models.ts";
import { createSheetEngine } from "./engine.ts";
import { offsetFormulaRefs } from "./formula.ts";
import { applySheetOps } from "./ops.ts";

/**
 * Astra rework #4: sorting moves whole records. Formulas travel with their row — relative references are relocated
 * by the row's move (as if the formula had been copied there), absolute references stay — and a formula column is
 * sorted by its evaluated value, not its formula text.
 */
const tab = (grid: string[][], title = "S"): SheetTab => ({ id: `sh_${title}`, title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });
const values = (sheets: SheetTab[], sheetId: string, col: number, rows: number[]) => {
  const e = createSheetEngine(sheets);
  return rows.map((r) => e.getValue(sheetId, r, col));
};

describe("offsetFormulaRefs (copy-style relocation)", () => {
  it("moves relative rows / cols, keeps absolute parts, leaves strings and whole-column refs alone", () => {
    expect(offsetFormulaRefs("=A2*10", 1, 0)).toBe("=A3*10");
    expect(offsetFormulaRefs("=$A$2+A$2+$A2+A2", 2, 0)).toBe("=$A$2+A$2+$A4+A4");
    expect(offsetFormulaRefs("=SUM(B2:B3)&\"A2\"", -1, 0)).toBe("=SUM(B1:B2)&\"A2\"");
    expect(offsetFormulaRefs("='Q 1'!C5+Rates!A1", 1, 1)).toBe("='Q 1'!D6+Rates!B2");
    expect(offsetFormulaRefs("=SUM(A:A)", 3, 0)).toBe("=SUM(A:A)");
    expect(offsetFormulaRefs("=A1", -1, 0)).toBe("=#REF!");
    expect(offsetFormulaRefs("plain", 5, 5)).toBe("plain");
  });
});

describe("sort_range keeps formulas with their records", () => {
  it("Astra repro: (2 → =A1*10) and (1 → =A2*10) sorted ascending stays 1 → 10, 2 → 20", () => {
    const sheets = [tab([["2", "=A1*10"], ["1", "=A2*10"]])];
    expect(values(sheets, "sh_S", 1, [0, 1])).toEqual([20, 10]);
    const res = applySheetOps(sheets, [{ op: "sort_range", sheet: { id: "sh_S" }, range: "A1:B2", byCol: 0 }]);
    if (!res.ok) throw new Error(res.reason);
    expect(res.sheets[0]!.rows.map((r) => r.map((c) => c.raw))).toEqual([["1", "=A1*10"], ["2", "=A2*10"]]);
    expect(values(res.sheets, "sh_S", 1, [0, 1])).toEqual([10, 20]);
    // undo restores the exact original
    const back = applySheetOps(res.sheets, res.inverse);
    if (!back.ok) throw new Error(back.reason);
    expect(back.sheets[0]!.rows.map((r) => r.map((c) => c.raw))).toEqual([["2", "=A1*10"], ["1", "=A2*10"]]);
  });

  it("absolute references are kept (a rate cell outside the block)", () => {
    const sheets = [tab([["rate", "0.5", ""], ["3", "=A2*$B$1", ""], ["1", "=A3*$B$1", ""]])];
    const res = applySheetOps(sheets, [{ op: "sort_range", sheet: { id: "sh_S" }, range: "A2:B3", byCol: 0 }]);
    if (!res.ok) throw new Error(res.reason);
    expect(res.sheets[0]!.rows.slice(1).map((r) => r[1]!.raw)).toEqual(["=A2*$B$1", "=A3*$B$1"]);
    expect(values(res.sheets, "sh_S", 1, [1, 2])).toEqual([0.5, 1.5]);
  });

  it("a formula column is sorted by its evaluated value", () => {
    // B = 10 / A: A=1 → 10, A=5 → 2, A=2 → 5; sort by B ascending → 2, 5, 10
    const sheets = [tab([["1", "=10/A1"], ["5", "=10/A2"], ["2", "=10/A3"]])];
    const res = applySheetOps(sheets, [{ op: "sort_range", sheet: { id: "sh_S" }, range: "A1:B3", byCol: 1 }]);
    if (!res.ok) throw new Error(res.reason);
    expect(values(res.sheets, "sh_S", 1, [0, 1, 2])).toEqual([2, 5, 10]);
    expect(res.sheets[0]!.rows.map((r) => r[0]!.raw)).toEqual(["5", "2", "1"]);
  });

  it("relative refs relocate like a copy (Excel semantics), including refs to other sheets", () => {
    const sheets = [tab([["b", "=Rates!A1*2"], ["a", "=Rates!A2*2"]]), tab([["7"], ["3"]], "Rates")];
    const res = applySheetOps(sheets, [{ op: "sort_range", sheet: { id: "sh_S" }, range: "A1:B2", byCol: 0 }]);
    if (!res.ok) throw new Error(res.reason);
    expect(res.sheets[0]!.rows.map((r) => r.map((c) => c.raw))).toEqual([["a", "=Rates!A1*2"], ["b", "=Rates!A2*2"]]);
  });
});
