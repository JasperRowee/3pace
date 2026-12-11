import type {
  AppBootstrapSnapshot,
  ApprovalReleasePolicy,
  Bot,
  BotGuardrailRule,
  BotSlashCommand,
  Friend,
  Group,
  GroupSharedScreenState,
  Project,
  ProjectNormDoc,
  SharedScreenKind,
  TeamCustomPermission,
  TeamPermissionDomain,
  TeamPermissionsConfig,
  TeamRole,
  ThreadReadReceipt,
  ThreadSummary,
  UserProfile,
  WorkflowTopMode,
} from "@3pace/shared";
import { getEngineStatuses } from "./ai/engines.ts";
import { handleAssetAndStudioMutations } from "./crud-studio.ts";
import { type ThreePaceStore, buildDefaultProjectNormDocs } from "./db.ts";
import {
  DEFAULT_TEAM_PERMISSIONS,
  canDissolveGroup,
  canManageTeamMember,
  makeId,
  normalizeNodeId,
  resolveTeamMemberRole,
} from "./permissions.ts";
import { loadUserSettings } from "./runtime/settings-store.ts";

function normalizeApprovalPolicy(raw: unknown): ApprovalReleasePolicy | undefined {
  return raw === "auto_internal" || raw === "strict" ? raw : undefined;
}

export function pruneOrphanGroupBotIds(
  store: ThreePaceStore,
): { prunedCount: number; affectedGroupIds: string[] } {
  const initial = store.getSnapshot();
  const validBotIds = new Set(initial.bots.map((b) => b.id));
  let needsPrune = false;
  for (const g of initial.groups) {
    if (Array.isArray(g.memberBotIds) && g.memberBotIds.some((id) => !validBotIds.has(id))) {
      needsPrune = true;
      break;
    }
    if (g.defaultResponder?.kind === "bot" && !validBotIds.has(g.defaultResponder.botId)) {
      needsPrune = true;
      break;
    }
  }
  if (!needsPrune) {
    return { prunedCount: 0, affectedGroupIds: [] };
  }
  return store.mutate("groups_pruned_orphan_bots", (snap) => {
    const valid = new Set(snap.bots.map((b) => b.id));
    let prunedCount = 0;
    const affectedGroupIds: string[] = [];
    for (const g of snap.groups) {
      const before = Array.isArray(g.memberBotIds) ? g.memberBotIds : [];
      const cleaned = [...new Set(before.filter((id) => valid.has(id)))];
      const removedHere = before.length - cleaned.length;
      let changed = removedHere > 0;
      if (removedHere > 0) {
        g.memberBotIds = cleaned;
        prunedCount += removedHere;
      }
      if (g.defaultResponder?.kind === "bot" && !valid.has(g.defaultResponder.botId)) {
        g.defaultResponder = g.memberFriendIds.length > 0 ? { kind: "mention_only" } : { kind: "auto" };
        changed = true;
      }
      if (changed) {
        affectedGroupIds.push(g.id);
      }
    }
    return { prunedCount, affectedGroupIds };
  });
}

function makeHttpError(status: number, message: string): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

function normalizeWorkflowTopMode(raw: unknown): WorkflowTopMode | undefined {
  if (raw === "none" || raw === "discuss" || raw === "execute") return raw;
  return undefined;
}

function sanitizeGuardrailPolicy(raw: unknown): "allow" | "confirm" | "deny" {
  return raw === "allow" || raw === "deny" ? raw : "confirm";
}

function sanitizeBotGuardrails(raw: unknown): BotGuardrailRule[] {
  if (!Array.isArray(raw)) return [];
  const out: BotGuardrailRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<BotGuardrailRule>;
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!name) continue;
    out.push({
      id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : makeId("grd"),
      name,
      ...(typeof obj.description === "string" && obj.description.trim()
        ? { description: obj.description.trim() }
        : {}),
      policy: sanitizeGuardrailPolicy(obj.policy),
      ...(obj.kind === "hard_block" || obj.kind === "soft_rule" ? { kind: obj.kind } : {}),
      ...(obj.scope === "bot" || obj.scope === "project" ? { scope: obj.scope } : {}),
      ...(typeof obj.pattern === "string" && obj.pattern.trim() ? { pattern: obj.pattern.trim() } : {}),
      ...(typeof obj.enabled === "boolean" ? { enabled: obj.enabled } : {}),
      ...(typeof obj.hitCount === "number" && Number.isFinite(obj.hitCount) ? { hitCount: Math.max(0, Math.round(obj.hitCount)) } : {}),
      ...(typeof obj.sourceMessageId === "string" && obj.sourceMessageId.trim()
        ? { sourceMessageId: obj.sourceMessageId.trim() }
        : {}),
      ...(typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? { createdAt: obj.createdAt } : {}),
    });
  }
  return out;
}

function sanitizeTeamCustomPermissions(raw: unknown, now = Date.now()): TeamCustomPermission[] {
  if (!Array.isArray(raw)) return [];
  const out: TeamCustomPermission[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<TeamCustomPermission>;
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!name) continue;
    const overridesRaw =
      obj.memberOverrides && typeof obj.memberOverrides === "object" ? obj.memberOverrides : undefined;
    const memberOverrides: Record<string, "allow" | "confirm" | "deny"> = {};
    if (overridesRaw) {
      for (const [k, v] of Object.entries(overridesRaw)) {
        if (k.trim()) memberOverrides[k.trim()] = sanitizeGuardrailPolicy(v);
      }
    }
    out.push({
      id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : makeId("perm"),
      name,
      ...(typeof obj.description === "string" && obj.description.trim()
        ? { description: obj.description.trim() }
        : {}),
      defaultPolicy: sanitizeGuardrailPolicy(obj.defaultPolicy),
      ...(Object.keys(memberOverrides).length > 0 ? { memberOverrides } : {}),
      createdAt: typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : now,
    });
  }
  return out;
}

function isPersonalAssistantBot(snap: Readonly<AppBootstrapSnapshot>, bot: Bot): boolean {
  return (
    bot.id === "bot_assistant" ||
    Boolean(snap.me?.assistantBotId && snap.me.assistantBotId === bot.id) ||
    Boolean((bot as Bot & { isPersonalAssistant?: boolean }).isPersonalAssistant)
  );
}

function assertOwnedBotChanges(
  snap: AppBootstrapSnapshot,
  prevBotIds: string[],
  nextBotIds: string[],
  opts?: { allowRemoveRemoteBots?: boolean },
): void {
  const prevSet = new Set(prevBotIds);
  const nextSet = new Set(nextBotIds);
  for (const id of nextSet) {
    if (!prevSet.has(id)) {
      const bot = snap.bots.find((b) => b.id === id);
      if (bot?.isRemoteFriendBot === true) {
        throw makeHttpError(403, "仅可添加自己拥有的机器人");
      }
    }
  }
  if (!opts?.allowRemoveRemoteBots) {
    for (const id of prevSet) {
      if (!nextSet.has(id)) {
        const bot = snap.bots.find((b) => b.id === id);
        if (bot?.isRemoteFriendBot === true) {
          throw makeHttpError(403, "仅可移除自己拥有的机器人或由群主移出");
        }
      }
    }
  }
}

const VALID_TEAM_DOMAINS = new Set<TeamPermissionDomain>([
  "read_chat",
  "edit_content",
  "code_system",
  "external_comms",
  "finance_trade",
  "sensitive_admin",
]);

function enforceSingleBotExclusiveProjectInvariant(snap: Readonly<AppBootstrapSnapshot>, bot: Bot): void {
  if (isPersonalAssistantBot(snap, bot)) {
    bot.exclusiveProjectId = null;
    return;
  }
  const rawExcl = typeof bot.exclusiveProjectId === "string" ? bot.exclusiveProjectId.trim() : "";
  bot.exclusiveProjectId = rawExcl || null;
}

function enforceExclusiveBotProjectInvariant(snap: AppBootstrapSnapshot): void {
  // v0.2.6: exclusiveProjectId restrictions are deprecated — normalize legacy field values
  // without blocking or stripping bots from any project or group.
  for (const bot of snap.bots ?? []) {
    enforceSingleBotExclusiveProjectInvariant(snap, bot);
  }
}

const VALID_SHARED_SCREEN_KINDS = new Set<SharedScreenKind>([
  "cloud_computer",
  "sandbox",
  "host_screen",
  "miniapp",
  "browser",
]);

function sanitizeSharedScreenState(
  raw: Partial<GroupSharedScreenState> | null | undefined,
  prev: GroupSharedScreenState | null | undefined,
  now = Date.now(),
): GroupSharedScreenState | null {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return prev ?? null;

  const hasExplicitKind = "activeKind" in raw;
  let activeKind: SharedScreenKind | null;
  if (hasExplicitKind) {
    activeKind =
      typeof raw.activeKind === "string" && VALID_SHARED_SCREEN_KINDS.has(raw.activeKind as SharedScreenKind)
        ? (raw.activeKind as SharedScreenKind)
        : null;
  } else {
    activeKind = prev?.activeKind ?? null;
  }

  let computerUseEnabled: boolean | undefined;
  if (typeof raw.computerUseEnabled === "boolean") {
    computerUseEnabled = raw.computerUseEnabled;
  } else if (activeKind === "host_screen") {
    computerUseEnabled = true;
  } else if (activeKind === null) {
    computerUseEnabled = false;
  } else if (!hasExplicitKind && typeof prev?.computerUseEnabled === "boolean") {
    computerUseEnabled = prev.computerUseEnabled;
  }

  const browserUrl =
    activeKind === null
      ? null
      : "browserUrl" in raw
        ? typeof raw.browserUrl === "string" && raw.browserUrl.trim()
          ? raw.browserUrl.trim()
          : null
        : (prev?.browserUrl ?? null);

  const miniAppId =
    activeKind === null
      ? null
      : "miniAppId" in raw
        ? typeof raw.miniAppId === "string" && raw.miniAppId.trim()
          ? raw.miniAppId.trim()
          : null
        : (prev?.miniAppId ?? null);

  const openedBy =
    "openedBy" in raw
      ? typeof raw.openedBy === "string" && raw.openedBy.trim()
        ? raw.openedBy.trim()
        : null
      : (prev?.openedBy ?? null);

  return {
    activeKind,
    ...(computerUseEnabled !== undefined ? { computerUseEnabled } : {}),
    browserUrl,
    miniAppId,
    openedBy,
    updatedAt: now,
  };
}

function sanitizeNormDocs(raw: unknown, prefixId: string, now = Date.now()): ProjectNormDoc[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectNormDoc[] = [];
  raw.forEach((entry, idx) => {
    if (!entry || typeof entry !== "object") return;
    const item = entry as Partial<ProjectNormDoc>;
    const slot = String(item.slot ?? "").trim() || `规范 ${idx + 1}`;
    const title = String(item.title ?? "").trim() || slot;
    out.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : makeId(`norm_${prefixId}`),
      slot,
      title,
      content: typeof item.content === "string" ? item.content : "",
      alwaysLoad: typeof item.alwaysLoad === "boolean" ? item.alwaysLoad : true,
      order: typeof item.order === "number" && Number.isFinite(item.order) ? item.order : idx,
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : now,
    });
  });
  out.sort((a, b) => a.order - b.order);
  return out.map((doc, idx) => ({ ...doc, order: idx }));
}

const DEFAULT_PROJECT_POLICY: Project["contentPolicy"] = {
  allowMemberDocEdit: true,
  allowMemberSheetWrite: true,
  allowMemberMiniAppWrite: false,
  allowMemberExport: false,
  allowExternalShare: false,
};

function sanitizeSlashCommands(raw?: BotSlashCommand[]): BotSlashCommand[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: BotSlashCommand[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const command = String(item.command ?? "").trim().replace(/^\/+/, "").trim();
    if (!command) continue;
    const key = command.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : makeId("cmd"),
      command,
      description: String(item.description ?? "").trim(),
      promptTemplate: String(item.promptTemplate ?? "").trim(),
    });
  }
  return out;
}

const VALID_DISCUSSION_STYLES = new Set<string>([
  "auto",
  "listen_collect",
  "research_first",
  "interview",
  "free",
  "listen",
  "parallel",
]);

function normalizeDiscussionState(raw: Group["discussionState"]): Group["discussionState"] {
  if (!raw || typeof raw !== "object") return raw ?? null;
  const styleRaw = typeof raw.style === "string" ? raw.style.trim() : "auto";
  const style = (VALID_DISCUSSION_STYLES.has(styleRaw) ? styleRaw : "auto") as NonNullable<Group["discussionState"]>["style"];
  return {
    ...raw,
    enabled: Boolean(raw.enabled),
    style,
  };
}

export function handleEntityMutations(store: ThreePaceStore) {
  return {
    ...handleAssetAndStudioMutations(store),

    patchMe(body: Partial<UserProfile>) {
      return store.mutate("me_patched", (snap) => {
        if (typeof body.name === "string" && body.name.trim()) {
          snap.me.name = body.name.trim();
        }
        if (typeof body.bio === "string") {
          snap.me.bio = body.bio.trim();
        }
        if (body.avatarUrl === null || typeof body.avatarUrl === "string") {
          snap.me.avatarUrl = typeof body.avatarUrl === "string" && body.avatarUrl.trim() ? body.avatarUrl.trim() : null;
        }
        if (body.presence === "online" || body.presence === "focus" || body.presence === "busy") {
          snap.me.presence = body.presence;
        }
        if (Array.isArray(body.publicBotIds)) {
          snap.me.publicBotIds = [
            ...new Set(body.publicBotIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)),
          ];
        }
        return { ok: true, me: snap.me };
      });
    },

    patchThread(
      threadId: string,
      body: {
        pinned?: boolean;
        hidden?: boolean;
        markRead?: boolean;
        unreadCount?: number;
        loopEnabled?: boolean;
        loopMaxRounds?: number | null;
      },
    ) {
      return store.mutate("thread_patched", (snap) => {
        const thread = snap.threads.find((t) => t.id === threadId);
        if (!thread) throw new Error(`Thread not found: ${threadId}`);
        if (typeof body.pinned === "boolean") thread.pinned = body.pinned;
        if (typeof body.hidden === "boolean") thread.hidden = body.hidden;
        if (typeof body.unreadCount === "number") thread.unreadCount = body.unreadCount;
        if (body.markRead) thread.unreadCount = 0;
        if (typeof body.loopEnabled === "boolean") thread.loopEnabled = body.loopEnabled;
        if ("loopMaxRounds" in body) {
          thread.loopMaxRounds =
            body.loopMaxRounds === null
              ? null
              : typeof body.loopMaxRounds === "number" && Number.isFinite(body.loopMaxRounds)
                ? Math.max(1, Math.min(100, Math.round(body.loopMaxRounds)))
                : thread.loopMaxRounds;
        }
        return { ok: true, thread };
      });
    },

    createEphemeralThread(body?: { botId?: string }) {
      return store.mutate("ephemeral_thread_created", (snap) => {
        const requestedBotId = typeof body?.botId === "string" && body.botId.trim() ? body.botId.trim() : null;
        let bot: Bot | undefined;
        if (requestedBotId) {
          bot = snap.bots.find((b) => b.id === requestedBotId);
          if (!bot) throw makeHttpError(404, `Bot not found: ${requestedBotId}`);
        } else {
          bot =
            (snap.me?.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : undefined) ??
            snap.bots.find((b) => !b.isRemoteFriendBot) ??
            snap.bots[0];
          if (!bot) throw makeHttpError(400, "No bot available for ephemeral thread");
        }
        const now = Date.now();
        const thread: ThreadSummary = {
          id: makeId("thr_eph"),
          kind: "bot_dm",
          targetId: bot.id,
          title: "临时只读会话",
          subtitle: `${bot.name} · 临时只读`,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "临时只读会话：不保存记忆、不修改文件、关闭即销毁",
          lastMessageAt: now,
          ephemeral: true,
          readOnly: true,
        };
        snap.threads.unshift(thread);
        snap.messagesByThread[thread.id] = [];
        return { ok: true, thread };
      });
    },

    deleteEphemeralThread(threadId: string) {
      return store.deleteEphemeralThreadFast(threadId);
    },

    markThreadRead(threadId: string, body?: { lastReadMessageId?: string | null; lastReadAt?: number }) {
      return store.mutate("thread_read_receipt", (snap) => {
        const thread = snap.threads.find((t) => t.id === threadId);
        if (!thread) throw makeHttpError(404, `Thread not found: ${threadId}`);
        thread.unreadCount = 0;
        const now = Date.now();
        const msgs = snap.messagesByThread[threadId] ?? [];
        const latestMsgId = msgs.length > 0 ? (msgs[msgs.length - 1]?.id ?? null) : null;
        const requestedMsgId =
          typeof body?.lastReadMessageId === "string" && body.lastReadMessageId.trim()
            ? body.lastReadMessageId.trim()
            : body?.lastReadMessageId === null
              ? null
              : latestMsgId;
        const requestedAt =
          typeof body?.lastReadAt === "number" && Number.isFinite(body.lastReadAt) && body.lastReadAt > 0
            ? body.lastReadAt
            : now;

        thread.readReceipts ??= {};
        const existing = thread.readReceipts[snap.me.id];
        const effectiveLastReadAt = existing ? Math.max(existing.lastReadAt, requestedAt) : requestedAt;
        const effectiveLastReadMessageId =
          existing && requestedAt < existing.lastReadAt && !body?.lastReadMessageId
            ? (existing.lastReadMessageId ?? requestedMsgId ?? null)
            : (requestedMsgId ?? existing?.lastReadMessageId ?? null);

        const receipt: ThreadReadReceipt = {
          userId: snap.me.id,
          userName: snap.me.name,
          avatar: snap.me.avatarUrl ?? null,
          lastReadMessageId: effectiveLastReadMessageId,
          lastReadAt: effectiveLastReadAt,
        };
        thread.readReceipts[snap.me.id] = receipt;
        return { ok: true as const, thread, receipt };
      });
    },

    pinMessage(messageId: string, body: { pinned?: boolean }) {
      return store.mutate("message_pinned", (snap) => {
        for (const msgs of Object.values(snap.messagesByThread)) {
          const msg = msgs.find((m) => m.id === messageId);
          if (msg) {
            msg.pinned = typeof body.pinned === "boolean" ? body.pinned : !msg.pinned;
            return { ok: true, message: msg };
          }
        }
        throw new Error(`Message not found: ${messageId}`);
      });
    },

    createProject(body: Partial<Project>) {
      return store.mutate("project_created", (snap) => {
        const now = Date.now();
        const id = body.id ?? makeId("proj");
        const name = body.name ?? "新项目";
        const mergedBotIds = Array.isArray(body.memberBotIds)
          ? [...new Set(body.memberBotIds)]
          : Array.isArray(body.botIds)
            ? [...new Set(body.botIds)]
            : [];
        assertOwnedBotChanges(snap, [], mergedBotIds);
        const memberFriendIds = Array.isArray(body.memberFriendIds) ? [...new Set(body.memberFriendIds)] : [];
        const incomingNorms = Array.isArray(body.normDocs) ? sanitizeNormDocs(body.normDocs, id, now) : undefined;
        const memSlot = incomingNorms?.find((d) => d.slot === "项目记忆");
        const sharedMarkdown =
          typeof body.sharedMarkdown === "string"
            ? body.sharedMarkdown
            : memSlot
              ? memSlot.content
              : `# ${name} 共享规范\n`;
        const defaultPerms = DEFAULT_TEAM_PERMISSIONS("me");
        const initialPerms: TeamPermissionsConfig = body.permissions
          ? {
              memberRoles: { ...defaultPerms.memberRoles, ...(body.permissions.memberRoles ?? {}) },
              memberGrants: { ...defaultPerms.memberGrants, ...(body.permissions.memberGrants ?? {}) },
              multisigRules: { ...defaultPerms.multisigRules, ...(body.permissions.multisigRules ?? {}) },
              customRules: Array.isArray(body.permissions.customRules) ? body.permissions.customRules : [],
              updatedAt: now,
            }
          : defaultPerms;
        const project: Project = {
          id,
          name,
          description: body.description ?? "",
          ...(body.avatarUrl !== undefined
            ? { avatarUrl: typeof body.avatarUrl === "string" && body.avatarUrl.trim() ? body.avatarUrl.trim() : null }
            : {}),
          ...(body.avatarIcon !== undefined
            ? { avatarIcon: typeof body.avatarIcon === "string" && body.avatarIcon.trim() ? body.avatarIcon.trim() : null }
            : {}),
          ...(body.avatarColor !== undefined
            ? { avatarColor: typeof body.avatarColor === "string" && body.avatarColor.trim() ? body.avatarColor.trim() : null }
            : {}),
          sharedMarkdown,
          memberFriendIds,
          botIds: mergedBotIds,
          memberBotIds: mergedBotIds,
          contentPolicy: {
            ...DEFAULT_PROJECT_POLICY,
            ...(body.contentPolicy ?? {}),
          },
          ownerNodeId: body.ownerNodeId ?? (snap.me.irohNodeId || null),
          permissions: initialPerms,
          createdAt: now,
          updatedAt: now,
        };
        project.normDocs = incomingNorms && incomingNorms.length > 0 ? incomingNorms : buildDefaultProjectNormDocs(project, now);
        snap.projects.push(project);
        enforceExclusiveBotProjectInvariant(snap);
        return { ok: true, project };
      });
    },

    patchProject(projectId: string, body: Partial<Project>) {
      return store.mutate("project_patched", (snap) => {
        const project = snap.projects.find((p) => p.id === projectId);
        if (!project) throw new Error(`Project not found: ${projectId}`);
        const now = Date.now();
        const prevPolicy = { ...DEFAULT_PROJECT_POLICY, ...(project.contentPolicy ?? {}) };
        const prevNormDocs = project.normDocs;
        const prevMemberFriendIds = [...(project.memberFriendIds ?? [])];
        const prevBotIds = [...new Set([...(project.botIds ?? []), ...(project.memberBotIds ?? [])])];
        if (Array.isArray(body.memberBotIds)) {
          assertOwnedBotChanges(snap, prevBotIds, [...new Set(body.memberBotIds)]);
        } else if (Array.isArray(body.botIds)) {
          assertOwnedBotChanges(snap, prevBotIds, [...new Set(body.botIds)]);
        }
        Object.assign(project, body, { id: project.id, updatedAt: now });
        if ("avatarUrl" in body) {
          project.avatarUrl = typeof body.avatarUrl === "string" && body.avatarUrl.trim() ? body.avatarUrl.trim() : null;
        }
        if ("avatarIcon" in body) {
          project.avatarIcon = typeof body.avatarIcon === "string" && body.avatarIcon.trim() ? body.avatarIcon.trim() : null;
        }
        if ("avatarColor" in body) {
          project.avatarColor = typeof body.avatarColor === "string" && body.avatarColor.trim() ? body.avatarColor.trim() : null;
        }
        const cascadedGroupRemovals: Array<{ groupId: string; removedFriendIds: string[] }> = [];
        if (Array.isArray(body.memberFriendIds)) {
          project.memberFriendIds = [...new Set(body.memberFriendIds)];
          const nextMemberSet = new Set(project.memberFriendIds);
          const removedFriendIds = prevMemberFriendIds.filter((id) => !nextMemberSet.has(id));
          if (removedFriendIds.length > 0) {
            const removedSet = new Set(removedFriendIds);
            for (const group of snap.groups ?? []) {
              if (group.projectId !== project.id) continue;
              const matched = (group.memberFriendIds ?? []).filter((id) => removedSet.has(id));
              if (matched.length > 0) {
                group.memberFriendIds = group.memberFriendIds.filter((id) => !removedSet.has(id));
                group.updatedAt = now;
                cascadedGroupRemovals.push({ groupId: group.id, removedFriendIds: matched });
              }
            }
          }
        }
        if (Array.isArray(body.memberBotIds)) {
          const nextBots = [...new Set(body.memberBotIds)];
          project.memberBotIds = nextBots;
          project.botIds = nextBots;
        } else if (Array.isArray(body.botIds)) {
          const nextBots = [...new Set(body.botIds)];
          project.botIds = nextBots;
          project.memberBotIds = nextBots;
        }
        if (Array.isArray(body.normDocs)) {
          project.normDocs = sanitizeNormDocs(body.normDocs, project.id, now);
          const memDoc = project.normDocs.find((d) => d.slot === "项目记忆");
          if (memDoc && typeof body.sharedMarkdown !== "string") {
            project.sharedMarkdown = memDoc.content;
          }
        } else {
          project.normDocs = prevNormDocs;
          if (typeof body.sharedMarkdown === "string") {
            project.sharedMarkdown = body.sharedMarkdown;
            if (Array.isArray(project.normDocs)) {
              const memDoc = project.normDocs.find((d) => d.slot === "项目记忆");
              if (memDoc) {
                memDoc.content = body.sharedMarkdown;
                memDoc.updatedAt = now;
              }
            }
          }
        }
        if (typeof body.sharedMarkdown === "string") {
          project.sharedMarkdown = body.sharedMarkdown;
        }
        if (body.contentPolicy) {
          project.contentPolicy = { ...prevPolicy, ...body.contentPolicy };
        }
        if ("customPermissions" in body) {
          project.customPermissions = sanitizeTeamCustomPermissions(body.customPermissions, now);
        }
        enforceExclusiveBotProjectInvariant(snap);
        return { ok: true, project, cascadedGroupRemovals };
      });
    },

    addProjectCustomPermission(
      projectId: string,
      body: Partial<TeamCustomPermission>,
    ) {
      return store.mutate("project_custom_permission_added", (snap) => {
        const project = snap.projects.find((p) => p.id === projectId);
        if (!project) throw makeHttpError(404, `Project not found: ${projectId}`);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name) throw makeHttpError(400, "Custom permission name is required");
        const now = Date.now();
        const [permission] = sanitizeTeamCustomPermissions([{ ...body, name, createdAt: now }], now);
        project.customPermissions = [...(project.customPermissions ?? []), permission!];
        project.updatedAt = now;
        return { ok: true, permission: permission!, project };
      });
    },

    deleteProjectCustomPermission(projectId: string, permId: string) {
      return store.mutate("project_custom_permission_deleted", (snap) => {
        const project = snap.projects.find((p) => p.id === projectId);
        if (!project) throw makeHttpError(404, `Project not found: ${projectId}`);
        const prev = project.customPermissions ?? [];
        const next = prev.filter((p) => p.id !== permId);
        if (next.length === prev.length) {
          throw makeHttpError(404, `Custom permission not found: ${permId}`);
        }
        project.customPermissions = next;
        project.updatedAt = Date.now();
        return { ok: true, deletedId: permId, project };
      });
    },

    patchProjectPermissions(
      projectId: string,
      body: Partial<TeamPermissionsConfig> & { permissions?: Partial<TeamPermissionsConfig> },
    ) {
      return store.mutate("project_permissions_patched", (snap) => {
        const project = snap.projects.find((p) => p.id === projectId);
        if (!project) throw new Error(`Project not found: ${projectId}`);
        const normProjOwner = normalizeNodeId(project.ownerNodeId);
        const normLocal = normalizeNodeId(snap.me.irohNodeId);
        const isExplicitLocalOwner =
          !normProjOwner ||
          project.ownerNodeId === "me" ||
          project.ownerNodeId === snap.me.id ||
          (Boolean(normLocal) && normProjOwner === normLocal);
        const actorRole = resolveTeamMemberRole(project, "me", snap.me.irohNodeId, snap.friends);
        if (!isExplicitLocalOwner && !canManageTeamMember(actorRole, null, "edit_permissions")) {
          throw makeHttpError(403, "仅团队主人或管理员可修改团队权限配置");
        }
        const now = Date.now();
        const incoming = body.permissions ?? body;
        const current = project.permissions ?? DEFAULT_TEAM_PERMISSIONS("me");
        const nextGrants: Record<string, TeamPermissionDomain[]> = { ...(current.memberGrants ?? {}) };
        if (incoming.memberGrants && typeof incoming.memberGrants === "object") {
          for (const [k, domains] of Object.entries(incoming.memberGrants)) {
            if (!Array.isArray(domains)) continue;
            nextGrants[k] = [
              ...new Set(domains.filter((d): d is TeamPermissionDomain => VALID_TEAM_DOMAINS.has(d as TeamPermissionDomain))),
            ];
          }
        }
        const nextMultisig: TeamPermissionsConfig["multisigRules"] =
          incoming.multisigRules !== undefined && incoming.multisigRules && typeof incoming.multisigRules === "object"
            ? {}
            : { ...(current.multisigRules ?? {}) };
        if (incoming.multisigRules && typeof incoming.multisigRules === "object") {
          for (const [domain, rule] of Object.entries(incoming.multisigRules)) {
            if (!VALID_TEAM_DOMAINS.has(domain as TeamPermissionDomain)) continue;
            if (!rule || typeof rule !== "object" || Number(rule.requiredApprovals) < 2) {
              delete nextMultisig[domain as TeamPermissionDomain];
            } else {
              nextMultisig[domain as TeamPermissionDomain] = {
                requiredApprovals: Math.max(2, Math.floor(Number(rule.requiredApprovals))),
                ...(Array.isArray(rule.approverIds)
                  ? { approverIds: [...new Set(rule.approverIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0))] }
                  : {}),
              };
            }
          }
        }
        const nextCustomRules = Array.isArray(incoming.customRules)
          ? incoming.customRules
              .filter((r) => r && typeof r === "object" && typeof r.text === "string" && r.text.trim().length > 0)
              .map((r) => ({
                id: typeof r.id === "string" && r.id.trim() ? r.id.trim() : makeId("rule"),
                text: r.text.trim(),
                requiredApprovals: Math.max(1, Math.floor(Number(r.requiredApprovals) || 1)),
              }))
          : (current.customRules ?? []);
        project.permissions = {
          memberRoles: { ...(current.memberRoles ?? { me: "owner" }) },
          memberGrants: nextGrants,
          multisigRules: nextMultisig,
          customRules: nextCustomRules,
          updatedAt: now,
        };
        project.updatedAt = now;
        return { ok: true, project, permissions: project.permissions };
      });
    },

    patchProjectRoles(
      projectId: string,
      body: { memberKey?: string; memberId?: string; role?: TeamRole; memberRoles?: Record<string, TeamRole> },
    ) {
      return store.mutate("project_roles_patched", (snap) => {
        const project = snap.projects.find((p) => p.id === projectId);
        if (!project) throw new Error(`Project not found: ${projectId}`);
        const actorRole = resolveTeamMemberRole(project, "me", snap.me.irohNodeId, snap.friends);
        if (!canManageTeamMember(actorRole, null, "set_role")) {
          throw makeHttpError(403, "仅团队主人可以修改成员角色");
        }
        const now = Date.now();
        const normLocal = normalizeNodeId(snap.me.irohNodeId);
        const current = project.permissions ?? DEFAULT_TEAM_PERMISSIONS("me");
        const nextRoles: Record<string, TeamRole> = { ...(current.memberRoles ?? { me: "owner" }) };

        const applyRole = (key: string, role: unknown) => {
          const cleanKey = key.trim();
          if (!cleanKey || cleanKey === "me") return;
          const normKey = normalizeNodeId(cleanKey);
          if (normLocal && normKey && normKey === normLocal) return;
          // Canonicalize raw/iroh nodeId to local friend.id when matching a known friend
          const matchedFriend = snap.friends.find(
            (f) => f.id === cleanKey || (normKey && normalizeNodeId(f.irohNodeId) === normKey),
          );
          const resolvedKey = matchedFriend ? matchedFriend.id : (normKey || cleanKey);
          if (role === "admin" || role === "member") {
            // Remove any stale duplicate nodeId key for the same friend
            if (matchedFriend) {
              const friendNorm = normalizeNodeId(matchedFriend.irohNodeId);
              for (const existingKey of Object.keys(nextRoles)) {
                if (existingKey !== resolvedKey && existingKey !== "me" && friendNorm && normalizeNodeId(existingKey) === friendNorm) {
                  delete nextRoles[existingKey];
                }
              }
            }
            nextRoles[resolvedKey] = role;
          }
        };

        if (body.memberRoles && typeof body.memberRoles === "object") {
          for (const [k, r] of Object.entries(body.memberRoles)) {
            applyRole(k, r);
          }
        }
        const singleKey = typeof body.memberKey === "string" ? body.memberKey : typeof body.memberId === "string" ? body.memberId : "";
        if (singleKey && body.role) {
          applyRole(singleKey, body.role);
        }

        nextRoles.me = "owner";
        project.permissions = {
          ...current,
          memberRoles: nextRoles,
          updatedAt: now,
        };
        project.updatedAt = now;
        return { ok: true, project, permissions: project.permissions };
      });
    },

    deleteProject(projectId: string) {
      return store.mutate("project_deleted", (snap) => {
        const project = snap.projects.find((p) => p.id === projectId);
        if (!project) throw new Error(`Project not found: ${projectId}`);
        const actorRole = resolveTeamMemberRole(project, "me", snap.me.irohNodeId, snap.friends);
        if (!canManageTeamMember(actorRole, null, "dissolve")) {
          throw makeHttpError(403, "仅主人可以解散群聊或团队");
        }
        const memberFriendIds = [...(project.memberFriendIds ?? [])];
        const groupIds = (snap.groups ?? []).filter((g) => g.projectId === projectId).map((g) => g.id);
        const projectName = project.name;
        snap.projects = snap.projects.filter((p) => p.id !== projectId);

        for (const group of snap.groups ?? []) {
          if (group.projectId === projectId) {
            group.projectId = null;
          }
        }
        for (const thread of snap.threads ?? []) {
          if (thread.projectId === projectId) {
            thread.projectId = null;
            thread.projectName = null;
          }
        }
        for (const bot of snap.bots ?? []) {
          if (bot.exclusiveProjectId === projectId) {
            bot.exclusiveProjectId = null;
          }
        }
        for (const doc of snap.docs ?? []) {
          if (doc.projectId === projectId) {
            doc.projectId = null;
          }
          if (Array.isArray(doc.grants)) {
            doc.grants = doc.grants.filter((g) => !(g.targetKind === "project" && g.targetId === projectId));
          }
        }
        for (const app of snap.miniApps ?? []) {
          if (app.projectId === projectId) {
            app.projectId = null;
          }
        }
        for (const folder of snap.mountedFolders ?? []) {
          if (folder.projectId === projectId) {
            folder.projectId = null;
          }
        }
        for (const routine of snap.routines ?? []) {
          if (routine.projectId === projectId) {
            routine.projectId = null;
          }
        }

        return { ok: true, deletedId: projectId, projectName, memberFriendIds, groupIds };
      });
    },

    createFriend(body: Partial<Friend>) {
      return store.mutate("friend_created", (snap) => {
        const now = Date.now();
        const incomingNodeId = body.irohNodeId ?? `iroh://${makeId("node")}`;
        const incomingRaw = normalizeNodeId(incomingNodeId);
        if (incomingRaw) {
          const existing = snap.friends.find((f) => normalizeNodeId(f.irohNodeId) === incomingRaw);
          if (existing) {
            existing.removedByPeer = false;
            existing.removedAt = undefined;
            if (incomingNodeId.length > (existing.irohNodeId?.length ?? 0)) {
              existing.irohNodeId = incomingNodeId;
            }
            if (typeof body.name === "string" && body.name.trim() && (!existing.name || existing.name === "新联系人")) {
              existing.name = body.name.trim();
            }
            if (typeof body.note === "string" && body.note.trim()) {
              existing.note = body.note.trim();
            }
            if (typeof body.avatarUrl === "string" && body.avatarUrl.trim()) {
              existing.avatarUrl = body.avatarUrl.trim();
            }
            let dm = snap.threads.find((t) => t.id === existing.dmThreadId);
            if (!dm) {
              dm = {
                id: existing.dmThreadId,
                kind: "friend_dm",
                targetId: existing.id,
                title: existing.name,
                subtitle: existing.note,
                pinned: false,
                hidden: false,
                unreadCount: 0,
                lastMessagePreview: "已重新添加好友",
                lastMessageAt: now,
              };
              snap.threads.push(dm);
            } else {
              dm.hidden = false;
              dm.title = existing.name;
            }
            snap.messagesByThread[existing.dmThreadId] ??= [];
            return { ok: true, friend: existing, alreadyExists: true };
          }
        }
        const id = body.id ?? makeId("fr");
        const dmThreadId = body.dmThreadId ?? `thr_dm_${id}`;
        const friend: Friend = {
          id,
          name: body.name ?? "新联系人",
          note: body.note ?? "",
          avatarUrl: body.avatarUrl ?? null,
          irohNodeId: incomingNodeId,
          status: body.status ?? "online",
          dmThreadId,
          addedAt: now,
        };
        snap.friends.push(friend);
        snap.threads.push({
          id: dmThreadId, kind: "friend_dm", targetId: id, title: friend.name, subtitle: friend.note,
          pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "已添加好友", lastMessageAt: now,
        });
        snap.messagesByThread[dmThreadId] = [];
        return { ok: true, friend, alreadyExists: false };
      });
    },

    patchFriend(friendId: string, body: Partial<Friend>) {
      return store.mutate("friend_patched", (snap) => {
        const friend = snap.friends.find((f) => f.id === friendId);
        if (!friend) throw new Error(`Friend not found: ${friendId}`);
        Object.assign(friend, body, { id: friend.id });
        const dm = snap.threads.find((t) => t.id === friend.dmThreadId);
        if (dm && body.name) dm.title = body.name;
        return { ok: true, friend };
      });
    },

    deleteFriend(friendId: string) {
      return store.mutate("friend_deleted", (snap) => {
        const friend = snap.friends.find((f) => f.id === friendId);
        if (!friend) throw new Error(`Friend not found: ${friendId}`);
        snap.friends = snap.friends.filter((f) => f.id !== friendId);
        const removedThreadIds = new Set<string>();
        snap.threads = snap.threads.filter((t) => {
          const isFriendDm = t.id === friend.dmThreadId || (t.kind === "friend_dm" && t.targetId === friendId);
          if (isFriendDm) removedThreadIds.add(t.id);
          return !isFriendDm;
        });
        for (const tid of removedThreadIds) {
          delete snap.messagesByThread[tid];
        }
        snap.needsYou = snap.needsYou.filter((n) => !removedThreadIds.has(n.threadId));
        snap.taskLines = (snap.taskLines ?? []).filter((t) => !removedThreadIds.has(t.threadId));
        snap.reviewDiffs = (snap.reviewDiffs ?? []).filter((r) => !removedThreadIds.has(r.threadId));
        for (const doc of snap.docs ?? []) {
          if (Array.isArray(doc.grants)) {
            doc.grants = doc.grants.filter((g) => !(g.targetKind === "friend" && g.targetId === friendId));
          }
        }
        for (const group of snap.groups) {
          group.memberFriendIds = group.memberFriendIds.filter((id) => id !== friendId);
        }
        for (const project of snap.projects) {
          project.memberFriendIds = project.memberFriendIds.filter((id) => id !== friendId);
        }
        for (const bot of snap.bots) {
          if (bot.callPolicy?.allowedCallers) {
            bot.callPolicy.allowedCallers = bot.callPolicy.allowedCallers.filter((id) => id !== friendId);
          }
        }
        return { ok: true, deletedId: friendId, irohNodeId: friend.irohNodeId };
      });
    },

    createGroup(body: Partial<Group>) {
      return store.mutate("group_created", (snap) => {
        const now = Date.now();
        const id = body.id ?? makeId("grp");
        const threadId = body.threadId ?? `thr_${id}`;
        const proj = body.projectId ? snap.projects.find((p) => p.id === body.projectId) : null;
        const memberFriendIds = Array.isArray(body.memberFriendIds) ? [...new Set(body.memberFriendIds)] : [];
        const isMultiHuman = memberFriendIds.length > 0;
        const defaultResponder: Group["defaultResponder"] = isMultiHuman
          ? { kind: "mention_only" }
          : (body.defaultResponder ?? { kind: "auto" });
        const recipientRouting: Group["recipientRouting"] = isMultiHuman
          ? (body.recipientRouting && body.recipientRouting !== "auto" ? body.recipientRouting : "by_member")
          : (body.recipientRouting ?? (defaultResponder.kind === "auto" ? "auto" : "by_member"));
        const initialBotIds = body.memberBotIds ?? (snap.bots[0] ? [snap.bots[0].id] : []);
        assertOwnedBotChanges(snap, [], initialBotIds);
        const group: Group = {
          id,
          name: body.name ?? "新建讨论群",
          projectId: body.projectId ?? null,
          ownerNodeId: body.ownerNodeId ?? (snap.me.irohNodeId || null),
          memberFriendIds,
          memberBotIds: initialBotIds,
          defaultResponder,
          recipientRouting,
          workflowMode: body.workflowMode ?? "chat",
          approvalPolicy: normalizeApprovalPolicy(body.approvalPolicy) ?? "auto_internal",
          ...(normalizeWorkflowTopMode(body.workflowTopMode)
            ? { workflowTopMode: normalizeWorkflowTopMode(body.workflowTopMode) }
            : {}),
          ...(typeof body.specEnabled === "boolean" ? { specEnabled: body.specEnabled } : {}),
          ...(Array.isArray(body.activeSkillIds)
            ? { activeSkillIds: body.activeSkillIds.map((s) => String(s).trim()).filter(Boolean) }
            : {}),
          ...(typeof body.requirePlanApproval === "boolean" ? { requirePlanApproval: body.requirePlanApproval } : {}),
          ...(body.activeWorkflowId !== undefined ? { activeWorkflowId: body.activeWorkflowId } : {}),
          ...(body.activeRhythmId !== undefined ? { activeRhythmId: body.activeRhythmId } : {}),
          ...(body.discussionState !== undefined ? { discussionState: normalizeDiscussionState(body.discussionState) } : {}),
          ...(Array.isArray(body.normDocs) ? { normDocs: sanitizeNormDocs(body.normDocs, id, now) } : {}),
          ...(body.thinkingPresetId !== undefined ? { thinkingPresetId: body.thinkingPresetId } : {}),
          threadId,
          createdAt: now,
        };
        snap.groups.push(group);
        snap.threads.unshift({
          id: threadId, kind: "group", targetId: id, title: group.name,
          projectId: group.projectId, projectName: proj?.name ?? null,
          pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "群聊已创建", lastMessageAt: now,
        });
        snap.messagesByThread[threadId] = [];
        return { ok: true, group, threadId };
      });
    },

    patchGroup(groupId: string, body: Partial<Group>) {
      return store.mutate("group_patched", (snap) => {
        const group = snap.groups.find((g) => g.id === groupId);
        if (!group) throw new Error(`Group not found: ${groupId}`);
        const now = Date.now();
        const prevNormDocs = group.normDocs;
        const prevSharedScreen = group.sharedScreen;
        if (Array.isArray(body.memberBotIds)) {
          const parentProj = group.projectId ? snap.projects.find((p) => p.id === group.projectId) : null;
          const isGroupOwner = canDissolveGroup(group, parentProj, snap.me.irohNodeId, "me", snap.friends);
          assertOwnedBotChanges(snap, group.memberBotIds ?? [], body.memberBotIds, {
            allowRemoveRemoteBots: isGroupOwner,
          });
        }
        Object.assign(group, body, { id: group.id });
        if ("projectId" in body) {
          group.projectId =
            typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null;
        }
        if (Array.isArray(body.memberFriendIds)) {
          group.memberFriendIds = [...new Set(body.memberFriendIds)];
        }
        if ("activeWorkflowId" in body) {
          group.activeWorkflowId = body.activeWorkflowId ?? null;
        }
        if ("activeRhythmId" in body) {
          group.activeRhythmId = body.activeRhythmId ?? null;
        }
        if ("approvalPolicy" in body) {
          const nextPolicy = normalizeApprovalPolicy(body.approvalPolicy);
          if (nextPolicy) {
            group.approvalPolicy = nextPolicy;
          }
        }
        if ("loopEnabled" in body && typeof body.loopEnabled === "boolean") {
          group.loopEnabled = body.loopEnabled;
        }
        if ("muted" in body && typeof body.muted === "boolean") {
          group.muted = body.muted;
        }
        if ("loopMaxRounds" in body) {
          group.loopMaxRounds =
            body.loopMaxRounds === null
              ? null
              : typeof body.loopMaxRounds === "number" && Number.isFinite(body.loopMaxRounds)
                ? Math.max(1, Math.min(100, Math.round(body.loopMaxRounds)))
                : group.loopMaxRounds;
        }
        if ("discussionState" in body) {
          group.discussionState = normalizeDiscussionState(body.discussionState);
          if (!("workflowTopMode" in body)) {
            if (group.discussionState?.enabled) {
              group.workflowTopMode = "discuss";
            } else if (group.workflowTopMode === "discuss") {
              group.workflowTopMode = "none";
            }
          }
        }
        if ("workflowTopMode" in body) {
          const nextTopMode = normalizeWorkflowTopMode(body.workflowTopMode);
          if (nextTopMode) {
            group.workflowTopMode = nextTopMode;
            if (!("discussionState" in body)) {
              if (nextTopMode === "discuss") {
                group.discussionState = {
                  enabled: true,
                  style: group.discussionState?.style ?? "free",
                };
              } else if (group.discussionState?.enabled) {
                group.discussionState = {
                  ...group.discussionState,
                  enabled: false,
                };
              }
            }
          }
        }
        if ("sharedScreen" in body) {
          group.sharedScreen = sanitizeSharedScreenState(body.sharedScreen, prevSharedScreen, now);
        } else {
          group.sharedScreen = prevSharedScreen;
        }
        if ("recipientRouting" in body && body.recipientRouting) {
          group.recipientRouting = body.recipientRouting;
        } else if ("defaultResponder" in body && body.defaultResponder && !("recipientRouting" in body)) {
          if (body.defaultResponder.kind === "auto") group.recipientRouting = "auto";
          else if (group.recipientRouting === "auto") group.recipientRouting = "by_member";
        }
        // Multi-human group rule: whenever more than 1 human is in the group,
        // automatically cancel default bot responder so humans can chat freely.
        if (group.memberFriendIds.length > 0) {
          group.defaultResponder = { kind: "mention_only" };
          if (!group.recipientRouting || group.recipientRouting === "auto") {
            group.recipientRouting = "by_member";
          }
        }
        if (Array.isArray(body.normDocs)) {
          group.normDocs = sanitizeNormDocs(body.normDocs, group.id, now);
        } else {
          group.normDocs = prevNormDocs;
        }
        if ("thinkingPresetId" in body) {
          group.thinkingPresetId = body.thinkingPresetId ?? null;
        }
        if ("specEnabled" in body && typeof body.specEnabled === "boolean") {
          group.specEnabled = body.specEnabled;
        }
        if ("activeSkillIds" in body) {
          group.activeSkillIds = Array.isArray(body.activeSkillIds)
            ? body.activeSkillIds.map((s) => String(s).trim()).filter(Boolean)
            : [];
        }
        if ("workflowMode" in body && typeof body.workflowMode === "string" && body.workflowMode.trim()) {
          group.workflowMode = body.workflowMode.trim() as Group["workflowMode"];
        }
        group.updatedAt = now;
        const thread = snap.threads.find((t) => t.id === group.threadId);
        if (thread) {
          if (body.name) thread.title = body.name;
          if ("projectId" in body) {
            thread.projectId = group.projectId ?? null;
            thread.projectName = group.projectId
              ? (snap.projects.find((p) => p.id === group.projectId)?.name ?? null)
              : null;
          }
        }
        return { ok: true, group };
      });
    },

    patchGroupSharedScreen(groupId: string, body: Partial<GroupSharedScreenState> | null) {
      return store.mutate("group_shared_screen_updated", (snap) => {
        const group = snap.groups.find((g) => g.id === groupId);
        if (!group) throw new Error(`Group not found: ${groupId}`);
        const now = Date.now();
        group.sharedScreen = sanitizeSharedScreenState(body, group.sharedScreen, now);
        return { ok: true, group, sharedScreen: group.sharedScreen };
      });
    },

    deleteGroup(groupId: string) {
      return store.mutate("group_deleted", (snap) => {
        const group = snap.groups.find((g) => g.id === groupId);
        if (!group) throw new Error(`Group not found: ${groupId}`);
        const parentProj = group.projectId ? snap.projects.find((p) => p.id === group.projectId) : null;
        if (!canDissolveGroup(group, parentProj, snap.me.irohNodeId, "me", snap.friends)) {
          throw makeHttpError(403, "仅主人可以解散群聊或团队");
        }
        const memberFriendIds = [...(group.memberFriendIds ?? [])];
        const groupName = group.name;
        snap.groups = snap.groups.filter((g) => g.id !== groupId);
        const removedThreadIds = new Set<string>();
        snap.threads = snap.threads.filter((t) => {
          const isGroupThread = t.id === group.threadId || (t.kind === "group" && t.targetId === groupId);
          if (isGroupThread) removedThreadIds.add(t.id);
          return !isGroupThread;
        });
        for (const tid of removedThreadIds) {
          delete snap.messagesByThread[tid];
        }
        snap.needsYou = snap.needsYou.filter((n) => !removedThreadIds.has(n.threadId));
        snap.taskLines = (snap.taskLines ?? []).filter((t) => !removedThreadIds.has(t.threadId));
        snap.reviewDiffs = (snap.reviewDiffs ?? []).filter((r) => !removedThreadIds.has(r.threadId));
        for (const doc of snap.docs ?? []) {
          if (doc.groupId === groupId) {
            doc.groupId = null;
          }
          if (Array.isArray(doc.grants)) {
            doc.grants = doc.grants.filter((g) => !((g.targetKind as string) === "group" && g.targetId === groupId));
          }
        }
        for (const app of snap.miniApps ?? []) {
          if (Array.isArray(app.automations)) {
            for (const auto of app.automations) {
              if (auto.targetThreadId && removedThreadIds.has(auto.targetThreadId)) {
                auto.targetThreadId = undefined;
              }
            }
          }
        }
        for (const routine of snap.routines ?? []) {
          if (routine.targetGroupId === groupId) {
            routine.targetGroupId = null;
          }
          const rWithThread = routine as typeof routine & { targetThreadId?: string | null };
          if (rWithThread.targetThreadId && removedThreadIds.has(rWithThread.targetThreadId)) {
            rWithThread.targetThreadId = null;
          }
        }
        return { ok: true, deletedId: groupId, groupName, memberFriendIds };
      });
    },

    leaveGroup(groupId: string) {
      return store.mutate("group_left", (snap) => {
        const group = snap.groups.find((g) => g.id === groupId);
        if (!group) throw new Error(`Group not found: ${groupId}`);
        const memberFriendIds = [...(group.memberFriendIds ?? [])];
        const groupName = group.name;
        snap.groups = snap.groups.filter((g) => g.id !== groupId);
        const removedThreadIds = new Set<string>();
        snap.threads = snap.threads.filter((t) => {
          const isGroupThread = t.id === group.threadId || (t.kind === "group" && t.targetId === groupId);
          if (isGroupThread) removedThreadIds.add(t.id);
          return !isGroupThread;
        });
        for (const tid of removedThreadIds) {
          delete snap.messagesByThread[tid];
        }
        snap.needsYou = snap.needsYou.filter((n) => !removedThreadIds.has(n.threadId));
        snap.taskLines = (snap.taskLines ?? []).filter((t) => !removedThreadIds.has(t.threadId));
        snap.reviewDiffs = (snap.reviewDiffs ?? []).filter((r) => !removedThreadIds.has(r.threadId));
        for (const doc of snap.docs ?? []) {
          if (doc.groupId === groupId) {
            doc.groupId = null;
          }
          if (Array.isArray(doc.grants)) {
            doc.grants = doc.grants.filter((g) => !((g.targetKind as string) === "group" && g.targetId === groupId));
          }
        }
        for (const app of snap.miniApps ?? []) {
          if (Array.isArray(app.automations)) {
            for (const auto of app.automations) {
              if (auto.targetThreadId && removedThreadIds.has(auto.targetThreadId)) {
                auto.targetThreadId = undefined;
              }
            }
          }
        }
        for (const routine of snap.routines ?? []) {
          if (routine.targetGroupId === groupId) {
            routine.targetGroupId = null;
          }
          const rWithThread = routine as typeof routine & { targetThreadId?: string | null };
          if (rWithThread.targetThreadId && removedThreadIds.has(rWithThread.targetThreadId)) {
            rWithThread.targetThreadId = null;
          }
        }
        return { ok: true, leftId: groupId, groupName, memberFriendIds };
      });
    },

    createBot(body: Partial<Bot>) {
      const sec = loadUserSettings(store).security;
      const connectedEngines = getEngineStatuses(store.dataDir, store).filter((e) => e.available);
      const preferredEngine = body.engine
        ? connectedEngines.find((e) => e.engine === body.engine)
        : connectedEngines[0];
      const resolvedEngine = body.engine ?? preferredEngine?.engine ?? "codex";
      const resolvedModel =
        typeof body.model === "string"
          ? body.model
          : (preferredEngine?.defaultModel ?? "");
      return store.mutate("bot_created", (snap) => {
        const now = Date.now();
        const id = body.id ?? makeId("bot");
        const dmThreadId = body.dmThreadId ?? `thr_${id}`;
        const defaultCallPolicy: Bot["callPolicy"] = {
          allowedCallers: ["*"],
          allowChatAndRead: sec.readDefaultAllow,
          allowDocAndSheetWrite: true,
          allowShellExecution: true,
          allowMiniAppWrite: true,
          allowBrowserControl: true,
          allowOsControl: true,
          exposeOwnerPrivateMemoryInGroups: false,
        };
        const bot: Bot = {
          id,
          name: body.name ?? "NewBot",
          title: body.title ?? "通用智能助手",
          ownerId: body.ownerId ?? snap.me.id,
          ownerName: body.ownerName ?? snap.me.name,
          ownerDeviceName: body.ownerDeviceName ?? snap.me.deviceName,
          ...(typeof body.isRemoteFriendBot === "boolean" ? { isRemoteFriendBot: body.isRemoteFriendBot } : {}),
          avatarShape: body.avatarShape ?? "squircle",
          avatarColor: body.avatarColor ?? "teal",
          avatarCrop: body.avatarCrop ?? "mascot",
          avatarUrl: body.avatarUrl ?? null,
          mascotExpression: body.mascotExpression ?? "idle",
          engine: resolvedEngine,
          model: resolvedModel,
          accountProfileId: body.accountProfileId ?? null,
          exclusiveProjectId: typeof body.exclusiveProjectId === "string" && body.exclusiveProjectId.trim() ? body.exclusiveProjectId.trim() : null,
          ...(body.runtimeTarget ? { runtimeTarget: body.runtimeTarget } : {}),
          memoryGeneral: body.memoryGeneral ?? "",
          memoryOwnerPrivate: body.memoryOwnerPrivate ?? "",
          systemPrompt: body.systemPrompt ?? `你是 ${body.name ?? "NewBot"}。`,
          callPolicy: body.callPolicy ? { ...defaultCallPolicy, ...body.callPolicy } : defaultCallPolicy,
          skillIds: Array.isArray(body.skillIds) ? [...new Set(body.skillIds)] : [],
          slashCommands: sanitizeSlashCommands(body.slashCommands),
          ...(typeof body.maxConcurrency === "number" && Number.isFinite(body.maxConcurrency)
            ? { maxConcurrency: Math.max(1, Math.min(10, Math.round(body.maxConcurrency))) }
            : {}),
          ...(typeof body.autoPatrolEnabled === "boolean"
            ? { autoPatrolEnabled: body.autoPatrolEnabled }
            : {}),
          busy: false,
          currentActivity: null,
          dmThreadId,
          createdAt: now,
        };
        snap.bots.push(bot);
        enforceExclusiveBotProjectInvariant(snap);
        snap.threads.push({
          id: dmThreadId, kind: "bot_dm", targetId: id, title: bot.name, subtitle: bot.model ? `${bot.title} · ${bot.model}` : bot.title,
          pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "Bot 已就绪", lastMessageAt: now,
        });
        snap.messagesByThread[dmThreadId] = [];
        return { ok: true, bot };
      });
    },

    /** First-run setup: your name, then your assistant, created as a bot whose chat is pinned at the top. */
    completeOnboarding(body: { myName?: string; assistant?: Partial<Bot> }) {
      const myName = (body.myName ?? "").trim();
      const a = body.assistant ?? {};
      const assistantName = (a.name ?? "").trim();
      if (!myName || !assistantName) return { ok: false, error: "需要你的名字和助理的名字" };
      if (store.getSnapshot().me.onboardedAt) return { ok: false, error: "已经设置过了" };
      store.mutate("me_named", (snap) => {
        snap.me.name = myName;
      });
      const connectedEngines = getEngineStatuses(store.dataDir, store).filter((e) => e.available);
      const primaryEngine = connectedEngines[0];
      const created = this.createBot({
        ...a,
        engine: a.engine ?? primaryEngine?.engine ?? "codex",
        model: typeof a.model === "string" ? a.model : (primaryEngine?.defaultModel ?? ""),
        name: assistantName,
        title: a.title ?? "我的助理",
        systemPrompt:
          a.systemPrompt ??
          `你是 ${assistantName}，${myName} 的个人助理，只为 ${myName} 一个人工作。你替他盯着所有需要他拍板的事，帮他整理、提醒、跑腿；回答简短直接。`,
      });
      return store.mutate("onboarded", (snap) => {
        snap.me.assistantBotId = created.bot.id;
        snap.me.onboardedAt = Date.now();
        const thread = snap.threads.find((t) => t.id === created.bot.dmThreadId);
        if (thread) {
          thread.pinned = true;
          thread.lastMessagePreview = `我是 ${assistantName}，有事随时叫我。`;
        }
        return { ok: true, assistantBotId: created.bot.id, threadId: created.bot.dmThreadId };
      });
    },

    patchBot(botId: string, body: Partial<Bot>) {
      return store.patchBotEntityFast(botId, (bot, dmThread, snap) => {
        if (bot.isRemoteFriendBot === true) {
          const REMOTE_MODEL_OVERRIDE_KEYS = new Set(["engine", "model", "effortLevel"]);
          const providedKeys = Object.keys(body).filter(
            (k) => (body as Record<string, unknown>)[k] !== undefined,
          );
          const onlyModelOverride =
            providedKeys.length > 0 && providedKeys.every((k) => REMOTE_MODEL_OVERRIDE_KEYS.has(k));
          if (!onlyModelOverride) {
            const err = new Error("这是好友的机器人，仅可调整模型/思考深度与协作，无法修改其他设置或删除") as Error & {
              status?: number;
            };
            err.status = 403;
            throw err;
          }
          if (body.engine !== undefined) bot.engine = body.engine;
          if (body.model !== undefined) bot.model = body.model;
          if (body.effortLevel !== undefined) bot.effortLevel = body.effortLevel;
          bot.localModelOverride = true;
          if (dmThread) {
            dmThread.subtitle = `${bot.title} · ${bot.model}`;
          }
          return { ok: true, bot: structuredClone(bot) };
        }
        const nextPolicy = body.callPolicy ? { ...bot.callPolicy, ...body.callPolicy } : { ...bot.callPolicy };
        const rawTopGuardrails = (body as Partial<Bot> & { customGuardrails?: BotGuardrailRule[] }).customGuardrails;
        if (rawTopGuardrails !== undefined) {
          nextPolicy.customGuardrails = sanitizeBotGuardrails(rawTopGuardrails);
        } else if (body.callPolicy && "customGuardrails" in body.callPolicy) {
          nextPolicy.customGuardrails = sanitizeBotGuardrails(body.callPolicy.customGuardrails);
        }
        const nextSlashCommands =
          body.slashCommands !== undefined ? sanitizeSlashCommands(body.slashCommands) : bot.slashCommands;
        const nextSkillIds = Array.isArray(body.skillIds) ? [...new Set(body.skillIds)] : bot.skillIds;
        const prevMaxConcurrency = bot.maxConcurrency;
        const prevAutoPatrolEnabled = bot.autoPatrolEnabled;
        const { customGuardrails: _topGuardrails, ...cleanBotBody } = body as Partial<Bot> & {
          customGuardrails?: BotGuardrailRule[];
        };
        Object.assign(bot, cleanBotBody, {
          id: bot.id,
          callPolicy: nextPolicy,
          skillIds: nextSkillIds,
          ...(nextSlashCommands !== undefined ? { slashCommands: nextSlashCommands } : {}),
        });
        if ("maxConcurrency" in body) {
          const rawConc = Number(body.maxConcurrency);
          if (Number.isFinite(rawConc)) {
            bot.maxConcurrency = Math.max(1, Math.min(10, Math.round(rawConc)));
          } else {
            bot.maxConcurrency = prevMaxConcurrency;
          }
        }
        if ("autoPatrolEnabled" in body) {
          if (typeof body.autoPatrolEnabled === "boolean") {
            bot.autoPatrolEnabled = body.autoPatrolEnabled;
          } else {
            bot.autoPatrolEnabled = prevAutoPatrolEnabled;
          }
        }
        if ("accountProfileId" in body) {
          bot.accountProfileId = body.accountProfileId ?? null;
        }
        if ("exclusiveProjectId" in body) {
          if (isPersonalAssistantBot(snap, bot)) {
            bot.exclusiveProjectId = null;
          } else {
            bot.exclusiveProjectId =
              typeof body.exclusiveProjectId === "string" && body.exclusiveProjectId.trim()
                ? body.exclusiveProjectId.trim()
                : null;
          }
        }
        enforceSingleBotExclusiveProjectInvariant(snap, bot);
        if (dmThread) {
          dmThread.title = bot.name;
          dmThread.subtitle = `${bot.title} · ${bot.model}`;
        }
        return { ok: true, bot: structuredClone(bot) };
      });
    },

    deleteBot(botId: string) {
      return store.mutate("bot_deleted", (snap) => {
        const bot = snap.bots.find((b) => b.id === botId);
        if (!bot) throw new Error(`Bot not found: ${botId}`);
        if (bot.isRemoteFriendBot === true) {
          const err = new Error("这是好友的机器人，仅可调整模型/思考深度与协作，无法删除") as Error & { status?: number };
          err.status = 403;
          throw err;
        }
        snap.bots = snap.bots.filter((b) => b.id !== botId);
        const removedThreadIds = new Set<string>();
        snap.threads = snap.threads.filter((t) => {
          const isBotDm = t.id === bot.dmThreadId || (t.kind === "bot_dm" && t.targetId === botId);
          if (isBotDm) removedThreadIds.add(t.id);
          return !isBotDm;
        });
        for (const tid of removedThreadIds) {
          delete snap.messagesByThread[tid];
        }
        const validBotIds = new Set(snap.bots.map((b) => b.id));
        const affectedGroupIds: string[] = [];
        const now = Date.now();
        for (const group of snap.groups) {
          const hadBot = group.memberBotIds.includes(botId);
          const nextBotIds = [...new Set(group.memberBotIds.filter((id) => id !== botId && validBotIds.has(id)))];
          if (hadBot || nextBotIds.length !== group.memberBotIds.length) {
            group.memberBotIds = nextBotIds;
            if (hadBot) {
              group.updatedAt = now;
              affectedGroupIds.push(group.id);
            }
          }
          if (group.defaultResponder?.kind === "bot" && (group.defaultResponder.botId === botId || !validBotIds.has(group.defaultResponder.botId))) {
            group.defaultResponder = group.memberFriendIds.length > 0 ? { kind: "mention_only" } : { kind: "auto" };
          }
        }
        for (const project of snap.projects) {
          project.botIds = project.botIds.filter((id) => id !== botId);
          if (Array.isArray(project.memberBotIds)) {
            project.memberBotIds = project.memberBotIds.filter((id) => id !== botId);
          }
        }
        for (const app of snap.miniApps ?? []) {
          if (Array.isArray(app.permissions?.allowedBotIds)) {
            app.permissions.allowedBotIds = app.permissions.allowedBotIds.filter((id) => id !== botId);
          }
        }
        snap.routines = snap.routines.filter((r) => r.botId !== botId);
        snap.taskLines = (snap.taskLines ?? []).filter((t) => !removedThreadIds.has(t.threadId));
        snap.needsYou = snap.needsYou.filter((n) => n.botId !== botId && !removedThreadIds.has(n.threadId));
        if (snap.me.assistantBotId === botId) {
          snap.me.assistantBotId = null;
        }
        return { ok: true, deletedId: botId, affectedGroupIds };
      });
    },

    toggleMessageReaction(
      threadId: string,
      msgId: string,
      body: { emoji?: string; userId?: string; userName?: string; avatar?: string | null },
    ) {
      const emoji = typeof body.emoji === "string" ? body.emoji.trim() : "";
      if (!emoji || Array.from(emoji).length > 16 || emoji.length > 32) {
        return { ok: false as const, error: "Invalid emoji (must be non-empty and <= 16 chars)" };
      }
      return store.mutate("message_reaction_updated", (snap, helpers) => {
        const list = snap.messagesByThread[threadId];
        const message = list?.find((m) => m.id === msgId);
        if (!message) {
          return { ok: false as const, error: `Message not found: ${msgId}` };
        }
        const userId = (typeof body.userId === "string" && body.userId.trim()) ? body.userId.trim() : snap.me.id;
        const userName = (typeof body.userName === "string" && body.userName.trim()) ? body.userName.trim() : snap.me.name;
        const avatar = body.avatar !== undefined ? body.avatar : (snap.me.avatarUrl ?? null);
        const current = Array.isArray(message.reactions) ? [...message.reactions] : [];
        const existingIdx = current.findIndex((r) => r.emoji === emoji && r.userId === userId);
        if (existingIdx >= 0) {
          current.splice(existingIdx, 1);
        } else {
          current.push({
            emoji,
            userId,
            userName,
            avatar,
            createdAt: Date.now(),
          });
        }
        message.reactions = current;
        helpers.emitMessage(message);
        return { ok: true as const, message };
      });
    },
  };
}
