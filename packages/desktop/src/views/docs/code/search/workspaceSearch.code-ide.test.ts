import { describe, expect, it, vi } from "vitest";
import { searchWorkspace, type WorkspaceReadOptions, type WorkspaceReadResult } from "./workspaceSearch.ts";

function files(map: Record<string, string>) {
  return {
    list: Object.keys(map).map((relativePath) => ({ relativePath })),
    read: vi.fn(async (rel: string, _opts: WorkspaceReadOptions): Promise<WorkspaceReadResult> => map[rel] ?? ""),
  };
}

describe("code-ide workspace search (⇧⌘F fallback)", () => {
  it("finds matches with line/column, sorted by path then line", async () => {
    const f = files({ "b.ts": "foo\nbar foo", "a.ts": "x\nfoo" });
    const res = await searchWorkspace({ files: f.list, query: "foo", readFile: f.read });
    expect(res.results.map((r) => `${r.relativePath}:${r.line}:${r.column}`)).toEqual(["a.ts:2:1", "b.ts:1:1", "b.ts:2:5"]);
    expect(res.results[2]!.preview).toBe("bar foo");
    expect(res.truncated).toBe(false);
  });

  it("is case-insensitive by default and supports case-sensitive mode", async () => {
    const f = files({ "a.ts": "Foo\nfoo" });
    expect((await searchWorkspace({ files: f.list, query: "foo", readFile: f.read })).results).toHaveLength(2);
    expect((await searchWorkspace({ files: f.list, query: "foo", readFile: f.read, caseSensitive: true })).results).toHaveLength(1);
  });

  it("prefers unsaved open-tab text over disk", async () => {
    const f = files({ "a.ts": "old" });
    const res = await searchWorkspace({ files: f.list, query: "new", readFile: f.read, openTexts: new Map([["a.ts", "new text"]]) });
    expect(res.results).toHaveLength(1);
    expect(f.read).not.toHaveBeenCalled();
  });

  it("enforces file count, per-file and total byte caps and skips binary", async () => {
    const map: Record<string, string> = { "bin.dat": "foo\u0000", "big.txt": `foo${"x".repeat(50)}` };
    for (let i = 0; i < 10; i += 1) map[`f${i}.ts`] = "foo";
    const f = files(map);
    const res = await searchWorkspace({
      files: f.list,
      query: "foo",
      readFile: f.read,
      limits: { maxFiles: 5, maxFileBytes: 20, maxTotalBytes: 1000, maxResults: 100 },
    });
    expect(res.scannedFiles).toBeLessThanOrEqual(5);
    expect(res.skipped.binary + res.skipped.tooLarge).toBeGreaterThanOrEqual(1);
    expect(res.truncated).toBe(true);
    expect(res.results.every((r) => r.relativePath !== "bin.dat" && r.relativePath !== "big.txt")).toBe(true);
  });

  it("stops at maxResults", async () => {
    const f = files({ "a.ts": "foo\n".repeat(50) });
    const res = await searchWorkspace({ files: f.list, query: "foo", readFile: f.read, limits: { maxResults: 10 } });
    expect(res.results).toHaveLength(10);
    expect(res.truncated).toBe(true);
  });

  it("can be cancelled", async () => {
    const ac = new AbortController();
    const f = files({ "a.ts": "foo", "b.ts": "foo" });
    f.read.mockImplementation(async () => {
      ac.abort();
      return "foo";
    });
    await expect(searchWorkspace({ files: f.list, query: "foo", readFile: f.read, signal: ac.signal })).rejects.toThrow(/abort/i);
  });

  it("returns nothing for an empty query", async () => {
    const f = files({ "a.ts": "foo" });
    expect((await searchWorkspace({ files: f.list, query: "  ", readFile: f.read })).results).toEqual([]);
  });

  /* ---- byte budget enforced BEFORE transfer + AbortSignal threading (review blocker) ---- */

  it("never fetches a file whose known size exceeds the per-file byte budget", async () => {
    const f = files({ "big.txt": "foo", "a.ts": "foo" });
    const list = [{ relativePath: "a.ts", size: 3 }, { relativePath: "big.txt", size: 5000 }];
    const res = await searchWorkspace({ files: list, query: "foo", readFile: f.read, limits: { maxFileBytes: 100 } });
    expect(f.read.mock.calls.map((c) => c[0])).toEqual(["a.ts"]);
    expect(res.skipped.tooLarge).toBe(1);
    expect(res.truncated).toBe(true);
  });

  it("passes maxBytes = min(per-file budget, remaining total budget) to every read", async () => {
    const f = files({ "a.ts": "foo1234567", "b.ts": "foo" });
    await searchWorkspace({ files: f.list, query: "foo", readFile: f.read, limits: { maxFileBytes: 50, maxTotalBytes: 30 } });
    expect(f.read.mock.calls.map((c) => [c[0], c[1].maxBytes])).toEqual([
      ["a.ts", 30],
      ["b.ts", 20],
    ]);
  });

  it("counts the total budget in UTF-8 bytes and stops reading once it is spent", async () => {
    const f = files({ "a.ts": "foo中文中文", "b.ts": "foo", "c.ts": "foo" });
    const list = [{ relativePath: "a.ts" }, { relativePath: "b.ts", size: 3 }, { relativePath: "c.ts", size: 3 }];
    // a.ts = 3 + 4*3 = 15 bytes; budget 16 leaves 1 byte, b.ts (3 bytes) must not be fetched
    const res = await searchWorkspace({ files: list, query: "foo", readFile: f.read, limits: { maxTotalBytes: 16 } });
    expect(f.read.mock.calls.map((c) => c[0])).toEqual(["a.ts"]);
    expect(res.results.map((r) => r.relativePath)).toEqual(["a.ts"]);
    expect(res.truncated).toBe(true);
  });

  it("stops further reads when the server reports the remaining total budget is exceeded", async () => {
    const f = files({ "a.ts": "foo", "b.ts": "foo", "c.ts": "foo" });
    f.read.mockImplementation(async (rel: string) => (rel === "b.ts" ? { skipped: "tooLarge", size: 999 } : "foo"));
    const res = await searchWorkspace({ files: f.list, query: "foo", readFile: f.read, limits: { maxFileBytes: 1000, maxTotalBytes: 100 } });
    expect(f.read.mock.calls.map((c) => c[0])).toEqual(["a.ts", "b.ts"]);
    expect(res.truncated).toBe(true);
  });

  it("keeps going after a per-file server refusal (413) and a binary refusal (415)", async () => {
    const f = files({ "a.ts": "", "b.ts": "", "c.ts": "foo" });
    f.read.mockImplementation(async (rel: string) =>
      rel === "a.ts" ? { skipped: "tooLarge", size: 5000 } : rel === "b.ts" ? { skipped: "binary", size: 10 } : "foo",
    );
    const res = await searchWorkspace({ files: f.list, query: "foo", readFile: f.read, limits: { maxFileBytes: 100 } });
    expect(res.results.map((r) => r.relativePath)).toEqual(["c.ts"]);
    expect(res.skipped).toEqual({ binary: 1, tooLarge: 1 });
  });

  it("never transfers files with a known binary extension", async () => {
    const f = files({ "logo.png": "foo", "app.wasm": "foo", "a.ts": "foo", "lib.so": "foo" });
    const res = await searchWorkspace({ files: f.list, query: "foo", readFile: f.read });
    expect(f.read.mock.calls.map((c) => c[0])).toEqual(["a.ts"]);
    expect(res.skipped.binary).toBe(3);
  });

  it("threads the AbortSignal into every read and aborts the in-flight one", async () => {
    const ac = new AbortController();
    const f = files({ "a.ts": "foo", "b.ts": "foo", "c.ts": "foo" });
    const seen: AbortSignal[] = [];
    let observedAbortInFlight = false;
    f.read.mockImplementation(
      (rel: string, opts: WorkspaceReadOptions) =>
        new Promise<WorkspaceReadResult>((resolve, reject) => {
          seen.push(opts.signal!);
          if (rel === "a.ts") return resolve("foo");
          opts.signal!.addEventListener("abort", () => {
            observedAbortInFlight = true;
            reject(new DOMException("aborted", "AbortError"));
          });
          queueMicrotask(() => ac.abort());
        }),
    );
    await expect(searchWorkspace({ files: f.list, query: "foo", readFile: f.read, signal: ac.signal })).rejects.toThrow(/abort/i);
    expect(seen.every((s) => s === ac.signal)).toBe(true);
    expect(observedAbortInFlight).toBe(true);
    expect(f.read.mock.calls.map((c) => c[0])).toEqual(["a.ts", "b.ts"]);
  });

  it("rejects instead of returning partial results when aborted even if the read ignores the signal", async () => {
    const ac = new AbortController();
    const f = files({ "a.ts": "foo", "b.ts": "foo" });
    f.read.mockImplementation(async () => {
      ac.abort();
      return "foo";
    });
    await expect(searchWorkspace({ files: f.list, query: "foo", readFile: f.read, signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(f.read).toHaveBeenCalledTimes(1);
  });

  it("does not read anything when the signal is already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const f = files({ "a.ts": "foo" });
    await expect(searchWorkspace({ files: f.list, query: "foo", readFile: f.read, signal: ac.signal })).rejects.toThrow(/abort/i);
    expect(f.read).not.toHaveBeenCalled();
  });
});
