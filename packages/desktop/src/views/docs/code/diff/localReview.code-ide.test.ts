import { applyHunkDecisions, diffLines, type ReviewDiffItem } from "@3pace/shared";
import { describe, expect, it, vi } from "vitest";
import { checkLocalReviewWritable, commitLocalReview, findLocalReview, resolveWholeLocalReview, reviewHunks, tabAfterWholeResolve } from "./localReview.ts";

const BEFORE = "a\nb\nc\nd\ne\n";
const AFTER = "a\nB\nc\nd\nE\n";

function review(over: Partial<ReviewDiffItem> = {}): ReviewDiffItem {
  return {
    id: "rv1",
    threadId: "t",
    localFilePath: "/repo/src/x.ts",
    targetTitle: "x.ts",
    kind: "code",
    botId: "b",
    botName: "Bot",
    summary: "s",
    additions: 2,
    deletions: 2,
    beforeText: BEFORE,
    afterText: AFTER,
    status: "pending",
    createdAt: 1,
    ...over,
  };
}

/** Fake of the atomic server endpoint: compare-and-write happens there, the client never writes the file itself. */
function api(disk = AFTER) {
  const state = { disk };
  const resolveLocal = vi.fn(async (_id: string, rejectIds: string[], _sha?: string) => {
    if (rejectIds.length === 0) return { ok: true as const, decision: "accepted" as const, text: AFTER };
    if (state.disk !== AFTER) return { ok: false as const, code: "DIFF_STALE" };
    const r = review();
    const hunks = reviewHunks(r);
    const all = hunks.every((h) => rejectIds.includes(h.id));
    const text = all ? BEFORE : applyHunkDecisions(AFTER, hunks, rejectIds);
    state.disk = text;
    return { ok: true as const, decision: all ? ("reverted" as const) : ("accepted" as const), text };
  });
  return { resolveLocal, state };
}

describe("code-ide local file per-hunk review", () => {
  it("uses server hunks when present, otherwise recomputes with diffLines", () => {
    const hunks = reviewHunks(review());
    expect(hunks).toEqual(diffLines(BEFORE, AFTER, "rv1"));
    expect(hunks).toHaveLength(2);
    const custom = [{ ...hunks[0]!, id: "rv1:custom" }];
    expect(reviewHunks(review({ hunks: custom }))).toBe(custom);
  });

  it("matches only the exact absolute path of a pending review", () => {
    const list = [
      review({ id: "other", localFilePath: "/elsewhere/src/x.ts" }),
      review({ id: "done", status: "accepted" }),
      review({ id: "hit" }),
    ];
    expect(findLocalReview(list, "/repo/src/x.ts")?.id).toBe("hit");
    expect(findLocalReview(list, "/repo/src/y.ts")).toBeUndefined();
  });

  it("refuses to write when the disk drifted from afterText or the tab is dirty", () => {
    expect(checkLocalReviewWritable({ review: review(), diskText: AFTER.replace(/\n/g, "\r\n"), tabDirty: false })).toEqual({ ok: true });
    expect(checkLocalReviewWritable({ review: review(), diskText: "changed", tabDirty: false })).toEqual({ ok: false, reason: "stale" });
    expect(checkLocalReviewWritable({ review: review(), diskText: AFTER, tabDirty: true })).toEqual({ ok: false, reason: "dirty" });
  });

  it("mixed decisions go through ONE atomic server call (reject ids + the disk hash the client saw); the client never writes", async () => {
    const r = review();
    const hunks = reviewHunks(r);
    const a = api();
    const res = await commitLocalReview({ review: r, hunks, rejectIds: [hunks[1]!.id], tabDirty: false, expectedSha256: "f".repeat(64), api: a });
    const expected = applyHunkDecisions(AFTER, hunks, [hunks[1]!.id]);
    expect(res).toEqual({ ok: true, text: expected, decision: "accepted" });
    expect(a.resolveLocal).toHaveBeenCalledTimes(1);
    expect(a.resolveLocal).toHaveBeenCalledWith("rv1", [hunks[1]!.id], "f".repeat(64));
    expect(a.state.disk).toBe(expected);
  });

  it("all accepted settles without a write; all rejected reverts on the server", async () => {
    const r = review();
    const hunks = reviewHunks(r);
    const a = api();
    expect(await commitLocalReview({ review: r, hunks, rejectIds: [], tabDirty: false, api: a })).toEqual({ ok: true, text: AFTER, decision: "accepted" });
    const b = api();
    expect(await commitLocalReview({ review: r, hunks, rejectIds: hunks.map((h) => h.id), tabDirty: false, api: b })).toEqual({ ok: true, text: BEFORE, decision: "reverted" });
  });

  it("server reports a stale disk → stale, nothing written; dirty tab → the server is never called", async () => {
    const r = review();
    const hunks = reviewHunks(r);
    const stale = api("someone else edited");
    expect(await commitLocalReview({ review: r, hunks, rejectIds: [hunks[0]!.id], tabDirty: false, api: stale })).toEqual({ ok: false, reason: "stale" });
    expect(stale.state.disk).toBe("someone else edited");
    const dirty = api();
    expect(await commitLocalReview({ review: r, hunks, rejectIds: [], tabDirty: true, api: dirty })).toEqual({ ok: false, reason: "dirty" });
    expect(dirty.resolveLocal).not.toHaveBeenCalled();
  });

  it("any other server failure is write_failed and never reported as resolved", async () => {
    const r = review();
    const hunks = reviewHunks(r);
    const resolveLocal = vi.fn(async () => ({ ok: false as const, code: "FORBIDDEN_PATH" }));
    expect(await commitLocalReview({ review: r, hunks, rejectIds: [hunks[0]!.id], tabDirty: false, api: { resolveLocal } })).toEqual({ ok: false, reason: "write_failed" });
  });
});

describe("resolveWholeLocalReview (banner 全部接受 / 全部回滚)", () => {
  const r = review();
  it("revert = reject every hunk in one atomic server call; a stale disk is refused there", async () => {
    const stale = api("c\n");
    expect(await resolveWholeLocalReview({ review: r, decision: "reverted", tabDirty: false, api: stale })).toEqual({ ok: false, reason: "stale" });
    expect(stale.resolveLocal).toHaveBeenCalledWith("rv1", reviewHunks(r).map((h) => h.id), undefined);
    const clean = api();
    expect(await resolveWholeLocalReview({ review: r, decision: "reverted", tabDirty: false, api: clean })).toEqual({ ok: true, decision: "reverted" });
    expect(clean.state.disk).toBe(BEFORE);
  });
  it("revert refuses with unsaved tab edits without calling the server", async () => {
    const a = api();
    expect(await resolveWholeLocalReview({ review: r, decision: "reverted", tabDirty: true, api: a })).toEqual({ ok: false, reason: "dirty" });
    expect(a.resolveLocal).not.toHaveBeenCalled();
  });
  it("accept never writes and is allowed even when stale (it only closes the review, keeping the disk)", async () => {
    const a = api("c\n");
    expect(await resolveWholeLocalReview({ review: r, decision: "accepted", tabDirty: true, api: a })).toEqual({ ok: true, decision: "accepted" });
    expect(a.resolveLocal).toHaveBeenCalledWith("rv1", [], undefined);
    expect(a.state.disk).toBe("c\n");
  });
});

describe("tabAfterWholeResolve (buffer after 全部接受 / 全部回滚)", () => {
  it("accepted: keeps the editor buffer (unsaved manual edits survive) and only moves the saved baseline to the disk text", () => {
    const next = tabAfterWholeResolve({ decision: "accepted", bufferText: "a\nB\n// mine\n", diskText: "a\nB\n" });
    expect(next).toEqual({ content: "a\nB\n// mine\n", originalContent: "a\nB\n" });
  });
  it("accepted with a clean buffer stays clean", () => {
    expect(tabAfterWholeResolve({ decision: "accepted", bufferText: "x\n", diskText: "x\n" })).toEqual({ content: "x\n", originalContent: "x\n" });
  });
  it("reverted (only reachable with a clean buffer): buffer follows the restored disk text", () => {
    expect(tabAfterWholeResolve({ decision: "reverted", bufferText: "a\nB\n", diskText: "a\nb\n" })).toEqual({ content: "a\nb\n", originalContent: "a\nb\n" });
  });
});
