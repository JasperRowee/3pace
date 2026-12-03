import {
  detectModelFamily,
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
  type RhythmDispatchStrategy,
  type RhythmEffort,
  type RhythmExecution,
  type RhythmModelTier,
  type RhythmVerification,
  type RhythmWorkMode,
  type ThinkingModulePreset,
} from "@3pace/shared";
import { BotAvatar, Switch, cn } from "@3pace/ui";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  MessageSquare,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { siClaude } from "simple-icons";
import { desktopApi } from "../../lib/api.ts";
import {
  formatEffortLabel,
  formatModelLabel,
  type QuickModelOption,
} from "./modelHelpers.ts";

const BORDERLESS_CONTROL_CLS =
  "tp-press h-7 px-2 rounded-md border-0 bg-transparent text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-black/15 dark:focus-visible:ring-white/20 inline-flex items-center gap-1 cursor-pointer select-none whitespace-nowrap transition-colors";

export const DEFAULT_CORE_WORKFLOW_RHYTHMS: CoreWorkflowRhythm[] = [
  {
    id: "smart",
    builtIn: true,
    name: "智能",
    description: "全自动，按任务智能选择",
    workMode: "auto",
    execution: "auto",
    defaultEffort: "auto",
    dispatchStrategy: "auto",
    modelTier: "auto",
    verification: "auto",
  },
  {
    id: "fast-direct",
    builtIn: true,
    name: "快速直出",
    description: "自己做 · 直出 · 低思考",
    workMode: "solo",
    execution: "direct",
    defaultEffort: "low",
    dispatchStrategy: "auto",
    modelTier: "light",
    verification: "none",
  },
  {
    id: "daily",
    builtIn: true,
    name: "日常任务",
    description: "自己做 · 测试先行 · 中思考",
    workMode: "solo",
    execution: "tdd",
    defaultEffort: "medium",
    dispatchStrategy: "auto",
    modelTier: "balanced",
    verification: "auto_check",
  },
  {
    id: "parallel",
    builtIn: true,
    name: "并行任务",
    description: "派单 · 并行 · 均衡 · 自动校验",
    workMode: "dispatch",
    execution: "direct",
    defaultEffort: "auto",
    dispatchStrategy: "parallel",
    modelTier: "balanced",
    verification: "auto_check",
  },
  {
    id: "pool",
    builtIn: true,
    name: "自领任务",
    description: "派单 · 自领 · 轻量 · 自动校验",
    workMode: "dispatch",
    execution: "direct",
    defaultEffort: "low",
    dispatchStrategy: "pool",
    modelTier: "light",
    verification: "auto_check",
  },
  {
    id: "blind-pk",
    builtIn: true,
    name: "盲选",
    description: "派单 · 盲选 · 均衡 · 不需要",
    workMode: "dispatch",
    execution: "direct",
    defaultEffort: "medium",
    dispatchStrategy: "arena",
    modelTier: "balanced",
    verification: "none",
  },
];

export function resolveEffectiveRhythms(coreWorkflows?: CoreWorkflowRhythm[]): CoreWorkflowRhythm[] {
  if (coreWorkflows && coreWorkflows.length > 0) return coreWorkflows;
  return DEFAULT_CORE_WORKFLOW_RHYTHMS;
}

const WORK_MODE_LABELS: Record<RhythmWorkMode, string> = {
  auto: "自动",
  solo: "自己做",
  dispatch: "派单",
};

const EXECUTION_LABELS: Record<RhythmExecution, string> = {
  auto: "自动",
  direct: "直出",
  confirm_first: "先确认再做",
  verify_on_edit: "边做边验",
  tdd: "测试先行",
  sdd: "规格先行",
};

const EFFORT_LABELS: Record<RhythmEffort, string> = {
  auto: "自动",
  low: "低",
  medium: "中",
  high: "高",
};

const DISPATCH_LABELS: Record<RhythmDispatchStrategy, string> = {
  auto: "自动",
  parallel: "并行",
  pool: "自领",
  arena: "盲选",
};

const MODEL_TIER_LABELS: Record<RhythmModelTier, string> = {
  auto: "自动",
  light: "轻量",
  balanced: "均衡",
  heavy: "旗舰",
};

const VERIFICATION_LABELS: Record<RhythmVerification, string> = {
  auto: "自动",
  none: "不需要",
  auto_check: "自动校验",
  independent_review: "独立验收",
};

function localizeExecutionAcronyms(text: string): string {
  return text.replace(/\bTDD\b/gi, "测试先行").replace(/\bSDD\b/gi, "规格先行");
}

function describeRhythmSubtitle(r: CoreWorkflowRhythm): string {
  const allAuto =
    r.workMode === "auto" &&
    r.execution === "auto" &&
    r.defaultEffort === "auto" &&
    r.dispatchStrategy === "auto" &&
    r.modelTier === "auto" &&
    r.verification === "auto";

  if (allAuto) {
    return localizeExecutionAcronyms(r.description || "全自动，按任务智能选择");
  }

  const parts: string[] = [];
  if (r.workMode === "solo") {
    parts.push("自己做");
    if (r.execution !== "auto") parts.push(EXECUTION_LABELS[r.execution]);
    if (r.defaultEffort !== "auto") parts.push(`${EFFORT_LABELS[r.defaultEffort]}思考`);
  } else {
    parts.push(r.workMode === "dispatch" ? "派单" : WORK_MODE_LABELS[r.workMode]);
    if (r.dispatchStrategy !== "auto") parts.push(DISPATCH_LABELS[r.dispatchStrategy]);
    if (r.execution !== "auto" && r.execution !== "direct") {
      parts.push(EXECUTION_LABELS[r.execution]);
    }
    if (r.modelTier !== "auto") parts.push(MODEL_TIER_LABELS[r.modelTier]);
    if (r.verification !== "auto") parts.push(VERIFICATION_LABELS[r.verification]);
  }

  return parts.length > 0
    ? parts.join(" · ")
    : localizeExecutionAcronyms(r.description || "默认工作流节奏");
}

const DISCUSSION_STYLE_OPTIONS: Array<{
  id: DiscussionStyleId;
  label: string;
  shortLabel: string;
  subtitle: string;
}> = [
  {
    id: "auto",
    label: "自动",
    shortLabel: "自动",
    subtitle: "按问题自动组织讨论方式",
  },
  {
    id: "free",
    label: "自由讨论",
    shortLabel: "自由讨论",
    subtitle: "开放交流想法，不设固定框架",
  },
  {
    id: "research_first",
    label: "先调研再聊",
    shortLabel: "先调研",
    subtitle: "先只读查阅代码与文档事实再给结论",
  },
  {
    id: "parallel",
    label: "并行独立给意见",
    shortLabel: "并行意见",
    subtitle: "多位成员互不干扰独立给出判断",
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

export function ModelFamilyIcon({
  family,
  size = 12,
  className,
}: {
  family: ModelFamily;
  size?: number;
  className?: string;
}) {
  const gradId = `tp-gem-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  if (family === "gemini") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={cn("shrink-0", className)}
      >
        <defs>
          <linearGradient id={gradId} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1A73E8" />
            <stop offset="52%" stopColor="#8E75FF" />
            <stop offset="100%" stopColor="#D96570" />
          </linearGradient>
        </defs>
        <path
          d="M12 2.2c.55 5.25 4.55 9.25 9.8 9.8-5.25.55-9.25 4.55-9.8 9.8-.55-5.25-4.55-9.25-9.8-9.8 5.25-.55 9.25-4.55 9.8-9.8Z"
          fill={`url(#${gradId})`}
        />
      </svg>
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

const FAMILY_TABS: Array<{ id: ModelFamily; label: string }> = [
  { id: "claude", label: "Claude" },
  { id: "gpt", label: "GPT" },
  { id: "gemini", label: "Antigravity" },
];

const EFFORT_ITEMS: Array<{ value: NonNullable<Bot["effortLevel"]>; label: string }> = [
  { value: "low", label: "低" },
  { value: "medium", label: "标准" },
  { value: "high", label: "高" },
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
  const noEnginesConnected = connectedFamilies.size === 0;
  const botFamily = useMemo<ModelFamily | null>(
    () => (bot ? detectModelFamily(bot.model, bot.engine) : null),
    [bot?.model, bot?.engine],
  );

  const visibleTabs = useMemo(() => {
    if (noEnginesConnected) {
      return FAMILY_TABS.map((tab) => ({ ...tab, connected: false }));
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
    const w = el?.offsetWidth ?? 300;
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

  const currentEffort: NonNullable<Bot["effortLevel"]> = bot.effortLevel ?? "medium";
  const showTabBar = visibleTabs.length > 1;

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`${bot.name} 模型与思考强度`}
      onContextMenu={(e) => e.preventDefault()}
      className="flex w-[300px] flex-col gap-1.5 overflow-hidden rounded-[14px] border border-[#EBECEF] bg-white p-2 select-none [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-elevated)]"
      style={{
        position: "fixed",
        left: coords.left,
        top: coords.top,
        zIndex: 9600,
        boxShadow: "var(--shadow-popover)",
      }}
    >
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
            const showDisconnectedTag = !noEnginesConnected && !tab.connected;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSelectedFamily(tab.id)}
                className={cn(
                  "inline-flex h-8 items-center justify-center gap-1.5 border-0 border-b-2 bg-transparent px-1.5 text-[12px] cursor-pointer outline-none focus:outline-none transition-colors -mb-[1px]",
                  active
                    ? "border-[#111315] font-semibold text-[#111315] [.dark_&]:border-[var(--ink-primary)] [.dark_&]:text-[var(--ink-primary)]"
                    : "border-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                )}
              >
                <ModelFamilyIcon family={tab.id} size={12} />
                <span className="truncate">{tab.label}</span>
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

      {/* Clean 1-line note when 0 engines are connected locally */}
      {noEnginesConnected ? (
        <div className="px-2 py-1 text-[11px] text-[var(--ink-tertiary)]">
          未检测到本机已连接引擎，请前往设置登录
        </div>
      ) : !activeFamilyConnected ? (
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
          <span>本机 Antigravity 已连接</span>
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

      {/* Footer Row: Thinking Effort Segmented Control */}
      <div
        className="flex items-center justify-between gap-2 border-t border-[#EBECEF] px-1 pt-2 [.dark_&]:border-[var(--edge-hairline)]"
      >
        <span className="text-[11.5px] text-[var(--ink-tertiary)]">思考强度</span>
        <div className="inline-flex items-center gap-0.5 rounded-[8px] border border-[#EBECEF] bg-white p-0.5 [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-canvas)]">
          {EFFORT_ITEMS.map((item) => {
            const active = currentEffort === item.value;
            return (
              <button
                key={item.value}
                type="button"
                onClick={() => void onUpdateBot(bot.id, { effortLevel: item.value })}
                className={cn(
                  "h-6 rounded-[6px] border-0 px-2.5 text-[11.5px] cursor-pointer outline-none focus:outline-none transition-colors",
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
/* Inline Rhythm Dimension Row                                                */
/* -------------------------------------------------------------------------- */

function DimensionOptionRow<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-[var(--ink-tertiary)]">{label}</span>
      <div className="flex flex-wrap gap-1">
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange(opt.value)}
              className={cn(
                "tp-press h-6 rounded-[7px] border-0 px-2 text-[11.5px] cursor-pointer outline-none focus:outline-none transition-colors",
                active
                  ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                  : "bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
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

/* -------------------------------------------------------------------------- */
/* ComposerControls                                                           */
/* -------------------------------------------------------------------------- */

export interface ComposerControlsProps {
  group: Group | undefined;
  dmBot: Bot | undefined;
  memberBots: Bot[];
  modelOptions: QuickModelOption[];
  liveEngines: EngineAccountStatus[];
  coreWorkflows: CoreWorkflowRhythm[];
  armedRhythmId: string | null;
  discussion: DiscussionChannelState;
  thinkingPresets?: ThinkingModulePreset[];
  activeThinkingPreset: ThinkingModulePreset | undefined;
  onChangeArmedRhythm: (rhythmId: string | null) => void;
  onChangeDiscussion: (next: DiscussionChannelState) => void;
  onUpdateBot: (botId: string, patch: Partial<Bot>) => Promise<void>;
  onUpdateGroup: (groupId: string, patch: Partial<Group>) => Promise<void>;
  onSelectThinkingPreset: (presetId: string | null) => Promise<void>;
  onRefreshSnapshot: () => Promise<void>;
}

interface GroupedRoomModel {
  normKey: string;
  modelId: string;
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
  discussion,
  activeThinkingPreset,
  onChangeArmedRhythm,
  onChangeDiscussion,
  onUpdateBot,
  onUpdateGroup,
  onSelectThinkingPreset,
  onRefreshSnapshot,
}: ComposerControlsProps) {
  const [dmModelAnchor, setDmModelAnchor] = useState<{ x: number; y: number } | null>(null);
  const [routingAnchor, setRoutingAnchor] = useState<{ x: number; y: number } | null>(null);
  const [discussionAnchor, setDiscussionAnchor] = useState<{ x: number; y: number } | null>(null);
  const [rhythmAnchor, setRhythmAnchor] = useState<{ x: number; y: number } | null>(null);

  // Optimistic local rhythms + inline editor target
  const [localRhythms, setLocalRhythms] = useState<CoreWorkflowRhythm[]>(() =>
    resolveEffectiveRhythms(coreWorkflows),
  );
  const [editingRhythmId, setEditingRhythmId] = useState<string | null>(null);
  const [editingNameDraft, setEditingNameDraft] = useState<string>("");

  useEffect(() => {
    setLocalRhythms(resolveEffectiveRhythms(coreWorkflows));
  }, [coreWorkflows]);

  useEffect(() => {
    if (!rhythmAnchor) {
      setEditingRhythmId(null);
    }
  }, [rhythmAnchor]);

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
    if (!group) return "auto";
    if (group.recipientRouting) return group.recipientRouting;
    return group.defaultResponder.kind === "auto" ? "auto" : "by_member";
  }, [group]);

  const selectedModelRoutingMeta = useMemo(() => {
    if (!currentRouting.startsWith("model:")) return null;
    const slug = currentRouting.slice(6).trim();
    const norm = slug.toLowerCase();
    const inRoom = groupedRoomModels.find((m) => m.normKey === norm);
    if (inRoom) {
      return { family: inRoom.family, label: inRoom.label };
    }
    const inOpts = modelOptions.find((o) => o.model.toLowerCase() === norm);
    return {
      family: inOpts ? inOpts.family : detectModelFamily(slug, null),
      label: inOpts ? inOpts.label : formatModelLabel(slug),
    };
  }, [currentRouting, groupedRoomModels, modelOptions]);

  const selectedRhythm = useMemo(
    () => (armedRhythmId ? localRhythms.find((r) => r.id === armedRhythmId) : undefined),
    [armedRhythmId, localRhythms],
  );

  const editingRhythm = useMemo(
    () => (editingRhythmId ? localRhythms.find((r) => r.id === editingRhythmId) : undefined),
    [editingRhythmId, localRhythms],
  );

  useEffect(() => {
    if (editingRhythm) {
      setEditingNameDraft(editingRhythm.name);
    }
  }, [editingRhythm?.id]);

  const discussionStyleShortLabel = useMemo(() => {
    const found = DISCUSSION_STYLE_OPTIONS.find((s) => s.id === discussion.style);
    return found ? found.shortLabel : "自动";
  }, [discussion.style]);

  const saveRhythmList = async (nextList: CoreWorkflowRhythm[]) => {
    setLocalRhythms(nextList);
    await desktopApi.saveCoreWorkflows(nextList);
    await onRefreshSnapshot();
  };

  const patchEditingRhythm = async (patch: Partial<CoreWorkflowRhythm>) => {
    if (!editingRhythm) return;
    const nextList = localRhythms.map((r) => {
      if (r.id !== editingRhythm.id) return r;
      const merged: CoreWorkflowRhythm = {
        ...r,
        ...patch,
        name: editingNameDraft.trim() || r.name,
        updatedAt: Date.now(),
      };
      return { ...merged, description: describeRhythmSubtitle(merged) };
    });
    await saveRhythmList(nextList);
  };

  const commitEditingRhythmName = async () => {
    if (!editingRhythm) return;
    const trimmed = editingNameDraft.trim();
    if (!trimmed || trimmed === editingRhythm.name) {
      setEditingNameDraft(editingRhythm.name);
      return;
    }
    const nextList = localRhythms.map((r) =>
      r.id === editingRhythm.id ? { ...r, name: trimmed, updatedAt: Date.now() } : r,
    );
    await saveRhythmList(nextList);
  };

  const handleCreateCustomRhythm = async () => {
    const newItem: CoreWorkflowRhythm = {
      id: `rhythm_${Date.now()}`,
      builtIn: false,
      name: "自定义节奏",
      workMode: "dispatch",
      execution: "verify_on_edit",
      defaultEffort: "medium",
      dispatchStrategy: "parallel",
      modelTier: "balanced",
      verification: "auto_check",
      updatedAt: Date.now(),
    };
    const nextList = [...localRhythms, newItem];
    setEditingRhythmId(newItem.id);
    setEditingNameDraft(newItem.name);
    await saveRhythmList(nextList);
  };

  const handleDeleteCustomRhythm = async (target: CoreWorkflowRhythm) => {
    if (target.builtIn) return;
    const nextList = localRhythms.filter((r) => r.id !== target.id);
    if (armedRhythmId === target.id) {
      onChangeArmedRhythm(null);
    }
    setEditingRhythmId(null);
    await saveRhythmList(nextList);
  };

  if (!group && !dmBot) return null;

  const renderSharedControls = () => (
    <>
      {/* 2. 讨论 (Read-Only Discussion Channel) */}
      <div
        className={cn(
          "inline-flex items-center rounded-md transition-colors",
          discussion.enabled && "bg-[var(--bg-subtle)]",
        )}
      >
        <button
          type="button"
          title="只读讨论通道：只讨论出方案，不改文件"
          className={cn(
            BORDERLESS_CONTROL_CLS,
            discussion.enabled && "pr-1 font-medium text-[var(--ink-primary)]",
          )}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setDiscussionAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
          }}
        >
          <MessageSquare size={12.5} className="shrink-0" />
          <span>{discussion.enabled ? `讨论 · ${discussionStyleShortLabel}` : "讨论"}</span>
          {!discussion.enabled ? <ChevronDown size={11} className="opacity-65" /> : null}
        </button>

        {discussion.enabled ? (
          <button
            type="button"
            aria-label="退出只读讨论"
            title="退出讨论模式"
            onClick={(e) => {
              e.stopPropagation();
              onChangeDiscussion({ ...discussion, enabled: false });
            }}
            className="tp-press mr-0.5 flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent p-0 text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none focus:outline-none"
          >
            <X size={11} />
          </button>
        ) : null}
      </div>

      {/* 3. 派单 / 工作流节奏 (6 Rhythms + Inline Editor) */}
      <div
        className={cn(
          "inline-flex items-center rounded-md transition-colors",
          (selectedRhythm || Boolean(group?.requirePlanApproval)) && "bg-[var(--bg-subtle)]",
        )}
      >
        <button
          type="button"
          title={
            group?.requirePlanApproval
              ? "选择派单与工作流执行节奏（已开启执行前确认方案）"
              : "选择派单与工作流执行节奏"
          }
          className={cn(
            BORDERLESS_CONTROL_CLS,
            selectedRhythm && "pr-1 font-medium text-[var(--ink-primary)]",
            !selectedRhythm && group?.requirePlanApproval && "font-medium text-[var(--ink-primary)]",
          )}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setRhythmAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
          }}
        >
          <Zap size={12.5} className="shrink-0" />
          <span className="max-w-[110px] truncate">{selectedRhythm ? selectedRhythm.name : "派单"}</span>
          {group?.requirePlanApproval ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-normal text-[var(--ink-tertiary)]">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: "var(--status-online)" }}
              />
              <span>审批</span>
            </span>
          ) : null}
          {!selectedRhythm ? <ChevronDown size={11} className="opacity-65" /> : null}
        </button>

        {selectedRhythm ? (
          <button
            type="button"
            aria-label="取消当前节奏"
            title="取消工作流节奏"
            onClick={(e) => {
              e.stopPropagation();
              onChangeArmedRhythm(null);
            }}
            className="tp-press mr-0.5 flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent p-0 text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none focus:outline-none"
          >
            <X size={11} />
          </button>
        ) : null}
      </div>

      {/* Subtle Removable Active Skill Scheme Tag (hidden when 无; selected via + menu) */}
      {activeThinkingPreset ? (
        <div
          className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--bg-subtle)] pr-1 pl-2 text-[11.5px] text-[var(--ink-secondary)] select-none"
          title="当前已启用技能方案（点击 × 切回无，或在 + 菜单切换）"
        >
          <span className="max-w-[128px] truncate">技能方案: {activeThinkingPreset.name}</span>
          <button
            type="button"
            aria-label="关闭技能方案"
            title="关闭技能方案"
            onClick={(e) => {
              e.stopPropagation();
              void onSelectThinkingPreset(null);
            }}
            className="tp-press flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent p-0 text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none focus:outline-none"
          >
            <X size={11} />
          </button>
        </div>
      ) : null}

      {/* Popover: 只读讨论通道 (264px) */}
      <FloatingPopoverShell
        open={Boolean(discussionAnchor)}
        anchor={discussionAnchor}
        width={264}
        ariaLabel="只读讨论通道"
        onClose={() => setDiscussionAnchor(null)}
      >
        <div className="flex flex-col gap-2 p-2.5">
          <div className="flex items-start justify-between gap-2.5 px-1 pt-0.5">
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-semibold text-[var(--ink-primary)]">只读讨论通道</div>
              <div className="mt-0.5 text-[11px] leading-[1.42] text-[var(--ink-tertiary)]">
                只读代码与资料、只讨论出方案，绝不改文件或执行写入
              </div>
            </div>
            <div className="shrink-0 pt-0.5">
              <Switch
                checked={discussion.enabled}
                onChange={(enabled) => onChangeDiscussion({ ...discussion, enabled })}
              />
            </div>
          </div>

          <div style={{ height: 0.5, background: "var(--edge-hairline)" }} />

          <div className="flex flex-col gap-0.5">
            {DISCUSSION_STYLE_OPTIONS.map((opt) => {
              const checked = discussion.enabled && discussion.style === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    onChangeDiscussion({ ...discussion, enabled: true, style: opt.id });
                    setDiscussionAnchor(null);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2 py-1.5 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                    checked ? "bg-[var(--bg-raised)]" : "bg-transparent hover:bg-[var(--bg-hover)]",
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
                    <div className="truncate text-[11px] text-[var(--ink-tertiary)]">{opt.subtitle}</div>
                  </div>
                  <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                    {checked ? <Check size={13} strokeWidth={2.25} /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </FloatingPopoverShell>

      {/* Popover: 工作流节奏 (256px List / 316px Inline 6-Dim Editor) */}
      <FloatingPopoverShell
        open={Boolean(rhythmAnchor)}
        anchor={rhythmAnchor}
        width={editingRhythm ? 316 : 256}
        ariaLabel="工作流节奏"
        onClose={() => {
          void commitEditingRhythmName();
          setRhythmAnchor(null);
        }}
      >
        {editingRhythm ? (
          <div className="flex flex-col gap-2.5 p-2.5">
            {/* Inline Editor Header */}
            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void commitEditingRhythmName();
                  setEditingRhythmId(null);
                }}
                className="tp-press inline-flex h-6 shrink-0 items-center gap-1 rounded-[7px] border-0 bg-transparent px-1.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none focus:outline-none"
              >
                <ArrowLeft size={12} />
                <span>返回</span>
              </button>

              <input
                value={editingNameDraft}
                onChange={(e) => setEditingNameDraft(e.target.value)}
                onBlur={() => void commitEditingRhythmName()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitEditingRhythmName();
                  }
                }}
                aria-label="节奏名称"
                className="min-w-0 flex-1 rounded-[7px] px-2 py-0.5 text-center text-[12.5px] font-semibold text-[var(--ink-primary)] outline-none focus:bg-[var(--bg-subtle)]"
                style={{ background: "transparent", border: "0.5px solid transparent" }}
              />

              {!editingRhythm.builtIn ? (
                <button
                  type="button"
                  title="删除自定义节奏"
                  onClick={() => void handleDeleteCustomRhythm(editingRhythm)}
                  className="tp-press inline-flex h-6 shrink-0 items-center gap-0.5 rounded-[7px] border-0 bg-transparent px-1.5 text-[11.5px] text-[var(--status-danger)] hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                >
                  <Trash2 size={11.5} />
                  <span>删除</span>
                </button>
              ) : (
                <span className="w-[42px] shrink-0" aria-hidden="true" />
              )}
            </div>

            <div style={{ height: 0.5, background: "var(--edge-hairline)" }} />

            {/* 6-Dimension Inline Button Grid */}
            <div className="flex max-h-[340px] flex-col gap-2.5 overflow-y-auto px-0.5 pb-0.5">
              <DimensionOptionRow<RhythmWorkMode>
                label="方式"
                value={editingRhythm.workMode}
                options={[
                  { value: "auto", label: "自动" },
                  { value: "solo", label: "自己做" },
                  { value: "dispatch", label: "派单" },
                ]}
                onChange={(workMode) => void patchEditingRhythm({ workMode })}
              />

              <DimensionOptionRow<RhythmExecution>
                label="怎么执行"
                value={editingRhythm.execution}
                options={[
                  { value: "auto", label: "自动" },
                  { value: "direct", label: "直出" },
                  { value: "confirm_first", label: "先确认再做" },
                  { value: "verify_on_edit", label: "边做边验" },
                  { value: "tdd", label: "测试先行" },
                  { value: "sdd", label: "规格先行" },
                ]}
                onChange={(execution) => void patchEditingRhythm({ execution })}
              />

              <DimensionOptionRow<RhythmEffort>
                label="思考强度"
                value={editingRhythm.defaultEffort}
                options={[
                  { value: "auto", label: "自动" },
                  { value: "low", label: "低" },
                  { value: "medium", label: "中" },
                  { value: "high", label: "高" },
                ]}
                onChange={(defaultEffort) => void patchEditingRhythm({ defaultEffort })}
              />

              {editingRhythm.workMode !== "solo" ? (
                <>
                  <DimensionOptionRow<RhythmDispatchStrategy>
                    label="怎么派单"
                    value={editingRhythm.dispatchStrategy}
                    options={[
                      { value: "auto", label: "自动" },
                      { value: "parallel", label: "并行" },
                      { value: "pool", label: "自领" },
                      { value: "arena", label: "盲选" },
                    ]}
                    onChange={(dispatchStrategy) => void patchEditingRhythm({ dispatchStrategy })}
                  />

                  <DimensionOptionRow<RhythmModelTier>
                    label="模型档位"
                    value={editingRhythm.modelTier}
                    options={[
                      { value: "auto", label: "自动" },
                      { value: "light", label: "轻量" },
                      { value: "balanced", label: "均衡" },
                      { value: "heavy", label: "旗舰" },
                    ]}
                    onChange={(modelTier) => void patchEditingRhythm({ modelTier })}
                  />

                  <DimensionOptionRow<RhythmVerification>
                    label="结束验收"
                    value={editingRhythm.verification}
                    options={[
                      { value: "auto", label: "自动" },
                      { value: "none", label: "不需要" },
                      { value: "auto_check", label: "自动校验" },
                      { value: "independent_review", label: "独立验收" },
                    ]}
                    onChange={(verification) => void patchEditingRhythm({ verification })}
                  />
                </>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 p-2">
            <div className="flex items-center justify-between px-1.5 pt-0.5">
              <span className="text-[12px] font-semibold text-[var(--ink-secondary)]">工作流节奏</span>
              <button
                type="button"
                onClick={() => void handleCreateCustomRhythm()}
                className="tp-press inline-flex items-center gap-0.5 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[11.5px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none focus:outline-none transition-colors"
              >
                <Plus size={11.5} />
                <span>新建</span>
              </button>
            </div>

            <div className="flex max-h-[304px] flex-col gap-0.5 overflow-y-auto">
              {localRhythms.map((rhythm) => {
                const isSelected = armedRhythmId === rhythm.id;
                const subtitle = describeRhythmSubtitle(rhythm);
                return (
                  <div
                    key={rhythm.id}
                    className={cn(
                      "group/rhythm flex items-center justify-between gap-1 rounded-[9px] pr-1 transition-colors",
                      isSelected ? "bg-[var(--bg-raised)]" : "hover:bg-[var(--bg-hover)]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onChangeArmedRhythm(isSelected ? null : rhythm.id);
                        setRhythmAnchor(null);
                      }}
                      className="flex min-w-0 flex-1 flex-col border-0 bg-transparent px-2 py-1.5 text-left cursor-pointer outline-none focus:outline-none"
                    >
                      <span
                        className={cn(
                          "truncate text-[12.5px] text-[var(--ink-primary)]",
                          isSelected && "font-medium",
                        )}
                      >
                        {rhythm.name}
                      </span>
                      <span className="truncate text-[11px] text-[var(--ink-tertiary)]">{subtitle}</span>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        title={`调整「${rhythm.name}」参数`}
                        aria-label={`编辑 ${rhythm.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingRhythmId(rhythm.id);
                          setEditingNameDraft(rhythm.name);
                        }}
                        className="tp-press flex h-6 w-6 items-center justify-center rounded-md border-0 bg-transparent p-0 text-[var(--ink-tertiary)] opacity-0 group-hover/rhythm:opacity-100 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer outline-none focus:outline-none transition-opacity"
                      >
                        <SlidersHorizontal size={12} />
                      </button>
                      {isSelected ? (
                        <span className="inline-flex w-4 items-center justify-center text-[var(--ink-primary)]">
                          <Check size={13} strokeWidth={2.25} />
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>

            {group ? (
              <>
                <div style={{ height: 0.5, background: "var(--edge-hairline)" }} />
                <div className="flex items-start justify-between gap-2.5 px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] font-medium text-[var(--ink-primary)]">
                      执行前确认方案
                    </div>
                    <div className="mt-0.5 text-[10.5px] leading-[1.4] text-[var(--ink-tertiary)]">
                      开启后先出方案/派单卡，确认后再开工
                    </div>
                  </div>
                  <div className="shrink-0 pt-0.5">
                    <Switch
                      checked={Boolean(group.requirePlanApproval)}
                      onChange={(checked) =>
                        void onUpdateGroup(group.id, { requirePlanApproval: checked })
                      }
                    />
                  </div>
                </div>
              </>
            ) : null}
          </div>
        )}
      </FloatingPopoverShell>
    </>
  );

  /* ======================================================================== */
  /* BOT DM COMPOSER CONTROLS                                                 */
  /* ======================================================================== */
  if (!group && dmBot) {
    const family = detectModelFamily(dmBot.model, dmBot.engine);
    const effortText = formatEffortLabel(dmBot.effortLevel);
    return (
      <>
        <button
          type="button"
          title={`切换 ${dmBot.name} 模型与思考强度`}
          className={BORDERLESS_CONTROL_CLS}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setDmModelAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
          }}
        >
          <ModelFamilyIcon family={family} size={12.5} />
          <span className="max-w-[180px] truncate">
            {dmModelLabel} · {effortText}
          </span>
          <ChevronDown size={11} className="opacity-65" />
        </button>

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
    return (
      <>
        {/* 1. Recipient / Model Matching Trigger */}
        <button
          type="button"
          title="选择发送路由：按模型匹配、按成员或指定群内模型"
          className={BORDERLESS_CONTROL_CLS}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setRoutingAnchor((curr) => (curr ? null : { x: r.left, y: r.top }));
          }}
        >
          {currentRouting === "auto" ? (
            <>
              <Sparkles size={12.5} className="shrink-0" />
              <span>按模型匹配</span>
            </>
          ) : currentRouting === "by_member" ? (
            <>
              <Users size={12.5} className="shrink-0" />
              <span>按成员</span>
            </>
          ) : selectedModelRoutingMeta ? (
            <>
              <ModelFamilyIcon family={selectedModelRoutingMeta.family} size={12.5} />
              <span className="max-w-[152px] truncate">{selectedModelRoutingMeta.label}</span>
            </>
          ) : (
            <>
              <Sparkles size={12.5} className="shrink-0" />
              <span>按模型匹配</span>
            </>
          )}
          <ChevronDown size={11} className="opacity-65" />
        </button>

        {renderSharedControls()}

        {/* Group Recipient / Room Models Floating Menu (288px) */}
        <FloatingPopoverShell
          open={Boolean(routingAnchor)}
          anchor={routingAnchor}
          width={288}
          ariaLabel="发送与模型匹配方式"
          onClose={() => setRoutingAnchor(null)}
        >
          <div className="flex flex-col gap-0.5 p-1.5">
            {/* Option 1: 按模型匹配 */}
            <button
              type="button"
              onClick={() => {
                void onUpdateGroup(group.id, { recipientRouting: "auto" });
                setRoutingAnchor(null);
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-2 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                currentRouting === "auto"
                  ? "bg-[var(--bg-raised)]"
                  : "bg-transparent hover:bg-[var(--bg-hover)]",
              )}
            >
              <span className="flex min-w-0 items-start gap-2">
                <Sparkles size={13.5} className="mt-0.5 shrink-0 text-[var(--ink-secondary)]" />
                <span className="flex min-w-0 flex-col">
                  <span
                    className={cn(
                      "text-[12.5px] text-[var(--ink-primary)]",
                      currentRouting === "auto" && "font-medium",
                    )}
                  >
                    按模型匹配
                  </span>
                  <span className="text-[11px] text-[var(--ink-tertiary)]">自动匹配当前空闲成员</span>
                </span>
              </span>
              <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                {currentRouting === "auto" ? <Check size={13} strokeWidth={2.25} /> : null}
              </span>
            </button>

            {/* Option 2: 按成员 (NEVER list individual members here) */}
            <button
              type="button"
              onClick={() => {
                void onUpdateGroup(group.id, { recipientRouting: "by_member" });
                setRoutingAnchor(null);
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-2 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                currentRouting === "by_member"
                  ? "bg-[var(--bg-raised)]"
                  : "bg-transparent hover:bg-[var(--bg-hover)]",
              )}
            >
              <span className="flex min-w-0 items-start gap-2">
                <Users size={13.5} className="mt-0.5 shrink-0 text-[var(--ink-secondary)]" />
                <span className="flex min-w-0 flex-col">
                  <span
                    className={cn(
                      "text-[12.5px] text-[var(--ink-primary)]",
                      currentRouting === "by_member" && "font-medium",
                    )}
                  >
                    按成员
                  </span>
                  <span className="text-[11px] text-[var(--ink-tertiary)]">
                    按 @成员、回复或群默认成员发送
                  </span>
                </span>
              </span>
              <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                {currentRouting === "by_member" ? <Check size={13} strokeWidth={2.25} /> : null}
              </span>
            </button>

            {/* Section 3: 群内模型 */}
            {groupedRoomModels.length > 0 ? (
              <>
                <div style={{ height: 0.5, background: "var(--edge-hairline)", margin: "4px 6px" }} />
                <div className="px-2.5 pt-0.5 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
                  群内模型
                </div>

                <div className="flex max-h-[220px] flex-col gap-0.5 overflow-y-auto">
                  {groupedRoomModels.map((entry) => {
                    const isSelected = currentRouting.toLowerCase() === `model:${entry.normKey}`;
                    return (
                      <button
                        key={entry.normKey}
                        type="button"
                        onClick={() => {
                          void onUpdateGroup(group.id, { recipientRouting: `model:${entry.modelId}` });
                          setRoutingAnchor(null);
                        }}
                        className={cn(
                          "flex w-full flex-col gap-1 rounded-[9px] border-0 px-2.5 py-2 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                          isSelected
                            ? "bg-[var(--bg-raised)]"
                            : "bg-transparent hover:bg-[var(--bg-hover)]",
                        )}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <ModelFamilyIcon family={entry.family} size={13} />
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
            ) : null}
          </div>
        </FloatingPopoverShell>
      </>
    );
  }

  return null;
}
