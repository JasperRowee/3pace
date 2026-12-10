import { useEffect, useState } from "react";
import { getPdfjs } from "./pdfjsRuntime.ts";
import { PDF_MAX_BYTES_DESKTOP, loadPdfDocument, type PdfDocumentLike } from "./pdfDocumentLoader.ts";

export type PdfDocumentState =
  | { status: "idle" | "loading" }
  | { status: "ready"; doc: PdfDocumentLike; bytes: Uint8Array; firstPage: { width: number; height: number } }
  | { status: "too_large"; sizeBytes: number }
  | { status: "invalid" | "error"; message?: string };

/** Load a hosted PDF with pdf.js; aborts and destroys the loading task on url change / unmount. */
export function usePdfDocument(url: string, attempt: number, maxBytes = PDF_MAX_BYTES_DESKTOP): PdfDocumentState {
  const [state, setState] = useState<PdfDocumentState>({ status: url ? "loading" : "idle" });

  useEffect(() => {
    if (!url) {
      setState({ status: "idle" });
      return;
    }
    setState({ status: "loading" });
    const ctrl = new AbortController();
    let destroy: (() => Promise<void>) | null = null;
    void (async () => {
      const pdfjs = await getPdfjs().catch(() => null);
      if (ctrl.signal.aborted) return;
      if (!pdfjs) {
        setState({ status: "error", message: "pdf.js 加载失败" });
        return;
      }
      const r = await loadPdfDocument(url, { pdfjs, signal: ctrl.signal, maxBytes });
      if (r.kind === "ok") destroy = r.destroy;
      if (ctrl.signal.aborted) {
        if (r.kind === "ok") void r.destroy();
        return;
      }
      if (r.kind === "ok") {
        try {
          const p1 = await r.doc.getPage(1);
          const v = p1.getViewport({ scale: 1, rotation: p1.rotate ?? 0 });
          if (ctrl.signal.aborted) return;
          setState({ status: "ready", doc: r.doc, bytes: r.bytes, firstPage: { width: v.width, height: v.height } });
        } catch (err) {
          setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
        }
      } else if (r.kind === "too_large") setState({ status: "too_large", sizeBytes: r.sizeBytes });
      else if (r.kind === "invalid") setState({ status: "invalid" });
      else if (r.kind === "error") setState({ status: "error", message: r.message });
    })();
    return () => {
      ctrl.abort();
      void destroy?.();
    };
  }, [url, attempt, maxBytes]);

  return state;
}
