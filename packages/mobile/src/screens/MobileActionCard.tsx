import React from "react";
import type { ActionCardPayload } from "@3pace/shared";
import { Globe, LayoutGrid, Monitor, Share2, Terminal } from "lucide-react";

export type MobileCardDecision = Exclude<ActionCardPayload["status"], "pending">;

export interface MobileActionCardProps {
  card: ActionCardPayload;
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

export function MobileActionCard({ card, onResolve }: MobileActionCardProps) {
  const surface = SURFACE_LABEL[card.surface];
  const SurfaceIcon = surface.Icon;
  const isPending = card.status === "pending";

  return (
    <div className="tp-action-card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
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
              fontWeight: 700,
              letterSpacing: "0.01em",
              color: isPending ? "var(--m-ink)" : "var(--m-ink-3)",
            }}
          >
            {isPending
              ? card.kind === "login_required"
                ? "待拍板 · 需登录验证"
                : "待拍板 · 需你确认"
              : RESOLVED_LABEL[card.status as Exclude<ActionCardPayload["status"], "pending">]}
          </span>
        </div>

        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontSize: 11,
            color: "var(--m-ink-3)",
          }}
        >
          <SurfaceIcon size={11.5} strokeWidth={1.8} />
          <span>{surface.label}</span>
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        <div style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)", lineHeight: 1.4 }}>
          {card.targetName}
        </div>
        <div
          style={{
            fontSize: 13,
            color: "var(--m-ink-2)",
            lineHeight: 1.5,
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {card.actionSummary}
        </div>
      </div>

      {isPending && (
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 7, marginTop: 3 }}>
          {card.kind === "login_required" ? (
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
