import type { Bot, EventTriggerRule, Group, RoutineItem, ScriptRoutineConfig } from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import {
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Pencil,
  Play,
  Plus,
  Repeat,
  Send,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import { useMemo, useState } from "react";
import { BrandLogo } from "../studio/BrandLogo.tsx";
import { formatHumanCron } from "./MonthRoutinesTab.tsx";
import {
  PRIORITY_META,
  REPEAT_LABEL,
  WEEKDAY_LABELS,
  addDays,
  buildCalendarBillingEvents,
  doesPlanMatchDate,
  doesRoutineRunOnDate,
  fromDateKey,
  getMonthCalendarWeeks,
  getRoutineTimeLabel,
  getWeekDays,
  startOfDay,
  toDateKey,
  type CalendarBillingEvent,
  type PlanItem,
  type QuotaResetCardRow,
} from "./types.ts";

export type CalendarScale = "month" | "week";

interface ScheduleAgendaCanvasProps {
  scale: CalendarScale;
  selectedDateKey: string;
  onSelectDateKey: (dateKey: string) => void;
  plans: PlanItem[];
  routines: RoutineItem[];
  scheduledScripts: ScriptRoutineConfig[];
  scheduledTriggers: EventTriggerRule[];
  quotaCards: QuotaResetCardRow[];
  bots: Bot[];
  groups: Group[];
  nowMs: number;
  runningId: string | null;
  dispatchingPlanId: string | null;
  onQuickCreatePlan: (title: string, dateKey: string) => Promise<void>;
  onOpenNewPlan: (prefillDateKey?: string) => void;
  onOpenEditPlan: (plan: PlanItem) => void;
  onTogglePlan: (plan: PlanItem) => Promise<void>;
  onDeletePlan: (planId: string) => Promise<void>;
  onDispatchPlan: (plan: PlanItem) => Promise<void>;
  onRunRoutine: (id: string) => Promise<void>;
  onToggleRoutine: (id: string, enabled: boolean) => Promise<void>;
  onEditRoutine: (rt: RoutineItem) => void;
  onOpenCreateRoutine: () => void;
  onRunScript: (id: string) => Promise<void>;
  onToggleScript: (id: string, enabled: boolean) => Promise<void>;
  onToggleTrigger: (id: string, enabled: boolean) => Promise<void>;
  onEditSubscription: (rowId?: string | null) => void;
}

type UnifiedScheduledItem =
  | { kind: "routine"; id: string; name: string; enabled: boolean; timeLabel: string; scheduleText: string; bot?: Bot; groupName?: string; item: RoutineItem }
  | { kind: "script"; id: string; name: string; enabled: boolean; timeLabel: string; scheduleText: string; notifyMode: string; item: ScriptRoutineConfig }
  | { kind: "trigger"; id: string; name: string; enabled: boolean; timeLabel: string; scheduleText: string; bot?: Bot; item: EventTriggerRule };

function sortTimeKey(label: string): string {
  const m = label.match(/(\d{1,2}):(\d{2})/);
  if (m) return `${m[1]!.padStart(2, "0")}:${m[2]}`;
  return `99:${label}`;
}

/** Refined soft-slate toggle — neither bright green nor heavy solid black */
function SoftSlateToggle({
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

export function ScheduleAgendaCanvas({
  scale,
  selectedDateKey,
  onSelectDateKey,
  plans,
  routines,
  scheduledScripts,
  scheduledTriggers,
  quotaCards,
  bots,
  groups,
  nowMs,
  runningId,
  dispatchingPlanId,
  onQuickCreatePlan,
  onOpenNewPlan,
  onOpenEditPlan,
  onTogglePlan,
  onDeletePlan,
  onDispatchPlan,
  onRunRoutine,
  onToggleRoutine,
  onEditRoutine,
  onOpenCreateRoutine,
  onRunScript,
  onToggleScript,
  onToggleTrigger,
  onEditSubscription,
}: ScheduleAgendaCanvasProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [nowMs]);
  const todayKey = useMemo(() => toDateKey(today), [today]);
  const selectedDate = useMemo(() => fromDateKey(selectedDateKey), [selectedDateKey]);

  const [viewYear, setViewYear] = useState(() => selectedDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => selectedDate.getMonth());
  const [weekAnchor, setWeekAnchor] = useState(() => selectedDate);
  const [quickTitle, setQuickTitle] = useState("");
  const [quickSaving, setQuickSaving] = useState(false);

  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  const monthWeeks = useMemo(() => getMonthCalendarWeeks(viewYear, viewMonth), [viewYear, viewMonth]);
  const weekDays = useMemo(() => getWeekDays(weekAnchor), [weekAnchor]);

  const visibleDates = useMemo(() => {
    if (scale === "week") return weekDays;
    return monthWeeks.flatMap((w) => w.days);
  }, [scale, weekDays, monthWeeks]);

  const billingByDate = useMemo(() => {
    if (visibleDates.length === 0) return new Map<string, CalendarBillingEvent[]>();
    return buildCalendarBillingEvents(quotaCards, visibleDates, nowMs);
  }, [quotaCards, visibleDates, nowMs]);

  const plansByDate = useMemo(() => {
    const map = new Map<string, PlanItem[]>();
    for (const d of visibleDates) {
      const key = toDateKey(d);
      const matched = plans.filter((p) => doesPlanMatchDate(p, key));
      if (matched.length > 0) map.set(key, matched);
    }
    return map;
  }, [plans, visibleDates]);

  const automationsCountByDate = useMemo(() => {
    const map = new Map<string, { enabled: number; total: number }>();
    for (const d of visibleDates) {
      const key = toDateKey(d);
      let enabled = 0;
      let total = 0;
      for (const rt of routines) {
        if (doesRoutineRunOnDate(rt, d)) {
          total += 1;
          if (rt.enabled) enabled += 1;
        }
      }
      for (const sc of scheduledScripts) {
        if (sc.schedule && doesRoutineRunOnDate({ cronExpr: sc.schedule } as RoutineItem, d)) {
          total += 1;
          if (sc.enabled) enabled += 1;
        }
      }
      for (const tr of scheduledTriggers) {
        const expr = tr.matchFilter?.trim() ?? "";
        if (expr && doesRoutineRunOnDate({ cronExpr: expr } as RoutineItem, d)) {
          total += 1;
          if (tr.enabled) enabled += 1;
        }
      }
      map.set(key, { enabled, total });
    }
    return map;
  }, [routines, scheduledScripts, scheduledTriggers, visibleDates]);

  // Selected day agenda items
  const selectedDayPlans = useMemo(
    () =>
      plans
        .filter((p) => doesPlanMatchDate(p, selectedDateKey))
        .sort((a, b) => {
          if (a.status !== b.status) return a.status === "done" ? 1 : -1;
          const prioOrder = { high: 0, normal: 1, low: 2 } as const;
          return prioOrder[a.priority] - prioOrder[b.priority];
        }),
    [plans, selectedDateKey],
  );

  const selectedDayAutomations = useMemo<UnifiedScheduledItem[]>(() => {
    const list: UnifiedScheduledItem[] = [];
    for (const rt of routines) {
      if (!doesRoutineRunOnDate(rt, selectedDate)) continue;
      list.push({
        kind: "routine",
        id: rt.id,
        name: rt.name,
        enabled: rt.enabled,
        timeLabel: getRoutineTimeLabel(rt) || rt.scheduleLabel,
        scheduleText: formatHumanCron(rt.cronExpr) || rt.scheduleLabel,
        bot: botById.get(rt.botId),
        groupName: rt.targetGroupId ? groupById.get(rt.targetGroupId)?.name : undefined,
        item: rt,
      });
    }
    for (const sc of scheduledScripts) {
      if (!sc.schedule || !doesRoutineRunOnDate({ cronExpr: sc.schedule } as RoutineItem, selectedDate)) continue;
      list.push({
        kind: "script",
        id: sc.id,
        name: sc.name,
        enabled: sc.enabled,
        timeLabel: getRoutineTimeLabel({ cronExpr: sc.schedule, scheduleLabel: "" } as RoutineItem) || formatHumanCron(sc.schedule),
        scheduleText: formatHumanCron(sc.schedule) || sc.schedule,
        notifyMode: sc.notifyMode === "chat_and_wake" ? "群内告警" : "仅提醒",
        item: sc,
      });
    }
    for (const tr of scheduledTriggers) {
      const expr = tr.matchFilter?.trim() ?? "";
      if (!expr || !doesRoutineRunOnDate({ cronExpr: expr } as RoutineItem, selectedDate)) continue;
      list.push({
        kind: "trigger",
        id: tr.id,
        name: tr.name,
        enabled: tr.enabled,
        timeLabel: getRoutineTimeLabel({ cronExpr: expr, scheduleLabel: "" } as RoutineItem) || formatHumanCron(expr),
        scheduleText: formatHumanCron(expr) || expr,
        bot: tr.targetBotId ? botById.get(tr.targetBotId) : undefined,
        item: tr,
      });
    }
    return list.sort((a, b) => sortTimeKey(a.timeLabel).localeCompare(sortTimeKey(b.timeLabel)));
  }, [routines, scheduledScripts, scheduledTriggers, selectedDate, botById, groupById]);

  const selectedDayBilling = useMemo(() => {
    const map = buildCalendarBillingEvents(quotaCards, [startOfDay(selectedDate)], nowMs);
    return map.get(selectedDateKey) ?? [];
  }, [quotaCards, selectedDate, selectedDateKey, nowMs]);

  const handlePrev = () => {
    if (scale === "week") {
      const next = addDays(weekAnchor, -7);
      setWeekAnchor(next);
      onSelectDateKey(toDateKey(next));
      return;
    }
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNext = () => {
    if (scale === "week") {
      const next = addDays(weekAnchor, 7);
      setWeekAnchor(next);
      onSelectDateKey(toDateKey(next));
      return;
    }
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleJumpToday = () => {
    setViewYear(today.getFullYear());
    setViewMonth(today.getMonth());
    setWeekAnchor(today);
    onSelectDateKey(todayKey);
  };

  const handleQuickAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed || quickSaving) return;
    setQuickSaving(true);
    try {
      await onQuickCreatePlan(trimmed, selectedDateKey);
      setQuickTitle("");
    } finally {
      setQuickSaving(false);
    }
  };

  const selectedWeekdayLabel = WEEKDAY_LABELS[(selectedDate.getDay() + 6) % 7] ?? "";
  const isSelectedToday = selectedDateKey === todayKey;

  const periodHeading =
    scale === "month"
      ? `${viewYear}年${viewMonth + 1}月`
      : `${weekDays[0]!.getMonth() + 1}月${weekDays[0]!.getDate()}日 – ${weekDays[6]!.getMonth() + 1}月${weekDays[6]!.getDate()}日`;

  return (
    <div className="grid grid-cols-1 gap-6 min-[880px]:grid-cols-[minmax(0,1.42fr)_minmax(310px,1fr)]">
      {/* LEFT: Calendar Surface (Month or Week) */}
      <section className="min-w-0">
        {/* Calendar Sub-header */}
        <div className="mb-3.5 flex items-center justify-between gap-3 select-none">
          <div className="flex items-center gap-3">
            <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              {periodHeading}
            </h2>
            <div className="hidden items-center gap-3 text-[11px] text-[var(--ink-muted)] sm:flex">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[#4F46E5]" />
                个人计划
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[#71717A]" />
                定时任务
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full border border-[#D97706] bg-transparent" />
                续费/重置
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {!isSelectedToday && (
              <button
                type="button"
                onClick={handleJumpToday}
                className="mr-1 cursor-pointer rounded-full border-0 bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-raised)] hover:text-[var(--ink-primary)]"
              >
                回到今天
              </button>
            )}
            <button
              type="button"
              onClick={handlePrev}
              aria-label="上一周期"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[8px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              onClick={handleNext}
              aria-label="下一周期"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[8px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>

        {scale === "month" ? (
          /* MONTH GRID */
          <div
            className="overflow-hidden rounded-[18px]"
            style={{
              background: "var(--bg-canvas)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {/* Weekday header */}
            <div
              className="grid grid-cols-7 py-2.5 text-center text-[11px] font-medium text-[var(--ink-muted)] select-none"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              {WEEKDAY_LABELS.map((w) => (
                <div key={w}>周{w}</div>
              ))}
            </div>

            {/* Weeks */}
            <div className="divide-y divide-[var(--edge-hairline)]">
              {monthWeeks.map((week) => (
                <div key={week.weekKey} className="grid grid-cols-7 divide-x divide-[var(--edge-hairline)]">
                  {week.days.map((day) => {
                    const key = toDateKey(day);
                    const inMonth = day.getMonth() === viewMonth;
                    const isToday = key === todayKey;
                    const isSelected = key === selectedDateKey;
                    const dayPlans = plansByDate.get(key) ?? [];
                    const autoStat = automationsCountByDate.get(key) ?? { enabled: 0, total: 0 };
                    const dayBilling = billingByDate.get(key) ?? [];
                    const pendingPlans = dayPlans.filter((p) => p.status !== "done");

                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => onSelectDateKey(key)}
                        className={cn(
                          "group relative flex h-[86px] w-full cursor-pointer flex-col justify-between border-0 p-2 text-left transition-colors",
                          isSelected
                            ? "bg-[#F5F7FF]"
                            : "bg-transparent hover:bg-[var(--bg-hover)]",
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <span
                            className={cn(
                              "tp-tabular inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[12.5px] font-medium transition-colors",
                              isToday
                                ? "bg-[#18181B] text-white"
                                : isSelected
                                  ? "text-[#4338CA] font-semibold"
                                  : inMonth
                                    ? "text-[var(--ink-primary)]"
                                    : "text-[var(--ink-muted)]/55",
                            )}
                          >
                            {day.getDate()}
                          </span>

                          {dayBilling.length > 0 && (
                            <span
                              title={dayBilling.map((b) => b.title).join("、")}
                              className="h-2 w-2 rounded-full border-[1.5px] border-[#D97706] bg-[#FEF3C7]"
                            />
                          )}
                        </div>

                        {/* Crisp Semantic Preview inside cell */}
                        <div className="flex flex-col gap-1 overflow-hidden">
                          {pendingPlans.length > 0 && (
                            <div className="flex items-center gap-1 truncate rounded-[5px] bg-[#EEF2FF] px-1.5 py-0.5 text-[10.5px] font-medium text-[#4338CA]">
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#4F46E5]" />
                              <span className="truncate">
                                {pendingPlans.length === 1
                                  ? pendingPlans[0]!.title
                                  : `${pendingPlans.length} 项计划`}
                              </span>
                            </div>
                          )}

                          {autoStat.enabled > 0 && (
                            <div className="flex items-center gap-1 text-[10.5px] text-[var(--ink-tertiary)]">
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#71717A]" />
                              <span className="tp-tabular truncate">{autoStat.enabled} 定时</span>
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        ) : (
          /* WEEK BOARD */
          <div className="flex flex-col gap-2.5">
            {weekDays.map((day) => {
              const key = toDateKey(day);
              const isToday = key === todayKey;
              const isSelected = key === selectedDateKey;
              const dayPlans = plansByDate.get(key) ?? [];
              const autoStat = automationsCountByDate.get(key) ?? { enabled: 0, total: 0 };
              const dayBilling = billingByDate.get(key) ?? [];
              const wLabel = WEEKDAY_LABELS[(day.getDay() + 6) % 7] ?? "";

              return (
                <div
                  key={key}
                  onClick={() => onSelectDateKey(key)}
                  className={cn(
                    "group flex cursor-pointer items-start gap-4 rounded-[16px] px-4 py-3.5 transition-all",
                    isSelected
                      ? "bg-[#F5F7FF]"
                      : "bg-[var(--bg-panel)]/70 hover:bg-[var(--bg-panel)]",
                  )}
                  style={{
                    border: isSelected
                      ? "0.5px solid rgba(79, 70, 229, 0.28)"
                      : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {/* Date badge */}
                  <div className="flex w-14 shrink-0 flex-col items-center pt-0.5 select-none">
                    <span className="text-[11px] font-medium text-[var(--ink-muted)]">周{wLabel}</span>
                    <span
                      className={cn(
                        "tp-tabular mt-1 inline-flex h-8 w-8 items-center justify-center rounded-full text-[14px] font-semibold",
                        isToday
                          ? "bg-[#18181B] text-white"
                          : isSelected
                            ? "bg-[#4F46E5] text-white"
                            : "text-[var(--ink-primary)]",
                      )}
                    >
                      {day.getDate()}
                    </span>
                  </div>

                  {/* Day items */}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {dayPlans.map((plan) => (
                        <button
                          key={plan.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onTogglePlan(plan);
                          }}
                          className={cn(
                            "inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border-0 px-2.5 py-1 text-[12px] font-medium transition-colors",
                            plan.status === "done"
                              ? "bg-[var(--bg-subtle)] text-[var(--ink-muted)] line-through"
                              : "bg-[#EEF2FF] text-[#3730A3] hover:bg-[#E0E7FF]",
                          )}
                        >
                          <span
                            className={cn(
                              "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border",
                              plan.status === "done"
                                ? "border-[#10B981] bg-[#10B981] text-white"
                                : "border-[#6366F1]",
                            )}
                          >
                            {plan.status === "done" && <Check size={9} strokeWidth={3} />}
                          </span>
                          <span className="truncate">{plan.title}</span>
                        </button>
                      ))}

                      {autoStat.enabled > 0 && (
                        <span className="tp-tabular inline-flex items-center gap-1.5 rounded-full bg-[#F4F4F5] px-2.5 py-1 text-[11.5px] font-medium text-[#52525B]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#52525B]" />
                          {autoStat.enabled} 项定时任务
                        </span>
                      )}

                      {dayBilling.map((ev) => (
                        <span
                          key={ev.id}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[#FEF3C7] px-2.5 py-1 text-[11.5px] font-medium text-[#B45309]"
                        >
                          {ev.title}
                        </span>
                      ))}

                      {dayPlans.length === 0 && autoStat.enabled === 0 && dayBilling.length === 0 && (
                        <span className="py-1 text-[12px] text-[var(--ink-muted)]">暂无安排</span>
                      )}
                    </div>
                  </div>

                  {/* Quick add on this day */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectDateKey(key);
                      onOpenNewPlan(key);
                    }}
                    title="在此日新建个人计划"
                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] opacity-0 transition-all group-hover:opacity-100 hover:bg-black/[0.06] hover:text-[var(--ink-primary)]"
                  >
                    <Plus size={14} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* RIGHT: Focused Day Agenda (Personal Plans + Scheduled Automations + Billing) */}
      <aside
        className="flex min-w-0 flex-col rounded-[20px] p-5"
        style={{
          background: "var(--bg-panel)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {/* Agenda Header */}
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[15.5px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              {selectedDate.getMonth() + 1}月{selectedDate.getDate()}日 · 周{selectedWeekdayLabel}
            </h3>
            {isSelectedToday && (
              <span className="rounded-full bg-[#18181B] px-2 py-0.5 text-[10.5px] font-medium text-white">
                今天
              </span>
            )}
          </div>
          <span className="tp-tabular text-[11.5px] text-[var(--ink-muted)]">
            {selectedDayPlans.length} 计划 · {selectedDayAutomations.length} 定时
          </span>
        </div>

        {/* 1. Personal Plans Section */}
        <div className="mb-5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">个人计划</span>
            <button
              type="button"
              onClick={() => onOpenNewPlan(selectedDateKey)}
              className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium text-[#4F46E5] hover:opacity-80"
            >
              <Plus size={12} /> 详细新建
            </button>
          </div>

          {selectedDayPlans.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {selectedDayPlans.map((plan) => {
                const isDone = plan.status === "done";
                const prio = PRIORITY_META[plan.priority];
                const dispatching = dispatchingPlanId === plan.id;
                return (
                  <div
                    key={plan.id}
                    className="group flex items-start gap-2.5 rounded-[12px] bg-[var(--bg-elevated)] px-3 py-2.5 transition-colors"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <button
                      type="button"
                      onClick={() => void onTogglePlan(plan)}
                      aria-label={isDone ? "标记未完成" : "标记已完成"}
                      className={cn(
                        "mt-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors",
                        isDone
                          ? "border-[#10B981] bg-[#10B981] text-white"
                          : "border-[var(--edge-strong)] bg-transparent hover:border-[#4F46E5]",
                      )}
                    >
                      {isDone && <Check size={10} strokeWidth={3} />}
                    </button>

                    <div className="min-w-0 flex-1">
                      <div
                        className={cn(
                          "text-[13px] font-medium leading-snug",
                          isDone ? "text-[var(--ink-muted)] line-through" : "text-[var(--ink-primary)]",
                        )}
                      >
                        {plan.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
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
                        {plan.note && <span className="truncate max-w-[160px]">{plan.note}</span>}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                      {!isDone && (
                        <button
                          type="button"
                          disabled={dispatching}
                          onClick={() => void onDispatchPlan(plan)}
                          title="派发给 Bot 执行"
                          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[#4F46E5] hover:bg-[#EEF2FF]"
                        >
                          <Send size={12} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenEditPlan(plan)}
                        title="编辑计划"
                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDeletePlan(plan.id)}
                        title="删除计划"
                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-red-50 hover:text-[#DC2626]"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              className="rounded-[12px] px-3 py-2.5 text-[12px] text-[var(--ink-muted)]"
              style={{ background: "var(--bg-elevated)", border: "0.5px dashed var(--edge-strong)" }}
            >
              当天暂无个人计划，在下方直接输入回车添加
            </div>
          )}

          {/* Inline quick-add input */}
          <form onSubmit={(e) => void handleQuickAddSubmit(e)} className="mt-2 flex items-center gap-2">
            <input
              type="text"
              value={quickTitle}
              onChange={(e) => setQuickTitle(e.target.value)}
              placeholder={`快速添加 ${selectedDate.getMonth() + 1}/${selectedDate.getDate()} 计划，回车保存…`}
              disabled={quickSaving}
              className="h-8 flex-1 rounded-[10px] bg-[var(--bg-elevated)] px-3 text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            />
            {quickTitle.trim() && (
              <button
                type="submit"
                disabled={quickSaving}
                className="h-8 shrink-0 cursor-pointer rounded-[10px] border-0 bg-[#18181B] px-3 text-[12px] font-medium text-white hover:opacity-90"
              >
                添加
              </button>
            )}
          </form>
        </div>

        {/* 2. Scheduled Automations for Selected Day */}
        <div className="mb-5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">当日定时任务</span>
            <button
              type="button"
              onClick={onOpenCreateRoutine}
              className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <Plus size={12} /> 新建
            </button>
          </div>

          {selectedDayAutomations.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {selectedDayAutomations.map((entry) => {
                const isRunning = runningId === entry.id;
                return (
                  <div
                    key={`${entry.kind}-${entry.id}`}
                    className="group flex items-center gap-2.5 rounded-[12px] bg-[var(--bg-elevated)] px-3 py-2.5 transition-colors"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    {/* Leading avatar/icon */}
                    {entry.kind === "routine" && entry.bot ? (
                      <div className="shrink-0">
                        <BotAvatar bot={entry.bot} size={26} state={isRunning ? "thinking" : "idle"} />
                      </div>
                    ) : entry.kind === "script" ? (
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-[#F4F4F5] text-[#52525B]">
                        <Terminal size={13} />
                      </span>
                    ) : (
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-[#EEF2FF] text-[#4F46E5]">
                        <Zap size={13} />
                      </span>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {entry.name}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                        <span className="tp-tabular inline-flex items-center gap-0.5">
                          <Clock size={10} />
                          {entry.scheduleText}
                        </span>
                        {entry.kind === "script" && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.2 text-[10px] text-[var(--ink-secondary)]">
                            <Bell size={9} />
                            {entry.notifyMode}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {entry.kind !== "trigger" && (
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() =>
                            entry.kind === "routine"
                              ? void onRunRoutine(entry.id)
                              : void onRunScript(entry.id)
                          }
                          title="立即运行"
                          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] opacity-0 transition-all group-hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <Play size={11.5} />
                        </button>
                      )}
                      {entry.kind === "routine" && (
                        <button
                          type="button"
                          onClick={() => onEditRoutine(entry.item)}
                          title="编辑定时任务"
                          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] opacity-0 transition-all group-hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <Pencil size={11.5} />
                        </button>
                      )}
                      <SoftSlateToggle
                        checked={entry.enabled}
                        label={entry.name}
                        onChange={(checked) => {
                          if (entry.kind === "routine") void onToggleRoutine(entry.id, checked);
                          else if (entry.kind === "script") void onToggleScript(entry.id, checked);
                          else void onToggleTrigger(entry.id, checked);
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="text-[12px] text-[var(--ink-muted)]">当天无定时自动化任务</div>
          )}
        </div>

        {/* 3. Billing / Quota Reset Events */}
        {selectedDayBilling.length > 0 && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">订阅与额度节点</span>
              <button
                type="button"
                onClick={() => onEditSubscription(null)}
                className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                管理
              </button>
            </div>
            <div className="flex flex-col gap-1.5">
              {selectedDayBilling.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onEditSubscription(ev.rowId)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[12px] bg-[var(--bg-elevated)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-[var(--bg-subtle)]">
                      <BrandLogo slug={ev.brandSlug} name={ev.engineTag} size={18} />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {ev.title}
                      </div>
                      <div className="truncate text-[11px] text-[var(--ink-muted)]">{ev.subtitle}</div>
                    </div>
                  </div>
                  {ev.timeLabel && (
                    <span className="tp-tabular shrink-0 text-[11.5px] font-medium text-[var(--ink-secondary)]">
                      {ev.timeLabel}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
