import { describe, expect, it } from "vitest";
import { CommandStack } from "../history/command-stack.ts";
import { childrenOf } from "../model/tree.ts";
import type { DesignOp } from "../ops/schema.ts";
import { emptyDeck, serializeDeck, slideFrameOf, slideOrder, type SlideDeck } from "./deck.ts";
import { layoutSlots, placeholderRole } from "./layouts.ts";
import { applySlideOps, applySlideOpsUndoable, parseSlideOps, type SlideOp } from "./ops.ts";

const gen = () => {
  let n = 0;
  return (p: "pg" | "nd") => `${p}_o${(++n).toString(36)}`;
};
function ok(d: SlideDeck, ops: SlideOp[], g = gen()): SlideDeck {
  const r = applySlideOps(d, ops, { newId: g });
  if (!r.ok) throw new Error(`${r.code}: ${r.reason}`);
  return r.deck;
}
const texts = (d: SlideDeck, pageId: string) => {
  const f = slideFrameOf(d, pageId)!;
  return Object.fromEntries(childrenOf(d.scene, f.id).map((n) => [n.name, n.type === "text" ? n.text : n.type]));
};

describe("slide ops", () => {
  it("add_slide creates page + artboard + layout placeholders with the given text", () => {
    const d = ok(emptyDeck(), [{ op: "add_slide", id: "pg_x", layout: "title_content", title: "标题", bullets: ["a", "b"], notes: "备注" }]);
    expect(slideOrder(d)).toEqual(["pg_s1", "pg_x"]);
    expect(texts(d, "pg_x")).toEqual({ "ph:title": "标题", "ph:body": "a\nb" });
    expect(d.slides.get("pg_x")).toMatchObject({ layout: "title_content", notes: "备注" });
  });

  it("move_slide / duplicate_slide / delete_slide keep the order and metadata", () => {
    let d = ok(emptyDeck(), [
      { op: "add_slide", id: "pg_a", title: "A" },
      { op: "add_slide", id: "pg_b", title: "B" },
    ]);
    d = ok(d, [{ op: "move_slide", id: "pg_b", afterId: null }]);
    expect(slideOrder(d)).toEqual(["pg_b", "pg_s1", "pg_a"]);
    d = ok(d, [{ op: "duplicate_slide", id: "pg_b", newId: "pg_b2" }]);
    expect(slideOrder(d)).toEqual(["pg_b", "pg_b2", "pg_s1", "pg_a"]);
    expect(texts(d, "pg_b2")["ph:title"]).toBe("B");
    expect(d.slides.get("pg_b2")?.id).toBe("pg_b2");
    d = ok(d, [{ op: "delete_slide", id: "pg_s1" }]);
    expect(slideOrder(d)).toEqual(["pg_b", "pg_b2", "pg_a"]);
  });

  it("the last slide cannot be deleted; failures are atomic", () => {
    const d = emptyDeck();
    const before = serializeDeck(d);
    const r = applySlideOps(d, [{ op: "add_slide", id: "pg_z" }, { op: "delete_slide", id: "pg_nope" }], { newId: gen() });
    expect(r).toMatchObject({ ok: false, index: 1, code: "NOT_FOUND" });
    expect(serializeDeck(d)).toBe(before);
    expect(applySlideOps(d, [{ op: "delete_slide", id: "pg_s1" }]).ok).toBe(false);
  });

  it("scene ops edit slide content but can never move / delete / resize the artboard or escape it", () => {
    const d = ok(emptyDeck(), [{ op: "add_slide", id: "pg_a", title: "A" }]);
    const f = slideFrameOf(d, "pg_a")!;
    const add: DesignOp = { op: "create_node", node: { id: "nd_r", type: "rect", parentId: f.id, x: 10, y: 10, w: 100, h: 50, fills: [{ type: "solid", color: "#0d0d0d", alpha: 1 }] } };
    expect(applySlideOps(d, [{ op: "scene", ops: [add] }]).ok).toBe(true);
    expect(applySlideOps(d, [{ op: "scene", ops: [{ op: "delete_node", id: f.id }] }]).ok).toBe(false);
    expect(applySlideOps(d, [{ op: "scene", ops: [{ op: "set_props", id: f.id, props: { w: 10 } }] }]).ok).toBe(false);
    const loose: DesignOp = { op: "create_node", node: { id: "nd_l", type: "rect", parentId: "pg_a", x: 0, y: 0, w: 1, h: 1 } };
    expect(applySlideOps(d, [{ op: "scene", ops: [loose] }]).ok).toBe(false);
    expect(parseSlideOps([{ op: "scene", ops: [{ op: "create_page", page: { id: "pg_q" } }] }]).ok).toBe(false);
    expect(applySlideOps(d, [{ op: "scene", ops: [{ op: "delete_page", id: "pg_a" }] }]).ok).toBe(false);
  });

  it("parseSlideOps: unknown / internal ops and bad fields are refused", () => {
    expect(parseSlideOps([]).ok).toBe(false);
    expect(parseSlideOps([{ op: "patch_deck", slides: {} }]).ok).toBe(false);
    expect(parseSlideOps([{ op: "set_slide_meta", id: "pg_a", layout: "title" }]).ok).toBe(false);
    expect(parseSlideOps([{ op: "set_slide_meta", id: "pg_a", transition: { kind: "spin", ms: 1 } }]).ok).toBe(false);
    expect(parseSlideOps([{ op: "set_slide_meta", id: "pg_a", transition: { kind: "fade", ms: 99999 } }]).ok).toBe(false);
    expect(parseSlideOps(Array.from({ length: 101 }, () => ({ op: "set_deck" }))).ok).toBe(false);
    expect(parseSlideOps([{ op: "add_slide", id: "x" }]).ok).toBe(false);
    expect(parseSlideOps([{ op: "generate_outline", outline: [{ title: "a" }], replace: true }]).ok).toBe(true);
  });

  it("generate_outline expands into a whole deck (replace keeps none of the old slides)", () => {
    const d = ok(emptyDeck(), [
      { op: "generate_outline", replace: true, outline: [{ title: "封面", subtitle: "副标题" }, { title: "第二页", bullets: ["x"], notes: "n" }, { title: "总结", layout: "summary", bullets: ["y"] }] },
    ]);
    const order = slideOrder(d);
    expect(order).toHaveLength(3);
    expect(d.slides.get(order[0]!)?.layout).toBe("title");
    expect(texts(d, order[0]!)).toMatchObject({ "ph:title": "封面", "ph:subtitle": "副标题" });
    expect(d.slides.get(order[1]!)?.notes).toBe("n");
    expect(d.slides.get(order[2]!)?.layout).toBe("summary");
  });

  it("apply_layout restyles existing placeholders (text kept), creates missing ones, never deletes", () => {
    let d = ok(emptyDeck(), [{ op: "add_slide", id: "pg_a", layout: "title", title: "T", subtitle: "S" }]);
    d = ok(d, [{ op: "scene", ops: [{ op: "create_node", node: { id: "nd_free", type: "rect", parentId: slideFrameOf(d, "pg_a")!.id, x: 5, y: 5, w: 5, h: 5 } }] }]);
    d = ok(d, [{ op: "apply_layout", id: "pg_a", layout: "two_col", bullets: ["L"], bullets2: ["R"] }]);
    const t = texts(d, "pg_a");
    expect(t).toMatchObject({ "ph:title": "T", "ph:subtitle": "S", "ph:body": "L", "ph:body2": "R" });
    expect(Object.keys(t).some((k) => !k.startsWith("ph:"))).toBe(true);
    expect(d.slides.get("pg_a")?.layout).toBe("two_col");
    for (const l of ["title", "title_content", "two_col", "image_text", "data", "summary", "blank"] as const) {
      const x = ok(emptyDeck(), [{ op: "apply_layout", id: "pg_s1", layout: l }]);
      const roles = childrenOf(x.scene, slideFrameOf(x, "pg_s1")!.id).map((n) => placeholderRole(n));
      expect(roles.sort()).toEqual(layoutSlots(l, 1920, 1080).map((s) => s.role).sort());
    }
  });

  it("set_deck 4:3 resizes every artboard and keeps content inside; theme recolours the slide background", () => {
    let d = ok(emptyDeck(), [{ op: "add_slide", id: "pg_a", title: "A" }]);
    d = ok(d, [{ op: "set_deck", aspect: "4:3", theme: "mono-dark" }]);
    for (const id of slideOrder(d)) {
      const f = slideFrameOf(d, id)!;
      expect([f.w, f.h, f.preset]).toEqual([1440, 1080, "slide-4x3"]);
      expect(f.fills[0]?.color).toBe("#121212");
      for (const c of childrenOf(d.scene, f.id)) expect(c.x + c.w).toBeLessThanOrEqual(1440);
    }
    d = ok(d, [{ op: "set_slide_meta", id: "pg_a", bg: "ink" }]);
    expect(slideFrameOf(d, "pg_a")!.fills[0]?.color).toBe("#f2f2f2");
  });

  it("undo / redo through the canvas-core CommandStack restores byte-identical decks", () => {
    const stack = new CommandStack();
    const g = gen();
    let d = emptyDeck();
    const history: string[] = [serializeDeck(d)];
    const steps: SlideOp[][] = [
      [{ op: "add_slide", id: "pg_a", title: "A" }],
      [{ op: "set_slide_meta", id: "pg_a", notes: "hello", transition: { kind: "push", ms: 500 } }],
      [{ op: "move_slide", id: "pg_a", afterId: null }],
      [{ op: "set_deck", aspect: "4:3" }],
      [{ op: "delete_slide", id: "pg_s1" }],
    ];
    for (const ops of steps) {
      const r = applySlideOpsUndoable(d, ops, { newId: g });
      if (!r.ok) throw new Error(r.reason);
      d = r.deck;
      // CommandStack is op-agnostic at runtime: slide ops ride on it unchanged
      stack.push({ ops: r.forward as unknown as DesignOp[], inverse: r.inverse as unknown as DesignOp[], label: ops[0]!.op });
      history.push(serializeDeck(d));
    }
    for (let i = steps.length - 1; i >= 0; i--) {
      const e = stack.undo()!;
      const r = applySlideOps(d, e.inverse as unknown as SlideOp[], { internal: true, force: true });
      expect(r.ok).toBe(true);
      d = (r as { deck: SlideDeck }).deck;
      expect(serializeDeck(d)).toBe(history[i]);
    }
    for (let i = 1; i <= steps.length; i++) {
      const e = stack.redo()!;
      const r = applySlideOps(d, e.ops as unknown as SlideOp[], { internal: true, force: true });
      expect(r.ok).toBe(true);
      d = (r as { deck: SlideDeck }).deck;
      expect(serializeDeck(d)).toBe(history[i]);
    }
  });
});
