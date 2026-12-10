/**
 * Track 5 · Astra rework round 3 (#1): the exported bitmap is a function of the VISIBLE pixels only.
 *  - blur and mosaic sample only pixels inside the visible region (mask / clip computed first), so changing the
 *    colour of a masked-out area leaves every exported byte unchanged;
 *  - a free path mask is rasterised with the same geometry as the Konva clip (path scaled vw/vh → w/h, nonzero
 *    fill rule, curves flattened), so the visible part of the image stays in the SVG.
 */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { asset, node, page, scene } from "./testing/fixtures.ts";
import { bakeImagePixels, encodePngRgba, imageBakePlan, type RgbaImage } from "./export/bake.ts";
import { sceneToSvg } from "./serialize/svg.ts";
import type { DesignScene, ImageNode } from "./model/types.ts";

const SHOWN = [10, 200, 30];

function decodePng(bytes: Uint8Array) {
  const b = Buffer.from(bytes);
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
  return { w, h, at };
}

/** 40×40: top half SHOWN, bottom half `hidden` (the part the masks below cover) */
function source(hidden: number[]): RgbaImage {
  const data = new Uint8ClampedArray(40 * 40 * 4);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) data.set([...(y < 20 ? SHOWN : hidden), 255], (y * 40 + x) * 4);
  return { data, width: 40, height: 40 };
}

function exportSvg(s: DesignScene, src: RgbaImage): { svg: string; b64: string | null } {
  const svg = sceneToSvg(s, {
    frameId: "nd_f",
    assetHref: () => "data:image/png;base64,RlVMTA==",
    bakedImageHref: (n: ImageNode) => {
      const plan = imageBakePlan(s, n.id, 1);
      return plan ? `data:image/png;base64,${Buffer.from(encodePngRgba(bakeImagePixels(plan, src))).toString("base64")}` : null;
    },
  });
  const m = svg.match(/<image[^>]*href="data:image\/png;base64,([^"]+)"/);
  return { svg, b64: m ? m[1]! : null };
}
const assets = [{ ...asset("as_1", "att_1"), w: 40, h: 40 }];

/** mask = rect covering the top half (y 0..20): the bottom half is hidden */
const masked = (img: Record<string, unknown>, extra: DesignScene["nodes"] extends Map<string, infer N> ? N[] : never = []) =>
  scene(
    [
      node("frame", "nd_f", "pg_1", "V", { w: 40, h: 40, maskId: "nd_m" }),
      node("rect", "nd_m", "nd_f", "V", { x: 0, y: 0, w: 40, h: 20 }),
      node("image", "nd_img", "nd_f", "k", { w: 40, h: 40, ...img }),
      ...extra,
    ],
    [page()],
    assets,
  );

describe("export bake · hidden pixels never influence visible ones", () => {
  it("blur: changing only the masked-out colour leaves the exported bitmap byte-identical", () => {
    const s = masked({ adjust: { brightness: 0, contrast: 0, saturation: 0, blur: 3 } });
    const a = exportSvg(s, source([255, 0, 0])).b64;
    const b = exportSvg(s, source([0, 0, 255])).b64;
    expect(a).not.toBeNull();
    expect(a).toBe(b);
    // the visible edge row keeps the visible colour (no bleed from below)
    const png = decodePng(new Uint8Array(Buffer.from(a!, "base64")));
    expect(png.at(20, 19)).toEqual([...SHOWN, 255]);
    expect(png.at(20, 25)).toEqual([0, 0, 0, 0]);
  });

  it("mosaic straddling the mask edge: identical bytes for any masked-out colour, visible cells average visible pixels only", () => {
    const mz = node("mosaic", "nd_mz", "nd_f", "z", { x: 0, y: 10, w: 40, h: 20, targetId: "nd_img", cell: 20 });
    const s = masked({}, [mz]);
    const a = exportSvg(s, source([255, 0, 0])).b64;
    const b = exportSvg(s, source([0, 0, 255])).b64;
    expect(a).not.toBeNull();
    expect(a).toBe(b);
    const png = decodePng(new Uint8Array(Buffer.from(a!, "base64")));
    expect(png.at(5, 15)).toEqual([...SHOWN, 255]);
  });

  it("frame clip (rounded) + blur: what the rounded corner hides does not bleed in either", () => {
    const s = scene(
      [
        node("frame", "nd_f", "pg_1", "V", { w: 40, h: 20, clip: true, radius: [6, 6, 6, 6] }),
        node("image", "nd_img", "nd_f", "k", { w: 40, h: 40, adjust: { brightness: 0, contrast: 0, saturation: 0, blur: 2 } }),
      ],
      [page()],
      assets,
    );
    expect(exportSvg(s, source([255, 0, 0])).b64).toBe(exportSvg(s, source([0, 0, 255])).b64);
  });
});

describe("export bake · free path masks are rasterised like the Konva clip", () => {
  const triangle = () =>
    scene(
      [
        node("frame", "nd_f", "pg_1", "V", { w: 40, h: 40, maskId: "nd_m" }),
        // path space 40×20 drawn at 40×20 → a downward triangle over the top half
        node("path", "nd_m", "nd_f", "V", { x: 0, y: 0, w: 40, h: 20, d: "M0 0 L40 0 L20 20 Z", vw: 40, vh: 20 }),
        node("image", "nd_img", "nd_f", "k", { w: 40, h: 40 }),
      ],
      [page()],
      assets,
    );

  it("keeps the visible image in the SVG; pixels outside the path are RGBA 0", () => {
    const { svg, b64 } = exportSvg(triangle(), source([251, 7, 3]));
    expect(svg).toContain("<image");
    const png = decodePng(new Uint8Array(Buffer.from(b64!, "base64")));
    expect(png.at(20, 2)).toEqual([...SHOWN, 255]);
    expect(png.at(2, 18)).toEqual([0, 0, 0, 0]);
    expect(png.at(20, 30)).toEqual([0, 0, 0, 0]);
  });

  it("honours vw/vh scaling and the mask's own offset", () => {
    const s = scene(
      [
        node("frame", "nd_f", "pg_1", "V", { w: 40, h: 40, maskId: "nd_m" }),
        node("path", "nd_m", "nd_f", "V", { x: 10, y: 0, w: 20, h: 20, d: "M0 0 L10 0 L10 10 L0 10 Z", vw: 10, vh: 10 }),
        node("image", "nd_img", "nd_f", "k", { w: 40, h: 40 }),
      ],
      [page()],
      assets,
    );
    const png = decodePng(new Uint8Array(Buffer.from(exportSvg(s, source([251, 7, 3])).b64!, "base64")));
    expect(png.at(5, 5)).toEqual([0, 0, 0, 0]);
    expect(png.at(20, 10)).toEqual([...SHOWN, 255]);
    expect(png.at(35, 5)).toEqual([0, 0, 0, 0]);
  });

  it("nonzero fill rule: an oppositely wound inner contour is a hole; curves (C / Q / A) are supported", () => {
    const s = scene(
      [
        node("frame", "nd_f", "pg_1", "V", { w: 40, h: 40, maskId: "nd_m" }),
        node("path", "nd_m", "nd_f", "V", { w: 40, h: 40, d: "M0 0 L40 0 L40 40 L0 40 Z M10 10 L10 30 L30 30 L30 10 Z", vw: 40, vh: 40 }),
        node("image", "nd_img", "nd_f", "k", { w: 40, h: 40 }),
      ],
      [page()],
      assets,
    );
    const png = decodePng(new Uint8Array(Buffer.from(exportSvg(s, source(SHOWN)).b64!, "base64")));
    expect(png.at(5, 5)).toEqual([...SHOWN, 255]);
    expect(png.at(20, 20)).toEqual([0, 0, 0, 0]);

    for (const d of ["M0 20 C0 0 40 0 40 20 C40 40 0 40 0 20 Z", "M0 20 Q20 -20 40 20 Q20 60 0 20 Z", "M0 20 A20 20 0 1 1 40 20 A20 20 0 1 1 0 20 Z", "m0 20 h40 v20 h-40 z"]) {
      const c = scene(
        [
          node("frame", "nd_f", "pg_1", "V", { w: 40, h: 40, maskId: "nd_m" }),
          node("path", "nd_m", "nd_f", "V", { w: 40, h: 40, d, vw: 40, vh: 40 }),
          node("image", "nd_img", "nd_f", "k", { w: 40, h: 40 }),
        ],
        [page()],
        assets,
      );
      const plan = imageBakePlan(c, "nd_img", 1);
      expect(plan, d).not.toBeNull();
      const out = bakeImagePixels(plan!, source(SHOWN));
      const px = (x: number, y: number) => [...out.data.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 4)];
      expect(px(20, 25), d).toEqual([...SHOWN, 255]); // inside every shape
      expect(px(0, 0), d).toEqual([0, 0, 0, 0]); // outside every shape
    }
  });
});
