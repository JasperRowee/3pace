import type { Bot, Group, RoutineItem } from "@3pace/shared";
import { BotAvatar, Button, Switch, cn } from "@3pace/ui";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  PauseCircle,
  Pencil,
  Play,
  PlayCircle,
  Plus,
  Trash2,
  X,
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

interface MonthRoutinesTabProps {
  routines: RoutineItem[];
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
  onGoToMessages: () => void;
  onOpenBillingTab: () => void;
}

export function MonthRoutinesTab({
  routines,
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
  onGoToMessages,
  onOpenBillingTab,
}: MonthRoutinesTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [monthCursor, setMonthCursor] = useState(() => ({
    year: today.getFullYear(),
    month: today.getMonth(),
  }));
  const [flippedDateKey, setFlippedDateKey] = useState<string | null>(null);
  const [expandedWeekKey, setExpandedWeekKey] = useState<string | null>(null);
  const [batchUpdatingWeek, setBatchUpdatingWeek] = useState(false);

  // Inline quick time edit state for the flipped day panel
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

  const flippedDayInfo = useMemo(() => {
    if (!flippedDateKey) return null;
    const d = fromDateKey(flippedDateKey);
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    const dayRoutines = routines.filter((rt) => doesRoutineRunOnDate(rt, d));
    const dayBilling = billingEventsByDate.get(flippedDateKey) ?? [];
    const label =
      flippedDateKey === todayKey
        ? `今天 · ${d.getMonth() + 1}月${d.getDate()}日 周${wd}`
        : `${d.getMonth() + 1}月${d.getDate()}日 · 周${wd}`;
    return { date: d, label, routines: dayRoutines, billingEvents: dayBilling };
  }, [flippedDateKey, routines, billingEventsByDate, todayKey]);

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

  const goPrevMonth = () => {
    setExpandedWeekKey(null);
    setMonthCursor((prev) =>
      prev.month === 0 ? { year: prev.year - 1, month: 11 } : { year: prev.year, month: prev.month - 1 },
    );
  };

  const goNextMonth = () => {
    setExpandedWeekKey(null);
    setMonthCursor((prev) =>
      prev.month === 11 ? { year: prev.year + 1, month: 0 } : { year: prev.year, month: prev.month + 1 },
    );
  };

  const goCurrentMonth = () => {
    setExpandedWeekKey(null);
    setMonthCursor({ year: today.getFullYear(), month: today.getMonth() });
    setFlippedDateKey(todayKey);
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
    <div className="flex flex-col gap-6">
      {/* Swiss Monochrome Month Calendar with 180° Flip & Renewal/Reset Markers */}
      <section
        className="flex flex-col gap-3.5 rounded-[18px] px-5 py-4"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        {/* Centered Month Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="w-[84px]" aria-hidden="true" />

          <div className="flex items-center justify-center gap-2.5">
            <button
              type="button"
              aria-label="上个月"
              onClick={goPrevMonth}
              className="flex h-7 w-7 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-secondary)" }}
            >
              <ChevronLeft size={15} strokeWidth={1.7} />
            </button>

            <button
              type="button"
              title="点击回到本月"
              onClick={goCurrentMonth}
              className="tp-tabular rounded-full border-0 bg-transparent px-3 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                fontSize: 14.5,
                fontWeight: 500,
                color: "var(--ink-primary)",
                letterSpacing: "-0.01em",
              }}
            >
              {monthCursor.year}年{monthCursor.month + 1}月
            </button>

            <button
              type="button"
              aria-label="下个月"
              onClick={goNextMonth}
              className="flex h-7 w-7 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-secondary)" }}
            >
              <ChevronRight size={15} strokeWidth={1.7} />
            </button>
          </div>

          <div className="flex w-[84px] items-center justify-end gap-2">
            <span
              className="inline-flex items-center gap-1"
              title="右上角空心环标记表示该日有订阅续费或额度重置"
              style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}
            >
              <span
                className="h-[6px] w-[6px] rounded-full"
                style={{ border: "1.3px solid var(--ink-tertiary)" }}
              />
              续费/重置
            </span>
          </div>
        </div>

        {/* Weekday Column Labels */}
        <div className="grid grid-cols-[16px_repeat(7,minmax(0,1fr))] gap-1.5">
          <div aria-hidden="true" />
          {WEEKDAY_LABELS.map((wd) => (
            <div
              key={wd}
              className="flex items-center justify-center py-0.5"
              style={{ fontSize: 11.5, color: "var(--ink-muted)", fontWeight: 400 }}
            >
              {wd}
            </div>
          ))}
        </div>

        {/* Week Rows */}
        <div className="flex flex-col gap-1.5">
          {weeks.map((week) => {
            const isWeekExpanded = expandedWeekKey === week.weekKey;
            const weekHasEnabled = week.days.some(
              (d) => routinesByDate.get(toDateKey(d))?.some((r) => r.enabled) ?? false,
            );
            const weekHasAny = week.days.some((d) => (routinesByDate.get(toDateKey(d))?.length ?? 0) > 0);
            const summary = isWeekExpanded ? getWeekSummary(week) : null;

            return (
              <div key={week.weekKey} className="flex flex-col gap-1.5">
                <div className="grid grid-cols-[16px_repeat(7,minmax(0,1fr))] gap-1.5">
                  {/* Slim Vertical Left Week Rail Pill */}
                  <button
                    type="button"
                    aria-label="管理本周定时任务"
                    title="点击管理本周定时任务"
                    onClick={() => setExpandedWeekKey((prev) => (prev === week.weekKey ? null : week.weekKey))}
                    className="group flex h-[64px] w-full items-center justify-center border-0 bg-transparent p-0 cursor-pointer outline-none"
                  >
                    <span
                      className={cn(
                        "block rounded-full transition-all duration-150",
                        isWeekExpanded ? "h-10 w-[5px]" : "h-7 w-[4px] group-hover:h-9 group-hover:w-[5px]",
                      )}
                      style={{
                        background: isWeekExpanded
                          ? "var(--accent)"
                          : weekHasEnabled
                            ? "var(--ink-muted)"
                            : weekHasAny
                              ? "var(--edge-strong)"
                              : "var(--edge-hairline)",
                        opacity: isWeekExpanded ? 1 : weekHasEnabled ? 0.52 : 0.7,
                      }}
                    />
                  </button>

                  {/* 7 Date Cells with Restrained Monochrome Dots, Billing Ring & 180° 3D Flip */}
                  {week.days.map((day) => {
                    const key = toDateKey(day);
                    const inMonth = day.getMonth() === monthCursor.month;
                    const isToday = key === todayKey;
                    const isFlipped = flippedDateKey === key;
                    const dayRoutines = routinesByDate.get(key) ?? [];
                    const dayBilling = billingEventsByDate.get(key) ?? [];
                    const enabledRoutines = dayRoutines.filter((r) => r.enabled);
                    const disabledRoutines = dayRoutines.filter((r) => !r.enabled);
                    const orderedForDots = [...enabledRoutines, ...disabledRoutines];
                    const hasRenewal = dayBilling.some((ev) => ev.kind === "renewal");
                    const hasReset = dayBilling.some((ev) => ev.kind === "quota_reset");

                    const tooltipLines: string[] = [];
                    for (const r of dayRoutines) {
                      tooltipLines.push(`${getRoutineTimeLabel(r)} ${r.name}${r.enabled ? "" : "（已停用）"}`);
                    }
                    for (const ev of dayBilling) {
                      tooltipLines.push(ev.amountLabel ? `${ev.title} (${ev.amountLabel})` : ev.title);
                    }

                    return (
                      <button
                        key={key}
                        type="button"
                        title={tooltipLines.length > 0 ? tooltipLines.join("\n") : undefined}
                        onClick={() => {
                          setEditingTimeRoutineId(null);
                          setFlippedDateKey((prev) => (prev === key ? null : key));
                        }}
                        className="relative h-[64px] w-full border-0 bg-transparent p-0 text-left cursor-pointer outline-none"
                        style={{ perspective: "800px" }}
                      >
                        <div
                          className="relative h-full w-full"
                          style={{
                            transformStyle: "preserve-3d",
                            transition: "transform 380ms cubic-bezier(0.22, 1, 0.36, 1)",
                            transform: isFlipped ? "rotateY(180deg)" : "rotateY(0deg)",
                          }}
                        >
                          {/* Front Face */}
                          <div
                            className="absolute inset-0 flex flex-col justify-between rounded-[12px] p-2 transition-colors hover:border-[var(--edge-strong)]"
                            style={{
                              backfaceVisibility: "hidden",
                              WebkitBackfaceVisibility: "hidden",
                              background: isToday ? "var(--bg-elevated)" : "var(--bg-canvas)",
                              border: isToday
                                ? "1px solid var(--ink-primary)"
                                : "0.5px solid var(--edge-hairline)",
                              opacity: inMonth ? 1 : 0.36,
                            }}
                          >
                            <div className="flex items-center justify-between">
                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: isToday ? 500 : 400,
                                  color: isToday ? "var(--ink-primary)" : "var(--ink-secondary)",
                                  lineHeight: 1,
                                }}
                              >
                                {day.getDate()}
                              </span>

                              {/* Subtle monochrome ring for Subscription Renewal / Quota Reset */}
                              {hasRenewal || hasReset ? (
                                <span
                                  className="flex h-[7px] w-[7px] shrink-0 items-center justify-center rounded-full"
                                  style={{
                                    border: hasRenewal
                                      ? "1.4px solid var(--ink-primary)"
                                      : "1.2px solid var(--ink-tertiary)",
                                  }}
                                >
                                  {hasRenewal ? (
                                    <span
                                      className="h-[2.5px] w-[2.5px] rounded-full"
                                      style={{ background: "var(--ink-primary)" }}
                                    />
                                  ) : null}
                                </span>
                              ) : null}
                            </div>

                            {/* Restrained monochrome routine dots */}
                            <div className="flex items-center gap-1 overflow-hidden">
                              {orderedForDots.slice(0, 4).map((rt) => {
                                const tone = routineToneMap.get(rt.id) ?? ROUTINE_DOT_TONES[0];
                                return (
                                  <span
                                    key={rt.id}
                                    className="h-[5px] w-[5px] shrink-0 rounded-full"
                                    style={{
                                      background: tone,
                                      opacity: rt.enabled ? 0.85 : 0.25,
                                    }}
                                  />
                                );
                              })}
                              {orderedForDots.length > 4 ? (
                                <span
                                  className="tp-tabular"
                                  style={{ fontSize: 9.5, fontWeight: 400, color: "var(--ink-muted)" }}
                                >
                                  +{orderedForDots.length - 4}
                                </span>
                              ) : null}
                            </div>
                          </div>

                          {/* Back Face (180° 3D Flipped Active State) */}
                          <div
                            className="absolute inset-0 flex flex-col justify-between rounded-[12px] p-2"
                            style={{
                              backfaceVisibility: "hidden",
                              WebkitBackfaceVisibility: "hidden",
                              transform: "rotateY(180deg)",
                              background: "var(--accent)",
                              color: "var(--accent-ink)",
                              border: "0.5px solid var(--accent)",
                            }}
                          >
                            <div className="flex items-center justify-between">
                              <span
                                className="tp-tabular"
                                style={{ fontSize: 12.5, fontWeight: 500, lineHeight: 1 }}
                              >
                                {day.getDate()}
                              </span>
                              {hasRenewal || hasReset ? (
                                <span
                                  className="h-[6px] w-[6px] rounded-full"
                                  style={{ border: "1.3px solid var(--accent-ink)", opacity: 0.9 }}
                                />
                              ) : null}
                            </div>
                            <div
                              className="truncate"
                              style={{ fontSize: 10, fontWeight: 400, opacity: 0.88, lineHeight: 1.25 }}
                            >
                              {enabledRoutines.length > 0
                                ? `${enabledRoutines.length} 项运行`
                                : dayBilling.length > 0
                                  ? `${dayBilling.length} 项节点`
                                  : dayRoutines.length > 0
                                    ? `${dayRoutines.length} 项停用`
                                    : "暂无排期"}
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Expandable Week Management Panel */}
                {isWeekExpanded && summary ? (
                  <div
                    className="tp-rise ml-[22px] flex flex-col gap-2.5 rounded-[14px] p-3.5"
                    style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="tp-tabular"
                          style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                        >
                          {summary.rangeLabel}
                        </span>
                        <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                          本周 {summary.routines.length} 项定时任务
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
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
                          aria-label="关闭本周管理面板"
                          onClick={() => setExpandedWeekKey(null)}
                          className="flex h-6 w-6 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-muted)" }}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>

                    {summary.routines.length === 0 ? (
                      <div className="py-1.5 text-center" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                        本周没有排期的定时任务
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {summary.routines.map(({ routine, daysCount }) => {
                          const bot = botMap.get(routine.botId);
                          return (
                            <div
                              key={routine.id}
                              className="flex items-center justify-between gap-2.5 rounded-[11px] px-3 py-2"
                              style={{
                                background: "var(--bg-card)",
                                border: "0.5px solid var(--edge-hairline)",
                                opacity: routine.enabled ? 1 : 0.58,
                              }}
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <BotAvatar bot={bot ?? { id: routine.botId, name: "Bot" }} size={18} />
                                <span
                                  className="truncate"
                                  style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                                >
                                  {routine.name}
                                </span>
                                <span
                                  className="tp-tabular shrink-0"
                                  style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                                >
                                  {daysCount}天 · {getRoutineTimeLabel(routine)}
                                </span>
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  aria-label={`编辑「${routine.name}」`}
                                  title="编辑定时任务"
                                  onClick={() => onEditRoutine(routine)}
                                  className="flex h-6 w-6 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{ color: "var(--ink-tertiary)" }}
                                >
                                  <Pencil size={12} />
                                </button>
                                <Switch
                                  checked={routine.enabled}
                                  onChange={(next) => void onToggleRoutine(routine.id, next)}
                                />
                                <button
                                  type="button"
                                  aria-label={`删除「${routine.name}」`}
                                  title="删除定时任务"
                                  disabled={deletingRoutineId === routine.id}
                                  onClick={() => void onDeleteRoutine(routine.id)}
                                  className="flex h-6 w-6 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{ color: "var(--ink-tertiary)" }}
                                >
                                  <Trash2 size={12} />
                                </button>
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

        {/* Flipped Day Detail Panel (Routines + Subscription Renewals / Quota Resets) */}
        {flippedDayInfo ? (
          <div
            className="tp-rise mt-1 flex flex-col gap-3 rounded-[14px] p-4"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="tp-tabular" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                  {flippedDayInfo.label}
                </span>
                <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                  {flippedDayInfo.routines.length} 项定时任务
                  {flippedDayInfo.billingEvents.length > 0
                    ? ` · ${flippedDayInfo.billingEvents.length} 项订阅/重置`
                    : ""}
                </span>
              </div>
              <button
                type="button"
                aria-label="收起当日详情"
                onClick={() => {
                  setEditingTimeRoutineId(null);
                  setFlippedDateKey(null);
                }}
                className="flex h-6 w-6 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={13} />
              </button>
            </div>

            {/* Subscription Renewals & Quota Resets on this day */}
            {flippedDayInfo.billingEvents.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                    订阅续费与额度重置
                  </span>
                  <button
                    type="button"
                    onClick={onOpenBillingTab}
                    className="inline-flex items-center gap-0.5 border-0 bg-transparent p-0 cursor-pointer hover:underline"
                    style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-tertiary)" }}
                  >
                    管理订阅
                    <ArrowUpRight size={11} />
                  </button>
                </div>
                {flippedDayInfo.billingEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex items-center justify-between gap-3 rounded-[11px] px-3 py-2"
                    style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BrandLogo slug={ev.brandSlug} name={ev.engineTag} />
                      <div className="min-w-0">
                        <div className="truncate" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                          {ev.title}
                        </div>
                        <div className="tp-tabular truncate" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                          {ev.subtitle}
                        </div>
                      </div>
                    </div>
                    {ev.amountLabel ? (
                      <span className="tp-tabular shrink-0" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                        {ev.amountLabel}
                      </span>
                    ) : ev.timeLabel ? (
                      <span
                        className="tp-tabular shrink-0 rounded-full px-2 py-0.5"
                        style={{ background: "var(--bg-subtle)", fontSize: 11, color: "var(--ink-secondary)" }}
                      >
                        {ev.timeLabel}
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {/* Scheduled Routines on this day */}
            {flippedDayInfo.routines.length === 0 ? (
              flippedDayInfo.billingEvents.length === 0 ? (
                <div className="py-2 text-center" style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                  这一天没有排期的定时任务或订阅节点
                </div>
              ) : null
            ) : (
              <div className="flex flex-col gap-2">
                {flippedDayInfo.routines.map((rt) => {
                  const bot = botMap.get(rt.botId);
                  const status = rt.lastStatus ? ROUTINE_STATUS[rt.lastStatus] : null;
                  const isEditingTime = editingTimeRoutineId === rt.id;

                  return (
                    <div
                      key={rt.id}
                      className="flex flex-col gap-2 rounded-[12px] px-3 py-2.5"
                      style={{
                        background: "var(--bg-card)",
                        border: "0.5px solid var(--edge-hairline)",
                        opacity: rt.enabled ? 1 : 0.6,
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <button
                            type="button"
                            title="点击修改执行时间"
                            onClick={() => startInlineTimeEdit(rt)}
                            className="tp-tabular shrink-0 rounded-[7px] px-2 py-0.5 cursor-pointer transition-colors hover:border-[var(--edge-strong)]"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                              fontSize: 11.5,
                              fontWeight: 500,
                              color: "var(--ink-primary)",
                            }}
                          >
                            {getRoutineTimeLabel(rt)}
                          </button>
                          <BotAvatar bot={bot ?? { id: rt.botId, name: "Bot" }} size={20} />
                          <span
                            className="truncate"
                            style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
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

                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() =>
                              isEditingTime ? setEditingTimeRoutineId(null) : startInlineTimeEdit(rt)
                            }
                          >
                            <Clock size={11} />
                            修改时间
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={runningId === rt.id}
                            onClick={() => void onRunNow(rt.id)}
                          >
                            <Play size={11} />
                            {runningId === rt.id ? "运行中" : "立即运行"}
                          </Button>
                          <Switch checked={rt.enabled} onChange={(next) => void onToggleRoutine(rt.id, next)} />
                          <button
                            type="button"
                            aria-label={`删除定时任务「${rt.name}」`}
                            title="删除"
                            disabled={deletingRoutineId === rt.id}
                            onClick={() => void onDeleteRoutine(rt.id)}
                            className="flex h-6 w-6 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            <Trash2 size={12.5} />
                          </button>
                        </div>
                      </div>

                      {/* Inline Quick Time Editor */}
                      {isEditingTime ? (
                        <div
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] px-2.5 py-2"
                          style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                        >
                          <div className="flex items-center gap-2">
                            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}>
                              执行时间
                            </span>
                            <input
                              type="time"
                              value={editingTimeValue}
                              onChange={(e) => setEditingTimeValue(e.target.value)}
                              className="tp-tabular rounded-[7px] px-2 py-1 outline-none"
                              style={{
                                background: "var(--bg-elevated)",
                                border: "0.5px solid var(--edge-strong)",
                                fontSize: 12.5,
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
                              className="border-0 bg-transparent px-1 py-0.5 cursor-pointer hover:underline"
                              style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                            >
                              编辑完整周期
                            </button>
                          </div>

                          <div className="flex items-center gap-1.5">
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
                              {savingTime ? "保存中…" : "保存"}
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
        ) : null}
      </section>

      {/* Below Month Calendar: All Scheduled Routines */}
      <section className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>全部定时任务</span>
            <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
              {activeRoutineCount} 启用 / 共 {routines.length}
            </span>
          </div>
        </div>

        {routines.length === 0 ? (
          <EmptyState
            icon={<Clock size={22} strokeWidth={1.6} />}
            title="还没有定时任务"
            body={
              hasBots
                ? "比如每个工作日早上九点，让助理把昨天的消息整理成一份日报发给你。"
                : "定时任务要交给一个 Bot 去做，先去新建一个 Bot。"
            }
            action={
              hasBots ? (
                <Button variant="primary" onClick={onOpenCreate}>
                  <Plus size={14} /> 新建定时任务
                </Button>
              ) : (
                <Button variant="secondary" onClick={onGoToMessages}>
                  回到消息
                </Button>
              )
            }
          />
        ) : (
          <div className="flex flex-col gap-2">
            {routines.map((rt) => {
              const bot = botMap.get(rt.botId);
              const group = rt.targetGroupId ? groupMap.get(rt.targetGroupId) : undefined;
              const status = rt.lastStatus ? ROUTINE_STATUS[rt.lastStatus] : null;

              return (
                <article
                  key={rt.id}
                  className={cn(
                    "tp-rise group flex items-start gap-3.5 rounded-[16px] px-4 py-3.5 transition-all",
                    "hover:border-[var(--edge-strong)]",
                  )}
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                    opacity: rt.enabled ? 1 : 0.6,
                  }}
                >
                  <BotAvatar bot={bot ?? { id: rt.botId, name: "Bot" }} size={34} />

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
                        className="tp-tabular rounded-full px-2 py-0.5"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 11.5,
                          fontWeight: 400,
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {rt.scheduleLabel}
                      </span>
                    </div>

                    <div className="mt-1" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                      {bot?.name ?? "Bot"} · {group ? `发到「${group.name}」` : CHANNEL_LABEL[rt.channel]}
                    </div>

                    {rt.prompt ? (
                      <p
                        className="mt-1.5 line-clamp-2"
                        style={{ fontSize: 12.5, fontWeight: 400, lineHeight: 1.55, color: "var(--ink-secondary)" }}
                      >
                        {rt.prompt}
                      </p>
                    ) : null}

                    {status ? (
                      <div
                        className="mt-2 flex items-center gap-1.5"
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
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
                      className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer opacity-70 transition-opacity hover:bg-[var(--bg-hover)] hover:opacity-100"
                      style={{ color: "var(--ink-secondary)" }}
                    >
                      <Play size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label={`编辑定时任务「${rt.name}」`}
                      title="编辑"
                      onClick={() => onEditRoutine(rt)}
                      className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer opacity-70 transition-opacity hover:bg-[var(--bg-hover)] hover:opacity-100"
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
                      className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer opacity-60 transition-opacity hover:bg-[var(--bg-hover)] hover:opacity-100"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      <Trash2 size={13.5} />
                    </button>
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
