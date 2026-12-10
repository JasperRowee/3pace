import { describe, expect, it } from "vitest";
import { node } from "../testing/fixtures.ts";
import {
  adjustPixels,
  fitViewport,
  nodeKonvaAttrs,
  normalizePolyline,
  pixelateRegion,
  rgba,
  rulerTicks,
  screenToWorld,
  transformPatch,
  worldToScreen,
  zoomAt,
} from "./mapping.ts";

describe("render mapping (pure, no konva)", () => {
  it("node → konva attrs: 4 independent radii, stroke, dash, shadow, lock, last fill on top", () => {
    const a = nodeKonvaAttrs(
      node("rect", "nd_r", "nd_f", "V", {
        x: 10, y: 20, w: 30, h: 40, rotation: 15, opacity: 0.5, locked: true, radius: [1, 2, 3, 4],
        fills: [{ type: "solid", color: "#ff0000", alpha: 1 }, { type: "solid", color: "#0d0d0d", alpha: 0.5 }],
        stroke: { color: "#333333", width: 2, alpha: 1, dash: [4, 2] },
        shadow: { color: "#000000", alpha: 0.3, x: 0, y: 4, blur: 12 },
      }),
    );
    expect(a).toMatchObject({
      id: "nd_r", x: 10, y: 20, width: 30, height: 40, rotation: 15, opacity: 0.5, draggable: false,
      cornerRadius: [1, 2, 3, 4], fill: "rgba(13,13,13,0.5)", stroke: "rgba(51,51,51,1)", strokeWidth: 2, dash: [4, 2],
      shadowColor: "#000000", shadowOpacity: 0.3, shadowOffsetX: 0, shadowOffsetY: 4, shadowBlur: 12,
    });
    expect(nodeKonvaAttrs(node("ellipse", "nd_e", "pg_1", "V")).fill).toBe("rgba(13,13,13,1)");
    expect(nodeKonvaAttrs(node("group", "nd_g", "pg_1", "V")).fill).toBeUndefined();
    expect(rgba("#1a2b3c", 0.25)).toBe("rgba(26,43,60,0.25)");
  });

  it("transform end → set_props patch (scale folded into size, minimum 1px, rounded)", () => {
    expect(transformPatch({ x: 10.004, y: 5, width: 100, height: 50, rotation: 30.123, scaleX: 1.5, scaleY: -0.5 })).toEqual({
      x: 10, y: 5, w: 150, h: 25, rotation: 30.12,
    });
    expect(transformPatch({ x: 0, y: 0, width: 100, height: 100, rotation: 0, scaleX: 0, scaleY: 0.001 })).toMatchObject({ w: 1, h: 1 });
  });

  it("viewport: zoom around the pointer keeps the world point fixed; screen ↔ world round-trips; zoom is clamped", () => {
    const vp = { x: 100, y: 50, zoom: 1 };
    const p = { x: 400, y: 300 };
    const before = screenToWorld(vp, p);
    const z = zoomAt(vp, p, 2);
    expect(z.zoom).toBe(2);
    const after = screenToWorld(z, p);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(worldToScreen(z, after).x).toBeCloseTo(p.x);
    expect(zoomAt(vp, p, 1e9).zoom).toBe(64);
    expect(zoomAt(vp, p, 1e-9).zoom).toBe(0.02);
    const fit = fitViewport({ x: 0, y: 0, w: 1440, h: 900 }, { w: 800, h: 600 }, 40);
    expect(fit.zoom).toBeCloseTo(720 / 1440);
    expect(worldToScreen(fit, { x: 720, y: 450 })).toEqual({ x: 400, y: 300 });
  });

  it("ruler ticks: 1·2·5 steps with ≥ 50px majors, values in world units", () => {
    const t = rulerTicks(0, 1, 500);
    const majors = t.filter((x) => x.major);
    expect(majors[1]!.px - majors[0]!.px).toBeGreaterThanOrEqual(50);
    expect(majors.map((m) => m.value).slice(0, 3)).toEqual([0, 50, 100]);
    const zoomed = rulerTicks(-1000, 4, 400).filter((x) => x.major);
    expect(zoomed[0]!.value).toBeGreaterThanOrEqual(250);
    expect(rulerTicks(0, 0, 100)).toEqual([]);
  });

  it("pen points → normalised path inside its own bbox", () => {
    expect(normalizePolyline([10, 20, 110, 20, 60, 70], true)).toEqual({ x: 10, y: 20, w: 100, h: 50, d: "M0 0 L100 0 L50 50 Z", vw: 100, vh: 50 });
    expect(normalizePolyline([5, 5], false)).toBeNull();
  });

  it("pixels: brightness / contrast / saturation are applied in place and are identity at 0", () => {
    const px = () => new Uint8ClampedArray([200, 100, 50, 255, 10, 20, 30, 128]);
    expect([...adjustPixels(px(), { brightness: 0, contrast: 0, saturation: 0, blur: 0 })]).toEqual([...px()]);
    const g = adjustPixels(px(), { brightness: 0, contrast: 0, saturation: -1, blur: 0 });
    expect(g[0]).toBe(g[1]);
    expect(g[1]).toBe(g[2]);
    expect(g[3]).toBe(255); // alpha untouched
    const b = adjustPixels(px(), { brightness: 0.2, contrast: 0, saturation: 0, blur: 0 });
    expect(b[0]).toBe(251);
    const c = adjustPixels(px(), { brightness: 0, contrast: 50, saturation: 0, blur: 0 });
    expect(c[0]!).toBeGreaterThan(200);
    expect(c[2]!).toBeLessThan(50);
  });

  it("mosaic: every cell inside the region becomes its average; outside is untouched; region is clamped", () => {
    const w = 4;
    const h = 2;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([i * 10, 0, 0, 255], i * 4);
    pixelateRegion(data, w, h, { x: 0, y: 0, w: 2, h: 2 }, 2);
    // pixels (0,0)=0 (1,0)=10 (0,1)=40 (1,1)=50 → average 25
    expect([data[0], data[4], data[16], data[20]]).toEqual([25, 25, 25, 25]);
    expect(data[8]).toBe(20);
    expect(() => pixelateRegion(data, w, h, { x: -10, y: -10, w: 1000, h: 1000 }, 3)).not.toThrow();
  });
});
