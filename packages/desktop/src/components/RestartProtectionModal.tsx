import { cn } from "@3pace/ui";
import {
  AlertTriangle,
  Clock,
  Cpu,
  Layers,
  Loader2,
  Repeat,
  RotateCw,
  ShieldAlert,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi, type RuntimeActiveJobsResponse } from "../lib/api.ts";

export interface RestartProtectionModalProps {
  open: boolean;
  activeJobs: RuntimeActiveJobsResponse | null;
  onClose: () => void;
  onProceedRestart: () => Promise<void> | void;
}

export function RestartProtectionModal({
  open,
  activeJobs,
  onClose,
  onProceedRestart,
}: RestartProtectionModalProps) {
  const [busyMode, setBusyMode] = useState<"wait_round" | "checkpoint_now" | null>(null);
  const [waitingForSafe, setWaitingForSafe] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      setBusyMode(null);
      setWaitingForSafe(false);
      setStatusMessage(null);
      setError(null);
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    }
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  const loops = activeJobs?.activeLoops ?? [];
  const taskLines = activeJobs?.activeTaskLines ?? [];
  const runs = activeJobs?.activeRuns ?? [];
  const totalCount = loops.length + taskLines.length + runs.length;

  const handleWaitRound = async () => {
    if (busyMode) return;
    setBusyMode("wait_round");
    setError(null);
    try {
      const res = await desktopApi.prepareRuntimeRestart("wait_round");
      if (!res.ok) {
        setError(res.error || "设置等待本轮结束失败，请重试");
        setBusyMode(null);
        return;
      }
      setWaitingForSafe(true);
      setStatusMessage(res.message || "已标记等待本轮任务结束，完成后将自动重启…");
      pollTimerRef.current = window.setInterval(() => {
        void desktopApi.fetchRuntimeActiveJobs().then((next) => {
          if (next.safeToRestart) {
            if (pollTimerRef.current !== null) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setStatusMessage("本轮任务已安全收尾，正在重启更新…");
            void Promise.resolve(onProceedRestart());
          }
        });
      }, 1500);
    } catch {
      setError("请求服务失败，请重试");
      setBusyMode(null);
    }
  };

  const handleCheckpointNow = async () => {
    if (busyMode) return;
    setBusyMode("checkpoint_now");
    setError(null);
    setStatusMessage("正在保存运行断点并准备自动续跑…");
    try {
      const res = await desktopApi.prepareRuntimeRestart("checkpoint_now");
      if (!res.ok) {
        setError(res.error || "保存断点失败，请重试");
        setBusyMode(null);
        setStatusMessage(null);
        return;
      }
      setStatusMessage("断点已保存，正在立即重启…");
      await Promise.resolve(onProceedRestart());
    } catch {
      setError("保存断点请求失败，请重试");
      setBusyMode(null);
      setStatusMessage(null);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="重启前任务保护"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[4px]"
      onClick={() => {
        if (!busyMode) onClose();
      }}
    >
      <div
        className="flex w-full max-w-[460px] flex-col overflow-hidden rounded-[18px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-popover)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-start justify-between gap-3 px-5 pt-4 pb-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-start gap-2.5">
            <span
              className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]"
              style={{
                background: "rgba(217, 119, 6, 0.12)",
                color: "#d97706",
              }}
            >
              <ShieldAlert size={16} strokeWidth={2} />
            </span>
            <div>
              <h3 className="m-0 text-[15px] font-semibold text-[var(--ink-primary)]">
                检测到正在运行的后台任务
              </h3>
              <p className="mt-0.5 mb-0 text-[12px] leading-[1.45] text-[var(--ink-tertiary)]">
                当前共有 {Math.max(1, totalCount)} 项活跃任务，直接重启可能中断进度。请选择重启保护策略：
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={Boolean(busyMode && !waitingForSafe)}
            aria-label="关闭"
            onClick={onClose}
            className="tp-icon-btn shrink-0"
            style={{ width: 26, height: 26 }}
          >
            <X size={14} />
          </button>
        </div>

        {/* Active Jobs List */}
        <div className="flex max-h-[240px] flex-col gap-2 overflow-y-auto px-5 py-3.5">
          {loops.map((loop) => (
            <div
              key={`loop-${loop.id}`}
              className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Repeat size={13} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                  {loop.title || loop.goalPrompt || "持续循环任务"}
                </span>
              </div>
              <span className="tp-tabular shrink-0 text-[11px] text-[var(--ink-tertiary)]">
                {loop.currentRound !== undefined
                  ? `第 ${loop.currentRound}${loop.maxRounds ? `/${loop.maxRounds}` : ""} 轮`
                  : loop.status || "运行中"}
              </span>
            </div>
          ))}

          {taskLines.map((tl) => (
            <div
              key={`tl-${tl.id}`}
              className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Layers size={13} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                  {tl.title || `任务线 ${tl.id.slice(0, 8)}`}
                </span>
              </div>
              <span className="shrink-0 text-[11px] text-[var(--ink-tertiary)]">
                {tl.phase || tl.status || "执行中"}
              </span>
            </div>
          ))}

          {runs.map((run, idx) => (
            <div
              key={`run-${run.id ?? run.botId ?? idx}`}
              className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Cpu size={13} className="shrink-0 text-[var(--ink-secondary)]" />
                <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                  {run.label || run.botName || "活跃 AI 会话"}
                </span>
              </div>
              <span className="shrink-0 text-[11px] text-[var(--ink-tertiary)]">运行中</span>
            </div>
          ))}

          {totalCount === 0 ? (
            <div
              className="flex items-center gap-2 rounded-[10px] px-3 py-2.5 text-[12px] text-[var(--ink-secondary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <AlertTriangle size={13} className="shrink-0 text-amber-500" />
              <span>服务端报告仍有未落盘的活跃任务。</span>
            </div>
          ) : null}

          {statusMessage ? (
            <div
              className="mt-1 flex items-center gap-2 rounded-[10px] px-3 py-2 text-[12px] text-[var(--ink-primary)]"
              style={{
                background: "color-mix(in srgb, var(--ink-primary) 6%, var(--bg-subtle))",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Loader2 size={13} className="shrink-0 animate-spin" />
              <span>{statusMessage}</span>
            </div>
          ) : null}

          {error ? <div className="px-1 text-[11.5px] text-red-500">{error}</div> : null}
        </div>

        {/* Actions */}
        <div
          className="flex flex-col gap-2 px-5 py-3.5"
          style={{
            background: "var(--bg-subtle)",
            borderTop: "0.5px solid var(--edge-hairline)",
          }}
        >
          <button
            type="button"
            disabled={Boolean(busyMode)}
            onClick={() => void handleCheckpointNow()}
            className={cn(
              "tp-press flex h-9 w-full items-center justify-center gap-2 rounded-[10px] border-0 bg-[var(--ink-primary)] px-3.5 text-[12.5px] font-medium text-[var(--bg-canvas)] transition-opacity",
              busyMode ? "cursor-not-allowed opacity-55" : "cursor-pointer hover:opacity-90",
            )}
          >
            {busyMode === "checkpoint_now" ? (
              <Loader2 size={13.5} className="animate-spin" />
            ) : (
              <RotateCw size={13.5} strokeWidth={2} />
            )}
            <span>保存断点立即重启并自动续跑</span>
          </button>

          <button
            type="button"
            disabled={Boolean(busyMode)}
            onClick={() => void handleWaitRound()}
            className={cn(
              "tp-press flex h-9 w-full items-center justify-center gap-2 rounded-[10px] px-3.5 text-[12.5px] font-medium text-[var(--ink-primary)] transition-colors",
              busyMode ? "cursor-not-allowed opacity-55" : "cursor-pointer hover:bg-[var(--bg-hover)]",
            )}
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-strong)",
            }}
          >
            {busyMode === "wait_round" ? (
              <Loader2 size={13.5} className="animate-spin" />
            ) : (
              <Clock size={13.5} strokeWidth={2} />
            )}
            <span>等待本轮结束重启</span>
          </button>

          <button
            type="button"
            disabled={busyMode === "checkpoint_now"}
            onClick={onClose}
            className="tp-press mt-0.5 h-7 w-full rounded-[8px] border-0 bg-transparent text-[11.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
          >
            {waitingForSafe ? "取消等待" : "暂不重启"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
