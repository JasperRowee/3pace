import { useEffect, useRef, useState } from "react";
import { PdfAnnotationLayer, type AnnotationDraft, type AnnotationTool } from "./PdfAnnotationLayer.tsx";
import type { PdfAnnotation, PdfRect, ViewportGeometry } from "./pdfAnnotations.ts";
import type { PdfDocumentLike, PdfPageLike } from "./pdfDocumentLoader.ts";
import { renderTextLayer } from "./pdfjsRuntime.ts";
import { outputScaleFor } from "./pdfLayout.ts";

export interface PageHitMark {
  itemStart: number;
  itemEnd: number;
  active: boolean;
}

function normRotation(r: number): ViewportGeometry["rotation"] {
  const n = (((Math.round(r / 90) * 90) % 360) + 360) % 360;
  return n as ViewportGeometry["rotation"];
}

/**
 * One rendered page: canvas (DPR- and area-capped) → pdf.js text layer (real, selectable) → annotation layer.
 * Unmounting cancels in-flight render / text tasks and releases the page's pdf.js resources.
 */
export function PdfPageView({
  doc,
  pageNumber,
  scale,
  annotations,
  tool,
  editable,
  stampSrc,
  hits,
  onCreate,
  onRemove,
  onUpdate,
  onSize,
}: {
  doc: PdfDocumentLike;
  pageNumber: number;
  scale: number;
  annotations: PdfAnnotation[];
  tool: AnnotationTool;
  editable: boolean;
  stampSrc: string | null;
  hits?: PageHitMark[];
  onCreate: (draft: AnnotationDraft) => void;
  onRemove: (id: string) => void;
  onUpdate?: (id: string, rect: PdfRect) => void;
  onSize?: (pageNumber: number, size: { width: number; height: number }, geometry: ViewportGeometry) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const [geometry, setGeometry] = useState<ViewportGeometry | null>(null);
  const [textReady, setTextReady] = useState(0);
  const onSizeRef = useRef(onSize);
  onSizeRef.current = onSize;

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel(): void } | null = null;
    let textTask: { cancel(): void } | null = null;
    let page: PdfPageLike | null = null;
    void (async () => {
      try {
        page = await doc.getPage(pageNumber);
      } catch {
        return;
      }
      if (cancelled) return;
      const rotation = normRotation(page.rotate ?? 0);
      const viewport = page.getViewport({ scale, rotation });
      const base = page.getViewport({ scale: 1, rotation });
      const [x0 = 0, y0 = 0, x1 = base.width, y1 = base.height] = page.view ?? [];
      const geom: ViewportGeometry = { width: x1 - x0, height: y1 - y0, rotation, scale };
      setGeometry(geom);
      onSizeRef.current?.(pageNumber, { width: base.width, height: base.height }, geom);
      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        const out = outputScaleFor({ width: base.width, height: base.height }, scale, dpr, { maxDpr: 2 });
        canvas.width = Math.max(1, Math.floor(viewport.width * out));
        canvas.height = Math.max(1, Math.floor(viewport.height * out));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        const task = page.render({ canvas, viewport, ...(out !== 1 ? { transform: [out, 0, 0, out, 0, 0] } : {}) });
        renderTask = task;
        await task.promise.catch(() => {});
        if (cancelled) return;
      }
      const container = textRef.current;
      if (!container) return;
      container.replaceChildren();
      const tt = renderTextLayer(page, container, viewport);
      textTask = tt;
      await tt.promise;
      if (!cancelled) setTextReady((n) => n + 1);
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textTask?.cancel();
      try {
        page?.cleanup();
      } catch {
        // already destroyed with the document
      }
    };
  }, [doc, pageNumber, scale]);

  // Search hit marks on the text layer spans (best-effort item → span mapping).
  useEffect(() => {
    const container = textRef.current;
    if (!container) return;
    const spans = Array.from(container.querySelectorAll<HTMLElement>(":scope > span, :scope .markedContent > span"));
    for (const s of spans) s.classList.remove("tp-pdf-hit", "tp-pdf-hit-active");
    for (const h of hits ?? []) {
      for (let i = h.itemStart; i <= h.itemEnd; i++) {
        spans[i]?.classList.add("tp-pdf-hit");
        if (h.active) spans[i]?.classList.add("tp-pdf-hit-active");
      }
    }
  }, [hits, textReady]);

  return (
    <div className="absolute inset-0" style={{ ["--total-scale-factor" as string]: String(scale), ["--scale-factor" as string]: String(scale) }}>
      <canvas ref={canvasRef} className="absolute left-0 top-0 block" aria-hidden="true" />
      <div ref={textRef} className="tp-pdf-text-layer" data-pdf-text-layer="" />
      <PdfAnnotationLayer
        page={pageNumber}
        geometry={geometry}
        annotations={annotations}
        tool={tool}
        editable={editable}
        stampSrc={stampSrc}
        onCreate={onCreate}
        onRemove={onRemove}
        onUpdate={onUpdate}
      />
    </div>
  );
}
