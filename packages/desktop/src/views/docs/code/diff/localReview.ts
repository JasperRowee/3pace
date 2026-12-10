/**
 * Per-hunk review for AI edits to *local* files. Decisions are resolved by ONE atomic server call
 * (`POST /api/reviews/:id/resolve-local`): in a single transaction the server checks the path boundary, compares the
 * disk with the review's afterText (and the hash of the disk the client opened), merges the hunk decisions, writes
 * (temp + rename) and settles the review. A drifted disk is never overwritten and the review stays pending.
 * The client only refuses up front when the tab carries unsaved manual edits.
 */
import { diffLines, type InlineDiffHunk, type ReviewDiffItem } from "@3pace/shared";

const normalize = (s: string) => s.replace(/\r\n/g, "\n");

export function reviewHunks(review: ReviewDiffItem): InlineDiffHunk[] {
  return review.hunks?.length ? review.hunks : diffLines(review.beforeText, review.afterText, review.id);
}

/** Pending review that targets exactly this absolute path (no suffix / title heuristics). */
export function findLocalReview(reviews: readonly ReviewDiffItem[], absolutePath: string): ReviewDiffItem | undefined {
  return reviews.find((r) => r.status === "pending" && r.localFilePath === absolutePath);
}

export type LocalReviewGate = { ok: true } | { ok: false; reason: "stale" | "dirty" };

export function checkLocalReviewWritable(input: { review: ReviewDiffItem; diskText: string; tabDirty: boolean }): LocalReviewGate {
  if (input.tabDirty) return { ok: false, reason: "dirty" };
  if (normalize(input.diskText) !== normalize(input.review.afterText)) return { ok: false, reason: "stale" };
  return { ok: true };
}

export type ResolveLocalResponse =
  | { ok: true; decision: "accepted" | "reverted"; text: string }
  | { ok: false; code: string };

export interface LocalReviewApi {
  /** atomic server resolve (compare-and-write); `expectedSha256` = hash of the disk text the client opened */
  resolveLocal: (reviewId: string, rejectHunkIds: string[], expectedSha256?: string) => Promise<ResolveLocalResponse>;
}

export type CommitLocalReviewResult =
  | { ok: true; text: string; decision: "accepted" | "reverted" }
  | { ok: false; reason: "stale" | "dirty" | "write_failed" };

const failure = (code: string): { ok: false; reason: "stale" | "write_failed" } => ({
  ok: false,
  reason: code === "DIFF_STALE" ? "stale" : "write_failed",
});

export async function commitLocalReview(input: {
  review: ReviewDiffItem;
  hunks: InlineDiffHunk[];
  rejectIds: Iterable<string>;
  tabDirty: boolean;
  expectedSha256?: string;
  api: LocalReviewApi;
}): Promise<CommitLocalReviewResult> {
  if (input.tabDirty) return { ok: false, reason: "dirty" };
  const known = new Set(input.hunks.map((h) => h.id));
  const reject = [...new Set(input.rejectIds)].filter((id) => known.has(id));
  const res = await input.api.resolveLocal(input.review.id, reject, input.expectedSha256);
  if (!res.ok) return failure(res.code);
  return { ok: true, text: normalize(res.text), decision: res.decision };
}

export type ResolveWholeResult = { ok: true; decision: "accepted" | "reverted" } | { ok: false; reason: "stale" | "dirty" | "write_failed" };

/**
 * Banner actions. 「全部回滚」 = reject every hunk through the same atomic server call (refused there when the disk
 * moved on; refused here with unsaved tab edits). 「全部接受」 never writes (the AI text is already on disk) — it
 * only closes the review.
 */
export async function resolveWholeLocalReview(input: {
  review: ReviewDiffItem;
  decision: "accepted" | "reverted";
  tabDirty: boolean;
  expectedSha256?: string;
  api: LocalReviewApi;
}): Promise<ResolveWholeResult> {
  const { review, decision, api } = input;
  if (decision === "reverted" && input.tabDirty) return { ok: false, reason: "dirty" };
  const reject = decision === "reverted" ? reviewHunks(review).map((h) => h.id) : [];
  const res = await api.resolveLocal(review.id, reject, input.expectedSha256);
  if (!res.ok) return failure(res.code);
  return { ok: true, decision: res.decision };
}

/**
 * Tab state after a banner resolve. 「全部接受」 only settles the review — the AI text is already on disk — so the
 * editor buffer (possibly carrying unsaved manual edits) is kept and only the saved baseline moves to the disk
 * text; those edits stay dirty until ⌘S. 「全部回滚」 is gated on a clean buffer, so the buffer follows the disk.
 */
export function tabAfterWholeResolve(input: {
  decision: "accepted" | "reverted";
  bufferText: string;
  diskText: string;
}): { content: string; originalContent: string } {
  return input.decision === "accepted"
    ? { content: input.bufferText, originalContent: input.diskText }
    : { content: input.diskText, originalContent: input.diskText };
}

/** sha256 hex of the text (the server compares it with the raw disk bytes). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
