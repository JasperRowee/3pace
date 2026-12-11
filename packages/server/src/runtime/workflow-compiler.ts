import {
  compileSkillForModel,
  type AiEngineId,
  type AppBootstrapSnapshot,
  type Bot,
  type InboxItem,
  type LiveTaskApprovalGate,
  type LiveTaskCardPayload,
  type LiveTaskReviewGate,
  type Message,
  type ProposedWorkflowBlindDecisionMode,
  type ProposedWorkflowExecuteMode,
  type ProposedWorkflowMode,
  type ProposedWorkflowNodeKind,
  type ProposedWorkflowNotifySpec,
  type ProposedWorkflowPlanMode,
  type ProposedWorkflowSpec,
  type ProposedWorkflowStepSpec,
  type ProposedWorkflowVerifyMode,
  type ProposedWorkflowWaveSpec,
  type TaskLineItem,
  type WorkflowExecutionMode,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import {
  resolveTurnWorkflowSnapshot,
  startThreadAiRun,
  steerThreadAiRun,
  stopAiRunByTaskLineId,
  stopThreadAiRun,
} from "../ai/runner.ts";
import {
  createAssignments,
  removeTaskNeedsYouInDraft,
  spawnWorkers,
  stopTaskLineById,
  upsertTaskNeedsYouInDraft,
  type LeadDeliveryCustomRunner,
  type WorkerCustomRunner,
} from "./assignments.ts";
import { pushMessageToP2pIfRegistered } from "../chat-engine.ts";
import { notifyPairedMobiles } from "./push-notify.ts";

const VALID_MODES = new Set<ProposedWorkflowMode>([
  "solo",
  "parallel",
  "self_claim",
  "pipeline",
  "blind_arena",
  "multi_bot",
]);

const VALID_NODE_KINDS = new Set<ProposedWorkflowNodeKind>([
  "ai",
  "approval_gate",
  "notify",
  "script",
  "miniapp",
  "emit_doc",
]);

export function mapProposedModeToCardMode(mode: ProposedWorkflowMode): WorkflowExecutionMode {
  switch (mode) {
    case "parallel":
    case "multi_bot":
      return "parallel";
    case "self_claim":
      return "self_claim";
    case "blind_arena":
      return "blind";
    case "pipeline":
    case "solo":
    default:
      return "solo";
  }
}

export interface NormalizedWorkflowWaveStep extends ProposedWorkflowStepSpec {
  id: string;
  engine?: AiEngineId;
  waveIndex: number;
  waveName: string;
}

export interface NormalizedWorkflowWave {
  index: number;
  name: string;
  mode: "parallel" | "sequential";
  steps: NormalizedWorkflowWaveStep[];
}

function parseBlindDecisionMode(v: unknown): ProposedWorkflowBlindDecisionMode | undefined {
  return v === "user_pick" || v === "ai_auto" ? v : undefined;
}

function parsePlanMode(v: unknown): ProposedWorkflowPlanMode | undefined {
  return v === "skip" || v === "light" || v === "design" ? v : undefined;
}

function parseExecuteMode(v: unknown): ProposedWorkflowExecuteMode | undefined {
  return v === "direct" || v === "tdd" || v === "readonly" ? v : undefined;
}

function parseVerifyMode(v: unknown): ProposedWorkflowVerifyMode | undefined {
  return v === "self" || v === "independent" ? v : undefined;
}

function parseStepAssigneeKind(v: unknown): ProposedWorkflowStepSpec["assigneeKind"] {
  return v === "bot" || v === "temp_worker" || v === "human" ? v : undefined;
}

function parseMaxRetries(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) {
    return Math.max(0, Math.min(20, Math.floor(v)));
  }
  return undefined;
}

function parseStringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const list = v.map((item) => String(item ?? "").trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function parseSingleWorkflowStep(
  rawItem: unknown,
  fallbackIndex: number,
  waveMeta?: { index: number; name: string },
): NormalizedWorkflowWaveStep | null {
  if (!rawItem || typeof rawItem !== "object") return null;
  const s = rawItem as Record<string, unknown>;
  const baseTitle =
    typeof s.title === "string" && s.title.trim()
      ? s.title.trim()
      : typeof s.role === "string" && s.role.trim()
        ? s.role.trim()
        : `步骤 ${fallbackIndex + 1}`;
  const stepTitle = waveMeta
    ? baseTitle.startsWith(`[Wave ${waveMeta.index}`)
      ? baseTitle
      : `[Wave ${waveMeta.index} · ${waveMeta.name}] ${baseTitle}`
    : baseTitle;
  const instruction =
    typeof s.instruction === "string" && s.instruction.trim()
      ? s.instruction.trim()
      : typeof s.task === "string" && s.task.trim()
        ? s.task.trim()
        : typeof s.prompt === "string" && s.prompt.trim()
          ? s.prompt.trim()
          : baseTitle;
  const rawKind = typeof s.nodeKind === "string" ? s.nodeKind.trim().toLowerCase() : "";
  const nodeKind = VALID_NODE_KINDS.has(rawKind as ProposedWorkflowNodeKind)
    ? (rawKind as ProposedWorkflowNodeKind)
    : undefined;
  const thinkingModules = parseStringList(s.thinkingModules);
  const skills = parseStringList(s.skills);
  const rawEffort =
    typeof s.effort === "string" && s.effort.trim()
      ? s.effort.trim()
      : typeof s.effortLevel === "string" && s.effortLevel.trim()
        ? s.effortLevel.trim()
        : undefined;
  const rawEngine =
    typeof s.engine === "string" && s.engine.trim() ? (s.engine.trim() as AiEngineId) : undefined;
  const blindDecisionMode = parseBlindDecisionMode(s.blindDecisionMode);
  const planMode = parsePlanMode(s.planMode);
  const executeMode = parseExecuteMode(s.executeMode);
  const verifyMode = parseVerifyMode(s.verifyMode);
  const verifyModel =
    typeof s.verifyModel === "string" && s.verifyModel.trim() ? s.verifyModel.trim() : undefined;
  const verifyBotName =
    typeof s.verifyBotName === "string" && s.verifyBotName.trim() ? s.verifyBotName.trim() : undefined;
  const maxRetries = parseMaxRetries(s.maxRetries);
  const targetBotId =
    typeof s.targetBotId === "string" && s.targetBotId.trim() ? s.targetBotId.trim() : undefined;
  const targetBotName =
    typeof s.targetBotName === "string" && s.targetBotName.trim() ? s.targetBotName.trim() : undefined;
  const assigneeKind = parseStepAssigneeKind(s.assigneeKind);
  const assigneeName =
    typeof s.assigneeName === "string" && s.assigneeName.trim() ? s.assigneeName.trim() : undefined;
  const description =
    typeof s.description === "string" && s.description.trim() ? s.description.trim() : undefined;

  return {
    id: typeof s.id === "string" && s.id.trim() ? s.id.trim() : makeId("st"),
    title: stepTitle,
    ...(typeof s.role === "string" && s.role.trim() ? { role: s.role.trim() } : {}),
    instruction,
    ...(description ? { description } : {}),
    ...(thinkingModules ? { thinkingModules } : {}),
    ...(skills ? { skills } : {}),
    ...(rawEngine ? { engine: rawEngine } : {}),
    ...(typeof s.model === "string" && s.model.trim() ? { model: s.model.trim() } : {}),
    ...(rawEffort ? { effort: rawEffort } : {}),
    ...(targetBotId ? { targetBotId } : {}),
    ...(targetBotName ? { targetBotName } : {}),
    ...(assigneeKind ? { assigneeKind } : {}),
    ...(assigneeName ? { assigneeName } : {}),
    ...(nodeKind ? { nodeKind } : {}),
    ...(blindDecisionMode ? { blindDecisionMode } : {}),
    ...(planMode ? { planMode } : {}),
    ...(executeMode ? { executeMode } : {}),
    ...(verifyMode ? { verifyMode } : {}),
    ...(verifyModel ? { verifyModel } : {}),
    ...(verifyBotName ? { verifyBotName } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    waveIndex: waveMeta?.index ?? 1,
    waveName: waveMeta?.name ?? "",
  };
}

export function normalizeProposedWorkflowSpec(
  raw: unknown,
):
  | { ok: true; spec: ProposedWorkflowSpec; waves?: NormalizedWorkflowWave[] }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "工作流定义不能为空" };
  }
  const obj = raw as Record<string, unknown>;
  const hasExplicitMode = typeof obj.mode === "string" && obj.mode.trim().length > 0;
  const rawMode = hasExplicitMode ? String(obj.mode).trim().toLowerCase() : "solo";
  const mappedMode = rawMode === "blind" ? "blind_arena" : rawMode;
  let mode: ProposedWorkflowMode = VALID_MODES.has(mappedMode as ProposedWorkflowMode)
    ? (mappedMode as ProposedWorkflowMode)
    : "solo";

  const title =
    typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "未命名工作流";
  const summary =
    typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim() : undefined;

  const steps: ProposedWorkflowStepSpec[] = [];
  let normalizedWaves: NormalizedWorkflowWave[] | undefined;

  if (Array.isArray(obj.waves) && obj.waves.length > 0) {
    const parsedWaves: NormalizedWorkflowWave[] = [];
    for (let wi = 0; wi < obj.waves.length; wi += 1) {
      const rawWave = obj.waves[wi];
      if (!rawWave || typeof rawWave !== "object") continue;
      const w = rawWave as Record<string, unknown>;
      const waveIndex = parsedWaves.length + 1;
      const waveName =
        (typeof w.name === "string" && w.name.trim()) ||
        (typeof w.title === "string" && w.title.trim()) ||
        `Wave ${waveIndex}`;
      const waveMode: "parallel" | "sequential" =
        typeof w.mode === "string" && w.mode.trim().toLowerCase() === "sequential"
          ? "sequential"
          : "parallel";
      const rawItems =
        Array.isArray(w.steps) && w.steps.length > 0
          ? w.steps
          : Array.isArray(w.workers)
            ? w.workers
            : [];
      const waveSteps: NormalizedWorkflowWaveStep[] = [];
      for (let si = 0; si < rawItems.length; si += 1) {
        const parsedStep = parseSingleWorkflowStep(rawItems[si], si, {
          index: waveIndex,
          name: waveName,
        });
        if (parsedStep) {
          waveSteps.push(parsedStep);
          const { engine: _e, waveIndex: _wi, waveName: _wn, ...specStep } = parsedStep;
          steps.push(specStep);
        }
      }
      if (waveSteps.length > 0) {
        parsedWaves.push({
          index: waveIndex,
          name: waveName,
          mode: waveMode,
          steps: waveSteps,
        });
      }
    }
    if (parsedWaves.length > 0) {
      normalizedWaves = parsedWaves;
      if (!hasExplicitMode) {
        mode = parsedWaves.some((w) => w.mode === "parallel") ? "parallel" : "pipeline";
      }
    }
  }

  if (steps.length === 0) {
    const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
    for (let i = 0; i < rawSteps.length; i += 1) {
      const parsedStep = parseSingleWorkflowStep(rawSteps[i], i);
      if (parsedStep) {
        const { engine: _e, waveIndex: _wi, waveName: _wn, ...specStep } = parsedStep;
        steps.push(specStep);
      }
    }
  }

  if (steps.length === 0) {
    return { ok: false, error: "工作流至少需要包含 1 个执行步骤 (steps)" };
  }

  let notifyOnComplete: ProposedWorkflowNotifySpec | undefined;
  if (obj.notifyOnComplete && typeof obj.notifyOnComplete === "object") {
    const n = obj.notifyOnComplete as Record<string, unknown>;
    const parsed: ProposedWorkflowNotifySpec = {
      ...(typeof n.inbox === "boolean" ? { inbox: n.inbox } : {}),
      ...(typeof n.push === "boolean" ? { push: n.push } : {}),
      ...(typeof n.group === "boolean" ? { group: n.group } : {}),
    };
    if (Object.keys(parsed).length > 0) {
      notifyOnComplete = parsed;
    }
  }

  const blindDecisionMode = parseBlindDecisionMode(obj.blindDecisionMode);
  const planMode = parsePlanMode(obj.planMode);
  const executeMode = parseExecuteMode(obj.executeMode);
  const verifyMode = parseVerifyMode(obj.verifyMode);
  const verifyModel =
    typeof obj.verifyModel === "string" && obj.verifyModel.trim() ? obj.verifyModel.trim() : undefined;
  const verifyBotName =
    typeof obj.verifyBotName === "string" && obj.verifyBotName.trim()
      ? obj.verifyBotName.trim()
      : undefined;
  const maxRetries = parseMaxRetries(obj.maxRetries);
  const approvalRequired =
    typeof obj.approvalRequired === "boolean" ? obj.approvalRequired : undefined;
  const approvalPrompt =
    typeof obj.approvalPrompt === "string" && obj.approvalPrompt.trim()
      ? obj.approvalPrompt.trim()
      : undefined;
  const scopeSummary =
    typeof obj.scopeSummary === "string" && obj.scopeSummary.trim()
      ? obj.scopeSummary.trim()
      : undefined;
  const skills = parseStringList(obj.skills);
  const thinkingModules = parseStringList(obj.thinkingModules);
  const preservedWaves: ProposedWorkflowWaveSpec[] | undefined = normalizedWaves
    ? normalizedWaves.map((w) => ({
        name: w.name,
        mode: w.mode,
        steps: w.steps.map(({ engine: _e, waveIndex: _wi, waveName: _wn, ...specStep }) => specStep),
      }))
    : undefined;

  return {
    ok: true,
    spec: {
      mode,
      title,
      ...(summary ? { summary } : {}),
      steps,
      ...(preservedWaves ? { waves: preservedWaves } : {}),
      ...(notifyOnComplete ? { notifyOnComplete } : {}),
      ...(blindDecisionMode ? { blindDecisionMode } : {}),
      ...(planMode ? { planMode } : {}),
      ...(executeMode ? { executeMode } : {}),
      ...(verifyMode ? { verifyMode } : {}),
      ...(verifyModel ? { verifyModel } : {}),
      ...(verifyBotName ? { verifyBotName } : {}),
      ...(maxRetries !== undefined ? { maxRetries } : {}),
      ...(approvalRequired !== undefined ? { approvalRequired } : {}),
      ...(approvalPrompt ? { approvalPrompt } : {}),
      ...(scopeSummary ? { scopeSummary } : {}),
      ...(skills ? { skills } : {}),
      ...(thinkingModules ? { thinkingModules } : {}),
    },
    ...(normalizedWaves ? { waves: normalizedWaves } : {}),
  };
}

function resolveLeadBot(store: ThreePaceStore, threadId: string, botId?: string): Bot | undefined {
  const snap = store.getSnapshotReadOnly();
  if (botId?.trim()) {
    const cleanId = botId.trim();
    const needle = cleanId.replace(/^@+/, "").toLowerCase();
    const byId = snap.bots.find(
      (b) => b.id === cleanId || b.name.trim().toLowerCase() === needle,
    );
    if (byId) return byId;
  }
  const thread = snap.threads.find((t) => t.id === threadId);
  if (thread?.kind === "bot_dm") {
    const dmBot = snap.bots.find((b) => b.id === thread.targetId);
    if (dmBot) return dmBot;
  }
  const group = snap.groups.find(
    (g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId),
  );
  if (group) {
    if (group.defaultResponder?.kind === "bot") {
      const defaultBotId = group.defaultResponder.botId;
      const def = snap.bots.find((b) => b.id === defaultBotId);
      if (def) return def;
    }
    const firstMember = snap.bots.find((b) => group.memberBotIds.includes(b.id));
    if (firstMember) return firstMember;
  }
  if (snap.me.assistantBotId) {
    const assistant = snap.bots.find((b) => b.id === snap.me.assistantBotId);
    if (assistant) return assistant;
  }
  return snap.bots[0];
}

function findBotInRoomOrStore(
  snap: Readonly<AppBootstrapSnapshot>,
  threadId: string,
  query: { botId?: string | null; botName?: string | null },
): Bot | undefined {
  const idNeedle = typeof query.botId === "string" ? query.botId.trim() : "";
  const rawName = typeof query.botName === "string" ? query.botName.trim().replace(/^@+/, "") : "";
  const nameLower = rawName.toLowerCase();
  if (!idNeedle && !nameLower) return undefined;

  const matchesBot = (b: Bot): boolean => {
    if (idNeedle && (b.id === idNeedle || b.name.trim().toLowerCase() === idNeedle.toLowerCase())) {
      return true;
    }
    if (nameLower && (b.id.toLowerCase() === nameLower || b.name.trim().toLowerCase() === nameLower)) {
      return true;
    }
    return false;
  };

  const thread = snap.threads.find((t) => t.id === threadId);
  const group = snap.groups.find(
    (g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId),
  );
  if (group) {
    const inRoom = snap.bots.find((b) => group.memberBotIds.includes(b.id) && matchesBot(b));
    if (inRoom) return inRoom;
  } else if (thread?.kind === "bot_dm") {
    const dmBot = snap.bots.find((b) => b.id === thread.targetId && matchesBot(b));
    if (dmBot) return dmBot;
  }
  return snap.bots.find(matchesBot);
}

type EnrichedCardStep = NonNullable<LiveTaskCardPayload["steps"]>[number];

function buildNormalizedWorkflowCardSteps(
  snap: Readonly<AppBootstrapSnapshot>,
  params: {
    threadId: string;
    leadBot?: Bot;
    fallbackLeadBotId: string;
    fallbackLeadBotName: string;
    mode: ProposedWorkflowMode;
    steps: ProposedWorkflowStepSpec[];
    initialRunningStepIds?: ReadonlySet<string>;
    markInitialRunning?: boolean;
    now: number;
  },
): EnrichedCardStep[] {
  let tempWorkerIndex = 0;
  const allGateSteps = params.steps.every((s) => s.nodeKind === "approval_gate");

  return params.steps.map((s, idx) => {
    const stepId = s.id ?? makeId("st");
    let assigneeKind: "bot" | "temp_worker" | "human";
    let assigneeBotId: string | null = null;
    let assigneeName: string | null = null;
    let model: string | null = s.model ?? null;
    let effort: string | null = s.effort ?? null;

    const matchedBot =
      s.assigneeKind === "human"
        ? undefined
        : findBotInRoomOrStore(snap, params.threadId, {
            botId: s.targetBotId,
            botName: s.targetBotName ?? (s.assigneeKind === "bot" ? s.assigneeName : undefined),
          });

    if (s.assigneeKind === "human") {
      assigneeKind = "human";
      assigneeBotId = null;
      assigneeName = s.assigneeName?.trim() || snap.me?.name || "你";
    } else if (matchedBot) {
      assigneeKind = "bot";
      assigneeBotId = matchedBot.id;
      assigneeName = s.assigneeName?.trim() || matchedBot.name;
      model = model ?? matchedBot.model ?? null;
      effort = effort ?? matchedBot.effortLevel ?? null;
    } else if (s.targetBotId?.trim() || s.targetBotName?.trim()) {
      assigneeKind = s.assigneeKind ?? "bot";
      assigneeBotId = s.targetBotId?.trim() || null;
      assigneeName =
        s.assigneeName?.trim() ||
        s.targetBotName?.trim().replace(/^@+/, "") ||
        params.fallbackLeadBotName;
      model = model ?? params.leadBot?.model ?? null;
      effort = effort ?? params.leadBot?.effortLevel ?? null;
    } else if (s.nodeKind === "approval_gate" && !s.assigneeKind) {
      assigneeKind = "human";
      assigneeBotId = null;
      assigneeName = s.assigneeName?.trim() || snap.me?.name || "你";
    } else if (
      s.assigneeKind === "temp_worker" ||
      (s.assigneeKind !== "bot" &&
        (params.mode === "parallel" ||
          params.mode === "self_claim" ||
          params.mode === "blind_arena"))
    ) {
      tempWorkerIndex += 1;
      assigneeKind = "temp_worker";
      assigneeBotId = null;
      assigneeName = s.assigneeName?.trim() || `临时工 #${tempWorkerIndex}`;
      model = model ?? params.leadBot?.model ?? null;
      effort = effort ?? params.leadBot?.effortLevel ?? null;
    } else {
      assigneeKind = "bot";
      assigneeBotId = params.leadBot?.id ?? params.fallbackLeadBotId;
      assigneeName = s.assigneeName?.trim() || params.leadBot?.name || params.fallbackLeadBotName;
      model = model ?? params.leadBot?.model ?? null;
      effort = effort ?? params.leadBot?.effortLevel ?? null;
    }

    const description = s.description?.trim() || s.instruction;
    const eligibleToStart = allGateSteps || s.nodeKind !== "approval_gate";
    const isInitialRunning =
      params.markInitialRunning === true &&
      eligibleToStart &&
      (params.initialRunningStepIds && params.initialRunningStepIds.size > 0
        ? params.initialRunningStepIds.has(stepId)
        : idx === 0);

    return {
      id: stepId,
      title: s.title,
      prompt: s.instruction,
      description,
      assigneeKind,
      assigneeBotId,
      assigneeName,
      model,
      effort,
      status: isInitialRunning ? "running" : "pending",
      ...(isInitialRunning ? { startedAt: params.now } : {}),
    };
  });
}

function buildWorkflowReviewGate(
  snap: Readonly<AppBootstrapSnapshot>,
  params: {
    threadId: string;
    spec: ProposedWorkflowSpec;
    leadBot?: Bot;
    fallbackLeadBotId: string;
    fallbackLeadBotName: string;
  },
): LiveTaskReviewGate | null {
  const verifyMode =
    params.spec.verifyMode ?? params.spec.steps.find((s) => s.verifyMode)?.verifyMode;
  if (verifyMode !== "independent" && verifyMode !== "self") {
    return null;
  }
  const verifyBotName =
    params.spec.verifyBotName ?? params.spec.steps.find((s) => s.verifyBotName)?.verifyBotName;
  const verifyModel =
    params.spec.verifyModel ?? params.spec.steps.find((s) => s.verifyModel)?.verifyModel;
  const maxRetries =
    params.spec.maxRetries ??
    params.spec.steps.find((s) => s.maxRetries !== undefined)?.maxRetries;
  const matchedReviewer = verifyBotName
    ? findBotInRoomOrStore(snap, params.threadId, { botName: verifyBotName })
    : undefined;

  if (verifyMode === "independent") {
    return {
      mode: "independent",
      reviewerBotId: matchedReviewer?.id ?? null,
      reviewerName: matchedReviewer?.name ?? verifyBotName ?? null,
      reviewerModel: verifyModel ?? matchedReviewer?.model ?? params.leadBot?.model ?? null,
      ...(maxRetries !== undefined ? { maxRetries } : {}),
      retryCount: 0,
      status: "pending",
      summary: null,
    };
  }

  return {
    mode: "self",
    reviewerBotId: matchedReviewer?.id ?? params.leadBot?.id ?? (params.fallbackLeadBotId || null),
    reviewerName:
      matchedReviewer?.name ??
      verifyBotName ??
      params.leadBot?.name ??
      (params.fallbackLeadBotName || null),
    reviewerModel: verifyModel ?? matchedReviewer?.model ?? params.leadBot?.model ?? null,
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    retryCount: 0,
    status: "pending",
    summary: null,
  };
}

function buildWorkflowApprovalGate(spec: ProposedWorkflowSpec): LiveTaskApprovalGate | null {
  const hasApprovalGateStep = spec.steps.some((s) => s.nodeKind === "approval_gate");
  const isRequired =
    spec.approvalRequired === true ||
    hasApprovalGateStep ||
    (spec.approvalRequired !== false && Boolean(spec.approvalPrompt?.trim()));
  if (!isRequired) {
    return null;
  }
  return {
    required: true,
    label: spec.approvalPrompt?.trim() || "交付前需你审批确认",
    approverUserId: null,
    status: "pending",
    decidedAt: null,
    feedback: null,
  };
}

function deriveWorkflowScopeSummary(
  spec: ProposedWorkflowSpec,
  cardSteps: EnrichedCardStep[],
  waves?: NormalizedWorkflowWave[],
): string {
  if (spec.scopeSummary?.trim()) {
    return spec.scopeSummary.trim();
  }
  const nonGateSteps = cardSteps.filter((_, idx) => spec.steps[idx]?.nodeKind !== "approval_gate");
  const execSteps = nonGateSteps.length > 0 ? nonGateSteps : cardSteps;
  const distinctBots = new Set(
    execSteps
      .filter((s) => s.assigneeKind === "bot")
      .map((s) => s.assigneeBotId || s.assigneeName)
      .filter(Boolean),
  );
  const tempWorkerCount = execSteps.filter((s) => s.assigneeKind === "temp_worker").length;

  switch (spec.mode) {
    case "blind_arena":
      return `${Math.max(2, execSteps.length)} 路盲选`;
    case "self_claim":
      return `${execSteps.length} 项自领任务池`;
    case "multi_bot": {
      if (distinctBots.size >= 2) {
        return `派给 ${distinctBots.size} 位成员`;
      }
      const singleName = execSteps.find((s) => s.assigneeKind === "bot")?.assigneeName;
      return singleName ? `派给 ${singleName}` : `派给 ${execSteps.length} 位成员`;
    }
    case "parallel": {
      if (waves && waves.length > 1) {
        return `${waves.length} 波次 · ${execSteps.length} 步协同`;
      }
      if (distinctBots.size >= 2 && tempWorkerCount === 0) {
        return `派给 ${distinctBots.size} 位成员`;
      }
      return `${Math.max(1, tempWorkerCount || execSteps.length)} 路并行`;
    }
    case "pipeline": {
      if (distinctBots.size >= 2) {
        return `派给 ${distinctBots.size} 位成员`;
      }
      return execSteps.length > 1 ? `${execSteps.length} 步串联推进` : "单人推进";
    }
    case "solo":
    default: {
      if (distinctBots.size >= 2) {
        return `派给 ${distinctBots.size} 位成员`;
      }
      return "单人推进";
    }
  }
}

const HOT_BUBBLE_ATTACH_LOOKBACK_MS = 30 * 60_000;

function isTransientPlaceholderLiveTaskCard(card: LiveTaskCardPayload | null | undefined): boolean {
  if (!card) return false;
  if (card.phase !== "running" && card.phase !== "dispatching") return false;
  if (card.proposedWorkflow) return false;
  if ((card.steps ?? []).some((s) => s.status === "done")) return false;
  if (Array.isArray(card.workers) && card.workers.length > 0) return false;
  if (Array.isArray(card.claimPool?.tasks) && card.claimPool.tasks.length > 0) return false;
  return true;
}

function findEligibleHotBubbleAttachTarget(
  threadMsgs: Message[],
  leadBotId: string,
  now: number,
): Message | undefined {
  // 1. Prefer an actively streaming bubble from leadBotId (within 30m or currently streaming)
  for (let i = threadMsgs.length - 1; i >= 0; i -= 1) {
    const m = threadMsgs[i]!;
    const isStreaming = (m as Message & { streaming?: boolean }).streaming === true;
    if (!isStreaming && now - m.createdAt > HOT_BUBBLE_ATTACH_LOOKBACK_MS) break;
    if (
      isStreaming &&
      m.role === "bot" &&
      m.senderBotId === leadBotId &&
      m.visibility !== "internal" &&
      !m.actionCard &&
      (!m.liveTaskCard || isTransientPlaceholderLiveTaskCard(m.liveTaskCard))
    ) {
      return m;
    }
  }

  // 2. Otherwise attach to the latest recent reply bubble from leadBotId after the last user message
  for (let i = threadMsgs.length - 1; i >= 0; i -= 1) {
    const m = threadMsgs[i]!;
    if (now - m.createdAt > HOT_BUBBLE_ATTACH_LOOKBACK_MS) break;
    if (m.role === "user") break;
    if (m.role === "bot" && m.senderBotId === leadBotId && m.visibility !== "internal") {
      if (!m.actionCard && (!m.liveTaskCard || isTransientPlaceholderLiveTaskCard(m.liveTaskCard))) {
        return m;
      }
      break;
    }
  }
  return undefined;
}

const MAX_INJECTED_SKILL_CHARS = 4000;

function collectStepSkillKeys(
  spec: ProposedWorkflowSpec,
  step?: ProposedWorkflowStepSpec,
): string[] {
  const keys: string[] = [];
  const pushAll = (arr?: string[]) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const k = String(item ?? "").trim();
      if (k && !keys.includes(k)) keys.push(k);
    }
  };
  pushAll(spec.skills);
  pushAll(spec.thinkingModules);
  if (step) {
    pushAll(step.skills);
    pushAll(step.thinkingModules);
  }
  return keys;
}

export function resolveSkillPromptBlocks(
  store: ThreePaceStore | undefined,
  skillKeys: string[],
  model?: string | null,
  engine?: AiEngineId | null,
): string {
  if (!skillKeys.length) return "";
  const allSkills = store ? (store.getSnapshotReadOnly().skills ?? []) : [];
  const matchedBlocks: string[] = [];
  const seenSkillIds = new Set<string>();
  const unresolved: string[] = [];

  for (const rawKey of skillKeys) {
    const needle = rawKey.trim().toLowerCase();
    if (!needle) continue;
    const found = allSkills.find(
      (sk) =>
        sk.id.trim().toLowerCase() === needle ||
        sk.slug.trim().toLowerCase() === needle ||
        sk.name.trim().toLowerCase() === needle,
    );
    if (!found) {
      unresolved.push(rawKey);
      continue;
    }
    if (seenSkillIds.has(found.id)) continue;
    seenSkillIds.add(found.id);
    const compiled = compileSkillForModel(found, model, engine).trim();
    if (!compiled) continue;
    const bounded =
      compiled.length > MAX_INJECTED_SKILL_CHARS
        ? `${compiled.slice(0, MAX_INJECTED_SKILL_CHARS).trimEnd()}\n... (truncated)`
        : compiled;
    matchedBlocks.push(`[Injected Skill: ${found.name} (${found.slug || found.id})]\n${bounded}`);
  }

  if (unresolved.length > 0 && matchedBlocks.length === 0) {
    return `[Thinking Modules / Skills: ${unresolved.join(", ")}]`;
  }
  if (unresolved.length > 0) {
    matchedBlocks.push(`[Additional Skills: ${unresolved.join(", ")}]`);
  }
  return matchedBlocks.join("\n\n");
}

function buildExecutionLifecycleDirectives(
  spec: ProposedWorkflowSpec,
  step?: ProposedWorkflowStepSpec,
): string[] {
  const directives: string[] = [];
  const planMode = step?.planMode ?? spec.planMode;
  const executeMode = step?.executeMode ?? spec.executeMode;
  const verifyMode = step?.verifyMode ?? spec.verifyMode;
  const verifyModel = step?.verifyModel ?? spec.verifyModel;
  const verifyBotName = step?.verifyBotName ?? spec.verifyBotName;
  const blindDecisionMode = step?.blindDecisionMode ?? spec.blindDecisionMode;
  const maxRetries = step?.maxRetries ?? spec.maxRetries;

  if (planMode === "design") {
    directives.push(
      "[Plan Mode: design] First perform a thorough read-only architecture/design pass covering module boundaries, contracts, and edge cases before writing code.",
    );
  } else if (planMode === "light") {
    directives.push(
      "[Plan Mode: light] Draft a concise implementation checklist before editing files.",
    );
  } else if (planMode === "skip") {
    directives.push("[Plan Mode: skip] Skip upfront design ceremony and proceed directly to execution.");
  }

  if (executeMode === "tdd") {
    directives.push(
      "[Execute Mode: tdd] Follow strict Red-Green-Refactor TDD: write failing tests first, implement the minimal passing solution, then refactor while keeping tests green.",
    );
  } else if (executeMode === "readonly") {
    directives.push(
      "[Execute Mode: readonly] Read-only analysis only: inspect, audit, and report findings without modifying workspace files.",
    );
  } else if (executeMode === "direct") {
    directives.push("[Execute Mode: direct] Implement changes directly and verify cleanly.");
  }

  if (verifyMode === "independent") {
    const verifier = [verifyBotName ? `bot=${verifyBotName}` : null, verifyModel ? `model=${verifyModel}` : null]
      .filter(Boolean)
      .join(", ");
    directives.push(
      `[Verify Mode: independent${verifier ? ` (${verifier})` : ""}] Prepare clear verification evidence and diff summary for independent review/verification.`,
    );
  } else if (verifyMode === "self") {
    directives.push(
      "[Verify Mode: self] Run self-verification (typecheck/tests/sanity checks) before finishing and report concrete results.",
    );
  }

  if (blindDecisionMode === "user_pick") {
    directives.push(
      "[Blind Decision Mode: user_pick] Present candidate outputs neutrally so the user can pick the winner.",
    );
  } else if (blindDecisionMode === "ai_auto") {
    directives.push(
      "[Blind Decision Mode: ai_auto] Evaluate candidate outputs objectively and select the strongest solution automatically.",
    );
  }

  if (typeof maxRetries === "number" && maxRetries > 0) {
    directives.push(
      `[Max Retries: ${maxRetries}] If verification fails, diagnose root cause and retry up to ${maxRetries} times before escalating.`,
    );
  }

  return directives;
}

export function buildCompiledWorkflowPrompt(
  spec: ProposedWorkflowSpec,
  store?: ThreePaceStore,
  leadBot?: Bot,
): string {
  const lines: string[] = [
    `[Compiled Workflow Execution · mode=${spec.mode}]`,
    `Title: ${spec.title}`,
  ];
  if (spec.summary) {
    lines.push(`Summary: ${spec.summary}`);
  }

  const topDirectives = buildExecutionLifecycleDirectives(spec);
  if (topDirectives.length > 0) {
    lines.push("", "Execution Lifecycle:", ...topDirectives);
  }

  const allSkillKeys: string[] = [];
  for (const k of collectStepSkillKeys(spec)) {
    if (!allSkillKeys.includes(k)) allSkillKeys.push(k);
  }
  for (const s of spec.steps) {
    for (const k of collectStepSkillKeys({ ...spec, skills: undefined, thinkingModules: undefined }, s)) {
      if (!allSkillKeys.includes(k)) allSkillKeys.push(k);
    }
  }
  const injectedSkillsBlock = resolveSkillPromptBlocks(
    store,
    allSkillKeys,
    leadBot?.model,
    leadBot?.engine,
  );
  if (injectedSkillsBlock) {
    lines.push("", injectedSkillsBlock);
  }

  lines.push("", "Steps:");
  for (let i = 0; i < spec.steps.length; i += 1) {
    const s = spec.steps[i]!;
    const meta: string[] = [];
    if (s.role) meta.push(`role=${s.role}`);
    if (s.nodeKind) meta.push(`kind=${s.nodeKind}`);
    if (s.model) meta.push(`model=${s.model}`);
    if (s.effort) meta.push(`effort=${s.effort}`);
    if (s.targetBotName) meta.push(`targetBot=${s.targetBotName}`);
    if (s.executeMode) meta.push(`execute=${s.executeMode}`);
    if (s.verifyMode) meta.push(`verify=${s.verifyMode}`);
    const stepSkills = [...(s.skills ?? []), ...(s.thinkingModules ?? [])];
    if (stepSkills.length) meta.push(`skills=${Array.from(new Set(stepSkills)).join(",")}`);
    const metaSuffix = meta.length > 0 ? ` (${meta.join(" · ")})` : "";
    lines.push(`${i + 1}. ${s.title}${metaSuffix}`);
    lines.push(`   ${s.instruction}`);
  }
  if (spec.notifyOnComplete) {
    const channels = [
      spec.notifyOnComplete.inbox ? "inbox" : null,
      spec.notifyOnComplete.push ? "push" : null,
      spec.notifyOnComplete.group ? "group" : null,
    ].filter(Boolean);
    if (channels.length > 0) {
      lines.push("", `Notify on complete: ${channels.join(", ")}`);
    }
  }
  lines.push(
    "",
    "You are executing this workflow as the background Worker. Own execution end-to-end, report clear final deliverables, and respect any approval_gate steps.",
  );
  return lines.join("\n");
}

function emitWorkflowCompletionNotifications(
  store: ThreePaceStore,
  spec: ProposedWorkflowSpec,
  threadId: string,
  leadBot: Bot,
  summaryText: string,
): void {
  const notify = spec.notifyOnComplete;
  if (!notify) return;
  const cleanSummary = summaryText.trim().slice(0, 400) || `工作流「${spec.title}」已完成`;

  if (notify.inbox) {
    store.mutate("workflow_inbox_notified", (draft) => {
      draft.inbox ??= [];
      const item: InboxItem = {
        id: makeId("inb"),
        kind: "script_routine_alert",
        title: `工作流已完成：${spec.title}`,
        body: cleanSummary,
        fromNodeId: draft.me.irohNodeId || "local",
        fromName: leadBot.name,
        status: "info",
        read: false,
        createdAt: Date.now(),
        bucket: "reminders",
        sourceChannel: "internal",
      };
      draft.inbox.unshift(item);
    });
  }

  if (notify.push) {
    void notifyPairedMobiles(
      {
        title: `工作流完成 · ${spec.title}`,
        body: cleanSummary.slice(0, 180),
        threadId,
        kind: "inbox",
      },
      { baseDir: store.dataDir },
    ).catch(() => {
      // ignore push errors
    });
  }
}

export interface ProposeWorkflowInput {
  threadId: string;
  botId?: string;
  spec: unknown;
}

export interface ProposeWorkflowResult {
  ok: boolean;
  status: number;
  error?: string;
  taskLineId?: string;
  cardMessageId?: string;
  liveTaskCard?: LiveTaskCardPayload;
}

export function proposeWorkflow(
  store: ThreePaceStore,
  input: ProposeWorkflowInput,
): ProposeWorkflowResult {
  const threadId = String(input.threadId ?? "").trim();
  if (!threadId) {
    return { ok: false, status: 400, error: "threadId 不能为空" };
  }
  const snap = store.getSnapshotReadOnly();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) {
    return { ok: false, status: 404, error: `Thread not found: ${threadId}` };
  }

  const normalized = normalizeProposedWorkflowSpec(input.spec);
  if (!normalized.ok) {
    return { ok: false, status: 400, error: normalized.error };
  }
  const spec = normalized.spec;
  const leadBot = resolveLeadBot(store, threadId, input.botId);
  const leadBotId = leadBot?.id ?? (input.botId?.trim() || "bot_system");
  const leadBotName = leadBot?.name ?? "AI";

  const now = Date.now();
  const taskLineId = makeId("tl");
  let cardMessageId = makeId("msg");
  const cardMode = mapProposedModeToCardMode(spec.mode);

  const cardSteps = buildNormalizedWorkflowCardSteps(snap, {
    threadId,
    leadBot,
    fallbackLeadBotId: leadBotId,
    fallbackLeadBotName: leadBotName,
    mode: spec.mode,
    steps: spec.steps,
    markInitialRunning: false,
    now,
  });
  const reviewGate = buildWorkflowReviewGate(snap, {
    threadId,
    spec,
    leadBot,
    fallbackLeadBotId: leadBotId,
    fallbackLeadBotName: leadBotName,
  });
  const approvalGate = buildWorkflowApprovalGate(spec);
  const scopeSummary = deriveWorkflowScopeSummary(spec, cardSteps, normalized.waves);

  const liveTaskCard: LiveTaskCardPayload = {
    taskLineId,
    mode: cardMode,
    specEnabled: true,
    approvalRequired: Boolean(approvalGate?.required),
    phase: "proposed",
    leadBotId,
    title: spec.title,
    startedAt: now,
    updatedAt: now,
    scopeSummary,
    steps: cardSteps,
    reviewGate,
    approvalGate,
    proposedWorkflow: spec,
  };

  const fallbackProposalText = spec.summary
    ? `${spec.title} — ${spec.summary}`
    : `待开工工作流：${spec.title}`;

  let emittedMsg: Message | undefined;

  store.mutate("workflow_proposed", (draft, helpers) => {
    draft.taskLines ??= [];
    const threadMsgs = (draft.messagesByThread[threadId] ??= []);

    // Single-Bubble HotBubble Proposal: look back up to 30m for streaming or recent unfinalized lead-bot bubble
    const attachTarget = findEligibleHotBubbleAttachTarget(threadMsgs, leadBotId, now);

    if (attachTarget) {
      const transientTlId = isTransientPlaceholderLiveTaskCard(attachTarget.liveTaskCard)
        ? attachTarget.liveTaskCard?.taskLineId
        : undefined;
      if (transientTlId && transientTlId !== taskLineId) {
        draft.taskLines = draft.taskLines.filter((t) => t.id !== transientTlId);
      }
      const isAttachStreaming = (attachTarget as Message & { streaming?: boolean }).streaming === true;
      if (isAttachStreaming && attachTarget.kind === "task_card") {
        attachTarget.kind = "text";
      }
      cardMessageId = attachTarget.id;
      attachTarget.liveTaskCard = structuredClone(liveTaskCard);
      if (!isAttachStreaming && !attachTarget.text.trim()) {
        attachTarget.text = fallbackProposalText;
      }
      helpers.emitMessage(attachTarget);
      emittedMsg = structuredClone(attachTarget);
    } else {
      const cardMsg: Message = {
        id: cardMessageId,
        threadId,
        role: "bot",
        senderBotId: leadBotId,
        senderName: leadBotName,
        kind: "task_card",
        text: fallbackProposalText,
        liveTaskCard: structuredClone(liveTaskCard),
        createdAt: now,
      };
      threadMsgs.push(cardMsg);
      const t = draft.threads.find((th) => th.id === threadId);
      if (t) {
        t.hidden = false;
        t.lastMessagePreview = cardMsg.text.slice(0, 120);
        t.lastMessageAt = now;
      }
      helpers.emitMessage(cardMsg);
      emittedMsg = structuredClone(cardMsg);
    }

    const taskLine: TaskLineItem = {
      id: taskLineId,
      threadId,
      title: spec.title,
      status: "waiting_user",
      leadBotId,
      steps: cardSteps.map((s) => ({
        id: s.id,
        title: s.title,
        status: "pending",
        assigneeName: s.assigneeName ?? leadBotName,
      })),
      subagents: [],
      liveTaskCard: structuredClone(liveTaskCard),
      cardMessageId,
      createdAt: now,
      updatedAt: now,
    };
    draft.taskLines.unshift(taskLine);
  });

  if (emittedMsg) {
    pushMessageToP2pIfRegistered(store, threadId, emittedMsg);
  }

  return {
    ok: true,
    status: 200,
    taskLineId,
    cardMessageId,
    liveTaskCard,
  };
}

export interface PatchProposedWorkflowResult {
  ok: boolean;
  status: number;
  error?: string;
  taskLineId?: string;
  cardMessageId?: string;
  proposedWorkflow?: ProposedWorkflowSpec;
  liveTaskCard?: LiveTaskCardPayload;
}

export function patchProposedWorkflow(
  store: ThreePaceStore,
  taskLineId: string,
  patch: Record<string, unknown>,
): PatchProposedWorkflowResult {
  const preSnap = store.getSnapshotReadOnly();
  const existingTl = (preSnap.taskLines ?? []).find((t) => t.id === taskLineId);
  if (!existingTl) {
    return { ok: false, status: 404, error: `Proposed workflow not found: ${taskLineId}` };
  }
  const existingCard = existingTl.liveTaskCard;
  if (!existingCard || existingCard.phase !== "proposed") {
    return {
      ok: false,
      status: 400,
      error: `工作流当前状态为 ${existingCard?.phase ?? existingTl.status}，仅支持在待开工 (proposed) 状态下编辑`,
    };
  }

  const baseSpec: ProposedWorkflowSpec = existingCard.proposedWorkflow ?? {
    mode: "solo",
    title: existingCard.title,
    steps: (existingCard.steps ?? []).map((s) => ({
      id: s.id,
      title: s.title,
      instruction: s.prompt ?? s.title,
      ...(s.description ? { description: s.description } : {}),
      ...(s.assigneeKind ? { assigneeKind: s.assigneeKind } : {}),
      ...(s.assigneeName ? { assigneeName: s.assigneeName } : {}),
      ...(s.assigneeBotId ? { targetBotId: s.assigneeBotId } : {}),
      ...(s.model ? { model: s.model } : {}),
      ...(s.effort ? { effort: s.effort } : {}),
    })),
  };

  const sourceObj =
    patch.proposedWorkflow && typeof patch.proposedWorkflow === "object"
      ? (patch.proposedWorkflow as Record<string, unknown>)
      : patch.workflow && typeof patch.workflow === "object"
        ? (patch.workflow as Record<string, unknown>)
        : patch;

  const mergedRaw = {
    mode: sourceObj.mode ?? baseSpec.mode,
    title: sourceObj.title ?? baseSpec.title,
    summary: sourceObj.summary !== undefined ? sourceObj.summary : baseSpec.summary,
    steps: Array.isArray(sourceObj.steps) ? sourceObj.steps : baseSpec.steps,
    waves: Array.isArray(sourceObj.waves) ? sourceObj.waves : baseSpec.waves,
    notifyOnComplete:
      sourceObj.notifyOnComplete !== undefined
        ? sourceObj.notifyOnComplete
        : baseSpec.notifyOnComplete,
    blindDecisionMode:
      sourceObj.blindDecisionMode !== undefined
        ? sourceObj.blindDecisionMode
        : baseSpec.blindDecisionMode,
    planMode: sourceObj.planMode !== undefined ? sourceObj.planMode : baseSpec.planMode,
    executeMode: sourceObj.executeMode !== undefined ? sourceObj.executeMode : baseSpec.executeMode,
    verifyMode: sourceObj.verifyMode !== undefined ? sourceObj.verifyMode : baseSpec.verifyMode,
    verifyModel: sourceObj.verifyModel !== undefined ? sourceObj.verifyModel : baseSpec.verifyModel,
    verifyBotName:
      sourceObj.verifyBotName !== undefined ? sourceObj.verifyBotName : baseSpec.verifyBotName,
    maxRetries: sourceObj.maxRetries !== undefined ? sourceObj.maxRetries : baseSpec.maxRetries,
    approvalRequired:
      sourceObj.approvalRequired !== undefined
        ? sourceObj.approvalRequired
        : baseSpec.approvalRequired,
    approvalPrompt:
      sourceObj.approvalPrompt !== undefined ? sourceObj.approvalPrompt : baseSpec.approvalPrompt,
    scopeSummary:
      sourceObj.scopeSummary !== undefined ? sourceObj.scopeSummary : baseSpec.scopeSummary,
    skills: sourceObj.skills !== undefined ? sourceObj.skills : baseSpec.skills,
    thinkingModules:
      sourceObj.thinkingModules !== undefined
        ? sourceObj.thinkingModules
        : baseSpec.thinkingModules,
  };

  const normalized = normalizeProposedWorkflowSpec(mergedRaw);
  if (!normalized.ok) {
    return { ok: false, status: 400, error: normalized.error };
  }
  const nextSpec = normalized.spec;
  const now = Date.now();
  const nextCardMode = mapProposedModeToCardMode(nextSpec.mode);

  let updatedCard: LiveTaskCardPayload | undefined;
  let updatedMsg: Message | undefined;
  let threadId = existingTl.threadId;

  store.mutate("workflow_proposed_patched", (draft, helpers) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
    if (!tl || !tl.liveTaskCard) return;
    threadId = tl.threadId;
    const leadBot = draft.bots.find((b) => b.id === tl.leadBotId);
    const leadBotName = leadBot?.name ?? "AI";
    const nextCardSteps = buildNormalizedWorkflowCardSteps(draft, {
      threadId: tl.threadId,
      leadBot,
      fallbackLeadBotId: tl.leadBotId,
      fallbackLeadBotName: leadBotName,
      mode: nextSpec.mode,
      steps: nextSpec.steps,
      markInitialRunning: false,
      now,
    });
    const reviewGate = buildWorkflowReviewGate(draft, {
      threadId: tl.threadId,
      spec: nextSpec,
      leadBot,
      fallbackLeadBotId: tl.leadBotId,
      fallbackLeadBotName: leadBotName,
    });
    const approvalGate = buildWorkflowApprovalGate(nextSpec);
    const scopeSummary = deriveWorkflowScopeSummary(nextSpec, nextCardSteps, normalized.waves);

    tl.title = nextSpec.title;
    tl.updatedAt = now;
    tl.steps = nextCardSteps.map((s) => ({
      id: s.id,
      title: s.title,
      status: "pending",
      assigneeName: s.assigneeName ?? leadBotName,
    }));
    tl.liveTaskCard = {
      ...tl.liveTaskCard,
      mode: nextCardMode,
      approvalRequired: Boolean(approvalGate?.required),
      title: nextSpec.title,
      scopeSummary,
      steps: nextCardSteps,
      reviewGate,
      approvalGate,
      proposedWorkflow: nextSpec,
      updatedAt: now,
    };
    updatedCard = structuredClone(tl.liveTaskCard);

    const msgs = draft.messagesByThread[tl.threadId] ?? [];
    const cardMsg =
      (tl.cardMessageId ? msgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
      msgs.find((m) => m.liveTaskCard?.taskLineId === taskLineId);
    if (cardMsg) {
      const isStreaming = (cardMsg as Message & { streaming?: boolean }).streaming === true;
      if (!isStreaming && (cardMsg.kind === "task_card" || !cardMsg.text.trim())) {
        cardMsg.text = nextSpec.summary
          ? `${nextSpec.title} — ${nextSpec.summary}`
          : `待开工工作流：${nextSpec.title}`;
      }
      cardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
      helpers.emitMessage(cardMsg);
      updatedMsg = structuredClone(cardMsg);
    }
  });

  if (updatedMsg && threadId) {
    pushMessageToP2pIfRegistered(store, threadId, updatedMsg);
  }

  return {
    ok: true,
    status: 200,
    taskLineId,
    cardMessageId: updatedMsg?.id ?? existingTl.cardMessageId ?? undefined,
    proposedWorkflow: nextSpec,
    liveTaskCard: updatedCard,
  };
}

export interface CompileAndDispatchInput {
  threadId: string;
  botId?: string;
  spec: unknown;
  forceExecute?: boolean;
  existingTaskLineId?: string;
  triggerAsync?: boolean;
  customWorkerRunner?: WorkerCustomRunner;
  leadCustomRunner?: LeadDeliveryCustomRunner;
}

function reconcileHotBubbleAfterSpawnWorkers(
  store: ThreePaceStore,
  params: {
    threadId: string;
    taskLineId: string;
    anchorCardMessageId: string;
    baseCard: LiveTaskCardPayload;
  },
): LiveTaskCardPayload | undefined {
  let mergedCardOut: LiveTaskCardPayload | undefined;
  const updatedMsg = store.mutate("workflow_spawn_card_reconciled", (draft, helpers) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === params.taskLineId);
    if (!tl) return null;
    const currentCard = tl.liveTaskCard;
    const mergedCard: LiveTaskCardPayload = {
      ...params.baseCard,
      ...(currentCard ?? {}),
      mode: currentCard?.mode ?? params.baseCard.mode,
      specEnabled: true,
      approvalRequired: params.baseCard.approvalRequired,
      phase: "running",
      title: params.baseCard.title,
      scopeSummary: params.baseCard.scopeSummary ?? currentCard?.scopeSummary ?? null,
      steps: params.baseCard.steps ?? currentCard?.steps,
      reviewGate: params.baseCard.reviewGate ?? currentCard?.reviewGate ?? null,
      approvalGate: params.baseCard.approvalGate ?? currentCard?.approvalGate ?? null,
      proposedWorkflow: params.baseCard.proposedWorkflow ?? currentCard?.proposedWorkflow,
      updatedAt: Date.now(),
    };
    tl.liveTaskCard = structuredClone(mergedCard);
    mergedCardOut = structuredClone(mergedCard);

    const list = (draft.messagesByThread[params.threadId] ??= []);
    const anchorMsg = params.anchorCardMessageId
      ? list.find((m) => m.id === params.anchorCardMessageId)
      : undefined;

    if (anchorMsg) {
      draft.messagesByThread[params.threadId] = list.filter(
        (m) =>
          m.id === anchorMsg.id ||
          !(m.kind === "task_card" && m.liveTaskCard?.taskLineId === params.taskLineId),
      );
      tl.cardMessageId = anchorMsg.id;
      anchorMsg.liveTaskCard = structuredClone(mergedCard);
      helpers.emitMessage(anchorMsg);
      return structuredClone(anchorMsg);
    }

    const fallbackMsg = list.find((m) => m.liveTaskCard?.taskLineId === params.taskLineId);
    if (fallbackMsg) {
      tl.cardMessageId = fallbackMsg.id;
      fallbackMsg.liveTaskCard = structuredClone(mergedCard);
      helpers.emitMessage(fallbackMsg);
      return structuredClone(fallbackMsg);
    }
    return null;
  });

  if (updatedMsg) {
    pushMessageToP2pIfRegistered(store, params.threadId, updatedMsg);
  }
  return mergedCardOut;
}

function settleWorkflowExecutionOutcome(
  store: ThreePaceStore,
  params: {
    threadId: string;
    taskLineId: string;
    anchorCardMessageId?: string;
    spec: ProposedWorkflowSpec;
    leadBot: Bot;
    aborted: boolean;
    finalText: string;
  },
): { pausedForApproval: boolean; updatedMessage: Message | null } {
  const doneAt = Date.now();
  const isErr = params.aborted || /^\s*\[(error|failed)\]/i.test(params.finalText);
  let pausedForApproval = false;

  const updatedMsg = store.mutate("workflow_compiled_settled", (draft, helpers) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === params.taskLineId);
    if (!tl) return null;

    const approvalGate = tl.liveTaskCard?.approvalGate;
    const requiresHumanApproval =
      !isErr && Boolean(approvalGate?.required) && approvalGate?.status !== "approved";

    const gateStepIds = new Set(
      params.spec.steps
        .filter((s) => s.nodeKind === "approval_gate")
        .map((s) => s.id)
        .filter((id): id is string => Boolean(id)),
    );

    if (requiresHumanApproval && tl.liveTaskCard) {
      pausedForApproval = true;
      tl.status = "waiting_user";
      tl.completedAt = null;
      tl.updatedAt = doneAt;

      for (const st of tl.steps ?? []) {
        if (gateStepIds.has(st.id)) {
          st.status = "pending";
        } else if (st.status === "pending" || st.status === "running") {
          st.status = "done";
        }
      }
      const total = tl.steps?.length ?? 0;
      if (total > 0) {
        const doneCount = tl.steps.filter((s) => s.status === "done").length;
        tl.progressPct = Math.round((doneCount / total) * 100);
      }

      tl.liveTaskCard.phase = "awaiting_approval";
      tl.liveTaskCard.approvalRequired = true;
      tl.liveTaskCard.updatedAt = doneAt;
      tl.liveTaskCard.approvalGate = {
        ...tl.liveTaskCard.approvalGate!,
        required: true,
        status: "waiting",
      };
      if (tl.liveTaskCard.reviewGate) {
        tl.liveTaskCard.reviewGate = {
          ...tl.liveTaskCard.reviewGate,
          status: "passed",
        };
      }
      for (const cs of tl.liveTaskCard.steps ?? []) {
        if (gateStepIds.has(cs.id)) {
          cs.status = "pending";
        } else if (cs.status === "pending" || cs.status === "running") {
          cs.status = "done";
          cs.completedAt = cs.completedAt ?? doneAt;
        }
      }

      upsertTaskNeedsYouInDraft(draft, {
        taskLineId: params.taskLineId,
        kind: "approval",
        threadId: params.threadId,
        botId: params.leadBot.id,
        botName: params.leadBot.name,
        title: tl.liveTaskCard.title || tl.title,
        createdAt: doneAt,
      });
    } else {
      removeTaskNeedsYouInDraft(draft, params.taskLineId);
      tl.status = isErr ? "failed" : "done";
      tl.progressPct = 100;
      tl.completedAt = doneAt;
      tl.updatedAt = doneAt;
      for (const st of tl.steps ?? []) {
        if (st.status === "pending" || st.status === "running") {
          st.status = isErr ? "blocked" : "done";
        }
      }
      if (tl.liveTaskCard) {
        tl.liveTaskCard.phase = params.aborted ? "cancelled" : "completed";
        tl.liveTaskCard.updatedAt = doneAt;
        if (tl.liveTaskCard.reviewGate) {
          tl.liveTaskCard.reviewGate = {
            ...tl.liveTaskCard.reviewGate,
            status: isErr ? "failed" : "passed",
          };
        }
        for (const cs of tl.liveTaskCard.steps ?? []) {
          if (cs.status === "pending" || cs.status === "running") {
            cs.status = isErr ? "failed" : "done";
            cs.completedAt = cs.completedAt ?? doneAt;
          }
        }
      }
    }

    const msgs = draft.messagesByThread[params.threadId] ?? [];
    const primaryCardMsg =
      (params.anchorCardMessageId
        ? msgs.find((m) => m.id === params.anchorCardMessageId)
        : undefined) ??
      (tl.cardMessageId ? msgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
      msgs.find((m) => m.liveTaskCard?.taskLineId === params.taskLineId);

    if (primaryCardMsg && tl.liveTaskCard) {
      for (const m of msgs) {
        if (m.id !== primaryCardMsg.id && m.liveTaskCard?.taskLineId === params.taskLineId) {
          delete m.liveTaskCard;
          helpers.emitMessage(m);
        }
      }
      tl.cardMessageId = primaryCardMsg.id;
      primaryCardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
      helpers.emitMessage(primaryCardMsg);
      return structuredClone(primaryCardMsg);
    }
    return null;
  });

  if (updatedMsg) {
    pushMessageToP2pIfRegistered(store, params.threadId, updatedMsg);
  }
  if (!pausedForApproval && !params.aborted && !isErr) {
    emitWorkflowCompletionNotifications(
      store,
      params.spec,
      params.threadId,
      params.leadBot,
      params.finalText,
    );
  }
  return { pausedForApproval, updatedMessage: updatedMsg };
}

function updateWaveStepsInTaskCard(
  store: ThreePaceStore,
  threadId: string,
  taskLineId: string,
  stepStatuses: Map<string, "pending" | "running" | "done" | "blocked">,
): void {
  const now = Date.now();
  const updatedCardMsg = store.mutate("workflow_wave_steps_updated", (draft, helpers) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
    if (!tl) return null;
    for (const s of tl.steps ?? []) {
      const next = stepStatuses.get(s.id);
      if (next) s.status = next;
    }
    if (tl.liveTaskCard?.steps) {
      for (const cs of tl.liveTaskCard.steps) {
        const next = stepStatuses.get(cs.id);
        if (next) {
          cs.status = next;
          if (next === "running" && !cs.startedAt) cs.startedAt = now;
          if ((next === "done" || next === "blocked") && !cs.completedAt) cs.completedAt = now;
        }
      }
      tl.liveTaskCard.updatedAt = now;
    }
    const total = tl.steps?.length ?? 0;
    if (total > 0) {
      const finished = tl.steps.filter((s) => s.status === "done" || s.status === "blocked").length;
      tl.progressPct = Math.round((finished / total) * 100);
    }
    tl.updatedAt = now;
    const msgs = draft.messagesByThread[threadId] ?? [];
    const cardMsg =
      (tl.cardMessageId ? msgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
      msgs.find((m) => m.liveTaskCard?.taskLineId === taskLineId);
    if (cardMsg && tl.liveTaskCard) {
      cardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
      helpers.emitMessage(cardMsg);
      return structuredClone(cardMsg);
    }
    return null;
  });
  if (updatedCardMsg) {
    pushMessageToP2pIfRegistered(store, threadId, updatedCardMsg);
  }
}

function dispatchWorkflowWavesSequentially(
  store: ThreePaceStore,
  params: {
    threadId: string;
    leadBot: Bot;
    taskLineId: string;
    anchorCardMessageId: string;
    baseCard: LiveTaskCardPayload;
    spec: ProposedWorkflowSpec;
    waves: NormalizedWorkflowWave[];
    triggerAsync?: boolean;
    customWorkerRunner?: WorkerCustomRunner;
    leadCustomRunner?: LeadDeliveryCustomRunner;
  },
): void {
  const {
    threadId,
    leadBot,
    taskLineId,
    anchorCardMessageId,
    baseCard,
    spec,
    waves,
    triggerAsync,
    customWorkerRunner,
    leadCustomRunner,
  } = params;

  const accumulatedWaveSummaries: string[] = [];
  const hasApprovalGate = Boolean(baseCard.approvalGate?.required);

  const isTaskCancelledOrDone = (): boolean => {
    const tl = (store.getSnapshotReadOnly().taskLines ?? []).find((t) => t.id === taskLineId);
    if (!tl) return true;
    return (
      tl.status === "failed" ||
      tl.status === "done" ||
      tl.liveTaskCard?.phase === "completed" ||
      tl.liveTaskCard?.phase === "cancelled"
    );
  };

  const buildStepTaskPrompt = (step: NormalizedWorkflowWaveStep): string => {
    const parts: string[] = [];
    const lifecycleDirectives = buildExecutionLifecycleDirectives(spec, step);
    if (lifecycleDirectives.length > 0) {
      parts.push(lifecycleDirectives.join("\n"));
    }
    const skillBlock = resolveSkillPromptBlocks(
      store,
      collectStepSkillKeys(spec, step),
      step.model ?? leadBot.model,
      step.engine ?? leadBot.engine,
    );
    if (skillBlock) {
      parts.push(skillBlock);
    }
    if (accumulatedWaveSummaries.length > 0) {
      parts.push(`[Previous Wave Outputs]\n${accumulatedWaveSummaries.join("\n\n").slice(0, 6000)}`);
    }
    parts.push(step.instruction);
    return parts.join("\n\n");
  };

  const finalizeFinalWave = (allFailed: boolean): void => {
    const summaryText = accumulatedWaveSummaries.join("\n").slice(0, 400);
    if (hasApprovalGate) {
      settleWorkflowExecutionOutcome(store, {
        threadId,
        taskLineId,
        anchorCardMessageId,
        spec,
        leadBot,
        aborted: allFailed,
        finalText: summaryText,
      });
      return;
    }
    if (baseCard.reviewGate) {
      store.mutate("workflow_wave_review_passed", (draft) => {
        const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
        if (tl?.liveTaskCard?.reviewGate) {
          tl.liveTaskCard.reviewGate.status = allFailed ? "failed" : "passed";
        }
      });
    }
    emitWorkflowCompletionNotifications(store, spec, threadId, leadBot, summaryText);
  };

  const runUnit = (waveIdx: number, seqStepIdx: number): void => {
    if (waveIdx >= waves.length || isTaskCancelledOrDone()) return;
    const wave = waves[waveIdx]!;
    const isFinalWave = waveIdx === waves.length - 1;

    if (wave.mode === "sequential") {
      const step = wave.steps[seqStepIdx];
      if (!step) {
        runUnit(waveIdx + 1, 0);
        return;
      }
      if (step.nodeKind === "approval_gate") {
        if (isFinalWave && seqStepIdx === wave.steps.length - 1) {
          finalizeFinalWave(false);
        } else if (seqStepIdx + 1 < wave.steps.length) {
          runUnit(waveIdx, seqStepIdx + 1);
        } else {
          runUnit(waveIdx + 1, 0);
        }
        return;
      }
      const isVeryLastUnit = isFinalWave && seqStepIdx === wave.steps.length - 1;
      updateWaveStepsInTaskCard(store, threadId, taskLineId, new Map([[step.id, "running"]]));
      spawnWorkers(store, {
        parentThreadId: threadId,
        fromBotId: leadBot.id,
        mode: "parallel",
        title: spec.title,
        taskLineId,
        approved: true,
        approvalRequired: false,
        workers: [
          {
            role: step.role || step.title,
            ...(step.engine ? { engine: step.engine } : {}),
            model: step.model,
            effortLevel: step.effort as Bot["effortLevel"],
            task: buildStepTaskPrompt(step),
          },
        ],
        triggerAsync,
        customWorkerRunner,
        leadCustomRunner,
        suppressLeadResume: !isVeryLastUnit || hasApprovalGate,
        onBatchComplete: (outcomes) => {
          const outcome = outcomes[0];
          const nextStatus = outcome?.status === "failed" ? "blocked" : "done";
          updateWaveStepsInTaskCard(store, threadId, taskLineId, new Map([[step.id, nextStatus]]));
          if (outcome) {
            accumulatedWaveSummaries.push(
              `[Wave ${wave.index} · ${wave.name} · ${step.role || step.title}] (${outcome.status})\n${outcome.output.slice(0, 1500)}`,
            );
          }
          if (isVeryLastUnit) {
            finalizeFinalWave(outcome?.status === "failed");
          } else if (seqStepIdx + 1 < wave.steps.length) {
            runUnit(waveIdx, seqStepIdx + 1);
          } else {
            runUnit(waveIdx + 1, 0);
          }
        },
      });
      reconcileHotBubbleAfterSpawnWorkers(store, {
        threadId,
        taskLineId,
        anchorCardMessageId,
        baseCard,
      });
      return;
    }

    // Parallel wave: run all non-gate steps in this wave concurrently, then advance to next wave
    const execWaveSteps = wave.steps.filter((s) => s.nodeKind !== "approval_gate");
    if (execWaveSteps.length === 0) {
      if (isFinalWave) {
        finalizeFinalWave(false);
      } else {
        runUnit(waveIdx + 1, 0);
      }
      return;
    }
    const startMap = new Map<string, "running">();
    for (const s of execWaveSteps) {
      startMap.set(s.id, "running");
    }
    updateWaveStepsInTaskCard(store, threadId, taskLineId, startMap);

    spawnWorkers(store, {
      parentThreadId: threadId,
      fromBotId: leadBot.id,
      mode: "parallel",
      title: spec.title,
      taskLineId,
      approved: true,
      approvalRequired: false,
      workers: execWaveSteps.map((s) => ({
        role: s.role || s.title,
        ...(s.engine ? { engine: s.engine } : {}),
        model: s.model,
        effortLevel: s.effort as Bot["effortLevel"],
        task: buildStepTaskPrompt(s),
      })),
      triggerAsync,
      customWorkerRunner,
      leadCustomRunner,
      suppressLeadResume: !isFinalWave || hasApprovalGate,
      onBatchComplete: (outcomes) => {
        const doneMap = new Map<string, "done" | "blocked">();
        for (let i = 0; i < execWaveSteps.length; i += 1) {
          const st = execWaveSteps[i]!;
          const out = outcomes[i];
          doneMap.set(st.id, out?.status === "failed" ? "blocked" : "done");
          if (out) {
            accumulatedWaveSummaries.push(
              `[Wave ${wave.index} · ${wave.name} · ${st.role || st.title}] (${out.status})\n${out.output.slice(0, 1500)}`,
            );
          }
        }
        updateWaveStepsInTaskCard(store, threadId, taskLineId, doneMap);
        if (isFinalWave) {
          const allFailed =
            outcomes.length > 0 && outcomes.every((o) => o.status === "failed");
          finalizeFinalWave(allFailed);
        } else {
          runUnit(waveIdx + 1, 0);
        }
      },
    });
    reconcileHotBubbleAfterSpawnWorkers(store, {
      threadId,
      taskLineId,
      anchorCardMessageId,
      baseCard,
    });
  };

  runUnit(0, 0);
}

export interface CompileAndDispatchResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  taskLineId?: string;
  cardMessageId?: string;
  mode?: ProposedWorkflowMode;
  liveTaskCard?: LiveTaskCardPayload;
}

export function compileAndDispatchWorkflow(
  store: ThreePaceStore,
  input: CompileAndDispatchInput,
): CompileAndDispatchResult {
  const threadId = String(input.threadId ?? "").trim();
  if (!threadId) {
    return { ok: false, status: 400, error: "threadId 不能为空" };
  }
  const snap = store.getSnapshotReadOnly();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) {
    return { ok: false, status: 404, error: `Thread not found: ${threadId}` };
  }

  // Hard Discuss-Mode Guard
  const wfSnap = resolveTurnWorkflowSnapshot(snap as AppBootstrapSnapshot, threadId);
  if (wfSnap.workflowTopMode === "discuss" && input.forceExecute !== true) {
    return {
      ok: false,
      status: 409,
      code: "DISCUSS_MODE_DISPATCH_BLOCKED",
      error:
        "当前处于讨论模式（禁止直接派单）。请先与用户确认需求，需求清晰后调用 propose_workflow 生成待开工工作流卡片。",
    };
  }

  const normalized = normalizeProposedWorkflowSpec(input.spec);
  if (!normalized.ok) {
    return { ok: false, status: 400, error: normalized.error };
  }
  const spec = normalized.spec;
  const waves = normalized.waves;
  const leadBot = resolveLeadBot(store, threadId, input.botId);
  if (!leadBot) {
    return { ok: false, status: 400, error: "未找到可用的执行 Bot" };
  }

  const now = Date.now();
  const cardMode = waves && waves.length > 0 ? "parallel" : mapProposedModeToCardMode(spec.mode);
  const taskLineId = input.existingTaskLineId?.trim() || makeId("tl");

  const initialRunningStepIds = new Set<string>();
  if (waves && waves.length > 0) {
    const firstWave = waves[0]!;
    if (firstWave.mode === "sequential") {
      const firstExec = firstWave.steps.find((st) => st.nodeKind !== "approval_gate") ?? firstWave.steps[0];
      if (firstExec) initialRunningStepIds.add(firstExec.id);
    } else {
      for (const st of firstWave.steps) {
        if (st.nodeKind !== "approval_gate") initialRunningStepIds.add(st.id);
      }
    }
  } else if (spec.mode === "parallel" || spec.mode === "blind_arena") {
    for (const st of spec.steps) {
      if (st.id && st.nodeKind !== "approval_gate") initialRunningStepIds.add(st.id);
    }
  } else {
    const firstExec = spec.steps.find((st) => st.nodeKind !== "approval_gate") ?? spec.steps[0];
    if (firstExec?.id) {
      initialRunningStepIds.add(firstExec.id);
    }
  }

  let cardMessageId = "";
  let createdCardMsg: Message | undefined;
  let finalCard: LiveTaskCardPayload | undefined;

  store.mutate("workflow_compiled_and_dispatched", (draft, helpers) => {
    draft.taskLines ??= [];
    const existingTl = input.existingTaskLineId
      ? draft.taskLines.find((t) => t.id === taskLineId)
      : undefined;
    const prevCard = existingTl?.liveTaskCard;

    const computedSteps = buildNormalizedWorkflowCardSteps(draft, {
      threadId,
      leadBot,
      fallbackLeadBotId: leadBot.id,
      fallbackLeadBotName: leadBot.name,
      mode: spec.mode,
      steps: spec.steps,
      initialRunningStepIds,
      markInitialRunning: true,
      now,
    });

    const prevStepsById = new Map((prevCard?.steps ?? []).map((s) => [s.id, s]));
    const cardSteps: EnrichedCardStep[] = computedSteps.map((cs) => {
      const prevStep = prevStepsById.get(cs.id);
      if (!prevStep) return cs;
      return {
        ...cs,
        description: cs.description ?? prevStep.description,
        assigneeKind: cs.assigneeKind ?? prevStep.assigneeKind,
        assigneeBotId: cs.assigneeBotId ?? prevStep.assigneeBotId ?? null,
        assigneeName: cs.assigneeName ?? prevStep.assigneeName ?? null,
        model: cs.model ?? prevStep.model ?? null,
        effort: cs.effort ?? prevStep.effort ?? null,
      };
    });

    const computedReviewGate = buildWorkflowReviewGate(draft, {
      threadId,
      spec,
      leadBot,
      fallbackLeadBotId: leadBot.id,
      fallbackLeadBotName: leadBot.name,
    });
    const reviewGate: LiveTaskReviewGate | null = computedReviewGate
      ? {
          ...computedReviewGate,
          retryCount: prevCard?.reviewGate?.retryCount ?? 0,
          status: "pending",
        }
      : prevCard?.reviewGate
        ? {
            ...structuredClone(prevCard.reviewGate),
            status: "pending",
          }
        : null;

    const computedApprovalGate = buildWorkflowApprovalGate(spec);
    const approvalGate: LiveTaskApprovalGate | null = computedApprovalGate
      ? {
          ...computedApprovalGate,
          status: "pending",
        }
      : prevCard?.approvalGate?.required
        ? {
            ...structuredClone(prevCard.approvalGate),
            status: "pending",
          }
        : null;

    const scopeSummary =
      (spec.scopeSummary?.trim() ? spec.scopeSummary.trim() : undefined) ??
      prevCard?.scopeSummary ??
      deriveWorkflowScopeSummary(spec, cardSteps, waves);

    const liveTaskCard: LiveTaskCardPayload = {
      ...(prevCard ?? {}),
      taskLineId,
      mode: cardMode,
      specEnabled: true,
      approvalRequired: Boolean(approvalGate?.required),
      phase: "running",
      leadBotId: leadBot.id,
      title: spec.title,
      startedAt: prevCard?.startedAt ?? now,
      updatedAt: now,
      scopeSummary,
      steps: cardSteps,
      reviewGate,
      approvalGate,
      proposedWorkflow: spec,
    };
    finalCard = structuredClone(liveTaskCard);

    const tlSteps = cardSteps.map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status === "running" ? ("running" as const) : ("pending" as const),
      assigneeName: s.assigneeName ?? leadBot.name,
    }));

    if (existingTl) {
      existingTl.title = spec.title;
      existingTl.status = "running";
      existingTl.completedAt = null;
      existingTl.leadBotId = leadBot.id;
      existingTl.steps = tlSteps;
      existingTl.liveTaskCard = structuredClone(liveTaskCard);
      existingTl.updatedAt = now;

      const msgs = draft.messagesByThread[threadId] ?? [];
      const existingMsg =
        (existingTl.cardMessageId ? msgs.find((m) => m.id === existingTl.cardMessageId) : undefined) ??
        msgs.find((m) => m.liveTaskCard?.taskLineId === taskLineId);
      if (existingMsg) {
        const isStreaming = (existingMsg as Message & { streaming?: boolean }).streaming === true;
        if (!isStreaming && (existingMsg.kind === "task_card" || !existingMsg.text.trim())) {
          existingMsg.text = spec.summary ? `${spec.title} — ${spec.summary}` : spec.title;
        }
        existingMsg.liveTaskCard = structuredClone(liveTaskCard);
        existingTl.cardMessageId = existingMsg.id;
        helpers.emitMessage(existingMsg);
        cardMessageId = existingMsg.id;
        createdCardMsg = structuredClone(existingMsg);
      }
    } else {
      // Also attach in-place onto an actively streaming HotBubble if leadBot is currently streaming
      const threadMsgs = (draft.messagesByThread[threadId] ??= []);
      for (let i = threadMsgs.length - 1; i >= 0; i -= 1) {
        const m = threadMsgs[i]!;
        const isStreaming = (m as Message & { streaming?: boolean }).streaming === true;
        if (!isStreaming) continue;
        if (
          m.role === "bot" &&
          m.senderBotId === leadBot.id &&
          m.visibility !== "internal" &&
          !m.actionCard &&
          (!m.liveTaskCard || isTransientPlaceholderLiveTaskCard(m.liveTaskCard))
        ) {
          const transientTlId = isTransientPlaceholderLiveTaskCard(m.liveTaskCard)
            ? m.liveTaskCard?.taskLineId
            : undefined;
          if (transientTlId && transientTlId !== taskLineId) {
            draft.taskLines = draft.taskLines.filter((t) => t.id !== transientTlId);
          }
          if (m.kind === "task_card") {
            m.kind = "text";
          }
          m.liveTaskCard = structuredClone(liveTaskCard);
          cardMessageId = m.id;
          helpers.emitMessage(m);
          createdCardMsg = structuredClone(m);
          draft.taskLines.unshift({
            id: taskLineId,
            threadId,
            title: spec.title,
            status: "running",
            leadBotId: leadBot.id,
            steps: tlSteps,
            subagents: [],
            liveTaskCard: structuredClone(liveTaskCard),
            cardMessageId,
            createdAt: now,
            updatedAt: now,
          });
          break;
        }
      }
    }

    if (!createdCardMsg) {
      cardMessageId = makeId("msg");
      const msg: Message = {
        id: cardMessageId,
        threadId,
        role: "bot",
        senderBotId: leadBot.id,
        senderName: leadBot.name,
        kind: "task_card",
        text: spec.summary ? `${spec.title} — ${spec.summary}` : spec.title,
        liveTaskCard: structuredClone(liveTaskCard),
        createdAt: now,
      };
      (draft.messagesByThread[threadId] ??= []).push(msg);
      const t = draft.threads.find((th) => th.id === threadId);
      if (t) {
        t.hidden = false;
        t.lastMessagePreview = msg.text.slice(0, 120);
        t.lastMessageAt = now;
      }
      helpers.emitMessage(msg);
      createdCardMsg = structuredClone(msg);

      if (existingTl) {
        existingTl.cardMessageId = cardMessageId;
      } else {
        draft.taskLines.unshift({
          id: taskLineId,
          threadId,
          title: spec.title,
          status: "running",
          leadBotId: leadBot.id,
          steps: tlSteps,
          subagents: [],
          liveTaskCard: structuredClone(liveTaskCard),
          cardMessageId,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  });

  if (createdCardMsg) {
    pushMessageToP2pIfRegistered(store, threadId, createdCardMsg);
  }

  const shouldRunAsync =
    input.triggerAsync === true ||
    (input.triggerAsync !== false && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST);

  if (shouldRunAsync && createdCardMsg && finalCard) {
    const compiledPrompt = buildCompiledWorkflowPrompt(spec, store, leadBot);
    const isGroup = thread.kind === "group";
    const hasApprovalGate = Boolean(finalCard.approvalGate?.required);

    if (waves && waves.length > 0) {
      dispatchWorkflowWavesSequentially(store, {
        threadId,
        leadBot,
        taskLineId,
        anchorCardMessageId: cardMessageId,
        baseCard: finalCard,
        spec,
        waves,
        triggerAsync: input.triggerAsync,
        customWorkerRunner: input.customWorkerRunner,
        leadCustomRunner: input.leadCustomRunner,
      });
    } else if (spec.mode === "parallel" || spec.mode === "self_claim" || spec.mode === "blind_arena") {
      const nonGateSteps = spec.steps.filter((s) => s.nodeKind !== "approval_gate");
      const workerSourceSteps = nonGateSteps.length > 0 ? nonGateSteps : spec.steps;
      const wrappedSelfClaimLeadRunner: LeadDeliveryCustomRunner | undefined =
        spec.mode === "self_claim" && hasApprovalGate && input.leadCustomRunner
          ? input.leadCustomRunner
          : input.leadCustomRunner;

      if (spec.mode === "self_claim" && hasApprovalGate) {
        const unsub = store.subscribe((ev) => {
          if (ev.type === "snapshot_updated" && ev.reason === "live_task_card_completed") {
            unsub();
            settleWorkflowExecutionOutcome(store, {
              threadId,
              taskLineId,
              anchorCardMessageId: cardMessageId,
              spec,
              leadBot,
              aborted: false,
              finalText: spec.title,
            });
          }
        });
      }

      spawnWorkers(store, {
        parentThreadId: threadId,
        fromBotId: leadBot.id,
        mode: cardMode,
        title: spec.title,
        taskLineId,
        approved: true,
        approvalRequired: false,
        workers: workerSourceSteps.map((s) => {
          const workerParts: string[] = [];
          const directives = buildExecutionLifecycleDirectives(spec, s);
          if (directives.length > 0) workerParts.push(directives.join("\n"));
          const skillBlock = resolveSkillPromptBlocks(
            store,
            collectStepSkillKeys(spec, s),
            s.model ?? leadBot.model,
            leadBot.engine,
          );
          if (skillBlock) workerParts.push(skillBlock);
          workerParts.push(s.instruction);
          return {
            role: s.role || s.title,
            model: s.model,
            effortLevel: s.effort as Bot["effortLevel"],
            task: workerParts.join("\n\n"),
          };
        }),
        ...(spec.mode === "self_claim"
          ? {
              claimTasks: workerSourceSteps.map((s) => ({
                title: s.title,
                prompt: s.instruction,
              })),
            }
          : {}),
        triggerAsync: input.triggerAsync,
        customWorkerRunner: input.customWorkerRunner,
        leadCustomRunner: wrappedSelfClaimLeadRunner,
        suppressLeadResume: spec.mode !== "self_claim" && hasApprovalGate,
        onBatchComplete: (outcomes) => {
          const doneMap = new Map<string, "done" | "blocked">();
          for (let i = 0; i < workerSourceSteps.length; i += 1) {
            const st = workerSourceSteps[i]!;
            if (!st.id) continue;
            const out = outcomes[i];
            doneMap.set(st.id, out?.status === "failed" ? "blocked" : "done");
          }
          if (doneMap.size > 0) {
            updateWaveStepsInTaskCard(store, threadId, taskLineId, doneMap);
          }
          const allFailed =
            outcomes.length > 0 && outcomes.every((o) => o.status === "failed");
          if (hasApprovalGate) {
            settleWorkflowExecutionOutcome(store, {
              threadId,
              taskLineId,
              anchorCardMessageId: cardMessageId,
              spec,
              leadBot,
              aborted: allFailed,
              finalText: outcomes.map((o) => o.output).join("\n").slice(0, 400),
            });
          } else if (finalCard?.reviewGate) {
            store.mutate("workflow_parallel_review_passed", (draft) => {
              const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
              if (tl?.liveTaskCard?.reviewGate) {
                tl.liveTaskCard.reviewGate.status = allFailed ? "failed" : "passed";
              }
            });
          }
        },
      });
      const reconciled = reconcileHotBubbleAfterSpawnWorkers(store, {
        threadId,
        taskLineId,
        anchorCardMessageId: cardMessageId,
        baseCard: finalCard,
      });
      if (reconciled) {
        finalCard = reconciled;
      }
    } else if (spec.mode === "multi_bot") {
      const targetBotNames = spec.steps
        .map((s) => s.targetBotId?.trim() || s.targetBotName?.trim())
        .filter((x): x is string => Boolean(x));
      if (targetBotNames.length > 0) {
        createAssignments(store, {
          parentThreadId: threadId,
          fromBotId: leadBot.id,
          botIds: targetBotNames,
          message: compiledPrompt,
          target: "worker",
          triggerAsync: input.triggerAsync,
        });
      } else {
        startThreadAiRun(store, {
          threadId,
          bot: leadBot,
          userMsg: {
            id: makeId("wftrig"),
            threadId,
            role: "system",
            kind: "text",
            text: compiledPrompt,
            createdAt: Date.now(),
          },
          promptText: compiledPrompt,
          isGroup,
          omitReplyTo: true,
          allowConcurrentInThread: true,
          sessionRole: "worker",
          taskLineId,
          customRunner: input.leadCustomRunner,
          onTurnComplete: (info) => {
            settleWorkflowExecutionOutcome(store, {
              threadId,
              taskLineId,
              anchorCardMessageId: cardMessageId,
              spec,
              leadBot,
              aborted: info.aborted,
              finalText: info.finalText,
            });
          },
        });
      }
    } else {
      startThreadAiRun(store, {
        threadId,
        bot: leadBot,
        userMsg: {
          id: makeId("wftrig"),
          threadId,
          role: "system",
          kind: "text",
          text: compiledPrompt,
          createdAt: Date.now(),
        },
        promptText: compiledPrompt,
        isGroup,
        omitReplyTo: true,
        allowConcurrentInThread: true,
        sessionRole: "worker",
        taskLineId,
        customRunner: input.leadCustomRunner,
        onTurnComplete: (info) => {
          settleWorkflowExecutionOutcome(store, {
            threadId,
            taskLineId,
            anchorCardMessageId: cardMessageId,
            spec,
            leadBot,
            aborted: info.aborted,
            finalText: info.finalText,
          });
        },
      });
    }
  }

  return {
    ok: true,
    status: 200,
    taskLineId,
    cardMessageId,
    mode: spec.mode,
    liveTaskCard: finalCard,
  };
}

export function startProposedWorkflow(
  store: ThreePaceStore,
  taskLineId: string,
  opts?: {
    triggerAsync?: boolean;
    customWorkerRunner?: WorkerCustomRunner;
    leadCustomRunner?: LeadDeliveryCustomRunner;
  },
): CompileAndDispatchResult {
  const snap = store.getSnapshotReadOnly();
  const tl = (snap.taskLines ?? []).find((t) => t.id === taskLineId);
  if (!tl) {
    return { ok: false, status: 404, error: `Proposed workflow not found: ${taskLineId}` };
  }
  const card = tl.liveTaskCard;
  if (!card || card.phase !== "proposed") {
    return {
      ok: false,
      status: 400,
      error: `工作流当前状态为 ${card?.phase ?? tl.status}，无法重复开工`,
    };
  }
  const spec: ProposedWorkflowSpec = card.proposedWorkflow ?? {
    mode: "solo",
    title: card.title,
    ...(card.scopeSummary ? { scopeSummary: card.scopeSummary } : {}),
    ...(card.approvalGate?.required ? { approvalRequired: true } : {}),
    ...(card.approvalGate?.label ? { approvalPrompt: card.approvalGate.label } : {}),
    steps: (card.steps ?? []).map((s) => ({
      id: s.id,
      title: s.title,
      instruction: s.prompt ?? s.title,
      ...(s.description ? { description: s.description } : {}),
      ...(s.assigneeKind ? { assigneeKind: s.assigneeKind } : {}),
      ...(s.assigneeName ? { assigneeName: s.assigneeName } : {}),
      ...(s.assigneeBotId ? { targetBotId: s.assigneeBotId } : {}),
      ...(s.model ? { model: s.model } : {}),
      ...(s.effort ? { effort: s.effort } : {}),
    })),
  };

  return compileAndDispatchWorkflow(store, {
    threadId: tl.threadId,
    botId: tl.leadBotId,
    spec,
    forceExecute: true,
    existingTaskLineId: taskLineId,
    triggerAsync: opts?.triggerAsync,
    customWorkerRunner: opts?.customWorkerRunner,
    leadCustomRunner: opts?.leadCustomRunner,
  });
}

export interface ResolveWorkflowApprovalGateInput {
  decision: "approve" | "rework";
  feedback?: string;
  actorUserId?: string;
  triggerAsync?: boolean;
  customWorkerRunner?: WorkerCustomRunner;
  leadCustomRunner?: LeadDeliveryCustomRunner;
}

export interface ResolveWorkflowApprovalGateResult {
  ok: boolean;
  status: number;
  error?: string;
  taskLineId?: string;
  cardMessageId?: string;
  decision?: "approve" | "rework";
  liveTaskCard?: LiveTaskCardPayload;
}

export function resolveWorkflowApprovalGate(
  store: ThreePaceStore,
  taskLineId: string,
  input: ResolveWorkflowApprovalGateInput,
): ResolveWorkflowApprovalGateResult {
  const cleanTaskLineId = String(taskLineId ?? "").trim();
  if (!cleanTaskLineId) {
    return { ok: false, status: 400, error: "taskLineId 不能为空" };
  }
  if (!input || (input.decision !== "approve" && input.decision !== "rework")) {
    return { ok: false, status: 400, error: 'decision 必须为 "approve" 或 "rework"' };
  }

  const snap = store.getSnapshotReadOnly();
  const existingTl = (snap.taskLines ?? []).find((t) => t.id === cleanTaskLineId);
  if (!existingTl) {
    return { ok: false, status: 404, error: `Workflow not found: ${cleanTaskLineId}` };
  }
  const existingCard = existingTl.liveTaskCard;
  if (!existingCard) {
    return { ok: false, status: 400, error: "该任务未关联工作流卡片" };
  }
  if (existingCard.phase === "proposed") {
    return { ok: false, status: 400, error: "工作流尚未开工，无法执行审批确认" };
  }
  if (existingCard.phase === "completed" || existingCard.phase === "cancelled") {
    return {
      ok: false,
      status: 400,
      error: `工作流已处于终态 (${existingCard.phase})，无需重复审批`,
    };
  }

  const threadId = existingTl.threadId;
  const thread = snap.threads.find((t) => t.id === threadId);
  const leadBot = resolveLeadBot(store, threadId, existingTl.leadBotId);
  const now = Date.now();
  const cleanFeedback = typeof input.feedback === "string" ? input.feedback.trim() : "";
  const feedbackOrNull: string | null = cleanFeedback.length > 0 ? cleanFeedback : null;

  if (input.decision === "approve") {
    let approvedCard: LiveTaskCardPayload | undefined;
    let updatedMsg: Message | undefined;
    let resolvedCardMessageId = existingTl.cardMessageId ?? undefined;

    store.mutate("workflow_approval_gate_approved", (draft, helpers) => {
      const tl = (draft.taskLines ?? []).find((t) => t.id === cleanTaskLineId);
      if (!tl || !tl.liveTaskCard) return;

      removeTaskNeedsYouInDraft(draft, cleanTaskLineId);
      tl.status = "done";
      tl.progressPct = 100;
      tl.completedAt = now;
      tl.updatedAt = now;
      for (const st of tl.steps ?? []) {
        if (st.status === "pending" || st.status === "running") {
          st.status = "done";
        }
      }

      tl.liveTaskCard.phase = "completed";
      tl.liveTaskCard.updatedAt = now;
      tl.liveTaskCard.approvalGate = {
        ...(tl.liveTaskCard.approvalGate ?? {
          required: true,
          label: "交付前需你审批确认",
        }),
        required: true,
        status: "approved",
        decidedAt: now,
        ...(input.actorUserId ? { approverUserId: input.actorUserId } : {}),
        ...(feedbackOrNull !== null
          ? { feedback: feedbackOrNull }
          : { feedback: tl.liveTaskCard.approvalGate?.feedback ?? null }),
      };
      if (
        tl.liveTaskCard.reviewGate &&
        (tl.liveTaskCard.reviewGate.status === "pending" ||
          tl.liveTaskCard.reviewGate.status === "running")
      ) {
        tl.liveTaskCard.reviewGate = {
          ...tl.liveTaskCard.reviewGate,
          status: "passed",
        };
      }
      for (const cs of tl.liveTaskCard.steps ?? []) {
        if (cs.status === "pending" || cs.status === "running") {
          cs.status = "done";
          cs.completedAt = cs.completedAt ?? now;
        }
      }
      approvedCard = structuredClone(tl.liveTaskCard);

      const msgs = draft.messagesByThread[threadId] ?? [];
      const cardMsg =
        (tl.cardMessageId ? msgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
        msgs.find((m) => m.liveTaskCard?.taskLineId === cleanTaskLineId);
      if (cardMsg) {
        tl.cardMessageId = cardMsg.id;
        resolvedCardMessageId = cardMsg.id;
        cardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
        helpers.emitMessage(cardMsg);
        updatedMsg = structuredClone(cardMsg);
      }
    });

    if (updatedMsg) {
      pushMessageToP2pIfRegistered(store, threadId, updatedMsg);
    }
    if (existingCard.proposedWorkflow && leadBot) {
      emitWorkflowCompletionNotifications(
        store,
        existingCard.proposedWorkflow,
        threadId,
        leadBot,
        existingCard.title,
      );
    }

    return {
      ok: true,
      status: 200,
      taskLineId: cleanTaskLineId,
      cardMessageId: resolvedCardMessageId,
      decision: "approve",
      liveTaskCard: approvedCard,
    };
  }

  // decision === "rework"
  const reworkInstruction = feedbackOrNull
    ? `审批打回返工：${feedbackOrNull}`
    : "审批打回返工：请根据交付要求检查并修正当前产出";
  let reworkedCard: LiveTaskCardPayload | undefined;
  let updatedMsg: Message | undefined;
  let resolvedCardMessageId = existingTl.cardMessageId ?? undefined;

  store.mutate("workflow_approval_gate_rework", (draft, helpers) => {
    const tl = (draft.taskLines ?? []).find((t) => t.id === cleanTaskLineId);
    if (!tl || !tl.liveTaskCard) return;

    removeTaskNeedsYouInDraft(draft, cleanTaskLineId);
    const botInDraft = draft.bots.find((b) => b.id === tl.leadBotId);
    const botName = botInDraft?.name ?? leadBot?.name ?? "AI";
    const specInCard = tl.liveTaskCard.proposedWorkflow;
    const gateStepIds = new Set(
      (specInCard?.steps ?? [])
        .filter((s) => s.nodeKind === "approval_gate")
        .map((s) => s.id)
        .filter((id): id is string => Boolean(id)),
    );

    const reworkStepId = makeId("st");
    const reworkTitle = feedbackOrNull
      ? `返工修正：${feedbackOrNull.slice(0, 36)}`
      : "返工修正";

    for (const st of tl.steps ?? []) {
      if (gateStepIds.has(st.id)) {
        st.status = "pending";
      }
    }
    tl.steps.push({
      id: reworkStepId,
      title: reworkTitle,
      status: "running",
      assigneeName: botName,
    });
    const totalSteps = tl.steps.length;
    const doneSteps = tl.steps.filter((s) => s.status === "done").length;
    tl.progressPct = totalSteps > 0 ? Math.round((doneSteps / totalSteps) * 100) : 50;
    tl.status = "running";
    tl.completedAt = null;
    tl.updatedAt = now;

    tl.liveTaskCard.phase = "running";
    tl.liveTaskCard.updatedAt = now;
    tl.liveTaskCard.approvalGate = {
      ...(tl.liveTaskCard.approvalGate ?? {
        required: true,
        label: "交付前需你审批确认",
      }),
      required: true,
      status: "rework_requested",
      decidedAt: now,
      feedback: feedbackOrNull,
      ...(input.actorUserId ? { approverUserId: input.actorUserId } : {}),
    };
    if (tl.liveTaskCard.reviewGate) {
      tl.liveTaskCard.reviewGate = {
        ...tl.liveTaskCard.reviewGate,
        status: "pending",
        retryCount: (tl.liveTaskCard.reviewGate.retryCount ?? 0) + 1,
      };
    }

    const nextCardSteps: EnrichedCardStep[] = (tl.liveTaskCard.steps ?? []).map((cs) => {
      if (gateStepIds.has(cs.id)) {
        const copy = { ...cs, status: "pending" as const };
        delete copy.completedAt;
        return copy;
      }
      return cs;
    });
    nextCardSteps.push({
      id: reworkStepId,
      title: reworkTitle,
      prompt: reworkInstruction,
      description: reworkInstruction,
      assigneeKind: "bot",
      assigneeBotId: botInDraft?.id ?? tl.leadBotId,
      assigneeName: botName,
      model: botInDraft?.model ?? leadBot?.model ?? null,
      effort: botInDraft?.effortLevel ?? leadBot?.effortLevel ?? null,
      status: "running",
      startedAt: now,
    });
    tl.liveTaskCard.steps = nextCardSteps;
    reworkedCard = structuredClone(tl.liveTaskCard);

    const msgs = draft.messagesByThread[threadId] ?? [];
    const cardMsg =
      (tl.cardMessageId ? msgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
      msgs.find((m) => m.liveTaskCard?.taskLineId === cleanTaskLineId);
    if (cardMsg) {
      tl.cardMessageId = cardMsg.id;
      resolvedCardMessageId = cardMsg.id;
      cardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
      helpers.emitMessage(cardMsg);
      updatedMsg = structuredClone(cardMsg);
    }
  });

  if (updatedMsg) {
    pushMessageToP2pIfRegistered(store, threadId, updatedMsg);
  }

  // Steer if an active worker run is still alive; otherwise re-dispatch rework turn in-place
  const steerRes = steerThreadAiRun(store, threadId, reworkInstruction, {
    taskLineId: cleanTaskLineId,
    botId: existingTl.leadBotId,
    skipFront: true,
  });

  const shouldRunAsync =
    input.triggerAsync === true ||
    (input.triggerAsync !== false && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST);

  if (!steerRes.steered && shouldRunAsync && leadBot && updatedMsg) {
    const baseSpec: ProposedWorkflowSpec = existingCard.proposedWorkflow ?? {
      mode: "solo",
      title: existingCard.title,
      approvalRequired: true,
      steps: (existingCard.steps ?? []).map((s) => ({
        id: s.id,
        title: s.title,
        instruction: s.prompt ?? s.title,
      })),
    };
    const reworkPrompt = [
      buildCompiledWorkflowPrompt(baseSpec, store, leadBot),
      "",
      "[Approval Gate Rework Feedback]",
      reworkInstruction,
    ].join("\n");

    startThreadAiRun(store, {
      threadId,
      bot: leadBot,
      userMsg: {
        id: makeId("wftrig"),
        threadId,
        role: "system",
        kind: "text",
        text: reworkPrompt,
        createdAt: Date.now(),
      },
      promptText: reworkPrompt,
      isGroup: thread?.kind === "group",
      omitReplyTo: true,
      allowConcurrentInThread: true,
      sessionRole: "worker",
      taskLineId: cleanTaskLineId,
      customRunner: input.leadCustomRunner,
      onTurnComplete: (info) => {
        settleWorkflowExecutionOutcome(store, {
          threadId,
          taskLineId: cleanTaskLineId,
          anchorCardMessageId: resolvedCardMessageId,
          spec: baseSpec,
          leadBot,
          aborted: info.aborted,
          finalText: info.finalText,
        });
      },
    });
  }

  return {
    ok: true,
    status: 200,
    taskLineId: cleanTaskLineId,
    cardMessageId: resolvedCardMessageId,
    decision: "rework",
    liveTaskCard: reworkedCard,
  };
}

export interface SteerWorkflowInput {
  threadId: string;
  taskLineId?: string;
  botId?: string;
  instruction: string;
  addSteps?: Array<{ title: string; instruction?: string; role?: string }>;
}

export interface SteerWorkflowResult {
  ok: boolean;
  status: number;
  error?: string;
  steered?: boolean;
  taskLineId?: string | null;
  addedStepsCount?: number;
  liveTaskCard?: LiveTaskCardPayload;
}

export function steerWorkflow(
  store: ThreePaceStore,
  input: SteerWorkflowInput,
): SteerWorkflowResult {
  const threadId = String(input.threadId ?? "").trim();
  const instruction = String(input.instruction ?? "").trim();
  if (!threadId) {
    return { ok: false, status: 400, error: "threadId 不能为空" };
  }
  if (!instruction) {
    return { ok: false, status: 400, error: "instruction 不能为空" };
  }

  const rawAddSteps = Array.isArray(input.addSteps) ? input.addSteps : [];
  const validAddSteps = rawAddSteps
    .filter((s) => s && typeof s === "object" && typeof s.title === "string" && s.title.trim().length > 0)
    .map((s) => ({
      id: makeId("st"),
      title: s.title.trim(),
      prompt: (typeof s.instruction === "string" && s.instruction.trim() ? s.instruction.trim() : s.title.trim()),
      role: typeof s.role === "string" && s.role.trim() ? s.role.trim() : undefined,
    }));

  const now = Date.now();
  let matchedTaskLineId: string | null = null;
  let updatedCard: LiveTaskCardPayload | undefined;
  let updatedMsg: Message | undefined;

  store.mutate("workflow_steered", (draft, helpers) => {
    const taskLines = draft.taskLines ?? [];
    const tl = input.taskLineId?.trim()
      ? taskLines.find((t) => t.id === input.taskLineId!.trim())
      : taskLines.find(
          (t) =>
            t.threadId === threadId &&
            (t.status === "running" || t.status === "waiting_user") &&
            (!input.botId?.trim() || t.leadBotId === input.botId.trim()),
        );
    if (!tl) return;
    matchedTaskLineId = tl.id;
    const assigneeName = draft.bots.find((b) => b.id === tl.leadBotId)?.name ?? "AI";

    const stepsToAppend =
      validAddSteps.length > 0
        ? validAddSteps
        : [
            {
              id: makeId("st"),
              title: `插话纠偏：${instruction.slice(0, 48)}`,
              prompt: instruction,
              role: undefined,
            },
          ];

    for (const s of stepsToAppend) {
      tl.steps.push({
        id: s.id,
        title: s.title,
        status: "pending",
        assigneeName: s.role || assigneeName,
      });
    }
    tl.updatedAt = now;

    if (tl.liveTaskCard) {
      tl.liveTaskCard.steps = [
        ...(tl.liveTaskCard.steps ?? []),
        ...stepsToAppend.map((s) => ({
          id: s.id,
          title: s.title,
          prompt: s.prompt,
          status: "pending" as const,
          startedAt: now,
        })),
      ];
      tl.liveTaskCard.updatedAt = now;
      updatedCard = structuredClone(tl.liveTaskCard);

      const msgs = draft.messagesByThread[tl.threadId] ?? [];
      const cardMsg =
        (tl.cardMessageId ? msgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
        msgs.find((m) => m.liveTaskCard?.taskLineId === tl.id);
      if (cardMsg) {
        cardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
        helpers.emitMessage(cardMsg);
        updatedMsg = structuredClone(cardMsg);
      }
    }
  });

  if (updatedMsg) {
    pushMessageToP2pIfRegistered(store, threadId, updatedMsg);
  }

  // Steer active worker run WITHOUT interrupting Front-Desk chat
  const steerRes = steerThreadAiRun(store, threadId, instruction, {
    taskLineId: matchedTaskLineId ?? input.taskLineId,
    botId: input.botId,
    skipFront: true,
  });

  return {
    ok: true,
    status: 200,
    steered: steerRes.steered || Boolean(matchedTaskLineId),
    taskLineId: matchedTaskLineId,
    addedStepsCount: validAddSteps.length > 0 ? validAddSteps.length : matchedTaskLineId ? 1 : 0,
    ...(updatedCard ? { liveTaskCard: updatedCard } : {}),
  };
}

export interface StopWorkflowInput {
  threadId?: string;
  taskLineId?: string;
  botId?: string;
}

export interface StopWorkflowResult {
  ok: boolean;
  status: number;
  error?: string;
  stopped: boolean;
  taskLineId?: string | null;
}

export function stopWorkflow(
  store: ThreePaceStore,
  input: StopWorkflowInput,
): StopWorkflowResult {
  const threadId = typeof input.threadId === "string" ? input.threadId.trim() : "";
  const taskLineId = typeof input.taskLineId === "string" ? input.taskLineId.trim() : "";
  const botId = typeof input.botId === "string" && input.botId.trim() ? input.botId.trim() : undefined;

  if (!taskLineId && !threadId) {
    return { ok: false, status: 400, stopped: false, error: "taskLineId 或 threadId 至少需要提供一个" };
  }

  let targetTaskLineId = taskLineId;
  if (!targetTaskLineId && threadId) {
    const snap = store.getSnapshotReadOnly();
    const activeTl = (snap.taskLines ?? []).find(
      (t) =>
        t.threadId === threadId &&
        (t.status === "running" || t.status === "waiting_user") &&
        (!botId || t.leadBotId === botId),
    );
    if (activeTl) {
      targetTaskLineId = activeTl.id;
    }
  }

  if (targetTaskLineId) {
    const res = stopTaskLineById(store, targetTaskLineId);
    stopAiRunByTaskLineId(store, targetTaskLineId);
    if (threadId) {
      stopThreadAiRun(store, threadId, botId);
    }
    return {
      ok: res.ok,
      status: res.ok ? 200 : 404,
      ...(res.error ? { error: res.error } : {}),
      stopped: Boolean(res.stopped || res.ok),
      taskLineId: targetTaskLineId,
    };
  }

  const stopRes = stopThreadAiRun(store, threadId, botId);
  return {
    ok: true,
    status: 200,
    stopped: stopRes.stopped,
    taskLineId: null,
  };
}
