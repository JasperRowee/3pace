import {
  detectModelFamily,
  getNativeEffortOptions,
  mapWorkflowEffortToNative,
  normalizeDesignFirstMode,
  type AiEngineId,
  type Bot,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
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
  Check,
  ChevronDown,
  MessageSquare,
  Mic,
  Shield,
  ShieldCheck,
  Sparkles,
  Square,
  Users,
  Zap,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { siClaude } from "simple-icons";
import { desktopApi } from "../../lib/api.ts";
import { BrandLogo } from "../studio/BrandLogo.tsx";
import { useVoiceDraft } from "./useVoiceDraft.ts";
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

const WORK_MODE_OPTIONS: ReadonlyArray<{ value: SlimWorkMode; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "solo", label: "自己做" },
  { value: "parallel", label: "并行" },
  { value: "self_claim", label: "自领" },
  { value: "blind", label: "盲选" },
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
  showBotHeader?: boolean;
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
  showBotHeader = false,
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
      const target = e.target as HTMLElement | null;
      if (panelRef.current?.contains(target)) return;
      if (target?.closest("[data-model-menu-trigger]")) return;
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
      {showBotHeader ? (
        <div className="flex items-center gap-1.5 border-b border-[#EBECEF] px-1.5 pb-1.5 [.dark_&]:border-[var(--edge-hairline)]">
          <BotAvatar bot={bot} size={16} title={null} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--ink-primary)]">
            {bot.name}
          </span>
          <span className="shrink-0 text-[11px] text-[var(--ink-tertiary)]">
            {formatModelLabel(bot.model)}
          </span>
        </div>
      ) : null}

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
                    <ModelBrandIcon family={opt.family} model={opt.model} engine={opt.engine} size={13} />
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
/* Thread Permission Mode (4-Tier Selector: 讨论模式 / 每步必审 / 默认 / 完全放行) */
/* -------------------------------------------------------------------------- */

export type ThreadPermissionMode = "discuss" | "review_each" | "default" | "full_auto" | "approval";

type DisplayPermissionMode = "discuss" | "review_each" | "default" | "full_auto";

export function normalizeThreadPermissionMode(
  raw: string | null | undefined,
  fallbackDiscussionEnabled = false,
): DisplayPermissionMode {
  if (raw === "discuss") return "discuss";
  if (raw === "review_each") return "review_each";
  if (raw === "default" || raw === "approval") return "default";
  if (raw === "full_auto") return "full_auto";
  return fallbackDiscussionEnabled ? "discuss" : "default";
}

const PERMISSION_MODE_STORAGE_PREFIX = "3pace.thread.permissionMode.";

export function readThreadPermissionMode(
  threadId: string | undefined,
  fallbackDiscussionEnabled: boolean,
): ThreadPermissionMode {
  if (typeof window !== "undefined" && threadId) {
    try {
      const stored = window.localStorage.getItem(`${PERMISSION_MODE_STORAGE_PREFIX}${threadId}`);
      if (
        stored === "discuss" ||
        stored === "review_each" ||
        stored === "default" ||
        stored === "approval" ||
        stored === "full_auto"
      ) {
        return normalizeThreadPermissionMode(stored, fallbackDiscussionEnabled);
      }
    } catch {
      // ignore storage errors
    }
  }
  return fallbackDiscussionEnabled ? "discuss" : "default";
}

export function writeThreadPermissionMode(
  threadId: string | undefined,
  mode: ThreadPermissionMode,
): void {
  if (typeof window === "undefined" || !threadId) return;
  try {
    window.localStorage.setItem(
      `${PERMISSION_MODE_STORAGE_PREFIX}${threadId}`,
      normalizeThreadPermissionMode(mode),
    );
  } catch {
    // ignore storage errors
  }
}

const PERMISSION_MODE_OPTIONS: ReadonlyArray<{
  value: DisplayPermissionMode;
  label: string;
  description: string;
}> = [
  {
    value: "discuss",
    label: "讨论模式",
    description: "只读聊需求，方案对齐后出工作流卡（说「开始」或点按钮开工）",
  },
  {
    value: "review_each",
    label: "每步必审",
    description: "每次非只读工具调用均需你批准",
  },
  {
    value: "default",
    label: "默认",
    description: "常规操作自动跑，敏感操作停下来问",
  },
  {
    value: "full_auto",
    label: "完全放行",
    description: "全部操作直接放行",
  },
];

function PermissionModeIcon({
  mode,
  size = 12,
  className,
}: {
  mode: ThreadPermissionMode;
  size?: number;
  className?: string;
}) {
  const norm = normalizeThreadPermissionMode(mode);
  if (norm === "discuss") {
    return <MessageSquare size={size} strokeWidth={1.85} className={cn("shrink-0", className)} />;
  }
  if (norm === "review_each") {
    return <Shield size={size} strokeWidth={1.85} className={cn("shrink-0", className)} />;
  }
  if (norm === "full_auto") {
    return <Zap size={size} strokeWidth={1.85} className={cn("shrink-0", className)} />;
  }
  return <ShieldCheck size={size} strokeWidth={1.85} className={cn("shrink-0", className)} />;
}

function PermissionModePopover({
  open,
  anchor,
  value,
  onSelect,
  onClose,
}: {
  open: boolean;
  anchor: { x: number; y: number } | null;
  value: ThreadPermissionMode;
  onSelect: (next: ThreadPermissionMode) => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const el = panelRef.current;
    const w = el?.offsetWidth ?? 276;
    const h = el?.offsetHeight ?? 172;
    const next = clampFloatingCoords(anchor.x, anchor.y, w, h, true);
    setCoords((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
  }, [open, anchor?.x, anchor?.y]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (panelRef.current?.contains(target)) return;
      if (target?.closest("[data-model-menu-trigger]")) return;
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
      ref={panelRef}
      role="radiogroup"
      aria-label="权限模式"
      onContextMenu={(e) => e.preventDefault()}
      className="flex w-[276px] flex-col gap-0.5 overflow-hidden rounded-[12px] bg-white p-1.5 select-none [.dark_&]:bg-[var(--bg-elevated)]"
      style={{
        position: "fixed",
        left: coords.left,
        top: coords.top,
        zIndex: 9600,
        border: "0.5px solid var(--edge-hairline)",
        boxShadow: "0 10px 30px -8px rgba(15, 23, 42, 0.14), 0 2px 8px -2px rgba(15, 23, 42, 0.06)",
      }}
    >
      <div className="px-2 pt-1 pb-1 text-[10.5px] font-medium tracking-wide text-[var(--ink-muted)]">
        权限
      </div>
      {PERMISSION_MODE_OPTIONS.map((opt) => {
        const selected = normalizeThreadPermissionMode(value) === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => {
              onSelect(opt.value);
              onClose();
            }}
            className={cn(
              "flex w-full cursor-pointer items-start gap-2.5 rounded-[8px] border-0 px-2.5 py-2 text-left outline-none transition-colors",
              selected
                ? "bg-[#F5F6F8] [.dark_&]:bg-[var(--bg-raised)]"
                : "bg-transparent hover:bg-[var(--bg-hover)]",
            )}
          >
            <span
              className="mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full"
              style={{
                border: selected
                  ? "1.5px solid var(--ink-primary)"
                  : "1px solid var(--edge-strong)",
              }}
            >
              {selected ? (
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: "var(--ink-primary)" }}
                />
              ) : null}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-center gap-1.5 text-[12.5px] font-medium leading-[1.3] text-[var(--ink-primary)]">
                <PermissionModeIcon mode={opt.value} size={12.5} className="text-[var(--ink-secondary)]" />
                <span>{opt.label}</span>
              </span>
              <span className="text-[11px] leading-[1.4] text-[var(--ink-tertiary)]">
                {opt.description}
              </span>
            </span>
          </button>
        );
      })}
    </div>,
    document.body,
  );
}

/* -------------------------------------------------------------------------- */
/* Ownership-Scoped Model Routing Key Helpers                                 */
/* -------------------------------------------------------------------------- */

export interface ParsedModelRoutingKey {
  scope: "me" | "owner" | "legacy";
  ownerId?: string;
  modelId: string;
}

export function parseModelRoutingKey(routing: string | null | undefined): ParsedModelRoutingKey | null {
  if (!routing || !routing.startsWith("model:")) return null;
  const rest = routing.slice(6).trim();
  if (!rest) return null;
  if (rest.startsWith("me:")) {
    const modelId = rest.slice(3).trim();
    return modelId ? { scope: "me", modelId } : null;
  }
  if (rest.startsWith("owner:")) {
    const afterOwner = rest.slice(6);
    const colonIdx = afterOwner.indexOf(":");
    if (colonIdx > 0) {
      const ownerId = afterOwner.slice(0, colonIdx).trim();
      const modelId = afterOwner.slice(colonIdx + 1).trim();
      if (ownerId && modelId) {
        return { scope: "owner", ownerId, modelId };
      }
    }
  }
  return { scope: "legacy", modelId: rest };
}

/* -------------------------------------------------------------------------- */
/* Group Routing Popover                                                      */
/* -------------------------------------------------------------------------- */

function GroupRoutingPopover({
  open,
  anchor,
  group,
  meName,
  hasFriendsInGroup,
  memberBots,
  modelOptions,
  effectiveRouting,
  activeDefaultBot,
  onSelectRouting,
  onSelectDefaultBot,
  onOpenBotModelMenu,
  onClose,
}: {
  open: boolean;
  anchor: { x: number; y: number } | null;
  group: Group;
  meName?: string;
  hasFriendsInGroup: boolean;
  memberBots: Bot[];
  modelOptions: QuickModelOption[];
  effectiveRouting: GroupRecipientRouting;
  activeDefaultBot: Bot | undefined;
  onSelectRouting: (next: GroupRecipientRouting) => void;
  onSelectDefaultBot: (botId: string) => void;
  onOpenBotModelMenu: (bot: Bot) => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  const myDisplayName = meName?.trim() || "我";

  const ownerModelGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        routingKey: GroupRecipientRouting;
        isOwn: boolean;
        ownerId?: string;
        ownerLabel: string;
        model: string;
        engine: AiEngineId;
        family: ModelFamily;
        label: string;
        bots: Bot[];
      }
    >();

    for (const bot of memberBots) {
      const raw = bot.model?.trim();
      if (!raw) continue;
      const modelNorm = raw.toLowerCase();
      const isOwn = !bot.isRemoteFriendBot;
      const ownerId = isOwn ? undefined : (bot.ownerId?.trim() || bot.ownerName?.trim() || "friend");
      const ownerLabel = isOwn ? myDisplayName : (bot.ownerName?.trim() || "好友");
      const groupKey = isOwn ? `me:${modelNorm}` : `owner:${ownerId!.toLowerCase()}:${modelNorm}`;
      const existing = map.get(groupKey);
      if (existing) {
        existing.bots.push(bot);
      } else {
        const matched = modelOptions.find((o) => o.model.toLowerCase() === modelNorm);
        const routingKey = (
          isOwn ? `model:me:${raw}` : `model:owner:${ownerId}:${raw}`
        ) as GroupRecipientRouting;
        map.set(groupKey, {
          key: groupKey,
          routingKey,
          isOwn,
          ownerId,
          ownerLabel,
          model: raw,
          engine: bot.engine,
          family: detectModelFamily(raw, bot.engine),
          label: matched ? matched.label : formatModelLabel(raw),
          bots: [bot],
        });
      }
    }

    return [...map.values()].sort((a, b) => {
      if (a.isOwn !== b.isOwn) return a.isOwn ? -1 : 1;
      if (a.ownerLabel !== b.ownerLabel) return a.ownerLabel.localeCompare(b.ownerLabel);
      return a.label.localeCompare(b.label);
    });
  }, [memberBots, modelOptions, myDisplayName]);

  const distinctModels = useMemo(() => {
    const map = new Map<
      string,
      {
        model: string;
        engine: AiEngineId;
        family: ModelFamily;
        label: string;
        bots: Bot[];
      }
    >();
    for (const bot of memberBots) {
      const raw = bot.model?.trim();
      if (!raw) continue;
      const key = raw.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.bots.push(bot);
      } else {
        const matched = modelOptions.find((o) => o.model.toLowerCase() === key);
        map.set(key, {
          model: raw,
          engine: bot.engine,
          family: detectModelFamily(raw, bot.engine),
          label: matched ? matched.label : formatModelLabel(raw),
          bots: [bot],
        });
      }
    }
    return [...map.values()];
  }, [memberBots, modelOptions]);

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const el = panelRef.current;
    const w = el?.offsetWidth ?? (hasFriendsInGroup ? 336 : 304);
    const h = el?.offsetHeight ?? 280;
    const next = clampFloatingCoords(anchor.x, anchor.y, w, h, true);
    setCoords((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
  }, [open, anchor?.x, anchor?.y, hasFriendsInGroup, memberBots.length, distinctModels.length, ownerModelGroups.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (panelRef.current?.contains(target)) return;
      if (target?.closest("[data-routing-menu-trigger]")) return;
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

  const parsedModelRouting = parseModelRoutingKey(effectiveRouting);
  const isMentionOnlyActive = hasFriendsInGroup
    ? !parsedModelRouting
    : effectiveRouting === "mention_only" ||
      (effectiveRouting === "by_member" && !activeDefaultBot);
  const isAutoActive = !hasFriendsInGroup && effectiveRouting === "auto";

  const isOwnerModelItemActive = (item: (typeof ownerModelGroups)[number]) => {
    if (!parsedModelRouting) return false;
    if (parsedModelRouting.modelId.toLowerCase() !== item.model.toLowerCase()) return false;
    if (parsedModelRouting.scope === "me") return item.isOwn;
    if (parsedModelRouting.scope === "owner") {
      return (
        !item.isOwn &&
        (item.ownerId?.toLowerCase() === parsedModelRouting.ownerId?.toLowerCase() ||
          item.ownerLabel.toLowerCase() === parsedModelRouting.ownerId?.toLowerCase())
      );
    }
    return item.isOwn;
  };

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`${group.name} 默认路由`}
      onContextMenu={(e) => e.preventDefault()}
      className={cn(
        "flex flex-col gap-1 overflow-hidden rounded-[14px] border border-[#EBECEF] bg-white p-1.5 select-none [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-elevated)]",
        hasFriendsInGroup ? "w-[336px]" : "w-[304px]",
      )}
      style={{
        position: "fixed",
        left: coords.left,
        top: coords.top,
        zIndex: 9600,
        boxShadow: "var(--shadow-popover)",
      }}
    >
      {hasFriendsInGroup ? (
        <>
          {/* Friend Group Mode 1: 仅 @ 唤醒 */}
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => {
                onSelectRouting("mention_only");
                onClose();
              }}
              className={cn(
                "flex min-h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-1.5 text-left text-[12.5px] outline-none transition-colors",
                isMentionOnlyActive
                  ? "bg-[#F5F6F8] font-medium text-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-raised)]"
                  : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Users size={13} strokeWidth={1.85} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="truncate">仅 @ 唤醒</span>
              </span>
              <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                {isMentionOnlyActive ? <Check size={13} strokeWidth={2.3} /> : null}
              </span>
            </button>
          </div>

          {/* Friend Group Mode 2: 按模型选择 (scoped by owner) */}
          {ownerModelGroups.length > 0 ? (
            <div className="flex flex-col gap-0.5 border-t border-[#EBECEF] pt-1.5 [.dark_&]:border-[var(--edge-hairline)]">
              <div className="px-2 pb-0.5 text-[10.5px] font-medium tracking-wide text-[var(--ink-muted)]">
                按模型选择
              </div>
              <div className="flex max-h-[220px] flex-col gap-0.5 overflow-y-auto">
                {ownerModelGroups.map((item) => {
                  const isActive = isOwnerModelItemActive(item);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        onSelectRouting(item.routingKey);
                        onClose();
                      }}
                      className={cn(
                        "flex min-h-[34px] w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-1 text-left text-[12.5px] outline-none transition-colors",
                        isActive
                          ? "bg-[#F5F6F8] font-medium text-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-raised)]"
                          : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
                      )}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span className="shrink-0 text-[11.5px] font-medium text-[var(--ink-secondary)]">
                          {item.ownerLabel}
                        </span>
                        <ModelBrandIcon
                          family={item.family}
                          model={item.model}
                          engine={item.engine}
                          size={13}
                          className="shrink-0"
                        />
                        <span className="min-w-0 truncate text-[var(--ink-primary)]">
                          {item.label}
                        </span>
                      </span>

                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="inline-flex items-center -space-x-1">
                          {item.bots.map((b) => (
                            <span
                              key={b.id}
                              title={b.name}
                              className="inline-flex rounded-full ring-1 ring-white [.dark_&]:ring-[var(--bg-elevated)]"
                            >
                              <BotAvatar bot={b} size={18} title={null} />
                            </span>
                          ))}
                        </span>
                        <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                          {isActive ? <Check size={13} strokeWidth={2.3} /> : null}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <>
          {/* Solo Group Mode 1: 默认成员 */}
          {memberBots.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              <div className="px-2 pb-0.5 text-[10.5px] font-medium tracking-wide text-[var(--ink-muted)]">
                默认成员
              </div>
              <div className="flex max-h-[168px] flex-col gap-0.5 overflow-y-auto">
                {memberBots.map((bot) => {
                  const isActive =
                    effectiveRouting === "by_member" && activeDefaultBot?.id === bot.id;
                  const matched = modelOptions.find(
                    (o) => o.model.toLowerCase() === bot.model.toLowerCase(),
                  );
                  const modelLabel = matched ? matched.label : formatModelLabel(bot.model);

                  return (
                    <div
                      key={bot.id}
                      className={cn(
                        "flex min-h-[34px] w-full items-center gap-1.5 rounded-[9px] px-2 py-1 transition-colors",
                        isActive
                          ? "bg-[#F5F6F8] [.dark_&]:bg-[var(--bg-raised)]"
                          : "hover:bg-[var(--bg-hover)]",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectDefaultBot(bot.id);
                          onClose();
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left outline-none"
                      >
                        <BotAvatar bot={bot} size={18} title={null} className="shrink-0" />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span
                            className={cn(
                              "truncate text-[12.5px] leading-[1.3] text-[var(--ink-primary)]",
                              isActive ? "font-medium" : "font-normal",
                            )}
                          >
                            {bot.name}
                          </span>
                          <span className="truncate text-[10.5px] leading-[1.3] text-[var(--ink-tertiary)]">
                            {modelLabel}
                          </span>
                        </span>
                      </button>

                      {isActive ? (
                        <button
                          type="button"
                          data-model-menu-trigger="true"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenBotModelMenu(bot);
                          }}
                          className="tp-press shrink-0 cursor-pointer rounded-[6px] border px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                          style={{
                            background: "var(--bg-canvas)",
                            borderColor: "var(--edge-hairline)",
                          }}
                        >
                          换模型
                        </button>
                      ) : null}

                      <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                        {isActive ? <Check size={13} strokeWidth={2.3} /> : null}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* Solo Group Mode 2 & 4: 智能匹配 & 仅 @ 唤醒 */}
          <div className="flex flex-col gap-0.5 border-t border-[#EBECEF] pt-1.5 [.dark_&]:border-[var(--edge-hairline)]">
            <button
              type="button"
              onClick={() => {
                onSelectRouting("auto");
                onClose();
              }}
              className={cn(
                "flex min-h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-1.5 text-left text-[12.5px] outline-none transition-colors",
                isAutoActive
                  ? "bg-[#F5F6F8] font-medium text-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-raised)]"
                  : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Sparkles size={13} strokeWidth={1.85} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="truncate">智能匹配</span>
              </span>
              <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                {isAutoActive ? <Check size={13} strokeWidth={2.3} /> : null}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                onSelectRouting("mention_only");
                onClose();
              }}
              className={cn(
                "flex min-h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-1.5 text-left text-[12.5px] outline-none transition-colors",
                isMentionOnlyActive
                  ? "bg-[#F5F6F8] font-medium text-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-raised)]"
                  : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Users size={13} strokeWidth={1.85} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="truncate">仅 @ 唤醒</span>
              </span>
              <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                {isMentionOnlyActive ? <Check size={13} strokeWidth={2.3} /> : null}
              </span>
            </button>
          </div>

          {/* Solo Group Mode 3: 按模型选择 */}
          {distinctModels.length > 0 ? (
            <div className="flex flex-col gap-0.5 border-t border-[#EBECEF] pt-1.5 [.dark_&]:border-[var(--edge-hairline)]">
              <div className="px-2 pb-0.5 text-[10.5px] font-medium tracking-wide text-[var(--ink-muted)]">
                按模型选择
              </div>
              <div className="flex max-h-[136px] flex-col gap-0.5 overflow-y-auto">
                {distinctModels.map((item) => {
                  const routingKey = `model:me:${item.model}` as GroupRecipientRouting;
                  const isActive =
                    Boolean(parsedModelRouting) &&
                    parsedModelRouting!.modelId.toLowerCase() === item.model.toLowerCase();

                  return (
                    <button
                      key={item.model}
                      type="button"
                      onClick={() => {
                        onSelectRouting(routingKey);
                        onClose();
                      }}
                      className={cn(
                        "flex min-h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-1 text-left text-[12.5px] outline-none transition-colors",
                        isActive
                          ? "bg-[#F5F6F8] font-medium text-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-raised)]"
                          : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
                      )}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <ModelBrandIcon
                          family={item.family}
                          model={item.model}
                          engine={item.engine}
                          size={13}
                          className="shrink-0"
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="inline-flex items-center -space-x-1">
                          {item.bots.map((b) => (
                            <span
                              key={b.id}
                              title={b.name}
                              className="inline-flex rounded-full ring-1 ring-white [.dark_&]:ring-[var(--bg-elevated)]"
                            >
                              <BotAvatar bot={b} size={18} title={null} />
                            </span>
                          ))}
                        </span>
                        <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                          {isActive ? <Check size={13} strokeWidth={2.3} /> : null}
                        </span>
                      </span>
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
/* ComposerControls                                                           */
/* -------------------------------------------------------------------------- */

export interface ComposerControlsProps {
  threadId?: string;
  meName?: string;
  group: Group | undefined;
  dmBot: Bot | undefined;
  memberBots: Bot[];
  recipientBots?: Bot[];
  explicitMentionBots?: Bot[];
  explicitMentionFriendsCount?: number;
  replyTargetBotId?: string | null;
  effectiveGroupRouting?: GroupRecipientRouting;
  modelOptions: QuickModelOption[];
  liveEngines: EngineAccountStatus[];
  skills?: SkillItem[];
  coreWorkflows?: CoreWorkflowRhythm[];
  armedRhythmId?: string | null;
  loopEnabled?: boolean;
  loopMaxRounds?: number | null;
  workflowTopMode?: WorkflowTopMode;
  discussion: DiscussionChannelState;
  permissionMode?: ThreadPermissionMode;
  thinkingPresets?: ThinkingModulePreset[];
  activeThinkingPreset?: ThinkingModulePreset | undefined;
  onChangeWorkflowTopMode?: (next: WorkflowTopMode) => void;
  onChangeArmedRhythm?: (rhythmId: string | null, rhythm?: CoreWorkflowRhythm) => void;
  onChangeLoop?: (next: { loopEnabled: boolean; loopMaxRounds: number | null }) => void;
  onChangeDiscussion: (next: DiscussionChannelState) => void;
  onChangePermissionMode?: (next: ThreadPermissionMode) => void;
  onUpdateBot: (botId: string, patch: Partial<Bot>) => Promise<void>;
  onUpdateGroup?: (groupId: string, patch: Partial<Group>) => Promise<void>;
  onSelectThinkingPreset?: (presetId: string | null) => Promise<void>;
  onInsertText?: (text: string) => void;
  onRefreshSnapshot?: () => Promise<void>;
  onOpenWorkflowPanel?: () => void;
  onGreenlightSuccess?: () => void;
  threadKind?: "group" | "bot_dm" | "friend_dm";
}

export function ComposerControls({
  threadId,
  meName,
  threadKind,
  group,
  dmBot,
  memberBots,
  recipientBots,
  explicitMentionBots,
  explicitMentionFriendsCount = 0,
  replyTargetBotId,
  effectiveGroupRouting,
  modelOptions,
  liveEngines,
  discussion,
  permissionMode,
  onChangeWorkflowTopMode,
  onChangeDiscussion,
  onChangePermissionMode,
  onUpdateBot,
  onUpdateGroup,
}: ComposerControlsProps) {
  const [modelMenuTarget, setModelMenuTarget] = useState<{
    botId: string;
    anchor: { x: number; y: number };
    showBotHeader?: boolean;
  } | null>(null);
  const [permAnchor, setPermAnchor] = useState<{ x: number; y: number } | null>(null);
  const [routingAnchor, setRoutingAnchor] = useState<{ x: number; y: number } | null>(null);
  const [localRoutingTick, setLocalRoutingTick] = useState(0);
  const routingButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setModelMenuTarget(null);
    setPermAnchor(null);
    setRoutingAnchor(null);
  }, [threadId]);

  useEffect(() => {
    if (!group) return;
    const onRoutingChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ groupId?: string }>).detail;
      if (!detail?.groupId || detail.groupId === group.id) {
        setLocalRoutingTick((t) => t + 1);
      }
    };
    window.addEventListener(GROUP_ROUTING_CHANGED_EVENT, onRoutingChanged);
    return () => window.removeEventListener(GROUP_ROUTING_CHANGED_EVENT, onRoutingChanged);
  }, [group?.id]);

  const effectivePermissionMode: DisplayPermissionMode = normalizeThreadPermissionMode(
    permissionMode ?? readThreadPermissionMode(threadId, Boolean(discussion.enabled)),
    Boolean(discussion.enabled),
  );

  const currentPermOption =
    PERMISSION_MODE_OPTIONS.find((o) => o.value === effectivePermissionMode) ??
    PERMISSION_MODE_OPTIONS[2]!;

  const resolvedGroupRouting = useMemo<GroupRecipientRouting>(() => {
    void localRoutingTick;
    if (effectiveGroupRouting) return effectiveGroupRouting;
    return resolveEffectiveGroupRouting(group);
  }, [effectiveGroupRouting, group, localRoutingTick]);

  const hasExplicitTarget = Boolean(
    group &&
      ((explicitMentionBots && explicitMentionBots.length > 0) ||
        explicitMentionFriendsCount > 0 ||
        Boolean(replyTargetBotId)),
  );

  const explicitTargetBots = useMemo<Bot[]>(() => {
    if (!group || !hasExplicitTarget) return [];
    if (explicitMentionBots && explicitMentionBots.length > 0) return explicitMentionBots;
    if (explicitMentionFriendsCount > 0) return [];
    if (replyTargetBotId) {
      const replyBot =
        memberBots.find((b) => b.id === replyTargetBotId) ??
        recipientBots?.find((b) => b.id === replyTargetBotId);
      return replyBot ? [replyBot] : [];
    }
    return [];
  }, [
    group,
    hasExplicitTarget,
    explicitMentionBots,
    explicitMentionFriendsCount,
    replyTargetBotId,
    memberBots,
    recipientBots,
  ]);

  const activeDefaultBot = useMemo<Bot | undefined>(() => {
    if (!group) return undefined;
    if (group.defaultResponder.kind === "bot") {
      const defaultBotId = group.defaultResponder.botId;
      return memberBots.find((b) => b.id === defaultBotId) ?? memberBots[0];
    }
    if (group.defaultResponder.kind === "mention_only") {
      return undefined;
    }
    return memberBots[0];
  }, [group, memberBots]);

  const activeMenuBot = useMemo(() => {
    if (!modelMenuTarget) return undefined;
    return (
      explicitTargetBots.find((b) => b.id === modelMenuTarget.botId) ??
      recipientBots?.find((b) => b.id === modelMenuTarget.botId) ??
      memberBots.find((b) => b.id === modelMenuTarget.botId) ??
      (dmBot?.id === modelMenuTarget.botId ? dmBot : undefined)
    );
  }, [modelMenuTarget, explicitTargetBots, recipientBots, memberBots, dmBot]);

  const hasFriendsInGroup = useMemo(
    () =>
      Boolean(
        group &&
          ((group.memberFriendIds?.length ?? 0) > 0 ||
            memberBots.some((b) => b.isRemoteFriendBot)),
      ),
    [group, memberBots],
  );

  const hasConnected = useMemo(
    () => hasAnyConnectedEngine(liveEngines, modelOptions),
    [liveEngines, modelOptions],
  );

  if (threadKind === "friend_dm" || (!group && !dmBot)) return null;

  const resolveBotModelInfo = (bot: Bot) => {
    const matched = modelOptions.find((o) => o.model.toLowerCase() === bot.model.toLowerCase());
    const modelLabel = matched ? matched.label : formatModelLabel(bot.model);
    const family = detectModelFamily(bot.model, bot.engine);
    const nativeOptions = getNativeEffortOptions(bot.engine, bot.model);
    const mappedEffort = mapWorkflowEffortToNative(bot.effortLevel, bot.engine, bot.model);
    const effortText =
      nativeOptions.length > 0
        ? formatEffortLabel(
            mappedEffort ?? nativeOptions[Math.floor((nativeOptions.length - 1) / 2)]?.value,
          )
        : null;
    return { modelLabel, family, effortText };
  };

  const handleToggleBotModelMenu = (bot: Bot, el: HTMLElement, showBotHeader = false) => {
    const r = el.getBoundingClientRect();
    setPermAnchor(null);
    setRoutingAnchor(null);
    setModelMenuTarget((curr) =>
      curr && curr.botId === bot.id
        ? null
        : { botId: bot.id, anchor: { x: r.left, y: r.top }, showBotHeader },
    );
  };

  const persistGroupPatch = (patch: Partial<Group>) => {
    if (!group) return;
    if (onUpdateGroup) {
      void onUpdateGroup(group.id, patch);
    } else {
      void desktopApi.updateGroup(group.id, patch);
    }
  };

  const handleSelectGroupRouting = (nextRouting: GroupRecipientRouting) => {
    if (!group) return;
    writeLocalGroupRouting(group.id, nextRouting);
    setLocalRoutingTick((t) => t + 1);
    persistGroupPatch({ recipientRouting: nextRouting });
  };

  const handleSelectDefaultBot = (botId: string) => {
    if (!group) return;
    writeLocalGroupRouting(group.id, "by_member");
    setLocalRoutingTick((t) => t + 1);
    persistGroupPatch({
      recipientRouting: "by_member",
      defaultResponder: { kind: "bot", botId },
    });
  };

  const handleOpenBotModelMenuFromRouting = (bot: Bot) => {
    const anchorRect = routingButtonRef.current?.getBoundingClientRect();
    const fallbackAnchor = routingAnchor ?? { x: 16, y: 16 };
    setRoutingAnchor(null);
    setPermAnchor(null);
    setModelMenuTarget({
      botId: bot.id,
      anchor: anchorRect ? { x: anchorRect.left, y: anchorRect.top } : fallbackAnchor,
      showBotHeader: true,
    });
  };

  const handleSelectPermissionMode = (nextMode: ThreadPermissionMode) => {
    writeThreadPermissionMode(threadId, nextMode);
    if (onChangePermissionMode) {
      onChangePermissionMode(nextMode);
      return;
    }
    if (nextMode === "discuss") {
      onChangeWorkflowTopMode?.("discuss");
      onChangeDiscussion({
        ...discussion,
        enabled: true,
        style: "free",
        oneShotWriteUnlocked: false,
        unlockedAt: null,
      });
    } else {
      onChangeWorkflowTopMode?.("none");
      onChangeDiscussion({
        ...discussion,
        enabled: false,
        style: "free",
        oneShotWriteUnlocked: false,
        unlockedAt: null,
      });
    }
  };

  const renderPermissionSelector = () => (
    <div className="inline-flex shrink-0 items-center">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={Boolean(permAnchor)}
        title={`权限：${currentPermOption.label} — ${currentPermOption.description}`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setModelMenuTarget(null);
          setRoutingAnchor(null);
          setPermAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
        }}
        className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1.5 text-[12px] font-normal text-[var(--ink-secondary)] outline-none select-none whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink-primary)]"
      >
        <PermissionModeIcon mode={effectivePermissionMode} size={12} className="opacity-85" />
        <span>{currentPermOption.label}</span>
        <ChevronDown size={11} className="opacity-55" />
      </button>

      <PermissionModePopover
        open={Boolean(permAnchor)}
        anchor={permAnchor}
        value={effectivePermissionMode}
        onSelect={handleSelectPermissionMode}
        onClose={() => setPermAnchor(null)}
      />
    </div>
  );

  const renderSingleBotModelPill = (targetBot: Bot, opts: { showAvatar: boolean }) => {
    const { modelLabel, family, effortText } = resolveBotModelInfo(targetBot);
    const isMenuOpen = modelMenuTarget?.botId === targetBot.id;

    if (!hasConnected && !targetBot.isRemoteFriendBot) {
      return (
        <div className="inline-flex min-w-0 items-center gap-1">
          <button
            type="button"
            data-model-menu-trigger="true"
            title="尚未连接任何模型账号，点击前往设置绑定"
            className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1.5 text-[12px] text-[var(--ink-secondary)] outline-none select-none whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink-primary)]"
            onClick={(e) => handleToggleBotModelMenu(targetBot, e.currentTarget, false)}
          >
            {opts.showAvatar ? (
              <BotAvatar bot={targetBot} size={18} title={null} className="shrink-0" />
            ) : null}
            <span className="text-[var(--ink-muted)]">未绑定模型</span>
            <ChevronDown size={11} className="opacity-55" />
          </button>
          <button
            type="button"
            onClick={() =>
              window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }))
            }
            className="tp-press h-6 rounded-md border-0 bg-transparent px-1.5 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]/70 cursor-pointer outline-none transition-colors"
          >
            前往连接
          </button>
        </div>
      );
    }

    return (
      <button
        type="button"
        data-model-menu-trigger="true"
        aria-haspopup="true"
        aria-expanded={isMenuOpen}
        title={
          effortText
            ? `${targetBot.name} · ${modelLabel} (${effortText}) — 点击切换模型与思考强度`
            : `${targetBot.name} · ${modelLabel} — 点击切换模型`
        }
        className="tp-press inline-flex h-[26px] max-w-[240px] min-w-0 cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1.5 text-[12px] text-[var(--ink-secondary)] outline-none select-none whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink-primary)]"
        onClick={(e) => handleToggleBotModelMenu(targetBot, e.currentTarget, false)}
      >
        {opts.showAvatar ? (
          <BotAvatar bot={targetBot} size={18} title={null} className="shrink-0" />
        ) : null}
        <ModelBrandIcon
          family={family}
          model={targetBot.model}
          engine={targetBot.engine}
          size={12}
          className="shrink-0"
        />
        <span className="min-w-0 truncate font-medium text-[var(--ink-primary)]">
          {modelLabel}
        </span>
        {effortText ? (
          <>
            <span className="shrink-0 text-[var(--ink-muted)]">·</span>
            <span className="shrink-0 text-[11px] font-normal text-[var(--ink-tertiary)]">
              {effortText}
            </span>
          </>
        ) : null}
        <ChevronDown size={11} className="shrink-0 opacity-55" />
      </button>
    );
  };

  const renderExplicitGroupTargets = () => {
    if (explicitTargetBots.length === 1) {
      return renderSingleBotModelPill(explicitTargetBots[0]!, { showAvatar: true });
    }

    if (explicitTargetBots.length >= 2) {
      return (
        <div
          role="group"
          aria-label="本次发送的目标成员"
          className="inline-flex max-w-full shrink-0 items-center gap-0.5 overflow-x-auto px-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {explicitTargetBots.map((bot) => {
            const { modelLabel, family, effortText } = resolveBotModelInfo(bot);
            const isMenuOpen = modelMenuTarget?.botId === bot.id;
            return (
              <button
                key={bot.id}
                type="button"
                data-model-menu-trigger="true"
                aria-haspopup="true"
                aria-expanded={isMenuOpen}
                aria-label={`${bot.name} (${modelLabel}) — 点击切换模型`}
                title={
                  effortText
                    ? `${bot.name} · ${modelLabel} (${effortText}) — 点击切换模型`
                    : `${bot.name} · ${modelLabel} — 点击切换模型`
                }
                onClick={(e) => handleToggleBotModelMenu(bot, e.currentTarget, true)}
                className="tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1.5 outline-none transition-colors hover:bg-[var(--bg-hover)]/70"
              >
                <BotAvatar bot={bot} size={18} title={null} className="shrink-0" />
                <ModelBrandIcon
                  family={family}
                  model={bot.model}
                  engine={bot.engine}
                  size={13}
                  className="shrink-0"
                />
              </button>
            );
          })}
        </div>
      );
    }

    return null;
  };

  const renderGroupRoutingCapsule = () => {
    if (!group) return null;
    const isOpen = Boolean(routingAnchor);
    const parsedModel = parseModelRoutingKey(resolvedGroupRouting);

    let iconNode: React.ReactNode;
    let labelText: string;
    let titleText: string;

    if (parsedModel) {
      const targetModelId = parsedModel.modelId;
      const targetModelLower = targetModelId.toLowerCase();
      const matchedBot =
        parsedModel.scope === "owner" && parsedModel.ownerId
          ? memberBots.find(
              (b) =>
                b.isRemoteFriendBot &&
                b.model.trim().toLowerCase() === targetModelLower &&
                ((b.ownerId ?? "").trim().toLowerCase() === parsedModel.ownerId!.toLowerCase() ||
                  (b.ownerName ?? "").trim().toLowerCase() === parsedModel.ownerId!.toLowerCase()),
            )
          : memberBots.find(
              (b) =>
                (!b.isRemoteFriendBot || parsedModel.scope === "legacy") &&
                b.model.trim().toLowerCase() === targetModelLower,
            ) ?? memberBots.find((b) => b.model.trim().toLowerCase() === targetModelLower);
      const matchedOpt = modelOptions.find(
        (o) => o.model.trim().toLowerCase() === targetModelLower,
      );
      const engine = matchedBot?.engine ?? matchedOpt?.engine;
      const family = detectModelFamily(targetModelId, engine);
      const modelLabel = matchedOpt ? matchedOpt.label : formatModelLabel(targetModelId);
      const ownerPrefix = hasFriendsInGroup
        ? parsedModel.scope === "owner"
          ? matchedBot?.ownerName?.trim() || parsedModel.ownerId || "好友"
          : meName?.trim() || "我"
        : null;

      iconNode = (
        <ModelBrandIcon
          family={family}
          model={targetModelId}
          engine={engine}
          size={12}
          className="shrink-0"
        />
      );
      labelText = ownerPrefix ? `${ownerPrefix} · ${modelLabel}` : modelLabel;
      titleText = `群默认路由：${labelText} — 点击切换`;
    } else if (
      hasFriendsInGroup ||
      resolvedGroupRouting === "mention_only" ||
      (resolvedGroupRouting === "by_member" && !activeDefaultBot)
    ) {
      iconNode = <Users size={12} strokeWidth={1.85} className="shrink-0 opacity-80" />;
      labelText = "仅 @ 唤醒";
      titleText = "群默认路由：仅 @ 唤醒 — 点击切换";
    } else if (resolvedGroupRouting === "auto") {
      iconNode = <Sparkles size={12} strokeWidth={1.85} className="shrink-0 opacity-80" />;
      labelText = "智能匹配";
      titleText = "群默认路由：智能匹配 — 点击切换";
    } else {
      const defaultBot = activeDefaultBot!;
      const { modelLabel, family } = resolveBotModelInfo(defaultBot);
      iconNode = (
        <>
          <BotAvatar bot={defaultBot} size={18} title={null} className="shrink-0" />
          <ModelBrandIcon
            family={family}
            model={defaultBot.model}
            engine={defaultBot.engine}
            size={12}
            className="shrink-0"
          />
        </>
      );
      labelText = modelLabel;
      titleText = `群默认成员：${defaultBot.name} · ${modelLabel} — 点击切换路由或模型`;
    }

    return (
      <button
        ref={routingButtonRef}
        type="button"
        data-routing-menu-trigger="true"
        aria-haspopup="true"
        aria-expanded={isOpen}
        title={titleText}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setPermAnchor(null);
          setModelMenuTarget(null);
          setRoutingAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
        }}
        className="tp-press inline-flex h-[26px] max-w-[260px] min-w-0 cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1.5 text-[12px] text-[var(--ink-secondary)] outline-none select-none whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink-primary)]"
      >
        {iconNode}
        <span className="min-w-0 truncate">{labelText}</span>
        <ChevronDown size={11} className="shrink-0 opacity-55" />
      </button>
    );
  };

  const secondaryControl =
    !group && dmBot
      ? renderSingleBotModelPill(dmBot, { showAvatar: false })
      : group
        ? hasExplicitTarget
          ? renderExplicitGroupTargets()
          : renderGroupRoutingCapsule()
        : null;

  return (
    <>
      {renderPermissionSelector()}
      {secondaryControl ? (
        <span
          className="h-3.5 w-px shrink-0 bg-[var(--edge-hairline)]"
          aria-hidden="true"
        />
      ) : null}
      {secondaryControl}

      {group && !hasExplicitTarget ? (
        <GroupRoutingPopover
          open={Boolean(routingAnchor)}
          anchor={routingAnchor}
          group={group}
          meName={meName}
          hasFriendsInGroup={hasFriendsInGroup}
          memberBots={memberBots}
          modelOptions={modelOptions}
          effectiveRouting={resolvedGroupRouting}
          activeDefaultBot={activeDefaultBot}
          onSelectRouting={handleSelectGroupRouting}
          onSelectDefaultBot={handleSelectDefaultBot}
          onOpenBotModelMenu={handleOpenBotModelMenuFromRouting}
          onClose={() => setRoutingAnchor(null)}
        />
      ) : null}

      <SimpleModelMenu
        open={Boolean(modelMenuTarget && activeMenuBot)}
        anchor={modelMenuTarget?.anchor ?? null}
        preferAbove
        showBotHeader={Boolean(modelMenuTarget?.showBotHeader)}
        bot={activeMenuBot}
        modelOptions={modelOptions}
        liveEngines={liveEngines}
        onUpdateBot={onUpdateBot}
        onClose={() => setModelMenuTarget(null)}
      />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Track 1C: Composer Voice Mic Control (WS-first -> batch fallback -> hide)  */
/* -------------------------------------------------------------------------- */

export interface ComposerVoiceMicButtonProps {
  onDraftChange: (text: string) => void;
  getCurrentDraft?: () => string;
  language?: string;
  onError?: (message: string) => void;
  className?: string;
}

export function ComposerVoiceMicButton({
  onDraftChange,
  getCurrentDraft,
  language = "zh-CN",
  onError,
  className,
}: ComposerVoiceMicButtonProps) {
  const voiceDraft = useVoiceDraft({
    onDraftChange,
    getCurrentDraft,
    language,
    onError,
  });

  if (!voiceDraft.isAvailable) {
    return (
      <span
        data-voice-mic-unavailable="true"
        title={voiceDraft.unavailableReason ?? "语音输入当前不可用"}
        aria-hidden="true"
        className="hidden"
      />
    );
  }

  const busy = voiceDraft.isTranscribing || voiceDraft.isPolishing;
  const tooltip = voiceDraft.isRecording
    ? voiceDraft.transportMode === "ws"
      ? "正在流式语音输入（点击确认并梳理）"
      : "正在录音（点击确认并梳理）"
    : "语音输入（优先流式 WS，自动回退批量转写）";

  return (
    <button
      type="button"
      data-voice-mic-btn="true"
      data-voice-transport={voiceDraft.transportMode}
      aria-label={voiceDraft.isRecording ? "停止并确认语音输入" : "语音输入"}
      aria-pressed={voiceDraft.isRecording}
      title={tooltip}
      disabled={busy}
      onClick={() => {
        void voiceDraft.toggleRecording();
      }}
      className={cn(
        BORDERLESS_CONTROL_CLS,
        "h-[26px] px-1.5",
        voiceDraft.isRecording && "text-[var(--status-danger)] bg-[var(--bg-hover)]",
        busy && "opacity-55 cursor-wait",
        className,
      )}
    >
      {voiceDraft.isRecording ? (
        <Square size={11} strokeWidth={2.2} className="shrink-0 fill-current" />
      ) : (
        <Mic size={13} strokeWidth={1.85} className="shrink-0" />
      )}
      {voiceDraft.statusLabel ? (
        <span className="text-[11px] leading-none">{voiceDraft.statusLabel}</span>
      ) : null}
    </button>
  );
}
