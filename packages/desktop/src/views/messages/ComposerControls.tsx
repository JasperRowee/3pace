import {
  detectModelFamily,
  getNativeEffortOptions,
  mapWorkflowEffortToNative,
  normalizeDesignFirstMode,
  type AiEngineId,
  type Bot,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
  type DiscussionStyleId,
  type EngineAccountStatus,
  type EngineQuotaReading,
  type Group,
  type GroupRecipientRouting,
  type ModelFamily,
  type RhythmDesignFirst,
  type SkillItem,
  type ThinkingModulePreset,
  type WorkflowExecutionMode,
  type WorkflowTopMode,
} from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import {
  AtSign,
  BrainCircuit,
  Check,
  ChevronDown,
  ChevronLeft,
  GitBranch,
  Hand,
  ListChecks,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  Repeat,
  Scale,
  Sparkles,
  Trash2,
  Users,
  Workflow,
  Zap,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { siClaude } from "simple-icons";
import { desktopApi } from "../../lib/api.ts";
import { BrandLogo } from "../studio/BrandLogo.tsx";
import {
  formatEffortLabel,
  formatModelLabel,
  GROUP_ROUTING_CHANGED_EVENT,
  GROUP_ROUTING_OPTIONS,
  resolveEffectiveGroupRouting,
  writeLocalGroupRouting,
  type QuickModelOption,
} from "./modelHelpers.ts";

const BORDERLESS_CONTROL_CLS =
  "tp-press h-7 px-2 rounded-md border-0 bg-transparent text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-black/15 dark:focus-visible:ring-white/20 inline-flex items-center gap-1 cursor-pointer select-none whitespace-nowrap transition-colors";

/* -------------------------------------------------------------------------- */
/* Slim 7-Dimension Workflow Model & Helpers                                  */
/* -------------------------------------------------------------------------- */

export type SlimWorkMode = "auto" | "solo" | "parallel" | "self_claim" | "blind";
export type SlimDesignFirst = RhythmDesignFirst;
export type SlimTriState = "auto" | "off" | "on";
export type SlimModelTier = "auto" | "flagship" | "sub_flagship" | "mainstream" | "value";
export type SlimEffortLevel = "auto" | "low" | "medium" | "high" | "max";
export type SlimExecution = "auto" | "direct" | "tdd" | "verify_on_edit";
export type SlimVerification = "auto" | "off" | "basic_check" | "full_test";
export type SlimVerifierModelKind = "auto" | "self" | "same_model" | "specific";

export interface SlimWorkflowFields {
  workMode: SlimWorkMode;
  designFirst: SlimDesignFirst;
  specSplit: SlimTriState;
  approvalMode: SlimTriState;
  modelTier: SlimModelTier;
  effortLevel: SlimEffortLevel;
  execution: SlimExecution;
  verification: SlimVerification;
  verifierModel: SlimVerifierModelKind;
  verifierModelId: string;
}

export function designFirstToSpecSplit(mode: SlimDesignFirst): SlimTriState {
  if (mode === "off") return "off";
  if (mode === "self_design" || mode === "align_first") return "on";
  return "auto";
}

const DESIGN_FIRST_OPTIONS: ReadonlyArray<{ value: SlimDesignFirst; label: string; desc: string }> = [
  { value: "auto", label: "自动", desc: "小事直接干，大改自动先设计" },
  { value: "off", label: "直接干", desc: "跳过设计，最快" },
  { value: "self_design", label: "自主想透再干", desc: "先只读输出完整架构与规则，结束后自动唤醒执行" },
  { value: "align_first", label: "先拍板再干", desc: "自动弹出 ≤5 题采访卡对齐关键分歧后执行" },
];

const WORK_MODE_OPTIONS: ReadonlyArray<{ value: SlimWorkMode; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "solo", label: "自己做" },
  { value: "parallel", label: "并行" },
  { value: "self_claim", label: "自领" },
  { value: "blind", label: "盲选" },
];

const TRI_STATE_OPTIONS: ReadonlyArray<{ value: SlimTriState; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "off", label: "关闭" },
  { value: "on", label: "开启" },
];

const MODEL_TIER_OPTIONS: ReadonlyArray<{ value: SlimModelTier; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "flagship", label: "旗舰" },
  { value: "sub_flagship", label: "次旗舰" },
  { value: "mainstream", label: "主力" },
  { value: "value", label: "性价比" },
];

const EFFORT_LEVEL_OPTIONS: ReadonlyArray<{ value: SlimEffortLevel; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "极高" },
];

const EXECUTION_OPTIONS: ReadonlyArray<{ value: SlimExecution; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "direct", label: "直出" },
  { value: "tdd", label: "测试先行" },
  { value: "verify_on_edit", label: "边改边验" },
];

const VERIFICATION_OPTIONS: ReadonlyArray<{ value: SlimVerification; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "off", label: "关闭" },
  { value: "basic_check", label: "基础校验" },
  { value: "full_test", label: "全量测试" },
];

const VERIFIER_MODEL_OPTIONS: ReadonlyArray<{ value: SlimVerifierModelKind; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "self", label: "本人" },
  { value: "same_model", label: "同模型" },
  { value: "specific", label: "指定模型" },
];

function isDispatchWorkMode(mode: SlimWorkMode): boolean {
  return mode === "parallel" || mode === "self_claim" || mode === "blind";
}

export function extractSlimFieldsFromRhythm(r: CoreWorkflowRhythm): SlimWorkflowFields {
  let workMode: SlimWorkMode = "auto";
  if (
    r.workMode === "auto" ||
    r.workMode === "solo" ||
    r.workMode === "parallel" ||
    r.workMode === "self_claim" ||
    r.workMode === "blind"
  ) {
    workMode = r.workMode;
  } else if (r.workMode === "dispatch") {
    if (r.dispatchStrategy === "pool") workMode = "self_claim";
    else if (r.dispatchStrategy === "arena") workMode = "blind";
    else workMode = "parallel";
  }

  let designFirst: SlimDesignFirst = normalizeDesignFirstMode({
    designFirst: r.designFirst,
    specSplit: r.specSplit,
  });
  if (!r.designFirst && !r.specSplit && r.execution === "sdd") {
    designFirst = "self_design";
  }
  if (workMode === "self_claim" && (designFirst === "auto" || designFirst === "off")) {
    designFirst = "self_design";
  }
  const specSplit: SlimTriState = designFirstToSpecSplit(designFirst);

  let approvalMode: SlimTriState = "auto";
  if (r.approvalMode === "auto" || r.approvalMode === "off" || r.approvalMode === "on") {
    approvalMode = r.approvalMode;
  } else if (r.requirePlanApproval === true || r.execution === "confirm_first") {
    approvalMode = "on";
  } else if (r.requirePlanApproval === false) {
    approvalMode = "off";
  }

  let modelTier: SlimModelTier = "auto";
  if (
    r.modelTier === "auto" ||
    r.modelTier === "flagship" ||
    r.modelTier === "sub_flagship" ||
    r.modelTier === "mainstream" ||
    r.modelTier === "value"
  ) {
    modelTier = r.modelTier;
  } else if (r.modelTier === "heavy") {
    modelTier = "flagship";
  } else if (r.modelTier === "balanced") {
    modelTier = "mainstream";
  } else if (r.modelTier === "light") {
    modelTier = "value";
  }

  const rawEffort = r.effortLevel ?? r.defaultEffort;
  const effortLevel: SlimEffortLevel =
    rawEffort === "auto" ||
    rawEffort === "low" ||
    rawEffort === "medium" ||
    rawEffort === "high" ||
    rawEffort === "max"
      ? rawEffort
      : "auto";

  const execution: SlimExecution =
    r.execution === "auto" ||
    r.execution === "direct" ||
    r.execution === "tdd" ||
    r.execution === "verify_on_edit"
      ? r.execution
      : "direct";

  let verification: SlimVerification = "auto";
  if (workMode === "blind") {
    verification = "off";
  } else if (
    r.verification === "auto" ||
    r.verification === "off" ||
    r.verification === "basic_check" ||
    r.verification === "full_test"
  ) {
    verification = r.verification;
  } else if (r.verification === "none") {
    verification = "off";
  } else if (r.verification === "auto_check") {
    verification = "basic_check";
  } else if (r.verification === "independent_review") {
    verification = "full_test";
  }

  let verifierModel: SlimVerifierModelKind = "auto";
  let verifierModelId = "";
  const rawVerifier = r.verifierModel?.trim();
  if (!rawVerifier || rawVerifier === "auto") {
    verifierModel = "auto";
  } else if (rawVerifier === "self") {
    verifierModel = "self";
  } else if (rawVerifier === "same_model") {
    verifierModel = "same_model";
  } else {
    verifierModel = "specific";
    verifierModelId = rawVerifier.startsWith("model:") ? rawVerifier.slice(6) : rawVerifier;
  }

  return {
    workMode,
    designFirst,
    specSplit,
    approvalMode,
    modelTier,
    effortLevel,
    execution,
    verification,
    verifierModel,
    verifierModelId,
  };
}

export function buildSlimWorkflowSummary(slim: SlimWorkflowFields): string {
  const parts: string[] = [];
  const workLabel = WORK_MODE_OPTIONS.find((o) => o.value === slim.workMode)?.label;
  if (slim.workMode !== "auto" && workLabel) parts.push(workLabel);

  const effectiveDesignFirst: SlimDesignFirst =
    slim.workMode === "self_claim" && (slim.designFirst === "auto" || slim.designFirst === "off")
      ? "self_design"
      : slim.designFirst;
  if (effectiveDesignFirst === "self_design") {
    parts.push("自主想透再干");
  } else if (effectiveDesignFirst === "align_first") {
    parts.push("先拍板再干");
  } else if (effectiveDesignFirst === "off") {
    parts.push("直接干");
  }

  if (isDispatchWorkMode(slim.workMode) && slim.modelTier !== "auto") {
    const tierLabel = MODEL_TIER_OPTIONS.find((o) => o.value === slim.modelTier)?.label;
    if (tierLabel) parts.push(`${tierLabel}模型`);
  }

  if (slim.execution !== "auto") {
    const execLabel = EXECUTION_OPTIONS.find((o) => o.value === slim.execution)?.label;
    if (execLabel) parts.push(execLabel);
  }

  if (slim.effortLevel !== "auto") {
    const effortLabel = EFFORT_LEVEL_OPTIONS.find((o) => o.value === slim.effortLevel)?.label;
    if (effortLabel) parts.push(`${effortLabel}思考`);
  }

  if (slim.workMode !== "blind" && slim.verification !== "auto") {
    const verifLabel =
      slim.verification === "off"
        ? "免验收"
        : VERIFICATION_OPTIONS.find((o) => o.value === slim.verification)?.label;
    if (verifLabel) parts.push(verifLabel);
  }

  if (slim.approvalMode === "on") parts.push("执行审批");

  return parts.length > 0 ? parts.join(" · ") : "全自动，按任务智能选择";
}

export function slimFieldsToCoreWorkflowRhythm(
  base: Partial<CoreWorkflowRhythm> & { id: string; name: string },
  slim: SlimWorkflowFields,
): CoreWorkflowRhythm {
  const effectiveDesignFirst: SlimDesignFirst =
    slim.workMode === "self_claim" && (slim.designFirst === "auto" || slim.designFirst === "off")
      ? "self_design"
      : slim.designFirst;
  const effectiveSpecSplit: SlimTriState = designFirstToSpecSplit(effectiveDesignFirst);
  const effectiveVerification: SlimVerification =
    slim.workMode === "blind" ? "off" : slim.verification;
  const effectiveModelTier: SlimModelTier = isDispatchWorkMode(slim.workMode)
    ? slim.modelTier
    : "auto";
  const effectiveVerifierModel: CoreWorkflowRhythm["verifierModel"] =
    slim.workMode === "blind" || effectiveVerification === "off"
      ? "auto"
      : slim.verifierModel === "specific" && slim.verifierModelId.trim()
        ? slim.verifierModelId.trim()
        : slim.verifierModel === "specific"
          ? "auto"
          : slim.verifierModel;

  const dispatchStrategy: CoreWorkflowRhythm["dispatchStrategy"] =
    slim.workMode === "parallel"
      ? "parallel"
      : slim.workMode === "self_claim"
        ? "pool"
        : slim.workMode === "blind"
          ? "arena"
          : "auto";

  const normalizedSlim: SlimWorkflowFields = {
    ...slim,
    designFirst: effectiveDesignFirst,
    specSplit: effectiveSpecSplit,
    verification: effectiveVerification,
    modelTier: effectiveModelTier,
  };

  return {
    ...base,
    id: base.id,
    name: base.name.trim() || "未命名工作流",
    description: buildSlimWorkflowSummary(normalizedSlim),
    workMode: slim.workMode,
    designFirst: effectiveDesignFirst,
    specSplit: effectiveSpecSplit,
    approvalMode: slim.approvalMode,
    dispatchStrategy,
    execution: slim.execution,
    effortLevel: slim.effortLevel,
    defaultEffort: slim.effortLevel,
    modelTier: effectiveModelTier,
    verification: effectiveVerification,
    verifierModel: effectiveVerifierModel,
    requirePlanApproval: slim.approvalMode === "on",
    updatedAt: Date.now(),
  };
}

export function buildGroupPatchForRhythm(rhythm: CoreWorkflowRhythm): Partial<Group> {
  const slim = extractSlimFieldsFromRhythm(rhythm);
  const workflowMode: Group["workflowMode"] =
    slim.workMode === "auto" ? "chat" : (slim.workMode as WorkflowExecutionMode);
  const specEnabled = slim.workMode === "self_claim" ? true : slim.specSplit === "on";
  const requirePlanApproval = slim.approvalMode === "on";
  return {
    activeRhythmId: rhythm.id,
    workflowMode,
    specEnabled,
    requirePlanApproval,
  };
}

export const DEFAULT_CORE_WORKFLOW_RHYTHMS: CoreWorkflowRhythm[] = [
  {
    id: "smart",
    builtIn: true,
    name: "智能",
    description: "全自动，按任务智能选择",
    workMode: "auto",
    designFirst: "auto",
    specSplit: "auto",
    approvalMode: "auto",
    execution: "auto",
    effortLevel: "auto",
    defaultEffort: "auto",
    dispatchStrategy: "auto",
    modelTier: "auto",
    verification: "auto",
    verifierModel: "auto",
  },
  {
    id: "fast-direct",
    builtIn: true,
    name: "轻量直出",
    description: "自己做 · 直接干 · 直出 · 轻度思考 · 免验收",
    workMode: "solo",
    designFirst: "off",
    specSplit: "off",
    approvalMode: "off",
    execution: "direct",
    effortLevel: "low",
    defaultEffort: "low",
    dispatchStrategy: "auto",
    modelTier: "auto",
    verification: "off",
    verifierModel: "auto",
    requirePlanApproval: false,
  },
  {
    id: "daily",
    builtIn: true,
    name: "日常任务",
    description: "自己做 · 测试先行 · 中等思考 · 基础校验",
    workMode: "solo",
    designFirst: "auto",
    specSplit: "auto",
    approvalMode: "off",
    execution: "tdd",
    effortLevel: "medium",
    defaultEffort: "medium",
    dispatchStrategy: "auto",
    modelTier: "auto",
    verification: "basic_check",
    verifierModel: "self",
    requirePlanApproval: false,
  },
  {
    id: "parallel",
    builtIn: true,
    name: "并行任务",
    description: "并行 · 自主想透再干 · 主力模型 · 边改边验",
    workMode: "parallel",
    designFirst: "self_design",
    specSplit: "on",
    approvalMode: "off",
    execution: "verify_on_edit",
    effortLevel: "medium",
    defaultEffort: "medium",
    dispatchStrategy: "parallel",
    modelTier: "mainstream",
    verification: "basic_check",
    verifierModel: "same_model",
    requirePlanApproval: false,
  },
  {
    id: "pool",
    builtIn: true,
    name: "自领任务",
    description: "自领 · 自主想透再干 · 性价比模型 · 基础校验",
    workMode: "self_claim",
    designFirst: "self_design",
    specSplit: "on",
    approvalMode: "off",
    execution: "direct",
    effortLevel: "low",
    defaultEffort: "low",
    dispatchStrategy: "pool",
    modelTier: "value",
    verification: "basic_check",
    verifierModel: "same_model",
    requirePlanApproval: false,
  },
  {
    id: "blind-pk",
    builtIn: true,
    name: "模型竞争",
    description: "盲选 · 主力模型 · 多模型同题对比择优",
    workMode: "blind",
    designFirst: "auto",
    specSplit: "auto",
    approvalMode: "off",
    execution: "direct",
    effortLevel: "medium",
    defaultEffort: "medium",
    dispatchStrategy: "arena",
    modelTier: "mainstream",
    verification: "off",
    verifierModel: "auto",
    requirePlanApproval: false,
  },
];

export function resolveEffectiveRhythms(coreWorkflows?: CoreWorkflowRhythm[]): CoreWorkflowRhythm[] {
  if (coreWorkflows && coreWorkflows.length > 0) return coreWorkflows;
  return DEFAULT_CORE_WORKFLOW_RHYTHMS;
}

function getWorkflowRhythmIcon(rhythm: CoreWorkflowRhythm) {
  switch (rhythm.id) {
    case "smart":
      return Sparkles;
    case "fast-direct":
      return Zap;
    case "daily":
      return ListChecks;
    case "parallel":
      return GitBranch;
    case "pool":
      return Hand;
    case "blind-pk":
      return Scale;
    default: {
      const mode = extractSlimFieldsFromRhythm(rhythm).workMode;
      if (mode === "parallel") return GitBranch;
      if (mode === "self_claim") return Hand;
      if (mode === "blind") return Scale;
      if (mode === "solo") return ListChecks;
      return Workflow;
    }
  }
}

const DISCUSSION_STYLE_OPTIONS: Array<{
  id: DiscussionStyleId;
  label: string;
  shortLabel: string;
  subtitle: string;
}> = [
  {
    id: "free",
    label: "自由讨论",
    shortLabel: "自由讨论",
    subtitle: "只读自由讨论与头脑风暴，不改文件",
  },
  {
    id: "listen_collect",
    label: "倾听收集",
    shortLabel: "倾听收集",
    subtitle: "先倾听并结构化整理你的想法，不急于下结论",
  },
  {
    id: "research_first",
    label: "先调研再聊",
    shortLabel: "先调研",
    subtitle: "先只读查阅代码与文档事实再给结论",
  },
  {
    id: "interview",
    label: "采访式追问",
    shortLabel: "采访追问",
    subtitle: "逐条向你提问澄清边界与决策点",
  },
];

function clampFloatingCoords(
  anchorX: number,
  anchorY: number,
  width: number,
  height: number,
  preferAbove = true,
): { left: number; top: number } {
  if (typeof window === "undefined") return { left: anchorX, top: anchorY };
  const pad = 10;
  const maxLeft = Math.max(pad, window.innerWidth - width - pad);
  const left = Math.min(maxLeft, Math.max(pad, anchorX));
  let top = preferAbove ? anchorY - height - 8 : anchorY + 8;
  if (preferAbove && top < pad) {
    top = Math.min(window.innerHeight - height - pad, anchorY + 32);
  } else if (!preferAbove && top + height > window.innerHeight - pad) {
    top = Math.max(pad, anchorY - height - 8);
  }
  return { left, top: Math.max(pad, top) };
}

const LOOP_ROUND_OPTIONS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: 5, label: "5 轮" },
  { value: 10, label: "10 轮" },
  { value: 20, label: "20 轮" },
  { value: null, label: "不限" },
];

function resolveExtraBrandSlug(model?: string | null, engine?: AiEngineId | string | null): string | null {
  const m = (model ?? "").trim().toLowerCase();
  const e = (engine ?? "").trim().toLowerCase();
  if (e === "grok" || /(grok|\bxai\b)/.test(m)) return "grok";
  if (e === "deepseek" || m.includes("deepseek")) return "deepseek";
  if (e === "kimi" || /(kimi|moonshot)/.test(m)) return "kimi";
  if (e === "qwen" || /(qwen|qwq|tongyi)/.test(m)) return "qwen";
  if (e === "glm" || /(\bglm\b|glm[-_\s.]?\d|chatglm|zhipu)/.test(m)) return "glm";
  return null;
}

export function ModelBrandIcon({
  family,
  model,
  engine,
  size = 12,
  className,
}: {
  family: ModelFamily;
  model?: string | null;
  engine?: AiEngineId | string | null;
  size?: number;
  className?: string;
}) {
  const extraSlug = resolveExtraBrandSlug(model, engine);
  if (extraSlug) {
    return (
      <span
        aria-hidden="true"
        className={cn("inline-flex shrink-0 items-center justify-center", className)}
      >
        <BrandLogo slug={extraSlug} iconSize={size} bare />
      </span>
    );
  }
  return <ModelFamilyIcon family={family} size={size} className={className} />;
}

export function ModelFamilyIcon({
  family,
  size = 12,
  className,
}: {
  family: ModelFamily;
  size?: number;
  className?: string;
}) {
  if (family === "gemini") {
    return (
      <span
        aria-hidden="true"
        className={cn("inline-flex shrink-0 items-center justify-center", className)}
      >
        <BrandLogo slug="gemini" name="Gemini" iconSize={size} bare />
      </span>
    );
  }

  if (family === "claude") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill={`#${siClaude.hex}`}
        aria-hidden="true"
        className={cn("shrink-0", className)}
      >
        <path d={siClaude.path} />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={cn("shrink-0", className ?? "text-[var(--ink-primary)]")}
    >
      <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" />
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/* Live Family Quota & Antigravity-Aware Model Deduplication Helpers          */
/* -------------------------------------------------------------------------- */

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function getEffectiveEngineQuota(eng: EngineAccountStatus): EngineQuotaReading | undefined {
  if (eng.activeAccountId && eng.accounts?.length) {
    const found = eng.accounts.find((a) => a.id === eng.activeAccountId);
    if (found?.quota) return found.quota;
  }
  return eng.quota;
}

interface LiveFamilyQuotaState {
  /** Non-null ONLY when real 5h or 7-day rolling windows are reported by CLI/API */
  windowSummaryText: string | null;
  isWarning: boolean;
  modelQuotas: ReadonlyArray<{ name: string; leftPct: number; resetsAt?: string | null }>;
  antigravityConnected: boolean;
}

export function isEngineConnected(eng: EngineAccountStatus): boolean {
  if (eng.available || eng.apiKeyConfigured) return true;
  if (eng.accounts && eng.accounts.length > 0) {
    const active = eng.activeAccountId
      ? eng.accounts.find((a) => a.id === eng.activeAccountId)
      : undefined;
    if (active && (active.authenticated || active.apiKeyConfigured)) return true;
    if (eng.accounts.some((a) => a.authenticated || a.apiKeyConfigured)) return true;
  }
  return false;
}

export function engineToModelFamily(engine: AiEngineId): ModelFamily {
  if (engine === "claude") return "claude";
  if (engine === "gemini" || engine === "antigravity" || engine === "antigravity-acp") return "gemini";
  return "gpt";
}

export function resolveConnectedFamilies(engines: EngineAccountStatus[]): Set<ModelFamily> {
  const connected = new Set<ModelFamily>();
  for (const eng of engines) {
    if (isEngineConnected(eng)) {
      connected.add(engineToModelFamily(eng.engine));
    }
  }
  return connected;
}

function resolveLiveFamilyQuotaState(
  family: ModelFamily,
  liveEngines: EngineAccountStatus[],
): LiveFamilyQuotaState {
  const priorityOrder: ReadonlyArray<AiEngineId> =
    family === "claude"
      ? ["claude"]
      : family === "gemini"
        ? ["antigravity", "antigravity-acp", "gemini"]
        : ["codex", "openai"];

  const matched = priorityOrder
    .map((id) => liveEngines.find((e) => e.engine === id))
    .filter((e): e is EngineAccountStatus => Boolean(e));

  const antigravityConnected =
    family === "gemini" &&
    matched.some((e) => (e.engine === "antigravity" || e.engine === "antigravity-acp") && isEngineConnected(e));

  const candidates = matched.map((eng) => ({
    eng,
    connected: isEngineConnected(eng),
    quota: getEffectiveEngineQuota(eng),
  }));

  const hasWindowOrModels = (q: EngineQuotaReading | undefined) =>
    Boolean(q && (q.fiveHourAvailable || q.sevenDayAvailable || (q.modelQuotas && q.modelQuotas.length > 0)));

  const best =
    candidates.find((c) => c.connected && hasWindowOrModels(c.quota)) ??
    candidates.find((c) => hasWindowOrModels(c.quota)) ??
    candidates.find((c) => c.connected && c.quota) ??
    candidates[0];

  const q = best?.quota;
  const fiveLeft = q?.fiveHourAvailable
    ? clampPct(q.fiveHourLeftPct ?? 100 - q.fiveHourUsedPct)
    : null;
  const sevenLeft = q?.sevenDayAvailable
    ? clampPct(q.sevenDayLeftPct ?? 100 - q.weeklyUsedPct)
    : null;

  const segments: string[] = [];
  if (fiveLeft !== null) segments.push(`5h 剩余 ${fiveLeft}%`);
  if (sevenLeft !== null) segments.push(`7天 剩余 ${sevenLeft}%`);

  const isWarning =
    (fiveLeft !== null && fiveLeft < 20) ||
    (sevenLeft !== null && sevenLeft < 20) ||
    q?.status === "warning" ||
    q?.status === "rerouted";

  return {
    windowSummaryText: segments.length > 0 ? segments.join(" · ") : null,
    isWarning,
    modelQuotas: q?.modelQuotas ?? [],
    antigravityConnected,
  };
}

function matchPerModelQuotaPct(
  opt: QuickModelOption,
  modelQuotas: ReadonlyArray<{ name: string; leftPct: number }>,
): number | null {
  if (modelQuotas.length === 0) return null;
  const normId = opt.model.toLowerCase().replace(/[\s_-]+/g, "");
  const normLabel = opt.label.toLowerCase().replace(/[\s_-]+/g, "");

  for (const mq of modelQuotas) {
    const normMq = mq.name.toLowerCase().replace(/[\s_-]+/g, "");
    if (!normMq) continue;
    if (normId === normMq || normLabel === normMq || normId.includes(normMq) || normMq.includes(normId)) {
      return clampPct(mq.leftPct);
    }
  }
  return null;
}

export function buildDedupedFamilyModels(
  family: ModelFamily,
  modelOptions: QuickModelOption[],
  liveEngines: EngineAccountStatus[],
  opts?: {
    familyConnected?: boolean;
    preserveBot?: Pick<Bot, "model" | "engine"> | null;
  },
): QuickModelOption[] {
  const antigravityEngine = liveEngines.find((e) => e.engine === "antigravity" && isEngineConnected(e))
    ? ("antigravity" as const)
    : liveEngines.find((e) => e.engine === "antigravity-acp" && isEngineConnected(e))
      ? ("antigravity-acp" as const)
      : null;

  const engineStatusMap = new Map<AiEngineId, EngineAccountStatus>();
  for (const eng of liveEngines) {
    engineStatusMap.set(eng.engine, eng);
  }
  const hasEngineStatus = liveEngines.length > 0;

  const engineRank = (engine: AiEngineId): number => {
    if (family === "gemini") {
      if (engine === "antigravity") return 0;
      if (engine === "antigravity-acp") return 1;
      if (engine === "gemini") return 2;
      return 3;
    }
    if (family === "claude") {
      return engine === "claude" ? 0 : 1;
    }
    if (engine === "codex") return 0;
    if (engine === "openai") return 1;
    return 2;
  };

  const rawFamily = modelOptions
    .filter((opt) => opt.family === family)
    .map((opt) => {
      if (family === "gemini" && antigravityEngine && opt.engine === "gemini") {
        return {
          ...opt,
          engine: antigravityEngine,
          engineLabel: "Antigravity",
          available: true,
        };
      }
      if (hasEngineStatus) {
        const status = engineStatusMap.get(opt.engine);
        return {
          ...opt,
          available: Boolean(status && isEngineConnected(status)),
        };
      }
      return {
        ...opt,
        available: Boolean(opts?.familyConnected && opt.available),
      };
    });

  const sorted = [...rawFamily].sort((a, b) => {
    if (a.available !== b.available) return Number(b.available) - Number(a.available);
    return engineRank(a.engine) - engineRank(b.engine);
  });

  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  const out: QuickModelOption[] = [];

  for (const opt of sorted) {
    const idKey = opt.model.trim().toLowerCase();
    const labelKey = opt.label.trim().toLowerCase();
    if (!idKey || seenIds.has(idKey) || seenLabels.has(labelKey)) continue;
    seenIds.add(idKey);
    seenLabels.add(labelKey);
    out.push(opt);
  }

  const preserveBot = opts?.preserveBot;
  const preserveModelNorm = preserveBot?.model?.trim().toLowerCase() ?? "";
  if (
    preserveBot &&
    preserveModelNorm &&
    detectModelFamily(preserveBot.model, preserveBot.engine) === family &&
    !out.some((m) => m.model.trim().toLowerCase() === preserveModelNorm)
  ) {
    const status = engineStatusMap.get(preserveBot.engine);
    out.unshift({
      key: `${preserveBot.engine}:${preserveBot.model}`,
      engine: preserveBot.engine,
      family,
      model: preserveBot.model,
      label: formatModelLabel(preserveBot.model),
      engineLabel: preserveBot.engine,
      available: Boolean(status && isEngineConnected(status)),
    });
  }

  if (opts?.familyConnected) {
    const connectedOnly = out.filter(
      (m) => m.available || (preserveModelNorm !== "" && m.model.trim().toLowerCase() === preserveModelNorm),
    );
    if (connectedOnly.length > 0) {
      return connectedOnly;
    }
  }

  return out;
}

export interface SimpleModelMenuProps {
  open: boolean;
  anchor: { x: number; y: number } | null;
  preferAbove?: boolean;
  bot: Bot | undefined;
  modelOptions: QuickModelOption[];
  liveEngines: EngineAccountStatus[];
  onUpdateBot: (botId: string, patch: Partial<Bot>) => void | Promise<void>;
  onClose: () => void;
}

export function hasAnyConnectedEngine(
  liveEngines: EngineAccountStatus[],
  modelOptions: QuickModelOption[],
): boolean {
  if (liveEngines.length > 0) {
    return liveEngines.some((eng) => isEngineConnected(eng));
  }
  return modelOptions.some((opt) => opt.available);
}

const FAMILY_TABS: Array<{ id: ModelFamily; label: string }> = [
  { id: "gpt", label: "ChatGPT" },
  { id: "claude", label: "Claude" },
  { id: "gemini", label: "Gemini" },
];

export function SimpleModelMenu({
  open,
  anchor,
  preferAbove = true,
  bot,
  modelOptions,
  liveEngines,
  onUpdateBot,
  onClose,
}: SimpleModelMenuProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [selectedFamily, setSelectedFamily] = useState<ModelFamily>("gpt");
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  const connectedFamilies = useMemo(() => resolveConnectedFamilies(liveEngines), [liveEngines]);
  const noEnginesConnected = useMemo(
    () => !hasAnyConnectedEngine(liveEngines, modelOptions),
    [liveEngines, modelOptions],
  );
  const botFamily = useMemo<ModelFamily | null>(
    () => (bot ? detectModelFamily(bot.model, bot.engine) : null),
    [bot?.model, bot?.engine],
  );

  const visibleTabs = useMemo(() => {
    if (noEnginesConnected) {
      return [];
    }
    return FAMILY_TABS.filter((tab) => connectedFamilies.has(tab.id) || tab.id === botFamily).map(
      (tab) => ({
        ...tab,
        connected: connectedFamilies.has(tab.id),
      }),
    );
  }, [noEnginesConnected, connectedFamilies, botFamily]);

  useEffect(() => {
    if (open && bot) {
      setSelectedFamily(detectModelFamily(bot.model, bot.engine));
    }
  }, [open, bot?.id, bot?.model, bot?.engine]);

  useEffect(() => {
    if (visibleTabs.length > 0 && !visibleTabs.some((t) => t.id === selectedFamily)) {
      setSelectedFamily(visibleTabs[0]!.id);
    }
  }, [visibleTabs, selectedFamily]);

  const effectiveFamily: ModelFamily = visibleTabs.some((t) => t.id === selectedFamily)
    ? selectedFamily
    : (visibleTabs[0]?.id ?? selectedFamily);

  const activeFamilyConnected = connectedFamilies.has(effectiveFamily);

  const familyModels = useMemo(
    () =>
      buildDedupedFamilyModels(effectiveFamily, modelOptions, liveEngines, {
        familyConnected: activeFamilyConnected,
        preserveBot: bot,
      }),
    [effectiveFamily, modelOptions, liveEngines, activeFamilyConnected, bot?.model, bot?.engine],
  );

  const quotaState = useMemo(
    () => resolveLiveFamilyQuotaState(effectiveFamily, liveEngines),
    [effectiveFamily, liveEngines],
  );

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const el = panelRef.current;
    const w = el?.offsetWidth ?? 348;
    const h = el?.offsetHeight ?? 256;
    const next = clampFloatingCoords(anchor.x, anchor.y, w, h, preferAbove);
    setCoords((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
  }, [
    open,
    anchor?.x,
    anchor?.y,
    preferAbove,
    effectiveFamily,
    visibleTabs.length,
    noEnginesConnected,
    familyModels.length,
    quotaState.windowSummaryText,
  ]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (panelRef.current?.contains(e.target as Node | null)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onClose);
    };
  }, [open, onClose]);

  if (!open || !bot || !anchor || typeof document === "undefined") return null;

  const nativeEffortOptions = getNativeEffortOptions(bot.engine, bot.model);
  const currentEffort =
    mapWorkflowEffortToNative(bot.effortLevel, bot.engine, bot.model) ??
    nativeEffortOptions[Math.floor((nativeEffortOptions.length - 1) / 2)]?.value;
  const showTabBar = visibleTabs.length > 1;

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`${bot.name} 模型与思考强度`}
      onContextMenu={(e) => e.preventDefault()}
      className="flex w-[348px] flex-col gap-1.5 overflow-hidden rounded-[14px] border border-[#EBECEF] bg-white p-2 select-none [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-elevated)]"
      style={{
        position: "fixed",
        left: coords.left,
        top: coords.top,
        zIndex: 9600,
        boxShadow: "var(--shadow-popover)",
      }}
    >
      {noEnginesConnected ? (
        <button
          type="button"
          onClick={() => {
            onClose();
            window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }));
          }}
          className="tp-press flex w-full flex-col items-center justify-center gap-1 rounded-[10px] border px-3 py-4 text-center cursor-pointer outline-none transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            background: "var(--bg-subtle)",
            borderColor: "var(--edge-hairline)",
          }}
        >
          <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">未绑定模型</span>
          <span className="text-[11px] font-normal text-[var(--ink-tertiary)]">
            尚未连接任何模型账号 · 点击前往设置绑定
          </span>
        </button>
      ) : (
        <>
          {/* Dynamic brand header bar — hidden when only 1 family is connected */}
          {showTabBar ? (
            <div
              className={cn(
                "grid gap-0.5 border-b border-[#EBECEF] px-0.5 [.dark_&]:border-[var(--edge-hairline)]",
                visibleTabs.length === 2 ? "grid-cols-2" : "grid-cols-3",
              )}
            >
              {visibleTabs.map((tab) => {
                const active = effectiveFamily === tab.id;
                const showDisconnectedTag = !tab.connected;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSelectedFamily(tab.id)}
                    className={cn(
                      "inline-flex h-8 items-center justify-center gap-1.5 border-0 border-b-2 bg-transparent px-2 text-[12px] whitespace-nowrap cursor-pointer outline-none focus:outline-none transition-colors -mb-[1px]",
                      active
                        ? "border-[#111315] font-medium text-[#111315] [.dark_&]:border-[var(--ink-primary)] [.dark_&]:text-[var(--ink-primary)]"
                        : "border-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    <ModelFamilyIcon family={tab.id} size={12} />
                    <span className="whitespace-nowrap">{tab.label}</span>
                    {showDisconnectedTag ? (
                      <span
                        className="shrink-0 rounded-full border border-[#EBECEF] px-1 text-[9.5px] leading-[1.35] font-normal text-[var(--ink-muted)] [.dark_&]:border-[var(--edge-hairline)]"
                      >
                        未连
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}

          {!activeFamilyConnected ? (
            <div className="px-2 py-1 text-[11px] text-[var(--ink-tertiary)]">
              当前所选模型所属引擎本机未连接
            </div>
          ) : null}

          {/* Optional subtle 1-line quota strip ONLY when real live window exists */}
          {activeFamilyConnected && quotaState.windowSummaryText ? (
            <div
              className="flex items-center justify-between rounded-[8px] border px-2.5 py-1 text-[11px]"
              style={{
                background: quotaState.isWarning
                  ? "color-mix(in srgb, var(--status-warning) 10%, transparent)"
                  : "transparent",
                borderColor: quotaState.isWarning
                  ? "color-mix(in srgb, var(--status-warning) 28%, transparent)"
                  : "var(--edge-hairline)",
                color: quotaState.isWarning ? "var(--status-warning)" : "var(--ink-tertiary)",
              }}
            >
              <span>实时额度</span>
              <span className="tp-tabular font-medium">{quotaState.windowSummaryText}</span>
            </div>
          ) : activeFamilyConnected && effectiveFamily === "gemini" && quotaState.antigravityConnected ? (
            <div className="flex items-center gap-1.5 px-2 py-0.5 text-[11px] text-[var(--ink-tertiary)]">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: "var(--status-online)" }}
              />
              <span>Gemini · Antigravity 已连接</span>
            </div>
          ) : null}

          {/* Clean 34px deduplicated model rows */}
          <div className="flex max-h-[204px] flex-col gap-0.5 overflow-y-auto py-0.5">
            {familyModels.map((opt) => {
              const isSelected = bot.model.toLowerCase() === opt.model.toLowerCase();
              const modelLeftPct = activeFamilyConnected
                ? matchPerModelQuotaPct(opt, quotaState.modelQuotas)
                : null;

              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    void onUpdateBot(bot.id, { engine: opt.engine, model: opt.model });
                    onClose();
                  }}
                  className={cn(
                    "flex min-h-[34px] w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-1.5 text-left text-[13px] cursor-pointer outline-none focus:outline-none transition-colors",
                    isSelected
                      ? "bg-[#F5F6F8] font-medium text-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-raised)]"
                      : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ModelFamilyIcon family={opt.family} size={13} />
                    <span className="truncate">{opt.label}</span>
                  </span>

                  <span className="flex shrink-0 items-center gap-1.5">
                    {modelLeftPct !== null ? (
                      <span
                        className="tp-tabular text-[11px]"
                        style={{
                          color: modelLeftPct < 20 ? "var(--status-warning)" : "var(--ink-tertiary)",
                        }}
                      >
                        {modelLeftPct}%
                      </span>
                    ) : !opt.available ? (
                      <span className="text-[11px] text-[var(--ink-muted)]">未连接</span>
                    ) : null}
                    <span className="inline-flex w-3.5 items-center justify-center">
                      {isSelected ? <Check size={13.5} strokeWidth={2.3} /> : null}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Footer Row: Model-Native Thinking Effort Segmented Control (hidden when model has no effort knob) */}
          {nativeEffortOptions.length > 0 ? (
            <div
              className="flex items-center justify-between gap-2 border-t border-[#EBECEF] px-1 pt-2 [.dark_&]:border-[var(--edge-hairline)]"
            >
              <span className="text-[11.5px] text-[var(--ink-tertiary)]">思考强度</span>
              <div className="inline-flex items-center gap-0.5 rounded-[8px] border border-[#EBECEF] bg-white p-0.5 [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-canvas)]">
                {nativeEffortOptions.map((item) => {
                  const active = currentEffort === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => void onUpdateBot(bot.id, { effortLevel: item.value })}
                      className={cn(
                        "h-6 rounded-[6px] border-0 px-2 text-[11px] cursor-pointer outline-none focus:outline-none transition-colors",
                        active
                          ? "bg-[#111315] font-medium text-white [.dark_&]:bg-[var(--accent)] [.dark_&]:text-[var(--accent-ink)]"
                          : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>,
    document.body,
  );
}

/* -------------------------------------------------------------------------- */
/* Floating Popover Shell                                                     */
/* -------------------------------------------------------------------------- */

function FloatingPopoverShell({
  open,
  anchor,
  width,
  onClose,
  ariaLabel,
  children,
}: {
  open: boolean;
  anchor: { x: number; y: number } | null;
  width: number;
  onClose: () => void;
  ariaLabel: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const el = ref.current;
    const updatePosition = () => {
      const h = el?.offsetHeight ?? 260;
      const next = clampFloatingCoords(anchor.x, anchor.y, width, h, true);
      setCoords((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
    };
    updatePosition();

    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => updatePosition());
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, anchor?.x, anchor?.y, width]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node | null)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onClose);
    };
  }, [open, onClose]);

  if (!open || !anchor || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={ariaLabel}
      style={{
        position: "fixed",
        left: coords.left,
        top: coords.top,
        width,
        zIndex: 9600,
        background: "var(--bg-elevated)",
        color: "var(--ink-primary)",
        border: "0.5px solid var(--edge-strong)",
        borderRadius: 14,
        boxShadow: "var(--shadow-popover)",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

/* -------------------------------------------------------------------------- */
/* Segmented Row Helper for Slim 7-Dimension Workflow Editor                  */
/* -------------------------------------------------------------------------- */

function WorkflowSegmentedRow<T extends string>({
  label,
  hint,
  options,
  value,
  lockedValue,
  onChange,
}: {
  label: string;
  hint?: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  lockedValue?: T;
  onChange: (next: T) => void;
}) {
  const effectiveValue = lockedValue ?? value;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-[11px] font-medium text-[var(--ink-secondary)]">{label}</span>
        {hint ? (
          <span className="text-[10px] text-[var(--ink-muted)]">{hint}</span>
        ) : null}
      </div>
      <div
        role="group"
        aria-label={label}
        className="grid gap-0.5 rounded-[8px] p-0.5"
        style={{
          gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {options.map((opt) => {
          const active = effectiveValue === opt.value;
          const disabled = lockedValue !== undefined && opt.value !== lockedValue;
          return (
            <button
              key={opt.value}
              type="button"
              disabled={disabled}
              onClick={() => {
                if (!disabled) onChange(opt.value);
              }}
              className={cn(
                "h-6 truncate rounded-[6px] border-0 px-1 text-[11px] outline-none focus:outline-none transition-colors",
                disabled
                  ? "cursor-not-allowed bg-transparent text-[var(--ink-muted)] opacity-45"
                  : active
                    ? "cursor-pointer bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                    : "cursor-pointer bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface WorkflowEditorDraft {
  mode: "create" | "edit";
  id: string;
  builtIn: boolean;
  name: string;
  slim: SlimWorkflowFields;
}

const DEFAULT_NEW_SLIM_FIELDS: SlimWorkflowFields = {
  workMode: "auto",
  designFirst: "auto",
  specSplit: "auto",
  approvalMode: "auto",
  modelTier: "auto",
  effortLevel: "auto",
  execution: "auto",
  verification: "auto",
  verifierModel: "auto",
  verifierModelId: "",
};

export function GroupRoutingSegmentedControl({
  group,
  compact = false,
}: {
  group: Group;
  compact?: boolean;
}) {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const onChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ groupId?: string }>).detail;
      if (!detail?.groupId || detail.groupId === group.id) {
        setTick((t) => t + 1);
      }
    };
    window.addEventListener(GROUP_ROUTING_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(GROUP_ROUTING_CHANGED_EVENT, onChanged);
  }, [group.id]);

  const effectiveRouting = useMemo(() => {
    void tick;
    return resolveEffectiveGroupRouting(group);
  }, [group, tick]);

  return (
    <div className="flex flex-col gap-1">
      <div
        role="radiogroup"
        aria-label="群内路由模式"
        className="grid grid-cols-3 gap-0.5 rounded-[8px] p-0.5"
        style={{
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {GROUP_ROUTING_OPTIONS.map((opt) => {
          const active = effectiveRouting === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              title={opt.subtitle}
              onClick={() => {
                writeLocalGroupRouting(group.id, opt.id);
                setTick((t) => t + 1);
              }}
              className={cn(
                "cursor-pointer truncate rounded-[6px] border-0 px-2 outline-none transition-colors",
                compact ? "h-[24px] text-[11px]" : "h-[26px] text-[11.5px]",
                active
                  ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                  : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
      <span className="text-[10.5px] leading-[1.4] text-[var(--ink-muted)]">
        {effectiveRouting === "mention_only"
          ? "不 @ 就不发给 AI，人跟人放心聊（仅本机生效）"
          : effectiveRouting === "auto"
            ? "回车自动按话题匹配最合适的空闲 AI（仅本机生效）"
            : effectiveRouting.startsWith("model:")
              ? `当前已指定模型 ${formatModelLabel(effectiveRouting.slice(6))} 直发（仅本机生效）`
              : "按 @成员 或群默认主理成员响应（仅本机生效）"}
      </span>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* ComposerControls                                                           */
/* -------------------------------------------------------------------------- */

export interface ComposerControlsProps {
  group: Group | undefined;
  dmBot: Bot | undefined;
  memberBots: Bot[];
  modelOptions: QuickModelOption[];
  liveEngines: EngineAccountStatus[];
  skills?: SkillItem[];
  coreWorkflows?: CoreWorkflowRhythm[];
  armedRhythmId?: string | null;
  loopEnabled?: boolean;
  loopMaxRounds?: number | null;
  workflowTopMode?: WorkflowTopMode;
  discussion: DiscussionChannelState;
  thinkingPresets?: ThinkingModulePreset[];
  activeThinkingPreset: ThinkingModulePreset | undefined;
  onChangeWorkflowTopMode?: (next: WorkflowTopMode) => void;
  onChangeArmedRhythm?: (rhythmId: string | null, rhythm?: CoreWorkflowRhythm) => void;
  onChangeLoop?: (next: { loopEnabled: boolean; loopMaxRounds: number | null }) => void;
  onChangeDiscussion: (next: DiscussionChannelState) => void;
  onUpdateBot: (botId: string, patch: Partial<Bot>) => Promise<void>;
  onUpdateGroup: (groupId: string, patch: Partial<Group>) => Promise<void>;
  onSelectThinkingPreset: (presetId: string | null) => Promise<void>;
  onInsertText?: (text: string) => void;
  onRefreshSnapshot?: () => Promise<void>;
  onOpenWorkflowPanel?: () => void;
}

interface GroupedRoomModel {
  normKey: string;
  modelId: string;
  engine: AiEngineId;
  label: string;
  family: ModelFamily;
  bots: Bot[];
  idleCount: number;
}

export function ComposerControls({
  group,
  dmBot,
  memberBots,
  modelOptions,
  liveEngines,
  coreWorkflows,
  armedRhythmId,
  loopEnabled = false,
  loopMaxRounds = 10,
  workflowTopMode,
  discussion,
  thinkingPresets = [],
  activeThinkingPreset,
  onChangeWorkflowTopMode,
  onChangeArmedRhythm,
  onChangeLoop,
  onChangeDiscussion,
  onUpdateBot,
  onUpdateGroup,
  onSelectThinkingPreset,
  onRefreshSnapshot,
  onOpenWorkflowPanel,
}: ComposerControlsProps) {
  const [dmModelAnchor, setDmModelAnchor] = useState<{ x: number; y: number } | null>(null);
  const [routingAnchor, setRoutingAnchor] = useState<{ x: number; y: number } | null>(null);
  const [workflowAnchor, setWorkflowAnchor] = useState<{ x: number; y: number } | null>(null);
  const [thinkingAnchor, setThinkingAnchor] = useState<{ x: number; y: number } | null>(null);
  const [routingTick, setRoutingTick] = useState(0);

  // Inline workflow preset editor state & optimistic list cache
  const [editingDraft, setEditingDraft] = useState<WorkflowEditorDraft | null>(null);
  const [savingWorkflow, setSavingWorkflow] = useState(false);
  const [optimisticRhythms, setOptimisticRhythms] = useState<CoreWorkflowRhythm[] | null>(null);

  // Local fallback state when in DM (no group object)
  const [dmRhythmId, setDmRhythmId] = useState<string | null>(null);

  useEffect(() => {
    const onRoutingChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ groupId?: string }>).detail;
      if (!group || !detail?.groupId || detail.groupId === group.id) {
        setRoutingTick((t) => t + 1);
      }
    };
    window.addEventListener(GROUP_ROUTING_CHANGED_EVENT, onRoutingChanged);
    return () => window.removeEventListener(GROUP_ROUTING_CHANGED_EVENT, onRoutingChanged);
  }, [group?.id]);

  useEffect(() => {
    setOptimisticRhythms(null);
  }, [coreWorkflows]);

  const effectiveRhythms = useMemo(
    () => optimisticRhythms ?? resolveEffectiveRhythms(coreWorkflows),
    [optimisticRhythms, coreWorkflows],
  );

  const builtInRhythms = useMemo(
    () => effectiveRhythms.filter((r) => r.builtIn !== false),
    [effectiveRhythms],
  );
  const customRhythms = useMemo(
    () => effectiveRhythms.filter((r) => r.builtIn === false),
    [effectiveRhythms],
  );

  const activeRhythm = useMemo<CoreWorkflowRhythm>(() => {
    const candidateId = armedRhythmId ?? group?.activeRhythmId ?? dmRhythmId;
    if (candidateId) {
      const exact = effectiveRhythms.find((r) => r.id === candidateId);
      if (exact) return exact;
    }
    if (
      group?.workflowMode === "solo" ||
      group?.workflowMode === "parallel" ||
      group?.workflowMode === "self_claim" ||
      group?.workflowMode === "blind"
    ) {
      const byMode = effectiveRhythms.find(
        (r) => extractSlimFieldsFromRhythm(r).workMode === group.workflowMode,
      );
      if (byMode) return byMode;
    }
    return (
      effectiveRhythms.find((r) => r.id === "smart") ??
      effectiveRhythms[0] ??
      DEFAULT_CORE_WORKFLOW_RHYTHMS[0]!
    );
  }, [armedRhythmId, group?.activeRhythmId, group?.workflowMode, dmRhythmId, effectiveRhythms]);

  const verifierModelOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ model: string; label: string }> = [];
    for (const opt of modelOptions) {
      const id = opt.model.trim();
      const norm = id.toLowerCase();
      if (!id || seen.has(norm)) continue;
      seen.add(norm);
      out.push({ model: id, label: opt.label });
    }
    return out;
  }, [modelOptions]);

  const dmModelLabel = useMemo(() => {
    if (!dmBot) return "";
    const matched = modelOptions.find((o) => o.model.toLowerCase() === dmBot.model.toLowerCase());
    return matched ? matched.label : formatModelLabel(dmBot.model);
  }, [dmBot, modelOptions]);

  // Group member models grouped by normalized bot.model
  const groupedRoomModels = useMemo<GroupedRoomModel[]>(() => {
    const map = new Map<string, GroupedRoomModel>();
    for (const bot of memberBots) {
      const raw = bot.model.trim();
      const normKey = raw.toLowerCase();
      if (!normKey) continue;
      const isIdle = !bot.busy && bot.turnPhase !== "thinking" && bot.turnPhase !== "starting";
      const existing = map.get(normKey);
      if (existing) {
        existing.bots.push(bot);
        if (isIdle) existing.idleCount += 1;
      } else {
        const optMatch = modelOptions.find((o) => o.model.toLowerCase() === normKey);
        map.set(normKey, {
          normKey,
          modelId: raw,
          engine: bot.engine,
          label: optMatch ? optMatch.label : formatModelLabel(raw),
          family: detectModelFamily(raw, bot.engine),
          bots: [bot],
          idleCount: isIdle ? 1 : 0,
        });
      }
    }
    return [...map.values()];
  }, [memberBots, modelOptions]);

  const currentRouting: GroupRecipientRouting = useMemo(() => {
    void routingTick;
    return resolveEffectiveGroupRouting(group);
  }, [group, routingTick]);

  const handleSelectGroupRouting = (nextRouting: GroupRecipientRouting) => {
    if (!group) return;
    writeLocalGroupRouting(group.id, nextRouting);
    setRoutingTick((t) => t + 1);
    setRoutingAnchor(null);
  };

  const effectiveTopMode: WorkflowTopMode = useMemo(() => {
    if (workflowTopMode === "none" || workflowTopMode === "discuss" || workflowTopMode === "execute") {
      return workflowTopMode;
    }
    if (group?.workflowTopMode === "none" || group?.workflowTopMode === "discuss" || group?.workflowTopMode === "execute") {
      return group.workflowTopMode;
    }
    if (discussion.enabled) return "discuss";
    return "none";
  }, [workflowTopMode, group?.workflowTopMode, discussion.enabled]);

  const effectiveDiscussionStyle: DiscussionStyleId = useMemo(() => {
    const matched = DISCUSSION_STYLE_OPTIONS.find((s) => s.id === discussion.style);
    return matched ? matched.id : "free";
  }, [discussion.style]);

  const handleSwitchMode = (mode: WorkflowTopMode) => {
    onChangeWorkflowTopMode?.(mode);
    if (mode === "discuss") {
      onChangeDiscussion({
        ...discussion,
        enabled: true,
        style: effectiveDiscussionStyle,
      });
    } else {
      onChangeDiscussion({
        ...discussion,
        enabled: false,
        style: effectiveDiscussionStyle,
      });
    }
  };

  const handleSelectDiscussionStyle = (style: DiscussionStyleId) => {
    onChangeWorkflowTopMode?.("discuss");
    onChangeDiscussion({
      ...discussion,
      enabled: true,
      style,
    });
  };

  const selectedModelRoutingMeta = useMemo(() => {
    if (!currentRouting.startsWith("model:")) return null;
    const slug = currentRouting.slice(6).trim();
    const norm = slug.toLowerCase();
    const inRoom = groupedRoomModels.find((m) => m.normKey === norm);
    if (inRoom) {
      return { family: inRoom.family, modelId: inRoom.modelId, engine: inRoom.engine, label: inRoom.label };
    }
    const inOpts = modelOptions.find((o) => o.model.toLowerCase() === norm);
    return {
      family: inOpts ? inOpts.family : detectModelFamily(slug, null),
      modelId: inOpts ? inOpts.model : slug,
      engine: inOpts?.engine ?? null,
      label: inOpts ? inOpts.label : formatModelLabel(slug),
    };
  }, [currentRouting, groupedRoomModels, modelOptions]);

  const discussionStyleShortLabel = useMemo(() => {
    const found = DISCUSSION_STYLE_OPTIONS.find((s) => s.id === effectiveDiscussionStyle);
    return found ? found.shortLabel : "自由讨论";
  }, [effectiveDiscussionStyle]);

  const visibleThinkingPresets = useMemo(
    () => thinkingPresets.filter((p) => p.id !== "preset_none"),
    [thinkingPresets],
  );
  const effectiveThinkingPreset = useMemo(
    () =>
      activeThinkingPreset && activeThinkingPreset.id !== "preset_none"
        ? activeThinkingPreset
        : null,
    [activeThinkingPreset],
  );

  const closeWorkflowPopover = () => {
    setWorkflowAnchor(null);
    setEditingDraft(null);
  };

  const handleSelectRhythm = (rhythm: CoreWorkflowRhythm, closeAfter = true) => {
    setDmRhythmId(rhythm.id);
    onChangeWorkflowTopMode?.("execute");
    if (onChangeArmedRhythm) {
      onChangeArmedRhythm(rhythm.id, rhythm);
    } else if (group) {
      void onUpdateGroup(group.id, { ...buildGroupPatchForRhythm(rhythm), workflowTopMode: "execute" });
    }
    if (closeAfter) {
      closeWorkflowPopover();
    }
  };

  const handleOpenEditRhythm = (rhythm: CoreWorkflowRhythm) => {
    setEditingDraft({
      mode: "edit",
      id: rhythm.id,
      builtIn: rhythm.builtIn !== false,
      name: rhythm.name,
      slim: extractSlimFieldsFromRhythm(rhythm),
    });
  };

  const handleOpenCreateRhythm = () => {
    setEditingDraft({
      mode: "create",
      id: "",
      builtIn: false,
      name: "",
      slim: { ...DEFAULT_NEW_SLIM_FIELDS },
    });
  };

  const handleSaveWorkflowDraft = async () => {
    if (!editingDraft || savingWorkflow) return;
    setSavingWorkflow(true);
    try {
      const targetId =
        editingDraft.mode === "edit" && editingDraft.id
          ? editingDraft.id
          : `wf-custom-${Date.now().toString(36)}`;
      const existing =
        editingDraft.mode === "edit"
          ? effectiveRhythms.find((r) => r.id === targetId)
          : undefined;
      const saved = slimFieldsToCoreWorkflowRhythm(
        {
          ...(existing ?? {}),
          id: targetId,
          builtIn: editingDraft.builtIn,
          name: editingDraft.name.trim() || "未命名工作流",
        },
        editingDraft.slim,
      );
      const nextList =
        editingDraft.mode === "edit"
          ? effectiveRhythms.map((r) => (r.id === targetId ? saved : r))
          : [...effectiveRhythms, saved];

      setOptimisticRhythms(nextList);
      const ok = await desktopApi.saveCoreWorkflows(nextList);
      if (!ok) {
        setOptimisticRhythms(null);
        return;
      }
      if (editingDraft.mode === "create" || activeRhythm.id === saved.id) {
        handleSelectRhythm(saved, false);
      }
      setEditingDraft(null);
      await onRefreshSnapshot?.();
    } catch {
      setOptimisticRhythms(null);
    } finally {
      setSavingWorkflow(false);
    }
  };

  const handleDeleteWorkflowDraft = async () => {
    if (!editingDraft || editingDraft.builtIn || savingWorkflow) return;
    setSavingWorkflow(true);
    try {
      const nextList = effectiveRhythms.filter((r) => r.id !== editingDraft.id);
      const fallbackList = nextList.length > 0 ? nextList : DEFAULT_CORE_WORKFLOW_RHYTHMS;
      setOptimisticRhythms(fallbackList);
      const ok = await desktopApi.saveCoreWorkflows(fallbackList);
      if (!ok) {
        setOptimisticRhythms(null);
        return;
      }
      if (activeRhythm.id === editingDraft.id && fallbackList[0]) {
        handleSelectRhythm(fallbackList[0], false);
      }
      setEditingDraft(null);
      await onRefreshSnapshot?.();
    } catch {
      setOptimisticRhythms(null);
    } finally {
      setSavingWorkflow(false);
    }
  };

  if (!group && !dmBot) return null;

  const activeRhythmSubtitle =
    activeRhythm.description?.trim() ||
    buildSlimWorkflowSummary(extractSlimFieldsFromRhythm(activeRhythm));

  const ActiveRhythmIcon = getWorkflowRhythmIcon(activeRhythm);

  const renderPresetRow = (rhythm: CoreWorkflowRhythm) => {
    const selected = activeRhythm.id === rhythm.id;
    const RhythmIcon = getWorkflowRhythmIcon(rhythm);
    const subtitle =
      rhythm.description?.trim() || buildSlimWorkflowSummary(extractSlimFieldsFromRhythm(rhythm));
    return (
      <div
        key={rhythm.id}
        className={cn(
          "group flex w-full items-center gap-1 rounded-[9px] transition-colors",
          selected ? "bg-[var(--bg-raised)]" : "bg-transparent hover:bg-[var(--bg-hover)]",
        )}
      >
        <button
          type="button"
          onClick={() => handleSelectRhythm(rhythm, true)}
          className="flex min-w-0 flex-1 items-center justify-between gap-2 border-0 bg-transparent py-1.5 pr-1 pl-2 text-left cursor-pointer outline-none focus:outline-none"
        >
          <span className="flex min-w-0 flex-1 items-start gap-2">
            <RhythmIcon
              size={13}
              strokeWidth={1.9}
              className="mt-0.5 shrink-0 text-[var(--ink-secondary)]"
            />
            <div className="min-w-0 flex-1">
              <div
                className={cn(
                  "truncate text-[12.5px] text-[var(--ink-primary)]",
                  selected && "font-medium",
                )}
              >
                {rhythm.name}
              </div>
              <div className="truncate text-[11px] text-[var(--ink-tertiary)]">{subtitle}</div>
            </div>
          </span>
          <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
            {selected ? <Check size={13} strokeWidth={2.25} /> : null}
          </span>
        </button>
        <button
          type="button"
          aria-label={`编辑 ${rhythm.name}`}
          title={`编辑 ${rhythm.name}`}
          onClick={(e) => {
            e.stopPropagation();
            handleOpenEditRhythm(rhythm);
          }}
          className="mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] border-0 bg-transparent p-0 text-[var(--ink-tertiary)] opacity-0 transition-opacity hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer outline-none"
        >
          <Pencil size={11.5} />
        </button>
      </div>
    );
  };

  const renderSharedControls = () => (
    <>
      {/* 2. Unified 3-State Mode & Workflow Pill: 无 | 只读 | 可写 */}
      <button
        type="button"
        title={
          effectiveTopMode === "none"
            ? "当前为默认零束缚（无工作流提示词注入，满血缓存）"
            : effectiveTopMode === "discuss"
              ? `只读模式：${discussionStyleShortLabel}（讨论/调研/审阅，不动手但如实汇报能力）`
              : `可写模式：${activeRhythm.name}${loopEnabled ? ` · 持续循环（${loopMaxRounds === null ? "不限轮次" : `最多 ${loopMaxRounds} 轮`}）` : ""}${activeRhythmSubtitle ? ` — ${activeRhythmSubtitle}` : ""}`
        }
        className={cn(
          BORDERLESS_CONTROL_CLS,
          effectiveTopMode !== "none" && "font-medium text-[var(--ink-primary)]",
        )}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setEditingDraft(null);
          setWorkflowAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
        }}
      >
        {effectiveTopMode === "none" ? (
          <>
            <Workflow size={12.5} strokeWidth={1.8} className="shrink-0 opacity-75" />
            <span className="max-w-[120px] truncate">无</span>
          </>
        ) : effectiveTopMode === "discuss" ? (
          <>
            <MessageSquare size={12.5} strokeWidth={1.9} className="shrink-0" />
            <span className="max-w-[156px] truncate">只读 · {discussionStyleShortLabel}</span>
          </>
        ) : (
          <>
            {loopEnabled ? (
              <Repeat size={12.5} strokeWidth={1.95} className="shrink-0" />
            ) : (
              <ActiveRhythmIcon size={12.5} strokeWidth={1.9} className="shrink-0" />
            )}
            <span className="max-w-[156px] truncate">
              {loopEnabled ? `可写 · ${activeRhythm.name} · 循环` : `可写 · ${activeRhythm.name}`}
            </span>
          </>
        )}
        <ChevronDown size={11} className="opacity-65" />
      </button>

      {/* 3. 思考模块 (Frameless plain-text + icon + ChevronDown, NO extra pill or ×) */}
      <button
        type="button"
        title={
          effectiveThinkingPreset
            ? `当前思考模块：${effectiveThinkingPreset.name}（单项技能请在输入框输入 / 调用）`
            : "选择思考模块预设（单项技能请在输入框输入 / 调用）"
        }
        className={cn(
          BORDERLESS_CONTROL_CLS,
          effectiveThinkingPreset && "font-medium text-[var(--ink-primary)]",
        )}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setThinkingAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
        }}
      >
        <BrainCircuit size={13} strokeWidth={1.85} className="shrink-0" />
        <span className="max-w-[124px] truncate">
          {effectiveThinkingPreset ? effectiveThinkingPreset.name : "思考模块"}
        </span>
        <ChevronDown size={11} className="opacity-65" />
      </button>

      {/* Popover: Unified 讨论 / 执行 Mode & Workflow Panel */}
      <FloatingPopoverShell
        open={Boolean(workflowAnchor)}
        anchor={workflowAnchor}
        width={editingDraft ? 344 : 304}
        ariaLabel="讨论与执行模式配置"
        onClose={closeWorkflowPopover}
      >
        {editingDraft ? (
          <div className="flex max-h-[min(78vh,520px)] flex-col overflow-hidden">
            {/* Editor Header */}
            <div
              className="flex items-center justify-between gap-2 px-2.5 py-2"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <button
                type="button"
                onClick={() => setEditingDraft(null)}
                className="inline-flex items-center gap-1 rounded-[7px] border-0 bg-transparent px-1 py-0.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer outline-none"
              >
                <ChevronLeft size={13} />
                <span>{editingDraft.mode === "create" ? "新建工作流" : "编辑工作流"}</span>
              </button>
              {editingDraft.mode === "edit" && !editingDraft.builtIn ? (
                <button
                  type="button"
                  disabled={savingWorkflow}
                  onClick={() => void handleDeleteWorkflowDraft()}
                  title="删除自定义工作流"
                  className="inline-flex items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-red-500 cursor-pointer outline-none"
                >
                  <Trash2 size={11.5} />
                  <span>删除</span>
                </button>
              ) : null}
            </div>

            {/* Editor Body (Slim 7 Conditional Dimensions) */}
            <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-2.5">
              {/* Preset Name */}
              <div className="flex flex-col gap-1">
                <label className="px-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                  名称
                </label>
                <input
                  type="text"
                  value={editingDraft.name}
                  autoFocus={editingDraft.mode === "create"}
                  placeholder="输入工作流名称，如 深度重构"
                  onChange={(e) =>
                    setEditingDraft((prev) => (prev ? { ...prev, name: e.target.value } : null))
                  }
                  className="h-7.5 w-full rounded-[8px] px-2.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none focus:ring-1 focus:ring-[var(--ink-primary)]/25"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                />
              </div>

              {/* 1. 工作方式 (workMode) */}
              <WorkflowSegmentedRow
                label="工作方式"
                options={WORK_MODE_OPTIONS}
                value={editingDraft.slim.workMode}
                onChange={(nextWorkMode) =>
                  setEditingDraft((prev) => {
                    if (!prev) return null;
                    const nextDesignFirst: SlimDesignFirst =
                      nextWorkMode === "self_claim" &&
                      (prev.slim.designFirst === "auto" || prev.slim.designFirst === "off")
                        ? "self_design"
                        : prev.slim.designFirst;
                    return {
                      ...prev,
                      slim: {
                        ...prev.slim,
                        workMode: nextWorkMode,
                        designFirst: nextDesignFirst,
                        specSplit: designFirstToSpecSplit(nextDesignFirst),
                        verification:
                          nextWorkMode === "blind"
                            ? "off"
                            : prev.slim.workMode === "blind"
                              ? "auto"
                              : prev.slim.verification,
                      },
                    };
                  })
                }
              />

              {/* 2. 先行设计 (designFirst) — 4 modes, synced with specSplit */}
              {(() => {
                const requireDesign = editingDraft.slim.workMode === "self_claim";
                const effectiveDf: SlimDesignFirst =
                  requireDesign &&
                  (editingDraft.slim.designFirst === "auto" ||
                    editingDraft.slim.designFirst === "off")
                    ? "self_design"
                    : editingDraft.slim.designFirst;
                const activeOpt =
                  DESIGN_FIRST_OPTIONS.find((o) => o.value === effectiveDf) ??
                  DESIGN_FIRST_OPTIONS[0]!;
                return (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                        先行设计
                      </span>
                      {requireDesign ? (
                        <span className="text-[10px] text-[var(--ink-muted)]">自领需先设计</span>
                      ) : null}
                    </div>
                    <div
                      role="group"
                      aria-label="先行设计"
                      className="grid grid-cols-2 gap-0.5 rounded-[8px] p-0.5"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {DESIGN_FIRST_OPTIONS.map((opt) => {
                        const active = effectiveDf === opt.value;
                        const disabled =
                          requireDesign && (opt.value === "auto" || opt.value === "off");
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={disabled}
                            title={opt.desc}
                            onClick={() => {
                              if (disabled) return;
                              setEditingDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      slim: {
                                        ...prev.slim,
                                        designFirst: opt.value,
                                        specSplit: designFirstToSpecSplit(opt.value),
                                      },
                                    }
                                  : null,
                              );
                            }}
                            className={cn(
                              "h-6.5 truncate rounded-[6px] border-0 px-1.5 text-[11px] outline-none focus:outline-none transition-colors",
                              disabled
                                ? "cursor-not-allowed bg-transparent text-[var(--ink-muted)] opacity-45"
                                : active
                                  ? "cursor-pointer bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                                  : "cursor-pointer bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                            )}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    <div className="px-0.5 text-[10.5px] leading-[1.35] text-[var(--ink-muted)]">
                      {activeOpt.desc}
                    </div>
                  </div>
                );
              })()}

              {/* 3. 执行审批 (approvalMode) */}
              <WorkflowSegmentedRow
                label="执行审批"
                options={TRI_STATE_OPTIONS}
                value={editingDraft.slim.approvalMode}
                onChange={(approvalMode) =>
                  setEditingDraft((prev) =>
                    prev ? { ...prev, slim: { ...prev.slim, approvalMode } } : null,
                  )
                }
              />

              {/* 4. 模型档次 (modelTier) — ONLY shown for parallel / self_claim / blind */}
              {isDispatchWorkMode(editingDraft.slim.workMode) ? (
                <WorkflowSegmentedRow
                  label="模型档次"
                  options={MODEL_TIER_OPTIONS}
                  value={editingDraft.slim.modelTier}
                  onChange={(modelTier) =>
                    setEditingDraft((prev) =>
                      prev ? { ...prev, slim: { ...prev.slim, modelTier } } : null,
                    )
                  }
                />
              ) : null}

              {/* 5. 思考强度 (effortLevel) */}
              <WorkflowSegmentedRow
                label="思考强度"
                options={EFFORT_LEVEL_OPTIONS}
                value={editingDraft.slim.effortLevel}
                onChange={(effortLevel) =>
                  setEditingDraft((prev) =>
                    prev ? { ...prev, slim: { ...prev.slim, effortLevel } } : null,
                  )
                }
              />

              {/* 6. 执行方式 (execution) */}
              <WorkflowSegmentedRow
                label="执行方式"
                options={EXECUTION_OPTIONS}
                value={editingDraft.slim.execution}
                onChange={(execution) =>
                  setEditingDraft((prev) =>
                    prev ? { ...prev, slim: { ...prev.slim, execution } } : null,
                  )
                }
              />

              {/* 7. 验收方式 (verification) — ONLY shown when workMode !== "blind" */}
              {editingDraft.slim.workMode !== "blind" ? (
                <WorkflowSegmentedRow
                  label="验收方式"
                  options={VERIFICATION_OPTIONS}
                  value={editingDraft.slim.verification}
                  onChange={(verification) =>
                    setEditingDraft((prev) =>
                      prev ? { ...prev, slim: { ...prev.slim, verification } } : null,
                    )
                  }
                />
              ) : null}

              {/* 8. 验收模型 (verifierModel) — ONLY shown when workMode !== "blind" && verification !== "off" */}
              {editingDraft.slim.workMode !== "blind" &&
              editingDraft.slim.verification !== "off" ? (
                <div className="flex flex-col gap-1.5">
                  <WorkflowSegmentedRow
                    label="验收模型"
                    options={VERIFIER_MODEL_OPTIONS}
                    value={editingDraft.slim.verifierModel}
                    onChange={(verifierModel) =>
                      setEditingDraft((prev) => {
                        if (!prev) return null;
                        const defaultModelId =
                          verifierModel === "specific" && !prev.slim.verifierModelId
                            ? (verifierModelOptions[0]?.model ?? "")
                            : prev.slim.verifierModelId;
                        return {
                          ...prev,
                          slim: {
                            ...prev.slim,
                            verifierModel,
                            verifierModelId: defaultModelId,
                          },
                        };
                      })
                    }
                  />
                  {editingDraft.slim.verifierModel === "specific" ? (
                    <select
                      aria-label="选择指定验收模型"
                      value={editingDraft.slim.verifierModelId}
                      onChange={(e) =>
                        setEditingDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                slim: { ...prev.slim, verifierModelId: e.target.value },
                              }
                            : null,
                        )
                      }
                      className="h-7 w-full rounded-[8px] px-2 text-[11.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {verifierModelOptions.length === 0 ? (
                        <option value="">暂无可选模型</option>
                      ) : null}
                      {editingDraft.slim.verifierModelId &&
                      !verifierModelOptions.some(
                        (o) =>
                          o.model.toLowerCase() ===
                          editingDraft.slim.verifierModelId.toLowerCase(),
                      ) ? (
                        <option value={editingDraft.slim.verifierModelId}>
                          {formatModelLabel(editingDraft.slim.verifierModelId)}
                        </option>
                      ) : null}
                      {verifierModelOptions.map((opt) => (
                        <option key={opt.model} value={opt.model}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Editor Footer */}
            <div
              className="flex items-center justify-end gap-1.5 px-3 py-2"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <button
                type="button"
                disabled={savingWorkflow}
                onClick={() => setEditingDraft(null)}
                className="h-7 rounded-[7px] border-0 bg-transparent px-2.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingWorkflow || !editingDraft.name.trim()}
                onClick={() => void handleSaveWorkflowDraft()}
                className={cn(
                  "h-7 rounded-[7px] border-0 px-3 text-[12px] font-medium outline-none transition-opacity",
                  savingWorkflow || !editingDraft.name.trim()
                    ? "cursor-not-allowed bg-[var(--ink-primary)] text-[var(--bg-canvas)] opacity-45"
                    : "cursor-pointer bg-[var(--ink-primary)] text-[var(--bg-canvas)] hover:opacity-90",
                )}
              >
                {savingWorkflow ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2 p-2">
            {/* Unified 3-State Switcher: 无 (None) | 只读 (Discuss) | 可写 (Execute) */}
            <div
              role="tablist"
              aria-label="切换无、只读或可写模式"
              className="grid grid-cols-3 gap-1 rounded-[9px] p-0.5"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTopMode === "none"}
                onClick={() => handleSwitchMode("none")}
                className={cn(
                  "flex h-7 items-center justify-center gap-1 rounded-[7px] border-0 text-[12px] cursor-pointer outline-none transition-colors",
                  effectiveTopMode === "none"
                    ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                    : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                )}
              >
                <Zap size={12} strokeWidth={1.9} />
                <span>无</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTopMode === "discuss"}
                onClick={() => handleSwitchMode("discuss")}
                className={cn(
                  "flex h-7 items-center justify-center gap-1 rounded-[7px] border-0 text-[12px] cursor-pointer outline-none transition-colors",
                  effectiveTopMode === "discuss"
                    ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                    : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                )}
              >
                <MessageSquare size={12} strokeWidth={1.9} />
                <span>只读</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTopMode === "execute"}
                onClick={() => handleSwitchMode("execute")}
                className={cn(
                  "flex h-7 items-center justify-center gap-1 rounded-[7px] border-0 text-[12px] cursor-pointer outline-none transition-colors",
                  effectiveTopMode === "execute"
                    ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                    : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                )}
              >
                <Play size={11.5} strokeWidth={2} />
                <span>可写</span>
              </button>
            </div>

            {effectiveTopMode === "none" ? (
              <div
                className="flex flex-col gap-1 rounded-[10px] px-2.5 py-2.5"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                  默认快速直聊
                </div>
                <div className="text-[11px] leading-[1.45] text-[var(--ink-tertiary)]">
                  零工作流提示词注入，无额外模式约束，响应最快；适合日常问答与轻量沟通。
                </div>
              </div>
            ) : effectiveTopMode === "discuss" ? (
              <div className="flex flex-col gap-2">
                <div className="px-1 text-[11px] leading-[1.4] text-[var(--ink-tertiary)]">
                  只读代码与资料、专注讨论出方案，不改文件
                </div>

                {/* Discussion Styles (4 clean styles only) */}
                <div className="flex flex-col gap-0.5">
                  <div className="px-1 pb-0.5 text-[11px] font-medium text-[var(--ink-muted)]">
                    讨论风格
                  </div>
                  {DISCUSSION_STYLE_OPTIONS.map((opt) => {
                    const checked = effectiveDiscussionStyle === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          handleSelectDiscussionStyle(opt.id);
                          closeWorkflowPopover();
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2 py-1.5 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                          checked
                            ? "bg-[var(--bg-raised)]"
                            : "bg-transparent hover:bg-[var(--bg-hover)]",
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div
                            className={cn(
                              "text-[12.5px] text-[var(--ink-primary)]",
                              checked && "font-medium",
                            )}
                          >
                            {opt.label}
                          </div>
                          <div className="truncate text-[11px] text-[var(--ink-tertiary)]">
                            {opt.subtitle}
                          </div>
                        </div>
                        <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                          {checked ? <Check size={13} strokeWidth={2.25} /> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {/* Orthogonal Top-Level 持续循环 (Loop) Toggle */}
                <div
                  className="flex flex-col gap-2 rounded-[10px] px-2 py-2"
                  style={{
                    background: loopEnabled ? "var(--bg-raised)" : "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2">
                      <Repeat
                        size={13}
                        strokeWidth={2}
                        className={cn(
                          "mt-0.5 shrink-0",
                          loopEnabled ? "text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]",
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[12.5px] font-medium leading-tight text-[var(--ink-primary)]">
                          持续循环
                        </div>
                        <div className="mt-0.5 text-[10.5px] leading-[1.35] text-[var(--ink-tertiary)]">
                          自动多轮推进与校验，叠加于任意工作流之上
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={loopEnabled}
                      aria-label="切换持续循环"
                      onClick={() => {
                        onChangeLoop?.({
                          loopEnabled: !loopEnabled,
                          loopMaxRounds: loopMaxRounds === undefined ? 10 : loopMaxRounds,
                        });
                      }}
                      className="relative inline-flex h-[18px] w-[32px] shrink-0 cursor-pointer items-center rounded-full border-0 p-0 outline-none transition-colors"
                      style={{
                        background: loopEnabled ? "var(--ink-primary)" : "var(--edge-strong)",
                      }}
                    >
                      <span
                        className="block h-[14px] w-[14px] rounded-full transition-transform duration-150"
                        style={{
                          background: loopEnabled ? "var(--bg-canvas)" : "var(--bg-elevated)",
                          transform: loopEnabled ? "translateX(16px)" : "translateX(2px)",
                          boxShadow: "0 1px 2px rgba(0,0,0,0.16)",
                        }}
                      />
                    </button>
                  </div>

                  {loopEnabled ? (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="shrink-0 text-[10.5px] text-[var(--ink-tertiary)]">轮次上限</span>
                      <div
                        role="radiogroup"
                        aria-label="循环轮次上限"
                        className="grid flex-1 grid-cols-4 gap-0.5 rounded-[7px] p-0.5"
                        style={{
                          background: "var(--bg-subtle)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {LOOP_ROUND_OPTIONS.map((opt) => {
                          const selected = loopMaxRounds === opt.value;
                          return (
                            <button
                              key={opt.label}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              onClick={() =>
                                onChangeLoop?.({
                                  loopEnabled: true,
                                  loopMaxRounds: opt.value,
                                })
                              }
                              className={cn(
                                "h-[22px] cursor-pointer rounded-[5px] border-0 px-1 text-[10.5px] outline-none transition-colors",
                                selected
                                  ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                                  : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                              )}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>

                <div style={{ height: 0.5, background: "var(--edge-hairline)" }} />

                <div className="px-1.5 pt-0.5 text-[11px] font-medium text-[var(--ink-muted)]">
                  工作流节奏
                </div>

                <div className="flex max-h-[280px] flex-col gap-0.5 overflow-y-auto">
                  {builtInRhythms.map((r) => renderPresetRow(r))}

                  {customRhythms.length > 0 ? (
                    <>
                      <div
                        className="my-1"
                        style={{ height: 0.5, background: "var(--edge-hairline)" }}
                      />
                      {customRhythms.map((r) => renderPresetRow(r))}
                    </>
                  ) : null}
                </div>

                <div style={{ height: 0.5, background: "var(--edge-hairline)" }} />

                <button
                  type="button"
                  onClick={handleOpenCreateRhythm}
                  className="flex w-full items-center gap-1.5 rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none transition-colors"
                >
                  <Plus size={13} className="shrink-0" />
                  <span>新建工作流</span>
                </button>
              </div>
            )}

            {onOpenWorkflowPanel ? (
              <div
                className="flex items-center justify-end pt-1"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <button
                  type="button"
                  onClick={() => {
                    closeWorkflowPopover();
                    onOpenWorkflowPanel();
                  }}
                  className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-2 text-[11px] font-medium text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <span>更多配置 →</span>
                </button>
              </div>
            ) : null}
          </div>
        )}
      </FloatingPopoverShell>

      {/* Popover: 思考模块选择 (280px) */}
      <FloatingPopoverShell
        open={Boolean(thinkingAnchor)}
        anchor={thinkingAnchor}
        width={280}
        ariaLabel="选择思考模块"
        onClose={() => setThinkingAnchor(null)}
      >
        <div className="flex flex-col gap-1.5 p-2">
          <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5">
            <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">思考模块</span>
            <span className="text-[10.5px] text-[var(--ink-muted)]">单项技能用 / 调用</span>
          </div>

          <div className="flex max-h-[260px] flex-col gap-0.5 overflow-y-auto">
            <button
              type="button"
              onClick={() => {
                void onSelectThinkingPreset(null);
                setThinkingAnchor(null);
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2 py-1.5 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                !effectiveThinkingPreset
                  ? "bg-[var(--bg-raised)]"
                  : "bg-transparent hover:bg-[var(--bg-hover)]",
              )}
            >
              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    "truncate text-[12.5px] text-[var(--ink-primary)]",
                    !effectiveThinkingPreset && "font-medium",
                  )}
                >
                  无
                </div>
                <div className="truncate text-[11px] text-[var(--ink-tertiary)]">
                  不使用思考模块，按模型默认方式响应
                </div>
              </div>
              <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                {!effectiveThinkingPreset ? <Check size={13} strokeWidth={2.25} /> : null}
              </span>
            </button>

            {visibleThinkingPresets.length === 0 ? (
              <div className="px-2 py-3 text-center text-[11.5px] text-[var(--ink-muted)]">
                暂无思考模块，可前往「插件」创建
              </div>
            ) : (
              visibleThinkingPresets.map((preset) => {
                const selected = effectiveThinkingPreset?.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      void onSelectThinkingPreset(preset.id);
                      setThinkingAnchor(null);
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2 py-1.5 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                      selected
                        ? "bg-[var(--bg-raised)]"
                        : "bg-transparent hover:bg-[var(--bg-hover)]",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className={cn(
                          "truncate text-[12.5px] text-[var(--ink-primary)]",
                          selected && "font-medium",
                        )}
                      >
                        {preset.name}
                      </div>
                      {preset.description ? (
                        <div className="truncate text-[11px] text-[var(--ink-tertiary)]">
                          {preset.description}
                        </div>
                      ) : null}
                    </div>
                    <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                      {selected ? <Check size={13} strokeWidth={2.25} /> : null}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </FloatingPopoverShell>
    </>
  );

  /* ======================================================================== */
  /* BOT DM COMPOSER CONTROLS                                                 */
  /* ======================================================================== */
  if (!group && dmBot) {
    const hasConnected = hasAnyConnectedEngine(liveEngines, modelOptions);
    const family = detectModelFamily(dmBot.model, dmBot.engine);
    const dmNativeOptions = getNativeEffortOptions(dmBot.engine, dmBot.model);
    const dmMappedEffort = mapWorkflowEffortToNative(dmBot.effortLevel, dmBot.engine, dmBot.model);
    const effortText =
      dmNativeOptions.length > 0
        ? formatEffortLabel(dmMappedEffort ?? dmNativeOptions[Math.floor((dmNativeOptions.length - 1) / 2)]?.value)
        : null;
    return (
      <>
        {!hasConnected ? (
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              title="尚未连接任何模型账号，点击前往设置绑定"
              className={BORDERLESS_CONTROL_CLS}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setDmModelAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
              }}
            >
              <span className="text-[var(--ink-muted)]">未绑定模型</span>
              <ChevronDown size={11} className="opacity-65" />
            </button>
            <button
              type="button"
              onClick={() =>
                window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }))
              }
              className="tp-press h-6 rounded-md border px-2 text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer outline-none transition-colors"
              style={{
                background: "var(--bg-subtle)",
                borderColor: "var(--edge-hairline)",
              }}
            >
              前往连接
            </button>
          </div>
        ) : (
          <button
            type="button"
            title={
              effortText
                ? `切换 ${dmBot.name} 模型与思考强度`
                : `切换 ${dmBot.name} 模型`
            }
            className={BORDERLESS_CONTROL_CLS}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setDmModelAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
            }}
          >
            <ModelFamilyIcon family={family} size={12.5} />
            <span className="max-w-[180px] truncate">
              {effortText ? `${dmModelLabel} · ${effortText}` : dmModelLabel}
            </span>
            <ChevronDown size={11} className="opacity-65" />
          </button>
        )}

        {renderSharedControls()}

        <SimpleModelMenu
          open={Boolean(dmModelAnchor)}
          anchor={dmModelAnchor}
          preferAbove
          bot={dmBot}
          modelOptions={modelOptions}
          liveEngines={liveEngines}
          onUpdateBot={onUpdateBot}
          onClose={() => setDmModelAnchor(null)}
        />
      </>
    );
  }

  /* ======================================================================== */
  /* GROUP CHAT COMPOSER CONTROLS                                             */
  /* ======================================================================== */
  if (group) {
    const activeRoutingOption = GROUP_ROUTING_OPTIONS.find((o) => o.id === currentRouting);
    const routingTitle = selectedModelRoutingMeta
      ? `指定模型：${selectedModelRoutingMeta.label}（回车直发该模型）`
      : currentRouting === "mention_only"
        ? "仅 @ 触发：不 @ 就不发给 AI，人跟人放心聊"
        : currentRouting === "auto"
          ? "按模型匹配：回车自动匹配最合适的 AI 成员响应"
          : "按成员：按 @成员 或群默认主理成员响应";

    return (
      <>
        {/* 1. Group Routing Trigger (仅 @ 触发 / 按成员 / 按模型匹配 / specific model) */}
        <button
          type="button"
          title={routingTitle}
          className={cn(
            BORDERLESS_CONTROL_CLS,
            (selectedModelRoutingMeta || currentRouting === "mention_only") &&
              "font-medium text-[var(--ink-primary)]",
          )}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setRoutingAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
          }}
        >
          {selectedModelRoutingMeta ? (
            <>
              <ModelBrandIcon
                family={selectedModelRoutingMeta.family}
                model={selectedModelRoutingMeta.modelId}
                engine={selectedModelRoutingMeta.engine}
                size={12.5}
              />
              <span className="max-w-[152px] truncate">{selectedModelRoutingMeta.label}</span>
            </>
          ) : currentRouting === "mention_only" ? (
            <>
              <AtSign size={12.5} className="shrink-0" />
              <span>仅 @ 触发</span>
            </>
          ) : currentRouting === "auto" ? (
            <>
              <Sparkles size={12.5} className="shrink-0" />
              <span>按模型匹配</span>
            </>
          ) : (
            <>
              <Users size={12.5} className="shrink-0" />
              <span>{activeRoutingOption?.shortLabel ?? "按成员"}</span>
            </>
          )}
          <ChevronDown size={11} className="opacity-65" />
        </button>

        {renderSharedControls()}

        {/* Group Routing & Model Floating Menu (292px) */}
        <FloatingPopoverShell
          open={Boolean(routingAnchor)}
          anchor={routingAnchor}
          width={292}
          ariaLabel="群聊发送路由"
          onClose={() => setRoutingAnchor(null)}
        >
          <div className="flex flex-col gap-0.5 p-1.5">
            <div className="px-2 pt-0.5 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
              本地发送路由（仅影响你的发送行为）
            </div>
            {GROUP_ROUTING_OPTIONS.map((opt) => {
              const selected = currentRouting === opt.id;
              const Icon =
                opt.id === "mention_only" ? AtSign : opt.id === "auto" ? Sparkles : Users;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleSelectGroupRouting(opt.id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-2 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                    selected
                      ? "bg-[var(--bg-raised)]"
                      : "bg-transparent hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <span className="flex min-w-0 items-start gap-2">
                    <Icon size={13.5} className="mt-0.5 shrink-0 text-[var(--ink-secondary)]" />
                    <span className="flex min-w-0 flex-col">
                      <span
                        className={cn(
                          "text-[12.5px] text-[var(--ink-primary)]",
                          selected && "font-medium",
                        )}
                      >
                        {opt.label}
                      </span>
                      <span className="text-[11px] text-[var(--ink-tertiary)]">{opt.subtitle}</span>
                    </span>
                  </span>
                  <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                    {selected ? <Check size={13} strokeWidth={2.25} /> : null}
                  </span>
                </button>
              );
            })}

            {/* Direct list of available models */}
            {groupedRoomModels.length > 0 ? (
              <>
                <div style={{ height: 0.5, background: "var(--edge-hairline)", margin: "4px 6px" }} />
                <div className="px-2 py-0.5 text-[11px] font-medium text-[var(--ink-muted)]">
                  指定模型直发
                </div>
                <div className="flex max-h-[220px] flex-col gap-0.5 overflow-y-auto">
                  {groupedRoomModels.map((entry) => {
                    const isSelected = currentRouting.toLowerCase() === `model:${entry.normKey}`;
                    return (
                      <button
                        key={entry.normKey}
                        type="button"
                        onClick={() => handleSelectGroupRouting(`model:${entry.modelId}`)}
                        className={cn(
                          "flex w-full flex-col gap-1 rounded-[9px] border-0 px-2.5 py-2 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                          isSelected
                            ? "bg-[var(--bg-raised)]"
                            : "bg-transparent hover:bg-[var(--bg-hover)]",
                        )}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <ModelBrandIcon
                              family={entry.family}
                              model={entry.modelId}
                              engine={entry.engine}
                              size={13}
                            />
                            <span
                              className={cn(
                                "truncate text-[12.5px] text-[var(--ink-primary)]",
                                isSelected && "font-medium",
                              )}
                            >
                              {entry.label}
                            </span>
                          </span>

                          <span className="flex shrink-0 items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-tertiary)]">
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{
                                  background:
                                    entry.idleCount > 0 ? "var(--status-online)" : "var(--ink-muted)",
                                }}
                              />
                              <span>
                                {entry.idleCount > 0 ? `${entry.idleCount} 人可用` : "均忙碌"}
                              </span>
                            </span>
                            {isSelected ? <Check size={12.5} strokeWidth={2.25} /> : null}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 pl-4.5">
                          <div className="flex items-center -space-x-1">
                            {entry.bots.slice(0, 4).map((b) => (
                              <BotAvatar key={b.id} bot={b} size={13} staticOnly />
                            ))}
                          </div>
                          <span className="truncate text-[11px] text-[var(--ink-tertiary)]">
                            {entry.bots.map((b) => b.name).join(" · ")}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : modelOptions.length > 0 ? (
              <>
                <div style={{ height: 0.5, background: "var(--edge-hairline)", margin: "4px 6px" }} />
                <div className="px-2 py-0.5 text-[11px] font-medium text-[var(--ink-muted)]">
                  指定模型直发
                </div>
                <div className="flex max-h-[220px] flex-col gap-0.5 overflow-y-auto">
                  {modelOptions.slice(0, 12).map((opt) => {
                    const norm = opt.model.trim().toLowerCase();
                    const isSelected = currentRouting.toLowerCase() === `model:${norm}`;
                    return (
                      <button
                        key={opt.model}
                        type="button"
                        onClick={() => handleSelectGroupRouting(`model:${opt.model}`)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-1.5 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                          isSelected
                            ? "bg-[var(--bg-raised)]"
                            : "bg-transparent hover:bg-[var(--bg-hover)]",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ModelBrandIcon
                            family={opt.family}
                            model={opt.model}
                            engine={opt.engine}
                            size={13}
                          />
                          <span
                            className={cn(
                              "truncate text-[12.5px] text-[var(--ink-primary)]",
                              isSelected && "font-medium",
                            )}
                          >
                            {opt.label}
                          </span>
                        </span>
                        {isSelected ? <Check size={12.5} strokeWidth={2.25} /> : null}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : null}
          </div>
        </FloatingPopoverShell>
      </>
    );
  }

  return null;
}
