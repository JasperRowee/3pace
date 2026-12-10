// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TEMPLATE_LAYOUT } from "./templateLayout.ts";
import { clearTemplatePlanCache, MEASURE_TIMEOUT_MS, measureFrameNonce, measureTemplatePlan } from "./templateMeasure.ts";

const html = "<body><h1>A</h1><p>B</p></body>";
const frame = () => document.querySelector<HTMLIFrameElement>("iframe[data-tp-measure-frame]")!;
function answer(blocks: unknown[]) {
  const f = frame();
  window.dispatchEvent(
    new MessageEvent("message", { data: { ns: "tp-pdf-sandbox", nonce: measureFrameNonce(f), t: "measure", blocks }, origin: "null", source: f.contentWindow as Window }),
  );
}

beforeEach(() => {
  clearTemplatePlanCache();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("measureTemplatePlan (real-Chrome regression: throttled off-screen frame measured all zeros)", () => {
  it("lays the measuring frame out inside the viewport (never throttled off-screen), invisible and inert", () => {
    const h = measureTemplatePlan(html, DEFAULT_TEMPLATE_LAYOUT, false);
    const st = frame().style;
    expect(st.left).toBe("0px");
    expect(st.top).toBe("0px");
    expect(st.opacity).toBe("0");
    expect(st.visibility).not.toBe("hidden");
    expect(st.pointerEvents).toBe("none");
    expect(frame().getAttribute("sandbox")).toBe("allow-scripts");
    h.cancel();
    expect(frame()).toBeNull();
  });

  it("ignores a measurement whose blocks are all zero-height (layout not run) and keeps waiting", async () => {
    const h = measureTemplatePlan(html, DEFAULT_TEMPLATE_LAYOUT, false);
    let plan: unknown = "pending";
    void h.promise.then((p) => {
      plan = p;
    });
    answer([{ h: 0 }, { h: 0 }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(plan).toBe("pending");
    answer([{ h: 40 }, { h: 2000 }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(plan).toEqual({ v: 1, pages: [[{ block: 0 }], [{ block: 1 }]] });
  });

  it("times out to null (shared flow fallback) when only invalid measurements arrive", async () => {
    const h = measureTemplatePlan(html, DEFAULT_TEMPLATE_LAYOUT, false);
    answer([{ h: 0 }, { h: 0 }]);
    await vi.advanceTimersByTimeAsync(MEASURE_TIMEOUT_MS + 1);
    await expect(h.promise).resolves.toBeNull();
    expect(frame()).toBeNull();
  });

  it("an empty document (no blocks) is a valid one-page plan", async () => {
    const h = measureTemplatePlan("<body></body>", DEFAULT_TEMPLATE_LAYOUT, false);
    answer([]);
    await expect(h.promise).resolves.toEqual({ v: 1, pages: [[]] });
  });
});
