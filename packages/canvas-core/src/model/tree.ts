/** Tree queries derived from `parentId` + `z` (pure; the scene stores no child lists). */
import { compareZ } from "./fractional-index.ts";
import type { DesignNode, DesignPage, DesignScene } from "./types.ts";

const indexCache = new WeakMap<Map<string, DesignNode>, Map<string, DesignNode[]>>();

/** parentId → children in paint order (bottom first). Cached per `scene.nodes` map instance. */
export function childIndex(scene: DesignScene): Map<string, DesignNode[]> {
  const hit = indexCache.get(scene.nodes);
  if (hit) return hit;
  const idx = new Map<string, DesignNode[]>();
  for (const n of scene.nodes.values()) {
    const list = idx.get(n.parentId);
    if (list) list.push(n);
    else idx.set(n.parentId, [n]);
  }
  for (const list of idx.values()) list.sort(compareZ);
  indexCache.set(scene.nodes, idx);
  return idx;
}

export function childrenOf(scene: DesignScene, parentId: string): DesignNode[] {
  return childIndex(scene).get(parentId) ?? [];
}

export function sortedPages(scene: DesignScene): DesignPage[] {
  return [...scene.pages.values()].sort(compareZ);
}

/** Ancestors from the parent up to (excluding) the page. */
export function ancestorsOf(scene: DesignScene, nodeId: string): DesignNode[] {
  const out: DesignNode[] = [];
  const seen = new Set<string>([nodeId]);
  let cur = scene.nodes.get(nodeId)?.parentId;
  while (cur && scene.nodes.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    const n = scene.nodes.get(cur)!;
    out.push(n);
    cur = n.parentId;
  }
  return out;
}

export function pageOf(scene: DesignScene, nodeId: string): string | null {
  const n = scene.nodes.get(nodeId);
  if (!n) return null;
  const chain = ancestorsOf(scene, nodeId);
  const top = chain.length ? chain[chain.length - 1]! : n;
  return scene.pages.has(top.parentId) ? top.parentId : null;
}

/** The top-level frame (artboard) holding the node, the node itself when it is one; null when it is not inside a frame. */
export function topFrameOf(scene: DesignScene, nodeId: string): string | null {
  const n = scene.nodes.get(nodeId);
  if (!n) return null;
  const chain = [n, ...ancestorsOf(scene, nodeId)];
  for (let i = chain.length - 1; i >= 0; i--) if (chain[i]!.type === "frame") return chain[i]!.id;
  return null;
}

/** The node and every descendant, parents before children (DFS paint order). */
export function subtreeIds(scene: DesignScene, nodeId: string): string[] {
  if (!scene.nodes.has(nodeId)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
    for (const c of childrenOf(scene, id)) walk(c.id);
  };
  walk(nodeId);
  return out;
}

export function isDescendantOf(scene: DesignScene, nodeId: string, ancestorId: string): boolean {
  return ancestorsOf(scene, nodeId).some((a) => a.id === ancestorId);
}

/** Page-space origin of a node (sum of ancestor offsets; rotation of ancestors is ignored for layout aids). */
export function absoluteOrigin(scene: DesignScene, nodeId: string): { x: number; y: number } {
  const n = scene.nodes.get(nodeId);
  if (!n) return { x: 0, y: 0 };
  let x = n.x;
  let y = n.y;
  for (const a of ancestorsOf(scene, nodeId)) {
    x += a.x;
    y += a.y;
  }
  return { x, y };
}
