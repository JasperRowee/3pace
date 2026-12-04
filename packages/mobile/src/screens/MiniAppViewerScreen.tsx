import React, { useState } from "react";
import type { MiniAppItem } from "@3pace/shared";
import { ArrowLeft, CheckCircle2, Globe, LogOut, RefreshCw, ShieldCheck } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";

export interface MiniAppViewerScreenProps {
  app: MiniAppItem;
  signedInOverride?: boolean;
  api: MobileApiClient;
  onToggleSignedInLocal: (appId: string, signedIn: boolean) => void;
  onBack: () => void;
}

export function MiniAppViewerScreen({
  app,
  signedInOverride,
  api,
  onToggleSignedInLocal,
  onBack,
}: MiniAppViewerScreenProps) {
  const signedIn = signedInOverride ?? app.sessionSignedIn;
  const [iframeKey, setIframeKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefreshSession = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      setIframeKey((k) => k + 1);
      await api.markMiniAppSignedIn(app.id, true);
    } finally {
      setRefreshing(false);
    }
  };

  const handleMarkSignedIn = async () => {
    onToggleSignedInLocal(app.id, true);
    setIframeKey((k) => k + 1);
    await api.markMiniAppSignedIn(app.id, true);
  };

  const handleResetSession = async () => {
    onToggleSignedInLocal(app.id, false);
    await api.markMiniAppSignedIn(app.id, false);
  };

  return (
    <SwipeBackScreen onBack={onBack}>
      <div className="tp-safe-top tp-hairline-b" style={{ background: "var(--m-canvas)" }}>
        <div
          style={{
            height: 52,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 14px 0 8px",
            gap: 8,
          }}
        >
          <button
            type="button"
            onClick={onBack}
            className="tp-tap"
            style={{
              width: 34,
              minWidth: 34,
              height: 34,
              minHeight: 34,
              borderRadius: 10,
              border: "none",
              background: "transparent",
              color: "var(--m-ink)",
            }}
          >
            <ArrowLeft size={19} strokeWidth={2} />
          </button>

          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15.5, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {app.name}
            </div>
            <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
              {app.readDefaultAllow ? "读取默认放行" : "受限读取"} · {app.writeRequiresConfirmCard ? "写入需确认卡" : "直接写入"}
            </div>
          </div>

          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: "3px 9px",
              borderRadius: 999,
              background: signedIn ? "var(--m-subtle)" : "var(--m-capsule-bg)",
              color: signedIn ? "var(--m-ink-2)" : "var(--m-capsule-ink)",
            }}
          >
            {signedIn ? "会话就绪" : "待验证"}
          </span>
        </div>
      </div>

      <div
        className="tp-hairline-b"
        style={{
          padding: "8px 16px",
          background: "var(--m-card-soft)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--m-ink-2)" }}>
          <ShieldCheck size={14} />
          <span>{signedIn ? "Mac 浏览器 Cookie 会话已持久化" : "需完成一次登录验证"}</span>
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {signedIn ? (
            <>
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleRefreshSession()}
                className="tp-tap"
                style={{
                  height: 28,
                  minHeight: 28,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  fontSize: 11.5,
                  fontWeight: 600,
                  gap: 4,
                  opacity: refreshing ? 0.6 : 1,
                }}
              >
                <RefreshCw size={12} className={refreshing ? "animate-spin" : undefined} />
                <span>{refreshing ? "刷新中" : "刷新会话"}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleResetSession()}
                className="tp-tap"
                style={{
                  height: 28,
                  minHeight: 28,
                  padding: "0 9px",
                  borderRadius: 999,
                  border: "1px solid var(--m-border)",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  fontSize: 11.5,
                  fontWeight: 500,
                  gap: 3.5,
                }}
              >
                <LogOut size={11.5} />
                <span>重新登录</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleMarkSignedIn()}
              className="tp-tap"
              style={{
                height: 28,
                minHeight: 28,
                padding: "0 11px",
                borderRadius: 999,
                border: "none",
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
                fontSize: 11.5,
                fontWeight: 600,
                gap: 4,
              }}
            >
              <CheckCircle2 size={12} /> 已完成登录
            </button>
          )}
        </div>
      </div>

      <div className="tp-scroll-y tp-safe-bottom" style={{ display: "flex", flexDirection: "column" }}>
        {app.kind === "html" && app.htmlContent ? (
          <iframe
            key={iframeKey}
            title={app.name}
            srcDoc={app.htmlContent}
            sandbox="allow-scripts allow-forms"
            style={{ flex: 1, width: "100%", minHeight: 420, border: "none", background: "var(--m-canvas)" }}
          />
        ) : (
          <div style={{ padding: 16 }}>
            <div className="tp-light-card" style={{ padding: 16 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Globe size={17} />
                <span style={{ fontSize: 15.5, fontWeight: 700 }}>{app.name}</span>
              </div>
              <div style={{ fontSize: 13.5, color: "var(--m-ink-2)", marginTop: 6, lineHeight: 1.5 }}>{app.description}</div>
              {app.url && (
                <div style={{ fontSize: 12, fontFamily: "var(--font-mono)", color: "var(--m-ink-3)", marginTop: 8 }}>
                  {app.url}
                </div>
              )}
              <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", marginTop: 12, lineHeight: 1.55 }}>
                该小应用运行于配对 Mac 宿主机的持久化受控工作区中。AI 读取数据无需打扰，任何提交或写入操作均会在会话内弹出确认卡由你在手机端一键拍板。
              </div>
            </div>
          </div>
        )}
      </div>
    </SwipeBackScreen>
  );
}
