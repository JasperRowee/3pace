/**
 * Workbook formula engine shared by desktop, mobile and server.
 * - lazy evaluation with a per-cell cache
 * - static dependency graph (cell → dependents, range subscriptions) → incremental invalidation
 * - cycle detection (#CIRCULAR!), deep chains evaluated without stack overflow (deferred evaluation)
 */
import type { SheetCell, SheetTab } from "../../models.ts";
import { formatA1Range } from "./a1.ts";
import { type Ast, collectRefs, isVolatile, parseFormula } from "./formula.ts";
import { formatDisplay, type AnyDisplayFormat } from "./format.ts";
import { FUNCTIONS, type FnContext, scalar } from "./functions.ts";
import {
  ERR,
  SheetError,
  compareValues,
  isArray,
  isRange,
  parseLiteral,
  toNum,
  toText,
  type RangeValue,
  type Scalar,
  type Value,
} from "./values.ts";

const MAX_DEPTH = 300;

class Defer {
  constructor(readonly key: number) {}
}

interface Compiled {
  ast: Ast | null;
  error: SheetError | null;
  volatile: boolean;
  ranges: RangeValue[];
}

const key = (s: number, r: number, c: number) => (s * 1_048_576 + r) * 16_384 + c;
const unkey = (k: number) => ({ s: Math.floor(k / (1_048_576 * 16_384)), r: Math.floor(k / 16_384) % 1_048_576, c: k % 16_384 });

export interface SheetEngine {
  getValue(sheetId: string, r: number, c: number): Scalar;
  display(sheetId: string, r: number, c: number, format?: AnyDisplayFormat): string;
  setCell(sheetId: string, r: number, c: number, raw: string): void;
  /** evaluate an ad-hoc formula in the context of a sheet (e.g. "旧值" previews) */
  evaluateFormula(sheetId: string, raw: string): Scalar;
  precedentsOf(sheetId: string, r: number, c: number): string[];
  sheetIndex(sheetIdOrTitle: string): number;
  sheets(): SheetTab[];
  stats(): { evaluations: number };
}

export function createSheetEngine(input: SheetTab[], opts: { now?: () => Date } = {}): SheetEngine {
  // private copy of the raw grid (rows array per sheet; cells are read-only references)
  const tabs: SheetTab[] = input.map((t) => ({ ...t, rows: t.rows.slice() }));
  const byId = new Map<string, number>();
  const byTitle = new Map<string, number>();
  tabs.forEach((t, i) => {
    byId.set(t.id, i);
    byTitle.set(t.title.toLowerCase(), i);
  });
  const cache = new Map<number, Scalar>();
  const compiled = new Map<number, Compiled>();
  const dependents = new Map<number, Set<number>>();
  const rangeSubs: Array<Array<{ range: RangeValue; dep: number }>> = tabs.map(() => []);
  const volatile = new Set<number>();
  const visiting = new Set<number>();
  let evaluations = 0;
  const now = opts.now ?? (() => new Date());

  const rawAt = (s: number, r: number, c: number): string => tabs[s]?.rows[r]?.[c]?.raw ?? "";

  function compile(k: number, s: number, raw: string): Compiled {
    let c = compiled.get(k);
    if (c) return c;
    const p = parseFormula(raw);
    if (!p.ok) c = { ast: null, error: p.external ? ERR.ref : ERR.parse, volatile: false, ranges: [] };
    else {
      const ranges: RangeValue[] = [];
      let bad = false;
      for (const ref of collectRefs(p.ast)) {
        const si = ref.sheet === null ? s : byTitle.get(ref.sheet.toLowerCase());
        if (si === undefined) {
          bad = true;
          continue;
        }
        ranges.push({ kind: "range", sheet: si, r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2 });
      }
      c = { ast: p.ast, error: null, volatile: isVolatile(p.ast), ranges };
      void bad;
      // register dependencies
      for (const rg of ranges) {
        if (rg.r1 === rg.r2 && rg.c1 === rg.c2) {
          const pk = key(rg.sheet, rg.r1, rg.c1);
          let set = dependents.get(pk);
          if (!set) dependents.set(pk, (set = new Set()));
          set.add(k);
        } else rangeSubs[rg.sheet]!.push({ range: rg, dep: k });
      }
      if (c.volatile) volatile.add(k);
    }
    compiled.set(k, c);
    return c;
  }

  function uncompile(k: number) {
    const c = compiled.get(k);
    if (!c) return;
    compiled.delete(k);
    volatile.delete(k);
    for (const rg of c.ranges) {
      if (rg.r1 === rg.r2 && rg.c1 === rg.c2) dependents.get(key(rg.sheet, rg.r1, rg.c1))?.delete(k);
      else {
        const subs = rangeSubs[rg.sheet]!;
        const idx = subs.findIndex((x) => x.dep === k && x.range === rg);
        if (idx >= 0) subs.splice(idx, 1);
      }
    }
  }

  function invalidate(start: number[]) {
    const queue = [...start];
    const seen = new Set<number>();
    while (queue.length) {
      const k = queue.pop()!;
      if (seen.has(k)) continue;
      seen.add(k);
      cache.delete(k);
      const deps = dependents.get(k);
      if (deps) for (const d of deps) queue.push(d);
      const { s, r, c } = unkey(k);
      for (const sub of rangeSubs[s] ?? []) {
        const g = sub.range;
        if (r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2) queue.push(sub.dep);
      }
    }
  }

  const ctxFor = (depth: number): FnContext => ({
    cell: (s, r, c) => cellValue(s, r, c, depth),
    bounds: (s) => {
      const rows = tabs[s]?.rows ?? [];
      let cols = 0;
      for (const row of rows) if (row.length > cols) cols = row.length;
      return { rows: rows.length, cols };
    },
    track: () => {},
    now,
  });

  /** cells on the current top-level deferral stack that are not resolved yet */
  let topPending: Set<number> | null = null;

  function cellValue(s: number, r: number, c: number, depth: number): Scalar {
    const raw = rawAt(s, r, c);
    if (!raw.startsWith("=")) return parseLiteral(raw);
    const k = key(s, r, c);
    const hit = cache.get(k);
    if (hit !== undefined || cache.has(k)) return hit as Scalar;
    if (visiting.has(k)) return ERR.circ;
    // a cell still waiting lower on the deferral stack depends (transitively) on the cell being evaluated: a cycle
    // longer than MAX_DEPTH. Without this check the deferral offset drifts around the loop and never meets it.
    if (depth > 0 && topPending?.has(k)) return ERR.circ;
    if (depth > MAX_DEPTH) throw new Defer(k);
    const comp = compile(k, s, raw);
    if (comp.error) {
      cache.set(k, comp.error);
      return comp.error;
    }
    visiting.add(k);
    let v: Scalar;
    try {
      v = toScalarResult(evalAst(comp.ast!, s, depth + 1), depth + 1);
    } finally {
      visiting.delete(k);
    }
    evaluations += 1;
    cache.set(k, v);
    return v;
  }

  function toScalarResult(v: Value, depth: number): Scalar {
    if (isRange(v)) return scalar(v, ctxFor(depth));
    if (isArray(v)) return v.rows[0]?.[0] ?? null;
    return v === undefined ? null : v;
  }

  /** top-level evaluation with deferral of deep chains (no recursion deeper than MAX_DEPTH) */
  function evaluateTop(s: number, r: number, c: number): Scalar {
    const raw = rawAt(s, r, c);
    if (!raw.startsWith("=")) return parseLiteral(raw);
    const k0 = key(s, r, c);
    const stack = [k0];
    const pending = new Set([k0]);
    const outerPending = topPending;
    topPending = pending;
    try {
    let guard = 0;
    while (stack.length) {
      if ((guard += 1) > 5_000_000) return ERR.circ;
      const k = stack[stack.length - 1]!;
      const p = unkey(k);
      try {
        cellValue(p.s, p.r, p.c, 0);
        stack.pop();
        pending.delete(k);
      } catch (e) {
        if (!(e instanceof Defer)) throw e;
        visiting.clear();
        if (pending.has(e.key)) cache.set(e.key, ERR.circ); // a cycle longer than MAX_DEPTH
        else {
          stack.push(e.key);
          pending.add(e.key);
        }
      }
    }
    return cache.get(k0) ?? null;
    } finally {
      topPending = outerPending;
    }
  }

  function scalarOf(v: Value, depth: number): Scalar {
    return toScalarResult(v, depth);
  }

  function arith(op: string, x: Scalar, y: Scalar): Scalar {
    if (x instanceof SheetError) return x;
    if (y instanceof SheetError) return y;
    if (op === "&") return (toText(x) as string) + (toText(y) as string);
    if (["=", "<>", "<", ">", "<=", ">="].includes(op)) {
      const cmp = compareValues(x, y);
      switch (op) {
        case "=": return cmp === 0;
        case "<>": return cmp !== 0;
        case "<": return cmp < 0;
        case ">": return cmp > 0;
        case "<=": return cmp <= 0;
        default: return cmp >= 0;
      }
    }
    const a = toNum(x);
    const b = toNum(y);
    if (a instanceof SheetError) return a;
    if (b instanceof SheetError) return b;
    switch (op) {
      case "+": return a + b;
      case "-": return a - b;
      case "*": return a * b;
      case "/": return b === 0 ? ERR.div0 : a / b;
      case "^": {
        const r = a ** b;
        return Number.isFinite(r) ? r : ERR.num;
      }
      default: return ERR.value;
    }
  }

  function evalAst(ast: Ast, s: number, depth: number): Value {
    switch (ast.t) {
      case "num": return ast.v;
      case "str": return ast.v;
      case "bool": return ast.v;
      case "err": return new SheetError(ast.code);
      case "empty": return undefined;
      case "name": return ERR.name;
      case "ref": {
        const si = ast.sheet === null ? s : byTitle.get(ast.sheet.toLowerCase());
        if (si === undefined) return ERR.ref;
        return { kind: "range", sheet: si, r1: ast.r1, c1: ast.c1, r2: ast.r2, c2: ast.c2 };
      }
      case "arr":
        return { kind: "array", rows: ast.rows.map((row) => row.map((x) => scalarOf(evalAst(x, s, depth), depth))) };
      case "unary": {
        const v = scalarOf(evalAst(ast.arg, s, depth), depth);
        if (v instanceof SheetError) return v;
        const n = toNum(v);
        if (n instanceof SheetError) return n;
        return ast.op === "-" ? -n : n;
      }
      case "pct": {
        const n = toNum(scalarOf(evalAst(ast.arg, s, depth), depth));
        return n instanceof SheetError ? n : n / 100;
      }
      case "bin":
        return arith(ast.op, scalarOf(evalAst(ast.a, s, depth), depth), scalarOf(evalAst(ast.b, s, depth), depth));
      case "call": {
        const fn = FUNCTIONS[ast.name];
        if (!fn) return ERR.name;
        const args = ast.args.map((a) => evalAst(a, s, depth));
        const out = fn(args, ctxFor(depth));
        return out;
      }
    }
  }

  function idx(sheetId: string): number {
    const i = byId.get(sheetId) ?? byTitle.get(sheetId.toLowerCase());
    if (i === undefined) throw new Error(`unknown sheet ${sheetId}`);
    return i;
  }

  function fmtOf(cell: SheetCell | undefined): AnyDisplayFormat | undefined {
    return cell?.displayFormat ?? cell?.format;
  }

  return {
    getValue(sheetId, r, c) {
      return evaluateTop(idx(sheetId), r, c);
    },
    display(sheetId, r, c, format) {
      const s = idx(sheetId);
      return formatDisplay(evaluateTop(s, r, c), format ?? fmtOf(tabs[s]?.rows[r]?.[c]));
    },
    setCell(sheetId, r, c, raw) {
      const s = idx(sheetId);
      const tab = tabs[s]!;
      while (tab.rows.length <= r) tab.rows.push([]);
      const row = (tab.rows[r] = tab.rows[r]!.slice());
      while (row.length <= c) row.push({ raw: "" });
      row[c] = { ...row[c]!, raw };
      const k = key(s, r, c);
      uncompile(k);
      invalidate([k, ...volatile]);
    },
    evaluateFormula(sheetId, raw) {
      const s = idx(sheetId);
      if (!raw.startsWith("=")) return parseLiteral(raw);
      const p = parseFormula(raw);
      if (!p.ok) return p.external ? ERR.ref : ERR.parse;
      try {
        return scalarOf(evalAst(p.ast, s, 0), 0);
      } catch (e) {
        if (e instanceof Defer) return ERR.circ;
        throw e;
      }
    },
    precedentsOf(sheetId, r, c) {
      const s = idx(sheetId);
      const raw = rawAt(s, r, c);
      if (!raw.startsWith("=")) return [];
      const p = parseFormula(raw);
      if (!p.ok) return [];
      const out: string[] = [];
      for (const ref of collectRefs(p.ast)) {
        const si = ref.sheet === null ? s : byTitle.get(ref.sheet.toLowerCase());
        const title = si === undefined ? ref.sheet : si === s ? null : tabs[si]!.title;
        const text = formatA1Range({ sheet: title, r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2 });
        if (!out.includes(text)) out.push(text);
      }
      return out;
    },
    sheetIndex: (id) => byId.get(id) ?? byTitle.get(id.toLowerCase()) ?? -1,
    sheets: () => tabs,
    stats: () => ({ evaluations }),
  };
}
