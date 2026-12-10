/**
 * Track 2 · multi-sheet high-fidelity xlsx import / export on ExcelJS (MIT).
 *
 * Fidelity: values, formulas (cached results from the shared 3pace engine), cross-sheet references, merges, column
 * widths, row heights, freeze panes, bold / italic / wrap / alignment, number formats, auto-filter range, conditional
 * formats and hidden rows / columns. Colours are quantised onto the Swiss monochrome token set (never raw hex).
 * Charts stay 3pace-only (ExcelJS cannot write chart parts); hyperlinks import as their text.
 *
 * Untrusted uploads go through `prescanXlsx` first — size, entry count, real inflated size (headers are not trusted),
 * compression ratio, path traversal, macros and encryption — so ExcelJS never parses a hostile container.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { inflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import {
  ERROR_CODES,
  SHEET_OP_LIMITS,
  SheetError,
  createSheetEngine,
  fillFromHex,
  inkFromHex,
  parseA1Range,
  parseLiteral,
  renameSheetRefs,
  splitFormulaStrings,
  stripExcelFunctionPrefixes,
  type SheetCell,
  type SheetConditionalFormat,
  type SheetConditionalRule,
  type SheetDisplayFormat,
  type SheetFill,
  type SheetInk,
  type SheetTab,
} from "@3pace/shared";

// local id helper (same shape as permissions.makeId) so the import worker loads only this module's graph
const makeId = (prefix: string): string => `${prefix}_${randomUUID().slice(0, 8)}`;

export const XLSX_LIMITS = {
  maxBytes: 20 * 1024 * 1024,
  maxEntries: 10_000,
  maxInflatedBytes: 200 * 1024 * 1024,
  /** inflated / compressed, checked per large entry and for the whole archive */
  maxRatio: 100,
  ratioMinEntryBytes: 1024 * 1024,
  timeoutMs: 15_000,
  maxSheets: SHEET_OP_LIMITS.maxSheets,
  maxRows: SHEET_OP_LIMITS.maxRows,
  maxCols: SHEET_OP_LIMITS.maxCols,
  maxCells: 2_000_000,
} as const;

export type XlsxFailureCode = "BAD_FILE" | "TOO_LARGE" | "ENCRYPTED_OR_LEGACY" | "UNSAFE_ENTRY" | "MACRO" | "ZIP_BOMB" | "LIMIT" | "TIMEOUT" | "WORKER_UNAVAILABLE";
export type XlsxFailure = { ok: false; code: XlsxFailureCode; message: string };

const fail = (code: XlsxFailureCode, message: string): XlsxFailure => ({ ok: false, code, message });

/* ------------------------------------------------------------------------------------------------------------ */
/* prescan                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------ */

const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

function unsafeEntryName(name: string): boolean {
  return (
    name.length === 0 ||
    name.includes("\\") ||
    name.includes("\0") ||
    name.startsWith("/") ||
    /^[a-z]:/i.test(name) ||
    name.split("/").some((seg) => seg === "..")
  );
}

/** Zip container checks before any parser sees the bytes. Inflates every entry once, bounded by its declared size. */
export function prescanXlsx(buf: Buffer): { ok: true } | XlsxFailure {
  if (buf.length > XLSX_LIMITS.maxBytes) return fail("TOO_LARGE", `文件超过 ${XLSX_LIMITS.maxBytes / 1024 / 1024}MB 上限`);
  if (buf.length >= 8 && buf.subarray(0, 8).equals(OLE_MAGIC)) {
    return fail("ENCRYPTED_OR_LEGACY", "不支持加密工作簿或旧版 .xls 文件，请另存为未加密的 .xlsx");
  }
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) return fail("BAD_FILE", "不是有效的 .xlsx 文件");
  let eocd = -1;
  for (let i = buf.length - 22, min = Math.max(0, buf.length - 22 - 0xffff); i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return fail("BAD_FILE", "不是有效的 .xlsx 文件（缺少目录）");
  const count = buf.readUInt16LE(eocd + 10);
  if (count > XLSX_LIMITS.maxEntries) return fail("LIMIT", `压缩包条目过多（>${XLSX_LIMITS.maxEntries}）`);
  let p = buf.readUInt32LE(eocd + 16);
  let declaredTotal = 0;
  let compressedTotal = 0;
  const entries: Array<{ name: string; method: number; csize: number; usize: number; start: number }> = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return fail("BAD_FILE", "压缩包目录损坏");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const skip = nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? "utf8" : "latin1");
    p += 46 + skip;
    if (unsafeEntryName(name)) return fail("UNSAFE_ENTRY", `压缩包包含不安全的路径：${name.slice(0, 80)}`);
    if (/(^|\/)vbaProject\.bin$/i.test(name) || /\.(bin)$/i.test(name) && /vba/i.test(name)) return fail("MACRO", "不支持包含宏的工作簿（.xlsm）");
    if (flags & 1) return fail("ENCRYPTED_OR_LEGACY", "不支持加密的压缩条目");
    if (method !== 0 && method !== 8) return fail("BAD_FILE", `不支持的压缩方式 ${method}`);
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) return fail("BAD_FILE", "压缩包条目损坏");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + csize > buf.length) return fail("BAD_FILE", "压缩包条目越界");
    declaredTotal += usize;
    compressedTotal += csize;
    if (declaredTotal > XLSX_LIMITS.maxInflatedBytes) return fail("ZIP_BOMB", "解压后体积超过上限");
    if (usize >= XLSX_LIMITS.ratioMinEntryBytes && usize > Math.max(csize, 1) * XLSX_LIMITS.maxRatio) {
      return fail("ZIP_BOMB", `条目压缩比异常：${name.slice(0, 80)}`);
    }
    entries.push({ name, method, csize, usize, start });
  }
  if (declaredTotal >= XLSX_LIMITS.ratioMinEntryBytes && declaredTotal > Math.max(compressedTotal, 1) * XLSX_LIMITS.maxRatio) {
    return fail("ZIP_BOMB", "压缩比异常");
  }
  for (const e of entries) {
    if (e.method !== 8) {
      if (e.csize !== e.usize) return fail("ZIP_BOMB", `条目大小不一致：${e.name.slice(0, 80)}`);
      continue;
    }
    let out: Buffer;
    try {
      // a header that under-declares the size cannot inflate past it (maxOutputLength throws instead)
      out = inflateRawSync(buf.subarray(e.start, e.start + e.csize), { maxOutputLength: Math.max(e.usize, 1) });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "ERR_BUFFER_TOO_LARGE" || err instanceof RangeError) return fail("ZIP_BOMB", `条目实际体积超过声明：${e.name.slice(0, 80)}`);
      return fail("BAD_FILE", `条目无法解压：${e.name.slice(0, 80)}`);
    }
    if (out.length !== e.usize) return fail("ZIP_BOMB", `条目大小不一致：${e.name.slice(0, 80)}`);
    if (e.name === "[Content_Types].xml" && /macroEnabled/i.test(out.toString("utf8"))) return fail("MACRO", "不支持包含宏的工作簿（.xlsm）");
  }
  return { ok: true };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* tokens ↔ Excel colours / formats                                                                              */
/* ------------------------------------------------------------------------------------------------------------ */

/** Export palette: each hex quantises back onto the same token (inkFromHex / fillFromHex). */
const INK_ARGB: Record<SheetInk, string> = {
  "ink-primary": "FF0D0D0D",
  "ink-secondary": "FF595959",
  "ink-tertiary": "FFA6A6A6",
  "status-ok": "FF1F9D55",
  "status-warn": "FFC27A12",
  "status-danger": "FFD93A3A",
};
const FILL_ARGB: Record<Exclude<SheetFill, "none">, string> = {
  subtle: "FFF0F0F0",
  card: "FFE6E6E6",
  raised: "FFDADADA",
  "ok-soft": "FFE3F3EA",
  "warn-soft": "FFF8EEDD",
  "danger-soft": "FFFBE4E4",
};

const argbToHex = (argb: unknown): string | null =>
  typeof argb === "string" && /^[0-9a-f]{8}$/i.test(argb) ? `#${argb.slice(2)}` : typeof argb === "string" && /^[0-9a-f]{6}$/i.test(argb) ? `#${argb}` : null;

function inkOf(color: unknown): SheetInk | undefined {
  const hex = argbToHex((color as { argb?: unknown } | undefined)?.argb);
  const ink = hex ? inkFromHex(hex) : undefined;
  return ink === "ink-primary" ? undefined : ink;
}
function fillOf(fill: unknown): SheetFill | undefined {
  const f = fill as { type?: string; pattern?: string; fgColor?: { argb?: unknown }; bgColor?: { argb?: unknown } } | undefined;
  if (!f || f.type !== "pattern" || (f.pattern && f.pattern !== "solid")) return undefined;
  const hex = argbToHex(f.fgColor?.argb) ?? argbToHex(f.bgColor?.argb);
  const token = hex ? fillFromHex(hex) : undefined;
  return token === "none" ? undefined : token;
}

const NUMFMT: Record<SheetDisplayFormat, string | null> = {
  plain: null,
  number: "#,##0",
  decimal: "#,##0.00",
  percent: "0.00%",
  currency_cny: '"¥"#,##0.00',
  currency_usd: '"$"#,##0.00',
  date: "yyyy-mm-dd",
  datetime: "yyyy-mm-dd hh:mm",
};

export function numFmtToDisplay(fmt: string | undefined): SheetDisplayFormat | undefined {
  if (!fmt || /^general$/i.test(fmt)) return undefined;
  const bare = fmt.replace(/\[\$-[0-9a-f]+\]/gi, "").replace(/\[[a-z]+\]/gi, "");
  if (/¥|￥|CNY|RMB/i.test(fmt)) return "currency_cny";
  if (/\$/.test(bare.replace(/\[\$[^\]]*\]/g, "")) || /\[\$\$/.test(fmt) || /USD/.test(fmt)) return "currency_usd";
  const unquoted = bare.replace(/"[^"]*"/g, "").replace(/\\./g, "");
  if (/%/.test(unquoted)) return "percent";
  if (/[yd]/i.test(unquoted) || /m{3,}/i.test(unquoted)) return /[hs]/i.test(unquoted) ? "datetime" : "date";
  if (/0\.0/.test(unquoted)) return "decimal";
  if (/#,##0/.test(unquoted)) return "number";
  return undefined;
}

function displayOf(cell: SheetCell): SheetDisplayFormat | undefined {
  if (cell.displayFormat) return cell.displayFormat;
  if (cell.format && cell.format !== "plain") return cell.format;
  return undefined;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* export                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

const DEFAULT_ROW_PT = 15;
const EXCEL_ERRORS = new Set(["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"]);
const excelError = (code: string) => ({ error: (EXCEL_ERRORS.has(code) ? code : "#VALUE!") as ExcelJS.CellErrorValue["error"] });

const EXCEL_NAME_MAX = 31; // UTF-16 units, as Excel / ExcelJS count them
const EXCEL_RESERVED_NAMES = new Set(["history"]);

/**
 * Characters XML 1.0 cannot carry (C0 controls except TAB/LF/CR, U+FFFE, U+FFFF) and lone surrogates: ExcelJS writes
 * the former raw (the file then fails to parse) and the latter as U+FFFD (silently colliding with another title).
 */
const XML_ILLEGAL_SRC = String.raw`[\u0000-\u0008\u000b\u000c\u000e-\u001f\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]`;
/** One rule for cleaning AND validating sheet names: Excel-forbidden chars, all C0 controls, XML-illegal chars. */
const EXCEL_NAME_ILLEGAL_SRC = String.raw`[\\/:*?[\]\u0000-\u001f]|${XML_ILLEGAL_SRC}`;
const EXCEL_NAME_ILLEGAL = new RegExp(EXCEL_NAME_ILLEGAL_SRC);
const XML_ILLEGAL_G = new RegExp(XML_ILLEGAL_SRC, "g");
/** Text written into the package (cell strings, formulas, rule text): XML-illegal chars → U+FFFD, like Excel does. */
const xmlSafe = (s: string) => s.replace(XML_ILLEGAL_G, "\uFFFD");
const xmlSafeValue = <T,>(v: T): T => (typeof v === "string" ? (xmlSafe(v) as T) : v);

/** First `max` UTF-16 units of `s`, never splitting a surrogate pair. */
function cutUtf16(s: string, max: number): string {
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/** True when Excel / ExcelJS accept `name` as a worksheet name. */
export function isLegalExcelSheetName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= EXCEL_NAME_MAX &&
    !name.startsWith("'") &&
    !name.endsWith("'") &&
    !EXCEL_NAME_ILLEGAL.test(name) &&
    !EXCEL_RESERVED_NAMES.has(name.toLowerCase())
  );
}

/**
 * Cleans `raw` into a legal name of at most `max` units: illegal characters → `_`, then cut + strip edge
 * apostrophes REPEATEDLY until stable (a cut can expose an inner apostrophe at the end); "" when nothing is left.
 */
function cleanExcelName(raw: string, max: number): string {
  let name = raw.replace(new RegExp(EXCEL_NAME_ILLEGAL_SRC, "g"), "_"); // before the cut: never cut what gets replaced
  for (;;) {
    const next = cutUtf16(name, max).replace(/^'+|'+$/g, "");
    if (next === name) return name;
    name = next;
  }
}

/** Final Excel names of the tabs: legal (see `isLegalExcelSheetName`) and unique case-insensitively. */
function excelSheetNames(tabs: SheetTab[]): string[] {
  const used = new Set<string>();
  const free = (n: string) => isLegalExcelSheetName(n) && !used.has(n.toLowerCase());
  return tabs.map((t, i) => {
    let base = cleanExcelName(t.title || "", EXCEL_NAME_MAX);
    if (!base) base = `Sheet${i + 1}`;
    if (EXCEL_RESERVED_NAMES.has(base.toLowerCase())) base = cleanExcelName(`${base}_`, EXCEL_NAME_MAX);
    let name = base;
    for (let n = 2; !free(name); n++) {
      const suffix = `~${n}`;
      name = `${cleanExcelName(base, EXCEL_NAME_MAX - suffix.length) || "Sheet"}${suffix}`;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

const CF_OPERATOR: Record<Extract<SheetConditionalRule, { kind: "cell" }>["op"], string> = {
  gt: "greaterThan",
  lt: "lessThan",
  gte: "greaterThanOrEqual",
  lte: "lessThanOrEqual",
  eq: "equal",
  ne: "notEqual",
  between: "between",
};

/** `toExcel`: rewrites an operand formula to the FINAL written sheet names (same mapping as cell formulas). */
function cfRuleToExcel(cf: SheetConditionalFormat, priority: number, toExcel: (formula: string) => string = (f) => f): ExcelJS.ConditionalFormattingRule | null {
  const style: Record<string, unknown> = {};
  if (cf.style.bold || cf.style.ink) style.font = { ...(cf.style.bold ? { bold: true } : {}), ...(cf.style.ink ? { color: { argb: INK_ARGB[cf.style.ink] } } : {}) };
  if (cf.style.fill && cf.style.fill !== "none") style.fill = { type: "pattern", pattern: "solid", bgColor: { argb: FILL_ARGB[cf.style.fill] } };
  const r = cf.rule;
  const base = { priority, style } as Record<string, unknown>;
  switch (r.kind) {
    case "cell":
      return { ...base, type: "cellIs", operator: CF_OPERATOR[r.op], formulae: (r.op === "between" ? [r.a, r.b ?? r.a] : [r.a]).map((f) => xmlSafe(toExcel(f))) } as unknown as ExcelJS.ConditionalFormattingRule;
    case "text_contains":
      return { ...base, type: "containsText", operator: "containsText", text: xmlSafe(r.text) } as unknown as ExcelJS.ConditionalFormattingRule;
    case "duplicate":
      return { ...base, type: "duplicateValues" } as unknown as ExcelJS.ConditionalFormattingRule;
    case "top_n":
      return { ...base, type: "top10", rank: r.n, bottom: !!r.bottom, percent: false } as unknown as ExcelJS.ConditionalFormattingRule;
    case "data_bar":
      return { priority, type: "dataBar", cfvo: [{ type: "min" }, { type: "max" }], color: { argb: "FF6B6B6B" } } as unknown as ExcelJS.ConditionalFormattingRule;
    case "scale":
      return {
        priority,
        type: "colorScale",
        cfvo: [{ type: "min" }, { type: "max" }],
        color: [{ argb: "FFFFFFFF" }, { argb: "FF9A9A9A" }],
      } as unknown as ExcelJS.ConditionalFormattingRule;
    default:
      return null;
  }
}

/** 3pace workbook → .xlsx bytes (all sheets; `activeIndex` becomes the active tab). */
export async function exportWorkbookXlsx(tabs: SheetTab[], opts: { activeIndex?: number } = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "3pace";
  wb.created = new Date(0);
  const engine = createSheetEngine(tabs);
  const names = excelSheetNames(tabs);
  // formulas name sheets by their 3pace titles; Excel names may be truncated (31 chars), de-duplicated or
  // sanitised, so every cross-sheet reference is rewritten to the name actually written (one pass, no chaining)
  const excelNameOf = new Map(tabs.map((t, i) => [t.title.toLowerCase(), names[i]!]));
  const toExcel = (raw: string) => renameSheetRefs(raw, (title) => excelNameOf.get(title.toLowerCase()) ?? null);
  tabs.forEach((t, ti) => {
    const ws = wb.addWorksheet(names[ti]!, {
      views: t.frozenRows > 0 || t.frozenCols > 0 ? [{ state: "frozen", xSplit: t.frozenCols, ySplit: t.frozenRows }] : [{}],
    });
    for (const [c, px] of Object.entries(t.colWidths ?? {})) {
      if (Number.isFinite(px) && px > 0) ws.getColumn(Number(c) + 1).width = Math.round(((px - 5) / 7) * 100) / 100;
    }
    for (const [r, px] of Object.entries(t.rowHeights ?? {})) {
      if (Number.isFinite(px) && px > 0) ws.getRow(Number(r) + 1).height = Math.round(px * 0.75 * 100) / 100;
    }
    t.rows.forEach((row, r) => {
      row.forEach((cell, c) => {
        if (!cell) return;
        const xc = ws.getCell(r + 1, c + 1);
        const raw = cell.raw ?? "";
        if (raw.startsWith("=") && raw.length > 1) {
          const v = engine.getValue(t.id, r, c);
          const result = v instanceof SheetError ? excelError(v.code) : v === null ? undefined : xmlSafeValue(v);
          xc.value = { formula: xmlSafe(toExcel(raw).slice(1)), ...(result !== undefined ? { result } : {}) } as ExcelJS.CellFormulaValue;
        } else if (raw !== "") {
          const lit = parseLiteral(raw);
          xc.value = lit instanceof SheetError ? excelError(lit.code) : xmlSafeValue(lit as string | number | boolean | null);
        }
        const font: Partial<ExcelJS.Font> = {};
        if (cell.bold) font.bold = true;
        if (cell.italic) font.italic = true;
        if (cell.textColor && cell.textColor !== "ink-primary") font.color = { argb: INK_ARGB[cell.textColor] };
        else if (cell.tone === "muted" || cell.tone === "subtle") font.color = { argb: INK_ARGB[cell.tone === "muted" ? "ink-secondary" : "ink-tertiary"] };
        if (Object.keys(font).length) xc.font = font;
        if (cell.bgColor && cell.bgColor !== "none") xc.fill = { type: "pattern", pattern: "solid", fgColor: { argb: FILL_ARGB[cell.bgColor] } };
        if (cell.align || cell.wrap) xc.alignment = { ...(cell.align ? { horizontal: cell.align } : {}), ...(cell.wrap ? { wrapText: true } : {}) };
        const fmt = displayOf(cell);
        const numFmt = fmt ? NUMFMT[fmt] : null;
        if (numFmt) xc.numFmt = numFmt;
      });
    });
    for (const m of t.merges ?? []) {
      try {
        ws.mergeCells(m.range);
      } catch {
        /* overlapping / invalid legacy merge: skip rather than fail the export */
      }
    }
    if (t.filter?.range && parseA1Range(t.filter.range)) ws.autoFilter = t.filter.range;
    (t.conditionalFormats ?? []).forEach((cf, i) => {
      const rule = cfRuleToExcel(cf, i + 1, (f) => toExcel(`=${f}`).slice(1));
      if (rule && parseA1Range(cf.range)) ws.addConditionalFormatting({ ref: cf.range, rules: [rule] });
    });
    for (const r of t.hiddenRows ?? []) {
      const row = ws.getRow(r + 1);
      row.hidden = true;
      // ExcelJS drops a row without cells or height: give an empty hidden row the default height so it is written
      if (!row.height) row.height = DEFAULT_ROW_PT;
    }
    for (const c of t.hiddenCols ?? []) ws.getColumn(c + 1).hidden = true;
  });
  const active = Math.min(Math.max(0, Math.floor(opts.activeIndex ?? 0)), Math.max(0, tabs.length - 1));
  wb.views = [{ x: 0, y: 0, width: 10000, height: 20000, firstSheet: 0, activeTab: active, visibility: "visible" }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/* ------------------------------------------------------------------------------------------------------------ */
/* import                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

const EPOCH_MS = Date.UTC(1899, 11, 30);
const EXTERNAL_REF = /\[[^\]]*\]/;

/** A plain string as raw cell text: anything 3pace would read as non-text (number, bool, error, formula) is quoted. */
function textRaw(s: string): string {
  if (s === "") return "";
  const lit = parseLiteral(s);
  return s.startsWith("=") || lit !== s ? `'${s}` : s;
}

function richToText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && Array.isArray((v as { richText?: unknown }).richText)) {
    return ((v as { richText: Array<{ text?: unknown }> }).richText).map((p) => (typeof p.text === "string" ? p.text : "")).join("");
  }
  return "";
}

interface ImportCtx {
  warnings: Set<string>;
}

function cellRaw(xc: ExcelJS.Cell, ctx: ImportCtx): { raw: string; dateFmt?: SheetDisplayFormat } {
  const v = xc.value as unknown;
  if (v === null || v === undefined) return { raw: "" };
  if (typeof v === "number") return { raw: Number.isFinite(v) ? String(v) : "#NUM!" };
  if (typeof v === "boolean") return { raw: v ? "TRUE" : "FALSE" };
  if (typeof v === "string") return { raw: textRaw(v) };
  if (v instanceof Date) {
    const serial = Math.round(((v.getTime() - EPOCH_MS) / 86_400_000) * 1e8) / 1e8;
    return { raw: String(serial), dateFmt: Number.isInteger(serial) ? "date" : "datetime" };
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("formula" in o || "sharedFormula" in o) {
      const f = typeof xc.formula === "string" ? xc.formula : typeof o.formula === "string" ? o.formula : "";
      if (!f) return { raw: "" };
      // lexed per the grammar: a `[` inside a string literal is not a workbook link (quoted sheet names cannot hold one)
      if (EXTERNAL_REF.test(splitFormulaStrings(f).filter((_, i) => i % 2 === 0).join(""))) {
        ctx.warnings.add("已将引用外部工作簿的公式替换为 #REF!（外部链接不会被读取）");
        return { raw: "#REF!" };
      }
      return { raw: `=${stripExcelFunctionPrefixes(f.replace(/^=/, ""))}` };
    }
    if ("richText" in o) return { raw: textRaw(richToText(o)) };
    if ("hyperlink" in o) return { raw: textRaw(richToText(o.text)) };
    if ("error" in o) {
      const code = String(o.error).toUpperCase();
      return { raw: (ERROR_CODES as readonly string[]).includes(code) ? code : "#VALUE!" };
    }
  }
  return { raw: "" };
}

const OPERATOR_TO_CF: Record<string, Extract<SheetConditionalRule, { kind: "cell" }>["op"]> = Object.fromEntries(
  Object.entries(CF_OPERATOR).map(([k, v]) => [v, k as Extract<SheetConditionalRule, { kind: "cell" }>["op"]]),
);

function cfFromExcel(ref: string, rule: Record<string, unknown>): SheetConditionalFormat | null {
  const style = (rule.style ?? {}) as { font?: { bold?: boolean; color?: unknown }; fill?: unknown };
  const fillSrc = style.fill as { bgColor?: unknown; fgColor?: unknown; type?: string } | undefined;
  const fill = fillSrc ? fillOf({ type: "pattern", pattern: "solid", fgColor: fillSrc.bgColor ?? fillSrc.fgColor }) : undefined;
  const ink = style.font?.color ? inkOf(style.font.color) : undefined;
  const outStyle = { ...(ink ? { ink } : {}), ...(fill ? { fill } : {}), ...(style.font?.bold ? { bold: true } : {}) };
  // same lexing as cell formulas: only function identifiers lose `_xlfn.` / `_xlws.`
  const formulae = Array.isArray(rule.formulae) ? rule.formulae.map((f) => stripExcelFunctionPrefixes(String(f).replace(/^=/, ""))) : [];
  let r: SheetConditionalRule | null = null;
  switch (rule.type) {
    case "cellIs": {
      const op = OPERATOR_TO_CF[String(rule.operator)];
      if (op && formulae[0] !== undefined) r = op === "between" ? { kind: "cell", op, a: formulae[0], b: formulae[1] ?? formulae[0] } : { kind: "cell", op, a: formulae[0] };
      break;
    }
    case "containsText":
      if (typeof rule.text === "string") r = { kind: "text_contains", text: rule.text };
      break;
    case "duplicateValues":
      r = { kind: "duplicate" };
      break;
    case "top10":
      r = { kind: "top_n", n: Math.max(1, Math.min(1000, Number(rule.rank) || 10)), ...(rule.bottom ? { bottom: true } : {}) };
      break;
    case "dataBar":
      r = { kind: "data_bar" };
      break;
    case "colorScale":
      r = { kind: "scale" };
      break;
  }
  return r ? { id: makeId("cf"), range: ref, rule: r, style: outStyle } : null;
}

function sheetFromWorksheet(ws: ExcelJS.Worksheet, ctx: ImportCtx, cellBudget: { left: number }): SheetTab | XlsxFailure {
  const rows: SheetCell[][] = [];
  const rowHeights: Record<number, number> = {};
  const hiddenRows: number[] = [];
  let failure: XlsxFailure | null = null;
  ws.eachRow({ includeEmpty: true }, (row, rn) => {
    if (failure) return;
    const r = rn - 1;
    if (r >= XLSX_LIMITS.maxRows) {
      failure = fail("LIMIT", `工作表「${ws.name}」超过 ${XLSX_LIMITS.maxRows} 行`);
      return;
    }
    if (row.hidden) hiddenRows.push(r);
    if (row.height && !(row.hidden && row.height === DEFAULT_ROW_PT)) rowHeights[r] = Math.round((row.height * 4) / 3);
    row.eachCell({ includeEmpty: false }, (xc, cn) => {
      if (failure) return;
      const c = cn - 1;
      if (c >= XLSX_LIMITS.maxCols) return;
      if (xc.isMerged && xc.master !== xc) return; // merged slaves mirror the master's value
      if (--cellBudget.left < 0) {
        failure = fail("LIMIT", `单元格数量超过 ${XLSX_LIMITS.maxCells}`);
        return;
      }
      const { raw, dateFmt } = cellRaw(xc, ctx);
      const cell: SheetCell = { raw };
      const font = xc.font as Partial<ExcelJS.Font> | undefined;
      if (font?.bold) cell.bold = true;
      if (font?.italic) cell.italic = true;
      const ink = font?.color ? inkOf(font.color) : undefined;
      if (ink) cell.textColor = ink;
      const fill = fillOf(xc.fill);
      if (fill) cell.bgColor = fill;
      const h = xc.alignment?.horizontal;
      if (h === "left" || h === "center" || h === "right") cell.align = h;
      if (xc.alignment?.wrapText) cell.wrap = true;
      const fmt = numFmtToDisplay(xc.numFmt) ?? dateFmt;
      if (fmt && fmt !== "plain") cell.displayFormat = fmt;
      const line = (rows[r] ??= []);
      line[c] = cell;
    });
  });
  if (failure) return failure;
  for (let r = 0; r < rows.length; r++) {
    const line = (rows[r] ??= []);
    for (let c = 0; c < line.length; c++) line[c] ??= { raw: "" };
  }
  const colWidths: Record<number, number> = {};
  const hiddenCols: number[] = [];
  // columnCount only counts columns holding cells; width / hidden definitions can sit further right
  const colCount = Math.min(Math.max(ws.columnCount, ws.columns?.length ?? 0), XLSX_LIMITS.maxCols);
  for (let c = 1; c <= colCount; c++) {
    const col = ws.getColumn(c);
    if (col.width && Number.isFinite(col.width)) colWidths[c - 1] = Math.round(col.width * 7 + 5);
    if (col.hidden) hiddenCols.push(c - 1);
  }
  const frozen = (ws.views ?? []).find((v) => v.state === "frozen") as { xSplit?: number; ySplit?: number } | undefined;
  const merges = ((ws.model as unknown as { merges?: string[] }).merges ?? []).filter((m) => parseA1Range(m)).map((range) => ({ range }));
  const af = ws.autoFilter as unknown;
  const filterRange =
    typeof af === "string" ? af : af && typeof af === "object" && "from" in (af as object) ? `${String((af as { from: unknown }).from)}:${String((af as { to: unknown }).to)}` : "";
  const conditionalFormats: SheetConditionalFormat[] = [];
  for (const block of ((ws as unknown as { conditionalFormattings?: Array<{ ref: string; rules: Array<Record<string, unknown>> }> }).conditionalFormattings ?? [])) {
    for (const ref of String(block.ref).split(/\s+/)) {
      if (!parseA1Range(ref)) continue;
      for (const rule of block.rules ?? []) {
        const cf = cfFromExcel(ref, rule);
        if (cf && conditionalFormats.length < SHEET_OP_LIMITS.maxConditionalFormats) conditionalFormats.push(cf);
      }
    }
  }
  return {
    id: makeId("tab"),
    title: ws.name.slice(0, 100) || "Sheet",
    frozenRows: Math.max(0, Math.floor(frozen?.ySplit ?? 0)),
    frozenCols: Math.max(0, Math.floor(frozen?.xSplit ?? 0)),
    colWidths,
    rows: rows.length ? rows : [[{ raw: "" }]],
    ...(Object.keys(rowHeights).length ? { rowHeights } : {}),
    ...(merges.length ? { merges: merges.slice(0, SHEET_OP_LIMITS.maxMerges) } : {}),
    ...(conditionalFormats.length ? { conditionalFormats } : {}),
    ...(filterRange && parseA1Range(filterRange) ? { filter: { range: filterRange, criteria: {} } } : {}),
    ...(hiddenRows.length ? { hiddenRows } : {}),
    ...(hiddenCols.length ? { hiddenCols } : {}),
  };
}

export type XlsxImportResult = { ok: true; sheets: SheetTab[]; warnings: string[] } | XlsxFailure;

/**
 * The import itself (prescan → ExcelJS parse → worksheet conversion), run INSIDE the terminable import task.
 * `deadline` is a cooperative backstop for the in-process fallback only; the task timeout is the real bound.
 */
export async function importWorkbookXlsxInProcess(buf: Buffer, deadline = Number.POSITIVE_INFINITY): Promise<XlsxImportResult> {
  if (buf.length > XLSX_LIMITS.maxBytes) return fail("TOO_LARGE", `文件超过 ${XLSX_LIMITS.maxBytes / 1024 / 1024}MB 上限`);
  const scan = prescanXlsx(buf);
  if (!scan.ok) return scan;
  if (Date.now() > deadline) return fail("TIMEOUT", "解析超时");
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  } catch (err) {
    return fail("BAD_FILE", `无法解析 .xlsx：${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
  }
  if (Date.now() > deadline) return fail("TIMEOUT", "解析超时");
  if (wb.worksheets.length > XLSX_LIMITS.maxSheets) return fail("LIMIT", `工作表数量超过 ${XLSX_LIMITS.maxSheets}`);
  const ctx: ImportCtx = { warnings: new Set() };
  const budget = { left: XLSX_LIMITS.maxCells };
  const sheets: SheetTab[] = [];
  const titles = new Set<string>();
  for (const ws of wb.worksheets) {
    if (Date.now() > deadline) return fail("TIMEOUT", "解析超时");
    const t = sheetFromWorksheet(ws, ctx, budget);
    if ("ok" in t) return t;
    let title = t.title;
    for (let n = 2; titles.has(title.toLowerCase()); n++) title = `${t.title} (${n})`;
    titles.add(title.toLowerCase());
    sheets.push({ ...t, title });
  }
  if (!sheets.length) return fail("BAD_FILE", "工作簿中没有工作表");
  return { ok: true, sheets, warnings: [...ctx.warnings] };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Terminable import task                                                                                         */
/* ------------------------------------------------------------------------------------------------------------ */

let activeTasks = 0;
/** Import tasks currently alive (a timed-out task is terminated, never left running). */
export const activeXlsxImportTasks = (): number => activeTasks;

const here = fileURLToPath(import.meta.url);
type WorkerEntry = { url: URL; execArgv?: string[] };
let workerResolverOverride: (() => WorkerEntry | null) | null = null;
/** Test seam: replace how the worker entry is resolved (null restores the default). */
export function setXlsxImportWorkerResolverForTests(fn: (() => WorkerEntry | null) | null): void {
  workerResolverOverride = fn;
}

/** The import worker entry next to this module: a built `.mjs` (bundle) or the `.ts` source (dev / tests). */
function importWorkerEntry(): WorkerEntry | null {
  if (workerResolverOverride) return workerResolverOverride();
  const dir = here.slice(0, here.lastIndexOf("/") + 1);
  for (const name of ["xlsx-import-worker.mjs", "xlsx-import-worker.ts"]) {
    const file = `${dir}${name}`;
    if (!fs.existsSync(file)) continue;
    if (name.endsWith(".mjs")) return { url: pathToFileURL(file) };
    // TypeScript source: the worker needs the tsx loader unless this process already runs under it
    if (process.execArgv.some((a) => a.includes("tsx"))) return { url: pathToFileURL(file) };
    try {
      const loader = createRequire(import.meta.url).resolve("tsx/esm");
      return { url: pathToFileURL(file), execArgv: [...process.execArgv, "--import", pathToFileURL(loader).href] };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Untrusted .xlsx bytes → 3pace sheets. The whole import — prescan, ExcelJS parse and worksheet conversion — runs in
 * a worker thread that is TERMINATED on timeout, so a hostile or huge workbook can neither block the server's event
 * loop nor keep burning CPU after the request gave up. There is NO main-thread fallback: a missing worker entry or a
 * worker that cannot start is a structured WORKER_UNAVAILABLE failure (the DMG ships `xlsx-import-worker.mjs` next
 * to the server bundle — scripts/server-bundle.mjs).
 */
export async function importWorkbookXlsx(buf: Buffer, opts: { timeoutMs?: number } = {}): Promise<XlsxImportResult> {
  const timeoutMs = Math.max(1, Math.min(opts.timeoutMs ?? XLSX_LIMITS.timeoutMs, XLSX_LIMITS.timeoutMs));
  if (buf.length > XLSX_LIMITS.maxBytes) return fail("TOO_LARGE", `文件超过 ${XLSX_LIMITS.maxBytes / 1024 / 1024}MB 上限`);
  const entry = importWorkerEntry();
  if (!entry) {
    console.warn("[xlsx] import worker entry missing; refusing to parse on the main thread");
    return fail("WORKER_UNAVAILABLE", "表格导入组件不可用，请重新安装 3pace 后再试");
  }
  activeTasks += 1;
  let worker: Worker;
  try {
    worker = new Worker(entry.url, {
      workerData: { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) },
      ...(entry.execArgv ? { execArgv: entry.execArgv } : {}),
      resourceLimits: { maxOldGenerationSizeMb: 1536 },
      stdout: false,
      stderr: false,
    });
  } catch (err) {
    activeTasks -= 1;
    console.warn(`[xlsx] import worker failed to start (${err instanceof Error ? err.message : String(err)})`);
    return fail("WORKER_UNAVAILABLE", "表格导入组件无法启动，请重新安装 3pace 后再试");
  }
  return await new Promise<XlsxImportResult>((resolve) => {
    let settled = false;
    const finish = (r: XlsxImportResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().finally(() => {
        activeTasks -= 1;
        resolve(r);
      });
    };
    const timer = setTimeout(() => finish(fail("TIMEOUT", "解析超时")), timeoutMs);
    // `ready` = the worker's module graph loaded (posted by the worker itself); anything failing before that means
    // the import component is unavailable, never "the file is bad"
    let online = false;
    worker.on("message", (r: XlsxImportResult | { ready: true }) => {
      if ("ready" in r) {
        online = true;
        return;
      }
      finish(r);
    });
    // parse errors are reported by the worker itself as a message; an uncaught error means the task could not run
    worker.once("error", (err) => {
      const code = (err as { code?: string }).code;
      if (code === "ERR_WORKER_OUT_OF_MEMORY") return finish(fail("TOO_LARGE", "工作簿过大，解析所需内存超出上限"));
      console.warn(`[xlsx] import worker error (${err instanceof Error ? err.message.slice(0, 200) : String(err)})`);
      finish(online ? fail("BAD_FILE", "解析任务异常终止") : fail("WORKER_UNAVAILABLE", "表格导入组件无法启动，请重新安装 3pace 后再试"));
    });
    worker.once("exit", (code) => finish(online ? fail("BAD_FILE", `解析任务异常退出（${code}）`) : fail("WORKER_UNAVAILABLE", "表格导入组件无法启动")));
  });
}
