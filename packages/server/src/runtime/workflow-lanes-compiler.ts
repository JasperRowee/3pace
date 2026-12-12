import type {
  WorkflowNetEdge,
  WorkflowNetNode,
  WorkflowNetNodeConfig,
  WorkflowNetParallelBranch,
} from "@3pace/shared";

export const MODULAR_STAGES = [
  "parallel",
  "design",
  "tdd",
  "implement",
  "review",
  "approval",
] as const;

export type ModularStage = (typeof MODULAR_STAGES)[number];
export type ModularWorkStage = Exclude<ModularStage, "parallel">;
export type WorkflowKind = "fixed" | "fluid";
export type NodeMode = "fixed" | "fluid";
export type ForkStageStrategy = "parallel" | "claim" | "blind";
export type DesignStageStrategy = "arch" | "align" | "research";
export type ExecuteStageStrategy = "tdd" | "direct" | "verify_as_you_go";
export type ReviewStageStrategy = "independent" | "blind_pick" | "ai_blind" | "cross_review";
export type ApprovalStageStrategy = "plan" | "delivery" | "sensitive";

export interface StageStrategySpec {
  fork?: ForkStageStrategy;
  design?: DesignStageStrategy;
  tdd?: ExecuteStageStrategy;
  implement?: ExecuteStageStrategy;
  review?: ReviewStageStrategy;
  approval?: ApprovalStageStrategy;
}

export const MODULAR_LANES_ENVELOPE_KIND = "modular_lanes_v1" as const;
export const MAX_MODULAR_LANES = 8;

export interface ModularLaneSpec {
  id?: string;
  title: string;
  prompt: string;
  botId?: string | null;
  botName?: string | null;
  engine?: string;
  model?: string;
  reasoningEffort?: "low" | "medium" | "high";
  allowedFiles?: string[];
  acceptanceCriteria?: string[];
}

export interface StageModelSpec {
  nodeMode?: NodeMode;
  botId?: string | null;
  engine?: string;
  model?: string;
  reasoningEffort?: "low" | "medium" | "high";
}

export type StageModelOverride = StageModelSpec;

export interface ModularLanesWorkflowSpec {
  name?: string;
  goal?: string;
  workflowKind?: WorkflowKind;
  parallelNodeMode?: NodeMode;
  stageNodeModes?: Partial<Record<ModularStage, NodeMode>>;
  fixedLaneCount?: number;
  modules: ModularStage[];
  lanes: ModularLaneSpec[];
  stageModels?: Partial<Record<ModularWorkStage, StageModelSpec>>;
  stageStrategy?: StageStrategySpec;
}

export type ModularWorkflowSpec = ModularLanesWorkflowSpec;

export interface ModularLanesEnvelope {
  kind: typeof MODULAR_LANES_ENVELOPE_KIND;
  spec: ModularLanesWorkflowSpec;
}

export type ModularNodeConfig = WorkflowNetNodeConfig & {
  modularStage: ModularWorkStage;
  readOnly: boolean;
  permissionMode: "general" | "read_only";
  workMode?: "readonly" | "tdd" | "direct";
  workflowKind?: WorkflowKind;
  nodeMode?: NodeMode;
  parallelNodeMode?: NodeMode;
  dynamicByAi?: boolean;
  fixedLaneCount?: number;
  stageStrategy?: string;
  engine?: string;
  model?: string;
  reasoningEffort?: "low" | "medium" | "high";
};

export type ModularLaneBranch = WorkflowNetParallelBranch & {
  laneId: string;
  workMode: "readonly" | "tdd" | "direct";
  nodeMode?: NodeMode;
  dynamicByAi?: boolean;
  model?: string;
  engine?: string;
  reasoningEffort?: "low" | "medium" | "high";
  allowedFiles?: string[];
  acceptanceCriteria?: string[];
};

export interface CompiledModularWorkflow {
  name: string;
  workflowKind?: WorkflowKind;
  parallelNodeMode?: NodeMode;
  fixedLaneCount?: number;
  nodes: WorkflowNetNode[];
  edges: WorkflowNetEdge[];
  laneIds: string[];
  warnings: string[];
}

export type ModularLanesCompileErrorCode =
  | "no_modules"
  | "bad_module"
  | "lane_count"
  | "parallel_without_inner"
  | "empty_lane";

export class ModularLanesCompileError extends Error {
  constructor(
    public code: ModularLanesCompileErrorCode,
    msg: string,
  ) {
    super(msg);
    this.name = "ModularLanesCompileError";
  }
}

const VALID_STAGE_SET = new Set<string>(MODULAR_STAGES);
const VALID_EFFORT_SET = new Set<string>(["low", "medium", "high"]);
const VALID_WORKFLOW_KIND_SET = new Set<string>(["fixed", "fluid"]);
const VALID_NODE_MODE_SET = new Set<string>(["fixed", "fluid"]);
const VALID_FORK_STRATEGY_SET = new Set<string>(["parallel", "claim", "blind"]);
const VALID_DESIGN_STRATEGY_SET = new Set<string>(["arch", "align", "research"]);
const VALID_EXECUTE_STRATEGY_SET = new Set<string>(["tdd", "direct", "verify_as_you_go"]);
const VALID_REVIEW_STRATEGY_SET = new Set<string>(["independent", "blind_pick", "ai_blind", "cross_review"]);
const VALID_APPROVAL_STRATEGY_SET = new Set<string>(["plan", "delivery", "sensitive"]);

const STAGE_LABEL: Record<ModularStage, string> = {
  parallel: "并行",
  design: "设计",
  tdd: "TDD",
  implement: "实现",
  review: "终审",
  approval: "审批",
};

const NODE_STAGE_LABEL: Record<ModularWorkStage, { global: string; parallel: string }> = {
  design: { global: "方案设计", parallel: "并行设计" },
  tdd: { global: "TDD 执行", parallel: "并行 TDD" },
  implement: { global: "实现落地", parallel: "并行实现" },
  review: { global: "统一终审", parallel: "统一终审" },
  approval: { global: "人工审批", parallel: "人工审批" },
};

function sanitizeStringList(raw: unknown, maxLen: number): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    out.push(trimmed);
    if (out.length >= maxLen) break;
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeLaneId(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function slugifyLaneTitle(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function normalizeStageModelSpec(raw: unknown): StageModelSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: StageModelSpec = {};
  if (typeof obj.nodeMode === "string" && VALID_NODE_MODE_SET.has(obj.nodeMode)) {
    out.nodeMode = obj.nodeMode as NodeMode;
  }
  if (typeof obj.botId === "string" && obj.botId.trim()) {
    out.botId = obj.botId.trim();
  } else if (obj.botId === null) {
    out.botId = null;
  }
  if (typeof obj.engine === "string" && obj.engine.trim()) {
    out.engine = obj.engine.trim();
  }
  if (typeof obj.model === "string" && obj.model.trim()) {
    out.model = obj.model.trim();
  }
  if (typeof obj.reasoningEffort === "string") {
    const eff = obj.reasoningEffort.trim().toLowerCase();
    if (VALID_EFFORT_SET.has(eff)) {
      out.reasoningEffort = eff as "low" | "medium" | "high";
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeStageNodeModes(raw: unknown): Partial<Record<ModularStage, NodeMode>> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Partial<Record<ModularStage, NodeMode>> = {};
  for (const stage of MODULAR_STAGES) {
    const val = obj[stage];
    if (typeof val === "string" && VALID_NODE_MODE_SET.has(val)) {
      out[stage] = val as NodeMode;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeStageStrategySpec(raw: unknown): StageStrategySpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: StageStrategySpec = {};
  if (typeof obj.fork === "string" && VALID_FORK_STRATEGY_SET.has(obj.fork)) {
    out.fork = obj.fork as ForkStageStrategy;
  }
  if (typeof obj.design === "string" && VALID_DESIGN_STRATEGY_SET.has(obj.design)) {
    out.design = obj.design as DesignStageStrategy;
  }
  if (typeof obj.tdd === "string" && VALID_EXECUTE_STRATEGY_SET.has(obj.tdd)) {
    out.tdd = obj.tdd as ExecuteStageStrategy;
  }
  if (typeof obj.implement === "string" && VALID_EXECUTE_STRATEGY_SET.has(obj.implement)) {
    out.implement = obj.implement as ExecuteStageStrategy;
  }
  if (typeof obj.review === "string" && VALID_REVIEW_STRATEGY_SET.has(obj.review)) {
    out.review = obj.review as ReviewStageStrategy;
  }
  if (typeof obj.approval === "string" && VALID_APPROVAL_STRATEGY_SET.has(obj.approval)) {
    out.approval = obj.approval as ApprovalStageStrategy;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function isModularLanesEnvelope(raw: unknown): raw is ModularLanesEnvelope {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  return (raw as Record<string, unknown>).kind === MODULAR_LANES_ENVELOPE_KIND;
}

export function normalizeModularLanesSpec(raw: unknown): ModularLanesWorkflowSpec {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ModularLanesCompileError("no_modules", "Modular workflow spec must be an object");
  }
  const obj = raw as Record<string, unknown>;

  if (!Array.isArray(obj.modules) || obj.modules.length === 0) {
    throw new ModularLanesCompileError("no_modules", "At least one module stage is required");
  }
  const modules: ModularStage[] = [];
  for (const m of obj.modules) {
    if (typeof m !== "string" || !VALID_STAGE_SET.has(m)) {
      throw new ModularLanesCompileError("bad_module", `Unknown modular stage: ${String(m)}`);
    }
    modules.push(m as ModularStage);
  }

  if (!Array.isArray(obj.lanes) || obj.lanes.length < 1 || obj.lanes.length > MAX_MODULAR_LANES) {
    throw new ModularLanesCompileError(
      "lane_count",
      `Lane count must be between 1 and ${MAX_MODULAR_LANES}`,
    );
  }

  const lanes: ModularLaneSpec[] = [];
  for (let i = 0; i < obj.lanes.length; i += 1) {
    const rawLane = obj.lanes[i];
    if (!rawLane || typeof rawLane !== "object" || Array.isArray(rawLane)) {
      throw new ModularLanesCompileError("empty_lane", `Lane ${i + 1} must be an object`);
    }
    const lObj = rawLane as Record<string, unknown>;
    const title = typeof lObj.title === "string" ? lObj.title.trim() : "";
    const prompt = typeof lObj.prompt === "string" ? lObj.prompt.trim() : "";
    if (!title || !prompt) {
      throw new ModularLanesCompileError(
        "empty_lane",
        `Lane ${i + 1} requires non-empty title and prompt`,
      );
    }
    const id = typeof lObj.id === "string" && lObj.id.trim() ? lObj.id.trim() : undefined;
    const botId =
      typeof lObj.botId === "string" && lObj.botId.trim()
        ? lObj.botId.trim()
        : lObj.botId === null
          ? null
          : undefined;
    const botName =
      typeof lObj.botName === "string" && lObj.botName.trim()
        ? lObj.botName.trim()
        : lObj.botName === null
          ? null
          : undefined;
    const engine = typeof lObj.engine === "string" && lObj.engine.trim() ? lObj.engine.trim() : undefined;
    const model = typeof lObj.model === "string" && lObj.model.trim() ? lObj.model.trim() : undefined;
    const rawEffort = typeof lObj.reasoningEffort === "string" ? lObj.reasoningEffort.trim().toLowerCase() : "";
    const reasoningEffort = VALID_EFFORT_SET.has(rawEffort)
      ? (rawEffort as "low" | "medium" | "high")
      : undefined;
    const allowedFiles = sanitizeStringList(lObj.allowedFiles, 50);
    const acceptanceCriteria = sanitizeStringList(lObj.acceptanceCriteria, 20);
    lanes.push({
      ...(id ? { id } : {}),
      title,
      prompt,
      ...(botId !== undefined ? { botId } : {}),
      ...(botName !== undefined ? { botName } : {}),
      ...(engine ? { engine } : {}),
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(allowedFiles ? { allowedFiles } : {}),
      ...(acceptanceCriteria ? { acceptanceCriteria } : {}),
    });
  }

  let stageModels: Partial<Record<ModularWorkStage, StageModelSpec>> | undefined;
  if (obj.stageModels && typeof obj.stageModels === "object" && !Array.isArray(obj.stageModels)) {
    const rawMap = obj.stageModels as Record<string, unknown>;
    const normalizedMap: Partial<Record<ModularWorkStage, StageModelSpec>> = {};
    for (const stage of ["design", "tdd", "implement", "review", "approval"] as const) {
      const normalized = normalizeStageModelSpec(rawMap[stage]);
      if (normalized) {
        normalizedMap[stage] = normalized;
      }
    }
    if (Object.keys(normalizedMap).length > 0) {
      stageModels = normalizedMap;
    }
  }

  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : undefined;
  const goal = typeof obj.goal === "string" && obj.goal.trim() ? obj.goal.trim() : undefined;
  const workflowKind: WorkflowKind | undefined =
    typeof obj.workflowKind === "string" && VALID_WORKFLOW_KIND_SET.has(obj.workflowKind)
      ? (obj.workflowKind as WorkflowKind)
      : undefined;
  const parallelNodeMode: NodeMode | undefined =
    typeof obj.parallelNodeMode === "string" && VALID_NODE_MODE_SET.has(obj.parallelNodeMode)
      ? (obj.parallelNodeMode as NodeMode)
      : undefined;
  const stageNodeModes = normalizeStageNodeModes(obj.stageNodeModes);
  const fixedLaneCount =
    typeof obj.fixedLaneCount === "number" &&
    Number.isInteger(obj.fixedLaneCount) &&
    obj.fixedLaneCount >= 1 &&
    obj.fixedLaneCount <= MAX_MODULAR_LANES
      ? obj.fixedLaneCount
      : undefined;
  const stageStrategy = normalizeStageStrategySpec(obj.stageStrategy);

  return {
    ...(name ? { name } : {}),
    ...(goal ? { goal } : {}),
    ...(workflowKind ? { workflowKind } : {}),
    ...(parallelNodeMode ? { parallelNodeMode } : {}),
    ...(stageNodeModes ? { stageNodeModes } : {}),
    ...(fixedLaneCount !== undefined ? { fixedLaneCount } : {}),
    modules,
    lanes,
    ...(stageModels ? { stageModels } : {}),
    ...(stageStrategy ? { stageStrategy } : {}),
  };
}

interface ResolvedLane {
  laneId: string;
  title: string;
  prompt: string;
  botId?: string | null;
  botName?: string | null;
  engine?: string;
  model?: string;
  reasoningEffort?: "low" | "medium" | "high";
  allowedFiles?: string[];
  acceptanceCriteria?: string[];
}

function resolveLaneIds(lanes: ModularLaneSpec[]): ResolvedLane[] {
  const used = new Set<string>();
  return lanes.map((lane, i) => {
    const sanitizedId = lane.id ? sanitizeLaneId(lane.id) : "";
    const base = sanitizedId || slugifyLaneTitle(lane.title) || `lane_${i + 1}`;
    let candidate = base;
    if (used.has(candidate)) {
      let suffix = 2;
      while (used.has(`${base}_${suffix}`)) {
        suffix += 1;
      }
      candidate = `${base}_${suffix}`;
    }
    used.add(candidate);
    return {
      laneId: candidate,
      title: lane.title,
      prompt: lane.prompt,
      ...(lane.botId !== undefined ? { botId: lane.botId } : {}),
      ...(lane.botName !== undefined ? { botName: lane.botName } : {}),
      ...(lane.engine ? { engine: lane.engine } : {}),
      ...(lane.model ? { model: lane.model } : {}),
      ...(lane.reasoningEffort ? { reasoningEffort: lane.reasoningEffort } : {}),
      ...(lane.allowedFiles ? { allowedFiles: [...lane.allowedFiles] } : {}),
      ...(lane.acceptanceCriteria ? { acceptanceCriteria: [...lane.acceptanceCriteria] } : {}),
    };
  });
}

function buildBranchInstruction(
  lane: ResolvedLane,
  isWriteStage: boolean,
  isFirstLaneStage: boolean,
  goal?: string,
): string {
  const lines: string[] = [];
  if (goal) {
    lines.push(`[总目标] ${goal}`);
  }
  lines.push(`[Lane ${lane.title}] ${lane.prompt}`);
  if (isWriteStage && lane.allowedFiles && lane.allowedFiles.length > 0) {
    lines.push(`[只允许修改] ${lane.allowedFiles.join(", ")}`);
  }
  if (lane.acceptanceCriteria && lane.acceptanceCriteria.length > 0) {
    lines.push(`[验收标准] ${lane.acceptanceCriteria.join("；")}`);
  }
  if (!isFirstLaneStage) {
    lines.push(`[上一阶段本路产出] {{lane:${lane.laneId}.prev}}`);
  }
  return lines.join("\n");
}

function buildGlobalStageInstruction(
  stage: "design" | "tdd" | "implement",
  lanes: ResolvedLane[],
  goal?: string,
): string {
  const isWriteStage = stage === "tdd" || stage === "implement";
  const lines: string[] = [];
  if (goal) {
    lines.push(`[总目标] ${goal}`);
  }
  for (const lane of lanes) {
    lines.push(`[Lane ${lane.title}] ${lane.prompt}`);
    if (isWriteStage && lane.allowedFiles && lane.allowedFiles.length > 0) {
      lines.push(`[只允许修改] ${lane.allowedFiles.join(", ")}`);
    }
    if (lane.acceptanceCriteria && lane.acceptanceCriteria.length > 0) {
      lines.push(`[验收标准] ${lane.acceptanceCriteria.join("；")}`);
    }
  }
  return lines.join("\n");
}

function buildReviewInstruction(lanes: ResolvedLane[], goal?: string): string {
  const lines: string[] = [];
  if (goal) {
    lines.push(`[总目标] ${goal}`);
  }
  lines.push("请对所有并行分路产出进行统一终审与收敛验收，逐条核对每路验收标准：");
  for (const lane of lanes) {
    const criteria =
      lane.acceptanceCriteria && lane.acceptanceCriteria.length > 0
        ? `｜验收标准：${lane.acceptanceCriteria.join("；")}`
        : "";
    lines.push(`- ${lane.laneId} (${lane.title})${criteria}`);
  }
  return lines.join("\n");
}

function assertLinearAcyclicGraph(nodes: WorkflowNetNode[], edges: WorkflowNetEdge[]): void {
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adjacency.set(n.id, []);
  }
  for (const e of edges) {
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    adjacency.get(e.from)?.push(e.to);
  }
  for (const n of nodes) {
    if (n.type === "trigger") continue;
    if ((inDegree.get(n.id) ?? 0) !== 1) {
      throw new Error(`Compiled modular workflow node ${n.id} must have in-degree 1`);
    }
  }
  // Kahn's topological sort to guarantee acyclic
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const next of adjacency.get(cur) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  if (visited !== nodes.length) {
    throw new Error("Compiled modular workflow graph contains a cycle");
  }
}

export function compileModularLanesWorkflow(
  rawSpec: ModularLanesWorkflowSpec,
): CompiledModularWorkflow {
  const spec = normalizeModularLanesSpec(rawSpec);
  const warnings: string[] = [];

  // Deduplicate parallel markers: only the first counts, subsequent ones emit a warning.
  let firstParallelIdx = -1;
  const effectiveEntries: Array<{ stage: ModularStage; moduleIndex: number }> = [];
  for (let i = 0; i < spec.modules.length; i += 1) {
    const stage = spec.modules[i]!;
    if (stage === "parallel") {
      if (firstParallelIdx === -1) {
        firstParallelIdx = i;
        effectiveEntries.push({ stage, moduleIndex: i });
      } else {
        warnings.push(`Duplicate "parallel" module at index ${i} was ignored.`);
      }
    } else {
      effectiveEntries.push({ stage, moduleIndex: i });
    }
  }

  // Determine lane-scoped stages: after first parallel up to (not including) first review/approval.
  const laneScopedIndices = new Set<number>();
  if (firstParallelIdx !== -1) {
    let inParallelWindow = false;
    for (const entry of effectiveEntries) {
      if (entry.stage === "parallel") {
        inParallelWindow = true;
        continue;
      }
      if (!inParallelWindow) continue;
      if (entry.stage === "review" || entry.stage === "approval") {
        inParallelWindow = false;
        break;
      }
      laneScopedIndices.add(entry.moduleIndex);
    }
    if (laneScopedIndices.size === 0) {
      throw new ModularLanesCompileError(
        "parallel_without_inner",
        'A "parallel" module must be followed by at least one design, tdd, or implement stage before review/approval',
      );
    }
  }

  const resolvedLanes = resolveLaneIds(spec.lanes);
  const laneIds = resolvedLanes.map((l) => l.laneId);
  const effectiveParallelNodeMode: NodeMode | undefined =
    spec.parallelNodeMode ?? spec.stageNodeModes?.parallel ?? spec.workflowKind;
  const isFluidParallel = effectiveParallelNodeMode === "fluid";

  const modularSourceSpec: ModularLanesWorkflowSpec = {
    ...(spec.name ? { name: spec.name } : {}),
    ...(spec.goal ? { goal: spec.goal } : {}),
    ...(spec.workflowKind ? { workflowKind: spec.workflowKind } : {}),
    ...(spec.parallelNodeMode ? { parallelNodeMode: spec.parallelNodeMode } : {}),
    ...(spec.stageNodeModes ? { stageNodeModes: { ...spec.stageNodeModes } } : {}),
    ...(spec.fixedLaneCount !== undefined ? { fixedLaneCount: spec.fixedLaneCount } : {}),
    modules: [...spec.modules],
    lanes: resolvedLanes.map((lane) => ({
      id: lane.laneId,
      title: lane.title,
      prompt: lane.prompt,
      ...(lane.botId !== undefined ? { botId: lane.botId } : {}),
      ...(lane.botName !== undefined ? { botName: lane.botName } : {}),
      ...(lane.engine ? { engine: lane.engine } : {}),
      ...(lane.model ? { model: lane.model } : {}),
      ...(lane.reasoningEffort ? { reasoningEffort: lane.reasoningEffort } : {}),
      ...(lane.allowedFiles ? { allowedFiles: [...lane.allowedFiles] } : {}),
      ...(lane.acceptanceCriteria ? { acceptanceCriteria: [...lane.acceptanceCriteria] } : {}),
    })),
    ...(spec.stageModels
      ? {
          stageModels: Object.fromEntries(
            Object.entries(spec.stageModels).map(([stage, cfg]) => [stage, { ...cfg }]),
          ) as Partial<Record<ModularWorkStage, StageModelSpec>>,
        }
      : {}),
    ...(spec.stageStrategy ? { stageStrategy: { ...spec.stageStrategy } } : {}),
  };

  const nodes: WorkflowNetNode[] = [
    {
      id: "n_trigger",
      type: "trigger",
      label: "手动启动",
      x: 60,
      y: 140,
      config: {
        triggerKind: "manual",
        ...(spec.workflowKind ? { workflowKind: spec.workflowKind } : {}),
        ...(effectiveParallelNodeMode ? { parallelNodeMode: effectiveParallelNodeMode } : {}),
        ...(spec.fixedLaneCount !== undefined ? { fixedLaneCount: spec.fixedLaneCount } : {}),
        modularSourceSpec,
      } as WorkflowNetNodeConfig,
    },
  ];

  let col = 1;
  let laneStageCount = 0;

  for (const entry of effectiveEntries) {
    if (entry.stage === "parallel") continue;
    const stage = entry.stage;
    const k = entry.moduleIndex;
    const isLaneScoped = laneScopedIndices.has(k);
    const nodeId = `n_${stage}_${k}`;
    const x = 60 + col * 240;
    const y = 140;
    col += 1;

    const stageModel = spec.stageModels?.[stage];
    const effectiveStageNodeMode: NodeMode | undefined =
      stageModel?.nodeMode ?? spec.stageNodeModes?.[stage];
    const isDynamicByAi = effectiveStageNodeMode === "fluid";
    const nodeModeExtras: Partial<ModularNodeConfig> = {
      ...(effectiveStageNodeMode ? { nodeMode: effectiveStageNodeMode } : {}),
      ...(isDynamicByAi ? { dynamicByAi: true } : {}),
    };
    const modelExtras: Partial<ModularNodeConfig> = {
      ...(stageModel?.botId !== undefined ? { botId: stageModel.botId } : {}),
      ...(stageModel?.engine ? { engine: stageModel.engine } : {}),
      ...(stageModel?.model ? { model: stageModel.model } : {}),
      ...(stageModel?.reasoningEffort ? { reasoningEffort: stageModel.reasoningEffort } : {}),
    };

    if (stage === "approval") {
      const approvalStrategy = spec.stageStrategy?.approval;
      const config: ModularNodeConfig = {
        modularStage: "approval",
        readOnly: true,
        permissionMode: "read_only",
        approverKind: "requester",
        requireApproval: true,
        ...(approvalStrategy ? { stageStrategy: approvalStrategy } : {}),
        ...nodeModeExtras,
        ...modelExtras,
      };
      nodes.push({
        id: nodeId,
        type: "gate",
        label: NODE_STAGE_LABEL.approval.global,
        x,
        y,
        config,
      });
      continue;
    }

    if (stage === "review") {
      const reviewStrategy = spec.stageStrategy?.review;
      const isBlindReview = reviewStrategy === "blind_pick" || reviewStrategy === "ai_blind";
      const config: ModularNodeConfig = {
        modularStage: "review",
        blockKind: "converge",
        access: "read",
        readOnly: true,
        permissionMode: "read_only",
        convergeMode: isBlindReview ? "blind_judge" : "merge",
        independentReview: true,
        ...(isBlindReview ? { blindMode: true } : {}),
        ...(reviewStrategy ? { stageStrategy: reviewStrategy } : {}),
        instruction: buildReviewInstruction(resolvedLanes, spec.goal),
        ...nodeModeExtras,
        ...modelExtras,
      };
      nodes.push({
        id: nodeId,
        type: "agent",
        label: NODE_STAGE_LABEL.review.global,
        x,
        y,
        config,
      });
      continue;
    }

    // stage is "design" | "tdd" | "implement"
    const isDesign = stage === "design";
    const isTdd = stage === "tdd";
    const stageStrategyVal = spec.stageStrategy?.[stage];
    const forkStrategy = spec.stageStrategy?.fork;
    const dispatchCategory: "parallel" | "blind" | "pool" =
      forkStrategy === "blind"
        ? "blind"
        : forkStrategy === "claim"
          ? "pool"
          : "parallel";
    const workMode: "readonly" | "tdd" | "direct" = isDesign
      ? "readonly"
      : isTdd
        ? "tdd"
        : "direct";
    const access: "read" | "write" = isDesign ? "read" : "write";
    const readOnly = isDesign;
    const permissionMode: "general" | "read_only" = isDesign ? "read_only" : "general";
    const blockKind = isDesign ? "design" : "execute";

    if (isLaneScoped) {
      const isFirstLaneStage = laneStageCount === 0;
      laneStageCount += 1;

      const branches: ModularLaneBranch[] = resolvedLanes.map((lane) => {
        // Fluid parallel expands the single-lane stage template deterministically across N runtime lanes.
        // Fixed (or default) parallel preserves explicit per-lane model/bot overrides over stage defaults.
        const branchBotId = !isFluidParallel && lane.botId !== undefined ? lane.botId : stageModel?.botId;
        const branchBotName = !isFluidParallel && lane.botName !== undefined ? lane.botName : undefined;
        const branchEngine = (!isFluidParallel && lane.engine) || stageModel?.engine;
        const branchModel = (!isFluidParallel && lane.model) || stageModel?.model;
        const branchEffort = (!isFluidParallel && lane.reasoningEffort) || stageModel?.reasoningEffort;

        return {
          id: `lane_${lane.laneId}`,
          laneId: lane.laneId,
          label: lane.title,
          access,
          workMode,
          instruction: buildBranchInstruction(lane, !isDesign, isFirstLaneStage, spec.goal),
          ...(effectiveStageNodeMode ? { nodeMode: effectiveStageNodeMode } : {}),
          ...(isDynamicByAi ? { dynamicByAi: true } : {}),
          ...(branchBotId !== undefined ? { botId: branchBotId } : {}),
          ...(branchBotName !== undefined ? { botName: branchBotName } : {}),
          ...(branchEngine ? { engine: branchEngine } : {}),
          ...(branchModel ? { model: branchModel } : {}),
          ...(branchEffort ? { reasoningEffort: branchEffort } : {}),
          ...(!isDesign && lane.allowedFiles ? { allowedFiles: [...lane.allowedFiles] } : {}),
          ...(lane.acceptanceCriteria ? { acceptanceCriteria: [...lane.acceptanceCriteria] } : {}),
        };
      });

      const config: ModularNodeConfig = {
        modularStage: stage,
        blockKind,
        dispatchCategory,
        access,
        workMode,
        readOnly,
        permissionMode,
        branchExecuteMode: workMode,
        ...(isTdd ? { tddMode: true } : {}),
        ...(stageStrategyVal ? { stageStrategy: stageStrategyVal } : {}),
        ...(effectiveParallelNodeMode ? { parallelNodeMode: effectiveParallelNodeMode } : {}),
        ...(spec.fixedLaneCount !== undefined ? { fixedLaneCount: spec.fixedLaneCount } : {}),
        instruction: "",
        branches,
        ...nodeModeExtras,
        ...modelExtras,
      };

      nodes.push({
        id: nodeId,
        type: "parallel",
        label: NODE_STAGE_LABEL[stage].parallel,
        x,
        y,
        config,
      });
    } else {
      const globalAllowedFiles = !isDesign
        ? Array.from(new Set(resolvedLanes.flatMap((l) => l.allowedFiles ?? [])))
        : [];
      const config: ModularNodeConfig = {
        modularStage: stage,
        blockKind,
        access,
        workMode,
        readOnly,
        permissionMode,
        executeMode: workMode,
        ...(isTdd ? { tddMode: true } : {}),
        ...(stageStrategyVal ? { stageStrategy: stageStrategyVal } : {}),
        ...(globalAllowedFiles.length > 0 ? { allowedFiles: globalAllowedFiles } : {}),
        instruction: buildGlobalStageInstruction(stage, resolvedLanes, spec.goal),
        ...nodeModeExtras,
        ...modelExtras,
      };

      nodes.push({
        id: nodeId,
        type: "agent",
        label: NODE_STAGE_LABEL[stage].global,
        x,
        y,
        config,
      });
    }
  }

  const edges: WorkflowNetEdge[] = [];
  for (let i = 1; i < nodes.length; i += 1) {
    edges.push({
      id: `e_${i}`,
      from: nodes[i - 1]!.id,
      to: nodes[i]!.id,
    });
  }

  assertLinearAcyclicGraph(nodes, edges);

  const rawName =
    spec.name?.trim() ||
    `模块化 · ${spec.modules.map((m) => STAGE_LABEL[m]).join(" → ")}`;
  const name = rawName.slice(0, 48);

  return {
    name,
    ...(spec.workflowKind ? { workflowKind: spec.workflowKind } : {}),
    ...(effectiveParallelNodeMode ? { parallelNodeMode: effectiveParallelNodeMode } : {}),
    ...(spec.fixedLaneCount !== undefined ? { fixedLaneCount: spec.fixedLaneCount } : {}),
    nodes,
    edges,
    laneIds,
    warnings,
  };
}
