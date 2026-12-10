/**
 * Track 4 · the ONE server path for deciding board AI proposals. Every entry — the board route
 * (`/api/docs/:docId/board/reviews/:reviewId`), the generic whole-review resolve (`/api/reviews/:id/resolve`) and
 * the shared per-hunk route (`/api/reviews/:id/hunks/:hunkId`) — calls `decideBoardReviewChecked` with the
 * request's server-resolved actor. At commit time it re-checks, in this order:
 *   identity (unpaired → 401) → doc write ACL incl. bot limits (approval card) → project content policy
 *   (PROJECT_CONTENT_POLICY card) → explicit scope → element base versions of the accepted hunks.
 * A refusal or a stale base writes nothing: body, delete records, head version and hunk statuses stay as they were.
 */
import { boardNodesToElements, type BoardNode, type DocItem, type Project, type ReviewDiffItem } from "@3pace/shared";
import { resolveSafeBot } from "../crud-studio.ts";
import type { ThreePaceStore } from "../db.ts";
import { checkProjectContentPolicy, createActionCardAndNeedsYou } from "../permissions.ts";
import { decideBoardReview } from "../tool-doc-ops.ts";
import { evaluateDocAccess, requestDocApproval, type VaultActor } from "./doc-access.ts";

export type BoardDecisionScope = "all" | readonly string[];
export interface BoardDecisionOutcome {
  status: number;
  payload: Record<string, unknown> & { ok: boolean };
  /** the board after a successful decision (for P2P push / doc events) */
  doc?: DocItem;
  review?: ReviewDiffItem;
}

/** Thrown inside the store transaction to abort it (the draft is discarded: zero writes). */
class BoardDecisionAbort extends Error {
  constructor(readonly outcome: BoardDecisionOutcome) {
    super(String(outcome.payload.code ?? "ABORT"));
  }
}

/**
 * The generic `/api/reviews/:id/resolve` body for a board proposal must say what to do: desktop sends
 * `{ decision, status, action }`, mobile `{ action }`. Every field that is present must be a known value and they
 * must agree; nothing given (`{}`), an unknown value or a contradiction is a 400 — never an implicit accept.
 * Optional `hunkIds` narrows the scope and must then be a non-empty string list.
 */
export function parseGenericBoardDecision(
  body: Record<string, unknown>,
): { ok: true; decision: "accept" | "reject"; scope: BoardDecisionScope } | { ok: false; error: string } {
  const vocab: Record<"action" | "decision" | "status", Record<string, "accept" | "reject">> = {
    action: { accept: "accept", revert: "reject", reject: "reject" },
    decision: { accept: "accept", accepted: "accept", reject: "reject", rejected: "reject", reverted: "reject" },
    status: { accepted: "accept", rejected: "reject", reverted: "reject" },
  };
  const seen = new Set<"accept" | "reject">();
  for (const field of ["action", "decision", "status"] as const) {
    const raw = body[field];
    if (raw === undefined || raw === null) continue;
    const mapped = typeof raw === "string" ? vocab[field][raw] : undefined;
    if (!mapped) return { ok: false, error: `无法识别的 ${field}：${JSON.stringify(raw).slice(0, 40)}` };
    seen.add(mapped);
  }
  if (seen.size === 0) return { ok: false, error: "缺少明确的裁决（action / decision / status）" };
  if (seen.size > 1) return { ok: false, error: "裁决字段互相矛盾" };
  const decision = [...seen][0]!;
  if (body.hunkIds === undefined || body.hunkIds === null) return { ok: true, decision, scope: "all" };
  const ids = body.hunkIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 5000 || !ids.every((x) => typeof x === "string" && x.length > 0 && x.length <= 200)) {
    return { ok: false, error: "hunkIds 必须是非空字符串数组" };
  }
  return { ok: true, decision, scope: [...new Set(ids as string[])] };
}

export function isBoardReview(store: ThreePaceStore, reviewId: string): boolean {
  return store.getSnapshotReadOnly().reviewDiffs.some((r) => r.id === reviewId && r.kind === "board");
}

function projectPolicyCard(store: ThreePaceStore, doc: DocItem, project: Project, actor: VaultActor, review: ReviewDiffItem, reason: string): BoardDecisionOutcome {
  const created = store.mutate("board_policy_card", (snap, helpers) => {
    const bot = resolveSafeBot(snap, actor.botId ?? review.botId ?? null);
    const threadId = snap.threads.find((t) => t.id === bot.dmThreadId)?.id ?? snap.threads[0]?.id ?? bot.dmThreadId;
    return createActionCardAndNeedsYou(snap, helpers, {
      threadId,
      bot,
      kind: "permission_confirm",
      surface: "file_share",
      targetName: doc.title,
      actionSummary: reason,
      pendingOp: {
        kind: "project_policy_override",
        projectId: project.id,
        callerUserId: actor.id,
        botId: bot.id,
        blockedCode: "PROJECT_CONTENT_POLICY",
        blockedProjectAction: "doc_edit",
        summary: reason,
      },
    });
  });
  return {
    status: 200,
    payload: { ok: false, status: "confirmation_required", code: "PROJECT_CONTENT_POLICY", reason, error: reason, actionCard: created.card, needsYou: created.needsYou },
  };
}

export function decideBoardReviewChecked(
  store: ThreePaceStore,
  actor: VaultActor,
  input: { reviewId: string; docId?: string; decision: "accept" | "reject"; scope: BoardDecisionScope },
): BoardDecisionOutcome {
  if (actor.untrusted) return { status: 401, payload: { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能处理白板提案" } };
  const snapRO = store.getSnapshotReadOnly();
  const review = snapRO.reviewDiffs.find((r) => r.id === input.reviewId);
  if (!review || review.kind !== "board") return { status: 404, payload: { ok: false, code: "REVIEW_NOT_FOUND", error: `Board review not found: ${input.reviewId}` } };
  const docId = review.docId ?? "";
  if (input.docId !== undefined && input.docId !== docId) return { status: 400, payload: { ok: false, code: "BAD_REQUEST", error: "评审不属于该白板" } };
  const doc = snapRO.docs.find((d) => d.id === docId);
  if (!doc || doc.kind !== "board") return { status: 404, payload: { ok: false, code: "DOC_NOT_FOUND", error: `Board not found: ${docId}` } };

  /** ACL + project policy against a given snapshot (run before AND inside the commit) */
  const refusal = (snap: typeof snapRO, d: DocItem): { kind: "acl" | "policy"; reason: string; project?: Project } | null => {
    const access = evaluateDocAccess(snap, d, actor, "write");
    if (!access.allowed) return { kind: "acl", reason: access.reason };
    const project = d.projectId ? snap.projects.find((p) => p.id === d.projectId) : undefined;
    if (project) {
      const bot = actor.botId ? snap.bots.find((b) => b.id === actor.botId) ?? null : null;
      const pp = checkProjectContentPolicy({ project, actorUserId: actor.id, bot, action: "doc_edit" });
      if (!pp.allowed) return { kind: "policy", reason: pp.reason, project };
    }
    return null;
  };
  const toOutcome = (r: NonNullable<ReturnType<typeof refusal>>): BoardDecisionOutcome =>
    r.kind === "acl"
      ? { status: 200, payload: { ...requestDocApproval(store, doc, actor, "write", r.reason) } }
      : projectPolicyCard(store, doc, r.project!, actor, review, r.reason);

  const pre = refusal(snapRO, doc);
  if (pre) return toOutcome(pre);

  try {
    const decided = store.mutate(input.decision === "accept" ? "board_review_accept" : "board_review_reject", (snap, helpers) => {
      const d = snap.docs.find((x) => x.id === docId);
      if (!d) throw new BoardDecisionAbort({ status: 404, payload: { ok: false, code: "DOC_NOT_FOUND", error: `Board not found: ${docId}` } });
      const late = refusal(snap, d);
      if (late) throw new BoardDecisionAbort({ status: 409, payload: { ok: false, code: "DIFF_STALE", error: late.reason } });
      const out = decideBoardReview(snap, helpers, {
        docId,
        reviewId: input.reviewId,
        decision: input.decision,
        scope: input.scope,
        actorId: actor.id,
        // trusted history: the version checkpointed right before the proposal (its live scene at proposal time)
        baseSceneOf: (r) => {
          const v = r.baseVersionId ? store.vault?.getVersion(docId, r.baseVersionId) : null;
          return v ? boardNodesToElements((v.body as { boardNodes?: BoardNode[] }).boardNodes ?? []) : null;
        },
      });
      if (!out.ok) throw new BoardDecisionAbort({ status: out.status, payload: { ok: false, code: out.code, error: out.message, message: out.message } });
      // an accepted hunk whose live target moved after the proposal: nothing of this decision is written
      if (input.decision === "accept" && out.stale.length > 0) {
        const message = "白板在 AI 提案之后已被修改，提案已过期，未写入任何改动（可拒绝该提案或让 AI 重新生成）";
        throw new BoardDecisionAbort({ status: 409, payload: { ok: false, code: "DIFF_STALE", error: message, message, stale: out.stale } });
      }
      return { review: structuredClone(out.review), doc: structuredClone(out.doc), applied: out.applied, stale: out.stale };
    });
    return {
      status: 200,
      payload: { ok: true, review: decided.review, applied: decided.applied, stale: decided.stale },
      doc: decided.doc,
      review: decided.review,
    };
  } catch (err) {
    if (err instanceof BoardDecisionAbort) return err.outcome;
    throw err;
  }
}
