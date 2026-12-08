import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Bot, RemoteBotRuntimeSnapshot } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  Clock,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Square,
  Terminal,
  WifiOff,
  Wrench,
  X,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";

export interface MobileRemoteBotDebugSheetProps {
  bot: Bot | null | undefined;
  open: boolean;
  api: MobileApiClient;
  onClose: () => void;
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

interface RemoteCommandEntry {
  id: string;
  command: string;
  status: "running" | "done" | "pending_approval" | "error";
  output?: string;
  stderr?: string;
  exitCode?: number | null;
  message?: string;
  createdAt: number;
}

export function MobileRemoteBotDebugSheet({
  bot,
  open,
  api,
  onClose,
}: MobileRemoteBotDebugSheetProps) {
  const [runtime, setRuntime] = useState<RemoteBotRuntimeSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [paused, setPaused] = useState(false);
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [stopping, setStopping] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [cmdInput, setCmdInput] = useState("");
  const [executingCmd, setExecutingCmd] = useState(false);
  const [commandEntries, setCommandEntries] = useState<RemoteCommandEntry[]>([]);
  const [notice, setNotice] = useState<{ kind: "success" | "warning" | "error"; text: string } | null>(null);

  const terminalRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((kind: "success" | "warning" | "error", text: string) => {
    setNotice({ kind, text });
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 4000);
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
        const res = await api.fetchBotRemoteDebug(bot.id);
        if (res.ok && res.runtime) {
          setRuntime(res.runtime);
          setError(null);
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
    [api, bot?.id],
  );

  // Reset state when sheet opens for a bot
  useEffect(() => {
    if (!open || !bot?.id) {
      setRuntime(null);
      setError(null);
      setNotice(null);
      setPaused(false);
      setPinnedToBottom(true);
      setCmdInput("");
      setCommandEntries([]);
      return;
    }
    setCommandEntries([]);
    setCmdInput("");
    void fetchSnapshot({ silent: false });
  }, [open, bot?.id, fetchSnapshot]);

  // Poll every 2.5s while open and not paused
  useEffect(() => {
    if (!open || !bot?.id || paused) return;
    const timer = window.setInterval(() => {
      void fetchSnapshot({ silent: true });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open, bot?.id, paused, fetchSnapshot]);

  // Auto-scroll to bottom when pinned and terminal lines or command entries update
  const lineCount = runtime?.recentTerminalLines?.length ?? 0;
  const lastLine = lineCount > 0 ? runtime?.recentTerminalLines[lineCount - 1] : "";
  const commandEntryCount = commandEntries.length;
  const lastCommandStatus = commandEntryCount > 0 ? commandEntries[commandEntryCount - 1]?.status : "";
  useEffect(() => {
    if (!pinnedToBottom) return;
    const el = terminalRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [pinnedToBottom, lineCount, lastLine, commandEntryCount, lastCommandStatus]);

  const handleTerminalScroll = () => {
    const el = terminalRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setPinnedToBottom(distFromBottom <= 28);
  };

  const handleStopRemoteTurn = async () => {
    if (!bot?.id || stopping) return;
    setStopping(true);
    try {
      const res = await api.stopBotRemoteTurn(bot.id);
      if (res.pendingApproval) {
        showNotice(
          "warning",
          res.message || `已向 ${bot.ownerName || "对方"} 发送远程停止审批请求，等待对方确认`,
        );
      } else if (res.ok) {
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
      const res = await api.resetRemoteBotSession(bot.id);
      if (res.pendingApproval) {
        showNotice(
          "warning",
          res.message || `已向 ${bot.ownerName || "对方"} 发送重置会话审批请求，等待对方确认`,
        );
      } else if (res.ok) {
        showNotice("success", res.message || `已重置 ${bot.name} 的远程会话上下文`);
        void fetchSnapshot({ silent: true });
      } else {
        showNotice("error", res.error || "远程重置会话失败");
      }
    } finally {
      setResetting(false);
    }
  };

  const handleExecCommand = async () => {
    const cmd = cmdInput.trim();
    if (!bot?.id || !cmd || executingCmd) return;
    const entryId = `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setCmdInput("");
    setExecutingCmd(true);
    setPinnedToBottom(true);
    setCommandEntries((prev) => [
      ...prev,
      {
        id: entryId,
        command: cmd,
        status: "running",
        createdAt: Date.now(),
      },
    ]);
    try {
      const res = await api.execRemoteDebugCommand(bot.id, cmd);
      if (res.pendingApproval) {
        const msg =
          res.message ||
          `对方已开启写入审批，命令已提交给 ${bot.ownerName || "对方"} 确认`;
        setCommandEntries((prev) =>
          prev.map((item) =>
            item.id === entryId
              ? { ...item, status: "pending_approval", message: msg }
              : item,
          ),
        );
        showNotice("warning", msg);
      } else if (res.ok) {
        const combinedOutput =
          res.output ??
          [res.stdout, res.stderr].filter((s) => typeof s === "string" && s.length > 0).join("\n");
        setCommandEntries((prev) =>
          prev.map((item) =>
            item.id === entryId
              ? {
                  ...item,
                  status: "done",
                  output: combinedOutput || "(无输出)",
                  stderr: res.stderr,
                  exitCode: res.exitCode ?? 0,
                  message: res.message,
                }
              : item,
          ),
        );
        void fetchSnapshot({ silent: true });
      } else {
        const errMsg = res.error || "命令执行失败";
        setCommandEntries((prev) =>
          prev.map((item) =>
            item.id === entryId
              ? { ...item, status: "error", message: errMsg }
              : item,
          ),
        );
        showNotice("error", errMsg);
      }
    } finally {
      setExecutingCmd(false);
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

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${bot.name} 远程调试终端`}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9700,
        background: "#0d1117",
        color: "#e6edf3",
        display: "flex",
        flexDirection: "column",
        paddingTop: "env(safe-area-inset-top, 0px)",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
      }}
    >
      {/* Header */}
      <div
        style={{
          flexShrink: 0,
          background: "#161b22",
          borderBottom: "0.5px solid rgba(240, 246, 252, 0.12)",
          padding: "10px 14px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
            <BotAvatar bot={bot} size={34} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span
                  style={{
                    fontSize: 15,
                    fontWeight: 650,
                    color: "#f0f6fc",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {bot.name}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    color: "#9ea7b3",
                    padding: "1.5px 7px",
                    borderRadius: 999,
                    background: "rgba(240, 246, 252, 0.06)",
                    border: "0.5px solid rgba(240, 246, 252, 0.1)",
                    flexShrink: 0,
                  }}
                >
                  来自 {ownerName}
                </span>
                <span
                  className="tp-tabular"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    fontSize: 10.5,
                    fontWeight: 600,
                    padding: "1.5px 7px",
                    borderRadius: 999,
                    flexShrink: 0,
                    ...(isBusy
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
                        }),
                  }}
                >
                  <span
                    className={isBusy ? "animate-pulse" : undefined}
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      background: isBusy ? (isLongRunning ? "#e3b341" : "#56d364") : "#8b949e",
                    }}
                  />
                  <span>{isBusy ? `运行中 · ${formatElapsed(elapsedMs)}` : "空闲"}</span>
                </span>
              </div>
              <div
                style={{
                  marginTop: 2,
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 11,
                  color: "#8b949e",
                  overflow: "hidden",
                }}
              >
                <Terminal size={11} style={{ flexShrink: 0 }} />
                <span
                  style={{
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {engineLabel} / {modelLabel}
                </span>
                {runtime?.currentActivity ? (
                  <>
                    <span>·</span>
                    <span
                      style={{
                        color: "#c9d1d9",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {runtime.currentActivity}
                    </span>
                  </>
                ) : null}
              </div>
            </div>
          </div>

          <button
            type="button"
            aria-label="关闭远程终端"
            onClick={onClose}
            className="tp-tap"
            style={{
              width: 34,
              minWidth: 34,
              height: 34,
              minHeight: 34,
              borderRadius: 10,
              border: "0.5px solid rgba(240, 246, 252, 0.12)",
              background: "rgba(240, 246, 252, 0.06)",
              color: "#c9d1d9",
              flexShrink: 0,
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Action Row: Pause/Resume, Refresh, Red Remote Stop */}
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            onClick={() => setPaused((v) => !v)}
            className="tp-tap"
            style={{
              height: 32,
              minHeight: 32,
              padding: "0 11px",
              borderRadius: 9,
              border: "0.5px solid rgba(240, 246, 252, 0.14)",
              background: "rgba(240, 246, 252, 0.07)",
              color: "#c9d1d9",
              fontSize: 12,
              fontWeight: 550,
              gap: 5,
            }}
          >
            {paused ? <Play size={12} /> : <Pause size={12} />}
            <span>{paused ? "继续" : "暂停"}</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchSnapshot({ silent: false })}
            className="tp-tap"
            style={{
              height: 32,
              minHeight: 32,
              padding: "0 11px",
              borderRadius: 9,
              border: "0.5px solid rgba(240, 246, 252, 0.14)",
              background: "rgba(240, 246, 252, 0.07)",
              color: "#c9d1d9",
              fontSize: 12,
              fontWeight: 550,
              gap: 5,
              opacity: loading ? 0.55 : 1,
            }}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : undefined} />
            <span>刷新</span>
          </button>

          <div style={{ flex: 1 }} />

          <button
            type="button"
            disabled={resetting || isNotAllowed}
            onClick={() => void handleResetRemoteSession()}
            className="tp-tap"
            style={{
              height: 32,
              minHeight: 32,
              padding: "0 10px",
              borderRadius: 9,
              border: "0.5px solid rgba(210, 153, 34, 0.36)",
              background: "rgba(210, 153, 34, 0.14)",
              color: "#e3b341",
              fontSize: 12,
              fontWeight: 580,
              gap: 5,
              opacity: resetting || isNotAllowed ? 0.5 : 1,
            }}
          >
            {resetting ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <RotateCcw size={11.5} />
            )}
            <span>{resetting ? "重置中…" : "重置会话"}</span>
          </button>

          <button
            type="button"
            disabled={stopping || isNotAllowed}
            onClick={() => void handleStopRemoteTurn()}
            className="tp-tap"
            style={{
              height: 32,
              minHeight: 32,
              padding: "0 11px",
              borderRadius: 9,
              border: "0.5px solid rgba(255, 129, 130, 0.42)",
              background: "#da3633",
              color: "#ffffff",
              fontSize: 12,
              fontWeight: 620,
              gap: 5,
              opacity: stopping || isNotAllowed ? 0.5 : 1,
            }}
          >
            {stopping ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Square size={10.5} fill="currentColor" />
            )}
            <span>{stopping ? "停止中…" : "远程停止"}</span>
          </button>
        </div>
      </div>

      {/* Feedback Notice Banner */}
      {notice ? (
        <div
          style={{
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "8px 14px",
            fontSize: 12,
            ...(notice.kind === "success"
              ? {
                  background: "rgba(46, 160, 67, 0.14)",
                  borderBottom: "0.5px solid rgba(46, 160, 67, 0.3)",
                  color: "#7ee787",
                }
              : notice.kind === "warning"
                ? {
                    background: "rgba(210, 153, 34, 0.16)",
                    borderBottom: "0.5px solid rgba(210, 153, 34, 0.34)",
                    color: "#e3b341",
                  }
                : {
                    background: "rgba(248, 81, 73, 0.14)",
                    borderBottom: "0.5px solid rgba(248, 81, 73, 0.3)",
                    color: "#ff7b72",
                  }),
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {notice.kind === "success" ? (
              <Check size={13} />
            ) : notice.kind === "warning" ? (
              <Clock size={13} />
            ) : (
              <AlertTriangle size={13} />
            )}
            <span>{notice.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            style={{
              border: "none",
              background: "transparent",
              color: "inherit",
              padding: 2,
              cursor: "pointer",
              opacity: 0.75,
            }}
          >
            <X size={13} />
          </button>
        </div>
      ) : null}

      {/* Active Tool Calls Bar */}
      {activeToolCalls.length > 0 ? (
        <div
          className="tp-no-scrollbar"
          style={{
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "8px 14px",
            background: "#12171e",
            borderBottom: "0.5px solid rgba(240, 246, 252, 0.08)",
            overflowX: "auto",
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11,
              fontWeight: 550,
              color: "#8b949e",
              flexShrink: 0,
            }}
          >
            <Wrench size={11} />
            <span>工具调用</span>
          </span>
          {activeToolCalls.map((tc) => {
            const running = tc.status === "running" || tc.status === "pending";
            return (
              <span
                key={tc.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "2px 9px",
                  borderRadius: 999,
                  fontSize: 11,
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                  ...(running
                    ? {
                        background: "rgba(210, 153, 34, 0.14)",
                        border: "0.5px solid rgba(210, 153, 34, 0.32)",
                        color: "#e3b341",
                      }
                    : {
                        background: "rgba(240, 246, 252, 0.06)",
                        border: "0.5px solid rgba(240, 246, 252, 0.1)",
                        color: "#9ea7b3",
                      }),
                }}
              >
                {running ? (
                  <Loader2 size={10} className="animate-spin" />
                ) : (
                  <Check size={10} style={{ color: "#56d364" }} />
                )}
                <span
                  style={{
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                    fontWeight: 600,
                  }}
                >
                  {tc.name}
                </span>
                {tc.summary ? <span style={{ opacity: 0.8 }}>· {tc.summary}</span> : null}
              </span>
            );
          })}
        </div>
      ) : null}

      {/* Main Terminal Viewport or Friendly Error Card */}
      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        {error && !runtime ? (
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 20,
            }}
          >
            <div
              style={{
                width: "100%",
                maxWidth: 400,
                borderRadius: 16,
                padding: 22,
                textAlign: "center",
                background: "#161b22",
                border: "0.5px solid rgba(240, 246, 252, 0.12)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
              }}
            >
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 999,
                  marginBottom: 12,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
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

              <div style={{ fontSize: 15, fontWeight: 650, color: "#f0f6fc" }}>
                {isNotAllowed
                  ? `${ownerName} 尚未为你开启远程调试权限`
                  : isPeerOffline
                    ? `暂时无法连接到 ${ownerName} 的设备`
                    : "获取远程终端日志失败"}
              </div>

              <p style={{ margin: "8px 0 0", fontSize: 12.5, lineHeight: 1.6, color: "#8b949e" }}>
                {isNotAllowed ? (
                  <>
                    请让 <strong style={{ color: "#e6edf3" }}>{ownerName}</strong> 在其 3pace 客户端中打开
                    「<strong style={{ color: "#e6edf3" }}>通讯录 → 好友</strong>」，找到你的名片，并开启
                    「<strong style={{ color: "#e6edf3" }}>允许远程调试本机 Bot</strong>」开关。
                  </>
                ) : isPeerOffline ? (
                  <>
                    请确认 <strong style={{ color: "#e6edf3" }}>{ownerName}</strong> 的 3pace 处于在线状态；
                    若已在线仍无法查看，请确认对方已开启「允许远程调试本机 Bot」。
                  </>
                ) : (
                  error.message
                )}
              </p>

              <button
                type="button"
                disabled={loading}
                onClick={() => void fetchSnapshot({ silent: false })}
                className="tp-tap"
                style={{
                  marginTop: 16,
                  height: 36,
                  minHeight: 36,
                  padding: "0 16px",
                  borderRadius: 10,
                  border: "0.5px solid rgba(240, 246, 252, 0.18)",
                  background: "rgba(240, 246, 252, 0.08)",
                  color: "#f0f6fc",
                  fontSize: 12.5,
                  fontWeight: 550,
                  gap: 6,
                  opacity: loading ? 0.55 : 1,
                }}
              >
                <RefreshCw size={13} className={loading ? "animate-spin" : undefined} />
                <span>重试连接</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {error && runtime ? (
              <div
                style={{
                  flexShrink: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "6px 14px",
                  fontSize: 11.5,
                  background: "rgba(210, 153, 34, 0.12)",
                  borderBottom: "0.5px solid rgba(210, 153, 34, 0.28)",
                  color: "#e3b341",
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  轮询异常：{error.message}（保留上次快照）
                </span>
                <button
                  type="button"
                  onClick={() => void fetchSnapshot({ silent: false })}
                  style={{
                    flexShrink: 0,
                    border: "none",
                    background: "transparent",
                    color: "#e3b341",
                    fontSize: 11.5,
                    fontWeight: 600,
                    textDecoration: "underline",
                    cursor: "pointer",
                  }}
                >
                  重试
                </button>
              </div>
            ) : null}

            <div
              ref={terminalRef}
              onScroll={handleTerminalScroll}
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                WebkitOverflowScrolling: "touch",
                padding: "12px 12px",
                background: "#0d1117",
                color: "#c9d1d9",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                fontSize: 11.5,
                lineHeight: 1.6,
                userSelect: "text",
                WebkitUserSelect: "text",
              }}
            >
              {loading && !runtime ? (
                <div
                  style={{
                    height: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                    color: "#8b949e",
                  }}
                >
                  <Loader2 size={14} className="animate-spin" />
                  <span>正在通过 P2P 拉取 {bot.name} 的运行终端快照…</span>
                </div>
              ) : terminalLines.length > 0 || commandEntries.length > 0 ? (
                <>
                  {terminalLines.length > 0 ? (
                    <pre
                      style={{
                        margin: 0,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        fontFamily: "inherit",
                      }}
                    >
                      {terminalLines.map((line, idx) => (
                        <div key={idx} style={{ display: "flex", gap: 10 }}>
                          <span
                            className="tp-tabular"
                            style={{
                              width: 26,
                              flexShrink: 0,
                              textAlign: "right",
                              color: "#484f58",
                              userSelect: "none",
                              WebkitUserSelect: "none",
                            }}
                          >
                            {idx + 1}
                          </span>
                          <span style={{ flex: 1, minWidth: 0 }}>{line}</span>
                        </div>
                      ))}
                    </pre>
                  ) : null}

                  {commandEntries.length > 0 ? (
                    <div
                      style={{
                        marginTop: terminalLines.length > 0 ? 12 : 0,
                        paddingTop: terminalLines.length > 0 ? 10 : 0,
                        borderTop:
                          terminalLines.length > 0
                            ? "0.5px dashed rgba(240, 246, 252, 0.14)"
                            : "none",
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      {commandEntries.map((entry) => (
                        <div
                          key={entry.id}
                          style={{
                            borderRadius: 10,
                            padding: "8px 10px",
                            background: "rgba(22, 27, 34, 0.85)",
                            border:
                              entry.status === "pending_approval"
                                ? "0.5px solid rgba(210, 153, 34, 0.4)"
                                : entry.status === "error"
                                  ? "0.5px solid rgba(248, 81, 73, 0.35)"
                                  : "0.5px solid rgba(240, 246, 252, 0.1)",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                            }}
                          >
                            <span style={{ color: "#79c0ff", fontWeight: 600 }}>
                              $ {entry.command}
                            </span>
                            {entry.status === "running" ? (
                              <span
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 4,
                                  fontSize: 10.5,
                                  color: "#8b949e",
                                }}
                              >
                                <Loader2 size={10} className="animate-spin" />
                                <span>执行中</span>
                              </span>
                            ) : entry.status === "pending_approval" ? (
                              <span
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 4,
                                  fontSize: 10.5,
                                  color: "#e3b341",
                                  fontWeight: 600,
                                }}
                              >
                                <Clock size={10.5} />
                                <span>等待审批</span>
                              </span>
                            ) : entry.status === "done" ? (
                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 10.5,
                                  color:
                                    entry.exitCode && entry.exitCode !== 0 ? "#ff7b72" : "#56d364",
                                }}
                              >
                                exit {entry.exitCode ?? 0}
                              </span>
                            ) : (
                              <span style={{ fontSize: 10.5, color: "#ff7b72" }}>失败</span>
                            )}
                          </div>

                          {entry.status === "pending_approval" ? (
                            <div
                              style={{
                                marginTop: 6,
                                padding: "6px 8px",
                                borderRadius: 7,
                                background: "rgba(210, 153, 34, 0.12)",
                                color: "#e3b341",
                                fontSize: 11,
                                lineHeight: 1.5,
                                fontFamily:
                                  '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
                              }}
                            >
                              {entry.message ||
                                `已提交审批请求，需等待 ${ownerName} 同意后才会在对方本机执行`}
                            </div>
                          ) : entry.status === "error" ? (
                            <div
                              style={{
                                marginTop: 5,
                                color: "#ff7b72",
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                              }}
                            >
                              {entry.message}
                            </div>
                          ) : entry.output ? (
                            <pre
                              style={{
                                margin: "6px 0 0",
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                                fontFamily: "inherit",
                                color: "#c9d1d9",
                              }}
                            >
                              {entry.output}
                            </pre>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : (
                <div
                  style={{
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    textAlign: "center",
                    color: "#6e7681",
                    padding: "0 16px",
                  }}
                >
                  <Terminal size={20} strokeWidth={1.6} />
                  <span style={{ fontSize: 12.5, color: "#8b949e" }}>暂无终端输出日志</span>
                  <span style={{ fontSize: 11.5 }}>
                    {isBusy
                      ? `${bot.name} 正在执行中，日志输出将每 2.5 秒自动刷新`
                      : `${bot.name} 当前空闲，运行命令或工具时的终端输出会实时显示在此`}
                  </span>
                </div>
              )}
            </div>

            {!pinnedToBottom && terminalLines.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setPinnedToBottom(true);
                  if (terminalRef.current) {
                    terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
                  }
                }}
                className="tp-tap"
                style={{
                  position: "absolute",
                  right: 14,
                  bottom: 12,
                  height: 30,
                  minHeight: 30,
                  padding: "0 12px",
                  borderRadius: 999,
                  background: "#21262d",
                  border: "0.5px solid rgba(240, 246, 252, 0.2)",
                  color: "#f0f6fc",
                  fontSize: 11.5,
                  fontWeight: 550,
                  gap: 4,
                  boxShadow: "0 6px 18px rgba(0,0,0,0.45)",
                }}
              >
                <ArrowDown size={12} />
                <span>回到底部</span>
              </button>
            ) : null}
          </>
        )}
      </div>

      {/* Dark Terminal Command Input Bar */}
      {!isNotAllowed ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleExecCommand();
          }}
          style={{
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 12px",
            background: "#12171e",
            borderTop: "0.5px solid rgba(240, 246, 252, 0.12)",
          }}
        >
          <span
            style={{
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
              fontSize: 13,
              fontWeight: 700,
              color: "#56d364",
              flexShrink: 0,
              userSelect: "none",
            }}
          >
            $
          </span>
          <input
            type="text"
            value={cmdInput}
            disabled={executingCmd}
            onChange={(e) => setCmdInput(e.target.value)}
            placeholder="输入命令执行…"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            style={{
              flex: 1,
              minWidth: 0,
              height: 34,
              padding: "0 10px",
              borderRadius: 9,
              border: "0.5px solid rgba(240, 246, 252, 0.14)",
              background: "#0d1117",
              color: "#e6edf3",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
              fontSize: 12.5,
              outline: "none",
            }}
          />
          <button
            type="submit"
            disabled={executingCmd || !cmdInput.trim()}
            className="tp-tap"
            aria-label="发送命令"
            style={{
              height: 34,
              minHeight: 34,
              padding: "0 12px",
              borderRadius: 9,
              border: "0.5px solid rgba(88, 166, 255, 0.4)",
              background: executingCmd || !cmdInput.trim() ? "rgba(56, 139, 253, 0.2)" : "#238636",
              color: "#ffffff",
              fontSize: 12,
              fontWeight: 600,
              gap: 5,
              opacity: executingCmd || !cmdInput.trim() ? 0.55 : 1,
              flexShrink: 0,
            }}
          >
            {executingCmd ? <Loader2 size={12.5} className="animate-spin" /> : <Send size={12} />}
            <span>发送</span>
          </button>
        </form>
      ) : null}

      {/* Footer Status Bar */}
      <div
        className="tp-tabular"
        style={{
          flexShrink: 0,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "8px 14px",
          fontSize: 11,
          color: "#8b949e",
          background: "#161b22",
          borderTop: "0.5px solid rgba(240, 246, 252, 0.1)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span>阶段：{runtime?.turnPhase || (isBusy ? "running" : "idle")}</span>
          <span>进程：{runtime?.activeProcessCount ?? 0}</span>
          <span>行数：{terminalLines.length}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span>{paused ? "已暂停" : "2.5s 刷新"}</span>
          <span>{formatTime(runtime?.fetchedAt)}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
