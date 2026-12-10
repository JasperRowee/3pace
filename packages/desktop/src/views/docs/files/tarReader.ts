/**
 * Track 9: in-browser TAR / TAR.GZ directory reader. Lists entries without extracting, then extracts a single
 * entry on demand. Never writes to disk.
 *
 * Safety: entries with absolute paths, `..` segments, NUL bytes or drive letters are rejected (listed in
 * `rejected`, never returned). Entry count, declared total size and gunzip output are capped (bomb guard).
 */
export const TAR_MAX_ENTRIES = 10_000;
export const TAR_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
/** Bytes transferred over the network for one scan (compressed size for .tar.gz). */
export const TAR_MAX_INPUT_BYTES = 256 * 1024 * 1024;
/** pax / GNU long-name records are tiny; anything larger is refused rather than buffered. */
const TAR_MAX_META_BYTES = 64 * 1024;

export class TarLimitError extends Error {
  readonly code = "TAR_LIMIT";
  constructor(message: string) {
    super(message);
    this.name = "TarLimitError";
  }
}

export interface TarEntry {
  path: string;
  type: "file" | "dir";
  size: number;
  /** Byte offset of the entry body inside the (decompressed) archive */
  offset: number;
}

export interface TarListing {
  entries: TarEntry[];
  rejected: string[];
  /** Archive ended before its declared contents (truncated download) */
  truncated: boolean;
}

const dec = new TextDecoder();

function cstr(b: Uint8Array, off: number, len: number): string {
  let end = off;
  while (end < off + len && b[end] !== 0) end += 1;
  return dec.decode(b.subarray(off, end));
}

function octal(b: Uint8Array, off: number, len: number): number {
  if ((b[off]! & 0x80) !== 0) {
    // GNU base-256 encoding for large sizes
    let n = b[off]! & 0x7f;
    for (let i = off + 1; i < off + len; i += 1) n = n * 256 + b[i]!;
    return n;
  }
  const s = cstr(b, off, len).trim();
  return s ? parseInt(s, 8) : 0;
}

function isZeroBlock(b: Uint8Array, off: number): boolean {
  for (let i = off; i < off + 512; i += 1) if (b[i] !== 0) return false;
  return true;
}

function verifyChecksum(b: Uint8Array, off: number): boolean {
  const expected = octal(b, off + 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : b[off + i]!;
  return sum === expected;
}

/** Normalizes an archive path; returns null when it is unsafe. */
export function safeArchivePath(raw: string): string | null {
  if (!raw || raw.includes("\0")) return null;
  const p = raw.replace(/\\/g, "/");
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return null;
  const segs = p.split("/").filter((s) => s && s !== ".");
  if (segs.length === 0 || segs.some((s) => s === "..")) return null;
  return segs.join("/");
}

function parsePaxPath(body: Uint8Array): string | null {
  const text = dec.decode(body);
  let i = 0;
  while (i < text.length) {
    const sp = text.indexOf(" ", i);
    if (sp < 0) break;
    const len = parseInt(text.slice(i, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const rec = text.slice(sp + 1, i + len - 1);
    const eq = rec.indexOf("=");
    if (eq > 0 && rec.slice(0, eq) === "path") return rec.slice(eq + 1);
    i += len;
  }
  return null;
}

export function readTarEntries(
  bytes: Uint8Array,
  opts: { maxEntries?: number; maxTotalBytes?: number } = {},
): TarListing {
  const maxEntries = opts.maxEntries ?? TAR_MAX_ENTRIES;
  const maxTotal = opts.maxTotalBytes ?? TAR_MAX_TOTAL_BYTES;
  const entries: TarEntry[] = [];
  const rejected: string[] = [];
  let total = 0;
  let count = 0;
  let off = 0;
  let pendingName: string | null = null;
  let truncated = false;
  while (off + 512 <= bytes.length) {
    if (isZeroBlock(bytes, off)) break;
    if (!verifyChecksum(bytes, off)) throw new Error(`TAR header checksum mismatch at byte ${off}`);
    const type = String.fromCharCode(bytes[off + 156] || 48);
    const size = octal(bytes, off + 124, 12);
    const bodyOff = off + 512;
    const next = bodyOff + Math.ceil(size / 512) * 512;
    if (bodyOff + size > bytes.length) {
      truncated = true;
      break;
    }
    if (type === "x" || type === "L") {
      const body = bytes.subarray(bodyOff, bodyOff + size);
      pendingName = type === "x" ? parsePaxPath(body) : cstr(body, 0, body.length);
      off = next;
      continue;
    }
    if (type === "g") {
      off = next;
      continue;
    }
    let name = cstr(bytes, off, 100);
    const magic = cstr(bytes, off + 257, 6);
    if (magic.startsWith("ustar")) {
      const prefix = cstr(bytes, off + 345, 155);
      if (prefix) name = `${prefix}/${name}`;
    }
    if (pendingName) name = pendingName;
    pendingName = null;
    const isDir = type === "5";
    const isFile = type === "0" || type === "7";
    if (isDir || isFile) {
      count += 1;
      if (count > maxEntries) throw new TarLimitError(`压缩包条目超过上限 ${maxEntries}`);
      const safe = safeArchivePath(name);
      if (!safe) rejected.push(name);
      else {
        if (isFile) {
          total += size;
          if (total > maxTotal) throw new TarLimitError(`压缩包解压后体积超过上限 ${Math.round(maxTotal / 1048576)} MB`);
        }
        entries.push({ path: safe, type: isDir ? "dir" : "file", size: isFile ? size : 0, offset: bodyOff });
      }
    }
    // symlinks / hardlinks / devices are intentionally ignored: previews never follow links.
    off = next;
  }
  return { entries, rejected, truncated };
}

export function extractTarEntry(bytes: Uint8Array, entry: TarEntry): Uint8Array {
  if (entry.type !== "file") return new Uint8Array();
  return bytes.subarray(entry.offset, entry.offset + entry.size);
}

/** Gunzips when the gzip magic is present (output capped); otherwise returns the input unchanged. */
export async function maybeGunzip(bytes: Uint8Array, opts: { maxBytes?: number } = {}): Promise<Uint8Array> {
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const maxBytes = opts.maxBytes ?? TAR_MAX_TOTAL_BYTES;
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new TarLimitError(`解压后体积超过上限 ${Math.round(maxBytes / 1048576)} MB`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export interface TarScanOptions {
  maxEntries?: number;
  /** Decompressed bytes scanned (bomb guard) and declared file total. */
  maxTotalBytes?: number;
  /** Bytes pulled from the source (network budget). */
  maxInputBytes?: number;
  signal?: AbortSignal;
  /** Extract this entry (from an earlier listing) and stop reading right after it. */
  capture?: Pick<TarEntry, "offset" | "size">;
}

export interface TarScanResult {
  listing: TarListing;
  captured: Uint8Array | null;
  /** Largest amount of archive data held at once besides the current chunk (header / meta buffers). */
  peakRetainedBytes: number;
  inputBytes: number;
}

function abortError(): Error {
  const e = new Error("TAR scan aborted");
  e.name = "AbortError";
  return e;
}

/**
 * Streaming TAR / TAR.GZ scan: lists entries while skipping their bodies, so memory is O(entries) instead of
 * O(archive). Budgets abort the source as soon as they are exceeded; `capture` reads one entry and cancels the
 * download right after it (on-demand extraction without buffering the archive).
 */
export async function scanTarStream(source: ReadableStream<Uint8Array>, opts: TarScanOptions = {}): Promise<TarScanResult> {
  const maxEntries = opts.maxEntries ?? TAR_MAX_ENTRIES;
  const maxTotal = opts.maxTotalBytes ?? TAR_MAX_TOTAL_BYTES;
  const maxInput = opts.maxInputBytes ?? TAR_MAX_INPUT_BYTES;
  const { signal, capture } = opts;
  if (signal?.aborted) {
    await source.cancel().catch(() => {});
    throw abortError();
  }

  const raw = source.getReader();
  let inputBytes = 0;
  let rawCancelled = false;
  const cancelRaw = async () => {
    if (rawCancelled) return;
    rawCancelled = true;
    await raw.cancel().catch(() => {});
  };
  const countInput = (n: number) => {
    inputBytes += n;
    if (inputBytes > maxInput) throw new TarLimitError(`压缩包超过读取上限 ${Math.round(maxInput / 1048576)} MB`);
  };

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const onAbort = () => {
    void cancelRaw();
    void reader?.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const entries: TarEntry[] = [];
  const rejected: string[] = [];
  let truncated = false;
  let captured: Uint8Array | null = null;
  let peak = 0;
  try {
    const first = await raw.read();
    if (signal?.aborted) throw abortError();
    if (first.done) return { listing: { entries, rejected, truncated: false }, captured: null, peakRetainedBytes: 0, inputBytes };
    countInput(first.value.length);
    const head = first.value;
    let pendingHead: Uint8Array | null = head;
    const counted = new ReadableStream<Uint8Array>(
      {
        async pull(ctrl) {
          if (pendingHead) {
            ctrl.enqueue(pendingHead);
            pendingHead = null;
            return;
          }
          const { done, value } = await raw.read();
          if (done) return ctrl.close();
          try {
            countInput(value.length);
          } catch (err) {
            await cancelRaw();
            ctrl.error(err);
            return;
          }
          ctrl.enqueue(value);
        },
        async cancel() {
          await cancelRaw();
        },
      },
      { highWaterMark: 0 },
    );
    const isGzip = head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
    const tarStream = isGzip ? counted.pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>) : counted;
    reader = tarStream.getReader();

    const header = new Uint8Array(512);
    let headerFill = 0;
    let pos = 0; // absolute offset in the decompressed archive
    let scanned = 0;
    let count = 0;
    let total = 0;
    let pendingName: string | null = null;
    // body state
    let bodyLeft = 0;
    let padLeft = 0;
    let meta: { type: string; buf: Uint8Array; fill: number } | null = null;
    let cap: { buf: Uint8Array; fill: number } | null = null;
    let ended = false;

    const startEntry = (): void => {
      const block = header;
      const type = String.fromCharCode(block[156] || 48);
      const size = octal(block, 124, 12);
      const bodyOff = pos; // pos already points past the header
      bodyLeft = size;
      padLeft = Math.ceil(size / 512) * 512 - size;
      if (type === "x" || type === "L") {
        if (size > TAR_MAX_META_BYTES) throw new TarLimitError("压缩包元数据记录过大");
        meta = { type, buf: new Uint8Array(size), fill: 0 };
        return;
      }
      if (type === "g") return;
      let name = cstr(block, 0, 100);
      if (cstr(block, 257, 6).startsWith("ustar")) {
        const prefix = cstr(block, 345, 155);
        if (prefix) name = `${prefix}/${name}`;
      }
      if (pendingName) name = pendingName;
      pendingName = null;
      const isDir = type === "5";
      const isFile = type === "0" || type === "7";
      if (!isDir && !isFile) return;
      count += 1;
      if (count > maxEntries) throw new TarLimitError(`压缩包条目超过上限 ${maxEntries}`);
      const safe = safeArchivePath(name);
      if (!safe) {
        rejected.push(name);
        return;
      }
      if (isFile) {
        total += size;
        if (total > maxTotal) throw new TarLimitError(`压缩包解压后体积超过上限 ${Math.round(maxTotal / 1048576)} MB`);
      }
      entries.push({ path: safe, type: isDir ? "dir" : "file", size: isFile ? size : 0, offset: bodyOff });
      if (capture && isFile && bodyOff === capture.offset && size === capture.size) cap = { buf: new Uint8Array(size), fill: 0 };
    };

    outer: for (;;) {
      if (signal?.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (signal?.aborted) throw abortError();
      if (done) {
        if (headerFill > 0 || bodyLeft > 0) truncated = true;
        break;
      }
      scanned += value.length;
      if (scanned > maxTotal) throw new TarLimitError(`解压后体积超过上限 ${Math.round(maxTotal / 1048576)} MB`);
      let i = 0;
      while (i < value.length) {
        if (bodyLeft > 0) {
          const n = Math.min(bodyLeft, value.length - i);
          const m = meta as { type: string; buf: Uint8Array; fill: number } | null;
          const c = cap as { buf: Uint8Array; fill: number } | null;
          if (m) {
            m.buf.set(value.subarray(i, i + n), m.fill);
            m.fill += n;
          } else if (c) {
            c.buf.set(value.subarray(i, i + n), c.fill);
            c.fill += n;
          }
          i += n;
          pos += n;
          bodyLeft -= n;
          if (m) peak = Math.max(peak, m.fill + headerFill);
          if (bodyLeft === 0) {
            if (m) {
              pendingName = m.type === "x" ? parsePaxPath(m.buf) : cstr(m.buf, 0, m.buf.length);
              meta = null;
            }
            if (c) {
              captured = c.buf;
              cap = null;
              ended = true;
              break outer;
            }
          }
          continue;
        }
        if (padLeft > 0) {
          const n = Math.min(padLeft, value.length - i);
          i += n;
          pos += n;
          padLeft -= n;
          continue;
        }
        const n = Math.min(512 - headerFill, value.length - i);
        header.set(value.subarray(i, i + n), headerFill);
        headerFill += n;
        i += n;
        pos += n;
        peak = Math.max(peak, headerFill);
        if (headerFill < 512) continue;
        headerFill = 0;
        if (isZeroBlock(header, 0)) {
          ended = true;
          break outer;
        }
        if (!verifyChecksum(header, 0)) throw new Error(`TAR header checksum mismatch at byte ${pos - 512}`);
        startEntry();
        if (bodyLeft === 0 && cap) {
          captured = (cap as { buf: Uint8Array }).buf;
          ended = true;
          break outer;
        }
      }
    }
    if (ended) {
      await reader.cancel().catch(() => {});
      await cancelRaw();
    }
    return { listing: { entries, rejected, truncated }, captured, peakRetainedBytes: peak, inputBytes };
  } catch (err) {
    await reader?.cancel().catch(() => {});
    await cancelRaw();
    if (signal?.aborted) throw abortError();
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}
