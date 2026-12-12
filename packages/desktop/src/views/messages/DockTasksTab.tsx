import type { SubagentRun, TaskLineItem } from "@3pace/shared";
import { Badge, BotAvatar, cn } from "@3pace/ui";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Loader2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

export interface DockTasksTabProps {
  threadId: string;
  focusedBotId?: string | null;
  focusedTaskId?: string | null;
}

export function focusTask(runIdOrMsgId: string): void {
  if (typeof window === "undefined") return;
  const target = runIdOrMsgId.trim();
  if (!target) return;
  window.dispatchEvent(new CustomEvent("3pace:focus-dock-task", { detail: { target } }));
}

type TaskStatusFilter = "all" | "running" | "done";
type TaskScopeOption = "thread" | "all";

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function formatRelativeTime(timestamp?: number | null): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "刚刚";
  const now = Date.now();
  const diffMs = Math.max(0, now - timestamp);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin}分钟前`;

  const diffHours = Math.floor(diffMin / 60);
  const nowDate = new Date(now);
  const targetDate = new Date(timestamp);

  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;

  if (timestamp >= startOfToday) {
    return `${diffHours}小时前`;
  }
  if (timestamp >= startOfYesterday) {
    return "昨天";
  }

  const diffDays = Math.floor((startOfToday - timestamp) / 86_400_000) + 1;
  if (diffDays < 7) {
    return `${diffDays}天前`;
  }

  return `${targetDate.getMonth() + 1}月${targetDate.getDate()}日`;
}

function TaskStatusIndicator({ status }: { status: TaskLineItem["status"] }) {
  if (status === "running") {
    return (
      <span
        className="h-2 w-2 shrink-0 rounded-full bg-emerald-500 animate-pulse"
        title="进行中"
      />
    );
  }
  if (status === "done") {
    return (
      <CheckCircle2
        size={13.5}
        strokeWidth={1.85}
        className="shrink-0 text-emerald-600/75"
      />
    );
  }
  if (status === "waiting_user") {
    return (
      <span
        className="h-2 w-2 shrink-0 rounded-full bg-amber-500/85"
        title="等待确认"
      />
    );
  }
  return (
    <AlertCircle
      size={13.5}
      strokeWidth={1.85}
      className="shrink-0 text-rose-500/80"
    />
  );
}

function StepStatusIcon({ status }: { status: TaskLineItem["steps"][number]["status"] }) {
  if (status === "done") {
    return (
      <CheckCircle2
        size={12.5}
        strokeWidth={1.85}
        className="shrink-0 text-emerald-600/70"
      />
    );
  }
  if (status === "running") {
    return (
      <Loader2
        size={12.5}
        strokeWidth={1.9}
        className="shrink-0 animate-spin text-[#1F2329]"
      />
    );
  }
  if (status === "blocked") {
    return (
      <AlertCircle
        size={12.5}
        strokeWidth={1.85}
        className="shrink-0 text-amber-500/85"
      />
    );
  }
  return (
    <Circle
      size={12}
      strokeWidth={1.65}
      className="shrink-0 text-[#B0B7C3]"
    />
  );
}

function SubagentStatusBadge({ status }: { status: SubagentRun["status"] }) {
  if (status === "running") {
    return <Badge tone="online">进行中</Badge>;
  }
  if (status === "failed") {
    return <Badge tone="danger">失败</Badge>;
  }
  return <Badge tone="neutral">已完成</Badge>;
}

export function DockTasksTab({ threadId, focusedBotId, focusedTaskId }: DockTasksTabProps) {
  const { snapshot } = useAppState();
  const [statusFilter, setStatusFilter] = useState<TaskStatusFilter>("all");
  const [scopeOverride, setScopeOverride] = useState<TaskScopeOption | null>(null);
  const [expandedTasks, setExpandedTasks] = useState<Record<string, boolean>>({});
  const [eventFocusedTaskId, setEventFocusedTaskId] = useState<string | null>(null);

  useEffect(() => {
    setScopeOverride(null);
  }, [threadId]);

  useEffect(() => {
    const onFocusTask = (ev: Event) => {
      const target = (ev as CustomEvent<{ target?: string }>).detail?.target?.trim();
      if (!target) return;
      setEventFocusedTaskId(target);
    };
    window.addEventListener("3pace:focus-dock-task", onFocusTask);
    return () => window.removeEventListener("3pace:focus-dock-task", onFocusTask);
  }, []);

  const activeFocusTarget = eventFocusedTaskId ?? focusedTaskId ?? null;
  useEffect(() => {
    if (!activeFocusTarget) return;
    const match = snapshot.taskLines.find(
      (t) =>
        t.id === activeFocusTarget ||
        t.cardMessageId === activeFocusTarget ||
        t.liveTaskCard?.taskLineId === activeFocusTarget,
    );
    if (!match) return;
    setStatusFilter("all");
    if (match.threadId !== threadId) {
      setScopeOverride("all");
    }
    setExpandedTasks((prev) => ({ ...prev, [match.id]: true }));
  }, [activeFocusTarget, snapshot.taskLines, threadId]);

  const botById = useMemo(
    () => new Map(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots],
  );

  const botByName = useMemo(
    () => new Map(snapshot.bots.map((b) => [b.name.toLowerCase(), b])),
    [snapshot.bots],
  );

  const threadTitleById = useMemo(
    () => new Map(snapshot.threads.map((t) => [t.id, t.title])),
    [snapshot.threads],
  );

  const threadTasks = useMemo(
    () => snapshot.taskLines.filter((t) => t.threadId === threadId),
    [snapshot.taskLines, threadId],
  );

  const hasOtherThreadTasks = useMemo(
    () => snapshot.taskLines.some((t) => t.threadId !== threadId),
    [snapshot.taskLines, threadId],
  );

  const effectiveScope: TaskScopeOption = useMemo(() => {
    if (scopeOverride) return scopeOverride;
    return threadTasks.length > 0 ? "thread" : "all";
  }, [scopeOverride, threadTasks.length]);

  const scopedTasks = useMemo(() => {
    const base = effectiveScope === "thread" ? threadTasks : snapshot.taskLines;
    const rankStatus = (s: TaskLineItem["status"]) => {
      if (s === "running") return 3;
      if (s === "waiting_user") return 2;
      if (s === "failed") return 1;
      return 0;
    };

    return [...base].sort((a, b) => {
      const aInThread = a.threadId === threadId ? 1 : 0;
      const bInThread = b.threadId === threadId ? 1 : 0;
      if (aInThread !== bInThread) return bInThread - aInThread;

      if (focusedBotId) {
        const aFocus = a.leadBotId === focusedBotId ? 1 : 0;
        const bFocus = b.leadBotId === focusedBotId ? 1 : 0;
        if (aFocus !== bFocus) return bFocus - aFocus;
      }

      const statusDiff = rankStatus(b.status) - rankStatus(a.status);
      if (statusDiff !== 0) return statusDiff;

      const aTime = a.completedAt ?? a.updatedAt ?? a.createdAt ?? 0;
      const bTime = b.completedAt ?? b.updatedAt ?? b.createdAt ?? 0;
      return bTime - aTime;
    });
  }, [effectiveScope, threadTasks, snapshot.taskLines, threadId, focusedBotId]);

  const stats = useMemo(() => {
    let runningCount = 0;
    let doneCount = 0;
    for (const t of scopedTasks) {
      if (t.status === "running" || t.status === "waiting_user") {
        runningCount += 1;
      } else if (t.status === "done") {
        doneCount += 1;
      }
    }
    return {
      runningCount,
      doneCount,
      totalCount: scopedTasks.length,
    };
  }, [scopedTasks]);

  const filteredTasks = useMemo(() => {
    if (statusFilter === "running") {
      return scopedTasks.filter((t) => t.status === "running" || t.status === "waiting_user");
    }
    if (statusFilter === "done") {
      return scopedTasks.filter((t) => t.status === "done");
    }
    return scopedTasks;
  }, [scopedTasks, statusFilter]);

  if (snapshot.taskLines.length === 0) {
    return (
      <div
        className="flex min-h-[124px] flex-col items-center justify-center rounded-[12px] px-4 py-7 text-center"
        style={{
          background: "color-mix(in srgb, var(--bg-elevated) 55%, transparent)",
          border: "0.5px dashed var(--edge-hairline)",
          color: "var(--ink-tertiary)",
          fontSize: 12,
          lineHeight: 1.6,
        }}
      >
        暂无任务记录 · 发送任务指令后在此追踪实时与历史完成度
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      {/* Single Clean Compact Filter Row */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex min-w-0 items-center gap-0.5">
          {(
            [
              { id: "all" as const, label: "全部", count: stats.totalCount },
              { id: "running" as const, label: "进行中", count: stats.runningCount },
              { id: "done" as const, label: "已完成", count: stats.doneCount },
            ]
          ).map((pill) => {
            const active = statusFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setStatusFilter(pill.id)}
                className={cn(
                  "inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[11.5px] outline-none transition-colors focus:outline-none",
                  active
                    ? "bg-[#F0F1F4] font-medium text-[#111315]"
                    : "bg-transparent font-normal text-[#6B7280] hover:bg-[#F6F7F9] hover:text-[#1F2329]",
                )}
              >
                <span>{pill.label}</span>
                <span
                  className={cn(
                    "tp-tabular text-[11px]",
                    active ? "text-[#4B5563]" : "text-[#9CA3AF]",
                  )}
                >
                  {pill.count}
                </span>
              </button>
            );
          })}
        </div>

        {hasOtherThreadTasks ? (
          <div className="inline-flex shrink-0 items-center rounded-[7px] bg-[#F3F4F6] p-0.5">
            {(
              [
                { id: "thread" as const, label: "本会话" },
                { id: "all" as const, label: "全部" },
              ]
            ).map((sc) => {
              const active = effectiveScope === sc.id;
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => setScopeOverride(sc.id)}
                  className={cn(
                    "h-[20px] cursor-pointer rounded-[5px] border-0 px-1.5 text-[10.5px] outline-none transition-colors focus:outline-none",
                    active
                      ? "bg-white font-medium text-[#111315] shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                      : "bg-transparent text-[#6B7280] hover:text-[#1F2329]",
                  )}
                >
                  {sc.label}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {filteredTasks.length === 0 ? (
        <div
          className="flex min-h-[88px] items-center justify-center rounded-[10px] border border-dashed border-[#E5E7EB] bg-white/60 px-3 py-5 text-center text-[11.5px] text-[#86909C]"
        >
          {effectiveScope === "thread" && threadTasks.length === 0 && hasOtherThreadTasks
            ? "当前会话暂无任务，点击右上角「全部」可查看历史记录"
            : statusFilter === "running"
              ? "当前没有进行中的任务"
              : "暂无符合筛选条件的任务记录"}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {filteredTasks.map((task) => {
            const defaultExpanded = task.status === "running" || task.status === "waiting_user";
            const isExpanded = expandedTasks[task.id] ?? defaultExpanded;
            const hasDetails = task.steps.length > 0 || task.subagents.length > 0;

            const leadBot = botById.get(task.leadBotId);
            const totalSteps = task.steps.length;
            const doneSteps = task.steps.filter((s) => s.status === "done").length;

            const pct =
              task.status === "done"
                ? 100
                : typeof task.progressPct === "number"
                  ? clampPct(task.progressPct)
                  : totalSteps > 0
                    ? clampPct((doneSteps / totalSteps) * 100)
                    : task.status === "running"
                      ? 30
                      : 0;

            const ratioText =
              totalSteps > 0
                ? `${doneSteps}/${totalSteps}`
                : task.status === "done" || typeof task.progressPct === "number"
                  ? `${pct}%`
                  : task.status === "running"
                    ? "进行中"
                    : task.status === "waiting_user"
                      ? "待拍板"
                      : "已中断";

            const showProgressBar =
              totalSteps > 0 ||
              task.status === "running" ||
              task.status === "waiting_user" ||
              typeof task.progressPct === "number";

            const isHighlighted = Boolean(focusedBotId && task.leadBotId === focusedBotId);
            const isOtherThread = task.threadId !== threadId;
            const otherThreadName = isOtherThread ? threadTitleById.get(task.threadId) : undefined;
            const relTime = formatRelativeTime(task.completedAt ?? task.updatedAt ?? task.createdAt);
            const isActiveTask = task.status === "running" || task.status === "waiting_user";

            return (
              <div
                key={task.id}
                className={cn(
                  "flex flex-col overflow-hidden rounded-[10px] border bg-white shadow-none transition-colors",
                  isHighlighted
                    ? "border-[#C8CDD5]"
                    : "border-[#EFEFEF] hover:border-[#DCDFE4]",
                )}
              >
                {/* Clickable Task Summary Row */}
                <button
                  type="button"
                  onClick={() => {
                    if (!hasDetails) return;
                    setExpandedTasks((prev) => ({ ...prev, [task.id]: !isExpanded }));
                  }}
                  className={cn(
                    "flex w-full flex-col gap-2 border-0 bg-transparent px-3 py-2.5 text-left outline-none transition-colors focus:outline-none",
                    hasDetails ? "cursor-pointer hover:bg-[#FAFBFD]" : "cursor-default",
                  )}
                >
                  {/* Line 1: Status Dot/Icon + Title + Completion Ratio */}
                  <div className="flex w-full items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <TaskStatusIndicator status={task.status} />
                      <span className="truncate text-[12.5px] font-medium leading-[1.45] -tracking-[0.005em] text-[#1F2329]">
                        {task.title}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <span
                        className={cn(
                          "tp-tabular text-[11px] font-normal",
                          task.status === "done"
                            ? "text-emerald-600/75"
                            : task.status === "waiting_user"
                              ? "text-amber-600/85"
                              : task.status === "running"
                                ? "font-medium text-[#1F2329]"
                                : "text-[#86909C]",
                        )}
                      >
                        {ratioText}
                      </span>
                      {totalSteps > 0 && pct > 0 && pct < 100 ? (
                        <span className="tp-tabular text-[10.5px] text-[#9CA3AF]">
                          ({pct}%)
                        </span>
                      ) : null}
                      {hasDetails ? (
                        isExpanded ? (
                          <ChevronDown size={12} className="text-[#9CA3AF]" />
                        ) : (
                          <ChevronRight size={12} className="text-[#9CA3AF]" />
                        )
                      ) : null}
                    </div>
                  </div>

                  {/* Delicate Hairline Progress Bar (2px calm for done, 3px active for in-progress) */}
                  {showProgressBar ? (
                    <div
                      className={cn(
                        "w-full overflow-hidden rounded-full bg-[#ECEEF2]",
                        isActiveTask ? "h-[3px]" : "h-[2px]",
                      )}
                    >
                      <div
                        className={cn(
                          "h-full rounded-full transition-all duration-300",
                          task.status === "done"
                            ? "bg-emerald-500/55"
                            : task.status === "running"
                              ? "bg-[#111315] animate-pulse"
                              : task.status === "waiting_user"
                                ? "bg-amber-500/80"
                                : "bg-rose-500/75",
                        )}
                        style={{
                          width: `${Math.max(pct, task.status === "running" ? 12 : 0)}%`,
                        }}
                      />
                    </div>
                  ) : null}

                  {/* Subtitle: Lead Bot Mini Avatar + Name + Optional Thread + Relative Time */}
                  <div className="flex w-full items-center justify-between gap-2 text-[11px] text-[#86909C]">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <BotAvatar
                        bot={leadBot ?? { id: task.leadBotId || task.id, name: "AI" }}
                        size={14}
                        staticOnly
                      />
                      <span className="truncate">{leadBot?.name ?? "AI 助手"}</span>
                      {otherThreadName ? (
                        <span className="max-w-[96px] truncate text-[#A0A8B3]">
                          · {otherThreadName}
                        </span>
                      ) : null}
                    </span>

                    <span className="tp-tabular shrink-0 text-[10.5px] text-[#9CA3AF]">
                      {relTime}
                    </span>
                  </div>
                </button>

                {/* Expandable Step-by-Step Checklist & Subagents */}
                {hasDetails && isExpanded ? (
                  <div className="flex flex-col gap-2 border-t border-[#F2F3F5] px-3 pt-2 pb-2.5">
                    {task.steps.length > 0 ? (
                      <div className="flex flex-col gap-1.5">
                        {task.steps.map((st) => {
                          const stepBot = st.assigneeName
                            ? botByName.get(st.assigneeName.toLowerCase())
                            : undefined;
                          return (
                            <div
                              key={st.id}
                              className="flex items-center justify-between gap-2 py-0.5 text-[11.5px]"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <StepStatusIcon status={st.status} />
                                <span
                                  className={cn(
                                    "truncate",
                                    st.status === "done"
                                      ? "font-normal text-[#86909C]"
                                      : st.status === "running"
                                        ? "font-medium text-[#1F2329]"
                                        : "font-normal text-[#4B5563]",
                                  )}
                                >
                                  {st.title}
                                </span>
                              </div>

                              {st.assigneeName ? (
                                <span className="flex shrink-0 items-center gap-1 text-[10.5px] text-[#86909C]">
                                  {stepBot ? <BotAvatar bot={stepBot} size={13} staticOnly /> : null}
                                  <span>{st.assigneeName}</span>
                                </span>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}

                    {task.subagents.length > 0 ? (
                      <div
                        className={cn(
                          "flex flex-col gap-1.5 pt-1.5",
                          task.steps.length > 0 ? "border-t border-[#F2F3F5]" : undefined,
                        )}
                      >
                        <span className="text-[10.5px] font-medium text-[#86909C]">
                          协作子代理 ({task.subagents.length})
                        </span>
                        {task.subagents.map((sub) => {
                          const subBot = botById.get(sub.botId);
                          return (
                            <div
                              key={sub.id}
                              className="flex flex-col gap-1 rounded-[8px] border border-[#EFEFEF] bg-[#FAFBFD] px-2.5 py-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  {sub.status === "running" ? (
                                    <Loader2
                                      size={11}
                                      className="shrink-0 animate-spin text-emerald-600/80"
                                    />
                                  ) : subBot ? (
                                    <BotAvatar bot={subBot} size={14} staticOnly />
                                  ) : null}
                                  <span className="truncate text-[11.5px] font-medium text-[#1F2329]">
                                    {sub.role}
                                  </span>
                                </div>
                                <SubagentStatusBadge status={sub.status} />
                              </div>
                              {sub.summary ? (
                                <div className="text-[11px] leading-[1.45] text-[#86909C]">
                                  {sub.summary}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
