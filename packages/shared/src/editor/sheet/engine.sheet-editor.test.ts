import { describe, expect, it } from "vitest";
import type { SheetTab } from "../../models.ts";
import { createSheetEngine } from "./engine.ts";
import { SheetError } from "./values.ts";

const tab = (id: string, title: string, grid: string[][]): SheetTab => ({
  id, title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))),
});
const code = (v: unknown) => (v instanceof SheetError ? v.code : v);

describe("dependency graph & incremental recalculation", () => {
  it("recomputes only the dependents of an edited cell", () => {
    const e = createSheetEngine([tab("s", "S", [["1", "=A1*2", "=B1+1", "5", "=D1*3"]])]);
    expect(e.getValue("s", 0, 2)).toBe(3);
    expect(e.getValue("s", 0, 4)).toBe(15);
    const before = e.stats().evaluations;
    e.setCell("s", 0, 0, "10");
    expect(e.getValue("s", 0, 2)).toBe(21);
    expect(e.getValue("s", 0, 4)).toBe(15); // untouched: served from cache
    expect(e.stats().evaluations - before).toBe(2); // B1 and C1 only
  });

  it("range precedents invalidate aggregates", () => {
    const e = createSheetEngine([tab("s", "S", [["1"], ["2"], ["=SUM(A1:A2)"]])]);
    expect(e.getValue("s", 2, 0)).toBe(3);
    e.setCell("s", 1, 0, "40");
    expect(e.getValue("s", 2, 0)).toBe(41);
    e.setCell("s", 5, 0, "x"); // outside the range: no change
    expect(e.getValue("s", 2, 0)).toBe(41);
  });

  it("propagates across sheets", () => {
    const e = createSheetEngine([tab("a", "In", [["2"]]), tab("b", "Out", [["=In!A1*10"]])]);
    expect(e.getValue("b", 0, 0)).toBe(20);
    e.setCell("a", 0, 0, "3");
    expect(e.getValue("b", 0, 0)).toBe(30);
  });

  it("detects cycles (direct, indirect, long) without hanging", () => {
    const e = createSheetEngine([tab("s", "S", [["=B1", "=A1", "=C1"]])]);
    expect(code(e.getValue("s", 0, 0))).toBe("#CIRCULAR!");
    expect(code(e.getValue("s", 0, 2))).toBe("#CIRCULAR!");
    const long = Array.from({ length: 3000 }, (_, i) => [i === 2999 ? "=A1" : `=A${i + 2}`]);
    const e2 = createSheetEngine([tab("s", "S", long)]);
    expect(code(e2.getValue("s", 0, 0))).toBe("#CIRCULAR!");
  });

  it("evaluates very deep chains without stack overflow", () => {
    const n = 50_000;
    const rows = Array.from({ length: n }, (_, i) => [i === 0 ? "1" : `=A${i}+1`]);
    const e = createSheetEngine([tab("s", "S", rows)]);
    expect(e.getValue("s", n - 1, 0)).toBe(n);
  });

  it("reports precedents of a formula cell", () => {
    const e = createSheetEngine([tab("s", "S", [["1", "2", "=SUM(A1:B1)+Other!C3"]]), tab("o", "Other", [])]);
    expect(e.precedentsOf("s", 0, 2)).toEqual(["A1:B1", "Other!C3"]);
  });

  it("display formats values and errors", () => {
    const e = createSheetEngine([tab("s", "S", [["=1/3", "=1/0", "abc", "1234.5"]])]);
    expect(e.display("s", 0, 0)).toBe("0.3333");
    expect(e.display("s", 0, 1)).toBe("#DIV/0!");
    expect(e.display("s", 0, 2)).toBe("abc");
    expect(e.display("s", 0, 3, "currency_cny")).toBe("¥1,234.50");
    expect(e.display("s", 0, 3, "percent")).toBe("123450%");
  });
});

describe("performance (algorithmic budget, load-tolerant)", () => {
  it("cold-evaluates 100k formulas and recomputes one edit incrementally", () => {
    const n = 100_000;
    const rows = Array.from({ length: n }, (_, i) => [String(i), `=A${i + 1}*2`]);
    const e = createSheetEngine([tab("s", "S", rows)]);
    const t0 = performance.now();
    for (let r = 0; r < n; r += 1) e.getValue("s", r, 1);
    const cold = performance.now() - t0;
    expect(e.getValue("s", n - 1, 1)).toBe((n - 1) * 2);
    const before = e.stats().evaluations;
    const t1 = performance.now();
    e.setCell("s", 500, 0, "7");
    expect(e.getValue("s", 500, 1)).toBe(14);
    const edit = performance.now() - t1;
    expect(e.stats().evaluations - before).toBe(1);
    // generous absolute ceilings (the evaluation counters above are the real, load-independent guarantee)
    expect(cold).toBeLessThan(4000);
    expect(edit).toBeLessThan(200);
  });
});
