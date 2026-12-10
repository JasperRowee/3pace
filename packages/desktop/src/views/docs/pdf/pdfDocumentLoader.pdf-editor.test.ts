import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  PDF_LOAD_OPTIONS,
  PDF_MAX_BYTES_DESKTOP,
  isPdfHeader,
  loadPdfDocument,
  readPageTextItems,
  resolvePdfUrl,
  type PdfjsLike,
} from "./pdfDocumentLoader.ts";
import { PdfSearchIndex } from "./pdfSearch.ts";

/** Hand-built multi-page PDF (Helvetica text) with a correct xref table. */
export function makeTestPdf(pages: string[][]): Uint8Array {
  const objs: (string | null)[] = [];
  const add = (s: string | null) => objs.push(s);
  const cat = add(null);
  const pagesId = add(null);
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids: number[] = [];
  for (const lines of pages) {
    const content = lines.map((l, i) => `BT /F1 12 Tf 72 ${720 - i * 20} Td (${l}) Tj ET`).join("\n");
    const c = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(
      add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`),
    );
  }
  objs[cat - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const okResponse = (bytes: Uint8Array) =>
  new Response(new Blob([bytes as BlobPart]), { status: 200, headers: { "Content-Length": String(bytes.byteLength) } });

async function realPdfjs(): Promise<PdfjsLike> {
  return (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfjsLike;
}

describe("pdfDocumentLoader", () => {
  it("resolves relative attachment urls against the local API origin", () => {
    expect(resolvePdfUrl("/api/attachments/a/x.pdf")).toBe("/api/attachments/a/x.pdf");
    expect(resolvePdfUrl("blob:abc")).toBe("blob:abc");
    expect(resolvePdfUrl("  ")).toBe("");
    expect(resolvePdfUrl(null)).toBe("");
    expect(resolvePdfUrl("javascript:alert(1)")).toBe("");
  });

  it("checks the %PDF- magic within the first 1KB", () => {
    expect(isPdfHeader(new TextEncoder().encode("%PDF-1.7\n"))).toBe(true);
    expect(isPdfHeader(new TextEncoder().encode(`${" ".repeat(100)}%PDF-1.4`))).toBe(true);
    expect(isPdfHeader(new TextEncoder().encode("<html>"))).toBe(false);
  });

  it("uses hardened pdf.js options (no XFA, no auto-fetch)", () => {
    expect(PDF_LOAD_OPTIONS).toMatchObject({ enableXfa: false, disableAutoFetch: true });
    expect(PDF_MAX_BYTES_DESKTOP).toBe(200 * 1024 * 1024);
  });

  it("rejects non-PDF payloads without calling pdf.js", async () => {
    const pdfjs = { getDocument: vi.fn() } as unknown as PdfjsLike;
    const r = await loadPdfDocument("/x.pdf", { pdfjs, fetchImpl: async () => new Response("<html>nope</html>") });
    expect(r.kind).toBe("invalid");
    expect(pdfjs.getDocument).not.toHaveBeenCalled();
  });

  it("degrades oversized files to download-only (by Content-Length and by body)", async () => {
    const pdfjs = { getDocument: vi.fn() } as unknown as PdfjsLike;
    const big = makeTestPdf([["x"]]);
    const r1 = await loadPdfDocument("/x.pdf", {
      pdfjs,
      maxBytes: 10,
      fetchImpl: async () => new Response(new Blob([big as BlobPart]), { headers: { "Content-Length": "999999999" } }),
    });
    expect(r1).toMatchObject({ kind: "too_large" });
    const r2 = await loadPdfDocument("/x.pdf", { pdfjs, maxBytes: 10, fetchImpl: async () => new Response(new Blob([big as BlobPart])) });
    expect(r2).toMatchObject({ kind: "too_large" });
    expect(pdfjs.getDocument).not.toHaveBeenCalled();
  });

  it("reports http errors and aborts cleanly", async () => {
    const pdfjs = { getDocument: vi.fn() } as unknown as PdfjsLike;
    expect(await loadPdfDocument("/x.pdf", { pdfjs, fetchImpl: async () => new Response("", { status: 404 }) })).toMatchObject({ kind: "error" });
    const ctrl = new AbortController();
    ctrl.abort();
    expect(await loadPdfDocument("/x.pdf", { pdfjs, signal: ctrl.signal, fetchImpl: async () => okResponse(makeTestPdf([["x"]])) })).toMatchObject({
      kind: "aborted",
    });
    expect(pdfjs.getDocument).not.toHaveBeenCalled();
  });

  it("loads EVERY page of a real multi-page PDF (regression: only the first page was shown)", async () => {
    const bytes = makeTestPdf([["Alpha page one"], ["Bravo page two", "second line"], ["Charlie page three"], ["Delta four"], ["Echo five"]]);
    const r = await loadPdfDocument("/api/attachments/att/x.pdf", { pdfjs: await realPdfjs(), fetchImpl: async () => okResponse(bytes) });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    try {
      expect(r.doc.numPages).toBe(5);
      const sizes = await Promise.all(Array.from({ length: 5 }, (_, i) => r.doc.getPage(i + 1).then((p) => p.getViewport({ scale: 1 }))));
      expect(sizes.map((v) => [Math.round(v.width), Math.round(v.height)])).toEqual(Array(5).fill([595, 842]));
      const items = await readPageTextItems(r.doc, 2);
      expect(items.map((i) => i.str)).toEqual(["Bravo page two", "second line"]);
      expect(items[0]).toMatchObject({ x: 72, y: 720 });
      const index = new PdfSearchIndex(async (n) => (await readPageTextItems(r.doc, n)).map((i) => i.str), r.doc.numPages);
      const hits = await index.search("page");
      expect(hits.map((h) => h.page)).toEqual([1, 2, 3]);
    } finally {
      await r.destroy();
    }
  });
});

describe("fixture sanity", () => {
  it("writes nothing to disk", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    expect(fs.readdirSync(here).some((f) => f.endsWith(".pdf"))).toBe(false);
  });
});

describe("Astra round 2 · #5: byte cap enforced while streaming", () => {
  const fakePdfjs: PdfjsLike = { getDocument: vi.fn(() => ({ promise: new Promise(() => {}), destroy: async () => {} })) } as unknown as PdfjsLike;

  it("cancels a body without Content-Length once the cap is exceeded, before buffering it whole", async () => {
    let pulls = 0;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulls++;
        ctrl.enqueue(new Uint8Array(64 * 1024));
      },
      cancel,
    });
    const out = await loadPdfDocument("/api/attachments/a/x.pdf", {
      pdfjs: fakePdfjs,
      maxBytes: 200 * 1024,
      fetchImpl: async () => new Response(body, { status: 200 }),
    });
    expect(out.kind).toBe("too_large");
    expect(pulls).toBeLessThanOrEqual(6);
    expect(cancel).toHaveBeenCalled();
    expect(fakePdfjs.getDocument).not.toHaveBeenCalled();
  });

  it("a lying (too small) Content-Length does not bypass the cap", async () => {
    const big = new Uint8Array(300 * 1024);
    big.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const res = new Response(new Blob([big]).stream(), { status: 200, headers: { "Content-Length": "10" } });
    const out = await loadPdfDocument("/x.pdf", { pdfjs: fakePdfjs, maxBytes: 100 * 1024, fetchImpl: async () => res });
    expect(out.kind).toBe("too_large");
  });
});
