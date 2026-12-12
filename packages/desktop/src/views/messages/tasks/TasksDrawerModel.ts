export type DrawerSection = "needs_you" | "running" | "completed";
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
  needsYou: DrawerTask[];
  running: DrawerTask[];
  completed: DrawerTask[];
  counts: { needsYou: number; running: number; runningAllThreads: number };
  headerSignal: "needs_you" | "running" | "idle";
}

export interface FocusState {
  target: string;
  nonce: number;
}

export function classifyTask(t: DrawerTask): DrawerSection {
  if (t.needsYou || t.status === "awaiting_human" || t.status === "paused") {
    return "needs_you";
  }
  if (t.status === "running") {
    return "running";
  }
  return "completed";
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

  const needsYou: DrawerTask[] = [];
  const running: DrawerTask[] = [];
  const completed: DrawerTask[] = [];

  for (const task of scoped) {
    const section = classifyTask(task);
    if (section === "needs_you") {
      needsYou.push(task);
    } else if (section === "running") {
      running.push(task);
    } else {
      completed.push(task);
    }
  }

  needsYou.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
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
    needsYou: needsYou.length,
    running: running.length,
    runningAllThreads,
  };

  const headerSignal: DrawerModel["headerSignal"] =
    counts.needsYou > 0
      ? "needs_you"
      : counts.running > 0
        ? "running"
        : "idle";

  return {
    needsYou,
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

  if (rawStatus === "running") return "running";
  if (rawStatus === "paused") return "paused";
  if (rawStatus === "waiting_user" || rawStatus === "awaiting_human") return "awaiting_human";
  if (rawStatus === "done" || rawStatus === "completed") return "done";
  return "running";
}

function mapNeedsYouKind(raw: unknown): NeedsYouKind {
  if (raw === "login" || raw === "login_required" || raw === "login_challenge" || raw === "login_otp") {
    return "login_otp";
  }
  if (raw === "blind_pick") return "blind_pick";
  if (raw === "paused_loop") return "paused_loop";
  return "approval";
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

  const taskLines = Array.isArray(snapshotSlice.taskLines) ? snapshotSlice.taskLines : [];
  const messagesByThread = isRecord(snapshotSlice.messagesByThread)
    ? snapshotSlice.messagesByThread
    : {};
  const needsYouList = Array.isArray(snapshotSlice.needsYou) ? snapshotSlice.needsYou : [];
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

  // 1. Adapt taskLines
  for (const raw of taskLines) {
    if (!isRecord(raw)) continue;
    const id = asString(raw.id);
    const threadId = asString(raw.threadId);
    if (!id || !threadId) continue;

    const liveCard = isRecord(raw.liveTaskCard) ? raw.liveTaskCard : null;
    const loopState = liveCard && isRecord(liveCard.loopState) ? liveCard.loopState : null;
    const blindResult = liveCard && isRecord(liveCard.blindResult) ? liveCard.blindResult : null;
    const leadBotId = asString(raw.leadBotId) ?? (liveCard ? asString(liveCard.leadBotId) : undefined);
    const runId = (liveCard ? asString(liveCard.taskLineId) : undefined) ?? id;
    const msgId = asString(raw.cardMessageId);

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

    let needsYou: DrawerTask["needsYou"] | undefined;
    if (loopState?.status === "paused") {
      needsYou = {
        kind: "paused_loop",
        taskLineId: runId || id,
        msgId,
        summary: asString(loopState.pauseReason) ?? "循环任务已暂停，等待继续",
        botId: leadBotId,
      };
    } else if (blindResult && !asString(blindResult.adoptedOptionId) && status === "awaiting_human") {
      needsYou = {
        kind: "blind_pick",
        taskLineId: runId || id,
        msgId,
        summary: "盲评方案已就绪，请选择采用版本",
        botId: leadBotId,
      };
    } else if (liveCard?.phase === "awaiting_approval" || liveCard?.phase === "proposed") {
      needsYou = {
        kind: "approval",
        taskLineId: runId || id,
        msgId,
        summary:
          asString(liveCard.scopeSummary) ??
          asString(raw.title) ??
          asString(liveCard.title) ??
          "工作流等待你的审批",
        botId: leadBotId,
      };
    }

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
      needsYou,
    });
  }

  // 2. Merge P2P-synced liveTaskCard messages not in taskLines + collect pending ActionCards
  const pendingActionCards: Array<{
    cardId: string;
    msgId: string;
    threadId: string;
    kind: NeedsYouKind;
    botId?: string;
    botName?: string;
    summary: string;
    createdAt: number;
  }> = [];

  for (const [threadId, rawMsgs] of Object.entries(messagesByThread)) {
    if (!Array.isArray(rawMsgs)) continue;
    for (const rawMsg of rawMsgs) {
      if (!isRecord(rawMsg)) continue;
      const msgId = asString(rawMsg.id) ?? "";
      const createdAt = asNumber(rawMsg.createdAt) ?? 0;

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

      if (isRecord(rawMsg.liveTaskCard)) {
        const card = rawMsg.liveTaskCard;
        const runId = asString(card.taskLineId) ?? msgId;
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
          error: status === "failed" ? asString(card.scopeSummary) ?? "任务执行失败" : undefined,
          toolLines: toolLines.length > 0 ? toolLines : undefined,
        });
      }

      if (isRecord(rawMsg.actionCard) && rawMsg.actionCard.status === "pending") {
        const ac = rawMsg.actionCard;
        const cardId = asString(ac.id);
        if (cardId) {
          pendingActionCards.push({
            cardId,
            msgId,
            threadId,
            kind: mapNeedsYouKind(ac.kind),
            botId: asString(ac.botId) ?? asString(rawMsg.senderBotId),
            botName: asString(ac.botName) ?? asString(rawMsg.senderName),
            summary:
              asString(ac.actionSummary) ??
              asString(ac.targetName) ??
              "需要你的确认",
            createdAt,
          });
        }
      }
    }
  }

  // 3. Merge snapshot.needsYou items + pendingActionCards
  const handledNeedsYouKeys = new Set<string>();

  const attachOrSynthesizeNeedsYou = (item: {
    id: string;
    cardId?: string;
    taskLineId?: string;
    msgId?: string;
    threadId: string;
    kind: NeedsYouKind;
    botId?: string;
    botName?: string;
    summary: string;
    createdAt: number;
  }) => {
    const dedupeKey = item.cardId
      ? `card:${item.cardId}`
      : item.taskLineId
        ? `taskline:${item.taskLineId}`
        : `ny:${item.id}`;
    if (handledNeedsYouKeys.has(dedupeKey)) return;
    handledNeedsYouKeys.add(dedupeKey);

    const existing = tasks.find(
      (t) =>
        (item.taskLineId && (t.id === item.taskLineId || t.runId === item.taskLineId)) ||
        (item.msgId && t.msgId === item.msgId),
    );

    if (existing) {
      existing.needsYou = {
        kind: item.kind,
        ...(item.cardId ? { cardId: item.cardId } : {}),
        ...(item.taskLineId ?? existing.needsYou?.taskLineId
          ? { taskLineId: item.taskLineId ?? existing.needsYou?.taskLineId }
          : {}),
        msgId: item.msgId ?? existing.msgId,
        summary: item.summary,
        botId: item.botId ?? existing.leadBotId,
        botName: item.botName,
      };
      return;
    }

    tasks.push({
      id: item.id,
      runId: item.taskLineId,
      msgId: item.msgId,
      threadId: item.threadId,
      title: item.summary,
      leadBotId: item.botId,
      workers: [],
      steps: [],
      startedAt: item.createdAt,
      fileCount: 0,
      files: [],
      status: "awaiting_human",
      needsYou: {
        kind: item.kind,
        ...(item.cardId ? { cardId: item.cardId } : {}),
        ...(item.taskLineId ? { taskLineId: item.taskLineId } : {}),
        msgId: item.msgId,
        summary: item.summary,
        botId: item.botId,
        botName: item.botName,
      },
    });
  };

  for (const rawNy of needsYouList) {
    if (!isRecord(rawNy)) continue;
    const id = asString(rawNy.id);
    const threadId = asString(rawNy.threadId);
    if (!id || !threadId) continue;
    // Strictly distinguish genuine action cards (actionCardId) from workflow task-lines (taskLineId)
    const actionCardId = asString(rawNy.actionCardId);
    const taskLineId = asString(rawNy.taskLineId);
    const matchingCard = actionCardId
      ? pendingActionCards.find((c) => c.cardId === actionCardId)
      : undefined;
    attachOrSynthesizeNeedsYou({
      id,
      cardId: actionCardId,
      taskLineId,
      msgId: matchingCard?.msgId,
      threadId,
      kind: mapNeedsYouKind(rawNy.kind),
      botId: asString(rawNy.botId) ?? matchingCard?.botId,
      botName: asString(rawNy.botName) ?? matchingCard?.botName,
      summary: asString(rawNy.summary) ?? matchingCard?.summary ?? "需要你的确认",
      createdAt: asNumber(rawNy.createdAt) ?? matchingCard?.createdAt ?? 0,
    });
  }

  for (const card of pendingActionCards) {
    attachOrSynthesizeNeedsYou({
      id: `card:${card.cardId}`,
      cardId: card.cardId,
      msgId: card.msgId || undefined,
      threadId: card.threadId,
      kind: card.kind,
      botId: card.botId,
      botName: card.botName,
      summary: card.summary,
      createdAt: card.createdAt,
    });
  }

  // 4. Attach thread artifacts pinned during the task's execution window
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
