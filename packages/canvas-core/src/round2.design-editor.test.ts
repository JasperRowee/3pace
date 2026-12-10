/**
 * Track 5 · Astra rework round 2 (#1): ancestor masks and rounded-corner clips are written INTO the exported
 * bitmap. The PNG embedded in the SVG is decoded and checked pixel by pixel: whatever the mask / rounded frame
 * hides is RGBA 0 — the hidden source pixels never leave the editor. A mask that cannot be rasterised safely
 * (free path) makes the image drop out of the export instead of leaking the full source.
 */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { asset, node, page, scene } from "./testing/fixtures.ts";
import { bakeImagePixels, encodePngRgba, imageBakePlan, imageNeedsBake, type RgbaImage } from "./export/bake.ts";
import { sceneToSvg } from "./serialize/svg.ts";
import type { DesignScene, ImageNode } from "./model/types.ts";

const SECRET = [251, 7, 3];
const SHOWN = [10, 200, 30];

function decodePng(bytes: Uint8Array): { w: number; h: number; at: (x: number, y: number) => number[]; all: number[][] } {
  const b = Buffer.from(bytes);
  expect(b.readUInt32BE(0)).toBe(0x89504e47);
  const w = b.readUInt32BE(16);
  const h = b.readUInt32BE(20);
  const idat: Buffer[] = [];
  for (let off = 8; off < b.length; ) {
    const len = b.readUInt32BE(off);
    if (b.toString("latin1", off + 4, off + 8) === "IDAT") idat.push(b.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const at = (x: number, y: number) => [...raw.subarray(y * (w * 4 + 1) + 1 + x * 4, y * (w * 4 + 1) + 1 + x * 4 + 4)];
  const all: number[][] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) all.push(at(x, y));
  return { w, h, at, all };
}

/** 40×40: top half SHOWN green, bottom half SECRET red */
function source(): RgbaImage {
  const data = new Uint8ClampedArray(40 * 40 * 4);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) data.set([...(y < 20 ? SHOWN : SECRET), 255], (y * 40 + x) * 4);
  return { data, width: 40, height: 40 };
}

/** the real export pipeline: plan → bake → PNG → data URL → SVG; returns the decoded embedded bitmap (or null) */
function exportedBitmap(s: DesignScene, frameId: string) {
  const full = "data:image/png;base64,RlVMTFNPVVJDRQ==";
  const svg = sceneToSvg(s, {
    frameId,
    assetHref: () => full,
    bakedImageHref: (n: ImageNode) => {
      const plan = imageBakePlan(s, n.id, 1);
      return plan ? `data:image/png;base64,${Buffer.from(encodePngRgba(bakeImagePixels(plan, source()))).toString("base64")}` : null;
    },
  });
  expect(svg).not.toContain(full);
  const m = svg.match(/href="data:image\/png;base64,([^"]+)"/);
  return { svg, png: m ? decodePng(new Uint8Array(Buffer.from(m[1]!, "base64"))) : null };
}

const assets = [{ ...asset("as_1", "att_1"), w: 40, h: 40 }];

describe("export bake · masks and rounded clips are burnt into the bitmap", () => {
  it("an ellipse mask on the parent group: everything outside the ellipse is RGBA 0 in the PNG inside the SVG", () => {
    const s = scene(
      [
        node("frame", "nd_f", "pg_1", "V", { w: 40, h: 40 }),
        node("group", "nd_g", "nd_f", "V", { w: 40, h: 40, maskId: "nd_m" }),
        node("ellipse", "nd_m", "nd_g", "V", { x: 0, y: 0, w: 40, h: 20 }),
        node("image", "nd_img", "nd_g", "k", { w: 40, h: 40 }),
      ],
      [page()],
      assets,
    );
    expect(imageNeedsBake(s, s.nodes.get("nd_img")!)).toBe(true);
    const { png } = exportedBitmap(s, "nd_f");
    expect(png).not.toBeNull();
    // the whole SECRET bottom half lies outside the ellipse → fully transparent, RGB zeroed too
    expect(png!.all.some((p) => p[0] === SECRET[0] && p[1] === SECRET[1] && p[2] === SECRET[2])).toBe(false);
    expect(png!.at(20, 30)).toEqual([0, 0, 0, 0]);
    expect(png!.at(0, 0)).toEqual([0, 0, 0, 0]); // ellipse corner region
    expect(png!.at(20, 10)).toEqual([...SHOWN, 255]); // ellipse centre stays
  });

  it("a mask shape's own offset is honoured (mask moved down covers only the SECRET band)", () => {
    const s = scene(
      [
        node("frame", "nd_f", "pg_1", "V", { w: 40, h: 40, maskId: "nd_m" }),
        node("rect", "nd_m", "nd_f", "V", { x: 0, y: 4, w: 40, h: 12 }),
        node("image", "nd_img", "nd_f", "k", { w: 40, h: 40 }),
      ],
      [page()],
      assets,
    );
    const { png } = exportedBitmap(s, "nd_f");
    expect(png!.at(20, 2)).toEqual([0, 0, 0, 0]);
    expect(png!.at(20, 10)).toEqual([...SHOWN, 255]);
    expect(png!.at(20, 30)).toEqual([0, 0, 0, 0]);
  });

  it("a clipping frame with rounded corners: the cut-off corners are RGBA 0", () => {
    const s = scene(
      [node("frame", "nd_f", "pg_1", "V", { w: 40, h: 40, clip: true, radius: [12, 12, 12, 12] }), node("image", "nd_img", "nd_f", "V", { w: 40, h: 40 })],
      [page()],
      assets,
    );
    expect(imageNeedsBake(s, s.nodes.get("nd_img")!)).toBe(true);
    const { png } = exportedBitmap(s, "nd_f");
    expect(png!.at(0, 0)).toEqual([0, 0, 0, 0]);
    expect(png!.at(39, 39)).toEqual([0, 0, 0, 0]);
    expect(png!.at(1, 38)).toEqual([0, 0, 0, 0]);
    expect(png!.at(20, 5)).toEqual([...SHOWN, 255]);
    expect(png!.at(20, 35)).toEqual([...SECRET, 255]); // inside the rounded box: visible, kept
  });

  it("a mask that cannot be rasterised safely (malformed path data) drops the image from the export instead of leaking it", () => {
    // round 3: well-formed free paths are rasterised (round3 test); only unparseable path data drops the image
    const s = scene(
      [
        node("frame", "nd_f", "pg_1", "V", { w: 40, h: 40, maskId: "nd_m" }),
        node("path", "nd_m", "nd_f", "V", { w: 40, h: 20, d: "M0 0 L40 0 L20" }),
        node("image", "nd_img", "nd_f", "k", { w: 40, h: 40 }),
      ],
      [page()],
      assets,
    );
    expect(imageNeedsBake(s, s.nodes.get("nd_img")!)).toBe(true);
    expect(imageBakePlan(s, "nd_img", 1)).toBeNull();
    const { svg, png } = exportedBitmap(s, "nd_f");
    expect(png).toBeNull();
    expect(svg).not.toContain("<image");
  });
});
