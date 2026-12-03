import type {
  AiEngineId,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
  ModelFamily,
} from "@3pace/shared";
import { BotAvatar, Button, Modal, SelectMenu, Switch, cn } from "@3pace/ui";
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
  Repeat,
  Send,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { EmptyState, PageHeader } from "../components/Page.tsx";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { ModelFamilyIcon } from "./messages/ComposerControls.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const CHANNEL_LABEL = { in_app: "发到群里", telegram: "发到 Telegram", webhook: "由 Webhook 触发" } as const;
const STATUS = {
  ok: { label: "上次成功", color: "var(--status-online)" },
  blocked_auth: { label: "上次卡在授权", color: "var(--status-warning)" },
  failed: { label: "上次失败", color: "var(--status-danger)" },
} as const;

type PlansTab = "plans" | "routines" | "quotas";
type PlanRepeatRule = "none" | "daily" | "weekdays" | "weekly";
type PlanPriority = "low" | "normal" | "high";
type PlanStatus = "todo" | "done";

interface PlanItem {
  id: string;
  title: string;
  note?: string;
  dueAt?: number | null;
  repeatRule?: PlanRepeatRule;
  priority: PlanPriority;
  status: PlanStatus;
  linkedBotId?: string | null;
  linkedThreadId?: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt?: number | null;
}

const PRIORITY_META: Record<PlanPriority, { label: string; dotColor: string; textColor: string }> = {
  high: { label: "高优先", dotColor: "var(--status-danger)", textColor: "var(--status-danger)" },
  normal: { label: "普通", dotColor: "var(--ink-tertiary)", textColor: "var(--ink-tertiary)" },
  low: { label: "低优先", dotColor: "var(--ink-muted)", textColor: "var(--ink-muted)" },
};

const REPEAT_LABEL: Record<PlanRepeatRule, string> = {
  none: "不重复",
  daily: "每天",
  weekdays: "工作日",
  weekly: "每周",
};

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

function inferModelFamily(engine: AiEngineId, label?: string): ModelFamily {
  const key = `${engine} ${label ?? ""}`.toLowerCase();
  if (key.includes("claude") || key.includes("anthropic")) return "claude";
  if (key.includes("gemini") || key.includes("antigravity")) return "gemini";
  return "gpt";
}

function clampPct(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function hasLiveQuotaWindow(q: EngineQuotaReading | undefined): boolean {
  if (!q) return false;
  return Boolean(q.fiveHourAvailable || q.sevenDayAvailable || (q.modelQuotas && q.modelQuotas.length > 0));
}

function timeAgo(ts?: number | null): string {
  if (!ts) return "";
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} 小时前` : `${Math.round(h / 24)} 天前`;
}

function formatDueAt(ts: number, nowMs: number): { label: string; overdue: boolean } {
  const d = new Date(ts);
  const now = new Date(nowMs);
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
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
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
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

interface QuotaResetCardRow {
  id: string;
  accountName: string;
  engineTag: string;
  family: ModelFamily;
  available: boolean;
  planLabel: string | null;
  fiveHourLeft: number | null;
  fiveHourResetsAt: string | number | null;
  sevenDayLeft: number | null;
  sevenDayResetsAt: string | number | null;
  modelQuotas: Array<{ name: string; leftPct: number; resetsAt?: string | null }>;
  tokensToday: number;
  resetLabel: string | null;
  isLow: boolean;
}

type QuotaReadingWithAliases = EngineQuotaReading & {
  resetAt?: string | number | null;
  sevenDayResetAt?: string | number | null;
};

function buildConnectedQuotaCards(engines: EngineAccountStatus[]): QuotaResetCardRow[] {
  const rows: QuotaResetCardRow[] = [];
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

      const accountName = (acc.label || (acc.isDefault ? eng.accountName : undefined) || eng.label || eng.engine).trim();
      const engineTag = getEngineTag(eng.engine);
      const family = inferModelFamily(eng.engine, eng.label);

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
        family,
        available: isConnected,
        planLabel: q?.planLabel ?? null,
        fiveHourLeft,
        fiveHourResetsAt,
        sevenDayLeft,
        sevenDayResetsAt,
        modelQuotas,
        tokensToday: q?.tokensToday ?? 0,
        resetLabel: q?.resetLabel ?? null,
        isLow,
      });
    }
  }

  return rows;
}

export function RoutinesView() {
  const { snapshot, updateRoutine, refreshSnapshot, setActiveSection, openThread } = useAppState();
  const [activeTab, setActiveTab] = useState<PlansTab>("plans");
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Plans state
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [quickTitle, setQuickTitle] = useState("");
  const [quickNote, setQuickNote] = useState("");
  const [quickDueLocal, setQuickDueLocal] = useState("");
  const [quickPriority, setQuickPriority] = useState<PlanPriority>("normal");
  const [quickRepeat, setQuickRepeat] = useState<PlanRepeatRule>("none");
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [submittingPlan, setSubmittingPlan] = useState(false);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);
  const [dispatchBotId, setDispatchBotId] = useState("");

  // Routines state
  const [createOpen, setCreateOpen] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [deletingRoutineId, setDeletingRoutineId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [botId, setBotId] = useState("");
  const [targetGroupId, setTargetGroupId] = useState("none");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [scheduleLabel, setScheduleLabel] = useState("工作日 09:00");
  const [channel, setChannel] = useState<"in_app" | "telegram" | "webhook">("in_app");
  const [prompt, setPrompt] = useState("");

  // Quota reset state
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [loadingQuotas, setLoadingQuotas] = useState(false);

  const defaultBotId = useMemo(() => {
    if (dispatchBotId && snapshot.bots.some((b) => b.id === dispatchBotId)) return dispatchBotId;
    if (snapshot.me.assistantBotId && snapshot.bots.some((b) => b.id === snapshot.me.assistantBotId)) {
      return snapshot.me.assistantBotId;
    }
    const celine = snapshot.bots.find((b) => b.name.trim().toLowerCase() === "celine");
    return celine?.id ?? snapshot.bots[0]?.id ?? "";
  }, [dispatchBotId, snapshot.bots, snapshot.me.assistantBotId]);

  const defaultBotName = useMemo(
    () => snapshot.bots.find((b) => b.id === defaultBotId)?.name ?? "Bot",
    [snapshot.bots, defaultBotId],
  );

  const loadPlans = useCallback(async () => {
    try {
      const res = await fetch(`${API_ORIGIN}/api/plans`);
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; plans?: PlanItem[] };
      if (data.ok && Array.isArray(data.plans)) {
        setPlans(data.plans);
      }
    } catch {
      // ignore network error
    } finally {
      setPlansLoading(false);
    }
  }, []);

  const loadEngines = useCallback(async () => {
    setLoadingQuotas(true);
    try {
      const res = await fetch(`${API_ORIGIN}/api/ai/engines`);
      if (!res.ok) return;
      const data = (await res.json()) as { engines?: EngineAccountStatus[] };
      if (Array.isArray(data.engines)) {
        setEngines(data.engines);
      }
    } catch {
      // ignore network error
    } finally {
      setLoadingQuotas(false);
    }
  }, []);

  useEffect(() => {
    void loadPlans();
    void loadEngines();
    const onEnginesUpdated = () => {
      void loadEngines();
    };
    window.addEventListener("3pace:engines-updated", onEnginesUpdated);
    return () => {
      window.removeEventListener("3pace:engines-updated", onEnginesUpdated);
    };
  }, [loadPlans, loadEngines]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (activeTab === "quotas") {
      void loadEngines();
    } else if (activeTab === "plans") {
      void loadPlans();
    }
  }, [activeTab, loadEngines, loadPlans]);

  const todoPlans = useMemo(() => {
    const priorityRank: Record<PlanPriority, number> = { high: 0, normal: 1, low: 2 };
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
      const dueAt = quickDueLocal ? Date.parse(quickDueLocal) : null;
      const res = await fetch(`${API_ORIGIN}/api/plans`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          note: quickNote.trim() || undefined,
          dueAt: dueAt && Number.isFinite(dueAt) ? dueAt : null,
          priority: quickPriority,
          repeatRule: quickRepeat,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; plan?: PlanItem };
        if (data.ok && data.plan) {
          setPlans((prev) => [data.plan!, ...prev]);
          setQuickTitle("");
          setQuickNote("");
          setQuickDueLocal("");
          setQuickPriority("normal");
          setQuickRepeat("none");
          setShowNoteInput(false);
        }
      }
    } finally {
      setSubmittingPlan(false);
    }
  };

  const handleTogglePlan = async (plan: PlanItem) => {
    const nextStatus: PlanStatus = plan.status === "done" ? "todo" : "done";
    const now = Date.now();
    setPlans((prev) =>
      prev.map((p) =>
        p.id === plan.id
          ? { ...p, status: nextStatus, completedAt: nextStatus === "done" ? now : null, updatedAt: now }
          : p,
      ),
    );
    try {
      const res = await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(plan.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; plan?: PlanItem };
        if (data.ok && data.plan) {
          setPlans((prev) => prev.map((p) => (p.id === plan.id ? data.plan! : p)));
        }
      }
    } catch {
      void loadPlans();
    }
  };

  const handleDeletePlan = async (planId: string) => {
    setPlans((prev) => prev.filter((p) => p.id !== planId));
    try {
      await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(planId)}`, { method: "DELETE" });
    } catch {
      void loadPlans();
    }
  };

  const handleDispatchPlan = async (plan: PlanItem) => {
    if (dispatchingId) return;
    setDispatchingId(plan.id);
    try {
      const res = await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(plan.id)}/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(defaultBotId ? { botId: defaultBotId } : {}),
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; threadId?: string; plan?: PlanItem };
        if (data.plan) {
          setPlans((prev) => prev.map((p) => (p.id === plan.id ? data.plan! : p)));
        }
        await refreshSnapshot();
        if (data.threadId) {
          openThread(data.threadId);
        }
      }
    } finally {
      setDispatchingId(null);
    }
  };

  const hasBots = snapshot.bots.length > 0;
  const canSaveRoutine = Boolean(name.trim() && prompt.trim());

  const handleRunNow = async (id: string) => {
    setRunningId(id);
    await desktopApi.runRoutine(id);
    await refreshSnapshot();
    setRunningId(null);
  };

  const handleDeleteRoutine = async (id: string) => {
    setDeletingRoutineId(id);
    try {
      const res = await fetch(`${API_ORIGIN}/api/routines/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await refreshSnapshot();
      }
    } finally {
      setDeletingRoutineId(null);
    }
  };

  const handleCreateRoutine = async () => {
    if (!canSaveRoutine) return;
    await desktopApi.createRoutine({
      name: name.trim(),
      botId: botId || snapshot.me.assistantBotId || snapshot.bots[0]!.id,
      targetGroupId: targetGroupId === "none" ? null : targetGroupId,
      scheduleLabel,
      cronExpr,
      timezone: LOCAL_TZ,
      channel,
      prompt: prompt.trim(),
      enabled: true,
    });
    setName("");
    setPrompt("");
    setCreateOpen(false);
    await refreshSnapshot();
  };

  const headerActions =
    activeTab === "routines" && hasBots && snapshot.routines.length > 0 ? (
      <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
        <Plus size={14} /> 新建定时任务
      </Button>
    ) : activeTab === "quotas" ? (
      <Button size="sm" variant="secondary" disabled={loadingQuotas} onClick={() => void loadEngines()}>
        <RefreshCw size={13} className={loadingQuotas ? "animate-spin" : ""} /> 刷新额度
      </Button>
    ) : null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <PageHeader
        title="计划"
        subtitle="个人待办、Bot 定时任务与账号额度重置节奏。"
        actions={headerActions}
      >
        <div
          role="tablist"
          aria-label="计划视图切换"
          className="inline-flex items-center gap-1 rounded-[12px] p-1"
          style={{ background: "var(--bg-subtle)" }}
        >
          {(
            [
              { id: "plans" as const, label: "我的计划", count: todoPlans.length, Icon: ListChecks },
              { id: "routines" as const, label: "定时任务", count: snapshot.routines.length, Icon: Clock },
              { id: "quotas" as const, label: "额度重置", count: quotaCards.length, Icon: Gauge },
            ] as const
          ).map(({ id, label, count, Icon }) => {
            const selected = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-[9px] border-0 px-3.5 py-1.5 cursor-pointer outline-none transition-all duration-150",
                  selected ? "shadow-[var(--shadow-xs)]" : "bg-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06]",
                )}
                style={{
                  background: selected ? "var(--bg-card)" : "transparent",
                  color: selected ? "var(--ink-primary)" : "var(--ink-secondary)",
                  fontSize: 13,
                  fontWeight: selected ? 500 : 400,
                }}
              >
                <Icon size={14} strokeWidth={selected ? 2 : 1.7} />
                <span>{label}</span>
                {count > 0 ? (
                  <span
                    className="tp-tabular rounded-full px-1.5 py-0.2"
                    style={{
                      fontSize: 11,
                      background: selected ? "var(--bg-subtle)" : "transparent",
                      color: "var(--ink-muted)",
                    }}
                  >
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </PageHeader>

      <div className="flex-1 overflow-y-auto px-8 pb-10">
        {activeTab === "plans" ? (
          <div className="flex max-w-[860px] flex-col gap-6">
            {/* Quick-add bar */}
            <section
              className="flex flex-col gap-3 rounded-[20px] px-5 py-4"
              style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex items-center gap-2.5">
                <input
                  className="tp-input flex-1"
                  value={quickTitle}
                  onChange={(e) => setQuickTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleAddPlan();
                    }
                  }}
                  placeholder="写下一项新计划，按 Enter 快速添加..."
                />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!quickTitle.trim() || submittingPlan}
                  onClick={() => void handleAddPlan()}
                >
                  <Plus size={14} /> 添加
                </Button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5">
                    <CalendarClock size={13} style={{ color: "var(--ink-muted)" }} />
                    <input
                      type="datetime-local"
                      value={quickDueLocal}
                      onChange={(e) => setQuickDueLocal(e.target.value)}
                      aria-label="截止时间"
                      className="rounded-[9px] border-0 px-2.5 py-1 text-[12px] outline-none"
                      style={{
                        background: "var(--bg-subtle)",
                        color: quickDueLocal ? "var(--ink-primary)" : "var(--ink-muted)",
                      }}
                    />
                  </label>

                  <div className="w-[104px]">
                    <SelectMenu
                      value={quickPriority}
                      onChange={setQuickPriority}
                      options={[
                        { value: "high", label: "高优先" },
                        { value: "normal", label: "普通" },
                        { value: "low", label: "低优先" },
                      ]}
                      className="w-full"
                    />
                  </div>

                  <div className="w-[104px]">
                    <SelectMenu
                      value={quickRepeat}
                      onChange={setQuickRepeat}
                      options={[
                        { value: "none", label: "不重复" },
                        { value: "daily", label: "每天" },
                        { value: "weekdays", label: "工作日" },
                        { value: "weekly", label: "每周" },
                      ]}
                      className="w-full"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowNoteInput((v) => !v)}
                    className="rounded-[8px] border-0 bg-transparent px-2 py-1 text-[12px] cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{ color: showNoteInput ? "var(--ink-primary)" : "var(--ink-muted)" }}
                  >
                    {showNoteInput ? "收起备注" : "添加备注"}
                  </button>
                </div>

                {snapshot.bots.length > 0 ? (
                  <div className="flex items-center gap-1.5">
                    <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>默认执行 Bot</span>
                    <div className="w-[124px]">
                      <SelectMenu
                        value={defaultBotId}
                        onChange={setDispatchBotId}
                        options={snapshot.bots.map((b) => ({ value: b.id, label: b.name }))}
                        className="w-full"
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              {showNoteInput ? (
                <textarea
                  className="tp-textarea"
                  rows={2}
                  value={quickNote}
                  onChange={(e) => setQuickNote(e.target.value)}
                  placeholder="补充背景、链接或预期产出（可选）"
                />
              ) : null}
            </section>

            {/* Todo checklist */}
            {plansLoading ? (
              <div className="py-12 text-center" style={{ fontSize: 13, color: "var(--ink-muted)" }}>
                正在加载计划...
              </div>
            ) : todoPlans.length === 0 && donePlans.length === 0 ? (
              <EmptyState
                icon={<ListChecks size={24} strokeWidth={1.6} />}
                title="还没有计划"
                body="在上方输入框写下今天要推进的事，需要时可以一键交给 Bot 执行并直接进入对话跟进。"
              />
            ) : (
              <>
                <section className="flex flex-col gap-2">
                  <div className="flex items-center justify-between px-1">
                    <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      待办 · {todoPlans.length}
                    </span>
                  </div>

                  {todoPlans.length === 0 ? (
                    <div
                      className="rounded-[16px] px-5 py-6 text-center"
                      style={{ background: "var(--bg-card)", fontSize: 13, color: "var(--ink-muted)" }}
                    >
                      当前没有待办计划
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {todoPlans.map((plan) => {
                        const pri = PRIORITY_META[plan.priority] ?? PRIORITY_META.normal;
                        const dueInfo = plan.dueAt ? formatDueAt(plan.dueAt, nowMs) : null;
                        const repeatText =
                          plan.repeatRule && plan.repeatRule !== "none" ? REPEAT_LABEL[plan.repeatRule] : null;
                        const linkedBot = plan.linkedBotId
                          ? snapshot.bots.find((b) => b.id === plan.linkedBotId)
                          : undefined;

                        return (
                          <article
                            key={plan.id}
                            className="tp-rise group flex items-start gap-3.5 rounded-[18px] px-4 py-3.5 transition-colors"
                            style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
                          >
                            <button
                              type="button"
                              aria-label={`标记「${plan.title}」为已完成`}
                              onClick={() => void handleTogglePlan(plan)}
                              className="mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full cursor-pointer transition-colors hover:border-[var(--ink-primary)]"
                              style={{
                                background: "transparent",
                                border: "1.5px solid var(--edge-strong)",
                              }}
                            />

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                <span
                                  style={{
                                    fontSize: 14.5,
                                    fontWeight: 500,
                                    color: "var(--ink-primary)",
                                    letterSpacing: "-0.01em",
                                  }}
                                >
                                  {plan.title}
                                </span>

                                {plan.priority !== "normal" ? (
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                    style={{
                                      fontSize: 11,
                                      background: "var(--bg-subtle)",
                                      color: pri.textColor,
                                    }}
                                  >
                                    <span
                                      className="h-1.5 w-1.5 rounded-full"
                                      style={{ background: pri.dotColor }}
                                    />
                                    {pri.label}
                                  </span>
                                ) : null}

                                {dueInfo ? (
                                  <span
                                    className="tp-tabular inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                    style={{
                                      fontSize: 11,
                                      background: "var(--bg-subtle)",
                                      color: dueInfo.overdue ? "var(--status-danger)" : "var(--ink-secondary)",
                                    }}
                                  >
                                    <CalendarClock size={11} />
                                    {dueInfo.label}
                                  </span>
                                ) : null}

                                {repeatText ? (
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                    style={{
                                      fontSize: 11,
                                      background: "var(--bg-subtle)",
                                      color: "var(--ink-tertiary)",
                                    }}
                                  >
                                    <Repeat size={10.5} />
                                    {repeatText}
                                  </span>
                                ) : null}

                                {linkedBot ? (
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                    style={{
                                      fontSize: 11,
                                      background: "var(--bg-subtle)",
                                      color: "var(--ink-tertiary)",
                                    }}
                                  >
                                    已交给 {linkedBot.name}
                                  </span>
                                ) : null}
                              </div>

                              {plan.note ? (
                                <p
                                  className="mt-1.5 whitespace-pre-wrap"
                                  style={{ fontSize: 13, lineHeight: 1.55, color: "var(--ink-secondary)" }}
                                >
                                  {plan.note}
                                </p>
                              ) : null}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {hasBots ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={dispatchingId === plan.id}
                                  title={`发送给 ${defaultBotName} 并跳转对话`}
                                  onClick={() => void handleDispatchPlan(plan)}
                                >
                                  <Send size={12} />
                                  {dispatchingId === plan.id ? "派发中..." : "交给 Bot 执行"}
                                </Button>
                              ) : null}

                              <button
                                type="button"
                                aria-label={`删除计划「${plan.title}」`}
                                onClick={() => void handleDeletePlan(plan.id)}
                                className="flex h-8 w-8 items-center justify-center rounded-[10px] border-0 bg-transparent cursor-pointer opacity-60 transition-opacity hover:bg-[var(--bg-hover)] hover:opacity-100"
                                style={{ color: "var(--ink-tertiary)" }}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Collapsible completed plans */}
                {donePlans.length > 0 ? (
                  <section className="flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={() => setDoneExpanded((v) => !v)}
                      className="flex items-center gap-1.5 self-start rounded-[8px] border-0 bg-transparent px-1 py-1 cursor-pointer hover:bg-[var(--bg-hover)]"
                      style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-muted)" }}
                    >
                      {doneExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <span>已完成 · {donePlans.length}</span>
                    </button>

                    {doneExpanded ? (
                      <div className="flex flex-col gap-1.5">
                        {donePlans.map((plan) => (
                          <article
                            key={plan.id}
                            className="flex items-center gap-3.5 rounded-[16px] px-4 py-3"
                            style={{
                              background: "var(--bg-card)",
                              opacity: 0.72,
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            <button
                              type="button"
                              aria-label={`恢复「${plan.title}」为待办`}
                              onClick={() => void handleTogglePlan(plan)}
                              className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-0 cursor-pointer"
                              style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)" }}
                            >
                              <Check size={11} strokeWidth={2.5} />
                            </button>

                            <div className="min-w-0 flex-1">
                              <span
                                className="line-through"
                                style={{ fontSize: 14, color: "var(--ink-secondary)" }}
                              >
                                {plan.title}
                              </span>
                              {plan.completedAt ? (
                                <span
                                  className="ml-2.5"
                                  style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                                >
                                  完成于 {timeAgo(plan.completedAt)}
                                </span>
                              ) : null}
                            </div>

                            <button
                              type="button"
                              aria-label={`删除已完成计划「${plan.title}」`}
                              onClick={() => void handleDeletePlan(plan.id)}
                              className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              <Trash2 size={13.5} />
                            </button>
                          </article>
                        ))}
                      </div>
                    ) : null}
                  </section>
                ) : null}
              </>
            )}
          </div>
        ) : activeTab === "routines" ? (
          snapshot.routines.length === 0 ? (
            <EmptyState
              icon={<Clock size={24} strokeWidth={1.6} />}
              title="还没有定时任务"
              body={
                hasBots
                  ? "比如每个工作日早上九点，让助理把昨天的消息整理成一份日报发给你。"
                  : "定时任务要交给一个 Bot 去做。先去新建一个 Bot。"
              }
              action={
                hasBots ? (
                  <Button variant="primary" onClick={() => setCreateOpen(true)}>
                    <Plus size={14} /> 新建定时任务
                  </Button>
                ) : (
                  <Button variant="secondary" onClick={() => setActiveSection("messages")}>
                    回到消息
                  </Button>
                )
              }
            />
          ) : (
            <div className="flex max-w-[860px] flex-col gap-2.5">
              {snapshot.routines.map((rt) => {
                const bot = snapshot.bots.find((b) => b.id === rt.botId);
                const group = snapshot.groups.find((g) => g.id === rt.targetGroupId);
                const status = rt.lastStatus ? STATUS[rt.lastStatus] : null;
                return (
                  <article
                    key={rt.id}
                    className="tp-rise flex items-start gap-4 rounded-[20px] px-5 py-4 transition-opacity"
                    style={{ background: "var(--bg-card)", opacity: rt.enabled ? 1 : 0.62 }}
                  >
                    <BotAvatar bot={bot ?? { id: rt.botId, name: "Bot" }} size={38} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                        <h2 style={{ fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em" }}>{rt.name}</h2>
                        <span style={{ fontSize: 13, color: "var(--ink-secondary)" }}>{rt.scheduleLabel}</span>
                      </div>
                      <div className="mt-0.5" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                        {bot?.name ?? "Bot"} 来做 · {group ? `发到「${group.name}」` : CHANNEL_LABEL[rt.channel]}
                        <span className="font-mono-code ml-2" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                          {rt.cronExpr}
                        </span>
                      </div>
                      <p
                        className="mt-2.5 line-clamp-2"
                        style={{ fontSize: 13.5, lineHeight: 1.6, color: "var(--ink-secondary)" }}
                      >
                        {rt.prompt}
                      </p>
                      {status ? (
                        <div
                          className="mt-2.5 flex items-center gap-2"
                          style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}
                        >
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: status.color }} />
                          <span className="shrink-0">
                            {status.label}
                            {rt.lastRunAt ? ` · ${timeAgo(rt.lastRunAt)}` : ""}
                          </span>
                          {rt.lastSummary ? <span className="truncate">— {rt.lastSummary}</span> : null}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={runningId === rt.id}
                        onClick={() => void handleRunNow(rt.id)}
                      >
                        <Play size={13} /> {runningId === rt.id ? "运行中" : "现在跑"}
                      </Button>
                      <Switch
                        checked={rt.enabled}
                        onChange={(next) => void updateRoutine(rt.id, { enabled: next })}
                      />
                      <button
                        type="button"
                        aria-label={`删除定时任务「${rt.name}」`}
                        disabled={deletingRoutineId === rt.id}
                        onClick={() => void handleDeleteRoutine(rt.id)}
                        className="flex h-8 w-8 items-center justify-center rounded-[10px] border-0 bg-transparent cursor-pointer opacity-60 transition-opacity hover:bg-[var(--bg-hover)] hover:opacity-100"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )
        ) : quotaCards.length === 0 ? (
          <EmptyState
            icon={<Gauge size={24} strokeWidth={1.6} />}
            title="暂未连接模型账号"
            body="连接 Claude、Codex、Gemini 或 OpenAI 账号后，这里会实时展示各账号的剩余额度与 5 小时 / 7 天重置倒计时。"
            action={
              <Button
                variant="primary"
                onClick={() =>
                  window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }))
                }
              >
                前往设置连接
              </Button>
            }
          />
        ) : (
          <div className="flex max-w-[860px] flex-col gap-3">
            {quotaCards.map((row) => {
              const fiveHourReset = formatResetDisplay(row.fiveHourResetsAt, nowMs);
              const sevenDayReset = formatResetDisplay(row.sevenDayResetsAt, nowMs);
              const hasWindows = row.fiveHourLeft !== null || row.sevenDayLeft !== null;

              return (
                <article
                  key={row.id}
                  className="tp-rise flex flex-col gap-3.5 rounded-[20px] px-5 py-4"
                  style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  {/* Account Header */}
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{
                          background: !row.available
                            ? "var(--edge-strong)"
                            : row.isLow
                              ? "var(--status-warning)"
                              : "var(--status-online)",
                        }}
                      />
                      <ModelFamilyIcon family={row.family} size={14} />
                      <span
                        className="truncate"
                        style={{ fontSize: 15, fontWeight: 400, color: "var(--ink-primary)" }}
                      >
                        {row.accountName}
                      </span>
                      <span
                        className="shrink-0 rounded-[6px] px-1.5 py-0.5"
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          background: "var(--bg-subtle)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {row.engineTag}
                      </span>
                      {row.planLabel ? (
                        <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>{row.planLabel}</span>
                      ) : null}
                    </div>

                    {row.tokensToday > 0 ? (
                      <span className="tp-tabular shrink-0" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                        今日{" "}
                        {row.tokensToday >= 1000
                          ? `${(row.tokensToday / 1000).toFixed(1)}k tok`
                          : `${row.tokensToday} tok`}
                      </span>
                    ) : null}
                  </div>

                  {/* 5-hour & 7-day Windows */}
                  {hasWindows ? (
                    <div
                      className={cn(
                        "grid gap-4",
                        row.fiveHourLeft !== null && row.sevenDayLeft !== null ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1",
                      )}
                    >
                      {row.fiveHourLeft !== null ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>5 小时额度</span>
                            <span
                              className="tp-tabular"
                              style={{
                                fontSize: 13,
                                fontWeight: 500,
                                color: row.fiveHourLeft < 20 ? "var(--status-warning)" : "var(--ink-primary)",
                              }}
                            >
                              剩余 {row.fiveHourLeft}%
                            </span>
                          </div>
                          <div
                            className="h-[5px] w-full overflow-hidden rounded-full"
                            style={{ background: "var(--bg-subtle)" }}
                          >
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${row.fiveHourLeft}%`,
                                background: row.fiveHourLeft < 20 ? "var(--status-warning)" : "var(--ink-primary)",
                              }}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                            <span>5小时重置倒计时</span>
                            <span className="tp-tabular">
                              {fiveHourReset
                                ? fiveHourReset.exact
                                  ? `${fiveHourReset.countdown} · ${fiveHourReset.exact}`
                                  : fiveHourReset.countdown
                                : row.resetLabel || "等待窗口数据"}
                            </span>
                          </div>
                        </div>
                      ) : null}

                      {row.sevenDayLeft !== null ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>7 天额度</span>
                            <span
                              className="tp-tabular"
                              style={{
                                fontSize: 13,
                                fontWeight: 500,
                                color: row.sevenDayLeft < 20 ? "var(--status-warning)" : "var(--ink-primary)",
                              }}
                            >
                              剩余 {row.sevenDayLeft}%
                            </span>
                          </div>
                          <div
                            className="h-[5px] w-full overflow-hidden rounded-full"
                            style={{ background: "var(--bg-subtle)" }}
                          >
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${row.sevenDayLeft}%`,
                                background: row.sevenDayLeft < 20 ? "var(--status-warning)" : "var(--ink-secondary)",
                              }}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                            <span>7天重置时间</span>
                            <span className="tp-tabular">
                              {sevenDayReset
                                ? sevenDayReset.exact
                                  ? `${sevenDayReset.countdown} · ${sevenDayReset.exact}`
                                  : sevenDayReset.countdown
                                : "滚动周期"}
                            </span>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Per-model quotas (e.g. Gemini / AGY pools) */}
                  {row.modelQuotas.length > 0 ? (
                    <div className="flex flex-col gap-2 pt-0.5">
                      {row.modelQuotas.map((mq) => {
                        const pct = clampPct(mq.leftPct);
                        const mqReset = formatResetDisplay(mq.resetsAt, nowMs);
                        return (
                          <div key={mq.name} className="flex flex-col gap-1">
                            <div className="flex items-center justify-between gap-2">
                              <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>{mq.name}</span>
                              <div className="flex items-center gap-2.5">
                                {mqReset ? (
                                  <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                                    {mqReset.exact ? `${mqReset.countdown} · ${mqReset.exact}` : mqReset.countdown}
                                  </span>
                                ) : null}
                                <span
                                  className="tp-tabular"
                                  style={{
                                    fontSize: 12.5,
                                    fontWeight: 500,
                                    color: pct < 20 ? "var(--status-warning)" : "var(--ink-primary)",
                                  }}
                                >
                                  余 {pct}%
                                </span>
                              </div>
                            </div>
                            <div
                              className="h-[4px] w-full overflow-hidden rounded-full"
                              style={{ background: "var(--bg-subtle)" }}
                            >
                              <div
                                className="h-full rounded-full transition-all duration-300"
                                style={{
                                  width: `${pct}%`,
                                  background: pct < 20 ? "var(--status-warning)" : "var(--ink-primary)",
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {!hasWindows && row.modelQuotas.length === 0 ? (
                    <div className="flex items-center justify-between gap-2" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                      <span>已连接就绪</span>
                      <span>{row.resetLabel || "按使用量实时计费 / 无固定重置窗口"}</span>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建定时任务"
        subtitle={`按 ${LOCAL_TZ} 时间运行。`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button variant="primary" disabled={!canSaveRoutine} onClick={() => void handleCreateRoutine()}>
              保存
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <label>
            <span className="tp-label">名字</span>
            <input className="tp-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="任务名称" />
          </label>
          <label>
            <span className="tp-label">让它做什么</span>
            <textarea
              className="tp-textarea"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="把昨天所有群里的进展整理成五条以内的要点，发给我。"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="tp-label">谁来做</span>
              <SelectMenu
                value={botId || snapshot.me.assistantBotId || snapshot.bots[0]?.id || ""}
                onChange={setBotId}
                options={snapshot.bots.map((b) => ({ value: b.id, label: b.name }))}
                className="w-full"
              />
            </div>
            <div>
              <span className="tp-label">结果发到</span>
              <SelectMenu
                value={targetGroupId}
                onChange={setTargetGroupId}
                options={[
                  { value: "none", label: "它和我的私聊" },
                  ...snapshot.groups.map((g) => ({ value: g.id, label: g.name })),
                ]}
                className="w-full"
              />
            </div>
          </div>
          <div className="grid grid-cols-[1fr_1fr_1fr] gap-3">
            <label>
              <span className="tp-label">什么时候</span>
              <input className="tp-input" value={scheduleLabel} onChange={(e) => setScheduleLabel(e.target.value)} />
            </label>
            <label>
              <span className="tp-label">Cron</span>
              <input
                className="tp-input font-mono-code"
                value={cronExpr}
                onChange={(e) => setCronExpr(e.target.value)}
              />
            </label>
            <div>
              <span className="tp-label">方式</span>
              <SelectMenu
                value={channel}
                onChange={setChannel}
                options={[
                  { value: "in_app", label: "3pace 里" },
                  { value: "telegram", label: "Telegram" },
                  { value: "webhook", label: "Webhook" },
                ]}
                className="w-full"
              />
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
