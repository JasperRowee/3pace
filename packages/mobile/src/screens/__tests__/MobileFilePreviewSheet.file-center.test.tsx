// @vitest-environment happy-dom
import { gzipSync } from "node:zlib";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileApiClient } from "../../api.ts";
import {
  MOBILE_CSV_RENDER_ROWS,
  MOBILE_TEXT_MAX_BYTES,
  MOBILE_TEXT_PAGE_BYTES,
  MobileFilePreviewSheet,
  fetchTextPage,
  listMobileArchive,
  parseCsvPreview,
} from "../MobileFilePreviewSheet.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Minimal stored (no compression) zip writer for fixtures. */
function zip(entries: Array<{ name: string; body: string }>): Uint8Array {
  const enc = new TextEncoder();
  const locals: number[] = [];
  const central: number[] = [];
  const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
  const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
  for (const e of entries) {
    const name = enc.encode(e.name);
    const body = enc.encode(e.body);
    const offset = locals.length;
    locals.push(...u32(0x04034b50), ...u16(20), ...u16(0x800), ...u16(0), ...u32(0), ...u32(0), ...u32(body.length), ...u32(body.length), ...u16(name.length), ...u16(0), ...name, ...body);
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x800), ...u16(0), ...u32(0), ...u32(0), ...u32(body.length), ...u32(body.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...name);
  }
  const eocd = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(central.length), ...u32(locals.length), ...u16(0)];
  return new Uint8Array([...locals, ...central, ...eocd]);
}

function tarGz(name: string, body: string): Uint8Array {
  const b = new TextEncoder().encode(body);
  const h = new Uint8Array(512);
  const put = (s: string, o: number) => h.set(new TextEncoder().encode(s), o);
  put(name, 0);
  put(b.length.toString(8).padStart(11, "0") + "\0", 124);
  put("        ", 148);
  put("0", 156);
  put("ustar\0", 257);
  let sum = 0;
  for (const x of h) sum += x;
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  const out = new Uint8Array(512 + 512 + 1024);
  out.set(h, 0);
  out.set(b, 512);
  return new Uint8Array(gzipSync(out));
}

describe("listMobileArchive", () => {
  it("lists zip central-directory entries and drops unsafe paths", async () => {
    const res = await listMobileArchive(zip([{ name: "docs/a.md", body: "# a" }, { name: "../evil", body: "x" }, { name: "b.txt", body: "bb" }]), "x.zip");
    expect(res.entries.map((e) => [e.path, e.size])).toEqual([["docs/a.md", 3], ["b.txt", 2]]);
    expect(res.rejected).toBe(1);
  });
  it("lists tar.gz entries", async () => {
    const res = await listMobileArchive(tarGz("src/main.ts", "export {}"), "src.tar.gz");
    expect(res.entries.map((e) => e.path)).toEqual(["src/main.ts"]);
  });
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("MobileFilePreviewSheet archive preview", () => {
  it("lists a zip attachment in-app without calling the nonexistent /api/archives/list", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(new Blob([zip([{ name: "readme.md", body: "hi" }]) as BlobPart]));
    }));
    const api = { baseUrl: "http://mac.local:19300", fetchArtifactContent: async () => null } as unknown as MobileApiClient;
    act(() =>
      root.render(
        <MobileFilePreviewSheet
          target={{ attachment: { id: "att_1", name: "bundle.zip", mimeType: "application/zip", sizeBytes: 200, kind: "file", url: "/api/attachments/att_1-bundle.zip" } }}
          api={api}
          onForward={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    for (let i = 0; i < 8; i += 1) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(urls.some((u) => u.includes("/api/archives/list"))).toBe(false);
    expect(document.querySelector('[data-archive-entry="readme.md"]')).not.toBeNull();
  });
});

/** Range-capable fake server; records Range headers and whether a full body was cancelled early. */
function rangeServer(bytes: Uint8Array, opts: { ignoreRange?: boolean } = {}) {
  const ranges: string[] = [];
  const stats = { pulled: 0, cancelled: false };
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range");
    ranges.push(range ?? "full");
    if (range && !opts.ignoreRange) {
      const [, s, e] = /bytes=(\d+)-(\d+)/.exec(range)!;
      const start = Number(s);
      const end = Math.min(Number(e), bytes.length - 1);
      return new Response(new Blob([bytes.slice(start, end + 1) as BlobPart]), {
        status: 206,
        headers: { "Content-Range": `bytes ${start}-${end}/${bytes.length}` },
      });
    }
    let off = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (off >= bytes.length) return c.close();
        const chunk = bytes.slice(off, off + 64 * 1024);
        off += chunk.length;
        stats.pulled += chunk.length;
        c.enqueue(chunk);
      },
      cancel() {
        stats.cancelled = true;
      },
    }, { highWaterMark: 0 });
    return new Response(body, { status: 200, headers: { "Content-Length": String(bytes.length) } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { ranges, stats, fetchMock };
}

const settle = async (n = 10) => {
  for (let i = 0; i < n; i += 1) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
};

describe("fetchTextPage · bounded segmented reads", () => {
  it("reads exactly one page with a Range request and reports the total size", async () => {
    const bytes = new TextEncoder().encode("a".repeat(1000));
    const { ranges } = rangeServer(bytes);
    const page = await fetchTextPage("http://h/x.log", 100, 200);
    expect(ranges).toEqual(["bytes=100-299"]);
    expect(page.bytes.length).toBe(200);
    expect(page.totalBytes).toBe(1000);
    expect(page.eof).toBe(false);
  });

  it("when the server ignores Range it stops reading after the page and cancels the download", async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024).fill(97);
    const { stats } = rangeServer(bytes, { ignoreRange: true });
    const page = await fetchTextPage("http://h/x.log", 0, MOBILE_TEXT_PAGE_BYTES);
    expect(page.bytes.length).toBe(MOBILE_TEXT_PAGE_BYTES);
    expect(stats.cancelled).toBe(true);
    expect(stats.pulled).toBeLessThan(MOBILE_TEXT_PAGE_BYTES + 128 * 1024);
  });
});

describe("MobileFilePreviewSheet · big text is paged, never fully downloaded", () => {
  function renderText(size: number, text?: string) {
    const bytes = text ? new TextEncoder().encode(text) : new Uint8Array(size).fill(0x61);
    const server = rangeServer(bytes);
    const api = { baseUrl: "http://mac.local:19300", fetchArtifactContent: async () => null } as unknown as MobileApiClient;
    const textSpy = vi.spyOn(Response.prototype, "text");
    act(() =>
      root.render(
        <MobileFilePreviewSheet
          target={{ attachment: { id: "att_log", name: "server.log", mimeType: "text/plain", sizeBytes: bytes.length, kind: "file", url: "/api/attachments/att_log-server.log" } }}
          api={api}
          onForward={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    return { ...server, textSpy, bytes };
  }

  it("keeps reading past 2 MiB in a fixed-memory sliding window, and can scroll back", async () => {
    const size = 5 * 1024 * 1024;
    const bytes = new Uint8Array(size).fill(0x61);
    bytes.set(new TextEncoder().encode("TAIL-MARK!"), size - 10);
    bytes.set(new TextEncoder().encode("HEAD-MARK!"), 0);
    const server = rangeServer(bytes);
    const api = { baseUrl: "http://mac.local:19300", fetchArtifactContent: async () => null } as unknown as MobileApiClient;
    const textSpy = vi.spyOn(Response.prototype, "text");
    act(() =>
      root.render(
        <MobileFilePreviewSheet
          target={{ attachment: { id: "att_log", name: "server.log", mimeType: "text/plain", sizeBytes: size, kind: "file", url: "/api/attachments/att_log-server.log" } }}
          api={api}
          onForward={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    await settle();
    expect(textSpy).not.toHaveBeenCalled();
    expect(server.ranges).toEqual([`bytes=0-${MOBILE_TEXT_PAGE_BYTES - 1}`]);
    const pre = () => document.querySelector("pre")!.textContent!;
    expect(pre().length).toBe(MOBILE_TEXT_PAGE_BYTES);
    let maxShown = 0;
    for (let i = 1; i < size / MOBILE_TEXT_PAGE_BYTES; i += 1) {
      const more = document.querySelector<HTMLButtonElement>("[data-mobile-text-more]")!;
      expect(more, `page ${i}`).not.toBeNull();
      act(() => more.click());
      await settle();
      maxShown = Math.max(maxShown, pre().length);
    }
    // the whole 5 MiB file was reachable, but never more than the window was held / rendered
    expect(maxShown).toBeLessThanOrEqual(MOBILE_TEXT_MAX_BYTES);
    expect(pre().endsWith("TAIL-MARK!")).toBe(true);
    expect(pre()).not.toContain("HEAD-MARK!");
    expect(document.querySelector("[data-mobile-text-more]")).toBeNull();
    expect(document.querySelector("[data-mobile-text-window]")!.textContent).toContain("5.00 MB");
    // scroll back to the start of the file, page by page
    for (let guard = 0; guard < 40 && document.querySelector("[data-mobile-text-prev]"); guard += 1) {
      act(() => document.querySelector<HTMLButtonElement>("[data-mobile-text-prev]")!.click());
      await settle();
      expect(pre().length).toBeLessThanOrEqual(MOBILE_TEXT_MAX_BYTES);
    }
    expect(pre().startsWith("HEAD-MARK!")).toBe(true);
    expect(document.querySelector("[data-mobile-text-more]")).not.toBeNull();
    textSpy.mockRestore();
  });

  it("decodes multi-byte characters split across page boundaries", async () => {
    // 3-byte chars: page boundary (256 KiB) is not a multiple of 3
    const text = "中".repeat(MOBILE_TEXT_PAGE_BYTES / 3 + 10);
    renderText(0, text);
    await settle();
    act(() => document.querySelector<HTMLButtonElement>("[data-mobile-text-more]")!.click());
    await settle();
    const shown = document.querySelector("pre")!.textContent!;
    expect(shown).toBe(text);
    expect(document.querySelector("[data-mobile-text-more]")).toBeNull();
  });
});

describe("parseCsvPreview", () => {
  it("parses quoted fields, detects the delimiter and holds back the incomplete last line until EOF", () => {
    const text = 'name,amount,note\n"Acme, Inc",100,"say ""hi"""\nBeta,20,ok\nGam';
    const partial = parseCsvPreview(text, false);
    expect(partial.header).toEqual(["name", "amount", "note"]);
    expect(partial.rows).toEqual([["Acme, Inc", "100", 'say "hi"'], ["Beta", "20", "ok"]]);
    expect(parseCsvPreview(text, true).rows.at(-1)).toEqual(["Gam"]);
    expect(parseCsvPreview("a\tb\n1\t2\n", true)).toMatchObject({ delimiter: "\t", header: ["a", "b"], rows: [["1", "2"]] });
  });
});

describe("MobileFilePreviewSheet · CSV table and on-demand local reads", () => {
  const api = {
    baseUrl: "http://mac.local:19300",
    fetchArtifactContent: async () => null,
    fetchLocalFileContent: vi.fn(async () => "WHOLE FILE"),
  } as unknown as MobileApiClient & { fetchLocalFileContent: ReturnType<typeof vi.fn> };

  it("renders a CSV attachment as a table (sticky header), paged with Range", async () => {
    const csv = "区域,金额\n北区,100\n南区,80\n";
    const { ranges } = rangeServer(new TextEncoder().encode(csv));
    act(() =>
      root.render(
        <MobileFilePreviewSheet
          target={{ attachment: { id: "att_csv", name: "收入.csv", mimeType: "text/csv", sizeBytes: 30, kind: "file", url: "/api/attachments/att_csv-收入.csv" } }}
          api={api}
          onForward={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    await settle();
    expect(ranges[0]).toMatch(/^bytes=0-/);
    const table = document.querySelector("[data-mobile-csv-table]")!;
    expect(table).not.toBeNull();
    expect(Array.from(table.querySelectorAll("thead th")).map((e) => e.textContent)).toEqual(["区域", "金额"]);
    expect(Array.from(table.querySelectorAll("tbody tr")).map((tr) => Array.from(tr.querySelectorAll("td")).map((td) => td.textContent))).toEqual([
      ["北区", "100"],
      ["南区", "80"],
    ]);
  });

  it("bounds rendered CSV rows and reveals more on demand", async () => {
    const lines = ["a,b", ...Array.from({ length: MOBILE_CSV_RENDER_ROWS + 50 }, (_, i) => `${i},x`)];
    rangeServer(new TextEncoder().encode(`${lines.join("\n")}\n`));
    act(() =>
      root.render(
        <MobileFilePreviewSheet
          target={{ attachment: { id: "att_big", name: "big.csv", mimeType: "text/csv", sizeBytes: 1, kind: "file", url: "/api/attachments/att_big-big.csv" } }}
          api={api}
          onForward={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    await settle();
    expect(document.querySelectorAll("[data-mobile-csv-table] tbody tr").length).toBe(MOBILE_CSV_RENDER_ROWS);
    act(() => document.querySelector<HTMLButtonElement>("[data-mobile-csv-more]")!.click());
    expect(document.querySelectorAll("[data-mobile-csv-table] tbody tr").length).toBe(MOBILE_CSV_RENDER_ROWS + 50);
  });

  it("reads a large local file page by page through the raw route instead of loading it whole", async () => {
    const { ranges, fetchMock } = rangeServer(new Uint8Array(3 * 1024 * 1024).fill(0x62));
    act(() =>
      root.render(
        <MobileFilePreviewSheet target={{ localFilePath: "/Users/me/repo/app.log" }} api={api} onForward={() => {}} onClose={() => {}} />,
      ),
    );
    await settle();
    expect(api.fetchLocalFileContent).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0]![0])).toContain(`/api/files/raw?path=${encodeURIComponent("/Users/me/repo/app.log")}`);
    expect(ranges[0]).toBe(`bytes=0-${MOBILE_TEXT_PAGE_BYTES - 1}`);
    expect(document.querySelector("pre")!.textContent!.length).toBe(MOBILE_TEXT_PAGE_BYTES);
    expect(document.querySelector("[data-mobile-text-more]")).not.toBeNull();
  });
});

describe("MobileFilePreviewSheet · CSV larger than 2 MiB", () => {
  it("keeps the header while the window slides past 2 MiB", async () => {
    const header = "id,city,amount\n";
    const rows: string[] = [];
    let n = 0;
    let len = header.length;
    while (len < 3 * 1024 * 1024) {
      const line = `${n},城市${n % 7},${n * 3}\n`;
      rows.push(line);
      len += new TextEncoder().encode(line).length;
      n += 1;
    }
    const csv = header + rows.join("");
    const { ranges } = rangeServer(new TextEncoder().encode(csv));
    const api = { baseUrl: "http://mac.local:19300", fetchArtifactContent: async () => null } as unknown as MobileApiClient;
    act(() =>
      root.render(
        <MobileFilePreviewSheet
          target={{ attachment: { id: "att_big", name: "大表.csv", mimeType: "text/csv", sizeBytes: csv.length, kind: "file", url: "/api/attachments/att_big-大表.csv" } }}
          api={api}
          onForward={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    await settle();
    for (let guard = 0; guard < 40 && document.querySelector("[data-mobile-text-more]"); guard += 1) {
      act(() => document.querySelector<HTMLButtonElement>("[data-mobile-text-more]")!.click());
      await settle();
    }
    expect(ranges.length).toBeGreaterThan(MOBILE_TEXT_MAX_BYTES / MOBILE_TEXT_PAGE_BYTES);
    const ths = Array.from(document.querySelectorAll("[data-mobile-csv-table] th")).map((e) => e.textContent);
    expect(ths).toEqual(["id", "city", "amount"]);
    const firstCell = document.querySelector("[data-mobile-csv-table] tbody td")!.textContent!;
    expect(Number(firstCell)).toBeGreaterThan(0); // window starts past the beginning, on a whole row
    // reached the end of a > 2 MiB file (window ends at EOF), the parsed window ends on the file's last row
    expect(document.querySelector("[data-mobile-text-more]")).toBeNull();
    expect(document.querySelector("[data-mobile-text-prev]")).not.toBeNull();
    // the window holds whole rows from `firstCell` through the file's last row (n - 1), no gaps
    const rowsInfo = Array.from(document.querySelectorAll(".tp-tabular")).map((e) => e.textContent ?? "").find((t) => / 行/.test(t))!;
    const shownRows = Number(/^(\d+) 行 · 3 列/.exec(rowsInfo)![1]);
    expect(shownRows).toBe(n - Number(firstCell));
    expect(shownRows * 12).toBeLessThan(MOBILE_TEXT_MAX_BYTES); // bounded by the window, not the 3 MiB file
  }, 30_000);
});
