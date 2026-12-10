import type { EngineAccountStatus, EventTriggerRule, RoutineItem, ScriptRoutineConfig } from "@3pace/shared";
import { BotAvatar, Button, Modal, SelectMenu, cn } from "@3pace/ui";
import {
  Activity,
  ArrowUpRight,
  Bell,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  ListTodo,
  Pencil,
  Play,
  Plus,
  Repeat,
  Send,
  Terminal,
  Trash2,
  XCircle,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { BrandLogo } from "./studio/BrandLogo.tsx";
import { EventTriggersTab } from "./plans/EventTriggersTab.tsx";
import { formatHumanCron } from "./plans/MonthRoutinesTab.tsx";
import { PlanEditorModal } from "./plans/PlanEditorModal.tsx";
import { SubscriptionBillingModal } from "./plans/SubscriptionBillingModal.tsx";
import {
  LOCAL_TZ,
  PRIORITY_META,
  REPEAT_LABEL,
  WEEKDAY_LABELS,
  addDays,
  buildCalendarBillingEvents,
  buildConnectedQuotaCards,
  doesPlanMatchDate,
  doesRoutineRunOnDate,
  formatMoneyAmount,
  fromDateKey,
  getIsoWeekNumber,
  getMonthCalendarWeeks,
  getRoutineTimeLabel,
  getWeekDays,
  startOfDay,
  summarizeBillingTotals,
  toDateKey,
  type CalendarBillingEvent,
  type PlanDraft,
  type PlanItem,
} from "./plans/types.ts";

type SelectionScope = "day" | "week";
type AutomationSubTab = "scheduled" | "triggers";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

/** Whisper-light shadows: airy, breathable, never puffy */
const SHADOW_WHISPER =
  "0 1px 2px rgba(15, 23, 42, 0.03), 0 3px 10px -4px rgba(15, 23, 42, 0.055)";
const SHADOW_WHISPER_ACTIVE =
  "0 2px 5px rgba(15, 23, 42, 0.055), 0 8px 20px -6px rgba(15, 23, 42, 0.11)";
const SHADOW_POPOVER =
  "0 16px 40px -10px rgba(15, 23, 42, 0.14), 0 2px 8px rgba(15, 23, 42, 0.05)";

const ROUTINE_PRESETS = [
  { label: "工作日 09:00", cron: "0 9 * * 1-5" },
  { label: "每天 18:00", cron: "0 18 * * *" },
  { label: "每周一 09:30", cron: "30 9 * * 1" },
  { label: "每周五 17:00", cron: "0 17 * * 5" },
] as const;

/** Feather-light neutral soft-slate toggle — refined, neither bright green nor heavy black */
function LightToggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={cn(
        "relative inline-flex h-[18px] w-[30px] shrink-0 cursor-pointer items-center rounded-full border-0 p-[2px] transition-colors duration-150",
        checked ? "bg-[#71717A]" : "bg-[#E4E4E7]",
      )}
    >
      <span
        className={cn(
          "h-[14px] w-[14px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.14)] transition-transform duration-150",
          checked ? "translate-x-[12px]" : "translate-x-0",
        )}
      />
    </button>
  );
}

function sortTimeKey(label: string): string {
  const m = label.match(/(\d{1,2}):(\d{2})/);
  if (m) return `${m[1]!.padStart(2, "0")}:${m[2]}`;
  return `99:${label}`;
}

function formatRunTimestamp(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(ts).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRelativeDayLabel(dateKey: string, todayKey: string): string {
  if (dateKey === todayKey) return "今天";
  const d = fromDateKey(dateKey);
  const t = fromDateKey(todayKey);
  const diffDays = Math.round((d.getTime() - t.getTime()) / 86_400_000);
  if (diffDays === 1) return "明天";
  if (diffDays === 2) return "后天";
  const w = WEEKDAY_LABELS[(d.getDay() + 6) % 7] ?? "";
  return `${d.getMonth() + 1}/${d.getDate()} 周${w}`;
}

function isRawCommandText(text?: string | null): boolean {
  if (!text) return true;
  const trimmed = text.trim();
  return /^(node|python|python3|bash|sh|zsh|curl|pnpm|npm|tsx)\s+/i.test(trimmed);
}

export function RoutinesView() {
  const { snapshot, updateRoutine, refreshSnapshot } = useAppState();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const today = useMemo(() => startOfDay(new Date(nowMs)), [nowMs]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  // Active day / week state
  const [selectionScope, setSelectionScope] = useState<SelectionScope>("day");
  const [selectedDateKey, setSelectedDateKey] = useState<string>(todayKey);
  const [weekAnchorDate, setWeekAnchorDate] = useState<Date>(() => today);

  // Month picker popover state
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState(() => today.getFullYear());
  const [pickerMonth, setPickerMonth] = useState(() => today.getMonth());
  const monthPickerRef = useRef<HTMLDivElement | null>(null);

  // Create dropdown state
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const createMenuRef = useRef<HTMLDivElement | null>(null);

  // Automation section sub-tab
  const [automationSubTab, setAutomationSubTab] = useState<AutomationSubTab>("scheduled");

  // Quick plan add
  const [quickTitle, setQuickTitle] = useState("");
  const [quickSaving, setQuickSaving] = useState(false);

  // Live data
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [scriptRoutines, setScriptRoutines] = useState<ScriptRoutineConfig[]>([]);
  const [eventTriggers, setEventTriggers] = useState<EventTriggerRule[]>([]);
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [enginesLoading, setEnginesLoading] = useState(true);

  // Modals
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [planDraft, setPlanDraft] = useState<PlanDraft | null>(null);
  const [savingPlan, setSavingPlan] = useState(false);
  const [dispatchingPlanId, setDispatchingPlanId] = useState<string | null>(null);

  const [billingModalOpen, setBillingModalOpen] = useState(false);
  const [billingModalFocusId, setBillingModalFocusId] = useState<string | null>(null);

  const [routineModalOpen, setRoutineModalOpen] = useState(false);
  const [editingRoutineId, setEditingRoutineId] = useState<string | null>(null);
  const [savingRoutine, setSavingRoutine] = useState(false);
  const [routineError, setRoutineError] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [routineName, setRoutineName] = useState("");
  const [routineBotId, setRoutineBotId] = useState("");
  const [targetGroupId, setTargetGroupId] = useState("none");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [scheduleLabel, setScheduleLabel] = useState("工作日 09:00");
  const [prompt, setPrompt] = useState("");

  const botById = useMemo(() => new Map(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);
  const defaultBotId = useMemo(() => {
    if (snapshot.me.assistantBotId && snapshot.bots.some((b) => b.id === snapshot.me.assistantBotId)) {
      return snapshot.me.assistantBotId;
    }
    const celine = snapshot.bots.find((b) => b.name.trim().toLowerCase() === "celine");
    return celine?.id ?? snapshot.bots[0]?.id ?? "";
  }, [snapshot.bots, snapshot.me.assistantBotId]);

  useEffect(() => {
    if (!createMenuOpen && !monthPickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (createMenuOpen && createMenuRef.current && !createMenuRef.current.contains(e.target as Node)) {
        setCreateMenuOpen(false);
      }
      if (monthPickerOpen && monthPickerRef.current && !monthPickerRef.current.contains(e.target as Node)) {
        setMonthPickerOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [createMenuOpen, monthPickerOpen]);

  const loadPlans = useCallback(async () => {
    try {
      const res = await fetch(`${API_ORIGIN}/api/plans`);
      if (!res.ok) return;
      const data = (await res.json()) as { plans?: PlanItem[] } | PlanItem[];
      if (Array.isArray(data)) setPlans(data);
      else if (Array.isArray(data.plans)) setPlans(data.plans);
    } catch {
      // ignore
    }
  }, []);

  const loadEngines = useCallback(async () => {
    setEnginesLoading(true);
    try {
      const res = await desktopApi.fetchEnginesStatus();
      if (res?.engines) setEngines(res.engines);
    } finally {
      setEnginesLoading(false);
    }
  }, []);

  const loadAutomations = useCallback(async () => {
    try {
      const [scripts, triggers] = await Promise.all([
        desktopApi.fetchScriptRoutines(),
        desktopApi.fetchEventTriggers(),
      ]);
      setScriptRoutines(scripts);
      setEventTriggers(triggers);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadPlans();
    void loadEngines();
    void loadAutomations();
  }, [loadPlans, loadEngines, loadAutomations]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Week strip & month popover dates
  const weekDays = useMemo(() => getWeekDays(weekAnchorDate), [weekAnchorDate]);
  const activeIsoWeek = useMemo(() => getIsoWeekNumber(weekDays[0]!), [weekDays]);
  const selectedDate = useMemo(() => fromDateKey(selectedDateKey), [selectedDateKey]);
  const activeTargetDates = useMemo(
    () => (selectionScope === "week" ? weekDays : [selectedDate]),
    [selectionScope, weekDays, selectedDate],
  );

  const pickerMonthWeeks = useMemo(
    () => getMonthCalendarWeeks(pickerYear, pickerMonth),
    [pickerYear, pickerMonth],
  );

  const quotaCards = useMemo(() => buildConnectedQuotaCards(engines), [engines]);
  const billingTotals = useMemo(() => summarizeBillingTotals(quotaCards), [quotaCards]);

  const weekBillingByDate = useMemo<Map<string, CalendarBillingEvent[]>>(() => {
    return buildCalendarBillingEvents(quotaCards, weekDays, nowMs);
  }, [quotaCards, weekDays, nowMs]);

  const scheduledScripts = useMemo(
    () => scriptRoutines.filter((s) => Boolean(s.schedule && s.schedule.trim())),
    [scriptRoutines],
  );
  const scheduledTriggers = useMemo(
    () =>
      eventTriggers.filter(
        (t) => t.source === "cron" && Boolean(t.matchFilter && t.matchFilter.trim()),
      ),
    [eventTriggers],
  );

  const weekDayMeta = useMemo(() => {
    const map = new Map<
      string,
      { hasPlans: boolean; planCount: number; hasAuto: boolean; billing: CalendarBillingEvent[] }
    >();
    for (const day of weekDays) {
      const key = toDateKey(day);
      const pendingPlans = plans.filter((p) => doesPlanMatchDate(p, key) && p.status !== "done");
      const hasAuto =
        snapshot.routines.some((rt) => rt.enabled && doesRoutineRunOnDate(rt, day)) ||
        scheduledScripts.some(
          (sc) => sc.enabled && sc.schedule && doesRoutineRunOnDate({ cronExpr: sc.schedule } as RoutineItem, day),
        ) ||
        scheduledTriggers.some((tr) => {
          const expr = tr.matchFilter?.trim() ?? "";
          return tr.enabled && Boolean(expr) && doesRoutineRunOnDate({ cronExpr: expr } as RoutineItem, day);
        });
      map.set(key, {
        hasPlans: pendingPlans.length > 0,
        planCount: pendingPlans.length,
        hasAuto,
        billing: weekBillingByDate.get(key) ?? [],
      });
    }
    return map;
  }, [weekDays, plans, snapshot.routines, scheduledScripts, scheduledTriggers, weekBillingByDate]);

  const activePlans = useMemo(() => {
    const seen = new Map<string, { plan: PlanItem; dateKey: string }>();
    for (const d of activeTargetDates) {
      const dk = toDateKey(d);
      for (const p of plans) {
        if (doesPlanMatchDate(p, dk) && !seen.has(p.id)) {
          seen.set(p.id, { plan: p, dateKey: dk });
        }
      }
    }
    return Array.from(seen.values()).sort((a, b) => {
      if (a.plan.status !== b.plan.status) return a.plan.status === "done" ? 1 : -1;
      const prioOrder = { high: 0, normal: 1, low: 2 } as const;
      return prioOrder[a.plan.priority] - prioOrder[b.plan.priority];
    });
  }, [plans, activeTargetDates]);

  const activeAutomations = useMemo(() => {
    const list: Array<
      | {
          kind: "routine";
          id: string;
          name: string;
          enabled: boolean;
          timeLabel: string;
          scheduleText: string;
          bot?: ReturnType<typeof botById.get>;
          lastOk?: boolean;
          item: RoutineItem;
        }
      | {
          kind: "script";
          id: string;
          name: string;
          enabled: boolean;
          timeLabel: string;
          scheduleText: string;
          notifyMode: string;
          lastOk?: boolean;
          item: ScriptRoutineConfig;
        }
      | {
          kind: "trigger";
          id: string;
          name: string;
          enabled: boolean;
          timeLabel: string;
          scheduleText: string;
          lastOk?: boolean;
          item: EventTriggerRule;
        }
    > = [];

    for (const rt of snapshot.routines) {
      if (!activeTargetDates.some((d) => doesRoutineRunOnDate(rt, d))) continue;
      list.push({
        kind: "routine",
        id: rt.id,
        name: rt.name,
        enabled: rt.enabled,
        timeLabel: getRoutineTimeLabel(rt) || rt.scheduleLabel,
        scheduleText: formatHumanCron(rt.cronExpr) || rt.scheduleLabel,
        bot: botById.get(rt.botId),
        lastOk: rt.lastRunAt ? rt.lastStatus !== "failed" : undefined,
        item: rt,
      });
    }

    for (const sc of scheduledScripts) {
      if (
        !sc.schedule ||
        !activeTargetDates.some((d) => doesRoutineRunOnDate({ cronExpr: sc.schedule } as RoutineItem, d))
      ) {
        continue;
      }
      const ok = sc.lastRunAt
        ? sc.lastExitCode === 0 || sc.lastExitCode == null
        : undefined;
      list.push({
        kind: "script",
        id: sc.id,
        name: sc.name,
        enabled: sc.enabled,
        timeLabel:
          getRoutineTimeLabel({ cronExpr: sc.schedule, scheduleLabel: "" } as RoutineItem) ||
          formatHumanCron(sc.schedule),
        scheduleText: formatHumanCron(sc.schedule) || sc.schedule,
        notifyMode: sc.notifyMode === "chat_and_wake" ? "群内告警" : "仅提醒",
        lastOk: ok,
        item: sc,
      });
    }

    for (const tr of scheduledTriggers) {
      const expr = tr.matchFilter?.trim() ?? "";
      if (!expr || !activeTargetDates.some((d) => doesRoutineRunOnDate({ cronExpr: expr } as RoutineItem, d))) {
        continue;
      }
      list.push({
        kind: "trigger",
        id: tr.id,
        name: tr.name,
        enabled: tr.enabled,
        timeLabel:
          getRoutineTimeLabel({ cronExpr: expr, scheduleLabel: "" } as RoutineItem) || formatHumanCron(expr),
        scheduleText: formatHumanCron(expr) || expr,
        lastOk: tr.lastTriggeredAt ? true : undefined,
        item: tr,
      });
    }

    return list.sort((a, b) => sortTimeKey(a.timeLabel).localeCompare(sortTimeKey(b.timeLabel)));
  }, [snapshot.routines, scheduledScripts, scheduledTriggers, activeTargetDates, botById]);

  // Deduplicated "近期提醒" (max 4, deduplicated by title+kind so Codex reset doesn't repeat twice!)
  const upcomingReminders = useMemo(() => {
    const items: Array<{
      id: string;
      tone: "indigo" | "amber" | "red";
      title: string;
      subtitle: string;
      whenLabel: string;
      brandSlug?: string;
      engineTag?: string;
      onClick: () => void;
    }> = [];

    for (const sc of scriptRoutines) {
      if (sc.lastExitCode != null && sc.lastExitCode !== 0) {
        items.push({
          id: `fail-${sc.id}`,
          tone: "red",
          title: sc.name,
          subtitle: `上次运行异常`,
          whenLabel: "需处理",
          onClick: () => setAutomationSubTab("scheduled"),
        });
      }
    }

    const next3Days = [0, 1, 2].map((o) => addDays(today, o));
    const seenPlan = new Set<string>();
    for (const d of next3Days) {
      const dk = toDateKey(d);
      const matched = plans.filter(
        (p) => p.status !== "done" && !seenPlan.has(p.id) && doesPlanMatchDate(p, dk),
      );
      for (const p of matched.slice(0, 2)) {
        seenPlan.add(p.id);
        items.push({
          id: `plan-${p.id}`,
          tone: "indigo",
          title: p.title,
          subtitle: p.priority === "high" ? "高优计划" : "个人计划",
          whenLabel: formatRelativeDayLabel(dk, todayKey),
          onClick: () => {
            setWeekAnchorDate(d);
            setSelectedDateKey(dk);
            setSelectionScope("day");
          },
        });
      }
    }

    const next10Days = Array.from({ length: 10 }, (_, i) => addDays(today, i));
    const billingMap = buildCalendarBillingEvents(quotaCards, next10Days, nowMs);
    const seenTitleKey = new Set<string>();
    for (const d of next10Days) {
      const dk = toDateKey(d);
      for (const ev of billingMap.get(dk) ?? []) {
        const dedupKey = `${ev.rowId}:${ev.kind}`;
        if (seenTitleKey.has(dedupKey)) continue;
        seenTitleKey.add(dedupKey);
        items.push({
          id: `bill-${ev.id}`,
          tone: "amber",
          title: ev.title,
          subtitle: ev.subtitle,
          whenLabel: formatRelativeDayLabel(dk, todayKey),
          brandSlug: ev.brandSlug,
          engineTag: ev.engineTag,
          onClick: () => {
            setBillingModalFocusId(ev.rowId);
            setBillingModalOpen(true);
          },
        });
        if (items.length >= 4) break;
      }
      if (items.length >= 4) break;
    }

    return items.slice(0, 4);
  }, [scriptRoutines, plans, quotaCards, today, todayKey, nowMs]);

  const activeRunningProcesses = useMemo(
    () => (snapshot.processes ?? []).filter((p) => p.status === "running"),
    [snapshot.processes],
  );

  // Clean "运行动态" (max 4, strips raw `node xxx.cjs` CLI commands)
  const recentRuns = useMemo(() => {
    const rows: Array<{
      id: string;
      name: string;
      detail: string | null;
      timestamp: number;
      ok: boolean;
    }> = [];
    for (const rt of snapshot.routines) {
      if (!rt.lastRunAt) continue;
      rows.push({
        id: `rt-${rt.id}-${rt.lastRunAt}`,
        name: rt.name,
        detail: rt.lastSummary || null,
        timestamp: rt.lastRunAt,
        ok: rt.lastStatus !== "failed",
      });
    }
    for (const sc of scriptRoutines) {
      if (!sc.lastRunAt) continue;
      const ok = sc.lastExitCode === 0 || sc.lastExitCode == null;
      const raw = sc.lastOutputSnippet && !isRawCommandText(sc.lastOutputSnippet) ? sc.lastOutputSnippet : null;
      rows.push({
        id: `sc-${sc.id}-${sc.lastRunAt}`,
        name: sc.name,
        detail: raw,
        timestamp: sc.lastRunAt,
        ok,
      });
    }
    for (const tr of eventTriggers) {
      if (!tr.lastTriggeredAt) continue;
      rows.push({
        id: `tr-${tr.id}-${tr.lastTriggeredAt}`,
        name: tr.name,
        detail: tr.matchFilter ? `匹配：${tr.matchFilter}` : null,
        timestamp: tr.lastTriggeredAt,
        ok: true,
      });
    }
    return rows.sort((a, b) => b.timestamp - a.timestamp).slice(0, 4);
  }, [snapshot.routines, scriptRoutines, eventTriggers]);

  // Handlers
  const handleSelectDay = (day: Date) => {
    setWeekAnchorDate(day);
    setSelectedDateKey(toDateKey(day));
    setSelectionScope("day");
    setMonthPickerOpen(false);
  };

  const handleSelectWeekFromPicker = (dayInWeek: Date) => {
    setWeekAnchorDate(dayInWeek);
    setSelectedDateKey(toDateKey(dayInWeek));
    setSelectionScope("week");
    setMonthPickerOpen(false);
  };

  const handleShiftWeek = (deltaWeeks: number) => {
    const nextAnchor = addDays(weekAnchorDate, deltaWeeks * 7);
    const nextWeekDays = getWeekDays(nextAnchor);
    setWeekAnchorDate(nextAnchor);
    setSelectedDateKey(toDateKey(nextWeekDays[0]!));
  };

  const handleJumpToday = () => {
    setWeekAnchorDate(today);
    setSelectedDateKey(todayKey);
    setSelectionScope("day");
    setPickerYear(today.getFullYear());
    setPickerMonth(today.getMonth());
    setMonthPickerOpen(false);
  };

  const toggleMonthPicker = () => {
    if (!monthPickerOpen) {
      const refDate = weekDays[3] ?? today;
      setPickerYear(refDate.getFullYear());
      setPickerMonth(refDate.getMonth());
    }
    setMonthPickerOpen((v) => !v);
  };

  const handleQuickAddPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed || quickSaving) return;
    setQuickSaving(true);
    try {
      const d = fromDateKey(selectedDateKey);
      d.setHours(18, 0, 0, 0);
      const res = await fetch(`${API_ORIGIN}/api/plans`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: trimmed,
          dueAt: d.getTime(),
          priority: "normal",
          repeatRule: "none",
          linkedBotId: defaultBotId || null,
        }),
      });
      if (res.ok) {
        setQuickTitle("");
        await loadPlans();
      }
    } finally {
      setQuickSaving(false);
    }
  };

  const openNewPlanModal = (prefillDateKey?: string) => {
    const d = fromDateKey(prefillDateKey || selectedDateKey || todayKey);
    d.setHours(18, 0, 0, 0);
    setEditingPlanId(null);
    setPlanDraft({
      title: "",
      note: "",
      dueAt: d.getTime(),
      priority: "normal",
      repeatRule: "none",
      remindBeforeMin: 15,
      linkedBotId: defaultBotId,
    });
    setPlanModalOpen(true);
  };

  const openEditPlanModal = (plan: PlanItem) => {
    setEditingPlanId(plan.id);
    setPlanDraft({
      id: plan.id,
      title: plan.title,
      note: plan.note ?? "",
      dueAt: plan.dueAt ?? null,
      priority: plan.priority,
      repeatRule: plan.repeatRule ?? "none",
      remindBeforeMin: plan.remindBeforeMin ?? null,
      linkedBotId: plan.linkedBotId ?? defaultBotId,
    });
    setPlanModalOpen(true);
  };

  const handleSavePlan = async (draft: PlanDraft) => {
    setSavingPlan(true);
    try {
      const payload = {
        title: draft.title.trim(),
        note: draft.note.trim() || undefined,
        dueAt: draft.dueAt,
        priority: draft.priority,
        repeatRule: draft.repeatRule,
        remindBeforeMin: draft.remindBeforeMin,
        linkedBotId: draft.linkedBotId || null,
      };
      const url = editingPlanId
        ? `${API_ORIGIN}/api/plans/${encodeURIComponent(editingPlanId)}`
        : `${API_ORIGIN}/api/plans`;
      const res = await fetch(url, {
        method: editingPlanId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        await loadPlans();
        setPlanModalOpen(false);
        setEditingPlanId(null);
      }
    } finally {
      setSavingPlan(false);
    }
  };

  const handleTogglePlan = async (plan: PlanItem) => {
    const nextStatus = plan.status === "done" ? "todo" : "done";
    setPlans((prev) => prev.map((p) => (p.id === plan.id ? { ...p, status: nextStatus } : p)));
    await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(plan.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: nextStatus }),
    });
    await loadPlans();
  };

  const handleDeletePlan = async (planId: string) => {
    setPlans((prev) => prev.filter((p) => p.id !== planId));
    await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(planId)}`, { method: "DELETE" });
    await loadPlans();
  };

  const handleDispatchPlan = async (plan: PlanItem) => {
    setDispatchingPlanId(plan.id);
    try {
      await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(plan.id)}/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ botId: plan.linkedBotId || defaultBotId }),
      });
      await loadPlans();
    } finally {
      setDispatchingPlanId(null);
    }
  };

  const openCreateRoutineModal = () => {
    setEditingRoutineId(null);
    setRoutineName("");
    setPrompt("");
    setRoutineBotId(defaultBotId);
    setTargetGroupId("none");
    setCronExpr("0 9 * * 1-5");
    setScheduleLabel("工作日 09:00");
    setRoutineError(null);
    setRoutineModalOpen(true);
  };

  const openEditRoutineModal = (rt: RoutineItem) => {
    setEditingRoutineId(rt.id);
    setRoutineName(rt.name);
    setPrompt(rt.prompt);
    setRoutineBotId(rt.botId || defaultBotId);
    setTargetGroupId(rt.targetGroupId ?? "none");
    setCronExpr(rt.cronExpr);
    setScheduleLabel(rt.scheduleLabel);
    setRoutineError(null);
    setRoutineModalOpen(true);
  };

  const handleSaveRoutine = async () => {
    if (!routineName.trim() || !prompt.trim() || savingRoutine) return;
    setSavingRoutine(true);
    setRoutineError(null);
    try {
      const payload = {
        name: routineName.trim(),
        botId: routineBotId || defaultBotId,
        targetGroupId: targetGroupId === "none" ? null : targetGroupId,
        scheduleLabel: scheduleLabel.trim() || cronExpr.trim(),
        cronExpr: cronExpr.trim(),
        timezone: LOCAL_TZ,
        channel: "in_app" as const,
        prompt: prompt.trim(),
      };
      const ok = editingRoutineId
        ? await desktopApi.patchRoutine(editingRoutineId, payload)
        : await desktopApi.createRoutine({ ...payload, enabled: true });
      if (!ok) {
        setRoutineError("保存失败，请检查服务连接");
        return;
      }
      await refreshSnapshot();
      setRoutineModalOpen(false);
    } finally {
      setSavingRoutine(false);
    }
  };

  const handleRunRoutine = async (id: string) => {
    setRunningId(id);
    try {
      await desktopApi.runRoutine(id);
      await refreshSnapshot();
    } finally {
      setRunningId(null);
    }
  };

  const handleRunScript = async (id: string) => {
    setRunningId(id);
    try {
      await desktopApi.runScriptRoutine(id);
      await loadAutomations();
      await refreshSnapshot();
    } finally {
      setRunningId(null);
    }
  };

  const handleToggleScript = async (id: string, enabled: boolean) => {
    setScriptRoutines((prev) => prev.map((s) => (s.id === id ? { ...s, enabled } : s)));
    await desktopApi.updateScriptRoutine(id, { enabled });
    await loadAutomations();
  };

  const handleToggleTrigger = async (id: string, enabled: boolean) => {
    setEventTriggers((prev) => prev.map((t) => (t.id === id ? { ...t, enabled } : t)));
    await desktopApi.updateEventTrigger(id, { enabled });
    await loadAutomations();
  };

  const weekMid = weekDays[3] ?? today;
  const isViewingTodayWeek = weekDays.some((d) => toDateKey(d) === todayKey);
  const selectedWeekdayLabel = WEEKDAY_LABELS[(selectedDate.getDay() + 6) % 7] ?? "";
  const scopeLabel =
    selectionScope === "week"
      ? `第 ${activeIsoWeek} 周 · ${weekDays[0]!.getMonth() + 1}/${weekDays[0]!.getDate()} – ${weekDays[6]!.getMonth() + 1}/${weekDays[6]!.getDate()}`
      : `${selectedDate.getMonth() + 1}月${selectedDate.getDate()}日 周${selectedWeekdayLabel}`;

  const billingText =
    billingTotals.totalUsd > 0
      ? `订阅 · ${formatMoneyAmount(billingTotals.totalUsd, "USD")}/月`
      : "订阅设置";

  return (
    <div
      className="h-full w-full overflow-y-auto bg-white px-11 pt-9 pb-12 text-[#18181B]"
      style={{ scrollbarGutter: "stable" }}
    >
      {/* 1. Top Header — Feather-light chrome (zero shadows on nav buttons, exact FilesHubShell scale) */}
      <header className="app-drag-region flex flex-wrap items-center justify-between gap-4 select-none">
        <div className="app-no-drag flex items-center gap-3.5">
          <button
            type="button"
            onClick={handleJumpToday}
            className="cursor-pointer border-0 bg-transparent p-0 text-[26px] leading-[1.15] font-semibold tracking-[-0.03em] text-[#18181B]"
          >
            日程
          </button>

          {/* Quiet Month Picker Trigger (zero shadow, subtle hover pill) */}
          <div className="relative" ref={monthPickerRef}>
            <button
              type="button"
              onClick={toggleMonthPicker}
              className="tp-tabular inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-[12.5px] font-medium text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#18181B]"
            >
              <Calendar size={13} className="text-[#A1A1AA]" />
              <span>
                {weekMid.getFullYear()}年{weekMid.getMonth() + 1}月 · W{activeIsoWeek}
              </span>
              <ChevronDown
                size={12.5}
                className={cn("text-[#A1A1AA] transition-transform", monthPickerOpen && "rotate-180")}
              />
            </button>

            {monthPickerOpen && (
              <div
                className="absolute top-full left-0 z-40 mt-2 w-[304px] rounded-[18px] bg-white p-4"
                style={{ boxShadow: SHADOW_POPOVER }}
              >
                <div className="mb-3 flex items-center justify-between">
                  <span className="tp-tabular text-[13px] font-semibold text-[#18181B]">
                    {pickerYear}年{pickerMonth + 1}月
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleJumpToday}
                      className="mr-1 cursor-pointer rounded-full border-0 bg-[#F4F4F5] px-2.5 py-0.5 text-[11px] font-medium text-[#52525B] hover:bg-[#E4E4E7]"
                    >
                      今天
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (pickerMonth === 0) {
                          setPickerYear((y) => y - 1);
                          setPickerMonth(11);
                        } else {
                          setPickerMonth((m) => m - 1);
                        }
                      }}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#71717A] hover:bg-[#F4F4F5]"
                    >
                      <ChevronLeft size={13.5} />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (pickerMonth === 11) {
                          setPickerYear((y) => y + 1);
                          setPickerMonth(0);
                        } else {
                          setPickerMonth((m) => m + 1);
                        }
                      }}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#71717A] hover:bg-[#F4F4F5]"
                    >
                      <ChevronRight size={13.5} />
                    </button>
                  </div>
                </div>

                <div className="mb-1.5 grid grid-cols-[26px_repeat(7,minmax(0,1fr))] gap-1 text-center text-[10.5px] text-[#A1A1AA]">
                  <div />
                  {WEEKDAY_LABELS.map((w) => (
                    <div key={w}>{w}</div>
                  ))}
                </div>

                <div className="flex flex-col gap-0.5">
                  {pickerMonthWeeks.map((week) => (
                    <div
                      key={week.weekKey}
                      className="grid grid-cols-[26px_repeat(7,minmax(0,1fr))] items-center gap-1"
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectWeekFromPicker(week.days[0]!)}
                        className="tp-tabular flex h-7 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[10px] text-[#A1A1AA] hover:bg-[#F4F4F5] hover:text-[#18181B]"
                      >
                        W{week.weekNumber}
                      </button>
                      {week.days.map((d) => {
                        const dk = toDateKey(d);
                        const inM = d.getMonth() === pickerMonth;
                        const isTd = dk === todayKey;
                        const isSel = dk === selectedDateKey;
                        return (
                          <button
                            key={dk}
                            type="button"
                            onClick={() => handleSelectDay(d)}
                            className={cn(
                              "tp-tabular flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 text-[12px] transition-colors",
                              isTd
                                ? "bg-[#18181B] font-semibold text-white"
                                : isSel
                                  ? "bg-[#EEF2FF] font-semibold text-[#4338CA]"
                                  : inM
                                    ? "bg-transparent text-[#18181B] hover:bg-[#F4F4F5]"
                                    : "bg-transparent text-[#D4D4D8] hover:bg-[#F4F4F5]",
                            )}
                          >
                            {d.getDate()}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Ultra-light week arrows */}
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => handleShiftWeek(-1)}
              aria-label="上一周"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#A1A1AA] transition-colors hover:bg-[#F4F4F5] hover:text-[#18181B]"
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              onClick={() => handleShiftWeek(1)}
              aria-label="下一周"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#A1A1AA] transition-colors hover:bg-[#F4F4F5] hover:text-[#18181B]"
            >
              <ChevronRight size={14} />
            </button>
            {(!isViewingTodayWeek || selectedDateKey !== todayKey || selectionScope === "week") && (
              <button
                type="button"
                onClick={handleJumpToday}
                className="ml-1 h-6 cursor-pointer rounded-full border-0 bg-[#F4F4F5] px-2.5 text-[11px] font-medium text-[#52525B] hover:bg-[#E4E4E7]"
              >
                今天
              </button>
            )}
          </div>
        </div>

        {/* Right Controls: Quiet flat scope toggle + single dark CTA */}
        <div className="app-no-drag flex items-center gap-2.5">
          <div className="inline-flex items-center rounded-full bg-[#F4F4F5] p-0.5">
            {(
              [
                { id: "day" as const, label: "当日" },
                { id: "week" as const, label: "整周" },
              ] as const
            ).map((s) => {
              const active = selectionScope === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectionScope(s.id)}
                  className={cn(
                    "cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11.5px] transition-all",
                    active
                      ? "bg-white font-medium text-[#18181B] shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                      : "bg-transparent text-[#71717A] hover:text-[#18181B]",
                  )}
                >
                  {s.label}
                </button>
              );
            })}
          </div>

          <div className="relative" ref={createMenuRef}>
            <button
              type="button"
              onClick={() => setCreateMenuOpen((v) => !v)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#18181B] px-3.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
            >
              <Plus size={13.5} strokeWidth={2.2} />
              <span>新建</span>
            </button>

            {createMenuOpen && (
              <div
                className="absolute top-full right-0 z-40 mt-2 w-[220px] rounded-[16px] bg-white p-1.5"
                style={{ boxShadow: SHADOW_POPOVER }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setCreateMenuOpen(false);
                    openNewPlanModal(selectedDateKey);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border-0 bg-transparent px-2.5 py-2 text-left hover:bg-[#F4F4F5]"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[#EEF2FF] text-[#4F46E5]">
                      <ListTodo size={13.5} />
                    </span>
                    <div>
                      <div className="text-[12.5px] font-medium text-[#18181B]">个人计划</div>
                      <div className="text-[10.5px] text-[#A1A1AA]">待办 · 会议 · 提醒</div>
                    </div>
                  </div>
                  <ArrowUpRight size={12} className="text-[#D4D4D8]" />
                </button>

                {snapshot.bots.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCreateMenuOpen(false);
                      openCreateRoutineModal();
                    }}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border-0 bg-transparent px-2.5 py-2 text-left hover:bg-[#F4F4F5]"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[#F4F4F5] text-[#52525B]">
                        <Clock size={13.5} />
                      </span>
                      <div>
                        <div className="text-[12.5px] font-medium text-[#18181B]">定时任务</div>
                        <div className="text-[10.5px] text-[#A1A1AA]">按 Cron 定时唤醒执行</div>
                      </div>
                    </div>
                    <ArrowUpRight size={12} className="text-[#D4D4D8]" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setCreateMenuOpen(false);
                    setAutomationSubTab("triggers");
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border-0 bg-transparent px-2.5 py-2 text-left hover:bg-[#F4F4F5]"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[#FFFBEB] text-[#D97706]">
                      <Zap size={13.5} />
                    </span>
                    <div>
                      <div className="text-[12.5px] font-medium text-[#18181B]">事件触发</div>
                      <div className="text-[10.5px] text-[#A1A1AA]">邮件 / Webhook 自动触发</div>
                    </div>
                  </div>
                  <ArrowUpRight size={12} className="text-[#D4D4D8]" />
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 2. Slim 1-Row Horizontal Week Strip (7 Pure-White Whisper-Shadow Cards) */}
      <section className="mt-5 grid grid-cols-7 gap-2.5 select-none">
        {weekDays.map((day, idx) => {
          const dk = toDateKey(day);
          const isToday = dk === todayKey;
          const isSelected = selectionScope === "day" && dk === selectedDateKey;
          const isWeekActive = selectionScope === "week";
          const meta = weekDayMeta.get(dk);
          const isWeekend = idx >= 5;

          return (
            <button
              key={dk}
              type="button"
              onClick={() => handleSelectDay(day)}
              className="group relative flex h-[62px] cursor-pointer flex-col justify-between rounded-[14px] border-0 bg-white px-3 py-2.5 text-left transition-all duration-150 hover:-translate-y-0.5"
              style={{
                boxShadow: isSelected
                  ? SHADOW_WHISPER_ACTIVE
                  : isWeekActive
                    ? "0 1px 4px rgba(15, 23, 42, 0.05), 0 6px 14px -6px rgba(15, 23, 42, 0.09)"
                    : SHADOW_WHISPER,
              }}
            >
              <div className="flex w-full items-center justify-between">
                <span
                  className={cn(
                    "text-[11px] font-medium",
                    isSelected ? "text-[#18181B]" : isWeekend ? "text-[#B4B4BC]" : "text-[#8E8E96]",
                  )}
                >
                  周{WEEKDAY_LABELS[idx]}
                </span>

                <div className="flex items-center gap-1">
                  {meta?.hasPlans && <span className="h-1.5 w-1.5 rounded-full bg-[#4F46E5]" />}
                  {meta?.hasAuto && <span className="h-1.5 w-1.5 rounded-full bg-[#71717A]/75" />}
                  {(meta?.billing.length ?? 0) > 0 && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]"
                      title={meta?.billing.map((b) => b.title).join("、")}
                    />
                  )}
                </div>
              </div>

              <div className="flex items-baseline justify-between gap-1">
                <span
                  className={cn(
                    "tp-tabular inline-flex items-center justify-center leading-none font-semibold tracking-[-0.025em]",
                    isToday
                      ? "h-6 min-w-6 rounded-full bg-[#18181B] px-1.5 text-[12.5px] text-white"
                      : isSelected
                        ? "text-[17px] text-[#18181B]"
                        : "text-[17px] text-[#3F3F46]",
                  )}
                >
                  {day.getDate()}
                </span>

                {(meta?.planCount ?? 0) > 0 && (
                  <span className="tp-tabular text-[10px] font-medium text-[#4F46E5]">
                    {meta!.planCount} 项
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </section>

      {/* 3. Airy Two-Column Editorial Workspace (Left Primary 1.75fr | Right Whisper Rail 1fr) */}
      <div className="mt-8 grid grid-cols-1 items-start gap-8 min-[880px]:grid-cols-[minmax(0,1.72fr)_minmax(268px,1fr)]">
        {/* LEFT PRIMARY COLUMN: 计划 + 自动化 */}
        <div className="flex min-w-0 flex-col gap-8">
          {/* Section A: 计划 */}
          <section>
            <div className="mb-3 flex items-center justify-between gap-2 select-none">
              <div className="flex items-baseline gap-2.5">
                <h2 className="m-0 text-[14px] font-semibold tracking-[-0.015em] text-[#18181B]">
                  计划
                </h2>
                <span className="tp-tabular text-[11.5px] text-[#A1A1AA]">{scopeLabel}</span>
              </div>
              <button
                type="button"
                onClick={() => openNewPlanModal(selectedDateKey)}
                className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium text-[#71717A] transition-colors hover:text-[#18181B]"
              >
                <Plus size={12} /> 详细新建
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              {activePlans.map(({ plan, dateKey }) => {
                const isDone = plan.status === "done";
                const prio = PRIORITY_META[plan.priority];
                const dispatching = dispatchingPlanId === plan.id;
                return (
                  <div
                    key={plan.id}
                    className="group flex items-center gap-3 rounded-[12px] bg-white px-3 py-2.5 transition-colors hover:bg-[#FAFAFB]"
                    style={{ boxShadow: SHADOW_WHISPER }}
                  >
                    <button
                      type="button"
                      onClick={() => void handleTogglePlan(plan)}
                      aria-label={isDone ? "标记未完成" : "标记已完成"}
                      className={cn(
                        "flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors",
                        isDone
                          ? "border-[#10B981] bg-[#10B981] text-white"
                          : "border-[#D4D4D8] bg-white hover:border-[#4F46E5]",
                      )}
                    >
                      {isDone && <Check size={9.5} strokeWidth={3} />}
                    </button>

                    <div className="min-w-0 flex-1">
                      <div
                        className={cn(
                          "text-[13px] font-medium",
                          isDone ? "text-[#A1A1AA] line-through" : "text-[#18181B]",
                        )}
                      >
                        {plan.title}
                      </div>
                      {(selectionScope === "week" ||
                        plan.priority !== "normal" ||
                        (plan.repeatRule && plan.repeatRule !== "none") ||
                        plan.note) && (
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#A1A1AA]">
                          {selectionScope === "week" && (
                            <span className="text-[#71717A]">{formatRelativeDayLabel(dateKey, todayKey)}</span>
                          )}
                          {plan.priority !== "normal" && (
                            <span className="font-medium" style={{ color: prio.textColor }}>
                              {prio.label}
                            </span>
                          )}
                          {plan.repeatRule && plan.repeatRule !== "none" && (
                            <span className="inline-flex items-center gap-0.5">
                              <Repeat size={10} />
                              {REPEAT_LABEL[plan.repeatRule]}
                            </span>
                          )}
                          {plan.note && <span className="truncate">{plan.note}</span>}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                      {!isDone && (
                        <button
                          type="button"
                          disabled={dispatching}
                          onClick={() => void handleDispatchPlan(plan)}
                          title="派发给 AI 执行"
                          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#EEF2FF] px-2 text-[11px] font-medium text-[#4338CA] hover:bg-[#E0E7FF]"
                        >
                          <Send size={10.5} /> 派发
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditPlanModal(plan)}
                        title="编辑"
                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#18181B]"
                      >
                        <Pencil size={11.5} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeletePlan(plan.id)}
                        title="删除"
                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#71717A] hover:bg-red-50 hover:text-[#DC2626]"
                      >
                        <Trash2 size={11.5} />
                      </button>
                    </div>
                  </div>
                );
              })}

              {/* Quiet Flat Quick-Add Row (zero heavy drop shadow!) */}
              <form
                onSubmit={(e) => void handleQuickAddPlan(e)}
                className="flex items-center gap-2.5 rounded-[12px] bg-[#F7F7F8] px-3.5 py-2 transition-colors focus-within:bg-[#F2F2F4]"
              >
                <Plus size={14} className="shrink-0 text-[#A1A1AA]" />
                <input
                  type="text"
                  value={quickTitle}
                  onChange={(e) => setQuickTitle(e.target.value)}
                  placeholder={`添加 ${selectedDate.getMonth() + 1}月${selectedDate.getDate()}日 的计划或会议，回车保存…`}
                  disabled={quickSaving}
                  className="h-6 flex-1 border-0 bg-transparent text-[12.5px] text-[#18181B] outline-none placeholder:text-[#A1A1AA]"
                />
                {quickTitle.trim() && (
                  <button
                    type="submit"
                    disabled={quickSaving}
                    className="h-6 shrink-0 cursor-pointer rounded-full border-0 bg-[#18181B] px-2.5 text-[11px] font-medium text-white hover:opacity-90"
                  >
                    添加
                  </button>
                )}
              </form>
            </div>
          </section>

          {/* Section B: 自动化 (Slim, Feather-Light 2-Col White Cards + Soft-Slate Toggle) */}
          <section>
            <div className="mb-3 flex items-center justify-between gap-2 select-none">
              <div className="flex items-center gap-3">
                <h2 className="m-0 text-[14px] font-semibold tracking-[-0.015em] text-[#18181B]">
                  自动化
                </h2>
                <div className="flex items-center gap-1 text-[11.5px]">
                  {(
                    [
                      { id: "scheduled" as const, label: `定时 ${activeAutomations.length}` },
                      { id: "triggers" as const, label: `触发 ${eventTriggers.length}` },
                    ] as const
                  ).map((t) => {
                    const active = automationSubTab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setAutomationSubTab(t.id)}
                        className={cn(
                          "tp-tabular cursor-pointer rounded-full border-0 px-2 py-0.5 transition-colors",
                          active
                            ? "bg-[#F4F4F5] font-medium text-[#18181B]"
                            : "bg-transparent text-[#A1A1AA] hover:text-[#52525B]",
                        )}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {snapshot.bots.length > 0 && automationSubTab === "scheduled" && (
                <button
                  type="button"
                  onClick={openCreateRoutineModal}
                  className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium text-[#71717A] transition-colors hover:text-[#18181B]"
                >
                  <Plus size={12} /> 新建定时
                </button>
              )}
            </div>

            {automationSubTab === "scheduled" ? (
              activeAutomations.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {activeAutomations.map((entry) => {
                    const isRunning = runningId === entry.id;
                    return (
                      <div
                        key={`${entry.kind}-${entry.id}`}
                        className="group flex flex-col justify-between gap-2.5 rounded-[14px] bg-white px-3.5 py-3 transition-all duration-150 hover:-translate-y-0.5"
                        style={{
                          boxShadow: SHADOW_WHISPER,
                          opacity: entry.enabled ? 1 : 0.56,
                        }}
                      >
                        {/* Top: Thin icon + Schedule + Mini Feather Toggle */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-[11.5px] text-[#71717A]">
                            {entry.kind === "routine" && entry.bot ? (
                              <BotAvatar bot={entry.bot} size={18} state={isRunning ? "thinking" : "idle"} />
                            ) : entry.kind === "script" ? (
                              <Terminal size={12.5} className="text-[#71717A]" strokeWidth={1.8} />
                            ) : (
                              <Zap size={12.5} className="text-[#D97706]" strokeWidth={1.8} />
                            )}
                            <span className="tp-tabular font-medium">{entry.scheduleText}</span>
                          </div>

                          <LightToggle
                            checked={entry.enabled}
                            label={entry.name}
                            onChange={(checked) => {
                              if (entry.kind === "routine") void updateRoutine(entry.id, { enabled: checked });
                              else if (entry.kind === "script") void handleToggleScript(entry.id, checked);
                              else void handleToggleTrigger(entry.id, checked);
                            }}
                          />
                        </div>

                        {/* Middle: Crisp Title */}
                        <div className="line-clamp-2 text-[13px] leading-snug font-medium text-[#18181B]">
                          {entry.name}
                        </div>

                        {/* Bottom: Quiet Meta + Hover Run */}
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
                            {entry.lastOk !== undefined && (
                              <span className="inline-flex items-center gap-1">
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ background: entry.lastOk ? "#52525B" : "#DC2626" }}
                                />
                                {entry.lastOk ? "正常" : "异常"}
                              </span>
                            )}
                            {entry.kind === "script" && (
                              <span className="inline-flex items-center gap-0.5">
                                <Bell size={9.5} />
                                {entry.notifyMode}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1">
                            {entry.kind !== "trigger" && (
                              <button
                                type="button"
                                disabled={isRunning}
                                onClick={() =>
                                  entry.kind === "routine"
                                    ? void handleRunRoutine(entry.id)
                                    : void handleRunScript(entry.id)
                                }
                                className="inline-flex h-5.5 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#F4F4F5] px-2 text-[10.5px] font-medium text-[#52525B] opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[#E4E4E7] hover:text-[#18181B]"
                              >
                                <Play size={9.5} /> {isRunning ? "运行中" : "试跑"}
                              </button>
                            )}
                            {entry.kind === "routine" && (
                              <button
                                type="button"
                                onClick={() => openEditRoutineModal(entry.item)}
                                title="编辑"
                                className="flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#71717A] opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[#F4F4F5]"
                              >
                                <Pencil size={11} />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-[14px] bg-[#FAFAFB] px-4 py-7 text-center text-[12px] text-[#A1A1AA]">
                  当前时间范围无定时自动化任务
                </div>
              )
            ) : (
              <div className="rounded-[16px] bg-[#FAFAFB] p-4">
                <EventTriggersTab
                  initialItems={eventTriggers}
                  bots={snapshot.bots}
                  groups={snapshot.groups}
                  threads={snapshot.threads}
                  skills={snapshot.skills}
                  onRefreshSnapshot={async () => {
                    await loadAutomations();
                    await refreshSnapshot();
                  }}
                />
              </div>
            )}
          </section>
        </div>

        {/* RIGHT SECONDARY RAIL — Open, borderless, ZERO heavy drop-shadow boxes! */}
        <aside
          className="flex min-w-0 flex-col gap-7 min-[880px]:pl-7"
          style={{ borderLeft: "0.5px solid rgba(15, 23, 42, 0.06)" }}
        >
          {/* Block 1: 近期提醒 (Deduplicated, airy, frameless) */}
          <section>
            <div className="mb-3 flex items-center justify-between gap-2 select-none">
              <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.015em] text-[#18181B]">
                近期提醒
              </h2>
              <button
                type="button"
                onClick={() => {
                  setBillingModalFocusId(null);
                  setBillingModalOpen(true);
                }}
                className="tp-tabular inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] text-[#A1A1AA] transition-colors hover:text-[#18181B]"
              >
                <CreditCard size={11.5} />
                <span>{billingText}</span>
              </button>
            </div>

            {upcomingReminders.length > 0 ? (
              <div className="flex flex-col gap-1">
                {upcomingReminders.map((item) => {
                  const dotColor =
                    item.tone === "amber" ? "#D97706" : item.tone === "red" ? "#DC2626" : "#4F46E5";
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={item.onClick}
                      className="group -mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-[10px] border-0 bg-transparent px-2 py-2 text-left transition-colors hover:bg-[#F7F7F8]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center">
                          {item.brandSlug ? (
                            <BrandLogo slug={item.brandSlug} name={item.engineTag || ""} size={15} />
                          ) : (
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ background: dotColor }}
                            />
                          )}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-medium text-[#18181B]">
                            {item.title}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-[#A1A1AA]">
                            {item.subtitle}
                          </div>
                        </div>
                      </div>

                      <span className="tp-tabular shrink-0 text-[11px] font-medium text-[#71717A]">
                        {item.whenLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="py-3 text-[12px] text-[#A1A1AA]">近期暂无待处理提醒</div>
            )}
          </section>

          {/* Subtle hairline divider */}
          <div className="h-[0.5px] bg-black/[0.06]" />

          {/* Block 2: 运行动态 (Clean, zero raw CLI commands, max 4) */}
          <section>
            <div className="mb-3 flex items-center justify-between gap-2 select-none">
              <div className="flex items-center gap-2">
                <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.015em] text-[#18181B]">
                  运行动态
                </h2>
                {activeRunningProcesses.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-medium text-[#059669]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#10B981]" />
                    {activeRunningProcesses.length} 运行中
                  </span>
                )}
              </div>
              <span className="tp-tabular text-[11px] text-[#A1A1AA]">最近 {recentRuns.length} 次</span>
            </div>

            {activeRunningProcesses.length > 0 && (
              <div className="mb-2.5 flex flex-col gap-1.5">
                {activeRunningProcesses.map((proc) => (
                  <div
                    key={proc.id}
                    className="flex items-center justify-between gap-2 rounded-[10px] bg-[#F2FCF7] px-2.5 py-1.5"
                  >
                    <span className="truncate text-[12px] font-medium text-[#065F46]">
                      {proc.title || proc.command}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-[#059669]">执行中</span>
                  </div>
                ))}
              </div>
            )}

            {recentRuns.length > 0 ? (
              <div className="flex flex-col gap-1">
                {recentRuns.map((row) => (
                  <div
                    key={row.id}
                    className="-mx-2 flex items-center justify-between gap-2.5 rounded-[10px] px-2 py-1.5 transition-colors hover:bg-[#F7F7F8]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {row.ok ? (
                        <CheckCircle2 size={13} className="shrink-0 text-[#10B981]/85" />
                      ) : (
                        <XCircle size={13} className="shrink-0 text-[#DC2626]" />
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] text-[#3F3F46]">{row.name}</div>
                        {row.detail && (
                          <div className="truncate text-[11px] text-[#A1A1AA]">{row.detail}</div>
                        )}
                      </div>
                    </div>
                    <span className="tp-tabular shrink-0 text-[11px] text-[#A1A1AA]">
                      {formatRunTimestamp(row.timestamp)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 py-3 text-[12px] text-[#A1A1AA]">
                <Activity size={14} className="opacity-50" />
                暂无运行记录
              </div>
            )}
          </section>
        </aside>
      </div>

      {/* Modals */}
      {planDraft && (
        <PlanEditorModal
          open={planModalOpen}
          onClose={() => {
            setPlanModalOpen(false);
            setEditingPlanId(null);
          }}
          initialDraft={planDraft}
          bots={snapshot.bots}
          saving={savingPlan}
          onSave={handleSavePlan}
        />
      )}

      <Modal
        open={routineModalOpen}
        onClose={() => setRoutineModalOpen(false)}
        title={editingRoutineId ? "编辑定时任务" : "新建定时任务"}
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[#52525B]">任务名称</label>
            <input
              type="text"
              value={routineName}
              onChange={(e) => setRoutineName(e.target.value)}
              placeholder="例如：每日站会摘要"
              className="h-9 rounded-[10px] border-0 bg-[#F4F4F5] px-3 text-[13px] text-[#18181B] outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-[#52525B]">执行 Bot</label>
              <SelectMenu
                value={routineBotId || defaultBotId}
                onChange={setRoutineBotId}
                options={snapshot.bots.map((b) => ({ value: b.id, label: b.name }))}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-[#52525B]">目标群聊（可选）</label>
              <SelectMenu
                value={targetGroupId}
                onChange={setTargetGroupId}
                options={[
                  { value: "none", label: "不指定（私聊汇报）" },
                  ...snapshot.groups.map((g) => ({ value: g.id, label: g.name })),
                ]}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-medium text-[#52525B]">Cron 表达式</label>
              <div className="flex items-center gap-1">
                {ROUTINE_PRESETS.map((p) => (
                  <button
                    key={p.cron}
                    type="button"
                    onClick={() => {
                      setCronExpr(p.cron);
                      setScheduleLabel(p.label);
                    }}
                    className="cursor-pointer rounded-full border-0 bg-[#F4F4F5] px-2 py-0.5 text-[10.5px] text-[#52525B] hover:bg-[#E4E4E7]"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="text"
              value={cronExpr}
              onChange={(e) => setCronExpr(e.target.value)}
              placeholder="0 9 * * 1-5"
              className="h-9 rounded-[10px] border-0 bg-[#F4F4F5] px-3 font-mono text-[12.5px] text-[#18181B] outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[#52525B]">执行指令</label>
            <textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述定时触发时希望 Bot 执行的任务…"
              className="resize-none rounded-[10px] border-0 bg-[#F4F4F5] p-3 text-[13px] text-[#18181B] outline-none"
            />
          </div>

          {routineError && (
            <div className="rounded-[10px] bg-red-50 px-3 py-2 text-[12px] text-[#DC2626]">
              {routineError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={() => setRoutineModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!routineName.trim() || !prompt.trim() || savingRoutine}
              onClick={() => void handleSaveRoutine()}
            >
              {savingRoutine ? "保存中…" : editingRoutineId ? "保存修改" : "创建定时任务"}
            </Button>
          </div>
        </div>
      </Modal>

      <SubscriptionBillingModal
        open={billingModalOpen}
        onClose={() => setBillingModalOpen(false)}
        quotaCards={quotaCards}
        nowMs={nowMs}
        loading={enginesLoading}
        initialFocusRowId={billingModalFocusId}
        onRefresh={loadEngines}
      />
    </div>
  );
}
