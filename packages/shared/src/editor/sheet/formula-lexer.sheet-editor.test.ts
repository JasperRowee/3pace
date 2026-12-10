import { describe, expect, it } from "vitest";
import { applySheetOps, createSheetEngine, isError, offsetFormulaRefs, renameSheetRefs, shiftFormulaRefs, type SheetTab } from "../../index.ts";

/**
 * 6.2 Astra final review · #4: formula rewriting lexes like the formula grammar — a `"` inside a single-quoted sheet
 * name does not open a string literal, a `'` inside a string literal does not open a sheet name, and both `''` and
 * `""` escapes are honoured.
 */
const tab = (id: string, title: string, grid: string[][]): SheetTab => ({ id, title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });
const value = (tabs: SheetTab[], id: string, r: number, c: number) => {
  const v = createSheetEngine(tabs).getValue(id, r, c);
  return isError(v) ? v.code : v;
};
const ren = (map: Record<string, string>) => (t: string) => map[t] ?? null;

describe("renameSheetRefs · lexer", () => {
  it("a double quote inside a quoted sheet name is part of the name", () => {
    expect(renameSheetRefs(`='数"据"表'!A1`, ren({ '数"据"表': "新表" }))).toBe("=新表!A1");
    expect(renameSheetRefs(`='数"据"表'!A1+'数"据"表'!B1`, ren({ '数"据"表': "X Y" }))).toBe("='X Y'!A1+'X Y'!B1");
  });
  it("a single quote inside a string literal is text, not a sheet name", () => {
    expect(renameSheetRefs(`="it's "&数据!A1&"'数据'!A1"`, ren({ 数据: "新" }))).toBe(`="it's "&新!A1&"'数据'!A1"`);
  });
  it("escapes: '' inside names and \"\" inside strings", () => {
    expect(renameSheetRefs(`='Bob''s "表"'!A1&"say ""数据!A1"""`, ren({ ['Bob\'s "表"']: "B", 数据: "D" }))).toBe(`=B!A1&"say ""数据!A1"""`);
  });
  it("renaming TO a name with quotes re-escapes it", () => {
    expect(renameSheetRefs("=数据!A1", ren({ 数据: `数"据'表` }))).toBe(`='数"据''表'!A1`);
  });
});

describe("shift / offset keep working around such names", () => {
  it("shiftFormulaRefs moves refs into a quoted name containing \"", () => {
    expect(shiftFormulaRefs(`='数"据"表'!A1+"x'y"`, { formulaSheet: "汇总", targetSheet: '数"据"表', axis: "row", at: 0, delta: 1 })).toBe(`='数"据"表'!A2+"x'y"`);
  });
  it("offsetFormulaRefs keeps string literals and moves refs after a quoted name", () => {
    expect(offsetFormulaRefs(`='数"据"表'!A1&"A1"`, 1, 0)).toBe(`='数"据"表'!A2&"A1"`);
  });
});

describe("editor rename_sheet: a title with double quotes", () => {
  it(`='数"据"表'!A1 = 12 before and after renaming the sheet (never #REF!)`, () => {
    const start = [tab("d", '数"据"表', [["12"]]), tab("s", "汇总", [[`='数"据"表'!A1`, `="'数\"\"据'!A1"&'数"据"表'!A1`]])];
    expect(value(start, "s", 0, 0)).toBe(12);
    const out = applySheetOps(start, [{ op: "rename_sheet", sheet: { id: "d" }, title: "新数据" }]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.sheets[1]!.rows[0]![0]!.raw).toBe("=新数据!A1");
    expect(value(out.sheets, "s", 0, 0)).toBe(12);
    expect(value(out.sheets, "s", 0, 1)).toBe(`'数"据'!A112`);
  });
});
