/**
 * Entity-level three-way merge (pure): every page / node / asset is merged by key — a change on one side only is
 * taken, identical changes are taken once, different changes to the same entity are a conflict (local draft wins
 * in the result and the key is reported). The merged body is re-parsed so it is always a valid scene; entities
 * that had to be repaired (e.g. local child under a remotely deleted frame) are reported as conflicts too.
 */
import { entityJson, parseScene, serializeScene } from "../serialize/canonical.ts";
import type { DesignScene } from "../model/types.ts";

export interface Merge3Result {
  scene: DesignScene;
  /** entity keys (`node:<id>` / `page:<id>` / `asset:<id>`) that both sides changed differently, or that broke */
  conflicts: string[];
}

export function mergeScenes3(base: DesignScene, local: DesignScene, remote: DesignScene): Merge3Result {
  const conflicts: string[] = [];
  const merged: DesignScene = { v: 1, mode: local.mode, meta: { ...local.meta }, pages: new Map(), nodes: new Map(), assets: new Map() };
  const kinds = [
    ["page", "pages"],
    ["node", "nodes"],
    ["asset", "assets"],
  ] as const;
  for (const [kind, field] of kinds) {
    const b = base[field] as Map<string, unknown>;
    const l = local[field] as Map<string, unknown>;
    const r = remote[field] as Map<string, unknown>;
    const out = merged[field] as Map<string, unknown>;
    for (const id of new Set([...b.keys(), ...l.keys(), ...r.keys()])) {
      const bj = entityJson(b.get(id));
      const lj = entityJson(l.get(id));
      const rj = entityJson(r.get(id));
      let pick: unknown;
      if (lj === rj || rj === bj) pick = l.get(id);
      else if (lj === bj) pick = r.get(id);
      else {
        conflicts.push(`${kind}:${id}`);
        pick = l.get(id);
      }
      if (pick !== undefined) out.set(id, pick);
    }
  }
  const { scene, report } = parseScene(serializeScene(merged));
  for (const id of [...report.orphans, ...report.dropped, ...report.repaired]) if (!conflicts.includes(`node:${id}`)) conflicts.push(`node:${id}`);
  return { scene, conflicts };
}
