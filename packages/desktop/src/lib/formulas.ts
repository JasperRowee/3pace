import type { CellFormat, SheetCell, SheetTab } from "@3pace/shared";

export function colIndexToLetter(colIdx: number): string {
  let n = colIdx + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function letterToColIndex(letters: string): number {
  let idx = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!m || !m[1] || !m[2]) return null;
  const col = letterToColIndex(m[1]);
  const row = Number.parseInt(m[2], 10) - 1;
  if (col < 0 || row < 0 || !Number.isFinite(row)) return null;
  return { row, col };
}

export function formatCoordLabel(r1: number, c1: number, r2 = r1, c2 = c1): string {
  const minR = Math.min(r1, r2);
  const maxR = Math.max(r1, r2);
  const minC = Math.min(c1, c2);
  const maxC = Math.max(c1, c2);
  const start = `${colIndexToLetter(minC)}${minR + 1}`;
  if (minR === maxR && minC === maxC) return start;
  return `${start}:${colIndexToLetter(maxC)}${maxR + 1}`;
}

function toNumber(val: string | number): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  const cleaned = val.replace(/[$¥￥€£,%\s]/g, "");
  if (!cleaned) return 0;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isFormulaError(val: string | number): val is "#REF!" | "#ERR" {
  return val === "#REF!" || val === "#ERR";
}

function safeEvalArithmetic(expr: string): number | null {
  // Strictly allow numbers, decimals, whitespace, parentheses, and + - * /
  if (!/^[0-9+\-*/().\s]+$/.test(expr)) return null;
  try {
    // Validated arithmetic-only expression
    const fn = new Function(`return (${expr});`) as () => unknown;
    const res = fn();
    return typeof res === "number" && Number.isFinite(res) ? res : null;
  } catch {
    return null;
  }
}

export function evaluateSheetCell(
  rows: SheetCell[][],
  rowIdx: number,
  colIdx: number,
  visited = new Set<string>(),
): string | number {
  const key = `${rowIdx}:${colIdx}`;
  if (visited.has(key)) return "#REF!";
  const cell = rows[rowIdx]?.[colIdx];
  if (!cell) return "";
  const raw = cell.raw.trim();
  if (!raw.startsWith("=")) return cell.raw;

  const nextVisited = new Set(visited);
  nextVisited.add(key);

  let propagatedError: "#REF!" | "#ERR" | null = null;
  const recordError = (err: "#REF!" | "#ERR") => {
    if (err === "#REF!" || propagatedError === null) {
      propagatedError = err;
    }
  };

  const expandRangeValues = (startRef: string, endRef: string): number[] => {
    const a = parseCellRef(startRef);
    const b = parseCellRef(endRef);
    if (!a || !b) return [];
    const vals: number[] = [];
    for (let r = Math.min(a.row, b.row); r <= Math.max(a.row, b.row); r += 1) {
      for (let c = Math.min(a.col, b.col); c <= Math.max(a.col, b.col); c += 1) {
        const v = evaluateSheetCell(rows, r, c, nextVisited);
        if (isFormulaError(v)) {
          recordError(v);
          continue;
        }
        const rawCell = rows[r]?.[c]?.raw.trim() ?? "";
        if (rawCell !== "") {
          vals.push(toNumber(v));
        }
      }
    }
    return vals;
  };

  let body = raw.slice(1).trim();

  // Replace aggregate functions: SUM, AVG/AVERAGE, MIN, MAX, COUNT
  body = body.replace(
    /\b(SUM|AVERAGE|AVG|MIN|MAX|COUNT)\s*\(\s*([^)]+)\s*\)/gi,
    (_match, fnName: string, argsStr: string) => {
      const fn = fnName.toUpperCase();
      const nums: number[] = [];
      for (const part of argsStr.split(",")) {
        const token = part.trim();
        const rangeMatch = /^([A-Za-z]+\d+)\s*:\s*([A-Za-z]+\d+)$/.exec(token);
        if (rangeMatch?.[1] && rangeMatch[2]) {
          nums.push(...expandRangeValues(rangeMatch[1], rangeMatch[2]));
        } else {
          const ref = parseCellRef(token);
          if (ref) {
            const v = evaluateSheetCell(rows, ref.row, ref.col, nextVisited);
            if (isFormulaError(v)) {
              recordError(v);
            } else {
              nums.push(toNumber(v));
            }
          } else {
            nums.push(toNumber(token));
          }
        }
      }
      if (propagatedError) return "0";
      if (fn === "COUNT") return String(nums.length);
      if (nums.length === 0) return "0";
      if (fn === "SUM") return String(nums.reduce((acc, v) => acc + v, 0));
      if (fn === "AVERAGE" || fn === "AVG") {
        return String(nums.reduce((acc, v) => acc + v, 0) / nums.length);
      }
      if (fn === "MIN") return String(Math.min(...nums));
      if (fn === "MAX") return String(Math.max(...nums));
      return "0";
    },
  );
  if (propagatedError) return propagatedError;

  // Replace standalone cell references like D2, F2, B10000
  body = body.replace(/\b([A-Za-z]{1,3}\d{1,6})\b/g, (refToken) => {
    const ref = parseCellRef(refToken);
    if (!ref) return "0";
    const val = evaluateSheetCell(rows, ref.row, ref.col, nextVisited);
    if (isFormulaError(val)) {
      recordError(val);
      return "0";
    }
    return String(toNumber(val));
  });
  if (propagatedError) return propagatedError;

  const result = safeEvalArithmetic(body);
  if (result === null) return "#ERR";
  return Math.round(result * 10000) / 10000;
}

export function formatCellDisplay(value: string | number, format: CellFormat = "plain"): string {
  if (value === "" || value === "#ERR" || value === "#REF!") return String(value);
  const strVal = String(value);
  const numeric = typeof value === "number" ? value : Number.parseFloat(strVal.replace(/[$¥￥€£,%\s]/g, ""));
  const hasNum = Number.isFinite(numeric) && (typeof value === "number" || /^-?\d+(\.\d+)?$/.test(strVal.trim()));

  if (!hasNum || format === "plain") {
    if (typeof value === "number") {
      return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
    }
    return strVal;
  }
  if (format === "number") {
    return numeric.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  if (format === "currency_usd") {
    return `$${numeric.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (format === "percent") {
    const pct = Math.abs(numeric) <= 1 && strVal.includes(".") ? numeric * 100 : numeric;
    return `${pct.toFixed(1)}%`;
  }
  return strVal;
}

export function exportSheetTabCsv(tab: SheetTab): string {
  return tab.rows
    .map((row, rIdx) =>
      row
        .map((cell, cIdx) => {
          const evaluated = evaluateSheetCell(tab.rows, rIdx, cIdx);
          const text = formatCellDisplay(evaluated, cell.format);
          if (/[",\n]/.test(text)) {
            return `"${text.replace(/"/g, '""')}"`;
          }
          return text;
        })
        .join(","),
    )
    .join("\n");
}
