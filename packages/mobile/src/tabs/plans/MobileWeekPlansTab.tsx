import React, { useMemo, useState } from "react";
import type { Bot } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  Bell,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Gauge,
  ListChecks,
  Pencil,
  Plus,
  Repeat,
  Send,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type { MobilePlanItem, MobilePlanPriority } from "../../api.ts";
import {
  REPEAT_LABEL,
  WEEKDAY_LABELS,
  addDays,
  doesPlanMatchDate,
  formatDueAt,
  formatRemindBefore,
  fromDateKey,
  getIsoWeekNumber,
  getWeekDays,
  startOfDay,
  toDateKey,
  type QuotaMilestone,
} from "./types.ts";

interface MobileWeekPlansTabProps {
  plans: MobilePlanItem[];
  plansLoading: boolean;
  nowMs: number;
  bots: Bot[];
  defaultBotId: string;
  quotaMilestones: QuotaMilestone[];
  dispatchingId: string | null;
  submittingQuick: boolean;
  onQuickAdd: (title: string, selectedDateKey: string | null) => Promise<void>;
  onOpenNewSheet: (prefillTitle?: string, prefillDateKey?: string | null) => void;
  onOpenEditSheet: (plan: MobilePlanItem) => void;
  onTogglePlan: (plan: MobilePlanItem) => Promise<void>;
  onDeletePlan: (planId: string) => Promise<void>;
  onDispatchPlan: (plan: MobilePlanItem) => Promise<void>;
}

export function MobileWeekPlansTab({
  plans,
  plansLoading,
  nowMs,
  bots,
  defaultBotId,
  quotaMilestones,
  dispatchingId,
  submittingQuick,
  onQuickAdd,
  onOpenNewSheet,
  onOpenEditSheet,
  onTogglePlan,
  onDeletePlan,
  onDispatchPlan,
}: MobileWeekPlansTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [weekAnchor, setWeekAnchor] = useState<Date>(() => startOfDay(new Date()));
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null);
  const [quickTitle, setQuickTitle] = useState("");
  const [doneExpanded, setDoneExpanded] = useState(false);

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const weekDays = useMemo(() => getWeekDays(weekAnchor), [weekAnchor]);
  const weekNumber = useMemo(() => getIsoWeekNumber(weekDays[0]!), [weekDays]);

  const weekTitle = useMemo(() => {
    const mid = weekDays[3]!;
    return `${mid.getFullYear()}年${mid.getMonth() + 1}月 · W${weekNumber}`;
  }, [weekDays, weekNumber]);

  const allTodoPlans = useMemo(() => {
    const priorityRank: Record<MobilePlanPriority, number> = { high: 0, normal: 1, low: 2 };
    return plans
      .filter((p) => p.status !== "done")
      .sort((a, b) => {
        if (a.dueAt && b.dueAt && a.dueAt !== b.dueAt) return a.dueAt - b.dueAt;
        if (a.dueAt && !b.dueAt) return -1;
        if (!a.dueAt && b.dueAt) return 1;
        if (priorityRank[a.priority] !== priorityRank[b.priority]) {
          return priorityRank[a.priority] - priorityRank[b.priority];
        }
        return b.createdAt - a.createdAt;
      });
  }, [plans]);

  const donePlans = useMemo(
    () =>
      plans
        .filter((p) => p.status === "done")
        .sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt)),
    [plans],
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

  const visibleTodos = useMemo(() => {
    if (!selectedDateKey) return allTodoPlans;
    return allTodoPlans.filter((p) => doesPlanMatchDate(p, selectedDateKey));
  }, [allTodoPlans, selectedDateKey]);

  const visibleDone = useMemo(() => {
    if (!selectedDateKey) return donePlans;
    return donePlans.filter((p) => doesPlanMatchDate(p, selectedDateKey));
  }, [donePlans, selectedDateKey]);

  const visibleMilestones = useMemo(() => {
    const targetKey = selectedDateKey ?? todayKey;
    return milestonesByDate.get(targetKey) ?? [];
  }, [milestonesByDate, selectedDateKey, todayKey]);

  const selectedDayLabel = useMemo(() => {
    if (!selectedDateKey) return "全部待办";
    if (selectedDateKey === todayKey) return "今天";
    const d = fromDateKey(selectedDateKey);
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    return `${d.getMonth() + 1}月${d.getDate()}日 周${wd}`;
  }, [selectedDateKey, todayKey]);

  const submitQuick = async () => {
    const text = quickTitle.trim();
    if (!text || submittingQuick) return;
    await onQuickAdd(text, selectedDateKey);
    setQuickTitle("");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
      {/* 7-Day Horizontal Week Calendar Strip */}
      <section
        style={{
          padding: "11px 11px 10px",
          borderRadius: 18,
          background: "var(--m-card-soft)",
          border: "0.5px solid var(--m-border)",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        {/* Top Week Controls */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--m-ink)" }}>
            {weekTitle}
          </span>

          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <button
              type="button"
              onClick={() => setSelectedDateKey(null)}
              style={{
                height: 26,
                padding: "0 9px",
                borderRadius: 999,
                border: selectedDateKey === null ? "0.5px solid var(--m-capsule-bg)" : "0.5px solid var(--m-border)",
                background: selectedDateKey === null ? "var(--m-capsule-bg)" : "var(--m-surface)",
                color: selectedDateKey === null ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                fontSize: 11,
                fontWeight: selectedDateKey === null ? 600 : 500,
                cursor: "pointer",
              }}
            >
              全部 {allTodoPlans.length}
            </button>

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
                aria-label="上一周"
                onClick={() => setWeekAnchor((prev) => addDays(prev, -7))}
                style={{
                  height: 22,
                  padding: "0 6px",
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-2)",
                  fontSize: 11,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 1,
                  cursor: "pointer",
                }}
              >
                <ChevronLeft size={12} />
                上周
              </button>
              <button
                type="button"
                onClick={() => {
                  setWeekAnchor(today);
                  setSelectedDateKey(todayKey);
                }}
                style={{
                  height: 22,
                  padding: "0 7px",
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                今天
              </button>
              <button
                type="button"
                aria-label="下一周"
                onClick={() => setWeekAnchor((prev) => addDays(prev, 7))}
                style={{
                  height: 22,
                  padding: "0 6px",
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-2)",
                  fontSize: 11,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 1,
                  cursor: "pointer",
                }}
              >
                下周
                <ChevronRight size={12} />
              </button>
            </div>
          </div>
        </div>

        {/* 7 Day Pills */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 4 }}>
          {weekDays.map((day, idx) => {
            const key = toDateKey(day);
            const isToday = key === todayKey;
            const isSelected = key === selectedDateKey;
            const dayPlans = allTodoPlans.filter((p) => doesPlanMatchDate(p, key));
            const dayMilestones = milestonesByDate.get(key) ?? [];
            const hasHigh = dayPlans.some((p) => p.priority === "high");

            return (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedDateKey((prev) => (prev === key ? null : key))}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "7px 2px 6px",
                  borderRadius: 12,
                  border: isSelected
                    ? "0.5px solid var(--m-capsule-bg)"
                    : isToday
                      ? "1px solid var(--m-ink)"
                      : "0.5px solid transparent",
                  background: isSelected
                    ? "var(--m-capsule-bg)"
                    : isToday
                      ? "var(--m-surface)"
                      : "transparent",
                  color: isSelected ? "var(--m-capsule-ink)" : "var(--m-ink)",
                  cursor: "pointer",
                  WebkitTapHighlightColor: "transparent",
                }}
              >
                <span
                  style={{
                    fontSize: 10.5,
                    color: isSelected ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                    opacity: isSelected ? 0.78 : 1,
                  }}
                >
                  {WEEKDAY_LABELS[idx]}
                </span>
                <span
                  className="tp-tabular"
                  style={{
                    marginTop: 3,
                    fontSize: 14.5,
                    fontWeight: isSelected || isToday ? 650 : 500,
                    lineHeight: 1.15,
                  }}
                >
                  {day.getDate()}
                </span>
                <div
                  style={{
                    marginTop: 5,
                    height: 6,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 2.5,
                  }}
                >
                  {dayPlans.length > 0 && (
                    <span
                      style={{
                        width: 4.5,
                        height: 4.5,
                        borderRadius: 999,
                        background: isSelected
                          ? "var(--m-capsule-ink)"
                          : hasHigh
                            ? "#DC2626"
                            : "var(--m-ink)",
                      }}
                    />
                  )}
                  {dayPlans.length > 1 && (
                    <span
                      style={{
                        width: 3.5,
                        height: 3.5,
                        borderRadius: 999,
                        background: isSelected ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                        opacity: 0.75,
                      }}
                    />
                  )}
                  {dayMilestones.length > 0 && (
                    <span
                      style={{
                        width: 5,
                        height: 5,
                        borderRadius: 999,
                        background: "transparent",
                        border: `1.25px solid ${isSelected ? "var(--m-capsule-ink)" : "var(--m-ink-2)"}`,
                        boxSizing: "border-box",
                      }}
                    />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Quick-Add Bar + Detailed Sheet Trigger */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "5px 6px 5px 12px",
          borderRadius: 15,
          background: "var(--m-surface)",
          border: "1px solid var(--m-border)",
          boxShadow: "var(--m-card-shadow)",
        }}
      >
        <Plus size={14} strokeWidth={2} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
        <input
          type="text"
          value={quickTitle}
          onChange={(e) => setQuickTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submitQuick();
            }
          }}
          placeholder={selectedDateKey ? `为 ${selectedDayLabel} 添加待办…` : "快速记一条待办或提醒…"}
          style={{
            flex: 1,
            minWidth: 0,
            height: 32,
            border: "none",
            outline: "none",
            background: "transparent",
            color: "var(--m-ink)",
            fontSize: 13.5,
          }}
        />
        {quickTitle.trim() ? (
          <button
            type="button"
            disabled={submittingQuick}
            onClick={() => void submitQuick()}
            className="tp-tap"
            style={{
              height: 30,
              minHeight: 30,
              padding: "0 11px",
              borderRadius: 10,
              border: "none",
              background: "var(--m-capsule-bg)",
              color: "var(--m-capsule-ink)",
              fontSize: 12,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            添加
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => onOpenNewSheet(quickTitle.trim(), selectedDateKey)}
          className="tp-tap"
          style={{
            height: 30,
            minHeight: 30,
            padding: "0 10px",
            borderRadius: 10,
            border: "none",
            background: "var(--m-subtle)",
            color: "var(--m-ink-2)",
            fontSize: 12,
            fontWeight: 550,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            flexShrink: 0,
          }}
        >
          <SlidersHorizontal size={11.5} />
          <span>详情</span>
        </button>
      </div>

      {/* Quota Reset Milestones projected onto Selected Day (or Today) */}
      {visibleMilestones.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {visibleMilestones.map((m) => (
            <div
              key={m.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "8px 11px",
                borderRadius: 13,
                background: "var(--m-card-soft)",
                border: "0.5px solid var(--m-hairline)",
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
              <div
                className="tp-tabular"
                style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, fontSize: 11.5 }}
              >
                {m.leftPct !== null && <span style={{ color: "var(--m-ink-3)" }}>剩 {m.leftPct}%</span>}
                <span
                  style={{
                    padding: "2px 7px",
                    borderRadius: 999,
                    background: "var(--m-surface)",
                    border: "0.5px solid var(--m-hairline)",
                    color: "var(--m-ink)",
                    fontWeight: 600,
                  }}
                >
                  {m.timeLabel}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Todo Cards List */}
      {plansLoading ? (
        <div style={{ padding: "32px 12px", textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>
          正在加载待办与提醒…
        </div>
      ) : visibleTodos.length === 0 && visibleDone.length === 0 ? (
        <div
          style={{
            padding: "34px 18px",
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
          <ListChecks size={20} strokeWidth={1.6} style={{ color: "var(--m-ink-3)" }} />
          <div style={{ fontSize: 14, fontWeight: 600, color: "var(--m-ink)" }}>
            {selectedDateKey ? `${selectedDayLabel} 暂无待办` : "还没有待办与提醒"}
          </div>
          <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.5 }}>
            点击右上角「+ 新建」设定截止时间、提前提醒或重复重置规则。
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {visibleTodos.map((plan) => {
            const due = plan.dueAt ? formatDueAt(plan.dueAt, nowMs) : null;
            const remindLabel = plan.dueAt ? formatRemindBefore(plan.remindBeforeMin) : null;
            const repeatText = plan.repeatRule && plan.repeatRule !== "none" ? REPEAT_LABEL[plan.repeatRule] : null;
            const linkedBot = botMap.get(plan.linkedBotId || defaultBotId);
            const isDispatching = dispatchingId === plan.id;

            return (
              <div
                key={plan.id}
                style={{
                  padding: "12px 12px 10px",
                  borderRadius: 16,
                  background: "var(--m-surface)",
                  border: "1px solid var(--m-border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 9,
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                  <button
                    type="button"
                    onClick={() => void onTogglePlan(plan)}
                    aria-label="标记完成"
                    style={{
                      width: 20,
                      height: 20,
                      marginTop: 1,
                      borderRadius: 999,
                      border:
                        plan.priority === "high"
                          ? "1.75px solid #DC2626"
                          : "1.5px solid var(--m-border-strong)",
                      background: "transparent",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                      cursor: "pointer",
                    }}
                  />

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 550,
                        color: "var(--m-ink)",
                        lineHeight: 1.4,
                        wordBreak: "break-word",
                      }}
                    >
                      {plan.title}
                    </div>

                    {plan.note && (
                      <div
                        style={{
                          marginTop: 3,
                          fontSize: 12.5,
                          color: "var(--m-ink-3)",
                          lineHeight: 1.45,
                          wordBreak: "break-word",
                        }}
                      >
                        {plan.note}
                      </div>
                    )}

                    {/* Meta Badges: due time, remindBeforeMin, repeatRule, Bot */}
                    {(due || remindLabel || repeatText || plan.priority === "high") && (
                      <div
                        style={{
                          marginTop: 6,
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: 5,
                        }}
                      >
                        {due && (
                          <span
                            className="tp-tabular"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3.5,
                              padding: "2px 7px",
                              borderRadius: 999,
                              background: due.overdue ? "rgba(220, 38, 38, 0.09)" : "var(--m-subtle)",
                              color: due.overdue ? "#DC2626" : "var(--m-ink-2)",
                              fontSize: 11,
                              fontWeight: 500,
                            }}
                          >
                            <Clock size={10.5} />
                            {due.label}
                          </span>
                        )}

                        {remindLabel && (
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3.5,
                              padding: "2px 7px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-2)",
                              fontSize: 11,
                              fontWeight: 500,
                            }}
                          >
                            <Bell size={10.5} />
                            {remindLabel}
                          </span>
                        )}

                        {repeatText && (
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3.5,
                              padding: "2px 7px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-2)",
                              fontSize: 11,
                              fontWeight: 500,
                            }}
                          >
                            <Repeat size={10.5} />
                            {repeatText}
                          </span>
                        )}

                        {plan.priority === "high" && (
                          <span
                            style={{
                              padding: "2px 7px",
                              borderRadius: 999,
                              background: "rgba(220, 38, 38, 0.09)",
                              color: "#DC2626",
                              fontSize: 11,
                              fontWeight: 600,
                            }}
                          >
                            高优先
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Card Action Bar */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingTop: 7,
                    borderTop: "0.5px solid var(--m-hairline)",
                  }}
                >
                  <button
                    type="button"
                    disabled={isDispatching}
                    onClick={() => void onDispatchPlan(plan)}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      padding: linkedBot ? "0 11px 0 6px" : "0 11px",
                      borderRadius: 999,
                      border: "none",
                      background: "var(--m-capsule-bg)",
                      color: "var(--m-capsule-ink)",
                      fontSize: 11.5,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    {linkedBot ? (
                      <BotAvatar bot={linkedBot} size={18} staticOnly />
                    ) : (
                      <Send size={11} strokeWidth={2} />
                    )}
                    <span>{isDispatching ? "派发中…" : "交给 Bot 执行"}</span>
                  </button>

                  <div style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                    <button
                      type="button"
                      aria-label="编辑计划"
                      onClick={() => onOpenEditSheet(plan)}
                      className="tp-tap"
                      style={{
                        width: 30,
                        height: 30,
                        minWidth: 30,
                        minHeight: 30,
                        borderRadius: 999,
                        border: "none",
                        background: "transparent",
                        color: "var(--m-ink-3)",
                      }}
                    >
                      <Pencil size={13.5} strokeWidth={1.8} />
                    </button>
                    <button
                      type="button"
                      aria-label="删除计划"
                      onClick={() => void onDeletePlan(plan.id)}
                      className="tp-tap"
                      style={{
                        width: 30,
                        height: 30,
                        minWidth: 30,
                        minHeight: 30,
                        borderRadius: 999,
                        border: "none",
                        background: "transparent",
                        color: "var(--m-ink-3)",
                      }}
                    >
                      <Trash2 size={13.5} strokeWidth={1.8} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Collapsible Done Section */}
          {visibleDone.length > 0 && (
            <div style={{ marginTop: 2 }}>
              <button
                type="button"
                onClick={() => setDoneExpanded((v) => !v)}
                style={{
                  border: "none",
                  background: "transparent",
                  padding: "6px 2px",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  color: "var(--m-ink-3)",
                  fontSize: 12.5,
                  fontWeight: 550,
                  cursor: "pointer",
                }}
              >
                {doneExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>已完成 ({visibleDone.length})</span>
              </button>

              {doneExpanded && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                  {visibleDone.map((plan) => (
                    <div
                      key={plan.id}
                      style={{
                        padding: "9px 12px",
                        borderRadius: 14,
                        background: "var(--m-card-soft)",
                        border: "0.5px solid var(--m-hairline)",
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => void onTogglePlan(plan)}
                        aria-label="恢复待办"
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                          cursor: "pointer",
                        }}
                      >
                        <Check size={12} strokeWidth={2.5} />
                      </button>
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontSize: 13.5,
                          color: "var(--m-ink-3)",
                          textDecoration: "line-through",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {plan.title}
                      </span>
                      <button
                        type="button"
                        aria-label="删除计划"
                        onClick={() => void onDeletePlan(plan.id)}
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: 999,
                          border: "none",
                          background: "transparent",
                          color: "var(--m-ink-3)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        <Trash2 size={13.5} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
