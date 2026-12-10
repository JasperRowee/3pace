/** Formula tokenizer + recursive-descent parser (Excel precedence). Pure; never throws to callers. */
import { MAX_COLS, MAX_ROWS, lettersToCol, quoteSheetName, splitSheetPrefix, colToLetters } from "./a1.ts";
import { ERROR_CODES, type ErrorCode } from "./values.ts";

export type Ast =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "err"; code: ErrorCode }
  | { t: "ref"; sheet: string | null; r1: number; c1: number; r2: number; c2: number }
  | { t: "unary"; op: "-" | "+"; arg: Ast }
  | { t: "pct"; arg: Ast }
  | { t: "bin"; op: string; a: Ast; b: Ast }
  | { t: "call"; name: string; args: Ast[] }
  | { t: "arr"; rows: Ast[][] }
  | { t: "empty" }
  | { t: "name"; name: string };

export type ParseResult = { ok: true; ast: Ast; external: boolean } | { ok: false; error: string; external: boolean };

type Tok =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "err"; code: ErrorCode }
  | { k: "ref"; sheet: string | null; r1: number; c1: number; r2: number; c2: number }
  | { k: "ext" }
  | { k: "func"; name: string }
  | { k: "ident"; name: string }
  | { k: "op"; v: string }
  | { k: "("; } | { k: ")" } | { k: "," } | { k: ";" } | { k: "{" } | { k: "}" };

const IDENT = /[\p{L}\p{N}_.$]/u;
const CELL = /^\$?([A-Za-z]{1,3})\$?([0-9]{1,7})$/;
const COL = /^\$?([A-Za-z]{1,3})$/;

function cellOf(text: string): { r: number; c: number } | null {
  const m = CELL.exec(text);
  if (!m) return null;
  const c = lettersToCol(m[1]!);
  const r = Number(m[2]) - 1;
  if (r < 0 || r >= MAX_ROWS || c >= MAX_COLS) return null;
  return { r, c };
}

export function tokenize(src: string): Tok[] | string {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  let pendingSheet: string | null = null;
  const readWord = (from: number): number => {
    let j = from;
    while (j < n && IDENT.test(src[j]!)) j += 1;
    return j;
  };
  /** after a ref-ish word: optional `:other` completes a range */
  const pushRef = (word: string, end: number): number | string => {
    const sheet = pendingSheet;
    pendingSheet = null;
    const a = cellOf(word);
    const colA = COL.exec(word);
    const rowA = /^\$?(\d{1,7})$/.exec(word);
    if (src[end] === ":") {
      const j = readWord(end + 1);
      const word2 = src.slice(end + 1, j);
      const b = cellOf(word2);
      if (a && b) {
        out.push({ k: "ref", sheet, r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) });
        return j;
      }
      const colB = COL.exec(word2);
      if (colA && colB) {
        const x = lettersToCol(colA[1]!);
        const y = lettersToCol(colB[1]!);
        out.push({ k: "ref", sheet, r1: 0, c1: Math.min(x, y), r2: MAX_ROWS - 1, c2: Math.max(x, y) });
        return j;
      }
      const rowB = /^\$?(\d{1,7})$/.exec(word2);
      if (rowA && rowB) {
        const x = Number(rowA[1]) - 1;
        const y = Number(rowB[1]) - 1;
        out.push({ k: "ref", sheet, r1: Math.min(x, y), c1: 0, r2: Math.max(x, y), c2: MAX_COLS - 1 });
        return j;
      }
      return `bad range near "${word}:${word2}"`;
    }
    if (a) {
      out.push({ k: "ref", sheet, r1: a.r, c1: a.c, r2: a.r, c2: a.c });
      return end;
    }
    return `bad reference "${word}"`;
  };

  while (i < n) {
    const ch = src[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let v = "";
      for (;;) {
        if (j >= n) return "unterminated string";
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            v += '"';
            j += 2;
            continue;
          }
          break;
        }
        v += src[j];
        j += 1;
      }
      out.push({ k: "str", v });
      i = j + 1;
      continue;
    }
    if (ch === "[") return "external workbook reference";
    if (ch === "'") {
      const split = splitSheetPrefix(src.slice(i));
      if (!split || split.sheet === null) return "bad quoted sheet name";
      // consumed length = original minus rest
      const consumed = src.length - i - split.rest.length;
      pendingSheet = split.sheet;
      i += consumed;
      const j = readWord(i);
      const r = pushRef(src.slice(i, j), j);
      if (typeof r === "string") return r;
      i = r;
      continue;
    }
    if (ch === "#") {
      const code = ERROR_CODES.find((c) => src.slice(i, i + c.length).toUpperCase() === c);
      if (!code) return "bad error literal";
      out.push({ k: "err", code });
      i += code.length;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      // a row range like 2:3 or a number
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i))!;
      const after = i + m[0].length;
      if (src[after] === ":" && /^\d+$/.test(m[0]) && /^\$?\d/.test(src.slice(after + 1))) {
        const r = pushRef(m[0], after);
        if (typeof r === "string") return r;
        i = r;
        continue;
      }
      out.push({ k: "num", v: Number(m[0]) });
      i = after;
      continue;
    }
    if (IDENT.test(ch)) {
      const j = readWord(i);
      const word = src.slice(i, j);
      if (src[j] === "!") {
        if (pendingSheet !== null) return "double sheet prefix";
        pendingSheet = word;
        i = j + 1;
        const k = readWord(i);
        const r = pushRef(src.slice(i, k), k);
        if (typeof r === "string") return r;
        i = r;
        continue;
      }
      let k = j;
      while (src[k] === " ") k += 1;
      if (src[k] === "(" && !word.includes("$")) {
        out.push({ k: "func", name: word.toUpperCase() });
        i = k + 1;
        continue;
      }
      if (cellOf(word) || (COL.test(word) && src[j] === ":")) {
        const r = pushRef(word, j);
        if (typeof r === "string") return r;
        i = r;
        continue;
      }
      out.push({ k: "ident", name: word });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>") {
      out.push({ k: "op", v: two });
      i += 2;
      continue;
    }
    if ("+-*/^&=<>%".includes(ch)) {
      out.push({ k: "op", v: ch });
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "," || ch === ";" || ch === "{" || ch === "}") {
      out.push({ k: ch } as Tok);
      i += 1;
      continue;
    }
    return `unexpected "${ch}"`;
  }
  return out;
}

class Parser {
  i = 0;
  constructor(private readonly toks: Tok[]) {}
  peek(): Tok | undefined {
    return this.toks[this.i];
  }
  isOp(...ops: string[]): string | null {
    const t = this.peek();
    return t && t.k === "op" && ops.includes(t.v) ? t.v : null;
  }
  expect(k: Tok["k"]): void {
    if (this.peek()?.k !== k) throw new Error(`expected ${k}`);
    this.i += 1;
  }
  parse(): Ast {
    const ast = this.comparison();
    if (this.i < this.toks.length) throw new Error("trailing input");
    return ast;
  }
  comparison(): Ast {
    let a = this.concat();
    for (let op = this.isOp("=", "<>", "<", ">", "<=", ">="); op; op = this.isOp("=", "<>", "<", ">", "<=", ">=")) {
      this.i += 1;
      a = { t: "bin", op, a, b: this.concat() };
    }
    return a;
  }
  concat(): Ast {
    let a = this.additive();
    while (this.isOp("&")) {
      this.i += 1;
      a = { t: "bin", op: "&", a, b: this.additive() };
    }
    return a;
  }
  additive(): Ast {
    let a = this.multiplicative();
    for (let op = this.isOp("+", "-"); op; op = this.isOp("+", "-")) {
      this.i += 1;
      a = { t: "bin", op, a, b: this.multiplicative() };
    }
    return a;
  }
  multiplicative(): Ast {
    let a = this.power();
    for (let op = this.isOp("*", "/"); op; op = this.isOp("*", "/")) {
      this.i += 1;
      a = { t: "bin", op, a, b: this.power() };
    }
    return a;
  }
  power(): Ast {
    let a = this.unary();
    while (this.isOp("^")) {
      this.i += 1;
      a = { t: "bin", op: "^", a, b: this.unary() };
    }
    return a;
  }
  unary(): Ast {
    const op = this.isOp("-", "+");
    if (op) {
      this.i += 1;
      return { t: "unary", op: op as "-" | "+", arg: this.unary() };
    }
    return this.postfix();
  }
  postfix(): Ast {
    let a = this.primary();
    while (this.isOp("%")) {
      this.i += 1;
      a = { t: "pct", arg: a };
    }
    return a;
  }
  primary(): Ast {
    const t = this.peek();
    if (!t) throw new Error("unexpected end");
    this.i += 1;
    switch (t.k) {
      case "num":
        return { t: "num", v: t.v };
      case "str":
        return { t: "str", v: t.v };
      case "err":
        return { t: "err", code: t.code };
      case "ref":
        return { t: "ref", sheet: t.sheet, r1: t.r1, c1: t.c1, r2: t.r2, c2: t.c2 };
      case "ident": {
        const up = t.name.toUpperCase();
        if (up === "TRUE" || up === "FALSE") return { t: "bool", v: up === "TRUE" };
        return { t: "name", name: t.name };
      }
      case "(": {
        const inner = this.comparison();
        this.expect(")");
        return inner;
      }
      case "func": {
        const args: Ast[] = [];
        if (this.peek()?.k === ")") {
          this.i += 1;
          return { t: "call", name: t.name, args };
        }
        for (;;) {
          const nx = this.peek();
          if (nx?.k === "," || nx?.k === ")") args.push({ t: "empty" });
          else args.push(this.comparison());
          const sep = this.peek();
          if (sep?.k === ",") {
            this.i += 1;
            continue;
          }
          this.expect(")");
          return { t: "call", name: t.name, args };
        }
      }
      case "{": {
        const rows: Ast[][] = [[]];
        for (;;) {
          const neg = this.isOp("-");
          if (neg) this.i += 1;
          const v = this.primary();
          if (v.t !== "num" && v.t !== "str" && v.t !== "bool" && v.t !== "err") throw new Error("array literal must hold constants");
          rows[rows.length - 1]!.push(neg && v.t === "num" ? { t: "num", v: -v.v } : v);
          const sep = this.peek();
          this.i += 1;
          if (sep?.k === ",") continue;
          if (sep?.k === ";") {
            rows.push([]);
            continue;
          }
          if (sep?.k === "}") break;
          throw new Error("bad array literal");
        }
        const w = rows[0]!.length;
        if (rows.some((r) => r.length !== w)) throw new Error("ragged array literal");
        return { t: "arr", rows };
      }
      default:
        throw new Error(`unexpected token ${t.k}`);
    }
  }
}

/** Parse a formula (with or without the leading "="). */
export function parseFormula(raw: string): ParseResult {
  const src = raw.startsWith("=") ? raw.slice(1) : raw;
  const toks = tokenize(src);
  if (typeof toks === "string") return { ok: false, error: toks, external: toks === "external workbook reference" };
  if (toks.length === 0) return { ok: false, error: "empty formula", external: false };
  try {
    return { ok: true, ast: new Parser(toks).parse(), external: false };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), external: false };
  }
}

/** Static references of an AST, in order of appearance (deduplicated by the caller). */
export function collectRefs(ast: Ast, out: Array<Extract<Ast, { t: "ref" }>> = []): Array<Extract<Ast, { t: "ref" }>> {
  switch (ast.t) {
    case "ref":
      out.push(ast);
      break;
    case "unary":
    case "pct":
      collectRefs(ast.arg, out);
      break;
    case "bin":
      collectRefs(ast.a, out);
      collectRefs(ast.b, out);
      break;
    case "call":
      for (const a of ast.args) collectRefs(a, out);
      break;
    default:
      break;
  }
  return out;
}

export const VOLATILE_FUNCTIONS = new Set(["TODAY", "NOW", "RAND", "RANDBETWEEN", "OFFSET", "INDIRECT"]);

export function isVolatile(ast: Ast): boolean {
  switch (ast.t) {
    case "call":
      return VOLATILE_FUNCTIONS.has(ast.name) || ast.args.some(isVolatile);
    case "unary":
    case "pct":
      return isVolatile(ast.arg);
    case "bin":
      return isVolatile(ast.a) || isVolatile(ast.b);
    default:
      return false;
  }
}

/**
 * Splits a formula the way its grammar reads it: `[code, "string", code, "string", …]` (odd indices are string
 * literals, quotes included). A single-quoted sheet name (`'数"据"表'`, `''` = escaped quote) stays inside its code
 * segment — a `"` in it never opens a string; a `'` inside a string literal (`"it's"`, `""` = escaped quote) never
 * opens a sheet name. Unterminated quotes run to the end of the formula.
 */
export function splitFormulaStrings(raw: string): string[] {
  const out: string[] = [];
  let code = "";
  const closing = (from: number, q: string): number => {
    let j = from + 1;
    while (j < raw.length) {
      if (raw[j] === q) {
        if (raw[j + 1] === q) {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j += 1;
    }
    return raw.length;
  };
  for (let i = 0; i < raw.length; ) {
    const ch = raw[i]!;
    if (ch === "'") {
      const end = closing(i, "'");
      code += raw.slice(i, end);
      i = end;
    } else if (ch === '"') {
      const end = closing(i, '"');
      out.push(code, raw.slice(i, end));
      code = "";
      i = end;
    } else {
      code += ch;
      i += 1;
    }
  }
  out.push(code);
  return out;
}

/**
 * Removes Excel's future-function compatibility prefixes (`_xlfn.`, `_xlws.`, possibly chained) from FUNCTION
 * identifiers only — `_xlfn.MAXIFS(` → `MAXIFS(`. Lexed per the formula grammar: string literals (`"…"`, `""`
 * escapes) and quoted sheet names (`'…'`, `''` escapes) are left verbatim, and an identifier must start at a token
 * boundary and be directly followed by `(` (an unquoted sheet name such as `_xlfn.abc!A1` is not a call).
 */
export function stripExcelFunctionPrefixes(raw: string): string {
  return splitFormulaStrings(raw)
    .map((seg, i) =>
      i % 2 === 1
        ? seg
        : seg
            .split(/('(?:[^']|'')*'?)/)
            .map((part, j) => (j % 2 === 1 ? part : part.replace(/(?<![\p{L}\p{N}_.$'!])(?:_xlfn\.|_xlws\.)+(?=[A-Za-z][A-Za-z0-9_.]*\()/gu, "")))
            .join(""),
    )
    .join("");
}

// ---- reference shifting for row / column insertion & deletion ----
const REF_IN_TEXT =
  /(?<![\p{L}\p{N}_.$])((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?::(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7}))?(?![\p{L}\p{N}_(])/gu;

export interface ShiftSpec {
  /** title of the sheet the formula lives in */
  formulaSheet: string;
  /** title of the sheet whose rows / cols moved */
  targetSheet: string;
  axis: "row" | "col";
  at: number;
  /** positive = inserted, negative = deleted */
  delta: number;
}

function sheetFromPrefix(prefix: string | undefined): string | null {
  if (!prefix) return null;
  const body = prefix.slice(0, -1);
  return body.startsWith("'") ? body.slice(1, -1).replace(/''/g, "'") : body;
}

/** Rewrites references in a formula after a structural change. References into deleted cells become #REF!. */
export function shiftFormulaRefs(raw: string, spec: ShiftSpec): string {
  if (!raw.startsWith("=")) return raw;
  // keep string literals untouched
  const parts = splitFormulaStrings(raw);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(REF_IN_TEXT, (whole, prefix: string | undefined, d1: string, l1: string, d2: string, n1: string, d3?: string, l2?: string, d4?: string, n2?: string) => {
        const sheet = sheetFromPrefix(prefix) ?? spec.formulaSheet;
        if (!same(sheet, spec.targetSheet)) return whole;
        let a = spec.axis === "row" ? Number(n1) - 1 : lettersToCol(l1);
        let b = l2 !== undefined ? (spec.axis === "row" ? Number(n2) - 1 : lettersToCol(l2)) : a;
        if (spec.delta > 0) {
          if (a >= spec.at) a += spec.delta;
          if (b >= spec.at) b += spec.delta;
        } else {
          const lo = spec.at;
          const hi = spec.at - spec.delta - 1;
          const fix = (x: number, isEnd: boolean): number | null => {
            if (x < lo) return x;
            if (x > hi) return x + spec.delta;
            return isEnd ? lo - 1 : lo; // collapsed into the deleted block
          };
          if (l2 === undefined) {
            if (a >= lo && a <= hi) return "#REF!";
            a = fix(a, false)!;
            b = a;
          } else {
            if (a >= lo && b <= hi) return "#REF!";
            const na = a >= lo && a <= hi ? lo : fix(a, false)!;
            const nb = b >= lo && b <= hi ? lo - 1 : fix(b, true)!;
            a = na;
            b = nb;
          }
        }
        const fmt = (dc: string, l: string, dr: string, nr: string, v: number) =>
          spec.axis === "row" ? `${dc}${l}${dr}${v + 1}` : `${dc}${colToLetters(v)}${dr}${nr}`;
        const p = prefix ?? "";
        const first = fmt(d1, l1, d2, n1, a);
        if (l2 === undefined) return p + first;
        return `${p}${first}:${fmt(d3 ?? "", l2, d4 ?? "", n2 ?? "", b)}`;
      });
    })
    .join("");
}

/**
 * Copy-style relocation (fill / paste / sort): every RELATIVE row / column part of every A1 reference moves by
 * (dRow, dCol); `$`-anchored parts stay. String literals and whole-row / whole-column refs are untouched. A
 * reference pushed off the grid becomes #REF!.
 */
export function offsetFormulaRefs(raw: string, dRow: number, dCol: number): string {
  if (!raw.startsWith("=") || (!dRow && !dCol)) return raw;
  const parts = splitFormulaStrings(raw);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(REF_IN_TEXT, (_whole, prefix: string | undefined, d1: string, l1: string, d2: string, n1: string, d3?: string, l2?: string, d4?: string, n2?: string) => {
        const one = (dc: string, l: string, dr: string, n: string): string | null => {
          const c = dc ? lettersToCol(l) : lettersToCol(l) + dCol;
          const r = dr ? Number(n) - 1 : Number(n) - 1 + dRow;
          if (c < 0 || r < 0 || c >= MAX_COLS || r >= MAX_ROWS) return null;
          return `${dc}${colToLetters(c)}${dr}${r + 1}`;
        };
        const first = one(d1, l1, d2, n1);
        const second = l2 !== undefined ? one(d3 ?? "", l2, d4 ?? "", n2 ?? "") : "";
        if (first === null || second === null) return "#REF!";
        return `${prefix ?? ""}${first}${l2 !== undefined ? `:${second}` : ""}`;
      });
    })
    .join("");
}

/** a sheet prefix (`Name!` or `'Quoted ''name'''!`) that starts a reference */
const SHEET_PREFIX_IN_TEXT = /(?<![\p{L}\p{N}_.$'])('(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!/gu;

/**
 * Rewrites the sheet part of every cross-sheet reference: `rename(title)` gets the referenced title (unquoted,
 * `''` unescaped) and returns the new title, or null to keep it. All prefixes are mapped in one pass, so swaps
 * (A→B, B→A) never chain. The new title is re-quoted / re-escaped as the formula syntax needs. String literals
 * are left untouched.
 */
export function renameSheetRefs(raw: string, rename: (title: string) => string | null): string {
  if (!raw.startsWith("=")) return raw;
  return splitFormulaStrings(raw)
    .map((part, idx) =>
      idx % 2 === 1
        ? part
        : part.replace(SHEET_PREFIX_IN_TEXT, (whole, prefix: string) => {
            const title = prefix.startsWith("'") ? prefix.slice(1, -1).replace(/''/g, "'") : prefix;
            const next = rename(title);
            return next === null ? whole : `${quoteSheetName(next)}!`;
          }),
    )
    .join("");
}

export { quoteSheetName };
