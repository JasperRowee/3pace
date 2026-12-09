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
import { canFileAccessWrite, type AppBootstrapSnapshot, type DocItem } from "@3pace/shared";
import { resolveSafeBot } from "../crud-studio.ts";
import type { ThreePaceStore } from "../db.ts";
import { checkFileAccess, createActionCardAndNeedsYou, getUserProjectIds, normalizeNodeId } from "../permissions.ts";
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
