import React from "react";
import type { ActionCardPayload, NeedsYouItem } from "@3pace/shared";
import { X } from "lucide-react";

export interface NeedsYouSheetProps {
  items: NeedsYouItem[];
  onClose: () => void;
  onResolve: (
    item: NeedsYouItem,
    decision: Exclude<ActionCardPayload["status"], "pending">,
  ) => void;
  onOpenThread: (threadId: string) => void;
}

export function NeedsYouSheet({ items, onClose, onResolve, onOpenThread }: NeedsYouSheetProps) {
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
          {items.map((item) => (
            <div key={item.id} className="tp-action-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--m-ink)" }}>
                  {item.kind === "permission"
                    ? "待拍板 · 权限确认"
                    : item.kind === "login"
                      ? "待验证 · 登录授权"
                      : "待处理 · 定时任务异常"}
                </span>
                <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>{item.threadTitle}</span>
              </div>

              <div style={{ fontSize: 13.5, color: "var(--m-ink)", lineHeight: 1.5 }}>
                {item.botName ? <strong>{item.botName}：</strong> : null}
                {item.summary}
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 7, marginTop: 4 }}>
                {item.kind === "permission" && (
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
                        fontWeight: 600,
                      }}
                    >
                      允许本次
                    </button>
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
                        fontWeight: 500,
                      }}
                    >
                      始终允许
                    </button>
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
                      fontWeight: 600,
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
                      fontWeight: 600,
                    }}
                  >
                    立即重试
                  </button>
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
                    fontWeight: 550,
                  }}
                >
                  打开会话 →
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
