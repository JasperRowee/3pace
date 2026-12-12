import {
  type Bot,
  type BotTurnPhase,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
  type Message,
  type ThinkingModulePreset,
  type WorkflowExecutionMode,
} from "@3pace/shared";
import {
  LOCAL_USER_ID,
  resolveTurnPolicy as resolveKernelTurnPolicy,
  type TurnPolicy as KernelTurnPolicy,
} from "@3pace/kernel";
import {
  type TurnCompleteInfo,
  type TurnWorkflowSnapshot,
  recordSkillUsage,
  resolveTurnWorkflowSnapshot,
} from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";
import { checkBotCallPermission, makeId } from "../permissions.ts";
import { stampCapsuleReaders } from "../runtime/capsule-authz.ts";
import { loadUserSettings } from "../runtime/settings-store.ts";
import { stampPeerCapsule } from "../tool-doc-ops.ts";
import { buildTurnPolicyDirective, resolveTurnPolicy } from "./turn-policy.ts";
import {
  buildInvokedSkillsPromptPrefix,
  extractInvokedSkills,
  findBotMentionSpans,
  normalizeRepeatedMentions,
  parseSlashCommandInvocation,
} from "./routing.ts";
import { type PostThreadExecOptions, getP2pDispatchHooks } from "./types.ts";

export interface P2pBotTurnStatusStep {
  id: string;
  title: string;
  status: "pending" | "running" | "done" | "blocked";
  assigneeName?: string;
}

export interface P2pBotTurnStatusToolCall {
  id: string;
  name: string;
  summary?: string;
  status: "running" | "done" | "error";
}

export interface P2pBotTurnStatusPayload {
  threadId: string;
  groupId?: string | null;
  botId: string;
  botName: string;
  turnPhase: BotTurnPhase;
  currentActivity?: string | null;
  busy: boolean;
  messageId?: string | null;
  partialText?: string | null;
  errorText?: string | null;
  steps?: P2pBotTurnStatusStep[];
  toolCalls?: P2pBotTurnStatusToolCall[];
  startedAt?: number;
  at: number;
}

export interface P2pRemoteWakeupPayload {
  threadId: string;
  groupId?: string | null;
  messageId: string;
  botId: string;
  botName: string;
  requestedBy: string;
  requestedByName?: string;
  greenlight?: boolean;
  targetOwnerNodeId?: string | null;
}

type P2pWakeupPusher = (payload: P2pRemoteWakeupPayload) => Promise<unknown>;
const p2pWakeupPushers = new WeakMap<ThreePaceStore, P2pWakeupPusher>();

export function registerP2pWakeupPusher(store: ThreePaceStore, pusher: P2pWakeupPusher): void {
  p2pWakeupPushers.set(store, pusher);
}

export function pushWakeupToP2pIfRegistered(
  store: ThreePaceStore,
  payload: P2pRemoteWakeupPayload,
): void {
  const pusher = p2pWakeupPushers.get(store);
  if (!pusher) return;
  void pusher(payload).catch(() => {});
}

type P2pBotStatusPusher = (payload: P2pBotTurnStatusPayload) => Promise<unknown>;
const p2pBotStatusPushers = new WeakMap<ThreePaceStore, P2pBotStatusPusher>();

export function registerP2pBotStatusPusher(store: ThreePaceStore, pusher: P2pBotStatusPusher): void {
  p2pBotStatusPushers.set(store, pusher);
}

export function pushBotTurnStatusToP2pIfRegistered(
  store: ThreePaceStore,
  payload: P2pBotTurnStatusPayload,
): void {
  const pusher = p2pBotStatusPushers.get(store);
  if (!pusher) return;
  const snap = store.getSnapshotReadOnly();
  const thread = snap.threads.find((t) => t.id === payload.threadId);
  if (!thread) return;
  let groupId = payload.groupId ?? null;
  if (thread.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id);
    if (!group || group.memberFriendIds.length === 0) return;
    groupId = group.id;
  } else if (thread.kind !== "friend_dm") {
    return;
  }
  const bot = snap.bots.find((b) => b.id === payload.botId);
  if (bot?.isRemoteFriendBot) return;
  void pusher({ ...payload, groupId }).catch(() => {});
}

type P2pMessagePusher = (threadId: string, message: Message) => Promise<unknown>;
const p2pMessagePushers = new WeakMap<ThreePaceStore, P2pMessagePusher>();

export function registerP2pMessagePusher(store: ThreePaceStore, pusher: P2pMessagePusher): void {
  p2pMessagePushers.set(store, pusher);
}

export function pushMessageToP2pIfRegistered(
  store: ThreePaceStore,
  threadId: string,
  message: Message | null | undefined,
): void {
  if (!message || message.isRemoteFriend) return;
  const pusher = p2pMessagePushers.get(store);
  if (!pusher) return;
  const snap = store.getSnapshotReadOnly();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) return;
  if (thread.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id);
    if (!group || group.memberFriendIds.length === 0) return;
  } else if (thread.kind !== "friend_dm") {
    return;
  }
  const hasContent = Boolean(
    message.text?.trim() ||
      message.attachments?.length ||
      message.liveTaskCard ||
      message.actionCard ||
      message.blindResult ||
      message.skillShare,
  );
  if (!hasContent) return;
  void pusher(threadId, structuredClone(message)).catch(() => {});
}

export function pushCompletedBotMessageToP2p(store: ThreePaceStore, info: TurnCompleteInfo): void {
  const snap = store.getSnapshot();
  const botMsg = (snap.messagesByThread[info.threadId] ?? []).find((m) => m.id === info.botMessageId);
  if (!botMsg || botMsg.role !== "bot" || !botMsg.senderBotId || botMsg.isRemoteFriend) return;
  pushMessageToP2pIfRegistered(store, info.threadId, botMsg);
}

const KNOWN_PEER_AI_ENGINES = new Set<string>([
  "codex",
  "claude",
  "antigravity",
  "antigravity-acp",
  "gemini",
  "openai",
  "grok",
  "deepseek",
  "kimi",
  "qwen",
  "glm",
  "minimax",
  "muse",
  "step",
  "hunyuan",
  "doubao",
]);

function capPeerText(val: unknown, maxLen: number): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

function sanitizePeerRunContext(raw?: P2pPeerRunContext | null): P2pPeerRunContext | null {
  if (!raw || typeof raw !== "object") return null;
  const clean: P2pPeerRunContext = {};

  if (
    raw.workflowMode === "chat" ||
    raw.workflowMode === "orchestrated" ||
    raw.workflowMode === "solo" ||
    raw.workflowMode === "parallel" ||
    raw.workflowMode === "self_claim" ||
    raw.workflowMode === "blind"
  ) {
    clean.workflowMode = raw.workflowMode;
  }

  if (typeof raw.specEnabled === "boolean") clean.specEnabled = raw.specEnabled;
  if (typeof raw.requirePlanApproval === "boolean") clean.requirePlanApproval = raw.requirePlanApproval;
  if (typeof raw.thinkingPresetId === "string") {
    clean.thinkingPresetId = raw.thinkingPresetId.trim().slice(0, 80) || null;
  } else if (raw.thinkingPresetId === null) {
    clean.thinkingPresetId = null;
  }

  if (Array.isArray(raw.activeSkillIds)) {
    clean.activeSkillIds = raw.activeSkillIds
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .slice(0, 20)
      .map((id) => id.trim().slice(0, 80));
  }

  if (raw.botModelOverrides && typeof raw.botModelOverrides === "object") {
    const overrides: Record<string, P2pPeerBotModelOverride> = {};
    for (const [botId, ov] of Object.entries(raw.botModelOverrides).slice(0, 32)) {
      if (!ov || typeof ov !== "object") continue;
      const entry: P2pPeerBotModelOverride = {};
      if (typeof ov.engine === "string" && KNOWN_PEER_AI_ENGINES.has(ov.engine.trim())) {
        entry.engine = ov.engine.trim() as Bot["engine"];
      }
      if (typeof ov.model === "string" && ov.model.trim()) {
        entry.model = ov.model.trim().slice(0, 120);
      }
      if (
        ov.effortLevel === "low" ||
        ov.effortLevel === "medium" ||
        ov.effortLevel === "high" ||
        ov.effortLevel === "max" ||
        ov.effortLevel === "xhigh" ||
        ov.effortLevel === null
      ) {
        entry.effortLevel = ov.effortLevel;
      }
      if (entry.engine || entry.model || entry.effortLevel !== undefined) {
        overrides[botId.slice(0, 80)] = entry;
      }
    }
    if (Object.keys(overrides).length > 0) {
      clean.botModelOverrides = overrides;
    }
  }

  if (raw.rhythm && typeof raw.rhythm === "object") {
    clean.rhythm = {
      ...raw.rhythm,
      id: capPeerText(raw.rhythm.id, 80),
      name: capPeerText(raw.rhythm.name, 80) || "工作流",
      description: capPeerText(raw.rhythm.description, 240),
      ...(raw.rhythm.verifierModel ? { verifierModel: capPeerText(raw.rhythm.verifierModel, 80) } : {}),
    };
  } else if (raw.rhythm === null) {
    clean.rhythm = null;
  }

  if (raw.thinkingPreset && typeof raw.thinkingPreset === "object") {
    const cleanSlotMap: Record<string, string | null> = {};
    if (raw.thinkingPreset.slotSkillMap && typeof raw.thinkingPreset.slotSkillMap === "object") {
      for (const [k, v] of Object.entries(raw.thinkingPreset.slotSkillMap).slice(0, 20)) {
        const cleanKey = capPeerText(k, 80);
        if (!cleanKey) continue;
        cleanSlotMap[cleanKey] = typeof v === "string" && v.trim() ? capPeerText(v, 80) : null;
      }
    }
    clean.thinkingPreset = {
      ...raw.thinkingPreset,
      id: capPeerText(raw.thinkingPreset.id, 80),
      name: capPeerText(raw.thinkingPreset.name, 80) || "思维方案",
      description: capPeerText(raw.thinkingPreset.description, 240),
      slotSkillMap: cleanSlotMap,
    };
  } else if (raw.thinkingPreset === null) {
    clean.thinkingPreset = null;
  }

  if (raw.discussionState !== undefined) {
    clean.discussionState = raw.discussionState;
  }

  return clean;
}

export interface DispatchIncomingPeerBotsResult {
  dispatchedBotIds: string[];
  dispatchedBotNames: string[];
  botMessages: Message[];
}

export interface P2pPeerBotModelOverride {
  engine?: Bot["engine"];
  model?: string;
  effortLevel?: Bot["effortLevel"];
}

export interface P2pPeerRunContext {
  /** Caller's chosen model/engine/effort overrides for remote friend bots in this group. */
  botModelOverrides?: Record<string, P2pPeerBotModelOverride>;
  /** Caller's active workflow & thinking-module configuration for this group. */
  workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
  rhythm?: CoreWorkflowRhythm | null;
  specEnabled?: boolean;
  requirePlanApproval?: boolean;
  thinkingPresetId?: string | null;
  thinkingPreset?: ThinkingModulePreset | null;
  activeSkillIds?: string[];
  discussionState?: DiscussionChannelState | null;
}

export function dispatchIncomingPeerMessageToLocalBots(
  store: ThreePaceStore,
  threadId: string,
  incomingMsg: Message,
  execOpts?: PostThreadExecOptions,
  peerRunContext?: P2pPeerRunContext | null,
): DispatchIncomingPeerBotsResult {
  const {
    buildCoreRhythmDirective,
    buildThinkingDisciplineDirective,
    isBotAtConcurrencyCapacity,
    scheduleBotTurnWithHandoff,
  } = getP2pDispatchHooks();
  // a peer's capsule is read on behalf of the verified peer only (its own stamp is discarded)
  if (incomingMsg.contextCapsule) {
    incomingMsg.contextCapsule = stampPeerCapsule(
      incomingMsg.contextCapsule,
      incomingMsg.senderFriendId || incomingMsg.senderUserId || "",
    );
  }
  // Never trigger on bot-authored or system messages to prevent P2P bot loops.
  const isHumanAuthor =
    !incomingMsg.senderBotId &&
    incomingMsg.role !== "system" &&
    (incomingMsg.isRemoteFriend === true || incomingMsg.role === "user");
  if (!isHumanAuthor) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread || thread.kind !== "group") {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }
  const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId);
  if (!group || group.removedByPeer) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const allGroupBots = snap.bots.filter((b) => group.memberBotIds.includes(b.id));
  const localGroupBots = allGroupBots.filter((b) => b.isRemoteFriendBot !== true);
  if (localGroupBots.length === 0) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const matchedBots: Bot[] = [];
  const matchedIds = new Set<string>();
  const addMatched = (bot: Bot | undefined | null) => {
    if (!bot || bot.isRemoteFriendBot === true || matchedIds.has(bot.id)) return;
    matchedIds.add(bot.id);
    matchedBots.push(bot);
  };

  const rawText = incomingMsg.text ?? "";
  const normalizedText = normalizeRepeatedMentions(rawText);
  let hasExplicitBotMention = false;
  if (normalizedText.includes("@")) {
    // Match against all group bots first so longer remote bot names claim their spans
    // and cannot falsely match shorter local bot names.
    const spans = findBotMentionSpans(allGroupBots, normalizedText);
    for (const span of spans) {
      if (span.bot.isRemoteFriendBot !== true) {
        addMatched(span.bot);
        hasExplicitBotMention = true;
      }
    }
  }

  if (!hasExplicitBotMention && incomingMsg.replyToId) {
    const repliedMsg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === incomingMsg.replyToId);
    if (repliedMsg && repliedMsg.role === "bot" && repliedMsg.senderBotId) {
      const repliedBot = localGroupBots.find((b) => b.id === repliedMsg.senderBotId);
      addMatched(repliedBot);
    }
  }

  // Strict single-lead guard: without explicit `@bot` mentions, NEVER dispatch more than 1 local bot.
  if (!hasExplicitBotMention && matchedBots.length > 1) {
    matchedBots.length = 1;
  }

  if (matchedBots.length === 0) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const settings = loadUserSettings(store);
  const callerUserId = incomingMsg.senderFriendId || incomingMsg.senderUserId || "remote_friend";

  const allowedBots = matchedBots.filter((bot) => {
    const perm = checkBotCallPermission({
      bot,
      callerUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: true,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });
    return perm.allowed;
  });

  if (allowedBots.length === 0) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const assistantBotId = snap.me.assistantBotId;
  const busyElsewhereBots = allowedBots.filter(
    (b) => b.id !== assistantBotId && Boolean(b.busy && b.activeThreadId && b.activeThreadId !== threadId),
  );
  const availableBots = allowedBots.filter(
    (b) => b.id === assistantBotId || !(b.busy && b.activeThreadId && b.activeThreadId !== threadId),
  );
  if (busyElsewhereBots.length > 0) {
    store.mutate("bot_busy_elsewhere_notice", (s, helpers) => {
      const list = (s.messagesByThread[threadId] ??= []);
      const noticeAt = Date.now();
      for (const busyBot of busyElsewhereBots) {
        const noticeMsg: Message = {
          id: makeId("msg"),
          threadId,
          role: "system",
          kind: "text",
          text: `「${busyBot.name}」当前正在其他会话忙碌中，请稍后再试`,
          createdAt: noticeAt,
        };
        list.push(noticeMsg);
        helpers.emitMessage(noticeMsg);
      }
    });
  }
  if (availableBots.length === 0) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const safePeerRunContext = sanitizePeerRunContext(peerRunContext);
  const slashInv = parseSlashCommandInvocation(snap, threadId, rawText);
  const invokedSkills = extractInvokedSkills(snap, rawText);
  const effectiveDiscussion =
    safePeerRunContext?.discussionState !== undefined
      ? safePeerRunContext.discussionState
      : (group.discussionState ?? null);
  const isGreenlightedByPeer = Boolean(effectiveDiscussion?.enabled && effectiveDiscussion.oneShotWriteUnlocked === true);
  const peerTurnPolicy = resolveTurnPolicy({
    userText: rawText,
    discussion: effectiveDiscussion,
    oneShotGreenlightGranted: isGreenlightedByPeer,
  });
  const isReadOnlyDiscussion = peerTurnPolicy.collaborationMode === "discuss";
  const turnReadOnly = peerTurnPolicy.readOnly;
  const discussionDirective = isReadOnlyDiscussion ? buildTurnPolicyDirective(peerTurnPolicy) : "";
  const peerKernelTurnPolicy: KernelTurnPolicy | undefined = safePeerRunContext?.rhythm
    ? resolveKernelTurnPolicy({
        mode:
          safePeerRunContext.requirePlanApproval === false
            ? "full_auto"
            : isReadOnlyDiscussion
              ? "read_only"
              : safePeerRunContext.requirePlanApproval === true ||
                  safePeerRunContext.rhythm.approvalMode === "on" ||
                  safePeerRunContext.rhythm.requirePlanApproval ||
                  safePeerRunContext.rhythm.execution === "confirm_first"
                ? "confirm_plan"
                : null,
        kind: "chat",
        initiatorId: callerUserId === snap.me.id ? LOCAL_USER_ID : callerUserId,
        initiatorIsBot: false,
        parentTurnId: null,
        limits: null,
      })
    : undefined;
  const rhythmDirective = safePeerRunContext?.rhythm
    ? buildCoreRhythmDirective(safePeerRunContext.rhythm, undefined, peerKernelTurnPolicy)
    : "";
  const turnWorkflowSnapshot: TurnWorkflowSnapshot | undefined = safePeerRunContext
    ? resolveTurnWorkflowSnapshot(snap, threadId, {
        workflowTopMode: isReadOnlyDiscussion ? "discuss" : "execute",
        discussion: effectiveDiscussion,
        workflowMode: safePeerRunContext.workflowMode,
        rhythm: safePeerRunContext.rhythm,
        specEnabled: safePeerRunContext.specEnabled,
        requirePlanApproval: safePeerRunContext.requirePlanApproval,
        thinkingPresetId: safePeerRunContext.thinkingPresetId,
        thinkingPreset: safePeerRunContext.thinkingPreset,
        activeSkillIds: safePeerRunContext.activeSkillIds,
      })
    : undefined;
  const thinkingDisciplineDirective = buildThinkingDisciplineDirective(snap, threadId, turnWorkflowSnapshot);
  if (invokedSkills.skills.length > 0) {
    recordSkillUsage(store, invokedSkills.skills.map((s) => s.id));
  }
  const useRealAsyncRun = Boolean(execOpts?.customRunner) || process.env.THREE_PACE_TEST_MODE !== "1";

  const dispatchedBotIds = availableBots.map((b) => b.id);
  const dispatchedBotNames = availableBots.map((b) => b.name);
  const botMessages: Message[] = [];

  // Immediately push lightweight "accepted" (已接单) feedback back to remote peer(s)
  const acceptedAt = Date.now();
  for (const bot of availableBots) {
    const isQueued = isBotAtConcurrencyCapacity(store, bot.id, { bypassStoreBusyCheck: true });
    pushBotTurnStatusToP2pIfRegistered(store, {
      threadId,
      groupId: group.id,
      botId: bot.id,
      botName: bot.name,
      turnPhase: isQueued ? "queued" : "accepted",
      currentActivity: isQueued ? "排队中" : "已接单",
      busy: true,
      at: acceptedAt,
    });
  }

  if (useRealAsyncRun) {
    const initialVisited = new Set(dispatchedBotIds);
    const leadBotId = availableBots[0]!.id;
    for (const bot of availableBots) {
      const matchedSlash = slashInv && slashInv.bot?.id === bot.id ? slashInv.matchedCommand : null;
      let effectivePrompt = matchedSlash && slashInv ? slashInv.expandedPrompt : rawText;
      const skillPrefix = invokedSkills.skills.length > 0 ? buildInvokedSkillsPromptPrefix(invokedSkills.skills, bot) : "";
      const prefixParts = [discussionDirective, rhythmDirective, thinkingDisciplineDirective, skillPrefix].filter(Boolean);
      if (prefixParts.length > 0) {
        effectivePrompt = `${prefixParts.join("\n\n")}\n\n${effectivePrompt}`;
      }
      const effectiveBot = structuredClone(bot);
      const modelOverride = safePeerRunContext?.botModelOverrides?.[bot.id];
      if (modelOverride) {
        if (modelOverride.engine && KNOWN_PEER_AI_ENGINES.has(modelOverride.engine)) {
          effectiveBot.engine = modelOverride.engine;
        }
        if (typeof modelOverride.model === "string" && modelOverride.model.trim()) {
          effectiveBot.model = modelOverride.model.trim().slice(0, 120);
        }
        if (modelOverride.effortLevel !== undefined) {
          effectiveBot.effortLevel = modelOverride.effortLevel;
        }
      }
      const placeholder = scheduleBotTurnWithHandoff(
        store,
        threadId,
        effectiveBot,
        structuredClone(incomingMsg),
        {
          isGroup: true,
          allowConcurrentInThread: true,
          promptText: effectivePrompt,
          workflowSnapshot: turnWorkflowSnapshot,
          readOnly: turnReadOnly,
          ...(isReadOnlyDiscussion ? { needsStartApproval: true, triggeredByUserId: callerUserId } : {}),
        },
        {
          handoffDepth: 0,
          visitedBotIds: new Set(initialVisited),
          senderUserId: callerUserId,
          // peer-supplied stamp is discarded: readable only on behalf of the transport-verified peer
          contextCapsule: stampCapsuleReaders(incomingMsg.contextCapsule ?? null, [callerUserId]),
          isDispatchMode: false,
          dispatchStrategy: "auto",
          leadBotId,
          parentTaskLineId: null,
          customRunner: execOpts?.customRunner,
        },
      );
      if (placeholder) {
        botMessages.push(placeholder);
      }
    }
    return { dispatchedBotIds, dispatchedBotNames, botMessages };
  }

  // Test mode (THREE_PACE_TEST_MODE === "1" without customRunner): generate deterministic replies and push via P2P.
  const createdReplies = store.mutate("p2p_peer_mention_bot_reply", (draft, helpers) => {
    const targetThread = draft.threads.find((t) => t.id === threadId);
    if (!targetThread) return [] as Message[];
    const replies: Message[] = [];
    for (const bot of availableBots) {
      const replyText = `${bot.name} 收到来自 ${incomingMsg.senderName || "好友"} 的消息（${rawText.slice(0, 60)}），已完成回复。`;
      const replyMsg: Message = {
        id: makeId("msg"),
        threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "text",
        text: replyText,
        replyToId: incomingMsg.id,
        contextCapsule: incomingMsg.contextCapsule ?? null,
        ...(isReadOnlyDiscussion ? { needsStartApproval: true, triggeredByUserId: callerUserId } : {}),
        createdAt: Date.now(),
      };
      (draft.messagesByThread[threadId] ??= []).push(replyMsg);
      targetThread.hidden = false;
      targetThread.lastMessagePreview = replyText.slice(0, 120);
      targetThread.lastMessageAt = replyMsg.createdAt;
      helpers.emitMessage(replyMsg);
      replies.push(replyMsg);
    }
    return replies;
  });

  for (const replyMsg of createdReplies) {
    pushMessageToP2pIfRegistered(store, threadId, replyMsg);
  }

  return { dispatchedBotIds, dispatchedBotNames, botMessages: createdReplies };
}

