import React, { useEffect, useMemo, useRef, useState } from "react";
import type { LiveTaskBlindResult, LiveTaskCardPayload, WorkflowExecutionMode } from "@3pace/shared";
import {
  AlertCircle,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Eye,
  Loader2,
  Plus,
  Square,
  X,
} from "lucide-react";

const MODE_LABELS: Record<WorkflowExecutionMode, string> = {
  solo: "自己做",
  parallel: "并行派单",
  self_claim: "自领任务",
  blind: "盲选",
};

const PHASE_LABELS: Record<LiveTaskCardPayload["phase"], string> = {
  proposed: "待开工",
  awaiting_approval: "待确认方案",
  dispatching: "正在派单",
  running: "执行中",
  summarizing: "汇总结果中",
  completed: "已完成",
  cancelled: "已中断",
};

function formatSilentDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  if (sec < 60) return `${sec}s`;
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  if (hrs > 0) {
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

export function parseWaveStepTitle(title: string): { waveLabel: string | null; cleanTitle: string } {
  const safeTitle = title ?? "";
  const m = /^\[\s*(Wave\s*\d+[^\]]*)\s*\]\s*(.*)$/i.exec(safeTitle.trim());
  if (!m) return { waveLabel: null, cleanTitle: safeTitle };
  const waveLabel = (m[1] ?? "").replace(/\s+/g, " ").trim();
  const rest = (m[2] ?? "").trim();
  return { waveLabel, cleanTitle: rest || safeTitle };
}

export function isTaskCardConfirmed(card?: LiveTaskCardPayload | null, bodyText?: string): boolean {
  if (!card) return false;
  const hasSteps = Boolean(card.steps && card.steps.length > 0);
  const hasWorkers = Boolean(card.workers && card.workers.length > 0);
  const hasClaimTasks = Boolean(card.claimPool?.tasks && card.claimPool.tasks.length > 0);
  const hasBlind = Boolean(card.blindResult?.rankings && card.blindResult.rankings.length > 0);
  const hasText = Boolean(bodyText && bodyText.trim().length > 0);
  if (hasSteps || hasWorkers || hasClaimTasks || hasBlind || hasText) return true;
  if (card.phase === "completed" || card.phase === "running" || card.phase === "summarizing") {
    return true;
  }
  return false;
}

function StatusGlyph({ status }: { status: "pending" | "running" | "claimed" | "done" | "failed" | "blocked" | "idle" }) {
  if (status === "done") {
    return <CheckCircle2 size={13} strokeWidth={1.9} style={{ color: "var(--status-online, #16A34A)", flexShrink: 0 }} />;
  }
  if (status === "running" || status === "claimed") {
    return <Loader2 size={13} strokeWidth={2} className="animate-spin" style={{ color: "var(--m-ink)", flexShrink: 0 }} />;
  }
  if (status === "failed") {
    return <AlertCircle size={13} strokeWidth={1.9} style={{ color: "var(--status-danger, #DC2626)", flexShrink: 0 }} />;
  }
  if (status === "blocked") {
    return <AlertCircle size={13} strokeWidth={1.9} style={{ color: "var(--status-warning, #D97706)", flexShrink: 0 }} />;
  }
  return <Circle size={12} strokeWidth={1.7} style={{ color: "var(--m-ink-muted)", flexShrink: 0 }} />;
}

interface BlindContenderView {
  workerId: string;
  anonLabel: string;
  role: string;
  model: string;
  score?: number;
  comment?: string;
  output: string;
  durationMs?: number;
}

export type TaskCardActionResult = { ok: boolean; error?: string };

export interface MobileLiveTaskCardProps {
  card: LiveTaskCardPayload;
  bots?: Array<{ id: string; name: string }>;
  onApprove?: (taskLineId: string) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onCancel?: (taskLineId: string) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onStop?: (taskLineId: string) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onAddTask?: (
    taskLineId: string,
    payload: { title: string; assigneeBotId?: string; description?: string },
  ) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onAdoptBlind?: (taskLineId: string, workerId: string) => Promise<boolean> | boolean | void;
  onSaveBlindReference?: (taskLineId: string) => Promise<{ ok: boolean; error?: string } | boolean | void>;
}

export function MobileLiveTaskCard({
  card: rawCard,
  bots = [],
  onApprove,
  onCancel,
  onStop,
  onAddTask,
  onAdoptBlind,
  onSaveBlindReference,
}: MobileLiveTaskCardProps) {
  const isStaleZombie =
    rawCard.phase !== "completed" &&
    rawCard.phase !== "cancelled" &&
    rawCard.phase !== "awaiting_approval" &&
    Date.now() - (rawCard.updatedAt || rawCard.startedAt || 0) > 30 * 60_000;
  const card: LiveTaskCardPayload = isStaleZombie ? { ...rawCard, phase: "completed" } : rawCard;
  const [busyAction, setBusyAction] = useState<"approve" | "cancel" | "stop" | "adopt" | "save_ref" | "add_task" | null>(null);
  const [localResolved, setLocalResolved] = useState<"approved" | "cancelled" | "stopped" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [localWinnerId, setLocalWinnerId] = useState<string | null>(null);
  const [localSavedRef, setLocalSavedRef] = useState<boolean>(false);
  const [expanded, setExpanded] = useState(
    card.phase === "awaiting_approval" || card.phase === "proposed",
  );
  const prevPhaseRef = useRef(card.phase);
  useEffect(() => {
    if (prevPhaseRef.current !== "completed" && card.phase === "completed") {
      setExpanded(false);
    } else if (
      prevPhaseRef.current !== "awaiting_approval" &&
      card.phase === "awaiting_approval"
    ) {
      setExpanded(true);
    }
    prevPhaseRef.current = card.phase;
  }, [card.phase]);
  const [blindSheetOpen, setBlindSheetOpen] = useState(false);
  const [activeContenderIdx, setActiveContenderIdx] = useState(0);
  const [addTaskOpen, setAddTaskOpen] = useState(false);
  const [addTaskTitle, setAddTaskTitle] = useState("");
  const [addTaskAssigneeId, setAddTaskAssigneeId] = useState<string>("");
  const [addTaskNotice, setAddTaskNotice] = useState<string | null>(null);

  const steps = card.steps ?? [];
  const workers = card.workers ?? [];
  const claimTasks = card.claimPool?.tasks ?? [];
  const rankings = card.blindResult?.rankings ?? [];

  const blindContenders = useMemo<BlindContenderView[]>(() => {
    if (card.mode !== "blind" && rankings.length === 0) return [];
    const workerMap = new Map(workers.map((w) => [w.id, w]));
    if (rankings.length > 0) {
      return rankings.map((r, idx) => {
        const w = workerMap.get(r.workerId);
        return {
          workerId: r.workerId,
          anonLabel: `方案 ${String.fromCharCode(65 + idx)}`,
          role: r.role || w?.role || `候选 ${idx + 1}`,
          model: r.model || w?.model || "",
          score: r.score,
          comment: r.comment,
          output: (r.output || w?.output || w?.summary || "").trim(),
          durationMs: r.durationMs,
        };
      });
    }
    return workers
      .filter((w) => Boolean(w.output || w.summary || w.status === "done"))
      .map((w, idx) => ({
        workerId: w.id,
        anonLabel: `方案 ${String.fromCharCode(65 + idx)}`,
        role: w.role,
        model: w.model,
        output: (w.output || w.summary || "").trim(),
      }));
  }, [card.mode, rankings, workers]);

  const effectiveWinnerId = localWinnerId ?? card.blindResult?.winnerWorkerId ?? null;
  const isSavedReference = localSavedRef || Boolean(card.blindResult?.savedAsReference);
  const isRevealed = Boolean(effectiveWinnerId);

  const totalCount = steps.length || workers.length || claimTasks.length;
  const doneCount =
    steps.length > 0
      ? steps.filter((s) => s.status === "done").length
      : workers.length > 0
        ? workers.filter((w) => w.status === "done").length
        : claimTasks.filter((t) => t.status === "done").length;
  const isInterrupted =
    localResolved === "cancelled" ||
    localResolved === "stopped" ||
    card.phase === "cancelled" ||
    (card.phase === "completed" && totalCount > 0 && doneCount < totalCount);

  const isAwaiting = card.phase === "awaiting_approval" && localResolved === null;
  const isActive =
    (card.phase === "dispatching" || card.phase === "running" || card.phase === "summarizing") &&
    localResolved !== "stopped" &&
    localResolved !== "cancelled";

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!isActive) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isActive]);

  const lastActivityTs = useMemo(() => {
    let latest = card.updatedAt || card.startedAt || 0;
    for (const st of steps) {
      if ((st.completedAt ?? 0) > latest) latest = st.completedAt ?? latest;
      if ((st.startedAt ?? 0) > latest) latest = st.startedAt ?? latest;
      for (const tc of st.toolCalls ?? []) {
        const tcExt = tc as { finishedAt?: number; startedAt?: number };
        const ts = tcExt.finishedAt ?? tcExt.startedAt ?? 0;
        if (ts > latest) latest = ts;
      }
    }
    for (const w of workers) {
      const wExt = w as { updatedAt?: number; startedAt?: number; completedAt?: number };
      const wTs = wExt.updatedAt ?? wExt.completedAt ?? wExt.startedAt ?? 0;
      if (wTs > latest) latest = wTs;
      for (const tc of w.toolCalls ?? []) {
        const tcExt = tc as { finishedAt?: number; startedAt?: number };
        const ts = tcExt.finishedAt ?? tcExt.startedAt ?? 0;
        if (ts > latest) latest = ts;
      }
    }
    return latest;
  }, [card.updatedAt, card.startedAt, steps, workers]);

  const silentSec = useMemo(() => {
    if (!isActive || lastActivityTs <= 0) return 0;
    return Math.max(0, Math.floor((nowMs - lastActivityTs) / 1000));
  }, [isActive, lastActivityTs, nowMs]);

  const elapsedSec = useMemo(() => {
    if (!isActive) return 0;
    const baseTs = card.startedAt || card.updatedAt || 0;
    if (baseTs <= 0) return 0;
    return Math.max(0, Math.floor((nowMs - baseTs) / 1000));
  }, [isActive, card.startedAt, card.updatedAt, nowMs]);

  const phaseText = isInterrupted
    ? "已中断"
    : localResolved === "approved" && card.phase === "awaiting_approval"
      ? "已确认，准备执行"
      : PHASE_LABELS[card.phase];

  const activeActionLabel = useMemo(() => {
    const runningStep = steps.find((s) => s.status === "running");
    if (runningStep) {
      const parsed = parseWaveStepTitle(runningStep.title);
      if (parsed.cleanTitle.trim()) return parsed.cleanTitle.trim();
    }
    const runningWorker = workers.find((w) => w.status === "running");
    if (runningWorker) {
      const label = (runningWorker.summary || runningWorker.task || runningWorker.role || "").trim();
      if (label) return label;
    }
    const claimedTask = claimTasks.find((t) => t.status === "claimed");
    if (claimedTask && (claimedTask.title ?? "").trim()) {
      return (claimedTask.title ?? "").trim();
    }
    return (card.title ?? "").trim() || phaseText;
  }, [steps, workers, claimTasks, card.title, phaseText]);

  const hasRunningTool = useMemo(() => {
    if (!isActive) return false;
    for (const st of steps) {
      if (st.toolCalls?.some((tc) => tc.status === "running")) return true;
    }
    for (const w of workers) {
      if (w.toolCalls?.some((tc) => tc.status === "running")) return true;
    }
    return false;
  }, [isActive, steps, workers]);

  const handleApprove = async () => {
    if (!onApprove || busyAction) return;
    setBusyAction("approve");
    setActionError(null);
    try {
      const res = await onApprove(card.taskLineId);
      if (res?.ok === true) {
        setLocalResolved("approved");
      } else {
        setActionError(res?.error || "确认启动失败，请重试");
      }
    } catch {
      setActionError("网络异常，确认启动失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async () => {
    if (!onCancel || busyAction) return;
    setBusyAction("cancel");
    setActionError(null);
    try {
      const res = await onCancel(card.taskLineId);
      if (res?.ok === true) {
        setLocalResolved("cancelled");
      } else {
        setActionError(res?.error || "取消任务失败，请重试");
      }
    } catch {
      setActionError("网络异常，取消任务失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleStop = async () => {
    if (!onStop || busyAction) return;
    setBusyAction("stop");
    setActionError(null);
    try {
      const res = await onStop(card.taskLineId);
      if (res?.ok === true) {
        setLocalResolved("stopped");
      } else {
        setActionError(res?.error || "停止任务失败，请重试");
      }
    } catch {
      setActionError("网络异常，停止任务失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleAdopt = async (workerId: string) => {
    if (!onAdoptBlind || busyAction) return;
    setBusyAction("adopt");
    try {
      const ok = await onAdoptBlind(card.taskLineId, workerId);
      if (ok !== false) {
        setLocalWinnerId(workerId);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveReference = async () => {
    if (!onSaveBlindReference || busyAction || isSavedReference) return;
    setBusyAction("save_ref");
    try {
      const res = await onSaveBlindReference(card.taskLineId);
      if (res === true || (res && typeof res === "object" && res.ok)) {
        setLocalSavedRef(true);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddTaskSubmit = async () => {
    if (!onAddTask || busyAction) return;
    const trimmed = (addTaskTitle ?? "").trim();
    if (!trimmed) return;
    setBusyAction("add_task");
    setActionError(null);
    try {
      const res = await onAddTask(card.taskLineId, {
        title: trimmed,
        ...(addTaskAssigneeId ? { assigneeBotId: addTaskAssigneeId } : {}),
      });
      if (res?.ok === true) {
        setAddTaskTitle("");
        setAddTaskAssigneeId("");
        setAddTaskOpen(false);
        setAddTaskNotice(`已追加：${trimmed}`);
        window.setTimeout(() => setAddTaskNotice(null), 2400);
      } else {
        setActionError(res?.error || "追加任务失败，请重试");
      }
    } catch {
      setActionError("网络异常，追加任务失败");
    } finally {
      setBusyAction(null);
    }
  };

  const activeContender = blindContenders[activeContenderIdx] ?? blindContenders[0] ?? null;

  const isCompletedClean = card.phase === "completed" && !isInterrupted;
  const activeTimingLabel = !isActive
    ? null
    : silentSec >= 20
      ? hasRunningTool
        ? `脚本执行中 · 已运行 ${formatSilentDuration(silentSec)}`
        : `已静默 ${formatSilentDuration(silentSec)}`
      : elapsedSec >= 1
        ? formatSilentDuration(elapsedSec)
        : null;

  return (
    <>
      <div
        className="tp-action-card"
        style={{
          width: "100%",
          padding: expanded || isAwaiting ? "9px 12px" : "8px 11px",
          borderRadius: 14,
          border: "0.5px solid rgba(15, 23, 42, 0.08)",
          background: "#FFFFFF",
          display: "flex",
          flexDirection: "column",
          gap: expanded || isAwaiting ? 8 : 0,
        }}
      >
        {/* Single-Line Pure-White Unified Header Row */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 22 }}>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            style={{
              flex: 1,
              minWidth: 0,
              border: "none",
              background: "transparent",
              padding: 0,
              display: "flex",
              alignItems: "center",
              gap: 7,
              textAlign: "left",
              cursor: "pointer",
            }}
          >
            {isInterrupted ? (
              <span
                style={{
                  width: 6.5,
                  height: 6.5,
                  borderRadius: 999,
                  background: "#A1A1AA",
                  flexShrink: 0,
                }}
              />
            ) : isCompletedClean ? (
              <CheckCircle2 size={13.5} strokeWidth={2} style={{ color: "#16A34A", flexShrink: 0 }} />
            ) : isActive ? (
              <span
                aria-hidden="true"
                style={{
                  width: 6.5,
                  height: 6.5,
                  borderRadius: 999,
                  background: "#18181B",
                  animation: "tp-m-live-pulse 2.2s ease-in-out infinite",
                  flexShrink: 0,
                }}
              />
            ) : (
              <span
                style={{
                  width: 6.5,
                  height: 6.5,
                  borderRadius: 999,
                  background: isAwaiting ? "#18181B" : "#A1A1AA",
                  flexShrink: 0,
                }}
              />
            )}
            <span
              style={{
                fontSize: 13,
                fontWeight: 500,
                color: "#18181B",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {isActive ? activeActionLabel : (card.title ?? "").trim() || "执行任务"}
            </span>
            {activeTimingLabel && (
              <span
                className="tp-tabular"
                style={{
                  fontSize: 11.5,
                  color: hasRunningTool && silentSec >= 20 ? "#52525B" : "#A1A1AA",
                  flexShrink: 0,
                  whiteSpace: "nowrap",
                }}
              >
                · {activeTimingLabel}
              </span>
            )}
          </button>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {isActive && onStop && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleStop();
                }}
                className="tp-tap"
                style={{
                  height: 22,
                  minHeight: 22,
                  padding: "0 8px",
                  borderRadius: 999,
                  border: "0.5px solid rgba(15, 23, 42, 0.12)",
                  background: "transparent",
                  color: "#71717A",
                  fontSize: 11,
                  fontWeight: 500,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3.5,
                  cursor: "pointer",
                  opacity: busyAction === "stop" ? 0.55 : 1,
                }}
              >
                <Square size={8} fill="currentColor" />
                <span>{busyAction === "stop" ? "停止中" : "停止"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              style={{
                border: "none",
                background: "transparent",
                padding: 0,
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
                cursor: "pointer",
              }}
            >
              <span
                className="tp-tabular"
                style={{
                  fontSize: 11.5,
                  fontWeight: 450,
                  color: isAwaiting ? "#18181B" : "#71717A",
                  whiteSpace: "nowrap",
                }}
              >
                {isCompletedClean
                  ? totalCount > 0
                    ? `已完成 · ${totalCount} 步`
                    : "已完成"
                  : totalCount > 0
                    ? isInterrupted
                      ? `已中断 · ${doneCount}/${totalCount}`
                      : `${doneCount}/${totalCount}`
                    : phaseText}
              </span>
              {expanded ? (
                <ChevronDown size={13} style={{ color: "#A1A1AA" }} />
              ) : (
                <ChevronRight size={13} style={{ color: "#A1A1AA" }} />
              )}
            </button>
          </div>
        </div>

        {/* Body Details — Clean Flat Ordered Rows (no heavy nested grey boxes) */}
        {expanded && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 4,
              borderTop: "0.5px solid rgba(15, 23, 42, 0.06)",
              paddingTop: 6,
            }}
          >
            {steps.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {steps.map((step, idx) => {
                  const parsed = parseWaveStepTitle(step.title);
                  const prevWave = idx > 0 ? parseWaveStepTitle(steps[idx - 1]!.title).waveLabel : null;
                  const showWaveDivider = Boolean(parsed.waveLabel && parsed.waveLabel !== prevWave);
                  return (
                    <React.Fragment key={step.id || `${idx}`}>
                      {showWaveDivider && (
                        <div
                          style={{
                            padding: "4px 2px",
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            userSelect: "none",
                          }}
                        >
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 500,
                              color: "#71717A",
                              flexShrink: 0,
                            }}
                          >
                            {parsed.waveLabel}
                          </span>
                          <span
                            aria-hidden="true"
                            style={{
                              flex: 1,
                              height: 0.5,
                              background: "rgba(15, 23, 42, 0.06)",
                            }}
                          />
                        </div>
                      )}
                      <div
                        style={{
                          padding: "5px 2px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 12.5,
                          color: step.status === "done" ? "#71717A" : "#18181B",
                          borderTop: idx > 0 && !showWaveDivider ? "0.5px solid rgba(15, 23, 42, 0.04)" : undefined,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                          <StatusGlyph
                            status={
                              (card.phase === "cancelled" || card.phase === "completed") &&
                              step.status === "running"
                                ? "blocked"
                                : step.status
                            }
                          />
                          <span
                            className="tp-tabular"
                            style={{
                              fontSize: 11,
                              color: "#A1A1AA",
                              minWidth: 14,
                              flexShrink: 0,
                            }}
                          >
                            {idx + 1}
                          </span>
                          <span
                            style={{
                              fontWeight: step.status === "running" ? 500 : 400,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {parsed.cleanTitle}
                          </span>
                        </div>
                        {step.toolCalls && step.toolCalls.length > 0 && (
                          <span className="tp-tabular" style={{ fontSize: 10.5, color: "#A1A1AA", flexShrink: 0 }}>
                            {step.toolCalls.length} 次工具
                          </span>
                        )}
                      </div>
                    </React.Fragment>
                  );
                })}
              </div>
            )}

            {workers.length > 0 && card.mode !== "blind" && (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {workers.map((w, idx) => (
                  <div
                    key={w.id}
                    style={{
                      padding: "5px 2px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      borderTop: idx > 0 ? "0.5px solid rgba(15, 23, 42, 0.04)" : undefined,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                      <StatusGlyph
                        status={
                          (card.phase === "cancelled" || card.phase === "completed") &&
                          w.status === "running"
                            ? "failed"
                            : w.status
                        }
                      />
                      <span
                        style={{
                          fontSize: 12.5,
                          fontWeight: 500,
                          color: "#18181B",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {w.role}
                      </span>
                      {(w.summary || w.task) && (
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "#71717A",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          · {w.summary || w.task}
                        </span>
                      )}
                    </div>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontFamily: "var(--font-mono)",
                        color: "#A1A1AA",
                        flexShrink: 0,
                      }}
                    >
                      {w.model}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {claimTasks.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {claimTasks.map((ct, idx) => (
                  <div
                    key={ct.id}
                    style={{
                      padding: "5px 2px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      borderTop: idx > 0 ? "0.5px solid rgba(15, 23, 42, 0.04)" : undefined,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <StatusGlyph status={ct.status} />
                      <span
                        style={{
                          fontSize: 12.5,
                          color: "#18181B",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {ct.title}
                      </span>
                    </div>
                    {ct.claimedByLabel && (
                      <span style={{ fontSize: 11, color: "#A1A1AA", flexShrink: 0 }}>
                        {ct.claimedByLabel}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Blind Comparison Compact Preview Entry */}
            {blindContenders.length > 0 && (
              <div
                style={{
                  padding: "8px 10px",
                  borderRadius: 10,
                  background: "var(--m-card-soft)",
                  border: "0.5px solid var(--m-hairline)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--m-ink)" }}>
                    {isRevealed
                      ? `已采用 ${blindContenders.find((c) => c.workerId === effectiveWinnerId)?.model || "优选方案"}`
                      : `盲选对比 · ${blindContenders.length} 个匿名方案已就绪`}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                    {isRevealed
                      ? isSavedReference
                        ? "已保存为参考样本"
                        : "可点击查看完整对比或保存为参考"
                      : "点击对比内容并一键采用，不跳转外部页面"}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setActiveContenderIdx(0);
                    setBlindSheetOpen(true);
                  }}
                  className="tp-tap"
                  style={{
                    height: 30,
                    minHeight: 30,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 12,
                    fontWeight: 500,
                    gap: 4.5,
                    flexShrink: 0,
                  }}
                >
                  <Eye size={12.5} />
                  <span>{isRevealed ? "查看对比" : "盲选预览"}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Action Error Banner */}
        {actionError && (
          <div
            style={{
              padding: "6px 9px",
              borderRadius: 9,
              border: "0.5px solid rgba(220, 38, 38, 0.28)",
              background: "rgba(220, 38, 38, 0.08)",
              color: "#DC2626",
              fontSize: 11.5,
              lineHeight: 1.4,
              display: "flex",
              alignItems: "center",
              gap: 6,
            }}
          >
            <AlertCircle size={12.5} style={{ flexShrink: 0 }} />
            <span>{actionError}</span>
          </div>
        )}

        {/* Mid-Flight "+ 追加任务" when running */}
        {isActive && onAddTask && (
          <div
            className="tp-hairline-t"
            style={{
              paddingTop: 8,
              display: "flex",
              flexDirection: "column",
              gap: 7,
            }}
          >
            {!addTaskOpen ? (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => {
                    setActionError(null);
                    setAddTaskOpen(true);
                  }}
                  className="tp-tap"
                  style={{
                    height: 28,
                    minHeight: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "0.5px dashed var(--m-border-strong)",
                    background: "var(--m-card-soft)",
                    color: "var(--m-ink)",
                    fontSize: 12,
                    fontWeight: 550,
                    gap: 4,
                  }}
                >
                  <Plus size={12.5} strokeWidth={2.2} />
                  <span>追加任务</span>
                </button>
                {addTaskNotice && (
                  <span
                    style={{
                      fontSize: 11,
                      color: "var(--status-online, #16A34A)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {addTaskNotice}
                  </span>
                )}
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  padding: "8px 9px",
                  borderRadius: 10,
                  background: "var(--m-card-soft)",
                  border: "0.5px solid var(--m-border)",
                }}
              >
                <input
                  type="text"
                  value={addTaskTitle}
                  disabled={busyAction === "add_task"}
                  onChange={(e) => setAddTaskTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleAddTaskSubmit();
                    }
                  }}
                  placeholder="输入要中途追加的子任务…"
                  style={{
                    width: "100%",
                    height: 32,
                    borderRadius: 8,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    padding: "0 9px",
                    fontSize: 12.5,
                    outline: "none",
                    boxSizing: "border-box",
                  }}
                />
                {bots.length > 0 && (
                  <div
                    className="tp-no-scrollbar"
                    style={{ display: "flex", alignItems: "center", gap: 5, overflowX: "auto" }}
                  >
                    <button
                      type="button"
                      onClick={() => setAddTaskAssigneeId("")}
                      className="tp-tap"
                      style={{
                        height: 24,
                        minHeight: 24,
                        padding: "0 8px",
                        borderRadius: 999,
                        border: !addTaskAssigneeId ? "1px solid var(--m-ink)" : "0.5px solid var(--m-border)",
                        background: !addTaskAssigneeId ? "var(--m-capsule-bg)" : "var(--m-surface)",
                        color: !addTaskAssigneeId ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                        fontSize: 11,
                        fontWeight: !addTaskAssigneeId ? 600 : 450,
                        flexShrink: 0,
                      }}
                    >
                      自动指派
                    </button>
                    {bots.map((b) => {
                      const active = addTaskAssigneeId === b.id;
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => setAddTaskAssigneeId(b.id)}
                          className="tp-tap"
                          style={{
                            height: 24,
                            minHeight: 24,
                            padding: "0 8px",
                            borderRadius: 999,
                            border: active ? "1px solid var(--m-ink)" : "0.5px solid var(--m-border)",
                            background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                            color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                            fontSize: 11,
                            fontWeight: active ? 600 : 450,
                            flexShrink: 0,
                          }}
                        >
                          {b.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                  <button
                    type="button"
                    disabled={busyAction === "add_task"}
                    onClick={() => {
                      setAddTaskOpen(false);
                      setAddTaskTitle("");
                      setAddTaskAssigneeId("");
                    }}
                    className="tp-tap"
                    style={{
                      height: 28,
                      minHeight: 28,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink-2)",
                      fontSize: 11.5,
                      fontWeight: 500,
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === "add_task" || !(addTaskTitle ?? "").trim()}
                    onClick={() => void handleAddTaskSubmit()}
                    className="tp-tap"
                    style={{
                      height: 28,
                      minHeight: 28,
                      padding: "0 12px",
                      borderRadius: 999,
                      border: "none",
                      background: (addTaskTitle ?? "").trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: (addTaskTitle ?? "").trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                      fontSize: 11.5,
                      fontWeight: 600,
                      gap: 4,
                    }}
                  >
                    {busyAction === "add_task" && <Loader2 size={11} className="animate-spin" />}
                    <span>{busyAction === "add_task" ? "追加中…" : "确认追加"}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Slim Approval / Cancel Footer */}
        {isAwaiting && (onApprove || onCancel) && (
          <div
            className="tp-hairline-t"
            style={{
              paddingTop: 8,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>确认方案后开始执行</span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {onCancel && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleCancel()}
                  className="tp-tap"
                  style={{
                    height: 30,
                    minHeight: 30,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink-2)",
                    fontSize: 12,
                    fontWeight: 500,
                  }}
                >
                  {busyAction === "cancel" ? "取消中…" : "取消"}
                </button>
              )}
              {onApprove && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleApprove()}
                  className="tp-tap"
                  style={{
                    height: 30,
                    minHeight: 30,
                    padding: "0 14px",
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 12,
                    fontWeight: 500,
                  }}
                >
                  {busyAction === "approve" ? "启动中…" : "确认开工"}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Inline Blind Comparison Preview Sheet */}
      {blindSheetOpen && blindContenders.length > 0 && (
        <div
          onClick={() => setBlindSheetOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 95,
            background: "rgba(0, 0, 0, 0.42)",
            backdropFilter: "blur(3px)",
            WebkitBackdropFilter: "blur(3px)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "flex-end",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "var(--m-canvas)",
              borderTopLeftRadius: 22,
              borderTopRightRadius: 22,
              borderTop: "0.5px solid var(--m-border)",
              maxHeight: "84vh",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              paddingBottom: "max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 14px)",
            }}
          >
            {/* Sheet Header */}
            <div
              className="tp-hairline-b"
              style={{
                padding: "13px 16px 11px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 15.5, fontWeight: 500, color: "var(--m-ink)" }}>
                  盲选对比预览
                </div>
                <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                  {isRevealed ? "已揭晓模型归属 · 可随时保存为参考" : "匿名对比各方案输出，采用后揭晓模型"}
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setBlindSheetOpen(false)}
                className="tp-tap"
                style={{
                  width: 30,
                  minWidth: 30,
                  height: 30,
                  minHeight: 30,
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Anonymous Contender Tabs */}
            <div
              className="tp-no-scrollbar tp-hairline-b"
              style={{
                padding: "9px 14px",
                display: "flex",
                alignItems: "center",
                gap: 6,
                overflowX: "auto",
                flexShrink: 0,
              }}
            >
              {blindContenders.map((c, idx) => {
                const selected = idx === activeContenderIdx;
                const isWinner = effectiveWinnerId === c.workerId;
                return (
                  <button
                    key={c.workerId}
                    type="button"
                    onClick={() => setActiveContenderIdx(idx)}
                    className="tp-tap"
                    style={{
                      height: 32,
                      minHeight: 32,
                      padding: "0 12px",
                      borderRadius: 999,
                      border: selected ? "0.5px solid var(--m-capsule-bg)" : "0.5px solid var(--m-border)",
                      background: selected ? "var(--m-capsule-bg)" : "var(--m-surface)",
                      color: selected ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                      fontSize: 12.5,
                      fontWeight: 500,
                      gap: 5,
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    <span>{isRevealed ? `${c.anonLabel} · ${c.model}` : c.anonLabel}</span>
                    {typeof c.score === "number" && (
                      <span className="tp-tabular" style={{ fontSize: 11, opacity: 0.78 }}>
                        {c.score}分
                      </span>
                    )}
                    {isWinner && <Check size={12} strokeWidth={2.4} />}
                  </button>
                );
              })}
            </div>

            {/* Contender Output Body */}
            <div
              className="tp-scroll-y"
              style={{
                flex: 1,
                minHeight: 160,
                padding: "14px 16px",
              }}
            >
              {activeContender && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {activeContender.comment && (
                    <div
                      style={{
                        padding: "9px 11px",
                        borderRadius: 12,
                        background: "var(--m-card-soft)",
                        border: "0.5px solid var(--m-hairline)",
                        fontSize: 12,
                        color: "var(--m-ink-2)",
                        lineHeight: 1.5,
                      }}
                    >
                      评审备注：{activeContender.comment}
                    </div>
                  )}
                  <div
                    style={{
                      padding: "12px 14px",
                      borderRadius: 14,
                      background: "var(--m-surface)",
                      border: "0.5px solid var(--m-border)",
                      fontSize: 13.5,
                      lineHeight: 1.65,
                      color: "var(--m-ink)",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    {activeContender.output || "该方案暂无可预览正文"}
                  </div>
                </div>
              )}
            </div>

            {/* Sheet Footer Actions: 一键采用 + 保存为参考 */}
            {activeContender && (
              <div
                className="tp-hairline-t"
                style={{
                  padding: "10px 16px 4px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                {onSaveBlindReference ? (
                  <button
                    type="button"
                    disabled={busyAction !== null || isSavedReference}
                    onClick={() => void handleSaveReference()}
                    className="tp-tap"
                    style={{
                      height: 36,
                      minHeight: 36,
                      padding: "0 13px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: isSavedReference ? "var(--m-ink-3)" : "var(--m-ink-2)",
                      fontSize: 12.5,
                      fontWeight: 500,
                      gap: 5,
                    }}
                  >
                    <Bookmark size={13} />
                    <span>
                      {isSavedReference
                        ? "已保存为参考"
                        : busyAction === "save_ref"
                          ? "保存中…"
                          : "保存为参考"}
                    </span>
                  </button>
                ) : (
                  <div />
                )}

                {onAdoptBlind && (
                  <button
                    type="button"
                    disabled={busyAction !== null || effectiveWinnerId === activeContender.workerId}
                    onClick={() => void handleAdopt(activeContender.workerId)}
                    className="tp-tap"
                    style={{
                      height: 36,
                      minHeight: 36,
                      padding: "0 18px",
                      borderRadius: 999,
                      border: "none",
                      background:
                        effectiveWinnerId === activeContender.workerId
                          ? "var(--m-subtle)"
                          : "var(--m-capsule-bg)",
                      color:
                        effectiveWinnerId === activeContender.workerId
                          ? "var(--m-ink-2)"
                          : "var(--m-capsule-ink)",
                      fontSize: 13,
                      fontWeight: 500,
                      gap: 5,
                    }}
                  >
                    <Check size={14} strokeWidth={2.2} />
                    <span>
                      {effectiveWinnerId === activeContender.workerId
                        ? "已采用此方案"
                        : busyAction === "adopt"
                          ? "采用中…"
                          : `一键采用 ${activeContender.anonLabel}`}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export interface MobileBlindResultCardProps {
  blindResult: LiveTaskBlindResult;
  taskLineId?: string | null;
  onAdoptBlind?: (taskLineId: string, workerId: string) => Promise<boolean> | boolean | void;
  onSaveBlindReference?: (taskLineId: string) => Promise<{ ok: boolean; error?: string } | boolean | void>;
}

/**
 * Standalone Mobile BlindResult summary & Adopt card rendered when `msg.blindResult`
 * is present on a completed message (even after `liveTaskCard` has been cleared).
 */
export function MobileBlindResultCard({
  blindResult,
  taskLineId,
  onAdoptBlind,
  onSaveBlindReference,
}: MobileBlindResultCardProps) {
  const [busyAction, setBusyAction] = useState<"adopt" | "save_ref" | null>(null);
  const [localWinnerId, setLocalWinnerId] = useState<string | null>(null);
  const [localSavedRef, setLocalSavedRef] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);

  const contenders = useMemo<BlindContenderView[]>(() => {
    const rankings = blindResult.rankings ?? [];
    return rankings.map((r, idx) => ({
      workerId: r.workerId,
      anonLabel: `方案 ${String.fromCharCode(65 + idx)}`,
      role: r.role || `候选 ${idx + 1}`,
      model: r.model || "",
      score: r.score,
      comment: r.comment,
      output: (r.output || "").trim(),
      durationMs: r.durationMs,
    }));
  }, [blindResult.rankings]);

  const effectiveWinnerId = localWinnerId ?? blindResult.winnerWorkerId ?? null;
  const isSavedReference = localSavedRef || Boolean(blindResult.savedAsReference);
  const isRevealed = Boolean(effectiveWinnerId);
  const activeContender = contenders[activeIdx] ?? contenders[0] ?? null;

  if (contenders.length === 0 && !blindResult.summary) {
    return null;
  }

  const handleAdopt = async (workerId: string) => {
    if (!taskLineId || !onAdoptBlind || busyAction) return;
    setBusyAction("adopt");
    setActionError(null);
    try {
      const ok = await onAdoptBlind(taskLineId, workerId);
      if (ok !== false) {
        setLocalWinnerId(workerId);
      } else {
        setActionError("采用方案失败，请重试");
      }
    } catch {
      setActionError("网络异常，采用方案失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveReference = async () => {
    if (!taskLineId || !onSaveBlindReference || busyAction || isSavedReference) return;
    setBusyAction("save_ref");
    setActionError(null);
    try {
      const res = await onSaveBlindReference(taskLineId);
      if (res === true || (res && typeof res === "object" && res.ok)) {
        setLocalSavedRef(true);
      } else {
        setActionError(
          res && typeof res === "object" && res.error ? res.error : "保存为参考失败，请重试",
        );
      }
    } catch {
      setActionError("网络异常，保存参考失败");
    } finally {
      setBusyAction(null);
    }
  };

  const winnerContender = effectiveWinnerId
    ? contenders.find((c) => c.workerId === effectiveWinnerId)
    : undefined;

  return (
    <>
      <div
        className="tp-action-card"
        style={{
          width: "100%",
          padding: "10px 12px",
          borderRadius: 14,
          border: "0.5px solid var(--m-border)",
          background: "var(--m-surface)",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 12.5, fontWeight: 550, color: "var(--m-ink)" }}>
              {isRevealed
                ? `已采用 ${winnerContender ? `${winnerContender.anonLabel}${winnerContender.model ? ` · ${winnerContender.model}` : ""}` : "优选方案"}`
                : `盲选对比 · ${contenders.length} 个候选方案`}
            </div>
            {blindResult.summary && (
              <div
                style={{
                  fontSize: 11.5,
                  color: "var(--m-ink-3)",
                  marginTop: 2,
                  lineHeight: 1.45,
                }}
              >
                {blindResult.summary}
              </div>
            )}
          </div>
          {contenders.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setActiveIdx(0);
                setSheetOpen(true);
              }}
              className="tp-tap"
              style={{
                height: 28,
                minHeight: 28,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-card-soft)",
                color: "var(--m-ink)",
                fontSize: 11.5,
                fontWeight: 500,
                gap: 4,
                flexShrink: 0,
              }}
            >
              <Eye size={12} />
              <span>{isRevealed ? "查看对比" : "对比详情"}</span>
            </button>
          )}
        </div>

        {contenders.length > 0 && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              borderRadius: 10,
              background: "var(--m-card-soft)",
              border: "0.5px solid var(--m-hairline)",
              overflow: "hidden",
            }}
          >
            {contenders.map((c, idx) => {
              const isWinner = effectiveWinnerId === c.workerId;
              return (
                <div
                  key={c.workerId}
                  className={idx > 0 ? "tp-hairline-t" : undefined}
                  style={{
                    padding: "7px 10px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveIdx(idx);
                      setSheetOpen(true);
                    }}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      border: "none",
                      background: "transparent",
                      padding: 0,
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--m-ink)" }}>
                        {isRevealed && c.model ? `${c.anonLabel} · ${c.model}` : c.anonLabel}
                      </span>
                      {typeof c.score === "number" && (
                        <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                          {c.score}分
                        </span>
                      )}
                    </div>
                    {c.comment && (
                      <div
                        style={{
                          fontSize: 11,
                          color: "var(--m-ink-3)",
                          marginTop: 1,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {c.comment}
                      </div>
                    )}
                  </button>

                  {taskLineId && onAdoptBlind && (
                    <button
                      type="button"
                      disabled={busyAction !== null || isWinner}
                      onClick={() => void handleAdopt(c.workerId)}
                      className="tp-tap"
                      style={{
                        height: 26,
                        minHeight: 26,
                        padding: "0 10px",
                        borderRadius: 999,
                        border: isWinner ? "0.5px solid var(--m-border)" : "none",
                        background: isWinner ? "var(--m-subtle)" : "var(--m-capsule-bg)",
                        color: isWinner ? "var(--m-ink-2)" : "var(--m-capsule-ink)",
                        fontSize: 11.5,
                        fontWeight: 500,
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      {isWinner && <Check size={11} strokeWidth={2.4} />}
                      <span>{isWinner ? "已采用" : "采用"}</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {actionError && (
          <div style={{ fontSize: 11.5, color: "#DC2626", display: "flex", alignItems: "center", gap: 5 }}>
            <AlertCircle size={12} />
            <span>{actionError}</span>
          </div>
        )}
      </div>

      {sheetOpen && contenders.length > 0 && (
        <div
          onClick={() => setSheetOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 95,
            background: "rgba(0, 0, 0, 0.42)",
            backdropFilter: "blur(3px)",
            WebkitBackdropFilter: "blur(3px)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "flex-end",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "var(--m-canvas)",
              borderTopLeftRadius: 22,
              borderTopRightRadius: 22,
              borderTop: "0.5px solid var(--m-border)",
              maxHeight: "84vh",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              paddingBottom: "max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 14px)",
            }}
          >
            <div
              className="tp-hairline-b"
              style={{
                padding: "13px 16px 11px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 15.5, fontWeight: 500, color: "var(--m-ink)" }}>盲选对比预览</div>
                <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                  {isRevealed ? "已揭晓模型归属 · 可随时保存为参考" : "匿名对比各方案输出，采用后揭晓模型"}
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setSheetOpen(false)}
                className="tp-tap"
                style={{
                  width: 30,
                  minWidth: 30,
                  height: 30,
                  minHeight: 30,
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                }}
              >
                <X size={15} />
              </button>
            </div>

            <div
              className="tp-no-scrollbar tp-hairline-b"
              style={{
                padding: "9px 14px",
                display: "flex",
                alignItems: "center",
                gap: 6,
                overflowX: "auto",
                flexShrink: 0,
              }}
            >
              {contenders.map((c, idx) => {
                const selected = idx === activeIdx;
                const isWinner = effectiveWinnerId === c.workerId;
                return (
                  <button
                    key={c.workerId}
                    type="button"
                    onClick={() => setActiveIdx(idx)}
                    className="tp-tap"
                    style={{
                      height: 32,
                      minHeight: 32,
                      padding: "0 12px",
                      borderRadius: 999,
                      border: selected ? "0.5px solid var(--m-capsule-bg)" : "0.5px solid var(--m-border)",
                      background: selected ? "var(--m-capsule-bg)" : "var(--m-surface)",
                      color: selected ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                      fontSize: 12.5,
                      fontWeight: 500,
                      gap: 5,
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    <span>{isRevealed && c.model ? `${c.anonLabel} · ${c.model}` : c.anonLabel}</span>
                    {typeof c.score === "number" && (
                      <span className="tp-tabular" style={{ fontSize: 11, opacity: 0.78 }}>
                        {c.score}分
                      </span>
                    )}
                    {isWinner && <Check size={12} strokeWidth={2.4} />}
                  </button>
                );
              })}
            </div>

            <div className="tp-scroll-y" style={{ flex: 1, minHeight: 160, padding: "14px 16px" }}>
              {activeContender && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {activeContender.comment && (
                    <div
                      style={{
                        padding: "9px 11px",
                        borderRadius: 12,
                        background: "var(--m-card-soft)",
                        border: "0.5px solid var(--m-hairline)",
                        fontSize: 12,
                        color: "var(--m-ink-2)",
                        lineHeight: 1.5,
                      }}
                    >
                      评审备注：{activeContender.comment}
                    </div>
                  )}
                  <div
                    style={{
                      padding: "12px 14px",
                      borderRadius: 14,
                      background: "var(--m-surface)",
                      border: "0.5px solid var(--m-border)",
                      fontSize: 13.5,
                      lineHeight: 1.65,
                      color: "var(--m-ink)",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    {activeContender.output || "该方案暂无可预览正文"}
                  </div>
                </div>
              )}
            </div>

            {activeContender && taskLineId && (onSaveBlindReference || onAdoptBlind) && (
              <div
                className="tp-hairline-t"
                style={{
                  padding: "10px 16px 4px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                {onSaveBlindReference ? (
                  <button
                    type="button"
                    disabled={busyAction !== null || isSavedReference}
                    onClick={() => void handleSaveReference()}
                    className="tp-tap"
                    style={{
                      height: 36,
                      minHeight: 36,
                      padding: "0 13px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: isSavedReference ? "var(--m-ink-3)" : "var(--m-ink-2)",
                      fontSize: 12.5,
                      fontWeight: 500,
                      gap: 5,
                    }}
                  >
                    <Bookmark size={13} />
                    <span>
                      {isSavedReference
                        ? "已保存为参考"
                        : busyAction === "save_ref"
                          ? "保存中…"
                          : "保存为参考"}
                    </span>
                  </button>
                ) : (
                  <div />
                )}

                {onAdoptBlind && (
                  <button
                    type="button"
                    disabled={busyAction !== null || effectiveWinnerId === activeContender.workerId}
                    onClick={() => void handleAdopt(activeContender.workerId)}
                    className="tp-tap"
                    style={{
                      height: 36,
                      minHeight: 36,
                      padding: "0 18px",
                      borderRadius: 999,
                      border: "none",
                      background:
                        effectiveWinnerId === activeContender.workerId
                          ? "var(--m-subtle)"
                          : "var(--m-capsule-bg)",
                      color:
                        effectiveWinnerId === activeContender.workerId
                          ? "var(--m-ink-2)"
                          : "var(--m-capsule-ink)",
                      fontSize: 13,
                      fontWeight: 500,
                      gap: 5,
                    }}
                  >
                    <Check size={14} strokeWidth={2.2} />
                    <span>
                      {effectiveWinnerId === activeContender.workerId
                        ? "已采用此方案"
                        : busyAction === "adopt"
                          ? "采用中…"
                          : `一键采用 ${activeContender.anonLabel}`}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
