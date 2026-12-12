import {
  type LiveTaskCardPayload,
  type Message,
  type TaskLineItem,
} from "@3pace/shared";
import { type TurnRun as KernelTurnRun } from "@3pace/kernel";
import {
  getActiveAiRunCount,
  isThreadAiRunActive,
  reconcileGhostBusyBots,
  startThreadAiRun,
  stopThreadAiRun,
} from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";
import { KERNEL_TURNS_KV_KEY, getActiveKernelBridge } from "../kernel-bridge.ts";
import {
  type AssignmentTurnScheduler,
  registerAssignmentTurnScheduler,
} from "../runtime/assignments.ts";
import { getPendingLedger } from "../runtime/pending-ledger.ts";
import {
  type FrontDeskBudget,
  beginFrontDeskTurn,
  endFrontDeskTurn,
  scheduleFrontDeskLatencyTimer,
} from "./front-desk-guard.ts";
import { pushCompletedBotMessageToP2p, pushMessageToP2pIfRegistered } from "./p2p-bridge.ts";
import {
  COALESCE_WINDOW_MS,
  ResultCoalescer,
  classifyResultUrgency,
  type BackgroundResult,
  type ResultUrgency,
  type UrgentReason,
} from "./result-coalescer.ts";
import { sanitizeGroupNonMemberMentions } from "./routing.ts";
import { getPickMessageForBotImpl } from "./types.ts";

const TERMINAL_TASK_CARD_PHASES = new Set(["completed", "failed", "cancelled"]);

export function mergeLiveTaskCardPayloads(
  existing: LiveTaskCardPayload | null | undefined,
  incoming: LiveTaskCardPayload,
): LiveTaskCardPayload {
  if (!existing) return structuredClone(incoming);
  const existingTerminal = TERMINAL_TASK_CARD_PHASES.has(String(existing.phase));
  const incomingTerminal = TERMINAL_TASK_CARD_PHASES.has(String(incoming.phase));
  const keepExistingTerminal = existingTerminal && !incomingTerminal;
  const mergedPhase = keepExistingTerminal ? existing.phase : incoming.phase;
  const existingUpdated = existing.updatedAt || 0;
  const incomingUpdated = incoming.updatedAt || 0;
  return {
    ...existing,
    ...incoming,
    phase: mergedPhase,
    startedAt: existing.startedAt || incoming.startedAt,
    updatedAt: Math.max(existingUpdated, incomingUpdated),
    steps:
      keepExistingTerminal && existing.steps && existing.steps.length > 0
        ? existing.steps
        : incoming.steps && incoming.steps.length > 0
          ? incoming.steps
          : existing.steps,
    workers:
      keepExistingTerminal && existing.workers && existing.workers.length > 0
        ? existing.workers
        : incoming.workers && incoming.workers.length > 0
          ? incoming.workers
          : existing.workers,
  };
}

interface QueuedFollowupCoalesceState {
  threadId: string;
  botId: string;
  prompts: string[];
  hasExplicitPrompt: boolean;
  latestUserMsg: Message;
  runFactory: (mergedPrompt: string | undefined, latestUserMsg: Message) => Promise<void>;
}
const botTurnQueues = new Map<string, Array<() => Promise<void>>>();
const activeBotTurnCounts = new Map<string, number>();
const queuedTurnThreadMap = new WeakMap<() => Promise<void>, string>();
const queuedCoalesceMap = new WeakMap<() => Promise<void>, QueuedFollowupCoalesceState>();
const externalBusyWatchers = new Map<string, () => void>();
const QUEUE_ACTIVITY_SUFFIX_RE = /\s*（排队\s*\+\d+）$/;

function getActiveBotTurnCount(key: string): number {
  return activeBotTurnCounts.get(key) ?? 0;
}

export function getBotMaxConcurrency(store: ThreePaceStore, botId: string): number {
  if (isPrimaryAssistantBot(store, botId)) return Number.POSITIVE_INFINITY;
  const bot = store.getSnapshotReadOnly().bots.find((b) => b.id === botId);
  const raw = bot?.maxConcurrency;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(1, Math.min(10, Math.round(raw)));
  }
  return 3;
}

export function isBotAtConcurrencyCapacity(
  store: ThreePaceStore,
  botId: string,
  options?: { bypassStoreBusyCheck?: boolean; queueKey?: string },
): boolean {
  const effectiveQueueKey = options?.queueKey ?? botId;
  const maxConc = effectiveQueueKey === botId ? getBotMaxConcurrency(store, botId) : 1;
  if (!Number.isFinite(maxConc)) return false;
  const localActive = getActiveBotTurnCount(effectiveQueueKey);
  if (maxConc <= 1) {
    const isRunnerActive = effectiveQueueKey === botId ? isThreadAiRunActive(undefined, botId) : false;
    let isStoreBusy = false;
    if (!options?.bypassStoreBusyCheck && effectiveQueueKey === botId) {
      const botSnap = store.getSnapshotReadOnly().bots.find((b) => b.id === botId);
      isStoreBusy = Boolean(botSnap?.busy);
      if (
        isStoreBusy &&
        !isRunnerActive &&
        localActive === 0 &&
        botSnap &&
        !botSnap.isRemoteFriendBot &&
        botSnap.turnPhase === "accepted"
      ) {
        const healed = reconcileGhostBusyBots(store, {
          botId,
          acceptedGraceMs: 0,
          isBotActiveExternally: (id) => getActiveBotTurnCount(id) > 0,
        });
        if (healed.includes(botId)) {
          isStoreBusy = false;
        }
      }
    }
    return localActive >= 1 || isRunnerActive || isStoreBusy;
  }
  const activeRunnerCount = effectiveQueueKey === botId ? getActiveAiRunCount(botId) : 0;
  return Math.max(localActive, activeRunnerCount) >= maxConc;
}

function formatActivityWithQueue(current: string | null | undefined, queueLen: number): string | null {
  const base = (current ?? "").replace(QUEUE_ACTIVITY_SUFFIX_RE, "").trim();
  if (queueLen <= 0) return base || null;
  return base ? `${base}（排队 +${queueLen}）` : `排队等待执行（排队 +${queueLen}）`;
}

function updateBotQueueActivity(store: ThreePaceStore, botId: string): void {
  const queueLen = botTurnQueues.get(botId)?.length ?? 0;
  store.mutate("bot_queue_updated", (snap) => {
    const bot = snap.bots.find((b) => b.id === botId);
    if (!bot) return;
    bot.currentActivity = formatActivityWithQueue(bot.currentActivity, queueLen);
    if (queueLen > 0 && (!bot.turnPhase || bot.turnPhase === "idle")) {
      bot.turnPhase = "queued";
    } else if (queueLen === 0 && !bot.busy && bot.turnPhase === "queued") {
      bot.turnPhase = "idle";
    }
  });
}

function clearExternalBusyWatcher(botId: string): void {
  const unsub = externalBusyWatchers.get(botId);
  if (unsub) {
    unsub();
    externalBusyWatchers.delete(botId);
  }
}

function ensureExternalBusyWatcher(store: ThreePaceStore, botId: string): void {
  if (externalBusyWatchers.has(botId)) return;
  const unsub = store.subscribe((evt) => {
    const shouldCheck =
      (evt.type === "stream_done" && evt.botId === botId) ||
      evt.type === "snapshot_updated";
    if (!shouldCheck) return;
    if (isBotAtConcurrencyCapacity(store, botId)) return;
    clearExternalBusyWatcher(botId);
    void drainBotTurnQueue(store, botId);
  });
  externalBusyWatchers.set(botId, unsub);
}

async function drainBotTurnQueue(store: ThreePaceStore, queueKey: string, botIdForLimit?: string): Promise<void> {
  const limitBotId = botIdForLimit ?? queueKey;
  const maxConc = limitBotId === queueKey ? getBotMaxConcurrency(store, limitBotId) : 1;
  const queue = botTurnQueues.get(queueKey);
  if (!queue || queue.length === 0) {
    botTurnQueues.delete(queueKey);
    clearExternalBusyWatcher(queueKey);
    return;
  }

  while (getActiveBotTurnCount(queueKey) < maxConc && queue.length > 0) {
    const nextTask = queue.shift()!;
    if (queue.length === 0) {
      botTurnQueues.delete(queueKey);
    }
    const nextCount = getActiveBotTurnCount(queueKey) + 1;
    activeBotTurnCounts.set(queueKey, nextCount);

    void (async () => {
      try {
        await nextTask();
      } catch {
        // Individual task failures must not stall subsequent FIFO turns
      } finally {
        const after = Math.max(0, getActiveBotTurnCount(queueKey) - 1);
        if (after === 0) {
          activeBotTurnCounts.delete(queueKey);
        } else {
          activeBotTurnCounts.set(queueKey, after);
        }
        const remaining = botTurnQueues.get(queueKey);
        if (remaining && remaining.length > 0) {
          if (limitBotId === queueKey) {
            updateBotQueueActivity(store, queueKey);
          }
          void drainBotTurnQueue(store, queueKey, limitBotId);
        } else {
          botTurnQueues.delete(queueKey);
          clearExternalBusyWatcher(queueKey);
        }
      }
    })();
  }
}

export function isPrimaryAssistantBot(store: ThreePaceStore, botId: string): boolean {
  const assistantId = store.getSnapshotReadOnly().me.assistantBotId;
  return Boolean(assistantId && botId === assistantId);
}

export function enqueueBotTurn(
  store: ThreePaceStore,
  botId: string,
  threadId: string,
  task: () => Promise<void>,
  options?: {
    bypassStoreBusyCheck?: boolean;
    queueKey?: string;
    coalesceFollowup?: {
      promptText?: string;
      userMsg: Message;
      run: (mergedPrompt: string | undefined, latestUserMsg: Message) => Promise<void>;
    };
  },
): { queued: boolean; queueLength: number } {
  // Personal Assistant runs with unlimited concurrency across all threads and follow-ups
  if (!options?.queueKey && isPrimaryAssistantBot(store, botId)) {
    void Promise.resolve()
      .then(() => task())
      .catch(() => {
        // Isolate concurrent assistant turn failures
      });
    return { queued: false, queueLength: 0 };
  }

  const effectiveQueueKey = options?.queueKey ?? botId;
  const isLocallyActive = getActiveBotTurnCount(effectiveQueueKey) > 0;
  const isBusy = isBotAtConcurrencyCapacity(store, botId, options);

  let queue = botTurnQueues.get(effectiveQueueKey);
  if (!queue) {
    queue = [];
    botTurnQueues.set(effectiveQueueKey, queue);
  }

  if (isBusy && options?.coalesceFollowup) {
    const cf = options.coalesceFollowup;
    const rawPrompt = (cf.promptText ?? cf.userMsg.text ?? "").trim();
    // Coalesce multiple queued follow-up messages for the same (threadId, botId) into 1 single merged turn
    for (const existingTask of queue) {
      const state = queuedCoalesceMap.get(existingTask);
      if (state && state.threadId === threadId && state.botId === botId) {
        if (rawPrompt && state.prompts[state.prompts.length - 1] !== rawPrompt) {
          state.prompts.push(rawPrompt);
        }
        state.latestUserMsg = cf.userMsg;
        state.runFactory = cf.run;
        if (cf.promptText !== undefined) {
          state.hasExplicitPrompt = true;
        }
        if (effectiveQueueKey === botId) {
          updateBotQueueActivity(store, botId);
          if (!isLocallyActive) {
            ensureExternalBusyWatcher(store, botId);
          }
        }
        return { queued: true, queueLength: queue.length };
      }
    }

    const state: QueuedFollowupCoalesceState = {
      threadId,
      botId,
      prompts: rawPrompt ? [rawPrompt] : [],
      hasExplicitPrompt: cf.promptText !== undefined,
      latestUserMsg: cf.userMsg,
      runFactory: cf.run,
    };
    const coalescedTask = async () => {
      const mergedPrompt =
        state.prompts.length > 1
          ? `[合并多条连续追问 · 共 ${state.prompts.length} 条]\n${state.prompts
              .map((p, idx) => `(${idx + 1}) ${p}`)
              .join("\n\n")}`
          : state.hasExplicitPrompt
            ? state.prompts[0]
            : undefined;
      await state.runFactory(mergedPrompt, state.latestUserMsg);
    };
    queuedCoalesceMap.set(coalescedTask, state);
    queuedTurnThreadMap.set(coalescedTask, threadId);
    queue.push(coalescedTask);

    if (effectiveQueueKey === botId) {
      updateBotQueueActivity(store, botId);
      if (!isLocallyActive) {
        ensureExternalBusyWatcher(store, botId);
      }
    }
    return { queued: true, queueLength: queue.length };
  }

  queuedTurnThreadMap.set(task, threadId);
  queue.push(task);

  if (isBusy) {
    if (effectiveQueueKey === botId) {
      updateBotQueueActivity(store, botId);
      if (!isLocallyActive) {
        ensureExternalBusyWatcher(store, botId);
      }
    }
    return { queued: true, queueLength: queue.length };
  }

  void drainBotTurnQueue(store, effectiveQueueKey, botId);
  return { queued: false, queueLength: botTurnQueues.get(effectiveQueueKey)?.length ?? 0 };
}

export function getBotTurnQueueLength(botId: string): number {
  return botTurnQueues.get(botId)?.length ?? 0;
}

export function clearBotTurnQueue(
  store: ThreePaceStore,
  opts?: { botId?: string; threadId?: string },
): number {
  let cleared = 0;
  const affectedBotIds: string[] = [];

  for (const [botId, queue] of Array.from(botTurnQueues.entries())) {
    if (opts?.botId && botId !== opts.botId) continue;
    if (opts?.threadId) {
      const kept = queue.filter((fn) => queuedTurnThreadMap.get(fn) !== opts.threadId);
      const removed = queue.length - kept.length;
      if (removed > 0) {
        cleared += removed;
        affectedBotIds.push(botId);
        if (kept.length > 0) {
          botTurnQueues.set(botId, kept);
        } else {
          botTurnQueues.delete(botId);
          clearExternalBusyWatcher(botId);
        }
      }
    } else {
      cleared += queue.length;
      affectedBotIds.push(botId);
      botTurnQueues.delete(botId);
      clearExternalBusyWatcher(botId);
    }
  }

  for (const botId of affectedBotIds) {
    updateBotQueueActivity(store, botId);
  }
  return cleared;
}

export function stopThreadAndClearQueues(
  store: ThreePaceStore,
  threadId: string,
  botId?: string,
): { ok: boolean; stopped: boolean; clearedQueued: number } {
  const clearedQueued = clearBotTurnQueue(store, { threadId, botId });
  const stoppedRes = stopThreadAiRun(store, threadId, botId);
  return {
    ok: stoppedRes.ok,
    stopped: stoppedRes.stopped || clearedQueued > 0,
    clearedQueued,
  };
}

export type InterruptionKind = "append_param" | "retarget" | "status_query";

export interface InterruptionClassification {
  kind: InterruptionKind;
  confidence: number;
  matched: string | null;
}

export type InterruptionDeliveryState = "delivered" | "applied";

export interface InterruptionRouteResult {
  kind: InterruptionKind;
  delivery?: InterruptionDeliveryState;
  cancelled?: { stopped: boolean; clearedQueued: number };
  queued?: boolean;
}

const STATUS_QUERY_RE =
  /(?:进度|到哪了|好了吗|还要多久|在干嘛|\bstatus\b|\bprogress\b|\beta\b|\bhow long\b|\bdone yet\b)/i;
const RETARGET_RE =
  /(?:不要了|算了|换成|改成|别做|停下|重新|取消|\binstead\b|\bcancel\b|\bstop\b|\bscratch that\b|\bactually,?\s+(?:do|make)\b)/i;
const APPEND_PARAM_BOOST_RE =
  /(?:另外|还有|顺便|加上|\band also\b|\balso\b|\bplus\b)/i;

export function classifyUserInterruption(text: string): InterruptionClassification {
  const trimmed = (text ?? "").trim();
  if (!trimmed) {
    return { kind: "append_param", confidence: 0.5, matched: null };
  }

  const isShortOrQuestion = trimmed.length <= 40 || /[?？]$/.test(trimmed);
  if (isShortOrQuestion) {
    const statusMatch = STATUS_QUERY_RE.exec(trimmed);
    if (statusMatch) {
      return { kind: "status_query", confidence: 0.9, matched: statusMatch[0] };
    }
  }

  const retargetMatch = RETARGET_RE.exec(trimmed);
  if (retargetMatch) {
    return { kind: "retarget", confidence: 0.85, matched: retargetMatch[0] };
  }

  const appendMatch = APPEND_PARAM_BOOST_RE.exec(trimmed);
  if (appendMatch) {
    return { kind: "append_param", confidence: 0.85, matched: appendMatch[0] };
  }

  return { kind: "append_param", confidence: 0.5, matched: null };
}

interface InterruptionDeliveryRecord {
  threadId: string;
  botId: string;
  state: InterruptionDeliveryState;
}

const interruptionDeliveryStates = new Map<string, InterruptionDeliveryRecord>();

export function ackInterruptionApplied(
  threadId: string,
  botId: string,
  userMsgId: string,
): boolean {
  const rec = interruptionDeliveryStates.get(userMsgId);
  if (!rec || rec.threadId !== threadId || rec.botId !== botId) {
    return false;
  }
  rec.state = "applied";
  return true;
}

export function getInterruptionDeliveryState(
  userMsgId: string,
): InterruptionDeliveryState | null {
  return interruptionDeliveryStates.get(userMsgId)?.state ?? null;
}

function recordPendingFactsForInterruption(
  store: ThreePaceStore,
  threadId: string,
  botId: string,
  factText: string,
): void {
  if (!factText.trim()) return;
  try {
    const ledger = getPendingLedger(store.dataDir);
    const waitingItems = ledger.list({ threadId, botId, statuses: ["waiting"] });
    for (const item of waitingItems) {
      ledger.recordFact(item.id, factText);
    }
  } catch {
    // Non-fatal pending ledger hook
  }
}

export function routeUserInterruption(
  store: ThreePaceStore,
  params: {
    botId: string;
    threadId: string;
    userMsg: Message;
    promptText?: string;
    run: (mergedPrompt: string | undefined, latestUserMsg: Message) => Promise<void>;
    answerStatus?: (userMsg: Message) => Promise<void>;
  },
): InterruptionRouteResult {
  const { botId, threadId, userMsg, promptText, run, answerStatus } = params;
  const hasActiveRun = isThreadAiRunActive(threadId, botId) || getActiveBotTurnCount(botId) > 0;

  if (!hasActiveRun) {
    const enq = enqueueBotTurn(
      store,
      botId,
      threadId,
      () => run(promptText, userMsg),
      {
        coalesceFollowup: {
          promptText,
          userMsg,
          run,
        },
      },
    );
    return {
      kind: "append_param",
      queued: enq.queued,
    };
  }

  const textToClassify = (promptText ?? userMsg.text ?? "").trim();
  const classification = classifyUserInterruption(textToClassify);

  if (classification.kind === "status_query") {
    const defaultFrontStatus = async (msg: Message): Promise<void> => {
      const snap = store.getSnapshotReadOnly();
      const bot = snap.bots.find((b) => b.id === botId);
      if (!bot) return;
      const isGroup = snap.groups.some((g) => g.threadId === threadId);
      startThreadAiRun(store, {
        threadId,
        bot,
        userMsg: msg,
        promptText,
        isGroup,
        allowConcurrentInThread: true,
        sessionRole: "front",
        deliveryKind: "ack",
        readOnly: true,
      });
    };
    const handler = answerStatus ?? defaultFrontStatus;
    void Promise.resolve()
      .then(() => handler(userMsg))
      .catch(() => {
        // Isolate front-desk status query errors
      });
    return {
      kind: "status_query",
      queued: false,
    };
  }

  if (classification.kind === "retarget") {
    recordPendingFactsForInterruption(store, threadId, botId, userMsg.text || promptText || "");
    const stopRes = stopThreadAndClearQueues(store, threadId, botId);
    const enq = enqueueBotTurn(store, botId, threadId, () => run(promptText, userMsg));
    return {
      kind: "retarget",
      cancelled: {
        stopped: stopRes.stopped,
        clearedQueued: stopRes.clearedQueued,
      },
      queued: enq.queued,
    };
  }

  // append_param
  recordPendingFactsForInterruption(store, threadId, botId, userMsg.text || promptText || "");
  const enq = enqueueBotTurn(
    store,
    botId,
    threadId,
    () => run(promptText, userMsg),
    {
      coalesceFollowup: {
        promptText,
        userMsg,
        run,
      },
    },
  );
  interruptionDeliveryStates.set(userMsg.id, {
    threadId,
    botId,
    state: "delivered",
  });
  return {
    kind: "append_param",
    delivery: "delivered",
    queued: enq.queued,
  };
}

const KERNEL_TRACKED_TURN_STATES = new Set<string>([
  "queued",
  "running",
  "waiting_approval",
  "interrupted",
]);

/**
 * Reconcile zombie busy/thinking bots and interrupted in-flight runs left over
 * from a previous server restart. Recent interrupted turns (within 15 minutes)
 * are automatically re-woken after a short boot settle delay; older ones are
 * cleanly finalized so no bot ever remains permanently stuck in "thinking".
 */
export function recoverInterruptedRunsOnStartup(store: ThreePaceStore): {
  resetBots: number;
  requeued: Array<{ threadId: string; botId: string; messageId: string }>;
} {
  const now = Date.now();
  const RECENT_WINDOW_MS = 15 * 60 * 1000;
  let resetBots = 0;
  const toRewake: Array<{ threadId: string; botId: string; messageId: string }> = [];
  const seenKeys = new Set<string>();
  const managedWorkflows = store.peekInterruptedWorkflowsToResume();
  const managedMessageIds = new Set(
    managedWorkflows.map((it) => it.messageId).filter((id): id is string => Boolean(id)),
  );
  const managedThreadBotKeys = new Set(
    managedWorkflows.map((it) => `${it.threadId}::${it.botId}`),
  );
  const kernelBridge = getActiveKernelBridge(store);
  const persistedKernelTurnsByThread = new Map<string, KernelTurnRun[]>();
  if (kernelBridge && !kernelBridge.kernel.turnStore.ready) {
    const rawTurns = store.getKv<unknown>(KERNEL_TURNS_KV_KEY);
    if (Array.isArray(rawTurns)) {
      for (const item of rawTurns) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Partial<KernelTurnRun>;
        if (typeof rec.id !== "string" || typeof rec.threadId !== "string" || typeof rec.state !== "string") {
          continue;
        }
        const list = persistedKernelTurnsByThread.get(rec.threadId) ?? [];
        list.push(item as KernelTurnRun);
        persistedKernelTurnsByThread.set(rec.threadId, list);
      }
    }
  }
  const getKernelTurnsForThread = (threadId: string): readonly KernelTurnRun[] => {
    if (!kernelBridge) return [];
    if (kernelBridge.kernel.turnStore.ready) {
      return kernelBridge.kernel.turnStore.listByThread(threadId);
    }
    return persistedKernelTurnsByThread.get(threadId) ?? [];
  };
  const isKernelTrackedTaskLine = (tl: TaskLineItem): boolean => {
    if (!kernelBridge) return false;
    if (kernelBridge.isBotLiveInThread(tl.leadBotId, tl.threadId)) return true;
    const turns = getKernelTurnsForThread(tl.threadId);
    for (const turn of turns) {
      if (turn.id === tl.id || turn.rootTurnId === tl.id) return true;
      if (tl.cardMessageId && (turn.replyMessageId === tl.cardMessageId || turn.id === tl.cardMessageId)) {
        return true;
      }
      if (
        KERNEL_TRACKED_TURN_STATES.has(turn.state) &&
        (turn.botId === tl.leadBotId || turn.initiatorBotId === tl.leadBotId)
      ) {
        return true;
      }
    }
    return false;
  };
  const isKernelTrackedMessage = (threadId: string, messageId: string): boolean => {
    if (!kernelBridge || !messageId) return false;
    const turns = getKernelTurnsForThread(threadId);
    for (const turn of turns) {
      if (turn.replyMessageId === messageId || turn.id === messageId) return true;
    }
    return false;
  };
  const isKernelTrackedTrigger = (threadId: string, botId: string, triggerMessageId: string): boolean => {
    if (!kernelBridge || !triggerMessageId) return false;
    const turns = getKernelTurnsForThread(threadId);
    for (const turn of turns) {
      if (
        turn.triggerMessageId === triggerMessageId &&
        (turn.botId === botId || turn.initiatorBotId === botId)
      ) {
        return true;
      }
    }
    return false;
  };

  store.mutate("startup_reconcile_runs", (snap) => {
    for (const bot of snap.bots) {
      if (
        kernelBridge &&
        (kernelBridge.kernel.liveTurns.isBotBusy(bot.id) ||
          (bot.activeThreadId && kernelBridge.isBotLiveInThread(bot.id, bot.activeThreadId)))
      ) {
        continue;
      }
      if (bot.busy || (bot.turnPhase && bot.turnPhase !== "idle")) {
        bot.busy = false;
        bot.turnPhase = "idle";
        bot.activeThreadId = null;
        bot.activeSurface = null;
        bot.currentActivity = null;
        resetBots += 1;
      }
    }

    for (const tl of snap.taskLines) {
      if (tl.status !== "running") continue;
      // Interrupted workflows queued for bootResumeTimer MUST NOT be marked failed or have their card message spliced!
      if (
        (tl.cardMessageId && managedMessageIds.has(tl.cardMessageId)) ||
        managedThreadBotKeys.has(`${tl.threadId}::${tl.leadBotId}`)
      ) {
        continue;
      }
      // Workflow-net task lines are resumed cleanly by workflow-net runtime; never flash them to failed/blocked on restart
      if (tl.id.startsWith("tl_wf_")) {
        continue;
      }
      // Loops with persisted state are resumed cleanly by resumeInterruptedLoopsOnStartup()
      if (
        tl.liveTaskCard?.loopState &&
        (tl.liveTaskCard.loopState.status === "running" ||
          tl.liveTaskCard.loopState.interruptedByRestart === true)
      ) {
        continue;
      }
      // Kernel-tracked or kernel-reconciled turns are owned by @3pace/kernel; never mark failed, splice bubbles, or replay.
      if (isKernelTrackedTaskLine(tl)) {
        continue;
      }
      const msgs = snap.messagesByThread[tl.threadId] ?? [];
      const trailingEmptyIdx = (() => {
        const exactIdx = tl.cardMessageId
          ? msgs.findIndex((m) => m && m.id === tl.cardMessageId)
          : msgs.findIndex((m) => m && (m as Message & { taskLineId?: string }).taskLineId === tl.id);
        if (exactIdx < 0) return -1;
        const target = msgs[exactIdx];
        if (!target || !isEmptyGhostBotMessage(target)) return -1;
        if (isKernelTrackedMessage(tl.threadId, target.id)) return -1;
        return exactIdx;
      })();

      const isRecent = now - (tl.updatedAt || tl.createdAt || 0) <= RECENT_WINDOW_MS;
      let triggeringUserMsg: Message | undefined;
      if (isRecent) {
        const searchFrom = trailingEmptyIdx >= 0 ? trailingEmptyIdx - 1 : msgs.length - 1;
        for (let i = searchFrom; i >= Math.max(0, searchFrom - 6); i -= 1) {
          const cand = msgs[i];
          if (cand && cand.role === "user" && cand.text.trim()) {
            triggeringUserMsg = cand;
            break;
          }
        }
      }

      tl.status = "failed";
      tl.completedAt = now;
      tl.updatedAt = now;
      for (const st of tl.steps) {
        if (st.status === "running") st.status = "blocked";
      }

      if (
        triggeringUserMsg &&
        trailingEmptyIdx >= 0 &&
        !isKernelTrackedTrigger(tl.threadId, tl.leadBotId, triggeringUserMsg.id)
      ) {
        // Remove the empty orphaned placeholder so re-wake creates a clean fresh reply
        msgs.splice(trailingEmptyIdx, 1);
        const dedupKey = `${tl.threadId}::${tl.leadBotId}::${triggeringUserMsg.id}`;
        if (!seenKeys.has(dedupKey)) {
          seenKeys.add(dedupKey);
          toRewake.push({
            threadId: tl.threadId,
            botId: tl.leadBotId,
            messageId: triggeringUserMsg.id,
          });
        }
      } else if (trailingEmptyIdx >= 0) {
        msgs[trailingEmptyIdx]!.text = "（服务重启导致本次生成中断）";
      }
    }
  });

  if (toRewake.length > 0 && !process.env.VITEST && process.env.NODE_ENV !== "test") {
    const timer = setTimeout(() => {
      for (const item of toRewake) {
        try {
          getPickMessageForBotImpl()(store, item.threadId, item.messageId, item.botId);
        } catch {
          // ignore recovery failures
        }
      }
    }, 1500);
    timer.unref?.();
  }

  return { resetBots, requeued: toRewake };
}

function isEmptyGhostBotMessage(msg: Message): boolean {
  return (
    msg.role === "bot" &&
    !(msg.text || "").trim() &&
    !msg.liveTaskCard &&
    !(msg.attachments && msg.attachments.length > 0) &&
    !msg.actionCard &&
    !msg.blindResult &&
    !msg.skillShare &&
    !msg.interviewSession
  );
}

function isPlainTextBotMessage(msg: Message): boolean {
  return (
    msg.role === "bot" &&
    Boolean((msg.text || "").trim()) &&
    !msg.liveTaskCard &&
    !(msg.attachments && msg.attachments.length > 0) &&
    !msg.actionCard &&
    !msg.blindResult &&
    !msg.skillShare &&
    !msg.interviewSession
  );
}

function isDuplicateOfPrecedingBotMessage(msgs: readonly Message[], idx: number): boolean {
  if (idx <= 0) return false;
  const cur = msgs[idx];
  if (!cur || !cur.senderBotId || !isPlainTextBotMessage(cur)) return false;
  const normText = (cur.text || "").trim();
  const curAt = cur.createdAt ?? Date.now();
  // Find immediately preceding visible message (skip internal bot comms / hidden dispatches)
  for (let i = idx - 1; i >= 0; i -= 1) {
    const prev = msgs[i];
    if (!prev) continue;
    const flags = prev as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean };
    if (prev.visibility === "internal" || flags.hiddenDispatch === true || flags.internalBotComm === true) continue;
    if (prev.role !== "bot" || prev.senderBotId !== cur.senderBotId) return false;
    const prevAt = prev.createdAt ?? 0;
    if (Math.abs(curAt - prevAt) > 15_000) return false;
    return (prev.text || "").trim() === normText;
  }
  return false;
}

export function finalizeCompletedBotTurn(
  store: ThreePaceStore,
  opts: {
    threadId: string;
    botId: string;
    botMessageId?: string | null;
    checkDuplicate?: boolean;
  },
): { removed: boolean } {
  const snapNow = store.getSnapshotReadOnly();
  const msgs = snapNow.messagesByThread[opts.threadId] ?? [];
  const msgIdx = opts.botMessageId ? msgs.findIndex((m) => m.id === opts.botMessageId) : -1;
  const targetMsg = msgIdx >= 0 ? msgs[msgIdx] : undefined;

  const shouldRemoveGhost = Boolean(targetMsg && isEmptyGhostBotMessage(targetMsg));
  const shouldRemoveDup = Boolean(
    !shouldRemoveGhost &&
      opts.checkDuplicate !== false &&
      targetMsg &&
      isDuplicateOfPrecedingBotMessage(msgs, msgIdx),
  );

  const groupForSanitize = snapNow.groups.find((g) => g.threadId === opts.threadId);
  const sanitizedGroupText =
    !shouldRemoveGhost &&
    !shouldRemoveDup &&
    targetMsg &&
    targetMsg.role === "bot" &&
    groupForSanitize &&
    targetMsg.text.includes("@")
      ? sanitizeGroupNonMemberMentions(snapNow, groupForSanitize, targetMsg.text)
      : null;
  const shouldSanitizeMentions = Boolean(
    sanitizedGroupText !== null && targetMsg && sanitizedGroupText !== targetMsg.text,
  );

  const botNow = snapNow.bots.find((b) => b.id === opts.botId);
  const hasQueued = (botTurnQueues.get(opts.botId)?.length ?? 0) > 0;
  const hasOtherActiveRun = isThreadAiRunActive(undefined, opts.botId);
  const shouldResetBot = Boolean(
    !hasOtherActiveRun &&
      !hasQueued &&
      botNow &&
      (botNow.busy || (botNow.turnPhase && botNow.turnPhase !== "idle")),
  );

  const runPostFinalizeKernelHooks = (finalMsg: Message | undefined): void => {
    if (!finalMsg) return;
    try {
      const bridge = getActiveKernelBridge(store);
      if (!bridge) return;

      // Find the immediately preceding user message for learning reflection & recall indexing
      let prevUserMsg: Message | undefined;
      if (msgIdx > 0) {
        for (let i = msgIdx - 1; i >= 0; i -= 1) {
          const cand = msgs[i];
          if (cand && cand.role === "user" && (cand.text || "").trim()) {
            prevUserMsg = cand;
            break;
          }
        }
      }

      // 1. LearningLoop observation + debounced KV persistence (never fails the turn)
      try {
        const toolSteps = finalMsg.liveTaskCard?.steps?.length ?? 0;
        const obs = bridge.learningLoop.observeTurn({
          userText: prevUserMsg?.text ?? "",
          replyText: finalMsg.text ?? "",
          toolSteps,
          retries: 0,
        });
        if (obs.outcome !== "skipped") {
          bridge.persistLearning();
        }
      } catch {
        // Learning loop observation must never fail turn finalization
      }

      // 2. FTS5 SessionRecall indexing on finalize (never fails the turn)
      try {
        if (prevUserMsg) {
          bridge.indexMessageForRecall(opts.threadId, prevUserMsg);
        }
        bridge.indexMessageForRecall(opts.threadId, finalMsg);
      } catch {
        // Recall indexing must never fail turn finalization
      }
    } catch {
      // Kernel bridge lookup must never fail turn finalization
    }
  };

  const sweepPendingLedgerSafe = (): void => {
    try {
      getPendingLedger(store.dataDir).sweepExpired();
    } catch {
      // Pending ledger sweep must never fail turn finalization
    }
  };

  if (!shouldRemoveGhost && !shouldRemoveDup && !shouldResetBot && !shouldSanitizeMentions) {
    runPostFinalizeKernelHooks(targetMsg);
    sweepPendingLedgerSafe();
    return { removed: false };
  }

  let removedMessageId: string | null = null;
  let committedMsg: Message | undefined = targetMsg;
  store.mutate("bot_turn_post_cleanup", (draft, helpers) => {
    if ((shouldRemoveGhost || shouldRemoveDup) && opts.botMessageId) {
      const list = draft.messagesByThread[opts.threadId];
      if (list) {
        const idx = list.findIndex((m) => m.id === opts.botMessageId);
        const msg = idx >= 0 ? list[idx] : undefined;
        if (
          msg &&
          (isEmptyGhostBotMessage(msg) ||
            (opts.checkDuplicate !== false && isDuplicateOfPrecedingBotMessage(list, idx)))
        ) {
          list.splice(idx, 1);
          removedMessageId = opts.botMessageId;
        }
      }
    } else if (shouldSanitizeMentions && opts.botMessageId && sanitizedGroupText !== null) {
      const list = draft.messagesByThread[opts.threadId];
      const msg = list?.find((m) => m.id === opts.botMessageId);
      if (msg && msg.text !== sanitizedGroupText) {
        msg.text = sanitizedGroupText;
        committedMsg = { ...msg };
        helpers.emitMessage(msg);
        const th = draft.threads.find((t) => t.id === opts.threadId);
        if (th && list && list[list.length - 1]?.id === msg.id) {
          th.lastMessagePreview = sanitizedGroupText.slice(0, 120);
        }
      }
    }
    if (shouldResetBot && !isThreadAiRunActive(undefined, opts.botId)) {
      const bot = draft.bots.find((b) => b.id === opts.botId);
      if (bot) {
        bot.busy = false;
        bot.turnPhase = "idle";
        bot.activeThreadId = null;
        bot.activeSurface = null;
        bot.currentActivity = null;
      }
    }
  });

  if (removedMessageId) {
    store.broadcast({
      type: "message_deleted",
      threadId: opts.threadId,
      messageId: removedMessageId,
      at: Date.now(),
    });
  } else {
    runPostFinalizeKernelHooks(committedMsg);
  }
  sweepPendingLedgerSafe();
  return { removed: Boolean(removedMessageId) };
}

export function runQueuedBotAiTurn(
  store: ThreePaceStore,
  params: Parameters<typeof startThreadAiRun>[1],
  onStarted?: (placeholder: Message) => void,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let turnCompleteCalled = false;
    let placeholderId: string | null = null;
    let unsubscribe: (() => void) | null = null;
    let streamDoneFallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (streamDoneFallbackTimer) {
        clearTimeout(streamDoneFallbackTimer);
        streamDoneFallbackTimer = null;
      }
      unsubscribe?.();
      unsubscribe = null;
      try {
        finalizeCompletedBotTurn(store, {
          threadId: params.threadId,
          botId: params.bot.id,
          botMessageId: placeholderId,
          checkDuplicate: true,
        });
      } catch {
        // non-fatal post-turn cleanup
      }
      resolve();
    };

    unsubscribe = store.subscribe((evt) => {
      if (evt.type === "stream_done" && placeholderId && evt.messageId === placeholderId) {
        // Defer settlement slightly so onTurnComplete (and any handoffs it schedules) runs first;
        // acts only as a safety fallback if stream_done was emitted without onTurnComplete.
        if (!turnCompleteCalled && !settled && !streamDoneFallbackTimer) {
          streamDoneFallbackTimer = setTimeout(() => {
            streamDoneFallbackTimer = null;
            if (!turnCompleteCalled) finish();
          }, 25);
          streamDoneFallbackTimer.unref?.();
        }
      }
    });

    try {
      const origOnTurnComplete = params.onTurnComplete;
      const placeholder = startThreadAiRun(store, {
        ...params,
        onTurnComplete: (info) => {
          turnCompleteCalled = true;
          if (streamDoneFallbackTimer) {
            clearTimeout(streamDoneFallbackTimer);
            streamDoneFallbackTimer = null;
          }
          try {
            const cleanup = finalizeCompletedBotTurn(store, {
              threadId: info.threadId,
              botId: info.bot.id,
              botMessageId: info.botMessageId ?? placeholderId,
              checkDuplicate: true,
            });
            if (!cleanup.removed) {
              pushCompletedBotMessageToP2p(store, info);
            }
            origOnTurnComplete?.(info);
          } finally {
            finish();
          }
        },
      });
      placeholderId = placeholder.id;
      onStarted?.(placeholder);
      if ((botTurnQueues.get(params.bot.id)?.length ?? 0) > 0) {
        updateBotQueueActivity(store, params.bot.id);
      }
    } catch {
      finish();
    }
  });
}

let frontDeskTurnSeq = 0;

export function scheduleAssignmentTurn(
  store: ThreePaceStore,
  params: Parameters<AssignmentTurnScheduler>[1],
  options?: { frontDeskBudget?: Partial<FrontDeskBudget>; turnId?: string },
): void {
  let completionCalled = false;
  const completeOnce: typeof params.onTurnComplete = params.onTurnComplete
    ? (info) => {
        if (completionCalled) return;
        completionCalled = true;
        params.onTurnComplete?.(info);
      }
    : undefined;

  const enqueueWorkerPath = (override?: { sessionRole?: "worker" | "front"; readOnly?: boolean }) => {
    enqueueBotTurn(
      store,
      params.bot.id,
      params.threadId,
      () =>
        runQueuedBotAiTurn(store, {
          threadId: params.threadId,
          bot: params.bot,
          userMsg: params.userMsg,
          promptText: params.promptText,
          isGroup: params.isGroup,
          allowConcurrentInThread: params.allowConcurrentInThread ?? true,
          sessionRole: override?.sessionRole ?? params.sessionRole ?? "worker",
          readOnly: override?.readOnly !== undefined ? override.readOnly : params.readOnly,
          taskLineId: params.taskLineId,
          omitReplyTo: params.omitReplyTo,
          isWorkflowDeliveryTurn: params.isWorkflowDeliveryTurn,
          blindResult: params.blindResult,
          customRunner: params.customRunner,
          onTurnComplete: completeOnce
            ? (info) =>
                completeOnce({
                  threadId: info.threadId,
                  bot: info.bot,
                  finalText: info.finalText,
                  botMessageId: info.botMessageId,
                  aborted: info.aborted,
                })
            : undefined,
        }),
      params.isWorkflowDeliveryTurn ? { bypassStoreBusyCheck: true } : undefined,
    );
  };

  if (params.sessionRole === "front") {
    // Front-Desk consultation: bypass worker queue so it never blocks or waits behind busy worker
    const turnId = options?.turnId?.trim() || `fd_${Date.now().toString(36)}_${++frontDeskTurnSeq}`;
    const originalReadOnly = params.readOnly ?? true;
    beginFrontDeskTurn(params.threadId, params.bot.id, {
      ...options?.frontDeskBudget,
      turnId,
    });
    scheduleFrontDeskLatencyTimer(params.threadId, params.bot.id, turnId);

    try {
      startThreadAiRun(store, {
        threadId: params.threadId,
        bot: params.bot,
        userMsg: params.userMsg,
        promptText: params.promptText,
        isGroup: params.isGroup,
        allowConcurrentInThread: true,
        sessionRole: "front",
        deliveryKind: "ack",
        readOnly: originalReadOnly,
        taskLineId: params.taskLineId,
        omitReplyTo: params.omitReplyTo,
        isWorkflowDeliveryTurn: params.isWorkflowDeliveryTurn,
        blindResult: params.blindResult,
        customRunner: params.customRunner,
        onTurnComplete: (info) => {
          const finalFdState = endFrontDeskTurn(params.threadId, params.bot.id, turnId);
          if (
            finalFdState &&
            (finalFdState.escalated || finalFdState.softLatencyExceeded) &&
            params.userMsg &&
            !info.aborted
          ) {
            // Preserve the original permission ceiling during escalation; never widen readOnly: true -> false.
            enqueueWorkerPath({ sessionRole: "worker", readOnly: originalReadOnly });
            return;
          }
          completeOnce?.({
            threadId: info.threadId,
            bot: info.bot,
            finalText: info.finalText,
            botMessageId: info.botMessageId,
            aborted: info.aborted,
          });
        },
      });
    } catch (err) {
      endFrontDeskTurn(params.threadId, params.bot.id, turnId);
      throw err;
    }
    return;
  }
  enqueueWorkerPath();
}

registerAssignmentTurnScheduler((store, params) => {
  scheduleAssignmentTurn(store, params);
});

export interface BackgroundResultEmitMeta {
  reason: "urgent" | "watching" | "window_flush" | "manual_flush";
}

export type BackgroundResultEmitListener = (
  threadId: string,
  batch: BackgroundResult[],
  meta: BackgroundResultEmitMeta,
  message: Message,
) => void;

export interface PublishBackgroundTaskResultOptions {
  store: ThreePaceStore;
  threadId: string;
  botId: string;
  /** Latest-wins dedupe key (defaults to `${botId}:${id}`) */
  dedupeKey?: string;
  id?: string;
  summary: string;
  phase?: string;
  stuckMs?: number;
  needsApproval?: boolean;
  urgency?: ResultUrgency;
  urgentReason?: UrgentReason;
  createdAt?: number;
  windowMs?: number;
  onEmit?: BackgroundResultEmitListener;
}

interface StoreBackgroundCoalescerEntry {
  coalescer: ResultCoalescer;
  listeners: Set<BackgroundResultEmitListener>;
}

const activeThreadViewers = new Set<string>();
const backgroundResultCoalescers = new Map<ThreePaceStore, StoreBackgroundCoalescerEntry>();
let backgroundResultSeq = 0;

function formatCoalescedBackgroundBatch(batch: BackgroundResult[]): string {
  if (batch.length === 1) {
    return batch[0]!.summary;
  }
  const lines = batch.map((item, idx) => `${idx + 1}. ${item.summary}`);
  return `[后台任务汇总 · 共 ${batch.length} 项已完成]\n${lines.join("\n")}`;
}

function getOrCreateBackgroundCoalescer(
  store: ThreePaceStore,
  windowMs?: number,
): StoreBackgroundCoalescerEntry {
  const existing = backgroundResultCoalescers.get(store);
  if (existing) return existing;

  const listeners = new Set<BackgroundResultEmitListener>();
  const coalescer = new ResultCoalescer({
    windowMs: windowMs ?? COALESCE_WINDOW_MS,
    isUserActivelyWatching: (threadId) => activeThreadViewers.has(threadId),
    setTimer: ((fn: (...args: unknown[]) => void, ms?: number) => {
      const timer = globalThis.setTimeout(fn, ms);
      timer.unref?.();
      return timer;
    }) as typeof setTimeout,
    clearTimer: ((timer: ReturnType<typeof setTimeout>) => {
      globalThis.clearTimeout(timer);
    }) as typeof clearTimeout,
    emit: (threadId, batch, meta) => {
      if (batch.length === 0) return;
      const now = Date.now();
      const text = formatCoalescedBackgroundBatch(batch);
      const lastItem = batch[batch.length - 1]!;
      const senderBotId = lastItem.botId;

      let emittedMsg: Message | null = null;
      store.mutate("background_result_coalesced", (draft, helpers) => {
        const bot = draft.bots.find((b) => b.id === senderBotId);
        const msg: Message = {
          id: `msg_bg_${now.toString(36)}_${++backgroundResultSeq}`,
          threadId,
          role: "bot",
          senderBotId,
          senderName: bot?.name ?? senderBotId,
          kind: "text",
          text,
          deliveryKind: "final",
          createdAt: now,
        };
        (draft.messagesByThread[threadId] ??= []).push(msg);
        const thread = draft.threads.find((t) => t.id === threadId);
        if (thread) {
          thread.lastMessagePreview = text.slice(0, 120);
          thread.lastMessageAt = now;
          if (!activeThreadViewers.has(threadId)) {
            thread.unreadCount = (thread.unreadCount || 0) + 1;
          }
        }
        helpers.emitMessage(msg);
        emittedMsg = msg;
      });

      if (emittedMsg) {
        try {
          pushMessageToP2pIfRegistered(store, threadId, emittedMsg);
        } catch {
          // Best-effort P2P sync must never block local background result delivery
        }
        for (const listener of listeners) {
          try {
            listener(threadId, batch, meta, emittedMsg);
          } catch {
            // Isolate observer errors
          }
        }
      }
    },
  });

  const entry: StoreBackgroundCoalescerEntry = { coalescer, listeners };
  backgroundResultCoalescers.set(store, entry);
  return entry;
}

export function setThreadActiveViewer(threadId: string, active: boolean): void {
  const tid = threadId.trim();
  if (!tid) return;
  if (active) {
    activeThreadViewers.add(tid);
    for (const entry of backgroundResultCoalescers.values()) {
      entry.coalescer.flush(tid, "manual_flush");
    }
  } else {
    activeThreadViewers.delete(tid);
  }
}

export function isThreadActiveViewer(threadId: string): boolean {
  return activeThreadViewers.has(threadId.trim());
}

export function publishBackgroundTaskResult(
  opts: PublishBackgroundTaskResultOptions,
): "emitted_now" | "buffered" | "dropped_obsolete" {
  const entry = getOrCreateBackgroundCoalescer(opts.store, opts.windowMs);
  if (opts.onEmit) {
    entry.listeners.add(opts.onEmit);
  }

  const classified = classifyResultUrgency({
    phase: opts.phase,
    stuckMs: opts.stuckMs,
    needsApproval: opts.needsApproval,
  });
  const urgency: ResultUrgency = opts.urgency ?? classified.urgency;
  const urgentReason: UrgentReason | undefined =
    urgency === "urgent" ? (opts.urgentReason ?? classified.urgentReason) : undefined;

  const id = opts.id?.trim() || `bgres_${Date.now().toString(36)}_${++backgroundResultSeq}`;
  const dedupeKey = opts.dedupeKey?.trim() || `${opts.botId}:${id}`;

  const result: BackgroundResult = {
    id,
    threadId: opts.threadId,
    botId: opts.botId,
    dedupeKey,
    urgency,
    ...(urgentReason ? { urgentReason } : {}),
    summary: opts.summary,
    createdAt: opts.createdAt ?? Date.now(),
  };

  return entry.coalescer.submit(result);
}

export function flushBackgroundTaskResults(store?: ThreePaceStore, threadId?: string): number {
  if (store) {
    const entry = backgroundResultCoalescers.get(store);
    if (!entry) return 0;
    return threadId ? entry.coalescer.flush(threadId, "manual_flush") : entry.coalescer.flushAll();
  }
  let total = 0;
  for (const entry of backgroundResultCoalescers.values()) {
    total += threadId ? entry.coalescer.flush(threadId, "manual_flush") : entry.coalescer.flushAll();
  }
  return total;
}

export function disposeBackgroundResultCoalescer(store?: ThreePaceStore): void {
  if (store) {
    const entry = backgroundResultCoalescers.get(store);
    if (entry) {
      entry.coalescer.dispose();
      entry.listeners.clear();
      backgroundResultCoalescers.delete(store);
    }
    return;
  }
  for (const entry of backgroundResultCoalescers.values()) {
    entry.coalescer.dispose();
    entry.listeners.clear();
  }
  backgroundResultCoalescers.clear();
  activeThreadViewers.clear();
}

