import type { WorkflowNetDefinition } from "@3pace/shared";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Code2,
  Compass,
  FlaskConical,
  GitFork,
  ShieldCheck,
  Trash2,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import { type JSX, useMemo, useState } from "react";
import { formatModelLabel } from "./modelHelpers.ts";

export type ComposerStage =
  | "parallel"
  | "design"
  | "tdd"
  | "implement"
  | "review"
  | "approval";

export type ComposerWorkStage = Exclude<ComposerStage, "parallel">;
export type ComposerEffort = "low" | "medium" | "high" | "xhigh";

export interface ComposerLane {
  key: string;
  title: string;
  prompt: string;
  allowedFiles: string[];
  acceptanceCriteria: string[];
  allowedFilesText?: string;
  acceptanceCriteriaText?: string;
}

export interface ComposerStageModel {
  botId?: string | null;
  engine?: string;
  model?: string;
  reasoningEffort?: ComposerEffort;
}

export interface ModularComposerValue {
  modules: ComposerStage[];
  lanes: ComposerLane[];
  stageModels: Partial<Record<ComposerWorkStage, ComposerStageModel>>;
  goal: string;
}

export interface ComposerModelOption {
  model: string;
  label: string;
  engine?: string;
}

export interface ModularWorkflowComposerProps {
  value: ModularComposerValue;
  onChange: (v: ModularComposerValue) => void;
  bots?: Array<{ id: string; name: string; engine?: string; model?: string }>;
  modelOptions?: ComposerModelOption[];
  compact?: boolean;
}

interface StageMeta {
  label: string;
  addLabel: string;
  icon: LucideIcon;
  accessBadge: "只读" | "可写" | null;
  configurable: boolean;
  emptyHint: string;
}

const STAGE_META: Record<ComposerStage, StageMeta> = {
  parallel: {
    label: "并行",
    addLabel: "+ 并行",
    icon: GitFork,
    accessBadge: null,
    configurable: false,
    emptyHint: "路数随任务动态决定",
  },
  design: {
    label: "设计",
    addLabel: "+ 设计",
    icon: Compass,
    accessBadge: "只读",
    configurable: true,
    emptyHint: "随任务动态指定",
  },
  tdd: {
    label: "TDD 执行",
    addLabel: "+ TDD 执行",
    icon: FlaskConical,
    accessBadge: "可写",
    configurable: true,
    emptyHint: "随任务动态指定",
  },
  implement: {
    label: "实现",
    addLabel: "+ 实现",
    icon: Code2,
    accessBadge: "可写",
    configurable: true,
    emptyHint: "随任务动态指定",
  },
  review: {
    label: "统一终审",
    addLabel: "+ 统一终审",
    icon: ShieldCheck,
    accessBadge: "只读",
    configurable: true,
    emptyHint: "随任务动态指定",
  },
  approval: {
    label: "人工审批",
    addLabel: "+ 人工审批",
    icon: UserCheck,
    accessBadge: null,
    configurable: false,
    emptyHint: "关键节点人工确认",
  },
};

const QUICK_ADD_STAGES: readonly ComposerStage[] = [
  "parallel",
  "design",
  "tdd",
  "review",
  "approval",
];

const EFFORT_OPTIONS: ReadonlyArray<{ value: "" | ComposerEffort; label: string }> = [
  { value: "", label: "默认" },
  { value: "low", label: "low" },
  { value: "medium", label: "medium" },
  { value: "high", label: "high" },
  { value: "xhigh", label: "xhigh" },
];

const TEMPLATE_PLACEHOLDER_LANE = {
  title: "运行时动态任务",
  prompt: "由对话中的 AI 根据当前任务动态拆解具体步骤与并行切片。",
};

export const DEFAULT_MODULAR_VALUE: ModularComposerValue = {
  modules: ["parallel", "design", "tdd", "review"],
  lanes: [],
  stageModels: {},
  goal: "",
};

function isComposerStage(value: unknown): value is ComposerStage {
  return value === "parallel" || isComposerWorkStage(value);
}

function isComposerWorkStage(value: unknown): value is ComposerWorkStage {
  return (
    value === "design" ||
    value === "tdd" ||
    value === "implement" ||
    value === "review" ||
    value === "approval"
  );
}

function isComposerEffort(value: unknown): value is ComposerEffort {
  return value === "low" || value === "medium" || value === "high" || value === "xhigh";
}

function parseListText(raw: string): string[] {
  return raw
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseLanePromptFromInstruction(instruction: string | undefined): {
  goal?: string;
  prompt: string;
} {
  if (!instruction) return { prompt: "" };
  const lines = instruction.split("\n");
  let goal: string | undefined;
  const promptLines: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("[总目标] ")) {
      goal = trimmed.slice("[总目标] ".length).trim();
      continue;
    }
    if (
      trimmed.startsWith("[只允许修改] ") ||
      trimmed.startsWith("[验收标准] ") ||
      trimmed.startsWith("[上一阶段本路产出] ")
    ) {
      continue;
    }
    const lanePrefix = trimmed.match(/^\[Lane [^\]]+\]\s*(.*)$/);
    if (lanePrefix) {
      if (lanePrefix[1]) promptLines.push(lanePrefix[1]);
    } else {
      promptLines.push(trimmed);
    }
  }
  return { goal, prompt: promptLines.join("\n").trim() };
}

export function toModularLanesEnvelope(
  v: ModularComposerValue,
  name?: string,
  options?: { templateOnly?: boolean },
): { kind: "modular_lanes_v1"; spec: unknown } {
  const cleanedStageModels: Partial<Record<ComposerWorkStage, ComposerStageModel>> = {};
  for (const [stage, cfg] of Object.entries(v.stageModels)) {
    if (!isComposerWorkStage(stage) || !cfg) continue;
    const entry: ComposerStageModel = {};
    if (cfg.botId) entry.botId = cfg.botId;
    if (cfg.engine?.trim()) entry.engine = cfg.engine.trim();
    if (cfg.model?.trim()) entry.model = cfg.model.trim();
    if (isComposerEffort(cfg.reasoningEffort)) entry.reasoningEffort = cfg.reasoningEffort;
    if (Object.keys(entry).length > 0) {
      cleanedStageModels[stage] = entry;
    }
  }

  const concreteLanes = options?.templateOnly
    ? []
    : v.lanes
        .map((lane) => {
          const allowedFiles =
            lane.allowedFilesText !== undefined
              ? parseListText(lane.allowedFilesText)
              : lane.allowedFiles.map((f) => f.trim()).filter(Boolean);
          const acceptanceCriteria =
            lane.acceptanceCriteriaText !== undefined
              ? parseListText(lane.acceptanceCriteriaText)
              : lane.acceptanceCriteria.map((c) => c.trim()).filter(Boolean);
          return {
            title: lane.title.trim(),
            prompt: lane.prompt.trim(),
            ...(allowedFiles.length > 0 ? { allowedFiles } : {}),
            ...(acceptanceCriteria.length > 0 ? { acceptanceCriteria } : {}),
          };
        })
        .filter((lane) => lane.title.length > 0 && lane.prompt.length > 0);

  const compiledLanes = concreteLanes.length > 0 ? concreteLanes : [TEMPLATE_PLACEHOLDER_LANE];

  return {
    kind: "modular_lanes_v1",
    spec: {
      ...(name?.trim() ? { name: name.trim() } : {}),
      ...(!options?.templateOnly && v.goal.trim() ? { goal: v.goal.trim() } : {}),
      modules: [...v.modules],
      lanes: compiledLanes,
      ...(Object.keys(cleanedStageModels).length > 0 ? { stageModels: cleanedStageModels } : {}),
    },
  };
}

function extractModularSourceSpec(net: WorkflowNetDefinition): Record<string, unknown> | null {
  const topLevel = (net as unknown as Record<string, unknown>).modularSourceSpec;
  if (topLevel && typeof topLevel === "object" && !Array.isArray(topLevel)) {
    return topLevel as Record<string, unknown>;
  }
  for (const node of net.nodes ?? []) {
    const cfg = node.config as Record<string, unknown> | undefined;
    const spec = cfg?.modularSourceSpec;
    if (spec && typeof spec === "object" && !Array.isArray(spec)) {
      return spec as Record<string, unknown>;
    }
  }
  return null;
}

function hydrateModularFromSourceSpec(raw: Record<string, unknown>): ModularComposerValue | null {
  if (!Array.isArray(raw.modules) || raw.modules.length === 0) return null;
  const modules: ComposerStage[] = [];
  for (const m of raw.modules) {
    if (!isComposerStage(m)) return null;
    modules.push(m);
  }
  if (!Array.isArray(raw.lanes) || raw.lanes.length === 0) return null;
  const lanes: ComposerLane[] = [];
  for (let i = 0; i < raw.lanes.length; i += 1) {
    const item = raw.lanes[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const obj = item as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title : "";
    const prompt = typeof obj.prompt === "string" ? obj.prompt : "";
    const laneId = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `${i + 1}`;
    const allowedFiles = Array.isArray(obj.allowedFiles)
      ? obj.allowedFiles
          .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
          .map((f) => f.trim())
      : [];
    const acceptanceCriteria = Array.isArray(obj.acceptanceCriteria)
      ? obj.acceptanceCriteria
          .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
          .map((c) => c.trim())
      : [];
    lanes.push({
      key: `lane_${laneId}`,
      title,
      prompt,
      allowedFiles,
      acceptanceCriteria,
    });
  }

  const stageModels: Partial<Record<ComposerWorkStage, ComposerStageModel>> = {};
  if (raw.stageModels && typeof raw.stageModels === "object" && !Array.isArray(raw.stageModels)) {
    for (const [stage, cfgRaw] of Object.entries(raw.stageModels as Record<string, unknown>)) {
      if (!isComposerWorkStage(stage) || !cfgRaw || typeof cfgRaw !== "object" || Array.isArray(cfgRaw)) {
        continue;
      }
      const cfg = cfgRaw as Record<string, unknown>;
      const sm: ComposerStageModel = {};
      if (typeof cfg.botId === "string" && cfg.botId.trim()) sm.botId = cfg.botId.trim();
      if (typeof cfg.engine === "string" && cfg.engine.trim()) sm.engine = cfg.engine.trim();
      if (typeof cfg.model === "string" && cfg.model.trim()) sm.model = cfg.model.trim();
      if (isComposerEffort(cfg.reasoningEffort)) {
        sm.reasoningEffort = cfg.reasoningEffort;
      }
      if (Object.keys(sm).length > 0) {
        stageModels[stage] = sm;
      }
    }
  }

  return {
    modules,
    lanes,
    stageModels,
    goal: typeof raw.goal === "string" ? raw.goal : "",
  };
}

export function modularValueFromNet(net: WorkflowNetDefinition): ModularComposerValue | null {
  const allNodes = net.nodes ?? [];
  const workNodes = allNodes.filter((n) => n.type !== "trigger");
  if (workNodes.length === 0) return null;

  // Non-manual triggers, action/loop nodes, or conditional edges cannot be losslessly represented in modular mode.
  const triggerNodes = allNodes.filter((n) => n.type === "trigger");
  if (
    triggerNodes.some((t) => {
      const tk = t.config?.triggerKind;
      return Boolean(tk && tk !== "manual");
    })
  ) {
    return null;
  }
  if (workNodes.some((n) => n.type === "action" || n.type === "loop")) {
    return null;
  }
  if ((net.edges ?? []).some((e) => Boolean(e.condition))) {
    return null;
  }

  // Every work node must belong to a modular stage for lossless modular representation.
  const allWorkNodesModular = workNodes.every((n) => {
    const cfg = n.config as Record<string, unknown> | undefined;
    return isComposerWorkStage(cfg?.modularStage);
  });
  if (!allWorkNodesModular) return null;

  // Prefer persisted modularSourceSpec metadata so modular workflows hydrate losslessly.
  const persistedSourceSpec = extractModularSourceSpec(net);
  if (persistedSourceSpec) {
    const hydrated = hydrateModularFromSourceSpec(persistedSourceSpec);
    if (hydrated) return hydrated;
  }

  const modules: ComposerStage[] = [];
  const stageModels: Partial<Record<ComposerWorkStage, ComposerStageModel>> = {};
  const laneMap = new Map<string, ComposerLane>();
  let parallelInserted = false;
  let extractedGoal = "";

  for (const node of workNodes) {
    const cfg = (node.config ?? {}) as Record<string, unknown>;
    const stage = cfg.modularStage;
    if (!isComposerWorkStage(stage)) continue;

    if (node.type === "parallel" && !parallelInserted) {
      modules.push("parallel");
      parallelInserted = true;
    }
    modules.push(stage);

    const firstBranch =
      node.type === "parallel" && Array.isArray(cfg.branches) && cfg.branches.length > 0
        ? (cfg.branches[0] as Record<string, unknown>)
        : null;
    const modelSource = firstBranch ?? cfg;
    const sm: ComposerStageModel = {};
    if (typeof modelSource.botId === "string" && modelSource.botId.trim()) {
      sm.botId = modelSource.botId.trim();
    }
    if (typeof modelSource.engine === "string" && modelSource.engine.trim()) {
      sm.engine = modelSource.engine.trim();
    }
    if (typeof modelSource.model === "string" && modelSource.model.trim()) {
      sm.model = modelSource.model.trim();
    }
    if (isComposerEffort(modelSource.reasoningEffort)) {
      sm.reasoningEffort = modelSource.reasoningEffort;
    }
    if (Object.keys(sm).length > 0) {
      stageModels[stage] = sm;
    }

    if (node.type === "parallel" && Array.isArray(cfg.branches)) {
      for (let i = 0; i < cfg.branches.length; i += 1) {
        const br = cfg.branches[i] as Record<string, unknown>;
        const laneId =
          (typeof br.laneId === "string" && br.laneId.trim()) ||
          (typeof br.id === "string" && br.id.replace(/^lane_/, "").trim()) ||
          `l${i + 1}`;
        const parsed = parseLanePromptFromInstruction(
          typeof br.instruction === "string" ? br.instruction : undefined,
        );
        if (parsed.goal && !extractedGoal) {
          extractedGoal = parsed.goal;
        }
        const allowedFiles = Array.isArray(br.allowedFiles)
          ? br.allowedFiles.filter((f): f is string => typeof f === "string" && f.trim().length > 0)
          : [];
        const acceptanceCriteria = Array.isArray(br.acceptanceCriteria)
          ? br.acceptanceCriteria.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
          : [];
        const existing = laneMap.get(laneId);
        if (!existing) {
          laneMap.set(laneId, {
            key: `lane_${laneId}`,
            title: typeof br.label === "string" ? br.label : laneId,
            prompt: parsed.prompt,
            allowedFiles,
            acceptanceCriteria,
          });
        } else {
          if (!existing.prompt && parsed.prompt) existing.prompt = parsed.prompt;
          if (existing.allowedFiles.length === 0 && allowedFiles.length > 0) {
            existing.allowedFiles = allowedFiles;
          }
          if (existing.acceptanceCriteria.length === 0 && acceptanceCriteria.length > 0) {
            existing.acceptanceCriteria = acceptanceCriteria;
          }
        }
      }
    } else if (typeof cfg.instruction === "string" && !extractedGoal) {
      const parsed = parseLanePromptFromInstruction(cfg.instruction);
      if (parsed.goal) extractedGoal = parsed.goal;
    }
  }

  let lanes = Array.from(laneMap.values());
  if (lanes.length === 0) {
    const firstInstrNode = workNodes.find(
      (n) => typeof n.config?.instruction === "string" && n.config.instruction.trim(),
    );
    const parsed = parseLanePromptFromInstruction(firstInstrNode?.config?.instruction);
    lanes = [
      {
        key: "lane_1",
        title: net.name || TEMPLATE_PLACEHOLDER_LANE.title,
        prompt: parsed.prompt || net.description || TEMPLATE_PLACEHOLDER_LANE.prompt,
        allowedFiles: [],
        acceptanceCriteria: [],
      },
    ];
  }

  return {
    modules,
    lanes,
    stageModels,
    goal: extractedGoal,
  };
}

export function ModularWorkflowComposer(props: ModularWorkflowComposerProps): JSX.Element {
  const { value, onChange, bots = [], modelOptions = [], compact = false } = props;
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  const hasParallel = value.modules.includes("parallel");

  const resolvedModelOptions = useMemo<ComposerModelOption[]>(() => {
    const seen = new Set<string>();
    const out: ComposerModelOption[] = [];

    for (const opt of modelOptions) {
      const m = opt.model.trim();
      if (!m) continue;
      const key = m.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        model: m,
        label: opt.label || formatModelLabel(m),
        ...(opt.engine ? { engine: opt.engine } : {}),
      });
    }

    for (const bot of bots) {
      const m = bot.model?.trim();
      if (!m) continue;
      const key = m.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        model: m,
        label: formatModelLabel(m),
        ...(bot.engine ? { engine: bot.engine } : {}),
      });
    }

    return out;
  }, [modelOptions, bots]);

  const handleAddStage = (stage: ComposerStage) => {
    if (stage === "parallel" && hasParallel) return;
    const nextModules = [...value.modules, stage];
    onChange({
      ...value,
      modules: nextModules,
    });
  };

  const handleMoveStage = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= value.modules.length) return;
    const next = [...value.modules];
    const [moved] = next.splice(idx, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    onChange({ ...value, modules: next });
    setExpandedIndex((cur) => {
      if (cur === idx) return target;
      if (cur === target) return idx;
      return cur;
    });
  };

  const handleRemoveStage = (idx: number) => {
    const next = value.modules.filter((_, i) => i !== idx);
    onChange({
      ...value,
      modules: next,
    });
    setExpandedIndex((cur) => {
      if (cur === null) return null;
      if (cur === idx) return null;
      return cur > idx ? cur - 1 : cur;
    });
  };

  const handleUpdateStageModel = (
    stage: ComposerWorkStage,
    patch: Partial<ComposerStageModel>,
  ) => {
    const cur = value.stageModels[stage] ?? {};
    const merged: ComposerStageModel = { ...cur, ...patch };
    const nextStageModels = { ...value.stageModels };
    if (!merged.model && !merged.reasoningEffort && !merged.engine && !merged.botId) {
      delete nextStageModels[stage];
    } else {
      nextStageModels[stage] = merged;
    }
    onChange({
      ...value,
      stageModels: nextStageModels,
    });
  };

  const formatStageSummary = (stage: ComposerStage): { text: string; customized: boolean } => {
    const meta = STAGE_META[stage];
    if (!meta.configurable || stage === "parallel" || stage === "approval") {
      return { text: meta.emptyHint, customized: false };
    }
    const cfg = value.stageModels[stage];
    const parts: string[] = [];
    if (cfg?.model?.trim()) parts.push(formatModelLabel(cfg.model));
    if (cfg?.reasoningEffort) parts.push(cfg.reasoningEffort);
    if (parts.length === 0) {
      return { text: "随任务动态指定", customized: false };
    }
    return { text: parts.join(" · "), customized: true };
  };

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      className="flex h-full w-full flex-col overflow-hidden select-text"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--ink-primary)",
      }}
    >
      <div
        className={
          compact
            ? "flex-1 overflow-y-auto px-3.5 py-3"
            : "flex-1 overflow-y-auto px-6 pb-8 pt-16"
        }
      >
        <div
          className={
            compact
              ? "flex w-full flex-col gap-3"
              : "mx-auto flex w-full max-w-[680px] flex-col gap-4"
          }
        >
          {/* Minimalist Header + Quick-Add Strip */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <span
                  className="text-[12.5px] font-medium"
                  style={{ color: "var(--ink-primary)" }}
                >
                  流程模块
                </span>
                <span
                  className="text-[11px] tabular-nums"
                  style={{ color: "var(--ink-muted)" }}
                >
                  {value.modules.length} 步
                </span>
              </div>
              <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
                纯流程模板 · 具体任务由对话中 AI 动态填充
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {QUICK_ADD_STAGES.map((stage) => {
                const disabled = stage === "parallel" && hasParallel;
                return (
                  <button
                    key={stage}
                    type="button"
                    disabled={disabled}
                    onClick={() => handleAddStage(stage)}
                    className="inline-flex h-7 items-center rounded-[8px] border px-2.5 text-[11.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--edge-strong)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    {STAGE_META[stage].addLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Ordered Module Pipeline Cards */}
          {value.modules.length === 0 ? (
            <div
              className="flex min-h-[120px] items-center justify-center rounded-[12px] border border-dashed px-4 py-8 text-[12px]"
              style={{
                backgroundColor: "var(--bg-panel)",
                borderColor: "var(--edge-strong)",
                color: "var(--ink-muted)",
              }}
            >
              点击上方按钮添加流程模块，组成可挂载的标准工作流模板
            </div>
          ) : (
            <ol className="m-0 flex list-none flex-col gap-2 p-0">
              {value.modules.map((stage, idx) => {
                const meta = STAGE_META[stage];
                const Icon = meta.icon;
                const expanded = expandedIndex === idx;
                const summary = formatStageSummary(stage);
                const stageCfg =
                  stage !== "parallel" ? (value.stageModels[stage] ?? {}) : undefined;
                const currentModel = stageCfg?.model?.trim() ?? "";
                const hasCurrentInOptions =
                  !currentModel ||
                  resolvedModelOptions.some(
                    (o) => o.model.toLowerCase() === currentModel.toLowerCase(),
                  );

                return (
                  <li
                    key={`${stage}-${idx}`}
                    className="overflow-hidden rounded-[12px] border transition-colors"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: expanded ? "var(--edge-strong)" : "var(--edge-hairline)",
                    }}
                  >
                    {/* Card Header Row */}
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={expanded}
                      onClick={() => setExpandedIndex(expanded ? null : idx)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setExpandedIndex(expanded ? null : idx);
                        }
                      }}
                      className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 outline-none"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] text-[11px] font-medium tabular-nums"
                          style={{
                            backgroundColor: "var(--bg-subtle)",
                            color: "var(--ink-tertiary)",
                          }}
                        >
                          {idx + 1}
                        </span>
                        <Icon
                          size={14}
                          className="shrink-0"
                          style={{ color: "var(--ink-secondary)" }}
                        />
                        <span
                          className="truncate text-[13px] font-medium"
                          style={{ color: "var(--ink-primary)" }}
                        >
                          {meta.label}
                        </span>
                        {meta.accessBadge ? (
                          <span
                            className="inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                            style={{
                              backgroundColor: "var(--bg-subtle)",
                              color:
                                meta.accessBadge === "可写"
                                  ? "var(--status-warning)"
                                  : "var(--ink-tertiary)",
                            }}
                          >
                            {meta.accessBadge}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          className="max-w-[190px] truncate text-[11.5px]"
                          style={{
                            color: summary.customized
                              ? "var(--ink-secondary)"
                              : "var(--ink-muted)",
                          }}
                        >
                          {summary.text}
                        </span>

                        <div
                          className="ml-1 inline-flex items-center gap-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveStage(idx, -1)}
                            title="上移"
                            aria-label={`上移 ${meta.label}`}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent transition-opacity disabled:cursor-not-allowed disabled:opacity-25 cursor-pointer"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <ChevronUp size={13} />
                          </button>
                          <button
                            type="button"
                            disabled={idx === value.modules.length - 1}
                            onClick={() => handleMoveStage(idx, 1)}
                            title="下移"
                            aria-label={`下移 ${meta.label}`}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent transition-opacity disabled:cursor-not-allowed disabled:opacity-25 cursor-pointer"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <ChevronDown size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveStage(idx)}
                            title={`删除 ${meta.label}`}
                            aria-label={`删除 ${meta.label}`}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent cursor-pointer"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <Trash2 size={12.5} />
                          </button>
                        </div>

                        <span
                          aria-hidden="true"
                          className="inline-flex h-5 w-4 items-center justify-center"
                          style={{ color: "var(--ink-muted)" }}
                        >
                          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </span>
                      </div>
                    </div>

                    {/* Expanded Inline Config */}
                    {expanded ? (
                      <div
                        className="flex flex-col gap-3 border-t px-3.5 py-3"
                        style={{
                          backgroundColor: "var(--bg-panel)",
                          borderColor: "var(--edge-hairline)",
                        }}
                      >
                        {meta.configurable && stage !== "parallel" && stage !== "approval" ? (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <label
                                htmlFor={`wf-stage-model-${idx}`}
                                className="text-[12px] font-medium"
                                style={{ color: "var(--ink-secondary)" }}
                              >
                                模型
                              </label>
                              <select
                                id={`wf-stage-model-${idx}`}
                                value={currentModel}
                                onChange={(e) => {
                                  const nextModel = e.target.value.trim();
                                  const matched = resolvedModelOptions.find(
                                    (o) => o.model === nextModel,
                                  );
                                  handleUpdateStageModel(stage, {
                                    model: nextModel || undefined,
                                    engine: nextModel ? matched?.engine : undefined,
                                    botId: undefined,
                                  });
                                }}
                                className="h-8 min-w-[200px] max-w-full rounded-[8px] border px-2.5 text-[12px] outline-none"
                                style={{
                                  backgroundColor: "var(--bg-elevated)",
                                  borderColor: "var(--edge-strong)",
                                  color: "var(--ink-primary)",
                                }}
                              >
                                <option value="">随任务动态指定</option>
                                {!hasCurrentInOptions ? (
                                  <option value={currentModel}>
                                    {formatModelLabel(currentModel)}
                                  </option>
                                ) : null}
                                {resolvedModelOptions.map((opt) => (
                                  <option key={opt.model} value={opt.model}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span
                                className="text-[12px] font-medium"
                                style={{ color: "var(--ink-secondary)" }}
                              >
                                思考深度
                              </span>
                              <div
                                role="radiogroup"
                                aria-label={`${meta.label} 思考深度`}
                                className="inline-flex items-center rounded-[8px] border p-0.5"
                                style={{
                                  backgroundColor: "var(--bg-subtle)",
                                  borderColor: "var(--edge-hairline)",
                                }}
                              >
                                {EFFORT_OPTIONS.map((opt) => {
                                  const active = (stageCfg?.reasoningEffort ?? "") === opt.value;
                                  return (
                                    <button
                                      key={opt.value || "default"}
                                      type="button"
                                      role="radio"
                                      aria-checked={active}
                                      onClick={() =>
                                        handleUpdateStageModel(stage, {
                                          reasoningEffort: opt.value || undefined,
                                        })
                                      }
                                      className="h-6 cursor-pointer rounded-[6px] border-0 px-2.5 text-[11px] font-medium transition-colors"
                                      style={{
                                        backgroundColor: active ? "var(--accent)" : "transparent",
                                        color: active
                                          ? "var(--accent-ink)"
                                          : "var(--ink-secondary)",
                                      }}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            <p
                              className="m-0 text-[11px]"
                              style={{ color: "var(--ink-muted)" }}
                            >
                              默认由本机临时工执行，不打扰群内其他成员
                            </p>
                          </>
                        ) : stage === "parallel" ? (
                          <div className="flex flex-col gap-1">
                            <p
                              className="m-0 text-[12px] leading-relaxed"
                              style={{ color: "var(--ink-secondary)" }}
                            >
                              开启后，后续执行阶段将按对话中 AI 拆解的任务切片并行运行，无需预先指定路数。
                            </p>
                            <p
                              className="m-0 text-[11px]"
                              style={{ color: "var(--ink-muted)" }}
                            >
                              默认由本机临时工执行，不打扰群内其他成员
                            </p>
                          </div>
                        ) : (
                          <p
                            className="m-0 text-[12px] leading-relaxed"
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            流程推进到此处时自动暂停，等待任务发起人人工确认后再继续。
                          </p>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
