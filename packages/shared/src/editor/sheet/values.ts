/** Formula value model: blank (null), number, string, boolean, error, range reference, array literal. */
export type ErrorCode = "#DIV/0!" | "#N/A" | "#NAME?" | "#REF!" | "#VALUE!" | "#NUM!" | "#CIRCULAR!" | "#ERROR!" | "#NULL!";

export class SheetError {
  constructor(readonly code: ErrorCode) {}
  toString(): string {
    return this.code;
  }
}

export const ERR = {
  div0: new SheetError("#DIV/0!"),
  na: new SheetError("#N/A"),
  name: new SheetError("#NAME?"),
  ref: new SheetError("#REF!"),
  value: new SheetError("#VALUE!"),
  num: new SheetError("#NUM!"),
  circ: new SheetError("#CIRCULAR!"),
  parse: new SheetError("#ERROR!"),
} as const;

export const ERROR_CODES: readonly ErrorCode[] = ["#DIV/0!", "#N/A", "#NAME?", "#REF!", "#VALUE!", "#NUM!", "#CIRCULAR!", "#ERROR!", "#NULL!"];

export type Scalar = number | string | boolean | SheetError | null;

export interface RangeValue {
  kind: "range";
  sheet: number;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface ArrayValue {
  kind: "array";
  rows: Scalar[][];
}

export type Value = Scalar | RangeValue | ArrayValue | undefined; // undefined = omitted argument

export const isError = (v: unknown): v is SheetError => v instanceof SheetError;
export const isRange = (v: unknown): v is RangeValue => typeof v === "object" && v !== null && (v as RangeValue).kind === "range";
export const isArray = (v: unknown): v is ArrayValue => typeof v === "object" && v !== null && (v as ArrayValue).kind === "array";

const NUMERIC_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** Literal (non-formula) cell text → value. `'` prefix forces text. */
export function parseLiteral(raw: string): Scalar {
  if (raw === "") return null;
  if (raw.startsWith("'")) return raw.slice(1);
  const t = raw.trim();
  if (NUMERIC_RE.test(t)) return Number(t);
  if (/^[+-]?(\d+\.?\d*|\.\d+)%$/.test(t)) return Number(t.slice(0, -1)) / 100;
  const up = t.toUpperCase();
  if (up === "TRUE") return true;
  if (up === "FALSE") return false;
  if ((ERROR_CODES as readonly string[]).includes(up)) return new SheetError(up as ErrorCode);
  return raw;
}

/** Number coercion as in Excel arithmetic: blank→0, bool→0/1, numeric text→number, other text→#VALUE! */
export function toNum(v: Scalar): number | SheetError {
  if (v === null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof SheetError) return v;
  const t = v.trim();
  if (t === "") return 0;
  if (NUMERIC_RE.test(t)) return Number(t);
  if (/^[+-]?(\d+\.?\d*|\.\d+)%$/.test(t)) return Number(t.slice(0, -1)) / 100;
  const d = parseDateText(t);
  if (d !== null) return d;
  return ERR.value;
}

export function toBool(v: Scalar): boolean | SheetError {
  if (v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (v instanceof SheetError) return v;
  const up = v.trim().toUpperCase();
  if (up === "TRUE") return true;
  if (up === "FALSE") return false;
  return ERR.value;
}

/** General number → text (15 significant digits, like Excel's General format). */
export function numToText(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  return String(Number(n.toPrecision(15)));
}

export function toText(v: Scalar): string | SheetError {
  if (v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return numToText(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return v;
}

// ---- dates (1900 date system serials) ----
const EPOCH = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;

export function dateToSerial(y: number, m: number, d: number): number {
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / DAY_MS);
}

export function serialToDate(serial: number): { y: number; m: number; d: number; dow: number } {
  const dt = new Date(EPOCH + Math.floor(serial) * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), dow: dt.getUTCDay() };
}

/** "2026-01-02", "2026/1/2" → serial, else null */
export function parseDateText(t: string): number | null {
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  let serial = dateToSerial(y, mo, d);
  if (m[4]) serial += (Number(m[4]) * 3600 + Number(m[5]) * 60 + Number(m[6] ?? 0)) / 86400;
  return serial;
}

// ---- comparison & criteria ----
const typeRank = (v: Scalar): number => (v === null ? 0 : typeof v === "number" ? 1 : typeof v === "string" ? 2 : typeof v === "boolean" ? 3 : 4);

/** Excel ordering: numbers < text < booleans; text compares case-insensitively; blank acts as 0 / "". */
export function compareValues(a: Scalar, b: Scalar): number {
  if (a === null && b === null) return 0;
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" && typeof b === "number") return a === b ? 0 : a < b ? -1 : 1;
  if (typeof a === "string" && typeof b === "string") {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return x === y ? 0 : x < y ? -1 : 1;
  }
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return 0;
}

export function wildcardToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "~" && i + 1 < pattern.length) {
      out += pattern[i + 1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    } else if (ch === "*") out += "[\\s\\S]*";
    else if (ch === "?") out += "[\\s\\S]";
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}

/** COUNTIF-style criterion → predicate over cell values. */
export function criterionPredicate(crit: Scalar): (v: Scalar) => boolean {
  if (crit instanceof SheetError) return (v) => v instanceof SheetError && v.code === crit.code;
  if (typeof crit === "number") return (v) => (typeof v === "number" ? v === crit : typeof v === "string" && v.trim() !== "" && Number(v) === crit);
  if (typeof crit === "boolean") return (v) => v === crit;
  const text = crit ?? "";
  const m = /^(<=|>=|<>|=|<|>)([\s\S]*)$/.exec(text);
  const op = m ? m[1]! : "=";
  const operand = m ? m[2]! : text;
  const opNum = operand.trim() !== "" && NUMERIC_RE.test(operand.trim()) ? Number(operand.trim()) : null;
  if (operand === "" && (op === "=" || op === "<>")) {
    return op === "=" ? (v) => v === null || v === "" : (v) => !(v === null || v === "");
  }
  if (opNum !== null) {
    const cmp = (v: Scalar): number | null => (typeof v === "number" ? v - opNum : typeof v === "string" && NUMERIC_RE.test(v.trim()) ? Number(v) - opNum : null);
    switch (op) {
      case "=": return (v) => cmp(v) === 0;
      case "<>": return (v) => cmp(v) !== 0;
      case "<": return (v) => { const c = cmp(v); return c !== null && c < 0; };
      case ">": return (v) => { const c = cmp(v); return c !== null && c > 0; };
      case "<=": return (v) => { const c = cmp(v); return c !== null && c <= 0; };
      default: return (v) => { const c = cmp(v); return c !== null && c >= 0; };
    }
  }
  if (op === "=" || op === "<>") {
    const re = wildcardToRegExp(operand);
    const hit = (v: Scalar) => {
      const t = v === null ? "" : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : typeof v === "number" ? numToText(v) : v instanceof SheetError ? v.code : v;
      return re.test(t);
    };
    return op === "=" ? hit : (v) => !hit(v);
  }
  return (v) => {
    if (typeof v !== "string") return false;
    const c = compareValues(v, operand);
    return op === "<" ? c < 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : c >= 0;
  };
}
