/**
 * `diffScenes(a, b)`: the ops that turn scene a into scene b. Used for exact undo (`invertOps`) — the command stack
 * keeps ops + their inverse, never whole-scene snapshots.
 */
import { compareZ } from "../model/fractional-index.ts";
import { childIndex, sortedPages } from "../model/tree.ts";
import type { DesignNode, DesignScene } from "../model/types.ts";
import { entityJson } from "../serialize/canonical.ts";
import { applyDesignOps } from "./apply.ts";
import type { DesignOp } from "./schema.ts";

const STRUCTURAL = new Set(["id", "type", "parentId", "z"]);

function dfs(scene: DesignScene): DesignNode[] {
  const idx = childIndex(scene);
  const out: DesignNode[] = [];
  const walk = (pid: string) => {
    for (const n of idx.get(pid) ?? []) {
      out.push(n);
      walk(n.id);
    }
  };
  for (const p of sortedPages(scene)) walk(p.id);
  return out;
}

export function diffScenes(a: DesignScene, b: DesignScene): DesignOp[] {
  const ops: DesignOp[] = [];
  if (a.mode !== b.mode || (a.meta.sourceDocId ?? null) !== (b.meta.sourceDocId ?? null)) {
    ops.push({ op: "set_scene", mode: b.mode, sourceDocId: b.meta.sourceDocId ?? null });
  }
  for (const p of sortedPages(b)) {
    const old = a.pages.get(p.id);
    if (!old) ops.push({ op: "create_page", page: { ...p } });
    else if (old.name !== p.name || old.z !== p.z) ops.push({ op: "update_page", id: p.id, name: p.name, z: p.z });
  }
  for (const as of b.assets.values()) if (!a.assets.has(as.id)) ops.push({ op: "add_asset", asset: { ...as } });

  // a type change cannot be expressed as an edit: replace every node wholesale
  const typeChanged = [...b.nodes.values()].some((n) => a.nodes.has(n.id) && a.nodes.get(n.id)!.type !== n.type);
  const firstPage = sortedPages(b)[0]!.id;
  if (typeChanged) {
    for (const n of a.nodes.values()) if (a.pages.has(n.parentId)) ops.push({ op: "delete_node", id: n.id });
    for (const n of dfs(b)) ops.push({ op: "create_node", node: { ...n } });
  } else {
    for (const n of dfs(b)) if (!a.nodes.has(n.id)) ops.push({ op: "create_node", node: { ...n } });
    const common = [...b.nodes.values()].filter((n) => a.nodes.has(n.id));
    const reparented = common.filter((n) => a.nodes.get(n.id)!.parentId !== n.parentId);
    // phase A: re-parented nodes go to the page root first, so no intermediate move can form a cycle
    for (const n of reparented) ops.push({ op: "move", id: n.id, parentId: firstPage, z: n.z });
    for (const n of [...reparented].sort(compareZ)) ops.push({ op: "move", id: n.id, parentId: n.parentId, z: n.z });
    for (const n of common) {
      const old = a.nodes.get(n.id)!;
      if (old.parentId === n.parentId && old.z !== n.z) ops.push({ op: "move", id: n.id, parentId: n.parentId, z: n.z });
      const props: Record<string, unknown> = {};
      const keys = new Set([...Object.keys(old), ...Object.keys(n)]);
      for (const k of keys) {
        if (STRUCTURAL.has(k)) continue;
        const ov = (old as unknown as Record<string, unknown>)[k];
        const nv = (n as unknown as Record<string, unknown>)[k];
        if (entityJson(ov) !== entityJson(nv)) props[k] = nv === undefined ? null : nv;
      }
      if (Object.keys(props).length) ops.push({ op: "set_props", id: n.id, props });
    }
    const removed = new Set([...a.nodes.keys()].filter((id) => !b.nodes.has(id)));
    for (const id of removed) {
      const parent = a.nodes.get(id)!.parentId;
      if (!removed.has(parent)) ops.push({ op: "delete_node", id });
    }
  }
  for (const as of a.assets.values()) if (!b.assets.has(as.id)) ops.push({ op: "remove_asset", id: as.id });
  for (const p of a.pages.values()) if (!b.pages.has(p.id)) ops.push({ op: "delete_page", id: p.id });
  // a delete_node of a node that an earlier cascade already removed would fail: drop deletes covered by another delete
  return pruneCoveredDeletes(a, ops);
}

function pruneCoveredDeletes(a: DesignScene, ops: DesignOp[]): DesignOp[] {
  const deleted = new Set(ops.filter((o): o is Extract<DesignOp, { op: "delete_node" }> => o.op === "delete_node").map((o) => o.id));
  return ops.filter((o) => {
    if (o.op !== "delete_node") return true;
    // mosaics are removed together with their target image
    const n = a.nodes.get(o.id);
    return !(n?.type === "mosaic" && deleted.has(n.targetId));
  });
}

/** Ops that undo `ops` applied to `before`. */
export function invertOps(before: DesignScene, ops: readonly DesignOp[]): DesignOp[] {
  const r = applyDesignOps(before, ops, { force: true, skipSizeCheck: true });
  if (!r.ok) return [];
  return diffScenes(r.scene, before);
}
