/**
 * Swiss monochrome palette for the canvas grid, read from the live design tokens (light / dark follow the theme).
 * Cell colours are tokens only (SheetInk / SheetFill); semantic soft fills are the status colour at low alpha.
 */
import type { SheetFill, SheetInk } from "@3pace/shared";

export interface GridPalette {
  canvas: string;
  panel: string;
  hairline: string;
  strong: string;
  ink: Record<SheetInk, string>;
  muted: string;
  subtle: string;
  card: string;
  raised: string;
  ok: string;
  warn: string;
  danger: string;
  selectionFill: string;
}

export const INK_VAR: Record<SheetInk, string> = {
  "ink-primary": "--ink-primary",
  "ink-secondary": "--ink-secondary",
  "ink-tertiary": "--ink-tertiary",
  "status-ok": "--status-online",
  "status-warn": "--status-warning",
  "status-danger": "--status-danger",
};

/** CSS value of a fill token for DOM swatches (canvas uses `fillColor` + alpha). */
export const FILL_CSS: Record<Exclude<SheetFill, "none">, string> = {
  subtle: "var(--bg-subtle)",
  card: "var(--bg-card)",
  raised: "var(--bg-raised)",
  "ok-soft": "color-mix(in srgb, var(--status-online) 16%, transparent)",
  "warn-soft": "color-mix(in srgb, var(--status-warning) 16%, transparent)",
  "danger-soft": "color-mix(in srgb, var(--status-danger) 16%, transparent)",
};

const FALLBACK_LIGHT: GridPalette = {
  canvas: "#ffffff",
  panel: "#f7f7f7",
  hairline: "rgba(13,13,13,0.10)",
  strong: "rgba(13,13,13,0.22)",
  ink: {
    "ink-primary": "#0d0d0d",
    "ink-secondary": "#3d3d3d",
    "ink-tertiary": "#6b6b6b",
    "status-ok": "#1f9d55",
    "status-warn": "#c27a12",
    "status-danger": "#d93a3a",
  },
  muted: "#9a9a9a",
  subtle: "#f0f0f0",
  card: "#f4f4f4",
  raised: "#ebebeb",
  ok: "#1f9d55",
  warn: "#c27a12",
  danger: "#d93a3a",
  selectionFill: "rgba(13,13,13,0.06)",
};

export function readGridPalette(el: Element | null): GridPalette {
  if (!el || typeof getComputedStyle !== "function") return FALLBACK_LIGHT;
  const cs = getComputedStyle(el);
  const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
  const ink = Object.fromEntries(
    (Object.keys(INK_VAR) as SheetInk[]).map((k) => [k, v(INK_VAR[k], FALLBACK_LIGHT.ink[k])]),
  ) as Record<SheetInk, string>;
  return {
    canvas: v("--bg-canvas", FALLBACK_LIGHT.canvas),
    panel: v("--bg-panel", FALLBACK_LIGHT.panel),
    hairline: v("--edge-hairline", FALLBACK_LIGHT.hairline),
    strong: v("--edge-strong", FALLBACK_LIGHT.strong),
    ink,
    muted: v("--ink-muted", FALLBACK_LIGHT.muted),
    subtle: v("--bg-subtle", FALLBACK_LIGHT.subtle),
    card: v("--bg-card", FALLBACK_LIGHT.card),
    raised: v("--bg-raised", FALLBACK_LIGHT.raised),
    ok: ink["status-ok"],
    warn: ink["status-warn"],
    danger: ink["status-danger"],
    selectionFill: v("--selection-bg", FALLBACK_LIGHT.selectionFill),
  };
}

/** [colour, alpha] for a fill token on canvas */
export function fillPaint(p: GridPalette, fill: SheetFill | undefined): [string, number] | null {
  switch (fill) {
    case "subtle":
      return [p.subtle, 1];
    case "card":
      return [p.card, 1];
    case "raised":
      return [p.raised, 1];
    case "ok-soft":
      return [p.ok, 0.16];
    case "warn-soft":
      return [p.warn, 0.16];
    case "danger-soft":
      return [p.danger, 0.16];
    default:
      return null;
  }
}
