import fs from "node:fs";
import path from "node:path";
import {
  type AiEngineId,
  type AppBootstrapSnapshot,
  type AssignmentItem,
  type AssignmentStatus,
  type Bot,
  type LiveTaskBlindResult,
  type LiveTaskCardPayload,
  type LiveTaskClaimItem,
  type LiveTaskWorkerSlot,
  type Message,
  type RhythmModelTier,
  type ScoreboardDomainId,
  type SubagentRun,
  type TaskLineItem,
  type WorkflowExecutionMode,
  normalizeDesignFirstMode,
} from "@3pace/shared";
import {
  detectPromptScoreboardDomain,
  normalizeRhythmModelTierToId,
  resolveAdaptiveWorkerTier,
  resolveModelForTier,
} from "../ai/aa-sync.ts";
import {
  type ModelLabArenaResultItem,
  type ModelLabArenaRunRecord,
  estimateTokenCount,
  saveModelLabRun,
} from "../ai/model-lab-arena.ts";
import {
  getActiveTurnWorkflowSnapshot,
  isThreadAiRunActive,
  resolveThreadExecutionWorkspace,
  runSinglePrompt,
  settleLinkedLiveTaskCardMessagesInDraft,
  startThreadAiRun,
  stopAiRunByTaskLineId,
  stopThreadAiRun,
} from "../ai/runner.ts";
import { pushMessageToP2pIfRegistered } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { notifyPairedMobiles } from "./push-notify.ts";
import { loadUserSettings } from "./settings-store.ts";

export interface WorkerAssignmentRecord extends AssignmentItem {
  isWorker?: boolean;
  workerRole?: string;
  workerEngine?: AiEngineId;
  workerModel?: string;
  workerEffortLevel?: Bot["effortLevel"];
  workerSessionId?: string;
}

export interface WorkerSubagentRun extends SubagentRun {
  model?: string;
  engine?: AiEngineId;
  effortLevel?: Bot["effortLevel"];
  workerSessionId?: string;
  isWorker?: boolean;
}

export const ASSIGNMENTS_FILENAME = "assignments.json";
export const MAX_ASSIGNMENT_HOPS = 4;
const MAX_PERSISTED_ASSIGNMENTS = 500;
const MAX_WORKER_OUTPUT_CHARS_FOR_LEAD = 6000;

const activeWorkerControllers = new Map<string, Set<AbortController>>();

function registerWorkerController(taskLineId: string, controller: AbortController): void {
  let set = activeWorkerControllers.get(taskLineId);
  if (!set) {
    set = new Set();
    activeWorkerControllers.set(taskLineId, set);
  }
  set.add(controller);
}

function unregisterWorkerController(taskLineId: string, controller: AbortController): void {
  const set = activeWorkerControllers.get(taskLineId);
  if (!set) return;
  set.delete(controller);
  if (set.size === 0) activeWorkerControllers.delete(taskLineId);
}

export function abortTaskLineWorkers(taskLineId: string): void {
  const set = activeWorkerControllers.get(taskLineId);
  if (!set) return;
  for (const ctrl of set) {
    try {
      ctrl.abort();
    } catch {
      // ignore abort errors
    }
  }
  activeWorkerControllers.delete(taskLineId);
}

export type WorkerCustomRunner = (ctx: {
  role: string;
  engine: AiEngineId;
  model: string;
  task: string;
  signal: AbortSignal;
}) => Promise<string>;

export type LeadDeliveryCustomRunner = (ctx: {
  signal: AbortSignal;
  onDelta: (delta: string) => void;
  userPrompt: string;
  systemContext: string;
}) => Promise<string>;

export function stripFileMarkdownLinks(text: string): string {
  return text.replace(/\[([^\]]+)\]\(file:\/\/[^)]+\)/g, "$1");
}

export type AssignmentTurnScheduler = (
  store: ThreePaceStore,
  params: {
    threadId: string;
    bot: Bot;
    userMsg: Message;
    promptText: string;
    isGroup: boolean;
    taskLineId?: string | null;
    sessionRole?: "worker" | "front";
    readOnly?: boolean;
    allowConcurrentInThread?: boolean;
    omitReplyTo?: boolean;
    isWorkflowDeliveryTurn?: boolean;
    blindResult?: LiveTaskBlindResult;
    customRunner?: LeadDeliveryCustomRunner;
    onTurnComplete?: (info: {
      threadId: string;
      bot: Bot;
      finalText: string;
      botMessageId?: string;
      aborted: boolean;
    }) => void;
  },
) => void;

let registeredTurnScheduler: AssignmentTurnScheduler | null = null;

export function registerAssignmentTurnScheduler(scheduler: AssignmentTurnScheduler): void {
  registeredTurnScheduler = scheduler;
}

function getAssignmentsFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), ASSIGNMENTS_FILENAME);
}

function readAssignments(dataDir: string): WorkerAssignmentRecord[] {
  try {
    const filePath = getAssignmentsFilePath(dataDir);
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is WorkerAssignmentRecord =>
        Boolean(item && typeof item === "object" && typeof (item as AssignmentItem).id === "string"),
    );
  } catch {
    return [];
  }
}

function writeAssignments(dataDir: string, items: WorkerAssignmentRecord[]): void {
  const dirKey = path.resolve(dataDir);
  const filePath = getAssignmentsFilePath(dirKey);
  const tmpPath = path.join(dirKey, `.${ASSIGNMENTS_FILENAME}.${process.pid}.${Date.now()}.tmp`);
  const bounded =
    items.length > MAX_PERSISTED_ASSIGNMENTS
      ? items.slice(items.length - MAX_PERSISTED_ASSIGNMENTS)
      : items;
  try {
    fs.mkdirSync(dirKey, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(bounded, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

export interface ListAssignmentsFilter {
  id?: string;
  parentThreadId?: string;
  targetThreadId?: string;
  fromBotId?: string;
  toBotId?: string;
  status?: AssignmentStatus;
}

export function listAssignments(dataDir: string, filter?: ListAssignmentsFilter): WorkerAssignmentRecord[] {
  const all = readAssignments(dataDir);
  if (!filter) return all;
  return all.filter((item) => {
    if (filter.id && item.id !== filter.id) return false;
    if (filter.parentThreadId && item.parentThreadId !== filter.parentThreadId) return false;
    if (filter.targetThreadId && item.targetThreadId !== filter.targetThreadId) return false;
    if (filter.fromBotId && item.fromBotId !== filter.fromBotId) return false;
    if (filter.toBotId && item.toBotId !== filter.toBotId) return false;
    if (filter.status && item.status !== filter.status) return false;
    return true;
  });
}

function resolveBotByIdOrName(bots: Bot[], raw: string): Bot | undefined {
  const cleaned = raw.trim().replace(/^@+/, "");
  if (!cleaned) return undefined;
  const lower = cleaned.toLowerCase();
  return (
    bots.find((b) => b.id === cleaned) ??
    bots.find((b) => b.id.toLowerCase() === lower) ??
    bots.find((b) => b.name.trim().toLowerCase() === lower)
  );
}

function dispatchTurn(
  store: ThreePaceStore,
  params: Parameters<AssignmentTurnScheduler>[1],
): void {
  if (registeredTurnScheduler) {
    registeredTurnScheduler(store, params);
    return;
  }
  startThreadAiRun(store, {
    threadId: params.threadId,
    bot: params.bot,
    userMsg: params.userMsg,
    promptText: params.promptText,
    isGroup: params.isGroup,
    allowConcurrentInThread: params.allowConcurrentInThread ?? true,
    sessionRole: params.sessionRole ?? "worker",
    readOnly: params.readOnly,
    taskLineId: params.taskLineId,
    omitReplyTo: params.omitReplyTo,
    isWorkflowDeliveryTurn: params.isWorkflowDeliveryTurn,
    blindResult: params.blindResult,
    customRunner: params.customRunner,
    onTurnComplete: params.onTurnComplete
      ? (info) =>
          params.onTurnComplete?.({
            threadId: info.threadId,
            bot: info.bot,
            finalText: info.finalText,
            botMessageId: info.botMessageId,
            aborted: info.aborted,
          })
      : undefined,
  });
}

export interface CreateAssignmentsInput {
  parentThreadId: string;
  fromBotId: string;
  botIds: string[];
  message: string;
  groupId?: string;
  hopDepth?: number;
  target?: "front" | "worker";
  triggerAsync?: boolean;
}

export interface AssignmentReceipt {
  id: string;
  toBotId: string;
  toBotName: string;
  targetThreadId: string;
  status: AssignmentStatus;
  target?: "front" | "worker";
}

export interface CreateAssignmentsResult {
  ok: boolean;
  error?: string;
  batchId?: string;
  target?: "front" | "worker";
  receipts: AssignmentReceipt[];
  skippedSelf: boolean;
  unresolved: string[];
}

export function createAssignments(
  store: ThreePaceStore,
  input: CreateAssignmentsInput,
): CreateAssignmentsResult {
  const hopDepth = input.hopDepth ?? 0;
  if (hopDepth >= MAX_ASSIGNMENT_HOPS) {
    return {
      ok: false,
      error: `已达到协同派单最大跳数上限 (${MAX_ASSIGNMENT_HOPS})，已停止以防循环`,
      receipts: [],
      skippedSelf: false,
      unresolved: [],
    };
  }

  const cleanMessage = (input.message ?? "").trim();
  if (!cleanMessage) {
    return {
      ok: false,
      error: "派单任务内容不能为空",
      receipts: [],
      skippedSelf: false,
      unresolved: [],
    };
  }

  const rawBotIds = Array.isArray(input.botIds)
    ? input.botIds.map((x) => String(x ?? "").trim()).filter(Boolean)
    : [];
  if (rawBotIds.length === 0) {
    return {
      ok: false,
      error: "请至少指定一名目标队友 (botIds)",
      receipts: [],
      skippedSelf: false,
      unresolved: [],
    };
  }

  const snap = store.getSnapshot();
  const fromBot = resolveBotByIdOrName(snap.bots, input.fromBotId);
  const effectiveFromBotId = fromBot?.id ?? input.fromBotId;
  const fromBotName = fromBot?.name ?? input.fromBotId;

  const resolvedTargets: Bot[] = [];
  const seenIds = new Set<string>();
  const unresolved: string[] = [];
  let skippedSelf = false;

  for (const token of rawBotIds) {
    const matched = resolveBotByIdOrName(snap.bots, token);
    if (!matched) {
      unresolved.push(token);
      continue;
    }
    if (matched.id === effectiveFromBotId) {
      skippedSelf = true;
      continue;
    }
    if (seenIds.has(matched.id)) continue;
    seenIds.add(matched.id);
    resolvedTargets.push(matched);
  }

  if (resolvedTargets.length === 0) {
    return {
      ok: false,
      error: skippedSelf
        ? "不能将任务派发给自己，请选择其他队友"
        : `未找到目标成员: ${unresolved.join(", ")}`,
      receipts: [],
      skippedSelf,
      unresolved,
    };
  }

  const parentThreadId = input.parentThreadId || fromBot?.dmThreadId || snap.threads[0]?.id || "";
  const parentGroup = snap.groups.find(
    (g) => g.threadId === parentThreadId || g.id === parentThreadId,
  );
  const explicitGroup = input.groupId?.trim()
    ? snap.groups.find((g) => {
        const needle = input.groupId!.trim().toLowerCase();
        return (
          g.id === input.groupId!.trim() ||
          g.threadId === input.groupId!.trim() ||
          g.name.trim().toLowerCase() === needle
        );
      })
    : undefined;

  const now = Date.now();
  const batchId = makeId("batch");
  const createdItems: AssignmentItem[] = [];
  const deferredTriggers: Array<{
    assignment: AssignmentItem;
    bot: Bot;
    handoffMsg: Message;
    isGroup: boolean;
  }> = [];

  const crossRoomBotNames: string[] = [];

  store.mutate("assignments_created", (draft, helpers) => {
    for (let i = 0; i < resolvedTargets.length; i += 1) {
      const targetBot = resolvedTargets[i]!;
      let targetThreadId: string;
      let isGroup = false;

      if (explicitGroup) {
        targetThreadId = explicitGroup.threadId;
        isGroup = true;
      } else if (parentGroup && parentGroup.memberBotIds.includes(targetBot.id)) {
        targetThreadId = parentGroup.threadId;
        isGroup = true;
      } else {
        targetThreadId = targetBot.dmThreadId;
        isGroup = false;
      }

      if (targetThreadId !== parentThreadId) {
        crossRoomBotNames.push(targetBot.name);
      }

      const assignment: AssignmentItem = {
        id: makeId("asgn"),
        batchId,
        parentThreadId,
        targetThreadId,
        fromBotId: effectiveFromBotId,
        toBotId: targetBot.id,
        toBotName: targetBot.name,
        message: cleanMessage,
        status: "queued",
        hopDepth,
        createdAt: now + i,
        updatedAt: now + i,
        completedAt: null,
      };
      createdItems.push(assignment);

      const handoffText = isGroup
        ? `@${targetBot.name} ${cleanMessage}`
        : `[来自 ${fromBotName} 的协同派单]\n${cleanMessage}`;

      const handoffMsg: Message = {
        id: makeId("msg"),
        threadId: targetThreadId,
        role: "bot",
        senderBotId: effectiveFromBotId,
        senderName: fromBotName,
        kind: "text",
        text: handoffText,
        createdAt: now + i,
      };
      (handoffMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).internalBotComm = true;
      (handoffMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).hiddenDispatch = true;
      (draft.messagesByThread[targetThreadId] ??= []).push(handoffMsg);
      const targetThread = draft.threads.find((t) => t.id === targetThreadId);
      if (targetThread) {
        targetThread.hidden = false;
        targetThread.lastMessagePreview = handoffText.slice(0, 120);
        targetThread.lastMessageAt = handoffMsg.createdAt;
      }
      helpers.emitMessage(handoffMsg);

      deferredTriggers.push({
        assignment,
        bot: structuredClone(targetBot),
        handoffMsg,
        isGroup,
      });
    }

    if (crossRoomBotNames.length > 0 && parentThreadId) {
      const noteText = `已由 ${fromBotName} 向 ${crossRoomBotNames.join("、")} 派发协同任务，完成后将自动回传结果。`;
      const noteMsg: Message = {
        id: makeId("msg"),
        threadId: parentThreadId,
        role: "system",
        kind: "text",
        text: noteText,
        createdAt: now + resolvedTargets.length + 1,
      };
      (noteMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).internalBotComm = true;
      (noteMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).hiddenDispatch = true;
      (draft.messagesByThread[parentThreadId] ??= []).push(noteMsg);
      const parentThread = draft.threads.find((t) => t.id === parentThreadId);
      if (parentThread) {
        parentThread.lastMessagePreview = noteText.slice(0, 120);
        parentThread.lastMessageAt = noteMsg.createdAt;
      }
      helpers.emitMessage(noteMsg);
    }
  });

  // Transition queued -> running when scheduled
  const existing = readAssignments(store.dataDir);
  for (const item of createdItems) {
    item.status = "running";
    item.updatedAt = Date.now();
    existing.push(item);
  }
  writeAssignments(store.dataDir, existing);

  const shouldTriggerAsync =
    input.triggerAsync === true ||
    (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST);

  const target: "front" | "worker" | undefined =
    input.target === "front" || input.target === "worker" ? input.target : undefined;

  if (shouldTriggerAsync) {
    setImmediate(() => {
      for (const trig of deferredTriggers) {
        const promptText =
          target === "front"
            ? `[来自 ${fromBotName} 的前台咨询 (assignmentId=${trig.assignment.id})]\n这是快速只读前台咨询，请直接从上下文简洁答复，不要阻塞后台 Worker。\n\n[咨询内容]\n${cleanMessage}`
            : `[来自 ${fromBotName} 的协同派单 (assignmentId=${trig.assignment.id})]\n请直接完成以下任务并给出清晰、可汇总的结果结论；完成后系统会自动将你的结果回传给 ${fromBotName}。\n\n[任务内容]\n${cleanMessage}`;
        try {
          dispatchTurn(store, {
            threadId: trig.assignment.targetThreadId,
            bot: trig.bot,
            userMsg: trig.handoffMsg,
            promptText,
            isGroup: trig.isGroup,
            sessionRole: target ?? "worker",
            readOnly: target === "front" ? true : undefined,
            allowConcurrentInThread: true,
            onTurnComplete: (info) => {
              notifyAssignmentOutcome(store, {
                targetThreadId: info.threadId,
                botId: info.bot.id,
                assignmentId: trig.assignment.id,
                status: info.aborted ? "cancelled" : "done",
                summary: info.finalText.trim().slice(0, 1000),
              });
            },
          });
        } catch (err) {
          notifyAssignmentOutcome(store, {
            targetThreadId: trig.assignment.targetThreadId,
            botId: trig.bot.id,
            assignmentId: trig.assignment.id,
            status: "failed",
            summary: err instanceof Error ? err.message : String(err),
          });
        }
      }
    });
  }

  return {
    ok: true,
    batchId,
    ...(target ? { target } : {}),
    receipts: createdItems.map((a) => ({
      id: a.id,
      toBotId: a.toBotId,
      toBotName: a.toBotName,
      targetThreadId: a.targetThreadId,
      status: a.status,
      ...(target ? { target } : {}),
    })),
    skippedSelf,
    unresolved,
  };
}

export interface NotifyAssignmentOutcomeInput {
  targetThreadId: string;
  botId: string;
  status: "done" | "failed" | "cancelled" | "waiting_user";
  summary?: string;
  assignmentId?: string;
  autoResumeInTests?: boolean;
}

export interface NotifyAssignmentOutcomeResult {
  ok: boolean;
  updated: AssignmentItem[];
  resumedLead: boolean;
  resumePrompt?: string;
}

const SETTLED_STATUSES = new Set<AssignmentStatus>(["done", "failed", "cancelled"]);
const ACTIVE_STATUSES = new Set<AssignmentStatus>(["queued", "running", "waiting_user"]);

export function notifyAssignmentOutcome(
  store: ThreePaceStore,
  input: NotifyAssignmentOutcomeInput,
): NotifyAssignmentOutcomeResult {
  const all = readAssignments(store.dataDir);
  const now = Date.now();
  const updated: AssignmentItem[] = [];

  for (const item of all) {
    const matchesTarget = input.assignmentId
      ? item.id === input.assignmentId
      : item.targetThreadId === input.targetThreadId && item.toBotId === input.botId;
    if (!matchesTarget) continue;
    if (!ACTIVE_STATUSES.has(item.status)) continue;

    item.status = input.status;
    if (typeof input.summary === "string" && input.summary.trim()) {
      item.resultSummary = input.summary.trim().slice(0, 1200);
    }
    item.updatedAt = now;
    item.completedAt = SETTLED_STATUSES.has(input.status) ? now : null;
    updated.push({ ...item });
  }

  if (updated.length === 0) {
    return { ok: true, updated: [], resumedLead: false };
  }

  writeAssignments(store.dataDir, all);

  // Determine which batches should auto-resume their parent Lead bot
  const batchKeys = new Set<string>();
  for (const item of updated) {
    batchKeys.add(item.batchId || item.id);
  }

  let resumedLead = false;
  let lastResumePrompt: string | undefined;

  for (const key of batchKeys) {
    const siblings = all.filter((a) => (a.batchId || a.id) === key);
    if (siblings.length === 0) continue;
    const sample = siblings[0]!;
    if ((sample.hopDepth ?? 0) >= MAX_ASSIGNMENT_HOPS) continue;

    const allSettled = siblings.every((s) => SETTLED_STATUSES.has(s.status));
    const hasWaitingUser = input.status === "waiting_user";
    if (!allSettled && !hasWaitingUser) continue;

    const snap = store.getSnapshot();
    const leadBot = snap.bots.find((b) => b.id === sample.fromBotId);
    if (!leadBot) continue;

    const summaryLines = siblings.map((s) => {
      const statusLabel =
        s.status === "done"
          ? "已完成"
          : s.status === "waiting_user"
            ? "等待用户确认"
            : s.status === "failed"
              ? "执行失败"
              : s.status === "cancelled"
                ? "已取消"
                : s.status;
      const body = s.resultSummary ? `：${s.resultSummary.slice(0, 360)}` : "";
      return `- ${s.toBotName}（${statusLabel}）${body}`;
    });

    const resumePrompt = hasWaitingUser
      ? `[协同进度通知 · 队友等待用户确认]\n${summaryLines.join("\n")}\n请先简短同步当前阻塞点给用户，待用户确认后再继续推进。`
      : `[协同回执 · 所有派单队友已完成]\n${summaryLines.join("\n")}\n请基于以上队友交付结果进行整合总结或推进下一步（不要重复派发已完成任务）。`;

    lastResumePrompt = resumePrompt;

    const shouldResume =
      input.autoResumeInTests === true ||
      (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST);

    if (shouldResume && sample.parentThreadId) {
      const parentThread = snap.threads.find((t) => t.id === sample.parentThreadId);
      const isGroup = parentThread?.kind === "group";
      const callbackMsg: Message = {
        id: makeId("msg"),
        threadId: sample.parentThreadId,
        role: "system",
        kind: "text",
        text: summaryLines.join("\n"),
        createdAt: now,
      };
      (callbackMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).internalBotComm = true;
      (callbackMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).hiddenDispatch = true;
      store.mutate("assignment_callback_recorded", (draft, helpers) => {
        (draft.messagesByThread[sample.parentThreadId] ??= []).push(callbackMsg);
        helpers.emitMessage(callbackMsg);
      });
      resumedLead = true;
      setImmediate(() => {
        const settleLeadSummaryCallback = (botMessageId?: string) => {
          let deletedGhostId: string | null = null;
          const snapNow = store.getSnapshotReadOnly();
          const curBot = snapNow.bots.find((b) => b.id === leadBot.id);
          const hasOtherActiveRun = isThreadAiRunActive(undefined, leadBot.id);
          const needsBotReset = Boolean(
            !hasOtherActiveRun && curBot && (curBot.busy || (curBot.turnPhase && curBot.turnPhase !== "idle")),
          );
          const threadMsgs = snapNow.messagesByThread[sample.parentThreadId] ?? [];
          const candidateMsg = botMessageId ? threadMsgs.find((m) => m.id === botMessageId) : undefined;
          const isEmptyGhost = Boolean(
            candidateMsg &&
              candidateMsg.role === "bot" &&
              !(candidateMsg.text || "").trim() &&
              !candidateMsg.liveTaskCard &&
              !(candidateMsg.attachments && candidateMsg.attachments.length > 0) &&
              !candidateMsg.actionCard &&
              !candidateMsg.blindResult &&
              !candidateMsg.skillShare &&
              !candidateMsg.interviewSession,
          );
          if (!needsBotReset && !isEmptyGhost) return;
          store.mutate("assignment_summary_callback_settled", (draft) => {
            if (isEmptyGhost && botMessageId) {
              const list = draft.messagesByThread[sample.parentThreadId];
              if (list) {
                const idx = list.findIndex((m) => m.id === botMessageId);
                if (idx >= 0) {
                  list.splice(idx, 1);
                  deletedGhostId = botMessageId;
                }
              }
            }
            if (needsBotReset) {
              const bot = draft.bots.find((b) => b.id === leadBot.id);
              if (bot) {
                bot.busy = false;
                bot.turnPhase = "idle";
                bot.activeThreadId = null;
                bot.currentActivity = null;
              }
            }
          });
          if (deletedGhostId) {
            store.broadcast({
              type: "message_deleted",
              threadId: sample.parentThreadId,
              messageId: deletedGhostId,
              at: Date.now(),
            });
          }
        };
        try {
          dispatchTurn(store, {
            threadId: sample.parentThreadId,
            bot: structuredClone(leadBot),
            userMsg: callbackMsg,
            promptText: resumePrompt,
            isGroup,
            onTurnComplete: (info) => {
              settleLeadSummaryCallback(info.botMessageId);
            },
          });
        } catch {
          settleLeadSummaryCallback();
        }
      });
    }
  }

  return {
    ok: true,
    updated,
    resumedLead,
    ...(lastResumePrompt ? { resumePrompt: lastResumePrompt } : {}),
  };
}

export interface SpawnWorkerSpec {
  role: string;
  engine?: AiEngineId;
  model?: string;
  effortLevel?: Bot["effortLevel"];
  task: string;
  resumeSessionId?: string;
}

export interface SpawnClaimTaskInput {
  id?: string;
  title: string;
  prompt: string;
}

export interface WorkerBatchOutcome {
  id: string;
  role: string;
  model: string;
  effortLevel?: Bot["effortLevel"];
  status: "done" | "failed";
  summary: string;
  output: string;
  durationMs: number;
  workerSessionId?: string;
}

export interface SpawnWorkersInput {
  parentThreadId: string;
  fromBotId: string;
  workers: SpawnWorkerSpec[];
  mode?: WorkflowExecutionMode;
  title?: string;
  specEnabled?: boolean;
  approvalRequired?: boolean;
  approved?: boolean;
  taskLineId?: string;
  steps?: LiveTaskCardPayload["steps"];
  claimTasks?: SpawnClaimTaskInput[];
  modelTier?: RhythmModelTier;
  domain?: ScoreboardDomainId;
  hopDepth?: number;
  triggerAsync?: boolean;
  customWorkerRunner?: WorkerCustomRunner;
  leadCustomRunner?: LeadDeliveryCustomRunner;
  suppressLeadResume?: boolean;
  onBatchComplete?: (outcomes: WorkerBatchOutcome[]) => void;
  /** Optional per-worker timeout in ms. Omit or pass <= 0 for no hard timeout (default). */
  timeoutMs?: number;
}

export interface SpawnWorkerReceipt {
  id: string;
  role: string;
  engine: AiEngineId;
  model: string;
  effortLevel?: Bot["effortLevel"];
  status: AssignmentStatus;
  workerSessionId?: string;
}

export interface SpawnWorkersResult {
  ok: boolean;
  error?: string;
  awaitingApproval?: boolean;
  batchId?: string;
  taskLineId?: string;
  liveTaskCard?: LiveTaskCardPayload;
  workers: SpawnWorkerReceipt[];
}

const MAX_SPAWN_WORKERS_PER_BATCH = 12;

/**
 * Resolve optional background worker timeout in ms.
 * Default is 0 (no hard timeout) so long-running dev/audit workers are never forcibly killed at 10m.
 * Callers can override per-batch via `timeoutMs` or globally via `THREE_PACE_WORKER_TIMEOUT_MS`.
 */
export function resolveWorkerTimeoutMs(overrideMs?: number): number {
  if (typeof overrideMs === "number" && Number.isFinite(overrideMs)) {
    return overrideMs > 0 ? Math.round(overrideMs) : 0;
  }
  const envRaw = Number(process.env.THREE_PACE_WORKER_TIMEOUT_MS ?? "");
  if (Number.isFinite(envRaw) && envRaw > 0) {
    return Math.round(envRaw);
  }
  return 0;
}

function isWorkflowExecutionMode(v: unknown): v is WorkflowExecutionMode {
  return v === "solo" || v === "parallel" || v === "self_claim" || v === "blind";
}

function inferEngineFromModel(model?: string, fallback: AiEngineId = "claude"): AiEngineId {
  const lower = (model ?? "").trim().toLowerCase();
  if (!lower) return fallback;
  if (lower.includes("claude") || lower.includes("opus") || lower.includes("sonnet") || lower.includes("haiku")) {
    return "claude";
  }
  if (lower.includes("gpt") || lower.includes("codex") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4")) {
    return "codex";
  }
  if (lower.includes("gemini")) {
    return "gemini";
  }
  return fallback;
}

function buildDistilledProjectMemory(snap: AppBootstrapSnapshot, parentThreadId: string): string {
  const thread = snap.threads.find((t) => t.id === parentThreadId);
  const group = snap.groups.find(
    (g) => g.threadId === parentThreadId || (thread?.kind === "group" && g.id === thread.targetId),
  );
  const projectId = thread?.projectId ?? group?.projectId ?? null;
  const project = projectId ? snap.projects.find((p) => p.id === projectId) : undefined;

  const sections: string[] = [];
  if (project) {
    const activeNorms = (project.normDocs ?? [])
      .filter((d) => d.alwaysLoad !== false && typeof d.content === "string" && d.content.trim().length > 0)
      .sort((a, b) => a.order - b.order);
    if (activeNorms.length > 0) {
      const formattedNorms = activeNorms
        .map((d) => `### [${d.slot}] ${d.title}\n${d.content.trim().slice(0, 2400)}`)
        .join("\n\n");
      sections.push(`[Project Memory: ${project.name}]\n${formattedNorms}`);
    }
    const sharedMd = project.sharedMarkdown?.trim();
    if (sharedMd && !activeNorms.some((d) => d.content.includes(sharedMd))) {
      sections.push(`[Project Shared Spec: ${project.name}]\n${sharedMd.slice(0, 3000)}`);
    }
  } else if (group?.normDocs?.length) {
    const groupNorms = group.normDocs
      .filter((d) => d.alwaysLoad !== false && typeof d.content === "string" && d.content.trim().length > 0)
      .sort((a, b) => a.order - b.order);
    if (groupNorms.length > 0) {
      const formatted = groupNorms
        .map((d) => `### [${d.slot}] ${d.title}\n${d.content.trim().slice(0, 2400)}`)
        .join("\n\n");
      sections.push(`[Group Memory: ${group.name}]\n${formatted}`);
    }
  }
  return sections.join("\n\n");
}

function buildRecentExecutionDigest(dataDir: string, parentThreadId: string): string {
  const recent = readAssignments(dataDir)
    .filter(
      (a) =>
        a.parentThreadId === parentThreadId &&
        a.isWorker &&
        SETTLED_STATUSES.has(a.status) &&
        Boolean(a.resultSummary?.trim()),
    )
    .slice(-5);
  if (recent.length === 0) return "";
  const lines = recent.map((a) => {
    const role = a.workerRole || a.toBotName;
    const status = a.status === "done" ? "done" : a.status;
    return `- ${role} [${status}]: ${stripFileMarkdownLinks(a.resultSummary ?? "").replace(/\s+/g, " ").trim().slice(0, 220)}`;
  });
  return `[Recent Execution Digest]\n${lines.join("\n")}`;
}

function updateWorkerRecordInDisk(
  dataDir: string,
  assignmentId: string,
  patch: Partial<WorkerAssignmentRecord>,
): void {
  const all = readAssignments(dataDir);
  const found = all.find((a) => a.id === assignmentId);
  if (!found) return;
  Object.assign(found, patch, { updatedAt: Date.now() });
  writeAssignments(dataDir, all);
}

function upsertLiveTaskCardMessage(
  draft: AppBootstrapSnapshot,
  helpers: { emitMessage: (msg: Message) => void },
  threadId: string,
  leadBotId: string,
  leadBotName: string,
  card: LiveTaskCardPayload,
): Message {
  const list = (draft.messagesByThread[threadId] ??= []);
  const targetTl = (draft.taskLines ?? []).find((t) => t.id === card.taskLineId);
  const existing = list.find(
    (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === card.taskLineId,
  );
  if (existing) {
    existing.text = card.title;
    existing.liveTaskCard = structuredClone(card);
    if (targetTl) targetTl.cardMessageId = existing.id;
    return existing;
  }
  const msg: Message = {
    id: makeId("msg"),
    threadId,
    role: "bot",
    senderBotId: leadBotId,
    senderName: leadBotName,
    kind: "task_card",
    text: card.title,
    liveTaskCard: structuredClone(card),
    createdAt: card.startedAt,
  };
  list.push(msg);
  if (targetTl) targetTl.cardMessageId = msg.id;
  helpers.emitMessage(msg);
  return msg;
}

function syncTaskCardMessageInDraft(
  draft: AppBootstrapSnapshot,
  threadId: string,
  card: LiveTaskCardPayload,
): Message | null {
  const list = draft.messagesByThread[threadId] ?? [];
  const existing = list.find(
    (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === card.taskLineId,
  );
  if (existing) {
    existing.text = card.title;
    existing.liveTaskCard = structuredClone(card);
    return structuredClone(existing);
  }
  return null;
}

function markWorkerAssignmentsCancelledInDisk(
  dataDir: string,
  workerIds: ReadonlySet<string>,
  now: number,
): void {
  if (workerIds.size === 0) return;
  const all = readAssignments(dataDir);
  let changed = false;
  for (const rec of all) {
    if (
      workerIds.has(rec.id) &&
      (rec.status === "queued" || rec.status === "running" || rec.status === "waiting_user")
    ) {
      rec.status = "cancelled";
      rec.completedAt = now;
      rec.updatedAt = now;
      changed = true;
    }
  }
  if (changed) {
    writeAssignments(dataDir, all);
  }
}

function removeLiveTaskCardMessageInDraft(
  draft: AppBootstrapSnapshot,
  threadId: string,
  taskLineId: string,
): void {
  const list = draft.messagesByThread[threadId];
  if (!list) return;
  draft.messagesByThread[threadId] = list.filter(
    (m) => !(m.kind === "task_card" && m.liveTaskCard?.taskLineId === taskLineId),
  );
}

function setLeadOccupiedInDraft(
  draft: AppBootstrapSnapshot,
  leadBotId: string,
  doneCount: number,
  totalCount: number,
): void {
  const bot = draft.bots.find((b) => b.id === leadBotId);
  if (!bot) return;
  // Background workers run independently with their own LiveTaskCard ("协作中 · N 项执行中").
  // Never lock bot.busy = true on the foreground lead bot while background workers run,
  // otherwise user messages in DM/group get trapped in "排队待发" instead of chatting/steering freely.
  if (!bot.busy) {
    bot.currentActivity = `统筹执行中 · 已完成 ${doneCount}/${totalCount}`;
  }
}

function releaseLeadInDraft(draft: AppBootstrapSnapshot, leadBotId: string): void {
  const bot = draft.bots.find((b) => b.id === leadBotId);
  if (!bot) return;
  if (!isThreadAiRunActive(undefined, leadBotId)) {
    bot.busy = false;
    bot.turnPhase = "idle";
    bot.activeThreadId = null;
    bot.currentActivity = null;
  } else if (bot.currentActivity?.startsWith("统筹执行中")) {
    bot.currentActivity = null;
  }
}

export function upsertTaskNeedsYouInDraft(
  draft: AppBootstrapSnapshot,
  params: {
    taskLineId: string;
    kind: "approval" | "blind_pick";
    threadId: string;
    botId?: string;
    botName?: string;
    title: string;
    createdAt?: number;
  },
): void {
  const id = `ny_task_${params.taskLineId}`;
  const thread = draft.threads.find((t) => t.id === params.threadId);
  const threadTitle = thread?.title ?? "会话";
  const bot = params.botId ? draft.bots.find((b) => b.id === params.botId) : undefined;
  const botName = params.botName ?? bot?.name;
  const summary =
    params.kind === "approval"
      ? `待审批：${params.title}`
      : `待选方案：${params.title}`;
  const createdAt = params.createdAt ?? Date.now();
  draft.needsYou ??= [];
  const existing = draft.needsYou.find((item) => item.id === id);
  if (existing) {
    existing.kind = params.kind;
    existing.threadId = params.threadId;
    existing.threadTitle = threadTitle;
    existing.taskLineId = params.taskLineId;
    existing.botId = params.botId;
    existing.botName = botName;
    existing.summary = summary;
    existing.createdAt = createdAt;
  } else {
    draft.needsYou.unshift({
      id,
      threadId: params.threadId,
      threadTitle,
      taskLineId: params.taskLineId,
      kind: params.kind,
      ...(params.botId ? { botId: params.botId } : {}),
      ...(botName ? { botName } : {}),
      summary,
      createdAt,
    });
  }
}

export function removeTaskNeedsYouInDraft(
  draft: AppBootstrapSnapshot,
  taskLineId: string,
): void {
  if (!Array.isArray(draft.needsYou)) return;
  const targetId = `ny_task_${taskLineId}`;
  draft.needsYou = draft.needsYou.filter(
    (item) => item.id !== targetId && item.taskLineId !== taskLineId,
  );
}

function finalizeLiveTaskCardOnLeadComplete(
  store: ThreePaceStore,
  params: {
    taskLineId: string;
    parentThreadId: string;
    leadBotId: string;
    botMessageId?: string;
    blindResult?: LiveTaskBlindResult;
    aborted?: boolean;
  },
): void {
  const completedAt = Date.now();
  let removedGhostMessageId: string | null = null;
  const p2pToPush = store.mutate("live_task_card_completed", (draft, helpers) => {
    const out: Message[] = [];
    // Always clear any stale approval/task needsYou for this taskLine before adding blind_pick (if any)
    removeTaskNeedsYouInDraft(draft, params.taskLineId);
    const tl = (draft.taskLines ?? []).find((t) => t.id === params.taskLineId);
    let finalizedCardMsg: Message | null = null;
    if (tl) {
      tl.status = params.aborted ? "failed" : "done";
      tl.progressPct = 100;
      tl.completedAt = completedAt;
      tl.updatedAt = completedAt;
      if (tl.steps) {
        for (const st of tl.steps) {
          if (st.status === "running" || st.status === "pending") {
            st.status = params.aborted ? "blocked" : "done";
          }
        }
      }
      if (tl.liveTaskCard) {
        tl.liveTaskCard.phase = "completed";
        tl.liveTaskCard.updatedAt = completedAt;
        if (tl.liveTaskCard.workers) {
          for (const w of tl.liveTaskCard.workers) {
            if (w.status === "running" || w.status === "pending") {
              w.status = params.aborted ? "failed" : "done";
              w.completedAt = w.completedAt ?? completedAt;
            }
          }
        }
        if (tl.liveTaskCard.steps) {
          for (const st of tl.liveTaskCard.steps) {
            if (st.status === "running" || st.status === "pending") {
              st.status = params.aborted ? "blocked" : "done";
              st.completedAt = st.completedAt ?? completedAt;
            }
          }
        }
        if (tl.liveTaskCard.claimPool?.tasks) {
          for (const ct of tl.liveTaskCard.claimPool.tasks) {
            if (ct.status === "claimed" || ct.status === "pending") {
              ct.status = params.aborted ? "failed" : "done";
            }
          }
        }
        if (params.blindResult) {
          tl.liveTaskCard.blindResult = structuredClone(params.blindResult);
        }
        finalizedCardMsg = syncTaskCardMessageInDraft(draft, params.parentThreadId, tl.liveTaskCard);
      }
    }
    if (finalizedCardMsg) {
      out.push(finalizedCardMsg);
    }
    removeLiveTaskCardMessageInDraft(draft, params.parentThreadId, params.taskLineId);
    const settledLinked = settleLinkedLiveTaskCardMessagesInDraft(
      draft,
      params.parentThreadId,
      params.taskLineId,
      params.aborted ? "cancelled" : "completed",
      completedAt,
      helpers.emitMessage,
    );
    for (const settledMsg of settledLinked) {
      out.push(structuredClone(settledMsg));
    }
    if (params.blindResult) {
      const msgs = draft.messagesByThread[params.parentThreadId] ?? [];
      const targetMsg =
        (params.botMessageId ? msgs.find((m) => m.id === params.botMessageId) : undefined) ??
        [...msgs].reverse().find((m) => m.role === "bot" && m.senderBotId === params.leadBotId && m.kind === "text");
      if (targetMsg) {
        targetMsg.blindResult = structuredClone(params.blindResult);
        out.push(structuredClone(targetMsg));
      }
      if (!params.blindResult.winnerWorkerId && !params.aborted) {
        upsertTaskNeedsYouInDraft(draft, {
          taskLineId: params.taskLineId,
          kind: "blind_pick",
          threadId: params.parentThreadId,
          botId: params.leadBotId,
          title: tl?.liveTaskCard?.title ?? tl?.title ?? "盲评方案",
          createdAt: completedAt,
        });
      }
    }
    if (params.botMessageId) {
      const threadMsgs = draft.messagesByThread[params.parentThreadId];
      if (threadMsgs) {
        const ghostIdx = threadMsgs.findIndex((m) => m.id === params.botMessageId);
        const ghostMsg = ghostIdx >= 0 ? threadMsgs[ghostIdx] : undefined;
        if (
          ghostMsg &&
          ghostMsg.role === "bot" &&
          !(ghostMsg.text || "").trim() &&
          !ghostMsg.liveTaskCard &&
          !(ghostMsg.attachments && ghostMsg.attachments.length > 0) &&
          !ghostMsg.actionCard &&
          !ghostMsg.blindResult &&
          !ghostMsg.skillShare &&
          !ghostMsg.interviewSession
        ) {
          threadMsgs.splice(ghostIdx, 1);
          removedGhostMessageId = params.botMessageId;
        }
      }
    }
    const leadHasOtherActiveTask = (draft.taskLines ?? []).some(
      (other) =>
        other.id !== params.taskLineId &&
        other.leadBotId === params.leadBotId &&
        other.status === "running",
    );
    if (!leadHasOtherActiveTask) {
      releaseLeadInDraft(draft, params.leadBotId);
    }
    return out;
  });

  if (removedGhostMessageId) {
    store.broadcast({
      type: "message_deleted",
      threadId: params.parentThreadId,
      messageId: removedGhostMessageId,
      at: completedAt,
    });
  }

  for (const msg of p2pToPush) {
    pushMessageToP2pIfRegistered(store, params.parentThreadId, msg);
  }
}

export const EPHEMERAL_WORKER_STATIC_PREFIX = [
  "You are an ephemeral specialist worker spawned inside 3pace.",
  "Complete the assigned task directly, concisely, and accurately. Return a structured summary of changes, findings, and verification results.",
  "WORKSPACE PATH HYGIENE: Return your complete findings, code, and report directly in your final response. Only write files inside the explicitly bound workspace working directory provided in your task context if file edits are needed — NEVER attempt to write into another session's brain/ directory or outside the workspace.",
].join("\n\n");

export function buildWorkerSystemContext(params: {
  role: string;
  fromBotName: string;
  workspaceCwd: string;
  projectMemory: string;
  executionDigest: string;
}): string {
  // Static prefix MUST start at token 0 with 100% byte-identical rules + shared projectMemory
  // across ALL concurrent workers so every worker hits the exact same cloud KV-Cache prefix.
  const systemParts: string[] = [EPHEMERAL_WORKER_STATIC_PREFIX];
  if (params.projectMemory) {
    systemParts.push(params.projectMemory);
  }
  return systemParts.join("\n\n");
}

export function buildWorkerDynamicContext(params: {
  role: string;
  fromBotName: string;
  workspaceCwd: string;
  executionDigest: string;
}): string {
  const dynamicParts: string[] = [
    [
      "[Worker Assignment Metadata]",
      `- Role: ${params.role}`,
      `- Spawned By: ${params.fromBotName}`,
      `- Working Directory: ${params.workspaceCwd}`,
    ].join("\n"),
  ];
  if (params.executionDigest) {
    dynamicParts.push(params.executionDigest);
  }
  return dynamicParts.join("\n\n");
}

function buildTempWorkerBot(params: {
  workerBotId: string;
  role: string;
  engine: AiEngineId;
  model: string;
  effortLevel?: Bot["effortLevel"];
  parentThreadId: string;
  createdAt: number;
  fromBot: Bot | undefined;
  snap: AppBootstrapSnapshot;
}): Bot {
  return {
    id: params.workerBotId,
    name: params.role,
    title: "Ephemeral Worker",
    ownerId: params.fromBot?.ownerId ?? params.snap.me.id,
    ownerName: params.fromBot?.ownerName ?? params.snap.me.name ?? "User",
    ownerDeviceName: params.fromBot?.ownerDeviceName ?? params.snap.me.deviceName ?? "Mac",
    engine: params.engine,
    model: params.model,
    ...(params.effortLevel ? { effortLevel: params.effortLevel } : {}),
    accountProfileId: params.fromBot?.engine === params.engine ? (params.fromBot.accountProfileId ?? null) : null,
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: EPHEMERAL_WORKER_STATIC_PREFIX,
    callPolicy: params.fromBot?.callPolicy
      ? { ...params.fromBot.callPolicy }
      : {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: true,
          allowMiniAppWrite: true,
          allowBrowserControl: true,
          allowOsControl: true,
          exposeOwnerPrivateMemoryInGroups: false,
        },
    skillIds: [],
    busy: false,
    currentActivity: null,
    dmThreadId: params.parentThreadId,
    createdAt: params.createdAt,
  };
}

async function runSingleWorkerExecution(
  store: ThreePaceStore,
  params: {
    taskLineId: string;
    assignmentId: string;
    workerBotId: string;
    role: string;
    engine: AiEngineId;
    model: string;
    effortLevel?: Bot["effortLevel"];
    task: string;
    resumeSessionId?: string;
    fromBot: Bot | undefined;
    fromBotName: string;
    parentThreadId: string;
    workspace: { cwd: string; addDirs: string[] };
    projectMemory: string;
    executionDigest: string;
    createdAt: number;
    customWorkerRunner?: WorkerCustomRunner;
    timeoutMs?: number;
  },
): Promise<{
  id: string;
  role: string;
  engine: AiEngineId;
  model: string;
  effortLevel?: Bot["effortLevel"];
  status: "done" | "failed";
  summary: string;
  output: string;
  durationMs: number;
  workerSessionId?: string;
}> {
  const snap = store.getSnapshot();
  const leanSystemContext = buildWorkerSystemContext({
    role: params.role,
    fromBotName: params.fromBotName,
    workspaceCwd: params.workspace.cwd,
    projectMemory: params.projectMemory,
    executionDigest: params.executionDigest,
  });
  const workerDynamicContext = buildWorkerDynamicContext({
    role: params.role,
    fromBotName: params.fromBotName,
    workspaceCwd: params.workspace.cwd,
    executionDigest: params.executionDigest,
  });
  const workerTaskPrompt = `${workerDynamicContext}\n\n[Assigned Task]\n${params.task}`;
  const tempWorkerBot = buildTempWorkerBot({
    workerBotId: params.workerBotId,
    role: params.role,
    engine: params.engine,
    model: params.model,
    effortLevel: params.effortLevel,
    parentThreadId: params.parentThreadId,
    createdAt: params.createdAt,
    fromBot: params.fromBot,
    snap,
  });

  let capturedSessionId = params.resumeSessionId;
  const handleSessionId = (sid: string) => {
    const cleanSid = sid.trim();
    if (!cleanSid) return;
    capturedSessionId = cleanSid;
    updateWorkerRecordInDisk(store.dataDir, params.assignmentId, { workerSessionId: cleanSid });
    store.mutate("worker_session_updated", (draft) => {
      const tl = (draft.taskLines ?? []).find((t) => t.id === params.taskLineId);
      const sub = tl?.subagents.find((s) => s.id === params.assignmentId) as WorkerSubagentRun | undefined;
      if (sub) sub.workerSessionId = cleanSid;
      const slot = tl?.liveTaskCard?.workers?.find((w) => w.id === params.assignmentId);
      if (slot) slot.workerSessionId = cleanSid;
      if (tl?.liveTaskCard) syncTaskCardMessageInDraft(draft, params.parentThreadId, tl.liveTaskCard);
    });
  };

  const runHandle = { controller: new AbortController() };
  registerWorkerController(params.taskLineId, runHandle.controller);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const startedAt = Date.now();

  try {
    const effectiveTimeoutMs = resolveWorkerTimeoutMs(params.timeoutMs);
    let timeoutPromise: Promise<never> | null = null;
    if (effectiveTimeoutMs > 0) {
      timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          runHandle.controller.abort();
          reject(new Error(`Worker timed out after ${effectiveTimeoutMs}ms`));
        }, effectiveTimeoutMs);
        timer.unref?.();
      });
      timeoutPromise.catch(() => {});
    }

    const workPromise = params.customWorkerRunner
      ? params.customWorkerRunner({
          role: params.role,
          engine: params.engine,
          model: params.model,
          task: params.task,
          signal: runHandle.controller.signal,
        })
      : runSinglePrompt(store, {
          bot: tempWorkerBot,
          systemContext: leanSystemContext,
          userPrompt: workerTaskPrompt,
          cwd: params.workspace.cwd,
          addDirs: params.workspace.addDirs,
          disableCollabMcp: true,
          resumeSessionId: params.resumeSessionId,
          onSessionId: handleSessionId,
          run: runHandle,
        });
    workPromise.catch(() => {});

    const rawOut = (
      timeoutPromise ? await Promise.race([workPromise, timeoutPromise]) : await workPromise
    ).trim();
    const durationMs = Math.max(1, Date.now() - startedAt);
    const fullOutput = (rawOut || "（已完成，无文本输出）").slice(0, MAX_WORKER_OUTPUT_CHARS_FOR_LEAD);
    const cleanSummary = stripFileMarkdownLinks(fullOutput).replace(/\s+/g, " ").trim().slice(0, 200);

    return {
      id: params.assignmentId,
      role: params.role,
      engine: params.engine,
      model: params.model,
      effortLevel: params.effortLevel,
      status: "done",
      summary: cleanSummary,
      output: fullOutput,
      durationMs,
      workerSessionId: capturedSessionId,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const durationMs = Math.max(1, Date.now() - startedAt);
    const cleanErr = stripFileMarkdownLinks(errMsg).replace(/\s+/g, " ").trim();
    return {
      id: params.assignmentId,
      role: params.role,
      engine: params.engine,
      model: params.model,
      effortLevel: params.effortLevel,
      status: "failed",
      summary: `执行失败：${cleanErr.slice(0, 160)}`,
      output: cleanErr.slice(0, MAX_WORKER_OUTPUT_CHARS_FOR_LEAD),
      durationMs,
      workerSessionId: capturedSessionId,
    };
  } finally {
    if (timer) clearTimeout(timer);
    unregisterWorkerController(params.taskLineId, runHandle.controller);
  }
}

function silentlyResumeLeadForTaskCard(
  store: ThreePaceStore,
  params: {
    taskLineId: string;
    parentThreadId: string;
    leadBotId: string;
    resumePrompt: string;
    resumePhase?: "running" | "summarizing";
    blindResult?: LiveTaskBlindResult;
    customRunner?: LeadDeliveryCustomRunner;
  },
): void {
  const latestSnap = store.getSnapshot();
  const leadBot = latestSnap.bots.find((b) => b.id === params.leadBotId);
  if (!leadBot) {
    finalizeLiveTaskCardOnLeadComplete(store, {
      taskLineId: params.taskLineId,
      parentThreadId: params.parentThreadId,
      leadBotId: params.leadBotId,
      blindResult: params.blindResult,
    });
    return;
  }

  const parentThread = latestSnap.threads.find((t) => t.id === params.parentThreadId);
  const isGroup = parentThread?.kind === "group";
  const now = Date.now();
  const targetPhase = params.resumePhase ?? "summarizing";

  // Transition liveTaskCard phase WITHOUT inserting any visible system message
  const syncedCardMsg = store.mutate(
    targetPhase === "running" ? "live_task_card_running" : "live_task_card_summarizing",
    (draft) => {
      const tl = (draft.taskLines ?? []).find((t) => t.id === params.taskLineId);
      let updatedMsg: Message | null = null;
      if (tl?.liveTaskCard) {
        tl.liveTaskCard.phase = targetPhase;
        tl.liveTaskCard.updatedAt = now;
        if (params.blindResult) {
          tl.liveTaskCard.blindResult = structuredClone(params.blindResult);
        }
        updatedMsg = syncTaskCardMessageInDraft(draft, params.parentThreadId, tl.liveTaskCard);
      }
      const bot = draft.bots.find((b) => b.id === params.leadBotId);
      if (bot) {
        bot.busy = true;
        bot.turnPhase = "thinking";
        bot.activeThreadId = params.parentThreadId;
        bot.currentActivity = targetPhase === "running" ? "正在执行已批准方案…" : "正在汇总交付结果…";
      }
      return updatedMsg;
    },
  );
  if (syncedCardMsg) {
    pushMessageToP2pIfRegistered(store, params.parentThreadId, syncedCardMsg);
  }

  // Synthetic ephemeral userMsg (NOT persisted in messagesByThread, omitReplyTo: true)
  const syntheticUserMsg: Message = {
    id: "",
    threadId: params.parentThreadId,
    role: "system",
    kind: "text",
    text: params.resumePrompt,
    createdAt: now,
  };

  try {
    dispatchTurn(store, {
      threadId: params.parentThreadId,
      bot: structuredClone(leadBot),
      userMsg: syntheticUserMsg,
      promptText: params.resumePrompt,
      isGroup,
      taskLineId: params.taskLineId,
      omitReplyTo: true,
      isWorkflowDeliveryTurn: true,
      blindResult: params.blindResult,
      customRunner: params.customRunner,
      onTurnComplete: (info) => {
        finalizeLiveTaskCardOnLeadComplete(store, {
          taskLineId: params.taskLineId,
          parentThreadId: params.parentThreadId,
          leadBotId: params.leadBotId,
          botMessageId: info.botMessageId,
          blindResult: params.blindResult,
          aborted: info.aborted,
        });
      },
    });
  } catch {
    store.mutate("lead_resume_dispatch_failed", (draft) => {
      const bot = draft.bots.find((b) => b.id === params.leadBotId);
      if (bot) {
        bot.busy = false;
        bot.turnPhase = "idle";
        bot.activeThreadId = null;
        bot.currentActivity = null;
      }
    });
    finalizeLiveTaskCardOnLeadComplete(store, {
      taskLineId: params.taskLineId,
      parentThreadId: params.parentThreadId,
      leadBotId: params.leadBotId,
      blindResult: params.blindResult,
      aborted: true,
    });
  }
}

function launchWorkersExecutionAsync(
  store: ThreePaceStore,
  params: {
    taskLineId: string;
    batchId: string;
    mode: WorkflowExecutionMode;
    parentThreadId: string;
    effectiveFromBotId: string;
    fromBot: Bot | undefined;
    fromBotName: string;
    workspace: { cwd: string; addDirs: string[] };
    projectMemory: string;
    executionDigest: string;
    workerDescriptors: Array<{
      record: WorkerAssignmentRecord;
      spec: SpawnWorkerSpec;
      engine: AiEngineId;
      model: string;
      effortLevel?: Bot["effortLevel"];
      workerBotId: string;
    }>;
    customWorkerRunner?: WorkerCustomRunner;
    leadCustomRunner?: LeadDeliveryCustomRunner;
    suppressLeadResume?: boolean;
    onBatchComplete?: (outcomes: WorkerBatchOutcome[]) => void;
    timeoutMs?: number;
  },
): void {
  const {
    taskLineId,
    batchId,
    mode,
    parentThreadId,
    effectiveFromBotId,
    fromBot,
    fromBotName,
    workspace,
    projectMemory,
    executionDigest,
    workerDescriptors,
    customWorkerRunner,
    leadCustomRunner,
    suppressLeadResume,
    onBatchComplete,
    timeoutMs,
  } = params;

  setImmediate(() => {
    void (async () => {
      try {
      if (mode === "self_claim") {
        // Atomic self-claim pool loop: pool workers concurrently pull pending tasks until empty
        const snapNow = store.getSnapshot();
        const tlNow = (snapNow.taskLines ?? []).find((t) => t.id === taskLineId);
        const poolTasks = tlNow?.liveTaskCard?.claimPool?.tasks ?? [];
        const poolWorkers = tlNow?.liveTaskCard?.claimPool?.workers ?? [];
        const totalTasks = poolTasks.length;

        // Shared in-memory pending queue indices (Node single-threaded sync claim before await = atomic)
        const claimedTaskIds = new Set<string>();
        const claimOutcomes: Array<{
          taskId: string;
          title: string;
          workerId: string;
          workerRole: string;
          model: string;
          status: "done" | "failed";
          summary: string;
          output: string;
        }> = [];
        let completedCount = 0;

        await Promise.all(
          poolWorkers.map(async (pw) => {
            while (true) {
              // Atomically find next unclaimed pending task
              const curSnap = store.getSnapshot();
              const curTl = (curSnap.taskLines ?? []).find((t) => t.id === taskLineId);
              if (!curTl || curTl.status === "failed" || curTl.status === "done" || curTl.liveTaskCard?.phase === "completed") {
                return;
              }
              const nextTask = (curTl.liveTaskCard?.claimPool?.tasks ?? []).find(
                (t) => t.status === "pending" && !claimedTaskIds.has(t.id),
              );
              if (!nextTask) {
                store.mutate("claim_worker_done", (draft) => {
                  const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
                  if (!tl || tl.status === "failed" || tl.status === "done" || tl.liveTaskCard?.phase === "completed") return;
                  const w = tl.liveTaskCard?.claimPool?.workers.find((x) => x.id === pw.id);
                  if (w) w.status = "done";
                  if (tl.liveTaskCard) {
                    tl.liveTaskCard.updatedAt = Date.now();
                    syncTaskCardMessageInDraft(draft, parentThreadId, tl.liveTaskCard);
                  }
                });
                return;
              }

              claimedTaskIds.add(nextTask.id);
              const claimedAt = Date.now();
              const workerLabel = `${pw.role} (${pw.model})`;

              const claimedCardMsg = store.mutate("claim_task_claimed", (draft) => {
                const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
                if (!tl?.liveTaskCard?.claimPool) return null;
                if (tl.status === "failed" || tl.status === "done" || tl.liveTaskCard.phase === "completed") return null;
                const taskItem = tl.liveTaskCard.claimPool.tasks.find((t) => t.id === nextTask.id);
                if (taskItem) {
                  taskItem.status = "claimed";
                  taskItem.claimedByWorkerId = pw.id;
                  taskItem.claimedByLabel = workerLabel;
                  taskItem.startedAt = claimedAt;
                }
                const w = tl.liveTaskCard.claimPool.workers.find((x) => x.id === pw.id);
                if (w) w.status = "running";
                tl.liveTaskCard.updatedAt = claimedAt;
                tl.updatedAt = claimedAt;
                const msg = syncTaskCardMessageInDraft(draft, parentThreadId, tl.liveTaskCard);
                setLeadOccupiedInDraft(draft, effectiveFromBotId, completedCount, totalTasks);
                return msg;
              });
              if (claimedCardMsg) {
                pushMessageToP2pIfRegistered(store, parentThreadId, claimedCardMsg);
              }

              const outcome = await runSingleWorkerExecution(store, {
                taskLineId,
                assignmentId: pw.id,
                workerBotId: `worker_${pw.id}_${nextTask.id}`,
                role: pw.role,
                engine: pw.engine,
                model: pw.model,
                effortLevel: pw.effortLevel,
                task: `${nextTask.title}\n\n${nextTask.prompt}`,
                fromBot,
                fromBotName,
                parentThreadId,
                workspace,
                projectMemory,
                executionDigest,
                createdAt: claimedAt,
                customWorkerRunner,
                timeoutMs,
              });

              completedCount += 1;
              const settledAt = Date.now();
              claimOutcomes.push({
                taskId: nextTask.id,
                title: nextTask.title,
                workerId: pw.id,
                workerRole: pw.role,
                model: pw.model,
                status: outcome.status,
                summary: outcome.summary,
                output: outcome.output,
              });

              updateWorkerRecordInDisk(store.dataDir, pw.id, {
                resultSummary: `${nextTask.title}：${outcome.output}`.slice(0, 1200),
                ...(outcome.workerSessionId ? { workerSessionId: outcome.workerSessionId } : {}),
              });

              const settledCardMsg = store.mutate("claim_task_settled", (draft) => {
                const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
                if (!tl?.liveTaskCard?.claimPool) return null;
                const isTerminated =
                  tl.status === "failed" || tl.status === "done" || tl.liveTaskCard.phase === "completed";
                const taskItem = tl.liveTaskCard.claimPool.tasks.find((t) => t.id === nextTask.id);
                if (taskItem) {
                  taskItem.status = outcome.status;
                  taskItem.completedAt = settledAt;
                  taskItem.summary = outcome.summary;
                  taskItem.output = outcome.output;
                }
                const w = tl.liveTaskCard.claimPool.workers.find((x) => x.id === pw.id);
                if (w) w.status = isTerminated ? "done" : "idle";
                const sub = tl.subagents.find((s) => s.id === pw.id);
                if (sub) {
                  sub.summary = stripFileMarkdownLinks(`${nextTask.title}：${outcome.summary}`).slice(0, 180);
                }
                tl.progressPct = totalTasks > 0 ? Math.round((completedCount / totalTasks) * 100) : 100;
                tl.liveTaskCard.updatedAt = settledAt;
                tl.updatedAt = settledAt;
                const msg = syncTaskCardMessageInDraft(draft, parentThreadId, tl.liveTaskCard);
                if (!isTerminated) {
                  setLeadOccupiedInDraft(draft, effectiveFromBotId, completedCount, totalTasks);
                }
                return isTerminated ? null : msg;
              });
              if (settledCardMsg) {
                pushMessageToP2pIfRegistered(store, parentThreadId, settledCardMsg);
              }
            }
          }),
        );

        // Check if cancelled mid-flight
        const postSnap = store.getSnapshot();
        const postTl = (postSnap.taskLines ?? []).find((t) => t.id === taskLineId);
        if (!postTl || postTl.status === "failed" || postTl.status === "done" || postTl.liveTaskCard?.phase === "completed") {
          return;
        }

        // Persist final pool worker statuses to assignments.json
        const poolSettledAt = Date.now();
        for (const pw of poolWorkers) {
          const workerRuns = claimOutcomes.filter((o) => o.workerId === pw.id);
          const allFailed = workerRuns.length > 0 && workerRuns.every((o) => o.status === "failed");
          const combinedSummary = workerRuns
            .map((o) => `${o.title} (${o.status}): ${o.summary}`)
            .join(" | ")
            .slice(0, 1200);
          updateWorkerRecordInDisk(store.dataDir, pw.id, {
            status: allFailed ? "failed" : "done",
            ...(combinedSummary ? { resultSummary: combinedSummary } : {}),
            completedAt: poolSettledAt,
          });
        }

        // Mark all pool subagents done
        store.mutate("claim_pool_settled", (draft) => {
          const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
          if (!tl) return;
          for (const sub of tl.subagents) {
            if (sub.status === "running") sub.status = "done";
          }
          if (tl.liveTaskCard?.claimPool) {
            for (const w of tl.liveTaskCard.claimPool.workers) {
              w.status = "done";
            }
          }
          if (tl.liveTaskCard?.workers) {
            for (const w of tl.liveTaskCard.workers) {
              if (w.status === "running" || w.status === "pending") {
                w.status = "done";
              }
            }
          }
        });

        const detailSections = claimOutcomes.map((o, idx) => {
          const label = o.status === "done" ? "已完成" : "执行失败";
          return `### ${idx + 1}. ${o.title} — ${o.workerRole} (${o.model} · ${label})\n${o.output.slice(0, MAX_WORKER_OUTPUT_CHARS_FOR_LEAD)}`;
        });
        const resumePrompt = [
          `[自领任务池全部完成 · 批次 ${batchId} · 共 ${claimOutcomes.length} 项]`,
          ...detailSections,
          "\n请基于以上所有任务池执行结果，直接向用户输出清晰的最终整合交付结论（不要再重复派发已完成任务）。",
        ].join("\n\n");

        silentlyResumeLeadForTaskCard(store, {
          taskLineId,
          parentThreadId,
          leadBotId: effectiveFromBotId,
          resumePrompt,
          customRunner: leadCustomRunner,
        });
        return;
      }

      // Parallel or Blind execution
      const totalWorkers = workerDescriptors.length;
      let completedCount = 0;

      const settledOutcomes = await Promise.all(
        workerDescriptors.map(async (desc) => {
          const outcome = await runSingleWorkerExecution(store, {
            taskLineId,
            assignmentId: desc.record.id,
            workerBotId: desc.workerBotId,
            role: desc.spec.role,
            engine: desc.engine,
            model: desc.model,
            effortLevel: desc.effortLevel,
            task: desc.spec.task,
            resumeSessionId: desc.spec.resumeSessionId,
            fromBot,
            fromBotName,
            parentThreadId,
            workspace,
            projectMemory,
            executionDigest,
            createdAt: desc.record.createdAt,
            customWorkerRunner,
            timeoutMs,
          });

          completedCount += 1;
          const settledAt = Date.now();
          updateWorkerRecordInDisk(store.dataDir, desc.record.id, {
            status: outcome.status,
            resultSummary: outcome.output.slice(0, 1200),
            ...(outcome.workerSessionId ? { workerSessionId: outcome.workerSessionId } : {}),
            completedAt: settledAt,
          });

          const settledCardMsg = store.mutate("worker_settled", (draft) => {
            const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
            if (!tl) return null;
            const isTerminated =
              tl.status === "failed" || tl.status === "done" || tl.liveTaskCard?.phase === "completed";
            const sub = tl.subagents.find((s) => s.id === desc.record.id) as WorkerSubagentRun | undefined;
            if (sub) {
              sub.status = outcome.status;
              sub.summary = stripFileMarkdownLinks(outcome.summary).slice(0, 180);
              if (outcome.workerSessionId) sub.workerSessionId = outcome.workerSessionId;
            }
            const slot = tl.liveTaskCard?.workers?.find((w) => w.id === desc.record.id);
            if (slot) {
              slot.status = outcome.status;
              slot.completedAt = settledAt;
              slot.summary = stripFileMarkdownLinks(outcome.summary).slice(0, 200);
              slot.output = outcome.output;
              if (outcome.workerSessionId) slot.workerSessionId = outcome.workerSessionId;
            }
            const totalSub = tl.subagents.length;
            const settledSub = tl.subagents.filter((s) => s.status !== "running").length;
            if (totalSub > 0 && tl.steps.length === 0) {
              tl.progressPct = Math.round((settledSub / totalSub) * 100);
            }
            tl.updatedAt = settledAt;
            let cardMsg: Message | null = null;
            if (tl.liveTaskCard) {
              tl.liveTaskCard.updatedAt = settledAt;
              cardMsg = syncTaskCardMessageInDraft(draft, parentThreadId, tl.liveTaskCard);
            }
            if (!isTerminated) {
              setLeadOccupiedInDraft(draft, effectiveFromBotId, completedCount, totalWorkers);
            }
            return isTerminated ? null : cardMsg;
          });
          if (settledCardMsg) {
            pushMessageToP2pIfRegistered(store, parentThreadId, settledCardMsg);
          }

          return outcome;
        }),
      );

      // Check if cancelled mid-flight
      const postSnap = store.getSnapshot();
      const postTl = (postSnap.taskLines ?? []).find((t) => t.id === taskLineId);
      if (!postTl || postTl.status === "failed" || postTl.status === "done" || postTl.liveTaskCard?.phase === "completed") {
        return;
      }

      let blindResult: LiveTaskBlindResult | undefined;
      if (mode === "blind") {
        blindResult = {
          labRunId: null,
          savedAsReference: false,
          summary: `盲评竞速已完成（共 ${settledOutcomes.length} 个候选方案）`,
          winnerWorkerId: null,
          rankings: settledOutcomes.map((o) => ({
            workerId: o.id,
            role: o.role,
            model: o.model,
            ...(o.effortLevel ? { effortLevel: o.effortLevel } : {}),
            output: o.output,
            durationMs: o.durationMs,
          })),
        };
      }

      const detailSections = settledOutcomes.map((o, idx) => {
        const label = o.status === "done" ? "已完成" : "执行失败";
        const sidTag = o.workerSessionId ? ` [session=${o.workerSessionId}]` : "";
        return `### ${idx + 1}. ${o.role} (${o.model} · ${label})${sidTag}\n${o.output.slice(0, MAX_WORKER_OUTPUT_CHARS_FOR_LEAD)}`;
      });

      const resumePrompt =
        mode === "blind"
          ? [
              `[盲评竞速结果回执 · 批次 ${batchId} · 共 ${settledOutcomes.length} 位候选者]`,
              ...detailSections,
              "\n请对以上所有候选方案进行客观对比评估、排名，说明各自优缺点并给出推荐采纳的方案结论；用户随后可通过「一键采用」或「进入模型实验室预览」进一步操作。",
            ].join("\n\n")
          : [
              `[临时执行代理回执 · 批次 ${batchId} 已全部结束 · 共 ${settledOutcomes.length} 项]`,
              ...detailSections,
              "\n请基于以上临时执行代理的交付结果，直接向用户输出清晰完整的最终整合答复（不要重复派发已完成任务；如需某代理返工，可调用 `spawn_workers` 并传入其 `resumeSessionId`）。",
            ].join("\n\n");

      if (onBatchComplete) {
        try {
          onBatchComplete(settledOutcomes);
        } catch (cbErr) {
          console.error("[3pace assignments] onBatchComplete failed:", cbErr);
        }
      }

      if (!suppressLeadResume) {
        silentlyResumeLeadForTaskCard(store, {
          taskLineId,
          parentThreadId,
          leadBotId: effectiveFromBotId,
          resumePrompt,
          blindResult,
          customRunner: leadCustomRunner,
        });
      }
      } catch (unexpectedErr) {
        const errNow = Date.now();
        console.error("[3pace assignments] launchWorkersExecutionAsync failed:", unexpectedErr);
        const failedCardMsg = store.mutate("workers_execution_failed", (draft) => {
          const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
          removeTaskNeedsYouInDraft(draft, taskLineId);
          let cardMsg: Message | null = null;
          if (tl && tl.status !== "done") {
            tl.status = "failed";
            tl.completedAt = errNow;
            tl.updatedAt = errNow;
            for (const sub of tl.subagents) {
              if (sub.status === "running") sub.status = "failed";
            }
            if (tl.liveTaskCard) {
              tl.liveTaskCard.phase = "completed";
              tl.liveTaskCard.updatedAt = errNow;
              for (const w of tl.liveTaskCard.workers ?? []) {
                if (w.status === "running" || w.status === "pending") {
                  w.status = "failed";
                  w.completedAt = errNow;
                }
              }
              cardMsg = syncTaskCardMessageInDraft(draft, parentThreadId, tl.liveTaskCard);
            }
            removeLiveTaskCardMessageInDraft(draft, parentThreadId, taskLineId);
          }
          const leadHasOtherActiveTask = (draft.taskLines ?? []).some(
            (other) =>
              other.id !== taskLineId &&
              other.leadBotId === effectiveFromBotId &&
              other.status === "running",
          );
          if (!leadHasOtherActiveTask) {
            releaseLeadInDraft(draft, effectiveFromBotId);
          }
          return cardMsg;
        });
        if (failedCardMsg) {
          pushMessageToP2pIfRegistered(store, parentThreadId, failedCardMsg);
        }
      }
    })();
  });
}

export function spawnWorkers(
  store: ThreePaceStore,
  input: SpawnWorkersInput,
): SpawnWorkersResult {
  const hopDepth = input.hopDepth ?? 0;
  if (hopDepth >= MAX_ASSIGNMENT_HOPS) {
    return {
      ok: false,
      error: `已达到协同派单最大跳数上限 (${MAX_ASSIGNMENT_HOPS})，已停止以防循环`,
      workers: [],
    };
  }

  const snap = store.getSnapshot();
  const fromBot = resolveBotByIdOrName(snap.bots, input.fromBotId) ?? snap.bots[0];
  const effectiveFromBotId = fromBot?.id ?? input.fromBotId;
  const fromBotName = fromBot?.name ?? (input.fromBotId || "Lead");
  const parentThreadId = input.parentThreadId || fromBot?.dmThreadId || snap.threads[0]?.id || "";
  if (!parentThreadId) {
    return {
      ok: false,
      error: "parentThreadId 不能为空",
      workers: [],
    };
  }

  const parentGroup = snap.groups.find(
    (g) => g.threadId === parentThreadId || g.id === parentThreadId,
  );
  const activeRhythm = parentGroup?.activeRhythmId
    ? (snap.coreWorkflows ?? []).find((r) => r.id === parentGroup.activeRhythmId)
    : undefined;
  const activeWorkflow = parentGroup?.activeWorkflowId
    ? (snap.workflows ?? []).find((w) => w.id === parentGroup.activeWorkflowId)
    : undefined;

  const turnWf = getActiveTurnWorkflowSnapshot(parentThreadId, effectiveFromBotId);

  const mode: WorkflowExecutionMode = isWorkflowExecutionMode(input.mode)
    ? input.mode
    : isWorkflowExecutionMode(turnWf?.mode)
      ? turnWf.mode
      : isWorkflowExecutionMode(parentGroup?.workflowMode)
        ? parentGroup.workflowMode
        : "parallel";
  const resolvedDesignFirst = normalizeDesignFirstMode({
    designFirst: turnWf?.designFirst ?? activeRhythm?.designFirst,
    specSplit: turnWf?.specSplit ?? activeRhythm?.specSplit,
  });
  const specEnabled =
    mode === "self_claim"
      ? true
      : (input.specEnabled ??
          (turnWf?.specSplit === "on" || resolvedDesignFirst === "self_design" || resolvedDesignFirst === "align_first"
            ? true
            : turnWf?.specSplit === "off" || resolvedDesignFirst === "off"
              ? false
              : Boolean(parentGroup?.specEnabled)));
  const approvalRequired =
    input.approved === true
      ? false
      : typeof input.approvalRequired === "boolean"
        ? input.approvalRequired
        : turnWf?.approvalMode === "on"
          ? true
          : turnWf?.approvalMode === "off"
            ? false
            : Boolean(
                (parentGroup?.workflowTopMode !== "none" ? parentGroup?.requirePlanApproval : false) ??
                  activeRhythm?.requirePlanApproval ??
                  activeWorkflow?.requirePlanApproval,
              );

  const effectiveTierId = normalizeRhythmModelTierToId(
    input.modelTier ?? turnWf?.modelTier ?? activeRhythm?.modelTier,
  );
  const rawWorkers = Array.isArray(input.workers) ? input.workers : [];
  const rawClaimTasks = Array.isArray(input.claimTasks) ? input.claimTasks : [];

  const validSpecs = rawWorkers
    .filter((w): w is SpawnWorkerSpec => Boolean(w && typeof w === "object"))
    .map((w) => ({
      role: String(w.role ?? "").trim(),
      engine: w.engine ? (String(w.engine).trim() as AiEngineId) : undefined,
      model: typeof w.model === "string" && w.model.trim() ? w.model.trim() : undefined,
      effortLevel: w.effortLevel,
      task: String(w.task ?? "").trim(),
      resumeSessionId:
        typeof w.resumeSessionId === "string" && w.resumeSessionId.trim()
          ? w.resumeSessionId.trim()
          : undefined,
    }))
    .filter((w) => w.role.length > 0 && (mode === "self_claim" ? true : w.task.length > 0))
    .slice(0, MAX_SPAWN_WORKERS_PER_BATCH);

  if (validSpecs.length === 0) {
    return {
      ok: false,
      error: "请至少提供一个包含 role 和 task 的临时执行代理 (workers)",
      workers: [],
    };
  }

  const workspace = resolveThreadExecutionWorkspace(snap, parentThreadId);
  const projectMemory = buildDistilledProjectMemory(snap, parentThreadId);
  const executionDigest = buildRecentExecutionDigest(store.dataDir, parentThreadId);
  const batchId = makeId("wbatch");
  const now = Date.now();

  const createdRecords: WorkerAssignmentRecord[] = [];
  const workerDescriptors: Array<{
    record: WorkerAssignmentRecord;
    spec: SpawnWorkerSpec;
    engine: AiEngineId;
    model: string;
    effortLevel?: Bot["effortLevel"];
    workerBotId: string;
  }> = [];

  const workerDefaultTier = loadUserSettings(store).ai.workerDefaultTier ?? "T3";

  for (let i = 0; i < validSpecs.length; i += 1) {
    const spec = validSpecs[i]!;
    const fallbackEngine: AiEngineId = fromBot?.engine ?? "claude";
    let resolvedTierSlot: { engine: AiEngineId; model: string } | null = null;
    if (!spec.model) {
      const effectiveDomain =
        input.domain ??
        turnWf?.domain ??
        (spec.task ? detectPromptScoreboardDomain(spec.task) : "default");
      const workerTierId = resolveAdaptiveWorkerTier(
        workerDefaultTier,
        `${spec.role} ${spec.task}`,
        effectiveTierId,
      );
      const tierRes = resolveModelForTier(store, effectiveDomain, workerTierId);
      if (tierRes.slot) {
        resolvedTierSlot = { engine: tierRes.slot.engine, model: tierRes.slot.model };
      }
    }
    const engine: AiEngineId =
      spec.engine ||
      (spec.model ? inferEngineFromModel(spec.model, fallbackEngine) : undefined) ||
      resolvedTierSlot?.engine ||
      fallbackEngine;
    const model =
      spec.model ||
      resolvedTierSlot?.model ||
      (engine === fromBot?.engine ? fromBot.model : "") ||
      fromBot?.model ||
      "claude-sonnet-4-6";
    const assignmentId = makeId("wrk");
    const workerBotId = `worker_${assignmentId}`;

    const record: WorkerAssignmentRecord = {
      id: assignmentId,
      batchId,
      parentThreadId,
      targetThreadId: parentThreadId,
      fromBotId: effectiveFromBotId,
      toBotId: workerBotId,
      toBotName: spec.role,
      message: spec.task,
      status: approvalRequired ? "queued" : "running",
      hopDepth,
      isWorker: true,
      workerRole: spec.role,
      workerEngine: engine,
      workerModel: model,
      ...(spec.effortLevel ? { workerEffortLevel: spec.effortLevel } : {}),
      ...(spec.resumeSessionId ? { workerSessionId: spec.resumeSessionId } : {}),
      createdAt: now + i,
      updatedAt: now + i,
      completedAt: null,
    };
    createdRecords.push(record);
    workerDescriptors.push({
      record,
      spec,
      engine,
      model,
      effortLevel: spec.effortLevel,
      workerBotId,
    });
  }

  const titlePreview =
    input.title?.trim() ||
    (mode === "blind"
      ? `盲评竞速 · ${validSpecs.length} 组模型`
      : mode === "self_claim"
        ? `自领任务池 · ${rawClaimTasks.length || validSpecs.length} 项任务`
        : validSpecs.length === 1
          ? `${validSpecs[0]!.role}：${validSpecs[0]!.task.slice(0, 48)}`
          : `并行委派 ${validSpecs.length} 名临时执行代理`);

  const claimPoolTasks: LiveTaskClaimItem[] =
    mode === "self_claim"
      ? (rawClaimTasks.length > 0
          ? rawClaimTasks.map((ct, idx) => ({
              id: ct.id?.trim() || makeId("ctask"),
              title: String(ct.title ?? `任务 ${idx + 1}`).trim(),
              prompt: String(ct.prompt ?? ct.title ?? "").trim(),
              status: "pending" as const,
              claimedByWorkerId: null,
              claimedByLabel: null,
            }))
          : workerDescriptors
              .filter((d) => d.spec.task.length > 0)
              .map((d) => ({
                id: makeId("ctask"),
                title: d.spec.role,
                prompt: d.spec.task,
                status: "pending" as const,
                claimedByWorkerId: null,
                claimedByLabel: null,
              })))
      : [];

  const workerSlots: LiveTaskWorkerSlot[] = workerDescriptors.map((d) => ({
    id: d.record.id,
    role: d.spec.role,
    engine: d.engine,
    model: d.model,
    ...(d.effortLevel ? { effortLevel: d.effortLevel } : {}),
    task: d.spec.task,
    status: approvalRequired ? "pending" : "running",
    ...(!approvalRequired ? { startedAt: now } : {}),
    summary: stripFileMarkdownLinks(d.spec.task).replace(/\s+/g, " ").trim().slice(0, 140),
    ...(d.spec.resumeSessionId ? { workerSessionId: d.spec.resumeSessionId } : {}),
  }));

  // Hard Approval Gate: do NOT spawn workers or persist running assignments yet!
  if (approvalRequired && !input.approved) {
    const gated = store.mutate("workers_awaiting_approval", (draft, helpers) => {
      let activeTaskLine: TaskLineItem | undefined = input.taskLineId
        ? (draft.taskLines ?? []).find((tl) => tl.id === input.taskLineId)
        : (draft.taskLines ?? []).find(
            (tl) =>
              tl.threadId === parentThreadId &&
              tl.leadBotId === effectiveFromBotId &&
              (tl.status === "running" || tl.status === "waiting_user"),
          );

      if (!activeTaskLine) {
        activeTaskLine = {
          id: input.taskLineId || makeId("task"),
          threadId: parentThreadId,
          title: titlePreview,
          status: "waiting_user",
          leadBotId: effectiveFromBotId,
          steps: [],
          subagents: [],
          progressPct: 0,
          createdAt: now,
          completedAt: null,
          source: "live",
          updatedAt: now,
        };
        (draft.taskLines ??= []).unshift(activeTaskLine);
      }

      const liveCard: LiveTaskCardPayload = {
        taskLineId: activeTaskLine.id,
        mode,
        specEnabled,
        approvalRequired: true,
        phase: "awaiting_approval",
        leadBotId: effectiveFromBotId,
        title: titlePreview,
        startedAt: activeTaskLine.createdAt ?? now,
        updatedAt: now,
        ...(input.steps?.length ? { steps: structuredClone(input.steps) } : {}),
        workers: workerSlots,
        ...(mode === "self_claim"
          ? {
              claimPool: {
                tasks: claimPoolTasks,
                workers: workerDescriptors.map((d) => ({
                  id: d.record.id,
                  role: d.spec.role,
                  engine: d.engine,
                  model: d.model,
                  ...(d.effortLevel ? { effortLevel: d.effortLevel } : {}),
                  status: "idle" as const,
                })),
              },
            }
          : {}),
      };

      activeTaskLine.title = titlePreview;
      activeTaskLine.status = "waiting_user";
      activeTaskLine.liveTaskCard = structuredClone(liveCard);
      activeTaskLine.updatedAt = now;

      const cardMsg = upsertLiveTaskCardMessage(draft, helpers, parentThreadId, effectiveFromBotId, fromBotName, liveCard);
      upsertTaskNeedsYouInDraft(draft, {
        taskLineId: activeTaskLine.id,
        kind: "approval",
        threadId: parentThreadId,
        botId: effectiveFromBotId,
        botName: fromBotName,
        title: liveCard.title,
        createdAt: now,
      });
      releaseLeadInDraft(draft, effectiveFromBotId);
      return { taskLineId: activeTaskLine.id, liveCard, cardMsg: structuredClone(cardMsg) };
    });

    pushMessageToP2pIfRegistered(store, parentThreadId, gated.cardMsg);

    void notifyPairedMobiles(
      {
        kind: "approval",
        threadId: parentThreadId,
        title: "任务待审批",
        body: gated.liveCard.title,
      },
      { baseDir: store.dataDir },
    ).catch(() => {});

    return {
      ok: true,
      awaitingApproval: true,
      batchId,
      taskLineId: gated.taskLineId,
      liveTaskCard: gated.liveCard,
      workers: workerDescriptors.map((d) => ({
        id: d.record.id,
        role: d.spec.role,
        engine: d.engine,
        model: d.model,
        ...(d.effortLevel ? { effortLevel: d.effortLevel } : {}),
        status: "queued" as const,
        ...(d.record.workerSessionId ? { workerSessionId: d.record.workerSessionId } : {}),
      })),
    };
  }

  // Persist to assignments.json without touching snap.bots
  const existingAssignments = readAssignments(store.dataDir);
  existingAssignments.push(...createdRecords);
  writeAssignments(store.dataDir, existingAssignments);

  // Strictly match TaskLineItem belonging to THIS Lead bot in THIS thread (prevent cross-contamination!)
  const { taskLineId, liveTaskCard, cardMsg: spawnedCardMsg } = store.mutate("workers_spawned", (draft, helpers) => {
    let activeTaskLine: TaskLineItem | undefined = input.taskLineId
      ? (draft.taskLines ?? []).find((tl) => tl.id === input.taskLineId)
      : (draft.taskLines ?? []).find(
          (tl) =>
            tl.threadId === parentThreadId &&
            tl.leadBotId === effectiveFromBotId &&
            (tl.status === "running" || tl.status === "waiting_user"),
        );

    if (!activeTaskLine) {
      activeTaskLine = {
        id: input.taskLineId || makeId("task"),
        threadId: parentThreadId,
        title: titlePreview,
        status: "running",
        leadBotId: effectiveFromBotId,
        steps: [],
        subagents: [],
        progressPct: 10,
        createdAt: now,
        completedAt: null,
        source: "live",
        updatedAt: now,
      };
      (draft.taskLines ??= []).unshift(activeTaskLine);
    }

    for (const desc of workerDescriptors) {
      const sub: WorkerSubagentRun = {
        id: desc.record.id,
        role: desc.spec.role,
        botId: desc.workerBotId,
        status: "running",
        summary: stripFileMarkdownLinks(desc.spec.task).replace(/\s+/g, " ").trim().slice(0, 140),
        startedAt: desc.record.createdAt,
        model: desc.model,
        engine: desc.engine,
        ...(desc.effortLevel ? { effortLevel: desc.effortLevel } : {}),
        isWorker: true,
        ...(desc.spec.resumeSessionId ? { workerSessionId: desc.spec.resumeSessionId } : {}),
      };
      activeTaskLine.subagents.push(sub);
    }

    const existingCard = activeTaskLine.liveTaskCard;
    const mergedWorkers =
      existingCard?.phase === "running"
        ? [...(existingCard.workers ?? []), ...workerSlots]
        : workerSlots;
    const card: LiveTaskCardPayload = {
      taskLineId: activeTaskLine.id,
      mode,
      specEnabled,
      approvalRequired: false,
      phase: "running",
      leadBotId: effectiveFromBotId,
      title: titlePreview || existingCard?.title || activeTaskLine.title,
      startedAt: existingCard?.startedAt ?? activeTaskLine.createdAt ?? now,
      updatedAt: now,
      ...(input.steps?.length ? { steps: structuredClone(input.steps) } : existingCard?.steps ? { steps: existingCard.steps } : {}),
      workers: mergedWorkers,
      ...(mode === "self_claim"
        ? {
            claimPool: {
              tasks: claimPoolTasks,
              workers: workerDescriptors.map((d) => ({
                id: d.record.id,
                role: d.spec.role,
                engine: d.engine,
                model: d.model,
                ...(d.effortLevel ? { effortLevel: d.effortLevel } : {}),
                status: "idle" as const,
              })),
            },
          }
        : {}),
    };

    activeTaskLine.title = card.title;
    activeTaskLine.status = "running";
    activeTaskLine.liveTaskCard = structuredClone(card);
    activeTaskLine.updatedAt = now;

    const cardMsg = upsertLiveTaskCardMessage(draft, helpers, parentThreadId, effectiveFromBotId, fromBotName, card);
    const totalCount = mode === "self_claim" ? claimPoolTasks.length || workerDescriptors.length : workerDescriptors.length;
    setLeadOccupiedInDraft(draft, effectiveFromBotId, 0, totalCount);

    return { taskLineId: activeTaskLine.id, liveTaskCard: card, cardMsg: structuredClone(cardMsg) };
  });

  pushMessageToP2pIfRegistered(store, parentThreadId, spawnedCardMsg);

  const shouldTriggerAsync =
    input.triggerAsync === false
      ? false
      : input.triggerAsync === true ||
        (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST);

  if (shouldTriggerAsync) {
    launchWorkersExecutionAsync(store, {
      taskLineId,
      batchId,
      mode,
      parentThreadId,
      effectiveFromBotId,
      fromBot,
      fromBotName,
      workspace,
      projectMemory,
      executionDigest,
      workerDescriptors,
      customWorkerRunner: input.customWorkerRunner,
      leadCustomRunner: input.leadCustomRunner,
      suppressLeadResume: input.suppressLeadResume,
      onBatchComplete: input.onBatchComplete,
      timeoutMs: input.timeoutMs,
    });
  }

  return {
    ok: true,
    batchId,
    taskLineId,
    liveTaskCard,
    workers: workerDescriptors.map((d) => ({
      id: d.record.id,
      role: d.spec.role,
      engine: d.engine,
      model: d.model,
      ...(d.effortLevel ? { effortLevel: d.effortLevel } : {}),
      status: d.record.status,
      ...(d.record.workerSessionId ? { workerSessionId: d.record.workerSessionId } : {}),
    })),
  };
}

export function patchLiveTaskCard(
  store: ThreePaceStore,
  taskLineId: string,
  patch: {
    title?: string;
    mode?: WorkflowExecutionMode;
    specEnabled?: boolean;
    steps?: LiveTaskCardPayload["steps"];
    workers?: LiveTaskWorkerSlot[];
    claimPool?: LiveTaskCardPayload["claimPool"];
  },
): { ok: boolean; error?: string; taskLine?: TaskLineItem; liveTaskCard?: LiveTaskCardPayload } {
  const updated = store.mutate("live_task_card_patched", (draft) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
    if (!tl) return null;
    const now = Date.now();
    if (!tl.liveTaskCard) {
      tl.liveTaskCard = {
        taskLineId: tl.id,
        mode: patch.mode ?? "parallel",
        specEnabled: Boolean(patch.specEnabled),
        approvalRequired: tl.status === "waiting_user",
        phase: tl.status === "waiting_user" ? "awaiting_approval" : "running",
        leadBotId: tl.leadBotId,
        title: tl.title,
        startedAt: tl.createdAt ?? now,
        updatedAt: now,
      };
    }
    const card = tl.liveTaskCard;
    if (typeof patch.title === "string" && patch.title.trim()) {
      card.title = patch.title.trim();
      tl.title = card.title;
    }
    if (isWorkflowExecutionMode(patch.mode)) {
      card.mode = patch.mode;
    }
    if (typeof patch.specEnabled === "boolean") {
      card.specEnabled = patch.specEnabled;
    }
    if (Array.isArray(patch.steps)) {
      card.steps = structuredClone(patch.steps);
    }
    if (Array.isArray(patch.workers)) {
      card.workers = structuredClone(patch.workers);
    }
    if (patch.claimPool && typeof patch.claimPool === "object") {
      card.claimPool = structuredClone(patch.claimPool);
    }
    card.updatedAt = now;
    tl.updatedAt = now;
    const cardMsg = syncTaskCardMessageInDraft(draft, tl.threadId, card);
    return { taskLine: structuredClone(tl), liveTaskCard: structuredClone(card), cardMsg, threadId: tl.threadId };
  });

  if (!updated) {
    return { ok: false, error: `TaskLine not found: ${taskLineId}` };
  }
  if (updated.cardMsg) {
    pushMessageToP2pIfRegistered(store, updated.threadId, updated.cardMsg);
  }
  return { ok: true, taskLine: updated.taskLine, liveTaskCard: updated.liveTaskCard };
}

export function addMidFlightTaskToTaskCard(
  store: ThreePaceStore,
  taskLineId: string,
  input: {
    title: string;
    assigneeBotId?: string;
    description?: string;
    kind?: string;
  },
): {
  ok: boolean;
  status?: number;
  error?: string;
  taskLine?: TaskLineItem;
  liveTaskCard?: LiveTaskCardPayload;
  addedStep?: {
    id: string;
    title: string;
    prompt?: string;
    status: "pending" | "running" | "done" | "blocked";
    assigneeName?: string;
  };
  threadId?: string;
  assigneeBotId?: string;
  shouldKickoff?: boolean;
} {
  const title = String(input.title ?? "").trim();
  if (!title) {
    return { ok: false, status: 400, error: "Subtask title is required" };
  }
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const kind = typeof input.kind === "string" && input.kind.trim() ? input.kind.trim() : undefined;

  const updated = store.mutate("task_card_subtask_added", (draft, helpers) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
    if (!tl) return { error: `TaskLine not found: ${taskLineId}`, status: 404 as const };
    if (tl.liveTaskCard?.phase === "cancelled") {
      return { error: "Cannot add subtask to a cancelled task card", status: 400 as const };
    }
    const now = Date.now();
    const assigneeBot =
      (input.assigneeBotId ? draft.bots.find((b) => b.id === input.assigneeBotId) : undefined) ??
      draft.bots.find((b) => b.id === tl.leadBotId) ??
      draft.bots[0];
    const assigneeName = assigneeBot?.name ?? "AI";

    if (!tl.liveTaskCard) {
      tl.liveTaskCard = {
        taskLineId: tl.id,
        mode: "solo",
        specEnabled: true,
        approvalRequired: tl.status === "waiting_user",
        phase: tl.status === "waiting_user" ? "awaiting_approval" : "running",
        leadBotId: tl.leadBotId,
        title: tl.title,
        startedAt: tl.createdAt ?? now,
        updatedAt: now,
        steps: tl.steps.map((s) => ({
          id: s.id,
          title: s.title,
          status: s.status,
          startedAt: now,
        })),
      };
    }

    const card = tl.liveTaskCard;
    const isRunning = card.phase === "running" || tl.status === "running";
    const stepId = makeId("st");
    const stepPrompt = [kind ? `[${kind}]` : "", description].filter(Boolean).join(" ").trim() || title;

    const newTaskLineStep = {
      id: stepId,
      title,
      status: "pending" as const,
      assigneeName,
    };
    tl.steps = [...(tl.steps ?? []), newTaskLineStep];

    const newCardStep = {
      id: stepId,
      title,
      prompt: stepPrompt,
      status: "pending" as const,
      startedAt: now,
    };
    card.steps = [...(card.steps ?? []), newCardStep];

    if (card.mode === "self_claim") {
      card.claimPool ??= { tasks: [], workers: [] };
      card.claimPool.tasks.push({
        id: stepId,
        title,
        prompt: stepPrompt,
        status: "pending",
      });
    } else if (Array.isArray(card.workers) && card.workers.length > 0 && assigneeBot) {
      card.workers.push({
        id: makeId("wrk"),
        role: kind || assigneeBot.title || assigneeBot.name,
        engine: assigneeBot.engine,
        model: assigneeBot.model,
        effortLevel: assigneeBot.effortLevel,
        task: stepPrompt,
        status: "pending",
      });
    }

    card.updatedAt = now;
    tl.updatedAt = now;

    const cardMsg =
      syncTaskCardMessageInDraft(draft, tl.threadId, card) ??
      upsertLiveTaskCardMessage(
        draft,
        helpers,
        tl.threadId,
        tl.leadBotId,
        draft.bots.find((b) => b.id === tl.leadBotId)?.name ?? assigneeName,
        card,
      );
    if (cardMsg) tl.cardMessageId = cardMsg.id;

    return {
      taskLine: structuredClone(tl),
      liveTaskCard: structuredClone(card),
      addedStep: { ...newTaskLineStep, prompt: stepPrompt },
      cardMsg: cardMsg ? structuredClone(cardMsg) : null,
      threadId: tl.threadId,
      assigneeBotId: assigneeBot?.id,
      shouldKickoff: isRunning && Boolean(assigneeBot && !assigneeBot.isRemoteFriendBot),
    };
  });

  if ("error" in updated) {
    return { ok: false, status: updated.status, error: updated.error };
  }
  if (updated.cardMsg) {
    pushMessageToP2pIfRegistered(store, updated.threadId, updated.cardMsg);
  }
  return {
    ok: true,
    taskLine: updated.taskLine,
    liveTaskCard: updated.liveTaskCard,
    addedStep: updated.addedStep,
    threadId: updated.threadId,
    assigneeBotId: updated.assigneeBotId,
    shouldKickoff: updated.shouldKickoff,
  };
}

export function approveLiveTaskCard(
  store: ThreePaceStore,
  taskLineId: string,
  opts?: {
    triggerAsync?: boolean;
    customWorkerRunner?: WorkerCustomRunner;
    leadCustomRunner?: LeadDeliveryCustomRunner;
  },
): {
  ok: boolean;
  error?: string;
  taskLineId?: string;
  phase?: LiveTaskCardPayload["phase"];
  liveTaskCard?: LiveTaskCardPayload;
} {
  const snap = store.getSnapshot();
  const tl = (snap.taskLines ?? []).find((t) => t.id === taskLineId);
  if (!tl || !tl.liveTaskCard) {
    return { ok: false, error: `Live task card not found: ${taskLineId}` };
  }

  // Idempotent approve guard: only transition when awaiting_approval
  if (tl.liveTaskCard.phase !== "awaiting_approval") {
    return {
      ok: true,
      taskLineId,
      phase: tl.liveTaskCard.phase,
      liveTaskCard: structuredClone(tl.liveTaskCard),
    };
  }

  const card = structuredClone(tl.liveTaskCard);
  const mode = card.mode;
  const now = Date.now();
  const leadBot = snap.bots.find((b) => b.id === card.leadBotId) ?? snap.bots[0];
  const leadBotId = leadBot?.id ?? card.leadBotId;
  const leadBotName = leadBot?.name ?? "Lead";

  const shouldTriggerAsync =
    opts?.triggerAsync === false
      ? false
      : opts?.triggerAsync === true ||
        Boolean(opts?.customWorkerRunner || opts?.leadCustomRunner) ||
        (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST);

  if (mode === "solo") {
    const soloRes = store.mutate("live_task_card_approved", (draft, helpers) => {
      const targetTl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
      if (!targetTl?.liveTaskCard || targetTl.liveTaskCard.phase !== "awaiting_approval") return null;
      targetTl.status = "running";
      targetTl.updatedAt = now;
      if (targetTl.steps?.[0] && targetTl.steps[0].status === "pending") {
        targetTl.steps[0].status = "running";
      }
      targetTl.liveTaskCard.approvalRequired = false;
      targetTl.liveTaskCard.phase = "running";
      targetTl.liveTaskCard.updatedAt = now;
      if (targetTl.liveTaskCard.steps?.[0] && targetTl.liveTaskCard.steps[0].status === "pending") {
        targetTl.liveTaskCard.steps[0].status = "running";
        targetTl.liveTaskCard.steps[0].startedAt = targetTl.liveTaskCard.steps[0].startedAt ?? now;
      }
      const cardMsg = upsertLiveTaskCardMessage(draft, helpers, targetTl.threadId, leadBotId, leadBotName, targetTl.liveTaskCard);
      removeTaskNeedsYouInDraft(draft, taskLineId);
      setLeadOccupiedInDraft(draft, leadBotId, 0, Math.max(1, targetTl.liveTaskCard.steps?.length ?? 1));
      return { card: structuredClone(targetTl.liveTaskCard), cardMsg: structuredClone(cardMsg) };
    });

    if (!soloRes) {
      const latestTl = (store.getSnapshot().taskLines ?? []).find((t) => t.id === taskLineId);
      return {
        ok: true,
        taskLineId,
        phase: latestTl?.liveTaskCard?.phase ?? "running",
        liveTaskCard: latestTl?.liveTaskCard ? structuredClone(latestTl.liveTaskCard) : undefined,
      };
    }

    pushMessageToP2pIfRegistered(store, tl.threadId, soloRes.cardMsg);

    const nextCard = soloRes.card;
    if (shouldTriggerAsync && nextCard) {
      const stepsList = (nextCard.steps ?? [])
        .map((s, idx) => `${idx + 1}. ${s.title}${s.prompt ? `：${s.prompt}` : ""}`)
        .join("\n");
      const resumePrompt = [
        `[执行方案已获用户批准开工 · ${nextCard.title}]`,
        stepsList ? `批准步骤：\n${stepsList}` : "",
        "请直接按已批准的方案独立执行并向用户交付最终结果。",
      ]
        .filter(Boolean)
        .join("\n\n");

      silentlyResumeLeadForTaskCard(store, {
        taskLineId,
        parentThreadId: tl.threadId,
        leadBotId,
        resumePrompt,
        resumePhase: "running",
        customRunner: opts?.leadCustomRunner,
      });
    }

    return {
      ok: true,
      taskLineId,
      phase: nextCard.phase,
      liveTaskCard: nextCard,
    };
  }

  // Parallel / Self-claim / Blind: transition in-place and execute workers
  const batchId = makeId("wbatch");
  const workspace = resolveThreadExecutionWorkspace(snap, tl.threadId);
  const projectMemory = buildDistilledProjectMemory(snap, tl.threadId);
  const executionDigest = buildRecentExecutionDigest(store.dataDir, tl.threadId);

  const sourceWorkers =
    mode === "self_claim" && card.claimPool?.workers?.length
      ? card.claimPool.workers.map((w) => ({
          id: w.id,
          role: w.role,
          engine: w.engine,
          model: w.model,
          effortLevel: w.effortLevel,
          task: "",
          resumeSessionId: undefined,
        }))
      : (card.workers ?? []).map((w) => ({
          id: w.id,
          role: w.role,
          engine: w.engine,
          model: w.model,
          effortLevel: w.effortLevel,
          task: w.task,
          resumeSessionId: w.workerSessionId,
        }));

  const createdRecords: WorkerAssignmentRecord[] = [];
  const workerDescriptors: Array<{
    record: WorkerAssignmentRecord;
    spec: SpawnWorkerSpec;
    engine: AiEngineId;
    model: string;
    effortLevel?: Bot["effortLevel"];
    workerBotId: string;
  }> = [];

  for (let i = 0; i < sourceWorkers.length; i += 1) {
    const sw = sourceWorkers[i]!;
    const assignmentId = sw.id || makeId("wrk");
    const workerBotId = `worker_${assignmentId}`;
    const record: WorkerAssignmentRecord = {
      id: assignmentId,
      batchId,
      parentThreadId: tl.threadId,
      targetThreadId: tl.threadId,
      fromBotId: leadBotId,
      toBotId: workerBotId,
      toBotName: sw.role,
      message: sw.task,
      status: "running",
      hopDepth: 0,
      isWorker: true,
      workerRole: sw.role,
      workerEngine: sw.engine,
      workerModel: sw.model,
      ...(sw.effortLevel ? { workerEffortLevel: sw.effortLevel } : {}),
      ...(sw.resumeSessionId ? { workerSessionId: sw.resumeSessionId } : {}),
      createdAt: now + i,
      updatedAt: now + i,
      completedAt: null,
    };
    createdRecords.push(record);
    workerDescriptors.push({
      record,
      spec: {
        role: sw.role,
        engine: sw.engine,
        model: sw.model,
        effortLevel: sw.effortLevel,
        task: sw.task,
        resumeSessionId: sw.resumeSessionId,
      },
      engine: sw.engine,
      model: sw.model,
      effortLevel: sw.effortLevel,
      workerBotId,
    });
  }

  const approveTx = store.mutate("live_task_card_approved", (draft, helpers) => {
    const targetTl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
    if (!targetTl?.liveTaskCard || targetTl.liveTaskCard.phase !== "awaiting_approval") return null;
    targetTl.status = "running";
    targetTl.updatedAt = now;
    targetTl.liveTaskCard.approvalRequired = false;
    targetTl.liveTaskCard.phase = "running";
    targetTl.liveTaskCard.updatedAt = now;

    if (targetTl.liveTaskCard.workers) {
      for (const w of targetTl.liveTaskCard.workers) {
        w.status = "running";
        w.startedAt = now;
      }
    }

    for (const desc of workerDescriptors) {
      if (!targetTl.subagents.some((s) => s.id === desc.record.id)) {
        const sub: WorkerSubagentRun = {
          id: desc.record.id,
          role: desc.spec.role,
          botId: desc.workerBotId,
          status: "running",
          summary: stripFileMarkdownLinks(desc.spec.task || desc.spec.role).replace(/\s+/g, " ").trim().slice(0, 140),
          startedAt: now,
          model: desc.model,
          engine: desc.engine,
          ...(desc.effortLevel ? { effortLevel: desc.effortLevel } : {}),
          isWorker: true,
        };
        targetTl.subagents.push(sub);
      }
    }

    const cardMsg = upsertLiveTaskCardMessage(draft, helpers, targetTl.threadId, leadBotId, leadBotName, targetTl.liveTaskCard);
    removeTaskNeedsYouInDraft(draft, taskLineId);
    const totalCount =
      mode === "self_claim"
        ? targetTl.liveTaskCard.claimPool?.tasks.length || workerDescriptors.length
        : workerDescriptors.length;
    setLeadOccupiedInDraft(draft, leadBotId, 0, totalCount);
    return { card: structuredClone(targetTl.liveTaskCard), cardMsg: structuredClone(cardMsg) };
  });

  if (!approveTx) {
    const latestTl = (store.getSnapshot().taskLines ?? []).find((t) => t.id === taskLineId);
    return {
      ok: true,
      taskLineId,
      phase: latestTl?.liveTaskCard?.phase ?? "running",
      liveTaskCard: latestTl?.liveTaskCard ? structuredClone(latestTl.liveTaskCard) : undefined,
    };
  }

  const existingAssignments = readAssignments(store.dataDir);
  existingAssignments.push(...createdRecords);
  writeAssignments(store.dataDir, existingAssignments);

  pushMessageToP2pIfRegistered(store, tl.threadId, approveTx.cardMsg);

  const nextCard = approveTx.card;
  if (shouldTriggerAsync && nextCard) {
    launchWorkersExecutionAsync(store, {
      taskLineId,
      batchId,
      mode,
      parentThreadId: tl.threadId,
      effectiveFromBotId: leadBotId,
      fromBot: leadBot,
      fromBotName: leadBotName,
      workspace,
      projectMemory,
      executionDigest,
      workerDescriptors,
      customWorkerRunner: opts?.customWorkerRunner,
      leadCustomRunner: opts?.leadCustomRunner,
    });
  }

  return {
    ok: true,
    taskLineId,
    phase: nextCard.phase,
    liveTaskCard: nextCard,
  };
}

export function cancelLiveTaskCard(
  store: ThreePaceStore,
  taskLineId: string,
): { ok: boolean; error?: string; taskLineId?: string; cancelled?: boolean } {
  abortTaskLineWorkers(taskLineId);
  stopAiRunByTaskLineId(store, taskLineId);
  const now = Date.now();
  const res = store.mutate("live_task_card_cancelled", (draft) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
    if (!tl) return null;
    removeTaskNeedsYouInDraft(draft, taskLineId);
    const workerIds = new Set<string>();
    tl.status = "failed";
    tl.completedAt = now;
    tl.updatedAt = now;
    for (const st of tl.steps) {
      if (st.status === "running" || st.status === "pending") st.status = "blocked";
    }
    for (const sub of tl.subagents) {
      workerIds.add(sub.id);
      if (sub.status === "running") sub.status = "failed";
    }
    let cancelledCardMsg: Message | null = null;
    if (tl.liveTaskCard) {
      tl.liveTaskCard.phase = "completed";
      tl.liveTaskCard.approvalRequired = false;
      tl.liveTaskCard.updatedAt = now;
      if (tl.liveTaskCard.steps) {
        for (const st of tl.liveTaskCard.steps) {
          if (st.status === "running" || st.status === "pending") {
            st.status = "blocked";
            st.completedAt = now;
          }
        }
      }
      if (tl.liveTaskCard.workers) {
        for (const w of tl.liveTaskCard.workers) {
          workerIds.add(w.id);
          if (w.status === "running" || w.status === "pending") {
            w.status = "failed";
            w.completedAt = now;
            w.summary = w.summary || "已取消";
          }
        }
      }
      if (tl.liveTaskCard.claimPool) {
        for (const w of tl.liveTaskCard.claimPool.workers) {
          workerIds.add(w.id);
          w.status = "done";
        }
        for (const t of tl.liveTaskCard.claimPool.tasks) {
          if (t.status === "pending" || t.status === "claimed") {
            t.status = "failed";
            t.completedAt = now;
            t.summary = t.summary || "已取消";
          }
        }
      }
      cancelledCardMsg = syncTaskCardMessageInDraft(draft, tl.threadId, tl.liveTaskCard);
    }
    removeLiveTaskCardMessageInDraft(draft, tl.threadId, taskLineId);
    const leadHasOtherActiveTask = (draft.taskLines ?? []).some(
      (other) =>
        other.id !== taskLineId &&
        other.leadBotId === tl.leadBotId &&
        other.status === "running",
    );
    if (!leadHasOtherActiveTask) {
      releaseLeadInDraft(draft, tl.leadBotId);
    }
    return { taskLineId: tl.id, threadId: tl.threadId, workerIds: Array.from(workerIds), cancelledCardMsg };
  });

  if (!res) {
    return { ok: false, error: `TaskLine not found: ${taskLineId}` };
  }
  markWorkerAssignmentsCancelledInDisk(store.dataDir, new Set(res.workerIds), now);
  if (res.cancelledCardMsg) {
    pushMessageToP2pIfRegistered(store, res.threadId, res.cancelledCardMsg);
  }
  return { ok: true, taskLineId: res.taskLineId, cancelled: true };
}

export function adoptBlindContender(
  store: ThreePaceStore,
  taskLineId: string,
  workerId: string,
): { ok: boolean; error?: string; taskLineId?: string; winnerWorkerId?: string; message?: Message } {
  const cleanWorkerId = workerId.trim();
  if (!cleanWorkerId) {
    return { ok: false, error: "workerId 不能为空" };
  }

  const now = Date.now();
  const res = store.mutate("blind_contender_adopted", (draft, helpers) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
    if (!tl) return null;
    const msgs = draft.messagesByThread[tl.threadId] ?? [];
    const blindMsg = [...msgs].reverse().find((m) => m.blindResult?.rankings?.some((r) => r.workerId === cleanWorkerId));
    const blindResult = tl.liveTaskCard?.blindResult ?? blindMsg?.blindResult;
    const matched = blindResult?.rankings?.find((r) => r.workerId === cleanWorkerId);
    if (!matched) {
      return { notFoundContender: true as const };
    }

    if (tl.liveTaskCard?.blindResult) {
      tl.liveTaskCard.blindResult.winnerWorkerId = cleanWorkerId;
      tl.liveTaskCard.updatedAt = now;
    }
    if (blindMsg?.blindResult) {
      blindMsg.blindResult.winnerWorkerId = cleanWorkerId;
    }
    removeTaskNeedsYouInDraft(draft, taskLineId);

    const leadBot = draft.bots.find((b) => b.id === tl.leadBotId) ?? draft.bots[0];
    const adoptionText = `已采用盲评方案：**${matched.role}** (${matched.model})${matched.output ? `\n\n${matched.output.slice(0, 2000)}` : ""}`;
    const confirmMsg: Message = {
      id: makeId("msg"),
      threadId: tl.threadId,
      role: "bot",
      senderBotId: leadBot?.id ?? tl.leadBotId,
      senderName: leadBot?.name ?? "Lead",
      kind: "text",
      text: adoptionText,
      createdAt: now,
    };
    (draft.messagesByThread[tl.threadId] ??= []).push(confirmMsg);
    const thread = draft.threads.find((t) => t.id === tl.threadId);
    if (thread) {
      thread.lastMessagePreview = adoptionText.slice(0, 120);
      thread.lastMessageAt = now;
    }
    helpers.emitMessage(confirmMsg);
    return {
      notFoundContender: false as const,
      threadId: tl.threadId,
      message: confirmMsg,
      updatedBlindMsg: blindMsg ? structuredClone(blindMsg) : null,
    };
  });

  if (!res) {
    return { ok: false, error: `TaskLine not found: ${taskLineId}` };
  }
  if (res.notFoundContender) {
    return { ok: false, error: `Blind contender not found: ${cleanWorkerId}` };
  }
  if (res.updatedBlindMsg) {
    pushMessageToP2pIfRegistered(store, res.threadId, res.updatedBlindMsg);
  }
  pushMessageToP2pIfRegistered(store, res.threadId, res.message);
  return {
    ok: true,
    taskLineId,
    winnerWorkerId: cleanWorkerId,
    message: res.message,
  };
}

export function saveBlindReferenceToModelLab(
  store: ThreePaceStore,
  taskLineId: string,
): {
  ok: boolean;
  error?: string;
  taskLineId?: string;
  labRunId?: string;
  savedAsReference?: boolean;
  alreadySaved?: boolean;
} {
  const snap = store.getSnapshot();
  const tl = (snap.taskLines ?? []).find((t) => t.id === taskLineId);
  if (!tl) {
    return { ok: false, error: `TaskLine not found: ${taskLineId}` };
  }

  const msgs = snap.messagesByThread[tl.threadId] ?? [];
  const tlWorkerIds = new Set((tl.liveTaskCard?.workers ?? []).map((w) => w.id));
  const matchedMsg = [...msgs].reverse().find((m) => {
    if (!m.blindResult?.rankings?.length) return false;
    if (tlWorkerIds.size === 0) return true;
    return m.blindResult.rankings.some((r) => tlWorkerIds.has(r.workerId));
  });
  const blindResult = tl.liveTaskCard?.blindResult ?? matchedMsg?.blindResult;
  if (!blindResult || !blindResult.rankings?.length) {
    return { ok: false, error: "该任务没有可保存的盲评结果" };
  }

  if (blindResult.savedAsReference && blindResult.labRunId) {
    return {
      ok: true,
      taskLineId,
      labRunId: blindResult.labRunId,
      savedAsReference: true,
      alreadySaved: true,
    };
  }

  const labRunId = makeId("lab");
  const promptForLab = tl.liveTaskCard?.workers?.[0]?.task || tl.title;
  const workerSlotsById = new Map((tl.liveTaskCard?.workers ?? []).map((w) => [w.id, w]));
  const arenaResults: ModelLabArenaResultItem[] = blindResult.rankings.map((r) => {
    const slot = workerSlotsById.get(r.workerId);
    const engine = slot?.engine ?? inferEngineFromModel(r.model);
    const output = r.output ?? "";
    const inTok = estimateTokenCount(promptForLab);
    const outTok = estimateTokenCount(output);
    return {
      id: r.workerId,
      engine,
      model: r.model,
      label: `${r.role} (${r.model})`,
      skillNames: [],
      rhythmName: null,
      output,
      durationMs: r.durationMs ?? 0,
      charCount: output.length,
      inputTokens: inTok,
      outputTokens: outTok,
      totalTokens: inTok + outTok,
      estimatedCostUsd: Number(((inTok + outTok) * 0.000005).toFixed(6)),
      metricsEstimated: true,
      ok: slot ? slot.status !== "failed" : true,
    };
  });

  const record: ModelLabArenaRunRecord = {
    id: labRunId,
    createdAt: Date.now(),
    prompt: promptForLab,
    results: arenaResults,
  };
  saveModelLabRun(store.dataDir, record);

  const now = Date.now();
  const updatedBlindMsg = store.mutate("blind_reference_saved", (draft) => {
    const targetTl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
    if (targetTl?.liveTaskCard?.blindResult) {
      targetTl.liveTaskCard.blindResult.labRunId = labRunId;
      targetTl.liveTaskCard.blindResult.savedAsReference = true;
      targetTl.liveTaskCard.updatedAt = now;
    }
    const threadMsgs = draft.messagesByThread[tl.threadId] ?? [];
    const targetMsg = matchedMsg
      ? threadMsgs.find((m) => m.id === matchedMsg.id)
      : [...threadMsgs].reverse().find((m) => m.blindResult?.rankings?.length);
    if (targetMsg?.blindResult) {
      targetMsg.blindResult.labRunId = labRunId;
      targetMsg.blindResult.savedAsReference = true;
      return structuredClone(targetMsg);
    }
    return null;
  });

  if (updatedBlindMsg) {
    pushMessageToP2pIfRegistered(store, tl.threadId, updatedBlindMsg);
  }

  return {
    ok: true,
    taskLineId,
    labRunId,
    savedAsReference: true,
  };
}

export function stopTaskLineById(
  store: ThreePaceStore,
  taskLineId: string,
): { ok: boolean; error?: string; taskLineId?: string; stopped?: boolean } {
  const preSnap = store.getSnapshot();
  const remoteMsgId = taskLineId.startsWith("remote_tl_") ? taskLineId.slice("remote_tl_".length) : null;
  const exists = (preSnap.taskLines ?? []).find(
    (t) =>
      t.id === taskLineId ||
      t.liveTaskCard?.taskLineId === taskLineId ||
      (remoteMsgId !== null && t.cardMessageId === remoteMsgId),
  );
  if (exists && exists.id !== taskLineId) {
    return stopTaskLineById(store, exists.id);
  }
  if (!exists) {
    let matchedThreadId: string | null = null;
    let matchedMsgId: string | null = null;
    let matchedBotId: string | undefined;
    for (const [tid, msgs] of Object.entries(preSnap.messagesByThread ?? {})) {
      const found = (msgs ?? []).find(
        (m) => m.liveTaskCard?.taskLineId === taskLineId || m.id === taskLineId,
      );
      if (found) {
        matchedThreadId = tid;
        matchedMsgId = found.id;
        matchedBotId = found.liveTaskCard?.leadBotId || found.senderBotId || undefined;
        break;
      }
    }
    if (!matchedThreadId || !matchedMsgId) {
      return { ok: false, error: `TaskLine not found: ${taskLineId}` };
    }
    abortTaskLineWorkers(taskLineId);
    stopThreadAiRun(store, matchedThreadId, matchedBotId);
    const now = Date.now();
    let updatedCardMsg: Message | null = null;
    store.mutate("task_line_message_stopped", (draft, helpers) => {
      const list = draft.messagesByThread[matchedThreadId!] ?? [];
      const msg = list.find((m) => m.id === matchedMsgId);
      if (!msg) return;
      (msg as Message & { streaming?: boolean }).streaming = false;
      if (msg.liveTaskCard) {
        msg.liveTaskCard = {
          ...msg.liveTaskCard,
          phase: "cancelled",
          updatedAt: now,
          steps: (msg.liveTaskCard.steps ?? []).map((s) =>
            s.status === "running"
              ? { ...s, status: "failed" as const, completedAt: s.completedAt ?? now }
              : s,
          ),
        };
      }
      helpers.emitMessage(msg);
      updatedCardMsg = structuredClone(msg);
    });
    if (updatedCardMsg) {
      pushMessageToP2pIfRegistered(store, matchedThreadId, updatedCardMsg);
    }
    return { ok: true, taskLineId, stopped: true };
  }

  abortTaskLineWorkers(taskLineId);
  stopAiRunByTaskLineId(store, taskLineId);

  const now = Date.now();
  const stopMeta = store.mutate("task_line_stopped", (draft) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
    if (!tl) return null;
    removeTaskNeedsYouInDraft(draft, taskLineId);
    const workerIds = new Set<string>();
    tl.status = "failed";
    tl.completedAt = now;
    tl.updatedAt = now;
    for (const st of tl.steps) {
      if (st.status === "running") st.status = "blocked";
    }
    for (const sub of tl.subagents) {
      workerIds.add(sub.id);
      if (sub.status === "running") sub.status = "failed";
    }
    let stoppedCardMsg: Message | null = null;
    if (tl.liveTaskCard) {
      tl.liveTaskCard.phase = "completed";
      tl.liveTaskCard.approvalRequired = false;
      tl.liveTaskCard.updatedAt = now;
      if (tl.liveTaskCard.workers) {
        for (const w of tl.liveTaskCard.workers) {
          workerIds.add(w.id);
          if (w.status === "running" || w.status === "pending") {
            w.status = "failed";
            w.completedAt = now;
          }
        }
      }
      if (tl.liveTaskCard.claimPool) {
        for (const w of tl.liveTaskCard.claimPool.workers) {
          workerIds.add(w.id);
          w.status = "done";
        }
      }
      stoppedCardMsg = syncTaskCardMessageInDraft(draft, tl.threadId, tl.liveTaskCard);
    }
    removeLiveTaskCardMessageInDraft(draft, tl.threadId, taskLineId);
    const leadHasOtherActiveTask = (draft.taskLines ?? []).some(
      (other) =>
        other.id !== taskLineId &&
        other.leadBotId === tl.leadBotId &&
        other.status === "running",
    );
    if (!leadHasOtherActiveTask) {
      releaseLeadInDraft(draft, tl.leadBotId);
    }
    return { threadId: tl.threadId, workerIds: Array.from(workerIds), stoppedCardMsg };
  });

  if (stopMeta) {
    markWorkerAssignmentsCancelledInDisk(store.dataDir, new Set(stopMeta.workerIds), now);
    if (stopMeta.stoppedCardMsg) {
      pushMessageToP2pIfRegistered(store, stopMeta.threadId, stopMeta.stoppedCardMsg);
    }
  }

  return { ok: true, taskLineId, stopped: true };
}

export function findActiveLiveTaskCardForThread(
  snap: AppBootstrapSnapshot,
  threadId: string,
): TaskLineItem | undefined {
  return (snap.taskLines ?? []).find(
    (tl) =>
      tl.threadId === threadId &&
      tl.status === "running" &&
      Boolean(tl.liveTaskCard) &&
      (tl.liveTaskCard!.phase === "running" || tl.liveTaskCard!.phase === "dispatching"),
  );
}

export function buildActiveLiveTaskCardSummary(tl: TaskLineItem): string {
  const card = tl.liveTaskCard;
  if (!card) return `任务「${tl.title}」正在执行中。`;
  const lines: string[] = [
    `[当前活跃任务卡 · taskLineId=${card.taskLineId} · mode=${card.mode} · phase=${card.phase}]`,
    `标题：${card.title}`,
  ];
  if (card.workers?.length) {
    lines.push(
      "执行代理状态：" +
        card.workers.map((w) => `${w.role}(${w.model}:${w.status})`).join("、"),
    );
  }
  if (card.claimPool?.tasks?.length) {
    const done = card.claimPool.tasks.filter((t) => t.status === "done").length;
    lines.push(`自领任务池进度：${done}/${card.claimPool.tasks.length}`);
  }
  return lines.join("\n");
}

export function recordMidFlightSteeringNote(
  snap: AppBootstrapSnapshot,
  taskLineId: string,
  note: string,
): void {
  const tl = (snap.taskLines ?? []).find((t) => t.id === taskLineId);
  if (!tl?.liveTaskCard) return;
  const now = Date.now();
  const cleanNote = note.trim();
  if (!cleanNote) return;
  const steps = (tl.liveTaskCard.steps ??= []);
  steps.push({
    id: makeId("st"),
    title: `中途指令：${cleanNote.slice(0, 60)}`,
    prompt: cleanNote,
    status: "pending",
    startedAt: now,
  });
  tl.liveTaskCard.updatedAt = now;
  tl.updatedAt = now;
  syncTaskCardMessageInDraft(snap, tl.threadId, tl.liveTaskCard);
}
