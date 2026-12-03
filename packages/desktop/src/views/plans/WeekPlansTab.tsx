import type { Bot } from "@3pace/shared";
import { BotAvatar, Button, cn } from "@3pace/ui";
import {
  ArrowUpRight,
  Bell,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  Pencil,
  Plus,
  Repeat,
  Send,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState } from "../../components/Page.tsx";
import { BrandLogo } from "../studio/BrandLogo.tsx";
import {
  PRIORITY_META,
  REPEAT_LABEL,
  WEEKDAY_LABELS,
  addDays,
  buildCalendarBillingEvents,
  doesPlanMatchDate,
  formatDueAt,
  formatRemindBefore,
  fromDateKey,
  getWeekDays,
  startOfDay,
  timeAgo,
  toDateKey,
  type PlanItem,
  type QuotaResetCardRow,
} from "./types.ts";

interface WeekPlansTabProps {
  plans: PlanItem[];
  plansLoading: boolean;
  quotaCards: QuotaResetCardRow[];
  nowMs: number;
  bots: Bot[];
  defaultBotId: string;
  defaultBotName: string;
  dispatchingId: string | null;
  onOpenNewModal: (prefillTitle?: string, prefillDateKey?: string | null) => void;
  onOpenEditModal: (plan: PlanItem) => void;
  onTogglePlan: (plan: PlanItem) => Promise<void>;
  onDeletePlan: (planId: string) => Promise<void>;
  onDispatchPlan: (plan: PlanItem) => Promise<void>;
  onOpenBillingTab: () => void;
}

export function WeekPlansTab({
  plans,
  plansLoading,
  quotaCards,
  nowMs,
  bots,
  defaultBotName,
  dispatchingId,
  onOpenNewModal,
  onOpenEditModal,
  onTogglePlan,
  onDeletePlan,
  onDispatchPlan,
  onOpenBillingTab,
}: WeekPlansTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [weekAnchor, setWeekAnchor] = useState<Date>(() => startOfDay(new Date()));
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null);
  const [doneExpanded, setDoneExpanded] = useState(false);

  const weekDays = useMemo(() => getWeekDays(weekAnchor), [weekAnchor]);

  const billingEventsByDate = useMemo(
    () => buildCalendarBillingEvents(quotaCards, weekDays, nowMs),
    [quotaCards, weekDays, nowMs],
  );

  const headerDate = useMemo(() => {
    if (selectedDateKey) return fromDateKey(selectedDateKey);
    if (weekDays.some((d) => toDateKey(d) === todayKey)) return today;
    return weekDays[0]!;
  }, [selectedDateKey, weekDays, todayKey, today]);

  const headerDateLabel = useMemo(() => {
    const wd = WEEKDAY_LABELS[(headerDate.getDay() + 6) % 7];
    return `${headerDate.getMonth() + 1}月${headerDate.getDate()}日 · 周${wd}`;
  }, [headerDate]);

  const priorityRank: Record<PlanItem["priority"], number> = { high: 0, normal: 1, low: 2 };

  const allTodoPlans = useMemo(() => {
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
    if (!selectedDateKey) return allTodoPlans;
    return allTodoPlans.filter((p) => doesPlanMatchDate(p, selectedDateKey));
  }, [allTodoPlans, selectedDateKey]);

  const visibleDone = useMemo(() => {
    if (!selectedDateKey) return donePlans;
    return donePlans.filter((p) => doesPlanMatchDate(p, selectedDateKey));
  }, [donePlans, selectedDateKey]);

  const selectedDayBillingEvents = useMemo(() => {
    if (!selectedDateKey) return [];
    return billingEventsByDate.get(selectedDateKey) ?? [];
  }, [selectedDateKey, billingEventsByDate]);

  const selectedDayLabel = useMemo(() => {
    if (!selectedDateKey) return null;
    if (selectedDateKey === todayKey) return "今天";
    const d = fromDateKey(selectedDateKey);
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    return `${d.getMonth() + 1}月${d.getDate()}日 · 周${wd}`;
  }, [selectedDateKey, todayKey]);

  const shiftWeek = (deltaDays: number) => {
    setWeekAnchor((prev) => addDays(prev, deltaDays));
    setSelectedDateKey((prev) => (prev ? toDateKey(addDays(fromDateKey(prev), deltaDays)) : null));
  };

  const jumpToToday = () => {
    setWeekAnchor(today);
    setSelectedDateKey(todayKey);
  };

  const hasBots = bots.length > 0;

  return (
    <div className="flex flex-col gap-5">
      {/* Ultra-Clean Centered Header + 7-Day Week Calendar Strip */}
      <section
        className="flex flex-col gap-3.5 rounded-[18px] px-5 py-4"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        {/* Centered Header: < · Selected Date Label (click jumps to today) · > */}
        <div className="flex items-center justify-between gap-3">
          <div className="w-[72px]" aria-hidden="true" />

          <div className="flex items-center justify-center gap-2.5">
            <button
              type="button"
              aria-label="上一周"
              onClick={() => shiftWeek(-7)}
              className="flex h-7 w-7 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-secondary)" }}
            >
              <ChevronLeft size={15} strokeWidth={1.7} />
            </button>

            <button
              type="button"
              title="点击回到今天"
              onClick={jumpToToday}
              className="tp-tabular rounded-full border-0 bg-transparent px-3 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                fontSize: 14.5,
                fontWeight: 500,
                color: "var(--ink-primary)",
                letterSpacing: "-0.01em",
              }}
            >
              {headerDateLabel}
            </button>

            <button
              type="button"
              aria-label="下一周"
              onClick={() => shiftWeek(7)}
              className="flex h-7 w-7 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-secondary)" }}
            >
              <ChevronRight size={15} strokeWidth={1.7} />
            </button>
          </div>

          {/* Quiet monochrome legend */}
          <div className="flex w-[72px] items-center justify-end gap-2">
            <span
              className="inline-flex items-center gap-1"
              title="实心圆点：待办事项；空心圆环：订阅续费或额度重置"
              style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}
            >
              <span
                className="h-[6px] w-[6px] rounded-full"
                style={{ border: "1.3px solid var(--ink-tertiary)" }}
              />
              续费/重置
            </span>
          </div>
        </div>

        {/* 7-Day Horizontal Strip (Pending Todo Dots + Monochrome Renewal/Reset Ring) */}
        <div className="grid grid-cols-7 gap-1.5">
          {weekDays.map((day, idx) => {
            const key = toDateKey(day);
            const isToday = key === todayKey;
            const isSelected = key === selectedDateKey;
            const dayPlans = allTodoPlans.filter((p) => doesPlanMatchDate(p, key));
            const dayBilling = billingEventsByDate.get(key) ?? [];
            const hasHighPriority = dayPlans.some((p) => p.priority === "high");
            const hasRenewal = dayBilling.some((ev) => ev.kind === "renewal");
            const hasReset = dayBilling.some((ev) => ev.kind === "quota_reset");

            const tooltipParts: string[] = [];
            if (dayPlans.length > 0) tooltipParts.push(`${dayPlans.length} 项待办`);
            for (const ev of dayBilling) {
              tooltipParts.push(ev.amountLabel ? `${ev.title} (${ev.amountLabel})` : ev.title);
            }

            return (
              <button
                key={key}
                type="button"
                title={tooltipParts.length > 0 ? tooltipParts.join("\n") : undefined}
                onClick={() => setSelectedDateKey((prev) => (prev === key ? null : key))}
                className={cn(
                  "flex flex-col items-center justify-between rounded-[13px] py-2.5 px-1 cursor-pointer transition-all duration-150 outline-none",
                  !isSelected && "hover:bg-[var(--bg-hover)]",
                )}
                style={{
                  background: isSelected
                    ? "var(--accent)"
                    : isToday
                      ? "var(--bg-elevated)"
                      : "transparent",
                  border: isSelected
                    ? "0.5px solid var(--accent)"
                    : isToday
                      ? "0.5px solid var(--edge-strong)"
                      : "0.5px solid transparent",
                  color: isSelected ? "var(--accent-ink)" : "var(--ink-primary)",
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 400,
                    color: isSelected ? "var(--accent-ink)" : "var(--ink-muted)",
                    opacity: isSelected ? 0.78 : 1,
                  }}
                >
                  {WEEKDAY_LABELS[idx]}
                </span>

                <span
                  className="tp-tabular mt-1"
                  style={{
                    fontSize: 16,
                    fontWeight: isSelected || isToday ? 500 : 400,
                    lineHeight: 1.2,
                  }}
                >
                  {day.getDate()}
                </span>

                {/* Todo dots + Renewal/Reset crisp monochrome ring */}
                <div className="mt-1.5 flex h-2 items-center justify-center gap-1">
                  {dayPlans.length > 0 ? (
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        background: isSelected
                          ? "var(--accent-ink)"
                          : hasHighPriority
                            ? "var(--status-danger)"
                            : "var(--ink-primary)",
                      }}
                    />
                  ) : null}
                  {dayPlans.length > 1 ? (
                    <span
                      className="h-1 w-1 rounded-full"
                      style={{
                        background: isSelected ? "var(--accent-ink)" : "var(--ink-muted)",
                        opacity: 0.72,
                      }}
                    />
                  ) : null}
                  {hasRenewal || hasReset ? (
                    <span
                      className="flex h-[7px] w-[7px] items-center justify-center rounded-full"
                      style={{
                        border: isSelected
                          ? "1.4px solid var(--accent-ink)"
                          : hasRenewal
                            ? "1.4px solid var(--ink-primary)"
                            : "1.3px solid var(--ink-tertiary)",
                      }}
                    >
                      {hasRenewal ? (
                        <span
                          className="h-[2.5px] w-[2.5px] rounded-full"
                          style={{ background: isSelected ? "var(--accent-ink)" : "var(--ink-primary)" }}
                        />
                      ) : null}
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Selected Day's Subscription Renewals & Quota Resets */}
      {selectedDateKey && selectedDayBillingEvents.length > 0 ? (
        <section
          className="tp-rise flex flex-col gap-2 rounded-[16px] px-4 py-3.5"
          style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
              {selectedDayLabel} · 订阅与额度节点 ({selectedDayBillingEvents.length})
            </span>
            <button
              type="button"
              onClick={onOpenBillingTab}
              className="inline-flex items-center gap-0.5 border-0 bg-transparent p-0 cursor-pointer hover:underline"
              style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
            >
              管理订阅
              <ArrowUpRight size={11.5} />
            </button>
          </div>

          <div className="flex flex-col gap-1.5">
            {selectedDayBillingEvents.map((ev) => (
              <div
                key={ev.id}
                className="flex items-center justify-between gap-3 rounded-[12px] px-3 py-2"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <BrandLogo slug={ev.brandSlug} name={ev.engineTag} />
                  <div className="min-w-0">
                    <div
                      className="truncate"
                      style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                    >
                      {ev.title}
                    </div>
                    <div
                      className="tp-tabular truncate"
                      style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                    >
                      {ev.subtitle}
                    </div>
                  </div>
                </div>

                <div className="tp-tabular shrink-0 text-right">
                  {ev.amountLabel ? (
                    <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {ev.amountLabel}
                    </span>
                  ) : ev.timeLabel ? (
                    <span
                      className="rounded-full px-2 py-0.5"
                      style={{
                        background: "var(--bg-subtle)",
                        fontSize: 11.5,
                        fontWeight: 400,
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {ev.timeLabel}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Recorded Todo & Reminder Items */}
      {plansLoading ? (
        <div className="py-12 text-center" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-muted)" }}>
          正在加载待办与提醒…
        </div>
      ) : allTodoPlans.length === 0 && donePlans.length === 0 ? (
        <EmptyState
          icon={<ListChecks size={22} strokeWidth={1.6} />}
          title="还没有待办与提醒"
          body="点击右上角「新建待办」记录重要事项，并可设置提醒时间与重复重置。"
          action={
            <Button size="sm" variant="primary" onClick={() => onOpenNewModal("", selectedDateKey)}>
              <Plus size={14} /> 新建待办
            </Button>
          }
        />
      ) : (
        <>
          <section className="flex flex-col gap-2.5">
            {selectedDayLabel ? (
              <div className="flex items-center justify-between px-1">
                <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  {selectedDayLabel} · {visibleTodos.length} 项待办
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedDateKey(null)}
                  className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
                  style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}
                >
                  查看全部待办
                </button>
              </div>
            ) : null}

            {visibleTodos.length === 0 ? (
              <div
                className="flex flex-col items-center gap-2.5 rounded-[16px] px-5 py-9 text-center"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 13,
                  fontWeight: 400,
                  color: "var(--ink-muted)",
                }}
              >
                <span>{selectedDayLabel ? `${selectedDayLabel} 暂无待办事项` : "当前没有待办事项"}</span>
                {selectedDateKey ? (
                  <button
                    type="button"
                    onClick={() => onOpenNewModal("", selectedDateKey)}
                    className="inline-flex items-center gap-1 rounded-full border-0 px-3 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 12,
                      fontWeight: 500,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <Plus size={12} /> 为这天新建待办
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {visibleTodos.map((plan) => {
                  const pri = PRIORITY_META[plan.priority] ?? PRIORITY_META.normal;
                  const dueInfo = plan.dueAt ? formatDueAt(plan.dueAt, nowMs) : null;
                  const remindText = formatRemindBefore(plan.remindBeforeMin);
                  const repeatText =
                    plan.repeatRule && plan.repeatRule !== "none" ? REPEAT_LABEL[plan.repeatRule] : null;
                  const linkedBot = plan.linkedBotId ? bots.find((b) => b.id === plan.linkedBotId) : undefined;

                  return (
                    <article
                      key={plan.id}
                      className="tp-rise group flex items-start gap-3.5 rounded-[16px] px-4 py-3.5 transition-colors hover:border-[var(--edge-strong)]"
                      style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <button
                        type="button"
                        aria-label={`标记「${plan.title}」为已完成`}
                        onClick={() => void onTogglePlan(plan)}
                        className="mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full cursor-pointer transition-colors hover:border-[var(--ink-primary)]"
                        style={{
                          background: "transparent",
                          border: "1.5px solid var(--edge-strong)",
                        }}
                      />

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span
                            style={{
                              fontSize: 14,
                              fontWeight: 500,
                              color: "var(--ink-primary)",
                              letterSpacing: "-0.01em",
                            }}
                          >
                            {plan.title}
                          </span>

                          {plan.priority !== "normal" ? (
                            <span
                              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                              style={{
                                fontSize: 11,
                                fontWeight: 400,
                                background: "var(--bg-elevated)",
                                color: pri.textColor,
                              }}
                            >
                              <span className="h-1.5 w-1.5 rounded-full" style={{ background: pri.dotColor }} />
                              {pri.label}
                            </span>
                          ) : null}
                        </div>

                        {plan.note ? (
                          <p
                            className="mt-1 whitespace-pre-wrap"
                            style={{ fontSize: 12.5, fontWeight: 400, lineHeight: 1.55, color: "var(--ink-secondary)" }}
                          >
                            {plan.note}
                          </p>
                        ) : null}

                        {/* Metadata Pills Row */}
                        {dueInfo || remindText || repeatText || linkedBot ? (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {dueInfo ? (
                              <span
                                className="tp-tabular inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                style={{
                                  fontSize: 11,
                                  fontWeight: 400,
                                  background: "var(--bg-elevated)",
                                  color: dueInfo.overdue ? "var(--status-danger)" : "var(--ink-secondary)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <CalendarClock size={10.5} />
                                {dueInfo.label}
                              </span>
                            ) : null}

                            {remindText ? (
                              <span
                                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                style={{
                                  fontSize: 11,
                                  fontWeight: 400,
                                  background: "var(--bg-elevated)",
                                  color: "var(--ink-secondary)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <Bell size={10} />
                                {remindText}
                              </span>
                            ) : null}

                            {repeatText ? (
                              <span
                                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                style={{
                                  fontSize: 11,
                                  fontWeight: 400,
                                  background: "var(--bg-elevated)",
                                  color: "var(--ink-tertiary)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <Repeat size={10} />
                                {repeatText}
                              </span>
                            ) : null}

                            {linkedBot ? (
                              <span
                                className="inline-flex items-center gap-1 rounded-full py-0.5 pr-2 pl-1"
                                style={{
                                  fontSize: 11,
                                  fontWeight: 400,
                                  background: "var(--bg-elevated)",
                                  color: "var(--ink-tertiary)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <BotAvatar bot={linkedBot} size={14} />
                                {linkedBot.name}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {/* Quick Actions */}
                      <div className="flex shrink-0 items-center gap-1 opacity-75 transition-opacity group-hover:opacity-100">
                        {hasBots ? (
                          <Button
                            size="xs"
                            variant="secondary"
                            disabled={dispatchingId === plan.id}
                            title={`发送给 ${linkedBot?.name ?? defaultBotName} 并跳转对话`}
                            onClick={() => void onDispatchPlan(plan)}
                          >
                            <Send size={11} />
                            {dispatchingId === plan.id ? "派发中…" : "交给 Bot 执行"}
                          </Button>
                        ) : null}

                        <button
                          type="button"
                          aria-label={`编辑「${plan.title}」`}
                          onClick={() => onOpenEditModal(plan)}
                          className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <Pencil size={13} />
                        </button>

                        <button
                          type="button"
                          aria-label={`删除「${plan.title}」`}
                          onClick={() => void onDeletePlan(plan.id)}
                          className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Collapsible Completed Section */}
          {visibleDone.length > 0 ? (
            <section className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setDoneExpanded((v) => !v)}
                className="flex items-center gap-1.5 self-start rounded-[8px] border-0 bg-transparent px-1 py-1 cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-muted)" }}
              >
                {doneExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>已完成 · {visibleDone.length}</span>
              </button>

              {doneExpanded ? (
                <div className="flex flex-col gap-1.5">
                  {visibleDone.map((plan) => (
                    <article
                      key={plan.id}
                      className="flex items-center gap-3 rounded-[14px] px-4 py-2.5"
                      style={{
                        background: "var(--bg-card)",
                        opacity: 0.72,
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <button
                        type="button"
                        aria-label={`恢复「${plan.title}」为待办`}
                        onClick={() => void onTogglePlan(plan)}
                        className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-0 cursor-pointer"
                        style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)" }}
                      >
                        <Check size={11} strokeWidth={2.5} />
                      </button>

                      <div className="min-w-0 flex-1">
                        <span
                          className="line-through"
                          style={{ fontSize: 13.5, fontWeight: 400, color: "var(--ink-secondary)" }}
                        >
                          {plan.title}
                        </span>
                        {plan.completedAt ? (
                          <span className="ml-2" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                            完成于 {timeAgo(plan.completedAt)}
                          </span>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        aria-label={`删除已完成待办「${plan.title}」`}
                        onClick={() => void onDeletePlan(plan.id)}
                        className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </article>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
