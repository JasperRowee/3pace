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
  History,
  Play,
  RefreshCw,
  Trash2,
  X,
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
  const [automationSubTab, setAutomationSubTab] = useState<"scheduled" | "events" | "history">("scheduled");
  const [inspectTarget, setInspectTarget] = useState<
    | { kind: "ai"; id: string }
    | { kind: "script"; id: string }
    | null
  >(null);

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

      {/* Unified 3-Tab Automation Switcher: 定时任务 | 事件触发 | 运行记录 */}
      <div
        className="tp-capsule-strip"
        style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }}
      >
        {(
          [
            { id: "scheduled" as const, label: "定时任务", count: totalScheduledCount, Icon: CalendarClock },
            { id: "events" as const, label: "事件触发", count: totalAutomationCount, Icon: Zap },
            {
              id: "history" as const,
              label: "运行记录",
              count:
                resolvedRoutines.filter((r) => Boolean(r.lastRunAt)).length +
                scriptRoutines.filter((s) => Boolean(scriptRunOverrides[s.id]?.lastRunAt ?? s.lastRunAt)).length,
              Icon: History,
            },
          ] as const
        ).map(({ id, label, count, Icon }) => {
          const active = automationSubTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setAutomationSubTab(id)}
              className={`tp-capsule-pill ${active ? "is-active" : ""}`}
              style={{
                justifyContent: "center",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 12,
              }}
            >
              <Icon size={12} strokeWidth={1.85} />
              <span>{label}</span>
              {count > 0 && (
                <span className="tp-tabular" style={{ fontSize: 10.5, opacity: active ? 0.72 : 0.65 }}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: 定时任务 — Ultra-Simple: Title + compact schedule label + toggle switch */}
      {automationSubTab === "scheduled" &&
        (totalScheduledCount === 0 ? (
          <div
            style={{
              padding: "28px 16px",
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
            <CalendarClock size={18} style={{ opacity: 0.6 }} />
            <span>暂无定时任务</span>
          </div>
        ) : (
          <div
            style={{
              borderRadius: 16,
              background: "var(--m-surface)",
              border: "0.5px solid var(--m-border)",
              overflow: "hidden",
            }}
          >
            {scheduledAiRoutines.map((rt, idx) => {
              const compactLabel =
                formatCronHumanZh(rt.scheduleLabel || rt.cronExpr) ||
                getRoutineTimeLabel(rt) ||
                extractTimeHHMM(rt.scheduleLabel || rt.cronExpr);
              return (
                <div
                  key={`ai-${rt.id}`}
                  className={idx > 0 ? "tp-hairline-t" : undefined}
                  onClick={() => setInspectTarget({ kind: "ai", id: rt.id })}
                  style={{
                    padding: "12px 14px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    cursor: "pointer",
                    opacity: rt.enabled ? 1 : 0.52,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 14.5,
                        fontWeight: 550,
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
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {compactLabel}
                    </div>
                  </div>
                  <div onClick={(e) => e.stopPropagation()} style={{ flexShrink: 0 }}>
                    <Switch checked={rt.enabled} onChange={(checked) => onToggleRoutine(rt.id, checked)} />
                  </div>
                </div>
              );
            })}

            {scheduledScriptRoutines.map((sr, idx) => {
              const enabled = scriptEnabledOverrides[sr.id] ?? sr.enabled;
              const showDivider = scheduledAiRoutines.length > 0 || idx > 0;
              return (
                <div
                  key={`script-${sr.id}`}
                  className={showDivider ? "tp-hairline-t" : undefined}
                  onClick={() => setInspectTarget({ kind: "script", id: sr.id })}
                  style={{
                    padding: "12px 14px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    cursor: "pointer",
                    opacity: enabled ? 1 : 0.52,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 14.5,
                        fontWeight: 550,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {sr.name}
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
                      {formatCronHumanZh(sr.schedule) || "定时执行"}
                    </div>
                  </div>
                  {onToggleScriptRoutine ? (
                    <div onClick={(e) => e.stopPropagation()} style={{ flexShrink: 0 }}>
                      <Switch
                        checked={enabled}
                        onChange={(checked) => onToggleScriptRoutine(sr.id, checked)}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}

      {/* TAB 2: 事件触发 — Ultra-Simple: Title + compact trigger label + toggle switch */}
      {automationSubTab === "events" &&
        (totalAutomationCount === 0 ? (
          <div
            style={{
              padding: "28px 16px",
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
            <Zap size={18} style={{ opacity: 0.6 }} />
            <span>暂无事件触发任务</span>
          </div>
        ) : (
          <div
            style={{
              borderRadius: 16,
              background: "var(--m-surface)",
              border: "0.5px solid var(--m-border)",
              overflow: "hidden",
            }}
          >
            {automationAiRoutines.map((rt, idx) => (
              <div
                key={`auto-ai-${rt.id}`}
                className={idx > 0 ? "tp-hairline-t" : undefined}
                onClick={() => setInspectTarget({ kind: "ai", id: rt.id })}
                style={{
                  padding: "12px 14px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  cursor: "pointer",
                  opacity: rt.enabled ? 1 : 0.52,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 14.5,
                      fontWeight: 550,
                      color: "var(--m-ink)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {rt.name}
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
                    {formatCronHumanZh(rt.scheduleLabel) || "事件触发"}
                  </div>
                </div>
                <div onClick={(e) => e.stopPropagation()} style={{ flexShrink: 0 }}>
                  <Switch checked={rt.enabled} onChange={(checked) => onToggleRoutine(rt.id, checked)} />
                </div>
              </div>
            ))}

            {automationScriptRoutines.map((sr, idx) => {
              const enabled = scriptEnabledOverrides[sr.id] ?? sr.enabled;
              const showDivider = automationAiRoutines.length > 0 || idx > 0;
              return (
                <div
                  key={`auto-script-${sr.id}`}
                  className={showDivider ? "tp-hairline-t" : undefined}
                  onClick={() => setInspectTarget({ kind: "script", id: sr.id })}
                  style={{
                    padding: "12px 14px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    cursor: "pointer",
                    opacity: enabled ? 1 : 0.52,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 14.5,
                        fontWeight: 550,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {sr.name}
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
                      手动 / 事件触发
                    </div>
                  </div>
                  {onToggleScriptRoutine ? (
                    <div onClick={(e) => e.stopPropagation()} style={{ flexShrink: 0 }}>
                      <Switch
                        checked={enabled}
                        onChange={(checked) => onToggleScriptRoutine(sr.id, checked)}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}

      {/* TAB 3: 运行记录 — Clean chronological run log */}
      {automationSubTab === "history" && (() => {
        const historyEntries: Array<{
          key: string;
          kind: "ai" | "script";
          id: string;
          title: string;
          lastRunAt: number;
          statusOk?: boolean;
          snippet?: string | null;
        }> = [
          ...resolvedRoutines
            .filter((rt) => Boolean(rt.lastRunAt))
            .map((rt) => ({
              key: `hist-ai-${rt.id}`,
              kind: "ai" as const,
              id: rt.id,
              title: rt.name,
              lastRunAt: rt.lastRunAt!,
              statusOk: true,
              snippet: rt.scheduleLabel || null,
            })),
          ...scriptRoutines
            .map((sr) => {
              const runOv = scriptRunOverrides[sr.id];
              const lastRunAt = runOv?.lastRunAt ?? sr.lastRunAt;
              if (!lastRunAt) return null;
              const exitCode = runOv?.lastExitCode !== undefined ? runOv.lastExitCode : sr.lastExitCode;
              return {
                key: `hist-script-${sr.id}`,
                kind: "script" as const,
                id: sr.id,
                title: sr.name,
                lastRunAt,
                statusOk: exitCode === null || exitCode === undefined ? true : exitCode === 0,
                snippet: runOv?.lastOutputSnippet ?? sr.lastOutputSnippet ?? null,
              };
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x)),
        ].sort((a, b) => b.lastRunAt - a.lastRunAt);

        if (historyEntries.length === 0) {
          return (
            <div
              style={{
                padding: "28px 16px",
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
              <History size={18} style={{ opacity: 0.6 }} />
              <span>暂无运行记录</span>
            </div>
          );
        }

        return (
          <div
            style={{
              borderRadius: 16,
              background: "var(--m-surface)",
              border: "0.5px solid var(--m-border)",
              overflow: "hidden",
            }}
          >
            {historyEntries.map((entry, idx) => (
              <button
                key={entry.key}
                type="button"
                onClick={() => setInspectTarget({ kind: entry.kind, id: entry.id })}
                className={idx > 0 ? "tp-hairline-t" : undefined}
                style={{
                  width: "100%",
                  padding: "11px 14px",
                  borderLeft: "none",
                  borderRight: "none",
                  borderBottom: "none",
                  borderTop: idx > 0 ? undefined : "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 14,
                      fontWeight: 550,
                      color: "var(--m-ink)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {entry.title}
                  </div>
                  <div className="tp-tabular" style={{ marginTop: 2, fontSize: 11.5, color: "var(--m-ink-3)" }}>
                    {formatScriptLastRun(entry.lastRunAt)}
                  </div>
                </div>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 11,
                    fontWeight: 550,
                    color: entry.statusOk ? "#059669" : "#DC2626",
                    flexShrink: 0,
                  }}
                >
                  {entry.statusOk ? <CheckCircle2 size={12.5} /> : <XCircle size={12.5} />}
                  <span>{entry.statusOk ? "成功" : "异常"}</span>
                </span>
              </button>
            ))}
          </div>
        );
      })()}

      {/* Tap-to-Inspect Detail Drawer (keeps list ultra-clean while preserving full details/logs/actions) */}
      {inspectTarget && (() => {
        const aiItem =
          inspectTarget.kind === "ai"
            ? resolvedRoutines.find((r) => r.id === inspectTarget.id) ?? null
            : null;
        const scriptItem =
          inspectTarget.kind === "script"
            ? scriptRoutines.find((s) => s.id === inspectTarget.id) ?? null
            : null;
        if (!aiItem && !scriptItem) return null;

        const isAi = Boolean(aiItem);
        const title = aiItem?.name ?? scriptItem?.name ?? "";
        const enabled = aiItem
          ? aiItem.enabled
          : scriptEnabledOverrides[scriptItem!.id] ?? scriptItem!.enabled;
        const scheduleHuman = aiItem
          ? formatCronHumanZh(aiItem.scheduleLabel || aiItem.cronExpr) || "事件触发"
          : formatCronHumanZh(scriptItem!.schedule) || "手动 / 事件触发";
        const runOv = scriptItem ? scriptRunOverrides[scriptItem.id] : undefined;
        const lastRunAt = aiItem ? aiItem.lastRunAt : (runOv?.lastRunAt ?? scriptItem?.lastRunAt);
        const lastExitCode = scriptItem
          ? (runOv?.lastExitCode !== undefined ? runOv.lastExitCode : scriptItem.lastExitCode)
          : null;
        const lastOutput = scriptItem
          ? (runOv?.lastOutputSnippet !== undefined ? runOv.lastOutputSnippet : scriptItem.lastOutputSnippet)
          : null;
        const runError = scriptItem ? scriptRunErrors[scriptItem.id] : undefined;
        const isRunning = aiItem
          ? runningRoutineId === aiItem.id
          : runningScriptRoutineId === scriptItem?.id;

        return (
          <div className="tp-sheet-backdrop" onClick={() => setInspectTarget(null)} style={{ zIndex: 130 }}>
            <div
              className="tp-sheet tp-safe-bottom"
              onClick={(e) => e.stopPropagation()}
              style={{ maxHeight: "76vh", display: "flex", flexDirection: "column" }}
            >
              <div className="tp-sheet-handle" />
              <div
                className="tp-hairline-b"
                style={{
                  padding: "8px 16px 12px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 15.5, fontWeight: 650, color: "var(--m-ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {title}
                  </div>
                  <div className="tp-tabular" style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2 }}>
                    {scheduleHuman} · 上次运行：{formatScriptLastRun(lastRunAt)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectTarget(null)}
                  aria-label="关闭详情"
                  className="tp-tap"
                  style={{
                    width: 30,
                    minWidth: 30,
                    height: 30,
                    minHeight: 30,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                  }}
                >
                  <X size={15} />
                </button>
              </div>

              <div className="tp-scroll-y" style={{ padding: "14px 16px 20px", display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ fontSize: 13, fontWeight: 550, color: "var(--m-ink)" }}>启用状态</span>
                  <Switch
                    checked={enabled}
                    onChange={(checked) => {
                      if (aiItem) onToggleRoutine(aiItem.id, checked);
                      else if (scriptItem && onToggleScriptRoutine) onToggleScriptRoutine(scriptItem.id, checked);
                    }}
                  />
                </div>

                {aiItem?.prompt && (
                  <div
                    style={{
                      padding: "10px 12px",
                      borderRadius: 12,
                      background: "var(--m-card-soft)",
                      border: "0.5px solid var(--m-border)",
                      fontSize: 12.5,
                      color: "var(--m-ink-2)",
                      lineHeight: 1.55,
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {aiItem.prompt}
                  </div>
                )}

                {scriptItem?.command && (
                  <div
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: 12,
                      color: "var(--m-ink-2)",
                      background: "var(--m-subtle)",
                      borderRadius: 10,
                      padding: "9px 11px",
                      wordBreak: "break-all",
                    }}
                  >
                    $ {scriptItem.command}
                  </div>
                )}

                {runError && (
                  <div style={{ fontSize: 12, color: "#DC2626" }}>运行失败：{runError}</div>
                )}

                {lastExitCode !== null && lastExitCode !== undefined && (
                  <div style={{ fontSize: 12, color: lastExitCode === 0 ? "#059669" : "#DC2626", fontWeight: 550 }}>
                    上次退出码：exit {lastExitCode}
                  </div>
                )}

                {lastOutput && (
                  <pre
                    style={{
                      margin: 0,
                      fontFamily: "var(--font-mono)",
                      fontSize: 11.5,
                      lineHeight: 1.5,
                      color: "var(--m-ink-2)",
                      background: "var(--m-card-soft)",
                      border: "0.5px solid var(--m-border)",
                      borderRadius: 10,
                      padding: "9px 11px",
                      maxHeight: 180,
                      overflow: "auto",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {lastOutput}
                  </pre>
                )}

                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
                  {(isAi || onRunScriptRoutine) && (
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => {
                        if (aiItem) void onRunRoutine(aiItem.id);
                        else if (scriptItem && onRunScriptRoutine) void onRunScriptRoutine(scriptItem.id);
                      }}
                      className="tp-tap"
                      style={{
                        flex: 1,
                        height: 38,
                        minHeight: 38,
                        borderRadius: 12,
                        border: "none",
                        background: "var(--m-capsule-bg)",
                        color: "var(--m-capsule-ink)",
                        fontSize: 13,
                        fontWeight: 600,
                        gap: 6,
                        opacity: isRunning ? 0.6 : 1,
                      }}
                    >
                      <Play size={13} />
                      <span>{isRunning ? "运行中…" : "立即运行"}</span>
                    </button>
                  )}
                  {aiItem && (
                    <button
                      type="button"
                      onClick={() => {
                        onDeleteRoutine(aiItem.id);
                        setInspectTarget(null);
                      }}
                      className="tp-tap"
                      style={{
                        height: 38,
                        minHeight: 38,
                        padding: "0 14px",
                        borderRadius: 12,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "#DC2626",
                        fontSize: 13,
                        fontWeight: 550,
                        gap: 5,
                      }}
                    >
                      <Trash2 size={13} />
                      <span>删除</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
