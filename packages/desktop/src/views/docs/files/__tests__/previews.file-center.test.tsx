// @vitest-environment happy-dom
import { gzipSync } from "node:zlib";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CsvGridViewer } from "../preview/CsvGridViewer";
import { LargeTextViewer } from "../preview/LargeTextViewer";
import { TarArchivePreview } from "../preview/TarArchivePreview";
import { click, flush, mount, type Mounted } from "./harness";

let m: Mounted | null = null;
afterEach(() => {
  m?.unmount();
  m = null;
  vi.unstubAllGlobals();
});

function rangeServer(bytes: Uint8Array) {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const range = (init?.headers as Record<string, string> | undefined)?.Range;
    calls.push(range ?? "full");
    if (!range) return new Response(new Blob([bytes as BlobPart]), { status: 200 });
    const [, s, e] = /bytes=(\d+)-(\d+)/.exec(range)!;
    const start = Number(s);
    const end = Math.min(Number(e), bytes.length - 1);
    return new Response(new Blob([bytes.slice(start, end + 1) as BlobPart]), {
      status: 206,
      headers: { "Content-Range": `bytes ${start}-${end}/${bytes.length}` },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

describe("LargeTextViewer", () => {
  it("streams a big log through Range requests and renders only visible lines", async () => {
    const lines = Array.from({ length: 50_000 }, (_, i) => `2026-12-09 INFO request ${i} ok`);
    const bytes = new TextEncoder().encode(lines.join("\n"));
    const { calls } = rangeServer(bytes);
    m = mount(<LargeTextViewer url="/api/attachments/att_1/app.log" viewportHeightFallback={400} />);
    await flush(10);
    expect(calls.every((c) => c !== "full")).toBe(true);
    const rendered = document.querySelectorAll("[data-text-line]");
    expect(rendered.length).toBeGreaterThan(5);
    expect(rendered.length).toBeLessThan(80);
    expect(rendered[0]!.textContent).toContain("request 0 ok");
    // never downloads the whole 1.5 MB file just to show the first screen
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it("shows an error state when the server rejects the range", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 403 })));
    m = mount(<LargeTextViewer url="/x.log" viewportHeightFallback={400} />);
    await flush(10);
    expect(document.querySelector("[data-preview-error]")).not.toBeNull();
  });
});

describe("CsvGridViewer", () => {
  it("streams CSV into a virtual grid with a header row and a row cap notice", async () => {
    const body = ["name,amount", ...Array.from({ length: 300 }, (_, i) => `"客户, ${i}",${i}`)].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
    m = mount(<CsvGridViewer url="/data.csv" maxRows={200} viewportHeightFallback={400} />);
    await flush(10);
    const header = Array.from(document.querySelectorAll("[role=columnheader]")).map((h) => h.textContent);
    expect(header).toEqual(["#", "name", "amount"]);
    const cells = document.querySelectorAll("[data-csv-row]");
    expect(cells.length).toBeGreaterThan(5);
    expect(cells.length).toBeLessThan(80);
    expect(cells[0]!.textContent).toContain("客户, 0");
    expect(document.body.textContent).toContain("仅显示前 200 行");
  });
});

function tarBytes(entries: Array<{ name: string; body?: string; type?: string }>): Uint8Array {
  const parts: number[] = [];
  for (const e of entries) {
    const body = new TextEncoder().encode(e.body ?? "");
    const h = new Uint8Array(512);
    const put = (s: string, o: number) => h.set(new TextEncoder().encode(s), o);
    put(e.name, 0);
    put(body.length.toString(8).padStart(11, "0") + "\0", 124);
    put("        ", 148);
    put(e.type ?? "0", 156);
    put("ustar\0", 257);
    let sum = 0;
    for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    for (const b of h) parts.push(b);
    for (const b of body) parts.push(b);
    for (let i = 0; i < (512 - (body.length % 512)) % 512; i += 1) parts.push(0);
  }
  for (let i = 0; i < 1024; i += 1) parts.push(0);
  return new Uint8Array(parts);
}

describe("TarArchivePreview", () => {
  it("lists a .tar.gz tree, hides unsafe entries and previews a text entry on demand", async () => {
    const gz = new Uint8Array(gzipSync(tarBytes([
      { name: "proj/", type: "5" },
      { name: "proj/README.md", body: "# 你好" },
      { name: "../evil.sh", body: "rm -rf" },
    ])));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(gz)));
    m = mount(<TarArchivePreview url="/api/attachments/att_2/src.tar.gz" fileName="src.tar.gz" />);
    await flush(15);
    const entries = Array.from(document.querySelectorAll("[data-archive-entry]")).map((e) => e.getAttribute("data-archive-entry"));
    expect(entries).toEqual(["proj", "proj/README.md"]);
    expect(document.body.textContent).toContain("已拦截 1 个不安全路径");
    click(document.querySelector('[data-archive-entry="proj/README.md"]')!);
    await flush();
    expect(document.querySelector("[data-archive-text]")!.textContent).toBe("# 你好");
  });

  it("streams the listing (never buffers the whole archive) and extracts a plain-tar entry with one Range request", async () => {
    const big = "y".repeat(400_000);
    const bytes = tarBytes([
      { name: "logs/", type: "5" },
      { name: "logs/huge.log", body: big },
      { name: "notes.txt", body: "只读我" },
    ]);
    const arrayBufferSpy = vi.spyOn(Response.prototype, "arrayBuffer");
    const { calls, fetchMock } = rangeServer(bytes);
    m = mount(<TarArchivePreview url="/api/attachments/att_3/logs.tar" fileName="logs.tar" />);
    await flush(15);
    expect(Array.from(document.querySelectorAll("[data-archive-entry]")).map((e) => e.getAttribute("data-archive-entry"))).toEqual([
      "logs",
      "logs/huge.log",
      "notes.txt",
    ]);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect((fetchMock.mock.calls[0]![1] as RequestInit).signal).toBeInstanceOf(AbortSignal);

    click(document.querySelector('[data-archive-entry="notes.txt"]')!);
    await flush(10);
    expect(document.querySelector("[data-archive-text]")!.textContent).toBe("只读我");
    const notesOffset = 512 + Math.ceil(big.length / 512) * 512 + 512 + 512;
    const notesLen = new TextEncoder().encode("只读我").length;
    expect(calls.at(-1)).toBe(`bytes=${notesOffset}-${notesOffset + notesLen - 1}`);
    arrayBufferSpy.mockRestore();
  });

  it("aborts the in-flight download when the preview closes", async () => {
    let seen: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: RequestInit) => {
        seen = init?.signal ?? undefined;
        return new Response(new ReadableStream({ pull() {} }));
      }),
    );
    m = mount(<TarArchivePreview url="/slow.tar" fileName="slow.tar" />);
    await flush(3);
    m.unmount();
    m = null;
    expect(seen?.aborted).toBe(true);
  });

  it("refuses archives over the download cap", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("x", { headers: { "Content-Length": String(600 * 1024 * 1024) } })));
    m = mount(<TarArchivePreview url="/big.tar" fileName="big.tar" sizeBytes={600 * 1024 * 1024} />);
    await flush();
    expect(document.querySelector("[data-preview-error]")!.textContent).toContain("过大");
  });
});
