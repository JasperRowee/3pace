/**
 * Strict VP8L (lossless WebP) bitstream decoder used to validate an image revision BEFORE anything is written.
 *
 * It follows the WebP Lossless Bitstream Specification (RFC 9649 §3–§5) and libwebp's acceptance rules: every
 * transform, the color cache, the meta prefix-code (entropy) image, every prefix code of every group (complete
 * canonical codes; a single used symbol is the only allowed degenerate code) and every pixel of every
 * entropy-coded image (transform sub-images, color table, entropy image, main image) are decoded; LZ77
 * back-references must stay inside the decoded pixels, color-cache indices inside the cache, and the bitstream must
 * not be read past its end. A stream that a strict decoder (libwebp / FFmpeg) rejects is rejected here.
 *
 * Inverse transforms are pure per-pixel arithmetic that cannot fail on a stream that decoded, so they are not
 * applied — the decoder validates, it does not render. Work and memory are bounded by `maxPixels`.
 */

export type Vp8lResult = { ok: true; w: number; h: number; hasAlpha: boolean } | { ok: false; code: "BAD_IMAGE" | "TOO_LARGE"; error: string };

class Vp8lError extends Error {}
const fail = (why: string): never => {
  throw new Vp8lError(why);
};

class BitReader {
  private pos = 0; // bit position
  private readonly end: number;
  private readonly buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.end = buf.length * 8;
  }
  read(n: number): number {
    if (n === 0) return 0;
    if (this.pos + n > this.end) fail("数据在解码完成前结束");
    let v = 0;
    for (let i = 0; i < n; i++) {
      const p = this.pos + i;
      v |= ((this.buf[p >>> 3]! >>> (p & 7)) & 1) << i;
    }
    this.pos += n;
    return v >>> 0;
  }
  bit(): number {
    if (this.pos >= this.end) fail("数据在解码完成前结束");
    const p = this.pos++;
    return (this.buf[p >>> 3]! >>> (p & 7)) & 1;
  }
}

const MAX_CODE_LENGTH = 15;

/** Canonical prefix code (deflate convention, as in VP8L). A single used symbol reads zero bits. */
class PrefixCode {
  private readonly counts = new Uint16Array(MAX_CODE_LENGTH + 1);
  private readonly symbols: Uint16Array;
  private readonly single: number;
  constructor(lengths: ArrayLike<number>, alphabet: number) {
    let used = 0;
    let last = -1;
    for (let s = 0; s < alphabet; s++) {
      const l = lengths[s]!;
      if (l > MAX_CODE_LENGTH) fail("前缀码长度超过 15");
      if (l) {
        this.counts[l]!++;
        used++;
        last = s;
      }
    }
    if (used === 0) fail("前缀码没有任何符号");
    this.symbols = new Uint16Array(used);
    if (used === 1) {
      this.single = last;
      return;
    }
    this.single = -1;
    let open = 1;
    for (let len = 1; len <= MAX_CODE_LENGTH; len++) {
      open = open * 2 - this.counts[len]!;
      if (open < 0) fail("前缀码超额（over-subscribed）");
    }
    if (open !== 0) fail("前缀码不完整（incomplete）");
    const offs = new Uint16Array(MAX_CODE_LENGTH + 2);
    for (let len = 1; len <= MAX_CODE_LENGTH; len++) offs[len + 1] = offs[len]! + this.counts[len]!;
    for (let s = 0; s < alphabet; s++) {
      const l = lengths[s]!;
      if (l) this.symbols[offs[l]!++] = s;
    }
  }
  read(br: BitReader): number {
    if (this.single >= 0) return this.single;
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= MAX_CODE_LENGTH; len++) {
      code |= br.bit();
      const count = this.counts[len]!;
      if (code - first < count) return this.symbols[index + code - first]!;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    return fail("无效前缀码");
  }
}

const CODE_LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

function readPrefixCode(br: BitReader, alphabet: number): PrefixCode {
  const lengths = new Uint8Array(Math.max(alphabet, 256));
  if (br.read(1)) {
    // simple code: 1 or 2 symbols (symbols outside the alphabet are ignored, as libwebp does)
    const n = br.read(1) + 1;
    const s0 = br.read(br.read(1) === 0 ? 1 : 8);
    lengths[s0] = 1;
    if (n === 2) lengths[br.read(8)] = 1;
    return new PrefixCode(lengths, alphabet);
  }
  const clLengths = new Uint8Array(19);
  const numCl = br.read(4) + 4;
  for (let i = 0; i < numCl; i++) clLengths[CODE_LENGTH_ORDER[i]!] = br.read(3);
  const cl = new PrefixCode(clLengths, 19);
  let maxSymbol = alphabet;
  if (br.read(1)) {
    const nbits = 2 + 2 * br.read(3);
    maxSymbol = 2 + br.read(nbits);
    if (maxSymbol > alphabet) fail("max_symbol 超过字母表");
  }
  let symbol = 0;
  let prev = 8;
  while (symbol < alphabet) {
    if (maxSymbol-- === 0) break;
    const len = cl.read(br);
    if (len < 16) {
      lengths[symbol++] = len;
      if (len) prev = len;
    } else {
      const slot = len - 16;
      const repeat = br.read([2, 3, 7][slot]!) + [3, 3, 11][slot]!;
      if (symbol + repeat > alphabet) fail("码长重复越界");
      const v = len === 16 ? prev : 0;
      for (let i = 0; i < repeat; i++) lengths[symbol++] = v;
    }
  }
  return new PrefixCode(lengths, alphabet);
}

// RFC 9649 §4.2.2 distance map (dx, dy) for the first 120 distance codes
const DIST_MAP: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 0], [1, 1], [-1, 1], [0, 2], [2, 0], [1, 2], [-1, 2], [2, 1], [-2, 1], [2, 2], [-2, 2], [0, 3], [3, 0],
  [1, 3], [-1, 3], [3, 1], [-3, 1], [2, 3], [-2, 3], [3, 2], [-3, 2], [0, 4], [4, 0], [1, 4], [-1, 4], [4, 1], [-4, 1],
  [3, 3], [-3, 3], [2, 4], [-2, 4], [4, 2], [-4, 2], [0, 5], [3, 4], [-3, 4], [4, 3], [-4, 3], [5, 0], [1, 5], [-1, 5],
  [5, 1], [-5, 1], [2, 5], [-2, 5], [5, 2], [-5, 2], [4, 4], [-4, 4], [3, 5], [-3, 5], [5, 3], [-5, 3], [0, 6], [6, 0],
  [1, 6], [-1, 6], [6, 1], [-6, 1], [2, 6], [-2, 6], [6, 2], [-6, 2], [4, 5], [-4, 5], [5, 4], [-5, 4], [3, 6], [-3, 6],
  [6, 3], [-6, 3], [0, 7], [7, 0], [1, 7], [-1, 7], [5, 5], [-5, 5], [7, 1], [-7, 1], [4, 6], [-4, 6], [6, 4], [-6, 4],
  [2, 7], [-2, 7], [7, 2], [-7, 2], [3, 7], [-3, 7], [7, 3], [-7, 3], [5, 6], [-5, 6], [6, 5], [-6, 5], [8, 0], [4, 7],
  [-4, 7], [7, 4], [-7, 4], [8, 1], [8, 2], [6, 6], [-6, 6], [8, 3], [5, 7], [-5, 7], [7, 5], [-7, 5], [8, 4], [6, 7],
  [-6, 7], [7, 6], [-7, 6], [8, 5], [7, 7], [-7, 7], [8, 6], [8, 7],
];

function prefixValue(br: BitReader, sym: number): number {
  if (sym < 4) return sym + 1;
  const extra = (sym - 2) >> 1;
  const offset = (2 + (sym & 1)) << extra;
  return offset + br.read(extra) + 1;
}

const subSample = (size: number, bits: number) => (size + (1 << bits) - 1) >> bits;

interface Budget {
  left: number;
}

/**
 * Decodes one entropy-coded image. `level0` = the main ARGB image (may carry a meta prefix-code image); sub-images
 * never do. Returns the decoded pixels when `keep` (sub-images whose values are needed), else null.
 */
function decodeImageStream(br: BitReader, xsize: number, ysize: number, level0: boolean, budget: Budget, keep: boolean): Uint32Array | null {
  const total = xsize * ysize;
  budget.left -= total;
  if (budget.left < 0) throw new Vp8lBudgetError();
  let cacheBits = 0;
  if (br.read(1)) {
    cacheBits = br.read(4);
    if (cacheBits < 1 || cacheBits > 11) fail("颜色缓存位数无效");
  }
  let metaBits = 0;
  let meta: Uint32Array | null = null;
  let metaW = 0;
  let groupsCount = 1;
  if (level0 && br.read(1)) {
    metaBits = br.read(3) + 2;
    metaW = subSample(xsize, metaBits);
    meta = decodeImageStream(br, metaW, subSample(ysize, metaBits), false, budget, true)!;
    let max = 0;
    for (let i = 0; i < meta.length; i++) {
      const g = (meta[i]! >>> 8) & 0xffff;
      meta[i] = g;
      if (g > max) max = g;
    }
    groupsCount = max + 1;
  }
  const cacheSize = cacheBits ? 1 << cacheBits : 0;
  const alphabets = [256 + 24 + cacheSize, 256, 256, 256, 40];
  const groups: PrefixCode[][] = [];
  for (let g = 0; g < groupsCount; g++) groups.push(alphabets.map((a) => readPrefixCode(br, a)));

  // pixel values are needed for the color cache (back-references re-insert copied pixels) and for kept sub-images
  const pixels = keep || cacheBits ? new Uint32Array(total) : null;
  const cache = cacheBits ? new Uint32Array(cacheSize) : null;
  const cacheShift = 32 - cacheBits;
  const insert = (argb: number) => {
    if (cache) cache[Math.imul(argb, 0x1e35a7bd) >>> cacheShift] = argb;
  };
  let pos = 0;
  while (pos < total) {
    const x = pos % xsize;
    const y = (pos - x) / xsize;
    const group = meta ? groups[meta[(y >> metaBits) * metaW + (x >> metaBits)]!]! : groups[0]!;
    const green = group[0]!.read(br);
    if (green < 256) {
      const red = group[1]!.read(br);
      const blue = group[2]!.read(br);
      const alpha = group[3]!.read(br);
      const argb = ((alpha << 24) | (red << 16) | (green << 8) | blue) >>> 0;
      if (pixels) pixels[pos] = argb;
      insert(argb);
      pos++;
    } else if (green < 256 + 24) {
      const length = prefixValue(br, green - 256);
      const distCode = prefixValue(br, group[4]!.read(br));
      let dist: number;
      if (distCode > 120) dist = distCode - 120;
      else {
        const [dx, dy] = DIST_MAP[distCode - 1]!;
        dist = Math.max(1, dx + dy * xsize);
      }
      if (dist > pos) fail("回溯距离超出已解码像素");
      if (length > total - pos) fail("回溯长度超出图像");
      for (let i = 0; i < length; i++, pos++) {
        if (pixels) {
          const v = pixels[pos - dist]!;
          pixels[pos] = v;
          insert(v);
        }
      }
    } else {
      const key = green - 280;
      if (!cache || key >= cacheSize) fail("颜色缓存索引越界");
      const v = cache![key]!;
      if (pixels) pixels[pos] = v;
      pos++;
    }
  }
  return keep ? pixels : null;
}

class Vp8lBudgetError extends Error {}

/**
 * Validates a complete VP8L chunk payload (signature, header, transforms, every entropy-coded image).
 * `maxPixels` bounds the decoded pixels across all images (memory and CPU budget).
 */
export function decodeVp8l(data: Uint8Array, opts: { maxSide: number; maxPixels: number }): Vp8lResult {
  const bad = (why: string): Vp8lResult => ({ ok: false, code: "BAD_IMAGE", error: `WebP 不完整或无效：${why}` });
  if (data.length < 5 || data[0] !== 0x2f) return bad("VP8L 签名错误");
  const br = new BitReader(data.subarray(1));
  try {
    const w = br.read(14) + 1;
    const h = br.read(14) + 1;
    const hasAlpha = br.read(1) === 1;
    if (br.read(3) !== 0) return bad("VP8L 版本无效");
    if (w > opts.maxSide || h > opts.maxSide) return { ok: false, code: "TOO_LARGE", error: `图片尺寸超过 ${opts.maxSide}×${opts.maxSide}` };
    const budget: Budget = { left: opts.maxPixels };
    let xsize = w;
    const seen = new Set<number>();
    while (br.read(1)) {
      const type = br.read(2);
      if (seen.has(type)) return bad("同一变换出现两次");
      seen.add(type);
      if (type === 0 || type === 1) {
        const bits = br.read(3) + 2;
        decodeImageStream(br, subSample(xsize, bits), subSample(h, bits), false, budget, false);
      } else if (type === 3) {
        const colors = br.read(8) + 1;
        decodeImageStream(br, colors, 1, false, budget, false);
        const widthBits = colors > 16 ? 0 : colors > 4 ? 1 : colors > 2 ? 2 : 3;
        xsize = subSample(xsize, widthBits);
      }
    }
    decodeImageStream(br, xsize, h, true, budget, false);
    return { ok: true, w, h, hasAlpha };
  } catch (err) {
    if (err instanceof Vp8lBudgetError) return { ok: false, code: "TOO_LARGE", error: "图片像素量超过解码上限" };
    if (err instanceof Vp8lError) return bad(err.message);
    throw err;
  }
}
