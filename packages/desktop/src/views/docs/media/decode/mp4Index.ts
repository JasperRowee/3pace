/**
 * Minimal ISO BMFF (MP4 / MOV) reader for WebCodecs: finds the first video track and builds its sample table
 * (byte offset, size, decode / presentation time, key flag) plus the decoder config (codec string + avcC).
 * Only box headers and `moov` are read (random access through a ByteSource: HTTP Range or memory); sample bytes are
 * fetched on demand by the frame source. Edit lists are not applied (presentation starts at the first sample).
 * No dependency (the MPL-licensed demuxers are off-limits); unknown / malformed input yields null, never a throw.
 */

export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface Mp4Sample {
  offset: number;
  size: number;
  dtsUs: number;
  ctsUs: number;
  durUs: number;
  key: boolean;
}

export interface Mp4VideoIndex {
  /** WebCodecs codec string, e.g. avc1.64001f */
  codec: string;
  /** avcC record (VideoDecoderConfig.description) */
  description: Uint8Array;
  codedWidth: number;
  codedHeight: number;
  /** decode order */
  samples: Mp4Sample[];
  durationUs: number;
}

export function bytesSource(buf: Uint8Array): ByteSource {
  return { size: buf.length, read: async (off, len) => buf.subarray(Math.max(0, off), Math.min(buf.length, off + len)) };
}

/** Range-request source over an attachment URL (the server answers 206 for `bytes=a-b`). */
export async function httpRangeSource(url: string, fetchImpl: typeof fetch = fetch): Promise<ByteSource | null> {
  try {
    const head = await fetchImpl(url, { headers: { Range: "bytes=0-0" } });
    const total = Number(/\/(\d+)$/.exec(head.headers.get("content-range") ?? "")?.[1] ?? head.headers.get("content-length") ?? NaN);
    await head.body?.cancel().catch(() => {});
    if (!Number.isFinite(total) || total <= 0) return null;
    return {
      size: total,
      read: async (off, len) => {
        const end = Math.min(total, off + len) - 1;
        if (end < off) return new Uint8Array(0);
        const res = await fetchImpl(url, { headers: { Range: `bytes=${off}-${end}` } });
        if (!res.ok) throw new Error(`range ${res.status}`);
        const buf = new Uint8Array(await res.arrayBuffer());
        // a server that ignores Range returns the whole file
        return res.status === 206 ? buf : buf.subarray(off, end + 1);
      },
    };
  } catch {
    return null;
  }
}

const MAX_MOOV = 64 * 1024 * 1024;
const MAX_SAMPLES = 2_000_000;

class Reader {
  constructor(
    readonly b: Uint8Array,
    readonly dv = new DataView(b.buffer, b.byteOffset, b.byteLength),
  ) {}
  u8(o: number) {
    return this.b[o]!;
  }
  u16(o: number) {
    return this.dv.getUint16(o);
  }
  u32(o: number) {
    return this.dv.getUint32(o);
  }
  i32(o: number) {
    return this.dv.getInt32(o);
  }
  u64(o: number) {
    return this.dv.getUint32(o) * 2 ** 32 + this.dv.getUint32(o + 4);
  }
  type(o: number) {
    return String.fromCharCode(this.b[o]!, this.b[o + 1]!, this.b[o + 2]!, this.b[o + 3]!);
  }
}

interface Box {
  type: string;
  start: number;
  /** payload start / end */
  body: number;
  end: number;
}

/** Children of [from, to) inside an in-memory buffer. */
function children(r: Reader, from: number, to: number): Box[] {
  const out: Box[] = [];
  let o = from;
  while (o + 8 <= to) {
    let size = r.u32(o);
    const type = r.type(o + 4);
    let header = 8;
    if (size === 1) {
      if (o + 16 > to) break;
      size = r.u64(o + 8);
      header = 16;
    } else if (size === 0) size = to - o;
    if (size < header || o + size > to) break;
    out.push({ type, start: o, body: o + header, end: o + size });
    o += size;
  }
  return out;
}

const child = (r: Reader, b: Box | undefined, type: string) => (b ? children(r, b.body, b.end).find((c) => c.type === type) : undefined);

function hex2(n: number) {
  return n.toString(16).padStart(2, "0");
}

/** Reads the top-level box headers, loads `moov`, and returns the first video track index (or null). */
export async function readMp4VideoIndex(src: ByteSource): Promise<Mp4VideoIndex | null> {
  try {
    let off = 0;
    let moov: Uint8Array | null = null;
    for (let guard = 0; off + 8 <= src.size && guard < 10_000; guard += 1) {
      const h = new Reader(await src.read(off, 16));
      if (h.b.length < 8) return null;
      let size = h.u32(0);
      const type = h.type(4);
      if (!/^[\x20-\x7e]{4}$/.test(type)) return null;
      if (size === 1) size = h.b.length >= 16 ? h.u64(8) : 0;
      else if (size === 0) size = src.size - off;
      if (size < 8 || off + size > src.size) return null;
      if (type === "moov") {
        if (size > MAX_MOOV) return null;
        moov = await src.read(off, size);
        break;
      }
      off += size;
    }
    if (!moov) return null;
    const r = new Reader(moov);
    const root = children(r, 0, moov.length)[0];
    if (!root) return null;
    for (const trak of children(r, root.body, root.end).filter((b) => b.type === "trak")) {
      const mdia = child(r, trak, "mdia");
      const hdlr = child(r, mdia, "hdlr");
      if (!hdlr || r.type(hdlr.body + 8) !== "vide") continue;
      const idx = videoTrackIndex(r, mdia!);
      if (idx) return idx;
    }
    return null;
  } catch {
    return null;
  }
}

function videoTrackIndex(r: Reader, mdia: Box): Mp4VideoIndex | null {
  const mdhd = child(r, mdia, "mdhd");
  if (!mdhd) return null;
  const v = r.u8(mdhd.body);
  const timescale = v === 1 ? r.u32(mdhd.body + 20) : r.u32(mdhd.body + 12);
  if (!timescale) return null;
  const stbl = child(r, child(r, mdia, "minf"), "stbl");
  if (!stbl) return null;
  const stsd = child(r, stbl, "stsd");
  if (!stsd) return null;
  const entry = children(r, stsd.body + 8, stsd.end)[0];
  if (!entry || (entry.type !== "avc1" && entry.type !== "avc3")) return null; // H.264 only (Electron's WebCodecs baseline)
  const codedWidth = r.u16(entry.body + 24);
  const codedHeight = r.u16(entry.body + 26);
  const avcC = children(r, entry.body + 78, entry.end).find((b) => b.type === "avcC");
  if (!avcC || avcC.end - avcC.body < 7) return null;
  const description = r.b.slice(avcC.body, avcC.end);
  const codec = `${entry.type}.${hex2(description[1]!)}${hex2(description[2]!)}${hex2(description[3]!)}`;

  const us = (t: number) => Math.round((t * 1_000_000) / timescale);
  // sizes
  const stsz = child(r, stbl, "stsz");
  if (!stsz) return null;
  const fixed = r.u32(stsz.body + 4);
  const count = r.u32(stsz.body + 8);
  if (count > MAX_SAMPLES) return null;
  const sizes = new Array<number>(count);
  for (let i = 0; i < count; i += 1) sizes[i] = fixed || r.u32(stsz.body + 12 + i * 4);
  // decode times
  const stts = child(r, stbl, "stts");
  if (!stts) return null;
  const dts = new Array<number>(count);
  const durs = new Array<number>(count);
  let t = 0;
  let i = 0;
  for (let e = 0, n = r.u32(stts.body + 4); e < n && i < count; e += 1) {
    const c = r.u32(stts.body + 8 + e * 8);
    const d = r.u32(stts.body + 12 + e * 8);
    for (let k = 0; k < c && i < count; k += 1, i += 1) {
      dts[i] = t;
      durs[i] = d;
      t += d;
    }
  }
  if (i < count) return null;
  // composition offsets
  const cts = dts.slice();
  const ctts = child(r, stbl, "ctts");
  if (ctts) {
    const signed = r.u8(ctts.body) === 1;
    i = 0;
    for (let e = 0, n = r.u32(ctts.body + 4); e < n && i < count; e += 1) {
      const c = r.u32(ctts.body + 8 + e * 8);
      const o = signed ? r.i32(ctts.body + 12 + e * 8) : r.u32(ctts.body + 12 + e * 8);
      for (let k = 0; k < c && i < count; k += 1, i += 1) cts[i] = dts[i]! + o;
    }
  }
  // key frames (no stss = every sample is a sync sample)
  const stss = child(r, stbl, "stss");
  const keys = new Set<number>();
  if (stss) for (let e = 0, n = r.u32(stss.body + 4); e < n; e += 1) keys.add(r.u32(stss.body + 8 + e * 4) - 1);
  // chunk offsets + sample-to-chunk → per-sample offsets
  const stco = child(r, stbl, "stco");
  const co64 = child(r, stbl, "co64");
  const chunkOffsets: number[] = [];
  if (stco) for (let e = 0, n = r.u32(stco.body + 4); e < n; e += 1) chunkOffsets.push(r.u32(stco.body + 8 + e * 4));
  else if (co64) for (let e = 0, n = r.u32(co64.body + 4); e < n; e += 1) chunkOffsets.push(r.u64(co64.body + 8 + e * 8));
  else return null;
  const stsc = child(r, stbl, "stsc");
  if (!stsc) return null;
  const runs: Array<{ first: number; per: number }> = [];
  for (let e = 0, n = r.u32(stsc.body + 4); e < n; e += 1) runs.push({ first: r.u32(stsc.body + 8 + e * 12) - 1, per: r.u32(stsc.body + 12 + e * 12) });
  const samples: Mp4Sample[] = [];
  let s = 0;
  for (let ri = 0; ri < runs.length && s < count; ri += 1) {
    const lastChunk = ri + 1 < runs.length ? runs[ri + 1]!.first : chunkOffsets.length;
    for (let ch = runs[ri]!.first; ch < lastChunk && s < count; ch += 1) {
      let o = chunkOffsets[ch];
      if (o === undefined) return null;
      for (let k = 0; k < runs[ri]!.per && s < count; k += 1, s += 1) {
        samples.push({ offset: o, size: sizes[s]!, dtsUs: us(dts[s]!), ctsUs: us(cts[s]!), durUs: us(durs[s]!), key: stss ? keys.has(s) : true });
        o += sizes[s]!;
      }
    }
  }
  if (samples.length !== count || count === 0) return null;
  return { codec, description, codedWidth, codedHeight, samples, durationUs: us(t) };
}
