// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileApiClient } from "../../api.ts";
import {
  MOBILE_CSV_PAGE_INDEX_MAX,
  MOBILE_TEXT_PAGE_BYTES,
  MobileFilePreviewSheet,
  csvPagingForTests,
} from "../MobileFilePreviewSheet.tsx";

/**
 * Track 9 final · #3 — a large file whose artifact meta is the server's 512 KiB SUMMARY (`truncated: true`) with a
 * usable raw URL must continue into HTTP Range paging (not stop at the summary): read past 2 MiB and page back.
 * The CSV record-start page index has a fixed memory cap.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ranges: number[] = [];
beforeEach(() => {
  ranges = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const settle = async (n = 8) => {
  for (let i = 0; i < n; i += 1) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
};

/** ~2.4 MB CSV, the same shape the server serves (header + numbered rows). */
function buildCsv(): Uint8Array {
  const parts = ["id,name,amount\n"];
  let size = parts[0]!.length;
  for (let id = 0; size < 2.4 * 1024 * 1024; id += 1) {
    const line = `${id},row-${id}-${"y".repeat(40)},${id * 3}\n`;
    parts.push(line);
    size += line.length;
  }
  return new TextEncoder().encode(parts.join(""));
}

describe("truncated server summary → Range paging", () => {
  it("does not stop at the 512 KiB summary: reads past 2 MiB to the last row, then pages back", async () => {
    const bytes = buildCsv();
    const text = new TextDecoder().decode(bytes);
    const lastId = text.trimEnd().split("\n").pop()!.split(",")[0]!;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const range = new Headers(init?.headers).get("range");
        if (!range) return new Response(new Blob([bytes as BlobPart]), { status: 200, headers: { "content-length": String(bytes.length) } });
        const [, s, e] = /bytes=(\d+)-(\d+)/.exec(range)!;
        const start = Number(s);
        ranges.push(start);
        const end = Math.min(Number(e), bytes.length - 1);
        if (start >= bytes.length) return new Response(null, { status: 416 });
        return new Response(new Blob([bytes.slice(start, end + 1) as BlobPart]), { status: 206, headers: { "Content-Range": `bytes ${start}-${end}/${bytes.length}` } });
      }),
    );
    // the real response structure of /api/artifacts/:id/content for a large text file
    const summary = new TextDecoder().decode(bytes.slice(0, 512 * 1024));
    const api = {
      baseUrl: "http://mac.local:19300",
      fetchArtifactContent: async () => ({ ok: true, id: "att_big", title: "big.csv", mimeType: "text/csv", sizeBytes: bytes.length, textContent: summary, truncated: true, rawUrl: "/api/attachments/att_big-big.csv" }),
    } as unknown as MobileApiClient;
    act(() =>
      root.render(
        <MobileFilePreviewSheet
          target={{ attachment: { id: "att_big", name: "big.csv", mimeType: "text/csv", sizeBytes: bytes.length, kind: "file", url: "/api/attachments/att_big-big.csv" } }}
          api={api}
          onForward={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    await settle();
    expect(ranges.length, "entered Range paging instead of stopping at the summary").toBeGreaterThan(0);
    for (let step = 0; step < 40 && document.querySelector("[data-mobile-text-more]"); step += 1) {
      act(() => document.querySelector<HTMLButtonElement>("[data-mobile-text-more]")!.click());
      await settle();
    }
    expect(Math.max(...ranges)).toBeGreaterThanOrEqual(2 * 1024 * 1024);
    // reached EOF: the last page was requested and there is nothing more to load
    expect(Math.max(...ranges) + MOBILE_TEXT_PAGE_BYTES).toBeGreaterThanOrEqual(bytes.length);
    expect(document.querySelector("[data-mobile-text-more]")).toBeNull();
    expect(lastId.length).toBeGreaterThan(0);
    const before = ranges.length;
    expect(document.querySelector("[data-mobile-text-prev]")).not.toBeNull();
    act(() => document.querySelector<HTMLButtonElement>("[data-mobile-text-prev]")!.click());
    await settle();
    expect(ranges.length).toBeGreaterThan(before);
    expect(ranges[ranges.length - 1]!).toBeLessThan(2 * 1024 * 1024 + MOBILE_TEXT_PAGE_BYTES);
  }, 30_000);
});

describe("CSV page index · fixed memory cap", () => {
  it("never holds more than MOBILE_CSV_PAGE_INDEX_MAX page entries however far the reader goes", () => {
    expect(MOBILE_CSV_PAGE_INDEX_MAX).toBeGreaterThan(8);
    expect(MOBILE_CSV_PAGE_INDEX_MAX).toBeLessThanOrEqual(256);
    const page = new TextEncoder().encode("a,b\n" + "1,2\n".repeat(1000));
    let paging = csvPagingForTests.first("u", { bytes: page, totalBytes: null, eof: false });
    let offset = page.length;
    for (let i = 0; i < MOBILE_CSV_PAGE_INDEX_MAX * 3; i += 1) {
      paging = csvPagingForTests.add(paging, "1,2\n".repeat(1000), offset);
      offset += 4000;
      expect(paging.csv!.pages.size).toBeLessThanOrEqual(MOBILE_CSV_PAGE_INDEX_MAX);
    }
    // the newest pages (the ones nearest the reader) are kept
    expect(paging.csv!.pages.has(offset - 4000)).toBe(true);
  });
});
