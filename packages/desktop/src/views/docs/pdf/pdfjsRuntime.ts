import type { PdfjsLike, PdfPageLike, PdfViewportLike } from "./pdfDocumentLoader.ts";

/**
 * Lazy pdf.js runtime (kept out of the main chunk). The worker is bundled by Vite and served from the same
 * origin as the app (file:// in Electron, the dev server otherwise).
 */

type PdfjsModule = typeof import("pdfjs-dist");

let modulePromise: Promise<PdfjsModule> | null = null;

function loadModule(): Promise<PdfjsModule> {
  modulePromise ??= (async () => {
    const [mod, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
    if (!mod.GlobalWorkerOptions.workerSrc) mod.GlobalWorkerOptions.workerSrc = worker.default;
    return mod;
  })();
  return modulePromise;
}

export async function getPdfjs(): Promise<PdfjsLike> {
  return (await loadModule()) as unknown as PdfjsLike;
}

/** Real, selectable pdf.js text layer for one page. */
export function renderTextLayer(
  page: PdfPageLike,
  container: HTMLElement,
  viewport: PdfViewportLike,
): { promise: Promise<void>; cancel: () => void } {
  let cancelled = false;
  let layer: { cancel(): void } | null = null;
  const promise = (async () => {
    const mod = await loadModule();
    if (cancelled) return;
    const textContentSource = await page.getTextContent();
    if (cancelled) return;
    const tl = new mod.TextLayer({
      textContentSource: textContentSource as never,
      container,
      viewport: viewport as never,
    });
    layer = tl;
    await tl.render();
  })();
  return {
    promise: promise.catch(() => {}),
    cancel: () => {
      cancelled = true;
      layer?.cancel();
    },
  };
}
