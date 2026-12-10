import type { SheetCell, SheetTab } from "@3pace/shared";

/** A text run in PDF user space (y grows upwards; x/y = baseline origin). */
export interface PositionedText {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Group text runs into visual lines (top → bottom), each sorted left → right. */
export function groupIntoLines(items: readonly PositionedText[], tolerance?: number): PositionedText[][] {
  const runs = items.filter((i) => i.str.trim());
  if (runs.length === 0) return [];
  const medianH = [...runs].map((r) => r.height || 10).sort((a, b) => a - b)[Math.floor(runs.length / 2)] ?? 10;
  const tol = tolerance ?? Math.max(2, medianH * 0.5);
  const sorted = [...runs].sort((a, b) => b.y - a.y);
  const lines: { y: number; runs: PositionedText[] }[] = [];
  for (const r of sorted) {
    const line = lines.find((l) => Math.abs(l.y - r.y) <= tol);
    if (line) line.runs.push(r);
    else lines.push({ y: r.y, runs: [r] });
  }
  return lines.map((l) => l.runs.sort((a, b) => a.x - b.x));
}

/** Plain text of a line, inserting a space between runs separated by a visible gap. */
export function lineText(runs: readonly PositionedText[]): string {
  let out = "";
  let prevEnd = Number.NEGATIVE_INFINITY;
  for (const r of runs) {
    const gap = r.x - prevEnd;
    if (out && gap > Math.max(2, (r.height || 10) * 0.25)) out += " ";
    out += r.str;
    prevEnd = r.x + r.width;
  }
  return out.trim();
}

/**
 * Cluster positioned text into a grid: rows by baseline, columns by left-edge clusters.
 * Fragments that touch (gap < ~half a glyph) inside one column merge into a single cell.
 */
export function extractTable(items: readonly PositionedText[]): string[][] {
  const lines = groupIntoLines(items);
  if (lines.length === 0) return [];
  // Merge touching fragments into cells.
  const cellLines = lines.map((runs) => {
    const cells: PositionedText[] = [];
    for (const r of runs) {
      const prev = cells[cells.length - 1];
      if (prev && r.x - (prev.x + prev.width) < Math.max(1.5, (r.height || 10) * 0.35)) {
        prev.str += r.str;
        prev.width = r.x + r.width - prev.x;
      } else {
        cells.push({ ...r });
      }
    }
    return cells;
  });
  // A table is the multi-cell lines; single-run lines (titles, page headers) would skew the column anchors.
  const multi = cellLines.filter((cells) => cells.length >= 2);
  const tableLines = multi.length >= 2 ? multi : cellLines;
  // Column anchors: cluster left edges across all table rows.
  const xs = tableLines.flat().map((c) => c.x).sort((a, b) => a - b);
  const colTol = 12;
  const anchors: number[] = [];
  for (const x of xs) {
    const last = anchors[anchors.length - 1];
    if (last === undefined || x - last > colTol) anchors.push(x);
  }
  const colOf = (x: number) => {
    let best = 0;
    let bestD = Number.POSITIVE_INFINITY;
    anchors.forEach((a, i) => {
      const d = Math.abs(a - x);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };
  return tableLines.map((cells) => {
    const row = anchors.map(() => "");
    for (const c of cells) {
      const i = colOf(c.x);
      row[i] = row[i] ? `${row[i]} ${c.str.trim()}` : c.str.trim();
    }
    return row;
  });
}

/** Neutralise CSV/formula injection: =, +, @, tab, CR (and '-' unless it is a number) get a leading quote. */
function safeCellRaw(v: string): string {
  if (/^[=+@\t\r]/.test(v)) return `'${v}`;
  if (v.startsWith("-") && !/^-\d+(?:[.,]\d+)?%?$/.test(v)) return `'${v}`;
  return v;
}

export function tableToSheetTab(rows: readonly string[][], title: string): SheetTab {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const toRow = (r: readonly string[], header: boolean): SheetCell[] =>
    Array.from({ length: width }, (_, i) => ({ raw: safeCellRaw(r[i] ?? ""), ...(header ? { bold: true } : {}) }));
  const colWidths: Record<number, number> = {};
  for (let i = 0; i < width; i++) {
    const longest = Math.max(4, ...rows.map((r) => (r[i] ?? "").length));
    colWidths[i] = Math.min(320, Math.max(72, longest * 9));
  }
  return {
    id: `tab_${Date.now().toString(36)}`,
    title,
    frozenRows: rows.length > 1 ? 1 : 0,
    frozenCols: 0,
    colWidths,
    rows: rows.map((r, i) => toRow(r, i === 0 && rows.length > 1)),
  };
}
