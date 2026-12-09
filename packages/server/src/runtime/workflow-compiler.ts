import {
  compileSkillForModel,
  type AiEngineId,
  type Bot,
  type InboxItem,
  type LiveTaskCardPayload,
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
  spawnWorkers,
  stopTaskLineById,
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

  return {
    id: typeof s.id === "string" && s.id.trim() ? s.id.trim() : makeId("st"),
    title: stepTitle,
    ...(typeof s.role === "string" && s.role.trim() ? { role: s.role.trim() } : {}),
    instruction,
    ...(thinkingModules ? { thinkingModules } : {}),
    ...(skills ? { skills } : {}),
    ...(rawEngine ? { engine: rawEngine } : {}),
    ...(typeof s.model === "string" && s.model.trim() ? { model: s.model.trim() } : {}),
    ...(rawEffort ? { effort: rawEffort } : {}),
    ...(typeof s.targetBotName === "string" && s.targetBotName.trim()
      ? { targetBotName: s.targetBotName.trim() }
      : {}),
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
      ...(skills ? { skills } : {}),
      ...(thinkingModules ? { thinkingModules } : {}),
    },
    ...(normalizedWaves ? { waves: normalizedWaves } : {}),
  };
}

function resolveLeadBot(store: ThreePaceStore, threadId: string, botId?: string): Bot | undefined {
  const snap = store.getSnapshot();
  if (botId?.trim()) {
    const needle = botId.trim().toLowerCase();
    const byId = snap.bots.find(
      (b) => b.id === botId.trim() || b.name.trim().toLowerCase() === needle,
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
  const allSkills = store ? (store.getSnapshot().skills ?? []) : [];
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
  const snap = store.getSnapshot();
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

  const liveTaskCard: LiveTaskCardPayload = {
    taskLineId,
    mode: cardMode,
    specEnabled: true,
    approvalRequired: false,
    phase: "proposed",
    leadBotId,
    title: spec.title,
    startedAt: now,
    updatedAt: now,
    steps: spec.steps.map((s) => ({
      id: s.id ?? makeId("st"),
      title: s.title,
      prompt: s.instruction,
      status: "pending",
    })),
    proposedWorkflow: spec,
  };

  const fallbackProposalText = spec.summary
    ? `${spec.title} — ${spec.summary}`
    : `待开工工作流：${spec.title}`;

  let emittedMsg: Message | undefined;

  store.mutate("workflow_proposed", (draft, helpers) => {
    draft.taskLines ??= [];
    const threadMsgs = (draft.messagesByThread[threadId] ??= []);

    // Single-Bubble Discussion Proposal: attach liveTaskCard onto lead bot's just-created reply bubble (within 90s)
    let attachTarget: Message | undefined;
    for (let i = threadMsgs.length - 1; i >= 0; i -= 1) {
      const m = threadMsgs[i]!;
      if (now - m.createdAt > 90_000) break;
      if (
        m.role === "bot" &&
        m.senderBotId === leadBotId &&
        !m.liveTaskCard &&
        !m.actionCard
      ) {
        attachTarget = m;
        break;
      }
    }

    if (attachTarget) {
      cardMessageId = attachTarget.id;
      attachTarget.liveTaskCard = structuredClone(liveTaskCard);
      if (!attachTarget.text.trim()) {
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
      steps: liveTaskCard.steps!.map((s) => ({
        id: s.id,
        title: s.title,
        status: "pending",
        assigneeName: leadBotName,
      })),
      subagents: [],
      liveTaskCard,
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
  const preSnap = store.getSnapshot();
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
    const leadBotName = draft.bots.find((b) => b.id === tl.leadBotId)?.name ?? "AI";
    const nextCardSteps: NonNullable<LiveTaskCardPayload["steps"]> = nextSpec.steps.map((s) => ({
      id: s.id ?? makeId("st"),
      title: s.title,
      prompt: s.instruction,
      status: "pending",
    }));

    tl.title = nextSpec.title;
    tl.updatedAt = now;
    tl.steps = nextCardSteps.map((s) => ({
      id: s.id,
      title: s.title,
      status: "pending",
      assigneeName: leadBotName,
    }));
    tl.liveTaskCard = {
      ...tl.liveTaskCard,
      mode: nextCardMode,
      title: nextSpec.title,
      steps: nextCardSteps,
      proposedWorkflow: nextSpec,
      updatedAt: now,
    };
    updatedCard = structuredClone(tl.liveTaskCard);

    const msgs = draft.messagesByThread[tl.threadId] ?? [];
    const cardMsg =
      (tl.cardMessageId ? msgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
      msgs.find((m) => m.liveTaskCard?.taskLineId === taskLineId);
    if (cardMsg) {
      if (cardMsg.kind === "task_card" || !cardMsg.text.trim()) {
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

function updateWaveStepsInTaskCard(
  store: ThreePaceStore,
  threadId: string,
  taskLineId: string,
  stepStatuses: Map<string, "pending" | "running" | "done" | "blocked">,
): void {
  const now = Date.now();
  const updatedCardMsg = store.mutate("workflow_wave_steps_updated", (draft) => {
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
    spec,
    waves,
    triggerAsync,
    customWorkerRunner,
    leadCustomRunner,
  } = params;

  const accumulatedWaveSummaries: string[] = [];

  const isTaskCancelledOrDone = (): boolean => {
    const tl = (store.getSnapshot().taskLines ?? []).find((t) => t.id === taskLineId);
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
        suppressLeadResume: !isVeryLastUnit,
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
            emitWorkflowCompletionNotifications(
              store,
              spec,
              threadId,
              leadBot,
              accumulatedWaveSummaries.join("\n").slice(0, 400),
            );
          } else if (seqStepIdx + 1 < wave.steps.length) {
            runUnit(waveIdx, seqStepIdx + 1);
          } else {
            runUnit(waveIdx + 1, 0);
          }
        },
      });
      return;
    }

    // Parallel wave: run all steps in this wave concurrently, then advance to next wave
    const startMap = new Map<string, "running">();
    for (const s of wave.steps) {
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
      workers: wave.steps.map((s) => ({
        role: s.role || s.title,
        ...(s.engine ? { engine: s.engine } : {}),
        model: s.model,
        effortLevel: s.effort as Bot["effortLevel"],
        task: buildStepTaskPrompt(s),
      })),
      triggerAsync,
      customWorkerRunner,
      leadCustomRunner,
      suppressLeadResume: !isFinalWave,
      onBatchComplete: (outcomes) => {
        const doneMap = new Map<string, "done" | "blocked">();
        for (let i = 0; i < wave.steps.length; i += 1) {
          const st = wave.steps[i]!;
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
          emitWorkflowCompletionNotifications(
            store,
            spec,
            threadId,
            leadBot,
            accumulatedWaveSummaries.join("\n").slice(0, 400),
          );
        } else {
          runUnit(waveIdx + 1, 0);
        }
      },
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
  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) {
    return { ok: false, status: 404, error: `Thread not found: ${threadId}` };
  }

  // Hard Discuss-Mode Guard
  const wfSnap = resolveTurnWorkflowSnapshot(snap, threadId);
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
  const hasApprovalGate = spec.steps.some((s) => s.nodeKind === "approval_gate");
  const taskLineId = input.existingTaskLineId?.trim() || makeId("tl");

  const initialRunningStepIds = new Set<string>();
  if (waves && waves.length > 0) {
    const firstWave = waves[0]!;
    if (firstWave.mode === "sequential") {
      if (firstWave.steps[0]) initialRunningStepIds.add(firstWave.steps[0].id);
    } else {
      for (const st of firstWave.steps) {
        initialRunningStepIds.add(st.id);
      }
    }
  } else if (spec.steps[0]?.id) {
    initialRunningStepIds.add(spec.steps[0].id);
  }

  let cardMessageId = "";
  let createdCardMsg: Message | undefined;
  let finalCard: LiveTaskCardPayload | undefined;

  store.mutate("workflow_compiled_and_dispatched", (draft, helpers) => {
    draft.taskLines ??= [];
    const existingTl = input.existingTaskLineId
      ? draft.taskLines.find((t) => t.id === taskLineId)
      : undefined;

    const cardSteps: NonNullable<LiveTaskCardPayload["steps"]> = spec.steps.map((s, idx) => {
      const stepId = s.id ?? makeId("st");
      const isInitialRunning =
        initialRunningStepIds.size > 0 ? initialRunningStepIds.has(stepId) : idx === 0;
      return {
        id: stepId,
        title: s.title,
        prompt: s.instruction,
        status: isInitialRunning ? "running" : "pending",
        ...(isInitialRunning ? { startedAt: now } : {}),
      };
    });

    const liveTaskCard: LiveTaskCardPayload = {
      taskLineId,
      mode: cardMode,
      specEnabled: true,
      approvalRequired: hasApprovalGate,
      phase: "running",
      leadBotId: leadBot.id,
      title: spec.title,
      startedAt: existingTl?.liveTaskCard?.startedAt ?? now,
      updatedAt: now,
      steps: cardSteps,
      proposedWorkflow: spec,
    };
    finalCard = structuredClone(liveTaskCard);

    const tlSteps = cardSteps.map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status === "running" ? ("running" as const) : ("pending" as const),
      assigneeName: leadBot.name,
    }));

    if (existingTl) {
      existingTl.title = spec.title;
      existingTl.status = "running";
      existingTl.leadBotId = leadBot.id;
      existingTl.steps = tlSteps;
      existingTl.liveTaskCard = liveTaskCard;
      existingTl.updatedAt = now;

      const msgs = draft.messagesByThread[threadId] ?? [];
      const existingMsg =
        (existingTl.cardMessageId ? msgs.find((m) => m.id === existingTl.cardMessageId) : undefined) ??
        msgs.find((m) => m.liveTaskCard?.taskLineId === taskLineId);
      if (existingMsg) {
        if (existingMsg.kind === "task_card" || !existingMsg.text.trim()) {
          existingMsg.text = spec.summary ? `${spec.title} — ${spec.summary}` : spec.title;
        }
        existingMsg.liveTaskCard = structuredClone(liveTaskCard);
        helpers.emitMessage(existingMsg);
        cardMessageId = existingMsg.id;
        createdCardMsg = structuredClone(existingMsg);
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
          liveTaskCard,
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

  const settleCompiledSoloCompletion = (
    aborted: boolean,
    finalText: string,
  ): void => {
    const doneAt = Date.now();
    const isErr = aborted || /^\s*\[(error|failed)\]/i.test(finalText);
    const updatedMsg = store.mutate("workflow_compiled_completed", (draft, helpers) => {
      const tl = (draft.taskLines ?? []).find((t) => t.id === taskLineId);
      if (!tl) return null;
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
        tl.liveTaskCard.phase = aborted ? "cancelled" : "completed";
        tl.liveTaskCard.updatedAt = doneAt;
        for (const cs of tl.liveTaskCard.steps ?? []) {
          if (cs.status === "pending" || cs.status === "running") {
            cs.status = isErr ? "failed" : "done";
            cs.completedAt = cs.completedAt ?? doneAt;
          }
        }
      }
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
    if (updatedMsg) {
      pushMessageToP2pIfRegistered(store, threadId, updatedMsg);
    }
  };

  if (shouldRunAsync && createdCardMsg) {
    const compiledPrompt = buildCompiledWorkflowPrompt(spec, store, leadBot);
    const isGroup = thread.kind === "group";

    if (waves && waves.length > 0) {
      dispatchWorkflowWavesSequentially(store, {
        threadId,
        leadBot,
        taskLineId,
        spec,
        waves,
        triggerAsync: input.triggerAsync,
        customWorkerRunner: input.customWorkerRunner,
        leadCustomRunner: input.leadCustomRunner,
      });
    } else if (spec.mode === "parallel" || spec.mode === "self_claim" || spec.mode === "blind_arena") {
      spawnWorkers(store, {
        parentThreadId: threadId,
        fromBotId: leadBot.id,
        mode: cardMode,
        title: spec.title,
        taskLineId,
        approved: true,
        approvalRequired: false,
        workers: spec.steps.map((s) => {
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
              claimTasks: spec.steps.map((s) => ({
                title: s.title,
                prompt: s.instruction,
              })),
            }
          : {}),
        triggerAsync: input.triggerAsync,
        customWorkerRunner: input.customWorkerRunner,
        leadCustomRunner: input.leadCustomRunner,
      });
    } else if (spec.mode === "multi_bot") {
      const targetBotNames = spec.steps
        .map((s) => s.targetBotName?.trim())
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
          userMsg: createdCardMsg,
          promptText: compiledPrompt,
          isGroup,
          allowConcurrentInThread: true,
          sessionRole: "worker",
          taskLineId,
          customRunner: input.leadCustomRunner,
          onTurnComplete: (info) => {
            settleCompiledSoloCompletion(info.aborted, info.finalText);
            if (!info.aborted) {
              emitWorkflowCompletionNotifications(store, spec, threadId, leadBot, info.finalText);
            }
          },
        });
      }
    } else {
      startThreadAiRun(store, {
        threadId,
        bot: leadBot,
        userMsg: createdCardMsg,
        promptText: compiledPrompt,
        isGroup,
        allowConcurrentInThread: true,
        sessionRole: "worker",
        taskLineId,
        customRunner: input.leadCustomRunner,
        onTurnComplete: (info) => {
          settleCompiledSoloCompletion(info.aborted, info.finalText);
          if (!info.aborted) {
            emitWorkflowCompletionNotifications(store, spec, threadId, leadBot, info.finalText);
          }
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
  const snap = store.getSnapshot();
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
    steps: (card.steps ?? []).map((s) => ({
      id: s.id,
      title: s.title,
      instruction: s.prompt ?? s.title,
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
    const snap = store.getSnapshot();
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
