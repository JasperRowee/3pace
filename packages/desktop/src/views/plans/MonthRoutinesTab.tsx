import type { Bot, EventTriggerRule, Group, RoutineItem, ScriptRoutineConfig } from "@3pace/shared";
import { BotAvatar, Button, Switch, cn } from "@3pace/ui";
import {
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  PauseCircle,
  Pencil,
  Play,
  PlayCircle,
  Plus,
  Terminal,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState } from "../../components/Page.tsx";
import { BrandLogo } from "../studio/BrandLogo.tsx";
import {
  CHANNEL_LABEL,
  ROUTINE_STATUS,
  WEEKDAY_LABELS,
  buildCalendarBillingEvents,
  doesRoutineRunOnDate,
  fromDateKey,
  getMonthCalendarWeeks,
  getRoutineTimeLabel,
  startOfDay,
  timeAgo,
  toDateKey,
  type MonthCalendarWeek,
  type QuotaResetCardRow,
} from "./types.ts";

/** Restrained Swiss graphite/slate dot tones for calm monochrome calendar scanning. */
const ROUTINE_DOT_TONES = [
  "var(--ink-primary)",
  "var(--ink-secondary)",
  "var(--ink-tertiary)",
  "#64748B",
] as const;

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function buildRoutineToneMap(routines: RoutineItem[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const rt of routines) {
    const idx = hashString(rt.id) % ROUTINE_DOT_TONES.length;
    map.set(rt.id, ROUTINE_DOT_TONES[idx]!);
  }
  return map;
}

function getEditableTimeHHMM(rt: RoutineItem): string | null {
  const fields = rt.cronExpr.trim().split(/\s+/);
  if (fields.length >= 5 && /^\d+$/.test(fields[0]!) && /^\d+$/.test(fields[1]!)) {
    const mm = Number(fields[0]);
    const hh = Number(fields[1]);
    if (mm >= 0 && mm <= 59 && hh >= 0 && hh <= 23) {
      return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    }
  }
  return null;
}

function applyTimeToRoutineSchedule(
  rt: RoutineItem,
  hhmm: string,
): { cronExpr: string; scheduleLabel: string } | null {
  const match = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;

  const fields = rt.cronExpr.trim().split(/\s+/);
  if (fields.length < 5) return null;
  fields[0] = String(mm);
  fields[1] = String(hh);
  const nextCron = fields.join(" ");

  const formatted = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  const nextLabel = /\d{1,2}:\d{2}/.test(rt.scheduleLabel)
    ? rt.scheduleLabel.replace(/\d{1,2}:\d{2}/, formatted)
    : `${rt.scheduleLabel} ${formatted}`.trim();

  return { cronExpr: nextCron, scheduleLabel: nextLabel };
}

const CRON_WEEKDAY_CN: Record<number, string> = {
  0: "日",
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "日",
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isRawCronString(raw: string): boolean {
  const parts = raw.trim().split(/\s+/);
  return parts.length === 5 && parts.every((p) => /^[\d*,/-]+$/.test(p));
}

export function formatHumanCron(expr: string): string {
  const trimmed = (expr ?? "").trim();
  if (!trimmed) return "";
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) return trimmed;

  const [minF, hourF, domF, monF, dowF] = parts as [string, string, string, string, string];

  // Every minute / every N minutes
  if (hourF === "*" && domF === "*" && monF === "*" && dowF === "*") {
    if (minF === "*") return "每分钟";
    const stepMin = minF.match(/^\*\/(\d+)$/);
    if (stepMin) {
      const n = Number(stepMin[1]);
      if (n > 0) return n === 1 ? "每分钟" : `每 ${n} 分钟`;
    }
    if (/^\d+$/.test(minF)) {
      const m = Number(minF);
      if (m >= 0 && m <= 59) return `每小时 :${pad2(m)}`;
    }
  }

  // Every N hours
  if (domF === "*" && monF === "*" && dowF === "*") {
    const stepHr = hourF.match(/^\*\/(\d+)$/);
    if (stepHr && /^\d+$/.test(minF)) {
      const h = Number(stepHr[1]);
      const m = Number(minF);
      if (h > 0 && m >= 0 && m <= 59) {
        return m === 0 ? `每 ${h} 小时` : `每 ${h} 小时 :${pad2(m)}`;
      }
    }
  }

  // Resolve HH:MM list (supports single hour or comma-separated hours like 10,18)
  let timeText: string | null = null;
  if (/^\d+$/.test(minF) && /^\d+(,\d+)*$/.test(hourF)) {
    const m = Number(minF);
    const hours = hourF.split(",").map(Number);
    if (m >= 0 && m <= 59 && hours.every((h) => h >= 0 && h <= 23)) {
      timeText = hours.map((h) => `${pad2(h)}:${pad2(m)}`).join("、");
    }
  } else if (/^\d+(,\d+)*$/.test(minF) && /^\d+$/.test(hourF)) {
    const h = Number(hourF);
    const mins = minF.split(",").map(Number);
    if (h >= 0 && h <= 23 && mins.every((m) => m >= 0 && m <= 59)) {
      timeText = mins.map((m) => `${pad2(h)}:${pad2(m)}`).join("、");
    }
  }

  if (!timeText) return trimmed;

  // Daily / Weekly patterns
  if (domF === "*" && monF === "*") {
    if (dowF === "*") return `每天 ${timeText}`;
    if (dowF === "1-5") return `工作日 ${timeText}`;
    if (dowF === "0,6" || dowF === "6,0" || dowF === "6,7" || dowF === "6-7") {
      return `周末 ${timeText}`;
    }
    if (/^\d+$/.test(dowF)) {
      const wd = CRON_WEEKDAY_CN[Number(dowF)];
      if (wd) return `每周${wd} ${timeText}`;
    }
    if (/^\d+(,\d+)+$/.test(dowF)) {
      const wds = dowF
        .split(",")
        .map((d) => CRON_WEEKDAY_CN[Number(d)])
        .filter(Boolean);
      if (wds.length > 0) return `每周${wds.join("、")} ${timeText}`;
    }
    const rangeMatch = dowF.match(/^(\d)-(\d)$/);
    if (rangeMatch) {
      const a = CRON_WEEKDAY_CN[Number(rangeMatch[1])];
      const b = CRON_WEEKDAY_CN[Number(rangeMatch[2])];
      if (a && b) return `周${a}至周${b} ${timeText}`;
    }
  }

  // Monthly
  if (monF === "*" && dowF === "*" && /^\d+$/.test(domF)) {
    return `每月 ${Number(domF)} 日 ${timeText}`;
  }

  // Yearly
  if (dowF === "*" && /^\d+$/.test(monF) && /^\d+$/.test(domF)) {
    return `每年 ${Number(monF)}月${Number(domF)}日 ${timeText}`;
  }

  return trimmed;
}

function formatRoutineSchedule(rt: RoutineItem): string {
  const label = (rt.scheduleLabel ?? "").trim();
  if (!label || isRawCronString(label)) {
    return formatHumanCron(rt.cronExpr);
  }
  return label;
}

interface MonthRoutinesTabProps {
  routines: RoutineItem[];
  scheduledScripts?: ScriptRoutineConfig[];
  scheduledTriggers?: EventTriggerRule[];
  quotaCards: QuotaResetCardRow[];
  bots: Bot[];
  groups: Group[];
  nowMs: number;
  runningId: string | null;
  deletingRoutineId: string | null;
  onRunNow: (id: string) => Promise<void>;
  onToggleRoutine: (id: string, enabled: boolean) => Promise<void>;
  onUpdateRoutine: (id: string, patch: Partial<RoutineItem>) => Promise<void>;
  onBatchToggleRoutines: (ids: string[], enabled: boolean) => Promise<void>;
  onEditRoutine: (routine: RoutineItem) => void;
  onDeleteRoutine: (id: string) => Promise<void>;
  onOpenCreate: () => void;
  onRunScript?: (id: string) => Promise<void>;
  onToggleScript?: (id: string, enabled: boolean) => Promise<void>;
  onUpdateScriptNotifyMode?: (id: string, notifyMode: "inbox_only" | "chat_and_wake") => Promise<void>;
  onDeleteScript?: (id: string) => Promise<void>;
  onToggleTrigger?: (id: string, enabled: boolean) => Promise<void>;
  onDeleteTrigger?: (id: string) => Promise<void>;
  onGoToMessages: () => void;
  onEditSubscription: (rowId?: string | null) => void;
}

export function MonthRoutinesTab({
  routines,
  scheduledScripts = [],
  scheduledTriggers = [],
  quotaCards,
  bots,
  groups,
  nowMs,
  runningId,
  deletingRoutineId,
  onRunNow,
  onToggleRoutine,
  onUpdateRoutine,
  onBatchToggleRoutines,
  onEditRoutine,
  onDeleteRoutine,
  onOpenCreate,
  onRunScript,
  onToggleScript,
  onUpdateScriptNotifyMode,
  onDeleteScript,
  onToggleTrigger,
  onDeleteTrigger,
  onGoToMessages,
  onEditSubscription,
}: MonthRoutinesTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [monthCursor, setMonthCursor] = useState(() => ({
    year: today.getFullYear(),
    month: today.getMonth(),
  }));
  const [selectedDateKey, setSelectedDateKey] = useState<string>(() => toDateKey(startOfDay(new Date())));
  const [expandedWeekKey, setExpandedWeekKey] = useState<string | null>(null);
  const [batchUpdatingWeek, setBatchUpdatingWeek] = useState(false);

  // Inline quick time edit state for the day detail panel
  const [editingTimeRoutineId, setEditingTimeRoutineId] = useState<string | null>(null);
  const [editingTimeValue, setEditingTimeValue] = useState("09:00");
  const [savingTime, setSavingTime] = useState(false);

  const weeks = useMemo(
    () => getMonthCalendarWeeks(monthCursor.year, monthCursor.month),
    [monthCursor.year, monthCursor.month],
  );

  const allVisibleDays = useMemo(() => weeks.flatMap((w) => w.days), [weeks]);

  const billingEventsByDate = useMemo(
    () => buildCalendarBillingEvents(quotaCards, allVisibleDays, nowMs),
    [quotaCards, allVisibleDays, nowMs],
  );

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const routineToneMap = useMemo(() => buildRoutineToneMap(routines), [routines]);

  const routinesByDate = useMemo(() => {
    const map = new Map<string, RoutineItem[]>();
    for (const week of weeks) {
      for (const day of week.days) {
        const key = toDateKey(day);
        const matching = routines.filter((rt) => doesRoutineRunOnDate(rt, day));
        if (matching.length > 0) {
          map.set(key, matching);
        }
      }
    }
    return map;
  }, [weeks, routines]);

  const scheduledScriptsByDate = useMemo(() => {
    const map = new Map<string, ScriptRoutineConfig[]>();
    for (const week of weeks) {
      for (const day of week.days) {
        const key = toDateKey(day);
        const matching = scheduledScripts.filter((sc) =>
          doesRoutineRunOnDate({ cronExpr: sc.schedule } as RoutineItem, day),
        );
        if (matching.length > 0) map.set(key, matching);
      }
    }
    return map;
  }, [weeks, scheduledScripts]);

  const selectedDayInfo = useMemo(() => {
    const d = fromDateKey(selectedDateKey);
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    const dayRoutines = routines.filter((rt) => doesRoutineRunOnDate(rt, d));
    const dayScripts = scheduledScripts.filter((sc) =>
      doesRoutineRunOnDate({ cronExpr: sc.schedule } as RoutineItem, d),
    );
    const dayBilling =
      billingEventsByDate.get(selectedDateKey) ??
      buildCalendarBillingEvents(quotaCards, [d], nowMs).get(selectedDateKey) ??
      [];
    const isToday = selectedDateKey === todayKey;
    const isPast = selectedDateKey < todayKey;
    const label = `${d.getMonth() + 1}月${d.getDate()}日 · 周${wd}`;
    return {
      date: d,
      label,
      isToday,
      isPast,
      routines: dayRoutines,
      scripts: dayScripts,
      billingEvents: dayBilling,
    };
  }, [selectedDateKey, routines, scheduledScripts, billingEventsByDate, quotaCards, nowMs, todayKey]);

  const getWeekSummary = (week: MonthCalendarWeek) => {
    const uniqueRoutines = new Map<string, { routine: RoutineItem; daysCount: number }>();

    for (const d of week.days) {
      const key = toDateKey(d);
      const dayRts = routinesByDate.get(key) ?? [];
      for (const rt of dayRts) {
        const existing = uniqueRoutines.get(rt.id);
        if (existing) existing.daysCount += 1;
        else uniqueRoutines.set(rt.id, { routine: rt, daysCount: 1 });
      }
    }

    const first = week.days[0]!;
    const last = week.days[6]!;
    const rangeLabel = `${first.getMonth() + 1}月${first.getDate()}日 – ${last.getMonth() + 1}月${last.getDate()}日`;
    const items = Array.from(uniqueRoutines.values());
    const enabledIds = items.filter((item) => item.routine.enabled).map((item) => item.routine.id);
    const allIds = items.map((item) => item.routine.id);

    return {
      rangeLabel,
      routines: items,
      enabledIds,
      allIds,
    };
  };

  const hasBots = bots.length > 0;
  const activeRoutineCount = useMemo(() => routines.filter((r) => r.enabled).length, [routines]);
  const isCurrentMonth =
    monthCursor.year === today.getFullYear() && monthCursor.month === today.getMonth();

  const shiftMonth = (delta: number) => {
    setExpandedWeekKey(null);
    setEditingTimeRoutineId(null);
    setMonthCursor((prev) => {
      const d = new Date(prev.year, prev.month + delta, 1);
      const nextYear = d.getFullYear();
      const nextMonth = d.getMonth();
      // Keep selected date aligned inside the newly navigated month
      const targetDay =
        nextYear === today.getFullYear() && nextMonth === today.getMonth() ? today.getDate() : 1;
      setSelectedDateKey(toDateKey(new Date(nextYear, nextMonth, targetDay)));
      return { year: nextYear, month: nextMonth };
    });
  };

  const goCurrentMonth = () => {
    setExpandedWeekKey(null);
    setEditingTimeRoutineId(null);
    setMonthCursor({ year: today.getFullYear(), month: today.getMonth() });
    setSelectedDateKey(todayKey);
  };

  const startInlineTimeEdit = (rt: RoutineItem) => {
    const hhmm = getEditableTimeHHMM(rt);
    if (!hhmm) {
      onEditRoutine(rt);
      return;
    }
    setEditingTimeRoutineId(rt.id);
    setEditingTimeValue(hhmm);
  };

  const saveInlineTimeEdit = async (rt: RoutineItem) => {
    const next = applyTimeToRoutineSchedule(rt, editingTimeValue);
    if (!next || savingTime) return;
    setSavingTime(true);
    try {
      await onUpdateRoutine(rt.id, next);
      setEditingTimeRoutineId(null);
    } finally {
      setSavingTime(false);
    }
  };

  const handleBatchToggleWeek = async (ids: string[], enabled: boolean) => {
    if (ids.length === 0 || batchUpdatingWeek) return;
    setBatchUpdatingWeek(true);
    try {
      await onBatchToggleRoutines(ids, enabled);
    } finally {
      setBatchUpdatingWeek(false);
    }
  };

  return (
    <div className="flex flex-col gap-9">
      {/* Apple Calendar / Things 3 Two-Column Editorial Split */}
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_336px]">
        {/* Left Column: Airy Natural Month Grid */}
        <section className="flex flex-col gap-3">
          {/* Month Header */}
          <div className="flex items-center justify-between gap-3 px-0.5">
            <div className="flex items-baseline gap-3">
              <h2
                className="tp-tabular"
                style={{
                  fontSize: 16,
                  fontWeight: 500,
                  color: "var(--ink-primary)",
                  letterSpacing: "-0.015em",
                }}
              >
                {monthCursor.year}年{monthCursor.month + 1}月
              </h2>
              <div className="hidden items-center gap-3 sm:flex" style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                <span className="inline-flex items-center gap-1">
                  <span className="h-[5px] w-[5px] rounded-full" style={{ background: "var(--ink-primary)", opacity: 0.75 }} />
                  定时
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-[6px] w-[6px] rounded-full" style={{ border: "1.3px solid var(--ink-tertiary)" }} />
                  续费/周重置
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1">
              {!isCurrentMonth || selectedDateKey !== todayKey ? (
                <button
                  type="button"
                  onClick={goCurrentMonth}
                  className="rounded-[8px] border-0 bg-transparent px-2.5 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
                >
                  今天
                </button>
              ) : null}
              <button
                type="button"
                aria-label="上个月"
                onClick={() => shiftMonth(-1)}
                className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <ChevronLeft size={15} strokeWidth={1.65} />
              </button>
              <button
                type="button"
                aria-label="下个月"
                onClick={() => shiftMonth(1)}
                className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <ChevronRight size={15} strokeWidth={1.65} />
              </button>
            </div>
          </div>

          {/* Weekday Labels */}
          <div className="grid grid-cols-[14px_repeat(7,minmax(0,1fr))] gap-1 pb-1">
            <div aria-hidden="true" />
            {WEEKDAY_LABELS.map((wd) => (
              <div
                key={wd}
                className="flex items-center justify-center py-0.5"
                style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
              >
                {wd}
              </div>
            ))}
          </div>

          {/* Natural Hairline Week Rows (fixed min-height avoids 5-row/6-row vertical jump) */}
          <div
            className="flex w-full min-h-[420px] flex-col"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {weeks.map((week) => {
              const isWeekExpanded = expandedWeekKey === week.weekKey;
              const weekHasEnabled = week.days.some(
                (d) =>
                  (routinesByDate.get(toDateKey(d))?.some((r) => r.enabled) ?? false) ||
                  (scheduledScriptsByDate.get(toDateKey(d))?.some((sc) => sc.enabled) ?? false),
              );
              const weekHasAny = week.days.some(
                (d) =>
                  (routinesByDate.get(toDateKey(d))?.length ?? 0) > 0 ||
                  (scheduledScriptsByDate.get(toDateKey(d))?.length ?? 0) > 0,
              );
              const summary = isWeekExpanded ? getWeekSummary(week) : null;

              return (
                <div
                  key={week.weekKey}
                  className="flex flex-col"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="grid grid-cols-[14px_repeat(7,minmax(0,1fr))] gap-1 py-1.5">
                    {/* Slim Unobtrusive Left Week Rail */}
                    <button
                      type="button"
                      aria-label="管理本周定时任务"
                      title="点击批量管理本周定时任务"
                      onClick={() => setExpandedWeekKey((prev) => (prev === week.weekKey ? null : week.weekKey))}
                      className="group flex h-[58px] w-full items-center justify-center border-0 bg-transparent p-0 cursor-pointer outline-none"
                    >
                      <span
                        className={cn(
                          "block rounded-full transition-all duration-150",
                          isWeekExpanded ? "h-8 w-[3.5px]" : "h-5 w-[2.5px] group-hover:h-7 group-hover:w-[3.5px]",
                        )}
                        style={{
                          background: isWeekExpanded
                            ? "var(--accent)"
                            : weekHasEnabled
                              ? "var(--ink-muted)"
                              : weekHasAny
                                ? "var(--edge-strong)"
                                : "var(--edge-hairline)",
                          opacity: isWeekExpanded ? 1 : weekHasEnabled ? 0.5 : 0.65,
                        }}
                      />
                    </button>

                    {/* 7 Natural Date Cells (NO 3D flip!) */}
                    {week.days.map((day) => {
                      const key = toDateKey(day);
                      const inMonth = day.getMonth() === monthCursor.month;
                      const isToday = key === todayKey;
                      const isSelected = key === selectedDateKey;
                      const dayRoutines = routinesByDate.get(key) ?? [];
                      const dayScripts = scheduledScriptsByDate.get(key) ?? [];
                      const dayBilling = billingEventsByDate.get(key) ?? [];
                      const enabledRoutines = dayRoutines.filter((r) => r.enabled);
                      const enabledScripts = dayScripts.filter((sc) => sc.enabled);
                      const totalScheduledCount = enabledRoutines.length + enabledScripts.length;
                      const hasRenewal = dayBilling.some((ev) => ev.kind === "renewal");
                      const hasPastOnlyRenewal = hasRenewal && dayBilling.every((ev) => ev.isPast);
                      const hasReset = dayBilling.some((ev) => ev.kind === "quota_reset");

                      const tooltipLines: string[] = [];
                      for (const r of enabledRoutines) {
                        tooltipLines.push(`[AI] ${formatHumanCron(r.cronExpr)} ${r.name}`);
                      }
                      for (const sc of enabledScripts) {
                        tooltipLines.push(`[脚本] ${formatHumanCron(sc.schedule)} ${sc.name}`);
                      }
                      for (const ev of dayBilling) {
                        tooltipLines.push(`${ev.title}（${ev.subtitle}）`);
                      }

                      return (
                        <button
                          key={key}
                          type="button"
                          title={tooltipLines.length > 0 ? tooltipLines.join("\n") : undefined}
                          onClick={() => {
                            setEditingTimeRoutineId(null);
                            setSelectedDateKey(key);
                          }}
                          className="flex h-[52px] w-full flex-col items-center justify-center gap-1 rounded-[10px] border-0 bg-transparent py-1 px-1 cursor-pointer transition-colors duration-150 outline-none hover:bg-[var(--bg-hover)]/60"
                          style={{ opacity: inMonth ? 1 : 0.34 }}
                        >
                          {/* Crisp Apple Calendar / Things Date Cell */}
                          <span
                            className="tp-tabular flex h-[26px] w-[26px] items-center justify-center rounded-full transition-colors"
                            style={{
                              fontSize: 13,
                              fontWeight: isSelected || isToday ? 600 : 400,
                              background: isSelected ? "var(--accent)" : "transparent",
                              color: isSelected
                                ? "var(--accent-ink)"
                                : isToday
                                  ? "var(--accent-text, var(--accent))"
                                  : "var(--ink-secondary)",
                            }}
                          >
                            {day.getDate()}
                          </span>

                          {/* Subtle Dots + Renewal/Reset Ring */}
                          <div className="flex h-2 items-center justify-center gap-1">
                            {!isSelected && isToday && totalScheduledCount === 0 && !hasRenewal && !hasReset ? (
                              <span
                                className="h-[4px] w-[4px] shrink-0 rounded-full"
                                style={{ background: "var(--accent)" }}
                              />
                            ) : null}
                            {enabledRoutines.slice(0, 2).map((rt) => {
                              const tone = routineToneMap.get(rt.id) ?? ROUTINE_DOT_TONES[0];
                              return (
                                <span
                                  key={rt.id}
                                  className="h-[4px] w-[4px] shrink-0 rounded-full"
                                  style={{
                                    background: tone,
                                    opacity: 0.85,
                                  }}
                                />
                              );
                            })}
                            {enabledScripts.slice(0, Math.max(0, 3 - Math.min(2, enabledRoutines.length))).map((sc) => (
                              <span
                                key={sc.id}
                                className="h-[4px] w-[4px] shrink-0 rounded-full"
                                style={{
                                  background: "#059669",
                                  opacity: 0.85,
                                }}
                              />
                            ))}
                            {totalScheduledCount > 3 ? (
                              <span
                                className="tp-tabular"
                                style={{ fontSize: 9, fontWeight: 400, color: "var(--ink-muted)" }}
                              >
                                +{totalScheduledCount - 3}
                              </span>
                            ) : null}
                            {hasRenewal || hasReset ? (
                              <span
                                className="flex h-[6.5px] w-[6.5px] shrink-0 items-center justify-center rounded-full"
                                style={{
                                  border: hasPastOnlyRenewal
                                    ? "1.2px solid var(--ink-muted)"
                                    : hasRenewal
                                      ? "1.35px solid var(--ink-primary)"
                                      : "1.2px solid var(--ink-tertiary)",
                                }}
                              >
                                {hasRenewal ? (
                                  <span
                                    className="h-[2px] w-[2px] rounded-full"
                                    style={{
                                      background: hasPastOnlyRenewal ? "var(--ink-muted)" : "var(--ink-primary)",
                                    }}
                                  />
                                ) : null}
                              </span>
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Slim Inline Week Batch Drawer */}
                  {isWeekExpanded && summary ? (
                    <div
                      className="tp-rise mb-2.5 ml-[18px] flex flex-col gap-2 rounded-[12px] px-3.5 py-3"
                      style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className="tp-tabular"
                            style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {summary.rangeLabel}
                          </span>
                          <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                            {summary.routines.length} 项定时任务
                          </span>
                        </div>

                        <div className="flex items-center gap-1">
                          {summary.enabledIds.length > 0 ? (
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={batchUpdatingWeek}
                              onClick={() => void handleBatchToggleWeek(summary.enabledIds, false)}
                            >
                              <PauseCircle size={12} />
                              {batchUpdatingWeek ? "处理中…" : "一键停用本周"}
                            </Button>
                          ) : summary.allIds.length > 0 ? (
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={batchUpdatingWeek}
                              onClick={() => void handleBatchToggleWeek(summary.allIds, true)}
                            >
                              <PlayCircle size={12} />
                              {batchUpdatingWeek ? "处理中…" : "一键启用本周"}
                            </Button>
                          ) : null}

                          <button
                            type="button"
                            aria-label="收起本周批量管理"
                            onClick={() => setExpandedWeekKey(null)}
                            className="flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                            style={{ color: "var(--ink-muted)" }}
                          >
                            <X size={12.5} />
                          </button>
                        </div>
                      </div>

                      {summary.routines.length === 0 ? (
                        <div className="py-1" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                          本周没有排期的定时任务
                        </div>
                      ) : (
                        <div className="flex flex-col" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
                          {summary.routines.map(({ routine, daysCount }) => {
                            const bot = botMap.get(routine.botId);
                            return (
                              <div
                                key={routine.id}
                                className="flex items-center justify-between gap-2 py-2"
                                style={{
                                  borderBottom: "0.5px solid var(--edge-hairline)",
                                  opacity: routine.enabled ? 1 : 0.56,
                                }}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <BotAvatar bot={bot ?? { id: routine.botId, name: "Bot" }} size={17} />
                                  <span
                                    className="truncate"
                                    style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                                  >
                                    {routine.name}
                                  </span>
                                  <span
                                    className="tp-tabular shrink-0"
                                    style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}
                                  >
                                    {daysCount}天 · {getRoutineTimeLabel(routine)}
                                  </span>
                                </div>

                                <div className="flex shrink-0 items-center gap-1.5">
                                  <Switch
                                    checked={routine.enabled}
                                    onChange={(next) => void onToggleRoutine(routine.id, next)}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>

        {/* Right Column: Smooth Crossfading Day Detail Inspector */}
        <aside
          key={selectedDateKey}
          className="tp-rise flex flex-col gap-5 lg:border-l lg:pl-7"
          style={{ borderColor: "var(--edge-hairline)" }}
        >
          {/* Selected Date Header */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3
                className="tp-tabular"
                style={{
                  fontSize: 15,
                  fontWeight: 500,
                  color: "var(--ink-primary)",
                  letterSpacing: "-0.015em",
                }}
              >
                {selectedDayInfo.label}
              </h3>
              {selectedDayInfo.isToday ? (
                <span
                  className="rounded-full px-2 py-0.5"
                  style={{
                    fontSize: 11,
                    fontWeight: 400,
                    background: "var(--bg-subtle)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  今天
                </span>
              ) : null}
            </div>
            <span className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
              {selectedDayInfo.routines.length + selectedDayInfo.scripts.length} 定时
              {selectedDayInfo.billingEvents.length > 0 ? ` · ${selectedDayInfo.billingEvents.length} 订阅` : ""}
            </span>
          </div>

          {/* Day's Subscription Renewals (Past + Future) & 7-Day Resets */}
          {selectedDayInfo.billingEvents.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                  订阅续费与周重置
                </span>
                <button
                  type="button"
                  onClick={() => onEditSubscription(null)}
                  className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
                  style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                >
                  编辑
                </button>
              </div>

              <div className="flex flex-col" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
                {selectedDayInfo.billingEvents.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => onEditSubscription(ev.rowId)}
                    className="group flex w-full items-center justify-between gap-2.5 border-0 bg-transparent px-1 py-2.5 text-left cursor-pointer transition-colors hover:bg-[var(--bg-hover)]/60"
                    style={{
                      borderBottom: "0.5px solid var(--edge-hairline)",
                      opacity: ev.isPast ? 0.72 : 1,
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BrandLogo slug={ev.brandSlug} name={ev.engineTag} size={26} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate"
                            style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {ev.title}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10,
                              fontWeight: 400,
                              background: "var(--bg-subtle)",
                              color: ev.isPast ? "var(--ink-muted)" : "var(--ink-secondary)",
                            }}
                          >
                            {ev.statusLabel}
                          </span>
                        </div>
                        <div
                          className="tp-tabular truncate"
                          style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                        >
                          {ev.subtitle}
                        </div>
                      </div>
                    </div>

                    <div className="tp-tabular shrink-0 text-right">
                      {ev.shortAmount ? (
                        <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                          {ev.shortAmount}
                        </span>
                      ) : ev.timeLabel ? (
                        <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                          {ev.timeLabel}
                        </span>
                      ) : null}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* Day's Scheduled Routines */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                当日定时任务
              </span>
              {hasBots ? (
                <button
                  type="button"
                  onClick={onOpenCreate}
                  className="inline-flex items-center gap-0.5 border-0 bg-transparent p-0 cursor-pointer hover:underline"
                  style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                >
                  <Plus size={11.5} />
                  新建
                </button>
              ) : null}
            </div>

            {selectedDayInfo.routines.length === 0 && selectedDayInfo.scripts.length === 0 ? (
              <div
                className="py-6 text-center"
                style={{
                  borderTop: "0.5px solid var(--edge-hairline)",
                  fontSize: 12.5,
                  fontWeight: 400,
                  color: "var(--ink-muted)",
                }}
              >
                {selectedDayInfo.billingEvents.length > 0 ? "当日没有排期的定时任务" : "这一天没有定时任务或订阅节点"}
              </div>
            ) : (
              <div className="flex flex-col" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
                {selectedDayInfo.scripts.map((sc) => {
                  const notifyMode =
                    ((sc as ScriptRoutineConfig & { notifyMode?: "inbox_only" | "chat_and_wake" }).notifyMode) ??
                    (sc.onFailureWakeBotId ? "chat_and_wake" : "inbox_only");
                  const humanSchedule = formatHumanCron(sc.schedule);
                  const isBusy = runningId === sc.id || deletingRoutineId === sc.id;
                  return (
                    <div
                      key={`day-script-${sc.id}`}
                      className="group flex flex-col gap-1.5 py-2.5"
                      style={{
                        borderBottom: "0.5px solid var(--edge-hairline)",
                        opacity: sc.enabled ? 1 : 0.54,
                      }}
                    >
                      {/* Line 1: Full readable title + toggle switch */}
                      <div className="flex items-start justify-between gap-2.5">
                        <span
                          className="min-w-0 flex-1 line-clamp-2"
                          title={sc.name}
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            lineHeight: 1.4,
                            color: "var(--ink-primary)",
                          }}
                        >
                          {sc.name}
                        </span>
                        {onToggleScript ? (
                          <div className="shrink-0 pt-0.5">
                            <Switch
                              checked={sc.enabled}
                              onChange={(next) => void onToggleScript(sc.id, next)}
                            />
                          </div>
                        ) : null}
                      </div>

                      {/* Line 2: Human schedule + micro-badge + notify pill + hover run/delete */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span
                            className="tp-tabular shrink-0"
                            title={sc.schedule}
                            style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                          >
                            {humanSchedule}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-medium"
                            style={{
                              background: "rgba(16, 185, 129, 0.12)",
                              color: "#059669",
                            }}
                          >
                            脚本
                          </span>
                          {onUpdateScriptNotifyMode ? (
                            <button
                              type="button"
                              onClick={() =>
                                void onUpdateScriptNotifyMode(
                                  sc.id,
                                  notifyMode === "chat_and_wake" ? "inbox_only" : "chat_and_wake",
                                )
                              }
                              title={notifyMode === "chat_and_wake" ? "点击切换为仅提醒" : "点击切换为群内告警并唤醒"}
                              className="inline-flex shrink-0 items-center gap-1 rounded-full border-0 px-2 py-[1px] text-[10px] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                              style={{
                                background: "var(--bg-subtle)",
                                color: "var(--ink-secondary)",
                              }}
                            >
                              <Bell size={9.5} />
                              <span>{notifyMode === "chat_and_wake" ? "群内告警" : "仅提醒"}</span>
                            </button>
                          ) : null}
                        </div>

                        <div
                          className={cn(
                            "flex shrink-0 items-center gap-0.5 transition-opacity",
                            isBusy ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                          )}
                        >
                          {onRunScript ? (
                            <button
                              type="button"
                              aria-label={`立即运行「${sc.name}」`}
                              title="立即运行"
                              disabled={runningId === sc.id}
                              onClick={() => void onRunScript(sc.id)}
                              className="flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                              style={{ color: "var(--ink-secondary)" }}
                            >
                              <Play size={11.5} />
                            </button>
                          ) : null}
                          {onDeleteScript ? (
                            <button
                              type="button"
                              aria-label={`删除脚本「${sc.name}」`}
                              title="删除"
                              disabled={deletingRoutineId === sc.id}
                              onClick={() => void onDeleteScript(sc.id)}
                              className="flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              <Trash2 size={11.5} />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
                {selectedDayInfo.routines.map((rt) => {
                  const bot = botMap.get(rt.botId);
                  const status = rt.lastStatus ? ROUTINE_STATUS[rt.lastStatus] : null;
                  const isEditingTime = editingTimeRoutineId === rt.id;
                  const humanSchedule = formatHumanCron(rt.cronExpr);
                  const isBusy = runningId === rt.id || deletingRoutineId === rt.id;

                  return (
                    <div
                      key={rt.id}
                      className="group flex flex-col gap-1.5 py-2.5"
                      style={{
                        borderBottom: "0.5px solid var(--edge-hairline)",
                        opacity: rt.enabled ? 1 : 0.54,
                      }}
                    >
                      {/* Line 1: Full readable title + status dot + toggle switch */}
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span
                            className="min-w-0 flex-1 line-clamp-2"
                            title={rt.name}
                            style={{
                              fontSize: 13,
                              fontWeight: 500,
                              lineHeight: 1.4,
                              color: "var(--ink-primary)",
                            }}
                          >
                            {rt.name}
                          </span>
                          {status ? (
                            <span
                              title={status.label}
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{ background: status.color }}
                            />
                          ) : null}
                        </div>
                        <div className="shrink-0 pt-0.5">
                          <Switch checked={rt.enabled} onChange={(next) => void onToggleRoutine(rt.id, next)} />
                        </div>
                      </div>

                      {/* Line 2: Human schedule (click to edit time) + AI micro-badge + hover run/delete */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            title={`点击快捷修改执行时间（${rt.cronExpr}）`}
                            onClick={() =>
                              isEditingTime ? setEditingTimeRoutineId(null) : startInlineTimeEdit(rt)
                            }
                            className="tp-tabular shrink-0 rounded-[5px] border-0 bg-transparent px-1 py-0 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                            style={{
                              fontSize: 11.5,
                              fontWeight: 400,
                              color: "var(--ink-tertiary)",
                            }}
                          >
                            {humanSchedule}
                          </button>
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[1px] text-[10px] font-medium"
                            style={{
                              background: "var(--bg-subtle)",
                              color: "var(--ink-secondary)",
                            }}
                          >
                            <BotAvatar bot={bot ?? { id: rt.botId, name: "Bot" }} size={12} />
                            AI
                          </span>
                        </div>

                        <div
                          className={cn(
                            "flex shrink-0 items-center gap-0.5 transition-opacity",
                            isBusy ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                          )}
                        >
                          <button
                            type="button"
                            aria-label={`立即运行「${rt.name}」`}
                            title="立即运行"
                            disabled={runningId === rt.id}
                            onClick={() => void onRunNow(rt.id)}
                            className="flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            <Play size={11.5} />
                          </button>
                          <button
                            type="button"
                            aria-label={`删除定时任务「${rt.name}」`}
                            title="删除"
                            disabled={deletingRoutineId === rt.id}
                            onClick={() => void onDeleteRoutine(rt.id)}
                            className="flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <Trash2 size={11.5} />
                          </button>
                        </div>
                      </div>

                      {/* Inline Quick Time Editor */}
                      {isEditingTime ? (
                        <div
                          className="flex items-center justify-between gap-2 rounded-[10px] px-2.5 py-2"
                          style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="time"
                              value={editingTimeValue}
                              onChange={(e) => setEditingTimeValue(e.target.value)}
                              className="tp-tabular rounded-[6px] px-2 py-0.5 outline-none"
                              style={{
                                background: "var(--bg-elevated)",
                                border: "0.5px solid var(--edge-strong)",
                                fontSize: 12,
                                fontWeight: 500,
                                color: "var(--ink-primary)",
                              }}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTimeRoutineId(null);
                                onEditRoutine(rt);
                              }}
                              className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
                              style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}
                            >
                              完整设置
                            </button>
                          </div>

                          <div className="flex items-center gap-1">
                            <Button size="xs" variant="ghost" onClick={() => setEditingTimeRoutineId(null)}>
                              取消
                            </Button>
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={savingTime}
                              onClick={() => void saveInlineTimeEdit(rt)}
                            >
                              <Check size={11} />
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Below Split: All Scheduled Routines (AI + Scheduled Scripts + Scheduled Triggers unified) */}
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between px-0.5 pb-1">
          <div className="flex items-baseline gap-2">
            <h2 style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-secondary)" }}>全部定时任务</h2>
            <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
              {activeRoutineCount + scheduledScripts.filter((s) => s.enabled).length + scheduledTriggers.filter((t) => t.enabled).length} 启用 / 共 {routines.length + scheduledScripts.length + scheduledTriggers.length}
            </span>
          </div>
        </div>

        {routines.length === 0 && scheduledScripts.length === 0 && scheduledTriggers.length === 0 ? (
          <EmptyState
            icon={<Clock size={22} strokeWidth={1.55} />}
            title="还没有定时任务"
            body={
              hasBots
                ? "比如每个工作日早上九点，让助理把昨天的消息整理成一份日报发给你。"
                : "定时任务要交给一个 Bot 去做，先去新建一个 Bot。"
            }
            action={
              hasBots ? (
                <Button size="sm" variant="primary" onClick={onOpenCreate}>
                  <Plus size={14} /> 新建定时任务
                </Button>
              ) : (
                <Button size="sm" variant="secondary" onClick={onGoToMessages}>
                  回到消息
                </Button>
              )
            }
          />
        ) : (
          <div className="flex flex-col" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
            {routines.map((rt) => {
              const bot = botMap.get(rt.botId);
              const group = rt.targetGroupId ? groupMap.get(rt.targetGroupId) : undefined;
              const status = rt.lastStatus ? ROUTINE_STATUS[rt.lastStatus] : null;

              return (
                <article
                  key={rt.id}
                  className="group flex items-start gap-3.5 px-2 py-3.5 transition-colors hover:bg-[var(--bg-hover)]/60"
                  style={{
                    borderBottom: "0.5px solid var(--edge-hairline)",
                    opacity: rt.enabled ? 1 : 0.56,
                  }}
                >
                  <div className="pt-0.5">
                    <BotAvatar bot={bot ?? { id: rt.botId, name: "Bot" }} size={30} />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3
                        style={{
                          fontSize: 14,
                          fontWeight: 500,
                          color: "var(--ink-primary)",
                          letterSpacing: "-0.01em",
                        }}
                      >
                        {rt.name}
                      </h3>
                      <span
                        className="rounded-full px-1.5 py-[1px] text-[10px] font-medium"
                        style={{
                          background: "var(--bg-subtle)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        AI
                      </span>
                      <span
                        className="tp-tabular rounded-full px-2 py-0.5"
                        title={rt.cronExpr}
                        style={{
                          background: "var(--bg-subtle)",
                          fontSize: 11.5,
                          fontWeight: 400,
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {formatRoutineSchedule(rt)}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                        {bot?.name ?? "Bot"} · {group ? `发到「${group.name}」` : CHANNEL_LABEL[rt.channel]}
                      </span>
                    </div>

                    {rt.prompt ? (
                      <p
                        className="mt-1 line-clamp-2"
                        style={{ fontSize: 12.5, fontWeight: 400, lineHeight: 1.55, color: "var(--ink-tertiary)" }}
                      >
                        {rt.prompt}
                      </p>
                    ) : null}

                    {status ? (
                      <div
                        className="mt-1.5 flex items-center gap-1.5"
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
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

                  <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      aria-label={`立即运行「${rt.name}」`}
                      title="立即运行"
                      disabled={runningId === rt.id}
                      onClick={() => void onRunNow(rt.id)}
                      className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-hover)]"
                      style={{ color: "var(--ink-secondary)" }}
                    >
                      <Play size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label={`编辑定时任务「${rt.name}」`}
                      title="编辑"
                      onClick={() => onEditRoutine(rt)}
                      className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-hover)]"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      <Pencil size={13} />
                    </button>
                    <Switch checked={rt.enabled} onChange={(next) => void onToggleRoutine(rt.id, next)} />
                    <button
                      type="button"
                      aria-label={`删除定时任务「${rt.name}」`}
                      title="删除"
                      disabled={deletingRoutineId === rt.id}
                      onClick={() => void onDeleteRoutine(rt.id)}
                      className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-hover)]"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </article>
              );
            })}
            {scheduledScripts.map((sc) => {
              const wakeBot = sc.onFailureWakeBotId ? botMap.get(sc.onFailureWakeBotId) : null;
              const notifyMode =
                ((sc as ScriptRoutineConfig & { notifyMode?: "inbox_only" | "chat_and_wake" }).notifyMode) ??
                (sc.onFailureWakeBotId ? "chat_and_wake" : "inbox_only");
              return (
                <article
                  key={`script-${sc.id}`}
                  className="group flex items-start gap-3.5 px-2 py-3.5 transition-colors hover:bg-[var(--bg-hover)]/60"
                  style={{
                    borderBottom: "0.5px solid var(--edge-hairline)",
                    opacity: sc.enabled ? 1 : 0.56,
                  }}
                >
                  <div className="pt-0.5">
                    <span
                      className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-full"
                      style={{ background: "rgba(16, 185, 129, 0.12)", color: "#059669" }}
                    >
                      <Terminal size={14} />
                    </span>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3
                        style={{
                          fontSize: 14,
                          fontWeight: 500,
                          color: "var(--ink-primary)",
                          letterSpacing: "-0.01em",
                        }}
                      >
                        {sc.name}
                      </h3>
                      <span
                        className="rounded-full px-1.5 py-[1px] text-[10px] font-medium"
                        style={{ background: "rgba(16, 185, 129, 0.12)", color: "#059669" }}
                      >
                        脚本
                      </span>
                      <span
                        className="tp-tabular rounded-full px-2 py-0.5"
                        title={sc.schedule}
                        style={{
                          background: "var(--bg-subtle)",
                          fontSize: 11.5,
                          fontWeight: 400,
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {formatHumanCron(sc.schedule)}
                      </span>
                      {onUpdateScriptNotifyMode ? (
                        <button
                          type="button"
                          onClick={() =>
                            void onUpdateScriptNotifyMode(
                              sc.id,
                              notifyMode === "chat_and_wake" ? "inbox_only" : "chat_and_wake",
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-full border-0 px-2 py-0.5 text-[11px] cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-subtle)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          <Bell size={10.5} />
                          <span>{notifyMode === "chat_and_wake" ? "群内告警" : "仅提醒"}</span>
                        </button>
                      ) : null}
                      {wakeBot ? (
                        <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                          异常唤醒 {wakeBot.name}
                        </span>
                      ) : null}
                    </div>
                    <p
                      className="mt-1 truncate font-mono-code"
                      style={{ fontSize: 12, color: "var(--ink-tertiary)" }}
                    >
                      {sc.command}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                    {onRunScript ? (
                      <button
                        type="button"
                        title="立即运行"
                        disabled={runningId === sc.id}
                        onClick={() => void onRunScript(sc.id)}
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-hover)]"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        <Play size={13} />
                      </button>
                    ) : null}
                    {onToggleScript ? (
                      <Switch checked={sc.enabled} onChange={(next) => void onToggleScript(sc.id, next)} />
                    ) : null}
                    {onDeleteScript ? (
                      <button
                        type="button"
                        title="删除"
                        onClick={() => void onDeleteScript(sc.id)}
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-hover)]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <Trash2 size={13} />
                      </button>
                    ) : null}
                  </div>
                </article>
              );
            })}
            {scheduledTriggers.map((tr) => {
              const bot = tr.targetBotId ? botMap.get(tr.targetBotId) : null;
              return (
                <article
                  key={`trigger-${tr.id}`}
                  className="group flex items-start gap-3.5 px-2 py-3.5 transition-colors hover:bg-[var(--bg-hover)]/60"
                  style={{
                    borderBottom: "0.5px solid var(--edge-hairline)",
                    opacity: tr.enabled ? 1 : 0.56,
                  }}
                >
                  <div className="pt-0.5">
                    <span
                      className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-full"
                      style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
                    >
                      <Zap size={14} />
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                        {tr.name}
                      </h3>
                      <span
                        className="rounded-full px-1.5 py-[1px] text-[10px] font-medium"
                        style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
                      >
                        AI
                      </span>
                      {tr.matchFilter ? (
                        <span
                          className="tp-tabular rounded-full px-2 py-0.5"
                          title={tr.matchFilter}
                          style={{
                            background: "var(--bg-subtle)",
                            fontSize: 11.5,
                            fontWeight: 400,
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {formatHumanCron(tr.matchFilter)}
                        </span>
                      ) : null}
                      {bot ? (
                        <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>{bot.name}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                    {onToggleTrigger ? (
                      <Switch checked={tr.enabled} onChange={(next) => void onToggleTrigger(tr.id, next)} />
                    ) : null}
                    {onDeleteTrigger ? (
                      <button
                        type="button"
                        aria-label={`删除定时触发器「${tr.name}」`}
                        title="删除"
                        disabled={deletingRoutineId === tr.id}
                        onClick={() => void onDeleteTrigger(tr.id)}
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-hover)]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <Trash2 size={13} />
                      </button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
