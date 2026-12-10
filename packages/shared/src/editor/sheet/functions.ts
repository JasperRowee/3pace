/** Function library. Every function receives evaluated arguments (ranges stay as RangeValue). */
import { formatWithPattern } from "./format.ts";
import {
  ERR,
  SheetError,
  compareValues,
  criterionPredicate,
  dateToSerial,
  isArray,
  isError,
  isRange,
  numToText,
  serialToDate,
  toBool,
  toNum,
  toText,
  wildcardToRegExp,
  type RangeValue,
  type Scalar,
  type Value,
} from "./values.ts";

export interface FnContext {
  /** read one cell value (evaluates formulas, records nothing) */
  cell(sheet: number, r: number, c: number): Scalar;
  /** used rows / cols of a sheet, to clip whole-column ranges */
  bounds(sheet: number): { rows: number; cols: number };
  /** register a dynamic range dependency (OFFSET) */
  track(range: RangeValue): void;
  now(): Date;
}

type Fn = (args: Value[], ctx: FnContext) => Value;

// ---------- grid helpers ----------
interface Grid {
  h: number;
  w: number;
  get(i: number, j: number): Scalar;
  fromRange: boolean;
}

function clip(r: RangeValue, ctx: FnContext): RangeValue {
  const b = ctx.bounds(r.sheet);
  return { ...r, r2: Math.min(r.r2, Math.max(r.r1, b.rows - 1)), c2: Math.min(r.c2, Math.max(r.c1, b.cols - 1)) };
}

export function grid(v: Value, ctx: FnContext): Grid {
  if (isRange(v)) {
    const r = clip(v, ctx);
    return { h: r.r2 - r.r1 + 1, w: r.c2 - r.c1 + 1, get: (i, j) => ctx.cell(r.sheet, r.r1 + i, r.c1 + j), fromRange: true };
  }
  if (isArray(v)) return { h: v.rows.length, w: v.rows[0]?.length ?? 0, get: (i, j) => v.rows[i]?.[j] ?? null, fromRange: false };
  const s = (v === undefined ? null : v) as Scalar;
  return { h: 1, w: 1, get: () => s, fromRange: false };
}

/** scalar from a value: 1×1 ranges are dereferenced; larger ranges → #VALUE! */
export function scalar(v: Value, ctx: FnContext): Scalar {
  if (v === undefined) return null;
  if (isRange(v)) {
    if (v.r1 === v.r2 && v.c1 === v.c2) return ctx.cell(v.sheet, v.r1, v.c1);
    return ERR.value;
  }
  if (isArray(v)) return v.rows[0]?.[0] ?? null;
  return v;
}

function* cells(v: Value, ctx: FnContext): Generator<{ v: Scalar; direct: boolean }> {
  if (isRange(v) || isArray(v)) {
    const g = grid(v, ctx);
    for (let i = 0; i < g.h; i += 1) for (let j = 0; j < g.w; j += 1) yield { v: g.get(i, j), direct: false };
  } else yield { v: v === undefined ? null : v, direct: true };
}

/** numbers as aggregate functions see them: ranges skip text/bool/blank, direct args coerce. */
function numbers(args: Value[], ctx: FnContext): number[] | SheetError {
  const out: number[] = [];
  for (const a of args) {
    for (const { v, direct } of cells(a, ctx)) {
      if (v instanceof SheetError) return v;
      if (typeof v === "number") out.push(v);
      else if (direct && v !== null) {
        const n = toNum(v);
        if (n instanceof SheetError) return n;
        out.push(n);
      }
    }
  }
  return out;
}

const num = (v: Value, ctx: FnContext, dflt?: number): number | SheetError => {
  if (v === undefined && dflt !== undefined) return dflt;
  return toNum(scalar(v, ctx));
};
const text = (v: Value, ctx: FnContext): string | SheetError => toText(scalar(v, ctx));

/** first error among numeric args or the numbers */
function nums(ctx: FnContext, ...vals: Array<[Value, number?]>): number[] | SheetError {
  const out: number[] = [];
  for (const [v, d] of vals) {
    const n = num(v, ctx, d);
    if (n instanceof SheetError) return n;
    out.push(n);
  }
  return out;
}

function roundTo(n: number, digits: number, mode: "half" | "up" | "down"): number {
  const sign = n < 0 ? -1 : 1;
  const f = 10 ** digits;
  const scaled = Number((Math.abs(n) * f).toPrecision(15));
  const r = mode === "half" ? Math.round(scaled) : mode === "up" ? Math.ceil(scaled) : Math.floor(scaled);
  return (sign * r) / f;
}

// ---------- criteria aggregates ----------
function criteriaMask(pairs: Value[], ctx: FnContext, h: number, w: number): boolean[] | SheetError {
  const mask = new Array<boolean>(h * w).fill(true);
  for (let p = 0; p < pairs.length; p += 2) {
    const g = grid(pairs[p], ctx);
    if (g.h !== h || g.w !== w) return ERR.value;
    const pred = criterionPredicate(scalar(pairs[p + 1], ctx));
    for (let i = 0; i < h; i += 1) for (let j = 0; j < w; j += 1) if (mask[i * w + j] && !pred(g.get(i, j))) mask[i * w + j] = false;
  }
  return mask;
}

function ifsAggregate(target: Value, pairs: Value[], ctx: FnContext, reduce: (xs: number[]) => number | SheetError): Value {
  if (pairs.length === 0 || pairs.length % 2 !== 0) return ERR.value;
  const g = grid(target, ctx);
  const mask = criteriaMask(pairs, ctx, g.h, g.w);
  if (mask instanceof SheetError) return mask;
  const xs: number[] = [];
  for (let i = 0; i < g.h; i += 1)
    for (let j = 0; j < g.w; j += 1) {
      if (!mask[i * g.w + j]) continue;
      const v = g.get(i, j);
      if (v instanceof SheetError) return v;
      if (typeof v === "number") xs.push(v);
    }
  return reduce(xs);
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const mean = (xs: number[]) => (xs.length ? sum(xs) / xs.length : ERR.div0);
function variance(xs: number[], sample: boolean): number | SheetError {
  const n = xs.length;
  if (n < (sample ? 2 : 1)) return ERR.div0;
  const m = sum(xs) / n;
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (sample ? n - 1 : n);
}

// ---------- lookup helpers ----------
function lookupEq(a: Scalar, b: Scalar): boolean {
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  return a === b || (a !== null && b !== null && typeof a === typeof b && compareValues(a, b) === 0);
}

/** index in a 1-D list per match mode; -1 when not found */
function findIndex(list: Scalar[], v: Scalar, mode: number, reverse: boolean): number {
  const order = list.map((_, i) => i);
  if (reverse) order.reverse();
  if (mode === 2) {
    const re = wildcardToRegExp(typeof v === "string" ? v : String(toText(v)));
    for (const i of order) {
      const x = list[i]!;
      if (x !== null && !(x instanceof SheetError) && re.test(String(toText(x)))) return i;
    }
    return -1;
  }
  for (const i of order) if (lookupEq(list[i]!, v)) return i;
  if (mode === 0) return -1;
  let best = -1;
  for (const i of order) {
    const x = list[i]!;
    if (x === null || x instanceof SheetError || typeof x !== typeof v) continue;
    const c = compareValues(x, v);
    if (mode === -1 && c < 0 && (best < 0 || compareValues(x, list[best]!) > 0)) best = i;
    if (mode === 1 && c > 0 && (best < 0 || compareValues(x, list[best]!) < 0)) best = i;
  }
  return best;
}

/** sorted approximate match: last position whose value <= v (ascending) or >= v (descending) */
function approxIndex(list: Scalar[], v: Scalar, descending: boolean): number {
  let best = -1;
  for (let i = 0; i < list.length; i += 1) {
    const x = list[i]!;
    if (x === null || x instanceof SheetError || typeof x !== typeof v) continue;
    const c = compareValues(x, v);
    if (descending ? c >= 0 : c <= 0) best = i;
    else if (!descending) break;
  }
  return best;
}

function vector(v: Value, ctx: FnContext): { list: Scalar[]; vertical: boolean } | SheetError {
  const g = grid(v, ctx);
  if (g.h > 1 && g.w > 1) return ERR.na;
  const vertical = g.w === 1;
  const n = vertical ? g.h : g.w;
  const list: Scalar[] = [];
  for (let k = 0; k < n; k += 1) list.push(vertical ? g.get(k, 0) : g.get(0, k));
  return { list, vertical };
}

function subRange(v: Value, ctx: FnContext, i: number, j: number, h = 1, w = 1): Value {
  if (isRange(v)) return { kind: "range", sheet: v.sheet, r1: v.r1 + i, c1: v.c1 + j, r2: v.r1 + i + h - 1, c2: v.c1 + j + w - 1 };
  const g = grid(v, ctx);
  if (h === 1 && w === 1) return g.get(i, j);
  const rows: Scalar[][] = [];
  for (let a = 0; a < h; a += 1) {
    const row: Scalar[] = [];
    for (let b = 0; b < w; b += 1) row.push(g.get(i + a, j + b));
    rows.push(row);
  }
  return { kind: "array", rows };
}

// ---------- dates ----------
function serialOf(v: Value, ctx: FnContext): number | SheetError {
  const s = scalar(v, ctx);
  const n = toNum(s);
  if (n instanceof SheetError) return n;
  return Math.floor(n);
}

function addMonths(serial: number, months: number): { y: number; m: number; d: number } {
  const { y, m, d } = serialToDate(serial);
  const total = y * 12 + (m - 1) + months;
  return { y: Math.floor(total / 12), m: (total % 12) + 1, d };
}
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// ---------- finance ----------
function irr(flows: number[], guess: number): number | SheetError {
  if (!flows.some((f) => f > 0) || !flows.some((f) => f < 0)) return ERR.num;
  let r = guess;
  for (let it = 0; it < 100; it += 1) {
    let f = 0;
    let df = 0;
    for (let t = 0; t < flows.length; t += 1) {
      f += flows[t]! / (1 + r) ** t;
      df -= (t * flows[t]!) / (1 + r) ** (t + 1);
    }
    if (df === 0) return ERR.num;
    const next = r - f / df;
    if (!Number.isFinite(next)) return ERR.num;
    if (Math.abs(next - r) < 1e-10) return next;
    r = next;
  }
  return ERR.num;
}

function rateFn(n: number, pmt: number, pv: number, fv: number, type: number, guess: number): number | SheetError {
  const f = (r: number) => (Math.abs(r) < 1e-12 ? pv + pmt * n + fv : pv * (1 + r) ** n + (pmt * (1 + r * type) * ((1 + r) ** n - 1)) / r + fv);
  let r = guess;
  for (let it = 0; it < 100; it += 1) {
    const y = f(r);
    const h = 1e-7;
    const d = (f(r + h) - f(r - h)) / (2 * h);
    if (d === 0 || !Number.isFinite(d)) return ERR.num;
    const next = r - y / d;
    if (Math.abs(next - r) < 1e-10) return next;
    r = next;
  }
  return ERR.num;
}

// ---------- the table ----------
const agg =
  (fn: (xs: number[]) => number | SheetError): Fn =>
  (args, ctx) => {
    const xs = numbers(args, ctx);
    return xs instanceof SheetError ? xs : fn(xs);
  };

export const FUNCTIONS: Record<string, Fn> = {
  // ---- math / aggregate ----
  SUM: agg(sum),
  PRODUCT: agg((xs) => xs.reduce((a, b) => a * b, 1)),
  AVERAGE: agg(mean),
  AVG: agg(mean),
  MIN: agg((xs) => (xs.length ? Math.min(...xs) : 0)),
  MAX: agg((xs) => (xs.length ? Math.max(...xs) : 0)),
  COUNT: (args, ctx) => {
    let n = 0;
    for (const a of args) for (const { v, direct } of cells(a, ctx)) if (typeof v === "number" || (direct && v !== null && !(toNum(v) instanceof SheetError))) n += 1;
    return n;
  },
  COUNTA: (args, ctx) => {
    let n = 0;
    for (const a of args) for (const { v } of cells(a, ctx)) if (v !== null && v !== "") n += 1;
    return n;
  },
  COUNTBLANK: (args, ctx) => {
    let n = 0;
    for (const { v } of cells(args[0], ctx)) if (v === null || v === "") n += 1;
    return n;
  },
  ROUND: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1], 0]); return x instanceof SheetError ? x : roundTo(x[0]!, x[1]!, "half"); },
  ROUNDUP: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1], 0]); return x instanceof SheetError ? x : roundTo(x[0]!, x[1]!, "up"); },
  ROUNDDOWN: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1], 0]); return x instanceof SheetError ? x : roundTo(x[0]!, x[1]!, "down"); },
  TRUNC: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1], 0]); return x instanceof SheetError ? x : roundTo(x[0]!, x[1]!, "down"); },
  INT: (a, ctx) => { const x = num(a[0], ctx); return x instanceof SheetError ? x : Math.floor(x); },
  MOD: (a, ctx) => {
    const x = nums(ctx, [a[0]], [a[1]]);
    if (x instanceof SheetError) return x;
    const [n, d] = x as [number, number];
    return d === 0 ? ERR.div0 : n - d * Math.floor(n / d);
  },
  ABS: (a, ctx) => { const x = num(a[0], ctx); return x instanceof SheetError ? x : Math.abs(x); },
  SIGN: (a, ctx) => { const x = num(a[0], ctx); return x instanceof SheetError ? x : Math.sign(x); },
  POWER: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1]]); if (x instanceof SheetError) return x; const r = x[0]! ** x[1]!; return Number.isFinite(r) ? r : ERR.num; },
  SQRT: (a, ctx) => { const x = num(a[0], ctx); return x instanceof SheetError ? x : x < 0 ? ERR.num : Math.sqrt(x); },
  EXP: (a, ctx) => { const x = num(a[0], ctx); return x instanceof SheetError ? x : Math.exp(x); },
  LN: (a, ctx) => { const x = num(a[0], ctx); return x instanceof SheetError ? x : x <= 0 ? ERR.num : Math.log(x); },
  LOG10: (a, ctx) => { const x = num(a[0], ctx); return x instanceof SheetError ? x : x <= 0 ? ERR.num : Math.log10(x); },
  LOG: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1], 10]); return x instanceof SheetError ? x : x[0]! <= 0 || x[1]! <= 0 || x[1] === 1 ? ERR.num : Math.log(x[0]!) / Math.log(x[1]!); },
  PI: () => Math.PI,
  CEILING: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1], 1]); if (x instanceof SheetError) return x; return x[1] === 0 ? 0 : Math.ceil(x[0]! / x[1]!) * x[1]!; },
  FLOOR: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1], 1]); if (x instanceof SheetError) return x; return x[1] === 0 ? ERR.div0 : Math.floor(x[0]! / x[1]!) * x[1]!; },
  RAND: () => Math.random(),
  RANDBETWEEN: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1]]); if (x instanceof SheetError) return x; const lo = Math.ceil(x[0]!); const hi = Math.floor(x[1]!); return hi < lo ? ERR.num : lo + Math.floor(Math.random() * (hi - lo + 1)); },
  SUMPRODUCT: (args, ctx) => {
    const gs = args.map((a) => grid(a, ctx));
    const g0 = gs[0];
    if (!g0) return ERR.value;
    if (gs.some((g) => g.h !== g0.h || g.w !== g0.w)) return ERR.value;
    let total = 0;
    for (let i = 0; i < g0.h; i += 1)
      for (let j = 0; j < g0.w; j += 1) {
        let p = 1;
        for (const g of gs) {
          const v = g.get(i, j);
          if (v instanceof SheetError) return v;
          p *= typeof v === "number" ? v : 0;
        }
        total += p;
      }
    return total;
  },
  // ---- conditional aggregates ----
  SUMIF: (a, ctx) => ifsAggregate(a[2] ?? a[0], [a[0], a[1]], ctx, sum),
  SUMIFS: (a, ctx) => ifsAggregate(a[0], a.slice(1), ctx, sum),
  COUNTIF: (a, ctx) => {
    const g = grid(a[0], ctx);
    const pred = criterionPredicate(scalar(a[1], ctx));
    let n = 0;
    for (let i = 0; i < g.h; i += 1) for (let j = 0; j < g.w; j += 1) if (pred(g.get(i, j))) n += 1;
    return n;
  },
  COUNTIFS: (a, ctx) => {
    if (a.length === 0 || a.length % 2) return ERR.value;
    const g = grid(a[0], ctx);
    const mask = criteriaMask(a, ctx, g.h, g.w);
    return mask instanceof SheetError ? mask : mask.filter(Boolean).length;
  },
  AVERAGEIF: (a, ctx) => ifsAggregate(a[2] ?? a[0], [a[0], a[1]], ctx, mean),
  AVERAGEIFS: (a, ctx) => ifsAggregate(a[0], a.slice(1), ctx, mean),
  MAXIFS: (a, ctx) => ifsAggregate(a[0], a.slice(1), ctx, (xs) => (xs.length ? Math.max(...xs) : 0)),
  MINIFS: (a, ctx) => ifsAggregate(a[0], a.slice(1), ctx, (xs) => (xs.length ? Math.min(...xs) : 0)),
  // ---- statistics ----
  MEDIAN: agg((xs) => {
    if (!xs.length) return ERR.num;
    const s = [...xs].sort((x, y) => x - y);
    const m = s.length >> 1;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  }),
  "STDEV.S": agg((xs) => { const v = variance(xs, true); return v instanceof SheetError ? v : Math.sqrt(v); }),
  STDEV: agg((xs) => { const v = variance(xs, true); return v instanceof SheetError ? v : Math.sqrt(v); }),
  "STDEV.P": agg((xs) => { const v = variance(xs, false); return v instanceof SheetError ? v : Math.sqrt(v); }),
  STDEVP: agg((xs) => { const v = variance(xs, false); return v instanceof SheetError ? v : Math.sqrt(v); }),
  "VAR.S": agg((xs) => variance(xs, true)),
  VAR: agg((xs) => variance(xs, true)),
  "VAR.P": agg((xs) => variance(xs, false)),
  VARP: agg((xs) => variance(xs, false)),
  LARGE: (a, ctx) => {
    const xs = numbers([a[0]], ctx);
    const k = num(a[1], ctx);
    if (xs instanceof SheetError) return xs;
    if (k instanceof SheetError) return k;
    const s = [...xs].sort((x, y) => y - x);
    return k < 1 || k > s.length ? ERR.num : s[Math.ceil(k) - 1]!;
  },
  SMALL: (a, ctx) => {
    const xs = numbers([a[0]], ctx);
    const k = num(a[1], ctx);
    if (xs instanceof SheetError) return xs;
    if (k instanceof SheetError) return k;
    const s = [...xs].sort((x, y) => x - y);
    return k < 1 || k > s.length ? ERR.num : s[Math.ceil(k) - 1]!;
  },
  "RANK.EQ": (a, ctx) => rank(a, ctx),
  RANK: (a, ctx) => rank(a, ctx),
  "PERCENTILE.INC": (a, ctx) => percentile(a, ctx),
  PERCENTILE: (a, ctx) => percentile(a, ctx),
  // ---- finance ----
  PMT: (a, ctx) => {
    const x = nums(ctx, [a[0]], [a[1]], [a[2]], [a[3], 0], [a[4], 0]);
    if (x instanceof SheetError) return x;
    const [r, n, pv, fv, type] = x as [number, number, number, number, number];
    if (n === 0) return ERR.num;
    if (r === 0) return -(pv + fv) / n;
    const f = (1 + r) ** n;
    return -(r * (fv + pv * f)) / ((1 + r * type) * (f - 1));
  },
  PV: (a, ctx) => {
    const x = nums(ctx, [a[0]], [a[1]], [a[2]], [a[3], 0], [a[4], 0]);
    if (x instanceof SheetError) return x;
    const [r, n, pmt, fv, type] = x as [number, number, number, number, number];
    if (r === 0) return -(fv + pmt * n);
    const f = (1 + r) ** n;
    return -(fv + (pmt * (1 + r * type) * (f - 1)) / r) / f;
  },
  FV: (a, ctx) => {
    const x = nums(ctx, [a[0]], [a[1]], [a[2]], [a[3], 0], [a[4], 0]);
    if (x instanceof SheetError) return x;
    const [r, n, pmt, pv, type] = x as [number, number, number, number, number];
    if (r === 0) return -(pv + pmt * n);
    const f = (1 + r) ** n;
    return -(pv * f + (pmt * (1 + r * type) * (f - 1)) / r);
  },
  NPV: (a, ctx) => {
    const r = num(a[0], ctx);
    if (r instanceof SheetError) return r;
    const xs = numbers(a.slice(1), ctx);
    if (xs instanceof SheetError) return xs;
    return xs.reduce((acc, v, i) => acc + v / (1 + r) ** (i + 1), 0);
  },
  IRR: (a, ctx) => {
    const xs = numbers([a[0]], ctx);
    const g = num(a[1], ctx, 0.1);
    if (xs instanceof SheetError) return xs;
    if (g instanceof SheetError) return g;
    return irr(xs, g);
  },
  RATE: (a, ctx) => {
    const x = nums(ctx, [a[0]], [a[1]], [a[2]], [a[3], 0], [a[4], 0], [a[5], 0.1]);
    if (x instanceof SheetError) return x;
    return rateFn(...(x as [number, number, number, number, number, number]));
  },
  // ---- lookup ----
  VLOOKUP: (a, ctx) => tableLookup(a, ctx, true),
  HLOOKUP: (a, ctx) => tableLookup(a, ctx, false),
  XLOOKUP: (a, ctx) => {
    const v = scalar(a[0], ctx);
    if (v instanceof SheetError) return v;
    const look = vector(a[1], ctx);
    if (look instanceof SheetError) return ERR.value;
    const mode = num(a[4], ctx, 0);
    const search = num(a[5], ctx, 1);
    if (mode instanceof SheetError) return mode;
    if (search instanceof SheetError) return search;
    // Excel: match_mode ∈ {0,-1,1,2}, search_mode ∈ {1,-1,2,-2}; anything else is #VALUE!
    if (![0, -1, 1, 2].includes(mode) || ![1, -1, 2, -2].includes(search)) return ERR.value;
    // the return array must line up with the lookup array, or a hit could read a cell outside return_array
    const ret = grid(a[2], ctx);
    if ((look.vertical ? ret.h : ret.w) !== look.list.length) return ERR.value;
    const idx = findIndex(look.list, v, mode, search < 0);
    if (idx < 0) return a[3] === undefined ? ERR.na : scalar(a[3], ctx);
    if (look.vertical) return ret.w === 1 ? subRange(a[2], ctx, idx, 0) : subRange(a[2], ctx, idx, 0, 1, ret.w);
    return ret.h === 1 ? subRange(a[2], ctx, 0, idx) : subRange(a[2], ctx, 0, idx, ret.h, 1);
  },
  INDEX: (a, ctx) => {
    const g = grid(a[0], ctx);
    const r = num(a[1], ctx, 0);
    const c = num(a[2], ctx, 0);
    if (r instanceof SheetError) return r;
    if (c instanceof SheetError) return c;
    let row = r;
    let col = c;
    if (a[2] === undefined && g.h === 1) {
      col = r;
      row = 1;
    }
    if (row < 0 || col < 0 || row > g.h || col > g.w) return ERR.ref;
    if (row === 0 && col === 0) return a[0];
    if (row === 0) return subRange(a[0], ctx, 0, col - 1, g.h, 1);
    if (col === 0) return g.w === 1 ? subRange(a[0], ctx, row - 1, 0) : subRange(a[0], ctx, row - 1, 0, 1, g.w);
    return subRange(a[0], ctx, row - 1, col - 1);
  },
  MATCH: (a, ctx) => {
    const v = scalar(a[0], ctx);
    if (v instanceof SheetError) return v;
    const look = vector(a[1], ctx);
    if (look instanceof SheetError) return look;
    const type = num(a[2], ctx, 1);
    if (type instanceof SheetError) return type;
    const idx = type === 0 ? findIndex(look.list, v, typeof v === "string" && /[*?]/.test(v) ? 2 : 0, false) : approxIndex(look.list, v, type < 0);
    return idx < 0 ? ERR.na : idx + 1;
  },
  XMATCH: (a, ctx) => {
    const v = scalar(a[0], ctx);
    if (v instanceof SheetError) return v;
    const look = vector(a[1], ctx);
    if (look instanceof SheetError) return look;
    const mode = num(a[2], ctx, 0);
    const search = num(a[3], ctx, 1);
    if (mode instanceof SheetError) return mode;
    if (search instanceof SheetError) return search;
    // same rule as XLOOKUP: match_mode ∈ {0,-1,1,2}, search_mode ∈ {1,-1,2,-2}
    if (![0, -1, 1, 2].includes(mode) || ![1, -1, 2, -2].includes(search)) return ERR.value;
    const idx = findIndex(look.list, v, mode, search < 0);
    return idx < 0 ? ERR.na : idx + 1;
  },
  CHOOSE: (a, ctx) => {
    const i = num(a[0], ctx);
    if (i instanceof SheetError) return i;
    const k = Math.floor(i);
    return k < 1 || k >= a.length ? ERR.value : a[k];
  },
  OFFSET: (a, ctx) => {
    const base = a[0];
    if (!isRange(base)) return ERR.value;
    const x = nums(ctx, [a[1]], [a[2]], [a[3], base.r2 - base.r1 + 1], [a[4], base.c2 - base.c1 + 1]);
    if (x instanceof SheetError) return x;
    const [dr, dc, h, w] = x as [number, number, number, number];
    const r1 = base.r1 + dr;
    const c1 = base.c1 + dc;
    if (r1 < 0 || c1 < 0 || h < 1 || w < 1) return ERR.ref;
    const out: RangeValue = { kind: "range", sheet: base.sheet, r1, c1, r2: r1 + h - 1, c2: c1 + w - 1 };
    ctx.track(out);
    return out;
  },
  ROWS: (a, ctx) => grid(a[0], ctx).h,
  COLUMNS: (a, ctx) => grid(a[0], ctx).w,
  // ---- logic ----
  IF: (a, ctx) => {
    const c = toBool(scalar(a[0], ctx));
    if (c instanceof SheetError) return c;
    return c ? (a[1] === undefined ? true : a[1]) : a[2] === undefined ? false : a[2];
  },
  IFS: (a, ctx) => {
    for (let i = 0; i + 1 < a.length; i += 2) {
      const c = toBool(scalar(a[i], ctx));
      if (c instanceof SheetError) return c;
      if (c) return a[i + 1];
    }
    return ERR.na;
  },
  IFERROR: (a, ctx) => (isError(scalarOrSelf(a[0], ctx)) ? a[1] ?? "" : a[0]),
  IFNA: (a, ctx) => {
    const v = scalarOrSelf(a[0], ctx);
    return v instanceof SheetError && v.code === "#N/A" ? a[1] ?? "" : a[0];
  },
  AND: (a, ctx) => logical(a, ctx, (xs) => xs.every(Boolean)),
  OR: (a, ctx) => logical(a, ctx, (xs) => xs.some(Boolean)),
  XOR: (a, ctx) => logical(a, ctx, (xs) => xs.filter(Boolean).length % 2 === 1),
  NOT: (a, ctx) => { const b = toBool(scalar(a[0], ctx)); return b instanceof SheetError ? b : !b; },
  TRUE: () => true,
  FALSE: () => false,
  SWITCH: (a, ctx) => {
    const v = scalar(a[0], ctx);
    if (v instanceof SheetError) return v;
    let i = 1;
    for (; i + 1 < a.length; i += 2) if (lookupEq(scalar(a[i], ctx), v)) return a[i + 1];
    return i < a.length ? a[i] : ERR.na;
  },
  // ---- info ----
  ISBLANK: (a, ctx) => scalar(a[0], ctx) === null,
  ISNUMBER: (a, ctx) => typeof scalar(a[0], ctx) === "number",
  ISTEXT: (a, ctx) => typeof scalar(a[0], ctx) === "string",
  ISERROR: (a, ctx) => isError(scalarOrSelf(a[0], ctx)),
  ISNA: (a, ctx) => { const v = scalarOrSelf(a[0], ctx); return v instanceof SheetError && v.code === "#N/A"; },
  NA: () => ERR.na,
  // ---- text ----
  CONCAT: (a, ctx) => concatAll(a, ctx),
  CONCATENATE: (a, ctx) => concatAll(a, ctx),
  TEXTJOIN: (a, ctx) => {
    const d = text(a[0], ctx);
    const ignore = toBool(scalar(a[1], ctx));
    if (d instanceof SheetError) return d;
    if (ignore instanceof SheetError) return ignore;
    const parts: string[] = [];
    for (const arg of a.slice(2))
      for (const { v } of cells(arg, ctx)) {
        if (v instanceof SheetError) return v;
        const t = toText(v) as string;
        if (ignore && t === "") continue;
        parts.push(t);
      }
    return parts.join(d);
  },
  LEFT: (a, ctx) => { const t = text(a[0], ctx); const n = num(a[1], ctx, 1); if (t instanceof SheetError) return t; if (n instanceof SheetError) return n; return n < 0 ? ERR.value : t.slice(0, n); },
  RIGHT: (a, ctx) => { const t = text(a[0], ctx); const n = num(a[1], ctx, 1); if (t instanceof SheetError) return t; if (n instanceof SheetError) return n; return n < 0 ? ERR.value : n === 0 ? "" : t.slice(-n); },
  MID: (a, ctx) => {
    const t = text(a[0], ctx);
    const x = nums(ctx, [a[1]], [a[2]]);
    if (t instanceof SheetError) return t;
    if (x instanceof SheetError) return x;
    return x[0]! < 1 || x[1]! < 0 ? ERR.value : t.substr(x[0]! - 1, x[1]!);
  },
  LEN: (a, ctx) => { const t = text(a[0], ctx); return t instanceof SheetError ? t : t.length; },
  TRIM: (a, ctx) => { const t = text(a[0], ctx); return t instanceof SheetError ? t : t.trim().replace(/ {2,}/g, " "); },
  UPPER: (a, ctx) => { const t = text(a[0], ctx); return t instanceof SheetError ? t : t.toUpperCase(); },
  LOWER: (a, ctx) => { const t = text(a[0], ctx); return t instanceof SheetError ? t : t.toLowerCase(); },
  PROPER: (a, ctx) => { const t = text(a[0], ctx); return t instanceof SheetError ? t : t.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase()); },
  REPT: (a, ctx) => { const t = text(a[0], ctx); const n = num(a[1], ctx); if (t instanceof SheetError) return t; if (n instanceof SheetError) return n; return n < 0 || t.length * n > 32767 ? ERR.value : t.repeat(Math.floor(n)); },
  EXACT: (a, ctx) => { const x = text(a[0], ctx); const y = text(a[1], ctx); if (x instanceof SheetError) return x; if (y instanceof SheetError) return y; return x === y; },
  SUBSTITUTE: (a, ctx) => {
    const t = text(a[0], ctx);
    const o = text(a[1], ctx);
    const n = text(a[2], ctx);
    if (t instanceof SheetError) return t;
    if (o instanceof SheetError) return o;
    if (n instanceof SheetError) return n;
    if (!o) return t;
    if (a[3] === undefined) return t.split(o).join(n);
    const k = num(a[3], ctx);
    if (k instanceof SheetError) return k;
    let idx = -1;
    for (let i = 0; i < k; i += 1) {
      idx = t.indexOf(o, idx + 1);
      if (idx < 0) return t;
    }
    return t.slice(0, idx) + n + t.slice(idx + o.length);
  },
  FIND: (a, ctx) => findText(a, ctx, false),
  SEARCH: (a, ctx) => findText(a, ctx, true),
  TEXT: (a, ctx) => {
    const v = scalar(a[0], ctx);
    const p = text(a[1], ctx);
    if (p instanceof SheetError) return p;
    const n = toNum(v);
    if (n instanceof SheetError) return typeof v === "string" ? v : n;
    return formatWithPattern(n, p);
  },
  VALUE: (a, ctx) => toNum(scalar(a[0], ctx)),
  // ---- dates ----
  DATE: (a, ctx) => { const x = nums(ctx, [a[0]], [a[1]], [a[2]]); return x instanceof SheetError ? x : dateToSerial(Math.floor(x[0]!), Math.floor(x[1]!), Math.floor(x[2]!)); },
  TODAY: (_a, ctx) => { const d = ctx.now(); return dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()); },
  NOW: (_a, ctx) => { const d = ctx.now(); return dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400; },
  YEAR: (a, ctx) => { const s = serialOf(a[0], ctx); return s instanceof SheetError ? s : serialToDate(s).y; },
  MONTH: (a, ctx) => { const s = serialOf(a[0], ctx); return s instanceof SheetError ? s : serialToDate(s).m; },
  DAY: (a, ctx) => { const s = serialOf(a[0], ctx); return s instanceof SheetError ? s : serialToDate(s).d; },
  WEEKDAY: (a, ctx) => { const s = serialOf(a[0], ctx); return s instanceof SheetError ? s : serialToDate(s).dow + 1; },
  DAYS: (a, ctx) => { const e = serialOf(a[0], ctx); const s = serialOf(a[1], ctx); if (e instanceof SheetError) return e; if (s instanceof SheetError) return s; return e - s; },
  EDATE: (a, ctx) => {
    const s = serialOf(a[0], ctx);
    const m = num(a[1], ctx);
    if (s instanceof SheetError) return s;
    if (m instanceof SheetError) return m;
    const t = addMonths(s, Math.trunc(m));
    return dateToSerial(t.y, t.m, Math.min(t.d, lastDay(t.y, t.m)));
  },
  EOMONTH: (a, ctx) => {
    const s = serialOf(a[0], ctx);
    const m = num(a[1], ctx);
    if (s instanceof SheetError) return s;
    if (m instanceof SheetError) return m;
    const t = addMonths(s, Math.trunc(m));
    return dateToSerial(t.y, t.m, lastDay(t.y, t.m));
  },
  DATEDIF: (a, ctx) => {
    const s = serialOf(a[0], ctx);
    const e = serialOf(a[1], ctx);
    const unit = text(a[2], ctx);
    if (s instanceof SheetError) return s;
    if (e instanceof SheetError) return e;
    if (unit instanceof SheetError) return unit;
    if (e < s) return ERR.num;
    const A = serialToDate(s);
    const B = serialToDate(e);
    let months = (B.y - A.y) * 12 + (B.m - A.m);
    if (B.d < A.d) months -= 1;
    switch (unit.toUpperCase()) {
      case "D": return e - s;
      case "M": return months;
      case "Y": return Math.floor(months / 12);
      case "YM": return months % 12;
      case "MD": return B.d >= A.d ? B.d - A.d : e - dateToSerial(B.y, B.m - 1, A.d);
      default: return ERR.num;
    }
  },
  NETWORKDAYS: (a, ctx) => {
    const s = serialOf(a[0], ctx);
    const e = serialOf(a[1], ctx);
    if (s instanceof SheetError) return s;
    if (e instanceof SheetError) return e;
    const holidays = new Set<number>();
    if (a[2] !== undefined) for (const { v } of cells(a[2], ctx)) if (typeof v === "number") holidays.add(Math.floor(v));
    const [lo, hi, sign] = s <= e ? [s, e, 1] : [e, s, -1];
    let n = 0;
    for (let d = lo; d <= hi; d += 1) {
      const dow = serialToDate(d).dow;
      if (dow !== 0 && dow !== 6 && !holidays.has(d)) n += 1;
    }
    return n * sign;
  },
};

function scalarOrSelf(v: Value, ctx: FnContext): Scalar {
  if (isRange(v) || isArray(v)) {
    const g = grid(v, ctx);
    return g.h === 1 && g.w === 1 ? g.get(0, 0) : null;
  }
  return v === undefined ? null : v;
}

function rank(a: Value[], ctx: FnContext): Value {
  const v = num(a[0], ctx);
  const xs = numbers([a[1]], ctx);
  const order = num(a[2], ctx, 0);
  if (v instanceof SheetError) return v;
  if (xs instanceof SheetError) return xs;
  if (order instanceof SheetError) return order;
  if (!xs.includes(v)) return ERR.na;
  return 1 + xs.filter((x) => (order ? x < v : x > v)).length;
}

function percentile(a: Value[], ctx: FnContext): Value {
  const xs = numbers([a[0]], ctx);
  const p = num(a[1], ctx);
  if (xs instanceof SheetError) return xs;
  if (p instanceof SheetError) return p;
  if (!xs.length || p < 0 || p > 1) return ERR.num;
  const s = [...xs].sort((x, y) => x - y);
  const pos = (s.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

function tableLookup(a: Value[], ctx: FnContext, vertical: boolean): Value {
  const v = scalar(a[0], ctx);
  if (v instanceof SheetError) return v;
  const g = grid(a[1], ctx);
  const k = num(a[2], ctx);
  if (k instanceof SheetError) return k;
  const approx = a[3] === undefined ? true : toBool(scalar(a[3], ctx));
  if (approx instanceof SheetError) return approx;
  const n = vertical ? g.h : g.w;
  const span = vertical ? g.w : g.h;
  if (k < 1) return ERR.value;
  if (k > span) return ERR.ref;
  const keys: Scalar[] = [];
  for (let i = 0; i < n; i += 1) keys.push(vertical ? g.get(i, 0) : g.get(0, i));
  const idx = approx ? approxIndex(keys, v, false) : findIndex(keys, v, typeof v === "string" && /[*?]/.test(v) ? 2 : 0, false);
  if (idx < 0) return ERR.na;
  return vertical ? g.get(idx, k - 1) : g.get(k - 1, idx);
}

function logical(a: Value[], ctx: FnContext, f: (xs: boolean[]) => boolean): Value {
  const xs: boolean[] = [];
  for (const arg of a)
    for (const { v, direct } of cells(arg, ctx)) {
      if (v instanceof SheetError) return v;
      if (v === null || (!direct && typeof v === "string")) continue;
      const b = toBool(v);
      if (b instanceof SheetError) return b;
      xs.push(b);
    }
  return xs.length ? f(xs) : ERR.value;
}

function concatAll(a: Value[], ctx: FnContext): Value {
  let out = "";
  for (const arg of a)
    for (const { v } of cells(arg, ctx)) {
      if (v instanceof SheetError) return v;
      out += toText(v) as string;
    }
  return out;
}

function findText(a: Value[], ctx: FnContext, insensitive: boolean): Value {
  const needle = text(a[0], ctx);
  const hay = text(a[1], ctx);
  const start = num(a[2], ctx, 1);
  if (needle instanceof SheetError) return needle;
  if (hay instanceof SheetError) return hay;
  if (start instanceof SheetError) return start;
  if (start < 1 || start > hay.length + 1) return ERR.value;
  if (insensitive) {
    const re = new RegExp(wildcardToRegExp(needle).source.slice(1, -1), "i");
    const m = re.exec(hay.slice(start - 1));
    return m ? m.index + start : ERR.value;
  }
  const idx = hay.indexOf(needle, start - 1);
  return idx < 0 ? ERR.value : idx + 1;
}

export { numToText };
