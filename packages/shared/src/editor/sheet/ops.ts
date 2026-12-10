/**
 * The single sheet operation model used by people (desktop / mobile edits, undo) and AI (`sheet_apply_ops`).
 * `applySheetOps` is pure and all-or-nothing: on any failure the input is untouched and the failing op index is
 * reported. Every successful batch returns an exact inverse for undo.
 */
import type { SheetCell, SheetChart, SheetConditionalFormat, SheetDisplayFormat, SheetFilter, SheetTab, CellAlign } from "../../models.ts";
import { MAX_COLS, formatA1Range, parseA1Range, rangesOverlap, type A1Range } from "./a1.ts";
import { createSheetEngine } from "./engine.ts";
import { offsetFormulaRefs, parseFormula, renameSheetRefs, shiftFormulaRefs } from "./formula.ts";
import { cloneTab, isSheetFill, isSheetInk } from "./model.ts";
import { chartProblem, conditionalFormatWriteProblem, filterProblem } from "./validate.ts";
import { SheetError, compareValues, parseLiteral } from "./values.ts";

export const SHEET_OP_LIMITS = {
  maxOps: 50,
  maxWrittenCells: 20_000,
  maxCellChars: 32_767,
  maxOpBytes: 256 * 1024,
  maxSheets: 64,
  maxRows: 200_000,
  maxCols: MAX_COLS,
  maxConditionalFormats: 100,
  maxMerges: 5_000,
} as const;

/**
 * UTF-8 byte length of a string (what is stored / sent), without allocating. Size caps are byte caps: counting
 * UTF-16 units would under-count CJK text about 3×. A lone surrogate is encoded as U+FFFD (3 bytes).
 */
export function utf8ByteLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

export type SheetRef = { id: string } | { title: string };
export interface SheetStyle {
  bold?: boolean;
  italic?: boolean;
  align?: CellAlign;
  displayFormat?: SheetDisplayFormat;
  textColor?: SheetCell["textColor"] | null;
  bgColor?: SheetCell["bgColor"] | null;
  wrap?: boolean;
}

export type PublicSheetOp =
  | { op: "set_cells"; sheet: SheetRef; range: string; values: string[][] }
  | { op: "set_format"; sheet: SheetRef; range: string; style: SheetStyle }
  | { op: "create_table"; sheet: SheetRef; origin: string; headers: string[]; rows: string[][]; headerStyle?: "bold" | "plain" }
  | { op: "add_conditional_format"; sheet: SheetRef; rule: Omit<SheetConditionalFormat, "id"> }
  | { op: "add_sheet"; title: string; afterSheet?: SheetRef }
  | { op: "rename_sheet"; sheet: SheetRef; title: string }
  | { op: "delete_sheet"; sheet: SheetRef }
  | { op: "merge_cells" | "unmerge_cells"; sheet: SheetRef; range: string }
  | { op: "insert_rows" | "delete_rows" | "insert_cols" | "delete_cols"; sheet: SheetRef; at: number; count: number }
  | { op: "sort_range"; sheet: SheetRef; range: string; byCol: number; desc?: boolean }
  | { op: "set_freeze"; sheet: SheetRef; rows: number; cols: number }
  | { op: "set_filter"; sheet: SheetRef; filter: SheetFilter | null }
  | { op: "add_chart"; sheet: SheetRef; chart: Omit<SheetChart, "id"> }
  | { op: "set_col_width"; sheet: SheetRef; col: number; width: number };

/** Undo-only ops (never accepted from AI / clients over the wire). */
export type InternalSheetOp =
  | { op: "restore_cells"; sheetId: string; cells: Array<{ r: number; c: number; cell: SheetCell | null }>; rowCount: number; rowLens: Record<number, number> }
  | { op: "restore_tab"; index: number; tab: SheetTab; insert?: boolean };

export type SheetOp = PublicSheetOp | InternalSheetOp;

export type ApplySheetOpsResult =
  | { ok: true; sheets: SheetTab[]; inverse: SheetOp[]; addedSheetIds: string[]; writtenFormulaCells: Array<{ sheetId: string; r: number; c: number }> }
  | { ok: false; code: "BAD_OPS" | "LIMIT" | "CIRCULAR"; reason: string; opIndex: number };

class OpError extends Error {
  constructor(readonly code: "BAD_OPS" | "LIMIT", message: string) {
    super(message);
  }
}

const TITLE_BAD = /[[\]*?/\\:]/;
let idSeq = 0;
const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(idSeq += 1).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function checkTitle(title: unknown): string {
  if (typeof title !== "string") throw new OpError("BAD_OPS", "title must be a string");
  const t = title.trim();
  if (!t || t.length > 100 || TITLE_BAD.test(t) || t.startsWith("'")) throw new OpError("BAD_OPS", `invalid sheet title "${title}"`);
  return t;
}

function checkRaw(raw: unknown): string {
  if (typeof raw !== "string") throw new OpError("BAD_OPS", "cell values must be strings");
  if (raw.length > SHEET_OP_LIMITS.maxCellChars) throw new OpError("BAD_OPS", "cell text too long");
  if (raw.startsWith("=")) {
    const p = parseFormula(raw);
    if (!p.ok) throw new OpError("BAD_OPS", p.external ? `external workbook references are not allowed: ${raw.slice(0, 80)}` : `formula error (${p.error}): ${raw.slice(0, 80)}`);
  }
  return raw;
}

function checkStyle(style: SheetStyle): SheetStyle {
  if (!style || typeof style !== "object") throw new OpError("BAD_OPS", "style must be an object");
  const out: SheetStyle = {};
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined) continue;
    switch (k) {
      case "bold":
      case "italic":
      case "wrap":
        if (typeof v !== "boolean") throw new OpError("BAD_OPS", `${k} must be boolean`);
        out[k] = v;
        break;
      case "align":
        if (!["left", "center", "right"].includes(v as string)) throw new OpError("BAD_OPS", "bad align");
        out.align = v as CellAlign;
        break;
      case "displayFormat":
        if (!["plain", "number", "decimal", "percent", "currency_cny", "currency_usd", "date", "datetime"].includes(v as string)) throw new OpError("BAD_OPS", "bad displayFormat");
        out.displayFormat = v as SheetDisplayFormat;
        break;
      case "textColor":
        if (v !== null && !isSheetInk(v)) throw new OpError("BAD_OPS", "textColor must be a monochrome ink token");
        out.textColor = v as SheetStyle["textColor"];
        break;
      case "bgColor":
        if (v !== null && !isSheetFill(v)) throw new OpError("BAD_OPS", "bgColor must be a fill token");
        out.bgColor = v as SheetStyle["bgColor"];
        break;
      default:
        throw new OpError("BAD_OPS", `unknown style key ${k}`);
    }
  }
  return out;
}

function checkRange(text: unknown, title: string): A1Range {
  const r = typeof text === "string" ? parseA1Range(text) : null;
  if (!r) throw new OpError("BAD_OPS", `invalid range ${String(text)}`);
  if (r.sheet !== null && r.sheet.toLowerCase() !== title.toLowerCase()) throw new OpError("BAD_OPS", `range ${text} points at another sheet`);
  if (r.r2 >= SHEET_OP_LIMITS.maxRows) throw new OpError("LIMIT", `range ${text} exceeds ${SHEET_OP_LIMITS.maxRows} rows`);
  return r;
}

function applyStyle(cell: SheetCell, style: SheetStyle): SheetCell {
  const next: SheetCell = { ...cell };
  for (const [k, v] of Object.entries(style)) {
    if (v === null) delete (next as unknown as Record<string, unknown>)[k];
    else (next as unknown as Record<string, unknown>)[k] = v;
  }
  return next;
}

/** Copy-on-write workspace over the input workbook. */
class Work {
  sheets: SheetTab[];
  private clonedTabs = new Set<SheetTab>();
  private clonedRows = new WeakSet<SheetCell[]>();
  written = 0;
  formulaCells: Array<{ sheetId: string; r: number; c: number }> = [];
  constructor(input: SheetTab[]) {
    this.sheets = input.slice();
  }
  index(ref: SheetRef): number {
    if (!ref || typeof ref !== "object") throw new OpError("BAD_OPS", "sheet reference required");
    const i =
      "id" in ref && typeof ref.id === "string"
        ? this.sheets.findIndex((t) => t.id === ref.id)
        : "title" in ref && typeof ref.title === "string"
          ? this.sheets.findIndex((t) => t.title.toLowerCase() === ref.title.toLowerCase())
          : -1;
    if (i < 0) throw new OpError("BAD_OPS", `unknown sheet ${JSON.stringify(ref)}`);
    return i;
  }
  /** immutable snapshot for inverses: input tabs are never mutated; working clones are copied */
  snap(i: number): SheetTab {
    const t = this.sheets[i]!;
    return this.clonedTabs.has(t) ? cloneTab(t) : t;
  }
  tab(i: number): SheetTab {
    const t = this.sheets[i]!;
    if (this.clonedTabs.has(t)) return t;
    const c: SheetTab = { ...t, rows: t.rows.slice(), colWidths: { ...t.colWidths } };
    if (t.merges) c.merges = t.merges.map((m) => ({ ...m }));
    if (t.conditionalFormats) c.conditionalFormats = t.conditionalFormats.slice();
    if (t.charts) c.charts = t.charts.slice();
    this.clonedTabs.add(c);
    this.sheets[i] = c;
    return c;
  }
  row(t: SheetTab, r: number): SheetCell[] {
    if (r >= SHEET_OP_LIMITS.maxRows) throw new OpError("LIMIT", `row ${r + 1} exceeds the sheet limit`);
    while (t.rows.length <= r) {
      const fresh: SheetCell[] = [];
      this.clonedRows.add(fresh);
      t.rows.push(fresh);
    }
    let row = t.rows[r]!;
    if (!this.clonedRows.has(row)) {
      row = row.slice();
      this.clonedRows.add(row);
      t.rows[r] = row;
    }
    return row;
  }
  put(i: number, r: number, c: number, f: (cell: SheetCell) => SheetCell) {
    const t = this.tab(i);
    const row = this.row(t, r);
    while (row.length <= c) row.push({ raw: "" });
    row[c] = f(row[c]!);
  }
  /** formulas everywhere follow a structural change on sheet i */
  shiftAll(i: number, axis: "row" | "col", at: number, delta: number) {
    const target = this.sheets[i]!.title;
    this.sheets.forEach((t, si) => {
      let touched: SheetTab | null = null;
      t.rows.forEach((row, r) => {
        row.forEach((cell, c) => {
          if (!cell.raw.startsWith("=")) return;
          const next = shiftFormulaRefs(cell.raw, { formulaSheet: t.title, targetSheet: target, axis, at, delta });
          if (next === cell.raw) return;
          touched ??= this.tab(si);
          const rr = this.row(touched, r);
          rr[c] = { ...rr[c]!, raw: next };
        });
      });
    });
  }
}

/** snapshot cells about to change (for the cheap inverse) */
function snapshotCells(t: SheetTab, r1: number, c1: number, r2: number, c2: number) {
  const cells: Array<{ r: number; c: number; cell: SheetCell | null }> = [];
  const rowLens: Record<number, number> = {};
  for (let r = r1; r <= r2; r += 1) {
    const row = t.rows[r];
    rowLens[r] = row ? row.length : -1;
    for (let c = c1; c <= c2; c += 1) cells.push({ r, c, cell: row?.[c] ? { ...row[c]! } : null });
  }
  return { cells, rowLens, rowCount: t.rows.length };
}

function applyOne(w: Work, op: SheetOp, inverse: SheetOp[], added: string[]) {
  // internal restore ops (undo / redo of a large table) are produced by this module, never by callers: no size cap
  if (op.op !== "restore_cells" && op.op !== "restore_tab" && utf8ByteLength(JSON.stringify(op)) > SHEET_OP_LIMITS.maxOpBytes) {
    throw new OpError("LIMIT", "op too large");
  }
  switch (op.op) {
    case "set_cells": {
      const i = w.index(op.sheet);
      const t = w.sheets[i]!;
      const r = checkRange(op.range, t.title);
      if (!Array.isArray(op.values) || op.values.length !== r.r2 - r.r1 + 1 || op.values.some((row) => !Array.isArray(row) || row.length !== r.c2 - r.c1 + 1)) {
        throw new OpError("BAD_OPS", `values must be a ${r.r2 - r.r1 + 1}×${r.c2 - r.c1 + 1} grid for ${op.range}`);
      }
      w.written += (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1);
      if (w.written > SHEET_OP_LIMITS.maxWrittenCells) throw new OpError("LIMIT", `more than ${SHEET_OP_LIMITS.maxWrittenCells} cells written`);
      const snap = snapshotCells(t, r.r1, r.c1, r.r2, r.c2);
      inverse.push({ op: "restore_cells", sheetId: t.id, ...snap });
      op.values.forEach((row, dr) =>
        row.forEach((raw, dc) => {
          const v = checkRaw(raw);
          w.put(i, r.r1 + dr, r.c1 + dc, (cell) => ({ ...cell, raw: v }));
          if (v.startsWith("=")) w.formulaCells.push({ sheetId: t.id, r: r.r1 + dr, c: r.c1 + dc });
        }),
      );
      return;
    }
    case "set_format": {
      const i = w.index(op.sheet);
      const t = w.sheets[i]!;
      const r = checkRange(op.range, t.title);
      const style = checkStyle(op.style);
      const count = (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1);
      if (count > SHEET_OP_LIMITS.maxWrittenCells) throw new OpError("LIMIT", "format range too large");
      inverse.push({ op: "restore_cells", sheetId: t.id, ...snapshotCells(t, r.r1, r.c1, r.r2, r.c2) });
      for (let rr = r.r1; rr <= r.r2; rr += 1) for (let cc = r.c1; cc <= r.c2; cc += 1) w.put(i, rr, cc, (cell) => applyStyle(cell, style));
      return;
    }
    case "create_table": {
      const i = w.index(op.sheet);
      const t = w.sheets[i]!;
      const o = checkRange(op.origin, t.title);
      if (!Array.isArray(op.headers) || !op.headers.length || !Array.isArray(op.rows)) throw new OpError("BAD_OPS", "headers and rows required");
      const width = op.headers.length;
      if (op.rows.some((row) => !Array.isArray(row) || row.length !== width)) throw new OpError("BAD_OPS", "every row must have one value per header");
      const h = op.rows.length + 1;
      w.written += h * width;
      if (w.written > SHEET_OP_LIMITS.maxWrittenCells) throw new OpError("LIMIT", "table too large");
      inverse.push({ op: "restore_cells", sheetId: t.id, ...snapshotCells(t, o.r1, o.c1, o.r1 + h - 1, o.c1 + width - 1) });
      const bold = op.headerStyle !== "plain";
      op.headers.forEach((raw, dc) => {
        const v = checkRaw(raw);
        w.put(i, o.r1, o.c1 + dc, (cell) => ({ ...cell, raw: v, ...(bold ? { bold: true } : {}) }));
      });
      op.rows.forEach((row, dr) =>
        row.forEach((raw, dc) => {
          const v = checkRaw(raw);
          w.put(i, o.r1 + 1 + dr, o.c1 + dc, (cell) => ({ ...cell, raw: v }));
          if (v.startsWith("=")) w.formulaCells.push({ sheetId: t.id, r: o.r1 + 1 + dr, c: o.c1 + dc });
        }),
      );
      return;
    }
    case "add_conditional_format": {
      const i = w.index(op.sheet);
      const before = w.sheets[i]!;
      const rule = op.rule;
      if (!rule || typeof rule !== "object") throw new OpError("BAD_OPS", "rule required");
      checkRange(rule.range, before.title);
      const k = rule.rule?.kind;
      if (!["cell", "text_contains", "duplicate", "top_n", "data_bar", "scale"].includes(k as string)) throw new OpError("BAD_OPS", "bad rule kind");
      const st = rule.style ?? {};
      if (st.ink !== undefined && !isSheetInk(st.ink)) throw new OpError("BAD_OPS", "style.ink must be a token");
      if (st.fill !== undefined && !isSheetFill(st.fill)) throw new OpError("BAD_OPS", "style.fill must be a token");
      if ((before.conditionalFormats?.length ?? 0) >= SHEET_OP_LIMITS.maxConditionalFormats) throw new OpError("LIMIT", "too many conditional formats");
      const entry = { id: newId("cf"), range: rule.range, rule: rule.rule, style: { ...st } };
      // the stored-workbook check is the single source of truth: never write a rule a later snapshot restore refuses
      const cfBad = conditionalFormatWriteProblem(entry);
      if (cfBad) throw new OpError("BAD_OPS", `bad conditional format: ${cfBad}`);
      inverse.push({ op: "restore_tab", index: i, tab: w.snap(i) });
      const t = w.tab(i);
      t.conditionalFormats = [...(t.conditionalFormats ?? []), entry];
      return;
    }
    case "add_sheet": {
      const title = checkTitle(op.title);
      if (w.sheets.some((t) => t.title.toLowerCase() === title.toLowerCase())) throw new OpError("BAD_OPS", `sheet "${title}" already exists`);
      if (w.sheets.length >= SHEET_OP_LIMITS.maxSheets) throw new OpError("LIMIT", "too many sheets");
      const at = op.afterSheet ? w.index(op.afterSheet) + 1 : w.sheets.length;
      const tab: SheetTab = { id: newId("sh"), title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [] };
      w.sheets.splice(at, 0, tab);
      added.push(tab.id);
      inverse.push({ op: "delete_sheet", sheet: { id: tab.id } });
      return;
    }
    case "rename_sheet": {
      const i = w.index(op.sheet);
      const title = checkTitle(op.title);
      if (w.sheets.some((t, j) => j !== i && t.title.toLowerCase() === title.toLowerCase())) throw new OpError("BAD_OPS", `sheet "${title}" already exists`);
      const old = w.sheets[i]!.title;
      const rename = (n: string) => (n.toLowerCase() === old.toLowerCase() ? title : null);
      // formulas on every sheet that name the old title are rewritten (rows / cells copied, input never mutated)
      w.sheets.forEach((t, index) => {
        let snapped = index === i;
        if (snapped) inverse.push({ op: "restore_tab", index, tab: w.snap(index) });
        t.rows.forEach((row, r) => {
          if (!row?.some((cell) => cell?.raw?.startsWith("="))) return;
          const next = row.map((cell) => {
            if (!cell?.raw?.startsWith("=")) return cell;
            const raw = renameSheetRefs(cell.raw, rename);
            return raw === cell.raw ? cell : { ...cell, raw };
          });
          if (next.every((cell, c) => cell === row[c])) return;
          if (!snapped) {
            inverse.push({ op: "restore_tab", index, tab: w.snap(index) });
            snapped = true;
          }
          w.tab(index).rows[r] = next;
        });
        // conditional-format operands are formulas as well (`'旧名'!A1`): same rewrite, same copy-on-write
        const cfs = t.conditionalFormats ?? [];
        const nextCfs = cfs.map((cf) => {
          if (cf.rule.kind !== "cell") return cf;
          const re = (operand: string) => renameSheetRefs(`=${operand}`, rename).slice(1); // operands are stored without "="
          const a = re(cf.rule.a);
          const b = cf.rule.b === undefined ? undefined : re(cf.rule.b);
          return a === cf.rule.a && b === cf.rule.b ? cf : { ...cf, rule: { ...cf.rule, a, ...(b === undefined ? {} : { b }) } };
        });
        if (nextCfs.some((cf, k) => cf !== cfs[k])) {
          if (!snapped) {
            inverse.push({ op: "restore_tab", index, tab: w.snap(index) });
            snapped = true;
          }
          w.tab(index).conditionalFormats = nextCfs;
        }
      });
      w.tab(i).title = title;
      return;
    }
    case "delete_sheet": {
      const i = w.index(op.sheet);
      if (w.sheets.length <= 1) throw new OpError("BAD_OPS", "cannot delete the last sheet");
      inverse.push({ op: "restore_tab", index: i, tab: w.snap(i), insert: true });
      w.sheets.splice(i, 1);
      return;
    }
    case "merge_cells":
    case "unmerge_cells": {
      const i = w.index(op.sheet);
      const before = w.sheets[i]!;
      const r = checkRange(op.range, before.title);
      const merges = before.merges ?? [];
      if (op.op === "merge_cells") {
        if (r.r1 === r.r2 && r.c1 === r.c2) throw new OpError("BAD_OPS", "a merge needs at least two cells");
        if (merges.some((m) => rangesOverlap(parseA1Range(m.range)!, r))) throw new OpError("BAD_OPS", "merge overlaps an existing merge");
        if (merges.length >= SHEET_OP_LIMITS.maxMerges) throw new OpError("LIMIT", "too many merges");
      } else if (!merges.some((m) => rangesOverlap(parseA1Range(m.range)!, r))) throw new OpError("BAD_OPS", "no merge in range");
      inverse.push({ op: "restore_tab", index: i, tab: w.snap(i) });
      const t = w.tab(i);
      const plain = formatA1Range({ ...r, sheet: null });
      t.merges = op.op === "merge_cells" ? [...merges, { range: plain }] : merges.filter((m) => !rangesOverlap(parseA1Range(m.range)!, r));
      if (!t.merges.length) delete t.merges;
      return;
    }
    case "insert_rows":
    case "delete_rows":
    case "insert_cols":
    case "delete_cols": {
      const i = w.index(op.sheet);
      if (!Number.isInteger(op.at) || op.at < 0 || !Number.isInteger(op.count) || op.count < 1 || op.count > 1000) throw new OpError("BAD_OPS", "at / count out of range");
      // structural changes rewrite formulas on every sheet: snapshot all of them
      w.sheets.forEach((_tab, index) => inverse.push({ op: "restore_tab", index, tab: w.snap(index) }));
      const isRow = op.op.endsWith("rows");
      const del = op.op.startsWith("delete");
      const t = w.tab(i);
      if (isRow) {
        if (del) {
          if (op.at >= t.rows.length) throw new OpError("BAD_OPS", "row out of range");
          t.rows.splice(op.at, op.count);
        } else {
          if (t.rows.length + op.count > SHEET_OP_LIMITS.maxRows) throw new OpError("LIMIT", "too many rows");
          if (op.at <= t.rows.length) t.rows.splice(op.at, 0, ...Array.from({ length: op.count }, () => [] as SheetCell[]));
        }
      } else {
        t.rows = t.rows.map((row) => {
          if (del) return row.length > op.at ? [...row.slice(0, op.at), ...row.slice(op.at + op.count)] : row;
          if (row.length <= op.at) return row;
          return [...row.slice(0, op.at), ...Array.from({ length: op.count }, () => ({ raw: "" })), ...row.slice(op.at)];
        });
        const widths: Record<number, number> = {};
        for (const [k, v] of Object.entries(t.colWidths)) {
          const c = Number(k);
          if (c < op.at) widths[c] = v;
          else if (!del) widths[c + op.count] = v;
          else if (c >= op.at + op.count) widths[c - op.count] = v;
        }
        t.colWidths = widths;
      }
      w.shiftAll(i, isRow ? "row" : "col", op.at, del ? -op.count : op.count);
      return;
    }
    case "sort_range": {
      const i = w.index(op.sheet);
      const t0 = w.sheets[i]!;
      const r = checkRange(op.range, t0.title);
      if (!Number.isInteger(op.byCol) || op.byCol < r.c1 || op.byCol > r.c2) throw new OpError("BAD_OPS", "byCol must be a column inside the range");
      inverse.push({ op: "restore_tab", index: i, tab: w.snap(i) });
      const t = w.tab(i);
      const last = Math.min(r.r2, t.rows.length - 1);
      // keys: literal values, and for formula cells their EVALUATED value (computed before anything moves)
      const engine = createSheetEngine(w.sheets);
      const block: Array<{ from: number; cells: SheetCell[]; key: ReturnType<typeof parseLiteral> }> = [];
      for (let rr = r.r1; rr <= last; rr += 1) {
        const cells = (t.rows[rr] ?? []).slice(r.c1, r.c2 + 1);
        const raw = cells[op.byCol - r.c1]?.raw ?? "";
        const key = raw.startsWith("=") ? engine.getValue(t0.id, rr, op.byCol) : parseLiteral(raw);
        block.push({ from: rr, cells, key: key === "" ? null : key });
      }
      const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
      block.sort((a, b) => {
        const x = a.key;
        const y = b.key;
        if (x === null && y === null) return 0;
        if (x === null) return 1; // blanks last
        if (y === null) return -1;
        const cmp = typeof x === "string" && typeof y === "string" ? collator.compare(x, y) : compareValues(x instanceof SheetError ? x.code : x, y instanceof SheetError ? y.code : y);
        return op.desc ? -cmp : cmp;
      });
      block.forEach(({ from, cells }, k) => {
        const to = r.r1 + k;
        const row = w.row(t, to);
        cells.forEach((cell, dc) => {
          while (row.length <= r.c1 + dc) row.push({ raw: "" });
          // a formula travels with its record: relative refs relocate by the row's move, absolute refs stay
          row[r.c1 + dc] = cell ? (to !== from && cell.raw.startsWith("=") ? { ...cell, raw: offsetFormulaRefs(cell.raw, to - from, 0) } : cell) : { raw: "" };
        });
      });
      return;
    }
    case "set_freeze": {
      const i = w.index(op.sheet);
      if (!Number.isInteger(op.rows) || !Number.isInteger(op.cols) || op.rows < 0 || op.cols < 0 || op.rows > 50 || op.cols > 20) throw new OpError("BAD_OPS", "freeze out of range");
      inverse.push({ op: "restore_tab", index: i, tab: w.snap(i) });
      const t = w.tab(i);
      t.frozenRows = op.rows;
      t.frozenCols = op.cols;
      return;
    }
    case "set_filter": {
      const i = w.index(op.sheet);
      const t0 = w.sheets[i]!;
      if (op.filter) checkRange(op.filter.range, t0.title);
      const nextFilter = op.filter ? { range: op.filter.range, criteria: { ...(op.filter.criteria ?? {}) } } : null;
      const fBad = nextFilter ? filterProblem(nextFilter) : null;
      if (fBad) throw new OpError("BAD_OPS", `bad filter: ${fBad}`);
      inverse.push({ op: "restore_tab", index: i, tab: w.snap(i) });
      const t = w.tab(i);
      if (nextFilter) t.filter = nextFilter;
      else delete t.filter;
      return;
    }
    case "add_chart": {
      const i = w.index(op.sheet);
      const t0 = w.sheets[i]!;
      const ch = op.chart;
      if (!ch || !["bar", "line", "area", "pie", "scatter"].includes(ch.kind)) throw new OpError("BAD_OPS", "bad chart kind");
      if (!parseA1Range(ch.source)) throw new OpError("BAD_OPS", "bad chart source");
      const chart = { ...ch, id: newId("ch") };
      const chBad = chartProblem(chart);
      if (chBad) throw new OpError("BAD_OPS", `bad chart: ${chBad}`);
      inverse.push({ op: "restore_tab", index: i, tab: w.snap(i) });
      const t = w.tab(i);
      t.charts = [...(t.charts ?? []), chart];
      return;
    }
    case "set_col_width": {
      const i = w.index(op.sheet);
      if (!Number.isInteger(op.col) || op.col < 0 || op.col >= MAX_COLS || !(op.width >= 24 && op.width <= 800)) throw new OpError("BAD_OPS", "bad column width");
      inverse.push({ op: "restore_tab", index: i, tab: w.snap(i) });
      w.tab(i).colWidths[op.col] = Math.round(op.width);
      return;
    }
    case "restore_cells": {
      const i = w.index({ id: op.sheetId });
      const t = w.tab(i);
      // inverse first (redo after undo): the touched cells, the row count and the touched rows' lengths as they are now
      const touched = new Set<number>([...op.cells.map((x) => x.r), ...Object.keys(op.rowLens).map(Number)]);
      inverse.push({
        op: "restore_cells",
        sheetId: t.id,
        cells: op.cells.map(({ r, c }) => {
          const cur = t.rows[r]?.[c];
          return { r, c, cell: cur ? { ...cur } : null };
        }),
        rowCount: t.rows.length,
        rowLens: Object.fromEntries([...touched].map((r) => [r, t.rows[r] ? t.rows[r]!.length : -1])),
      });
      // rows the snapshot had but the sheet lost (redo of an append) come back before the cells are written
      while (t.rows.length < op.rowCount) t.rows.push([]);
      for (const { r, c, cell } of op.cells) {
        if (!t.rows[r]) continue;
        const row = w.row(t, r);
        if (cell) {
          while (row.length <= c) row.push({ raw: "" });
          row[c] = { ...cell };
        } else if (c < row.length) row[c] = { raw: "" };
      }
      for (const [k, len] of Object.entries(op.rowLens)) {
        const r = Number(k);
        if (!t.rows[r]) continue;
        if (len < 0) continue;
        const row = w.row(t, r);
        if (row.length > len) row.length = len;
      }
      if (t.rows.length > op.rowCount) t.rows.length = op.rowCount;
      return;
    }
    case "restore_tab": {
      if (op.insert) {
        inverse.push({ op: "delete_sheet", sheet: { id: op.tab.id } });
        w.sheets.splice(op.index, 0, op.tab);
      } else {
        if (op.index < 0 || op.index >= w.sheets.length) throw new OpError("BAD_OPS", `restore_tab index out of range: ${op.index}`);
        inverse.push({ op: "restore_tab", index: op.index, tab: w.snap(op.index) });
        w.sheets[op.index] = op.tab;
      }
      return;
    }
    default:
      throw new OpError("BAD_OPS", `unknown op ${(op as { op?: unknown }).op as string}`);
  }
}

export function applySheetOps(input: SheetTab[], ops: SheetOp[], opts: { checkCircular?: boolean } = {}): ApplySheetOpsResult {
  if (!Array.isArray(ops) || ops.length === 0) return { ok: false, code: "BAD_OPS", reason: "ops must be a non-empty array", opIndex: -1 };
  const w = new Work(input);
  const inverse: SheetOp[][] = [];
  const added: string[] = [];
  for (let k = 0; k < ops.length; k += 1) {
    const inv: SheetOp[] = [];
    try {
      applyOne(w, ops[k]!, inv, added);
    } catch (e) {
      if (e instanceof OpError) return { ok: false, code: e.code, reason: e.message, opIndex: k };
      return { ok: false, code: "BAD_OPS", reason: e instanceof Error ? e.message : String(e), opIndex: k };
    }
    inverse.push(inv);
  }
  if (opts.checkCircular !== false && w.formulaCells.length) {
    const engine = createSheetEngine(w.sheets);
    for (const f of w.formulaCells) {
      if (engine.sheetIndex(f.sheetId) < 0) continue;
      const v = engine.getValue(f.sheetId, f.r, f.c);
      if (v instanceof SheetError && v.code === "#CIRCULAR!") {
        const opIndex = ops.findIndex((o) => "sheet" in o);
        return { ok: false, code: "CIRCULAR", reason: `circular reference at ${formatA1Range({ sheet: null, r1: f.r, c1: f.c, r2: f.r, c2: f.c })}`, opIndex: Math.max(0, opIndex) };
      }
    }
  }
  // inverse of a batch = per-op inverses in reverse order (each op's own inverse list also reversed)
  const flat = inverse.reverse().flatMap((inv) => inv.slice().reverse());
  return { ok: true, sheets: w.sheets, inverse: flat, addedSheetIds: added, writtenFormulaCells: w.formulaCells };
}
