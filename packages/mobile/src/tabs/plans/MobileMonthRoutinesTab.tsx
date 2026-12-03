import React, { useMemo, useState } from "react";
import type { Bot, RoutineItem } from "@3pace/shared";
import { Switch } from "@3pace/ui";
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Play,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  WEEKDAY_LABELS,
  doesRoutineRunOnDate,
  fromDateKey,
  getMonthCalendarWeeks,
  getRoutineTimeLabel,
  startOfDay,
  toDateKey,
  type MonthCalendarWeek,
} from "./types.ts";

interface MobileMonthRoutinesTabProps {
  routines: RoutineItem[];
  bots: Bot[];
  nowMs: number;
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  runningRoutineId: string | null;
  onRunRoutine: (routineId: string) => Promise<void>;
  onToggleRoutine: (routineId: string, enabled: boolean) => void;
  onUpdateRoutineSchedule: (routineId: string, scheduleLabel: string, cronExpr: string) => void;
  onDeleteRoutine: (routineId: string) => void;
}

const ROUTINE_PALETTE = [
  "#2563EB", // Cobalt Blue
  "#059669", // Emerald
  "#D97706", // Amber
  "#7C3AED", // Violet
  "#E11D48", // Rose
  "#0891B2", // Cyan
  "#4F46E5", // Indigo
  "#EA580C", // Orange
] as const;

function extractTimeHHMM(schedule: string): string {
  const m = /(\d{1,2}):(\d{2})/.exec(schedule);
  if (m) {
    return `${String(Number(m[1])).padStart(2, "0")}:${m[2]}`;
  }
  const cron = /^(\d{1,2})\s+(\d{1,2})\s+/.exec(schedule.trim());
  if (cron) {
    return `${String(Number(cron[2])).padStart(2, "0")}:${String(Number(cron[1])).padStart(2, "0")}`;
  }
  return "09:00";
}

function replaceScheduleTime(schedule: string, nextHHMM: string): string {
  const [hStr = "09", mStr = "00"] = nextHHMM.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (/(\d{1,2}):(\d{2})/.test(schedule)) {
    return schedule.replace(/(\d{1,2}):(\d{2})/, nextHHMM);
  }
  const cronParts = schedule.trim().split(/\s+/);
  if (cronParts.length === 5 && !Number.isNaN(h) && !Number.isNaN(m)) {
    cronParts[0] = String(m);
    cronParts[1] = String(h);
    return cronParts.join(" ");
  }
  return `每天 ${nextHHMM}`;
}

type FlipTarget =
  | { kind: "day"; dateKey: string }
  | { kind: "week"; week: MonthCalendarWeek }
  | null;

export function MobileMonthRoutinesTab({
  routines,
  nowMs,
  routineEnabledOverrides,
  routineLastRunOverrides,
  runningRoutineId,
  onRunRoutine,
  onToggleRoutine,
  onUpdateRoutineSchedule,
  onDeleteRoutine,
}: MobileMonthRoutinesTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [monthCursor, setMonthCursor] = useState(() => ({
    year: today.getFullYear(),
    month: today.getMonth(),
  }));
  const [flipTarget, setFlipTarget] = useState<FlipTarget>(null);

  const resolvedRoutines = useMemo(
    () =>
      routines.map((rt, idx) => ({
        ...rt,
        enabled: routineEnabledOverrides[rt.id] ?? rt.enabled,
        lastRunAt: routineLastRunOverrides[rt.id] ?? rt.lastRunAt,
        color: ROUTINE_PALETTE[idx % ROUTINE_PALETTE.length]!,
      })),
    [routines, routineEnabledOverrides, routineLastRunOverrides],
  );

  const weeks = useMemo(
    () => getMonthCalendarWeeks(monthCursor.year, monthCursor.month),
    [monthCursor.year, monthCursor.month],
  );

  const routinesByDate = useMemo(() => {
    const map = new Map<string, typeof resolvedRoutines>();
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

  const goPrevMonth = () => {
    setFlipTarget(null);
    setMonthCursor((prev) =>
      prev.month === 0 ? { year: prev.year - 1, month: 11 } : { year: prev.year, month: prev.month - 1 },
    );
  };

  const goNextMonth = () => {
    setFlipTarget(null);
    setMonthCursor((prev) =>
      prev.month === 11 ? { year: prev.year + 1, month: 0 } : { year: prev.year, month: prev.month + 1 },
    );
  };

  const getWeekRoutines = (week: MonthCalendarWeek) => {
    const seen = new Map<string, (typeof resolvedRoutines)[number]>();
    for (const d of week.days) {
      const list = routinesByDate.get(toDateKey(d)) ?? [];
      for (const rt of list) {
        if (!seen.has(rt.id)) seen.set(rt.id, rt);
      }
    }
    return Array.from(seen.values());
  };

  const isFlipped = flipTarget !== null;

  const backTitle = useMemo(() => {
    if (!flipTarget) return "";
    if (flipTarget.kind === "day") {
      const d = fromDateKey(flipTarget.dateKey);
      const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
      return `${d.getMonth() + 1}月${d.getDate()}日 · 周${wd}`;
    }
    const first = flipTarget.week.days[0]!;
    const last = flipTarget.week.days[6]!;
    return `${first.getMonth() + 1}/${first.getDate()} – ${last.getMonth() + 1}/${last.getDate()} · 本周计划`;
  }, [flipTarget]);

  const backRoutines = useMemo(() => {
    if (!flipTarget) return [];
    if (flipTarget.kind === "day") {
      return routinesByDate.get(flipTarget.dateKey) ?? [];
    }
    return getWeekRoutines(flipTarget.week);
  }, [flipTarget, routinesByDate]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Clean Month Header: <  YYYY年M月  > (Zero week numbers, zero quotas) */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "2px 4px 0",
        }}
      >
        <button
          type="button"
          aria-label="上个月"
          onClick={goPrevMonth}
          className="tp-tap"
          style={{
            width: 34,
            minWidth: 34,
            height: 34,
            minHeight: 34,
            borderRadius: 999,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink-2)",
          }}
        >
          <ChevronLeft size={16} strokeWidth={2} />
        </button>

        <button
          type="button"
          onClick={() => {
            setFlipTarget(null);
            setMonthCursor({ year: today.getFullYear(), month: today.getMonth() });
          }}
          style={{
            border: "none",
            background: "transparent",
            padding: "4px 10px",
            borderRadius: 999,
            cursor: "pointer",
          }}
        >
          <span
            className="tp-tabular"
            style={{
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: "-0.02em",
              color: "var(--m-ink)",
            }}
          >
            {monthCursor.year}年{monthCursor.month + 1}月
          </span>
        </button>

        <button
          type="button"
          aria-label="下个月"
          onClick={goNextMonth}
          className="tp-tap"
          style={{
            width: 34,
            minWidth: 34,
            height: 34,
            minHeight: 34,
            borderRadius: 999,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink-2)",
          }}
        >
          <ChevronRight size={16} strokeWidth={2} />
        </button>
      </div>

      {/* Rhythm-Inspired 3D Flip Month Calendar Card */}
      <div style={{ perspective: 1200 }}>
        <div
          style={{
            position: "relative",
            width: "100%",
            transformStyle: "preserve-3d",
            transition: "transform 420ms cubic-bezier(0.22, 1, 0.36, 1)",
            transform: isFlipped ? "rotateY(180deg)" : "rotateY(0deg)",
          }}
        >
          {/* FRONT FACE: Natural Month Grid + Left Week Batch Rail */}
          <section
            style={{
              backfaceVisibility: "hidden",
              WebkitBackfaceVisibility: "hidden",
              padding: "12px 10px 10px",
              borderRadius: 20,
              background: "var(--m-surface)",
              border: "0.5px solid var(--m-border)",
              boxShadow: "0 2px 12px rgba(0, 0, 0, 0.035)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            {/* Weekday Header Row (no week number label) */}
            <div style={{ display: "grid", gridTemplateColumns: "18px repeat(7, minmax(0, 1fr))", gap: 3 }}>
              <div />
              {WEEKDAY_LABELS.map((wd) => (
                <div
                  key={wd}
                  style={{
                    textAlign: "center",
                    fontSize: 10.5,
                    fontWeight: 550,
                    color: "var(--m-ink-3)",
                    paddingBottom: 2,
                  }}
                >
                  {wd}
                </div>
              ))}
            </div>

            {/* Week Rows */}
            {weeks.map((week) => {
              const weekRts = getWeekRoutines(week);
              const hasActiveWeek = weekRts.some((r) => r.enabled);
              return (
                <div
                  key={week.weekKey}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "18px repeat(7, minmax(0, 1fr))",
                    gap: 3,
                    alignItems: "stretch",
                  }}
                >
                  {/* Slim Left Week Batch-Action Rail (tap to batch cancel/modify week) */}
                  <button
                    type="button"
                    aria-label="管理本周定时任务"
                    onClick={() => setFlipTarget({ kind: "week", week })}
                    style={{
                      border: "none",
                      borderRadius: 7,
                      background: hasActiveWeek ? "var(--m-subtle)" : "transparent",
                      padding: "4px 0",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 2.5,
                      cursor: "pointer",
                      WebkitTapHighlightColor: "transparent",
                    }}
                  >
                    <span
                      style={{
                        width: 3,
                        height: 14,
                        borderRadius: 999,
                        background: hasActiveWeek ? "var(--m-ink-2)" : "var(--m-hairline)",
                        opacity: hasActiveWeek ? 0.65 : 0.9,
                      }}
                    />
                  </button>

                  {/* 7 Day Cells */}
                  {week.days.map((day) => {
                    const key = toDateKey(day);
                    const inMonth = day.getMonth() === monthCursor.month;
                    const isToday = key === todayKey;
                    const dayRts = routinesByDate.get(key) ?? [];
                    const activeDots = dayRts.filter((r) => r.enabled).slice(0, 4);

                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setFlipTarget({ kind: "day", dateKey: key })}
                        style={{
                          minHeight: 42,
                          padding: "5px 2px 4px",
                          borderRadius: 11,
                          border: isToday ? "1px solid var(--m-ink)" : "0.5px solid transparent",
                          background: isToday ? "var(--m-card-soft)" : "transparent",
                          color: inMonth ? "var(--m-ink)" : "var(--m-ink-3)",
                          opacity: inMonth ? 1 : 0.36,
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          justifyContent: "space-between",
                          cursor: "pointer",
                          WebkitTapHighlightColor: "transparent",
                        }}
                      >
                        <span
                          className="tp-tabular"
                          style={{
                            fontSize: 13.5,
                            fontWeight: isToday ? 700 : 520,
                            lineHeight: 1.15,
                          }}
                        >
                          {day.getDate()}
                        </span>

                        {/* Unique-Color Routine Dots */}
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 2.5,
                            height: 6,
                          }}
                        >
                          {activeDots.map((rt) => (
                            <span
                              key={rt.id}
                              style={{
                                width: 4.5,
                                height: 4.5,
                                borderRadius: 999,
                                background: rt.color,
                              }}
                            />
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </section>

          {/* BACK FACE: Flipped Day or Week Management Card */}
          <section
            style={{
              position: "absolute",
              inset: 0,
              backfaceVisibility: "hidden",
              WebkitBackfaceVisibility: "hidden",
              transform: "rotateY(180deg)",
              padding: "12px 13px",
              borderRadius: 20,
              background: "var(--m-surface)",
              border: "0.5px solid var(--m-border)",
              boxShadow: "0 4px 18px rgba(0, 0, 0, 0.06)",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            {/* Back Header + Flip Back Button */}
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingBottom: 9,
                flexShrink: 0,
              }}
            >
              <span className="tp-tabular" style={{ fontSize: 14, fontWeight: 700, color: "var(--m-ink)" }}>
                {backTitle}
              </span>
              <button
                type="button"
                onClick={() => setFlipTarget(null)}
                className="tp-tap"
                style={{
                  height: 26,
                  minHeight: 26,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-subtle)",
                  color: "var(--m-ink)",
                  fontSize: 11.5,
                  fontWeight: 620,
                  gap: 4,
                }}
              >
                <RotateCcw size={11.5} />
                <span>返回月历</span>
              </button>
            </div>

            {/* Week Batch Quick Actions (when opened from left week rail) */}
            {flipTarget?.kind === "week" && backRoutines.length > 0 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "8px 0 6px",
                  flexShrink: 0,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    for (const rt of backRoutines) {
                      if (rt.enabled) onToggleRoutine(rt.id, false);
                    }
                  }}
                  className="tp-tap"
                  style={{
                    flex: 1,
                    height: 30,
                    minHeight: 30,
                    borderRadius: 10,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-card-soft)",
                    color: "#DC2626",
                    fontSize: 12,
                    fontWeight: 620,
                  }}
                >
                  一键取消本周全部
                </button>
                <button
                  type="button"
                  onClick={() => {
                    for (const rt of backRoutines) {
                      if (!rt.enabled) onToggleRoutine(rt.id, true);
                    }
                  }}
                  className="tp-tap"
                  style={{
                    flex: 1,
                    height: 30,
                    minHeight: 30,
                    borderRadius: 10,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 12,
                    fontWeight: 620,
                  }}
                >
                  一键开启本周全部
                </button>
              </div>
            )}

            {/* Back Routine Rows (Edit Time / Toggle / Delete) */}
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                overscrollBehavior: "contain",
                WebkitOverflowScrolling: "touch",
                paddingTop: 4,
              }}
            >
              {backRoutines.length === 0 ? (
                <div
                  style={{
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 4,
                    color: "var(--m-ink-3)",
                    fontSize: 13,
                  }}
                >
                  <CalendarClock size={18} style={{ opacity: 0.65 }} />
                  <span>暂无安排的定时任务</span>
                </div>
              ) : (
                backRoutines.map((rt, idx) => {
                  const timeValue = extractTimeHHMM(rt.scheduleLabel || rt.cronExpr);
                  return (
                    <div
                      key={rt.id}
                      className={idx > 0 ? "tp-hairline-t" : undefined}
                      style={{
                        padding: "9px 2px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                        <span
                          style={{
                            width: 8,
                            height: 8,
                            borderRadius: 999,
                            background: rt.color,
                            flexShrink: 0,
                          }}
                        />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: 13,
                              fontWeight: 620,
                              color: "var(--m-ink)",
                              opacity: rt.enabled ? 1 : 0.48,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {rt.name}
                          </div>
                          <div style={{ marginTop: 3, display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <Clock size={10.5} style={{ color: "var(--m-ink-3)" }} />
                            <input
                              type="time"
                              value={timeValue}
                              onChange={(e) => {
                                if (e.target.value) {
                                  const nextLabel = replaceScheduleTime(rt.scheduleLabel, e.target.value);
                                  const nextCron = replaceScheduleTime(rt.cronExpr, e.target.value);
                                  onUpdateRoutineSchedule(rt.id, nextLabel, nextCron);
                                }
                              }}
                              style={{
                                border: "0.5px solid var(--m-border)",
                                borderRadius: 6,
                                background: "var(--m-card-soft)",
                                color: "var(--m-ink)",
                                fontSize: 11,
                                fontWeight: 600,
                                padding: "1px 5px",
                                outline: "none",
                              }}
                            />
                          </div>
                        </div>
                      </div>

                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        <Switch
                          checked={rt.enabled}
                          onChange={(checked) => onToggleRoutine(rt.id, checked)}
                        />
                        <button
                          type="button"
                          aria-label="删除定时任务"
                          onClick={() => onDeleteRoutine(rt.id)}
                          className="tp-tap"
                          style={{
                            width: 26,
                            minWidth: 26,
                            height: 26,
                            minHeight: 26,
                            borderRadius: 999,
                            border: "none",
                            background: "transparent",
                            color: "var(--m-ink-3)",
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Bottom: All Routines List (Each with Unique Color + Time + Toggle) */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "2px 2px 0" }}>
        <span style={{ fontSize: 12.5, fontWeight: 620, color: "var(--m-ink-2)" }}>
          全部定时任务
          <span className="tp-tabular" style={{ marginLeft: 5, color: "var(--m-ink-3)", fontWeight: 500 }}>
            {resolvedRoutines.length}
          </span>
        </span>
        <span style={{ fontSize: 11, color: "var(--m-ink-3)" }}>点击日期翻转查看 · 点左侧条管理整周</span>
      </div>

      {resolvedRoutines.length === 0 ? (
        <div
          style={{
            padding: "28px 16px",
            borderRadius: 18,
            background: "var(--m-card-soft)",
            border: "0.5px solid var(--m-hairline)",
            textAlign: "center",
            fontSize: 13,
            color: "var(--m-ink-3)",
          }}
        >
          暂无定时任务
        </div>
      ) : (
        <div
          style={{
            borderRadius: 18,
            background: "var(--m-surface)",
            border: "0.5px solid var(--m-border)",
            overflow: "hidden",
          }}
        >
          {resolvedRoutines.map((rt, idx) => {
            const timeLabel = getRoutineTimeLabel(rt) || extractTimeHHMM(rt.scheduleLabel || rt.cronExpr);
            const isRunning = runningRoutineId === rt.id;

            return (
              <div
                key={rt.id}
                className={idx > 0 ? "tp-hairline-t" : undefined}
                style={{
                  padding: "12px 13px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  opacity: rt.enabled ? 1 : 0.56,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 999,
                      background: rt.color,
                      flexShrink: 0,
                    }}
                  />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 620,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {rt.name}
                    </div>
                    <div
                      className="tp-tabular"
                      style={{
                        marginTop: 2,
                        fontSize: 11.5,
                        color: "var(--m-ink-3)",
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <span style={{ fontWeight: 600, color: rt.color }}>{timeLabel}</span>
                      <span>·</span>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {rt.scheduleLabel}
                      </span>
                    </div>
                  </div>
                </div>

                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                  <button
                    type="button"
                    aria-label="立即运行"
                    disabled={isRunning}
                    onClick={() => void onRunRoutine(rt.id)}
                    className="tp-tap"
                    style={{
                      width: 28,
                      minWidth: 28,
                      height: 28,
                      minHeight: 28,
                      borderRadius: 999,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink-2)",
                    }}
                  >
                    <Play size={12} />
                  </button>
                  <Switch
                    checked={rt.enabled}
                    onChange={(checked) => onToggleRoutine(rt.id, checked)}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
