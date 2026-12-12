import type {
  AccountsRiskCheckResponse,
  AiEngineId,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
  RuntimeEnvironmentStatus,
} from "@3pace/shared";
import { Badge, Button, SegmentedControl, SelectMenu, Switch, cn } from "@3pace/ui";
import { Box, ChevronDown, ChevronRight, Download, KeyRound, Laptop, Loader2, MonitorPlay, Plus, RefreshCw, Shield, ShieldAlert, ShieldCheck, Terminal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi, type EnginesStatusResponse, type StorageAndUsageStatsClient, type UserSettingsClient } from "../../lib/api.ts";
import {
  cliUpdateApi,
  type CliUpdateStatusResponse,
  type ManagedCliId,
} from "../../lib/cliUpdateApi.ts";
import { BrandLogo } from "../../views/studio/BrandLogo.tsx";
import {
  AccountDetailModal,
  getCurrencySymbol,
  clampQuotaPct,
  formatQuotaResetCountdown,
  formatQuotaUsageSummary,
  hasLiveQuotaSignal,
  isGeminiFamilyEngine,
  normalizeAccountDisplayName,
  resolveAccountPlanTag,
  resolveUnifiedEngineQuota,
} from "../AccountDetailModal.tsx";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

async function fetchEnginesStatusFresh(): Promise<EnginesStatusResponse | null> {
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

interface PlatformAccountItem {
  engine: EngineAccountStatus;
  account: EngineAccountProfile;
  displayName: string;
  isActive: boolean;
  isConnected: boolean;
  quota?: EngineQuotaReading;
}

interface PlatformSection {
  id: "chatgpt" | "claude" | "gemini" | "grok";
  name: string;
  logoSlug: string;
  addEngineId: AiEngineId;
  keyPlaceholder: string;
  ready: boolean;
  statusText: string;
  supportsMultiLocalOAuth: boolean;
  accounts: PlatformAccountItem[];
}

function buildAuthFingerprint(
  eng: EngineAccountStatus | undefined,
  acc: EngineAccountProfile | undefined,
): string {
  const q = acc?.quota ?? eng?.quota;
  return [
    eng?.available ? "1" : "0",
    eng?.accountName ?? "",
    acc?.authenticated ? "1" : "0",
    acc?.pending ? "1" : "0",
    acc?.label ?? "",
    q?.planLabel ?? "",
    q?.fiveHourUsedPct ?? "",
    q?.weeklyUsedPct ?? "",
    q?.fiveHourResetsAt ?? "",
    q?.sevenDayResetsAt ?? "",
    q?.tokensToday ?? "",
    eng?.accounts?.length ?? 0,
  ].join("|");
}

type OfficialApiEngineId =
  | "openai"
  | "grok"
  | "deepseek"
  | "kimi"
  | "qwen"
  | "glm"
  | "minimax"
  | "muse"
  | "step"
  | "hunyuan"
  | "doubao";

interface OfficialApiPlatformSpec {
  engine: OfficialApiEngineId;
  name: string;
  logoSlug: string;
  defaultBaseUrl: string;
  defaultModel: string;
  keyPlaceholder: string;
}

const OFFICIAL_API_PLATFORMS: ReadonlyArray<OfficialApiPlatformSpec> = [
  {
    engine: "openai",
    name: "ChatGPT",
    logoSlug: "chatgpt",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5.4",
    keyPlaceholder: "sk-...",
  },
  {
    engine: "deepseek",
    name: "DeepSeek",
    logoSlug: "deepseek",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-v4-pro",
    keyPlaceholder: "sk-...",
  },
  {
    engine: "kimi",
    name: "Kimi (Moonshot)",
    logoSlug: "kimi",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-k3-1-pro",
    keyPlaceholder: "sk-...",
  },
  {
    engine: "qwen",
    name: "Qwen (通义千问)",
    logoSlug: "qwen",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen4-max",
    keyPlaceholder: "sk-...",
  },
  {
    engine: "glm",
    name: "GLM (智谱)",
    logoSlug: "glm",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-5-3",
    keyPlaceholder: "输入智谱 API Key",
  },
  {
    engine: "minimax",
    name: "MiniMax",
    logoSlug: "minimax",
    defaultBaseUrl: "https://api.minimax.chat/v1",
    defaultModel: "minimax-m3.1-pro",
    keyPlaceholder: "输入 MiniMax API Key",
  },
  {
    engine: "muse",
    name: "Muse",
    logoSlug: "muse",
    defaultBaseUrl: "https://api.muse.ai/v1",
    defaultModel: "muse-wonder",
    keyPlaceholder: "输入 Muse API Key",
  },
  {
    engine: "step",
    name: "阶跃星辰 Step",
    logoSlug: "step",
    defaultBaseUrl: "https://api.stepfun.com/v1",
    defaultModel: "step-5",
    keyPlaceholder: "输入 StepFun API Key",
  },
  {
    engine: "hunyuan",
    name: "腾讯混元 HY",
    logoSlug: "hunyuan",
    defaultBaseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
    defaultModel: "hunyuan-t1",
    keyPlaceholder: "输入混元 API Key",
  },
  {
    engine: "doubao",
    name: "豆包 Doubao",
    logoSlug: "doubao",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "doubao-seed-2.0-pro",
    keyPlaceholder: "输入火山方舟 API Key",
  },
];

function formatBillingBadge(account: EngineAccountProfile): string | null {
  const parts: string[] = [];
  if (typeof account.monthlyCostUsd === "number" && Number.isFinite(account.monthlyCostUsd) && account.monthlyCostUsd > 0) {
    const sym = getCurrencySymbol(account.currency);
    const unit = account.billingCycle === "yearly" ? "/年" : account.billingCycle === "payg" ? "/月预估" : "/月";
    const amt = Number.isInteger(account.monthlyCostUsd) ? String(account.monthlyCostUsd) : account.monthlyCostUsd.toFixed(2);
    parts.push(`${sym}${amt}${unit}`);
  }
  if (typeof account.renewalDay === "number" && Number.isFinite(account.renewalDay) && account.renewalDay >= 1 && account.renewalDay <= 31) {
    parts.push(`每月 ${account.renewalDay} 日续费`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function normalizeEngineAccounts(eng: EngineAccountStatus): EngineAccountProfile[] {
  const existing = eng.accounts ?? [];
  const hasDefault = existing.some((a) => a.isDefault);
  if (hasDefault) {
    return existing.map((acc) => (acc.isDefault && !acc.quota && eng.quota ? { ...acc, quota: eng.quota } : acc));
  }
  const fallbackDefault: EngineAccountProfile = {
    id: `default_${eng.engine}`,
    engine: eng.engine,
    label: eng.accountName || eng.label || eng.engine,
    profileDir: "~/.3pace/profiles/default",
    apiKeyConfigured: eng.apiKeyConfigured,
    baseUrl: eng.baseUrl,
    defaultModel: eng.defaultModel,
    isDefault: true,
    active: true,
    authenticated: eng.available,
    quota: eng.quota,
    createdAt: 0,
  };
  return [fallbackDefault, ...existing];
}

interface CompactModelQuotaPill {
  name: string;
  leftPct: number;
  resetsAt: string | null;
  resetLabel: string | null;
}

function getQuotaTierColor(pct: number): { fg: string; bg: string; border: string; bar: string } {
  if (pct <= 20) {
    return {
      fg: "#DC2626",
      bg: "rgba(220, 38, 38, 0.08)",
      border: "rgba(220, 38, 38, 0.24)",
      bar: "#DC2626",
    };
  }
  if (pct <= 50) {
    return {
      fg: "#D97706",
      bg: "rgba(217, 119, 6, 0.08)",
      border: "rgba(217, 119, 6, 0.24)",
      bar: "#D97706",
    };
  }
  return {
    fg: "#16A34A",
    bg: "rgba(22, 163, 74, 0.08)",
    border: "rgba(22, 163, 74, 0.22)",
    bar: "#16A34A",
  };
}

function buildCompactQuotaSummary(
  engine: AiEngineId,
  quota: EngineQuotaReading | undefined,
  connected: boolean,
): {
  text: string;
  bars: Array<{ pct: number; secondary?: boolean }>;
  modelPills: CompactModelQuotaPill[];
  isLow: boolean;
} {
  if (!quota) {
    return {
      text: connected ? "已就绪" : "待登录",
      bars: [],
      modelPills: [],
      isLow: false,
    };
  }

  const fiveHourAvail =
    quota.fiveHourAvailable === true ||
    (quota.fiveHourAvailable !== false &&
      (typeof quota.fiveHourLeftPct === "number" || (quota.fiveHourUsedPct ?? 0) > 0));
  const sevenDayAvail =
    quota.sevenDayAvailable === true ||
    (quota.sevenDayAvailable !== false &&
      (typeof quota.sevenDayLeftPct === "number" || (quota.weeklyUsedPct ?? 0) > 0));

  const fiveHourLeft = fiveHourAvail
    ? clampQuotaPct(
        typeof quota.fiveHourLeftPct === "number"
          ? quota.fiveHourLeftPct
          : 100 - (quota.fiveHourUsedPct ?? 0),
      )
    : null;
  const sevenDayLeft = sevenDayAvail
    ? clampQuotaPct(
        typeof quota.sevenDayLeftPct === "number"
          ? quota.sevenDayLeftPct
          : 100 - (quota.weeklyUsedPct ?? 0),
      )
    : null;

  const modelQuotas = quota.modelQuotas ?? [];
  const relevantModels = isGeminiFamilyEngine(engine)
    ? (() => {
        const gem = modelQuotas.filter((m) => m.name.toLowerCase().includes("gemini"));
        return gem.length > 0 ? gem : modelQuotas;
      })()
    : modelQuotas;
  const modelPills: CompactModelQuotaPill[] = relevantModels
    .filter((m) => m.name && m.name.trim().length > 0)
    .map((m) => ({
      name: m.name.trim(),
      leftPct: clampQuotaPct(m.leftPct),
      resetsAt: m.resetsAt ?? null,
      resetLabel: formatQuotaResetCountdown(m.resetsAt, { includeClock: true }),
    }));
  const modelAvgLeft =
    modelPills.length > 0
      ? clampQuotaPct(modelPills.reduce((sum, m) => sum + m.leftPct, 0) / modelPills.length)
      : null;

  const bars: Array<{ pct: number; secondary?: boolean }> = [];
  let text = "";

  const usageSummary = formatQuotaUsageSummary(quota);

  if (fiveHourLeft !== null && sevenDayLeft !== null) {
    bars.push({ pct: fiveHourLeft }, { pct: sevenDayLeft, secondary: true });
    text = `5h ${fiveHourLeft}% · 7天 ${sevenDayLeft}%`;
  } else if (fiveHourLeft !== null) {
    bars.push({ pct: fiveHourLeft });
    text = `5h ${fiveHourLeft}%`;
  } else if (sevenDayLeft !== null) {
    bars.push({ pct: sevenDayLeft });
    text = `7天 ${sevenDayLeft}%`;
  } else if (modelAvgLeft !== null) {
    bars.push({ pct: modelAvgLeft });
    text = `余 ${modelAvgLeft}%`;
  } else if (usageSummary) {
    text = usageSummary;
  } else if ((quota.turnsToday ?? 0) > 0) {
    text = `今日 ${quota.turnsToday} 轮`;
  } else {
    text = connected ? "已就绪" : "待登录";
  }

  const isLow =
    (fiveHourLeft !== null && fiveHourLeft <= 20) ||
    (sevenDayLeft !== null && sevenDayLeft <= 20) ||
    modelPills.some((m) => m.leftPct <= 20) ||
    quota.status === "warning" ||
    quota.status === "rerouted";

  return { text, bars, modelPills, isLow };
}

function makeFallbackEngine(engine: AiEngineId, label: string): EngineAccountStatus {
  return {
    engine,
    label,
    cliInstalled: false,
    apiKeyConfigured: false,
    defaultModel: "",
    available: false,
    accounts: [],
  };
}

export function AiSettingsTab({
  settings,
  stats,
  engines,
  loading,
  configEngine,
  apiKey,
  baseUrl,
  defaultModel,
  saving,
  feedback,
  onReload,
  onSelectEngine,
  onApiKeyChange,
  onBaseUrlChange,
  onDefaultModelChange,
  onSaveEngine,
  onPatchSettings,
}: {
  settings: UserSettingsClient;
  stats: StorageAndUsageStatsClient | null;
  engines: EngineAccountStatus[];
  loading: boolean;
  configEngine: AiEngineId;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  saving: boolean;
  feedback: string | null;
  onReload: (force?: boolean) => void;
  onSelectEngine: (eng: string) => void;
  onApiKeyChange: (v: string) => void;
  onBaseUrlChange: (v: string) => void;
  onDefaultModelChange: (v: string) => void;
  onSaveEngine: () => void;
  onPatchSettings: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [showCustomApi, setShowCustomApi] = useState(false);
  const [showMoreApiPlatforms, setShowMoreApiPlatforms] = useState(false);
  const [openCodeInstalled, setOpenCodeInstalled] = useState(false);
  const [openCodeBinaryPath, setOpenCodeBinaryPath] = useState<string | null>(null);
  const [openCodeInstalling, setOpenCodeInstalling] = useState(false);
  const [openCodeFeedback, setOpenCodeFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [concurrencyDraft, setConcurrencyDraft] = useState(String(settings.ai.maxConcurrency));

  // Unified 2-step connect flow state (Step 1: direct OAuth / API Key -> Step 2: post-auth details)
  const [connectPanelPlatform, setConnectPanelPlatform] = useState<PlatformSection["id"] | null>(null);
  const [connectApiKey, setConnectApiKey] = useState("");
  const [launchingOAuthFor, setLaunchingOAuthFor] = useState<PlatformSection["id"] | null>(null);
  const [savingConnectKey, setSavingConnectKey] = useState(false);
  const [platformFeedback, setPlatformFeedback] = useState<{ platformId: PlatformSection["id"]; text: string } | null>(null);

  // Live OAuth terminal login polling state with strict baseline fingerprint & pending cleanup
  const [oauthPolling, setOauthPolling] = useState<{
    platformId: PlatformSection["id"];
    engineId: AiEngineId;
    accountId: string;
    label: string;
    isPendingCreated: boolean;
    baselineWasAuthed: boolean;
    baselineFingerprint: string;
    startedAt: number;
  } | null>(null);

  // Step 2: Post-auth completion details (name, monthly cost, renewal day, proxy URL)
  const [postAuthSetup, setPostAuthSetup] = useState<{
    platformId: PlatformSection["id"];
    engineId: AiEngineId;
    accountId: string;
    label: string;
    monthlyCost: string;
    currency: "USD" | "CNY";
    renewalDay: string;
    renewalDaySource: "auto" | "custom" | null;
    autoRenewalDay: number | null;
    overrideAutoRenewal: boolean;
    proxyUrl: string;
  } | null>(null);
  const [savingPostAuth, setSavingPostAuth] = useState(false);

  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;

  // Official OpenAI-compatible API platform inline key config state
  const [editingApiEngine, setEditingApiEngine] = useState<OfficialApiPlatformSpec["engine"] | null>(null);
  const [apiDraftKey, setApiDraftKey] = useState("");
  const [apiDraftBaseUrl, setApiDraftBaseUrl] = useState("");
  const [apiDraftModel, setApiDraftModel] = useState("");
  const [savingApiEngine, setSavingApiEngine] = useState(false);
  const [apiFeedback, setApiFeedback] = useState<{ engine: OfficialApiPlatformSpec["engine"]; tone: "ok" | "err"; text: string } | null>(null);

  // Shared AccountDetailModal selection
  const [detailTarget, setDetailTarget] = useState<{ engineId: AiEngineId; accountId: string } | null>(null);

  const [environments, setEnvironments] = useState<RuntimeEnvironmentStatus[]>([]);
  const [localModels, setLocalModels] = useState<{
    ollama: { reachable: boolean; baseUrl: string; models: string[] };
    localOpenAi: { reachable: boolean; baseUrl: string; models: string[] };
  } | null>(null);
  const [localModelsLoading, setLocalModelsLoading] = useState(false);

  // Local AI CLI idle auto-update state (codex, claude)
  const [cliUpdateStatus, setCliUpdateStatus] = useState<CliUpdateStatusResponse | null>(null);
  const [cliUpdateChecking, setCliUpdateChecking] = useState(false);
  const [cliUpdateUpgrading, setCliUpdateUpgrading] = useState<ManagedCliId | "all" | null>(null);
  const [cliUpdateFeedback, setCliUpdateFeedback] = useState<string | null>(null);

  const loadCliUpdateStatus = useCallback(async () => {
    const res = await cliUpdateApi.getStatus();
    if (res?.ok) {
      setCliUpdateStatus(res);
    }
  }, []);

  useEffect(() => {
    void loadCliUpdateStatus();
  }, [loadCliUpdateStatus]);

  const handleToggleCliAutoUpdate = useCallback(async (enabled: boolean) => {
    setCliUpdateFeedback(null);
    setCliUpdateStatus((prev) => (prev ? { ...prev, enabled } : prev));
    const res = await cliUpdateApi.setEnabled(enabled);
    if (res?.ok) {
      setCliUpdateStatus(res);
    }
  }, []);

  const handleCheckCliUpdates = useCallback(async () => {
    if (cliUpdateChecking) return;
    setCliUpdateChecking(true);
    setCliUpdateFeedback(null);
    try {
      const res = await cliUpdateApi.check();
      if (res?.ok) {
        setCliUpdateStatus(res);
        const hasUpdate = Boolean(res.perCli?.codex?.updateAvailable || res.perCli?.claude?.updateAvailable);
        setCliUpdateFeedback(hasUpdate ? "发现可用更新，可在空闲时自动或手动更新" : "本地 CLI 均为最新版本");
      } else {
        setCliUpdateFeedback(res?.error ?? "检查更新失败，请稍后重试");
      }
    } finally {
      setCliUpdateChecking(false);
    }
  }, [cliUpdateChecking]);

  const handleUpgradeCli = useCallback(
    async (cli?: ManagedCliId) => {
      if (cliUpdateUpgrading) return;
      setCliUpdateUpgrading(cli ?? "all");
      setCliUpdateFeedback(null);
      try {
        const res = await cliUpdateApi.upgrade(cli);
        if (res?.ok) {
          setCliUpdateStatus(res);
          if (res.deferred) {
            setCliUpdateFeedback("当前有 AI 任务正在运行，已自动延后至空闲后重试");
          } else if (res.upgraded && res.upgraded.length > 0) {
            setCliUpdateFeedback(`已更新：${res.upgraded.join("、")}`);
            onReloadRef.current(true);
          } else if (res.errors && res.errors.length > 0) {
            setCliUpdateFeedback(res.errors.map((e) => `${e.cli}: ${e.error}`).join("；"));
          } else {
            setCliUpdateFeedback("当前无需更新");
          }
        } else {
          setCliUpdateFeedback(res?.error ?? "更新失败，请检查本机网络或权限");
        }
      } finally {
        setCliUpdateUpgrading(null);
      }
    },
    [cliUpdateUpgrading],
  );

  const loadLocalModels = useCallback(async () => {
    setLocalModelsLoading(true);
    try {
      const res = await fetch(`${API_ORIGIN}/api/ai/local-models`);
      if (res.ok) {
        type RawLocalModelEntry =
          | string
          | { id?: string; name?: string; engine?: string; sizeBytes?: number; modifiedAt?: string };
        const normalizeModels = (raw: unknown): string[] => {
          if (!Array.isArray(raw)) return [];
          const seen = new Set<string>();
          const out: string[] = [];
          for (const entry of raw as RawLocalModelEntry[]) {
            const name = (typeof entry === "string" ? entry : String(entry?.name || entry?.id || "")).trim();
            if (name && !seen.has(name)) {
              seen.add(name);
              out.push(name);
            }
          }
          return out;
        };
        const data = (await res.json()) as {
          ollama?: { reachable?: boolean; baseUrl?: string; models?: RawLocalModelEntry[] };
          localOpenAi?: { reachable?: boolean; baseUrl?: string; models?: RawLocalModelEntry[] };
        };
        setLocalModels({
          ollama: {
            reachable: Boolean(data?.ollama?.reachable),
            baseUrl: data?.ollama?.baseUrl || "http://127.0.0.1:11434",
            models: normalizeModels(data?.ollama?.models),
          },
          localOpenAi: {
            reachable: Boolean(data?.localOpenAi?.reachable),
            baseUrl: data?.localOpenAi?.baseUrl || "http://127.0.0.1:1234/v1",
            models: normalizeModels(data?.localOpenAi?.models),
          },
        });
      }
    } catch {
      // Leave previous or default disconnected state
    } finally {
      setLocalModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLocalModels();
  }, [loadLocalModels]);

  useEffect(() => {
    setConcurrencyDraft(String(settings.ai.maxConcurrency));
  }, [settings.ai.maxConcurrency]);

  useEffect(() => {
    let active = true;
    void desktopApi.fetchSystemPermissions().then((res) => {
      if (!active) return;
      if (res.environments.length > 0) {
        setEnvironments(res.environments);
      }
      const raw = res as unknown as {
        openCodeInstalled?: boolean;
        openCode?: { installed?: boolean };
        environments?: Array<{ id?: string; available?: boolean }>;
      };
      const detected = Boolean(
        raw.openCodeInstalled ||
          raw.openCode?.installed ||
          raw.environments?.some((env) => env.id?.toLowerCase().includes("opencode") && env.available),
      );
      if (detected) setOpenCodeInstalled(true);
    });
    void desktopApi.fetchOpenCodeHarnessStatus().then((status) => {
      if (!active || !status) return;
      setOpenCodeInstalled(status.installed);
      setOpenCodeBinaryPath(status.binaryPath);
      setOpenCodeInstalling(status.installing);
      if (status.lastError) {
        setOpenCodeFeedback({ tone: "err", text: status.lastError });
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleInstallOpenCodeHarness = async () => {
    if (openCodeInstalling) return;
    setOpenCodeInstalling(true);
    setOpenCodeFeedback(null);
    try {
      const res = await desktopApi.installOpenCodeHarness();
      if (res.ok || res.installed) {
        setOpenCodeInstalled(true);
        setOpenCodeFeedback({ tone: "ok", text: "OpenCode Harness 已安装就绪" });
        const fresh = await desktopApi.fetchOpenCodeHarnessStatus();
        if (fresh) {
          setOpenCodeInstalled(fresh.installed);
          setOpenCodeBinaryPath(fresh.binaryPath);
        }
      } else {
        setOpenCodeFeedback({
          tone: "err",
          text: res.error ?? "安装 OpenCode 失败，请检查本机 npm / 网络环境",
        });
      }
    } finally {
      setOpenCodeInstalling(false);
    }
  };

  // Build unified platform sections: ChatGPT (codex), Claude (claude), Gemini (antigravity + gemini unified),
  // plus OpenAI API only when explicitly configured.
  const platformSections = useMemo<PlatformSection[]>(() => {
    const byEngine = new Map<AiEngineId, EngineAccountStatus>();
    for (const eng of engines) {
      byEngine.set(eng.engine, eng);
    }

    const buildSingleEngineAccounts = (eng: EngineAccountStatus): PlatformAccountItem[] => {
      const normalized = normalizeEngineAccounts(eng);
      const defaultAcc = normalized.find((a) => a.isDefault) ?? normalized[0]!;
      const activeId = eng.activeAccountId || defaultAcc.id;
      const unified = resolveUnifiedEngineQuota(eng, engines);

      const items: PlatformAccountItem[] = [];
      for (const acc of normalized) {
        if (acc.pending) continue;
        const isActive =
          acc.id === activeId ||
          (Boolean(acc.isDefault) && (!eng.activeAccountId || !normalized.some((a) => a.id === eng.activeAccountId)));
        const quota = hasLiveQuotaSignal(acc.quota)
          ? acc.quota
          : isActive
            ? (unified.quota ?? acc.quota)
            : acc.quota;
        const isConnected = Boolean(
          acc.authenticated ||
            acc.apiKeyConfigured ||
            (acc.isDefault && eng.available) ||
            hasLiveQuotaSignal(quota),
        );
        // Never render a fake disconnected "默认账号" row on a fresh machine
        if (acc.isDefault && !isConnected) continue;
        const displayName = normalizeAccountDisplayName(
          eng.engine,
          acc.label || (acc.isDefault ? eng.accountName : undefined),
          acc.isDefault,
        );
        items.push({
          engine: eng,
          account: acc,
          displayName,
          isActive,
          isConnected,
          quota,
        });
      }
      return items;
    };

    const sections: PlatformSection[] = [];

    // 1. ChatGPT (codex)
    const codexEng = byEngine.get("codex") ?? makeFallbackEngine("codex", "ChatGPT");
    sections.push({
      id: "chatgpt",
      name: "ChatGPT",
      logoSlug: "chatgpt",
      addEngineId: "codex",
      keyPlaceholder: "sk-...",
      ready: codexEng.available,
      statusText: codexEng.available ? (codexEng.cliInstalled ? "CLI 已就绪" : "API 已连") : "未连接",
      supportsMultiLocalOAuth: codexEng.supportsMultiLocalOAuth !== false,
      accounts: buildSingleEngineAccounts(codexEng),
    });

    // 2. Claude
    const claudeEng = byEngine.get("claude") ?? makeFallbackEngine("claude", "Claude");
    sections.push({
      id: "claude",
      name: "Claude",
      logoSlug: "claude",
      addEngineId: "claude",
      keyPlaceholder: "sk-ant-...",
      ready: claudeEng.available,
      statusText: claudeEng.available ? (claudeEng.cliInstalled ? "CLI 已就绪" : "API 已连") : "未连接",
      supportsMultiLocalOAuth: claudeEng.supportsMultiLocalOAuth !== false,
      accounts: buildSingleEngineAccounts(claudeEng),
    });

    // 3. Gemini (unified antigravity / gemini / antigravity-acp, never duplicated)
    const agEng = byEngine.get("antigravity");
    const geminiCliEng = byEngine.get("gemini");
    const agAcpEng = byEngine.get("antigravity-acp");
    const geminiCandidates = [agEng, geminiCliEng, agAcpEng].filter(
      (item): item is EngineAccountStatus => Boolean(item),
    );
    const primaryGemini =
      geminiCandidates.find((e) => e.available && hasLiveQuotaSignal(e.quota)) ??
      geminiCandidates.find((e) => e.available) ??
      (agEng?.cliInstalled ? agEng : undefined) ??
      geminiCliEng ??
      agEng ??
      agAcpEng ??
      makeFallbackEngine("gemini", "Gemini");

    const unifiedGeminiQuota =
      geminiCandidates.find((e) => hasLiveQuotaSignal(e.quota))?.quota ?? primaryGemini.quota;
    const anyGeminiCliInstalled = geminiCandidates.some((e) => e.cliInstalled);
    const anyGeminiAvailable = geminiCandidates.some((e) => e.available);
    const anyGeminiApiKey = geminiCandidates.some((e) => e.apiKeyConfigured);

    const geminiAccountItems: PlatformAccountItem[] = [];
    let addedDefaultGemini = false;

    for (const eng of geminiCandidates.length > 0 ? geminiCandidates : [primaryGemini]) {
      if (agEng && eng.engine === "antigravity-acp") continue;
      const list = normalizeEngineAccounts(eng);
      for (const acc of list) {
        if (acc.pending) continue;
        if (acc.isDefault) {
          if (addedDefaultGemini) continue;
          const quota = hasLiveQuotaSignal(acc.quota) ? acc.quota : unifiedGeminiQuota;
          const isConnected = Boolean(
            acc.authenticated ||
              acc.apiKeyConfigured ||
              anyGeminiAvailable ||
              anyGeminiApiKey ||
              hasLiveQuotaSignal(quota),
          );
          if (!isConnected) continue;
          addedDefaultGemini = true;
          const isActive =
            eng.activeAccountId
              ? acc.id === eng.activeAccountId
              : true;
          geminiAccountItems.push({
            engine: primaryGemini,
            account: acc,
            displayName: normalizeAccountDisplayName(eng.engine, acc.label, true),
            isActive,
            isConnected,
            quota,
          });
        } else {
          const isActive = eng.activeAccountId === acc.id;
          const isConnected = Boolean(acc.authenticated || acc.apiKeyConfigured || hasLiveQuotaSignal(acc.quota));
          geminiAccountItems.push({
            engine: eng,
            account: acc,
            displayName: normalizeAccountDisplayName(eng.engine, acc.label, false),
            isActive,
            isConnected,
            quota: acc.quota,
          });
        }
      }
    }

    sections.push({
      id: "gemini",
      name: "Gemini",
      logoSlug: "gemini",
      addEngineId: primaryGemini.engine === "antigravity-acp" ? "antigravity" : primaryGemini.engine,
      keyPlaceholder: "AIza...",
      ready: anyGeminiAvailable,
      statusText: anyGeminiAvailable ? (anyGeminiCliInstalled ? "CLI 已就绪" : "API 已连") : "未连接",
      supportsMultiLocalOAuth: primaryGemini.supportsMultiLocalOAuth !== false,
      accounts: geminiAccountItems,
    });

    // 4. Grok (CLI or API key)
    const grokEng = byEngine.get("grok") ?? {
      ...makeFallbackEngine("grok", "Grok"),
      baseUrl: "https://api.x.ai/v1",
      defaultModel: "grok-4-7",
    };
    sections.push({
      id: "grok",
      name: "Grok",
      logoSlug: "grok",
      addEngineId: "grok",
      keyPlaceholder: "xai-...",
      ready: grokEng.available,
      statusText: grokEng.available ? (grokEng.cliInstalled ? "CLI 已就绪" : "API 已连") : "未连接",
      supportsMultiLocalOAuth: grokEng.supportsMultiLocalOAuth !== false,
      accounts: buildSingleEngineAccounts(grokEng),
    });

    return sections;
  }, [engines]);

  // Build all OpenAI-compatible API platforms (OpenAI API, DeepSeek, Kimi, Qwen, GLM, MiniMax, Muse, Step, 混元, 豆包)
  const officialApiItems = useMemo(() => {
    const byEngine = new Map<AiEngineId, EngineAccountStatus>();
    for (const eng of engines) {
      byEngine.set(eng.engine, eng);
    }

    return OFFICIAL_API_PLATFORMS.map((spec) => {
      const eng = byEngine.get(spec.engine) ?? {
        ...makeFallbackEngine(spec.engine, spec.name),
        baseUrl: spec.defaultBaseUrl,
        defaultModel: spec.defaultModel,
      };
      const normalized = normalizeEngineAccounts(eng);
      const primaryAccount =
        normalized.find((a) => eng.activeAccountId && a.id === eng.activeAccountId) ??
        normalized.find((a) => a.isDefault) ??
        normalized[0]!;
      const connected = Boolean(
        eng.available || eng.apiKeyConfigured || primaryAccount.apiKeyConfigured || primaryAccount.authenticated,
      );
      return {
        spec,
        engine: eng,
        account: primaryAccount,
        connected,
        effectiveBaseUrl: eng.baseUrl || primaryAccount.baseUrl || spec.defaultBaseUrl,
        effectiveModel: eng.defaultModel || primaryAccount.defaultModel || spec.defaultModel,
      };
    });
  }, [engines]);

  const boundApiItems = useMemo(
    () => officialApiItems.filter((item) => item.connected),
    [officialApiItems],
  );

  const unboundApiItems = useMemo(
    () => officialApiItems.filter((item) => !item.connected),
    [officialApiItems],
  );

  const activeDetailSelection = useMemo(() => {
    if (!detailTarget) return { engine: null, account: null };
    for (const sec of platformSections) {
      const found = sec.accounts.find(
        (item) => item.engine.engine === detailTarget.engineId && item.account.id === detailTarget.accountId,
      );
      if (found) {
        return { engine: found.engine, account: found.account };
      }
    }
    for (const item of officialApiItems) {
      if (item.engine.engine === detailTarget.engineId && item.account.id === detailTarget.accountId) {
        return { engine: item.engine, account: item.account };
      }
    }
    const eng = engines.find((e) => e.engine === detailTarget.engineId) ?? null;
    const acc = eng?.accounts?.find((a) => a.id === detailTarget.accountId) ?? null;
    return { engine: eng, account: acc };
  }, [detailTarget, platformSections, officialApiItems, engines]);

  const commitCustomConcurrency = () => {
    const parsed = Math.floor(Number(concurrencyDraft));
    if (!Number.isFinite(parsed)) {
      setConcurrencyDraft(String(settings.ai.maxConcurrency));
      return;
    }
    const clamped = Math.max(1, Math.min(20, parsed));
    setConcurrencyDraft(String(clamped));
    if (clamped !== settings.ai.maxConcurrency) {
      void onPatchSettings({ ai: { maxConcurrency: clamped } });
    }
  };

  const cancelPendingOAuth = useCallback(
    async (
      target: {
        platformId: PlatformSection["id"];
        accountId: string;
        isPendingCreated: boolean;
      } | null,
      feedbackText?: string,
    ) => {
      if (!target) return;
      setOauthPolling(null);
      if (target.isPendingCreated) {
        try {
          await desktopApi.deleteEngineAccount(target.accountId);
        } catch {
          // ignore cleanup failure
        }
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReloadRef.current(true);
      }
      if (feedbackText) {
        setPlatformFeedback({ platformId: target.platformId, text: feedbackText });
      }
    },
    [],
  );

  const openPostAuthStep = useCallback(
    (
      platformId: PlatformSection["id"],
      engineId: AiEngineId,
      accountId: string,
      fallbackLabel: string,
      matchedAcc?: EngineAccountProfile,
    ) => {
      const autoRenewal =
        matchedAcc?.renewalDaySource === "auto" && typeof matchedAcc.renewalDay === "number"
          ? matchedAcc.renewalDay
          : null;
      setConnectPanelPlatform(platformId);
      setPostAuthSetup({
        platformId,
        engineId,
        accountId,
        label: matchedAcc?.label || fallbackLabel,
        monthlyCost:
          typeof matchedAcc?.monthlyCostUsd === "number" ? String(matchedAcc.monthlyCostUsd) : "",
        currency: matchedAcc?.currency?.toUpperCase() === "CNY" ? "CNY" : "USD",
        renewalDay: typeof matchedAcc?.renewalDay === "number" ? String(matchedAcc.renewalDay) : "",
        renewalDaySource: matchedAcc?.renewalDaySource ?? null,
        autoRenewalDay: autoRenewal,
        overrideAutoRenewal: false,
        proxyUrl: matchedAcc?.proxyUrl ?? "",
      });
    },
    [],
  );

  const checkOAuthPollOnce = useCallback(
    async (target: {
      platformId: PlatformSection["id"];
      engineId: AiEngineId;
      accountId: string;
      label: string;
      isPendingCreated: boolean;
      baselineWasAuthed: boolean;
      baselineFingerprint: string;
      startedAt: number;
    }) => {
      const fresh = await fetchEnginesStatusFresh();
      if (!fresh?.engines) return false;
      const eng = fresh.engines.find((e) => e.engine === target.engineId);
      const matchedAcc = eng?.accounts?.find((a) => a.id === target.accountId);
      const isDefaultTarget = target.accountId.startsWith("default_");

      let authed = false;
      if (target.isPendingCreated) {
        // Strict check for newly created pending account: NEVER false-positive on engine.available
        authed = Boolean(
          matchedAcc &&
            !matchedAcc.pending &&
            (matchedAcc.authenticated || hasLiveQuotaSignal(matchedAcc.quota)),
        );
      } else {
        const nowAuthed = Boolean(
          matchedAcc?.authenticated ||
            hasLiveQuotaSignal(matchedAcc?.quota) ||
            (isDefaultTarget && (eng?.available || hasLiveQuotaSignal(eng?.quota))),
        );
        const nowFp = buildAuthFingerprint(eng, matchedAcc);
        // If already authed before launch, require fingerprint change so installed CLI never false-positives on tick 1
        authed = Boolean(
          (!target.baselineWasAuthed && nowAuthed) ||
            (nowAuthed && nowFp !== target.baselineFingerprint),
        );
      }

      if (authed) {
        setOauthPolling(null);
        setPlatformFeedback(null);
        openPostAuthStep(target.platformId, target.engineId, target.accountId, target.label, matchedAcc);
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReloadRef.current(true);
        return true;
      }
      onReloadRef.current(false);
      return false;
    },
    [openPostAuthStep],
  );

  useEffect(() => {
    if (!oauthPolling) return;
    let cancelled = false;

    const onSseAuth = (e: Event) => {
      const detail = (e as CustomEvent<{ engine?: AiEngineId; accountId?: string }>).detail;
      if (!detail || cancelled) return;
      if (detail.accountId === oauthPolling.accountId || detail.engine === oauthPolling.engineId) {
        void checkOAuthPollOnce(oauthPolling);
      }
    };
    window.addEventListener("3pace:engine-account-authenticated", onSseAuth);

    const timer = window.setInterval(() => {
      if (cancelled) return;
      if (Date.now() - oauthPolling.startedAt > 120_000) {
        void cancelPendingOAuth(
          oauthPolling,
          "等待终端登录超时（120 秒），已清理未完成的临时账号，可随时重新发起登录",
        );
        return;
      }
      void checkOAuthPollOnce(oauthPolling);
    }, 2500);
    return () => {
      cancelled = true;
      window.removeEventListener("3pace:engine-account-authenticated", onSseAuth);
      window.clearInterval(timer);
    };
  }, [oauthPolling, checkOAuthPollOnce, cancelPendingOAuth]);

  const handleOneClickOAuth = async (section: PlatformSection) => {
    if (launchingOAuthFor) return;
    if (oauthPolling) {
      await cancelPendingOAuth(oauthPolling);
    }

    const isFirstAccount = section.accounts.length === 0;
    const defaultLabel = isFirstAccount ? section.name : `账号 ${section.accounts.length + 1}`;

    setLaunchingOAuthFor(section.id);
    setPlatformFeedback(null);
    setPostAuthSetup(null);
    try {
      // Capture strict baseline auth/quota fingerprint BEFORE launching Terminal
      const baselineEng = engines.find((e) => e.engine === section.addEngineId);
      const baselineDefaultAcc = baselineEng?.accounts?.find((a) => a.isDefault);
      const baselineWasAuthed = Boolean(
        baselineDefaultAcc?.authenticated ||
          hasLiveQuotaSignal(baselineDefaultAcc?.quota) ||
          baselineEng?.available ||
          hasLiveQuotaSignal(baselineEng?.quota),
      );
      const baselineFingerprint = buildAuthFingerprint(baselineEng, baselineDefaultAcc);

      let targetAccountId = `default_${section.addEngineId}`;
      let isPendingCreated = false;
      if (!isFirstAccount) {
        const created = await desktopApi.addEngineAccount({
          engine: section.addEngineId,
          label: defaultLabel,
          setDefault: false,
          pending: true,
        } as Parameters<typeof desktopApi.addEngineAccount>[0]);
        if (!created.ok || !created.account?.id) {
          setPlatformFeedback({
            platformId: section.id,
            text: created.error ?? `创建 ${section.name} 隔离账号失败`,
          });
          return;
        }
        targetAccountId = created.account.id;
        isPendingCreated = true;
      }

      const loginRes = await desktopApi.launchEngineAccountLogin(targetAccountId);
      if (loginRes.ok) {
        setOauthPolling({
          platformId: section.id,
          engineId: section.addEngineId,
          accountId: targetAccountId,
          label: defaultLabel,
          isPendingCreated,
          baselineWasAuthed,
          baselineFingerprint,
          startedAt: Date.now(),
        });
        setPlatformFeedback({
          platformId: section.id,
          text: loginRes.message ?? `已拉起终端 OAuth 登录，完成后将进入信息配置`,
        });
      } else {
        if (isPendingCreated) {
          await desktopApi.deleteEngineAccount(targetAccountId).catch(() => {});
        }
        setPlatformFeedback({
          platformId: section.id,
          text: loginRes.error ?? `启动 ${section.name} 终端登录失败`,
        });
        onReload(true);
      }
    } finally {
      setLaunchingOAuthFor(null);
    }
  };

  const handleConnectApiKey = async (section: PlatformSection) => {
    const trimmedKey = connectApiKey.trim();
    if (!trimmedKey || savingConnectKey) return;
    if (oauthPolling) {
      await cancelPendingOAuth(oauthPolling);
    }

    const isFirstAccount = section.accounts.length === 0;
    const effectiveLabel = isFirstAccount ? section.name : `账号 ${section.accounts.length + 1}`;

    setSavingConnectKey(true);
    setPlatformFeedback(null);
    try {
      let ok = false;
      let errMsg: string | undefined;
      let connectedAccountId = `default_${section.addEngineId}`;
      let matchedAcc: EngineAccountProfile | undefined;

      if (isFirstAccount) {
        const res = await desktopApi.saveEngineConfig({
          engine: section.addEngineId,
          apiKey: trimmedKey,
        });
        ok = res.ok;
        errMsg = res.error;
      } else {
        const res = await desktopApi.addEngineAccount({
          engine: section.addEngineId,
          label: effectiveLabel,
          apiKey: trimmedKey,
          setDefault: false,
        });
        ok = res.ok;
        errMsg = res.error;
        if (res.account?.id) {
          connectedAccountId = res.account.id;
          matchedAcc = res.account;
        }
      }

      if (ok) {
        setConnectApiKey("");
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReload(true);
        // Step 2: Post-Auth details (name, cost, renewal day, proxy URL)
        openPostAuthStep(section.id, section.addEngineId, connectedAccountId, effectiveLabel, matchedAcc);
      } else {
        setPlatformFeedback({
          platformId: section.id,
          text: errMsg ?? "保存 API Key 失败，请检查本机服务连接",
        });
      }
    } finally {
      setSavingConnectKey(false);
    }
  };

  const handleSavePostAuthDetails = async () => {
    if (!postAuthSetup || savingPostAuth) return;
    const trimmedLabel = postAuthSetup.label.trim();
    const trimmedCost = postAuthSetup.monthlyCost.trim();
    const trimmedDay = postAuthSetup.renewalDay.trim();
    const trimmedProxy = postAuthSetup.proxyUrl.trim();

    let parsedCost: number | null = null;
    if (trimmedCost) {
      const n = Number(trimmedCost);
      if (!Number.isFinite(n) || n < 0) {
        setPlatformFeedback({ platformId: postAuthSetup.platformId, text: "月费请输入有效的非负数字" });
        return;
      }
      parsedCost = Number(n.toFixed(2));
    }

    const preserveAuto =
      postAuthSetup.renewalDaySource === "auto" &&
      postAuthSetup.autoRenewalDay !== null &&
      !postAuthSetup.overrideAutoRenewal;
    let parsedDay: number | null = null;
    if (!preserveAuto && trimmedDay) {
      const d = Math.floor(Number(trimmedDay));
      if (!Number.isFinite(d) || d < 1 || d > 31) {
        setPlatformFeedback({ platformId: postAuthSetup.platformId, text: "续费日期请输入 1–31 之间的数字" });
        return;
      }
      parsedDay = d;
    }

    setSavingPostAuth(true);
    setPlatformFeedback(null);
    try {
      const patch = {
        engine: postAuthSetup.engineId,
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
        monthlyCostUsd: parsedCost,
        currency: postAuthSetup.currency,
        billingCycle: "monthly" as const,
        ...(!preserveAuto ? { renewalDay: parsedDay } : {}),
        proxyUrl: trimmedProxy || null,
        pending: false,
      } as Parameters<typeof desktopApi.updateEngineAccount>[1];

      const res = await desktopApi.updateEngineAccount(postAuthSetup.accountId, patch);
      if (res.ok) {
        const pid = postAuthSetup.platformId;
        const savedLabel = trimmedLabel || postAuthSetup.label;
        setPostAuthSetup(null);
        setConnectPanelPlatform(null);
        setPlatformFeedback({
          platformId: pid,
          text: `已保存「${savedLabel}」账号配置`,
        });
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReload(true);
      } else {
        setPlatformFeedback({
          platformId: postAuthSetup.platformId,
          text: res.error ?? "保存账号配置失败",
        });
      }
    } finally {
      setSavingPostAuth(false);
    }
  };

  const handleOpenApiEditor = (item: (typeof officialApiItems)[number]) => {
    if (editingApiEngine === item.spec.engine) {
      setEditingApiEngine(null);
      return;
    }
    setEditingApiEngine(item.spec.engine);
    setApiDraftKey("");
    setApiDraftBaseUrl(item.effectiveBaseUrl);
    setApiDraftModel(item.effectiveModel);
    setApiFeedback(null);
  };

  const handleSaveOfficialApi = async (item: (typeof officialApiItems)[number]) => {
    if (savingApiEngine) return;
    const trimmedKey = apiDraftKey.trim();
    const trimmedUrl = apiDraftBaseUrl.trim() || item.spec.defaultBaseUrl;
    const trimmedModel = apiDraftModel.trim() || item.spec.defaultModel;

    if (!trimmedKey && !item.connected) {
      setApiFeedback({ engine: item.spec.engine, tone: "err", text: "请先填写 API Key" });
      return;
    }

    setSavingApiEngine(true);
    setApiFeedback(null);
    try {
      const res = await desktopApi.saveEngineConfig({
        engine: item.spec.engine,
        apiKey: trimmedKey || undefined,
        baseUrl: trimmedUrl,
        defaultModel: trimmedModel,
      });
      if (res.ok) {
        setApiDraftKey("");
        setEditingApiEngine(null);
        setApiFeedback({
          engine: item.spec.engine,
          tone: "ok",
          text: trimmedKey ? `已保存 ${item.spec.name} API Key` : `已更新 ${item.spec.name} 配置`,
        });
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReload(true);
      } else {
        setApiFeedback({
          engine: item.spec.engine,
          tone: "err",
          text: res.error ?? "保存失败，请检查本机服务连接",
        });
      }
    } finally {
      setSavingApiEngine(false);
    }
  };

  const [globalRisk, setGlobalRisk] = useState<AccountsRiskCheckResponse | null>(null);
  const [globalRiskLoading, setGlobalRiskLoading] = useState(false);
  const [globalRiskExpanded, setGlobalRiskExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void desktopApi
      .getAccountsRiskCheck()
      .then((res) => {
        if (!cancelled && res) setGlobalRisk(res);
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRunGlobalRiskCheck = useCallback(async () => {
    setGlobalRiskLoading(true);
    try {
      const res = await desktopApi.runAccountsRiskCheck();
      if (res) {
        setGlobalRisk(res);
        setGlobalRiskExpanded(true);
      }
    } finally {
      setGlobalRiskLoading(false);
    }
  }, []);

  const rawTurnTimeoutSec =
    (settings.ai as { turnTimeoutSec?: number }).turnTimeoutSec ?? settings.ai.groupTimeoutSec;
  const turnTimeoutKey = String(
    rawTurnTimeoutSec === 0
      ? 0
      : [300, 600, 1200, 1800].reduce((best, cur) =>
          Math.abs(cur - rawTurnTimeoutSec) < Math.abs(best - rawTurnTimeoutSec) ? cur : best,
        ),
  );

  const concurrencyKey = [3, 6, 10, 16].includes(settings.ai.maxConcurrency)
    ? String(settings.ai.maxConcurrency)
    : "";

  return (
    <div className="flex flex-col gap-6">
      {/* Page Title */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="m-0 font-medium" style={{ fontSize: 15.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            模型与账号
          </h2>
          <p className="mt-0.5 mb-0" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            按平台统一管理本机登录账号与实时额度，点击账号查看详情与绑定 Bot
          </p>
        </div>
        <Button size="xs" variant="ghost" onClick={() => onReload(true)} disabled={loading}>
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> 刷新状态
        </Button>
      </div>

      {/* Compact Global Ban-Risk Environment Health Bar (Pure White Hairline) */}
      <div
        className="flex flex-col rounded-[12px] px-4 py-3"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => (globalRisk ? setGlobalRiskExpanded((v) => !v) : void handleRunGlobalRiskCheck())}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left outline-none"
          >
            {(() => {
              const lvl = globalRisk?.overallLevel ?? null;
              const color =
                lvl === "high"
                  ? "var(--status-danger)"
                  : lvl === "medium"
                    ? "var(--status-warning)"
                    : lvl === "low"
                      ? "var(--status-online)"
                      : "var(--ink-muted)";
              return (
                <>
                  {lvl === "high" ? (
                    <ShieldAlert size={15} className="shrink-0" style={{ color }} />
                  ) : lvl === "low" ? (
                    <ShieldCheck size={15} className="shrink-0" style={{ color }} />
                  ) : (
                    <Shield size={15} className="shrink-0" style={{ color }} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                        {lvl === "high"
                          ? "封号环境检测 · 存在高风险账号"
                          : lvl === "medium"
                            ? "封号环境检测 · 存在中等风险"
                            : lvl === "low"
                              ? "封号环境检测 · 全部健康"
                              : "封号环境检测（Claude / Codex / AGY）"}
                      </span>
                      {globalRisk ? (
                        <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                          高 {globalRisk.highRiskCount} · 中 {globalRisk.mediumRiskCount} · 低 {globalRisk.lowRiskCount}
                        </span>
                      ) : null}
                    </div>
                    <div className="truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      {globalRisk && globalRisk.results.length > 0
                        ? globalRisk.results
                            .slice(0, 3)
                            .map((r) => `${r.label} (${r.level === "high" ? "高" : r.level === "medium" ? "中" : "低"})`)
                            .join(" · ")
                        : "检测出口 IP 与地区、IP 漂移、同引擎多号隔离、额度薅满与连轴转特征"}
                    </div>
                  </div>
                  {globalRisk ? (
                    globalRiskExpanded ? (
                      <ChevronDown size={14} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
                    ) : (
                      <ChevronRight size={14} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
                    )
                  ) : null}
                </>
              );
            })()}
          </button>
          <Button
            size="xs"
            variant="secondary"
            disabled={globalRiskLoading}
            onClick={() => void handleRunGlobalRiskCheck()}
          >
            {globalRiskLoading ? <Loader2 size={11.5} className="animate-spin" /> : <Shield size={11.5} />}
            {globalRiskLoading ? "检测中" : globalRisk ? "重新检测" : "一键检测"}
          </Button>
        </div>

        {globalRisk && globalRiskExpanded && globalRisk.results.length > 0 ? (
          <div
            className="mt-3 flex flex-col divide-y pt-1"
            style={{ borderTop: "0.5px solid var(--edge-hairline)", borderColor: "var(--edge-hairline)" }}
          >
            {globalRisk.results.map((r) => {
              const dotColor =
                r.level === "high"
                  ? "var(--status-danger)"
                  : r.level === "medium"
                    ? "var(--status-warning)"
                    : "var(--status-online)";
              const levelLabel = r.level === "high" ? "高风险" : r.level === "medium" ? "中风险" : "低风险";
              return (
                <div
                  key={r.accountId}
                  className="flex items-center justify-between gap-3 py-2"
                  style={{ borderColor: "var(--edge-hairline)" }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dotColor }} />
                      <span className="truncate font-medium" style={{ fontSize: 12, color: "var(--ink-primary)" }}>
                        {r.label}
                      </span>
                      {r.email ? (
                        <span className="truncate" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                          {r.email}
                        </span>
                      ) : null}
                    </div>
                    <div className="truncate pl-3" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                      {r.headline}
                    </div>
                  </div>
                  <div className="tp-tabular flex shrink-0 items-center gap-2">
                    <span style={{ fontSize: 11, fontWeight: 500, color: dotColor }}>
                      {levelLabel} · {r.score}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Section 1: Bound & Local CLI Engines (ChatGPT, Claude, Gemini, Grok + any bound API platform) */}
      <div className="flex flex-col gap-4">
        <div className="flex items-baseline justify-between px-0.5">
          <h3 className="m-0 font-medium" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-tertiary)", letterSpacing: "0.01em" }}>
            已绑定 / 本地 CLI 引擎
          </h3>
          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
            支持多账号隔离、额度保护与实时监控
          </span>
        </div>

        {platformSections.map((section) => {
          const isPanelOpen = connectPanelPlatform === section.id;
          const isDisconnected = section.accounts.length === 0;
          const isPollingHere = oauthPolling?.platformId === section.id;
          const isPostAuthHere = postAuthSetup?.platformId === section.id;
          const msg = platformFeedback?.platformId === section.id ? platformFeedback.text : null;
          const hasExistingLocalOAuth = section.accounts.some((a) => !a.account.apiKeyConfigured);
          const localOAuthBlockedBySingleLimit = false;
          void hasExistingLocalOAuth;

          const togglePlatformConnectPanel = () => {
            if (isPanelOpen) {
              if (isPollingHere && oauthPolling) {
                void cancelPendingOAuth(oauthPolling);
              }
              setPostAuthSetup((cur) => (cur?.platformId === section.id ? null : cur));
              setConnectPanelPlatform(null);
            } else {
              if (oauthPolling && oauthPolling.platformId !== section.id) {
                void cancelPendingOAuth(oauthPolling);
              }
              setPostAuthSetup(null);
              setConnectPanelPlatform(section.id);
              setConnectApiKey("");
              setPlatformFeedback(null);
            }
          };

          const renderPostAuthPanel = (insideCard: boolean) => {
            if (!isPostAuthHere || !postAuthSetup) return null;
            const showAutoRenewalReadonly =
              postAuthSetup.renewalDaySource === "auto" &&
              postAuthSetup.autoRenewalDay !== null &&
              !postAuthSetup.overrideAutoRenewal;

            return (
              <div
                className={cn(
                  "flex flex-col gap-3",
                  insideCard ? "px-3.5 py-3" : "rounded-[12px] px-3.5 py-3",
                )}
                style={{
                  background: "var(--bg-canvas)",
                  borderTop: insideCard ? "0.5px solid var(--edge-hairline)" : undefined,
                  border: insideCard ? undefined : "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    账号已连接 · 补充可选信息
                  </span>
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    随时可在账号详情中修改
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="flex flex-col gap-1">
                    <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                      账号名称
                    </span>
                    <input
                      autoFocus
                      type="text"
                      value={postAuthSetup.label}
                      onChange={(e) =>
                        setPostAuthSetup((prev) => (prev ? { ...prev, label: e.target.value } : prev))
                      }
                      placeholder={section.name}
                      className="tp-input"
                      style={{ height: 30, fontSize: 12 }}
                    />
                  </label>

                  <div className="flex flex-col gap-1">
                    <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                      月费与币种（可选）
                    </span>
                    <div className="flex items-center gap-1.5">
                      <div
                        className="inline-flex h-[30px] shrink-0 items-center rounded-[7px] p-0.5"
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        {(["USD", "CNY"] as const).map((cur) => {
                          const active = postAuthSetup.currency === cur;
                          return (
                            <button
                              key={cur}
                              type="button"
                              onClick={() =>
                                setPostAuthSetup((prev) => (prev ? { ...prev, currency: cur } : prev))
                              }
                              className="h-full rounded-[5px] border-0 px-2 cursor-pointer"
                              style={{
                                fontSize: 11,
                                fontWeight: active ? 500 : 400,
                                background: active ? "var(--ink-primary)" : "transparent",
                                color: active ? "var(--bg-canvas)" : "var(--ink-tertiary)",
                              }}
                            >
                              {cur}
                            </button>
                          );
                        })}
                      </div>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={postAuthSetup.monthlyCost}
                        onChange={(e) =>
                          setPostAuthSetup((prev) =>
                            prev ? { ...prev, monthlyCost: e.target.value } : prev,
                          )
                        }
                        placeholder={postAuthSetup.currency === "CNY" ? "如 100" : "如 20"}
                        className="tp-input tp-tabular min-w-0 flex-1"
                        style={{ height: 30, fontSize: 12 }}
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <span className="flex items-center justify-between gap-1" style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                      <span>续费日期（可选，每月 1–31 日）</span>
                      {showAutoRenewalReadonly ? (
                        <button
                          type="button"
                          onClick={() =>
                            setPostAuthSetup((prev) =>
                              prev ? { ...prev, overrideAutoRenewal: true } : prev,
                            )
                          }
                          className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
                          style={{ fontSize: 10.5, color: "var(--ink-muted)" }}
                        >
                          手动覆盖
                        </button>
                      ) : null}
                    </span>
                    {showAutoRenewalReadonly ? (
                      <div
                        className="tp-tabular flex h-[30px] items-center rounded-[7px] px-2.5"
                        style={{
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 11.5,
                          color: "var(--ink-secondary)",
                        }}
                      >
                        每月 {postAuthSetup.autoRenewalDay} 日 · 自动读取
                      </div>
                    ) : (
                      <input
                        type="number"
                        min={1}
                        max={31}
                        value={postAuthSetup.renewalDay}
                        onChange={(e) =>
                          setPostAuthSetup((prev) =>
                            prev ? { ...prev, renewalDay: e.target.value } : prev,
                          )
                        }
                        placeholder="如 15（留空不设）"
                        className="tp-input tp-tabular"
                        style={{ height: 30, fontSize: 12 }}
                      />
                    )}
                  </div>

                  <label className="flex flex-col gap-1">
                    <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                      独立代理 URL（可选）
                    </span>
                    <input
                      type="text"
                      value={postAuthSetup.proxyUrl}
                      onChange={(e) =>
                        setPostAuthSetup((prev) =>
                          prev ? { ...prev, proxyUrl: e.target.value } : prev,
                        )
                      }
                      placeholder="http://127.0.0.1:7890 或 socks5://..."
                      className="tp-input font-mono-code"
                      style={{ height: 30, fontSize: 11.5 }}
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    多账号同引擎可配不同代理隔离出口 IP，未配时自动串行防风控
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={savingPostAuth}
                      onClick={() => {
                        setPostAuthSetup(null);
                        setConnectPanelPlatform(null);
                      }}
                    >
                      跳过
                    </Button>
                    <Button
                      size="xs"
                      variant="primary"
                      disabled={savingPostAuth}
                      onClick={() => void handleSavePostAuthDetails()}
                    >
                      {savingPostAuth ? "保存中…" : "完成保存"}
                    </Button>
                  </div>
                </div>
              </div>
            );
          };

          const renderUnifiedConnectPanel = (insideCard: boolean) => {
            if (isPostAuthHere) {
              return renderPostAuthPanel(insideCard);
            }
            return (
              <div
                className={cn(
                  "flex flex-col divide-y",
                  insideCard ? "" : "overflow-hidden rounded-[12px]",
                )}
                style={{
                  background: "var(--bg-canvas)",
                  borderTop: insideCard ? "0.5px solid var(--edge-hairline)" : undefined,
                  border: insideCard ? undefined : "0.5px solid var(--edge-hairline)",
                  borderColor: "var(--edge-hairline)",
                }}
              >
                {/* Path 1: Direct Local OAuth Login (no pre-login form) */}
                <div
                  className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                  style={{ borderColor: "var(--edge-hairline)" }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Terminal size={13} style={{ color: "var(--ink-secondary)" }} className="shrink-0" />
                      <span
                        className="font-medium"
                        style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                      >
                        本机 OAuth 登录
                      </span>
                    </div>
                    <p
                      className="mt-0.5 mb-0"
                      style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                    >
                      {localOAuthBlockedBySingleLimit
                        ? "本机 Antigravity 仅支持单个本地 OAuth 账号，如需多账号请使用下方 API Key 直连"
                        : "直接拉起终端完成官方 OAuth，登录成功后可再配置名称、月费与独立代理"}
                    </p>
                  </div>
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={launchingOAuthFor === section.id || localOAuthBlockedBySingleLimit}
                    onClick={() => void handleOneClickOAuth(section)}
                  >
                    {launchingOAuthFor === section.id ? (
                      <Loader2 size={11.5} className="animate-spin" />
                    ) : (
                      <Terminal size={11.5} />
                    )}
                    <span>{launchingOAuthFor === section.id ? "启动中…" : "立即登录"}</span>
                  </Button>
                </div>

                {/* Path 2: API Key Direct */}
                <div
                  className="flex flex-col gap-2 px-3.5 py-2.5"
                  style={{ borderColor: "var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <KeyRound size={13} style={{ color: "var(--ink-secondary)" }} className="shrink-0" />
                      <span
                        className="font-medium"
                        style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                      >
                        API Key 直连
                      </span>
                    </div>
                    <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                      无需安装 CLI，密钥仅加密保存在本机
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={connectApiKey}
                      onChange={(e) => setConnectApiKey(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && void handleConnectApiKey(section)}
                      placeholder={section.keyPlaceholder}
                      className="tp-input font-mono-code flex-1"
                      style={{ height: 30, fontSize: 12 }}
                    />
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={!connectApiKey.trim() || savingConnectKey}
                      onClick={() => void handleConnectApiKey(section)}
                    >
                      {savingConnectKey ? "连接中…" : "连接"}
                    </Button>
                  </div>
                </div>
              </div>
            );
          };

          const renderPollingBanner = (insideCard: boolean) =>
            isPollingHere && oauthPolling ? (
              <div
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2",
                  insideCard ? "px-3.5 py-2" : "rounded-[10px] px-3 py-2",
                )}
                style={{
                  background: "var(--bg-canvas)",
                  borderTop: insideCard ? "0.5px solid var(--edge-hairline)" : undefined,
                  border: insideCard ? undefined : "0.5px solid var(--edge-hairline)",
                  fontSize: 11.5,
                  color: "var(--ink-secondary)",
                }}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 size={12} className="animate-spin shrink-0" />
                  <span>正在等待终端 OAuth 完成…（未完成前不会写入正式账号）</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => void checkOAuthPollOnce(oauthPolling)}
                  >
                    <RefreshCw size={11} /> 立即检测
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void cancelPendingOAuth(oauthPolling, "已取消登录并清理临时状态")}
                  >
                    取消
                  </Button>
                </div>
              </div>
            ) : null;

          if (isDisconnected) {
            return (
              <section
                key={section.id}
                className="flex flex-col overflow-hidden rounded-[12px]"
                style={{
                  background: "var(--bg-panel)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {/* Clean Disconnected Platform Card Header — zero fake account rows */}
                <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <BrandLogo slug={section.logoSlug} name={section.name} size={26} iconSize={15} />
                    <span
                      className="truncate font-medium"
                      style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                    >
                      {section.name}
                    </span>
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5"
                      style={{
                        fontSize: 10.5,
                        fontWeight: 500,
                        background: "var(--bg-subtle)",
                        color: "var(--ink-muted)",
                      }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ background: "var(--edge-strong)" }}
                      />
                      未连接
                    </span>
                  </div>

                  <Button
                    size="xs"
                    variant={isPanelOpen ? "secondary" : "primary"}
                    onClick={togglePlatformConnectPanel}
                  >
                    {isPanelOpen ? "收起" : "连接账号"}
                  </Button>
                </div>

                {isPanelOpen ? renderUnifiedConnectPanel(true) : null}
                {renderPollingBanner(true)}

                {msg && !isPollingHere ? (
                  <div
                    className="px-3.5 py-2"
                    style={{
                      fontSize: 11.5,
                      color: "var(--ink-secondary)",
                      background: "var(--bg-subtle)",
                      borderTop: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {msg}
                  </div>
                ) : null}
              </section>
            );
          }

          return (
            <section
              key={section.id}
              className="flex flex-col gap-2"
            >
              {/* Platform Header: Official BrandLogo + Name + Status + Add Account */}
              <div className="flex items-center justify-between gap-2 px-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  <BrandLogo slug={section.logoSlug} name={section.name} size={24} iconSize={14} />
                  <span className="font-medium" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    {section.name}
                  </span>
                  <span className="inline-flex items-center gap-1" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ background: section.ready ? "var(--status-online)" : "var(--edge-strong)" }}
                    />
                    {section.statusText}
                  </span>
                </div>

                <Button
                  size="xs"
                  variant={isPanelOpen ? "secondary" : "ghost"}
                  onClick={togglePlatformConnectPanel}
                >
                  {isPanelOpen ? "收起" : (
                    <>
                      <Plus size={12} /> 添加账号
                    </>
                  )}
                </Button>
              </div>

              {/* Single-Layer Account Rows */}
              <div
                className="flex flex-col divide-y overflow-hidden rounded-[12px]"
                style={{
                  background: "var(--bg-panel)",
                  border: "0.5px solid var(--edge-hairline)",
                  borderColor: "var(--edge-hairline)",
                }}
              >
                {section.accounts.map((item) => {
                  const summary = buildCompactQuotaSummary(item.engine.engine, item.quota, item.isConnected);
                  const planTag = resolveAccountPlanTag(item.engine, item.account, item.quota);
                  const billingBadge = formatBillingBadge(item.account);
                  const hasSecondRow = Boolean(planTag || billingBadge || summary.modelPills.length > 0);

                  return (
                    <button
                      key={`${item.engine.engine}:${item.account.id}`}
                      type="button"
                      onClick={() =>
                        setDetailTarget({
                          engineId: item.engine.engine,
                          accountId: item.account.id,
                        })
                      }
                      className="flex w-full flex-col border-0 bg-transparent px-3.5 py-3 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                      style={{ borderColor: "var(--edge-hairline)" }}
                    >
                      {/* Row 1: Identity + Primary Quota */}
                      <div className="flex w-full items-center justify-between gap-3">
                        <div className="min-w-0 flex-1 flex items-center gap-2">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{
                              background: !item.isConnected
                                ? "var(--edge-strong)"
                                : summary.isLow
                                  ? "var(--status-warning)"
                                  : "var(--status-online)",
                            }}
                          />
                          <span
                            className="font-semibold text-[13.5px] text-[var(--ink-primary)] shrink-0 whitespace-nowrap"
                          >
                            {item.displayName}
                          </span>
                          {item.account.email?.trim() ? (
                            <span
                              className="text-[12px] text-[var(--ink-tertiary)] truncate min-w-0"
                              title={item.account.email.trim()}
                            >
                              {item.account.email.trim()}
                            </span>
                          ) : null}
                          {item.isActive ? (
                            <span
                              className="shrink-0 rounded-full px-2 py-0.5 font-medium"
                              style={{
                                background: "var(--bg-elevated)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-secondary)",
                                fontSize: 10.5,
                                fontWeight: 500,
                              }}
                            >
                              当前默认
                            </span>
                          ) : null}
                        </div>

                        <div className="shrink-0 flex items-center gap-2.5">
                          <span
                            className="tp-tabular whitespace-nowrap"
                            style={{
                              fontSize: 11.5,
                              fontWeight: summary.isLow ? 500 : 400,
                              color: !item.isConnected
                                ? "var(--ink-muted)"
                                : summary.isLow
                                  ? "var(--status-warning)"
                                  : "var(--ink-tertiary)",
                            }}
                          >
                            {summary.text}
                          </span>
                          {summary.bars.length > 0 ? (
                            <div
                              className={cn(
                                "grid w-[64px] shrink-0 gap-1",
                                summary.bars.length > 1 ? "grid-cols-2" : "grid-cols-1",
                              )}
                            >
                              {summary.bars.map((bar, idx) => (
                                <div
                                  key={idx}
                                  className="h-[3.5px] w-full overflow-hidden rounded-full"
                                  style={{ background: "var(--bg-subtle)" }}
                                >
                                  <div
                                    className="h-full rounded-full transition-all duration-300"
                                    style={{
                                      width: `${bar.pct}%`,
                                      background:
                                        bar.pct <= 20
                                          ? "var(--status-warning)"
                                          : bar.secondary
                                            ? "var(--ink-secondary)"
                                            : "var(--ink-primary)",
                                    }}
                                  />
                                </div>
                              ))}
                            </div>
                          ) : null}
                          <ChevronRight size={14} style={{ color: "var(--ink-muted)" }} className="shrink-0" />
                        </div>
                      </div>

                      {/* Row 2: Tier, Billing & Detailed Quota Pills */}
                      {hasSecondRow ? (
                        <div className="mt-2 pl-4 flex flex-wrap items-center gap-1.5">
                          {planTag ? (
                            <span
                              className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 font-medium"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-secondary)",
                                fontSize: 10.5,
                                fontWeight: 500,
                              }}
                            >
                              {planTag}
                            </span>
                          ) : null}
                          {billingBadge ? (
                            <span
                              className="tp-tabular inline-flex shrink-0 items-center rounded-full px-2 py-0.5"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-tertiary)",
                                fontSize: 10.5,
                                fontWeight: 400,
                              }}
                            >
                              {billingBadge}
                            </span>
                          ) : null}
                          {summary.modelPills.map((mp) => {
                            const tier = getQuotaTierColor(mp.leftPct);
                            const tooltip = `${mp.name}: 剩余 ${mp.leftPct}%${mp.resetLabel ? ` · 重置: ${mp.resetLabel}` : ""}`;
                            return (
                              <span
                                key={mp.name}
                                title={tooltip}
                                className="tp-tabular inline-flex items-center gap-1.5 rounded-full px-2 py-0.5"
                                style={{
                                  fontSize: 10.5,
                                  background: tier.bg,
                                  border: `0.5px solid ${tier.border}`,
                                  color: "var(--ink-secondary)",
                                }}
                              >
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{ background: tier.bar }}
                                />
                                <span className="max-w-[160px] truncate" style={{ color: "var(--ink-primary)", fontWeight: 500 }}>
                                  {mp.name}
                                </span>
                                <span style={{ color: tier.fg, fontWeight: 600 }}>剩余 {mp.leftPct}%</span>
                                <span
                                  className="inline-block h-[3px] w-7 overflow-hidden rounded-full"
                                  style={{ background: "var(--bg-subtle)" }}
                                >
                                  <span
                                    className="block h-full rounded-full"
                                    style={{ width: `${mp.leftPct}%`, background: tier.bar }}
                                  />
                                </span>
                              </span>
                            );
                          })}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {/* Unified 2-Path Connect Panel for 2nd+ Accounts */}
              {isPanelOpen ? renderUnifiedConnectPanel(false) : null}
              {renderPollingBanner(false)}

              {msg && !isPollingHere ? (
                <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", paddingLeft: 4 }}>{msg}</div>
              ) : null}
            </section>
          );
        })}

        {/* Bound API Engines promoted directly into Section 1 */}
        {boundApiItems.length > 0 ? (
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-0.5">
              <span className="font-medium" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                已绑定 API 平台（{boundApiItems.length}）
              </span>
              <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                点击查看额度保护与热力图
              </span>
            </div>
            <div
              className="flex flex-col divide-y overflow-hidden rounded-[12px]"
              style={{
                background: "var(--bg-panel)",
                border: "0.5px solid var(--edge-hairline)",
                borderColor: "var(--edge-hairline)",
              }}
            >
              {boundApiItems.map((item) => {
                const isEditing = editingApiEngine === item.spec.engine;
                const billingBadge = formatBillingBadge(item.account);
                const rowFeedback = apiFeedback?.engine === item.spec.engine ? apiFeedback : null;

                return (
                  <div
                    key={item.spec.engine}
                    className="flex flex-col"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-[var(--bg-hover)]">
                      <button
                        type="button"
                        onClick={() =>
                          setDetailTarget({
                            engineId: item.engine.engine,
                            accountId: item.account.id,
                          })
                        }
                        className="flex min-w-0 flex-1 items-center gap-3 border-0 bg-transparent p-0 text-left cursor-pointer outline-none focus:outline-none"
                      >
                        <BrandLogo slug={item.spec.logoSlug} name={item.spec.name} size={26} iconSize={15} />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className="truncate font-medium"
                              style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                            >
                              {item.spec.name}
                            </span>
                            {item.account.email?.trim() ? (
                              <span
                                className="max-w-[190px] truncate"
                                title={item.account.email.trim()}
                                style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                              >
                                {item.account.email.trim()}
                              </span>
                            ) : null}
                            <span
                              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 500,
                                background: "color-mix(in srgb, var(--status-online) 10%, transparent)",
                                color: "var(--status-online)",
                              }}
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ background: "var(--status-online)" }}
                              />
                              已连接
                            </span>
                            {billingBadge ? (
                              <span
                                className="tp-tabular rounded-full px-2 py-0.5"
                                style={{
                                  fontSize: 10.5,
                                  background: "var(--bg-subtle)",
                                  color: "var(--ink-tertiary)",
                                }}
                              >
                                {billingBadge}
                              </span>
                            ) : null}
                          </div>
                          <div
                            className="font-mono-code mt-0.5 truncate"
                            style={{ fontSize: 11, color: "var(--ink-muted)" }}
                            title={item.effectiveBaseUrl}
                          >
                            {item.effectiveModel} · {item.effectiveBaseUrl}
                          </div>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="xs"
                          variant={isEditing ? "secondary" : "ghost"}
                          onClick={() => handleOpenApiEditor(item)}
                        >
                          <KeyRound size={11.5} />
                          {isEditing ? "收起" : "更新 Key"}
                        </Button>
                        <button
                          type="button"
                          aria-label={`查看 ${item.spec.name} 账号详情`}
                          onClick={() =>
                            setDetailTarget({
                              engineId: item.engine.engine,
                              accountId: item.account.id,
                            })
                          }
                          className="tp-icon-btn tp-icon-btn-sm shrink-0"
                          style={{ color: "var(--ink-muted)" }}
                        >
                          <ChevronRight size={14} />
                        </button>
                      </div>
                    </div>

                    {isEditing ? (
                      <div
                        className="flex flex-col gap-2.5 px-3.5 py-3"
                        style={{
                          background: "var(--bg-canvas)",
                          borderTop: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <label className="flex flex-col gap-1 sm:col-span-1">
                            <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                              API Key
                            </span>
                            <input
                              autoFocus
                              type="password"
                              value={apiDraftKey}
                              onChange={(e) => setApiDraftKey(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && void handleSaveOfficialApi(item)}
                              placeholder="留空保持现有 Key"
                              className="tp-input font-mono-code"
                              style={{ height: 30, fontSize: 12, background: "var(--bg-elevated)" }}
                            />
                          </label>
                          <label className="flex flex-col gap-1 sm:col-span-1">
                            <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                              Base URL
                            </span>
                            <input
                              type="text"
                              value={apiDraftBaseUrl}
                              onChange={(e) => setApiDraftBaseUrl(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && void handleSaveOfficialApi(item)}
                              placeholder={item.spec.defaultBaseUrl}
                              className="tp-input font-mono-code"
                              style={{ height: 30, fontSize: 11.5, background: "var(--bg-elevated)" }}
                            />
                          </label>
                          <label className="flex flex-col gap-1 sm:col-span-1">
                            <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                              默认模型
                            </span>
                            <input
                              type="text"
                              value={apiDraftModel}
                              onChange={(e) => setApiDraftModel(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && void handleSaveOfficialApi(item)}
                              placeholder={item.spec.defaultModel}
                              className="tp-input font-mono-code"
                              style={{ height: 30, fontSize: 12, background: "var(--bg-elevated)" }}
                            />
                          </label>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                            密钥仅加密保存在本机，支持任意兼容代理 Base URL
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={savingApiEngine}
                              onClick={() => setEditingApiEngine(null)}
                            >
                              取消
                            </Button>
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={savingApiEngine}
                              onClick={() => void handleSaveOfficialApi(item)}
                            >
                              {savingApiEngine ? "保存中…" : "保存配置"}
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : null}

                    {rowFeedback ? (
                      <div
                        className="px-3.5 py-1.5"
                        style={{
                          fontSize: 11.5,
                          background: "var(--bg-subtle)",
                          borderTop: "0.5px solid var(--edge-hairline)",
                          color: rowFeedback.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)",
                        }}
                      >
                        {rowFeedback.text}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* Section 2: More API Platforms (Collapsible, quiet below + OpenCode Harness Status Badge) */}
        <section className="flex flex-col gap-2.5 pt-1">
          {/* Compact On-Demand API Harness (OpenCode) Indicator */}
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5"
            style={{
              background: "var(--bg-panel)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <div
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: openCodeInstalled ? "var(--status-online)" : "var(--ink-secondary)",
                }}
              >
                <Terminal size={13} />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    API Harness (OpenCode)
                  </span>
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 500,
                      background: openCodeInstalled
                        ? "color-mix(in srgb, var(--status-online) 10%, transparent)"
                        : "var(--bg-subtle)",
                      color: openCodeInstalled ? "var(--status-online)" : "var(--ink-secondary)",
                    }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        background: openCodeInstalled ? "var(--status-online)" : "var(--edge-strong)",
                      }}
                    />
                    <span>{openCodeInstalled ? "已安装" : "按需自动安装"}</span>
                  </span>
                </div>
                <div
                  className="mt-0.5 truncate"
                  title={openCodeBinaryPath ?? undefined}
                  style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                >
                  {openCodeFeedback
                    ? openCodeFeedback.text
                    : openCodeInstalled
                      ? openCodeBinaryPath
                        ? `已就绪 · ${openCodeBinaryPath}`
                        : "已安装，绑定纯 API 模型时自动启用完整工程工具能力"
                      : "按需自动安装（仅在绑定纯 API 模型时启用）"}
                </div>
              </div>
            </div>

            {!openCodeInstalled ? (
              <Button
                size="xs"
                variant="secondary"
                disabled={openCodeInstalling}
                onClick={() => void handleInstallOpenCodeHarness()}
              >
                {openCodeInstalling ? (
                  <Loader2 size={11.5} className="animate-spin" />
                ) : (
                  <Download size={11.5} />
                )}
                <span>{openCodeInstalling ? "安装中…" : "立即安装 OpenCode"}</span>
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <button
              type="button"
              onClick={() => setShowMoreApiPlatforms((v) => !v)}
              className="flex items-center gap-1.5 border-0 bg-transparent p-0 cursor-pointer outline-none focus:outline-none"
            >
              {showMoreApiPlatforms ? (
                <ChevronDown size={13.5} style={{ color: "var(--ink-tertiary)" }} />
              ) : (
                <ChevronRight size={13.5} style={{ color: "var(--ink-tertiary)" }} />
              )}
              <h3
                className="m-0 font-medium"
                style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)", letterSpacing: "0.01em" }}
              >
                更多 API 平台
              </h3>
              <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                {unboundApiItems.length} 个未绑定
              </span>
            </button>
          </div>

          {!showMoreApiPlatforms && unboundApiItems.length > 0 ? (
            <button
              type="button"
              onClick={() => setShowMoreApiPlatforms(true)}
              className="flex w-full items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer outline-none"
              style={{
                background: "var(--bg-panel)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {unboundApiItems.slice(0, 8).map((item) => (
                  <span
                    key={item.spec.engine}
                    className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 11,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <BrandLogo slug={item.spec.logoSlug} name={item.spec.name} iconSize={12} bare />
                    <span>{item.spec.name.split(" ")[0]}</span>
                  </span>
                ))}
                {unboundApiItems.length > 8 ? (
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    +{unboundApiItems.length - 8}
                  </span>
                ) : null}
              </div>
              <span className="shrink-0 text-[11.5px] font-medium" style={{ color: "var(--ink-secondary)" }}>
                展开配置
              </span>
            </button>
          ) : null}

          {showMoreApiPlatforms && unboundApiItems.length > 0 ? (
            <div
              className="flex flex-col divide-y overflow-hidden rounded-[12px]"
              style={{
                background: "var(--bg-panel)",
                border: "0.5px solid var(--edge-hairline)",
                borderColor: "var(--edge-hairline)",
              }}
            >
              {unboundApiItems.map((item) => {
                const isEditing = editingApiEngine === item.spec.engine;
                const rowFeedback = apiFeedback?.engine === item.spec.engine ? apiFeedback : null;

                return (
                  <div
                    key={item.spec.engine}
                    className="flex flex-col"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <BrandLogo slug={item.spec.logoSlug} name={item.spec.name} size={26} iconSize={15} />
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span
                            className="truncate font-medium"
                            style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {item.spec.name}
                          </span>
                          <span
                            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 500,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-muted)",
                            }}
                          >
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ background: "var(--edge-strong)" }}
                            />
                            未连接
                          </span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center">
                        <Button
                          size="xs"
                          variant={isEditing ? "secondary" : "primary"}
                          onClick={() => handleOpenApiEditor(item)}
                        >
                          {isEditing ? "收起" : "连接账号"}
                        </Button>
                      </div>
                    </div>

                    {isEditing ? (
                      <div
                        className="flex flex-col gap-2.5 px-3.5 py-3"
                        style={{
                          background: "var(--bg-canvas)",
                          borderTop: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <label className="flex flex-col gap-1 sm:col-span-1">
                            <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                              API Key
                            </span>
                            <input
                              autoFocus
                              type="password"
                              value={apiDraftKey}
                              onChange={(e) => setApiDraftKey(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && void handleSaveOfficialApi(item)}
                              placeholder={item.spec.keyPlaceholder}
                              className="tp-input font-mono-code"
                              style={{ height: 30, fontSize: 12, background: "var(--bg-elevated)" }}
                            />
                          </label>
                          <label className="flex flex-col gap-1 sm:col-span-1">
                            <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                              Base URL
                            </span>
                            <input
                              type="text"
                              value={apiDraftBaseUrl}
                              onChange={(e) => setApiDraftBaseUrl(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && void handleSaveOfficialApi(item)}
                              placeholder={item.spec.defaultBaseUrl}
                              className="tp-input font-mono-code"
                              style={{ height: 30, fontSize: 11.5, background: "var(--bg-elevated)" }}
                            />
                          </label>
                          <label className="flex flex-col gap-1 sm:col-span-1">
                            <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                              默认模型
                            </span>
                            <input
                              type="text"
                              value={apiDraftModel}
                              onChange={(e) => setApiDraftModel(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && void handleSaveOfficialApi(item)}
                              placeholder={item.spec.defaultModel}
                              className="tp-input font-mono-code"
                              style={{ height: 30, fontSize: 12, background: "var(--bg-elevated)" }}
                            />
                          </label>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                            密钥仅加密保存在本机，支持任意兼容代理 Base URL
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={savingApiEngine}
                              onClick={() => setEditingApiEngine(null)}
                            >
                              取消
                            </Button>
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={savingApiEngine}
                              onClick={() => void handleSaveOfficialApi(item)}
                            >
                              {savingApiEngine ? "保存中…" : "保存配置"}
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : null}

                    {rowFeedback ? (
                      <div
                        className="px-3.5 py-1.5"
                        style={{
                          fontSize: 11.5,
                          background: "var(--bg-subtle)",
                          borderTop: "0.5px solid var(--edge-hairline)",
                          color: rowFeedback.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)",
                        }}
                      >
                        {rowFeedback.text}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>

        {/* Quiet Collapsed Custom API / OpenAI API Disclosure */}
        <div className="pt-0.5">
          <button
            type="button"
            onClick={() => setShowCustomApi((v) => !v)}
            className="flex items-center gap-1 border-0 bg-transparent p-0 cursor-pointer outline-none focus:outline-none font-medium"
            style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-tertiary)" }}
          >
            {showCustomApi ? <ChevronDown size={13.5} /> : <ChevronRight size={13.5} />}
            <span>自定义 API（OpenAI 兼容接口 / 默认模型与 Base URL）</span>
          </button>

          {showCustomApi ? (
            <div
              className="mt-2.5 flex flex-col gap-3 rounded-[12px] p-4"
              style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="font-medium" style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                    默认引擎
                  </span>
                  <SelectMenu
                    value={configEngine}
                    onChange={onSelectEngine}
                    options={[
                      { value: "codex", label: "ChatGPT · CLI" },
                      { value: "claude", label: "Claude · Claude Code" },
                      { value: "gemini", label: "Gemini · CLI" },
                      { value: "openai", label: "ChatGPT · API" },
                      { value: "antigravity", label: "Gemini · Antigravity" },
                      { value: "grok", label: "Grok" },
                      { value: "deepseek", label: "DeepSeek" },
                      { value: "kimi", label: "Kimi (Moonshot)" },
                      { value: "qwen", label: "Qwen (通义千问)" },
                      { value: "glm", label: "GLM (智谱)" },
                      { value: "minimax", label: "MiniMax" },
                      { value: "muse", label: "Muse" },
                      { value: "step", label: "阶跃星辰 Step" },
                      { value: "hunyuan", label: "腾讯混元 HY" },
                      { value: "doubao", label: "豆包 Doubao" },
                    ]}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-medium" style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                    默认模型
                  </span>
                  <input
                    value={defaultModel}
                    onChange={(e) => onDefaultModelChange(e.target.value)}
                    placeholder="模型名"
                    className="tp-input"
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="font-medium" style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                    API Key
                  </span>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => onApiKeyChange(e.target.value)}
                    placeholder="留空保持不变"
                    className="tp-input"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-medium" style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                    Base URL
                  </span>
                  <input
                    value={baseUrl}
                    onChange={(e) => onBaseUrlChange(e.target.value)}
                    placeholder="可选"
                    className="tp-input"
                  />
                </label>
              </div>
              <div className="flex items-center justify-between pt-1">
                <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>{feedback ?? "密钥仅保存在本机"}</span>
                <Button size="xs" variant="primary" onClick={onSaveEngine} disabled={saving}>
                  {saving ? "保存中…" : "保存"}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <SettingsGroup
        title="本地模型引擎（Ollama / MLX / LM Studio）"
        hint={
          <button
            type="button"
            disabled={localModelsLoading}
            onClick={() => void loadLocalModels()}
            className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium cursor-pointer disabled:opacity-50"
            style={{ color: "var(--ink-secondary)" }}
          >
            <RefreshCw size={11.5} className={localModelsLoading ? "animate-spin" : undefined} />
            <span>{localModelsLoading ? "探测中…" : "刷新"}</span>
          </button>
        }
      >
        {(
          [
            {
              key: "ollama" as const,
              name: "Ollama",
              fallbackUrl: "http://127.0.0.1:11434",
              idleHint: "未检测到运行中的 Ollama，可在终端执行 ollama serve 启动",
            },
            {
              key: "localOpenAi" as const,
              name: "MLX / LM Studio（本地 OpenAI 兼容）",
              fallbackUrl: "http://127.0.0.1:1234/v1",
              idleHint: "未检测到本地 OpenAI 兼容端点（LM Studio / mlx_lm.server）",
            },
          ] as const
        ).map((item) => {
          const st = localModels?.[item.key];
          const reachable = Boolean(st?.reachable);
          const url = st?.baseUrl || item.fallbackUrl;
          const discovered = st?.models ?? [];
          return (
            <div key={item.key} className="flex flex-col gap-2 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {item.name}
                    </span>
                    <code
                      className="font-mono-code truncate rounded-[6px] px-1.5 py-0.5"
                      style={{
                        fontSize: 10.5,
                        background: "var(--bg-subtle)",
                        color: "var(--ink-tertiary)",
                      }}
                    >
                      {url}
                    </code>
                  </div>
                </div>
                <Badge tone={reachable ? "online" : "neutral"}>{reachable ? "已连接" : "未启动"}</Badge>
              </div>
              {discovered.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {discovered.map((m) => (
                    <span
                      key={m}
                      className="font-mono-code rounded-full px-2.5 py-0.5"
                      style={{
                        fontSize: 11,
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {m}
                    </span>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  {reachable ? "服务已连接，暂未发现已拉取的本地模型" : item.idleHint}
                </div>
              )}
            </div>
          );
        })}
      </SettingsGroup>

      <SettingsGroup
        title="运行环境与后台沙盒"
        hint="可在成员设置或聊天顶部随时切换执行环境"
      >
        {(
          [
            {
              id: "local_mac",
              label: "本机 macOS",
              defaultAvail: true,
              desc: "直接在当前 Mac 用户会话执行文件读写与 CLI 调用",
              Icon: Laptop,
            },
            {
              id: "linux_sandbox",
              label: "Linux 隔离沙盒",
              defaultAvail: false,
              desc: "Docker / OrbStack / Lima 容器状态检测 · 可让 Bot 在隔离容器内跑构建与命令",
              Icon: Box,
            },
            {
              id: "background_mac",
              label: "后台电脑会话",
              defaultAvail: true,
              desc: "独立后台工作目录与自动化窗口，不抢占当前鼠标键盘焦点",
              Icon: MonitorPlay,
            },
          ] as const
        ).map((meta) => {
          const live = environments.find((e) => e.id === meta.id);
          const ready = live ? live.available : meta.defaultAvail;
          const Icon = meta.Icon;
          return (
            <SettingsRow
              key={meta.id}
              title={
                <span className="inline-flex items-center gap-2 font-medium" style={{ fontWeight: 500 }}>
                  <Icon size={13.5} style={{ color: "var(--ink-secondary)" }} />
                  <span>{meta.label}</span>
                  {live?.runtimeName ? (
                    <span className="font-mono-code" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      ({live.runtimeName})
                    </span>
                  ) : null}
                </span>
              }
              description={live?.detail || meta.desc}
              control={<Badge tone={ready ? "online" : "neutral"}>{ready ? "已就绪" : "待启动容器"}</Badge>}
            />
          );
        })}
      </SettingsGroup>

      <SettingsGroup
        title="本地 CLI 自动更新"
        hint={
          <Button
            size="xs"
            variant="secondary"
            disabled={cliUpdateChecking || Boolean(cliUpdateUpgrading)}
            onClick={() => void handleCheckCliUpdates()}
          >
            <RefreshCw size={11.5} className={cliUpdateChecking ? "animate-spin" : undefined} />
            <span>{cliUpdateChecking ? "检查中…" : "检查更新"}</span>
          </Button>
        }
      >
        <SettingsRow
          title="空闲时自动更新本地 CLI"
          description="每 12 小时检测 codex 与 claude 新版本，仅在无活跃 AI 任务时自动升级并刷新模型缓存"
          control={
            <Switch
              checked={cliUpdateStatus?.enabled ?? true}
              onChange={(v) => void handleToggleCliAutoUpdate(v)}
            />
          }
        />
        {(
          [
            { id: "codex" as const, label: "Codex CLI", pkg: "@openai/codex" },
            { id: "claude" as const, label: "Claude Code CLI", pkg: "@anthropic-ai/claude-code" },
          ] as const
        ).map((item) => {
          const info = cliUpdateStatus?.perCli?.[item.id];
          const methodLabel =
            info?.method === "homebrew" ? "Homebrew" : info?.method === "npm" ? "npm" : null;
          const versionText = info?.current
            ? info.latest && info.updateAvailable
              ? `v${info.current} → v${info.latest}`
              : `v${info.current}`
            : info?.lastResult === "not_installed"
              ? "未安装"
              : "待检测";
          const isUpgradingThis = cliUpdateUpgrading === item.id || cliUpdateUpgrading === "all";
          return (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 py-2.5"
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <Terminal size={13} style={{ color: "var(--ink-secondary)" }} />
                <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                  {item.label}
                </span>
                <span
                  className="font-mono-code tp-tabular rounded-[6px] px-1.5 py-0.5"
                  style={{
                    fontSize: 11,
                    background: "var(--bg-subtle)",
                    color: info?.updateAvailable ? "var(--status-warning)" : "var(--ink-secondary)",
                  }}
                >
                  {versionText}
                </span>
                {methodLabel ? (
                  <span
                    className="font-mono-code rounded-[6px] px-1.5 py-0.5"
                    style={{
                      fontSize: 10.5,
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-tertiary)",
                    }}
                  >
                    {methodLabel}
                  </span>
                ) : null}
                {info?.lastResult === "deferred_busy" ? (
                  <span style={{ fontSize: 11, color: "var(--status-warning)" }}>
                    任务运行中，已延后
                  </span>
                ) : info?.lastResult === "error" && info.lastMessage ? (
                  <span className="truncate" style={{ fontSize: 11, color: "var(--status-danger)" }}>
                    {info.lastMessage}
                  </span>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {info?.updateAvailable ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={cliUpdateChecking || Boolean(cliUpdateUpgrading)}
                    onClick={() => void handleUpgradeCli(item.id)}
                  >
                    {isUpgradingThis ? <Loader2 size={11.5} className="animate-spin" /> : <Download size={11.5} />}
                    <span>{isUpgradingThis ? "更新中…" : "立即更新"}</span>
                  </Button>
                ) : (
                  <Badge
                    tone={
                      info?.lastResult === "upgraded" || info?.lastResult === "up_to_date"
                        ? "online"
                        : "neutral"
                    }
                  >
                    {info?.lastResult === "upgraded"
                      ? "已更新"
                      : info?.lastResult === "up_to_date"
                        ? "最新"
                        : info?.lastResult === "not_installed"
                          ? "未安装"
                          : "未检测"}
                  </Badge>
                )}
              </div>
            </div>
          );
        })}
        {cliUpdateFeedback ? (
          <div className="pb-2.5 pt-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
            {cliUpdateFeedback}
          </div>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title="运行策略">
        <SettingsRow
          title="单轮超时"
          description="单次 Bot 回复等待上限，超时后自动结束本轮"
          control={
            <SegmentedControl
              value={turnTimeoutKey}
              onChange={(v) => void onPatchSettings({ ai: { turnTimeoutSec: Number(v) } })}
              options={[
                { value: "300", label: "5 分钟" },
                { value: "600", label: "10 分钟" },
                { value: "1200", label: "20 分钟" },
                { value: "1800", label: "30 分钟" },
                { value: "0", label: "不限时" },
              ]}
            />
          }
        />
        <SettingsRow
          title="最大并发"
          description="同一时刻允许并行思考与回复的 Bot 上限（1–20）"
          control={
            <div className="flex items-center gap-2">
              <SegmentedControl
                value={concurrencyKey}
                onChange={(v) => {
                  const next = Number(v);
                  setConcurrencyDraft(String(next));
                  void onPatchSettings({ ai: { maxConcurrency: next } });
                }}
                options={[
                  { value: "3", label: "3" },
                  { value: "6", label: "6" },
                  { value: "10", label: "10" },
                  { value: "16", label: "16" },
                ]}
              />
              <input
                type="number"
                min={1}
                max={20}
                aria-label="自定义最大并发数（1 至 20）"
                value={concurrencyDraft}
                onChange={(e) => setConcurrencyDraft(e.target.value)}
                onBlur={commitCustomConcurrency}
                onKeyDown={(e) => e.key === "Enter" && commitCustomConcurrency()}
                className="tp-input font-mono-code tp-tabular text-center"
                style={{ width: 52, height: 30, fontSize: 12, padding: "0 6px" }}
              />
            </div>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="用量概览">
        <div className="flex items-center justify-between py-3">
          <div className="flex items-center gap-6">
            <div className="flex items-baseline gap-1.5">
              <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>总对话</span>
              <span className="font-mono-code font-medium" style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                {stats?.counts.threads ?? 0}
              </span>
            </div>
            <div className="flex items-baseline gap-1.5">
              <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>Bot 回复</span>
              <span className="font-mono-code font-medium" style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                {stats?.usage.botMessages ?? 0}
              </span>
            </div>
            <div className="flex items-baseline gap-1.5">
              <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>在线 Bot</span>
              <span className="font-mono-code font-medium" style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                {stats?.usage.activeBots ?? 0}
              </span>
            </div>
          </div>
          <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
            累计 {stats?.usage.totalMessages ?? 0} 条消息
          </span>
        </div>
      </SettingsGroup>

      <SettingsGroup title="调试">
        <SettingsRow
          title="1 秒节奏预览模式"
          description="1 秒接单 → 1 秒思考 → 1 秒回复，用于体验聊天气氛"
          control={
            <Switch
              checked={settings.ai.cadencePreview}
              onChange={(v) => void onPatchSettings({ ai: { cadencePreview: v } })}
            />
          }
        />
      </SettingsGroup>

      <AccountDetailModal
        open={Boolean(detailTarget && activeDetailSelection.engine && activeDetailSelection.account)}
        engine={activeDetailSelection.engine}
        account={activeDetailSelection.account}
        allEngines={engines}
        onClose={() => setDetailTarget(null)}
        onUpdated={() => onReload(true)}
      />
    </div>
  );
}
