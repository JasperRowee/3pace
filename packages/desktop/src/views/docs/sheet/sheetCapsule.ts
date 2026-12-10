/**
 * Range selection → Track 0 EditorSelectionCapsule. The excerpt (headers, column types, formula dependencies, values)
 * is only a preview: the server recomputes it from its own copy and stamps the head version and readers.
 */
import {
  EDITOR_CAPSULE_EXCERPT_MAX,
  formatA1Range,
  quoteSheetName,
  renderRangeSummary,
  summarizeRange,
  type EditorSelectionCapsule,
  type SheetTab,
} from "@3pace/shared";
import type { CellRect } from "./geometry.ts";

export function buildSheetCapsule(input: {
  docId: string;
  docTitle: string;
  sheets: SheetTab[];
  sheetId: string;
  range: CellRect;
  headVersionId: string | null;
}): EditorSelectionCapsule {
  const tab = input.sheets.find((t) => t.id === input.sheetId);
  const a1 = formatA1Range({ sheet: null, ...input.range });
  const label = `${quoteSheetName(tab?.title ?? "Sheet1")}!${a1}`;
  const summary = tab ? summarizeRange(input.sheets, tab.id, a1) : null;
  return {
    v: 1,
    editorKind: "sheet",
    source: "doc",
    targetId: input.docId,
    title: input.docTitle,
    baseVersionId: input.headVersionId,
    anchor: { kind: "cells", sheetId: input.sheetId, range: a1 },
    excerpt: summary ? renderRangeSummary(summary, EDITOR_CAPSULE_EXCERPT_MAX) : "",
    label,
  };
}
