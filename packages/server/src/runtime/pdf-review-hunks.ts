/**
 * Track 0 review hunks for PDF surfaces (Astra rework #4): ONE independent approval item per annotation id
 * (kind "pdf") and per template field path (kind "pdf_template").
 *
 * Both contents are first brought into a canonical line-per-entity form (annotations: one item per line, the
 * desktop `serializeAnnotationDoc` format; templates: stable 2-space JSON, one leaf field per line). The plain
 * line diff is then split at entity boundaries. The results are still ordinary `text` hunks with exact line
 * coordinates, so the Vault's stale check and per-hunk revert (`applyHunkDecisions`) work unchanged.
 *
 * Pure module (no store / chat imports) so `tool-doc-ops.ts` can use it without an import cycle.
 */
import { diffLines, splitLines, type InlineDiffHunk } from "@3pace/shared";

export type PdfReviewKind = "pdf" | "pdf_template";

/* ------------------------------------------------------------- canonical forms ------------------------------------------------------------- */

/** pdf annotation JSON → `{"v":1,…,"items":[` / one item per line / `null]}`; null when not an annotation doc. */
export function canonicalPdfAnnotationContent(content: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  const d = parsed as { v?: unknown; kind?: unknown; items?: unknown };
  if (!d || typeof d !== "object" || d.v !== 1 || d.kind !== "pdf-annotations" || !Array.isArray(d.items)) return null;
  const lines = d.items.filter((a) => a && typeof a === "object").map((a) => `${JSON.stringify(a)},`);
  return ['{"v":1,"kind":"pdf-annotations","items":[', ...lines, "null]}"].join("\n");
}

/** pdf_template JSON → stable pretty JSON (one leaf per line); null when not a JSON object. */
export function canonicalPdfTemplateContent(content: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return JSON.stringify(parsed, null, 2);
}

export function canonicalPdfContent(content: string, kind: PdfReviewKind): string {
  return (kind === "pdf" ? canonicalPdfAnnotationContent(content) : canonicalPdfTemplateContent(content)) ?? content;
}

/* -------------------------------------------------------------- entity keys -------------------------------------------------------------- */

function annotationKey(line: string): string | null {
  const t = line.trim().replace(/,$/, "");
  if (!t.startsWith("{") || t.startsWith('{"v":1,"kind":"pdf-annotations"')) return null;
  try {
    const v = JSON.parse(t) as { id?: unknown };
    return typeof v?.id === "string" && v.id ? `ann:${v.id}` : null;
  } catch {
    return null;
  }
}

/**
 * Field path of every line of a 2-space pretty-printed JSON text (`layout.variables.客户`, `items[2].qty`);
 * structural lines (`{`, `}`, `"key": {`) → null.
 */
function templateKeys(text: string): (string | null)[] {
  const stack: { path: string; array: boolean; idx: number }[] = [];
  const join = (parent: string, seg: string, isIndex: boolean) => (isIndex ? `${parent}${seg}` : parent ? `${parent}.${seg}` : seg);
  const out: (string | null)[] = [];
  for (const raw of splitLines(text)) {
    const line = raw.trim();
    const top = stack[stack.length - 1];
    if (/^[\]}],?$/.test(line)) {
      stack.pop();
      out.push(null);
      continue;
    }
    const keyed = /^("(?:[^"\\]|\\.)*")\s*:\s*(.*)$/.exec(line);
    let seg: string;
    let isIndex = false;
    let rest: string;
    if (keyed && top && !top.array) {
      try {
        seg = JSON.parse(keyed[1]!) as string;
      } catch {
        out.push(null);
        continue;
      }
      rest = keyed[2]!;
    } else if (top?.array) {
      seg = `[${top.idx++}]`;
      isIndex = true;
      rest = line;
    } else {
      // root "{" (or anything unexpected)
      if (line === "{" || line === "[") stack.push({ path: "", array: line === "[", idx: 0 });
      out.push(null);
      continue;
    }
    const path = join(top?.path ?? "", seg, isIndex);
    if (rest === "{" || rest === "[") {
      stack.push({ path, array: rest === "[", idx: 0 });
      out.push(null);
    } else {
      out.push(path); // scalar, or an empty {} / [] leaf
    }
  }
  return out;
}

export function pdfEntityLineKeys(text: string, kind: PdfReviewKind): (string | null)[] {
  return kind === "pdf" ? splitLines(text).map(annotationKey) : templateKeys(text);
}

/* ------------------------------------------------------------------ split ------------------------------------------------------------------ */

function offsetsOf(lines: string[]): number[] {
  const out: number[] = [];
  let acc = 0;
  for (const l of lines) {
    out.push(acc);
    acc += l.length + 1;
  }
  out.push(acc);
  return out;
}

interface Piece {
  oldIdx: number;
  oldLines: string[];
  newIdx: number;
  newLines: string[];
}

/**
 * Splits line hunks so that each one touches exactly one entity. Hunks containing structural / unknown lines or
 * reordered entities are kept whole (correct, just coarser).
 */
export function splitHunksByEntity(hunks: InlineDiffHunk[], beforeText: string, afterText: string, kind: PdfReviewKind, reviewId: string): InlineDiffHunk[] {
  const bKeys = pdfEntityLineKeys(beforeText, kind);
  const aKeys = pdfEntityLineKeys(afterText, kind);
  const afterLines = splitLines(afterText);
  const offsets = offsetsOf(afterLines);
  const total = afterLines.join("\n").length;
  const pieces: Piece[] = [];

  for (const h of hunks) {
    const B = h.oldLines > 0 ? splitLines(h.before) : [];
    const A = h.newLines > 0 ? splitLines(h.after) : [];
    const o0 = h.oldStart - 1;
    const n0 = h.newStart - 1;
    const kb = B.map((_, i) => bKeys[o0 + i] ?? null);
    const ka = A.map((_, j) => aKeys[n0 + j] ?? null);
    const whole = (): Piece => ({ oldIdx: o0, oldLines: B, newIdx: n0, newLines: A });
    if (h.anchor.kind !== "text" || kb.some((k) => k === null) || ka.some((k) => k === null)) {
      pieces.push(whole());
      continue;
    }
    const inA = new Set(ka as string[]);
    const inB = new Set(kb as string[]);
    if (inA.size !== ka.length || inB.size !== kb.length) {
      pieces.push(whole());
      continue;
    }
    const local: Piece[] = [];
    let i = 0;
    let j = 0;
    let ok = true;
    while (i < B.length || j < A.length) {
      const bk = i < B.length ? kb[i]! : null;
      const ak = j < A.length ? ka[j]! : null;
      if (bk !== null && bk === ak) {
        local.push({ oldIdx: o0 + i, oldLines: [B[i]!], newIdx: n0 + j, newLines: [A[j]!] });
        i++;
        j++;
      } else if (bk !== null && !inA.has(bk)) {
        local.push({ oldIdx: o0 + i, oldLines: [B[i]!], newIdx: n0 + j, newLines: [] });
        i++;
      } else if (ak !== null && !inB.has(ak)) {
        local.push({ oldIdx: o0 + i, oldLines: [], newIdx: n0 + j, newLines: [A[j]!] });
        j++;
      } else {
        ok = false; // reordered entities inside one hunk
        break;
      }
    }
    pieces.push(...(ok ? local : [whole()]));
  }

  // Same start: the piece that replaces lines must be reverted before an insertion-only revert at that spot
  // (`applyHunkDecisions` sorts by newStart descending with a stable sort).
  pieces.sort((x, y) => x.newIdx - y.newIdx || y.newLines.length - x.newLines.length);
  return pieces.map((p, index) => {
    const from = Math.min(offsets[p.newIdx] ?? total, total);
    const to = p.newLines.length ? Math.min(offsets[p.newIdx + p.newLines.length - 1]! + p.newLines[p.newLines.length - 1]!.length, total) : from;
    return {
      id: `${reviewId}:${index}`,
      index,
      anchor: { kind: "text", from, to, lineStart: p.newIdx + 1, lineEnd: p.newLines.length ? p.newIdx + p.newLines.length : p.newIdx + 1 },
      op: p.oldLines.length && p.newLines.length ? "replace" : p.newLines.length ? "insert" : "delete",
      before: p.oldLines.join("\n"),
      after: p.newLines.join("\n"),
      oldStart: p.oldIdx + 1,
      oldLines: p.oldLines.length,
      newStart: p.newIdx + 1,
      newLines: p.newLines.length,
      status: "pending",
    } satisfies InlineDiffHunk;
  });
}

/** Line diff of two canonical PDF contents, split into one hunk per annotation / template field. */
export function pdfReviewHunks(beforeText: string, afterText: string, reviewId: string, kind: PdfReviewKind): InlineDiffHunk[] {
  return splitHunksByEntity(diffLines(beforeText, afterText, reviewId), beforeText, afterText, kind, reviewId);
}
