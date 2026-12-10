import { describe, expect, it } from "vitest";
import type { BoardNode } from "../../models.ts";
import {
  boardNodesToElements,
  commitBoardElements,
  liveElements,
  mergeBoardReplicas,
  renderableBoardElements,
  resolveBoardGhosts,
  type BoardElement,
  type BoardReplica,
} from "./index.ts";

/**
 * Astra REJECT round 3 · #2: replica merges converge whatever order snapshots arrive in.
 *  - elements without a layer index get a deterministic layer order (never "whoever was folded first");
 *  - the replicated state keeps dependencies (an arrow whose endpoint is momentarily missing is NOT dropped),
 *    only rendering hides such connectors — so "delete first, newer endpoint later" and the reverse agree.
 */
const SEED: BoardNode[] = [
  { id: "a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "A", connectToIds: ["b"] },
  { id: "b", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "B" },
  { id: "c", kind: "note", x: 0, y: 300, w: 160, h: 60, label: "C" },
];
const bump = (e: BoardElement, patch: Partial<BoardElement>, by = 1): BoardElement => ({ ...e, ...patch, version: e.version + by, versionNonce: e.versionNonce + 7 * by });
const replicaFrom = (els: BoardElement[], prev?: BoardReplica): BoardReplica => commitBoardElements(prev ?? { boardNodes: [], boardTombstones: {} }, els);
const rect = (id: string, x: number): BoardElement =>
  boardNodesToElements([{ id, kind: "rect", x, y: 900, w: 40, h: 40, label: "" }]).find((e) => e.id === id)!;

const r0 = replicaFrom(boardNodesToElements(SEED));
const e0 = boardNodesToElements(r0.boardNodes);
const arrowId = e0.find((e) => e.type === "arrow")!.id;

/** delete record for B (B + its label removed; the arrow still references B) */
const S1 = replicaFrom(e0.filter((e) => e.id !== "b" && e.containerId !== "b"), r0);
/** B edited after the delete was made (newer than the delete record) */
const S2 = replicaFrom(e0.map((e) => (e.id === "b" ? bump(e, { y: 77 }, 5) : e)), r0);
/** two new un-indexed nodes + an edit of C */
const S3 = replicaFrom([...e0.map((e) => (e.id === "c" ? bump(e, { x: 9 }) : e)), rect("n_z", 1), rect("n_m", 2)], r0);

function signature(r: BoardReplica) {
  const els = liveElements(boardNodesToElements(r.boardNodes));
  const arrow = els.find((e) => e.id === arrowId);
  return {
    order: r.boardNodes.map((n) => n.id),
    edge: arrow ? `${arrow.startBinding?.elementId}->${arrow.endBinding?.elementId}` : null,
    b: els.find((e) => e.id === "b")?.y ?? null,
    c: els.find((e) => e.id === "c")?.x ?? null,
    tombs: Object.keys(r.boardTombstones).sort(),
  };
}
const perms = <T,>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

describe("mergeBoardReplicas · every receive order of three snapshots converges", () => {
  it("all 6 orders (and from the common ancestor) give the same layer order, edges and delete records", () => {
    const results = perms([S1, S2, S3]).flatMap(([x, y, z]) => [
      mergeBoardReplicas(mergeBoardReplicas(x!, y!), z!),
      mergeBoardReplicas(mergeBoardReplicas(mergeBoardReplicas(r0, x!), y!), z!),
    ]);
    const first = signature(results[0]!);
    for (const r of results) expect(signature(r)).toEqual(first);
    // the newer edit of B beats its delete record and the connection a→b survives
    expect(first.edge).toBe("a->b");
    expect(first.b).toBe(77);
    expect(first.c).toBe(9);
  });

  it("delete first then newer endpoint === newer endpoint first then delete (the arrow is never lost)", () => {
    const delFirst = mergeBoardReplicas(S1, S2);
    const endFirst = mergeBoardReplicas(S2, S1);
    expect(signature(delFirst)).toEqual(signature(endFirst));
    expect(signature(delFirst).edge).toBe("a->b");
  });

  it("un-indexed elements get a deterministic layer order whichever replica is local", () => {
    const X = replicaFrom([...e0, rect("n_q", 1), rect("n_p", 2)], r0);
    const Y = replicaFrom([...e0, rect("n_p", 2), rect("n_q", 1)], r0);
    expect(mergeBoardReplicas(X, Y).boardNodes.map((n) => n.id)).toEqual(mergeBoardReplicas(Y, X).boardNodes.map((n) => n.id));
  });

  it("the replica keeps a connector whose endpoint is missing; rendering hides it until the endpoint arrives", () => {
    const only = mergeBoardReplicas(r0, S1);
    const replicated = liveElements(boardNodesToElements(only.boardNodes));
    expect(replicated.some((e) => e.id === arrowId)).toBe(true); // dependency kept in state
    expect(renderableBoardElements(replicated).some((e) => e.id === arrowId)).toBe(false); // hidden on screen
    const healed = liveElements(boardNodesToElements(mergeBoardReplicas(only, S2).boardNodes));
    expect(renderableBoardElements(healed).some((e) => e.id === arrowId)).toBe(true);
  });

  it("settling ghosts on the server write path keeps replicated dangling connectors (keepReplicaRefs)", () => {
    const replicated = liveElements(boardNodesToElements(mergeBoardReplicas(r0, S1).boardNodes));
    expect(resolveBoardGhosts(replicated, () => undefined, { keepReplicaRefs: true }).some((e) => e.id === arrowId)).toBe(true);
    // the render path (default) still hides it
    expect(resolveBoardGhosts(replicated, () => undefined).some((e) => e.id === arrowId)).toBe(false);
  });
});
