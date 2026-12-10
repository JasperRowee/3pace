/**
 * Deterministic, dependency-free auto layout (no LLM, no DOM): a layered layout for architecture diagrams /
 * flowcharts and a left-to-right tree for mind maps. Boxes never overlap: layers / subtrees get disjoint bands.
 */
export interface LayoutBox {
  id: string;
  w: number;
  h: number;
}
export interface LayoutEdge {
  from: string;
  to: string;
}
export type LayoutPos = Map<string, { x: number; y: number }>;

export const LAYOUT_GAP_MAIN = 96;
export const LAYOUT_GAP_CROSS = 40;

/** Longest-path layering (cycles broken by DFS back edges) + one barycenter ordering pass. */
export function layoutLayered(boxes: readonly LayoutBox[], edges: readonly LayoutEdge[], dir: "LR" | "TB"): LayoutPos {
  const ids = boxes.map((b) => b.id);
  const known = new Set(ids);
  const out = new Map<string, string[]>();
  const inc = new Map<string, string[]>();
  for (const id of ids) {
    out.set(id, []);
    inc.set(id, []);
  }
  // drop back edges (DFS in input order) so the layering is a DAG
  const state = new Map<string, 0 | 1 | 2>();
  const forward: LayoutEdge[] = [];
  const adj = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of edges) if (known.has(e.from) && known.has(e.to) && e.from !== e.to) adj.get(e.from)!.push(e.to);
  const visit = (id: string) => {
    state.set(id, 1);
    for (const t of adj.get(id)!) {
      const s = state.get(t) ?? 0;
      if (s === 1) continue; // back edge
      forward.push({ from: id, to: t });
      if (s === 0) visit(t);
    }
    state.set(id, 2);
  };
  for (const id of ids) if (!state.get(id)) visit(id);
  for (const e of forward) {
    out.get(e.from)!.push(e.to);
    inc.get(e.to)!.push(e.from);
  }
  const layer = new Map<string, number>();
  const depth = (id: string, seen = new Set<string>()): number => {
    if (layer.has(id)) return layer.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const preds = inc.get(id)!;
    const d = preds.length ? Math.max(...preds.map((p) => depth(p, seen) + 1)) : 0;
    layer.set(id, d);
    return d;
  };
  for (const id of ids) depth(id);
  const layers: string[][] = [];
  for (const id of ids) (layers[layer.get(id)!] ??= []).push(id);
  const order = new Map<string, number>();
  layers.forEach((l, li) => {
    if (li > 0) {
      const bc = (id: string) => {
        const preds = inc.get(id)!.filter((p) => order.has(p));
        return preds.length ? preds.reduce((s, p) => s + order.get(p)!, 0) / preds.length : Number.POSITIVE_INFINITY;
      };
      const keyed = l.map((id, i) => ({ id, k: bc(id), i }));
      keyed.sort((a, b) => (a.k === b.k ? a.i - b.i : a.k - b.k));
      l.splice(0, l.length, ...keyed.map((x) => x.id));
    }
    l.forEach((id, i) => order.set(id, i));
  });
  const size = new Map(boxes.map((b) => [b.id, b]));
  const pos: LayoutPos = new Map();
  let main = 0;
  for (const l of layers) {
    if (!l) continue;
    let cross = 0;
    let thickness = 0;
    for (const id of l) {
      const b = size.get(id)!;
      const along = dir === "LR" ? b.w : b.h;
      const across = dir === "LR" ? b.h : b.w;
      pos.set(id, dir === "LR" ? { x: main, y: cross } : { x: cross, y: main });
      cross += across + LAYOUT_GAP_CROSS;
      thickness = Math.max(thickness, along);
    }
    main += thickness + LAYOUT_GAP_MAIN;
  }
  return pos;
}

/** Left-to-right tree (mind map): each subtree owns a disjoint vertical band, parents centred on their band. */
export function layoutTree(boxes: readonly LayoutBox[], edges: readonly LayoutEdge[]): LayoutPos {
  const size = new Map(boxes.map((b) => [b.id, b]));
  const children = new Map<string, string[]>(boxes.map((b) => [b.id, []]));
  const hasParent = new Set<string>();
  for (const e of edges) {
    if (!size.has(e.from) || !size.has(e.to) || e.from === e.to || hasParent.has(e.to)) continue;
    children.get(e.from)!.push(e.to);
    hasParent.add(e.to);
  }
  const pos: LayoutPos = new Map();
  const placed = new Set<string>();
  const bandOf = new Map<string, number>();
  const band = (id: string, seen: Set<string>): number => {
    if (bandOf.has(id)) return bandOf.get(id)!;
    seen.add(id);
    const kids = children.get(id)!.filter((k) => !seen.has(k));
    const sum = kids.reduce((s, k, i) => s + band(k, seen) + (i ? LAYOUT_GAP_CROSS : 0), 0);
    const v = Math.max(size.get(id)!.h, sum);
    bandOf.set(id, v);
    return v;
  };
  const place = (id: string, x: number, top: number) => {
    if (placed.has(id)) return;
    placed.add(id);
    const b = size.get(id)!;
    const total = bandOf.get(id)!;
    pos.set(id, { x, y: top + (total - b.h) / 2 });
    const kids = children.get(id)!.filter((k) => !placed.has(k));
    const kidsTotal = kids.reduce((s, k, i) => s + bandOf.get(k)! + (i ? LAYOUT_GAP_CROSS : 0), 0);
    let y = top + (total - kidsTotal) / 2;
    for (const k of kids) {
      place(k, x + b.w + LAYOUT_GAP_MAIN, y);
      y += bandOf.get(k)! + LAYOUT_GAP_CROSS;
    }
  };
  let top = 0;
  const roots = boxes.filter((b) => !hasParent.has(b.id)).map((b) => b.id);
  for (const id of [...roots, ...boxes.map((b) => b.id)]) {
    if (placed.has(id)) continue;
    band(id, new Set());
    place(id, 0, top);
    top += bandOf.get(id)! + LAYOUT_GAP_CROSS * 2;
  }
  return pos;
}
