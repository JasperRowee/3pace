/** Minimal pdf.js text-layer CSS (subset of pdfjs-dist/web/pdf_viewer.css) + Swiss selection tint. */
export const PDF_TEXT_LAYER_CSS = `
.tp-pdf-text-layer{position:absolute;inset:0;overflow:clip;opacity:1;line-height:1;text-align:initial;letter-spacing:normal;word-spacing:normal;-webkit-text-size-adjust:none;text-size-adjust:none;forced-color-adjust:none;transform-origin:0 0;z-index:1;--min-font-size:1;--text-scale-factor:calc(var(--total-scale-factor) * var(--min-font-size));--min-font-size-inv:calc(1 / var(--min-font-size))}
.tp-pdf-text-layer :is(span,br){color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%;user-select:text;-webkit-user-select:text}
.tp-pdf-text-layer > :not(.markedContent),.tp-pdf-text-layer .markedContent span:not(.markedContent){z-index:1;--font-height:0;font-size:calc(var(--text-scale-factor) * var(--font-height));--scale-x:1;--rotate:0deg;transform:rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv))}
.tp-pdf-text-layer .markedContent{display:contents}
.tp-pdf-text-layer ::selection{background:color-mix(in srgb,var(--ink-primary) 22%,transparent)}
.tp-pdf-text-layer .endOfContent{display:block;position:absolute;inset:100% 0 0;z-index:0;cursor:default;user-select:none}
.tp-pdf-text-layer .tp-pdf-hit{background:color-mix(in srgb,var(--status-warning) 38%,transparent);border-radius:2px}
.tp-pdf-text-layer .tp-pdf-hit-active{background:color-mix(in srgb,var(--status-warning) 70%,transparent)}
`;

let injected = false;
export function ensurePdfStyles(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  const el = document.createElement("style");
  el.id = "tp-pdf-text-layer-style";
  el.textContent = PDF_TEXT_LAYER_CSS;
  document.head.appendChild(el);
}
