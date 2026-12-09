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
import { Button } from "@3pace/ui";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  GripVertical,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ModelLabCandidateInput, desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { ArenaV2Workspace } from "./modellab/ArenaV2Workspace.tsx";
import { CompetitiveArenaDeck } from "./modellab/CompetitiveArenaDeck.tsx";
import { BrandLogo } from "./studio/BrandLogo.tsx";

type ModelLabTab = "arena" | "rankings" | "history" | "domain_scoreboard" | "tier_routing" | "blind_arena";
type ModelFamilyFilter =
  | "all"
  | "openai"
  | "anthropic"
  | "google"
  | "xai"
  | "deepseek"
  | "moonshot"
  | "alibaba"
  | "zhipu"
  | "minimax"
  | "muse"
  | "step"
  | "hunyuan"
  | "doubao";
type SupportedPlatformBucket = Exclude<ModelFamilyFilter, "all">;

const MODEL_FAMILY_FILTERS: ReadonlyArray<{ id: ModelFamilyFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "openai", label: "ChatGPT" },
  { id: "anthropic", label: "Claude" },
  { id: "google", label: "Gemini" },
  { id: "xai", label: "Grok" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "moonshot", label: "Moonshot (Kimi)" },
  { id: "alibaba", label: "Alibaba (Qwen)" },
  { id: "zhipu", label: "Zhipu (GLM)" },
  { id: "minimax", label: "MiniMax" },
  { id: "muse", label: "Muse" },
  { id: "step", label: "StepFun (阶跃)" },
  { id: "hunyuan", label: "Tencent (混元)" },
  { id: "doubao", label: "ByteDance (豆包)" },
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
  minimax: 3,
  muse: 3,
  step: 3,
  hunyuan: 3,
  doubao: 3,
  antigravity: 2,
  "antigravity-acp": 1,
  openai: 1,
};

function getEnginePriority(engine?: string | null): number {
  if (!engine) return 0;
  return ENGINE_PRIORITY[engine.toLowerCase()] ?? 0;
}

const AA_SCORE_BAR_MAX = 82;

const SCOREBOARD_DOMAINS: ReadonlyArray<{
  id: ScoreboardDomainId;
  label: string;
  hint: string;
}> = [
  { id: "overall", label: "综合排名", hint: "全局通用任务与跨模块复杂推理基准" },
  { id: "frontend", label: "前端", hint: "组件交互、布局还原、样式体系与流式渲染" },
  { id: "backend", label: "后端", hint: "并发事务、接口契约、数据库与服务端架构" },
  { id: "mobile", label: "移动端", hint: "端侧交互、安全区适配、弱网同步与性能表现" },
  { id: "debug", label: "排查调试", hint: "调用链追踪、竞态复现、内存泄漏与根因定位" },
  { id: "docs", label: "文档写作", hint: "技术规格、架构决策记录、研报与结构化表达" },
];

const ROUTING_DOMAINS: ReadonlyArray<{
  id: TierRoutingDomainId;
  label: string;
  focus: string;
}> = [
  {
    id: "default",
    label: "全局默认",
    focus: "全局默认：综合能力与成本均衡，作为通用任务的基准四档顺位链",
  },
  {
    id: "frontend",
    label: "前端",
    focus: "前端：侧重组件交互、CSS 还原与流式渲染",
  },
  {
    id: "backend",
    label: "后端",
    focus: "后端：侧重并发安全、SQLite 事务与接口契约",
  },
  {
    id: "mobile",
    label: "移动端",
    focus: "移动端：侧重 iOS 手势、安全区适配与弱网同步",
  },
  {
    id: "debug",
    label: "排查调试",
    focus: "排查调试：侧重调用链追踪、竞态复现与根因定位",
  },
  {
    id: "docs",
    label: "文档写作",
    focus: "文档写作：侧重技术规格、ADR 决策记录与结构化表达",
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

  if (
    /claude[-_\s.]*fable/.test(m) ||
    /(?:^|[-_\s.])fable(?:$|[-_\s.\d])/.test(m) ||
    /gpt[-_\s.]*6(?:\.?2)?[-_\s.]*astra/.test(m) ||
    /(?:^|[-_\s.])astra(?:$|[-_\s.\d])/.test(m)
  ) {
    return "flagship";
  }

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

  let affinity = 0;
  switch (domainId) {
    case "frontend":
      if (platform === "anthropic") affinity = 5.5 + (isSonnet && tierId !== "flagship" ? 2.2 : 0);
      else if (platform === "google") affinity = 4.5 + (isGeminiPro ? 0.6 : 0);
      else if (platform === "alibaba" || platform === "moonshot") affinity = 2.0;
      else if (platform === "zhipu") affinity = 1.4;
      break;
    case "backend":
      if (platform === "openai") affinity = 6.2;
      else if (platform === "deepseek") affinity = 4.8;
      else if (platform === "alibaba") affinity = 3.2;
      else if (platform === "anthropic" || platform === "xai") affinity = 1.8;
      else if (platform === "zhipu") affinity = 1.2;
      break;
    case "mobile":
      if (platform === "google") affinity = 6.5;
      else if (platform === "anthropic") affinity = 2.4;
      else if (platform === "openai") affinity = 0.5;
      break;
    case "debug":
      if (platform === "openai") affinity = 5.4;
      else if (platform === "anthropic") affinity = 4.2 + (isOpusOrFable ? 2.4 : 0);
      else if (platform === "deepseek") affinity = 4.0;
      else if (platform === "xai") affinity = 2.2;
      else if (platform === "alibaba") affinity = 1.6;
      else if (platform === "google") affinity = 0.5;
      break;
    case "docs":
      if (platform === "anthropic") affinity = 6.8 + (isSonnet && tierId !== "flagship" ? 3.2 : 0);
      else if (platform === "moonshot") affinity = 5.2;
      else if (platform === "zhipu") affinity = 4.0;
      else if (platform === "google") affinity = 3.8 + (isFastValue && tierId !== "flagship" ? 1.5 : 0);
      else if (platform === "deepseek" || platform === "alibaba") affinity = 1.6;
      break;
    default:
      affinity = 0;
  }

  const userDelta =
    matchedEntry && domainPrefs ? lookupModelDelta(domainPrefs, matchedEntry, domainId) : 0;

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
  | "muse"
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
    return { kind: "grok", brandLogoSlug: "grok", vendorLabel: "Grok" };
  }
  if (/(zhipu|\bglm\b|glm[-_\s.]?\d|chatglm|\bz\.ai\b|\bzai\b|bigmodel)/.test(mvHay)) {
    return { kind: "zhipu", brandLogoSlug: "glm", vendorLabel: "Zhipu" };
  }
  if (mvHay.includes("minimax") || mvHay.includes("hailuo")) {
    return { kind: "minimax", brandLogoSlug: "minimax", vendorLabel: vendor?.trim() || "MiniMax" };
  }
  if (mvHay.includes("muse")) {
    return { kind: "muse", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Muse" };
  }
  if (/(stepfun|\bstep[-_\s]?\d|\bstep\b)/.test(mvHay)) {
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
  if (/(bytedance|doubao|\bseed[-_\s]?\d|volc)/.test(mvHay)) {
    return { kind: "bytedance", brandLogoSlug: "bytedance", vendorLabel: vendor?.trim() || "ByteDance" };
  }
  if (/(hunyuan|tencent|\bhy4\b)/.test(mvHay)) {
    return { kind: "tencent", brandLogoSlug: "tencenthy", vendorLabel: vendor?.trim() || "Tencent" };
  }
  if (/(baidu|ernie)/.test(mvHay)) {
    return { kind: "baidu", brandLogoSlug: "baidu", vendorLabel: vendor?.trim() || "Baidu" };
  }
  if (/(inkling|joyai|internlm|baichuan|\byi[-_\s]?\d)/.test(mvHay)) {
    return { kind: "other", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Other" };
  }

  if (/(\banthropic\b|\bclaude\b|claude[-_\s]|fable|opus|sonnet|haiku)/.test(mvHay)) {
    return { kind: "claude", brandLogoSlug: "claude", vendorLabel: "Claude" };
  }
  if (/(\bopenai\b|\bchatgpt\b|\bgpt\b|gpt[-_\s.]?\d|\bo1\b|\bo3\b|\bo4\b|\bcodex\b)/.test(mvHay)) {
    return { kind: "openai", brandLogoSlug: "chatgpt", vendorLabel: "ChatGPT" };
  }
  if (/(\bgemini\b|gemini[-_\s]|antigravity)/.test(mvHay)) {
    return { kind: "gemini", brandLogoSlug: "gemini", vendorLabel: "Gemini" };
  }
  if (/(\bgoogle\b|\bgemma\b|deepmind)/.test(mvHay)) {
    return { kind: "google", brandLogoSlug: "gemini", vendorLabel: "Gemini" };
  }

  const hasExplicitThirdPartyVendor =
    Boolean(vendorText) && !["other", "unknown", "official"].includes(vendorText);
  if (!hasExplicitThirdPartyVendor) {
    if (engineText === "claude") return { kind: "claude", brandLogoSlug: "claude", vendorLabel: "Claude" };
    if (engineText === "gemini" || engineText === "antigravity" || engineText === "antigravity-acp") {
      return { kind: "gemini", brandLogoSlug: "gemini", vendorLabel: "Gemini" };
    }
    if (engineText === "codex" || engineText === "openai") return { kind: "openai", brandLogoSlug: "chatgpt", vendorLabel: "ChatGPT" };
    if (engineText === "grok") return { kind: "grok", brandLogoSlug: "grok", vendorLabel: "Grok" };
    if (engineText === "deepseek") return { kind: "deepseek", brandLogoSlug: "deepseek", vendorLabel: "DeepSeek" };
    if (engineText === "kimi") return { kind: "kimi", brandLogoSlug: "kimi", vendorLabel: "Moonshot" };
    if (engineText === "qwen") return { kind: "qwen", brandLogoSlug: "qwen", vendorLabel: "Alibaba" };
    if (engineText === "glm") return { kind: "zhipu", brandLogoSlug: "glm", vendorLabel: "Zhipu" };
    if (engineText === "minimax") return { kind: "minimax", brandLogoSlug: "minimax", vendorLabel: "MiniMax" };
    if (engineText === "muse") return { kind: "muse", brandLogoSlug: null, vendorLabel: "Muse" };
    if (engineText === "step") return { kind: "stepfun", brandLogoSlug: null, vendorLabel: "StepFun" };
    if (engineText === "hunyuan") return { kind: "tencent", brandLogoSlug: "tencenthy", vendorLabel: "Tencent" };
    if (engineText === "doubao") return { kind: "bytedance", brandLogoSlug: "bytedance", vendorLabel: "ByteDance" };
  }

  return { kind: "other", brandLogoSlug: null, vendorLabel: vendor?.trim() || "Other" };
}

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
  const px = size === "sm" ? 20 : 32;
  const radius = size === "sm" ? 6 : 9;
  const iconPx = size === "sm" ? 12.5 : 17;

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
      <svg width={iconPx} height={iconPx} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="4" y="14" width="4.5" height="6" rx="1.2" fill="#6366F1" />
        <rect x="9.75" y="9.5" width="4.5" height="10.5" rx="1.2" fill="#3B82F6" /* tp-allow-color: Artificial Analysis brand mark */ />
        <rect x="15.5" y="4.5" width="4.5" height="15.5" rx="1.2" fill="#06B6D4" />
      </svg>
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
    case "minimax":
      return "minimax";
    case "muse":
      return "muse";
    case "stepfun":
      return "step";
    case "tencent":
      return "hunyuan";
    case "bytedance":
      return "doubao";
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

  if (
    hasRealCoding &&
    (domain === "frontend" || domain === "backend" || domain === "mobile" || domain === "debug")
  ) {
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
    muse: { frontend: 2, backend: 0, mobile: 1, debug: 0, docs: 2 },
    stepfun: { frontend: 1, backend: 1, mobile: 0, debug: 1, docs: 1 },
    tencent: { frontend: 1, backend: 1, mobile: 1, debug: 0, docs: 1 },
    bytedance: { frontend: 1, backend: 1, mobile: 1, debug: 0, docs: 2 },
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

function formatResponseTimeSec(aaTimeMin?: number | null, aaTtftSec?: number | null): string | null {
  if (typeof aaTimeMin === "number" && Number.isFinite(aaTimeMin) && aaTimeMin > 0) {
    const secs = aaTimeMin * 60;
    if (secs < 100) return `${secs.toFixed(1)}s`;
    return `${aaTimeMin.toFixed(1)}m`;
  }
  if (typeof aaTtftSec === "number" && Number.isFinite(aaTtftSec) && aaTtftSec > 0) {
    return `${aaTtftSec.toFixed(1)}s`;
  }
  return null;
}

function formatAaTtftSec(sec?: number | null): string | null {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return null;
  return `${sec.toFixed(1)}s`;
}

interface SelectableModelOption extends ModelLabCandidateInput {
  family: ModelFamily;
  familyBucket: SupportedPlatformBucket;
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

interface ReadOnlyScoreboardRow {
  entry: ModelBenchmarkEntry;
  baseModelKey: string;
  effortTier: string | null;
  displayLabel: string;
  vendorLabel: string;
  score: number;
  basePriceTier: ModelTierId;
}

const EMPTY_DOMAIN_PREFS: ModelDomainPreferences = {
  customOrder: {},
  scoreDeltas: {},
  updatedAt: 0,
};

const READONLY_LEADERBOARD_GRID = "56px minmax(300px, 2.5fr) minmax(176px, 1.3fr) 116px 96px";

export interface ModelLabViewProps {
  pendingRun?: { runId: string | null; nonce: number } | null;
  onConsumePendingRun?: () => void;
}

export function ModelLabView({ pendingRun, onConsumePendingRun }: ModelLabViewProps = {}) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [tab, setTab] = useState<ModelLabTab>("domain_scoreboard");

  // Tier Priority Routing State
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

  // Engines & AA Benchmark Models
  const [engineStatuses, setEngineStatuses] = useState<EngineAccountStatus[]>([]);
  const [aaModels, setAaModels] = useState<ModelBenchmarkEntry[]>(snapshot.models ?? []);
  const [activeDomain, setActiveDomain] = useState<ScoreboardDomainId>("overall");
  const [syncingAa, setSyncingAa] = useState(false);
  const [aaMeta, setAaMeta] = useState<{ source?: string; updatedAt?: string; hasApiKey?: boolean }>({});

  const domainPrefs: ModelDomainPreferences = snapshot.modelDomainPrefs ?? EMPTY_DOMAIN_PREFS;

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // AA API Key Popover
  const [keyPopoverOpen, setKeyPopoverOpen] = useState(false);
  const [aaApiKeyInput, setAaApiKeyInput] = useState("");
  const [savingAaKey, setSavingAaKey] = useState(false);
  const keyPopoverRef = useRef<HTMLDivElement | null>(null);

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
    if (!pendingRun) return;
    setTab("arena");
    onConsumePendingRun?.();
  }, [pendingRun, onConsumePendingRun]);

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
        showToast("已同步 Artificial Analysis 榜单");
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
    if (!keyPopoverOpen && !tierPickerTierId && !editingSlotThresholdKey) {
      return;
    }
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (keyPopoverOpen && keyPopoverRef.current && !keyPopoverRef.current.contains(target)) {
        setKeyPopoverOpen(false);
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
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setKeyPopoverOpen(false);
        setTierPickerTierId(null);
        setEditingSlotThresholdKey(null);
      }
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [keyPopoverOpen, tierPickerTierId, editingSlotThresholdKey]);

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
    const byCanonicalKey = new Map<string, SelectableModelOption>();
    const byFamilyLabel = new Map<string, string>();

    const findMatchedBench = (modelId: string) => {
      const lower = modelId.trim().toLowerCase();
      const stem = normalizeModelStem(modelId);
      return unifiedScoreboardEntries.find(
        (b) =>
          b.model.trim().toLowerCase() === lower ||
          (Boolean(stem) && normalizeModelStem(b.model || b.displayName) === stem),
      );
    };

    const normalizeModelKey = (modelId: string, familyBucket: SupportedPlatformBucket): string => {
      const stripped = modelId.trim().toLowerCase().replace(/^models\//, "");
      const stem = normalizeModelStem(stripped);
      return `${familyBucket}::${stem || stripped}`;
    };

    const shouldReplace = (incoming: SelectableModelOption, existing: SelectableModelOption): boolean => {
      if (incoming.available !== existing.available) return incoming.available;
      return getEnginePriority(incoming.engine) > getEnginePriority(existing.engine);
    };

    const upsertModel = (candidate: SelectableModelOption) => {
      const rawId = candidate.model.trim().toLowerCase();
      if (!rawId) return;
      const canonicalKey = normalizeModelKey(candidate.model, candidate.familyBucket);
      const labelKey = `${candidate.familyBucket}::${candidate.label.trim().toLowerCase()}`;

      const existingKeyByLabel = byFamilyLabel.get(labelKey);
      const targetKey = existingKeyByLabel ?? canonicalKey;
      const existing = byCanonicalKey.get(targetKey);

      if (!existing) {
        byCanonicalKey.set(canonicalKey, { ...candidate, canonicalKey });
        byFamilyLabel.set(labelKey, canonicalKey);
        return;
      }
      if (shouldReplace(candidate, existing)) {
        byCanonicalKey.set(targetKey, { ...candidate, canonicalKey: targetKey });
        byFamilyLabel.set(labelKey, targetKey);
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
          id: `cand_${familyBucket}_${canonicalId}`,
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
      const key = normalizeModelKey(bench.model, familyBucket);
      if (byCanonicalKey.has(key)) continue;
      const cleanLabel = stripEffortSuffixFromLabel(
        formatCleanModelLabel(bench.model, bench.displayName),
        resolveEntryEffortTier(bench),
      );
      if (byFamilyLabel.has(`${familyBucket}::${cleanLabel.trim().toLowerCase()}`)) continue;
      const pricePer1MUsd = bench.pricePer1MUsd ?? null;
      const priceTier = deriveClientModelPriceTier(bench.model, pricePer1MUsd, bench.priceTier ?? null);
      upsertModel({
        id: `cand_${familyBucket}_${canonicalId}`,
        engine: bench.engine,
        model: bench.model,
        label: cleanLabel,
        accountProfileId: null,
        family: detectModelFamily(bench.model, bench.engine),
        familyBucket,
        available: bench.connected,
        vendor: bench.vendor ?? resolveAiBrandIdentity(bench.model, bench.vendor, bench.engine).vendorLabel,
        canonicalKey: key,
        pricePer1MUsd,
        priceTier,
      });
    }

    if (byCanonicalKey.size === 0 && engineStatuses.length === 0 && unifiedScoreboardEntries.length === 0) {
      for (const fb of FALLBACK_LOCAL_MODELS) {
        const canonicalId = fb.model.trim().toLowerCase();
        const familyBucket = resolveSupportedPlatformBucket(fb.model, fb.vendor, fb.engine);
        if (!familyBucket) continue;
        upsertModel({
          id: `cand_${familyBucket}_${canonicalId}`,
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

    return Array.from(byCanonicalKey.values()).sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [engineStatuses, unifiedScoreboardEntries]);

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

  const visibleFamilyFilters = useMemo(() => {
    if (connectedPlatforms.size === 0) return MODEL_FAMILY_FILTERS;
    return MODEL_FAMILY_FILTERS.filter((f) => f.id === "all" || connectedPlatforms.has(f.id));
  }, [connectedPlatforms]);

  useEffect(() => {
    if (connectedPlatforms.size === 0) return;
    if (tierPickerFamily !== "all" && !connectedPlatforms.has(tierPickerFamily)) {
      setTierPickerFamily("all");
    }
  }, [connectedPlatforms, tierPickerFamily]);

  // Pure read-only leaderboard rows (all bound & unbound models, objective AA domain score)
  const leaderboardRows = useMemo<ReadOnlyScoreboardRow[]>(() => {
    const computed = unifiedScoreboardEntries.map((entry) => {
      const effortTier = resolveEntryEffortTier(entry);
      const baseModelKey = resolveEntryBaseModelKey(entry);
      const rawDisplayLabel = entry.displayName?.trim()
        ? entry.displayName.trim()
        : formatCleanModelLabel(entry.model);
      const displayLabel = stripEffortSuffixFromLabel(rawDisplayLabel, effortTier);
      const brand = resolveAiBrandIdentity(entry.model || displayLabel, entry.vendor, entry.engine);
      const score = computeDomainBaseScore(entry, activeDomain);
      const basePriceTier = deriveClientModelPriceTier(
        entry.model || displayLabel,
        entry.pricePer1MUsd,
        entry.priceTier,
      );

      return {
        entry,
        baseModelKey,
        effortTier,
        displayLabel,
        vendorLabel: brand.vendorLabel,
        score,
        basePriceTier,
      };
    });

    computed.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aaA = a.entry.aaIntelligence ?? -1;
      const aaB = b.entry.aaIntelligence ?? -1;
      if (aaB !== aaA) return aaB - aaA;
      const costA = resolveEffectiveCostUsd(a.entry) ?? Number.POSITIVE_INFINITY;
      const costB = resolveEffectiveCostUsd(b.entry) ?? Number.POSITIVE_INFINITY;
      return costA - costB;
    });

    // Keep highest-scoring entry per base model so every model appears once cleanly
    const seenBase = new Set<string>();
    const dedupedRows: ReadOnlyScoreboardRow[] = [];
    for (const row of computed) {
      if (seenBase.has(row.baseModelKey)) continue;
      seenBase.add(row.baseModelKey);
      dedupedRows.push(row);
    }
    return dedupedRows;
  }, [unifiedScoreboardEntries, activeDomain]);

  const activeDomainMeta = useMemo(
    () => SCOREBOARD_DOMAINS.find((d) => d.id === activeDomain) ?? SCOREBOARD_DOMAINS[0]!,
    [activeDomain],
  );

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

  // Tier Priority Routing handlers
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
      const prevConfig = tierRouting;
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
        if (!res.ok) {
          setTierRouting(prevConfig);
          setFiveHourThresholdDraft(String(prevConfig.defaultThresholds.fiveHourMinPct));
          setSevenDayThresholdDraft(String(prevConfig.defaultThresholds.sevenDayMinPct));
          showToast(res.error || "保存分档路由失败，已恢复原配置");
          return false;
        }
        if (res.config) {
          const synced = normalizeTierRoutingConfig(res.config);
          setTierRouting(synced);
          setFiveHourThresholdDraft(String(synced.defaultThresholds.fiveHourMinPct));
          setSevenDayThresholdDraft(String(synced.defaultThresholds.sevenDayMinPct));
        }
        if (feedback) showToast(feedback);
        return true;
      } finally {
        setSavingTierRouting(false);
      }
    },
    [showToast, tierRouting],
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

  const filteredTierPickerModels = useMemo(() => {
    const q = tierPickerSearch.trim().toLowerCase();
    return selectableModels.filter((m) => {
      if (connectedPlatforms.size > 0 && !connectedPlatforms.has(m.familyBucket)) {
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
  }, [selectableModels, connectedPlatforms, tierPickerTierId, tierPickerSearch, tierPickerFamily]);

  const activeRoutingDomainMeta = useMemo(
    () => ROUTING_DOMAINS.find((d) => d.id === routingDomain) ?? ROUTING_DOMAINS[0]!,
    [routingDomain],
  );

  const activeRoutingDomainHasOverride = useMemo(
    () => hasDomainCustomOverride(tierRouting, routingDomain),
    [tierRouting, routingDomain],
  );

  const latestSource = aaMeta.source ?? unifiedScoreboardEntries[0]?.aaSource ?? "bundled";
  const sourceStatusLabel =
    latestSource === "live"
      ? "实时同步"
      : latestSource === "cached"
        ? "本机缓存"
        : "内置基准";

  const contentMaxWidthClass = "max-w-[1080px]";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Clean Swiss Monochrome Header (No Assistant Badge) */}
      <header className="app-drag-region shrink-0 px-8 pt-7 pb-3" style={{ scrollbarGutter: "stable" }}>
        <div className={`mx-auto flex w-full flex-col ${contentMaxWidthClass}`}>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="tp-title" style={{ fontSize: 22, fontWeight: 500, lineHeight: 1.2 }}>
                模型实验室
              </h1>
              <p className="mt-1.5" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                2D 实时盲评竞技场：同题实操对决、私人 ELO 排位与模型档次路由。
              </p>
            </div>

            {toastMessage ? (
              <div className="app-no-drag flex items-center">
                <span
                  className="inline-flex h-[28px] items-center gap-1.5 rounded-full px-3"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 11.5,
                    fontWeight: 500,
                    color: "var(--status-online)",
                  }}
                >
                  <Check size={12} />
                  <span>{toastMessage}</span>
                </span>
              </div>
            ) : null}
          </div>

          <div
            className="app-no-drag mt-5 flex items-center gap-6"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                ["domain_scoreboard", "机构榜单"],
                ["tier_routing", "档次路由"],
                ["arena", "竞技场"],
                ["history", "历史记录"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setTab(val);
                  if (val === "tier_routing") {
                    void loadEngines();
                    void loadTierRouting();
                  }
                }}
                className={`tp-tab${tab === val ? " tp-is-active" : ""}`}
                style={{ fontWeight: tab === val ? 500 : 400 }}
              >
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      </header>

      <div
        className="w-full flex-1 overflow-y-auto px-8 pb-12"
        style={{ scrollbarGutter: "stable" }}
      >
        <div className={`mx-auto flex w-full flex-col gap-5 pt-4 ${contentMaxWidthClass}`}>
          {tab === "arena" || tab === "history" ? (
            <CompetitiveArenaDeck
              mode={tab}
              models={snapshot.models}
              onSwitchMode={(next) => setTab(next)}
              onToast={(msg) => showToast(msg)}
            />
          ) : tab === "domain_scoreboard" ? (
            /* ============================================================= */
            /* TAB 1: PURE READ-ONLY LEADERBOARD                             */
            /* ============================================================= */
            <section className="flex flex-col gap-3.5">
              {/* Top Strip: Domain Tabs + Quiet Right Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="领域榜单切换">
                  {SCOREBOARD_DOMAINS.map((dom) => {
                    const active = activeDomain === dom.id;
                    return (
                      <button
                        key={dom.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActiveDomain(dom.id)}
                        className={`tp-chip${active ? " tp-is-active" : ""}`}
                        style={{
                          height: 28,
                          fontSize: 12,
                          fontWeight: active ? 500 : 400,
                          padding: "0 12px",
                          display: "inline-flex",
                          alignItems: "center",
                        }}
                      >
                        {dom.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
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
                    <span>{syncingAa ? "同步中…" : "同步榜单"}</span>
                  </Button>
                </div>
              </div>

              {/* Subtle Context + Attribution */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                  {activeDomainMeta.label}：{activeDomainMeta.hint}（共 {leaderboardRows.length} 款模型）
                </span>

                <a
                  href="https://artificialanalysis.ai/leaderboards/models"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:underline"
                  style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                >
                  <span>Data by Artificial Analysis ({sourceStatusLabel})</span>
                  <ArrowUpRight size={11} />
                </a>
              </div>

              {/* Spacious Read-Only Leaderboard Table */}
              <div
                className="overflow-x-auto rounded-[15px]"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div style={{ minWidth: 740 }}>
                  <div
                    className="grid items-center gap-4 px-5 py-3"
                    style={{
                      gridTemplateColumns: READONLY_LEADERBOARD_GRID,
                      borderBottom: "0.5px solid var(--edge-hairline)",
                      fontSize: 11.5,
                      fontWeight: 500,
                      color: "var(--ink-muted)",
                    }}
                  >
                    <div>#排名</div>
                    <div>模型</div>
                    <div>{activeDomain === "overall" ? "AA 综合分" : `AA ${activeDomainMeta.label}分`}</div>
                    <div className="text-right">API 均价</div>
                    <div className="text-right">响应耗时</div>
                  </div>

                  {leaderboardRows.length === 0 ? (
                    <div
                      className="flex flex-col items-center justify-center gap-2 py-14 text-center"
                      style={{ color: "var(--ink-tertiary)", fontSize: 12.5 }}
                    >
                      <span>暂无机构榜单数据，请点击右上角「同步榜单」获取最新基准。</span>
                    </div>
                  ) : (
                    <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                      {leaderboardRows.map((row, idx) => {
                        const { entry, displayLabel, vendorLabel, score, basePriceTier, effortTier } = row;
                        const rankNumber = idx + 1;
                        const apiPriceLabel = formatApiPricePer1M(entry.pricePer1MUsd);
                        const effectiveCost = resolveEffectiveCostUsd(entry);
                        const costLabel = effectiveCost != null ? `$${effectiveCost.toFixed(2)}` : null;
                        const responseTime = formatResponseTimeSec(entry.aaTimeMin, entry.aaTtftSec);
                        const ttftLabel =
                          entry.aaTimeMin != null && entry.aaTimeMin > 0
                            ? formatAaTtftSec(entry.aaTtftSec)
                            : null;
                        const barWidthPct = Math.max(
                          4,
                          Math.min(100, Math.round((score / AA_SCORE_BAR_MAX) * 100)),
                        );

                        const metadataParts = [
                          vendorLabel,
                          entry.contextWindow || null,
                          TIER_LABEL_MAP[basePriceTier],
                          effortTier,
                        ].filter(Boolean);

                        return (
                          <div
                            key={entry.id}
                            className="grid items-center gap-4 px-5 py-3 transition-colors hover:bg-[var(--bg-hover)]"
                            style={{
                              gridTemplateColumns: READONLY_LEADERBOARD_GRID,
                              borderColor: "var(--edge-hairline)",
                            }}
                          >
                            {/* Column 1: #排名 */}
                            <div
                              className="tp-tabular"
                              style={{
                                fontSize: 13,
                                fontWeight: rankNumber <= 3 ? 500 : 400,
                                color: rankNumber === 1 ? "var(--ink-primary)" : "var(--ink-secondary)",
                              }}
                            >
                              #{rankNumber}
                            </div>

                            {/* Column 2: BrandLogo + Full Model Display Name + Subtle Metadata */}
                            <div className="flex min-w-0 items-center gap-3">
                              <ModelBrandLogo
                                model={entry.model || displayLabel}
                                vendor={entry.vendor}
                                engine={entry.engine}
                                size="md"
                              />
                              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <div className="flex items-center gap-2">
                                  <span
                                    style={{
                                      fontSize: 13.5,
                                      fontWeight: 500,
                                      color: "var(--ink-primary)",
                                      lineHeight: 1.3,
                                    }}
                                  >
                                    {displayLabel}
                                  </span>
                                  {entry.connected ? (
                                    <span
                                      className="inline-flex shrink-0 items-center gap-1"
                                      style={{
                                        fontSize: 10.5,
                                        fontWeight: 400,
                                        color: "var(--ink-muted)",
                                      }}
                                    >
                                      <span
                                        className="h-1.5 w-1.5 rounded-full"
                                        style={{ background: "var(--status-online)" }}
                                      />
                                      <span>已连接</span>
                                    </span>
                                  ) : null}
                                </div>
                                <div
                                  className="flex flex-wrap items-center gap-1.5"
                                  style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                                >
                                  <span>{metadataParts.join(" · ")}</span>
                                </div>
                              </div>
                            </div>

                            {/* Column 3: AA 综合/领域分 (Read-only bar + score) */}
                            <div className="flex items-center gap-3">
                              <div
                                className="h-[5px] flex-1 overflow-hidden rounded-full"
                                style={{ background: "var(--bg-subtle)" }}
                              >
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${barWidthPct}%`,
                                    background:
                                      rankNumber === 1 ? "var(--ink-primary)" : "var(--ink-secondary)",
                                  }}
                                />
                              </div>
                              <span
                                className="tp-tabular w-7 text-right"
                                style={{
                                  fontSize: 13,
                                  fontWeight: 500,
                                  color: "var(--ink-primary)",
                                }}
                              >
                                {score}
                              </span>
                            </div>

                            {/* Column 4: API 均价 ($X.XX/M) */}
                            <div
                              className="tp-tabular flex flex-col items-end justify-center leading-tight"
                              style={{
                                fontSize: 12.5,
                                fontWeight: 400,
                                color: apiPriceLabel || costLabel ? "var(--ink-secondary)" : "var(--ink-muted)",
                              }}
                            >
                              {apiPriceLabel ? (
                                <>
                                  <span>{apiPriceLabel}</span>
                                  {costLabel ? (
                                    <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                      {costLabel}/次
                                    </span>
                                  ) : null}
                                </>
                              ) : (
                                <span>{costLabel ?? "—"}</span>
                              )}
                            </div>

                            {/* Column 5: 响应耗时 (XX.Xs) */}
                            <div
                              className="tp-tabular flex flex-col items-end justify-center leading-tight"
                              style={{
                                fontSize: 12.5,
                                fontWeight: 400,
                                color: responseTime ? "var(--ink-secondary)" : "var(--ink-muted)",
                              }}
                            >
                              <span>{responseTime ?? "—"}</span>
                              {ttftLabel ? (
                                <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                  首字 {ttftLabel}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </section>
          ) : tab === "tier_routing" ? (
            /* ============================================================= */
            /* TAB 2: TIER PRIORITY ROUTING                                  */
            /* ============================================================= */
            <section className="flex flex-col gap-4">
              {/* Domain Selector Strip + Focus Subtitle */}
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
                        background: activeRoutingDomainHasOverride ? "var(--bg-subtle)" : "var(--bg-elevated)",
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
                className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-5 py-3.5"
                style={{
                  background: "var(--bg-elevated)",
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
              <div className="flex flex-col gap-4">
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
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <div
                        className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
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
                                          background: famActive ? "var(--ink-primary)" : "var(--bg-elevated)",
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
                                                    background: "var(--bg-elevated)",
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
                                      >
                                        {slotPriceLabel}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-2">
                                  {quotaInfo.hasWindowQuota ? (
                                    <span
                                      className="tp-tabular inline-flex h-[22px] items-center gap-1 rounded-full px-2"
                                      style={{
                                        background: quotaInfo.willFallback
                                          ? "rgba(217, 119, 6, 0.12)"
                                          : "var(--bg-elevated)",
                                        border: "0.5px solid var(--edge-hairline)",
                                        fontSize: 10.5,
                                        fontWeight: quotaInfo.willFallback ? 500 : 400,
                                        color: quotaInfo.willFallback
                                          ? "#B45309"
                                          : "var(--ink-secondary)",
                                      }}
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
                                    >
                                      {quotaInfo.available ? "按量 / 无窗口" : "未连接"}
                                    </span>
                                  )}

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
                                          留空即继承全局默认（5h &lt; {tierRouting.defaultThresholds.fiveHourMinPct}% ·
                                          7d &lt; {tierRouting.defaultThresholds.sevenDayMinPct}%）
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
          ) : (
            /* ============================================================= */
            /* TAB 3: ARENA V2 WORKSPACE                                     */
            /* ============================================================= */
            <ArenaV2Workspace
              engineStatuses={engineStatuses}
              selectableModels={selectableModels}
              skills={snapshot.skills}
              currentUser={{
                name: snapshot.me.name,
                avatarUrl: snapshot.me.avatarUrl,
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
