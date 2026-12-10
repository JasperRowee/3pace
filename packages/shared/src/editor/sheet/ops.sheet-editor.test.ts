import { describe, expect, it } from "vitest";
import type { SheetTab } from "../../models.ts";
import { SHEET_OP_LIMITS, applySheetOps, type SheetOp } from "./ops.ts";

const tab = (id: string, title: string, grid: string[][]): SheetTab => ({
  id, title, frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))),
});
/** rectangular view (ragged rows are valid storage: a missing cell is blank) */
const raws = (t: SheetTab) => {
  const w = Math.max(0, ...t.rows.map((r) => r.length));
  return t.rows.map((r) => Array.from({ length: w }, (_, c) => r[c]?.raw ?? ""));
};
const base = (): SheetTab[] => [tab("s1", "Sheet1", [["a", "b"], ["1", "2"]])];

describe("applySheetOps", () => {
  it("set_cells grows the grid, writes values and formulas, leaves input untouched", () => {
    const input = base();
    const snapshot = JSON.stringify(input);
    const res = applySheetOps(input, [{ op: "set_cells", sheet: { title: "Sheet1" }, range: "B2:C3", values: [["5", "=B2*2"], ["x", ""]] }]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(raws(res.sheets[0]!)).toEqual([["a", "b", ""], ["1", "5", "=B2*2"], ["", "x", ""]]);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it("create_table / set_format / merge / add_conditional_format / add_sheet", () => {
    const ops: SheetOp[] = [
      { op: "add_sheet", title: "汇总" },
      { op: "create_table", sheet: { title: "汇总" }, origin: "B2", headers: ["地区", "金额"], rows: [["华东", "10"], ["华南", "=C3*2"]] },
      { op: "set_format", sheet: { title: "汇总" }, range: "C3:C4", style: { displayFormat: "currency_cny", bold: true, fill: undefined } as never },
      { op: "merge_cells", sheet: { title: "汇总" }, range: "B6:C6" },
      { op: "add_conditional_format", sheet: { title: "汇总" }, rule: { range: "C3:C4", rule: { kind: "cell", op: "gt", a: "15" }, style: { fill: "warn-soft", bold: true } } },
    ];
    const res = applySheetOps(base(), ops);
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    const t = res.sheets[1]!;
    expect(t.title).toBe("汇总");
    expect(raws(t)[1]!.slice(1)).toEqual(["地区", "金额"]);
    expect(t.rows[1]![1]!.bold).toBe(true); // header row bold
    expect(t.rows[3]![2]).toMatchObject({ raw: "=C3*2", displayFormat: "currency_cny", bold: true });
    expect(t.merges).toEqual([{ range: "B6:C6" }]);
    expect(t.conditionalFormats).toHaveLength(1);
    expect(t.conditionalFormats![0]!.id).toMatch(/^cf_/);
    expect(res.addedSheetIds).toEqual([t.id]);
  });

  it("insert / delete rows and cols shift formulas and turn deleted refs into #REF!", () => {
    const sheets = [tab("s1", "S", [["1"], ["2"], ["=A1+A2"]])];
    const ins = applySheetOps(sheets, [{ op: "insert_rows", sheet: { id: "s1" }, at: 0, count: 1 }]);
    expect(ins.ok && raws(ins.sheets[0]!)).toEqual([[""], ["1"], ["2"], ["=A2+A3"]]);
    const del = applySheetOps(sheets, [{ op: "delete_rows", sheet: { id: "s1" }, at: 0, count: 1 }]);
    expect(del.ok && raws(del.sheets[0]!)).toEqual([["2"], ["=#REF!+A1"]]);
    const cols = applySheetOps([tab("s1", "S", [["1", "2", "=A1+B1"]])], [{ op: "insert_cols", sheet: { id: "s1" }, at: 1, count: 2 }]);
    expect(cols.ok && raws(cols.sheets[0]!)[0]).toEqual(["1", "", "", "2", "=A1+D1"]);
  });

  it("sort_range reorders data rows only (header kept) with zh-CN numeric collation", () => {
    const sheets = [tab("s1", "S", [["名", "数"], ["乙", "10"], ["甲", "9"], ["丙", "100"]])];
    const res = applySheetOps(sheets, [{ op: "sort_range", sheet: { id: "s1" }, range: "A2:B4", byCol: 1, desc: false }]);
    expect(res.ok && raws(res.sheets[0]!)).toEqual([["名", "数"], ["甲", "9"], ["乙", "10"], ["丙", "100"]]);
  });

  it("is all-or-nothing: a bad op anywhere rejects the batch with its index", () => {
    const input = base();
    const res = applySheetOps(input, [
      { op: "set_cells", sheet: { id: "s1" }, range: "A1", values: [["ok"]] },
      { op: "set_cells", sheet: { id: "nope" }, range: "A1", values: [["x"]] },
    ]);
    expect(res).toMatchObject({ ok: false, code: "BAD_OPS", opIndex: 1 });
    expect(raws(input[0]!)[0]![0]).toBe("a");
  });

  it.each<[string, SheetOp]>([
    ["bad range", { op: "set_cells", sheet: { id: "s1" }, range: "A0", values: [["x"]] }],
    ["values shape mismatch", { op: "set_cells", sheet: { id: "s1" }, range: "A1:B1", values: [["x"]] }],
    ["formula syntax", { op: "set_cells", sheet: { id: "s1" }, range: "A1", values: [["=1+"]] }],
    ["external workbook ref", { op: "set_cells", sheet: { id: "s1" }, range: "A1", values: [["=[Book.xlsx]S!A1"]] }],
    ["cell too long", { op: "set_cells", sheet: { id: "s1" }, range: "A1", values: [["x".repeat(SHEET_OP_LIMITS.maxCellChars + 1)]] }],
    ["hex colour", { op: "set_format", sheet: { id: "s1" }, range: "A1", style: { bgColor: "#1A73E8" as never } }],
    ["duplicate sheet title", { op: "add_sheet", title: "Sheet1" }],
    ["overlapping merge", { op: "merge_cells", sheet: { id: "s1" }, range: "A1:A1" }],
  ])("rejects %s", (_name, op) => {
    const res = applySheetOps(base(), [op]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.opIndex).toBe(0);
  });

  it("rejects new circular references", () => {
    const res = applySheetOps(base(), [{ op: "set_cells", sheet: { id: "s1" }, range: "A1:B1", values: [["=B1", "=A1"]] }]);
    expect(res).toMatchObject({ ok: false, code: "CIRCULAR" });
  });

  it("enforces the total written-cell limit", () => {
    const big = Array.from({ length: 201 }, () => Array.from({ length: 100 }, () => "1"));
    const res = applySheetOps(base(), [{ op: "set_cells", sheet: { id: "s1" }, range: "A1:CV201", values: big }]);
    expect(res).toMatchObject({ ok: false, code: "LIMIT" });
  });

  it("returns an inverse that restores the exact previous workbook (property, 300 runs)", () => {
    let seed = 11;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    for (let run = 0; run < 300; run += 1) {
      const start = [tab("s1", "S", Array.from({ length: 4 }, (_, r) => Array.from({ length: 3 }, (_, c) => `${r}${c}`)))];
      const pick = rnd(6);
      const op: SheetOp =
        pick === 0 ? { op: "set_cells", sheet: { id: "s1" }, range: `B${1 + rnd(4)}`, values: [[`v${run}`]] }
        : pick === 1 ? { op: "insert_rows", sheet: { id: "s1" }, at: rnd(4), count: 1 + rnd(3) }
        : pick === 2 ? { op: "delete_rows", sheet: { id: "s1" }, at: rnd(3), count: 1 }
        : pick === 3 ? { op: "insert_cols", sheet: { id: "s1" }, at: rnd(3), count: 1 }
        : pick === 4 ? { op: "set_format", sheet: { id: "s1" }, range: "A1:B2", style: { bold: true, italic: true } }
        : run % 2 ? { op: "set_cells", sheet: { id: "s1" }, range: "D6:E7", values: [["a", "b"], ["c", "d"]] }
        : { op: "add_sheet", title: `T${run}` };
      const res = applySheetOps(start, [op]);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      const back = applySheetOps(res.sheets, res.inverse);
      expect(back.ok).toBe(true);
      if (!back.ok) continue;
      expect(back.sheets).toEqual(start);
      // redo: the inverse of the inverse re-creates the "after" workbook exactly (desktop undo / redo stack)
      const again = applySheetOps(back.sheets, back.inverse);
      expect(again.ok, JSON.stringify(op)).toBe(true);
      if (again.ok) expect(again.sheets, JSON.stringify(op)).toEqual(res.sheets);
    }
  });
});
