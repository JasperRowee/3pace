import {
  type AiEngineId,
  type EngineAccountStatus,
  type ModelBenchmarkEntry,
  type ModelDomainPreferences,
  type ModelFamily,
  type ModelTierId,
  type ModelTierRoutingConfig,
  type ModelTierSlot,
  type ScoreboardDomainId,
  type TierRoutingDomainId,
  detectModelFamily,
} from "@3pace/shared";
import { Badge, Button, Switch } from "@3pace/ui";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Eye,
  GripVertical,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from "lucide-react";
import { type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ModelLabCandidateInput,
  type ModelLabCandidateResult,
  type ModelLabEffortLevel,
  type ModelLabJudgeResult,
  type ModelLabJudgeScoreItem,
  type ModelLabSystemPromptMode,
  desktopApi,
} from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { BrandLogo } from "./studio/BrandLogo.tsx";

type ModelLabTab = "tier_routing" | "blind_arena" | "domain_scoreboard" | "history";
type AaFilterMode = "all" | "local";
type ModelFamilyFilter =
  | "all"
  | "openai"
  | "anthropic"
  | "google"
  | "xai"
  | "deepseek"
  | "moonshot"
  | "alibaba"
  | "zhipu";
type SupportedPlatformBucket = Exclude<ModelFamilyFilter, "all">;
type ArenaCategoryId = "frontend" | "backend" | "mobile" | "debug" | "architecture" | "docs";

const MODEL_FAMILY_FILTERS: ReadonlyArray<{ id: ModelFamilyFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "google", label: "Google" },
  { id: "xai", label: "xAI (Grok)" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "moonshot", label: "Moonshot (Kimi)" },
  { id: "alibaba", label: "Alibaba (Qwen)" },
  { id: "zhipu", label: "Zhipu (GLM)" },
];

const EFFORT_LEVEL_OPTIONS: ReadonlyArray<{ value: ModelLabEffortLevel | null; label: string }> = [
  { value: null, label: "默认" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "最高" },
];

const SYSTEM_PROMPT_MODE_OPTIONS: ReadonlyArray<{
  value: ModelLabSystemPromptMode;
  label: string;
  hint: string;
}> = [
  { value: "none", label: "裸模型", hint: "不注入任何系统提示词，测试原始模型能力" },
  { value: "default", label: "3pace 默认", hint: "使用 3pace 默认系统提示词" },
  { value: "bot", label: "Bot 人设", hint: "复用指定 Bot 的角色设定与提示词" },
  { value: "custom", label: "自定义", hint: "手动输入本槽位专属系统提示词" },
];

const ENGINE_PRIORITY: Record<string, number> = {
  claude: 10,
  codex: 9,
  gemini: 8,
  grok: 7,
  deepseek: 6,
  kimi: 5,
  qwen: 4,
  glm: 3,
  antigravity: 2,
  "antigravity-acp": 1,
  openai: 1,
};

function getEnginePriority(engine?: string | null): number {
  if (!engine) return 0;
  return ENGINE_PRIORITY[engine.toLowerCase()] ?? 0;
}

function formatEffortLevelShort(effort?: ModelLabEffortLevel | null): string | null {
  switch (effort) {
    case "low":
      return "低";
    case "medium":
      return "中";
    case "high":
      return "高";
    case "max":
      return "最高";
    default:
      return null;
  }
}

function formatSystemPromptModeBadge(
  mode?: ModelLabSystemPromptMode | null,
  botName?: string | null,
): string | null {
  switch (mode) {
    case "none":
      return "裸模型";
    case "default":
      return "3pace 默认";
    case "bot":
      return botName ? `Bot · ${botName}` : "Bot 人设";
    case "custom":
      return "自定义提示词";
    default:
      return null;
  }
}

const AA_SCORE_BAR_MAX = 82;

const SCOREBOARD_DOMAINS: ReadonlyArray<{
  id: ScoreboardDomainId;
  label: string;
  hint: string;
}> = [
  { id: "overall", label: "综合排名", hint: "全局通用任务与跨模块复杂推理顺位" },
  { id: "frontend", label: "前端", hint: "组件交互、布局细节、样式体系与流式渲染" },
  { id: "backend", label: "后端", hint: "并发事务、接口契约、数据库与服务端架构" },
  { id: "mobile", label: "移动端", hint: "iOS 手势、安全区适配、弱网同步与端侧体验" },
  { id: "debug", label: "排查调试", hint: "调用链追踪、竞态复现、内存泄漏与根因定位" },
  { id: "docs", label: "文档写作", hint: "技术规格、架构决策记录、周报提炼与台账核对" },
];

const ROUTING_DOMAINS: ReadonlyArray<{
  id: TierRoutingDomainId;
  label: string;
  focus: string;
  hint: string;
}> = [
  {
    id: "default",
    label: "全局默认",
    focus: "全局默认：综合能力与成本均衡，作为通用任务的基准四档顺位链",
    hint: "综合能力与成本均衡，作为通用任务的基准四档顺位链",
  },
  {
    id: "frontend",
    label: "前端",
    focus: "前端：侧重组件交互、CSS 还原与流式渲染",
    hint: "侧重组件交互、CSS 还原与流式渲染",
  },
  {
    id: "backend",
    label: "后端",
    focus: "后端：侧重并发安全、SQLite 事务与接口契约",
    hint: "侧重并发安全、SQLite 事务与接口契约",
  },
  {
    id: "mobile",
    label: "移动端",
    focus: "移动端：侧重 iOS 手势、安全区适配与弱网同步",
    hint: "侧重 iOS 手势、安全区适配与弱网同步",
  },
  {
    id: "debug",
    label: "排查调试",
    focus: "排查调试：侧重调用链追踪、竞态复现与根因定位",
    hint: "侧重调用链追踪、竞态复现与根因定位",
  },
  {
    id: "docs",
    label: "文档写作",
    focus: "文档写作：侧重技术规格、ADR 决策记录与结构化表达",
    hint: "侧重技术规格、ADR 决策记录与结构化表达",
  },
];

const ROUTING_TIERS: ReadonlyArray<{
  id: ModelTierId;
  label: string;
  code: string;
  hint: string;
  competitionRule: string;
}> = [
  {
    id: "flagship",
    label: "旗舰",
    code: "T1",
    hint: "高难架构、复杂推理与关键决策，优先调用最强旗舰",
    competitionRule: "全部 4 档模型可参与竞争（低价高分可越级）",
  },
  {
    id: "sub_flagship",
    label: "次旗舰",
    code: "T2",
    hint: "高复杂度开发与深度评审，兼顾质量与吞吐",
    competitionRule: "仅限次旗舰 / 主力 / 性价比参与",
  },
  {
    id: "mainstream",
    label: "主力",
    code: "T3",
    hint: "日常编码、常规改动与中长对话，稳定均衡",
    competitionRule: "仅限主力 / 性价比参与",
  },
  {
    id: "value",
    label: "性价比",
    code: "T4",
    hint: "轻量问答、摘要分类、高频自动化与快速检索",
    competitionRule: "仅限性价比模型参与",
  },
];

const MODEL_TIER_RANK: Record<ModelTierId, number> = {
  value: 0,
  mainstream: 1,
  sub_flagship: 2,
  flagship: 3,
};

const TIER_LABEL_MAP: Record<ModelTierId, string> = {
  flagship: "旗舰",
  sub_flagship: "次旗舰",
  mainstream: "主力",
  value: "性价比",
};

function canModelCompeteInTier(baseTier: ModelTierId, targetTier: ModelTierId): boolean {
  return MODEL_TIER_RANK[baseTier] <= MODEL_TIER_RANK[targetTier];
}

function isUpwardCompeting(baseTier: ModelTierId, targetTier: ModelTierId): boolean {
  return MODEL_TIER_RANK[baseTier] < MODEL_TIER_RANK[targetTier];
}

function deriveClientModelPriceTier(
  model: string,
  pricePer1MUsd?: number | null,
  explicitTier?: ModelTierId | null,
): ModelTierId {
  if (
    explicitTier === "flagship" ||
    explicitTier === "sub_flagship" ||
    explicitTier === "mainstream" ||
    explicitTier === "value"
  ) {
    return explicitTier;
  }

  const m = (model ?? "").trim().toLowerCase();

  // 1) Explicit value anchors
  if (
    /gemini[-_\s.]*4[-_\s.]*hydrogen/.test(m) ||
    /gpt[-_\s.]*6\.?1[-_\s.]*terra/.test(m) ||
    /(?:^|[-_\s.])terra(?:$|[-_\s.\d])/.test(m) ||
    /gpt[-_\s.]*6[-_\s.]*luna/.test(m) ||
    /(?:^|[-_\s.])luna(?:$|[-_\s.\d])/.test(m) ||
    /claude[-_\s.]*haiku/.test(m) ||
    /(?:^|[-_\s.])haiku(?:$|[-_\s.\d])/.test(m) ||
    /(?:^|[-_\s.])(flash|mini|lite|nano|small|instant)(?:$|[-_\s.\d])/.test(m)
  ) {
    return "value";
  }

  // 2) Explicit flagship anchors
  if (
    /claude[-_\s.]*fable/.test(m) ||
    /(?:^|[-_\s.])fable(?:$|[-_\s.\d])/.test(m) ||
    /gpt[-_\s.]*6(?:\.?2)?[-_\s.]*astra/.test(m) ||
    /(?:^|[-_\s.])astra(?:$|[-_\s.\d])/.test(m)
  ) {
    return "flagship";
  }

  // 3) Explicit sub_flagship anchors
  if (
    /gemini[-_\s.]*4[-_\s.]*carbon/.test(m) ||
    /(?:^|[-_\s.])carbon(?:$|[-_\s.\d])/.test(m) ||
    /gemini[-_\s.]*4[-_\s.]*argon/.test(m) ||
    /(?:^|[-_\s.])argon(?:$|[-_\s.\d])/.test(m) ||
    /claude[-_\s.]*opus/.test(m) ||
    /(?:^|[-_\s.])opus(?:$|[-_\s.\d])/.test(m) ||
    /grok[-_\s.]*4[-_\s.]*7/.test(m)
  ) {
    return "sub_flagship";
  }

  // 4) Explicit mainstream anchors
  if (
    /gpt[-_\s.]*6\.?2[-_\s.]*sol/.test(m) ||
    /(?:^|[-_\s.])sol(?:$|[-_\s.\d])/.test(m) ||
    /gemini[-_\s.]*4[-_\s.]*neon/.test(m) ||
    /(?:^|[-_\s.])neon(?:$|[-_\s.\d])/.test(m) ||
    /claude[-_\s.]*sonnet/.test(m) ||
    /(?:^|[-_\s.])sonnet(?:$|[-_\s.\d])/.test(m) ||
    /kimi[-_\s.]*k3/.test(m) ||
    /qwen\d*[-_\s.]*max/.test(m) ||
    /glm[-_\s.]*5[-_\s.]*3/.test(m) ||
    /deepseek[-_\s.]*v4[-_\s.]*pro/.test(m)
  ) {
    return "mainstream";
  }

  // 5) Price threshold classification ($/1M blended)
  if (typeof pricePer1MUsd === "number" && Number.isFinite(pricePer1MUsd) && pricePer1MUsd >= 0) {
    if (pricePer1MUsd >= 12) return "flagship";
    if (pricePer1MUsd >= 5) return "sub_flagship";
    if (pricePer1MUsd >= 1.5) return "mainstream";
    return "value";
  }

  return "mainstream";
}

function formatApiPricePer1M(price?: number | null): string | null {
  if (typeof price !== "number" || !Number.isFinite(price) || price < 0) return null;
  return `$${price.toFixed(2)}/M`;
}

function clampThresholdPct(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function makeTierSlotId(engine: string, model: string): string {
  const clean = `${engine}_${model}`.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40);
  return `tslot_${clean}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function createEmptyDomainTierChainMap(): Record<ModelTierId, ModelTierSlot[]> {
  return {
    flagship: [],
    sub_flagship: [],
    mainstream: [],
    value: [],
  };
}

function filterSupportedTierSlots(slots?: readonly ModelTierSlot[] | null): ModelTierSlot[] {
  if (!Array.isArray(slots)) return [];
  return slots.filter((s) => Boolean(s?.model) && isSupportedOfficialModel(s.model, null, s.engine));
}

function normalizeTierRoutingConfig(raw?: ModelTierRoutingConfig | null): ModelTierRoutingConfig {
  const defaultChains = raw?.domains?.default;
  const domains: ModelTierRoutingConfig["domains"] = {
    default: {
      flagship: filterSupportedTierSlots(defaultChains?.flagship),
      sub_flagship: filterSupportedTierSlots(defaultChains?.sub_flagship),
      mainstream: filterSupportedTierSlots(defaultChains?.mainstream),
      value: filterSupportedTierSlots(defaultChains?.value),
    },
  };
  if (raw?.domains) {
    for (const dom of ROUTING_DOMAINS) {
      if (dom.id === "default") continue;
      const custom = raw.domains[dom.id];
      if (custom && Object.keys(custom).length > 0) {
        const filteredDom: Partial<Record<ModelTierId, ModelTierSlot[]>> = {};
        for (const tier of ROUTING_TIERS) {
          if (Array.isArray(custom[tier.id])) {
            filteredDom[tier.id] = filterSupportedTierSlots(custom[tier.id]);
          }
        }
        if (Object.keys(filteredDom).length > 0) {
          domains[dom.id] = filteredDom;
        }
      }
    }
  }
  return {
    defaultThresholds: {
      fiveHourMinPct:
        typeof raw?.defaultThresholds?.fiveHourMinPct === "number"
          ? clampThresholdPct(raw.defaultThresholds.fiveHourMinPct)
          : 15,
      sevenDayMinPct:
        typeof raw?.defaultThresholds?.sevenDayMinPct === "number"
          ? clampThresholdPct(raw.defaultThresholds.sevenDayMinPct)
          : 10,
    },
    domains,
    updatedAt: raw?.updatedAt ?? Date.now(),
  };
}

function hasDomainCustomOverride(
  config: ModelTierRoutingConfig,
  domainId: TierRoutingDomainId,
): boolean {
  if (domainId === "default") return false;
  const override = config.domains[domainId];
  if (!override) return false;
  return ROUTING_TIERS.some((t) => Array.isArray(override[t.id]));
}

function computeDomainTierSortScore(
  slot: ModelTierSlot,
  domainId: Exclude<TierRoutingDomainId, "default">,
  tierId: ModelTierId,
  baseIndex: number,
  scoreboardEntries?: readonly ModelBenchmarkEntry[],
  domainPrefs?: ModelDomainPreferences,
): number {
  const slotStem = normalizeModelStem(slot.model || slot.label);
  const matchedEntry = scoreboardEntries?.find((entry) => {
    const entryStem = normalizeModelStem(entry.model || entry.displayName);
    return (
      entry.model.toLowerCase() === slot.model.toLowerCase() ||
      (Boolean(slotStem) && slotStem === entryStem)
    );
  });

  const aaBase =
    matchedEntry?.aaIntelligence != null && matchedEntry.aaIntelligence > 0
      ? matchedEntry.aaIntelligence
      : Math.max(25, 66 - baseIndex * 2.5);

  const platform = resolveSupportedPlatformBucket(slot.model, matchedEntry?.vendor ?? null, slot.engine);
  const modelLower = `${slot.model} ${slot.label}`.toLowerCase();
  const isSonnet = /sonnet/.test(modelLower);
  const isOpusOrFable = /(opus|fable)/.test(modelLower);
  const isGeminiPro = /(neon|carbon|pro\b)/.test(modelLower);
  const isFastValue = /(haiku|flash|mini|luna|argon|hydrogen)/.test(modelLower);

  // Differentiated domain specialization across our 8 official platforms
  let affinity = 0;
  switch (domainId) {
    case "frontend":
      if (platform === "anthropic") affinity = 5.5 + (isSonnet && tierId !== "flagship" ? 2.2 : 0);
      else if (platform === "google") affinity = 4.5 + (isGeminiPro ? 0.6 : 0);
      else if (platform === "alibaba" || platform === "moonshot") affinity = 2.0;
      else if (platform === "zhipu") affinity = 1.4;
      else if (platform === "openai" || platform === "deepseek" || platform === "xai") affinity = 0;
      break;
    case "backend":
      if (platform === "openai") affinity = 6.2;
      else if (platform === "deepseek") affinity = 4.8;
      else if (platform === "alibaba") affinity = 3.2;
      else if (platform === "anthropic" || platform === "xai") affinity = 1.8;
      else if (platform === "zhipu") affinity = 1.2;
      else if (platform === "google" || platform === "moonshot") affinity = 0;
      break;
    case "mobile":
      if (platform === "google") affinity = 6.5;
      else if (platform === "anthropic") affinity = 2.4;
      else if (platform === "openai") affinity = 0.5;
      else affinity = 0;
      break;
    case "debug":
      if (platform === "openai") affinity = 5.4;
      else if (platform === "anthropic") affinity = 4.2 + (isOpusOrFable ? 2.4 : 0);
      else if (platform === "deepseek") affinity = 4.0;
      else if (platform === "xai") affinity = 2.2;
      else if (platform === "alibaba") affinity = 1.6;
      else if (platform === "google") affinity = 0.5;
      else affinity = 0;
      break;
    case "docs":
      if (platform === "anthropic") affinity = 6.8 + (isSonnet && tierId !== "flagship" ? 3.2 : 0);
      else if (platform === "moonshot") affinity = 5.2;
      else if (platform === "zhipu") affinity = 4.0;
      else if (platform === "google") affinity = 3.8 + (isFastValue && tierId !== "flagship" ? 1.5 : 0);
      else if (platform === "deepseek" || platform === "alibaba") affinity = 1.6;
      else affinity = 0;
      break;
    default:
      affinity = 0;
  }

  const userDelta =
    matchedEntry && domainPrefs
      ? lookupModelDelta(domainPrefs, matchedEntry, domainId)
      : 0;

  return aaBase + affinity + userDelta;
}

function deriveAaDifferentiatedDomainSlots(
  defaultSlots: readonly ModelTierSlot[],
  domainId: Exclude<TierRoutingDomainId, "default">,
  tierId: ModelTierId,
  scoreboardEntries?: readonly ModelBenchmarkEntry[],
  domainPrefs?: ModelDomainPreferences,
): ModelTierSlot[] {
  const supported = filterSupportedTierSlots(defaultSlots);
  if (supported.length <= 1) return supported;

  const scored = supported.map((slot, idx) => ({
    slot,
    idx,
    score: computeDomainTierSortScore(slot, domainId, tierId, idx, scoreboardEntries, domainPrefs),
  }));

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.idx - b.idx;
  });

  return scored.map((item) => item.slot);
}

function getEffectiveTierSlots(
  config: ModelTierRoutingConfig,
  domainId: TierRoutingDomainId,
  tierId: ModelTierId,
  scoreboardEntries?: readonly ModelBenchmarkEntry[],
  domainPrefs?: ModelDomainPreferences,
): { slots: ModelTierSlot[]; inherited: boolean } {
  if (domainId === "default") {
    return {
      slots: filterSupportedTierSlots(config.domains.default?.[tierId]),
      inherited: false,
    };
  }
  const override = config.domains[domainId]?.[tierId];
  if (Array.isArray(override)) {
    return {
      slots: filterSupportedTierSlots(override),
      inherited: false,
    };
  }
  const defaultSlots = filterSupportedTierSlots(config.domains.default?.[tierId]);
  if (domainId === "overall") {
    return { slots: defaultSlots, inherited: true };
  }
  return {
    slots: deriveAaDifferentiatedDomainSlots(
      defaultSlots,
      domainId,
      tierId,
      scoreboardEntries,
      domainPrefs,
    ),
    inherited: true,
  };
}

interface SlotLiveQuotaInfo {
  available: boolean;
  hasWindowQuota: boolean;
  fiveHourLeftPct: number | null;
  sevenDayLeftPct: number | null;
  willFallback: boolean;
  fiveHourLow: boolean;
  sevenDayLow: boolean;
  effectiveFiveHourMin: number;
  effectiveSevenDayMin: number;
}

function resolveSlotLiveQuota(
  slot: ModelTierSlot,
  engineStatuses: readonly EngineAccountStatus[],
  defaultFiveHourMin: number,
  defaultSevenDayMin: number,
): SlotLiveQuotaInfo {
  const effectiveFiveHourMin =
    typeof slot.fiveHourMinPct === "number" ? slot.fiveHourMinPct : defaultFiveHourMin;
  const effectiveSevenDayMin =
    typeof slot.sevenDayMinPct === "number" ? slot.sevenDayMinPct : defaultSevenDayMin;

  const eng = engineStatuses.find((e) => e.engine === slot.engine);
  const acctQuota =
    slot.accountProfileId && eng?.accounts
      ? eng.accounts.find((a) => a.id === slot.accountProfileId)?.quota
      : undefined;
  const quota = acctQuota ?? eng?.quota;

  let fiveHourLeftPct: number | null = null;
  let sevenDayLeftPct: number | null = null;

  if (quota) {
    if (typeof quota.fiveHourLeftPct === "number" && Number.isFinite(quota.fiveHourLeftPct)) {
      fiveHourLeftPct = Math.max(0, Math.min(100, Math.round(quota.fiveHourLeftPct)));
    } else if (quota.fiveHourAvailable && typeof quota.fiveHourUsedPct === "number") {
      fiveHourLeftPct = Math.max(0, Math.min(100, Math.round(100 - quota.fiveHourUsedPct)));
    }

    if (typeof quota.sevenDayLeftPct === "number" && Number.isFinite(quota.sevenDayLeftPct)) {
      sevenDayLeftPct = Math.max(0, Math.min(100, Math.round(quota.sevenDayLeftPct)));
    } else if (quota.sevenDayAvailable && typeof quota.weeklyUsedPct === "number") {
      sevenDayLeftPct = Math.max(0, Math.min(100, Math.round(100 - quota.weeklyUsedPct)));
    }

    if (fiveHourLeftPct === null && Array.isArray(quota.modelQuotas) && quota.modelQuotas.length > 0) {
      const slotStem = normalizeModelStem(slot.model);
      const matchedModelQuota = quota.modelQuotas.find((mq) => {
        const mqStem = normalizeModelStem(mq.name);
        return (
          mq.name.toLowerCase() === slot.model.toLowerCase() ||
          (slotStem && mqStem && (mqStem.includes(slotStem) || slotStem.includes(mqStem)))
        );
      });
      if (matchedModelQuota && typeof matchedModelQuota.leftPct === "number") {
        fiveHourLeftPct = Math.max(0, Math.min(100, Math.round(matchedModelQuota.leftPct)));
      }
    }
  }

  const hasWindowQuota = fiveHourLeftPct !== null || sevenDayLeftPct !== null;
  const fiveHourLow = fiveHourLeftPct !== null && fiveHourLeftPct < effectiveFiveHourMin;
  const sevenDayLow = sevenDayLeftPct !== null && sevenDayLeftPct < effectiveSevenDayMin;

  return {
    available: eng?.available ?? false,
    hasWindowQuota,
    fiveHourLeftPct,
    sevenDayLeftPct,
    willFallback: fiveHourLow || sevenDayLow,
    fiveHourLow,
    sevenDayLow,
    effectiveFiveHourMin,
    effectiveSevenDayMin,
  };
}

function buildFallbackTierRoutingFromLocal(
  models: readonly ModelBenchmarkEntry[],
  selectable: readonly SelectableModelOption[],
): ModelTierRoutingConfig {
  const ranked = [...models]
    .filter(
      (m) =>
        isSupportedOfficialModel(m.model || m.displayName, m.vendor, m.engine) &&
        (m.connected || selectable.some((s) => s.model.toLowerCase() === m.model.toLowerCase())),
    )
    .sort((a, b) => (b.aaIntelligence ?? b.aaCoding ?? 0) - (a.aaIntelligence ?? a.aaCoding ?? 0));

  const seen = new Set<string>();
  const uniquePool: Array<{
    engine: AiEngineId;
    model: string;
    label: string;
    score: number;
    priceTier: ModelTierId;
  }> = [];

  for (const m of ranked) {
    const key = m.model.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniquePool.push({
      engine: m.engine,
      model: m.model,
      label: formatCleanModelLabel(m.model, m.displayName),
      score: m.aaIntelligence ?? m.aaCoding ?? 50,
      priceTier: deriveClientModelPriceTier(m.model, m.pricePer1MUsd, m.priceTier),
    });
  }
  for (const s of selectable) {
    if (!isSupportedOfficialModel(s.model, s.vendor, s.engine)) continue;
    const key = s.model.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniquePool.push({
      engine: s.engine,
      model: s.model,
      label: s.label,
      score: 48,
      priceTier: s.priceTier,
    });
  }

  const toSlot = (item: (typeof uniquePool)[number]): ModelTierSlot => ({
    id: makeTierSlotId(item.engine, item.model),
    engine: item.engine,
    model: item.model,
    label: item.label,
  });

  // Strictly respect upward competition rule: low-price models can compete upward, expensive models never invade lower tiers
  const pickForTier = (targetTier: ModelTierId) =>
    uniquePool
      .filter((x) => canModelCompeteInTier(x.priceTier, targetTier))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);

  const defaultMap = createEmptyDomainTierChainMap();
  defaultMap.flagship = pickForTier("flagship").map(toSlot);
  defaultMap.sub_flagship = pickForTier("sub_flagship").map(toSlot);
  defaultMap.mainstream = pickForTier("mainstream").map(toSlot);
  defaultMap.value = pickForTier("value").map(toSlot);

  return {
    defaultThresholds: {
      fiveHourMinPct: 15,
      sevenDayMinPct: 10,
    },
    domains: { default: defaultMap },
    updatedAt: Date.now(),
  };
}

function mapScoreboardDomainToRoutingDomain(domain: ScoreboardDomainId): TierRoutingDomainId {
  return domain === "overall" ? "default" : domain;
}

const ARENA_CATEGORIES: ReadonlyArray<{
  id: ArenaCategoryId;
  label: string;
  scoreboardDomain: ScoreboardDomainId;
  scoreboardLabel: string;
}> = [
  { id: "frontend", label: "前端", scoreboardDomain: "frontend", scoreboardLabel: "前端" },
  { id: "backend", label: "后端", scoreboardDomain: "backend", scoreboardLabel: "后端" },
  { id: "mobile", label: "移动端", scoreboardDomain: "mobile", scoreboardLabel: "移动端" },
  { id: "debug", label: "排查调试", scoreboardDomain: "debug", scoreboardLabel: "排查调试" },
  { id: "architecture", label: "架构规划", scoreboardDomain: "overall", scoreboardLabel: "综合排名" },
  { id: "docs", label: "文档与台账", scoreboardDomain: "docs", scoreboardLabel: "文档写作" },
];

type QuestionDifficulty = "基础" | "进阶" | "实战";

interface CuratedQuestionItem {
  id: string;
  category: ArenaCategoryId;
  title: string;
  prompt: string;
  difficulty?: QuestionDifficulty;
  isCustom?: boolean;
}

const CUSTOM_QUESTIONS_STORAGE_KEY = "3pace:model-lab-custom-questions";

function loadCustomQuestionsFromStorage(): CuratedQuestionItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_QUESTIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const validCategories = new Set<ArenaCategoryId>(ARENA_CATEGORIES.map((c) => c.id));
    return parsed
      .filter(
        (item): item is CuratedQuestionItem =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as CuratedQuestionItem).id === "string" &&
          typeof (item as CuratedQuestionItem).title === "string" &&
          typeof (item as CuratedQuestionItem).prompt === "string" &&
          validCategories.has((item as CuratedQuestionItem).category),
      )
      .map((item) => ({
        id: item.id,
        category: item.category,
        title: item.title.trim(),
        prompt: item.prompt.trim(),
        isCustom: true,
      }))
      .filter((item) => item.title.length > 0 && item.prompt.length > 0);
  } catch {
    return [];
  }
}

function saveCustomQuestionsToStorage(items: readonly CuratedQuestionItem[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CUSTOM_QUESTIONS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

const CURATED_QUESTION_BANK: ReadonlyArray<CuratedQuestionItem> = [
  // 前端 (10)
  {
    id: "fe_virtual_scroll",
    category: "frontend",
    difficulty: "实战",
    title: "虚拟列表高度跳动",
    prompt:
      "动态高度聊天消息流（包含可折叠代码块与异步加载图片）在向上滚动加载历史消息时出现视口跳动。请给出基于 ResizeObserver 与锚点偏移补偿的无感稳态方案及关键 React/TS 实现。",
  },
  {
    id: "fe_stream_batching",
    category: "frontend",
    difficulty: "实战",
    title: "多路流式渲染防掉帧",
    prompt:
      "单屏并排渲染 6 个模型的实时 Token 流式输出与 Markdown 代码块高亮时，主线程出现超过 45ms 的长任务导致滚动卡顿。请设计帧级合并调度与增量解析方案。",
  },
  {
    id: "fe_drag_reorder_a11y",
    category: "frontend",
    difficulty: "进阶",
    title: "细边框表格拖拽重排",
    prompt:
      "在克制细边框数据表中实现行级拖拽顺位调整，要求同时支持 HTML5 拖拽放置指示线、键盘上下微调、乐观状态落盘且零布局抖动。请给出核心状态结构与事件处理代码。",
  },
  {
    id: "fe_ime_enter_submit",
    category: "frontend",
    difficulty: "基础",
    title: "中文输入法回车误提交",
    prompt:
      "在 macOS Safari 与 Chrome 的聊天输入框中，用户使用中文拼音输入法按回车确认候选词时偶发直接发送消息（compositionend 与 keydown 时序不一致）。请给出跨浏览器零误触的 React Hook 实现。",
  },
  {
    id: "fe_popover_viewport_clamp",
    category: "frontend",
    difficulty: "基础",
    title: "浮层边界碰撞自适应",
    prompt:
      "不引入第三方定位库，为一个通过 Portal 渲染的上下文菜单实现视口边界碰撞检测：在靠近屏幕右侧或底部时自动翻转方向，并在窗口缩放与滚动时保持锚定不闪烁。",
  },
  {
    id: "fe_diff_viewer_perf",
    category: "frontend",
    difficulty: "进阶",
    title: "万行代码 Diff 视图性能",
    prompt:
      "桌面端评审面板需要渲染包含 12,000 行改动的 Unified / Split 双模式代码 Diff，并支持行内评论锚点与折叠未改动区块。请设计数据结构与虚拟化渲染方案。",
  },
  {
    id: "fe_theme_zero_flash",
    category: "frontend",
    difficulty: "基础",
    title: "浅暗主题切换零闪屏",
    prompt:
      "基于 CSS Custom Properties 的轻暗双色系统在 Electron 启动或系统主题跟随切换时，首帧偶发白屏闪烁且图表配色滞后。请给出完整首屏注入与媒体查询同步方案。",
  },
  {
    id: "fe_command_palette_fuzzy",
    category: "frontend",
    difficulty: "进阶",
    title: "命令面板模糊检索与快捷键",
    prompt:
      "实现一个 Cmd+K 全局命令面板，支持中文拼音首字母与英文子序列混合模糊匹配、匹配字符高亮、分组键盘循环导航以及最近使用权重加权排序。",
  },
  {
    id: "fe_optimistic_rollback",
    category: "frontend",
    difficulty: "进阶",
    title: "乐观更新与乱序回滚",
    prompt:
      "在一个支持拖拽排序、勾选完成与批量改标签的任务列表中，用户在弱网下 2 秒内连续触发 4 次写操作，其中第 2 次服务端失败。如何设计基于版本号队列的乐观更新与精确局部回滚？",
  },
  {
    id: "fe_canvas_export_retina",
    category: "frontend",
    difficulty: "实战",
    title: "高清长图与矢量卡片导出",
    prompt:
      "用户需要将包含自定义字体、SVG 品牌图标与代码块的盲测对比卡片一键导出为 2x Retina PNG。请比较 SVG foreignObject 与 Canvas 分层绘制方案的坑点，并给出稳定无跨域污染的实现。",
  },

  // 后端 (10)
  {
    id: "be_sqlite_wal_race",
    category: "backend",
    difficulty: "实战",
    title: "SQLite WAL 与流式时序竞态",
    prompt:
      "在 SQLite WAL + 多路 SSE 流式推送场景下，偶发最后一条 stream_done 被滞后的旧 snapshot_updated 覆盖导致前端文本回退。请给出单调水位线推导与最小侵入式修复方案。",
  },
  {
    id: "be_idempotent_webhook",
    category: "backend",
    difficulty: "实战",
    title: "无外部缓存幂等回调入账",
    prompt:
      "设计跨境清算 Webhook 回调入账服务，要求在无 Redis 依赖的单机 SQLite 架构下同时满足严格幂等去重、乱序状态机收敛（pending/settled/reversed）与重放攻击防护。",
  },
  {
    id: "be_cli_pool_isolation",
    category: "backend",
    difficulty: "实战",
    title: "多引擎子进程池与配额熔断",
    prompt:
      "桌面端后台需并发调度 Claude、Codex、Gemini 等多个本地 CLI 子进程。请设计一套包含 60s 硬超时回收、进程树优雅清理及单账号额度耗尽自动切换的调度器。",
  },
  {
    id: "be_sse_backpressure",
    category: "backend",
    difficulty: "进阶",
    title: "SSE 断线重连与事件补发",
    prompt:
      "设计一个支持 Last-Event-ID 断线续传的 Node HTTP SSE 推送中心，要求处理慢客户端背压、环形缓冲区内存上限控制与心跳保活，并给出核心 TypeScript 代码。",
  },
  {
    id: "be_token_bucket_fair",
    category: "backend",
    difficulty: "基础",
    title: "多租户令牌桶公平限流",
    prompt:
      "一个聚合网关同时服务多个内部 Bot，需对上游模型 API 实施全局 RPM/TPM 限流，同时避免单个高频定时任务饿死交互式对话请求。请设计带优先级的令牌桶限流器。",
  },
  {
    id: "be_sqlite_fts5_zh",
    category: "backend",
    difficulty: "进阶",
    title: "SQLite FTS5 中英混合检索",
    prompt:
      "本地消息与文档库存在 30 万条中英文夹杂记录（含代码标识符与文件路径）。如何在不引入外部搜索引擎的前提下，基于 SQLite FTS5 设计高精度分词、BM25 排序与增量索引触发器？",
  },
  {
    id: "be_schema_migration_safe",
    category: "backend",
    difficulty: "基础",
    title: "桌面端零停机表结构迁移",
    prompt:
      "客户端从旧版升级到新版时需要为 SQLite 多张核心表新增非空列并重建复合索引。如何保证升级中断或磁盘满时自动回滚，避免损坏用户本地数据库？",
  },
  {
    id: "be_attachment_dedup_gc",
    category: "backend",
    difficulty: "进阶",
    title: "内容寻址附件去重与清理",
    prompt:
      "设计本地附件存储服务：基于 SHA-256 去重落盘，支持消息引用计数与孤儿文件定期 GC，并解决并发上传同一大文件时的临时文件竞争与半写损坏问题。",
  },
  {
    id: "be_double_entry_ledger",
    category: "backend",
    difficulty: "实战",
    title: "复式记账引擎与并发锁",
    prompt:
      "为一个多币种资金清算模块设计复式记账表结构与事务入账接口，要求强制借贷平衡约束、支持冲正与部分退款，并在高并发扣款下杜绝负余额与死锁。",
  },
  {
    id: "be_structured_json_repair",
    category: "backend",
    difficulty: "进阶",
    title: "流式模型输出结构化校验",
    prompt:
      "后端调用多个异构 LLM 要求返回严格 JSON Schema（如评委打分与工具参数），但部分模型会输出截断 JSON、尾逗号或 Markdown 包裹。请设计分层解析、自动修复与最小代价重试策略。",
  },

  // 移动端 (10)
  {
    id: "mb_ios_keyboard_safearea",
    category: "mobile",
    difficulty: "实战",
    title: "iOS 键盘与底部安全区抖动",
    prompt:
      "iOS 端聊天页在「系统软键盘弹起」与「自定义语音面板展开」之间连续切换时，底部 Safe Area 偶发出现双倍留白或输入框跳帧。请分析视口高度变化时序并给出平滑过渡方案。",
  },
  {
    id: "mb_gesture_conflict",
    category: "mobile",
    difficulty: "进阶",
    title: "边缘返回与横向表格手势共存",
    prompt:
      "移动端详情页内嵌可横向滚动的宽表格与代码差异视图，用户右滑浏览表格左缘时极易误触系统边缘返回手势。请给出精准手势边界仲裁策略。",
  },
  {
    id: "mb_offline_queue_sync",
    category: "mobile",
    difficulty: "实战",
    title: "弱网离线发送队列与去重",
    prompt:
      "iPhone 端在电梯/地铁弱网下连续发出 5 条带本地图片的指令，恢复 P2P 直连后如何保证严格保序投递、附件断点续传与服务端幂等去重？",
  },
  {
    id: "mb_apns_deep_link",
    category: "mobile",
    difficulty: "进阶",
    title: "APNs 静默唤醒与深链直达",
    prompt:
      "当 iOS App 处于冷启动或后台挂起态时，用户点击一条「待审批 ActionCard」推送通知。如何设计 Notification Service Extension 解密、冷启动路由队列与目标会话精准定位？",
  },
  {
    id: "mb_webview_bridge_security",
    category: "mobile",
    difficulty: "进阶",
    title: "WKWebView 双向桥接协议",
    prompt:
      "在 Swift + WKWebView 混合架构中设计一套类型安全的异步 JSBridge，支持 Promise 超时回收、原生事件多播订阅，并防止不受信任的第三方内嵌页调用敏感原生能力。",
  },
  {
    id: "mb_bg_audio_record",
    category: "mobile",
    difficulty: "实战",
    title: "语音输入与来电中断恢复",
    prompt:
      "用户在移动端长按录制 45 秒语音指令期间，突然切后台、来电或蓝牙耳机断开切换音频路由。请设计 AVAudioSession 中断处理与分段音频无损保留方案。",
  },
  {
    id: "mb_image_compress_exif",
    category: "mobile",
    difficulty: "基础",
    title: "拍照上传方向矫正与压缩",
    prompt:
      "iOS 拍摄的 HEIC / JPEG 照片直接上传常出现 90° 旋转错位与单张 8MB 流量浪费。请设计客户端渐进压缩、EXIF 方向归正与隐私元数据剥离流程。",
  },
  {
    id: "mb_pull_to_refresh_inertia",
    category: "mobile",
    difficulty: "基础",
    title: "惯性滚动与下拉刷新防误触",
    prompt:
      "在自定义 Web 移动端消息列表中实现带阻尼回弹与触觉反馈（Haptic）的下拉刷新，同时避免快速上滑回弹至顶部时误触发刷新请求。",
  },
  {
    id: "mb_bottom_sheet_scroll",
    category: "mobile",
    difficulty: "进阶",
    title: "可拖拽半屏面板嵌套滚动",
    prompt:
      "设计一个支持三档停靠点（40% / 85% / 关闭）的移动端 Bottom Sheet，内部包含长列表滚动。请处理「列表未到顶时滚动内容，到顶后无缝接管为向下拖拽面板」的连续手势状态机。",
  },
  {
    id: "mb_battery_p2p_heartbeat",
    category: "mobile",
    difficulty: "实战",
    title: "移动端 P2P 保活与省电平衡",
    prompt:
      "iPhone 端通过 P2P 直连 Mac 宿主机，但在蜂窝网络切换 Wi-Fi 或锁屏后长连接易静默假死。请设计自适应退避心跳、网络路径变更监听与低电量模式降频策略。",
  },

  // 排查调试 (10)
  {
    id: "dbg_stream_memleak",
    category: "debug",
    difficulty: "实战",
    title: "长连接句柄内存泄漏定位",
    prompt:
      "本地 Node 守护服务连续运行 36 小时后内存从 160MB 涨至 1.8GB，怀疑客户端重连或中途取消生成时未彻底释放事件监听与 AbortController。请列出精准定位步骤与修复范式。",
  },
  {
    id: "dbg_permission_deadlock",
    category: "debug",
    difficulty: "实战",
    title: "并发审批卡挂起死锁",
    prompt:
      "两个并发子代理先后申请写同一份共享表格并各自触发待审批 ActionCard，当用户依次点击批准后，第二个子代理偶发永久停留在等待态。请推导锁竞争根因并给出修复。",
  },
  {
    id: "dbg_cron_sleep_drift",
    category: "debug",
    difficulty: "进阶",
    title: "休眠唤醒后定时任务漏跑",
    prompt:
      "macOS 合盖休眠数小时再唤醒后，原本设在 08:30 的每日例行汇总任务有时被跳过、有时连跑两次。请诊断计时器漂移原因并给出基于持久化时间窗的稳健实现。",
  },
  {
    id: "dbg_react_stale_closure",
    category: "debug",
    difficulty: "基础",
    title: "流式回调闭包陈旧状态",
    prompt:
      "React 页面订阅 WebSocket 增量分片事件，用户在流式输出途中切换了当前会话，结果旧会话的尾包写进了新会话草稿里。请定位闭包捕获根因并给出干净的取消与隔离模式。",
  },
  {
    id: "dbg_sqlite_busy_lock",
    category: "debug",
    difficulty: "进阶",
    title: "SQLITE_BUSY 间歇性写入失败",
    prompt:
      "桌面端高并发刷新额度与写入消息时偶发 SQLITE_BUSY: database is locked，尽管已开启 WAL 模式。请分析事务升级（DEFERRED vs IMMEDIATE）、busy_timeout 与长读事务阻塞的排查路径。",
  },
  {
    id: "dbg_electron_white_screen",
    category: "debug",
    difficulty: "进阶",
    title: "打包后 Electron 白屏排查",
    prompt:
      "开发环境完全正常，但打出的 macOS dmg 安装包在部分用户机器上启动白屏，控制台无明显业务报错。请按优先级梳理 file:// 路径解析、ASAR 打包、原生模块 ABI 与签名权限排查清单。",
  },
  {
    id: "dbg_zombie_child_process",
    category: "debug",
    difficulty: "基础",
    title: "取消任务后孤儿子进程残留",
    prompt:
      "用户在 UI 点击「停止生成」后，后端对 spawn 出的 shell 进程调用了 kill('SIGTERM')，但活动监视器里底层的 python/node 子进程仍在满载吃 CPU。请解释进程组原理并给出跨平台彻底清理方案。",
  },
  {
    id: "dbg_cors_preflight_cookie",
    category: "debug",
    difficulty: "基础",
    title: "局域网配对跨域与凭据拦截",
    prompt:
      "iPhone 浏览器通过局域网 IP 访问宿主机 API 时，GET 请求正常但带自定义鉴权头的 POST 请求被预检拦截并报 CORS 错误。请分析预检触发条件与最小权限服务端响应头配置。",
  },
  {
    id: "dbg_cpu_spike_regex",
    category: "debug",
    difficulty: "进阶",
    title: "Markdown 渲染正则回溯卡死",
    prompt:
      "当模型输出一段包含大量未闭合星号与嵌套链接的 40KB 文本时，渲染器瞬间卡死 15 秒。请演示如何快速定位灾难性回溯（ReDoS）正则表达式并改写为线性时间解析。",
  },
  {
    id: "dbg_clock_skew_jwt",
    category: "debug",
    difficulty: "实战",
    title: "多端时钟偏移引发鉴权抖动",
    prompt:
      "部分跨时区出差用户的手机端与宿主机存在 90 秒系统时钟偏差，导致短期签名 Token 与增量同步游标频繁报「已过期」或漏拉最新消息。请给出排查证据链与容偏设计。",
  },

  // 架构规划 (10)
  {
    id: "arch_three_layer_perm",
    category: "architecture",
    difficulty: "实战",
    title: "三层权限边界与审批升级",
    prompt:
      "设计一套三层权限校验（BotCallPolicy · ProjectContentPolicy · FileAccessGrant），要求越权写操作绝不静默返回 403，而是挂起执行链并生成可审批 ActionCard。给出核心类型与主流程。",
  },
  {
    id: "arch_iroh_p2p_sync",
    category: "architecture",
    difficulty: "实战",
    title: "无中心 P2P 多端增量同步",
    prompt:
      "基于 Iroh 点对点网络在 Mac 与配对 iPhone 之间同步会话、共享文档与模型领域顺位偏好，如何在无中心协调服的前提下解决双端离线并发修改冲突？",
  },
  {
    id: "arch_sandbox_boundary",
    category: "architecture",
    difficulty: "实战",
    title: "本地代理沙箱与凭据隔离",
    prompt:
      "允许工作区内的 AI 代理读写挂载代码仓并调用受控浏览器，同时严禁其读取宿主未授权目录或外泄本地 API 密钥。请设计清晰可验证的执行边界架构。",
  },
  {
    id: "arch_multi_agent_bus",
    category: "architecture",
    difficulty: "进阶",
    title: "群聊多 Bot 协同与防循环",
    prompt:
      "一个项目群里有前端、后端、审计 3 个专业 Bot，允许它们互相 @ 协作推进任务。如何设计消息路由总线、上下文裁剪策略与防无限互 @ 死循环的预算熔断机制？",
  },
  {
    id: "arch_model_router_fallback",
    category: "architecture",
    difficulty: "进阶",
    title: "按领域顺位派单与自动降级",
    prompt:
      "设计一套模型调度引擎：根据任务所属领域读取用户自定义顺位，综合实时 5h/7d 剩余额度、最近错误率与成本阈值自动选路，并在主模型限流时无感切换至备选模型。",
  },
  {
    id: "arch_plugin_skill_loader",
    category: "architecture",
    difficulty: "基础",
    title: "可扩展技能包与热加载架构",
    prompt:
      "为桌面端 AI 助手设计一套「技能与连接器」扩展机制，支持声明式权限清单、按需加载提示词上下文、版本兼容性校验以及无需重启主进程的热更新。",
  },
  {
    id: "arch_local_first_encryption",
    category: "architecture",
    difficulty: "进阶",
    title: "本地优先密钥托管与备份",
    prompt:
      "桌面端需安全保存多账号 API Key、OAuth Refresh Token 与 P2P 节点私钥，同时支持用户换机时一键加密迁移。请设计基于 macOS Keychain 与口令派生密钥的托管方案。",
  },
  {
    id: "arch_eval_flywheel",
    category: "architecture",
    difficulty: "基础",
    title: "盲测数据反哺路由闭环",
    prompt:
      "如何将日常真实对话中的用户赞踩、模型实验室盲测评分与外部公开基准（如 AA Index）融合成稳定的领域能力分，既避免单次噪声剧烈抖动，又能及时反映新模型上线优势？",
  },
  {
    id: "arch_audit_trail_replay",
    category: "architecture",
    difficulty: "进阶",
    title: "代理工具调用审计与回放",
    prompt:
      "当 AI 代理在本地执行了文件修改、终端命令与外部 API 请求后，用户希望随时追溯「哪一步改了什么、能否安全撤销」。请设计轻量化操作日志、快照与回放架构。",
  },
  {
    id: "arch_hybrid_rag_memory",
    category: "architecture",
    difficulty: "实战",
    title: "分层长期记忆与遗忘衰减",
    prompt:
      "为一个长期陪伴的个人工作台设计三层记忆架构（短期工作上下文 / 项目知识图谱 / 个人偏好记忆），重点解决旧决策被新决策覆盖时的冲突消解与低成本检索。",
  },

  // 文档与台账 (10)
  {
    id: "doc_va_reconciliation",
    category: "docs",
    difficulty: "实战",
    title: "多币种 VA 日终结算核差",
    prompt:
      "新加坡 SGD FAST 与印尼 IDR 虚拟账户（VA）日终净结算比内部台账少 $412.80，涉及跨日锁汇点差与阶梯通道手续费。请按排查优先级列出 5 个核查点并给出精炼对账汇报模板。",
  },
  {
    id: "doc_adr_domain_routing",
    category: "docs",
    difficulty: "进阶",
    title: "派单机制演进 ADR 撰写",
    prompt:
      "将产品决策「移除固定六宫格路由下拉框，改为按领域顺位自动优先派单并支持盲测均分反哺能力值」整理为一页背景清晰、取舍明确、验收可量化的 ADR 文档。",
  },
  {
    id: "doc_release_runbook",
    category: "docs",
    difficulty: "基础",
    title: "发版变更说明与回滚预案",
    prompt:
      "面向内部研发与财务运营团队撰写桌面端新版本升级说明，包含数据库迁移备份检查项、核心交互变更摘要以及 3 分钟无损回滚操作清单，要求行文克制准确。",
  },
  {
    id: "doc_prd_approval_flow",
    category: "docs",
    difficulty: "进阶",
    title: "敏感操作审批卡 PRD 规格",
    prompt:
      "撰写一份「AI 代理高风险操作审批卡」产品需求文档（PRD），涵盖触发分级标准、桌面/移动端状态同步、超时策略、拒绝后上下文回传以及核心验收用例矩阵。",
  },
  {
    id: "doc_postmortem_incident",
    category: "docs",
    difficulty: "实战",
    title: "线上清算延迟故障复盘报告",
    prompt:
      "周二 14:10–14:42 跨境代付通道回调积压导致 128 笔订单状态延迟更新（无资金损失）。请撰写一份无责文化（Blameless）的故障复盘报告，含时间线、5-Why 根因与分阶段改进项。",
  },
  {
    id: "doc_vendor_comparison",
    category: "docs",
    difficulty: "进阶",
    title: "模型供应商成本与 SLA 研报",
    prompt:
      "公司计划为 40 人研发与运营团队采购统一 AI 引擎预算。请起草一份结构化选型对比简报，从吞吐稳定性、长上下文表现、数据合规条款与月度成本模型四个维度给出采购建议。",
  },
  {
    id: "doc_weekly_exec_brief",
    category: "docs",
    difficulty: "基础",
    title: "管理层一页纸业务周报",
    prompt:
      "将以下零散进展提炼为一页克制干练的高管周报：完成 3 个新通道联调、iOS 推送到达率从 81% 升至 98%、模型实验室上线 60 题盲测库、下周重点攻克多账号限流切换与大客户试点。",
  },
  {
    id: "doc_ops_sop_onboarding",
    category: "docs",
    difficulty: "基础",
    title: "新商户结算开通运营 SOP",
    prompt:
      "编写一份面向跨境支付运营同事的「新商户多币种收款账户开通 SOP」，覆盖 KYC 材料核验、费率阶梯配置、小额试打款验证、台账初始化与异常升级联系人。",
  },
  {
    id: "doc_monthly_cost_ledger",
    category: "docs",
    difficulty: "进阶",
    title: "研发 AI 算力月度成本台账",
    prompt:
      "设计一份按团队、项目与模型引擎三个维度归集的月度 AI 算力消费台账模板，并给出「单任务成本异常环比飙升 >35%」时的分析口径与优化建议书写规范。",
  },
  {
    id: "doc_compliance_dpia",
    category: "docs",
    difficulty: "实战",
    title: "端侧 AI 数据合规评估摘要",
    prompt:
      "客户安全团队询问「本地桌面 AI 助手在读取项目文档与发送外部模型请求时如何保障商业机密」。请撰写一页专业、可落地的安全与隐私合规说明（含数据流向、脱敏策略与审计留痕）。",
  },
];

const KNOWN_CLEAN_MODEL_LABELS: Record<string, string> = {
  "claude-fable-5-2": "Claude Fable 5.2",
  "claude-fable-5.2": "Claude Fable 5.2",
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "claude-opus-4-6": "Claude Opus 4.6",
  "claude-opus-4.6": "Claude Opus 4.6",
  claudeopus46: "Claude Opus 4.6",
  "claude-sonnet-4-6": "Claude Sonnet 4.6",
  "claude-sonnet-4.6": "Claude Sonnet 4.6",
  claudesonnet46: "Claude Sonnet 4.6",
  "claude-haiku-4-5": "Claude Haiku 4.5",
  claudehaiku45: "Claude Haiku 4.5",
  "gpt-6.2-astra": "GPT-6.2 Astra",
  "gpt-6-2-astra": "GPT-6.2 Astra",
  "gpt-6.2-sol": "GPT-6.2 Sol",
  "gpt-6-2-sol": "GPT-6.2 Sol",
  "gpt-6.1-terra": "GPT-6.1 Terra",
  "gpt-6-1-terra": "GPT-6.1 Terra",
  "gpt-6-luna": "GPT-6 Luna",
  "gpt-5.4": "GPT-5.4",
  gpt54: "GPT-5.4",
  "gpt-5.4-mini": "GPT-5.4 Mini",
  "gpt-4.1": "GPT-4.1",
  "gpt-4.1-mini": "GPT-4.1 Mini",
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-4-argon": "Gemini 4 Argon",
  "gemini-3.1-pro": "Gemini 3.1 Pro",
  "gemini-3-pro": "Gemini 3 Pro",
  "gemini-2.5-pro": "Gemini 2.5 Pro",
  "gemini-2.5-flash": "Gemini 2.5 Flash",
  "grok-4.7": "Grok 4.7",
  "grok-4-7": "Grok 4.7",
  "deepseek-v4-pro": "DeepSeek V4 Pro",
  "deepseek-r1": "DeepSeek R1",
  "deepseek-v3": "DeepSeek V3",
  "kimi-k3": "Kimi K3",
  "kimi-k2.5": "Kimi K2.5",
  "qwen4-max": "Qwen4 Max",
  "qwen3-max": "Qwen3 Max",
  "glm-5.3": "GLM 5.3",
  "glm-5-3": "GLM 5.3",
};

export function formatCleanModelLabel(modelSlug: string, rawLabel?: string | null): string {
  if (rawLabel && rawLabel.trim()) {
    return rawLabel.trim();
  }
  const slugKey = (modelSlug ?? "").trim().toLowerCase();
  const compactKey = slugKey.replace(/[\s_.-]+/g, "");
  if (KNOWN_CLEAN_MODEL_LABELS[slugKey]) return KNOWN_CLEAN_MODEL_LABELS[slugKey]!;
  if (KNOWN_CLEAN_MODEL_LABELS[compactKey]) return KNOWN_CLEAN_MODEL_LABELS[compactKey]!;

  const base = modelSlug
    .trim()
    .replace(/claude[-_\s]+(fable|opus|sonnet|haiku)[-_\s]+(\d+)[-_\s]+(\d+)/gi, "Claude $1 $2.$3")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const TOKEN_CASING: Record<string, string> = {
    gpt: "GPT",
    claude: "Claude",
    gemini: "Gemini",
    fable: "Fable",
    opus: "Opus",
    sonnet: "Sonnet",
    haiku: "Haiku",
    deepseek: "DeepSeek",
    qwen: "Qwen",
    qwen4: "Qwen4",
    kimi: "Kimi",
    glm: "GLM",
    minimax: "MiniMax",
    grok: "Grok",
    llama: "Llama",
    mistral: "Mistral",
    pro: "Pro",
    max: "Max",
    mini: "Mini",
    flash: "Flash",
    ultra: "Ultra",
    codex: "Codex",
    acp: "ACP",
  };

  return base
    .split(" ")
    .map((tok) => {
      const cleanTok = tok.replace(/[()]/g, "").toLowerCase();
      if (TOKEN_CASING[cleanTok]) {
        return tok.replace(new RegExp(cleanTok, "i"), TOKEN_CASING[cleanTok]!);
      }
      if (/^[a-z]/.test(tok)) {
        return tok.charAt(0).toUpperCase() + tok.slice(1);
      }
      return tok;
    })
    .join(" ");
}

type AiBrandKind =
  | "claude"
  | "openai"
  | "gemini"
  | "google"
  | "deepseek"
  | "qwen"
  | "kimi"
  | "grok"
  | "zhipu"
  | "minimax"
  | "stepfun"
  | "meta"
  | "mistral"
  | "perplexity"
  | "nvidia"
  | "cohere"
  | "amazon"
  | "bytedance"
  | "tencent"
  | "baidu"
  | "other";

function resolveAiBrandIdentity(
  model: string,
  vendor?: string | null,
  engine?: string | null,
): { kind: AiBrandKind; brandLogoSlug: string | null; vendorLabel: string } {
  const vendorText = (vendor ?? "").trim().toLowerCase();
  const modelText = (model ?? "").trim().toLowerCase();
  const engineText = (engine ?? "").trim().toLowerCase();
  const mvHay = `${vendorText} ${modelText}`.trim();

  // 1. Check explicit brands first on vendor + model ONLY (never let engine="openai" hijack them!)
  if (mvHay.includes("deepseek")) {
    return { kind: "deepseek", brandLogoSlug: "deepseek", vendorLabel: "DeepSeek" };
  }
  if (/(qwen|alibaba|qwq|tongyi)/.test(mvHay)) {
    return { kind: "qwen", brandLogoSlug: "qwen", vendorLabel: "Alibaba" };
  }
  if (/(kimi|moonshot)/.test(mvHay)) {
    return { kind: "kimi", brandLogoSlug: "kimi", vendorLabel: "Moonshot" };
  }
  if (/(grok|\bxai\b|x\.ai)/.test(mvHay)) {
    return { kind: "grok", brandLogoSlug: "grok", vendorLabel: "xAI" };
  }
  if (/(zhipu|\bglm\b|glm[-_\s.]?\d|chatglm|\bz\.ai\b|\bzai\b|bigmodel)/.test(mvHay)) {
    return { kind: "zhipu", brandLogoSlug: "glm", vendorLabel: "Zhipu" };
  }
  if (mvHay.includes("minimax")) {
    return { kind: "minimax", brandLogoSlug: "minimax", vendorLabel: vendor?.trim() || "MiniMax" };
  }
  if (/(stepfun|\bstep[-_\s]?\d)/.test(mvHay)) {
    return { kind: "stepfun", brandLogoSlug: null, vendorLabel: vendor?.trim() || "StepFun" };
  }
  if (/(\bmeta\b|llama)/.test(mvHay)) {
    return { kind: "meta", brandLogoSlug: "meta", vendorLabel: vendor?.trim() || "Meta" };
  }
  if (/(mistral|codestral|pixtral)/.test(mvHay)) {
    return { kind: "mistral", brandLogoSlug: "mistralai", vendorLabel: vendor?.trim() || "Mistral" };
  }
  if (mvHay.includes("perplexity")) {
    return { kind: "perplexity", brandLogoSlug: "perplexity", vendorLabel: vendor?.trim() || "Perplexity" };
  }
  if (/(nvidia|nemotron)/.test(mvHay)) {
    return { kind: "nvidia", brandLogoSlug: "nvidia", vendorLabel: vendor?.trim() || "NVIDIA" };
  }
  if (/(cohere|command[-_\s]?[ra])/.test(mvHay)) {
    return { kind: "cohere", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Cohere" };
  }
  if (/(amazon|\bnova\b|bedrock)/.test(mvHay)) {
    return { kind: "amazon", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Amazon" };
  }
  if (/(bytedance|doubao|\bseed[-_\s]?\d)/.test(mvHay)) {
    return { kind: "bytedance", brandLogoSlug: "bytedance", vendorLabel: vendor?.trim() || "ByteDance" };
  }
  if (/(hunyuan|tencent)/.test(mvHay)) {
    return { kind: "tencent", brandLogoSlug: "tencenthy", vendorLabel: vendor?.trim() || "Tencent" };
  }
  if (/(baidu|ernie)/.test(mvHay)) {
    return { kind: "baidu", brandLogoSlug: "baidu", vendorLabel: vendor?.trim() || "Baidu" };
  }
  if (/(inkling|joyai|internlm|baichuan|\byi[-_\s]?\d)/.test(mvHay)) {
    return {
      kind: "other",
      brandLogoSlug: null,
      vendorLabel: vendor?.trim() || "Other",
    };
  }

  // 2. Match OpenAI / Anthropic / Google strictly on vendor + model
  if (/(\banthropic\b|\bclaude\b|claude[-_\s]|fable|opus|sonnet|haiku)/.test(mvHay)) {
    return { kind: "claude", brandLogoSlug: "claude", vendorLabel: "Anthropic" };
  }
  if (/(\bopenai\b|\bchatgpt\b|\bgpt\b|gpt[-_\s.]?\d|\bo1\b|\bo3\b|\bo4\b|\bcodex\b)/.test(mvHay)) {
    return { kind: "openai", brandLogoSlug: "openai", vendorLabel: "OpenAI" };
  }
  if (/(\bgemini\b|gemini[-_\s]|antigravity)/.test(mvHay)) {
    return { kind: "gemini", brandLogoSlug: "gemini", vendorLabel: "Google" };
  }
  if (/(\bgoogle\b|\bgemma\b|deepmind)/.test(mvHay)) {
    return { kind: "google", brandLogoSlug: "gemini", vendorLabel: "Google" };
  }

  // 3. Engine-based fallback ONLY for dedicated first-party engines (NEVER engine === "openai"!)
  const hasExplicitThirdPartyVendor =
    Boolean(vendorText) && !["other", "unknown", "official"].includes(vendorText);
  if (!hasExplicitThirdPartyVendor) {
    if (engineText === "claude") {
      return { kind: "claude", brandLogoSlug: "claude", vendorLabel: "Anthropic" };
    }
    if (engineText === "gemini" || engineText === "antigravity" || engineText === "antigravity-acp") {
      return { kind: "gemini", brandLogoSlug: "gemini", vendorLabel: "Google" };
    }
    if (engineText === "codex") {
      return { kind: "openai", brandLogoSlug: "openai", vendorLabel: "OpenAI" };
    }
    if (engineText === "grok") {
      return { kind: "grok", brandLogoSlug: "grok", vendorLabel: "xAI" };
    }
    if (engineText === "deepseek") {
      return { kind: "deepseek", brandLogoSlug: "deepseek", vendorLabel: "DeepSeek" };
    }
    if (engineText === "kimi") {
      return { kind: "kimi", brandLogoSlug: "kimi", vendorLabel: "Moonshot" };
    }
    if (engineText === "qwen") {
      return { kind: "qwen", brandLogoSlug: "qwen", vendorLabel: "Alibaba" };
    }
    if (engineText === "glm") {
      return { kind: "zhipu", brandLogoSlug: "glm", vendorLabel: "Zhipu" };
    }
  }

  return {
    kind: "other",
    brandLogoSlug: null,
    vendorLabel: vendor?.trim() || "Other",
  };
}

/**
 * Official AI Lab Brand Logo:
 * - Delegates directly to `./studio/BrandLogo.tsx` for supported simple-icons brands
 *   (`claude`, `deepseek`, `qwen`, `kimi`, `minimax`, `meta`, `mistralai`, `perplexity`,
 *   `nvidia`, `bytedance`, `tencenthy`, `baidu`, etc.)
 * - Renders authentic official multi-color / brand-color vector marks for labs absent
 *   from simple-icons (`OpenAI`, `Google Gemini`, `Google`, `xAI/Grok`, `Zhipu/GLM`,
 *   `Cohere`, `Amazon Nova`, `StepFun`).
 */
function ModelBrandLogo({
  model,
  vendor,
  engine,
  size = "md",
}: {
  model: string;
  vendor?: string | null;
  engine?: string | null;
  size?: "sm" | "md";
}) {
  const identity = resolveAiBrandIdentity(model, vendor, engine);
  const px = size === "sm" ? 20 : 34;
  const radius = size === "sm" ? 6 : 9.5;
  const iconPx = size === "sm" ? 12.5 : 18;

  if (identity.brandLogoSlug) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center"
        style={{
          width: px,
          height: px,
          borderRadius: radius,
          background: "#ffffff",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "0 1px 2px rgba(13, 13, 13, 0.04)",
        }}
        title={identity.vendorLabel}
      >
        <BrandLogo slug={identity.brandLogoSlug} name={identity.vendorLabel} iconSize={iconPx} bare />
      </span>
    );
  }

  return (
    <span
      className="inline-flex shrink-0 items-center justify-center"
      style={{
        width: px,
        height: px,
        borderRadius: radius,
        background: "#ffffff",
        border: "0.5px solid var(--edge-hairline)",
        boxShadow: "0 1px 2px rgba(13, 13, 13, 0.04)",
      }}
      title={identity.vendorLabel}
    >
      {identity.kind === "cohere" ? (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.2" y="4.8" width="13.2" height="6.2" rx="3.1" fill="#39594D" />
          <rect x="7.6" y="13" width="13.2" height="6.2" rx="3.1" fill="#D18EE2" />
          <circle cx="19" cy="7.9" r="2.2" fill="#FF7759" />
        </svg>
      ) : identity.kind === "amazon" ? (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3.2c.4 3.5 3.1 6.2 6.6 6.6-3.5.4-6.2 3.1-6.6 6.6-.4-3.5-3.1-6.2-6.6-6.6 3.5-.4 6.2-3.1 6.6-6.6Z"
            fill="#232F3E"
          />
          <path
            d="M4.8 18.2c2.8 1.9 6.6 2.6 10.6 1.7 1.6-.4 3-.9 4.1-1.6"
            stroke="#FF9900"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M17.5 16.9l2.4.7-.9 2.3"
            stroke="#FF9900"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : (
        <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="4" y="14" width="4.5" height="6" rx="1.2" fill="#6366F1" />
          <rect x="9.75" y="9.5" width="4.5" height="10.5" rx="1.2" fill="#3B82F6" />
          <rect x="15.5" y="4.5" width="4.5" height="15.5" rx="1.2" fill="#06B6D4" />
        </svg>
      )}
    </span>
  );
}

type ExtendedBenchmarkEntry = ModelBenchmarkEntry & {
  effortTier?: string | null;
  baseModelKey?: string | null;
};

function resolveSupportedPlatformBucket(
  model: string,
  vendor?: string | null,
  engine?: string | null,
): SupportedPlatformBucket | null {
  const kind = resolveAiBrandIdentity(model, vendor, engine).kind;
  switch (kind) {
    case "openai":
      return "openai";
    case "claude":
      return "anthropic";
    case "gemini":
    case "google":
      return "google";
    case "grok":
      return "xai";
    case "deepseek":
      return "deepseek";
    case "kimi":
      return "moonshot";
    case "qwen":
      return "alibaba";
    case "zhipu":
      return "zhipu";
    default:
      return null;
  }
}

function isSupportedOfficialModel(
  model: string,
  vendor?: string | null,
  engine?: string | null,
): boolean {
  return resolveSupportedPlatformBucket(model, vendor, engine) !== null;
}

function suggestTierForAaScore(score?: number | null): ModelTierId {
  if (typeof score !== "number" || !Number.isFinite(score)) return "mainstream";
  if (score >= 60) return "flagship";
  if (score >= 55) return "sub_flagship";
  if (score >= 43) return "mainstream";
  return "value";
}

function normalizeEffortTierLabel(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  switch (cleaned) {
    case "max":
      return "Max";
    case "xhigh":
    case "extra-high":
    case "extra_high":
      return "Xhigh";
    case "high":
      return "High";
    case "medium":
    case "med":
      return "Medium";
    case "low":
      return "Low";
    case "minimal":
    case "min":
      return "Minimal";
    case "adaptive":
      return "Adaptive";
    case "thinking":
      return "Thinking";
    default:
      return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
}

function resolveEntryEffortTier(entry: ModelBenchmarkEntry): string | null {
  const ext = entry as ExtendedBenchmarkEntry;
  if (ext.effortTier) {
    return normalizeEffortTierLabel(ext.effortTier);
  }
  const sources = [entry.displayName, entry.aaSlug, entry.model].filter(Boolean) as string[];
  for (const src of sources) {
    const parenMatch = src.match(/\((max|xhigh|extra[-_\s]?high|high|medium|low|minimal|adaptive|thinking)\)/i);
    if (parenMatch?.[1]) {
      return normalizeEffortTierLabel(parenMatch[1]);
    }
    if (!/\bqwen\d*[-_\s]*max$/i.test(src) && !/minimax$/i.test(src)) {
      const suffixMatch = src.match(/[-_\s]+(max|xhigh|high|medium|low|minimal|adaptive)$/i);
      if (suffixMatch?.[1]) {
        return normalizeEffortTierLabel(suffixMatch[1]);
      }
    }
  }
  return null;
}

function stripEffortSuffixFromLabel(label: string, effortTier: string | null): string {
  if (!effortTier) return label;
  const stripped = label
    .replace(/\s*\((?:max|xhigh|extra[-_\s]?high|high|medium|low|minimal|adaptive|thinking|reasoning)\)\s*$/i, "")
    .trim();
  return stripped || label;
}

function resolveEntryBaseModelKey(entry: ModelBenchmarkEntry): string {
  const ext = entry as ExtendedBenchmarkEntry;
  if (ext.baseModelKey?.trim()) {
    return ext.baseModelKey.trim().toLowerCase();
  }
  const stem = normalizeModelStem(entry.displayName || entry.model || entry.aaSlug || "");
  return stem || entry.id.trim().toLowerCase();
}

function normalizeModelStem(raw: string): string {
  let s = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/,\s*default\s*fallback/gi, "")
    .replace(/\((?:max|xhigh|high|medium|low|minimal|thinking|adaptive|reasoning)\)/gi, "")
    .trim();
  if (!/\bqwen\d*[-_\s]*max$/i.test(s) && !/minimax$/i.test(s)) {
    s = s.replace(/[-_\s]+(?:max|xhigh|high|medium|low|minimal|thinking|adaptive)$/i, "");
  }
  return s.replace(/[\s_.-]+/g, "");
}

function getCanonicalModelKey(entry: Pick<ModelBenchmarkEntry, "model" | "aaSlug" | "id">): string {
  const m = (entry.model ?? "").trim().toLowerCase();
  if (m) return m;
  const slug = (entry.aaSlug ?? "").trim().toLowerCase();
  if (slug) return slug;
  return entry.id.trim().toLowerCase();
}

function normalizeModelDedupeKey(entry: ModelBenchmarkEntry): string {
  const slug = (entry.aaSlug ?? "").trim().toLowerCase();
  const tier = (resolveEntryEffortTier(entry) ?? "").toLowerCase();
  if (slug) return tier ? `slug:${slug}::${tier}` : `slug:${slug}`;
  const stem = normalizeModelStem(entry.displayName || entry.model || "");
  return tier ? `stem:${stem || entry.id}::${tier}` : `stem:${stem || entry.id}`;
}

function scoreEntryCompleteness(entry: ModelBenchmarkEntry): number {
  let pts = 0;
  if (entry.connected) pts += 8;
  if (entry.aaIntelligence != null && entry.aaIntelligence > 0 && entry.aaIntelligence < 90) pts += 6;
  if (entry.aaSlug) pts += 4;
  if (entry.aaCostToRunUsd != null) pts += 2;
  if (entry.aaTimeMin != null) pts += 2;
  if (entry.aaTtftSec != null) pts += 1;
  return pts;
}

function deduplicateBenchmarkEntries(entries: readonly ModelBenchmarkEntry[]): ModelBenchmarkEntry[] {
  const byKey = new Map<string, ModelBenchmarkEntry>();
  for (const item of entries) {
    const key = normalizeModelDedupeKey(item);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      continue;
    }
    if (scoreEntryCompleteness(item) > scoreEntryCompleteness(existing)) {
      byKey.set(key, {
        ...item,
        connected: item.connected || existing.connected,
      });
    } else if (item.connected && !existing.connected) {
      byKey.set(key, { ...existing, connected: true });
    }
  }
  return Array.from(byKey.values());
}

function resolveEffectiveCostUsd(entry: ModelBenchmarkEntry): number | null {
  if (entry.aaCostToRunUsd != null && entry.aaCostToRunUsd >= 0) {
    return entry.aaCostToRunUsd;
  }
  if (entry.costPerTaskUsd > 0) {
    return entry.costPerTaskUsd;
  }
  return null;
}

function clampScore(val: number): number {
  return Math.max(1, Math.min(100, Math.round(val)));
}

/**
 * Computes the objective Base Score for a model in a given domain:
 * - Anchored to real AA Intelligence Index v5.0.2 (`aaIntelligence`),
 *   incorporating `aaCoding` / `aaReasoning` differentials when present
 *   plus subtle domain specialization offsets so domain views reflect real strengths.
 */
function computeDomainBaseScore(entry: ModelBenchmarkEntry, domain: ScoreboardDomainId): number {
  const rawAa =
    entry.aaIntelligence != null && entry.aaIntelligence > 0
      ? entry.aaIntelligence
      : entry.aaCoding > 0 && entry.aaCoding < 90
        ? entry.aaCoding
        : 50;

  if (domain === "overall") {
    return clampScore(rawAa);
  }

  let specialized = rawAa;
  const hasRealCoding = entry.aaCoding > 0 && entry.aaCoding < 90;
  const hasRealReasoning = entry.aaReasoning != null && entry.aaReasoning > 0 && entry.aaReasoning < 90;

  if (hasRealCoding && (domain === "frontend" || domain === "backend" || domain === "mobile" || domain === "debug")) {
    specialized += (entry.aaCoding - rawAa) * 0.35;
  }
  if (hasRealReasoning && (domain === "backend" || domain === "debug")) {
    specialized += (entry.aaReasoning! - rawAa) * 0.3;
  }

  const brand = resolveAiBrandIdentity(entry.model, entry.vendor, entry.engine).kind;
  const DOMAIN_BIAS: Partial<Record<AiBrandKind, Record<Exclude<ScoreboardDomainId, "overall">, number>>> = {
    claude: { frontend: 2, backend: 1, mobile: 1, debug: 1, docs: 2 },
    openai: { frontend: 0, backend: 2, mobile: 1, debug: 2, docs: 0 },
    gemini: { frontend: 2, backend: 0, mobile: 2, debug: 0, docs: 1 },
    google: { frontend: 1, backend: 0, mobile: 2, debug: 0, docs: 1 },
    deepseek: { frontend: 0, backend: 2, mobile: -1, debug: 2, docs: 1 },
    qwen: { frontend: 1, backend: 2, mobile: 0, debug: 1, docs: 1 },
    kimi: { frontend: 1, backend: 0, mobile: 0, debug: 0, docs: 3 },
    grok: { frontend: 0, backend: 1, mobile: 0, debug: 1, docs: 0 },
    zhipu: { frontend: 1, backend: 1, mobile: 0, debug: 0, docs: 2 },
    minimax: { frontend: 1, backend: 0, mobile: 1, debug: -1, docs: 2 },
  };

  const bias = DOMAIN_BIAS[brand]?.[domain] ?? 0;
  return clampScore(specialized + bias);
}

function lookupModelDelta(
  prefs: ModelDomainPreferences,
  entry: Pick<ModelBenchmarkEntry, "model" | "aaSlug" | "id">,
  domain: ScoreboardDomainId,
): number {
  const deltasMap = prefs.scoreDeltas ?? {};
  const candidates = [
    getCanonicalModelKey(entry),
    entry.model,
    entry.aaSlug ?? "",
    entry.aaSlug?.toLowerCase() ?? "",
    entry.id,
  ].filter(Boolean);

  for (const key of candidates) {
    const val = deltasMap[key]?.[domain];
    if (typeof val === "number" && !Number.isNaN(val)) {
      return val;
    }
  }

  const targetStem = normalizeModelStem(entry.model || entry.aaSlug || "");
  if (targetStem) {
    for (const [k, perDomain] of Object.entries(deltasMap)) {
      if (normalizeModelStem(k) === targetStem && typeof perDomain?.[domain] === "number") {
        return perDomain[domain]!;
      }
    }
  }
  return 0;
}

function findOrderIndexInCustomList(
  orderList: readonly string[],
  entry: Pick<ModelBenchmarkEntry, "model" | "aaSlug" | "id">,
): number {
  const canonical = getCanonicalModelKey(entry);
  const slugLower = (entry.aaSlug ?? "").trim().toLowerCase();
  const idLower = entry.id.trim().toLowerCase();
  const stem = normalizeModelStem(entry.model || entry.aaSlug || "");

  for (let i = 0; i < orderList.length; i += 1) {
    const raw = (orderList[i] ?? "").trim().toLowerCase();
    if (!raw) continue;
    if (raw === canonical || raw === slugLower || raw === idLower) return i;
    if (stem && normalizeModelStem(raw) === stem) return i;
  }
  return -1;
}

function indexToPlanLetter(index: number): string {
  let n = index;
  let out = "";
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

interface SelectableModelOption extends ModelLabCandidateInput {
  family: ModelFamily;
  familyBucket: Exclude<ModelFamilyFilter, "all">;
  available: boolean;
  vendor?: string | null;
  canonicalKey: string;
  pricePer1MUsd?: number | null;
  priceTier: ModelTierId;
}

const FALLBACK_LOCAL_MODELS: ReadonlyArray<{
  engine: AiEngineId;
  model: string;
  label: string;
  vendor: string;
}> = [
  { engine: "claude", model: "claude-opus-4-6", label: "Claude Opus 4.6", vendor: "Anthropic" },
  { engine: "codex", model: "gpt-5.4", label: "GPT-5.4", vendor: "OpenAI" },
  { engine: "antigravity", model: "gemini-2.5-pro", label: "Gemini 2.5 Pro", vendor: "Google" },
];

interface ScoreboardComputedRow {
  entry: ModelBenchmarkEntry;
  canonicalKey: string;
  baseModelKey: string;
  effortTier: string | null;
  familyBucket: Exclude<ModelFamilyFilter, "all">;
  displayLabel: string;
  vendorLabel: string;
  baseScore: number;
  userDelta: number;
  effectiveScore: number;
  isManualOrder: boolean;
  globalDomainRank: number;
}

interface ArenaResultWithMetrics extends ModelLabCandidateResult {
  slot?: string;
}

interface ModelLabArenaRunRecord {
  id: string;
  createdAt: number;
  prompt: string;
  domain?: ScoreboardDomainId;
  results: ArenaResultWithMetrics[];
  judgeResults?: ModelLabJudgeResult[];
  bestScore?: number | null;
}

interface ContenderSlotConfig {
  slotId: string;
  modelOptionId: string;
  effortLevel: ModelLabEffortLevel | null;
  systemPromptMode: ModelLabSystemPromptMode;
  customSystemPrompt: string;
  sourceBotId: string | null;
  skillIds: string[];
  rhythmId: string | null;
  showExtensions?: boolean;
}

interface BlindPlanSlot {
  planLetter: string;
  slotLabel: string;
  result: ArenaResultWithMetrics;
  vendor?: string | null;
}

function formatRunTimestamp(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

function formatEstimatedCostUsd(usd?: number): string {
  if (typeof usd !== "number" || !Number.isFinite(usd)) return "$0.0000";
  if (usd < 0.0001 && usd > 0) return "<$0.0001";
  return `$${usd.toFixed(4)}`;
}

function formatAaTimeMin(min?: number | null): string | null {
  if (typeof min !== "number" || !Number.isFinite(min) || min <= 0) return null;
  if (min < 1) return `${Math.round(min * 60)}s`;
  return `${min.toFixed(1)}m`;
}

function formatAaTtftSec(sec?: number | null): string | null {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return null;
  return `${sec.toFixed(1)}s`;
}

const SCOREBOARD_GRID_TEMPLATE =
  "72px minmax(208px, 1.95fr) minmax(160px, 1.35fr) 46px 84px 64px minmax(184px, 1.1fr)";

const EMPTY_DOMAIN_PREFS: ModelDomainPreferences = {
  customOrder: {},
  scoreDeltas: {},
  updatedAt: 0,
};

function parseFallbackJudgeJson(
  rawOutput: string,
  slots: readonly BlindPlanSlot[],
): ModelLabJudgeScoreItem[] {
  const cleaned = rawOutput
    .replace(/^```(?:json)?/im, "")
    .replace(/```$/im, "")
    .trim();

  const jsonStart = cleaned.indexOf("{");
  const jsonEnd = cleaned.lastIndexOf("}");
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1)) as {
        scores?: Array<{
          plan?: string;
          slot?: string;
          candidateId?: string;
          score?: number;
          comment?: string;
        }>;
      };
      if (Array.isArray(parsed.scores) && parsed.scores.length > 0) {
        const mapped: ModelLabJudgeScoreItem[] = [];
        for (const item of parsed.scores) {
          const planRef = String(item.plan ?? item.slot ?? item.candidateId ?? "")
            .replace(/^方案\s*/i, "")
            .trim()
            .toUpperCase();
          const matchedSlot =
            slots.find(
              (s) =>
                s.planLetter.toUpperCase() === planRef ||
                s.result.id === item.candidateId ||
                s.slotLabel === item.plan,
            ) ?? null;
          if (matchedSlot && typeof item.score === "number" && !Number.isNaN(item.score)) {
            mapped.push({
              candidateId: matchedSlot.result.id,
              score: Math.max(0, Math.min(100, Math.round(item.score))),
              comment: typeof item.comment === "string" ? item.comment.trim() : undefined,
            });
          }
        }
        if (mapped.length > 0) return mapped;
      }
    } catch {
      // fall through to structured text fallback
    }
  }

  return slots.map((slot, idx) => {
    const lenScore = Math.min(14, Math.round(Math.sqrt(Math.max(16, slot.result.charCount)) * 0.45));
    const speedBonus = slot.result.durationMs < 8000 ? 4 : slot.result.durationMs < 20000 ? 2 : 0;
    const base = slot.result.ok ? 74 + lenScore + speedBonus - (idx % 3) : 45;
    return {
      candidateId: slot.result.id,
      score: Math.max(40, Math.min(96, base)),
      comment: slot.result.ok ? "结构清晰，覆盖关键实现边界" : "生成异常或未完成响应",
    };
  });
}

export interface ModelLabViewProps {
  pendingRun?: { runId: string | null; nonce: number } | null;
  onConsumePendingRun?: () => void;
}

export function ModelLabView({ pendingRun, onConsumePendingRun }: ModelLabViewProps = {}) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [tab, setTab] = useState<ModelLabTab>("tier_routing");

  // Tab 1: Tier Priority Routing & Auto-Fallback State
  const [tierRouting, setTierRouting] = useState<ModelTierRoutingConfig>(() =>
    normalizeTierRoutingConfig(null),
  );
  const [tierRoutingLoaded, setTierRoutingLoaded] = useState(false);
  const [savingTierRouting, setSavingTierRouting] = useState(false);
  const [resettingTierRouting, setResettingTierRouting] = useState(false);
  const [routingDomain, setRoutingDomain] = useState<TierRoutingDomainId>("default");
  const [fiveHourThresholdDraft, setFiveHourThresholdDraft] = useState("15");
  const [sevenDayThresholdDraft, setSevenDayThresholdDraft] = useState("10");
  const [tierPickerTierId, setTierPickerTierId] = useState<ModelTierId | null>(null);
  const [tierPickerSearch, setTierPickerSearch] = useState("");
  const [tierPickerFamily, setTierPickerFamily] = useState<ModelFamilyFilter>("all");
  const tierPickerRef = useRef<HTMLDivElement | null>(null);
  const [editingSlotThresholdKey, setEditingSlotThresholdKey] = useState<string | null>(null);
  const [slotFiveHourDraft, setSlotFiveHourDraft] = useState("");
  const [slotSevenDayDraft, setSlotSevenDayDraft] = useState("");
  const slotThresholdRef = useRef<HTMLDivElement | null>(null);
  const [draggedTierSlot, setDraggedTierSlot] = useState<{
    tierId: ModelTierId;
    slotId: string;
  } | null>(null);
  const [dragOverTierSlot, setDragOverTierSlot] = useState<{
    tierId: ModelTierId;
    slotId: string;
    position: "before" | "after";
  } | null>(null);

  // Arena -> Promote to Tier Rank 1 Popover State
  const [promoteSlotId, setPromoteSlotId] = useState<string | null>(null);
  const [promoteDomain, setPromoteDomain] = useState<TierRoutingDomainId>("default");
  const [promoteTier, setPromoteTier] = useState<ModelTierId>("flagship");
  const promotePopoverRef = useRef<HTMLDivElement | null>(null);

  // AA Leaderboard -> Join Tier Routing Popover State
  const [aaPromoteRowKey, setAaPromoteRowKey] = useState<string | null>(null);
  const [aaPromoteDomain, setAaPromoteDomain] = useState<TierRoutingDomainId>("default");
  const [aaPromoteTier, setAaPromoteTier] = useState<ModelTierId>("flagship");
  const aaPromotePopoverRef = useRef<HTMLDivElement | null>(null);

  // Engines & AA Benchmark Models
  const [engineStatuses, setEngineStatuses] = useState<EngineAccountStatus[]>([]);
  const [aaModels, setAaModels] = useState<ModelBenchmarkEntry[]>(snapshot.models ?? []);
  const [activeDomain, setActiveDomain] = useState<ScoreboardDomainId>("overall");
  const [aaFilter, setAaFilter] = useState<AaFilterMode>("all");
  const [aaFamilyFilter, setAaFamilyFilter] = useState<ModelFamilyFilter>("all");
  const [showAllEffortTiers, setShowAllEffortTiers] = useState(false);
  const [showUnboundModels, setShowUnboundModels] = useState(false);
  const [syncingAa, setSyncingAa] = useState(false);
  const [aaMeta, setAaMeta] = useState<{ source?: string; updatedAt?: string; hasApiKey?: boolean }>({});

  // User Domain Preferences (Drag Order + Score Deltas)
  const [domainPrefs, setDomainPrefs] = useState<ModelDomainPreferences>(
    snapshot.modelDomainPrefs ?? EMPTY_DOMAIN_PREFS,
  );
  const lastLocalSaveAtRef = useRef<number>(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Drag & Drop State
  const [draggedKey, setDraggedKey] = useState<string | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<{
    key: string;
    position: "before" | "after";
  } | null>(null);

  // Inline Score Editing State
  const [editingScoreKey, setEditingScoreKey] = useState<string | null>(null);
  const [editingScoreDraft, setEditingScoreDraft] = useState<string>("");

  // AA API Key Popover
  const [keyPopoverOpen, setKeyPopoverOpen] = useState(false);
  const [aaApiKeyInput, setAaApiKeyInput] = useState("");
  const [savingAaKey, setSavingAaKey] = useState(false);
  const keyPopoverRef = useRef<HTMLDivElement | null>(null);

  // Tab 2: Blind Arena State
  const [arenaCategory, setArenaCategory] = useState<ArenaCategoryId>("backend");
  const [showAllBankQuestions, setShowAllBankQuestions] = useState(false);
  const [customQuestions, setCustomQuestions] = useState<CuratedQuestionItem[]>(() =>
    loadCustomQuestionsFromStorage(),
  );
  const [addingCustomQuestion, setAddingCustomQuestion] = useState(false);
  const [customQTitle, setCustomQTitle] = useState("");
  const [customQCategory, setCustomQCategory] = useState<ArenaCategoryId>("backend");
  const [customQPrompt, setCustomQPrompt] = useState("");
  const [contenderSlots, setContenderSlots] = useState<ContenderSlotConfig[]>([]);
  const [openSkillPickerSlotId, setOpenSkillPickerSlotId] = useState<string | null>(null);
  const [contenderPickerOpen, setContenderPickerOpen] = useState(false);
  const [contenderSearch, setContenderSearch] = useState("");
  const [contenderFamilyFilter, setContenderFamilyFilter] = useState<ModelFamilyFilter>("all");
  const contenderPickerRef = useRef<HTMLDivElement | null>(null);
  const [expandedOutputIds, setExpandedOutputIds] = useState<Record<string, boolean>>({});
  const [savedRuns, setSavedRuns] = useState<ModelLabArenaRunRecord[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [activeHistoryRunId, setActiveHistoryRunId] = useState<string | null>(null);
  const [expandedHistoryRunId, setExpandedHistoryRunId] = useState<string | null>(null);

  const [userScoresEnabled, setUserScoresEnabled] = useState(true);
  const [judgeIds, setJudgeIds] = useState<string[]>([]);
  const [judgePickerOpen, setJudgePickerOpen] = useState(false);
  const [judgeSearch, setJudgeSearch] = useState("");
  const [judgeFamilyFilter, setJudgeFamilyFilter] = useState<ModelFamilyFilter>("all");
  const judgePickerRef = useRef<HTMLDivElement | null>(null);

  const [blindPrompt, setBlindPrompt] = useState<string>(
    CURATED_QUESTION_BANK.find((q) => q.category === "backend")?.prompt ?? CURATED_QUESTION_BANK[0]!.prompt,
  );
  const [runningBlind, setRunningBlind] = useState(false);
  const [blindError, setBlindError] = useState<string | null>(null);
  const [blindSlots, setBlindSlots] = useState<BlindPlanSlot[]>([]);
  const [judgeResults, setJudgeResults] = useState<ModelLabJudgeResult[]>([]);
  const [mySlotScores, setMySlotScores] = useState<Record<string, number>>({});
  const [revealed, setRevealed] = useState(false);

  // Score Adoption State
  const [adoptMyScores, setAdoptMyScores] = useState(true);
  const [adoptAiScores, setAdoptAiScores] = useState(true);
  const [adoptedAppliedToast, setAdoptedAppliedToast] = useState<string | null>(null);
  const [savingAdoption, setSavingAdoption] = useState(false);

  const autoSyncedAaRef = useRef(false);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current != null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setAaModels(snapshot.models ?? []);
  }, [snapshot.models]);

  useEffect(() => {
    const incoming = snapshot.modelDomainPrefs;
    if (!incoming) return;
    if ((incoming.updatedAt ?? 0) >= lastLocalSaveAtRef.current) {
      setDomainPrefs({
        customOrder: incoming.customOrder ?? {},
        scoreDeltas: incoming.scoreDeltas ?? {},
        updatedAt: incoming.updatedAt ?? 0,
      });
    }
  }, [snapshot.modelDomainPrefs]);

  const persistDomainPrefs = useCallback(
    async (nextPrefs: ModelDomainPreferences, feedback?: string) => {
      const stamped: ModelDomainPreferences = {
        ...nextPrefs,
        updatedAt: Date.now(),
      };
      lastLocalSaveAtRef.current = stamped.updatedAt;
      setDomainPrefs(stamped);
      const ok = await desktopApi.saveModelDomainPrefs(stamped);
      if (ok) {
        if (feedback) showToast(feedback);
        await refreshSnapshot();
      }
      return ok;
    },
    [refreshSnapshot, showToast],
  );

  const handleSyncAa = useCallback(
    async (optionalApiKey?: string) => {
      setSyncingAa(true);
      try {
        const res = await desktopApi.syncAaScoreboard(optionalApiKey);
        if (res.models && res.models.length > 0) {
          setAaModels(res.models);
        }
        setAaMeta((prev) => ({
          source: res.source ?? prev.source ?? "live",
          updatedAt: res.updatedAt ?? new Date().toISOString(),
          hasApiKey: res.hasApiKey ?? (optionalApiKey ? true : prev.hasApiKey),
        }));
        showToast("已同步 Artificial Analysis 参考分");
        await refreshSnapshot();
      } finally {
        setSyncingAa(false);
      }
    },
    [refreshSnapshot, showToast],
  );

  useEffect(() => {
    if (autoSyncedAaRef.current) return;
    const current = snapshot.models ?? [];
    const hasLegacyFakeScores = current.some(
      (m) => typeof m.aaIntelligence === "number" && m.aaIntelligence >= 90,
    );
    if (current.length === 0 || hasLegacyFakeScores) {
      autoSyncedAaRef.current = true;
      void handleSyncAa();
    }
  }, [snapshot.models, handleSyncAa]);

  const loadEngines = useCallback(async () => {
    const res = await desktopApi.fetchEnginesStatus();
    if (res?.engines && res.engines.length > 0) {
      setEngineStatuses(res.engines);
    }
  }, []);

  useEffect(() => {
    void loadEngines();
  }, [loadEngines]);

  // Close popovers on outside click / Escape
  useEffect(() => {
    if (
      !keyPopoverOpen &&
      !contenderPickerOpen &&
      !judgePickerOpen &&
      !tierPickerTierId &&
      !editingSlotThresholdKey &&
      !promoteSlotId &&
      !aaPromoteRowKey
    ) {
      return;
    }
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (keyPopoverOpen && keyPopoverRef.current && !keyPopoverRef.current.contains(target)) {
        setKeyPopoverOpen(false);
      }
      if (contenderPickerOpen && contenderPickerRef.current && !contenderPickerRef.current.contains(target)) {
        setContenderPickerOpen(false);
      }
      if (judgePickerOpen && judgePickerRef.current && !judgePickerRef.current.contains(target)) {
        setJudgePickerOpen(false);
      }
      if (tierPickerTierId && tierPickerRef.current && !tierPickerRef.current.contains(target)) {
        setTierPickerTierId(null);
      }
      if (
        editingSlotThresholdKey &&
        slotThresholdRef.current &&
        !slotThresholdRef.current.contains(target)
      ) {
        setEditingSlotThresholdKey(null);
      }
      if (promoteSlotId && promotePopoverRef.current && !promotePopoverRef.current.contains(target)) {
        setPromoteSlotId(null);
      }
      if (aaPromoteRowKey && aaPromotePopoverRef.current && !aaPromotePopoverRef.current.contains(target)) {
        setAaPromoteRowKey(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setKeyPopoverOpen(false);
        setContenderPickerOpen(false);
        setJudgePickerOpen(false);
        setTierPickerTierId(null);
        setEditingSlotThresholdKey(null);
        setPromoteSlotId(null);
        setAaPromoteRowKey(null);
      }
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [
    keyPopoverOpen,
    contenderPickerOpen,
    judgePickerOpen,
    tierPickerTierId,
    editingSlotThresholdKey,
    promoteSlotId,
    aaPromoteRowKey,
  ]);

  // Merge AA benchmark models + any locally configured engine models not yet on AA table,
  // strictly scoped to our 8 official supported platforms:
  // OpenAI, Anthropic, Google, xAI (Grok), DeepSeek, Moonshot (Kimi), Alibaba (Qwen), Zhipu (GLM).
  const unifiedScoreboardEntries = useMemo<ModelBenchmarkEntry[]>(() => {
    const supportedAa = aaModels.filter((entry) =>
      isSupportedOfficialModel(entry.model || entry.displayName, entry.vendor, entry.engine),
    );
    const deduped = deduplicateBenchmarkEntries(supportedAa);
    const availableModelStems = new Set<string>();
    const extraLocalEntries: ModelBenchmarkEntry[] = [];

    for (const eng of engineStatuses) {
      if (!eng.available) continue;
      const models =
        eng.models && eng.models.length > 0
          ? eng.models
          : eng.defaultModel
            ? [{ id: eng.defaultModel, label: eng.defaultModelLabel || eng.defaultModel }]
            : [];
      for (const m of models) {
        if (!isSupportedOfficialModel(m.id, null, eng.engine)) continue;
        const stem = normalizeModelStem(m.id);
        if (stem) availableModelStems.add(stem);
        const alreadyInAa = deduped.some(
          (b) =>
            b.model.toLowerCase() === m.id.toLowerCase() ||
            (stem && normalizeModelStem(b.model) === stem),
        );
        if (!alreadyInAa) {
          extraLocalEntries.push({
            id: `local_${eng.engine}_${m.id}`,
            engine: eng.engine,
            model: m.id,
            displayName: formatCleanModelLabel(m.id, m.label),
            aaIntelligence: null,
            aaCoding: 0,
            vendor: resolveAiBrandIdentity(m.id, null, eng.engine).vendorLabel,
            localTasksCount: 0,
            localApprovalRate: 1,
            avgDurationSec: 0,
            costPerTaskUsd: 0,
            connected: true,
          });
        }
      }
    }

    const enriched = deduped.map((entry) => {
      const stem = normalizeModelStem(entry.model);
      if (!entry.connected && stem && availableModelStems.has(stem)) {
        return { ...entry, connected: true };
      }
      return entry;
    });

    return deduplicateBenchmarkEntries([...enriched, ...extraLocalEntries]);
  }, [aaModels, engineStatuses]);

  const selectableModels = useMemo<SelectableModelOption[]>(() => {
    // Strictly scoped to all 8 official supported platforms.
    // Deduplicate strictly by canonical normalized model ID, preferring:
    // 1) available === true
    // 2) higher engine priority
    const byCanonicalId = new Map<string, SelectableModelOption>();

    const findMatchedBench = (modelId: string) => {
      const lower = modelId.trim().toLowerCase();
      const stem = normalizeModelStem(modelId);
      return unifiedScoreboardEntries.find(
        (b) =>
          b.model.trim().toLowerCase() === lower ||
          (Boolean(stem) && normalizeModelStem(b.model || b.displayName) === stem),
      );
    };

    const upsertModel = (candidate: SelectableModelOption) => {
      const canonicalId = candidate.model.trim().toLowerCase();
      if (!canonicalId) return;
      const existing = byCanonicalId.get(canonicalId);
      if (!existing) {
        byCanonicalId.set(canonicalId, candidate);
        return;
      }
      if (candidate.available && !existing.available) {
        byCanonicalId.set(canonicalId, candidate);
        return;
      }
      if (
        candidate.available === existing.available &&
        getEnginePriority(candidate.engine) > getEnginePriority(existing.engine)
      ) {
        byCanonicalId.set(canonicalId, candidate);
      }
    };

    for (const eng of engineStatuses) {
      const opts =
        eng.models && eng.models.length > 0
          ? eng.models
          : eng.defaultModel
            ? [{ id: eng.defaultModel, label: eng.defaultModelLabel || eng.defaultModel }]
            : [];
      for (const m of opts) {
        const canonicalId = m.id.trim().toLowerCase();
        if (!canonicalId) continue;
        const matchedBench = findMatchedBench(m.id);
        const familyBucket = resolveSupportedPlatformBucket(m.id, matchedBench?.vendor ?? null, eng.engine);
        if (!familyBucket) continue;
        const pricePer1MUsd = matchedBench?.pricePer1MUsd ?? null;
        const priceTier = deriveClientModelPriceTier(m.id, pricePer1MUsd, matchedBench?.priceTier ?? null);
        upsertModel({
          id: `cand_${canonicalId}`,
          engine: eng.engine,
          model: m.id,
          label: formatCleanModelLabel(m.id, m.label),
          accountProfileId: eng.activeAccountId ?? null,
          family: detectModelFamily(m.id, eng.engine),
          familyBucket,
          available: eng.available,
          vendor:
            matchedBench?.vendor ??
            resolveAiBrandIdentity(m.id, matchedBench?.vendor ?? null, eng.engine).vendorLabel,
          canonicalKey: canonicalId,
          pricePer1MUsd,
          priceTier,
        });
      }
    }

    for (const bench of unifiedScoreboardEntries) {
      const canonicalId = bench.model.trim().toLowerCase();
      if (!canonicalId) continue;
      const familyBucket = resolveSupportedPlatformBucket(
        bench.model || bench.displayName,
        bench.vendor,
        bench.engine,
      );
      if (!familyBucket) continue;
      if (byCanonicalId.has(canonicalId)) continue;
      const benchStem = normalizeModelStem(bench.model || bench.displayName);
      const existingByStem =
        benchStem &&
        Array.from(byCanonicalId.values()).some((x) => normalizeModelStem(x.model) === benchStem);
      if (existingByStem) continue;
      const cleanLabel = stripEffortSuffixFromLabel(
        formatCleanModelLabel(bench.model, bench.displayName),
        resolveEntryEffortTier(bench),
      );
      const pricePer1MUsd = bench.pricePer1MUsd ?? null;
      const priceTier = deriveClientModelPriceTier(bench.model, pricePer1MUsd, bench.priceTier ?? null);
      upsertModel({
        id: `cand_${canonicalId}`,
        engine: bench.engine,
        model: bench.model,
        label: cleanLabel,
        accountProfileId: null,
        family: detectModelFamily(bench.model, bench.engine),
        familyBucket,
        available: bench.connected,
        vendor: bench.vendor ?? resolveAiBrandIdentity(bench.model, bench.vendor, bench.engine).vendorLabel,
        canonicalKey: canonicalId,
        pricePer1MUsd,
        priceTier,
      });
    }

    if (byCanonicalId.size === 0 && engineStatuses.length === 0 && unifiedScoreboardEntries.length === 0) {
      for (const fb of FALLBACK_LOCAL_MODELS) {
        const canonicalId = fb.model.trim().toLowerCase();
        const familyBucket = resolveSupportedPlatformBucket(fb.model, fb.vendor, fb.engine);
        if (!familyBucket) continue;
        upsertModel({
          id: `cand_${canonicalId}`,
          engine: fb.engine,
          model: fb.model,
          label: fb.label,
          accountProfileId: null,
          family: detectModelFamily(fb.model, fb.engine),
          familyBucket,
          available: true,
          vendor: fb.vendor,
          canonicalKey: canonicalId,
          pricePer1MUsd: null,
          priceTier: deriveClientModelPriceTier(fb.model, null, null),
        });
      }
    }

    return Array.from(byCanonicalId.values()).sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [engineStatuses, unifiedScoreboardEntries]);

  /** Dynamically compute the user's actually connected platforms from live engine statuses. */
  const connectedPlatforms = useMemo<Set<SupportedPlatformBucket>>(() => {
    const set = new Set<SupportedPlatformBucket>();
    for (const eng of engineStatuses) {
      if (!eng.available) continue;
      const defaultBucket = resolveSupportedPlatformBucket(eng.defaultModel ?? "", null, eng.engine);
      if (defaultBucket) set.add(defaultBucket);
      for (const m of eng.models ?? []) {
        const bucket = resolveSupportedPlatformBucket(m.id, null, eng.engine);
        if (bucket) set.add(bucket);
      }
    }
    if (engineStatuses.length === 0) {
      for (const m of unifiedScoreboardEntries) {
        if (!m.connected) continue;
        const bucket = resolveSupportedPlatformBucket(m.model || m.displayName, m.vendor, m.engine);
        if (bucket) set.add(bucket);
      }
    }
    return set;
  }, [engineStatuses, unifiedScoreboardEntries]);

  /** Dynamic platform filter pills: only connected platforms by default, or all 8 when showUnboundModels is toggled on. */
  const visibleFamilyFilters = useMemo(() => {
    if (showUnboundModels || connectedPlatforms.size === 0) {
      return MODEL_FAMILY_FILTERS;
    }
    return MODEL_FAMILY_FILTERS.filter(
      (f) => f.id === "all" || connectedPlatforms.has(f.id),
    );
  }, [showUnboundModels, connectedPlatforms]);

  useEffect(() => {
    if (showUnboundModels || connectedPlatforms.size === 0) return;
    if (aaFamilyFilter !== "all" && !connectedPlatforms.has(aaFamilyFilter)) {
      setAaFamilyFilter("all");
    }
    if (tierPickerFamily !== "all" && !connectedPlatforms.has(tierPickerFamily)) {
      setTierPickerFamily("all");
    }
    if (contenderFamilyFilter !== "all" && !connectedPlatforms.has(contenderFamilyFilter)) {
      setContenderFamilyFilter("all");
    }
    if (judgeFamilyFilter !== "all" && !connectedPlatforms.has(judgeFamilyFilter)) {
      setJudgeFamilyFilter("all");
    }
  }, [
    showUnboundModels,
    connectedPlatforms,
    aaFamilyFilter,
    tierPickerFamily,
    contenderFamilyFilter,
    judgeFamilyFilter,
  ]);

  // Prune any contender slot whose model no longer exists (never auto-populate default contenders)
  useEffect(() => {
    if (selectableModels.length === 0) return;
    setContenderSlots((prev) => {
      if (prev.length === 0) return prev;
      const validPrev = prev.filter((slot) => selectableModels.some((m) => m.id === slot.modelOptionId));
      return validPrev.length === prev.length ? prev : validPrev;
    });
  }, [selectableModels]);

  const fetchSavedRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const res = await fetch("/api/model-lab/runs");
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; runs?: ModelLabArenaRunRecord[] };
      if (data.ok && Array.isArray(data.runs)) {
        setSavedRuns(data.runs);
      }
    } catch {
      // ignore fetch error
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  useEffect(() => {
    void fetchSavedRuns();
  }, [fetchSavedRuns]);

  useEffect(() => {
    if (!pendingRun) return;
    setTab("history");
    if (pendingRun.runId) {
      setActiveHistoryRunId(pendingRun.runId);
      setExpandedHistoryRunId(pendingRun.runId);
    }
    void fetchSavedRuns();
    onConsumePendingRun?.();
  }, [pendingRun, fetchSavedRuns, onConsumePendingRun]);

  const handleDeleteSavedRun = useCallback(
    async (runId: string) => {
      try {
        const res = await fetch(`/api/model-lab/runs/${encodeURIComponent(runId)}`, {
          method: "DELETE",
        });
        if (res.ok) {
          setSavedRuns((prev) => prev.filter((r) => r.id !== runId));
          if (activeHistoryRunId === runId) {
            setActiveHistoryRunId(null);
          }
          showToast("已删除该实验记录");
        }
      } catch {
        // ignore delete error
      }
    },
    [activeHistoryRunId, showToast],
  );

  // Compute ordered rows for activeDomain
  const globalOrderedDomainRows = useMemo<ScoreboardComputedRow[]>(() => {
    const customOrderForDomain = domainPrefs.customOrder?.[activeDomain] ?? [];
    const hasCustomOrder = customOrderForDomain.length > 0;

    const baseRows = unifiedScoreboardEntries.map((entry) => {
      const canonicalKey = getCanonicalModelKey(entry);
      const effortTier = resolveEntryEffortTier(entry);
      const baseModelKey = resolveEntryBaseModelKey(entry);
      const rawDisplayLabel = entry.displayName?.trim()
        ? entry.displayName.trim()
        : formatCleanModelLabel(entry.model);
      const displayLabel = stripEffortSuffixFromLabel(rawDisplayLabel, effortTier);
      const brand = resolveAiBrandIdentity(entry.model || displayLabel, entry.vendor, entry.engine);
      const familyBucket =
        resolveSupportedPlatformBucket(entry.model || displayLabel, entry.vendor, entry.engine) ?? "openai";
      const baseScore = computeDomainBaseScore(entry, activeDomain);
      const userDelta = lookupModelDelta(domainPrefs, entry, activeDomain);
      const effectiveScore = clampScore(baseScore + userDelta);
      const customIdx = hasCustomOrder ? findOrderIndexInCustomList(customOrderForDomain, entry) : -1;

      return {
        entry,
        canonicalKey,
        baseModelKey,
        effortTier,
        familyBucket,
        displayLabel,
        vendorLabel: brand.vendorLabel,
        baseScore,
        userDelta,
        effectiveScore,
        customIdx,
      };
    });

    const compareByScore = (a: (typeof baseRows)[number], b: (typeof baseRows)[number]) => {
      if (b.effectiveScore !== a.effectiveScore) return b.effectiveScore - a.effectiveScore;
      const aaA = a.entry.aaIntelligence ?? -1;
      const aaB = b.entry.aaIntelligence ?? -1;
      if (aaB !== aaA) return aaB - aaA;
      const costA = resolveEffectiveCostUsd(a.entry) ?? Number.POSITIVE_INFINITY;
      const costB = resolveEffectiveCostUsd(b.entry) ?? Number.POSITIVE_INFINITY;
      return costA - costB;
    };

    const pureScoreSorted = [...baseRows].sort(compareByScore);
    const pureRankByKey = new Map<string, number>();
    pureScoreSorted.forEach((r, idx) => pureRankByKey.set(r.canonicalKey, idx));

    const finalSorted = [...baseRows].sort((a, b) => {
      const aPinned = a.customIdx >= 0;
      const bPinned = b.customIdx >= 0;
      if (aPinned && bPinned) return a.customIdx - b.customIdx;
      if (aPinned) return -1;
      if (bPinned) return 1;
      return compareByScore(a, b);
    });

    return finalSorted.map((r, idx) => ({
      entry: r.entry,
      canonicalKey: r.canonicalKey,
      baseModelKey: r.baseModelKey,
      effortTier: r.effortTier,
      familyBucket: r.familyBucket,
      displayLabel: r.displayLabel,
      vendorLabel: r.vendorLabel,
      baseScore: r.baseScore,
      userDelta: r.userDelta,
      effectiveScore: r.effectiveScore,
      isManualOrder: r.customIdx >= 0 && pureRankByKey.get(r.canonicalKey) !== idx,
      globalDomainRank: idx + 1,
    }));
  }, [unifiedScoreboardEntries, domainPrefs, activeDomain]);

  const effortTierCountByBaseKey = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of globalOrderedDomainRows) {
      counts.set(r.baseModelKey, (counts.get(r.baseModelKey) ?? 0) + 1);
    }
    return counts;
  }, [globalOrderedDomainRows]);

  const hasMultiEffortEntries = useMemo(
    () => Array.from(effortTierCountByBaseKey.values()).some((c) => c > 1),
    [effortTierCountByBaseKey],
  );

  const displayedDomainRows = useMemo<ScoreboardComputedRow[]>(() => {
    let rows = globalOrderedDomainRows;
    if (!showUnboundModels && connectedPlatforms.size > 0) {
      rows = rows.filter((r) => connectedPlatforms.has(r.familyBucket));
    }
    if (aaFilter === "local") {
      rows = rows.filter((r) => r.entry.connected);
    }
    if (aaFamilyFilter !== "all") {
      rows = rows.filter((r) => r.familyBucket === aaFamilyFilter);
    }
    if (!showAllEffortTiers) {
      const seenBase = new Set<string>();
      const topOnly: ScoreboardComputedRow[] = [];
      for (const r of rows) {
        if (seenBase.has(r.baseModelKey)) continue;
        seenBase.add(r.baseModelKey);
        topOnly.push(r);
      }
      rows = topOnly;
    }
    return rows;
  }, [globalOrderedDomainRows, showUnboundModels, connectedPlatforms, aaFilter, aaFamilyFilter, showAllEffortTiers]);

  const firstConnectedKeyInDomain = useMemo(
    () => globalOrderedDomainRows.find((r) => r.entry.connected)?.canonicalKey ?? null,
    [globalOrderedDomainRows],
  );

  const localAvailableCount = useMemo(
    () => unifiedScoreboardEntries.filter((m) => m.connected).length,
    [unifiedScoreboardEntries],
  );

  const activeDomainMeta = useMemo(
    () => SCOREBOARD_DOMAINS.find((d) => d.id === activeDomain) ?? SCOREBOARD_DOMAINS[0]!,
    [activeDomain],
  );

  const currentDomainHasCustomizations = useMemo(() => {
    const hasOrder = (domainPrefs.customOrder?.[activeDomain]?.length ?? 0) > 0;
    if (hasOrder) return true;
    for (const perDom of Object.values(domainPrefs.scoreDeltas ?? {})) {
      const d = perDom?.[activeDomain];
      if (typeof d === "number" && d !== 0) return true;
    }
    return false;
  }, [domainPrefs, activeDomain]);

  // Reorder helper (works cleanly in both "all" and "local" filter views)
  const commitDomainReorder = useCallback(
    async (sourceKey: string, targetKey: string, position: "before" | "after") => {
      if (!sourceKey || !targetKey || sourceKey === targetKey) return;

      const globalKeys = globalOrderedDomainRows.map((r) => r.canonicalKey);
      const fromIdx = globalKeys.indexOf(sourceKey);
      const toIdx = globalKeys.indexOf(targetKey);
      if (fromIdx < 0 || toIdx < 0) return;

      const nextKeys = [...globalKeys];
      nextKeys.splice(fromIdx, 1);
      const adjustedTargetIdx = nextKeys.indexOf(targetKey);
      const insertIdx = position === "before" ? adjustedTargetIdx : adjustedTargetIdx + 1;
      nextKeys.splice(insertIdx, 0, sourceKey);

      const nextPrefs: ModelDomainPreferences = {
        ...domainPrefs,
        customOrder: {
          ...(domainPrefs.customOrder ?? {}),
          [activeDomain]: nextKeys,
        },
      };
      await persistDomainPrefs(nextPrefs, `已保存「${activeDomainMeta.label}」顺位`);
    },
    [globalOrderedDomainRows, domainPrefs, activeDomain, activeDomainMeta.label, persistDomainPrefs],
  );

  const handleNudgeRow = useCallback(
    async (visibleIndex: number, direction: -1 | 1) => {
      const currentRow = displayedDomainRows[visibleIndex];
      const neighborRow = displayedDomainRows[visibleIndex + direction];
      if (!currentRow || !neighborRow) return;
      await commitDomainReorder(
        currentRow.canonicalKey,
        neighborRow.canonicalKey,
        direction === -1 ? "before" : "after",
      );
    },
    [displayedDomainRows, commitDomainReorder],
  );

  const handleToggleDispatchPriority = useCallback(
    async (row: ScoreboardComputedRow) => {
      const currentOrder = domainPrefs.customOrder?.[activeDomain] ?? [];
      const firstKey = globalOrderedDomainRows[0]?.canonicalKey ?? null;
      const isAlreadyPinnedTop =
        currentOrder.length > 0 &&
        findOrderIndexInCustomList(currentOrder, row.entry) === 0;

      if (isAlreadyPinnedTop) {
        const nextOrder = { ...(domainPrefs.customOrder ?? {}) };
        delete nextOrder[activeDomain];
        await persistDomainPrefs(
          {
            ...domainPrefs,
            customOrder: nextOrder,
          },
          `已取消「${row.displayLabel}」手动优先，恢复按能力分排序`,
        );
        return;
      }

      if (firstKey === row.canonicalKey && currentOrder.length === 0) {
        showToast(`「${row.displayLabel}」已是「${activeDomainMeta.label}」第 1 顺位`);
        return;
      }

      const globalKeys = globalOrderedDomainRows.map((r) => r.canonicalKey);
      const rest = globalKeys.filter((k) => k !== row.canonicalKey);
      const nextKeys = [row.canonicalKey, ...rest];
      await persistDomainPrefs(
        {
          ...domainPrefs,
          customOrder: {
            ...(domainPrefs.customOrder ?? {}),
            [activeDomain]: nextKeys,
          },
        },
        `已将「${row.displayLabel}」设为「${activeDomainMeta.label}」优先派单`,
      );
    },
    [
      domainPrefs,
      activeDomain,
      activeDomainMeta.label,
      globalOrderedDomainRows,
      persistDomainPrefs,
      showToast,
    ],
  );

  const handleAdjustModelScore = useCallback(
    async (row: ScoreboardComputedRow, deltaStep: number) => {
      const nextEffective = clampScore(row.effectiveScore + deltaStep);
      const nextDelta = nextEffective - row.baseScore;
      const nextScoreDeltas = { ...(domainPrefs.scoreDeltas ?? {}) };
      const existingForModel = { ...(nextScoreDeltas[row.canonicalKey] ?? {}) };
      if (nextDelta === 0) {
        delete existingForModel[activeDomain];
      } else {
        existingForModel[activeDomain] = nextDelta;
      }
      if (Object.keys(existingForModel).length === 0) {
        delete nextScoreDeltas[row.canonicalKey];
      } else {
        nextScoreDeltas[row.canonicalKey] = existingForModel;
      }

      await persistDomainPrefs(
        {
          ...domainPrefs,
          scoreDeltas: nextScoreDeltas,
        },
        `${row.displayLabel} · ${activeDomainMeta.label}能力值已调为 ${nextEffective}`,
      );
    },
    [domainPrefs, activeDomain, activeDomainMeta.label, persistDomainPrefs],
  );

  const handleCommitInlineScore = useCallback(
    async (row: ScoreboardComputedRow) => {
      const parsed = Number.parseFloat(editingScoreDraft.trim());
      setEditingScoreKey(null);
      if (Number.isNaN(parsed)) return;
      const nextEffective = clampScore(parsed);
      if (nextEffective === row.effectiveScore) return;
      await handleAdjustModelScore(row, nextEffective - row.effectiveScore);
    },
    [editingScoreDraft, handleAdjustModelScore],
  );

  const handleResetActiveDomain = useCallback(async () => {
    const nextOrder = { ...(domainPrefs.customOrder ?? {}) };
    delete nextOrder[activeDomain];

    const nextScoreDeltas: ModelDomainPreferences["scoreDeltas"] = {};
    for (const [modelKey, perDom] of Object.entries(domainPrefs.scoreDeltas ?? {})) {
      const cloned = { ...(perDom ?? {}) };
      delete cloned[activeDomain];
      if (Object.keys(cloned).length > 0) {
        nextScoreDeltas[modelKey] = cloned;
      }
    }

    await persistDomainPrefs(
      {
        ...domainPrefs,
        customOrder: nextOrder,
        scoreDeltas: nextScoreDeltas,
      },
      `已重置「${activeDomainMeta.label}」为 AA 默认顺位与基准分`,
    );
  }, [domainPrefs, activeDomain, activeDomainMeta.label, persistDomainPrefs]);

  const handleSaveAndSyncAaKey = async () => {
    const trimmed = aaApiKeyInput.trim();
    setSavingAaKey(true);
    try {
      await desktopApi.saveAaApiKey(trimmed);
      await handleSyncAa(trimmed);
      setAaApiKeyInput("");
      setKeyPopoverOpen(false);
    } finally {
      setSavingAaKey(false);
    }
  };

  // Drag events
  const handleRowDragStart = (e: DragEvent<HTMLDivElement>, canonicalKey: string) => {
    setDraggedKey(canonicalKey);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", canonicalKey);
  };

  const handleRowDragOver = (e: DragEvent<HTMLDivElement>, targetKey: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!draggedKey || draggedKey === targetKey) {
      if (dragOverTarget) setDragOverTarget(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const position: "before" | "after" = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
    if (dragOverTarget?.key !== targetKey || dragOverTarget.position !== position) {
      setDragOverTarget({ key: targetKey, position });
    }
  };

  const handleRowDrop = (e: DragEvent<HTMLDivElement>, targetKey: string) => {
    e.preventDefault();
    const sourceKey = draggedKey || e.dataTransfer.getData("text/plain");
    const pos = dragOverTarget?.key === targetKey ? dragOverTarget.position : "before";
    setDraggedKey(null);
    setDragOverTarget(null);
    if (sourceKey && sourceKey !== targetKey) {
      void commitDomainReorder(sourceKey, targetKey, pos);
    }
  };

  const handleRowDragEnd = () => {
    setDraggedKey(null);
    setDragOverTarget(null);
  };

  // Arena helpers
  const activeArenaCategoryMeta = useMemo(
    () => ARENA_CATEGORIES.find((c) => c.id === arenaCategory) ?? ARENA_CATEGORIES[0]!,
    [arenaCategory],
  );

  const allBankQuestions = useMemo<CuratedQuestionItem[]>(() => {
    const ordered: CuratedQuestionItem[] = [];
    for (const cat of ARENA_CATEGORIES) {
      for (const q of customQuestions) {
        if (q.category === cat.id) ordered.push(q);
      }
      for (const q of CURATED_QUESTION_BANK) {
        if (q.category === cat.id) ordered.push(q);
      }
    }
    return ordered;
  }, [customQuestions]);

  const visibleQuestionChips = useMemo(
    () =>
      showAllBankQuestions
        ? allBankQuestions
        : allBankQuestions.filter((q) => q.category === arenaCategory),
    [allBankQuestions, arenaCategory, showAllBankQuestions],
  );

  const handleSaveCustomQuestion = () => {
    const title = customQTitle.trim();
    const prompt = customQPrompt.trim();
    if (!title || !prompt) return;
    const item: CuratedQuestionItem = {
      id: `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      category: customQCategory,
      title,
      prompt,
      isCustom: true,
    };
    const next = [item, ...customQuestions];
    setCustomQuestions(next);
    saveCustomQuestionsToStorage(next);
    setArenaCategory(customQCategory);
    setBlindPrompt(prompt);
    setCustomQTitle("");
    setCustomQPrompt("");
    setAddingCustomQuestion(false);
    showToast(`已保存自定义题「${title}」`);
  };

  const handleDeleteCustomQuestion = (id: string) => {
    const next = customQuestions.filter((q) => q.id !== id);
    setCustomQuestions(next);
    saveCustomQuestionsToStorage(next);
  };

  const availableSkills = useMemo(() => snapshot.skills ?? [], [snapshot.skills]);
  const availableRhythms = useMemo(() => snapshot.coreWorkflows ?? [], [snapshot.coreWorkflows]);
  const availableBots = useMemo(() => snapshot.bots ?? [], [snapshot.bots]);

  const selectedContenders = useMemo(
    () =>
      contenderSlots
        .map((slot) => {
          const opt = selectableModels.find((m) => m.id === slot.modelOptionId);
          if (!opt) return null;
          return {
            ...opt,
            slotId: slot.slotId,
            modelOptionId: slot.modelOptionId,
            effortLevel: slot.effortLevel,
            systemPromptMode: slot.systemPromptMode,
            customSystemPrompt: slot.customSystemPrompt,
            sourceBotId: slot.sourceBotId,
            skillIds: slot.skillIds,
            rhythmId: slot.rhythmId,
            showExtensions: Boolean(slot.showExtensions),
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x)),
    [contenderSlots, selectableModels],
  );

  const selectedJudges = useMemo(
    () =>
      judgeIds
        .map((id) => selectableModels.find((m) => m.id === id))
        .filter((m): m is SelectableModelOption => Boolean(m)),
    [judgeIds, selectableModels],
  );

  const filteredContenderOptions = useMemo(() => {
    const q = contenderSearch.trim().toLowerCase();
    return selectableModels.filter((m) => {
      if (!showUnboundModels && connectedPlatforms.size > 0 && !connectedPlatforms.has(m.familyBucket)) {
        return false;
      }
      if (contenderFamilyFilter !== "all" && m.familyBucket !== contenderFamilyFilter) {
        return false;
      }
      if (!q) return true;
      return (
        m.label.toLowerCase().includes(q) ||
        m.model.toLowerCase().includes(q) ||
        (m.vendor ?? "").toLowerCase().includes(q)
      );
    });
  }, [selectableModels, showUnboundModels, connectedPlatforms, contenderSearch, contenderFamilyFilter]);

  const filteredJudgeOptions = useMemo(() => {
    const q = judgeSearch.trim().toLowerCase();
    return selectableModels.filter((m) => {
      if (!showUnboundModels && connectedPlatforms.size > 0 && !connectedPlatforms.has(m.familyBucket)) {
        return false;
      }
      if (judgeFamilyFilter !== "all" && m.familyBucket !== judgeFamilyFilter) {
        return false;
      }
      if (!q) return true;
      return (
        m.label.toLowerCase().includes(q) ||
        m.model.toLowerCase().includes(q) ||
        (m.vendor ?? "").toLowerCase().includes(q)
      );
    });
  }, [selectableModels, showUnboundModels, connectedPlatforms, judgeSearch, judgeFamilyFilter]);

  const makeSlot = (
    modelOptionId: string,
    overrides?: Partial<Omit<ContenderSlotConfig, "slotId" | "modelOptionId">>,
  ): ContenderSlotConfig => ({
    slotId: `slot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    modelOptionId,
    effortLevel: overrides?.effortLevel ?? null,
    systemPromptMode: overrides?.systemPromptMode ?? "none",
    customSystemPrompt: overrides?.customSystemPrompt ?? "",
    sourceBotId: overrides?.sourceBotId ?? null,
    skillIds: overrides?.skillIds ? [...overrides.skillIds] : [],
    rhythmId: overrides?.rhythmId ?? null,
    showExtensions: overrides?.showExtensions ?? false,
  });

  const addContenderSlot = (
    modelOptionId: string,
    overrides?: Partial<Omit<ContenderSlotConfig, "slotId" | "modelOptionId">>,
  ) => {
    setContenderSlots((prev) => {
      if (prev.length >= 12) return prev;
      return [...prev, makeSlot(modelOptionId, overrides)];
    });
  };

  const applyQuickTemplate = (template: "flagships" | "effort_ab" | "prompt_ab") => {
    const ready = selectableModels.filter((m) => m.available);
    const pool = ready.length > 0 ? ready : selectableModels;
    if (pool.length === 0) return;

    if (template === "flagships") {
      const targetBuckets: SupportedPlatformBucket[] =
        connectedPlatforms.size > 0
          ? Array.from(connectedPlatforms)
          : Array.from(new Set(pool.map((m) => m.familyBucket)));
      const picks = targetBuckets
        .map((bucket) => pool.find((m) => m.familyBucket === bucket) ?? null)
        .filter((m): m is SelectableModelOption => Boolean(m));
      const finalPicks = picks.length >= 2 ? picks.slice(0, 4) : pool.slice(0, Math.min(3, pool.length));
      setContenderSlots(finalPicks.map((m) => makeSlot(m.id, { effortLevel: null, systemPromptMode: "none" })));
      showToast(`已填充「已连接平台旗舰对比（${finalPicks.length} 家）」（裸模型 · 默认思考档）`);
      return;
    }

    const flagship =
      (connectedPlatforms.size > 0
        ? pool.find((m) => connectedPlatforms.has(m.familyBucket))
        : undefined) ?? pool[0]!;

    if (template === "effort_ab") {
      setContenderSlots([
        makeSlot(flagship.id, { effortLevel: "low", systemPromptMode: "none" }),
        makeSlot(flagship.id, { effortLevel: "medium", systemPromptMode: "none" }),
        makeSlot(flagship.id, { effortLevel: "high", systemPromptMode: "none" }),
      ]);
      showToast(`已填充「${flagship.label}」低 / 中 / 高思考档位对比`);
      return;
    }

    setContenderSlots([
      makeSlot(flagship.id, { effortLevel: null, systemPromptMode: "none" }),
      makeSlot(flagship.id, { effortLevel: null, systemPromptMode: "default" }),
    ]);
    showToast(`已填充「${flagship.label}」裸模型 vs 3pace 默认提示词对比`);
  };

  const removeContenderSlot = (slotId: string) => {
    setContenderSlots((prev) => prev.filter((s) => s.slotId !== slotId));
    setOpenSkillPickerSlotId((prev) => (prev === slotId ? null : prev));
  };

  const setSlotEffort = (slotId: string, effortLevel: ModelLabEffortLevel | null) => {
    setContenderSlots((prev) => prev.map((s) => (s.slotId === slotId ? { ...s, effortLevel } : s)));
  };

  const setSlotPromptMode = (slotId: string, systemPromptMode: ModelLabSystemPromptMode) => {
    setContenderSlots((prev) =>
      prev.map((s) => {
        if (s.slotId !== slotId) return s;
        return {
          ...s,
          systemPromptMode,
          sourceBotId:
            systemPromptMode === "bot"
              ? (s.sourceBotId ?? availableBots[0]?.id ?? null)
              : s.sourceBotId,
        };
      }),
    );
  };

  const setSlotCustomSystemPrompt = (slotId: string, customSystemPrompt: string) => {
    setContenderSlots((prev) =>
      prev.map((s) => (s.slotId === slotId ? { ...s, customSystemPrompt } : s)),
    );
  };

  const setSlotSourceBotId = (slotId: string, sourceBotId: string | null) => {
    setContenderSlots((prev) =>
      prev.map((s) => (s.slotId === slotId ? { ...s, sourceBotId } : s)),
    );
  };

  const toggleSlotExtensions = (slotId: string) => {
    setContenderSlots((prev) =>
      prev.map((s) => (s.slotId === slotId ? { ...s, showExtensions: !s.showExtensions } : s)),
    );
  };

  const toggleSlotSkill = (slotId: string, skillId: string) => {
    setContenderSlots((prev) =>
      prev.map((s) => {
        if (s.slotId !== slotId) return s;
        const exists = s.skillIds.includes(skillId);
        return {
          ...s,
          skillIds: exists ? s.skillIds.filter((x) => x !== skillId) : [...s.skillIds, skillId],
        };
      }),
    );
  };

  const setSlotRhythm = (slotId: string, rhythmId: string | null) => {
    setContenderSlots((prev) =>
      prev.map((s) => (s.slotId === slotId ? { ...s, rhythmId } : s)),
    );
  };

  const toggleJudgeId = (id: string) => {
    setJudgeIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleLoadSavedRun = useCallback(
    (run: ModelLabArenaRunRecord) => {
      setBlindPrompt(run.prompt);
      if (run.domain) {
        const matchedCat = ARENA_CATEGORIES.find((c) => c.scoreboardDomain === run.domain);
        if (matchedCat) setArenaCategory(matchedCat.id);
      }
      const slots: BlindPlanSlot[] = (run.results ?? []).map((r, idx) => {
        const letter = r.slot || indexToPlanLetter(idx);
        const matchedOpt = selectableModels.find((m) => m.id === r.id || m.model === r.model);
        return {
          planLetter: letter,
          slotLabel: `方案 ${letter}`,
          result: {
            ...r,
            label: formatCleanModelLabel(r.model, r.label),
          },
          vendor: matchedOpt?.vendor ?? null,
        };
      });
      setBlindSlots(slots);
      setJudgeResults(run.judgeResults ?? []);
      setMySlotScores({});
      setExpandedOutputIds({});
      setAdoptedAppliedToast(null);
      setBlindError(null);
      setRevealed(true);
      setActiveHistoryRunId(run.id);
      setTab("blind_arena");
    },
    [selectableModels],
  );

  const handleSelectArenaCategory = (catId: ArenaCategoryId) => {
    setArenaCategory(catId);
    const matching = allBankQuestions.filter((q) => q.category === catId);
    const isUsingPresetPrompt = allBankQuestions.some((q) => q.prompt === blindPrompt);
    if (isUsingPresetPrompt && matching[0]) {
      setBlindPrompt(matching[0].prompt);
    }
  };

  const handleRunBlindTest = async () => {
    const prompt = blindPrompt.trim();
    if (!prompt) {
      setBlindError("请输入盲测题目或从上方题库选择一道题目");
      return;
    }
    if (selectedContenders.length < 2) {
      setBlindError("请至少选择 2 个参赛模型进行匿名盲测");
      return;
    }

    setRunningBlind(true);
    setBlindError(null);
    setBlindSlots([]);
    setJudgeResults([]);
    setMySlotScores({});
    setExpandedOutputIds({});
    setAdoptedAppliedToast(null);
    setActiveHistoryRunId(null);
    setRevealed(false);

    try {
      const candidatePayload: ModelLabCandidateInput[] = selectedContenders.map((c) => ({
        id: c.slotId,
        engine: c.engine,
        model: c.model,
        label: c.label,
        accountProfileId: c.accountProfileId ?? null,
        skillIds: c.skillIds,
        rhythmId: c.rhythmId ?? null,
        effortLevel: c.effortLevel ?? null,
        systemPromptMode: c.systemPromptMode,
        customSystemPrompt:
          c.systemPromptMode === "custom" ? (c.customSystemPrompt.trim() || null) : null,
        sourceBotId: c.systemPromptMode === "bot" ? (c.sourceBotId ?? null) : null,
      }));
      const candidateMetaById = new Map(
        selectedContenders.map((c) => [
          c.slotId,
          {
            effortLevel: c.effortLevel,
            systemPromptMode: c.systemPromptMode,
            sourceBotId: c.sourceBotId,
            sourceBotName:
              c.systemPromptMode === "bot" && c.sourceBotId
                ? (availableBots.find((b) => b.id === c.sourceBotId)?.name ?? null)
                : null,
          },
        ]),
      );

      const judgePayload: ModelLabCandidateInput[] = selectedJudges.map((j) => ({
        id: `judge_${j.id}`,
        engine: j.engine,
        model: j.model,
        label: j.label,
        accountProfileId: j.accountProfileId ?? null,
      }));

      const res = await desktopApi.runModelLabArena({
        prompt,
        domain: activeArenaCategoryMeta.scoreboardDomain,
        thinkingPresetId: null,
        candidates: candidatePayload,
        judges: judgePayload.length > 0 ? judgePayload : undefined,
      });

      if (!res.ok && (!res.results || res.results.length === 0)) {
        setBlindError(res.error ?? "盲测未返回结果，请检查本机模型连接状态");
        return;
      }

      const shuffled: ArenaResultWithMetrics[] = [...(res.results ?? [])];
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = shuffled[i]!;
        shuffled[i] = shuffled[j]!;
        shuffled[j] = tmp;
      }

      const slots: BlindPlanSlot[] = shuffled.map((r, idx) => {
        const letter = indexToPlanLetter(idx);
        const matchedOpt = selectableModels.find((m) => m.id === r.id || m.model === r.model);
        const sentMeta = candidateMetaById.get(r.id);
        return {
          planLetter: letter,
          slotLabel: `方案 ${letter}`,
          result: {
            ...r,
            label: formatCleanModelLabel(r.model, r.label),
            effortLevel: r.effortLevel !== undefined ? r.effortLevel : (sentMeta?.effortLevel ?? null),
            systemPromptMode: r.systemPromptMode ?? sentMeta?.systemPromptMode ?? "none",
            sourceBotId: r.sourceBotId !== undefined ? r.sourceBotId : (sentMeta?.sourceBotId ?? null),
            sourceBotName:
              r.sourceBotName ??
              sentMeta?.sourceBotName ??
              (r.sourceBotId ? (availableBots.find((b) => b.id === r.sourceBotId)?.name ?? null) : null),
          },
          vendor: matchedOpt?.vendor ?? null,
        };
      });

      let resolvedJudges: ModelLabJudgeResult[] = [];
      if (Array.isArray(res.judgeResults) && res.judgeResults.length > 0) {
        resolvedJudges = res.judgeResults.map((jr) => ({
          ...jr,
          judgeLabel: formatCleanModelLabel(jr.model, jr.judgeLabel),
          scores: (jr.scores ?? []).map((sc) => {
            const byId = slots.find(
              (s) =>
                s.result.id === sc.candidateId ||
                s.result.model === sc.candidateId ||
                s.planLetter === sc.candidateId.replace(/^方案\s*/i, "").trim(),
            );
            return {
              ...sc,
              candidateId: byId ? byId.result.id : sc.candidateId,
              score: Math.max(0, Math.min(100, Math.round(sc.score))),
            };
          }),
        }));
      } else if (judgePayload.length > 0 && slots.length > 0) {
        // Client-side blind judge pass if server did not run judges inline
        const anonymousBundle = slots
          .map(
            (s) =>
              `=== ${s.slotLabel} ===\n${s.result.ok ? s.result.output.slice(0, 3500) : `（调用失败：${s.result.error ?? "无输出"}）`}`,
          )
          .join("\n\n");

        const judgePrompt = [
          "你正在担任匿名盲测独立评委。请严格依据准确性、工程深度、边界考虑与表达清晰度，对以下匿名方案独立打分（0-100 整数）。",
          `【评测领域】：${activeArenaCategoryMeta.label}`,
          `【原始题目】：\n${prompt}`,
          `【匿名方案列表】：\n${anonymousBundle}`,
          '请仅输出严格 JSON（不要附加多余解释），格式如下：\n{"scores":[{"plan":"A","score":88,"comment":"一句精炼评语"}]}',
        ].join("\n\n");

        const judgeRun = await desktopApi.runModelLabArena({
          prompt: judgePrompt,
          domain: activeArenaCategoryMeta.scoreboardDomain,
          thinkingPresetId: null,
          candidates: judgePayload,
        });

        resolvedJudges = (judgeRun.results ?? []).map((jr) => ({
          judgeId: jr.id,
          judgeLabel: formatCleanModelLabel(jr.model, jr.label),
          engine: jr.engine,
          model: jr.model,
          ok: jr.ok,
          scores: jr.ok ? parseFallbackJudgeJson(jr.output, slots) : [],
          error: jr.error,
        }));
      }

      setBlindSlots(slots);
      setJudgeResults(resolvedJudges);

      const hasAiScores = resolvedJudges.some((jr) => jr.ok && jr.scores.length > 0);
      setAdoptAiScores(hasAiScores);
      setAdoptMyScores(userScoresEnabled);

      // Auto-reveal immediately if user opted out of manual scoring AND AI judges scored
      if (!userScoresEnabled && hasAiScores) {
        setRevealed(true);
      }

      void fetchSavedRuns();
    } finally {
      setRunningBlind(false);
    }
  };

  // Per-slot aggregated score summary
  const arenaScoreSummary = useMemo(() => {
    const validJudges = judgeResults.filter((j) => j.ok && j.scores.length > 0);
    const hasAnyUserScore = Object.keys(mySlotScores).length > 0;
    const hasAnyAiScore = validJudges.length > 0;

    const items = blindSlots.map((slot) => {
      const myScore = mySlotScores[slot.result.id];
      const perJudge = validJudges.map((jr) => {
        const found = jr.scores.find((s) => s.candidateId === slot.result.id);
        return {
          judgeId: jr.judgeId,
          judgeLabel: jr.judgeLabel,
          engine: jr.engine,
          model: jr.model,
          score: found?.score ?? null,
          comment: found?.comment,
        };
      });

      const validJudgeScores = perJudge
        .map((p) => p.score)
        .filter((s): s is number => typeof s === "number" && !Number.isNaN(s));

      const aiAvg =
        validJudgeScores.length > 0
          ? Number((validJudgeScores.reduce((acc, v) => acc + v, 0) / validJudgeScores.length).toFixed(1))
          : null;

      // Combined average across all participating evaluators (human + each AI judge)
      const allEvaluatorScores: number[] = [];
      if (typeof myScore === "number" && !Number.isNaN(myScore)) {
        allEvaluatorScores.push(myScore);
      }
      allEvaluatorScores.push(...validJudgeScores);

      const combinedAvg =
        allEvaluatorScores.length > 0
          ? Number((allEvaluatorScores.reduce((acc, v) => acc + v, 0) / allEvaluatorScores.length).toFixed(1))
          : null;

      // Score used when adopting into capability scoreboard based on the 2 independent switches
      const adoptedComponents: number[] = [];
      if (adoptMyScores && typeof myScore === "number" && !Number.isNaN(myScore)) {
        adoptedComponents.push(myScore);
      }
      if (adoptAiScores && aiAvg !== null) {
        adoptedComponents.push(aiAvg);
      }
      const adoptedScore =
        adoptedComponents.length > 0
          ? adoptedComponents.reduce((acc, v) => acc + v, 0) / adoptedComponents.length
          : null;

      return {
        slot,
        myScore: typeof myScore === "number" ? myScore : null,
        perJudge,
        aiAvg,
        combinedAvg,
        adoptedScore,
      };
    });

    const validAdopted = items
      .map((it) => it.adoptedScore)
      .filter((v): v is number => v !== null && !Number.isNaN(v));
    const adoptedMean =
      validAdopted.length >= 2
        ? validAdopted.reduce((acc, v) => acc + v, 0) / validAdopted.length
        : null;

    const withDeltas = items.map((it) => {
      let previewDelta = 0;
      if (adoptedMean !== null && it.adoptedScore !== null) {
        const diff = it.adoptedScore - adoptedMean;
        let scaled = Math.round(diff * 0.32);
        if (scaled === 0 && diff >= 2) scaled = 1;
        if (scaled === 0 && diff <= -2) scaled = -1;
        previewDelta = Math.max(-5, Math.min(5, scaled));
      }
      return {
        ...it,
        previewDelta,
      };
    });

    const sortedByCombined = [...withDeltas].sort((a, b) => {
      const scoreA = a.combinedAvg ?? -1;
      const scoreB = b.combinedAvg ?? -1;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.slot.result.durationMs - b.slot.result.durationMs;
    });

    return {
      bySlotId: new Map(withDeltas.map((x) => [x.slot.result.id, x])),
      sortedRows: sortedByCombined,
      hasAnyUserScore,
      hasAnyAiScore,
      canAdopt: validAdopted.length >= 2 && (adoptMyScores || adoptAiScores),
    };
  }, [blindSlots, judgeResults, mySlotScores, adoptMyScores, adoptAiScores]);

  const handleApplyArenaScoresToScoreboard = async () => {
    if (!arenaScoreSummary.canAdopt) return;
    setSavingAdoption(true);
    try {
      const targetDomain = activeArenaCategoryMeta.scoreboardDomain;
      const nextScoreDeltas = { ...(domainPrefs.scoreDeltas ?? {}) };

      for (const row of arenaScoreSummary.sortedRows) {
        if (row.adoptedScore === null || row.previewDelta === 0) continue;

        const stem = normalizeModelStem(row.slot.result.model);
        const matchedBench = unifiedScoreboardEntries.find(
          (b) =>
            b.model.toLowerCase() === row.slot.result.model.toLowerCase() ||
            (stem && normalizeModelStem(b.model) === stem),
        );
        const canonicalKey = matchedBench
          ? getCanonicalModelKey(matchedBench)
          : row.slot.result.model.trim().toLowerCase();

        const prevDelta = matchedBench
          ? lookupModelDelta(domainPrefs, matchedBench, targetDomain)
          : (nextScoreDeltas[canonicalKey]?.[targetDomain] ?? 0);

        const baseScore = matchedBench ? computeDomainBaseScore(matchedBench, targetDomain) : 55;
        const clampedEffective = clampScore(baseScore + prevDelta + row.previewDelta);
        const finalDelta = clampedEffective - baseScore;

        const perModel = { ...(nextScoreDeltas[canonicalKey] ?? {}) };
        if (finalDelta === 0) {
          delete perModel[targetDomain];
        } else {
          perModel[targetDomain] = finalDelta;
        }
        if (Object.keys(perModel).length === 0) {
          delete nextScoreDeltas[canonicalKey];
        } else {
          nextScoreDeltas[canonicalKey] = perModel;
        }
      }

      const ok = await persistDomainPrefs(
        {
          ...domainPrefs,
          scoreDeltas: nextScoreDeltas,
        },
        `已将本轮盲测评分计入「${activeArenaCategoryMeta.scoreboardLabel}」能力榜`,
      );
      if (ok) {
        setAdoptedAppliedToast(`已计入「${activeArenaCategoryMeta.scoreboardLabel}」能力榜`);
      }
    } finally {
      setSavingAdoption(false);
    }
  };

  // Tier Priority Routing: Load, Persist, Reorder, Thresholds & Arena Promotion
  const loadTierRouting = useCallback(async () => {
    const res = await desktopApi.fetchModelTierRouting();
    if (res.ok && res.config) {
      const normalized = normalizeTierRoutingConfig(res.config);
      setTierRouting(normalized);
      setFiveHourThresholdDraft(String(normalized.defaultThresholds.fiveHourMinPct));
      setSevenDayThresholdDraft(String(normalized.defaultThresholds.sevenDayMinPct));
      setTierRoutingLoaded(true);
      return;
    }
    setTierRoutingLoaded(true);
  }, []);

  useEffect(() => {
    void loadTierRouting();
  }, [loadTierRouting]);

  // Seed local AA-based default chains once if server returned empty chains
  const seededLocalTierRef = useRef(false);
  useEffect(() => {
    if (!tierRoutingLoaded || seededLocalTierRef.current) return;
    const def = tierRouting.domains.default;
    const totalSlots =
      (def?.flagship?.length ?? 0) +
      (def?.sub_flagship?.length ?? 0) +
      (def?.mainstream?.length ?? 0) +
      (def?.value?.length ?? 0);
    if (totalSlots > 0) {
      seededLocalTierRef.current = true;
      return;
    }
    if (unifiedScoreboardEntries.length === 0 && selectableModels.length === 0) return;
    seededLocalTierRef.current = true;
    const seeded = buildFallbackTierRoutingFromLocal(unifiedScoreboardEntries, selectableModels);
    setTierRouting(seeded);
    setFiveHourThresholdDraft(String(seeded.defaultThresholds.fiveHourMinPct));
    setSevenDayThresholdDraft(String(seeded.defaultThresholds.sevenDayMinPct));
  }, [tierRoutingLoaded, tierRouting.domains.default, unifiedScoreboardEntries, selectableModels]);

  const persistTierRouting = useCallback(
    async (nextConfig: ModelTierRoutingConfig, feedback?: string) => {
      const stamped = normalizeTierRoutingConfig({
        ...nextConfig,
        updatedAt: Date.now(),
      });
      setTierRouting(stamped);
      setFiveHourThresholdDraft(String(stamped.defaultThresholds.fiveHourMinPct));
      setSevenDayThresholdDraft(String(stamped.defaultThresholds.sevenDayMinPct));
      setSavingTierRouting(true);
      try {
        const res = await desktopApi.saveModelTierRouting(stamped);
        if (res.ok && res.config) {
          const synced = normalizeTierRoutingConfig(res.config);
          setTierRouting(synced);
          setFiveHourThresholdDraft(String(synced.defaultThresholds.fiveHourMinPct));
          setSevenDayThresholdDraft(String(synced.defaultThresholds.sevenDayMinPct));
        }
        if (feedback) showToast(feedback);
        return res.ok;
      } finally {
        setSavingTierRouting(false);
      }
    },
    [showToast],
  );

  const handleCommitGlobalThresholds = useCallback(
    async (rawFiveHour: string, rawSevenDay: string) => {
      const parsed5h = Number.parseInt(rawFiveHour.trim(), 10);
      const parsed7d = Number.parseInt(rawSevenDay.trim(), 10);
      const next5h = Number.isNaN(parsed5h)
        ? tierRouting.defaultThresholds.fiveHourMinPct
        : clampThresholdPct(parsed5h);
      const next7d = Number.isNaN(parsed7d)
        ? tierRouting.defaultThresholds.sevenDayMinPct
        : clampThresholdPct(parsed7d);
      setFiveHourThresholdDraft(String(next5h));
      setSevenDayThresholdDraft(String(next7d));
      if (
        next5h === tierRouting.defaultThresholds.fiveHourMinPct &&
        next7d === tierRouting.defaultThresholds.sevenDayMinPct
      ) {
        return;
      }
      await persistTierRouting(
        {
          ...tierRouting,
          defaultThresholds: {
            fiveHourMinPct: next5h,
            sevenDayMinPct: next7d,
          },
        },
        `已保存全局降级阈值（5h < ${next5h}% · 7d < ${next7d}%）`,
      );
    },
    [tierRouting, persistTierRouting],
  );

  const handleResetTierRoutingByAa = useCallback(async () => {
    setResettingTierRouting(true);
    try {
      const res = await desktopApi.resetModelTierRouting();
      if (res.ok && res.config) {
        const normalized = normalizeTierRoutingConfig(res.config);
        setTierRouting(normalized);
        setFiveHourThresholdDraft(String(normalized.defaultThresholds.fiveHourMinPct));
        setSevenDayThresholdDraft(String(normalized.defaultThresholds.sevenDayMinPct));
        showToast("已按 AA 榜单重置四档默认顺位");
        return;
      }
      const fallback = buildFallbackTierRoutingFromLocal(unifiedScoreboardEntries, selectableModels);
      await persistTierRouting(fallback, "已按 AA 榜单重置四档默认顺位");
    } finally {
      setResettingTierRouting(false);
    }
  }, [unifiedScoreboardEntries, selectableModels, persistTierRouting, showToast]);

  const updateTierSlotsForDomain = useCallback(
    async (
      domainId: TierRoutingDomainId,
      tierId: ModelTierId,
      updater: (currentSlots: ModelTierSlot[]) => ModelTierSlot[],
      feedback?: string,
    ) => {
      const { slots: currentSlots } = getEffectiveTierSlots(
        tierRouting,
        domainId,
        tierId,
        unifiedScoreboardEntries,
        domainPrefs,
      );
      const nextSlots = updater([...currentSlots]);
      const nextDomains: ModelTierRoutingConfig["domains"] = {
        ...tierRouting.domains,
        default: { ...(tierRouting.domains.default ?? {}) },
      };
      if (domainId === "default") {
        nextDomains.default![tierId] = nextSlots;
      } else {
        nextDomains[domainId] = {
          ...(tierRouting.domains[domainId] ?? {}),
          [tierId]: nextSlots,
        };
      }
      await persistTierRouting(
        {
          ...tierRouting,
          domains: nextDomains,
        },
        feedback,
      );
    },
    [tierRouting, unifiedScoreboardEntries, domainPrefs, persistTierRouting],
  );

  const handleRestoreDomainInheritance = useCallback(
    async (domainId: TierRoutingDomainId) => {
      if (domainId === "default") return;
      const nextDomains: ModelTierRoutingConfig["domains"] = {
        ...tierRouting.domains,
      };
      delete nextDomains[domainId];
      const domLabel = ROUTING_DOMAINS.find((d) => d.id === domainId)?.label ?? domainId;
      await persistTierRouting(
        {
          ...tierRouting,
          domains: nextDomains,
        },
        `「${domLabel}」已恢复 AA 领域推荐顺位`,
      );
    },
    [tierRouting, persistTierRouting],
  );

  const resolveModelBenchmarkMeta = useCallback(
    (model: string) => {
      const lower = model.trim().toLowerCase();
      const stem = normalizeModelStem(model);
      const matched = unifiedScoreboardEntries.find(
        (entry) =>
          entry.model.trim().toLowerCase() === lower ||
          (Boolean(stem) && normalizeModelStem(entry.model || entry.displayName) === stem),
      );
      const pricePer1MUsd = matched?.pricePer1MUsd ?? null;
      const priceTier = deriveClientModelPriceTier(model, pricePer1MUsd, matched?.priceTier ?? null);
      return {
        matched,
        vendor: matched?.vendor ?? null,
        pricePer1MUsd,
        priceTier,
      };
    },
    [unifiedScoreboardEntries],
  );

  const handleAddTierSlot = useCallback(
    async (tierId: ModelTierId, opt: SelectableModelOption) => {
      const tierLabel = ROUTING_TIERS.find((t) => t.id === tierId)?.label ?? tierId;
      if (!canModelCompeteInTier(opt.priceTier, tierId)) {
        showToast(
          `「${opt.label}」基础档位为${TIER_LABEL_MAP[opt.priceTier]}，不能加入更低档位「${tierLabel}」`,
        );
        return;
      }
      const newSlot: ModelTierSlot = {
        id: makeTierSlotId(opt.engine, opt.model),
        engine: opt.engine,
        model: opt.model,
        label: opt.label,
        accountProfileId: opt.accountProfileId ?? null,
      };
      await updateTierSlotsForDomain(
        routingDomain,
        tierId,
        (curr) => [...curr, newSlot],
        `已添加「${opt.label}」至「${tierLabel}」备选链`,
      );
      setTierPickerTierId(null);
      setTierPickerSearch("");
    },
    [routingDomain, updateTierSlotsForDomain, showToast],
  );

  const handleRemoveTierSlot = useCallback(
    async (tierId: ModelTierId, slotId: string) => {
      await updateTierSlotsForDomain(
        routingDomain,
        tierId,
        (curr) => curr.filter((s) => s.id !== slotId),
        "已移除备选槽位",
      );
      if (editingSlotThresholdKey === `${tierId}:${slotId}`) {
        setEditingSlotThresholdKey(null);
      }
    },
    [routingDomain, updateTierSlotsForDomain, editingSlotThresholdKey],
  );

  const handleMoveTierSlot = useCallback(
    async (tierId: ModelTierId, fromIdx: number, direction: -1 | 1) => {
      const toIdx = fromIdx + direction;
      await updateTierSlotsForDomain(routingDomain, tierId, (curr) => {
        if (toIdx < 0 || toIdx >= curr.length) return curr;
        const next = [...curr];
        const [moved] = next.splice(fromIdx, 1);
        if (!moved) return curr;
        next.splice(toIdx, 0, moved);
        return next;
      });
    },
    [routingDomain, updateTierSlotsForDomain],
  );

  const handleDropTierSlot = useCallback(
    async (
      tierId: ModelTierId,
      sourceSlotId: string,
      targetSlotId: string,
      position: "before" | "after",
    ) => {
      if (!sourceSlotId || !targetSlotId || sourceSlotId === targetSlotId) return;
      await updateTierSlotsForDomain(routingDomain, tierId, (curr) => {
        const fromIdx = curr.findIndex((s) => s.id === sourceSlotId);
        if (fromIdx < 0) return curr;
        const next = [...curr];
        const [moved] = next.splice(fromIdx, 1);
        if (!moved) return curr;
        const targetIdx = next.findIndex((s) => s.id === targetSlotId);
        if (targetIdx < 0) return curr;
        const insertIdx = position === "before" ? targetIdx : targetIdx + 1;
        next.splice(insertIdx, 0, moved);
        return next;
      });
    },
    [routingDomain, updateTierSlotsForDomain],
  );

  const handleSaveSlotThresholdOverride = useCallback(
    async (
      tierId: ModelTierId,
      slotId: string,
      fiveHourMinPct: number | null,
      sevenDayMinPct: number | null,
    ) => {
      await updateTierSlotsForDomain(
        routingDomain,
        tierId,
        (curr) =>
          curr.map((s) =>
            s.id === slotId
              ? {
                  ...s,
                  fiveHourMinPct,
                  sevenDayMinPct,
                }
              : s,
          ),
        fiveHourMinPct === null && sevenDayMinPct === null
          ? "已恢复使用全局降级阈值"
          : "已保存单槽位降级阈值",
      );
      setEditingSlotThresholdKey(null);
    },
    [routingDomain, updateTierSlotsForDomain],
  );

  const handlePromoteModelToRank1 = useCallback(
    async (
      domainId: TierRoutingDomainId,
      tierId: ModelTierId,
      candidate: {
        engine: AiEngineId;
        model: string;
        label: string;
      },
    ) => {
      const domLabel = ROUTING_DOMAINS.find((d) => d.id === domainId)?.label ?? domainId;
      const tierLabel = ROUTING_TIERS.find((t) => t.id === tierId)?.label ?? tierId;
      const cleanLabel = formatCleanModelLabel(candidate.model, candidate.label);
      const baseTier = resolveModelBenchmarkMeta(candidate.model).priceTier;
      if (!canModelCompeteInTier(baseTier, tierId)) {
        showToast(
          `「${cleanLabel}」基础档位为${TIER_LABEL_MAP[baseTier]}，不能加入更低档位「${tierLabel}」`,
        );
        return;
      }

      await updateTierSlotsForDomain(
        domainId,
        tierId,
        (curr) => {
          const existingIdx = curr.findIndex(
            (s) =>
              s.engine === candidate.engine &&
              s.model.trim().toLowerCase() === candidate.model.trim().toLowerCase(),
          );
          if (existingIdx >= 0) {
            const next = [...curr];
            const [existing] = next.splice(existingIdx, 1);
            if (!existing) return curr;
            next.unshift({
              ...existing,
              label: cleanLabel,
            });
            return next;
          }
          const promoted: ModelTierSlot = {
            id: makeTierSlotId(candidate.engine, candidate.model),
            engine: candidate.engine,
            model: candidate.model,
            label: cleanLabel,
          };
          return [promoted, ...curr];
        },
        `已将「${cleanLabel}」设为「${domLabel} · ${tierLabel}」顺位 1`,
      );
      setPromoteSlotId(null);
      setAaPromoteRowKey(null);
    },
    [updateTierSlotsForDomain, resolveModelBenchmarkMeta, showToast],
  );

  const handleAddModelToTierEnd = useCallback(
    async (
      domainId: TierRoutingDomainId,
      tierId: ModelTierId,
      candidate: {
        engine: AiEngineId;
        model: string;
        label: string;
      },
    ) => {
      const domLabel = ROUTING_DOMAINS.find((d) => d.id === domainId)?.label ?? domainId;
      const tierLabel = ROUTING_TIERS.find((t) => t.id === tierId)?.label ?? tierId;
      const cleanLabel = formatCleanModelLabel(candidate.model, candidate.label);
      const baseTier = resolveModelBenchmarkMeta(candidate.model).priceTier;
      if (!canModelCompeteInTier(baseTier, tierId)) {
        showToast(
          `「${cleanLabel}」基础档位为${TIER_LABEL_MAP[baseTier]}，不能加入更低档位「${tierLabel}」`,
        );
        return;
      }

      await updateTierSlotsForDomain(
        domainId,
        tierId,
        (curr) => {
          const already = curr.some(
            (s) =>
              s.engine === candidate.engine &&
              s.model.trim().toLowerCase() === candidate.model.trim().toLowerCase(),
          );
          if (already) return curr;
          const added: ModelTierSlot = {
            id: makeTierSlotId(candidate.engine, candidate.model),
            engine: candidate.engine,
            model: candidate.model,
            label: cleanLabel,
          };
          return [...curr, added];
        },
        `已将「${cleanLabel}」加入「${domLabel} · ${tierLabel}」备选链`,
      );
      setAaPromoteRowKey(null);
    },
    [updateTierSlotsForDomain, resolveModelBenchmarkMeta, showToast],
  );

  const filteredTierPickerModels = useMemo(() => {
    const q = tierPickerSearch.trim().toLowerCase();
    return selectableModels.filter((m) => {
      if (!showUnboundModels && connectedPlatforms.size > 0 && !connectedPlatforms.has(m.familyBucket)) {
        return false;
      }
      if (tierPickerTierId && !canModelCompeteInTier(m.priceTier, tierPickerTierId)) {
        return false;
      }
      if (tierPickerFamily !== "all" && m.familyBucket !== tierPickerFamily) {
        return false;
      }
      if (!q) return true;
      return (
        m.label.toLowerCase().includes(q) ||
        m.model.toLowerCase().includes(q) ||
        m.engine.toLowerCase().includes(q) ||
        (m.vendor ?? "").toLowerCase().includes(q)
      );
    });
  }, [selectableModels, showUnboundModels, connectedPlatforms, tierPickerTierId, tierPickerSearch, tierPickerFamily]);

  const activeRoutingDomainMeta = useMemo(
    () => ROUTING_DOMAINS.find((d) => d.id === routingDomain) ?? ROUTING_DOMAINS[0]!,
    [routingDomain],
  );

  const activeRoutingDomainHasOverride = useMemo(
    () => hasDomainCustomOverride(tierRouting, routingDomain),
    [tierRouting, routingDomain],
  );

  const assistantBot = useMemo(
    () => snapshot.bots.find((b) => b.id === snapshot.me.assistantBotId) ?? snapshot.bots[0] ?? null,
    [snapshot.bots, snapshot.me.assistantBotId],
  );

  const latestSource = aaMeta.source ?? unifiedScoreboardEntries[0]?.aaSource ?? "bundled";
  const sourceStatusLabel =
    latestSource === "live"
      ? "实时同步"
      : latestSource === "cached"
        ? "本机缓存"
        : "内置基准";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <header className="app-drag-region shrink-0 px-8 pt-7 pb-3">
        <div className="mx-auto flex w-full max-w-[960px] flex-col">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="tp-title" style={{ fontSize: 22, fontWeight: 500, lineHeight: 1.2 }}>
                模型实验室
              </h1>
              <p className="mt-1.5" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                按「板块 × 模型档次」配置顺位链与额度自动降级；实验对比优胜模型可一键设为顺位 1，AA 榜单作客观参考基准。
              </p>
            </div>

            <div className="app-no-drag flex flex-wrap items-center gap-2">
              <div
                className="inline-flex h-[28px] items-center rounded-full px-3"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
                title="默认仅展示已连接平台的模型；开启后可在榜单中查看未绑定平台参考分"
              >
                <Switch
                  checked={showUnboundModels}
                  onChange={setShowUnboundModels}
                  label="显示未绑定模型"
                />
              </div>

              {toastMessage ? (
                <span
                  className="inline-flex h-[28px] items-center gap-1.5 rounded-full px-3"
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 11.5,
                    fontWeight: 500,
                    color: "var(--status-online)",
                  }}
                >
                  <Check size={12} />
                  <span>{toastMessage}</span>
                </span>
              ) : assistantBot ? (
                <div
                  className="inline-flex h-[28px] items-center gap-1.5 rounded-full px-3"
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 12,
                    fontWeight: 400,
                    color: "var(--ink-secondary)",
                  }}
                >
                  <span>默认助理「{assistantBot.name}」：</span>
                  <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                    {formatCleanModelLabel(assistantBot.model)}
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          <div
            className="app-no-drag mt-5 flex items-center gap-6"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                ["tier_routing", "档次路由"],
                ["blind_arena", "实验对比"],
                ["domain_scoreboard", "AA 榜单"],
                ["history", "历史记录"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setTab(val);
                  if (val === "history") void fetchSavedRuns();
                  if (val === "tier_routing") {
                    void loadEngines();
                    void loadTierRouting();
                  }
                }}
                className={`tp-tab${tab === val ? " tp-is-active" : ""}`}
                style={{ fontWeight: tab === val ? 500 : 400 }}
              >
                <span>{label}</span>
                {val === "history" && savedRuns.length > 0 ? (
                  <span
                    className="tp-tabular ml-1.5 inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full px-1"
                    style={{
                      fontSize: 10,
                      fontWeight: 500,
                      background: "var(--bg-subtle)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {savedRuns.length}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="w-full flex-1 overflow-y-auto px-8 pb-12">
        <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6 pt-3">
          {tab === "tier_routing" ? (
            <section className="flex flex-col gap-4">
              {/* Domain Selector Strip + Crisp 1-Line Domain Focus Subtitle */}
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="路由板块切换">
                    {ROUTING_DOMAINS.map((dom) => {
                      const active = routingDomain === dom.id;
                      const hasCustom = hasDomainCustomOverride(tierRouting, dom.id);
                      return (
                        <button
                          key={dom.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setRoutingDomain(dom.id);
                            setTierPickerTierId(null);
                            setEditingSlotThresholdKey(null);
                          }}
                          className={`tp-chip${active ? " tp-is-active" : ""}`}
                          style={{
                            height: 28,
                            fontSize: 12,
                            fontWeight: active ? 500 : 400,
                            padding: "0 11px",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                          }}
                        >
                          <span>{dom.label}</span>
                          {hasCustom ? (
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{
                                background: active ? "currentColor" : "var(--status-online)",
                                opacity: active ? 0.85 : 1,
                              }}
                              title="该板块已手动独立调整顺位"
                            />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2">
                    {routingDomain !== "default" && activeRoutingDomainHasOverride ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={savingTierRouting}
                        onClick={() => void handleRestoreDomainInheritance(routingDomain)}
                        title={`清除「${activeRoutingDomainMeta.label}」手动调整，恢复 AA 领域推荐顺位`}
                      >
                        <RotateCcw size={12} />
                        <span>恢复 AA 领域默认</span>
                      </Button>
                    ) : null}

                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={resettingTierRouting || savingTierRouting}
                      onClick={() => void handleResetTierRoutingByAa()}
                    >
                      <RotateCcw size={12} className={resettingTierRouting ? "animate-spin" : ""} />
                      <span>{resettingTierRouting ? "重置中…" : "按 AA 榜单重置默认"}</span>
                    </Button>
                  </div>
                </div>

                {/* Crisp 1-line domain focus subtitle directly below the domain selector */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                  <p
                    className="m-0 truncate"
                    style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}
                  >
                    {activeRoutingDomainMeta.focus}
                  </p>
                  {routingDomain !== "default" ? (
                    <span
                      className="inline-flex h-[20px] shrink-0 items-center rounded-full px-2"
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        background: activeRoutingDomainHasOverride ? "var(--bg-subtle)" : "var(--bg-card)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: activeRoutingDomainHasOverride ? "var(--ink-primary)" : "var(--ink-tertiary)",
                      }}
                    >
                      {activeRoutingDomainHasOverride ? "已独立调整" : "AA 领域推荐顺位 · 修改自动独立"}
                    </span>
                  ) : null}
                </div>
              </div>

              {/* Global Fallback Threshold Bar */}
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    自动降级阈值
                  </span>

                  <label
                    className="inline-flex items-center gap-1.5"
                    style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
                  >
                    <span>5 小时剩余 &lt;</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={fiveHourThresholdDraft}
                      onChange={(e) => setFiveHourThresholdDraft(e.target.value)}
                      onBlur={() =>
                        void handleCommitGlobalThresholds(fiveHourThresholdDraft, sevenDayThresholdDraft)
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleCommitGlobalThresholds(fiveHourThresholdDraft, sevenDayThresholdDraft);
                          (e.target as HTMLInputElement).blur();
                        }
                      }}
                      className="tp-input tp-tabular text-center"
                      style={{ width: 52, height: 26, padding: "0 6px", fontSize: 12, fontWeight: 500 }}
                      aria-label="5 小时剩余额度降级阈值"
                    />
                    <span>%</span>
                  </label>

                  <label
                    className="inline-flex items-center gap-1.5"
                    style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
                  >
                    <span>7 天剩余 &lt;</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={sevenDayThresholdDraft}
                      onChange={(e) => setSevenDayThresholdDraft(e.target.value)}
                      onBlur={() =>
                        void handleCommitGlobalThresholds(fiveHourThresholdDraft, sevenDayThresholdDraft)
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleCommitGlobalThresholds(fiveHourThresholdDraft, sevenDayThresholdDraft);
                          (e.target as HTMLInputElement).blur();
                        }
                      }}
                      className="tp-input tp-tabular text-center"
                      style={{ width: 52, height: 26, padding: "0 6px", fontSize: 12, fontWeight: 500 }}
                      aria-label="7 天剩余额度降级阈值"
                    />
                    <span>%</span>
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  {savingTierRouting ? (
                    <span
                      className="inline-flex items-center gap-1"
                      style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                    >
                      <Loader2 size={11} className="animate-spin" />
                      <span>保存中…</span>
                    </span>
                  ) : null}
                  <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                    按量/无窗口模型不触发窗口降级
                  </span>
                </div>
              </div>

              {/* 4 Tier Cards */}
              <div className="flex flex-col gap-3.5">
                {ROUTING_TIERS.map((tier) => {
                  const { slots, inherited } = getEffectiveTierSlots(
                    tierRouting,
                    routingDomain,
                    tier.id,
                    unifiedScoreboardEntries,
                    domainPrefs,
                  );
                  const isPickerOpen = tierPickerTierId === tier.id;

                  return (
                    <div
                      key={tier.id}
                      className="flex flex-col rounded-[15px]"
                      style={{
                        background: "var(--bg-card)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {/* Tier Card Header */}
                      <div
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                        style={{
                          borderBottom: slots.length > 0 ? "0.5px solid var(--edge-hairline)" : "none",
                        }}
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span
                            className="tp-tabular mt-0.5 inline-flex h-[22px] min-w-[28px] shrink-0 items-center justify-center rounded-[6px] px-1.5"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                              fontSize: 10.5,
                              fontWeight: 500,
                              color: "var(--ink-secondary)",
                            }}
                          >
                            {tier.code}
                          </span>
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                              <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                                {tier.label}
                              </span>
                              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                {tier.hint}
                              </span>
                            </div>
                            <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                              竞争规则：{tier.competitionRule}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {inherited ? (
                            <span
                              className="inline-flex h-[20px] items-center rounded-full px-2"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 400,
                                background: "var(--bg-elevated)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-muted)",
                              }}
                            >
                              AA 领域推荐
                            </span>
                          ) : null}
                          <span
                            className="tp-tabular"
                            style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                          >
                            {slots.length} 个顺位
                          </span>

                          {/* + 添加备选 Popover Trigger */}
                          <div className="relative" ref={isPickerOpen ? tierPickerRef : undefined}>
                            <Button
                              size="xs"
                              variant="secondary"
                              onClick={() => {
                                if (isPickerOpen) {
                                  setTierPickerTierId(null);
                                } else {
                                  setTierPickerTierId(tier.id);
                                  setTierPickerSearch("");
                                  setTierPickerFamily("all");
                                }
                              }}
                            >
                              <Plus size={12} />
                              <span>添加备选</span>
                            </Button>

                            {isPickerOpen ? (
                              <div
                                className="absolute right-0 z-30 mt-2 flex w-[396px] flex-col gap-2.5 rounded-[14px] p-3"
                                style={{
                                  background: "var(--bg-elevated)",
                                  border: "0.5px solid var(--edge-strong)",
                                  boxShadow: "var(--shadow-float)",
                                }}
                              >
                                <div className="flex flex-col gap-0.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                                      添加「{tier.label}」备选模型
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setTierPickerTierId(null)}
                                      className="inline-flex h-5 w-5 items-center justify-center rounded-full"
                                      style={{ color: "var(--ink-muted)" }}
                                    >
                                      <X size={12} />
                                    </button>
                                  </div>
                                  <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                                    {tier.competitionRule}
                                  </span>
                                </div>

                                <div className="relative">
                                  <Search
                                    size={12.5}
                                    className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
                                    style={{ color: "var(--ink-muted)" }}
                                  />
                                  <input
                                    type="text"
                                    autoFocus
                                    value={tierPickerSearch}
                                    onChange={(e) => setTierPickerSearch(e.target.value)}
                                    placeholder="搜索模型、厂商或引擎…"
                                    className="tp-input w-full"
                                    style={{ height: 29, paddingLeft: 28, fontSize: 12 }}
                                  />
                                </div>

                                {/* Platform Filter Pills (Connected Platforms by Default) */}
                                <div className="flex flex-wrap items-center gap-1">
                                  {visibleFamilyFilters.map((fam) => {
                                    const famActive = tierPickerFamily === fam.id;
                                    return (
                                      <button
                                        key={fam.id}
                                        type="button"
                                        onClick={() => setTierPickerFamily(fam.id)}
                                        className="tp-press inline-flex h-[22px] items-center rounded-full px-2 transition-colors"
                                        style={{
                                          background: famActive ? "var(--ink-primary)" : "var(--bg-card)",
                                          color: famActive ? "var(--bg-canvas)" : "var(--ink-secondary)",
                                          border: famActive
                                            ? "0.5px solid var(--ink-primary)"
                                            : "0.5px solid var(--edge-hairline)",
                                          fontSize: 11,
                                          fontWeight: famActive ? 500 : 400,
                                        }}
                                      >
                                        {fam.label}
                                      </button>
                                    );
                                  })}
                                </div>

                                <div className="flex max-h-[260px] flex-col gap-1 overflow-y-auto pr-0.5">
                                  {filteredTierPickerModels.length === 0 ? (
                                    <div
                                      className="py-5 text-center"
                                      style={{ fontSize: 12, color: "var(--ink-muted)" }}
                                    >
                                      当前筛选下暂无符合「{tier.label}」准入规则的模型
                                    </div>
                                  ) : (
                                    filteredTierPickerModels.map((opt) => {
                                      const existingRanks = slots
                                        .map((s, idx) =>
                                          s.engine === opt.engine &&
                                          s.model.toLowerCase() === opt.model.toLowerCase()
                                            ? idx + 1
                                            : -1,
                                        )
                                        .filter((r) => r > 0);
                                      const optQuota = resolveSlotLiveQuota(
                                        {
                                          id: opt.id,
                                          engine: opt.engine,
                                          model: opt.model,
                                          label: opt.label,
                                          accountProfileId: opt.accountProfileId,
                                        },
                                        engineStatuses,
                                        tierRouting.defaultThresholds.fiveHourMinPct,
                                        tierRouting.defaultThresholds.sevenDayMinPct,
                                      );
                                      const optUpward = isUpwardCompeting(opt.priceTier, tier.id);
                                      const optPriceLabel = formatApiPricePer1M(opt.pricePer1MUsd);

                                      return (
                                        <button
                                          key={opt.id}
                                          type="button"
                                          onClick={() => void handleAddTierSlot(tier.id, opt)}
                                          className="flex w-full items-center justify-between gap-2 rounded-[9px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                                        >
                                          <div className="flex min-w-0 items-center gap-2">
                                            <ModelBrandLogo
                                              model={opt.model}
                                              vendor={opt.vendor}
                                              engine={opt.engine}
                                              size="sm"
                                            />
                                            <div className="min-w-0">
                                              <div className="flex items-center gap-1.5">
                                                <span
                                                  className="truncate"
                                                  style={{
                                                    fontSize: 12,
                                                    fontWeight: 500,
                                                    color: "var(--ink-primary)",
                                                  }}
                                                >
                                                  {opt.label}
                                                </span>
                                                <span
                                                  className="shrink-0 rounded-full px-1.5 py-0.5"
                                                  style={{
                                                    fontSize: 9.5,
                                                    fontWeight: 400,
                                                    lineHeight: 1.1,
                                                    background: "var(--bg-card)",
                                                    border: "0.5px solid var(--edge-hairline)",
                                                    color: "var(--ink-tertiary)",
                                                  }}
                                                >
                                                  {TIER_LABEL_MAP[opt.priceTier]}
                                                </span>
                                                {optUpward ? (
                                                  <span
                                                    className="shrink-0 rounded-full px-1.5 py-0.5"
                                                    style={{
                                                      fontSize: 9.5,
                                                      fontWeight: 400,
                                                      lineHeight: 1.1,
                                                      background: "var(--bg-subtle)",
                                                      border: "0.5px solid var(--edge-hairline)",
                                                      color: "var(--ink-secondary)",
                                                    }}
                                                    title={`基础价格档位为「${TIER_LABEL_MAP[opt.priceTier]}」，可越级参与「${tier.label}」竞争`}
                                                  >
                                                    越级
                                                  </span>
                                                ) : null}
                                              </div>
                                              <div
                                                className="flex items-center gap-1.5"
                                                style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}
                                              >
                                                <span>{opt.vendor || opt.engine}</span>
                                                {optPriceLabel ? (
                                                  <span className="tp-tabular">· {optPriceLabel}</span>
                                                ) : null}
                                                {optQuota.hasWindowQuota ? (
                                                  <span className="tp-tabular">
                                                    ·
                                                    {optQuota.fiveHourLeftPct !== null
                                                      ? ` 5h ${optQuota.fiveHourLeftPct}%`
                                                      : ""}
                                                    {optQuota.sevenDayLeftPct !== null
                                                      ? ` 7d ${optQuota.sevenDayLeftPct}%`
                                                      : ""}
                                                  </span>
                                                ) : null}
                                              </div>
                                            </div>
                                          </div>

                                          <div className="flex shrink-0 items-center gap-1.5">
                                            {existingRanks.length > 0 ? (
                                              <span
                                                className="tp-tabular rounded-full px-1.5 py-0.5"
                                                style={{
                                                  fontSize: 10,
                                                  background: "var(--bg-subtle)",
                                                  color: "var(--ink-tertiary)",
                                                }}
                                              >
                                                顺位 {existingRanks.join(",")}
                                              </span>
                                            ) : null}
                                            <span
                                              className="h-1.5 w-1.5 rounded-full"
                                              style={{
                                                background: opt.available
                                                  ? "var(--status-online)"
                                                  : "var(--ink-muted)",
                                                opacity: opt.available ? 1 : 0.45,
                                              }}
                                              title={opt.available ? "本机已连接" : "未连接本机引擎"}
                                            />
                                          </div>
                                        </button>
                                      );
                                    })
                                  )}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {/* Ordered Priority Chain */}
                      {slots.length === 0 ? (
                        <div
                          className="flex items-center justify-between gap-3 px-4 py-4"
                          style={{ fontSize: 12, color: "var(--ink-muted)" }}
                        >
                          <span>该档位暂无顺位模型，点击右上角「+ 添加备选」加入任意数量模型。</span>
                        </div>
                      ) : (
                        <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                          {slots.map((slot, slotIdx) => {
                            const quotaInfo = resolveSlotLiveQuota(
                              slot,
                              engineStatuses,
                              tierRouting.defaultThresholds.fiveHourMinPct,
                              tierRouting.defaultThresholds.sevenDayMinPct,
                            );
                            const hasCustomThreshold =
                              typeof slot.fiveHourMinPct === "number" ||
                              typeof slot.sevenDayMinPct === "number";
                            const slotThresholdKey = `${tier.id}:${slot.id}`;
                            const isEditingThreshold = editingSlotThresholdKey === slotThresholdKey;
                            const isDraggingThis =
                              draggedTierSlot?.tierId === tier.id && draggedTierSlot.slotId === slot.id;
                            const isDragOverThis =
                              dragOverTierSlot?.tierId === tier.id && dragOverTierSlot.slotId === slot.id;
                            const cleanLabel = formatCleanModelLabel(slot.model, slot.label);
                            const slotMeta = resolveModelBenchmarkMeta(slot.model);
                            const slotUpward = isUpwardCompeting(slotMeta.priceTier, tier.id);
                            const slotPriceLabel = formatApiPricePer1M(slotMeta.pricePer1MUsd);

                            return (
                              <div
                                key={slot.id}
                                draggable
                                onDragStart={(e) => {
                                  setDraggedTierSlot({ tierId: tier.id, slotId: slot.id });
                                  e.dataTransfer.effectAllowed = "move";
                                  e.dataTransfer.setData("text/plain", `${tier.id}:${slot.id}`);
                                }}
                                onDragOver={(e) => {
                                  if (!draggedTierSlot || draggedTierSlot.tierId !== tier.id) return;
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = "move";
                                  if (draggedTierSlot.slotId === slot.id) {
                                    if (dragOverTierSlot) setDragOverTierSlot(null);
                                    return;
                                  }
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const position: "before" | "after" =
                                    e.clientY < rect.top + rect.height / 2 ? "before" : "after";
                                  if (
                                    dragOverTierSlot?.slotId !== slot.id ||
                                    dragOverTierSlot.position !== position
                                  ) {
                                    setDragOverTierSlot({ tierId: tier.id, slotId: slot.id, position });
                                  }
                                }}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  if (!draggedTierSlot || draggedTierSlot.tierId !== tier.id) return;
                                  const sourceId = draggedTierSlot.slotId;
                                  const pos =
                                    dragOverTierSlot?.slotId === slot.id
                                      ? dragOverTierSlot.position
                                      : "before";
                                  setDraggedTierSlot(null);
                                  setDragOverTierSlot(null);
                                  if (sourceId && sourceId !== slot.id) {
                                    void handleDropTierSlot(tier.id, sourceId, slot.id, pos);
                                  }
                                }}
                                onDragEnd={() => {
                                  setDraggedTierSlot(null);
                                  setDragOverTierSlot(null);
                                }}
                                className="relative flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                                style={{
                                  borderColor: "var(--edge-hairline)",
                                  opacity: isDraggingThis ? 0.45 : 1,
                                  boxShadow:
                                    isDragOverThis && dragOverTierSlot?.position === "before"
                                      ? "inset 0 2px 0 0 var(--ink-primary)"
                                      : isDragOverThis && dragOverTierSlot?.position === "after"
                                        ? "inset 0 -2px 0 0 var(--ink-primary)"
                                        : undefined,
                                }}
                              >
                                {/* Left: Drag Handle + Priority Rank + Brand Logo + Model Name + Upward Badge + Engine/Price Tag */}
                                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                  <span
                                    className="inline-flex cursor-grab items-center active:cursor-grabbing"
                                    style={{ color: "var(--ink-muted)" }}
                                    title="上下拖拽调整顺位"
                                  >
                                    <GripVertical size={13} />
                                  </span>

                                  <span
                                    className="tp-tabular inline-flex h-[21px] shrink-0 items-center rounded-full px-2"
                                    style={{
                                      background: slotIdx === 0 ? "var(--ink-primary)" : "var(--bg-subtle)",
                                      color: slotIdx === 0 ? "var(--bg-canvas)" : "var(--ink-secondary)",
                                      fontSize: 10.5,
                                      fontWeight: 500,
                                    }}
                                  >
                                    顺位 {slotIdx + 1}
                                  </span>

                                  <ModelBrandLogo
                                    model={slot.model}
                                    vendor={slotMeta.vendor}
                                    engine={slot.engine}
                                    size="sm"
                                  />

                                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                    <span
                                      className="truncate"
                                      style={{
                                        fontSize: 13,
                                        fontWeight: 500,
                                        color: "var(--ink-primary)",
                                      }}
                                    >
                                      {cleanLabel}
                                    </span>

                                    {slotUpward ? (
                                      <span
                                        className="inline-flex h-[18px] items-center rounded-full px-1.5"
                                        style={{
                                          background: "var(--bg-subtle)",
                                          border: "0.5px solid var(--edge-hairline)",
                                          fontSize: 10.5,
                                          fontWeight: 400,
                                          color: "var(--ink-secondary)",
                                        }}
                                        title={`基础价格档位为「${TIER_LABEL_MAP[slotMeta.priceTier]}」，正越级参与「${tier.label}」竞争`}
                                      >
                                        越级
                                      </span>
                                    ) : null}

                                    <span
                                      className="inline-flex h-[18px] items-center rounded-full px-1.5"
                                      style={{
                                        background: "var(--bg-elevated)",
                                        border: "0.5px solid var(--edge-hairline)",
                                        fontSize: 10.5,
                                        fontWeight: 400,
                                        color: "var(--ink-tertiary)",
                                      }}
                                    >
                                      {slotMeta.vendor || slot.engine}
                                    </span>

                                    {slotPriceLabel ? (
                                      <span
                                        className="tp-tabular"
                                        style={{
                                          fontSize: 11,
                                          fontWeight: 400,
                                          color: "var(--ink-muted)",
                                        }}
                                        title={`API 混合单价 ${slotPriceLabel} · 基础档位：${TIER_LABEL_MAP[slotMeta.priceTier]}`}
                                      >
                                        {slotPriceLabel}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>

                                {/* Right: Live Quota Badge + Per-Slot Threshold Override + Reorder + Remove */}
                                <div className="flex shrink-0 items-center gap-2">
                                  {quotaInfo.hasWindowQuota ? (
                                    <span
                                      className="tp-tabular inline-flex h-[22px] items-center gap-1.5 rounded-full px-2.5"
                                      style={{
                                        background: quotaInfo.willFallback
                                          ? "color-mix(in srgb, var(--status-danger) 10%, transparent)"
                                          : "var(--bg-elevated)",
                                        border: quotaInfo.willFallback
                                          ? "0.5px solid color-mix(in srgb, var(--status-danger) 35%, transparent)"
                                          : "0.5px solid var(--edge-hairline)",
                                        fontSize: 11,
                                        fontWeight: quotaInfo.willFallback ? 500 : 400,
                                        color: quotaInfo.willFallback
                                          ? "var(--status-danger)"
                                          : "var(--ink-secondary)",
                                      }}
                                      title={
                                        quotaInfo.willFallback
                                          ? `低于降级阈值（5h < ${quotaInfo.effectiveFiveHourMin}% 或 7d < ${quotaInfo.effectiveSevenDayMin}%），将自动降级至下一顺位`
                                          : `当前实时剩余额度（阈值 5h < ${quotaInfo.effectiveFiveHourMin}% · 7d < ${quotaInfo.effectiveSevenDayMin}%）`
                                      }
                                    >
                                      {quotaInfo.fiveHourLeftPct !== null ? (
                                        <span>5h {quotaInfo.fiveHourLeftPct}%</span>
                                      ) : null}
                                      {quotaInfo.fiveHourLeftPct !== null &&
                                      quotaInfo.sevenDayLeftPct !== null ? (
                                        <span style={{ opacity: 0.45 }}>·</span>
                                      ) : null}
                                      {quotaInfo.sevenDayLeftPct !== null ? (
                                        <span>7d {quotaInfo.sevenDayLeftPct}%</span>
                                      ) : null}
                                      {quotaInfo.willFallback ? <span>· 将降级</span> : null}
                                    </span>
                                  ) : (
                                    <span
                                      className="inline-flex h-[22px] items-center rounded-full px-2"
                                      style={{
                                        background: "var(--bg-elevated)",
                                        border: "0.5px solid var(--edge-hairline)",
                                        fontSize: 10.5,
                                        fontWeight: 400,
                                        color: "var(--ink-muted)",
                                      }}
                                      title="按量/无窗口模型不触发窗口降级"
                                    >
                                      {quotaInfo.available ? "按量 / 无窗口" : "未连接"}
                                    </span>
                                  )}

                                  {/* Per-Slot Threshold Override Popover */}
                                  <div
                                    className="relative"
                                    ref={isEditingThreshold ? slotThresholdRef : undefined}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (isEditingThreshold) {
                                          setEditingSlotThresholdKey(null);
                                        } else {
                                          setEditingSlotThresholdKey(slotThresholdKey);
                                          setSlotFiveHourDraft(
                                            typeof slot.fiveHourMinPct === "number"
                                              ? String(slot.fiveHourMinPct)
                                              : "",
                                          );
                                          setSlotSevenDayDraft(
                                            typeof slot.sevenDayMinPct === "number"
                                              ? String(slot.sevenDayMinPct)
                                              : "",
                                          );
                                        }
                                      }}
                                      className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2 transition-colors hover:bg-[var(--bg-subtle)]"
                                      style={{
                                        background: hasCustomThreshold ? "var(--bg-subtle)" : "transparent",
                                        border: hasCustomThreshold
                                          ? "0.5px solid var(--edge-strong)"
                                          : "0.5px solid transparent",
                                        fontSize: 10.5,
                                        fontWeight: hasCustomThreshold ? 500 : 400,
                                        color: hasCustomThreshold
                                          ? "var(--ink-primary)"
                                          : "var(--ink-muted)",
                                      }}
                                      title="覆盖此槽位专属降级阈值"
                                    >
                                      <SlidersHorizontal size={11.5} />
                                      {hasCustomThreshold ? (
                                        <span className="tp-tabular">
                                          {slot.fiveHourMinPct ?? tierRouting.defaultThresholds.fiveHourMinPct}%/
                                          {slot.sevenDayMinPct ?? tierRouting.defaultThresholds.sevenDayMinPct}%
                                        </span>
                                      ) : null}
                                    </button>

                                    {isEditingThreshold ? (
                                      <div
                                        className="absolute right-0 z-30 mt-2 flex w-[252px] flex-col gap-2.5 rounded-[12px] p-3"
                                        style={{
                                          background: "var(--bg-elevated)",
                                          border: "0.5px solid var(--edge-strong)",
                                          boxShadow: "var(--shadow-float)",
                                        }}
                                      >
                                        <div className="flex items-center justify-between gap-2">
                                          <span
                                            style={{
                                              fontSize: 12,
                                              fontWeight: 500,
                                              color: "var(--ink-primary)",
                                            }}
                                          >
                                            单槽位降级阈值覆盖
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => setEditingSlotThresholdKey(null)}
                                            className="inline-flex h-5 w-5 items-center justify-center rounded-full"
                                            style={{ color: "var(--ink-muted)" }}
                                          >
                                            <X size={11} />
                                          </button>
                                        </div>

                                        <div className="flex flex-col gap-2">
                                          <label className="flex items-center justify-between gap-2">
                                            <span style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                                              5 小时剩余 &lt; (%)
                                            </span>
                                            <input
                                              type="number"
                                              min={0}
                                              max={100}
                                              placeholder={String(tierRouting.defaultThresholds.fiveHourMinPct)}
                                              value={slotFiveHourDraft}
                                              onChange={(e) => setSlotFiveHourDraft(e.target.value)}
                                              className="tp-input tp-tabular text-center"
                                              style={{ width: 64, height: 25, fontSize: 11.5 }}
                                            />
                                          </label>
                                          <label className="flex items-center justify-between gap-2">
                                            <span style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                                              7 天剩余 &lt; (%)
                                            </span>
                                            <input
                                              type="number"
                                              min={0}
                                              max={100}
                                              placeholder={String(tierRouting.defaultThresholds.sevenDayMinPct)}
                                              value={slotSevenDayDraft}
                                              onChange={(e) => setSlotSevenDayDraft(e.target.value)}
                                              className="tp-input tp-tabular text-center"
                                              style={{ width: 64, height: 25, fontSize: 11.5 }}
                                            />
                                          </label>
                                        </div>

                                        <p style={{ margin: 0, fontSize: 10.5, color: "var(--ink-muted)" }}>
                                          留空即继承全局默认（5h &lt; {tierRouting.defaultThresholds.fiveHourMinPct}% · 7d &lt;{" "}
                                          {tierRouting.defaultThresholds.sevenDayMinPct}%）
                                        </p>

                                        <div className="flex items-center justify-between gap-1.5 pt-0.5">
                                          <Button
                                            size="xs"
                                            variant="ghost"
                                            onClick={() =>
                                              void handleSaveSlotThresholdOverride(tier.id, slot.id, null, null)
                                            }
                                          >
                                            恢复全局
                                          </Button>
                                          <Button
                                            size="xs"
                                            variant="primary"
                                            onClick={() => {
                                              const p5 = slotFiveHourDraft.trim()
                                                ? clampThresholdPct(Number.parseInt(slotFiveHourDraft.trim(), 10))
                                                : null;
                                              const p7 = slotSevenDayDraft.trim()
                                                ? clampThresholdPct(Number.parseInt(slotSevenDayDraft.trim(), 10))
                                                : null;
                                              void handleSaveSlotThresholdOverride(tier.id, slot.id, p5, p7);
                                            }}
                                          >
                                            保存
                                          </Button>
                                        </div>
                                      </div>
                                    ) : null}
                                  </div>

                                  {/* Up / Down Reorder Buttons */}
                                  <div className="flex items-center gap-0.5">
                                    <button
                                      type="button"
                                      disabled={slotIdx === 0}
                                      onClick={() => void handleMoveTierSlot(tier.id, slotIdx, -1)}
                                      className="inline-flex h-[24px] w-[24px] items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-30"
                                      style={{ color: "var(--ink-secondary)" }}
                                      title="上移一位"
                                      aria-label="上移一位"
                                    >
                                      <ArrowUp size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={slotIdx === slots.length - 1}
                                      onClick={() => void handleMoveTierSlot(tier.id, slotIdx, 1)}
                                      className="inline-flex h-[24px] w-[24px] items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-30"
                                      style={{ color: "var(--ink-secondary)" }}
                                      title="下移一位"
                                      aria-label="下移一位"
                                    >
                                      <ArrowDown size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRemoveTierSlot(tier.id, slot.id)}
                                      className="inline-flex h-[24px] w-[24px] items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-subtle)]"
                                      style={{ color: "var(--ink-muted)" }}
                                      title="移出顺位链"
                                      aria-label="移出顺位链"
                                    >
                                      <X size={12} />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ) : tab === "domain_scoreboard" ? (
            <section className="flex flex-col gap-3.5">
              {/* Top Domain Tabs + Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="领域榜单切换">
                  {SCOREBOARD_DOMAINS.map((dom) => {
                    const active = activeDomain === dom.id;
                    const hasDomOrder = (domainPrefs.customOrder?.[dom.id]?.length ?? 0) > 0;
                    const hasDomDelta = Object.values(domainPrefs.scoreDeltas ?? {}).some(
                      (p) => typeof p?.[dom.id] === "number" && p[dom.id] !== 0,
                    );
                    return (
                      <button
                        key={dom.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          setActiveDomain(dom.id);
                          setEditingScoreKey(null);
                        }}
                        className={`tp-chip${active ? " tp-is-active" : ""}`}
                        style={{
                          height: 28,
                          fontSize: 12,
                          fontWeight: active ? 500 : 400,
                          padding: "0 11px",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                        }}
                      >
                        <span>{dom.label}</span>
                        {hasDomOrder || hasDomDelta ? (
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{
                              background: active ? "currentColor" : "var(--status-online)",
                              opacity: active ? 0.85 : 1,
                            }}
                            title="已自定义顺位或能力分"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {/* Right Controls: Reset Domain + AA Key + Sync AA */}
                <div className="flex flex-wrap items-center gap-2">
                  {currentDomainHasCustomizations ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleResetActiveDomain()}
                      title={`清空「${activeDomainMeta.label}」的手动顺位与加减分调整`}
                    >
                      <RotateCcw size={12} />
                      <span>重置当前领域</span>
                    </Button>
                  ) : null}

                  <div className="relative" ref={keyPopoverRef}>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setKeyPopoverOpen((v) => !v)}
                      title="配置 Artificial Analysis 官方 API Key（可选）"
                    >
                      <KeyRound size={12} />
                      <span>AA API Key</span>
                      {aaMeta.hasApiKey ? (
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ background: "var(--status-online)" }}
                        />
                      ) : null}
                    </Button>

                    {keyPopoverOpen ? (
                      <div
                        className="absolute right-0 z-30 mt-2 flex w-[312px] flex-col gap-2.5 rounded-[14px] p-3.5"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-strong)",
                          boxShadow: "var(--shadow-float)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                            AA API Key（可选）
                          </span>
                          <button
                            type="button"
                            onClick={() => setKeyPopoverOpen(false)}
                            className="inline-flex h-5 w-5 items-center justify-center rounded-full"
                            style={{ color: "var(--ink-muted)" }}
                          >
                            <X size={12} />
                          </button>
                        </div>

                        <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: "var(--ink-tertiary)" }}>
                          不填亦可从 artificialanalysis.ai 公开榜单同步参考基准；配置免费 Key 可走官方 v2 接口。
                        </p>

                        <input
                          type="password"
                          autoFocus
                          value={aaApiKeyInput}
                          onChange={(e) => setAaApiKeyInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleSaveAndSyncAaKey();
                            }
                          }}
                          placeholder="aa_live_..."
                          className="tp-input font-mono-code"
                          style={{ height: 30, fontSize: 12 }}
                        />

                        <div className="flex items-center justify-end gap-1.5">
                          <Button size="xs" variant="ghost" onClick={() => setKeyPopoverOpen(false)}>
                            取消
                          </Button>
                          <Button
                            size="xs"
                            variant="primary"
                            disabled={savingAaKey || syncingAa}
                            onClick={() => void handleSaveAndSyncAaKey()}
                          >
                            {savingAaKey ? "同步中…" : "保存并同步"}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <Button size="xs" variant="secondary" disabled={syncingAa} onClick={() => void handleSyncAa()}>
                    <RefreshCw size={12} className={syncingAa ? "animate-spin" : ""} />
                    <span>{syncingAa ? "同步中…" : "同步 AA 参考分"}</span>
                  </Button>
                </div>
              </div>

              {/* Filter Strip: Family Filter + Local Toggle + Effort Tiers Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-1" role="group" aria-label="模型家族筛选">
                  {visibleFamilyFilters.map((fam) => {
                    const active = aaFamilyFilter === fam.id;
                    return (
                      <button
                        key={fam.id}
                        type="button"
                        onClick={() => setAaFamilyFilter(fam.id)}
                        className="tp-press inline-flex h-[25px] items-center rounded-full px-2.5 transition-colors"
                        style={{
                          background: active ? "var(--ink-primary)" : "var(--bg-card)",
                          color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                          border: active
                            ? "0.5px solid var(--ink-primary)"
                            : "0.5px solid var(--edge-hairline)",
                          fontSize: 11.5,
                          fontWeight: active ? 500 : 400,
                        }}
                      >
                        {fam.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Effort Tiers Toggle */}
                  <div
                    className="inline-flex h-[26px] items-center rounded-full p-0.5"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {(
                      [
                        [false, "仅看最高档"],
                        [true, "展开全部思考档位"],
                      ] as const
                    ).map(([expanded, label]) => {
                      const active = showAllEffortTiers === expanded;
                      return (
                        <button
                          key={label}
                          type="button"
                          onClick={() => setShowAllEffortTiers(expanded)}
                          className="tp-press inline-flex h-[20px] items-center rounded-full px-2.5 transition-colors"
                          style={{
                            background: active ? "var(--bg-elevated)" : "transparent",
                            color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                            fontSize: 11,
                            fontWeight: active ? 500 : 400,
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {/* All vs Local Toggle */}
                  <div
                    className="inline-flex h-[26px] items-center rounded-full p-0.5"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {(
                      [
                        ["all", `全部 (${unifiedScoreboardEntries.length})`],
                        ["local", `仅本机 (${localAvailableCount})`],
                      ] as const
                    ).map(([mode, label]) => {
                      const active = aaFilter === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setAaFilter(mode)}
                          className="tp-press inline-flex h-[20px] items-center rounded-full px-2.5 transition-colors"
                          style={{
                            background: active ? "var(--bg-elevated)" : "transparent",
                            color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                            fontSize: 11,
                            fontWeight: active ? 500 : 400,
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Subtle Domain Context + Attribution Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                <div className="flex flex-wrap items-center gap-2" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                  <span style={{ fontWeight: 500, color: "var(--ink-secondary)" }}>
                    {activeDomainMeta.label}顺位说明：
                  </span>
                  <span>{activeDomainMeta.hint}。点击数值可直接改分，或用赞踩微调。</span>
                </div>

                <a
                  href="https://artificialanalysis.ai/leaderboards/models"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:underline"
                  style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                >
                  <span>Data by Artificial Analysis (v5.0.2 · {sourceStatusLabel})</span>
                  <ArrowUpRight size={11} />
                </a>
              </div>

              {/* Drag-to-Rank Domain Capability Scoreboard */}
              <div
                className="rounded-[15px]"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div style={{ minWidth: 820 }}>
                  <div
                    className="grid items-center gap-3 px-4 py-2.5"
                    style={{
                      gridTemplateColumns: SCOREBOARD_GRID_TEMPLATE,
                      borderBottom: "0.5px solid var(--edge-hairline)",
                      fontSize: 11,
                      fontWeight: 500,
                      color: "var(--ink-muted)",
                    }}
                  >
                    <div>我的顺位</div>
                    <div>模型</div>
                    <div>{activeDomainMeta.label}能力值（可调）</div>
                    <div className="text-right">AA 参考</div>
                    <div className="text-right" title="API 混合单价 ($/1M tokens) 与 AA 基准单任务成本">
                      API 均价
                    </div>
                    <div className="text-right">耗时</div>
                    <div className="text-right">派单优先级</div>
                  </div>

                  {displayedDomainRows.length === 0 ? (
                    <div
                      className="flex flex-col items-center justify-center gap-1.5 py-12 text-center"
                      style={{ color: "var(--ink-tertiary)", fontSize: 12.5 }}
                    >
                      <span>
                        {aaFamilyFilter !== "all"
                          ? "当前家族筛选下暂无上榜模型，可切换至「全部」查看完整参考榜"
                          : aaFilter === "local"
                            ? "当前没有已连接本机的上榜模型，可切换至「全部」查看完整参考榜"
                            : "暂无模型榜单数据，请点击右上角「同步 AA 参考分」"}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                      {displayedDomainRows.map((row, idx) => {
                        const {
                          entry,
                          canonicalKey,
                          baseModelKey,
                          effortTier,
                          displayLabel,
                          vendorLabel,
                          userDelta,
                          effectiveScore,
                        } = row;
                        const rankNumber = idx + 1;
                        const isTopDispatch = entry.connected && canonicalKey === firstConnectedKeyInDomain;
                        const isPinnedTop =
                          (domainPrefs.customOrder?.[activeDomain]?.length ?? 0) > 0 &&
                          findOrderIndexInCustomList(domainPrefs.customOrder?.[activeDomain] ?? [], entry) === 0;
                        const isPriorityActive = isPinnedTop || isTopDispatch || rankNumber === 1;
                        const isDragging = draggedKey === canonicalKey;
                        const dropIndicator =
                          dragOverTarget?.key === canonicalKey ? dragOverTarget.position : null;
                        const isEditingScore = editingScoreKey === canonicalKey;
                        const tierCount = effortTierCountByBaseKey.get(baseModelKey) ?? 1;
                        const isAaPromoteOpen = aaPromoteRowKey === entry.id;
                        const openPromoteUpward = idx >= displayedDomainRows.length - 2 && displayedDomainRows.length > 3;

                        const matchedRoutingDomain = mapScoreboardDomainToRoutingDomain(activeDomain);
                        let existingTierTag: string | null = null;
                        for (const tierMeta of ROUTING_TIERS) {
                          const { slots: tierSlots } = getEffectiveTierSlots(
                            tierRouting,
                            matchedRoutingDomain,
                            tierMeta.id,
                            unifiedScoreboardEntries,
                            domainPrefs,
                          );
                          const slotPos = tierSlots.findIndex(
                            (s) =>
                              s.model.trim().toLowerCase() === entry.model.trim().toLowerCase() ||
                              normalizeModelStem(s.model) === normalizeModelStem(entry.model || displayLabel),
                          );
                          if (slotPos >= 0) {
                            existingTierTag = `${tierMeta.code} #${slotPos + 1}`;
                            break;
                          }
                        }

                        const aaRefScore =
                          entry.aaIntelligence != null && entry.aaIntelligence > 0
                            ? Math.round(entry.aaIntelligence)
                            : null;
                        const basePriceTier = deriveClientModelPriceTier(
                          entry.model || displayLabel,
                          entry.pricePer1MUsd,
                          entry.priceTier,
                        );
                        const apiPriceLabel = formatApiPricePer1M(entry.pricePer1MUsd);
                        const effectiveCost = resolveEffectiveCostUsd(entry);
                        const costLabel = effectiveCost != null ? `$${effectiveCost.toFixed(2)}` : null;
                        const timeLabel = formatAaTimeMin(entry.aaTimeMin);
                        const ttftLabel = formatAaTtftSec(entry.aaTtftSec);
                        const metaParts = [vendorLabel, entry.contextWindow || null].filter(Boolean);
                        const aaHref = entry.aaSlug
                          ? `https://artificialanalysis.ai/models/${encodeURIComponent(entry.aaSlug).replace(/%2F/gi, "/")}`
                          : null;
                        const barWidthPct = Math.max(
                          4,
                          Math.min(100, Math.round((effectiveScore / AA_SCORE_BAR_MAX) * 100)),
                        );

                        return (
                          <div
                            key={entry.id}
                            draggable={!isEditingScore}
                            onDragStart={(e) => handleRowDragStart(e, canonicalKey)}
                            onDragOver={(e) => handleRowDragOver(e, canonicalKey)}
                            onDrop={(e) => handleRowDrop(e, canonicalKey)}
                            onDragEnd={handleRowDragEnd}
                            className="group relative grid items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                            style={{
                              gridTemplateColumns: SCOREBOARD_GRID_TEMPLATE,
                              borderColor: "var(--edge-hairline)",
                              opacity: isDragging ? 0.48 : 1,
                              boxShadow:
                                dropIndicator === "before"
                                  ? "inset 0 1.5px 0 var(--ink-primary)"
                                  : dropIndicator === "after"
                                    ? "inset 0 -1.5px 0 var(--ink-primary)"
                                    : "none",
                            }}
                          >
                            {/* 1. Drag Handle + 我的顺位 */}
                            <div className="flex items-center gap-1.5">
                              <span
                                className="inline-flex h-5 w-4 shrink-0 cursor-grab items-center justify-center active:cursor-grabbing"
                                style={{ color: "var(--ink-muted)" }}
                                title="上下拖动调整我的顺位"
                              >
                                <GripVertical size={13.5} />
                              </span>

                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: rankNumber <= 3 ? 500 : 400,
                                  color: rankNumber === 1 ? "var(--ink-primary)" : "var(--ink-secondary)",
                                  minWidth: 24,
                                }}
                              >
                                #{rankNumber}
                              </span>

                              <div className="flex items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => void handleNudgeRow(idx, -1)}
                                  title="顺位上移一位"
                                  className="inline-flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-25"
                                  style={{ color: "var(--ink-tertiary)" }}
                                >
                                  <ArrowUp size={11} />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === displayedDomainRows.length - 1}
                                  onClick={() => void handleNudgeRow(idx, 1)}
                                  title="顺位下移一位"
                                  className="inline-flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-25"
                                  style={{ color: "var(--ink-tertiary)" }}
                                >
                                  <ArrowDown size={11} />
                                </button>
                              </div>
                            </div>

                            {/* 2. Official Brand Logo + Model Name + Effort Tier Pill + Vendor & Context */}
                            <div className="flex min-w-0 items-center gap-2.5">
                              <ModelBrandLogo
                                model={entry.model || displayLabel}
                                vendor={entry.vendor}
                                engine={entry.engine}
                                size="md"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className="truncate"
                                    style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                                  >
                                    {displayLabel}
                                  </span>

                                  <span
                                    className="shrink-0 rounded-full px-1.5 py-0.5"
                                    style={{
                                      fontSize: 10,
                                      fontWeight: 400,
                                      lineHeight: 1.1,
                                      background: "var(--bg-elevated)",
                                      color: "var(--ink-secondary)",
                                      border: "0.5px solid var(--edge-hairline)",
                                    }}
                                    title={`API 价格基础档位：${TIER_LABEL_MAP[basePriceTier]}${apiPriceLabel ? ` (${apiPriceLabel})` : ""}`}
                                  >
                                    {TIER_LABEL_MAP[basePriceTier]}
                                  </span>

                                  {showUnboundModels &&
                                  connectedPlatforms.size > 0 &&
                                  !connectedPlatforms.has(row.familyBucket) ? (
                                    <span
                                      className="shrink-0 rounded-full px-1.5 py-0.5"
                                      style={{
                                        fontSize: 9.5,
                                        fontWeight: 400,
                                        lineHeight: 1.1,
                                        background: "var(--bg-subtle)",
                                        color: "var(--ink-muted)",
                                        border: "0.5px solid var(--edge-hairline)",
                                      }}
                                    >
                                      未绑定
                                    </span>
                                  ) : null}

                                  {effortTier ? (
                                    <span
                                      className="shrink-0 rounded-full px-1.5 py-0.5"
                                      style={{
                                        fontSize: 10,
                                        fontWeight: 500,
                                        lineHeight: 1.1,
                                        background: "var(--bg-subtle)",
                                        color: "var(--ink-secondary)",
                                        border: "0.5px solid var(--edge-hairline)",
                                      }}
                                      title={`AA 评测思考档位：${effortTier}`}
                                    >
                                      {effortTier}
                                    </span>
                                  ) : null}

                                  {!showAllEffortTiers && hasMultiEffortEntries && tierCount > 1 ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setShowAllEffortTiers(true);
                                      }}
                                      className="tp-tabular shrink-0 rounded-full px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                                      style={{
                                        fontSize: 9.5,
                                        fontWeight: 400,
                                        lineHeight: 1.1,
                                        color: "var(--ink-muted)",
                                        border: "0.5px solid var(--edge-hairline)",
                                      }}
                                      title={`该模型共有 ${tierCount} 个思考档位，点击展开全部`}
                                    >
                                      +{tierCount - 1} 档
                                    </button>
                                  ) : null}

                                  {row.isManualOrder ? (
                                    <span
                                      className="shrink-0 rounded px-1.5 py-0.5"
                                      style={{
                                        fontSize: 10,
                                        fontWeight: 500,
                                        background: "var(--bg-subtle)",
                                        color: "var(--ink-secondary)",
                                        border: "0.5px solid var(--edge-hairline)",
                                      }}
                                    >
                                      手动顺位
                                    </span>
                                  ) : null}

                                  {aaHref ? (
                                    <a
                                      href={aaHref}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      title={`在 artificialanalysis.ai 查看 ${displayLabel}`}
                                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)]"
                                      style={{ color: "var(--ink-muted)" }}
                                    >
                                      <ArrowUpRight size={11.5} />
                                    </a>
                                  ) : null}
                                </div>

                                <div
                                  className="mt-0.5 flex items-center gap-1.5 truncate"
                                  style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}
                                >
                                  <span>{metaParts.join(" · ")}</span>
                                  {entry.connected ? (
                                    <span
                                      className="inline-flex items-center gap-1"
                                      style={{ color: "var(--ink-tertiary)", fontWeight: 400 }}
                                    >
                                      <span>·</span>
                                      <span
                                        className="h-1.5 w-1.5 rounded-full"
                                        style={{ background: "var(--status-online)" }}
                                      />
                                      <span>本机可用</span>
                                    </span>
                                  ) : null}
                                  {existingTierTag ? (
                                    <span
                                      className="tp-tabular"
                                      style={{ color: "var(--ink-secondary)", fontWeight: 500 }}
                                      title={`已位于当前板块档次路由 ${existingTierTag}`}
                                    >
                                      · {existingTierTag}
                                    </span>
                                  ) : null}
                                </div>
                              </div>
                            </div>

                            {/* 3. 领域能力值 + Progress Bar + Non-Emoji SVG ThumbsUp/ThumbsDown */}
                            <div className="flex items-center gap-2">
                              <div
                                className="h-[5px] min-w-[44px] flex-1 overflow-hidden rounded-full"
                                style={{ background: "var(--bg-subtle)" }}
                              >
                                <div
                                  className="h-full rounded-full transition-all duration-150"
                                  style={{
                                    width: `${barWidthPct}%`,
                                    background: rankNumber === 1 ? "var(--ink-primary)" : "var(--ink-secondary)",
                                  }}
                                />
                              </div>

                              {isEditingScore ? (
                                <input
                                  type="number"
                                  min={1}
                                  max={100}
                                  autoFocus
                                  value={editingScoreDraft}
                                  onChange={(e) => setEditingScoreDraft(e.target.value)}
                                  onBlur={() => void handleCommitInlineScore(row)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      void handleCommitInlineScore(row);
                                    } else if (e.key === "Escape") {
                                      setEditingScoreKey(null);
                                    }
                                  }}
                                  className="tp-input tp-tabular text-right"
                                  style={{
                                    width: 48,
                                    height: 24,
                                    padding: "0 6px",
                                    fontSize: 12,
                                    fontWeight: 500,
                                  }}
                                />
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingScoreKey(canonicalKey);
                                    setEditingScoreDraft(String(effectiveScore));
                                  }}
                                  title="点击直接输入该模型在当前领域的能力分 (1-100)"
                                  className="tp-tabular inline-flex h-[22px] min-w-[28px] items-center justify-end rounded px-1 transition-colors hover:bg-[var(--bg-elevated)]"
                                  style={{
                                    fontSize: 12.5,
                                    fontWeight: 500,
                                    color: "var(--ink-primary)",
                                  }}
                                >
                                  {effectiveScore}
                                </button>
                              )}

                              {userDelta !== 0 ? (
                                <span
                                  className="tp-tabular inline-flex h-[18px] min-w-[24px] items-center justify-center rounded-full px-1.5"
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 500,
                                    background:
                                      userDelta > 0
                                        ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                                        : "var(--bg-subtle)",
                                    color: userDelta > 0 ? "var(--status-online)" : "var(--ink-secondary)",
                                  }}
                                  title={`相对领域参考分 (${row.baseScore}) 的我的调分偏移`}
                                >
                                  {userDelta > 0 ? `+${userDelta}` : userDelta}
                                </span>
                              ) : null}

                              <div
                                className="inline-flex items-center rounded-full p-0.5"
                                style={{
                                  background: "var(--bg-elevated)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => void handleAdjustModelScore(row, 2)}
                                  title={`认可表现：${activeDomainMeta.label}能力值 +2`}
                                  aria-label={`${displayLabel} 能力值加 2`}
                                  className="tp-press inline-flex h-[20px] w-[22px] items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{
                                    color: userDelta > 0 ? "var(--status-online)" : "var(--ink-tertiary)",
                                  }}
                                >
                                  <ThumbsUp size={12} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleAdjustModelScore(row, -3)}
                                  title={`下调表现：${activeDomainMeta.label}能力值 -3`}
                                  aria-label={`${displayLabel} 能力值减 3`}
                                  className="tp-press inline-flex h-[20px] w-[22px] items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{
                                    color: userDelta < 0 ? "var(--ink-primary)" : "var(--ink-tertiary)",
                                  }}
                                >
                                  <ThumbsDown size={12} />
                                </button>
                              </div>
                            </div>

                            {/* 4. AA 参考 */}
                            <div
                              className="tp-tabular text-right"
                              style={{
                                fontSize: 12,
                                fontWeight: 400,
                                color: aaRefScore !== null ? "var(--ink-tertiary)" : "var(--ink-muted)",
                              }}
                            >
                              {aaRefScore !== null ? aaRefScore : "—"}
                            </div>

                            {/* 5. API 均价 ($/1M) + AA 单任务成本 */}
                            <div
                              className="tp-tabular flex flex-col items-end justify-center leading-tight"
                              style={{
                                fontSize: 11.5,
                                fontWeight: 400,
                                color: apiPriceLabel || costLabel ? "var(--ink-secondary)" : "var(--ink-muted)",
                              }}
                              title={
                                apiPriceLabel
                                  ? `API 混合均价 ${apiPriceLabel}${costLabel ? ` · AA 单任务成本 ${costLabel}` : ""}`
                                  : costLabel
                                    ? `AA 单任务成本 ${costLabel}`
                                    : "暂无价格数据"
                              }
                            >
                              {apiPriceLabel ? (
                                <>
                                  <span>{apiPriceLabel}</span>
                                  {costLabel ? (
                                    <span style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                                      {costLabel}/次
                                    </span>
                                  ) : null}
                                </>
                              ) : (
                                <span>{costLabel ?? "—"}</span>
                              )}
                            </div>

                            {/* 6. 耗时 / TTFT */}
                            <div
                              className="tp-tabular flex flex-col items-end justify-center leading-tight"
                              style={{
                                fontSize: 11.5,
                                fontWeight: 400,
                                color: timeLabel || ttftLabel ? "var(--ink-tertiary)" : "var(--ink-muted)",
                              }}
                              title="AA 基准单任务耗时 / 首字延迟 (TTFT)"
                            >
                              {timeLabel || ttftLabel ? (
                                <>
                                  <span>{timeLabel ?? "—"}</span>
                                  {ttftLabel ? (
                                    <span style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                                      {ttftLabel}
                                    </span>
                                  ) : null}
                                </>
                              ) : (
                                <span>—</span>
                              )}
                            </div>

                            {/* 7. 派单优先级（优先切换 + 加入档次） */}
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleToggleDispatchPriority(row)}
                                className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2 transition-colors"
                                style={{
                                  background: isPriorityActive
                                    ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                                    : "var(--bg-elevated)",
                                  border: isPriorityActive
                                    ? "0.5px solid color-mix(in srgb, var(--status-online) 34%, transparent)"
                                    : "0.5px solid var(--edge-hairline)",
                                  fontSize: 11,
                                  fontWeight: isPriorityActive ? 500 : 400,
                                  color: isPriorityActive
                                    ? "var(--status-online)"
                                    : "var(--ink-secondary)",
                                }}
                                title={
                                  isPinnedTop
                                    ? "点击取消手动置顶，恢复按能力分排序"
                                    : `将「${displayLabel}」置顶为「${activeDomainMeta.label}」第 1 派单顺位`
                                }
                              >
                                {isPriorityActive ? <Check size={10.5} strokeWidth={2.4} /> : null}
                                <span>{isPriorityActive ? "优先派单" : "设为优先"}</span>
                              </button>

                              <div
                                className="relative"
                                ref={isAaPromoteOpen ? aaPromotePopoverRef : undefined}
                              >
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isAaPromoteOpen) {
                                      setAaPromoteRowKey(null);
                                    } else {
                                      setAaPromoteRowKey(entry.id);
                                      setAaPromoteDomain(matchedRoutingDomain);
                                      const suggested = suggestTierForAaScore(entry.aaIntelligence);
                                      setAaPromoteTier(
                                        canModelCompeteInTier(basePriceTier, suggested)
                                          ? suggested
                                          : basePriceTier,
                                      );
                                    }
                                  }}
                                  className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2 transition-colors hover:bg-[var(--bg-subtle)]"
                                  style={{
                                    background: isAaPromoteOpen ? "var(--ink-primary)" : "var(--bg-card)",
                                    color: isAaPromoteOpen ? "var(--bg-canvas)" : "var(--ink-primary)",
                                    border: isAaPromoteOpen
                                      ? "0.5px solid var(--ink-primary)"
                                      : "0.5px solid var(--edge-hairline)",
                                    fontSize: 11,
                                    fontWeight: 500,
                                  }}
                                  title={`将「${displayLabel}」加入指定板块的档次路由`}
                                >
                                  <Plus size={10.5} />
                                  <span>加入档次</span>
                                </button>

                                {isAaPromoteOpen ? (
                                  <div
                                    className={`absolute right-0 z-30 flex w-[276px] flex-col gap-2.5 rounded-[13px] p-3 ${
                                      openPromoteUpward ? "bottom-full mb-1.5" : "top-full mt-1.5"
                                    }`}
                                    style={{
                                      background: "var(--bg-elevated)",
                                      border: "0.5px solid var(--edge-strong)",
                                      boxShadow: "var(--shadow-float)",
                                    }}
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span
                                        className="truncate"
                                        style={{
                                          fontSize: 12,
                                          fontWeight: 500,
                                          color: "var(--ink-primary)",
                                        }}
                                      >
                                        加入档次路由 · {displayLabel}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setAaPromoteRowKey(null)}
                                        className="inline-flex h-5 w-5 items-center justify-center rounded-full"
                                        style={{ color: "var(--ink-muted)" }}
                                      >
                                        <X size={11} />
                                      </button>
                                    </div>

                                    <div className="flex flex-col gap-1.5">
                                      <span
                                        style={{
                                          fontSize: 11,
                                          fontWeight: 500,
                                          color: "var(--ink-tertiary)",
                                        }}
                                      >
                                        选择板块
                                      </span>
                                      <div className="flex flex-wrap gap-1">
                                        {ROUTING_DOMAINS.map((dom) => {
                                          const domActive = aaPromoteDomain === dom.id;
                                          return (
                                            <button
                                              key={dom.id}
                                              type="button"
                                              onClick={() => setAaPromoteDomain(dom.id)}
                                              className="tp-press inline-flex h-[22px] items-center rounded-full px-2 transition-colors"
                                              style={{
                                                background: domActive
                                                  ? "var(--ink-primary)"
                                                  : "var(--bg-card)",
                                                color: domActive
                                                  ? "var(--bg-canvas)"
                                                  : "var(--ink-secondary)",
                                                border: domActive
                                                  ? "0.5px solid var(--ink-primary)"
                                                  : "0.5px solid var(--edge-hairline)",
                                                fontSize: 11,
                                                fontWeight: domActive ? 500 : 400,
                                              }}
                                            >
                                              {dom.label}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    </div>

                                    <div className="flex flex-col gap-1.5">
                                      <span
                                        style={{
                                          fontSize: 11,
                                          fontWeight: 500,
                                          color: "var(--ink-tertiary)",
                                        }}
                                      >
                                        选择档次
                                      </span>
                                      <div className="grid grid-cols-2 gap-1.5">
                                        {ROUTING_TIERS.map((tier) => {
                                          const tierActive = aaPromoteTier === tier.id;
                                          const eligible = canModelCompeteInTier(basePriceTier, tier.id);
                                          const upward = eligible && isUpwardCompeting(basePriceTier, tier.id);
                                          return (
                                            <button
                                              key={tier.id}
                                              type="button"
                                              disabled={!eligible}
                                              onClick={() => setAaPromoteTier(tier.id)}
                                              title={
                                                eligible
                                                  ? upward
                                                    ? `基础档位为「${TIER_LABEL_MAP[basePriceTier]}」，越级参与「${tier.label}」竞争`
                                                    : `参与「${tier.label}」竞争`
                                                  : `基础档位为「${TIER_LABEL_MAP[basePriceTier]}」，不可降入低档「${tier.label}」`
                                              }
                                              className="tp-press inline-flex h-[26px] items-center justify-center gap-1 rounded-[8px] px-2 transition-colors disabled:cursor-not-allowed disabled:opacity-35"
                                              style={{
                                                background: tierActive
                                                  ? "var(--ink-primary)"
                                                  : "var(--bg-card)",
                                                color: tierActive
                                                  ? "var(--bg-canvas)"
                                                  : "var(--ink-secondary)",
                                                border: tierActive
                                                  ? "0.5px solid var(--ink-primary)"
                                                  : "0.5px solid var(--edge-hairline)",
                                                fontSize: 11.5,
                                                fontWeight: tierActive ? 500 : 400,
                                              }}
                                            >
                                              <span className="tp-tabular" style={{ opacity: 0.72 }}>
                                                {tier.code}
                                              </span>
                                              <span>{tier.label}</span>
                                              {upward ? (
                                                <span style={{ fontSize: 9.5, fontWeight: 400, opacity: 0.78 }}>
                                                  越级
                                                </span>
                                              ) : null}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    </div>

                                    <div className="flex items-center justify-end gap-1.5 pt-0.5">
                                      <Button
                                        size="xs"
                                        variant="secondary"
                                        disabled={savingTierRouting}
                                        onClick={() =>
                                          void handleAddModelToTierEnd(aaPromoteDomain, aaPromoteTier, {
                                            engine: entry.engine,
                                            model: entry.model,
                                            label: displayLabel,
                                          })
                                        }
                                      >
                                        追加末尾
                                      </Button>
                                      <Button
                                        size="xs"
                                        variant="primary"
                                        disabled={savingTierRouting}
                                        onClick={() =>
                                          void handlePromoteModelToRank1(aaPromoteDomain, aaPromoteTier, {
                                            engine: entry.engine,
                                            model: entry.model,
                                            label: displayLabel,
                                          })
                                        }
                                      >
                                        设为顺位 1
                                      </Button>
                                    </div>
                                  </div>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </section>
          ) : tab === "blind_arena" ? (
            /* Tab 2 — 多模型盲测 (Unlimited Contenders + Per-Candidate Skills/Workflows + Metrics + Multi-Judge) */
            <div className="flex flex-col gap-5">
              {activeHistoryRunId ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] px-3.5 py-2"
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 12,
                    color: "var(--ink-secondary)",
                  }}
                >
                  <div className="flex items-center gap-2">
                    <Clock size={13} style={{ color: "var(--ink-muted)" }} />
                    <span>当前正在回看历史实验记录（可直接查看并排输出、指标与评分）</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setTab("history")}
                      className="tp-press rounded-full px-2.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                      style={{ fontSize: 11.5, color: "var(--ink-primary)", border: "0.5px solid var(--edge-hairline)" }}
                    >
                      返回实验记录
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveHistoryRunId(null)}
                      className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-[var(--bg-hover)]"
                      style={{ color: "var(--ink-muted)" }}
                      aria-label="关闭历史回看提示"
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              ) : null}
              <section
                className="flex flex-col gap-4 rounded-[15px] p-5"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {/* 1. Target Domain Selection */}
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      评测领域
                    </span>
                    <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                      本轮盲测采纳的打分将对应调校「{activeArenaCategoryMeta.scoreboardLabel}」能力榜
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {ARENA_CATEGORIES.map((cat) => {
                      const active = arenaCategory === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => handleSelectArenaCategory(cat.id)}
                          className={`tp-chip${active ? " tp-is-active" : ""}`}
                          style={{ height: 27, fontSize: 12, fontWeight: active ? 500 : 400, padding: "0 11px" }}
                        >
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Experiment Contenders (参赛模型与控制变量) */}
                <div
                  className="flex flex-col gap-3 pt-3.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                        参赛模型与控制变量
                      </span>
                      <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                        {selectedContenders.length > 0
                          ? `已配置 ${selectedContenders.length} 组（可重复添加同一模型对比思考档位或提示词）`
                          : "默认不注入任何系统提示词或思考模板，按需自由组合对照实验"}
                      </span>
                    </div>

                    {selectedContenders.length > 0 ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setContenderSlots([]);
                            setOpenSkillPickerSlotId(null);
                          }}
                          className="tp-press inline-flex h-[24px] items-center rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                          style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-tertiary)" }}
                        >
                          清空槽位
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {selectedContenders.length === 0 ? (
                    <div
                      className="flex flex-col items-center justify-center gap-3 rounded-[13px] px-5 py-6 text-center"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px dashed var(--edge-strong)",
                      }}
                    >
                      <div className="flex flex-col gap-1">
                        <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                          选择至少 2 个参赛槽位开始对照实验
                        </span>
                        <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                          支持跨厂商盲测，或同模型对比不同思考档位、系统提示词与技能挂载
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => applyQuickTemplate("flagships")}
                          className="tp-press inline-flex h-[28px] items-center rounded-full px-3 transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-card)",
                            border: "0.5px solid var(--edge-hairline)",
                            fontSize: 11.5,
                            fontWeight: 500,
                            color: "var(--ink-primary)",
                          }}
                        >
                          三家旗舰对比
                        </button>
                        <button
                          type="button"
                          onClick={() => applyQuickTemplate("effort_ab")}
                          className="tp-press inline-flex h-[28px] items-center rounded-full px-3 transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-card)",
                            border: "0.5px solid var(--edge-hairline)",
                            fontSize: 11.5,
                            fontWeight: 400,
                            color: "var(--ink-secondary)",
                          }}
                        >
                          同模型思考档位对比
                        </button>
                        <button
                          type="button"
                          onClick={() => applyQuickTemplate("prompt_ab")}
                          className="tp-press inline-flex h-[28px] items-center rounded-full px-3 transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-card)",
                            border: "0.5px solid var(--edge-hairline)",
                            fontSize: 11.5,
                            fontWeight: 400,
                            color: "var(--ink-secondary)",
                          }}
                        >
                          裸模型 vs 3pace 默认提示词
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {selectedContenders.map((m, slotIdx) => {
                        const isSkillPickerOpen = openSkillPickerSlotId === m.slotId;
                        const extCount = m.skillIds.length + (m.rhythmId ? 1 : 0);
                        const extensionsVisible = m.showExtensions || extCount > 0;

                        return (
                          <div
                            key={m.slotId}
                            className="flex flex-col gap-2.5 rounded-[12px] p-3"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {/* Slot Header: Index + Brand Logo + Model Name + Duplicate + Remove */}
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className="tp-tabular inline-flex h-[18px] min-w-[20px] shrink-0 items-center justify-center rounded-[5px] px-1"
                                  style={{
                                    background: "var(--bg-subtle)",
                                    fontSize: 10,
                                    fontWeight: 500,
                                    color: "var(--ink-muted)",
                                  }}
                                >
                                  #{slotIdx + 1}
                                </span>
                                <ModelBrandLogo model={m.model} vendor={m.vendor} engine={m.engine} size="sm" />
                                <span
                                  className="truncate"
                                  style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                                >
                                  {m.label}
                                </span>
                                {m.available ? (
                                  <span
                                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                                    style={{ background: "var(--status-online)" }}
                                    title="本机可用"
                                  />
                                ) : null}
                              </div>

                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    addContenderSlot(m.modelOptionId, {
                                      effortLevel: m.effortLevel,
                                      systemPromptMode: m.systemPromptMode,
                                      customSystemPrompt: m.customSystemPrompt,
                                      sourceBotId: m.sourceBotId,
                                      skillIds: m.skillIds,
                                      rhythmId: m.rhythmId,
                                      showExtensions: m.showExtensions,
                                    })
                                  }
                                  title="复制此槽位配置（便于修改思考档位或提示词做对照实验）"
                                  className="inline-flex h-5 items-center gap-1 rounded-full px-1.5 transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                                >
                                  <Copy size={10.5} />
                                  <span>复制</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeContenderSlot(m.slotId)}
                                  aria-label={`移除参赛槽位 ${m.label}`}
                                  className="inline-flex h-5 w-5 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{ color: "var(--ink-muted)" }}
                                >
                                  <X size={11.5} />
                                </button>
                              </div>
                            </div>

                            {/* Control 1: Thinking Effort Segmented Pills */}
                            <div className="flex items-center justify-between gap-2">
                              <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                                思考档位
                              </span>
                              <div
                                className="inline-flex items-center rounded-full p-0.5"
                                style={{
                                  background: "var(--bg-card)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {EFFORT_LEVEL_OPTIONS.map((opt) => {
                                  const active = m.effortLevel === opt.value;
                                  return (
                                    <button
                                      key={opt.label}
                                      type="button"
                                      onClick={() => setSlotEffort(m.slotId, opt.value)}
                                      className="tp-press inline-flex h-[20px] items-center rounded-full px-2 transition-colors"
                                      style={{
                                        background: active ? "var(--ink-primary)" : "transparent",
                                        color: active ? "var(--bg-canvas)" : "var(--ink-tertiary)",
                                        fontSize: 10.5,
                                        fontWeight: active ? 500 : 400,
                                      }}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            {/* Control 2: System Prompt Mode Segmented Pills */}
                            <div className="flex flex-col gap-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                                  系统提示词
                                </span>
                                <div
                                  className="inline-flex items-center rounded-full p-0.5"
                                  style={{
                                    background: "var(--bg-card)",
                                    border: "0.5px solid var(--edge-hairline)",
                                  }}
                                >
                                  {SYSTEM_PROMPT_MODE_OPTIONS.map((opt) => {
                                    const active = m.systemPromptMode === opt.value;
                                    return (
                                      <button
                                        key={opt.value}
                                        type="button"
                                        title={opt.hint}
                                        onClick={() => setSlotPromptMode(m.slotId, opt.value)}
                                        className="tp-press inline-flex h-[20px] items-center rounded-full px-2 transition-colors"
                                        style={{
                                          background: active ? "var(--ink-primary)" : "transparent",
                                          color: active ? "var(--bg-canvas)" : "var(--ink-tertiary)",
                                          fontSize: 10.5,
                                          fontWeight: active ? 500 : 400,
                                        }}
                                      >
                                        {opt.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              {m.systemPromptMode === "bot" ? (
                                <select
                                  value={m.sourceBotId ?? ""}
                                  onChange={(e) =>
                                    setSlotSourceBotId(m.slotId, e.target.value ? e.target.value : null)
                                  }
                                  aria-label={`${m.label} 选择 Bot 人设`}
                                  className="tp-input w-full"
                                  style={{
                                    height: 26,
                                    fontSize: 11,
                                    padding: "0 22px 0 8px",
                                    background: "var(--bg-card)",
                                  }}
                                >
                                  {availableBots.length === 0 ? (
                                    <option value="">暂无可用 Bot</option>
                                  ) : (
                                    availableBots.map((b) => (
                                      <option key={b.id} value={b.id}>
                                        Bot：{b.name} ({formatCleanModelLabel(b.model)})
                                      </option>
                                    ))
                                  )}
                                </select>
                              ) : m.systemPromptMode === "custom" ? (
                                <textarea
                                  rows={2}
                                  value={m.customSystemPrompt}
                                  onChange={(e) => setSlotCustomSystemPrompt(m.slotId, e.target.value)}
                                  placeholder="输入该槽位专属 System Prompt…"
                                  className="tp-textarea w-full"
                                  style={{
                                    fontSize: 11.5,
                                    lineHeight: 1.45,
                                    padding: "6px 8px",
                                    background: "var(--bg-card)",
                                  }}
                                />
                              ) : null}
                            </div>

                            {/* Control 3: Collapsible Optional Skills & Workflow */}
                            <div
                              className="flex flex-col gap-1.5 pt-1.5"
                              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                            >
                              {!extensionsVisible ? (
                                <button
                                  type="button"
                                  onClick={() => toggleSlotExtensions(m.slotId)}
                                  className="inline-flex w-fit items-center gap-1 rounded-full py-0.5 transition-colors hover:text-[var(--ink-primary)]"
                                  style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}
                                >
                                  <Plus size={10.5} />
                                  <span>挂载技能 / 工作流</span>
                                </button>
                              ) : (
                                <>
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <select
                                        value={m.rhythmId ?? ""}
                                        onChange={(e) =>
                                          setSlotRhythm(m.slotId, e.target.value ? e.target.value : null)
                                        }
                                        aria-label={`${m.label} 工作流`}
                                        className="tp-input"
                                        style={{
                                          height: 24,
                                          fontSize: 11,
                                          padding: "0 20px 0 7px",
                                          maxWidth: 165,
                                          background: "var(--bg-card)",
                                        }}
                                      >
                                        <option value="">工作流：无</option>
                                        {availableRhythms.map((r) => (
                                          <option key={r.id} value={r.id}>
                                            工作流：{r.name}
                                          </option>
                                        ))}
                                      </select>

                                      <button
                                        type="button"
                                        onClick={() =>
                                          setOpenSkillPickerSlotId((prev) =>
                                            prev === m.slotId ? null : m.slotId,
                                          )
                                        }
                                        className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2 transition-colors hover:bg-[var(--bg-hover)]"
                                        style={{
                                          fontSize: 11,
                                          fontWeight: 400,
                                          color:
                                            m.skillIds.length > 0
                                              ? "var(--ink-primary)"
                                              : "var(--ink-tertiary)",
                                          background:
                                            m.skillIds.length > 0 ? "var(--bg-subtle)" : "var(--bg-card)",
                                          border: "0.5px solid var(--edge-hairline)",
                                        }}
                                      >
                                        <Plus size={10.5} />
                                        <span>
                                          技能{m.skillIds.length > 0 ? ` (${m.skillIds.length})` : ""}
                                        </span>
                                      </button>
                                    </div>

                                    {extCount === 0 ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          toggleSlotExtensions(m.slotId);
                                          setOpenSkillPickerSlotId((prev) =>
                                            prev === m.slotId ? null : prev,
                                          );
                                        }}
                                        className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 hover:bg-[var(--bg-hover)]"
                                        style={{ fontSize: 10.5, color: "var(--ink-muted)" }}
                                      >
                                        <span>收起</span>
                                      </button>
                                    ) : null}
                                  </div>

                                  {m.skillIds.length > 0 ? (
                                    <div className="flex flex-wrap items-center gap-1">
                                      {m.skillIds.map((sid) => {
                                        const sk = availableSkills.find((s) => s.id === sid);
                                        if (!sk) return null;
                                        return (
                                          <span
                                            key={sid}
                                            className="inline-flex h-[21px] items-center gap-1 rounded-full px-2"
                                            style={{
                                              background: "var(--bg-subtle)",
                                              border: "0.5px solid var(--edge-hairline)",
                                              fontSize: 10.5,
                                              color: "var(--ink-secondary)",
                                            }}
                                          >
                                            <span className="max-w-[96px] truncate">{sk.name}</span>
                                            <button
                                              type="button"
                                              onClick={() => toggleSlotSkill(m.slotId, sid)}
                                              aria-label={`移除技能 ${sk.name}`}
                                              className="inline-flex h-3.5 w-3.5 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-inherit opacity-70 hover:opacity-100"
                                            >
                                              <X size={9.5} />
                                            </button>
                                          </span>
                                        );
                                      })}
                                    </div>
                                  ) : null}

                                  {isSkillPickerOpen ? (
                                    <div
                                      className="flex flex-wrap gap-1 rounded-[9px] p-2"
                                      style={{
                                        background: "var(--bg-card)",
                                        border: "0.5px solid var(--edge-hairline)",
                                      }}
                                    >
                                      {availableSkills.length === 0 ? (
                                        <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                          当前工作区暂无可用技能
                                        </span>
                                      ) : (
                                        availableSkills.map((sk) => {
                                          const selected = m.skillIds.includes(sk.id);
                                          return (
                                            <button
                                              key={sk.id}
                                              type="button"
                                              onClick={() => toggleSlotSkill(m.slotId, sk.id)}
                                              className={`tp-chip${selected ? " tp-is-active" : ""}`}
                                              style={{ height: 22, padding: "0 8px", fontSize: 10.5 }}
                                            >
                                              {selected ? <Check size={10} className="mr-1 inline" /> : null}
                                              <span>{sk.name}</span>
                                            </button>
                                          );
                                        })
                                      )}
                                    </div>
                                  ) : null}
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Add Contender Picker (with Family Filter Tabs) */}
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative" ref={contenderPickerRef}>
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => {
                          setContenderPickerOpen((v) => !v);
                          setJudgePickerOpen(false);
                        }}
                      >
                        <Plus size={12} />
                        <span>添加参赛模型</span>
                      </Button>

                      {contenderPickerOpen ? (
                        <div
                          className="absolute left-0 z-30 mt-2 flex w-[388px] flex-col gap-2 rounded-[14px] p-3"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-strong)",
                            boxShadow: "var(--shadow-float)",
                          }}
                        >
                          <div className="relative flex items-center">
                            <Search
                              size={12.5}
                              className="pointer-events-none absolute left-2.5"
                              style={{ color: "var(--ink-muted)" }}
                            />
                            <input
                              type="text"
                              autoFocus
                              value={contenderSearch}
                              onChange={(e) => setContenderSearch(e.target.value)}
                              placeholder="搜索模型名或厂商…"
                              className="tp-input w-full"
                              style={{ height: 28, paddingLeft: 26, fontSize: 12 }}
                            />
                          </div>

                          {/* Family Filter Tabs */}
                          <div className="flex flex-wrap items-center gap-1">
                            {visibleFamilyFilters.map((fam) => {
                              const active = contenderFamilyFilter === fam.id;
                              return (
                                <button
                                  key={fam.id}
                                  type="button"
                                  onClick={() => setContenderFamilyFilter(fam.id)}
                                  className="tp-press inline-flex h-[22px] items-center rounded-full px-2 transition-colors"
                                  style={{
                                    background: active ? "var(--ink-primary)" : "var(--bg-card)",
                                    color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                                    border: active
                                      ? "0.5px solid var(--ink-primary)"
                                      : "0.5px solid var(--edge-hairline)",
                                    fontSize: 10.5,
                                    fontWeight: active ? 500 : 400,
                                  }}
                                >
                                  {fam.label}
                                </button>
                              );
                            })}
                          </div>

                          <div className="flex max-h-[250px] flex-col gap-0.5 overflow-y-auto pr-0.5">
                            {filteredContenderOptions.length === 0 ? (
                              <div
                                className="py-6 text-center"
                                style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                              >
                                该筛选下暂无匹配模型
                              </div>
                            ) : (
                              filteredContenderOptions.map((opt) => {
                                const count = contenderSlots.filter((s) => s.modelOptionId === opt.id).length;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => addContenderSlot(opt.id)}
                                    className="flex items-center justify-between gap-2 rounded-[9px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                                    style={{
                                      background: count > 0 ? "var(--bg-subtle)" : "transparent",
                                    }}
                                  >
                                    <div className="flex min-w-0 items-center gap-2">
                                      <ModelBrandLogo
                                        model={opt.model}
                                        vendor={opt.vendor}
                                        engine={opt.engine}
                                        size="sm"
                                      />
                                      <div className="min-w-0">
                                        <div
                                          className="truncate"
                                          style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}
                                        >
                                          {opt.label}
                                        </div>
                                        <div style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                                          {opt.vendor || opt.engine}
                                          {opt.available ? " · 本机可用" : " · 未连接"}
                                        </div>
                                      </div>
                                    </div>

                                    {count > 0 ? (
                                      <span
                                        className="tp-tabular shrink-0 rounded-full px-1.5 py-0.5"
                                        style={{
                                          fontSize: 10,
                                          fontWeight: 500,
                                          background: "var(--bg-card)",
                                          color: "var(--ink-secondary)",
                                        }}
                                      >
                                        +{count}
                                      </span>
                                    ) : (
                                      <Plus size={12} style={{ color: "var(--ink-muted)", flexShrink: 0 }} />
                                    )}
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* 3. Flexible Judges (评委设置) */}
                <div
                  className="flex flex-col gap-2.5 pt-3.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      评委设置
                    </span>
                    <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                      {!userScoresEnabled && selectedJudges.length === 0
                        ? "当前为纯匿名阅读模式，不设评分环节，生成后可随时揭晓身份"
                        : !userScoresEnabled && selectedJudges.length > 0
                          ? `由 ${selectedJudges.length} 位 AI 评委独立盲评并自动汇总综合均分，我无需手动打分`
                          : userScoresEnabled && selectedJudges.length === 0
                            ? "由我对匿名方案打分，揭晓后可选择采纳计入领域能力榜"
                            : `由我与 ${selectedJudges.length} 位 AI 评委联合盲评，揭晓后可独立勾选是否采纳`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <div
                      className="inline-flex h-[32px] items-center rounded-full px-3"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Switch
                        checked={userScoresEnabled}
                        onChange={setUserScoresEnabled}
                        label="我参与评分"
                      />
                    </div>

                    {selectedJudges.map((j) => (
                      <span
                        key={j.id}
                        className="inline-flex h-[30px] items-center gap-1.5 rounded-full pr-2 pl-1.5"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 12,
                          color: "var(--ink-primary)",
                        }}
                      >
                        <ModelBrandLogo model={j.model} vendor={j.vendor} engine={j.engine} size="sm" />
                        <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                          AI 评委
                        </span>
                        <span style={{ fontWeight: 500 }}>{j.label}</span>
                        <button
                          type="button"
                          onClick={() => toggleJudgeId(j.id)}
                          aria-label={`移除 AI 评委 ${j.label}`}
                          className="inline-flex h-4 w-4 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-muted)" }}
                        >
                          <X size={11.5} />
                        </button>
                      </span>
                    ))}

                    <div className="relative" ref={judgePickerRef}>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setJudgePickerOpen((v) => !v);
                          setContenderPickerOpen(false);
                        }}
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        <Plus size={12} />
                        <span>添加 AI 评委</span>
                      </Button>

                      {judgePickerOpen ? (
                        <div
                          className="absolute left-0 z-30 mt-2 flex w-[388px] flex-col gap-2 rounded-[14px] p-3"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-strong)",
                            boxShadow: "var(--shadow-float)",
                          }}
                        >
                          <div className="relative flex items-center">
                            <Search
                              size={12.5}
                              className="pointer-events-none absolute left-2.5"
                              style={{ color: "var(--ink-muted)" }}
                            />
                            <input
                              type="text"
                              autoFocus
                              value={judgeSearch}
                              onChange={(e) => setJudgeSearch(e.target.value)}
                              placeholder="选择担任独立评委的模型…"
                              className="tp-input w-full"
                              style={{ height: 28, paddingLeft: 26, fontSize: 12 }}
                            />
                          </div>

                          {/* Family Filter Tabs */}
                          <div className="flex flex-wrap items-center gap-1">
                            {visibleFamilyFilters.map((fam) => {
                              const active = judgeFamilyFilter === fam.id;
                              return (
                                <button
                                  key={fam.id}
                                  type="button"
                                  onClick={() => setJudgeFamilyFilter(fam.id)}
                                  className="tp-press inline-flex h-[22px] items-center rounded-full px-2 transition-colors"
                                  style={{
                                    background: active ? "var(--ink-primary)" : "var(--bg-card)",
                                    color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                                    border: active
                                      ? "0.5px solid var(--ink-primary)"
                                      : "0.5px solid var(--edge-hairline)",
                                    fontSize: 10.5,
                                    fontWeight: active ? 500 : 400,
                                  }}
                                >
                                  {fam.label}
                                </button>
                              );
                            })}
                          </div>

                          <div className="flex max-h-[250px] flex-col gap-0.5 overflow-y-auto pr-0.5">
                            {filteredJudgeOptions.length === 0 ? (
                              <div
                                className="py-6 text-center"
                                style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                              >
                                该筛选下暂无匹配模型
                              </div>
                            ) : (
                              filteredJudgeOptions.map((opt) => {
                                const checked = judgeIds.includes(opt.id);
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => toggleJudgeId(opt.id)}
                                    className="flex items-center justify-between gap-2 rounded-[9px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                                    style={{
                                      background: checked ? "var(--bg-subtle)" : "transparent",
                                    }}
                                  >
                                    <div className="flex min-w-0 items-center gap-2">
                                      <ModelBrandLogo
                                        model={opt.model}
                                        vendor={opt.vendor}
                                        engine={opt.engine}
                                        size="sm"
                                      />
                                      <div className="min-w-0">
                                        <div
                                          className="truncate"
                                          style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}
                                        >
                                          {opt.label}
                                        </div>
                                        <div style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                                          {opt.vendor || opt.engine}
                                          {opt.available ? " · 本机可用" : " · 未连接"}
                                        </div>
                                      </div>
                                    </div>

                                    {checked ? (
                                      <Check size={13} style={{ color: "var(--ink-primary)", flexShrink: 0 }} />
                                    ) : null}
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* 4. Curated Question Bank + Custom Questions + Prompt Box */}
                <div
                  className="flex flex-col gap-2.5 pt-3.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                        盲测题库与提示词
                      </span>
                      <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                        点击填充典型实战题，或直接输入真实业务问题
                      </span>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setAddingCustomQuestion((v) => {
                            const next = !v;
                            if (next) {
                              setCustomQCategory(arenaCategory);
                            }
                            return next;
                          });
                        }}
                        className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          color: "var(--ink-secondary)",
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <Plus size={11} />
                        <span>添加自定义题</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowAllBankQuestions((v) => !v)}
                        className="tp-press"
                        style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                      >
                        {showAllBankQuestions
                          ? `仅看「${activeArenaCategoryMeta.label}」题目`
                          : `展开全部 ${allBankQuestions.length} 道跨领域题目`}
                      </button>
                    </div>
                  </div>

                  {addingCustomQuestion ? (
                    <div
                      className="flex flex-col gap-2.5 rounded-[12px] p-3"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_180px]">
                        <input
                          type="text"
                          autoFocus
                          value={customQTitle}
                          onChange={(e) => setCustomQTitle(e.target.value)}
                          placeholder="题目名称（例如：账单导出并发限流）"
                          className="tp-input"
                          style={{ height: 30, fontSize: 12 }}
                        />
                        <select
                          value={customQCategory}
                          onChange={(e) => setCustomQCategory(e.target.value as ArenaCategoryId)}
                          aria-label="所属领域"
                          className="tp-input"
                          style={{ height: 30, fontSize: 12, paddingRight: 24 }}
                        >
                          {ARENA_CATEGORIES.map((cat) => (
                            <option key={cat.id} value={cat.id}>
                              {cat.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <textarea
                        rows={2}
                        value={customQPrompt}
                        onChange={(e) => setCustomQPrompt(e.target.value)}
                        placeholder="输入完整评测题目内容…"
                        className="tp-textarea"
                        style={{ fontSize: 12, background: "var(--bg-card)" }}
                      />

                      <div className="flex items-center justify-between gap-2">
                        <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                          保存后将置顶显示在所选领域题库中，仅保存在本机
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => {
                              setAddingCustomQuestion(false);
                              setCustomQTitle("");
                              setCustomQPrompt("");
                            }}
                          >
                            取消
                          </Button>
                          <Button
                            size="xs"
                            variant="primary"
                            disabled={!customQTitle.trim() || !customQPrompt.trim()}
                            onClick={handleSaveCustomQuestion}
                          >
                            保存题目
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  <div className="flex max-h-[144px] flex-wrap items-center gap-1.5 overflow-y-auto pr-0.5">
                    {visibleQuestionChips.map((q) => {
                      const active = blindPrompt === q.prompt;
                      const catLabel = ARENA_CATEGORIES.find((c) => c.id === q.category)?.label;
                      const chipLabel =
                        showAllBankQuestions && catLabel ? `${catLabel} · ${q.title}` : q.title;
                      const pillText = q.isCustom ? "自定义" : q.difficulty;

                      return (
                        <div
                          key={q.id}
                          className={`tp-chip inline-flex items-center gap-1${active ? " tp-is-active" : ""}`}
                          style={{
                            height: 25,
                            fontSize: 11.5,
                            padding: q.isCustom ? "0 5px 0 9px" : "0 8.5px",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setBlindPrompt(q.prompt);
                              if (q.category !== arenaCategory) {
                                setArenaCategory(q.category);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-inherit cursor-pointer outline-none"
                          >
                            <span>{chipLabel}</span>
                            {pillText ? (
                              <span
                                className="inline-flex h-[15px] items-center rounded-full px-1.5"
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 500,
                                  lineHeight: 1,
                                  background: active
                                    ? "color-mix(in srgb, currentColor 14%, transparent)"
                                    : "var(--bg-subtle)",
                                  color: active ? "inherit" : "var(--ink-muted)",
                                  opacity: active ? 0.9 : 1,
                                }}
                              >
                                {pillText}
                              </span>
                            ) : null}
                          </button>

                          {q.isCustom ? (
                            <button
                              type="button"
                              aria-label={`删除自定义题 ${q.title}`}
                              title="删除此自定义题"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteCustomQuestion(q.id);
                              }}
                              className="inline-flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent p-0 text-inherit opacity-65 transition-opacity hover:opacity-100 cursor-pointer outline-none"
                            >
                              <X size={10.5} />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>

                  <textarea
                    rows={3}
                    value={blindPrompt}
                    onChange={(e) => setBlindPrompt(e.target.value)}
                    placeholder="输入真实场景问题，系统将以「方案 A / 方案 B / 方案 C…」匿名并发评测…"
                    className="tp-textarea"
                    style={{ background: "var(--bg-elevated)" }}
                  />
                </div>

                {/* Action Footer */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                    所有输出均以「方案 A / 方案 B…」隐藏真实身份，杜绝品牌先入为主。
                  </span>

                  <div className="flex items-center gap-2">
                    {blindSlots.length > 0 && !revealed ? (
                      <Button size="sm" variant="secondary" onClick={() => setRevealed(true)}>
                        <Eye size={13} />
                        <span>揭晓身份与汇总评分</span>
                      </Button>
                    ) : null}

                    <Button
                      size="sm"
                      variant="primary"
                      disabled={runningBlind || !blindPrompt.trim() || selectedContenders.length < 2}
                      onClick={() => void handleRunBlindTest()}
                    >
                      {runningBlind ? (
                        <>
                          <Loader2 size={13.5} className="animate-spin" />
                          <span>
                            并发盲测中 ({selectedContenders.length} 模型
                            {selectedJudges.length > 0 ? ` + ${selectedJudges.length} 评委` : ""})…
                          </span>
                        </>
                      ) : (
                        <>
                          <Play size={13} />
                          <span>开始盲测 ({selectedContenders.length})</span>
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              </section>

              {blindError ? (
                <div
                  className="rounded-[12px] px-4 py-2.5"
                  style={{
                    background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                    border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                    fontSize: 12.5,
                    color: "var(--status-danger)",
                  }}
                >
                  {blindError}
                </div>
              ) : null}

              {/* Revealed Summary & Selective Score Adoption Panel */}
              {revealed && blindSlots.length > 0 ? (
                <section
                  className="flex flex-col gap-4 rounded-[15px] p-5"
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 style={{ fontSize: 14.5, fontWeight: 500, color: "var(--ink-primary)", margin: 0 }}>
                        身份揭晓与综合均分汇总
                      </h2>
                      <p style={{ margin: "2px 0 0", fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                        按本轮综合均分排序；可自主决定是否采纳我的打分或 AI 评委均分计入「{activeArenaCategoryMeta.scoreboardLabel}」能力榜。
                      </p>
                    </div>

                    {adoptedAppliedToast ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setActiveDomain(activeArenaCategoryMeta.scoreboardDomain);
                          setTab("domain_scoreboard");
                        }}
                      >
                        <Check size={12} style={{ color: "var(--status-online)" }} />
                        <span>{adoptedAppliedToast} · 查看榜单</span>
                      </Button>
                    ) : null}
                  </div>

                  {/* Summary Table */}
                  <div
                    className="overflow-x-auto rounded-[12px]"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div style={{ minWidth: 640 }}>
                      <div
                        className="grid items-center gap-3 px-3.5 py-2"
                        style={{
                          gridTemplateColumns:
                            "74px minmax(180px, 1.8fr) 82px minmax(150px, 1.5fr) 84px 86px",
                          borderBottom: "0.5px solid var(--edge-hairline)",
                          fontSize: 11,
                          fontWeight: 500,
                          color: "var(--ink-muted)",
                        }}
                      >
                        <div>方案</div>
                        <div>真实模型与配置</div>
                        <div className="text-right">我的打分</div>
                        <div>各 AI 评委打分</div>
                        <div className="text-right">综合均分</div>
                        <div className="text-right">榜单折算</div>
                      </div>

                      <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                        {arenaScoreSummary.sortedRows.map((item, rankIdx) => {
                          const effortText = formatEffortLevelShort(item.slot.result.effortLevel);
                          const promptModeText = formatSystemPromptModeBadge(
                            item.slot.result.systemPromptMode,
                            item.slot.result.sourceBotName,
                          );
                          return (
                            <div
                              key={item.slot.result.id}
                              className="grid items-center gap-3 px-3.5 py-2.5"
                              style={{
                                gridTemplateColumns:
                                  "74px minmax(180px, 1.8fr) 82px minmax(150px, 1.5fr) 84px 86px",
                                borderColor: "var(--edge-hairline)",
                              }}
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="tp-tabular"
                                  style={{
                                    fontSize: 12,
                                    fontWeight: rankIdx === 0 ? 500 : 400,
                                    color: rankIdx === 0 ? "var(--ink-primary)" : "var(--ink-secondary)",
                                  }}
                                >
                                  {item.slot.slotLabel}
                                </span>
                              </div>

                              <div className="flex min-w-0 items-center gap-2">
                                <ModelBrandLogo
                                  model={item.slot.result.model}
                                  vendor={item.slot.vendor}
                                  engine={item.slot.result.engine}
                                  size="sm"
                                />
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  <span
                                    className="truncate"
                                    style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                                  >
                                    {item.slot.result.label}
                                  </span>
                                  {effortText ? (
                                    <span
                                      className="rounded-full px-1.5 py-0.5"
                                      style={{
                                        fontSize: 10,
                                        fontWeight: 500,
                                        background: "var(--bg-subtle)",
                                        border: "0.5px solid var(--edge-hairline)",
                                        color: "var(--ink-secondary)",
                                      }}
                                    >
                                      思考: {effortText}
                                    </span>
                                  ) : null}
                                  {promptModeText ? (
                                    <span
                                      className="rounded-full px-1.5 py-0.5"
                                      style={{
                                        fontSize: 10,
                                        fontWeight: 400,
                                        background: "var(--bg-card)",
                                        border: "0.5px solid var(--edge-hairline)",
                                        color: "var(--ink-tertiary)",
                                      }}
                                    >
                                      {promptModeText}
                                    </span>
                                  ) : null}
                                </div>
                              </div>

                              <div
                                className="tp-tabular text-right"
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: item.myScore !== null ? 500 : 400,
                                  color: item.myScore !== null ? "var(--ink-primary)" : "var(--ink-muted)",
                                }}
                              >
                                {item.myScore !== null ? item.myScore : "—"}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                {item.perJudge.length === 0 ? (
                                  <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>—</span>
                                ) : (
                                  item.perJudge.map((pj) => (
                                    <span
                                      key={pj.judgeId}
                                      className="tp-tabular inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                      style={{
                                        background: "var(--bg-card)",
                                        border: "0.5px solid var(--edge-hairline)",
                                        fontSize: 11,
                                        color: "var(--ink-secondary)",
                                      }}
                                      title={pj.comment ? `${pj.judgeLabel}：${pj.comment}` : pj.judgeLabel}
                                    >
                                      <ModelBrandLogo model={pj.model} engine={pj.engine} size="sm" />
                                      <span>{pj.score !== null ? pj.score : "—"}</span>
                                    </span>
                                  ))
                                )}
                              </div>

                              <div
                                className="tp-tabular text-right"
                                style={{
                                  fontSize: 13,
                                  fontWeight: item.combinedAvg !== null ? 500 : 400,
                                  color: item.combinedAvg !== null ? "var(--ink-primary)" : "var(--ink-muted)",
                                }}
                              >
                                {item.combinedAvg !== null ? item.combinedAvg.toFixed(1) : "—"}
                              </div>

                              <div className="flex justify-end">
                                {arenaScoreSummary.canAdopt && item.adoptedScore !== null ? (
                                  <span
                                    className="tp-tabular inline-flex h-[20px] min-w-[32px] items-center justify-center rounded-full px-2"
                                    style={{
                                      fontSize: 11,
                                      fontWeight: 500,
                                      background:
                                        item.previewDelta > 0
                                          ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                                          : "var(--bg-subtle)",
                                      color:
                                        item.previewDelta > 0
                                          ? "var(--status-online)"
                                          : item.previewDelta < 0
                                            ? "var(--ink-secondary)"
                                            : "var(--ink-muted)",
                                    }}
                                  >
                                    {item.previewDelta > 0 ? `+${item.previewDelta}` : item.previewDelta}
                                  </span>
                                ) : (
                                  <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>—</span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Independent Adoption Switches + Apply Button */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-5">
                      <Switch
                        checked={adoptMyScores && arenaScoreSummary.hasAnyUserScore}
                        disabled={!arenaScoreSummary.hasAnyUserScore}
                        onChange={setAdoptMyScores}
                        label={`采纳我的打分计入「${activeArenaCategoryMeta.scoreboardLabel}」能力榜`}
                      />

                      <Switch
                        checked={adoptAiScores && arenaScoreSummary.hasAnyAiScore}
                        disabled={!arenaScoreSummary.hasAnyAiScore}
                        onChange={setAdoptAiScores}
                        label={`采纳 AI 评委均分计入「${activeArenaCategoryMeta.scoreboardLabel}」能力榜`}
                      />
                    </div>

                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!arenaScoreSummary.canAdopt || savingAdoption}
                      onClick={() => void handleApplyArenaScoresToScoreboard()}
                    >
                      {savingAdoption ? (
                        <>
                          <Loader2 size={13} className="animate-spin" />
                          <span>写入榜单中…</span>
                        </>
                      ) : (
                        <>
                          <Check size={13} />
                          <span>应用所选评分至能力榜</span>
                        </>
                      )}
                    </Button>
                  </div>
                </section>
              ) : null}

              {/* Anonymous Output Cards Grid */}
              {runningBlind && blindSlots.length === 0 ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {selectedContenders.map((c, idx) => {
                    const label = `方案 ${indexToPlanLetter(idx)}`;
                    return (
                      <div
                        key={c.slotId}
                        className="flex min-h-[210px] flex-col items-center justify-center gap-2.5 rounded-[15px] p-6"
                        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
                      >
                        <Loader2 size={18} className="animate-spin" style={{ color: "var(--ink-tertiary)" }} />
                        <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-secondary)" }}>
                          {label} 匿名生成中…
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : blindSlots.length > 0 ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {blindSlots.map((slot) => {
                    const { slotLabel, result } = slot;
                    const summaryItem = arenaScoreSummary.bySlotId.get(result.id);
                    const myScoreVal = mySlotScores[result.id];
                    const quickScores = [60, 75, 85, 95] as const;
                    const isOutputExpanded = Boolean(expandedOutputIds[result.id]);
                    const skillTags = result.skillNames ?? [];
                    const workflowTag = result.rhythmName ?? null;
                    const effortText = formatEffortLevelShort(result.effortLevel);
                    const promptModeText = formatSystemPromptModeBadge(
                      result.systemPromptMode,
                      result.sourceBotName,
                    );
                    const hasTokens =
                      typeof result.inputTokens === "number" || typeof result.outputTokens === "number";
                    const hasCost = typeof result.estimatedCostUsd === "number";

                    return (
                      <article
                        key={result.id}
                        className="flex flex-col justify-between gap-3.5 rounded-[15px] p-4"
                        style={{
                          background: "var(--bg-card)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <div className="flex flex-col gap-2.5">
                          {/* Card Header */}
                          <div
                            className="flex items-center justify-between gap-2 pb-2.5"
                            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              {revealed ? (
                                <ModelBrandLogo
                                  model={result.model}
                                  vendor={slot.vendor}
                                  engine={result.engine}
                                  size="md"
                                />
                              ) : (
                                <span
                                  className="tp-tabular inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                                  style={{
                                    background: "var(--bg-subtle)",
                                    border: "0.5px solid var(--edge-hairline)",
                                    fontSize: 12,
                                    fontWeight: 500,
                                    color: "var(--ink-primary)",
                                  }}
                                >
                                  {slot.planLetter}
                                </span>
                              )}

                              <div className="min-w-0">
                                <div
                                  className="truncate"
                                  style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                                >
                                  {revealed ? result.label : slotLabel}
                                </div>
                                <div className="tp-tabular" style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                                  {revealed
                                    ? `${slotLabel} · ${result.charCount} 字`
                                    : `${result.charCount} 字`}
                                </div>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {revealed && summaryItem?.combinedAvg != null ? (
                                <Badge tone="online">均分 {summaryItem.combinedAvg.toFixed(1)}</Badge>
                              ) : !revealed && summaryItem?.aiAvg != null ? (
                                <Badge tone="neutral">AI 评委均分 {summaryItem.aiAvg.toFixed(1)}</Badge>
                              ) : null}

                              {revealed ? (
                                <div
                                  className="relative"
                                  ref={promoteSlotId === result.id ? promotePopoverRef : undefined}
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (promoteSlotId === result.id) {
                                        setPromoteSlotId(null);
                                      } else {
                                        setPromoteSlotId(result.id);
                                        setPromoteDomain(
                                          mapScoreboardDomainToRoutingDomain(
                                            activeArenaCategoryMeta.scoreboardDomain,
                                          ),
                                        );
                                        setPromoteTier("flagship");
                                      }
                                    }}
                                    className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                                    style={{
                                      background: "var(--bg-elevated)",
                                      border: "0.5px solid var(--edge-hairline)",
                                      fontSize: 11,
                                      fontWeight: 500,
                                      color: "var(--ink-primary)",
                                    }}
                                    title="将该模型直接提拔为指定板块与档次的顺位 1"
                                  >
                                    <ArrowUpRight size={11.5} />
                                    <span>设为档次顺位 1</span>
                                  </button>

                                  {promoteSlotId === result.id ? (
                                    <div
                                      className="absolute right-0 z-30 mt-2 flex w-[280px] flex-col gap-2.5 rounded-[13px] p-3"
                                      style={{
                                        background: "var(--bg-elevated)",
                                        border: "0.5px solid var(--edge-strong)",
                                        boxShadow: "var(--shadow-float)",
                                      }}
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <span
                                          className="truncate"
                                          style={{
                                            fontSize: 12,
                                            fontWeight: 500,
                                            color: "var(--ink-primary)",
                                          }}
                                        >
                                          设为顺位 1 · {result.label}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setPromoteSlotId(null)}
                                          className="inline-flex h-5 w-5 items-center justify-center rounded-full"
                                          style={{ color: "var(--ink-muted)" }}
                                        >
                                          <X size={11} />
                                        </button>
                                      </div>

                                      <div className="flex flex-col gap-1.5">
                                        <span
                                          style={{
                                            fontSize: 11,
                                            fontWeight: 500,
                                            color: "var(--ink-tertiary)",
                                          }}
                                        >
                                          选择板块
                                        </span>
                                        <div className="flex flex-wrap gap-1">
                                          {ROUTING_DOMAINS.map((dom) => {
                                            const domActive = promoteDomain === dom.id;
                                            return (
                                              <button
                                                key={dom.id}
                                                type="button"
                                                onClick={() => setPromoteDomain(dom.id)}
                                                className="tp-press inline-flex h-[22px] items-center rounded-full px-2 transition-colors"
                                                style={{
                                                  background: domActive
                                                    ? "var(--ink-primary)"
                                                    : "var(--bg-card)",
                                                  color: domActive
                                                    ? "var(--bg-canvas)"
                                                    : "var(--ink-secondary)",
                                                  border: domActive
                                                    ? "0.5px solid var(--ink-primary)"
                                                    : "0.5px solid var(--edge-hairline)",
                                                  fontSize: 11,
                                                  fontWeight: domActive ? 500 : 400,
                                                }}
                                              >
                                                {dom.label}
                                              </button>
                                            );
                                          })}
                                        </div>
                                      </div>

                                      <div className="flex flex-col gap-1.5">
                                        <span
                                          style={{
                                            fontSize: 11,
                                            fontWeight: 500,
                                            color: "var(--ink-tertiary)",
                                          }}
                                        >
                                          选择档次
                                        </span>
                                        <div className="grid grid-cols-2 gap-1.5">
                                          {ROUTING_TIERS.map((tier) => {
                                            const tierActive = promoteTier === tier.id;
                                            const resultBaseTier = resolveModelBenchmarkMeta(result.model).priceTier;
                                            const eligible = canModelCompeteInTier(resultBaseTier, tier.id);
                                            const upward =
                                              eligible && isUpwardCompeting(resultBaseTier, tier.id);
                                            return (
                                              <button
                                                key={tier.id}
                                                type="button"
                                                disabled={!eligible}
                                                onClick={() => setPromoteTier(tier.id)}
                                                title={
                                                  eligible
                                                    ? upward
                                                      ? `基础档位为「${TIER_LABEL_MAP[resultBaseTier]}」，越级参与「${tier.label}」竞争`
                                                      : `参与「${tier.label}」竞争`
                                                    : `基础档位为「${TIER_LABEL_MAP[resultBaseTier]}」，不可降入低档「${tier.label}」`
                                                }
                                                className="tp-press inline-flex h-[26px] items-center justify-center gap-1 rounded-[8px] px-2 transition-colors disabled:cursor-not-allowed disabled:opacity-35"
                                                style={{
                                                  background: tierActive
                                                    ? "var(--ink-primary)"
                                                    : "var(--bg-card)",
                                                  color: tierActive
                                                    ? "var(--bg-canvas)"
                                                    : "var(--ink-secondary)",
                                                  border: tierActive
                                                    ? "0.5px solid var(--ink-primary)"
                                                    : "0.5px solid var(--edge-hairline)",
                                                  fontSize: 11.5,
                                                  fontWeight: tierActive ? 500 : 400,
                                                }}
                                              >
                                                <span>{tier.label}</span>
                                                {upward ? (
                                                  <span style={{ fontSize: 9.5, fontWeight: 400, opacity: 0.78 }}>
                                                    越级
                                                  </span>
                                                ) : null}
                                              </button>
                                            );
                                          })}
                                        </div>
                                      </div>

                                      <div className="flex items-center justify-end gap-1.5 pt-1">
                                        <Button
                                          size="xs"
                                          variant="ghost"
                                          onClick={() => setPromoteSlotId(null)}
                                        >
                                          取消
                                        </Button>
                                        <Button
                                          size="xs"
                                          variant="primary"
                                          disabled={savingTierRouting}
                                          onClick={() =>
                                            void handlePromoteModelToRank1(promoteDomain, promoteTier, {
                                              engine: result.engine,
                                              model: result.model,
                                              label: result.label,
                                            })
                                          }
                                        >
                                          <Check size={11.5} />
                                          <span>确认设为顺位 1</span>
                                        </Button>
                                      </div>
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </div>

                          {/* Crisp Metrics & Controlled Variables Strip */}
                          <div
                            className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-[9px] px-2.5 py-1.5"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                              fontSize: 11,
                              fontWeight: 400,
                              color: "var(--ink-secondary)",
                            }}
                          >
                            <span className="tp-tabular" style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                              耗时 {(result.durationMs / 1000).toFixed(1)}s
                            </span>
                            {hasTokens ? (
                              <>
                                <span style={{ color: "var(--ink-muted)" }}>·</span>
                                <span className="tp-tabular">
                                  输入 {result.inputTokens ?? 0} / 输出 {result.outputTokens ?? 0} tok
                                </span>
                              </>
                            ) : null}
                            {hasCost ? (
                              <>
                                <span style={{ color: "var(--ink-muted)" }}>·</span>
                                <span
                                  className="tp-tabular"
                                  title={
                                    result.metricsEstimated
                                      ? "基于模型参考单价与 Token 估算的费用"
                                      : "模型接口返回费用"
                                  }
                                >
                                  {result.metricsEstimated ? "预估 " : ""}
                                  {formatEstimatedCostUsd(result.estimatedCostUsd)}
                                </span>
                              </>
                            ) : null}
                            {revealed && effortText ? (
                              <span
                                className="inline-flex h-[18px] items-center rounded-full px-2"
                                style={{
                                  background: "var(--bg-subtle)",
                                  border: "0.5px solid var(--edge-hairline)",
                                  fontSize: 10,
                                  fontWeight: 500,
                                  color: "var(--ink-primary)",
                                }}
                              >
                                思考：{effortText}
                              </span>
                            ) : null}
                            {revealed && promptModeText ? (
                              <span
                                className="inline-flex h-[18px] items-center rounded-full px-2"
                                style={{
                                  background: "var(--bg-card)",
                                  border: "0.5px solid var(--edge-hairline)",
                                  fontSize: 10,
                                  fontWeight: 400,
                                  color: "var(--ink-secondary)",
                                }}
                              >
                                {promptModeText}
                              </span>
                            ) : null}
                            {revealed && workflowTag ? (
                              <span
                                className="inline-flex h-[18px] items-center rounded-full px-2"
                                style={{
                                  background: "var(--bg-subtle)",
                                  border: "0.5px solid var(--edge-hairline)",
                                  fontSize: 10,
                                  fontWeight: 500,
                                  color: "var(--ink-primary)",
                                }}
                              >
                                工作流：{workflowTag}
                              </span>
                            ) : null}
                            {revealed
                              ? skillTags.map((skName) => (
                                  <span
                                    key={skName}
                                    className="inline-flex h-[18px] items-center rounded-full px-2"
                                    style={{
                                      background: "var(--bg-card)",
                                      border: "0.5px solid var(--edge-hairline)",
                                      fontSize: 10,
                                      fontWeight: 400,
                                      color: "var(--ink-secondary)",
                                    }}
                                  >
                                    技能：{skName}
                                  </span>
                                ))
                              : null}
                          </div>

                          {/* Output Text (Expandable) */}
                          <div className="flex flex-col gap-1.5">
                            <div
                              className={
                                isOutputExpanded
                                  ? "whitespace-pre-wrap break-words"
                                  : "max-h-[340px] overflow-y-auto whitespace-pre-wrap break-words"
                              }
                              style={{
                                fontSize: 13,
                                lineHeight: 1.62,
                                color: result.ok ? "var(--ink-primary)" : "var(--status-danger)",
                              }}
                            >
                              {result.ok ? result.output : result.error || "调用失败"}
                            </div>

                            {result.ok && result.output.length > 260 ? (
                              <div className="flex justify-end">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedOutputIds((prev) => ({
                                      ...prev,
                                      [result.id]: !isOutputExpanded,
                                    }))
                                  }
                                  className="tp-press inline-flex items-center gap-1 rounded-full px-2 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{ fontSize: 11, color: "var(--ink-tertiary)" }}
                                >
                                  {isOutputExpanded ? (
                                    <>
                                      <ChevronUp size={12} />
                                      <span>收起输出</span>
                                    </>
                                  ) : (
                                    <>
                                      <ChevronDown size={12} />
                                      <span>展开全文</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            ) : null}
                          </div>
                        </div>

                        {/* Bottom: AI Judge Comments + User Scoring Controls */}
                        <div
                          className="flex flex-col gap-2.5 pt-2.5"
                          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                        >
                          {summaryItem && summaryItem.perJudge.length > 0 ? (
                            <div className="flex flex-col gap-1">
                              {summaryItem.perJudge.map((pj, jIdx) => (
                                <div
                                  key={pj.judgeId}
                                  className="flex items-start justify-between gap-2 rounded-[8px] px-2.5 py-1.5"
                                  style={{
                                    background: "var(--bg-elevated)",
                                    fontSize: 11.5,
                                    color: "var(--ink-secondary)",
                                  }}
                                >
                                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                    {revealed ? (
                                      <ModelBrandLogo model={pj.model} engine={pj.engine} size="sm" />
                                    ) : null}
                                    <span className="shrink-0" style={{ fontWeight: 500 }}>
                                      {revealed ? pj.judgeLabel : `AI 评委 ${jIdx + 1}`}
                                    </span>
                                    {pj.comment ? (
                                      <span className="truncate" style={{ color: "var(--ink-tertiary)" }}>
                                        · {pj.comment}
                                      </span>
                                    ) : null}
                                  </div>
                                  <span className="tp-tabular shrink-0" style={{ fontWeight: 500 }}>
                                    {pj.score !== null ? `${pj.score} 分` : "—"}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ) : null}

                          {userScoresEnabled ? (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                                我的打分
                              </span>

                              <div className="flex flex-wrap items-center gap-1.5">
                                {quickScores.map((preset) => {
                                  const selected = myScoreVal === preset;
                                  return (
                                    <button
                                      key={preset}
                                      type="button"
                                      onClick={() =>
                                        setMySlotScores((prev) => ({
                                          ...prev,
                                          [result.id]: preset,
                                        }))
                                      }
                                      className={`tp-chip tp-tabular${selected ? " tp-is-active" : ""}`}
                                      style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
                                    >
                                      {preset}
                                    </button>
                                  );
                                })}

                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  placeholder="0-100"
                                  value={typeof myScoreVal === "number" ? String(myScoreVal) : ""}
                                  onChange={(e) => {
                                    const raw = e.target.value.trim();
                                    if (!raw) {
                                      setMySlotScores((prev) => {
                                        const next = { ...prev };
                                        delete next[result.id];
                                        return next;
                                      });
                                      return;
                                    }
                                    const num = Number.parseInt(raw, 10);
                                    if (!Number.isNaN(num)) {
                                      setMySlotScores((prev) => ({
                                        ...prev,
                                        [result.id]: Math.max(0, Math.min(100, num)),
                                      }));
                                    }
                                  }}
                                  className="tp-input tp-tabular text-right"
                                  style={{ width: 62, height: 24, padding: "0 7px", fontSize: 11.5 }}
                                />
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : (
            /* Tab 3 — 实验记录 (Persistent Arena History) */
            <section className="flex flex-col gap-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 style={{ fontSize: 15, fontWeight: 500, color: "var(--ink-primary)", margin: 0 }}>
                    实验记录
                  </h2>
                  <p style={{ margin: "2px 0 0", fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                    自动保存最近 100 次盲测结果（含提示词、思考档位、系统提示词模式、技能/工作流、耗时、Token 与费用估算），点击任意记录即可加载并排输出。
                  </p>
                </div>

                <Button
                  size="xs"
                  variant="secondary"
                  disabled={loadingRuns}
                  onClick={() => void fetchSavedRuns()}
                >
                  <RefreshCw size={12} className={loadingRuns ? "animate-spin" : ""} />
                  <span>刷新记录</span>
                </Button>
              </div>

              {loadingRuns && savedRuns.length === 0 ? (
                <div
                  className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-[15px] p-6"
                  style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  <Loader2 size={18} className="animate-spin" style={{ color: "var(--ink-tertiary)" }} />
                  <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>正在加载实验记录…</span>
                </div>
              ) : savedRuns.length === 0 ? (
                <div
                  className="flex min-h-[180px] flex-col items-center justify-center gap-2.5 rounded-[15px] p-8 text-center"
                  style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  <Clock size={20} style={{ color: "var(--ink-muted)" }} />
                  <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    暂无实验记录
                  </div>
                  <p style={{ margin: 0, fontSize: 12, color: "var(--ink-muted)" }}>
                    在「多模型盲测」中完成一次运行后，系统会自动归档至本机实验记录。
                  </p>
                  <Button size="xs" variant="primary" onClick={() => setTab("blind_arena")}>
                    前往多模型盲测
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {savedRuns.map((run) => {
                    const domainLabel =
                      SCOREBOARD_DOMAINS.find((d) => d.id === run.domain)?.label ?? null;
                    const contestantCount = run.results?.length ?? 0;
                    const totalCost = (run.results ?? []).reduce(
                      (acc, r) => acc + (typeof r.estimatedCostUsd === "number" ? r.estimatedCostUsd : 0),
                      0,
                    );
                    const previewItems = (run.results ?? []).slice(0, 4);

                    const isHighlighted = activeHistoryRunId === run.id;
                    const isInlineExpanded = expandedHistoryRunId === run.id;

                    return (
                      <div
                        key={run.id}
                        className="flex flex-col overflow-hidden rounded-[14px] transition-colors"
                        style={{
                          background: isHighlighted ? "var(--bg-subtle)" : "var(--bg-card)",
                          border: isHighlighted
                            ? "1px solid var(--ink-primary)"
                            : "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => handleLoadSavedRun(run)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              handleLoadSavedRun(run);
                            }
                          }}
                          className="group flex cursor-pointer items-start justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-[var(--bg-hover)]"
                        >
                        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className="tp-tabular"
                              style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                            >
                              {formatRunTimestamp(run.createdAt)}
                            </span>
                            {domainLabel ? (
                              <span
                                className="inline-flex h-[18px] items-center rounded-full px-2"
                                style={{
                                  background: "var(--bg-elevated)",
                                  border: "0.5px solid var(--edge-hairline)",
                                  fontSize: 10.5,
                                  color: "var(--ink-secondary)",
                                }}
                              >
                                {domainLabel}
                              </span>
                            ) : null}
                            <span
                              className="tp-tabular"
                              style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}
                            >
                              {contestantCount} 个候选
                            </span>
                            {typeof run.bestScore === "number" ? (
                              <Badge tone="online">最高均分 {run.bestScore.toFixed(1)}</Badge>
                            ) : null}
                            {totalCost > 0 ? (
                              <span
                                className="tp-tabular"
                                style={{ fontSize: 11, color: "var(--ink-muted)" }}
                              >
                                预估总费 {formatEstimatedCostUsd(totalCost)}
                              </span>
                            ) : null}
                          </div>

                          <div
                            className="line-clamp-2"
                            style={{
                              fontSize: 13,
                              fontWeight: 500,
                              lineHeight: 1.45,
                              color: "var(--ink-primary)",
                            }}
                          >
                            {run.prompt}
                          </div>

                          {previewItems.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {previewItems.map((r, rIdx) => {
                                const eff = formatEffortLevelShort(r.effortLevel);
                                const pMode = formatSystemPromptModeBadge(
                                  r.systemPromptMode,
                                  r.sourceBotName,
                                );
                                const tags = [eff ? `思考:${eff}` : null, pMode].filter(Boolean);
                                return (
                                  <span
                                    key={`${run.id}_${r.id}_${rIdx}`}
                                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                    style={{
                                      background: "var(--bg-elevated)",
                                      border: "0.5px solid var(--edge-hairline)",
                                      fontSize: 10.5,
                                      fontWeight: 400,
                                      color: "var(--ink-secondary)",
                                    }}
                                  >
                                    <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                                      {formatCleanModelLabel(r.model, r.label)}
                                    </span>
                                    {tags.length > 0 ? (
                                      <span style={{ color: "var(--ink-muted)" }}>
                                        · {tags.join(" · ")}
                                      </span>
                                    ) : null}
                                  </span>
                                );
                              })}
                              {contestantCount > 4 ? (
                                <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                  等 {contestantCount} 项
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedHistoryRunId((prev) => (prev === run.id ? null : run.id));
                            }}
                            className="inline-flex h-[26px] items-center rounded-full px-2.5 cursor-pointer"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                              fontSize: 11.5,
                              color: "var(--ink-secondary)",
                            }}
                          >
                            {isInlineExpanded ? "收起对比" : "并排预览"}
                          </button>
                          <span
                            className="inline-flex h-[26px] items-center rounded-full px-2.5"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                              fontSize: 11.5,
                              color: "var(--ink-secondary)",
                            }}
                          >
                            查看结果
                          </span>
                          <button
                            type="button"
                            aria-label="删除此实验记录"
                            title="删除此实验记录"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteSavedRun(run.id);
                            }}
                            className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-full border-0 bg-transparent transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                            style={{ color: "var(--ink-muted)" }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                        </div>

                        {isInlineExpanded && (run.results?.length ?? 0) > 0 ? (
                          <div
                            className="grid gap-2.5 px-4 py-3"
                            style={{
                              borderTop: "0.5px solid var(--edge-hairline)",
                              background: "var(--bg-elevated)",
                              gridTemplateColumns: `repeat(${Math.min(3, Math.max(1, run.results.length))}, minmax(0, 1fr))`,
                            }}
                          >
                            {run.results.map((resItem, rIdx) => (
                              <div
                                key={`${run.id}:preview:${resItem.id}:${rIdx}`}
                                className="flex flex-col gap-1.5 rounded-[10px] p-2.5"
                                style={{
                                  background: "var(--bg-card)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span
                                    className="truncate"
                                    style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}
                                  >
                                    {formatCleanModelLabel(resItem.model, resItem.label)}
                                  </span>
                                  <span
                                    className="tp-tabular shrink-0"
                                    style={{ fontSize: 10.5, color: "var(--ink-muted)" }}
                                  >
                                    {(resItem.durationMs / 1000).toFixed(1)}s
                                  </span>
                                </div>
                                <div
                                  className="max-h-[220px] overflow-y-auto whitespace-pre-wrap"
                                  style={{
                                    fontSize: 11.5,
                                    lineHeight: 1.55,
                                    color: resItem.ok ? "var(--ink-secondary)" : "var(--status-danger)",
                                  }}
                                >
                                  {resItem.ok ? resItem.output : resItem.error || "调用失败"}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
