/**
 * Smart guides (pure): snaps a moving box onto other boxes' edges / centres and onto equal gaps between two
 * neighbours on the same row / column. Returns the smallest correction per axis within `threshold` and the guides
 * that explain it; nothing at all when no candidate is close enough.
 */
import type { AABB } from "./bounds.ts";

export type GuideKind = "edge" | "center" | "gap";

export interface SnapGuide {
  /** "x" = a vertical line at x = pos; "y" = a horizontal line at y = pos */
  axis: "x" | "y";
  pos: number;
  kind: GuideKind;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
}

interface Candidate {
  delta: number;
  guide: SnapGuide;
}

const EPS = 1e-6;

function axisCandidates(moving: AABB, others: AABB[], axis: "x" | "y", threshold: number): Candidate[] {
  const p = axis === "x" ? "x" : "y";
  const s = axis === "x" ? "w" : "h";
  const q = axis === "x" ? "y" : "x";
  const t = axis === "x" ? "h" : "w";
  const lines = (b: AABB) => [
    { pos: b[p], kind: "edge" as const },
    { pos: b[p] + b[s] / 2, kind: "center" as const },
    { pos: b[p] + b[s], kind: "edge" as const },
  ];
  const out: Candidate[] = [];
  const mine = lines(moving);
  for (const o of others) {
    for (const target of lines(o)) {
      for (const m of mine) {
        if (m.kind !== target.kind) continue;
        const delta = target.pos - m.pos;
        if (Math.abs(delta) <= threshold) out.push({ delta, guide: { axis, pos: target.pos, kind: target.kind } });
      }
    }
  }
  // equal gaps between two neighbours that overlap the moving box on the cross axis
  const row = others.filter((o) => o[q] < moving[q] + moving[t] && moving[q] < o[q] + o[t]);
  for (const a of row) {
    for (const b of row) {
      const free = b[p] - (a[p] + a[s]);
      if (a === b || free < moving[s]) continue;
      const pos = a[p] + a[s] + (free - moving[s]) / 2;
      const delta = pos - moving[p];
      if (Math.abs(delta) <= threshold) out.push({ delta, guide: { axis, pos: pos + moving[s] / 2, kind: "gap" } });
    }
  }
  return out;
}

function best(cands: Candidate[]): { delta: number; guides: SnapGuide[] } {
  if (cands.length === 0) return { delta: 0, guides: [] };
  const min = cands.reduce((m, c) => (Math.abs(c.delta) < Math.abs(m.delta) ? c : m)).delta;
  const guides: SnapGuide[] = [];
  for (const c of cands) {
    if (Math.abs(c.delta - min) > EPS) continue;
    if (!guides.some((g) => g.kind === c.guide.kind && Math.abs(g.pos - c.guide.pos) < EPS)) guides.push(c.guide);
  }
  return { delta: min, guides };
}

export function snapMove(moving: AABB, others: AABB[], threshold: number): SnapResult {
  if (!(threshold > 0)) return { dx: 0, dy: 0, guides: [] };
  const x = best(axisCandidates(moving, others, "x", threshold));
  const y = best(axisCandidates(moving, others, "y", threshold));
  return { dx: x.delta + 0, dy: y.delta + 0, guides: [...x.guides, ...y.guides] };
}
