import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import { Check, ChevronLeft, ChevronRight, Clock, Play, Plus, X } from "lucide-react";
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
  onOpenThread?: (threadId: string) => void;
  onOpenMe?: () => void;
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 18px))";
const DOT_PALETTE = ["#18181B", "#3B82F6", "#10B981", "#71717A", "#8B5CF6"];

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(d: Date, delta: number): Date {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta);
  return next;
}

function getMonday(d: Date): Date {
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  return addDays(d, diff);
}

function formatDayHeadline(d: Date): string {
  const w = WEEKDAYS[d.getDay() === 0 ? 6 : d.getDay() - 1];
  return `${d.getMonth() + 1}月${d.getDate()}日 周${w}`;
}

function formatRoutineScheduleShort(schedule?: string): string {
  if (!schedule) return "每日定时";
  const s = schedule.trim();
  if (/^\d{1,2}\s+\d{1,2}\s+\*\s+\*\s+\*/.test(s)) {
    const [min, hour] = s.split(/\s+/);
    return `每天 ${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }
  return s.length > 18 ? `${s.slice(0, 18)}…` : s;
}

function routineOccursOnDate(
  r: { schedule?: string; enabled?: boolean },
  date: Date,
  enabled: boolean,
): boolean {
  if (!enabled) return false;
  const s = (r.schedule || "").toLowerCase();
  const dow = date.getDay();
  if (s.includes("工作日") || s.includes("1-5")) return dow >= 1 && dow <= 5;
  if (s.includes("周末") || s.includes("0,6")) return dow === 0 || dow === 6;
  return true;
}

interface FlipFrame {
  cx: number;
  cy: number;
  w: number;
  h: number;
  angle: number; // 0 -> 180 deg
  progress: number; // 0 -> 1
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

  const [viewMode, setViewMode] = useState<"week" | "month">("week");
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [monthCursor, setMonthCursor] = useState<Date>(
    () => new Date(today.getFullYear(), today.getMonth(), 1),
  );
  const [plans, setPlans] = useState<MobilePlanItem[]>([]);
  const [quickTodoTitle, setQuickTodoTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);

  // Week Management Sheet (opened by tapping the left 12px WeekRailCard!)
  const [weekSheetStart, setWeekSheetStart] = useState<Date | null>(null);

  // Unified "+" Create Bottom Sheet
  const [createOpen, setCreateOpen] = useState(false);
  const [createKind, setCreateKind] = useState<"todo" | "scheduled">("todo");
  const [createTitle, setCreateTitle] = useState("");
  const [createDateKey, setCreateDateKey] = useState<string>(() => todayKey);
  const [createTime, setCreateTime] = useState("16:00");
  const [createNagMin, setCreateNagMin] = useState<0 | 15 | 30 | 60>(15);
  const [createRepeat, setCreateRepeat] = useState<"none" | "daily" | "weekdays" | "weekly">("none");

  // 1:1 Port of RhythmFlipCard.swift (CADisplayLink -> requestAnimationFrame)
  const [flipSession, setFlipSession] = useState<{
    date: Date;
    frontRect: { left: number; top: number; width: number; height: number };
    targetW: number;
    targetH: number;
    targetCx: number;
    targetCy: number;
    destination: boolean;
  } | null>(null);
  const [flipFrame, setFlipFrame] = useState<FlipFrame | null>(null);
  const animStateRef = useRef<{
    cx: number;
    cy: number;
    w: number;
    h: number;
    angle: number;
    angularSpeed: number;
    lastTick: number | null;
    rafId: number | null;
  }>({
    cx: 0,
    cy: 0,
    w: 44,
    h: 44,
    angle: 0,
    angularSpeed: 1.6,
    lastTick: null,
    rafId: null,
  });

  const stopFlipLoop = useCallback(() => {
    if (animStateRef.current.rafId !== null) {
      cancelAnimationFrame(animStateRef.current.rafId);
      animStateRef.current.rafId = null;
    }
    animStateRef.current.lastTick = null;
  }, []);

  useEffect(() => stopFlipLoop, [stopFlipLoop]);

  useEffect(() => {
    if (!flipSession) return;
    stopFlipLoop();

    const { frontRect, targetW, targetH, targetCx, targetCy, destination } = flipSession;
    const goalW = destination ? targetW : frontRect.width;
    const goalH = destination ? targetH : frontRect.height;
    const goalCx = destination ? targetCx : frontRect.left + frontRect.width / 2;
    const goalCy = destination ? targetCy : frontRect.top + frontRect.height / 2;
    const goalAngle = destination ? 180 : 0;

    const tick = (now: number) => {
      const st = animStateRef.current;
      const dt = st.lastTick === null ? 1 / 60 : Math.min(1 / 20, Math.max(1 / 240, (now - st.lastTick) / 1000));
      st.lastTick = now;
      const frameScale = dt * 60;

      // Exact RhythmFlipCard.swift exponential damping + angular velocity ramp!
      st.w += ((goalW - st.w) / 4) * frameScale;
      st.h += ((goalH - st.h) / 4) * frameScale;
      st.cx += ((goalCx - st.cx) / 4) * frameScale;
      st.cy += ((goalCy - st.cy) / 4) * frameScale;

      const remaining = Math.abs(goalAngle - st.angle);
      const desired = Math.max(remaining / 4, 0.34);
      st.angularSpeed = Math.min(desired, st.angularSpeed + Math.max(0.75, desired * 0.62) * frameScale);
      const step = Math.min(remaining, Math.max(st.angularSpeed, 0.34) * frameScale);
      st.angle += goalAngle >= st.angle ? step : -step;

      const geomDone =
        Math.abs(st.w - goalW) < 0.4 &&
        Math.abs(st.h - goalH) < 0.4 &&
        Math.abs(st.cx - goalCx) < 0.4 &&
        Math.abs(st.cy - goalCy) < 0.4;
      const rotDone = remaining <= 0.35;

      if (geomDone) {
        st.w = goalW;
        st.h = goalH;
        st.cx = goalCx;
        st.cy = goalCy;
      }
      if (rotDone) {
        st.angle = goalAngle;
      }

      const gw = Math.abs(targetW - frontRect.width) > 0.5 ? (st.w - frontRect.width) / (targetW - frontRect.width) : st.angle / 180;
      const gh = Math.abs(targetH - frontRect.height) > 0.5 ? (st.h - frontRect.height) / (targetH - frontRect.height) : st.angle / 180;
      const progress = Math.min(1, Math.max(0, Math.min(gw, gh)));

      setFlipFrame({ cx: st.cx, cy: st.cy, w: st.w, h: st.h, angle: st.angle, progress });

      if (geomDone && rotDone) {
        stopFlipLoop();
        if (!destination) {
          setFlipSession(null);
          setFlipFrame(null);
        }
        return;
      }
      st.rafId = requestAnimationFrame(tick);
    };

    animStateRef.current.rafId = requestAnimationFrame(tick);
    return stopFlipLoop;
  }, [flipSession, stopFlipLoop]);

  const openFlipCard = (date: Date, el: HTMLButtonElement) => {
    const r = el.getBoundingClientRect();
    const vw = typeof window !== "undefined" ? window.innerWidth : 393;
    const vh = typeof window !== "undefined" ? window.innerHeight : 780;
    const targetW = Math.min(352, vw - 32);
    const targetH = Math.min(500, vh - 140);
    const targetCx = vw / 2;
    const targetCy = vh / 2;

    animStateRef.current = {
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
      w: r.width,
      h: r.height,
      angle: 0,
      angularSpeed: 1.6,
      lastTick: null,
      rafId: null,
    };
    setFlipFrame({
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
      w: r.width,
      h: r.height,
      angle: 0,
      progress: 0,
    });
    setFlipSession({
      date,
      frontRect: { left: r.left, top: r.top, width: r.width, height: r.height },
      targetW,
      targetH,
      targetCx,
      targetCy,
      destination: true,
    });
  };

  const closeFlipCard = () => {
    animStateRef.current.angularSpeed = 1.6;
    setFlipSession((cur) => (cur ? { ...cur, destination: false } : null));
  };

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
      const dueAt = p.dueAt;
      const key =
        (typeof dueAt === "number" && dueAt > 0 ? toDateKey(new Date(dueAt)) : null) ||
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

  // Month weeks (rows of 7) for Rhythm DateFlipGrid + WeekRailCard
  const weekRows = useMemo<Array<Array<Date | null>>>(() => {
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
    const rows: Array<Array<Date | null>> = [];
    for (let i = 0; i < cells.length; i += 7) {
      rows.push(cells.slice(i, i + 7));
    }
    return rows;
  }, [monthCursor]);

  const openCreateModal = (defaultKind?: "todo" | "scheduled", targetDate?: Date) => {
    setCreateKind(defaultKind ?? (viewMode === "month" ? "scheduled" : "todo"));
    setCreateTitle("");
    setCreateDateKey(toDateKey(targetDate ?? selectedDate));
    setCreateTime("16:00");
    setCreateNagMin(15);
    setCreateRepeat("none");
    setCreateOpen(true);
  };

  const handleQuickAddTodayTodo = async () => {
    const title = quickTodoTitle.trim();
    if (!title || adding) return;
    setAdding(true);
    const dueTs = new Date(
      selectedDate.getFullYear(),
      selectedDate.getMonth(),
      selectedDate.getDate(),
      9,
      0,
      0,
    ).getTime();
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
    setQuickTodoTitle("");
    try {
      await api.createPlan({ title, dueAt: dueTs, priority: "normal" });
      await loadPlans();
    } finally {
      setAdding(false);
    }
  };

  const handleTogglePlan = async (plan: MobilePlanItem) => {
    const nextStatus = plan.status === "done" ? "todo" : "done";
    setPlans((prev) => prev.map((p) => (p.id === plan.id ? { ...p, status: nextStatus } : p)));
    try {
      await api.patchPlan(plan.id, { status: nextStatus });
    } catch {
      // ignore
    }
  };

  const handleSubmitCreate = async () => {
    const title = createTitle.trim();
    if (!title || adding) return;
    setAdding(true);
    const [yy, mm, dd] = createDateKey.split("-").map(Number);
    const [hh, min] = (createKind === "scheduled" ? createTime : "09:00").split(":").map(Number);
    const dueTs = new Date(yy || today.getFullYear(), (mm || 1) - 1, dd || today.getDate(), hh || 9, min || 0, 0).getTime();
    const note =
      createKind === "todo"
        ? (createNagMin > 0 ? `[nag:${createNagMin}] 每 ${createNagMin} 分钟未完成提醒` : "")
        : `[scheduled:${createTime}] 定点日程`;
    const optimistic: MobilePlanItem = {
      id: `local_${Date.now()}`,
      title,
      note,
      priority: createKind === "scheduled" ? "high" : "normal",
      status: "todo",
      dueAt: dueTs,
      remindBeforeMin: createKind === "todo" ? (createNagMin || null) : 10,
      repeatRule: createKind === "scheduled" ? createRepeat : "none",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setPlans((prev) => [optimistic, ...prev]);
    setCreateOpen(false);
    setCreateTitle("");
    try {
      await api.createPlan({
        title,
        note: note || undefined,
        dueAt: dueTs,
        priority: createKind === "scheduled" ? "high" : "normal",
        remindBeforeMin: createKind === "todo" ? (createNagMin || null) : 10,
        repeatRule: createKind === "scheduled" ? createRepeat : "none",
      });
      await loadPlans();
    } finally {
      setAdding(false);
    }
  };

  const handleToggleRoutine = async (routineId: string, currentEnabled: boolean) => {
    const next = !currentEnabled;
    onToggleRoutineLocal(routineId, next);
    try {
      await api.toggleRoutine(routineId, next);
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

  const parseNagBadge = (p: MobilePlanItem): string | null => {
    const m = (p.note || "").match(/\[nag:(\d+)\]/);
    if (m) return `每 ${m[1]} 分钟追催`;
    if (typeof p.remindBeforeMin === "number" && p.remindBeforeMin > 0 && !(p.note || "").includes("[scheduled:")) {
      return `每 ${p.remindBeforeMin} 分钟提醒`;
    }
    return null;
  };

  const parseTimeBadge = (p: MobilePlanItem): string | null => {
    const m = (p.note || "").match(/\[scheduled:([0-9:]+)\]/);
    if (m) return m[1]!;
    if (typeof p.dueAt === "number" && p.dueAt > 0) {
      const dt = new Date(p.dueAt);
      const hh = String(dt.getHours()).padStart(2, "0");
      const mm = String(dt.getMinutes()).padStart(2, "0");
      if (hh !== "09" || mm !== "00") return `${hh}:${mm}`;
    }
    return null;
  };

  const renderPlanRow = (plan: MobilePlanItem, compact = false) => {
    const done = plan.status === "done";
    const nagBadge = parseNagBadge(plan);
    const timeBadge = parseTimeBadge(plan);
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
          boxShadow: "0 2px 10px rgba(15,23,42,0.04), inset 0 0 0 0.5px rgba(15,23,42,0.05)",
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
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: 13.5,
              fontWeight: 550,
              color: done ? "#A1A1AA" : "#18181B",
              textDecoration: done ? "line-through" : "none",
            }}
          >
            {plan.title}
          </div>
          {(timeBadge || nagBadge) && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
              {timeBadge && (
                <span className="tp-tabular" style={{ fontSize: 10.5, fontWeight: 600, padding: "1px 6px", borderRadius: 5, background: "#18181B", color: "#FFFFFF" }}>
                  {timeBadge}
                </span>
              )}
              {nagBadge && (
                <span style={{ fontSize: 10.5, fontWeight: 550, padding: "1px 6px", borderRadius: 5, background: "#F4F4F5", color: "#52525B" }}>
                  {nagBadge}
                </span>
              )}
            </div>
          )}
        </div>
      </button>
    );
  };

  const renderRoutineRow = (r: (typeof routines)[number], compact = false) => (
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
        boxShadow: "0 2px 10px rgba(15,23,42,0.04), inset 0 0 0 0.5px rgba(15,23,42,0.05)",
        opacity: r.effectiveEnabled ? 1 : 0.5,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
        <span style={{ width: 7, height: 7, borderRadius: 999, background: r.effectiveEnabled ? r.dotColor : "#D4D4D8", flexShrink: 0 }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 550, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {r.name}
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, color: "#A1A1AA", marginTop: 2 }}>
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
  );

  const activeTodos = useMemo(() => plans.filter((p) => !(p.note || "").includes("[scheduled:")), [plans]);
  const scheduledEvents = useMemo(() => plans.filter((p) => (p.note || "").includes("[scheduled:")), [plans]);
  const weekDays = useMemo(() => {
    const mon = getMonday(selectedDate);
    return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  }, [selectedDate]);
  const selectedDayKey = toDateKey(selectedDate);
  const selectedDayPlans = useMemo(() => plansByDateKey.get(selectedDayKey) ?? [], [plansByDateKey, selectedDayKey]);
  const selectedDayDoneCount = useMemo(
    () => selectedDayPlans.filter((p) => p.status === "done").length,
    [selectedDayPlans],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "#FFFFFF", color: "#18181B" }}>
      {/* Unified Root Header: 周（今天）| 月（计划） + 新建按钮 */}
      <MobileRootHeader
        title="日程"
        userName={snapshot.me.name}
        connectionState={connectionState}
        onPressAvatar={onOpenMe}
        rightAction={
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "#F4F4F5" }}>
              {(
                [
                {
                  id: "week" as const,
                  label: "计划",
                },
                {
                  id: "month" as const,
                  label: "任务",
                },
                ] as const
              ).map((opt) => {
                const active = viewMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setViewMode(opt.id)}
                    style={{
                      height: 26,
                      padding: "0 12px",
                      borderRadius: 999,
                      border: "none",
                      background: active ? "#FFFFFF" : "transparent",
                      color: active ? "#18181B" : "#71717A",
                      fontSize: 12,
                      fontWeight: active ? 650 : 500,
                      boxShadow: active ? "0 1px 3px rgba(15,23,42,0.08)" : "none",
                      cursor: "pointer",
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => openCreateModal()}
              aria-label="新建计划"
              className="tp-tap"
              style={{
                width: 30,
                height: 30,
                borderRadius: 999,
                border: "none",
                background: "#18181B",
                color: "#FFFFFF",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <Plus size={15} strokeWidth={2.2} />
            </button>
          </div>
        }
      />

      {/* Main Content: 周 (Rhythm Today Execution) OR 月 (Rhythm Plans Calendar + Recurring) */}
      <div style={{ flex: 1, overflowY: "auto", padding: `8px 16px ${TAB_SCROLL_PAD}`, display: "flex", flexDirection: "column", gap: 18 }}>
        {viewMode === "week" ? (
          /* ================================================================ */
          /* VIEW 1: WEEK / TODAY EXECUTION (Mirrors Rhythm TodayView!)       */
          /* ================================================================ */
          <>
            {/* Week Header + Back to Today */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 18, fontWeight: 700, letterSpacing: "-0.025em" }}>
                  {formatDayHeadline(selectedDate)}
                </span>
                {selectedDayKey !== todayKey && (
                  <button
                    type="button"
                    onClick={() => setSelectedDate(new Date())}
                    style={{ height: 22, padding: "0 8px", borderRadius: 999, border: "none", background: "#F4F4F5", color: "#18181B", fontSize: 11, fontWeight: 600, cursor: "pointer" }}
                  >
                    回今天
                  </button>
                )}
              </div>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => setSelectedDate((d) => addDays(d, -7))}
                  style={{ width: 28, height: 28, borderRadius: 999, border: "none", background: "#F4F4F5", color: "#3F3F46", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDate((d) => addDays(d, 7))}
                  style={{ width: 28, height: 28, borderRadius: 999, border: "none", background: "#F4F4F5", color: "#3F3F46", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>

            {/* 7-Day Horizontal Strip (Pure Monochrome Rhythm Style) */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6 }}>
              {weekDays.map((d, idx) => {
                const k = toDateKey(d);
                const selected = k === selectedDayKey;
                const isToday = k === todayKey;
                const dots = getDotsForDate(d);
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setSelectedDate(d)}
                    className="tp-tap"
                    style={{
                      padding: "9px 0 8px",
                      borderRadius: 14,
                      border: "none",
                      background: selected ? "#18181B" : "#FFFFFF",
                      color: selected ? "#FFFFFF" : "#18181B",
                      boxShadow: selected
                        ? "0 4px 14px rgba(24,24,27,0.18)"
                        : isToday
                          ? "0 1px 4px rgba(15,23,42,0.06), inset 0 0 0 1.25px #18181B"
                          : "0 1px 3px rgba(15,23,42,0.03), inset 0 0 0 0.5px rgba(15,23,42,0.05)",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 5,
                      cursor: "pointer",
                    }}
                  >
                    <span style={{ fontSize: 10.5, fontWeight: 500, opacity: selected ? 0.65 : 0.45 }}>
                      {WEEKDAYS[idx]}
                    </span>
                    <span className="tp-tabular" style={{ fontSize: 15, fontWeight: selected || isToday ? 700 : 550 }}>
                      {d.getDate()}
                    </span>
                    <div style={{ display: "flex", gap: 2.5, height: 4, alignItems: "center" }}>
                      {dots.slice(0, 3).map((color, di) => (
                        <span
                          key={di}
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

            {/* Selected Day Execution Section */}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                  <span style={{ fontSize: 14.5, fontWeight: 650, color: "#18181B" }}>
                    {selectedDayKey === todayKey ? "今日计划" : "当日计划"}
                  </span>
                  <span className="tp-tabular" style={{ fontSize: 11, fontWeight: 600, padding: "1px 7px", borderRadius: 999, background: "#F4F4F5", color: "#71717A" }}>
                    {selectedDayDoneCount}/{selectedDayPlans.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => openCreateModal("todo", selectedDate)}
                  style={{ border: "none", background: "transparent", color: "#71717A", fontSize: 12, fontWeight: 550, cursor: "pointer" }}
                >
                  + 追催待办
                </button>
              </div>

              {selectedDayPlans.length === 0 ? (
                <div style={{ padding: "26px 16px", textAlign: "center", fontSize: 12.5, color: "#A1A1AA", borderRadius: 16, background: "#FAFAFB" }}>
                  这一天还没有待办或日程，直接在下方快速添加，或点右上角「＋」设置追催与定时
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {selectedDayPlans.map((p) => renderPlanRow(p))}
                </div>
              )}

              {/* Inline Quick Add Bar */}
              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px 8px 14px", borderRadius: 14, background: "#F7F7F9", marginTop: 2 }}>
                <Plus size={14} style={{ color: "#A1A1AA", flexShrink: 0 }} />
                <input
                  value={quickTodoTitle}
                  onChange={(e) => setQuickTodoTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleQuickAddTodayTodo();
                    }
                  }}
                  placeholder={selectedDayKey === todayKey ? "快速记一条今日待办…" : "为这一天添加待办…"}
                  style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", fontSize: 13.5, color: "#18181B", outline: "none" }}
                />
                {quickTodoTitle.trim() && (
                  <button
                    type="button"
                    onClick={() => void handleQuickAddTodayTodo()}
                    style={{ height: 26, padding: "0 11px", borderRadius: 999, border: "none", background: "#18181B", color: "#FFFFFF", fontSize: 11.5, fontWeight: 600 }}
                  >
                    添加
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          /* ================================================================ */
          /* VIEW 2: MONTH / PLANS OVERVIEW (Mirrors Rhythm PlansView!)       */
          /* ================================================================ */
          <>
            {/* 1. Rhythm DateFlipGrid with Left 12px WeekRailCard */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
                <span style={{ fontSize: 18, fontWeight: 700, letterSpacing: "-0.025em" }}>
                  {monthCursor.getFullYear()}年{monthCursor.getMonth() + 1}月
                </span>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => setMonthCursor((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}
                    style={{ width: 30, height: 30, borderRadius: 999, border: "none", background: "#F4F4F5", color: "#3F3F46", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setMonthCursor((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}
                    style={{ width: 30, height: 30, borderRadius: 999, border: "none", background: "#F4F4F5", color: "#3F3F46", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>
              </div>

              {/* Weekday Row */}
              <div style={{ display: "grid", gridTemplateColumns: "12px repeat(7, 1fr)", gap: 7, textAlign: "center" }}>
                <span />
                {WEEKDAYS.map((w) => (
                  <span key={w} style={{ fontSize: 11, fontWeight: 500, color: "#A1A1AA" }}>
                    {w}
                  </span>
                ))}
              </div>

              {/* Week Rows: Left 12px WeekRailCard + 7 Independent White-on-White Flip Cells */}
              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                {weekRows.map((row, rIdx) => {
                  const firstDateInRow = row.find((d): d is Date => d !== null);
                  const weekStart = firstDateInRow ? getMonday(firstDateInRow) : null;
                  return (
                    <div key={rIdx} style={{ display: "grid", gridTemplateColumns: "12px repeat(7, 1fr)", gap: 7, alignItems: "stretch" }}>
                      <button
                        type="button"
                        aria-label="查看本周安排"
                        onClick={() => weekStart && setWeekSheetStart(weekStart)}
                        className="tp-tap"
                        style={{ width: 12, borderRadius: 999, border: "none", background: "#F4F4F5", padding: 0, cursor: "pointer" }}
                      />
                      {row.map((date, cIdx) => {
                        if (!date) return <div key={`e_${rIdx}_${cIdx}`} style={{ aspectRatio: "1 / 1" }} />;
                        const key = toDateKey(date);
                        const isToday = key === todayKey;
                        const isFlippingThis = flipSession && toDateKey(flipSession.date) === key;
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
                              borderRadius: 14,
                              border: "none",
                              background: "#FFFFFF",
                              boxShadow: isToday
                                ? "0 1px 4px rgba(15,23,42,0.06), inset 0 0 0 1.25px #18181B"
                                : "0 1px 3px rgba(15,23,42,0.03), inset 0 0 0 0.5px rgba(15,23,42,0.05)",
                              opacity: isFlippingThis ? 0 : 1,
                              display: "flex",
                              flexDirection: "column",
                              alignItems: "center",
                              justifyContent: "center",
                              padding: 0,
                              cursor: "pointer",
                            }}
                          >
                            <span style={{ fontSize: 14.5, fontWeight: isToday ? 700 : 500, color: "#18181B" }}>
                              {date.getDate()}
                            </span>
                            <div style={{ position: "absolute", bottom: 5, display: "flex", alignItems: "center", gap: 2.5 }}>
                              {dots.map((color, i) => (
                                <span key={i} style={{ width: 3.5, height: 3.5, borderRadius: 999, background: color }} />
                              ))}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
              <div style={{ fontSize: 11, color: "#A1A1AA", textAlign: "center", marginTop: 2 }}>
                点日期翻卡看当天排期 · 点最左竖条看整周
              </div>
            </div>

            {/* 2. AI Scheduled Tasks & Automated Routines ONLY (User's personal todos stay in 计划!) */}
            <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                  <span style={{ fontSize: 15, fontWeight: 650, color: "#18181B" }}>AI 定时与自动化巡检</span>
                  <span className="tp-tabular" style={{ fontSize: 11, fontWeight: 600, padding: "1px 7px", borderRadius: 999, background: "#F4F4F5", color: "#71717A" }}>
                    {scheduledEvents.length + routines.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => openCreateModal("scheduled")}
                  style={{ border: "none", background: "transparent", color: "#71717A", fontSize: 12, fontWeight: 550, cursor: "pointer" }}
                >
                  + 定时
                </button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {scheduledEvents.map((p) => renderPlanRow(p))}
                {routines.map((r) => renderRoutineRow(r))}
              </div>
            </div>
          </>
        )}
      </div>

      {/* 1:1 Port of RhythmFlipCard.swift Physical 3D Flip Overlay (Zero WebKit preserve-3d Bugs!) */}
      {flipSession && flipFrame && (() => {
        const showBack = flipFrame.angle > 90;
        const visualDeg = showBack ? flipFrame.angle - 180 : flipFrame.angle;
        const cornerRadius = 14 + 10 * flipFrame.progress;
        const frontScale = Math.min(
          flipFrame.w / Math.max(1, flipSession.frontRect.width),
          flipFrame.h / Math.max(1, flipSession.frontRect.height),
        );
        const backScale = Math.min(
          flipFrame.w / Math.max(1, flipSession.targetW),
          flipFrame.h / Math.max(1, flipSession.targetH),
        );
        const flipDateKey = toDateKey(flipSession.date);
        const isFlipToday = flipDateKey === todayKey;
        const flipDots = getDotsForDate(flipSession.date);
        const dayPlans = plansByDateKey.get(flipDateKey) ?? [];
        const dayRoutines = routines.filter((r) => routineOccursOnDate(r, flipSession.date, true));

        return (
          <div
            onClick={closeFlipCard}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 85,
              background: `rgba(15, 23, 42, ${(flipFrame.progress * 0.26).toFixed(3)})`,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                position: "fixed",
                left: flipFrame.cx - flipFrame.w / 2,
                top: flipFrame.cy - flipFrame.h / 2,
                width: flipFrame.w,
                height: flipFrame.h,
                borderRadius: cornerRadius,
                background: "#FFFFFF",
                boxShadow: `0 ${Math.round(6 + 20 * flipFrame.progress)}px ${Math.round(16 + 44 * flipFrame.progress)}px rgba(15,23,42,${(0.08 + 0.12 * flipFrame.progress).toFixed(3)})`,
                transform: `perspective(1200px) rotateY(${visualDeg.toFixed(2)}deg)`,
                overflow: "hidden",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                willChange: "transform, width, height, left, top",
              }}
            >
              {!showBack ? (
                /* Front Face: Uniformly scaled native day tile */
                <div
                  style={{
                    width: flipSession.frontRect.width,
                    height: flipSession.frontRect.height,
                    transform: `scale(${frontScale.toFixed(4)})`,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    position: "relative",
                    flexShrink: 0,
                  }}
                >
                  <span style={{ fontSize: 14.5, fontWeight: isFlipToday ? 700 : 500, color: "#18181B" }}>
                    {flipSession.date.getDate()}
                  </span>
                  <div style={{ position: "absolute", bottom: 5, display: "flex", alignItems: "center", gap: 2.5 }}>
                    {flipDots.map((color, i) => (
                      <span key={i} style={{ width: 3.5, height: 3.5, borderRadius: 999, background: color }} />
                    ))}
                  </div>
                </div>
              ) : (
                /* Back Face: Pure Rhythm Paper Aesthetic (Large Numeral + Hairline Rows + Generous Whitespace) */
                <div
                  style={{
                    width: flipSession.targetW,
                    height: flipSession.targetH,
                    transform: `scale(${backScale.toFixed(4)})`,
                    display: "flex",
                    flexDirection: "column",
                    flexShrink: 0,
                    background: "#FFFFFF",
                  }}
                >
                  {/* Rhythm Paper Header */}
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", padding: "22px 22px 16px" }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                      <span className="tp-tabular" style={{ fontSize: 34, fontWeight: 300, letterSpacing: "-0.04em", lineHeight: 1, color: "#18181B" }}>
                        {flipSession.date.getDate()}
                      </span>
                      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                        <span style={{ fontSize: 13, fontWeight: 600, color: "#18181B" }}>
                          {flipSession.date.getMonth() + 1}月 · 周{WEEKDAYS[flipSession.date.getDay() === 0 ? 6 : flipSession.date.getDay() - 1]}
                        </span>
                        <span style={{ fontSize: 11, color: "#A1A1AA" }}>
                          {dayRoutines.length + dayPlans.length} 项安排
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={closeFlipCard}
                      aria-label="关闭"
                      style={{ width: 32, height: 32, borderRadius: 999, border: "none", background: "#F5F5F7", color: "#52525B", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                    >
                      <X size={15} />
                    </button>
                  </div>

                  {/* Hairline Divider */}
                  <div style={{ height: 0.5, background: "#EFEFF2", margin: "0 22px" }} />

                  {/* Clean Hairline List (Zero Nested Cards!) */}
                  <div style={{ flex: 1, overflowY: "auto", padding: "6px 22px 16px", display: "flex", flexDirection: "column" }}>
                    {dayPlans.map((p, idx) => {
                      const done = p.status === "done";
                      const timeBadge = parseTimeBadge(p);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => void handleTogglePlan(p)}
                          style={{
                            width: "100%",
                            padding: "13px 0",
                            border: "none",
                            borderTop: idx > 0 ? "0.5px solid #F2F2F5" : "none",
                            background: "transparent",
                            display: "flex",
                            alignItems: "center",
                            gap: 12,
                            textAlign: "left",
                            cursor: "pointer",
                          }}
                        >
                          <span
                            style={{
                              width: 19,
                              height: 19,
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
                            {done && <Check size={11} strokeWidth={2.5} />}
                          </span>
                          <span style={{ flex: 1, fontSize: 14, fontWeight: 500, color: done ? "#A1A1AA" : "#18181B", textDecoration: done ? "line-through" : "none" }}>
                            {p.title}
                          </span>
                          {timeBadge && (
                            <span className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 550, color: "#71717A" }}>
                              {timeBadge}
                            </span>
                          )}
                        </button>
                      );
                    })}

                    {dayRoutines.map((r, idx) => (
                      <div
                        key={r.id}
                        style={{
                          padding: "13px 0",
                          borderTop: dayPlans.length > 0 || idx > 0 ? "0.5px solid #F2F2F5" : "none",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          opacity: r.effectiveEnabled ? 1 : 0.45,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0 }}>
                          <span style={{ width: 6, height: 6, borderRadius: 999, background: r.effectiveEnabled ? "#18181B" : "#D4D4D8", flexShrink: 0 }} />
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 14, fontWeight: 500, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {r.name}
                            </div>
                            <div style={{ fontSize: 11, color: "#A1A1AA", marginTop: 2 }}>
                              {formatRoutineScheduleShort(r.schedule)}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleToggleRoutine(r.id, r.effectiveEnabled)}
                          style={{
                            width: 34,
                            height: 19,
                            borderRadius: 999,
                            border: "none",
                            padding: 2,
                            background: r.effectiveEnabled ? "#18181B" : "#E4E4E7",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: r.effectiveEnabled ? "flex-end" : "flex-start",
                            flexShrink: 0,
                          }}
                        >
                          <span style={{ width: 15, height: 15, borderRadius: 999, background: "#FFFFFF" }} />
                        </button>
                      </div>
                    ))}

                    {dayPlans.length === 0 && dayRoutines.length === 0 && (
                      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, color: "#A1A1AA" }}>
                        这一天还没有安排
                      </div>
                    )}
                  </div>

                  {/* Minimal Footer Action */}
                  <div style={{ padding: "12px 22px 20px", borderTop: "0.5px solid #F2F2F5" }}>
                    <button
                      type="button"
                      onClick={() => {
                        const d = flipSession.date;
                        closeFlipCard();
                        setTimeout(() => openCreateModal("scheduled", d), 280);
                      }}
                      style={{
                        width: "100%",
                        height: 40,
                        borderRadius: 12,
                        border: "none",
                        background: "#F5F5F7",
                        color: "#18181B",
                        fontSize: 13,
                        fontWeight: 600,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 5,
                        cursor: "pointer",
                      }}
                    >
                      <Plus size={14} /> 添加当日定时任务
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Week Management Sheet (Triggered by Left WeekRailCard, matching Rhythm!) */}
      {weekSheetStart && (
        <div
          onClick={() => setWeekSheetStart(null)}
          style={{ position: "fixed", inset: 0, zIndex: 88, background: "rgba(15, 23, 42, 0.3)", display: "flex", alignItems: "flex-end" }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxHeight: "76%",
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              background: "#FFFFFF",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              paddingBottom: "max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 16px)",
            }}
          >
            <div style={{ padding: "16px 18px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "0.5px solid #F0F0F2" }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 700, color: "#18181B" }}>
                  本周安排（{weekSheetStart.getMonth() + 1}/{weekSheetStart.getDate()} - {addDays(weekSheetStart, 6).getMonth() + 1}/{addDays(weekSheetStart, 6).getDate()}）
                </div>
                <div style={{ fontSize: 11.5, color: "#A1A1AA", marginTop: 2 }}>按天查看整周计划与巡检</div>
              </div>
              <button
                type="button"
                onClick={() => setWeekSheetStart(null)}
                style={{ width: 28, height: 28, borderRadius: 999, border: "none", background: "#F4F4F5", color: "#52525B", display: "inline-flex", alignItems: "center", justifyContent: "center" }}
              >
                <X size={14} />
              </button>
            </div>
            <div style={{ flex: 1, overflowY: "auto", padding: "12px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
              {Array.from({ length: 7 }, (_, i) => addDays(weekSheetStart, i)).map((d) => {
                const k = toDateKey(d);
                const list = plansByDateKey.get(k) ?? [];
                const activeR = routines.filter((r) => routineOccursOnDate(r, d, r.effectiveEnabled));
                return (
                  <div key={k} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <span style={{ fontSize: 12.5, fontWeight: 650, color: k === todayKey ? "#18181B" : "#52525B" }}>
                        {formatDayHeadline(d)}{k === todayKey ? " · 今天" : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setWeekSheetStart(null);
                          openCreateModal("todo", d);
                        }}
                        style={{ border: "none", background: "transparent", color: "#71717A", fontSize: 11.5 }}
                      >
                        + 添加
                      </button>
                    </div>
                    {list.length === 0 ? (
                      <div style={{ fontSize: 11.5, color: "#A1A1AA", paddingLeft: 2 }}>
                        {activeR.length > 0 ? `${activeR.length} 项定时巡检` : "暂无个人安排"}
                      </div>
                    ) : (
                      list.map((p) => renderPlanRow(p, true))
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Unified "+" Create Bottom Sheet */}
      {createOpen && (
        <div
          onClick={() => setCreateOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 92, background: "rgba(15, 23, 42, 0.34)", display: "flex", alignItems: "flex-end" }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              background: "#FFFFFF",
              padding: "16px 18px calc(20px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)))",
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: 16, fontWeight: 700, color: "#18181B" }}>新建计划</span>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                style={{ width: 28, height: 28, borderRadius: 999, border: "none", background: "#F4F4F5", color: "#52525B", display: "inline-flex", alignItems: "center", justifyContent: "center" }}
              >
                <X size={14} />
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", padding: 3, borderRadius: 12, background: "#F4F4F5" }}>
              {(
                [
                  { id: "todo" as const, label: "待办 · 未完成追催" },
                  { id: "scheduled" as const, label: "定时 · 定点日程" },
                ] as const
              ).map((k) => (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => setCreateKind(k.id)}
                  style={{
                    height: 34,
                    borderRadius: 9,
                    border: "none",
                    background: createKind === k.id ? "#FFFFFF" : "transparent",
                    color: createKind === k.id ? "#18181B" : "#71717A",
                    fontSize: 12.5,
                    fontWeight: createKind === k.id ? 650 : 500,
                    boxShadow: createKind === k.id ? "0 1px 3px rgba(15,23,42,0.08)" : "none",
                  }}
                >
                  {k.label}
                </button>
              ))}
            </div>

            <input
              autoFocus
              value={createTitle}
              onChange={(e) => setCreateTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSubmitCreate();
              }}
              placeholder={createKind === "todo" ? "例如：核对客户资料…" : "例如：明天下午 4 点产品评审会议…"}
              style={{ height: 44, padding: "0 14px", borderRadius: 13, border: "1px solid #E4E4E7", background: "#FAFAFB", fontSize: 14, color: "#18181B", outline: "none" }}
            />

            <div>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: "#71717A", marginBottom: 6 }}>日期</div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {[
                  { label: "今天", key: todayKey },
                  { label: "明天", key: toDateKey(addDays(today, 1)) },
                  { label: "后天", key: toDateKey(addDays(today, 2)) },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setCreateDateKey(opt.key)}
                    style={{ height: 30, padding: "0 12px", borderRadius: 999, border: "none", background: createDateKey === opt.key ? "#18181B" : "#F4F4F5", color: createDateKey === opt.key ? "#FFFFFF" : "#52525B", fontSize: 12, fontWeight: 600 }}
                  >
                    {opt.label}
                  </button>
                ))}
                <input
                  type="date"
                  value={createDateKey}
                  onChange={(e) => e.target.value && setCreateDateKey(e.target.value)}
                  style={{ height: 30, padding: "0 10px", borderRadius: 999, border: "0.5px solid #E4E4E7", background: "#FFFFFF", fontSize: 12, color: "#18181B" }}
                />
              </div>
            </div>

            {createKind === "todo" ? (
              <div>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: "#71717A", marginBottom: 6 }}>未完成追催频率</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
                  {(
                    [
                      { val: 0 as const, label: "不追催" },
                      { val: 15 as const, label: "每 15 分" },
                      { val: 30 as const, label: "每 30 分" },
                      { val: 60 as const, label: "每 1 小时" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => setCreateNagMin(opt.val)}
                      style={{ height: 32, borderRadius: 10, border: "none", background: createNagMin === opt.val ? "#18181B" : "#F4F4F5", color: createNagMin === opt.val ? "#FFFFFF" : "#52525B", fontSize: 11.5, fontWeight: 600 }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: "#71717A", marginBottom: 6 }}>触发时间</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {["09:00", "14:00", "16:00", "20:00"].map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setCreateTime(t)}
                        className="tp-tabular"
                        style={{ height: 30, padding: "0 11px", borderRadius: 999, border: "none", background: createTime === t ? "#18181B" : "#F4F4F5", color: createTime === t ? "#FFFFFF" : "#52525B", fontSize: 12, fontWeight: 600 }}
                      >
                        {t}
                      </button>
                    ))}
                    <input
                      type="time"
                      value={createTime}
                      onChange={(e) => e.target.value && setCreateTime(e.target.value)}
                      style={{ height: 30, padding: "0 10px", borderRadius: 999, border: "0.5px solid #E4E4E7", background: "#FFFFFF", fontSize: 12, color: "#18181B" }}
                    />
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: "#71717A", marginBottom: 6 }}>重复</div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
                    {(
                      [
                        { id: "none" as const, label: "仅一次" },
                        { id: "daily" as const, label: "每天" },
                        { id: "weekdays" as const, label: "工作日" },
                        { id: "weekly" as const, label: "每周" },
                      ] as const
                    ).map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setCreateRepeat(r.id)}
                        style={{ height: 32, borderRadius: 10, border: "none", background: createRepeat === r.id ? "#18181B" : "#F4F4F5", color: createRepeat === r.id ? "#FFFFFF" : "#52525B", fontSize: 11.5, fontWeight: 600 }}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            <button
              type="button"
              disabled={!createTitle.trim() || adding}
              onClick={() => void handleSubmitCreate()}
              style={{ height: 44, borderRadius: 14, border: "none", background: createTitle.trim() ? "#18181B" : "#E4E4E7", color: "#FFFFFF", fontSize: 14.5, fontWeight: 650 }}
            >
              {createKind === "todo" ? "创建待办" : "创建定时日程"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
