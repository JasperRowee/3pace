import type {
  Bot,
  LiveTaskCardPayload,
  WorkflowEffortLevel,
  WorkflowNetDefinition,
  WorkflowNetEdge,
  WorkflowNetNode,
  WorkflowNetParallelBranch,
} from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Plus, Trash2, X } from "lucide-react";
import { useMemo } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import { formatModelLabel } from "./modelHelpers.ts";

/* -------------------------------------------------------------------------- */
/* Unified Workflow Net v2 Minimalist Types                                   */
/* -------------------------------------------------------------------------- */

export type UnifiedDispatchMode = "solo" | "parallel" | "self_claim" | "blind";
export type UnifiedBlindDecisionMode = "human_preview" | "ai_auto";
export type UnifiedEffort = "low" | "medium" | "high";
export type UnifiedPlanMode = "skip" | "light" | "design_first";
export type UnifiedExecuteMode = "direct" | "tdd" | "research";
export type UnifiedVerifyMode = "self" | "independent";

export interface UnifiedWorkflowBranch {
  id: string;
  title: string;
  instruction: string;
  model?: string;
  effort?: UnifiedEffort;
  skills?: string[];
  targetBotId?: string | null;
  targetBotName?: string | null;
}

export interface UnifiedWorkflowDraft {
  title: string;
  dispatchMode: UnifiedDispatchMode;
  blindDecisionMode: UnifiedBlindDecisionMode;
  branches: UnifiedWorkflowBranch[];
  planMode: UnifiedPlanMode;
  executeMode: UnifiedExecuteMode;
  verifyMode: UnifiedVerifyMode;
  verifyModel?: string;
  maxRetries: 0 | 1 | 2 | 3;
  notifyOnComplete?: boolean;
}

export interface UnifiedProposedStepLike {
  id?: string;
  title: string;
  role?: string;
  instruction?: string;
  prompt?: string;
  thinkingModules?: string[];
  nodeKind?: string;
  kind?: string;
  botId?: string | null;
  botName?: string | null;
  targetBotId?: string | null;
  targetBotName?: string | null;
  model?: string;
  effort?: string;
  skills?: string[];
}

export interface UnifiedProposedPayloadLike {
  title?: string;
  summary?: string;
  mode?: string;
  dispatchMode?: string;
  blindDecisionMode?: string;
  planMode?: string;
  executeMode?: string;
  verifyMode?: string;
  verifyModel?: string;
  maxRetries?: number;
  steps?: UnifiedProposedStepLike[];
  notifyOnComplete?:
    | boolean
    | string
    | { target?: string; mode?: string; label?: string }
    | null;
}

/* -------------------------------------------------------------------------- */
/* Option Tables (Pure Monochrome Chinese Labels, Zero Emoji)                 */
/* -------------------------------------------------------------------------- */

export const DISPATCH_MODE_OPTIONS: ReadonlyArray<{
  value: UnifiedDispatchMode;
  label: string;
}> = [
  { value: "solo", label: "单路" },
  { value: "parallel", label: "并行" },
  { value: "self_claim", label: "自领" },
  { value: "blind", label: "盲选" },
];

export const BLIND_DECISION_OPTIONS: ReadonlyArray<{
  value: UnifiedBlindDecisionMode;
  label: string;
}> = [
  { value: "human_preview", label: "等我预览拍板" },
  { value: "ai_auto", label: "AI 推荐自动直通" },
];

export const EFFORT_OPTIONS: ReadonlyArray<{
  value: UnifiedEffort;
  label: string;
}> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

export const PLAN_MODE_OPTIONS: ReadonlyArray<{
  value: UnifiedPlanMode;
  label: string;
}> = [
  { value: "skip", label: "跳过" },
  { value: "light", label: "轻量" },
  { value: "design_first", label: "先设计" },
];

export const EXECUTE_MODE_OPTIONS: ReadonlyArray<{
  value: UnifiedExecuteMode;
  label: string;
}> = [
  { value: "direct", label: "直出" },
  { value: "tdd", label: "TDD" },
  { value: "research", label: "调研" },
];

export const VERIFY_MODE_OPTIONS: ReadonlyArray<{
  value: UnifiedVerifyMode;
  label: string;
}> = [
  { value: "self", label: "本人自验" },
  { value: "independent", label: "独立委派一路" },
];

export const MAX_RETRIES_OPTIONS: ReadonlyArray<{
  value: "0" | "1" | "2" | "3";
  label: string;
}> = [
  { value: "0", label: "0 次" },
  { value: "1", label: "1 次" },
  { value: "2", label: "2 次" },
  { value: "3", label: "3 次" },
];

/* -------------------------------------------------------------------------- */
/* Normalization Helpers                                                      */
/* -------------------------------------------------------------------------- */

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function normalizeDispatchMode(raw?: string | null): UnifiedDispatchMode {
  const key = (raw ?? "solo").toLowerCase().trim();
  if (key === "parallel" || key === "multi_bot") return "parallel";
  if (key === "self_claim" || key === "pool") return "self_claim";
  if (key === "blind" || key === "arena") return "blind";
  return "solo";
}

export function formatDispatchModeLabel(mode?: string | null): string {
  const norm = normalizeDispatchMode(mode);
  return DISPATCH_MODE_OPTIONS.find((o) => o.value === norm)?.label ?? "单路";
}

function normalizeEffort(raw?: string | null): UnifiedEffort {
  const key = (raw ?? "medium").toLowerCase().trim();
  if (key === "low") return "low";
  if (key === "high" || key === "max" || key === "xhigh") return "high";
  return "medium";
}

function normalizePlanMode(raw?: string | null): UnifiedPlanMode | null {
  const key = (raw ?? "").toLowerCase().trim();
  if (key === "skip" || key === "off") return "skip";
  if (key === "light") return "light";
  if (key === "design_first" || key === "design") return "design_first";
  return null;
}

function normalizeExecuteMode(raw?: string | null): UnifiedExecuteMode | null {
  const key = (raw ?? "").toLowerCase().trim();
  if (key === "direct") return "direct";
  if (key === "tdd") return "tdd";
  if (key === "research" || key === "readonly") return "research";
  return null;
}

function normalizeVerifyMode(raw?: string | null): UnifiedVerifyMode | null {
  const key = (raw ?? "").toLowerCase().trim();
  if (key === "self") return "self";
  if (key === "independent") return "independent";
  return null;
}

function clampRetries(n: unknown): 0 | 1 | 2 | 3 {
  const num = typeof n === "number" && Number.isFinite(n) ? Math.round(n) : 1;
  if (num <= 0) return 0;
  if (num === 1) return 1;
  if (num === 2) return 2;
  return 3;
}

function isGateOrNotifyStep(step: UnifiedProposedStepLike): boolean {
  const v = (step.nodeKind ?? step.kind ?? "").toLowerCase().trim();
  return (
    v === "approval_gate" ||
    v === "approval" ||
    v === "gate" ||
    v === "silent_notify" ||
    v === "notify" ||
    v === "inbox_notify"
  );
}

/* -------------------------------------------------------------------------- */
/* Converters: ProposedWorkflowPayload <-> UnifiedWorkflowDraft               */
/* -------------------------------------------------------------------------- */

export function proposedWorkflowToUnifiedDraft(
  wf: UnifiedProposedPayloadLike,
  card?: Pick<LiveTaskCardPayload, "title" | "mode" | "steps" | "workers">,
): UnifiedWorkflowDraft {
  const rawSteps = wf.steps ?? [];
  const allModules = new Set<string>();
  const branches: UnifiedWorkflowBranch[] = [];

  for (let idx = 0; idx < rawSteps.length; idx++) {
    const s = rawSteps[idx]!;
    if (Array.isArray(s.thinkingModules)) {
      for (const m of s.thinkingModules) {
        if (typeof m === "string" && m.trim()) allModules.add(m.trim().toLowerCase());
      }
    }
    if (isGateOrNotifyStep(s)) continue;
    branches.push({
      id: s.id || `step_${idx + 1}`,
      title: s.title || `支线 ${branches.length + 1}`,
      instruction: s.instruction ?? s.prompt ?? "",
      model: typeof s.model === "string" && s.model.trim() ? s.model.trim() : undefined,
      effort: normalizeEffort(s.effort),
      skills: Array.isArray(s.skills)
        ? s.skills.filter((sk): sk is string => typeof sk === "string" && sk.trim().length > 0)
        : [],
      targetBotId: s.targetBotId ?? s.botId ?? null,
      targetBotName: s.targetBotName ?? s.botName ?? null,
    });
  }

  if (branches.length === 0 && card?.steps && card.steps.length > 0) {
    card.steps.forEach((s, idx) => {
      branches.push({
        id: s.id || `step_${idx + 1}`,
        title: s.title || `支线 ${idx + 1}`,
        instruction: s.prompt ?? "",
        effort: "medium",
        skills: [],
      });
    });
  }

  const dispatchMode = normalizeDispatchMode(wf.dispatchMode ?? wf.mode ?? card?.mode);
  const blindDecisionMode: UnifiedBlindDecisionMode =
    wf.blindDecisionMode === "ai_auto" ? "ai_auto" : "human_preview";

  const explicitPlan = normalizePlanMode(wf.planMode);
  const planMode: UnifiedPlanMode =
    explicitPlan ??
    (allModules.has("brainstorming") || allModules.has("writing_plans")
      ? "design_first"
      : "light");

  const explicitExecute = normalizeExecuteMode(wf.executeMode);
  const executeMode: UnifiedExecuteMode =
    explicitExecute ?? (allModules.has("tdd") ? "tdd" : "direct");

  const explicitVerify = normalizeVerifyMode(wf.verifyMode);
  const verifyMode: UnifiedVerifyMode =
    explicitVerify ??
    (allModules.has("code_review") || allModules.has("independent_review")
      ? "independent"
      : "self");

  const notifyRaw = wf.notifyOnComplete;
  const notifyOnComplete = Boolean(
    notifyRaw && notifyRaw !== "none" && notifyRaw !== "false",
  );

  return {
    title: (wf.title || card?.title || "待开工方案").trim(),
    dispatchMode,
    blindDecisionMode,
    branches:
      branches.length > 0
        ? branches
        : [{ id: "step_1", title: "执行任务", instruction: "", effort: "medium", skills: [] }],
    planMode,
    executeMode,
    verifyMode,
    verifyModel:
      typeof wf.verifyModel === "string" && wf.verifyModel.trim()
        ? wf.verifyModel.trim()
        : undefined,
    maxRetries: clampRetries(wf.maxRetries ?? 1),
    notifyOnComplete,
  };
}

export function unifiedDraftToProposedPatch(draft: UnifiedWorkflowDraft): Record<string, unknown> {
  const cleanBranches =
    draft.branches.length > 0
      ? draft.branches
      : [{ id: "step_1", title: "执行任务", instruction: "", effort: "medium" as const, skills: [] }];

  const steps = cleanBranches.map((row, idx) => {
    const modules: string[] = [];
    if (draft.planMode === "design_first" && idx === 0) {
      modules.push("brainstorming", "writing_plans");
    }
    if (draft.executeMode === "tdd") {
      modules.push("tdd");
    }
    if (draft.verifyMode === "independent" && idx === cleanBranches.length - 1) {
      modules.push("verification", "code_review");
    }
    const inst = row.instruction.trim();
    return {
      id: row.id || `step_${idx + 1}`,
      title: row.title.trim() || `支线 ${idx + 1}`,
      instruction: inst || undefined,
      prompt: inst || undefined,
      nodeKind: "ai",
      thinkingModules: modules,
      model: row.model?.trim() || undefined,
      effort: row.effort ?? "medium",
      skills: row.skills && row.skills.length > 0 ? [...row.skills] : undefined,
      botId: row.targetBotId ?? undefined,
      botName: row.targetBotName ?? undefined,
      targetBotId: row.targetBotId ?? undefined,
      targetBotName: row.targetBotName ?? undefined,
    };
  });

  return {
    title: draft.title.trim() || "待开工方案",
    mode: draft.dispatchMode,
    dispatchMode: draft.dispatchMode,
    blindDecisionMode: draft.blindDecisionMode,
    planMode: draft.planMode,
    executeMode: draft.executeMode,
    verifyMode: draft.verifyMode,
    verifyModel: draft.verifyMode === "independent" ? draft.verifyModel?.trim() || undefined : undefined,
    maxRetries: draft.maxRetries,
    notifyOnComplete: draft.notifyOnComplete ? "inbox_only" : false,
    steps,
  };
}

/* -------------------------------------------------------------------------- */
/* Converters: WorkflowNetDefinition <-> UnifiedWorkflowDraft                 */
/* -------------------------------------------------------------------------- */

type ExtendedBranch = WorkflowNetParallelBranch & {
  model?: string;
  effort?: UnifiedEffort;
  skills?: string[];
};

type ExtendedNodeConfig = WorkflowNetNode["config"] & {
  model?: string;
  skills?: string[];
  blindDecisionMode?: UnifiedBlindDecisionMode;
  planMode?: UnifiedPlanMode;
  verifyMode?: UnifiedVerifyMode;
  verifyModel?: string;
  maxRetries?: number;
};

export function workflowNetToUnifiedDraft(net: WorkflowNetDefinition | null): UnifiedWorkflowDraft {
  if (!net || !Array.isArray(net.nodes) || net.nodes.length === 0) {
    return {
      title: net?.name || "新工作流",
      dispatchMode: "solo",
      blindDecisionMode: "human_preview",
      branches: [{ id: uid("br"), title: "执行实现", instruction: "", effort: "medium", skills: [] }],
      planMode: "light",
      executeMode: "direct",
      verifyMode: "self",
      maxRetries: 1,
    };
  }

  const nodes = net.nodes.filter((n) => n.type !== "trigger");
  const parallelNode = nodes.find((n) => n.type === "parallel");
  const designNode = nodes.find(
    (n) =>
      n.type === "agent" &&
      (n.config?.blockKind === "design" || n.config?.blockKind === "interview"),
  );
  const convergeNode = nodes.find(
    (n) => n.type === "agent" && n.config?.blockKind === "converge",
  );
  const loopNode = nodes.find((n) => n.type === "loop");
  const executeNodes = nodes.filter(
    (n) =>
      n.type === "agent" &&
      n.config?.blockKind !== "design" &&
      n.config?.blockKind !== "interview" &&
      n.config?.blockKind !== "converge" &&
      n.config?.blockKind !== "test",
  );

  // Dispatch mode
  let dispatchMode: UnifiedDispatchMode = "solo";
  if (parallelNode) {
    const cat = parallelNode.config?.dispatchCategory;
    if (cat === "blind" || parallelNode.config?.blindMode) dispatchMode = "blind";
    else if (cat === "pool") dispatchMode = "self_claim";
    else dispatchMode = "parallel";
  }

  // Blind decision mode
  const convergeCfg = (convergeNode?.config ?? {}) as ExtendedNodeConfig;
  const parallelCfg = (parallelNode?.config ?? {}) as ExtendedNodeConfig;
  const firstExecCfg = (executeNodes[0]?.config ?? {}) as ExtendedNodeConfig;

  let blindDecisionMode: UnifiedBlindDecisionMode = "human_preview";
  if (
    parallelCfg.blindDecisionMode === "ai_auto" ||
    convergeCfg.blindDecisionMode === "ai_auto" ||
    (dispatchMode === "blind" &&
      convergeNode &&
      convergeCfg.convergeMode === "blind_judge" &&
      !convergeCfg.requireApproval)
  ) {
    blindDecisionMode = "ai_auto";
  }

  // Plan mode
  let planMode: UnifiedPlanMode =
    normalizePlanMode(firstExecCfg.planMode ?? parallelCfg.planMode) ??
    (designNode || parallelCfg.branchDesignFirst ? "design_first" : "skip");
  if (
    !firstExecCfg.planMode &&
    !parallelCfg.planMode &&
    designNode?.config?.blockKind === "interview"
  ) {
    planMode = "light";
  }

  // Execute mode
  const rawExecMode = parallelNode
    ? parallelCfg.branchExecuteMode ?? parallelCfg.executeMode
    : firstExecCfg.executeMode ?? (firstExecCfg.tddMode ? "tdd" : firstExecCfg.access === "read" ? "readonly" : undefined);
  const executeMode: UnifiedExecuteMode = normalizeExecuteMode(rawExecMode) ?? "direct";

  // Verify mode & model
  const explicitVerify = normalizeVerifyMode(convergeCfg.verifyMode ?? firstExecCfg.verifyMode);
  const verifyMode: UnifiedVerifyMode =
    explicitVerify ?? (convergeCfg.independentReview ? "independent" : "self");
  const verifyModel = convergeCfg.verifyModel ?? firstExecCfg.verifyModel;

  // Max retries
  const maxRetries = clampRetries(
    loopNode?.config?.returnMaxCount ??
      loopNode?.config?.maxRounds ??
      firstExecCfg.maxRetries ??
      parallelCfg.maxRetries ??
      firstExecCfg.maxVerifyRetries ??
      0,
  );

  // Branches
  const branches: UnifiedWorkflowBranch[] = [];
  if (parallelNode && Array.isArray(parallelNode.config?.branches) && parallelNode.config.branches.length > 0) {
    for (const rawBr of parallelNode.config.branches) {
      const br = rawBr as ExtendedBranch;
      branches.push({
        id: br.id || uid("br"),
        title: br.label || `支线 ${branches.length + 1}`,
        instruction: br.instruction ?? "",
        model: br.model,
        effort: normalizeEffort(br.effort ?? parallelCfg.effort),
        skills: Array.isArray(br.skills) ? [...br.skills] : [],
        targetBotId: br.botId ?? null,
        targetBotName: br.botName ?? null,
      });
    }
  } else if (executeNodes.length > 0) {
    for (const en of executeNodes) {
      const cfg = (en.config ?? {}) as ExtendedNodeConfig;
      branches.push({
        id: en.id || uid("br"),
        title: en.label || `步骤 ${branches.length + 1}`,
        instruction: cfg.instruction ?? "",
        model: cfg.model,
        effort: normalizeEffort(cfg.effort),
        skills: Array.isArray(cfg.skills) ? [...cfg.skills] : [],
        targetBotId: cfg.botId ?? null,
        targetBotName: cfg.botName ?? null,
      });
    }
  } else {
    branches.push({
      id: uid("br"),
      title: "执行实现",
      instruction: "",
      effort: "medium",
      skills: [],
    });
  }

  return {
    title: net.name || "未命名工作流",
    dispatchMode,
    blindDecisionMode,
    branches,
    planMode,
    executeMode,
    verifyMode,
    verifyModel,
    maxRetries,
  };
}

export function unifiedDraftToWorkflowNetGraph(
  draft: UnifiedWorkflowDraft,
  existingTriggerNode?: WorkflowNetNode | null,
): { nodes: WorkflowNetNode[]; edges: WorkflowNetEdge[] } {
  const triggerNode: WorkflowNetNode = existingTriggerNode
    ? { ...existingTriggerNode }
    : {
        id: "node_trigger",
        type: "trigger",
        label: "手动触发",
        x: 60,
        y: 120,
        config: { triggerKind: "manual" },
      };

  const stepNodes: WorkflowNetNode[] = [];
  let xCursor = 280;
  const stepX = 240;

  // 1. Optional plan / design node
  if (draft.planMode === "design_first" || draft.planMode === "light") {
    stepNodes.push({
      id: "node_plan",
      type: "agent",
      label: draft.planMode === "design_first" ? "方案设计" : "需求对齐",
      x: xCursor,
      y: 120,
      config: {
        blockKind: draft.planMode === "design_first" ? "design" : "interview",
        access: "read",
        effort: draft.planMode === "design_first" ? "high" : "medium",
        interviewFirst: draft.planMode === "light",
        planMode: draft.planMode,
      } as WorkflowNetNode["config"],
    });
    xCursor += stepX;
  }

  const netExecuteMode: "direct" | "tdd" | "readonly" =
    draft.executeMode === "research" ? "readonly" : draft.executeMode;

  const cleanBranches =
    draft.branches.length > 0
      ? draft.branches
      : [{ id: uid("br"), title: "执行实现", instruction: "", effort: "medium" as const, skills: [] }];

  let primaryExecNodeId = "";

  // 2. Execution / Dispatch node(s)
  if (draft.dispatchMode === "solo") {
    for (let i = 0; i < cleanBranches.length; i++) {
      const br = cleanBranches[i]!;
      const nodeId = br.id.startsWith("node_") ? br.id : `node_exec_${i + 1}`;
      if (!primaryExecNodeId) primaryExecNodeId = nodeId;
      stepNodes.push({
        id: nodeId,
        type: "agent",
        label: br.title.trim() || `步骤 ${i + 1}`,
        x: xCursor,
        y: 120,
        config: {
          blockKind: "execute",
          executeMode: netExecuteMode,
          tddMode: draft.executeMode === "tdd",
          access: draft.executeMode === "research" ? "read" : "write",
          effort: (br.effort ?? "medium") as WorkflowEffortLevel,
          instruction: br.instruction.trim() || undefined,
          botId: br.targetBotId ?? null,
          botName: br.targetBotName ?? null,
          maxVerifyRetries: draft.maxRetries,
          model: br.model?.trim() || undefined,
          skills: br.skills && br.skills.length > 0 ? [...br.skills] : undefined,
          planMode: draft.planMode,
          verifyMode: draft.verifyMode,
          verifyModel: draft.verifyMode === "independent" ? draft.verifyModel?.trim() || undefined : undefined,
          maxRetries: draft.maxRetries,
        } as WorkflowNetNode["config"],
      });
      xCursor += stepX;
    }
  } else {
    const dispatchNodeId = "node_dispatch";
    primaryExecNodeId = dispatchNodeId;
    const dispatchCategory =
      draft.dispatchMode === "blind"
        ? "blind"
        : draft.dispatchMode === "self_claim"
          ? "pool"
          : "parallel";
    stepNodes.push({
      id: dispatchNodeId,
      type: "parallel",
      label:
        draft.dispatchMode === "blind"
          ? "多路盲选"
          : draft.dispatchMode === "self_claim"
            ? "自领任务池"
            : "并行拆单",
      x: xCursor,
      y: 120,
      config: {
        blockKind: "dispatch",
        dispatchCategory,
        blindMode: draft.dispatchMode === "blind",
        blindDecisionMode: draft.blindDecisionMode,
        planMode: draft.planMode,
        branchDesignFirst: draft.planMode === "design_first",
        branchExecuteMode: netExecuteMode,
        branchTestAfter: draft.verifyMode === "independent",
        effort: (cleanBranches[0]?.effort ?? "medium") as WorkflowEffortLevel,
        maxRetries: draft.maxRetries,
        branches: cleanBranches.map(
          (br, idx) =>
            ({
              id: br.id || `br_${idx + 1}`,
              label: br.title.trim() || `支线 ${idx + 1}`,
              botId: br.targetBotId ?? null,
              botName: br.targetBotName ?? null,
              access: draft.executeMode === "research" ? "read" : "write",
              instruction: br.instruction.trim() || undefined,
              model: br.model?.trim() || undefined,
              effort: br.effort ?? "medium",
              skills: br.skills && br.skills.length > 0 ? [...br.skills] : undefined,
            }) as WorkflowNetParallelBranch,
        ),
      } as WorkflowNetNode["config"],
    });
    xCursor += stepX;
  }

  // 3. Converge / Independent Verify node
  if (draft.dispatchMode !== "solo" || draft.verifyMode === "independent") {
    const convergeMode =
      draft.dispatchMode === "blind"
        ? draft.blindDecisionMode === "human_preview"
          ? "present_all"
          : "blind_judge"
        : "merge";
    stepNodes.push({
      id: "node_converge",
      type: "agent",
      label:
        draft.dispatchMode === "blind"
          ? draft.blindDecisionMode === "human_preview"
            ? "盲选预览拍板"
            : "盲审择优收拢"
          : draft.verifyMode === "independent"
            ? "独立验收收拢"
            : "多路汇总",
      x: xCursor,
      y: 120,
      config: {
        blockKind: "converge",
        convergeMode,
        blindDecisionMode: draft.blindDecisionMode,
        requireApproval: draft.dispatchMode === "blind" && draft.blindDecisionMode === "human_preview",
        independentReview: draft.verifyMode === "independent",
        verifyMode: draft.verifyMode,
        verifyModel: draft.verifyMode === "independent" ? draft.verifyModel?.trim() || undefined : undefined,
        access: "read",
      } as WorkflowNetNode["config"],
    });
    xCursor += stepX;
  }

  // 4. Optional Return / Retry loop node
  if (draft.maxRetries > 0) {
    stepNodes.push({
      id: "node_return",
      type: "loop",
      label: `未通过退回（最多 ${draft.maxRetries} 次）`,
      x: xCursor,
      y: 120,
      config: {
        blockKind: "return",
        returnTargetNodeId: primaryExecNodeId || stepNodes[0]?.id || null,
        returnMaxCount: draft.maxRetries,
        maxRounds: draft.maxRetries,
        returnCondition: "on_fail",
      },
    });
  }

  const allNodes = [triggerNode, ...stepNodes];
  const edges: WorkflowNetEdge[] = [];
  for (let i = 0; i < allNodes.length - 1; i++) {
    edges.push({
      id: `edge_${allNodes[i]!.id}_${allNodes[i + 1]!.id}`,
      from: allNodes[i]!.id,
      to: allNodes[i + 1]!.id,
    });
  }

  return { nodes: allNodes, edges };
}

/* -------------------------------------------------------------------------- */
/* Reusable Monochrome Segmented Pill                                         */
/* -------------------------------------------------------------------------- */

function MonochromeSegmented<T extends string>({
  options,
  value,
  onChange,
  compact = false,
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
  compact?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      className="inline-flex flex-wrap items-center gap-0.5 rounded-[8px] p-0.5"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              "tp-press cursor-pointer rounded-[6px] border-0 outline-none transition-colors whitespace-nowrap",
              compact ? "h-[22px] px-2 text-[11px]" : "h-[24px] px-2.5 text-[11.5px]",
              active
                ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                : "bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* UnifiedWorkflowEditor Component                                            */
/* -------------------------------------------------------------------------- */

export interface UnifiedWorkflowEditorProps {
  value: UnifiedWorkflowDraft;
  onChange: (next: UnifiedWorkflowDraft) => void;
  showTitleInput?: boolean;
  showNotifyToggle?: boolean;
  roomBots?: Bot[];
  compact?: boolean;
}

export function UnifiedWorkflowEditor({
  value,
  onChange,
  showTitleInput = true,
  showNotifyToggle = false,
  roomBots,
  compact = false,
}: UnifiedWorkflowEditorProps) {
  const { snapshot } = useAppState();

  const availableModels = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ id: string; label: string }> = [];
    for (const m of snapshot.models ?? []) {
      const id = m.model?.trim();
      if (!id) continue;
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        id,
        label: formatModelLabel(id, m.displayName),
      });
    }
    for (const b of snapshot.bots ?? []) {
      const id = b.model?.trim();
      if (!id) continue;
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        id,
        label: formatModelLabel(id),
      });
    }
    return list;
  }, [snapshot.models, snapshot.bots]);

  const installedSkills = useMemo(
    () => (snapshot.skills ?? []).filter((s) => s.installed),
    [snapshot.skills],
  );

  const availableBots = useMemo(
    () => (roomBots && roomBots.length > 0 ? roomBots : snapshot.bots ?? []),
    [roomBots, snapshot.bots],
  );

  const updateBranch = (idx: number, patch: Partial<UnifiedWorkflowBranch>) => {
    onChange({
      ...value,
      branches: value.branches.map((br, i) => (i === idx ? { ...br, ...patch } : br)),
    });
  };

  const handleAddBranch = () => {
    onChange({
      ...value,
      branches: [
        ...value.branches,
        {
          id: uid("br"),
          title: value.dispatchMode === "solo" ? `步骤 ${value.branches.length + 1}` : `支线 ${value.branches.length + 1}`,
          instruction: "",
          effort: "medium",
          skills: [],
        },
      ],
    });
  };

  const handleRemoveBranch = (idx: number) => {
    if (value.branches.length <= 1) return;
    onChange({
      ...value,
      branches: value.branches.filter((_, i) => i !== idx),
    });
  };

  const selectCls =
    "h-[24px] max-w-[148px] cursor-pointer rounded-[6px] bg-transparent px-1.5 text-[11px] text-[var(--ink-secondary)] outline-none transition-colors hover:text-[var(--ink-primary)]";

  return (
    <div
      className="flex flex-col"
      style={{ background: "var(--bg-elevated)" }}
    >
      {/* Optional Title Field */}
      {showTitleInput ? (
        <div
          className={cn("flex items-center gap-2", compact ? "px-3 py-2" : "px-4 py-2.5")}
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <span className="shrink-0 text-[11.5px] font-medium text-[var(--ink-tertiary)]">
            名称
          </span>
          <input
            type="text"
            value={value.title}
            onChange={(e) => onChange({ ...value, title: e.target.value })}
            placeholder="输入工作流标题…"
            className="h-[26px] min-w-0 flex-1 border-0 bg-transparent text-[13px] font-medium text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
          />
        </div>
      ) : null}

      {/* Section 1: 委派方式 */}
      <div
        className={cn("flex flex-col gap-2", compact ? "px-3 py-2.5" : "px-4 py-3")}
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">委派方式</span>
          <MonochromeSegmented
            options={DISPATCH_MODE_OPTIONS}
            value={value.dispatchMode}
            compact={compact}
            onChange={(dispatchMode) => {
              let nextBranches = value.branches;
              if (dispatchMode !== "solo" && nextBranches.length < 2) {
                nextBranches = [
                  ...nextBranches,
                  {
                    id: uid("br"),
                    title: dispatchMode === "blind" ? "候选方案 2" : "支线 2",
                    instruction: "",
                    effort: "medium",
                    skills: [],
                  },
                ];
              }
              onChange({ ...value, dispatchMode, branches: nextBranches });
            }}
          />
        </div>

        {value.dispatchMode === "blind" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span className="text-[11px] text-[var(--ink-muted)]">盲选拍板</span>
            <MonochromeSegmented
              options={BLIND_DECISION_OPTIONS}
              value={value.blindDecisionMode}
              compact
              onChange={(blindDecisionMode) => onChange({ ...value, blindDecisionMode })}
            />
          </div>
        ) : null}
      </div>

      {/* Section 2: 支线列表 */}
      <div
        className="flex flex-col"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div
          className={cn(
            "flex items-center justify-between gap-2",
            compact ? "px-3 pt-2.5 pb-1.5" : "px-4 pt-3 pb-1.5",
          )}
        >
          <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">
            {value.dispatchMode === "solo"
              ? `步骤列表 (${value.branches.length})`
              : `支线列表 (${value.branches.length})`}
          </span>
          <button
            type="button"
            onClick={handleAddBranch}
            className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            <Plus size={11} />
            <span>添加支线</span>
          </button>
        </div>

        <div className="flex flex-col">
          {value.branches.map((br, idx) => {
            const selectedSkills = br.skills ?? [];
            const unselectedSkills = installedSkills.filter(
              (sk) => !selectedSkills.includes(sk.slug) && !selectedSkills.includes(sk.name),
            );
            return (
              <div
                key={br.id}
                className={cn("flex flex-col gap-1.5", compact ? "px-3 py-2" : "px-4 py-2.5")}
                style={{
                  borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                }}
              >
                {/* Row 1: Index + Title + Delete */}
                <div className="flex items-center gap-1.5">
                  <span className="tp-tabular w-4 shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
                    {idx + 1}.
                  </span>
                  <input
                    type="text"
                    value={br.title}
                    onChange={(e) => updateBranch(idx, { title: e.target.value })}
                    placeholder={value.dispatchMode === "solo" ? "步骤标题" : "支线标题"}
                    className="h-[26px] min-w-0 flex-1 rounded-[6px] bg-transparent px-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)] focus:bg-[var(--bg-hover)]/45"
                  />
                  {value.branches.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => handleRemoveBranch(idx)}
                      title="删除此支线"
                      aria-label="删除此支线"
                      className="tp-press inline-flex h-[22px] w-[22px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <Trash2 size={11.5} />
                    </button>
                  ) : null}
                </div>

                {/* Row 2: Instruction */}
                <div className="pl-5">
                  <textarea
                    value={br.instruction}
                    onChange={(e) => updateBranch(idx, { instruction: e.target.value })}
                    rows={compact ? 2 : 2}
                    placeholder="填写具体指令、目标或交付物…"
                    className="w-full resize-y rounded-[7px] bg-transparent px-2 py-1.5 text-[12px] leading-[1.45] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  />
                </div>

                {/* Row 3: Compact Inline Selectors (模型 / 思考强度 / Skill / 指定 Bot) */}
                <div className="flex flex-wrap items-center gap-1.5 pl-5">
                  {/* 模型 */}
                  <select
                    aria-label="选择模型"
                    value={br.model ?? ""}
                    onChange={(e) =>
                      updateBranch(idx, { model: e.target.value || undefined })
                    }
                    className={selectCls}
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <option value="">默认模型</option>
                    {br.model &&
                    !availableModels.some(
                      (m) => m.id.toLowerCase() === br.model!.toLowerCase(),
                    ) ? (
                      <option value={br.model}>{formatModelLabel(br.model)}</option>
                    ) : null}
                    {availableModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>

                  {/* 思考强度 */}
                  <div
                    role="radiogroup"
                    aria-label="思考强度"
                    className="inline-flex h-[24px] items-center gap-0.5 rounded-[6px] p-0.5"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    {EFFORT_OPTIONS.map((eff) => {
                      const active = (br.effort ?? "medium") === eff.value;
                      return (
                        <button
                          key={eff.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => updateBranch(idx, { effort: eff.value })}
                          className={cn(
                            "h-[18px] cursor-pointer rounded-[4px] border-0 px-1.5 text-[10.5px] outline-none transition-colors",
                            active
                              ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                              : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                          )}
                        >
                          {eff.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* 指定 Bot */}
                  {availableBots.length > 0 ? (
                    <select
                      aria-label="指定 Bot"
                      value={br.targetBotId ?? ""}
                      onChange={(e) => {
                        const id = e.target.value || null;
                        const matched = id
                          ? availableBots.find((b) => b.id === id)
                          : undefined;
                        updateBranch(idx, {
                          targetBotId: id,
                          targetBotName: matched?.name ?? null,
                        });
                      }}
                      className={selectCls}
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <option value="">自动 Bot</option>
                      {availableBots.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  {/* Skill 选择器 */}
                  {unselectedSkills.length > 0 ? (
                    <select
                      aria-label="添加 Skill"
                      value=""
                      onChange={(e) => {
                        const slug = e.target.value;
                        if (!slug) return;
                        updateBranch(idx, { skills: [...selectedSkills, slug] });
                      }}
                      className={selectCls}
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <option value="">+ Skill</option>
                      {unselectedSkills.map((sk) => (
                        <option key={sk.id} value={sk.slug || sk.name}>
                          {sk.name}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  {/* Selected Skill Chips */}
                  {selectedSkills.map((skSlug) => {
                    const matched = installedSkills.find(
                      (s) => s.slug === skSlug || s.name === skSlug,
                    );
                    return (
                      <span
                        key={skSlug}
                        className="inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[10.5px] text-[var(--ink-secondary)]"
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        <span className="max-w-[96px] truncate">
                          {matched?.name ?? skSlug}
                        </span>
                        <button
                          type="button"
                          aria-label={`移除 Skill ${matched?.name ?? skSlug}`}
                          onClick={() =>
                            updateBranch(idx, {
                              skills: selectedSkills.filter((s) => s !== skSlug),
                            })
                          }
                          className="inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                        >
                          <X size={9.5} />
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Section 3: 行动与验收 */}
      <div className={cn("flex flex-col gap-2.5", compact ? "px-3 py-2.5" : "px-4 py-3")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">想清楚</span>
          <MonochromeSegmented
            options={PLAN_MODE_OPTIONS}
            value={value.planMode}
            compact={compact}
            onChange={(planMode) => onChange({ ...value, planMode })}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">执行方式</span>
          <MonochromeSegmented
            options={EXECUTE_MODE_OPTIONS}
            value={value.executeMode}
            compact={compact}
            onChange={(executeMode) => onChange({ ...value, executeMode })}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">验收方式</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <MonochromeSegmented
              options={VERIFY_MODE_OPTIONS}
              value={value.verifyMode}
              compact={compact}
              onChange={(verifyMode) => onChange({ ...value, verifyMode })}
            />
            {value.verifyMode === "independent" ? (
              <select
                aria-label="验收模型"
                value={value.verifyModel ?? ""}
                onChange={(e) =>
                  onChange({ ...value, verifyModel: e.target.value || undefined })
                }
                className={selectCls}
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <option value="">自动验收模型</option>
                {value.verifyModel &&
                !availableModels.some(
                  (m) => m.id.toLowerCase() === value.verifyModel!.toLowerCase(),
                ) ? (
                  <option value={value.verifyModel}>
                    {formatModelLabel(value.verifyModel)}
                  </option>
                ) : null}
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">退回上限</span>
          <MonochromeSegmented
            options={MAX_RETRIES_OPTIONS}
            value={String(value.maxRetries) as "0" | "1" | "2" | "3"}
            compact={compact}
            onChange={(val) =>
              onChange({ ...value, maxRetries: Number(val) as 0 | 1 | 2 | 3 })
            }
          />
        </div>

        {showNotifyToggle ? (
          <label className="flex cursor-pointer items-center gap-2 pt-1 text-[11.5px] text-[var(--ink-tertiary)]">
            <input
              type="checkbox"
              checked={Boolean(value.notifyOnComplete)}
              onChange={(e) => onChange({ ...value, notifyOnComplete: e.target.checked })}
              className="accent-[var(--ink-primary)]"
            />
            <span>完成后静默提醒收件箱</span>
          </label>
        ) : null}
      </div>
    </div>
  );
}
