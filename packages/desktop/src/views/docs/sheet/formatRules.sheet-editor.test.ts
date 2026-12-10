import { applySheetOps, sheetWorkbookProblem, SHEET_FILLS, type SheetTab } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { buildConditionalRule, type ConditionalPanelKind } from "./FormatInspector";

/**
 * 6.2 Astra R10 #2 · write ⊆ read: every rule the format panel can save goes through `add_conditional_format` AND passes
 * the strict stored-workbook check a whole revert runs on the snapshot (top_n 2.5 was saved but refused on restore).
 */
const KINDS: ConditionalPanelKind[] = ["gt", "lt", "eq", "text", "dup", "top", "bar", "scale"];
const VALUES = ["", " ", "100", "2.5", "0.25", "-3", "1e400", "NaN", "abc", "=B2", "'数据'!A1", "1001", "999.9", "0", "  12  ", "\"x\"", "x".repeat(2000)];
const tab = (): SheetTab => ({ id: "sh_a", title: "数据", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "1" }, { raw: "2" }], [{ raw: "3" }, { raw: "4" }]] });

describe("format panel rules → ops write → stored-workbook check", () => {
  for (const kind of KINDS) {
    it(`${kind}: every typed value either produces no rule or a rule both the ops layer and the snapshot check accept`, () => {
      for (const value of VALUES) {
        const rule = buildConditionalRule(kind, value);
        if (!rule) continue;
        for (const fill of [...SHEET_FILLS, undefined]) {
          const style = kind === "bar" || kind === "scale" ? {} : fill ? { fill } : {};
          const out = applySheetOps([tab()], [{ op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "A1:B2", rule, style } }] as never);
          expect(out.ok, `${kind} ${JSON.stringify(value)} ${JSON.stringify(out)}`).toBe(true);
          if (!out.ok) continue;
          expect(sheetWorkbookProblem(out.sheets), `${kind} ${JSON.stringify(value)}`).toBeNull();
        }
      }
    });
  }
  it("top 2.5 is kept as typed (the engine floors it) and survives the check", () => {
    expect(buildConditionalRule("top", "2.5")).toEqual({ kind: "top_n", n: 2.5 });
  });
});

describe("ops write side refuses what the snapshot check would refuse (AI / sheet_apply_ops)", () => {
  const BAD: Array<[string, unknown]> = [
    ["top_n n string", { op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "A1", rule: { kind: "top_n", n: "3" }, style: {} } }],
    ["top_n n below 1", { op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "A1", rule: { kind: "top_n", n: 0.5 }, style: {} } }],
    ["top_n n NaN", { op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "A1", rule: { kind: "top_n", n: Number.NaN }, style: {} } }],
    ["cell operand number", { op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "A1", rule: { kind: "cell", op: "gt", a: 5 }, style: {} } }],
    ["cell op unknown", { op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "A1", rule: { kind: "cell", op: "approx", a: "5" }, style: {} } }],
    ["text_contains without text", { op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "A1", rule: { kind: "text_contains" }, style: {} } }],
    ["filter criteria values not strings", { op: "set_filter", sheet: { id: "sh_a" }, filter: { range: "A1:B2", criteria: { 0: { values: [1] } } } }],
    ["filter criteria op unknown", { op: "set_filter", sheet: { id: "sh_a" }, filter: { range: "A1:B2", criteria: { 0: { op: "like" } } } }],
    ["chart anchor fractional", { op: "add_chart", sheet: { id: "sh_a" }, chart: { kind: "bar", source: "A1:B2", anchor: { row: 0, col: 3, w: 420.5, h: 260 } } }],
    ["chart without anchor", { op: "add_chart", sheet: { id: "sh_a" }, chart: { kind: "bar", source: "A1:B2" } }],
  ];
  for (const [label, op] of BAD) {
    it(`${label} → BAD_OPS, nothing written`, () => {
      const out = applySheetOps([tab()], [op] as never);
      expect(out.ok).toBe(false);
      if (out.ok) return;
      expect(out.code).toBe("BAD_OPS");
    });
  }
  it("the desktop's own filter / chart ops still apply and pass the check", () => {
    const out = applySheetOps([tab()], [
      { op: "set_filter", sheet: { id: "sh_a" }, filter: { range: "A1:B2", criteria: { 1: { op: "contains", arg: "x" } } } },
      { op: "add_chart", sheet: { id: "sh_a" }, chart: { kind: "line", source: "A1:B2", anchor: { row: 0, col: 3, w: 420, h: 260 } } },
    ] as never);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    if (out.ok) expect(sheetWorkbookProblem(out.sheets)).toBeNull();
  });
});

describe("R11 · the panel, the ops write and the server PATCH share one operand cap (SHEET_CF_TEXT_MAX)", () => {
  it("cap is 50,000 and the panel refuses a longer trimmed operand for cell (gt/lt/eq) and text rules", async () => {
    const { SHEET_CF_TEXT_MAX } = await import("@3pace/shared");
    expect(SHEET_CF_TEXT_MAX).toBe(50_000);
    for (const kind of ["gt", "lt", "eq", "text"] as const) {
      expect(buildConditionalRule(kind, "7".repeat(50_000)), kind).not.toBeNull();
      expect(buildConditionalRule(kind, `  ${"7".repeat(50_000)}  `), `${kind} padded`).not.toBeNull(); // the trimmed value counts
      expect(buildConditionalRule(kind, "7".repeat(50_001)), kind).toBeNull();
    }
  });
  it("ops add_conditional_format: 50,000 applies, 50,001 → BAD_OPS (cell.a, cell.b, text_contains.text)", () => {
    const rules = (n: number) => [
      { kind: "cell", op: "gt", a: "7".repeat(n) },
      { kind: "cell", op: "between", a: "1", b: "7".repeat(n) },
      { kind: "text_contains", text: "7".repeat(n) },
    ];
    for (const rule of rules(50_000)) expect(applySheetOps([tab()], [{ op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "A1:B2", rule, style: { fill: "warn-soft" } } }] as never).ok).toBe(true);
    for (const rule of rules(50_001)) expect(applySheetOps([tab()], [{ op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "A1:B2", rule, style: { fill: "warn-soft" } } }] as never).ok).toBe(false);
  });
  it("the stored-workbook (snapshot) check accepts an already-saved long rule (compatibility, no length cap on restore)", () => {
    const t = { ...tab(), conditionalFormats: [{ id: "cf_old", range: "A1:B2", rule: { kind: "text_contains", text: "7".repeat(200_000) }, style: { fill: "warn-soft" } }] };
    expect(sheetWorkbookProblem([t])).toBeNull();
  });
});
