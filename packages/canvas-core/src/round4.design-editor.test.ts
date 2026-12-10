/**
 * Track 5 · Astra 6.2 closing round · #4 hosted raster formats: the image-mode scene and the server AI path decode the
 * same header set as the editor entry — PNG / JPEG / WebP / GIF / BMP / AVIF — and accept them as bitmap asset mimes.
 */
import { describe, expect, it } from "vitest";
import { imageDimensionsOf, imageEditScene, type ImageMime } from "./image/image-scene.ts";
import { ASSET_MIMES, validateAsset } from "./model/validate.ts";

function bmp(w: number, h: number, coreHeader = false): Uint8Array {
  const b = Buffer.alloc(coreHeader ? 26 : 54);
  b.write("BM", 0, "latin1");
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(b.length, 10);
  if (coreHeader) {
    b.writeUInt32LE(12, 14);
    b.writeUInt16LE(w, 18);
    b.writeUInt16LE(h, 20);
  } else {
    b.writeUInt32LE(40, 14);
    b.writeInt32LE(w, 18);
    b.writeInt32LE(-h, 22); // top-down
  }
  return new Uint8Array(b);
}
function avif(w: number, h: number): Uint8Array {
  const ftyp = Buffer.alloc(20);
  ftyp.writeUInt32BE(20, 0);
  ftyp.write("ftypavif", 4, "latin1");
  ftyp.write("mif1", 16, "latin1");
  const ispe = Buffer.alloc(20);
  ispe.writeUInt32BE(20, 0);
  ispe.write("ispe", 4, "latin1");
  ispe.writeUInt32BE(w, 12);
  ispe.writeUInt32BE(h, 16);
  return new Uint8Array(Buffer.concat([ftyp, Buffer.alloc(12), ispe]));
}

describe("#4 hosted raster formats in the image scene", () => {
  it("reads BMP (info + core headers, top-down) and AVIF (ispe) sizes", () => {
    expect(imageDimensionsOf(bmp(64, 32))).toEqual({ mime: "image/bmp", w: 64, h: 32 });
    expect(imageDimensionsOf(bmp(5, 7, true))).toEqual({ mime: "image/bmp", w: 5, h: 7 });
    expect(imageDimensionsOf(avif(1920, 1080))).toEqual({ mime: "image/avif", w: 1920, h: 1080 });
    const notAvif = avif(10, 10);
    notAvif.set(Buffer.from("isom"), 8);
    expect(imageDimensionsOf(notAvif)).toBeNull();
    expect(imageDimensionsOf(new Uint8Array(Buffer.from("BMxx")))).toBeNull();
  });

  it("bmp / avif are bitmap asset mimes and build an image-mode scene", () => {
    for (const mime of ["image/bmp", "image/avif"] as ImageMime[]) {
      expect(ASSET_MIMES).toContain(mime);
      expect(validateAsset({ id: "as_x", attachmentId: "att_x", name: "x", mime, w: 2, h: 2 }).ok, mime).toBe(true);
      const s = imageEditScene({ attachmentId: "att_x", name: "x", mime, w: 4, h: 3 });
      expect([...s.assets.values()][0]!.mime).toBe(mime);
    }
  });
});
