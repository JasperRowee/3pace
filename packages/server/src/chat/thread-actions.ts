import {
  type ActionCardPayload,
  type AppBootstrapSnapshot,
  type Bot,
  type FileContextCapsule,
  type Message,
} from "@3pace/shared";
import { clearBotCliSessionsForThread, startThreadAiRun } from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";
import {
  checkBotCallPermission,
  createActionCardAndNeedsYou,
  makeId,
} from "../permissions.ts";
import {
  classifyMessagePushKind,
  formatTaskCardPushNotification,
  notifyPairedMobiles,
  shouldSkipMutedGroupNotification,
} from "../runtime/push-notify.ts";
import { loadUserSettings } from "../runtime/settings-store.ts";
import {
  type P2pRemoteWakeupPayload,
  pushMessageToP2pIfRegistered,
  pushWakeupToP2pIfRegistered,
} from "./p2p-bridge.ts";
import { isLocalUserEligibleApprover } from "./review-actions.ts";
import {
  enqueueBotTurn,
  runQueuedBotAiTurn,
  stopThreadAndClearQueues,
} from "./turn-queue.ts";
import { getPostThreadImpl, setPickMessageForBotImpl } from "./types.ts";

function cleanNeedsYouForRemovedMessages(snap: AppBootstrapSnapshot, removed: Message[]): void {
  if (!Array.isArray(snap.needsYou) || removed.length === 0) return;
  const removedCardIds = new Set<string>();
  const removedTaskLineIds = new Set<string>();
  for (const m of removed) {
    if (m.actionCard?.id) removedCardIds.add(m.actionCard.id);
    if (m.liveTaskCard?.taskLineId) removedTaskLineIds.add(m.liveTaskCard.taskLineId);
  }
  if (removedCardIds.size === 0 && removedTaskLineIds.size === 0) return;
  snap.needsYou = snap.needsYou.filter((n) => {
    if (n.actionCardId && removedCardIds.has(n.actionCardId)) return false;
    if (removedCardIds.has(n.id)) return false;
    if (n.taskLineId && removedTaskLineIds.has(n.taskLineId)) return false;
    for (const tlId of removedTaskLineIds) {
      if (n.id === `ny_task_${tlId}`) return false;
    }
    return true;
  });
}

export function deleteThreadMessage(store: ThreePaceStore, threadId: string, messageId: string) {
  return store.mutate("message_deleted", (snap) => {
    const list = snap.messagesByThread[threadId] ?? [];
    const removed = list.filter((m) => m.id === messageId);
    snap.messagesByThread[threadId] = list.filter((m) => m.id !== messageId);
    cleanNeedsYouForRemovedMessages(snap, removed);
    const thread = snap.threads.find((t) => t.id === threadId);
    if (thread) {
      const last = snap.messagesByThread[threadId]![snap.messagesByThread[threadId]!.length - 1];
      thread.lastMessagePreview = last ? last.text.slice(0, 120) : "";
    }
    return { ok: true, deletedId: messageId };
  });
}

export function retryOrEditThreadMessage(
  store: ThreePaceStore,
  threadId: string,
  messageId: string,
  newText?: string,
  /** Authenticated identity of whoever triggered the retry (HTTP route / verified peer); never from the body. */
  retry?: { retrierUserId?: string; retrierId?: string },
) {
  // Stop any in-flight AI runs and clear queued turns for this thread before mutating/retrying
  stopThreadAndClearQueues(store, threadId);

  let targetUserPrompt = "";
  let targetCapsule: FileContextCapsule | null = null;
  let targetAttachments: Message["attachments"] | undefined;
  let targetReplyToId: string | null | undefined;
  let targetBotId: string | undefined;

  store.mutate("message_retry_prepared", (snap) => {
    const list = snap.messagesByThread[threadId] ?? [];
    const idx = list.findIndex((m) => m.id === messageId);
    if (idx < 0) throw new Error(`Message not found: ${messageId}`);
    const target = list[idx]!;
    let removed: Message[] = [];

    if (target.role === "user") {
      targetUserPrompt = typeof newText === "string" && newText.trim() ? newText.trim() : target.text;
      targetCapsule = target.contextCapsule ?? null;
      targetAttachments = target.attachments ? structuredClone(target.attachments) : undefined;
      targetReplyToId = target.replyToId ?? null;
      // Remove this user message and any immediately trailing bot replies so postThreadMessage cleanly appends & re-runs
      let cutEnd = idx + 1;
      while (cutEnd < list.length && list[cutEnd]!.role === "bot") cutEnd += 1;
      removed = list.splice(idx, cutEnd - idx);
    } else {
      targetBotId = target.senderBotId;
      let userIdx = idx - 1;
      while (userIdx >= 0 && list[userIdx]!.role !== "user") userIdx -= 1;
      if (userIdx < 0) throw new Error("No preceding user message to retry");
      const userM = list[userIdx]!;
      targetUserPrompt = userM.text;
      targetCapsule = userM.contextCapsule ?? null;
      targetAttachments = userM.attachments ? structuredClone(userM.attachments) : undefined;
      targetReplyToId = userM.replyToId ?? null;
      removed = list.splice(userIdx, idx - userIdx + 1);
    }
    snap.messagesByThread[threadId] = list;
    cleanNeedsYouForRemovedMessages(snap, removed);
  });

  // Track 1: a retried capsule keeps its ORIGINAL server stamp and additionally requires the retrier; a capsule
  // that was never stamped stays unreadable (never re-stamped as the local owner).
  const originalReaders = (targetCapsule as FileContextCapsule | null)?.authorizedReaders;
  const stamped = Array.isArray(originalReaders) ? originalReaders.filter((r): r is string => typeof r === "string" && r.length > 0) : [];
  const capsuleReaders = stamped.length > 0 ? [...new Set([...stamped, ...((retry?.retrierUserId ?? retry?.retrierId) ? [(retry?.retrierUserId ?? retry?.retrierId)!] : [])])] : [];
  return getPostThreadImpl()(store, threadId, {
    text: targetUserPrompt,
    contextCapsule: targetCapsule,
    ...(targetAttachments?.length ? { attachments: targetAttachments } : {}),
    ...(targetReplyToId !== undefined ? { replyToId: targetReplyToId } : {}),
    ...(targetBotId ? { targetBotId } : {}),
  }, { capsuleReaders });
}

export const CONTEXT_COMPACT_DIVIDER_TEXT = "── 已压缩上下文以保持响应速度（历史聊天记录已完整保留）──";

export function clearOrCompactThread(store: ThreePaceStore, threadId: string, mode: "clear" | "compact") {
  if (mode === "clear") {
    stopThreadAndClearQueues(store, threadId);
  }
  clearBotCliSessionsForThread(threadId, store.dataDir);
  return store.mutate(`thread_${mode}`, (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const list = snap.messagesByThread[threadId] ?? [];

    if (mode === "clear") {
      snap.messagesByThread[threadId] = [];
      snap.needsYou = (snap.needsYou ?? []).filter((n) => n.threadId !== threadId);
      thread.contextSummary = null;
      thread.compactedAt = null;
      thread.compactedUpToMessageId = null;
      thread.lastMessagePreview = "对话记录已清空";
      thread.unreadCount = 0;
      return { ok: true, mode, remaining: 0 };
    }

    // Non-destructive Claude Code-style compaction: NEVER delete visible chat history!
    const nonDividerMsgs = list.filter(
      (m) =>
        !(
          m.role === "system" &&
          (m.text === CONTEXT_COMPACT_DIVIDER_TEXT || m.text.includes("已压缩上下文以保持响应速度"))
        ),
    );
    if (nonDividerMsgs.length <= 6) {
      return { ok: true, mode, remaining: list.length, compacted: false };
    }

    const head = nonDividerMsgs.slice(0, -6);
    const compactedUpTo = head[head.length - 1] ?? null;
    const prevUpToId = thread.compactedUpToMessageId ?? null;
    const prevIdx = prevUpToId ? head.findIndex((m) => m.id === prevUpToId) : -1;
    const incrementalHead = prevIdx >= 0 ? head.slice(prevIdx + 1) : head;

    const highlights = incrementalHead
      .filter((m) => m.role !== "system" && m.text.trim())
      .slice(-20)
      .map((m) => `- ${m.senderName || m.role}: ${m.text.replace(/\s+/g, " ").trim().slice(0, 140)}`);

    let nextSummary = highlights.join("\n");
    if (prevIdx >= 0 && thread.contextSummary?.trim()) {
      nextSummary = nextSummary
        ? `${thread.contextSummary.trim()}\n${nextSummary}`
        : thread.contextSummary.trim();
    }
    if (!nextSummary.trim()) {
      nextSummary = `已归档前序 ${head.length} 条对话记录。`;
    }
    if (nextSummary.length > 2400) {
      nextSummary = nextSummary.slice(-2400);
    }

    const now = Date.now();
    thread.contextSummary = nextSummary;
    thread.compactedAt = now;
    thread.compactedUpToMessageId = compactedUpTo?.id ?? null;

    // Silent compaction: update contextSummary/compactedAt/compactedUpToMessageId without inserting a visible system divider
    return {
      ok: true,
      mode,
      compacted: true,
      remaining: list.length,
      compactedCount: head.length,
      contextSummary: thread.contextSummary,
      compactedAt: thread.compactedAt,
      compactedUpToMessageId: thread.compactedUpToMessageId,
    };
  });
}

export function pickMessageForBot(
  store: ThreePaceStore,
  threadId: string,
  messageId: string,
  botId: string,
) {
  const settings = loadUserSettings(store);

  const tx = store.mutate("message_picked_for_bot", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    const targetMsg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === messageId);
    if (!targetMsg) throw new Error(`Message not found: ${messageId}`);

    const bot = snap.bots.find((b) => b.id === botId);
    if (!bot) throw new Error(`Bot not found: ${botId}`);

    const isGroup = thread.kind === "group";
    const callerUserId = targetMsg.senderUserId || snap.me.id;
    const botPerm = checkBotCallPermission({
      bot,
      callerUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: isGroup,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });

    if (!botPerm.allowed) {
      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId,
        bot,
        kind: "permission_confirm",
        surface: botPerm.surface,
        targetName: bot.name,
        actionSummary: botPerm.reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: thread.projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: "chat",
          summary: botPerm.reason,
        },
      });
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          botMessages: [cardRes.message],
          actionCard: cardRes.card,
        },
        deferred: null,
      };
    }

    if (bot.isRemoteFriendBot === true) {
      const groupForWakeup =
        thread.kind === "group"
          ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
          : undefined;
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          botMessages: [] as Message[],
          silentRemoteWakeup: true,
        },
        deferred: null,
        p2pSilentWakeup: {
          threadId,
          groupId: groupForWakeup?.id ?? null,
          messageId,
          botId: bot.id,
          botName: bot.name,
          requestedBy: snap.me.id,
          requestedByName: snap.me.name,
          targetOwnerNodeId: bot.ownerNodeId ?? null,
        } as P2pRemoteWakeupPayload,
      };
    }

    if (process.env.THREE_PACE_TEST_MODE !== "1") {
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          botMessages: [] as Message[],
        },
        deferred: {
          bot: structuredClone(bot),
          targetMsg: structuredClone(targetMsg),
          isGroup,
        },
      };
    }

    const replyText = `${bot.name} 收到指定消息（${targetMsg.text.slice(0, 60)}），已完成针对性回复。`;
    const replyMsg: Message = {
      id: makeId("msg"),
      threadId,
      role: "bot",
      senderBotId: bot.id,
      senderName: bot.name,
      kind: "text",
      text: replyText,
      replyToId: messageId,
      contextCapsule: targetMsg.contextCapsule ?? null,
      createdAt: Date.now(),
    };
    (snap.messagesByThread[threadId] ??= []).push(replyMsg);
    thread.hidden = false;
    thread.lastMessagePreview = replyText;
    thread.lastMessageAt = replyMsg.createdAt;
    helpers.emitMessage(replyMsg);

    return {
      response: {
        ok: true,
        botId: bot.id,
        messageId,
        replyToId: messageId,
        explicitBotId: bot.id,
        botMessages: [replyMsg],
      },
      deferred: null,
    };
  });

  if ("p2pSilentWakeup" in tx && tx.p2pSilentWakeup) {
    pushWakeupToP2pIfRegistered(store, tx.p2pSilentWakeup);
  }

  if ("botMessages" in tx.response && Array.isArray(tx.response.botMessages) && tx.response.botMessages.length > 0) {
    for (const syncBotMsg of tx.response.botMessages) {
      pushMessageToP2pIfRegistered(store, threadId, syncBotMsg);
    }
  }

  if ("actionCard" in tx.response && tx.response.actionCard) {
    const snapNow = store.getSnapshot();
    if (isLocalUserEligibleApprover(snapNow, tx.response.actionCard.eligibleApproverIds)) {
      void notifyPairedMobiles({ kind: "approval", threadId }, { baseDir: store.dataDir }).catch(() => {});
    }
  } else if ("botMessages" in tx.response && Array.isArray(tx.response.botMessages) && tx.response.botMessages.length > 0) {
    const snapNow = store.getSnapshot();
    const lastBotMsg = tx.response.botMessages[tx.response.botMessages.length - 1];
    const pushThread = snapNow.threads.find((t) => t.id === threadId);
    if (lastBotMsg?.kind === "task_card" || lastBotMsg?.liveTaskCard) {
      const cardPush = formatTaskCardPushNotification(lastBotMsg, {
        isGroup: pushThread?.kind === "group",
        threadTitle: pushThread?.title,
      });
      if (cardPush && !shouldSkipMutedGroupNotification(snapNow, threadId, cardPush.body, cardPush.kind)) {
        void notifyPairedMobiles(
          { kind: cardPush.kind, threadId, title: cardPush.title, body: cardPush.body },
          { baseDir: store.dataDir },
        ).catch(() => {});
      }
    } else {
      const lastText = lastBotMsg?.text;
      const pushKind = classifyMessagePushKind(lastText, snapNow.me.name);
      if (!shouldSkipMutedGroupNotification(snapNow, threadId, lastText, pushKind)) {
        const senderLabel = lastBotMsg?.senderName?.trim() || pushThread?.title || "3pace";
        const cleanPreview = (lastText ?? "").replace(/\s+/g, " ").trim().slice(0, 90) || "收到一条新消息";
        const pushTitle = pushThread?.kind === "group" && pushThread.title ? pushThread.title : senderLabel;
        const pushBody = pushThread?.kind === "group" ? `${senderLabel}：${cleanPreview}` : cleanPreview;
        void notifyPairedMobiles(
          { kind: pushKind, threadId, title: pushTitle, body: pushBody },
          { baseDir: store.dataDir },
        ).catch(() => {});
      }
    }
  }

  if (tx.deferred) {
    const { bot, targetMsg, isGroup } = tx.deferred;
    let immediatePlaceholder: Message | null = null;
    enqueueBotTurn(store, bot.id, threadId, () =>
      runQueuedBotAiTurn(
        store,
        {
          threadId,
          bot,
          userMsg: { ...targetMsg, id: messageId },
          isGroup,
          contextCapsule: targetMsg.contextCapsule ?? null,
          allowConcurrentInThread: true,
        },
        (placeholder) => {
          immediatePlaceholder = placeholder;
        },
      ),
    );
    if (immediatePlaceholder) {
      tx.response.botMessages.push(immediatePlaceholder);
    }
  }

  return tx.response;
}

/**
 * Recover the original user instruction for a stopped/interrupted bot message so the bot
 * resumes ITS OWN task rather than drifting onto another bot's newer topic in the same group.
 */
export function recoverOriginalUserMessageForBotMessage(
  threadMsgs: ReadonlyArray<Message>,
  targetMsg: Message,
  bot?: Pick<Bot, "id" | "name"> | null,
): Message | null {
  const byId = new Map<string, Message>();
  for (const m of threadMsgs) {
    byId.set(m.id, m);
  }

  // 1. Follow replyToId chain (up to 6 hops in case of chained retries/continuations)
  let cursor: Message | undefined = targetMsg;
  const visited = new Set<string>([targetMsg.id]);
  for (let hop = 0; hop < 6 && cursor?.replyToId; hop += 1) {
    if (visited.has(cursor.replyToId)) break;
    visited.add(cursor.replyToId);
    const parent = byId.get(cursor.replyToId);
    if (!parent) break;
    if (parent.role === "user" && (parent.text || "").trim().length > 0) {
      return parent;
    }
    cursor = parent;
  }

  // 2. Walk backwards from targetMsg's position (never forward!)
  const targetIdx = threadMsgs.findIndex((m) => m.id === targetMsg.id);
  const startIdx = targetIdx >= 0 ? targetIdx - 1 : threadMsgs.length - 1;
  const botNameLower = bot?.name?.trim().toLowerCase() ?? "";

  if (botNameLower) {
    for (let i = startIdx; i >= 0; i -= 1) {
      const m = threadMsgs[i]!;
      if (m.role !== "user") continue;
      const textLower = (m.text || "").toLowerCase();
      if (textLower.includes(`@${botNameLower}`) || textLower.includes(`＠${botNameLower}`)) {
        return m;
      }
    }
  }

  for (let i = startIdx; i >= 0; i -= 1) {
    const m = threadMsgs[i]!;
    if (m.role === "user" && (m.text || "").trim().length > 0) {
      return m;
    }
  }

  return null;
}

export function continueStoppedBotMessage(
  store: ThreePaceStore,
  threadId: string,
  opts: {
    messageId: string;
    botId?: string;
    reuseMessageId?: string;
    resumeMode?: "foreground" | "background";
    customPrompt?: string;
    customRunner?: Parameters<typeof startThreadAiRun>[1]["customRunner"];
  },
):
  | {
      ok: true;
      threadId: string;
      botId: string;
      continuedFromMessageId: string;
      originalUserMessageId: string | null;
      originalInstruction: string;
      continuationPrompt: string;
      botMessages: Message[];
      silentRemoteWakeup?: boolean;
      actionCard?: ActionCardPayload;
    }
  | { ok: false; status: number; error: string } {
  const settings = loadUserSettings(store);
  const messageId = opts.messageId.trim();

  const tx = store.mutate("bot_message_continued", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) {
      return { error: { ok: false as const, status: 404, error: `Thread not found: ${threadId}` } };
    }

    const threadMsgs = snap.messagesByThread[threadId] ?? [];
    const targetMsg = threadMsgs.find((m) => m.id === messageId);
    if (!targetMsg) {
      return { error: { ok: false as const, status: 404, error: `Message not found: ${messageId}` } };
    }

    const resolvedBotId =
      (typeof opts.botId === "string" && opts.botId.trim()) ||
      targetMsg.senderBotId ||
      targetMsg.liveTaskCard?.leadBotId ||
      (thread.kind === "bot_dm" ? thread.targetId : "");
    const bot = resolvedBotId ? snap.bots.find((b) => b.id === resolvedBotId) : undefined;
    if (!bot) {
      return {
        error: {
          ok: false as const,
          status: 404,
          error: `Bot not found for message ${messageId}`,
        },
      };
    }

    const isGroup = thread.kind === "group";
    const originalUserMsg = recoverOriginalUserMessageForBotMessage(threadMsgs, targetMsg, bot);
    const callerUserId = originalUserMsg?.senderUserId || targetMsg.senderUserId || snap.me.id;

    const botPerm = checkBotCallPermission({
      bot,
      callerUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: isGroup,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });

    const originalInstruction =
      originalUserMsg?.text?.trim() || targetMsg.liveTaskCard?.title?.trim() || "";
    const previousPartial = (targetMsg.text || "")
      .replace(/（?已手动停止[^）]*）?/g, "")
      .trim();
    const customPromptTrimmed = typeof opts.customPrompt === "string" ? opts.customPrompt.trim() : "";
    const continuationPrompt = customPromptTrimmed
      ? [
          customPromptTrimmed,
          originalInstruction ? `\n[原始用户请求]\n${originalInstruction}` : "",
          previousPartial
            ? `\n[上次中断前已输出的部分内容（供衔接参考）]\n${previousPartial.slice(0, 1500)}`
            : "",
        ]
          .filter(Boolean)
          .join("\n")
      : [
          "【系统指令：静默继续未完成的任务】",
          "你上一次针对以下用户原始请求的执行被中途停止（或中断）了。请直接从断点继续完成该原始任务，不要偏题到群里其他成员或后续无关的新话题，也不要重复已经完成的步骤。",
          originalInstruction ? `\n[原始用户请求]\n${originalInstruction}` : "",
          previousPartial
            ? `\n[上次中断前已输出的部分内容（供衔接参考）]\n${previousPartial.slice(0, 1500)}`
            : "",
        ]
          .filter(Boolean)
          .join("\n");

    if (!botPerm.allowed) {
      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId,
        bot,
        kind: "permission_confirm",
        surface: botPerm.surface,
        targetName: bot.name,
        actionSummary: botPerm.reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: thread.projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: "chat",
          summary: botPerm.reason,
        },
      });
      return {
        response: {
          ok: true as const,
          threadId,
          botId: bot.id,
          continuedFromMessageId: messageId,
          originalUserMessageId: originalUserMsg?.id ?? null,
          originalInstruction,
          continuationPrompt,
          botMessages: [cardRes.message],
          actionCard: cardRes.card,
        },
        deferred: null,
      };
    }

    if (bot.isRemoteFriendBot === true) {
      const groupForWakeup =
        thread.kind === "group"
          ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
          : undefined;
      return {
        response: {
          ok: true as const,
          threadId,
          botId: bot.id,
          continuedFromMessageId: messageId,
          originalUserMessageId: originalUserMsg?.id ?? null,
          originalInstruction,
          continuationPrompt,
          botMessages: [] as Message[],
          silentRemoteWakeup: true,
        },
        deferred: null,
        p2pSilentWakeup: {
          threadId,
          groupId: groupForWakeup?.id ?? null,
          messageId: originalUserMsg?.id ?? messageId,
          botId: bot.id,
          botName: bot.name,
          requestedBy: snap.me.id,
          requestedByName: snap.me.name,
          targetOwnerNodeId: bot.ownerNodeId ?? null,
        } as P2pRemoteWakeupPayload,
      };
    }

    const useRealAsyncRun = Boolean(opts.customRunner) || process.env.THREE_PACE_TEST_MODE !== "1";
    const anchorUserMsg = originalUserMsg ?? targetMsg;
    const wasPlainForegroundChat = targetMsg.kind === "text" && !targetMsg.liveTaskCard;
    const effectiveResumeMode: "foreground" | "background" =
      opts.resumeMode === "foreground" || opts.resumeMode === "background"
        ? opts.resumeMode
        : wasPlainForegroundChat
          ? "foreground"
          : "background";
    const effectiveReuseMessageId =
      typeof opts.reuseMessageId === "string" && opts.reuseMessageId.trim()
        ? opts.reuseMessageId.trim()
        : targetMsg.role === "bot"
          ? targetMsg.id
          : undefined;
    if (useRealAsyncRun) {
      return {
        response: {
          ok: true as const,
          threadId,
          botId: bot.id,
          continuedFromMessageId: messageId,
          originalUserMessageId: originalUserMsg?.id ?? null,
          originalInstruction,
          continuationPrompt,
          botMessages: [] as Message[],
        },
        deferred: {
          bot: structuredClone(bot),
          anchorUserMsg: structuredClone(anchorUserMsg),
          continuationPrompt,
          isGroup,
          reuseMessageId: effectiveReuseMessageId,
          resumeMode: effectiveResumeMode,
        },
      };
    }

    const replyText = `${bot.name} 已从断点静默继续原任务（${(originalInstruction || targetMsg.text).slice(0, 60)}）。`;
    const reuseTargetMsg = effectiveReuseMessageId
      ? threadMsgs.find((m) => m.id === effectiveReuseMessageId && m.role === "bot")
      : undefined;
    let replyMsg: Message;
    if (reuseTargetMsg) {
      reuseTargetMsg.text = replyText;
      (reuseTargetMsg as Message & { streaming?: boolean }).streaming = false;
      if (effectiveResumeMode === "foreground") {
        reuseTargetMsg.kind = "text";
        delete reuseTargetMsg.liveTaskCard;
        delete reuseTargetMsg.needsStartApproval;
      }
      replyMsg = reuseTargetMsg;
    } else {
      replyMsg = {
        id: makeId("msg"),
        threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "text",
        text: replyText,
        replyToId: originalUserMsg?.id ?? messageId,
        contextCapsule: anchorUserMsg.contextCapsule ?? null,
        createdAt: Date.now(),
      };
      (snap.messagesByThread[threadId] ??= []).push(replyMsg);
    }
    thread.hidden = false;
    thread.lastMessagePreview = replyText;
    thread.lastMessageAt = Date.now();
    helpers.emitMessage(replyMsg);

    return {
      response: {
        ok: true as const,
        threadId,
        botId: bot.id,
        continuedFromMessageId: messageId,
        originalUserMessageId: originalUserMsg?.id ?? null,
        originalInstruction,
        continuationPrompt,
        botMessages: [replyMsg],
      },
      deferred: null,
    };
  });

  if ("error" in tx && tx.error) {
    return tx.error;
  }

  if ("p2pSilentWakeup" in tx && tx.p2pSilentWakeup) {
    pushWakeupToP2pIfRegistered(store, tx.p2pSilentWakeup);
  }

  if (tx.response.botMessages.length > 0) {
    for (const syncBotMsg of tx.response.botMessages) {
      pushMessageToP2pIfRegistered(store, threadId, syncBotMsg);
    }
  }

  if (tx.deferred) {
    const { bot, anchorUserMsg, continuationPrompt, isGroup, reuseMessageId, resumeMode } = tx.deferred;
    const isBackgroundResume = resumeMode === "background";
    let immediatePlaceholder: Message | null = null;
    enqueueBotTurn(store, bot.id, threadId, () =>
      runQueuedBotAiTurn(
        store,
        {
          threadId,
          bot,
          userMsg: { ...anchorUserMsg, id: anchorUserMsg.id },
          promptText: continuationPrompt,
          isGroup,
          contextCapsule: anchorUserMsg.contextCapsule ?? null,
          allowConcurrentInThread: true,
          ...(reuseMessageId ? { reuseMessageId } : {}),
          resumeMode,
          trackTaskLine: isBackgroundResume,
          immediateLiveTaskCard: isBackgroundResume,
          ...(opts.customRunner ? { customRunner: opts.customRunner } : {}),
        },
        (placeholder) => {
          immediatePlaceholder = placeholder;
        },
      ),
    );
    if (immediatePlaceholder) {
      tx.response.botMessages.push(immediatePlaceholder);
    }
  }

  return tx.response;
}

setPickMessageForBotImpl(pickMessageForBot);
