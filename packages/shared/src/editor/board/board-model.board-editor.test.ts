import { describe, expect, it } from "vitest";
import type { BoardNode } from "../../models.ts";
import {
  BOARD_LIMITS,
  boardNodesToElements,
  elementsToBoardNodes,
  liveElements,
  sanitizeBoardScene,
  serializeBoardTopology,
  type BoardElement,
} from "./index.ts";

/** The seeded architecture board (server seed-assets) + every legacy shape. */
const SEED: BoardNode[] = [
  { id: "n_client", kind: "pill", x: 40, y: 60, w: 180, h: 64, label: "客户端", sublabel: "Desktop / Mobile", connectToIds: ["n_gw"] },
  { id: "n_gw", kind: "rect", x: 300, y: 60, w: 200, h: 80, label: "API 网关", connectToIds: ["n_svc", "n_auth"] },
  { id: "n_svc", kind: "rect", x: 580, y: 20, w: 200, h: 80, label: "业务服务", connectToIds: ["n_db"] },
  { id: "n_auth", kind: "rect", x: 580, y: 160, w: 200, h: 80, label: "鉴权" },
  { id: "n_db", kind: "note", x: 860, y: 20, w: 180, h: 90, label: "SQLite WAL", sublabel: "单一事实源", connectToIds: [] },
];

const norm = (nodes: BoardNode[]) =>
  nodes
    .filter((n) => ["rect", "pill", "note"].includes(n.kind))
    .map(({ el: _el, ...n }) => ({ ...n, sublabel: n.sublabel ?? undefined, connectToIds: [...(n.connectToIds ?? [])].sort() }))
    .sort((a, b) => a.id.localeCompare(b.id));

describe("legacy boardNodes ⇄ canvas elements (lossless migration)", () => {
  it("migrates every legacy node to a container + bound label and every connectToIds entry to a bound arrow", () => {
    const els = boardNodesToElements(SEED);
    const containers = els.filter((e) => e.type === "rectangle");
    expect(containers.map((e) => e.id).sort()).toEqual(SEED.map((n) => n.id).sort());
    const arrows = els.filter((e) => e.type === "arrow");
    expect(arrows).toHaveLength(4);
    for (const a of arrows) {
      expect(a.startBinding?.elementId).toBeTruthy();
      expect(a.endBinding?.elementId).toBeTruthy();
      const src = els.find((e) => e.id === a.startBinding!.elementId)!;
      expect(src.boundElements?.some((b) => b.id === a.id && b.type === "arrow")).toBe(true);
    }
    const gwLabel = els.find((e) => e.type === "text" && e.containerId === "n_gw");
    expect(gwLabel?.text).toBe("API 网关");
    const client = els.find((e) => e.id === "n_client")!;
    expect(client.customData?.legacy).toEqual({ kind: "pill", sublabel: "Desktop / Mobile" });
    expect(client.roundness).not.toBeNull();
    expect(els.find((e) => e.type === "text" && e.containerId === "n_client")?.text).toBe("客户端\nDesktop / Mobile");
  });

  it("round-trips the seed board exactly (legacy → canvas → legacy)", () => {
    const back = elementsToBoardNodes(boardNodesToElements(SEED));
    expect(norm(back)).toEqual(norm(SEED));
  });

  it("round-trips 300 random legacy boards", () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let run = 0; run < 300; run += 1) {
      const n = 1 + Math.floor(rnd() * 12);
      const ids = Array.from({ length: n }, (_, i) => `node_${run}_${i}`);
      const nodes: BoardNode[] = ids.map((id) => ({
        id,
        kind: (["rect", "pill", "note"] as const)[Math.floor(rnd() * 3)]!,
        x: Math.round(rnd() * 2000),
        y: Math.round(rnd() * 2000),
        w: 80 + Math.round(rnd() * 200),
        h: 40 + Math.round(rnd() * 120),
        label: `节点 ${Math.floor(rnd() * 1000)}`,
        ...(rnd() < 0.4 ? { sublabel: `说明 ${Math.floor(rnd() * 100)}` } : {}),
        connectToIds: ids.filter((other) => other !== id && rnd() < 0.2),
      }));
      expect(norm(elementsToBoardNodes(boardNodesToElements(nodes)))).toEqual(norm(nodes));
    }
  });

  it("every element rides on a boardNodes carrier (versioned / synced with the doc) and re-hydrates identically", () => {
    const els = boardNodesToElements(SEED);
    const carriers = elementsToBoardNodes(els);
    expect(carriers.every((n) => n.el)).toBe(true);
    // arrows / bound labels are invisible to old clients (zero-size, no label) — topology lives in connectToIds
    for (const c of carriers.filter((n) => n.kind === "edge" || (n.kind === "text" && n.el?.containerId))) {
      expect([c.w, c.h, c.label]).toEqual([0, 0, ""]);
    }
    expect(boardNodesToElements(carriers)).toEqual(els);
  });

  it("an old client's edits on the legacy fields win: moved / relabelled / new / unlinked nodes", () => {
    const carriers = elementsToBoardNodes(boardNodesToElements(SEED));
    const gw = carriers.find((n) => n.id === "n_gw")!;
    gw.x = 333;
    gw.label = "网关 v2";
    gw.connectToIds = ["n_svc"]; // unlinked n_auth
    carriers.push({ id: "n_new", kind: "rect", x: 10, y: 400, w: 160, h: 60, label: "旧端新增", connectToIds: ["n_db"] });
    const els = boardNodesToElements(carriers);
    expect(els.find((e) => e.id === "n_gw")!.x).toBe(333);
    expect(els.find((e) => e.type === "text" && e.containerId === "n_gw")!.text).toBe("网关 v2");
    const arrowsFromGw = els.filter((e) => e.type === "arrow" && e.startBinding?.elementId === "n_gw" && !e.isDeleted);
    expect(arrowsFromGw.map((a) => a.endBinding?.elementId)).toEqual(["n_svc"]);
    expect(els.some((e) => e.type === "arrow" && e.startBinding?.elementId === "n_new" && e.endBinding?.elementId === "n_db")).toBe(true);
    expect(norm(elementsToBoardNodes(els)).find((n) => n.id === "n_new")?.connectToIds).toEqual(["n_db"]);
  });

  it("deleted canvas elements are not persisted", () => {
    const els = boardNodesToElements(SEED).map((e) => (e.id === "n_auth" ? { ...e, isDeleted: true } : e));
    expect(elementsToBoardNodes(els).some((n) => n.id === "n_auth")).toBe(false);
    expect(liveElements(els).some((e) => e.id === "n_auth")).toBe(false);
  });
});

describe("sanitizeBoardScene · server-side guard for every board write", () => {
  const ok = () => boardNodesToElements(SEED);
  const strict = (els: unknown) => sanitizeBoardScene(els, { mode: "strict" });

  it("accepts a well-formed scene unchanged", () => {
    const r = strict(ok());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.elements).toEqual(ok());
  });

  it.each([
    ["embeddable", { type: "embeddable" }],
    ["iframe", { type: "iframe" }],
    ["magicframe", { type: "magicframe" }],
    ["image (no binary store)", { type: "image" }],
    ["javascript: link", { link: "javascript:alert(1)" }],
    ["file: link", { link: "file:///etc/passwd" }],
    ["NaN coordinate", { x: Number.NaN }],
    ["huge coordinate", { y: 1e9 }],
    ["bad id", { id: "../../x" }],
    ["unknown customData key", { customData: { evil: 1 } }],
    ["forged ghost", { customData: { ghost: { reviewId: "r", hunkId: "r:0", op: "add" } } }],
  ])("strict mode rejects %s", (_name, patch) => {
    const els = ok();
    els[0] = { ...els[0]!, ...(patch as Partial<BoardElement>) };
    const r = strict(els);
    expect(r.ok).toBe(false);
  });

  it("rejects oversize scenes, duplicate ids and non-arrays", () => {
    expect(strict({}).ok).toBe(false);
    const big = Array.from({ length: BOARD_LIMITS.maxElements + 1 }, (_, i) => ({ ...ok()[0]!, id: `e${i}`, boundElements: null }));
    expect(strict(big).ok).toBe(false);
    const dup = ok();
    dup.push({ ...dup[0]! });
    expect(strict(dup).ok).toBe(false);
    const longText = ok().map((e) => (e.type === "text" ? { ...e, text: "x".repeat(BOARD_LIMITS.maxTextLength + 1) } : e));
    expect(strict(longText).ok).toBe(false);
  });

  it("lenient mode (P2P / load) drops unsafe elements and links instead of failing; strips unknown fields", () => {
    const els: unknown[] = [...ok(), { ...ok()[0]!, id: "emb", type: "embeddable" }, { ...ok()[1]!, id: "lnk", link: "javascript:x", evil: "<script>" }];
    const r = sanitizeBoardScene(els, { mode: "lenient" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.elements.some((e) => e.id === "emb")).toBe(false);
    const lnk = r.elements.find((e) => e.id === "lnk")!;
    expect(lnk.link).toBeNull();
    expect("evil" in lnk).toBe(false);
  });

  it("allows server-authored ghosts only when asked to", () => {
    const els = ok();
    els[0] = { ...els[0]!, customData: { ghost: { reviewId: "rev_1", hunkId: "rev_1:0", op: "add" } } };
    expect(sanitizeBoardScene(els, { mode: "strict", allowGhost: true }).ok).toBe(true);
  });
});

describe("serializeBoardTopology · capsule / bot context", () => {
  const els = boardNodesToElements(SEED);

  it("lists selected nodes with geometry and the edges among them", () => {
    const t = serializeBoardTopology(els, { nodeIds: ["n_gw", "n_svc"] });
    expect(t).toContain("[board] 2 个节点");
    expect(t).toContain('#n_gw rect "API 网关" @300,60 200×80');
    expect(t).toMatch(/#\S+ n_gw -> n_svc/);
  });

  it("never leaks unselected nodes' labels", () => {
    const t = serializeBoardTopology(els, { nodeIds: ["n_gw"] });
    expect(t).not.toContain("业务服务");
    expect(t).not.toContain("鉴权");
    expect(t).toContain("(选区外)");
  });

  it("whole board when no selection; truncated to the budget", () => {
    expect(serializeBoardTopology(els)).toContain("[board] 5 个节点 · 4 条连线");
    const many = boardNodesToElements(
      Array.from({ length: 400 }, (_, i) => ({ id: `n${i}`, kind: "rect" as const, x: i, y: i, w: 100, h: 50, label: `很长的节点标题 ${i}` })),
    );
    const t = serializeBoardTopology(many, { max: 4000 });
    expect(t.length).toBeLessThanOrEqual(4000);
    expect(t).toContain("已截断");
  });
});
