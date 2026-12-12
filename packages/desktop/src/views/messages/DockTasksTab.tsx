import type { ChatAttachment } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { dispatchJumpToMessage } from "../RightDock.tsx";
import { FilePreviewModal, type FilePreviewTarget } from "./FilePreviewModal.tsx";
import { ForwardMessageModal, type ForwardMessageTarget } from "./ForwardMessageModal.tsx";
import { TasksCompletedRow } from "./tasks/TasksCompletedRow.tsx";
import {
  adaptSnapshotToDrawerTasks,
  buildDrawerModel,
  matchesFocusTarget,
  type DrawerFile,
  type DrawerTask,
} from "./tasks/TasksDrawerModel.ts";
import { TasksNeedsYouSection } from "./tasks/TasksNeedsYouSection.tsx";
import { TasksRunningCard } from "./tasks/TasksRunningCard.tsx";

export interface DockTasksTabProps {
  threadId: string;
  focusedBotId?: string | null;
  focusedTaskId?: string | null;
  focusedTaskNonce?: number;
  onInsertText?: (text: string) => void;
}

type DrawerScope = "thread" | "all";

const MISSION_PULSE_STYLE = `
@keyframes tp-mission-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.42; transform: scale(0.84); }
}
.tp-mission-pulse {
  animation: tp-mission-pulse 1.8s var(--ease-out) infinite;
}
@media (prefers-reduced-motion: reduce) {
  .tp-mission-pulse { animation: none; }
}
`;

export function DockTasksTab({
  threadId,
  focusedTaskId,
  focusedTaskNonce = 0,
  onInsertText,
}: DockTasksTabProps) {
  const { snapshot, resolveActionCard, openThread, refreshSnapshot } = useAppState();

  const [scope, setScope] = useState<DrawerScope>(threadId ? "thread" : "all");
  const [expandedTasks, setExpandedTasks] = useState<Record<string, boolean>>({});
  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);
  const [resolvingCardId, setResolvingCardId] = useState<string | null>(null);
  const [stoppingTaskIds, setStoppingTaskIds] = useState<Record<string, boolean>>({});
  const [retryingTaskIds, setRetryingTaskIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [previewTarget, setPreviewTarget] = useState<FilePreviewTarget | null>(null);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);

  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingFocusTargetRef = useRef<string | null>(null);
  const pendingScrollIdRef = useRef<string | null>(null);
  const pendingCrossThreadInsertRef = useRef<{ threadId: string; text: string } | null>(null);

  const registerItemRef = useCallback((taskId: string, el: HTMLDivElement | null) => {
    if (el) {
      itemRefs.current.set(taskId, el);
    } else {
      itemRefs.current.delete(taskId);
    }
  }, []);

  // Reset scope to current thread when switching threads, and flush any pending cross-thread insert
  const prevThreadIdRef = useRef(threadId);
  useEffect(() => {
    if (prevThreadIdRef.current !== threadId) {
      prevThreadIdRef.current = threadId;
      setScope(threadId ? "thread" : "all");
    }
    const pendingInsert = pendingCrossThreadInsertRef.current;
    if (pendingInsert && pendingInsert.threadId === threadId) {
      pendingCrossThreadInsertRef.current = null;
      if (onInsertText) {
        onInsertText(pendingInsert.text);
      }
    }
  }, [threadId, onInsertText]);

  const botById = useMemo(
    () => new Map(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots],
  );
  const threadTitleById = useMemo(
    () => new Map(snapshot.threads.map((t) => [t.id, t.title])),
    [snapshot.threads],
  );

  const allTasks = useMemo(
    () =>
      adaptSnapshotToDrawerTasks({
        taskLines: snapshot.taskLines,
        messagesByThread: snapshot.messagesByThread,
        needsYou: snapshot.needsYou,
        artifacts: snapshot.artifacts,
      }),
    [snapshot.taskLines, snapshot.messagesByThread, snapshot.needsYou, snapshot.artifacts],
  );

  const model = useMemo(
    () =>
      buildDrawerModel({
        tasks: allTasks,
        scope,
        threadId,
      }),
    [allTasks, scope, threadId],
  );

  // Refs for focus effect so it keys ONLY on [focusedTaskId, focusedTaskNonce]
  const allTasksRef = useRef(allTasks);
  allTasksRef.current = allTasks;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;

  const scrollToTaskEl = useCallback((taskId: string): boolean => {
    const el = itemRefs.current.get(taskId);
    if (!el) return false;
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    return true;
  }, []);

  // Focus effect keyed ONLY on [focusedTaskId, focusedTaskNonce]
  useEffect(() => {
    const target = focusedTaskId?.trim();
    if (!target) return;

    const match = allTasksRef.current.find((t) => matchesFocusTarget(t, target));
    if (!match) {
      pendingFocusTargetRef.current = target;
      return;
    }

    pendingFocusTargetRef.current = null;
    if (scopeRef.current === "thread" && threadIdRef.current && match.threadId !== threadIdRef.current) {
      setScope("all");
    }
    setExpandedTasks((prev) => ({ ...prev, [match.id]: true }));
    setHighlightedTaskId(match.id);
    pendingScrollIdRef.current = match.id;

    window.requestAnimationFrame(() => {
      if (pendingScrollIdRef.current === match.id && scrollToTaskEl(match.id)) {
        pendingScrollIdRef.current = null;
      }
    });
  }, [focusedTaskId, focusedTaskNonce]);

  // Deferred resolution ONLY when a pending focus target or pending scroll awaits render
  useEffect(() => {
    const pendingTarget = pendingFocusTargetRef.current;
    if (pendingTarget) {
      const match = allTasks.find((t) => matchesFocusTarget(t, pendingTarget));
      if (match) {
        pendingFocusTargetRef.current = null;
        if (scope === "thread" && threadId && match.threadId !== threadId) {
          setScope("all");
        }
        setExpandedTasks((prev) => ({ ...prev, [match.id]: true }));
        setHighlightedTaskId(match.id);
        pendingScrollIdRef.current = match.id;
      }
    }

    const pendingScrollId = pendingScrollIdRef.current;
    if (pendingScrollId) {
      window.requestAnimationFrame(() => {
        if (pendingScrollIdRef.current === pendingScrollId && scrollToTaskEl(pendingScrollId)) {
          pendingScrollIdRef.current = null;
        }
      });
    }
  }, [allTasks, scope, threadId, scrollToTaskEl]);

  // Single shared 1s elapsed timer while any task is running
  const hasRunning = model.running.length > 0;
  useEffect(() => {
    if (!hasRunning) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasRunning]);

  const getApprovalKey = (task: DrawerTask): string | null => {
    if (task.needsYou?.cardId) return `card:${task.needsYou.cardId}`;
    if (task.needsYou?.taskLineId) return `taskline:${task.needsYou.taskLineId}`;
    return null;
  };

  const handleApproveCard = useCallback(
    async (task: DrawerTask) => {
      const ny = task.needsYou;
      const key = getApprovalKey(task);
      if (!key || resolvingCardId) return;
      setResolvingCardId(key);
      try {
        if (ny?.cardId) {
          await resolveActionCard(ny.cardId, "approved_once");
        } else if (ny?.taskLineId) {
          await desktopApi.approveTaskCard(ny.taskLineId);
          await refreshSnapshot();
        }
      } finally {
        setResolvingCardId(null);
      }
    },
    [resolvingCardId, resolveActionCard, refreshSnapshot],
  );

  const handleRejectCard = useCallback(
    async (task: DrawerTask) => {
      const ny = task.needsYou;
      const key = getApprovalKey(task);
      if (!key || resolvingCardId) return;
      setResolvingCardId(key);
      try {
        if (ny?.cardId) {
          await resolveActionCard(ny.cardId, "denied");
        } else if (ny?.taskLineId) {
          await desktopApi.cancelTaskCard(ny.taskLineId);
          await refreshSnapshot();
        }
      } finally {
        setResolvingCardId(null);
      }
    },
    [resolvingCardId, resolveActionCard, refreshSnapshot],
  );

  const handleResumeLoop = useCallback(
    async (targetThreadId: string) => {
      await desktopApi.controlThreadLoop(targetThreadId, "resume");
      await refreshSnapshot();
    },
    [refreshSnapshot],
  );

  const handleJumpToMessage = useCallback(
    (targetThreadId: string, msgId?: string) => {
      if (targetThreadId && targetThreadId !== threadId) {
        openThread(targetThreadId);
      }
      if (targetThreadId && msgId) {
        dispatchJumpToMessage(targetThreadId, msgId);
      }
    },
    [threadId, openThread],
  );

  const handleStopTask = useCallback(
    async (task: DrawerTask) => {
      const stopId = task.runId || task.id;
      if (stoppingTaskIds[task.id]) return;
      setStoppingTaskIds((prev) => ({ ...prev, [task.id]: true }));
      try {
        await desktopApi.stopTaskLine(stopId);
        await refreshSnapshot();
      } finally {
        setStoppingTaskIds((prev) => ({ ...prev, [task.id]: false }));
      }
    },
    [stoppingTaskIds, refreshSnapshot],
  );

  const handleSteerTask = useCallback(
    (task: DrawerTask) => {
      const bot = task.leadBotId ? botById.get(task.leadBotId) : undefined;
      const prefix = bot?.name ? `@${bot.name} ` : "";
      const needsSwitch = Boolean(task.threadId && task.threadId !== threadId);
      if (needsSwitch) {
        openThread(task.threadId);
      }
      if (onInsertText && prefix) {
        if (needsSwitch) {
          pendingCrossThreadInsertRef.current = { threadId: task.threadId, text: prefix };
        } else {
          onInsertText(prefix);
        }
      } else if (task.msgId) {
        dispatchJumpToMessage(task.threadId, task.msgId);
      }
    },
    [botById, threadId, openThread, onInsertText],
  );

  const handleContinueTask = useCallback(
    async (task: DrawerTask) => {
      if (task.status === "paused") {
        await handleResumeLoop(task.threadId);
        return;
      }
      const bot = task.leadBotId ? botById.get(task.leadBotId) : undefined;
      const text = bot?.name ? `@${bot.name} 继续` : "继续";
      const needsSwitch = Boolean(task.threadId && task.threadId !== threadId);
      if (needsSwitch) {
        openThread(task.threadId);
      }
      if (onInsertText) {
        if (needsSwitch) {
          pendingCrossThreadInsertRef.current = { threadId: task.threadId, text };
        } else {
          onInsertText(text);
        }
      } else if (task.threadId) {
        await desktopApi.sendMessage({
          threadId: task.threadId,
          text,
          replyToId: task.msgId ?? null,
          targetBotId: task.leadBotId,
        });
        await refreshSnapshot();
      }
    },
    [botById, threadId, openThread, handleResumeLoop, onInsertText, refreshSnapshot],
  );

  const handleRetryTask = useCallback(
    async (task: DrawerTask) => {
      if (!task.threadId || retryingTaskIds[task.id]) return;
      setRetryingTaskIds((prev) => ({ ...prev, [task.id]: true }));
      try {
        if (task.threadId !== threadId) {
          openThread(task.threadId);
        }
        const bot = task.leadBotId ? botById.get(task.leadBotId) : undefined;
        const mention = bot?.name ? `@${bot.name} ` : "";
        const taskTitle = task.title?.trim() || "该任务";
        const errNote = task.error?.trim() ? `（上次失败：${task.error.trim()}）` : "";
        const text = `${mention}请重试任务「${taskTitle}」${errNote}`;
        await desktopApi.sendMessage({
          threadId: task.threadId,
          text,
          replyToId: task.msgId ?? null,
          targetBotId: task.leadBotId,
        });
        await refreshSnapshot();
      } finally {
        setRetryingTaskIds((prev) => ({ ...prev, [task.id]: false }));
      }
    },
    [retryingTaskIds, threadId, openThread, botById, refreshSnapshot],
  );

  const handlePreviewFile = useCallback((file: DrawerFile, task: DrawerTask) => {
    setPreviewTarget({
      artifactId: file.artifactId,
      sourceThreadId: task.threadId,
      messageId: task.msgId,
      name: file.name,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      url: file.url,
      localPath: file.localPath || file.path,
    });
  }, []);

  const handleForwardFile = useCallback((file: DrawerFile, task: DrawerTask) => {
    if (file.artifactId) {
      setForwardTarget({
        sourceThreadId: task.threadId,
        messageId: undefined,
        artifactId: file.artifactId,
        title: file.name,
      });
      return;
    }
    const singleAttachment: ChatAttachment = {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType ?? "application/octet-stream",
      sizeBytes: file.sizeBytes ?? 0,
      kind: file.kind === "image" ? "image" : "file",
      url:
        file.url ??
        `/api/attachments/${encodeURIComponent(file.id)}/${encodeURIComponent(file.name)}`,
    };
    setForwardTarget({
      sourceThreadId: task.threadId,
      messageId: undefined,
      attachments: [singleAttachment],
      title: file.name,
    });
  }, []);

  const totalVisible =
    model.needsYou.length + model.running.length + model.completed.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <style>{MISSION_PULSE_STYLE}</style>

      {/* Top Scope Toggle Bar: 当前群 | 全部群 + all-room active badge */}
      <div
        className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-2"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div
          className="inline-flex items-center rounded-[8px] p-0.5"
          style={{ background: "var(--bg-subtle)" }}
        >
          {(
            [
              { id: "thread" as const, label: "当前群" },
              { id: "all" as const, label: "全部群" },
            ] as const
          ).map((opt) => {
            const active = scope === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setScope(opt.id)}
                className={cn(
                  "inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[11px] outline-none transition-colors",
                  active
                    ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                    : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                )}
              >
                <span>{opt.label}</span>
                {opt.id === "all" && model.counts.runningAllThreads > 0 ? (
                  <span
                    className="tp-tabular inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[9.5px] font-medium"
                    style={{
                      background: "color-mix(in srgb, var(--accent) 12%, transparent)",
                      color: "var(--accent-text)",
                    }}
                  >
                    {model.counts.runningAllThreads}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--ink-tertiary)]">
          {model.counts.running > 0 ? (
            <span className="tp-tabular inline-flex items-center gap-1 text-[var(--ink-secondary)]">
              <span
                className="tp-mission-pulse h-[6px] w-[6px] rounded-full"
                style={{ background: "var(--accent)" }}
              />
              <span>运行中 {model.counts.running}</span>
            </span>
          ) : (
            <span>空闲</span>
          )}
        </div>
      </div>

      {/* Scrollable 3-Section Mission Control Body */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {totalVisible === 0 ? (
          <div
            className="flex min-h-[120px] flex-col items-center justify-center rounded-[12px] px-4 py-6 text-center text-[11.5px] leading-[1.6]"
            style={{
              background: "var(--bg-card)",
              border: "0.5px dashed var(--edge-hairline)",
              color: "var(--ink-tertiary)",
            }}
          >
            {scope === "thread" && allTasks.length > 0
              ? "当前群暂无任务，切换到「全部群」查看其他会话任务"
              : "暂无任务记录 · 发送任务指令后在此追踪进度与产出"}
          </div>
        ) : (
          <>
            {/* Section 1: Needs You (pinned at top, hidden when count === 0) */}
            <TasksNeedsYouSection
              tasks={model.needsYou}
              botById={botById}
              resolvingCardId={resolvingCardId}
              focusedTaskId={highlightedTaskId}
              onApproveCard={(t) => void handleApproveCard(t)}
              onRejectCard={(t) => void handleRejectCard(t)}
              onResumeLoop={(tid) => void handleResumeLoop(tid)}
              onJumpToMessage={handleJumpToMessage}
              registerItemRef={registerItemRef}
            />

            {/* Section 2: Running */}
            {model.running.length > 0 ? (
              <section aria-label="进行中任务" className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                    进行中
                  </span>
                  <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
                    {model.running.length}
                  </span>
                </div>
                <div className="flex flex-col gap-2">
                  {model.running.map((task) => {
                    const isExpanded = expandedTasks[task.id] ?? true;
                    const otherThreadTitle =
                      scope === "all" && task.threadId !== threadId
                        ? threadTitleById.get(task.threadId)
                        : undefined;
                    return (
                      <TasksRunningCard
                        key={task.id}
                        task={task}
                        nowMs={nowMs}
                        botById={botById}
                        threadTitle={otherThreadTitle}
                        expanded={isExpanded}
                        isStopping={Boolean(stoppingTaskIds[task.id])}
                        isFocused={highlightedTaskId === task.id}
                        onToggleExpand={() =>
                          setExpandedTasks((prev) => ({ ...prev, [task.id]: !isExpanded }))
                        }
                        onStop={(t) => void handleStopTask(t)}
                        onSteer={handleSteerTask}
                        onContinue={(t) => void handleContinueTask(t)}
                        onJumpToMessage={handleJumpToMessage}
                        registerItemRef={registerItemRef}
                      />
                    );
                  })}
                </div>
              </section>
            ) : null}

            {/* Section 3: Completed (failed surfaced first) */}
            {model.completed.length > 0 ? (
              <section aria-label="已完成任务" className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                    已完成
                  </span>
                  <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
                    {model.completed.length}
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  {model.completed.map((task) => {
                    const isExpanded = expandedTasks[task.id] ?? false;
                    const otherThreadTitle =
                      scope === "all" && task.threadId !== threadId
                        ? threadTitleById.get(task.threadId)
                        : undefined;
                    return (
                      <TasksCompletedRow
                        key={task.id}
                        task={task}
                        expanded={isExpanded}
                        isFocused={highlightedTaskId === task.id}
                        isRetrying={Boolean(retryingTaskIds[task.id])}
                        threadTitle={otherThreadTitle}
                        onToggleExpand={() =>
                          setExpandedTasks((prev) => ({ ...prev, [task.id]: !isExpanded }))
                        }
                        onRetry={(t) => void handleRetryTask(t)}
                        onJumpToMessage={handleJumpToMessage}
                        onPreviewFile={handlePreviewFile}
                        onForwardFile={handleForwardFile}
                        registerItemRef={registerItemRef}
                      />
                    );
                  })}
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>

      <FilePreviewModal target={previewTarget} onClose={() => setPreviewTarget(null)} />
      <ForwardMessageModal
        target={forwardTarget}
        currentThreadId={threadId}
        onClose={() => setForwardTarget(null)}
      />
    </div>
  );
}
