import { flattenPath } from "./path-ops.ts";
import {
  createVectorId,
  type VectorAnchor,
  type VectorPathShape,
  type VectorPoint,
} from "./types.ts";

export type BooleanOp = "union" | "subtract" | "intersect" | "exclude";

const EPS = 1e-7;
const SNAP_EPS = 1e-4;

function signedPolygonArea(poly: VectorPoint[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

function pointInPolygon(pt: VectorPoint, poly: VectorPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i]!.x;
    const yi = poly[i]!.y;
    const xj = poly[j]!.x;
    const yj = poly[j]!.y;
    const intersects =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function simplifyPolygon(poly: VectorPoint[]): VectorPoint[] {
  // 1. Remove consecutive coincident vertices
  const dedup: VectorPoint[] = [];
  for (const pt of poly) {
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > SNAP_EPS) {
      dedup.push(pt);
    }
  }
  while (
    dedup.length > 1 &&
    Math.hypot(
      dedup[0]!.x - dedup[dedup.length - 1]!.x,
      dedup[0]!.y - dedup[dedup.length - 1]!.y,
    ) <= SNAP_EPS
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) return [];

  // 2. Remove collinear intermediate vertices
  let pts = dedup;
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    const next: VectorPoint[] = [];
    for (let i = 0; i < pts.length; i += 1) {
      const prev = pts[(i - 1 + pts.length) % pts.length]!;
      const curr = pts[i]!;
      const nxt = pts[(i + 1) % pts.length]!;
      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const v2x = nxt.x - curr.x;
      const v2y = nxt.y - curr.y;
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);
      if (len1 <= SNAP_EPS || len2 <= SNAP_EPS) {
        changed = true;
        continue;
      }
      const cross = Math.abs(v1x * v2y - v1y * v2x) / (len1 * len2);
      const dot = (v1x * v2x + v1y * v2y) / (len1 * len2);
      if (cross < 1e-5 && dot > 0) {
        changed = true;
        continue;
      }
      next.push(curr);
    }
    pts = next;
  }

  return pts.length >= 3 ? pts : [];
}

function normalizeCCW(poly: VectorPoint[]): VectorPoint[] {
  const clean = simplifyPolygon(poly);
  if (clean.length < 3) return [];
  return signedPolygonArea(clean) < 0 ? clean.slice().reverse() : clean;
}

interface Segment2D {
  a: VectorPoint;
  b: VectorPoint;
}

function polygonToSegments(poly: VectorPoint[]): Segment2D[] {
  const segs: Segment2D[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    segs.push({
      a: poly[i]!,
      b: poly[(i + 1) % poly.length]!,
    });
  }
  return segs;
}

/**
 * Find intersection parameter(s) `t` along segment `s1` where `s2` intersects or touches `s1`.
 */
function segmentIntersectionParams(s1: Segment2D, s2: Segment2D): number[] {
  const dx1 = s1.b.x - s1.a.x;
  const dy1 = s1.b.y - s1.a.y;
  const dx2 = s2.b.x - s2.a.x;
  const dy2 = s2.b.y - s2.a.y;
  const denom = dx1 * dy2 - dy1 * dx2;
  const len1Sq = dx1 * dx1 + dy1 * dy1;
  if (len1Sq <= EPS * EPS) return [];

  if (Math.abs(denom) > 1e-9) {
    const rx = s2.a.x - s1.a.x;
    const ry = s2.a.y - s1.a.y;
    const t = (rx * dy2 - ry * dx2) / denom;
    const u = (rx * dy1 - ry * dx1) / denom;
    if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      return [Math.max(0, Math.min(1, t))];
    }
    return [];
  }

  // Parallel / collinear check: distance from s2.a to line of s1
  const cross = (s2.a.x - s1.a.x) * dy1 - (s2.a.y - s1.a.y) * dx1;
  if (Math.abs(cross) / Math.sqrt(len1Sq) > SNAP_EPS) {
    return [];
  }

  // Collinear: project s2 endpoints onto s1
  const params: number[] = [];
  for (const pt of [s2.a, s2.b]) {
    const t = ((pt.x - s1.a.x) * dx1 + (pt.y - s1.a.y) * dy1) / len1Sq;
    if (t >= -1e-6 && t <= 1 + 1e-6) {
      params.push(Math.max(0, Math.min(1, t)));
    }
  }
  return params;
}

/**
 * Find a point guaranteed to lie strictly inside a simple closed polygon
 * using the largest horizontal scanline gap between vertex Y-coordinates.
 */
function findInteriorPoint(poly: VectorPoint[]): VectorPoint | null {
  if (poly.length < 3) return null;
  const ys = Array.from(new Set(poly.map((p) => p.y))).sort((a, b) => a - b);
  if (ys.length < 2) return null;

  // Pick the largest vertical interval between consecutive distinct vertex Ys
  let bestY = (ys[0]! + ys[1]!) / 2;
  let bestGap = ys[1]! - ys[0]!;
  for (let i = 1; i < ys.length - 1; i += 1) {
    const gap = ys[i + 1]! - ys[i]!;
    if (gap > bestGap) {
      bestGap = gap;
      bestY = (ys[i]! + ys[i + 1]!) / 2;
    }
  }

  const xs: number[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    if ((a.y <= bestY && b.y > bestY) || (b.y <= bestY && a.y > bestY)) {
      const x = a.x + ((bestY - a.y) * (b.x - a.x)) / (b.y - a.y);
      xs.push(x);
    }
  }

  xs.sort((a, b) => a - b);
  if (xs.length < 2) return null;

  // Pick the widest interior span [xs[2k], xs[2k+1]]
  let bestSpan = -1;
  let bestX = (xs[0]! + xs[1]!) / 2;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const span = xs[i + 1]! - xs[i]!;
    if (span > bestSpan) {
      bestSpan = span;
      bestX = (xs[i]! + xs[i + 1]!) / 2;
    }
  }

  return { x: bestX, y: bestY };
}

interface HalfEdge {
  id: number;
  from: number;
  to: number;
  twin: number;
  angle: number;
  face: number;
}

function booleanPolygons(
  polyA: VectorPoint[],
  polyB: VectorPoint[],
  op: BooleanOp,
): VectorPoint[] | null {
  const segsA = polygonToSegments(polyA);
  const segsB = polygonToSegments(polyB);

  // Check if any edges of A and B intersect or touch
  let hasInteraction = false;
  for (const sa of segsA) {
    for (const sb of segsB) {
      if (segmentIntersectionParams(sa, sb).length > 0) {
        hasInteraction = true;
        break;
      }
    }
    if (hasInteraction) break;
  }

  if (!hasInteraction) {
    const aInB = pointInPolygon(polyA[0]!, polyB);
    const bInA = pointInPolygon(polyB[0]!, polyA);

    if (aInB) {
      if (op === "union" || op === "exclude") return polyB;
      if (op === "intersect") return polyA;
      return null; // subtract: A completely inside B
    }
    if (bInA) {
      if (op === "union" || op === "subtract" || op === "exclude") return polyA;
      return polyB; // intersect
    }
    // Completely disjoint
    if (op === "intersect") return null;
    if (op === "subtract") return polyA;
    return Math.abs(signedPolygonArea(polyA)) >=
      Math.abs(signedPolygonArea(polyB))
      ? polyA
      : polyB;
  }

  const allSegs = [...segsA, ...segsB];

  // Vertex registry with tolerance snapping
  const vertices: VectorPoint[] = [];
  const getOrAddVertex = (x: number, y: number): number => {
    for (let i = 0; i < vertices.length; i += 1) {
      const v = vertices[i]!;
      if (Math.hypot(v.x - x, v.y - y) <= SNAP_EPS) {
        return i;
      }
    }
    vertices.push({ x, y });
    return vertices.length - 1;
  };

  // Split every segment at all intersections with every other segment
  const undirectedEdges = new Set<string>();
  const edgePairs: Array<[number, number]> = [];

  for (let i = 0; i < allSegs.length; i += 1) {
    const s1 = allSegs[i]!;
    const ts: number[] = [0, 1];
    for (let j = 0; j < allSegs.length; j += 1) {
      if (i === j) continue;
      const hits = segmentIntersectionParams(s1, allSegs[j]!);
      for (const t of hits) {
        ts.push(t);
      }
    }
    ts.sort((a, b) => a - b);

    // Deduplicate sorted t values
    const uniqT: number[] = [ts[0]!];
    for (let k = 1; k < ts.length; k += 1) {
      if (ts[k]! - uniqT[uniqT.length - 1]! > 1e-6) {
        uniqT.push(ts[k]!);
      }
    }

    for (let k = 0; k < uniqT.length - 1; k += 1) {
      const t0 = uniqT[k]!;
      const t1 = uniqT[k + 1]!;
      const x0 = s1.a.x + (s1.b.x - s1.a.x) * t0;
      const y0 = s1.a.y + (s1.b.y - s1.a.y) * t0;
      const x1 = s1.a.x + (s1.b.x - s1.a.x) * t1;
      const y1 = s1.a.y + (s1.b.y - s1.a.y) * t1;

      const u = getOrAddVertex(x0, y0);
      const v = getOrAddVertex(x1, y1);
      if (u === v) continue;

      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (!undirectedEdges.has(key)) {
        undirectedEdges.add(key);
        edgePairs.push([u, v]);
      }
    }
  }

  // Build half-edges
  const halfEdges: HalfEdge[] = [];
  const outgoing: number[][] = vertices.map(() => []);

  for (const [u, v] of edgePairs) {
    const vu = vertices[u]!;
    const vv = vertices[v]!;
    const id1 = halfEdges.length;
    const id2 = id1 + 1;

    halfEdges.push({
      id: id1,
      from: u,
      to: v,
      twin: id2,
      angle: Math.atan2(vv.y - vu.y, vv.x - vu.x),
      face: -1,
    });
    halfEdges.push({
      id: id2,
      from: v,
      to: u,
      twin: id1,
      angle: Math.atan2(vu.y - vv.y, vu.x - vv.x),
      face: -1,
    });

    outgoing[u]!.push(id1);
    outgoing[v]!.push(id2);
  }

  // Sort outgoing half-edges CCW by angle at each vertex
  for (const list of outgoing) {
    list.sort((a, b) => halfEdges[a]!.angle - halfEdges[b]!.angle);
  }

  const nextHalfEdge = (heId: number): number => {
    const he = halfEdges[heId]!;
    const list = outgoing[he.to]!;
    const twinIdx = list.indexOf(he.twin);
    const nextIdx = (twinIdx - 1 + list.length) % list.length;
    return list[nextIdx]!;
  };

  // Trace all minimal faces
  const faceKept: boolean[] = [];

  for (let i = 0; i < halfEdges.length; i += 1) {
    if (halfEdges[i]!.face !== -1) continue;

    const faceId = faceKept.length;
    const cycle: number[] = [];
    let curr = i;
    let guard = 0;
    const maxSteps = halfEdges.length + 2;

    while (halfEdges[curr]!.face === -1 && guard < maxSteps) {
      halfEdges[curr]!.face = faceId;
      cycle.push(curr);
      curr = nextHalfEdge(curr);
      guard += 1;
    }

    const facePoly = cycle.map((heId) => vertices[halfEdges[heId]!.from]!);
    const area = signedPolygonArea(facePoly);

    let keep = false;
    if (area > 1e-5 && facePoly.length >= 3) {
      const interior = findInteriorPoint(facePoly);
      if (interior) {
        const inA = pointInPolygon(interior, polyA);
        const inB = pointInPolygon(interior, polyB);
        if (op === "union") keep = inA || inB;
        else if (op === "intersect") keep = inA && inB;
        else if (op === "subtract") keep = inA && !inB;
        else keep = inA !== inB;
      }
    }
    faceKept.push(keep);
  }

  // Collect boundary half-edges where left face is kept and right face is not kept
  const isBoundary = new Set<number>();
  for (const he of halfEdges) {
    const leftKept = he.face >= 0 ? faceKept[he.face]! : false;
    const rightFace = halfEdges[he.twin]!.face;
    const rightKept = rightFace >= 0 ? faceKept[rightFace]! : false;
    if (leftKept && !rightKept) {
      isBoundary.add(he.id);
    }
  }

  if (isBoundary.size === 0) return null;

  // Chain boundary half-edges into closed loops
  const used = new Set<number>();
  const loops: VectorPoint[][] = [];

  for (const startId of isBoundary) {
    if (used.has(startId)) continue;

    const loopPts: VectorPoint[] = [];
    let curr = startId;
    let guard = 0;

    while (!used.has(curr) && guard <= isBoundary.size + 1) {
      used.add(curr);
      const he = halfEdges[curr]!;
      loopPts.push(vertices[he.from]!);
      guard += 1;

      // Pick the next boundary half-edge leaving he.to in CCW-left turn order
      const list = outgoing[he.to]!;
      const twinIdx = list.indexOf(he.twin);
      let nextHe = -1;
      for (let step = 1; step <= list.length; step += 1) {
        const candidate = list[(twinIdx - step + list.length) % list.length]!;
        if (isBoundary.has(candidate) && (!used.has(candidate) || candidate === startId)) {
          nextHe = candidate;
          break;
        }
      }
      if (nextHe === -1 || nextHe === startId) break;
      curr = nextHe;
    }

    const cleaned = simplifyPolygon(loopPts);
    if (cleaned.length >= 3) {
      loops.push(cleaned);
    }
  }

  // Pick the largest positive-area outer contour
  let bestLoop: VectorPoint[] | null = null;
  let bestArea = 0;
  for (const loop of loops) {
    const area = signedPolygonArea(loop);
    if (area > bestArea) {
      bestArea = area;
      bestLoop = loop;
    }
  }

  return bestLoop;
}

function polygonToAnchors(poly: VectorPoint[]): VectorAnchor[] {
  return poly.map((pt) => ({
    id: createVectorId("anc"),
    x: pt.x,
    y: pt.y,
    mode: "corner",
  }));
}

/**
 * Apply a 2D boolean operation (`union`, `subtract`, `intersect`, `exclude`)
 * to two closed `VectorPathShape`s, returning a new editable `VectorPathShape` or `null` if empty.
 */
export function applyBooleanOp(
  a: VectorPathShape,
  b: VectorPathShape,
  op: BooleanOp,
): VectorPathShape | null {
  if (a.anchors.length < 3 || b.anchors.length < 3) {
    return null;
  }

  const polyA = normalizeCCW(flattenPath(a.anchors, true, 24));
  const polyB = normalizeCCW(flattenPath(b.anchors, true, 24));
  if (polyA.length < 3 || polyB.length < 3) {
    return null;
  }

  const resultPoly = booleanPolygons(polyA, polyB, op);
  if (!resultPoly || resultPoly.length < 3) {
    return null;
  }

  return {
    ...a,
    id: createVectorId("shape"),
    name: `${a.name} (${op})`,
    anchors: polygonToAnchors(resultPoly),
    closed: true,
    groupId: undefined,
  };
}
