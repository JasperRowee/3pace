import type { PdfjsLike, PdfPageLike, PdfViewportLike } from "./pdfDocumentLoader.ts";

/**
 * Lazy pdf.js runtime (kept out of the main chunk). The worker is bundled by Vite and served from the same
 * origin as the app (file:// in Electron, the dev server otherwise).
 */

type PdfjsModule = typeof import("pdfjs-dist");

let modulePromise: Promise<PdfjsModule> | null = null;
let workerBlobUrl: string | null = null;

async function resolveWorkerSrc(): Promise<string> {
  if (workerBlobUrl) return workerBlobUrl;
  if (typeof Blob !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    try {
      const rawMod = await import("pdfjs-dist/build/pdf.worker.min.mjs?raw");
      if (typeof rawMod.default === "string" && rawMod.default.length > 0) {
        const blob = new Blob([rawMod.default], { type: "text/javascript" });
        workerBlobUrl = URL.createObjectURL(blob);
        return workerBlobUrl;
      }
    } catch {
      // Fallback to ?url below when ?raw is unavailable in a test/runtime environment.
    }
  }
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  return worker.default;
}

function loadModule(): Promise<PdfjsModule> {
  modulePromise ??= (async () => {
    const [mod, workerSrc] = await Promise.all([import("pdfjs-dist"), resolveWorkerSrc()]);
    if (!mod.GlobalWorkerOptions.workerSrc) mod.GlobalWorkerOptions.workerSrc = workerSrc;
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
