import React, { useEffect, useMemo, useState } from "react";
import type { Bot, RoutineItem } from "@3pace/shared";
import { Switch } from "@3pace/ui";
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Play,
  Trash2,
  X,
} from "lucide-react";
import {
  WEEKDAY_LABELS,
  buildCalendarBillingMarkers,
  doesRoutineRunOnDate,
  fromDateKey,
  getMonthCalendarWeeks,
  getRoutineTimeLabel,
  startOfDay,
  toDateKey,
  type MonthCalendarWeek,
  type QuotaResetCardRow,
} from "./types.ts";

interface MobileMonthRoutinesTabProps {
  routines: RoutineItem[];
  bots: Bot[];
  nowMs: number;
  quotaCards?: QuotaResetCardRow[];
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  runningRoutineId: string | null;
  onRunRoutine: (routineId: string) => Promise<void>;
  onToggleRoutine: (routineId: string, enabled: boolean) => void;
  onUpdateRoutineSchedule: (routineId: string, scheduleLabel: string, cronExpr: string) => void;
  onDeleteRoutine: (routineId: string) => void;
}

const ROUTINE_PALETTE = [
  "#2563EB",
  "#059669",
  "#D97706",
  "#7C3AED",
  "#E11D48",
  "#0891B2",
  "#4F46E5",
  "#EA580C",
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

interface DayFlipSession {
  dateKey: string;
  rect: { left: number; top: number; width: number; height: number };
  expanded: boolean;
}

export function MobileMonthRoutinesTab({
  routines,
  nowMs,
  quotaCards = [],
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
  const [dayFlip, setDayFlip] = useState<DayFlipSession | null>(null);
  const [selectedWeek, setSelectedWeek] = useState<MonthCalendarWeek | null>(null);

  // Trigger 3D expand-and-flip on next animation frame
  useEffect(() => {
    if (!dayFlip || dayFlip.expanded) return;
    const raf = window.requestAnimationFrame(() => {
      setDayFlip((prev) => (prev ? { ...prev, expanded: true } : null));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [dayFlip]);

  const closeDayFlip = () => {
    setDayFlip((prev) => (prev ? { ...prev, expanded: false } : null));
    window.setTimeout(() => setDayFlip(null), 320);
  };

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

  // Filter out weeks that have zero days in the active month
  const weeks = useMemo(
    () =>
      getMonthCalendarWeeks(monthCursor.year, monthCursor.month).filter((w) =>
        w.days.some((d) => d.getMonth() === monthCursor.month),
      ),
    [monthCursor.year, monthCursor.month],
  );

  const billingMarkersByDate = useMemo(
    () => buildCalendarBillingMarkers(quotaCards, nowMs, monthCursor.year, monthCursor.month),
    [quotaCards, nowMs, monthCursor.year, monthCursor.month],
  );

  const routinesByDate = useMemo(() => {
    const map = new Map<string, typeof resolvedRoutines>();
    for (const week of weeks) {
      for (const day of week.days) {
        if (day.getMonth() !== monthCursor.month) continue;
        const key = toDateKey(day);
        const matching = resolvedRoutines.filter((rt) => doesRoutineRunOnDate(rt, day));
        if (matching.length > 0) {
          map.set(key, matching);
        }
      }
    }
    return map;
  }, [weeks, resolvedRoutines, monthCursor.month]);

  const goPrevMonth = () => {
    setDayFlip(null);
    setSelectedWeek(null);
    setMonthCursor((prev) =>
      prev.month === 0 ? { year: prev.year - 1, month: 11 } : { year: prev.year, month: prev.month - 1 },
    );
  };

  const goNextMonth = () => {
    setDayFlip(null);
    setSelectedWeek(null);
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

  const renderRoutineEditRows = (items: typeof resolvedRoutines) => {
    if (items.length === 0) {
      return (
        <div
          style={{
            padding: "36px 12px",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            color: "var(--m-ink-3)",
            fontSize: 13,
          }}
        >
          <CalendarClock size={20} style={{ opacity: 0.6 }} />
          <span>当天暂无定时任务</span>
        </div>
      );
    }
    return items.map((rt, idx) => {
      const timeValue = extractTimeHHMM(rt.scheduleLabel || rt.cronExpr);
      return (
        <div
          key={rt.id}
          className={idx > 0 ? "tp-hairline-t" : undefined}
          style={{
            padding: "10px 2px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: 999,
                background: rt.color,
                flexShrink: 0,
              }}
            />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: 13.5,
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
              <div style={{ marginTop: 4, display: "inline-flex", alignItems: "center", gap: 4 }}>
                <Clock size={11} style={{ color: "var(--m-ink-3)" }} />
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
                    borderRadius: 7,
                    background: "var(--m-card-soft)",
                    color: "var(--m-ink)",
                    fontSize: 11.5,
                    fontWeight: 600,
                    padding: "2px 6px",
                    outline: "none",
                  }}
                />
              </div>
            </div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <Switch checked={rt.enabled} onChange={(checked) => onToggleRoutine(rt.id, checked)} />
            <button
              type="button"
              aria-label="删除定时任务"
              onClick={() => onDeleteRoutine(rt.id)}
              className="tp-tap"
              style={{
                width: 28,
                minWidth: 28,
                height: 28,
                minHeight: 28,
                borderRadius: 999,
                border: "none",
                background: "transparent",
                color: "var(--m-ink-3)",
              }}
            >
              <Trash2 size={13.5} />
            </button>
          </div>
        </div>
      );
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Clean Month Header: <  YYYY年M月  > */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "2px 2px 0",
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
            boxShadow: "0 2px 8px rgba(0, 0, 0, 0.04)",
          }}
        >
          <ChevronLeft size={16} strokeWidth={2} />
        </button>

        <button
          type="button"
          onClick={() => {
            setDayFlip(null);
            setSelectedWeek(null);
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
              fontSize: 16.5,
              fontWeight: 720,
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
            boxShadow: "0 2px 8px rgba(0, 0, 0, 0.04)",
          }}
        >
          <ChevronRight size={16} strokeWidth={2} />
        </button>
      </div>

      {/* Rhythm-Style Individual Square Tile Month Grid (No outer wrapper box, non-month slots blank) */}
      <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
        {/* Weekday Row aligned with 12px WeekRail + 7px gap */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "12px repeat(7, minmax(0, 1fr))",
            gap: 7,
          }}
        >
          <div />
          {WEEKDAY_LABELS.map((wd) => (
            <div
              key={wd}
              style={{
                textAlign: "center",
                fontSize: 11,
                fontWeight: 560,
                color: "var(--m-ink-3)",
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
                gridTemplateColumns: "12px repeat(7, minmax(0, 1fr))",
                gap: 7,
                alignItems: "stretch",
              }}
            >
              {/* Rhythm 12px WeekRailCard */}
              <button
                type="button"
                aria-label="管理本周定时任务"
                onClick={() => setSelectedWeek(week)}
                style={{
                  border: "0.5px solid var(--m-hairline)",
                  borderRadius: 6,
                  background: hasActiveWeek ? "var(--m-surface)" : "var(--m-card-soft)",
                  boxShadow: hasActiveWeek ? "0 2px 6px rgba(0, 0, 0, 0.045)" : "none",
                  padding: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  WebkitTapHighlightColor: "transparent",
                }}
              >
                <span
                  style={{
                    width: 3,
                    height: 16,
                    borderRadius: 999,
                    background: hasActiveWeek ? "var(--m-ink)" : "var(--m-hairline)",
                    opacity: hasActiveWeek ? 0.45 : 0.85,
                  }}
                />
              </button>

              {/* 7 Individual Square Day Tiles */}
              {week.days.map((day) => {
                const key = toDateKey(day);
                const inMonth = day.getMonth() === monthCursor.month;
                if (!inMonth) {
                  return <div key={key} style={{ aspectRatio: "1 / 1" }} />;
                }
                const isToday = key === todayKey;
                const isFlippingSource = dayFlip?.dateKey === key;
                const dayRts = routinesByDate.get(key) ?? [];
                const activeDots = dayRts.filter((r) => r.enabled).slice(0, 3);
                const billingMarkers = billingMarkersByDate.get(key) ?? [];
                const hasRenewal = billingMarkers.some((m) => m.kind === "renewal");
                const hasReset = billingMarkers.some((m) => m.kind === "reset");

                return (
                  <button
                    key={key}
                    type="button"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setDayFlip({
                        dateKey: key,
                        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
                        expanded: false,
                      });
                    }}
                    style={{
                      aspectRatio: "1 / 1",
                      padding: "5px 2px",
                      borderRadius: 12,
                      border: isToday ? "1.5px solid var(--m-ink)" : "0.5px solid var(--m-hairline)",
                      background: "var(--m-surface)",
                      boxShadow: isToday
                        ? "0 3px 10px rgba(0, 0, 0, 0.08)"
                        : "0 2px 7px rgba(0, 0, 0, 0.04)",
                      color: "var(--m-ink)",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 4,
                      cursor: "pointer",
                      opacity: isFlippingSource ? 0 : 1,
                      transition: "opacity 120ms ease, transform 120ms ease",
                      WebkitTapHighlightColor: "transparent",
                    }}
                  >
                    <span
                      className="tp-tabular"
                      style={{
                        fontSize: 13.5,
                        fontWeight: isToday ? 740 : 580,
                        lineHeight: 1,
                      }}
                    >
                      {day.getDate()}
                    </span>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 2.5,
                        height: 5,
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
                      {hasRenewal && (
                        <span
                          title="订阅续费日"
                          style={{
                            width: 4.5,
                            height: 4.5,
                            borderRadius: 999,
                            border: "1.2px solid var(--m-ink)",
                            background: "transparent",
                          }}
                        />
                      )}
                      {hasReset && (
                        <span
                          title="额度重置日"
                          style={{
                            width: 4.5,
                            height: 4.5,
                            borderRadius: 999,
                            background: "var(--m-ink-3)",
                          }}
                        />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>

      {/* Bottom: All Routines List (Each with Unique Color + Time + Toggle) */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "4px 2px 0" }}>
        <span style={{ fontSize: 12.5, fontWeight: 640, color: "var(--m-ink-2)" }}>
          全部定时任务
          <span className="tp-tabular" style={{ marginLeft: 5, color: "var(--m-ink-3)", fontWeight: 500 }}>
            {resolvedRoutines.length}
          </span>
        </span>
        <span style={{ fontSize: 11, color: "var(--m-ink-3)" }}>点击日期卡翻转 · 点左条管理整周</span>
      </div>

      {resolvedRoutines.length === 0 ? (
        <div
          style={{
            padding: "28px 16px",
            borderRadius: 18,
            background: "var(--m-surface)",
            boxShadow: "0 4px 18px rgba(0, 0, 0, 0.05)",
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
            borderRadius: 20,
            background: "var(--m-surface)",
            border: "0.5px solid var(--m-hairline)",
            boxShadow: "0 4px 18px rgba(0, 0, 0, 0.05)",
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
                  padding: "12px 14px",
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
                      <span style={{ fontWeight: 620, color: rt.color }}>{timeLabel}</span>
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
                  <Switch checked={rt.enabled} onChange={(checked) => onToggleRoutine(rt.id, checked)} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Rhythm-Style Single-Tile 3D Flip & Expand Overlay */}
      {dayFlip && (() => {
        const d = fromDateKey(dayFlip.dateKey);
        const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
        const dayTitle = `${d.getMonth() + 1}月${d.getDate()}日 · 周${wd}`;
        const dayItems = routinesByDate.get(dayFlip.dateKey) ?? [];
        const vw = typeof window !== "undefined" ? window.innerWidth : 390;
        const vh = typeof window !== "undefined" ? window.innerHeight : 844;
        const targetW = Math.min(350, vw - 32);
        const targetH = Math.min(420, vh - 160);
        const targetLeft = (vw - targetW) / 2;
        const targetTop = (vh - targetH) / 2;

        const isExp = dayFlip.expanded;

        return (
          <div
            onClick={closeDayFlip}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 80,
              background: isExp ? "rgba(0, 0, 0, 0.24)" : "rgba(0, 0, 0, 0)",
              backdropFilter: isExp ? "blur(4px)" : "none",
              WebkitBackdropFilter: isExp ? "blur(4px)" : "none",
              transition: "background 300ms ease",
              perspective: 1200,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                position: "fixed",
                left: isExp ? targetLeft : dayFlip.rect.left,
                top: isExp ? targetTop : dayFlip.rect.top,
                width: isExp ? targetW : dayFlip.rect.width,
                height: isExp ? targetH : dayFlip.rect.height,
                transformStyle: "preserve-3d",
                transform: isExp ? "rotateY(180deg)" : "rotateY(0deg)",
                transition:
                  "left 360ms cubic-bezier(0.22, 1, 0.36, 1), top 360ms cubic-bezier(0.22, 1, 0.36, 1), width 360ms cubic-bezier(0.22, 1, 0.36, 1), height 360ms cubic-bezier(0.22, 1, 0.36, 1), transform 420ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            >
              {/* Front Face (matches tapped mini tile) */}
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  backfaceVisibility: "hidden",
                  WebkitBackfaceVisibility: "hidden",
                  borderRadius: 16,
                  background: "var(--m-surface)",
                  border: "1px solid var(--m-border)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 15,
                  fontWeight: 700,
                  color: "var(--m-ink)",
                }}
              >
                {d.getDate()}
              </div>

              {/* Back Face (Expanded Rhythm Day Card) */}
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  backfaceVisibility: "hidden",
                  WebkitBackfaceVisibility: "hidden",
                  transform: "rotateY(180deg)",
                  borderRadius: 24,
                  background: "var(--m-surface)",
                  border: "0.5px solid var(--m-hairline)",
                  boxShadow: "0 20px 52px rgba(0, 0, 0, 0.18)",
                  padding: "16px 16px 14px",
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                }}
              >
                <div
                  className="tp-hairline-b"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingBottom: 12,
                    flexShrink: 0,
                  }}
                >
                  <div>
                    <div className="tp-tabular" style={{ fontSize: 16.5, fontWeight: 720, color: "var(--m-ink)" }}>
                      {dayTitle}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                      共 {dayItems.length} 项定时任务
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭"
                    onClick={closeDayFlip}
                    className="tp-tap"
                    style={{
                      width: 30,
                      minWidth: 30,
                      height: 30,
                      minHeight: 30,
                      borderRadius: 10,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink-2)",
                    }}
                  >
                    <X size={15} />
                  </button>
                </div>

                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflowY: "auto",
                    overscrollBehavior: "contain",
                    WebkitOverflowScrolling: "touch",
                    paddingTop: 6,
                  }}
                >
                  {(billingMarkersByDate.get(dayFlip.dateKey) ?? []).length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 6,
                        padding: "4px 2px 10px",
                      }}
                    >
                      {(billingMarkersByDate.get(dayFlip.dateKey) ?? []).map((mk, i) => (
                        <span
                          key={`${mk.kind}-${mk.accountName}-${i}`}
                          style={{
                            fontSize: 11,
                            fontWeight: 500,
                            padding: "3px 8px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-2)",
                          }}
                        >
                          {mk.label}
                        </span>
                      ))}
                    </div>
                  )}
                  {renderRoutineEditRows(dayItems)}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Rhythm-Style Floating Week Batch-Management Card (from 12px WeekRailCard) */}
      {selectedWeek && (() => {
        const first = selectedWeek.days[0]!;
        const last = selectedWeek.days[6]!;
        const weekRange = `${first.getMonth() + 1}/${first.getDate()} – ${last.getMonth() + 1}/${last.getDate()}`;
        const weekItems = getWeekRoutines(selectedWeek);

        return (
          <div
            onClick={() => setSelectedWeek(null)}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 80,
              background: "rgba(0, 0, 0, 0.24)",
              backdropFilter: "blur(4px)",
              WebkitBackdropFilter: "blur(4px)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 16,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: "100%",
                maxWidth: 356,
                maxHeight: "70vh",
                borderRadius: 24,
                background: "var(--m-surface)",
                border: "0.5px solid var(--m-hairline)",
                boxShadow: "0 20px 52px rgba(0, 0, 0, 0.18)",
                padding: "16px 16px 14px",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              }}
            >
              <div
                className="tp-hairline-b"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingBottom: 11,
                  flexShrink: 0,
                }}
              >
                <div>
                  <div className="tp-tabular" style={{ fontSize: 16, fontWeight: 720, color: "var(--m-ink)" }}>
                    {weekRange}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                    本周批量管理
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="关闭"
                  onClick={() => setSelectedWeek(null)}
                  className="tp-tap"
                  style={{
                    width: 30,
                    minWidth: 30,
                    height: 30,
                    minHeight: 30,
                    borderRadius: 10,
                    border: "none",
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                  }}
                >
                  <X size={15} />
                </button>
              </div>

              {weekItems.length > 0 && (
                <div style={{ display: "flex", gap: 8, padding: "10px 0 6px", flexShrink: 0 }}>
                  <button
                    type="button"
                    onClick={() => {
                      for (const rt of weekItems) {
                        if (rt.enabled) onToggleRoutine(rt.id, false);
                      }
                    }}
                    className="tp-tap"
                    style={{
                      flex: 1,
                      height: 34,
                      minHeight: 34,
                      borderRadius: 12,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "#DC2626",
                      fontSize: 12.5,
                      fontWeight: 640,
                    }}
                  >
                    一键取消本周全部
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      for (const rt of weekItems) {
                        if (!rt.enabled) onToggleRoutine(rt.id, true);
                      }
                    }}
                    className="tp-tap"
                    style={{
                      flex: 1,
                      height: 34,
                      minHeight: 34,
                      borderRadius: 12,
                      border: "none",
                      background: "var(--m-capsule-bg)",
                      color: "var(--m-capsule-ink)",
                      fontSize: 12.5,
                      fontWeight: 640,
                    }}
                  >
                    一键开启本周全部
                  </button>
                </div>
              )}

              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: "auto",
                  overscrollBehavior: "contain",
                  WebkitOverflowScrolling: "touch",
                }}
              >
                {renderRoutineEditRows(weekItems)}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
