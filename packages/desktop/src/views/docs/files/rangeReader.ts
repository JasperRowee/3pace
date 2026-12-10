/**
 * Track 9: virtual streaming reader for huge text / log / JSONL files over HTTP Range.
 *
 * Lines are indexed by scanning for 0x0A bytes, which never occur inside a multibyte UTF-8 sequence, so lines are
 * always decoded from complete byte ranges regardless of chunk boundaries. Only `maxChunks` chunks stay in memory.
 */
export interface RangeTextReaderOptions {
  /** Returns bytes [start, endInclusive] */
  fetchRange: (start: number, endInclusive: number) => Promise<Uint8Array>;
  totalBytes: number;
  chunkSize?: number;
  maxChunks?: number;
}

export const DEFAULT_CHUNK_SIZE = 256 * 1024;
export const DEFAULT_MAX_CHUNKS = 8;

export class RangeTextReader {
  private readonly fetchRange: RangeTextReaderOptions["fetchRange"];
  readonly totalBytes: number;
  private readonly chunkSize: number;
  private readonly maxChunks: number;
  /** Byte offset where each line starts */
  private readonly lineStarts: number[] = [];
  private scannedTo = 0;
  private readonly cache = new Map<number, Uint8Array>();
  private readonly decoder = new TextDecoder("utf-8");
  /** Indexing is a single sequential scan; concurrent callers (fast scrolling) queue behind it. */
  private scanLock: Promise<void> = Promise.resolve();

  constructor(opts: RangeTextReaderOptions) {
    this.fetchRange = opts.fetchRange;
    this.totalBytes = Math.max(0, opts.totalBytes);
    this.chunkSize = Math.max(1, opts.chunkSize ?? DEFAULT_CHUNK_SIZE);
    this.maxChunks = Math.max(1, opts.maxChunks ?? DEFAULT_MAX_CHUNKS);
    if (this.totalBytes > 0) this.lineStarts.push(0);
  }

  get fullyIndexed(): boolean {
    return this.scannedTo >= this.totalBytes;
  }

  /** Lines known so far (exact once fullyIndexed). A trailing newline does not open an extra empty line. */
  get lineCount(): number {
    const n = this.lineStarts.length;
    if (n > 0 && this.fullyIndexed && this.lineStarts[n - 1] === this.totalBytes) return n - 1;
    return n;
  }

  get cachedChunkCount(): number {
    return this.cache.size;
  }

  private async chunk(index: number): Promise<Uint8Array> {
    const hit = this.cache.get(index);
    if (hit) {
      this.cache.delete(index);
      this.cache.set(index, hit);
      return hit;
    }
    const start = index * this.chunkSize;
    const end = Math.min(this.totalBytes, start + this.chunkSize) - 1;
    const bytes = await this.fetchRange(start, end);
    this.cache.set(index, bytes);
    while (this.cache.size > this.maxChunks) {
      const oldest = this.cache.keys().next().value as number;
      this.cache.delete(oldest);
    }
    return bytes;
  }

  private async scanNextChunk(): Promise<void> {
    const index = Math.floor(this.scannedTo / this.chunkSize);
    const bytes = await this.chunk(index);
    const base = index * this.chunkSize;
    for (let i = this.scannedTo - base; i < bytes.length; i += 1) {
      if (bytes[i] === 0x0a) this.lineStarts.push(base + i + 1);
    }
    this.scannedTo = base + bytes.length;
    if (bytes.length === 0) this.scannedTo = this.totalBytes; // defensive: server returned nothing
  }

  private serialScan(done: () => boolean): Promise<void> {
    const run = this.scanLock.then(async () => {
      while (!this.fullyIndexed && !done()) await this.scanNextChunk();
    });
    // Keep the chain alive after a failed fetch so later callers can retry.
    this.scanLock = run.catch(() => {});
    return run;
  }

  /** Index until at least `lines` complete lines are known (or EOF). */
  indexUntil(lines: number): Promise<void> {
    return this.serialScan(() => this.lineStarts.length > lines);
  }

  indexAll(): Promise<void> {
    return this.serialScan(() => false);
  }

  private async readBytes(start: number, endExclusive: number): Promise<Uint8Array> {
    if (endExclusive <= start) return new Uint8Array();
    const out = new Uint8Array(endExclusive - start);
    let pos = start;
    while (pos < endExclusive) {
      const index = Math.floor(pos / this.chunkSize);
      const bytes = await this.chunk(index);
      const base = index * this.chunkSize;
      const from = pos - base;
      const to = Math.min(bytes.length, endExclusive - base);
      if (to <= from) break;
      out.set(bytes.subarray(from, to), pos - start);
      pos = base + to;
    }
    return out;
  }

  async getLines(from: number, count: number): Promise<string[]> {
    await this.indexUntil(from + count);
    const total = this.lineCount;
    const out: string[] = [];
    for (let i = from; i < Math.min(total, from + count); i += 1) {
      const start = this.lineStarts[i]!;
      const next = i + 1 < this.lineStarts.length ? this.lineStarts[i + 1]! : this.totalBytes;
      let line = this.decoder.decode(await this.readBytes(start, next));
      if (line.endsWith("\n")) line = line.slice(0, -1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      out.push(line);
    }
    return out;
  }
}
