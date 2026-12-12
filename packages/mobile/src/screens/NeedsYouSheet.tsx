import React, { useMemo } from "react";
import type { ActionCardPayload, AppBootstrapSnapshot, NeedsYouItem } from "@3pace/shared";
import { X } from "lucide-react";

export interface NeedsYouSheetProps {
  items: NeedsYouItem[];
  snapshot?: AppBootstrapSnapshot;
  onClose: () => void;
  onResolve: (
    item: NeedsYouItem,
    decision: Exclude<ActionCardPayload["status"], "pending">,
  ) => void;
  onOpenThread: (threadId: string) => void;
}

export function NeedsYouSheet({ items, snapshot, onClose, onResolve, onOpenThread }: NeedsYouSheetProps) {
  const actionCardById = useMemo(() => {
    const map = new Map<string, ActionCardPayload>();
    if (!snapshot?.messagesByThread) return map;
    for (const msgs of Object.values(snapshot.messagesByThread)) {
      if (!Array.isArray(msgs)) continue;
      for (const m of msgs) {
        if (m?.actionCard) map.set(m.actionCard.id, m.actionCard);
      }
    }
    return map;
  }, [snapshot?.messagesByThread]);

  const localActorIds = useMemo(() => {
    if (!snapshot?.me) return null;
    return new Set([snapshot.me.id, snapshot.me.irohNodeId].filter((v): v is string => Boolean(v)));
  }, [snapshot?.me]);
  return (
    <div className="tp-sheet-backdrop" onClick={onClose}>
      <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 16px 12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>待拍板事项</span>
            <span
              className="tp-tabular"
              style={{
                fontSize: 11.5,
                fontWeight: 700,
                padding: "1px 7px",
                borderRadius: 999,
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
              }}
            >
              {items.length}
            </span>
          </div>
          <button
            type="button"
            className="tp-tap"
            onClick={onClose}
            style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 32, minHeight: 32 }}
          >
            <X size={18} />
          </button>
        </div>

        <div
          className="tp-scroll-y"
          style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}
        >
          {items.length === 0 ? (
            <div style={{ padding: "28px 12px", textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>
              暂无待拍板事项
            </div>
          ) : (
            items.map((item) => {
            const linkedCard = item.actionCardId ? actionCardById.get(item.actionCardId) : undefined;
            const requiredApprovals = linkedCard?.requiredApprovals ?? 0;
            const isMultisig = requiredApprovals > 1;
            const approvedCount = linkedCard?.approvals?.length ?? 0;
            const isEligibleApprover =
              !linkedCard?.eligibleApproverIds ||
              linkedCard.eligibleApproverIds.length === 0 ||
              (localActorIds ? linkedCard.eligibleApproverIds.some((id) => localActorIds.has(id)) : true);
            const hasLocalApproved = Boolean(
              localActorIds && linkedCard?.approvals?.some((a) => localActorIds.has(a.actorId)),
            );

            return (
              <div key={item.id} className="tp-action-card">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--m-ink)" }}>
                      {item.kind === "permission"
                        ? "待拍板 · 权限确认"
                        : item.kind === "approval"
                          ? "待拍板 · 团队审批"
                          : item.kind === "login"
                            ? "待验证 · 登录授权"
                            : "待处理 · 定时任务异常"}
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
                        已同意 {approvedCount} / {requiredApprovals}
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--m-ink-3)" }}>{item.threadTitle}</span>
                </div>

                <div style={{ fontSize: 13.5, fontWeight: 400, color: "var(--m-ink)", lineHeight: 1.5 }}>
                  {item.botName ? <span style={{ fontWeight: 500 }}>{item.botName}：</span> : null}
                  {item.summary}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 7, marginTop: 4 }}>
                  {!isEligibleApprover ? (
                    <span style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)" }}>
                      等待有权限成员审批
                    </span>
                  ) : isMultisig && hasLocalApproved ? (
                    <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)" }}>
                      你已同意（{approvedCount} / {requiredApprovals}），等待其他有权限成员审批
                    </span>
                  ) : (
                    <>
                      {(item.kind === "permission" || item.kind === "approval") && (
                        <>
                          <button
                            type="button"
                            onClick={() => onResolve(item, "approved_once")}
                            className="tp-tap"
                            style={{
                              height: 32,
                              minHeight: 32,
                              padding: "0 14px",
                              borderRadius: 10,
                              border: "none",
                              background: "var(--m-capsule-bg)",
                              color: "var(--m-capsule-ink)",
                              fontSize: 12.5,
                              fontWeight: 500,
                            }}
                          >
                            {item.kind === "approval" ? "同意" : "允许本次"}
                          </button>
                          {item.kind === "permission" && (
                            <button
                              type="button"
                              onClick={() => onResolve(item, "approved_always")}
                              className="tp-tap"
                              style={{
                                height: 32,
                                minHeight: 32,
                                padding: "0 12px",
                                borderRadius: 10,
                                border: "1px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink-2)",
                                fontSize: 12.5,
                                fontWeight: 400,
                              }}
                            >
                              始终允许
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onResolve(item, "denied")}
                            className="tp-tap"
                            style={{
                              height: 32,
                              minHeight: 32,
                              padding: "0 10px",
                              borderRadius: 10,
                              border: "none",
                              background: "transparent",
                              color: "var(--m-ink-3)",
                              fontSize: 12.5,
                              fontWeight: 400,
                            }}
                          >
                            拒绝
                          </button>
                        </>
                      )}

                      {item.kind === "login" && (
                        <button
                          type="button"
                          onClick={() => onResolve(item, "signed_in")}
                          className="tp-tap"
                          style={{
                            height: 32,
                            minHeight: 32,
                            padding: "0 14px",
                            borderRadius: 10,
                            border: "none",
                            background: "var(--m-capsule-bg)",
                            color: "var(--m-capsule-ink)",
                            fontSize: 12.5,
                            fontWeight: 500,
                          }}
                        >
                          已登录，继续
                        </button>
                      )}

                      {item.kind === "routine_error" && item.routineId && (
                        <button
                          type="button"
                          onClick={() => onResolve(item, "approved_once")}
                          className="tp-tap"
                          style={{
                            height: 32,
                            minHeight: 32,
                            padding: "0 14px",
                            borderRadius: 10,
                            border: "none",
                            background: "var(--m-capsule-bg)",
                            color: "var(--m-capsule-ink)",
                            fontSize: 12.5,
                            fontWeight: 500,
                          }}
                        >
                          立即重试
                        </button>
                      )}
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenThread(item.threadId);
                    }}
                    className="tp-tap"
                    style={{
                      marginLeft: "auto",
                      height: 32,
                      minHeight: 32,
                      padding: "0 10px",
                      borderRadius: 10,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 500,
                    }}
                  >
                    打开会话 →
                  </button>
                </div>
              </div>
            );
            })
          )}
        </div>
      </div>
    </div>
  );
}
