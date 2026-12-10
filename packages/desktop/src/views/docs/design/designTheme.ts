/** Stage colours from the live design tokens (light / dark), so the canvas chrome follows the app theme. */
import type { StageTheme } from "@3pace/canvas-core/render";

const FALLBACK: StageTheme = { canvas: "#ffffff", panel: "#f7f7f7", ink: "#0d0d0d", muted: "#9a9a9a", hairline: "rgba(13, 13, 13, 0.07)", accent: "#0d0d0d" };

export function readStageTheme(): StageTheme {
  if (typeof document === "undefined") return FALLBACK;
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
  return {
    canvas: v("--bg-canvas", FALLBACK.canvas),
    panel: v("--bg-panel", FALLBACK.panel),
    ink: v("--ink-primary", FALLBACK.ink),
    muted: v("--ink-muted", FALLBACK.muted),
    hairline: v("--edge-strong", FALLBACK.hairline),
    accent: v("--accent", FALLBACK.accent),
  };
}

/** Calls `onChange` when the app switches light / dark. */
export function watchTheme(onChange: (t: StageTheme) => void): () => void {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") return () => {};
  const mo = new MutationObserver(() => onChange(readStageTheme()));
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  return () => mo.disconnect();
}
