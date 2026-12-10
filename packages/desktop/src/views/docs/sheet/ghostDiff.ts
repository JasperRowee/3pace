/**
 * Cell-level ghost diff: pending AI cell hunks (InlineDiffHunk, anchor kind "cells") of this doc + sheet, keyed by
 * "r:c", plus column / connected-region grouping for batch accept / revert (POST /api/reviews/:id/hunks-batch).
 */
import { createSheetEngine, isError, parseA1Cell, type InlineDiffHunk, type ReviewDiffItem, type SheetTab } from "@3pace/shared";

export interface GhostCell {
  reviewId: string;
  hunkId: string;
  sheetId: string;
  r: number;
  c: number;
  before: string;
  after: string;
  botName: string;
}

export function ghostCellsFor(reviews: readonly ReviewDiffItem[] | undefined, docId: string, sheetId: string): Map<string, GhostCell> {
  const out = new Map<string, GhostCell>();
  for (const rv of reviews ?? []) {
    if (rv.docId !== docId || rv.kind !== "sheet" || (rv.status !== "pending" && rv.status !== "partial")) continue;
    for (const h of (rv.hunks ?? []) as InlineDiffHunk[]) {
      if (h.status !== "pending" || h.anchor.kind !== "cells" || h.anchor.sheetId !== sheetId) continue;
      const cell = parseA1Cell(h.anchor.range);
      if (!cell) continue;
      out.set(`${cell.row}:${cell.col}`, {
        reviewId: rv.id,
        hunkId: h.id,
        sheetId,
        r: cell.row,
        c: cell.col,
        before: h.before,
        after: h.after,
        botName: rv.botName ?? "AI",
      });
    }
  }
  return out;
}

/** Hunk ids of the same review in the anchor's column, or in its 4-connected region of changed cells. */
export function hunkIdsForGroup(cells: Map<string, GhostCell>, anchor: GhostCell, by: "column" | "region"): string[] {
  const same = [...cells.values()].filter((g) => g.reviewId === anchor.reviewId);
  if (by === "column") return same.filter((g) => g.c === anchor.c).map((g) => g.hunkId);
  const key = (r: number, c: number) => `${r}:${c}`;
  const pool = new Map(same.map((g) => [key(g.r, g.c), g]));
  const seen = new Set<string>([key(anchor.r, anchor.c)]);
  const queue = [anchor];
  const out: string[] = [];
  while (queue.length) {
    const g = queue.shift()!;
    out.push(g.hunkId);
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const k = key(g.r + dr, g.c + dc);
      const n = pool.get(k);
      if (n && !seen.has(k)) {
        seen.add(k);
        queue.push(n);
      }
    }
  }
  return out;
}

/**
 * What the ghost's target cell showed BEFORE the AI change: the old raw is put back into the target cell of an
 * isolated copy of the workbook and that cell is evaluated there — so a formula that would reference its own cell
 * (directly or through cells depending on it) is #CIRCULAR!, exactly as the reverted sheet would show it.
 * The live workbook is never touched.
 */
export function ghostBeforeDisplay(sheets: readonly SheetTab[], g: Pick<GhostCell, "sheetId" | "r" | "c" | "before">): string {
  if (!g.before.startsWith("=")) return g.before;
  const engine = createSheetEngine(structuredClone(sheets as SheetTab[]));
  engine.setCell(g.sheetId, g.r, g.c, g.before);
  const v = engine.getValue(g.sheetId, g.r, g.c);
  return isError(v) ? v.code : v === null ? "" : String(v);
}
