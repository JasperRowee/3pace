import React, { useMemo, useState } from "react";
import type { Bot, RoutineItem } from "@3pace/shared";
import { BotAvatar, Switch } from "@3pace/ui";
import { CalendarClock, ChevronLeft, ChevronRight, Gauge, Play, X } from "lucide-react";
import { formatShortTime } from "../../format.ts";
import {
  ROUTINE_STATUS,
  WEEKDAY_LABELS,
  doesRoutineRunOnDate,
  fromDateKey,
  getMonthCalendarWeeks,
  getRoutineTimeLabel,
  startOfDay,
  toDateKey,
  type MonthCalendarWeek,
  type QuotaMilestone,
} from "./types.ts";

interface MobileMonthRoutinesTabProps {
  routines: RoutineItem[];
  bots: Bot[];
  nowMs: number;
  quotaMilestones: QuotaMilestone[];
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  runningRoutineId: string | null;
  onRunRoutine: (routineId: string) => Promise<void>;
  onToggleRoutine: (routineId: string, enabled: boolean) => void;
}

export function MobileMonthRoutinesTab({
  routines,
  bots,
  nowMs,
  quotaMilestones,
  routineEnabledOverrides,
  routineLastRunOverrides,
  runningRoutineId,
  onRunRoutine,
  onToggleRoutine,
}: MobileMonthRoutinesTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [monthCursor, setMonthCursor] = useState(() => ({
    year: today.getFullYear(),
    month: today.getMonth(),
  }));
  const [flippedDateKey, setFlippedDateKey] = useState<string | null>(todayKey);
  const [expandedWeekKey, setExpandedWeekKey] = useState<string | null>(null);

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);

  const resolvedRoutines = useMemo(
    () =>
      routines.map((rt) => ({
        ...rt,
        enabled: routineEnabledOverrides[rt.id] ?? rt.enabled,
        lastRunAt: routineLastRunOverrides[rt.id] ?? rt.lastRunAt,
      })),
    [routines, routineEnabledOverrides, routineLastRunOverrides],
  );

  const weeks = useMemo(
    () => getMonthCalendarWeeks(monthCursor.year, monthCursor.month),
    [monthCursor.year, monthCursor.month],
  );

  const milestonesByDate = useMemo(() => {
    const map = new Map<string, QuotaMilestone[]>();
    for (const m of quotaMilestones) {
      const list = map.get(m.dateKey) ?? [];
      list.push(m);
      map.set(m.dateKey, list);
    }
    return map;
  }, [quotaMilestones]);

  const routinesByDate = useMemo(() => {
    const map = new Map<string, RoutineItem[]>();
    for (const week of weeks) {
      for (const day of week.days) {
        const key = toDateKey(day);
        const matching = resolvedRoutines.filter((rt) => doesRoutineRunOnDate(rt, day));
        if (matching.length > 0) {
          map.set(key, matching);
        }
      }
    }
    return map;
  }, [weeks, resolvedRoutines]);

  const flippedDayInfo = useMemo(() => {
    if (!flippedDateKey) return null;
    const d = fromDateKey(flippedDateKey);
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    const dayRoutines = resolvedRoutines.filter((rt) => doesRoutineRunOnDate(rt, d));
    const dayMilestones = milestonesByDate.get(flippedDateKey) ?? [];
    const label =
      flippedDateKey === todayKey
        ? `今天 · ${d.getMonth() + 1}月${d.getDate()}日 周${wd}`
        : `${d.getMonth() + 1}月${d.getDate()}日 · 周${wd}`;
    return { date: d, label, routines: dayRoutines, milestones: dayMilestones };
  }, [flippedDateKey, resolvedRoutines, milestonesByDate, todayKey]);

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

  const activeRoutineCount = useMemo(() => resolvedRoutines.filter((r) => r.enabled).length, [resolvedRoutines]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Month Calendar Card with Left Week Rail & 3D Flip Cells */}
      <section
        style={{
          padding: "12px 11px 12px",
          borderRadius: 18,
          background: "var(--m-card-soft)",
          border: "0.5px solid var(--m-border)",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        {/* Month Header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                borderRadius: 999,
                background: "var(--m-surface)",
                border: "0.5px solid var(--m-border)",
                padding: 2,
              }}
            >
              <button
                type="button"
                aria-label="上个月"
                onClick={goPrevMonth}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-2)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <ChevronLeft size={14} />
              </button>
              <span
                className="tp-tabular"
                style={{
                  padding: "0 8px",
                  fontSize: 13,
                  fontWeight: 600,
                  color: "var(--m-ink)",
                  letterSpacing: "-0.01em",
                }}
              >
                {monthCursor.year}年{monthCursor.month + 1}月
              </span>
              <button
                type="button"
                aria-label="下个月"
                onClick={goNextMonth}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-2)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <ChevronRight size={14} />
              </button>
            </div>

            <button
              type="button"
              onClick={goToday}
              style={{
                height: 28,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
                fontSize: 11.5,
                fontWeight: 550,
                cursor: "pointer",
              }}
            >
              今天
            </button>
          </div>

          {/* Quiet Swiss Legend */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 10.5, color: "var(--m-ink-3)" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 3.5 }}>
              <span
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: 999,
                  background: "var(--m-ink)",
                }}
              />
              任务
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 3.5 }}>
              <span
                style={{
                  width: 5.5,
                  height: 5.5,
                  borderRadius: 999,
                  border: "1.25px solid var(--m-ink-2)",
                  boxSizing: "border-box",
                }}
              />
              额度
            </span>
          </div>
        </div>

        {/* Weekday Column Labels */}
        <div style={{ display: "grid", gridTemplateColumns: "28px repeat(7, minmax(0, 1fr))", gap: 4 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 10,
              color: "var(--m-ink-3)",
              fontWeight: 500,
            }}
          >
            周
          </div>
          {WEEKDAY_LABELS.map((wd) => (
            <div
              key={wd}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 10.5,
                color: "var(--m-ink-3)",
              }}
            >
              {wd}
            </div>
          ))}
        </div>

        {/* Week Rows */}
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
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
              <div key={week.weekKey} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "grid", gridTemplateColumns: "28px repeat(7, minmax(0, 1fr))", gap: 4 }}>
                  {/* Slim Left Week Rail Pill */}
                  <button
                    type="button"
                    aria-label={`第 ${week.weekNumber} 周摘要`}
                    onClick={() => setExpandedWeekKey((prev) => (prev === week.weekKey ? null : week.weekKey))}
                    className="tp-tabular"
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 3,
                      borderRadius: 9,
                      border: "none",
                      background: isWeekExpanded ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: isWeekExpanded ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                      fontSize: 9.5,
                      fontWeight: isWeekExpanded ? 600 : 500,
                      padding: "4px 0",
                      cursor: "pointer",
                      WebkitTapHighlightColor: "transparent",
                    }}
                  >
                    <span>W{week.weekNumber}</span>
                    {weekHasActivity && (
                      <span
                        style={{
                          width: 3.5,
                          height: 3.5,
                          borderRadius: 999,
                          background: isWeekExpanded ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                          opacity: isWeekExpanded ? 0.85 : 0.65,
                        }}
                      />
                    )}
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

                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setFlippedDateKey((prev) => (prev === key ? null : key))}
                        style={{
                          position: "relative",
                          height: 46,
                          width: "100%",
                          border: "none",
                          background: "transparent",
                          padding: 0,
                          cursor: "pointer",
                          perspective: "700px",
                          WebkitPerspective: "700px",
                          WebkitTapHighlightColor: "transparent",
                        }}
                      >
                        <div
                          style={{
                            position: "relative",
                            width: "100%",
                            height: "100%",
                            transformStyle: "preserve-3d",
                            WebkitTransformStyle: "preserve-3d",
                            transition: "transform 380ms cubic-bezier(0.22, 1, 0.36, 1)",
                            transform: isFlipped ? "rotateY(180deg)" : "rotateY(0deg)",
                          }}
                        >
                          {/* Front Face */}
                          <div
                            style={{
                              position: "absolute",
                              inset: 0,
                              backfaceVisibility: "hidden",
                              WebkitBackfaceVisibility: "hidden",
                              display: "flex",
                              flexDirection: "column",
                              justifyContent: "space-between",
                              padding: "5px 5px 4px",
                              borderRadius: 10,
                              background: isToday ? "var(--m-surface)" : "var(--m-canvas)",
                              border: isToday
                                ? "1px solid var(--m-ink)"
                                : "0.5px solid var(--m-hairline)",
                              opacity: inMonth ? 1 : 0.38,
                              boxSizing: "border-box",
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: isToday ? 650 : 500,
                                  color: isToday ? "var(--m-ink)" : "var(--m-ink-2)",
                                  lineHeight: 1,
                                }}
                              >
                                {day.getDate()}
                              </span>
                              {dayMilestones.length > 0 && (
                                <span
                                  style={{
                                    width: 5,
                                    height: 5,
                                    borderRadius: 999,
                                    border: "1.25px solid var(--m-ink-2)",
                                    boxSizing: "border-box",
                                  }}
                                />
                              )}
                            </div>

                            <div style={{ display: "flex", alignItems: "center", gap: 2.5, overflow: "hidden" }}>
                              {enabledRoutines.slice(0, 3).map((rt) => (
                                <span
                                  key={rt.id}
                                  style={{
                                    width: 4.5,
                                    height: 4.5,
                                    borderRadius: 999,
                                    background: "var(--m-ink)",
                                    flexShrink: 0,
                                  }}
                                />
                              ))}
                              {enabledRoutines.length > 3 && (
                                <span className="tp-tabular" style={{ fontSize: 8.5, color: "var(--m-ink-3)" }}>
                                  +{enabledRoutines.length - 3}
                                </span>
                              )}
                              {enabledRoutines.length === 0 && dayRoutines.length > 0 && (
                                <span
                                  style={{
                                    width: 4.5,
                                    height: 4.5,
                                    borderRadius: 999,
                                    background: "var(--m-border-strong)",
                                    flexShrink: 0,
                                  }}
                                />
                              )}
                            </div>
                          </div>

                          {/* Back Face (3D Flipped Active State) */}
                          <div
                            style={{
                              position: "absolute",
                              inset: 0,
                              backfaceVisibility: "hidden",
                              WebkitBackfaceVisibility: "hidden",
                              transform: "rotateY(180deg)",
                              display: "flex",
                              flexDirection: "column",
                              justifyContent: "space-between",
                              padding: "5px 5px 4px",
                              borderRadius: 10,
                              background: "var(--m-capsule-bg)",
                              color: "var(--m-capsule-ink)",
                              border: "0.5px solid var(--m-capsule-bg)",
                              boxSizing: "border-box",
                              textAlign: "left",
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                              <span className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 650, lineHeight: 1 }}>
                                {day.getDate()}
                              </span>
                              {dayMilestones.length > 0 && <Gauge size={9.5} strokeWidth={2.2} style={{ opacity: 0.85 }} />}
                            </div>
                            <span
                              className="tp-tabular"
                              style={{
                                fontSize: 9,
                                opacity: 0.88,
                                lineHeight: 1,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {enabledRoutines.length > 0
                                ? `${enabledRoutines.length}项`
                                : dayMilestones.length > 0
                                  ? "重置"
                                  : "空闲"}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Expandable Week Rail Summary Panel */}
                {isWeekExpanded && summary && (
                  <div
                    className="tp-panel-rise"
                    style={{
                      marginLeft: 32,
                      padding: "9px 11px",
                      borderRadius: 12,
                      background: "var(--m-surface)",
                      border: "0.5px solid var(--m-border-strong)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 7,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 600, color: "var(--m-ink)" }}>
                        第 {week.weekNumber} 周概览 · {summary.rangeLabel}
                      </span>
                      <button
                        type="button"
                        aria-label="关闭周摘要"
                        onClick={() => setExpandedWeekKey(null)}
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 6,
                          border: "none",
                          background: "transparent",
                          color: "var(--m-ink-3)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>

                    {summary.routines.length === 0 && summary.milestones.length === 0 ? (
                      <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                        本周暂无已启用的定时任务或额度重置
                      </span>
                    ) : (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                        {summary.routines.map(({ routine, daysCount }) => {
                          const bot = botMap.get(routine.botId);
                          return (
                            <span
                              key={routine.id}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 5,
                                padding: "3px 8px 3px 4px",
                                borderRadius: 999,
                                background: "var(--m-card-soft)",
                                border: "0.5px solid var(--m-hairline)",
                                fontSize: 11,
                                color: "var(--m-ink-2)",
                              }}
                            >
                              {bot && <BotAvatar bot={bot} size={15} staticOnly />}
                              <span style={{ fontWeight: 550, color: "var(--m-ink)" }}>{routine.name}</span>
                              <span className="tp-tabular" style={{ color: "var(--m-ink-3)" }}>
                                {daysCount}天 · {getRoutineTimeLabel(routine)}
                              </span>
                            </span>
                          );
                        })}

                        {summary.milestones.map((m) => (
                          <span
                            key={`${m.id}-${m.dayLabel}`}
                            className="tp-tabular"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              padding: "3px 8px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              fontSize: 11,
                              color: "var(--m-ink-2)",
                            }}
                          >
                            <Gauge size={10.5} style={{ color: "var(--m-ink-3)" }} />
                            额度重置 · {m.engineTag} {m.dayLabel} {m.timeLabel}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Flip-Open Day Detail Panel */}
        {flippedDayInfo && (
          <div
            className="tp-panel-rise"
            style={{
              marginTop: 2,
              padding: "11px 11px",
              borderRadius: 14,
              background: "var(--m-surface)",
              border: "0.5px solid var(--m-border-strong)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 650, color: "var(--m-ink)" }}>
                  {flippedDayInfo.label}
                </span>
                <span style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                  {flippedDayInfo.routines.length} 项任务
                  {flippedDayInfo.milestones.length > 0 ? ` · ${flippedDayInfo.milestones.length} 次重置` : ""}
                </span>
              </div>
              <button
                type="button"
                aria-label="收起当日详情"
                onClick={() => setFlippedDateKey(null)}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 7,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <X size={13} />
              </button>
            </div>

            {flippedDayInfo.routines.length === 0 && flippedDayInfo.milestones.length === 0 ? (
              <div style={{ padding: "8px 0", textAlign: "center", fontSize: 12, color: "var(--m-ink-3)" }}>
                这一天没有排期的定时任务或额度重置
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {flippedDayInfo.routines.map((rt) => {
                  const bot = botMap.get(rt.botId);
                  const isRunning = runningRoutineId === rt.id;
                  const status = rt.lastStatus ? ROUTINE_STATUS[rt.lastStatus] : null;
                  return (
                    <div
                      key={rt.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        padding: "8px 9px",
                        borderRadius: 12,
                        background: "var(--m-card-soft)",
                        border: "0.5px solid var(--m-hairline)",
                        opacity: rt.enabled ? 1 : 0.56,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                        <span
                          className="tp-tabular"
                          style={{
                            padding: "2px 6px",
                            borderRadius: 6,
                            background: "var(--m-surface)",
                            border: "0.5px solid var(--m-hairline)",
                            fontSize: 11,
                            fontWeight: 600,
                            color: "var(--m-ink)",
                            flexShrink: 0,
                          }}
                        >
                          {getRoutineTimeLabel(rt)}
                        </span>
                        {bot && <BotAvatar bot={bot} size={20} staticOnly />}
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: 550,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {rt.name}
                        </span>
                        {status && (
                          <span
                            title={status.label}
                            style={{
                              width: 5.5,
                              height: 5.5,
                              borderRadius: 999,
                              background: status.color,
                              flexShrink: 0,
                            }}
                          />
                        )}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() => void onRunRoutine(rt.id)}
                          className="tp-tap"
                          style={{
                            height: 26,
                            minHeight: 26,
                            padding: "0 8px",
                            borderRadius: 999,
                            border: "0.5px solid var(--m-border)",
                            background: "var(--m-surface)",
                            color: "var(--m-ink)",
                            fontSize: 11,
                            fontWeight: 550,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                          }}
                        >
                          <Play size={10} fill="currentColor" />
                          <span>{isRunning ? "运行中" : "立即运行"}</span>
                        </button>
                        <Switch checked={rt.enabled} onChange={(next) => onToggleRoutine(rt.id, next)} />
                      </div>
                    </div>
                  );
                })}

                {flippedDayInfo.milestones.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "8px 9px",
                      borderRadius: 12,
                      background: "var(--m-subtle)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <Gauge size={12.5} strokeWidth={1.8} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                      <span
                        style={{
                          fontSize: 12,
                          color: "var(--m-ink-2)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        <strong style={{ fontWeight: 600, color: "var(--m-ink)" }}>额度重置</strong>
                        {" · "}
                        {m.engineTag} {m.windowLabel}
                      </span>
                    </div>
                    <span
                      className="tp-tabular"
                      style={{
                        padding: "2px 7px",
                        borderRadius: 999,
                        background: "var(--m-surface)",
                        fontSize: 11,
                        fontWeight: 600,
                        color: "var(--m-ink)",
                        flexShrink: 0,
                      }}
                    >
                      {m.timeLabel}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Full Routine List Below Month Calendar */}
      <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--m-ink)" }}>全部定时任务</span>
          <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
            已启用 {activeRoutineCount} / {resolvedRoutines.length}
          </span>
        </div>

        {resolvedRoutines.length === 0 ? (
          <div
            style={{
              padding: "32px 18px",
              textAlign: "center",
              borderRadius: 18,
              background: "var(--m-card-soft)",
              border: "0.5px solid var(--m-hairline)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 8,
            }}
          >
            <CalendarClock size={20} strokeWidth={1.6} style={{ color: "var(--m-ink-3)" }} />
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--m-ink)" }}>暂无定时任务</div>
            <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.5 }}>
              在桌面端配置定时巡检或早报后，可在此随时开关和一键运行。
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {resolvedRoutines.map((rt) => {
              const bot = botMap.get(rt.botId);
              const isRunning = runningRoutineId === rt.id;
              return (
                <div
                  key={rt.id}
                  style={{
                    padding: "12px 13px",
                    borderRadius: 16,
                    background: "var(--m-surface)",
                    border: "1px solid var(--m-border)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 9,
                    opacity: rt.enabled ? 1 : 0.62,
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
                    <Switch checked={rt.enabled} onChange={(next) => onToggleRoutine(rt.id, next)} />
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
                      {rt.lastRunAt ? `上次运行：${formatShortTime(rt.lastRunAt)}` : "尚未运行"}
                    </span>

                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => void onRunRoutine(rt.id)}
                      className="tp-tap"
                      style={{
                        height: 28,
                        minHeight: 28,
                        padding: "0 11px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-subtle)",
                        color: "var(--m-ink)",
                        fontSize: 11.5,
                        fontWeight: 550,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                      }}
                    >
                      <Play size={10.5} fill="currentColor" />
                      <span>{isRunning ? "运行中…" : "立即运行"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
