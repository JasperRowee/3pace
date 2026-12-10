import { describe, expect, it } from "vitest";
import type { BoardNode } from "../../models.ts";
import {
  BOARD_OPS_LIMITS,
  applyBoardOps,
  boardNodesToElements,
  boardHunkDecider,
  buildGhostProposal,
  containerIds,
  ghostMark,
  liveElements,
  parseBoardOps,
  resolveBoardGhosts,
  type BoardElement,
} from "./index.ts";

const SEED: BoardNode[] = [
  { id: "a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "A", connectToIds: ["b"] },
  { id: "b", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "B" },
  { id: "c", kind: "note", x: 0, y: 300, w: 160, h: 60, label: "C" },
];
const base = () => boardNodesToElements(SEED);
let n = 0;
const ids = () => `t${(n += 1)}`;

const boxes = (els: BoardElement[]) => liveElements(els).filter((e) => containerIds(els).has(e.id));
const overlap = (a: BoardElement, b: BoardElement) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const labelOf = (els: BoardElement[], id: string) => els.find((e) => e.type === "text" && e.containerId === id && !e.isDeleted)?.text;

describe("parseBoardOps", () => {
  it("accepts every op kind and rejects junk / limits", () => {
    const ok = parseBoardOps([
      { op: "add_node", tempId: "x", shape: "diamond", label: "判断" },
      { op: "update_node", id: "a", label: "A2" },
      { op: "move", ids: ["a"], dx: 10, dy: 0 },
      { op: "delete", ids: ["c"] },
      { op: "connect", from: "a", to: "x", label: "是" },
      { op: "disconnect", from: "a", to: "b" },
      { op: "group", ids: ["a", "b"] },
      { op: "ungroup", ids: ["a"] },
      { op: "auto_layout", dir: "TB" },
      { op: "generate", kind: "mindmap", nodes: [{ key: "r", label: "根" }] },
    ]);
    expect(ok.ok).toBe(true);
    expect(parseBoardOps([]).ok).toBe(false);
    expect(parseBoardOps([{ op: "drop_table" }]).ok).toBe(false);
    expect(parseBoardOps([{ op: "add_node", tempId: "x", label: "y".repeat(BOARD_OPS_LIMITS.maxLabel + 1) }]).ok).toBe(false);
    expect(parseBoardOps(Array.from({ length: BOARD_OPS_LIMITS.maxOps + 1 }, () => ({ op: "auto_layout" }))).ok).toBe(false);
  });
});

describe("applyBoardOps", () => {
  it("add / update / move / delete / connect / disconnect", () => {
    const parsed = parseBoardOps([
      { op: "add_node", tempId: "x", shape: "ellipse", label: "新服务", x: 600, y: 0 },
      { op: "connect", from: "b", to: "x", label: "RPC" },
      { op: "update_node", id: "a", label: "A2" },
      { op: "move", ids: ["c"], dx: 40, dy: 5 },
      { op: "disconnect", from: "a", to: "b" },
      { op: "delete", ids: ["c"] },
    ]);
    if (!parsed.ok) throw new Error(parsed.reason);
    const r = applyBoardOps(base(), parsed.ops, { newId: ids });
    if (!r.ok) throw new Error(r.reason);
    const live = liveElements(r.elements);
    const x = live.find((e) => e.type === "ellipse")!;
    expect(labelOf(live, x.id)).toBe("新服务");
    expect(r.tempIds.x).toBe(x.id);
    const rpc = live.find((e) => e.type === "arrow" && e.startBinding?.elementId === "b" && e.endBinding?.elementId === x.id)!;
    expect(rpc).toBeDefined();
    expect(live.find((e) => e.type === "text" && e.containerId === rpc.id)?.text).toBe("RPC");
    expect(labelOf(live, "a")).toBe("A2");
    expect(live.some((e) => e.type === "arrow" && e.startBinding?.elementId === "a" && e.endBinding?.elementId === "b")).toBe(false);
    expect(live.some((e) => e.id === "c" || e.containerId === "c")).toBe(false);
  });

  it("unknown ids fail with BAD_OPS and nothing is applied", () => {
    const parsed = parseBoardOps([{ op: "update_node", id: "nope", label: "x" }]);
    if (!parsed.ok) throw new Error(parsed.reason);
    const r = applyBoardOps(base(), parsed.ops, { newId: ids });
    expect(r).toMatchObject({ ok: false, code: "BAD_OPS" });
  });

  it("group / ungroup set shared groupIds", () => {
    const parsed = parseBoardOps([{ op: "group", ids: ["a", "b"] }]);
    if (!parsed.ok) throw new Error(parsed.reason);
    const r = applyBoardOps(base(), parsed.ops, { newId: ids });
    if (!r.ok) throw new Error(r.reason);
    const a = r.elements.find((e) => e.id === "a")!;
    const b = r.elements.find((e) => e.id === "b")!;
    expect(a.groupIds.length).toBe(1);
    expect(b.groupIds).toEqual(a.groupIds);
  });

  it("auto_layout is deterministic and leaves no overlapping boxes; labels follow their containers", () => {
    const crowded = boardNodesToElements(
      Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, kind: "rect" as const, x: 5, y: 5, w: 160, h: 60, label: `N${i}`, connectToIds: i ? [`n${i - 1}`] : [] })),
    );
    const parsed = parseBoardOps([{ op: "auto_layout", dir: "LR" }]);
    if (!parsed.ok) throw new Error(parsed.reason);
    const r1 = applyBoardOps(crowded, parsed.ops, { newId: ids });
    const r2 = applyBoardOps(crowded, parsed.ops, { newId: ids });
    if (!r1.ok || !r2.ok) throw new Error("layout failed");
    expect(boxes(r1.elements).map((e) => [e.x, e.y])).toEqual(boxes(r2.elements).map((e) => [e.x, e.y]));
    const bx = boxes(r1.elements);
    for (let i = 0; i < bx.length; i += 1) for (let j = i + 1; j < bx.length; j += 1) expect(overlap(bx[i]!, bx[j]!)).toBe(false);
    for (const box of bx) {
      const t = r1.elements.find((e) => e.type === "text" && e.containerId === box.id)!;
      expect(t.x).toBeGreaterThanOrEqual(box.x);
      expect(t.x + t.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    }
  });

  it.each(["architecture", "flowchart", "mindmap"] as const)("generate %s builds the stated topology without overlaps, right of the existing content", (kind) => {
    const parsed = parseBoardOps([
      {
        op: "generate",
        kind,
        nodes: [
          { key: "root", label: "3pace" },
          { key: "srv", label: "Server", parent: "root" },
          { key: "desk", label: "Desktop", parent: "root" },
          { key: "db", label: "SQLite", parent: "srv" },
        ],
        edges: kind === "mindmap" ? [] : [
          { from: "root", to: "srv" },
          { from: "root", to: "desk" },
          { from: "srv", to: "db", label: "WAL" },
        ],
      },
    ]);
    if (!parsed.ok) throw new Error(parsed.reason);
    const r = applyBoardOps(base(), parsed.ops, { newId: ids });
    if (!r.ok) throw new Error(r.reason);
    const created = boxes(r.elements).filter((e) => !["a", "b", "c"].includes(e.id));
    expect(created).toHaveLength(4);
    const byLabel = (l: string) => created.find((e) => labelOf(r.elements, e.id) === l)!;
    const arrows = liveElements(r.elements).filter((e) => e.type === "arrow" && !["a", "b"].includes(e.startBinding?.elementId ?? ""));
    const pairs = arrows.map((a) => [labelOf(r.elements, a.startBinding!.elementId), labelOf(r.elements, a.endBinding!.elementId)].join(">")).sort();
    expect(pairs).toEqual(["3pace>Desktop", "3pace>Server", "Server>SQLite"]);
    const existingRight = Math.max(...boxes(base()).map((e) => e.x + e.width));
    for (const e of created) expect(e.x).toBeGreaterThan(existingRight);
    for (let i = 0; i < created.length; i += 1) for (let j = i + 1; j < created.length; j += 1) expect(overlap(created[i]!, created[j]!)).toBe(false);
    if (kind === "flowchart") expect(byLabel("SQLite").y).toBeGreaterThan(byLabel("3pace").y);
    else expect(byLabel("SQLite").x).toBeGreaterThan(byLabel("3pace").x);
  });
});

describe("ghost proposal · AI changes land in a ghost layer first", () => {
  function propose() {
    const parsed = parseBoardOps([
      { op: "add_node", tempId: "x", label: "缓存", x: 600, y: 0 },
      { op: "connect", from: "b", to: "x" },
      { op: "update_node", id: "a", label: "A2" },
      { op: "delete", ids: ["c"] },
    ]);
    if (!parsed.ok) throw new Error(parsed.reason);
    const before = base();
    const after = applyBoardOps(before, parsed.ops, { newId: ids });
    if (!after.ok) throw new Error(after.reason);
    return { before, ...buildGhostProposal(before, after.elements, "rev_1") };
  }

  it("the base stays untouched; ghosts are separate marked elements; one hunk per node unit (node + its edges)", () => {
    const { before, ghosts, hunks } = propose();
    expect(ghosts.every((g) => ghostMark(g))).toBe(true);
    expect(ghosts.every((g) => !before.some((b) => b.id === g.id))).toBe(true);
    expect(hunks.map((h) => h.op).sort()).toEqual(["delete", "insert", "replace"]);
    expect(hunks.every((h) => h.anchor.kind === "nodes" && h.status === "pending" && h.id.startsWith("rev_1:"))).toBe(true);
    const insert = hunks.find((h) => h.op === "insert")!;
    // the new node, its label and the arrow into it are one unit
    const unit = ghosts.filter((g) => ghostMark(g)!.hunkId === insert.id);
    expect(unit.map((g) => g.type).sort()).toEqual(["arrow", "rectangle", "text"]);
    expect(insert.after).toContain("缓存");
    const update = hunks.find((h) => h.op === "replace")!;
    expect(update.before).toContain('"A"');
    expect(update.after).toContain('"A2"');
  });

  it("accept-all equals applying the ops; reject-all equals the base; mixed decisions are independent", () => {
    const { before, ghosts, hunks } = propose();
    const scene = [...before, ...ghosts];
    const accepted = liveElements(resolveBoardGhosts(scene, () => "accepted"));
    expect(accepted.some((e) => ghostMark(e))).toBe(false);
    expect(labelOf(accepted, "a")).toBe("A2");
    expect(accepted.some((e) => e.id === "c")).toBe(false);
    expect(accepted.some((e) => e.type === "rectangle" && labelOf(accepted, e.id) === "缓存")).toBe(true);

    const rejected = liveElements(resolveBoardGhosts(scene, () => "rejected"));
    expect(rejected.map((e) => e.id).sort()).toEqual(liveElements(before).map((e) => e.id).sort());
    expect(labelOf(rejected, "a")).toBe("A");

    const insertId = hunks.find((h) => h.op === "insert")!.id;
    const mixed = liveElements(resolveBoardGhosts(scene, (h) => (h === insertId ? "accepted" : "rejected")));
    expect(mixed.some((e) => e.type === "rectangle" && labelOf(mixed, e.id) === "缓存")).toBe(true);
    expect(labelOf(mixed, "a")).toBe("A");
    expect(mixed.some((e) => e.id === "c")).toBe(true);

    const pending = resolveBoardGhosts(scene, () => "pending");
    expect(pending.filter((e) => ghostMark(e))).toHaveLength(ghosts.length);
  });

  it("an update whose target moved on since the proposal is stale and never overwrites the user's edit", () => {
    const { before, ghosts, hunks } = propose();
    const replaceId = hunks.find((h) => h.op === "replace")!.id;
    const edited = before.map((e) => (e.type === "text" && e.containerId === "a" ? { ...e, text: "用户改的", version: e.version + 1 } : e));
    const stale: string[] = [];
    const out = liveElements(resolveBoardGhosts([...edited, ...ghosts], (h) => (h === replaceId ? "accepted" : "pending"), { onStale: (h) => stale.push(h) }));
    expect(stale).toEqual([replaceId]);
    expect(labelOf(out, "a")).toBe("用户改的");
  });
});

describe("boardHunkDecider · review-level decisions settle pending hunks", () => {
  const h = (id: string, status: "pending" | "accepted" | "rejected") => ({ id, status });
  it("hunk status wins; a whole-review accept / revert settles the still-pending hunks; other kinds are ignored", () => {
    const decide = boardHunkDecider([
      { kind: "board", status: "partial", hunks: [h("r1:0", "accepted"), h("r1:1", "pending")] },
      { kind: "board", status: "reverted", hunks: [h("r2:0", "pending"), h("r2:1", "accepted")] },
      { kind: "board", status: "accepted", hunks: [h("r3:0", "pending")] },
      { kind: "doc", status: "accepted", hunks: [h("d:0", "pending")] },
    ]);
    expect(decide("r1:0")).toBe("accepted");
    expect(decide("r1:1")).toBe("pending");
    expect(decide("r2:0")).toBe("rejected");
    expect(decide("r2:1")).toBe("accepted");
    expect(decide("r3:0")).toBe("accepted");
    expect(decide("d:0")).toBeUndefined();
    expect(decide("peer:0")).toBeUndefined();
  });
});
