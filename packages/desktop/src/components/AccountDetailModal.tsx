import type {
  AccountQuotaGuard,
  AccountRiskCheckResult,
  AccountRiskLevel,
  AiEngineId,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
  ModelFamily,
} from "@3pace/shared";
import { BotAvatar, Button } from "@3pace/ui";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi, type EnginesStatusResponse } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { BrandLogo } from "../views/studio/BrandLogo.tsx";
import { openBotProfile } from "../views/contacts/BotProfileModal.tsx";
import { UsageHeatmapCard } from "./UsageHeatmapCard.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export const SUPPORTED_BILLING_CURRENCIES = [
  { code: "USD", symbol: "$", label: "USD $" },
  { code: "CNY", symbol: "¥", label: "CNY ¥" },
  { code: "HKD", symbol: "HK$", label: "HKD HK$" },
  { code: "EUR", symbol: "€", label: "EUR €" },
  { code: "GBP", symbol: "£", label: "GBP £" },
  { code: "JPY", symbol: "¥", label: "JPY ¥" },
  { code: "SGD", symbol: "S$", label: "SGD S$" },
] as const;

export type BillingCurrencyCode = (typeof SUPPORTED_BILLING_CURRENCIES)[number]["code"];

export function normalizeBillingCurrency(raw?: string | null): BillingCurrencyCode {
  const upper = (raw ?? "").trim().toUpperCase();
  const match = SUPPORTED_BILLING_CURRENCIES.find((c) => c.code === upper);
  return match ? match.code : "USD";
}

export function getCurrencySymbol(raw?: string | null): string {
  const code = normalizeBillingCurrency(raw);
  return SUPPORTED_BILLING_CURRENCIES.find((c) => c.code === code)?.symbol ?? "$";
}

async function fetchEnginesStatusForce(): Promise<EnginesStatusResponse | null> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/engines/status?force=1`);
    if (!res.ok) return null;
    const data = (await res.json()) as EnginesStatusResponse | EngineAccountStatus[];
    if (Array.isArray(data)) return { engines: data };
    return {
      engines: Array.isArray(data.engines) ? data.engines : [],
      defaultEngine: data.defaultEngine,
      telegram: data.telegram,
    };
  } catch {
    return null;
  }
}

const ISO_TIMESTAMP_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/;

export function isGeminiFamilyEngine(engine: AiEngineId): boolean {
  return engine === "antigravity" || engine === "antigravity-acp" || engine === "gemini";
}

export function getPlatformName(engine: AiEngineId): string {
  switch (engine) {
    case "codex":
    case "openai":
      return "ChatGPT";
    case "claude":
      return "Claude";
    case "antigravity":
    case "antigravity-acp":
    case "gemini":
      return "Gemini";
    case "grok":
      return "Grok";
    case "deepseek":
      return "DeepSeek";
    case "kimi":
      return "Kimi (Moonshot)";
    case "qwen":
      return "Qwen (通义千问)";
    case "glm":
      return "GLM (智谱)";
    case "minimax":
      return "MiniMax";
    case "muse":
      return "Muse";
    case "step":
      return "阶跃星辰 Step";
    case "hunyuan":
      return "腾讯混元 HY";
    case "doubao":
      return "豆包 Doubao";
    default:
      return String(engine);
  }
}

export function resolveAccountPlanTag(
  engine: EngineAccountStatus,
  account: EngineAccountProfile,
  quota?: EngineQuotaReading | null,
): string | null {
  const explicit = quota?.planLabel?.trim();
  if (explicit) return explicit;
  if (engine.engine === "antigravity" || engine.engine === "antigravity-acp") {
    return "Antigravity";
  }
  if (engine.engine === "openai") {
    return "API";
  }
  if (engine.engine === "claude") {
    if (account.apiKeyConfigured && !engine.cliInstalled) return "API";
    if (engine.cliInstalled) return "Claude Code";
    return null;
  }
  if (engine.engine === "codex") {
    if (account.apiKeyConfigured && !engine.cliInstalled) return "API";
    if (engine.cliInstalled) return "CLI";
    return null;
  }
  if (engine.engine === "gemini") {
    if (account.apiKeyConfigured && !engine.cliInstalled) return "API";
    if (engine.cliInstalled) return "CLI";
    return null;
  }
  if (engine.engine === "grok") {
    if (engine.cliInstalled) return "CLI";
    if (account.apiKeyConfigured || engine.apiKeyConfigured) return "API";
    return null;
  }
  return null;
}

export function getPlatformLogoSlug(engine: AiEngineId): string {
  switch (engine) {
    case "codex":
      return "chatgpt";
    case "claude":
      return "claude";
    case "antigravity":
    case "antigravity-acp":
    case "gemini":
      return "gemini";
    case "openai":
      return "openai";
    case "grok":
      return "grok";
    case "deepseek":
      return "deepseek";
    case "kimi":
      return "kimi";
    case "qwen":
      return "qwen";
    case "glm":
      return "glm";
    case "minimax":
      return "minimax";
    case "muse":
      return "muse";
    case "step":
      return "step";
    case "hunyuan":
      return "hunyuan";
    case "doubao":
      return "doubao";
    default:
      return String(engine);
  }
}

export function getPlatformFamily(engine: AiEngineId): ModelFamily {
  if (engine === "claude") return "claude";
  if (isGeminiFamilyEngine(engine)) return "gemini";
  return "gpt";
}

export function clampQuotaPct(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val)));
}

export type EngineQuotaReadingExtended = EngineQuotaReading & {
  usageNote?: string | null;
  recent7dTokens?: number | null;
};

export function formatCompactChineseTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 100_000_000) return `${(tokens / 100_000_000).toFixed(1)}亿`;
  if (tokens >= 10_000) return `${(tokens / 10_000).toFixed(1)}万`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function formatQuotaUsageSummary(q?: EngineQuotaReading | null): string | null {
  if (!q) return null;
  const ext = q as EngineQuotaReadingExtended;
  const note = ext.usageNote?.trim();
  if (note) return note;
  const recent7d = ext.recent7dTokens;
  if (typeof recent7d === "number" && Number.isFinite(recent7d) && recent7d > 0) {
    const plan = q.planLabel?.trim();
    const tokenText = `近 7 日已用 ${formatCompactChineseTokens(recent7d)}`;
    return plan ? `${plan} · ${tokenText}` : tokenText;
  }
  return null;
}

export function hasLiveQuotaSignal(q?: EngineQuotaReading | null): boolean {
  if (!q) return false;
  if (q.fiveHourAvailable === true || q.sevenDayAvailable === true) return true;
  if (typeof q.fiveHourLeftPct === "number" || typeof q.sevenDayLeftPct === "number") return true;
  if (Array.isArray(q.modelQuotas) && q.modelQuotas.length > 0) return true;
  const ext = q as EngineQuotaReadingExtended;
  if (ext.usageNote?.trim() || (typeof ext.recent7dTokens === "number" && ext.recent7dTokens > 0)) {
    return true;
  }
  if (q.fiveHourAvailable === undefined && q.sevenDayAvailable === undefined) {
    return (q.fiveHourUsedPct ?? 0) > 0 || (q.weeklyUsedPct ?? 0) > 0;
  }
  return false;
}

export function normalizeAccountDisplayName(
  engine: AiEngineId,
  rawName: string | undefined | null,
  isDefault?: boolean,
): string {
  const trimmed = (rawName ?? "").trim();
  const lower = trimmed.toLowerCase();
  const platform = getPlatformName(engine);

  if (!trimmed || trimmed === "默认本机账号") {
    return platform;
  }

  if (engine === "codex") {
    if (
      lower === "codex" ||
      lower === "codex cli" ||
      lower === "chatgpt" ||
      lower === "codex 默认账号" ||
      lower === "codex cli 默认账号" ||
      lower === "chatgpt 默认账号" ||
      (isDefault && (lower.includes("codex") || trimmed.includes("默认")))
    ) {
      return "ChatGPT";
    }
  }

  if (engine === "claude") {
    if (
      lower === "claude" ||
      lower === "claude code" ||
      lower === "claude 默认账号" ||
      lower === "claude code 默认账号" ||
      (isDefault && (lower === "claude code" || trimmed.includes("默认")))
    ) {
      return "Claude";
    }
  }

  if (isGeminiFamilyEngine(engine)) {
    if (
      lower === "gemini" ||
      lower === "gemini cli" ||
      lower === "antigravity" ||
      lower === "antigravity acp" ||
      lower === "antigravity-acp" ||
      lower.includes("gemini 默认") ||
      lower.includes("antigravity 默认") ||
      (isDefault && trimmed.includes("默认"))
    ) {
      return "Gemini";
    }
  }

  if (engine === "openai") {
    if (
      lower === "openai" ||
      lower === "openai api" ||
      lower === "chatgpt" ||
      lower === "openai api 默认账号" ||
      (isDefault && trimmed.includes("默认"))
    ) {
      return "ChatGPT";
    }
  }

  if (engine === "grok") {
    if (
      lower === "grok" ||
      lower === "grok (xai)" ||
      lower === "xai" ||
      (isDefault && trimmed.includes("默认"))
    ) {
      return "Grok";
    }
  }

  if (
    engine === "deepseek" ||
    engine === "kimi" ||
    engine === "qwen" ||
    engine === "glm" ||
    engine === "minimax" ||
    engine === "muse" ||
    engine === "step" ||
    engine === "hunyuan" ||
    engine === "doubao"
  ) {
    if (lower === engine || lower === platform.toLowerCase() || (isDefault && trimmed.includes("默认"))) {
      return platform;
    }
  }

  return trimmed;
}

function formatLocalClockLabel(targetMs: number, nowMs: number): string {
  const target = new Date(targetMs);
  const now = new Date(nowMs);
  const hh = String(target.getHours()).padStart(2, "0");
  const mm = String(target.getMinutes()).padStart(2, "0");

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const dayDiff = Math.round((startOfTarget - startOfToday) / 86_400_000);

  if (dayDiff === 0) return `今天 ${hh}:${mm}`;
  if (dayDiff === 1) return `明天 ${hh}:${mm}`;
  return `${target.getMonth() + 1}月${target.getDate()}日 ${hh}:${mm}`;
}

/**
 * Formats an ISO reset timestamp into a clean Chinese countdown (never returns raw ISO strings).
 * Example with includeClock=true:  "3小时50分后重置 · 今天 06:52"
 * Example with includeClock=false: "3小时50分后重置" / "4天11小时后重置"
 */
export function formatQuotaResetCountdown(
  raw?: string | null,
  opts?: { includeClock?: boolean },
): string | null {
  if (!raw?.trim()) return null;
  const trimmed = raw.trim();

  // Extract ISO timestamp if embedded inside a longer string
  const isoMatch = trimmed.match(ISO_TIMESTAMP_RE);
  const parseTarget = isoMatch ? isoMatch[0] : trimmed;
  const ms = Date.parse(parseTarget);

  if (Number.isNaN(ms)) {
    // Never pass through raw ISO-like tokens
    if (ISO_TIMESTAMP_RE.test(trimmed)) return null;
    return trimmed;
  }

  const nowMs = Date.now();
  const diffMin = Math.round((ms - nowMs) / 60_000);

  let countdown: string;
  if (diffMin <= 1) {
    countdown = "即将重置";
  } else if (diffMin < 60) {
    countdown = `${diffMin}分钟后重置`;
  } else if (diffMin < 24 * 60) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    countdown = m > 0 ? `${h}小时${m}分后重置` : `${h}小时后重置`;
  } else {
    const d = Math.floor(diffMin / (24 * 60));
    const remH = Math.floor((diffMin % (24 * 60)) / 60);
    countdown = remH > 0 ? `${d}天${remH}小时后重置` : `${d}天后重置`;
  }

  if (opts?.includeClock) {
    return `${countdown} · ${formatLocalClockLabel(ms, nowMs)}`;
  }
  return countdown;
}

export function formatUpdatedClock(raw?: string | null): string | null {
  if (!raw?.trim()) return null;
  const ms = Date.parse(raw.trim());
  if (Number.isNaN(ms)) return null;
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 45) return "刚刚更新";
  if (diffSec < 3600) return `${Math.max(1, Math.round(diffSec / 60))} 分钟前更新`;
  return `${formatLocalClockLabel(ms, Date.now())} 更新`;
}

export function resolveUnifiedEngineQuota(
  eng: EngineAccountStatus,
  allEngines: readonly EngineAccountStatus[],
): { quota?: EngineQuotaReading; sharedFromLabel?: string } {
  if (hasLiveQuotaSignal(eng.quota)) {
    return { quota: eng.quota };
  }
  if (isGeminiFamilyEngine(eng.engine)) {
    const donor = allEngines.find(
      (other) =>
        other.engine !== eng.engine &&
        isGeminiFamilyEngine(other.engine) &&
        hasLiveQuotaSignal(other.quota),
    );
    if (donor?.quota) {
      return { quota: donor.quota, sharedFromLabel: getPlatformName(donor.engine) };
    }
  }
  return { quota: eng.quota };
}

function isAccountAuthReady(
  eng: EngineAccountStatus | undefined,
  acc: EngineAccountProfile | undefined,
  isDefault: boolean,
): boolean {
  return Boolean(
    acc?.authenticated ||
      hasLiveQuotaSignal(acc?.quota) ||
      (isDefault && (eng?.available || hasLiveQuotaSignal(eng?.quota))),
  );
}

function buildAccountAuthFingerprint(
  eng: EngineAccountStatus | undefined,
  acc: EngineAccountProfile | undefined,
  isDefault: boolean,
): string {
  const q = acc?.quota ?? (isDefault ? eng?.quota : undefined);
  const modelsSig = (q?.modelQuotas ?? [])
    .map((m) => `${m.name}:${m.leftPct}:${m.resetsAt ?? ""}`)
    .join(",");
  return JSON.stringify([
    Boolean(acc?.authenticated),
    isDefault ? Boolean(eng?.available) : false,
    acc?.label ?? "",
    isDefault ? (eng?.accountName ?? "") : "",
    q?.planLabel ?? "",
    q?.fiveHourResetsAt ?? "",
    q?.sevenDayResetsAt ?? "",
    q?.fiveHourLeftPct ?? null,
    q?.sevenDayLeftPct ?? null,
    q?.fiveHourUsedPct ?? null,
    q?.weeklyUsedPct ?? null,
    modelsSig,
  ]);
}

export interface AccountDetailModalProps {
  open: boolean;
  engine: EngineAccountStatus | null;
  account: EngineAccountProfile | null;
  allEngines?: readonly EngineAccountStatus[];
  onClose: () => void;
  onUpdated?: () => void | Promise<void>;
}

export function AccountDetailModal({
  open,
  engine,
  account,
  allEngines = [],
  onClose,
  onUpdated,
}: AccountDetailModalProps) {
  const { snapshot } = useAppState();

  const [liveEngines, setLiveEngines] = useState<EngineAccountStatus[] | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [busyAction, setBusyAction] = useState<null | "refresh" | "rename" | "login" | "default" | "delete" | "billing" | "guard">(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "neutral" | "error"; text: string } | null>(null);
  const [manualRenewalEdit, setManualRenewalEdit] = useState(false);
  const [pollingLoginStartedAt, setPollingLoginStartedAt] = useState<number | null>(null);
  const [pollingIsRelogin, setPollingIsRelogin] = useState(false);
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;
  const isOpenRef = useRef(open);
  isOpenRef.current = open;
  const targetEngineIdRef = useRef<AiEngineId | null>(engine?.engine ?? null);
  const targetAccountIdRef = useRef<string | null>(account?.id ?? null);
  const targetIsDefaultRef = useRef<boolean>(Boolean(account?.isDefault));
  const loginSessionCounterRef = useRef(0);
  const pollInFlightRef = useRef(false);
  const baselineRef = useRef<{ wasAuthed: boolean; fingerprint: string; sessionId: number } | null>(null);

  // Subscription & billing metadata state
  const [draftRenewalDay, setDraftRenewalDay] = useState<string>("");
  const [draftMonthlyCost, setDraftMonthlyCost] = useState<string>("");
  const [draftCurrency, setDraftCurrency] = useState<BillingCurrencyCode>("USD");
  const [draftBillingCycle, setDraftBillingCycle] = useState<"monthly" | "yearly" | "payg">("monthly");
  const [draftProxyUrl, setDraftProxyUrl] = useState<string>("");

  // Per-account Quota Guard state
  const [draftMaxSingleTurnPct, setDraftMaxSingleTurnPct] = useState<string>("");
  const [draftMaxDailyPct, setDraftMaxDailyPct] = useState<string>("");
  const [draftMaxWeeklyPct, setDraftMaxWeeklyPct] = useState<string>("");
  const [draftMaxSingleTurnTokens, setDraftMaxSingleTurnTokens] = useState<string>("");
  const [draftMaxDailyTokens, setDraftMaxDailyTokens] = useState<string>("");
  const [draftOnLimitAction, setDraftOnLimitAction] = useState<"fallback" | "warn" | "block">("fallback");
  const [riskResult, setRiskResult] = useState<AccountRiskCheckResult | null>(null);
  const [riskLoading, setRiskLoading] = useState(false);
  const [riskExpanded, setRiskExpanded] = useState(false);

  // Reset local modal state when opened or target account changes
  useEffect(() => {
    loginSessionCounterRef.current += 1;
    baselineRef.current = null;
    pollInFlightRef.current = false;
    if (!open) {
      setPollingLoginStartedAt(null);
      setPollingIsRelogin(false);
      return;
    }
    setLiveEngines(null);
    setEditingName(false);
    setConfirmDelete(false);
    setFeedback(null);
    setBusyAction(null);
    setManualRenewalEdit(false);
    setPollingLoginStartedAt(null);
    setPollingIsRelogin(false);
  }, [open, account?.id, engine?.engine]);

  // Capture-phase Escape so closing AccountDetailModal does not also dismiss an underlying SettingsModal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (editingName) {
        setEditingName(false);
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, editingName, onClose]);

  const effectiveAllEngines = liveEngines ?? allEngines;

  const resolvedEngine = useMemo<EngineAccountStatus | null>(() => {
    if (!engine) return null;
    if (!liveEngines) return engine;
    return liveEngines.find((e) => e.engine === engine.engine) ?? engine;
  }, [engine, liveEngines]);

  const resolvedAccount = useMemo<EngineAccountProfile | null>(() => {
    if (!account) return null;
    if (!resolvedEngine) return account;
    const matched = resolvedEngine.accounts?.find((a) => a.id === account.id);
    return matched ?? account;
  }, [account, resolvedEngine]);

  targetEngineIdRef.current = resolvedEngine?.engine ?? null;
  targetAccountIdRef.current = resolvedAccount?.id ?? null;
  targetIsDefaultRef.current = Boolean(resolvedAccount?.isDefault);

  useEffect(() => {
    if (!open || !resolvedAccount) return;
    setDraftRenewalDay(
      typeof resolvedAccount.renewalDay === "number" && Number.isFinite(resolvedAccount.renewalDay)
        ? String(resolvedAccount.renewalDay)
        : "",
    );
    setDraftMonthlyCost(
      typeof resolvedAccount.monthlyCostUsd === "number" && Number.isFinite(resolvedAccount.monthlyCostUsd)
        ? String(resolvedAccount.monthlyCostUsd)
        : "",
    );
    setDraftCurrency(normalizeBillingCurrency(resolvedAccount.currency));
    setDraftBillingCycle(
      resolvedAccount.billingCycle === "yearly" || resolvedAccount.billingCycle === "payg"
        ? resolvedAccount.billingCycle
        : "monthly",
    );
    setDraftProxyUrl(resolvedAccount.proxyUrl ?? "");
    const g = resolvedAccount.quotaGuard;
    setDraftMaxSingleTurnPct(
      typeof g?.maxSingleTurnPct === "number" && Number.isFinite(g.maxSingleTurnPct)
        ? String(g.maxSingleTurnPct)
        : "",
    );
    setDraftMaxDailyPct(
      typeof g?.maxDailyPct === "number" && Number.isFinite(g.maxDailyPct)
        ? String(g.maxDailyPct)
        : "",
    );
    setDraftMaxWeeklyPct(
      typeof g?.maxWeeklyPct === "number" && Number.isFinite(g.maxWeeklyPct)
        ? String(g.maxWeeklyPct)
        : "",
    );
    setDraftMaxSingleTurnTokens(
      typeof g?.maxSingleTurnTokens === "number" && Number.isFinite(g.maxSingleTurnTokens)
        ? String(g.maxSingleTurnTokens)
        : "",
    );
    setDraftMaxDailyTokens(
      typeof g?.maxDailyTokens === "number" && Number.isFinite(g.maxDailyTokens)
        ? String(g.maxDailyTokens)
        : "",
    );
    setDraftOnLimitAction(
      g?.onLimitAction === "warn" || g?.onLimitAction === "block" ? g.onLimitAction : "fallback",
    );
  }, [
    open,
    resolvedAccount?.id,
    resolvedAccount?.renewalDay,
    resolvedAccount?.monthlyCostUsd,
    resolvedAccount?.currency,
    resolvedAccount?.billingCycle,
    resolvedAccount?.proxyUrl,
    resolvedAccount?.quotaGuard,
  ]);

  useEffect(() => {
    if (!open || !resolvedAccount) return;
    let cancelled = false;
    setRiskExpanded(false);
    void desktopApi
      .getAccountsRiskCheck()
      .then((res) => {
        if (cancelled || !res) return;
        const matched = res.results.find((r) => r.accountId === resolvedAccount.id) ?? null;
        setRiskResult(matched);
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [open, resolvedAccount?.id]);

  const handleRunRiskCheck = useCallback(async () => {
    if (!resolvedAccount) return;
    setRiskLoading(true);
    try {
      const res = await desktopApi.runAccountsRiskCheck({ accountId: resolvedAccount.id });
      const matched = res?.results.find((r) => r.accountId === resolvedAccount.id) ?? null;
      if (matched) {
        setRiskResult(matched);
        if (matched.level !== "low") {
          setRiskExpanded(true);
        }
      }
    } finally {
      setRiskLoading(false);
    }
  }, [resolvedAccount?.id]);

  const isActive = useMemo(() => {
    if (!resolvedEngine || !resolvedAccount) return false;
    const list = resolvedEngine.accounts ?? [];
    if (resolvedEngine.activeAccountId) {
      return resolvedAccount.id === resolvedEngine.activeAccountId;
    }
    if (resolvedAccount.active) return true;
    return Boolean(resolvedAccount.isDefault && (!resolvedEngine.activeAccountId || !list.some((a) => a.id === resolvedEngine.activeAccountId)));
  }, [resolvedEngine, resolvedAccount]);

  const effectiveQuota = useMemo<EngineQuotaReading | undefined>(() => {
    if (!resolvedEngine || !resolvedAccount) return undefined;
    if (hasLiveQuotaSignal(resolvedAccount.quota)) return resolvedAccount.quota;
    if (isActive || resolvedAccount.isDefault) {
      const unified = resolveUnifiedEngineQuota(resolvedEngine, effectiveAllEngines);
      if (unified.quota) return unified.quota;
    }
    return resolvedAccount.quota ?? (isActive ? resolvedEngine.quota : undefined);
  }, [resolvedEngine, resolvedAccount, isActive, effectiveAllEngines]);

  const boundBots = useMemo(() => {
    if (!resolvedEngine || !resolvedAccount) return [];
    const targetIsGemini = isGeminiFamilyEngine(resolvedEngine.engine);
    return snapshot.bots
      .filter((bot) => {
        if (bot.isRemoteFriendBot) return false;
        const engineMatches = targetIsGemini
          ? isGeminiFamilyEngine(bot.engine)
          : bot.engine === resolvedEngine.engine;
        if (!engineMatches) return false;
        if (bot.accountProfileId) {
          return bot.accountProfileId === resolvedAccount.id;
        }
        return isActive;
      })
      .map((bot) => ({
        bot,
        explicit: bot.accountProfileId === resolvedAccount.id,
      }));
  }, [snapshot.bots, resolvedEngine, resolvedAccount, isActive]);

  const pollLoginOnce = useCallback(async (manual = false) => {
    if (!isOpenRef.current) return false;
    if (!manual && pollInFlightRef.current) return false;
    const engineId = targetEngineIdRef.current;
    const accountId = targetAccountIdRef.current;
    const isDefault = targetIsDefaultRef.current;
    const baseline = baselineRef.current;
    if (!engineId || !accountId) return false;

    pollInFlightRef.current = true;
    try {
      const fresh = await fetchEnginesStatusForce();
      if (
        !isOpenRef.current ||
        targetEngineIdRef.current !== engineId ||
        targetAccountIdRef.current !== accountId
      ) {
        return false;
      }
      if (baseline && baselineRef.current?.sessionId !== baseline.sessionId) {
        return false;
      }
      if (!fresh?.engines) return false;

      setLiveEngines(fresh.engines);
      const eng = fresh.engines.find((e) => e.engine === engineId);
      const acc = eng?.accounts?.find((a) => a.id === accountId);
      const authed = isAccountAuthReady(eng, acc, isDefault);
      const nextFingerprint = buildAccountAuthFingerprint(eng, acc, isDefault);

      const shouldComplete = baseline?.wasAuthed
        ? manual
          ? authed
          : authed && nextFingerprint !== baseline.fingerprint
        : authed;

      if (shouldComplete) {
        baselineRef.current = null;
        setPollingLoginStartedAt(null);
        setPollingIsRelogin(false);
        setFeedback({ tone: "neutral", text: "终端登录已完成，已同步最新实时额度" });
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        if (onUpdatedRef.current) await onUpdatedRef.current();
        return true;
      }
      if (manual && isOpenRef.current) {
        setFeedback({ tone: "neutral", text: "已重新检测，尚未检测到新的登录状态变化" });
      }
      return false;
    } finally {
      pollInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!open || !pollingLoginStartedAt) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled || !isOpenRef.current) return;
      if (Date.now() - pollingLoginStartedAt > 120_000) {
        baselineRef.current = null;
        setPollingLoginStartedAt(null);
        setPollingIsRelogin(false);
        setFeedback({ tone: "neutral", text: "等待终端登录超时，完成登录后点击「刷新额度」即可同步" });
        return;
      }
      void pollLoginOnce(false);
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, pollingLoginStartedAt, pollLoginOnce]);

  if (!open || !resolvedEngine || !resolvedAccount || typeof document === "undefined") {
    return null;
  }

  const platformName = getPlatformName(resolvedEngine.engine);
  const platformSlug = getPlatformLogoSlug(resolvedEngine.engine);
  const displayName = normalizeAccountDisplayName(
    resolvedEngine.engine,
    resolvedAccount.label || (resolvedAccount.isDefault ? resolvedEngine.accountName : undefined),
    resolvedAccount.isDefault,
  );
  const isConnected = Boolean(
    resolvedAccount.authenticated ||
      resolvedAccount.apiKeyConfigured ||
      (resolvedAccount.isDefault && resolvedEngine.available) ||
      hasLiveQuotaSignal(effectiveQuota),
  );
  const supportsCliLogin =
    resolvedEngine.engine === "codex" ||
    resolvedEngine.engine === "claude" ||
    resolvedEngine.engine === "grok" ||
    isGeminiFamilyEngine(resolvedEngine.engine);

  const fiveHourAvail = Boolean(
    effectiveQuota &&
      (effectiveQuota.fiveHourAvailable === true ||
        (effectiveQuota.fiveHourAvailable !== false &&
          (typeof effectiveQuota.fiveHourLeftPct === "number" || (effectiveQuota.fiveHourUsedPct ?? 0) > 0))),
  );
  const sevenDayAvail = Boolean(
    effectiveQuota &&
      (effectiveQuota.sevenDayAvailable === true ||
        (effectiveQuota.sevenDayAvailable !== false &&
          (typeof effectiveQuota.sevenDayLeftPct === "number" || (effectiveQuota.weeklyUsedPct ?? 0) > 0))),
  );

  const fiveHourLeft = fiveHourAvail && effectiveQuota
    ? clampQuotaPct(
        typeof effectiveQuota.fiveHourLeftPct === "number"
          ? effectiveQuota.fiveHourLeftPct
          : 100 - (effectiveQuota.fiveHourUsedPct ?? 0),
      )
    : null;
  const sevenDayLeft = sevenDayAvail && effectiveQuota
    ? clampQuotaPct(
        typeof effectiveQuota.sevenDayLeftPct === "number"
          ? effectiveQuota.sevenDayLeftPct
          : 100 - (effectiveQuota.weeklyUsedPct ?? 0),
      )
    : null;

  const fiveHourResetText = formatQuotaResetCountdown(effectiveQuota?.fiveHourResetsAt, { includeClock: true });
  const sevenDayResetText = formatQuotaResetCountdown(effectiveQuota?.sevenDayResetsAt, { includeClock: true });

  const modelQuotas = effectiveQuota?.modelQuotas ?? [];
  const filteredModelQuotas = isGeminiFamilyEngine(resolvedEngine.engine)
    ? (() => {
        const gem = modelQuotas.filter((m) => m.name.toLowerCase().includes("gemini"));
        return gem.length > 0 ? gem : modelQuotas;
      })()
    : modelQuotas;

  const turnsToday = effectiveQuota?.turnsToday ?? 0;
  const tokensToday = effectiveQuota?.tokensToday ?? 0;
  const estimatedCostUsd = effectiveQuota?.estimatedCostUsd ?? 0;
  const updatedText = formatUpdatedClock(effectiveQuota?.liveCheckedAt);
  const usageSummary = formatQuotaUsageSummary(effectiveQuota);
  const recent7dTokens = (effectiveQuota as EngineQuotaReadingExtended | undefined)?.recent7dTokens ?? 0;

  const notifyUpdated = async () => {
    window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
    if (onUpdated) {
      await onUpdated();
    }
  };

  const handleRefresh = async () => {
    setBusyAction("refresh");
    setFeedback(null);
    try {
      const res = await fetchEnginesStatusForce();
      if (res?.engines) {
        setLiveEngines(res.engines);
        await notifyUpdated();
        setFeedback({ tone: "neutral", text: "已同步最新实时额度" });
      } else {
        setFeedback({ tone: "error", text: "刷新失败，请检查本机服务连接" });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartRename = () => {
    setDraftName(displayName);
    setEditingName(true);
    setFeedback(null);
  };

  const handleSaveRename = async () => {
    const trimmed = draftName.trim();
    if (!trimmed) {
      setFeedback({ tone: "error", text: "账号名称不能为空" });
      return;
    }
    if (trimmed === displayName) {
      setEditingName(false);
      return;
    }
    setBusyAction("rename");
    setFeedback(null);
    try {
      const res = await desktopApi.renameEngineAccount(resolvedAccount.id, trimmed);
      if (res.ok) {
        if (res.engines) {
          setLiveEngines(res.engines);
        }
        setEditingName(false);
        setFeedback({ tone: "neutral", text: `已重命名为「${trimmed}」` });
        await notifyUpdated();
      } else {
        setFeedback({ tone: "error", text: res.error ?? "重命名账号失败" });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCliLogin = async () => {
    const isDefault = Boolean(resolvedAccount.isDefault);
    const wasAuthed = isAccountAuthReady(resolvedEngine, resolvedAccount, isDefault);
    const fingerprint = buildAccountAuthFingerprint(resolvedEngine, resolvedAccount, isDefault);
    const sessionId = loginSessionCounterRef.current + 1;
    loginSessionCounterRef.current = sessionId;

    setBusyAction("login");
    setFeedback(null);
    try {
      const res = await desktopApi.launchEngineAccountLogin(resolvedAccount.id);
      if (!isOpenRef.current || loginSessionCounterRef.current !== sessionId) return;
      if (res.ok) {
        baselineRef.current = { wasAuthed, fingerprint, sessionId };
        setPollingIsRelogin(wasAuthed);
        setPollingLoginStartedAt(Date.now());
        setFeedback({
          tone: "neutral",
          text: wasAuthed
            ? `已为「${displayName}」唤起 macOS 终端重新登录，完成后将自动同步或点击「重新检测额度」`
            : res.message ?? `已为「${displayName}」唤起 macOS 终端，正在等待终端登录完成…`,
        });
      } else {
        setFeedback({ tone: "error", text: res.error ?? "启动终端登录失败" });
      }
    } finally {
      if (isOpenRef.current) {
        setBusyAction(null);
      }
    }
  };

  const handleSetDefault = async () => {
    setBusyAction("default");
    setFeedback(null);
    try {
      const ok = await desktopApi.setActiveEngineAccount(resolvedEngine.engine, resolvedAccount.id);
      if (ok) {
        const fresh = await desktopApi.fetchEnginesStatus();
        if (fresh?.engines) setLiveEngines(fresh.engines);
        await notifyUpdated();
        setFeedback({ tone: "neutral", text: `已将「${displayName}」设为默认账号` });
      } else {
        setFeedback({ tone: "error", text: "切换默认账号失败，请确认本机服务正常" });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async () => {
    if (resolvedAccount.isDefault) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusyAction("delete");
    setFeedback(null);
    try {
      const ok = await desktopApi.deleteEngineAccount(resolvedAccount.id);
      if (ok) {
        await notifyUpdated();
        onClose();
      } else {
        setFeedback({ tone: "error", text: "删除账号失败" });
        setConfirmDelete(false);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveBilling = async () => {
    const preserveAutoRenewal = resolvedAccount.renewalDaySource === "auto" && !manualRenewalEdit;
    let parsedDay: number | null = null;
    if (!preserveAutoRenewal) {
      const trimmedDay = draftRenewalDay.trim();
      if (trimmedDay) {
        const n = Math.floor(Number(trimmedDay));
        if (!Number.isFinite(n) || n < 1 || n > 31) {
          setFeedback({ tone: "error", text: "续费日请输入 1 至 31 之间的整数" });
          return;
        }
        parsedDay = n;
      }
    }

    const trimmedCost = draftMonthlyCost.trim();
    let parsedCost: number | null = null;
    if (trimmedCost) {
      const n = Number(trimmedCost);
      if (!Number.isFinite(n) || n < 0) {
        setFeedback({ tone: "error", text: "预计月费请输入有效的非负金额" });
        return;
      }
      parsedCost = Number(n.toFixed(2));
    }

    setBusyAction("billing");
    setFeedback(null);
    try {
      const trimmedProxy = draftProxyUrl.trim();
      const payload = {
        engine: resolvedEngine.engine,
        monthlyCostUsd: parsedCost,
        currency: draftCurrency,
        billingCycle: draftBillingCycle,
        proxyUrl: trimmedProxy || null,
        ...(!preserveAutoRenewal ? { renewalDay: parsedDay } : {}),
      } as Parameters<typeof desktopApi.updateEngineAccount>[1];
      const res = await desktopApi.updateEngineAccount(resolvedAccount.id, payload);
      if (res.ok) {
        setManualRenewalEdit(false);
        const fresh = await desktopApi.fetchEnginesStatus();
        if (fresh?.engines) setLiveEngines(fresh.engines);
        await notifyUpdated();
        setFeedback({ tone: "neutral", text: "已保存订阅与账单设置" });
      } else {
        setFeedback({ tone: "error", text: res.error ?? "保存账单设置失败" });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const isSubscriptionAccount =
    (resolvedEngine.engine === "codex" ||
      resolvedEngine.engine === "claude" ||
      resolvedEngine.engine === "gemini" ||
      resolvedEngine.engine === "antigravity" ||
      resolvedEngine.engine === "antigravity-acp" ||
      resolvedEngine.engine === "grok") &&
    draftBillingCycle !== "payg";

  const handleSaveQuotaGuard = async (clearAll = false) => {
    let quotaGuard: AccountQuotaGuard | null = null;
    if (!clearAll) {
      if (isSubscriptionAccount) {
        let maxSingleTurnPct: number | null = null;
        if (draftMaxSingleTurnPct.trim()) {
          const n = Number(draftMaxSingleTurnPct.trim());
          if (!Number.isFinite(n) || n <= 0 || n > 100) {
            setFeedback({ tone: "error", text: "单次任务最高消耗占比请输入 1 至 100 之间的数字" });
            return;
          }
          maxSingleTurnPct = Math.round(n * 10) / 10;
        }
        let maxDailyPct: number | null = null;
        if (draftMaxDailyPct.trim()) {
          const n = Number(draftMaxDailyPct.trim());
          if (!Number.isFinite(n) || n <= 0 || n > 100) {
            setFeedback({ tone: "error", text: "5h / 单日窗口上限请输入 1 至 100 之间的数字" });
            return;
          }
          maxDailyPct = Math.round(n * 10) / 10;
        }
        let maxWeeklyPct: number | null = null;
        if (draftMaxWeeklyPct.trim()) {
          const n = Number(draftMaxWeeklyPct.trim());
          if (!Number.isFinite(n) || n <= 0 || n > 100) {
            setFeedback({ tone: "error", text: "7 天周窗口上限请输入 1 至 100 之间的数字" });
            return;
          }
          maxWeeklyPct = Math.round(n * 10) / 10;
        }
        if (maxSingleTurnPct !== null || maxDailyPct !== null || maxWeeklyPct !== null) {
          quotaGuard = {
            maxSingleTurnPct,
            maxDailyPct,
            maxWeeklyPct,
            maxSingleTurnTokens: null,
            maxDailyTokens: null,
            onLimitAction: draftOnLimitAction,
          };
        }
      } else {
        let maxSingleTurnTokens: number | null = null;
        if (draftMaxSingleTurnTokens.trim()) {
          const n = Math.floor(Number(draftMaxSingleTurnTokens.trim()));
          if (!Number.isFinite(n) || n <= 0) {
            setFeedback({ tone: "error", text: "单次输出/总 Token 上限请输入大于 0 的整数" });
            return;
          }
          maxSingleTurnTokens = n;
        }
        let maxDailyTokens: number | null = null;
        if (draftMaxDailyTokens.trim()) {
          const n = Math.floor(Number(draftMaxDailyTokens.trim()));
          if (!Number.isFinite(n) || n <= 0) {
            setFeedback({ tone: "error", text: "单日 Token 上限请输入大于 0 的整数" });
            return;
          }
          maxDailyTokens = n;
        }
        if (maxSingleTurnTokens !== null || maxDailyTokens !== null) {
          quotaGuard = {
            maxSingleTurnPct: null,
            maxDailyPct: null,
            maxWeeklyPct: null,
            maxSingleTurnTokens,
            maxDailyTokens,
            onLimitAction: draftOnLimitAction,
          };
        }
      }
    }

    setBusyAction("guard");
    setFeedback(null);
    try {
      const res = await desktopApi.updateEngineAccount(resolvedAccount.id, {
        engine: resolvedEngine.engine,
        quotaGuard,
      });
      if (res.ok) {
        if (clearAll) {
          setDraftMaxSingleTurnPct("");
          setDraftMaxDailyPct("");
          setDraftMaxWeeklyPct("");
          setDraftMaxSingleTurnTokens("");
          setDraftMaxDailyTokens("");
        }
        const fresh = await desktopApi.fetchEnginesStatus();
        if (fresh?.engines) setLiveEngines(fresh.engines);
        await notifyUpdated();
        setFeedback({
          tone: "neutral",
          text: quotaGuard ? "已保存额度保护策略" : "已清除额度保护上限",
        });
      } else {
        setFeedback({ tone: "error", text: res.error ?? "保存额度保护设置失败" });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const isBusy = busyAction !== null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${displayName} 账号详情`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="tp-modal-backdrop"
      style={{ zIndex: 9600 }}
    >
      <div className="tp-modal-panel w-full max-w-[560px]">
        {/* Header */}
        <div
          className="flex items-start justify-between gap-3 px-6 pt-5 pb-4"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <BrandLogo slug={platformSlug} name={platformName} size={40} iconSize={21} />

            <div className="min-w-0 flex-1">
              {editingName ? (
                <div className="flex items-center gap-1.5">
                  <input
                    autoFocus
                    type="text"
                    value={draftName}
                    disabled={isBusy}
                    onChange={(e) => setDraftName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleSaveRename();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setEditingName(false);
                      }
                    }}
                    placeholder="输入账号名称"
                    className="tp-input min-w-0 flex-1"
                    style={{
                      height: 28,
                      fontSize: 13.5,
                      padding: "0 9px",
                      background: "var(--bg-subtle)",
                    }}
                  />
                  <button
                    type="button"
                    aria-label="保存账号名称"
                    title="保存"
                    disabled={isBusy || !draftName.trim()}
                    onClick={() => void handleSaveRename()}
                    className="tp-icon-btn tp-icon-btn-sm"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    <Check size={13.5} />
                  </button>
                  <button
                    type="button"
                    aria-label="取消重命名"
                    title="取消"
                    disabled={isBusy}
                    onClick={() => setEditingName(false)}
                    className="tp-icon-btn tp-icon-btn-sm"
                  >
                    <X size={13.5} />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <h3
                    className="m-0 truncate font-medium"
                    style={{ fontSize: 15.5, fontWeight: 500, color: "var(--ink-primary)" }}
                  >
                    {displayName}
                  </h3>
                  <button
                    type="button"
                    aria-label="重命名账号"
                    title="编辑账号名称"
                    onClick={handleStartRename}
                    className="tp-icon-btn tp-icon-btn-sm shrink-0"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    <Pencil size={12} />
                  </button>
                </div>
              )}

              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>{platformName}</span>
                {resolvedAccount.email?.trim() ? (
                  <>
                    <span style={{ color: "var(--ink-muted)", fontSize: 11 }}>·</span>
                    <span
                      className="max-w-[240px] truncate"
                      title={resolvedAccount.email.trim()}
                      style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}
                    >
                      {resolvedAccount.email.trim()}
                    </span>
                  </>
                ) : null}
                <span style={{ color: "var(--ink-muted)", fontSize: 11 }}>·</span>
                <span
                  className="inline-flex items-center gap-1 font-medium"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 500,
                    color: isConnected ? "var(--status-online)" : "var(--ink-tertiary)",
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ background: isConnected ? "var(--status-online)" : "var(--ink-muted)" }}
                  />
                  {isConnected ? "已连接" : "待登录"}
                </span>
                {isActive ? (
                  <>
                    <span style={{ color: "var(--ink-muted)", fontSize: 11 }}>·</span>
                    <span style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>当前默认</span>
                  </>
                ) : null}
                {(() => {
                  const planTag = resolveAccountPlanTag(resolvedEngine, resolvedAccount, effectiveQuota);
                  return planTag ? (
                    <>
                      <span style={{ color: "var(--ink-muted)", fontSize: 11 }}>·</span>
                      <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>{planTag}</span>
                    </>
                  ) : null;
                })()}
              </div>
            </div>
          </div>

          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="tp-icon-btn tp-icon-btn-sm shrink-0"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-1 flex-col divide-y overflow-y-auto px-6" style={{ borderColor: "var(--edge-hairline)" }}>
          {/* Live Quota Section — De-grayed clean white layout */}
          <section className="flex flex-col gap-3 py-5" style={{ borderColor: "var(--edge-hairline)" }}>
            <div className="flex items-center justify-between">
              <span className="font-medium" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                实时额度
              </span>
              {updatedText ? (
                <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                  {updatedText}
                </span>
              ) : null}
            </div>

            <div className="flex flex-col gap-3.5">
              {fiveHourLeft !== null || sevenDayLeft !== null ? (
                <div className="flex flex-col gap-3.5">
                  {fiveHourLeft !== null ? (
                    <div className="flex flex-col gap-1.5">
                      <div className="tp-tabular flex items-baseline justify-between gap-2">
                        <span className="font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                          5 小时窗口
                        </span>
                        <span
                          className="font-medium"
                          style={{
                            fontSize: 12.5,
                            fontWeight: 500,
                            color: fiveHourLeft <= 20 ? "var(--status-warning)" : "var(--ink-primary)",
                          }}
                        >
                          剩余 {fiveHourLeft}%
                        </span>
                      </div>
                      <div
                        className="h-[5px] w-full overflow-hidden rounded-full"
                        style={{ background: "var(--bg-subtle)" }}
                      >
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${fiveHourLeft}%`,
                            background: fiveHourLeft <= 20 ? "var(--status-warning)" : "var(--ink-primary)",
                          }}
                        />
                      </div>
                      {fiveHourResetText ? (
                        <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                          {fiveHourResetText}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {sevenDayLeft !== null ? (
                    <div className="flex flex-col gap-1.5">
                      <div className="tp-tabular flex items-baseline justify-between gap-2">
                        <span className="font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                          7 天窗口
                        </span>
                        <span
                          className="font-medium"
                          style={{
                            fontSize: 12.5,
                            fontWeight: 500,
                            color: sevenDayLeft <= 20 ? "var(--status-warning)" : "var(--ink-secondary)",
                          }}
                        >
                          剩余 {sevenDayLeft}%
                        </span>
                      </div>
                      <div
                        className="h-[5px] w-full overflow-hidden rounded-full"
                        style={{ background: "var(--bg-subtle)" }}
                      >
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${sevenDayLeft}%`,
                            background: sevenDayLeft <= 20 ? "var(--status-warning)" : "var(--ink-secondary)",
                          }}
                        />
                      </div>
                      {sevenDayResetText ? (
                        <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                          {sevenDayResetText}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : filteredModelQuotas.length > 0 ? (
                <div className="flex flex-col gap-3">
                  {filteredModelQuotas.slice(0, 4).map((mq) => {
                    const left = clampQuotaPct(mq.leftPct);
                    const resetHint = formatQuotaResetCountdown(mq.resetsAt, { includeClock: true });
                    return (
                      <div key={mq.name} className="flex flex-col gap-1.5">
                        <div className="tp-tabular flex items-baseline justify-between gap-2">
                          <span className="truncate font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                            {mq.name}
                          </span>
                          <span
                            className="shrink-0 font-medium"
                            style={{
                              fontSize: 12.5,
                              fontWeight: 500,
                              color: left <= 20 ? "var(--status-warning)" : "var(--ink-primary)",
                            }}
                          >
                            剩余 {left}%
                          </span>
                        </div>
                        <div
                          className="h-[5px] w-full overflow-hidden rounded-full"
                          style={{ background: "var(--bg-subtle)" }}
                        >
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${left}%`,
                              background: left <= 20 ? "var(--status-warning)" : "var(--ink-primary)",
                            }}
                          />
                        </div>
                        {resetHint ? (
                          <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                            {resetHint}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : usageSummary ? (
                <div className="flex flex-col gap-1.5">
                  <div className="tp-tabular flex items-baseline justify-between gap-2">
                    <span className="font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      近 7 日用量
                    </span>
                    <span className="font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {usageSummary}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)", lineHeight: 1.45 }}>
                    基于近 7 日实际调用统计，点击「刷新额度」可重新同步。
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 12.5, color: "var(--ink-tertiary)", lineHeight: 1.5 }}>
                  {isConnected
                    ? "当前账号按调用计费或无固定时间窗口限额，点击「刷新额度」可重新检测。"
                    : "尚未完成授权登录，点击下方「终端登录」即可同步实时额度。"}
                </div>
              )}

              {/* Today's Turns & Estimated Cost */}
              <div
                className="tp-tabular flex flex-wrap items-center justify-between gap-3 pt-3"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex items-center gap-4">
                  <div className="flex items-baseline gap-1.5">
                    <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>今日调用</span>
                    <span className="font-mono-code font-medium" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {turnsToday} 轮
                    </span>
                  </div>
                  {tokensToday > 0 ? (
                    <div className="flex items-baseline gap-1.5">
                      <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>Token</span>
                      <span className="font-mono-code font-medium" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                        {tokensToday >= 1000 ? `${(tokensToday / 1000).toFixed(1)}k` : tokensToday}
                      </span>
                    </div>
                  ) : recent7dTokens > 0 ? (
                    <div className="flex items-baseline gap-1.5">
                      <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>近 7 日 Token</span>
                      <span className="font-mono-code font-medium" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                        {formatCompactChineseTokens(recent7dTokens)}
                      </span>
                    </div>
                  ) : null}
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>预估费用</span>
                  <span className="font-mono-code font-medium" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                    ${estimatedCostUsd.toFixed(2)}
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* 6-Dimension Ban Risk & Environment Health Check */}
          <section className="flex flex-col gap-2.5 py-4" style={{ borderColor: "var(--edge-hairline)" }}>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => (riskResult ? setRiskExpanded((v) => !v) : void handleRunRiskCheck())}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left outline-none"
              >
                {(() => {
                  const lvl: AccountRiskLevel | null = riskResult?.level ?? null;
                  const dotColor =
                    lvl === "high"
                      ? "var(--status-danger)"
                      : lvl === "medium"
                        ? "var(--status-warning)"
                        : lvl === "low"
                          ? "var(--status-online)"
                          : "var(--ink-muted)";
                  const labelText =
                    lvl === "high"
                      ? "封号风险偏高"
                      : lvl === "medium"
                        ? "存在中等风险"
                        : lvl === "low"
                          ? "环境健康 · 低风险"
                          : "封号环境检测";
                  return (
                    <>
                      {lvl === "high" ? (
                        <ShieldAlert size={14} className="shrink-0" style={{ color: dotColor }} />
                      ) : lvl === "low" ? (
                        <ShieldCheck size={14} className="shrink-0" style={{ color: dotColor }} />
                      ) : (
                        <Shield size={14} className="shrink-0" style={{ color: dotColor }} />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                            {labelText}
                          </span>
                          {riskResult ? (
                            <span
                              className="tp-tabular shrink-0"
                              style={{ fontSize: 11, fontWeight: 500, color: dotColor }}
                            >
                              {riskResult.score}/100
                            </span>
                          ) : null}
                        </div>
                        <div className="truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                          {riskResult
                            ? riskResult.headline
                            : "检测出口 IP、漂移、多号隔离、通道合规、额度薅满与连轴转特征"}
                        </div>
                      </div>
                      {riskResult ? (
                        riskExpanded ? (
                          <ChevronUp size={14} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
                        ) : (
                          <ChevronDown size={14} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
                        )
                      ) : null}
                    </>
                  );
                })()}
              </button>

              <Button
                size="xs"
                variant="secondary"
                disabled={riskLoading}
                onClick={() => void handleRunRiskCheck()}
              >
                {riskLoading ? <Loader2 size={11.5} className="animate-spin" /> : <RefreshCw size={11.5} />}
                {riskLoading ? "检测中" : riskResult ? "重测" : "立即检测"}
              </Button>
            </div>

            {riskResult && riskExpanded ? (
              <div
                className="mt-1 flex flex-col divide-y rounded-[10px] px-3"
                style={{
                  border: "0.5px solid var(--edge-hairline)",
                  borderColor: "var(--edge-hairline)",
                }}
              >
                {riskResult.factors.map((f) => {
                  const dotColor =
                    f.level === "high"
                      ? "var(--status-danger)"
                      : f.level === "medium"
                        ? "var(--status-warning)"
                        : "var(--status-online)";
                  return (
                    <div
                      key={f.id}
                      className="flex flex-col gap-0.5 py-2.5"
                      style={{ borderColor: "var(--edge-hairline)" }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-medium" style={{ fontSize: 12, color: "var(--ink-primary)" }}>
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dotColor }} />
                          <span>{f.label}</span>
                        </span>
                        <span className="truncate text-right" style={{ fontSize: 11.5, color: f.level === "low" ? "var(--ink-tertiary)" : dotColor }}>
                          {f.summary}
                        </span>
                      </div>
                      {f.detail ? (
                        <div style={{ fontSize: 11, color: "var(--ink-muted)", lineHeight: 1.45, paddingLeft: 12 }}>
                          {f.detail}
                        </div>
                      ) : null}
                      {f.recommendation ? (
                        <div style={{ fontSize: 11, color: "var(--ink-secondary)", lineHeight: 1.45, paddingLeft: 12 }}>
                          建议：{f.recommendation}
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {riskResult.suggestedQuotaGuard && isSubscriptionAccount ? (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <span style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                      {riskResult.suggestedQuotaGuard.reason}
                    </span>
                    <Button
                      size="xs"
                      variant="primary"
                      disabled={isBusy}
                      onClick={() => {
                        const sg = riskResult.suggestedQuotaGuard;
                        if (!sg) return;
                        if (typeof sg.maxDailyPct === "number") setDraftMaxDailyPct(String(sg.maxDailyPct));
                        if (typeof sg.maxWeeklyPct === "number") setDraftMaxWeeklyPct(String(sg.maxWeeklyPct));
                        if (sg.onLimitAction) setDraftOnLimitAction(sg.onLimitAction);
                        setFeedback({ tone: "neutral", text: "已填入建议保护上限（5h 75% / 7天 85%），点击下方「保存保护」生效" });
                      }}
                    >
                      一键填入建议保护
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          {/* Subscription & Billing Metadata Editor — De-grayed */}
          <section className="flex flex-col gap-3 py-5" style={{ borderColor: "var(--edge-hairline)" }}>
            <div className="flex items-center justify-between">
              <span className="font-medium" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                订阅与账单
              </span>
              <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                用于续费提醒与月度预算统计
              </span>
            </div>

            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <span className="flex items-center justify-between gap-1.5" style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    <span>续费日</span>
                    {resolvedAccount.renewalDaySource === "auto" && typeof resolvedAccount.renewalDay === "number" && !manualRenewalEdit ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setManualRenewalEdit(true)}
                        className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
                        style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}
                      >
                        手动校准
                      </button>
                    ) : manualRenewalEdit ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setManualRenewalEdit(false);
                          setDraftRenewalDay(
                            typeof resolvedAccount.renewalDay === "number" && Number.isFinite(resolvedAccount.renewalDay)
                              ? String(resolvedAccount.renewalDay)
                              : "",
                          );
                        }}
                        className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
                        style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}
                      >
                        收起
                      </button>
                    ) : null}
                  </span>

                  {resolvedAccount.renewalDaySource === "auto" && typeof resolvedAccount.renewalDay === "number" && !manualRenewalEdit ? (
                    <div
                      className="tp-tabular flex h-[32px] items-center justify-between rounded-[8px] px-2.5"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                        fontSize: 12,
                        color: "var(--ink-primary)",
                      }}
                    >
                      <span>每月 {resolvedAccount.renewalDay} 日续订 · 自动读取</span>
                    </div>
                  ) : (
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={draftRenewalDay}
                      disabled={isBusy}
                      onChange={(e) => setDraftRenewalDay(e.target.value)}
                      placeholder="每月 1–31 日（留空不设）"
                      className="tp-input tp-tabular"
                      style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
                    />
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    预计月费
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="计费货币"
                      value={draftCurrency}
                      disabled={isBusy}
                      onChange={(e) => setDraftCurrency(normalizeBillingCurrency(e.target.value))}
                      className="tp-input shrink-0 cursor-pointer"
                      style={{
                        height: 32,
                        width: 96,
                        padding: "0 8px",
                        fontSize: 11.5,
                        background: "var(--bg-elevated)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      {SUPPORTED_BILLING_CURRENCIES.map((cur) => (
                        <option key={cur.code} value={cur.code}>
                          {cur.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={draftMonthlyCost}
                      disabled={isBusy}
                      onChange={(e) => setDraftMonthlyCost(e.target.value)}
                      placeholder={
                        draftCurrency === "CNY" || draftCurrency === "HKD"
                          ? "如 100"
                          : draftCurrency === "JPY"
                            ? "如 3000"
                            : "如 20"
                      }
                      className="tp-input tp-tabular min-w-0 flex-1"
                      style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
                    />
                  </div>
                </div>
              </div>

                <div className="flex flex-col gap-1">
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    独立代理 URL（可选）
                  </span>
                  <input
                    type="text"
                    value={draftProxyUrl}
                    disabled={isBusy}
                    onChange={(e) => setDraftProxyUrl(e.target.value)}
                    placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                    className="tp-input"
                    style={{ height: 32, fontSize: 12, background: "var(--bg-elevated)" }}
                  />
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    多账号同引擎可配不同代理隔离出口 IP，未配时自动串行防风控
                  </span>
                </div>

              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>计费周期</span>
                  <div
                    className="inline-flex items-center rounded-[8px] p-0.5"
                    style={{
                      background: "transparent",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {(
                      [
                        { id: "monthly", label: "按月订阅" },
                        { id: "yearly", label: "按年订阅" },
                        { id: "payg", label: "按量 API" },
                      ] as const
                    ).map((opt) => {
                      const active = draftBillingCycle === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={isBusy}
                          onClick={() => setDraftBillingCycle(opt.id)}
                          className="border-0 rounded-[6px] px-2.5 py-1 cursor-pointer outline-none transition-colors"
                          style={{
                            fontSize: 11,
                            fontWeight: active ? 500 : 400,
                            background: active ? "var(--ink-primary)" : "transparent",
                            color: active ? "var(--bg-elevated)" : "var(--ink-tertiary)",
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {(draftCurrency === "JPY" ? [3000, 15000, 30000] : [20, 100, 200]).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={isBusy}
                      onClick={() => setDraftMonthlyCost(String(preset))}
                      className="tp-tabular rounded-full px-2 py-0.5 cursor-pointer outline-none transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        fontSize: 10.5,
                        background: "transparent",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {`${getCurrencySymbol(draftCurrency)}${preset}`}
                    </button>
                  ))}
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={isBusy}
                    onClick={() => void handleSaveBilling()}
                  >
                    {busyAction === "billing" ? "保存中…" : "保存账单"}
                  </Button>
                </div>
              </div>
            </div>
          </section>

          {/* Per-Account Quota Guard Editor — De-grayed */}
          <section className="flex flex-col gap-3 py-5" style={{ borderColor: "var(--edge-hairline)" }}>
            <div className="flex items-center justify-between">
              <span
                className="inline-flex items-center gap-1.5 font-medium"
                style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-tertiary)" }}
              >
                <Shield size={12} />
                <span>额度保护</span>
              </span>
              <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                {isSubscriptionAccount ? "按订阅窗口百分比独立约束 5h/单日、7 天周与单次消耗" : "按 API Token 数量约束单次与单日上限"}
              </span>
            </div>

            <div className="flex flex-col gap-3">
              {isSubscriptionAccount ? (
                <div className="flex flex-col gap-2.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1">
                      <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                        5h / 单日窗口上限 (%)
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        step="1"
                        value={draftMaxDailyPct}
                        disabled={isBusy}
                        onChange={(e) => setDraftMaxDailyPct(e.target.value)}
                        placeholder="如 30（留空不限）"
                        className="tp-input tp-tabular"
                        style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                        7 天周窗口上限 (%)
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        step="1"
                        value={draftMaxWeeklyPct}
                        disabled={isBusy}
                        onChange={(e) => setDraftMaxWeeklyPct(e.target.value)}
                        placeholder="如 80（留空不限）"
                        className="tp-input tp-tabular"
                        style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1">
                      <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                        单次任务最高消耗占比 (%)
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        step="1"
                        value={draftMaxSingleTurnPct}
                        disabled={isBusy}
                        onChange={(e) => setDraftMaxSingleTurnPct(e.target.value)}
                        placeholder="如 10（留空不限）"
                        className="tp-input tp-tabular"
                        style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
                      />
                    </label>
                  </div>

                  <p className="m-0 leading-[1.45]" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    5h / 单日窗口上限仅在 5h 窗口可用时生效，不会误按 7 天总计触发；7 天周窗口上限独立校验。
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1">
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      单次输出/总 Token 上限
                    </span>
                    <input
                      type="number"
                      min={100}
                      step={1000}
                      value={draftMaxSingleTurnTokens}
                      disabled={isBusy}
                      onChange={(e) => setDraftMaxSingleTurnTokens(e.target.value)}
                      placeholder="如 50000（留空不限）"
                      className="tp-input tp-tabular"
                      style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      单日 Token 上限
                    </span>
                    <input
                      type="number"
                      min={1000}
                      step={10000}
                      value={draftMaxDailyTokens}
                      disabled={isBusy}
                      onChange={(e) => setDraftMaxDailyTokens(e.target.value)}
                      placeholder="如 500000（留空不限）"
                      className="tp-input tp-tabular"
                      style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
                    />
                  </label>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>触顶策略</span>
                  <div
                    className="inline-flex items-center rounded-[8px] p-0.5"
                    style={{
                      background: "transparent",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {(
                      [
                        { id: "fallback", label: "自动降级备选" },
                        { id: "warn", label: "仅提示警告" },
                        { id: "block", label: "拦截暂停" },
                      ] as const
                    ).map((opt) => {
                      const active = draftOnLimitAction === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={isBusy}
                          onClick={() => setDraftOnLimitAction(opt.id)}
                          className="border-0 rounded-[6px] px-2.5 py-1 cursor-pointer outline-none transition-colors"
                          style={{
                            fontSize: 11,
                            fontWeight: active ? 500 : 400,
                            background: active ? "var(--ink-primary)" : "transparent",
                            color: active ? "var(--bg-elevated)" : "var(--ink-tertiary)",
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {resolvedAccount.quotaGuard ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => void handleSaveQuotaGuard(true)}
                    >
                      重置不限
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={isBusy}
                    onClick={() => void handleSaveQuotaGuard(false)}
                  >
                    {busyAction === "guard" ? "保存中…" : "保存保护"}
                  </Button>
                </div>
              </div>
            </div>
          </section>

          {/* Per-Provider Codex-style Daily Usage Heatmap */}
          <section className="flex flex-col gap-2.5 py-5" style={{ borderColor: "var(--edge-hairline)" }}>
            <UsageHeatmapCard
              compact
              provider={resolvedEngine.engine}
              title={`${platformName} 活跃热力图`}
            />
          </section>

          {/* Bound Bots Section — De-grayed */}
          <section className="flex flex-col gap-2.5 py-5" style={{ borderColor: "var(--edge-hairline)" }}>
            <div className="flex items-center justify-between">
              <span className="font-medium" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                使用此账号的 Bot
              </span>
              <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                {boundBots.length} 个
              </span>
            </div>

            {boundBots.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                暂无 Bot 使用此账号
              </div>
            ) : (
              <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                {boundBots.map(({ bot, explicit }) => (
                  <div
                    key={bot.id}
                    className="flex items-center justify-between gap-2.5 py-2.5"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <button
                      type="button"
                      onClick={() => openBotProfile(bot.id)}
                      title={`查看 ${bot.name} 的 Bot 名片`}
                      className="tp-press flex min-w-0 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left outline-none"
                    >
                      <BotAvatar bot={bot} size={22} />
                      <div className="min-w-0">
                        <div className="truncate font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                          {bot.name}
                        </div>
                        <div className="font-mono-code truncate" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                          {bot.model || resolvedEngine.defaultModel || platformName}
                        </div>
                      </div>
                    </button>
                    <span
                      className="shrink-0"
                      style={{
                        fontSize: 11,
                        fontWeight: explicit ? 500 : 400,
                        color: explicit ? "var(--ink-primary)" : "var(--ink-muted)",
                      }}
                    >
                      {explicit ? "已绑定" : "跟随默认"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {pollingLoginStartedAt ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] px-3 py-2"
              style={{
                fontSize: 12,
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                color: "var(--ink-secondary)",
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <Loader2 size={12.5} className="animate-spin shrink-0" />
                <span>
                  {pollingIsRelogin
                    ? "正在等待终端重新登录完成（变更后自动同步）…"
                    : "正在等待终端登录完成…"}
                </span>
              </span>
              <div className="flex items-center gap-1.5">
                <Button size="xs" variant="secondary" onClick={() => void pollLoginOnce(true)}>
                  {pollingIsRelogin ? "重新检测额度" : "立即刷新"}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    loginSessionCounterRef.current += 1;
                    baselineRef.current = null;
                    setPollingLoginStartedAt(null);
                    setPollingIsRelogin(false);
                  }}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : null}

          {feedback && !pollingLoginStartedAt ? (
            <div
              className="rounded-[10px] px-3 py-2"
              style={{
                fontSize: 12,
                background: "var(--bg-subtle)",
                color: feedback.tone === "error" ? "var(--status-danger)" : "var(--ink-secondary)",
              }}
            >
              {feedback.text}
            </div>
          ) : null}
        </div>

        {/* Footer Actions */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-6 py-4"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div>
            {!resolvedAccount.isDefault ? (
              <Button
                size="sm"
                variant={confirmDelete ? "danger" : "ghost"}
                disabled={isBusy}
                onClick={() => void handleDelete()}
              >
                <Trash2 size={13} />
                {busyAction === "delete" ? "删除中…" : confirmDelete ? "确认删除" : "删除账号"}
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" disabled={isBusy} onClick={() => void handleRefresh()}>
              <RefreshCw size={12.5} className={busyAction === "refresh" ? "animate-spin" : ""} />
              刷新额度
            </Button>

            {supportsCliLogin ? (
              <Button size="sm" variant="secondary" disabled={isBusy} onClick={() => void handleCliLogin()}>
                <Terminal size={12.5} />
                终端登录
              </Button>
            ) : null}

            {!isActive ? (
              <Button size="sm" variant="primary" disabled={isBusy} onClick={() => void handleSetDefault()}>
                {busyAction === "default" ? "切换中…" : "设为默认"}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
