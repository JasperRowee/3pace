/**
 * Lossless export: PNG / WebP rasterised by the konva stage at 1:1 (or a pixel ratio), SVG by the pure
 * `sceneToSvg` with bitmaps inlined as data URLs (self-contained, inert — no scripts, no remote refs). Cropped /
 * mosaicked / adjusted / clipped images are BAKED first: only the pixels the editor shows are embedded, never the
 * full source (an image that cannot be baked is left out).
 */
import { bakeImagePixels, encodePngRgba, imageBakePlan, imageNeedsBake, sceneToSvg, type DesignAsset, type DesignScene, type RgbaImage } from "@3pace/canvas-core";
import type { DesignStage } from "@3pace/canvas-core/render";

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** A download file name stem: no path separators / reserved chars / controls, no dot-segments or leading / trailing dots. */
export function safeFileBase(name: string): string {
  const base = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\.{2,}/g, ".")
    .trim()
    .replace(/^[.\s_]+|[.\s]+$/g, "")
    .slice(0, 120)
    .replace(/[.\s]+$/g, "");
  return base || "design";
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function exportRaster(stage: DesignStage, frameId: string, mime: "image/png" | "image/webp", pixelRatio = 1): Promise<Blob> {
  return stage.exportRaster(frameId, { mime, pixelRatio });
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Highest export resolution per baked image: the source pixels it shows (≥ 1×, ≤ 4×). */
function bakeRatio(scene: DesignScene, nodeId: string): number {
  const n = scene.nodes.get(nodeId);
  const plan = imageBakePlan(scene, nodeId, 1);
  if (!n || !plan || n.w <= 0 || n.h <= 0) return 1;
  return Math.min(4, Math.max(1, Math.min(plan.crop.w / n.w, plan.crop.h / n.h)));
}

/**
 * PNG data URLs of every image that needs baking (visible pixels only). `decode` returns the asset's RGBA pixels;
 * an image whose source cannot be decoded gets no entry (and is therefore left out of the SVG).
 */
export async function bakedImageHrefs(scene: DesignScene, decode: (asset: DesignAsset) => Promise<RgbaImage | null>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const decoded = new Map<string, RgbaImage | null>();
  for (const n of scene.nodes.values()) {
    if (n.type !== "image" || !imageNeedsBake(scene, n)) continue;
    const asset = scene.assets.get(n.assetId);
    if (!asset) continue;
    if (!decoded.has(asset.id)) decoded.set(asset.id, await decode(asset).catch(() => null));
    const src = decoded.get(asset.id);
    const plan = imageBakePlan(scene, n.id, bakeRatio(scene, n.id));
    if (!src || !plan) continue;
    out.set(n.id, `data:image/png;base64,${bytesToBase64(encodePngRgba(bakeImagePixels(plan, src)))}`);
  }
  return out;
}

async function decodeBlobPixels(blob: Blob): Promise<RgbaImage | null> {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
    return { data: img.data, width: img.width, height: img.height };
  } finally {
    bmp.close();
  }
}

/** Self-contained SVG: untouched bitmaps are inlined from their blob URLs, edited ones as baked PNGs. */
export async function exportSvg(scene: DesignScene, target: { frameId?: string; pageId?: string }, blobUrlFor: (attachmentId: string) => string | null): Promise<Blob> {
  const blobs = new Map<string, Blob>();
  const blobOf = async (a: DesignAsset): Promise<Blob | null> => {
    if (blobs.has(a.id)) return blobs.get(a.id)!;
    const u = blobUrlFor(a.attachmentId);
    if (!u) return null;
    try {
      const blob = await (await fetch(u)).blob();
      if (!/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) return null;
      blobs.set(a.id, blob);
      return blob;
    } catch {
      return null; // missing bitmap: exported without it
    }
  };
  const baked = await bakedImageHrefs(scene, async (a) => {
    const blob = await blobOf(a);
    return blob ? decodeBlobPixels(blob) : null;
  });
  const inline = new Map<string, string>();
  const needsSource = new Set<string>();
  for (const n of scene.nodes.values()) if (n.type === "image" && !imageNeedsBake(scene, n)) needsSource.add(n.assetId);
  for (const a of scene.assets.values()) {
    if (!needsSource.has(a.id)) continue;
    const blob = await blobOf(a);
    if (blob) inline.set(a.id, `data:${blob.type};base64,${await blobToBase64(blob)}`);
  }
  const svg = sceneToSvg(scene, { ...target, assetHref: (a) => inline.get(a.id) ?? null, bakedImageHref: (n) => baked.get(n.id) ?? null });
  return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${svg}`], { type: "image/svg+xml" });
}
