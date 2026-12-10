import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractTarEntry, maybeGunzip, readTarEntries, scanTarStream, TarLimitError } from "../tarReader";

/** Minimal ustar writer for fixtures. */
function header(name: string, size: number, type: string, prefix = ""): Uint8Array {
  const h = new Uint8Array(512);
  const put = (s: string, off: number) => h.set(new TextEncoder().encode(s), off);
  put(name, 0);
  put("0000644\0", 100);
  put("0000000\0", 108);
  put("0000000\0", 116);
  put(size.toString(8).padStart(11, "0") + "\0", 124);
  put("00000000000\0", 136);
  put("        ", 148);
  put(type, 156);
  put("ustar\0", 257);
  put("00", 263);
  put(prefix, 345);
  let sum = 0;
  for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}
function tar(entries: Array<{ name: string; body?: string; type?: string; prefix?: string }>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const e of entries) {
    const body = new TextEncoder().encode(e.body ?? "");
    parts.push(header(e.name, body.length, e.type ?? "0", e.prefix));
    const padded = new Uint8Array(Math.ceil(body.length / 512) * 512);
    padded.set(body);
    parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe("tarReader", () => {
  it("lists ustar entries (dirs, files, prefix field) and extracts on demand", () => {
    const bytes = tar([
      { name: "src/", type: "5" },
      { name: "src/a.txt", body: "你好 tar" },
      { name: "deep.txt", prefix: "very/long/prefix", body: "x" },
    ]);
    const res = readTarEntries(bytes);
    expect(res.entries.map((e) => [e.path, e.type])).toEqual([
      ["src", "dir"],
      ["src/a.txt", "file"],
      ["very/long/prefix/deep.txt", "file"],
    ]);
    expect(new TextDecoder().decode(extractTarEntry(bytes, res.entries[1]!))).toBe("你好 tar");
  });

  it("rejects traversal, absolute and NUL paths instead of listing them", () => {
    const bytes = tar([
      { name: "../escape.sh", body: "rm" },
      { name: "/etc/passwd", body: "x" },
      { name: "ok/../../up", body: "x" },
      { name: "fine.txt", body: "ok" },
    ]);
    const res = readTarEntries(bytes);
    expect(res.entries.map((e) => e.path)).toEqual(["fine.txt"]);
    expect(res.rejected).toEqual(["../escape.sh", "/etc/passwd", "ok/../../up"]);
  });

  it("stops at the entry limit and declared-size limit (bomb guard)", () => {
    const many = tar(Array.from({ length: 5 }, (_, i) => ({ name: `f${i}`, body: "1" })));
    expect(() => readTarEntries(many, { maxEntries: 3 })).toThrow(TarLimitError);
    const big = tar([{ name: "a", body: "x".repeat(600) }, { name: "b", body: "x".repeat(600) }]);
    expect(() => readTarEntries(big, { maxTotalBytes: 1000 })).toThrow(TarLimitError);
  });

  it("rejects a corrupt header checksum", () => {
    const bytes = tar([{ name: "a.txt", body: "a" }]);
    bytes[0] = "b".charCodeAt(0);
    expect(() => readTarEntries(bytes)).toThrow(/checksum/);
  });

  it("gunzips .tar.gz with an output cap", async () => {
    const raw = tar([{ name: "z.txt", body: "zipped" }]);
    const gz = new Uint8Array(gzipSync(raw));
    const out = await maybeGunzip(gz, { maxBytes: 1 << 20 });
    expect(readTarEntries(out).entries[0]!.path).toBe("z.txt");
    expect(await maybeGunzip(raw)).toBe(raw); // not gzip → untouched
    const bomb = new Uint8Array(gzipSync(new Uint8Array(4 << 20)));
    await expect(maybeGunzip(bomb, { maxBytes: 1 << 20 })).rejects.toThrow(TarLimitError);
  });
});


/** A pull-based source that records how much was read and whether it was cancelled. */
function source(bytes: Uint8Array, chunk: number) {
  const stats = { pulled: 0, cancelled: false };
  let off = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (off >= bytes.length) return ctrl.close();
      const next = bytes.slice(off, off + chunk);
      off += next.length;
      stats.pulled += next.length;
      ctrl.enqueue(next);
    },
    cancel() {
      stats.cancelled = true;
    },
  }, { highWaterMark: 0 });
  return { stream, stats };
}

describe("tarReader · bounded streaming scan (no whole-archive buffering)", () => {
  const fixture = () =>
    tar([
      { name: "src/", type: "5" },
      { name: "src/a.txt", body: "你好 tar" },
      { name: "big.bin", body: "x".repeat(300_000) },
      { name: "../evil", body: "no" },
      { name: "z.md", body: "# end" },
    ]);

  it("lists the same entries as the in-memory reader for any chunking, plain and gzip", async () => {
    const bytes = fixture();
    const expected = readTarEntries(bytes);
    for (const size of [1, 7, 511, 513, 65_536]) {
      const plain = await scanTarStream(source(bytes, size).stream);
      expect(plain.listing.entries, `chunk ${size}`).toEqual(expected.entries);
      expect(plain.listing.rejected).toEqual(["../evil"]);
    }
    const gz = await scanTarStream(source(new Uint8Array(gzipSync(bytes)), 4096).stream);
    expect(gz.listing.entries).toEqual(expected.entries);
  });

  it("never retains entry bodies while listing (memory stays bounded by the header buffer)", async () => {
    const out = await scanTarStream(source(fixture(), 65_536).stream);
    expect(out.peakRetainedBytes).toBeLessThanOrEqual(64 * 1024);
    expect(out.captured).toBeNull();
  });

  it("extracts one entry on demand and stops reading the archive right after it", async () => {
    const bytes = fixture();
    const target = readTarEntries(bytes).entries.find((e) => e.path === "src/a.txt")!;
    const src = source(bytes, 1024);
    const out = await scanTarStream(src.stream, { capture: target });
    expect(new TextDecoder().decode(out.captured!)).toBe("你好 tar");
    expect(src.stats.pulled).toBeLessThan(bytes.length / 10);
    expect(src.stats.cancelled).toBe(true);
  });

  it("aborts with TarLimitError once the transferred-bytes budget is exceeded and cancels the source", async () => {
    const src = source(fixture(), 4096);
    await expect(scanTarStream(src.stream, { maxInputBytes: 50_000 })).rejects.toBeInstanceOf(TarLimitError);
    expect(src.stats.cancelled).toBe(true);
    expect(src.stats.pulled).toBeLessThanOrEqual(50_000 + 4096);
  });

  it("stops a gzip bomb at the decompressed budget", async () => {
    const bomb = new Uint8Array(gzipSync(tar([{ name: "zeros.bin", body: "\0".repeat(2_000_000) }])));
    expect(bomb.length).toBeLessThan(20_000);
    await expect(scanTarStream(source(bomb, 1024).stream, { maxTotalBytes: 500_000 })).rejects.toBeInstanceOf(TarLimitError);
  });

  it("honours an AbortSignal mid-stream", async () => {
    const ctrl = new AbortController();
    const src = source(fixture(), 512);
    const p = scanTarStream(src.stream, { signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(src.stats.cancelled).toBe(true);
  });
});
