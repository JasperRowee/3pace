import {
  type AiEngineId,
  type AppBootstrapSnapshot,
  type Bot,
  type BotTurnPhase,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
  type Group,
  type LiveTaskWorkerSlot,
  type Message,
  type RhythmApprovalMode,
  type RhythmDesignFirst,
  type RhythmEffort,
  type RhythmExecution,
  type RhythmModelTier,
  type RhythmSpecSplit,
  type RhythmVerification,
  type ScoreboardDomainId,
  type SubagentRun,
  type TaskLineItem,
  type ThinkingModulePreset,
  type WorkflowDefinition,
  type WorkflowExecutionMode,
  type WorkflowTopMode,
  normalizeDesignFirstMode,
} from "@3pace/shared";
import {
  type TurnPermissionMode,
  isApprovalTierPermissionMode,
  isNonDiscussPermissionMode,
} from "../chat/turn-policy.ts";
import { makeId } from "../permissions.ts";
import type { CliToolEvent } from "./stream-exec.ts";
import { finalizeLiveTaskCardOnTurnEnd } from "./turn-runtime.ts";
import type {
  ActiveRun,
  MessageWithToolCalls,
  RecordedToolCall,
  TurnCompleteInfo,
  TurnWorkflowSnapshot,
} from "./runner.ts";

export const MAX_RECORDED_TOOL_CALLS = 50;
export const MAX_TASK_LINES = 60;

function isP2pSharedThread(snap: AppBootstrapSnapshot, threadId: string): boolean {
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) return false;
  if (thread.kind === "friend_dm") return true;
  if (thread.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId);
    return Boolean(group && Array.isArray(group.memberFriendIds) && group.memberFriendIds.length > 0);
  }
  return false;
}

const READ_ONLY_QUERY_RE =
  /^(?:请|麻烦|帮忙|帮我)?(?:检查一下|看一下|查一下|查看|查询|看看|查查|确认一下|核实一下|问一下|有没有|是不是|为什么|怎么回事|什么情况|状态怎么样|check\b|inspect\b|look at\b|what is\b|why\b)/i;
const WRITE_OR_ORCHESTRATE_INTENT_RE =
  /(?:修改|改一下|修复|实现|新建|创建|删除|重构|部署|发布|提交|写入|开发|拆单|并行|审批|计划|执行方案|直出|盲选|验收循环|一路|开工|\bfix\b|\bedit\b|\bwrite\b|\bcreate\b|\bimplement\b|\bdeploy\b|\brefactor\b|\bbuild\b)/i;

export function isReadOnlyQueryPrompt(rawText: string): boolean {
  const cleaned = (rawText ?? "")
    .replace(/^(?:@[^\s@]+\s+)+/, "")
    .trim();
  if (!cleaned) return false;
  if (WRITE_OR_ORCHESTRATE_INTENT_RE.test(cleaned)) return false;
  return READ_ONLY_QUERY_RE.test(cleaned);
}

const PURE_CONCEPT_QUESTION_RE =
  /^(?:什么是|解释一下|介绍一下|科普一下|帮我解释|请解释|what\s+is\b|explain\b)/i;
const EXPLICIT_WORKFLOW_ENGINE_RE =
  /(?:走工作流|按工作流|用工作流|启动工作流|通过工作流|跑工作流|工作流引擎|workflow\s*net|ephemeral\s*workflow|验收循环|盲选(?:设计|方案|开发|对比|评审|直出|执行)?)/i;
const EXPLICIT_PARALLEL_ORCH_RE =
  /(?:并行(?:派单|执行|开发|实现|处理|推进|跑|拆单|开工|干|重构|测试|直出)|多路(?:并行|盲选|开发|执行|派单|推进|直出)|两路(?:并行|盲选|开发|执行|派单|开工|直出)?|三路(?:并行|盲选|开发|执行|派单|开工|直出)?|一路(?:设计|直出|高强度|方案|开发|实现|执行|开工|推进)|多分支(?:并行|开发|执行)?|设计\s*[+＋→]\s*直出|parallel\s+(?:dispatch|branches?|execution|workers?))/i;
const DIRECT_SHIP_WORKFLOW_RE = /直出/;
const CONFIRMED_PLAN_GREENLIGHT_RE = /按已确认方案开工/;
const PARALLEL_KEYWORD_RE = /(?:并行|多路|一路)/;
const EXECUTION_VERB_RE =
  /(?:开工|实现|开发|修改|重构|修复|测试|审核|评审|验收|派单|安排|交给|分给|写|做|跑|拆|推进|处理|直出|设计|方案|delegate|assign|dispatch)/i;
const FULL_TDD_RE = /全程\s*tdd/i;
const TDD_WITH_ORCH_RE = /\btdd\b/i;
const TDD_COMPANION_RE = /(?:审核|终审|复核|验收|review|并行|多路|开工|派单|安排|交给|实现|开发|重构)/i;
const REVIEW_ORCH_RE = /(?:终审|统一审核|独立审核|交叉审核|最后审核|代码审核|审核收口|最终审核)/i;
const REVIEW_WORD_RE = /审核/;
const REVIEW_DELEGATION_COMPANION_RE = /(?:并行|多路|\btdd\b|安排|交给|开工|派单|分支|review)/i;
const SPECIFIC_WORKER_MODEL_RE =
  /(?:opus\s*\d(?:\.\d)?|sonnet\s*\d(?:\.\d)?|6\.2\s*astra|gpt-\d(?:\.\d)?|gemini\s*\d(?:\.\d)?|claude\s*(?:opus|sonnet)|\bcodex\b|\bneon(?:\s*\d(?:\.\d)?)?\b)/i;
const MODEL_DELEGATION_VERB_RE =
  /(?:安排|交给|开工|派给|分给|负责|各写|分别|并行|多路|一路|直出|审核|终审|让.{1,16}(?:写|做|实现|开发|负责|审查|审核|排查)|delegate|assign|dispatch)/i;

/**
 * Returns true when the user prompt explicitly requests parallel execution,
 * multi-model delegation, TDD + review, curated workflow modes, or WorkflowNet orchestration.
 * Simple single-step Q&A or small edits MUST return false.
 */
export function shouldEnforceWorkflowEngine(rawText?: string | null): boolean {
  const cleaned = (rawText ?? "")
    .replace(/^(?:@[^\s@]+\s+)+/, "")
    .trim();
  if (!cleaned) return false;
  if (isReadOnlyQueryPrompt(cleaned)) return false;
  if (PURE_CONCEPT_QUESTION_RE.test(cleaned) && !EXECUTION_VERB_RE.test(cleaned)) {
    return false;
  }

  if (EXPLICIT_WORKFLOW_ENGINE_RE.test(cleaned)) return true;
  if (EXPLICIT_PARALLEL_ORCH_RE.test(cleaned)) return true;
  if (DIRECT_SHIP_WORKFLOW_RE.test(cleaned)) return true;
  if (CONFIRMED_PLAN_GREENLIGHT_RE.test(cleaned)) return true;
  if (PARALLEL_KEYWORD_RE.test(cleaned) && EXECUTION_VERB_RE.test(cleaned)) return true;
  if (FULL_TDD_RE.test(cleaned)) return true;
  if (TDD_WITH_ORCH_RE.test(cleaned) && TDD_COMPANION_RE.test(cleaned)) return true;
  if (REVIEW_ORCH_RE.test(cleaned) && EXECUTION_VERB_RE.test(cleaned)) return true;
  if (REVIEW_WORD_RE.test(cleaned) && REVIEW_DELEGATION_COMPANION_RE.test(cleaned)) return true;
  if (SPECIFIC_WORKER_MODEL_RE.test(cleaned) && MODEL_DELEGATION_VERB_RE.test(cleaned)) return true;
  return false;
}

export function buildMandatoryWorkflowDirective(rawText?: string | null): string | null {
  if (!shouldEnforceWorkflowEngine(rawText)) return null;
  return [
    "[MANDATORY WORKFLOW ENGINE]",
    "The user explicitly requested parallel / multi-model / TDD + review / WorkflowNet orchestration.",
    "- Do NOT edit business code yourself directly in this turn.",
    "- You MUST invoke `run_ephemeral_workflow({ name, taskPrompt, nodes })` (or `spawn_workers` if single-stage fan-out) to dispatch the requested parallel `fork` branches with the exact requested `model` / `role` / `workMode` (e.g. `tdd`), optional `approval` gate, and final `review` audit node through the 3pace WorkflowNet engine.",
    "- After dispatching the workflow, finish your turn immediately and let the WorkflowNet engine track live progress and resume/summarize upon completion.",
  ].join("\n");
}

export function resolveBotAutoApprove(
  bot: Bot,
  _snap?: AppBootstrapSnapshot,
  _threadId?: string,
): boolean {
  // CRITICAL: NEVER return false just because requirePlanApproval / approvalMode === "on" is active!
  // Keeping CLI tools callable is mandatory so bots can call spawn_workers / propose_execution_plan cleanly.
  const policy = bot.callPolicy;
  if (bot.isRemoteFriendBot) {
    return Boolean(policy?.allowShellExecution);
  }
  if (policy && policy.allowShellExecution === false && policy.allowDocAndSheetWrite === false) {
    return false;
  }
  return true;
}

export function resolveEffectiveWorkflowTopMode(
  group?: Group | null,
  overrides?: {
    workflowTopMode?: WorkflowTopMode;
    discussion?: DiscussionChannelState | null;
    workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
    designFirst?: RhythmDesignFirst;
    rhythm?: CoreWorkflowRhythm | null;
    specEnabled?: boolean;
    requirePlanApproval?: boolean;
    activeSkillIds?: string[];
    permissionMode?: TurnPermissionMode;
  },
): WorkflowTopMode {
  if (overrides?.permissionMode === "discuss") {
    return "discuss";
  }
  const explicitNonDiscuss = isNonDiscussPermissionMode(overrides?.permissionMode);
  if (explicitNonDiscuss) {
    // Explicit non-discuss permissionMode ("default" | "full_auto" | "approval" | "review_each")
    // MUST NEVER be overridden back into "discuss" by stale workflowTopMode or group.discussionState.enabled.
    if (overrides?.workflowTopMode === "none" || overrides?.workflowTopMode === "execute") {
      return overrides.workflowTopMode;
    }
    if (
      overrides?.permissionMode === "full_auto" &&
      (group?.workflowTopMode === "none" || group?.workflowTopMode === "execute")
    ) {
      return group.workflowTopMode;
    }
  } else {
    if (
      overrides?.workflowTopMode === "none" ||
      overrides?.workflowTopMode === "discuss" ||
      overrides?.workflowTopMode === "execute"
    ) {
      return overrides.workflowTopMode;
    }
    if (overrides?.discussion?.enabled) return "discuss";
    if (
      group?.workflowTopMode === "none" ||
      group?.workflowTopMode === "discuss" ||
      group?.workflowTopMode === "execute"
    ) {
      return group.workflowTopMode;
    }
    if (group?.discussionState?.enabled) return "discuss";
  }
  const hasExecuteConfig = Boolean(
    isApprovalTierPermissionMode(overrides?.permissionMode) ||
      overrides?.rhythm ||
      group?.activeRhythmId ||
      (overrides?.workflowMode && overrides.workflowMode !== "chat") ||
      (group?.workflowMode && group.workflowMode !== "chat") ||
      (overrides?.designFirst && overrides.designFirst !== "off") ||
      overrides?.specEnabled ||
      group?.specEnabled ||
      overrides?.requirePlanApproval ||
      group?.requirePlanApproval ||
      (Array.isArray(overrides?.activeSkillIds) && overrides.activeSkillIds.length > 0) ||
      (Array.isArray(group?.activeSkillIds) && group.activeSkillIds.length > 0),
  );
  return hasExecuteConfig ? "execute" : "none";
}

export function resolveTurnWorkflowSnapshot(
  snap: AppBootstrapSnapshot,
  threadId?: string,
  overrides?: {
    workflowTopMode?: WorkflowTopMode;
    discussion?: DiscussionChannelState | null;
    workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
    designFirst?: RhythmDesignFirst;
    rhythm?: CoreWorkflowRhythm | null;
    workflow?: WorkflowDefinition;
    domain?: ScoreboardDomainId;
    specEnabled?: boolean;
    requirePlanApproval?: boolean;
    thinkingPresetId?: string | null;
    thinkingPreset?: ThinkingModulePreset | null;
    activeSkillIds?: string[];
    permissionMode?: TurnPermissionMode;
  },
): TurnWorkflowSnapshot {
  const thread = threadId ? snap.threads.find((t) => t.id === threadId) : undefined;
  const group = threadId
    ? snap.groups.find((g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId))
    : undefined;
  const workflowTopMode = resolveEffectiveWorkflowTopMode(group, overrides);
  if (workflowTopMode === "none") {
    return {
      workflowTopMode: "none",
      mode: "auto",
      specSplit: "auto",
      designFirst: "off",
      approvalMode:
        overrides?.permissionMode === "full_auto" || overrides?.requirePlanApproval === false
          ? "off"
          : isApprovalTierPermissionMode(overrides?.permissionMode) || overrides?.requirePlanApproval === true
            ? "on"
            : group?.approvalPolicy === "strict"
              ? "on"
              : "auto",
      modelTier: "auto",
      effortLevel: "auto",
      execution: "auto",
      verification: "auto",
      verifierModel: "auto",
      ...(overrides?.domain ? { domain: overrides.domain } : {}),
      ...(overrides?.thinkingPresetId !== undefined ? { thinkingPresetId: overrides.thinkingPresetId } : {}),
      ...(overrides?.thinkingPreset !== undefined ? { thinkingPreset: overrides.thinkingPreset } : {}),
    };
  }
  if (workflowTopMode === "discuss") {
    return {
      workflowTopMode: "discuss",
      mode: "auto",
      specSplit: "auto",
      designFirst: "auto",
      approvalMode: "auto",
      modelTier: "auto",
      effortLevel: "auto",
      execution: "auto",
      verification: "auto",
      verifierModel: "auto",
      ...(overrides?.domain ? { domain: overrides.domain } : {}),
    };
  }
  const activeRhythm =
    overrides?.rhythm !== undefined
      ? (overrides.rhythm ?? undefined)
      : (group?.activeRhythmId ? (snap.coreWorkflows ?? []).find((r) => r.id === group.activeRhythmId) : undefined);
  const activeWorkflow =
    overrides?.workflow ??
    (group?.activeWorkflowId ? (snap.workflows ?? []).find((w) => w.id === group.activeWorkflowId) : undefined);

  const isExplicitChatMode = overrides?.workflowMode === "chat";
  const isExecMode = (v: unknown): v is WorkflowExecutionMode =>
    v === "solo" || v === "parallel" || v === "self_claim" || v === "blind";

  let mode: WorkflowExecutionMode | "auto" = "auto";
  if (isExplicitChatMode) {
    mode = "auto";
  } else if (isExecMode(overrides?.workflowMode)) {
    mode = overrides.workflowMode;
  } else if (activeRhythm) {
    if (isExecMode(activeRhythm.workMode)) {
      mode = activeRhythm.workMode;
    } else if (activeRhythm.workMode === "dispatch") {
      mode =
        activeRhythm.dispatchStrategy === "pool"
          ? "self_claim"
          : activeRhythm.dispatchStrategy === "arena"
            ? "blind"
            : "parallel";
    }
  }
  if (
    !isExplicitChatMode &&
    mode === "auto" &&
    overrides?.workflowMode === undefined &&
    overrides?.rhythm === undefined &&
    isExecMode(group?.workflowMode)
  ) {
    mode = group.workflowMode;
  }

  const effectiveSpecFlag = isExplicitChatMode
    ? overrides?.specEnabled === true
    : overrides?.specEnabled !== undefined
      ? overrides.specEnabled
      : Boolean(group?.specEnabled);
  let specSplit: RhythmSpecSplit = isExplicitChatMode
    ? effectiveSpecFlag
      ? "on"
      : "auto"
    : activeRhythm?.specSplit ?? (effectiveSpecFlag ? "on" : "auto");
  if (mode === "self_claim") {
    specSplit = "on";
  }

  const effectiveRequireApprovalOverride: boolean | undefined =
    overrides?.permissionMode === "full_auto"
      ? false
      : isApprovalTierPermissionMode(overrides?.permissionMode)
        ? true
        : overrides?.requirePlanApproval;
  const effectiveRequireApproval = isExplicitChatMode
    ? effectiveRequireApprovalOverride === true
    : effectiveRequireApprovalOverride !== undefined
      ? effectiveRequireApprovalOverride
      : Boolean(group?.requirePlanApproval);
  let approvalMode: RhythmApprovalMode =
    effectiveRequireApprovalOverride === false
      ? "off"
      : effectiveRequireApprovalOverride === true
        ? "on"
        : isExplicitChatMode
          ? effectiveRequireApproval
            ? "on"
            : "auto"
          : activeRhythm?.approvalMode ?? "auto";
  if (
    effectiveRequireApprovalOverride !== false &&
    !isExplicitChatMode &&
    approvalMode === "auto" &&
    (effectiveRequireApproval ||
      group?.approvalPolicy === "strict" ||
      activeRhythm?.requirePlanApproval ||
      activeWorkflow?.requirePlanApproval ||
      activeRhythm?.execution === "confirm_first")
  ) {
    approvalMode = "on";
  } else if (
    effectiveRequireApprovalOverride !== false &&
    !isExplicitChatMode &&
    (effectiveRequireApproval || group?.approvalPolicy === "strict") &&
    activeRhythm?.approvalMode !== "off"
  ) {
    approvalMode = "on";
  }

  const effortLevel: RhythmEffort = activeRhythm?.effortLevel ?? activeRhythm?.defaultEffort ?? "auto";
  const modelTier: RhythmModelTier = activeRhythm?.modelTier ?? "auto";
  const execution: RhythmExecution = activeRhythm?.execution ?? "auto";
  const verification: RhythmVerification = activeRhythm?.verification ?? "auto";
  const verifierModel: string = activeRhythm?.verifierModel ?? "auto";
  const explicitDesignFirst =
    overrides?.designFirst === "auto" ||
    overrides?.designFirst === "off" ||
    overrides?.designFirst === "self_design" ||
    overrides?.designFirst === "align_first"
      ? overrides.designFirst
      : undefined;
  const designFirst: RhythmDesignFirst = explicitDesignFirst
    ? explicitDesignFirst
    : isExplicitChatMode
      ? "off"
      : normalizeDesignFirstMode({
          designFirst: activeRhythm?.designFirst,
          specSplit,
        });

  return {
    workflowTopMode,
    mode,
    specSplit,
    designFirst,
    approvalMode,
    modelTier,
    effortLevel,
    execution,
    verification,
    verifierModel,
    ...(overrides?.domain ? { domain: overrides.domain } : {}),
    ...(overrides?.thinkingPresetId !== undefined ? { thinkingPresetId: overrides.thinkingPresetId } : {}),
    ...(overrides?.thinkingPreset !== undefined ? { thinkingPreset: overrides.thinkingPreset } : {}),
    ...(overrides?.activeSkillIds !== undefined ? { activeSkillIds: overrides.activeSkillIds } : {}),
  };
}

export function isWorkflowOrchestratedTurn(wf?: TurnWorkflowSnapshot): boolean {
  if (!wf) return false;
  if (wf.mode === "parallel" || wf.mode === "self_claim" || wf.mode === "blind") return true;
  if (wf.approvalMode === "on") return true;
  if (wf.specSplit === "on") return true;
  return false;
}

export interface ParsedWorkflowPlan {
  title: string;
  workers: Array<{ role: string; task: string; model?: string; engine?: AiEngineId }>;
  claimTasks: Array<{ title: string; prompt: string }>;
  workerCount: number;
  steps: Array<{ title: string; prompt: string }>;
}

const VALID_PLAN_ENGINES = new Set<string>([
  "codex",
  "claude",
  "antigravity",
  "antigravity-acp",
  "gemini",
  "openai",
  "grok",
  "deepseek",
  "kimi",
  "qwen",
  "glm",
  "minimax",
  "muse",
  "step",
  "hunyuan",
  "doubao",
]);

function extractJsonObjectFromText(rawText: string): Record<string, unknown> | null {
  const text = (rawText ?? "").trim();
  if (!text) return null;

  // 1. Prefer fenced ```json ... ``` or ``` ... ``` blocks
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    const candidate = match[1]?.trim();
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next block
    }
  }

  // 2. Try direct JSON object or outermost { ... }
  try {
    const direct = JSON.parse(text) as unknown;
    if (direct && typeof direct === "object" && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const sliced = JSON.parse(text.slice(firstBrace, lastBrace + 1)) as unknown;
      if (sliced && typeof sliced === "object" && !Array.isArray(sliced)) {
        return sliced as Record<string, unknown>;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function parseNumberedFallbackItems(rawText: string): Array<{ head: string; body: string }> {
  const items: Array<{ head: string; body: string }> = [];
  const lines = (rawText ?? "").split(/\r?\n/);
  for (const rawLine of lines) {
    const m = rawLine.match(/^\s*(?:\d+[.)、]|[-*•])\s+(.+)$/);
    if (!m?.[1]) continue;
    const cleaned = m[1]
      .replace(/\*\*/g, "")
      .replace(/^\[[^\]]*\]\s*/, "")
      .trim();
    if (!cleaned || cleaned.length < 3) continue;
    const sep = cleaned.match(/^([^:：—–-]{2,36})\s*[:：—–-]\s*(.+)$/);
    if (sep?.[1] && sep[2]?.trim()) {
      const head = sep[1].replace(/^@+/, "").trim();
      const body = sep[2].trim();
      items.push({ head, body });
    } else {
      items.push({ head: cleaned.slice(0, 32), body: cleaned });
    }
  }
  return items;
}

export function parseStructuredWorkflowPlan(
  rawText: string,
  mode: WorkflowExecutionMode,
  fallbackTitle: string,
  fallbackRequest: string,
): ParsedWorkflowPlan {
  const cleanTitle = fallbackTitle.trim() || "执行计划";
  const cleanReq = fallbackRequest.trim() || cleanTitle;
  const jsonObj = extractJsonObjectFromText(rawText);

  let title = cleanTitle;
  const workers: ParsedWorkflowPlan["workers"] = [];
  const claimTasks: ParsedWorkflowPlan["claimTasks"] = [];
  const steps: ParsedWorkflowPlan["steps"] = [];
  let workerCount = 2;

  if (jsonObj) {
    if (typeof jsonObj.title === "string" && jsonObj.title.trim()) {
      title = jsonObj.title.trim().slice(0, 80);
    }
    if (typeof jsonObj.workerCount === "number" && Number.isFinite(jsonObj.workerCount)) {
      workerCount = Math.max(1, Math.min(6, Math.round(jsonObj.workerCount)));
    }
    if (Array.isArray(jsonObj.workers)) {
      for (const item of jsonObj.workers) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const role = String(rec.role ?? rec.name ?? rec.title ?? "").trim();
        const task = String(rec.task ?? rec.prompt ?? rec.instruction ?? "").trim();
        const model = typeof rec.model === "string" && rec.model.trim() ? rec.model.trim() : undefined;
        const rawEng = typeof rec.engine === "string" ? rec.engine.trim() : "";
        const engine = VALID_PLAN_ENGINES.has(rawEng) ? (rawEng as AiEngineId) : undefined;
        if (role && task) {
          workers.push({ role, task, ...(model ? { model } : {}), ...(engine ? { engine } : {}) });
        }
      }
    }
    const rawClaimArr = Array.isArray(jsonObj.claimTasks)
      ? jsonObj.claimTasks
      : Array.isArray(jsonObj.tasks)
        ? jsonObj.tasks
        : Array.isArray(jsonObj.tickets)
          ? jsonObj.tickets
          : [];
    for (const item of rawClaimArr) {
      if (typeof item === "string" && item.trim()) {
        claimTasks.push({ title: item.trim().slice(0, 48), prompt: item.trim() });
        continue;
      }
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const t = String(rec.title ?? rec.name ?? "").trim();
      const p = String(rec.prompt ?? rec.task ?? rec.description ?? t).trim();
      if (t || p) {
        claimTasks.push({ title: (t || p).slice(0, 64), prompt: p || t });
      }
    }
    if (Array.isArray(jsonObj.steps)) {
      for (const item of jsonObj.steps) {
        if (typeof item === "string" && item.trim()) {
          steps.push({ title: item.trim().slice(0, 64), prompt: item.trim() });
          continue;
        }
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const t = String(rec.title ?? rec.name ?? "").trim();
        const p = String(rec.prompt ?? rec.description ?? rec.detail ?? t).trim();
        if (t || p) {
          steps.push({ title: (t || p).slice(0, 64), prompt: p || t });
        }
      }
    }
  }

  // Fallback parser for numbered / bulleted lists when model omits JSON fences
  const fallbackList = parseNumberedFallbackItems(rawText);
  if (mode === "parallel" && workers.length === 0) {
    if (claimTasks.length > 0) {
      for (const ct of claimTasks) {
        workers.push({ role: ct.title, task: ct.prompt });
      }
    } else if (steps.length > 0) {
      for (const st of steps) {
        workers.push({ role: st.title, task: st.prompt });
      }
    } else if (fallbackList.length > 0) {
      for (let i = 0; i < Math.min(6, fallbackList.length); i += 1) {
        const it = fallbackList[i]!;
        workers.push({ role: it.head || `子任务 ${i + 1}`, task: it.body });
      }
    } else {
      workers.push(
        { role: "核心实现", task: cleanReq },
        { role: "核验与边界复查", task: `围绕「${title}」核查边界条件、潜在风险并补充验证方案。` },
      );
    }
  }

  if (mode === "self_claim" && claimTasks.length === 0) {
    if (workers.length > 0) {
      for (const w of workers) {
        claimTasks.push({ title: w.role, prompt: w.task });
      }
    } else if (steps.length > 0) {
      for (const st of steps) {
        claimTasks.push({ title: st.title, prompt: st.prompt });
      }
    } else if (fallbackList.length > 0) {
      for (let i = 0; i < Math.min(8, fallbackList.length); i += 1) {
        const it = fallbackList[i]!;
        claimTasks.push({ title: it.head || `Ticket ${i + 1}`, prompt: it.body });
      }
    } else {
      claimTasks.push(
        { title: "需求实现与核心改动", prompt: cleanReq },
        { title: "边界校验与验证回归", prompt: `核查「${title}」的边界条件、错误处理并完成验证检查。` },
      );
    }
  }

  if (mode === "solo" && steps.length === 0) {
    if (claimTasks.length > 0) {
      for (const ct of claimTasks) {
        steps.push({ title: ct.title, prompt: ct.prompt });
      }
    } else if (workers.length > 0) {
      for (const w of workers) {
        steps.push({ title: w.role, prompt: w.task });
      }
    } else if (fallbackList.length > 0) {
      for (let i = 0; i < Math.min(8, fallbackList.length); i += 1) {
        const it = fallbackList[i]!;
        steps.push({ title: it.head || `步骤 ${i + 1}`, prompt: it.body });
      }
    } else {
      steps.push({ title, prompt: cleanReq });
    }
  }

  if (mode === "self_claim") {
    workerCount = Math.max(1, Math.min(6, workerCount, Math.max(2, claimTasks.length)));
  }

  return { title, workers, claimTasks, workerCount, steps };
}

export function buildSilentPlanningPrompt(
  mode: WorkflowExecutionMode,
  specSplit: boolean,
  userPrompt: string,
): string {
  const schemaExample =
    mode === "parallel"
      ? '```json\n{"title": "任务总标题", "workers": [{"role": "专项角色名", "task": "清晰具体的执行任务与验收标准"}]}\n```'
      : mode === "self_claim"
        ? '```json\n{"title": "任务总标题", "claimTasks": [{"title": "Ticket 标题", "prompt": "清晰具体的范围、目标与验收标准"}], "workerCount": 2}\n```'
        : '```json\n{"title": "执行方案标题", "steps": [{"title": "步骤标题", "prompt": "本步骤具体执行内容与验证点"}]}\n```';

  const lines = [
    "[Server-Enforced Planning Turn — 规划拆解阶段]",
    "当前处于任务编排规划阶段：**请勿直接编写最终回答，也不要直接修改文件**。",
    specSplit
      ? "当前已开启拆单（specSplit: on），请将任务拆解为边界清晰、粒度合理、可独立验证的 Tickets。"
      : "请梳理出精炼清晰的执行拆解计划。",
    "请严格输出如下 JSON 代码块（仅输出该 JSON 块即可，无需多余寒暄；若你直接调用了 `spawn_workers` MCP 工具则无需重复输出）：",
    schemaExample,
    "",
    userPrompt,
  ];
  return lines.join("\n");
}

export function hasActiveLiveWorkers(tl: TaskLineItem | undefined): boolean {
  if (!tl) return false;
  if ((tl.subagents ?? []).some((s) => (s as { isWorker?: boolean }).isWorker === true && s.status === "running")) {
    return true;
  }
  if ((tl.liveTaskCard?.workers ?? []).some((w) => w.status === "running")) return true;
  if ((tl.liveTaskCard?.claimPool?.tasks ?? []).some((t) => t.status === "pending" || t.status === "claimed")) {
    return true;
  }
  return false;
}

export function syncLiveTaskCardToolCallsInDraft(
  snap: AppBootstrapSnapshot,
  threadId: string,
  taskLineId: string | null | undefined,
  toolCalls: RecordedToolCall[],
): void {
  if (!taskLineId) return;
  const tl = (snap.taskLines ?? []).find((t) => t.id === taskLineId);
  if (!tl?.liveTaskCard) return;
  const now = Date.now();
  tl.liveTaskCard.toolCallCount = toolCalls.length;
  tl.liveTaskCard.updatedAt = now;
  if (tl.liveTaskCard.steps && tl.liveTaskCard.steps.length > 0) {
    const runningStep =
      tl.liveTaskCard.steps.find((s) => s.status === "running") ??
      tl.liveTaskCard.steps[tl.liveTaskCard.steps.length - 1];
    if (runningStep) {
      runningStep.toolCalls = toolCalls.map((t) => ({
        id: t.id,
        name: t.name,
        summary: t.summary,
        status: t.status,
      }));
    }
  }
  const threadMsgs = snap.messagesByThread[threadId] ?? [];
  const cardMsg =
    (tl.cardMessageId ? threadMsgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
    threadMsgs.find((m) => m.liveTaskCard?.taskLineId === taskLineId);
  if (cardMsg) {
    cardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
  }
}

export function normalizeSyncedToolName(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const afterColon = trimmed.includes(":") ? trimmed.slice(trimmed.lastIndexOf(":") + 1) : trimmed;
  const afterDoubleUnderscore = afterColon.includes("__")
    ? afterColon.slice(afterColon.lastIndexOf("__") + 2)
    : afterColon;
  return afterDoubleUnderscore.trim();
}

function mapExternalStepStatus(raw: unknown): "pending" | "running" | "done" | "blocked" {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "done" || s === "completed" || s === "skipped" || s === "finished") return "done";
  if (s === "in_progress" || s === "running" || s === "active" || s === "working") return "running";
  if (s === "failed" || s === "blocked" || s === "error") return "blocked";
  return "pending";
}

const REVIEW_NODE_KINDS = new Set(["review", "gate", "approval", "blind_review", "review_gate"]);
const COLLAB_NODE_KINDS = new Set(["agent", "parallel", "fork", "worker", "subagent", "fanout"]);
const REVIEW_LABEL_RE = /(?:review|audit|gate|approval|审核|评审|终审|验收|复核)/i;

export interface WorkflowMirrorPhaseInput {
  phase?: string | null;
  mode?: string | null;
  reviewGate?: { status?: string | null; mode?: string | null } | null;
  approvalGate?: { status?: string | null; required?: boolean } | null;
  workers?: ReadonlyArray<{ status?: string | null; role?: string | null }> | null;
  steps?: ReadonlyArray<{
    status?: string | null;
    title?: string | null;
    nodeKind?: string | null;
    kind?: string | null;
  }> | null;
  nodeStates?: Record<string, { status?: string | null; kind?: string | null; nodeKind?: string | null }> | null;
}

/**
 * Derive workflow-level BotTurnPhase from active workflow/task-card state.
 * - review / gate nodes running -> "reviewing"
 * - agent / parallel / worker / subagent nodes running -> "collaborating"
 * - otherwise -> null (caller keeps tool-derived or default "thinking" phase)
 */
export function deriveWorkflowMirrorTurnPhase(
  input: WorkflowMirrorPhaseInput | null | undefined,
  subagents?: ReadonlyArray<{ status?: string | null; role?: string | null }> | null,
): BotTurnPhase | null {
  if (!input && (!subagents || subagents.length === 0)) return null;

  const isRunningStatus = (status?: string | null): boolean =>
    status === "running" || status === "in_progress" || status === "claimed" || status === "active";

  if (input?.reviewGate?.status === "running") {
    return "reviewing";
  }

  let hasRunningCollab = false;

  if (input?.nodeStates) {
    for (const st of Object.values(input.nodeStates)) {
      if (!st || !isRunningStatus(st.status)) continue;
      const kind = String(st.kind ?? st.nodeKind ?? "").trim().toLowerCase();
      if (REVIEW_NODE_KINDS.has(kind)) return "reviewing";
      if (COLLAB_NODE_KINDS.has(kind)) hasRunningCollab = true;
    }
  }

  for (const step of input?.steps ?? []) {
    if (!step || !isRunningStatus(step.status)) continue;
    const kind = String(step.nodeKind ?? step.kind ?? "").trim().toLowerCase();
    if (REVIEW_NODE_KINDS.has(kind)) return "reviewing";
    if (COLLAB_NODE_KINDS.has(kind)) hasRunningCollab = true;
  }

  for (const sub of subagents ?? []) {
    if (!sub || !isRunningStatus(sub.status)) continue;
    if (sub.role && REVIEW_LABEL_RE.test(sub.role)) return "reviewing";
    hasRunningCollab = true;
  }

  for (const worker of input?.workers ?? []) {
    if (!worker || !isRunningStatus(worker.status)) continue;
    if (worker.role && REVIEW_LABEL_RE.test(worker.role)) return "reviewing";
    hasRunningCollab = true;
  }

  if (hasRunningCollab) return "collaborating";

  if (
    (input?.phase === "running" || input?.phase === "dispatching") &&
    (input.mode === "parallel" || input.mode === "blind" || input.mode === "self_claim")
  ) {
    return "collaborating";
  }

  return null;
}

export function syncWorkflowBotTurnPhaseInDraft(
  snap: AppBootstrapSnapshot,
  botId: string | null | undefined,
  input: WorkflowMirrorPhaseInput | null | undefined,
  subagents?: ReadonlyArray<{ status?: string | null; role?: string | null }> | null,
): BotTurnPhase | null {
  if (!botId) return null;
  const derived = deriveWorkflowMirrorTurnPhase(input, subagents);
  if (!derived) return null;
  const bot = snap.bots.find((b) => b.id === botId);
  if (bot && bot.busy && bot.turnPhase !== "waiting_approval") {
    bot.turnPhase = derived;
  }
  return derived;
}

export function mirrorStepsToLiveTaskCardInDraft(
  snap: AppBootstrapSnapshot,
  threadId: string,
  tl: TaskLineItem,
  now: number,
): Message | null {
  if (!tl.liveTaskCard) return null;
  tl.liveTaskCard.steps = tl.steps.map((s) => ({
    id: s.id,
    title: s.title,
    status: s.status,
  }));

  if (Array.isArray(tl.subagents) && tl.subagents.length > 0) {
    const existingWorkers = Array.isArray(tl.liveTaskCard.workers)
      ? tl.liveTaskCard.workers.map((w) => ({ ...w }))
      : [];
    const byId = new Map<string, number>();
    for (let i = 0; i < existingWorkers.length; i += 1) {
      byId.set(existingWorkers[i]!.id, i);
    }
    for (const sub of tl.subagents) {
      const subExt = sub as SubagentRun & { model?: string; finishedAt?: number };
      const subBot = snap.bots.find((b) => b.id === sub.botId);
      const mappedStatus: LiveTaskWorkerSlot["status"] =
        sub.status === "done" ? "done" : sub.status === "failed" ? "failed" : "running";
      const completedAt =
        typeof subExt.finishedAt === "number"
          ? subExt.finishedAt
          : mappedStatus === "done" || mappedStatus === "failed"
            ? now
            : undefined;
      const idx = byId.get(sub.id);
      if (idx !== undefined) {
        const prev = existingWorkers[idx]!;
        existingWorkers[idx] = {
          ...prev,
          role: sub.role || prev.role,
          task: sub.summary || prev.task,
          status: mappedStatus,
          summary: sub.summary || prev.summary,
          startedAt: prev.startedAt ?? sub.startedAt,
          ...(completedAt !== undefined ? { completedAt: prev.completedAt ?? completedAt } : {}),
        };
      } else {
        const slot: LiveTaskWorkerSlot = {
          id: sub.id,
          role: sub.role,
          engine: subBot?.engine ?? "codex",
          model: subExt.model || subBot?.model || "subagent",
          task: sub.summary,
          status: mappedStatus,
          summary: sub.summary,
          startedAt: sub.startedAt,
          ...(completedAt !== undefined ? { completedAt } : {}),
        };
        byId.set(sub.id, existingWorkers.length);
        existingWorkers.push(slot);
      }
    }
    tl.liveTaskCard.workers = existingWorkers;
  }

  tl.liveTaskCard.updatedAt = now;
  if (tl.status === "running") {
    syncWorkflowBotTurnPhaseInDraft(snap, tl.leadBotId, tl.liveTaskCard, tl.subagents);
  }
  const threadMsgs = snap.messagesByThread[threadId] ?? [];
  const cardMsg =
    (tl.cardMessageId ? threadMsgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
    threadMsgs.find((m) => m.liveTaskCard?.taskLineId === tl.id);
  if (cardMsg) {
    cardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
    return cardMsg;
  }
  return null;
}

function isPlaceholderOrAutoStep(step: { id: string }): boolean {
  return step.id.startsWith("st_") || step.id.startsWith("auto_phase_");
}

function hasNativeDecomposition(tl: TaskLineItem): boolean {
  if (Array.isArray(tl.subagents) && tl.subagents.length > 0) return true;
  const realToolOrStepCount = tl.steps.filter(
    (s) =>
      s.id.startsWith("sync_step_") ||
      s.id.startsWith("sync_task_") ||
      s.id.startsWith("subagent_") ||
      s.id.startsWith("auto_phase_"),
  ).length;
  return realToolOrStepCount >= 1;
}

export function ensureLiveTaskCardForP2pInDraft(
  snap: AppBootstrapSnapshot,
  threadId: string,
  tl: TaskLineItem,
  botId: string,
  now: number,
): boolean {
  if (tl.liveTaskCard) return false;
  const isP2p = isP2pSharedThread(snap, threadId);
  if (!isP2p && !hasNativeDecomposition(tl)) return false;
  const botName = snap.bots.find((b) => b.id === botId)?.name ?? "AI";
  const card: NonNullable<TaskLineItem["liveTaskCard"]> = {
    taskLineId: tl.id,
    mode: "solo",
    specEnabled: false,
    approvalRequired: false,
    phase: "running",
    leadBotId: tl.leadBotId || botId,
    title: tl.title,
    startedAt: tl.createdAt ?? now,
    updatedAt: now,
    steps: [],
    workers: [],
  };
  tl.liveTaskCard = card;
  const threadMsgs = (snap.messagesByThread[threadId] ??= []);
  const leadId = tl.leadBotId || botId;
  const existing =
    (tl.cardMessageId ? threadMsgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
    threadMsgs.find((m) => m.liveTaskCard?.taskLineId === tl.id);
  if (existing) {
    existing.kind = "task_card";
    if (!existing.text?.trim()) {
      existing.text = card.title;
    }
    existing.liveTaskCard = structuredClone(card);
    tl.cardMessageId = existing.id;
    return true;
  }
  for (let i = threadMsgs.length - 1; i >= 0; i -= 1) {
    const m = threadMsgs[i] as (Message & { streaming?: boolean }) | undefined;
    if (
      m &&
      m.role === "bot" &&
      m.senderBotId === leadId &&
      (m.streaming === true || (m.kind === "text" && !m.text?.trim()))
    ) {
      m.kind = "task_card";
      if (!m.text?.trim()) {
        m.text = card.title;
      }
      m.liveTaskCard = structuredClone(card);
      tl.cardMessageId = m.id;
      return true;
    }
  }
  const cardMsg: Message = {
    id: makeId("msg"),
    threadId,
    role: "bot",
    senderBotId: leadId,
    senderName: botName,
    kind: "task_card",
    text: card.title,
    liveTaskCard: structuredClone(card),
    createdAt: tl.createdAt ?? now,
  };
  threadMsgs.push(cardMsg);
  tl.cardMessageId = cardMsg.id;
  return true;
}

function sanitizeToolUseIdForStep(toolUseId: string): string {
  return toolUseId.trim().replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 48);
}

export function syncToolEventToTaskLineInDraft(
  snap: AppBootstrapSnapshot,
  threadId: string,
  taskLineId: string | null | undefined,
  botId: string,
  tool: CliToolEvent,
): boolean {
  const toolName = normalizeSyncedToolName(tool.name);
  const input = tool.input ?? {};
  const now = Date.now();
  const botName = snap.bots.find((b) => b.id === botId)?.name;
  const toolUseId = typeof tool.toolUseId === "string" && tool.toolUseId.trim() ? tool.toolUseId.trim() : "";
  const toolUseStepId = toolUseId ? `subagent_${sanitizeToolUseIdForStep(toolUseId)}` : "";

  const findExistingTaskLine = (): TaskLineItem | undefined =>
    (taskLineId ? (snap.taskLines ?? []).find((t) => t.id === taskLineId) : undefined) ??
    (snap.taskLines ?? []).find(
      (t) =>
        t.threadId === threadId &&
        t.leadBotId === botId &&
        (t.status === "running" || t.status === "waiting_user"),
    );

  const getOrCreateTaskLine = (fallbackTitle: string): TaskLineItem => {
    snap.taskLines ??= [];
    const existing = findExistingTaskLine();
    if (existing) return existing;
    const created: TaskLineItem = {
      id: taskLineId || makeId("tl"),
      threadId,
      title: fallbackTitle.slice(0, 80) || `${botName ?? "AI"} 执行任务`,
      status: "running",
      leadBotId: botId,
      steps: [],
      subagents: [],
      progressPct: 0,
      createdAt: now,
      completedAt: null,
      source: "live",
      updatedAt: now,
    };
    snap.taskLines.unshift(created);
    if (snap.taskLines.length > MAX_TASK_LINES) {
      let overflow = snap.taskLines.length - MAX_TASK_LINES;
      for (let i = snap.taskLines.length - 1; i >= 0 && overflow > 0; i -= 1) {
        if (snap.taskLines[i]?.status !== "running") {
          snap.taskLines.splice(i, 1);
          overflow -= 1;
        }
      }
    }
    return created;
  };

  // Match tool_result completion by toolUseId without auto-creating a taskLine for unrelated tools
  if (toolName === "tool_result") {
    if (!toolUseStepId) return false;
    const tl = findExistingTaskLine();
    if (!tl) return false;
    const matchedStep = tl.steps.find((s) => s.id === toolUseStepId);
    const matchedSub = (tl.subagents ?? []).find((sub) => sub.id === toolUseStepId);
    if (!matchedStep && !matchedSub) return false;
    // A failed tool call (is_error) is NOT completed work: block the step / fail the subagent so it
    // never inflates progressPct.
    const failed = tool.state === "error";
    if (matchedStep) matchedStep.status = failed ? "blocked" : "done";
    if (matchedSub) matchedSub.status = failed ? "failed" : "done";
    const total = tl.steps.length;
    const doneCount = tl.steps.filter((s) => s.status === "done").length;
    tl.progressPct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
    tl.updatedAt = now;
    mirrorStepsToLiveTaskCardInDraft(snap, threadId, tl, now);
    return true;
  }

  if (
    toolName === "update_steps" ||
    toolName === "todowrite" ||
    toolName === "todo_write" ||
    toolName === "update_plan" ||
    toolName === "todo_list" ||
    toolName === "tasklist"
  ) {
    const rawList = input.steps ?? input.todos ?? input.plan ?? input.items ?? input.tasks;
    if (!Array.isArray(rawList) || rawList.length === 0) return false;
    const mapped: TaskLineItem["steps"] = [];
    for (let i = 0; i < rawList.length; i += 1) {
      const item = rawList[i];
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const title = String(rec.title ?? rec.content ?? rec.step ?? rec.label ?? rec.text ?? rec.subject ?? "").trim();
      if (!title) continue;
      const status =
        typeof rec.completed === "boolean"
          ? rec.completed
            ? "done"
            : "pending"
          : mapExternalStepStatus(rec.status);
      mapped.push({
        id: `sync_step_${i + 1}`,
        title: title.slice(0, 80),
        status,
        ...(botName ? { assigneeName: botName } : {}),
      });
    }
    if (mapped.length === 0) return false;
    const tl = getOrCreateTaskLine(mapped[0]!.title);
    tl.steps = mapped;
    const doneCount = mapped.filter((s) => s.status === "done").length;
    tl.progressPct = Math.round((doneCount / mapped.length) * 100);
    tl.updatedAt = now;
    ensureLiveTaskCardForP2pInDraft(snap, threadId, tl, botId, now);
    mirrorStepsToLiveTaskCardInDraft(snap, threadId, tl, now);
    return true;
  }

  if (toolName === "taskcreate") {
    const title = String(input.subject ?? input.title ?? input.description ?? tool.summary ?? "").trim();
    if (!title) return false;
    const tl = getOrCreateTaskLine(title);
    if (tl.steps.length > 0 && tl.steps.every((s) => isPlaceholderOrAutoStep(s))) {
      tl.steps = [];
    }
    const clippedTitle = title.slice(0, 80);
    const explicitTaskId = input.taskId !== undefined && String(input.taskId).trim()
      ? String(input.taskId).trim()
      : "";
    const existingSyncTasks = tl.steps.filter((s) => s.id.startsWith("sync_task_"));
    const duplicateByTitle = !explicitTaskId
      ? existingSyncTasks.find((s) => s.title === clippedTitle)
      : undefined;
    const stepId = explicitTaskId
      ? `sync_task_${explicitTaskId}`
      : duplicateByTitle
        ? duplicateByTitle.id
        : `sync_task_${existingSyncTasks.length + 1}`;
    const nextStatus = mapExternalStepStatus(input.status ?? "pending");
    const existingStep = tl.steps.find((s) => s.id === stepId);
    if (existingStep) {
      existingStep.title = clippedTitle;
      existingStep.status = nextStatus;
    } else {
      tl.steps.push({
        id: stepId,
        title: clippedTitle,
        status: nextStatus,
        ...(botName ? { assigneeName: botName } : {}),
      });
    }
    const doneCount = tl.steps.filter((s) => s.status === "done").length;
    tl.progressPct = tl.steps.length > 0 ? Math.round((doneCount / tl.steps.length) * 100) : 0;
    tl.updatedAt = now;
    ensureLiveTaskCardForP2pInDraft(snap, threadId, tl, botId, now);
    mirrorStepsToLiveTaskCardInDraft(snap, threadId, tl, now);
    return true;
  }

  if (toolName === "taskupdate") {
    const rawTaskId = input.taskId !== undefined ? String(input.taskId).trim() : "";
    const title = String(input.subject ?? input.title ?? "").trim();
    const existingTl = findExistingTaskLine();
    if (!existingTl && !title) return false;
    const tl = existingTl ?? getOrCreateTaskLine(title);
    const byId = rawTaskId
      ? tl.steps.find((s) => s.id === `sync_task_${rawTaskId}` || s.id === `sync_step_${rawTaskId}`)
      : undefined;
    const numericIdx = rawTaskId && /^\d+$/.test(rawTaskId) ? Number(rawTaskId) - 1 : -1;
    let byIdx: TaskLineItem["steps"][number] | undefined;
    if (!byId && numericIdx >= 0) {
      const syncTaskSteps = tl.steps.filter((s) => s.id.startsWith("sync_task_"));
      if (numericIdx < syncTaskSteps.length) {
        byIdx = syncTaskSteps[numericIdx];
      } else {
        const realSteps = tl.steps.filter((s) => !isPlaceholderOrAutoStep(s));
        if (numericIdx < realSteps.length) {
          byIdx = realSteps[numericIdx];
        }
      }
    }
    const byTitle = !byId && !byIdx && title ? tl.steps.find((s) => s.title === title) : undefined;
    const targetStep = byId ?? byIdx ?? byTitle;
    const nextStatus = input.status !== undefined ? mapExternalStepStatus(input.status) : undefined;
    if (targetStep) {
      if (title) targetStep.title = title.slice(0, 80);
      if (nextStatus) targetStep.status = nextStatus;
    } else if (title) {
      if (tl.steps.length > 0 && tl.steps.every((s) => isPlaceholderOrAutoStep(s))) {
        tl.steps = [];
      }
      tl.steps.push({
        id: rawTaskId ? `sync_task_${rawTaskId}` : `sync_task_${tl.steps.filter((s) => s.id.startsWith("sync_task_")).length + 1}`,
        title: title.slice(0, 80),
        status: nextStatus ?? "running",
        ...(botName ? { assigneeName: botName } : {}),
      });
    } else {
      return false;
    }
    const doneCount = tl.steps.filter((s) => s.status === "done").length;
    tl.progressPct = tl.steps.length > 0 ? Math.round((doneCount / tl.steps.length) * 100) : 0;
    tl.updatedAt = now;
    ensureLiveTaskCardForP2pInDraft(snap, threadId, tl, botId, now);
    mirrorStepsToLiveTaskCardInDraft(snap, threadId, tl, now);
    return true;
  }

  if (
    toolName === "invoke_subagent" ||
    toolName === "spawn_subagent" ||
    toolName === "task" ||
    toolName === "agent" ||
    toolName === "spawn_agent" ||
    toolName === "wait_agent" ||
    toolName === "send_input" ||
    toolName === "collab_tool_call" ||
    toolName === "run_workflow" ||
    toolName === "swarm"
  ) {
    const role = String(
      input.Role ??
        input.role ??
        input.subagent_type ??
        input.TypeName ??
        input.agent_type ??
        input.name ??
        input.receiver_thread_id ??
        "",
    ).trim();
    const prompt = String(
      input.Prompt ??
        input.prompt ??
        input.description ??
        input.brief ??
        input.message ??
        input.title ??
        tool.summary ??
        "",
    ).trim();
    const title = role
      ? prompt
        ? `${role}: ${prompt.slice(0, 48)}`
        : role
      : prompt
        ? `子代理: ${prompt.slice(0, 48)}`
        : "子代理任务";
    const keySlug = (role || title).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "_").slice(0, 32) || "worker";
    const stepId = toolUseStepId || `subagent_${keySlug}`;
    const nextStatus: "running" | "done" | "blocked" =
      tool.state === "done" ? "done" : tool.state === "error" ? "blocked" : "running";
    const nextSubStatus: SubagentRun["status"] =
      nextStatus === "blocked" ? "failed" : nextStatus;

    const tl = getOrCreateTaskLine(title);

    const existingStep = toolUseStepId
      ? tl.steps.find((s) => s.id === toolUseStepId)
      : (tl.steps.find((s) => s.id === stepId) ??
          (role ? tl.steps.find((s) => s.id.startsWith("subagent_") && s.assigneeName === role) : undefined));

    if (existingStep) {
      existingStep.status = nextStatus;
      if (title.length > existingStep.title.length) existingStep.title = title.slice(0, 80);
    } else {
      tl.steps.push({
        id: stepId,
        title: title.slice(0, 80),
        status: nextStatus,
        assigneeName: role || botName || "Subagent",
      });
    }

    tl.subagents ??= [];
    const existingSub = tl.subagents.find((sub) => sub.id === stepId);
    if (existingSub) {
      existingSub.status = nextSubStatus;
      if (prompt) existingSub.summary = prompt.slice(0, 120);
    } else {
      tl.subagents.push({
        id: stepId,
        role: role || "Subagent",
        botId,
        status: nextSubStatus,
        summary: (prompt || title).slice(0, 120),
        startedAt: now,
      });
    }

    const total = tl.steps.length;
    const doneCount = tl.steps.filter((s) => s.status === "done").length;
    tl.progressPct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
    tl.updatedAt = now;
    ensureLiveTaskCardForP2pInDraft(snap, threadId, tl, botId, now);
    mirrorStepsToLiveTaskCardInDraft(snap, threadId, tl, now);
    return true;
  }

  return false;
}

export function markRunningSubagentStepsDoneInDraft(
  snap: AppBootstrapSnapshot,
  threadId: string,
  taskLineId: string | null | undefined,
  botId: string,
): void {
  const tl =
    (taskLineId ? (snap.taskLines ?? []).find((t) => t.id === taskLineId) : undefined) ??
    (snap.taskLines ?? []).find(
      (t) => t.threadId === threadId && t.leadBotId === botId && t.status === "running",
    );
  if (!tl) return;
  let changed = false;
  for (const s of tl.steps) {
    if (s.id.startsWith("subagent_") && s.status === "running") {
      s.status = "done";
      changed = true;
    }
  }
  for (const sub of tl.subagents ?? []) {
    if (sub.id.startsWith("subagent_") && sub.status === "running") {
      sub.status = "done";
      changed = true;
    }
  }
  if (!changed) return;
  const now = Date.now();
  const total = tl.steps.length;
  const doneCount = tl.steps.filter((s) => s.status === "done").length;
  tl.progressPct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
  tl.updatedAt = now;
  mirrorStepsToLiveTaskCardInDraft(snap, threadId, tl, now);
}

export function emitTurnCompleteOnce(run: ActiveRun, info: TurnCompleteInfo): void {
  if (run.turnCompleteEmitted) return;
  run.turnCompleteEmitted = true;
  if (!run.onTurnComplete) return;
  try {
    run.onTurnComplete(info);
  } catch {
    // Isolate caller hooks so runner cleanup never fails
  }
}

export function updateTaskLineOnCompletion(
  snap: AppBootstrapSnapshot,
  taskLineId: string | null | undefined,
  taskStepId: string | null | undefined,
  botId: string,
  outcome: "done" | "failed",
  now: number,
  forceStatusFailed = false,
): void {
  if (!taskLineId) return;
  const tl = (snap.taskLines ?? []).find((t) => t.id === taskLineId);
  if (!tl) return;

  const step =
    (taskStepId ? tl.steps.find((s) => s.id === taskStepId) : undefined) ??
    tl.steps.find((s) => s.status === "running");

  if (outcome === "done") {
    if (step) step.status = "done";
    for (const sub of tl.subagents) {
      if (sub.botId === botId && sub.status === "running") {
        sub.status = "done";
      }
    }
    const total = tl.steps.length;
    const doneCount = tl.steps.filter((s) => s.status === "done").length;
    const hasPendingOrRunning = tl.steps.some(
      (s) => s.status === "running" || s.status === "pending" || s.status === "blocked",
    );
    const hasRunningSubagents = tl.subagents.some((sub) => sub.status === "running");
    tl.progressPct = total > 0 ? Math.round((doneCount / total) * 100) : 100;
    if (!hasPendingOrRunning && !hasRunningSubagents) {
      tl.status = "done";
      tl.progressPct = 100;
      tl.completedAt = now;
    }
    tl.updatedAt = now;
    mirrorStepsToLiveTaskCardInDraft(snap, tl.threadId, tl, now);
    return;
  }

  if (step) step.status = "blocked";
  for (const sub of tl.subagents) {
    if (sub.botId === botId && sub.status === "running") {
      sub.status = "failed";
    }
  }
  const hasOtherRunning =
    !forceStatusFailed &&
    (tl.steps.some((s) => s.status === "running") || tl.subagents.some((sub) => sub.status === "running"));
  if (!hasOtherRunning) {
    tl.status = "failed";
    tl.completedAt = now;
  }
  tl.updatedAt = now;
  mirrorStepsToLiveTaskCardInDraft(snap, tl.threadId, tl, now);
}

export function syncAutoPhaseStepsInDraft(
  snap: AppBootstrapSnapshot,
  threadId: string,
  taskLineId: string | null | undefined,
  botId: string,
  turnPhase: BotTurnPhase,
): void {
  const normalizedPhase: "reading" | "editing" | "testing" | null =
    turnPhase === "reading" || turnPhase === "searching"
      ? "reading"
      : turnPhase === "editing" || turnPhase === "operating"
        ? "editing"
        : turnPhase === "testing"
          ? "testing"
          : null;
  if (!normalizedPhase) return;
  const tl =
    (taskLineId ? (snap.taskLines ?? []).find((t) => t.id === taskLineId) : undefined) ??
    (snap.taskLines ?? []).find(
      (t) => t.threadId === threadId && t.leadBotId === botId && t.status === "running",
    );
  if (!tl || tl.status !== "running" || tl.liveTaskCard) return;
  // Back off if the Bot explicitly synced its own steps or spawned subagents
  if (tl.steps.some((s) => s.id.startsWith("sync_step_") || s.id.startsWith("sync_task_") || s.id.startsWith("subagent_"))) {
    return;
  }
  const botName = snap.bots.find((b) => b.id === botId)?.name;
  const phaseDefs: Array<{ id: string; title: string; phase: "reading" | "editing" | "testing" }> = [
    { id: "auto_phase_investigate", title: "排查与定位", phase: "reading" },
    { id: "auto_phase_implement", title: "修改与实现", phase: "editing" },
    { id: "auto_phase_verify", title: "验证与收尾", phase: "testing" },
  ];
  const targetIdx = phaseDefs.findIndex((p) => p.phase === normalizedPhase);
  if (targetIdx < 0) return;

  const hasAutoSteps = tl.steps.some((s) => s.id.startsWith("auto_phase_"));
  if (!hasAutoSteps) {
    tl.steps = [];
  }

  for (let i = 0; i <= targetIdx; i += 1) {
    const def = phaseDefs[i]!;
    const existing = tl.steps.find((s) => s.id === def.id);
    const desiredStatus: "running" | "done" = i < targetIdx ? "done" : "running";
    if (existing) {
      if (i < targetIdx && existing.status !== "done") {
        existing.status = "done";
      } else if (i === targetIdx && existing.status !== "running") {
        existing.status = "running";
      }
    } else if (i === targetIdx) {
      tl.steps.push({
        id: def.id,
        title: def.title,
        status: desiredStatus,
        ...(botName ? { assigneeName: botName } : {}),
      });
    }
  }
  // Ensure any later auto steps are not left running if phase moved backward
  for (let i = targetIdx + 1; i < phaseDefs.length; i += 1) {
    const existing = tl.steps.find((s) => s.id === phaseDefs[i]!.id);
    if (existing && existing.status === "running") {
      existing.status = "done";
    }
  }

  const total = tl.steps.length;
  const doneCount = tl.steps.filter((s) => s.status === "done").length;
  tl.progressPct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
  tl.updatedAt = Date.now();
}

export function parseToolStatus(statusText: string): { name: string; summary: string } | null {
  const clean = statusText.trim();
  if (!clean) return null;
  if (
    clean.startsWith("正在思考") ||
    clean.startsWith("正在生成回复") ||
    clean.startsWith("正在响应") ||
    clean.startsWith("正在调整方向")
  ) {
    return null;
  }

  const explicitTool = clean.match(/^正在调用工具[:：]\s*([^\s·]+)(?:\s*·\s*(.+))?$/);
  if (explicitTool && explicitTool[1]?.trim()) {
    return {
      name: explicitTool[1].trim(),
      summary: explicitTool[2]?.trim() || "",
    };
  }
  if (clean.startsWith("正在调用工具")) {
    return { name: "tool", summary: "" };
  }

  const execCmd = clean.match(/^正在执行命令[:：]\s*(.+)$/);
  if (execCmd && execCmd[1]?.trim()) {
    return { name: "shell", summary: execCmd[1].trim() };
  }
  if (clean.startsWith("正在执行命令")) {
    return { name: "shell", summary: clean };
  }

  const readFile = clean.match(/^正在读取文件[:：]\s*(.+)$/);
  if (readFile && readFile[1]?.trim()) {
    return { name: "read_file", summary: readFile[1].trim() };
  }
  if (clean.startsWith("正在读取文件")) {
    return { name: "read_file", summary: clean };
  }

  const editFile = clean.match(/^正在修改文件[:：]\s*(.+)$/);
  if (editFile && editFile[1]?.trim()) {
    return { name: "edit_file", summary: editFile[1].trim() };
  }
  if (clean.startsWith("正在修改文件")) {
    return { name: "edit_file", summary: clean };
  }

  const webSearch = clean.match(/^正在搜索网页[:：]\s*(.+)$/);
  if (webSearch && webSearch[1]?.trim()) {
    return { name: "web_search", summary: webSearch[1].trim() };
  }
  if (clean.startsWith("正在搜索网页")) {
    return { name: "web_search", summary: clean };
  }

  if (/工具|MCP|tool/i.test(clean)) {
    return { name: "tool", summary: clean };
  }
  return null;
}

export function markRunningToolCallsDone(list: RecordedToolCall[], now = Date.now()): boolean {
  let changed = false;
  for (const item of list) {
    if (item.status === "running") {
      item.status = "done";
      item.finishedAt = now;
      changed = true;
    }
  }
  return changed;
}

export function recordToolStatusOnRun(run: ActiveRun, statusText: string): boolean {
  const now = Date.now();
  const parsed = parseToolStatus(statusText);
  if (!parsed) {
    return markRunningToolCallsDone(run.toolCalls, now);
  }

  const latest = run.toolCalls[run.toolCalls.length - 1];
  if (latest && latest.status === "running" && latest.name === parsed.name && latest.summary === parsed.summary) {
    return false;
  }

  markRunningToolCallsDone(run.toolCalls, now);
  run.toolCalls.push({
    id: makeId("tool"),
    name: parsed.name,
    summary: parsed.summary,
    status: "running",
    startedAt: now,
  });
  if (run.toolCalls.length > MAX_RECORDED_TOOL_CALLS) {
    run.toolCalls.splice(0, run.toolCalls.length - MAX_RECORDED_TOOL_CALLS);
  }
  return true;
}

export function sweepMessageRunningToolCalls(msg: Message | undefined, now = Date.now()): boolean {
  if (!msg) return false;
  const list = (msg as MessageWithToolCalls).toolCalls;
  if (!Array.isArray(list) || list.length === 0) return false;
  let changed = false;
  for (const tc of list) {
    if (tc && tc.status === "running") {
      tc.status = "done";
      if (tc.finishedAt === undefined) tc.finishedAt = now;
      changed = true;
    }
  }
  return changed;
}

export function attachToolCallsSnapshot(
  msg: Message | undefined,
  toolCalls: RecordedToolCall[],
  aborted = false,
): void {
  if (aborted || !msg || toolCalls.length === 0) return;
  (msg as MessageWithToolCalls).toolCalls = toolCalls.map((t) => ({ ...t }));
}


export function finalizeMessageLiveTaskCard(
  msg: Message,
  phase: "completed" | "cancelled",
  now: number,
): void {
  finalizeLiveTaskCardOnTurnEnd(msg, phase, now);
}

/**
 * Sweep all messages in `threadId` that reference `taskLineId` via `liveTaskCard.taskLineId`
 * and are still stuck in `phase === "running"`, finalizing them and emitting updates so no
 * duplicate/linked card can keep ticking after completion.
 */
export function settleLinkedLiveTaskCardMessagesInDraft(
  snap: AppBootstrapSnapshot,
  threadId: string,
  taskLineId: string | null | undefined,
  phase: "completed" | "cancelled",
  now: number,
  emitMessage?: (msg: Message) => void,
): Message[] {
  if (!taskLineId) return [];
  const list = snap.messagesByThread[threadId];
  if (!Array.isArray(list) || list.length === 0) return [];
  const settled: Message[] = [];
  for (const raw of list) {
    const m = raw as Message & { streaming?: boolean };
    if (!m?.liveTaskCard) continue;
    if (m.liveTaskCard.taskLineId !== taskLineId) continue;
    if (m.liveTaskCard.phase !== "running") continue;
    m.streaming = false;
    finalizeMessageLiveTaskCard(m, phase, now);
    emitMessage?.(m);
    settled.push(m);
  }
  return settled;
}

