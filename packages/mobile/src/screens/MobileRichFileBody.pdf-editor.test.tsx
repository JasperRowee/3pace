// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Astra rework #1: the REAL mobile doc entry (MobileRichFileBody, used by DocAndCodeViewer / the file sheet)
 * opens PDFs in the pdf.js MobilePdfViewer — no <iframe> — with the pair token as a Bearer header and the
 * doc's annotations shown read-only; a multi-page PDF can be paged to a later page.
 */
const NUM_PAGES = 8;
const getDocument = vi.fn((_p: Record<string, unknown>) => ({
  promise: Promise.resolve({
    numPages: NUM_PAGES,
    getPage: async () => ({
      rotate: 0,
      view: [0, 0, 595, 842],
      getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
      cleanup: () => {},
    }),
  }),
  destroy: async () => {},
}));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ GlobalWorkerOptions: { workerSrc: "" }, getDocument }));
vi.mock("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url", () => ({ default: "/pdf.worker.min.mjs" }));

const { MobileRichFileBody } = await import("./MobileRichFileBody.tsx");

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new TextEncoder().encode("%PDF-1.7\nentry\n"), { status: 200 }));
const annotations = ['{"v":1,"kind":"pdf-annotations","items":[', '{"id":"s1","page":5,"type":"stamp","src":"data:image/png;base64,iVBORw0KGgo=","rect":[100,100,210,210],"tone":"neutral","author":"我","createdAt":1},', "null]}"].join("\n");

let host: HTMLDivElement;
let root: Root;
async function flush(n = 12) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
async function mount(extra: Record<string, unknown> = {}) {
  await act(async () =>
    root.render(
      <MobileRichFileBody
        apiBase="http://192.0.2.10:19300"
        fileName="采购合同.pdf"
        mimeType="application/pdf"
        rawUrl="http://192.0.2.10:19300/api/attachments/att_1/contract.pdf"
        downloadUrl="http://192.0.2.10:19300/api/attachments/att_1/contract.pdf?download=1"
        docId="doc_pdf"
        annotationsJson={annotations}
        {...extra}
      />,
    ),
  );
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.setItem("3pace-pair-token", "pair_tok_123");
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({});
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.removeItem("3pace-pair-token");
  delete (window as unknown as { webkit?: unknown }).webkit;
});

describe("mobile doc entry opens PDFs in the pdf.js reader", () => {
  it("multi-page PDF with Bearer auth, read-only annotations, and paging to a later page", async () => {
    await mount();
    expect(q("iframe")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://192.0.2.10:19300/api/attachments/att_1/contract.pdf");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer pair_tok_123");
    expect(init?.credentials).toBe("omit");
    expect(host.querySelectorAll("[data-mobile-pdf-page]")).toHaveLength(NUM_PAGES);
    expect(q("[data-mobile-pdf-indicator]")?.textContent).toBe(`1 / ${NUM_PAGES}`);

    const next = q<HTMLButtonElement>('button[aria-label="下一页"]')!;
    for (let i = 0; i < 4; i++) await act(async () => next.click());
    await flush(4);
    expect(q("[data-mobile-pdf-indicator]")?.textContent).toBe(`5 / ${NUM_PAGES}`);
    expect(q('[data-mobile-pdf-page="5"] canvas')).not.toBeNull();
    const stamp = q<HTMLElement>('[data-mobile-pdf-page="5"] [data-mobile-pdf-annotation="stamp"]');
    expect(stamp).not.toBeNull();
    expect(q<HTMLElement>('[data-mobile-pdf-page="5"] [data-mobile-pdf-annotation-layer]')!.style.pointerEvents).toBe("none");
  });

  it("on iOS the in-app reader still opens (no auto QuickLook pop-over); QuickLook is the open-with fallback", async () => {
    const post = vi.fn();
    (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { threePaceNative: { postMessage: post } } };
    await mount();
    expect(post).not.toHaveBeenCalled();
    expect(host.querySelectorAll("[data-mobile-pdf-page]")).toHaveLength(NUM_PAGES);
    await act(async () => q<HTMLButtonElement>('button[aria-label="用其他应用打开"]')!.click());
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "previewFile", filename: "采购合同.pdf" }));
  });

  it("Astra #1: an external / other-port PDF url never receives the pair token (header or query)", async () => {
    for (const rawUrl of ["https://evil.example/contract.pdf", "http://192.0.2.10:8080/api/attachments/att_1/contract.pdf"]) {
      fetchMock.mockClear();
      await act(async () => root.unmount());
      root = createRoot(host);
      await mount({ rawUrl, downloadUrl: rawUrl });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(String(url)).not.toContain("pair_tok_123");
      expect(new Headers(init?.headers).get("Authorization")).toBeNull();
    }
  });
});
