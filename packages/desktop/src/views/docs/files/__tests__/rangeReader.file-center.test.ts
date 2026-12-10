import { describe, expect, it, vi } from "vitest";
import { RangeTextReader } from "../rangeReader";

function source(text: string) {
  const bytes = new TextEncoder().encode(text);
  const fetchRange = vi.fn(async (start: number, end: number) => bytes.slice(start, end + 1));
  return { bytes, fetchRange };
}

describe("RangeTextReader", () => {
  it("indexes lines across tiny chunks without splitting multibyte characters", async () => {
    const text = "第一行 alpha\n第二行 βeta\n\n第四行🙂\n最后一行无换行";
    const { bytes, fetchRange } = source(text);
    const r = new RangeTextReader({ fetchRange, totalBytes: bytes.length, chunkSize: 7, maxChunks: 3 });
    await r.indexAll();
    expect(r.lineCount).toBe(5);
    expect(await r.getLines(0, 5)).toEqual(text.split("\n"));
    expect(await r.getLines(3, 1)).toEqual(["第四行🙂"]);
  });

  it("only fetches what is needed for the first screen and bounds cached chunks", async () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i} ${"x".repeat(40)}`);
    const { bytes, fetchRange } = source(lines.join("\n"));
    const chunkSize = 64 * 1024;
    const r = new RangeTextReader({ fetchRange, totalBytes: bytes.length, chunkSize, maxChunks: 4 });
    await r.indexUntil(50);
    expect(fetchRange).toHaveBeenCalledTimes(1);
    expect(r.fullyIndexed).toBe(false);
    expect(await r.getLines(0, 2)).toEqual(lines.slice(0, 2));
    await r.indexAll();
    expect(r.lineCount).toBe(20_000);
    expect(await r.getLines(19_998, 5)).toEqual(lines.slice(19_998));
    expect(r.cachedChunkCount).toBeLessThanOrEqual(4);
  });

  it("handles CRLF and an empty file", async () => {
    const { bytes, fetchRange } = source("a\r\nb\r\n");
    const r = new RangeTextReader({ fetchRange, totalBytes: bytes.length, chunkSize: 2 });
    await r.indexAll();
    expect(await r.getLines(0, 10)).toEqual(["a", "b"]);
    const empty = new RangeTextReader({ fetchRange: async () => new Uint8Array(), totalBytes: 0 });
    await empty.indexAll();
    expect(empty.lineCount).toBe(0);
  });

  it("serializes concurrent indexing (fast scroll) so line offsets are never duplicated", async () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `row-${i}`);
    const bytes = new TextEncoder().encode(lines.join("\n"));
    const fetchRange = vi.fn(async (start: number, end: number) => {
      await new Promise((r) => setTimeout(r, Math.random() * 3));
      return bytes.slice(start, end + 1);
    });
    const r = new RangeTextReader({ fetchRange, totalBytes: bytes.length, chunkSize: 512, maxChunks: 4 });
    const results = await Promise.all([r.getLines(100, 5), r.getLines(1500, 5), r.indexUntil(2500), r.getLines(2990, 20)]);
    await r.indexAll();
    expect(r.lineCount).toBe(3000);
    expect(results[0]).toEqual(lines.slice(100, 105));
    expect(results[1]).toEqual(lines.slice(1500, 1505));
    expect(results[3]).toEqual(lines.slice(2990));
    expect(await r.getLines(2999, 1)).toEqual(["row-2999"]);
  });
});
