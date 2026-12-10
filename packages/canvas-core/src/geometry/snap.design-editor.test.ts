import { describe, expect, it } from "vitest";
import { nodeBounds, unionBounds } from "./bounds.ts";
import { snapMove } from "./snap.ts";

describe("snapMove · smart guides", () => {
  const other = { x: 100, y: 100, w: 100, h: 50 };

  it("snaps a left edge onto another node's left edge within the threshold and reports a vertical guide", () => {
    const r = snapMove({ x: 103, y: 300, w: 40, h: 40 }, [other], 4);
    expect(r.dx).toBe(-3);
    expect(r.dy).toBe(0);
    expect(r.guides).toContainEqual(expect.objectContaining({ axis: "x", pos: 100, kind: "edge" }));
  });

  it("snaps centres (both axes)", () => {
    const r = snapMove({ x: 128, y: 103, w: 40, h: 40 }, [other], 4);
    // other centre x = 150 → moving centre 148 → dx 2; other centre y = 125 → moving centre 123 → dy 2
    expect(r.dx).toBe(2);
    expect(r.dy).toBe(2);
    expect(r.guides.some((g) => g.kind === "center")).toBe(true);
  });

  it("snaps to the right edge of another node (edge to edge)", () => {
    const r = snapMove({ x: 202, y: 400, w: 40, h: 40 }, [other], 4);
    expect(r.dx).toBe(-2);
  });

  it("equal gaps: centres a node between two neighbours on the same row", () => {
    const a = { x: 0, y: 0, w: 100, h: 50 };
    const b = { x: 300, y: 0, w: 100, h: 50 };
    // free space 100…300, moving w = 60 → equal gap position x = 170
    const r = snapMove({ x: 172, y: 0, w: 60, h: 50 }, [a, b], 4);
    expect(r.dx).toBe(-2);
    expect(r.guides.some((g) => g.kind === "gap")).toBe(true);
  });

  it("nothing beyond the threshold", () => {
    expect(snapMove({ x: 120, y: 400, w: 10, h: 10 }, [other], 4)).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it("bounds: rotation is included, unions cover everything", () => {
    const b = nodeBounds({ x: 0, y: 0, w: 100, h: 0, rotation: 90 });
    expect(Math.round(b.h)).toBe(100);
    expect(Math.round(b.w)).toBe(0);
    expect(unionBounds([{ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: -5, w: 5, h: 5 }])).toEqual({ x: 0, y: -5, w: 25, h: 15 });
  });
});
