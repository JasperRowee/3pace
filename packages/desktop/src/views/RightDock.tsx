import {
  FileText,
  Globe,
  GripVertical,
  Move,
  PanelRight,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppState } from "../state/AppStateContext.tsx";
import {
  DockApprovalsTab,
  DockFilesTab,
  DockTasksTab,
  DockTerminalTab,
  DockWebTab,
} from "./messages/DockTaskAndLive.tsx";
import {
  RoomDetailSidebar,
  type RoomDetailSection,
} from "./messages/RoomDetailSidebar.tsx";

export type RightPaneMode = "workspace" | "details";
export type UpperDockTab = "file" | "terminal" | "web";
export type LowerDockTab = "tasks" | "approvals";
export type InspectorPanelKind = UpperDockTab | "details";

interface FloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DOCKED_MIN_W = 300;
const DOCKED_MAX_W = 640;
const DOCKED_DEFAULT_W = 380;

const FLOAT_MIN_W = 300;
const FLOAT_MIN_H = 300;
const VIEWPORT_MARGIN = 12;

function clampDockedWidth(w: number): number {
  return Math.round(Math.min(DOCKED_MAX_W, Math.max(DOCKED_MIN_W, w)));
}

function clampFloatingRect(rect: FloatingRect): FloatingRect {
  if (typeof window === "undefined") return rect;
  const maxW = Math.max(FLOAT_MIN_W, Math.min(820, window.innerWidth - VIEWPORT_MARGIN * 2));
  const maxH = Math.max(FLOAT_MIN_H, window.innerHeight - VIEWPORT_MARGIN * 2);
  const width = Math.round(Math.min(maxW, Math.max(FLOAT_MIN_W, rect.width)));
  const height = Math.round(Math.min(maxH, Math.max(FLOAT_MIN_H, rect.height)));
  const maxX = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
  const maxY = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
  const x = Math.round(Math.min(maxX, Math.max(VIEWPORT_MARGIN, rect.x)));
  const y = Math.round(Math.min(maxY, Math.max(VIEWPORT_MARGIN, rect.y)));
  return { x, y, width, height };
}

function getPanelTitle(kind: InspectorPanelKind, isGroup: boolean): string {
  switch (kind) {
    case "file":
      return "File · 实时改动";
    case "terminal":
      return "Terminal · 终端";
    case "web":
      return "Web · 网页画面";
    case "details":
      return isGroup ? "群详情" : "会话详情";
  }
}

/* -------------------------------------------------------------------------- */
/* Shared Live Indicators Hook                                                */
/* -------------------------------------------------------------------------- */

function useDockIndicators(
  activePanel: InspectorPanelKind | null,
  onAutoSwitchSurface?: (next: UpperDockTab) => void,
) {
  const { snapshot, activeThreadId, activeMiniAppId } = useAppState();
  const [webPulse, setWebPulse] = useState(false);

  const prevRunningProcIdsRef = useRef<Set<string> | null>(null);
  const prevPendingDiffIdsRef = useRef<Set<string> | null>(null);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prevMiniAppIdRef = useRef<string>(activeMiniAppId);

  const thread = snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0];
  const group =
    thread?.kind === "group"
      ? snapshot.groups.find((g) => g.id === thread.targetId)
      : undefined;
  const resolvedProjectId = group?.projectId ?? thread?.projectId ?? null;

  const runningProcs = useMemo(
    () => snapshot.processes.filter((p) => p.status === "running"),
    [snapshot.processes],
  );

  const threadRunningProcs = useMemo(
    () =>
      thread
        ? runningProcs.filter((p) => !p.threadId || p.threadId === thread.id)
        : runningProcs,
    [runningProcs, thread],
  );

  const pendingDiffsForThread = useMemo(() => {
    if (!thread) return [];
    const direct = snapshot.reviewDiffs.filter(
      (d) => d.threadId === thread.id && d.status === "pending",
    );
    return direct.length > 0
      ? direct
      : snapshot.reviewDiffs.filter((d) => d.status === "pending");
  }, [snapshot.reviewDiffs, thread]);

  const pendingDiffCount = pendingDiffsForThread.length;

  // Clear web pulse when user opens Web panel
  useEffect(() => {
    if (activePanel === "web" && webPulse) {
      setWebPulse(false);
    }
  }, [activePanel, webPulse]);

  // If a live surface panel is already open, follow newly spawned process / diff / mini-app
  useEffect(() => {
    const currIds = new Set(threadRunningProcs.map((p) => p.id));
    if (prevRunningProcIdsRef.current !== null) {
      let hasNewRunning = false;
      for (const id of currIds) {
        if (!prevRunningProcIdsRef.current.has(id)) {
          hasNewRunning = true;
          break;
        }
      }
      if (hasNewRunning && activePanel && activePanel !== "details") {
        onAutoSwitchSurface?.("terminal");
      }
    }
    prevRunningProcIdsRef.current = currIds;
  }, [threadRunningProcs, activePanel, onAutoSwitchSurface]);

  useEffect(() => {
    const currDiffIds = new Set(pendingDiffsForThread.map((d) => d.id));
    if (prevPendingDiffIdsRef.current !== null) {
      let hasNewDiff = false;
      for (const id of currDiffIds) {
        if (!prevPendingDiffIdsRef.current.has(id)) {
          hasNewDiff = true;
          break;
        }
      }
      if (hasNewDiff && activePanel && activePanel !== "details") {
        onAutoSwitchSurface?.("file");
      }
    }
    prevPendingDiffIdsRef.current = currDiffIds;
  }, [pendingDiffsForThread, activePanel, onAutoSwitchSurface]);

  useEffect(() => {
    if (activeMiniAppId && activeMiniAppId !== prevMiniAppIdRef.current) {
      prevMiniAppIdRef.current = activeMiniAppId;
      if (activePanel && activePanel !== "details") {
        onAutoSwitchSurface?.("web");
      } else {
        setWebPulse(true);
        const timer = window.setTimeout(() => setWebPulse(false), 4000);
        return () => window.clearTimeout(timer);
      }
    }
    prevMiniAppIdRef.current = activeMiniAppId;
    return undefined;
  }, [activeMiniAppId, activePanel, onAutoSwitchSurface]);

  const threadMessages = thread ? snapshot.messagesByThread[thread.id] ?? [] : [];
  const lastMsg = threadMessages[threadMessages.length - 1];

  useEffect(() => {
    if (!lastMsg) return;
    if (prevLastMsgIdRef.current && prevLastMsgIdRef.current !== lastMsg.id) {
      const surface = lastMsg.actionCard?.surface;
      if (surface === "browser" || surface === "mini_app") {
        if (activePanel && activePanel !== "details") {
          onAutoSwitchSurface?.("web");
        } else {
          setWebPulse(true);
        }
      } else if (surface === "shell") {
        if (activePanel && activePanel !== "details") {
          onAutoSwitchSurface?.("terminal");
        }
      }
    }
    prevLastMsgIdRef.current = lastMsg.id;
  }, [lastMsg, activePanel, onAutoSwitchSurface]);

  return {
    snapshot,
    thread,
    group,
    resolvedProjectId,
    runningProcs,
    pendingDiffCount,
    webPulse,
    clearWebPulse: () => setWebPulse(false),
  };
}

/* -------------------------------------------------------------------------- */
/* 1. Permanent Right Task Rail (`RightDock`)                                 */
/* -------------------------------------------------------------------------- */

export interface RightDockProps {
  activePanel: InspectorPanelKind | null;
  onTogglePanel: (kind: InspectorPanelKind) => void;
  onSelectPanel?: (kind: InspectorPanelKind) => void;
  focusedBotId?: string | null;
  onClose?: () => void;
  onInsertIntoComposer?: (text: string) => void;
}

export function RightDock({
  activePanel,
  onTogglePanel,
  onSelectPanel,
  focusedBotId,
  onClose,
  onInsertIntoComposer,
}: RightDockProps) {
  const [lowerTab, setLowerTab] = useState<LowerDockTab>("tasks");

  const handleAutoSwitch = useCallback(
    (next: UpperDockTab) => {
      onSelectPanel?.(next);
    },
    [onSelectPanel],
  );

  const {
    snapshot,
    thread,
    group,
    runningProcs,
    pendingDiffCount,
    webPulse,
    clearWebPulse,
  } = useDockIndicators(activePanel, handleAutoSwitch);

  const { runningTaskCount, totalTaskCount } = useMemo(() => {
    const threadScoped = thread
      ? snapshot.taskLines.filter((t) => t.threadId === thread.id)
      : [];
    const pool = threadScoped.length > 0 ? threadScoped : snapshot.taskLines;
    const running = pool.filter(
      (t) => t.status === "running" || t.status === "waiting_user",
    ).length;
    return {
      runningTaskCount: running,
      totalTaskCount: pool.length,
    };
  }, [snapshot.taskLines, thread]);

  const pendingApprovalCount = useMemo(() => {
    const seenCards = new Set<string>();
    let count = 0;
    for (const n of snapshot.needsYou) {
      if (n.actionCardId) seenCards.add(n.actionCardId);
      count++;
    }
    if (thread) {
      const msgs = snapshot.messagesByThread[thread.id] ?? [];
      for (const m of msgs) {
        if (m.actionCard && m.actionCard.status === "pending" && !seenCards.has(m.actionCard.id)) {
          seenCards.add(m.actionCard.id);
          count++;
        }
      }
    }
    return count;
  }, [snapshot.needsYou, snapshot.messagesByThread, thread]);

  // Auto-switch to 待我拍板 when a pending approval arrives in this thread
  const hasThreadApproval = useMemo(() => {
    if (!thread) return false;
    if (snapshot.needsYou.some((n) => n.threadId === thread.id)) return true;
    const msgs = snapshot.messagesByThread[thread.id] ?? [];
    return msgs.some((m) => m.actionCard?.status === "pending");
  }, [snapshot.needsYou, snapshot.messagesByThread, thread]);

  useEffect(() => {
    if (hasThreadApproval) {
      setLowerTab("approvals");
    }
  }, [hasThreadApproval]);

  if (!thread) return null;

  const quickActions: Array<{
    id: InspectorPanelKind;
    label: string;
    icon: typeof FileText;
    dot?: boolean;
    dotTone?: "warning" | "online" | "ink";
    title: string;
  }> = [
    {
      id: "file",
      label: "File",
      icon: FileText,
      dot: pendingDiffCount > 0,
      dotTone: "warning",
      title: "展开实时文档与 Diff 面板",
    },
    {
      id: "terminal",
      label: "Terminal",
      icon: Terminal,
      dot: runningProcs.length > 0,
      dotTone: "online",
      title: "展开终端输出面板",
    },
    {
      id: "web",
      label: "Web",
      icon: Globe,
      dot: webPulse,
      dotTone: "ink",
      title: "展开网页与实时画面面板",
    },
    {
      id: "details",
      label: group ? "群详情" : "详情",
      icon: Users,
      title: group ? "展开群详情面板" : "展开会话详情面板",
    },
  ];

  return (
    <aside
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-panel)" }}
    >
      {/* TOP COMPACT ACTION BAR ONLY: File · Terminal · Web · 群详情 + Collapse */}
      <div
        className="app-drag-region flex h-[48px] shrink-0 items-center justify-between gap-1.5 px-2.5 pt-1"
        style={{ borderBottom: "1px solid var(--edge-hairline)" }}
      >
        <div className="app-no-drag flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {quickActions.map((item) => {
            const Icon = item.icon;
            const isActive = activePanel === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.title}
                onClick={() => {
                  if (item.id === "web") clearWebPulse();
                  onTogglePanel(item.id);
                }}
                className="tp-press inline-flex h-[27px] shrink-0 items-center gap-1 rounded-[7px] px-2 transition-colors"
                style={{
                  fontSize: 11.5,
                  fontWeight: isActive ? 580 : 480,
                  background: isActive ? "var(--ink-primary)" : "var(--bg-elevated)",
                  color: isActive ? "var(--bg-canvas)" : "var(--ink-secondary)",
                  border: isActive
                    ? "1px solid var(--ink-primary)"
                    : "1px solid var(--edge-hairline)",
                  boxShadow: isActive ? "var(--shadow-xs)" : "none",
                }}
              >
                <Icon size={12} strokeWidth={1.85} className="shrink-0" />
                <span>{item.label}</span>
                {item.dot ? (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      background: isActive
                        ? "var(--bg-canvas)"
                        : item.dotTone === "online"
                          ? "var(--status-online)"
                          : item.dotTone === "warning"
                            ? "var(--status-warning)"
                            : "var(--ink-primary)",
                    }}
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        {onClose ? (
          <button
            type="button"
            aria-label="收起右侧任务栏"
            title="收起右侧任务栏"
            onClick={onClose}
            className="app-no-drag tp-icon-btn tp-icon-btn-sm shrink-0"
          >
            <X size={14.5} strokeWidth={1.8} />
          </button>
        ) : null}
      </div>

      {/* MAIN BODY (~90%+ height): Dedicated entirely to 任务列表 & 待我拍板 */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div
          className="flex h-[38px] shrink-0 items-center justify-between px-3"
          style={{ borderBottom: "1px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setLowerTab("tasks")}
              className={`tp-tab flex items-center gap-1.5${lowerTab === "tasks" ? " tp-is-active" : ""}`}
              style={{ height: 37, fontSize: 12.5 }}
            >
              <span>任务列表</span>
              {totalTaskCount > 0 ? (
                <span
                  className="tp-tabular inline-flex items-center gap-1 rounded-full px-1.5 py-0"
                  style={{
                    fontSize: 10.5,
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: runningTaskCount > 0 ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  }}
                >
                  {runningTaskCount > 0 ? (
                    <span
                      className="h-1.5 w-1.5 rounded-full animate-pulse"
                      style={{ background: "var(--status-online)" }}
                    />
                  ) : null}
                  <span>
                    {runningTaskCount > 0 ? `${runningTaskCount}/${totalTaskCount}` : totalTaskCount}
                  </span>
                </span>
              ) : null}
            </button>

            <button
              type="button"
              onClick={() => setLowerTab("approvals")}
              className={`tp-tab flex items-center gap-1.5${lowerTab === "approvals" ? " tp-is-active" : ""}`}
              style={{ height: 37, fontSize: 12.5 }}
            >
              <span>待我拍板</span>
              {pendingApprovalCount > 0 ? (
                <span
                  className="tp-tabular rounded-full px-1.5 py-0"
                  style={{
                    fontSize: 10.5,
                    background: "var(--ink-primary)",
                    color: "var(--bg-canvas)",
                  }}
                >
                  {pendingApprovalCount}
                </span>
              ) : null}
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {lowerTab === "tasks" ? (
            <DockTasksTab threadId={thread.id} focusedBotId={focusedBotId} />
          ) : null}
          {lowerTab === "approvals" ? (
            <DockApprovalsTab threadId={thread.id} onInsertIntoComposer={onInsertIntoComposer} />
          ) : null}
        </div>
      </div>
    </aside>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Slide-Out & Movable/Floating Inspector Panel (`RightInspectorPanel`)    */
/* -------------------------------------------------------------------------- */

export interface RightInspectorPanelProps {
  activePanel: InspectorPanelKind;
  onSelectPanel: (next: InspectorPanelKind) => void;
  onClose: () => void;
  detailSection: RoomDetailSection;
  onDetailSectionChange: (next: RoomDetailSection) => void;
  focusedDocId?: string | null;
  focusedReviewId?: string | null;
  onSelectFileFocus?: (next: { docId?: string | null; reviewId?: string | null }) => void;
  onMentionBot?: (botName: string) => void;
  onInsertIntoComposer?: (text: string) => void;
  railWidth?: number;
}

export function RightInspectorPanel({
  activePanel,
  onSelectPanel,
  onClose,
  detailSection,
  onDetailSectionChange,
  focusedDocId,
  focusedReviewId,
  onSelectFileFocus,
  onMentionBot,
  onInsertIntoComposer,
  railWidth = 360,
}: RightInspectorPanelProps) {
  const {
    thread,
    group,
    resolvedProjectId,
    runningProcs,
    pendingDiffCount,
    webPulse,
    clearWebPulse,
  } = useDockIndicators(activePanel);

  const [dockedWidth, setDockedWidth] = useState<number>(() => {
    if (typeof window === "undefined") return DOCKED_DEFAULT_W;
    const saved = Number(window.localStorage.getItem("3pace-inspector-width"));
    return Number.isFinite(saved) ? clampDockedWidth(saved) : DOCKED_DEFAULT_W;
  });

  const [isFloating, setIsFloating] = useState(false);
  const [floatRect, setFloatRect] = useState<FloatingRect>(() => {
    if (typeof window === "undefined") {
      return { x: 240, y: 60, width: DOCKED_DEFAULT_W, height: 620 };
    }
    const w = Math.max(DOCKED_DEFAULT_W, 420);
    const h = Math.min(680, Math.max(440, window.innerHeight - 96));
    return clampFloatingRect({
      x: window.innerWidth - railWidth - w - 20,
      y: 56,
      width: w,
      height: h,
    });
  });

  const [isInteracting, setIsInteracting] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Re-clamp floating panel whenever window resizes
  useEffect(() => {
    if (!isFloating) return;
    const onResize = () => {
      setFloatRect((prev) => clampFloatingRect(prev));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [isFloating]);

  const persistDockedWidth = useCallback((w: number) => {
    const clamped = clampDockedWidth(w);
    setDockedWidth(clamped);
    try {
      window.localStorage.setItem("3pace-inspector-width", String(clamped));
    } catch {
      // ignore
    }
  }, []);

  const toggleFloatingMode = useCallback(() => {
    if (isFloating) {
      setIsFloating(false);
      return;
    }
    const domRect = panelRef.current?.getBoundingClientRect();
    if (domRect && typeof window !== "undefined") {
      const targetW = Math.max(DOCKED_DEFAULT_W, Math.round(domRect.width));
      const targetH = Math.min(
        Math.max(460, window.innerHeight - 88),
        Math.round(domRect.height - 32),
      );
      setFloatRect(
        clampFloatingRect({
          x: Math.round(domRect.left) - 16,
          y: Math.max(52, Math.round(domRect.top) + 16),
          width: targetW,
          height: targetH,
        }),
      );
    }
    setIsFloating(true);
  }, [isFloating]);

  // Left-edge drag resize when docked (300px ~ 640px)
  const handleDockedResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = dockedWidth;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    setIsInteracting(true);

    const onMove = (ev: PointerEvent) => {
      const delta = startX - ev.clientX;
      persistDockedWidth(startW + delta);
    };
    const onUp = () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setIsInteracting(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Drag header: moves floating window, OR detaches immediately from docked state when dragged > 6px
  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input, a, [data-no-drag]")) return;

    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const domRect = panelRef.current?.getBoundingClientRect();

    let detached = isFloating;
    let originRect: FloatingRect = detached
      ? floatRect
      : clampFloatingRect({
          x: domRect ? Math.round(domRect.left) : Math.max(16, window.innerWidth - railWidth - dockedWidth - 16),
          y: domRect ? Math.max(16, Math.round(domRect.top) + 8) : 56,
          width: domRect ? Math.max(FLOAT_MIN_W, Math.round(domRect.width)) : dockedWidth,
          height: domRect
            ? Math.min(Math.max(440, window.innerHeight - 96), Math.round(domRect.height - 24))
            : Math.min(680, window.innerHeight - 96),
        });

    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;

      if (!detached) {
        if (Math.hypot(dx, dy) < 6) return;
        detached = true;
        setIsFloating(true);
        setIsInteracting(true);
        document.body.style.cursor = "grabbing";
        document.body.style.userSelect = "none";
      } else {
        setIsInteracting(true);
        document.body.style.cursor = "grabbing";
        document.body.style.userSelect = "none";
      }

      setFloatRect(
        clampFloatingRect({
          ...originRect,
          x: originRect.x + dx,
          y: originRect.y + dy,
        }),
      );
    };

    const onUp = () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setIsInteracting(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Bottom-right corner resize handle when floating
  const handleFloatingResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = floatRect;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "nwse-resize";
    document.body.style.userSelect = "none";
    setIsInteracting(true);

    const onMove = (ev: PointerEvent) => {
      const nextW = startRect.width + (ev.clientX - startX);
      const nextH = startRect.height + (ev.clientY - startY);
      const maxW = Math.max(FLOAT_MIN_W, window.innerWidth - startRect.x - VIEWPORT_MARGIN);
      const maxH = Math.max(FLOAT_MIN_H, window.innerHeight - startRect.y - VIEWPORT_MARGIN);
      setFloatRect({
        ...startRect,
        width: Math.round(Math.min(maxW, Math.max(FLOAT_MIN_W, nextW))),
        height: Math.round(Math.min(maxH, Math.max(FLOAT_MIN_H, nextH))),
      });
    };

    const onUp = () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setIsInteracting(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  if (!thread) return null;

  const switcherItems: Array<{
    id: InspectorPanelKind;
    label: string;
    dot?: boolean;
    dotTone?: "warning" | "online" | "ink";
  }> = [
    { id: "file", label: "File", dot: pendingDiffCount > 0, dotTone: "warning" },
    { id: "terminal", label: "Terminal", dot: runningProcs.length > 0, dotTone: "online" },
    { id: "web", label: "Web", dot: webPulse, dotTone: "ink" },
    { id: "details", label: group ? "群详情" : "详情" },
  ];

  const panelTitle = getPanelTitle(activePanel, Boolean(group));

  return (
    <section
      ref={panelRef}
      aria-label={panelTitle}
      className={
        isFloating
          ? "fixed z-[70] flex flex-col overflow-hidden rounded-[14px]"
          : "relative flex h-full shrink-0 flex-col overflow-hidden"
      }
      style={
        isFloating
          ? {
              left: floatRect.x,
              top: floatRect.y,
              width: floatRect.width,
              height: floatRect.height,
              background: "var(--bg-canvas)",
              border: "1px solid var(--edge-strong)",
              boxShadow:
                "0 20px 52px -12px rgba(13, 13, 13, 0.2), 0 4px 14px rgba(13, 13, 13, 0.06)",
            }
          : {
              width: dockedWidth,
              background: "var(--bg-canvas)",
              borderLeft: "1px solid var(--edge-hairline)",
            }
      }
    >
      {/* Left-edge resize handle when docked */}
      {!isFloating ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整面板宽度"
          onPointerDown={handleDockedResizeDown}
          className="group absolute inset-y-0 left-0 z-20 w-[7px] cursor-col-resize"
        >
          <div
            className="h-full w-[2px] opacity-0 transition-opacity group-hover:opacity-100"
            style={{ background: "var(--edge-strong)" }}
          />
        </div>
      ) : null}

      {/* Movable Panel Header: Drag anywhere on header to detach / move */}
      <div
        onPointerDown={handleHeaderPointerDown}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          toggleFloatingMode();
        }}
        className="app-no-drag flex h-[48px] shrink-0 cursor-grab select-none items-center justify-between gap-2 px-3 pt-1 active:cursor-grabbing"
        style={{
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--edge-hairline)",
        }}
        title={isFloating ? "拖动移动浮窗，双击贴靠侧栏" : "拖动标题栏可转为可移动浮窗"}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <GripVertical
            size={13}
            strokeWidth={1.8}
            className="shrink-0"
            style={{ color: "var(--ink-muted)" }}
          />
          <span
            className="truncate"
            style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}
          >
            {panelTitle}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1" data-no-drag="true">
          <button
            type="button"
            onClick={toggleFloatingMode}
            className="tp-press inline-flex h-[25px] items-center gap-1 rounded-[7px] px-2 transition-colors"
            style={{
              fontSize: 11,
              fontWeight: 520,
              background: "var(--bg-elevated)",
              color: "var(--ink-secondary)",
              border: "1px solid var(--edge-hairline)",
            }}
            title={isFloating ? "贴靠到右侧任务栏旁" : "脱离为可自由拖动和缩放的浮窗"}
          >
            {isFloating ? (
              <>
                <PanelRight size={11.5} strokeWidth={1.85} />
                <span>贴靠侧栏</span>
              </>
            ) : (
              <>
                <Move size={11.5} strokeWidth={1.85} />
                <span>浮窗拖动</span>
              </>
            )}
          </button>

          <button
            type="button"
            aria-label="关闭面板"
            title="关闭面板"
            onClick={onClose}
            className="tp-icon-btn tp-icon-btn-sm"
          >
            <X size={14.5} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {/* Quick Switcher Pills Strip (synced with RightDock top bar) */}
      <div
        className="flex h-[34px] shrink-0 items-center gap-1 px-3"
        style={{
          background: "var(--bg-canvas)",
          borderBottom: "1px solid var(--edge-hairline)",
        }}
      >
        {switcherItems.map((item) => {
          const active = activePanel === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id === "web") clearWebPulse();
                onSelectPanel(item.id);
              }}
              className="tp-press inline-flex h-[22px] items-center gap-1 rounded-full px-2.5 transition-colors"
              style={{
                fontSize: 11,
                fontWeight: active ? 600 : 450,
                background: active ? "var(--bg-raised)" : "transparent",
                color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
              }}
            >
              <span>{item.label}</span>
              {item.dot ? (
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    background:
                      item.dotTone === "online"
                        ? "var(--status-online)"
                        : item.dotTone === "warning"
                          ? "var(--status-warning)"
                          : "var(--ink-primary)",
                  }}
                />
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Panel Body */}
      <div
        className={`flex min-h-0 flex-1 flex-col overflow-hidden${isInteracting ? " pointer-events-none select-none" : ""}`}
      >
        {activePanel === "details" ? (
          <RoomDetailSidebar
            section={detailSection}
            onSectionChange={onDetailSectionChange}
            onBackToWorkspace={onClose}
            onClose={onClose}
            onPreviewDocInWorkspace={(docId) => {
              onSelectFileFocus?.({ docId, reviewId: null });
              onSelectPanel("file");
            }}
            onMentionBot={onMentionBot}
            onInsertIntoComposer={onInsertIntoComposer}
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {activePanel === "file" ? (
              <DockFilesTab
                threadId={thread.id}
                groupId={group?.id}
                projectId={resolvedProjectId}
                focusedDocId={focusedDocId}
                focusedReviewId={focusedReviewId}
                onSelectFocus={onSelectFileFocus}
              />
            ) : null}
            {activePanel === "terminal" ? <DockTerminalTab threadId={thread.id} /> : null}
            {activePanel === "web" ? <DockWebTab /> : null}
          </div>
        )}
      </div>

      {/* Bottom-Right Resize Grip (Floating Mode only) */}
      {isFloating ? (
        <div
          role="separator"
          aria-label="调整浮窗大小"
          onPointerDown={handleFloatingResizeDown}
          className="absolute right-0 bottom-0 z-20 flex h-5 w-5 cursor-nwse-resize items-end justify-end p-1"
          title="拖动调整浮窗大小"
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            style={{ color: "var(--ink-muted)" }}
          >
            <path
              d="M9 1L1 9M9 5L5 9"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
          </svg>
        </div>
      ) : null}
    </section>
  );
}
