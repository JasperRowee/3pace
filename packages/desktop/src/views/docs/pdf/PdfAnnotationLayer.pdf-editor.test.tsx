// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfAnnotationLayer } from "./PdfAnnotationLayer.tsx";
import {
  emptyAnnotationDoc,
  addAnnotation,
  rectToViewportBox,
  transformStampBox,
  updateAnnotationRect,
  type PdfAnnotation,
  type ViewportGeometry,
} from "./pdfAnnotations.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const seal = (rect: [number, number, number, number]): PdfAnnotation & { type: "stamp" } => ({
  id: "ann_seal",
  type: "stamp",
  page: 1,
  createdAt: 1,
  author: "我",
  tone: "neutral",
  src: PNG,
  rect,
});
const g = (scale: number, rotation: 0 | 90 | 180 | 270 = 0): ViewportGeometry => ({ width: 600, height: 800, rotation, scale });

describe("stamp box transforms (pure)", () => {
  const bounds = { width: 900, height: 1200 };
  it("moves within the page and never leaves it", () => {
    const box = { left: 150, top: 885, width: 165, height: 165 };
    expect(transformStampBox(box, { kind: "move", dx: 30, dy: -60 }, bounds)).toEqual({ left: 180, top: 825, width: 165, height: 165 });
    expect(transformStampBox(box, { kind: "move", dx: -9999, dy: 9999 }, bounds)).toEqual({ left: 0, top: 1200 - 165, width: 165, height: 165 });
  });
  it("resizes from the corner keeping the aspect ratio, bounded by a minimum and the page", () => {
    const box = { left: 150, top: 885, width: 165, height: 165 };
    expect(transformStampBox(box, { kind: "resize", dx: 33, dy: 33 }, bounds)).toEqual({ left: 150, top: 885, width: 198, height: 198 });
    expect(transformStampBox(box, { kind: "resize", dx: -500, dy: -500 }, bounds, 36).width).toBe(36);
    const big = transformStampBox(box, { kind: "resize", dx: 5000, dy: 5000 }, bounds);
    expect(big.left + big.width).toBeLessThanOrEqual(900);
    expect(big.top + big.height).toBeLessThanOrEqual(1200);
    expect(big.width).toBeCloseTo(big.height, 6);
  });
  it("updateAnnotationRect only touches stamps and validates the rect", () => {
    const added = addAnnotation(emptyAnnotationDoc(), seal([100, 100, 210, 210]));
    expect(added.ok).toBe(true);
    const doc = (added as { doc: ReturnType<typeof emptyAnnotationDoc> }).doc;
    const next = updateAnnotationRect(doc, "ann_seal", [120, 140, 230, 250]);
    expect(next?.items[0]).toMatchObject({ id: "ann_seal", rect: [120, 140, 230, 250] });
    expect(updateAnnotationRect(doc, "ann_seal", [Number.NaN, 0, 1, 1])).toBeNull();
    expect(updateAnnotationRect(doc, "missing", [1, 2, 3, 4])).toBeNull();
  });
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(ann: PdfAnnotation, geometry: ViewportGeometry, onUpdate = vi.fn(), editable = true) {
  await act(async () =>
    root.render(
      <PdfAnnotationLayer
        page={1}
        geometry={geometry}
        annotations={[ann]}
        tool="none"
        editable={editable}
        stampSrc={null}
        onCreate={() => {}}
        onRemove={() => {}}
        onUpdate={onUpdate}
      />,
    ),
  );
  return onUpdate;
}
const stampEl = () => host.querySelector<HTMLElement>('[data-pdf-annotation="stamp"]')!;
const handleEl = () => host.querySelector<HTMLElement>("[data-pdf-stamp-handle]")!;
async function drag(el: HTMLElement, dx: number, dy: number) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10, pointerId: 1, button: 0 }));
    el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 10 + dx / 2, clientY: 10 + dy / 2, pointerId: 1 }));
    el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 10 + dx, clientY: 10 + dy, pointerId: 1 }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 10 + dx, clientY: 10 + dy, pointerId: 1 }));
  });
}
const px = (v: string) => Math.round(parseFloat(v) * 100) / 100;

describe("seal drag / resize in the page layer (Astra rework #5)", () => {
  it("drag at 150% zoom saves the moved rect in PDF points", async () => {
    const onUpdate = await render(seal([100, 100, 210, 210]), g(1.5));
    expect(stampEl().style.pointerEvents).toBe("auto");
    await drag(stampEl(), 30, -60);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    const [id, rect] = onUpdate.mock.calls[0]!;
    expect(id).toBe("ann_seal");
    (rect as number[]).forEach((v, i) => expect(v).toBeCloseTo([120, 140, 230, 250][i]!, 6));
  });

  it("drag on a 90°-rotated page maps screen axes to the right PDF axes", async () => {
    const onUpdate = await render(seal([100, 100, 210, 210]), g(1.5, 90));
    await drag(stampEl(), 30, 15);
    (onUpdate.mock.calls[0]![1] as number[]).forEach((v, i) => expect(v).toBeCloseTo([110, 120, 220, 230][i]!, 6));
  });

  it("corner handle resizes (aspect locked) and saves PDF coordinates", async () => {
    const onUpdate = await render(seal([100, 100, 210, 210]), g(1.5));
    await drag(handleEl(), 33, 33);
    (onUpdate.mock.calls[0]![1] as number[]).forEach((v, i) => expect(v).toBeCloseTo([100, 78, 232, 210][i]!, 6));
  });

  it("reopen at another zoom / rotation places the saved seal from its PDF rect", async () => {
    const saved = seal([120, 140, 230, 250]);
    for (const geo of [g(1.5), g(2), g(1, 90), g(1.25, 270)]) {
      await render(saved, geo);
      const b = rectToViewportBox(saved.rect, geo);
      const st = stampEl().style;
      expect([px(st.left), px(st.top), px(st.width), px(st.height)]).toEqual([b.left, b.top, b.width, b.height].map((v) => Math.round(v * 100) / 100));
    }
  });

  it("keyboard: arrows move by 1pt (Shift 10pt), +/- resize; read-only seals are inert", async () => {
    const onUpdate = await render(seal([100, 100, 210, 210]), g(2));
    expect(stampEl().tabIndex).toBe(0);
    await act(async () => stampEl().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    (onUpdate.mock.calls[0]![1] as number[]).forEach((v, i) => expect(v).toBeCloseTo([101, 100, 211, 210][i]!, 6));
    await act(async () => stampEl().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", shiftKey: true, bubbles: true })));
    (onUpdate.mock.calls[1]![1] as number[]).forEach((v, i) => expect(v).toBeCloseTo([100, 110, 210, 220][i]!, 6));
    await act(async () => stampEl().dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true })));
    const grown = onUpdate.mock.calls[2]![1] as number[];
    expect(grown[2]! - grown[0]!).toBeGreaterThan(110);

    const inert = vi.fn();
    await render(seal([100, 100, 210, 210]), g(1.5), inert, false);
    expect(stampEl().style.pointerEvents).toBe("none");
    expect(handleEl()).toBeNull();
    await drag(stampEl(), 30, 30);
    expect(inert).not.toHaveBeenCalled();
  });
});
