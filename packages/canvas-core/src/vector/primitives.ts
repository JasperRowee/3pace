import { createVectorId, type VectorAnchor, type VectorPoint } from "./types.ts";

/** Cubic Bézier approximation constant for a quarter circle: 4/3 * (sqrt(2) - 1). */
export const BEZIER_CIRCLE_KAPPA = 0.5522847498;

function cornerAnchor(x: number, y: number): VectorAnchor {
  return {
    id: createVectorId("anc"),
    x,
    y,
    mode: "corner",
  };
}

/**
 * Create a closed rectangle path (optionally with rounded corners).
 */
export function createRectPath(
  x: number,
  y: number,
  w: number,
  h: number,
  radius = 0,
): VectorAnchor[] {
  const x0 = Math.min(x, x + w);
  const y0 = Math.min(y, y + h);
  const width = Math.abs(w);
  const height = Math.abs(h);
  const x1 = x0 + width;
  const y1 = y0 + height;

  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  if (r <= 1e-6) {
    return [
      cornerAnchor(x0, y0),
      cornerAnchor(x1, y0),
      cornerAnchor(x1, y1),
      cornerAnchor(x0, y1),
    ];
  }

  const k = r * BEZIER_CIRCLE_KAPPA;

  return [
    // Top-left corner end (start of top edge)
    {
      id: createVectorId("anc"),
      x: x0 + r,
      y: y0,
      inX: x0 + r - k,
      inY: y0,
      mode: "disconnected",
    },
    // Top-right corner start
    {
      id: createVectorId("anc"),
      x: x1 - r,
      y: y0,
      outX: x1 - r + k,
      outY: y0,
      mode: "disconnected",
    },
    // Top-right corner end
    {
      id: createVectorId("anc"),
      x: x1,
      y: y0 + r,
      inX: x1,
      inY: y0 + r - k,
      mode: "disconnected",
    },
    // Bottom-right corner start
    {
      id: createVectorId("anc"),
      x: x1,
      y: y1 - r,
      outX: x1,
      outY: y1 - r + k,
      mode: "disconnected",
    },
    // Bottom-right corner end
    {
      id: createVectorId("anc"),
      x: x1 - r,
      y: y1,
      inX: x1 - r + k,
      inY: y1,
      mode: "disconnected",
    },
    // Bottom-left corner start
    {
      id: createVectorId("anc"),
      x: x0 + r,
      y: y1,
      outX: x0 + r - k,
      outY: y1,
      mode: "disconnected",
    },
    // Bottom-left corner end
    {
      id: createVectorId("anc"),
      x: x0,
      y: y1 - r,
      inX: x0,
      inY: y1 - r + k,
      mode: "disconnected",
    },
    // Top-left corner start
    {
      id: createVectorId("anc"),
      x: x0,
      y: y0 + r,
      outX: x0,
      outY: y0 + r - k,
      mode: "disconnected",
    },
  ];
}

/**
 * Create a closed ellipse path using 4 mirrored cubic Bézier anchors.
 */
export function createEllipsePath(
  x: number,
  y: number,
  w: number,
  h: number,
): VectorAnchor[] {
  const rx = Math.abs(w) / 2;
  const ry = Math.abs(h) / 2;
  const cx = Math.min(x, x + w) + rx;
  const cy = Math.min(y, y + h) + ry;
  const kx = rx * BEZIER_CIRCLE_KAPPA;
  const ky = ry * BEZIER_CIRCLE_KAPPA;

  return [
    // Top
    {
      id: createVectorId("anc"),
      x: cx,
      y: cy - ry,
      inX: cx - kx,
      inY: cy - ry,
      outX: cx + kx,
      outY: cy - ry,
      mode: "mirrored",
    },
    // Right
    {
      id: createVectorId("anc"),
      x: cx + rx,
      y: cy,
      inX: cx + rx,
      inY: cy - ky,
      outX: cx + rx,
      outY: cy + ky,
      mode: "mirrored",
    },
    // Bottom
    {
      id: createVectorId("anc"),
      x: cx,
      y: cy + ry,
      inX: cx + kx,
      inY: cy + ry,
      outX: cx - kx,
      outY: cy + ry,
      mode: "mirrored",
    },
    // Left
    {
      id: createVectorId("anc"),
      x: cx - rx,
      y: cy,
      inX: cx - rx,
      inY: cy + ky,
      outX: cx - rx,
      outY: cy - ky,
      mode: "mirrored",
    },
  ];
}

/**
 * Create a closed regular polygon inscribed in the given bounding box.
 */
export function createPolygonPath(
  x: number,
  y: number,
  w: number,
  h: number,
  sides: number,
): VectorAnchor[] {
  const count = Math.max(3, Math.round(sides));
  const rx = Math.abs(w) / 2;
  const ry = Math.abs(h) / 2;
  const cx = Math.min(x, x + w) + rx;
  const cy = Math.min(y, y + h) + ry;

  const anchors: VectorAnchor[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / count;
    anchors.push(cornerAnchor(cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)));
  }
  return anchors;
}

/**
 * Create a closed star polygon with `points` outer tips and `innerRatio` inner radius factor.
 */
export function createStarPath(
  x: number,
  y: number,
  w: number,
  h: number,
  points: number,
  innerRatio = 0.45,
): VectorAnchor[] {
  const tips = Math.max(3, Math.round(points));
  const ratio = Math.max(0.05, Math.min(0.95, innerRatio));
  const rx = Math.abs(w) / 2;
  const ry = Math.abs(h) / 2;
  const cx = Math.min(x, x + w) + rx;
  const cy = Math.min(y, y + h) + ry;

  const total = tips * 2;
  const anchors: VectorAnchor[] = [];
  for (let i = 0; i < total; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / tips;
    const scale = i % 2 === 0 ? 1 : ratio;
    anchors.push(
      cornerAnchor(
        cx + rx * scale * Math.cos(angle),
        cy + ry * scale * Math.sin(angle),
      ),
    );
  }
  return anchors;
}

/**
 * Create a closed diamond path.
 */
export function createDiamondPath(
  x: number,
  y: number,
  w: number,
  h: number,
): VectorAnchor[] {
  const x0 = Math.min(x, x + w);
  const y0 = Math.min(y, y + h);
  const width = Math.abs(w);
  const height = Math.abs(h);
  const cx = x0 + width / 2;
  const cy = y0 + height / 2;

  return [
    cornerAnchor(cx, y0),
    cornerAnchor(x0 + width, cy),
    cornerAnchor(cx, y0 + height),
    cornerAnchor(x0, cy),
  ];
}

/**
 * Create an open 2-anchor line path.
 */
export function createLinePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): VectorAnchor[] {
  return [cornerAnchor(x1, y1), cornerAnchor(x2, y2)];
}

function perpendicularDistance(
  p: VectorPoint,
  a: VectorPoint,
  b: VectorPoint,
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

function rdpSimplify(points: VectorPoint[], tolerance: number): VectorPoint[] {
  if (points.length <= 2) return points.slice();

  const first = points[0]!;
  const last = points[points.length - 1]!;
  let maxDist = -1;
  let maxIdx = 0;

  for (let i = 1; i < points.length - 1; i += 1) {
    const d = perpendicularDistance(points[i]!, first, last);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }

  if (maxDist > tolerance) {
    const left = rdpSimplify(points.slice(0, maxIdx + 1), tolerance);
    const right = rdpSimplify(points.slice(maxIdx), tolerance);
    return [...left.slice(0, -1), ...right];
  }

  return [first, last];
}

/**
 * Simplify a freehand stroke via Ramer-Douglas-Peucker and fit smooth cubic Bézier handles.
 */
export function createFreedrawPath(
  points: Array<{ x: number; y: number }>,
  tolerance = 2,
): VectorAnchor[] {
  if (points.length === 0) return [];

  // Deduplicate consecutive identical points
  const deduped: VectorPoint[] = [points[0]!];
  for (let i = 1; i < points.length; i += 1) {
    const prev = deduped[deduped.length - 1]!;
    const curr = points[i]!;
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) > 1e-6) {
      deduped.push(curr);
    }
  }

  if (deduped.length === 1) {
    return [cornerAnchor(deduped[0]!.x, deduped[0]!.y)];
  }
  if (deduped.length === 2) {
    return [
      cornerAnchor(deduped[0]!.x, deduped[0]!.y),
      cornerAnchor(deduped[1]!.x, deduped[1]!.y),
    ];
  }

  const simplified = rdpSimplify(deduped, Math.max(0, tolerance));
  if (simplified.length === 2) {
    return [
      cornerAnchor(simplified[0]!.x, simplified[0]!.y),
      cornerAnchor(simplified[1]!.x, simplified[1]!.y),
    ];
  }

  // Convert simplified polyline to Catmull-Rom smooth cubic Bézier anchors
  const tension = 1 / 6;
  const anchors: VectorAnchor[] = [];

  for (let i = 0; i < simplified.length; i += 1) {
    const curr = simplified[i]!;
    const prev = i > 0 ? simplified[i - 1]! : curr;
    const next = i < simplified.length - 1 ? simplified[i + 1]! : curr;

    if (i === 0) {
      const tx = (next.x - curr.x) * tension;
      const ty = (next.y - curr.y) * tension;
      anchors.push({
        id: createVectorId("anc"),
        x: curr.x,
        y: curr.y,
        outX: curr.x + tx,
        outY: curr.y + ty,
        mode: "disconnected",
      });
    } else if (i === simplified.length - 1) {
      const tx = (curr.x - prev.x) * tension;
      const ty = (curr.y - prev.y) * tension;
      anchors.push({
        id: createVectorId("anc"),
        x: curr.x,
        y: curr.y,
        inX: curr.x - tx,
        inY: curr.y - ty,
        mode: "disconnected",
      });
    } else {
      const tx = (next.x - prev.x) * tension;
      const ty = (next.y - prev.y) * tension;
      anchors.push({
        id: createVectorId("anc"),
        x: curr.x,
        y: curr.y,
        inX: curr.x - tx,
        inY: curr.y - ty,
        outX: curr.x + tx,
        outY: curr.y + ty,
        mode: "mirrored",
      });
    }
  }

  return anchors;
}
