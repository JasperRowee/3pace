import type { Bot, RoutineItem, ScriptRoutineConfig } from "@3pace/shared";
import { BotAvatar, Switch, cn } from "@3pace/ui";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Loader2,
  Pencil,
  Play,
  Plus,
  Repeat,
  Terminal,
  Trash2,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
  REPEAT_LABEL,
  WEEKDAY_LABELS,
  addDays,
  doesPlanMatchDate,
  doesRoutineRunOnDate,
  formatTimeHHMM,
  getMonthCalendarWeeks,
  getWeekDays,
  startOfDay,
  toDateKey,
  type PlanItem,
} from "./types.ts";

/** Restrained monochrome & slate dot palette (zero yellow highlights). */
const ROUTINE_DOT_PALETTE = ["#18181B", "#52525B", "#2563EB", "#059669", "#71717A"] as const;

export interface UnifiedCalendarTabProps {
  plans: PlanItem[];
  plansLoading: boolean;
  routines: RoutineItem[];
  scriptRoutines: ScriptRoutineConfig[];
  bots: Bot[];
  selectedDate: Date;
  onSelectDate: (date: Date) => void;
  runningId: string | null;
  onQuickAddPlan: (title: string, dateKey: string) => Promise<void>;
  onOpenNewPlan: (prefillDateKey: string) => void;
  onEditPlan: (plan: PlanItem) => void;
  onTogglePlan: (plan: PlanItem) => Promise<void>;
  onDeletePlan: (planId: string) => Promise<void>;
  onOpenNewRoutine?: () => void;
  onEditRoutine: (routine: RoutineItem) => void;
  onToggleRoutine: (routineId: string, enabled: boolean) => Promise<void>;
  onRunRoutineNow: (routineId: string) => Promise<void>;
  onToggleScript: (scriptId: string, enabled: boolean) => Promise<void>;
  onRunScriptNow: (scriptId: string) => Promise<void>;
}

interface UnifiedRoutineEntry {
  id: string;
  kind: "routine" | "script";
  name: string;
  scheduleExpr: string;
  scheduleDisplay: string;
  enabled: boolean;
  dotColor: string;
  botId?: string;
  rawRoutine?: RoutineItem;
  rawScript?: ScriptRoutineConfig;
}

function formatMonthTitle(d: Date): string {
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

function formatDayHeadline(d: Date): string {
  const wd = WEEKDAY_LABELS[d.getDay() === 0 ? 6 : d.getDay() - 1];
  return `${d.getMonth() + 1}月${d.getDate()}日 · 周${wd}`;
}

/** Matches mobile PlansTab.tsx routineOccursOnDate + full cron range support. */
function cronScheduleOccursOnDate(schedule: string | undefined, date: Date): boolean {
  const sched = (schedule || "").trim().toLowerCase();
  if (!sched) return false;
  const parts = sched.split(/\s+/);
  if (parts.length >= 5) {
    const syntheticRoutine = {
      id: "",
      name: "",
      botId: "",
      scheduleLabel: sched,
      cronExpr: sched,
      timezone: "UTC",
      channel: "in_app",
      prompt: "",
      enabled: true,
    } as RoutineItem;
    return doesRoutineRunOnDate(syntheticRoutine, date);
  }
  return true;
}

function formatRoutineScheduleShort(schedule?: string, fallbackLabel?: string): string {
  if (schedule) {
    const parts = schedule.trim().split(/\s+/);
    if (parts.length >= 5) {
      const minRaw = parts[0]!;
      const hrRaw = parts[1]!;
      const dom = parts[2]!;
      const dow = parts[4]!;
      if (/^\d+$/.test(minRaw) && /^\d+$/.test(hrRaw)) {
        const hhmm = `${hrRaw.padStart(2, "0")}:${minRaw.padStart(2, "0")}`;
        if (dom === "*" && dow === "*") return `每天 ${hhmm}`;
        if (dom === "*" && dow === "1-5") return `工作日 ${hhmm}`;
        return hhmm;
      }
      if (minRaw.startsWith("*/") && hrRaw === "*") {
        return `每 ${minRaw.slice(2)} 分钟`;
      }
      if (hrRaw.startsWith("*/")) {
        return `每 ${hrRaw.slice(2)} 小时`;
      }
    }
  }
  return fallbackLabel || schedule || "定时例行";
}

export function UnifiedCalendarTab({
  plans,
  plansLoading,
  routines,
  scriptRoutines,
  bots,
  selectedDate,
  onSelectDate,
  runningId,
  onQuickAddPlan,
  onOpenNewPlan,
  onEditPlan,
  onTogglePlan,
  onDeletePlan,
  onOpenNewRoutine,
  onEditRoutine,
  onToggleRoutine,
  onRunRoutineNow,
  onToggleScript,
  onRunScriptNow,
}: UnifiedCalendarTabProps) {
  const today = useMemo(() => startOfDay(new Date()), []);
  const todayKey = useMemo(() => toDateKey(today), [today]);
  const selectedKey = useMemo(() => toDateKey(selectedDate), [selectedDate]);

  const [calMode, setCalMode] = useState<"month" | "week">("month");
  const [monthCursor, setMonthCursor] = useState<Date>(
    () => new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1),
  );
  const [quickTitle, setQuickTitle] = useState("");
  const [quickAdding, setQuickAdding] = useState(false);

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);

  const unifiedRoutines = useMemo<UnifiedRoutineEntry[]>(() => {
    const aiList: UnifiedRoutineEntry[] = routines.map((r, idx) => ({
      id: r.id,
      kind: "routine",
      name: r.name,
      scheduleExpr: r.cronExpr,
      scheduleDisplay: formatRoutineScheduleShort(r.cronExpr, r.scheduleLabel),
      enabled: r.enabled,
      dotColor: ROUTINE_DOT_PALETTE[idx % ROUTINE_DOT_PALETTE.length]!,
      botId: r.botId,
      rawRoutine: r,
    }));

    const scriptList: UnifiedRoutineEntry[] = scriptRoutines
      .filter((sr) => Boolean(sr.schedule && sr.schedule.trim()))
      .map((sr, idx) => ({
        id: sr.id,
        kind: "script",
        name: sr.name,
        scheduleExpr: sr.schedule,
        scheduleDisplay: formatRoutineScheduleShort(sr.schedule),
        enabled: sr.enabled,
        dotColor: ROUTINE_DOT_PALETTE[(idx + 1) % ROUTINE_DOT_PALETTE.length]!,
        rawScript: sr,
      }));

    return [...aiList, ...scriptList];
  }, [routines, scriptRoutines]);

  const monthWeeks = useMemo(
    () => getMonthCalendarWeeks(monthCursor.getFullYear(), monthCursor.getMonth()),
    [monthCursor],
  );

  const weekDays = useMemo(() => getWeekDays(selectedDate), [selectedDate]);

  const getPlansForDate = useCallback(
    (dateKey: string): PlanItem[] => {
      return plans
        .filter((p) => doesPlanMatchDate(p, dateKey))
        .sort((a, b) => {
          if (a.status !== b.status) return a.status === "done" ? 1 : -1;
          if (a.dueAt && b.dueAt && a.dueAt !== b.dueAt) return a.dueAt - b.dueAt;
          return b.createdAt - a.createdAt;
        });
    },
    [plans],
  );

  const unscheduledPlans = useMemo(
    () =>
      plans
        .filter((p) => !p.dueAt && p.status !== "done")
        .sort((a, b) => b.createdAt - a.createdAt),
    [plans],
  );

  const getRoutinesForDate = useCallback(
    (date: Date, onlyEnabled = false): UnifiedRoutineEntry[] => {
      return unifiedRoutines.filter((entry) => {
        if (onlyEnabled && !entry.enabled) return false;
        if (entry.kind === "routine" && entry.rawRoutine) {
          return doesRoutineRunOnDate(entry.rawRoutine, date);
        }
        return cronScheduleOccursOnDate(entry.scheduleExpr, date);
      });
    },
    [unifiedRoutines],
  );

  const selectedDayPlans = useMemo(() => getPlansForDate(selectedKey), [getPlansForDate, selectedKey]);
  const selectedDayRoutines = useMemo(
    () => getRoutinesForDate(selectedDate, false),
    [getRoutinesForDate, selectedDate],
  );

  const handlePrev = () => {
    if (calMode === "month") {
      setMonthCursor((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1));
    } else {
      const next = addDays(selectedDate, -7);
      onSelectDate(next);
      setMonthCursor(new Date(next.getFullYear(), next.getMonth(), 1));
    }
  };

  const handleNext = () => {
    if (calMode === "month") {
      setMonthCursor((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1));
    } else {
      const next = addDays(selectedDate, 7);
      onSelectDate(next);
      setMonthCursor(new Date(next.getFullYear(), next.getMonth(), 1));
    }
  };

  const handleToday = () => {
    const now = startOfDay(new Date());
    onSelectDate(now);
    setMonthCursor(new Date(now.getFullYear(), now.getMonth(), 1));
  };

  const handlePickDate = (d: Date) => {
    const clean = startOfDay(d);
    onSelectDate(clean);
    if (
      clean.getFullYear() !== monthCursor.getFullYear() ||
      clean.getMonth() !== monthCursor.getMonth()
    ) {
      setMonthCursor(new Date(clean.getFullYear(), clean.getMonth(), 1));
    }
  };

  const handleSubmitQuickAdd = async () => {
    const trimmed = quickTitle.trim();
    if (!trimmed || quickAdding) return;
    setQuickAdding(true);
    try {
      await onQuickAddPlan(trimmed, selectedKey);
      setQuickTitle("");
    } finally {
      setQuickAdding(false);
    }
  };

  const activeRoutineCount = selectedDayRoutines.filter((r) => r.enabled).length;
  const headerMonthLabel =
    calMode === "month"
      ? formatMonthTitle(monthCursor)
      : formatMonthTitle(weekDays[0] ?? selectedDate);

  return (
    <div
      className="flex flex-1 min-h-0 overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
    >
      {/* ================================================================== */}
      {/* LEFT COLUMN: Calendar Grid (~56%)                                  */}
      {/* ================================================================== */}
      <section className="flex min-w-0 flex-[56] flex-col overflow-hidden px-6 py-5">
        {/* Calendar Toolbar */}
        <div className="mb-4 flex shrink-0 items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h2
              className="tp-tabular select-none"
              style={{
                fontSize: 18,
                fontWeight: 600,
                letterSpacing: "-0.025em",
                color: "var(--ink-primary)",
              }}
            >
              {headerMonthLabel}
            </h2>

            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                aria-label="上一周期"
                onClick={handlePrev}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border-0 cursor-pointer transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                onClick={handleToday}
                className="inline-flex h-7 items-center justify-center rounded-full border-0 px-2.5 text-[12px] font-medium cursor-pointer transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
              >
                今天
              </button>
              <button
                type="button"
                aria-label="下一周期"
                onClick={handleNext}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border-0 cursor-pointer transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>

          {/* Compact 月 / 周 Toggle Pill */}
          <div
            className="inline-flex items-center rounded-full p-0.5"
            style={{ background: "var(--bg-subtle)" }}
          >
            {(
              [
                { id: "month" as const, label: "月" },
                { id: "week" as const, label: "周" },
              ] as const
            ).map((opt) => {
              const active = calMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCalMode(opt.id)}
                  className={cn(
                    "h-6 rounded-full border-0 px-3 text-[12px] cursor-pointer transition-all",
                    active ? "shadow-xs font-semibold" : "font-normal",
                  )}
                  style={{
                    background: active ? "var(--bg-elevated)" : "transparent",
                    color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Weekday Column Labels */}
        <div className="mb-1.5 grid shrink-0 grid-cols-7 gap-1 text-center">
          {WEEKDAY_LABELS.map((wd) => (
            <div
              key={wd}
              className="py-1 text-[11.5px] font-medium select-none"
              style={{ color: "var(--ink-muted)" }}
            >
              {wd}
            </div>
          ))}
        </div>

        {calMode === "month" ? (
          /* ================= MONTH VIEW ================= */
          <div
            className="grid flex-1 min-h-0 gap-1"
            style={{
              gridTemplateRows: `repeat(${monthWeeks.length}, minmax(0, 1fr))`,
            }}
          >
            {monthWeeks.map((week) => (
              <div key={week.weekKey} className="grid min-h-0 grid-cols-7 gap-1">
                {week.days.map((date) => {
                  const key = toDateKey(date);
                  const inMonth = date.getMonth() === monthCursor.getMonth();
                  const isToday = key === todayKey;
                  const isSelected = key === selectedKey;
                  const dayPlans = getPlansForDate(key);
                  const dayRoutines = getRoutinesForDate(date, true);

                  const dots: string[] = [];
                  for (const p of dayPlans) {
                    if (dots.length >= 3) break;
                    dots.push(p.status === "done" ? "#A1A1AA" : "#18181B");
                  }
                  for (const r of dayRoutines) {
                    if (dots.length >= 3) break;
                    dots.push(r.dotColor);
                  }

                  const previewItems: Array<{ id: string; title: string; done?: boolean; isRoutine?: boolean }> = [
                    ...dayPlans.map((p) => ({
                      id: `p-${p.id}`,
                      title: p.title,
                      done: p.status === "done",
                    })),
                    ...dayRoutines.map((r) => ({
                      id: `r-${r.id}`,
                      title: r.name,
                      isRoutine: true,
                    })),
                  ];
                  const visiblePreviews = previewItems.slice(0, 2);
                  const overflowCount = Math.max(0, previewItems.length - visiblePreviews.length);

                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handlePickDate(date)}
                      className={cn(
                        "group flex min-h-0 flex-col items-stretch rounded-[12px] p-1.5 text-left cursor-pointer transition-colors",
                        !isSelected && "hover:bg-black/[0.025] dark:hover:bg-white/[0.04]",
                      )}
                      style={{
                        border: isSelected
                          ? "1px solid var(--ink-primary)"
                          : "0.5px solid var(--edge-hairline)",
                        background: isSelected
                          ? "color-mix(in srgb, var(--ink-primary) 3.5%, var(--bg-canvas))"
                          : "var(--bg-canvas)",
                        opacity: inMonth ? 1 : 0.36,
                      }}
                    >
                      {/* Top Row: Date circle + tiny status dots */}
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className="tp-tabular inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-full text-[12.5px] transition-colors"
                          style={{
                            background: isSelected ? "#18181B" : "transparent",
                            color: isSelected ? "#FFFFFF" : "var(--ink-primary)",
                            fontWeight: isSelected || isToday ? 600 : 450,
                            boxShadow:
                              isToday && !isSelected
                                ? "inset 0 0 0 1.5px var(--ink-primary)"
                                : "none",
                          }}
                        >
                          {date.getDate()}
                        </span>

                        {dots.length > 0 ? (
                          <div className="flex items-center gap-[3px] pr-0.5">
                            {dots.map((color, idx) => (
                              <span
                                key={idx}
                                className="h-[4px] w-[4px] rounded-full"
                                style={{ background: color }}
                              />
                            ))}
                          </div>
                        ) : null}
                      </div>

                      {/* Compact 1–2 item titles on desktop width */}
                      <div className="mt-1 flex min-h-0 flex-1 flex-col gap-[3px] overflow-hidden">
                        {visiblePreviews.map((item) => (
                          <div
                            key={item.id}
                            className="truncate rounded-[5px] px-1.5 py-[1px] text-[10.5px] leading-[15px]"
                            style={{
                              background: item.isRoutine
                                ? "var(--bg-subtle)"
                                : "color-mix(in srgb, var(--ink-primary) 6%, transparent)",
                              color: item.done ? "var(--ink-muted)" : "var(--ink-secondary)",
                              textDecoration: item.done ? "line-through" : "none",
                            }}
                          >
                            {item.title}
                          </div>
                        ))}
                        {overflowCount > 0 ? (
                          <div
                            className="px-1 text-[10px] leading-none"
                            style={{ color: "var(--ink-muted)" }}
                          >
                            +{overflowCount}
                          </div>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        ) : (
          /* ================= WEEK VIEW ================= */
          <div className="flex flex-1 min-h-0 flex-col gap-3 overflow-hidden">
            {/* 7-Day Selector Strip */}
            <div className="grid shrink-0 grid-cols-7 gap-1.5">
              {weekDays.map((date) => {
                const key = toDateKey(date);
                const isToday = key === todayKey;
                const isSelected = key === selectedKey;
                const dayPlans = getPlansForDate(key);
                const dayRoutines = getRoutinesForDate(date, true);
                const dots: string[] = [];
                for (const p of dayPlans) {
                  if (dots.length >= 3) break;
                  dots.push(p.status === "done" ? "#A1A1AA" : "#18181B");
                }
                for (const r of dayRoutines) {
                  if (dots.length >= 3) break;
                  dots.push(r.dotColor);
                }

                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handlePickDate(date)}
                    className="flex flex-col items-center justify-center gap-1.5 rounded-[12px] py-2.5 cursor-pointer transition-colors"
                    style={{
                      background: isSelected ? "#18181B" : "var(--bg-canvas)",
                      color: isSelected ? "#FFFFFF" : "var(--ink-primary)",
                      border: isSelected
                        ? "1px solid #18181B"
                        : isToday
                          ? "1.5px solid var(--ink-primary)"
                          : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <span
                      className="tp-tabular text-[16px]"
                      style={{ fontWeight: isSelected || isToday ? 600 : 500 }}
                    >
                      {date.getDate()}
                    </span>
                    <div className="flex h-[5px] items-center gap-[3px]">
                      {dots.map((color, idx) => (
                        <span
                          key={idx}
                          className="h-[4px] w-[4px] rounded-full"
                          style={{
                            background: isSelected ? "rgba(255,255,255,0.8)" : color,
                          }}
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* 7-Column Week Overview Grid */}
            <div className="grid flex-1 min-h-0 grid-cols-7 gap-1.5 overflow-y-auto">
              {weekDays.map((date) => {
                const key = toDateKey(date);
                const isSelected = key === selectedKey;
                const dayPlans = getPlansForDate(key);
                const dayRoutines = getRoutinesForDate(date, true);
                return (
                  <div
                    key={key}
                    onClick={() => handlePickDate(date)}
                    className="flex min-h-[160px] flex-col gap-1.5 rounded-[12px] p-2 cursor-pointer transition-colors"
                    style={{
                      background: isSelected
                        ? "color-mix(in srgb, var(--ink-primary) 3%, var(--bg-canvas))"
                        : "var(--bg-subtle)",
                      border: isSelected
                        ? "1px solid var(--ink-primary)"
                        : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {dayPlans.map((p) => (
                      <div
                        key={p.id}
                        className="rounded-[8px] px-2 py-1.5 text-[11.5px] leading-snug"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          color: p.status === "done" ? "var(--ink-muted)" : "var(--ink-primary)",
                          textDecoration: p.status === "done" ? "line-through" : "none",
                        }}
                      >
                        {p.dueAt ? (
                          <div className="tp-tabular text-[10px]" style={{ color: "var(--ink-muted)" }}>
                            {formatTimeHHMM(p.dueAt)}
                          </div>
                        ) : null}
                        <div className="line-clamp-2 font-medium">{p.title}</div>
                      </div>
                    ))}
                    {dayRoutines.map((r) => (
                      <div
                        key={r.id}
                        className="rounded-[8px] px-2 py-1.5 text-[11px] leading-snug"
                        style={{
                          background: "var(--bg-canvas)",
                          border: "0.5px dashed var(--edge-hairline)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        <div className="flex items-center gap-1 text-[10px]" style={{ color: "var(--ink-muted)" }}>
                          <Clock size={9.5} />
                          <span className="truncate">{r.scheduleDisplay}</span>
                        </div>
                        <div className="truncate font-medium">{r.name}</div>
                      </div>
                    ))}
                    {dayPlans.length === 0 && dayRoutines.length === 0 ? (
                      <div
                        className="flex flex-1 items-center justify-center text-[11px]"
                        style={{ color: "var(--ink-muted)" }}
                      >
                        —
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* ================================================================== */}
      {/* RIGHT COLUMN: Selected Day Agenda & Routines (~44%)                */}
      {/* ================================================================== */}
      <aside
        className="flex min-w-0 flex-[44] flex-col overflow-hidden"
        style={{
          borderLeft: "0.5px solid var(--edge-hairline)",
          background: "color-mix(in srgb, var(--bg-subtle) 45%, var(--bg-canvas))",
        }}
      >
        {/* Day Header */}
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-6 py-4"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3
                className="truncate"
                style={{
                  fontSize: 16.5,
                  fontWeight: 600,
                  letterSpacing: "-0.02em",
                  color: "var(--ink-primary)",
                }}
              >
                {formatDayHeadline(selectedDate)}
              </h3>
              {selectedKey === todayKey ? (
                <span
                  className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                  style={{
                    background: "#18181B",
                    color: "#FFFFFF",
                  }}
                >
                  今天
                </span>
              ) : null}
            </div>
            <div className="tp-tabular mt-0.5 text-[12px]" style={{ color: "var(--ink-muted)" }}>
              {selectedDayPlans.length === 0 && activeRoutineCount === 0
                ? "这一天没有待办或定时安排"
                : `${selectedDayPlans.length} 项计划 · ${activeRoutineCount} 项定时例行`}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenNewPlan(selectedKey)}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-[12px] font-medium cursor-pointer transition-colors hover:opacity-90"
            style={{
              background: "var(--bg-elevated)",
              color: "var(--ink-primary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Plus size={13} />
            <span>添加</span>
          </button>
        </div>

        {/* Scrollable Agenda Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4" style={{ scrollbarGutter: "stable" }}>
          <div className="flex flex-col gap-5">
            {/* Inline Quick Add */}
            <div
              className="flex items-center gap-2 rounded-[12px] px-3 py-2"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Plus size={14} style={{ color: "var(--ink-muted)", flexShrink: 0 }} />
              <input
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmitQuickAdd();
                  }
                }}
                placeholder={`在 ${selectedDate.getMonth() + 1}月${selectedDate.getDate()}日 添加计划…`}
                className="min-w-0 flex-1 border-0 bg-transparent text-[13px] outline-none"
                style={{ color: "var(--ink-primary)" }}
              />
              {quickTitle.trim() ? (
                <button
                  type="button"
                  disabled={quickAdding}
                  onClick={() => void handleSubmitQuickAdd()}
                  className="inline-flex h-6 items-center rounded-full border-0 px-2.5 text-[11.5px] font-medium cursor-pointer"
                  style={{ background: "#18181B", color: "#FFFFFF" }}
                >
                  {quickAdding ? "…" : "添加"}
                </button>
              ) : null}
            </div>

            {/* ── Section 1: 当日计划 (Plans) ── */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between px-0.5">
                <span
                  className="text-[11.5px] font-medium tracking-wide"
                  style={{ color: "var(--ink-muted)" }}
                >
                  当日计划
                </span>
                <span className="tp-tabular text-[11px]" style={{ color: "var(--ink-muted)" }}>
                  {selectedDayPlans.length}
                </span>
              </div>

              {plansLoading && selectedDayPlans.length === 0 ? (
                <div
                  className="rounded-[12px] py-6 text-center text-[12px]"
                  style={{ color: "var(--ink-muted)" }}
                >
                  加载中…
                </div>
              ) : selectedDayPlans.length === 0 ? (
                <div
                  className="rounded-[12px] py-6 text-center text-[12.5px]"
                  style={{
                    color: "var(--ink-muted)",
                    border: "0.5px dashed var(--edge-hairline)",
                  }}
                >
                  暂无计划
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {selectedDayPlans.map((plan) => {
                    const done = plan.status === "done";
                    const linkedBot = plan.linkedBotId ? botMap.get(plan.linkedBotId) : undefined;
                    return (
                      <div
                        key={plan.id}
                        className="group flex items-start gap-3 rounded-[12px] px-3.5 py-3 transition-shadow"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <button
                          type="button"
                          aria-label={done ? "标记为未完成" : "标记为已完成"}
                          onClick={() => void onTogglePlan(plan)}
                          className="mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full cursor-pointer transition-colors"
                          style={{
                            border: done ? "none" : "1.5px solid var(--edge-strong)",
                            background: done ? "#18181B" : "transparent",
                            color: "#FFFFFF",
                          }}
                        >
                          {done ? <Check size={11} strokeWidth={2.6} /> : null}
                        </button>

                        <div className="min-w-0 flex-1">
                          <div
                            className="text-[13.5px] font-medium leading-snug"
                            style={{
                              color: done ? "var(--ink-muted)" : "var(--ink-primary)",
                              textDecoration: done ? "line-through" : "none",
                            }}
                          >
                            {plan.title}
                          </div>

                          {plan.note ? (
                            <div
                              className="mt-0.5 line-clamp-2 text-[12px]"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              {plan.note}
                            </div>
                          ) : null}

                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                            {plan.dueAt ? (
                              <span
                                className="tp-tabular inline-flex items-center gap-1"
                                style={{ color: "var(--ink-tertiary)" }}
                              >
                                <Clock size={10.5} />
                                {formatTimeHHMM(plan.dueAt)}
                              </span>
                            ) : null}

                            {plan.repeatRule && plan.repeatRule !== "none" ? (
                              <span
                                className="inline-flex items-center gap-1"
                                style={{ color: "var(--ink-muted)" }}
                              >
                                <Repeat size={10} />
                                {REPEAT_LABEL[plan.repeatRule]}
                              </span>
                            ) : null}

                            {plan.priority === "high" ? (
                              <span
                                className="rounded-full px-1.5 py-[1px] text-[10.5px] font-medium"
                                style={{
                                  background: "color-mix(in srgb, var(--ink-primary) 9%, transparent)",
                                  color: "var(--ink-primary)",
                                }}
                              >
                                高优先
                              </span>
                            ) : plan.priority === "low" ? (
                              <span
                                className="rounded-full px-1.5 py-[1px] text-[10.5px]"
                                style={{
                                  background: "var(--bg-subtle)",
                                  color: "var(--ink-muted)",
                                }}
                              >
                                低优先
                              </span>
                            ) : null}

                            {linkedBot ? (
                              <span
                                className="inline-flex items-center gap-1"
                                style={{ color: "var(--ink-tertiary)" }}
                              >
                                <BotAvatar bot={linkedBot} size={15} />
                                <span>{linkedBot.name}</span>
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                          <button
                            type="button"
                            title="编辑计划"
                            onClick={() => onEditPlan(plan)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            <Pencil size={12.5} />
                          </button>
                          <button
                            type="button"
                            title="删除计划"
                            onClick={() => void onDeletePlan(plan.id)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <Trash2 size={12.5} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* ── Section 2: 当日定时例行 (Active Routines) ── */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between px-0.5">
                <span
                  className="text-[11.5px] font-medium tracking-wide"
                  style={{ color: "var(--ink-muted)" }}
                >
                  当日定时例行
                </span>
                <div className="flex items-center gap-2">
                  <span className="tp-tabular text-[11px]" style={{ color: "var(--ink-muted)" }}>
                    {selectedDayRoutines.length}
                  </span>
                  {onOpenNewRoutine ? (
                    <button
                      type="button"
                      onClick={onOpenNewRoutine}
                      className="inline-flex items-center gap-0.5 border-0 bg-transparent text-[11.5px] cursor-pointer hover:opacity-80"
                      style={{ color: "var(--ink-secondary)" }}
                    >
                      <Plus size={11.5} />
                      <span>新建定时</span>
                    </button>
                  ) : null}
                </div>
              </div>

              {selectedDayRoutines.length === 0 ? (
                <div
                  className="rounded-[12px] py-6 text-center text-[12.5px]"
                  style={{
                    color: "var(--ink-muted)",
                    border: "0.5px dashed var(--edge-hairline)",
                  }}
                >
                  这一天没有定时例行任务
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {selectedDayRoutines.map((entry) => {
                    const isRunning = runningId === entry.id;
                    const bot = entry.botId ? botMap.get(entry.botId) : undefined;
                    return (
                      <div
                        key={`${entry.kind}-${entry.id}`}
                        className="group flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-3 transition-opacity"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          opacity: entry.enabled ? 1 : 0.55,
                        }}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className="h-[7px] w-[7px] shrink-0 rounded-full"
                            style={{
                              background: entry.enabled ? entry.dotColor : "#D4D4D8",
                            }}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="truncate text-[13.5px] font-medium"
                                style={{ color: "var(--ink-primary)" }}
                              >
                                {entry.name}
                              </span>
                              {entry.kind === "script" ? (
                                <span
                                  className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-[1px] text-[10px]"
                                  style={{
                                    background: "var(--bg-subtle)",
                                    color: "var(--ink-muted)",
                                  }}
                                >
                                  <Terminal size={9.5} />
                                  脚本
                                </span>
                              ) : null}
                            </div>
                            <div
                              className="mt-0.5 flex items-center gap-2 text-[11.5px]"
                              style={{ color: "var(--ink-muted)" }}
                            >
                              <span className="inline-flex items-center gap-1">
                                <Clock size={10.5} />
                                {entry.scheduleDisplay}
                              </span>
                              {bot ? (
                                <span className="inline-flex items-center gap-1">
                                  <BotAvatar bot={bot} size={14} />
                                  <span className="truncate">{bot.name}</span>
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {entry.kind === "routine" && entry.rawRoutine ? (
                            <button
                              type="button"
                              title="编辑定时例行"
                              onClick={() => onEditRoutine(entry.rawRoutine!)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-full border-0 bg-transparent opacity-0 cursor-pointer transition-opacity group-hover:opacity-100 hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                              style={{ color: "var(--ink-secondary)" }}
                            >
                              <Pencil size={12} />
                            </button>
                          ) : null}

                          <button
                            type="button"
                            disabled={isRunning}
                            title="立即运行"
                            onClick={() => {
                              if (entry.kind === "routine") {
                                void onRunRoutineNow(entry.id);
                              } else {
                                void onRunScriptNow(entry.id);
                              }
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-full border-0 px-2.5 text-[11.5px] font-medium cursor-pointer transition-colors hover:bg-black/[0.08] dark:hover:bg-white/[0.12] disabled:opacity-50"
                            style={{
                              background: "var(--bg-subtle)",
                              color: "var(--ink-primary)",
                            }}
                          >
                            {isRunning ? (
                              <Loader2 size={11} className="animate-spin" />
                            ) : (
                              <Play size={10.5} fill="currentColor" />
                            )}
                            <span>立即运行</span>
                          </button>

                          <Switch
                            checked={entry.enabled}
                            onChange={(next) => {
                              if (entry.kind === "routine") {
                                void onToggleRoutine(entry.id, next);
                              } else {
                                void onToggleScript(entry.id, next);
                              }
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* ── Section 3: Unscheduled Plans (when viewing Today & non-empty) ── */}
            {selectedKey === todayKey && unscheduledPlans.length > 0 ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-0.5">
                  <span
                    className="text-[11.5px] font-medium tracking-wide"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    待排期计划
                  </span>
                  <span className="tp-tabular text-[11px]" style={{ color: "var(--ink-muted)" }}>
                    {unscheduledPlans.length}
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {unscheduledPlans.map((plan) => (
                    <div
                      key={plan.id}
                      className="group flex items-center gap-3 rounded-[11px] px-3.5 py-2.5"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => void onTogglePlan(plan)}
                        className="inline-flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full cursor-pointer"
                        style={{
                          border: "1.5px solid var(--edge-strong)",
                          background: "transparent",
                        }}
                      />
                      <span
                        className="min-w-0 flex-1 truncate text-[13px]"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        {plan.title}
                      </span>
                      <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                        <button
                          type="button"
                          title="编辑计划"
                          onClick={() => onEditPlan(plan)}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                          style={{ color: "var(--ink-secondary)" }}
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          title="删除计划"
                          onClick={() => void onDeletePlan(plan.id)}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </aside>
    </div>
  );
}
