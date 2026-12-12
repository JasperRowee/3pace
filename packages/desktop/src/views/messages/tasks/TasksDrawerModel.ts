export type DrawerSection = "running" | "completed";
export type NeedsYouKind = "approval" | "login_otp" | "blind_pick" | "paused_loop";
export type StepStatus = "done" | "running" | "pending" | "failed";

export interface DrawerStep {
  id: string;
  title: string;
  status: StepStatus;
  assigneeName?: string;
  botId?: string;
  model?: string;
  parallelGroup?: string;
  startedAt?: number;
  completedAt?: number;
  toolLines?: string[];
}

export interface DrawerFile {
  id: string;
  name: string;
  kind?: string;
  path?: string;
  localPath?: string;
  url?: string;
  mimeType?: string;
  sizeBytes?: number;
  artifactId?: string;
  docId?: string;
}

export interface DrawerTask {
  id: string;
  runId?: string;
  msgId?: string;
  threadId: string;
  title: string;
  leadBotId?: string;
  workers: { botId?: string; model?: string; role?: string; status: StepStatus }[];
  steps: DrawerStep[];
  startedAt: number;
  endedAt?: number;
  fileCount: number;
  files: DrawerFile[];
  status: "running" | "paused" | "awaiting_human" | "done" | "failed" | "cancelled";
  error?: string;
  toolLines?: string[];
  needsYou?: {
    kind: NeedsYouKind;
    cardId?: string;
    taskLineId?: string;
    msgId?: string;
    summary?: string;
    botId?: string;
    botName?: string;
  };
}

export interface DrawerModel {
  running: DrawerTask[];
  completed: DrawerTask[];
  counts: { running: number; runningAllThreads: number };
  headerSignal: "running" | "idle";
}

export interface FocusState {
  target: string;
  nonce: number;
}

export function classifyTask(t: DrawerTask): DrawerSection {
  if (t.status === "done" || t.status === "failed" || t.status === "cancelled") {
    return "completed";
  }
  return "running";
}

export function buildDrawerModel(input: {
  tasks: DrawerTask[];
  scope: "thread" | "all";
  threadId?: string | null;
}): DrawerModel {
  const allTasks = Array.isArray(input.tasks) ? input.tasks : [];

  let runningAllThreads = 0;
  for (const t of allTasks) {
    if (classifyTask(t) === "running") {
      runningAllThreads += 1;
    }
  }

  const scoped =
    input.scope === "thread" && input.threadId
      ? allTasks.filter((t) => t.threadId === input.threadId)
      : allTasks;

  const running: DrawerTask[] = [];
  const completed: DrawerTask[] = [];

  for (const task of scoped) {
    const section = classifyTask(task);
    if (section === "running") {
      running.push(task);
    } else {
      completed.push(task);
    }
  }

  running.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  completed.sort((a, b) => {
    const aFailed = a.status === "failed" ? 1 : 0;
    const bFailed = b.status === "failed" ? 1 : 0;
    if (aFailed !== bFailed) return bFailed - aFailed;
    const aTime = a.endedAt ?? a.startedAt ?? 0;
    const bTime = b.endedAt ?? b.startedAt ?? 0;
    return bTime - aTime;
  });

  const counts = {
    running: running.length,
    runningAllThreads,
  };

  const headerSignal: DrawerModel["headerSignal"] = counts.running > 0 ? "running" : "idle";

  return {
    running,
    completed,
    counts,
    headerSignal,
  };
}

export function matchesFocusTarget(t: DrawerTask, target: string): boolean {
  const trimmed = typeof target === "string" ? target.trim() : "";
  if (!trimmed) return false;
  if (t.id === trimmed) return true;
  if (t.runId && t.runId === trimmed) return true;
  if (t.msgId && t.msgId === trimmed) return true;
  if (t.runId && trimmed === `msg_wfcard_${t.runId}`) return true;
  if (t.id && trimmed === `msg_wfcard_${t.id}`) return true;
  if (t.msgId && t.msgId === `msg_wfcard_${trimmed}`) return true;
  if (t.needsYou?.msgId && t.needsYou.msgId === trimmed) return true;
  if (t.needsYou?.cardId && t.needsYou.cardId === trimmed) return true;
  if (t.needsYou?.taskLineId && t.needsYou.taskLineId === trimmed) return true;
  return false;
}

export function nextFocusState(
  prev: FocusState | null,
  target: string,
  now: number,
): FocusState {
  const trimmed = target.trim();
  const safeNow = Number.isFinite(now) ? Math.floor(now) : 1;
  const nonce = prev ? Math.max(safeNow, prev.nonce + 1) : Math.max(1, safeNow);
  return { target: trimmed, nonce };
}

export function formatDurationCompact(ms: number): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSec = Math.floor(safeMs / 1000);
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) {
    return `${totalMin}m${String(sec).padStart(2, "0")}s`;
  }
  const hours = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return `${hours}h${String(min).padStart(2, "0")}m`;
}

export function formatCompletedSummary(t: DrawerTask): string {
  const parts: string[] = [t.title?.trim() || "未命名任务"];
  const stepCount = Array.isArray(t.steps) ? t.steps.length : 0;
  if (stepCount > 0) {
    parts.push(`${stepCount} 步`);
  }
  if (
    typeof t.endedAt === "number" &&
    Number.isFinite(t.endedAt) &&
    typeof t.startedAt === "number" &&
    Number.isFinite(t.startedAt) &&
    t.endedAt >= t.startedAt
  ) {
    parts.push(formatDurationCompact(t.endedAt - t.startedAt));
  }
  const fileCount = Math.max(
    typeof t.fileCount === "number" && Number.isFinite(t.fileCount) ? t.fileCount : 0,
    Array.isArray(t.files) ? t.files.length : 0,
  );
  if (fileCount > 0) {
    parts.push(`${fileCount} 文件`);
  }
  return parts.join(" · ");
}

/* -------------------------------------------------------------------------- */
/* Snapshot Adapter (isolates coupling to @3pace/shared snapshot shapes)      */
/* -------------------------------------------------------------------------- */

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function asNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function normalizeStepStatus(raw: unknown): StepStatus {
  if (raw === "done" || raw === "completed") return "done";
  if (raw === "running" || raw === "claimed" || raw === "in_progress") return "running";
  if (raw === "failed" || raw === "blocked" || raw === "error") return "failed";
  return "pending";
}

function normalizeTaskStatus(
  rawStatus: unknown,
  livePhase?: unknown,
  loopStatus?: unknown,
): DrawerTask["status"] {
  // Explicit failure / cancellation must always take precedence over generic "completed" phase
  if (
    rawStatus === "failed" ||
    rawStatus === "error" ||
    livePhase === "failed" ||
    livePhase === "error"
  ) {
    return "failed";
  }
  if (rawStatus === "cancelled" || livePhase === "cancelled") {
    return "cancelled";
  }
  if (loopStatus === "paused") return "paused";
  if (livePhase === "awaiting_approval" || livePhase === "proposed") return "awaiting_human";
  if (livePhase === "completed") return "done";

  if (rawStatus === "running" || rawStatus === "queued") return "running";
  if (rawStatus === "paused") return "paused";
  if (rawStatus === "waiting_user" || rawStatus === "awaiting_human" || rawStatus === "waiting_gate") {
    return "awaiting_human";
  }
  if (rawStatus === "done" || rawStatus === "completed") return "done";
  return "running";
}

function hasDispatchedStep(steps: unknown, leadBotId?: string): boolean {
  if (!Array.isArray(steps)) return false;
  if (steps.length >= 2) return true;
  for (const rawStep of steps) {
    if (!isRecord(rawStep)) continue;
    if (rawStep.assigneeKind === "temp_worker") return true;
    const stepBotId = asString(rawStep.assigneeBotId);
    if (stepBotId && leadBotId && stepBotId !== leadBotId) return true;
  }
  return false;
}

/**
 * Strict source filter for liveTaskCard payloads:
 * ONLY real dispatched assignments or workflow runs belong in the Tasks drawer.
 * Ordinary front-desk 1-step chat replies (e.g. "继续 · 1 步 · 13s") MUST be excluded.
 */
function isRealDispatchedOrWorkflowCard(
  card: Record<string, unknown>,
  rawMsg?: Record<string, unknown>,
): boolean {
  if (asString(card.workflowRunId)) return true;
  if (asString(card.workflowNetId)) return true;
  if (card.isWorkflow === true) return true;
  if (asString(card.assignmentId)) return true;
  if (card.delegated === true) return true;
  if (Array.isArray(card.workers) && card.workers.length > 0) return true;
  if (isRecord(card.claimPool) && Array.isArray(card.claimPool.tasks) && card.claimPool.tasks.length > 0) {
    return true;
  }
  if (isRecord(card.blindResult)) return true;
  if (isRecord(card.proposedWorkflow)) return true;
  if (isRecord(card.loopState)) return true;
  const mode = asString(card.mode);
  if (mode === "parallel" || mode === "self_claim" || mode === "blind" || mode === "pipeline") {
    return true;
  }
  const msgId = rawMsg ? asString(rawMsg.id) : undefined;
  if (msgId && msgId.startsWith("msg_wfcard_")) return true;
  const taskLineId = asString(card.taskLineId);
  if (taskLineId && (taskLineId.startsWith("wfrun_") || taskLineId.startsWith("wf_"))) return true;
  const leadBotId = asString(card.leadBotId) ?? (rawMsg ? asString(rawMsg.senderBotId) : undefined);
  if (hasDispatchedStep(card.steps, leadBotId)) return true;
  return false;
}

/**
 * Strict source filter for snapshot taskLines:
 * Excludes ordinary single-step front-desk chat turns while keeping real
 * dispatched assignments, subagent runs, and workflow runs.
 */
function isRealDispatchedOrWorkflowTaskLine(
  raw: Record<string, unknown>,
  liveCard: Record<string, unknown> | null,
): boolean {
  if (asString(raw.workflowRunId)) return true;
  if (asString(raw.workflowNetId)) return true;
  if (raw.isWorkflow === true) return true;
  if (asString(raw.assignmentId)) return true;
  if (raw.delegated === true) return true;
  if (Array.isArray(raw.subagents) && raw.subagents.length > 0) return true;
  const id = asString(raw.id);
  if (id && (id.startsWith("wfrun_") || id.startsWith("wf_"))) return true;
  const cardMsgId = asString(raw.cardMessageId);
  if (cardMsgId && cardMsgId.startsWith("msg_wfcard_")) return true;
  if (liveCard && isRealDispatchedOrWorkflowCard(liveCard)) return true;
  const leadBotId = asString(raw.leadBotId) ?? (liveCard ? asString(liveCard.leadBotId) : undefined);
  if (hasDispatchedStep(raw.steps, leadBotId)) return true;
  return false;
}

function extractStepsFromLiveCard(card: Record<string, unknown>): {
  steps: DrawerStep[];
  toolLines: string[];
} {
  const steps: DrawerStep[] = [];
  const toolLines: string[] = [];

  if (Array.isArray(card.steps)) {
    for (const rawStep of card.steps) {
      if (!isRecord(rawStep)) continue;
      const stepToolLines: string[] = [];
      if (Array.isArray(rawStep.toolCalls)) {
        for (const tc of rawStep.toolCalls) {
          if (!isRecord(tc)) continue;
          const name = asString(tc.name) ?? "tool";
          const summary = asString(tc.summary);
          const line = summary ? `${name}: ${summary}` : name;
          stepToolLines.push(line);
          toolLines.push(line);
        }
      }
      steps.push({
        id: asString(rawStep.id) ?? `step_${steps.length + 1}`,
        title: asString(rawStep.title) ?? "执行步骤",
        status: normalizeStepStatus(rawStep.status),
        assigneeName: asString(rawStep.assigneeName),
        botId: asString(rawStep.assigneeBotId),
        model: asString(rawStep.model),
        parallelGroup: asString(rawStep.parallelGroup),
        startedAt: asNumber(rawStep.startedAt),
        completedAt: asNumber(rawStep.completedAt),
        toolLines: stepToolLines.length > 0 ? stepToolLines : undefined,
      });
    }
  } else if (isRecord(card.claimPool) && Array.isArray(card.claimPool.tasks)) {
    for (const rawClaim of card.claimPool.tasks) {
      if (!isRecord(rawClaim)) continue;
      steps.push({
        id: asString(rawClaim.id) ?? `claim_${steps.length + 1}`,
        title: asString(rawClaim.title) ?? "认领任务",
        status: normalizeStepStatus(rawClaim.status),
        assigneeName: asString(rawClaim.claimedByLabel),
        parallelGroup: "parallel",
      });
    }
  }

  const heartbeat = asString(card.activityHeartbeat);
  if (heartbeat && !toolLines.includes(heartbeat)) {
    toolLines.push(heartbeat);
  }

  return { steps, toolLines };
}

function extractWorkersFromSources(
  subagents: unknown,
  liveCard: Record<string, unknown> | null,
  leadBotId?: string,
): DrawerTask["workers"] {
  const workers: DrawerTask["workers"] = [];
  const seen = new Set<string>();

  if (liveCard && Array.isArray(liveCard.workers)) {
    for (const rawW of liveCard.workers) {
      if (!isRecord(rawW)) continue;
      const model = asString(rawW.model);
      const role = asString(rawW.role);
      const botId = asString(rawW.botId) ?? leadBotId;
      const key = `${botId ?? ""}|${model ?? ""}|${role ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      workers.push({
        botId,
        model,
        role,
        status: normalizeStepStatus(rawW.status),
      });
    }
  }

  if (Array.isArray(subagents)) {
    for (const rawSub of subagents) {
      if (!isRecord(rawSub)) continue;
      const botId = asString(rawSub.botId);
      const model = asString(rawSub.model);
      const role = asString(rawSub.role);
      const key = `${botId ?? ""}|${model ?? ""}|${role ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      workers.push({
        botId,
        model,
        role,
        status: normalizeStepStatus(rawSub.status),
      });
    }
  }

  return workers;
}

export function adaptSnapshotToDrawerTasks(snapshotSlice: unknown): DrawerTask[] {
  if (!isRecord(snapshotSlice)) return [];

  const workflowRuns = Array.isArray(snapshotSlice.workflowRuns) ? snapshotSlice.workflowRuns : [];
  const assignments = Array.isArray(snapshotSlice.assignments) ? snapshotSlice.assignments : [];
  const taskLines = Array.isArray(snapshotSlice.taskLines) ? snapshotSlice.taskLines : [];
  const messagesByThread = isRecord(snapshotSlice.messagesByThread)
    ? snapshotSlice.messagesByThread
    : {};
  const artifacts = Array.isArray(snapshotSlice.artifacts) ? snapshotSlice.artifacts : [];

  const tasks: DrawerTask[] = [];
  const seenIds = new Set<string>();

  // Index artifacts by threadId for lightweight file association
  const artifactsByThread = new Map<
    string,
    Array<{ file: DrawerFile; botId?: string; pinnedAt: number }>
  >();
  for (const rawArt of artifacts) {
    if (!isRecord(rawArt)) continue;
    const threadId = asString(rawArt.threadId);
    const id = asString(rawArt.id);
    if (!threadId || !id) continue;
    const list = artifactsByThread.get(threadId) ?? [];
    list.push({
      file: {
        id,
        name: asString(rawArt.title) ?? asString(rawArt.name) ?? "未命名文件",
        kind: asString(rawArt.kind),
        path: asString(rawArt.localFilePath) ?? asString(rawArt.path),
        localPath: asString(rawArt.localFilePath),
        url: asString(rawArt.url),
        mimeType: asString(rawArt.mimeType),
        sizeBytes: asNumber(rawArt.sizeBytes),
        artifactId: id,
        docId: asString(rawArt.docId),
      },
      botId: asString(rawArt.createdByBotId),
      pinnedAt: asNumber(rawArt.pinnedAt) ?? asNumber(rawArt.createdAt) ?? 0,
    });
    artifactsByThread.set(threadId, list);
  }

  // 1. Adapt explicit workflowRuns
  for (const raw of workflowRuns) {
    if (!isRecord(raw)) continue;
    const id = asString(raw.id) ?? asString(raw.runId);
    const threadId = asString(raw.threadId);
    if (!id || !threadId) continue;

    const runId = asString(raw.runId) ?? id;
    const msgId = asString(raw.cardMessageId) ?? asString(raw.msgId);
    if (seenIds.has(id) || seenIds.has(runId) || (msgId && seenIds.has(msgId))) continue;
    seenIds.add(id);
    seenIds.add(runId);
    if (msgId) seenIds.add(msgId);

    const status = normalizeTaskStatus(raw.status, raw.phase);
    const isTerminal = status === "done" || status === "failed" || status === "cancelled";
    const startedAt = asNumber(raw.startedAt) ?? asNumber(raw.createdAt) ?? asNumber(raw.updatedAt) ?? 0;
    const endedAt =
      asNumber(raw.finishedAt) ??
      asNumber(raw.completedAt) ??
      (isTerminal ? asNumber(raw.updatedAt) : undefined);
    const leadBotId = asString(raw.initiatorBotId) ?? asString(raw.leadBotId);

    const steps: DrawerStep[] = [];
    if (Array.isArray(raw.steps)) {
      for (const rawStep of raw.steps) {
        if (!isRecord(rawStep)) continue;
        steps.push({
          id: asString(rawStep.id) ?? `step_${steps.length + 1}`,
          title: asString(rawStep.title) ?? asString(rawStep.name) ?? "执行步骤",
          status: normalizeStepStatus(rawStep.status),
          assigneeName: asString(rawStep.assigneeName),
          botId: asString(rawStep.assigneeBotId) ?? asString(rawStep.botId),
          model: asString(rawStep.model),
          startedAt: asNumber(rawStep.startedAt),
          completedAt: asNumber(rawStep.completedAt),
        });
      }
    }

    const workers = extractWorkersFromSources(raw.subagents, isRecord(raw) ? raw : null, leadBotId);

    tasks.push({
      id,
      runId,
      msgId,
      threadId,
      title: asString(raw.title) ?? asString(raw.netName) ?? asString(raw.name) ?? "工作流任务",
      leadBotId,
      workers,
      steps,
      startedAt,
      endedAt,
      fileCount: 0,
      files: [],
      status,
      error: status === "failed" ? asString(raw.error) ?? "工作流执行失败" : undefined,
    });
  }

  // 2. Adapt explicit dispatched assignments
  for (const raw of assignments) {
    if (!isRecord(raw)) continue;
    const id = asString(raw.id);
    const threadId =
      asString(raw.parentThreadId) ?? asString(raw.threadId) ?? asString(raw.targetThreadId);
    if (!id || !threadId) continue;

    const msgId = asString(raw.msgId) ?? asString(raw.cardMessageId);
    if (seenIds.has(id) || (msgId && seenIds.has(msgId))) continue;
    seenIds.add(id);
    if (msgId) seenIds.add(msgId);

    const status = normalizeTaskStatus(raw.status);
    const isTerminal = status === "done" || status === "failed" || status === "cancelled";
    const startedAt = asNumber(raw.createdAt) ?? asNumber(raw.startedAt) ?? asNumber(raw.updatedAt) ?? 0;
    const endedAt =
      asNumber(raw.completedAt) ?? (isTerminal ? asNumber(raw.updatedAt) : undefined);
    const leadBotId = asString(raw.fromBotId) ?? asString(raw.leadBotId) ?? asString(raw.toBotId);
    const toBotId = asString(raw.toBotId);
    const toBotName = asString(raw.toBotName);
    const messageTitle = asString(raw.title) ?? asString(raw.message);

    const workers: DrawerTask["workers"] = extractWorkersFromSources(
      raw.subagents,
      isRecord(raw) ? raw : null,
      leadBotId,
    );
    if (workers.length === 0 && (toBotId || toBotName)) {
      workers.push({
        botId: toBotId,
        role: toBotName,
        status: normalizeStepStatus(raw.status),
      });
    }

    const steps: DrawerStep[] = [];
    if (Array.isArray(raw.steps)) {
      for (const rawStep of raw.steps) {
        if (!isRecord(rawStep)) continue;
        steps.push({
          id: asString(rawStep.id) ?? `step_${steps.length + 1}`,
          title: asString(rawStep.title) ?? "委派步骤",
          status: normalizeStepStatus(rawStep.status),
          assigneeName: asString(rawStep.assigneeName) ?? toBotName,
          botId: asString(rawStep.assigneeBotId) ?? toBotId,
        });
      }
    } else if (messageTitle || toBotName) {
      steps.push({
        id: `${id}_step_1`,
        title: messageTitle ?? `委派给 ${toBotName}`,
        status: normalizeStepStatus(raw.status),
        assigneeName: toBotName,
        botId: toBotId,
      });
    }

    const summary = asString(raw.resultSummary);

    tasks.push({
      id,
      runId: id,
      msgId,
      threadId,
      title: messageTitle ?? (toBotName ? `委派给 ${toBotName}` : "委派任务"),
      leadBotId,
      workers,
      steps,
      startedAt,
      endedAt,
      fileCount: 0,
      files: [],
      status,
      error: status === "failed" ? asString(raw.error) ?? summary ?? "委派任务失败" : undefined,
      toolLines: summary ? [summary] : undefined,
    });
  }

  // 3. Adapt taskLines (STRICT filter: only real dispatched assignments or workflow runs)
  for (const raw of taskLines) {
    if (!isRecord(raw)) continue;
    const id = asString(raw.id);
    const threadId = asString(raw.threadId);
    if (!id || !threadId) continue;

    const liveCard = isRecord(raw.liveTaskCard) ? raw.liveTaskCard : null;
    if (!isRealDispatchedOrWorkflowTaskLine(raw, liveCard)) {
      continue;
    }

    const loopState = liveCard && isRecord(liveCard.loopState) ? liveCard.loopState : null;
    const leadBotId = asString(raw.leadBotId) ?? (liveCard ? asString(liveCard.leadBotId) : undefined);
    const runId =
      asString(raw.workflowRunId) ??
      (liveCard ? asString(liveCard.workflowRunId) : undefined) ??
      asString(raw.assignmentId) ??
      (liveCard ? asString(liveCard.assignmentId) : undefined) ??
      (liveCard ? asString(liveCard.taskLineId) : undefined) ??
      id;
    const msgId = asString(raw.cardMessageId);

    if (seenIds.has(id) || (runId && seenIds.has(runId)) || (msgId && seenIds.has(msgId))) {
      continue;
    }

    seenIds.add(id);
    if (runId) seenIds.add(runId);
    if (msgId) seenIds.add(msgId);

    const startedAt =
      asNumber(raw.createdAt) ??
      (liveCard ? asNumber(liveCard.startedAt) : undefined) ??
      asNumber(raw.updatedAt) ??
      0;
    const status = normalizeTaskStatus(raw.status, liveCard?.phase, loopState?.status);
    const isTerminal = status === "done" || status === "failed" || status === "cancelled";
    const endedAt =
      asNumber(raw.completedAt) ??
      (isTerminal ? asNumber(raw.updatedAt) ?? (liveCard ? asNumber(liveCard.updatedAt) : undefined) : undefined);

    let steps: DrawerStep[] = [];
    const toolLines: string[] = [];

    if (liveCard) {
      const extracted = extractStepsFromLiveCard(liveCard);
      steps = extracted.steps;
      toolLines.push(...extracted.toolLines);
    }
    if (steps.length === 0 && Array.isArray(raw.steps)) {
      for (const rawStep of raw.steps) {
        if (!isRecord(rawStep)) continue;
        steps.push({
          id: asString(rawStep.id) ?? `step_${steps.length + 1}`,
          title: asString(rawStep.title) ?? "执行步骤",
          status: normalizeStepStatus(rawStep.status),
          assigneeName: asString(rawStep.assigneeName),
        });
      }
    }

    if (Array.isArray(raw.subagents)) {
      for (const rawSub of raw.subagents) {
        if (!isRecord(rawSub)) continue;
        const summary = asString(rawSub.summary);
        if (summary && !toolLines.includes(summary)) {
          toolLines.push(summary);
        }
      }
    }

    const workers = extractWorkersFromSources(raw.subagents, liveCard, leadBotId);

    const error =
      status === "failed"
        ? asString(raw.error) ??
          (liveCard ? asString(liveCard.scopeSummary) : undefined) ??
          "任务执行失败"
        : undefined;

    tasks.push({
      id,
      runId,
      msgId,
      threadId,
      title: asString(raw.title) ?? (liveCard ? asString(liveCard.title) : undefined) ?? "未命名任务",
      leadBotId,
      workers,
      steps,
      startedAt,
      endedAt,
      fileCount: 0,
      files: [],
      status,
      error,
      toolLines: toolLines.length > 0 ? toolLines : undefined,
    });
  }

  // 4. Merge P2P-synced liveTaskCard messages not in taskLines (STRICT filter)
  for (const [threadId, rawMsgs] of Object.entries(messagesByThread)) {
    if (!Array.isArray(rawMsgs)) continue;
    for (const rawMsg of rawMsgs) {
      if (!isRecord(rawMsg)) continue;
      if (!isRecord(rawMsg.liveTaskCard)) continue;

      const msgId = asString(rawMsg.id) ?? "";
      const createdAt = asNumber(rawMsg.createdAt) ?? 0;
      const card = rawMsg.liveTaskCard;

      // Attachments on task card message (never trust raw att.localPath for drag-out)
      const msgFiles: DrawerFile[] = [];
      if (Array.isArray(rawMsg.attachments)) {
        for (const att of rawMsg.attachments) {
          if (!isRecord(att)) continue;
          const attId = asString(att.id) ?? `att_${msgFiles.length + 1}`;
          msgFiles.push({
            id: attId,
            name: asString(att.name) ?? "附件",
            kind: asString(att.kind),
            url: asString(att.url),
            mimeType: asString(att.mimeType),
            sizeBytes: asNumber(att.sizeBytes),
            docId: asString(att.docId),
          });
        }
      }

      const runId =
        asString(card.workflowRunId) ??
        asString(card.assignmentId) ??
        asString(card.taskLineId) ??
        msgId;

      if (runId && (seenIds.has(runId) || (msgId && seenIds.has(msgId)))) {
        // Attach any message attachments to existing task
        if (msgFiles.length > 0) {
          const existing = tasks.find(
            (t) => t.id === runId || t.runId === runId || (msgId && t.msgId === msgId),
          );
          if (existing) {
            const existingIds = new Set(existing.files.map((f) => f.id));
            for (const f of msgFiles) {
              if (!existingIds.has(f.id)) existing.files.push(f);
            }
            existing.fileCount = existing.files.length;
          }
        }
        continue;
      }

      if (!isRealDispatchedOrWorkflowCard(card, rawMsg)) {
        continue;
      }

      if (runId) seenIds.add(runId);
      if (msgId) seenIds.add(msgId);

      const loopState = isRecord(card.loopState) ? card.loopState : null;
      const cardRawStatus = asString(card.status) ?? (asString(card.error) ? "failed" : undefined);
      const status = normalizeTaskStatus(cardRawStatus, card.phase, loopState?.status);
      const isTerminal = status === "done" || status === "failed" || status === "cancelled";
      const startedAt = asNumber(card.startedAt) ?? createdAt;
      const endedAt = isTerminal ? asNumber(card.updatedAt) ?? createdAt : undefined;
      const leadBotId = asString(card.leadBotId) ?? asString(rawMsg.senderBotId);
      const { steps, toolLines } = extractStepsFromLiveCard(card);
      const workers = extractWorkersFromSources(undefined, card, leadBotId);

      tasks.push({
        id: runId || msgId,
        runId: runId || undefined,
        msgId: msgId || undefined,
        threadId,
        title: asString(card.title) ?? "协作任务",
        leadBotId,
        workers,
        steps,
        startedAt,
        endedAt,
        fileCount: msgFiles.length,
        files: msgFiles,
        status,
        error:
          status === "failed"
            ? asString(card.error) ?? asString(card.scopeSummary) ?? "任务执行失败"
            : undefined,
        toolLines: toolLines.length > 0 ? toolLines : undefined,
      });
    }
  }

  // 5. Attach thread artifacts pinned during the task's execution window
  for (const task of tasks) {
    const threadArts = artifactsByThread.get(task.threadId);
    if (threadArts && threadArts.length > 0 && task.startedAt > 0) {
      const endWindow = (task.endedAt ?? Date.now()) + 30_000;
      const existingIds = new Set(task.files.map((f) => f.id));
      for (const entry of threadArts) {
        if (existingIds.has(entry.file.id)) continue;
        if (entry.pinnedAt < task.startedAt - 2_000 || entry.pinnedAt > endWindow) continue;
        if (entry.botId && task.leadBotId && entry.botId !== task.leadBotId) continue;
        existingIds.add(entry.file.id);
        task.files.push(entry.file);
      }
    }
    task.fileCount = Math.max(task.fileCount, task.files.length);
  }

  return tasks;
}
