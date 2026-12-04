import type {
  AppBootstrapSnapshot,
  Bot,
  BotSlashCommand,
  Friend,
  Group,
  GroupSharedScreenState,
  Project,
  ProjectNormDoc,
  SharedScreenKind,
  UserProfile,
} from "@3pace/shared";
import { handleAssetAndStudioMutations } from "./crud-studio.ts";
import { type ThreePaceStore, buildDefaultProjectNormDocs } from "./db.ts";
import { makeId } from "./permissions.ts";
import { loadUserSettings } from "./runtime/settings-store.ts";

function enforceExclusiveBotProjectInvariant(snap: AppBootstrapSnapshot): void {
  for (const bot of snap.bots ?? []) {
    const rawExcl = typeof bot.exclusiveProjectId === "string" ? bot.exclusiveProjectId.trim() : "";
    bot.exclusiveProjectId = rawExcl || null;
    if (!bot.exclusiveProjectId) continue;

    const targetProj = (snap.projects ?? []).find((p) => p.id === bot.exclusiveProjectId);
    if (!targetProj) continue;

    for (const proj of snap.projects ?? []) {
      if (proj.id === targetProj.id) {
        const nextSet = new Set([...(proj.botIds ?? []), ...(proj.memberBotIds ?? []), bot.id]);
        const nextArr = [...nextSet];
        proj.botIds = nextArr;
        proj.memberBotIds = nextArr;
      } else {
        proj.botIds = (proj.botIds ?? []).filter((id) => id !== bot.id);
        if (Array.isArray(proj.memberBotIds)) {
          proj.memberBotIds = proj.memberBotIds.filter((id) => id !== bot.id);
        }
      }
    }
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

    patchThread(threadId: string, body: { pinned?: boolean; hidden?: boolean; markRead?: boolean; unreadCount?: number }) {
      return store.mutate("thread_patched", (snap) => {
        const thread = snap.threads.find((t) => t.id === threadId);
        if (!thread) throw new Error(`Thread not found: ${threadId}`);
        if (typeof body.pinned === "boolean") thread.pinned = body.pinned;
        if (typeof body.hidden === "boolean") thread.hidden = body.hidden;
        if (typeof body.unreadCount === "number") thread.unreadCount = body.unreadCount;
        if (body.markRead) thread.unreadCount = 0;
        return { ok: true, thread };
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
        const memberFriendIds = Array.isArray(body.memberFriendIds) ? [...new Set(body.memberFriendIds)] : [];
        const incomingNorms = Array.isArray(body.normDocs) ? sanitizeNormDocs(body.normDocs, id, now) : undefined;
        const memSlot = incomingNorms?.find((d) => d.slot === "项目记忆");
        const sharedMarkdown =
          typeof body.sharedMarkdown === "string"
            ? body.sharedMarkdown
            : memSlot
              ? memSlot.content
              : `# ${name} 共享规范\n`;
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
        if (Array.isArray(body.memberFriendIds)) {
          project.memberFriendIds = [...new Set(body.memberFriendIds)];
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
        enforceExclusiveBotProjectInvariant(snap);
        return { ok: true, project };
      });
    },

    deleteProject(projectId: string) {
      return store.mutate("project_deleted", (snap) => {
        const project = snap.projects.find((p) => p.id === projectId);
        if (!project) throw new Error(`Project not found: ${projectId}`);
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

        return { ok: true, deletedId: projectId };
      });
    },

    createFriend(body: Partial<Friend>) {
      return store.mutate("friend_created", (snap) => {
        const now = Date.now();
        const id = body.id ?? makeId("fr");
        const dmThreadId = body.dmThreadId ?? `thr_dm_${id}`;
        const friend: Friend = {
          id,
          name: body.name ?? "新联系人",
          note: body.note ?? "",
          avatarUrl: body.avatarUrl ?? null,
          irohNodeId: body.irohNodeId ?? `iroh://${makeId("node")}`,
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
        return { ok: true, friend };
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
        const defaultResponder = body.defaultResponder ?? { kind: "auto" };
        const recipientRouting =
          body.recipientRouting ?? (defaultResponder.kind === "auto" ? "auto" : "by_member");
        const group: Group = {
          id,
          name: body.name ?? "新建讨论群",
          projectId: body.projectId ?? null,
          memberFriendIds: body.memberFriendIds ?? [],
          memberBotIds: body.memberBotIds ?? (snap.bots[0] ? [snap.bots[0].id] : []),
          defaultResponder,
          recipientRouting,
          workflowMode: body.workflowMode ?? "chat",
          ...(typeof body.specEnabled === "boolean" ? { specEnabled: body.specEnabled } : {}),
          ...(Array.isArray(body.activeSkillIds)
            ? { activeSkillIds: body.activeSkillIds.map((s) => String(s).trim()).filter(Boolean) }
            : {}),
          ...(typeof body.requirePlanApproval === "boolean" ? { requirePlanApproval: body.requirePlanApproval } : {}),
          ...(body.activeWorkflowId !== undefined ? { activeWorkflowId: body.activeWorkflowId } : {}),
          ...(body.activeRhythmId !== undefined ? { activeRhythmId: body.activeRhythmId } : {}),
          ...(body.discussionState !== undefined ? { discussionState: body.discussionState } : {}),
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
        Object.assign(group, body, { id: group.id });
        if ("activeWorkflowId" in body) {
          group.activeWorkflowId = body.activeWorkflowId ?? null;
        }
        if ("activeRhythmId" in body) {
          group.activeRhythmId = body.activeRhythmId ?? null;
        }
        if ("discussionState" in body) {
          group.discussionState = body.discussionState ?? null;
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
        return { ok: true, deletedId: groupId };
      });
    },

    createBot(body: Partial<Bot>) {
      const sec = loadUserSettings(store).security;
      return store.mutate("bot_created", (snap) => {
        const now = Date.now();
        const id = body.id ?? makeId("bot");
        const dmThreadId = body.dmThreadId ?? `thr_${id}`;
        const defaultCallPolicy: Bot["callPolicy"] = {
          allowedCallers: ["*"],
          allowChatAndRead: sec.readDefaultAllow,
          allowDocAndSheetWrite: true,
          allowShellExecution: true,
          allowMiniAppWrite: !sec.writeConfirmCard,
          allowBrowserControl: false,
          allowOsControl: false,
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
          engine: body.engine ?? "codex",
          model: body.model ?? "gpt-5.4",
          accountProfileId: body.accountProfileId ?? null,
          exclusiveProjectId: typeof body.exclusiveProjectId === "string" && body.exclusiveProjectId.trim() ? body.exclusiveProjectId.trim() : null,
          ...(body.runtimeTarget ? { runtimeTarget: body.runtimeTarget } : {}),
          memoryGeneral: body.memoryGeneral ?? "",
          memoryOwnerPrivate: body.memoryOwnerPrivate ?? "",
          systemPrompt: body.systemPrompt ?? `你是 ${body.name ?? "NewBot"}。`,
          callPolicy: body.callPolicy ? { ...defaultCallPolicy, ...body.callPolicy } : defaultCallPolicy,
          skillIds: Array.isArray(body.skillIds) ? [...new Set(body.skillIds)] : [],
          slashCommands: sanitizeSlashCommands(body.slashCommands),
          busy: false,
          currentActivity: null,
          dmThreadId,
          createdAt: now,
        };
        snap.bots.push(bot);
        enforceExclusiveBotProjectInvariant(snap);
        snap.threads.push({
          id: dmThreadId, kind: "bot_dm", targetId: id, title: bot.name, subtitle: `${bot.title} · ${bot.model}`,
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
      const created = this.createBot({
        ...a,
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
      return store.mutate("bot_patched", (snap) => {
        const bot = snap.bots.find((b) => b.id === botId);
        if (!bot) throw new Error(`Bot not found: ${botId}`);
        if (bot.isRemoteFriendBot === true) {
          const err = new Error("这是好友的机器人，仅可查看与协作，无法修改或删除") as Error & { status?: number };
          err.status = 403;
          throw err;
        }
        const nextPolicy = body.callPolicy ? { ...bot.callPolicy, ...body.callPolicy } : bot.callPolicy;
        const nextSlashCommands =
          body.slashCommands !== undefined ? sanitizeSlashCommands(body.slashCommands) : bot.slashCommands;
        const nextSkillIds = Array.isArray(body.skillIds) ? [...new Set(body.skillIds)] : bot.skillIds;
        Object.assign(bot, body, {
          id: bot.id,
          callPolicy: nextPolicy,
          skillIds: nextSkillIds,
          ...(nextSlashCommands !== undefined ? { slashCommands: nextSlashCommands } : {}),
        });
        if ("accountProfileId" in body) {
          bot.accountProfileId = body.accountProfileId ?? null;
        }
        if ("exclusiveProjectId" in body) {
          bot.exclusiveProjectId =
            typeof body.exclusiveProjectId === "string" && body.exclusiveProjectId.trim()
              ? body.exclusiveProjectId.trim()
              : null;
        }
        enforceExclusiveBotProjectInvariant(snap);
        const dmThread = snap.threads.find((t) => t.id === bot.dmThreadId);
        if (dmThread) {
          dmThread.title = bot.name;
          dmThread.subtitle = `${bot.title} · ${bot.model}`;
        }
        return { ok: true, bot };
      });
    },

    deleteBot(botId: string) {
      return store.mutate("bot_deleted", (snap) => {
        const bot = snap.bots.find((b) => b.id === botId);
        if (!bot) throw new Error(`Bot not found: ${botId}`);
        if (bot.isRemoteFriendBot === true) {
          const err = new Error("这是好友的机器人，仅可查看与协作，无法修改或删除") as Error & { status?: number };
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
        for (const group of snap.groups) {
          group.memberBotIds = group.memberBotIds.filter((id) => id !== botId);
          if (group.defaultResponder?.kind === "bot" && group.defaultResponder.botId === botId) {
            group.defaultResponder = { kind: "auto" };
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
        return { ok: true, deletedId: botId };
      });
    },
  };
}
