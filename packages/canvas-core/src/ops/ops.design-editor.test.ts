import { describe, expect, it } from "vitest";
import { DESIGN_LIMITS } from "../model/limits.ts";
import { childrenOf } from "../model/tree.ts";
import { checkScene } from "../model/validate.ts";
import type { DesignScene } from "../model/types.ts";
import { serializeScene } from "../serialize/canonical.ts";
import { asset, node, page, rng, sampleScene, scene } from "../testing/fixtures.ts";
import { applyDesignOps, type DesignOp } from "./apply.ts";
import { diffScenes, invertOps } from "./invert.ts";
import { parseDesignOps } from "./schema.ts";

const run = (s: DesignScene, ops: DesignOp[]) => {
  const r = applyDesignOps(s, ops);
  if (!r.ok) throw new Error(`${r.code}: ${r.reason}`);
  return r;
};

describe("parseDesignOps · request shape", () => {
  it("accepts a bounded array of known ops", () => {
    const r = parseDesignOps([{ op: "set_props", id: "nd_rect", props: { x: 1 } }]);
    expect(r.ok).toBe(true);
  });
  it("rejects empty, oversized, unknown and malformed ops", () => {
    const bad: unknown[] = [
      [],
      "nope",
      [{ op: "explode", id: "nd_a" }],
      [{ op: "set_props", id: "nd_a" }],
      [{ op: "set_props", id: "nd_a", props: { id: "nd_other" } }],
      [{ op: "set_props", id: "nd_a", props: { parentId: "nd_other" } }],
      [{ op: "delete_node" }],
      Array.from({ length: DESIGN_LIMITS.maxOps + 1 }, () => ({ op: "delete_node", id: "nd_a" })),
      [{ op: "set_props", id: "nd_a", props: { name: "x".repeat(DESIGN_LIMITS.maxOpBytes) } }],
    ];
    for (const raw of bad) {
      const r = parseDesignOps(raw);
      expect(r.ok, JSON.stringify(raw).slice(0, 80)).toBe(false);
      if (!r.ok) expect(r.code).toBe("BAD_OPS");
    }
  });
});

describe("applyDesignOps · atomic structured edits", () => {
  it("create_node appends on top by default and validates the node", () => {
    const s = sampleScene();
    const r = run(s, [{ op: "create_node", node: { id: "nd_new", type: "rect", parentId: "nd_frame", x: 5, y: 5, w: 10, h: 10, fills: [{ type: "solid", color: "#111111", alpha: 1 }] } }]);
    const kids = childrenOf(r.scene, "nd_frame").map((n) => n.id);
    expect(kids.at(-1)).toBe("nd_new");
    expect(r.touched).toEqual(["nd_new"]);
    // the input scene is never mutated
    expect(s.nodes.has("nd_new")).toBe(false);
  });

  it("set_props merges whitelisted props; null removes optional ones; four independent corner radii", () => {
    const s = sampleScene();
    const r1 = run(s, [{ op: "set_props", id: "nd_rect", props: { radius: [0, 4, 12, 24], stroke: { color: "#222222", width: 2 }, shadow: { color: "#000000", alpha: 0.2, x: 0, y: 4, blur: 10 } } }]);
    expect(r1.scene.nodes.get("nd_rect")).toMatchObject({ radius: [0, 4, 12, 24], stroke: { color: "#222222", width: 2, alpha: 1 } });
    const r2 = run(r1.scene, [{ op: "set_props", id: "nd_rect", props: { stroke: null } }]);
    expect(r2.scene.nodes.get("nd_rect")).not.toHaveProperty("stroke");
    expect(r2.scene.nodes.get("nd_rect")).toHaveProperty("shadow");
  });

  it("move reparents and orders; a move under its own descendant is a CYCLE", () => {
    const s = sampleScene();
    const r = run(s, [{ op: "move", id: "nd_rect", parentId: "nd_group", beforeId: "nd_ell" }]);
    expect(childrenOf(r.scene, "nd_group").map((n) => n.id)).toEqual(["nd_rect", "nd_ell"]);
    const bad = applyDesignOps(s, [{ op: "move", id: "nd_group", parentId: "nd_ell" }]);
    expect(bad.ok).toBe(false);
    const cyc = applyDesignOps(scene([node("frame", "nd_a", "pg_1", "V"), node("group", "nd_b", "nd_a", "V")]), [{ op: "move", id: "nd_a", parentId: "nd_b" }]);
    expect(cyc).toMatchObject({ ok: false, code: "CYCLE" });
  });

  it("delete_node removes the subtree, mosaics of a deleted image and the parent's mask reference", () => {
    const s = scene(
      [
        node("frame", "nd_f", "pg_1", "V", { maskId: "nd_mask" }),
        node("ellipse", "nd_mask", "nd_f", "V"),
        node("image", "nd_img", "nd_f", "k"),
        node("mosaic", "nd_m", "nd_f", "r", { targetId: "nd_img" }),
      ],
      [page()],
      [asset()],
    );
    const r = run(s, [{ op: "delete_node", id: "nd_img" }, { op: "delete_node", id: "nd_mask" }]);
    expect([...r.scene.nodes.keys()]).toEqual(["nd_f"]);
    expect(r.scene.nodes.get("nd_f")).not.toHaveProperty("maskId");
    expect(checkScene(r.scene)).toEqual({ ok: true });
    const r2 = run(sampleScene(), [{ op: "delete_node", id: "nd_frame" }]);
    expect(r2.scene.nodes.size).toBe(0);
  });

  it("create_frame_from_selection wraps siblings into a frame at their bounds, keeping their page position", () => {
    const s = sampleScene();
    const r = run(s, [{ op: "create_frame_from_selection", ids: ["nd_rect", "nd_text"], id: "nd_wrap", name: "Card" }]);
    const wrap = r.scene.nodes.get("nd_wrap")!;
    expect(wrap).toMatchObject({ type: "frame", parentId: "nd_frame", name: "Card", x: 40, y: 40 });
    expect(r.scene.nodes.get("nd_rect")).toMatchObject({ parentId: "nd_wrap", x: 0, y: 0 });
    expect(r.scene.nodes.get("nd_text")).toMatchObject({ parentId: "nd_wrap", x: 0, y: 160 });
    expect(applyDesignOps(s, [{ op: "create_frame_from_selection", ids: ["nd_rect", "nd_ell"], id: "nd_w2" }]).ok).toBe(false);
  });

  it("duplicate copies a subtree with fresh ids, remapped internal refs and an offset", () => {
    const s = sampleScene();
    const r = run(s, [{ op: "duplicate", id: "nd_group", newId: "nd_copy", dx: 20, dy: 0 }]);
    const copy = r.scene.nodes.get("nd_copy")!;
    expect(copy).toMatchObject({ type: "group", x: 420, parentId: "nd_frame" });
    const kids = childrenOf(r.scene, "nd_copy");
    expect(kids).toHaveLength(1);
    expect(kids[0]!.id).not.toBe("nd_ell");
    expect(checkScene(r.scene)).toEqual({ ok: true });
  });

  it("assets: add, refuse removal while referenced, image adjust", () => {
    const s = sampleScene();
    const r = run(s, [
      { op: "add_asset", asset: { ...asset("as_2", "att_2") } },
      { op: "create_node", node: { id: "nd_photo", type: "image", parentId: "nd_frame", assetId: "as_2", w: 64, h: 48 } },
      { op: "set_image_adjust", id: "nd_photo", adjust: { brightness: 0.3, contrast: 10, saturation: -1, blur: 0 } },
    ]);
    expect(r.scene.nodes.get("nd_photo")).toMatchObject({ adjust: { brightness: 0.3, saturation: -1 } });
    expect(applyDesignOps(r.scene, [{ op: "remove_asset", id: "as_2" }])).toMatchObject({ ok: false, code: "DANGLING_REF" });
    expect(applyDesignOps(s, [{ op: "add_asset", asset: { ...asset("as_3"), attachmentId: "https://evil.example/a.png" } }])).toMatchObject({ ok: false, code: "BAD_ASSET_REF" });
    expect(applyDesignOps(s, [{ op: "create_node", node: { id: "nd_x", type: "image", parentId: "nd_frame", assetId: "as_none" } }])).toMatchObject({ ok: false, code: "DANGLING_REF" });
  });

  it("is atomic: one failing op leaves the input untouched and names the failing index", () => {
    const s = sampleScene();
    const before = serializeScene(s);
    const r = applyDesignOps(s, [
      { op: "set_props", id: "nd_rect", props: { x: 999 } },
      { op: "set_props", id: "nd_missing", props: { x: 1 } },
    ]);
    expect(r).toMatchObject({ ok: false, code: "NOT_FOUND", index: 1 });
    expect(serializeScene(s)).toBe(before);
  });

  it("refuses duplicate ids and ops on locked nodes stay possible only via explicit unlock", () => {
    const s = sampleScene();
    expect(applyDesignOps(s, [{ op: "create_node", node: { id: "nd_rect", type: "rect", parentId: "pg_1" } }])).toMatchObject({ ok: false, code: "CONFLICT" });
    const locked = run(s, [{ op: "set_props", id: "nd_rect", props: { locked: true } }]).scene;
    expect(applyDesignOps(locked, [{ op: "set_props", id: "nd_rect", props: { x: 3 } }])).toMatchObject({ ok: false, code: "LOCKED" });
    expect(run(locked, [{ op: "set_props", id: "nd_rect", props: { locked: false, x: 3 } }]).scene.nodes.get("nd_rect")!.x).toBe(3);
  });

  it("pages: create, rename, delete (cascade); the last page cannot be deleted", () => {
    const s = sampleScene();
    const r = run(s, [{ op: "create_page", page: { id: "pg_2", name: "Slides" } }, { op: "update_page", id: "pg_2", name: "Deck" }]);
    expect(r.scene.pages.get("pg_2")).toMatchObject({ name: "Deck" });
    const r2 = run(r.scene, [{ op: "delete_page", id: "pg_1" }]);
    expect(r2.scene.nodes.size).toBe(0);
    expect(applyDesignOps(r2.scene, [{ op: "delete_page", id: "pg_2" }]).ok).toBe(false);
  });
});

describe("diffScenes / invertOps · undo is exact", () => {
  function randomOps(s: DesignScene, rnd: () => number, n: number): DesignOp[] {
    const ops: DesignOp[] = [];
    let cur = s;
    for (let i = 0; i < n; i++) {
      const ids = [...cur.nodes.keys()];
      const containers = ["pg_1", ...[...cur.nodes.values()].filter((x) => x.type === "frame" || x.type === "group").map((x) => x.id)];
      const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!;
      const k = Math.floor(rnd() * 6);
      let op: DesignOp;
      if (k === 0 || ids.length === 0) op = { op: "create_node", node: { id: `nd_r${i}${Math.floor(rnd() * 1e6)}`, type: pick(["rect", "ellipse", "text", "group"]), parentId: pick(containers), x: Math.round(rnd() * 500) } };
      else if (k === 1) op = { op: "set_props", id: pick(ids), props: { x: Math.round(rnd() * 900) / 3, opacity: rnd(), name: `n${i}` } };
      else if (k === 2) op = { op: "delete_node", id: pick(ids) };
      else if (k === 3) op = { op: "move", id: pick(ids), parentId: pick(containers), beforeId: null };
      else if (k === 4) op = { op: "duplicate", id: pick(ids), newId: `nd_d${i}${Math.floor(rnd() * 1e6)}` };
      else op = { op: "set_props", id: pick(ids), props: { shadow: rnd() > 0.5 ? null : { color: "#000000", alpha: 0.3, x: 1, y: 2, blur: 3 } } };
      const r = applyDesignOps(cur, [op]);
      if (r.ok) {
        ops.push(op);
        cur = r.scene;
      }
    }
    return ops;
  }

  it("diffScenes(a, b) applied to a gives b", () => {
    const a = sampleScene();
    const b = run(a, [{ op: "set_props", id: "nd_rect", props: { x: 7 } }, { op: "delete_node", id: "nd_group" }, { op: "create_page", page: { id: "pg_2", name: "B" } }]).scene;
    expect(serializeScene(run(a, diffScenes(a, b)).scene)).toBe(serializeScene(b));
    expect(serializeScene(run(b, diffScenes(b, a)).scene)).toBe(serializeScene(a));
    expect(diffScenes(a, a)).toEqual([]);
  });

  it("property: apply(ops) then apply(invertOps) restores the scene exactly (300 random runs)", () => {
    const rnd = rng(11);
    for (let runNo = 0; runNo < 300; runNo++) {
      const s = sampleScene();
      const ops = randomOps(s, rnd, 1 + Math.floor(rnd() * 6));
      if (ops.length === 0) continue;
      const after = run(s, ops).scene;
      expect(checkScene(after)).toEqual({ ok: true });
      const back = run(after, invertOps(s, ops)).scene;
      expect(serializeScene(back), `run ${runNo}: ${JSON.stringify(ops)}`).toBe(serializeScene(s));
    }
  });
});
