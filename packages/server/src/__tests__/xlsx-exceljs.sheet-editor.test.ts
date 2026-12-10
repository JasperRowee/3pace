import ExcelJS from "exceljs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { SheetTab } from "@3pace/shared";
import { XLSX_LIMITS, exportWorkbookXlsx, importWorkbookXlsx, prescanXlsx } from "../runtime/sheet/xlsx-exceljs.ts";
import { writeZip } from "../runtime/xlsx-codec.ts";

/**
 * Track 2 · ExcelJS (MIT) multi-sheet high-fidelity xlsx import / export.
 * Fidelity: values, formulas (with cached results from the shared engine), cross-sheet refs, merges, widths, heights,
 * freeze panes, bold / italic / wrap / align, number formats, filters, conditional formats, hidden rows / cols.
 * Colours are quantised to the Swiss monochrome token set (never raw hex). Untrusted uploads are prescanned
 * (size, entry count, inflated size, ratio, path traversal, macros, encryption) before ExcelJS sees them.
 */

const tab = (over: Partial<SheetTab> & Pick<SheetTab, "id" | "title" | "rows">): SheetTab => ({
  frozenRows: 0, frozenCols: 0, colWidths: {}, ...over,
});

function sampleWorkbook(): SheetTab[] {
  return [
    tab({
      id: "sh_sales", title: "销售 2026", frozenRows: 1, frozenCols: 1,
      colWidths: { 0: 120, 1: 96 }, rowHeights: { 0: 32 },
      rows: [
        [{ raw: "地区", bold: true, bgColor: "subtle", align: "center" }, { raw: "金额", bold: true }, { raw: "占比", bold: true }, { raw: "日期" }],
        [{ raw: "华东" }, { raw: "100", displayFormat: "currency_cny" }, { raw: "=B2/B4", displayFormat: "percent" }, { raw: "46000", displayFormat: "date" }],
        [{ raw: "华南", italic: true, textColor: "status-danger" }, { raw: "300" }, { raw: "=B3/B4", displayFormat: "percent" }, { raw: "'=不是公式" }],
        [{ raw: "合计", wrap: true }, { raw: "=SUM(B2:B3)*(1+Rates!A1)" }, { raw: "TRUE" }, { raw: "#N/A" }],
      ],
      merges: [{ range: "C5:D5" }],
      filter: { range: "A1:C3", criteria: {} },
      conditionalFormats: [{ id: "cf1", range: "B2:B3", rule: { kind: "cell", op: "gt", a: "150" }, style: { fill: "warn-soft", bold: true } }],
      hiddenRows: [5],
      hiddenCols: [6],
    }),
    tab({ id: "sh_rates", title: "Rates", rows: [[{ raw: "0.1" }]] }),
  ];
}

const cellsOf = (t: SheetTab) => t.rows.map((r) => r.map((c) => c.raw));

describe("exportWorkbookXlsx → ExcelJS-readable workbook", () => {
  it("writes every sheet with values, formulas + cached results, styles, layout and formats", async () => {
    const buf = Buffer.from(await exportWorkbookXlsx(sampleWorkbook())) as unknown as ExcelJS.Buffer;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["销售 2026", "Rates"]);
    const ws = wb.getWorksheet("销售 2026")!;
    expect(ws.getCell("B2").value).toBe(100);
    expect(ws.getCell("B4").value).toMatchObject({ formula: "SUM(B2:B3)*(1+Rates!A1)" });
    expect((ws.getCell("B4").value as { result: number }).result).toBeCloseTo(440, 9);
    expect(ws.getCell("C2").value).toMatchObject({ formula: "B2/B4" });
    expect((ws.getCell("C2").value as { result: number }).result).toBeCloseTo(100 / 440, 10);
    expect(ws.getCell("C2").numFmt).toMatch(/%/);
    expect(ws.getCell("B2").numFmt).toMatch(/¥/);
    expect(ws.getCell("D2").numFmt).toMatch(/yy/);
    expect(ws.getCell("D3").value).toBe("=不是公式");
    expect(ws.getCell("C4").value).toBe(true);
    expect(ws.getCell("D4").value).toMatchObject({ error: "#N/A" });
    expect(ws.getCell("A1").font?.bold).toBe(true);
    expect(ws.getCell("A1").alignment?.horizontal).toBe("center");
    expect(ws.getCell("A3").font?.italic).toBe(true);
    expect(ws.getCell("A4").alignment?.wrapText).toBe(true);
    expect(ws.views[0]).toMatchObject({ state: "frozen", xSplit: 1, ySplit: 1 });
    expect(ws.getColumn(1).width).toBeGreaterThan(14);
    expect(ws.getRow(1).height).toBeCloseTo(24, 0);
    expect(ws.model.merges).toContain("C5:D5");
    expect(ws.autoFilter).toBe("A1:C3");
    expect(ws.getRow(6).hidden).toBe(true);
    expect(ws.getColumn(7).hidden).toBe(true);
    const cf = (ws as unknown as { conditionalFormattings: Array<{ ref: string; rules: Array<{ type: string; operator?: string }> }> }).conditionalFormattings;
    expect(cf[0]).toMatchObject({ ref: "B2:B3", rules: [{ type: "cellIs", operator: "greaterThan" }] });
  });

  it("sanitises and de-duplicates sheet names Excel would reject", async () => {
    const buf = await exportWorkbookXlsx([
      tab({ id: "a", title: "a/b:c*?[x]", rows: [[{ raw: "1" }]] }),
      tab({ id: "b", title: "A_B_C__x_", rows: [] }),
      tab({ id: "c", title: "x".repeat(40), rows: [] }),
    ]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    const names = wb.worksheets.map((w) => w.name);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(3);
    for (const n of names) {
      expect(n.length).toBeLessThanOrEqual(31);
      expect(n).not.toMatch(/[\\/:*?[\]]/);
    }
  });
});

describe("importWorkbookXlsx ← xlsx", () => {
  it("round-trips the 3pace workbook (multi-sheet, formulas, layout, formats, conditional formats)", async () => {
    const out = await importWorkbookXlsx(await exportWorkbookXlsx(sampleWorkbook()));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const [sales, rates] = out.sheets;
    expect(out.sheets.map((s) => s.title)).toEqual(["销售 2026", "Rates"]);
    expect(new Set(out.sheets.map((s) => s.id)).size).toBe(2);
    expect(cellsOf(sales!).slice(0, 4)).toEqual([
      ["地区", "金额", "占比", "日期"],
      ["华东", "100", "=B2/B4", "46000"],
      ["华南", "300", "=B3/B4", "'=不是公式"],
      ["合计", "=SUM(B2:B3)*(1+Rates!A1)", "TRUE", "#N/A"],
    ]);
    expect(cellsOf(rates!)).toEqual([["0.1"]]);
    expect(sales!.rows[0]![0]).toMatchObject({ bold: true, align: "center", bgColor: "subtle" });
    expect(sales!.rows[2]![0]).toMatchObject({ italic: true, textColor: "status-danger" });
    expect(sales!.rows[3]![0]).toMatchObject({ wrap: true });
    expect(sales!.rows[1]![1]!.displayFormat).toBe("currency_cny");
    expect(sales!.rows[1]![2]!.displayFormat).toBe("percent");
    expect(sales!.rows[1]![3]!.displayFormat).toBe("date");
    expect(sales).toMatchObject({ frozenRows: 1, frozenCols: 1, merges: [{ range: "C5:D5" }], filter: { range: "A1:C3", criteria: {} }, hiddenRows: [5], hiddenCols: [6] });
    expect(Math.abs(sales!.colWidths[0]! - 120)).toBeLessThanOrEqual(8);
    expect(Math.abs(sales!.rowHeights![0]! - 32)).toBeLessThanOrEqual(2);
    expect(sales!.conditionalFormats).toEqual([
      expect.objectContaining({ range: "B2:B3", rule: { kind: "cell", op: "gt", a: "150" }, style: expect.objectContaining({ fill: "warn-soft", bold: true }) }),
    ]);
  });

  it("reads foreign workbooks: hex colours become tokens, dates become serials, rich text / hyperlinks become text", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Data");
    ws.getCell("A1").value = "Blue header";
    ws.getCell("A1").font = { bold: true, color: { argb: "FF1A73E8" } };
    ws.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1A73E8" } };
    ws.getCell("B1").value = { richText: [{ text: "富" }, { text: "文本", font: { bold: true } }] };
    ws.getCell("C1").value = { text: "官网", hyperlink: "javascript:alert(1)" };
    ws.getCell("D1").value = new Date(Date.UTC(2026, 0, 2));
    ws.getCell("E1").value = { formula: "[1]Other!A1*2", result: 4 } as ExcelJS.CellFormulaValue;
    ws.getCell("F1").value = { formula: "A2+1", result: 2 } as ExcelJS.CellFormulaValue;
    ws.getCell("F2").value = { sharedFormula: "F1", result: 3 } as ExcelJS.CellSharedFormulaValue;
    ws.getCell("A2").value = 1;
    ws.getCell("A3").value = 2;
    ws.getCell("G1").value = "=looks like formula";
    ws.getCell("H1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFC7CE" } };
    ws.getCell("H1").value = "bad";
    const out = await importWorkbookXlsx(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const r0 = out.sheets[0]!.rows[0]!;
    expect(r0[0]!.raw).toBe("Blue header");
    const json = JSON.stringify(out.sheets);
    expect(json).not.toMatch(/#?1A73E8/i);
    expect(json).not.toMatch(/"#?[0-9a-f]{6,8}"/i);
    expect(["ink-primary", "ink-secondary", "ink-tertiary", undefined]).toContain(r0[0]!.textColor);
    expect(r0[1]!.raw).toBe("富文本");
    expect(r0[2]!.raw).toBe("官网");
    expect(r0[3]).toMatchObject({ raw: "46024", displayFormat: "date" });
    expect(r0[4]!.raw).toBe("#REF!");
    expect(r0[5]!.raw).toBe("=A2+1");
    expect(out.sheets[0]!.rows[1]![5]!.raw).toBe("=A3+1");
    expect(r0[6]!.raw).toBe("'=looks like formula");
    expect(r0[7]!.bgColor).toBe("danger-soft");
    expect(out.warnings.join(" ")).toMatch(/外部/);
  });
});

describe("prescanXlsx · untrusted upload guards (before ExcelJS)", () => {
  const ok = async () => Buffer.from(await new ExcelJS.Workbook().xlsx.writeBuffer());

  it("accepts a normal workbook", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("S").getCell("A1").value = 1;
    expect(prescanXlsx(Buffer.from(await wb.xlsx.writeBuffer()))).toEqual({ ok: true });
  });

  it.each([
    ["not a zip", () => Buffer.from("hello world, not a zip"), "BAD_FILE"],
    ["legacy / encrypted OLE container", () => Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(600)]), "ENCRYPTED_OR_LEGACY"],
    ["path traversal entry", () => writeZip([{ name: "../../evil.xml", data: Buffer.from("x") }, { name: "[Content_Types].xml", data: Buffer.from("<Types/>") }]), "UNSAFE_ENTRY"],
    ["absolute entry", () => writeZip([{ name: "xl/../../../etc/passwd", data: Buffer.from("x") }]), "UNSAFE_ENTRY"],
    ["backslash entry", () => writeZip([{ name: "xl\\..\\evil.xml", data: Buffer.from("x") }]), "UNSAFE_ENTRY"],
    ["macro project", () => writeZip([{ name: "[Content_Types].xml", data: Buffer.from("<Types/>") }, { name: "xl/vbaProject.bin", data: Buffer.from("vba") }]), "MACRO"],
    ["too many entries", () => writeZip(Array.from({ length: XLSX_LIMITS.maxEntries + 1 }, (_, i) => ({ name: `xl/e${i}.xml`, data: Buffer.from("x") }))), "LIMIT"],
    ["compression bomb (ratio)", () => writeZip([{ name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(30 * 1024 * 1024) }]), "ZIP_BOMB"],
  ] as const)("rejects %s", (_n, make, code) => {
    expect(prescanXlsx(make())).toMatchObject({ ok: false, code });
  });

  it("rejects a header that lies about the inflated size", () => {
    const zip = writeZip([{ name: "xl/worksheets/sheet1.xml", data: Buffer.from("a".repeat(5000)) }]);
    // patch both declared uncompressed sizes (local @22, central @24) down to 10 bytes
    zip.writeUInt32LE(10, 22);
    const cen = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt32LE(10, cen + 24);
    expect(prescanXlsx(zip)).toMatchObject({ ok: false, code: "ZIP_BOMB" });
  });

  it("rejects an oversized upload without reading it", async () => {
    const big = Buffer.alloc(XLSX_LIMITS.maxBytes + 1);
    big.write("PK\u0003\u0004", 0, "latin1");
    expect(prescanXlsx(big)).toMatchObject({ ok: false, code: "TOO_LARGE" });
    expect(await importWorkbookXlsx(big)).toMatchObject({ ok: false, code: "TOO_LARGE" });
    expect((await ok()).length).toBeGreaterThan(0);
  });

  it("importWorkbookXlsx refuses before parsing and enforces the sheet / row caps", async () => {
    expect(await importWorkbookXlsx(writeZip([{ name: "../x", data: Buffer.from("x") }]))).toMatchObject({ ok: false, code: "UNSAFE_ENTRY" });
    const wb = new ExcelJS.Workbook();
    for (let i = 0; i < XLSX_LIMITS.maxSheets + 1; i++) wb.addWorksheet(`S${i}`);
    expect(await importWorkbookXlsx(Buffer.from(await wb.xlsx.writeBuffer()))).toMatchObject({ ok: false, code: "LIMIT" });
    // deflate sanity: the bomb fixture really is a high-ratio entry
    expect(deflateRawSync(Buffer.alloc(1 << 20)).length).toBeLessThan(1 << 14);
  });
});
