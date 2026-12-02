import { Button } from "@3pace/ui";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  LayoutGrid,
  Monitor,
  Terminal,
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

export type UpperDockTab = "file" | "terminal" | "web";
export type WorkspaceToolKind = "terminal" | "browser" | "miniapp" | "screen";
export type LowerDockTab = "tasks" | "approvals";

/* -------------------------------------------------------------------------- */
/* Shared Live Indicators Hook                                                */
/* -------------------------------------------------------------------------- */

function useDockIndicators(
  activeTool: WorkspaceToolKind | null,
  onAutoSwitchTool?: (next: WorkspaceToolKind) => void,
) {
  const { snapshot, activeThreadId, activeMiniAppId } = useAppState();
  const [browserPulse, setBrowserPulse] = useState(false);
  const [miniAppPulse, setMiniAppPulse] = useState(false);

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

  useEffect(() => {
    if (activeTool === "browser" && browserPulse) {
      setBrowserPulse(false);
    }
  }, [activeTool, browserPulse]);

  useEffect(() => {
    if (activeTool === "miniapp" && miniAppPulse) {
      setMiniAppPulse(false);
    }
  }, [activeTool, miniAppPulse]);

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
      if (hasNewRunning && activeTool) {
        onAutoSwitchTool?.("terminal");
      }
    }
    prevRunningProcIdsRef.current = currIds;
  }, [threadRunningProcs, activeTool, onAutoSwitchTool]);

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
      if (hasNewDiff && activeTool) {
        onAutoSwitchTool?.("screen");
      }
    }
    prevPendingDiffIdsRef.current = currDiffIds;
  }, [pendingDiffsForThread, activeTool, onAutoSwitchTool]);

  useEffect(() => {
    if (activeMiniAppId && activeMiniAppId !== prevMiniAppIdRef.current) {
      prevMiniAppIdRef.current = activeMiniAppId;
      if (activeTool) {
        onAutoSwitchTool?.("miniapp");
      } else {
        setMiniAppPulse(true);
        const timer = window.setTimeout(() => setMiniAppPulse(false), 4000);
        return () => window.clearTimeout(timer);
      }
    }
    prevMiniAppIdRef.current = activeMiniAppId;
    return undefined;
  }, [activeMiniAppId, activeTool, onAutoSwitchTool]);

  const threadMessages = thread ? snapshot.messagesByThread[thread.id] ?? [] : [];
  const lastMsg = threadMessages[threadMessages.length - 1];

  useEffect(() => {
    if (!lastMsg) return;
    if (prevLastMsgIdRef.current && prevLastMsgIdRef.current !== lastMsg.id) {
      const surface = lastMsg.actionCard?.surface;
      if (surface === "browser") {
        if (activeTool) {
          onAutoSwitchTool?.("browser");
        } else {
          setBrowserPulse(true);
        }
      } else if (surface === "mini_app") {
        if (activeTool) {
          onAutoSwitchTool?.("miniapp");
        } else {
          setMiniAppPulse(true);
        }
      } else if (surface === "shell") {
        if (activeTool) {
          onAutoSwitchTool?.("terminal");
        }
      }
    }
    prevLastMsgIdRef.current = lastMsg.id;
  }, [lastMsg, activeTool, onAutoSwitchTool]);

  return {
    snapshot,
    thread,
    group,
    resolvedProjectId,
    runningProcs,
    pendingDiffCount,
    browserPulse,
    miniAppPulse,
    clearBrowserPulse: () => setBrowserPulse(false),
    clearMiniAppPulse: () => setMiniAppPulse(false),
  };
}

/* -------------------------------------------------------------------------- */
/* Inline MiniApp Preview (Bot-Readable Workspace Tool)                       */
/* -------------------------------------------------------------------------- */

function InlineMiniAppPreview() {
  const { snapshot, activeMiniAppId, openMiniApp } = useAppState();
  const [selectedId, setSelectedId] = useState<string>(activeMiniAppId || "");
  const isElectron = Boolean(typeof window !== "undefined" && window.threePace?.isElectron);

  useEffect(() => {
    if (activeMiniAppId) {
      setSelectedId(activeMiniAppId);
    }
  }, [activeMiniAppId]);

  const chosen =
    snapshot.miniApps.find((m) => m.id === selectedId) ??
    snapshot.miniApps.find((m) => m.id === activeMiniAppId) ??
    snapshot.miniApps[0];

  const openExternal = (target: string) => {
    if (window.threePace?.openExternal) {
      void window.threePace.openExternal(target);
    } else {
      window.open(target, "_blank", "noopener,noreferrer");
    }
  };

  if (snapshot.miniApps.length === 0) {
    return (
      <div
        className="flex h-full min-h-[120px] items-center justify-center rounded-[10px] px-3 text-center text-[12px]"
        style={{ background: "var(--bg-elevated)", color: "var(--ink-tertiary)" }}
      >
        暂无已挂载的小程序
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {snapshot.miniApps.map((app) => {
            const active = app.id === chosen?.id;
            return (
              <button
                key={app.id}
                type="button"
                onClick={() => setSelectedId(app.id)}
                className={`tp-chip${active ? " tp-is-active" : ""}`}
                style={{ height: 22, fontSize: 11, padding: "0 8px" }}
              >
                {app.name}
              </button>
            );
          })}
        </div>
        {chosen ? (
          <Button size="xs" variant="ghost" onClick={() => openMiniApp(chosen.id)}>
            全屏 <ExternalLink size={11} />
          </Button>
        ) : null}
      </div>

      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px] p-2"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
      >
        {chosen?.kind === "url" && chosen.url ? (
          isElectron ? (
            <webview
              key={chosen.id}
              src={chosen.url}
              partition={`persist:3pace-app-${chosen.id}`}
              allowpopups={true}
              className="min-h-[160px] w-full flex-1 rounded-[7px] bg-white"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            />
          ) : (
            <div className="flex flex-col gap-1.5 p-1.5">
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{chosen.name}</div>
              <div className="font-mono-code truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                {chosen.url}
              </div>
              {chosen.description ? (
                <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>{chosen.description}</div>
              ) : null}
              <div className="pt-1">
                <Button size="xs" variant="secondary" onClick={() => openExternal(chosen.url!)}>
                  <ExternalLink size={11} /> 外部打开
                </Button>
              </div>
            </div>
          )
        ) : chosen?.kind === "html" ? (
          <iframe
            title={chosen.name}
            sandbox="allow-scripts allow-forms"
            srcDoc={chosen.htmlContent ?? ""}
            className="min-h-[160px] w-full flex-1 rounded-[7px] bg-white"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          />
        ) : (
          <div className="p-2 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
            暂无可展示的小程序画面
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Permanent Right Rail (`RightDock`)                                         */
/* -------------------------------------------------------------------------- */

export interface RightDockProps {
  activeTool: WorkspaceToolKind | null;
  onToggleTool: (tool: WorkspaceToolKind) => void;
  onSelectTool?: (tool: WorkspaceToolKind | null) => void;
  focusedDocId?: string | null;
  focusedReviewId?: string | null;
  onSelectFileFocus?: (next: { docId?: string | null; reviewId?: string | null }) => void;
  focusedBotId?: string | null;
  onClose?: () => void;
  onInsertIntoComposer?: (text: string) => void;
}

const TOOL_PREVIEW_LABELS: Record<WorkspaceToolKind, string> = {
  terminal: "终端 · 实时输出",
  browser: "浏览器 · 实时页面",
  miniapp: "小程序 · 实时视图",
  screen: "屏幕 · 工作区实时视图",
};

export function RightDock({
  activeTool,
  onToggleTool,
  onSelectTool,
  focusedDocId,
  focusedReviewId,
  onSelectFileFocus,
  focusedBotId,
  onClose,
  onInsertIntoComposer,
}: RightDockProps) {
  const [lowerTab, setLowerTab] = useState<LowerDockTab>("tasks");
  const [tasksCollapsed, setTasksCollapsed] = useState(false);

  const handleAutoSwitch = useCallback(
    (next: WorkspaceToolKind) => {
      onSelectTool?.(next);
    },
    [onSelectTool],
  );

  const {
    snapshot,
    thread,
    group,
    resolvedProjectId,
    runningProcs,
    pendingDiffCount,
    browserPulse,
    miniAppPulse,
    clearBrowserPulse,
    clearMiniAppPulse,
  } = useDockIndicators(activeTool, handleAutoSwitch);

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

  const workspaceTools: Array<{
    id: WorkspaceToolKind;
    label: string;
    icon: typeof Terminal;
    dot?: boolean;
    dotTone?: "warning" | "online" | "ink";
    title: string;
  }> = [
    {
      id: "terminal",
      label: "终端",
      icon: Terminal,
      dot: runningProcs.length > 0,
      dotTone: "online",
      title: "展开或收起终端实时预览",
    },
    {
      id: "browser",
      label: "浏览器",
      icon: Globe,
      dot: browserPulse,
      dotTone: "ink",
      title: "展开或收起浏览器实时预览",
    },
    {
      id: "miniapp",
      label: "小程序",
      icon: LayoutGrid,
      dot: miniAppPulse,
      dotTone: "ink",
      title: "展开或收起小程序实时预览",
    },
    {
      id: "screen",
      label: "屏幕",
      icon: Monitor,
      dot: pendingDiffCount > 0,
      dotTone: "warning",
      title: "展开或收起屏幕与工作区预览",
    },
  ];

  const upperSectionClass = activeTool
    ? tasksCollapsed
      ? "flex min-h-0 flex-1 flex-col overflow-hidden"
      : "flex min-h-0 flex-[1.15] flex-col overflow-hidden"
    : "flex shrink-0 flex-col";

  const lowerSectionClass = tasksCollapsed
    ? "flex shrink-0 flex-col border-t border-[#EFEFEF]"
    : "flex min-h-0 flex-1 flex-col border-t border-[#EFEFEF]";

  return (
    <aside
      className="flex h-full w-full flex-col overflow-hidden bg-white"
      style={{ background: "#FFFFFF", borderLeft: "0.5px solid #EFEFEF" }}
    >
      {/* TOP WORKSPACE SECTION (4 Bot-Readable Tools + Inline Live Preview) */}
      <div className={upperSectionClass}>
        <div className="app-drag-region flex shrink-0 items-center justify-between px-3.5 py-2.5">
          <div className="flex items-center gap-1.5">
            <span className="text-[12px] font-medium text-[#6B7280]">工作区</span>
            <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[10.5px] leading-none text-[#86909C]">
              Bot 可读
            </span>
          </div>

          {onClose ? (
            <button
              type="button"
              aria-label="收起右侧工作区"
              title="收起右侧工作区"
              onClick={onClose}
              className="app-no-drag inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[#6B7280] outline-none transition-colors hover:bg-[#ECEEF2] hover:text-[#111315] focus:outline-none"
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          ) : null}
        </div>

        {/* Crisp 2×2 Grid of ONLY 4 Bot-Readable Tools */}
        <div className="app-no-drag grid shrink-0 grid-cols-2 gap-1.5 px-3 pb-2.5">
          {workspaceTools.map((item) => {
            const Icon = item.icon;
            const isActive = activeTool === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.title}
                onClick={() => {
                  if (item.id === "browser") clearBrowserPulse();
                  if (item.id === "miniapp") clearMiniAppPulse();
                  onToggleTool(item.id);
                }}
                className={`tp-press flex h-[34px] min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-[9px] border-0 px-2.5 text-[12px] font-medium outline-none transition-colors focus:outline-none ${
                  isActive
                    ? "bg-[#111315] text-white"
                    : "bg-[#F6F7F9] text-[#374151] hover:bg-[#ECEEF2] hover:text-[#111315]"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon
                    size={13.5}
                    strokeWidth={1.75}
                    className={`shrink-0 ${isActive ? "text-white/90" : "text-[#6B7280]"}`}
                  />
                  <span className="truncate leading-none">{item.label}</span>
                </span>

                {item.dot ? (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      background: isActive
                        ? "#FFFFFF"
                        : item.dotTone === "online"
                          ? "var(--status-online)"
                          : item.dotTone === "warning"
                            ? "var(--status-warning)"
                            : "#111315",
                    }}
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Inline Live Preview for the Active Tool */}
        {activeTool ? (
          <div className="flex min-h-0 flex-1 flex-col border-t border-[#EFEFEF]">
            <div className="flex h-[30px] shrink-0 items-center justify-between px-3.5">
              <span className="truncate text-[11.5px] font-medium text-[#6B7280]">
                {TOOL_PREVIEW_LABELS[activeTool]}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (onSelectTool) {
                    onSelectTool(null);
                  } else {
                    onToggleTool(activeTool);
                  }
                }}
                className="inline-flex h-[22px] cursor-pointer items-center rounded-[6px] border-0 bg-transparent px-1.5 text-[11px] font-medium text-[#6B7280] outline-none transition-colors hover:bg-[#ECEEF2] hover:text-[#111315] focus:outline-none"
              >
                收起
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
              {activeTool === "terminal" ? <DockTerminalTab threadId={thread.id} /> : null}
              {activeTool === "browser" ? <DockWebTab /> : null}
              {activeTool === "miniapp" ? <InlineMiniAppPreview /> : null}
              {activeTool === "screen" ? (
                <DockFilesTab
                  threadId={thread.id}
                  groupId={group?.id}
                  projectId={resolvedProjectId}
                  focusedDocId={focusedDocId}
                  focusedReviewId={focusedReviewId}
                  onSelectFocus={onSelectFileFocus}
                />
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* BOTTOM TASK SECTION (任务列表 / 待我拍板 — Upward Collapsible) */}
      <div className={lowerSectionClass}>
        <div
          className={`flex h-[38px] shrink-0 items-center justify-between px-3.5${
            tasksCollapsed ? "" : " border-b border-[#EFEFEF]"
          }`}
        >
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => {
                setLowerTab("tasks");
                if (tasksCollapsed) setTasksCollapsed(false);
              }}
              className={`tp-tab flex items-center gap-1.5${
                !tasksCollapsed && lowerTab === "tasks" ? " tp-is-active" : ""
              }`}
              style={{ height: 37, fontSize: 12.5 }}
            >
              <span>任务列表</span>
              {totalTaskCount > 0 ? (
                <span
                  className="tp-tabular inline-flex items-center gap-1 rounded-full bg-[#F2F3F5] px-1.5 py-0 text-[10.5px]"
                  style={{
                    color: runningTaskCount > 0 ? "#111315" : "#86909C",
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
              onClick={() => {
                setLowerTab("approvals");
                if (tasksCollapsed) setTasksCollapsed(false);
              }}
              className={`tp-tab flex items-center gap-1.5${
                !tasksCollapsed && lowerTab === "approvals" ? " tp-is-active" : ""
              }`}
              style={{ height: 37, fontSize: 12.5 }}
            >
              <span>待我拍板</span>
              {pendingApprovalCount > 0 ? (
                <span className="tp-tabular rounded-full bg-[#111315] px-1.5 py-0 text-[10.5px] text-white">
                  {pendingApprovalCount}
                </span>
              ) : null}
            </button>
          </div>

          <button
            type="button"
            aria-label={tasksCollapsed ? "展开任务栏" : "折叠任务栏"}
            title={tasksCollapsed ? "展开任务栏" : "折叠任务栏"}
            onClick={() => setTasksCollapsed((prev) => !prev)}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[#6B7280] outline-none transition-colors hover:bg-[#ECEEF2] hover:text-[#111315] focus:outline-none"
          >
            {tasksCollapsed ? (
              <ChevronDown size={14} strokeWidth={1.75} />
            ) : (
              <ChevronUp size={14} strokeWidth={1.75} />
            )}
          </button>
        </div>

        {!tasksCollapsed ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            {lowerTab === "tasks" ? (
              <DockTasksTab threadId={thread.id} focusedBotId={focusedBotId} />
            ) : null}
            {lowerTab === "approvals" ? (
              <DockApprovalsTab threadId={thread.id} onInsertIntoComposer={onInsertIntoComposer} />
            ) : null}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
