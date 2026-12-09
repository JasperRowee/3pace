/**
 * Per-hunk accept / reject for AI review diffs ("write first, review after").
 * Accepting or rejecting a hunk first checks that the WHOLE doc still equals "AI result minus the hunks
 * already rejected"; otherwise DIFF_STALE (409) is returned and nothing is written. Rejecting then
 * reverse-applies only that hunk.
 */
import { applyHunkDecisions, splitLines, type DocItem, type InlineDiffHunk, type ReviewDiffItem, type SheetTab } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { serializeSheetSummary } from "../seed-sheets.ts";
import { canonicalDocBody, stableStringify, type DocBody } from "./doc-body.ts";
import { ObjectCorruptError, ObjectNotFoundError } from "./object-store.ts";
import { vaultFailure, type VaultFailure } from "./doc-vault-ops.ts";

export type HunkDecision = "accept" | "reject";

function a1ToRowCol(range: string): { row: number; col: number } | null {
  const m = /^([A-Z]+)(\d+)$/.exec(range.trim().toUpperCase());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]!) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: Number(m[2]) - 1, col: col - 1 };
}

function summarizeStatus(review: ReviewDiffItem): ReviewDiffItem["status"] {
  const hunks = review.hunks ?? [];
  if (hunks.length === 0) return review.status;
  const pending = hunks.some((h) => h.status === "pending");
  const anyRejected = hunks.some((h) => h.status === "rejected");
  const allRejected = hunks.every((h) => h.status === "rejected");
  const allAccepted = hunks.every((h) => h.status === "accepted");
  if (!pending) {
    if (allAccepted) return "accepted";
    if (allRejected) return "reverted";
    return "partial";
  }
  return anyRejected ? "partial" : "pending";
}

class StaleError extends Error {}

/** The review references an after-version that cannot be read: never guess, never write. */
class AfterVersionUnavailableError extends Error {
  constructor(
    readonly code: "VERSION_NOT_FOUND" | "OBJECT_CORRUPT" | "VAULT_UNAVAILABLE",
    message: string,
  ) {
    super(message);
  }
}

type CellAnchor = Extract<InlineDiffHunk["anchor"], { kind: "cells" }>;

function setCell(tab: SheetTab, rc: { row: number; col: number }, raw: string): void {
  while (tab.rows.length <= rc.row) tab.rows.push([]);
  const row = tab.rows[rc.row]!;
  while (row.length <= rc.col) row.push({ raw: "" });
  row[rc.col] = { ...row[rc.col]!, raw };
}

/** Same line normalization the text hunks are computed with (CRLF / trailing newline). */
function normalizeText(text: string): string {
  return splitLines(text ?? "").join("\n");
}

/** Canonical body string of a doc for staleness checks (text normalized like the hunks). */
function comparableBody(body: DocBody): string {
  return stableStringify({ ...body, content: normalizeText(body.content ?? "") });
}

/**
 * The vault's body of the version the AI write produced.
 *  - null only for legacy reviews that never had an after-version (compat fallback below);
 *  - a review that DOES reference one but whose row / object is missing or corrupt throws
 *    AfterVersionUnavailableError — a partial check could approve a stale doc.
 */
function afterVersionBody(store: ThreePaceStore, review: ReviewDiffItem): DocBody | null {
  if (!review.afterVersionId) return null;
  if (!review.docId || !store.vault) {
    throw new AfterVersionUnavailableError("VAULT_UNAVAILABLE", "文档版本库不可用，无法校验 AI 改动是否过期");
  }
  let found: ReturnType<NonNullable<ThreePaceStore["vault"]>["getVersion"]>;
  try {
    found = store.vault.getVersion(review.docId, review.afterVersionId);
  } catch (err) {
    if (err instanceof ObjectCorruptError || err instanceof ObjectNotFoundError) {
      throw new AfterVersionUnavailableError("OBJECT_CORRUPT", `AI 改动后的版本内容已损坏：${err.message}`);
    }
    throw err;
  }
  if (!found) {
    throw new AfterVersionUnavailableError("VERSION_NOT_FOUND", `AI 改动后的版本不存在：${review.afterVersionId}`);
  }
  return found.body;
}

/**
 * Expected FULL body right now: the AI result with every already-rejected hunk reverted exactly the way
 * `decideReviewHunk` writes it. Covers every persisted body field (tabs, titles, widths, formats …).
 */
function expectedBody(after: DocBody, review: ReviewDiffItem, rejected: Set<string>): DocBody {
  const hunks = review.hunks ?? [];
  const body = structuredClone(after);
  if (hunks.every((h) => h.anchor.kind === "text")) {
    body.content = applyHunkDecisions(review.afterText, hunks, [...rejected]);
    return body;
  }
  for (const h of hunks) {
    if (!rejected.has(h.id) || h.anchor.kind !== "cells") continue;
    const anchor = h.anchor as CellAnchor;
    const tab = (body.sheets ?? []).find((t) => t.id === anchor.sheetId);
    const rc = a1ToRowCol(anchor.range);
    if (tab && rc) setCell(tab, rc, h.before);
  }
  if (rejected.size > 0) body.content = serializeSheetSummary(body.sheets ?? []);
  return body;
}

function assertDocMatchesReview(
  store: ThreePaceStore,
  doc: DocItem,
  review: ReviewDiffItem,
  rejectedSoFar: string[],
): void {
  const hunks = review.hunks ?? [];
  const unsupported = hunks.find((h) => h.anchor.kind !== "text" && h.anchor.kind !== "cells");
  if (unsupported) throw new StaleError(`Unsupported hunk anchor: ${unsupported.anchor.kind}`);
  const rejected = new Set(rejectedSoFar);
  const after = afterVersionBody(store, review);
  if (after) {
    if (comparableBody(canonicalDocBody(doc)) !== comparableBody(expectedBody(after, review, rejected))) {
      throw new StaleError("Doc changed after the AI edit");
    }
    return;
  }
  // Legacy review that never recorded an after-version: best effort on what the review itself recorded.
  if (hunks.every((h) => h.anchor.kind === "text")) {
    if (normalizeText(doc.content ?? "") !== applyHunkDecisions(review.afterText, hunks, rejectedSoFar)) {
      throw new StaleError("Doc changed after the AI edit");
    }
    return;
  }
  for (const h of hunks) {
    const anchor = h.anchor as CellAnchor;
    const rc = a1ToRowCol(anchor.range);
    const tab = (doc.sheets ?? []).find((t) => t.id === anchor.sheetId);
    if (!tab || !rc || (tab.rows[rc.row]?.[rc.col]?.raw ?? "") !== (rejected.has(h.id) ? h.before : h.after)) {
      throw new StaleError("Cell changed after the AI edit");
    }
  }
}

export function decideReviewHunk(
  store: ThreePaceStore,
  reviewId: string,
  hunkId: string,
  decision: HunkDecision,
): { ok: true; review: ReviewDiffItem } | VaultFailure {
  if (decision !== "accept" && decision !== "reject") {
    return vaultFailure("BAD_REQUEST", "decision must be 'accept' or 'reject'", 400);
  }
  const snap = store.getSnapshotReadOnly();
  const existing = snap.reviewDiffs.find((r) => r.id === reviewId);
  if (!existing) return vaultFailure("REVIEW_NOT_FOUND", `Review not found: ${reviewId}`, 404);
  if (!existing.hunks?.length) return vaultFailure("BAD_REQUEST", "Review has no per-hunk data", 400);
  const hunk = existing.hunks.find((h) => h.id === hunkId);
  if (!hunk) return vaultFailure("HUNK_NOT_FOUND", `Hunk not found: ${hunkId}`, 404);
  if (hunk.status !== "pending") return { ok: true, review: structuredClone(existing) as ReviewDiffItem };
  if (existing.status === "accepted" || existing.status === "reverted") {
    return vaultFailure("DIFF_STALE", "Review was already resolved as a whole", 409);
  }

  try {
    const review = store.mutate(decision === "reject" ? "review_hunk_reject" : "review_hunk_accept", (draft, helpers) => {
      const r = draft.reviewDiffs.find((x) => x.id === reviewId)!;
      const h = r.hunks!.find((x) => x.id === hunkId)!;
      const doc = r.docId ? draft.docs.find((d) => d.id === r.docId) : undefined;
      if (!doc) throw new StaleError("Target doc no longer exists");
      const rejectedSoFar = r.hunks!.filter((x) => x.status === "rejected").map((x) => x.id);
      // One stale check for accept AND reject: the whole doc must equal "AI result minus hunks already rejected".
      assertDocMatchesReview(store, doc, r, rejectedSoFar);
      if (decision === "reject") {
        if (h.anchor.kind === "text") {
          doc.content = applyHunkDecisions(r.afterText, r.hunks!, [...rejectedSoFar, h.id]);
        } else if (h.anchor.kind === "cells") {
          const tab = (doc.sheets ?? []).find((t) => t.id === (h.anchor as CellAnchor).sheetId)!;
          setCell(tab, a1ToRowCol(h.anchor.range)!, h.before);
          doc.content = serializeSheetSummary(doc.sheets ?? []);
        }
        doc.updatedAt = Date.now();
        helpers.setVersionMeta({ actorKind: "person", actorId: draft.me.id, reviewId: r.id, force: true }, doc.id);
        h.status = "rejected";
      } else {
        h.status = "accepted";
      }
      r.status = summarizeStatus(r);
      return structuredClone(r) as ReviewDiffItem;
    });
    return { ok: true, review };
  } catch (err) {
    if (err instanceof AfterVersionUnavailableError) {
      const status = err.code === "VAULT_UNAVAILABLE" ? 503 : err.code === "VERSION_NOT_FOUND" ? 409 : 500;
      return vaultFailure(err.code, err.message, status);
    }
    if (err instanceof StaleError) {
      const docId = existing.docId ?? "";
      return {
        ...vaultFailure("DIFF_STALE", err.message, 409),
        headVersionId: docId ? store.vault?.getHead(docId)?.versionId ?? null : null,
      } as VaultFailure;
    }
    throw err;
  }
}
