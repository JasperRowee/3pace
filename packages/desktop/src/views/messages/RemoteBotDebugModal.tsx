import type { Bot, RemoteBotRuntimeSnapshot } from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  Check,
  Clock,
  CornerDownLeft,
  Cpu,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  Square,
  Terminal,
  Trash2,
  WifiOff,
  Wrench,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  desktopApi,
  type RemoteDebugLogsResponse,
  type RemoteDebugProcessItem,
} from "../../lib/api.ts";

export interface RemoteBotDebugModalProps {
  bot: Bot | null | undefined;
  open: boolean;
  onClose: () => void;
}

type DebugTab = "terminal" | "processes" | "logs";

interface ExecTranscriptEntry {
  id: string;
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs?: number;
  pendingApproval?: boolean;
  error?: string;
  ts: number;
}

function formatElapsed(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return "0s";
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function formatTime(ts?: number | null): string {
  if (!ts || !Number.isFinite(ts)) return "--:--:--";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

export function RemoteBotDebugModal({ bot, open, onClose }: RemoteBotDebugModalProps) {
  const [activeTab, setActiveTab] = useState<DebugTab>("terminal");

  // Tab 1: Runtime terminal + interactive command execution
  const [runtime, setRuntime] = useState<RemoteBotRuntimeSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [paused, setPaused] = useState(false);
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [commandDraft, setCommandDraft] = useState("");
  const [execRunning, setExecRunning] = useState(false);
  const [execEntries, setExecEntries] = useState<ExecTranscriptEntry[]>([]);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState<number>(-1);

  // Tab 2: Processes
  const [processes, setProcesses] = useState<RemoteDebugProcessItem[]>([]);
  const [processesLoading, setProcessesLoading] = useState(false);
  const [processesError, setProcessesError] = useState<string | null>(null);
  const [killingPid, setKillingPid] = useState<number | null>(null);

  // Tab 3: Server status & logs
  const [logsData, setLogsData] = useState<RemoteDebugLogsResponse | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);

  // Header actions & banners
  const [stopping, setStopping] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [pendingApprovalMsg, setPendingApprovalMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const terminalRef = useRef<HTMLDivElement | null>(null);
  const cmdInputRef = useRef<HTMLInputElement | null>(null);
  const inFlightRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((kind: "success" | "error", text: string) => {
    setNotice({ kind, text });
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 3500);
  }, []);

  const showPendingApprovalBanner = useCallback((detail?: string) => {
    setPendingApprovalMsg(
      detail || "已向对方发送审批请求，请等待对方在手机/本机确认…",
    );
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const fetchSnapshot = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!bot?.id || inFlightRef.current) return;
      inFlightRef.current = true;
      if (!opts?.silent) setLoading(true);
      try {
        const res = await desktopApi.fetchBotRemoteDebug(bot.id);
        if (res.pendingApproval) {
          showPendingApprovalBanner();
          return;
        }
        if (res.ok && res.runtime) {
          setRuntime(res.runtime);
          setError(null);
          setPendingApprovalMsg(null);
        } else {
          setError({
            message: res.error || "无法获取远程 Bot 运行状态",
            code: res.code,
          });
        }
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
    },
    [bot?.id, showPendingApprovalBanner],
  );

  const fetchProcesses = useCallback(async () => {
    if (!bot?.id) return;
    setProcessesLoading(true);
    setProcessesError(null);
    try {
      const res = await desktopApi.fetchRemoteDebugProcesses(bot.id);
      if (res.pendingApproval) {
        showPendingApprovalBanner();
        return;
      }
      if (res.ok) {
        setProcesses(res.processes);
        setPendingApprovalMsg(null);
      } else {
        setProcessesError(res.error || "获取远程进程列表失败");
      }
    } finally {
      setProcessesLoading(false);
    }
  }, [bot?.id, showPendingApprovalBanner]);

  const fetchServerLogs = useCallback(async () => {
    if (!bot?.id) return;
    setLogsLoading(true);
    setLogsError(null);
    try {
      const res = await desktopApi.fetchRemoteDebugLogs(bot.id);
      if (res.pendingApproval) {
        showPendingApprovalBanner();
        return;
      }
      if (res.ok) {
        setLogsData(res);
        setPendingApprovalMsg(null);
      } else {
        setLogsError(res.error || "获取远程服务状态与日志失败");
      }
    } finally {
      setLogsLoading(false);
    }
  }, [bot?.id, showPendingApprovalBanner]);

  // Reset state when modal opens for a bot
  useEffect(() => {
    if (!open || !bot?.id) {
      setActiveTab("terminal");
      setRuntime(null);
      setError(null);
      setNotice(null);
      setPendingApprovalMsg(null);
      setPaused(false);
      setPinnedToBottom(true);
      setCommandDraft("");
      setExecEntries([]);
      setCmdHistory([]);
      setHistoryCursor(-1);
      setProcesses([]);
      setProcessesError(null);
      setLogsData(null);
      setLogsError(null);
      return;
    }
    void fetchSnapshot({ silent: false });
  }, [open, bot?.id, fetchSnapshot]);

  // Load tab data when switching tabs
  useEffect(() => {
    if (!open || !bot?.id) return;
    if (activeTab === "processes") {
      void fetchProcesses();
    } else if (activeTab === "logs") {
      void fetchServerLogs();
    }
  }, [open, bot?.id, activeTab, fetchProcesses, fetchServerLogs]);

  // Poll every 2.5 seconds while open, on terminal tab, and not paused
  useEffect(() => {
    if (!open || !bot?.id || paused || activeTab !== "terminal") return;
    const timer = window.setInterval(() => {
      void fetchSnapshot({ silent: true });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open, bot?.id, paused, activeTab, fetchSnapshot]);

  // Escape key closes modal (unless focused inside command input)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const tag = (document.activeElement?.tagName ?? "").toLowerCase();
        if (tag === "input" || tag === "textarea") {
          (document.activeElement as HTMLElement).blur();
          return;
        }
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Auto-scroll to bottom when pinned and terminal lines or exec entries update
  const lineCount = runtime?.recentTerminalLines?.length ?? 0;
  const lastLine = lineCount > 0 ? runtime?.recentTerminalLines[lineCount - 1] : "";
  const execCount = execEntries.length;
  useEffect(() => {
    if (!pinnedToBottom || activeTab !== "terminal") return;
    const el = terminalRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [pinnedToBottom, activeTab, lineCount, lastLine, execCount]);

  const handleTerminalScroll = () => {
    const el = terminalRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setPinnedToBottom(distFromBottom <= 28);
  };

  const handleRefreshCurrentTab = () => {
    if (activeTab === "terminal") {
      void fetchSnapshot({ silent: false });
    } else if (activeTab === "processes") {
      void fetchProcesses();
    } else {
      void fetchServerLogs();
    }
  };

  const handleStopRemoteTurn = async () => {
    if (!bot?.id || stopping) return;
    setStopping(true);
    try {
      const res = await desktopApi.stopBotRemoteTurn(bot.id);
      if (res.pendingApproval) {
        showPendingApprovalBanner();
        return;
      }
      if (res.ok) {
        showNotice(
          "success",
          res.stopped === false ? "该 Bot 当前已处于空闲状态" : `已向 ${bot.name} 发送远程停止指令`,
        );
        void fetchSnapshot({ silent: true });
      } else {
        showNotice("error", res.error || "远程停止任务失败");
      }
    } finally {
      setStopping(false);
    }
  };

  const handleResetRemoteSession = async () => {
    if (!bot?.id || resetting) return;
    setResetting(true);
    try {
      const res = await desktopApi.resetRemoteBotSession(bot.id);
      if (res.pendingApproval) {
        showPendingApprovalBanner();
        return;
      }
      if (res.ok) {
        showNotice("success", `已重置 ${bot.name} 的远程会话上下文`);
        void fetchSnapshot({ silent: true });
      } else {
        showNotice("error", res.error || "远程重置会话失败");
      }
    } finally {
      setResetting(false);
    }
  };

  const handleRunCommand = async () => {
    const cmd = commandDraft.trim();
    if (!bot?.id || !cmd || execRunning) return;
    setCommandDraft("");
    setHistoryCursor(-1);
    setCmdHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 30));
    setExecRunning(true);
    setPinnedToBottom(true);

    try {
      const res = await desktopApi.execRemoteDebugCommand(bot.id, cmd);
      if (res.pendingApproval) {
        showPendingApprovalBanner();
        setExecEntries((prev) => [
          ...prev,
          {
            id: `exec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            command: cmd,
            stdout: "",
            stderr: "",
            exitCode: null,
            pendingApproval: true,
            ts: Date.now(),
          },
        ]);
        return;
      }
      setExecEntries((prev) => [
        ...prev,
        {
          id: `exec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          command: cmd,
          stdout: res.stdout ?? "",
          stderr: res.stderr ?? "",
          exitCode: res.exitCode ?? (res.ok ? 0 : 1),
          durationMs: res.durationMs,
          error: res.ok ? undefined : res.error,
          ts: Date.now(),
        },
      ]);
      if (res.ok) {
        setPendingApprovalMsg(null);
      }
    } finally {
      setExecRunning(false);
      window.setTimeout(() => cmdInputRef.current?.focus(), 0);
    }
  };

  const handleKillProcess = async (pid: number) => {
    if (!bot?.id || killingPid !== null) return;
    setKillingPid(pid);
    try {
      const res = await desktopApi.killRemoteDebugProcess(bot.id, pid);
      if (res.pendingApproval) {
        showPendingApprovalBanner();
        return;
      }
      if (res.ok) {
        showNotice("success", `已结束远程进程 PID ${pid}`);
        void fetchProcesses();
        void fetchSnapshot({ silent: true });
      } else {
        showNotice("error", res.error || `结束进程 PID ${pid} 失败`);
      }
    } finally {
      setKillingPid(null);
    }
  };

  if (!open || !bot || typeof document === "undefined") return null;

  const ownerName = bot.ownerName || "好友";
  const engineLabel = runtime?.engine || bot.engine;
  const modelLabel = runtime?.model || bot.model;
  const isBusy = Boolean(runtime?.busy);
  const elapsedMs = runtime?.elapsedMs ?? 0;
  const isLongRunning = isBusy && elapsedMs >= 180_000;
  const activeToolCalls = runtime?.activeToolCalls ?? [];
  const terminalLines = runtime?.recentTerminalLines ?? [];

  const isNotAllowed =
    error?.code === "REMOTE_DEBUG_NOT_ALLOWED" ||
    Boolean(error?.message && /未授权|未开启|forbidden|not allowed|403/i.test(error.message));
  const isPeerOffline =
    !isNotAllowed &&
    (error?.code === "PEER_OFFLINE" ||
      Boolean(error?.message && /离线|offline|unreachable|连不上|超时|timeout/i.test(error.message)));

  const currentTabLoading =
    activeTab === "terminal"
      ? loading
      : activeTab === "processes"
        ? processesLoading
        : logsLoading;

  const outboxCount = logsData?.outboxCount ?? logsData?.serverStatus?.outboxCount ?? 0;
  const serverLogs = logsData?.logs ?? [];

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${bot.name} 远程调试工作台`}
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="tp-modal-backdrop"
      style={{ zIndex: 9700 }}
    >
      <div
        className="flex flex-col overflow-hidden"
        style={{
          width: "min(94vw, 940px)",
          height: "min(84vh, 680px)",
          background: "#0d1117",
          color: "#e6edf3",
          border: "0.5px solid rgba(240, 246, 252, 0.14)",
          borderRadius: 18,
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.55)",
        }}
      >
        {/* Header */}
        <div
          className="flex shrink-0 flex-col gap-2.5 px-4 pt-3 pb-2.5"
          style={{
            background: "#161b22",
            borderBottom: "0.5px solid rgba(240, 246, 252, 0.1)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <BotAvatar bot={bot} size={34} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-[14px] font-semibold text-[#f0f6fc]">
                    {bot.name}
                  </span>
                  <span
                    className="shrink-0 rounded-full px-2 py-0.5 text-[11px] text-[#9ea7b3]"
                    style={{
                      background: "rgba(240, 246, 252, 0.06)",
                      border: "0.5px solid rgba(240, 246, 252, 0.1)",
                    }}
                  >
                    来自 {ownerName}
                  </span>
                  <span
                    className={cn(
                      "tp-tabular inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium",
                    )}
                    style={
                      isBusy
                        ? isLongRunning
                          ? {
                              background: "rgba(210, 153, 34, 0.16)",
                              color: "#e3b341",
                              border: "0.5px solid rgba(210, 153, 34, 0.35)",
                            }
                          : {
                              background: "rgba(46, 160, 67, 0.18)",
                              color: "#56d364",
                              border: "0.5px solid rgba(46, 160, 67, 0.38)",
                            }
                        : {
                            background: "rgba(139, 148, 158, 0.14)",
                            color: "#8b949e",
                            border: "0.5px solid rgba(139, 148, 158, 0.25)",
                          }
                    }
                  >
                    <span
                      className={cn("h-1.5 w-1.5 rounded-full", isBusy && "animate-pulse")}
                      style={{
                        background: isBusy
                          ? isLongRunning
                            ? "#e3b341"
                            : "#56d364"
                          : "#8b949e",
                      }}
                    />
                    <span>
                      {isBusy ? `运行中 · ${formatElapsed(elapsedMs)}` : "空闲"}
                    </span>
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11.5px] text-[#8b949e]">
                  <Terminal size={11} className="shrink-0" />
                  <span className="font-mono-code truncate">
                    {engineLabel} / {modelLabel}
                  </span>
                  {runtime?.currentActivity ? (
                    <>
                      <span>·</span>
                      <span className="truncate text-[#c9d1d9]">{runtime.currentActivity}</span>
                    </>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {activeTab === "terminal" ? (
                <button
                  type="button"
                  onClick={() => setPaused((v) => !v)}
                  title={paused ? "恢复 2.5s 自动轮询" : "暂停自动轮询"}
                  className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[8px] px-2.5 text-[11.5px] font-medium text-[#c9d1d9] transition-colors hover:bg-white/10"
                  style={{
                    background: "rgba(240, 246, 252, 0.06)",
                    border: "0.5px solid rgba(240, 246, 252, 0.12)",
                  }}
                >
                  {paused ? <Play size={11.5} /> : <Pause size={11.5} />}
                  <span>{paused ? "继续" : "暂停"}</span>
                </button>
              ) : null}

              <button
                type="button"
                disabled={currentTabLoading}
                onClick={handleRefreshCurrentTab}
                title="立即刷新当前视图"
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[8px] px-2.5 text-[11.5px] font-medium text-[#c9d1d9] transition-colors hover:bg-white/10 disabled:opacity-50"
                style={{
                  background: "rgba(240, 246, 252, 0.06)",
                  border: "0.5px solid rgba(240, 246, 252, 0.12)",
                }}
              >
                <RefreshCw size={11.5} className={currentTabLoading ? "animate-spin" : ""} />
                <span>刷新</span>
              </button>

              <button
                type="button"
                disabled={resetting || isNotAllowed}
                onClick={() => void handleResetRemoteSession()}
                title="重置该 Bot 的远程会话上下文"
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[8px] px-2.5 text-[11.5px] font-medium text-[#e3b341] transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  background: "rgba(210, 153, 34, 0.12)",
                  border: "0.5px solid rgba(210, 153, 34, 0.32)",
                }}
              >
                {resetting ? (
                  <Loader2 size={11.5} className="animate-spin" />
                ) : (
                  <RotateCcw size={11.5} />
                )}
                <span>{resetting ? "重置中…" : "重置会话"}</span>
              </button>

              <button
                type="button"
                disabled={stopping || isNotAllowed}
                onClick={() => void handleStopRemoteTurn()}
                title="远程中止该 Bot 当前正在执行的任务"
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[8px] px-3 text-[11.5px] font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  background: "#da3633",
                  border: "0.5px solid rgba(255, 129, 130, 0.4)",
                }}
              >
                {stopping ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Square size={11} fill="currentColor" />
                )}
                <span>{stopping ? "停止中…" : "远程停止任务"}</span>
              </button>

              <button
                type="button"
                aria-label="关闭远程调试工作台"
                onClick={onClose}
                className="tp-press ml-1 flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[8px] text-[#8b949e] transition-colors hover:bg-white/10 hover:text-[#f0f6fc]"
              >
                <X size={15} />
              </button>
            </div>
          </div>

          {/* Workbench Tabs */}
          <div className="flex items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="远程调试视图切换"
              className="inline-flex items-center gap-1 rounded-[9px] p-[3px]"
              style={{
                background: "rgba(240, 246, 252, 0.05)",
                border: "0.5px solid rgba(240, 246, 252, 0.1)",
              }}
            >
              {(
                [
                  { id: "terminal" as const, label: "终端与命令", icon: Terminal },
                  {
                    id: "processes" as const,
                    label: `进程管理${runtime?.activeProcessCount ? ` (${runtime.activeProcessCount})` : ""}`,
                    icon: Cpu,
                  },
                  { id: "logs" as const, label: "服务状态与日志", icon: Server },
                ]
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      "inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[7px] border-0 px-2.5 text-[11.5px] transition-colors outline-none",
                      active
                        ? "bg-[#21262d] font-medium text-[#f0f6fc]"
                        : "bg-transparent text-[#8b949e] hover:text-[#c9d1d9]",
                    )}
                    style={
                      active
                        ? { boxShadow: "0 1px 2px rgba(0,0,0,0.3)" }
                        : undefined
                    }
                  >
                    <Icon size={12} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {activeTab === "terminal" && execEntries.length > 0 ? (
              <button
                type="button"
                onClick={() => setExecEntries([])}
                className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[#8b949e] hover:text-[#c9d1d9]"
              >
                <Trash2 size={11} />
                <span>清空命令输出</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Pending Approval Amber Banner */}
        {pendingApprovalMsg ? (
          <div
            className="flex shrink-0 items-center justify-between gap-2 px-4 py-2 text-[12px]"
            style={{
              background: "rgba(210, 153, 34, 0.16)",
              borderBottom: "0.5px solid rgba(210, 153, 34, 0.36)",
              color: "#e3b341",
            }}
          >
            <span className="flex items-center gap-2">
              <Clock size={13} className="shrink-0" />
              <span>{pendingApprovalMsg}</span>
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={handleRefreshCurrentTab}
                className="cursor-pointer rounded-[6px] border-0 px-2 py-0.5 text-[11px] font-medium text-[#e3b341] hover:bg-white/10"
                style={{ background: "rgba(210, 153, 34, 0.18)" }}
              >
                重新检查
              </button>
              <button
                type="button"
                onClick={() => setPendingApprovalMsg(null)}
                className="cursor-pointer border-0 bg-transparent p-0 text-current opacity-70 hover:opacity-100"
              >
                <X size={12} />
              </button>
            </div>
          </div>
        ) : null}

        {/* Feedback Notice Banner */}
        {notice ? (
          <div
            className="flex shrink-0 items-center justify-between gap-2 px-4 py-2 text-[12px]"
            style={
              notice.kind === "success"
                ? {
                    background: "rgba(46, 160, 67, 0.14)",
                    borderBottom: "0.5px solid rgba(46, 160, 67, 0.3)",
                    color: "#7ee787",
                  }
                : {
                    background: "rgba(248, 81, 73, 0.14)",
                    borderBottom: "0.5px solid rgba(248, 81, 73, 0.3)",
                    color: "#ff7b72",
                  }
            }
          >
            <span className="flex items-center gap-1.5">
              {notice.kind === "success" ? <Check size={13} /> : <AlertTriangle size={13} />}
              <span>{notice.text}</span>
            </span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="cursor-pointer border-0 bg-transparent p-0 text-current opacity-70 hover:opacity-100"
            >
              <X size={12} />
            </button>
          </div>
        ) : null}

        {/* Tab 1: Terminal & Interactive Command */}
        {activeTab === "terminal" ? (
          <>
            {/* Active Tool Calls Bar */}
            {activeToolCalls.length > 0 ? (
              <div
                className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 py-2"
                style={{
                  background: "#12171e",
                  borderBottom: "0.5px solid rgba(240, 246, 252, 0.08)",
                }}
              >
                <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-medium text-[#8b949e]">
                  <Wrench size={11} />
                  <span>工具调用</span>
                </span>
                {activeToolCalls.map((tc) => {
                  const running = tc.status === "running" || tc.status === "pending";
                  return (
                    <span
                      key={tc.id}
                      title={tc.summary || tc.name}
                      className="inline-flex max-w-[260px] items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px]"
                      style={
                        running
                          ? {
                              background: "rgba(210, 153, 34, 0.14)",
                              border: "0.5px solid rgba(210, 153, 34, 0.32)",
                              color: "#e3b341",
                            }
                          : {
                              background: "rgba(240, 246, 252, 0.06)",
                              border: "0.5px solid rgba(240, 246, 252, 0.1)",
                              color: "#9ea7b3",
                            }
                      }
                    >
                      {running ? (
                        <Loader2 size={10} className="shrink-0 animate-spin" />
                      ) : (
                        <Check size={10} className="shrink-0 text-[#56d364]" />
                      )}
                      <span className="font-mono-code truncate font-medium">{tc.name}</span>
                      {tc.summary ? (
                        <span className="truncate opacity-80">· {tc.summary}</span>
                      ) : null}
                    </span>
                  );
                })}
              </div>
            ) : null}

            {/* Main Terminal Viewport or Friendly Error Card */}
            <div className="relative flex min-h-0 flex-1 flex-col">
              {error && !runtime && execEntries.length === 0 ? (
                <div className="flex flex-1 items-center justify-center p-6">
                  <div
                    className="flex max-w-[460px] flex-col items-center rounded-[14px] p-6 text-center"
                    style={{
                      background: "#161b22",
                      border: "0.5px solid rgba(240, 246, 252, 0.12)",
                    }}
                  >
                    <div
                      className="mb-3 flex h-11 w-11 items-center justify-center rounded-full"
                      style={{
                        background: isNotAllowed
                          ? "rgba(210, 153, 34, 0.15)"
                          : "rgba(248, 81, 73, 0.15)",
                        color: isNotAllowed ? "#e3b341" : "#ff7b72",
                      }}
                    >
                      {isNotAllowed ? (
                        <ShieldAlert size={20} />
                      ) : isPeerOffline ? (
                        <WifiOff size={20} />
                      ) : (
                        <AlertTriangle size={20} />
                      )}
                    </div>

                    <div className="text-[14.5px] font-semibold text-[#f0f6fc]">
                      {isNotAllowed
                        ? `${ownerName} 尚未为你开启远程调试权限`
                        : isPeerOffline
                          ? `暂时无法连接到 ${ownerName} 的设备`
                          : "获取远程终端日志失败"}
                    </div>

                    <p className="mt-2 text-[12.5px] leading-[1.6] text-[#8b949e]">
                      {isNotAllowed ? (
                        <>
                          请让 <strong className="text-[#e6edf3]">{ownerName}</strong> 在其 3pace 客户端中打开
                          「<strong className="text-[#e6edf3]">通讯录 → 好友</strong>」或你的好友名片，在「
                          <strong className="text-[#e6edf3]">允许远程调试本机 Bot</strong>」中为你选择权限级别（只读 / 写入审批 / 读写审批 / 完全访问）。
                        </>
                      ) : isPeerOffline ? (
                        <>
                          请确认 <strong className="text-[#e6edf3]">{ownerName}</strong> 的 3pace 处于在线状态；
                          若已在线仍无法查看，请确认对方已为你开启远程调试权限。
                        </>
                      ) : (
                        error.message
                      )}
                    </p>

                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void fetchSnapshot({ silent: false })}
                      className="tp-press mt-4 inline-flex h-[32px] cursor-pointer items-center gap-1.5 rounded-[9px] px-4 text-[12px] font-medium text-[#f0f6fc] transition-colors hover:bg-white/15 disabled:opacity-50"
                      style={{
                        background: "rgba(240, 246, 252, 0.08)",
                        border: "0.5px solid rgba(240, 246, 252, 0.16)",
                      }}
                    >
                      <RefreshCw size={12.5} className={loading ? "animate-spin" : ""} />
                      <span>重试连接</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {error && runtime ? (
                    <div
                      className="flex shrink-0 items-center justify-between gap-2 px-4 py-1.5 text-[11.5px]"
                      style={{
                        background: "rgba(210, 153, 34, 0.12)",
                        borderBottom: "0.5px solid rgba(210, 153, 34, 0.28)",
                        color: "#e3b341",
                      }}
                    >
                      <span className="truncate">轮询异常：{error.message}（保留上次快照）</span>
                      <button
                        type="button"
                        onClick={() => void fetchSnapshot({ silent: false })}
                        className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[11.5px] font-medium text-[#e3b341] underline"
                      >
                        重试
                      </button>
                    </div>
                  ) : null}

                  <div
                    ref={terminalRef}
                    onScroll={handleTerminalScroll}
                    className="font-mono-code min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[12px] leading-[1.6] select-text"
                    style={{ background: "#0d1117", color: "#c9d1d9" }}
                  >
                    {loading && !runtime && execEntries.length === 0 ? (
                      <div className="flex h-full items-center justify-center gap-2 text-[#8b949e]">
                        <Loader2 size={14} className="animate-spin" />
                        <span>正在通过 P2P 拉取 {bot.name} 的运行终端快照…</span>
                      </div>
                    ) : terminalLines.length > 0 || execEntries.length > 0 ? (
                      <div className="flex flex-col gap-3">
                        {terminalLines.length > 0 ? (
                          <pre className="m-0 whitespace-pre-wrap break-words font-inherit">
                            {terminalLines.map((line, idx) => (
                              <div key={idx} className="flex gap-3 hover:bg-white/[0.03]">
                                <span className="tp-tabular w-7 shrink-0 select-none text-right text-[#484f58]">
                                  {idx + 1}
                                </span>
                                <span className="min-w-0 flex-1">{line}</span>
                              </div>
                            ))}
                          </pre>
                        ) : null}

                        {execEntries.length > 0 ? (
                          <div
                            className="flex flex-col gap-2.5 pt-2"
                            style={
                              terminalLines.length > 0
                                ? { borderTop: "0.5px dashed rgba(240, 246, 252, 0.14)" }
                                : undefined
                            }
                          >
                            {execEntries.map((entry) => (
                              <div key={entry.id} className="flex flex-col gap-1">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-1.5 text-[#79c0ff]">
                                    <span className="select-none font-semibold text-[#56d364]">$</span>
                                    <span className="break-all font-medium text-[#f0f6fc]">
                                      {entry.command}
                                    </span>
                                  </div>
                                  <div className="tp-tabular flex shrink-0 items-center gap-2 text-[10.5px]">
                                    {entry.durationMs !== undefined ? (
                                      <span className="text-[#8b949e]">{entry.durationMs}ms</span>
                                    ) : null}
                                    {entry.pendingApproval ? (
                                      <span className="rounded px-1.5 py-0.5 text-[#e3b341] bg-[#d29922]/20">
                                        待审批
                                      </span>
                                    ) : entry.exitCode !== null ? (
                                      <span
                                        className="rounded px-1.5 py-0.5"
                                        style={
                                          entry.exitCode === 0
                                            ? {
                                                background: "rgba(46, 160, 67, 0.16)",
                                                color: "#7ee787",
                                              }
                                            : {
                                                background: "rgba(248, 81, 73, 0.16)",
                                                color: "#ff7b72",
                                              }
                                        }
                                      >
                                        exit {entry.exitCode}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                                {entry.pendingApproval ? (
                                  <div className="pl-3 text-[11.5px] text-[#e3b341]">
                                    已向对方发送审批请求，请等待对方在手机/本机确认…
                                  </div>
                                ) : null}
                                {entry.stdout ? (
                                  <pre className="m-0 pl-3 whitespace-pre-wrap break-words font-inherit text-[#c9d1d9]">
                                    {entry.stdout}
                                  </pre>
                                ) : null}
                                {entry.stderr ? (
                                  <pre className="m-0 pl-3 whitespace-pre-wrap break-words font-inherit text-[#ff7b72]">
                                    {entry.stderr}
                                  </pre>
                                ) : null}
                                {entry.error && !entry.stderr ? (
                                  <div className="pl-3 text-[11.5px] text-[#ff7b72]">
                                    {entry.error}
                                  </div>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center text-[#6e7681]">
                        <Terminal size={20} strokeWidth={1.6} />
                        <span className="text-[12.5px] text-[#8b949e]">暂无终端输出日志</span>
                        <span className="text-[11.5px]">
                          {isBusy
                            ? `${bot.name} 正在执行中，日志输出将每 2.5 秒自动刷新`
                            : `可在下方输入诊断命令直接远程执行，或等待 ${bot.name} 产生运行日志`}
                        </span>
                      </div>
                    )}
                  </div>

                  {!pinnedToBottom && (terminalLines.length > 0 || execEntries.length > 0) ? (
                    <button
                      type="button"
                      onClick={() => {
                        setPinnedToBottom(true);
                        if (terminalRef.current) {
                          terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
                        }
                      }}
                      className="tp-press absolute right-4 bottom-14 inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium text-[#f0f6fc] shadow-md transition-colors hover:bg-[#30363d]"
                      style={{
                        background: "#21262d",
                        border: "0.5px solid rgba(240, 246, 252, 0.18)",
                      }}
                    >
                      <ArrowDown size={11.5} />
                      <span>回到底部</span>
                    </button>
                  ) : null}

                  {/* Interactive Command Input Bar */}
                  <div
                    className="flex shrink-0 items-center gap-2 px-3.5 py-2"
                    style={{
                      background: "#12171e",
                      borderTop: "0.5px solid rgba(240, 246, 252, 0.1)",
                    }}
                  >
                    <span className="font-mono-code shrink-0 text-[12.5px] font-semibold text-[#56d364]">
                      $
                    </span>
                    <input
                      ref={cmdInputRef}
                      type="text"
                      value={commandDraft}
                      disabled={execRunning || isNotAllowed}
                      onChange={(e) => setCommandDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void handleRunCommand();
                        } else if (e.key === "ArrowUp" && cmdHistory.length > 0) {
                          e.preventDefault();
                          const nextIdx = Math.min(historyCursor + 1, cmdHistory.length - 1);
                          setHistoryCursor(nextIdx);
                          setCommandDraft(cmdHistory[nextIdx] ?? "");
                        } else if (e.key === "ArrowDown" && historyCursor >= 0) {
                          e.preventDefault();
                          const nextIdx = historyCursor - 1;
                          setHistoryCursor(nextIdx);
                          setCommandDraft(nextIdx < 0 ? "" : (cmdHistory[nextIdx] ?? ""));
                        }
                      }}
                      placeholder="输入诊断命令回车执行…（如 git status / ps aux / tail -n 30）"
                      className="font-mono-code min-w-0 flex-1 border-0 bg-transparent text-[12px] text-[#f0f6fc] placeholder:text-[#6e7681] outline-none disabled:opacity-50"
                    />
                    <button
                      type="button"
                      disabled={execRunning || !commandDraft.trim() || isNotAllowed}
                      onClick={() => void handleRunCommand()}
                      className="tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[11px] font-medium text-[#f0f6fc] transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40"
                      style={{
                        background: "rgba(240, 246, 252, 0.08)",
                        border: "0.5px solid rgba(240, 246, 252, 0.14)",
                      }}
                    >
                      {execRunning ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <CornerDownLeft size={11} />
                      )}
                      <span>{execRunning ? "执行中…" : "执行"}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </>
        ) : null}

        {/* Tab 2: Processes Management */}
        {activeTab === "processes" ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-4" style={{ background: "#0d1117" }}>
            {processesLoading && processes.length === 0 ? (
              <div className="flex h-full items-center justify-center gap-2 text-[12.5px] text-[#8b949e]">
                <Loader2 size={14} className="animate-spin" />
                <span>正在获取远程活跃进程…</span>
              </div>
            ) : processesError ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                <AlertTriangle size={20} className="text-[#ff7b72]" />
                <div className="text-[13px] font-medium text-[#f0f6fc]">获取进程列表失败</div>
                <div className="max-w-[420px] text-[12px] text-[#8b949e]">{processesError}</div>
                <button
                  type="button"
                  onClick={() => void fetchProcesses()}
                  className="tp-press mt-2 inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[8px] px-3.5 text-[12px] text-[#f0f6fc] hover:bg-white/15"
                  style={{
                    background: "rgba(240, 246, 252, 0.08)",
                    border: "0.5px solid rgba(240, 246, 252, 0.14)",
                  }}
                >
                  <RefreshCw size={12} />
                  <span>重试</span>
                </button>
              </div>
            ) : processes.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center text-[#6e7681]">
                <Cpu size={20} strokeWidth={1.6} />
                <span className="text-[12.5px] text-[#8b949e]">当前无活跃子进程</span>
                <span className="text-[11.5px]">
                  当对方设备上的 Bot 或工具正在运行命令或子进程时，会显示在此处
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {processes.map((proc) => {
                  const isKilling = killingPid === proc.pid;
                  return (
                    <div
                      key={`${proc.pid}-${proc.name ?? ""}`}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-3.5 py-2.5"
                      style={{
                        background: "#161b22",
                        border: "0.5px solid rgba(240, 246, 252, 0.1)",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="font-mono-code tp-tabular shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-[#79c0ff]"
                            style={{ background: "rgba(121, 192, 255, 0.12)" }}
                          >
                            PID {proc.pid}
                          </span>
                          <span className="truncate text-[12.5px] font-medium text-[#f0f6fc]">
                            {proc.botName || proc.name || "子进程"}
                          </span>
                          {proc.status ? (
                            <span className="rounded-full px-2 py-0.5 text-[10.5px] text-[#8b949e] bg-white/[0.06]">
                              {proc.status}
                            </span>
                          ) : null}
                          {proc.elapsedMs !== undefined ? (
                            <span className="tp-tabular text-[11px] text-[#8b949e]">
                              已运行 {formatElapsed(proc.elapsedMs)}
                            </span>
                          ) : null}
                        </div>
                        {proc.command ? (
                          <div className="font-mono-code mt-1 truncate text-[11.5px] text-[#8b949e]">
                            {proc.command}
                          </div>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        disabled={killingPid !== null}
                        onClick={() => void handleKillProcess(proc.pid)}
                        className="tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium text-[#ff7b72] transition-colors hover:bg-[#da3633]/25 disabled:cursor-not-allowed disabled:opacity-45"
                        style={{
                          background: "rgba(248, 81, 73, 0.14)",
                          border: "0.5px solid rgba(248, 81, 73, 0.34)",
                        }}
                      >
                        {isKilling ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <Square size={10} fill="currentColor" />
                        )}
                        <span>{isKilling ? "结束中…" : "结束"}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {/* Tab 3: Server Status & Logs */}
        {activeTab === "logs" ? (
          <div
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4"
            style={{ background: "#0d1117" }}
          >
            {logsLoading && !logsData ? (
              <div className="flex h-full items-center justify-center gap-2 text-[12.5px] text-[#8b949e]">
                <Loader2 size={14} className="animate-spin" />
                <span>正在拉取对方服务状态与最近日志…</span>
              </div>
            ) : logsError && !logsData ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                <AlertTriangle size={20} className="text-[#ff7b72]" />
                <div className="text-[13px] font-medium text-[#f0f6fc]">获取服务状态与日志失败</div>
                <div className="max-w-[420px] text-[12px] text-[#8b949e]">{logsError}</div>
                <button
                  type="button"
                  onClick={() => void fetchServerLogs()}
                  className="tp-press mt-2 inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[8px] px-3.5 text-[12px] text-[#f0f6fc] hover:bg-white/15"
                  style={{
                    background: "rgba(240, 246, 252, 0.08)",
                    border: "0.5px solid rgba(240, 246, 252, 0.14)",
                  }}
                >
                  <RefreshCw size={12} />
                  <span>重试</span>
                </button>
              </div>
            ) : (
              <>
                {/* Peer Server Status Cards */}
                <div className="grid shrink-0 grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div
                    className="rounded-[10px] px-3 py-2"
                    style={{
                      background: "#161b22",
                      border: "0.5px solid rgba(240, 246, 252, 0.1)",
                    }}
                  >
                    <div className="text-[10.5px] text-[#8b949e]">对端服务状态</div>
                    <div className="mt-1 flex items-center gap-1.5 text-[12.5px] font-medium text-[#f0f6fc]">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{
                          background:
                            logsData?.serverStatus?.online === false ? "#ff7b72" : "#56d364",
                        }}
                      />
                      <span>{logsData?.serverStatus?.online === false ? "离线" : "运行正常"}</span>
                    </div>
                  </div>

                  <div
                    className="rounded-[10px] px-3 py-2"
                    style={{
                      background: "#161b22",
                      border: "0.5px solid rgba(240, 246, 252, 0.1)",
                    }}
                  >
                    <div className="text-[10.5px] text-[#8b949e]">P2P 发件箱队列</div>
                    <div className="tp-tabular mt-1 text-[12.5px] font-medium text-[#f0f6fc]">
                      {outboxCount} 条待投递
                    </div>
                  </div>

                  <div
                    className="rounded-[10px] px-3 py-2"
                    style={{
                      background: "#161b22",
                      border: "0.5px solid rgba(240, 246, 252, 0.1)",
                    }}
                  >
                    <div className="text-[10.5px] text-[#8b949e]">服务运行时长</div>
                    <div className="tp-tabular mt-1 text-[12.5px] font-medium text-[#f0f6fc]">
                      {logsData?.serverStatus?.uptimeSec !== undefined
                        ? formatElapsed(logsData.serverStatus.uptimeSec * 1000)
                        : "—"}
                    </div>
                  </div>

                  <div
                    className="rounded-[10px] px-3 py-2"
                    style={{
                      background: "#161b22",
                      border: "0.5px solid rgba(240, 246, 252, 0.1)",
                    }}
                  >
                    <div className="text-[10.5px] text-[#8b949e]">活跃 Bot / 版本</div>
                    <div className="tp-tabular mt-1 truncate text-[12.5px] font-medium text-[#f0f6fc]">
                      {logsData?.serverStatus?.activeBots !== undefined
                        ? `${logsData.serverStatus.activeBots} 个`
                        : logsData?.serverStatus?.version || "—"}
                    </div>
                  </div>
                </div>

                {/* Recent Server Logs */}
                <div
                  className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px]"
                  style={{
                    background: "#0a0e14",
                    border: "0.5px solid rgba(240, 246, 252, 0.1)",
                  }}
                >
                  <div
                    className="flex shrink-0 items-center justify-between px-3 py-1.5 text-[11px] text-[#8b949e]"
                    style={{ borderBottom: "0.5px solid rgba(240, 246, 252, 0.08)" }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Activity size={11.5} />
                      <span>最近服务日志</span>
                    </span>
                    <span className="tp-tabular">{serverLogs.length} 行</span>
                  </div>
                  <div className="font-mono-code min-h-0 flex-1 overflow-y-auto px-3 py-2 text-[11.5px] leading-[1.6] text-[#c9d1d9] select-text">
                    {serverLogs.length > 0 ? (
                      <pre className="m-0 whitespace-pre-wrap break-words font-inherit">
                        {serverLogs.map((line, idx) => (
                          <div key={idx} className="flex gap-2.5 hover:bg-white/[0.03]">
                            <span className="tp-tabular w-7 shrink-0 select-none text-right text-[#484f58]">
                              {idx + 1}
                            </span>
                            <span className="min-w-0 flex-1">{line}</span>
                          </div>
                        ))}
                      </pre>
                    ) : (
                      <div className="flex h-full items-center justify-center text-[#6e7681]">
                        暂无最近服务端日志
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        ) : null}

        {/* Footer Status Bar */}
        <div
          className="tp-tabular flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2 text-[11px] text-[#8b949e]"
          style={{
            background: "#161b22",
            borderTop: "0.5px solid rgba(240, 246, 252, 0.1)",
          }}
        >
          <div className="flex items-center gap-3">
            <span>阶段：{runtime?.turnPhase || (isBusy ? "running" : "idle")}</span>
            <span>活跃进程：{runtime?.activeProcessCount ?? processes.length}</span>
            <span>日志行数：{terminalLines.length}</span>
          </div>
          <div className="flex items-center gap-3">
            <span>
              {activeTab !== "terminal"
                ? "手动刷新模式"
                : paused
                  ? "自动刷新已暂停"
                  : "每 2.5s 自动刷新"}
            </span>
            <span>上次同步：{formatTime(runtime?.fetchedAt)}</span>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
