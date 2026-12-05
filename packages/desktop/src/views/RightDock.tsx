import type { AgentWakeup, Bot, Message, RoutineItem, SubagentRun, TaskLineItem } from "@3pace/shared";
import { BotAvatar, GroupAvatar, cn } from "@3pace/ui";
import {
  AlertCircle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  Cpu,
  FileText,
  ListChecks,
  Loader2,
  Play,
  Settings,
  Square,
  Users,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ThreadFace } from "../components/ThreadFace.tsx";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import type { RightPanelTab } from "./messages/DockTaskAndLive.tsx";
import { stripMarkdownFileLinks } from "./messages/LiveTaskCard.tsx";
import { formatModelLabel } from "./messages/modelHelpers.ts";

export type UpperDockTab = "file" | "terminal" | "web";
export type WorkspaceToolKind = "terminal" | "browser" | "miniapp" | "screen" | "files";
export type LowerDockTab = "tasks" | "approvals";
export type StageTabKind = RightPanelTab;

type TaskPanelTab = "active" | "routines" | "done";

export interface RightMenuCounts {
  runningTaskCount: number;
  totalTaskCount: number;
  pendingApprovalCount: number;
  runningProcCount: number;
  pendingDiffCount: number;
}

/**
 * Strictly scope tasks to the active thread AND merge P2P-synced liveTaskCard / actionCard
 * messages from all members (deduped by taskLineId / message.id) so every member's tasks
 * in this chat appear cleanly without ever leaking tasks from other chats.
 */
export function deriveThreadTaskLines(
  threadId: string | undefined,
  taskLines: readonly TaskLineItem[],
  messagesByThread: Record<string, Message[]>,
): TaskLineItem[] {
  if (!threadId) return [];
  const merged: TaskLineItem[] = [];
  const seenIds = new Set<string>();

  for (const t of taskLines) {
    if (t.threadId !== threadId) continue;
    merged.push(t);
    seenIds.add(t.id);
    if (t.liveTaskCard?.taskLineId) {
      seenIds.add(t.liveTaskCard.taskLineId);
    }
  }

  const msgs = messagesByThread[threadId] ?? [];
  for (const msg of msgs) {
    if (msg.liveTaskCard) {
      const card = msg.liveTaskCard;
      const taskId = card.taskLineId || msg.id;
      if (seenIds.has(taskId) || seenIds.has(msg.id)) continue;
      seenIds.add(taskId);
      seenIds.add(msg.id);

      const status: TaskLineItem["status"] =
        card.phase === "completed"
          ? "done"
          : card.phase === "cancelled"
            ? "failed"
            : card.phase === "awaiting_approval"
              ? "waiting_user"
              : "running";

      const steps: TaskLineItem["steps"] = card.steps?.length
        ? card.steps.map((s) => ({
            id: s.id,
            title: s.title,
            status: s.status,
          }))
        : card.claimPool?.tasks?.length
          ? card.claimPool.tasks.map((t) => ({
              id: t.id,
              title: t.title,
              status:
                t.status === "done"
                  ? "done"
                  : t.status === "failed"
                    ? "blocked"
                    : t.status === "claimed"
                      ? "running"
                      : "pending",
              assigneeName: t.claimedByLabel ?? undefined,
            }))
          : [];

      const subagents: SubagentRun[] = card.workers?.length
        ? card.workers.map((w) => ({
            id: w.id,
            role: w.role || w.model,
            botId: card.leadBotId || msg.senderBotId || "",
            status: w.status === "done" ? "done" : w.status === "failed" ? "failed" : "running",
            summary: w.summary || w.task || "",
            startedAt: w.startedAt ?? card.startedAt ?? msg.createdAt,
          }))
        : [];

      merged.push({
        id: taskId,
        threadId,
        title: card.title || msg.text.slice(0, 60) || "协作任务",
        status,
        leadBotId: card.leadBotId || msg.senderBotId || "",
        steps,
        subagents,
        liveTaskCard: card,
        createdAt: card.startedAt || msg.createdAt,
        completedAt:
          status === "done" || status === "failed" ? (card.updatedAt || msg.createdAt) : null,
        updatedAt: card.updatedAt || msg.createdAt,
        source: status === "done" || status === "failed" ? "history" : "live",
      });
    } else if (msg.actionCard) {
      const ac = msg.actionCard;
      const taskId = `ac:${ac.id}`;
      if (seenIds.has(taskId) || seenIds.has(ac.id) || seenIds.has(msg.id)) continue;
      seenIds.add(taskId);
      seenIds.add(ac.id);
      seenIds.add(msg.id);

      const status: TaskLineItem["status"] =
        ac.status === "pending"
          ? "waiting_user"
          : ac.status === "denied"
            ? "failed"
            : "done";

      const steps: TaskLineItem["steps"] = (ac.planSteps ?? []).map((title, idx) => ({
        id: `${ac.id}-step-${idx}`,
        title,
        status: status === "done" ? "done" : "pending",
      }));

      merged.push({
        id: taskId,
        threadId,
        title: ac.targetName || ac.actionSummary || "执行审批",
        status,
        leadBotId: ac.botId || msg.senderBotId || "",
        steps,
        subagents: [],
        createdAt: msg.createdAt,
        completedAt:
          status === "done" || status === "failed" ? (ac.resolvedAt ?? msg.createdAt) : null,
        updatedAt: ac.resolvedAt ?? msg.createdAt,
        source: status === "done" || status === "failed" ? "history" : "live",
      });
    }
  }

  return merged;
}

export function dispatchJumpToMessage(threadId: string, messageId: string): void {
  if (typeof window === "undefined" || !messageId) return;
  window.dispatchEvent(
    new CustomEvent("3pace:jump-to-message", {
      detail: { threadId, messageId },
    }),
  );
}

export function resolveTaskMessageId(
  task: TaskLineItem,
  threadMessages: readonly Message[],
): string | null {
  const directCardMsgId =
    (task as TaskLineItem & { cardMessageId?: string | null }).cardMessageId ??
    task.liveTaskCard?.loopState?.cardMessageId ??
    null;
  if (directCardMsgId && threadMessages.some((m) => m.id === directCardMsgId)) {
    return directCardMsgId;
  }

  for (let i = threadMessages.length - 1; i >= 0; i -= 1) {
    const m = threadMessages[i];
    if (!m) continue;
    if (m.id === task.id) return m.id;
    if (m.liveTaskCard?.taskLineId && m.liveTaskCard.taskLineId === task.id) return m.id;
    if (task.id.startsWith("ac:") && m.actionCard?.id === task.id.slice(3)) return m.id;
    if (m.actionCard?.id && m.actionCard.id === task.id) return m.id;
  }

  if (task.leadBotId) {
    const taskTime = task.updatedAt || task.createdAt || 0;
    let closestMsgId: string | null = null;
    let closestDelta = Number.POSITIVE_INFINITY;
    for (let i = threadMessages.length - 1; i >= 0; i -= 1) {
      const m = threadMessages[i];
      if (!m || m.role !== "bot") continue;
      if (m.senderBotId !== task.leadBotId && m.liveTaskCard?.leadBotId !== task.leadBotId) continue;
      if (!taskTime) return m.id;
      const delta = Math.abs(m.createdAt - taskTime);
      if (delta < closestDelta) {
        closestDelta = delta;
        closestMsgId = m.id;
      }
    }
    if (closestMsgId) return closestMsgId;
  }

  return directCardMsgId;
}

export function formatWakeupTriggerLabel(w: AgentWakeup): string {
  switch (w.triggerKind) {
    case "on_bot_complete":
      return w.targetBotName ? `等 ${w.targetBotName} 完成` : "等成员完成";
    case "on_process_exit":
      return "等进程结束";
    case "on_file_change": {
      const base = w.targetFilePath?.trim().split(/[\\/]/).pop();
      return base ? `等文件变更 · ${base}` : "等文件变更";
    }
    case "after_delay": {
      if (w.triggerAt && Number.isFinite(w.triggerAt)) {
        const diffSec = Math.max(0, Math.round((w.triggerAt - Date.now()) / 1000));
        if (diffSec >= 60) {
          return `延迟唤醒 · 约 ${Math.ceil(diffSec / 60)} 分钟后`;
        }
        if (diffSec > 0) {
          return `延迟唤醒 · 约 ${diffSec} 秒后`;
        }
      }
      return "延迟唤醒";
    }
    default:
      return "等待唤醒";
  }
}

export function useRightMenuCounts(): RightMenuCounts {
  const { snapshot, activeThreadId } = useAppState();

  return useMemo(() => {
    const thread = snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0];
    const pool = deriveThreadTaskLines(thread?.id, snapshot.taskLines, snapshot.messagesByThread);
    const runningTaskCount = pool.filter(
      (t) => t.status === "running" || t.status === "waiting_user",
    ).length;

    const seenCards = new Set<string>();
    let pendingApprovalCount = 0;
    if (thread) {
      for (const n of snapshot.needsYou) {
        if (n.threadId !== thread.id) continue;
        if (n.actionCardId) seenCards.add(n.actionCardId);
        pendingApprovalCount += 1;
      }
      const msgs = snapshot.messagesByThread[thread.id] ?? [];
      for (const m of msgs) {
        if (m.actionCard && m.actionCard.status === "pending" && !seenCards.has(m.actionCard.id)) {
          seenCards.add(m.actionCard.id);
          pendingApprovalCount += 1;
        }
      }
    }

    const runningProcCount = snapshot.processes.filter((p) => p.status === "running").length;
    const pendingDiffCount = thread
      ? snapshot.reviewDiffs.filter((d) => d.threadId === thread.id && d.status === "pending").length
      : 0;

    return {
      runningTaskCount,
      totalTaskCount: pool.length,
      pendingApprovalCount,
      runningProcCount,
      pendingDiffCount,
    };
  }, [
    snapshot.threads,
    snapshot.taskLines,
    snapshot.needsYou,
    snapshot.messagesByThread,
    snapshot.processes,
    snapshot.reviewDiffs,
    activeThreadId,
  ]);
}

export interface RightDockProps {
  /** Whether either right sidebar (Room or Stage) is currently open. */
  sidebarOpen: boolean;
  /** In Mode 1 (sidebarOpen=false), whether the frameless floating menu is visible. */
  floatingVisible?: boolean;
  /** In Mode 2 (sidebarOpen=true), whether the top-right popover menu is open. */
  popoverOpen: boolean;
  onPopoverOpenChange: (open: boolean) => void;
  /** Trigger button ref in Mode 2 so outside-click handler ignores clicks on the button. */
  popoverAnchorRef?: RefObject<HTMLElement | null>;
  /** Controlled or uncontrolled task accordion expansion. */
  tasksExpanded: boolean;
  onTasksExpandedChange: (expanded: boolean) => void;
  /** Currently active stage tab (for subtle active indicator when StageSidebar is open). */
  activeStageTab?: StageTabKind | null;
  /** Click handler for the 4 permanent stage tool triggers. */
  onSelectStageTab: (tab: StageTabKind) => void;
  focusedBotId?: string | null;
}

export type FloatingTaskDockProps = RightDockProps;

const MENU_TOOLS: Array<{
  id: RightPanelTab;
  label: string;
  icon: typeof Cpu;
}> = [
  { id: "os", label: "操作系统", icon: Cpu },
  { id: "files", label: "文件", icon: FileText },
  { id: "members", label: "成员", icon: Users },
  { id: "settings", label: "设置", icon: Settings },
];

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function formatRelativeTime(ts?: number | null): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const diffMs = Math.max(0, Date.now() - ts);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin}分钟前`;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function TaskBotBadge({
  bot,
  status,
}: {
  bot?: Bot;
  status: TaskLineItem["status"];
}) {
  const dotColor =
    status === "running"
      ? "var(--status-online)"
      : status === "waiting_user"
        ? "var(--status-warning)"
        : status === "done"
          ? "var(--status-online)"
          : "var(--status-danger)";

  const title =
    status === "running"
      ? "进行中"
      : status === "waiting_user"
        ? "等待拍板"
        : status === "done"
          ? "已完成"
          : "已中断";

  return (
    <span
      className="relative inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center"
      title={bot?.name ? `${bot.name} · ${title}` : title}
    >
      <BotAvatar bot={bot} size={22} bleed={false} />
      <span
        className={cn(
          "absolute -right-[1px] -bottom-[1px] h-[7px] w-[7px] rounded-full ring-[1.5px] ring-[var(--bg-elevated)]",
          status === "running" && "animate-pulse",
        )}
        style={{ background: dotColor }}
      />
    </span>
  );
}

function RoutineStatusDot({ status }: { status?: RoutineItem["lastStatus"] }) {
  if (status === "ok") {
    return (
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: "var(--status-online)" }}
        title="上次运行成功"
      />
    );
  }
  if (status === "blocked_auth") {
    return (
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: "var(--status-warning)" }}
        title="需要授权确认"
      />
    );
  }
  if (status === "failed") {
    return (
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: "var(--status-danger)" }}
        title="上次运行失败"
      />
    );
  }
  return (
    <span
      className="h-1.5 w-1.5 shrink-0 rounded-full"
      style={{ background: "var(--ink-muted)", opacity: 0.45 }}
      title="尚未运行"
    />
  );
}

function CompactStepIcon({ status }: { status: TaskLineItem["steps"][number]["status"] }) {
  if (status === "done") {
    return (
      <CheckCircle2
        size={11}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-online)" }}
      />
    );
  }
  if (status === "running") {
    return (
      <Loader2
        size={11}
        strokeWidth={2}
        className="shrink-0 animate-spin"
        style={{ color: "var(--ink-primary)" }}
      />
    );
  }
  if (status === "blocked") {
    return (
      <AlertCircle
        size={11}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-warning)" }}
      />
    );
  }
  return (
    <Circle
      size={10.5}
      strokeWidth={1.7}
      className="shrink-0"
      style={{ color: "var(--ink-muted)" }}
    />
  );
}

type SubagentRunWithMeta = SubagentRun & {
  model?: string;
  engine?: string;
  workerSessionId?: string;
  isWorker?: boolean;
  output?: string;
};

function SubagentStatusIcon({ status }: { status: SubagentRun["status"] }) {
  if (status === "done") {
    return (
      <CheckCircle2
        size={11}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-online)" }}
      />
    );
  }
  if (status === "failed") {
    return (
      <AlertCircle
        size={11}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-danger)" }}
      />
    );
  }
  return (
    <Loader2
      size={11}
      strokeWidth={2}
      className="shrink-0 animate-spin"
      style={{ color: "var(--ink-primary)" }}
    />
  );
}

interface UnifiedPendingItem {
  key: string;
  threadId: string;
  actionCardId?: string;
  botId?: string;
  botName?: string;
  summary: string;
}

interface ScopedRoutineEntry {
  routine: RoutineItem;
  isScoped: boolean;
}

function RightMenuBody({
  tasksExpanded,
  onTasksExpandedChange,
  activeStageTab,
  onSelectStageTab,
  focusedBotId,
  isPopover,
  onClosePopover,
}: {
  tasksExpanded: boolean;
  onTasksExpandedChange: (expanded: boolean) => void;
  activeStageTab?: StageTabKind | null;
  onSelectStageTab: (tab: StageTabKind) => void;
  focusedBotId?: string | null;
  isPopover: boolean;
  onClosePopover?: () => void;
}) {
  const {
    snapshot,
    activeThreadId,
    resolveActionCard,
    openThread,
    updateRoutine,
    refreshSnapshot,
  } = useAppState();
  const counts = useRightMenuCounts();

  const [activeTab, setActiveTab] = useState<TaskPanelTab>("active");
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [expandedSubagentIds, setExpandedSubagentIds] = useState<Record<string, boolean>>({});
  const [resolvingCardId, setResolvingCardId] = useState<string | null>(null);
  const [stoppingTaskIds, setStoppingTaskIds] = useState<Record<string, boolean>>({});
  const [togglingRoutineIds, setTogglingRoutineIds] = useState<Record<string, boolean>>({});
  const [runningRoutineIds, setRunningRoutineIds] = useState<Record<string, boolean>>({});
  const [firingWakeupIds, setFiringWakeupIds] = useState<Record<string, boolean>>({});
  const [cancellingWakeupIds, setCancellingWakeupIds] = useState<Record<string, boolean>>({});

  const prevExpandedRef = useRef<boolean>(false);

  const thread = snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0];
  const group = useMemo(
    () => (thread?.kind === "group" ? snapshot.groups.find((g) => g.id === thread.targetId) : undefined),
    [thread, snapshot.groups],
  );
  const dmBot = useMemo(
    () => (thread?.kind === "bot_dm" ? snapshot.bots.find((b) => b.id === thread.targetId) : undefined),
    [thread, snapshot.bots],
  );
  const dmFriend = useMemo(
    () => (thread?.kind === "friend_dm" ? snapshot.friends.find((f) => f.id === thread.targetId) : undefined),
    [thread, snapshot.friends],
  );
  const resolvedProjectId = group?.projectId ?? thread?.projectId ?? null;
  const project = useMemo(
    () => (resolvedProjectId ? snapshot.projects.find((p) => p.id === resolvedProjectId) : undefined),
    [resolvedProjectId, snapshot.projects],
  );

  const botById = useMemo(() => {
    const map = new Map<string, Bot>();
    for (const b of snapshot.bots) {
      map.set(b.id, b);
    }
    return map;
  }, [snapshot.bots]);

  const { activeTasks, completedTasks } = useMemo(() => {
    const pool = deriveThreadTaskLines(thread?.id, snapshot.taskLines, snapshot.messagesByThread);

    const sortFocusedAndTime = (a: TaskLineItem, b: TaskLineItem) => {
      if (focusedBotId) {
        const af = a.leadBotId === focusedBotId ? 1 : 0;
        const bf = b.leadBotId === focusedBotId ? 1 : 0;
        if (af !== bf) return bf - af;
      }
      const at = a.completedAt ?? a.updatedAt ?? a.createdAt ?? 0;
      const bt = b.completedAt ?? b.updatedAt ?? b.createdAt ?? 0;
      return bt - at;
    };

    const active = pool
      .filter((t) => t.status === "running" || t.status === "waiting_user")
      .sort((a, b) => {
        if (a.status !== b.status) {
          return a.status === "running" ? -1 : 1;
        }
        return sortFocusedAndTime(a, b);
      });

    const completed = pool
      .filter((t) => t.status === "done" || t.status === "failed")
      .sort(sortFocusedAndTime)
      .slice(0, 20);

    return { activeTasks: active, completedTasks: completed };
  }, [snapshot.taskLines, snapshot.messagesByThread, thread, focusedBotId]);

  const activePillBots = useMemo(() => {
    const seen = new Set<string>();
    const list: Bot[] = [];
    for (const task of activeTasks) {
      if (!task.leadBotId || seen.has(task.leadBotId)) continue;
      const bot = botById.get(task.leadBotId);
      if (bot) {
        seen.add(task.leadBotId);
        list.push(bot);
        if (list.length >= 2) break;
      }
    }
    return list;
  }, [activeTasks, botById]);

  const pendingApprovals = useMemo<UnifiedPendingItem[]>(() => {
    if (!thread) return [];
    const seen = new Set<string>();
    const list: UnifiedPendingItem[] = [];
    for (const n of snapshot.needsYou) {
      if (n.threadId !== thread.id) continue;
      if (n.actionCardId) seen.add(n.actionCardId);
      list.push({
        key: n.id,
        threadId: n.threadId,
        actionCardId: n.actionCardId,
        botId: n.botId,
        botName: n.botName,
        summary: n.summary,
      });
    }
    const msgs = snapshot.messagesByThread[thread.id] ?? [];
      for (const m of msgs) {
      if (m.actionCard && m.actionCard.status === "pending" && !seen.has(m.actionCard.id)) {
        seen.add(m.actionCard.id);
        list.push({
          key: `card:${m.actionCard.id}`,
          threadId: thread.id,
          actionCardId: m.actionCard.id,
          botId: m.actionCard.botId || m.senderBotId,
          botName: m.actionCard.botName || m.senderName,
          summary: m.actionCard.actionSummary || m.actionCard.targetName || "需要你的确认",
        });
      }
    }
    return list;
  }, [snapshot.needsYou, snapshot.messagesByThread, thread]);

  const scopedRoutines = useMemo<ScopedRoutineEntry[]>(() => {
    const currentGroup =
      thread?.kind === "group"
        ? snapshot.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id)
        : undefined;
    const currentProjectId = thread?.projectId ?? currentGroup?.projectId ?? null;

    const entries: ScopedRoutineEntry[] = snapshot.routines.map((routine) => {
      let isScoped = false;
      if (thread) {
        if (currentGroup) {
          if (
            routine.targetGroupId === currentGroup.id ||
            (currentProjectId && routine.projectId === currentProjectId) ||
            currentGroup.memberBotIds.includes(routine.botId)
          ) {
            isScoped = true;
          }
        } else if (thread.kind === "bot_dm") {
          if (
            routine.botId === thread.targetId ||
            (currentProjectId && routine.projectId === currentProjectId)
          ) {
            isScoped = true;
          }
        } else if (currentProjectId && routine.projectId === currentProjectId) {
          isScoped = true;
        }
      }
      return { routine, isScoped };
    });

    entries.sort((a, b) => {
      if (a.isScoped !== b.isScoped) return a.isScoped ? -1 : 1;
      if (a.routine.enabled !== b.routine.enabled) return a.routine.enabled ? -1 : 1;
      return (b.routine.lastRunAt ?? 0) - (a.routine.lastRunAt ?? 0);
    });

    return entries;
  }, [snapshot.routines, snapshot.groups, thread]);

  // Auto-select the most informative tab whenever the task card opens
  useEffect(() => {
    const justOpened = tasksExpanded && !prevExpandedRef.current;
    prevExpandedRef.current = tasksExpanded;
    if (!justOpened) return;

    if (activeTasks.length > 0 || pendingApprovals.length > 0) {
      setActiveTab("active");
    } else if (completedTasks.length > 0) {
      setActiveTab("done");
    } else {
      setActiveTab("active");
    }
  }, [tasksExpanded, activeTasks.length, pendingApprovals.length, completedTasks.length]);

  const handleResolveCard = async (
    actionCardId: string,
    decision: "approved_once" | "denied",
  ) => {
    if (resolvingCardId) return;
    setResolvingCardId(actionCardId);
    try {
      await resolveActionCard(actionCardId, decision);
    } finally {
      setResolvingCardId(null);
    }
  };

  const handleToggleRoutine = async (routine: RoutineItem) => {
    if (togglingRoutineIds[routine.id]) return;
    setTogglingRoutineIds((prev) => ({ ...prev, [routine.id]: true }));
    try {
      await updateRoutine(routine.id, { enabled: !routine.enabled });
    } finally {
      setTogglingRoutineIds((prev) => ({ ...prev, [routine.id]: false }));
    }
  };

  const handleRunRoutine = async (routine: RoutineItem) => {
    if (runningRoutineIds[routine.id]) return;
    setRunningRoutineIds((prev) => ({ ...prev, [routine.id]: true }));
    try {
      await desktopApi.runRoutine(routine.id);
      await refreshSnapshot();
    } finally {
      setRunningRoutineIds((prev) => ({ ...prev, [routine.id]: false }));
    }
  };

  const handleStopTaskLine = async (taskId: string) => {
    if (stoppingTaskIds[taskId]) return;
    setStoppingTaskIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      await desktopApi.stopTaskLine(taskId);
      await refreshSnapshot();
    } finally {
      setStoppingTaskIds((prev) => ({ ...prev, [taskId]: false }));
    }
  };

  const pendingWakeups = useMemo(
    () =>
      thread
        ? (snapshot.wakeups ?? []).filter(
            (w) => w.threadId === thread.id && w.status === "pending",
          )
        : [],
    [snapshot.wakeups, thread],
  );

  const threadMessages = useMemo(
    () => (thread ? (snapshot.messagesByThread[thread.id] ?? []) : []),
    [snapshot.messagesByThread, thread],
  );

  const handleFireWakeup = async (wakeupId: string) => {
    if (firingWakeupIds[wakeupId]) return;
    setFiringWakeupIds((prev) => ({ ...prev, [wakeupId]: true }));
    try {
      await desktopApi.fireWakeup(wakeupId);
      await refreshSnapshot();
    } finally {
      setFiringWakeupIds((prev) => ({ ...prev, [wakeupId]: false }));
    }
  };

  const handleCancelWakeup = async (wakeupId: string) => {
    if (cancellingWakeupIds[wakeupId]) return;
    setCancellingWakeupIds((prev) => ({ ...prev, [wakeupId]: true }));
    try {
      await desktopApi.cancelWakeup(wakeupId);
      await refreshSnapshot();
    } finally {
      setCancellingWakeupIds((prev) => ({ ...prev, [wakeupId]: false }));
    }
  };

  const activeBadgeCount = activeTasks.length + pendingApprovals.length + pendingWakeups.length;

  const groupMemberBots = useMemo(
    () =>
      group
        ? group.memberBotIds.map((id) => botById.get(id)).filter((b): b is Bot => Boolean(b))
        : [],
    [group, botById],
  );
  const totalMemberCount = group
    ? groupMemberBots.length + group.memberFriendIds.length
    : dmBot || dmFriend
      ? 1
      : 0;
  const headerTitle = group
    ? group.name
    : dmBot
      ? dmBot.name
      : dmFriend
        ? dmFriend.name
        : thread?.title ?? "协作空间";
  const headerSubtitle = group
    ? project
      ? `${project.name} · ${totalMemberCount} 位成员`
      : `${totalMemberCount} 位成员`
    : dmBot
      ? `${dmBot.title || "AI 成员"} · ${formatModelLabel(dmBot.model)}`
      : dmFriend
        ? dmFriend.status === "online"
          ? "在线 · 好友直连"
          : "离线 · 好友直连"
        : thread?.subtitle ?? "";

  const roomHeader = thread ? (
    <div className="flex items-center gap-2.5 px-2.5 pt-2 pb-2.5">
      <div className="shrink-0">
        {group ? (
          <GroupAvatar members={groupMemberBots} size={34} label={group.name} />
        ) : (
          <ThreadFace thread={thread} snapshot={snapshot} size={34} showOnline />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13.5px] font-medium leading-[1.3] tracking-[-0.01em] text-[var(--ink-primary)]">
          {headerTitle}
        </span>
        {headerSubtitle ? (
          <span className="truncate text-[11px] font-normal leading-[1.3] text-[var(--ink-tertiary)]">
            {headerSubtitle}
          </span>
        ) : null}
      </div>
    </div>
  ) : null;

  const toolGrid = (
    <nav aria-label="工作区工具" className="grid grid-cols-2 gap-1">
      {MENU_TOOLS.map((tool) => {
        const Icon = tool.icon;
        const isActive = activeStageTab === tool.id;
        const showProcDot = tool.id === "os" && counts.runningProcCount > 0;
        const showDiffDot = tool.id === "files" && counts.pendingDiffCount > 0;
        const showMemberCount = tool.id === "members" && totalMemberCount > 0;

        return (
          <button
            key={tool.id}
            type="button"
            onClick={() => {
              onSelectStageTab(tool.id);
              onClosePopover?.();
            }}
            className={cn(
              "tp-press group flex h-[42px] w-full cursor-pointer items-center justify-between gap-2 rounded-[11px] border-0 px-3 text-left outline-none transition-colors focus:outline-none",
              isActive
                ? "bg-[var(--bg-active)] text-[var(--ink-primary)]"
                : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Icon
                size={15}
                strokeWidth={1.7}
                className={cn(
                  "shrink-0 transition-colors",
                  isActive
                    ? "text-[var(--ink-primary)]"
                    : "text-[var(--ink-tertiary)] group-hover:text-[var(--ink-primary)]",
                )}
              />
              <span className="truncate text-[13px] font-medium leading-none tracking-[-0.01em]">
                {tool.label}
              </span>
            </span>
            {showProcDot ? (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse"
                style={{ background: "var(--status-online)" }}
                title={`${counts.runningProcCount} 个运行中进程`}
              />
            ) : showDiffDot ? (
              <span
                className="tp-tabular shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-medium leading-none"
                style={{
                  background: "var(--bg-subtle)",
                  color: "var(--status-warning)",
                }}
                title={`${counts.pendingDiffCount} 项待审变更`}
              >
                {counts.pendingDiffCount}
              </span>
            ) : showMemberCount ? (
              <span
                className="tp-tabular shrink-0 text-[10.5px] font-normal text-[var(--ink-muted)]"
                title={`${totalMemberCount} 位成员`}
              >
                {totalMemberCount}
              </span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );

  const renderTaskCard = (task: TaskLineItem, variant: "active" | "done") => {
    const bot = botById.get(task.leadBotId);
    const subagents = (task.subagents ?? []) as SubagentRunWithMeta[];
    const isRedundantSingleStep =
      task.steps.length === 1 &&
      (task.steps[0]?.title ?? "").trim().toLowerCase() === task.title.trim().toLowerCase();
    const visibleSteps = isRedundantSingleStep ? [] : task.steps;
    const hasSteps = visibleSteps.length > 0;
    const hasSubagents = subagents.length > 0;
    const hasDetails = hasSteps || hasSubagents;
    const defaultOpen = variant === "active" && (task.status === "running" || task.status === "waiting_user");
    const isExpanded = expandedTaskIds[task.id] ?? defaultOpen;
    const totalSteps = task.steps.length;
    const doneSteps = task.steps.filter((s) => s.status === "done").length;
    const runningSubagents = subagents.filter((s) => s.status === "running").length;
    const doneSubagents = subagents.filter((s) => s.status === "done").length;
    const subagentProgressText =
      runningSubagents > 0
        ? `已完成 ${doneSubagents}/${subagents.length} · ${runningSubagents} 个运行中`
        : `已完成 ${doneSubagents}/${subagents.length}`;
    const pct =
      task.status === "done"
        ? 100
        : typeof task.progressPct === "number"
          ? clampPct(task.progressPct)
          : totalSteps > 0
            ? clampPct((doneSteps / totalSteps) * 100)
            : hasSubagents
              ? clampPct((doneSubagents / subagents.length) * 100)
              : task.status === "running"
                ? 30
                : 0;
    const ratioLabel =
      totalSteps > 0
        ? `${doneSteps}/${totalSteps}`
        : hasSubagents
          ? `${doneSubagents}/${subagents.length}`
          : task.status === "done"
            ? "完成"
            : task.status === "running"
              ? `${pct}%`
              : task.status === "waiting_user"
                ? "待拍板"
                : "中断";
    const timeLabel =
      variant === "done"
        ? formatRelativeTime(task.completedAt ?? task.updatedAt ?? task.createdAt)
        : "";

    const isActiveTask = task.status === "running" || task.status === "waiting_user";
    const isStopping = Boolean(stoppingTaskIds[task.id]);
    const jumpMessageId = thread ? resolveTaskMessageId(task, threadMessages) : null;

    return (
      <div key={task.id} className="flex flex-col">
        <div
          className={cn(
            "flex w-full items-start gap-2 rounded-[11px] px-2 py-2 transition-colors",
            hasDetails && "hover:bg-[var(--bg-subtle)]",
          )}
        >
          <button
            type="button"
            onClick={() => {
              if (!hasDetails) return;
              setExpandedTaskIds((prev) => ({ ...prev, [task.id]: !isExpanded }));
            }}
            className={cn(
              "flex min-w-0 flex-1 items-start gap-2.5 border-0 bg-transparent p-0 text-left outline-none focus:outline-none",
              hasDetails ? "cursor-pointer" : "cursor-default",
            )}
          >
            <div className="mt-0.5 shrink-0">
              <TaskBotBadge bot={bot} status={task.status} />
            </div>

            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-start justify-between gap-1.5">
                <span
                  className={cn(
                    "min-w-0 flex-1 text-[12.5px] leading-[1.38] text-[var(--ink-primary)]",
                    variant === "done" ? "line-clamp-2" : "line-clamp-2 font-medium",
                  )}
                >
                  {task.title}
                </span>
                <span className="mt-[2px] flex shrink-0 items-center gap-0.5">
                  <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
                    {ratioLabel}
                  </span>
                  {hasDetails ? (
                    isExpanded ? (
                      <ChevronDown size={11.5} className="text-[var(--ink-muted)]" />
                    ) : (
                      <ChevronRight size={11.5} className="text-[var(--ink-muted)]" />
                    )
                  ) : null}
                </span>
              </div>

              {variant === "done" ? (
                <div className="flex items-center gap-1.5 text-[10.5px] leading-none text-[var(--ink-muted)]">
                  {bot?.name ? <span className="truncate">{bot.name}</span> : null}
                  {bot?.name && hasSubagents ? <span aria-hidden="true">·</span> : null}
                  {hasSubagents ? <span className="tp-tabular shrink-0">{subagentProgressText}</span> : null}
                  {(bot?.name || hasSubagents) && timeLabel ? <span aria-hidden="true">·</span> : null}
                  {timeLabel ? <span className="tp-tabular shrink-0">{timeLabel}</span> : null}
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-1.5 text-[10.5px] leading-none text-[var(--ink-muted)]">
                    {bot?.name ? <span className="truncate">{bot.name}</span> : null}
                    {bot?.name && hasSubagents ? <span aria-hidden="true">·</span> : null}
                    {hasSubagents ? (
                      <span className="tp-tabular shrink-0">{subagentProgressText}</span>
                    ) : null}
                  </div>
                  <div
                    className="h-[2.5px] w-full overflow-hidden rounded-full"
                    style={{ background: "var(--bg-subtle)" }}
                  >
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-300",
                        task.status === "running" && "animate-pulse",
                      )}
                      style={{
                        width: `${Math.max(pct, task.status === "running" ? 14 : 0)}%`,
                        background:
                          task.status === "waiting_user"
                            ? "var(--status-warning)"
                            : "var(--ink-primary)",
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </button>

          <div className="mt-0.5 flex shrink-0 items-center gap-1">
            {thread && jumpMessageId ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  dispatchJumpToMessage(thread.id, jumpMessageId);
                  onClosePopover?.();
                }}
                title="跳转到对应消息气泡"
                className="tp-press inline-flex h-[20px] shrink-0 cursor-pointer items-center gap-0.5 rounded-full border-0 px-1.5 text-[10px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span>前往气泡</span>
                <ArrowUpRight size={10} strokeWidth={2} className="shrink-0" />
              </button>
            ) : null}

            {variant === "active" && isActiveTask ? (
              <button
                type="button"
                disabled={isStopping}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleStopTaskLine(task.id);
                }}
                title="停止此任务"
                className="tp-press inline-flex h-[20px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[10px] font-medium transition-colors disabled:opacity-50"
                style={{
                  background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                  border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                  color: "var(--status-danger)",
                }}
              >
                <Square size={7} fill="currentColor" className="shrink-0" />
                <span>{isStopping ? "停止中" : "停止"}</span>
              </button>
            ) : null}
          </div>
        </div>

        {hasDetails && isExpanded ? (
          <div
            className="mx-2 mb-1.5 mt-1 flex flex-col gap-2.5 rounded-[10px] px-2.5 py-2"
            style={{
              background: "color-mix(in srgb, var(--bg-subtle) 72%, transparent)",
            }}
          >
            {hasSteps ? (
              <div className="relative flex flex-col gap-2">
                {visibleSteps.length > 1 ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-[9px] bottom-[9px] left-[5.5px] w-px"
                    style={{ background: "var(--edge-hairline)" }}
                  />
                ) : null}
                {visibleSteps.map((st) => (
                  <div
                    key={st.id}
                    className="relative flex items-start justify-between gap-2 pl-4"
                  >
                    <span
                      aria-hidden="true"
                      className="absolute top-[3px] left-0 z-10 flex h-[12px] w-[12px] items-center justify-center rounded-full"
                      style={{ background: "var(--bg-elevated)" }}
                    >
                      <CompactStepIcon status={st.status} />
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 break-words text-[12px] leading-[1.45]",
                        st.status === "done"
                          ? "text-[var(--ink-muted)]"
                          : st.status === "running"
                            ? "font-medium text-[var(--ink-primary)]"
                            : st.status === "blocked"
                              ? "font-medium text-[var(--ink-primary)]"
                              : "text-[var(--ink-secondary)]",
                      )}
                    >
                      {st.title}
                    </span>
                    {st.assigneeName ? (
                      <span
                        className="mt-[1px] shrink-0 rounded-full px-1.5 py-[1px] text-[10px] leading-[1.35] text-[var(--ink-tertiary)]"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {st.assigneeName}
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {hasSubagents ? (
              <div
                className={cn(
                  "flex flex-col gap-1.5",
                  hasSteps && "pt-2",
                )}
                style={hasSteps ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
              >
                <div className="flex items-center justify-between text-[10px] font-medium tracking-[0.01em] text-[var(--ink-muted)]">
                  <span>临时执行代理</span>
                  <span className="tp-tabular">
                    {doneSubagents}/{subagents.length}
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {subagents.map((sub) => {
                    const statusText =
                      sub.status === "running"
                        ? "执行中"
                        : sub.status === "done"
                          ? "已完成"
                          : "失败";
                    const cleanSummary = stripMarkdownFileLinks(sub.summary);
                    const cleanOutput = stripMarkdownFileLinks(sub.output);
                    const fullText = cleanOutput || cleanSummary;
                    const subKey = `${task.id}:${sub.id}`;
                    const isSubExpanded = Boolean(expandedSubagentIds[subKey]);
                    const canExpand = Boolean(fullText);

                    return (
                      <div
                        key={sub.id}
                        className="flex flex-col gap-0.5 rounded-[8px] px-2 py-1.5"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (!canExpand) return;
                            setExpandedSubagentIds((prev) => ({
                              ...prev,
                              [subKey]: !prev[subKey],
                            }));
                          }}
                          className={cn(
                            "flex w-full items-center justify-between gap-1.5 border-0 bg-transparent p-0 text-left outline-none",
                            canExpand ? "cursor-pointer" : "cursor-default",
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            <SubagentStatusIcon status={sub.status} />
                            <span
                              className={cn(
                                "truncate text-[11.5px] leading-[1.3]",
                                sub.status === "running"
                                  ? "font-medium text-[var(--ink-primary)]"
                                  : sub.status === "failed"
                                    ? "font-medium text-[var(--status-danger)]"
                                    : "text-[var(--ink-secondary)]",
                              )}
                            >
                              {sub.role}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {sub.model ? (
                              <span
                                className="max-w-[104px] truncate rounded-full px-1.5 py-[1px] text-[9.5px] leading-[1.3] text-[var(--ink-tertiary)]"
                                style={{
                                  background: "var(--bg-subtle)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                                title={sub.model}
                              >
                                {sub.model}
                              </span>
                            ) : null}
                            <span
                              className="text-[9.5px] leading-none"
                              style={{
                                color:
                                  sub.status === "done"
                                    ? "var(--status-online)"
                                    : sub.status === "failed"
                                      ? "var(--status-danger)"
                                      : "var(--ink-muted)",
                              }}
                            >
                              {statusText}
                            </span>
                            {canExpand ? (
                              isSubExpanded ? (
                                <ChevronDown size={10.5} className="text-[var(--ink-muted)]" />
                              ) : (
                                <ChevronRight size={10.5} className="text-[var(--ink-muted)]" />
                              )
                            ) : null}
                          </div>
                        </button>
                        {cleanSummary && !isSubExpanded ? (
                          <p
                            className="m-0 truncate pl-[17px] text-[10.5px] leading-[1.35] text-[var(--ink-tertiary)]"
                            title={cleanSummary}
                          >
                            {cleanSummary}
                          </p>
                        ) : null}
                        {isSubExpanded && fullText ? (
                          <div
                            className="mt-1 max-h-[180px] overflow-y-auto rounded-[7px] px-2 py-1.5 text-[10.5px] leading-[1.5] whitespace-pre-wrap text-[var(--ink-secondary)]"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {fullText}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const taskTabsBar = (
    <div className="px-2.5 pb-2">
      <div
        role="tablist"
        aria-label="任务分类"
        className="grid grid-cols-3 gap-0.5 rounded-full p-[3px]"
        style={{ background: "var(--bg-subtle)" }}
      >
        {(
          [
            { id: "active" as const, label: "进行中", count: activeBadgeCount },
            { id: "routines" as const, label: "定时", count: scopedRoutines.length },
            { id: "done" as const, label: "已完成", count: completedTasks.length },
          ] satisfies Array<{ id: TaskPanelTab; label: string; count: number }>
        ).map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "flex h-[24px] cursor-pointer items-center justify-center gap-1 rounded-full border-0 px-2 text-[11.5px] leading-none outline-none transition-all focus:outline-none",
                selected
                  ? "font-medium text-[var(--ink-primary)]"
                  : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-secondary)]",
              )}
              style={
                selected
                  ? {
                      background: "var(--bg-elevated)",
                      boxShadow: "var(--shadow-xs)",
                    }
                  : undefined
              }
            >
              <span>{tab.label}</span>
              {tab.count > 0 ? (
                <span
                  className="tp-tabular text-[10px]"
                  style={{
                    color: selected ? "var(--ink-secondary)" : "var(--ink-muted)",
                  }}
                >
                  {tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );

  const taskTabBody = (
    <div
      className={cn(
        "flex flex-col gap-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        isPopover ? "max-h-[340px] px-1 pb-1" : "max-h-[46vh] px-1.5 pb-2",
      )}
    >
      {activeTab === "active" ? (
        <>
          {/* Pending Approvals (待我拍板) */}
          {pendingApprovals.length > 0 ? (
            <div className="flex flex-col gap-1 pb-1">
              <div className="flex items-center justify-between px-2 pt-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]">
                <span>待我拍板</span>
                <span className="tp-tabular">{pendingApprovals.length}</span>
              </div>
              {pendingApprovals.map((item) => {
                const approvalBot = item.botId ? botById.get(item.botId) : undefined;
                const approvalMsgId = item.actionCardId
                  ? threadMessages.find((m) => m.actionCard?.id === item.actionCardId)?.id ?? null
                  : null;
                return (
                  <div
                    key={item.key}
                    className="flex flex-col gap-1.5 rounded-[11px] px-2 py-2 transition-colors hover:bg-[var(--bg-subtle)]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (approvalMsgId) {
                          dispatchJumpToMessage(item.threadId, approvalMsgId);
                        } else if (item.threadId !== activeThreadId) {
                          openThread(item.threadId);
                        }
                        onClosePopover?.();
                      }}
                      className="flex w-full cursor-pointer items-start gap-2 border-0 bg-transparent p-0 text-left outline-none focus:outline-none"
                    >
                      {approvalBot ? (
                        <div className="mt-0.5 shrink-0">
                          <TaskBotBadge bot={approvalBot} status="waiting_user" />
                        </div>
                      ) : (
                        <span
                          className="mt-[6px] h-2 w-2 shrink-0 rounded-full"
                          style={{ background: "var(--status-warning)" }}
                        />
                      )}
                      <span className="min-w-0 flex-1 text-[12px] leading-[1.4] text-[var(--ink-primary)] line-clamp-2">
                        {item.botName ? (
                          <span className="mr-1 font-medium text-[var(--ink-secondary)]">
                            {item.botName}
                          </span>
                        ) : null}
                        {item.summary}
                      </span>
                    </button>
                    {item.actionCardId ? (
                      <div className="flex items-center gap-1.5 pl-8">
                        <button
                          type="button"
                          disabled={resolvingCardId === item.actionCardId}
                          onClick={() => void handleResolveCard(item.actionCardId!, "approved_once")}
                          className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[11px] font-medium outline-none transition-opacity hover:opacity-90 disabled:opacity-50"
                          style={{
                            background: "var(--accent)",
                            color: "var(--accent-ink)",
                          }}
                        >
                          <Check size={10.5} strokeWidth={2.2} />
                          <span>批准</span>
                        </button>
                        <button
                          type="button"
                          disabled={resolvingCardId === item.actionCardId}
                          onClick={() => void handleResolveCard(item.actionCardId!, "denied")}
                          className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[11px] font-normal text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                          style={{ background: "var(--bg-subtle)" }}
                        >
                          <X size={10.5} strokeWidth={2} />
                          <span>拒绝</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {/* Pending Wakeups (待唤醒) */}
          {pendingWakeups.length > 0 ? (
            <div className="flex flex-col gap-1 pb-1">
              <div className="flex items-center justify-between px-2 pt-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]">
                <span className="inline-flex items-center gap-1">
                  <Bell size={10.5} strokeWidth={2} />
                  <span>待唤醒</span>
                </span>
                <span className="tp-tabular">{pendingWakeups.length}</span>
              </div>
              {pendingWakeups.map((w) => {
                const subBot = botById.get(w.subscriberBotId);
                const isFiring = Boolean(firingWakeupIds[w.id]);
                const isCancelling = Boolean(cancellingWakeupIds[w.id]);
                return (
                  <div
                    key={w.id}
                    className="flex flex-col gap-1.5 rounded-[11px] px-2 py-2 transition-colors hover:bg-[var(--bg-subtle)]"
                  >
                    <div className="flex items-start gap-2">
                      <div className="mt-0.5 shrink-0">
                        <BotAvatar bot={subBot} size={22} bleed={false} />
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                            {subBot?.name || w.subscriberBotName}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] text-[var(--ink-secondary)]"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {formatWakeupTriggerLabel(w)}
                          </span>
                        </div>
                        {w.instruction ? (
                          <p className="m-0 line-clamp-2 text-[11px] leading-[1.4] text-[var(--ink-tertiary)]">
                            {w.instruction}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 pl-7">
                      <button
                        type="button"
                        disabled={isFiring || isCancelling}
                        onClick={() => void handleFireWakeup(w.id)}
                        className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-medium outline-none transition-opacity hover:opacity-90 disabled:opacity-50"
                        style={{
                          background: "var(--accent)",
                          color: "var(--accent-ink)",
                        }}
                      >
                        <Zap size={10} strokeWidth={2.2} />
                        <span>{isFiring ? "唤醒中" : "立即唤醒"}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isFiring || isCancelling}
                        onClick={() => void handleCancelWakeup(w.id)}
                        className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-normal text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                        style={{ background: "var(--bg-subtle)" }}
                      >
                        <X size={10} strokeWidth={2} />
                        <span>{isCancelling ? "取消中" : "取消"}</span>
                      </button>
                      {thread && w.cardMessageId ? (
                        <button
                          type="button"
                          onClick={() => {
                            dispatchJumpToMessage(thread.id, w.cardMessageId!);
                            onClosePopover?.();
                          }}
                          className="tp-press ml-auto inline-flex h-[22px] cursor-pointer items-center gap-0.5 rounded-[6px] border-0 px-1.5 text-[10px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                          style={{ background: "var(--bg-subtle)" }}
                        >
                          <span>前往气泡</span>
                          <ArrowUpRight size={10} strokeWidth={2} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {activeTasks.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              {activeTasks.map((task) => renderTaskCard(task, "active"))}
            </div>
          ) : pendingApprovals.length === 0 && pendingWakeups.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1 px-3 py-5 text-center">
              <span className="text-[12px] text-[var(--ink-muted)]">暂无进行中任务</span>
              {completedTasks.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setActiveTab("done")}
                  className="cursor-pointer border-0 bg-transparent p-0 text-[11px] font-medium text-[var(--ink-secondary)] underline-offset-2 hover:text-[var(--ink-primary)] hover:underline"
                >
                  查看 {completedTasks.length} 条已完成记录
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : activeTab === "routines" ? (
        scopedRoutines.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1 px-3 py-5 text-center">
            <Clock size={14} strokeWidth={1.7} className="text-[var(--ink-muted)]" />
            <span className="text-[12px] text-[var(--ink-muted)]">暂无定时任务</span>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {scopedRoutines.map(({ routine, isScoped }) => {
              const bot = botById.get(routine.botId);
              const isToggling = Boolean(togglingRoutineIds[routine.id]);
              const isRunning = Boolean(runningRoutineIds[routine.id]);

              return (
                <div
                  key={routine.id}
                  className={cn(
                    "flex items-center gap-2 rounded-[11px] px-2 py-2 transition-colors hover:bg-[var(--bg-subtle)]",
                    !routine.enabled && "opacity-65",
                  )}
                >
                  <div className="shrink-0">
                    <BotAvatar bot={bot} size={22} bleed={false} />
                  </div>

                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[12px] font-medium leading-[1.3] text-[var(--ink-primary)]">
                        {routine.name}
                      </span>
                      <span
                        className="shrink-0 rounded-full px-1.5 py-[1px] text-[9.5px] leading-tight"
                        style={{
                          background: isScoped ? "var(--bg-active)" : "var(--bg-subtle)",
                          color: isScoped ? "var(--ink-primary)" : "var(--ink-muted)",
                        }}
                      >
                        {isScoped ? "当前" : "全局"}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[10.5px] leading-none text-[var(--ink-muted)]">
                      <RoutineStatusDot status={routine.lastStatus} />
                      <span className="truncate">{routine.scheduleLabel}</span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => void handleRunRoutine(routine)}
                      title="立即运行"
                      className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                      style={{ background: "var(--bg-subtle)" }}
                    >
                      {isRunning ? (
                        <Loader2 size={10} className="animate-spin" />
                      ) : (
                        <Play size={9.5} strokeWidth={2.2} />
                      )}
                      <span>运行</span>
                    </button>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={routine.enabled}
                      aria-label={`切换定时任务 ${routine.name}`}
                      disabled={isToggling}
                      onClick={() => void handleToggleRoutine(routine)}
                      className="relative inline-flex h-[16px] w-[28px] shrink-0 cursor-pointer items-center rounded-full border-0 p-0 outline-none transition-colors disabled:opacity-50"
                      style={{
                        background: routine.enabled ? "var(--accent)" : "var(--bg-raised)",
                      }}
                    >
                      <span
                        className="block h-[12px] w-[12px] rounded-full transition-transform duration-150"
                        style={{
                          background: routine.enabled
                            ? "var(--accent-ink)"
                            : "var(--bg-elevated)",
                          transform: routine.enabled ? "translateX(14px)" : "translateX(2px)",
                          boxShadow: "0 1px 2px rgba(0,0,0,0.16)",
                        }}
                      />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : completedTasks.length === 0 ? (
        <div className="px-3 py-5 text-center text-[12px] text-[var(--ink-muted)]">
          暂无已完成任务
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          {completedTasks.map((task) => renderTaskCard(task, "done"))}
        </div>
      )}
    </div>
  );

  // Expanded header used inside Mode 1 expanded card & Mode 2 popover
  const expandedTaskHeader = (
    <button
      type="button"
      onClick={() => onTasksExpandedChange(!tasksExpanded)}
      aria-expanded={tasksExpanded}
      className={cn(
        "group flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent text-left outline-none transition-colors focus:outline-none",
        isPopover
          ? "h-[36px] rounded-[10px] px-2.5 hover:bg-[var(--bg-subtle)]"
          : "h-[40px] px-3.5",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        {counts.runningTaskCount > 0 ? (
          <span
            className="h-2 w-2 shrink-0 rounded-full animate-pulse"
            style={{ background: "var(--status-online)" }}
            aria-hidden="true"
          />
        ) : (
          <ListChecks
            size={14.5}
            strokeWidth={1.7}
            className="shrink-0 text-[var(--ink-tertiary)] group-hover:text-[var(--ink-primary)]"
          />
        )}
        <span className="truncate text-[13px] font-medium leading-none tracking-[-0.01em] text-[var(--ink-primary)]">
          任务
        </span>
        {counts.totalTaskCount > 0 ? (
          <span
            className="tp-tabular shrink-0 rounded-full px-1.5 py-[2px] text-[10.5px] font-medium leading-none"
            style={{
              background: "var(--bg-subtle)",
              color:
                counts.runningTaskCount > 0 ? "var(--ink-primary)" : "var(--ink-tertiary)",
            }}
          >
            {counts.runningTaskCount > 0
              ? `${counts.runningTaskCount}/${counts.totalTaskCount}`
              : counts.totalTaskCount}
          </span>
        ) : null}
      </span>

      <span className="flex shrink-0 items-center gap-1.5">
        {counts.pendingApprovalCount > 0 ? (
          <span
            title={`${counts.pendingApprovalCount} 项待我拍板`}
            className="tp-tabular inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full px-1 text-[10px] font-medium leading-none"
            style={{
              background: "var(--accent)",
              color: "var(--accent-ink)",
            }}
          >
            {counts.pendingApprovalCount}
          </span>
        ) : null}
        <ChevronDown
          size={13}
          strokeWidth={1.8}
          className={cn(
            "shrink-0 text-[var(--ink-muted)] transition-transform duration-200",
            tasksExpanded ? "rotate-0" : "-rotate-90",
          )}
        />
      </span>
    </button>
  );

  // Mode 2 (Popover): Unified pure-white card body with Room Header + 2×2 Grid + Tasks
  if (isPopover) {
    return (
      <div className="flex flex-col gap-1.5">
        {roomHeader ? (
          <>
            {roomHeader}
            <div
              className="h-[0.5px] w-full shrink-0"
              style={{ background: "var(--edge-hairline)" }}
            />
          </>
        ) : null}
        {toolGrid}
        <div
          className="my-0.5 h-[0.5px] w-full shrink-0"
          style={{ background: "var(--edge-hairline)" }}
        />
        <div className="flex flex-col">
          {expandedTaskHeader}
          {tasksExpanded ? (
            <div className="mt-1 flex flex-col">
              {taskTabsBar}
              {taskTabBody}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // Mode 1 (Floating on Canvas): Unified 296px Card with Group Avatar+Name + 2×2 Grid + 296px Task Card
  return (
    <div className="flex w-full flex-col gap-2.5">
      {/* Upper Widget: 296px Floating Card with Prominent Room Avatar + Name Header & 2×2 Grid */}
      <div
        className="pointer-events-auto flex w-full flex-col rounded-[16px] p-1.5"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "var(--shadow-float)",
        }}
      >
        {roomHeader ? (
          <>
            {roomHeader}
            <div
              className="mx-1.5 mb-1.5 h-[0.5px] shrink-0"
              style={{ background: "var(--edge-hairline)" }}
            />
          </>
        ) : null}
        {toolGrid}
      </div>

      {/* Lower Widget: 296px Task Pill (Collapsed) ↔ 296px 3-Tab Task Card (Expanded) */}
      {!tasksExpanded ? (
        <button
          type="button"
          onClick={() => onTasksExpandedChange(true)}
          aria-expanded={false}
          className="tp-press pointer-events-auto group flex h-[42px] w-full cursor-pointer items-center justify-between gap-2 rounded-full px-3.5 text-left outline-none transition-all duration-200 focus:outline-none"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            boxShadow: "var(--shadow-float)",
          }}
        >
          <span className="flex items-center gap-2">
            {activePillBots.length > 0 ? (
              <span className="flex shrink-0 items-center -space-x-1.5">
                {activePillBots.map((bot) => (
                  <span
                    key={bot.id}
                    className="inline-flex h-[20px] w-[20px] items-center justify-center rounded-full ring-2 ring-[var(--bg-elevated)]"
                    style={{ background: "var(--bg-subtle)" }}
                  >
                    <BotAvatar bot={bot} size={18} bleed={false} />
                  </span>
                ))}
              </span>
            ) : (
              <ListChecks
                size={14.5}
                strokeWidth={1.7}
                className="shrink-0 text-[var(--ink-tertiary)] group-hover:text-[var(--ink-primary)]"
              />
            )}

            <span className="text-[13px] font-medium leading-none tracking-[-0.01em] text-[var(--ink-primary)]">
              任务
            </span>

            {counts.totalTaskCount > 0 ? (
              <span
                className="tp-tabular shrink-0 rounded-full px-1.5 py-[2px] text-[10.5px] font-medium leading-none"
                style={{
                  background: "var(--bg-subtle)",
                  color:
                    counts.runningTaskCount > 0 ? "var(--ink-primary)" : "var(--ink-tertiary)",
                }}
              >
                {counts.runningTaskCount > 0
                  ? `${counts.runningTaskCount}/${counts.totalTaskCount}`
                  : counts.totalTaskCount}
              </span>
            ) : null}
          </span>

          <span className="flex shrink-0 items-center gap-1.5">
            {counts.pendingApprovalCount > 0 ? (
              <span
                title={`${counts.pendingApprovalCount} 项待我拍板`}
                className="tp-tabular inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full px-1 text-[10px] font-medium leading-none"
                style={{
                  background: "var(--accent)",
                  color: "var(--accent-ink)",
                }}
              >
                {counts.pendingApprovalCount}
              </span>
            ) : null}
            <ChevronDown
              size={13}
              strokeWidth={1.8}
              className="-rotate-90 shrink-0 text-[var(--ink-muted)] transition-transform duration-200 group-hover:text-[var(--ink-secondary)]"
            />
          </span>
        </button>
      ) : (
        <div
          className="pointer-events-auto w-full overflow-hidden rounded-[18px] transition-all duration-200"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            boxShadow: "var(--shadow-float)",
          }}
        >
          {expandedTaskHeader}
          {taskTabsBar}
          <div
            className="mb-1 h-[0.5px] w-full shrink-0"
            style={{ background: "var(--edge-hairline)" }}
          />
          {taskTabBody}
        </div>
      )}
    </div>
  );
}

export function RightDock({
  sidebarOpen,
  floatingVisible = true,
  popoverOpen,
  onPopoverOpenChange,
  popoverAnchorRef,
  tasksExpanded,
  onTasksExpandedChange,
  activeStageTab,
  onSelectStageTab,
  focusedBotId,
}: RightDockProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Close Mode 2 popover on outside click or Escape
  useEffect(() => {
    if (!sidebarOpen || !popoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (popoverRef.current?.contains(target)) return;
      if (popoverAnchorRef?.current?.contains(target)) return;
      onPopoverOpenChange(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onPopoverOpenChange(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [sidebarOpen, popoverOpen, popoverAnchorRef, onPopoverOpenChange]);

  const showFloating = !sidebarOpen && floatingVisible;

  return (
    <>
      {/* Mode 1: Right-Anchored Floating Stack — kept mounted and faded/slid out when sidebar opens */}
      <aside
        aria-label="右侧菜单"
        aria-hidden={!showFloating}
        className={cn(
          "app-no-drag absolute top-[62px] right-[20px] z-20 flex w-[296px] flex-col gap-2.5 transition-[opacity,transform] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
          showFloating
            ? "translate-x-0 opacity-100 pointer-events-auto"
            : "translate-x-[24px] opacity-0 pointer-events-none [&_*]:pointer-events-none",
        )}
      >
        <RightMenuBody
          tasksExpanded={tasksExpanded}
          onTasksExpandedChange={onTasksExpandedChange}
          activeStageTab={null}
          onSelectStageTab={onSelectStageTab}
          focusedBotId={focusedBotId}
          isPopover={false}
        />
      </aside>

      {/* Mode 2: Floating Popover triggered by Top-Right「菜单」Button when a sidebar is open */}
      {sidebarOpen && popoverOpen ? (
        <aside
          ref={popoverRef}
          aria-label="菜单浮层"
          className="app-no-drag pointer-events-auto absolute top-[54px] right-4 z-40 w-[304px] rounded-[18px] p-2"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-strong)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          <RightMenuBody
            tasksExpanded={tasksExpanded}
            onTasksExpandedChange={onTasksExpandedChange}
            activeStageTab={activeStageTab}
            onSelectStageTab={onSelectStageTab}
            focusedBotId={focusedBotId}
            isPopover={true}
            onClosePopover={() => onPopoverOpenChange(false)}
          />
        </aside>
      ) : null}
    </>
  );
}

export const FloatingTaskDock = RightDock;
