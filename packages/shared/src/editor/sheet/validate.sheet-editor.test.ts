import { describe, expect, it } from "vitest";
import { sheetWorkbookProblem } from "./validate.ts";

const good = () => [
  {
    id: "sh_a", title: "数据", frozenRows: 1, frozenCols: 0, colWidths: { 0: 120 }, rowHeights: { 2: 30 },
    rows: [[{ raw: "项目", bold: true, align: "center" }, null], null, [{ raw: "=A1", textColor: "#336699", bgColor: "subtle", displayFormat: "percent", tone: "muted", format: "number", italic: false, wrap: true }]],
    merges: [{ range: "A1:B1" }],
    conditionalFormats: [{ id: "cf", range: "A1:A9", rule: { kind: "cell", op: "between", a: "1", b: "'数据'!B2" }, style: { ink: "status-ok", fill: "ok-soft", bold: true } }],
    filter: { range: "A1:B9", criteria: { 0: { values: ["x"], op: "contains", arg: "y" } } },
    charts: [{ id: "c1", kind: "bar", source: "'数据'!A1:B4", anchor: { row: 1, col: 3, w: 4, h: 6 }, title: "图" }],
    hiddenRows: [3], hiddenCols: [], extraFutureKey: { anything: true },
  },
  { id: "sh_b", title: "汇总", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [] },
];

describe("sheetWorkbookProblem · strict full-workbook check", () => {
  it("accepts a complete workbook (empty cells, row holes, legacy hex colours, every optional field)", () => {
    expect(sheetWorkbookProblem(good())).toBeNull();
  });
  const BAD: Array<[string, (w: any[]) => unknown]> = [
    ["not an array", () => ({})],
    ["empty", () => []],
    ["raw is a number", (w) => (w[0].rows[0][0].raw = 12)],
    ["raw missing", (w) => delete w[0].rows[0][0].raw],
    ["cell is a string", (w) => (w[0].rows[0][0] = "项目")],
    ["row is an object", (w) => (w[0].rows[0] = { 0: { raw: "x" } })],
    ["bold is a string", (w) => (w[0].rows[0][0].bold = "yes")],
    ["align unknown", (w) => (w[0].rows[0][0].align = "middle")],
    ["textColor unknown", (w) => (w[0].rows[2][0].textColor = "red")],
    ["displayFormat unknown", (w) => (w[0].rows[2][0].displayFormat = "money")],
    ["title number", (w) => (w[0].title = 7)],
    ["title blank", (w) => (w[0].title = "  ")],
    ["id empty", (w) => (w[0].id = "")],
    ["frozenRows negative", (w) => (w[0].frozenRows = -1)],
    ["frozenCols fractional", (w) => (w[0].frozenCols = 0.5)],
    ["colWidths string", (w) => (w[0].colWidths = { 0: "wide" })],
    ["colWidths non-index key", (w) => (w[0].colWidths = { a: 10 })],
    ["rowHeights NaN", (w) => (w[0].rowHeights = { 0: Number.NaN })],
    ["merge without range", (w) => (w[0].merges = [{}])],
    ["merge range invalid", (w) => (w[0].merges = [{ range: "not a range" }])],
    ["cf unknown rule", (w) => (w[0].conditionalFormats[0].rule = { kind: "bogus" })],
    ["cf operand number", (w) => (w[0].conditionalFormats[0].rule.a = 5)],
    ["cf style ink unknown", (w) => (w[0].conditionalFormats[0].style.ink = "blue")],
    ["filter criteria values not strings", (w) => (w[0].filter.criteria[0].values = [1])],
    ["chart anchor negative", (w) => (w[0].charts[0].anchor.row = -1)],
    ["chart kind unknown", (w) => (w[0].charts[0].kind = "radar")],
    ["hiddenRows fraction", (w) => (w[0].hiddenRows = [1.5])],
    ["duplicate tab id", (w) => (w[1].id = "sh_a")],
    ["duplicate title (case-insensitive)", (w) => (w[1].title = "数据")],
  ];
  for (const [label, breakIt] of BAD) {
    it(`refuses: ${label}`, () => {
      const w = good();
      const replaced = breakIt(w as any[]);
      const target = label === "not an array" || label === "empty" ? replaced : w;
      expect(sheetWorkbookProblem(target)).toEqual(expect.any(String));
    });
  }
});
