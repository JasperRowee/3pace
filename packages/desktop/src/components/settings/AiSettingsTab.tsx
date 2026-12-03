import type {
  AiEngineId,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
  RuntimeEnvironmentStatus,
} from "@3pace/shared";
import { Badge, Button, SegmentedControl, SelectMenu, Switch } from "@3pace/ui";
import { AlertTriangle, Box, Check, ChevronDown, ChevronRight, Laptop, MonitorPlay, Pencil, Plus, RefreshCw, Terminal, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi, type StorageAndUsageStatsClient, type UserSettingsClient } from "../../lib/api.ts";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

function clampPct(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val)));
}

function formatResetHint(raw?: string | null): string | null {
  if (!raw?.trim()) return null;
  const trimmed = raw.trim();
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return trimmed;
  const diffMin = Math.round((ms - Date.now()) / 60_000);
  if (diffMin <= 0) return "即将重置";
  if (diffMin < 60) return `${diffMin}m 后重置`;
  if (diffMin < 24 * 60) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return m > 0 ? `${h}h${m}m 后重置` : `${h}h 后重置`;
  }
  const d = Math.floor(diffMin / (24 * 60));
  const remH = Math.floor((diffMin % (24 * 60)) / 60);
  return remH > 0 ? `${d}天${remH}h 后重置` : `${d}天后重置`;
}

function hasLiveQuotaSignal(q?: EngineQuotaReading | null): boolean {
  if (!q) return false;
  if (q.fiveHourAvailable === true || q.sevenDayAvailable === true) return true;
  if (typeof q.fiveHourLeftPct === "number" || typeof q.sevenDayLeftPct === "number") return true;
  if (Array.isArray(q.modelQuotas) && q.modelQuotas.length > 0) return true;
  if (q.fiveHourAvailable === undefined && q.sevenDayAvailable === undefined) {
    return (q.fiveHourUsedPct ?? 0) > 0 || (q.weeklyUsedPct ?? 0) > 0;
  }
  return false;
}

function resolveUnifiedQuota(
  eng: EngineAccountStatus,
  allEngines: readonly EngineAccountStatus[],
): { quota?: EngineQuotaReading; sharedFromLabel?: string } {
  if (hasLiveQuotaSignal(eng.quota)) {
    return { quota: eng.quota };
  }
  const isGoogleSuite =
    eng.engine === "antigravity" || eng.engine === "antigravity-acp" || eng.engine === "gemini";
  if (isGoogleSuite) {
    const donor = allEngines.find(
      (other) =>
        other.engine !== eng.engine &&
        (other.engine === "antigravity" || other.engine === "antigravity-acp" || other.engine === "gemini") &&
        hasLiveQuotaSignal(other.quota),
    );
    if (donor?.quota) {
      return { quota: donor.quota, sharedFromLabel: donor.label };
    }
  }
  return { quota: eng.quota };
}

function QuotaMeterLine({
  quota,
  available = true,
  sharedFromLabel,
  compact = false,
}: {
  quota?: EngineQuotaReading;
  available?: boolean;
  sharedFromLabel?: string;
  compact?: boolean;
}) {
  if (!quota) {
    return (
      <div style={{ fontSize: compact ? 11 : 11.5, color: "var(--ink-muted)" }}>
        {available ? "按调用计费或待首次刷新额度" : "登录后自动同步实时额度"}
      </div>
    );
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
    ? clampPct(
        typeof quota.fiveHourLeftPct === "number"
          ? quota.fiveHourLeftPct
          : 100 - (quota.fiveHourUsedPct ?? 0),
      )
    : null;

  const sevenDayLeft = sevenDayAvail
    ? clampPct(
        typeof quota.sevenDayLeftPct === "number"
          ? quota.sevenDayLeftPct
          : 100 - (quota.weeklyUsedPct ?? 0),
      )
    : null;

  const modelQuotas = quota.modelQuotas ?? [];
  const modelAvgLeft =
    modelQuotas.length > 0
      ? clampPct(modelQuotas.reduce((sum, item) => sum + item.leftPct, 0) / modelQuotas.length)
      : null;
  const turns = quota.turnsToday ?? 0;
  const costUsd = (quota.estimatedCostUsd ?? 0).toFixed(2);

  const activeBars: Array<{ leftPct: number; secondary?: boolean }> = [];
  if (fiveHourLeft !== null && sevenDayLeft !== null) {
    activeBars.push({ leftPct: fiveHourLeft }, { leftPct: sevenDayLeft, secondary: true });
  } else if (fiveHourLeft !== null) {
    activeBars.push({ leftPct: fiveHourLeft });
  } else if (sevenDayLeft !== null) {
    activeBars.push({ leftPct: sevenDayLeft });
  } else if (modelAvgLeft !== null) {
    activeBars.push({ leftPct: modelAvgLeft });
  }

  const hasAnyWindow = activeBars.length > 0;

  const lowestLeft = Math.min(
    fiveHourLeft ?? 100,
    sevenDayLeft ?? 100,
    ...(modelQuotas.length > 0 ? modelQuotas.map((m) => clampPct(m.leftPct)) : [100]),
  );
  const isWarning =
    (hasAnyWindow && lowestLeft <= 20) || quota.status === "warning" || quota.status === "rerouted";

  if (!hasAnyWindow) {
    return (
      <div className="tp-tabular flex flex-wrap items-center gap-2" style={{ fontSize: compact ? 11 : 11.5 }}>
        <span style={{ color: "var(--ink-tertiary)" }}>
          {available ? "无固定窗口限额 / 实时额度待读取" : "尚未连接账号"}
        </span>
        {turns > 0 ? (
          <>
            <span style={{ color: "var(--ink-muted)" }}>·</span>
            <span style={{ color: "var(--ink-secondary)" }}>
              今日 {turns} 轮{Number(costUsd) > 0 ? ` · 约 $${costUsd}` : ""}
            </span>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="tp-tabular flex flex-wrap items-center gap-2" style={{ fontSize: compact ? 11 : 11.5 }}>
          {quota.planLabel ? (
            <span
              className="rounded-full px-1.5 py-0.5"
              style={{
                fontSize: 10,
                fontWeight: 600,
                background: "var(--bg-subtle)",
                color: "var(--ink-secondary)",
              }}
            >
              {quota.planLabel}
            </span>
          ) : null}

          {fiveHourLeft !== null ? (
            <span
              style={{
                fontWeight: 560,
                color: fiveHourLeft <= 20 ? "var(--status-warning)" : "var(--ink-primary)",
              }}
            >
              5h 剩余 {fiveHourLeft}%
              {formatResetHint(quota.fiveHourResetsAt) ? (
                <span style={{ fontWeight: 420, color: "var(--ink-muted)" }}>
                  {" "}
                  ({formatResetHint(quota.fiveHourResetsAt)})
                </span>
              ) : null}
            </span>
          ) : null}

          {fiveHourLeft !== null && sevenDayLeft !== null ? (
            <span style={{ color: "var(--ink-muted)" }}>·</span>
          ) : null}

          {sevenDayLeft !== null ? (
            <span
              style={{
                fontWeight: fiveHourLeft === null ? 560 : 480,
                color: sevenDayLeft <= 20 ? "var(--status-warning)" : "var(--ink-secondary)",
              }}
            >
              7天 剩余 {sevenDayLeft}%
              {formatResetHint(quota.sevenDayResetsAt) ? (
                <span style={{ fontWeight: 420, color: "var(--ink-muted)" }}>
                  {" "}
                  ({formatResetHint(quota.sevenDayResetsAt)})
                </span>
              ) : null}
            </span>
          ) : null}

          {modelQuotas.length > 0 && fiveHourLeft === null && sevenDayLeft === null ? (
            <span style={{ fontWeight: 550, color: "var(--ink-secondary)" }}>
              {modelQuotas
                .slice(0, 3)
                .map((mq) => `${mq.name} 剩余 ${clampPct(mq.leftPct)}%`)
                .join(" · ")}
            </span>
          ) : null}

          {turns > 0 ? (
            <>
              <span style={{ color: "var(--ink-muted)" }}>·</span>
              <span style={{ color: "var(--ink-tertiary)" }}>
                今日 {turns} 轮{Number(costUsd) > 0 ? ` · 约 $${costUsd}` : ""}
              </span>
            </>
          ) : null}

          {sharedFromLabel ? (
            <>
              <span style={{ color: "var(--ink-muted)" }}>·</span>
              <span style={{ color: "var(--ink-muted)" }}>同享 {sharedFromLabel} 额度</span>
            </>
          ) : quota.resetLabel && !quota.fiveHourResetsAt && !quota.sevenDayResetsAt ? (
            <>
              <span style={{ color: "var(--ink-muted)" }}>·</span>
              <span style={{ color: "var(--ink-muted)" }}>{quota.resetLabel}</span>
            </>
          ) : null}
        </div>

        {isWarning ? (
          <span
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
            style={{
              fontSize: 10.5,
              fontWeight: 550,
              color: "var(--status-warning)",
              background: "color-mix(in srgb, var(--status-warning) 12%, transparent)",
            }}
          >
            <AlertTriangle size={10.5} />
            {quota.status === "rerouted" ? "额度偏紧 · 已智能分流" : "剩余额度 ≤20%"}
          </span>
        ) : null}
      </div>

      {!compact && modelQuotas.length > 0 && (fiveHourLeft !== null || sevenDayLeft !== null) ? (
        <div className="tp-tabular flex flex-wrap items-center gap-1.5" style={{ fontSize: 10.5 }}>
          {modelQuotas.slice(0, 4).map((mq) => (
            <span
              key={mq.name}
              className="rounded-full px-2 py-0.5"
              style={{
                background: "var(--bg-subtle)",
                color: mq.leftPct <= 20 ? "var(--status-warning)" : "var(--ink-tertiary)",
              }}
            >
              {mq.name} {clampPct(mq.leftPct)}%
            </span>
          ))}
        </div>
      ) : null}

      <div className={`grid gap-1.5 ${activeBars.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
        {activeBars.map((bar, idx) => (
          <div
            key={idx}
            className="h-[4px] w-full overflow-hidden rounded-full"
            style={{ background: "var(--bg-subtle)" }}
          >
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${bar.leftPct}%`,
                background:
                  bar.leftPct <= 20 || quota.status === "warning" || quota.status === "rerouted"
                    ? "var(--status-warning)"
                    : bar.secondary
                      ? "var(--ink-secondary)"
                      : "var(--ink-primary)",
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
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
    label: eng.accountName || `${eng.label} 默认账号`,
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
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [fallbackModel, setFallbackModel] = useState(settings.ai.fallbackModel);
  const [savedFallback, setSavedFallback] = useState(false);

  // Multi-account state
  const [addingForEngine, setAddingForEngine] = useState<AiEngineId | null>(null);
  const [newAccLabel, setNewAccLabel] = useState("");
  const [newAccKey, setNewAccKey] = useState("");
  const [creatingAcc, setCreatingAcc] = useState(false);
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState("");
  const [accountFeedback, setAccountFeedback] = useState<{ engine: AiEngineId; text: string } | null>(null);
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

  const displayEngines = useMemo(() => {
    const hasAntigravity = engines.some((e) => e.engine === "antigravity");
    return engines.filter((e) => !(hasAntigravity && e.engine === "antigravity-acp"));
  }, [engines]);

  const saveFallback = async () => {
    const trimmed = fallbackModel.trim();
    if (trimmed === settings.ai.fallbackModel) return;
    await onPatchSettings({ ai: { fallbackModel: trimmed } });
    setSavedFallback(true);
    setTimeout(() => setSavedFallback(false), 1400);
  };

  const handleAddAccount = async (engine: AiEngineId) => {
    const label = newAccLabel.trim();
    if (!label || creatingAcc) return;
    setCreatingAcc(true);
    setAccountFeedback(null);
    try {
      const res = await desktopApi.addEngineAccount({
        engine,
        label,
        apiKey: newAccKey.trim() || undefined,
        setDefault: true,
      });
      if (res.ok) {
        setNewAccLabel("");
        setNewAccKey("");
        setAddingForEngine(null);
        setAccountFeedback({
          engine,
          text: newAccKey.trim()
            ? `已添加账号「${label}」并保存独立 API Key`
            : `已创建隔离目录账号「${label}」，可点击「终端登录」完成 CLI 授权`,
        });
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReload();
      } else {
        setAccountFeedback({ engine, text: res.error ?? "创建账号失败" });
      }
    } finally {
      setCreatingAcc(false);
    }
  };

  const handleStartRename = (acc: EngineAccountProfile) => {
    setEditingAccountId(acc.id);
    setEditingLabel(acc.label);
    setAccountFeedback(null);
  };

  const handleCancelRename = () => {
    setEditingAccountId(null);
    setEditingLabel("");
  };

  const handleSaveRename = async (engine: AiEngineId, acc: EngineAccountProfile) => {
    const trimmed = editingLabel.trim();
    if (!trimmed) {
      setAccountFeedback({ engine, text: "账号名称不能为空" });
      return;
    }
    if (trimmed === acc.label) {
      setEditingAccountId(null);
      setEditingLabel("");
      return;
    }
    setBusyAccountId(acc.id);
    setAccountFeedback(null);
    try {
      const res = await desktopApi.renameEngineAccount(acc.id, trimmed);
      if (res.ok) {
        setEditingAccountId(null);
        setEditingLabel("");
        setAccountFeedback({ engine, text: `已将账号重命名为「${trimmed}」` });
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReload();
      } else {
        setAccountFeedback({ engine, text: res.error ?? "重命名账号失败" });
      }
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleSetActiveAccount = async (engine: AiEngineId, accountId: string) => {
    setBusyAccountId(accountId);
    try {
      const ok = await desktopApi.setActiveEngineAccount(engine, accountId);
      if (ok) {
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReload();
      } else {
        setAccountFeedback({ engine, text: "切换默认账号失败，请确认本机服务连接正常" });
      }
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleLaunchCliLogin = async (engine: AiEngineId, acc: EngineAccountProfile) => {
    setBusyAccountId(acc.id);
    setAccountFeedback(null);
    try {
      const res = await desktopApi.launchEngineAccountLogin(acc.id);
      if (res.ok) {
        setAccountFeedback({
          engine,
          text: res.message ?? `已为「${acc.label}」唤起 macOS 终端，完成 OAuth 登录后点右上角刷新即可`,
        });
      } else {
        setAccountFeedback({
          engine,
          text: res.error ?? "启动终端登录失败",
        });
      }
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleDeleteAccount = async (engine: AiEngineId, acc: EngineAccountProfile) => {
    if (acc.isDefault) return;
    setBusyAccountId(acc.id);
    try {
      const ok = await desktopApi.deleteEngineAccount(acc.id);
      if (ok) {
        setAccountFeedback({ engine, text: `已移除账号「${acc.label}」` });
        window.dispatchEvent(new CustomEvent("3pace:engines-updated"));
        onReload();
      }
    } finally {
      setBusyAccountId(null);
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
      <SettingsGroup
        title="本机引擎、实时额度与多账号登录"
        hint="实时监控 5h 与 7天剩余额度；每个引擎可挂多个独立隔离账号，不同 Bot 可单独绑定"
      >
        <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
          {displayEngines.map((eng) => {
            const accounts = normalizeEngineAccounts(eng);
            const defaultAcc = accounts.find((a) => a.isDefault) ?? accounts[0]!;
            const activeAccountId = eng.activeAccountId || defaultAcc.id;
            const isAddingHere = addingForEngine === eng.engine;
            const supportsCliLogin = eng.engine !== "openai";
            const msg = accountFeedback?.engine === eng.engine ? accountFeedback.text : null;
            const unified = resolveUnifiedQuota(eng, engines);
            const displayLabel =
              eng.engine === "antigravity" && engines.some((e) => e.engine === "antigravity-acp")
                ? "Antigravity (CLI / ACP)"
                : eng.label;

            return (
              <div key={eng.engine} className="flex flex-col gap-2.5 py-3.5" style={{ borderColor: "var(--edge-hairline)" }}>
                {/* Engine Top Row */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ background: eng.available ? "var(--status-online)" : "var(--edge-strong)" }}
                    />
                    <span style={{ fontSize: 13.5, fontWeight: 600 }}>{displayLabel}</span>
                    {eng.defaultModel ? (
                      <span className="font-mono-code truncate" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        {eng.defaultModel}
                      </span>
                    ) : null}
                    <Badge tone={eng.available ? "online" : "neutral"}>
                      {eng.available ? (eng.cliInstalled ? "CLI 已就绪" : "API 已连") : "未配置"}
                    </Badge>
                  </div>

                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      setAddingForEngine(isAddingHere ? null : eng.engine);
                      setNewAccLabel("");
                      setNewAccKey("");
                    }}
                  >
                    <Plus size={11.5} /> 添加新账号
                  </Button>
                </div>

                {/* Engine-level Real-Time Quota */}
                <div className="pl-4">
                  <QuotaMeterLine
                    quota={unified.quota}
                    available={eng.available}
                    sharedFromLabel={unified.sharedFromLabel}
                  />
                </div>

                {/* Accounts List */}
                <div className="mt-0.5 flex flex-col gap-1.5 pl-4">
                  {accounts.map((acc) => {
                    const isActive =
                      acc.id === activeAccountId ||
                      (acc.isDefault && (!eng.activeAccountId || !accounts.some((a) => a.id === eng.activeAccountId)));
                    const isBusy = busyAccountId === acc.id;
                    const accQuota = acc.quota ?? (isActive ? unified.quota : undefined);

                    return (
                      <div
                        key={acc.id}
                        className="flex flex-col gap-2 rounded-[11px] px-3 py-2.5"
                        style={{
                          background: isActive ? "var(--bg-card)" : "var(--bg-panel)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            {editingAccountId === acc.id ? (
                              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                <input
                                  autoFocus
                                  type="text"
                                  value={editingLabel}
                                  disabled={isBusy}
                                  onChange={(e) => setEditingLabel(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      void handleSaveRename(eng.engine, acc);
                                    } else if (e.key === "Escape") {
                                      e.preventDefault();
                                      handleCancelRename();
                                    }
                                  }}
                                  placeholder="输入账号名称"
                                  className="tp-input min-w-0 flex-1"
                                  style={{
                                    height: 26,
                                    maxWidth: 220,
                                    fontSize: 12.5,
                                    padding: "0 8px",
                                    background: "var(--bg-elevated)",
                                  }}
                                />
                                <button
                                  type="button"
                                  aria-label="保存账号名称"
                                  title="保存"
                                  disabled={isBusy || !editingLabel.trim()}
                                  onClick={() => void handleSaveRename(eng.engine, acc)}
                                  className="tp-icon-btn tp-icon-btn-sm"
                                  style={{ color: "var(--ink-primary)" }}
                                >
                                  <Check size={12.5} />
                                </button>
                                <button
                                  type="button"
                                  aria-label="取消重命名"
                                  title="取消"
                                  disabled={isBusy}
                                  onClick={handleCancelRename}
                                  className="tp-icon-btn tp-icon-btn-sm"
                                >
                                  <X size={12.5} />
                                </button>
                              </div>
                            ) : (
                              <>
                                <span
                                  className="truncate"
                                  style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}
                                >
                                  {acc.label}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`重命名账号 ${acc.label}`}
                                  title="重命名账号"
                                  disabled={isBusy}
                                  onClick={() => handleStartRename(acc)}
                                  className="tp-icon-btn tp-icon-btn-sm shrink-0"
                                  style={{ color: "var(--ink-muted)" }}
                                >
                                  <Pencil size={11.5} />
                                </button>
                              </>
                            )}
                            {isActive ? (
                              <span
                                className="shrink-0 rounded-full px-2 py-0.5"
                                style={{
                                  background: "var(--bg-elevated)",
                                  border: "0.5px solid var(--edge-hairline)",
                                  color: "var(--ink-primary)",
                                  fontSize: 10,
                                  fontWeight: 600,
                                }}
                              >
                                当前默认
                              </span>
                            ) : null}
                            <span className="shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                              {acc.authenticated || acc.apiKeyConfigured ? "已授权" : "待登录"}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {!isActive ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={isBusy}
                                onClick={() => void handleSetActiveAccount(eng.engine, acc.id)}
                              >
                                设为默认
                              </Button>
                            ) : null}

                            {supportsCliLogin ? (
                              <Button
                                size="xs"
                                variant="secondary"
                                disabled={isBusy}
                                onClick={() => void handleLaunchCliLogin(eng.engine, acc)}
                              >
                                <Terminal size={11.5} /> 终端登录
                              </Button>
                            ) : null}

                            {!acc.isDefault ? (
                              <button
                                type="button"
                                aria-label={`删除账号 ${acc.label}`}
                                title="删除此账号"
                                disabled={isBusy}
                                onClick={() => void handleDeleteAccount(eng.engine, acc)}
                                className="tp-icon-btn tp-icon-btn-sm"
                              >
                                <Trash2 size={12.5} />
                              </button>
                            ) : null}
                          </div>
                        </div>

                        {/* Account-level Quota Reading */}
                        <QuotaMeterLine
                          quota={accQuota}
                          available={Boolean(acc.authenticated || acc.apiKeyConfigured)}
                          compact
                        />
                      </div>
                    );
                  })}

                  {/* Inline Add Account Form */}
                  {isAddingHere ? (
                    <div
                      className="mt-1 flex flex-col gap-2.5 rounded-[12px] p-3"
                      style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input
                          autoFocus
                          type="text"
                          value={newAccLabel}
                          onChange={(e) => setNewAccLabel(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && void handleAddAccount(eng.engine)}
                          placeholder="账号备注（如：工作号 / 备用号）"
                          className="tp-input"
                          style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
                        />
                        <input
                          type="password"
                          value={newAccKey}
                          onChange={(e) => setNewAccKey(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && void handleAddAccount(eng.engine)}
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
                          <Button size="xs" variant="ghost" onClick={() => setAddingForEngine(null)} disabled={creatingAcc}>
                            取消
                          </Button>
                          <Button
                            size="xs"
                            variant="primary"
                            disabled={!newAccLabel.trim() || creatingAcc}
                            onClick={() => void handleAddAccount(eng.engine)}
                          >
                            {creatingAcc ? "添加中…" : "确认添加"}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {msg ? (
                    <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", paddingLeft: 2 }}>{msg}</div>
                  ) : null}
                </div>
              </div>
            );
          })}

          <div className="flex items-center justify-between py-2.5">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex items-center gap-1"
              style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}
            >
              {showAdvanced ? <ChevronDown size={13.5} /> : <ChevronRight size={13.5} />}
              配置全局默认引擎与自定义 Base URL
            </button>
            <Button size="xs" variant="ghost" onClick={onReload} disabled={loading}>
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> 刷新状态
            </Button>
          </div>
        </div>
      </SettingsGroup>

      {showAdvanced ? (
        <div className="flex flex-col gap-3 rounded-[12px] p-4" style={{ border: "0.5px solid var(--edge-hairline)" }}>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>默认引擎</span>
              <SelectMenu
                value={configEngine}
                onChange={onSelectEngine}
                options={[
                  { value: "claude", label: "Claude Code" },
                  { value: "codex", label: "Codex CLI" },
                  { value: "gemini", label: "Gemini CLI" },
                  { value: "openai", label: "OpenAI API" },
                  { value: "antigravity", label: "Antigravity" },
                  { value: "antigravity-acp", label: "Antigravity ACP" },
                ]}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>默认模型</span>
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
              <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>API Key</span>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => onApiKeyChange(e.target.value)}
                placeholder="留空保持不变"
                className="tp-input"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>Base URL</span>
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
                <span className="inline-flex items-center gap-2">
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
              <span className="font-mono-code" style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}>
                {stats?.counts.threads ?? 0}
              </span>
            </div>
            <div className="flex items-baseline gap-1.5">
              <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>Bot 回复</span>
              <span className="font-mono-code" style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}>
                {stats?.usage.botMessages ?? 0}
              </span>
            </div>
            <div className="flex items-baseline gap-1.5">
              <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>在线 Bot</span>
              <span className="font-mono-code" style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}>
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
    </div>
  );
}
