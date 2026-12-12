import {
  type Bot,
  type CoreWorkflowRhythm,
  type Group,
  type Message,
  type WorkflowNetEdge,
  type WorkflowNetNode,
} from "@3pace/shared";
import {
  type TurnCompleteInfo,
  type TurnPermissionMode,
  type TurnWorkflowSnapshot,
  isThreadAiRunActive,
  resolveTurnWorkflowSnapshot,
  startThreadAiRun,
} from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";
import {
  checkBotCallPermission,
  createActionCardAndNeedsYou,
  makeId,
} from "../permissions.ts";
import { notifyAssignmentOutcome } from "../runtime/assignments.ts";
import {
  onLoopBotTurnFinished,
  registerLoopRoundDispatcher,
} from "../runtime/loop-engine.ts";
import { loadUserSettings } from "../runtime/settings-store.ts";
import {
  notifyBotCompletedForWakeups,
  registerWakeupDispatcher,
} from "../runtime/wakeups.ts";
import {
  buildDiscussionDirective,
  relockThreadOneShotGreenlight,
} from "./discussion.ts";
import { pushMessageToP2pIfRegistered } from "./p2p-bridge.ts";
import {
  clearActiveTurnPermission,
  registerActiveTurnPermission,
} from "./turn-policy.ts";
import {
  MAX_BOT_HANDOFF_HOPS,
  extractBotHandoffTargets,
  extractPerBotTaskInstructions,
  pickRespondingBot,
  sanitizeGroupNonMemberMentions,
} from "./routing.ts";
import {
  enqueueBotTurn,
  getBotMaxConcurrency,
  isPrimaryAssistantBot,
  mergeLiveTaskCardPayloads,
  runQueuedBotAiTurn,
} from "./turn-queue.ts";
import { type HandoffChainContext, type PostThreadExecOptions } from "./types.ts";

export interface CrossGroupDirective {
  kind: "dispatch" | "post_group";
  target: string;
  text: string;
}

export function extractCrossGroupDirectives(replyText: string): CrossGroupDirective[] {
  if (!replyText || !replyText.includes("[[")) return [];
  const results: CrossGroupDirective[] = [];
  const re = /^\s*\[\[\s*(dispatch|post_group)\s*[:：]\s*([^|\]]+?)\s*\|\s*([^\]]+?)\s*\]\]\s*$/gim;
  let match: RegExpExecArray | null;
  while ((match = re.exec(replyText)) !== null) {
    const kind = match[1]!.toLowerCase() === "dispatch" ? "dispatch" : "post_group";
    const target = match[2]!.trim();
    const text = match[3]!.trim();
    if (target && text) {
      results.push({ kind, target, text });
    }
  }
  return results;
}

export interface DispatchBotToThreadOptions {
  fromBotId: string;
  senderUserId?: string;
  targetThreadId?: string;
  targetGroupId?: string;
  targetGroupName?: string;
  text: string;
  workMode?: "chat" | "dispatch";
  dispatchStrategy?: string;
  handoffWorkflowMode?: "discuss" | "execute";
  /** Agent-to-agent routing target: "front" (fast read-only front-desk consult, never blocks worker) vs "worker" (background worker execution respecting single-thread queue) */
  target?: "front" | "worker";
  reportBackThreadId?: string;
  hopDepth?: number;
  customRunner?: PostThreadExecOptions["customRunner"];
}

export interface DispatchBotToThreadResult {
  ok: boolean;
  error?: string;
  threadId?: string;
  groupId?: string;
  groupName?: string;
  handoffWorkflowMode?: "discuss" | "execute";
  target?: "front" | "worker";
  message?: Message;
  wokenBotIds?: string[];
  wokenBotNames?: string[];
}

export function dispatchBotToThread(
  store: ThreePaceStore,
  opts: DispatchBotToThreadOptions,
): DispatchBotToThreadResult {
  const hopDepth = opts.hopDepth ?? 0;
  if (hopDepth >= MAX_BOT_HANDOFF_HOPS) {
    return { ok: false, error: `已达到跨群派单最大跳数上限 (${MAX_BOT_HANDOFF_HOPS})，已停止以防循环` };
  }

  const cleanText = (opts.text ?? "").trim();
  if (!cleanText) {
    return { ok: false, error: "派单消息内容不能为空" };
  }

  const settings = loadUserSettings(store);
  const workMode = opts.workMode ?? "dispatch";
  const handoffWorkflowMode: "discuss" | "execute" | undefined =
    opts.handoffWorkflowMode === "discuss" || opts.handoffWorkflowMode === "execute"
      ? opts.handoffWorkflowMode
      : undefined;
  const target: "front" | "worker" | undefined =
    opts.target === "front" || opts.target === "worker" ? opts.target : undefined;
  const rawStrategy = opts.dispatchStrategy;
  const dispatchStrategy: CoreWorkflowRhythm["dispatchStrategy"] =
    rawStrategy === "parallel" || rawStrategy === "pool" || rawStrategy === "arena" || rawStrategy === "auto"
      ? rawStrategy
      : "parallel";

  const tx = store.mutate("bot_dispatched_to_thread", (snap, helpers) => {
    const fromBot = snap.bots.find((b) => b.id === opts.fromBotId);
    if (!fromBot) {
      return {
        result: { ok: false, error: `Bot not found: ${opts.fromBotId}` } as DispatchBotToThreadResult,
        deferred: null,
        pushP2p: false,
      };
    }

    let targetGroup: Group | undefined;
    if (opts.targetGroupId?.trim()) {
      targetGroup = snap.groups.find((g) => g.id === opts.targetGroupId!.trim());
    }
    if (!targetGroup && opts.targetThreadId?.trim()) {
      const tid = opts.targetThreadId.trim();
      const t = snap.threads.find((th) => th.id === tid);
      if (t?.kind === "group") {
        targetGroup = snap.groups.find((g) => g.id === t.targetId || g.threadId === t.id);
      }
    }
    if (!targetGroup && opts.targetGroupName?.trim()) {
      const needle = opts.targetGroupName.trim().toLowerCase();
      targetGroup =
        snap.groups.find((g) => g.id.toLowerCase() === needle) ??
        snap.groups.find((g) => g.threadId.toLowerCase() === needle) ??
        snap.groups.find((g) => g.name.trim().toLowerCase() === needle);
    }

    const targetThread = targetGroup
      ? snap.threads.find((t) => t.id === targetGroup!.threadId || (t.kind === "group" && t.targetId === targetGroup!.id))
      : opts.targetThreadId?.trim()
        ? snap.threads.find((t) => t.id === opts.targetThreadId!.trim())
        : undefined;

    if (!targetThread) {
      return {
        result: { ok: false, error: "未找到目标群聊或会话" } as DispatchBotToThreadResult,
        deferred: null,
        pushP2p: false,
      };
    }

    if (targetGroup?.removedByPeer) {
      return {
        result: { ok: false, error: "已被移出该群聊，无法发送消息" } as DispatchBotToThreadResult,
        deferred: null,
        pushP2p: false,
      };
    }

    const isPrimaryAssistant = Boolean(snap.me.assistantBotId && fromBot.id === snap.me.assistantBotId);
    if (!isPrimaryAssistant && targetGroup && !targetGroup.memberBotIds.includes(fromBot.id)) {
      return {
        result: { ok: false, error: `${fromBot.name} 不是该群成员，无权跨群发消息` } as DispatchBotToThreadResult,
        deferred: null,
        pushP2p: false,
      };
    }

    const sanitizedText = targetGroup
      ? sanitizeGroupNonMemberMentions(snap, targetGroup, cleanText)
      : cleanText;
    const now = Date.now();
    const dispatchedMsg: Message = {
      id: makeId("msg"),
      threadId: targetThread.id,
      role: "bot",
      senderBotId: fromBot.id,
      senderName: fromBot.name,
      kind: "text",
      text: sanitizedText,
      createdAt: now,
    };
    if (workMode === "dispatch") {
      dispatchedMsg.visibility = "internal";
      (dispatchedMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).internalBotComm = true;
      (dispatchedMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).hiddenDispatch = true;
    }
    (snap.messagesByThread[targetThread.id] ??= []).push(dispatchedMsg);
    targetThread.hidden = false;
    targetThread.lastMessagePreview = sanitizedText.slice(0, 120);
    targetThread.lastMessageAt = now;
    helpers.emitMessage(dispatchedMsg);

    // Resolve target bots to wake up, ALWAYS excluding fromBot.id
    const isGroup = targetThread.kind === "group" && Boolean(targetGroup);
    let candidateBots: Bot[] = [];
    if (isGroup && targetGroup) {
      const mentionedTargets = extractBotHandoffTargets(snap, targetGroup, fromBot.id, sanitizedText);
      if (mentionedTargets.length > 0) {
        candidateBots = workMode === "dispatch" ? mentionedTargets : [mentionedTargets[0]!];
      } else {
        const picked = pickRespondingBot(snap, targetThread.id, cleanText);
        const groupPeers = snap.bots.filter(
          (b) => targetGroup!.memberBotIds.includes(b.id) && b.id !== fromBot.id,
        );
        const idlePeers = groupPeers.filter((b) => !b.busy);
        if (picked && picked.id !== fromBot.id && targetGroup.memberBotIds.includes(picked.id)) {
          candidateBots = [picked];
        } else if (
          targetGroup.defaultResponder.kind === "bot" &&
          targetGroup.defaultResponder.botId !== fromBot.id
        ) {
          const defaultBotId = targetGroup.defaultResponder.botId;
          const defBot = groupPeers.find((b) => b.id === defaultBotId);
          if (defBot) candidateBots = [defBot];
        }
        if (candidateBots.length === 0 && (idlePeers[0] || groupPeers[0])) {
          candidateBots = [(idlePeers[0] ?? groupPeers[0])!];
        }
        if (workMode === "dispatch" && dispatchStrategy === "arena" && groupPeers.length >= 2) {
          const ordered = [...idlePeers, ...groupPeers.filter((b) => b.busy)];
          candidateBots = ordered.slice(0, 3);
        }
      }
    } else if (targetThread.kind === "bot_dm") {
      const dmBot = snap.bots.find((b) => b.id === targetThread.targetId && b.id !== fromBot.id);
      if (dmBot) candidateBots = [dmBot];
    }

    const effectiveSenderUserId = opts.senderUserId?.trim() || snap.me.id;
    const wokenBots: Bot[] = [];
    for (const candidate of candidateBots) {
      if (candidate.id === fromBot.id || candidate.isRemoteFriendBot === true) continue;
      const perm = checkBotCallPermission({
        bot: candidate,
        callerUserId: effectiveSenderUserId,
        projectId: targetThread.projectId,
        surface: "chat",
        isMultiPersonGroup: isGroup,
        shieldPrivateMem: settings.security.shieldPrivateMem,
      });
      if (perm.allowed) {
        wokenBots.push(candidate);
      }
    }

    const useRealAsyncRun = process.env.THREE_PACE_TEST_MODE !== "1" || Boolean(opts.customRunner);
    const wokenBotIds = wokenBots.map((b) => b.id);
    const wokenBotNames = wokenBots.map((b) => b.name);

    if (!useRealAsyncRun && wokenBots.length > 0) {
      for (let i = 0; i < wokenBots.length; i += 1) {
        const wb = wokenBots[i]!;
        const replyText = `${wb.name} 已收到来自 ${fromBot.name} 的跨群指令：${cleanText.slice(0, 80)}`;
        const replyMsg: Message = {
          id: makeId("msg"),
          threadId: targetThread.id,
          role: "bot",
          senderBotId: wb.id,
          senderName: wb.name,
          kind: "text",
          text: replyText,
          replyToId: dispatchedMsg.id,
          createdAt: now + i + 1,
        };
        (snap.messagesByThread[targetThread.id] ??= []).push(replyMsg);
        targetThread.lastMessagePreview = replyText.slice(0, 120);
        targetThread.lastMessageAt = replyMsg.createdAt;
        helpers.emitMessage(replyMsg);
      }
    }

    const taskMap =
      wokenBots.length >= 2 ? extractPerBotTaskInstructions(cleanText, wokenBots) : null;
    const isDispatchMode = workMode === "dispatch";
    const peerBotsInGroup =
      isGroup && targetGroup
        ? snap.bots.filter((b) => targetGroup!.memberBotIds.includes(b.id))
        : [];

    const handoffWorkflowSnapshot = handoffWorkflowMode
      ? resolveTurnWorkflowSnapshot(snap, targetThread.id, {
          workflowTopMode: handoffWorkflowMode,
          ...(handoffWorkflowMode === "discuss"
            ? { discussion: { enabled: true, style: "research_first" } }
            : {}),
        })
      : undefined;

    const deferred =
      useRealAsyncRun && wokenBots.length > 0
        ? wokenBots.map((wb, idx) => {
            const subTask = taskMap?.get(wb.id) ?? cleanText;
            const otherPeers = peerBotsInGroup.filter((p) => p.id !== wb.id && p.id !== fromBot.id);
            const dispatchHint =
              isDispatchMode && dispatchStrategy !== "arena" && idx === 0 && wokenBots.length === 1 && otherPeers.length > 0
                ? `\n\n[可派单群成员与并行委派指令]\n当前群内可协作的成员：${otherPeers.map((p) => `@${p.name}（${p.title}）`).join("、")}\n如任务可拆分，请在回复中按「@成员名 任务说明」逐行指派，系统会自动并行唤醒执行。`
                : "";
            const modePrefix =
              handoffWorkflowMode === "discuss"
                ? `${buildDiscussionDirective({ enabled: true, style: "research_first" })}\n\n`
                : handoffWorkflowMode === "execute"
                  ? "[AI-to-AI Handoff Mode: execute · 可写执行模式]\n上游成员已将此子任务标记为可执行模式，可直接落地实施与验证。\n\n"
                  : "";
            const promptText = `${modePrefix}[来自 ${fromBot.name} 的跨群${isDispatchMode ? "派单" : "消息"}]${dispatchHint}\n\n[用户消息]\n${subTask}`;
            return {
              bot: structuredClone(wb),
              userMsg: dispatchedMsg,
              promptText,
              isGroup,
              leadBotId: wokenBots[0]!.id,
              senderUserId: effectiveSenderUserId,
              isDispatchMode,
              dispatchStrategy,
              initialVisitedIds: [fromBot.id, ...wokenBotIds],
              workflowSnapshot: handoffWorkflowSnapshot,
            };
          })
        : null;

    const pushP2p = Boolean(
      (targetGroup && targetGroup.memberFriendIds.length > 0) || targetThread.kind === "friend_dm",
    );

    return {
      result: {
        ok: true,
        threadId: targetThread.id,
        groupId: targetGroup?.id,
        groupName: targetGroup?.name ?? targetThread.title,
        ...(handoffWorkflowMode ? { handoffWorkflowMode } : {}),
        ...(target ? { target } : {}),
        message: dispatchedMsg,
        wokenBotIds,
        wokenBotNames,
      } as DispatchBotToThreadResult,
      deferred,
      pushP2p,
    };
  });

  if (tx.result.ok && tx.result.threadId && tx.result.message && tx.pushP2p) {
    pushMessageToP2pIfRegistered(store, tx.result.threadId, tx.result.message);
  }

  if (tx.deferred && tx.result.threadId) {
    for (const item of tx.deferred) {
      if (target === "front") {
        // Route directly to target bot's front session: fast read-only reply, never blocks or waits behind busy worker
        const boundCustomRunner = opts.customRunner
          ? (ctx: {
              signal: AbortSignal;
              onDelta: (delta: string) => void;
              userPrompt: string;
              systemContext: string;
              dynamicContext?: string;
              readOnly?: boolean;
              sessionRole?: "worker" | "front";
            }) => opts.customRunner!({ ...ctx, bot: item.bot, threadId: tx.result.threadId! })
          : undefined;
        startThreadAiRun(store, {
          threadId: tx.result.threadId,
          bot: item.bot,
          userMsg: item.userMsg,
          promptText: item.promptText,
          isGroup: item.isGroup,
          allowConcurrentInThread: true,
          sessionRole: "front",
          deliveryKind: "ack",
          readOnly: true,
          ...(item.workflowSnapshot ? { workflowSnapshot: item.workflowSnapshot } : {}),
          customRunner: boundCustomRunner,
        });
        continue;
      }
      scheduleBotTurnWithHandoff(
        store,
        tx.result.threadId,
        item.bot,
        item.userMsg,
        {
          isGroup: item.isGroup,
          allowConcurrentInThread: true,
          sessionRole: target ?? "worker",
          promptText: item.promptText,
          ...(item.workflowSnapshot ? { workflowSnapshot: item.workflowSnapshot } : {}),
        },
        {
          handoffDepth: hopDepth + 1,
          visitedBotIds: new Set(item.initialVisitedIds),
          senderUserId: item.senderUserId,
          contextCapsule: null,
          isDispatchMode: item.isDispatchMode,
          dispatchStrategy: item.dispatchStrategy,
          leadBotId: item.leadBotId,
          parentTaskLineId: null,
          customRunner: opts.customRunner,
        },
      );
    }
  }

  return tx.result;
}

export function scheduleBotTurnWithHandoff(
  store: ThreePaceStore,
  threadId: string,
  bot: Bot,
  userMsg: Message,
  runOpts: {
    isGroup: boolean;
    allowConcurrentInThread: boolean;
    taskLineId?: string | null;
    taskStepId?: string | null;
    trackTaskLine?: boolean;
    promptText?: string;
    workflowSnapshot?: TurnWorkflowSnapshot;
    readOnly?: boolean;
    permissionMode?: TurnPermissionMode;
    autoApprove?: boolean;
    sessionRole?: "worker" | "front";
    needsStartApproval?: boolean;
    triggeredByUserId?: string;
    relockGreenlightAfterTurn?: boolean;
    reuseMessageId?: string | null;
    resumeMode?: "foreground" | "background";
  },
  chain: HandoffChainContext,
): Message | null {
  if (bot.isRemoteFriendBot === true) {
    return null;
  }
  let immediatePlaceholder: Message | null = null;
  const boundCustomRunner = chain.customRunner
    ? (ctx: {
        signal: AbortSignal;
        onDelta: (delta: string) => void;
        userPrompt: string;
        systemContext: string;
        dynamicContext?: string;
        readOnly?: boolean;
        autoApprove?: boolean;
        permissionMode?: TurnPermissionMode;
        sessionRole?: "worker" | "front";
        onSpawnPid?: (pid: number | null) => void;
      }) => chain.customRunner!({ ...ctx, bot, threadId })
    : undefined;
  const allowConcurrent =
    runOpts.allowConcurrentInThread ||
    isPrimaryAssistantBot(store, bot.id) ||
    getBotMaxConcurrency(store, bot.id) > 1;

  const executeTurn = async (effectivePrompt: string | undefined, effectiveUserMsg: Message) => {
    registerActiveTurnPermission(
      threadId,
      bot.id,
      runOpts.permissionMode ?? (runOpts.readOnly ? "discuss" : undefined),
    );
    try {
      await runQueuedBotAiTurn(
        store,
        {
          threadId,
          bot,
          userMsg: effectiveUserMsg,
          promptText: effectivePrompt,
          isGroup: runOpts.isGroup,
          contextCapsule: chain.contextCapsule ?? null,
          allowConcurrentInThread: allowConcurrent,
          taskLineId: runOpts.taskLineId ?? null,
          taskStepId: runOpts.taskStepId ?? null,
          ...(runOpts.trackTaskLine !== undefined ? { trackTaskLine: runOpts.trackTaskLine } : {}),
          workflowSnapshot: runOpts.workflowSnapshot,
          readOnly: runOpts.readOnly,
          permissionMode: runOpts.permissionMode,
          autoApprove: runOpts.autoApprove,
          sessionRole: runOpts.sessionRole,
          needsStartApproval: runOpts.needsStartApproval,
          triggeredByUserId: runOpts.triggeredByUserId,
          ...(runOpts.reuseMessageId ? { reuseMessageId: runOpts.reuseMessageId } : {}),
          ...(runOpts.resumeMode ? { resumeMode: runOpts.resumeMode } : {}),
          customRunner: boundCustomRunner,
          onTurnComplete: (info: TurnCompleteInfo) => {
            handleBotTurnCompleteHandoff(store, info, chain);
          },
        },
        (placeholder) => {
          immediatePlaceholder = placeholder;
        },
      );
    } finally {
      clearActiveTurnPermission(threadId, bot.id);
      if (runOpts.relockGreenlightAfterTurn) {
        relockThreadOneShotGreenlight(store, threadId);
      }
    }
  };

  enqueueBotTurn(
    store,
    bot.id,
    threadId,
    () => executeTurn(runOpts.promptText, userMsg),
    {
      coalesceFollowup: {
        promptText: runOpts.promptText,
        userMsg,
        run: executeTurn,
      },
    },
  );
  return immediatePlaceholder;
}

export function handleBotTurnCompleteHandoff(
  store: ThreePaceStore,
  info: TurnCompleteInfo,
  chain: HandoffChainContext,
): void {
  notifyAssignmentOutcome(store, {
    targetThreadId: info.threadId,
    botId: info.bot.id,
    status: info.aborted ? "cancelled" : "done",
    summary: info.finalText.trim().slice(0, 1000),
  });

  if (!info.aborted) {
    notifyBotCompletedForWakeups(store, info.threadId, info.bot.id, info.finalText);
  }

  const loopResult = onLoopBotTurnFinished(store, {
    threadId: info.threadId,
    botId: info.bot.id,
    taskLineId: info.taskLineId ?? chain.parentTaskLineId ?? null,
    finalText: info.finalText,
    aborted: info.aborted,
  });
  if (loopResult?.ok) return;

  if (info.aborted) return;
  if (chain.handoffDepth >= MAX_BOT_HANDOFF_HOPS) return;

  // Legacy multi-step orchestrated workflow handoff: advance tl.steps cleanly step-by-step
  if (chain.legacyWorkflowId) {
    const wfSnap = store.getSnapshot();
    const wf = (wfSnap.workflows ?? []).find((w) => w.id === chain.legacyWorkflowId);
    const nextIdx = (chain.legacyWorkflowStepIndex ?? 0) + 1;
    const parentTlId = chain.parentTaskLineId ?? info.taskLineId ?? null;
    if (wf && nextIdx < wf.steps.length) {
      const nextStep = wf.steps[nextIdx]!;
      const nextBot = wfSnap.bots.find((b) => b.id === nextStep.botId);
      if (nextBot && nextBot.isRemoteFriendBot !== true) {
        const now = Date.now();
        let nextStepId: string | null = nextStep.id || null;
        let approvalCardMsg: Message | null = null;
        store.mutate("orchestrated_workflow_step_advanced", (draft, helpers) => {
          const tl = parentTlId ? (draft.taskLines ?? []).find((t) => t.id === parentTlId) : undefined;
          if (tl) {
            const prevIdx = chain.legacyWorkflowStepIndex ?? 0;
            if (tl.steps[prevIdx] && tl.steps[prevIdx]!.status !== "done") {
              tl.steps[prevIdx]!.status = "done";
            }
            const tlStep = tl.steps[nextIdx];
            if (tlStep) {
              nextStepId = tlStep.id;
              tlStep.status = nextStep.requireApproval ? "blocked" : "running";
            }
            if (!nextStep.requireApproval) {
              tl.subagents.push({
                id: makeId("sub"),
                role: nextStep.title,
                botId: nextBot.id,
                status: "running",
                summary: (nextStep.instruction || info.finalText).replace(/\s+/g, " ").slice(0, 80),
                startedAt: now,
              });
            }
            const doneCount = tl.steps.filter((s) => s.status === "done").length;
            tl.status = nextStep.requireApproval ? "waiting_user" : "running";
            tl.completedAt = null;
            tl.progressPct = tl.steps.length > 0 ? Math.round((doneCount / tl.steps.length) * 100) : 0;
            tl.updatedAt = now;
          }
          if (nextStep.requireApproval) {
            const cardRes = createActionCardAndNeedsYou(draft, helpers, {
              threadId: info.threadId,
              bot: nextBot,
              kind: "execution_plan",
              surface: "file_share",
              targetName: `${wf.name} · 第 ${nextIdx + 1} 步「${nextStep.title}」`,
              actionSummary: nextStep.instruction || `请确认后由 ${nextBot.name} 执行「${nextStep.title}」`,
              approvalScope: "business",
              requesterUserId: chain.senderUserId,
              pendingOp: {
                kind: "execution_plan_resume",
                botId: nextBot.id,
                legacyWorkflowId: wf.id,
                legacyWorkflowStepIndex: nextIdx,
                parentTaskLineId: parentTlId,
                taskStepId: nextStepId,
                handoffDepth: chain.handoffDepth + 1,
                senderUserId: chain.senderUserId,
                summary: nextStep.instruction || `继续工作流「${wf.name}」第 ${nextIdx + 1} 步`,
              },
            });
            cardRes.card.planSteps = wf.steps.slice(nextIdx).map((st) => st.title);
            approvalCardMsg = cardRes.message;
          }
        });
        if (approvalCardMsg) {
          pushMessageToP2pIfRegistered(store, info.threadId, approvalCardMsg);
          return;
        }
        const remainingStep = wf.steps[nextIdx + 1];
        const remainingBotName = remainingStep
          ? (wfSnap.bots.find((b) => b.id === remainingStep.botId)?.name ?? remainingStep.botId)
          : null;
        const handoffNote = remainingStep
          ? `请在完成第 ${nextIdx + 1} 步（${nextStep.title}）后输出结构化交接结论给 @${remainingBotName} 执行第 ${nextIdx + 2} 步（${remainingStep.title}）。`
          : "你是该工作流的最终执行步骤，请输出完整结论。";
        const handoffMsg: Message = {
          id: info.botMessageId,
          threadId: info.threadId,
          role: "user",
          senderUserId: chain.senderUserId,
          senderName: info.bot.name,
          kind: "text",
          text: `[Orchestrated Workflow: ${wf.name} · 第 ${nextIdx + 1} 步：${nextStep.title}]\n当前步骤指令：${nextStep.instruction}\n${handoffNote}\n\n[上一步 @${info.bot.name} 交接结果]\n${info.finalText}`,
          replyToId: info.botMessageId,
          contextCapsule: chain.contextCapsule ?? null,
          createdAt: now,
        };
        scheduleBotTurnWithHandoff(
          store,
          info.threadId,
          structuredClone(nextBot),
          handoffMsg,
          {
            isGroup: true,
            allowConcurrentInThread: true,
            taskLineId: parentTlId,
            taskStepId: nextStepId,
          },
          {
            ...chain,
            handoffDepth: chain.handoffDepth + 1,
            visitedBotIds: new Set([...chain.visitedBotIds, info.bot.id, nextBot.id]),
            legacyWorkflowId: wf.id,
            legacyWorkflowStepIndex: nextIdx,
            parentTaskLineId: parentTlId,
          },
        );
        return;
      }
    }
    return;
  }

  // Server-controlled workflow turns NEVER trigger legacy Bot-to-Bot @Teammate text handoffs!
  // All workflow tasks run exclusively via ephemeral workers orchestrated by the server.
  if (chain.isWorkflowOrchestrated) return;

  // 1. Parse and execute cross-group [[dispatch: ... | ...]] / [[post_group: ... | ...]] directives (works in DM & group!)
  const crossGroupDirectives = extractCrossGroupDirectives(info.finalText);
  if (crossGroupDirectives.length > 0) {
    for (const dir of crossGroupDirectives) {
      const dispatchRes = dispatchBotToThread(store, {
        fromBotId: info.bot.id,
        senderUserId: chain.senderUserId,
        targetGroupName: dir.target,
        text: dir.text,
        workMode: dir.kind === "dispatch" ? "dispatch" : "chat",
        reportBackThreadId: info.threadId,
        hopDepth: chain.handoffDepth + 1,
        customRunner: chain.customRunner,
      });
      const noteText = dispatchRes.ok
        ? dispatchRes.wokenBotNames && dispatchRes.wokenBotNames.length > 0
          ? `已由 ${info.bot.name} ${dir.kind === "dispatch" ? "派单" : "发消息"}至「${dispatchRes.groupName || dir.target}」并唤醒 ${dispatchRes.wokenBotNames.join("、")}`
          : `已由 ${info.bot.name} ${dir.kind === "dispatch" ? "派单" : "发消息"}至「${dispatchRes.groupName || dir.target}」`
        : `跨群${dir.kind === "dispatch" ? "派单" : "发消息"}失败（${dir.target}）：${dispatchRes.error || "未知错误"}`;
      store.mutate("cross_group_dispatch_note", (draft, helpers) => {
        const sysMsg: Message = {
          id: makeId("msg"),
          threadId: info.threadId,
          role: "system",
          kind: "text",
          text: noteText,
          createdAt: Date.now(),
        };
        if (dir.kind === "dispatch") {
          sysMsg.visibility = "internal";
          (sysMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).internalBotComm = true;
          (sysMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).hiddenDispatch = true;
        }
        (draft.messagesByThread[info.threadId] ??= []).push(sysMsg);
        const srcThread = draft.threads.find((t) => t.id === info.threadId);
        if (srcThread) {
          srcThread.lastMessagePreview = noteText.slice(0, 120);
          srcThread.lastMessageAt = sysMsg.createdAt;
        }
        helpers.emitMessage(sysMsg);
      });
    }
  }

  if (chain.isDispatchMode && chain.dispatchStrategy === "arena") return;

  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === info.threadId);
  if (!thread || thread.kind !== "group") return;
  const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === info.threadId);
  if (!group) return;

  const rawTargets = extractBotHandoffTargets(snap, group, info.bot.id, info.finalText);
  if (rawTargets.length === 0) return;

  const settings = loadUserSettings(store);
  const eligibleTargets: Bot[] = [];
  for (const target of rawTargets) {
    if (chain.visitedBotIds.has(target.id) || target.isRemoteFriendBot === true) continue;
    const perm = checkBotCallPermission({
      bot: target,
      callerUserId: chain.senderUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: true,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });
    if (perm.allowed) {
      eligibleTargets.push(target);
    }
  }
  if (eligibleTargets.length === 0) return;

  const parentTlId = chain.parentTaskLineId ?? info.taskLineId ?? null;
  const isParallelOrPoolLeadDispatch =
    chain.isDispatchMode &&
    chain.dispatchStrategy !== "arena" &&
    info.bot.id === chain.leadBotId &&
    eligibleTargets.length >= 2;

  if (isParallelOrPoolLeadDispatch) {
    const taskMap = extractPerBotTaskInstructions(info.finalText, eligibleTargets);
    const stepByBotId = new Map<string, string>();
    const now = Date.now();
    let effectiveParentTlId = parentTlId;

    const dispatchedCardMsg = store.mutate("dispatch_subtasks_assigned", (draft, helpers) => {
      draft.taskLines ??= [];
      let tl = effectiveParentTlId
        ? draft.taskLines.find((t) => t.id === effectiveParentTlId)
        : undefined;
      if (!tl) {
        effectiveParentTlId = makeId("tl");
        tl = {
          id: effectiveParentTlId,
          threadId: info.threadId,
          title: `${info.bot.name} 派单协同`,
          status: "running",
          leadBotId: info.bot.id,
          steps: [
            {
              id: makeId("st"),
              title: `${info.bot.name} 拆解并派发子任务`,
              status: "done",
              assigneeName: info.bot.name,
            },
          ],
          subagents: [],
          progressPct: 0,
          createdAt: now,
          completedAt: null,
          source: "live",
          updatedAt: now,
        };
        draft.taskLines.unshift(tl);
      }

      for (const target of eligibleTargets) {
        const subInstruction = taskMap.get(target.id) || info.finalText;
        const stepId = makeId("st");
        stepByBotId.set(target.id, stepId);
        tl.steps.push({
          id: stepId,
          title: `${target.name}: ${subInstruction.replace(/\s+/g, " ").slice(0, 44)}`,
          status: "pending",
          assigneeName: target.name,
        });
        tl.subagents.push({
          id: makeId("sub"),
          role: target.title || target.name,
          botId: target.id,
          status: "running",
          summary: subInstruction.replace(/\s+/g, " ").slice(0, 80),
          startedAt: now,
        });
      }

      const doneSteps = tl.steps.filter((s) => s.status === "done").length;
      const totalSteps = tl.steps.length;
      tl.status = "running";
      tl.completedAt = null;
      tl.progressPct = totalSteps > 0 ? Math.round((doneSteps / totalSteps) * 100) : 0;
      tl.updatedAt = now;

      const existingWorkers = Array.isArray(tl.liveTaskCard?.workers)
        ? tl.liveTaskCard.workers.map((w) => ({ ...w }))
        : [];
      const workerIdxById = new Map<string, number>(existingWorkers.map((w, idx) => [w.id, idx]));
      for (const sub of tl.subagents) {
        const subBot = draft.bots.find((b) => b.id === sub.botId);
        const mappedStatus = sub.status === "done" ? "done" : sub.status === "failed" ? "failed" : "running";
        const idx = workerIdxById.get(sub.id);
        if (idx !== undefined) {
          existingWorkers[idx] = {
            ...existingWorkers[idx]!,
            role: sub.role,
            task: sub.summary,
            status: mappedStatus,
            summary: sub.summary,
          };
        } else {
          workerIdxById.set(sub.id, existingWorkers.length);
          existingWorkers.push({
            id: sub.id,
            role: sub.role,
            engine: subBot?.engine ?? info.bot.engine,
            model: subBot?.model ?? "subagent",
            task: sub.summary,
            status: mappedStatus,
            summary: sub.summary,
            startedAt: sub.startedAt,
          });
        }
      }

      tl.liveTaskCard = {
        taskLineId: tl.id,
        mode: tl.liveTaskCard?.mode ?? "parallel",
        specEnabled: tl.liveTaskCard?.specEnabled ?? false,
        approvalRequired: tl.liveTaskCard?.approvalRequired ?? false,
        phase: "running",
        leadBotId: tl.leadBotId,
        title: tl.title,
        startedAt: tl.liveTaskCard?.startedAt ?? tl.createdAt ?? now,
        updatedAt: now,
        steps: tl.steps.map((s) => ({
          id: s.id,
          title: s.title,
          status: s.status,
        })),
        workers: existingWorkers,
      };

      const threadMsgs = (draft.messagesByThread[info.threadId] ??= []);
      const existingCard =
        (tl.cardMessageId ? threadMsgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
        threadMsgs.find((m) => m.liveTaskCard?.taskLineId === tl.id) ??
        (info.botMessageId ? threadMsgs.find((m) => m.id === info.botMessageId) : undefined);
      if (existingCard) {
        const mergedCard = mergeLiveTaskCardPayloads(existingCard.liveTaskCard, tl.liveTaskCard);
        tl.liveTaskCard = structuredClone(mergedCard);
        existingCard.kind = "task_card";
        if (!existingCard.text?.trim() || existingCard.text.trim() === (existingCard.liveTaskCard?.title ?? "").trim()) {
          existingCard.text = mergedCard.title;
        }
        existingCard.liveTaskCard = structuredClone(mergedCard);
        tl.cardMessageId = existingCard.id;
        helpers.emitMessage(existingCard);
        return structuredClone(existingCard);
      }
      const cardMsg: Message = {
        id: makeId("msg"),
        threadId: info.threadId,
        role: "bot",
        senderBotId: info.bot.id,
        senderName: info.bot.name,
        kind: "task_card",
        text: tl.liveTaskCard.title,
        liveTaskCard: structuredClone(tl.liveTaskCard),
        createdAt: now,
      };
      threadMsgs.push(cardMsg);
      tl.cardMessageId = cardMsg.id;
      helpers.emitMessage(cardMsg);
      return structuredClone(cardMsg);
    });
    if (dispatchedCardMsg) {
      pushMessageToP2pIfRegistered(store, info.threadId, dispatchedCardMsg);
    }

    const nextVisited = new Set<string>([
      ...chain.visitedBotIds,
      info.bot.id,
      ...eligibleTargets.map((b) => b.id),
    ]);

    for (const target of eligibleTargets) {
      const subInstruction = taskMap.get(target.id) || info.finalText;
      const stepId = stepByBotId.get(target.id) ?? null;
      const dispatchMsg: Message = {
        id: info.botMessageId,
        threadId: info.threadId,
        role: "user",
        senderUserId: chain.senderUserId,
        senderName: info.bot.name,
        kind: "text",
        text: `[来自 @${info.bot.name} 的派单任务]\n你的子任务：${subInstruction}\n\n[主责完整交接]\n${info.finalText.slice(0, 2000)}`,
        replyToId: info.botMessageId,
        contextCapsule: chain.contextCapsule ?? null,
        createdAt: Date.now(),
      };
      scheduleBotTurnWithHandoff(
        store,
        info.threadId,
        structuredClone(target),
        dispatchMsg,
        {
          isGroup: true,
          allowConcurrentInThread: true,
          taskLineId: effectiveParentTlId,
          taskStepId: stepId,
        },
        {
          ...chain,
          handoffDepth: chain.handoffDepth + 1,
          visitedBotIds: new Set(nextVisited),
          parentTaskLineId: effectiveParentTlId,
        },
      );
    }
    return;
  }

  // Standard Bot-to-Bot @Handoff relay to the first unvisited eligible target
  const nextBot = eligibleTargets[0]!;
  const now = Date.now();
  let handoffStepId: string | null = null;
  if (parentTlId) {
    store.mutate("bot_handoff_step_added", (draft) => {
      const tl = (draft.taskLines ?? []).find((t) => t.id === parentTlId);
      if (!tl) return;
      const stepId = makeId("st");
      handoffStepId = stepId;
      tl.steps.push({
        id: stepId,
        title: `交接给 ${nextBot.name}`,
        status: "pending",
        assigneeName: nextBot.name,
      });
      tl.subagents.push({
        id: makeId("sub"),
        role: `交接响应 · ${nextBot.title || nextBot.name}`,
        botId: nextBot.id,
        status: "running",
        summary: info.finalText.replace(/\s+/g, " ").slice(0, 80),
        startedAt: now,
      });
      const doneSteps = tl.steps.filter((s) => s.status === "done").length;
      const totalSteps = tl.steps.length;
      tl.status = "running";
      tl.completedAt = null;
      tl.progressPct = totalSteps > 0 ? Math.round((doneSteps / totalSteps) * 100) : 0;
      tl.updatedAt = now;
    });
  }

  const nextVisited = new Set<string>([...chain.visitedBotIds, info.bot.id, nextBot.id]);
  const handoffMsg: Message = {
    id: info.botMessageId,
    threadId: info.threadId,
    role: "user",
    senderUserId: chain.senderUserId,
    senderName: info.bot.name,
    kind: "text",
    text: `[来自 @${info.bot.name} 的交接]\n${info.finalText}`,
    replyToId: info.botMessageId,
    contextCapsule: chain.contextCapsule ?? null,
    createdAt: now,
  };

  scheduleBotTurnWithHandoff(
    store,
    info.threadId,
    structuredClone(nextBot),
    handoffMsg,
    {
      isGroup: true,
      allowConcurrentInThread: true,
      taskLineId: parentTlId,
      taskStepId: handoffStepId,
    },
    {
      ...chain,
      handoffDepth: chain.handoffDepth + 1,
      visitedBotIds: nextVisited,
      parentTaskLineId: parentTlId,
    },
  );
}

export interface ExplicitWorkflowDirectiveSpec {
  name: string;
  description: string;
  nodes: WorkflowNetNode[];
  edges: WorkflowNetEdge[];
}

export function detectExplicitWorkflowDirective(rawText: string): ExplicitWorkflowDirectiveSpec | null {
  const text = rawText.trim();
  if (!text || text.length < 4) return null;
  // Skip pure questions asking *about* a workflow rather than commanding one
  if (/(?:好不好|行不行|是不是|是否|什么意思|怎么用|吗[？?]?|么[？?]?)$/.test(text)) {
    return null;
  }

  // 1) Explicit Blind Multi-Model Arena ("按照两路盲选..." / "三路盲选..." / "多模型盲选...")
  const blindMatch =
    text.match(/(?:按照?|用|走|启动|执行)[^，。！？\n]{0,12}(两路盲选|三路盲选|多模型盲选)/) ??
    text.match(/^(两路盲选|三路盲选|多模型盲选)(?:[：:，,\s]|来|做|实现|设计|输出|对比|直出)/);
  if (blindMatch) {
    const labelToken = blindMatch[1]!;
    const branchCount = /三路盲选/.test(labelToken) ? 3 : 2;
    const branchDesignFirst = /先设计|设计直出/.test(text);
    const branchExecuteMode: "direct" | "tdd" | "readonly" = /tdd/i.test(text)
      ? "tdd"
      : /只读|分析|调研/.test(text)
        ? "readonly"
        : "direct";
    const requireApproval = /审批|拍板|确认/.test(text);
    const branchLetters = ["A", "B", "C"];
    const branches = Array.from({ length: branchCount }, (_, idx) => ({
      id: `b_blind_${idx + 1}`,
      label: `候选方案 ${branchLetters[idx] ?? idx + 1}`,
      access: (branchExecuteMode === "readonly" ? "read" : "write") as "read" | "write",
      instruction: branchDesignFirst
        ? `独立先完成简要设计，再按${branchExecuteMode === "tdd" ? " TDD " : "直出"}模式给出完整方案（候选 ${branchLetters[idx] ?? idx + 1}）`
        : `独立完成问题分析与完整方案作答，不参考其他候选输出（候选 ${branchLetters[idx] ?? idx + 1}）`,
    }));
    const name = branchDesignFirst ? `${labelToken}设计直出` : labelToken;
    return {
      name,
      description: text.slice(0, 160),
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n_dispatch",
          type: "parallel",
          label: name,
          x: 320,
          y: 140,
          config: {
            blockKind: "dispatch",
            dispatchCategory: "blind",
            blindMode: true,
            branchDesignFirst,
            branchExecuteMode,
            branches,
          },
        },
        {
          id: "n_converge",
          type: "agent",
          label: requireApproval ? "对比呈现 → 拍板" : "盲审对比与裁决",
          x: 600,
          y: 140,
          config: {
            blockKind: "converge",
            convergeMode: requireApproval ? "present_all" : "blind_judge",
            requireApproval,
            ...(requireApproval ? { approverKind: "requester" as const } : {}),
            access: "read",
            instruction:
              "客观对比以下盲选候选输出，总结优劣取舍并给出推荐方案：\n{{n_dispatch.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_dispatch" },
        { id: "e_2", from: "n_dispatch", to: "n_converge" },
      ],
    };
  }

  // 2) Explicit "先设计再/后(直出|并行|TDD)"
  const designMatch = text.match(
    /(?:按照?|用|走|启动|执行)?[^，。！？\n]{0,8}先设计[^，。！？\n]{0,10}(?:再|后|然后|->|→)[^，。！？\n]{0,8}(直出|直接实现|直接落地|并行|TDD|tdd)/i,
  );
  if (designMatch) {
    const isTdd = /tdd/i.test(text);
    const isParallel = /并行/.test(text);
    const requireApproval = /审批|拍板|确认/.test(text);
    const designNode: WorkflowNetNode = {
      id: "n_design",
      type: "agent",
      label: "只读架构与方案设计",
      x: 300,
      y: 140,
      config: {
        blockKind: "design",
        access: "read",
        effort: "medium",
        instruction: "先只读梳理上下文与模块边界，输出清晰的设计方案与实现拆解",
      },
    };
    if (isParallel) {
      const modeLabel = isTdd ? "先设计 → TDD 并行执行" : "先设计 → 并行执行";
      return {
        name: modeLabel,
        description: text.slice(0, 160),
        nodes: [
          { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
          designNode,
          {
            id: "n_dispatch",
            type: "parallel",
            label: isTdd ? "TDD 并行派单" : "并行派单执行",
            x: 540,
            y: 140,
            config: {
              blockKind: "dispatch",
              dispatchCategory: "parallel",
              branchExecuteMode: isTdd ? "tdd" : "direct",
              ...(isTdd ? { tddMode: true } : {}),
              branches: [
                {
                  id: "b_impl_1",
                  label: isTdd ? "分支 A · 核心逻辑 (TDD)" : "分支 A · 核心实现",
                  access: "write",
                  instruction: "按设计方案落地核心模块实现：\n{{n_design.output}}",
                },
                {
                  id: "b_impl_2",
                  label: isTdd ? "分支 B · 集成与测试 (TDD)" : "分支 B · 集成与验证",
                  access: "write",
                  instruction: "按设计方案完成集成与测试验收：\n{{n_design.output}}",
                },
              ],
            },
          },
          {
            id: "n_converge",
            type: "agent",
            label: "汇聚收口验收",
            x: 780,
            y: 140,
            config: {
              blockKind: "converge",
              convergeMode: "merge",
              requireApproval,
              ...(requireApproval ? { approverKind: "requester" as const } : {}),
              access: "read",
              instruction: "汇总所有并行分支产出并输出最终验收结论：\n{{n_dispatch.output}}",
            },
          },
        ],
        edges: [
          { id: "e_1", from: "n_trigger", to: "n_design" },
          { id: "e_2", from: "n_design", to: "n_dispatch" },
          { id: "e_3", from: "n_dispatch", to: "n_converge" },
        ],
      };
    }

    const modeLabel = isTdd ? "先设计 → TDD 实现" : "先设计 → 直接落地";
    return {
      name: modeLabel,
      description: text.slice(0, 160),
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        designNode,
        {
          id: "n_execute",
          type: "agent",
          label: isTdd ? "TDD 实现与验证" : "直接落地实现",
          x: 540,
          y: 140,
          config: {
            blockKind: "execute",
            executeMode: isTdd ? "tdd" : "direct",
            ...(isTdd ? { tddMode: true } : {}),
            requireApproval,
            ...(requireApproval ? { approverKind: "requester" as const } : {}),
            access: "write",
            instruction: "严格按照设计方案完成实现与验证：\n{{n_design.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_design" },
        { id: "e_2", from: "n_design", to: "n_execute" },
      ],
    };
  }

  // 3) Explicit "先采访再/后执行"
  const interviewMatch = text.match(
    /(?:按照?|用|走|启动|执行)?[^，。！？\n]{0,8}先采访[^，。！？\n]{0,10}(?:再|后|然后|->|→)[^，。！？\n]{0,8}(?:执行|实现|落地|开发)/,
  );
  if (interviewMatch) {
    return {
      name: "先采访对齐 → 直接执行",
      description: text.slice(0, 160),
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n_interview",
          type: "agent",
          label: "需求采访对齐",
          x: 300,
          y: 140,
          config: {
            blockKind: "interview",
            requireApproval: true,
            approverKind: "requester",
            interviewFirst: true,
            access: "read",
            instruction: "先只读梳理需求盲点，提出关键决策问题并附推荐默认值，收敛清晰需求清单",
          },
        },
        {
          id: "n_execute",
          type: "agent",
          label: "按确认方案落地",
          x: 540,
          y: 140,
          config: {
            blockKind: "execute",
            executeMode: "direct",
            access: "write",
            instruction: "严格按照已确认的需求清单完成实现与验证：\n{{n_interview.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_interview" },
        { id: "e_2", from: "n_interview", to: "n_execute" },
      ],
    };
  }

  // 4) Concise explicit parallel directive ("安排并行" / "并行做" / "并行执行" / "并行推进" / "并行开发")
  const parallelMatch = text.match(
    /(?:安排并行|并行做|并行执行|并行推进|并行开发|并行派单|拆开并行|分组并行)/,
  );
  if (parallelMatch) {
    const isTdd = /tdd/i.test(text);
    const requireApproval = /审批|拍板|确认/.test(text);
    return {
      name: isTdd ? "TDD 并行执行" : "并行派单执行",
      description: text.slice(0, 160),
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n_dispatch",
          type: "parallel",
          label: isTdd ? "TDD 并行派单" : "并行派单执行",
          x: 320,
          y: 140,
          config: {
            blockKind: "dispatch",
            dispatchCategory: "parallel",
            branchExecuteMode: isTdd ? "tdd" : "direct",
            ...(isTdd ? { tddMode: true } : {}),
            branches: [
              {
                id: "b_impl_1",
                label: isTdd ? "分支 A · 核心逻辑 (TDD)" : "分支 A · 核心实现",
                access: "write",
                instruction: "按用户需求并行落地核心模块实现",
              },
              {
                id: "b_impl_2",
                label: isTdd ? "分支 B · 集成与测试 (TDD)" : "分支 B · 集成与验证",
                access: "write",
                instruction: "按用户需求并行完成集成与测试验收",
              },
            ],
          },
        },
        {
          id: "n_converge",
          type: "agent",
          label: "汇聚收口验收",
          x: 600,
          y: 140,
          config: {
            blockKind: "converge",
            convergeMode: "merge",
            requireApproval,
            ...(requireApproval ? { approverKind: "requester" as const } : {}),
            access: "read",
            instruction: "汇总所有并行分支产出并输出最终验收结论：\n{{n_dispatch.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_dispatch" },
        { id: "e_2", from: "n_dispatch", to: "n_converge" },
      ],
    };
  }

  return null;
}


registerWakeupDispatcher((store, wakeup, triggerSummary) => {
  const snap = store.getSnapshot();
  const bot = snap.bots.find((b) => b.id === wakeup.subscriberBotId);
  const thread = snap.threads.find((t) => t.id === wakeup.threadId);
  if (!bot || !thread || bot.isRemoteFriendBot === true) return;
  const prompt = [
    `[事件驱动唤醒触发 · ${wakeup.triggerKind}]`,
    `触发摘要：${triggerSummary}`,
    "",
    "[预设指令]",
    wakeup.instruction,
  ].join("\n");

  if (process.env.THREE_PACE_TEST_MODE === "1") {
    store.mutate("wakeup_bot_dispatched_test", (draft, helpers) => {
      const targetThread = draft.threads.find((t) => t.id === wakeup.threadId);
      const replyMsg: Message = {
        id: makeId("msg"),
        threadId: wakeup.threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "text",
        text: `${bot.name} 已被唤醒（${wakeup.triggerKind}）：${wakeup.instruction}`,
        createdAt: Date.now(),
      };
      (draft.messagesByThread[wakeup.threadId] ??= []).push(replyMsg);
      if (targetThread) {
        targetThread.lastMessagePreview = replyMsg.text.slice(0, 120);
        targetThread.lastMessageAt = replyMsg.createdAt;
      }
      helpers.emitMessage(replyMsg);
    });
    return;
  }

  const isGroup = thread.kind === "group";
  // Never interrupt or steer an already-busy bot with a scheduled/event wakeup;
  // skipping when the bot is actively running prevents timer-wakeup self-interrupt loops.
  if (bot.busy || isThreadAiRunActive(wakeup.threadId, bot.id)) {
    return;
  }
  const syntheticTriggerMsg: Message = {
    id: makeId("msg"),
    threadId: wakeup.threadId,
    role: "system",
    senderName: "事件唤醒引擎",
    kind: "text",
    text: prompt,
    createdAt: Date.now(),
  };
  // Type-2 in-task wakeup reuse: inherit parent workflow's cardMessageId & taskLineId so zero extra bubbles are spawned
  const wakeupCardMessageId =
    typeof wakeup.cardMessageId === "string" && wakeup.cardMessageId.trim()
      ? wakeup.cardMessageId.trim()
      : null;
  const wakeupParentCardMsg = wakeupCardMessageId
    ? (snap.messagesByThread[wakeup.threadId] ?? []).find((m) => m.id === wakeupCardMessageId)
    : undefined;
  const wakeupParentTaskLineId =
    wakeupParentCardMsg?.liveTaskCard?.taskLineId ??
    (wakeupCardMessageId
      ? (snap.taskLines ?? []).find((t) => t.cardMessageId === wakeupCardMessageId)?.id ?? null
      : null);

  enqueueBotTurn(store, bot.id, wakeup.threadId, () =>
    runQueuedBotAiTurn(store, {
      threadId: wakeup.threadId,
      bot,
      userMsg: syntheticTriggerMsg,
      promptText: prompt,
      isGroup,
      allowConcurrentInThread: isGroup,
      omitReplyTo: true,
      ...(wakeupCardMessageId ? { reuseCardMessageId: wakeupCardMessageId } : {}),
      ...(wakeupParentTaskLineId ? { taskLineId: wakeupParentTaskLineId } : {}),
      onTurnComplete: (info: TurnCompleteInfo) => {
        handleBotTurnCompleteHandoff(store, info, {
          handoffDepth: 0,
          visitedBotIds: new Set([bot.id]),
          senderUserId: snap.me.id,
          isDispatchMode: false,
          dispatchStrategy: "auto",
          leadBotId: bot.id,
          ...(wakeupParentTaskLineId ? { parentTaskLineId: wakeupParentTaskLineId } : {}),
        });
      },
    }),
  );
});

registerLoopRoundDispatcher((store, input) => {
  const snap = store.getSnapshot();
  const bot = snap.bots.find((b) => b.id === input.botId);
  const thread = snap.threads.find((t) => t.id === input.threadId);
  if (!bot || !thread || bot.isRemoteFriendBot === true) return;
  if (process.env.THREE_PACE_TEST_MODE === "1") return;
  const isGroup = thread.kind === "group";
  const syntheticUserMsg: Message = {
    id: makeId("msg"),
    threadId: input.threadId,
    role: "system",
    senderName: "持续循环引擎",
    kind: "text",
    text: input.promptText,
    createdAt: Date.now(),
  };
  const loopCardMessageId = input.taskLineId
    ? (snap.taskLines ?? []).find((t) => t.id === input.taskLineId)?.cardMessageId ?? null
    : null;
  enqueueBotTurn(store, bot.id, input.threadId, () =>
    runQueuedBotAiTurn(store, {
      threadId: input.threadId,
      bot,
      userMsg: syntheticUserMsg,
      promptText: input.promptText,
      isGroup,
      allowConcurrentInThread: isGroup,
      taskLineId: input.taskLineId,
      ...(loopCardMessageId ? { reuseCardMessageId: loopCardMessageId } : {}),
      omitReplyTo: true,
      onTurnComplete: (info: TurnCompleteInfo) => {
        handleBotTurnCompleteHandoff(store, info, {
          handoffDepth: 0,
          visitedBotIds: new Set([bot.id]),
          senderUserId: snap.me.id,
          isDispatchMode: false,
          dispatchStrategy: "auto",
          leadBotId: bot.id,
          parentTaskLineId: input.taskLineId,
        });
      },
    }),
  );
});

