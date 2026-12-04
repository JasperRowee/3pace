import React from "react";
import type { ActionCardPayload } from "@3pace/shared";
import { ClipboardList, Globe, LayoutGrid, Monitor, Share2, Terminal } from "lucide-react";

export type MobileCardDecision = Exclude<ActionCardPayload["status"], "pending">;

export interface MobileActionCardProps {
  card: ActionCardPayload;
  localActorIds?: Set<string>;
  onResolve: (decision: MobileCardDecision) => void;
}

const SURFACE_LABEL: Record<ActionCardPayload["surface"], { label: string; Icon: typeof Terminal }> = {
  shell: { label: "终端执行", Icon: Terminal },
  browser: { label: "浏览器会话", Icon: Globe },
  mini_app: { label: "小程序写入", Icon: LayoutGrid },
  file_share: { label: "文件共享", Icon: Share2 },
  os_control: { label: "系统操控", Icon: Monitor },
};

const RESOLVED_LABEL: Record<Exclude<ActionCardPayload["status"], "pending">, string> = {
  approved_once: "已允许本次执行",
  approved_session: "已允许本次会话",
  approved_always: "已设为始终允许",
  signed_in: "已完成登录验证",
  denied: "已拒绝本次操作",
};

export function MobileActionCard({ card, localActorIds, onResolve }: MobileActionCardProps) {
  const isExecutionPlan = card.kind === "execution_plan";
  const surface = SURFACE_LABEL[card.surface];
  const SurfaceIcon = isExecutionPlan ? ClipboardList : surface.Icon;
  const isPending = card.status === "pending";

  const requiredApprovals = card.requiredApprovals ?? 0;
  const isMultisig = requiredApprovals > 1;
  const currentApprovals = card.approvals?.length ?? 0;
  const isEligibleApprover =
    !card.eligibleApproverIds ||
    card.eligibleApproverIds.length === 0 ||
    (localActorIds ? card.eligibleApproverIds.some((id) => localActorIds.has(id)) : true);
  const hasLocalApproved = Boolean(
    localActorIds && card.approvals?.some((a) => localActorIds.has(a.actorId)),
  );

  const statusText = isExecutionPlan
    ? isPending
      ? "执行方案待确认"
      : card.status === "denied"
        ? "已取消执行方案"
        : "已确认开工"
    : isPending
      ? card.kind === "login_required"
        ? "待拍板 · 需登录验证"
        : "待拍板 · 需你确认"
      : RESOLVED_LABEL[card.status as Exclude<ActionCardPayload["status"], "pending">];

  return (
    <div className="tp-action-card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              background: isPending ? "var(--m-ink)" : "var(--m-ink-3)",
              flexShrink: 0,
            }}
          />
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 500,
              letterSpacing: "0.01em",
              color: isPending ? "var(--m-ink)" : "var(--m-ink-3)",
            }}
          >
            {statusText}
          </span>
          {isMultisig && (
            <span
              className="tp-tabular"
              style={{
                fontSize: 10.5,
                fontWeight: 500,
                padding: "1px 7px",
                borderRadius: 999,
                background: "var(--m-subtle)",
                border: "0.5px solid var(--m-border)",
                color: "var(--m-ink-2)",
                flexShrink: 0,
              }}
            >
              已同意 {currentApprovals} / {requiredApprovals}
            </span>
          )}
        </div>

        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontSize: 11,
            fontWeight: 400,
            color: "var(--m-ink-3)",
          }}
        >
          <SurfaceIcon size={11.5} strokeWidth={1.8} />
          <span>{isExecutionPlan ? "执行方案" : surface.label}</span>
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        <div style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)", lineHeight: 1.4 }}>
          {card.targetName}
        </div>
        {card.actionSummary && (
          <div
            style={
              isExecutionPlan
                ? {
                    fontSize: 12.5,
                    color: "var(--m-ink-2)",
                    lineHeight: 1.5,
                    wordBreak: "break-word",
                  }
                : {
                    fontSize: 13,
                    color: "var(--m-ink-2)",
                    lineHeight: 1.5,
                    display: "-webkit-box",
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: "vertical",
                    overflow: "hidden",
                  }
            }
          >
            {card.actionSummary}
          </div>
        )}
      </div>

      {isExecutionPlan && card.planSteps && card.planSteps.length > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 5,
            padding: "8px 10px",
            borderRadius: 10,
            background: "var(--m-subtle)",
            border: "0.5px solid var(--m-hairline)",
          }}
        >
          {card.planSteps.map((step, idx) => (
            <div
              key={`${idx}-${step.slice(0, 24)}`}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 7,
                fontSize: 12.5,
                lineHeight: 1.45,
                color: "var(--m-ink)",
              }}
            >
              <span
                className="tp-tabular"
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "var(--m-ink-3)",
                  minWidth: 16,
                  paddingTop: 1,
                  flexShrink: 0,
                }}
              >
                {idx + 1}.
              </span>
              <span style={{ minWidth: 0, flex: 1, wordBreak: "break-word" }}>{step}</span>
            </div>
          ))}
        </div>
      )}

      {isExecutionPlan && card.planDispatches && card.planDispatches.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: "var(--m-ink-3)",
              letterSpacing: "0.01em",
            }}
          >
            预计派单分工
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {card.planDispatches.map((dispatch, idx) => (
              <div
                key={`${idx}-${dispatch.botName}`}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 6,
                  padding: "6px 8px",
                  borderRadius: 9,
                  background: "var(--m-subtle)",
                  border: "0.5px solid var(--m-hairline)",
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    flexShrink: 0,
                    paddingTop: 1,
                  }}
                >
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      height: 18,
                      padding: "0 6px",
                      borderRadius: 5,
                      background: "var(--m-surface)",
                      border: "0.5px solid var(--m-border)",
                      fontSize: 11,
                      fontWeight: 600,
                      color: "var(--m-ink)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {dispatch.botName}
                  </span>
                  {dispatch.model && (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        height: 18,
                        padding: "0 5px",
                        borderRadius: 5,
                        background: "var(--m-canvas)",
                        border: "0.5px solid var(--m-hairline)",
                        fontFamily: "var(--font-mono)",
                        fontSize: 10,
                        color: "var(--m-ink-3)",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {dispatch.model}
                    </span>
                  )}
                </span>
                <span
                  style={{
                    minWidth: 0,
                    flex: 1,
                    fontSize: 12,
                    lineHeight: 1.45,
                    color: "var(--m-ink-2)",
                    wordBreak: "break-word",
                  }}
                >
                  {dispatch.task}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {isPending && (
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 7, marginTop: 3 }}>
          {!isEligibleApprover ? (
            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)" }}>
              等待有权限成员审批
            </span>
          ) : isMultisig && hasLocalApproved ? (
            <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)" }}>
              你已同意（{currentApprovals} / {requiredApprovals}），等待其他有权限成员审批
            </span>
          ) : isExecutionPlan ? (
            <>
              <button
                type="button"
                onClick={() => onResolve("approved_once")}
                className="tp-tap"
                style={{
                  height: 34,
                  minHeight: 34,
                  padding: "0 16px",
                  borderRadius: 10,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                确认开工
              </button>
              <button
                type="button"
                onClick={() => onResolve("denied")}
                className="tp-tap"
                style={{
                  height: 34,
                  minHeight: 34,
                  padding: "0 14px",
                  borderRadius: 10,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 12.5,
                  fontWeight: 500,
                }}
              >
                取消
              </button>
            </>
          ) : card.kind === "login_required" ? (
            <>
              <button
                type="button"
                onClick={() => onResolve("signed_in")}
                className="tp-tap"
                style={{
                  height: 33,
                  minHeight: 33,
                  padding: "0 15px",
                  borderRadius: 10,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                已登录，继续
              </button>
              <button
                type="button"
                onClick={() => onResolve("denied")}
                className="tp-tap"
                style={{
                  height: 33,
                  minHeight: 33,
                  padding: "0 12px",
                  borderRadius: 10,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 12.5,
                  fontWeight: 500,
                }}
              >
                拒绝
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onResolve("approved_once")}
                className="tp-tap"
                style={{
                  height: 33,
                  minHeight: 33,
                  padding: "0 15px",
                  borderRadius: 10,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                允许本次
              </button>
              <button
                type="button"
                onClick={() => onResolve("approved_always")}
                className="tp-tap"
                style={{
                  height: 33,
                  minHeight: 33,
                  padding: "0 12px",
                  borderRadius: 10,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 12.5,
                  fontWeight: 500,
                }}
              >
                始终允许
              </button>
              <button
                type="button"
                onClick={() => onResolve("denied")}
                className="tp-tap"
                style={{
                  height: 33,
                  minHeight: 33,
                  padding: "0 11px",
                  borderRadius: 10,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  fontSize: 12.5,
                  fontWeight: 500,
                }}
              >
                拒绝
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
