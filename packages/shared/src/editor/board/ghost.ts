/**
 * AI ghost layer. An AI board change is never written into the live canvas: the server stores the proposed
 * elements as separate *ghost* elements (customData.ghost) next to the untouched live ones and records one Track 0
 * `InlineDiffHunk` per node unit (node + its label + its edges). The user lands (accept) or discards (reject) each
 * hunk; `resolveBoardGhosts` turns the decisions into the live canvas.
 *
 *  - add    → the ghost becomes live (marker stripped)
 *  - update → the ghost's content replaces its target (only if the target did not change since the proposal)
 *  - delete → the target is removed (same staleness rule)
 */
import type { InlineDiffHunk, InlineDiffHunkStatus } from "../contracts.ts";
import { addBound } from "./geometry.ts";
import { BOARD_CONTAINER_TYPES, ghostMark, seedOf, type BoardElement, type BoardGhostMark } from "./scene.ts";
import { nodeLine } from "./topology.ts";

const VOLATILE = new Set(["version", "versionNonce", "updated", "seed", "boundElements", "index"]);

function same(a: BoardElement, b: BoardElement): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (VOLATILE.has(k)) continue;
    if (JSON.stringify((a as unknown as Record<string, unknown>)[k]) !== JSON.stringify((b as unknown as Record<string, unknown>)[k])) return false;
  }
  return true;
}

/**
 * Fields a same version + nonce copy may differ in without being another edit: bookkeeping the merge rule does not
 * order by (`version`, `versionNonce` are checked on their own), timestamps, layer index (an update keeps the
 * target's), the server-maintained bound list (landing an edge onto a node adds to it) and the ghost marker.
 */
const BASE_IGNORED = new Set(["version", "versionNonce", "updated", "boundElements", "index"]);

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * Content baseline of a live element (what the server merge decides same version + nonce conflicts on): a stable,
 * key-order independent fingerprint of everything but `BASE_IGNORED` (seed included: it changes the strokes).
 */
export function boardContentBase(e: BoardElement): string {
  const rec: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(e)) if (!BASE_IGNORED.has(k)) rec[k] = v;
  if (e.customData?.ghost) {
    const { ghost: _g, ...rest } = e.customData;
    void _g;
    rec.customData = Object.keys(rest).length ? rest : undefined;
  }
  const json = stableJson(rec);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ json.length;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

/**
 * Id of an update / delete ghost copy. Scoped by the review, so several pending proposals on the same node
 * coexist (each lands or goes stale on its own) instead of colliding on one id.
 */
function ghostId(prefix: "gu" | "gd", id: string, reviewId: string): string {
  const scope = seedOf(reviewId).toString(36);
  const raw = `${prefix}_${scope}_${id}`;
  return raw.length <= 80 ? raw : `${prefix}_${scope}_${seedOf(id).toString(36)}_${id.slice(-40)}`;
}

interface Unit {
  op: BoardGhostMark["op"];
  /** anchor ids (live target ids; new ids for adds) */
  anchor: string[];
  /** element ids belonging to the unit (in `after` for add / update, in `before` for delete) */
  members: string[];
}

/** host of an element for grouping: a bound label belongs to its container / arrow */
function hostOf(map: Map<string, BoardElement>, e: BoardElement): string {
  if (e.type === "text" && e.containerId && map.has(e.containerId)) return e.containerId;
  return e.id;
}

function unitText(els: readonly BoardElement[], members: readonly string[]): string {
  const map = new Map(els.map((e) => [e.id, e]));
  const lines: string[] = [];
  for (const id of members) {
    const e = map.get(id);
    if (!e) continue;
    if (BOARD_CONTAINER_TYPES.has(e.type) || (e.type === "text" && !e.containerId)) lines.push(nodeLine(els, e));
    else if (e.type === "arrow" || e.type === "line") lines.push(`#${e.id} ${e.startBinding?.elementId ?? "?"} -> ${e.endBinding?.elementId ?? "?"}`);
  }
  return lines.join("\n");
}

export function buildGhostProposal(
  before: readonly BoardElement[],
  after: readonly BoardElement[],
  reviewId: string,
): { ghosts: BoardElement[]; hunks: InlineDiffHunk[] } {
  const B = new Map(before.filter((e) => !e.isDeleted && !ghostMark(e)).map((e) => [e.id, e]));
  const A = new Map(after.filter((e) => !e.isDeleted).map((e) => [e.id, e]));
  const added = [...A.keys()].filter((id) => !B.has(id));
  const removed = [...B.keys()].filter((id) => !A.has(id));
  const changed = [...A.keys()].filter((id) => B.has(id) && !same(B.get(id)!, A.get(id)!));

  const units: Unit[] = [];
  const assigned = new Set<string>();
  const take = (u: Unit) => {
    u.members = u.members.filter((m) => !assigned.has(m));
    if (!u.members.length) return;
    for (const m of u.members) assigned.add(m);
    units.push(u);
  };

  // adds: container + its label + new edges ending (else starting) at it
  const addedSet = new Set(added);
  for (const id of added) {
    const e = A.get(id)!;
    if (!BOARD_CONTAINER_TYPES.has(e.type)) continue;
    const members = [id];
    for (const x of added) {
      const o = A.get(x)!;
      if (o.type === "text" && o.containerId === id) members.push(x);
    }
    for (const x of added) {
      const o = A.get(x)!;
      if (o.type !== "arrow" && o.type !== "line") continue;
      const end = o.endBinding?.elementId;
      const start = o.startBinding?.elementId;
      const owner = end && addedSet.has(end) && BOARD_CONTAINER_TYPES.has(A.get(end)!.type) ? end : start;
      if (owner === id) {
        members.push(x);
        for (const y of added) if (A.get(y)!.containerId === x) members.push(y);
      }
    }
    take({ op: "add", anchor: [id], members });
  }
  for (const id of added) {
    if (assigned.has(id)) continue;
    const e = A.get(id)!;
    if (e.type === "text" && e.containerId && addedSet.has(e.containerId)) continue; // follows its host
    const members = [id, ...added.filter((x) => A.get(x)!.containerId === id)];
    take({ op: "add", anchor: [id], members });
  }

  // updates: grouped by host (a relabel is an update of its container)
  const byHost = new Map<string, string[]>();
  for (const id of changed) {
    const host = hostOf(A, A.get(id)!);
    byHost.set(host, [...(byHost.get(host) ?? []), id]);
  }
  for (const [host, members] of byHost) take({ op: "update", anchor: [host], members });

  // deletes: container + label + its removed edges
  const removedSet = new Set(removed);
  for (const id of removed) {
    const e = B.get(id)!;
    if (!BOARD_CONTAINER_TYPES.has(e.type)) continue;
    const members = [id];
    for (const x of removed) {
      const o = B.get(x)!;
      if (o.containerId === id) members.push(x);
      if ((o.type === "arrow" || o.type === "line") && (o.startBinding?.elementId === id || o.endBinding?.elementId === id)) {
        members.push(x);
        for (const y of removed) if (B.get(y)!.containerId === x) members.push(y);
      }
    }
    take({ op: "delete", anchor: [id], members });
  }
  for (const id of removed) {
    if (assigned.has(id)) continue;
    const e = B.get(id)!;
    if (e.type === "text" && e.containerId && removedSet.has(e.containerId)) continue;
    take({ op: "delete", anchor: [id], members: [id, ...removed.filter((x) => B.get(x)!.containerId === id)] });
  }

  const ghosts: BoardElement[] = [];
  const hunks: InlineDiffHunk[] = [];
  units.forEach((u, index) => {
    const hunkId = `${reviewId}:${index}`;
    const src = u.op === "delete" ? B : A;
    const memberSet = new Set(u.members);
    const rename = (id: string) => (u.op === "add" ? id : ghostId(u.op === "update" ? "gu" : "gd", id, reviewId));
    for (const id of u.members) {
      const e = structuredClone(src.get(id)!);
      const mark: BoardGhostMark = { reviewId, hunkId, op: u.op };
      if (u.op !== "add") {
        mark.targetId = id;
        mark.baseVersion = B.get(id)!.version;
        mark.baseNonce = B.get(id)!.versionNonce;
        mark.baseSha = boardContentBase(B.get(id)!);
        e.id = rename(id);
        // a ghost copy points only at other ghosts of the same unit (never into the live elements)
        if (e.containerId) e.containerId = memberSet.has(e.containerId) ? rename(e.containerId) : null;
        e.boundElements = e.boundElements?.filter((b) => memberSet.has(b.id)).map((b) => ({ ...b, id: rename(b.id) })) ?? null;
        if (e.boundElements && !e.boundElements.length) e.boundElements = null;
      }
      e.customData = { ...(e.customData ?? {}), ghost: mark };
      ghosts.push(e);
    }
    const shown = [...new Set([...u.anchor, ...u.members])];
    const beforeText = u.op === "add" ? "" : unitText([...B.values()], shown);
    const afterText = u.op === "delete" ? "" : unitText([...A.values()], shown);
    hunks.push({
      id: hunkId,
      index,
      anchor: { kind: "nodes", nodeIds: u.anchor },
      op: u.op === "add" ? "insert" : u.op === "delete" ? "delete" : "replace",
      before: beforeText,
      after: afterText,
      oldStart: 0,
      oldLines: 0,
      newStart: 0,
      newLines: 0,
      status: "pending",
    });
  });
  return { ghosts, hunks };
}

/**
 * Apply hunk decisions to a scene holding live + ghost elements. Pending (or unknown) hunks keep their ghosts;
 * rejected ones drop them; accepted ones land — unless the live target moved on since the proposal (stale: the
 * user's edit is kept, the ghost is dropped and `onStale` is told).
 */
export function resolveBoardGhosts(
  scene: readonly BoardElement[],
  decide: (hunkId: string) => InlineDiffHunkStatus | undefined,
  opts: {
    onStale?: (hunkId: string) => void;
    /** every hunk that landed — the decided ones and the pending ones they depend on */
    onApplied?: (hunkId: string) => void;
    /** stamp landed elements with this time (server side; keeps P2P merges from treating them as old) */
    now?: number;
    /**
     * Server write paths: connectors that were already dangling in the replicated input (endpoint not synced yet)
     * are kept in the state; only what THIS settlement orphans is pruned. Render paths leave it off.
     */
    keepReplicaRefs?: boolean;
    /**
     * Server decision paths: content baseline of a proposal made before `baseSha` existed, restored from a trusted
     * history version (string), or `null` when it cannot be restored — then the hunk is stale (never landed
     * unverified over a same version + nonce copy the merge kept by content).
     */
    legacyContentBase?: (mark: BoardGhostMark) => string | null;
  } = {},
): BoardElement[] {
  const els = structuredClone(scene.filter((e) => !e.isDeleted)) as BoardElement[];
  const replicaDangling = opts.keepReplicaRefs ? danglingIds(els) : null;
  const byId = new Map(els.map((e) => [e.id, e]));
  const byHunk = new Map<string, BoardElement[]>();
  for (const e of els) {
    const g = ghostMark(e);
    if (g) byHunk.set(g.hunkId, [...(byHunk.get(g.hunkId) ?? []), e]);
  }
  const status = new Map<string, InlineDiffHunkStatus>();
  for (const h of byHunk.keys()) status.set(h, decide(h) ?? "pending");
  // atomic landing: an accepted edge lands the still-pending new node(s) it is bound to
  for (let changed = true; changed; ) {
    changed = false;
    for (const [hunkId, ghosts] of byHunk) {
      if (status.get(hunkId) !== "accepted") continue;
      for (const g of ghosts) {
        if (g.type !== "arrow" && g.type !== "line") continue;
        for (const end of [g.startBinding?.elementId, g.endBinding?.elementId]) {
          const host = end ? byId.get(end) : undefined;
          const dep = host ? ghostMark(host) : undefined;
          if (dep && dep.op === "add" && status.get(dep.hunkId) === "pending") {
            status.set(dep.hunkId, "accepted");
            changed = true;
          }
        }
      }
    }
  }
  const drop = new Set<string>();
  for (const [hunkId, ghosts] of byHunk) {
    const st = status.get(hunkId)!;
    if (st === "pending") continue;
    if (st === "rejected") {
      for (const g of ghosts) drop.add(g.id);
      continue;
    }
    const op = ghostMark(ghosts[0]!)!.op;
    const live = (id: string | undefined) => els.find((e) => e.id === id && !ghostMark(e));
    if (op !== "add") {
      // the base is (version, versionNonce, content) — the merge rule's own order: a target replaced by a
      // same-version peer copy (nonce tie-break) or a same version + nonce copy (content tie-break) has moved on
      // the trusted baseline comes FIRST, for every update / delete ghost whatever the target's state: a legacy
      // proposal (no `baseSha`) whose baseline cannot be restored from history is stale even when its target has
      // vanished meanwhile — never "landed" (ghost dropped, hunk counted applied) unverified
      const baseOf = (m: BoardGhostMark) => m.baseSha ?? opts.legacyContentBase?.(m);
      const movedOn = (t: BoardElement, m: BoardGhostMark, base: string | undefined) =>
        t.version !== m.baseVersion || (m.baseNonce !== undefined && t.versionNonce !== m.baseNonce) || (base !== undefined && boardContentBase(t) !== base);
      const stale = ghosts.some((g) => {
        const m = ghostMark(g)!;
        const base = baseOf(m);
        if (base === null) return true;
        const t = live(m.targetId);
        // update: the target must still be the proposal's base; delete: a vanished target is already deleted
        return op === "update" ? !t || movedOn(t, m, base) : Boolean(t && movedOn(t, m, base));
      });
      if (stale) {
        for (const g of ghosts) drop.add(g.id);
        opts.onStale?.(hunkId);
        continue;
      }
    }
    if (op === "add") {
      for (const g of ghosts) {
        const { ghost: _g, ...rest } = g.customData ?? {};
        void _g;
        g.customData = Object.keys(rest).length ? rest : undefined;
        if (!g.customData) delete g.customData;
        if (opts.now !== undefined) g.updated = opts.now;
        if (g.type === "arrow" || g.type === "line") {
          for (const end of [g.startBinding?.elementId, g.endBinding?.elementId]) {
            const host = els.find((e) => e.id === end);
            if (host) addBound(host, { id: g.id, type: "arrow" });
          }
        }
      }
    } else if (op === "update") {
      for (const g of ghosts) {
        const m = ghostMark(g)!;
        const t = live(m.targetId)!;
        const { ghost: _g, ...rest } = g.customData ?? {};
        void _g;
        const next: BoardElement = {
          ...structuredClone(g),
          id: t.id,
          containerId: t.containerId,
          boundElements: t.boundElements,
          version: t.version + 1,
          index: t.index,
        };
        if (opts.now !== undefined) next.updated = opts.now;
        if (t.type !== "text") delete next.containerId;
        if (Object.keys(rest).length) next.customData = rest;
        else delete next.customData;
        els[els.indexOf(t)] = next;
        drop.add(g.id);
      }
    } else {
      for (const g of ghosts) {
        const t = live(ghostMark(g)!.targetId);
        if (t) drop.add(t.id);
        drop.add(g.id);
      }
    }
    opts.onApplied?.(hunkId);
  }
  const settled = els.filter((e) => !drop.has(e.id));
  const pruned = pruneDanglingRefs(settled);
  if (!replicaDangling?.size) return pruned;
  const prunedById = new Map(pruned.map((e) => [e.id, e]));
  return settled.filter((e) => prunedById.has(e.id) || replicaDangling.has(e.id)).map((e) => prunedById.get(e.id) ?? e);
}

/** Non-ghost elements `pruneDanglingRefs` would remove (missing endpoint / container). */
function danglingIds(els: readonly BoardElement[]): Set<string> {
  const kept = new Set(pruneDanglingRefs(els).map((e) => e.id));
  return new Set(els.filter((e) => !e.isDeleted && !ghostMark(e) && !kept.has(e.id)).map((e) => e.id));
}

/**
 * What a canvas draws: live elements whose references resolve. The replicated state may hold a connector whose
 * endpoint has not arrived yet (or was deleted on a replica that has not seen a newer edit); it stays in the state
 * so every receive order converges, and is only hidden here.
 */
export function renderableBoardElements(els: readonly BoardElement[]): BoardElement[] {
  return pruneDanglingRefs(els);
}

/**
 * Referential integrity after any decision / merge: arrows and lines bound to an element that no longer exists
 * are removed (with their labels), as are labels whose container is gone; bound-element lists only name existing
 * elements. A landed (non-ghost) element is never left bound into the ghost layer.
 */
export function pruneDanglingRefs(scene: readonly BoardElement[]): BoardElement[] {
  let out = scene.filter((e) => !e.isDeleted);
  for (;;) {
    const byId = new Map(out.map((e) => [e.id, e]));
    const gone = new Set<string>();
    for (const e of out) {
      const ends = [e.startBinding?.elementId, e.endBinding?.elementId].filter((x): x is string => Boolean(x));
      const missingEnd = ends.some((id) => {
        const t = byId.get(id);
        return !t || (!ghostMark(e) && Boolean(ghostMark(t)));
      });
      if ((e.type === "arrow" || e.type === "line") && missingEnd) gone.add(e.id);
      if (e.containerId && !byId.has(e.containerId)) gone.add(e.id);
    }
    if (gone.size === 0) break;
    out = out.filter((e) => !gone.has(e.id));
  }
  const has = new Set(out.map((e) => e.id));
  return out.map((e) => {
    if (!e.boundElements) return e;
    const kept = e.boundElements.filter((b) => has.has(b.id));
    return kept.length === e.boundElements.length ? e : { ...e, boundElements: kept.length ? kept : null };
  });
}

/** Ghost marks of a scene grouped by review → hunk ids (for the desktop / mobile ghost layer). */
export function pendingGhostHunks(scene: readonly BoardElement[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const e of scene) {
    const g = ghostMark(e);
    if (!g || e.isDeleted) continue;
    if (!out.has(g.reviewId)) out.set(g.reviewId, new Set());
    out.get(g.reviewId)!.add(g.hunkId);
  }
  return out;
}

/**
 * Hunk decisions of board reviews. A hunk's own status wins; while it is still pending, a whole-review decision
 * (generic accept / revert of the review) settles it. Unknown hunks (e.g. ghosts from a peer) stay undecided.
 */
export function boardHunkDecider(
  reviews: readonly { kind?: string; status?: string; hunks?: readonly { id: string; status: InlineDiffHunkStatus }[] }[],
): (hunkId: string) => InlineDiffHunkStatus | undefined {
  const map = new Map<string, InlineDiffHunkStatus>();
  for (const r of reviews) {
    if (r.kind !== "board") continue;
    const settle: InlineDiffHunkStatus = r.status === "accepted" ? "accepted" : r.status === "reverted" ? "rejected" : "pending";
    for (const h of r.hunks ?? []) map.set(h.id, h.status === "pending" ? settle : h.status);
  }
  return (id) => map.get(id);
}
