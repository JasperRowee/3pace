import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Play,
  Plus,
  X,
} from "lucide-react";
import type { MobileApiClient, MobilePlanItem } from "../api.ts";
import { MobileRootHeader, type ConnectionState } from "../MobileHeader.tsx";

export interface PlansTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  connectionState?: ConnectionState;
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  onToggleRoutineLocal: (routineId: string, enabled: boolean) => void;
  onMarkRoutineRanLocal: (routineId: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenMe?: () => void;
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const DOT_PALETTE = ["#18181B", "#2563EB", "#059669", "#D97706", "#7C3AED"];
const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 16px))";

function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getMonday(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = copy.getDay(); // 0=Sun
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

function addDays(d: Date, delta: number): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() + delta);
  return copy;
}

function formatMonthTitle(d: Date): string {
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

function formatDayHeadline(d: Date): string {
  const wd = WEEKDAYS[d.getDay() === 0 ? 6 : d.getDay() - 1];
  return `${d.getMonth() + 1}月${d.getDate()}日 · 周${wd}`;
}

/** Determine whether a recurring routine applies on a given calendar day */
function routineOccursOnDate(
  routine: { schedule?: string; enabled?: boolean },
  date: Date,
  enabled: boolean,
): boolean {
  if (!enabled) return false;
  const sched = (routine.schedule || "").trim().toLowerCase();
  if (!sched) return true;
  // Standard 5-field cron: min hour dom month dow
  const parts = sched.split(/\s+/);
  if (parts.length >= 5) {
    const dom = parts[2]!;
    const dow = parts[4]!;
    if (dom !== "*" && !dom.split(",").includes(String(date.getDate()))) return false;
    if (dow !== "*") {
      const jsDow = date.getDay(); // 0=Sun..6=Sat
      const allowed = dow.split(",").map((s) => Number(s) % 7);
      if (!allowed.includes(jsDow)) return false;
    }
    return true;
  }
  return true;
}

function formatRoutineScheduleShort(schedule?: string): string {
  if (!schedule) return "定时任务";
  const parts = schedule.trim().split(/\s+/);
  if (parts.length >= 5) {
    const min = parts[0]!.padStart(2, "0");
    const hr = parts[1]!.padStart(2, "0");
    if (/^\d+$/.test(parts[0]!) && /^\d+$/.test(parts[1]!)) {
      if (parts[4] === "*" && parts[2] === "*") return `每天 ${hr}:${min}`;
      return `${hr}:${min}`;
    }
  }
  return schedule;
}

export function PlansTab({
  snapshot,
  api,
  connectionState,
  routineEnabledOverrides,
  onToggleRoutineLocal,
  onMarkRoutineRanLocal,
  onOpenMe,
}: PlansTabProps) {
  const today = useMemo(() => new Date(), []);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [mode, setMode] = useState<"week" | "month">("week");
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [monthCursor, setMonthCursor] = useState<Date>(
    () => new Date(today.getFullYear(), today.getMonth(), 1),
  );
  // Rhythm 3D Flip Card state: stores tapped date + exact source bounding rect for true 180° 2-sided flip!
  const [flipState, setFlipState] = useState<{
    date: Date;
    rect: { left: number; top: number; width: number; height: number };
    expanded: boolean;
  } | null>(null);

  const openFlipCard = (date: Date, el: HTMLButtonElement) => {
    const r = el.getBoundingClientRect();
    setFlipState({
      date,
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      expanded: false,
    });
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setFlipState((cur) => (cur ? { ...cur, expanded: true } : null));
      });
    });
  };

  const closeFlipCard = () => {
    setFlipState((cur) => (cur ? { ...cur, expanded: false } : null));
    window.setTimeout(() => {
      setFlipState((cur) => (cur && !cur.expanded ? null : cur));
    }, 360);
  };

  const [plans, setPlans] = useState<MobilePlanItem[]>([]);
  const [quickTitle, setQuickTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);

  const loadPlans = useCallback(async () => {
    try {
      const res = await api.fetchPlans();
      if (Array.isArray(res)) setPlans(res);
    } catch {
      // ignore offline
    }
  }, [api]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const routines = useMemo(() => {
    const aiRoutines = (snapshot.routines ?? []).map((r, idx) => {
      const rExt = r as typeof r & { schedule?: string; scheduleLabel?: string; cronExpr?: string };
      return {
        id: r.id,
        name: r.name,
        schedule: rExt.scheduleLabel || rExt.schedule || rExt.cronExpr || "每天",
        kind: "routine" as const,
        effectiveEnabled:
          routineEnabledOverrides[r.id] !== undefined ? routineEnabledOverrides[r.id]! : r.enabled,
        dotColor: DOT_PALETTE[idx % DOT_PALETTE.length]!,
      };
    });
    const scriptList = (snapshot.scriptRoutines ?? []).map((sr, idx) => {
      const srExt = sr as typeof sr & { title?: string; schedule?: string; cron?: string; cronExpr?: string; scheduleLabel?: string };
      return {
        id: sr.id,
        name: sr.name || srExt.title || "脚本巡检",
        schedule: srExt.scheduleLabel || srExt.schedule || srExt.cronExpr || srExt.cron || "每天 08:00",
        kind: "script" as const,
        effectiveEnabled:
          routineEnabledOverrides[sr.id] !== undefined
            ? routineEnabledOverrides[sr.id]!
            : sr.enabled !== false,
        dotColor: DOT_PALETTE[(idx + 1) % DOT_PALETTE.length]!,
      };
    });
    return [...aiRoutines, ...scriptList];
  }, [snapshot, routineEnabledOverrides]);

  const plansByDateKey = useMemo(() => {
    const m = new Map<string, MobilePlanItem[]>();
    for (const p of plans) {
      const key =
        (p as { dueDate?: string | null; dateKey?: string | null }).dueDate?.slice(0, 10) ||
        (p as { dateKey?: string | null }).dateKey ||
        todayKey;
      const arr = m.get(key);
      if (arr) arr.push(p);
      else m.set(key, [p]);
    }
    return m;
  }, [plans, todayKey]);

  const getDotsForDate = useCallback(
    (d: Date): string[] => {
      const key = toDateKey(d);
      const dots: string[] = [];
      const dayPlans = plansByDateKey.get(key) ?? [];
      for (const p of dayPlans) {
        if (dots.length >= 3) break;
        dots.push(p.status === "done" ? "#A1A1AA" : "#18181B");
      }
      for (const r of routines) {
        if (dots.length >= 3) break;
        if (routineOccursOnDate(r, d, r.effectiveEnabled)) {
          dots.push(r.dotColor);
        }
      }
      return dots;
    },
    [plansByDateKey, routines],
  );

  // Week days for Week View
  const weekDays = useMemo(() => {
    const mon = getMonday(selectedDate);
    return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  }, [selectedDate]);

  // Month grid slots for Rhythm Month Flip View
  const monthSlots = useMemo<Array<Date | null>>(() => {
    const year = monthCursor.getFullYear();
    const month = monthCursor.getMonth();
    const first = new Date(year, month, 1);
    const leading = first.getDay() === 0 ? 6 : first.getDay() - 1;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<Date | null> = Array.from({ length: leading }, () => null);
    for (let day = 1; day <= daysInMonth; day++) {
      cells.push(new Date(year, month, day));
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [monthCursor]);

  const handleTogglePlan = async (plan: MobilePlanItem) => {
    const nextStatus = plan.status === "done" ? "todo" : "done";
    setPlans((prev) =>
      prev.map((p) => (p.id === plan.id ? { ...p, status: nextStatus } : p)),
    );
    try {
      await api.patchPlan(plan.id, { status: nextStatus });
    } catch {
      // ignore
    }
  };

  const handleQuickAdd = async (targetDate: Date) => {
    const title = quickTitle.trim();
    if (!title || adding) return;
    setAdding(true);
    const dueTs = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 9, 0, 0).getTime();
    const optimistic: MobilePlanItem = {
      id: `local_${Date.now()}`,
      title,
      priority: "normal",
      status: "todo",
      dueAt: dueTs,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setPlans((prev) => [optimistic, ...prev]);
    setQuickTitle("");
    try {
      await api.createPlan({ title, dueAt: dueTs, priority: "normal" });
      await loadPlans();
    } finally {
      setAdding(false);
    }
  };

  const handleToggleRoutine = async (routineId: string, currentEnabled: boolean) => {
    const next = !currentEnabled;
    onToggleRoutineLocal(routineId, next);
    try {
      if (typeof api.toggleRoutine === "function") {
        await api.toggleRoutine(routineId, next);
      }
    } catch {
      // ignore
    }
  };

  const handleRunRoutineNow = async (routineId: string) => {
    if (runningRoutineId) return;
    setRunningRoutineId(routineId);
    onMarkRoutineRanLocal(routineId);
    try {
      await api.runRoutine(routineId);
    } finally {
      setTimeout(() => setRunningRoutineId(null), 700);
    }
  };

  const renderDayItems = (date: Date, compact = false, focus: "plans" | "tasks" = "plans") => {
    const key = toDateKey(date);
    const dayPlans = plansByDateKey.get(key) ?? [];
    const dayRoutines = routines.filter((r) => routineOccursOnDate(r, date, true));
    const showPlans = focus === "plans" || dayPlans.length > 0;
    const showRoutines = focus === "tasks" || dayRoutines.length > 0;

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: compact ? 8 : 10 }}>
        {/* Todos / Personal Plans */}
        {showPlans && dayPlans.map((plan) => {
          const done = plan.status === "done";
          return (
            <button
              key={plan.id}
              type="button"
              onClick={() => void handleTogglePlan(plan)}
              className="tp-tap"
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                gap: 11,
                padding: compact ? "10px 12px" : "12px 14px",
                borderRadius: 14,
                border: "none",
                background: "#FFFFFF",
                boxShadow: "0 2px 10px rgba(15,23,42,0.045), 0 0.5px 2px rgba(15,23,42,0.03)",
                textAlign: "left",
              }}
            >
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 999,
                  border: done ? "none" : "1.5px solid #D4D4D8",
                  background: done ? "#18181B" : "transparent",
                  color: "#FFFFFF",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                {done && <Check size={12} strokeWidth={2.5} />}
              </span>
              <span
                style={{
                  flex: 1,
                  fontSize: 13.5,
                  fontWeight: 500,
                  color: done ? "#A1A1AA" : "#18181B",
                  textDecoration: done ? "line-through" : "none",
                }}
              >
                {plan.title}
              </span>
            </button>
          );
        })}

        {/* Scheduled Routines / Tasks */}
        {showRoutines && dayRoutines.length > 0 && (
          <>
            {focus === "plans" && dayPlans.length > 0 && (
              <div style={{ fontSize: 11, fontWeight: 600, color: "#A1A1AA", padding: "4px 2px 0" }}>
                定时任务 · {dayRoutines.length}
              </div>
            )}
            {dayRoutines.map((r) => (
          <div
            key={r.id}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              padding: compact ? "10px 12px" : "12px 14px",
              borderRadius: 14,
              background: "#FFFFFF",
              boxShadow: "0 2px 10px rgba(15,23,42,0.045), 0 0.5px 2px rgba(15,23,42,0.03)",
              opacity: r.effectiveEnabled ? 1 : 0.5,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 999,
                  background: r.effectiveEnabled ? r.dotColor : "#D4D4D8",
                  flexShrink: 0,
                }}
              />
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 13.5,
                    fontWeight: 550,
                    color: "#18181B",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {r.name}
                </div>
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 11,
                    color: "#A1A1AA",
                    marginTop: 2,
                  }}
                >
                  <Clock size={10.5} />
                  <span>{formatRoutineScheduleShort(r.schedule)}</span>
                </div>
              </div>
            </div>

            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => void handleRunRoutineNow(r.id)}
                title="立即运行"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 999,
                  border: "none",
                  background: "#F4F4F5",
                  color: runningRoutineId === r.id ? "#059669" : "#3F3F46",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <Play size={11.5} fill="currentColor" />
              </button>
              <button
                type="button"
                onClick={() => void handleToggleRoutine(r.id, r.effectiveEnabled)}
                style={{
                  width: 36,
                  height: 20,
                  borderRadius: 999,
                  border: "none",
                  padding: 2,
                  background: r.effectiveEnabled ? "#18181B" : "#E4E4E7",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: r.effectiveEnabled ? "flex-end" : "flex-start",
                  cursor: "pointer",
                  transition: "background 160ms ease",
                }}
              >
                <span style={{ width: 16, height: 16, borderRadius: 999, background: "#FFFFFF" }} />
              </button>
            </div>
          </div>
            ))}
          </>
        )}

        {dayPlans.length === 0 && dayRoutines.length === 0 && (
          <div style={{ padding: "26px 0", textAlign: "center", fontSize: 12.5, color: "#A1A1AA" }}>
            {focus === "plans" ? "这一天还没有计划安排" : "这一天没有定时任务"}
          </div>
        )}

        {/* Inline Quick Add */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 10px 8px 14px",
            borderRadius: 14,
            background: "#F7F7F9",
            marginTop: 2,
          }}
        >
          <Plus size={14} style={{ color: "#A1A1AA", flexShrink: 0 }} />
          <input
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleQuickAdd(date);
              }
            }}
            placeholder="添加一条待办…"
            style={{
              flex: 1,
              minWidth: 0,
              border: "none",
              background: "transparent",
              fontSize: 13,
              color: "#18181B",
              outline: "none",
            }}
          />
          {quickTitle.trim() && (
            <button
              type="button"
              onClick={() => void handleQuickAdd(date)}
              style={{
                height: 26,
                padding: "0 10px",
                borderRadius: 999,
                border: "none",
                background: "#18181B",
                color: "#FFFFFF",
                fontSize: 11.5,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              添加
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "#FFFFFF", color: "#18181B" }}>
      <style>{`
        @keyframes rhythmFlipOpen {
          0% { opacity: 0; transform: perspective(900px) rotateY(-84deg) scale(0.84); }
          100% { opacity: 1; transform: perspective(900px) rotateY(0deg) scale(1); }
        }
      `}</style>

      {/* Top Header with Clean "周 | 月" Toggle */}
      <MobileRootHeader
        title="日程"
        userName={snapshot.me.name}
        connectionState={connectionState}
        onPressAvatar={onOpenMe}
        rightAction={
          <div
            style={{
              display: "inline-flex",
              padding: 2,
              borderRadius: 999,
              background: "#F4F4F5",
            }}
          >
            {(
              [
                { id: "week" as const, label: "计划" },
                { id: "month" as const, label: "任务" },
              ] as const
            ).map((opt) => {
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMode(opt.id)}
                  style={{
                    height: 26,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "none",
                    background: active ? "#FFFFFF" : "transparent",
                    color: active ? "#18181B" : "#71717A",
                    fontSize: 12,
                    fontWeight: active ? 600 : 500,
                    boxShadow: active ? "0 1px 3px rgba(15,23,42,0.08)" : "none",
                    cursor: "pointer",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        }
      />

      {/* Main Content */}
      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: `8px 16px ${TAB_SCROLL_PAD}`,
        }}
      >
        {mode === "week" ? (
          /* ============================================================== */
          /* VIEW 1: ULTRA-MINIMAL WEEK STRIP + DAY TO-DOS                  */
          /* ============================================================== */
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            {/* Week Header */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
              <span style={{ fontSize: 15, fontWeight: 650, letterSpacing: "-0.02em" }}>
                {formatDayHeadline(selectedDate)}
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <button
                  type="button"
                  onClick={() => setSelectedDate((d) => addDays(d, -7))}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    border: "none",
                    background: "#F4F4F5",
                    color: "#3F3F46",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDate(new Date())}
                  style={{
                    height: 28,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "none",
                    background: "#F4F4F5",
                    color: "#3F3F46",
                    fontSize: 11.5,
                    fontWeight: 550,
                    cursor: "pointer",
                  }}
                >
                  今天
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDate((d) => addDays(d, 7))}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    border: "none",
                    background: "#F4F4F5",
                    color: "#3F3F46",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>

            {/* 7-Day Borderless White-on-White Week Strip */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 7 }}>
              {weekDays.map((d, idx) => {
                const key = toDateKey(d);
                const selected = key === toDateKey(selectedDate);
                const isToday = key === todayKey;
                const dots = getDotsForDate(d);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSelectedDate(d)}
                    className="tp-tap"
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "space-between",
                      height: 68,
                      padding: "8px 0 7px",
                      borderRadius: 14,
                      border: "none",
                      background: selected ? "#18181B" : "#FFFFFF",
                      color: selected ? "#FFFFFF" : "#18181B",
                      boxShadow: selected
                        ? "0 6px 14px rgba(24,24,27,0.14)"
                        : isToday
                          ? "0 1px 3px rgba(15,23,42,0.04), inset 0 0 0 1.25px #18181B"
                          : "0 1px 3px rgba(15,23,42,0.03), inset 0 0 0 0.5px rgba(15,23,42,0.05)",
                      cursor: "pointer",
                    }}
                  >
                    <span style={{ fontSize: 10.5, opacity: selected ? 0.65 : 0.42 }}>
                      {WEEKDAYS[idx]}
                    </span>
                    <span style={{ fontSize: 15.5, fontWeight: selected || isToday ? 650 : 500 }}>{d.getDate()}</span>
                    <div style={{ display: "flex", alignItems: "center", gap: 2.5, height: 4 }}>
                      {dots.map((color, i) => (
                        <span
                          key={i}
                          style={{
                            width: 3.5,
                            height: 3.5,
                            borderRadius: 999,
                            background: selected ? "rgba(255,255,255,0.8)" : color,
                          }}
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Selected Day Todos & Routines */}
            <div>
              {renderDayItems(selectedDate)}
            </div>
          </div>
        ) : (
          /* ============================================================== */
          /* VIEW 2: RHYTHM BORDERLESS WHITE-ON-WHITE 3D FLIP MONTH GRID    */
          /* ============================================================== */
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {/* Month Header */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "2px 2px 4px" }}>
              <span style={{ fontSize: 18, fontWeight: 650, letterSpacing: "-0.025em" }}>
                {formatMonthTitle(monthCursor)}
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  onClick={() =>
                    setMonthCursor((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))
                  }
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 999,
                    border: "none",
                    background: "#F4F4F5",
                    color: "#3F3F46",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <ChevronLeft size={15} />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setMonthCursor((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))
                  }
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 999,
                    border: "none",
                    background: "#F4F4F5",
                    color: "#3F3F46",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>

            {/* Weekday Labels */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 7, textAlign: "center" }}>
              {WEEKDAYS.map((w) => (
                <span key={w} style={{ fontSize: 11, fontWeight: 500, color: "#A1A1AA" }}>
                  {w}
                </span>
              ))}
            </div>

            {/* Rhythm Feather-Light White-on-White Independent Day Flip Cards */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6 }}>
              {monthSlots.map((date, idx) => {
                if (!date) return <div key={`empty_${idx}`} style={{ aspectRatio: "1 / 1" }} />;
                const key = toDateKey(date);
                const isToday = key === todayKey;
                const isFlippingThis = flipState && toDateKey(flipState.date) === key;
                const dots = getDotsForDate(date);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={(e) => openFlipCard(date, e.currentTarget)}
                    className="tp-tap"
                    style={{
                      position: "relative",
                      aspectRatio: "1 / 1",
                      borderRadius: 12,
                      border: "none",
                      background: "#FFFFFF",
                      boxShadow: isToday
                        ? "0 1px 4px rgba(15,23,42,0.06), inset 0 0 0 1.25px #18181B"
                        : "0 1px 3px rgba(15,23,42,0.03), inset 0 0 0 0.5px rgba(15,23,42,0.048)",
                      opacity: isFlippingThis ? 0 : 1,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      padding: 0,
                      cursor: "pointer",
                    }}
                  >
                    <span
                      style={{
                        fontSize: 14.5,
                        fontWeight: isToday ? 700 : 500,
                        color: "#18181B",
                      }}
                    >
                      {date.getDate()}
                    </span>
                    <div
                      style={{
                        position: "absolute",
                        bottom: 5,
                        display: "flex",
                        alignItems: "center",
                        gap: 2.5,
                      }}
                    >
                      {dots.map((color, i) => (
                        <span
                          key={i}
                          style={{
                            width: 3.5,
                            height: 3.5,
                            borderRadius: 999,
                            background: color,
                          }}
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            <div style={{ marginTop: 6, textAlign: "center", fontSize: 11.5, color: "#A1A1AA" }}>
              点任意日期卡片即可翻开查看当天定时与待办
            </div>
          </div>
        )}
      </div>

      {/* Pure GPU FLIP 180° Two-Sided 3D Flip Card (Zero Layout Reflow, Silky 60fps!) */}
      {flipState && (() => {
        const vw = typeof window !== "undefined" ? window.innerWidth : 393;
        const vh = typeof window !== "undefined" ? window.innerHeight : 780;
        const targetW = Math.min(352, vw - 36);
        const targetH = Math.min(480, vh - 150);
        const targetLeft = (vw - targetW) / 2;
        const targetTop = (vh - targetH) / 2;

        const srcCx = flipState.rect.left + flipState.rect.width / 2;
        const srcCy = flipState.rect.top + flipState.rect.height / 2;
        const tgtCx = targetLeft + targetW / 2;
        const tgtCy = targetTop + targetH / 2;
        const dx = srcCx - tgtCx;
        const dy = srcCy - tgtCy;
        const sx = flipState.rect.width / targetW;
        const sy = flipState.rect.height / targetH;
        const expanded = flipState.expanded;

        return (
          <div
            onClick={closeFlipCard}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 80,
              background: expanded ? "rgba(15, 23, 42, 0.22)" : "rgba(15, 23, 42, 0)",
              backdropFilter: expanded ? "blur(3px)" : "blur(0px)",
              transition: "background 320ms ease, backdrop-filter 320ms ease",
              perspective: 1200,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                position: "fixed",
                left: targetLeft,
                top: targetTop,
                width: targetW,
                height: targetH,
                transformStyle: "preserve-3d",
                willChange: "transform",
                transform: expanded
                  ? "translate3d(0px, 0px, 0px) scale(1, 1) rotateY(180deg)"
                  : `translate3d(${dx}px, ${dy}px, 0px) scale(${sx}, ${sy}) rotateY(0deg)`,
                transition: "transform 380ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            >
              {/* Front Face (Day Tile — visible during 0° -> 90°) */}
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  backfaceVisibility: "hidden",
                  WebkitBackfaceVisibility: "hidden",
                  borderRadius: 24,
                  background: "#FFFFFF",
                  boxShadow: "0 12px 30px rgba(15,23,42,0.12)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 42,
                  fontWeight: 600,
                  color: "#18181B",
                }}
              >
                {flipState.date.getDate()}
              </div>

              {/* Back Face (Day Schedule — visible during 90° -> 180°) */}
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  backfaceVisibility: "hidden",
                  WebkitBackfaceVisibility: "hidden",
                  transform: "rotateY(180deg)",
                  borderRadius: 24,
                  background: "#FFFFFF",
                  boxShadow: "0 24px 60px rgba(15,23,42,0.18)",
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "16px 18px 12px",
                  }}
                >
                  <div>
                    <div style={{ fontSize: 17, fontWeight: 650, color: "#18181B" }}>
                      {formatDayHeadline(flipState.date)}
                    </div>
                    <div style={{ fontSize: 11.5, color: "#A1A1AA", marginTop: 2 }}>
                      当日定时任务与待办
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={closeFlipCard}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 999,
                      border: "none",
                      background: "#F4F4F5",
                      color: "#52525B",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <X size={15} />
                  </button>
                </div>
                <div style={{ flex: 1, overflowY: "auto", padding: "4px 16px 18px" }}>
                  {renderDayItems(flipState.date, true, "tasks")}
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
