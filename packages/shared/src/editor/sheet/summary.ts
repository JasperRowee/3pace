/**
 * Selection summary for AI context: headers, per-column data types, formula dependencies (incl. those outside the
 * selection) and a value sample. Used by the client capsule AND recomputed server-side from stored data (the client
 * excerpt is never trusted).
 */
import type { SheetTab } from "../../models.ts";
import { colToLetters, formatA1Cell, formatA1Range, parseA1Range, rangeContains } from "./a1.ts";
import { createSheetEngine, type SheetEngine } from "./engine.ts";
import { formatDisplay } from "./format.ts";
import { SheetError, parseDateText, type Scalar } from "./values.ts";

export const RANGE_SUMMARY_MAX_CHARS = 4000;
const MAX_SCAN_ROWS = 5000;

export type ColumnType = "number" | "text" | "boolean" | "date" | "error" | "empty" | "mixed";

export interface RangeSummary {
  sheetId: string;
  sheetTitle: string;
  /** range without prefix, e.g. "B2:F40" */
  range: string;
  /** sheet-qualified label, e.g. "'销售 Q1'!B2:F40" */
  label: string;
  rowCount: number;
  colCount: number;
  headers: string[];
  columns: Array<{ col: string; header: string; type: ColumnType; nonEmpty: number }>;
  formulas: Array<{ cell: string; raw: string; precedents: string[]; outside: string[] }>;
  /** display values, header first when detected */
  sample: string[][];
  truncated: boolean;
}

function typeOf(v: Scalar, raw: string): Exclude<ColumnType, "mixed"> {
  if (v === null || v === "") return "empty";
  if (v instanceof SheetError) return "error";
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "boolean";
  if (parseDateText(v) !== null || /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(v.trim())) return "date";
  return raw.startsWith("=") ? "text" : "text";
}

export function summarizeRange(sheets: SheetTab[], sheetId: string, rangeA1: string, engineIn?: SheetEngine): RangeSummary | null {
  const tab = sheets.find((t) => t.id === sheetId);
  if (!tab) return null;
  const r = parseA1Range(rangeA1);
  if (!r) return null;
  if (r.sheet !== null && r.sheet.toLowerCase() !== tab.title.toLowerCase()) return null;
  const engine = engineIn ?? createSheetEngine(sheets);
  let maxCols = 0;
  for (const row of tab.rows) if (row.length > maxCols) maxCols = row.length;
  const r2 = Math.min(r.r2, Math.max(r.r1, tab.rows.length - 1));
  const c2 = Math.min(r.c2, Math.max(r.c1, maxCols - 1));
  const scanTo = Math.min(r2, r.r1 + MAX_SCAN_ROWS - 1);
  const width = c2 - r.c1 + 1;

  const value = (rr: number, cc: number) => engine.getValue(sheetId, rr, cc);
  const raw = (rr: number, cc: number) => tab.rows[rr]?.[cc]?.raw ?? "";

  // header row: every non-empty cell of the first row is non-numeric text, and the next row has some data
  const first = Array.from({ length: width }, (_, j) => value(r.r1, r.c1 + j));
  const hasHeader =
    r2 > r.r1 && first.some((v) => typeof v === "string" && v !== "") && first.every((v) => v === null || (typeof v === "string" && !raw(r.r1, r.c1 + first.indexOf(v)).startsWith("=")));
  const headers = hasHeader ? first.map((v) => (typeof v === "string" ? v : "")) : [];
  const dataStart = hasHeader ? r.r1 + 1 : r.r1;

  const columns: RangeSummary["columns"] = [];
  for (let j = 0; j < width; j += 1) {
    const seen = new Set<Exclude<ColumnType, "mixed">>();
    let nonEmpty = 0;
    for (let rr = dataStart; rr <= scanTo; rr += 1) {
      const t = typeOf(value(rr, r.c1 + j), raw(rr, r.c1 + j));
      if (t !== "empty") {
        seen.add(t);
        nonEmpty += 1;
      }
    }
    const type: ColumnType = seen.size === 0 ? "empty" : seen.size === 1 ? [...seen][0]! : "mixed";
    columns.push({ col: colToLetters(r.c1 + j), header: headers[j] ?? "", type, nonEmpty });
  }

  const inside = { r1: r.r1, c1: r.c1, r2: r.r2, c2: r.c2 };
  const formulas: RangeSummary["formulas"] = [];
  for (let rr = r.r1; rr <= scanTo && formulas.length < 200; rr += 1) {
    for (let cc = r.c1; cc <= c2; cc += 1) {
      const fr = raw(rr, cc);
      if (!fr.startsWith("=")) continue;
      const precedents = engine.precedentsOf(sheetId, rr, cc);
      const outside = precedents.filter((p) => {
        const pr = parseA1Range(p);
        if (!pr) return true;
        if (pr.sheet !== null && pr.sheet.toLowerCase() !== tab.title.toLowerCase()) return true;
        return !rangeContains(inside, pr);
      });
      formulas.push({ cell: formatA1Cell(rr, cc), raw: fr, precedents, outside });
    }
  }

  const sample: string[][] = [];
  for (let rr = r.r1; rr <= Math.min(r2, r.r1 + 200); rr += 1) {
    const row: string[] = [];
    for (let cc = r.c1; cc <= c2; cc += 1) {
      const cell = tab.rows[rr]?.[cc];
      row.push(formatDisplay(value(rr, cc), cell?.displayFormat ?? cell?.format));
    }
    sample.push(row);
  }

  const plain = { sheet: null, r1: r.r1, c1: r.c1, r2: r.r2, c2: r.c2 };
  return {
    sheetId,
    sheetTitle: tab.title,
    range: formatA1Range(plain),
    label: formatA1Range({ ...plain, sheet: tab.title }),
    rowCount: r2 - r.r1 + 1,
    colCount: width,
    headers,
    columns,
    formulas,
    sample,
    truncated: scanTo < r2,
  };
}

/** Human / model readable block, hard-capped at RANGE_SUMMARY_MAX_CHARS. */
export function renderRangeSummary(s: RangeSummary, max = RANGE_SUMMARY_MAX_CHARS): string {
  const head = [
    `[Sheet selection] ${s.label} · ${s.rowCount} 行 × ${s.colCount} 列`,
    `Columns: ${s.columns.map((c) => `${c.col} ${c.header ? `${c.header}(${c.type})` : `(${c.type})`}`).join(" | ")}`,
  ];
  const formulaLines = s.formulas.slice(0, 40).map((f) => `${f.cell} ${f.raw}${f.outside.length ? `  ← outside: ${f.outside.join(", ")}` : ""}`);
  if (formulaLines.length) head.push("Formulas:", ...formulaLines);
  if (s.formulas.length > 40) head.push(`…(+${s.formulas.length - 40} formulas)`);
  head.push("Values (TSV):");
  let out = head.join("\n");
  if (out.length > max) out = out.slice(0, max - 20) + "\n…(truncated)";
  const tail = "\n…(truncated)";
  for (const row of s.sample) {
    const line = "\n" + row.map((v) => v.replace(/[\t\n]/g, " ").slice(0, 120)).join("\t");
    if (out.length + line.length + tail.length > max) return out + tail;
    out += line;
  }
  return s.truncated && out.length + tail.length <= max ? out + tail : out;
}
