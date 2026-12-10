import { describe, expect, it } from "vitest";
import type { InlineDiffHunkStatus } from "../contracts.ts";
import type { BoardNode } from "../../models.ts";
import {
  renderableBoardElements,
  applyBoardOps,
  boardNodesToElements,
  buildGhostProposal,
  ghostMark,
  liveElements,
  mergeClientBoardScene,
  mergePeerBoardNodes,
  mergePeerBoardScene,
  elementsToBoardNodes,
  parseBoardOps,
  resolveBoardGhosts,
  sanitizeBoardScene,
  type BoardElement,
} from "./index.ts";

/**
 * Astra REJECT round 1 · regressions for the ghost layer (cross-hunk endpoints, several pending proposals on one
 * node) and for concurrent board writes (element-version merge instead of whole-array overwrite).
 */
const SEED: BoardNode[] = [
  { id: "a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "A", connectToIds: ["b"] },
  { id: "b", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "B" },
  { id: "c", kind: "note", x: 0, y: 300, w: 160, h: 60, label: "C" },
];
const base = () => boardNodesToElements(SEED);
let n = 0;
const ids = () => `t${(n += 1)}`;
const labelOf = (els: BoardElement[], id: string) => els.find((e) => e.type === "text" && e.containerId === id && !e.isDeleted)?.text;

function propose(before: BoardElement[], ops: unknown[], reviewId: string) {
  const parsed = parseBoardOps(ops);
  if (!parsed.ok) throw new Error(parsed.reason);
  const after = applyBoardOps(before, parsed.ops, { newId: ids });
  if (!after.ok) throw new Error(after.reason);
  return buildGhostProposal(before, after.elements, reviewId);
}

/** Every reference in the scene points at an element that exists (no dangling edges / labels / bounds). */
function danglingRefs(els: readonly BoardElement[]): string[] {
  const live = liveElements([...els]);
  const has = new Set(live.map((e) => e.id));
  const bad: string[] = [];
  for (const e of live) {
    for (const end of [e.startBinding?.elementId, e.endBinding?.elementId]) if (end && !has.has(end)) bad.push(`${e.id}→${end}`);
    if (e.containerId && !has.has(e.containerId)) bad.push(`${e.id}∈${e.containerId}`);
    for (const b of e.boundElements ?? []) if (!has.has(b.id)) bad.push(`${e.id}∋${b.id}`);
    // a live (landed) element never points into the ghost layer
    if (!ghostMark(e)) {
      for (const end of [e.startBinding?.elementId, e.endBinding?.elementId]) {
        const t = live.find((x) => x.id === end);
        if (t && ghostMark(t)) bad.push(`${e.id}⇢ghost ${t.id}`);
      }
    }
  }
  return bad;
}

describe("ghost layer · cross-hunk edge endpoints", () => {
  const twoNewNodesAndAnEdge = () => {
    const before = base();
    const { ghosts, hunks } = propose(
      before,
      [
        { op: "add_node", tempId: "x", label: "X", x: 600, y: 0 },
        { op: "add_node", tempId: "y", label: "Y", x: 900, y: 0 },
        { op: "connect", from: "x", to: "y" },
      ],
      "rev_x",
    );
    const hunkOfLabel = (label: string) => {
      const box = ghosts.find((g) => g.type === "rectangle" && labelOf(ghosts, g.id) === label)!;
      return ghostMark(box)!.hunkId;
    };
    return { before, ghosts, hunks, hx: hunkOfLabel("X"), hy: hunkOfLabel("Y") };
  };

  it("accepting the hunk that holds the edge and rejecting its source never leaves a dangling arrow", () => {
    const { before, ghosts, hunks, hx, hy } = twoNewNodesAndAnEdge();
    expect(hunks).toHaveLength(2);
    for (const [ax, ay] of [
      ["rejected", "accepted"],
      ["accepted", "rejected"],
    ] as const) {
      const out = resolveBoardGhosts([...before, ...ghosts], (h) => (h === hx ? ax : h === hy ? ay : undefined));
      expect(danglingRefs(out), `${ax}/${ay}`).toEqual([]);
      expect(sanitizeBoardScene(out, { mode: "strict", allowGhost: true }).ok).toBe(true);
    }
  });

  it("landing an edge lands the pending node it depends on (atomic), reported through onApplied", () => {
    const { before, ghosts, hx, hy } = twoNewNodesAndAnEdge();
    const holder = ghosts.find((g) => g.type === "arrow")!;
    const edgeHunk = ghostMark(holder)!.hunkId;
    const other = edgeHunk === hx ? hy : hx;
    const applied: string[] = [];
    const out = resolveBoardGhosts([...before, ...ghosts], (h) => (h === edgeHunk ? "accepted" : "pending"), { onApplied: (h) => applied.push(h) });
    expect(applied.sort()).toEqual([edgeHunk, other].sort());
    expect(out.some((e) => ghostMark(e))).toBe(false);
    expect(out.some((e) => e.id === holder.id && !ghostMark(e))).toBe(true);
    expect(danglingRefs(out)).toEqual([]);
  });

  it("every decision combination over a mixed proposal keeps all references valid", () => {
    const before = base();
    const { ghosts, hunks } = propose(
      before,
      [
        { op: "add_node", tempId: "p", label: "P", x: 600, y: 0 },
        { op: "add_node", tempId: "q", label: "Q", x: 900, y: 0 },
        { op: "add_node", tempId: "r", label: "R", x: 1200, y: 0 },
        { op: "connect", from: "p", to: "q" },
        { op: "connect", from: "q", to: "r" },
        { op: "connect", from: "c", to: "p" },
        { op: "update_node", id: "a", label: "A2" },
        { op: "delete", ids: ["b"] },
      ],
      "rev_mix",
    );
    const states: InlineDiffHunkStatus[] = ["pending", "accepted", "rejected"];
    const total = 3 ** hunks.length;
    for (let k = 0; k < total; k += 1) {
      const decisions = new Map<string, InlineDiffHunkStatus>();
      let rest = k;
      for (const h of hunks) {
        decisions.set(h.id, states[rest % 3]!);
        rest = Math.floor(rest / 3);
      }
      const out = resolveBoardGhosts([...before, ...ghosts], (h) => decisions.get(h));
      expect(danglingRefs(out), JSON.stringify([...decisions])).toEqual([]);
    }
  });
});

describe("ghost layer · several pending proposals on the same node", () => {
  it("ghost ids are unique per proposal, so two updates of one node coexist and are decided one by one", () => {
    const before = base();
    const p1 = propose(before, [{ op: "update_node", id: "a", label: "A-1" }], "rev_one");
    const p2 = propose(before, [{ op: "update_node", id: "a", label: "A-2" }, { op: "delete", ids: ["c"] }], "rev_two");
    const p3 = propose(before, [{ op: "delete", ids: ["c"] }], "rev_three");
    const scene = [...before, ...p1.ghosts, ...p2.ghosts, ...p3.ghosts];
    const allIds = scene.map((e) => e.id);
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(sanitizeBoardScene(scene, { mode: "strict", allowGhost: true }).ok).toBe(true);

    // land the second proposal's update; the first one is then stale (its target moved on)
    const h2 = p2.hunks.find((h) => h.op === "replace")!.id;
    const h1 = p1.hunks[0]!.id;
    const stale: string[] = [];
    const landed = resolveBoardGhosts(scene, (h) => (h === h2 ? "accepted" : "pending"));
    expect(labelOf(landed, "a")).toBe("A-2");
    const after1 = resolveBoardGhosts(landed, (h) => (h === h1 ? "accepted" : "pending"), { onStale: (h) => stale.push(h) });
    expect(stale).toEqual([h1]);
    expect(labelOf(after1, "a")).toBe("A-2");

    // or the other way round: reject one, land the other
    const other = resolveBoardGhosts(scene, (h) => (h === h1 ? "accepted" : h === h2 ? "rejected" : "pending"));
    expect(labelOf(other, "a")).toBe("A-1");
    expect(danglingRefs(other)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* concurrent writes                                                   */
/* ------------------------------------------------------------------ */

const bump = (e: BoardElement, patch: Partial<BoardElement>): BoardElement => ({ ...e, ...patch, version: e.version + 1, versionNonce: e.versionNonce + 7 });
const versions = (els: readonly BoardElement[]) => Object.fromEntries(els.map((e) => [e.id, e.version]));
const annotation = (id: string): BoardElement => ({
  ...boardNodesToElements([{ id, kind: "rect", x: 900, y: 900, w: 10, h: 10, label: "" }])[0]!,
  type: "freedraw",
  points: [
    [0, 0],
    [10, 10],
  ],
  customData: { by: "u_phone" },
});

describe("mergeClientBoardScene · element-version three-way merge", () => {
  it("a desktop save made before a mobile annotation keeps both: the edit lands, the annotation survives", () => {
    const server0 = base();
    const desktopBase = versions(server0);
    const server1 = [...server0, annotation("ann_1")]; // phone annotated meanwhile
    const desktop = server0.map((e) => (e.id === "a" ? bump(e, { x: 40 }) : e));
    const merged = mergeClientBoardScene(server1, desktop, desktopBase);
    expect(merged.find((e) => e.id === "a")!.x).toBe(40);
    expect(merged.some((e) => e.id === "ann_1")).toBe(true);
  });

  it("a delete by the client wins only over an element nobody touched since its base", () => {
    const server0 = base();
    const b0 = versions(server0);
    // client removed c (and nothing else)
    const client = server0.filter((e) => e.id !== "c" && e.containerId !== "c");
    expect(mergeClientBoardScene(server0, client, b0).some((e) => e.id === "c")).toBe(false);
    // …but someone edited c on the server after the client's base: the edit wins over the delete
    const server1 = server0.map((e) => (e.id === "c" ? bump(e, { y: 360 }) : e));
    const kept = mergeClientBoardScene(server1, client, b0);
    expect(kept.find((e) => e.id === "c")?.y).toBe(360);
  });

  it("an element deleted on the server is not resurrected by a stale client copy, unless the client edited it", () => {
    const server0 = base();
    const b0 = versions(server0);
    const server1 = server0.filter((e) => e.id !== "b"); // deleted elsewhere
    const staleClient = server0.map((e) => (e.id === "a" ? bump(e, { x: 5 }) : e));
    const merged = mergeClientBoardScene(server1, staleClient, b0);
    expect(merged.some((e) => e.id === "b")).toBe(false);
    expect(merged.find((e) => e.id === "a")!.x).toBe(5);
    const editedClient = server0.map((e) => (e.id === "b" ? bump(e, { x: 333 }) : e));
    expect(mergeClientBoardScene(server1, editedClient, b0).find((e) => e.id === "b")?.x).toBe(333);
  });

  it("both sides edited one element: the higher version wins (ties broken deterministically)", () => {
    const server0 = base();
    const b0 = versions(server0);
    const a = server0.find((e) => e.id === "a")!;
    const server1 = server0.map((e) => (e.id === "a" ? bump(bump(e, { x: 1 }), { x: 2 }) : e));
    const client = server0.map((e) => (e.id === "a" ? bump(e, { x: 9 }) : e));
    expect(mergeClientBoardScene(server1, client, b0).find((e) => e.id === "a")!.x).toBe(2);
    const tieS = server0.map((e) => (e.id === "a" ? { ...bump(e, { x: 1 }), versionNonce: 10 } : e));
    const tieC = server0.map((e) => (e.id === "a" ? { ...bump(e, { x: 9 }), versionNonce: 3 } : e));
    const t1 = mergeClientBoardScene(tieS, tieC, b0).find((e) => e.id === "a")!.x;
    const t2 = mergeClientBoardScene(tieC, tieS, b0).find((e) => e.id === "a")!.x;
    expect(t1).toBe(t2);
    void a;
  });

  it("an arrow whose endpoint was deleted elsewhere stays in the merged state but is never rendered dangling", () => {
    const server0 = base();
    const b0 = versions(server0);
    const server1 = server0.filter((e) => e.id !== "b" && e.containerId !== "b");
    const client = server0.map((e) => (e.type === "arrow" ? bump(e, { strokeStyle: "dashed" }) : e));
    const merged = mergeClientBoardScene(server1, client, b0);
    expect(merged.some((e) => e.type === "arrow")).toBe(true); // dependency kept (round 3 · convergence)
    expect(danglingRefs(renderableBoardElements(merged))).toEqual([]);
  });

  it("without a base (old client) the client array is authoritative, as before", () => {
    const server0 = base();
    const client = server0.filter((e) => e.id !== "c" && e.containerId !== "c");
    const merged = mergeClientBoardScene([...server0, annotation("ann_2")], client, null);
    expect(merged.map((e) => e.id).sort()).toEqual(client.map((e) => e.id).sort());
  });
});

describe("mergePeerBoardScene · P2P inbound merge by element version", () => {
  it("keeps local edits made after the peer's snapshot and takes the peer's newer elements", () => {
    const t0 = 1_000;
    const local0 = base().map((e) => ({ ...e, updated: t0 }));
    const peerAt = t0 + 100;
    const peer = [...local0.map((e) => (e.id === "b" ? { ...bump(e, { x: 777 }), updated: peerAt } : e)), { ...annotation("ann_p"), updated: peerAt }];
    const local = [...local0.map((e) => (e.id === "a" ? { ...bump(e, { x: 55 }), updated: peerAt + 50 } : e)), { ...annotation("ann_l"), updated: peerAt + 60 }];
    const merged = mergePeerBoardScene(local, peer, peerAt);
    expect(merged.find((e) => e.id === "a")!.x).toBe(55);
    expect(merged.find((e) => e.id === "b")!.x).toBe(777);
    expect(merged.some((e) => e.id === "ann_p")).toBe(true);
    expect(merged.some((e) => e.id === "ann_l")).toBe(true);
    expect(danglingRefs(merged)).toEqual([]);
  });

  it("an element the peer deleted disappears unless it was edited locally after the peer's snapshot", () => {
    const t0 = 1_000;
    const local = base().map((e) => ({ ...e, updated: t0 }));
    const peer = local.filter((e) => e.id !== "c" && e.containerId !== "c");
    expect(mergePeerBoardScene(local, peer, t0 + 10).some((e) => e.id === "c")).toBe(false);
    const edited = local.map((e) => (e.id === "c" ? { ...bump(e, { y: 1 }), updated: t0 + 20 } : e));
    expect(mergePeerBoardScene(edited, peer, t0 + 10).some((e) => e.id === "c")).toBe(true);
  });
});

describe("mergePeerBoardNodes · carrier form used by P2P / cloud inbound", () => {
  it("merges carriers by element version, keeps local server-owned ghosts and ignores peer ghosts", () => {
    const t0 = 1_000;
    const local0 = base().map((e) => ({ ...e, updated: t0 }));
    const { ghosts } = propose(local0, [{ op: "add_node", tempId: "g", label: "G", x: 600, y: 0 }], "rev_local");
    const peerGhost = { ...structuredClone(ghosts[0]!), id: "peer_ghost", customData: { ghost: { reviewId: "rev_peer", hunkId: "rev_peer:0", op: "add" as const } } };
    const local = [...local0.map((e) => (e.id === "a" ? { ...bump(e, { x: 11 }), updated: t0 + 50 } : e)), ...ghosts];
    const peer = [...local0.map((e) => (e.id === "b" ? { ...bump(e, { x: 22 }), updated: t0 + 10 } : e)), peerGhost];
    const merged = boardNodesToElements(mergePeerBoardNodes(elementsToBoardNodes(local), elementsToBoardNodes(peer), t0 + 20));
    expect(merged.find((e) => e.id === "a")!.x).toBe(11);
    expect(merged.find((e) => e.id === "b")!.x).toBe(22);
    expect(merged.filter((e) => ghostMark(e)).map((e) => e.id).sort()).toEqual(ghosts.map((g) => g.id).sort());
    expect(merged.some((e) => e.id === "peer_ghost")).toBe(false);
    expect(danglingRefs(merged)).toEqual([]);
  });

  it("unsafe peer elements are dropped by the shared sanitizer", () => {
    const local = elementsToBoardNodes(base());
    const evil = [...local, { id: "x_evil", kind: "rect" as const, x: 0, y: 0, w: 1, h: 1, label: "", el: { ...base()[0]!, id: "x_evil", type: "embeddable", link: "javascript:alert(1)" } as unknown as BoardElement }];
    const merged = boardNodesToElements(mergePeerBoardNodes(local, evil, Date.now()));
    expect(merged.some((e) => e.id === "x_evil")).toBe(false);
  });
});
