import { afterEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64, convertOptionsFor, importAsDoc, importAsSheet, MAX_IMPORT_BYTES, MAX_TEXT_IMPORT_BYTES } from "../convertActions";

afterEach(() => vi.unstubAllGlobals());

describe("convertActions", () => {
  it("covers every convertible type with doc / sheet / slide targets (native first, AI otherwise)", () => {
    const ids = (k: Parameters<typeof convertOptionsFor>[0], ext: string) => convertOptionsFor(k, ext).map((o) => o.id);
    expect(ids("spreadsheet", "xlsx")).toEqual(["import_sheet", "convert_sheet", "convert_doc", "convert_slide"]);
    expect(ids("csv", "csv")).toEqual(["import_sheet", "convert_sheet", "convert_doc", "convert_slide"]);
    expect(ids("spreadsheet", "numbers")).toEqual(["convert_sheet", "convert_doc", "convert_slide"]);
    expect(ids("office", "docx")).toEqual(["convert_doc", "convert_sheet", "convert_slide"]);
    expect(ids("office", "pptx")).toEqual(["convert_slide", "convert_doc", "convert_sheet"]);
    expect(ids("pdf", "pdf")).toEqual(["convert_doc", "convert_sheet", "convert_slide"]);
    expect(ids("text", "md")).toEqual(["import_doc", "convert_doc", "convert_sheet", "convert_slide"]);
    expect(ids("json", "json")).toEqual(["import_doc", "convert_sheet", "convert_doc"]);
    expect(ids("image", "png")).toEqual(["convert_doc", "convert_sheet"]);
    for (const k of ["zip", "tar", "binary", "video", "audio", "folder"] as const) expect(ids(k, "")).toEqual([]);
  });

  it("importAsDoc reads the original text and creates a real editable doc (code / json fenced)", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith("/api/files/raw")) return new Response('{"a":1}');
      return new Response(JSON.stringify({ doc: { id: "doc_new" } }));
    }));
    const res = await importAsDoc({ url: "/api/files/raw?path=%2Fx%2Fcfg.json", fileName: "cfg.json", ext: "json", projectId: "p1", parentId: "fld" });
    expect(res).toEqual({ ok: true, docId: "doc_new" });
    expect(calls[1]!.url).toBe("/api/docs");
    expect(JSON.parse(String(calls[1]!.init!.body))).toEqual({
      title: "cfg", kind: "doc", content: '```json\n{"a":1}\n```', projectId: "p1", parentId: "fld",
    });
  });

  it("importAsDoc keeps markdown as-is and refuses files over the text limit", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) =>
      url === "/r" ? new Response("# 标题\n正文") : new Response(JSON.stringify({ doc: { id: "d" }, echo: init?.body }))));
    expect(await importAsDoc({ url: "/r", fileName: "a.md", ext: "md" })).toEqual({ ok: true, docId: "d" });
    const body = JSON.parse(String((vi.mocked(fetch).mock.calls[1]![1] as RequestInit).body));
    expect(body.content).toBe("# 标题\n正文");
    expect(await importAsDoc({ url: "/r", fileName: "big.txt", ext: "txt", sizeBytes: MAX_TEXT_IMPORT_BYTES + 1 })).toMatchObject({ ok: false });
  });

  it("base64-encodes large buffers without stack overflow", () => {
    const big = new Uint8Array(300_000).map((_, i) => i % 256);
    expect(Buffer.from(bytesToBase64(big), "base64").equals(Buffer.from(big))).toBe(true);
  });

  it("importAsSheet downloads the original and posts it to the server-native importer", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith("/api/attachments")) return new Response("a,b\n1,2");
      return new Response(JSON.stringify({ ok: true, doc: { id: "sheet_1" }, rowCount: 1 }));
    }));
    const res = await importAsSheet({ url: "/api/attachments/att_1/data.csv", fileName: "data.csv", projectId: "p1" });
    expect(res).toEqual({ ok: true, docId: "sheet_1" });
    expect(calls[1]!.url).toBe("/api/docs/import-xlsx");
    expect(JSON.parse(String(calls[1]!.init!.body))).toEqual({ base64: btoa("a,b\n1,2"), filename: "data.csv", title: "data", projectId: "p1" });
  });

  it("refuses oversize files and surfaces server errors", async () => {
    expect(await importAsSheet({ url: "/x", fileName: "x.xlsx", sizeBytes: MAX_IMPORT_BYTES + 1 })).toMatchObject({ ok: false });
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      url === "/x" ? new Response("zz") : new Response(JSON.stringify({ ok: false, error: "bad xlsx" }), { status: 400 })));
    expect(await importAsSheet({ url: "/x", fileName: "x.xlsx" })).toEqual({ ok: false, error: "bad xlsx" });
  });
});
