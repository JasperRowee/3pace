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
        className="h-2 w-2 shrink-0 rounded-full animate-pulse"
        style={{ background: "var(--status-online)" }}
        title="进行中"
      />
    );
  }
  if (status === "done") {
    return (
      <CheckCircle2
        size={13.5}
        strokeWidth={2.1}
        className="shrink-0"
        style={{ color: "var(--status-online)" }}
      />
    );
  }
  if (status === "waiting_user") {
    return (
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ background: "var(--status-warning)" }}
        title="等待确认"
      />
    );
  }
  return (
    <AlertCircle
      size={13.5}
      strokeWidth={2}
      className="shrink-0"
      style={{ color: "var(--status-danger)" }}
    />
  );
}

function StepStatusIcon({ status }: { status: TaskLineItem["steps"][number]["status"] }) {
  if (status === "done") {
    return (
      <CheckCircle2
        size={13}
        strokeWidth={2}
        className="shrink-0"
        style={{ color: "var(--status-online)" }}
      />
    );
  }
  if (status === "running") {
    return (
      <Loader2
        size={13}
        strokeWidth={2}
        className="shrink-0 animate-spin"
        style={{ color: "var(--ink-primary)" }}
      />
    );
  }
  if (status === "blocked") {
    return (
      <AlertCircle
        size={13}
        strokeWidth={2}
        className="shrink-0"
        style={{ color: "var(--status-warning)" }}
      />
    );
  }
  return (
    <Circle
      size={12.5}
      strokeWidth={1.7}
      className="shrink-0"
      style={{ color: "var(--ink-muted)" }}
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

export function DockTasksTab({ threadId, focusedBotId }: DockTasksTabProps) {
  const { snapshot } = useAppState();
  const [statusFilter, setStatusFilter] = useState<TaskStatusFilter>("all");
  const [scopeOverride, setScopeOverride] = useState<TaskScopeOption | null>(null);
  const [expandedTasks, setExpandedTasks] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setScopeOverride(null);
  }, [threadId]);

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
      {/* Top Summary & Filter Strip */}
      <div className="flex flex-col gap-1.5 px-0.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span
            className="tp-tabular text-[11px]"
            style={{ color: "var(--ink-tertiary)" }}
          >
            进行中 {stats.runningCount} · 已完成 {stats.doneCount} · 共 {stats.totalCount}
          </span>

          {hasOtherThreadTasks ? (
            <div
              className="inline-flex items-center gap-0.5 rounded-[7px] p-0.5"
              style={{ background: "var(--bg-subtle)" }}
            >
              {(
                [
                  { id: "thread" as const, label: "本会话" },
                  { id: "all" as const, label: "全部会话" },
                ]
              ).map((sc) => {
                const active = effectiveScope === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => setScopeOverride(sc.id)}
                    className={cn(
                      "h-5 rounded-[5px] border-0 px-1.5 text-[10.5px] cursor-pointer outline-none focus:outline-none transition-colors",
                      active
                        ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                        : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    {sc.label}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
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
                  "tp-press inline-flex h-6 items-center gap-1 rounded-full border-0 px-2.5 text-[11px] cursor-pointer outline-none focus:outline-none transition-colors",
                  active
                    ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                    : "bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                )}
              >
                <span>{pill.label}</span>
                <span className="tp-tabular opacity-75">{pill.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {filteredTasks.length === 0 ? (
        <div
          className="flex min-h-[88px] items-center justify-center rounded-[11px] px-3 py-5 text-center text-[11.5px]"
          style={{
            background: "color-mix(in srgb, var(--bg-elevated) 55%, transparent)",
            border: "0.5px dashed var(--edge-hairline)",
            color: "var(--ink-tertiary)",
          }}
        >
          {effectiveScope === "thread" && threadTasks.length === 0 && hasOtherThreadTasks
            ? "当前会话暂无任务，点击右上角「全部会话」可查看历史记录"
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

            return (
              <div
                key={task.id}
                className="flex flex-col overflow-hidden rounded-[12px] transition-colors"
                style={{
                  background: "var(--bg-elevated)",
                  border: isHighlighted
                    ? "1px solid var(--edge-strong)"
                    : "0.5px solid var(--edge-hairline)",
                }}
              >
                {/* Clickable Task Summary Row */}
                <button
                  type="button"
                  onClick={() => {
                    if (!hasDetails) return;
                    setExpandedTasks((prev) => ({ ...prev, [task.id]: !isExpanded }));
                  }}
                  className={cn(
                    "flex w-full flex-col gap-1.5 border-0 bg-transparent px-3 py-2.5 text-left outline-none focus:outline-none transition-colors",
                    hasDetails ? "cursor-pointer hover:bg-[var(--bg-hover)]" : "cursor-default",
                  )}
                >
                  {/* Line 1: Status Dot/Icon + Title + Completion Ratio */}
                  <div className="flex w-full items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <TaskStatusIndicator status={task.status} />
                      <span
                        className="truncate"
                        style={{
                          fontSize: 12.5,
                          fontWeight: task.status === "running" ? 600 : 550,
                          color: "var(--ink-primary)",
                        }}
                      >
                        {task.title}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <span
                        className="tp-tabular"
                        style={{
                          fontSize: 11,
                          fontWeight: 520,
                          color:
                            task.status === "done"
                              ? "var(--status-online)"
                              : task.status === "waiting_user"
                                ? "var(--status-warning)"
                                : "var(--ink-tertiary)",
                        }}
                      >
                        {ratioText}
                      </span>
                      {totalSteps > 0 && pct > 0 && pct < 100 ? (
                        <span
                          className="tp-tabular text-[10.5px]"
                          style={{ color: "var(--ink-muted)" }}
                        >
                          ({pct}%)
                        </span>
                      ) : null}
                      {hasDetails ? (
                        isExpanded ? (
                          <ChevronDown size={12} style={{ color: "var(--ink-muted)" }} />
                        ) : (
                          <ChevronRight size={12} style={{ color: "var(--ink-muted)" }} />
                        )
                      ) : null}
                    </div>
                  </div>

                  {/* Ultra-slim 3px Completion Progress Bar */}
                  {showProgressBar ? (
                    <div
                      className="h-[3px] w-full overflow-hidden rounded-full"
                      style={{ background: "var(--bg-subtle)" }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${Math.max(pct, task.status === "running" ? 8 : 0)}%`,
                          background:
                            task.status === "done"
                              ? "var(--status-online)"
                              : task.status === "waiting_user"
                                ? "var(--status-warning)"
                                : task.status === "failed"
                                  ? "var(--status-danger)"
                                  : "var(--ink-primary)",
                        }}
                      />
                    </div>
                  ) : null}

                  {/* Subtitle: Lead Bot Mini Avatar + Name + Optional Thread + Relative Time */}
                  <div
                    className="flex w-full items-center justify-between gap-2 pt-0.5 text-[11px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <BotAvatar
                        bot={leadBot ?? { id: task.leadBotId || task.id, name: "AI" }}
                        size={14}
                        staticOnly
                      />
                      <span className="truncate">{leadBot?.name ?? "AI 助手"}</span>
                      {otherThreadName ? (
                        <span className="max-w-[96px] truncate text-[var(--ink-muted)]">
                          · {otherThreadName}
                        </span>
                      ) : null}
                    </span>

                    <span className="tp-tabular shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                      {relTime}
                    </span>
                  </div>
                </button>

                {/* Expandable Step-by-Step Checklist & Subagents */}
                {hasDetails && isExpanded ? (
                  <div
                    className="flex flex-col gap-2 px-3 pt-2 pb-2.5"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                  >
                    {task.steps.length > 0 ? (
                      <div className="flex flex-col gap-1.5">
                        {task.steps.map((st) => {
                          const stepBot = st.assigneeName
                            ? botByName.get(st.assigneeName.toLowerCase())
                            : undefined;
                          return (
                            <div
                              key={st.id}
                              className="flex items-center justify-between gap-2 py-0.5"
                              style={{ fontSize: 11.5 }}
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <StepStatusIcon status={st.status} />
                                <span
                                  className="truncate"
                                  style={{
                                    color:
                                      st.status === "done"
                                        ? "var(--ink-tertiary)"
                                        : st.status === "running"
                                          ? "var(--ink-primary)"
                                          : "var(--ink-secondary)",
                                    fontWeight: st.status === "running" ? 550 : 400,
                                  }}
                                >
                                  {st.title}
                                </span>
                              </div>

                              {st.assigneeName ? (
                                <span
                                  className="flex shrink-0 items-center gap-1"
                                  style={{ fontSize: 10.5, color: "var(--ink-tertiary)" }}
                                >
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
                        className="flex flex-col gap-1.5 pt-1.5"
                        style={{
                          borderTop:
                            task.steps.length > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                        }}
                      >
                        <span
                          style={{ fontSize: 10.5, fontWeight: 600, color: "var(--ink-tertiary)" }}
                        >
                          协作子代理 ({task.subagents.length})
                        </span>
                        {task.subagents.map((sub) => {
                          const subBot = botById.get(sub.botId);
                          return (
                            <div
                              key={sub.id}
                              className="flex flex-col gap-1 rounded-[8px] px-2.5 py-1.5"
                              style={{
                                background: "var(--bg-panel)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  {sub.status === "running" ? (
                                    <Loader2
                                      size={11}
                                      className="shrink-0 animate-spin"
                                      style={{ color: "var(--status-online)" }}
                                    />
                                  ) : subBot ? (
                                    <BotAvatar bot={subBot} size={14} staticOnly />
                                  ) : null}
                                  <span
                                    className="truncate"
                                    style={{
                                      fontSize: 11.5,
                                      fontWeight: 550,
                                      color: "var(--ink-primary)",
                                    }}
                                  >
                                    {sub.role}
                                  </span>
                                </div>
                                <SubagentStatusBadge status={sub.status} />
                              </div>
                              {sub.summary ? (
                                <div
                                  style={{
                                    fontSize: 11,
                                    color: "var(--ink-tertiary)",
                                    lineHeight: 1.45,
                                  }}
                                >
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
