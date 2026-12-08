import type { Bot, RemoteBotRuntimeSnapshot } from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Terminal,
  WifiOff,
  Wrench,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";

export interface RemoteBotDebugModalProps {
  bot: Bot | null | undefined;
  open: boolean;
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

export function RemoteBotDebugModal({ bot, open, onClose }: RemoteBotDebugModalProps) {
  const [runtime, setRuntime] = useState<RemoteBotRuntimeSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [paused, setPaused] = useState(false);
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const terminalRef = useRef<HTMLDivElement | null>(null);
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
    [bot?.id],
  );

  // Reset state when modal opens for a bot
  useEffect(() => {
    if (!open || !bot?.id) {
      setRuntime(null);
      setError(null);
      setNotice(null);
      setPaused(false);
      setPinnedToBottom(true);
      return;
    }
    void fetchSnapshot({ silent: false });
  }, [open, bot?.id, fetchSnapshot]);

  // Poll every 2.5 seconds while open and not paused
  useEffect(() => {
    if (!open || !bot?.id || paused) return;
    const timer = window.setInterval(() => {
      void fetchSnapshot({ silent: true });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open, bot?.id, paused, fetchSnapshot]);

  // Escape key closes modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Auto-scroll to bottom when pinned and terminal lines update
  const lineCount = runtime?.recentTerminalLines?.length ?? 0;
  const lastLine = lineCount > 0 ? runtime?.recentTerminalLines[lineCount - 1] : "";
  useEffect(() => {
    if (!pinnedToBottom) return;
    const el = terminalRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [pinnedToBottom, lineCount, lastLine]);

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
      const res = await desktopApi.stopBotRemoteTurn(bot.id);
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
          width: "min(92vw, 880px)",
          height: "min(80vh, 640px)",
          background: "#0d1117",
          color: "#e6edf3",
          border: "0.5px solid rgba(240, 246, 252, 0.14)",
          borderRadius: 18,
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.55)",
        }}
      >
        {/* Header */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-3"
          style={{
            background: "#161b22",
            borderBottom: "0.5px solid rgba(240, 246, 252, 0.1)",
          }}
        >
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

          <div className="flex shrink-0 items-center gap-1.5">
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

            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchSnapshot({ silent: false })}
              title="立即刷新终端快照"
              className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[8px] px-2.5 text-[11.5px] font-medium text-[#c9d1d9] transition-colors hover:bg-white/10 disabled:opacity-50"
              style={{
                background: "rgba(240, 246, 252, 0.06)",
                border: "0.5px solid rgba(240, 246, 252, 0.12)",
              }}
            >
              <RefreshCw size={11.5} className={loading ? "animate-spin" : ""} />
              <span>刷新</span>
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
              aria-label="关闭远程终端"
              onClick={onClose}
              className="tp-press ml-1 flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[8px] text-[#8b949e] transition-colors hover:bg-white/10 hover:text-[#f0f6fc]"
            >
              <X size={15} />
            </button>
          </div>
        </div>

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
          {error && !runtime ? (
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
                      「<strong className="text-[#e6edf3]">通讯录 → 好友</strong>」，找到你的名片，并在底部权限区开启
                      「<strong className="text-[#e6edf3]">允许远程调试本机 Bot</strong>」开关。
                    </>
                  ) : isPeerOffline ? (
                    <>
                      请确认 <strong className="text-[#e6edf3]">{ownerName}</strong> 的 3pace 处于在线状态；
                      若已在线仍无法查看，请确认对方已在「通讯录 → 好友」中为你开启「允许远程调试本机 Bot」。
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
                {loading && !runtime ? (
                  <div className="flex h-full items-center justify-center gap-2 text-[#8b949e]">
                    <Loader2 size={14} className="animate-spin" />
                    <span>正在通过 P2P 拉取 {bot.name} 的运行终端快照…</span>
                  </div>
                ) : terminalLines.length > 0 ? (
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
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center text-[#6e7681]">
                    <Terminal size={20} strokeWidth={1.6} />
                    <span className="text-[12.5px] text-[#8b949e]">暂无终端输出日志</span>
                    <span className="text-[11.5px]">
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
                  className="tp-press absolute right-4 bottom-3 inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium text-[#f0f6fc] shadow-md transition-colors hover:bg-[#30363d]"
                  style={{
                    background: "#21262d",
                    border: "0.5px solid rgba(240, 246, 252, 0.18)",
                  }}
                >
                  <ArrowDown size={11.5} />
                  <span>回到底部</span>
                </button>
              ) : null}
            </>
          )}
        </div>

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
            <span>活跃进程：{runtime?.activeProcessCount ?? 0}</span>
            <span>日志行数：{terminalLines.length}</span>
          </div>
          <div className="flex items-center gap-3">
            <span>{paused ? "自动刷新已暂停" : "每 2.5s 自动刷新"}</span>
            <span>上次同步：{formatTime(runtime?.fetchedAt)}</span>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
