import React, { useMemo, useState } from "react";
import type { Bot, RoutineItem, ScriptRoutineConfig } from "@3pace/shared";
import { Switch } from "@3pace/ui";
import {
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Play,
  RefreshCw,
  Trash2,
  XCircle,
  Zap,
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
  type QuotaResetCardRow,
} from "./types.ts";

interface MobileMonthRoutinesTabProps {
  routines: RoutineItem[];
  scriptRoutines?: ScriptRoutineConfig[];
  bots: Bot[];
  nowMs: number;
  quotaCards?: QuotaResetCardRow[];
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  runningRoutineId: string | null;
  runningScriptRoutineId?: string | null;
  scriptEnabledOverrides?: Record<string, boolean>;
  scriptRunOverrides?: Record<
    string,
    { lastRunAt: number; lastExitCode?: number | null; lastOutputSnippet?: string | null }
  >;
  /** Per-routine error from the most recent manual run request (request rejected → no new run happened). */
  scriptRunErrors?: Record<string, string>;
  onRunRoutine: (routineId: string) => Promise<void>;
  onToggleRoutine: (routineId: string, enabled: boolean) => void;
  onUpdateRoutineSchedule: (routineId: string, scheduleLabel: string, cronExpr: string) => void;
  onDeleteRoutine: (routineId: string) => void;
  onRunScriptRoutine?: (routineId: string) => Promise<void>;
  onToggleScriptRoutine?: (routineId: string, enabled: boolean) => void;
  onOpenSubscriptionSheet?: (accountId?: string | null) => void;
}

const ROUTINE_DOT_TONES = [
  "var(--m-ink)",
  "#2563EB",
  "#059669",
  "#D97706",
  "#7C3AED",
  "#0891B2",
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

function isScheduledRoutineItem(rt: RoutineItem): boolean {
  const triggerKind = (rt as RoutineItem & { triggerKind?: string; triggerType?: string }).triggerKind ??
    (rt as RoutineItem & { triggerType?: string }).triggerType ??
    "";
  if (triggerKind && /event|email|manual|webhook/i.test(triggerKind)) return false;
  const cron = (rt.cronExpr ?? "").trim();
  const label = (rt.scheduleLabel ?? "").trim();
  if (/^(manual|event|email|none)$/i.test(cron) || /手动|事件触发|邮件触发/.test(label)) {
    return false;
  }
  if (cron.length > 0) return true;
  return /\d{1,2}:\d{2}|每天|每日|每周|每月|工作日|每小时|每\s*\d+|cron/i.test(label);
}

function isScheduledScriptRoutine(sr: ScriptRoutineConfig): boolean {
  const sched = (sr.schedule ?? "").trim();
  if (!sched || /^(manual|event|email|none|on_demand)$/i.test(sched)) return false;
  return true;
}

const CRON_DOW_ZH: Record<number, string> = {
  0: "日",
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "日",
};

const CRON_DOW_NAME_MAP: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

function parseCronDowToken(token: string): number | null {
  const clean = token.trim().toLowerCase();
  if (clean in CRON_DOW_NAME_MAP) return CRON_DOW_NAME_MAP[clean]!;
  if (/^\d+$/.test(clean)) {
    const n = Number(clean);
    if (n >= 0 && n <= 7) return n === 7 ? 0 : n;
  }
  return null;
}

function formatCronDowZh(dowExpr: string): string | null {
  const norm = dowExpr.trim().toLowerCase();
  if (norm === "*" || norm === "?") return null;
  if (norm === "1-5" || norm === "mon-fri") return "工作日";
  if (norm === "0,6" || norm === "6,0" || norm === "6,7" || norm === "6-7" || norm === "sat,sun" || norm === "sun,sat") {
    return "周末";
  }
  const parts = norm.split(",").map((p) => p.trim()).filter(Boolean);
  const labels: string[] = [];
  for (const part of parts) {
    if (part.includes("-")) {
      const [s, e] = part.split("-");
      const sn = parseCronDowToken(s ?? "");
      const en = parseCronDowToken(e ?? "");
      if (sn !== null && en !== null) {
        labels.push(`${CRON_DOW_ZH[sn]}至${CRON_DOW_ZH[en]}`);
        continue;
      }
      return null;
    }
    const n = parseCronDowToken(part);
    if (n === null) return null;
    labels.push(CRON_DOW_ZH[n]!);
  }
  return labels.length > 0 ? `每周${labels.join("、")}` : null;
}

function formatCronHumanZh(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";

  const lower = trimmed.toLowerCase();
  if (lower === "@hourly") return "每小时";
  if (lower === "@daily" || lower === "@midnight") return "每天 00:00";
  if (lower === "@weekly") return "每周日 00:00";
  if (lower === "@monthly") return "每月 1 日 00:00";
  if (lower === "@yearly" || lower === "@annually") return "每年 1 月 1 日 00:00";

  const rawFields = trimmed.split(/\s+/);
  // Support standard 5-field cron (and 6-field with leading seconds)
  const fields = rawFields.length === 6 ? rawFields.slice(1) : rawFields;
  if (fields.length !== 5) return trimmed;

  const [minExpr, hourExpr, domExpr, monthExpr, dowExpr] = fields as [string, string, string, string, string];
  const isCronLike = fields.every((f) => /^[\d*,/?a-zA-Z-]+$/.test(f));
  if (!isCronLike) return trimmed;

  const domWild = domExpr === "*" || domExpr === "?";
  const monthWild = monthExpr === "*" || monthExpr === "?";
  const dowWild = dowExpr === "*" || dowExpr === "?";

  // Every minute / every N minutes
  if (minExpr === "*" && hourExpr === "*" && domWild && monthWild && dowWild) {
    return "每分钟";
  }
  if (/^\*\/(\d+)$/.test(minExpr) && hourExpr === "*" && domWild && monthWild && dowWild) {
    const n = Number(minExpr.slice(2));
    return n <= 1 ? "每分钟" : `每 ${n} 分钟`;
  }
  if (/^\*\/(\d+)$/.test(minExpr) && /^(\d+)-(\d+)$/.test(hourExpr) && domWild && monthWild) {
    const n = Number(minExpr.slice(2));
    const [, h1, h2] = /^(\d+)-(\d+)$/.exec(hourExpr)!;
    const prefix = dowWild ? "每天" : (formatCronDowZh(dowExpr) ?? "每天");
    return `${prefix} ${String(Number(h1)).padStart(2, "0")}:00-${String(Number(h2)).padStart(2, "0")}:00 每 ${n} 分钟`;
  }

  // Every N hours / every hour
  if (/^\d+$/.test(minExpr) && hourExpr === "*" && domWild && monthWild && dowWild) {
    const m = Number(minExpr);
    return m === 0 ? "每小时整点" : `每小时第 ${m} 分`;
  }
  if (/^\d+$/.test(minExpr) && /^\*\/(\d+)$/.test(hourExpr) && domWild && monthWild && dowWild) {
    const m = Number(minExpr);
    const h = Number(hourExpr.slice(2));
    if (h <= 1) return m === 0 ? "每小时整点" : `每小时第 ${m} 分`;
    return m === 0 ? `每 ${h} 小时` : `每 ${h} 小时第 ${m} 分`;
  }

  // Specific minute + specific hour(s)
  if (/^\d+$/.test(minExpr) && /^(\d+(,\d+)*)$/.test(hourExpr)) {
    const mm = String(Number(minExpr)).padStart(2, "0");
    const times = hourExpr
      .split(",")
      .map((h) => `${String(Number(h)).padStart(2, "0")}:${mm}`)
      .join("、");

    if (domWild && monthWild && dowWild) {
      return `每天 ${times}`;
    }
    if (domWild && monthWild && !dowWild) {
      const dowLabel = formatCronDowZh(dowExpr);
      if (dowLabel) return `${dowLabel} ${times}`;
    }
    if (!domWild && monthWild && dowWild) {
      if (/^\d+$/.test(domExpr)) {
        return `每月 ${Number(domExpr)} 日 ${times}`;
      }
      if (/^\*\/(\d+)$/.test(domExpr)) {
        const d = Number(domExpr.slice(2));
        return d <= 1 ? `每天 ${times}` : `每 ${d} 天 ${times}`;
      }
    }
    if (!domWild && !monthWild && dowWild && /^\d+$/.test(domExpr) && /^\d+$/.test(monthExpr)) {
      return `每年 ${Number(monthExpr)} 月 ${Number(domExpr)} 日 ${times}`;
    }
  }

  return trimmed;
}

function formatScriptLastRun(lastRunAt?: number | null): string {
  if (!lastRunAt) return "尚未运行";
  const d = new Date(lastRunAt);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

export function MobileMonthRoutinesTab({
  routines,
  scriptRoutines = [],
  nowMs,
  quotaCards = [],
  routineEnabledOverrides,
  routineLastRunOverrides,
  runningRoutineId,
  runningScriptRoutineId = null,
  scriptEnabledOverrides = {},
  scriptRunOverrides = {},
  scriptRunErrors = {},
  onRunRoutine,
  onToggleRoutine,
  onUpdateRoutineSchedule,
  onDeleteRoutine,
  onRunScriptRoutine,
  onToggleScriptRoutine,
  onOpenSubscriptionSheet,
}: MobileMonthRoutinesTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [monthCursor, setMonthCursor] = useState(() => ({
    year: today.getFullYear(),
    month: today.getMonth(),
  }));
  const [selectedDateKey, setSelectedDateKey] = useState<string>(() => toDateKey(startOfDay(new Date())));

  const resolvedRoutines = useMemo(
    () =>
      routines.map((rt, idx) => ({
        ...rt,
        enabled: routineEnabledOverrides[rt.id] ?? rt.enabled,
        lastRunAt: routineLastRunOverrides[rt.id] ?? rt.lastRunAt,
        color: ROUTINE_DOT_TONES[idx % ROUTINE_DOT_TONES.length]!,
      })),
    [routines, routineEnabledOverrides, routineLastRunOverrides],
  );

  const scheduledAiRoutines = useMemo(
    () => resolvedRoutines.filter((rt) => isScheduledRoutineItem(rt)),
    [resolvedRoutines],
  );
  const automationAiRoutines = useMemo(
    () => resolvedRoutines.filter((rt) => !isScheduledRoutineItem(rt)),
    [resolvedRoutines],
  );
  const scheduledScriptRoutines = useMemo(
    () => scriptRoutines.filter((sr) => isScheduledScriptRoutine(sr)),
    [scriptRoutines],
  );
  const automationScriptRoutines = useMemo(
    () => scriptRoutines.filter((sr) => !isScheduledScriptRoutine(sr)),
    [scriptRoutines],
  );
  const totalScheduledCount = scheduledAiRoutines.length + scheduledScriptRoutines.length;
  const totalAutomationCount = automationAiRoutines.length + automationScriptRoutines.length;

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
    const map = new Map<string, typeof scheduledAiRoutines>();
    for (const week of weeks) {
      for (const day of week.days) {
        const key = toDateKey(day);
        const matching = scheduledAiRoutines.filter((rt) => doesRoutineRunOnDate(rt, day));
        if (matching.length > 0) {
          map.set(key, matching);
        }
      }
    }
    return map;
  }, [weeks, scheduledAiRoutines]);

  const enabledScriptCountByDate = useMemo(() => {
    const map = new Map<string, number>();
    const enabledScripts = scheduledScriptRoutines.filter(
      (sr) => scriptEnabledOverrides[sr.id] ?? sr.enabled,
    );
    if (enabledScripts.length === 0) return map;
    for (const week of weeks) {
      for (const day of week.days) {
        let count = 0;
        for (const sr of enabledScripts) {
          const pseudo = {
            cronExpr: sr.schedule,
            scheduleLabel: sr.schedule,
          } as RoutineItem;
          if (doesRoutineRunOnDate(pseudo, day)) {
            count += 1;
          }
        }
        if (count > 0) {
          map.set(toDateKey(day), count);
        }
      }
    }
    return map;
  }, [weeks, scheduledScriptRoutines, scriptEnabledOverrides]);

  const shiftMonth = (delta: number) => {
    setMonthCursor((prev) => {
      const nextDate = new Date(prev.year, prev.month + delta, 1);
      const nextY = nextDate.getFullYear();
      const nextM = nextDate.getMonth();
      const isCurrentMonth = nextY === today.getFullYear() && nextM === today.getMonth();
      setSelectedDateKey(isCurrentMonth ? todayKey : toDateKey(nextDate));
      return { year: nextY, month: nextM };
    });
  };

  const jumpToToday = () => {
    setMonthCursor({ year: today.getFullYear(), month: today.getMonth() });
    setSelectedDateKey(todayKey);
  };

  const isCurrentMonth = monthCursor.year === today.getFullYear() && monthCursor.month === today.getMonth();

  const selectedDateObj = useMemo(() => fromDateKey(selectedDateKey), [selectedDateKey]);
  const selectedDayTitle = useMemo(() => {
    const wd = WEEKDAY_LABELS[(selectedDateObj.getDay() + 6) % 7];
    return `${selectedDateObj.getMonth() + 1}月${selectedDateObj.getDate()}日 · 周${wd}`;
  }, [selectedDateObj]);

  const selectedDayRoutines = routinesByDate.get(selectedDateKey) ?? [];
  const selectedDayMarkers = billingMarkersByDate.get(selectedDateKey) ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Apple-Calendar-Style Monthly Card */}
      <section
        style={{
          borderRadius: 18,
          background: "var(--m-surface)",
          border: "0.5px solid var(--m-border)",
          overflow: "hidden",
        }}
      >
        {/* Month Header */}
        <div
          style={{
            padding: "12px 12px 8px 14px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <span
              className="tp-tabular"
              style={{
                fontSize: 15.5,
                fontWeight: 500,
                letterSpacing: "-0.015em",
                color: "var(--m-ink)",
              }}
            >
              {monthCursor.year}年{monthCursor.month + 1}月
            </span>
            {(!isCurrentMonth || selectedDateKey !== todayKey) && (
              <button
                type="button"
                onClick={jumpToToday}
                className="tp-tap"
                style={{
                  height: 24,
                  minHeight: 24,
                  padding: "0 8px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-card-soft)",
                  color: "var(--m-ink-2)",
                  fontSize: 11,
                  fontWeight: 500,
                }}
              >
                今天
              </button>
            )}
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <button
              type="button"
              aria-label="上个月"
              onClick={() => shiftMonth(-1)}
              className="tp-tap"
              style={{
                width: 32,
                minWidth: 32,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: "var(--m-card-soft)",
                color: "var(--m-ink-2)",
              }}
            >
              <ChevronLeft size={15} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              aria-label="下个月"
              onClick={() => shiftMonth(1)}
              className="tp-tap"
              style={{
                width: 32,
                minWidth: 32,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: "var(--m-card-soft)",
                color: "var(--m-ink-2)",
              }}
            >
              <ChevronRight size={15} strokeWidth={1.9} />
            </button>
          </div>
        </div>

        {/* Weekday Header Row */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
            padding: "2px 8px 6px",
          }}
        >
          {WEEKDAY_LABELS.map((wd) => (
            <div
              key={wd}
              style={{
                textAlign: "center",
                fontSize: 11,
                fontWeight: 400,
                color: "var(--m-ink-3)",
              }}
            >
              {wd}
            </div>
          ))}
        </div>

        {/* Calendar Grid */}
        <div
          className="tp-hairline-t"
          style={{
            padding: "6px 8px 10px",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {weeks.map((week) => (
            <div
              key={week.weekKey}
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
                gap: 2,
              }}
            >
              {week.days.map((day) => {
                const key = toDateKey(day);
                const inMonth = day.getMonth() === monthCursor.month;
                const isToday = key === todayKey;
                const isSelected = key === selectedDateKey;
                const dayRts = inMonth ? (routinesByDate.get(key) ?? []) : [];
                const activeRoutineCount =
                  dayRts.filter((r) => r.enabled).length +
                  (inMonth ? (enabledScriptCountByDate.get(key) ?? 0) : 0);
                const billingMarkers = inMonth ? (billingMarkersByDate.get(key) ?? []) : [];
                const hasRenewal = billingMarkers.some((m) => m.kind === "renewal");
                const hasReset = billingMarkers.some((m) => m.kind === "reset");

                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      if (!inMonth) {
                        setMonthCursor({ year: day.getFullYear(), month: day.getMonth() });
                      }
                      setSelectedDateKey(key);
                    }}
                    style={{
                      height: 42,
                      border: "none",
                      borderRadius: 0,
                      background: "transparent",
                      padding: "2px 0",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 3,
                      cursor: "pointer",
                      opacity: inMonth ? 1 : 0.28,
                      WebkitTapHighlightColor: "transparent",
                    }}
                  >
                    <span
                      className="tp-tabular"
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 999,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 13,
                        fontWeight: isSelected ? 600 : isToday ? 650 : 400,
                        background: isSelected ? "var(--m-capsule-bg)" : "transparent",
                        color: isSelected
                          ? "var(--m-capsule-ink)"
                          : isToday
                            ? "var(--accent, #2563EB)"
                            : "var(--m-ink)",
                        border: "none",
                        transition: "background-color 140ms ease, color 140ms ease",
                      }}
                    >
                      {day.getDate()}
                    </span>

                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 3,
                        height: 5,
                      }}
                    >
                      {!isSelected && isToday && (
                        <span
                          title="今天"
                          style={{
                            width: 4,
                            height: 4,
                            borderRadius: 999,
                            background: "var(--accent, #2563EB)",
                          }}
                        />
                      )}
                      {activeRoutineCount > 0 && (
                        <span
                          style={{
                            width: 4,
                            height: 4,
                            borderRadius: 999,
                            background: "var(--m-ink)",
                            opacity: isSelected ? 0.9 : 0.72,
                          }}
                        />
                      )}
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
                          title="7天额度重置"
                          style={{
                            width: 4,
                            height: 4,
                            borderRadius: 999,
                            background: "var(--m-ink-3)",
                            opacity: 0.7,
                          }}
                        />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        {/* Inline Expandable Day Agenda Drawer */}
        <div
          className="tp-hairline-t"
          style={{
            background: "var(--m-card-soft)",
            padding: "11px 14px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span className="tp-tabular" style={{ fontSize: 13, fontWeight: 500, color: "var(--m-ink)" }}>
                {selectedDayTitle}
              </span>
              {selectedDateKey === todayKey && (
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 500,
                    padding: "1px 6px",
                    borderRadius: 999,
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                  }}
                >
                  今天
                </span>
              )}
            </div>
            <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
              {selectedDayRoutines.length + selectedDayMarkers.length > 0
                ? `${selectedDayRoutines.length + selectedDayMarkers.length} 项安排`
                : "空闲"}
            </span>
          </div>

          {selectedDayMarkers.length === 0 && selectedDayRoutines.length === 0 ? (
            <div
              style={{
                padding: "10px 0 4px",
                fontSize: 12.5,
                color: "var(--m-ink-3)",
                textAlign: "center",
              }}
            >
              当天暂无定时任务、续费或重置记录
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {/* Renewal & 7d Reset Rows */}
              {selectedDayMarkers.map((mk, idx) => (
                <button
                  key={`${mk.kind}-${mk.accountName}-${idx}`}
                  type="button"
                  onClick={() => onOpenSubscriptionSheet?.(mk.accountId ?? null)}
                  className="tp-tap"
                  style={{
                    width: "100%",
                    padding: "9px 11px",
                    borderRadius: 12,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    textAlign: "left",
                  }}
                >
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <span
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 8,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink-2)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {mk.kind === "renewal" ? <CreditCard size={12.5} /> : <RefreshCw size={12.5} />}
                    </span>
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 500,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {mk.accountName}
                    </span>
                  </div>
                  <span
                    className="tp-tabular"
                    style={{
                      fontSize: 12,
                      fontWeight: 400,
                      color: mk.isPast ? "var(--m-ink-3)" : "var(--m-ink-2)",
                      flexShrink: 0,
                    }}
                  >
                    {mk.shortStatus || mk.label}
                  </span>
                </button>
              ))}

              {/* Routines for Selected Day */}
              {selectedDayRoutines.map((rt) => {
                const timeValue = extractTimeHHMM(rt.scheduleLabel || rt.cronExpr);
                const isRunning = runningRoutineId === rt.id;
                return (
                  <div
                    key={rt.id}
                    style={{
                      padding: "9px 11px",
                      borderRadius: 12,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 999,
                          background: rt.color,
                          flexShrink: 0,
                          opacity: rt.enabled ? 1 : 0.4,
                        }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: "var(--m-ink)",
                            opacity: rt.enabled ? 1 : 0.5,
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
                            className="tp-tabular"
                            style={{
                              border: "0.5px solid var(--m-border)",
                              borderRadius: 6,
                              background: "var(--m-card-soft)",
                              color: "var(--m-ink)",
                              fontSize: 11,
                              fontWeight: 400,
                              padding: "1px 5px",
                              outline: "none",
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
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
                        <Play size={11.5} />
                      </button>
                      <Switch checked={rt.enabled} onChange={(checked) => onToggleRoutine(rt.id, checked)} />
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
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Unified Section 1: 定时任务 (All scheduled AI routines + scheduled script routines) */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "2px 2px 0" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12.5, fontWeight: 600, color: "var(--m-ink-2)" }}>
          <CalendarClock size={13} style={{ color: "var(--m-ink-3)" }} />
          <span>定时任务</span>
          <span className="tp-tabular" style={{ marginLeft: 2, color: "var(--m-ink-3)", fontWeight: 400 }}>
            {totalScheduledCount}
          </span>
        </span>
      </div>

      {totalScheduledCount === 0 ? (
        <div
          style={{
            padding: "24px 16px",
            borderRadius: 16,
            background: "var(--m-surface)",
            border: "0.5px solid var(--m-border)",
            textAlign: "center",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 6,
            color: "var(--m-ink-3)",
            fontSize: 13,
          }}
        >
          <CalendarClock size={18} style={{ opacity: 0.65 }} />
          <span>暂无定时任务</span>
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
          {scheduledAiRoutines.map((rt, idx) => {
            const humanSchedule = formatCronHumanZh(rt.scheduleLabel || rt.cronExpr);
            const timeLabel = getRoutineTimeLabel(rt) || extractTimeHHMM(rt.scheduleLabel || rt.cronExpr);
            const showSeparateTime = Boolean(timeLabel && !humanSchedule.includes(timeLabel));
            const isRunning = runningRoutineId === rt.id;

            return (
              <div
                key={`ai-${rt.id}`}
                className={idx > 0 ? "tp-hairline-t" : undefined}
                style={{
                  padding: "11px 14px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  opacity: rt.enabled ? 1 : 0.54,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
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
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 500,
                          color: "var(--m-ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {rt.name}
                      </span>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 600,
                          padding: "1px 5.5px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-2)",
                          flexShrink: 0,
                        }}
                      >
                        AI
                      </span>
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
                      {showSeparateTime ? (
                        <>
                          <span style={{ fontWeight: 500, color: "var(--m-ink-2)" }}>{timeLabel}</span>
                          <span>·</span>
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {humanSchedule}
                          </span>
                        </>
                      ) : (
                        <span
                          style={{
                            fontWeight: 500,
                            color: "var(--m-ink-2)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {humanSchedule || timeLabel}
                        </span>
                      )}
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

          {scheduledScriptRoutines.map((sr, idx) => {
            const enabled = scriptEnabledOverrides[sr.id] ?? sr.enabled;
            const runOv = scriptRunOverrides[sr.id];
            const lastRunAt = runOv?.lastRunAt ?? sr.lastRunAt;
            const lastExitCode = runOv?.lastExitCode !== undefined ? runOv.lastExitCode : sr.lastExitCode;
            const lastOutputSnippet =
              runOv?.lastOutputSnippet !== undefined ? runOv.lastOutputSnippet : sr.lastOutputSnippet;
            const isRunning = runningScriptRoutineId === sr.id;
            const runError = scriptRunErrors[sr.id];
            const hasExit = lastExitCode !== null && lastExitCode !== undefined;
            const exitOk = lastExitCode === 0;
            const description = (sr as { description?: string | null }).description;
            const showDivider = scheduledAiRoutines.length > 0 || idx > 0;

            return (
              <div
                key={`script-${sr.id}`}
                className={showDivider ? "tp-hairline-t" : undefined}
                style={{
                  padding: "12px 14px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  opacity: enabled ? 1 : 0.56,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 500,
                          color: "var(--m-ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {sr.name}
                      </span>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 600,
                          padding: "1px 5.5px",
                          borderRadius: 999,
                          background: "rgba(16, 185, 129, 0.12)",
                          color: "#059669",
                          flexShrink: 0,
                        }}
                      >
                        脚本
                      </span>
                    </div>
                    <div
                      className="tp-tabular"
                      style={{
                        marginTop: 3,
                        fontSize: 11.5,
                        color: "var(--m-ink-3)",
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <span title={sr.schedule} style={{ fontWeight: 500, color: "var(--m-ink-2)" }}>
                        {formatCronHumanZh(sr.schedule)}
                      </span>
                      <span>·</span>
                      <span>上次：{formatScriptLastRun(lastRunAt)}</span>
                      {hasExit ? (
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                            fontFamily: "ui-monospace, monospace",
                            fontSize: 10.5,
                            fontWeight: 600,
                            color: exitOk ? "#059669" : "#DC2626",
                          }}
                        >
                          {exitOk ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
                          exit {lastExitCode}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    {onRunScriptRoutine ? (
                      <button
                        type="button"
                        aria-label="立即运行"
                        disabled={isRunning}
                        onClick={() => void onRunScriptRoutine(sr.id)}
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
                    ) : null}
                    {onToggleScriptRoutine ? (
                      <Switch
                        checked={enabled}
                        onChange={(checked) => onToggleScriptRoutine(sr.id, checked)}
                      />
                    ) : null}
                  </div>
                </div>

                {description ? (
                  <div style={{ fontSize: 12, color: "var(--m-ink-3)", lineHeight: 1.45 }}>
                    {description}
                  </div>
                ) : null}

                <div
                  style={{
                    fontFamily: "ui-monospace, monospace",
                    fontSize: 11.5,
                    color: "var(--m-ink-2)",
                    background: "var(--m-subtle)",
                    borderRadius: 8,
                    padding: "6px 9px",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  $ {sr.command}
                </div>

                {runError ? (
                  <div
                    role="alert"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      fontSize: 11.5,
                      color: "#DC2626",
                    }}
                  >
                    <XCircle size={12} />
                    运行失败：{runError}
                  </div>
                ) : null}

                {lastOutputSnippet ? (
                  <pre
                    style={{
                      margin: 0,
                      fontFamily: "ui-monospace, monospace",
                      fontSize: 11,
                      lineHeight: 1.45,
                      color: "var(--m-ink-2)",
                      background: "var(--m-canvas)",
                      border: "0.5px solid var(--m-border)",
                      borderRadius: 8,
                      padding: "6px 9px",
                      maxHeight: 88,
                      overflow: "auto",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {lastOutputSnippet}
                  </pre>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* Unified Section 2: 自动化 (All non-scheduled event/email/manual items) */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "6px 2px 0",
        }}
      >
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            fontSize: 12.5,
            fontWeight: 600,
            color: "var(--m-ink-2)",
          }}
        >
          <Zap size={13} style={{ color: "var(--m-ink-3)" }} />
          <span>自动化</span>
          <span className="tp-tabular" style={{ marginLeft: 2, color: "var(--m-ink-3)", fontWeight: 400 }}>
            {totalAutomationCount}
          </span>
        </span>
      </div>

      {totalAutomationCount === 0 ? (
        <div
          style={{
            padding: "20px 16px",
            borderRadius: 16,
            background: "var(--m-surface)",
            border: "0.5px solid var(--m-border)",
            textAlign: "center",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 5,
            color: "var(--m-ink-3)",
            fontSize: 12.5,
          }}
        >
          <Zap size={16} style={{ opacity: 0.6 }} />
          <span>暂无事件、邮件或手动触发的自动化</span>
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
          {automationAiRoutines.map((rt, idx) => {
            const isRunning = runningRoutineId === rt.id;
            return (
              <div
                key={`auto-ai-${rt.id}`}
                className={idx > 0 ? "tp-hairline-t" : undefined}
                style={{
                  padding: "11px 14px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  opacity: rt.enabled ? 1 : 0.54,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: 14,
                        fontWeight: 500,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {rt.name}
                    </span>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        padding: "1px 5.5px",
                        borderRadius: 999,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink-2)",
                        flexShrink: 0,
                      }}
                    >
                      AI
                    </span>
                  </div>
                  <div
                    style={{
                      marginTop: 2,
                      fontSize: 11.5,
                      color: "var(--m-ink-3)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {formatCronHumanZh(rt.scheduleLabel) || "事件 / 手动触发"}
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

          {automationScriptRoutines.map((sr, idx) => {
            const enabled = scriptEnabledOverrides[sr.id] ?? sr.enabled;
            const runOv = scriptRunOverrides[sr.id];
            const lastRunAt = runOv?.lastRunAt ?? sr.lastRunAt;
            const isRunning = runningScriptRoutineId === sr.id;
            const showDivider = automationAiRoutines.length > 0 || idx > 0;
            return (
              <div
                key={`auto-script-${sr.id}`}
                className={showDivider ? "tp-hairline-t" : undefined}
                style={{
                  padding: "11px 14px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  opacity: enabled ? 1 : 0.56,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: 14,
                        fontWeight: 500,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {sr.name}
                    </span>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        padding: "1px 5.5px",
                        borderRadius: 999,
                        background: "rgba(16, 185, 129, 0.12)",
                        color: "#059669",
                        flexShrink: 0,
                      }}
                    >
                      脚本
                    </span>
                  </div>
                  <div
                    className="tp-tabular"
                    style={{
                      marginTop: 2,
                      fontSize: 11.5,
                      color: "var(--m-ink-3)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    手动触发 · 上次：{formatScriptLastRun(lastRunAt)}
                  </div>
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                  {onRunScriptRoutine ? (
                    <button
                      type="button"
                      aria-label="立即运行"
                      disabled={isRunning}
                      onClick={() => void onRunScriptRoutine(sr.id)}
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
                  ) : null}
                  {onToggleScriptRoutine ? (
                    <Switch
                      checked={enabled}
                      onChange={(checked) => onToggleScriptRoutine(sr.id, checked)}
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
