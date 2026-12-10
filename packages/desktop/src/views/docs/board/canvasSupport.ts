/** The canvas kernel needs a real 2D context (absent in non-browser test DOMs). */
export function isCanvasSupported(): boolean {
  try {
    return typeof document !== "undefined" && Boolean(document.createElement("canvas").getContext("2d"));
  } catch {
    return false;
  }
}
