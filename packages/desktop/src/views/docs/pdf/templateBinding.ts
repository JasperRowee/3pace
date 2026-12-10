/**
 * `{{field}}` variable binding for pdf_template HTML. Values are always HTML-escaped (newlines → <br>),
 * bound in a single pass so a value can never expand another placeholder.
 */

/** Field names: letters (incl. CJK), digits, `_`, `.`, `-`; no spaces. */
const FIELD_RE = /\{\{\s*([\p{L}\p{N}_.-]+)\s*\}\}/gu;

export const MAX_BATCH_ROWS = 200;

export function escapeTemplateValue(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\r?\n/g, "<br>");
}

export function extractTemplateFields(html: string): string[] {
  const seen = new Set<string>();
  for (const m of html.matchAll(FIELD_RE)) seen.add(m[1]!);
  return [...seen];
}

export function bindTemplate(
  html: string,
  values: Readonly<Record<string, string>>,
  opts: { missing?: "blank" | "keep" } = {},
): string {
  return html.replace(FIELD_RE, (whole, name: string) => {
    const v = Object.prototype.hasOwnProperty.call(values, name) ? values[name] : undefined;
    if (v === undefined || v === null) return opts.missing === "keep" ? whole : "";
    return escapeTemplateValue(String(v));
  });
}

const RAW_TEXT_TAGS = /^<(style|script|title|textarea)\b/i;

/**
 * Preview binding for inline field editing: placeholders in text become `<span data-tp-field="key">value</span>`
 * (the only editable nodes in the sandbox; unfilled ones show `{{key}}`). Placeholders in attributes and raw-text
 * elements (<title>, <style>…) are bound as plain escaped text. Values are escaped exactly like `bindTemplate`.
 */
export function bindTemplateForPreview(html: string, values: Readonly<Record<string, string>>): string {
  const value = (name: string) => (Object.prototype.hasOwnProperty.call(values, name) ? values[name] : undefined);
  let rawUntil: string | null = null;
  return html
    .split(/(<[^>]*>)/)
    .map((part) => {
      if (part.startsWith("<")) {
        if (rawUntil && new RegExp(`^</${rawUntil}\\s*>`, "i").test(part)) rawUntil = null;
        else if (!rawUntil) {
          const m = RAW_TEXT_TAGS.exec(part);
          if (m && !part.endsWith("/>")) rawUntil = m[1]!;
        }
        return bindTemplate(part, values, { missing: "keep" });
      }
      if (rawUntil) return bindTemplate(part, values, { missing: "keep" });
      return part.replace(FIELD_RE, (whole, name: string) => {
        const v = value(name);
        return `<span data-tp-field="${escapeTemplateValue(name)}">${v === undefined || v === null ? whole : escapeTemplateValue(String(v))}</span>`;
      });
    })
    .join("");
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === "," || ch === "\t") {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** Batch rows from a JSON array of objects (e.g. filled in by a bot in chat) or CSV/TSV with a header row. */
export function parseBatchRows(text: string): Record<string, string>[] {
  const src = text.trim();
  if (!src) return [];
  if (src.startsWith("[")) {
    try {
      const arr = JSON.parse(src) as unknown;
      if (!Array.isArray(arr)) return [];
      return arr
        .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r))
        .slice(0, MAX_BATCH_ROWS)
        .map((r) => {
          const row: Record<string, string> = {};
          for (const [k, v] of Object.entries(r)) {
            if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") row[k] = String(v);
          }
          return row;
        });
    } catch {
      return [];
    }
  }
  const lines = src.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const header = parseCsvLine(lines[0]!);
  return lines.slice(1, MAX_BATCH_ROWS + 1).map((line) => {
    const cells = parseCsvLine(line);
    const row: Record<string, string> = {};
    header.forEach((h, i) => {
      if (h) row[h] = cells[i] ?? "";
    });
    return row;
  });
}

function splitHeadBody(html: string): { head: string; body: string } {
  const head = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? "";
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const body = bodyMatch ? bodyMatch[1]! : html.replace(/<!DOCTYPE[^>]*>|<\/?html[^>]*>|<head[^>]*>[\s\S]*?<\/head>/gi, "");
  return { head, body };
}

/** One A4 page section per row, sharing the template's <head> styles. */
export function buildBatchHtml(html: string, rows: readonly Record<string, string>[]): string {
  const { head, body } = splitHeadBody(html);
  const sections = rows
    .slice(0, MAX_BATCH_ROWS)
    .map((row) => `<section class="tp-batch-page">${bindTemplate(body, row)}</section>`)
    .join("\n");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
${head}
<style>
  .tp-batch-page { break-after: page; page-break-after: always; }
  .tp-batch-page:last-child { break-after: auto; page-break-after: auto; }
</style>
</head>
<body>
${sections}
</body>
</html>`;
}
