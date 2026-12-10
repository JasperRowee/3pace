/**
 * Image editing mode: any bitmap opens as an image-mode scene — one artboard sized to the bitmap holding the
 * bitmap; crop / rotate / resize are ops on that artboard (undoable), annotations / mosaics / masks are ordinary
 * nodes on top. Saving rasterises the artboard losslessly (PNG / WebP) as a new attachment revision.
 */
import { IMAGE_FRAME_ID, IMAGE_NODE_ID, imageEditScene, isDesignContent, newId, parseScene, type DesignOp, type DesignScene, type ImageSceneSource } from "@3pace/canvas-core";
import { hostedImageDocMime, type HostedImageMime } from "@3pace/shared";

export { IMAGE_FRAME_ID, IMAGE_NODE_ID };
export type ImageSource = ImageSceneSource;

/** Fresh artboard + bitmap scene (same builder the server uses for AI writes on image docs). */
export function imageEditorScene(src: ImageSource, docId?: string): DesignScene {
  return imageEditScene(src, docId);
}

/**
 * Edit layers of an image doc: the stored image-mode scene when it is built over the CURRENT bitmap; anything else
 * (empty, layers of an older revision — those were burned in — or foreign text) starts from a fresh scene.
 */
export function imageLayersScene(content: string | null | undefined, src: ImageSource, docId?: string): DesignScene {
  const text = content ?? "";
  if (isDesignContent(text)) {
    const { scene } = parseScene(text);
    if (scene.mode === "image" && [...scene.assets.values()].some((a) => a.attachmentId === src.attachmentId)) return scene;
  }
  return imageEditorScene(src, docId);
}

/** Content the layers may be autosaved into: empty or an image-mode scene (never user text). */
export function imageLayersWritable(content: string | null | undefined): boolean {
  const text = content ?? "";
  return !text.trim() || isDesignContent(text);
}

const artboard = (s: DesignScene) => s.nodes.get(IMAGE_FRAME_ID) ?? [...s.nodes.values()].find((n) => n.type === "frame");

/** Rotate the whole picture by a multiple of 90° (the artboard swaps its sides; content rotates around its centre). */
export function rotateArtboardOps(s: DesignScene, degrees: 90 | -90 | 180): DesignOp[] {
  const f = artboard(s);
  if (!f) return [];
  const swap = degrees !== 180;
  const nw = swap ? f.h : f.w;
  const nh = swap ? f.w : f.h;
  const ops: DesignOp[] = [{ op: "set_props", id: f.id, props: { w: nw, h: nh } }];
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad));
  const sin = Math.round(Math.sin(rad));
  for (const n of s.nodes.values()) {
    if (n.parentId !== f.id) continue;
    // rotate the node's origin around the old centre, then move into the new frame
    const px = n.x - f.w / 2;
    const py = n.y - f.h / 2;
    const x = px * cos - py * sin + nw / 2;
    const y = px * sin + py * cos + nh / 2;
    ops.push({ op: "set_props", id: n.id, props: { x, y, rotation: (((n.rotation + degrees) % 360) + 360) % 360 } });
  }
  return ops;
}

/** Resize the picture: the artboard and everything on it scale to `w × h`. */
export function resizeArtboardOps(s: DesignScene, w: number, h: number): DesignOp[] {
  const f = artboard(s);
  if (!f || w < 1 || h < 1) return [];
  const sx = w / f.w;
  const sy = h / f.h;
  const ops: DesignOp[] = [{ op: "set_props", id: f.id, props: { w, h } }];
  for (const n of s.nodes.values()) {
    if (n.parentId !== f.id) continue;
    ops.push({ op: "set_props", id: n.id, props: { x: n.x * sx, y: n.y * sy, w: Math.max(1, n.w * sx), h: Math.max(1, n.h * sy) } });
  }
  return ops;
}

/** Apply a crop (source pixels) to the bitmap and fit the artboard to it. */
export function cropOps(s: DesignScene, imageId: string, crop: { x: number; y: number; w: number; h: number }): DesignOp[] {
  const img = s.nodes.get(imageId);
  const f = artboard(s);
  if (!img || img.type !== "image" || !f || crop.w < 1 || crop.h < 1) return [];
  const cur = img.crop ?? { x: 0, y: 0, w: s.assets.get(img.assetId)?.w ?? img.w, h: s.assets.get(img.assetId)?.h ?? img.h };
  const scale = img.w / cur.w;
  const w = Math.max(1, Math.round(crop.w * scale));
  const h = Math.max(1, Math.round(crop.h * scale));
  const ops: DesignOp[] = [
    { op: "set_props", id: img.id, props: { crop, x: 0, y: 0, w, h } },
    { op: "set_props", id: f.id, props: { w, h } },
  ];
  // annotations keep their place relative to the picture
  const dx = (crop.x - cur.x) * scale;
  const dy = (crop.y - cur.y) * scale;
  for (const n of s.nodes.values()) {
    if (n.parentId === f.id && n.id !== img.id) ops.push({ op: "set_props", id: n.id, props: { x: n.x - dx, y: n.y - dy } });
  }
  return ops;
}

export function newAnnotationId(): string {
  return newId("nd");
}

/** Hosted raster formats (the shared decision, also used by the server's `/image-revision`). */
export type EditableImageMime = HostedImageMime;

/**
 * Raster file docs that open in image editing mode: the hosted formats PNG / JPEG / WebP / GIF (first frame) / BMP /
 * AVIF, decided by `hostedImageDocMime` (@3pace/shared) — the SAME function the server's revision route uses, so a
 * doc that opens here can always be saved, and SVG (active content) / HEIC / TIFF never open. The server validates the
 * actual bytes again on save, and every save is a new attachment (the original stays restorable).
 */
export function editableImageOf(doc: { kind: string; fileAttachmentId?: string | null; fileMime?: string | null; fileName?: string | null; title?: string }): { attachmentId: string; mime: EditableImageMime; name: string } | null {
  const mime = hostedImageDocMime(doc);
  if (!mime || !doc.fileAttachmentId) return null;
  return { attachmentId: doc.fileAttachmentId, mime, name: doc.fileName || doc.title || "image" };
}

/**
 * Lossless save format: a WebP source stays WebP (lossless VP8L — the editor falls back to PNG when the encoder did not
 * produce VP8L, see `isLosslessWebp`); every other source is saved as PNG. The server fully verifies both.
 */
export function imageSaveMime(src: EditableImageMime | ImageSource["mime"]): "image/png" | "image/webp" {
  return src === "image/webp" ? "image/webp" : "image/png";
}

/** A complete RIFF/WEBP file whose image bitstream is lossless VP8L (simple, or VP8X + VP8L); never lossy VP8. */
export function isLosslessWebp(b: Uint8Array): boolean {
  const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
  const u32 = (i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
  if (b.length < 20 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP" || u32(4) !== b.length - 8) return false;
  let image: string | null = null;
  for (let off = 12; off < b.length; ) {
    if (off + 8 > b.length) return false;
    const type = ascii(off, 4);
    const len = u32(off + 4);
    if (off + 8 + len + (len & 1) > b.length) return false;
    if (type === "VP8 " || type === "VP8L" || type === "ALPH" || type === "ANMF") {
      if (image) return false;
      image = type;
    }
    off += 8 + len + (len & 1);
  }
  return image === "VP8L";
}

/**
 * Edits that would be lost on leaving: the layers differ from the untouched image AND from what the last
 * successful 保存 burned into the bitmap (`burnedContent`, null before any save).
 */
export function imageHasUnsavedEdits(content: string, pristine: string, burnedContent: string | null): boolean {
  return content !== pristine && content !== burnedContent;
}
