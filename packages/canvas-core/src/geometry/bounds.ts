/** Axis-aligned bounds (pure). */
import { childrenOf } from "../model/tree.ts";
import type { DesignNode, DesignScene } from "../model/types.ts";

export interface AABB {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Bounds of the node's own box in its parent's coordinates, including its rotation around the origin. */
export function nodeBounds(n: Pick<DesignNode, "x" | "y" | "w" | "h" | "rotation">): AABB {
  if (!n.rotation) return { x: n.x, y: n.y, w: n.w, h: n.h };
  const r = (n.rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const pts = [
    [0, 0],
    [n.w, 0],
    [n.w, n.h],
    [0, n.h],
  ].map(([px, py]) => [n.x + px! * cos - py! * sin, n.y + px! * sin + py! * cos] as const);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function unionBounds(boxes: AABB[]): AABB | null {
  if (boxes.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function intersects(a: AABB, b: AABB): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Page-space bounds of every visible node under a parent (one level), used for snapping candidates. */
export function siblingBounds(scene: DesignScene, parentId: string, exclude: ReadonlySet<string>): Array<AABB & { id: string }> {
  return childrenOf(scene, parentId)
    .filter((n) => n.visible && !exclude.has(n.id))
    .map((n) => ({ id: n.id, ...nodeBounds(n) }));
}
