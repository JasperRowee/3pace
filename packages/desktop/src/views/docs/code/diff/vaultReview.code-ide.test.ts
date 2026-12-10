import { applyHunkDecisions, diffLines, splitLines, type InlineDiffHunk, type ReviewDiffItem } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { pendingVaultHunks, selectVaultReview } from "./vaultReview.ts";

/** Track 3 · code docs: keep reviewing after the vault records some decisions (status "partial"). */
const BEFORE = "a\nb\nc\nd\ne\nf\ng\n";
// hunk 0 grows two lines into four, hunk 1 replaces one line, hunk 2 deletes a line
const AFTER = "a\nB1\nB2\nB3\nB4\nc\nd\nE\nf\n";

function review(over: Partial<ReviewDiffItem> = {}): ReviewDiffItem {
  return {
    id: "rv", threadId: "t", docId: "d1", targetTitle: "x", kind: "code", botId: "b", botName: "Bot", summary: "",
    additions: 0, deletions: 0, beforeText: BEFORE, afterText: AFTER, status: "pending", createdAt: 1,
    hunks: diffLines(BEFORE, AFTER, "rv"),
    ...over,
  } as ReviewDiffItem;
}
function decide(r: ReviewDiffItem, statuses: Record<number, InlineDiffHunk["status"]>): ReviewDiffItem {
  return { ...r, status: "partial", hunks: r.hunks!.map((h, i) => (statuses[i] ? { ...h, status: statuses[i]! } : h)) };
}

describe("code-ide vault review selection", () => {
  it("keeps pending and partial reviews that still have pending text hunks", () => {
    const r = review();
    expect(r.hunks!.length).toBeGreaterThanOrEqual(3);
    expect(selectVaultReview([r], "d1")?.id).toBe("rv");
    expect(selectVaultReview([decide(r, { 0: "rejected" })], "d1")?.id).toBe("rv");
    const allDone = decide(r, Object.fromEntries(r.hunks!.map((_, i) => [i, "accepted" as const])));
    expect(selectVaultReview([allDone], "d1")).toBeNull();
    expect(selectVaultReview([{ ...r, status: "accepted" }], "d1")).toBeNull();
    expect(selectVaultReview([r], "other")).toBeNull();
  });

  it("re-locates the remaining hunks against the text the vault now holds", () => {
    const base = review();
    for (const decided of [{ 0: "rejected" }, { 1: "rejected" }, { 0: "rejected", 1: "accepted" }, { 0: "accepted" }] as const) {
      const r = decide(base, decided as Record<number, InlineDiffHunk["status"]>);
      const rejected = r.hunks!.filter((h) => h.status === "rejected").map((h) => h.id);
      const current = applyHunkDecisions(r.afterText, r.hunks!, rejected);
      const res = pendingVaultHunks(r);
      expect(res.expectedText).toBe(current);
      const lines = splitLines(current);
      const pendingIds = r.hunks!.filter((h) => h.status === "pending").map((h) => h.id);
      expect(res.hunks.map((h) => h.id)).toEqual(pendingIds);
      for (const h of res.hunks) {
        if (h.newLines > 0) expect(lines.slice(h.newStart - 1, h.newStart - 1 + h.newLines).join("\n")).toBe(h.after);
      }
      // rejecting every remaining hunk on top of the rebased positions reproduces the vault's final text
      expect(applyHunkDecisions(current, res.hunks, res.hunks.map((h) => h.id))).toBe(applyHunkDecisions(r.afterText, r.hunks!, [...rejected, ...pendingIds]));
    }
  });
});
