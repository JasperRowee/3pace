import { describe, expect, it } from "vitest";
import type { SheetTab } from "../../models.ts";
import { createSheetEngine } from "./engine.ts";
import { renameSheetRefs } from "./formula.ts";
import { applySheetOps } from "./ops.ts";
import { SheetError } from "./values.ts";

/**
 * 6.2 收口 · #4 重命名改写跨表公式（中文 / 转义单引号 / 长表名） · #5 XLOOKUP 区域尺寸与模式校验
 */
const tab = (id: string, title: string, grid: string[][]): SheetTab => ({
  id, title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))),
});
const val = (tabs: SheetTab[], id: string, r: number, c: number) => {
  const v = createSheetEngine(tabs).getValue(id, r, c);
  return v instanceof SheetError ? v.code : v;
};
export const LONG_CN = "二零二六年度华东华南华北西南西北东北区域季度销售与回款汇总明细总账表"; // 34 chars
export const LONG_CN_TWIN = `${LONG_CN.slice(0, 31)}对照表`; // same first 31 chars

describe("#4 rename_sheet rewrites cross-sheet formulas", () => {
  it("fixture titles: 34 chars, identical first 31", () => {
    expect([...LONG_CN].length).toBe(34);
    expect(LONG_CN.slice(0, 31)).toBe(LONG_CN_TWIN.slice(0, 31));
  });

  it("renaming to a 34-char Chinese title keeps =SUM(…) at 12 (not #REF!)", () => {
    const tabs = [tab("a", "数据", [["5", "7"]]), tab("b", "汇总", [["=SUM(数据!A1:B1)", "=数据!A1+'数据'!B1", "=COUNTA(数据!A:A)"]])];
    const out = applySheetOps(tabs, [{ op: "rename_sheet", sheet: { id: "a" }, title: LONG_CN }]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const b = out.sheets.find((t) => t.id === "b")!;
    expect(b.rows[0]![0]!.raw).toBe(`=SUM(${LONG_CN}!A1:B1)`);
    expect(val(out.sheets, "b", 0, 0)).toBe(12);
    expect(val(out.sheets, "b", 0, 1)).toBe(12);
    expect(val(out.sheets, "b", 0, 2)).toBe(1);
    // undo restores the original formulas
    const undone = applySheetOps(out.sheets, out.inverse);
    expect(undone.ok && undone.sheets.find((t) => t.id === "b")!.rows[0]![0]!.raw).toBe("=SUM(数据!A1:B1)");
  });

  it("escaped single quotes and spaces: rename into and out of a quoted title", () => {
    const tabs = [tab("a", "Q1 数据", [["5", "7"]]), tab("b", "汇总", [["=SUM('Q1 数据'!A1:B1)"]])];
    const r1 = applySheetOps(tabs, [{ op: "rename_sheet", sheet: { id: "a" }, title: "Bob's 表" }]);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.sheets[1]!.rows[0]![0]!.raw).toBe("=SUM('Bob''s 表'!A1:B1)");
    expect(val(r1.sheets, "b", 0, 0)).toBe(12);
    const r2 = applySheetOps(r1.sheets, [{ op: "rename_sheet", sheet: { id: "a" }, title: "月度" }]);
    expect(r2.ok && r2.sheets[1]!.rows[0]![0]!.raw).toBe("=SUM(月度!A1:B1)");
    expect(r2.ok && val(r2.sheets, "b", 0, 0)).toBe(12);
  });

  it("leaves string literals, other sheets with a longer/shorter similar name and same-named functions alone", () => {
    const tabs = [tab("a", "数据", [["5", "7"]]), tab("x", "数据2", [["100"]]), tab("b", "汇总", [['=数据2!A1&"数据!A1"', "=SUM(数据!A1:B1)"]])];
    const out = applySheetOps(tabs, [{ op: "rename_sheet", sheet: { id: "a" }, title: "新数据" }]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.sheets[2]!.rows[0]![0]!.raw).toBe('=数据2!A1&"数据!A1"');
    expect(out.sheets[2]!.rows[0]![1]!.raw).toBe("=SUM(新数据!A1:B1)");
  });

  it("renameSheetRefs maps several sheets at once without chaining (A→B, B→A)", () => {
    const map = new Map([["a", "B"], ["b", "A"]]);
    expect(renameSheetRefs("=A!A1+B!A1+'b'!B2", (n) => map.get(n.toLowerCase()) ?? null)).toBe("=B!A1+A!A1+A!B2");
  });
});

describe("#5 XLOOKUP validates array sizes and modes", () => {
  // B3 holds a value just outside the 2-row return array: it must never be returned
  const grid = [
    ["k1", "r1", "x"],
    ["k2", "r2", "x"],
    ["k3", "OUTSIDE", "x"],
  ];
  const at = (formula: string) => {
    const tabs = [tab("s", "S", [...grid.map((r) => [...r]), [formula]])];
    return val(tabs, "s", 3, 0);
  };
  it("lookup_array longer than return_array → #VALUE!, never B3", () => {
    expect(at('=XLOOKUP("k3",A1:A3,B1:B2)')).toBe("#VALUE!");
  });
  it("return_array shorter on a horizontal lookup → #VALUE!", () => {
    const tabs = [tab("s", "S", [["k1", "k2", "k3"], ["r1", "r2", "OUTSIDE"], ['=XLOOKUP("k3",A1:C1,A2:B2)']])];
    expect(val(tabs, "s", 2, 0)).toBe("#VALUE!");
  });
  it("invalid match_mode / search_mode → #VALUE!", () => {
    expect(at('=XLOOKUP("k1",A1:A3,B1:B3,"-",3)')).toBe("#VALUE!");
    expect(at('=XLOOKUP("k1",A1:A3,B1:B3,"-",0,0)')).toBe("#VALUE!");
    expect(at('=XLOOKUP("k1",A1:A3,B1:B3,"-",0,3)')).toBe("#VALUE!");
    expect(at('=XLOOKUP("k1",A1:A3,B1:B3,"-",0.5)')).toBe("#VALUE!");
  });
  it("valid calls still work (exact, wildcard, reverse, binary modes, if_not_found)", () => {
    expect(at('=XLOOKUP("k3",A1:A3,B1:B3)')).toBe("OUTSIDE");
    expect(at('=XLOOKUP("k*",A1:A3,B1:B3,"-",2,-1)')).toBe("OUTSIDE");
    expect(at('=XLOOKUP("k2",A1:A3,B1:B3,"-",0,2)')).toBe("r2");
    expect(at('=XLOOKUP("zz",A1:A3,B1:B3,"无")')).toBe("无");
  });
  it("2-D lookup_array → #VALUE!", () => {
    expect(at('=XLOOKUP("k1",A1:B3,C1:C3)')).toBe("#VALUE!");
  });
  it("XMATCH shares the mode validation (invalid match_mode / search_mode → #VALUE!)", () => {
    expect(at('=XMATCH("k2",A1:A3,5)')).toBe("#VALUE!");
    expect(at('=XMATCH("k2",A1:A3,0,0)')).toBe("#VALUE!");
    expect(at('=XMATCH("k2",A1:A3)')).toBe(2);
    expect(at('=XMATCH("k*",A1:A3,2,-1)')).toBe(3);
  });
});
