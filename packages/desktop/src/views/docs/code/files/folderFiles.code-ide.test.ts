import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchFolderFileForSearch } from "./folderFiles.ts";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("code-ide fetchFolderFileForSearch (⇧⌘F budgeted read)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends maxBytes to the server and the AbortSignal to fetch", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(200, { ok: true, content: "foo", size: 3 }));
    vi.stubGlobal("fetch", fetchMock);
    const ac = new AbortController();
    const res = await fetchFolderFileForSearch("fld 1", "src/a.ts", { maxBytes: 4096, signal: ac.signal });
    expect(res).toBe("foo");
    const url = new URL(fetchMock.mock.calls[0]![0], "http://x");
    expect(url.pathname).toBe("/api/folders/fld%201/file");
    expect(url.searchParams.get("path")).toBe("src/a.ts");
    expect(url.searchParams.get("maxBytes")).toBe("4096");
    expect(fetchMock.mock.calls[0]![1]?.signal).toBe(ac.signal);
  });

  it("maps 413 / 415 to skip markers without content", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(413, { ok: false, skipped: "tooLarge", size: 9999 })));
    expect(await fetchFolderFileForSearch("f", "big.txt", { maxBytes: 10 })).toEqual({ skipped: "tooLarge", size: 9999 });
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(415, { ok: false, skipped: "binary", size: 12 })));
    expect(await fetchFolderFileForSearch("f", "a.bin", { maxBytes: 10 })).toEqual({ skipped: "binary", size: 12 });
  });

  it("cancels the in-flight request on abort and rejects with AbortError", async () => {
    let observed = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              observed = init.signal!.aborted;
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      ),
    );
    const ac = new AbortController();
    const p = fetchFolderFileForSearch("f", "a.ts", { maxBytes: 10, signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(observed).toBe(true);
  });

  it("treats a missing file / network error as empty text (not an abort)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(404, { ok: false })));
    expect(await fetchFolderFileForSearch("f", "gone.ts", { maxBytes: 10 })).toBe("");
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("network"))));
    expect(await fetchFolderFileForSearch("f", "a.ts", { maxBytes: 10 })).toBe("");
  });
});
