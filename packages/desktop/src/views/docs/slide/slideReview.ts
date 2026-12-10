/**
 * Before / After model for a slide doc's pending AI proposal (`review.pendingApply`: the AI wrote nothing). Before =
 * the official deck, After = live + the pending hunks (exactly what accepting would write; falls back to the
 * proposal's After when the body moved on). Pending hunks are grouped per slide; a slide's 「全部接受」 scope pulls in
 * every pending hunk it depends on (same page / slide line, parent / asset / mask / target references).
 */
import type { InlineDiffHunk, ReviewDiffItem } from "@3pace/shared";
import { applySlideHunks, deckEntityKey, hunkSlideIds, isSlideContent, parseDeck, slideOrder, type SlideDeck } from "@3pace/canvas-core";

export interface SlideHunkGroup {
  /** page id; null = deck settings / assets */
  slideId: string | null;
  hunkIds: string[];
}

export interface SlideReviewModel {
  review: ReviewDiffItem;
  before: SlideDeck;
  after: SlideDeck;
  pending: InlineDiffHunk[];
  groups: SlideHunkGroup[];
}

export function slideReviewModel(reviews: readonly ReviewDiffItem[] | undefined, docId: string, liveContent: string): SlideReviewModel | null {
  const review = (reviews ?? []).find(
    (r) => r.docId === docId && (r.status === "pending" || r.status === "partial") && (r.hunks ?? []).some((h) => h.status === "pending") && isSlideContent(r.afterText ?? ""),
  );
  if (!review) return null;
  const pending = (review.hunks ?? []).filter((h) => h.status === "pending");
  let beforeText: string;
  let afterText: string;
  if (review.pendingApply) {
    beforeText = isSlideContent(liveContent) ? liveContent : review.beforeText ?? "";
    const applied = applySlideHunks(beforeText, pending);
    afterText = applied.ok ? applied.text : review.afterText ?? "";
  } else {
    beforeText = review.beforeText ?? "";
    afterText = liveContent;
  }
  const before = parseDeck(beforeText).deck;
  const after = parseDeck(afterText).deck;
  return { review, before, after, pending, groups: groupHunksBySlide(pending, before, after) };
}

/** One group per slide in After order (removed slides last), then deck-level hunks. */
export function groupHunksBySlide(pending: readonly InlineDiffHunk[], before: SlideDeck, after: SlideDeck): SlideHunkGroup[] {
  const groups = new Map<string | null, SlideHunkGroup>();
  for (const h of pending) {
    const ids = hunkSlideIds(h, before, after);
    for (const id of ids.length ? ids : [null]) {
      let g = groups.get(id);
      if (!g) groups.set(id, (g = { slideId: id, hunkIds: [] }));
      if (!g.hunkIds.includes(h.id)) g.hunkIds.push(h.id);
    }
  }
  const order = [...slideOrder(after), ...slideOrder(before)];
  const rank = (id: string | null) => (id === null ? Number.MAX_SAFE_INTEGER : order.indexOf(id) < 0 ? Number.MAX_SAFE_INTEGER - 1 : order.indexOf(id));
  return [...groups.values()].sort((a, b) => rank(a.slideId) - rank(b.slideId));
}

function entities(text: string): Array<{ key: string; refs: string[] }> {
  const out: Array<{ key: string; refs: string[] }> = [];
  for (const line of (text ?? "").split("\n")) {
    const key = deckEntityKey(line);
    if (!key) continue;
    let refs: string[] = [];
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      refs = ["parentId", "assetId", "maskId", "targetId"].map((k) => o[k]).filter((v): v is string => typeof v === "string");
    } catch {
      /* not JSON */
    }
    out.push({ key, refs });
  }
  return out;
}

/** The group's hunks + (transitively) every pending hunk whose entity they reference or share. */
export function slideBatchScope(model: Pick<SlideReviewModel, "pending">, group: Pick<SlideHunkGroup, "hunkIds">): string[] {
  const idOf = (key: string) => key.slice(key.indexOf(":") + 1);
  const byId = new Map<string, string[]>();
  for (const h of model.pending) {
    for (const e of [...entities(h.after), ...entities(h.before)]) {
      const id = idOf(e.key);
      const list = byId.get(id) ?? [];
      if (!list.includes(h.id)) list.push(h.id);
      byId.set(id, list);
    }
  }
  const scope = new Set(group.hunkIds.filter((id) => model.pending.some((h) => h.id === id)));
  const queue = [...scope];
  while (queue.length) {
    const h = model.pending.find((x) => x.id === queue.shift());
    if (!h) continue;
    for (const e of [...entities(h.after), ...entities(h.before)]) {
      for (const dep of [idOf(e.key), ...e.refs]) {
        for (const other of byId.get(dep) ?? []) {
          if (!scope.has(other)) {
            scope.add(other);
            queue.push(other);
          }
        }
      }
    }
  }
  return [...scope];
}
