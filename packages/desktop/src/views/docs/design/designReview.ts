/**
 * Before / After model for a design doc's pending AI review; pending hunks are grouped per artboard.
 *  - pending proposal (`review.pendingApply`, the AI wrote nothing): Before = the official live body (or, for an
 *    image whose layers were never materialised, the proposal's base scene), After = live + the pending hunks —
 *    exactly what accepting would write (falls back to the review's After when the body moved on);
 *  - legacy write-first review: Before = the review's beforeText, After = the live body.
 */
import type { InlineDiffHunk, ReviewDiffItem } from "@3pace/shared";
import { applyDesignHunks, hunkNodeIds, isDesignContent, parseScene, topFramesOfHunks, type DesignScene, type FrameHunkGroup } from "@3pace/canvas-core";

export interface DesignReviewModel {
  review: ReviewDiffItem;
  before: DesignScene;
  after: DesignScene;
  pending: InlineDiffHunk[];
  groups: FrameHunkGroup[];
  changedNodeIds: string[];
}

/** The newest review of `docId` that still has pending hunks; null when there is nothing to review. */
export function designReviewModel(reviews: readonly ReviewDiffItem[] | undefined, docId: string, liveContent: string): DesignReviewModel | null {
  const review = (reviews ?? []).find(
    (r) => r.docId === docId && (r.status === "pending" || r.status === "partial") && (r.hunks ?? []).some((h) => h.status === "pending"),
  );
  if (!review) return null;
  const pending = (review.hunks ?? []).filter((h) => h.status === "pending");
  let before: DesignScene;
  let after: DesignScene;
  if (review.pendingApply) {
    const base = isDesignContent(liveContent) ? liveContent : review.beforeText ?? "";
    const applied = applyDesignHunks(base, pending);
    before = parseScene(base).scene;
    after = parseScene(applied.ok ? applied.text : review.afterText ?? "").scene;
  } else {
    before = parseScene(review.beforeText ?? "").scene;
    after = parseScene(liveContent).scene;
  }
  const groups = topFramesOfHunks(pending, before, after);
  const changedNodeIds = [...new Set(pending.flatMap((h) => hunkNodeIds(h)))];
  return { review, before, after, pending, groups, changedNodeIds };
}

/**
 * Scope of an artboard's 「全部接受 / 全部拒绝」: the group's pending hunks plus — transitively — every pending hunk
 * whose entity they reference (bitmap asset, parent node / page, mask or mosaic target). Sent as ONE atomic batch; the
 * server still re-checks completeness, staleness and the dependent attachments, refusing the whole batch otherwise.
 */
export function designBatchScope(model: Pick<DesignReviewModel, "pending">, group: Pick<FrameHunkGroup, "hunkIds">): string[] {
  const entitiesOf = (text: string): Array<Record<string, unknown>> =>
    text.split("\n").flatMap((line) => {
      try {
        const v = JSON.parse(line) as unknown;
        return v && typeof v === "object" ? [v as Record<string, unknown>] : [];
      } catch {
        return [];
      }
    });
  const byEntity = new Map<string, string>();
  for (const h of model.pending) {
    for (const e of [...entitiesOf(h.after), ...entitiesOf(h.before)]) if (typeof e.id === "string" && !byEntity.has(e.id)) byEntity.set(e.id, h.id);
  }
  const scope = new Set(group.hunkIds.filter((id) => model.pending.some((h) => h.id === id)));
  const queue = [...scope];
  while (queue.length) {
    const next = queue.shift();
    const h = model.pending.find((x) => x.id === next);
    for (const e of h ? entitiesOf(h.after) : []) {
      for (const key of ["assetId", "parentId", "maskId", "targetId"]) {
        const dep = typeof e[key] === "string" ? byEntity.get(e[key] as string) : undefined;
        if (dep && !scope.has(dep)) {
          scope.add(dep);
          queue.push(dep);
        }
      }
    }
  }
  return [...scope];
}
