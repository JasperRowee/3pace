import type { SlidePage } from "@3pace/shared";

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function slideContent(slides: SlidePage[], html?: string): string {
  if (html !== undefined) return html;
  return slides
    .map((sl, idx) => {
      const bulletsHtml = (sl.bullets ?? [])
        .map((b) => `    <li>${escapeHtmlText(b)}</li>`)
        .join("\n");
      const notesAttr = sl.notes ? ` data-notes="${escapeHtmlText(sl.notes)}"` : "";
      return `<section class="tp-slide" data-id="${escapeHtmlText(sl.id || `s-${idx + 1}`)}"${notesAttr}>
  <h1>${escapeHtmlText(sl.title || "")}</h1>
  <p class="subtitle">${escapeHtmlText(sl.subtitle ?? "")}</p>
  <ul>
${bulletsHtml}
  </ul>
</section>`;
    })
    .join("\n\n");
}

