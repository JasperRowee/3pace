import { describe, expect, it } from "vitest";
import type { BoardNode } from "../../models.ts";
import {
  boardNodesToElements,
  commitBoardElements,
  elementsToBoardNodes,
  liveElements,
  mergeBoardReplicas,
  renderableBoardElements,
  restoreBoardElements,
  type BoardElement,
  type BoardReplica,
} from "./index.ts";

/**
 * Astra REJECT round 2 · regressions:
 *  - #5 legacy migration never rewrites a real node id and never drops a connection, whatever the node order;
 *  - #4 P2P / cloud replicas converge whatever order the snapshots arrive in (element versions + explicit
 *    delete records instead of a whole-board `updatedAt` gate).
 */

describe("legacy migration · derived ids never collide with real node ids", () => {
  const A: BoardNode = { id: "a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "A", connectToIds: ["a__label"] };
  const AL: BoardNode = { id: "a__label", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "AL" };

  for (const [name, nodes] of [
    ["a first", [A, AL]],
    ["a__label first", [AL, A]],
  ] as const) {
    it(`keeps both real ids and the connection (${name})`, () => {
      const els = boardNodesToElements([...nodes]);
      const containers = els.filter((e) => e.type === "rectangle").map((e) => e.id).sort();
      expect(containers).toEqual(["a", "a__label"]);
      const arrows = els.filter((e) => e.type === "arrow");
      expect(arrows).toHaveLength(1);
      expect(arrows[0]!.startBinding?.elementId).toBe("a");
      expect(arrows[0]!.endBinding?.elementId).toBe("a__label");
      // labels are bound to the right container
      expect(els.find((e) => e.type === "text" && e.containerId === "a")?.text).toBe("A");
      expect(els.find((e) => e.type === "text" && e.containerId === "a__label")?.text).toBe("AL");
      // ids are unique
      expect(new Set(els.map((e) => e.id)).size).toBe(els.length);
      // and the legacy projection round-trips
      const back = elementsToBoardNodes(els).filter((n) => n.kind === "rect");
      expect(back.map((n) => n.id).sort()).toEqual(["a", "a__label"]);
      expect(back.find((n) => n.id === "a")!.connectToIds).toEqual(["a__label"]);
    });
  }

  it("an edge-shaped legacy id does not swallow a derived arrow id either (both orders)", () => {
    const X: BoardNode = { id: "x", kind: "rect", x: 0, y: 0, w: 10, h: 10, label: "", connectToIds: ["y"] };
    const Y: BoardNode = { id: "y", kind: "rect", x: 50, y: 0, w: 10, h: 10, label: "" };
    const E: BoardNode = { id: "edge__x__y", kind: "rect", x: 99, y: 99, w: 10, h: 10, label: "E" };
    for (const order of [[X, Y, E], [E, Y, X]]) {
      const els = boardNodesToElements(order);
      expect(els.filter((e) => e.type === "rectangle").map((e) => e.id).sort()).toEqual(["edge__x__y", "x", "y"]);
      const arrow = els.find((e) => e.type === "arrow")!;
      expect(arrow.startBinding?.elementId).toBe("x");
      expect(arrow.endBinding?.elementId).toBe("y");
      expect(new Set(els.map((e) => e.id)).size).toBe(els.length);
    }
  });
});

/* ------------------------------------------------------------------ */
/* #4 replica convergence                                              */
/* ------------------------------------------------------------------ */

const SEED: BoardNode[] = [
  { id: "a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "A", connectToIds: ["b"] },
  { id: "b", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "B" },
  { id: "c", kind: "note", x: 0, y: 300, w: 160, h: 60, label: "C" },
];
const bump = (e: BoardElement, patch: Partial<BoardElement>): BoardElement => ({ ...e, ...patch, version: e.version + 1, versionNonce: e.versionNonce + 7 });

function replicaFrom(els: BoardElement[], prev?: BoardReplica): BoardReplica {
  const c = commitBoardElements(prev ?? { boardNodes: [], boardTombstones: {} }, els);
  return { boardNodes: c.boardNodes, boardTombstones: c.boardTombstones };
}
const view = (r: BoardReplica) => {
  const els = liveElements(boardNodesToElements(r.boardNodes));
  return Object.fromEntries(els.filter((e) => e.type === "rectangle").map((e) => [e.id, { x: e.x, y: e.y }]));
};

describe("commitBoardElements · explicit delete records", () => {
  it("records a tombstone for every element that disappears and clears it when the element comes back newer", () => {
    const r0 = replicaFrom(boardNodesToElements(SEED));
    const els = boardNodesToElements(r0.boardNodes);
    const cVersion = els.find((e) => e.id === "c")!.version;
    const r1 = replicaFrom(els.filter((e) => e.id !== "c" && e.containerId !== "c"), r0);
    expect(r1.boardTombstones.c).toBeGreaterThan(cVersion);
    // a later commit that brings c back makes it strictly newer than the delete record
    const back = replicaFrom([...boardNodesToElements(r1.boardNodes), ...els.filter((e) => e.id === "c" || e.containerId === "c")], r1);
    expect(back.boardTombstones.c).toBeUndefined();
    const c = boardNodesToElements(back.boardNodes).find((e) => e.id === "c")!;
    expect(c.version).toBeGreaterThan(r1.boardTombstones.c!);
  });
});

describe("mergeBoardReplicas · order-independent convergence", () => {
  const r0 = replicaFrom(boardNodesToElements(SEED));
  const e0 = boardNodesToElements(r0.boardNodes);

  // remote edits A first (older snapshot), local edits B and deletes C afterwards (newer snapshot)
  const remote = replicaFrom(e0.map((e) => (e.id === "a" ? bump(e, { x: 111 }) : e)), r0);
  const local = replicaFrom(
    e0.filter((e) => e.id !== "c" && e.containerId !== "c").map((e) => (e.id === "b" ? bump(e, { y: 222 }) : e)),
    r0,
  );

  it("keeps the older remote's edit to A together with the newer local edit to B and delete of C", () => {
    const m = mergeBoardReplicas(local, remote);
    expect(view(m)).toEqual({ a: { x: 111, y: 0 }, b: { x: 300, y: 222 } });
    expect(m.boardTombstones.c).toBeDefined();
  });

  it("both sides receiving in opposite orders converge to the same board", () => {
    const x = mergeBoardReplicas(mergeBoardReplicas(r0, remote), local);
    const y = mergeBoardReplicas(mergeBoardReplicas(r0, local), remote);
    expect(view(x)).toEqual(view(y));
    expect(view(mergeBoardReplicas(local, remote))).toEqual(view(mergeBoardReplicas(remote, local)));
    expect(x.boardTombstones).toEqual(y.boardTombstones);
    // idempotent: replaying a snapshot changes nothing
    expect(view(mergeBoardReplicas(x, remote))).toEqual(view(x));
  });

  it("a delete never resurrects from a stale snapshot; an edit made after the delete wins", () => {
    const stale = mergeBoardReplicas(local, r0); // r0 still has C
    expect(view(stale).c).toBeUndefined();
    // somebody who saw the delete re-creates C with a newer version → it is back everywhere
    const cEl = e0.filter((e) => e.id === "c" || e.containerId === "c");
    const revived = replicaFrom([...boardNodesToElements(local.boardNodes), ...cEl.map((e) => bump(e, { x: 5 }))], local);
    expect(view(mergeBoardReplicas(stale, revived)).c).toEqual({ x: 5, y: 300 });
    expect(view(mergeBoardReplicas(revived, stale)).c).toEqual({ x: 5, y: 300 });
  });

  it("an arrow whose endpoint was deleted on the other replica is kept in state but never rendered dangling", () => {
    const delB = replicaFrom(e0.filter((e) => e.id !== "b" && e.containerId !== "b"), r0);
    const m = mergeBoardReplicas(remote, delB);
    expect(liveElements(boardNodesToElements(m.boardNodes)).some((e) => e.type === "arrow")).toBe(true);
    const els = renderableBoardElements(liveElements(boardNodesToElements(m.boardNodes)));
    const has = new Set(els.map((e) => e.id));
    for (const e of els) {
      for (const end of [e.startBinding?.elementId, e.endBinding?.elementId]) if (end) expect(has.has(end)).toBe(true);
    }
  });
});

describe("restoreBoardElements · a restored version is newer than everything it replaces", () => {
  it("restored elements (incl. deleted ones) win over the current replica and its peers", () => {
    const r0 = replicaFrom(boardNodesToElements(SEED));
    const e0 = boardNodesToElements(r0.boardNodes);
    // current: A moved twice, C deleted
    const cur = replicaFrom(
      e0.filter((e) => e.id !== "c" && e.containerId !== "c").map((e) => (e.id === "a" ? bump(bump(e, { x: 9 }), { x: 10 }) : e)),
      r0,
    );
    const restored = restoreBoardElements(cur, e0);
    expect(view(restored)).toEqual(view(r0));
    // a peer still holding `cur` does not undo the restore, in either merge order
    expect(view(mergeBoardReplicas(cur, restored))).toEqual(view(r0));
    expect(view(mergeBoardReplicas(restored, cur))).toEqual(view(r0));
    // an element only in the current state is deleted by the restore and stays deleted
    const extra = replicaFrom([...boardNodesToElements(cur.boardNodes), { ...e0.find((e) => e.id === "b")!, id: "z_new" }], cur);
    const r2 = restoreBoardElements(extra, e0);
    expect(view(mergeBoardReplicas(extra, r2)).z_new).toBeUndefined();
  });
});
