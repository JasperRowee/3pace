import type {
  AppBootstrapSnapshot,
  LiveTaskCardPayload,
  LoopLedgerEntry,
  LoopRunState,
  Message,
  TaskLineItem,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { createActionCardAndNeedsYou, makeId } from "../permissions.ts";

export const DEFAULT_LOOP_MAX_ROUNDS = 10;
export const LOOP_NO_PROGRESS_CIRCUIT_BREAKER = 3;

export interface ActiveLoopMeta {
  threadId: string;
  loopId: string;
  taskLineId: string;
  botId: string;
  goalPrompt: string;
  cardMessageId: string | null;
}

export type LoopRoundDispatchHandler = (
  store: ThreePaceStore,
  input: {
    threadId: string;
    botId: string;
    taskLineId: string;
    cardMessageId: string | null;
    round: number;
    promptText: string;
    loopState: LoopRunState;
  },
) => void;

const activeLoopMetaByThread = new Map<string, ActiveLoopMeta>();
let loopRoundDispatcher: LoopRoundDispatchHandler | null = null;

export function registerLoopRoundDispatcher(handler: LoopRoundDispatchHandler | null): void {
  loopRoundDispatcher = handler;
}

export function clearThreadLoopMeta(threadId: string): void {
  activeLoopMetaByThread.delete(threadId);
}

function findActiveLoopTaskLine(snap: AppBootstrapSnapshot, threadId: string): TaskLineItem | undefined {
  const meta = activeLoopMetaByThread.get(threadId);
  if (meta) {
    const exact = (snap.taskLines ?? []).find((t) => t.id === meta.taskLineId);
    if (exact?.liveTaskCard?.loopState) return exact;
  }
  return (snap.taskLines ?? []).find(
    (t) =>
      t.threadId === threadId &&
      Boolean(t.liveTaskCard?.loopState) &&
      t.liveTaskCard!.loopState!.status !== "completed" &&
      t.liveTaskCard!.loopState!.status !== "stopped",
  );
}

function syncLoopCardMessageInDraft(
  draft: AppBootstrapSnapshot,
  helpers: { emitMessage: (msg: Message) => void },
  taskLine: TaskLineItem,
  botName: string,
): Message {
  const card = taskLine.liveTaskCard!;
  const list = (draft.messagesByThread[taskLine.threadId] ??= []);
  const existing =
    (taskLine.cardMessageId ? list.find((m) => m.id === taskLine.cardMessageId) : undefined) ??
    list.find((m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === taskLine.id);

  if (existing) {
    existing.text = card.title;
    existing.liveTaskCard = structuredClone(card);
    taskLine.cardMessageId = existing.id;
    if (card.loopState) card.loopState.cardMessageId = existing.id;
    return existing;
  }

  const msg: Message = {
    id: makeId("msg"),
    threadId: taskLine.threadId,
    role: "bot",
    senderBotId: taskLine.leadBotId,
    senderName: botName,
    kind: "task_card",
    text: card.title,
    liveTaskCard: structuredClone(card),
    createdAt: card.startedAt,
  };
  list.push(msg);
  helpers.emitMessage(msg);
  taskLine.cardMessageId = msg.id;
  if (card.loopState) {
    card.loopState.cardMessageId = msg.id;
    msg.liveTaskCard = structuredClone(card);
  }
  return msg;
}

export function buildLoopRoundPrompt(goalPrompt: string, loopState: LoopRunState): string {
  const recentLedger = loopState.ledger
    .filter((entry) => entry.round < loopState.currentRound)
    .slice(-5);
  const ledgerLines =
    recentLedger.length > 0
      ? recentLedger
          .map(
            (e) =>
              `- Round ${e.round} [${e.status}]${e.metric ? ` (${e.metric})` : ""}: ${e.summary}`,
          )
          .join("\n")
      : "- （首轮执行，尚无历史实验记录）";

  const maxLabel = loopState.maxRounds === null ? "不限轮次" : `${loopState.maxRounds} 轮`;
  return [
    `[持续循环优化 · Round ${loopState.currentRound} / ${maxLabel}]`,
    "请围绕以下目标执行本轮验证与改进（上下文已按轮次精简，请基于下方实验台账继续推进，避免重复已失败方案）：",
    "",
    "[原始目标]",
    goalPrompt.trim(),
    "",
    "[近期实验台账 / Experimental Ledger]",
    ledgerLines,
    "",
    "[本轮收敛标记（可选，写在回复末尾）]",
    "- 若目标已完全达成并通过验证，请在末尾附上 `[[loop:passed]]`",
    "- 若本轮无实质进展/指标未改善，请在末尾附上 `[[loop:no_progress]]`",
    "- 若本轮执行失败需继续下一轮修复，请在末尾附上 `[[loop:failed]]`",
    "- 可附带指标：`[[metric: 例如 tests=12/12, latency=45ms]]`",
  ].join("\n");
}

function normalizeSummaryForCompare(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "").slice(0, 120);
}

export function evaluateLoopRoundFromText(
  finalText: string,
  prevLedger: LoopLedgerEntry[],
): { summary: string; metric: string | null; status: "passed" | "failed" | "no_progress" } {
  const raw = finalText.trim();
  const metricMatch = raw.match(/\[\[metric:\s*([^\]]+)\]\]/i);
  const metric = metricMatch?.[1]?.trim() || null;

  let status: "passed" | "failed" | "no_progress" = "failed";
  if (/\[\[loop:passed\]\]/i.test(raw) || /LOOP_STATUS:\s*passed/i.test(raw)) {
    status = "passed";
  } else if (/\[\[loop:no_progress\]\]/i.test(raw) || /LOOP_STATUS:\s*no_progress/i.test(raw)) {
    status = "no_progress";
  } else if (/\[\[loop:failed\]\]/i.test(raw) || /LOOP_STATUS:\s*failed/i.test(raw)) {
    status = "failed";
  } else if (!raw) {
    status = "no_progress";
  }

  const cleaned = raw
    .replace(/\[\[loop:(?:passed|failed|no_progress)\]\]/gi, "")
    .replace(/\[\[metric:[^\]]+\]\]/gi, "")
    .replace(/LOOP_STATUS:\s*(?:passed|failed|no_progress)/gi, "")
    .trim();

  const firstMeaningfulLine =
    cleaned
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "本轮未产生有效输出";
  const summary = firstMeaningfulLine.slice(0, 160);

  // If no explicit marker was emitted, detect repeated identical output as no_progress
  if (
    status === "failed" &&
    !/\[\[loop:failed\]\]/i.test(raw) &&
    !/LOOP_STATUS:\s*failed/i.test(raw)
  ) {
    const prevFinished = [...prevLedger]
      .reverse()
      .find((e) => e.status !== "running" && e.summary.trim().length > 0);
    if (
      prevFinished &&
      normalizeSummaryForCompare(prevFinished.summary) === normalizeSummaryForCompare(summary)
    ) {
      status = "no_progress";
    }
  }

  return { summary, metric, status };
}

export function getActiveLoopState(store: ThreePaceStore, threadId: string): LoopRunState | null {
  const snap = store.getSnapshot();
  const tl = findActiveLoopTaskLine(snap, threadId);
  return tl?.liveTaskCard?.loopState ? structuredClone(tl.liveTaskCard.loopState) : null;
}

export function startThreadLoop(
  store: ThreePaceStore,
  input: {
    threadId: string;
    botId: string;
    goalPrompt: string;
    maxRounds?: number | null;
    taskLineId?: string | null;
  },
): {
  loopState: LoopRunState;
  taskLineId: string;
  cardMessageId: string;
  roundPrompt: string;
} {
  const now = Date.now();
  const maxRounds =
    input.maxRounds === undefined
      ? DEFAULT_LOOP_MAX_ROUNDS
      : input.maxRounds === null
        ? null
        : Math.max(1, Math.min(100, Math.round(input.maxRounds)));
  const cleanGoal = input.goalPrompt.trim();

  const created = store.mutate("loop_started", (snap, helpers) => {
    const bot = snap.bots.find((b) => b.id === input.botId) ?? snap.bots[0];
    const botId = bot?.id ?? input.botId;
    const botName = bot?.name ?? "AI";

    snap.taskLines ??= [];
    let taskLine = input.taskLineId
      ? snap.taskLines.find((t) => t.id === input.taskLineId)
      : undefined;

    if (!taskLine) {
      const tlId = input.taskLineId || makeId("tl");
      taskLine = {
        id: tlId,
        threadId: input.threadId,
        title: `持续循环 · ${cleanGoal.replace(/\s+/g, " ").slice(0, 32) || "自动优化"}`,
        status: "running",
        leadBotId: botId,
        steps: [
          {
            id: makeId("st"),
            title: "Round 1 · 执行与验证",
            status: "running",
            assigneeName: botName,
          },
        ],
        subagents: [],
        progressPct: 0,
        createdAt: now,
        completedAt: null,
        source: "live",
        updatedAt: now,
      };
      snap.taskLines.unshift(taskLine);
    }

    const loopState: LoopRunState = {
      id: makeId("loop"),
      threadId: input.threadId,
      botId,
      currentRound: 1,
      maxRounds,
      status: "running",
      consecutiveNoProgress: 0,
      ledger: [
        {
          round: 1,
          summary: "第 1 轮执行中…",
          metric: null,
          status: "running",
          finishedAt: null,
        },
      ],
      waitingReason: null,
      cardMessageId: taskLine.cardMessageId ?? null,
      updatedAt: now,
    };

    const existingCard: LiveTaskCardPayload = taskLine.liveTaskCard ?? {
      taskLineId: taskLine.id,
      mode: "solo",
      specEnabled: false,
      approvalRequired: false,
      phase: "running",
      leadBotId: botId,
      title: taskLine.title,
      startedAt: taskLine.createdAt ?? now,
      updatedAt: now,
      toolCallCount: 0,
      steps: taskLine.steps.map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        startedAt: now,
      })),
    };
    existingCard.phase = "running";
    existingCard.loopState = loopState;
    existingCard.updatedAt = now;
    taskLine.liveTaskCard = existingCard;
    taskLine.status = "running";
    taskLine.updatedAt = now;

    const cardMsg = syncLoopCardMessageInDraft(snap, helpers, taskLine, botName);
    return {
      loopState: structuredClone(taskLine.liveTaskCard.loopState!),
      taskLineId: taskLine.id,
      cardMessageId: cardMsg.id,
      botId,
    };
  });

  activeLoopMetaByThread.set(input.threadId, {
    threadId: input.threadId,
    loopId: created.loopState.id,
    taskLineId: created.taskLineId,
    botId: created.botId,
    goalPrompt: cleanGoal,
    cardMessageId: created.cardMessageId,
  });

  return {
    loopState: created.loopState,
    taskLineId: created.taskLineId,
    cardMessageId: created.cardMessageId,
    roundPrompt: buildLoopRoundPrompt(cleanGoal, created.loopState),
  };
}

export interface AdvanceLoopResult {
  ok: boolean;
  shouldContinue: boolean;
  loopState?: LoopRunState;
  nextPrompt?: string;
  error?: string;
}

export function advanceLoopRound(
  store: ThreePaceStore,
  threadId: string,
  outcome: {
    summary: string;
    metric?: string | null;
    status: "passed" | "failed" | "no_progress";
  },
  opts?: { autoDispatch?: boolean },
): AdvanceLoopResult {
  const now = Date.now();
  const meta = activeLoopMetaByThread.get(threadId);

  const tx = store.mutate<AdvanceLoopResult & { botId?: string; taskLineId?: string; cardMessageId?: string | null }>(
    "loop_round_advanced",
    (snap, helpers) => {
      const taskLine = findActiveLoopTaskLine(snap, threadId);
      const loopState = taskLine?.liveTaskCard?.loopState;
      if (!taskLine || !taskLine.liveTaskCard || !loopState) {
        return { ok: false, shouldContinue: false, error: `No active loop for thread: ${threadId}` };
      }

      const bot = snap.bots.find((b) => b.id === loopState.botId) ?? snap.bots[0];
      const botName = bot?.name ?? "AI";

      // Update current round entry in ledger
      const currEntry = loopState.ledger.find((e) => e.round === loopState.currentRound);
      if (currEntry) {
        currEntry.summary = outcome.summary.trim().slice(0, 200) || `第 ${loopState.currentRound} 轮完成`;
        currEntry.metric = outcome.metric ?? null;
        currEntry.status = outcome.status;
        currEntry.finishedAt = now;
      } else {
        loopState.ledger.push({
          round: loopState.currentRound,
          summary: outcome.summary.trim().slice(0, 200) || `第 ${loopState.currentRound} 轮完成`,
          metric: outcome.metric ?? null,
          status: outcome.status,
          finishedAt: now,
        });
      }

      // Respect paused / stopped states immediately
      if (loopState.status === "paused" || loopState.status === "stopped") {
        loopState.updatedAt = now;
        taskLine.liveTaskCard.updatedAt = now;
        taskLine.updatedAt = now;
        syncLoopCardMessageInDraft(snap, helpers, taskLine, botName);
        return {
          ok: true,
          shouldContinue: false,
          loopState: structuredClone(loopState),
        };
      }

      if (outcome.status === "no_progress") {
        loopState.consecutiveNoProgress += 1;
      } else {
        loopState.consecutiveNoProgress = 0;
      }

      let shouldContinue = false;

      if (outcome.status === "passed") {
        loopState.status = "completed";
        loopState.waitingReason = null;
        taskLine.status = "done";
        taskLine.completedAt = now;
        taskLine.progressPct = 100;
        taskLine.liveTaskCard.phase = "completed";
      } else if (loopState.consecutiveNoProgress >= LOOP_NO_PROGRESS_CIRCUIT_BREAKER) {
        loopState.status = "awaiting_approval";
        loopState.waitingReason = `连续 ${loopState.consecutiveNoProgress} 轮无明显进展，已触发防空转熔断，请确认继续或停止循环。`;
        taskLine.status = "waiting_user";
        taskLine.liveTaskCard.phase = "awaiting_approval";
        taskLine.liveTaskCard.approvalRequired = true;
        if (bot) {
          createActionCardAndNeedsYou(snap, helpers, {
            threadId,
            bot,
            kind: "execution_plan",
            surface: "file_share",
            targetName: `持续循环防空转熔断（第 ${loopState.currentRound} 轮）`,
            actionSummary: loopState.waitingReason,
          });
        }
      } else if (loopState.maxRounds !== null && loopState.currentRound >= loopState.maxRounds) {
        loopState.status = "completed";
        loopState.waitingReason = null;
        taskLine.status = "done";
        taskLine.completedAt = now;
        taskLine.progressPct = 100;
        taskLine.liveTaskCard.phase = "completed";
      } else {
        // Schedule next round
        loopState.currentRound += 1;
        loopState.status = "running";
        loopState.waitingReason = null;
        loopState.ledger.push({
          round: loopState.currentRound,
          summary: `第 ${loopState.currentRound} 轮执行中…`,
          metric: null,
          status: "running",
          finishedAt: null,
        });
        if (loopState.maxRounds) {
          taskLine.progressPct = Math.min(99, Math.round(((loopState.currentRound - 1) / loopState.maxRounds) * 100));
        }
        taskLine.steps = [
          ...taskLine.steps.map((s) => (s.status === "running" ? { ...s, status: "done" as const } : s)),
          {
            id: makeId("st"),
            title: `Round ${loopState.currentRound} · 执行与验证`,
            status: "running",
            assigneeName: botName,
          },
        ];
        taskLine.liveTaskCard.phase = "running";
        shouldContinue = true;
      }

      loopState.updatedAt = now;
      taskLine.liveTaskCard.updatedAt = now;
      taskLine.updatedAt = now;
      const cardMsg = syncLoopCardMessageInDraft(snap, helpers, taskLine, botName);

      return {
        ok: true,
        shouldContinue,
        loopState: structuredClone(loopState),
        botId: loopState.botId,
        taskLineId: taskLine.id,
        cardMessageId: cardMsg.id,
      };
    },
  );

  if (!tx.ok || !tx.loopState) {
    return { ok: false, shouldContinue: false, error: tx.error };
  }

  if (tx.loopState.status === "completed" || tx.loopState.status === "stopped") {
    activeLoopMetaByThread.delete(threadId);
  }

  const goalPrompt = meta?.goalPrompt ?? "继续优化当前任务直至通过验收";
  const nextPrompt = tx.shouldContinue ? buildLoopRoundPrompt(goalPrompt, tx.loopState) : undefined;

  if (tx.shouldContinue && nextPrompt && opts?.autoDispatch !== false && loopRoundDispatcher) {
    loopRoundDispatcher(store, {
      threadId,
      botId: tx.botId ?? tx.loopState.botId,
      taskLineId: tx.taskLineId!,
      cardMessageId: tx.cardMessageId ?? null,
      round: tx.loopState.currentRound,
      promptText: nextPrompt,
      loopState: tx.loopState,
    });
  }

  return {
    ok: true,
    shouldContinue: tx.shouldContinue,
    loopState: tx.loopState,
    ...(nextPrompt ? { nextPrompt } : {}),
  };
}

export function onLoopBotTurnFinished(
  store: ThreePaceStore,
  info: { threadId: string; botId: string; taskLineId?: string | null; finalText: string; aborted?: boolean },
): AdvanceLoopResult | null {
  const snap = store.getSnapshot();
  const tl = findActiveLoopTaskLine(snap, info.threadId);
  const loopState = tl?.liveTaskCard?.loopState;
  if (!tl || !loopState) return null;
  if (info.taskLineId && tl.id !== info.taskLineId) return null;
  if (loopState.botId !== info.botId) return null;
  if (loopState.status !== "running") return null;

  if (info.aborted) {
    return controlThreadLoop(store, info.threadId, "pause");
  }

  const evaluated = evaluateLoopRoundFromText(info.finalText, loopState.ledger);
  return advanceLoopRound(store, info.threadId, evaluated, { autoDispatch: true });
}

export function controlThreadLoop(
  store: ThreePaceStore,
  threadId: string,
  action: "pause" | "resume" | "stop",
): AdvanceLoopResult {
  const now = Date.now();
  const meta = activeLoopMetaByThread.get(threadId);

  const tx = store.mutate<
    AdvanceLoopResult & { botId?: string; taskLineId?: string; cardMessageId?: string | null }
  >("loop_controlled", (snap, helpers) => {
    const taskLine = findActiveLoopTaskLine(snap, threadId);
    const loopState = taskLine?.liveTaskCard?.loopState;
    if (!taskLine || !taskLine.liveTaskCard || !loopState) {
      return { ok: false, shouldContinue: false, error: `当前会话没有进行中的持续循环: ${threadId}` };
    }

    const bot = snap.bots.find((b) => b.id === loopState.botId) ?? snap.bots[0];
    const botName = bot?.name ?? "AI";
    let shouldContinue = false;

    if (action === "pause") {
      loopState.status = "paused";
      loopState.waitingReason = "用户已暂停持续循环";
      taskLine.status = "waiting_user";
      taskLine.liveTaskCard.phase = "awaiting_approval";
    } else if (action === "stop") {
      loopState.status = "stopped";
      loopState.waitingReason = null;
      const curr = loopState.ledger.find((e) => e.round === loopState.currentRound);
      if (curr && curr.status === "running") {
        curr.status = "no_progress";
        curr.summary = "用户手动停止循环";
        curr.finishedAt = now;
      }
      taskLine.status = "done";
      taskLine.completedAt = now;
      taskLine.liveTaskCard.phase = "completed";
    } else if (action === "resume") {
      loopState.consecutiveNoProgress = 0;
      loopState.status = "running";
      loopState.waitingReason = null;
      taskLine.status = "running";
      taskLine.completedAt = null;
      taskLine.liveTaskCard.phase = "running";
      taskLine.liveTaskCard.approvalRequired = false;

      const curr = loopState.ledger.find((e) => e.round === loopState.currentRound);
      if (curr && curr.status !== "running") {
        loopState.currentRound += 1;
        loopState.ledger.push({
          round: loopState.currentRound,
          summary: `第 ${loopState.currentRound} 轮执行中…`,
          metric: null,
          status: "running",
          finishedAt: null,
        });
      }
      shouldContinue = true;
    }

    loopState.updatedAt = now;
    taskLine.liveTaskCard.updatedAt = now;
    taskLine.updatedAt = now;
    const cardMsg = syncLoopCardMessageInDraft(snap, helpers, taskLine, botName);

    return {
      ok: true,
      shouldContinue,
      loopState: structuredClone(loopState),
      botId: loopState.botId,
      taskLineId: taskLine.id,
      cardMessageId: cardMsg.id,
    };
  });

  if (!tx.ok || !tx.loopState) {
    return { ok: false, shouldContinue: false, error: tx.error };
  }

  if (action === "stop") {
    activeLoopMetaByThread.delete(threadId);
  }

  const goalPrompt = meta?.goalPrompt ?? "继续优化当前任务直至通过验收";
  const nextPrompt = tx.shouldContinue ? buildLoopRoundPrompt(goalPrompt, tx.loopState) : undefined;

  if (tx.shouldContinue && nextPrompt && loopRoundDispatcher) {
    loopRoundDispatcher(store, {
      threadId,
      botId: tx.botId ?? tx.loopState.botId,
      taskLineId: tx.taskLineId!,
      cardMessageId: tx.cardMessageId ?? null,
      round: tx.loopState.currentRound,
      promptText: nextPrompt,
      loopState: tx.loopState,
    });
  }

  return {
    ok: true,
    shouldContinue: tx.shouldContinue,
    loopState: tx.loopState,
    ...(nextPrompt ? { nextPrompt } : {}),
  };
}
