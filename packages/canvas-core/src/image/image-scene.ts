/**
 * Image file docs edit as an image-mode scene: one artboard sized to the bitmap holding the bitmap; annotations /
 * mosaics / masks are ordinary nodes on top. Shared by the desktop image editor and the server AI write path so both
 * agree on ids. `imageDimensionsOf` reads PNG / JPEG / WebP / GIF / BMP / AVIF headers (pure, no decoding).
 */
import { emptyScene } from "../serialize/canonical.ts";
import type { DesignScene, FrameNode, ImageNode } from "../model/types.ts";

export const IMAGE_PAGE_ID = "pg_image";
export const IMAGE_FRAME_ID = "nd_artboard";
export const IMAGE_NODE_ID = "nd_bitmap";
export const IMAGE_ASSET_ID = "as_source";

/** Hosted raster formats the image editor and the server AI path both accept (Chromium decodes all of them). */
export type ImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/bmp" | "image/avif";

export interface ImageSceneSource {
  attachmentId: string;
  name: string;
  mime: ImageMime;
  w: number;
  h: number;
}

export function imageEditScene(src: ImageSceneSource, sourceDocId?: string): DesignScene {
  const s = emptyScene("image", IMAGE_PAGE_ID);
  if (sourceDocId && /^[A-Za-z0-9_.-]{1,200}$/.test(sourceDocId)) s.meta.sourceDocId = sourceDocId;
  const name = src.name.slice(0, 200);
  s.assets.set(IMAGE_ASSET_ID, { id: IMAGE_ASSET_ID, attachmentId: src.attachmentId, name, mime: src.mime, w: src.w, h: src.h });
  const base = { rotation: 0, opacity: 1, visible: true, locked: false } as const;
  const frame: FrameNode = { ...base, id: IMAGE_FRAME_ID, type: "frame", parentId: IMAGE_PAGE_ID, z: "V", name: name || "图片", x: 0, y: 0, w: src.w, h: src.h, fills: [], clip: true, radius: [0, 0, 0, 0], preset: "free" };
  const image: ImageNode = { ...base, id: IMAGE_NODE_ID, type: "image", parentId: IMAGE_FRAME_ID, z: "V", name: "原图", x: 0, y: 0, w: src.w, h: src.h, fills: [], assetId: IMAGE_ASSET_ID };
  s.nodes.set(frame.id, frame);
  s.nodes.set(image.id, image);
  return s;
}

const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

export function imageDimensionsOf(b: Uint8Array): { mime: ImageMime; w: number; h: number } | null {
  const ok = (mime: ImageMime, w: number, h: number) => (w > 0 && h > 0 ? { mime, w, h } : null);
  if (b.length >= 24 && u32be(b, 0) === 0x89504e47 && u32be(b, 4) === 0x0d0a1a0a && ascii(b, 12, 4) === "IHDR") return ok("image/png", u32be(b, 16), u32be(b, 20));
  if (b.length >= 10 && ascii(b, 0, 4) === "GIF8") return ok("image/gif", u16le(b, 6), u16le(b, 8));
  if (b.length >= 30 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
    const fmt = ascii(b, 12, 4);
    if (fmt === "VP8X") return ok("image/webp", u24le(b, 24) + 1, u24le(b, 27) + 1);
    if (fmt === "VP8L" && b[20] === 0x2f) {
      const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
      return ok("image/webp", (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (fmt === "VP8 " && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok("image/webp", u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
    return null;
  }
  if (b.length >= 26 && ascii(b, 0, 2) === "BM") {
    const dib = b[14]! | (b[15]! << 8) | (b[16]! << 16) | (b[17]! << 24);
    if (dib === 12) return ok("image/bmp", u16le(b, 18), u16le(b, 20));
    if (dib < 40 || b.length < 26) return null;
    const i32 = (o: number) => b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24);
    return ok("image/bmp", i32(18), Math.abs(i32(22)));
  }
  if (b.length >= 16 && ascii(b, 4, 4) === "ftyp") {
    // ISO-BMFF: an AVIF brand (major or compatible) and the primary item's `ispe` (image spatial extents) property
    const ftypLen = u32be(b, 0);
    const brands: string[] = [];
    for (let o = 8; o + 4 <= Math.min(ftypLen, b.length); o += 4) if (o !== 12) brands.push(ascii(b, o, 4));
    if (!brands.some((x) => x === "avif" || x === "avis")) return null;
    for (let i = ftypLen; i + 16 <= b.length; i++) {
      if (b[i] === 0x69 && ascii(b, i, 4) === "ispe") return ok("image/avif", u32be(b, i + 8), u32be(b, i + 12));
    }
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 3 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1]!;
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return i + 8 < b.length ? ok("image/jpeg", u16be(b, i + 7), u16be(b, i + 5)) : null;
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) {
        i += 2;
        continue;
      }
      i += 2 + u16be(b, i + 2);
    }
  }
  return null;
}
