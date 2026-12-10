/**
 * Per-hunk AI review for *code docs* (Vault-backed, `docVaultApi.decideHunk`).
 *
 * After each decision the vault rewrites the doc to `applyHunkDecisions(afterText, hunks, rejected)` and
 * summarises the review as "partial". Hunk positions stay relative to `afterText`, so the remaining hunks are
 * re-located against the text the vault now holds before they are shown in the editor.
 */
import { applyHunkDecisions, splitLines, type InlineDiffHunk, type ReviewDiffItem } from "@3pace/shared";

const isPendingText = (h: InlineDiffHunk) => h.status === "pending" && h.anchor.kind === "text";

/** Review of this doc that still has pending text hunks (status pending or partial). */
export function selectVaultReview(reviews: readonly ReviewDiffItem[] | undefined, docId: string): ReviewDiffItem | null {
  return (
    reviews?.find(
      (r) => r.docId === docId && (r.status === "pending" || r.status === "partial") && (r.hunks ?? []).some(isPendingText),
    ) ?? null
  );
}

export interface PendingVaultHunks {
  /** text the vault holds for this review: AI text with the already-rejected hunks restored */
  expectedText: string;
  /** pending text hunks, line numbers relative to `expectedText` */
  hunks: InlineDiffHunk[];
}

export function pendingVaultHunks(review: ReviewDiffItem): PendingVaultHunks {
  const hunks = review.hunks ?? [];
  const rejected = hunks.filter((h) => h.status === "rejected" && h.anchor.kind === "text");
  const expectedText = applyHunkDecisions(
    review.afterText,
    hunks,
    rejected.map((h) => h.id),
  );
  const rebased = hunks.filter(isPendingText).map((h) => {
    let shift = 0;
    for (const r of rejected) {
      if (r.newStart >= h.newStart) continue;
      const restored = r.oldLines > 0 ? splitLines(r.before).length : 0;
      shift += restored - r.newLines;
    }
    return shift === 0 ? h : { ...h, newStart: h.newStart + shift };
  });
  return { expectedText, hunks: rebased };
}
