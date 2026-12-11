import type { AssistantHeartbeatConfig, AssistantProactiveMode } from "@3pace/shared";
import { Button } from "@3pace/ui";
import { Bell, Check, Clock, Filter, MessageSquare, Plus, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";

const MODE_OPTIONS: Array<{
  value: AssistantProactiveMode;
  title: string;
  badge?: string;
  desc: string;
}> = [
  {
    value: "reactive",
    title: "安静待命",
    desc: "仅在你找它时回应，不发送早晚简报或主动提醒",
  },
  {
    value: "balanced",
    title: "早晚简报 + 重要邮件",
    badge: "推荐",
    desc: "平时安静不打扰；仅在早晚简报时间与重要/紧急邮件到达时提醒，无事静默",
  },
  {
    value: "active",
    title: "高频巡检",
    desc: "除早晚简报与重要邮件外，按设定的分钟间隔周期巡检并同步动态",
  },
];

export interface AssistantProactiveSettingsCardProps {
  compact?: boolean;
}

export function AssistantProactiveSettingsCard({
  compact = false,
}: AssistantProactiveSettingsCardProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const initialConfig = snapshot.assistantHeartbeat ?? null;

  const [config, setConfig] = useState<AssistantHeartbeatConfig | null>(initialConfig);
  const [loading, setLoading] = useState(!initialConfig);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);

  const [toneDraft, setToneDraft] = useState(initialConfig?.toneStyle ?? "");
  const [newTimeDraft, setNewTimeDraft] = useState("12:30");
  const [includeDraft, setIncludeDraft] = useState("");
  const [excludeDraft, setExcludeDraft] = useState("");
  const [intervalDraft, setIntervalDraft] = useState(
    String(initialConfig?.intervalMinutes ?? 30),
  );

  const syncFromConfig = useCallback((cfg: AssistantHeartbeatConfig) => {
    setConfig(cfg);
    setToneDraft(cfg.toneStyle ?? "");
    setIntervalDraft(String(cfg.intervalMinutes ?? 30));
  }, []);

  useEffect(() => {
    let active = true;
    void desktopApi
      .fetchAssistantHeartbeat()
      .then((fetched) => {
        if (!active) return;
        if (fetched) syncFromConfig(fetched);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [syncFromConfig]);

  const showSaved = useCallback((label: string) => {
    setSavedToast(label);
    window.setTimeout(() => {
      setSavedToast((prev) => (prev === label ? null : prev));
    }, 1800);
  }, []);

  const persistPatch = useCallback(
    async (patch: Partial<AssistantHeartbeatConfig>, toastLabel = "已保存") => {
      setSaving(true);
      try {
        const res = await desktopApi.updateAssistantHeartbeat(patch);
        if (res.ok && res.config) {
          syncFromConfig(res.config);
          await refreshSnapshot();
          showSaved(toastLabel);
        }
      } finally {
        setSaving(false);
      }
    },
    [refreshSnapshot, showSaved, syncFromConfig],
  );

  const currentMode: AssistantProactiveMode =
    config?.proactiveMode ?? (config?.enabled === false ? "reactive" : "balanced");
  const briefingTimes = config?.dailyBriefingTimes ?? ["09:00", "21:00"];
  const includeRules = config?.includeRules ?? [];
  const excludeRules = config?.excludeRules ?? [];

  const handleSelectMode = (nextMode: AssistantProactiveMode) => {
    if (saving) return;
    void persistPatch(
      {
        proactiveMode: nextMode,
        enabled: nextMode !== "reactive",
      },
      nextMode === "reactive"
        ? "已切换为安静待命"
        : nextMode === "active"
          ? "已切换为高频巡检"
          : "已切换为早晚简报 + 重要邮件",
    );
  };

  const handleUpdateBriefingTime = (idx: number, nextValue: string) => {
    if (!nextValue) return;
    const next = [...briefingTimes];
    next[idx] = nextValue;
    const deduped = Array.from(new Set(next)).sort();
    void persistPatch({ dailyBriefingTimes: deduped }, "简报时间已更新");
  };

  const handleAddBriefingTime = () => {
    const clean = newTimeDraft.trim();
    if (!/^\d{2}:\d{2}$/.test(clean) || briefingTimes.includes(clean)) return;
    const next = [...briefingTimes, clean].sort();
    void persistPatch({ dailyBriefingTimes: next }, "已添加简报时间");
  };

  const handleRemoveBriefingTime = (target: string) => {
    const next = briefingTimes.filter((t) => t !== target);
    void persistPatch({ dailyBriefingTimes: next }, "已移除简报时间");
  };

  const handleSaveTone = () => {
    const cleaned = toneDraft.trim();
    if (cleaned === (config?.toneStyle ?? "").trim()) return;
    void persistPatch({ toneStyle: cleaned }, "沟通风格已保存");
  };

  const handleSaveInterval = () => {
    const num = Math.max(5, Math.min(24 * 60, Math.round(Number(intervalDraft) || 30)));
    setIntervalDraft(String(num));
    if (num === config?.intervalMinutes) return;
    void persistPatch({ intervalMinutes: num }, "巡检间隔已更新");
  };

  const handleAddRule = (kind: "include" | "exclude") => {
    const raw = (kind === "include" ? includeDraft : excludeDraft).trim();
    if (!raw) return;
    if (kind === "include") {
      if (includeRules.some((r) => r.toLowerCase() === raw.toLowerCase())) {
        setIncludeDraft("");
        return;
      }
      setIncludeDraft("");
      void persistPatch({ includeRules: [...includeRules, raw] }, "已添加关注规则");
    } else {
      if (excludeRules.some((r) => r.toLowerCase() === raw.toLowerCase())) {
        setExcludeDraft("");
        return;
      }
      setExcludeDraft("");
      void persistPatch({ excludeRules: [...excludeRules, raw] }, "已添加静默过滤");
    }
  };

  const handleRemoveRule = (kind: "include" | "exclude", rule: string) => {
    if (kind === "include") {
      void persistPatch(
        { includeRules: includeRules.filter((r) => r !== rule) },
        "已移除关注规则",
      );
    } else {
      void persistPatch(
        { excludeRules: excludeRules.filter((r) => r !== rule) },
        "已移除过滤规则",
      );
    }
  };

  if (loading && !config) {
    return (
      <div
        className="rounded-[13px] px-3 py-3 text-[11.5px] text-[var(--ink-tertiary)]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        正在加载助理主动模式配置…
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-3 rounded-[13px] p-3.5"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Bell size={13.5} style={{ color: "var(--ink-tertiary)" }} />
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: "var(--ink-primary)",
            }}
          >
            助理主动模式
          </span>
        </div>
        {savedToast ? (
          <span
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{
              background: "color-mix(in srgb, #16a34a 12%, transparent)",
              color: "#15803d",
            }}
          >
            <Check size={10} />
            {savedToast}
          </span>
        ) : (
          <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
            低打扰 · 过滤项 100% 静默
          </span>
        )}
      </div>

      {/* 1. Proactive Mode selector */}
      <div className={`grid gap-1.5 ${compact ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-3"}`}>
        {MODE_OPTIONS.map((opt) => {
          const active = currentMode === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              disabled={saving}
              onClick={() => handleSelectMode(opt.value)}
              className="tp-press flex cursor-pointer flex-col items-start gap-0.5 rounded-[10px] px-2.5 py-2 text-left transition-colors disabled:opacity-60"
              style={{
                background: active
                  ? "color-mix(in srgb, var(--accent-primary, #111827) 8%, var(--bg-canvas))"
                  : "var(--bg-canvas)",
                border: active
                  ? "1px solid var(--ink-primary)"
                  : "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex w-full items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5">
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: active ? 600 : 500,
                      color: "var(--ink-primary)",
                    }}
                  >
                    {opt.title}
                  </span>
                  {opt.badge ? (
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[9.5px] font-medium"
                      style={{
                        background: "var(--bg-subtle)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {opt.badge}
                    </span>
                  ) : null}
                </div>
                {active ? (
                  <Check size={12} style={{ color: "var(--ink-primary)" }} className="shrink-0" />
                ) : null}
              </div>
              <span style={{ fontSize: 10.5, color: "var(--ink-muted)", lineHeight: 1.35 }}>
                {opt.desc}
              </span>
            </button>
          );
        })}
      </div>

      {/* 2. Morning & Evening Briefing Times + Active Interval */}
      {currentMode !== "reactive" ? (
        <div
          className="flex flex-col gap-2 rounded-[10px] p-2.5"
          style={{
            background: "var(--bg-canvas)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Clock size={12} style={{ color: "var(--ink-tertiary)" }} />
              <span style={{ fontSize: 11.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                早晚简报时间
              </span>
            </div>
            <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
              无重要动态时自动跳过
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {briefingTimes.map((slot, idx) => (
              <div
                key={`${slot}-${idx}`}
                className="inline-flex items-center gap-1 rounded-[8px] px-2 py-1"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <input
                  type="time"
                  value={slot}
                  disabled={saving}
                  onChange={(e) => handleUpdateBriefingTime(idx, e.target.value)}
                  className="bg-transparent text-[11.5px] font-medium text-[var(--ink-primary)] outline-none"
                />
                <button
                  type="button"
                  aria-label={`移除简报时间 ${slot}`}
                  disabled={saving}
                  onClick={() => handleRemoveBriefingTime(slot)}
                  className="inline-flex cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0.5 text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
            <div className="inline-flex items-center gap-1">
              <input
                type="time"
                value={newTimeDraft}
                onChange={(e) => setNewTimeDraft(e.target.value)}
                className="rounded-[8px] px-2 py-1 text-[11.5px] text-[var(--ink-primary)] outline-none"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              />
              <Button
                size="xs"
                variant="secondary"
                disabled={saving}
                onClick={handleAddBriefingTime}
              >
                <Plus size={11} /> 添加
              </Button>
            </div>
          </div>

          {currentMode === "active" ? (
            <div
              className="mt-1 flex items-center justify-between gap-2 pt-2"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <span style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                高频巡检间隔（分钟）
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={5}
                  max={1440}
                  value={intervalDraft}
                  onChange={(e) => setIntervalDraft(e.target.value)}
                  onBlur={handleSaveInterval}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveInterval();
                  }}
                  className="w-[68px] rounded-[7px] px-2 py-1 text-right text-[11.5px] text-[var(--ink-primary)] outline-none"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                />
                <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>分钟</span>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 3. Tone / Attitude Preference */}
      <div
        className="flex flex-col gap-1.5 rounded-[10px] p-2.5"
        style={{
          background: "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <MessageSquare size={12} style={{ color: "var(--ink-tertiary)" }} />
            <span style={{ fontSize: 11.5, fontWeight: 550, color: "var(--ink-primary)" }}>
              沟通语气与汇报风格
            </span>
          </div>
          <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
            也可直接在聊天中调教
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={toneDraft}
            onChange={(e) => setToneDraft(e.target.value)}
            onBlur={handleSaveTone}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSaveTone();
            }}
            placeholder="像真人搭档，直接给结论和方案，少客套"
            className="min-w-0 flex-1 rounded-[8px] px-2.5 py-1.5 text-[11.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          />
          <Button
            size="xs"
            variant="secondary"
            disabled={saving || toneDraft.trim() === (config?.toneStyle ?? "").trim()}
            onClick={handleSaveTone}
          >
            保存
          </Button>
        </div>
      </div>

      {/* 4. Exclude & Include Rules */}
      <div
        className="flex flex-col gap-2.5 rounded-[10px] p-2.5"
        style={{
          background: "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {/* Exclude Rules */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Filter size={12} style={{ color: "var(--ink-tertiary)" }} />
              <span style={{ fontSize: 11.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                静默忽略规则（命中的邮件彻底静默）
              </span>
            </div>
          </div>
          {excludeRules.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {excludeRules.map((rule) => (
                <span
                  key={rule}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
                  style={{
                    background: "var(--bg-subtle)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {rule}
                  <button
                    type="button"
                    aria-label={`移除忽略规则 ${rule}`}
                    onClick={() => handleRemoveRule("exclude", rule)}
                    className="inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={excludeDraft}
              onChange={(e) => setExcludeDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleAddRule("exclude");
              }}
              placeholder="如：GitHub、newsletter、noreply@..."
              className="min-w-0 flex-1 rounded-[8px] px-2.5 py-1 text-[11.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            />
            <Button
              size="xs"
              variant="secondary"
              disabled={saving || !excludeDraft.trim()}
              onClick={() => handleAddRule("exclude")}
            >
              <Plus size={11} /> 忽略
            </Button>
          </div>
        </div>

        {/* Include Rules */}
        <div
          className="flex flex-col gap-1.5 pt-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center gap-1.5">
            <Sparkles size={12} style={{ color: "var(--ink-tertiary)" }} />
            <span style={{ fontSize: 11.5, fontWeight: 550, color: "var(--ink-primary)" }}>
              始终重点关注（命中时立即提醒）
            </span>
          </div>
          {includeRules.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {includeRules.map((rule) => (
                <span
                  key={rule}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
                  style={{
                    background: "var(--bg-subtle)",
                    color: "var(--ink-primary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {rule}
                  <button
                    type="button"
                    aria-label={`移除关注规则 ${rule}`}
                    onClick={() => handleRemoveRule("include", rule)}
                    className="inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={includeDraft}
              onChange={(e) => setIncludeDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleAddRule("include");
              }}
              placeholder="如：合同、VIP 客户邮箱、付款审批"
              className="min-w-0 flex-1 rounded-[8px] px-2.5 py-1 text-[11.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            />
            <Button
              size="xs"
              variant="secondary"
              disabled={saving || !includeDraft.trim()}
              onClick={() => handleAddRule("include")}
            >
              <Plus size={11} /> 关注
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
