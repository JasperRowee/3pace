import {
  createVectorId,
  type VectorAnchor,
  type VectorBounds,
  type VectorPoint,
} from "./types.ts";

export interface NearestPathPoint {
  segmentIndex: number;
  t: number;
  x: number;
  y: number;
  distance: number;
}

interface CubicSegment {
  p0: VectorPoint;
  p1: VectorPoint;
  p2: VectorPoint;
  p3: VectorPoint;
  isCubic: boolean;
}

const EPS = 1e-9;

function formatNum(n: number): string {
  const rounded = Math.round(n * 10000) / 10000;
  if (Object.is(rounded, -0) || Math.abs(rounded) < 1e-9) return "0";
  return String(rounded);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpPoint(a: VectorPoint, b: VectorPoint, t: number): VectorPoint {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}

function getSegmentCount(anchorCount: number, closed: boolean): number {
  if (anchorCount < 2) return 0;
  return closed ? anchorCount : anchorCount - 1;
}

function hasOutHandle(a: VectorAnchor): boolean {
  return (
    a.outX !== undefined &&
    a.outY !== undefined &&
    (Math.abs(a.outX - a.x) > EPS || Math.abs(a.outY - a.y) > EPS)
  );
}

function hasInHandle(b: VectorAnchor): boolean {
  return (
    b.inX !== undefined &&
    b.inY !== undefined &&
    (Math.abs(b.inX - b.x) > EPS || Math.abs(b.inY - b.y) > EPS)
  );
}

function getCubicSegment(a: VectorAnchor, b: VectorAnchor): CubicSegment {
  const outActive = hasOutHandle(a);
  const inActive = hasInHandle(b);
  return {
    p0: { x: a.x, y: a.y },
    p1: outActive ? { x: a.outX!, y: a.outY! } : { x: a.x, y: a.y },
    p2: inActive ? { x: b.inX!, y: b.inY! } : { x: b.x, y: b.y },
    p3: { x: b.x, y: b.y },
    isCubic: outActive || inActive,
  };
}

/**
 * Evaluate a segment between anchor `a` and anchor `b` at parameter `t` in [0, 1].
 */
export function evaluateSegment(
  a: VectorAnchor,
  b: VectorAnchor,
  t: number,
): VectorPoint {
  const seg = getCubicSegment(a, b);
  return evaluateCubic(seg, t);
}

function evaluateCubic(seg: CubicSegment, t: number): VectorPoint {
  if (!seg.isCubic) {
    return lerpPoint(seg.p0, seg.p3, t);
  }
  const u = 1 - t;
  const uu = u * u;
  const uuu = uu * u;
  const tt = t * t;
  const ttt = tt * t;
  return {
    x:
      uuu * seg.p0.x +
      3 * uu * t * seg.p1.x +
      3 * u * tt * seg.p2.x +
      ttt * seg.p3.x,
    y:
      uuu * seg.p0.y +
      3 * uu * t * seg.p1.y +
      3 * u * tt * seg.p2.y +
      ttt * seg.p3.y,
  };
}

/**
 * Convert an anchor array into an SVG path `d` attribute string (M / L / C / Z).
 */
export function anchorsToSvgD(
  anchors: VectorAnchor[],
  closed: boolean,
): string {
  if (anchors.length === 0) return "";
  const first = anchors[0]!;
  const parts: string[] = [`M ${formatNum(first.x)} ${formatNum(first.y)}`];

  const segCount = getSegmentCount(anchors.length, closed);
  for (let i = 0; i < segCount; i += 1) {
    const a = anchors[i]!;
    const b = anchors[(i + 1) % anchors.length]!;
    const seg = getCubicSegment(a, b);
    if (seg.isCubic) {
      parts.push(
        `C ${formatNum(seg.p1.x)} ${formatNum(seg.p1.y)} ${formatNum(seg.p2.x)} ${formatNum(seg.p2.y)} ${formatNum(seg.p3.x)} ${formatNum(seg.p3.y)}`,
      );
    } else if (!(closed && i === segCount - 1)) {
      parts.push(`L ${formatNum(seg.p3.x)} ${formatNum(seg.p3.y)}`);
    }
  }

  if (closed && anchors.length > 1) {
    parts.push("Z");
  }

  return parts.join(" ");
}

function cubicExtrema1D(p0: number, p1: number, p2: number, p3: number): number[] {
  // Derivative of cubic Bezier: 3 * (a*t^2 + 2*b*t + c) = 0
  // where a = -p0 + 3p1 - 3p2 + p3, b = 2(p0 - 2p1 + p2), c = p1 - p0
  // Actually B'(t) = 3 * [(-p0 + 3p1 - 3p2 + p3) t^2 + 2(p0 - 2p1 + p2) t + (p1 - p0)]
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const roots: number[] = [];

  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) {
      const t = -c / b;
      if (t > 0 && t < 1) roots.push(t);
    }
    return roots;
  }

  const disc = b * b - 4 * a * c;
  if (disc < 0) return roots;
  const sqrtDisc = Math.sqrt(disc);
  const t1 = (-b - sqrtDisc) / (2 * a);
  const t2 = (-b + sqrtDisc) / (2 * a);
  if (t1 > 0 && t1 < 1) roots.push(t1);
  if (t2 > 0 && t2 < 1 && Math.abs(t2 - t1) > 1e-12) roots.push(t2);
  return roots;
}

/**
 * Compute exact tight bounding box of a path (including cubic Bézier extrema).
 */
export function getPathBounds(
  anchors: VectorAnchor[],
  closed: boolean,
): VectorBounds {
  if (anchors.length === 0) {
    return { x: 0, y: 0, w: 0, h: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const include = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const a of anchors) {
    include(a.x, a.y);
  }

  const segCount = getSegmentCount(anchors.length, closed);
  for (let i = 0; i < segCount; i += 1) {
    const a = anchors[i]!;
    const b = anchors[(i + 1) % anchors.length]!;
    const seg = getCubicSegment(a, b);
    if (!seg.isCubic) continue;

    const tx = cubicExtrema1D(seg.p0.x, seg.p1.x, seg.p2.x, seg.p3.x);
    const ty = cubicExtrema1D(seg.p0.y, seg.p1.y, seg.p2.y, seg.p3.y);
    for (const t of tx) {
      const pt = evaluateCubic(seg, t);
      include(pt.x, pt.y);
    }
    for (const t of ty) {
      const pt = evaluateCubic(seg, t);
      include(pt.x, pt.y);
    }
  }

  return {
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
  };
}

/**
 * Translate all anchors and their handles by `(dx, dy)`.
 */
export function translateAnchors(
  anchors: VectorAnchor[],
  dx: number,
  dy: number,
): VectorAnchor[] {
  return anchors.map((a) => ({
    ...a,
    x: a.x + dx,
    y: a.y + dy,
    ...(a.inX !== undefined ? { inX: a.inX + dx } : {}),
    ...(a.inY !== undefined ? { inY: a.inY + dy } : {}),
    ...(a.outX !== undefined ? { outX: a.outX + dx } : {}),
    ...(a.outY !== undefined ? { outY: a.outY + dy } : {}),
  }));
}

/**
 * Scale all anchors and handles around `(originX, originY)` by `(sx, sy)`.
 */
export function scaleAnchors(
  anchors: VectorAnchor[],
  originX: number,
  originY: number,
  sx: number,
  sy: number,
): VectorAnchor[] {
  const scaleX = (v: number) => originX + (v - originX) * sx;
  const scaleY = (v: number) => originY + (v - originY) * sy;

  return anchors.map((a) => ({
    ...a,
    x: scaleX(a.x),
    y: scaleY(a.y),
    ...(a.inX !== undefined ? { inX: scaleX(a.inX) } : {}),
    ...(a.inY !== undefined ? { inY: scaleY(a.inY) } : {}),
    ...(a.outX !== undefined ? { outX: scaleX(a.outX) } : {}),
    ...(a.outY !== undefined ? { outY: scaleY(a.outY) } : {}),
  }));
}

/**
 * Flip all anchors and handles across the path's bounding-box center on the given axis.
 */
export function flipAnchors(
  anchors: VectorAnchor[],
  axis: "x" | "y",
): VectorAnchor[] {
  if (anchors.length === 0) return [];
  const bounds = getPathBounds(anchors, true);
  const cx = bounds.x + bounds.w / 2;
  const cy = bounds.y + bounds.h / 2;
  return axis === "x"
    ? scaleAnchors(anchors, cx, cy, -1, 1)
    : scaleAnchors(anchors, cx, cy, 1, -1);
}

function findNearestOnSegment(
  seg: CubicSegment,
  px: number,
  py: number,
): { t: number; x: number; y: number; distSq: number } {
  if (!seg.isCubic) {
    const dx = seg.p3.x - seg.p0.x;
    const dy = seg.p3.y - seg.p0.y;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq <= 1e-12
        ? 0
        : Math.max(
            0,
            Math.min(1, ((px - seg.p0.x) * dx + (py - seg.p0.y) * dy) / lenSq),
          );
    const x = seg.p0.x + t * dx;
    const y = seg.p0.y + t * dy;
    const distSq = (px - x) * (px - x) + (py - y) * (py - y);
    return { t, x, y, distSq };
  }

  const samples = 32;
  let bestT = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const pt = evaluateCubic(seg, t);
    const dSq = (px - pt.x) * (px - pt.x) + (py - pt.y) * (py - pt.y);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestT = t;
    }
  }

  // Golden-section local refinement around bestT
  let lo = Math.max(0, bestT - 1 / samples);
  let hi = Math.min(1, bestT + 1 / samples);
  const phi = (Math.sqrt(5) - 1) / 2;

  for (let iter = 0; iter < 24; iter += 1) {
    const t1 = hi - phi * (hi - lo);
    const t2 = lo + phi * (hi - lo);
    const p1 = evaluateCubic(seg, t1);
    const p2 = evaluateCubic(seg, t2);
    const d1 = (px - p1.x) * (px - p1.x) + (py - p1.y) * (py - p1.y);
    const d2 = (px - p2.x) * (px - p2.x) + (py - p2.y) * (py - p2.y);
    if (d1 < d2) {
      hi = t2;
    } else {
      lo = t1;
    }
  }

  const finalT = (lo + hi) / 2;
  const finalPt = evaluateCubic(seg, finalT);
  const finalDistSq =
    (px - finalPt.x) * (px - finalPt.x) + (py - finalPt.y) * (py - finalPt.y);

  // Also compare endpoints strictly
  const startDistSq =
    (px - seg.p0.x) * (px - seg.p0.x) + (py - seg.p0.y) * (py - seg.p0.y);
  const endDistSq =
    (px - seg.p3.x) * (px - seg.p3.x) + (py - seg.p3.y) * (py - seg.p3.y);

  if (startDistSq <= finalDistSq && startDistSq <= endDistSq) {
    return { t: 0, x: seg.p0.x, y: seg.p0.y, distSq: startDistSq };
  }
  if (endDistSq <= finalDistSq && endDistSq < startDistSq) {
    return { t: 1, x: seg.p3.x, y: seg.p3.y, distSq: endDistSq };
  }
  return { t: finalT, x: finalPt.x, y: finalPt.y, distSq: finalDistSq };
}

/**
 * Find the closest point on a path to `(px, py)`.
 */
export function findNearestPointOnPath(
  anchors: VectorAnchor[],
  closed: boolean,
  px: number,
  py: number,
): NearestPathPoint | null {
  const segCount = getSegmentCount(anchors.length, closed);
  if (segCount === 0) {
    if (anchors.length === 1) {
      const a = anchors[0]!;
      return {
        segmentIndex: 0,
        t: 0,
        x: a.x,
        y: a.y,
        distance: Math.hypot(px - a.x, py - a.y),
      };
    }
    return null;
  }

  let best: NearestPathPoint | null = null;
  let bestDistSq = Infinity;

  for (let i = 0; i < segCount; i += 1) {
    const a = anchors[i]!;
    const b = anchors[(i + 1) % anchors.length]!;
    const seg = getCubicSegment(a, b);
    const res = findNearestOnSegment(seg, px, py);
    if (res.distSq < bestDistSq) {
      bestDistSq = res.distSq;
      best = {
        segmentIndex: i,
        t: res.t,
        x: res.x,
        y: res.y,
        distance: Math.sqrt(res.distSq),
      };
    }
  }

  return best;
}

function splitCubicDeCasteljau(
  seg: CubicSegment,
  t: number,
): [CubicSegment, CubicSegment] {
  if (!seg.isCubic) {
    const mid = lerpPoint(seg.p0, seg.p3, t);
    return [
      { p0: seg.p0, p1: seg.p0, p2: mid, p3: mid, isCubic: false },
      { p0: mid, p1: mid, p2: seg.p3, p3: seg.p3, isCubic: false },
    ];
  }

  const q0 = lerpPoint(seg.p0, seg.p1, t);
  const q1 = lerpPoint(seg.p1, seg.p2, t);
  const q2 = lerpPoint(seg.p2, seg.p3, t);
  const r0 = lerpPoint(q0, q1, t);
  const r1 = lerpPoint(q1, q2, t);
  const s = lerpPoint(r0, r1, t);

  return [
    { p0: seg.p0, p1: q0, p2: r0, p3: s, isCubic: true },
    { p0: s, p1: r1, p2: q2, p3: seg.p3, isCubic: true },
  ];
}

/**
 * Insert a new anchor on segment `segmentIndex` at parameter `t` in (0, 1)
 * using exact De Casteljau cubic Bézier subdivision, preserving exact curve shape.
 */
export function insertAnchorOnSegment(
  anchors: VectorAnchor[],
  closed: boolean,
  segmentIndex: number,
  t: number,
): VectorAnchor[] {
  const segCount = getSegmentCount(anchors.length, closed);
  if (segmentIndex < 0 || segmentIndex >= segCount) {
    return anchors.slice();
  }

  const clampedT = Math.max(1e-6, Math.min(1 - 1e-6, t));
  const nextIndex = (segmentIndex + 1) % anchors.length;
  const a = anchors[segmentIndex]!;
  const b = anchors[nextIndex]!;
  const seg = getCubicSegment(a, b);

  const result = anchors.map((anc) => ({ ...anc }));

  if (!seg.isCubic) {
    const pt = lerpPoint(seg.p0, seg.p3, clampedT);
    const inserted: VectorAnchor = {
      id: createVectorId("anc"),
      x: pt.x,
      y: pt.y,
      mode: "corner",
    };
    result.splice(segmentIndex + 1, 0, inserted);
    return result;
  }

  const [left, right] = splitCubicDeCasteljau(seg, clampedT);

  const updatedA: VectorAnchor = {
    ...a,
    outX: left.p1.x,
    outY: left.p1.y,
    mode:
      a.mode === "mirrored" && a.inX !== undefined && a.inY !== undefined
        ? "asymmetric"
        : a.mode,
  };

  const updatedB: VectorAnchor = {
    ...b,
    inX: right.p2.x,
    inY: right.p2.y,
    mode:
      b.mode === "mirrored" && b.outX !== undefined && b.outY !== undefined
        ? "asymmetric"
        : b.mode,
  };

  const inserted: VectorAnchor = {
    id: createVectorId("anc"),
    x: left.p3.x,
    y: left.p3.y,
    inX: left.p2.x,
    inY: left.p2.y,
    outX: right.p1.x,
    outY: right.p1.y,
    mode: Math.abs(clampedT - 0.5) < 1e-6 ? "mirrored" : "asymmetric",
  };

  result[segmentIndex] = updatedA;
  result[nextIndex] = updatedB;
  result.splice(segmentIndex + 1, 0, inserted);
  return result;
}

/**
 * Move an anchor and its in/out handles together by `(dx, dy)`.
 */
export function moveAnchor(
  anchors: VectorAnchor[],
  index: number,
  dx: number,
  dy: number,
): VectorAnchor[] {
  if (index < 0 || index >= anchors.length) return anchors.slice();
  return anchors.map((a, i) => {
    if (i !== index) return a;
    return {
      ...a,
      x: a.x + dx,
      y: a.y + dy,
      ...(a.inX !== undefined ? { inX: a.inX + dx } : {}),
      ...(a.inY !== undefined ? { inY: a.inY + dy } : {}),
      ...(a.outX !== undefined ? { outX: a.outX + dx } : {}),
      ...(a.outY !== undefined ? { outY: a.outY + dy } : {}),
    };
  });
}

/**
 * Move an anchor's `"in"` or `"out"` handle to `(x, y)`, respecting its `AnchorMode`:
 * - `"mirrored"`: reflects the opposite handle with equal length and opposite direction.
 * - `"asymmetric"`: rotates the opposite handle to the opposite direction while preserving its length.
 * - `"disconnected"` / `"corner"`: updates only the specified handle.
 */
export function moveHandle(
  anchors: VectorAnchor[],
  index: number,
  which: "in" | "out",
  x: number,
  y: number,
): VectorAnchor[] {
  if (index < 0 || index >= anchors.length) return anchors.slice();

  return anchors.map((a, i) => {
    if (i !== index) return a;

    const updated: VectorAnchor = { ...a };
    if (which === "in") {
      updated.inX = x;
      updated.inY = y;
    } else {
      updated.outX = x;
      updated.outY = y;
    }

    const dx = x - a.x;
    const dy = y - a.y;

    if (a.mode === "mirrored") {
      if (which === "in") {
        updated.outX = a.x - dx;
        updated.outY = a.y - dy;
      } else {
        updated.inX = a.x - dx;
        updated.inY = a.y - dy;
      }
    } else if (a.mode === "asymmetric") {
      const len = Math.hypot(dx, dy);
      if (len > EPS) {
        const ux = -dx / len;
        const uy = -dy / len;
        if (which === "in" && a.outX !== undefined && a.outY !== undefined) {
          const oppLen = Math.hypot(a.outX - a.x, a.outY - a.y);
          updated.outX = a.x + ux * oppLen;
          updated.outY = a.y + uy * oppLen;
        } else if (
          which === "out" &&
          a.inX !== undefined &&
          a.inY !== undefined
        ) {
          const oppLen = Math.hypot(a.inX - a.x, a.inY - a.y);
          updated.inX = a.x + ux * oppLen;
          updated.inY = a.y + uy * oppLen;
        }
      }
    }

    return updated;
  });
}

/**
 * Toggle an anchor between `"corner"` (sharp, no handles) and `"mirrored"`
 * (smooth symmetric tangent handles derived from neighboring anchors).
 */
export function toggleAnchorMode(
  anchors: VectorAnchor[],
  index: number,
): VectorAnchor[] {
  if (index < 0 || index >= anchors.length) return anchors.slice();
  const a = anchors[index]!;

  return anchors.map((anc, i) => {
    if (i !== index) return anc;

    if (a.mode !== "corner") {
      return {
        id: a.id,
        x: a.x,
        y: a.y,
        mode: "corner",
      };
    }

    const prev =
      anchors.length > 1
        ? anchors[(index - 1 + anchors.length) % anchors.length]!
        : null;
    const next =
      anchors.length > 1 ? anchors[(index + 1) % anchors.length]! : null;

    let tx = 20;
    let ty = 0;

    if (prev && next && prev !== next) {
      const vx = next.x - prev.x;
      const vy = next.y - prev.y;
      const dist = Math.hypot(vx, vy);
      if (dist > EPS) {
        const handleLen = Math.min(dist * 0.25, 60);
        tx = (vx / dist) * handleLen;
        ty = (vy / dist) * handleLen;
      }
    } else if (next) {
      const vx = next.x - a.x;
      const vy = next.y - a.y;
      const dist = Math.hypot(vx, vy);
      if (dist > EPS) {
        const handleLen = Math.min(dist * 0.25, 60);
        tx = (vx / dist) * handleLen;
        ty = (vy / dist) * handleLen;
      }
    } else if (prev) {
      const vx = a.x - prev.x;
      const vy = a.y - prev.y;
      const dist = Math.hypot(vx, vy);
      if (dist > EPS) {
        const handleLen = Math.min(dist * 0.25, 60);
        tx = (vx / dist) * handleLen;
        ty = (vy / dist) * handleLen;
      }
    }

    return {
      ...a,
      inX: a.x - tx,
      inY: a.y - ty,
      outX: a.x + tx,
      outY: a.y + ty,
      mode: "mirrored",
    };
  });
}

/**
 * Remove the anchor at `index`.
 */
export function deleteAnchor(
  anchors: VectorAnchor[],
  index: number,
  _closed: boolean,
): VectorAnchor[] {
  if (index < 0 || index >= anchors.length) return anchors.slice();
  return [...anchors.slice(0, index), ...anchors.slice(index + 1)];
}

/**
 * Flatten a path into a polyline of points (exact vertices for straight segments,
 * sampled points for cubic Bézier segments).
 */
export function flattenPath(
  anchors: VectorAnchor[],
  closed: boolean,
  stepsPerCubic = 24,
): VectorPoint[] {
  if (anchors.length === 0) return [];
  if (anchors.length === 1) return [{ x: anchors[0]!.x, y: anchors[0]!.y }];

  const pts: VectorPoint[] = [{ x: anchors[0]!.x, y: anchors[0]!.y }];
  const segCount = getSegmentCount(anchors.length, closed);

  for (let i = 0; i < segCount; i += 1) {
    const a = anchors[i]!;
    const b = anchors[(i + 1) % anchors.length]!;
    const seg = getCubicSegment(a, b);

    if (!seg.isCubic) {
      if (!(closed && i === segCount - 1)) {
        pts.push({ x: seg.p3.x, y: seg.p3.y });
      }
    } else {
      const steps = Math.max(2, stepsPerCubic);
      for (let s = 1; s <= steps; s += 1) {
        if (closed && i === segCount - 1 && s === steps) continue;
        pts.push(evaluateCubic(seg, s / steps));
      }
    }
  }

  return pts;
}

/**
 * Point-in-polygon hit test using the even-odd ray-casting rule on the flattened path.
 * Returns `false` for open paths or paths with fewer than 3 anchors.
 */
export function hitTestPathFill(
  anchors: VectorAnchor[],
  closed: boolean,
  px: number,
  py: number,
): boolean {
  if (!closed || anchors.length < 3) return false;

  const bounds = getPathBounds(anchors, closed);
  if (
    px < bounds.x - EPS ||
    px > bounds.x + bounds.w + EPS ||
    py < bounds.y - EPS ||
    py > bounds.y + bounds.h + EPS
  ) {
    return false;
  }

  const poly = flattenPath(anchors, true, 24);
  if (poly.length < 3) return false;

  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i]!.x;
    const yi = poly[i]!.y;
    const xj = poly[j]!.x;
    const yj = poly[j]!.y;

    const intersects =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }

  return inside;
}

function extractSubSegment(
  seg: CubicSegment,
  t0: number,
  t1: number,
): CubicSegment {
  if (t0 <= 1e-9 && t1 >= 1 - 1e-9) return seg;
  const [, afterT0] = splitCubicDeCasteljau(seg, t0);
  const localT1 = Math.max(0, Math.min(1, (t1 - t0) / (1 - t0)));
  const [sub] = splitCubicDeCasteljau(afterT0, localT1);
  return sub;
}

function findCircleIntersectionsOnSegment(
  seg: CubicSegment,
  px: number,
  py: number,
  radius: number,
): number[] {
  const rSq = radius * radius;
  const f = (t: number) => {
    const pt = evaluateCubic(seg, t);
    const dx = pt.x - px;
    const dy = pt.y - py;
    return dx * dx + dy * dy - rSq;
  };

  // Sample grid + nearest point t so even tiny grazing circles are caught
  const samples = 48;
  const ts: number[] = [];
  for (let i = 0; i <= samples; i += 1) {
    ts.push(i / samples);
  }
  const nearest = findNearestOnSegment(seg, px, py);
  if (nearest.t > 0 && nearest.t < 1) {
    ts.push(nearest.t);
  }
  ts.sort((a, b) => a - b);

  const roots: number[] = [];
  for (let i = 0; i < ts.length - 1; i += 1) {
    const tA = ts[i]!;
    const tB = ts[i + 1]!;
    if (tB - tA < 1e-12) continue;

    const fA = f(tA);
    const fB = f(tB);

    if (Math.abs(fA) < 1e-9 && tA > 1e-6 && tA < 1 - 1e-6) {
      roots.push(tA);
      continue;
    }

    if ((fA < 0 && fB > 0) || (fA > 0 && fB < 0)) {
      let lo = tA;
      let hi = tB;
      let fLo = fA;
      for (let iter = 0; iter < 32; iter += 1) {
        const mid = (lo + hi) / 2;
        const fMid = f(mid);
        if ((fLo < 0 && fMid < 0) || (fLo > 0 && fMid > 0)) {
          lo = mid;
          fLo = fMid;
        } else {
          hi = mid;
        }
      }
      const root = (lo + hi) / 2;
      if (root > 1e-6 && root < 1 - 1e-6) {
        roots.push(root);
      }
    }
  }

  // Deduplicate close roots
  roots.sort((a, b) => a - b);
  const deduped: number[] = [];
  for (const r of roots) {
    if (deduped.length === 0 || r - deduped[deduped.length - 1]! > 1e-5) {
      deduped.push(r);
    }
  }
  return deduped;
}

function segmentsToAnchors(segments: CubicSegment[]): VectorAnchor[] {
  if (segments.length === 0) return [];
  const first = segments[0]!;
  const anchors: VectorAnchor[] = [
    {
      id: createVectorId("anc"),
      x: first.p0.x,
      y: first.p0.y,
      ...(first.isCubic ? { outX: first.p1.x, outY: first.p1.y } : {}),
      mode: first.isCubic ? "disconnected" : "corner",
    },
  ];

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const nextSeg = i + 1 < segments.length ? segments[i + 1]! : null;
    const hasIn = seg.isCubic;
    const hasOut = nextSeg !== null && nextSeg.isCubic;

    anchors.push({
      id: createVectorId("anc"),
      x: seg.p3.x,
      y: seg.p3.y,
      ...(hasIn ? { inX: seg.p2.x, inY: seg.p2.y } : {}),
      ...(hasOut ? { outX: nextSeg!.p1.x, outY: nextSeg!.p1.y } : {}),
      mode: hasIn || hasOut ? "disconnected" : "corner",
    });
  }

  return anchors;
}

/**
 * Vector Eraser: slice a path with a circular eraser at `(px, py)` of radius `radius`,
 * returning 0, 1, or multiple independent editable path pieces.
 * If the eraser does not touch the path, returns the original path unchanged.
 */
export function splitPathAtPoint(
  anchors: VectorAnchor[],
  closed: boolean,
  px: number,
  py: number,
  radius: number,
): Array<{ anchors: VectorAnchor[]; closed: boolean }> {
  if (anchors.length < 2 || radius <= 0) {
    return anchors.length > 0 ? [{ anchors: anchors.slice(), closed }] : [];
  }

  const nearest = findNearestPointOnPath(anchors, closed, px, py);
  if (!nearest || nearest.distance >= radius) {
    return [{ anchors: anchors.slice(), closed }];
  }

  const segCount = getSegmentCount(anchors.length, closed);
  const rSq = radius * radius;
  const isInside = (pt: VectorPoint) => {
    const dx = pt.x - px;
    const dy = pt.y - py;
    return dx * dx + dy * dy < rSq;
  };

  // Build ordered list of kept sub-segments grouped into contiguous chains
  const chains: CubicSegment[][] = [];
  let currentChain: CubicSegment[] = [];
  let anyRemoved = false;

  for (let i = 0; i < segCount; i += 1) {
    const a = anchors[i]!;
    const b = anchors[(i + 1) % anchors.length]!;
    const seg = getCubicSegment(a, b);
    const cuts = findCircleIntersectionsOnSegment(seg, px, py, radius);
    const ts = [0, ...cuts, 1];

    for (let k = 0; k < ts.length - 1; k += 1) {
      const t0 = ts[k]!;
      const t1 = ts[k + 1]!;
      if (t1 - t0 < 1e-6) continue;

      const midPt = evaluateCubic(seg, (t0 + t1) / 2);
      if (isInside(midPt)) {
        anyRemoved = true;
        if (currentChain.length > 0) {
          chains.push(currentChain);
          currentChain = [];
        }
      } else {
        currentChain.push(extractSubSegment(seg, t0, t1));
      }
    }
  }

  if (currentChain.length > 0) {
    chains.push(currentChain);
  }

  if (!anyRemoved) {
    return [{ anchors: anchors.slice(), closed }];
  }

  if (chains.length === 0) {
    return [];
  }

  // If original path was closed and both first and last chains meet at anchor[0], merge them
  if (closed && chains.length >= 2) {
    const firstChain = chains[0]!;
    const lastChain = chains[chains.length - 1]!;
    const firstStart = firstChain[0]!.p0;
    const lastEnd = lastChain[lastChain.length - 1]!.p3;
    if (Math.hypot(firstStart.x - lastEnd.x, firstStart.y - lastEnd.y) < 1e-4) {
      const merged = [...lastChain, ...firstChain];
      chains[0] = merged;
      chains.pop();
    }
  }

  const pieces: Array<{ anchors: VectorAnchor[]; closed: boolean }> = [];
  for (const chain of chains) {
    const pieceAnchors = segmentsToAnchors(chain);
    if (pieceAnchors.length >= 2) {
      pieces.push({ anchors: pieceAnchors, closed: false });
    }
  }

  return pieces;
}
