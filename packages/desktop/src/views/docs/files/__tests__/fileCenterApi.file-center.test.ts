import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchByteRange, searchDocs } from "../fileCenterApi";

afterEach(() => vi.unstubAllGlobals());

describe("fileCenterApi", () => {
  it("searchDocs calls the vault FTS route and returns structured hits", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true, hits: [{ docId: "d", title: "t", kind: "doc", snippet: "<b>x</b>", score: 1 }], engine: "fts5" })));
    vi.stubGlobal("fetch", fetchMock);
    const res = await searchDocs("合同 条款", { limit: 30 });
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/docs/search?q=%E5%90%88%E5%90%8C+%E6%9D%A1%E6%AC%BE&limit=30");
    expect(res).toEqual({ ok: true, engine: "fts5", hits: [{ docId: "d", title: "t", kind: "doc", snippet: "<b>x</b>", score: 1 }] });
  });

  it("searchDocs surfaces server errors and network failures without throwing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false, code: "PAIRING_REQUIRED", error: "需要配对" }), { status: 401 })));
    expect(await searchDocs("abc")).toEqual({ ok: false, status: 401, code: "PAIRING_REQUIRED", error: "需要配对" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    expect(await searchDocs("abc")).toMatchObject({ ok: false, status: 0 });
  });

  it("propagates aborts as a distinct result", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("aborted", "AbortError"); }));
    expect(await searchDocs("abc")).toMatchObject({ ok: false, code: "ABORTED" });
  });

  it("fetchByteRange sends an inclusive Range header and validates 206 length", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new Uint8Array([1, 2, 3]), { status: 206 }));
    vi.stubGlobal("fetch", fetchMock);
    const bytes = await fetchByteRange("/api/attachments/att_1/x.log", 10, 12);
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toEqual({ Range: "bytes=10-12" });
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
  });

  it("fetchByteRange slices a 200 full-body fallback (server ignored Range)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([0, 1, 2, 3, 4, 5]), { status: 200 })));
    expect(Array.from(await fetchByteRange("/x", 2, 4))).toEqual([2, 3, 4]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 416 })));
    await expect(fetchByteRange("/x", 2, 4)).rejects.toThrow(/416/);
  });
});
