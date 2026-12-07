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
  const m = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(ref.trim());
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

export function toNumber(val: string | number | boolean): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (typeof val === "boolean") return val ? 1 : 0;
  const trimmed = val.trim();
  if (!trimmed) return 0;
  const isPercent = trimmed.endsWith("%");
  const cleaned = trimmed.replace(/[$¥￥€£,%\s]/g, "");
  if (!cleaned) return 0;
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed)) return 0;
  return isPercent ? parsed / 100 : parsed;
}

function tryStrictNumber(val: string | number | boolean): number | null {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "boolean") return val ? 1 : 0;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (!/^[$¥￥€£]?\s*-?\d[\d,]*(\.\d+)?%?$/.test(trimmed)) return null;
  return toNumber(trimmed);
}

type FormulaError = "#REF!" | "#ERR";

function isFormulaError(val: unknown): val is FormulaError {
  return val === "#REF!" || val === "#ERR";
}

type FormulaValue = number | string | boolean;

type TokenKind =
  | "number"
  | "string"
  | "ident"
  | "op"
  | "lparen"
  | "rparen"
  | "comma"
  | "colon";

interface Token {
  kind: TokenKind;
  value: string;
}

function tokenizeFormula(input: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // String literal "..."
    if (ch === '"') {
      let str = "";
      i += 1;
      let closed = false;
      while (i < len) {
        if (input[i] === '"') {
          if (input[i + 1] === '"') {
            str += '"';
            i += 2;
          } else {
            i += 1;
            closed = true;
            break;
          }
        } else {
          str += input[i]!;
          i += 1;
        }
      }
      if (!closed) return null;
      tokens.push({ kind: "string", value: str });
      continue;
    }

    // Number literal (with optional trailing %)
    if (/[0-9]/.test(ch) || (ch === "." && i + 1 < len && /[0-9]/.test(input[i + 1]!))) {
      let numStr = "";
      let dotSeen = false;
      while (i < len) {
        const c = input[i]!;
        if (/[0-9]/.test(c)) {
          numStr += c;
          i += 1;
        } else if (c === "." && !dotSeen) {
          dotSeen = true;
          numStr += c;
          i += 1;
        } else {
          break;
        }
      }
      if (i < len && input[i] === "%") {
        numStr += "%";
        i += 1;
      }
      tokens.push({ kind: "number", value: numStr });
      continue;
    }

    // Two-character comparison operators
    const two = input.slice(i, i + 2);
    if (two === ">=" || two === "<=" || two === "!=" || two === "<>") {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }

    // Single-character operators & punctuation
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "=" || ch === ">" || ch === "<" || ch === "&") {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", value: ch });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", value: ch });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", value: ch });
      i += 1;
      continue;
    }
    if (ch === ":") {
      tokens.push({ kind: "colon", value: ch });
      i += 1;
      continue;
    }

    // Identifier / cell reference (including $A$1, $A1, A$1, SUM, COUNTIF, TRUE, FALSE)
    if (/[A-Za-z_$]/.test(ch)) {
      let ident = "";
      while (i < len && /[A-Za-z0-9_$]/.test(input[i]!)) {
        ident += input[i]!;
        i += 1;
      }
      tokens.push({ kind: "ident", value: ident });
      continue;
    }

    return null;
  }

  return tokens;
}

interface CellRange {
  minR: number;
  maxR: number;
  minC: number;
  maxC: number;
}

function matchesCriteria(cellVal: FormulaValue, criteria: FormulaValue): boolean {
  if (typeof criteria === "number") {
    const n = tryStrictNumber(cellVal);
    return n !== null && Math.abs(n - criteria) < 1e-9;
  }
  if (typeof criteria === "boolean") {
    return Boolean(cellVal) === criteria;
  }
  const critStr = String(criteria).trim();
  const opMatch = /^(>=|<=|<>|!=|=|>|<)\s*(.*)$/.exec(critStr);
  if (opMatch?.[1]) {
    const op = opMatch[1];
    const rhsRaw = (opMatch[2] ?? "").trim();
    const rhsNum = tryStrictNumber(rhsRaw);
    const lhsNum = tryStrictNumber(cellVal);
    if (rhsNum !== null && lhsNum !== null) {
      if (op === ">") return lhsNum > rhsNum;
      if (op === ">=") return lhsNum >= rhsNum;
      if (op === "<") return lhsNum < rhsNum;
      if (op === "<=") return lhsNum <= rhsNum;
      if (op === "=") return Math.abs(lhsNum - rhsNum) < 1e-9;
      if (op === "!=" || op === "<>") return Math.abs(lhsNum - rhsNum) >= 1e-9;
    }
    const lhsStr = String(cellVal).trim().toLowerCase();
    const rhsStr = rhsRaw.toLowerCase();
    if (op === "=") return lhsStr === rhsStr;
    if (op === "!=" || op === "<>") return lhsStr !== rhsStr;
    if (op === ">") return lhsStr > rhsStr;
    if (op === ">=") return lhsStr >= rhsStr;
    if (op === "<") return lhsStr < rhsStr;
    if (op === "<=") return lhsStr <= rhsStr;
    return false;
  }

  const critNum = tryStrictNumber(critStr);
  const cellNum = tryStrictNumber(cellVal);
  if (critNum !== null && cellNum !== null) {
    return Math.abs(cellNum - critNum) < 1e-9;
  }
  return String(cellVal).trim().toLowerCase() === critStr.toLowerCase();
}

function compareValues(lhs: FormulaValue, op: string, rhs: FormulaValue): boolean {
  const lNum = tryStrictNumber(lhs);
  const rNum = tryStrictNumber(rhs);
  if (lNum !== null && rNum !== null) {
    if (op === "=") return Math.abs(lNum - rNum) < 1e-9;
    if (op === "!=" || op === "<>") return Math.abs(lNum - rNum) >= 1e-9;
    if (op === ">") return lNum > rNum;
    if (op === ">=") return lNum >= rNum;
    if (op === "<") return lNum < rNum;
    if (op === "<=") return lNum <= rNum;
  }
  const lStr = String(lhs);
  const rStr = String(rhs);
  if (op === "=") return lStr.toLowerCase() === rStr.toLowerCase();
  if (op === "!=" || op === "<>") return lStr.toLowerCase() !== rStr.toLowerCase();
  if (op === ">") return lStr > rStr;
  if (op === ">=") return lStr >= rStr;
  if (op === "<") return lStr < rStr;
  if (op === "<=") return lStr <= rStr;
  return false;
}

function isTruthy(val: FormulaValue): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0 && !Number.isNaN(val);
  const s = val.trim().toLowerCase();
  return s !== "" && s !== "false" && s !== "0";
}

interface EvalContext {
  rows: SheetCell[][];
  visited: Set<string>;
  cache?: Map<string, string | number>;
  error: FormulaError | null;
}

function recordCtxError(ctx: EvalContext, err: FormulaError): void {
  if (err === "#REF!" || ctx.error === null) {
    ctx.error = err;
  }
}

function evalCellInCtx(ctx: EvalContext, r: number, c: number): string | number {
  const val = evaluateSheetCell(ctx.rows, r, c, ctx.visited, ctx.cache);
  if (isFormulaError(val)) {
    recordCtxError(ctx, val);
    return 0;
  }
  return val;
}

class FormulaParser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly ctx: EvalContext,
  ) {}

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  private consume(): Token {
    return this.tokens[this.pos++]!;
  }

  parseAll(): FormulaValue {
    const val = this.parseComparison();
    if (this.pos < this.tokens.length) {
      recordCtxError(this.ctx, "#ERR");
      return 0;
    }
    return val;
  }

  private parseComparison(): FormulaValue {
    let left = this.parseConcat();
    while (true) {
      const tok = this.peek();
      if (
        tok?.kind === "op" &&
        (tok.value === "=" ||
          tok.value === "!=" ||
          tok.value === "<>" ||
          tok.value === ">" ||
          tok.value === ">=" ||
          tok.value === "<" ||
          tok.value === "<=")
      ) {
        this.consume();
        const right = this.parseConcat();
        if (this.ctx.error) return 0;
        left = compareValues(left, tok.value, right);
      } else {
        break;
      }
    }
    return left;
  }

  private parseConcat(): FormulaValue {
    let left = this.parseAdditive();
    while (this.peek()?.kind === "op" && this.peek()!.value === "&") {
      this.consume();
      const right = this.parseAdditive();
      if (this.ctx.error) return "";
      left = `${left}${right}`;
    }
    return left;
  }

  private parseAdditive(): FormulaValue {
    let left = this.parseMultiplicative();
    while (this.peek()?.kind === "op" && (this.peek()!.value === "+" || this.peek()!.value === "-")) {
      const op = this.consume().value;
      const right = this.parseMultiplicative();
      if (this.ctx.error) return 0;
      const l = toNumber(left);
      const r = toNumber(right);
      left = op === "+" ? l + r : l - r;
    }
    return left;
  }

  private parseMultiplicative(): FormulaValue {
    let left = this.parseUnary();
    while (this.peek()?.kind === "op" && (this.peek()!.value === "*" || this.peek()!.value === "/")) {
      const op = this.consume().value;
      const right = this.parseUnary();
      if (this.ctx.error) return 0;
      const l = toNumber(left);
      const r = toNumber(right);
      if (op === "/") {
        if (r === 0) {
          recordCtxError(this.ctx, "#ERR");
          return 0;
        }
        left = l / r;
      } else {
        left = l * r;
      }
    }
    return left;
  }

  private parseUnary(): FormulaValue {
    const tok = this.peek();
    if (tok?.kind === "op" && (tok.value === "+" || tok.value === "-")) {
      this.consume();
      const inner = this.parseUnary();
      if (this.ctx.error) return 0;
      const n = toNumber(inner);
      return tok.value === "-" ? -n : n;
    }
    return this.parsePrimary();
  }

  private tryConsumeRange(): CellRange | null {
    const t0 = this.peek(0);
    const t1 = this.peek(1);
    const t2 = this.peek(2);
    if (t0?.kind === "ident" && t1?.kind === "colon" && t2?.kind === "ident") {
      const a = parseCellRef(t0.value);
      const b = parseCellRef(t2.value);
      if (a && b) {
        this.pos += 3;
        return {
          minR: Math.min(a.row, b.row),
          maxR: Math.max(a.row, b.row),
          minC: Math.min(a.col, b.col),
          maxC: Math.max(a.col, b.col),
        };
      }
    }
    return null;
  }

  private parseFunctionCall(fnName: string): FormulaValue {
    // Consume '('
    this.consume();
    const fn = fnName.toUpperCase();

    // Parse argument list, preserving ranges as CellRange objects when an arg is purely a range
    type ArgItem = { kind: "range"; range: CellRange } | { kind: "value"; value: FormulaValue };
    const args: ArgItem[] = [];

    if (this.peek()?.kind !== "rparen") {
      while (true) {
        const savedPos = this.pos;
        const range = this.tryConsumeRange();
        if (range && (this.peek()?.kind === "comma" || this.peek()?.kind === "rparen")) {
          args.push({ kind: "range", range });
        } else {
          this.pos = savedPos;
          const val = this.parseComparison();
          args.push({ kind: "value", value: val });
        }

        if (this.peek()?.kind === "comma") {
          this.consume();
          continue;
        }
        break;
      }
    }

    if (this.peek()?.kind !== "rparen") {
      recordCtxError(this.ctx, "#ERR");
      return 0;
    }
    this.consume();

    if (this.ctx.error) return 0;

    const collectNumericArgs = (): number[] => {
      const nums: number[] = [];
      for (const arg of args) {
        if (arg.kind === "range") {
          const { minR, maxR, minC, maxC } = arg.range;
          for (let r = minR; r <= maxR; r += 1) {
            for (let c = minC; c <= maxC; c += 1) {
              const v = evalCellInCtx(this.ctx, r, c);
              if (this.ctx.error) return [];
              const rawCell = this.ctx.rows[r]?.[c]?.raw.trim() ?? "";
              if (rawCell !== "") {
                nums.push(toNumber(v));
              }
            }
          }
        } else {
          nums.push(toNumber(arg.value));
        }
      }
      return nums;
    };

    if (fn === "SUM") {
      const nums = collectNumericArgs();
      return nums.reduce((acc, v) => acc + v, 0);
    }
    if (fn === "AVERAGE" || fn === "AVG") {
      const nums = collectNumericArgs();
      if (nums.length === 0) return 0;
      return nums.reduce((acc, v) => acc + v, 0) / nums.length;
    }
    if (fn === "MIN") {
      const nums = collectNumericArgs();
      if (nums.length === 0) return 0;
      let m = nums[0]!;
      for (let i = 1; i < nums.length; i += 1) if (nums[i]! < m) m = nums[i]!;
      return m;
    }
    if (fn === "MAX") {
      const nums = collectNumericArgs();
      if (nums.length === 0) return 0;
      let m = nums[0]!;
      for (let i = 1; i < nums.length; i += 1) if (nums[i]! > m) m = nums[i]!;
      return m;
    }
    if (fn === "COUNT") {
      const nums = collectNumericArgs();
      return nums.length;
    }
    if (fn === "IF") {
      if (args.length < 2 || args.length > 3) {
        recordCtxError(this.ctx, "#ERR");
        return 0;
      }
      const condArg = args[0]!;
      const condVal = condArg.kind === "value" ? condArg.value : false;
      if (isTruthy(condVal)) {
        const tArg = args[1]!;
        return tArg.kind === "value" ? tArg.value : "";
      }
      const fArg = args[2];
      return fArg && fArg.kind === "value" ? fArg.value : false;
    }
    if (fn === "ROUND") {
      if (args.length < 1 || args.length > 2) {
        recordCtxError(this.ctx, "#ERR");
        return 0;
      }
      const num = args[0]!.kind === "value" ? toNumber(args[0]!.value) : 0;
      const digits = args[1] && args[1].kind === "value" ? Math.round(toNumber(args[1].value)) : 0;
      const factor = 10 ** Math.max(-10, Math.min(10, digits));
      return Math.round(num * factor) / factor;
    }
    if (fn === "ABS") {
      if (args.length !== 1) {
        recordCtxError(this.ctx, "#ERR");
        return 0;
      }
      const num = args[0]!.kind === "value" ? toNumber(args[0]!.value) : 0;
      return Math.abs(num);
    }
    if (fn === "CONCAT" || fn === "CONCATENATE") {
      let out = "";
      for (const arg of args) {
        if (arg.kind === "range") {
          const { minR, maxR, minC, maxC } = arg.range;
          for (let r = minR; r <= maxR; r += 1) {
            for (let c = minC; c <= maxC; c += 1) {
              const v = evalCellInCtx(this.ctx, r, c);
              if (this.ctx.error) return "";
              out += String(v);
            }
          }
        } else {
          out += String(arg.value);
        }
      }
      return out;
    }
    if (fn === "COUNTIF") {
      if (args.length !== 2 || args[0]!.kind !== "range" || args[1]!.kind !== "value") {
        recordCtxError(this.ctx, "#ERR");
        return 0;
      }
      const { minR, maxR, minC, maxC } = args[0]!.range;
      const criteria = args[1]!.value;
      let count = 0;
      for (let r = minR; r <= maxR; r += 1) {
        for (let c = minC; c <= maxC; c += 1) {
          const v = evalCellInCtx(this.ctx, r, c);
          if (this.ctx.error) return 0;
          if (matchesCriteria(v, criteria)) count += 1;
        }
      }
      return count;
    }
    if (fn === "SUMIF") {
      if (
        (args.length !== 2 && args.length !== 3) ||
        args[0]!.kind !== "range" ||
        args[1]!.kind !== "value" ||
        (args[2] && args[2].kind !== "range")
      ) {
        recordCtxError(this.ctx, "#ERR");
        return 0;
      }
      const critRange = args[0]!.range;
      const criteria = args[1]!.value;
      const sumRange = args[2]?.kind === "range" ? args[2].range : critRange;
      const rowSpan = critRange.maxR - critRange.minR;
      const colSpan = critRange.maxC - critRange.minC;
      let total = 0;
      for (let dr = 0; dr <= rowSpan; dr += 1) {
        for (let dc = 0; dc <= colSpan; dc += 1) {
          const cr = critRange.minR + dr;
          const cc = critRange.minC + dc;
          const v = evalCellInCtx(this.ctx, cr, cc);
          if (this.ctx.error) return 0;
          if (matchesCriteria(v, criteria)) {
            const sr = sumRange.minR + dr;
            const sc = sumRange.minC + dc;
            const sv = evalCellInCtx(this.ctx, sr, sc);
            if (this.ctx.error) return 0;
            total += toNumber(sv);
          }
        }
      }
      return total;
    }

    recordCtxError(this.ctx, "#ERR");
    return 0;
  }

  private parsePrimary(): FormulaValue {
    const tok = this.peek();
    if (!tok) {
      recordCtxError(this.ctx, "#ERR");
      return 0;
    }

    if (tok.kind === "number") {
      this.consume();
      return toNumber(tok.value);
    }

    if (tok.kind === "string") {
      this.consume();
      return tok.value;
    }

    if (tok.kind === "lparen") {
      this.consume();
      const val = this.parseComparison();
      if (this.peek()?.kind !== "rparen") {
        recordCtxError(this.ctx, "#ERR");
        return 0;
      }
      this.consume();
      return val;
    }

    if (tok.kind === "ident") {
      // Function call
      if (this.peek(1)?.kind === "lparen") {
        this.consume();
        return this.parseFunctionCall(tok.value);
      }

      this.consume();
      const upper = tok.value.toUpperCase();
      if (upper === "TRUE") return true;
      if (upper === "FALSE") return false;

      const ref = parseCellRef(tok.value);
      if (ref) {
        return evalCellInCtx(this.ctx, ref.row, ref.col);
      }

      recordCtxError(this.ctx, "#ERR");
      return 0;
    }

    recordCtxError(this.ctx, "#ERR");
    return 0;
  }
}

export interface SheetEvalCache {
  get: (rowIdx: number, colIdx: number) => string | number;
  clear: () => void;
}

export function createSheetEvalCache(rows: SheetCell[][]): SheetEvalCache {
  const cache = new Map<string, string | number>();
  return {
    get(rowIdx: number, colIdx: number): string | number {
      const key = `${rowIdx}:${colIdx}`;
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      const val = evaluateSheetCell(rows, rowIdx, colIdx, undefined, cache);
      cache.set(key, val);
      return val;
    },
    clear() {
      cache.clear();
    },
  };
}

export function evaluateSheetCell(
  rows: SheetCell[][],
  rowIdx: number,
  colIdx: number,
  visited = new Set<string>(),
  cache?: Map<string, string | number>,
): string | number {
  const key = `${rowIdx}:${colIdx}`;
  if (cache && cache.has(key)) {
    return cache.get(key)!;
  }
  if (visited.has(key)) return "#REF!";
  const cell = rows[rowIdx]?.[colIdx];
  if (!cell) return "";
  const raw = cell.raw.trim();
  if (!raw.startsWith("=")) return cell.raw;

  const nextVisited = new Set(visited);
  nextVisited.add(key);

  const body = raw.slice(1).trim();
  if (!body) return "";

  const tokens = tokenizeFormula(body);
  if (!tokens || tokens.length === 0) {
    if (cache) cache.set(key, "#ERR");
    return "#ERR";
  }

  const ctx: EvalContext = {
    rows,
    visited: nextVisited,
    cache,
    error: null,
  };
  const parser = new FormulaParser(tokens, ctx);
  const rawResult = parser.parseAll();

  let finalResult: string | number;
  if (ctx.error) {
    finalResult = ctx.error;
  } else if (typeof rawResult === "boolean") {
    finalResult = rawResult ? "TRUE" : "FALSE";
  } else if (typeof rawResult === "number") {
    if (!Number.isFinite(rawResult)) {
      finalResult = "#ERR";
    } else {
      finalResult = Math.round(rawResult * 10000) / 10000;
    }
  } else {
    finalResult = rawResult;
  }

  if (cache) cache.set(key, finalResult);
  return finalResult;
}

export function formatCellDisplay(value: string | number, format: CellFormat = "plain"): string {
  if (value === "" || value === "#ERR" || value === "#REF!") return String(value);
  const strVal = String(value);
  const trimmed = strVal.trim();
  const numeric = typeof value === "number" ? value : Number.parseFloat(trimmed.replace(/[$¥￥€£,%\s]/g, ""));
  const hasNum =
    Number.isFinite(numeric) &&
    (typeof value === "number" || /^-?\d+(\.\d+)?%?$/.test(trimmed));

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
    if (typeof value === "string" && trimmed.endsWith("%")) {
      return `${numeric.toFixed(1)}%`;
    }
    const pct = Math.abs(numeric) <= 1 ? numeric * 100 : numeric;
    return `${pct.toFixed(1)}%`;
  }
  return strVal;
}

export function exportSheetTabCsv(tab: SheetTab): string {
  const evalCache = createSheetEvalCache(tab.rows);
  return tab.rows
    .map((row, rIdx) =>
      row
        .map((cell, cIdx) => {
          const evaluated = evalCache.get(rIdx, cIdx);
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

/** Structural insertions move absolute references along with their referenced cells. */
export function shiftFormula(raw: string, axis: "row" | "column", index: number): string {
  if (!raw.trimStart().startsWith("=")) return raw;
  return raw.replace(/"(?:[^"]|"")*"|(?<![\w.$])(\$?)([a-z]+)(\$?)([1-9]\d*)(?![\w.(])/gi,
    (token, colAnchor, letters, rowAnchor, digits) => {
      if (!letters) return token;
      if (axis === "row" && Number(digits) > index) return colAnchor + letters + rowAnchor + (Number(digits) + 1);
      const column = letterToColIndex(letters);
      if (axis === "column" && column >= index) return colAnchor + colIndexToLetter(column + 1) + rowAnchor + digits;
      return token;
    });
}

export function shiftSheetReferences(rows: SheetTab["rows"], axis: "row" | "column", index: number) {
  return rows.map(row => row.map(cell => {
    const raw = shiftFormula(cell.raw, axis, index);
    return raw === cell.raw ? cell : { ...cell, raw };
  }));
}
