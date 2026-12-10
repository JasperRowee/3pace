/**
 * Export baking (pure): an image node is written out as ONLY the pixels the editor shows — the crop window
 * resampled to the node size, adjustments applied, mosaics pixelated into the bitmap and everything outside every
 * clipping ancestor frame made fully transparent (RGB zeroed too). Exporters embed the baked bitmap instead of the
 * source asset, so cropped-away or covered pixels never leave the editor. `encodePngRgba` writes a dependency-free
 * PNG (stored deflate) for the result.
 */
import { ancestorsOf } from "../model/tree.ts";
import type { CropRect, DesignNode, DesignScene, ImageAdjust, ImageNode } from "../model/types.ts";
import { flattenPath, insidePolysNonzero, type Poly } from "../geometry/path-flatten.ts";
import { adjustPixels } from "../render/mapping.ts";

export interface RgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** 2D affine [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f */
type Affine = [number, number, number, number, number, number];

export interface ImageBakePlan {
  imageId: string;
  assetId: string;
  /** source-pixel window that is shown */
  crop: CropRect;
  outW: number;
  outH: number;
  adjust?: ImageAdjust;
  /** blur radius in output pixels */
  blur: number;
  /** pixelated regions in output pixels (axis-aligned bounding boxes of each mosaic) */
  mosaics: Array<{ x: number; y: number; w: number; h: number; cell: number }>;
  /** output pixel → each clipping shape's local space (clipping frames, rounded frames, ancestor masks) */
  clips: ClipShape[];
}

/** A region the image is visible in: `m` maps into the shape's local box [0,w]×[0,h]. */
export interface ClipShape {
  m: Affine;
  w: number;
  h: number;
  kind: "rect" | "ellipse" | "path";
  /** rounded corners [tl, tr, br, bl] (rect only) */
  radius?: [number, number, number, number];
  /** path masks: flattened subpaths in the shape's local space (vw/vh already scaled to w/h), nonzero rule */
  polys?: Poly[];
}

const MAX_SIDE = 16384;

const mul = (p: Affine, q: Affine): Affine => [
  p[0] * q[0] + p[2] * q[1],
  p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3],
  p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4],
  p[1] * q[4] + p[3] * q[5] + p[5],
];
/** node-local → parent space */
const localToParent = (n: Pick<DesignNode, "x" | "y" | "rotation">): Affine => {
  const r = ((n.rotation || 0) * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, s, -s, c, n.x, n.y];
};
const invert = (m: Affine): Affine => {
  const det = m[0] * m[3] - m[1] * m[2] || 1;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
};
const apply = (m: Affine, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const hasAdjust = (a: ImageAdjust | undefined): a is ImageAdjust => !!a && !!(a.brightness || a.contrast || a.saturation || a.blur);

function fullCrop(scene: DesignScene, img: ImageNode): CropRect | null {
  const asset = scene.assets.get(img.assetId);
  return asset ? { x: 0, y: 0, w: asset.w, h: asset.h } : null;
}

function mosaicsOf(scene: DesignScene, img: ImageNode) {
  return [...scene.nodes.values()].filter((n): n is Extract<DesignNode, { type: "mosaic" }> => n.type === "mosaic" && n.visible && n.targetId === img.id && n.parentId === img.parentId);
}

const radiiOf = (r: unknown): [number, number, number, number] | undefined => {
  if (!Array.isArray(r)) return undefined;
  const v = [0, 1, 2, 3].map((i) => (Number.isFinite(r[i]) ? Math.max(0, Number(r[i])) : 0)) as [number, number, number, number];
  return v.some((x) => x > 0) ? v : undefined;
};

/**
 * image-local → every shape that clips it: clipping ancestor frames (with their rounded corners) and the mask
 * shape of every masking ancestor frame / group. `null` when a mask cannot be rasterised safely (free path,
 * missing / foreign mask node) — the caller must then not export the image at all.
 */
function clipChain(scene: DesignScene, img: ImageNode): ClipShape[] | null {
  const out: ClipShape[] = [];
  let m = localToParent(img); // image-local → current ancestor's local space
  for (const a of ancestorsOf(scene, img.id)) {
    if ((a.type === "frame" || a.type === "group") && a.maskId) {
      const mask = scene.nodes.get(a.maskId);
      if (!mask || mask.parentId !== a.id) return null;
      const toMask = mul(invert(localToParent(mask)), m);
      if (mask.type === "ellipse") out.push({ m: toMask, w: mask.w, h: mask.h, kind: "ellipse" });
      else if (mask.type === "rect") {
        const radius = radiiOf(mask.radius);
        out.push({ m: toMask, w: mask.w, h: mask.h, kind: "rect", ...(radius ? { radius } : {}) });
      } else if (mask.type === "path") {
        // same geometry as the Konva clip: Path2D(d) scaled vw/vh → w/h, nonzero fill rule
        const polys = flattenPath(mask.d);
        if (!polys) return null;
        const kx = mask.vw ? mask.w / mask.vw : 1;
        const ky = mask.vh ? mask.h / mask.vh : 1;
        out.push({ m: toMask, w: mask.w, h: mask.h, kind: "path", polys: polys.map((p) => p.map(([px, py]) => [px * kx, py * ky] as [number, number])) });
      } else return null;
    }
    if (a.type === "frame" && a.clip) {
      const radius = radiiOf(a.radius);
      out.push({ m, w: a.w, h: a.h, kind: "rect", ...(radius ? { radius } : {}) });
    }
    m = mul(localToParent(a), m);
  }
  return out;
}

/** point (local to the shape) inside the shape — same geometry as the SVG export / Konva clip */
function insideClip(c: ClipShape, u: number, v: number): boolean {
  if (c.kind === "path") return insidePolysNonzero(c.polys ?? [], u, v);
  if (!(u >= 0 && v >= 0 && u <= c.w && v <= c.h)) return false;
  if (c.kind === "ellipse") {
    const rx = c.w / 2;
    const ry = c.h / 2;
    if (rx <= 0 || ry <= 0) return false;
    const dx = (u - rx) / rx;
    const dy = (v - ry) / ry;
    return dx * dx + dy * dy <= 1;
  }
  if (!c.radius) return true;
  const max = Math.max(0, Math.min(c.w, c.h) / 2);
  const [tl, tr, br, bl] = c.radius.map((r) => Math.min(max, r)) as [number, number, number, number];
  const corner = (r: number, cx: number, cy: number, inCorner: boolean) => !inCorner || (u - cx) ** 2 + (v - cy) ** 2 <= r * r;
  return (
    corner(tl, tl, tl, u < tl && v < tl) &&
    corner(tr, c.w - tr, tr, u > c.w - tr && v < tr) &&
    corner(br, c.w - br, c.h - br, u > c.w - br && v > c.h - br) &&
    corner(bl, bl, c.h - bl, u < bl && v > c.h - bl)
  );
}

/** True when exporting this image must go through the bake (anything hidden: crop, mosaic, adjust, clipping). */
export function imageNeedsBake(scene: DesignScene, img: DesignNode): boolean {
  if (img.type !== "image") return false;
  const full = fullCrop(scene, img);
  if (!full) return false;
  const c = img.crop;
  if (c && (c.x > 0 || c.y > 0 || c.w < full.w || c.h < full.h)) return true;
  if (hasAdjust(img.adjust) || mosaicsOf(scene, img).length > 0) return true;
  const chain = clipChain(scene, img);
  if (!chain) return true; // unsafe mask: never embed the source
  const eps = 0.01;
  for (const clip of chain) {
    if (clip.kind !== "rect" || clip.radius) return true; // curved clip edges: always burn in
    for (const [px, py] of [[0, 0], [img.w, 0], [img.w, img.h], [0, img.h]] as const) {
      const [x, y] = apply(clip.m, px, py);
      if (x < -eps || y < -eps || x > clip.w + eps || y > clip.h + eps) return true;
    }
  }
  return false;
}

export function imageBakePlan(scene: DesignScene, imageId: string, pixelRatio = 1): ImageBakePlan | null {
  const img = scene.nodes.get(imageId);
  if (!img || img.type !== "image") return null;
  const full = fullCrop(scene, img);
  if (!full) return null;
  const pr = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
  const c = img.crop ?? full;
  const x0 = Math.max(0, Math.floor(c.x));
  const y0 = Math.max(0, Math.floor(c.y));
  const crop: CropRect = { x: x0, y: y0, w: Math.max(1, Math.min(full.w - x0, Math.ceil(c.x + c.w) - x0)), h: Math.max(1, Math.min(full.h - y0, Math.ceil(c.y + c.h) - y0)) };
  const outW = Math.min(MAX_SIDE, Math.max(1, Math.round(img.w * pr)));
  const outH = Math.min(MAX_SIDE, Math.max(1, Math.round(img.h * pr)));
  const sx = outW / Math.max(1e-6, img.w);
  const sy = outH / Math.max(1e-6, img.h);
  const parentToImage = invert(localToParent(img));
  const mosaics = mosaicsOf(scene, img).map((mz) => {
    const toParent = localToParent(mz);
    const pts = ([[0, 0], [mz.w, 0], [mz.w, mz.h], [0, mz.h]] as const).map(([px, py]) => {
      const [x, y] = apply(toParent, px, py);
      const [u, v] = apply(parentToImage, x, y);
      return [u * sx, v * sy] as const;
    });
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, cell: Math.max(1, Math.round(mz.cell * Math.sqrt(sx * sy))) };
  });
  const outToImage: Affine = [1 / sx, 0, 0, 1 / sy, 0, 0];
  const chain = clipChain(scene, img);
  if (!chain) return null;
  const clips = chain.map((cl) => ({ ...cl, m: mul(cl.m, outToImage) }));
  return {
    imageId,
    assetId: img.assetId,
    crop,
    outW,
    outH,
    ...(hasAdjust(img.adjust) ? { adjust: img.adjust } : {}),
    blur: hasAdjust(img.adjust) && img.adjust.blur ? Math.max(0, Math.round(img.adjust.blur * Math.sqrt(sx * sy))) : 0,
    mosaics,
    clips,
  };
}

/**
 * Box blur restricted to the visible region: every output pixel is the mean of the VISIBLE pixels in its window
 * (hidden pixels carry zero weight), so nothing a mask / clip hides can bleed into what is shown.
 */
function maskedBoxBlur(data: Uint8ClampedArray, vis: Uint8Array, w: number, h: number, r: number): void {
  if (r <= 0) return;
  const n = w * h;
  const val = new Float64Array(n * 4);
  const wt = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    if (!vis[p]) continue;
    wt[p] = 1;
    for (let k = 0; k < 4; k++) val[p * 4 + k] = data[p * 4 + k]!;
  }
  const pass = (srcV: Float64Array, srcW: Float64Array, horizontal: boolean) => {
    const dstV = new Float64Array(n * 4);
    const dstW = new Float64Array(n);
    const lenA = horizontal ? h : w;
    const lenB = horizontal ? w : h;
    for (let a = 0; a < lenA; a++) {
      const at = (b: number) => (horizontal ? a * w + b : b * w + a);
      const sum = [0, 0, 0, 0];
      let sw = 0;
      for (let b = 0; b <= Math.min(r, lenB - 1); b++) {
        const q = at(b);
        sw += srcW[q]!;
        for (let k = 0; k < 4; k++) sum[k]! += srcV[q * 4 + k]!;
      }
      for (let b = 0; b < lenB; b++) {
        const q = at(b);
        dstW[q] = sw;
        for (let k = 0; k < 4; k++) dstV[q * 4 + k] = sum[k]!;
        const add = b + r + 1;
        const rem = b - r;
        if (add < lenB) {
          const qa = at(add);
          sw += srcW[qa]!;
          for (let k = 0; k < 4; k++) sum[k]! += srcV[qa * 4 + k]!;
        }
        if (rem >= 0) {
          const qr = at(rem);
          sw -= srcW[qr]!;
          for (let k = 0; k < 4; k++) sum[k]! -= srcV[qr * 4 + k]!;
        }
      }
    }
    return [dstV, dstW] as const;
  };
  const [hV, hW] = pass(val, wt, true);
  const [vV, vW] = pass(hV, hW, false);
  for (let p = 0; p < n; p++) {
    if (!vis[p] || vW[p]! <= 0) continue;
    for (let k = 0; k < 4; k++) data[p * 4 + k] = Math.round(vV[p * 4 + k]! / vW[p]!);
  }
}

/** Mosaic restricted to the visible region: each cell becomes the mean of its VISIBLE pixels. */
function maskedPixelate(data: Uint8ClampedArray, vis: Uint8Array, width: number, height: number, rect: { x: number; y: number; w: number; h: number }, cell: number): void {
  const size = Math.max(1, Math.floor(cell));
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.h));
  for (let cy = y0; cy < y1; cy += size) {
    for (let cx = x0; cx < x1; cx += size) {
      const ex = Math.min(x1, cx + size);
      const ey = Math.min(y1, cy + size);
      const sum = [0, 0, 0, 0];
      let count = 0;
      for (let y = cy; y < ey; y++)
        for (let x = cx; x < ex; x++) {
          const p = y * width + x;
          if (!vis[p]) continue;
          for (let k = 0; k < 4; k++) sum[k]! += data[p * 4 + k]!;
          count++;
        }
      if (!count) continue;
      const avg = sum.map((v) => Math.round(v / count));
      for (let y = cy; y < ey; y++)
        for (let x = cx; x < ex; x++) {
          const p = y * width + x;
          if (vis[p]) data.set(avg, p * 4);
        }
    }
  }
}

/**
 * Renders the plan from the decoded source bitmap. Order: sample (clamped INSIDE the crop window) → per-pixel
 * adjust → visible region from every clip / mask → hidden pixels zeroed → blur and mosaic sampling visible pixels
 * only → hidden pixels zeroed. The output therefore depends on visible source pixels alone.
 */
export function bakeImagePixels(plan: ImageBakePlan, src: RgbaImage): RgbaImage {
  const { outW, outH, crop } = plan;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const cx0 = Math.min(Math.max(0, crop.x), src.width - 1);
  const cy0 = Math.min(Math.max(0, crop.y), src.height - 1);
  const cx1 = Math.max(cx0, Math.min(src.width - 1, crop.x + crop.w - 1));
  const cy1 = Math.max(cy0, Math.min(src.height - 1, crop.y + crop.h - 1));
  for (let y = 0; y < outH; y++) {
    const sy = Math.min(cy1, Math.max(cy0, Math.floor(crop.y + ((y + 0.5) * crop.h) / outH)));
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(cx1, Math.max(cx0, Math.floor(crop.x + ((x + 0.5) * crop.w) / outW)));
      const s = (sy * src.width + sx) * 4;
      out.set(src.data.subarray(s, s + 4), (y * outW + x) * 4);
    }
  }
  if (plan.adjust) adjustPixels(out, plan.adjust);
  const vis = new Uint8Array(outW * outH).fill(1);
  if (plan.clips.length) {
    for (let y = 0; y < outH; y++)
      for (let x = 0; x < outW; x++) {
        const inside = plan.clips.every((c) => {
          const [u, v] = apply(c.m, x + 0.5, y + 0.5);
          return insideClip(c, u, v);
        });
        if (!inside) vis[y * outW + x] = 0;
      }
  }
  const zeroHidden = () => {
    for (let p = 0; p < vis.length; p++) if (!vis[p]) out.fill(0, p * 4, p * 4 + 4);
  };
  zeroHidden();
  maskedBoxBlur(out, vis, outW, outH, plan.blur);
  for (const mz of plan.mosaics) maskedPixelate(out, vis, outW, outH, mz, mz.cell);
  zeroHidden();
  return { data: out, width: outW, height: outH };
}

let CRC_TABLE: Uint32Array | null = null;
function crc32(bytes: Uint8Array, from: number, to: number): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** RGBA → PNG (colour type 6, filter 0, zlib stored blocks). Pure, no compression dependency. */
export function encodePngRgba(img: RgbaImage): Uint8Array {
  const { width: w, height: h, data } = img;
  const rowBytes = w * 4 + 1;
  const raw = new Uint8Array(rowBytes * h);
  for (let y = 0; y < h; y++) raw.set(data.subarray(y * w * 4, (y + 1) * w * 4), y * rowBytes + 1);
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const z = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  z[0] = 0x78;
  z[1] = 0x01;
  let o = 2;
  for (let b = 0; b < blocks; b++) {
    const chunk = raw.subarray(b * 65535, Math.min(raw.length, (b + 1) * 65535));
    z[o++] = b === blocks - 1 ? 1 : 0;
    z[o++] = chunk.length & 0xff;
    z[o++] = chunk.length >>> 8;
    z[o++] = ~chunk.length & 0xff;
    z[o++] = (~chunk.length >>> 8) & 0xff;
    z.set(chunk, o);
    o += chunk.length;
  }
  let a = 1;
  let bsum = 0;
  for (let i = 0; i < raw.length; i++) {
    a = (a + raw[i]!) % 65521;
    bsum = (bsum + a) % 65521;
  }
  const adler = ((bsum << 16) | a) >>> 0;
  z[o++] = adler >>> 24;
  z[o++] = (adler >>> 16) & 0xff;
  z[o++] = (adler >>> 8) & 0xff;
  z[o++] = adler & 0xff;
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const chunks: Array<[string, Uint8Array]> = [["IHDR", ihdr], ["IDAT", z.subarray(0, o)], ["IEND", new Uint8Array(0)]];
  const size = 8 + chunks.reduce((s, [, d]) => s + 12 + d.length, 0);
  const out = new Uint8Array(size);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const odv = new DataView(out.buffer);
  let p = 8;
  for (const [type, d] of chunks) {
    odv.setUint32(p, d.length);
    for (let i = 0; i < 4; i++) out[p + 4 + i] = type.charCodeAt(i);
    out.set(d, p + 8);
    odv.setUint32(p + 8 + d.length, crc32(out, p + 4, p + 8 + d.length));
    p += 12 + d.length;
  }
  return out;
}
