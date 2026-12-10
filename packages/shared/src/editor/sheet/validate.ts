/**
 * Strict check of a COMPLETE workbook that did not come from the editor in this process (a stored review snapshot,
 * an untrusted full-workbook save): every known `SheetTab` / `SheetCell` field must have its declared type and range,
 * so restoring it can never persist a value the engine or renderer would choke on (e.g. a numeric `raw`, which makes
 * the formula engine throw on `raw.startsWith`). Unknown extra keys are tolerated (forward compatibility); empty cells
 * (`null` / holes) are allowed exactly as the engine reads them.
 *
 * Restore is TYPE-safety only (R11): no length / count caps, so anything a writer ever saved (e.g. a conditional rule
 * operand longer than today's write cap) stays restorable. Length caps belong to the WRITE paths — the format panel,
 * `add_conditional_format` and the server PATCH all share `SHEET_CF_TEXT_MAX`.
 *
 * Returns `null` when the workbook is valid, else the first problem as a short path + reason.
 */
import { SHEET_FILLS, SHEET_INKS } from "../../models.ts";
import { MAX_COLS, MAX_ROWS, parseA1Range } from "./a1.ts";

const LIMITS = { rows: MAX_ROWS, cols: MAX_COLS } as const;
/** Write cap for a conditional rule's text operand (cell a / b, text_contains text): panel, ops and PATCH share it. */
export const SHEET_CF_TEXT_MAX = 50_000;
const ALIGNS = ["left", "center", "right"];
const FORMATS = ["plain", "number", "currency_usd", "percent"];
const TONES = ["default", "muted", "subtle"];
const DISPLAY = ["plain", "number", "decimal", "percent", "currency_cny", "currency_usd", "date", "datetime"];
const CF_OPS = ["gt", "lt", "gte", "lte", "eq", "ne", "between"];
const FILTER_OPS = ["gt", "lt", "gte", "lte", "eq", "ne", "contains"];
const CHART_KINDS = ["bar", "line", "area", "pie", "scatter"];
const HEX = /^#[0-9a-f]{6}$/i;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = Infinity): v is string => typeof v === "string" && v.length <= max;
const isId = (v: unknown) => isStr(v) && v.length > 0;
const isInt = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isPos = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
const oneOf = (v: unknown, list: readonly string[]) => typeof v === "string" && list.includes(v);
const isRange = (v: unknown) => isStr(v) && parseA1Range(v) !== null;
const opt = (o: Record<string, unknown>, k: string, ok: (v: unknown) => boolean) => o[k] === undefined || ok(o[k]);

function cellProblem(c: unknown): string | null {
  if (c === null || c === undefined) return null;
  if (!isObj(c)) return "单元格不是对象";
  if (!isStr(c.raw)) return "raw 必须是字符串";
  if (!opt(c, "align", (v) => oneOf(v, ALIGNS))) return "align 无效";
  for (const k of ["bold", "italic", "wrap"]) if (!opt(c, k, (v) => typeof v === "boolean")) return `${k} 必须是布尔值`;
  if (!opt(c, "format", (v) => oneOf(v, FORMATS))) return "format 无效";
  if (!opt(c, "tone", (v) => oneOf(v, TONES))) return "tone 无效";
  if (!opt(c, "textColor", (v) => oneOf(v, SHEET_INKS) || (isStr(v) && HEX.test(v)))) return "textColor 无效";
  if (!opt(c, "bgColor", (v) => oneOf(v, SHEET_FILLS) || (isStr(v) && HEX.test(v)))) return "bgColor 无效";
  if (!opt(c, "displayFormat", (v) => oneOf(v, DISPLAY))) return "displayFormat 无效";
  return null;
}

function sizeMapProblem(m: unknown): string | null {
  if (!isObj(m)) return "必须是对象";
  for (const [k, v] of Object.entries(m)) {
    if (!/^\d+$/.test(k) || Number(k) >= LIMITS.cols * 64) return `键 ${k} 不是索引`;
    if (!isPos(v)) return `${k} 必须是正数`;
  }
  return null;
}

/**
 * One conditional format entry. Restore (snapshot) check: types only. Write paths pass `{ maxText: SHEET_CF_TEXT_MAX }`
 * (see `conditionalFormatWriteProblem`), so the editor never writes what a restore would refuse, and never more.
 */
export function conditionalFormatProblem(cf: unknown, opts: { maxText?: number } = {}): string | null {
  const max = opts.maxText ?? Infinity;
  if (!isObj(cf) || !isId(cf.id) || !isRange(cf.range) || !isObj(cf.rule) || !isObj(cf.style)) return "条件格式结构无效";
  const r = cf.rule;
  switch (r.kind) {
    case "cell":
      if (!oneOf(r.op, CF_OPS) || !isStr(r.a, max) || !opt(r, "b", (v) => isStr(v, max))) return "cell 规则无效";
      break;
    case "text_contains":
      if (!isStr(r.text, max)) return "text_contains 规则无效";
      break;
    case "top_n":
      // any finite n in [1, 1000]: the format panel saves what was typed (e.g. 2.5) and the engine floors it
      if (!(typeof r.n === "number" && Number.isFinite(r.n) && r.n >= 1 && r.n <= 1000) || !opt(r, "bottom", (v) => typeof v === "boolean")) return "top_n 规则无效";
      break;
    case "duplicate":
    case "data_bar":
    case "scale":
      break;
    default:
      return "未知规则";
  }
  const st = cf.style;
  if (!opt(st, "ink", (v) => oneOf(v, SHEET_INKS)) || !opt(st, "fill", (v) => oneOf(v, SHEET_FILLS)) || !opt(st, "bold", (v) => typeof v === "boolean")) return "样式无效";
  return null;
}

/** The write-path check of a NEW or CHANGED conditional format entry (panel / `add_conditional_format` / PATCH). */
export const conditionalFormatWriteProblem = (cf: unknown): string | null => conditionalFormatProblem(cf, { maxText: SHEET_CF_TEXT_MAX });

/** A tab filter (also run by `set_filter`). */
export function filterProblem(f: unknown): string | null {
  if (!isObj(f) || !isRange(f.range) || !isObj(f.criteria)) return "结构无效";
  for (const [k, c] of Object.entries(f.criteria)) {
    if (!/^\d+$/.test(k) || !isObj(c)) return "criteria 无效";
    if (!opt(c, "values", (v) => Array.isArray(v) && v.every((x) => typeof x === "string")) || !opt(c, "op", (v) => oneOf(v, FILTER_OPS)) || !opt(c, "arg", (v) => typeof v === "string")) return "criteria 无效";
  }
  return null;
}

/** A chart (also run by `add_chart`); anchor w / h are positive integers (the desktop sends pixel sizes). */
export function chartProblem(ch: unknown): string | null {
  if (!isObj(ch) || !isId(ch.id) || !oneOf(ch.kind, CHART_KINDS) || !isStr(ch.source) || !opt(ch, "title", (v) => typeof v === "string")) return "结构无效";
  const a = ch.anchor;
  if (!isObj(a) || !isInt(a.row, 0, LIMITS.rows) || !isInt(a.col, 0, LIMITS.cols) || !isInt(a.w, 1, LIMITS.rows) || !isInt(a.h, 1, LIMITS.rows)) return "anchor 无效";
  return null;
}

function tabProblem(t: unknown): string | null {
  if (!isObj(t)) return "不是对象";
  if (!isId(t.id)) return "id 无效";
  if (!isStr(t.title) || !t.title.trim()) return "title 必须是非空字符串";
  if (!isInt(t.frozenRows, 0, LIMITS.rows) || !isInt(t.frozenCols, 0, LIMITS.cols)) return "冻结行列无效";
  const cw = sizeMapProblem(t.colWidths);
  if (cw) return `colWidths ${cw}`;
  if (t.rowHeights !== undefined) {
    const rh = sizeMapProblem(t.rowHeights);
    if (rh) return `rowHeights ${rh}`;
  }
  if (!Array.isArray(t.rows) || t.rows.length > LIMITS.rows) return "rows 必须是数组";
  for (let r = 0; r < t.rows.length; r += 1) {
    const row = t.rows[r];
    if (row === null || row === undefined) continue;
    if (!Array.isArray(row) || row.length > LIMITS.cols) return `rows[${r}] 必须是数组`;
    for (let c = 0; c < row.length; c += 1) {
      const p = cellProblem(row[c]);
      if (p) return `rows[${r}][${c}] ${p}`;
    }
  }
  if (t.merges !== undefined && !(Array.isArray(t.merges) && t.merges.every((m) => isObj(m) && isRange(m.range)))) return "merges 无效";
  if (t.conditionalFormats !== undefined) {
    if (!Array.isArray(t.conditionalFormats)) return "conditionalFormats 必须是数组";
    for (let i = 0; i < t.conditionalFormats.length; i += 1) {
      const p = conditionalFormatProblem(t.conditionalFormats[i]);
      if (p) return `conditionalFormats[${i}] ${p}`;
    }
  }
  if (t.filter !== undefined && t.filter !== null) {
    const p = filterProblem(t.filter);
    if (p) return `filter ${p}`;
  }
  if (t.charts !== undefined) {
    if (!Array.isArray(t.charts)) return "charts 必须是数组";
    for (const ch of t.charts) {
      const p = chartProblem(ch);
      if (p) return `charts ${p}`;
    }
  }
  for (const [k, max] of [["hiddenRows", LIMITS.rows], ["hiddenCols", LIMITS.cols]] as const) {
    if (t[k] !== undefined && !(Array.isArray(t[k]) && (t[k] as unknown[]).every((x) => isInt(x, 0, max - 1)))) return `${k} 无效`;
  }
  return null;
}

/** `null` when `sheets` is a complete, well-typed workbook (≥ 1 tab, unique ids and titles), else the first problem. */
export function sheetWorkbookProblem(sheets: unknown): string | null {
  if (!Array.isArray(sheets) || sheets.length === 0) return "工作簿必须是非空工作表数组";
  const ids = new Set<string>();
  const titles = new Set<string>();
  for (let i = 0; i < sheets.length; i += 1) {
    const p = tabProblem(sheets[i]);
    if (p) return `sheets[${i}] ${p}`;
    const t = sheets[i] as { id: string; title: string };
    if (ids.has(t.id)) return `sheets[${i}] id 重复：${t.id}`;
    if (titles.has(t.title.toLowerCase())) return `sheets[${i}] 表名重复：${t.title}`;
    ids.add(t.id);
    titles.add(t.title.toLowerCase());
  }
  return null;
}
