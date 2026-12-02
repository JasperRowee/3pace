import type { LocalFileNode, SheetCell } from "@3pace/shared";

export function formatShortTime(ts?: number | null): string {
  if (!ts) return "";
  const date = new Date(ts);
  const now = new Date();
  const diffMs = now.getTime() - ts;
  if (diffMs >= 0 && diffMs < 60_000) return "刚刚";
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return "昨天";
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function colIndexToLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseCellCoord(ref: string): { row: number; col: number } | null {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!m || !m[1] || !m[2]) return null;
  const letters = m[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return { row: parseInt(m[2], 10) - 1, col: col - 1 };
}

function numericAt(rows: SheetCell[][], r: number, c: number): number {
  const cell = rows[r]?.[c];
  if (!cell) return 0;
  const cleaned = cell.raw.replace(/[$,%\s,]/g, "");
  const v = Number(cleaned);
  return Number.isFinite(v) ? v : 0;
}

export function evaluateSheetCell(cell: SheetCell | undefined, rows: SheetCell[][]): string {
  if (!cell) return "";
  const raw = cell.raw.trim();
  if (!raw.startsWith("=")) {
    return formatCellDisplay(raw, cell.format);
  }
  const upper = raw.slice(1).trim().toUpperCase();
  const rangeMatch = /^(SUM|AVG|AVERAGE|MIN|MAX)\(([A-Z]+\d+):([A-Z]+\d+)\)$/.exec(upper);
  if (rangeMatch && rangeMatch[1] && rangeMatch[2] && rangeMatch[3]) {
    const fn = rangeMatch[1];
    const start = parseCellCoord(rangeMatch[2]);
    const end = parseCellCoord(rangeMatch[3]);
    if (start && end) {
      const vals: number[] = [];
      for (let r = Math.min(start.row, end.row); r <= Math.max(start.row, end.row); r++) {
        for (let c = Math.min(start.col, end.col); c <= Math.max(start.col, end.col); c++) {
          vals.push(numericAt(rows, r, c));
        }
      }
      if (vals.length === 0) return "0";
      const sum = vals.reduce((a, b) => a + b, 0);
      let res = sum;
      if (fn === "AVG" || fn === "AVERAGE") res = sum / vals.length;
      if (fn === "MIN") res = Math.min(...vals);
      if (fn === "MAX") res = Math.max(...vals);
      return formatCellDisplay(String(Math.round(res * 100) / 100), cell.format);
    }
  }
  return raw;
}

function formatCellDisplay(val: string, format?: SheetCell["format"]): string {
  if (!val || !format || format === "plain") return val;
  const num = Number(val.replace(/[$,%\s,]/g, ""));
  if (!Number.isFinite(num)) return val;
  if (format === "currency_usd") {
    return `$${num.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  }
  if (format === "percent") {
    const pct = Math.abs(num) <= 1 && val.includes(".") && !val.includes("%") ? num * 100 : num;
    return `${Math.round(pct * 10) / 10}%`;
  }
  if (format === "number") {
    return num.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return val;
}

export interface DiffLine {
  type: "context" | "add" | "del";
  text: string;
}

export function computeSimpleDiff(beforeText: string, afterText: string): DiffLine[] {
  const beforeLines = beforeText.split("\n");
  const afterLines = afterText.split("\n");
  const out: DiffLine[] = [];
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  for (let i = 0; i < maxLen; i++) {
    const b = beforeLines[i];
    const a = afterLines[i];
    if (b === a && b !== undefined) {
      out.push({ type: "context", text: b });
    } else {
      if (b !== undefined) out.push({ type: "del", text: b });
      if (a !== undefined) out.push({ type: "add", text: a });
    }
  }
  return out;
}

export function flattenLocalTree(nodes: LocalFileNode[], depth = 0): Array<{ node: LocalFileNode; depth: number }> {
  const result: Array<{ node: LocalFileNode; depth: number }> = [];
  for (const node of nodes) {
    result.push({ node, depth });
    if (node.kind === "dir" && node.children?.length) {
      result.push(...flattenLocalTree(node.children, depth + 1));
    }
  }
  return result;
}
