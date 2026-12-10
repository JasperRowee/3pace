/**
 * Grid keymap. Printable characters are never claimed: they reach the focused input sink, so IME composition and the
 * first typed character start the edit natively. While an IME composes (isComposing / keyCode 229) nothing is claimed.
 */
export type GridAction =
  | { type: "move"; dr: number; dc: number; extend: boolean; jump: boolean }
  | { type: "edit" }
  | { type: "clear" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "style"; patch: "bold" | "italic" }
  | { type: "selectAll" }
  | { type: "commit"; dr: number; dc: number }
  | { type: "cancel" };

export interface KeyLike {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

const ARROWS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

export function keyToGridAction(e: KeyLike, mode: "nav" | "edit"): GridAction | null {
  if (e.isComposing || e.keyCode === 229 || e.key === "Process") return null;
  const mod = e.metaKey || e.ctrlKey;
  if (mode === "edit") {
    if (e.key === "Escape") return { type: "cancel" };
    if (e.key === "Enter" && !e.altKey && !mod) return { type: "commit", dr: e.shiftKey ? -1 : 1, dc: 0 };
    if (e.key === "Tab") return { type: "commit", dr: 0, dc: e.shiftKey ? -1 : 1 };
    return null;
  }
  const arrow = ARROWS[e.key];
  if (arrow) return { type: "move", dr: arrow[0], dc: arrow[1], extend: e.shiftKey, jump: mod };
  if (mod) {
    const k = e.key.toLowerCase();
    if (k === "z") return e.shiftKey ? { type: "redo" } : { type: "undo" };
    if (k === "y") return { type: "redo" };
    if (k === "b") return { type: "style", patch: "bold" };
    if (k === "i") return { type: "style", patch: "italic" };
    if (k === "a") return { type: "selectAll" };
    return null;
  }
  if (e.key === "Enter") return e.shiftKey ? { type: "move", dr: -1, dc: 0, extend: false, jump: false } : { type: "edit" };
  if (e.key === "F2") return { type: "edit" };
  if (e.key === "Tab") return { type: "move", dr: 0, dc: e.shiftKey ? -1 : 1, extend: false, jump: false };
  if (e.key === "Backspace" || e.key === "Delete") return { type: "clear" };
  return null;
}
