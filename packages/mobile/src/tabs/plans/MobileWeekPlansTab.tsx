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
  CreditCard,
  ListChecks,
  Pencil,
  Plus,
  RefreshCw,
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
  buildCalendarBillingMarkers,
  doesPlanMatchDate,
  formatDueAt,
  formatRemindBefore,
  fromDateKey,
  getWeekDays,
  startOfDay,
  toDateKey,
  type QuotaResetCardRow,
} from "./types.ts";

interface MobileWeekPlansTabProps {
  plans: MobilePlanItem[];
  plansLoading: boolean;
  nowMs: number;
  bots: Bot[];
  defaultBotId: string;
  dispatchingId: string | null;
  submittingQuick: boolean;
  quotaCards?: QuotaResetCardRow[];
  onQuickAdd: (title: string, selectedDateKey: string | null) => Promise<void>;
  onOpenNewSheet: (prefillTitle?: string, prefillDateKey?: string | null) => void;
  onOpenEditSheet: (plan: MobilePlanItem) => void;
  onTogglePlan: (plan: MobilePlanItem) => Promise<void>;
  onDeletePlan: (planId: string) => Promise<void>;
  onDispatchPlan: (plan: MobilePlanItem) => Promise<void>;
  onOpenSubscriptionSheet?: (accountId?: string | null) => void;
}

export function MobileWeekPlansTab({
  plans,
  plansLoading,
  nowMs,
  bots,
  defaultBotId,
  dispatchingId,
  submittingQuick,
  quotaCards = [],
  onQuickAdd,
  onOpenNewSheet,
  onOpenEditSheet,
  onTogglePlan,
  onDeletePlan,
  onDispatchPlan,
  onOpenSubscriptionSheet,
}: MobileWeekPlansTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [weekAnchor, setWeekAnchor] = useState<Date>(() => startOfDay(new Date()));
  const [selectedDateKey, setSelectedDateKey] = useState<string>(() => toDateKey(startOfDay(new Date())));
  const [filterBySelectedDay, setFilterBySelectedDay] = useState(false);
  const [quickTitle, setQuickTitle] = useState("");
  const [doneExpanded, setDoneExpanded] = useState(false);

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const weekDays = useMemo(() => getWeekDays(weekAnchor), [weekAnchor]);

  const calendarMarkers = useMemo(
    () => buildCalendarBillingMarkers(quotaCards, nowMs, weekAnchor.getFullYear(), weekAnchor.getMonth()),
    [quotaCards, nowMs, weekAnchor],
  );

  const selectedDateObj = useMemo(() => fromDateKey(selectedDateKey), [selectedDateKey]);
  const selectedHeaderDate = useMemo(() => {
    const wd = WEEKDAY_LABELS[(selectedDateObj.getDay() + 6) % 7];
    const base = `${selectedDateObj.getMonth() + 1}月${selectedDateObj.getDate()}日`;
    return selectedDateKey === todayKey ? `${base} · 今天` : `${base} · 周${wd}`;
  }, [selectedDateObj, selectedDateKey, todayKey]);
  const selectedMarkers = useMemo(
    () => calendarMarkers.get(selectedDateKey) ?? [],
    [calendarMarkers, selectedDateKey],
  );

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

  const visibleTodos = useMemo(() => {
    if (!filterBySelectedDay) return allTodoPlans;
    return allTodoPlans.filter((p) => doesPlanMatchDate(p, selectedDateKey));
  }, [allTodoPlans, filterBySelectedDay, selectedDateKey]);

  const visibleDone = useMemo(() => {
    if (!filterBySelectedDay) return donePlans;
    return donePlans.filter((p) => doesPlanMatchDate(p, selectedDateKey));
  }, [donePlans, filterBySelectedDay, selectedDateKey]);

  const shiftWeek = (delta: number) => {
    setWeekAnchor((prev) => addDays(prev, delta));
    setSelectedDateKey((prev) => toDateKey(addDays(fromDateKey(prev), delta)));
  };

  const submitQuick = async () => {
    const text = quickTitle.trim();
    if (!text || submittingQuick) return;
    await onQuickAdd(text, filterBySelectedDay ? selectedDateKey : null);
    setQuickTitle("");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Unified Apple-Calendar-Style Week Card */}
      <section
        style={{
          borderRadius: 18,
          background: "var(--m-surface)",
          border: "0.5px solid var(--m-border)",
          overflow: "hidden",
        }}
      >
        {/* Week Header */}
        <div
          style={{
            padding: "11px 12px 8px 14px",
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
                fontSize: 15,
                fontWeight: 500,
                letterSpacing: "-0.015em",
                color: "var(--m-ink)",
              }}
            >
              {selectedHeaderDate}
            </span>
            {selectedDateKey !== todayKey && (
              <button
                type="button"
                onClick={() => {
                  setWeekAnchor(today);
                  setSelectedDateKey(todayKey);
                }}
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
              aria-label="上一周"
              onClick={() => shiftWeek(-7)}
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
              aria-label="下一周"
              onClick={() => shiftWeek(7)}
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

        {/* 7-Day Strip */}
        <div
          className="tp-hairline-t"
          style={{
            padding: "8px 8px 9px",
            display: "grid",
            gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
            gap: 2,
          }}
        >
          {weekDays.map((day, idx) => {
            const key = toDateKey(day);
            const isToday = key === todayKey;
            const isSelected = key === selectedDateKey;
            const dayCount = allTodoPlans.filter((p) => doesPlanMatchDate(p, key)).length;
            const markers = calendarMarkers.get(key) ?? [];
            const hasRenewal = markers.some((m) => m.kind === "renewal");
            const hasReset = markers.some((m) => m.kind === "reset");

            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  if (selectedDateKey === key) {
                    setFilterBySelectedDay((prev) => !prev);
                  } else {
                    setSelectedDateKey(key);
                    setFilterBySelectedDay(true);
                  }
                }}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  padding: "4px 0",
                  minHeight: 54,
                  borderRadius: 0,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                  cursor: "pointer",
                  WebkitTapHighlightColor: "transparent",
                }}
              >
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: isSelected || isToday ? 500 : 400,
                    color: isSelected
                      ? "var(--m-ink)"
                      : isToday
                        ? "var(--accent, #2563EB)"
                        : "var(--m-ink-3)",
                  }}
                >
                  {WEEKDAY_LABELS[idx]}
                </span>
                <span
                  className="tp-tabular"
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 999,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 13.5,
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
                  {dayCount > 0 && (
                    <span
                      style={{
                        width: 4,
                        height: 4,
                        borderRadius: 999,
                        background: "var(--m-ink)",
                        opacity: 0.78,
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

        {/* Inline Selected-Day Renewal & 7d Reset Drawer */}
        {selectedMarkers.length > 0 && (
          <div
            className="tp-hairline-t"
            style={{
              background: "var(--m-card-soft)",
              padding: "8px 12px 9px",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            {selectedMarkers.map((mk, idx) => (
              <button
                key={`${mk.kind}-${mk.accountName}-${idx}`}
                type="button"
                onClick={() => onOpenSubscriptionSheet?.(mk.accountId ?? null)}
                className="tp-tap"
                style={{
                  width: "100%",
                  padding: "7px 10px",
                  borderRadius: 10,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  textAlign: "left",
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                  {mk.kind === "renewal" ? (
                    <CreditCard size={12.5} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                  ) : (
                    <RefreshCw size={12.5} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  )}
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 500,
                      color: "var(--m-ink)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {mk.accountName}
                  </span>
                </span>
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
          </div>
        )}
      </section>

      {/* Quick Add Input */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 8px 6px 14px",
          borderRadius: 16,
          background: "var(--m-surface)",
          border: "0.5px solid var(--m-border)",
        }}
      >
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
          placeholder="记录一条待办或提醒…"
          style={{
            flex: 1,
            minWidth: 0,
            border: "none",
            background: "transparent",
            color: "var(--m-ink)",
            fontSize: 14,
            outline: "none",
            padding: "6px 0",
          }}
        />
        <button
          type="button"
          aria-label="详细编辑"
          onClick={() => onOpenNewSheet(quickTitle.trim(), selectedDateKey)}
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
          <SlidersHorizontal size={13.5} />
        </button>
        <button
          type="button"
          aria-label="快速添加"
          disabled={!quickTitle.trim() || submittingQuick}
          onClick={() => void submitQuick()}
          className="tp-tap"
          style={{
            width: 30,
            minWidth: 30,
            height: 30,
            minHeight: 30,
            borderRadius: 999,
            border: "none",
            background: quickTitle.trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
            color: quickTitle.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
          }}
        >
          <Plus size={15} strokeWidth={2.3} />
        </button>
      </div>

      {/* Recorded Items List Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
        <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--m-ink-2)" }}>
          {filterBySelectedDay ? `${selectedDateObj.getMonth() + 1}月${selectedDateObj.getDate()}日项目` : "全部记录项目"}
          <span className="tp-tabular" style={{ marginLeft: 5, color: "var(--m-ink-3)", fontWeight: 400 }}>
            {visibleTodos.length}
          </span>
        </span>
        {filterBySelectedDay && (
          <button
            type="button"
            onClick={() => setFilterBySelectedDay(false)}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--m-ink-2)",
              fontSize: 12,
              fontWeight: 500,
              cursor: "pointer",
              padding: "2px 4px",
            }}
          >
            查看全部 ({allTodoPlans.length})
          </button>
        )}
      </div>

      {/* Todo Items */}
      {plansLoading ? (
        <div style={{ padding: "28px 0", textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>
          加载中…
        </div>
      ) : visibleTodos.length === 0 ? (
        <div
          style={{
            padding: "28px 16px",
            borderRadius: 18,
            background: "var(--m-card-soft)",
            border: "0.5px solid var(--m-hairline)",
            textAlign: "center",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 6,
          }}
        >
          <ListChecks size={20} style={{ color: "var(--m-ink-3)", opacity: 0.7 }} />
          <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--m-ink-2)" }}>
            {filterBySelectedDay ? "当天暂无记录" : "还没有待办或提醒"}
          </div>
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
          {visibleTodos.map((plan, idx) => {
            const dueText = plan.dueAt ? formatDueAt(plan.dueAt, nowMs) : null;
            const remindText = formatRemindBefore(plan.remindBeforeMin);
            const linkedBot = plan.linkedBotId ? botMap.get(plan.linkedBotId) : undefined;
            const isOverdue = Boolean(plan.dueAt && plan.dueAt < nowMs);
            const isDispatching = dispatchingId === plan.id;

            return (
              <div
                key={plan.id}
                className={idx > 0 ? "tp-hairline-t" : undefined}
                style={{
                  padding: "12px 13px",
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                }}
              >
                <button
                  type="button"
                  aria-label="完成待办"
                  onClick={() => void onTogglePlan(plan)}
                  style={{
                    marginTop: 2,
                    width: 20,
                    height: 20,
                    borderRadius: 999,
                    border:
                      plan.priority === "high"
                        ? "1.75px solid #DC2626"
                        : "1.5px solid var(--m-ink-3)",
                    background: "transparent",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    cursor: "pointer",
                  }}
                />

                <div
                  onClick={() => onOpenEditSheet(plan)}
                  style={{ flex: 1, minWidth: 0, cursor: "pointer" }}
                >
                  <div
                    style={{
                      fontSize: 14,
                      fontWeight: 500,
                      color: "var(--m-ink)",
                      lineHeight: 1.38,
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
                        lineHeight: 1.4,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                      }}
                    >
                      {plan.note}
                    </div>
                  )}
                  <div
                    style={{
                      marginTop: 6,
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 7,
                      fontSize: 11.5,
                      color: "var(--m-ink-3)",
                    }}
                  >
                    {dueText && (
                      <span
                        className="tp-tabular"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          color: isOverdue || dueText.overdue ? "#DC2626" : "var(--m-ink-2)",
                          fontWeight: isOverdue || dueText.overdue ? 600 : 500,
                        }}
                      >
                        <Clock size={11} />
                        {dueText.label}
                      </span>
                    )}
                    {remindText && (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                        <Bell size={10.5} />
                        {remindText}
                      </span>
                    )}
                    {plan.repeatRule && plan.repeatRule !== "none" && (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                        <Repeat size={10.5} />
                        {REPEAT_LABEL[plan.repeatRule]}
                      </span>
                    )}
                    {linkedBot && (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <BotAvatar bot={linkedBot} size={14} />
                        {linkedBot.name}
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                  {defaultBotId && (
                    <button
                      type="button"
                      aria-label="交给 AI 执行"
                      disabled={isDispatching}
                      onClick={() => void onDispatchPlan(plan)}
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
                      <Send size={12.5} />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="编辑"
                    onClick={() => onOpenEditSheet(plan)}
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
                    <Pencil size={12.5} />
                  </button>
                  <button
                    type="button"
                    aria-label="删除"
                    onClick={() => void onDeletePlan(plan.id)}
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
                    <Trash2 size={12.5} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Collapsible Done Section */}
      {visibleDone.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setDoneExpanded((prev) => !prev)}
            style={{
              border: "none",
              background: "transparent",
              padding: "4px 2px",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              fontSize: 12,
              fontWeight: 600,
              color: "var(--m-ink-3)",
              cursor: "pointer",
            }}
          >
            <ChevronDown
              size={13}
              style={{
                transform: doneExpanded ? "rotate(0deg)" : "rotate(-90deg)",
                transition: "transform 160ms ease",
              }}
            />
            <span>已完成 ({visibleDone.length})</span>
          </button>

          {doneExpanded && (
            <div
              style={{
                marginTop: 6,
                borderRadius: 16,
                background: "var(--m-card-soft)",
                border: "0.5px solid var(--m-hairline)",
                overflow: "hidden",
              }}
            >
              {visibleDone.map((plan, idx) => (
                <div
                  key={plan.id}
                  className={idx > 0 ? "tp-hairline-t" : undefined}
                  style={{
                    padding: "10px 13px",
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    opacity: 0.72,
                  }}
                >
                  <button
                    type="button"
                    aria-label="恢复待办"
                    onClick={() => void onTogglePlan(plan)}
                    style={{
                      width: 19,
                      height: 19,
                      borderRadius: 999,
                      border: "none",
                      background: "var(--m-ink)",
                      color: "var(--m-canvas)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                      cursor: "pointer",
                    }}
                  >
                    <Check size={11.5} strokeWidth={2.5} />
                  </button>
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: 13.5,
                      color: "var(--m-ink-2)",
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
                    aria-label="删除"
                    onClick={() => void onDeletePlan(plan.id)}
                    style={{
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink-3)",
                      padding: 4,
                      cursor: "pointer",
                    }}
                  >
                    <Trash2 size={12.5} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
