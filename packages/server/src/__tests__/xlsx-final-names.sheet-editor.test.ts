import ExcelJS from "exceljs";
import { applySheetOps, createSheetEngine, isError, quoteSheetName, type SheetTab } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { exportWorkbookXlsx, importWorkbookXlsx } from "../runtime/sheet/xlsx-exceljs.ts";

/**
 * 6.2 Astra final review · #3 / #4: Excel sheet names written on export are ALWAYS legal (≤ 31 chars, no leading /
 * trailing apostrophe, no illegal char, non-empty, unique, not "History") even when truncation or de-duplication
 * exposes an inner apostrophe; formulas are rewritten to the final names; titles with double quotes round-trip.
 */
const tab = (id: string, title: string, grid: string[][]): SheetTab => ({ id, title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });
const value = (tabs: SheetTab[], id: string, r: number, c: number) => {
  const v = createSheetEngine(tabs).getValue(id, r, c);
  return isError(v) ? v.code : v;
};
const XML_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const legal = (n: string) =>
  n.length > 0 && n.length <= 31 && !n.startsWith("'") && !n.endsWith("'") && !/[\\/:*?[\]]/.test(n) && !XML_BAD.test(n) && n.toLowerCase() !== "history";

// 34 chars; position 31 (index 30) is an apostrophe → a naive 31-char cut ends with '
const Q31 = `${"区".repeat(30)}'尾巴三`;
const Q31_TWIN = `${"区".repeat(30)}'另外的`;
// de-duplication suffix cut lands right after an apostrophe
const Q29 = `${"表".repeat(28)}'甲乙丙丁戊`;
const Q29_TWIN = `${"表".repeat(28)}'甲乙丙丁己`;

function workbook(titles: string[], direct = false): SheetTab[] {
  if (direct) {
    // titles the editor itself refuses (e.g. from an imported file): built as is, formulas quoted per the grammar
    return [...titles.map((t, i) => tab(`d${i}`, t, [["12"]])), tab("s", "汇总", [titles.map((t) => `=${quoteSheetName(t)}!A1`)])];
  }
  const data = titles.map((t, i) => tab(`d${i}`, `T${i}`, [["12"]]));
  const sum = tab("s", "汇总", [titles.map((_, i) => `=T${i}!A1`)]);
  const out = applySheetOps([...data, sum], titles.map((title, i) => ({ op: "rename_sheet" as const, sheet: { id: `d${i}` }, title })));
  if (!out.ok) throw new Error(out.reason);
  return out.sheets;
}

const CASES: Array<[string, string[], boolean?]> = [
  ["34-char title whose 31st char is an apostrophe", [Q31]],
  ["…and its truncated twin (de-duplicated)", [Q31, Q31_TWIN]],
  ["de-dup cut right after an apostrophe", [Q29, Q29_TWIN, `${Q29}X`]],
  ["leading / trailing apostrophes and illegal chars (imported titles)", ["'头'", "a/b:c*d?e[f]", "History", "''''", "尾'"], true],
  ["double quotes in the title", ['数"据"表', `Bob's "表"`]],
  // R8: XML 1.0 forbids U+FFFE / U+FFFF and lone surrogates (ExcelJS writes them raw / as U+FFFD → unreadable or colliding)
  ["U+FFFE / U+FFFF in titles", ["数据\uFFFE表", "数据\uFFFF表", "\uFFFF"]],
  ["lone surrogates collide with U+FFFD / '_' titles", ["表\uD800", "表\uFFFD", "表\uDC00", "表_", "\uD83D"]],
  ["31-unit cut keeps surrogate pairs whole, illegal chars cleaned before the cut", [`${"表".repeat(29)}😀尾`, `\uFFFF${"表".repeat(30)}'尾`]],
];

describe("XLSX export: final sheet names are legal and formulas follow them", () => {
  for (const [name, titles, direct] of CASES) {
    it(`${name}: export succeeds, names legal + unique, export → import keeps every value 12`, async () => {
      const tabs = workbook(titles, direct);
      const sumIdx = tabs.length - 1;
      titles.forEach((_, i) => expect(value(tabs, "s", 0, i)).toBe(12));
      const buf = await exportWorkbookXlsx(tabs);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as unknown as ArrayBuffer);
      const names = wb.worksheets.map((w) => w.name);
      expect(names.every(legal), JSON.stringify(names)).toBe(true);
      expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
      const back = await importWorkbookXlsx(buf, { timeoutMs: 60_000 });
      expect(back.ok).toBe(true);
      if (!back.ok) return;
      const backNames = back.sheets.map((t) => t.title);
      expect(backNames.every(legal), JSON.stringify(backNames)).toBe(true);
      expect(new Set(backNames.map((n) => n.toLowerCase())).size).toBe(backNames.length);
      const s = back.sheets[sumIdx]!;
      expect(titles.map((_, i) => value(back.sheets, s.id, 0, i))).toEqual(titles.map(() => 12));
    });
  }
});

describe("XLSX export: cell text XML 1.0 cannot carry never makes the file unreadable (R8 adjacent boundary)", () => {
  it("U+FFFE / U+FFFF / lone surrogates in literals, formula strings and conditional-format text → U+FFFD, import ok", async () => {
    const t: SheetTab = {
      ...tab("a", "数据", [["a￿b", "x\uD800", '="q￾"&"r"', "7"]]),
      conditionalFormats: [{ id: "cf1", range: "A1:A1", rule: { kind: "text_contains", text: "a￿" }, style: { bold: true } }],
    } as SheetTab;
    const buf = await exportWorkbookXlsx([t]);
    const back = await importWorkbookXlsx(buf, { timeoutMs: 60_000 });
    expect(back.ok, JSON.stringify(back)).toBe(true);
    if (!back.ok) return;
    const tabs = back.sheets;
    const id = tabs[0]!.id;
    expect([0, 1, 2, 3].map((c) => value(tabs, id, 0, c))).toEqual(["a�b", "x�", "q�r", 7]);
  });
});

/*
 * R9 #2 · on import the Excel compatibility prefixes (`_xlfn.` / `_xlws.`) are stripped ONLY from function identifiers
 * (`_xlfn.MAXIFS(`), never from a sheet name (quoted or not) nor from a string literal.
 */
async function importFormulas(sheets: Array<{ name: string; cells: Array<[string, string | number | { formula: string }]> }>) {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    for (const [addr, v] of s.cells) ws.getCell(addr).value = v as ExcelJS.CellValue;
  }
  const back = await importWorkbookXlsx(Buffer.from(await wb.xlsx.writeBuffer()), { timeoutMs: 60_000 });
  expect(back.ok, JSON.stringify(back)).toBe(true);
  if (!back.ok) throw new Error("import failed");
  return back.sheets;
}

describe("XLSX import: compatibility prefixes are stripped from function names only (R9 #2)", () => {
  it("function: _xlfn.MAXIFS( / _xlfn._xlws.-style nesting → MAXIFS( and evaluates", async () => {
    const tabs = await importFormulas([{ name: "数据", cells: [["A1", 5], ["A2", 12], ["B1", "x"], ["B2", "x"], ["C1", { formula: '_xlfn.MAXIFS(A1:A2,B1:B2,"x")' }], ["C2", { formula: "_xlfn._xlws.SUM(A1:A2)" }]] }]);
    const t = tabs[0]!;
    expect(t.rows[0]![2]!.raw).toBe('=MAXIFS(A1:A2,B1:B2,"x")');
    expect(t.rows[1]![2]!.raw).toBe("=SUM(A1:A2)");
    expect(value(tabs, t.id, 0, 2)).toBe(12);
    expect(value(tabs, t.id, 1, 2)).toBe(17);
  });

  it("string literal: \"_xlfn.\" inside a string stays verbatim", async () => {
    const tabs = await importFormulas([{ name: "数据", cells: [["A1", { formula: '"_xlfn.SUM(1)"&"|_xlws.x"' }]] }]);
    expect(tabs[0]!.rows[0]![0]!.raw).toBe('="_xlfn.SUM(1)"&"|_xlws.x"');
    expect(value(tabs, tabs[0]!.id, 0, 0)).toBe("_xlfn.SUM(1)|_xlws.x");
  });

  for (const title of ['_xlfn.数据"表', "_xlfn.abc", "_xlws.SUM", "x_xlfn.y"]) {
    it(`sheet reference: rename to ${JSON.stringify(title)} → export → import keeps the reference (value 12)`, async () => {
      const tabs = workbook([title]);
      expect(value(tabs, "s", 0, 0)).toBe(12);
      const back = await importWorkbookXlsx(await exportWorkbookXlsx(tabs), { timeoutMs: 60_000 });
      expect(back.ok).toBe(true);
      if (!back.ok) return;
      expect(back.sheets[0]!.title).toBe(title);
      const s = back.sheets[back.sheets.length - 1]!;
      expect(s.rows[0]![0]!.raw).toContain(title.replace(/'/g, "''"));
      expect(value(back.sheets, s.id, 0, 0)).toBe(12);
    });
  }

  it("mixed: function prefix stripped, same prefix in a quoted sheet name and a string kept", async () => {
    const tabs = await importFormulas([
      { name: "_xlfn.源", cells: [["A1", 12], ["B1", "k"]] },
      { name: "汇总", cells: [["A1", { formula: `_xlfn.MAXIFS('_xlfn.源'!A1:A1,'_xlfn.源'!B1:B1,"k")&"_xlfn."` }]] },
    ]);
    expect(tabs[1]!.rows[0]![0]!.raw).toBe(`=MAXIFS('_xlfn.源'!A1:A1,'_xlfn.源'!B1:B1,"k")&"_xlfn."`);
    expect(value(tabs, tabs[1]!.id, 0, 0)).toBe("12_xlfn.");
  });
});

describe("XLSX import: external-link detection is lexed (R9 #2 adjacent)", () => {
  it("a '[' inside a string after a sheet name holding a double quote is not an external link", async () => {
    const tabs = await importFormulas([
      { name: 'x"y', cells: [["A1", 12]] },
      { name: "汇总", cells: [["A1", { formula: `'x"y'!A1&"[z]"` }], ["A2", { formula: "[1]Sheet1!A1" }]] },
    ]);
    expect(tabs[1]!.rows[0]![0]!.raw).toBe(`='x"y'!A1&"[z]"`);
    expect(value(tabs, tabs[1]!.id, 0, 0)).toBe("12[z]");
    expect(tabs[1]!.rows[1]![0]!.raw).toBe("#REF!");
  });
});

/*
 * R9 #3 · conditional-format operands are formulas too: export rewrites their sheet references to the FINAL written
 * names (truncation + de-duplication), the editor's rename_sheet rewrites them, import strips function prefixes only.
 */
describe("conditional-format formulas follow the final sheet names (R9 #3)", () => {
  const cfTab = (operands: string[]): SheetTab => ({
    ...tab("cf", "规则", [["1"]]),
    conditionalFormats: operands.map((a, i) => ({ id: `cf${i}`, range: "A1:A1", rule: { kind: "cell", op: "gt", a }, style: { bold: true } })),
  }) as SheetTab;
  const cfFormulae = async (buf: Buffer | Uint8Array, sheetName: string) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet(sheetName)!;
    const blocks = (ws as unknown as { conditionalFormattings?: Array<{ rules: Array<{ formulae?: string[] }> }> }).conditionalFormattings ?? [];
    return { names: wb.worksheets.map((w) => w.name), formulae: blocks.flatMap((b) => b.rules.flatMap((r) => r.formulae ?? [])) };
  };

  for (const [label, titles] of [
    ["31st-char apostrophe (truncated)", [Q31]],
    ["truncated twins (de-duplicated)", [Q31, Q31_TWIN]],
    ["de-dup cut after an apostrophe", [Q29, Q29_TWIN]],
  ] as const) {
    it(`${label}: written CF formulae name the written sheets; export → import keeps them pointing at the imported tabs`, async () => {
      const data = titles.map((t, i) => tab(`d${i}`, t, [["12"]]));
      const operands = titles.map((t) => `${quoteSheetName(t)}!A1`);
      const tabs = [...data, cfTab(operands)];
      const buf = await exportWorkbookXlsx(tabs);
      const { names, formulae } = await cfFormulae(buf, "规则");
      expect(formulae).toHaveLength(titles.length);
      formulae.forEach((f, i) => expect(f.replace(/^=/, "")).toBe(`${quoteSheetName(names[i]!)}!A1`));
      const back = await importWorkbookXlsx(buf, { timeoutMs: 60_000 });
      expect(back.ok).toBe(true);
      if (!back.ok) return;
      const rules = back.sheets[back.sheets.length - 1]!.conditionalFormats ?? [];
      rules.forEach((cf, i) => expect((cf.rule as { a: string }).a).toBe(`${quoteSheetName(back.sheets[i]!.title)}!A1`));
    });
  }

  it("between operands (a and b) are both rewritten", async () => {
    const tabs = [tab("d0", Q31, [["12"]]), { ...cfTab([]), conditionalFormats: [{ id: "cfb", range: "A1:A1", rule: { kind: "cell", op: "between", a: `${quoteSheetName(Q31)}!A1`, b: `${quoteSheetName(Q31)}!A1+1` }, style: { bold: true } }] } as SheetTab];
    const buf = await exportWorkbookXlsx(tabs);
    const { names, formulae } = await cfFormulae(buf, "规则");
    expect(formulae.map((f) => f.replace(/^=/, ""))).toEqual([`${quoteSheetName(names[0]!)}!A1`, `${quoteSheetName(names[0]!)}!A1+1`]);
  });

  it("editor rename_sheet rewrites CF operands on every tab", () => {
    const tabs = [tab("d0", "旧名", [["12"]]), cfTab(["旧名!A1", `"旧名!A1"`, "5"])];
    const out = applySheetOps(tabs, [{ op: "rename_sheet", sheet: { id: "d0" }, title: `新'名"表` }]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const ops = (out.sheets[1]!.conditionalFormats ?? []).map((cf) => (cf.rule as { a: string }).a);
    expect(ops).toEqual([`${quoteSheetName(`新'名"表`)}!A1`, `"旧名!A1"`, "5"]);
  });

  it("import: CF formula keeps a '_xlfn.' sheet name and a string, strips only a function prefix", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("_xlfn.源").getCell("A1").value = 12;
    const ws = wb.addWorksheet("规则");
    ws.getCell("A1").value = 1;
    ws.addConditionalFormatting({ ref: "A1:A1", rules: [{ type: "cellIs", operator: "greaterThan", priority: 1, formulae: [`_xlfn.MAXIFS('_xlfn.源'!A1:A1,'_xlfn.源'!A1:A1,">0")`], style: {} } as unknown as ExcelJS.ConditionalFormattingRule] });
    const back = await importWorkbookXlsx(Buffer.from(await wb.xlsx.writeBuffer()), { timeoutMs: 60_000 });
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect((back.sheets[1]!.conditionalFormats![0]!.rule as { a: string }).a).toBe(`MAXIFS('_xlfn.源'!A1:A1,'_xlfn.源'!A1:A1,">0")`);
  });
});
