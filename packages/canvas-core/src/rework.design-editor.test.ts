/**
 * Track 5 · Astra rework (canvas-core): exported bitmaps carry only the visible (cropped / pixelated) pixels,
 * scene integrity is checked strictly before a review revert is saved, dependent entities revert together,
 * concurrent edits merge per entity, and image file docs share one image-mode scene builder.
 */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { asset, node, page, scene } from "./testing/fixtures.ts";
import { bakeImagePixels, encodePngRgba, imageBakePlan, imageNeedsBake } from "./export/bake.ts";
import { sceneToSvg } from "./serialize/svg.ts";
import { parseScene, serializeScene } from "./serialize/canonical.ts";
import { checkDesignIntegrity, designHunkJoin } from "./review/integrity.ts";
import { mergeScenes3 } from "./ops/merge3.ts";
import { IMAGE_FRAME_ID, IMAGE_NODE_ID, imageDimensionsOf, imageEditScene } from "./image/image-scene.ts";
import type { DesignScene } from "./model/types.ts";

/** decodes the stored-deflate PNGs `encodePngRgba` writes (RGBA, filter 0) */
function decodePng(bytes: Uint8Array): { w: number; h: number; px: number[][] } {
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
  const px: number[][] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.push([...raw.subarray(y * (w * 4 + 1) + 1 + x * 4, y * (w * 4 + 1) + 1 + x * 4 + 4)]);
  return { w, h, px };
}

/** 40×40 source: SECRET red outside the crop, a fine black/white checker inside it */
function source(): { data: Uint8ClampedArray; width: number; height: number } {
  const width = 40;
  const height = 40;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const inCrop = x >= 10 && x < 30 && y >= 10 && y < 30;
      const v = (x + y) % 2 ? 255 : 0;
      data.set(inCrop ? [v, v, v, 255] : [251, 7, 3, 255], (y * width + x) * 4);
    }
  return { data, width, height };
}

function cropMosaicScene(): DesignScene {
  return scene(
    [
      node("frame", "nd_f", "pg_1", "V", { w: 20, h: 20 }),
      node("image", "nd_img", "nd_f", "V", { x: 0, y: 0, w: 20, h: 20, crop: { x: 10, y: 10, w: 20, h: 20 } }),
      node("mosaic", "nd_mz", "nd_f", "k", { targetId: "nd_img", x: 0, y: 0, w: 10, h: 20, cell: 10 }),
    ],
    [page()],
    [{ ...asset("as_1", "att_1"), w: 40, h: 40 }],
  );
}

describe("export bake: only visible pixels leave the editor", () => {
  it("plan: crop source rect, output size, mosaic rect in output pixels", () => {
    const plan = imageBakePlan(cropMosaicScene(), "nd_img", 1)!;
    expect(plan).toMatchObject({ assetId: "as_1", crop: { x: 10, y: 10, w: 20, h: 20 }, outW: 20, outH: 20 });
    expect(plan.mosaics).toEqual([{ x: 0, y: 0, w: 10, h: 20, cell: 10 }]);
    expect(imageNeedsBake(cropMosaicScene(), cropMosaicScene().nodes.get("nd_img")!)).toBe(true);
  });

  it("baked pixels contain nothing from outside the crop and no original pattern under the mosaic", () => {
    const s = cropMosaicScene();
    const out = bakeImagePixels(imageBakePlan(s, "nd_img", 1)!, source());
    expect([out.width, out.height]).toEqual([20, 20]);
    const px = (x: number, y: number) => [...out.data.subarray((y * 20 + x) * 4, (y * 20 + x) * 4 + 4)];
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) expect(px(x, y).slice(0, 3)).not.toEqual([251, 7, 3]);
    // left half pixelated: one flat cell value, never the 0 / 255 checker
    for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) expect(px(x, y)).toEqual(px(0, 0));
    expect(px(0, 0)[0]).toBeGreaterThan(60);
    expect(px(0, 0)[0]).toBeLessThan(200);
    // right half untouched checker
    expect([px(15, 15)[0], px(16, 15)[0]].sort()).toEqual([0, 255]);
  });

  it("ancestor frame clip removes pixels the frame hides", () => {
    const s = scene([node("frame", "nd_f", "pg_1", "V", { w: 10, h: 10, clip: true }), node("image", "nd_img", "nd_f", "V", { x: 0, y: 0, w: 40, h: 40 })], [page()], [{ ...asset(), w: 40, h: 40 }]);
    const out = bakeImagePixels(imageBakePlan(s, "nd_img", 1)!, source());
    expect(out.data[(20 * 40 + 20) * 4 + 3]).toBe(0); // outside the 10×10 frame → transparent
    expect(out.data[(5 * 40 + 5) * 4 + 3]).toBe(255);
  });

  it("encodePngRgba writes a valid PNG of exactly those pixels", () => {
    const img = bakeImagePixels(imageBakePlan(cropMosaicScene(), "nd_img", 1)!, source());
    const png = decodePng(encodePngRgba(img));
    expect([png.w, png.h]).toEqual([20, 20]);
    expect(png.px[15 * 20 + 15]).toEqual([...img.data.subarray((15 * 20 + 15) * 4, (15 * 20 + 15) * 4 + 4)]);
    expect(png.px.some((p) => p[0] === 251 && p[1] === 7 && p[2] === 3)).toBe(false);
  });

  it("sceneToSvg never embeds the full source of a cropped / mosaicked image; it embeds the baked bitmap instead", () => {
    const s = cropMosaicScene();
    const full = "data:image/png;base64,RlVMTA==";
    const unbaked = sceneToSvg(s, { frameId: "nd_f", assetHref: () => full });
    expect(unbaked).not.toContain(full);
    const baked = "data:image/png;base64,QkFLRUQ=";
    const svg = sceneToSvg(s, { frameId: "nd_f", assetHref: () => full, bakedImageHref: (n) => (n.id === "nd_img" ? baked : null) });
    expect(svg).toContain(baked);
    expect(svg).not.toContain(full);
    expect(svg).not.toMatch(/viewBox="10 10/); // no crop window over a bigger bitmap
    expect(svg).not.toContain('fill="#808080"'); // the mosaic is inside the baked pixels
    // an untouched image may still embed its source
    const plain = scene([node("frame", "nd_f", "pg_1", "V", { w: 640, h: 480 }), node("image", "nd_img", "nd_f", "V", { w: 640, h: 480 })], [page()], [asset()]);
    expect(sceneToSvg(plain, { frameId: "nd_f", assetHref: () => full })).toContain(full);
  });
});

describe("review integrity: a revert that would orphan / drop entities is detected", () => {
  const base = () => scene([node("frame", "nd_f", "pg_1", "V"), node("rect", "nd_r", "nd_f", "V")], [page()], []);

  it("strict check: orphans, dropped bitmaps and broken masks are reported, valid scenes pass", () => {
    expect(checkDesignIntegrity(serializeScene(base()))).toEqual({ ok: true });
    const orphan = serializeScene(base()).split("\n").filter((l) => !l.includes('"id":"nd_f"')).join("\n");
    expect(checkDesignIntegrity(orphan)).toMatchObject({ ok: false, code: "DANGLING_REF", ids: ["nd_r"] });
    const img = scene([node("frame", "nd_f", "pg_1", "V"), node("image", "nd_i", "nd_f", "V")], [page()], [asset()]);
    const noAsset = serializeScene(img).split("\n").filter((l) => !l.startsWith('{"t":"asset"')).join("\n");
    expect(checkDesignIntegrity(noAsset)).toMatchObject({ ok: false, code: "DANGLING_REF", ids: ["nd_i"] });
    expect(checkDesignIntegrity("<html></html>")).toEqual({ ok: true }); // legacy HTML is not judged here
    expect(checkDesignIntegrity('{"v":1,"kind":"3pace-design"}\n{"t":"node",broken')).toMatchObject({ ok: false, code: "BAD_LINE" });
  });

  it("join rule: an inserted child joins its inserted parent, a deleted child its deleted parent, a moved node its new parent", () => {
    const frame = serializeScene(scene([node("frame", "nd_new", "pg_1", "V")], [page()], [])).split("\n").find((l) => l.includes("nd_new"))!;
    const child = serializeScene(scene([node("frame", "nd_new", "pg_1", "V"), node("rect", "nd_c", "nd_new", "V")], [page()], [])).split("\n").find((l) => l.includes('"id":"nd_c"'))!;
    expect(designHunkJoin({ oldLines: [], newLines: [frame] }, { oldLines: [], newLines: [child] })).toBe(true);
    expect(designHunkJoin({ oldLines: [frame], newLines: [] }, { oldLines: [child], newLines: [] })).toBe(true);
    const other = child.replace("nd_new", "nd_f");
    expect(designHunkJoin({ oldLines: [], newLines: [frame] }, { oldLines: [], newLines: [other] })).toBe(false);
    expect(designHunkJoin({ oldLines: [], newLines: [frame] }, { oldLines: [other], newLines: [child] })).toBe(true);
  });
});

describe("3-way entity merge (edits made while an AI / remote update landed)", () => {
  const base = () => scene([node("frame", "nd_f", "pg_1", "V"), node("rect", "nd_a", "nd_f", "V"), node("rect", "nd_b", "nd_f", "k")], [page()], []);
  const edit = (s: DesignScene, id: string, props: Record<string, unknown>) => {
    const c = parseScene(serializeScene(s)).scene;
    c.nodes.set(id, { ...c.nodes.get(id)!, ...props } as never);
    return c;
  };

  it("disjoint changes merge; both sides kept", () => {
    const local = edit(base(), "nd_a", { x: 40 });
    const remote = edit(base(), "nd_b", { y: 70 });
    const r = mergeScenes3(base(), local, remote);
    expect(r.conflicts).toEqual([]);
    expect(r.scene.nodes.get("nd_a")!.x).toBe(40);
    expect(r.scene.nodes.get("nd_b")!.y).toBe(70);
  });

  it("the same entity changed differently on both sides is a conflict (local draft wins in the result, reported)", () => {
    const r = mergeScenes3(base(), edit(base(), "nd_a", { x: 1 }), edit(base(), "nd_a", { x: 2 }));
    expect(r.conflicts).toEqual(["node:nd_a"]);
    expect(r.scene.nodes.get("nd_a")!.x).toBe(1);
  });

  it("remote delete vs local edit is a conflict; remote insert is taken; merged scene stays valid", () => {
    const remote = parseScene(serializeScene(base())).scene;
    remote.nodes.delete("nd_a");
    remote.nodes.set("nd_n", node("rect", "nd_n", "nd_f", "z"));
    const r = mergeScenes3(base(), edit(base(), "nd_a", { x: 9 }), remote);
    expect(r.conflicts).toEqual(["node:nd_a"]);
    expect(r.scene.nodes.has("nd_n")).toBe(true);
    expect(checkDesignIntegrity(serializeScene(r.scene))).toEqual({ ok: true });
  });
});

describe("image file docs: one image-mode scene builder (desktop editor and server AI writes)", () => {
  it("builds the artboard + bitmap scene from the doc's attachment", () => {
    const s = imageEditScene({ attachmentId: "att_9", name: "shot.png", mime: "image/png", w: 300, h: 200 }, "doc_img");
    expect(s.mode).toBe("image");
    expect(s.meta.sourceDocId).toBe("doc_img");
    expect(s.nodes.get(IMAGE_FRAME_ID)).toMatchObject({ type: "frame", w: 300, h: 200 });
    expect(s.nodes.get(IMAGE_NODE_ID)).toMatchObject({ type: "image", assetId: "as_source" });
    expect([...s.assets.values()][0]!.attachmentId).toBe("att_9");
  });

  it("imageDimensionsOf reads PNG / JPEG / WebP / GIF headers and rejects garbage", () => {
    const png = encodePngRgba({ data: new Uint8ClampedArray(3 * 2 * 4), width: 3, height: 2 });
    expect(imageDimensionsOf(png)).toEqual({ mime: "image/png", w: 3, h: 2 });
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 7, 0, 5, 0]);
    expect(imageDimensionsOf(gif)).toEqual({ mime: "image/gif", w: 7, h: 5 });
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 9, 0, 12, 3]);
    expect(imageDimensionsOf(jpeg)).toEqual({ mime: "image/jpeg", w: 12, h: 9 });
    expect(imageDimensionsOf(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});
