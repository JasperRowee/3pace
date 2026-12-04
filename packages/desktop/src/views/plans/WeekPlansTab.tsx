import type { Bot } from "@3pace/shared";
import { BotAvatar, Button, cn } from "@3pace/ui";
import {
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
  type CalendarBillingEvent,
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
  onEditSubscription: (rowId?: string | null) => void;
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
  onEditSubscription,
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

  const weekMonthLabel = useMemo(() => {
    const first = weekDays[0]!;
    const last = weekDays[6]!;
    if (first.getFullYear() === last.getFullYear() && first.getMonth() === last.getMonth()) {
      return `${first.getFullYear()}年${first.getMonth() + 1}月`;
    }
    if (first.getFullYear() === last.getFullYear()) {
      return `${first.getFullYear()}年${first.getMonth() + 1}月 – ${last.getMonth() + 1}月`;
    }
    return `${first.getFullYear()}年${first.getMonth() + 1}月 – ${last.getFullYear()}年${last.getMonth() + 1}月`;
  }, [weekDays]);

  const isCurrentWeek = useMemo(() => weekDays.some((d) => toDateKey(d) === todayKey), [weekDays, todayKey]);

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

  const visibleBillingEvents = useMemo<CalendarBillingEvent[]>(() => {
    if (selectedDateKey) {
      return billingEventsByDate.get(selectedDateKey) ?? [];
    }
    const list: CalendarBillingEvent[] = [];
    for (const day of weekDays) {
      const key = toDateKey(day);
      const dayEvents = billingEventsByDate.get(key);
      if (dayEvents) list.push(...dayEvents);
    }
    return list;
  }, [selectedDateKey, billingEventsByDate, weekDays]);

  const selectedDayLabel = useMemo(() => {
    if (!selectedDateKey) return null;
    const d = fromDateKey(selectedDateKey);
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    if (selectedDateKey === todayKey) return `今天 · ${d.getMonth() + 1}月${d.getDate()}日 周${wd}`;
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
    <div className="flex flex-col gap-7">
      {/* Sleek Apple Calendar 7-Day Horizontal Strip */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 px-0.5">
          <div className="flex items-center gap-2.5">
            <span
              className="tp-tabular"
              style={{
                fontSize: 15,
                fontWeight: 500,
                color: "var(--ink-primary)",
                letterSpacing: "-0.015em",
              }}
            >
              {weekMonthLabel}
            </span>
            {selectedDayLabel ? (
              <button
                type="button"
                onClick={() => setSelectedDateKey(null)}
                className="rounded-full border-0 px-2.5 py-0.5 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: "var(--bg-subtle)",
                  fontSize: 11.5,
                  fontWeight: 400,
                  color: "var(--ink-secondary)",
                }}
              >
                {selectedDayLabel} · 显示全部
              </button>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            {!isCurrentWeek || (selectedDateKey && selectedDateKey !== todayKey) ? (
              <button
                type="button"
                onClick={jumpToToday}
                className="rounded-[8px] border-0 bg-transparent px-2.5 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
              >
                今天
              </button>
            ) : null}
            <button
              type="button"
              aria-label="上一周"
              onClick={() => shiftWeek(-7)}
              className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-secondary)" }}
            >
              <ChevronLeft size={15} strokeWidth={1.65} />
            </button>
            <button
              type="button"
              aria-label="下一周"
              onClick={() => shiftWeek(7)}
              className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--ink-secondary)" }}
            >
              <ChevronRight size={15} strokeWidth={1.65} />
            </button>
          </div>
        </div>

        <div
          className="grid grid-cols-7 gap-1.5 py-2.5"
          style={{
            borderTop: "0.5px solid var(--edge-hairline)",
            borderBottom: "0.5px solid var(--edge-hairline)",
          }}
        >
          {weekDays.map((day, idx) => {
            const key = toDateKey(day);
            const isToday = key === todayKey;
            const isSelected = key === selectedDateKey;
            const dayPlans = allTodoPlans.filter((p) => doesPlanMatchDate(p, key));
            const dayBilling = billingEventsByDate.get(key) ?? [];
            const hasHighPriority = dayPlans.some((p) => p.priority === "high");
            const hasRenewal = dayBilling.some((ev) => ev.kind === "renewal");
            const hasPastOnlyRenewal = hasRenewal && dayBilling.every((ev) => ev.isPast);
            const hasReset = dayBilling.some((ev) => ev.kind === "quota_reset");

            const tooltipParts: string[] = [];
            if (dayPlans.length > 0) tooltipParts.push(`${dayPlans.length} 项待办`);
            for (const ev of dayBilling) {
              tooltipParts.push(`${ev.title}（${ev.subtitle}）`);
            }

            return (
              <button
                key={key}
                type="button"
                title={tooltipParts.length > 0 ? tooltipParts.join("\n") : undefined}
                onClick={() => setSelectedDateKey((prev) => (prev === key ? null : key))}
                className={cn(
                  "flex flex-col items-center justify-center rounded-[14px] py-2.5 px-1 cursor-pointer transition-all duration-150 outline-none border-0",
                  !isSelected && "bg-transparent hover:bg-[var(--bg-hover)]",
                )}
                style={{
                  background: isSelected ? "var(--accent)" : undefined,
                  color: isSelected ? "var(--accent-ink)" : "var(--ink-primary)",
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 400,
                    color: isSelected ? "var(--accent-ink)" : "var(--ink-muted)",
                    opacity: isSelected ? 0.72 : 1,
                  }}
                >
                  周{WEEKDAY_LABELS[idx]}
                </span>

                <span
                  className="tp-tabular mt-1.5 flex h-8 w-8 items-center justify-center rounded-full"
                  style={{
                    fontSize: 15.5,
                    fontWeight: isSelected || isToday ? 500 : 400,
                    background: !isSelected && isToday ? "var(--bg-subtle)" : "transparent",
                    border: !isSelected && isToday ? "0.5px solid var(--edge-strong)" : "0.5px solid transparent",
                  }}
                >
                  {day.getDate()}
                </span>

                {/* Subtle indicator dots */}
                <div className="mt-1.5 flex h-2 items-center justify-center gap-1">
                  {dayPlans.length > 0 ? (
                    <span
                      className="h-[5px] w-[5px] rounded-full"
                      style={{
                        background: isSelected
                          ? "var(--accent-ink)"
                          : hasHighPriority
                            ? "var(--status-danger)"
                            : "var(--ink-primary)",
                      }}
                    />
                  ) : null}
                  {hasRenewal || hasReset ? (
                    <span
                      className="flex h-[6.5px] w-[6.5px] items-center justify-center rounded-full"
                      style={{
                        border: isSelected
                          ? "1.3px solid var(--accent-ink)"
                          : hasPastOnlyRenewal
                            ? "1.2px solid var(--ink-muted)"
                            : hasRenewal
                              ? "1.35px solid var(--ink-primary)"
                              : "1.25px solid var(--ink-tertiary)",
                      }}
                    >
                      {hasRenewal ? (
                        <span
                          className="h-[2px] w-[2px] rounded-full"
                          style={{
                            background: isSelected
                              ? "var(--accent-ink)"
                              : hasPastOnlyRenewal
                                ? "var(--ink-muted)"
                                : "var(--ink-primary)",
                          }}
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

      {/* Spacious Editorial Agenda */}
      <div className="flex flex-col gap-8">
        {/* Section 1: 待办事项 */}
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between px-0.5 pb-1">
            <div className="flex items-baseline gap-2">
              <h2
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: "var(--ink-secondary)",
                  letterSpacing: "-0.01em",
                }}
              >
                待办事项
              </h2>
              <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                {visibleTodos.length}
              </span>
            </div>

            <button
              type="button"
              onClick={() => onOpenNewModal("", selectedDateKey)}
              className="inline-flex items-center gap-1 rounded-[8px] border-0 bg-transparent px-2 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}
            >
              <Plus size={12.5} />
              {selectedDateKey ? "为这天添加" : "添加待办"}
            </button>
          </div>

          {plansLoading ? (
            <div className="py-10 text-center" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-muted)" }}>
              正在加载待办与提醒…
            </div>
          ) : allTodoPlans.length === 0 && donePlans.length === 0 ? (
            <EmptyState
              icon={<ListChecks size={22} strokeWidth={1.55} />}
              title="还没有待办与提醒"
              body="记录今天要做的事，支持设置提醒时间、周期重复，或一键交给 Bot 处理。"
              action={
                <Button size="sm" variant="primary" onClick={() => onOpenNewModal("", selectedDateKey)}>
                  <Plus size={14} /> 新建待办
                </Button>
              }
            />
          ) : visibleTodos.length === 0 ? (
            <div
              className="flex items-center justify-between py-6 px-1"
              style={{
                borderTop: "0.5px solid var(--edge-hairline)",
                fontSize: 13,
                fontWeight: 400,
                color: "var(--ink-muted)",
              }}
            >
              <span>{selectedDayLabel ? `${selectedDayLabel} 没有待办事项` : "所有待办均已完成"}</span>
            </div>
          ) : (
            <div className="flex flex-col" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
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
                    className="group flex items-start gap-3.5 px-2 py-3.5 transition-colors hover:bg-[var(--bg-hover)]/60"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    <button
                      type="button"
                      aria-label={`标记「${plan.title}」为已完成`}
                      onClick={() => void onTogglePlan(plan)}
                      className="mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-transparent cursor-pointer transition-colors hover:border-[var(--ink-primary)]"
                      style={{
                        border:
                          plan.priority === "high"
                            ? "1.5px solid var(--status-danger)"
                            : "1.4px solid var(--edge-strong)",
                      }}
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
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
                            className="inline-flex items-center gap-1"
                            style={{ fontSize: 11.5, fontWeight: 400, color: pri.textColor }}
                          >
                            <span className="h-1.5 w-1.5 rounded-full" style={{ background: pri.dotColor }} />
                            {pri.label}
                          </span>
                        ) : null}
                      </div>

                      {plan.note ? (
                        <p
                          className="mt-1 whitespace-pre-wrap"
                          style={{ fontSize: 12.5, fontWeight: 400, lineHeight: 1.55, color: "var(--ink-tertiary)" }}
                        >
                          {plan.note}
                        </p>
                      ) : null}

                      {dueInfo || remindText || repeatText || linkedBot ? (
                        <div
                          className="tp-tabular mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1"
                          style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                        >
                          {dueInfo ? (
                            <span
                              className="inline-flex items-center gap-1"
                              style={{ color: dueInfo.overdue ? "var(--status-danger)" : "var(--ink-tertiary)" }}
                            >
                              <CalendarClock size={11} />
                              {dueInfo.label}
                            </span>
                          ) : null}
                          {remindText ? (
                            <span className="inline-flex items-center gap-1">
                              <Bell size={10.5} />
                              {remindText}
                            </span>
                          ) : null}
                          {repeatText ? (
                            <span className="inline-flex items-center gap-1">
                              <Repeat size={10.5} />
                              {repeatText}
                            </span>
                          ) : null}
                          {linkedBot ? (
                            <span className="inline-flex items-center gap-1.5">
                              <BotAvatar bot={linkedBot} size={14} />
                              {linkedBot.name}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
                      {hasBots ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={dispatchingId === plan.id}
                          title={`发送给 ${linkedBot?.name ?? defaultBotName} 并跳转对话`}
                          onClick={() => void onDispatchPlan(plan)}
                        >
                          <Send size={11} />
                          {dispatchingId === plan.id ? "派发中…" : "交给 Bot"}
                        </Button>
                      ) : null}

                      <button
                        type="button"
                        aria-label={`编辑「${plan.title}」`}
                        onClick={() => onOpenEditModal(plan)}
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <Pencil size={13} />
                      </button>

                      <button
                        type="button"
                        aria-label={`删除「${plan.title}」`}
                        onClick={() => void onDeletePlan(plan.id)}
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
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

          {/* Collapsible Completed */}
          {visibleDone.length > 0 ? (
            <div className="mt-2 flex flex-col">
              <button
                type="button"
                onClick={() => setDoneExpanded((v) => !v)}
                className="flex items-center gap-1.5 self-start rounded-[8px] border-0 bg-transparent px-1 py-1.5 cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}
              >
                {doneExpanded ? <ChevronDown size={13.5} /> : <ChevronRight size={13.5} />}
                <span>已完成 · {visibleDone.length}</span>
              </button>

              {doneExpanded ? (
                <div className="mt-1 flex flex-col" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
                  {visibleDone.map((plan) => (
                    <article
                      key={plan.id}
                      className="group flex items-center gap-3 px-2 py-2.5"
                      style={{
                        borderBottom: "0.5px solid var(--edge-hairline)",
                        opacity: 0.65,
                      }}
                    >
                      <button
                        type="button"
                        aria-label={`恢复「${plan.title}」为待办`}
                        onClick={() => void onTogglePlan(plan)}
                        className="flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full border-0 cursor-pointer"
                        style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)" }}
                      >
                        <Check size={10.5} strokeWidth={2.5} />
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
                            {timeAgo(plan.completedAt)}
                          </span>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        aria-label={`删除已完成待办「${plan.title}」`}
                        onClick={() => void onDeletePlan(plan.id)}
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-hover)]"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        <Trash2 size={12.5} />
                      </button>
                    </article>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* Section 2: 订阅续费与周重置 */}
        {visibleBillingEvents.length > 0 ? (
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-0.5 pb-1">
              <div className="flex items-baseline gap-2">
                <h2
                  style={{
                    fontSize: 13,
                    fontWeight: 500,
                    color: "var(--ink-secondary)",
                    letterSpacing: "-0.01em",
                  }}
                >
                  订阅续费与周重置
                </h2>
                <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                  {selectedDayLabel ? `${visibleBillingEvents.length}` : `本周 ${visibleBillingEvents.length}`}
                </span>
              </div>

              <button
                type="button"
                onClick={() => onEditSubscription(null)}
                className="border-0 bg-transparent p-0 cursor-pointer transition-colors hover:underline"
                style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}
              >
                编辑订阅
              </button>
            </div>

            <div className="flex flex-col" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
              {visibleBillingEvents.map((ev) => {
                const evDate = fromDateKey(ev.dateKey);
                const dateBadge = `${evDate.getMonth() + 1}月${evDate.getDate()}日`;

                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => onEditSubscription(ev.rowId)}
                    className="group flex w-full items-center justify-between gap-3 border-0 bg-transparent px-2 py-3 text-left cursor-pointer transition-colors hover:bg-[var(--bg-hover)]/60"
                    style={{
                      borderBottom: "0.5px solid var(--edge-hairline)",
                      opacity: ev.isPast ? 0.72 : 1,
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <BrandLogo slug={ev.brandSlug} name={ev.engineTag} size={28} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className="truncate"
                            style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {ev.title}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 400,
                              background: "var(--bg-subtle)",
                              color: ev.isPast ? "var(--ink-muted)" : "var(--ink-secondary)",
                            }}
                          >
                            {ev.statusLabel}
                          </span>
                        </div>
                        <div
                          className="tp-tabular mt-0.5 truncate"
                          style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}
                        >
                          {!selectedDateKey ? `${dateBadge} · ` : ""}
                          {ev.subtitle}
                        </div>
                      </div>
                    </div>

                    <div className="tp-tabular flex shrink-0 items-center gap-2">
                      {ev.shortAmount ? (
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 500,
                            color: ev.isPast ? "var(--ink-secondary)" : "var(--ink-primary)",
                          }}
                        >
                          {ev.shortAmount}
                        </span>
                      ) : ev.timeLabel ? (
                        <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                          {ev.timeLabel}
                        </span>
                      ) : null}
                      <Pencil
                        size={12}
                        className="opacity-0 transition-opacity group-hover:opacity-70"
                        style={{ color: "var(--ink-muted)" }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
