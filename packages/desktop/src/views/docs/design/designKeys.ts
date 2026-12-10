/** Keyboard handling for the design / image editors (pure, IME-safe). */
import type { DesignTool } from "@3pace/canvas-core/render";

type KeyLike = Pick<KeyboardEvent, "key" | "isComposing" | "keyCode" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

const composing = (e: KeyLike) => e.isComposing || e.keyCode === 229;

/** Inline text editing (textarea overlay): never react while an IME composition is active. */
export function textEditKeyAction(e: KeyLike): "commit" | "cancel" | null {
  if (composing(e)) return null;
  if (e.key === "Escape") return "cancel";
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) return "commit";
  return null;
}

export type DesignShortcut =
  | { kind: "tool"; tool: DesignTool }
  | { kind: "delete" }
  | { kind: "duplicate" }
  | { kind: "group" }
  | { kind: "frame-selection" }
  | { kind: "select-all" }
  | { kind: "zoom"; to: "in" | "out" | "fit" | "100" }
  | { kind: "nudge"; dx: number; dy: number }
  | { kind: "escape" };

const TOOL_KEYS: Record<string, DesignTool> = {
  v: "select",
  h: "hand",
  f: "frame",
  r: "rect",
  o: "ellipse",
  l: "line",
  t: "text",
  p: "pen",
  b: "brush",
  m: "mosaic",
  c: "crop",
};

/** Canvas shortcuts. ⌘Z / ⇧⌘Z are NOT handled here: the shell owns history (useEditorShellHistory). */
export function resolveDesignShortcut(e: KeyLike, ctx: { typing: boolean }): DesignShortcut | null {
  if (ctx.typing || composing(e)) return null;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod) {
    if (k === "d") return { kind: "duplicate" };
    if (k === "g") return e.altKey ? { kind: "frame-selection" } : { kind: "group" };
    if (k === "a") return { kind: "select-all" };
    if (k === "=" || k === "+") return { kind: "zoom", to: "in" };
    if (k === "-") return { kind: "zoom", to: "out" };
    if (k === "0") return { kind: "zoom", to: "100" };
    return null;
  }
  if (e.altKey) return null;
  if (k === "Backspace" || k === "Delete") return { kind: "delete" };
  if (k === "Escape") return { kind: "escape" };
  if (k === "1" && e.shiftKey) return { kind: "zoom", to: "fit" };
  const step = e.shiftKey ? 10 : 1;
  if (k === "ArrowLeft") return { kind: "nudge", dx: -step, dy: 0 };
  if (k === "ArrowRight") return { kind: "nudge", dx: step, dy: 0 };
  if (k === "ArrowUp") return { kind: "nudge", dx: 0, dy: -step };
  if (k === "ArrowDown") return { kind: "nudge", dx: 0, dy: step };
  if (k === "l" && e.shiftKey) return { kind: "tool", tool: "arrow" };
  if (k === "b" && e.shiftKey) return { kind: "tool", tool: "mask-brush" };
  const tool = TOOL_KEYS[k];
  return tool && !e.shiftKey ? { kind: "tool", tool } : null;
}

/** True when keyboard focus is in a text field (shortcuts must not fire). */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  return el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}
