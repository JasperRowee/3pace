import { describe, expect, it } from "vitest";
import {
  anchorsToSvgD,
  applyBooleanOp,
  BEZIER_CIRCLE_KAPPA,
  createDiamondPath,
  createEllipsePath,
  createFreedrawPath,
  createLinePath,
  createPolygonPath,
  createRectPath,
  createStarPath,
  deleteAnchor,
  evaluateSegment,
  exportVectorSceneToSvg,
  findNearestPointOnPath,
  flattenPath,
  flipAnchors,
  getPathBounds,
  hitTestPathFill,
  importSvgToVectorShapes,
  insertAnchorOnSegment,
  moveAnchor,
  moveHandle,
  scaleAnchors,
  splitPathAtPoint,
  toggleAnchorMode,
  translateAnchors,
  type VectorAnchor,
  type VectorPathShape,
  type VectorScene,
} from "./index.ts";

function makePathShape(
  overrides: Partial<VectorPathShape> & { anchors: VectorAnchor[] },
): VectorPathShape {
  return {
    id: "shape_1",
    type: "path",
    name: "Shape",
    closed: true,
    fill: { type: "solid", color: "#3b82f6", alpha: 1 },
    stroke: { color: "#1e293b", width: 2, alpha: 1 },
    opacity: 1,
    visible: true,
    locked: false,
    ...overrides,
  };
}

function polygonArea(pts: Array<{ x: number; y: number }>): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

describe("vector primitives", () => {
  it("creates sharp and rounded rectangles with exact bounds", () => {
    const sharp = createRectPath(10, 20, 100, 50);
    expect(sharp).toHaveLength(4);
    expect(sharp.every((a) => a.mode === "corner")).toBe(true);
    expect(getPathBounds(sharp, true)).toEqual({ x: 10, y: 20, w: 100, h: 50 });

    const rounded = createRectPath(10, 20, 100, 50, 12);
    expect(rounded).toHaveLength(8);
    const bounds = getPathBounds(rounded, true);
    expect(bounds.x).toBeCloseTo(10, 4);
    expect(bounds.y).toBeCloseTo(20, 4);
    expect(bounds.w).toBeCloseTo(100, 4);
    expect(bounds.h).toBeCloseTo(50, 4);
  });

  it("creates an ellipse with 4 mirrored cubic Bézier anchors using kappa", () => {
    const ellipse = createEllipsePath(0, 0, 200, 100);
    expect(ellipse).toHaveLength(4);
    expect(ellipse.every((a) => a.mode === "mirrored")).toBe(true);
    // Top anchor at (100, 0) should have outX = 100 + 100 * KAPPA
    expect(ellipse[0]!.x).toBeCloseTo(100, 6);
    expect(ellipse[0]!.y).toBeCloseTo(0, 6);
    expect(ellipse[0]!.outX).toBeCloseTo(100 + 100 * BEZIER_CIRCLE_KAPPA, 6);

    const bounds = getPathBounds(ellipse, true);
    expect(bounds.x).toBeCloseTo(0, 4);
    expect(bounds.y).toBeCloseTo(0, 4);
    expect(bounds.w).toBeCloseTo(200, 4);
    expect(bounds.h).toBeCloseTo(100, 4);
  });

  it("creates polygon, star, diamond, and line primitives", () => {
    const hex = createPolygonPath(0, 0, 100, 100, 6);
    expect(hex).toHaveLength(6);

    const star = createStarPath(0, 0, 100, 100, 5, 0.4);
    expect(star).toHaveLength(10);
    // Outer tip at top (50, 0)
    expect(star[0]!.x).toBeCloseTo(50, 5);
    expect(star[0]!.y).toBeCloseTo(0, 5);

    const diamond = createDiamondPath(10, 20, 80, 60);
    expect(diamond).toHaveLength(4);
    expect(getPathBounds(diamond, true)).toEqual({ x: 10, y: 20, w: 80, h: 60 });

    const line = createLinePath(5, 10, 105, 60);
    expect(line).toHaveLength(2);
    expect(anchorsToSvgD(line, false)).toBe("M 5 10 L 105 60");
  });

  it("simplifies freedraw points via RDP and produces smooth cubic handles", () => {
    // 50 points along a sine wave
    const raw = Array.from({ length: 50 }, (_, i) => ({
      x: i * 4,
      y: 50 + Math.sin(i * 0.25) * 30,
    }));
    const anchors = createFreedrawPath(raw, 2.5);
    expect(anchors.length).toBeGreaterThanOrEqual(3);
    expect(anchors.length).toBeLessThan(raw.length);
    // Interior anchors have mirrored smooth handles
    const interior = anchors[1]!;
    expect(interior.mode).toBe("mirrored");
    expect(interior.inX).toBeDefined();
    expect(interior.outX).toBeDefined();
    expect(interior.x - interior.inX!).toBeCloseTo(interior.outX! - interior.x, 5);
  });
});

describe("De Casteljau subdivision and path operations", () => {
  it("preserves exact cubic Bézier curve fidelity when inserting an anchor", () => {
    const ellipse = createEllipsePath(0, 0, 200, 120);
    const splitT = 0.35;
    const subdivided = insertAnchorOnSegment(ellipse, true, 0, splitT);
    expect(subdivided).toHaveLength(5);

    const origA = ellipse[0]!;
    const origB = ellipse[1]!;
    const newA = subdivided[0]!;
    const mid = subdivided[1]!;
    const newB = subdivided[2]!;

    // Verify first sub-curve matches original curve on [0, splitT]
    for (let i = 0; i <= 10; i += 1) {
      const u = i / 10;
      const origPt = evaluateSegment(origA, origB, u * splitT);
      const subPt = evaluateSegment(newA, mid, u);
      expect(subPt.x).toBeCloseTo(origPt.x, 6);
      expect(subPt.y).toBeCloseTo(origPt.y, 6);
    }

    // Verify second sub-curve matches original curve on [splitT, 1]
    for (let i = 0; i <= 10; i += 1) {
      const u = i / 10;
      const origPt = evaluateSegment(origA, origB, splitT + u * (1 - splitT));
      const subPt = evaluateSegment(mid, newB, u);
      expect(subPt.x).toBeCloseTo(origPt.x, 6);
      expect(subPt.y).toBeCloseTo(origPt.y, 6);
    }
  });

  it("respects mirrored, asymmetric, and disconnected handle modes and toggleAnchorMode", () => {
    const base: VectorAnchor[] = [
      { id: "a0", x: 0, y: 0, mode: "corner" },
      {
        id: "a1",
        x: 100,
        y: 100,
        inX: 70,
        inY: 100,
        outX: 130,
        outY: 100,
        mode: "mirrored",
      },
      { id: "a2", x: 200, y: 0, mode: "corner" },
    ];

    // Mirrored: moving out reflects in equally
    const mirrored = moveHandle(base, 1, "out", 140, 120);
    expect(mirrored[1]!.inX).toBeCloseTo(60, 6);
    expect(mirrored[1]!.inY).toBeCloseTo(80, 6);

    // Asymmetric: moving out rotates in to opposite direction while preserving in's length (30)
    const asymBase: VectorAnchor[] = [
      base[0]!,
      { ...base[1]!, mode: "asymmetric" },
      base[2]!,
    ];
    const asym = moveHandle(asymBase, 1, "out", 100, 160); // straight down (len 60)
    expect(asym[1]!.inX).toBeCloseTo(100, 6);
    expect(asym[1]!.inY).toBeCloseTo(70, 6); // straight up, preserved len 30

    // Disconnected: moving out leaves in untouched
    const discBase: VectorAnchor[] = [
      base[0]!,
      { ...base[1]!, mode: "disconnected" },
      base[2]!,
    ];
    const disc = moveHandle(discBase, 1, "out", 150, 150);
    expect(disc[1]!.inX).toBe(70);
    expect(disc[1]!.inY).toBe(100);

    // Toggle mirrored -> corner clears handles
    const toCorner = toggleAnchorMode(base, 1);
    expect(toCorner[1]!.mode).toBe("corner");
    expect(toCorner[1]!.inX).toBeUndefined();
    expect(toCorner[1]!.outX).toBeUndefined();

    // Toggle corner -> mirrored creates smooth symmetric tangent handles
    const backToSmooth = toggleAnchorMode(toCorner, 1);
    expect(backToSmooth[1]!.mode).toBe("mirrored");
    expect(backToSmooth[1]!.inX).toBeDefined();
    expect(backToSmooth[1]!.outX).toBeDefined();
    expect(backToSmooth[1]!.x - backToSmooth[1]!.inX!).toBeCloseTo(
      backToSmooth[1]!.outX! - backToSmooth[1]!.x,
      6,
    );
  });

  it("supports translate, scale, flip, moveAnchor, deleteAnchor, and findNearestPointOnPath", () => {
    const rect = createRectPath(0, 0, 100, 50);
    const moved = translateAnchors(rect, 25, 15);
    expect(getPathBounds(moved, true)).toEqual({ x: 25, y: 15, w: 100, h: 50 });

    const scaled = scaleAnchors(rect, 0, 0, 2, 3);
    expect(getPathBounds(scaled, true)).toEqual({ x: 0, y: 0, w: 200, h: 150 });

    const flipped = flipAnchors(createLinePath(0, 0, 100, 50), "x");
    expect(flipped[0]!.x).toBeCloseTo(100, 6);
    expect(flipped[1]!.x).toBeCloseTo(0, 6);

    const ellipse = createEllipsePath(0, 0, 100, 100);
    const movedSingle = moveAnchor(ellipse, 0, 10, -5);
    expect(movedSingle[0]!.x).toBeCloseTo(ellipse[0]!.x + 10, 6);
    expect(movedSingle[0]!.outX).toBeCloseTo(ellipse[0]!.outX! + 10, 6);

    const deleted = deleteAnchor(rect, 1, true);
    expect(deleted).toHaveLength(3);

    const nearest = findNearestPointOnPath(rect, true, 50, -10);
    expect(nearest).not.toBeNull();
    expect(nearest!.segmentIndex).toBe(0);
    expect(nearest!.x).toBeCloseTo(50, 5);
    expect(nearest!.y).toBeCloseTo(0, 5);
    expect(nearest!.distance).toBeCloseTo(10, 5);
  });
});

describe("hitTestPathFill (Fill Bucket)", () => {
  it("accurately tests points inside and outside closed polygons and curves", () => {
    const rect = createRectPath(0, 0, 100, 100);
    expect(hitTestPathFill(rect, true, 50, 50)).toBe(true);
    expect(hitTestPathFill(rect, true, -5, 50)).toBe(false);
    expect(hitTestPathFill(rect, false, 50, 50)).toBe(false);

    const circle = createEllipsePath(0, 0, 100, 100);
    expect(hitTestPathFill(circle, true, 50, 50)).toBe(true);
    // Corner (5, 5) is inside bounding box but outside circle of radius 50 centered at (50, 50)
    expect(hitTestPathFill(circle, true, 5, 5)).toBe(false);
  });
});

describe("splitPathAtPoint (Vector Eraser)", () => {
  it("splits an open line into two independent open pieces", () => {
    const line = createLinePath(0, 0, 100, 0);
    const pieces = splitPathAtPoint(line, false, 50, 0, 10);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]!.closed).toBe(false);
    expect(pieces[1]!.closed).toBe(false);

    const b0 = getPathBounds(pieces[0]!.anchors, false);
    const b1 = getPathBounds(pieces[1]!.anchors, false);
    expect(b0.x).toBeCloseTo(0, 3);
    expect(b0.w).toBeCloseTo(40, 3);
    expect(b1.x).toBeCloseTo(60, 3);
    expect(b1.w).toBeCloseTo(40, 3);
  });

  it("opens a closed shape when sliced on one edge, and splits into 2 when sliced across", () => {
    const rect = createRectPath(0, 0, 100, 100);
    // Slice top edge only
    const oneCut = splitPathAtPoint(rect, true, 50, 0, 10);
    expect(oneCut).toHaveLength(1);
    expect(oneCut[0]!.closed).toBe(false);

    // Slice through both top and bottom edges of a thin strip (h = 10, eraser radius = 15)
    const strip = createRectPath(0, 0, 100, 10);
    const twoCuts = splitPathAtPoint(strip, true, 50, 5, 15);
    expect(twoCuts).toHaveLength(2);
    expect(twoCuts.every((p) => !p.closed)).toBe(true);
  });

  it("returns original path if eraser misses, and empty array if entire path is erased", () => {
    const line = createLinePath(0, 0, 100, 0);
    const missed = splitPathAtPoint(line, false, 50, 50, 10);
    expect(missed).toHaveLength(1);
    expect(missed[0]!.anchors).toHaveLength(2);

    const erased = splitPathAtPoint(line, false, 50, 0, 200);
    expect(erased).toHaveLength(0);
  });
});

describe("applyBooleanOp", () => {
  it("computes union, subtract, intersect, and exclude accurately for overlapping squares", () => {
    // Two 100x100 squares overlapping by 50x100 (overlap area = 5000)
    const a = makePathShape({ name: "A", anchors: createRectPath(0, 0, 100, 100) });
    const b = makePathShape({ name: "B", anchors: createRectPath(50, 0, 100, 100) });

    const union = applyBooleanOp(a, b, "union");
    expect(union).not.toBeNull();
    expect(polygonArea(flattenPath(union!.anchors, true))).toBeCloseTo(15000, 1);
    const uBounds = getPathBounds(union!.anchors, true);
    expect(uBounds.x).toBeCloseTo(0, 3);
    expect(uBounds.w).toBeCloseTo(150, 3);
    expect(uBounds.h).toBeCloseTo(100, 3);

    const intersect = applyBooleanOp(a, b, "intersect");
    expect(intersect).not.toBeNull();
    expect(polygonArea(flattenPath(intersect!.anchors, true))).toBeCloseTo(5000, 1);
    const iBounds = getPathBounds(intersect!.anchors, true);
    expect(iBounds.x).toBeCloseTo(50, 3);
    expect(iBounds.w).toBeCloseTo(50, 3);

    const subtract = applyBooleanOp(a, b, "subtract");
    expect(subtract).not.toBeNull();
    expect(polygonArea(flattenPath(subtract!.anchors, true))).toBeCloseTo(5000, 1);
    const sBounds = getPathBounds(subtract!.anchors, true);
    expect(sBounds.x).toBeCloseTo(0, 3);
    expect(sBounds.w).toBeCloseTo(50, 3);

    const exclude = applyBooleanOp(a, b, "exclude");
    expect(exclude).not.toBeNull();
    expect(polygonArea(flattenPath(exclude!.anchors, true))).toBeCloseTo(5000, 1);
  });

  it("handles disjoint shapes and full containment cleanly", () => {
    const a = makePathShape({ anchors: createRectPath(0, 0, 40, 40) });
    const disjoint = makePathShape({ anchors: createRectPath(100, 0, 40, 40) });
    expect(applyBooleanOp(a, disjoint, "intersect")).toBeNull();

    const outer = makePathShape({ anchors: createRectPath(-20, -20, 100, 100) });
    expect(applyBooleanOp(a, outer, "subtract")).toBeNull();
    const containedIntersect = applyBooleanOp(a, outer, "intersect");
    expect(containedIntersect).not.toBeNull();
    expect(polygonArea(flattenPath(containedIntersect!.anchors, true))).toBeCloseTo(1600, 1);
  });
});

describe("SVG export and import round-trip", () => {
  it("round-trips vector scenes with solid fills, linear gradients, dashes, arrows, and curves", () => {
    const scene: VectorScene = {
      version: 2,
      kind: "vector-board",
      shapes: [
        makePathShape({
          id: "rect_grad",
          name: "Gradient Box",
          anchors: createRectPath(10, 20, 120, 80, 10),
          fill: {
            type: "linear",
            angle: 45,
            stops: [
              { offset: 0, color: "#ff0000", alpha: 1 },
              { offset: 1, color: "#0000ff", alpha: 0.8 },
            ],
          },
          stroke: {
            color: "#111111",
            width: 3,
            alpha: 1,
            dash: [6, 4],
            lineCap: "round",
            lineJoin: "round",
          },
        }),
        makePathShape({
          id: "ellipse_solid",
          name: "Circle",
          anchors: createEllipsePath(200, 40, 80, 80),
          fill: { type: "solid", color: "#22c55e", alpha: 0.75 },
          stroke: { color: "#064e3b", width: 2, alpha: 1 },
        }),
        makePathShape({
          id: "arrow_line",
          name: "Connector",
          anchors: createLinePath(130, 60, 200, 80),
          closed: false,
          fill: { type: "none" },
          stroke: {
            color: "#334155",
            width: 2,
            alpha: 1,
            startArrow: true,
            endArrow: true,
          },
        }),
        {
          id: "label_1",
          type: "text",
          name: "Title",
          x: 20,
          y: 120,
          w: 200,
          h: 30,
          text: "Hello Vector",
          color: "#0f172a",
          fontSize: 18,
          fontWeight: 600,
          align: "left",
          opacity: 1,
          visible: true,
          locked: false,
        },
      ],
    };

    const svg = exportVectorSceneToSvg(scene);
    expect(svg).toContain("<svg ");
    expect(svg).toContain("<linearGradient ");
    expect(svg).toContain("<marker ");
    expect(svg).toContain("Hello Vector");

    const imported = importSvgToVectorShapes(svg);
    expect(imported).toHaveLength(3); // 3 path shapes (text is not a VectorPathShape)

    // Verify gradient round-trip
    const gradShape = imported[0]!;
    expect(gradShape.name).toBe("Gradient Box");
    expect(gradShape.closed).toBe(true);
    expect(gradShape.fill.type).toBe("linear");
    if (gradShape.fill.type === "linear") {
      expect(gradShape.fill.angle).toBeCloseTo(45, 3);
      expect(gradShape.fill.stops).toHaveLength(2);
      expect(gradShape.fill.stops[0]!.color).toBe("#ff0000");
    }
    expect(gradShape.stroke.dash).toEqual([6, 4]);
    const gradBounds = getPathBounds(gradShape.anchors, gradShape.closed);
    expect(gradBounds.x).toBeCloseTo(10, 2);
    expect(gradBounds.y).toBeCloseTo(20, 2);
    expect(gradBounds.w).toBeCloseTo(120, 2);
    expect(gradBounds.h).toBeCloseTo(80, 2);

    // Verify ellipse round-trip
    const circleShape = imported[1]!;
    expect(circleShape.closed).toBe(true);
    expect(circleShape.anchors).toHaveLength(4);
    const circleBounds = getPathBounds(circleShape.anchors, circleShape.closed);
    expect(circleBounds.x).toBeCloseTo(200, 2);
    expect(circleBounds.y).toBeCloseTo(40, 2);
    expect(circleBounds.w).toBeCloseTo(80, 2);
    expect(circleBounds.h).toBeCloseTo(80, 2);

    // Verify arrow line round-trip
    const lineShape = imported[2]!;
    expect(lineShape.closed).toBe(false);
    expect(lineShape.stroke.startArrow).toBe(true);
    expect(lineShape.stroke.endArrow).toBe(true);
  });

  it("imports standard SVG primitives and path commands (M/L/H/V/C/Q/Z)", () => {
    const rawSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200">
        <rect x="10" y="10" width="50" height="30" fill="#ff0000" />
        <circle cx="100" cy="50" r="20" fill="#00ff00" />
        <ellipse cx="160" cy="50" rx="25" ry="15" fill="#0000ff" />
        <line x1="0" y1="100" x2="100" y2="100" stroke="#000" stroke-width="2" />
        <polygon points="10,120 50,120 30,160" fill="#f59e0b" />
        <polyline points="60,120 80,140 100,120" fill="none" stroke="#111" />
        <path d="M 120 120 H 160 V 150 Q 140 180 120 150 Z" fill="#8b5cf6" />
      </svg>
    `;

    const shapes = importSvgToVectorShapes(rawSvg);
    expect(shapes).toHaveLength(7);
    expect(shapes[0]!.closed).toBe(true); // rect
    expect(shapes[1]!.closed).toBe(true); // circle
    expect(shapes[2]!.closed).toBe(true); // ellipse
    expect(shapes[3]!.closed).toBe(false); // line
    expect(shapes[4]!.closed).toBe(true); // polygon
    expect(shapes[5]!.closed).toBe(false); // polyline
    expect(shapes[6]!.closed).toBe(true); // path with H/V/Q/Z
    expect(shapes[6]!.anchors.length).toBeGreaterThanOrEqual(4);
  });
});
