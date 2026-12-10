/**
 * Virtual grid geometry: sparse per-index sizes (custom / hidden) over a uniform default, so offsets, hit tests and
 * the visible window stay O(log n) for 100k+ rows without materialising per-row arrays.
 */
import { parseA1Range, type SheetMerge } from "@3pace/shared";

export interface AxisSpec {
  count: number;
  defaultSize: number;
  sizes?: Record<number, number>;
  hidden?: Iterable<number>;
}

export class Axis {
  readonly count: number;
  readonly defaultSize: number;
  /** sorted indices whose size differs from the default */
  private readonly keys: number[];
  private readonly sizeOf: Map<number, number>;
  /** prefix[k] = sum of (size - default) over keys[0..k) */
  private readonly prefix: number[];

  constructor(spec: AxisSpec) {
    this.count = Math.max(0, Math.floor(spec.count));
    this.defaultSize = spec.defaultSize;
    this.sizeOf = new Map();
    for (const [k, v] of Object.entries(spec.sizes ?? {})) {
      const i = Number(k);
      if (Number.isInteger(i) && i >= 0 && i < this.count && Number.isFinite(v) && v >= 0) this.sizeOf.set(i, v);
    }
    for (const i of spec.hidden ?? []) if (Number.isInteger(i) && i >= 0 && i < this.count) this.sizeOf.set(i, 0);
    for (const [i, v] of [...this.sizeOf]) if (v === this.defaultSize) this.sizeOf.delete(i);
    this.keys = [...this.sizeOf.keys()].sort((a, b) => a - b);
    this.prefix = [0];
    for (const k of this.keys) this.prefix.push(this.prefix[this.prefix.length - 1]! + (this.sizeOf.get(k)! - this.defaultSize));
  }

  size(i: number): number {
    return this.sizeOf.get(i) ?? this.defaultSize;
  }

  /** number of keys strictly below i */
  private rank(i: number): number {
    let lo = 0;
    let hi = this.keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.keys[mid]! < i) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  offset(i: number): number {
    const j = Math.max(0, Math.min(this.count, i));
    return j * this.defaultSize + this.prefix[this.rank(j)]!;
  }

  total(): number {
    return this.offset(this.count);
  }

  /** index whose span contains px (clamped); zero-size (hidden) indices are skipped */
  indexAt(px: number): number {
    if (this.count === 0) return 0;
    if (px <= 0) return this.firstVisibleFrom(0);
    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.offset(mid) <= px) lo = mid;
      else hi = mid - 1;
    }
    // several hidden indices share an offset: step to the visible one at that offset
    while (lo < this.count - 1 && this.size(lo) === 0) lo++;
    return lo;
  }

  private firstVisibleFrom(i: number): number {
    let j = i;
    while (j < this.count - 1 && this.size(j) === 0) j++;
    return j;
  }

  /** inclusive index window covering [start, start + extent) */
  visibleRange(start: number, extent: number): { from: number; to: number } {
    if (this.count === 0) return { from: 0, to: -1 };
    const from = this.indexAt(start);
    const to = this.indexAt(start + Math.max(0, extent) - 1);
    return { from, to: Math.min(this.count - 1, Math.max(from, to)) };
  }
}

export interface CellRect {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

/** cell → merged block containing it (top-left anchor holds the value) */
export function mergeIndex(merges: readonly SheetMerge[] | undefined): { at(r: number, c: number): CellRect | null; all: CellRect[] } {
  const all: CellRect[] = [];
  for (const m of merges ?? []) {
    const p = parseA1Range(m.range);
    if (p && (p.r1 !== p.r2 || p.c1 !== p.c2)) all.push({ r1: p.r1, c1: p.c1, r2: p.r2, c2: p.c2 });
  }
  return {
    all,
    at(r, c) {
      for (const m of all) if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) return m;
      return null;
    },
  };
}
