// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobilePdfViewer, type MobilePdfjsLike } from "./MobilePdfViewer.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Astra round 2 · #1 / #5 (mobile):
 *  - real, selectable text layer per rendered page and full-text search across every page (not only live ones);
 *  - responses without a reliable Content-Length are read incrementally and cancelled as soon as the byte cap is
 *    exceeded (never buffered whole first);
 *  - the pair token goes only to the trusted API origin; credentialed fetches refuse redirects.
 */
const API = "http://192.0.2.10:19300";
const NUM_PAGES = 10;
/** page → text items ("合同" split across two items on page 5 to check cross-item matching) */
const PAGE_TEXT: Record<number, string[]> = {
  2: ["本", "合同金额为一百万元"],
  5: ["补充", "合", "同", "条款"],
  9: ["合同到此结束"],
};
const textFor = (n: number) => PAGE_TEXT[n] ?? [`第 ${n} 页正文`];

function page(n: number) {
  return {
    rotate: 0,
    view: [0, 0, 595, 842],
    getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
    getTextContent: vi.fn(async () => ({
      items: textFor(n).map((str, i) => ({ str, transform: [12, 0, 0, 12, 72 + i * 40, 760], width: str.length * 12, height: 12 })),
    })),
    cleanup: () => {},
  };
}
const pages = new Map<number, ReturnType<typeof page>>();
const getDocument = vi.fn((_p: Record<string, unknown>) => ({
  promise: Promise.resolve({
    numPages: NUM_PAGES,
    getPage: async (n: number) => {
      if (!pages.has(n)) pages.set(n, page(n));
      return pages.get(n)!;
    },
  }),
  destroy: async () => {},
}));
const loadPdfjs = async () => ({ getDocument }) as unknown as MobilePdfjsLike;
const pdfResponse = () => new Response(new TextEncoder().encode("%PDF-1.7\nmobile\n"), { status: 200 });

let host: HTMLDivElement;
let root: Root;
async function flush(n = 12) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}
async function mount(props: Partial<Parameters<typeof MobilePdfViewer>[0]> = {}) {
  await act(async () =>
    root.render(
      <MobilePdfViewer src={`${API}/api/attachments/att_1/a.pdf`} apiBase={API} title="合同" loadPdfjs={loadPdfjs} fetchImpl={async () => pdfResponse()} {...props} />,
    ),
  );
  await flush();
}
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const qa = (sel: string) => Array.from(host.querySelectorAll<HTMLElement>(sel));

beforeEach(() => {
  pages.clear();
  vi.clearAllMocks();
  window.localStorage.setItem("3pace-pair-token", "pair_tok_123");
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({});
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.removeItem("3pace-pair-token");
});

describe("MobilePdfViewer · text layer", () => {
  it("renders a selectable, transparent text layer over each live page", async () => {
    await mount();
    const layer = q('[data-mobile-pdf-page="2"] [data-mobile-pdf-text-layer]');
    expect(layer).not.toBeNull();
    expect(layer!.style.userSelect).toBe("text");
    const spans = Array.from(layer!.querySelectorAll<HTMLElement>("span"));
    expect(spans.map((s) => s.textContent)).toEqual(PAGE_TEXT[2]);
    expect(spans[0]!.style.color).toBe("transparent");
    expect(Number.parseFloat(spans[0]!.style.left)).toBeGreaterThan(0);
  });
});

describe("MobilePdfViewer · full-text search", () => {
  it("finds matches on every page (incl. across text items), shows k / N and jumps to the hit page", async () => {
    await mount();
    await act(async () => q<HTMLButtonElement>('button[aria-label="搜索"]')!.click());
    const input = q<HTMLInputElement>("[data-mobile-pdf-search-input]")!;
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "合同");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush(20);
    expect(q("[data-mobile-pdf-search-count]")?.textContent).toBe("1 / 3");
    expect(q("[data-mobile-pdf-indicator]")?.textContent).toBe(`2 / ${NUM_PAGES}`);
    expect(qa('[data-mobile-pdf-page="2"] [data-mobile-pdf-hit]').length).toBeGreaterThan(0);

    const next = q<HTMLButtonElement>('button[aria-label="下一个结果"]')!;
    expect(next.getBoundingClientRect).toBeDefined();
    await act(async () => next.click());
    await flush(8);
    expect(q("[data-mobile-pdf-search-count]")?.textContent).toBe("2 / 3");
    expect(q("[data-mobile-pdf-indicator]")?.textContent).toBe(`5 / ${NUM_PAGES}`);
    // page 5's hit spans the two items "合" + "同"
    expect(qa('[data-mobile-pdf-page="5"] [data-mobile-pdf-hit]').map((s) => s.textContent)).toEqual(["合", "同"]);
  });

  it("reports no results without moving, and search controls keep 44pt targets", async () => {
    await mount();
    await act(async () => q<HTMLButtonElement>('button[aria-label="搜索"]')!.click());
    const input = q<HTMLInputElement>("[data-mobile-pdf-search-input]")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "不存在的词");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush(20);
    expect(q("[data-mobile-pdf-search-count]")?.textContent).toBe("无结果");
    expect(q("[data-mobile-pdf-indicator]")?.textContent).toBe(`1 / ${NUM_PAGES}`);
    for (const label of ["上一个结果", "下一个结果", "关闭搜索"]) {
      const b = q<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
      expect(Number.parseFloat(b.style.width)).toBeGreaterThanOrEqual(44);
      expect(Number.parseFloat(b.style.height)).toBeGreaterThanOrEqual(44);
    }
  });
});

describe("MobilePdfViewer · streaming byte cap", () => {
  it("cancels a body without Content-Length as soon as the cap is exceeded", async () => {
    let pulls = 0;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulls++;
        ctrl.enqueue(new Uint8Array(64 * 1024));
      },
      cancel,
    });
    await mount({ maxBytes: 200 * 1024, fetchImpl: async () => new Response(body, { status: 200 }) });
    expect(host.textContent).toContain("文件较大");
    expect(pulls).toBeLessThanOrEqual(6);
    expect(cancel).toHaveBeenCalled();
    expect(getDocument).not.toHaveBeenCalled();
  });
});

describe("MobilePdfViewer · credentials only for the trusted API", () => {
  it("sends the Bearer token to the paired API with redirects refused, and never to other origins", async () => {
    const fetchImpl = vi.fn(async (_u: string, _i?: RequestInit) => pdfResponse());
    await mount({ fetchImpl: fetchImpl as unknown as typeof fetch });
    let init = fetchImpl.mock.calls[0]![1]!;
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer pair_tok_123");
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");

    for (const src of ["https://evil.example/a.pdf", "http://192.0.2.10:8080/api/attachments/a.pdf"]) {
      fetchImpl.mockClear();
      await act(async () => root.unmount());
      root = createRoot(host);
      await mount({ src, fetchImpl: fetchImpl as unknown as typeof fetch });
      init = fetchImpl.mock.calls[0]![1]!;
      expect(new Headers(init.headers).get("Authorization")).toBeNull();
      expect(String(fetchImpl.mock.calls[0]![0])).not.toContain("pair_tok_123");
      expect(init.credentials).toBe("omit");
    }
  });
});
