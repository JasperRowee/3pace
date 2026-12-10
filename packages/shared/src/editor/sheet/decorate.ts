/** Conditional formats and filters: derived view state only (never mutates data). */
import type { SheetConditionalFormat, SheetTab } from "../../models.ts";
import { parseA1Range } from "./a1.ts";
import { createSheetEngine, type SheetEngine } from "./engine.ts";
import { formatDisplay } from "./format.ts";
import { SheetError, toNum, type Scalar } from "./values.ts";

export interface CellDecoration {
  ink?: SheetConditionalFormat["style"]["ink"];
  fill?: SheetConditionalFormat["style"]["fill"];
  bold?: boolean;
  /** data bar length 0..1 */
  bar?: number;
  /** grey scale level 0..1 */
  shade?: number;
}

const numberOf = (v: Scalar): number | null => (typeof v === "number" ? v : null);

function compare(op: string, x: number, a: number, b?: number): boolean {
  switch (op) {
    case "gt": return x > a;
    case "lt": return x < a;
    case "gte": return x >= a;
    case "lte": return x <= a;
    case "eq": return x === a;
    case "ne": return x !== a;
    case "between": return b !== undefined && x >= Math.min(a, b) && x <= Math.max(a, b);
    default: return false;
  }
}

const MAX_DECORATED = 200_000;

/** Map "r:c" → decoration for one sheet. Later rules override earlier ones per property. */
export function evaluateConditionalFormats(sheets: SheetTab[], sheetId: string, engineIn?: SheetEngine): Map<string, CellDecoration> {
  const out = new Map<string, CellDecoration>();
  const tab = sheets.find((t) => t.id === sheetId);
  if (!tab?.conditionalFormats?.length) return out;
  const engine = engineIn ?? createSheetEngine(sheets);
  for (const cf of tab.conditionalFormats) {
    const r = parseA1Range(cf.range);
    if (!r) continue;
    const r2 = Math.min(r.r2, tab.rows.length - 1);
    let maxCols = 0;
    for (let rr = r.r1; rr <= r2; rr += 1) maxCols = Math.max(maxCols, tab.rows[rr]?.length ?? 0);
    const c2 = Math.min(r.c2, maxCols - 1);
    if ((r2 - r.r1 + 1) * (c2 - r.c1 + 1) > MAX_DECORATED) continue;
    const cells: Array<{ k: string; v: Scalar }> = [];
    for (let rr = r.r1; rr <= r2; rr += 1) for (let cc = r.c1; cc <= c2; cc += 1) cells.push({ k: `${rr}:${cc}`, v: engine.getValue(sheetId, rr, cc) });
    const rule = cf.rule;
    let hits: Array<{ k: string; extra?: CellDecoration }> = [];
    if (rule.kind === "cell") {
      const a = toNum(rule.a);
      const b = rule.b === undefined ? undefined : toNum(rule.b);
      if (a instanceof SheetError || b instanceof SheetError) continue;
      hits = cells.filter(({ v }) => {
        const x = numberOf(v);
        return x !== null && compare(rule.op, x, a, b);
      });
    } else if (rule.kind === "text_contains") {
      const needle = rule.text.toLowerCase();
      hits = cells.filter(({ v }) => v !== null && formatDisplay(v).toLowerCase().includes(needle));
    } else if (rule.kind === "duplicate") {
      const counts = new Map<string, number>();
      for (const { v } of cells) if (v !== null && v !== "") counts.set(formatDisplay(v).toLowerCase(), (counts.get(formatDisplay(v).toLowerCase()) ?? 0) + 1);
      hits = cells.filter(({ v }) => v !== null && v !== "" && (counts.get(formatDisplay(v).toLowerCase()) ?? 0) > 1);
    } else if (rule.kind === "top_n") {
      const nums = cells.filter(({ v }) => typeof v === "number").sort((x, y) => (rule.bottom ? (x.v as number) - (y.v as number) : (y.v as number) - (x.v as number)));
      hits = nums.slice(0, Math.max(0, Math.floor(rule.n)));
    } else {
      const nums = cells.filter(({ v }) => typeof v === "number") as Array<{ k: string; v: number }>;
      if (!nums.length) continue;
      const lo = Math.min(...nums.map((x) => x.v));
      const hi = Math.max(...nums.map((x) => x.v));
      const span = hi - lo || 1;
      hits = nums.map(({ k, v }) => ({ k, extra: rule.kind === "data_bar" ? { bar: hi > 0 ? Math.max(0, v) / Math.max(hi, 1e-12) : 0 } : { shade: (v - lo) / span } }));
    }
    for (const h of hits) {
      const prev = out.get(h.k) ?? {};
      const style: CellDecoration = { ...prev };
      if (cf.style.ink) style.ink = cf.style.ink;
      if (cf.style.fill) style.fill = cf.style.fill;
      if (cf.style.bold) style.bold = true;
      Object.assign(style, h.extra);
      out.set(h.k, style);
    }
  }
  return out;
}

/** Row indices hidden by the sheet's auto-filter. */
export function filterHiddenRows(sheets: SheetTab[], sheetId: string, engineIn?: SheetEngine): Set<number> {
  const hidden = new Set<number>();
  const tab = sheets.find((t) => t.id === sheetId);
  const f = tab?.filter;
  if (!tab || !f) return hidden;
  const r = parseA1Range(f.range);
  if (!r) return hidden;
  const entries = Object.entries(f.criteria ?? {});
  if (!entries.length) return hidden;
  const engine = engineIn ?? createSheetEngine(sheets);
  const last = Math.min(r.r2, tab.rows.length - 1);
  for (let rr = r.r1 + 1; rr <= last; rr += 1) {
    for (const [off, crit] of entries) {
      const v = engine.getValue(sheetId, rr, r.c1 + Number(off));
      const text = formatDisplay(v);
      let pass = true;
      if (crit.values) pass = crit.values.includes(text);
      if (pass && crit.op) {
        const arg = crit.arg ?? "";
        if (crit.op === "contains") pass = text.toLowerCase().includes(arg.toLowerCase());
        else {
          const x = typeof v === "number" ? v : null;
          const a = Number(arg);
          pass = x !== null && Number.isFinite(a) && compare(crit.op, x, a);
          if (!pass && (crit.op === "eq" || crit.op === "ne") && x === null) pass = crit.op === "eq" ? text === arg : text !== arg;
        }
      }
      if (!pass) {
        hidden.add(rr);
        break;
      }
    }
  }
  return hidden;
}
