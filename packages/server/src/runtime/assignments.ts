import fs from "node:fs";
import path from "node:path";
import type {
  AiEngineId,
  AppBootstrapSnapshot,
  AssignmentItem,
  AssignmentStatus,
  Bot,
  Message,
  SubagentRun,
  TaskLineItem,
} from "@3pace/shared";
import { resolveThreadExecutionWorkspace, runSinglePrompt, startThreadAiRun } from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";

export interface WorkerAssignmentRecord extends AssignmentItem {
  isWorker?: boolean;
  workerRole?: string;
  workerEngine?: AiEngineId;
  workerModel?: string;
  workerSessionId?: string;
}

export interface WorkerSubagentRun extends SubagentRun {
  model?: string;
  engine?: AiEngineId;
  workerSessionId?: string;
  isWorker?: boolean;
}

export const ASSIGNMENTS_FILENAME = "assignments.json";
export const MAX_ASSIGNMENT_HOPS = 4;
const MAX_PERSISTED_ASSIGNMENTS = 500;

export type AssignmentTurnScheduler = (
  store: ThreePaceStore,
  params: {
    threadId: string;
    bot: Bot;
    userMsg: Message;
    promptText: string;
    isGroup: boolean;
    onTurnComplete?: (info: { threadId: string; bot: Bot; finalText: string; aborted: boolean }) => void;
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
    allowConcurrentInThread: true,
    onTurnComplete: params.onTurnComplete
      ? (info) =>
          params.onTurnComplete?.({
            threadId: info.threadId,
            bot: info.bot,
            finalText: info.finalText,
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
  triggerAsync?: boolean;
}

export interface AssignmentReceipt {
  id: string;
  toBotId: string;
  toBotName: string;
  targetThreadId: string;
  status: AssignmentStatus;
}

export interface CreateAssignmentsResult {
  ok: boolean;
  error?: string;
  batchId?: string;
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

  if (shouldTriggerAsync) {
    setImmediate(() => {
      for (const trig of deferredTriggers) {
        const promptText = `[来自 ${fromBotName} 的协同派单 (assignmentId=${trig.assignment.id})]\n请直接完成以下任务并给出清晰、可汇总的结果结论；完成后系统会自动将你的结果回传给 ${fromBotName}。\n\n[任务内容]\n${cleanMessage}`;
        try {
          dispatchTurn(store, {
            threadId: trig.assignment.targetThreadId,
            bot: trig.bot,
            userMsg: trig.handoffMsg,
            promptText,
            isGroup: trig.isGroup,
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
    receipts: createdItems.map((a) => ({
      id: a.id,
      toBotId: a.toBotId,
      toBotName: a.toBotName,
      targetThreadId: a.targetThreadId,
      status: a.status,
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
      store.mutate("assignment_callback_recorded", (draft, helpers) => {
        (draft.messagesByThread[sample.parentThreadId] ??= []).push(callbackMsg);
        helpers.emitMessage(callbackMsg);
      });
      resumedLead = true;
      setImmediate(() => {
        try {
          dispatchTurn(store, {
            threadId: sample.parentThreadId,
            bot: structuredClone(leadBot),
            userMsg: callbackMsg,
            promptText: resumePrompt,
            isGroup,
          });
        } catch {
          // ignore lead resume failure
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
  task: string;
  resumeSessionId?: string;
}

export interface SpawnWorkersInput {
  parentThreadId: string;
  fromBotId: string;
  workers: SpawnWorkerSpec[];
  hopDepth?: number;
  triggerAsync?: boolean;
}

export interface SpawnWorkerReceipt {
  id: string;
  role: string;
  engine: AiEngineId;
  model: string;
  status: AssignmentStatus;
  workerSessionId?: string;
}

export interface SpawnWorkersResult {
  ok: boolean;
  error?: string;
  batchId?: string;
  taskLineId?: string;
  workers: SpawnWorkerReceipt[];
}

const MAX_SPAWN_WORKERS_PER_BATCH = 12;
const WORKER_TIMEOUT_MS = 10 * 60_000;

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
    return `- ${role} [${status}]: ${(a.resultSummary ?? "").replace(/\s+/g, " ").trim().slice(0, 220)}`;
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

  const rawWorkers = Array.isArray(input.workers) ? input.workers : [];
  const validSpecs = rawWorkers
    .filter((w): w is SpawnWorkerSpec => Boolean(w && typeof w === "object"))
    .map((w) => ({
      role: String(w.role ?? "").trim(),
      engine: w.engine ? (String(w.engine).trim() as AiEngineId) : undefined,
      model: typeof w.model === "string" && w.model.trim() ? w.model.trim() : undefined,
      task: String(w.task ?? "").trim(),
      resumeSessionId:
        typeof w.resumeSessionId === "string" && w.resumeSessionId.trim()
          ? w.resumeSessionId.trim()
          : undefined,
    }))
    .filter((w) => w.role.length > 0 && w.task.length > 0)
    .slice(0, MAX_SPAWN_WORKERS_PER_BATCH);

  if (validSpecs.length === 0) {
    return {
      ok: false,
      error: "请至少提供一个包含 role 和 task 的临时执行代理 (workers)",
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
    workerBotId: string;
  }> = [];

  for (let i = 0; i < validSpecs.length; i += 1) {
    const spec = validSpecs[i]!;
    const fallbackEngine: AiEngineId = fromBot?.engine ?? "claude";
    const engine: AiEngineId = spec.engine || inferEngineFromModel(spec.model, fallbackEngine);
    const model = spec.model || (engine === fromBot?.engine ? fromBot.model : "") || fromBot?.model || "claude-sonnet-4-6";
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
      status: "running",
      hopDepth,
      isWorker: true,
      workerRole: spec.role,
      workerEngine: engine,
      workerModel: model,
      ...(spec.resumeSessionId ? { workerSessionId: spec.resumeSessionId } : {}),
      createdAt: now + i,
      updatedAt: now + i,
      completedAt: null,
    };
    createdRecords.push(record);
    workerDescriptors.push({ record, spec, engine, model, workerBotId });
  }

  // Persist to assignments.json without touching snap.bots
  const existingAssignments = readAssignments(store.dataDir);
  existingAssignments.push(...createdRecords);
  writeAssignments(store.dataDir, existingAssignments);

  // Attach live SubagentRun entries on the parent thread's active TaskLineItem (creating one if needed)
  const taskLineId = store.mutate("workers_spawned", (draft) => {
    let activeTaskLine: TaskLineItem | undefined = (draft.taskLines ?? []).find(
      (tl) => tl.threadId === parentThreadId && (tl.status === "running" || tl.status === "waiting_user"),
    );
    if (!activeTaskLine) {
      const titlePreview =
        validSpecs.length === 1
          ? `${validSpecs[0]!.role}：${validSpecs[0]!.task.slice(0, 48)}`
          : `并行委派 ${validSpecs.length} 名临时执行代理`;
      activeTaskLine = {
        id: makeId("task"),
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
        summary: desc.spec.task.replace(/\s+/g, " ").trim().slice(0, 140),
        startedAt: desc.record.createdAt,
        model: desc.model,
        engine: desc.engine,
        isWorker: true,
        ...(desc.spec.resumeSessionId ? { workerSessionId: desc.spec.resumeSessionId } : {}),
      };
      activeTaskLine.subagents.push(sub);
    }
    activeTaskLine.status = "running";
    activeTaskLine.updatedAt = now;
    return activeTaskLine.id;
  });

  const shouldTriggerAsync =
    input.triggerAsync === true ||
    (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST);

  if (shouldTriggerAsync) {
    setImmediate(() => {
      void (async () => {
        const settledOutcomes = await Promise.all(
          workerDescriptors.map(async (desc) => {
            const systemParts: string[] = [
              `You are an ephemeral specialist worker (${desc.spec.role}) spawned by ${fromBotName}.`,
              "Complete the assigned task directly, concisely, and accurately. Return a structured summary of changes, findings, and verification results.",
            ];
            if (projectMemory) {
              systemParts.push(projectMemory);
            }
            if (executionDigest) {
              systemParts.push(executionDigest);
            }
            const leanSystemContext = systemParts.join("\n\n");
            const workerTaskPrompt = `[Working Directory]\n${workspace.cwd}\n\n[Assigned Task]\n${desc.spec.task}`;

            const tempWorkerBot: Bot = {
              id: desc.workerBotId,
              name: desc.spec.role,
              title: "Ephemeral Worker",
              ownerId: fromBot?.ownerId ?? snap.me.id,
              ownerName: fromBot?.ownerName ?? snap.me.name ?? "User",
              ownerDeviceName: fromBot?.ownerDeviceName ?? snap.me.deviceName ?? "Mac",
              engine: desc.engine,
              model: desc.model,
              accountProfileId: fromBot?.engine === desc.engine ? (fromBot.accountProfileId ?? null) : null,
              memoryGeneral: "",
              memoryOwnerPrivate: "",
              systemPrompt: systemParts[0]!,
              callPolicy: fromBot?.callPolicy
                ? { ...fromBot.callPolicy }
                : {
                    allowedCallers: ["*"],
                    allowChatAndRead: true,
                    allowDocAndSheetWrite: true,
                    allowShellExecution: true,
                    allowMiniAppWrite: true,
                    allowBrowserControl: false,
                    allowOsControl: false,
                    exposeOwnerPrivateMemoryInGroups: false,
                  },
              skillIds: [],
              busy: false,
              currentActivity: null,
              dmThreadId: parentThreadId,
              createdAt: desc.record.createdAt,
            };

            let capturedSessionId = desc.spec.resumeSessionId;
            const handleSessionId = (sid: string) => {
              const cleanSid = sid.trim();
              if (!cleanSid) return;
              capturedSessionId = cleanSid;
              updateWorkerRecordInDisk(store.dataDir, desc.record.id, { workerSessionId: cleanSid });
              store.mutate("worker_session_updated", (draft) => {
                const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
                const sub = tl?.subagents.find((s) => s.id === desc.record.id) as WorkerSubagentRun | undefined;
                if (sub) {
                  sub.workerSessionId = cleanSid;
                }
              });
            };

            const runHandle = { controller: new AbortController() };
            let timer: ReturnType<typeof setTimeout> | null = null;
            try {
              const timeoutPromise = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                  runHandle.controller.abort();
                  reject(new Error(`Worker timed out after ${WORKER_TIMEOUT_MS}ms`));
                }, WORKER_TIMEOUT_MS);
                timer.unref?.();
              });
              timeoutPromise.catch(() => {});

              const workPromise = runSinglePrompt(store, {
                bot: tempWorkerBot,
                systemContext: leanSystemContext,
                userPrompt: workerTaskPrompt,
                cwd: workspace.cwd,
                addDirs: workspace.addDirs,
                disableCollabMcp: true,
                resumeSessionId: desc.spec.resumeSessionId,
                onSessionId: handleSessionId,
                run: runHandle,
              });
              workPromise.catch(() => {});

              const rawOut = (await Promise.race([workPromise, timeoutPromise])).trim();
              const summary = (rawOut || "（已完成，无文本输出）").slice(0, 1200);
              const doneAt = Date.now();

              updateWorkerRecordInDisk(store.dataDir, desc.record.id, {
                status: "done",
                resultSummary: summary,
                ...(capturedSessionId ? { workerSessionId: capturedSessionId } : {}),
                completedAt: doneAt,
              });

              store.mutate("worker_settled", (draft) => {
                const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
                if (!tl) return;
                const sub = tl.subagents.find((s) => s.id === desc.record.id) as WorkerSubagentRun | undefined;
                if (sub) {
                  sub.status = "done";
                  sub.summary = summary.replace(/\s+/g, " ").slice(0, 180);
                  if (capturedSessionId) sub.workerSessionId = capturedSessionId;
                }
                const totalSub = tl.subagents.length;
                const settledSub = tl.subagents.filter((s) => s.status !== "running").length;
                if (totalSub > 0 && tl.steps.length === 0) {
                  tl.progressPct = Math.round((settledSub / totalSub) * 100);
                }
                tl.updatedAt = doneAt;
              });

              return {
                id: desc.record.id,
                role: desc.spec.role,
                model: desc.model,
                status: "done" as const,
                summary,
                workerSessionId: capturedSessionId,
              };
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              const failedAt = Date.now();

              updateWorkerRecordInDisk(store.dataDir, desc.record.id, {
                status: "failed",
                resultSummary: errMsg.slice(0, 1200),
                ...(capturedSessionId ? { workerSessionId: capturedSessionId } : {}),
                completedAt: failedAt,
              });

              store.mutate("worker_settled", (draft) => {
                const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
                if (!tl) return;
                const sub = tl.subagents.find((s) => s.id === desc.record.id) as WorkerSubagentRun | undefined;
                if (sub) {
                  sub.status = "failed";
                  sub.summary = `执行失败：${errMsg.slice(0, 160)}`;
                  if (capturedSessionId) sub.workerSessionId = capturedSessionId;
                }
                tl.updatedAt = failedAt;
              });

              return {
                id: desc.record.id,
                role: desc.spec.role,
                model: desc.model,
                status: "failed" as const,
                summary: errMsg,
                workerSessionId: capturedSessionId,
              };
            } finally {
              if (timer) clearTimeout(timer);
            }
          }),
        );

        const finishedAt = Date.now();
        const digestLines = settledOutcomes.map((o) => {
          const label = o.status === "done" ? "已完成" : "执行失败";
          const sidTag = o.workerSessionId ? ` [session=${o.workerSessionId}]` : "";
          return `- ${o.role} (${o.model} · ${label})${sidTag}：${o.summary.slice(0, 420)}`;
        });
        const digestText = `[临时执行代理汇总 · ${settledOutcomes.length} 项]\n${digestLines.join("\n")}`;

        // Update TaskLine completion if all steps and subagents are settled
        let callbackMsg: Message | null = null;
        store.mutate("workers_batch_settled", (draft, helpers) => {
          const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
          if (tl) {
            const anyRunning =
              tl.subagents.some((s) => s.status === "running") ||
              tl.steps.some((s) => s.status === "running" || s.status === "pending");
            if (!anyRunning) {
              const allFailed =
                tl.subagents.length > 0 && tl.subagents.every((s) => s.status === "failed");
              tl.status = allFailed ? "failed" : "done";
              tl.progressPct = 100;
              tl.completedAt = finishedAt;
            }
            tl.updatedAt = finishedAt;
          }

          callbackMsg = {
            id: makeId("msg"),
            threadId: parentThreadId,
            role: "system",
            kind: "text",
            text: digestText,
            createdAt: finishedAt,
          };
          (draft.messagesByThread[parentThreadId] ??= []).push(callbackMsg);
          helpers.emitMessage(callbackMsg);
        });

        // Auto-resume fromBotId in parentThreadId with all workers' outputs
        const latestSnap = store.getSnapshot();
        const leadBot = latestSnap.bots.find((b) => b.id === effectiveFromBotId);
        if (leadBot && callbackMsg) {
          const parentThread = latestSnap.threads.find((t) => t.id === parentThreadId);
          const isGroup = parentThread?.kind === "group";
          const resumePrompt = [
            `[临时执行代理回执 · 批次 ${batchId} 已全部结束]`,
            ...digestLines,
            "请基于以上临时执行代理的交付结果进行汇总回复给用户或推进下一步；如需某代理返工，可调用 `spawn_workers` 并传入其 `resumeSessionId` 复用原会话。",
          ].join("\n");
          try {
            dispatchTurn(store, {
              threadId: parentThreadId,
              bot: structuredClone(leadBot),
              userMsg: callbackMsg,
              promptText: resumePrompt,
              isGroup,
            });
          } catch {
            // ignore resume dispatch errors
          }
        }
      })();
    });
  }

  return {
    ok: true,
    batchId,
    taskLineId,
    workers: workerDescriptors.map((d) => ({
      id: d.record.id,
      role: d.spec.role,
      engine: d.engine,
      model: d.model,
      status: d.record.status,
      ...(d.record.workerSessionId ? { workerSessionId: d.record.workerSessionId } : {}),
    })),
  };
}
