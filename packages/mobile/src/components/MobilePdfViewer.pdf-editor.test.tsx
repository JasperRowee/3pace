// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOBILE_MAX_LIVE_PAGES, MobilePdfViewer, type MobilePdfjsLike } from "./MobilePdfViewer.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NUM_PAGES = 12;
const viewportScales: number[] = [];
const cleaned: number[] = [];
const destroy = vi.fn(async () => {});

function page(n: number) {
  return {
    rotate: 0,
    view: [0, 0, 595, 842],
    getViewport: ({ scale }: { scale: number }) => {
      viewportScales.push(scale);
      return { width: 595 * scale, height: 842 * scale, scale, rotation: 0 };
    },
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
    cleanup: () => {
      cleaned.push(n);
    },
  };
}
const getDocument = vi.fn((_p: Record<string, unknown>) => ({
  promise: Promise.resolve({ numPages: NUM_PAGES, getPage: async (n: number) => page(n) }),
  destroy,
}));
const loadPdfjs = async () => ({ getDocument }) as unknown as MobilePdfjsLike;
const pdfBytes = () => new Response(new TextEncoder().encode("%PDF-1.7\nmobile\n"), { status: 200 });

let host: HTMLDivElement;
let root: Root;

async function flush(n = 10) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}
async function mount(props: Partial<Parameters<typeof MobilePdfViewer>[0]> = {}) {
  await act(async () =>
    root.render(<MobilePdfViewer src="/api/attachments/a/x.pdf" title="合同" loadPdfjs={loadPdfjs} fetchImpl={async () => pdfBytes()} {...props} />),
  );
  await flush();
}
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const qa = (sel: string) => Array.from(host.querySelectorAll<HTMLElement>(sel));
function touch(type: string, points: Array<[number, number]>) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const list = points.map(([clientX, clientY], identifier) => ({ clientX, clientY, identifier }));
  Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : list });
  Object.defineProperty(ev, "changedTouches", { value: list });
  q("[data-mobile-pdf-scroller]")!.dispatchEvent(ev);
}

beforeEach(() => {
  viewportScales.length = 0;
  cleaned.length = 0;
  vi.clearAllMocks();
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({});
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("MobilePdfViewer", () => {
  it("shows every page of a multi-page PDF (regression: only page 1) with a bounded canvas budget", async () => {
    await mount();
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(getDocument.mock.calls[0]![0]).toMatchObject({ enableXfa: false, disableAutoFetch: true });
    expect(qa("[data-mobile-pdf-page]")).toHaveLength(NUM_PAGES);
    const canvases = qa("[data-mobile-pdf-page] canvas");
    expect(canvases.length).toBeGreaterThan(0);
    expect(canvases.length).toBeLessThanOrEqual(MOBILE_MAX_LIVE_PAGES);
    expect(MOBILE_MAX_LIVE_PAGES).toBeLessThanOrEqual(4);
    expect(q("[data-mobile-pdf-indicator]")?.textContent).toBe(`1 / ${NUM_PAGES}`);
  });

  it("page capsule navigates with ≥44pt hit targets and respects the safe area", async () => {
    await mount();
    const prev = q<HTMLButtonElement>('button[aria-label="上一页"]')!;
    const next = q<HTMLButtonElement>('button[aria-label="下一页"]')!;
    expect(prev.disabled).toBe(true);
    for (const b of [prev, next]) {
      expect(parseFloat(b.style.width)).toBeGreaterThanOrEqual(44);
      expect(parseFloat(b.style.height)).toBeGreaterThanOrEqual(44);
    }
    await act(async () => next.click());
    await flush(3);
    expect(q("[data-mobile-pdf-indicator]")?.textContent).toBe(`2 / ${NUM_PAGES}`);
    const capsule = q<HTMLElement>("[data-mobile-pdf-capsule]")!;
    expect(capsule.getAttribute("style")).toContain("--tp-safe-bottom");
    // last page
    for (let i = 0; i < NUM_PAGES; i++) await act(async () => next.click());
    await flush(3);
    expect(q("[data-mobile-pdf-indicator]")?.textContent).toBe(`${NUM_PAGES} / ${NUM_PAGES}`);
    expect(next.disabled).toBe(true);
    expect(q(`[data-mobile-pdf-page="${NUM_PAGES}"] canvas`)).not.toBeNull();
    expect(cleaned).toContain(1);
  });

  it("pinch-zooms with a CSS preview, then re-renders crisp at the new scale on release", async () => {
    await mount();
    const before = Math.max(...viewportScales);
    touch("touchstart", [[100, 100], [200, 100]]);
    touch("touchmove", [[50, 100], [250, 100]]);
    await flush(1);
    expect(q<HTMLElement>("[data-mobile-pdf-content]")!.style.transform).toMatch(/scale\(2\)/);
    touch("touchend", [[50, 100], [250, 100]]);
    await flush();
    expect(q<HTMLElement>("[data-mobile-pdf-content]")!.style.transform).toBe("");
    expect(q("[data-mobile-pdf-zoom]")?.textContent).toBe("200%");
    expect(Math.max(...viewportScales)).toBeCloseTo(before * 2, 5);
  });

  it("renders saved annotations read-only on their page", async () => {
    const annotationsJson = JSON.stringify({
      v: 1,
      kind: "pdf-annotations",
      items: [
        { id: "h", page: 1, type: "highlight", rects: [[72, 700, 200, 714]], tone: "neutral", author: "a", createdAt: 1 },
        { id: "i", page: 1, type: "ink", strokes: [[[10, 10], [40, 40]]], width: 2, tone: "neutral", author: "a", createdAt: 1 },
      ],
    });
    await mount({ annotationsJson });
    expect(qa('[data-mobile-pdf-page="1"] [data-mobile-pdf-annotation]')).toHaveLength(2);
    expect(q('[data-mobile-pdf-page="1"] [data-mobile-pdf-annotation]')!.closest("[data-mobile-pdf-annotation-layer]")!.getAttribute("style")).toContain(
      "pointer-events: none",
    );
  });

  it("reads the desktop line-stable annotation format (one item per line + null sentinel)", async () => {
    const { serializeAnnotationDoc } = await import("../../../desktop/src/views/docs/pdf/pdfAnnotations.ts");
    const annotationsJson = serializeAnnotationDoc({
      v: 1,
      kind: "pdf-annotations",
      items: [{ id: "h", page: 1, type: "highlight", rects: [[72, 700, 200, 714]], tone: "neutral", author: "a", createdAt: 1 }],
    } as never);
    expect(annotationsJson).toContain("null]}");
    await mount({ annotationsJson });
    expect(qa('[data-mobile-pdf-page="1"] [data-mobile-pdf-annotation]')).toHaveLength(1);
  });

  it("falls back to open-with / share for non-PDF or oversized files", async () => {
    const onShare = vi.fn();
    await mount({ fetchImpl: async () => new Response("<html/>"), onShare });
    expect(host.textContent).toContain("无法在应用内预览");
    const share = q<HTMLButtonElement>('button[aria-label="用其他应用打开"]')!;
    await act(async () => share.click());
    expect(onShare).toHaveBeenCalled();
    expect(getDocument).not.toHaveBeenCalled();

    await act(async () => root.unmount());
    root = createRoot(host);
    await mount({ maxBytes: 4, onShare });
    expect(host.textContent).toContain("文件较大");
  });

  it("releases pdf.js on unmount", async () => {
    await mount();
    await act(async () => root.unmount());
    expect(destroy).toHaveBeenCalled();
    root = createRoot(host);
  });
});

describe("MobilePdfViewer source guards", () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "MobilePdfViewer.tsx"), "utf8");
  it("uses design tokens only (no brand blues) and no iframe", () => {
    expect(src).not.toMatch(/#1A73E8|#007AFF|#0A84FF|#C82333/i);
    expect(src).not.toMatch(/<iframe/);
  });
});
