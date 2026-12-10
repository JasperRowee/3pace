/**
 * Measures a template in a hidden opaque-origin sandbox frame and returns its `PagePlan`.
 *
 * Results are cached by (layout box, orientation, html): the export of what is on screen reuses the plan the
 * preview already measured instead of computing a second one. `null` = the bootstrap never answered (e.g. a host
 * CSP blocks it) — preview and export then both use the same un-paginated flow document.
 */
import { BRIDGE_NS, PREVIEW_SANDBOX, buildMeasureSrcDoc, createBridgeNonce, validateBridgeMessage } from "./sandboxBridge.ts";
import type { PdfTemplateLayout } from "./templateLayout.ts";
import { fontCss, normalizeTemplateBody, pageBox, paginateBlocks, type PagePlan } from "./templatePagination.ts";

export const MEASURE_TIMEOUT_MS = 1500;
const CACHE_MAX = 24;
const cache = new Map<string, PagePlan>();

function cacheKey(html: string, layout: PdfTemplateLayout, landscape: boolean): string {
  const box = pageBox(layout, landscape);
  return `${box.contentWidth.toFixed(3)}|${box.contentHeight.toFixed(3)}|${layout.fontFamily ?? ""}|${html}`;
}

/** Plan already measured for exactly this html + layout box (no frame needed). */
export function cachedTemplatePlan(html: string, layout: PdfTemplateLayout, landscape: boolean): PagePlan | null {
  return cache.get(cacheKey(html, layout, landscape)) ?? null;
}

export function clearTemplatePlanCache(): void {
  cache.clear();
}

export interface MeasureHandle {
  promise: Promise<PagePlan | null>;
  cancel: () => void;
}

export function measureTemplatePlan(
  html: string,
  layout: PdfTemplateLayout,
  landscape: boolean,
  opts: { timeoutMs?: number } = {},
): MeasureHandle {
  const key = cacheKey(html, layout, landscape);
  const hit = cache.get(key);
  if (hit) return { promise: Promise.resolve(hit), cancel: () => {} };
  if (typeof document === "undefined") return { promise: Promise.resolve(null), cancel: () => {} };

  const box = pageBox(layout, landscape);
  const nonce = createBridgeNonce();
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", PREVIEW_SANDBOX);
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("tabindex", "-1");
  frame.setAttribute("data-tp-measure-frame", "");
  frame.title = "A4 分页测量";
  // Inside the viewport but invisible and inert: Chrome throttles rendering of off-screen cross-origin (sandboxed)
  // frames, which made the bootstrap read all-zero heights.
  frame.style.cssText = `position:fixed;left:0;top:0;width:${Math.ceil(box.contentWidth) + 2}px;height:64px;border:0;opacity:0;pointer-events:none;z-index:-1`;
  frame.srcdoc = buildMeasureSrcDoc(normalizeTemplateBody(html), { nonce, contentWidth: box.contentWidth, contentHeight: box.contentHeight, extraCss: fontCss(layout) });

  let done = false;
  let resolveFn: (p: PagePlan | null) => void = () => {};
  const promise = new Promise<PagePlan | null>((resolve) => {
    resolveFn = resolve;
  });
  const finish = (plan: PagePlan | null) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    window.removeEventListener("message", onMessage);
    frame.remove();
    if (plan) {
      cache.set(key, plan);
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
    }
    resolveFn(plan);
  };
  const onMessage = (e: MessageEvent) => {
    const msg = validateBridgeMessage({ source: e.source, origin: e.origin, data: e.data }, { expectedSource: frame.contentWindow ?? undefined, nonce });
    if (msg?.t !== "measure") return;
    // Layout not run yet (every block 0px): not a measurement — the bootstrap retries; time out to flow otherwise.
    if (msg.blocks.length > 0 && msg.blocks.every((b) => b.h === 0)) return;
    finish(paginateBlocks(msg.blocks, box.contentHeight));
  };
  window.addEventListener("message", onMessage);
  const timer = setTimeout(() => finish(null), opts.timeoutMs ?? MEASURE_TIMEOUT_MS);
  document.body.appendChild(frame);
  return { promise, cancel: () => finish(null) };
}

/** Test / diagnostics helper: the nonce embedded in a measuring frame's srcdoc. */
export function measureFrameNonce(frame: HTMLIFrameElement): string | null {
  return /<script nonce="([A-Za-z0-9_-]+)">/.exec(frame.getAttribute("srcdoc") ?? "")?.[1] ?? null;
}

export { BRIDGE_NS };
