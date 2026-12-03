import type { Bot, Group, RoutineItem } from "@3pace/shared";
import { BotAvatar, Button, Switch, cn } from "@3pace/ui";
import { ChevronLeft, ChevronRight, Clock, Gauge, Play, Plus, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState } from "../../components/Page.tsx";
import { ModelFamilyIcon } from "../messages/ComposerControls.tsx";
import {
  CHANNEL_LABEL,
  ROUTINE_STATUS,
  WEEKDAY_LABELS,
  doesRoutineRunOnDate,
  fromDateKey,
  getMonthCalendarWeeks,
  getRoutineTimeLabel,
  startOfDay,
  timeAgo,
  toDateKey,
  type MonthCalendarWeek,
  type QuotaMilestone,
} from "./types.ts";

interface MonthRoutinesTabProps {
  routines: RoutineItem[];
  bots: Bot[];
  groups: Group[];
  nowMs: number;
  quotaMilestones: QuotaMilestone[];
  runningId: string | null;
  deletingRoutineId: string | null;
  onRunNow: (id: string) => Promise<void>;
  onToggleRoutine: (id: string, enabled: boolean) => Promise<void>;
  onDeleteRoutine: (id: string) => Promise<void>;
  onOpenCreate: () => void;
  onGoToMessages: () => void;
}

export function MonthRoutinesTab({
  routines,
  bots,
  groups,
  nowMs,
  quotaMilestones,
  runningId,
  deletingRoutineId,
  onRunNow,
  onToggleRoutine,
  onDeleteRoutine,
  onOpenCreate,
  onGoToMessages,
}: MonthRoutinesTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [monthCursor, setMonthCursor] = useState(() => ({
    year: today.getFullYear(),
    month: today.getMonth(),
  }));
  const [flippedDateKey, setFlippedDateKey] = useState<string | null>(todayKey);
  const [expandedWeekKey, setExpandedWeekKey] = useState<string | null>(null);

  const weeks = useMemo(
    () => getMonthCalendarWeeks(monthCursor.year, monthCursor.month),
    [monthCursor.year, monthCursor.month],
  );

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  const milestonesByDate = useMemo(() => {
    const map = new Map<string, QuotaMilestone[]>();
    for (const m of quotaMilestones) {
      const list = map.get(m.dateKey) ?? [];
      list.push(m);
      map.set(m.dateKey, list);
    }
    return map;
  }, [quotaMilestones]);

  // Precompute routines per visible dateKey in the month grid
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
    const dayMilestones = milestonesByDate.get(flippedDateKey) ?? [];
    const label =
      flippedDateKey === todayKey
        ? `今天 · ${d.getMonth() + 1}月${d.getDate()}日 周${wd}`
        : `${d.getMonth() + 1}月${d.getDate()}日 · 周${wd}`;
    return { date: d, label, routines: dayRoutines, milestones: dayMilestones };
  }, [flippedDateKey, routines, milestonesByDate, todayKey]);

  const getWeekSummary = (week: MonthCalendarWeek) => {
    const uniqueRoutines = new Map<string, { routine: RoutineItem; daysCount: number }>();
    const weekMilestones: Array<QuotaMilestone & { dayLabel: string }> = [];

    for (const d of week.days) {
      const key = toDateKey(d);
      const dayRts = routinesByDate.get(key) ?? [];
      for (const rt of dayRts) {
        if (!rt.enabled) continue;
        const existing = uniqueRoutines.get(rt.id);
        if (existing) existing.daysCount += 1;
        else uniqueRoutines.set(rt.id, { routine: rt, daysCount: 1 });
      }
      const dayMs = milestonesByDate.get(key) ?? [];
      for (const m of dayMs) {
        weekMilestones.push({
          ...m,
          dayLabel: `${d.getMonth() + 1}/${d.getDate()}`,
        });
      }
    }

    const first = week.days[0]!;
    const last = week.days[6]!;
    const rangeLabel = `${first.getMonth() + 1}/${first.getDate()} – ${last.getMonth() + 1}/${last.getDate()}`;
    return {
      rangeLabel,
      routines: Array.from(uniqueRoutines.values()),
      milestones: weekMilestones,
    };
  };

  const hasBots = bots.length > 0;
  const activeRoutineCount = useMemo(() => routines.filter((r) => r.enabled).length, [routines]);

  const goPrevMonth = () =>
    setMonthCursor((prev) =>
      prev.month === 0 ? { year: prev.year - 1, month: 11 } : { year: prev.year, month: prev.month - 1 },
    );

  const goNextMonth = () =>
    setMonthCursor((prev) =>
      prev.month === 11 ? { year: prev.year + 1, month: 0 } : { year: prev.year, month: prev.month + 1 },
    );

  const goToday = () => {
    setMonthCursor({ year: today.getFullYear(), month: today.getMonth() });
    setFlippedDateKey(todayKey);
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Month Calendar Card with Left Week Rail & 3D Flip Date Cells */}
      <section
        className="flex flex-col gap-3.5 rounded-[18px] p-4"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        {/* Month Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div
              className="inline-flex items-center rounded-full p-0.5"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <button
                type="button"
                aria-label="上个月"
                onClick={goPrevMonth}
                className="flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <ChevronLeft size={14} />
              </button>
              <span
                className="tp-tabular px-2.5"
                style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)", letterSpacing: "-0.01em" }}
              >
                {monthCursor.year}年{monthCursor.month + 1}月
              </span>
              <button
                type="button"
                aria-label="下个月"
                onClick={goNextMonth}
                className="flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <ChevronRight size={14} />
              </button>
            </div>

            <button
              type="button"
              onClick={goToday}
              className="rounded-full border-0 px-2.5 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 11.5,
                fontWeight: 500,
                color: "var(--ink-secondary)",
              }}
            >
              今天
            </button>
          </div>

          {/* Quiet Swiss Legend */}
          <div className="flex items-center gap-3" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--ink-primary)" }} />
              定时任务
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ border: "1.5px solid var(--ink-tertiary)", background: "transparent" }}
              />
              额度重置
            </span>
            <span style={{ opacity: 0.75 }}>点击日期翻转查看</span>
          </div>
        </div>

        {/* Weekday Column Labels */}
        <div className="grid grid-cols-[36px_repeat(7,minmax(0,1fr))] gap-1.5">
          <div
            className="flex items-center justify-center"
            style={{ fontSize: 10.5, color: "var(--ink-muted)", fontWeight: 500 }}
          >
            周
          </div>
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
            const weekHasActivity = week.days.some((d) => {
              const k = toDateKey(d);
              return (
                (routinesByDate.get(k)?.some((r) => r.enabled) ?? false) ||
                (milestonesByDate.get(k)?.length ?? 0) > 0
              );
            });
            const summary = isWeekExpanded ? getWeekSummary(week) : null;

            return (
              <div key={week.weekKey} className="flex flex-col gap-1.5">
                <div className="grid grid-cols-[36px_repeat(7,minmax(0,1fr))] gap-1.5">
                  {/* Left Week Rail Pill */}
                  <button
                    type="button"
                    title={`第 ${week.weekNumber} 周摘要`}
                    onClick={() => setExpandedWeekKey((prev) => (prev === week.weekKey ? null : week.weekKey))}
                    className="tp-tabular flex flex-col items-center justify-center gap-1 rounded-[12px] border-0 py-2 cursor-pointer transition-all duration-150"
                    style={{
                      background: isWeekExpanded ? "var(--accent)" : "var(--bg-subtle)",
                      color: isWeekExpanded ? "var(--accent-ink)" : "var(--ink-muted)",
                      fontSize: 10.5,
                      fontWeight: isWeekExpanded ? 500 : 400,
                    }}
                  >
                    <span>W{week.weekNumber}</span>
                    {weekHasActivity ? (
                      <span
                        className="h-1 w-1 rounded-full"
                        style={{
                          background: isWeekExpanded ? "var(--accent-ink)" : "var(--ink-tertiary)",
                          opacity: isWeekExpanded ? 0.85 : 0.7,
                        }}
                      />
                    ) : null}
                  </button>

                  {/* 7 Date Cells with 3D Flip */}
                  {week.days.map((day) => {
                    const key = toDateKey(day);
                    const inMonth = day.getMonth() === monthCursor.month;
                    const isToday = key === todayKey;
                    const isFlipped = flippedDateKey === key;
                    const dayRoutines = routinesByDate.get(key) ?? [];
                    const enabledRoutines = dayRoutines.filter((r) => r.enabled);
                    const dayMilestones = milestonesByDate.get(key) ?? [];

                    const tooltipLines: string[] = [];
                    if (enabledRoutines.length > 0) {
                      tooltipLines.push(enabledRoutines.map((r) => `${getRoutineTimeLabel(r)} ${r.name}`).join(" · "));
                    }
                    if (dayMilestones.length > 0) {
                      tooltipLines.push(
                        dayMilestones.map((m) => `额度重置 ${m.engineTag} ${m.timeLabel}`).join(" · "),
                      );
                    }

                    return (
                      <button
                        key={key}
                        type="button"
                        title={tooltipLines.join("\n") || undefined}
                        onClick={() => setFlippedDateKey((prev) => (prev === key ? null : key))}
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
                              opacity: inMonth ? 1 : 0.42,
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
                              {dayMilestones.length > 0 ? (
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ border: "1.5px solid var(--ink-tertiary)" }}
                                />
                              ) : null}
                            </div>

                            {/* Routine dots / micro-badges */}
                            <div className="flex items-center gap-1 overflow-hidden">
                              {enabledRoutines.slice(0, 3).map((rt) => (
                                <span
                                  key={rt.id}
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{ background: "var(--ink-primary)" }}
                                />
                              ))}
                              {enabledRoutines.length > 3 ? (
                                <span className="tp-tabular" style={{ fontSize: 9.5, color: "var(--ink-muted)" }}>
                                  +{enabledRoutines.length - 3}
                                </span>
                              ) : null}
                              {enabledRoutines.length === 0 && dayRoutines.length > 0 ? (
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{ background: "var(--edge-strong)" }}
                                />
                              ) : null}
                            </div>
                          </div>

                          {/* Back Face (3D Flipped Active State) */}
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
                              <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 500, lineHeight: 1 }}>
                                {day.getDate()}
                              </span>
                              {dayMilestones.length > 0 ? (
                                <Gauge size={10.5} strokeWidth={2} style={{ opacity: 0.85 }} />
                              ) : null}
                            </div>
                            <div className="truncate" style={{ fontSize: 10, opacity: 0.88, lineHeight: 1.2 }}>
                              {enabledRoutines.length > 0
                                ? `${enabledRoutines.length} 项任务`
                                : dayMilestones.length > 0
                                  ? "额度重置"
                                  : "暂无排期"}
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Expandable Week Rail Summary Drawer */}
                {isWeekExpanded && summary ? (
                  <div
                    className="tp-rise ml-[42px] flex flex-col gap-2 rounded-[13px] px-3.5 py-2.5"
                    style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                        第 {week.weekNumber} 周概览 · {summary.rangeLabel}
                      </span>
                      <button
                        type="button"
                        aria-label="关闭周摘要"
                        onClick={() => setExpandedWeekKey(null)}
                        className="flex h-5 w-5 items-center justify-center rounded-[6px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                        style={{ color: "var(--ink-muted)" }}
                      >
                        <X size={12} />
                      </button>
                    </div>

                    {summary.routines.length === 0 && summary.milestones.length === 0 ? (
                      <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>本周暂无已启用的定时任务或额度重置</span>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {summary.routines.map(({ routine, daysCount }) => {
                          const bot = botMap.get(routine.botId);
                          return (
                            <span
                              key={routine.id}
                              className="inline-flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1"
                              style={{
                                background: "var(--bg-card)",
                                border: "0.5px solid var(--edge-hairline)",
                                fontSize: 11.5,
                                color: "var(--ink-secondary)",
                              }}
                            >
                              <BotAvatar bot={bot ?? { id: routine.botId, name: "Bot" }} size={15} />
                              <span style={{ color: "var(--ink-primary)", fontWeight: 500 }}>{routine.name}</span>
                              <span className="tp-tabular" style={{ color: "var(--ink-muted)" }}>
                                {daysCount}天 · {getRoutineTimeLabel(routine)}
                              </span>
                            </span>
                          );
                        })}

                        {summary.milestones.map((m) => (
                          <span
                            key={`${m.id}-${m.dayLabel}`}
                            className="tp-tabular inline-flex items-center gap-1 rounded-full px-2.5 py-0.5"
                            style={{
                              background: "var(--bg-subtle)",
                              fontSize: 11.5,
                              color: "var(--ink-secondary)",
                            }}
                          >
                            <Gauge size={11} style={{ color: "var(--ink-muted)" }} />
                            额度重置 · {m.engineTag} {m.dayLabel} {m.timeLabel}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {/* Flip-Open Day Detail Card */}
        {flippedDayInfo ? (
          <div
            className="tp-rise mt-1 flex flex-col gap-2.5 rounded-[14px] p-3.5"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="tp-tabular" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                  {flippedDayInfo.label}
                </span>
                <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                  {flippedDayInfo.routines.length} 项定时任务
                  {flippedDayInfo.milestones.length > 0 ? ` · ${flippedDayInfo.milestones.length} 次额度重置` : ""}
                </span>
              </div>
              <button
                type="button"
                aria-label="收起当日详情"
                onClick={() => setFlippedDateKey(null)}
                className="flex h-6 w-6 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={13} />
              </button>
            </div>

            {flippedDayInfo.routines.length === 0 && flippedDayInfo.milestones.length === 0 ? (
              <div className="py-2 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                这一天没有排期的定时任务或额度重置
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {flippedDayInfo.routines.map((rt) => {
                  const bot = botMap.get(rt.botId);
                  const status = rt.lastStatus ? ROUTINE_STATUS[rt.lastStatus] : null;
                  return (
                    <div
                      key={rt.id}
                      className="flex items-center justify-between gap-3 rounded-[12px] px-3 py-2"
                      style={{
                        background: "var(--bg-card)",
                        border: "0.5px solid var(--edge-hairline)",
                        opacity: rt.enabled ? 1 : 0.58,
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="tp-tabular shrink-0 rounded-[7px] px-2 py-0.5"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                            fontSize: 11.5,
                            fontWeight: 500,
                            color: "var(--ink-primary)",
                          }}
                        >
                          {getRoutineTimeLabel(rt)}
                        </span>
                        <BotAvatar bot={bot ?? { id: rt.botId, name: "Bot" }} size={22} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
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
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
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
                      </div>
                    </div>
                  );
                })}

                {flippedDayInfo.milestones.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-3 rounded-[12px] px-3 py-2"
                    style={{ background: "var(--bg-subtle)" }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Gauge size={13} strokeWidth={1.7} style={{ color: "var(--ink-muted)" }} />
                      <ModelFamilyIcon family={m.family} size={12.5} />
                      <span className="truncate" style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                        <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>额度重置</span>
                        {" · "}
                        {m.engineTag} {m.windowLabel}
                      </span>
                    </div>
                    <span
                      className="tp-tabular shrink-0 rounded-full px-2 py-0.5"
                      style={{
                        background: "var(--bg-elevated)",
                        fontSize: 11.5,
                        fontWeight: 500,
                        color: "var(--ink-primary)",
                      }}
                    >
                      {m.timeLabel}
                    </span>
                  </div>
                ))}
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
            <span className="tp-tabular" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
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
                    "tp-rise flex items-start gap-3.5 rounded-[16px] px-4 py-3.5 transition-all",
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
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {rt.scheduleLabel}
                      </span>
                      <span
                        className="font-mono-code rounded-[6px] px-1.5 py-0.5"
                        style={{ fontSize: 11, background: "var(--bg-subtle)", color: "var(--ink-muted)" }}
                      >
                        {rt.cronExpr}
                      </span>
                    </div>

                    <div className="mt-1" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                      {bot?.name ?? "Bot"} 执行 · {group ? `发到「${group.name}」` : CHANNEL_LABEL[rt.channel]}
                    </div>

                    <p
                      className="mt-2 line-clamp-2"
                      style={{ fontSize: 13, lineHeight: 1.55, color: "var(--ink-secondary)" }}
                    >
                      {rt.prompt}
                    </p>

                    {status ? (
                      <div
                        className="mt-2 flex items-center gap-1.5"
                        style={{ fontSize: 12, color: "var(--ink-tertiary)" }}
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

                  <div className="flex shrink-0 items-center gap-2 pt-0.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={runningId === rt.id}
                      onClick={() => void onRunNow(rt.id)}
                    >
                      <Play size={12} /> {runningId === rt.id ? "运行中" : "立即运行"}
                    </Button>
                    <Switch checked={rt.enabled} onChange={(next) => void onToggleRoutine(rt.id, next)} />
                    <button
                      type="button"
                      aria-label={`删除定时任务「${rt.name}」`}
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
