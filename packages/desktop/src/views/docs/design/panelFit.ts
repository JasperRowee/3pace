/**
 * Narrow-window layout for the design / image editors: side panels (layers 240 px, inspector 260 px) are shown only
 * while the canvas keeps at least `MIN_CANVAS_WIDTH`. The panel the user toggled last wins; the other one yields.
 * Pure — the user's own open / closed choice is kept and comes back when the window widens.
 */
import { useEffect, useState, type RefObject } from "react";

export const LAYERS_WIDTH = 240;
export const PANEL_INSPECTOR_WIDTH = 260;
export const MIN_CANVAS_WIDTH = 280;

export type DesignPanel = "layers" | "inspector";
export interface DesignPanels {
  layers: boolean;
  inspector: boolean;
}

export function fitDesignPanels(width: number, want: DesignPanels, last: DesignPanel): DesignPanels {
  const size: Record<DesignPanel, number> = { layers: LAYERS_WIDTH, inspector: PANEL_INSPECTOR_WIDTH };
  const order: DesignPanel[] = last === "layers" ? ["layers", "inspector"] : ["inspector", "layers"];
  const out: DesignPanels = { layers: false, inspector: false };
  // width 0 = not measured yet: keep the user's choice (no flash of collapsed panels)
  let free = width > 0 ? width - MIN_CANVAS_WIDTH : Number.POSITIVE_INFINITY;
  for (const p of order) {
    if (want[p] && size[p] <= free) {
      out[p] = true;
      free -= size[p];
    }
  }
  return out;
}

/** Width of an element (ResizeObserver); 0 until measured. */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}
