import React, { useState } from "react";
import type { LiveTaskCardPayload, WorkflowExecutionMode } from "@3pace/shared";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, Circle, Loader2 } from "lucide-react";

const MODE_LABELS: Record<WorkflowExecutionMode, string> = {
  solo: "自己做",
  parallel: "并行派单",
  self_claim: "自领任务",
  blind: "盲选",
};

const PHASE_LABELS: Record<LiveTaskCardPayload["phase"], string> = {
  awaiting_approval: "待确认方案",
  dispatching: "正在派单",
  running: "执行中",
  summarizing: "汇总结果中",
  completed: "已完成",
};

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

export interface MobileLiveTaskCardProps {
  card: LiveTaskCardPayload;
  onApprove?: (taskLineId: string) => Promise<void> | void;
  onCancel?: (taskLineId: string) => Promise<void> | void;
}

export function MobileLiveTaskCard({ card, onApprove, onCancel }: MobileLiveTaskCardProps) {
  const [busyAction, setBusyAction] = useState<"approve" | "cancel" | null>(null);
  const [localResolved, setLocalResolved] = useState<"approved" | "cancelled" | null>(null);
  const [expanded, setExpanded] = useState(card.phase !== "completed");

  const steps = card.steps ?? [];
  const workers = card.workers ?? [];
  const claimTasks = card.claimPool?.tasks ?? [];
  const rankings = card.blindResult?.rankings ?? [];

  const doneCount =
    steps.length > 0
      ? steps.filter((s) => s.status === "done").length
      : workers.length > 0
        ? workers.filter((w) => w.status === "done").length
        : claimTasks.filter((t) => t.status === "done").length;
  const totalCount = steps.length || workers.length || claimTasks.length;

  const isAwaiting = card.phase === "awaiting_approval" && localResolved === null;
  const isActive = card.phase === "dispatching" || card.phase === "running" || card.phase === "summarizing";

  const handleApprove = async () => {
    if (!onApprove || busyAction) return;
    setBusyAction("approve");
    try {
      await onApprove(card.taskLineId);
      setLocalResolved("approved");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async () => {
    if (!onCancel || busyAction) return;
    setBusyAction("cancel");
    try {
      await onCancel(card.taskLineId);
      setLocalResolved("cancelled");
    } finally {
      setBusyAction(null);
    }
  };

  const phaseText =
    localResolved === "cancelled"
      ? "已取消"
      : localResolved === "approved" && card.phase === "awaiting_approval"
        ? "已确认，准备执行"
        : PHASE_LABELS[card.phase];

  return (
    <div
      className="tp-action-card"
      style={{
        width: "100%",
        padding: "11px 12px",
        borderRadius: 14,
        border: "0.5px solid var(--m-border)",
        background: "var(--m-surface)",
        display: "flex",
        flexDirection: "column",
        gap: 9,
      }}
    >
      {/* Header Row */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        style={{
          width: "100%",
          border: "none",
          background: "transparent",
          padding: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          textAlign: "left",
          cursor: "pointer",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
          {card.phase === "completed" ? (
            <CheckCircle2 size={14} strokeWidth={1.9} style={{ color: "var(--status-online, #16A34A)", flexShrink: 0 }} />
          ) : isActive ? (
            <Loader2 size={14} strokeWidth={2} className="animate-spin" style={{ color: "var(--m-ink)", flexShrink: 0 }} />
          ) : (
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: 999,
                background: isAwaiting ? "var(--m-ink)" : "var(--m-ink-3)",
                flexShrink: 0,
              }}
            />
          )}
          <span
            style={{
              fontSize: 13.5,
              fontWeight: 500,
              color: "var(--m-ink)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {card.title || "执行任务"}
          </span>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 500,
              padding: "1.5px 7px",
              borderRadius: 999,
              background: "var(--m-subtle)",
              color: "var(--m-ink-2)",
            }}
          >
            {MODE_LABELS[card.mode] ?? card.mode}
          </span>
          <span
            className="tp-tabular"
            style={{
              fontSize: 11,
              fontWeight: 500,
              color: isAwaiting ? "var(--m-ink)" : "var(--m-ink-3)",
            }}
          >
            {totalCount > 0 ? `${doneCount}/${totalCount}` : phaseText}
          </span>
          {expanded ? (
            <ChevronDown size={13} style={{ color: "var(--m-ink-3)" }} />
          ) : (
            <ChevronRight size={13} style={{ color: "var(--m-ink-3)" }} />
          )}
        </div>
      </button>

      {/* Progress Hairline */}
      {totalCount > 0 && (
        <div
          style={{
            height: 2.5,
            borderRadius: 999,
            background: "var(--m-subtle)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${Math.round((doneCount / totalCount) * 100)}%`,
              height: "100%",
              borderRadius: 999,
              background: "var(--m-ink)",
              transition: "width 240ms ease",
            }}
          />
        </div>
      )}

      {/* Body Details */}
      {expanded && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {steps.length > 0 && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 5,
                padding: "8px 10px",
                borderRadius: 10,
                background: "var(--m-card-soft)",
                border: "0.5px solid var(--m-hairline)",
              }}
            >
              {steps.map((step, idx) => (
                <div
                  key={step.id || `${idx}`}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 7,
                    fontSize: 12.5,
                    lineHeight: 1.45,
                    color: step.status === "done" ? "var(--m-ink-2)" : "var(--m-ink)",
                  }}
                >
                  <span style={{ paddingTop: 2.5, display: "inline-flex" }}>
                    <StatusGlyph status={step.status} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: step.status === "running" ? 500 : 400, wordBreak: "break-word" }}>
                      {step.title}
                    </div>
                    {step.toolCalls && step.toolCalls.length > 0 && (
                      <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                        工具调用 {step.toolCalls.length} 次
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {workers.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {workers.map((w) => (
                <div
                  key={w.id}
                  style={{
                    padding: "7px 9px",
                    borderRadius: 10,
                    background: "var(--m-card-soft)",
                    border: "0.5px solid var(--m-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 3,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <StatusGlyph status={w.status} />
                      <span
                        style={{
                          fontSize: 12.5,
                          fontWeight: 500,
                          color: "var(--m-ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {w.role}
                      </span>
                    </div>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontFamily: "var(--font-mono)",
                        color: "var(--m-ink-3)",
                        flexShrink: 0,
                      }}
                    >
                      {w.model}
                    </span>
                  </div>
                  {(w.summary || w.task) && (
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--m-ink-2)",
                        lineHeight: 1.45,
                        wordBreak: "break-word",
                      }}
                    >
                      {w.summary || w.task}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {claimTasks.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {claimTasks.map((ct) => (
                <div
                  key={ct.id}
                  style={{
                    padding: "6px 9px",
                    borderRadius: 9,
                    background: "var(--m-card-soft)",
                    border: "0.5px solid var(--m-hairline)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <StatusGlyph status={ct.status} />
                    <span
                      style={{
                        fontSize: 12.5,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {ct.title}
                    </span>
                  </div>
                  {ct.claimedByLabel && (
                    <span style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>
                      {ct.claimedByLabel}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {rankings.length > 0 && (
            <div
              style={{
                padding: "7px 9px",
                borderRadius: 10,
                background: "var(--m-card-soft)",
                border: "0.5px solid var(--m-hairline)",
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 500, color: "var(--m-ink-3)" }}>盲选评审排序</div>
              {rankings.map((r, i) => (
                <div
                  key={r.workerId}
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12 }}
                >
                  <span style={{ color: "var(--m-ink)", fontWeight: i === 0 ? 500 : 400 }}>
                    #{i + 1} {r.role} · {r.model}
                  </span>
                  {typeof r.score === "number" && (
                    <span className="tp-tabular" style={{ color: "var(--m-ink-2)", fontWeight: 500 }}>
                      {r.score} 分
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Approval / Cancel Actions */}
      {isAwaiting && (onApprove || onCancel) && (
        <div
          className="tp-hairline-t"
          style={{
            paddingTop: 9,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>确认方案后开始执行</span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            {onCancel && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleCancel()}
                className="tp-tap"
                style={{
                  height: 32,
                  minHeight: 32,
                  padding: "0 13px",
                  borderRadius: 9,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 12.5,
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
                  height: 32,
                  minHeight: 32,
                  padding: "0 15px",
                  borderRadius: 9,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12.5,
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
  );
}
