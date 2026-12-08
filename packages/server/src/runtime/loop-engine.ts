import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  AppBootstrapSnapshot,
  LiveTaskCardPayload,
  LoopLedgerEntry,
  LoopRunState,
  Message,
  TaskLineItem,
} from "@3pace/shared";
import { listActiveAiRuns, resolveThreadExecutionWorkspace } from "../ai/runner.ts";
import { pushMessageToP2pIfRegistered } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import { createActionCardAndNeedsYou, makeId } from "../permissions.ts";

export const DEFAULT_LOOP_MAX_ROUNDS = 10;
export const LOOP_NO_PROGRESS_CIRCUIT_BREAKER = 3;
export const ACTIVE_LOOPS_FILENAME = "active-loops.json";
export const ACTIVE_LOOPS_KV_KEY = "active_loops";

export interface ActiveLoopMeta {
  threadId: string;
  loopId: string;
  taskLineId: string;
  botId: string;
  goalPrompt: string;
  verifyCommand?: string | null;
  intervalMs?: number | null;
  cardMessageId: string | null;
}

export interface PersistedLoopRecord {
  threadId: string;
  taskLineId: string;
  cardMessageId: string | null;
  loopState: LoopRunState;
}

export interface LoopVerifyResult {
  passed: boolean;
  exitCode: number;
  outputSnippet: string;
  command: string;
  durationMs: number;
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
const pendingLoopTimersByThread = new Map<string, ReturnType<typeof setTimeout>>();
const restartPendingModeByStore = new WeakMap<ThreePaceStore, "wait_round" | "checkpoint_now">();
let loopRoundDispatcher: LoopRoundDispatchHandler | null = null;

export function registerLoopRoundDispatcher(handler: LoopRoundDispatchHandler | null): void {
  loopRoundDispatcher = handler;
}

export function clearThreadLoopTimer(threadId: string): void {
  const existing = pendingLoopTimersByThread.get(threadId);
  if (existing) {
    clearTimeout(existing);
    pendingLoopTimersByThread.delete(threadId);
  }
}

export function stopAllLoopTimers(): void {
  for (const timer of pendingLoopTimersByThread.values()) {
    clearTimeout(timer);
  }
  pendingLoopTimersByThread.clear();
}

export function clearThreadLoopMeta(threadId: string): void {
  clearThreadLoopTimer(threadId);
  activeLoopMetaByThread.delete(threadId);
}

export function getActiveLoopsFilePath(dataDir: string): string {
  return path.join(dataDir, ACTIVE_LOOPS_FILENAME);
}

export function persistActiveLoopsToDisk(store: ThreePaceStore): PersistedLoopRecord[] {
  const snap = store.getSnapshot();
  const records: PersistedLoopRecord[] = [];
  const seenLoopIds = new Set<string>();

  for (const tl of snap.taskLines ?? []) {
    const ls = tl.liveTaskCard?.loopState;
    if (!ls || seenLoopIds.has(ls.id)) continue;
    if (ls.status === "completed" || ls.status === "stopped") continue;
    seenLoopIds.add(ls.id);
    const meta = activeLoopMetaByThread.get(tl.threadId);
    const enriched: LoopRunState = {
      ...structuredClone(ls),
      ...(ls.goalPrompt === undefined && meta?.goalPrompt ? { goalPrompt: meta.goalPrompt } : {}),
      ...(ls.verifyCommand === undefined && meta?.verifyCommand !== undefined
        ? { verifyCommand: meta.verifyCommand }
        : {}),
      ...(ls.intervalMs === undefined && meta?.intervalMs !== undefined
        ? { intervalMs: meta.intervalMs }
        : {}),
    };
    records.push({
      threadId: tl.threadId,
      taskLineId: tl.id,
      cardMessageId: tl.cardMessageId ?? ls.cardMessageId ?? null,
      loopState: enriched,
    });
  }

  try {
    store.setKv(ACTIVE_LOOPS_KV_KEY, records);
  } catch {
    // ignore kv write failure during teardown
  }

  try {
    const filePath = getActiveLoopsFilePath(store.dataDir);
    const tmpPath = `${filePath}.tmp`;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(records, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    // ignore disk write failure
  }

  return records;
}

export function loadPersistedLoopsFromDisk(store: ThreePaceStore): PersistedLoopRecord[] {
  const filePath = getActiveLoopsFilePath(store.dataDir);
  if (fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      if (Array.isArray(raw)) {
        return raw.filter(
          (r): r is PersistedLoopRecord =>
            Boolean(r && typeof r === "object" && (r as PersistedLoopRecord).loopState?.id),
        );
      }
    } catch {
      // fall through to kv_state
    }
  }
  const fromKv = store.getKv<PersistedLoopRecord[]>(ACTIVE_LOOPS_KV_KEY);
  return Array.isArray(fromKv) ? fromKv : [];
}

export async function runLoopVerifyCommand(
  command: string,
  cwd?: string,
  timeoutMs = 30_000,
): Promise<LoopVerifyResult> {
  const cleanCmd = String(command ?? "").trim();
  const startedAt = Date.now();
  if (!cleanCmd) {
    return { passed: true, exitCode: 0, outputSnippet: "", command: cleanCmd, durationMs: 0 };
  }

  return await new Promise<LoopVerifyResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const child = spawn("/bin/sh", ["-lc", cleanCmd], {
      cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    });

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const combined = `${stdout}\n${stderr}`.trim().replace(/\s+/g, " ");
      resolve({
        passed: exitCode === 0,
        exitCode,
        outputSnippet: combined.slice(0, 400),
        command: cleanCmd,
        durationMs: Date.now() - startedAt,
      });
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore kill error
      }
      stderr += `\n[verifyCommand timed out after ${timeoutMs}ms]`;
      finish(124);
    }, Math.max(500, timeoutMs));
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 4096) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      stderr += `\n${err.message}`;
      finish(1);
    });
    child.on("close", (code) => {
      finish(typeof code === "number" ? code : 1);
    });
  });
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
    helpers.emitMessage(existing);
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
  const verifyLine = loopState.verifyCommand
    ? `\n[自动验收命令]\n本轮结束后系统将自动运行：\`${loopState.verifyCommand}\` 并依据真实退出码判定通过与否。`
    : "";

  return [
    `[持续循环优化 · Round ${loopState.currentRound} / ${maxLabel}]`,
    "请围绕以下目标执行本轮验证与改进（上下文已按轮次精简，请基于下方实验台账继续推进，避免重复已失败方案）：",
    "",
    "[原始目标]",
    goalPrompt.trim(),
    verifyLine,
    "",
    "[近期实验台账 / Experimental Ledger]",
    ledgerLines,
    "",
    "[本轮收敛标记（可选，写在回复末尾）]",
    "- 若目标已完全达成并通过验证，请在末尾附上 `[[loop:passed]]`",
    "- 若本轮无实质进展/指标未改善，请在末尾附上 `[[loop:no_progress]]`",
    "- 若本轮执行失败需继续下一轮修复，请在末尾附上 `[[loop:failed]]`",
    "- 可附带指标：`[[metric: 例如 tests=12/12, latency=45ms]]`",
  ]
    .filter((line) => line !== undefined)
    .join("\n");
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

function scheduleNextLoopRoundDispatch(
  store: ThreePaceStore,
  input: {
    threadId: string;
    botId: string;
    taskLineId: string;
    cardMessageId: string | null;
    round: number;
    promptText: string;
    loopState: LoopRunState;
    delayMs?: number;
  },
): void {
  if (!loopRoundDispatcher || restartPendingModeByStore.has(store)) return;
  clearThreadLoopTimer(input.threadId);
  const delayMs = typeof input.delayMs === "number" && input.delayMs > 0 ? input.delayMs : 0;
  if (delayMs === 0) {
    loopRoundDispatcher(store, {
      threadId: input.threadId,
      botId: input.botId,
      taskLineId: input.taskLineId,
      cardMessageId: input.cardMessageId,
      round: input.round,
      promptText: input.promptText,
      loopState: input.loopState,
    });
    return;
  }

  const timer = setTimeout(() => {
    pendingLoopTimersByThread.delete(input.threadId);
    const current = getActiveLoopState(store, input.threadId);
    if (!current || current.status !== "running") return;
    store.mutate("loop_next_round_due", (snap) => {
      const tl = findActiveLoopTaskLine(snap, input.threadId);
      if (tl?.liveTaskCard?.loopState) {
        tl.liveTaskCard.loopState.nextRunAt = null;
        tl.liveTaskCard.loopState.updatedAt = Date.now();
      }
    });
    persistActiveLoopsToDisk(store);
    loopRoundDispatcher?.(store, {
      threadId: input.threadId,
      botId: input.botId,
      taskLineId: input.taskLineId,
      cardMessageId: input.cardMessageId,
      round: current.currentRound,
      promptText: input.promptText,
      loopState: { ...current, nextRunAt: null },
    });
  }, delayMs);
  timer.unref?.();
  pendingLoopTimersByThread.set(input.threadId, timer);
}

export function startThreadLoop(
  store: ThreePaceStore,
  input: {
    threadId: string;
    botId: string;
    goalPrompt: string;
    maxRounds?: number | null;
    taskLineId?: string | null;
    verifyCommand?: string | null;
    intervalMs?: number | null;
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
  const verifyCommand =
    typeof input.verifyCommand === "string" && input.verifyCommand.trim()
      ? input.verifyCommand.trim()
      : null;
  const intervalMs =
    typeof input.intervalMs === "number" && Number.isFinite(input.intervalMs) && input.intervalMs > 0
      ? Math.round(input.intervalMs)
      : null;

  clearThreadLoopTimer(input.threadId);
  restartPendingModeByStore.delete(store);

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
      goalPrompt: cleanGoal,
      verifyCommand,
      intervalMs,
      nextRunAt: null,
      interruptedByRestart: false,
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
      cardMsg: structuredClone(cardMsg),
      botId,
    };
  });

  if (created.cardMsg) {
    pushMessageToP2pIfRegistered(store, input.threadId, created.cardMsg);
  }

  activeLoopMetaByThread.set(input.threadId, {
    threadId: input.threadId,
    loopId: created.loopState.id,
    taskLineId: created.taskLineId,
    botId: created.botId,
    goalPrompt: cleanGoal,
    verifyCommand,
    intervalMs,
    cardMessageId: created.cardMessageId,
  });

  persistActiveLoopsToDisk(store);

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
  verifyResult?: LoopVerifyResult;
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

  const tx = store.mutate<AdvanceLoopResult & { botId?: string; taskLineId?: string; cardMessageId?: string | null; cardMsg?: Message | null }>(
    "loop_round_advanced",
    (snap, helpers) => {
      const taskLine = findActiveLoopTaskLine(snap, threadId);
      const loopState = taskLine?.liveTaskCard?.loopState;
      if (!taskLine || !taskLine.liveTaskCard || !loopState) {
        return { ok: false, shouldContinue: false, error: `No active loop for thread: ${threadId}` };
      }

      const bot = snap.bots.find((b) => b.id === loopState.botId) ?? snap.bots[0];
      const botName = bot?.name ?? "AI";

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

      if (loopState.status === "paused" || loopState.status === "stopped") {
        loopState.nextRunAt = null;
        loopState.updatedAt = now;
        taskLine.liveTaskCard.updatedAt = now;
        taskLine.updatedAt = now;
        const pausedCardMsg = syncLoopCardMessageInDraft(snap, helpers, taskLine, botName);
        return {
          ok: true,
          shouldContinue: false,
          loopState: structuredClone(loopState),
          cardMsg: structuredClone(pausedCardMsg),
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
        loopState.nextRunAt = null;
        loopState.interruptedByRestart = false;
        taskLine.status = "done";
        taskLine.completedAt = now;
        taskLine.progressPct = 100;
        taskLine.liveTaskCard.phase = "completed";
      } else if (loopState.consecutiveNoProgress >= LOOP_NO_PROGRESS_CIRCUIT_BREAKER) {
        loopState.status = "awaiting_approval";
        loopState.nextRunAt = null;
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
        loopState.nextRunAt = null;
        loopState.interruptedByRestart = false;
        taskLine.status = "done";
        taskLine.completedAt = now;
        taskLine.progressPct = 100;
        taskLine.liveTaskCard.phase = "completed";
      } else if (loopState.interruptedByRestart === true) {
        // Restart protection ("wait_round" / "checkpoint_now") is active:
        // record the completed round and stop scheduling any further rounds.
        loopState.nextRunAt = null;
        shouldContinue = false;
      } else {
        loopState.currentRound += 1;
        loopState.status = "running";
        loopState.waitingReason = null;
        loopState.nextRunAt =
          typeof loopState.intervalMs === "number" && loopState.intervalMs > 0
            ? now + loopState.intervalMs
            : null;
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
        cardMsg: structuredClone(cardMsg),
      };
    },
  );

  if (!tx.ok || !tx.loopState) {
    return { ok: false, shouldContinue: false, error: tx.error };
  }

  if (tx.cardMsg) {
    pushMessageToP2pIfRegistered(store, threadId, tx.cardMsg);
  }

  if (tx.loopState.status === "completed" || tx.loopState.status === "stopped") {
    clearThreadLoopTimer(threadId);
    activeLoopMetaByThread.delete(threadId);
  }

  persistActiveLoopsToDisk(store);

  const goalPrompt = tx.loopState.goalPrompt ?? meta?.goalPrompt ?? "继续优化当前任务直至通过验收";
  const nextPrompt = tx.shouldContinue ? buildLoopRoundPrompt(goalPrompt, tx.loopState) : undefined;

  if (tx.shouldContinue && nextPrompt && opts?.autoDispatch !== false && loopRoundDispatcher) {
    const delayMs =
      typeof tx.loopState.nextRunAt === "number" ? Math.max(0, tx.loopState.nextRunAt - Date.now()) : 0;
    scheduleNextLoopRoundDispatch(store, {
      threadId,
      botId: tx.botId ?? tx.loopState.botId,
      taskLineId: tx.taskLineId!,
      cardMessageId: tx.cardMessageId ?? null,
      round: tx.loopState.currentRound,
      promptText: nextPrompt,
      loopState: tx.loopState,
      delayMs,
    });
  }

  return {
    ok: true,
    shouldContinue: tx.shouldContinue,
    loopState: tx.loopState,
    ...(nextPrompt ? { nextPrompt } : {}),
  };
}

export async function advanceLoopRoundWithVerify(
  store: ThreePaceStore,
  threadId: string,
  outcome: {
    summary: string;
    metric?: string | null;
    status: "passed" | "failed" | "no_progress";
  },
  opts?: { autoDispatch?: boolean; verifyCwd?: string; verifyTimeoutMs?: number },
): Promise<AdvanceLoopResult> {
  const current = getActiveLoopState(store, threadId);
  if (!current) {
    return { ok: false, shouldContinue: false, error: `No active loop for thread: ${threadId}` };
  }

  const verifyCmd = current.verifyCommand?.trim();
  if (!verifyCmd) {
    return advanceLoopRound(store, threadId, outcome, { autoDispatch: opts?.autoDispatch });
  }

  const snap = store.getSnapshot();
  const ws = resolveThreadExecutionWorkspace(snap, threadId);
  const verifyResult = await runLoopVerifyCommand(
    verifyCmd,
    opts?.verifyCwd ?? ws.cwd,
    opts?.verifyTimeoutMs ?? 30_000,
  );

  const verifyMetric = verifyResult.passed
    ? `verify=pass (exit 0)`
    : `verify=fail (exit ${verifyResult.exitCode})`;
  const mergedMetric = outcome.metric ? `${verifyMetric}, ${outcome.metric}` : verifyMetric;
  const mergedStatus: "passed" | "failed" | "no_progress" = verifyResult.passed
    ? "passed"
    : outcome.status === "no_progress"
      ? "no_progress"
      : "failed";
  const mergedSummary = verifyResult.outputSnippet
    ? `${outcome.summary} | verify: ${verifyResult.outputSnippet.slice(0, 120)}`
    : outcome.summary;

  const res = advanceLoopRound(
    store,
    threadId,
    { summary: mergedSummary, metric: mergedMetric, status: mergedStatus },
    { autoDispatch: opts?.autoDispatch },
  );
  return { ...res, verifyResult };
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
  if (loopState.verifyCommand?.trim()) {
    void advanceLoopRoundWithVerify(store, info.threadId, evaluated, { autoDispatch: true }).catch(() => {});
    return { ok: true, shouldContinue: true, loopState: structuredClone(loopState) };
  }
  return advanceLoopRound(store, info.threadId, evaluated, { autoDispatch: true });
}

export function controlThreadLoop(
  store: ThreePaceStore,
  threadId: string,
  action: "pause" | "resume" | "stop",
): AdvanceLoopResult {
  const now = Date.now();
  const meta = activeLoopMetaByThread.get(threadId);

  if (action === "pause" || action === "stop") {
    clearThreadLoopTimer(threadId);
  }
  if (action === "resume") {
    restartPendingModeByStore.delete(store);
  }

  const tx = store.mutate<
    AdvanceLoopResult & { botId?: string; taskLineId?: string; cardMessageId?: string | null; cardMsg?: Message | null }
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
      loopState.nextRunAt = null;
      loopState.waitingReason = "用户已暂停持续循环";
      taskLine.status = "waiting_user";
      taskLine.liveTaskCard.phase = "awaiting_approval";
    } else if (action === "stop") {
      loopState.status = "stopped";
      loopState.nextRunAt = null;
      loopState.interruptedByRestart = false;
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
      loopState.interruptedByRestart = false;
      loopState.nextRunAt = null;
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
      cardMsg: structuredClone(cardMsg),
    };
  });

  if (!tx.ok || !tx.loopState) {
    return { ok: false, shouldContinue: false, error: tx.error };
  }

  if (tx.cardMsg) {
    pushMessageToP2pIfRegistered(store, threadId, tx.cardMsg);
  }

  if (action === "stop") {
    activeLoopMetaByThread.delete(threadId);
  }

  persistActiveLoopsToDisk(store);

  const goalPrompt = tx.loopState.goalPrompt ?? meta?.goalPrompt ?? "继续优化当前任务直至通过验收";
  const nextPrompt = tx.shouldContinue ? buildLoopRoundPrompt(goalPrompt, tx.loopState) : undefined;

  if (tx.shouldContinue && nextPrompt && loopRoundDispatcher) {
    scheduleNextLoopRoundDispatch(store, {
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

export function getActiveRuntimeJobs(store: ThreePaceStore): {
  ok: true;
  activeLoops: LoopRunState[];
  activeTaskLines: TaskLineItem[];
  activeRuns: ReturnType<typeof listActiveAiRuns>;
  safeToRestart: boolean;
} {
  const snap = store.getSnapshot();
  const activeLoops: LoopRunState[] = [];
  const activeTaskLines: TaskLineItem[] = [];

  for (const tl of snap.taskLines ?? []) {
    const ls = tl.liveTaskCard?.loopState;
    if (
      ls &&
      (ls.status === "running" || ls.status === "waiting_process" || ls.interruptedByRestart === true)
    ) {
      activeLoops.push(structuredClone(ls));
    }
    if (tl.status === "running") {
      activeTaskLines.push(structuredClone(tl));
    }
  }

  const activeRuns = listActiveAiRuns();
  const restartPendingMode = restartPendingModeByStore.get(store) ?? null;
  const allLoopsCheckpointed = activeLoops.every((l) => l.interruptedByRestart === true);
  const hasBlockingTaskLine = activeTaskLines.some((t) => {
    if (t.status !== "running") return false;
    if (t.liveTaskCard?.loopState?.interruptedByRestart === true) return false;
    return !restartPendingMode;
  });
  const safeToRestart =
    activeRuns.length === 0 && allLoopsCheckpointed && !hasBlockingTaskLine;

  return {
    ok: true,
    activeLoops,
    activeTaskLines,
    activeRuns,
    safeToRestart,
  };
}

export function prepareLoopsForRestart(
  store: ThreePaceStore,
  mode: "wait_round" | "checkpoint_now" = "checkpoint_now",
): {
  ok: true;
  mode: "wait_round" | "checkpoint_now";
  checkpointedLoops: LoopRunState[];
  activeLoopsCount: number;
} {
  const now = Date.now();
  restartPendingModeByStore.set(store, mode);
  stopAllLoopTimers();

  const checkpointedOut = store.mutate("runtime_prepare_restart", (snap, helpers) => {
    const marked: LoopRunState[] = [];
    const cardsToPush: Array<{ threadId: string; cardMsg: Message }> = [];
    for (const tl of snap.taskLines ?? []) {
      const ls = tl.liveTaskCard?.loopState;
      if (!ls) continue;
      if (ls.status === "running" || ls.status === "waiting_process") {
        ls.interruptedByRestart = true;
        ls.nextRunAt = null;
        ls.waitingReason =
          mode === "wait_round"
            ? "等待本轮结束后安全重启，将在下次启动自动恢复"
            : "已在重启前保存检查点，将在下次启动自动恢复";
        ls.updatedAt = now;
        tl.liveTaskCard!.updatedAt = now;
        tl.updatedAt = now;
        const bot = snap.bots.find((b) => b.id === ls.botId) ?? snap.bots[0];
        const cardMsg = syncLoopCardMessageInDraft(snap, helpers, tl, bot?.name ?? "AI");
        cardsToPush.push({ threadId: tl.threadId, cardMsg: structuredClone(cardMsg) });
        marked.push(structuredClone(ls));
      }
    }
    return { marked, cardsToPush };
  });
  const checkpointedLoops = checkpointedOut.marked;
  for (const item of checkpointedOut.cardsToPush) {
    pushMessageToP2pIfRegistered(store, item.threadId, item.cardMsg);
  }

  persistActiveLoopsToDisk(store);

  return {
    ok: true,
    mode,
    checkpointedLoops,
    activeLoopsCount: checkpointedLoops.length,
  };
}

export function resumeInterruptedLoopsOnStartup(store: ThreePaceStore): {
  resumedLoopIds: string[];
  autoResumeDisabled: boolean;
} {
  restartPendingModeByStore.delete(store);
  const autoResumeDisabled = process.env.THREE_PACE_DISABLE_AUTO_RESUME === "1";
  const persisted = loadPersistedLoopsFromDisk(store);
  const persistedById = new Map<string, PersistedLoopRecord>(
    persisted.map((r) => [r.loopState.id, r]),
  );

  const now = Date.now();
  const toResume: Array<{
    threadId: string;
    taskLineId: string;
    cardMessageId: string | null;
    botId: string;
    goalPrompt: string;
    loopState: LoopRunState;
  }> = [];

  store.mutate("loops_startup_rehydrate", (snap, helpers) => {
    const handledIds = new Set<string>();
    for (const tl of snap.taskLines ?? []) {
      const ls = tl.liveTaskCard?.loopState;
      if (!ls) continue;
      const diskRec = persistedById.get(ls.id);
      const shouldResume =
        ls.status === "running" ||
        ls.interruptedByRestart === true ||
        diskRec?.loopState.status === "running" ||
        diskRec?.loopState.interruptedByRestart === true;
      if (!shouldResume) continue;
      handledIds.add(ls.id);
      if (diskRec?.loopState.goalPrompt && !ls.goalPrompt) {
        ls.goalPrompt = diskRec.loopState.goalPrompt;
      }
      if (diskRec?.loopState.verifyCommand !== undefined && ls.verifyCommand === undefined) {
        ls.verifyCommand = diskRec.loopState.verifyCommand;
      }
      if (diskRec?.loopState.intervalMs !== undefined && ls.intervalMs === undefined) {
        ls.intervalMs = diskRec.loopState.intervalMs;
      }
      ls.interruptedByRestart = false;
      ls.status = "running";
      ls.waitingReason = null;
      ls.updatedAt = now;
      tl.status = "running";
      tl.liveTaskCard!.phase = "running";
      tl.liveTaskCard!.updatedAt = now;
      tl.updatedAt = now;
      const bot = snap.bots.find((b) => b.id === ls.botId) ?? snap.bots[0];
      const cardMsg = syncLoopCardMessageInDraft(snap, helpers, tl, bot?.name ?? "AI");
      toResume.push({
        threadId: tl.threadId,
        taskLineId: tl.id,
        cardMessageId: cardMsg.id,
        botId: ls.botId,
        goalPrompt: ls.goalPrompt ?? "继续优化当前任务直至通过验收",
        loopState: structuredClone(ls),
      });
    }

    // Rehydrate any disk-persisted loop not yet present in taskLines
    for (const rec of persisted) {
      if (handledIds.has(rec.loopState.id)) continue;
      if (rec.loopState.status !== "running" && rec.loopState.interruptedByRestart !== true) {
        continue;
      }
      const ls: LoopRunState = {
        ...structuredClone(rec.loopState),
        interruptedByRestart: false,
        status: "running",
        waitingReason: null,
        updatedAt: now,
      };
      const bot = snap.bots.find((b) => b.id === ls.botId) ?? snap.bots[0];
      const tl: TaskLineItem = {
        id: rec.taskLineId || makeId("tl"),
        threadId: rec.threadId,
        title: `持续循环 · ${(ls.goalPrompt ?? "自动恢复").slice(0, 32)}`,
        status: "running",
        leadBotId: ls.botId,
        steps: [
          {
            id: makeId("st"),
            title: `Round ${ls.currentRound} · 重启自动恢复`,
            status: "running",
            assigneeName: bot?.name ?? "AI",
          },
        ],
        subagents: [],
        liveTaskCard: {
          taskLineId: rec.taskLineId || makeId("tl"),
          mode: "solo",
          specEnabled: false,
          approvalRequired: false,
          phase: "running",
          leadBotId: ls.botId,
          title: `持续循环 · ${(ls.goalPrompt ?? "自动恢复").slice(0, 32)}`,
          startedAt: now,
          updatedAt: now,
          loopState: ls,
        },
        cardMessageId: rec.cardMessageId,
        createdAt: now,
        updatedAt: now,
        source: "live",
      };
      snap.taskLines.unshift(tl);
      const cardMsg = syncLoopCardMessageInDraft(snap, helpers, tl, bot?.name ?? "AI");
      toResume.push({
        threadId: tl.threadId,
        taskLineId: tl.id,
        cardMessageId: cardMsg.id,
        botId: ls.botId,
        goalPrompt: ls.goalPrompt ?? "继续优化当前任务直至通过验收",
        loopState: structuredClone(ls),
      });
    }
  });

  for (const item of toResume) {
    activeLoopMetaByThread.set(item.threadId, {
      threadId: item.threadId,
      loopId: item.loopState.id,
      taskLineId: item.taskLineId,
      botId: item.botId,
      goalPrompt: item.goalPrompt,
      verifyCommand: item.loopState.verifyCommand ?? null,
      intervalMs: item.loopState.intervalMs ?? null,
      cardMessageId: item.cardMessageId,
    });
  }

  if (toResume.length > 0) {
    persistActiveLoopsToDisk(store);
  }

  if (!autoResumeDisabled && loopRoundDispatcher) {
    for (const item of toResume) {
      const promptText = buildLoopRoundPrompt(item.goalPrompt, item.loopState);
      const delayMs =
        typeof item.loopState.nextRunAt === "number"
          ? Math.max(0, item.loopState.nextRunAt - Date.now())
          : 0;
      scheduleNextLoopRoundDispatch(store, {
        threadId: item.threadId,
        botId: item.botId,
        taskLineId: item.taskLineId,
        cardMessageId: item.cardMessageId,
        round: item.loopState.currentRound,
        promptText,
        loopState: item.loopState,
        delayMs,
      });
    }
  }

  return {
    resumedLoopIds: toResume.map((r) => r.loopState.id),
    autoResumeDisabled,
  };
}
