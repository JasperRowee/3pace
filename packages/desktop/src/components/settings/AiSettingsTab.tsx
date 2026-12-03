import type {
  AiEngineId,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
  ModelFamily,
  RuntimeEnvironmentStatus,
} from "@3pace/shared";
import { Badge, Button, SegmentedControl, SelectMenu, Switch, cn } from "@3pace/ui";
import { Box, Check, ChevronDown, ChevronRight, Laptop, MonitorPlay, Plus, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi, type StorageAndUsageStatsClient, type UserSettingsClient } from "../../lib/api.ts";
import { ModelFamilyIcon } from "../../views/messages/ComposerControls.tsx";
import {
  AccountDetailModal,
  clampQuotaPct,
  hasLiveQuotaSignal,
  isGeminiFamilyEngine,
  normalizeAccountDisplayName,
  resolveUnifiedEngineQuota,
} from "../AccountDetailModal.tsx";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

interface PlatformAccountItem {
  engine: EngineAccountStatus;
  account: EngineAccountProfile;
  displayName: string;
  isActive: boolean;
  isConnected: boolean;
  quota?: EngineQuotaReading;
}

interface PlatformSection {
  id: "chatgpt" | "claude" | "gemini" | "openai";
  name: string;
  family: ModelFamily;
  addEngineId: AiEngineId;
  ready: boolean;
  statusText: string;
  accounts: PlatformAccountItem[];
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

function buildCompactQuotaSummary(
  engine: AiEngineId,
  quota: EngineQuotaReading | undefined,
  connected: boolean,
): {
  text: string;
  bars: Array<{ pct: number; secondary?: boolean }>;
  isLow: boolean;
} {
  if (!quota) {
    return {
      text: connected ? "已就绪" : "待登录",
      bars: [],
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
  const modelAvgLeft =
    relevantModels.length > 0
      ? clampQuotaPct(relevantModels.reduce((sum, m) => sum + m.leftPct, 0) / relevantModels.length)
      : null;

  const bars: Array<{ pct: number; secondary?: boolean }> = [];
  let text = "";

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
  } else if ((quota.turnsToday ?? 0) > 0) {
    text = `今日 ${quota.turnsToday} 轮`;
  } else {
    text = connected ? "已就绪" : "待登录";
  }

  const isLow =
    (fiveHourLeft !== null && fiveHourLeft <= 20) ||
    (sevenDayLeft !== null && sevenDayLeft <= 20) ||
    (modelAvgLeft !== null && modelAvgLeft <= 20) ||
    quota.status === "warning" ||
    quota.status === "rerouted";

  return { text, bars, isLow };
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
  onReload: () => void;
  onSelectEngine: (eng: string) => void;
  onApiKeyChange: (v: string) => void;
  onBaseUrlChange: (v: string) => void;
  onDefaultModelChange: (v: string) => void;
  onSaveEngine: () => void;
  onPatchSettings: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [showCustomApi, setShowCustomApi] = useState(false);
  const [fallbackModel, setFallbackModel] = useState(settings.ai.fallbackModel);
  const [savedFallback, setSavedFallback] = useState(false);

  // Add-account inline form state
  const [addingForPlatform, setAddingForPlatform] = useState<PlatformSection["id"] | null>(null);
  const [newAccLabel, setNewAccLabel] = useState("");
  const [newAccKey, setNewAccKey] = useState("");
  const [creatingAcc, setCreatingAcc] = useState(false);
  const [platformFeedback, setPlatformFeedback] = useState<{ platformId: PlatformSection["id"]; text: string } | null>(null);

  // Shared AccountDetailModal selection
  const [detailTarget, setDetailTarget] = useState<{ engineId: AiEngineId; accountId: string } | null>(null);

  const [environments, setEnvironments] = useState<RuntimeEnvironmentStatus[]>([]);

  useEffect(() => {
    setFallbackModel(settings.ai.fallbackModel);
  }, [settings.ai.fallbackModel]);

  useEffect(() => {
    let active = true;
    void desktopApi.fetchSystemPermissions().then((res) => {
      if (active && res.environments.length > 0) {
        setEnvironments(res.environments);
      }
    });
    return () => {
      active = false;
    };
  }, []);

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

      return normalized.map((acc) => {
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
        const displayName = normalizeAccountDisplayName(
          eng.engine,
          acc.label || (acc.isDefault ? eng.accountName : undefined),
          acc.isDefault,
        );
        return {
          engine: eng,
          account: acc,
          displayName,
          isActive,
          isConnected,
          quota,
        };
      });
    };

    const sections: PlatformSection[] = [];

    // 1. ChatGPT (codex)
    const codexEng = byEngine.get("codex") ?? makeFallbackEngine("codex", "ChatGPT");
    sections.push({
      id: "chatgpt",
      name: "ChatGPT",
      family: "gpt",
      addEngineId: "codex",
      ready: codexEng.available,
      statusText: codexEng.available ? (codexEng.cliInstalled ? "CLI 已就绪" : "API 已连") : "未配置",
      accounts: buildSingleEngineAccounts(codexEng),
    });

    // 2. Claude (claude)
    const claudeEng = byEngine.get("claude") ?? makeFallbackEngine("claude", "Claude");
    sections.push({
      id: "claude",
      name: "Claude",
      family: "claude",
      addEngineId: "claude",
      ready: claudeEng.available,
      statusText: claudeEng.available ? (claudeEng.cliInstalled ? "CLI 已就绪" : "API 已连") : "未配置",
      accounts: buildSingleEngineAccounts(claudeEng),
    });

    // 3. Gemini (unified antigravity / gemini / antigravity-acp — single platform section, never duplicated)
    const agEng = byEngine.get("antigravity");
    const geminiCliEng = byEngine.get("gemini");
    const agAcpEng = byEngine.get("antigravity-acp");
    const geminiCandidates = [agEng, geminiCliEng, agAcpEng].filter(
      (item): item is EngineAccountStatus => Boolean(item),
    );
    const primaryGemini =
      geminiCandidates.find((e) => e.available && hasLiveQuotaSignal(e.quota)) ??
      geminiCandidates.find((e) => e.available) ??
      agEng ??
      geminiCliEng ??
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
        if (acc.isDefault) {
          if (addedDefaultGemini) continue;
          addedDefaultGemini = true;
          const quota = hasLiveQuotaSignal(acc.quota) ? acc.quota : unifiedGeminiQuota;
          const isConnected = Boolean(
            acc.authenticated ||
              acc.apiKeyConfigured ||
              anyGeminiAvailable ||
              anyGeminiApiKey ||
              hasLiveQuotaSignal(quota),
          );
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
      family: "gemini",
      addEngineId: primaryGemini.engine === "antigravity-acp" ? "antigravity" : primaryGemini.engine,
      ready: anyGeminiAvailable,
      statusText: anyGeminiAvailable ? (anyGeminiCliInstalled ? "CLI 已就绪" : "API 已连") : "未配置",
      accounts: geminiAccountItems,
    });

    // 4. OpenAI API — only show in main list if explicitly configured with API key or custom accounts
    const openaiEng = byEngine.get("openai");
    const hasConfiguredOpenAi = Boolean(
      openaiEng &&
        (openaiEng.apiKeyConfigured ||
          (openaiEng.accounts?.some((a) => !a.isDefault || a.apiKeyConfigured) ?? false)),
    );
    if (openaiEng && hasConfiguredOpenAi) {
      sections.push({
        id: "openai",
        name: "OpenAI API",
        family: "gpt",
        addEngineId: "openai",
        ready: openaiEng.available,
        statusText: openaiEng.available ? "API 已连" : "已配置",
        accounts: buildSingleEngineAccounts(openaiEng),
      });
    }

    return sections;
  }, [engines]);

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
    const eng = engines.find((e) => e.engine === detailTarget.engineId) ?? null;
    const acc = eng?.accounts?.find((a) => a.id === detailTarget.accountId) ?? null;
    return { engine: eng, account: acc };
  }, [detailTarget, platformSections, engines]);

  const saveFallback = async () => {
    const trimmed = fallbackModel.trim();
    if (trimmed === settings.ai.fallbackModel) return;
    await onPatchSettings({ ai: { fallbackModel: trimmed } });
    setSavedFallback(true);
    setTimeout(() => setSavedFallback(false), 1400);
  };

  const handleAddAccount = async (section: PlatformSection) => {
    const label = newAccLabel.trim();
    if (!label || creatingAcc) return;
    setCreatingAcc(true);
    setPlatformFeedback(null);
    try {
      const res = await desktopApi.addEngineAccount({
        engine: section.addEngineId,
        label,
        apiKey: newAccKey.trim() || undefined,
        setDefault: true,
      });
      if (res.ok) {
        setNewAccLabel("");
        setNewAccKey("");
        setAddingForPlatform(null);
        setPlatformFeedback({
          platformId: section.id,
          text: newAccKey.trim()
            ? `已添加账号「${label}」并保存独立 API Key`
            : `已创建隔离账号「${label}」，点击该账号即可完成终端登录`,
        });
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReload();
      } else {
        setPlatformFeedback({ platformId: section.id, text: res.error ?? "创建账号失败" });
      }
    } finally {
      setCreatingAcc(false);
    }
  };

  const timeoutKey = String(
    [30, 90, 180].reduce((best, cur) =>
      Math.abs(cur - settings.ai.groupTimeoutSec) < Math.abs(best - settings.ai.groupTimeoutSec) ? cur : best,
    ),
  );

  const concurrencyKey = String(
    [1, 3, 5].reduce((best, cur) =>
      Math.abs(cur - settings.ai.maxConcurrency) < Math.abs(best - settings.ai.maxConcurrency) ? cur : best,
    ),
  );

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
        <Button size="xs" variant="ghost" onClick={onReload} disabled={loading}>
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> 刷新状态
        </Button>
      </div>

      {/* Official Platform Account Groups (Single-Layer Rows) */}
      <div className="flex flex-col gap-4">
        {platformSections.map((section) => {
          const isAddingHere = addingForPlatform === section.id;
          const msg = platformFeedback?.platformId === section.id ? platformFeedback.text : null;

          return (
            <section
              key={section.id}
              className="flex flex-col gap-2"
            >
              {/* Platform Header: Logo + Platform Name + Subtle Status + Add Account (NO duplicate progress bar) */}
              <div className="flex items-center justify-between gap-2 px-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px]"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <ModelFamilyIcon family={section.family} size={13.5} />
                  </span>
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
                  variant="ghost"
                  onClick={() => {
                    setAddingForPlatform(isAddingHere ? null : section.id);
                    setNewAccLabel("");
                    setNewAccKey("");
                  }}
                >
                  <Plus size={12} /> 添加账号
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
                      className="flex w-full items-center justify-between gap-3 border-0 bg-transparent px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                      style={{ borderColor: "var(--edge-hairline)" }}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{
                            background: !item.isConnected
                              ? "var(--edge-strong)"
                              : summary.isLow
                                ? "var(--status-warning)"
                                : "var(--status-online)",
                          }}
                        />
                        <span
                          className="truncate font-medium"
                          style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                        >
                          {item.displayName}
                        </span>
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
                        {item.quota?.planLabel ? (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 font-medium"
                            style={{
                              background: "var(--bg-subtle)",
                              color: "var(--ink-tertiary)",
                              fontSize: 10.5,
                              fontWeight: 500,
                            }}
                          >
                            {item.quota.planLabel}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-3">
                        <div className="flex items-center gap-2.5">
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
                        </div>

                        <ChevronRight size={14} style={{ color: "var(--ink-muted)" }} className="shrink-0" />
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Inline Add Account Form */}
              {isAddingHere ? (
                <div
                  className="flex flex-col gap-2.5 rounded-[12px] p-3"
                  style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      autoFocus
                      type="text"
                      value={newAccLabel}
                      onChange={(e) => setNewAccLabel(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && void handleAddAccount(section)}
                      placeholder="账号备注（如：工作号 / 备用号）"
                      className="tp-input"
                      style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
                    />
                    <input
                      type="password"
                      value={newAccKey}
                      onChange={(e) => setNewAccKey(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && void handleAddAccount(section)}
                      placeholder="可选 API Key（留空则走终端登录）"
                      className="tp-input font-mono-code"
                      style={{ height: 32, fontSize: 12, background: "var(--bg-elevated)" }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                      将为该账号分配独立 CLI Profile 目录，互不串号
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => setAddingForPlatform(null)}
                        disabled={creatingAcc}
                      >
                        取消
                      </Button>
                      <Button
                        size="xs"
                        variant="primary"
                        disabled={!newAccLabel.trim() || creatingAcc}
                        onClick={() => void handleAddAccount(section)}
                      >
                        {creatingAcc ? "添加中…" : "确认添加"}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}

              {msg ? (
                <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", paddingLeft: 4 }}>{msg}</div>
              ) : null}
            </section>
          );
        })}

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
                      { value: "codex", label: "ChatGPT (Codex CLI)" },
                      { value: "claude", label: "Claude (Claude Code)" },
                      { value: "gemini", label: "Gemini" },
                      { value: "openai", label: "OpenAI API" },
                      { value: "antigravity", label: "Gemini (Antigravity)" },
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

      <SettingsGroup title="运行策略">
        <SettingsRow
          title="回退模型"
          description="主引擎超时或限流时自动切换的备用模型"
          control={
            <div className="flex items-center gap-2">
              {savedFallback ? (
                <span className="flex items-center gap-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  <Check size={12} /> 已保存
                </span>
              ) : null}
              <input
                value={fallbackModel}
                onChange={(e) => setFallbackModel(e.target.value)}
                onBlur={() => void saveFallback()}
                onKeyDown={(e) => e.key === "Enter" && void saveFallback()}
                placeholder="如 gpt-4o-mini"
                className="tp-input font-mono-code"
                style={{ width: 184, height: 32, fontSize: 12 }}
              />
            </div>
          }
        />
        <SettingsRow
          title="群聊单轮超时（秒）"
          description="单次 Bot 回复等待上限，超时后自动结束本轮"
          control={
            <SegmentedControl
              value={timeoutKey}
              onChange={(v) => void onPatchSettings({ ai: { groupTimeoutSec: Number(v) } })}
              options={[
                { value: "30", label: "30s" },
                { value: "90", label: "90s" },
                { value: "180", label: "180s" },
              ]}
            />
          }
        />
        <SettingsRow
          title="最大并发 Bot 数"
          description="群聊中同一时刻允许并行思考与回复的 Bot 上限"
          control={
            <SegmentedControl
              value={concurrencyKey}
              onChange={(v) => void onPatchSettings({ ai: { maxConcurrency: Number(v) } })}
              options={[
                { value: "1", label: "1" },
                { value: "3", label: "3" },
                { value: "5", label: "5" },
              ]}
            />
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
        onUpdated={onReload}
      />
    </div>
  );
}
