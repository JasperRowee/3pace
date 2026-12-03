import type { Bot } from "@3pace/shared";
import { BotAvatar, Button, cn } from "@3pace/ui";
import {
  Bell,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Gauge,
  ListChecks,
  Pencil,
  Plus,
  Repeat,
  Send,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState } from "../../components/Page.tsx";
import { ModelFamilyIcon } from "../messages/ComposerControls.tsx";
import {
  PRIORITY_META,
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
  timeAgo,
  toDateKey,
  type PlanItem,
  type QuotaMilestone,
} from "./types.ts";

interface WeekPlansTabProps {
  plans: PlanItem[];
  plansLoading: boolean;
  nowMs: number;
  bots: Bot[];
  defaultBotId: string;
  defaultBotName: string;
  quotaMilestones: QuotaMilestone[];
  dispatchingId: string | null;
  submittingQuick: boolean;
  onQuickAdd: (title: string, selectedDateKey: string | null) => Promise<void>;
  onOpenNewModal: (prefillTitle?: string, prefillDateKey?: string | null) => void;
  onOpenEditModal: (plan: PlanItem) => void;
  onTogglePlan: (plan: PlanItem) => Promise<void>;
  onDeletePlan: (planId: string) => Promise<void>;
  onDispatchPlan: (plan: PlanItem) => Promise<void>;
}

export function WeekPlansTab({
  plans,
  plansLoading,
  nowMs,
  bots,
  defaultBotName,
  quotaMilestones,
  dispatchingId,
  submittingQuick,
  onQuickAdd,
  onOpenNewModal,
  onOpenEditModal,
  onTogglePlan,
  onDeletePlan,
  onDispatchPlan,
}: WeekPlansTabProps) {
  const today = useMemo(() => startOfDay(new Date(nowMs)), [Math.floor(nowMs / 60_000)]);
  const todayKey = useMemo(() => toDateKey(today), [today]);

  const [weekAnchor, setWeekAnchor] = useState<Date>(() => startOfDay(new Date()));
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null); // null = 全部待办
  const [quickTitle, setQuickTitle] = useState("");
  const [doneExpanded, setDoneExpanded] = useState(false);

  const weekDays = useMemo(() => getWeekDays(weekAnchor), [weekAnchor]);
  const weekNumber = useMemo(() => getIsoWeekNumber(weekDays[0]!), [weekDays]);
  const weekMonthTitle = useMemo(() => {
    const mid = weekDays[3]!;
    return `${mid.getFullYear()}年${mid.getMonth() + 1}月 · 第 ${weekNumber} 周`;
  }, [weekDays, weekNumber]);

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

  // Map dateKey -> quota milestones
  const milestonesByDate = useMemo(() => {
    const map = new Map<string, QuotaMilestone[]>();
    for (const m of quotaMilestones) {
      const list = map.get(m.dateKey) ?? [];
      list.push(m);
      map.set(m.dateKey, list);
    }
    return map;
  }, [quotaMilestones]);

  // Visible todos based on selectedDateKey (null = all)
  const visibleTodos = useMemo(() => {
    if (!selectedDateKey) return allTodoPlans;
    return allTodoPlans.filter((p) => doesPlanMatchDate(p, selectedDateKey));
  }, [allTodoPlans, selectedDateKey]);

  const visibleDone = useMemo(() => {
    if (!selectedDateKey) return donePlans;
    return donePlans.filter((p) => doesPlanMatchDate(p, selectedDateKey));
  }, [donePlans, selectedDateKey]);

  // Quota milestones shown for selected day (or today in all view)
  const visibleMilestones = useMemo(() => {
    const targetKey = selectedDateKey ?? todayKey;
    return milestonesByDate.get(targetKey) ?? [];
  }, [milestonesByDate, selectedDateKey, todayKey]);

  const selectedDayHeading = useMemo(() => {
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

  const hasBots = bots.length > 0;

  return (
    <div className="flex flex-col gap-5">
      {/* 7-Day Week Calendar Strip */}
      <section
        className="flex flex-col gap-3 rounded-[18px] p-4"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className="tp-tabular"
              style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)", letterSpacing: "-0.01em" }}
            >
              {weekMonthTitle}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedDateKey(null)}
              className="rounded-full border-0 px-2.5 py-1 cursor-pointer transition-colors"
              style={{
                background: selectedDateKey === null ? "var(--accent)" : "var(--bg-elevated)",
                color: selectedDateKey === null ? "var(--accent-ink)" : "var(--ink-secondary)",
                fontSize: 11.5,
                fontWeight: selectedDateKey === null ? 500 : 400,
                border: selectedDateKey === null ? "0.5px solid var(--accent)" : "0.5px solid var(--edge-hairline)",
              }}
            >
              全部待办 · {allTodoPlans.length}
            </button>

            <div
              className="inline-flex items-center rounded-full p-0.5"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <button
                type="button"
                aria-label="上一周"
                onClick={() => setWeekAnchor((prev) => addDays(prev, -7))}
                className="flex h-6 items-center gap-0.5 rounded-full border-0 bg-transparent px-2 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}
              >
                <ChevronLeft size={13} />
                上周
              </button>
              <button
                type="button"
                onClick={() => {
                  setWeekAnchor(today);
                  setSelectedDateKey(todayKey);
                }}
                className="flex h-6 items-center rounded-full border-0 bg-transparent px-2 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-primary)" }}
              >
                今天
              </button>
              <button
                type="button"
                aria-label="下一周"
                onClick={() => setWeekAnchor((prev) => addDays(prev, 7))}
                className="flex h-6 items-center gap-0.5 rounded-full border-0 bg-transparent px-2 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}
              >
                下周
                <ChevronRight size={13} />
              </button>
            </div>
          </div>
        </div>

        {/* 7 Day Cards */}
        <div className="grid grid-cols-7 gap-1.5">
          {weekDays.map((day, idx) => {
            const key = toDateKey(day);
            const isToday = key === todayKey;
            const isSelected = key === selectedDateKey;
            const dayPlans = allTodoPlans.filter((p) => doesPlanMatchDate(p, key));
            const dayMilestones = milestonesByDate.get(key) ?? [];
            const hasHighPriority = dayPlans.some((p) => p.priority === "high");

            const tooltipParts: string[] = [];
            if (dayPlans.length > 0) tooltipParts.push(`${dayPlans.length} 项待办`);
            if (dayMilestones.length > 0) {
              tooltipParts.push(
                dayMilestones.map((m) => `额度重置 ${m.engineTag} ${m.windowLabel} ${m.timeLabel}`).join(" / "),
              );
            }

            return (
              <button
                key={key}
                type="button"
                title={tooltipParts.join(" · ") || undefined}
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

                {/* Micro indicator dots: todos + quota reset */}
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
                        opacity: isSelected ? 0.75 : 0.8,
                      }}
                    />
                  ) : null}
                  {dayMilestones.length > 0 ? (
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        background: "transparent",
                        border: `1.5px solid ${isSelected ? "var(--accent-ink)" : "var(--ink-tertiary)"}`,
                      }}
                    />
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Minimalist Quick-Add Bar */}
      <div
        className="flex items-center gap-2 rounded-[16px] px-3.5 py-2 transition-colors focus-within:border-[var(--edge-strong)]"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <Plus size={15} strokeWidth={1.8} style={{ color: "var(--ink-muted)" }} className="shrink-0" />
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
          placeholder={
            selectedDateKey
              ? `为 ${selectedDayHeading} 写下一项待办或提醒，按 Enter 添加…`
              : "写下一项工作待办或提醒，按 Enter 快速添加…"
          }
          className="min-w-0 flex-1 border-0 bg-transparent py-1.5 outline-none"
          style={{ fontSize: 13.5, color: "var(--ink-primary)" }}
        />
        {quickTitle.trim() ? (
          <Button size="xs" variant="primary" disabled={submittingQuick} onClick={() => void submitQuick()}>
            添加
          </Button>
        ) : null}
        <button
          type="button"
          onClick={() => onOpenNewModal(quickTitle.trim(), selectedDateKey)}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border-0 px-2.5 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
          style={{ background: "var(--bg-subtle)", fontSize: 12, color: "var(--ink-secondary)" }}
        >
          <SlidersHorizontal size={11.5} />
          详情
        </button>
      </div>

      {/* Quota Reset Milestones for Selected Day (or Today) */}
      {visibleMilestones.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {visibleMilestones.map((m) => (
            <div
              key={m.id}
              className="flex items-center justify-between gap-3 rounded-[13px] px-3.5 py-2"
              style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Gauge size={13} strokeWidth={1.7} style={{ color: "var(--ink-muted)" }} className="shrink-0" />
                <ModelFamilyIcon family={m.family} size={12.5} />
                <span className="truncate" style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                  <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>额度重置</span>
                  {" · "}
                  {m.engineTag} {m.windowLabel}
                </span>
              </div>
              <div className="tp-tabular flex shrink-0 items-center gap-2" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                {m.leftPct !== null ? <span>当前剩 {m.leftPct}%</span> : null}
                <span
                  className="rounded-full px-2 py-0.5"
                  style={{ background: "var(--bg-elevated)", color: "var(--ink-primary)", fontWeight: 500 }}
                >
                  {m.timeLabel}
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Todo List */}
      {plansLoading ? (
        <div className="py-12 text-center" style={{ fontSize: 13, color: "var(--ink-muted)" }}>
          正在加载待办与提醒…
        </div>
      ) : allTodoPlans.length === 0 && donePlans.length === 0 ? (
        <EmptyState
          icon={<ListChecks size={22} strokeWidth={1.6} />}
          title="还没有待办与提醒"
          body="在上方快速写下今天要推进的事，或点击右上角「新建待办」设定提醒与重复重置。"
        />
      ) : (
        <>
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                {selectedDayHeading} · {visibleTodos.length}
              </span>
              {selectedDateKey ? (
                <button
                  type="button"
                  onClick={() => setSelectedDateKey(null)}
                  className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
                  style={{ fontSize: 12, color: "var(--ink-muted)" }}
                >
                  查看全部待办
                </button>
              ) : null}
            </div>

            {visibleTodos.length === 0 ? (
              <div
                className="rounded-[16px] px-5 py-8 text-center"
                style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)", fontSize: 13, color: "var(--ink-muted)" }}
              >
                {selectedDateKey ? `${selectedDayHeading} 暂无待办事项` : "当前没有待办事项"}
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
                              style={{ fontSize: 11, background: "var(--bg-elevated)", color: pri.textColor }}
                            >
                              <span className="h-1.5 w-1.5 rounded-full" style={{ background: pri.dotColor }} />
                              {pri.label}
                            </span>
                          ) : null}
                        </div>

                        {plan.note ? (
                          <p
                            className="mt-1 whitespace-pre-wrap"
                            style={{ fontSize: 12.5, lineHeight: 1.55, color: "var(--ink-secondary)" }}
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

                      {/* Hover / Quick Actions */}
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
                        <span className="line-through" style={{ fontSize: 13.5, color: "var(--ink-secondary)" }}>
                          {plan.title}
                        </span>
                        {plan.completedAt ? (
                          <span className="ml-2" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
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
