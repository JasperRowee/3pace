import crypto from "node:crypto";
import {
  type ActionCardPayload,
  type AppBootstrapSnapshot,
  type ApprovalReleasePolicy,
  type Bot,
  type BotGuardrailRule,
  type DocItem,
  type Group,
  type Message,
  type NeedsYouItem,
  type Project,
  type TeamPermissionDomain,
  type TeamPermissionsConfig,
  type TeamRole,
  canFileAccessManage,
  canFileAccessWrite,
} from "@3pace/shared";
import type { TierVerdict } from "../../kernel/src/turn-policy.ts";
import type { PendingCardOp, StoreHelpers } from "./db.ts";

export type BotCallSurface =
  | "chat"
  | "read"
  | "doc_write"
  | "sheet_write"
  | "shell"
  | "mini_app_read"
  | "mini_app_write"
  | "browser"
  | "os_control";
export type ProjectPolicyAction = "doc_edit" | "sheet_write" | "mini_app_write" | "export" | "external_share";

export interface PermissionDecision {
  allowed: boolean;
  requiresConfirmation: boolean;
  code: "OK" | "BOT_CALL_POLICY" | "PROJECT_CONTENT_POLICY" | "FILE_ACCESS_REQUIRED" | "LOGIN_REQUIRED";
  surface: ActionCardPayload["surface"];
  reason: string;
  effectiveMemory?: { general: string; ownerPrivate: string | null };
  pendingOp?: PendingCardOp;
}

const recentDeniedOpsByReason = new Map<string, PendingCardOp>();

function rememberDeniedOp(reason: string, op: PendingCardOp): void {
  if (recentDeniedOpsByReason.size >= 64) {
    const oldest = recentDeniedOpsByReason.keys().next().value;
    if (oldest !== undefined) recentDeniedOpsByReason.delete(oldest);
  }
  recentDeniedOpsByReason.set(reason, op);
}

export function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

function deny(
  code: PermissionDecision["code"],
  surface: ActionCardPayload["surface"],
  reason: string,
  effectiveMemory?: PermissionDecision["effectiveMemory"],
  pendingOp?: PendingCardOp,
): PermissionDecision {
  if (pendingOp) rememberDeniedOp(reason, pendingOp);
  return { allowed: false, requiresConfirmation: true, code, surface, reason, effectiveMemory, pendingOp };
}

export function resolveGroupApprovalPolicy(
  group?: Pick<Group, "approvalPolicy"> | null,
): ApprovalReleasePolicy {
  return group?.approvalPolicy === "strict" ? "strict" : "auto_internal";
}

export function resolveActionCardApproverLabel(
  card: ActionCardPayload,
  snap?: Pick<AppBootstrapSnapshot, "me" | "bots" | "friends"> | null,
): string {
  const effectiveScope: "business" | "asset_security" =
    card.approvalScope ?? (card.kind === "execution_plan" ? "business" : "asset_security");
  if (effectiveScope === "business") {
    if (card.requesterName?.trim()) return card.requesterName.trim();
    if (card.requesterUserId && snap) {
      if (card.requesterUserId === snap.me.id) return snap.me.name || "我";
      const friend = snap.friends.find((f) => f.id === card.requesterUserId);
      if (friend?.name?.trim()) return friend.name.trim();
    }
    return "任务发起人";
  }
  if (snap) {
    const bot = snap.bots.find((b) => b.id === card.botId);
    if (bot) {
      if (bot.ownerId === snap.me.id) return snap.me.name || "我";
      const ownerFriend = snap.friends.find((f) => f.id === bot.ownerId);
      if (ownerFriend?.name?.trim()) return ownerFriend.name.trim();
    }
  }
  return "设备/Bot 所有者";
}

/** Permission Engine 1: Bot Call Policy (protects owner's Mac & private memory) */
export function checkBotCallPermission(params: {
  bot: Bot;
  callerUserId: string;
  projectId?: string | null;
  surface: BotCallSurface;
  isMultiPersonGroup?: boolean;
  shieldPrivateMem?: boolean;
  /** @deprecated Legacy group approval policy; owner tool decisions are governed solely by tierVerdict. */
  approvalPolicy?: ApprovalReleasePolicy;
  tierVerdict?: TierVerdict;
}): PermissionDecision {
  const {
    bot,
    callerUserId,
    projectId,
    surface,
    isMultiPersonGroup = false,
    shieldPrivateMem,
    tierVerdict,
  } = params;
  const isOwner = callerUserId === bot.ownerId;
  const policy = bot.callPolicy;
  const allowPrivateInGroup = shieldPrivateMem === true ? false : policy.exposeOwnerPrivateMemoryInGroups;
  const effectiveMemory = {
    general: bot.memoryGeneral,
    ownerPrivate: !isMultiPersonGroup || allowPrivateInGroup ? bot.memoryOwnerPrivate : null,
  };

  const makeBotOp = (reason: string): PendingCardOp => ({
    kind: "bot_call_override",
    botId: bot.id,
    callerUserId,
    projectId: projectId ?? null,
    blockedCode: "BOT_CALL_POLICY",
    blockedSurface: surface,
    summary: reason,
  });

  // Always enforce macOS os_control safety guard (cannot be bypassed by tierVerdict).
  if (surface === "os_control" && !policy.allowOsControl) {
    const reason = `Bot「${bot.name}」默认禁止直接执行 macOS 系统控制或 AppleScript，需通过 ActionCard 人工审批。`;
    return deny("BOT_CALL_POLICY", "os_control", reason, effectiveMemory, makeBotOp(reason));
  }

  // Single-track owner authority: when the unified 4-tier gate supplies tierVerdict for an owner bot,
  // tierVerdict is the sole authoritative decision path (no legacy approvalPolicy or callPolicy overrides).
  if (isOwner && tierVerdict !== undefined) {
    const actionSurface: ActionCardPayload["surface"] =
      surface === "shell"
        ? "shell"
        : surface === "browser"
          ? "browser"
          : surface === "os_control"
            ? "os_control"
            : surface === "doc_write" || surface === "sheet_write"
              ? "file_share"
              : "mini_app";
    if (tierVerdict === "allow") {
      return {
        allowed: true,
        requiresConfirmation: false,
        code: "OK",
        surface: actionSurface,
        reason: "Allowed (owner tier allow)",
        effectiveMemory,
      };
    }
    const reason =
      tierVerdict === "deny"
        ? `Bot「${bot.name}」当前权限策略拒绝执行 ${surface} 操作。`
        : `Bot「${bot.name}」执行 ${surface} 操作需通过 ActionCard 人工确认。`;
    return deny("BOT_CALL_POLICY", actionSurface, reason, effectiveMemory, makeBotOp(reason));
  }

  if (!isOwner) {
    if ((surface === "chat" || surface === "read" || surface === "mini_app_read") && !policy.allowChatAndRead) {
      const reason = `Bot「${bot.name}」未对外部成员开放读取/对话权限，需确认。`;
      return deny("BOT_CALL_POLICY", "mini_app", reason, effectiveMemory, makeBotOp(reason));
    }
    if ((surface === "doc_write" || surface === "sheet_write") && !policy.allowDocAndSheetWrite) {
      const reason = `Bot「${bot.name}」未对外部成员开放文档/表格写入权限，需所有者确认。`;
      return deny("BOT_CALL_POLICY", "file_share", reason, effectiveMemory, makeBotOp(reason));
    }
  }

  if (surface === "shell" && !policy.allowShellExecution) {
    const reason = `Bot「${bot.name}」默认禁止直接执行终端命令，需人工确认。`;
    return deny("BOT_CALL_POLICY", "shell", reason, effectiveMemory, makeBotOp(reason));
  }
  if (surface === "mini_app_write" && !policy.allowMiniAppWrite) {
    const reason = `Bot「${bot.name}」对小程序执行写操作需通过 ActionCard 审批。`;
    return deny("BOT_CALL_POLICY", "mini_app", reason, effectiveMemory, makeBotOp(reason));
  }
  if (surface === "browser" && !policy.allowBrowserControl) {
    const reason = `Bot「${bot.name}」受控浏览器操作需人工确认。`;
    return deny("BOT_CALL_POLICY", "browser", reason, effectiveMemory, makeBotOp(reason));
  }
  return { allowed: true, requiresConfirmation: false, code: "OK", surface: "mini_app", reason: "Allowed", effectiveMemory };
}

/** Permission Engine 2: Project Shared Content Policy (restricts even a member's OWN bot!) */
export function checkProjectContentPolicy(params: {
  project: Project;
  actorUserId: string;
  bot?: Bot | null;
  action: ProjectPolicyAction;
}): PermissionDecision {
  const { project, actorUserId, bot, action } = params;
  const cp = project.contentPolicy;
  const ownNote = bot && bot.ownerId === actorUserId ? `（即使 ${actorUserId} 使用自己的 Bot「${bot.name}」同样受限）` : "";

  const makeProjOp = (reason: string): PendingCardOp => ({
    kind: "project_policy_override",
    projectId: project.id,
    callerUserId: actorUserId,
    botId: bot?.id,
    blockedCode: "PROJECT_CONTENT_POLICY",
    blockedProjectAction: action,
    summary: reason,
  });

  if (action === "doc_edit" && !cp.allowMemberDocEdit) {
    const reason = `项目「${project.name}」内容策略禁止直接修改共享文档${ownNote}。`;
    return deny("PROJECT_CONTENT_POLICY", "file_share", reason, undefined, makeProjOp(reason));
  }
  if (action === "sheet_write" && !cp.allowMemberSheetWrite) {
    const reason = `项目「${project.name}」内容策略禁止直接写入共享表格${ownNote}。`;
    return deny("PROJECT_CONTENT_POLICY", "file_share", reason, undefined, makeProjOp(reason));
  }
  if (action === "mini_app_write" && !cp.allowMemberMiniAppWrite) {
    const reason = `项目「${project.name}」内容策略禁止直接向关联后台写入数据${ownNote}，请通过 ActionCard 审批。`;
    return deny("PROJECT_CONTENT_POLICY", "mini_app", reason, undefined, makeProjOp(reason));
  }
  if (action === "export" && !cp.allowMemberExport) {
    const reason = `项目「${project.name}」内容策略禁止直接导出项目资产${ownNote}。`;
    return deny("PROJECT_CONTENT_POLICY", "file_share", reason, undefined, makeProjOp(reason));
  }
  if (action === "external_share" && !cp.allowExternalShare) {
    const reason = `项目「${project.name}」内容策略禁止将项目文档分享给项目外联系人${ownNote}。`;
    return deny("PROJECT_CONTENT_POLICY", "file_share", reason, undefined, makeProjOp(reason));
  }
  return { allowed: true, requiresConfirmation: false, code: "OK", surface: "file_share", reason: "Allowed" };
}

/** Permission Engine 3: Google Workspace 4-Tier File Access Model (viewer / maintainer / admin / owner) */
export function checkFileAccess(params: {
  doc: DocItem;
  userId: string;
  userProjectIds: string[];
  requiredAccess: "read" | "write" | "viewer" | "maintainer" | "admin" | "manage";
}): PermissionDecision {
  const { doc, userId, userProjectIds, requiredAccess } = params;
  if (doc.ownerId === userId) {
    return { allowed: true, requiresConfirmation: false, code: "OK", surface: "file_share", reason: "Owner access" };
  }

  const normalizedRequired: "read" | "write" =
    requiredAccess === "read" || requiredAccess === "viewer" ? "read" : "write";
  const makeFileOp = (reason: string): PendingCardOp => ({
    kind: "file_share_grant",
    docId: doc.id,
    targetKind: "friend",
    targetId: userId,
    callerUserId: userId,
    projectId: doc.projectId ?? null,
    blockedCode: "FILE_ACCESS_REQUIRED",
    requiredAccess: normalizedRequired,
    access: normalizedRequired,
    summary: reason,
  });

  const matching = (doc.grants ?? []).filter(
    (g) => (g.targetKind === "friend" && g.targetId === userId) || (g.targetKind === "project" && userProjectIds.includes(g.targetId)),
  );
  if (matching.length === 0) {
    const reason = `文件《${doc.title}》默认私有或未向 ${userId} 授权，需所有者授予访问权限。`;
    return deny("FILE_ACCESS_REQUIRED", "file_share", reason, undefined, makeFileOp(reason));
  }
  if (requiredAccess === "admin" || requiredAccess === "manage") {
    if (!matching.some((g) => canFileAccessManage(g.access))) {
      const reason = `调用者对《${doc.title}》缺少管理员权限 (admin)，无法管理协作者权限。`;
      return deny("FILE_ACCESS_REQUIRED", "file_share", reason, undefined, makeFileOp(reason));
    }
    return { allowed: true, requiresConfirmation: false, code: "OK", surface: "file_share", reason: "Admin granted" };
  }
  if (
    (requiredAccess === "write" || requiredAccess === "maintainer") &&
    !matching.some((g) => canFileAccessWrite(g.access))
  ) {
    const reason = `调用者对《${doc.title}》仅有查看权限 (viewer)，写入需升级为维护者或管理员授权。`;
    return deny("FILE_ACCESS_REQUIRED", "file_share", reason, undefined, makeFileOp(reason));
  }
  return { allowed: true, requiresConfirmation: false, code: "OK", surface: "file_share", reason: "Granted" };
}

export function getUserProjectIds(snap: AppBootstrapSnapshot, userId: string): string[] {
  if (userId === snap.me.id) return snap.projects.map((p) => p.id);
  return snap.projects.filter((p) => p.memberFriendIds.includes(userId)).map((p) => p.id);
}

export function createActionCardAndNeedsYou(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers,
  opts: {
    threadId: string;
    bot: Bot;
    kind: ActionCardPayload["kind"];
    surface: ActionCardPayload["surface"];
    targetName: string;
    actionSummary: string;
    pendingOp?: PendingCardOp;
    approvalScope?: "business" | "asset_security";
    requesterUserId?: string | null;
    requesterName?: string | null;
    /** Binds a one-time approval to this exact tool + argument fingerprint (os_control). */
    boundOperation?: ActionCardPayload["boundOperation"];
  },
): { card: ActionCardPayload; message: Message; needsYou: NeedsYouItem } {
  const now = Date.now();
  const cardId = makeId("card");
  const resolvedApprovalScope: "business" | "asset_security" =
    opts.approvalScope ??
    (opts.kind === "execution_plan" ? "business" : "asset_security");
  const resolvedRequesterUserId =
    opts.requesterUserId !== undefined
      ? opts.requesterUserId
      : (opts.pendingOp?.callerUserId ?? null);
  let resolvedRequesterName = opts.requesterName?.trim() || null;
  if (!resolvedRequesterName && resolvedRequesterUserId) {
    if (resolvedRequesterUserId === snap.me.id) {
      resolvedRequesterName = snap.me.name || null;
    } else {
      resolvedRequesterName = snap.friends.find((f) => f.id === resolvedRequesterUserId)?.name || null;
    }
  }
  const card: ActionCardPayload = {
    id: cardId,
    kind: opts.kind,
    status: "pending",
    botId: opts.bot.id,
    botName: opts.bot.name,
    surface: opts.surface,
    targetName: opts.targetName,
    actionSummary: opts.actionSummary,
    approvalScope: resolvedApprovalScope,
    ...(resolvedRequesterUserId ? { requesterUserId: resolvedRequesterUserId } : {}),
    ...(resolvedRequesterName ? { requesterName: resolvedRequesterName } : {}),
    ...(opts.boundOperation ? { boundOperation: { ...opts.boundOperation } } : {}),
  };

  const thread = snap.threads.find((t) => t.id === opts.threadId) ?? snap.threads[0];
  const effectiveThreadId = thread?.id ?? opts.threadId ?? opts.bot.dmThreadId ?? `thr_${opts.bot.id}`;
  const effectiveThreadTitle = thread?.title ?? opts.bot.name ?? "对话";
  if (thread) {
    thread.hidden = false;
    thread.lastMessagePreview = opts.actionSummary;
    thread.lastMessageAt = now;
  }

  const message: Message = {
    id: makeId("msg"),
    threadId: effectiveThreadId,
    role: "bot",
    senderBotId: opts.bot.id,
    senderName: opts.bot.name,
    kind: "action_card",
    text: opts.actionSummary,
    actionCard: card,
    createdAt: now,
  };
  (snap.messagesByThread[effectiveThreadId] ??= []).push(message);
  helpers.emitMessage(message);

  const needsYou: NeedsYouItem = {
    id: makeId("ny"),
    threadId: effectiveThreadId,
    threadTitle: effectiveThreadTitle,
    actionCardId: cardId,
    kind: opts.kind === "login_required" ? "login" : "permission",
    botId: opts.bot.id,
    botName: opts.bot.name,
    summary: opts.actionSummary,
    createdAt: now,
  };
  snap.needsYou.unshift(needsYou);

  const rememberedOp = recentDeniedOpsByReason.get(opts.actionSummary);
  if (rememberedOp) recentDeniedOpsByReason.delete(opts.actionSummary);

  let effectivePendingOp: PendingCardOp | undefined = rememberedOp && opts.pendingOp
    ? { ...rememberedOp, ...opts.pendingOp }
    : (opts.pendingOp ?? rememberedOp);

  if (!effectivePendingOp && opts.surface === "mini_app") {
    const matchedApp = snap.miniApps.find((a) => a.name === opts.targetName);
    effectivePendingOp = {
      kind: "mini_app_write",
      appId: matchedApp?.id,
      botId: opts.bot.id,
      blockedCode: opts.kind === "login_required" ? "LOGIN_REQUIRED" : undefined,
      summary: opts.actionSummary,
    };
  }

  if (effectivePendingOp) {
    helpers.saveCardOp(cardId, {
      ...effectivePendingOp,
      botId: effectivePendingOp.botId ?? opts.bot.id,
    });
  }

  return { card, message, needsYou };
}

/** 6-Domain Team Permissions & Multisig Helpers */
export type TeamMemberManageAction = "invite" | "kick" | "set_role" | "edit_permissions" | "dissolve";

export interface TeamActionPermissionResult {
  allowed: boolean;
  requiresApproval: boolean;
  requiredApprovals: number;
  eligibleApproverIds?: string[];
}

export function normalizeNodeId(nodeId?: string | null): string {
  if (!nodeId || typeof nodeId !== "string") return "";
  const trimmed = nodeId.trim();
  if (!trimmed) return "";
  const withoutScheme = trimmed.replace(/^iroh:\/\//i, "");
  const base = withoutScheme.split(/[?#/]/)[0] ?? "";
  return base.trim().toLowerCase();
}

export interface TeamFriendNodeRef {
  id: string;
  irohNodeId?: string | null;
}

export function serializeTeamPermissionsForP2p(
  perms: TeamPermissionsConfig | null | undefined,
  localNodeId: string | null | undefined,
  friends: TeamFriendNodeRef[],
  meId?: string | null,
): TeamPermissionsConfig | undefined {
  if (!perms) return undefined;
  const normLocal = normalizeNodeId(localNodeId);
  const friendNodeById = new Map<string, string>();
  for (const f of friends) {
    const norm = normalizeNodeId(f.irohNodeId);
    if (f.id && norm) friendNodeById.set(f.id, norm);
  }

  const toCanonicalKey = (rawKey: string): string => {
    const k = rawKey.trim();
    if (!k) return "";
    if (k === "me" || (meId && k === meId)) {
      return normLocal || "me";
    }
    const mappedFriendNode = friendNodeById.get(k);
    if (mappedFriendNode) return mappedFriendNode;
    if (/^iroh:\/\//i.test(k)) {
      return normalizeNodeId(k) || k;
    }
    const normK = normalizeNodeId(k);
    if (normK && (normK === normLocal || Array.from(friendNodeById.values()).includes(normK))) {
      return normK;
    }
    return k;
  };

  const memberRoles: Record<string, TeamRole> = {};
  for (const [k, r] of Object.entries(perms.memberRoles ?? {})) {
    const canonical = toCanonicalKey(k);
    if (canonical && (r === "owner" || r === "admin" || r === "member")) {
      memberRoles[canonical] = r;
    }
  }

  const memberGrants: Record<string, TeamPermissionDomain[]> = {};
  for (const [k, domains] of Object.entries(perms.memberGrants ?? {})) {
    const canonical = toCanonicalKey(k);
    if (canonical && Array.isArray(domains)) {
      memberGrants[canonical] = [...new Set(domains)];
    }
  }

  const multisigRules: TeamPermissionsConfig["multisigRules"] = {};
  for (const [domain, rule] of Object.entries(perms.multisigRules ?? {})) {
    if (!rule) continue;
    multisigRules[domain as TeamPermissionDomain] = {
      requiredApprovals: rule.requiredApprovals,
      ...(Array.isArray(rule.approverIds)
        ? {
            approverIds: [
              ...new Set(rule.approverIds.map((id) => toCanonicalKey(String(id))).filter(Boolean)),
            ],
          }
        : {}),
    };
  }

  return {
    memberRoles,
    memberGrants,
    multisigRules,
    ...(Array.isArray(perms.customRules) ? { customRules: perms.customRules.map((r) => ({ ...r })) } : {}),
    ...(typeof perms.updatedAt === "number" ? { updatedAt: perms.updatedAt } : {}),
  };
}

export function localizeTeamPermissionsFromP2p(
  perms: TeamPermissionsConfig | null | undefined,
  localNodeId: string | null | undefined,
  friends: TeamFriendNodeRef[],
  senderNodeId?: string | null,
): TeamPermissionsConfig | undefined {
  if (!perms) return undefined;
  const normLocal = normalizeNodeId(localNodeId);
  const normSender = normalizeNodeId(senderNodeId);
  const friendIdByNormNode = new Map<string, string>();
  for (const f of friends) {
    const norm = normalizeNodeId(f.irohNodeId);
    if (f.id && norm) friendIdByNormNode.set(norm, f.id);
  }

  const toLocalKey = (rawKey: string): string => {
    const k = rawKey.trim();
    if (!k) return "";
    if (k === "me") {
      if (normSender) {
        if (normLocal && normSender === normLocal) return "me";
        return friendIdByNormNode.get(normSender) ?? normSender;
      }
      return k;
    }
    const normK = normalizeNodeId(k);
    if (normLocal && normK === normLocal) {
      return "me";
    }
    if (normK && friendIdByNormNode.has(normK)) {
      return friendIdByNormNode.get(normK)!;
    }
    if (friends.some((f) => f.id === k)) {
      return k;
    }
    return normK || k;
  };

  const memberRoles: Record<string, TeamRole> = {};
  for (const [k, r] of Object.entries(perms.memberRoles ?? {})) {
    const localKey = toLocalKey(k);
    if (localKey && (r === "owner" || r === "admin" || r === "member")) {
      memberRoles[localKey] = r;
    }
  }

  const memberGrants: Record<string, TeamPermissionDomain[]> = {};
  for (const [k, domains] of Object.entries(perms.memberGrants ?? {})) {
    const localKey = toLocalKey(k);
    if (localKey && Array.isArray(domains)) {
      memberGrants[localKey] = [...new Set(domains)];
    }
  }

  const multisigRules: TeamPermissionsConfig["multisigRules"] = {};
  for (const [domain, rule] of Object.entries(perms.multisigRules ?? {})) {
    if (!rule) continue;
    multisigRules[domain as TeamPermissionDomain] = {
      requiredApprovals: rule.requiredApprovals,
      ...(Array.isArray(rule.approverIds)
        ? {
            approverIds: [
              ...new Set(rule.approverIds.map((id) => toLocalKey(String(id))).filter(Boolean)),
            ],
          }
        : {}),
    };
  }

  return {
    memberRoles,
    memberGrants,
    multisigRules,
    ...(Array.isArray(perms.customRules) ? { customRules: perms.customRules.map((r) => ({ ...r })) } : {}),
    ...(typeof perms.updatedAt === "number" ? { updatedAt: perms.updatedAt } : {}),
  };
}

export function DEFAULT_TEAM_PERMISSIONS(ownerKey = "me"): TeamPermissionsConfig {
  return {
    memberRoles: { [ownerKey]: "owner" },
    memberGrants: { [ownerKey]: ["read_chat", "edit_content", "code_system"] },
    multisigRules: {},
    customRules: [],
    updatedAt: Date.now(),
  };
}

export function resolveTeamMemberRole(
  project: Pick<Project, "ownerNodeId" | "permissions"> | null | undefined,
  memberKey: string,
  localNodeId?: string | null,
  friendsOrMemberNodeId?: string | null | TeamFriendNodeRef[],
): TeamRole {
  if (!project) return memberKey === "me" ? "owner" : "member";
  const normLocal = normalizeNodeId(localNodeId);
  const normProjOwner = normalizeNodeId(project.ownerNodeId);
  const normMember = memberKey === "me" ? normLocal : normalizeNodeId(memberKey);

  const friends = Array.isArray(friendsOrMemberNodeId) ? friendsOrMemberNodeId : [];
  const friendNodeById = new Map<string, string>();
  for (const f of friends) {
    const norm = normalizeNodeId(f.irohNodeId);
    if (f.id && norm) friendNodeById.set(f.id, norm);
  }
  const memberNodeNorm =
    memberKey === "me"
      ? normLocal
      : typeof friendsOrMemberNodeId === "string"
        ? normalizeNodeId(friendsOrMemberNodeId)
        : friendNodeById.get(memberKey) ?? normMember;

  if (memberKey === "me") {
    if (!normProjOwner || (normLocal && normProjOwner === normLocal)) {
      return "owner";
    }
  } else if (
    normProjOwner &&
    ((normMember && normProjOwner === normMember) || (memberNodeNorm && normProjOwner === memberNodeNorm))
  ) {
    return "owner";
  }

  const roles = project.permissions?.memberRoles ?? {};
  const directRole = roles[memberKey];
  if (directRole) {
    // Guard against un-translated remote "me": "owner" when project.ownerNodeId explicitly names another node
    if (memberKey === "me" && directRole === "owner" && normProjOwner && normLocal && normProjOwner !== normLocal) {
      // fall through to nodeId-based lookup
    } else {
      return directRole;
    }
  }

  for (const [k, r] of Object.entries(roles)) {
    if (k === "me") continue;
    const kNorm = friendNodeById.get(k) ?? normalizeNodeId(k);
    if (!kNorm) continue;
    if (memberKey === "me") {
      if (normLocal && kNorm === normLocal) return r;
    } else if ((memberNodeNorm && kNorm === memberNodeNorm) || (normMember && kNorm === normMember)) {
      return r;
    }
  }
  return "member";
}

export function canManageTeamMember(
  actorRole: TeamRole,
  targetRole: TeamRole | null | undefined,
  action: TeamMemberManageAction,
): boolean {
  if (action === "dissolve" || action === "set_role") {
    return actorRole === "owner";
  }
  if (action === "kick") {
    if (targetRole === "owner") return false;
    if (actorRole === "owner") return targetRole === "admin" || targetRole === "member" || !targetRole;
    if (actorRole === "admin") return targetRole === "member";
    return false;
  }
  if (action === "invite" || action === "edit_permissions") {
    return actorRole === "owner" || actorRole === "admin";
  }
  return false;
}

export function canDissolveGroup(
  group: Pick<Group, "ownerNodeId" | "projectId"> | null | undefined,
  project: Pick<Project, "ownerNodeId" | "permissions"> | null | undefined,
  localNodeId?: string | null,
  actorKey = "me",
  friends?: TeamFriendNodeRef[],
): boolean {
  if (!group) return false;
  const normLocal = normalizeNodeId(localNodeId);
  const normGroupOwner = normalizeNodeId(group.ownerNodeId);
  const normProjectOwner = normalizeNodeId(project?.ownerNodeId);
  const friendNode = friends?.find((f) => f.id === actorKey)?.irohNodeId;
  const normActor = actorKey === "me" ? normLocal : (normalizeNodeId(friendNode) || normalizeNodeId(actorKey));

  if (normGroupOwner) {
    if (normActor && normGroupOwner === normActor) return true;
  } else if (!normProjectOwner && actorKey === "me") {
    return true;
  }

  if (project) {
    const role = resolveTeamMemberRole(project, actorKey, localNodeId, friends);
    if (role === "owner") return true;
  }

  return false;
}

export function mapToolToPermissionDomain(toolName: string): TeamPermissionDomain {
  const t = toolName.trim().toLowerCase();
  if (!t) return "read_chat";
  if (/^(delete_|drop_|secret_|permission_)/.test(t)) {
    return "sensitive_admin";
  }
  if (/^(trade_|wallet_|payment_|transfer_|order_)/.test(t)) {
    return "finance_trade";
  }
  if (
    t === "gmail_send" ||
    t === "lark_send" ||
    t === "feishu_send" ||
    t === "send_message" ||
    /^email_/.test(t)
  ) {
    return "external_comms";
  }
  if (t === "computer_use" || /^(shell_|process_|terminal_|git_)/.test(t)) {
    return "code_system";
  }
  if (t === "file_write" || /^(doc_|sheet_|edit_)/.test(t)) {
    return "edit_content";
  }
  if (/^(read_|get_|list_|search_)/.test(t)) {
    return "read_chat";
  }
  return "edit_content";
}

export function evaluateTeamActionPermission(
  project: Pick<Project, "ownerNodeId" | "permissions"> | null | undefined,
  actorKey: string,
  domain: TeamPermissionDomain,
  localNodeId?: string | null,
  friends?: TeamFriendNodeRef[],
): TeamActionPermissionResult {
  if (domain === "read_chat") {
    return { allowed: true, requiresApproval: false, requiredApprovals: 0 };
  }

  const perms = project?.permissions ?? DEFAULT_TEAM_PERMISSIONS("me");
  const grants = perms.memberGrants ?? {};
  const roles = perms.memberRoles ?? {};

  const grantedMembers = Object.entries(grants)
    .filter(([, domains]) => Array.isArray(domains) && domains.includes(domain))
    .map(([memberId]) => memberId);
  const ownersAndAdmins = Object.entries(roles)
    .filter(([, role]) => role === "owner" || role === "admin")
    .map(([memberId]) => memberId);
  const defaultEligible =
    grantedMembers.length > 0
      ? grantedMembers
      : ownersAndAdmins.length > 0
        ? ownersAndAdmins
        : ["me"];

  const multisig = perms.multisigRules?.[domain];
  if (multisig && multisig.requiredApprovals >= 2) {
    const eligibleApproverIds =
      Array.isArray(multisig.approverIds) && multisig.approverIds.length > 0
        ? [...new Set(multisig.approverIds)]
        : [...new Set(defaultEligible)];
    return {
      allowed: false,
      requiresApproval: true,
      requiredApprovals: multisig.requiredApprovals,
      eligibleApproverIds,
    };
  }

  let actorGrants = grants[actorKey];
  if (!Array.isArray(actorGrants)) {
    const normLocal = normalizeNodeId(localNodeId);
    const friendNodeById = new Map<string, string>();
    for (const f of friends ?? []) {
      const n = normalizeNodeId(f.irohNodeId);
      if (f.id && n) friendNodeById.set(f.id, n);
    }
    const actorNorm = actorKey === "me" ? normLocal : (friendNodeById.get(actorKey) ?? normalizeNodeId(actorKey));
    if (actorNorm) {
      for (const [k, domains] of Object.entries(grants)) {
        if (!Array.isArray(domains)) continue;
        const kNorm = k === "me" ? normLocal : (friendNodeById.get(k) ?? normalizeNodeId(k));
        if (kNorm && kNorm === actorNorm) {
          actorGrants = domains;
          break;
        }
      }
    }
  }
  if (Array.isArray(actorGrants) && actorGrants.includes(domain)) {
    return { allowed: true, requiresApproval: false, requiredApprovals: 0 };
  }

  return {
    allowed: false,
    requiresApproval: true,
    requiredApprovals: 1,
    eligibleApproverIds: [...new Set(defaultEligible)],
  };
}

export interface BotGuardrailEvalResult {
  policy: "allow" | "confirm" | "deny";
  ruleName?: string;
  ruleId?: string;
  scope?: "bot" | "project";
}

const GUARDRAIL_DOMAIN_KEYWORDS: Array<{ ruleKeywords: string[]; actionKeywords: string[] }> = [
  {
    ruleKeywords: ["资金", "交易", "转账", "支付", "付款", "finance", "trade", "payment", "transfer", "wallet", "order"],
    actionKeywords: ["资金", "交易", "转账", "支付", "付款", "trade", "wallet", "payment", "transfer", "order", "pay", "withdraw"],
  },
  {
    ruleKeywords: ["删除", "销毁", "清空", "rm", "drop", "delete", "remove"],
    actionKeywords: ["删除", "销毁", "清空", "delete", "drop", "remove", "rm ", "rmdir", "unlink", "truncate"],
  },
  {
    ruleKeywords: ["外发", "邮件", "发送消息", "email", "mail", "comms", "send"],
    actionKeywords: ["外发", "邮件", "gmail", "email", "lark_send", "feishu_send", "send_message", "webhook"],
  },
  {
    ruleKeywords: ["终端", "命令", "shell", "terminal", "exec", "system", "系统", "脚本"],
    actionKeywords: ["shell", "terminal", "exec", "process_", "computer_use", "os_applescript", "os_open_app", "git_"],
  },
  {
    ruleKeywords: ["密码", "密钥", "token", "secret", "credential", "权限"],
    actionKeywords: ["secret", "token", "password", "credential", "keychain", "permission"],
  },
];

const GUARDRAIL_STOPWORDS = new Set([
  "do",
  "not",
  "to",
  "in",
  "on",
  "no",
  "the",
  "for",
  "run",
  "use",
  "edit",
  "不要",
  "禁止",
  "不能",
  "不准",
  "必须",
]);

export function evaluateBotCustomGuardrails(
  bot: Pick<Bot, "callPolicy"> | null | undefined,
  toolName: string,
  actionSummary = "",
  opts?: { projectRules?: BotGuardrailRule[]; filePath?: string | null },
): BotGuardrailEvalResult {
  const botRules = Array.isArray(bot?.callPolicy?.customGuardrails) ? bot!.callPolicy!.customGuardrails : [];
  const projRules = Array.isArray(opts?.projectRules) ? opts!.projectRules : [];
  const taggedRules: Array<{ rule: BotGuardrailRule; scope: "bot" | "project" }> = [
    ...botRules.map((rule) => ({ rule, scope: (rule.scope ?? "bot") as "bot" | "project" })),
    ...projRules.map((rule) => ({ rule, scope: (rule.scope ?? "project") as "bot" | "project" })),
  ];
  if (taggedRules.length === 0) {
    return { policy: "allow" };
  }
  const haystack = `${toolName} ${opts?.filePath ?? ""} ${actionSummary}`.toLowerCase().trim();
  if (!haystack) return { policy: "allow" };

  let matchedConfirm: BotGuardrailEvalResult | null = null;

  for (const { rule, scope } of taggedRules) {
    if (!rule || rule.enabled === false) continue;
    // Only enforce hard_block or legacy rules (policy deny/confirm); soft_rule is prompt-only guidance.
    if (rule.kind === "soft_rule") continue;
    if (rule.policy !== "deny" && rule.policy !== "confirm") continue;
    if (typeof rule.name !== "string" || !rule.name.trim()) continue;

    const ruleName = rule.name.trim();
    const pattern = typeof rule.pattern === "string" ? rule.pattern.trim().toLowerCase() : "";
    if (pattern.length > 0) {
      // Deterministic match on explicit pattern only — never match arbitrary words from rule.name/description
      if (!haystack.includes(pattern)) continue;
    } else {
      const ruleText = `${ruleName} ${rule.description ?? ""}`.toLowerCase();
      const ruleTokens = ruleText
        .split(/[\s,，、/|;:：()（）【】[\]]+/)
        .map((t) => t.trim())
        .filter((t) => {
          if (!t || GUARDRAIL_STOPWORDS.has(t)) return false;
          const isAscii = /^[\x00-\x7F]+$/.test(t);
          return isAscii ? t.length >= 3 : t.length >= 2;
        });

      const tokenMatch = ruleTokens.some((tok) => {
        const isAscii = /^[\x00-\x7F]+$/.test(tok);
        if (!isAscii) return haystack.includes(tok);
        const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, "i").test(haystack);
      });

      const directMatch = haystack.includes(ruleName.toLowerCase()) || tokenMatch;

      const domainMatch = GUARDRAIL_DOMAIN_KEYWORDS.some(
        (group) =>
          group.ruleKeywords.some((rk) => ruleText.includes(rk)) &&
          group.actionKeywords.some((ak) => haystack.includes(ak)),
      );

      if (!directMatch && !domainMatch) continue;
    }

    if (rule.policy === "deny") {
      return { policy: "deny", ruleName, ruleId: rule.id, scope };
    }
    if (rule.policy === "confirm" && !matchedConfirm) {
      matchedConfirm = { policy: "confirm", ruleName, ruleId: rule.id, scope };
    }
  }

  return matchedConfirm ?? { policy: "allow" };
}
