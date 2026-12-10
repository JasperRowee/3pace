import { escapeTemplateValue } from "./templateBinding.ts";

/**
 * Old PDF → reusable template: lines shaped like `标签：值` / `Label: value` become `{{标签}}` fields,
 * everything else is kept as escaped static text. The first line becomes the title.
 */

export interface ExtractedField {
  key: string;
  label: string;
  sample: string;
}

const LABEL_VALUE_RE = /^\s*([\p{L}\p{N}][\p{L}\p{N} _()（）/-]{0,15}?)\s*[:：]\s*(?!\/\/)(.+?)\s*$/u;

function fieldKey(label: string): string {
  return label.replace(/[^\p{L}\p{N}_.-]+/gu, "_").replace(/^_+|_+$/g, "") || "field";
}

export function extractTemplateFromLines(lines: readonly string[], title?: string): { fields: ExtractedField[]; html: string } {
  const clean = lines.map((l) => l.trim()).filter(Boolean);
  const fields: ExtractedField[] = [];
  const used = new Map<string, number>();
  const blocks: string[] = [];
  clean.forEach((line, idx) => {
    const m = LABEL_VALUE_RE.exec(line);
    if (m && !(idx === 0 && !title)) {
      const label = m[1]!.trim();
      const base = fieldKey(label);
      const n = (used.get(base) ?? 0) + 1;
      used.set(base, n);
      const key = n === 1 ? base : `${base}_${n}`;
      fields.push({ key, label, sample: m[2]! });
      blocks.push(`<p class="tp-field"><span class="tp-label">${escapeTemplateValue(label)}</span>：{{${key}}}</p>`);
      return;
    }
    if (idx === 0 && !title) {
      blocks.push(`<h1>${escapeTemplateValue(line)}</h1>`);
      return;
    }
    blocks.push(`<p>${escapeTemplateValue(line)}</p>`);
  });
  const heading = title ? `<h1>${escapeTemplateValue(title)}</h1>\n` : "";
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  @page { size: A4 portrait; margin: 18mm 16mm; }
  body { font-family: -apple-system, "PingFang SC", "Helvetica Neue", sans-serif; font-size: 12px; line-height: 1.7; color: #111; }
  h1 { font-size: 20px; margin: 0 0 14px; letter-spacing: -0.01em; }
  p { margin: 0 0 6px; }
  .tp-label { color: #555; }
</style>
</head>
<body>
${heading}${blocks.join("\n")}
</body>
</html>`;
  return { fields, html };
}
