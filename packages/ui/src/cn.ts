export function cn(...inputs: Array<string | false | null | undefined>): string {
  let out = "";
  for (let i = 0; i < inputs.length; i += 1) {
    const part = inputs[i];
    if (part) {
      out = out ? `${out} ${part}` : part;
    }
  }
  return out;
}

export function clampViewportPoint(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  margin = 8,
): { left: number; top: number } {
  if (typeof window === "undefined") {
    return { left: x, top: y };
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxLeft = Math.max(margin, vw - menuWidth - margin);
  const maxTop = Math.max(margin, vh - menuHeight - margin);
  return {
    left: Math.min(Math.max(margin, Math.round(x)), maxLeft),
    top: Math.min(Math.max(margin, Math.round(y)), maxTop),
  };
}
