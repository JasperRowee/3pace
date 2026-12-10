/**
 * Track 8 · one write gate for media projects, shared by the generic doc routes, the cut / AI routes and the
 * per-hunk proposal decisions:
 *   1. doc ACL of the request identity (`evaluateDocAccess`, write);
 *   2. the project content policy (`allowMemberDocEdit`) for every bot (even the owner's own) and every member —
 *      including a member acting on their OWN desktop / paired device (`isLocal` on their node). Only the PROJECT
 *      OWNER acting directly (this node owns the project, no bot) is the policy author and is not restricted by it.
 * `mediaWriteDenial` is a pure check on a snapshot, so callers run it before any side effect AND again on the
 * mutate draft (same synchronous turn as the write). Denials become an ActionCard + needsYou (never a silent 403).
 */
import type { AppBootstrapSnapshot, DocItem, Project } from "@3pace/shared";
import { resolveSafeBot } from "../crud-studio.ts";
import type { ThreePaceStore } from "../db.ts";
import { checkProjectContentPolicy, createActionCardAndNeedsYou, normalizeNodeId } from "../permissions.ts";
import { evaluateDocAccess, isDocOwner, requestDocApproval, type ApprovalRequired, type VaultActor } from "./doc-access.ts";

export interface MediaWriteDenial {
  reason: string;
  /** set when the project content policy (not the doc ACL) refused */
  projectId?: string;
}

export function mediaWriteDenial(snap: AppBootstrapSnapshot, doc: DocItem, actor: VaultActor): MediaWriteDenial | null {
  const access = evaluateDocAccess(snap, doc, actor, "write");
  if (!access.allowed) return { reason: access.reason };
  const project = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : undefined;
  if (project && !(actor.isLocal && !actor.botId && ownsProjectLocally(snap, project))) {
    const bot = actor.botId ? (snap.bots.find((b) => b.id === actor.botId) ?? null) : null;
    const pp = checkProjectContentPolicy({ project, actorUserId: actor.isLocal ? snap.me.id : actor.id, bot, action: "doc_edit" });
    if (!pp.allowed) return { reason: pp.reason, projectId: project.id };
  }
  return null;
}

/** This node owns the project (created here, or its owner node id is this node's). */
function ownsProjectLocally(snap: AppBootstrapSnapshot, project: Project): boolean {
  const owner = normalizeNodeId(project.ownerNodeId ?? "");
  if (!owner || project.ownerNodeId === "me" || project.ownerNodeId === snap.me.id) return true;
  const mine = normalizeNodeId(snap.me.irohNodeId ?? "");
  return Boolean(mine) && owner === mine;
}

/**
 * Management of a media project (share / transfer owner / delete): only its owner acting directly. A bot never
 * re-shares, gives away or deletes a project on its own; a granted member (even with write) cannot either.
 */
export function mediaManageDenial(snap: AppBootstrapSnapshot, doc: DocItem, actor: VaultActor, what: string): MediaWriteDenial | null {
  if (actor.untrusted) return { reason: `未配对的请求无权${what}《${doc.title}》。` };
  if (actor.botId) {
    const name = snap.bots.find((b) => b.id === actor.botId)?.name ?? actor.botId;
    return { reason: `${name} 请求${what}《${doc.title}》，需要你确认。` };
  }
  if (!isDocOwner(snap, doc, actor)) return { reason: `只有《${doc.title}》的所有者可以${what}。` };
  return null;
}

/** ActionCard + needsYou for a media write / manage denial (project policy → project override card). */
export function requestMediaApproval(store: ThreePaceStore, doc: DocItem, actor: VaultActor, denial: MediaWriteDenial): ApprovalRequired {
  if (!denial.projectId) return requestDocApproval(store, doc, actor, "write", denial.reason);
  const created = store.mutate("media_policy_needs_approval", (snap, helpers) => {
    const bot = actor.botId ? (snap.bots.find((b) => b.id === actor.botId) ?? resolveSafeBot(snap, null)) : resolveSafeBot(snap, null);
    const threadId = snap.threads.find((t) => t.id === bot.dmThreadId)?.id ?? snap.threads[0]?.id ?? bot.dmThreadId;
    const callerUserId = actor.isLocal ? snap.me.id : actor.id;
    return createActionCardAndNeedsYou(snap, helpers, {
      threadId,
      bot,
      kind: "permission_confirm",
      surface: "file_share",
      targetName: doc.title,
      actionSummary: denial.reason,
      pendingOp: {
        kind: "project_policy_override",
        docId: doc.id,
        projectId: denial.projectId!,
        botId: bot.id,
        callerUserId,
        blockedCode: "PROJECT_CONTENT_POLICY",
        blockedProjectAction: "doc_edit",
        summary: denial.reason,
      },
    });
  });
  return {
    ok: false,
    status: "confirmation_required",
    code: "FORBIDDEN_NEEDS_APPROVAL",
    message: denial.reason,
    error: denial.reason,
    actionCard: created.card,
    needsYou: created.needsYou,
  };
}
