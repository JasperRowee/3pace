/**
 * Review helpers over the canonical JSONL body: one line = one entity, so a Track 0 line hunk maps directly onto
 * the entities (and artboards) it touches. Used for the Before / After side-by-side and per-artboard grouping.
 */
import { designEntityKey } from "../serialize/canonical.ts";
import { topFrameOf } from "../model/tree.ts";
import type { DesignScene } from "../model/types.ts";

export interface DesignHunkLike {
  before: string;
  after: string;
}

export interface FrameHunkGroup {
  /** top-level artboard id; null for nodes that sit directly on a page or for page / asset hunks */
  frameId: string | null;
  hunkIds: string[];
  nodeIds: string[];
}

export function designEntityLineKeys(text: string): Array<string | null> {
  return text.split("\n").map(designEntityKey);
}

export function hunkNodeIds(h: DesignHunkLike): string[] {
  const out: string[] = [];
  for (const l of `${h.before ?? ""}\n${h.after ?? ""}`.split("\n")) {
    const k = designEntityKey(l);
    if (k?.startsWith("node:")) {
      const id = k.slice(5);
      if (!out.includes(id)) out.push(id);
    }
  }
  return out;
}

export function topFramesOfHunks(hunks: Array<DesignHunkLike & { id: string }>, before: DesignScene, after: DesignScene): FrameHunkGroup[] {
  const groups = new Map<string | null, FrameHunkGroup>();
  for (const h of hunks) {
    const ids = hunkNodeIds(h);
    const frames = ids.length ? ids.map((id) => (after.nodes.has(id) ? topFrameOf(after, id) : topFrameOf(before, id))) : [null];
    ids.forEach((id, i) => add(frames[i] ?? null, h.id, id));
    if (ids.length === 0) add(null, h.id, null);
  }
  return [...groups.values()];

  function add(frameId: string | null, hunkId: string, nodeId: string | null) {
    let g = groups.get(frameId);
    if (!g) groups.set(frameId, (g = { frameId, hunkIds: [], nodeIds: [] }));
    if (!g.hunkIds.includes(hunkId)) g.hunkIds.push(hunkId);
    if (nodeId && !g.nodeIds.includes(nodeId)) g.nodeIds.push(nodeId);
  }
}
