import type { ActionCardPayload, ArtifactItem, DocItem, NeedsYouItem, ReviewDiffItem, SheetCell, SubagentRun, TaskLineItem } from "@3pace/shared";
import { Badge, BotAvatar, Button, IconButton, cn } from "@3pace/ui";
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CornerDownLeft,
  ExternalLink,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Folder,
  Forward,
  Globe,
  Loader2,
  Maximize2,
  Pencil,
  Pin,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Save,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ElectronWebviewElement } from "../../env.d.ts";
import { desktopApi } from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { useAppState } from "../../state/AppStateContext.tsx";
import { FilePreviewModal, type FilePreviewTarget } from "./FilePreviewModal.tsx";
import { ForwardMessageModal, type ForwardMessageTarget } from "./ForwardMessageModal.tsx";

export interface DockTasksTabProps {
  threadId: string;
  focusedBotId?: string | null;
}

type TaskStatusFilter = "all" | "running" | "done";
type TaskScopeOption = "thread" | "all";

function clampTaskPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function formatTaskRelativeTime(timestamp?: number | null): string {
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
  if (timestamp >= startOfToday) return `${diffHours}小时前`;
  if (timestamp >= startOfYesterday) return "昨天";
  const diffDays = Math.floor((startOfToday - timestamp) / 86_400_000) + 1;
  if (diffDays < 7) return `${diffDays}天前`;
  return `${targetDate.getMonth() + 1}月${targetDate.getDate()}日`;
}

function DockTaskStatusIndicator({ status }: { status: TaskLineItem["status"] }) {
  if (status === "running") {
    return (
      <span
        className="h-2 w-2 shrink-0 rounded-full bg-emerald-500 animate-pulse"
        title="进行中"
      />
    );
  }
  if (status === "done") {
    return <CheckCircle2 size={13.5} strokeWidth={1.85} className="shrink-0 text-emerald-600/75" />;
  }
  if (status === "waiting_user") {
    return <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500/85" title="等待确认" />;
  }
  return <AlertCircle size={13.5} strokeWidth={1.85} className="shrink-0 text-rose-500/80" />;
}

function DockStepStatusIcon({ status }: { status: TaskLineItem["steps"][number]["status"] }) {
  if (status === "done") {
    return <CheckCircle2 size={12.5} strokeWidth={1.85} className="shrink-0 text-emerald-600/70" />;
  }
  if (status === "running") {
    return <Loader2 size={12.5} strokeWidth={1.9} className="shrink-0 animate-spin text-[var(--ink-primary)]" />;
  }
  if (status === "blocked") {
    return <AlertCircle size={12.5} strokeWidth={1.85} className="shrink-0 text-amber-500/85" />;
  }
  return <Circle size={12} strokeWidth={1.65} className="shrink-0 text-[var(--ink-muted)]" />;
}

function DockSubagentStatusBadge({ status }: { status: SubagentRun["status"] }) {
  if (status === "running") return <Badge tone="online">进行中</Badge>;
  if (status === "failed") return <Badge tone="danger">失败</Badge>;
  return <Badge tone="neutral">已完成</Badge>;
}

export function DockTasksTab({ threadId, focusedBotId }: DockTasksTabProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [statusFilter, setStatusFilter] = useState<TaskStatusFilter>("all");
  const [scopeOverride, setScopeOverride] = useState<TaskScopeOption | null>(null);
  const [expandedTasks, setExpandedTasks] = useState<Record<string, boolean>>({});
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setScopeOverride(null);
  }, [threadId]);

  const botById = useMemo(() => new Map(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);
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
      if (t.status === "running" || t.status === "waiting_user") runningCount += 1;
      else if (t.status === "done") doneCount += 1;
    }
    return { runningCount, doneCount, totalCount: scopedTasks.length };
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

  const handleStopTaskLine = async (taskId: string) => {
    if (stoppingIds[taskId]) return;
    setStoppingIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      await desktopApi.stopTaskLine(taskId);
      await refreshSnapshot();
    } finally {
      setStoppingIds((prev) => ({ ...prev, [taskId]: false }));
    }
  };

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
                  "inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[11.5px] outline-none transition-colors",
                  active
                    ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                    : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                )}
              >
                <span>{pill.label}</span>
                <span className="tp-tabular text-[11px] opacity-75">{pill.count}</span>
              </button>
            );
          })}
        </div>

        {hasOtherThreadTasks ? (
          <div
            className="inline-flex shrink-0 items-center rounded-[7px] p-0.5"
            style={{ background: "var(--bg-subtle)" }}
          >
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
                    "h-[20px] cursor-pointer rounded-[5px] border-0 px-1.5 text-[10.5px] outline-none transition-colors",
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

      {filteredTasks.length === 0 ? (
        <div
          className="flex min-h-[88px] items-center justify-center rounded-[10px] px-3 py-5 text-center text-[11.5px] text-[var(--ink-tertiary)]"
          style={{
            background: "color-mix(in srgb, var(--bg-elevated) 55%, transparent)",
            border: "0.5px dashed var(--edge-hairline)",
          }}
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
                  ? clampTaskPct(task.progressPct)
                  : totalSteps > 0
                    ? clampTaskPct((doneSteps / totalSteps) * 100)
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
            const relTime = formatTaskRelativeTime(task.completedAt ?? task.updatedAt ?? task.createdAt);
            const isActiveTask = task.status === "running" || task.status === "waiting_user";
            const isStopping = Boolean(stoppingIds[task.id]);

            return (
              <div
                key={task.id}
                className="flex flex-col overflow-hidden rounded-[10px] transition-colors"
                style={{
                  background: "var(--bg-elevated)",
                  border: isHighlighted
                    ? "0.5px solid var(--edge-strong)"
                    : "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex w-full flex-col gap-2 px-3 py-2.5">
                  <div className="flex w-full items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (!hasDetails) return;
                        setExpandedTasks((prev) => ({ ...prev, [task.id]: !isExpanded }));
                      }}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left outline-none",
                        hasDetails ? "cursor-pointer" : "cursor-default",
                      )}
                    >
                      <DockTaskStatusIndicator status={task.status} />
                      <span className="truncate text-[12.5px] font-medium leading-[1.45] text-[var(--ink-primary)]">
                        {task.title}
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "tp-tabular text-[11px]",
                          task.status === "done"
                            ? "text-emerald-600/80"
                            : task.status === "waiting_user"
                              ? "text-amber-600/90"
                              : task.status === "running"
                                ? "font-medium text-[var(--ink-primary)]"
                                : "text-[var(--ink-muted)]",
                        )}
                      >
                        {ratioText}
                      </span>
                      {isActiveTask ? (
                        <button
                          type="button"
                          disabled={isStopping}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleStopTaskLine(task.id);
                          }}
                          title="停止此任务"
                          className="tp-press inline-flex h-[20px] shrink-0 items-center gap-1 rounded-full px-2 text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                          style={{
                            background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                            border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                            color: "var(--status-danger)",
                          }}
                        >
                          <Square size={7.5} fill="currentColor" className="shrink-0" />
                          <span>{isStopping ? "停止中" : "停止"}</span>
                        </button>
                      ) : null}
                      {hasDetails ? (
                        <button
                          type="button"
                          aria-label={isExpanded ? "收起步骤" : "展开步骤"}
                          onClick={() =>
                            setExpandedTasks((prev) => ({ ...prev, [task.id]: !isExpanded }))
                          }
                          className="border-0 bg-transparent p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {showProgressBar ? (
                    <div
                      className={cn(
                        "w-full overflow-hidden rounded-full",
                        isActiveTask ? "h-[3px]" : "h-[2px]",
                      )}
                      style={{ background: "var(--bg-subtle)" }}
                    >
                      <div
                        className={cn(
                          "h-full rounded-full transition-all duration-300",
                          task.status === "done"
                            ? "bg-emerald-500/60"
                            : task.status === "running"
                              ? "bg-[var(--ink-primary)] animate-pulse"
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

                  <div className="flex w-full items-center justify-between gap-2 text-[11px] text-[var(--ink-tertiary)]">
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
                </div>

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
                              className="flex items-center justify-between gap-2 py-0.5 text-[11.5px]"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <DockStepStatusIcon status={st.status} />
                                <span
                                  className={cn(
                                    "truncate",
                                    st.status === "done"
                                      ? "font-normal text-[var(--ink-muted)]"
                                      : st.status === "running"
                                        ? "font-medium text-[var(--ink-primary)]"
                                        : "font-normal text-[var(--ink-secondary)]",
                                  )}
                                >
                                  {st.title}
                                </span>
                              </div>

                              {st.assigneeName ? (
                                <span className="flex shrink-0 items-center gap-1 text-[10.5px] text-[var(--ink-tertiary)]">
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
                          borderTop: task.steps.length > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                        }}
                      >
                        <span className="text-[10.5px] font-medium text-[var(--ink-tertiary)]">
                          协作子代理 ({task.subagents.length})
                        </span>
                        {task.subagents.map((sub) => {
                          const subBot = botById.get(sub.botId);
                          return (
                            <div
                              key={sub.id}
                              className="flex flex-col gap-1 rounded-[8px] px-2.5 py-1.5"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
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
                                  <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                                    {sub.role}
                                  </span>
                                </div>
                                <DockSubagentStatusBadge status={sub.status} />
                              </div>
                              {sub.summary ? (
                                <div className="text-[11px] leading-[1.45] text-[var(--ink-tertiary)]">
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

/* -------------------------------------------------------------------------- */
/* Unified Line-by-Line Diff Engine (GitHub / Cursor style)                   */
/* -------------------------------------------------------------------------- */

interface DiffLine {
  kind: "context" | "remove" | "add";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

function splitNormalizedLines(raw: string): string[] {
  if (!raw) return [];
  return raw.replace(/\r\n/g, "\n").split("\n");
}

function computeUnifiedDiff(beforeText: string, afterText: string): {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
} {
  const a = splitNormalizedLines(beforeText);
  const b = splitNormalizedLines(afterText);

  // Fast fallback if combined matrix exceeds safe interactive budget
  if (a.length * b.length > 90_000) {
    const out: DiffLine[] = [];
    a.forEach((line, idx) => {
      out.push({ kind: "remove", oldLine: idx + 1, newLine: null, text: line });
    });
    b.forEach((line, idx) => {
      out.push({ kind: "add", oldLine: null, newLine: idx + 1, text: line });
    });
    return { lines: out, addedCount: b.length, removedCount: a.length };
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const lines: DiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let i = 0;
  let j = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ kind: "context", oldLine: i + 1, newLine: j + 1, text: a[i]! });
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      lines.push({ kind: "remove", oldLine: i + 1, newLine: null, text: a[i]! });
      removedCount++;
      i++;
    } else {
      lines.push({ kind: "add", oldLine: null, newLine: j + 1, text: b[j]! });
      addedCount++;
      j++;
    }
  }

  while (i < m) {
    lines.push({ kind: "remove", oldLine: i + 1, newLine: null, text: a[i]! });
    removedCount++;
    i++;
  }

  while (j < n) {
    lines.push({ kind: "add", oldLine: null, newLine: j + 1, text: b[j]! });
    addedCount++;
    j++;
  }

  return { lines, addedCount, removedCount };
}

function colIndexToLetters(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Upper Zone 1: File (Real In-Place Document & Unified Diff Previewer)       */
/* -------------------------------------------------------------------------- */

export interface DockFilesTabProps {
  threadId: string;
  groupId?: string;
  projectId?: string | null;
  focusedDocId?: string | null;
  focusedReviewId?: string | null;
  onSelectFocus?: (next: { docId?: string | null; reviewId?: string | null }) => void;
}

type SelectedFileTarget =
  | { kind: "diff"; id: string }
  | { kind: "doc"; id: string };

export function DockFilesTab({
  threadId,
  groupId,
  projectId,
  focusedDocId,
  focusedReviewId,
  onSelectFocus,
}: DockFilesTabProps) {
  const {
    snapshot,
    openDocInWorkspace,
    openLocalFileInWorkspace,
    resolveReview,
    updateDocOptimistic,
  } = useAppState();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [selected, setSelected] = useState<SelectedFileTarget | null>(null);
  const [viewMode, setViewMode] = useState<"preview" | "diff">("preview");
  const [inlineEditing, setInlineEditing] = useState(false);
  const [docDraft, setDocDraft] = useState("");
  const [savingDoc, setSavingDoc] = useState(false);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [editingCell, setEditingCell] = useState<{ r: number; c: number; val: string } | null>(null);
  const [previewTarget, setPreviewTarget] = useState<FilePreviewTarget | null>(null);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);

  const pickerRef = useRef<HTMLDivElement | null>(null);
  const prevThreadIdRef = useRef<string>(threadId);
  const prevPendingDiffIdsRef = useRef<Set<string>>(new Set());

  const project = useMemo(
    () => (projectId ? snapshot.projects.find((p) => p.id === projectId) : undefined),
    [projectId, snapshot.projects],
  );

  const artifacts = useMemo(
    () => snapshot.artifacts.filter((a) => a.threadId === threadId),
    [snapshot.artifacts, threadId],
  );

  const syncedDocs = useMemo(() => {
    const map = new Map<string, DocItem>();
    if (project) {
      for (const d of snapshot.docs) {
        if (d.projectId === project.id) map.set(d.id, d);
      }
    }
    const artDocIds = new Set(artifacts.map((a) => a.docId).filter((id): id is string => Boolean(id)));
    for (const d of snapshot.docs) {
      if ((groupId && d.groupId === groupId) || artDocIds.has(d.id)) {
        map.set(d.id, d);
      }
    }
    if (focusedDocId) {
      const explicit = snapshot.docs.find((d) => d.id === focusedDocId);
      if (explicit) map.set(explicit.id, explicit);
    }
    return [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [project, snapshot.docs, groupId, artifacts, focusedDocId]);

  const threadDiffs = useMemo(() => {
    const syncedDocIdSet = new Set(syncedDocs.map((d) => d.id));
    const map = new Map<string, ReviewDiffItem>();

    for (const d of snapshot.reviewDiffs) {
      if (d.threadId === threadId || (d.docId && syncedDocIdSet.has(d.docId))) {
        map.set(d.id, d);
      }
    }
    if (map.size === 0) {
      for (const d of snapshot.reviewDiffs) {
        if (d.status === "pending") map.set(d.id, d);
      }
    }
    if (focusedReviewId) {
      const explicit = snapshot.reviewDiffs.find((d) => d.id === focusedReviewId);
      if (explicit) map.set(explicit.id, explicit);
    }

    return [...map.values()].sort((a, b) => {
      const aPend = a.status === "pending" ? 1 : 0;
      const bPend = b.status === "pending" ? 1 : 0;
      if (aPend !== bPend) return bPend - aPend;
      return b.createdAt - a.createdAt;
    });
  }, [snapshot.reviewDiffs, threadId, syncedDocs, focusedReviewId]);

  const syncedFolders = useMemo(
    () => (project ? snapshot.mountedFolders.filter((f) => f.projectId === project.id) : []),
    [project, snapshot.mountedFolders],
  );

  // Close dropdown on outside click
  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [pickerOpen]);

  // Honor explicit external focus requests (from ChatStream / RoomDetailSidebar)
  useEffect(() => {
    if (focusedReviewId) {
      const match = snapshot.reviewDiffs.find((d) => d.id === focusedReviewId);
      if (match) {
        setSelected({ kind: "diff", id: match.id });
        setViewMode("diff");
        setInlineEditing(false);
      }
    }
  }, [focusedReviewId, snapshot.reviewDiffs]);

  useEffect(() => {
    if (focusedDocId) {
      const match = snapshot.docs.find((d) => d.id === focusedDocId);
      if (match) {
        setSelected({ kind: "doc", id: match.id });
        setViewMode("preview");
        setInlineEditing(false);
      }
    }
  }, [focusedDocId, snapshot.docs]);

  // Auto-select when switching threads, when selection is empty/stale, or when a new pending diff lands
  useEffect(() => {
    const pendingNow = threadDiffs.filter((d) => d.status === "pending");
    const currPendingIds = new Set(pendingNow.map((d) => d.id));
    let newestArrivedDiff: ReviewDiffItem | undefined;
    if (prevThreadIdRef.current === threadId) {
      for (const d of pendingNow) {
        if (!prevPendingDiffIdsRef.current.has(d.id)) {
          newestArrivedDiff = d;
          break;
        }
      }
    }
    prevPendingDiffIdsRef.current = currPendingIds;

    const threadChanged = prevThreadIdRef.current !== threadId;
    prevThreadIdRef.current = threadId;

    if (newestArrivedDiff) {
      setSelected({ kind: "diff", id: newestArrivedDiff.id });
      setViewMode("diff");
      setInlineEditing(false);
      return;
    }

    const selectionValid =
      selected !== null &&
      (selected.kind === "diff"
        ? threadDiffs.some((d) => d.id === selected.id)
        : syncedDocs.some((d) => d.id === selected.id));

    if (!threadChanged && selectionValid) return;

    setInlineEditing(false);
    setEditingCell(null);

    if (pendingNow.length > 0) {
      setSelected({ kind: "diff", id: pendingNow[0]!.id });
      setViewMode("diff");
    } else if (focusedReviewId && threadDiffs.some((d) => d.id === focusedReviewId)) {
      setSelected({ kind: "diff", id: focusedReviewId });
      setViewMode("diff");
    } else if (focusedDocId && syncedDocs.some((d) => d.id === focusedDocId)) {
      setSelected({ kind: "doc", id: focusedDocId });
      setViewMode("preview");
    } else if (syncedDocs.length > 0) {
      setSelected({ kind: "doc", id: syncedDocs[0]!.id });
      setViewMode("preview");
    } else if (threadDiffs.length > 0) {
      setSelected({ kind: "diff", id: threadDiffs[0]!.id });
      setViewMode("diff");
    } else {
      setSelected(null);
    }
  }, [threadId, threadDiffs, syncedDocs, selected, focusedDocId, focusedReviewId]);

  const activeDiff = useMemo<ReviewDiffItem | undefined>(() => {
    if (!selected) return undefined;
    if (selected.kind === "diff") {
      return threadDiffs.find((d) => d.id === selected.id) ?? snapshot.reviewDiffs.find((d) => d.id === selected.id);
    }
    return threadDiffs.find((d) => d.docId === selected.id);
  }, [selected, threadDiffs, snapshot.reviewDiffs]);

  const activeDoc = useMemo<DocItem | undefined>(() => {
    if (!selected) return undefined;
    if (selected.kind === "doc") {
      return syncedDocs.find((d) => d.id === selected.id) ?? snapshot.docs.find((d) => d.id === selected.id);
    }
    if (activeDiff?.docId) {
      return snapshot.docs.find((d) => d.id === activeDiff.docId);
    }
    return undefined;
  }, [selected, syncedDocs, snapshot.docs, activeDiff]);

  useEffect(() => {
    setActiveSheetIdx(0);
    setEditingCell(null);
    if (activeDoc) {
      setDocDraft(activeDoc.content ?? "");
    }
  }, [activeDoc?.id]);

  const diffComputation = useMemo(() => {
    if (!activeDiff) return null;
    return computeUnifiedDiff(activeDiff.beforeText, activeDiff.afterText);
  }, [activeDiff]);

  const diffBot = useMemo(
    () => (activeDiff ? snapshot.bots.find((b) => b.id === activeDiff.botId) : undefined),
    [activeDiff, snapshot.bots],
  );

  const selectorTitle = useMemo(() => {
    if (selected?.kind === "diff" && activeDiff) return activeDiff.targetTitle;
    if (selected?.kind === "doc" && activeDoc) return activeDoc.title;
    if (activeDoc) return activeDoc.title;
    if (activeDiff) return activeDiff.targetTitle;
    return "选择预览文件";
  }, [selected, activeDiff, activeDoc]);

  const selectorPendingDot = Boolean(
    selected?.kind === "diff" && activeDiff?.status === "pending",
  );

  const handleOpenFullscreen = () => {
    if (activeDoc) {
      openDocInWorkspace(activeDoc.id, { summonThreadId: threadId });
      return;
    }
    if (activeDiff?.docId) {
      openDocInWorkspace(activeDiff.docId, { summonThreadId: threadId });
      return;
    }
    if (activeDiff?.localFilePath) {
      const folder = snapshot.mountedFolders.find((f) =>
        activeDiff.localFilePath!.startsWith(f.rootPath),
      );
      if (folder) {
        const rel = activeDiff.localFilePath.slice(folder.rootPath.length).replace(/^\/+/, "");
        openLocalFileInWorkspace({
          folderId: folder.id,
          folderName: folder.name,
          node: {
            name: activeDiff.targetTitle,
            relativePath: rel || activeDiff.targetTitle,
            absolutePath: activeDiff.localFilePath,
            kind: "file",
          },
        });
      }
    }
  };

  const handleSaveInlineDoc = async () => {
    if (!activeDoc || savingDoc) return;
    setSavingDoc(true);
    try {
      await updateDocOptimistic(activeDoc.id, { content: docDraft });
      setInlineEditing(false);
    } finally {
      setSavingDoc(false);
    }
  };

  const commitCellEdit = async (sheetIdx: number, r: number, c: number, rawVal: string) => {
    setEditingCell(null);
    if (!activeDoc || !activeDoc.sheets?.length) return;
    const targetSheet = activeDoc.sheets[sheetIdx];
    if (!targetSheet) return;
    const prevRaw = targetSheet.rows[r]?.[c]?.raw ?? "";
    if (prevRaw === rawVal) return;

    const nextSheets = activeDoc.sheets.map((sh, idx) => {
      if (idx !== sheetIdx) return sh;
      const maxCols = Math.max(c + 1, ...sh.rows.map((row) => row.length));
      const nextRows = Array.from({ length: Math.max(r + 1, sh.rows.length) }, (_, rowIdx) => {
        const existingRow = sh.rows[rowIdx] ?? [];
        return Array.from({ length: maxCols }, (__, colIdx): SheetCell => {
          const cell = existingRow[colIdx] ?? { raw: "" };
          if (rowIdx === r && colIdx === c) {
            return { ...cell, raw: rawVal };
          }
          return cell;
        });
      });
      return { ...sh, rows: nextRows };
    });

    await updateDocOptimistic(activeDoc.id, { sheets: nextSheets });
  };

  const activeArtifact = useMemo<ArtifactItem | undefined>(() => {
    if (activeDoc) {
      const byDoc = artifacts.find((a) => a.docId === activeDoc.id);
      if (byDoc) return byDoc;
    }
    if (activeDiff?.localFilePath) {
      const byPath = artifacts.find((a) => a.localFilePath === activeDiff.localFilePath);
      if (byPath) return byPath;
    }
    return undefined;
  }, [artifacts, activeDoc, activeDiff]);

  if (
    threadDiffs.length === 0 &&
    syncedDocs.length === 0 &&
    syncedFolders.length === 0 &&
    artifacts.length === 0
  ) {
    return (
      <div
        className="flex h-full min-h-[160px] flex-col items-center justify-center gap-2 rounded-[13px] px-4 py-8 text-center"
        style={{
          background: "color-mix(in srgb, var(--bg-elevated) 55%, transparent)",
          border: "0.5px dashed var(--edge-hairline)",
        }}
      >
        <FileText size={20} strokeWidth={1.6} style={{ color: "var(--ink-muted)" }} />
        <div style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-secondary)" }}>
          {project ? `项目「${project.name}」暂无同步文档或修改` : "当前对话暂无关联文档或待审阅 Diff"}
        </div>
        <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", lineHeight: 1.5 }}>
          当 AI 修改文档、表格或代码时，将在此直接展示红绿对比与实时预览，无需跳出聊天。
        </div>
      </div>
    );
  }

  const sheets = activeDoc?.kind === "sheet" && activeDoc.sheets?.length ? activeDoc.sheets : [];
  const currentSheet = sheets[activeSheetIdx] ?? sheets[0];

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      {/* Compact Top Control Bar: File Selector Pill ▾ + [实时预览 | 修改对比 Diff] */}
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div ref={pickerRef} className="relative min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setPickerOpen((o) => !o)}
            className="tp-press flex h-[28px] max-w-full items-center gap-1.5 rounded-full px-2.5 text-left"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-strong)",
              fontSize: 12,
              color: "var(--ink-primary)",
            }}
            title="选择预览文件或待审阅修改"
          >
            {selectorPendingDot ? (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: "var(--status-warning)" }}
              />
            ) : activeDoc?.kind === "sheet" ? (
              <FileSpreadsheet size={12.5} className="shrink-0" style={{ color: "var(--ink-secondary)" }} />
            ) : activeDiff?.kind === "code" || activeDoc?.kind === "code" ? (
              <FileCode2 size={12.5} className="shrink-0" style={{ color: "var(--ink-secondary)" }} />
            ) : (
              <FileText size={12.5} className="shrink-0" style={{ color: "var(--ink-secondary)" }} />
            )}
            <span className="truncate" style={{ fontWeight: 550 }}>
              {selectorTitle}
            </span>
            <ChevronDown size={12} className="shrink-0" style={{ color: "var(--ink-tertiary)" }} />
          </button>

          {pickerOpen ? (
            <div
              className="tp-popover absolute top-[32px] left-0 z-40 max-h-[280px] w-[288px] overflow-y-auto"
            >
              {threadDiffs.length > 0 ? (
                <div className="mb-1">
                  <div
                    className="px-2.5 py-1"
                    style={{ fontSize: 10.5, fontWeight: 600, color: "var(--ink-tertiary)" }}
                  >
                    修改对比 Diff ({threadDiffs.length})
                  </div>
                  {threadDiffs.map((rv) => {
                    const isCurrent = selected?.kind === "diff" && selected.id === rv.id;
                    return (
                      <button
                        key={rv.id}
                        type="button"
                        onClick={() => {
                          setSelected({ kind: "diff", id: rv.id });
                          setViewMode("diff");
                          setInlineEditing(false);
                          setPickerOpen(false);
                          onSelectFocus?.({ reviewId: rv.id, docId: rv.docId ?? null });
                        }}
                        className="tp-menu-item"
                        data-highlighted={isCurrent ? "true" : undefined}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{
                              background:
                                rv.status === "pending"
                                  ? "var(--status-warning)"
                                  : rv.status === "accepted"
                                    ? "var(--status-online)"
                                    : "var(--ink-muted)",
                            }}
                          />
                          <span className="truncate" style={{ fontSize: 12 }}>
                            {rv.targetTitle}
                          </span>
                        </span>
                        <span
                          className="font-mono-code flex shrink-0 items-center gap-1"
                          style={{ fontSize: 10.5 }}
                        >
                          {rv.status === "pending" ? (
                            <span style={{ color: "var(--status-warning)", fontFamily: "var(--font-sans)" }}>
                              待审阅
                            </span>
                          ) : null}
                          <span style={{ color: "var(--status-online)" }}>+{rv.additions}</span>
                          <span style={{ color: "var(--status-danger)" }}>-{rv.deletions}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {syncedDocs.length > 0 ? (
                <div>
                  <div
                    className="px-2.5 py-1"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: "var(--ink-tertiary)",
                      borderTop: threadDiffs.length > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                    }}
                  >
                    {project ? `项目同步文档 · ${project.name}` : "关联文档与表格"} ({syncedDocs.length})
                  </div>
                  {syncedDocs.map((doc) => {
                    const isCurrent = selected?.kind === "doc" && selected.id === doc.id;
                    const hasPendingDiff = threadDiffs.some(
                      (d) => d.docId === doc.id && d.status === "pending",
                    );
                    return (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => {
                          setSelected({ kind: "doc", id: doc.id });
                          setViewMode("preview");
                          setInlineEditing(false);
                          setPickerOpen(false);
                          onSelectFocus?.({ docId: doc.id, reviewId: null });
                        }}
                        className="tp-menu-item"
                        data-highlighted={isCurrent ? "true" : undefined}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          {doc.kind === "sheet" ? (
                            <FileSpreadsheet size={12.5} className="shrink-0" style={{ color: "var(--ink-secondary)" }} />
                          ) : (
                            <FileText size={12.5} className="shrink-0" style={{ color: "var(--ink-secondary)" }} />
                          )}
                          <span className="truncate" style={{ fontSize: 12 }}>
                            {doc.title}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1" style={{ fontSize: 10.5, color: "var(--ink-tertiary)" }}>
                          {hasPendingDiff ? (
                            <span style={{ color: "var(--status-warning)" }}>● 待审阅</span>
                          ) : (
                            <span>{doc.kind.toUpperCase()}</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {syncedFolders.length > 0 ? (
                <div>
                  <div
                    className="px-2.5 py-1"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: "var(--ink-tertiary)",
                      borderTop: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    挂载代码目录 ({syncedFolders.length})
                  </div>
                  {syncedFolders.map((folder) => (
                    <div
                      key={folder.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                      style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}
                    >
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <Folder size={12} className="shrink-0" />
                        <span className="truncate">{folder.name}</span>
                      </span>
                      <span className="font-mono-code truncate" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                        本地
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Toggle: [实时预览 | 修改对比 Diff] */}
        <div
          className="flex shrink-0 items-center rounded-full p-0.5"
          style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <button
            type="button"
            onClick={() => {
              setViewMode("preview");
              setInlineEditing(false);
            }}
            className="tp-press rounded-full px-2 py-0.5"
            style={{
              fontSize: 11,
              fontWeight: viewMode === "preview" ? 600 : 450,
              background: viewMode === "preview" ? "var(--bg-elevated)" : "transparent",
              color: viewMode === "preview" ? "var(--ink-primary)" : "var(--ink-tertiary)",
              boxShadow: viewMode === "preview" ? "var(--shadow-xs)" : "none",
            }}
          >
            实时预览
          </button>
          <button
            type="button"
            onClick={() => {
              setViewMode("diff");
              setInlineEditing(false);
            }}
            className="tp-press flex items-center gap-1 rounded-full px-2 py-0.5"
            style={{
              fontSize: 11,
              fontWeight: viewMode === "diff" ? 600 : 450,
              background: viewMode === "diff" ? "var(--bg-elevated)" : "transparent",
              color: viewMode === "diff" ? "var(--ink-primary)" : "var(--ink-tertiary)",
              boxShadow: viewMode === "diff" ? "var(--shadow-xs)" : "none",
            }}
          >
            <span>修改对比</span>
            {activeDiff?.status === "pending" ? (
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ background: "var(--status-warning)" }}
              />
            ) : null}
          </button>
        </div>
      </div>

      {/* MODE 1: UNIFIED DIFF VIEW */}
      {viewMode === "diff" ? (
        activeDiff && diffComputation ? (
          <div
            className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[13px]"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            {/* Diff Metadata Header */}
            <div
              className="flex shrink-0 flex-col gap-1 px-3 py-2.5"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <BotAvatar
                    bot={diffBot ?? { id: activeDiff.botId, name: activeDiff.botName }}
                    size={18}
                  />
                  <span className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>
                    由 {activeDiff.botName} 修改
                  </span>
                  <span className="font-mono-code flex shrink-0 items-center gap-1" style={{ fontSize: 11 }}>
                    <span style={{ color: "var(--status-online)" }}>
                      +{activeDiff.additions || diffComputation.addedCount}
                    </span>
                    <span style={{ color: "var(--status-danger)" }}>
                      -{activeDiff.deletions || diffComputation.removedCount}
                    </span>
                  </span>
                </div>

                <Badge
                  tone={
                    activeDiff.status === "accepted"
                      ? "online"
                      : activeDiff.status === "reverted"
                        ? "danger"
                        : "warning"
                  }
                >
                  {activeDiff.status === "accepted"
                    ? "已接受"
                    : activeDiff.status === "reverted"
                      ? "已撤回"
                      : "待审阅"}
                </Badge>
              </div>

              {activeDiff.summary ? (
                <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", lineHeight: 1.45 }}>
                  {activeDiff.summary}
                </div>
              ) : null}
            </div>

            {/* Unified Line-by-Line Red/Green Diff Body */}
            <div
              className="font-mono-code min-h-0 flex-1 overflow-auto py-1.5"
              style={{ background: "var(--bg-canvas)", fontSize: 11, lineHeight: 1.55 }}
            >
              {diffComputation.lines.length === 0 ? (
                <div className="px-3 py-6 text-center" style={{ color: "var(--ink-tertiary)" }}>
                  内容无差异
                </div>
              ) : (
                diffComputation.lines.map((ln, idx) => {
                  const rowBg =
                    ln.kind === "add"
                      ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                      : ln.kind === "remove"
                        ? "color-mix(in srgb, var(--status-danger) 12%, transparent)"
                        : "transparent";
                  const rowInk =
                    ln.kind === "add"
                      ? "var(--status-online)"
                      : ln.kind === "remove"
                        ? "var(--status-danger)"
                        : "var(--ink-secondary)";
                  const marker = ln.kind === "add" ? "+" : ln.kind === "remove" ? "-" : " ";

                  return (
                    <div
                      key={idx}
                      className="flex items-stretch px-2"
                      style={{
                        background: rowBg,
                        borderLeft:
                          ln.kind === "add"
                            ? "2px solid var(--status-online)"
                            : ln.kind === "remove"
                              ? "2px solid var(--status-danger)"
                              : "2px solid transparent",
                      }}
                    >
                      <span
                        className="w-[24px] shrink-0 select-none pr-1.5 text-right"
                        style={{ color: "var(--ink-muted)", fontSize: 10 }}
                      >
                        {ln.oldLine ?? ""}
                      </span>
                      <span
                        className="w-[24px] shrink-0 select-none pr-1.5 text-right"
                        style={{ color: "var(--ink-muted)", fontSize: 10 }}
                      >
                        {ln.newLine ?? ""}
                      </span>
                      <span
                        className="w-[14px] shrink-0 select-none"
                        style={{ color: rowInk, fontWeight: ln.kind === "context" ? 400 : 600 }}
                      >
                        {marker}
                      </span>
                      <span
                        className="min-w-0 flex-1 whitespace-pre-wrap break-words"
                        style={{ color: ln.kind === "context" ? "var(--ink-secondary)" : "var(--ink-primary)" }}
                      >
                        {ln.text || " "}
                      </span>
                    </div>
                  );
                })
              )}
            </div>

            {/* Diff Decision Footer: 接受修改 / 撤回修改 / 全屏编辑 */}
            <div
              className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 px-2.5 py-2"
              style={{ borderTop: "0.5px solid var(--edge-hairline)", background: "var(--bg-elevated)" }}
            >
              <div className="flex items-center gap-1">
                <Button
                  size="xs"
                  variant="primary"
                  disabled={activeDiff.status === "accepted"}
                  onClick={() => void resolveReview(activeDiff.id, "accepted")}
                >
                  <Check size={11} /> 接受修改
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={activeDiff.status === "reverted"}
                  onClick={() => void resolveReview(activeDiff.id, "reverted")}
                >
                  <RotateCcw size={11} /> 撤回修改
                </Button>
              </div>

              {(activeDoc || activeDiff.docId || activeDiff.localFilePath) ? (
                <Button size="xs" variant="ghost" onClick={handleOpenFullscreen}>
                  <Maximize2 size={11} /> 全屏编辑
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <div
            className="flex min-h-[140px] flex-1 flex-col items-center justify-center gap-2 rounded-[13px] px-4 py-6 text-center"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <div style={{ fontSize: 12, color: "var(--ink-secondary)", fontWeight: 550 }}>
              该文档当前没有待审阅的修改记录
            </div>
            <Button size="xs" variant="secondary" onClick={() => setViewMode("preview")}>
              返回实时预览
            </Button>
          </div>
        )
      ) : (
        /* MODE 2: LIVE IN-PLACE PREVIEW & INLINE QUICK-EDIT */
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[13px]"
          style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
        >
          {/* Preview Header Strip */}
          <div
            className="flex shrink-0 items-center justify-between gap-2 px-3 py-2"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>
                {activeDoc?.title ?? activeDiff?.targetTitle ?? "实时预览"}
              </span>
              {activeDoc ? <Badge>{activeDoc.kind.toUpperCase()}</Badge> : null}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {activeDoc && activeDoc.kind !== "sheet" ? (
                inlineEditing ? (
                  <>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setDocDraft(activeDoc.content ?? "");
                        setInlineEditing(false);
                      }}
                    >
                      取消
                    </Button>
                    <Button
                      size="xs"
                      variant="primary"
                      disabled={savingDoc}
                      onClick={() => void handleSaveInlineDoc()}
                    >
                      <Save size={11} /> {savingDoc ? "保存中" : "保存"}
                    </Button>
                  </>
                ) : (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setDocDraft(activeDoc.content ?? "");
                      setInlineEditing(true);
                    }}
                  >
                    <Pencil size={11} /> 编辑
                  </Button>
                )
              ) : null}

              {activeArtifact || activeDiff?.localFilePath ? (
                <>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      setPreviewTarget(
                        activeArtifact
                          ? { artifact: activeArtifact, sourceThreadId: threadId }
                          : {
                              localPath: activeDiff?.localFilePath ?? undefined,
                              name: activeDiff?.targetTitle,
                              sourceThreadId: threadId,
                            },
                      )
                    }
                  >
                    <Eye size={11} /> 预览
                  </Button>
                  {activeArtifact ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        setForwardTarget({
                          artifactId: activeArtifact.id,
                          sourceThreadId: threadId,
                          title: activeArtifact.title,
                        })
                      }
                    >
                      <Forward size={11} /> 转发
                    </Button>
                  ) : null}
                </>
              ) : null}

              {(activeDoc || activeDiff?.docId || activeDiff?.localFilePath) ? (
                <Button size="xs" variant="ghost" onClick={handleOpenFullscreen}>
                  <Maximize2 size={11} /> 全屏编辑
                </Button>
              ) : null}
            </div>
          </div>

          {/* Preview Content Body */}
          {activeDoc?.kind === "sheet" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {sheets.length > 1 ? (
                <div
                  className="flex shrink-0 items-center gap-1 overflow-x-auto px-2.5 py-1.5"
                  style={{ borderBottom: "0.5px solid var(--edge-hairline)", background: "var(--bg-panel)" }}
                >
                  {sheets.map((sh, idx) => (
                    <button
                      key={sh.id}
                      type="button"
                      onClick={() => {
                        setActiveSheetIdx(idx);
                        setEditingCell(null);
                      }}
                      className={`tp-chip${idx === activeSheetIdx ? " tp-is-active" : ""}`}
                      style={{ height: 22, fontSize: 11, padding: "0 8px" }}
                    >
                      {sh.title}
                    </button>
                  ))}
                </div>
              ) : null}

              {currentSheet ? (
                <div className="min-h-0 flex-1 overflow-auto" style={{ background: "var(--bg-canvas)" }}>
                  <table className="w-full border-collapse text-left" style={{ fontSize: 11.5 }}>
                    <thead>
                      <tr>
                        <th
                          className="sticky top-0 left-0 z-10 w-[28px] px-1.5 py-1 text-center"
                          style={{
                            background: "var(--bg-subtle)",
                            borderRight: "0.5px solid var(--edge-hairline)",
                            borderBottom: "0.5px solid var(--edge-hairline)",
                            color: "var(--ink-muted)",
                            fontSize: 10,
                          }}
                        >
                          #
                        </th>
                        {Array.from(
                          { length: Math.max(4, ...currentSheet.rows.map((r) => r.length)) },
                          (_, colIdx) => (
                            <th
                              key={colIdx}
                              className="sticky top-0 z-[5] min-w-[84px] px-2 py-1"
                              style={{
                                background: "var(--bg-subtle)",
                                borderRight: "0.5px solid var(--edge-hairline)",
                                borderBottom: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-tertiary)",
                                fontSize: 10.5,
                                fontWeight: 600,
                              }}
                            >
                              {colIndexToLetters(colIdx)}
                            </th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {currentSheet.rows.slice(0, 40).map((row, rowIdx) => {
                        const colCount = Math.max(4, ...currentSheet.rows.map((r) => r.length));
                        const isHeaderRow = rowIdx < (currentSheet.frozenRows || 0);
                        return (
                          <tr key={rowIdx}>
                            <td
                              className="tp-tabular sticky left-0 z-[4] px-1.5 py-1 text-center"
                              style={{
                                background: "var(--bg-subtle)",
                                borderRight: "0.5px solid var(--edge-hairline)",
                                borderBottom: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-muted)",
                                fontSize: 10,
                              }}
                            >
                              {rowIdx + 1}
                            </td>
                            {Array.from({ length: colCount }, (_, colIdx) => {
                              const cell = row[colIdx] ?? { raw: "" };
                              const isEditingThis =
                                editingCell?.r === rowIdx && editingCell?.c === colIdx;
                              return (
                                <td
                                  key={colIdx}
                                  onDoubleClick={() =>
                                    setEditingCell({ r: rowIdx, c: colIdx, val: cell.raw })
                                  }
                                  title="双击单元格可直接微调"
                                  className="max-w-[160px] truncate px-2 py-1"
                                  style={{
                                    background: isHeaderRow ? "var(--bg-panel)" : "var(--bg-canvas)",
                                    borderRight: "0.5px solid var(--edge-hairline)",
                                    borderBottom: "0.5px solid var(--edge-hairline)",
                                    fontWeight: cell.bold || isHeaderRow ? 600 : 400,
                                    textAlign: cell.align ?? "left",
                                    color: "var(--ink-primary)",
                                    cursor: "text",
                                  }}
                                >
                                  {isEditingThis ? (
                                    <input
                                      autoFocus
                                      value={editingCell.val}
                                      onChange={(e) =>
                                        setEditingCell((prev) =>
                                          prev ? { ...prev, val: e.target.value } : null,
                                        )
                                      }
                                      onBlur={() =>
                                        void commitCellEdit(
                                          activeSheetIdx,
                                          rowIdx,
                                          colIdx,
                                          editingCell.val,
                                        )
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          void commitCellEdit(
                                            activeSheetIdx,
                                            rowIdx,
                                            colIdx,
                                            editingCell.val,
                                          );
                                        } else if (e.key === "Escape") {
                                          setEditingCell(null);
                                        }
                                      }}
                                      className="w-full bg-transparent outline-none"
                                      style={{ fontSize: 11.5, color: "var(--ink-primary)" }}
                                    />
                                  ) : (
                                    cell.raw
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-4 text-center" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                  空数据表
                </div>
              )}
            </div>
          ) : inlineEditing && activeDoc ? (
            <textarea
              autoFocus
              value={docDraft}
              onChange={(e) => setDocDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  void handleSaveInlineDoc();
                }
              }}
              placeholder="在此输入 Markdown 内容（⌘S 快速保存）…"
              className="font-mono-code min-h-0 flex-1 w-full resize-none border-0 p-3 outline-none"
              style={{
                background: "var(--bg-canvas)",
                color: "var(--ink-primary)",
                fontSize: 12,
                lineHeight: 1.6,
              }}
            />
          ) : activeDoc ? (
            <div
              className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3"
              style={{ background: "var(--bg-canvas)", fontSize: 12.5, lineHeight: 1.62 }}
            >
              {activeDoc.kind === "code" ? (
                <pre
                  className="font-mono-code m-0 whitespace-pre-wrap break-words"
                  style={{ fontSize: 11.5, lineHeight: 1.55, color: "var(--ink-primary)" }}
                >
                  {activeDoc.content || "// 空代码文件"}
                </pre>
              ) : activeDoc.content?.trim() ? (
                <Markdown text={activeDoc.content} />
              ) : (
                <div style={{ color: "var(--ink-tertiary)", fontSize: 12 }}>
                  文档尚无内容，点击右上角「编辑」可边聊边写。
                </div>
              )}
            </div>
          ) : activeDiff ? (
            <div
              className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3"
              style={{ background: "var(--bg-canvas)", fontSize: 12.5, lineHeight: 1.6 }}
            >
              {activeDiff.kind === "code" ? (
                <pre
                  className="font-mono-code m-0 whitespace-pre-wrap break-words"
                  style={{ fontSize: 11.5, lineHeight: 1.55, color: "var(--ink-primary)" }}
                >
                  {activeDiff.afterText}
                </pre>
              ) : (
                <Markdown text={activeDiff.afterText} />
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* AI Artifacts List with Crisp 预览 & 转发 Actions */}
      {artifacts.length > 0 ? (
        <div
          className="flex shrink-0 flex-col overflow-hidden rounded-[12px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div
            className="flex items-center justify-between px-3 py-1.5"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
              AI 产物文件 ({artifacts.length})
            </span>
          </div>
          <div
            className="flex max-h-[180px] flex-col divide-y overflow-y-auto"
            style={{ borderColor: "var(--edge-hairline)" }}
          >
            {artifacts.map((art) => (
              <div
                key={art.id}
                className="flex items-center justify-between gap-2 px-3 py-2 transition-colors hover:bg-[var(--bg-hover)]/45"
                style={{ borderColor: "var(--edge-hairline)" }}
              >
                <button
                  type="button"
                  onClick={() => setPreviewTarget({ artifact: art, sourceThreadId: threadId })}
                  className="flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left cursor-pointer"
                >
                  {art.kind === "sheet" ? (
                    <FileSpreadsheet size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
                  ) : art.kind === "code" ? (
                    <FileCode2 size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
                  ) : (
                    <FileText size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
                  )}
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                      {art.title}
                    </span>
                    <span className="truncate text-[10.5px] text-[var(--ink-tertiary)]">
                      {art.createdByName} · {art.kind.toUpperCase()}
                    </span>
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPreviewTarget({ artifact: art, sourceThreadId: threadId })}
                    className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "transparent",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <Eye size={11} />
                    <span>预览</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setForwardTarget({
                        artifactId: art.id,
                        sourceThreadId: threadId,
                        title: art.title,
                      })
                    }
                    className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "transparent",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <Forward size={11} />
                    <span>转发</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <FilePreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
      <ForwardMessageModal
        target={forwardTarget}
        currentThreadId={threadId}
        onClose={() => setForwardTarget(null)}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Upper Zone 2: Terminal (Command Runner + Active Process Selector + Logs)   */
/* -------------------------------------------------------------------------- */

export function DockTerminalTab({ threadId }: { threadId: string }) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [cmdInput, setCmdInput] = useState("");
  const [runningCmd, setRunningCmd] = useState(false);
  const [selectedProcId, setSelectedProcId] = useState<string>("");

  const logViewportRef = useRef<HTMLPreElement | null>(null);
  const seenProcIdsRef = useRef<Set<string>>(new Set());

  const orderedProcesses = useMemo(() => {
    return [...snapshot.processes].sort((a, b) => {
      const aMatch = a.threadId === threadId ? 1 : 0;
      const bMatch = b.threadId === threadId ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      const aRun = a.status === "running" ? 1 : 0;
      const bRun = b.status === "running" ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return b.startedAt - a.startedAt;
    });
  }, [snapshot.processes, threadId]);

  useEffect(() => {
    for (const proc of orderedProcesses) {
      if (!seenProcIdsRef.current.has(proc.id) && proc.status === "running") {
        setSelectedProcId(proc.id);
        break;
      }
    }
    seenProcIdsRef.current = new Set(orderedProcesses.map((p) => p.id));

    if (!selectedProcId || !orderedProcesses.some((p) => p.id === selectedProcId)) {
      setSelectedProcId(orderedProcesses[0]?.id ?? "");
    }
  }, [orderedProcesses, selectedProcId]);

  const activeProc = useMemo(
    () => orderedProcesses.find((p) => p.id === selectedProcId) ?? orderedProcesses[0],
    [orderedProcesses, selectedProcId],
  );

  useEffect(() => {
    const el = logViewportRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeProc?.id, activeProc?.logs.length]);

  const handleExec = async () => {
    const cmd = cmdInput.trim();
    if (!cmd || runningCmd) return;
    setCmdInput("");
    setRunningCmd(true);
    try {
      await desktopApi.execProcess({ command: cmd, threadId, title: cmd });
      await refreshSnapshot();
    } finally {
      setRunningCmd(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      {/* Command Input Bar */}
      <div
        className="flex shrink-0 items-center gap-1.5 rounded-[11px] px-2.5 py-1.5"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
      >
        <span className="font-mono-code shrink-0" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
          $
        </span>
        <input
          type="text"
          value={cmdInput}
          onChange={(e) => setCmdInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleExec();
          }}
          placeholder="输入本机命令并回车运行…"
          className="font-mono-code min-w-0 flex-1 bg-transparent outline-none"
          style={{ fontSize: 12, color: "var(--ink-primary)" }}
        />
        <Button
          size="xs"
          variant="primary"
          disabled={!cmdInput.trim() || runningCmd}
          onClick={() => void handleExec()}
        >
          <Play size={10.5} /> 运行
        </Button>
      </div>

      {orderedProcesses.length === 0 ? (
        <div
          className="flex min-h-[140px] flex-1 flex-col items-center justify-center gap-1.5 rounded-[13px] px-4 py-7 text-center"
          style={{
            background: "color-mix(in srgb, var(--bg-elevated) 55%, transparent)",
            border: "0.5px dashed var(--edge-hairline)",
            color: "var(--ink-tertiary)",
            fontSize: 12,
          }}
        >
          <Terminal size={18} strokeWidth={1.6} style={{ color: "var(--ink-muted)" }} />
          <span>当前无活跃终端进程 · 输入命令或由 Bot 启动服务后实时流式输出</span>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          {/* Active Process Selector Pills */}
          <div className="flex shrink-0 items-center gap-1 overflow-x-auto pb-0.5">
            {orderedProcesses.map((proc) => {
              const isSelected = proc.id === activeProc?.id;
              return (
                <button
                  key={proc.id}
                  type="button"
                  onClick={() => setSelectedProcId(proc.id)}
                  className={`tp-chip shrink-0${isSelected ? " tp-is-active" : ""}`}
                  style={{
                    height: 25,
                    fontSize: 11.5,
                    padding: "0 9px",
                    border: isSelected ? "0.5px solid var(--edge-strong)" : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      background:
                        proc.status === "running"
                          ? "var(--status-online)"
                          : proc.status === "failed"
                            ? "var(--status-danger)"
                            : "var(--ink-muted)",
                    }}
                  />
                  <span className="max-w-[132px] truncate">{proc.title}</span>
                  {proc.port ? (
                    <span className="font-mono-code" style={{ fontSize: 10.5, color: "var(--ink-tertiary)" }}>
                      :{proc.port}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Monochrome / Dark Console Log Viewer */}
          {activeProc ? (
            <div
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px]"
              style={{ background: "#141416", border: "0.5px solid var(--edge-strong)", color: "#e8e8ea" }}
            >
              <div
                className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5"
                style={{ borderBottom: "0.5px solid rgba(255,255,255,0.09)" }}
              >
                <div className="font-mono-code min-w-0 truncate" style={{ fontSize: 11, color: "#a6a6ad" }}>
                  $ {activeProc.command}
                  {activeProc.port ? ` (:${activeProc.port})` : ""}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={activeProc.status === "stopped"}
                    onClick={async () => {
                      await desktopApi.controlProcess(activeProc.id, "stop");
                      await refreshSnapshot();
                    }}
                    className="tp-press inline-flex items-center gap-1 rounded-full px-2 py-0.5 disabled:opacity-40"
                    style={{
                      fontSize: 11,
                      background: "rgba(255,255,255,0.08)",
                      color: "#f2f2f4",
                    }}
                  >
                    <Square size={9.5} /> 停止
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await desktopApi.controlProcess(activeProc.id, "restart");
                      await refreshSnapshot();
                    }}
                    className="tp-press inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 11,
                      background: "rgba(255,255,255,0.12)",
                      color: "#ffffff",
                    }}
                  >
                    <RotateCcw size={9.5} /> 重启
                  </button>
                </div>
              </div>

              <pre
                ref={logViewportRef}
                className="font-mono-code m-0 min-h-0 flex-1 overflow-y-auto p-3 whitespace-pre-wrap break-words"
                style={{
                  fontSize: 11,
                  lineHeight: 1.55,
                  color: "#dcdce0",
                }}
              >
                {activeProc.logs.length > 0
                  ? activeProc.logs.slice(-120).join("\n")
                  : "(waiting for stdout / stderr…)"}
              </pre>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Upper Zone 3: Web (Live Browser Webview & 小程序 Screen)                    */
/* -------------------------------------------------------------------------- */

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "https://portal.example.com";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function DockWebTab() {
  const { snapshot, activeMiniAppId, openMiniApp } = useAppState();
  const [mode, setMode] = useState<"browser" | "mini_app">(() =>
    activeMiniAppId ? "mini_app" : "browser",
  );

  const isElectron = Boolean(typeof window !== "undefined" && window.threePace?.isElectron);
  const urlApps = snapshot.miniApps.filter((m) => m.kind === "url" && m.url);
  const activeUrlApp =
    urlApps.find((m) => m.id === activeMiniAppId) ?? urlApps[0] ?? snapshot.miniApps[0];

  const [browserUrl, setBrowserUrl] = useState(
    () => activeUrlApp?.url ?? "https://portal.example.com",
  );
  const [urlInput, setUrlInput] = useState(
    () => activeUrlApp?.url ?? "https://portal.example.com",
  );
  const [selectedMiniAppId, setSelectedMiniAppId] = useState<string>(activeMiniAppId || "");
  const browserWebviewRef = useRef<ElectronWebviewElement | null>(null);

  useEffect(() => {
    if (activeMiniAppId) {
      setSelectedMiniAppId(activeMiniAppId);
      setMode("mini_app");
    }
  }, [activeMiniAppId]);

  const chosenMiniApp =
    snapshot.miniApps.find((m) => m.id === selectedMiniAppId) ??
    activeUrlApp ??
    snapshot.miniApps[0];

  useEffect(() => {
    const el = browserWebviewRef.current;
    if (!el || mode !== "browser" || !isElectron) return;
    const syncUrl = () => {
      try {
        const next = el.getURL();
        if (next) setUrlInput(next);
      } catch {
        // ignore
      }
    };
    el.addEventListener("did-navigate", syncUrl);
    el.addEventListener("did-navigate-in-page", syncUrl);
    return () => {
      el.removeEventListener("did-navigate", syncUrl);
      el.removeEventListener("did-navigate-in-page", syncUrl);
    };
  }, [mode, isElectron, browserUrl]);

  const navigateBrowser = () => {
    const next = normalizeUrl(urlInput);
    setUrlInput(next);
    setBrowserUrl(next);
    try {
      void browserWebviewRef.current?.loadURL(next);
    } catch {
      // handled via src prop
    }
  };

  const openExternal = (target: string) => {
    if (window.threePace?.openExternal) {
      void window.threePace.openExternal(target);
    } else {
      window.open(target, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMode("browser")}
            className={`tp-chip${mode === "browser" ? " tp-is-active" : ""}`}
            style={{ height: 24, fontSize: 11.5, padding: "0 9px" }}
          >
            浏览器
          </button>
          <button
            type="button"
            onClick={() => setMode("mini_app")}
            className={`tp-chip${mode === "mini_app" ? " tp-is-active" : ""}`}
            style={{ height: 24, fontSize: 11.5, padding: "0 9px" }}
          >
            小程序 ({snapshot.miniApps.length})
          </button>
        </div>
        {mode === "mini_app" && chosenMiniApp ? (
          <Button size="xs" variant="ghost" onClick={() => openMiniApp(chosenMiniApp.id)}>
            全屏打开 <ExternalLink size={11} />
          </Button>
        ) : null}
      </div>

      {mode === "browser" ? (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px]"
          style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div
            className="flex shrink-0 items-center gap-1 px-2 py-1.5"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <IconButton
              label="后退"
              size="sm"
              disabled={!isElectron}
              onClick={() => {
                try {
                  browserWebviewRef.current?.goBack();
                } catch {
                  // ignore
                }
              }}
            >
              <ArrowLeft size={12} />
            </IconButton>
            <IconButton
              label="刷新"
              size="sm"
              disabled={!isElectron}
              onClick={() => {
                try {
                  browserWebviewRef.current?.reload();
                } catch {
                  // ignore
                }
              }}
            >
              <RotateCw size={11.5} />
            </IconButton>
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") navigateBrowser();
              }}
              placeholder="输入网址并回车…"
              className="font-mono-code min-w-0 flex-1 rounded-[6px] px-2 py-1 outline-none"
              style={{
                background: "var(--bg-canvas)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 11,
                color: "var(--ink-primary)",
              }}
            />
            <IconButton
              label="外部浏览器打开"
              size="sm"
              onClick={() => openExternal(normalizeUrl(urlInput))}
            >
              <ExternalLink size={11.5} />
            </IconButton>
          </div>

          {isElectron ? (
            <webview
              ref={browserWebviewRef}
              src={browserUrl}
              partition="persist:3pace-browser"
              allowpopups={true}
              className="min-h-[190px] w-full flex-1 bg-white"
            />
          ) : (
            <div className="flex flex-1 flex-col justify-center gap-2 p-3.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5" style={{ fontSize: 12, fontWeight: 600 }}>
                  <Globe size={13} /> 嵌入式持久化浏览器
                </span>
                <Badge>Webview</Badge>
              </div>
              <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", lineHeight: 1.55 }}>
                桌面端运行时挂载 <span className="font-mono-code">persist:3pace-browser</span> 会话，你与 Bot 可实时共享同一页面状态。
              </div>
              <div>
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => openExternal(normalizeUrl(urlInput))}
                >
                  <ExternalLink size={11} /> 在系统浏览器打开
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden rounded-[12px] p-2.5"
          style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
        >
          {snapshot.miniApps.length > 1 ? (
            <div className="flex shrink-0 flex-wrap gap-1">
              {snapshot.miniApps.map((app) => {
                const active = app.id === chosenMiniApp?.id;
                return (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => setSelectedMiniAppId(app.id)}
                    className={`tp-chip${active ? " tp-is-active" : ""}`}
                    style={{ height: 22, fontSize: 11, padding: "0 8px" }}
                  >
                    {app.name}
                  </button>
                );
              })}
            </div>
          ) : null}

          {chosenMiniApp?.kind === "url" && chosenMiniApp.url ? (
            isElectron ? (
              <webview
                key={chosenMiniApp.id}
                src={chosenMiniApp.url}
                partition={`persist:3pace-app-${chosenMiniApp.id}`}
                allowpopups={true}
                className="min-h-[180px] w-full flex-1 rounded-[8px] bg-white"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              />
            ) : (
              <div className="flex flex-col gap-1.5 py-2">
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>{chosenMiniApp.name}</div>
                <div className="font-mono-code truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                  {chosenMiniApp.url}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                  {chosenMiniApp.description}
                </div>
                <div className="pt-1">
                  <Button size="xs" variant="secondary" onClick={() => openExternal(chosenMiniApp.url!)}>
                    <ExternalLink size={11} /> 外部打开
                  </Button>
                </div>
              </div>
            )
          ) : chosenMiniApp?.kind === "html" ? (
            <iframe
              title={chosenMiniApp.name}
              sandbox="allow-scripts allow-forms"
              srcDoc={chosenMiniApp.htmlContent ?? ""}
              className="min-h-[180px] w-full flex-1 rounded-[8px] bg-white"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            />
          ) : (
            <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>暂无可展示的小程序</div>
          )}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Lower Zone 2: 待我拍板 (Pending NeedsYou + ActionCard + Scratchpad Notes)   */
/* -------------------------------------------------------------------------- */

interface PersonalDirective {
  id: string;
  text: string;
  createdAt: number;
}

function loadDirectives(threadId: string): PersonalDirective[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(`3pace-directives-${threadId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PersonalDirective[]) : [];
  } catch {
    return [];
  }
}

function saveDirectives(threadId: string, items: PersonalDirective[]) {
  try {
    window.localStorage.setItem(`3pace-directives-${threadId}`, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function loadScratchpad(threadId: string): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(`3pace-scratchpad-${threadId}`) ?? "";
  } catch {
    return "";
  }
}

interface UnifiedApprovalEntry {
  key: string;
  threadId: string;
  threadTitle: string;
  actionCardId?: string;
  remoteSessionId?: string;
  kind: NeedsYouItem["kind"];
  botId?: string;
  botName?: string;
  summary: string;
  targetName?: string;
  createdAt: number;
}

export function DockApprovalsTab({
  threadId,
  onInsertIntoComposer,
}: {
  threadId: string;
  onInsertIntoComposer?: (text: string) => void;
}) {
  const { snapshot, resolveActionCard, openThread, togglePinMessage } = useAppState();
  const [directives, setDirectives] = useState<PersonalDirective[]>(() => loadDirectives(threadId));
  const [newDirective, setNewDirective] = useState("");
  const [scratchpad, setScratchpad] = useState(() => loadScratchpad(threadId));

  useEffect(() => {
    setDirectives(loadDirectives(threadId));
    setScratchpad(loadScratchpad(threadId));
    setNewDirective("");
  }, [threadId]);

  const approvalEntries = useMemo<UnifiedApprovalEntry[]>(() => {
    const byCardId = new Set<string>();
    const entries: UnifiedApprovalEntry[] = [];

    for (const item of snapshot.needsYou) {
      if (item.actionCardId) byCardId.add(item.actionCardId);
      entries.push({
        key: item.id,
        threadId: item.threadId,
        threadTitle: item.threadTitle,
        actionCardId: item.actionCardId,
        remoteSessionId: item.remoteSessionId,
        kind: item.kind,
        botId: item.botId,
        botName: item.botName,
        summary: item.summary,
        createdAt: item.createdAt,
      });
    }

    // Also surface any pending ActionCard inside the active thread not yet mirrored in needsYou
    const threadObj = snapshot.threads.find((t) => t.id === threadId);
    const msgs = snapshot.messagesByThread[threadId] ?? [];
    for (const m of msgs) {
      const card: ActionCardPayload | null | undefined = m.actionCard;
      if (card && card.status === "pending" && !byCardId.has(card.id)) {
        byCardId.add(card.id);
        entries.push({
          key: `ac_${card.id}`,
          threadId,
          threadTitle: threadObj?.title ?? "当前会话",
          actionCardId: card.id,
          kind: card.kind === "login_required" ? "login" : "permission",
          botId: card.botId,
          botName: card.botName,
          summary: card.actionSummary,
          targetName: card.targetName,
          createdAt: m.createdAt,
        });
      }
    }

    return entries.sort((a, b) => {
      const aHere = a.threadId === threadId ? 1 : 0;
      const bHere = b.threadId === threadId ? 1 : 0;
      if (aHere !== bHere) return bHere - aHere;
      return b.createdAt - a.createdAt;
    });
  }, [snapshot.needsYou, snapshot.messagesByThread, snapshot.threads, threadId]);

  const pinnedUserMessages = useMemo(() => {
    const msgs = snapshot.messagesByThread[threadId] ?? [];
    return msgs.filter((m) => m.pinned && m.role === "user");
  }, [snapshot.messagesByThread, threadId]);

  const botOf = (item: Pick<NeedsYouItem, "botId">) =>
    snapshot.bots.find((b) => b.id === item.botId);

  const handleAddDirective = () => {
    const trimmed = newDirective.trim();
    if (!trimmed) return;
    const next: PersonalDirective[] = [
      { id: `dir_${Date.now()}`, text: trimmed, createdAt: Date.now() },
      ...directives,
    ];
    setDirectives(next);
    saveDirectives(threadId, next);
    setNewDirective("");
  };

  const handleDeleteDirective = (id: string) => {
    const next = directives.filter((d) => d.id !== id);
    setDirectives(next);
    saveDirectives(threadId, next);
  };

  const handleScratchpadChange = (val: string) => {
    setScratchpad(val);
    try {
      window.localStorage.setItem(`3pace-scratchpad-${threadId}`, val);
    } catch {
      // ignore
    }
  };

  return (
    <div className="flex flex-col gap-3.5">
      {/* 1-Click Pending Approvals */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
            待我拍板 ({approvalEntries.length})
          </span>
        </div>

        {approvalEntries.length === 0 ? (
          <div
            className="rounded-[12px] px-3 py-4 text-center"
            style={{
              background: "color-mix(in srgb, var(--bg-elevated) 55%, transparent)",
              border: "0.5px dashed var(--edge-hairline)",
              fontSize: 11.5,
              color: "var(--ink-tertiary)",
            }}
          >
            当前无待确认权限或登录请求
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {approvalEntries.map((item) => {
              const bot = botOf(item);
              const cardId = item.actionCardId;
              const isOtherThread = item.threadId !== threadId;

              return (
                <div
                  key={item.key}
                  className="flex flex-col gap-2 rounded-[12px] p-2.5"
                  style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
                >
                  <div className="flex items-start gap-2.5">
                    <BotAvatar
                      bot={bot ?? { id: item.botId ?? item.key, name: item.botName ?? "Bot" }}
                      size={22}
                    />
                    <div className="min-w-0 flex-1">
                      <div style={{ fontSize: 12.5, fontWeight: 550, lineHeight: 1.4 }}>
                        {item.summary}
                      </div>
                      <div className="truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                        {item.botName ? `${item.botName} · ` : ""}
                        {item.targetName ? `${item.targetName} · ` : ""}
                        {item.threadTitle}
                      </div>
                    </div>
                    {isOtherThread ? (
                      <button
                        type="button"
                        aria-label={`跳转到 ${item.threadTitle}`}
                        title={`去 ${item.threadTitle}`}
                        onClick={() => openThread(item.threadId)}
                        className="tp-icon-btn tp-icon-btn-sm"
                      >
                        <ArrowUpRight size={13} />
                      </button>
                    ) : null}
                  </div>

                  {cardId ? (
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      {item.kind === "permission" ? (
                        <>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => void resolveActionCard(cardId, "denied")}
                          >
                            拒绝
                          </Button>
                          <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => void resolveActionCard(cardId, "approved_always")}
                          >
                            始终允许
                          </Button>
                          <Button
                            size="xs"
                            variant="primary"
                            onClick={() => void resolveActionCard(cardId, "approved_once")}
                          >
                            允许一次
                          </Button>
                        </>
                      ) : item.kind === "login" ? (
                        <Button
                          size="xs"
                          variant="primary"
                          onClick={() => void resolveActionCard(cardId, "signed_in")}
                        >
                          已登录，继续
                        </Button>
                      ) : null}
                    </div>
                  ) : item.kind === "approval" || item.kind === "blind_pick" ? (
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        size="xs"
                        variant="primary"
                        onClick={() => openThread(item.threadId)}
                      >
                        {item.kind === "approval" ? "去审批" : "去选方案"}
                      </Button>
                    </div>
                  ) : item.kind === "remote_control" && item.remoteSessionId ? (
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void desktopApi.respondIncomingRemoteSession(item.remoteSessionId!, "deny")
                        }
                      >
                        拒绝
                      </Button>
                      <Button
                        size="xs"
                        variant="primary"
                        onClick={() =>
                          void desktopApi.respondIncomingRemoteSession(item.remoteSessionId!, "approve")
                        }
                      >
                        同意控制
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Scratchpad Notes */}
      <div className="flex flex-col gap-1.5">
        <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
          对话随手便签
        </span>
        <textarea
          rows={3}
          value={scratchpad}
          onChange={(e) => handleScratchpadChange(e.target.value)}
          placeholder="记录临时想法、待核对要点或草稿（本机自动保存）…"
          className="w-full resize-y rounded-[12px] p-2.5 outline-none"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 12,
            color: "var(--ink-primary)",
            lineHeight: 1.55,
          }}
        />
      </div>

      {/* Quick Directives & Pinned Prompts */}
      <div className="flex flex-col gap-1.5">
        <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
          常用叮嘱与置顶话术
        </span>

        <div
          className="flex items-center gap-1.5 rounded-[10px] px-2.5 py-1.5"
          style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <input
            value={newDirective}
            onChange={(e) => setNewDirective(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleAddDirective();
            }}
            placeholder="添加快捷指令，随时一键填入输入框…"
            className="min-w-0 flex-1 bg-transparent outline-none"
            style={{ fontSize: 12, color: "var(--ink-primary)" }}
          />
          <button
            type="button"
            aria-label="添加叮嘱"
            title="保存为常用叮嘱"
            disabled={!newDirective.trim()}
            onClick={handleAddDirective}
            className="tp-icon-btn tp-icon-btn-sm"
          >
            <Plus size={13} />
          </button>
        </div>

        {directives.length > 0 || pinnedUserMessages.length > 0 ? (
          <div
            className="flex flex-col divide-y overflow-hidden rounded-[12px]"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              borderColor: "var(--edge-hairline)",
            }}
          >
            {directives.map((dir) => (
              <div
                key={dir.id}
                className="flex items-center justify-between gap-2 px-2.5 py-2"
                style={{ borderColor: "var(--edge-hairline)" }}
              >
                <span className="min-w-0 flex-1 truncate" style={{ fontSize: 12 }}>
                  {dir.text}
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                  {onInsertIntoComposer ? (
                    <button
                      type="button"
                      title="填入聊天输入框"
                      aria-label="填入输入框"
                      onClick={() => onInsertIntoComposer(dir.text)}
                      className="tp-icon-btn tp-icon-btn-sm"
                    >
                      <CornerDownLeft size={12} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    title="移除"
                    aria-label="移除叮嘱"
                    onClick={() => handleDeleteDirective(dir.id)}
                    className="tp-icon-btn tp-icon-btn-sm"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}

            {pinnedUserMessages.map((pm) => (
              <div
                key={pm.id}
                className="flex items-center justify-between gap-2 px-2.5 py-2"
                style={{ borderColor: "var(--edge-hairline)" }}
              >
                <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate" style={{ fontSize: 12 }}>
                  <Pin size={11} className="shrink-0" style={{ color: "var(--ink-tertiary)" }} />
                  <span className="truncate">{pm.text}</span>
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                  {onInsertIntoComposer ? (
                    <button
                      type="button"
                      title="再次填入输入框"
                      aria-label="填入输入框"
                      onClick={() => onInsertIntoComposer(pm.text)}
                      className="tp-icon-btn tp-icon-btn-sm"
                    >
                      <CornerDownLeft size={12} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    title="取消置顶"
                    aria-label="取消置顶"
                    onClick={() => void togglePinMessage(threadId, pm.id, false)}
                    className="tp-icon-btn tp-icon-btn-sm"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export const DockMyWordsTab = DockApprovalsTab;
