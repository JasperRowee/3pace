/**
 * xterm.js theme resolved from 3pace design tokens at mount time (light/dark follow the app).
 * Swiss monochrome: only red / green / yellow keep a hue (they carry status meaning: error / ok / warning);
 * blue, magenta and cyan collapse onto ink tones — no saturated blue anywhere in the terminal.
 */
import type { ITheme } from "@xterm/xterm";

export type TokenReader = (name: string) => string;

export function cssTokenReader(el: Element | null): TokenReader {
  const style = el && typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
  return (name) => style?.getPropertyValue(name).trim() ?? "";
}

export function buildTerminalTheme(read: TokenReader): ITheme {
  const v = (name: string, fallback: string) => read(name) || fallback;
  const fg = v("--ink-primary", "currentColor");
  const secondary = v("--ink-secondary", fg);
  const tertiary = v("--ink-tertiary", secondary);
  const muted = v("--ink-muted", tertiary);
  const danger = v("--status-danger", fg);
  const ok = v("--status-online", fg);
  const warn = v("--status-warning", fg);
  return {
    background: v("--bg-canvas", "transparent"),
    foreground: fg,
    cursor: fg,
    cursorAccent: v("--bg-canvas", "transparent"),
    selectionBackground: v("--selection-bg", muted),
    black: muted,
    red: danger,
    green: ok,
    yellow: warn,
    blue: secondary,
    magenta: secondary,
    cyan: tertiary,
    white: secondary,
    brightBlack: tertiary,
    brightRed: danger,
    brightGreen: ok,
    brightYellow: warn,
    brightBlue: fg,
    brightMagenta: fg,
    brightCyan: secondary,
    brightWhite: fg,
  };
}
