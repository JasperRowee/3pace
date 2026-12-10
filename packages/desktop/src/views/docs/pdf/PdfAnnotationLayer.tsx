import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  ANNOTATION_TONE_VAR,
  pageViewportSize,
  rectToViewportBox,
  transformStampBox,
  simplifyStroke,
  toPdfPoint,
  toViewportPoint,
  viewportBoxToRect,
  type PdfAnnotation,
  type PdfPoint,
  type PdfRect,
  type ViewportBox,
  type ViewportGeometry,
} from "./pdfAnnotations.ts";

export type AnnotationTool = "none" | "highlight" | "underline" | "ink" | "stamp" | "erase";

/** Draft created by the layer; the viewer assigns id / author / createdAt. */
export type AnnotationDraft =
  | { type: "ink"; page: number; strokes: PdfPoint[][]; width: number }
  | { type: "stamp"; page: number; src: string; rect: [number, number, number, number] };

const STAMP_WIDTH_PT = 110;
const STAMP_MIN_PT = 24;
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Per-page annotation overlay. Drawing tools (ink / stamp / erase) capture pointer input; otherwise the layer
 * is click-through so the pdf.js text layer underneath stays selectable.
 *
 * Seals / signatures are movable when the doc is editable and no drawing tool is active: drag the seal to move it,
 * drag the corner handle to resize (aspect locked), or focus it and use arrows (Shift = 10pt) and +/-. The result
 * is saved as a PDF-space rect, so it lands in the same place at any zoom / rotation and after reopening.
 */
export function PdfAnnotationLayer({
  page,
  geometry,
  annotations,
  tool,
  editable,
  stampSrc,
  onCreate,
  onRemove,
  onUpdate,
}: {
  page: number;
  geometry: ViewportGeometry | null;
  annotations: PdfAnnotation[];
  tool: AnnotationTool;
  editable: boolean;
  stampSrc: string | null;
  onCreate: (draft: AnnotationDraft) => void;
  onRemove: (id: string) => void;
  /** Moved / resized stamp → new PDF rect */
  onUpdate?: (id: string, rect: PdfRect) => void;
}) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const strokeRef = useRef<PdfPoint[] | null>(null);
  const [liveStroke, setLiveStroke] = useState<PdfPoint[] | null>(null);
  const capturing = editable && (tool === "ink" || tool === "stamp");
  const movable = editable && tool === "none" && Boolean(onUpdate);
  const dragRef = useRef<{ id: string; kind: "move" | "resize"; x0: number; y0: number; box0: ViewportBox } | null>(null);
  const [liveBox, setLiveBox] = useState<{ id: string; box: ViewportBox } | null>(null);

  const stampOp = (box0: ViewportBox, kind: "move" | "resize", dx: number, dy: number): ViewportBox =>
    geometry ? transformStampBox(box0, { kind, dx, dy }, pageViewportSize(geometry), STAMP_MIN_PT * geometry.scale) : box0;
  const commitBox = (id: string, box0: ViewportBox, box: ViewportBox) => {
    if (!geometry || !onUpdate) return;
    if (box.left === box0.left && box.top === box0.top && box.width === box0.width && box.height === box0.height) return;
    const r = viewportBoxToRect(box, geometry);
    onUpdate(id, [round2(r[0]), round2(r[1]), round2(r[2]), round2(r[3])]);
  };
  const startStampDrag = (e: ReactPointerEvent<HTMLElement>, a: PdfAnnotation & { type: "stamp" }, kind: "move" | "resize") => {
    if (!movable || !geometry || e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      (kind === "resize" ? (e.currentTarget.parentElement ?? e.currentTarget) : e.currentTarget).setPointerCapture?.(e.pointerId);
    } catch {
      // best-effort (synthetic pointers in tests)
    }
    const box0 = rectToViewportBox(a.rect, geometry);
    dragRef.current = { id: a.id, kind, x0: e.clientX, y0: e.clientY, box0 };
    setLiveBox({ id: a.id, box: box0 });
  };
  const moveStampDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d) return;
    e.stopPropagation();
    setLiveBox({ id: d.id, box: stampOp(d.box0, d.kind, e.clientX - d.x0, e.clientY - d.y0) });
  };
  const endStampDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    setLiveBox(null);
    if (!d) return;
    e.stopPropagation();
    commitBox(d.id, d.box0, stampOp(d.box0, d.kind, e.clientX - d.x0, e.clientY - d.y0));
  };
  const onStampKey = (e: ReactKeyboardEvent<HTMLElement>, a: PdfAnnotation & { type: "stamp" }) => {
    if (!movable || !geometry) return;
    const step = (e.shiftKey ? 10 : 1) * geometry.scale;
    const grow = 4 * geometry.scale;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const box0 = rectToViewportBox(a.rect, geometry);
    let box: ViewportBox | null = null;
    if (moves[e.key]) box = stampOp(box0, "move", moves[e.key]![0], moves[e.key]![1]);
    else if (e.key === "+" || e.key === "=") box = stampOp(box0, "resize", grow, grow);
    else if (e.key === "-" || e.key === "_") box = stampOp(box0, "resize", -grow, -grow);
    if (!box) return;
    e.preventDefault();
    e.stopPropagation();
    commitBox(a.id, box0, box);
  };

  const localPoint = (e: { clientX: number; clientY: number }): PdfPoint => {
    const r = layerRef.current?.getBoundingClientRect();
    return [e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0)];
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!capturing || !geometry) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // capture is best-effort (synthetic events in tests have no active pointer)
    }
    if (tool === "stamp") {
      if (!stampSrc) return;
      const [vx, vy] = localPoint(e);
      const w = STAMP_WIDTH_PT * geometry.scale;
      onCreate({
        type: "stamp",
        page,
        src: stampSrc,
        rect: viewportBoxToRect({ left: vx - w / 2, top: vy - w / 2, width: w, height: w }, geometry),
      });
      return;
    }
    strokeRef.current = [localPoint(e)];
    setLiveStroke(strokeRef.current);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!strokeRef.current) return;
    strokeRef.current = [...strokeRef.current, localPoint(e)];
    setLiveStroke(strokeRef.current);
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pts = strokeRef.current;
    strokeRef.current = null;
    setLiveStroke(null);
    if (!pts || !geometry) return;
    const all = [...pts, localPoint(e)];
    if (all.length < 2) return;
    const pdfPts = simplifyStroke(all.map((p) => toPdfPoint(p, geometry)), 0.6).map(
      ([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100] as PdfPoint,
    );
    onCreate({ type: "ink", page, strokes: [pdfPts], width: 1.6 });
  };

  const scale = geometry?.scale ?? 1;
  const toPath = (pts: PdfPoint[], inPdfSpace: boolean) =>
    pts
      .map((p, i) => {
        const [x, y] = inPdfSpace && geometry ? toViewportPoint(p, geometry) : p;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");

  return (
    <div
      ref={layerRef}
      data-pdf-annotation-layer=""
      className="absolute inset-0"
      style={{
        zIndex: 2,
        pointerEvents: capturing || (editable && tool === "erase") ? "auto" : "none",
        touchAction: capturing ? "none" : "auto",
        cursor: tool === "ink" ? "crosshair" : tool === "stamp" ? "copy" : "default",
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        strokeRef.current = null;
        setLiveStroke(null);
      }}
    >
      {geometry
        ? annotations.map((a) => {
            const erasable = editable && tool === "erase";
            const common = {
              "data-pdf-annotation": a.type,
              title: a.note || (erasable ? "点击删除此批注" : undefined),
              onClick: erasable ? () => onRemove(a.id) : undefined,
              style: { pointerEvents: erasable ? ("auto" as const) : ("none" as const), cursor: erasable ? "pointer" : undefined },
            };
            if (a.type === "highlight" || a.type === "underline") {
              return (
                <div key={a.id} {...common}>
                  {a.rects.map((r, i) => {
                    const b = rectToViewportBox(r, geometry);
                    return (
                      <span
                        key={i}
                        className="absolute"
                        style={{
                          left: b.left,
                          top: b.top,
                          width: b.width,
                          height: b.height,
                          ...(a.type === "highlight"
                            ? { background: `color-mix(in srgb, ${ANNOTATION_TONE_VAR[a.tone]} 16%, transparent)`, mixBlendMode: "multiply" as const }
                            : { borderBottom: `1.5px solid ${ANNOTATION_TONE_VAR[a.tone]}` }),
                        }}
                      />
                    );
                  })}
                </div>
              );
            }
            if (a.type === "ink") {
              return (
                <svg key={a.id} {...common} className="absolute inset-0 h-full w-full overflow-visible">
                  {a.strokes.map((s, i) => (
                    <path
                      key={i}
                      d={toPath(s, true)}
                      fill="none"
                      stroke={ANNOTATION_TONE_VAR[a.tone]}
                      strokeWidth={a.width * scale}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))}
                </svg>
              );
            }
            if (a.type !== "stamp") return null;
            const b = liveBox?.id === a.id ? liveBox.box : rectToViewportBox(a.rect, geometry);
            const dragging = liveBox?.id === a.id;
            return (
              <div
                key={a.id}
                {...common}
                role={movable ? "group" : undefined}
                aria-label={movable ? `${a.label ?? "公章"}：拖动移动，拖动右下角缩放，方向键微调` : undefined}
                tabIndex={movable ? 0 : undefined}
                className={movable ? "tp-pdf-stamp absolute select-none outline-none focus-visible:outline focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--ink-primary)]" : "absolute select-none"}
                style={{
                  ...common.style,
                  left: b.left,
                  top: b.top,
                  width: b.width,
                  height: b.height,
                  ...(movable
                    ? {
                        pointerEvents: "auto" as const,
                        cursor: dragging ? "grabbing" : "grab",
                        touchAction: "none",
                        boxShadow: dragging ? "0 0 0 0.5px var(--edge-strong)" : undefined,
                      }
                    : null),
                }}
                onPointerDown={movable ? (e) => startStampDrag(e, a, "move") : undefined}
                onPointerMove={movable ? moveStampDrag : undefined}
                onPointerUp={movable ? endStampDrag : undefined}
                onPointerCancel={
                  movable
                    ? () => {
                        dragRef.current = null;
                        setLiveBox(null);
                      }
                    : undefined
                }
                onKeyDown={movable ? (e) => onStampKey(e, a) : undefined}
              >
                <img
                  alt={a.label ?? "公章"}
                  src={a.src}
                  draggable={false}
                  className="pointer-events-none block h-full w-full select-none"
                  style={{ objectFit: "contain", mixBlendMode: "multiply" }}
                />
                {movable ? (
                  <span
                    data-pdf-stamp-handle=""
                    aria-hidden="true"
                    className="absolute flex items-center justify-center"
                    style={{ right: -10, bottom: -10, width: 20, height: 20, cursor: "nwse-resize", touchAction: "none" }}
                    onPointerDown={(e) => startStampDrag(e, a, "resize")}
                  >
                    <span
                      className="block"
                      style={{ width: 9, height: 9, borderRadius: 2, background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", boxShadow: "var(--shadow-sm)" }}
                    />
                  </span>
                ) : null}
              </div>
            );
          })
        : null}
      {liveStroke && liveStroke.length > 1 ? (
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
          <path d={toPath(liveStroke, false)} fill="none" stroke="var(--ink-primary)" strokeWidth={1.6 * scale} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : null}
    </div>
  );
}
