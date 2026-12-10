import { EDITOR_CAPSULE_EXCERPT_MAX, type EditorSelectionCapsule } from "@3pace/shared";

/**
 * PDF selection → Track 0 EditorSelectionCapsule.
 *
 * The shared SelectionAnchor has no page/rect kind yet (contract change is out of Track 7 scope), so a page
 * range rides on the `file` anchor: relativePath `<file>#page=3-5`, lineStart/lineEnd = page numbers. The
 * label `P3–5` is what the AI panel shows and what answers cite back as `[P3]`.
 */

export function formatPageLabel(a: number, b: number): string {
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  return start === end ? `P${start}` : `P${start}–${end}`;
}

export function buildPdfCapsule(input: {
  docId: string;
  title: string;
  fileName: string;
  baseVersionId: string | null;
  pageStart: number;
  pageEnd: number;
  text?: string;
}): EditorSelectionCapsule {
  const start = Math.max(1, Math.min(input.pageStart, input.pageEnd));
  const end = Math.max(1, Math.max(input.pageStart, input.pageEnd));
  const fileName = input.fileName || `${input.title || "document"}.pdf`;
  return {
    v: 1,
    editorKind: "file",
    targetId: input.docId,
    source: "doc",
    title: input.title,
    baseVersionId: input.baseVersionId,
    anchor: {
      kind: "file",
      relativePath: `${fileName}#page=${start === end ? start : `${start}-${end}`}`,
      lineStart: start,
      lineEnd: end,
    },
    excerpt: (input.text ?? "").slice(0, EDITOR_CAPSULE_EXCERPT_MAX),
    label: formatPageLabel(start, end),
  };
}

export interface PageCitation {
  raw: string;
  index: number;
  page: number;
  pageEnd: number;
}

const CITATION_RE = /\[[Pp](\d{1,5})(?:\s*[-–—~]\s*(\d{1,5}))?\]/g;

/** `[P3]`, `[P3-5]`, `[P3–5]` (case-insensitive P) citations in an AI answer. Page 0 / garbage ignored. */
export function parsePageCitations(text: string): PageCitation[] {
  const out: PageCitation[] = [];
  for (const m of text.matchAll(CITATION_RE)) {
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < 1) continue;
    out.push({ raw: m[0], index: m.index ?? 0, page: Math.min(a, b), pageEnd: Math.max(a, b) });
  }
  return out;
}

/** "3-5" / "8" → clamped {start, end}; null when not a positive page number. */
export function parsePageRangeInput(input: string, numPages: number): { start: number; end: number } | null {
  const m = /^\s*(\d{1,5})\s*(?:[-–—~]\s*(\d{1,5}))?\s*$/.exec(input);
  if (!m || numPages < 1) return null;
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  if (a < 1 || b < 1 || a > numPages) return null;
  return { start: Math.min(a, b), end: Math.min(numPages, Math.max(a, b)) };
}

/**
 * Message body for page-cited Q&A: label + question + citation rule only. The excerpt is NOT copied here — it travels
 * inside the structured capsule and the server injects it into the bot turn only after authorizing the sender, the
 * executing bot and the document (Track 7 #3).
 */
export function buildPdfAskPrompt(input: { label: string; question: string }): string {
  const question = input.question.trim() || "请总结这部分内容的要点。";
  return [
    `【PDF 引用 ${input.label}】`,
    question,
    "",
    "回答时请用 [P页码] 标注依据所在页（如 [P3] 或 [P3-5]），不要编造原文没有的内容。",
  ].join("\n");
}

/**
 * Which text becomes the capsule excerpt: the user's box selection only when the requested range is exactly the
 * range it was taken from; any range change re-extracts the requested pages so label and excerpt always agree.
 */
export function askExcerptSource(
  selection: { text: string; start: number; end: number } | null,
  range: { start: number; end: number },
): "selection" | "pages" {
  if (!selection || !selection.text.trim()) return "pages";
  return selection.start === range.start && selection.end === range.end ? "selection" : "pages";
}

/** Window event other surfaces dispatch to scroll an open PDF reader: `{ docId, page }`. */
export const PDF_GOTO_PAGE_EVENT = "3pace:pdf-goto-page";
