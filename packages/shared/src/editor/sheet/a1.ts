/** Strict A1 notation (Excel limits). Malformed input → null, never throws. */
export const MAX_ROWS = 1_048_576;
export const MAX_COLS = 16_384;

export interface A1Range {
  /** sheet title from a `Sheet!` / `'Quoted name'!` prefix, or null */
  sheet: string | null;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export function colToLetters(col: number): string {
  let n = col + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function lettersToCol(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const CELL_RE = /^\$?([A-Za-z]{1,3})\$?([0-9]{1,7})$/;
const COL_RE = /^\$?([A-Za-z]{1,3})$/;
const ROW_RE = /^\$?([0-9]{1,7})$/;

/** "$B$2" → { row: 1, col: 1 } within Excel bounds, else null */
export function parseA1Cell(text: string): { row: number; col: number } | null {
  const m = CELL_RE.exec(text);
  if (!m) return null;
  const col = lettersToCol(m[1]!);
  const row = Number(m[2]) - 1;
  if (row < 0 || row >= MAX_ROWS || col < 0 || col >= MAX_COLS) return null;
  return { row, col };
}

/** Splits an optional sheet prefix. Returns null on a malformed prefix (unterminated quote, empty name, external `[Book]`). */
export function splitSheetPrefix(text: string): { sheet: string | null; rest: string } | null {
  if (text.startsWith("'")) {
    let i = 1;
    let name = "";
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === "'") {
        if (text[i + 1] === "'") {
          name += "'";
          i += 2;
          continue;
        }
        break;
      }
      name += ch;
      i += 1;
    }
    if (i >= text.length || text[i + 1] !== "!" || !name) return null;
    return { sheet: name, rest: text.slice(i + 2) };
  }
  const bang = text.lastIndexOf("!");
  if (bang < 0) return { sheet: null, rest: text };
  const name = text.slice(0, bang);
  if (!name || /[[\]'!:\s]/.test(name)) return null;
  return { sheet: name, rest: text.slice(bang + 1) };
}

export function parseA1Range(input: string): A1Range | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (!text || text.length > 300) return null;
  const split = splitSheetPrefix(text);
  if (!split || !split.rest) return null;
  const parts = split.rest.split(":");
  if (parts.length > 2 || parts.some((p) => !p)) return null;
  const sheet = split.sheet;
  if (parts.length === 1) {
    const c = parseA1Cell(parts[0]!);
    return c ? { sheet, r1: c.row, c1: c.col, r2: c.row, c2: c.col } : null;
  }
  const [a, b] = parts as [string, string];
  const ca = parseA1Cell(a);
  const cb = parseA1Cell(b);
  if (ca && cb) {
    return { sheet, r1: Math.min(ca.row, cb.row), c1: Math.min(ca.col, cb.col), r2: Math.max(ca.row, cb.row), c2: Math.max(ca.col, cb.col) };
  }
  const colA = COL_RE.exec(a);
  const colB = COL_RE.exec(b);
  if (colA && colB) {
    const x = lettersToCol(colA[1]!);
    const y = lettersToCol(colB[1]!);
    if (x >= MAX_COLS || y >= MAX_COLS) return null;
    return { sheet, r1: 0, c1: Math.min(x, y), r2: MAX_ROWS - 1, c2: Math.max(x, y) };
  }
  const rowA = ROW_RE.exec(a);
  const rowB = ROW_RE.exec(b);
  if (rowA && rowB) {
    const x = Number(rowA[1]) - 1;
    const y = Number(rowB[1]) - 1;
    if (x < 0 || y < 0 || x >= MAX_ROWS || y >= MAX_ROWS) return null;
    return { sheet, r1: Math.min(x, y), c1: 0, r2: Math.max(x, y), c2: MAX_COLS - 1 };
  }
  return null;
}

/** Quote a sheet name for use in a reference only when it is not a plain identifier. */
export function quoteSheetName(name: string): string {
  if (/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) && !/^[A-Za-z]{1,3}[0-9]+$/.test(name) && !/^(TRUE|FALSE)$/i.test(name)) return name;
  return `'${name.replace(/'/g, "''")}'`;
}

export function formatA1Cell(row: number, col: number): string {
  return `${colToLetters(col)}${row + 1}`;
}

export function formatA1Range(range: A1Range): string {
  const prefix = range.sheet ? `${quoteSheetName(range.sheet)}!` : "";
  const a = formatA1Cell(range.r1, range.c1);
  if (range.r1 === range.r2 && range.c1 === range.c2) return prefix + a;
  return `${prefix}${a}:${formatA1Cell(range.r2, range.c2)}`;
}

export function rangeContains(outer: Omit<A1Range, "sheet">, inner: Omit<A1Range, "sheet">): boolean {
  return inner.r1 >= outer.r1 && inner.r2 <= outer.r2 && inner.c1 >= outer.c1 && inner.c2 <= outer.c2;
}

export function rangesOverlap(a: Omit<A1Range, "sheet">, b: Omit<A1Range, "sheet">): boolean {
  return a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;
}
