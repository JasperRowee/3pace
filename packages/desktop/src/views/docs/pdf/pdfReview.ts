/**
 * Semantic view of Track 0 review hunks for PDF annotations / pdf_template fields, and of page citations in AI
 * replies. Pure functions; the Vault (`docVaultApi.decideHunk`) stays the only writer for decisions.
 */
import type { InlineDiffHunk } from "@3pace/shared";
import { parseAnnotationLine, type PdfAnnotation } from "./pdfAnnotations.ts";
import { formatPageLabel, parsePageCitations, type PageCitation } from "./pdfAnchor.ts";

const TYPE_LABEL: Record<PdfAnnotation["type"], string> = {
  highlight: "高亮",
  underline: "下划线",
  ink: "手写签名",
  stamp: "公章",
};

export interface AnnotationHunkView {
  action: "add" | "remove" | "change";
  page: number;
  items: PdfAnnotation[];
  label: string;
}

const annotationsIn = (text: string): PdfAnnotation[] =>
  text
    .split("\n")
    .map(parseAnnotationLine)
    .filter((a): a is PdfAnnotation => Boolean(a));

function itemLabel(a: PdfAnnotation): string {
  return `${TYPE_LABEL[a.type]} · ${formatPageLabel(a.page, a.page)}${a.note ? ` · ${a.note}` : ""}`;
}

/** null when the hunk does not consist of annotation lines (header / foreign content). */
export function describeAnnotationHunk(h: InlineDiffHunk): AnnotationHunkView | null {
  const before = annotationsIn(h.before);
  const after = annotationsIn(h.after);
  if (before.length === 0 && after.length === 0) return null;
  const action = before.length === 0 ? "add" : after.length === 0 ? "remove" : "change";
  const items = action === "remove" ? before : after;
  const verb = action === "add" ? "新增" : action === "remove" ? "删除" : "修改";
  return {
    action,
    page: Math.min(...items.map((a) => a.page)),
    items,
    label: `${verb} ${items.map(itemLabel).join("；")}`,
  };
}

export interface FieldChange {
  key: string;
  before?: string;
  after?: string;
}

const FIELD_LINE_RE = /^\s*"((?:[^"\\]|\\.)+)"\s*:\s*(.+?)\s*,?\s*$/;

function fieldsIn(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    const m = FIELD_LINE_RE.exec(line);
    if (!m) continue;
    const raw = m[2]!;
    if (raw === "{" || raw === "[") continue;
    let value: string;
    try {
      const v = JSON.parse(raw) as unknown;
      value = typeof v === "string" ? v : JSON.stringify(v);
    } catch {
      value = raw;
    }
    out.set(JSON.parse(`"${m[1]}"`) as string, value);
  }
  return out;
}

/** Pretty-printed template JSON hunk → changed scalar fields (key, before, after). */
export function describeFieldHunk(h: InlineDiffHunk): FieldChange[] {
  const before = fieldsIn(h.before);
  const after = fieldsIn(h.after);
  const keys = [...new Set([...before.keys(), ...after.keys()])];
  return keys
    .filter((k) => before.get(k) !== after.get(k))
    .map((k) => ({ key: k, ...(before.has(k) ? { before: before.get(k) } : {}), ...(after.has(k) ? { after: after.get(k) } : {}) }));
}

export interface CitedReply {
  messageId: string;
  text: string;
  citations: PageCitation[];
}

/** Newest bot text message created after `sinceTs` that cites pages within 1..numPages. */
export function latestCitedReply(
  messages: ReadonlyArray<{ id: string; role: string; kind?: string; text?: string; createdAt?: number }>,
  sinceTs: number,
  numPages: number,
): CitedReply | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if ((m.createdAt ?? 0) <= sinceTs) break;
    if (m.role !== "bot" || (m.kind && m.kind !== "text") || !m.text) continue;
    const citations = parsePageCitations(m.text).filter((c) => c.page <= numPages);
    if (citations.length > 0) return { messageId: m.id, text: m.text, citations };
  }
  return null;
}
