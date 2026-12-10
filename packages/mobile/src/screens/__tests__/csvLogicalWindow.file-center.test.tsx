// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileApiClient } from "../../api.ts";
import { MOBILE_CSV_RENDER_ROWS, MOBILE_TEXT_MAX_BYTES, MOBILE_TEXT_PAGE_BYTES, MobileFilePreviewSheet, parseCsvPreview } from "../MobileFilePreviewSheet.tsx";

/**
 * Review blocker B · the CSV sliding window must be cut at LOGICAL record boundaries. Quoted fields with embedded
 * newlines (that even look like CSV rows) straddle every eviction boundary; paging forward to EOF and back to the
 * start must show only exact, contiguous slices of the reference parse, with nothing dropped or duplicated.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

function rangeServer(bytes: Uint8Array) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const range = new Headers(init?.headers).get("range")!;
      const [, s, e] = /bytes=(\d+)-(\d+)/.exec(range)!;
      const start = Number(s);
      const end = Math.min(Number(e), bytes.length - 1);
      if (start >= bytes.length) return new Response(null, { status: 416 });
      return new Response(new Blob([bytes.slice(start, end + 1) as BlobPart]), {
        status: 206,
        headers: { "Content-Range": `bytes ${start}-${end}/${bytes.length}` },
      });
    }),
  );
}

const settle = async (n = 8) => {
  for (let i = 0; i < n; i += 1) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
};

/** ~6 KB records whose quoted note spans many lines that look like real rows ("9999,FAKE,0", quotes, CRLF). */
function buildCsv(): { csv: string; header: string[]; rows: string[][] } {
  const header = ["id", "note", "amount"];
  const rows: string[][] = [];
  const parts: string[] = ["id,note,amount\r\n"];
  let size = parts[0]!.length;
  for (let id = 0; size < 3.5 * 1024 * 1024; id += 1) {
    const lines: string[] = [];
    for (let l = 0; l < 55; l += 1) lines.push(l % 9 === 4 ? `${9000 + l},FAKE "q" 中文,${l}\r` : `${9000 + l},FAKE,${l} 中文行 ${"x".repeat(60)}`);
    const note = lines.join("\n");
    const amount = String(id * 7);
    rows.push([String(id), note, amount]);
    const line = `${id},"${note.replace(/"/g, '""')}",${amount}\r\n`;
    parts.push(line);
    size += new TextEncoder().encode(line).length;
  }
  return { csv: parts.join(""), header, rows };
}

function shownRows(): string[][] {
  return Array.from(document.querySelectorAll("[data-mobile-csv-table] tbody tr")).map((tr) => Array.from(tr.querySelectorAll("td")).map((td) => td.textContent ?? ""));
}

describe("MobileFilePreviewSheet · CSV window cut at logical record boundaries", () => {
  it("pages forward to EOF and back to the start without dropped, duplicated or misaligned rows", async () => {
    const { csv, header, rows: ref } = buildCsv();
    // sanity: the fixture is what the reference parser sees, and is bigger than the window
    expect(parseCsvPreview(csv, true).rows).toEqual(ref);
    const bytes = new TextEncoder().encode(csv);
    expect(bytes.length).toBeGreaterThan(MOBILE_TEXT_MAX_BYTES + 2 * MOBILE_TEXT_PAGE_BYTES);
    expect(MOBILE_TEXT_MAX_BYTES / 6000).toBeLessThan(MOBILE_CSV_RENDER_ROWS); // every window row is rendered
    rangeServer(bytes);
    const api = { baseUrl: "http://mac.local:19300", fetchArtifactContent: async () => null } as unknown as MobileApiClient;
    act(() =>
      root.render(
        <MobileFilePreviewSheet
          target={{ attachment: { id: "att_q", name: "quoted.csv", mimeType: "text/csv", sizeBytes: bytes.length, kind: "file", url: "/api/attachments/att_q-quoted.csv" } }}
          api={api}
          onForward={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    await settle();

    /** Each view must be an exact contiguous slice of the reference parse; returns its [first, last] index. */
    const checkView = (label: string): [number, number] => {
      const ths = Array.from(document.querySelectorAll("[data-mobile-csv-table] thead th")).map((e) => e.textContent);
      expect(ths, `${label} header`).toEqual(header);
      const view = shownRows();
      expect(view.length, `${label} has rows`).toBeGreaterThan(0);
      for (const r of view) expect(r.length, `${label} column count`).toBe(3);
      const first = ref.findIndex((r) => r[0] === view[0]![0] && r[1] === view[0]![1]);
      expect(first, `${label} first row ${JSON.stringify(view[0]![0])}… is a real record`).toBeGreaterThanOrEqual(0);
      expect(view, `${label} is an exact slice of the reference`).toEqual(ref.slice(first, first + view.length));
      return [first, first + view.length - 1];
    };

    // forward: views overlap or abut (no gap) and reach the last record
    let [lo, hi] = checkView("view 0");
    expect(lo).toBe(0);
    let evicted = false;
    for (let step = 1; step < 60 && document.querySelector("[data-mobile-text-more]"); step += 1) {
      act(() => document.querySelector<HTMLButtonElement>("[data-mobile-text-more]")!.click());
      await settle();
      const [a, b] = checkView(`forward ${step}`);
      if (a > 0) evicted = true;
      expect(a, `forward ${step} leaves no gap`).toBeLessThanOrEqual(hi + 1);
      expect(b).toBeGreaterThanOrEqual(hi);
      hi = b;
      lo = a;
    }
    expect(evicted).toBe(true);
    expect(hi).toBe(ref.length - 1);
    expect(lo).toBeGreaterThan(0);

    // backward: views overlap or abut and reach the first record again
    for (let step = 1; step < 60 && document.querySelector("[data-mobile-text-prev]"); step += 1) {
      act(() => document.querySelector<HTMLButtonElement>("[data-mobile-text-prev]")!.click());
      await settle();
      const [a, b] = checkView(`backward ${step}`);
      expect(b, `backward ${step} leaves no gap`).toBeGreaterThanOrEqual(lo - 1);
      expect(a).toBeLessThanOrEqual(lo);
      lo = a;
    }
    expect(lo).toBe(0);
  }, 60_000);
});
