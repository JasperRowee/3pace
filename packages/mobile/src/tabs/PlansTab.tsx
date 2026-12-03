import React, { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AiEngineId,
  AppBootstrapSnapshot,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
} from "@3pace/shared";
import { BotAvatar, Switch } from "@3pace/ui";
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Gauge,
  ListChecks,
  Play,
  Plus,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import type { MobileApiClient, MobilePlanItem, MobilePlanPriority, MobilePlanStatus } from "../api.ts";
import { formatShortTime } from "../format.ts";
import { MobileRootHeader } from "../MobileHeader.tsx";

export interface PlansTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  onToggleRoutineLocal: (routineId: string, enabled: boolean) => void;
  onMarkRoutineRanLocal: (routineId: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenMe?: () => void;
}

type PlansSubTab = "plans" | "routines" | "quotas";

const TAB_SCROLL_PAD =
  "calc(92px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px))";

const ENGINE_DISPLAY_ORDER: ReadonlyArray<AiEngineId> = [
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "openai",
  "antigravity-acp",
];

function getEngineTag(engine: AiEngineId): string {
  switch (engine) {
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "antigravity":
    case "antigravity-acp":
    case "gemini":
      return "Gemini";
    case "openai":
      return "OpenAI";
    default:
      return String(engine);
  }
}

function clampPct(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function hasLiveQuotaWindow(q: EngineQuotaReading | undefined): boolean {
  if (!q) return false;
  return Boolean(q.fiveHourAvailable || q.sevenDayAvailable || (q.modelQuotas && q.modelQuotas.length > 0));
}

function formatDueAt(ts: number, nowMs: number): { label: string; overdue: boolean } {
  const d = new Date(ts);
  const now = new Date(nowMs);
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();
  const hhmm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return { label: `今天 ${hhmm}`, overdue: ts < nowMs };
  if (isTomorrow) return { label: `明天 ${hhmm}`, overdue: false };
  const md = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
  return { label: `${md} ${hhmm}`, overdue: ts < nowMs };
}

function parseResetTimestamp(raw?: string | number | null): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw < 1e12 ? raw * 1000 : raw;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{10,13}$/.test(trimmed)) {
    const num = Number(trimmed);
    return trimmed.length <= 10 ? num * 1000 : num;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatResetDisplay(
  raw: string | number | null | undefined,
  nowMs: number,
): { countdown: string; exact: string } | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const ts = parseResetTimestamp(raw);
  if (!ts) {
    return { countdown: String(raw), exact: "" };
  }
  const diffMs = ts - nowMs;
  let countdown: string;
  if (diffMs <= 0) {
    countdown = "即将重置";
  } else {
    const totalMinutes = Math.floor(diffMs / 60_000);
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const minutes = totalMinutes % 60;
    if (days > 0) {
      countdown = hours > 0 ? `${days}天 ${hours}小时后` : `${days}天后`;
    } else if (hours > 0) {
      countdown = minutes > 0 ? `${hours}小时 ${minutes}分后` : `${hours}小时后`;
    } else if (minutes > 0) {
      countdown = `${minutes}分钟后`;
    } else {
      countdown = "1分钟内";
    }
  }
  const d = new Date(ts);
  const now = new Date(nowMs);
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();
  const hhmm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  const exact = sameDay
    ? `今天 ${hhmm}`
    : isTomorrow
      ? `明天 ${hhmm}`
      : `${String(d.getMonth() + 1).padStart(2, "0")}月${String(d.getDate()).padStart(2, "0")}日 ${hhmm}`;
  return { countdown, exact };
}

type QuotaReadingWithAliases = EngineQuotaReading & {
  resetAt?: string | number | null;
  sevenDayResetAt?: string | number | null;
};

interface QuotaCardRow {
  id: string;
  accountName: string;
  engineTag: string;
  planLabel: string | null;
  fiveHourLeft: number | null;
  fiveHourResetsAt: string | number | null;
  sevenDayLeft: number | null;
  sevenDayResetsAt: string | number | null;
  modelQuotas: Array<{ name: string; leftPct: number; resetsAt?: string | null }>;
  resetLabel: string | null;
  isLow: boolean;
}

function buildConnectedQuotaCards(engines: EngineAccountStatus[]): QuotaCardRow[] {
  const rows: QuotaCardRow[] = [];
  const byEngine = new Map<AiEngineId, EngineAccountStatus>();
  for (const eng of engines) {
    byEngine.set(eng.engine, eng);
  }

  const antigravityEng = byEngine.get("antigravity");
  const hasAntigravityConnected = Boolean(
    antigravityEng &&
      (antigravityEng.available ||
        antigravityEng.apiKeyConfigured ||
        hasLiveQuotaWindow(antigravityEng.quota) ||
        antigravityEng.accounts?.some((a) => a.authenticated || a.apiKeyConfigured || hasLiveQuotaWindow(a.quota))),
  );
  let hasUnifiedGeminiDefault = false;

  const orderedEngines: EngineAccountStatus[] = [];
  const seen = new Set<string>();
  for (const engId of ENGINE_DISPLAY_ORDER) {
    const found = byEngine.get(engId);
    if (found) {
      orderedEngines.push(found);
      seen.add(found.engine);
    }
  }
  for (const eng of engines) {
    if (!seen.has(eng.engine)) {
      orderedEngines.push(eng);
      seen.add(eng.engine);
    }
  }

  for (const eng of orderedEngines) {
    if (hasAntigravityConnected && eng.engine === "antigravity-acp") continue;

    const rawAccounts: EngineAccountProfile[] =
      eng.accounts && eng.accounts.length > 0
        ? eng.accounts
        : eng.available || eng.apiKeyConfigured || hasLiveQuotaWindow(eng.quota)
          ? [
              {
                id: `default_${eng.engine}`,
                engine: eng.engine,
                label: eng.accountName || eng.label || eng.engine,
                profileDir: "",
                apiKeyConfigured: eng.apiKeyConfigured,
                isDefault: true,
                active: true,
                authenticated: eng.available,
                quota: eng.quota,
                createdAt: 0,
              },
            ]
          : [];

    for (const acc of rawAccounts) {
      const q = (acc.quota ?? (acc.isDefault ? eng.quota : undefined)) as QuotaReadingWithAliases | undefined;
      const isConnected = Boolean(
        acc.authenticated || acc.apiKeyConfigured || (acc.isDefault && eng.available) || hasLiveQuotaWindow(q),
      );
      if (!isConnected) continue;

      if (
        (eng.engine === "gemini" || eng.engine === "antigravity-acp") &&
        acc.isDefault &&
        hasUnifiedGeminiDefault &&
        !acc.apiKeyConfigured &&
        !eng.apiKeyConfigured &&
        (acc.label === "Gemini 默认账号" || acc.label === "Antigravity 默认账号" || acc.label === "默认本机账号")
      ) {
        continue;
      }

      if (
        (eng.engine === "antigravity" || eng.engine === "antigravity-acp" || eng.engine === "gemini") &&
        acc.isDefault
      ) {
        hasUnifiedGeminiDefault = true;
      }

      const engineTag = getEngineTag(eng.engine);
      const rawName = (acc.label || (acc.isDefault ? eng.accountName : undefined) || eng.label || eng.engine).trim();
      const accountName =
        (eng.engine === "antigravity" || eng.engine === "antigravity-acp") &&
        (rawName === "Antigravity" || rawName === "Antigravity 默认账号")
          ? "Gemini 默认账号"
          : rawName;

      const fiveHourLeft = q?.fiveHourAvailable ? clampPct(q.fiveHourLeftPct ?? 100 - q.fiveHourUsedPct) : null;
      const sevenDayLeft = q?.sevenDayAvailable ? clampPct(q.sevenDayLeftPct ?? 100 - q.weeklyUsedPct) : null;
      const fiveHourResetsAt = q?.fiveHourResetsAt ?? q?.resetAt ?? null;
      const sevenDayResetsAt = q?.sevenDayResetsAt ?? q?.sevenDayResetAt ?? null;
      const modelQuotas = q?.modelQuotas ?? [];

      const isLow =
        (fiveHourLeft !== null && fiveHourLeft < 20) ||
        (sevenDayLeft !== null && sevenDayLeft < 20) ||
        modelQuotas.some((m) => m.leftPct < 20) ||
        q?.status === "warning" ||
        q?.status === "rerouted";

      rows.push({
        id: `${eng.engine}:${acc.id}`,
        accountName,
        engineTag,
        planLabel: q?.planLabel ?? null,
        fiveHourLeft,
        fiveHourResetsAt,
        sevenDayLeft,
        sevenDayResetsAt,
        modelQuotas,
        resetLabel: q?.resetLabel ?? null,
        isLow,
      });
    }
  }

  return rows;
}

function QuotaProgressBar({
  label,
  leftPct,
  resetInfo,
}: {
  label: string;
  leftPct: number;
  resetInfo: { countdown: string; exact: string } | null;
}) {
  const isLow = leftPct < 20;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-2)" }}>{label}</span>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          {resetInfo && (
            <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
              {resetInfo.countdown}
            </span>
          )}
          <span
            className="tp-tabular"
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: isLow ? "#DC2626" : "var(--m-ink)",
            }}
          >
            {leftPct}%
          </span>
        </div>
      </div>
      <div
        style={{
          height: 5,
          borderRadius: 999,
          background: "var(--m-subtle)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${leftPct}%`,
            height: "100%",
            borderRadius: 999,
            background: isLow ? "#DC2626" : "var(--m-capsule-bg)",
            transition: "width 240ms ease",
          }}
        />
      </div>
      {resetInfo?.exact && (
        <div style={{ fontSize: 10.5, color: "var(--m-ink-3)", textAlign: "right" }}>
          重置时间：{resetInfo.exact}
        </div>
      )}
    </div>
  );
}

export function PlansTab({
  snapshot,
  api,
  routineEnabledOverrides,
  routineLastRunOverrides,
  onToggleRoutineLocal,
  onMarkRoutineRanLocal,
  onOpenThread,
  onOpenMe,
}: PlansTabProps) {
  const [subTab, setSubTab] = useState<PlansSubTab>("plans");
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [plans, setPlans] = useState<MobilePlanItem[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [quickTitle, setQuickTitle] = useState("");
  const [submittingPlan, setSubmittingPlan] = useState(false);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);

  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);

  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [loadingQuotas, setLoadingQuotas] = useState(false);

  const botMap = useMemo(() => new Map(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);

  const defaultBotId = useMemo(() => {
    if (snapshot.me.assistantBotId && botMap.has(snapshot.me.assistantBotId)) {
      return snapshot.me.assistantBotId;
    }
    const celine = snapshot.bots.find((b) => b.name.trim().toLowerCase() === "celine");
    return celine?.id ?? snapshot.bots[0]?.id ?? "";
  }, [snapshot.me.assistantBotId, snapshot.bots, botMap]);

  const loadPlans = useCallback(async () => {
    try {
      const list = await api.fetchPlans();
      setPlans(list);
    } finally {
      setPlansLoading(false);
    }
  }, [api]);

  const loadEngines = useCallback(async () => {
    setLoadingQuotas(true);
    try {
      const list = await api.fetchAiEngines();
      setEngines(list);
    } finally {
      setLoadingQuotas(false);
    }
  }, [api]);

  useEffect(() => {
    void loadPlans();
    void loadEngines();
  }, [loadPlans, loadEngines]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (subTab === "plans") {
      void loadPlans();
    } else if (subTab === "quotas") {
      void loadEngines();
    }
  }, [subTab, loadPlans, loadEngines]);

  const todoPlans = useMemo(() => {
    const priorityRank: Record<MobilePlanPriority, number> = { high: 0, normal: 1, low: 2 };
    return plans
      .filter((p) => p.status !== "done")
      .sort((a, b) => {
        if (a.dueAt && b.dueAt && a.dueAt !== b.dueAt) return a.dueAt - b.dueAt;
        if (a.dueAt && !b.dueAt) return -1;
        if (!a.dueAt && b.dueAt) return 1;
        if (priorityRank[a.priority] !== priorityRank[b.priority]) {
          return priorityRank[a.priority] - priorityRank[b.priority];
        }
        return b.createdAt - a.createdAt;
      });
  }, [plans]);

  const donePlans = useMemo(
    () =>
      plans
        .filter((p) => p.status === "done")
        .sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt)),
    [plans],
  );

  const quotaCards = useMemo(() => buildConnectedQuotaCards(engines), [engines]);

  const handleAddPlan = async () => {
    const title = quickTitle.trim();
    if (!title || submittingPlan) return;
    setSubmittingPlan(true);
    try {
      const created = await api.createPlan({ title, priority: "normal", repeatRule: "none" });
      if (created) {
        setPlans((prev) => [created, ...prev]);
        setQuickTitle("");
      }
    } finally {
      setSubmittingPlan(false);
    }
  };

  const handleTogglePlan = async (plan: MobilePlanItem) => {
    const nextStatus: MobilePlanStatus = plan.status === "done" ? "todo" : "done";
    const now = Date.now();
    setPlans((prev) =>
      prev.map((p) =>
        p.id === plan.id
          ? { ...p, status: nextStatus, completedAt: nextStatus === "done" ? now : null, updatedAt: now }
          : p,
      ),
    );
    const updated = await api.patchPlan(plan.id, { status: nextStatus });
    if (updated) {
      setPlans((prev) => prev.map((p) => (p.id === plan.id ? updated : p)));
    } else {
      void loadPlans();
    }
  };

  const handleDeletePlan = async (planId: string) => {
    setPlans((prev) => prev.filter((p) => p.id !== planId));
    const ok = await api.deletePlan(planId);
    if (!ok) {
      void loadPlans();
    }
  };

  const handleDispatchPlan = async (plan: MobilePlanItem) => {
    if (dispatchingId) return;
    setDispatchingId(plan.id);
    try {
      const res = await api.dispatchPlan(plan.id, defaultBotId ? { botId: defaultBotId } : undefined);
      if (res.plan) {
        setPlans((prev) => prev.map((p) => (p.id === plan.id ? res.plan! : p)));
      }
      if (res.threadId) {
        onOpenThread(res.threadId);
      }
    } finally {
      setDispatchingId(null);
    }
  };

  const handleRunRoutine = async (routineId: string) => {
    if (runningRoutineId) return;
    setRunningRoutineId(routineId);
    onMarkRoutineRanLocal(routineId);
    try {
      await api.runRoutine(routineId);
    } finally {
      setRunningRoutineId(null);
    }
  };

  const segments: Array<{ id: PlansSubTab; label: string; Icon: typeof ListChecks; count?: number }> = [
    { id: "plans", label: "我的计划", Icon: ListChecks, count: todoPlans.length },
    { id: "routines", label: "定时任务", Icon: CalendarClock, count: snapshot.routines.length },
    { id: "quotas", label: "额度重置", Icon: Gauge },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: "var(--m-canvas)" }}>
      <MobileRootHeader
        title="计划"
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        onPressAvatar={onOpenMe}
      />

      {/* 3 Segmented Pills */}
      <div style={{ padding: "4px 16px 10px", flexShrink: 0 }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: 4,
            padding: 3,
            borderRadius: 999,
            background: "var(--m-subtle)",
            border: "0.5px solid var(--m-hairline)",
          }}
        >
          {segments.map(({ id, label, Icon, count }) => {
            const active = subTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className="tp-tap"
                style={{
                  height: 34,
                  minHeight: 34,
                  borderRadius: 999,
                  border: "none",
                  background: active ? "var(--m-capsule-bg)" : "transparent",
                  color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                  fontSize: 12.5,
                  fontWeight: active ? 600 : 500,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                  cursor: "pointer",
                  transition: "background-color 160ms ease, color 160ms ease",
                }}
              >
                <Icon size={13.5} strokeWidth={active ? 2.1 : 1.75} />
                <span>{label}</span>
                {typeof count === "number" && count > 0 && (
                  <span
                    className="tp-tabular"
                    style={{
                      fontSize: 10.5,
                      opacity: active ? 0.8 : 0.65,
                    }}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scroll Body */}
      <div
        className="tp-scroll-y"
        style={{
          flex: 1,
          minHeight: 0,
          padding: `2px 16px ${TAB_SCROLL_PAD}`,
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {subTab === "plans" && (
          <>
            {/* Quick-Add Input */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 6px 6px 14px",
                borderRadius: 16,
                background: "var(--m-surface)",
                border: "1px solid var(--m-border)",
                boxShadow: "var(--m-card-shadow)",
              }}
            >
              <input
                type="text"
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleAddPlan();
                  }
                }}
                placeholder="记一条新计划…"
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 34,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                  fontSize: 14,
                }}
              />
              <button
                type="button"
                disabled={!quickTitle.trim() || submittingPlan}
                onClick={() => void handleAddPlan()}
                aria-label="添加计划"
                className="tp-tap"
                style={{
                  height: 34,
                  minHeight: 34,
                  padding: "0 13px",
                  borderRadius: 11,
                  border: "none",
                  background: quickTitle.trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                  color: quickTitle.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  cursor: quickTitle.trim() ? "pointer" : "default",
                  flexShrink: 0,
                }}
              >
                <Plus size={14} strokeWidth={2.2} />
                <span>添加</span>
              </button>
            </div>

            {plansLoading ? (
              <div style={{ padding: "36px 12px", textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>
                正在加载计划…
              </div>
            ) : todoPlans.length === 0 && donePlans.length === 0 ? (
              <div
                style={{
                  padding: "40px 20px",
                  textAlign: "center",
                  borderRadius: 18,
                  background: "var(--m-card-soft)",
                  border: "1px solid var(--m-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <ListChecks size={22} strokeWidth={1.6} style={{ color: "var(--m-ink-3)" }} />
                <div style={{ fontSize: 14, fontWeight: 600, color: "var(--m-ink)" }}>还没有待办计划</div>
                <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.5 }}>
                  在上方快速记录想法或任务，随时一键交给 Bot 执行。
                </div>
              </div>
            ) : (
              <>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {todoPlans.map((plan) => {
                    const due = plan.dueAt ? formatDueAt(plan.dueAt, nowMs) : null;
                    const isDispatching = dispatchingId === plan.id;
                    return (
                      <div
                        key={plan.id}
                        style={{
                          padding: "12px 12px 10px",
                          borderRadius: 16,
                          background: "var(--m-surface)",
                          border: "1px solid var(--m-border)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                          <button
                            type="button"
                            onClick={() => void handleTogglePlan(plan)}
                            aria-label="标记完成"
                            style={{
                              width: 20,
                              height: 20,
                              marginTop: 1,
                              borderRadius: 999,
                              border: "1.5px solid var(--m-border-strong)",
                              background: "transparent",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                              cursor: "pointer",
                            }}
                          />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                fontSize: 14,
                                fontWeight: 500,
                                color: "var(--m-ink)",
                                lineHeight: 1.4,
                                wordBreak: "break-word",
                              }}
                            >
                              {plan.title}
                            </div>
                            {plan.note && (
                              <div
                                style={{
                                  marginTop: 3,
                                  fontSize: 12.5,
                                  color: "var(--m-ink-3)",
                                  lineHeight: 1.45,
                                  wordBreak: "break-word",
                                }}
                              >
                                {plan.note}
                              </div>
                            )}
                            {due && (
                              <div
                                style={{
                                  marginTop: 5,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 4,
                                  fontSize: 11.5,
                                  color: due.overdue ? "#DC2626" : "var(--m-ink-3)",
                                }}
                              >
                                <Clock size={11.5} />
                                <span>{due.label}</span>
                              </div>
                            )}
                          </div>
                        </div>

                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            paddingTop: 6,
                            borderTop: "0.5px solid var(--m-hairline)",
                          }}
                        >
                          <button
                            type="button"
                            disabled={isDispatching}
                            onClick={() => void handleDispatchPlan(plan)}
                            className="tp-tap"
                            style={{
                              height: 30,
                              minHeight: 30,
                              padding: "0 11px",
                              borderRadius: 999,
                              border: "none",
                              background: "var(--m-capsule-bg)",
                              color: "var(--m-capsule-ink)",
                              fontSize: 12,
                              fontWeight: 550,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 5,
                              cursor: "pointer",
                            }}
                          >
                            <Send size={11.5} strokeWidth={2} />
                            <span>{isDispatching ? "派发中…" : "交给 Bot"}</span>
                          </button>

                          <button
                            type="button"
                            aria-label="删除计划"
                            onClick={() => void handleDeletePlan(plan.id)}
                            className="tp-tap"
                            style={{
                              width: 30,
                              height: 30,
                              minHeight: 30,
                              borderRadius: 999,
                              border: "none",
                              background: "transparent",
                              color: "var(--m-ink-3)",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                            }}
                          >
                            <Trash2 size={14} strokeWidth={1.8} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {donePlans.length > 0 && (
                  <div style={{ marginTop: 4 }}>
                    <button
                      type="button"
                      onClick={() => setDoneExpanded((v) => !v)}
                      style={{
                        border: "none",
                        background: "transparent",
                        padding: "6px 2px",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        color: "var(--m-ink-3)",
                        fontSize: 12.5,
                        fontWeight: 550,
                        cursor: "pointer",
                      }}
                    >
                      {doneExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <span>已完成 ({donePlans.length})</span>
                    </button>

                    {doneExpanded && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                        {donePlans.map((plan) => (
                          <div
                            key={plan.id}
                            style={{
                              padding: "10px 12px",
                              borderRadius: 14,
                              background: "var(--m-card-soft)",
                              border: "0.5px solid var(--m-hairline)",
                              display: "flex",
                              alignItems: "center",
                              gap: 10,
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => void handleTogglePlan(plan)}
                              aria-label="恢复待办"
                              style={{
                                width: 20,
                                height: 20,
                                borderRadius: 999,
                                border: "none",
                                background: "var(--m-capsule-bg)",
                                color: "var(--m-capsule-ink)",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                flexShrink: 0,
                                cursor: "pointer",
                              }}
                            >
                              <Check size={12} strokeWidth={2.5} />
                            </button>
                            <span
                              style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 13.5,
                                color: "var(--m-ink-3)",
                                textDecoration: "line-through",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {plan.title}
                            </span>
                            <button
                              type="button"
                              aria-label="删除计划"
                              onClick={() => void handleDeletePlan(plan.id)}
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 999,
                                border: "none",
                                background: "transparent",
                                color: "var(--m-ink-3)",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: "pointer",
                              }}
                            >
                              <Trash2 size={13.5} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {subTab === "routines" && (
          <>
            {snapshot.routines.length === 0 ? (
              <div
                style={{
                  padding: "40px 20px",
                  textAlign: "center",
                  borderRadius: 18,
                  background: "var(--m-card-soft)",
                  border: "1px solid var(--m-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <CalendarClock size={22} strokeWidth={1.6} style={{ color: "var(--m-ink-3)" }} />
                <div style={{ fontSize: 14, fontWeight: 600, color: "var(--m-ink)" }}>暂无定时任务</div>
                <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.5 }}>
                  在桌面端配置定时巡检或早报后，可在此随时开关和一键运行。
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                {snapshot.routines.map((rt) => {
                  const enabled = routineEnabledOverrides[rt.id] ?? rt.enabled;
                  const lastRunAt = routineLastRunOverrides[rt.id] ?? rt.lastRunAt;
                  const bot = botMap.get(rt.botId);
                  const isRunning = runningRoutineId === rt.id;
                  return (
                    <div
                      key={rt.id}
                      style={{
                        padding: "13px 14px",
                        borderRadius: 16,
                        background: "var(--m-surface)",
                        border: "1px solid var(--m-border)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
                          {bot && <BotAvatar bot={bot} size={28} staticOnly />}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div
                              style={{
                                fontSize: 14,
                                fontWeight: 600,
                                color: "var(--m-ink)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {rt.name}
                            </div>
                            <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                              {rt.scheduleLabel}
                              {bot ? ` · ${bot.name}` : ""}
                            </div>
                          </div>
                        </div>
                        <Switch
                          checked={enabled}
                          onChange={(next) => {
                            onToggleRoutineLocal(rt.id, next);
                            void api.toggleRoutine(rt.id, next);
                          }}
                        />
                      </div>

                      {rt.prompt && (
                        <div
                          style={{
                            fontSize: 12.5,
                            color: "var(--m-ink-2)",
                            lineHeight: 1.45,
                            display: "-webkit-box",
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: "vertical",
                            overflow: "hidden",
                          }}
                        >
                          {rt.prompt}
                        </div>
                      )}

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingTop: 6,
                          borderTop: "0.5px solid var(--m-hairline)",
                        }}
                      >
                        <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                          {lastRunAt ? `上次运行：${formatShortTime(lastRunAt)}` : "尚未运行"}
                        </span>

                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() => void handleRunRoutine(rt.id)}
                          className="tp-tap"
                          style={{
                            height: 30,
                            minHeight: 30,
                            padding: "0 12px",
                            borderRadius: 999,
                            border: "1px solid var(--m-border)",
                            background: "var(--m-subtle)",
                            color: "var(--m-ink)",
                            fontSize: 12,
                            fontWeight: 550,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            cursor: "pointer",
                          }}
                        >
                          <Play size={11} fill="currentColor" />
                          <span>{isRunning ? "运行中…" : "运行"}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {subTab === "quotas" && (
          <>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
              <span style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                已连接账号的实时额度与重置倒计时
              </span>
              <button
                type="button"
                onClick={() => void loadEngines()}
                disabled={loadingQuotas}
                className="tp-tap"
                style={{
                  height: 28,
                  minHeight: 28,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 11.5,
                  fontWeight: 500,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  cursor: "pointer",
                }}
              >
                <RefreshCw size={11.5} />
                <span>{loadingQuotas ? "刷新中" : "刷新"}</span>
              </button>
            </div>

            {loadingQuotas && quotaCards.length === 0 ? (
              <div style={{ padding: "36px 12px", textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>
                正在获取额度状态…
              </div>
            ) : quotaCards.length === 0 ? (
              <div
                style={{
                  padding: "40px 20px",
                  textAlign: "center",
                  borderRadius: 18,
                  background: "var(--m-card-soft)",
                  border: "1px solid var(--m-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <Gauge size={22} strokeWidth={1.6} style={{ color: "var(--m-ink-3)" }} />
                <div style={{ fontSize: 14, fontWeight: 500, color: "var(--m-ink)" }}>暂无已连接引擎额度</div>
                <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.5 }}>
                  连接 Mac 宿主机并登录 Claude / Codex / Gemini 账号后即可实时查看。
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {quotaCards.map((row) => {
                  const fiveReset = formatResetDisplay(row.fiveHourResetsAt, nowMs);
                  const sevenReset = formatResetDisplay(row.sevenDayResetsAt, nowMs);
                  const hasAnyWindow =
                    row.fiveHourLeft !== null || row.sevenDayLeft !== null || row.modelQuotas.length > 0;
                  return (
                    <div
                      key={row.id}
                      style={{
                        padding: "14px 14px 13px",
                        borderRadius: 16,
                        background: "var(--m-surface)",
                        border: "1px solid var(--m-border)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 11,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: "2px 8px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink)",
                              flexShrink: 0,
                            }}
                          >
                            {row.engineTag}
                          </span>
                          <span
                            style={{
                              fontSize: 14,
                              fontWeight: 400,
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {row.accountName}
                          </span>
                        </div>
                        {row.planLabel && (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 400,
                              color: "var(--m-ink-3)",
                              flexShrink: 0,
                            }}
                          >
                            {row.planLabel}
                          </span>
                        )}
                      </div>

                      {hasAnyWindow ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                          {row.fiveHourLeft !== null && (
                            <QuotaProgressBar
                              label="5 小时窗口"
                              leftPct={row.fiveHourLeft}
                              resetInfo={fiveReset}
                            />
                          )}
                          {row.sevenDayLeft !== null && (
                            <QuotaProgressBar
                              label="7 天窗口"
                              leftPct={row.sevenDayLeft}
                              resetInfo={sevenReset}
                            />
                          )}
                          {row.fiveHourLeft === null &&
                            row.sevenDayLeft === null &&
                            row.modelQuotas.slice(0, 4).map((mq) => (
                              <QuotaProgressBar
                                key={mq.name}
                                label={mq.name}
                                leftPct={clampPct(mq.leftPct)}
                                resetInfo={formatResetDisplay(mq.resetsAt, nowMs)}
                              />
                            ))}
                        </div>
                      ) : (
                        <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                          {row.resetLabel || "已连接，当前按量计费或暂无窗口限制"}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
