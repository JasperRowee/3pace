import { describe, expect, it } from "vitest";
import type { SheetTab } from "../../models.ts";
import { SHEET_OP_LIMITS, applySheetOps, utf8ByteLength } from "./ops.ts";

/**
 * Astra REJECT round 2 · #5: op / workbook size caps are UTF-8 BYTES (what is stored and sent), not UTF-16 code
 * units — Chinese text is ~3 bytes per character, so a char-count check under-counts it ~3×.
 */
const tab = (): SheetTab => ({ id: "s1", title: "S", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "" }]] });

describe("utf8ByteLength", () => {
  it("counts UTF-8 bytes (ASCII 1, CJK 3, astral 4, lone surrogate 3)", () => {
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("中文")).toBe(6);
    expect(utf8ByteLength("é")).toBe(2);
    expect(utf8ByteLength("😀")).toBe(4);
    expect(utf8ByteLength("\ud800")).toBe(3);
    const s = "混合 text 😀 é 表格";
    expect(utf8ByteLength(s)).toBe(Buffer.byteLength(s, "utf8"));
  });
});

describe("op size cap in UTF-8 bytes", () => {
  it("an op of Chinese text under the cap in UTF-16 units but over it in UTF-8 bytes is refused", () => {
    const cell = "汉".repeat(30_000); // 30k UTF-16 units, 90 KB UTF-8
    const op = { op: "set_cells" as const, sheet: { id: "s1" }, range: "A1:C1", values: [[cell, cell, cell]] };
    expect(JSON.stringify(op).length).toBeLessThan(SHEET_OP_LIMITS.maxOpBytes);
    expect(utf8ByteLength(JSON.stringify(op))).toBeGreaterThan(SHEET_OP_LIMITS.maxOpBytes);
    const res = applySheetOps([tab()], [op]);
    expect(res).toMatchObject({ ok: false, code: "LIMIT" });
  });

  it("the same op in ASCII (under the byte cap) is accepted", () => {
    const cell = "a".repeat(30_000);
    const res = applySheetOps([tab()], [{ op: "set_cells", sheet: { id: "s1" }, range: "A1:C1", values: [[cell, cell, cell]] }]);
    expect(res.ok).toBe(true);
  });
});
