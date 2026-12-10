/**
 * Per-document authorization for Track 0 vault routes (versions, trash, search, per-hunk review).
 * Mirrors the rules crud.patchDoc applies to doc writes, so the vault never becomes a side door:
 *   - local caller: owner, shared-workspace docs (project / group) and explicit write grants may write;
 *     reading follows GET /api/docs (everything already in the local store is readable by its user).
 *   - an authenticated remote identity (e.g. a verified P2P friend): real checkFileAccess.
 * Identity is never taken from request bodies / query strings: HTTP callers are resolved with
 * `resolveRequestActor`, which only trusts the request context.
 * Denials are turned into an ActionCard + needsYou item (never a silent 403).
 */
import type { IncomingMessage } from "node:http";
import { canFileAccessWrite, type AppBootstrapSnapshot, type DocItem, type Project } from "@3pace/shared";
import { resolveSafeBot } from "../crud-studio.ts";
import type { ThreePaceStore } from "../db.ts";
import { checkFileAccess, checkProjectContentPolicy, createActionCardAndNeedsYou, getUserProjectIds, normalizeNodeId } from "../permissions.ts";
import { MCP_SESSION_HEADER, verifyMcpSessionToken } from "../runtime/mcp-session.ts";
import { classifyRequestOrigin, type RemoteAccessConfig, type RequestOrigin } from "../runtime/remote-access.ts";

export type VaultAccessLevel = "read" | "write" | "owner";

export interface VaultActor {
  id: string;
  isLocal: boolean;
  /** Set when the local user acts through one of their bots (verified MCP session). */
  botId?: string;
  /** Where an HTTP request came from (absent for P2P-authenticated identities). */
  origin?: RequestOrigin;
  /** Unpaired LAN / external request: never authorized for vault routes. */
  untrusted?: boolean;
}

export interface VaultAccessDecision {
  allowed: boolean;
  isOwner: boolean;
  reason: string;
}

/**
 * Identity of an HTTP caller, taken only from the request context (never from body / query fields such as
 * `actorUserId`):
 *  - signed MCP session  → the local user acting through that bot (bot constraints apply)
 *  - loopback / pair token → the local user
 *  - anything else (unpaired LAN, proxied) → untrusted; vault routes refuse it with PAIRING_REQUIRED
 */
export function resolveRequestActor(
  snap: AppBootstrapSnapshot,
  req: IncomingMessage,
  url: URL,
  remoteAccess: RemoteAccessConfig,
): VaultActor {
  const myId = snap.me.id || snap.me.irohNodeId || "u_me";
  const origin = classifyRequestOrigin(req, url, remoteAccess);
  const trusted = origin === "loopback" || origin === "paired";
  const session = trusted ? verifyMcpSessionToken(req.headers[MCP_SESSION_HEADER]) : null;
  if (session) return { id: myId, isLocal: true, origin, botId: session.botId };
  if (trusted) return { id: myId, isLocal: true, origin };
  return { id: `untrusted:${origin}`, isLocal: false, origin, untrusted: true };
}

/**
 * Actor for an identity that was ALREADY authenticated by the caller (e.g. the verified sender of a P2P
 * request). Never feed request-supplied ids into this.
 */
export function resolveVaultActor(snap: AppBootstrapSnapshot, raw?: unknown): VaultActor {
  const myId = snap.me.id || snap.me.irohNodeId || "u_me";
  const id = typeof raw === "string" && raw.trim() ? raw.trim() : myId;
  const myNode = normalizeNodeId(snap.me.irohNodeId);
  const isLocal = id === snap.me.id || id === "me" || Boolean(myNode && normalizeNodeId(id) === myNode);
  return { id, isLocal };
}

function isRemoteOwned(snap: AppBootstrapSnapshot, doc: DocItem): boolean {
  const myNode = normalizeNodeId(snap.me.irohNodeId);
  const ownerNode = normalizeNodeId(doc.ownerNodeId ?? "");
  return doc.isRemoteShared === true || (Boolean(ownerNode) && (!myNode || ownerNode !== myNode));
}

export function isDocOwner(snap: AppBootstrapSnapshot, doc: DocItem, actor: VaultActor): boolean {
  const myNode = normalizeNodeId(snap.me.irohNodeId);
  const owner = normalizeNodeId(doc.ownerId);
  const ownerNode = normalizeNodeId(doc.ownerNodeId ?? "");
  if (actor.isLocal) {
    if (isRemoteOwned(snap, doc)) return false;
    return (
      doc.ownerId === actor.id ||
      doc.ownerId === snap.me.id ||
      Boolean(myNode && owner && myNode === owner) ||
      Boolean(myNode && ownerNode && myNode === ownerNode)
    );
  }
  return doc.ownerId === actor.id || (Boolean(ownerNode) && normalizeNodeId(actor.id) === ownerNode);
}

export function evaluateDocAccess(
  snap: AppBootstrapSnapshot,
  doc: DocItem,
  actor: VaultActor,
  level: VaultAccessLevel,
): VaultAccessDecision {
  if (actor.untrusted) return { allowed: false, isOwner: false, reason: "未配对的请求无权访问文档版本库。" };
  const isOwner = isDocOwner(snap, doc, actor);
  if (actor.botId) {
    // A bot acts for the local user but keeps its own limits: never a permanent delete, and writes only
    // when its call policy allows doc / sheet writes.
    const bot = snap.bots.find((b) => b.id === actor.botId);
    const botName = bot?.name ?? actor.botId;
    if (level === "owner") {
      return { allowed: false, isOwner, reason: `${botName} 请求彻底删除《${doc.title}》，需要你确认。` };
    }
    if (bot?.callPolicy?.allowChatAndRead === false) {
      return { allowed: false, isOwner, reason: `${botName} 未被授权读取文档，访问《${doc.title}》需要你确认。` };
    }
    if (level === "write" && bot?.callPolicy?.allowDocAndSheetWrite === false) {
      return { allowed: false, isOwner, reason: `${botName} 未被授权写入文档，恢复《${doc.title}》需要你确认。` };
    }
  }
  if (isOwner) return { allowed: true, isOwner, reason: "Owner access" };
  if (level === "owner") {
    return { allowed: false, isOwner, reason: `只有《${doc.title}》的所有者可以执行此操作（例如彻底删除）。` };
  }
  if (actor.isLocal) {
    if (level === "read") return { allowed: true, isOwner, reason: "Local store visibility" };
    const myNode = normalizeNodeId(snap.me.irohNodeId);
    const selfGrants = (doc.grants ?? []).filter(
      (g) =>
        g.targetKind === "friend" &&
        (g.targetId === snap.me.id || g.targetId === "me" || Boolean(myNode && normalizeNodeId(g.targetId) === myNode)),
    );
    if (selfGrants.some((g) => canFileAccessWrite(g.access))) return { allowed: true, isOwner, reason: "Granted" };
    const readOnlySelf = selfGrants.length > 0;
    const sharedWorkspace =
      !readOnlySelf &&
      doc.visibility === "shared" &&
      (Boolean(doc.projectId && snap.projects.some((p) => p.id === doc.projectId)) ||
        Boolean(doc.groupId && snap.groups.some((g) => g.id === doc.groupId && !g.removedByPeer)));
    if (sharedWorkspace) return { allowed: true, isOwner, reason: "Shared workspace doc" };
    return { allowed: false, isOwner, reason: `《${doc.title}》对你是只读的，写入需要所有者授予编辑权限。` };
  }
  const fa = checkFileAccess({ doc, userId: actor.id, userProjectIds: getUserProjectIds(snap, actor.id), requiredAccess: level });
  return { allowed: fa.allowed, isOwner, reason: fa.reason };
}

/** `boundOperation.tool` of approval cards for the legacy workbench archive import. */
export const LEGACY_ARCHIVE_OPERATION = "legacy_workbench_archive";

/**
 * Real (non-dry-run) legacy archive import creates docs + attachments, so it needs the same doc-write right as
 * the vault write routes: the local user may, a bot only when its call policy allows doc / sheet writes.
 */
export function evaluateArchiveImportAccess(snap: AppBootstrapSnapshot, actor: VaultActor): VaultAccessDecision {
  if (actor.untrusted) return { allowed: false, isOwner: false, reason: "未配对的请求无权导入旧工作台。" };
  if (actor.botId) {
    const bot = snap.bots.find((b) => b.id === actor.botId);
    if (!bot) return { allowed: false, isOwner: false, reason: `Bot ${actor.botId} 不存在，导入旧工作台需要你确认。` };
    if (bot.callPolicy?.allowDocAndSheetWrite === false) {
      return { allowed: false, isOwner: false, reason: `${bot.name} 未被授权写入文档，导入旧工作台（复制附件并新建文档）需要你确认。` };
    }
    return { allowed: true, isOwner: false, reason: "Bot doc write allowed" };
  }
  if (actor.isLocal) return { allowed: true, isOwner: true, reason: "Local user" };
  return { allowed: false, isOwner: false, reason: "只有本机用户可以导入旧工作台。" };
}

export type BotApprovalLookup = "approved" | "denied" | "pending" | "unusable";

/**
 * Checks an approval card a bot presents for `operation`. Only a card issued to the same bot for the same
 * bound operation counts; a spent one-time approval is unusable.
 */
export function lookupBotOperationApproval(
  snap: AppBootstrapSnapshot,
  botId: string,
  cardId: string,
  operation: string,
): BotApprovalLookup {
  for (const msgs of Object.values(snap.messagesByThread)) {
    const card = msgs.find((m) => m.actionCard?.id === cardId)?.actionCard as
      | (NonNullable<(typeof msgs)[number]["actionCard"]> & { consumedAt?: number })
      | undefined;
    if (!card) continue;
    if (card.botId !== botId || card.boundOperation?.tool !== operation) return "unusable";
    if (card.status === "denied") return "denied";
    if (card.status === "pending") return "pending";
    if (card.status === "approved_once") return card.consumedAt ? "unusable" : "approved";
    if (card.status === "approved_session" || card.status === "approved_always") return "approved";
    return "unusable";
  }
  return "unusable";
}

/** Thrown inside an import transaction when the presented approval no longer authorizes the operation. */
export class ApprovalNoLongerValidError extends Error {
  readonly code = "APPROVAL_NO_LONGER_VALID";
  constructor(message = "审批已失效（已被使用、撤销或拒绝），未写入任何内容。") {
    super(message);
  }
}

/**
 * Re-checks and spends an approval on a mutate DRAFT, so the spend commits (or rolls back) together with the
 * operation it authorizes. Throws ApprovalNoLongerValidError when the card stopped being a valid approval
 * between the route's check and the transaction. Session / always approvals are not consumed.
 */
export function spendBotOperationApproval(snap: AppBootstrapSnapshot, botId: string, cardId: string, operation: string): void {
  if (lookupBotOperationApproval(snap, botId, cardId, operation) !== "approved") throw new ApprovalNoLongerValidError();
  for (const msgs of Object.values(snap.messagesByThread)) {
    const card = msgs.find((m) => m.actionCard?.id === cardId)?.actionCard as
      | (NonNullable<(typeof msgs)[number]["actionCard"]> & { consumedAt?: number })
      | undefined;
    if (!card) continue;
    if (card.status === "approved_once") card.consumedAt = Date.now();
    return;
  }
}

/**
 * Intercepts a bot's doc write that its call policy does not allow: ActionCard (bound to `operation`) +
 * needsYou in the bot's own thread. Approving once releases one retry with `approvedCardId`; "always"
 * turns on the bot's doc / sheet write permission through the regular card resolution.
 */
export function requestBotWriteApproval(
  store: ThreePaceStore,
  actor: VaultActor & { botId: string },
  targetName: string,
  reason: string,
  operation: string,
): ApprovalRequired {
  const created = store.mutate("vault_bot_write_needs_approval", (snap, helpers) => {
    const bot = snap.bots.find((b) => b.id === actor.botId) ?? resolveSafeBot(snap, null);
    const threadId = snap.threads.find((t) => t.id === bot.dmThreadId)?.id ?? snap.threads[0]?.id ?? bot.dmThreadId;
    return createActionCardAndNeedsYou(snap, helpers, {
      threadId,
      bot,
      kind: "permission_confirm",
      surface: "file_share",
      targetName,
      actionSummary: reason,
      requesterUserId: snap.me.id,
      boundOperation: { tool: operation, fingerprint: operation },
      pendingOp: {
        kind: "bot_call_override",
        botId: bot.id,
        callerUserId: snap.me.id,
        projectId: null,
        blockedCode: "BOT_CALL_POLICY",
        blockedSurface: "doc_write",
        summary: reason,
      },
    });
  });
  return {
    ok: false,
    status: "confirmation_required",
    code: "FORBIDDEN_NEEDS_APPROVAL",
    message: reason,
    error: reason,
    actionCard: created.card,
    needsYou: created.needsYou,
  };
}

export interface ApprovalRequired {
  ok: false;
  status: "confirmation_required";
  code: "FORBIDDEN_NEEDS_APPROVAL";
  message: string;
  error: string;
  actionCard: unknown;
  needsYou: unknown;
}

/** Records the denied request as an ActionCard + needsYou entry and returns the structured payload. */
export function requestDocApproval(
  store: ThreePaceStore,
  doc: DocItem,
  actor: VaultActor,
  level: VaultAccessLevel,
  reason: string,
): ApprovalRequired {
  const created = store.mutate("vault_access_needs_approval", (snap, helpers) => {
    const bot = resolveSafeBot(snap, null);
    const threadId = snap.threads.find((t) => t.id === bot.dmThreadId)?.id ?? snap.threads[0]?.id ?? bot.dmThreadId;
    const access = level === "read" ? "read" : "write";
    return createActionCardAndNeedsYou(snap, helpers, {
      threadId,
      bot,
      kind: "permission_confirm",
      surface: "file_share",
      targetName: doc.title,
      actionSummary: reason,
      pendingOp: {
        kind: "file_share_grant",
        docId: doc.id,
        targetKind: "friend",
        targetId: actor.id,
        callerUserId: actor.id,
        projectId: doc.projectId ?? null,
        botId: bot.id,
        blockedCode: "FILE_ACCESS_REQUIRED",
        requiredAccess: access,
        access,
        summary: reason,
      },
    });
  });
  return {
    ok: false,
    status: "confirmation_required",
    code: "FORBIDDEN_NEEDS_APPROVAL",
    message: reason,
    error: reason,
    actionCard: created.card,
    needsYou: created.needsYou,
  };
}

/**
 * Project `sheet_write` content policy for a sheet write by `actor` (binds every member, the owner's own bots too).
 * Returns the approval-card response when the project forbids it, else null.
 */
export function projectSheetWriteGate(
  store: ThreePaceStore,
  actor: VaultActor,
  project: Project,
): { status: number; body: Record<string, unknown> } | null {
  const bot = actor.botId ? store.getSnapshotReadOnly().bots.find((b) => b.id === actor.botId) : undefined;
  const decision = checkProjectContentPolicy({ project, actorUserId: actor.id, bot: bot ?? null, action: "sheet_write" });
  if (!decision.allowed) {
    const created = store.mutate("sheet_policy_card", (draft, helpers) => {
      const cardBot = resolveSafeBot(draft, actor.botId ?? null);
      const threadId = draft.threads.find((t) => t.id === cardBot.dmThreadId)?.id ?? draft.threads[0]?.id ?? cardBot.dmThreadId;
      return createActionCardAndNeedsYou(draft, helpers, {
        threadId,
        bot: cardBot,
        kind: "permission_confirm",
        surface: "file_share",
        targetName: project.name,
        actionSummary: decision.reason,
        pendingOp: {
          kind: "project_policy_override",
          projectId: project.id,
          botId: cardBot.id,
          callerUserId: actor.id,
          blockedCode: "PROJECT_CONTENT_POLICY",
          blockedProjectAction: "sheet_write",
          summary: decision.reason,
        },
      });
    });
    return {
      status: 200,
      body: { ok: false, status: "confirmation_required", code: "PROJECT_CONTENT_POLICY", reason: decision.reason, error: decision.reason, actionCard: created.card, needsYou: created.needsYou },
    };
  }
  return null;
}

export type SheetDecisionRefusal = { status: number; body: Record<string, unknown> };

/**
 * The single gate every sheet review decision goes through (single cell, column / region batch, whole review):
 * authenticated caller → doc write ACL (approval card) → project `sheet_write` policy (approval card). Returns the
 * response to send when refused, else null. Nothing is written before it passes.
 */
export function authorizeSheetReviewDecision(store: ThreePaceStore, actor: VaultActor, doc: DocItem): SheetDecisionRefusal | null {
  if (actor.untrusted) {
    const message = "需要手机配对令牌才能审阅表格改动";
    return { status: 401, body: { ok: false, code: "PAIRING_REQUIRED", message, error: message } };
  }
  const snap = store.getSnapshotReadOnly();
  const access = evaluateDocAccess(snap, doc, actor, "write");
  if (!access.allowed) return { status: 200, body: requestDocApproval(store, doc, actor, "write", access.reason) as unknown as Record<string, unknown> };
  const project = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : undefined;
  return project ? projectSheetWriteGate(store, actor, project) : null;
}

/**
 * A bot asked for an owner-only change (sharing / ownership). Bots never change who may access a doc: the request
 * is recorded as an informational card for the person (no auto-executing op) — never a silent refusal.
 */
export function requestOwnerAction(store: ThreePaceStore, doc: DocItem, actor: VaultActor, what: string): Omit<ApprovalRequired, "code"> & { code: "OWNER_ACTION_REQUIRED" } {
  const created = store.mutate("vault_owner_action_needed", (snap, helpers) => {
    const bot = resolveSafeBot(snap, actor.botId ?? null);
    const threadId = snap.threads.find((t) => t.id === bot.dmThreadId)?.id ?? snap.threads[0]?.id ?? bot.dmThreadId;
    return createActionCardAndNeedsYou(snap, helpers, {
      threadId,
      bot,
      kind: "permission_confirm",
      surface: "file_share",
      targetName: doc.title,
      actionSummary: `${bot.name} 请求${what}《${doc.title}》。Bot 不能修改共享权限或所有权，请你亲自在文档设置中操作。`,
    });
  });
  const reason = `${what}只能由你本人操作，已记录 Bot 的请求`;
  return { ok: false, status: "confirmation_required", code: "OWNER_ACTION_REQUIRED", message: reason, error: reason, actionCard: created.card, needsYou: created.needsYou };
}
