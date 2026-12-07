import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  isLocalMiniAppUrl,
  normalizeMiniAppPermissions,
  type Bot,
  type Friend,
  type MiniAppItem,
  type MiniAppPermissions,
  type Project,
} from "@3pace/shared";
import { BotAvatar, Switch } from "@3pace/ui";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  LogOut,
  Maximize2,
  Minimize2,
  Play,
  RefreshCw,
  Share2,
  Shield,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { MobileShareSheet } from "./MobileShareSheet.tsx";

export interface MiniAppViewerScreenProps {
  app: MiniAppItem;
  bots?: Bot[];
  friends?: Friend[];
  projects?: Project[];
  signedInOverride?: boolean;
  api: MobileApiClient;
  onRefresh?: () => Promise<void>;
  onToggleSignedInLocal: (appId: string, signedIn: boolean) => void;
  onBack: () => void;
}

interface NativeMiniAppBridge {
  postMessage?: (msg: {
    action: "open";
    url: string;
    title?: string;
    appId?: string;
  }) => void;
}

function getNativeMiniAppBridge(): NativeMiniAppBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (
    window as unknown as {
      webkit?: { messageHandlers?: { threePaceMiniApp?: NativeMiniAppBridge } };
    }
  ).webkit?.messageHandlers?.threePaceMiniApp;
  return bridge?.postMessage ? bridge : null;
}

function isLandscapeViewport(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth > window.innerHeight && window.innerWidth >= 520;
}

export function MiniAppViewerScreen({
  app,
  bots = [],
  friends = [],
  projects = [],
  signedInOverride,
  api,
  onRefresh,
  onToggleSignedInLocal,
  onBack,
}: MiniAppViewerScreenProps) {
  const signedIn = signedInOverride ?? app.sessionSignedIn;
  const [iframeKey, setIframeKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [permSheetOpen, setPermSheetOpen] = useState(false);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [savingPerms, setSavingPerms] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(() => isLandscapeViewport());
  const lastLandscapeRef = useRef(isLandscapeViewport());

  const normalizedPerms = useMemo(() => normalizeMiniAppPermissions(app), [app]);
  const [draftPerms, setDraftPerms] = useState<MiniAppPermissions>(normalizedPerms);

  useEffect(() => {
    setDraftPerms(normalizedPerms);
  }, [normalizedPerms]);

  const isHtmlApp = app.kind === "html" && Boolean(app.htmlContent);
  const isLocalApp =
    !isHtmlApp && (isLocalMiniAppUrl(app.url) || Boolean(app.localPath) || Boolean(app.startCommand));
  const isExternalWebApp = !isHtmlApp && !isLocalApp && Boolean(app.url);
  const hasLocalServiceControl = Boolean(app.startCommand?.trim() || app.localPath?.trim());
  const hasIframe = isHtmlApp || isLocalApp || (isExternalWebApp && Boolean(app.url));

  // Auto-enter fullscreen on landscape rotation (allowing manual toggle/exit anytime)
  useEffect(() => {
    if (!hasIframe || typeof window === "undefined") return;
    let orientationTimer: number | null = null;
    const syncLandscape = () => {
      const nextLandscape = isLandscapeViewport();
      if (nextLandscape && !lastLandscapeRef.current) {
        setIsFullscreen(true);
      }
      lastLandscapeRef.current = nextLandscape;
    };
    const handleOrientationChange = () => {
      syncLandscape();
      if (orientationTimer !== null) window.clearTimeout(orientationTimer);
      orientationTimer = window.setTimeout(() => {
        orientationTimer = null;
        syncLandscape();
      }, 120);
    };
    window.addEventListener("resize", syncLandscape);
    window.addEventListener("orientationchange", handleOrientationChange);
    return () => {
      if (orientationTimer !== null) window.clearTimeout(orientationTimer);
      window.removeEventListener("resize", syncLandscape);
      window.removeEventListener("orientationchange", handleOrientationChange);
    };
  }, [hasIframe]);

  const authedRenderUrl = useMemo(
    () =>
      api.buildAuthedUrl(
        `/api/mini-apps/${encodeURIComponent(app.id)}/render?v=${encodeURIComponent(String(app.updatedAt || 0))}`,
      ),
    [api, app.id, app.updatedAt],
  );

  const authedProxyUrl = useMemo(
    () => api.buildAuthedUrl(`/api/mini-apps/${encodeURIComponent(app.id)}/proxy/`),
    [api, app.id],
  );

  const selectableBots = useMemo(
    () => bots.filter((b) => b.isRemoteFriendBot !== true),
    [bots],
  );

  const showNotice = (msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => {
      setStatusNotice((cur) => (cur === msg ? null : cur));
    }, 2600);
  };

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

  const handleLaunchLocal = async () => {
    if (launching) return;
    setLaunching(true);
    try {
      const res = await api.launchMiniApp(app.id);
      if (res.ok) {
        showNotice("服务已启动，正在加载…");
        await onRefresh?.();
        window.setTimeout(() => setIframeKey((k) => k + 1), 600);
      } else {
        showNotice(res.error ?? "启动服务失败");
      }
    } finally {
      setLaunching(false);
    }
  };

  const handleStopLocal = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const res = await api.stopMiniApp(app.id);
      if (res.ok) {
        showNotice("本地服务已停止");
        await onRefresh?.();
      } else {
        showNotice(res.error ?? "停止服务失败");
      }
    } finally {
      setStopping(false);
    }
  };

  const handleOpenExternalBrowser = () => {
    const targetUrl = app.url?.trim();
    if (!targetUrl) return;
    const nativeBridge = getNativeMiniAppBridge();
    if (nativeBridge?.postMessage) {
      nativeBridge.postMessage({
        action: "open",
        url: targetUrl,
        title: app.name,
        appId: app.id,
      });
      return;
    }
    window.open(targetUrl, "_blank", "noopener,noreferrer");
  };

  const persistPermissions = async (nextPerms: MiniAppPermissions) => {
    setDraftPerms(nextPerms);
    setSavingPerms(true);
    try {
      const ok = await api.updateMiniApp(app.id, {
        permissions: nextPerms,
        readDefaultAllow: nextPerms.readDefaultAllow,
        writeRequiresConfirmCard: nextPerms.writeRequiresConfirm,
      });
      if (ok) {
        await onRefresh?.();
      }
    } finally {
      setSavingPerms(false);
    }
  };

  const toggleAllowedBot = (botId: string) => {
    const current = draftPerms.allowedBotIds ?? [];
    const exists = current.includes(botId);
    const nextIds = exists ? current.filter((id) => id !== botId) : [...current, botId];
    const nextPerms: MiniAppPermissions = {
      ...draftPerms,
      allowedBotIds: nextIds.length > 0 ? nextIds : undefined,
    };
    void persistPermissions(nextPerms);
  };

  const modeBadgeLabel = isHtmlApp ? "团队小应用" : isLocalApp ? "Mac 本地服务" : "Web 应用";
  const iframeSrc = isHtmlApp ? authedRenderUrl : isLocalApp ? authedProxyUrl : app.url ?? "";
  const effectiveFullscreen = isFullscreen && hasIframe && Boolean(iframeSrc);

  if (effectiveFullscreen) {
    const fullscreenPortal = (
      <div
        style={{
          position: "fixed",
          inset: 0,
          width: "100vw",
          height: "100dvh",
          zIndex: 9999,
          background: "var(--m-canvas)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          overscrollBehavior: "none",
        }}
      >
        <iframe
          key={iframeKey}
          title={app.name}
          src={iframeSrc}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
          style={{
            flex: 1,
            width: "100%",
            height: "100%",
            minHeight: 0,
            display: "block",
            border: "none",
            background: "var(--m-canvas)",
            overscrollBehavior: "none",
          }}
        />

        {/* Compact Translucent Top-Right Control Pill */}
        <div
          style={{
            position: "fixed",
            top: "max(12px, env(safe-area-inset-top))",
            right: "max(12px, env(safe-area-inset-right))",
            zIndex: 10000,
            display: "inline-flex",
            alignItems: "center",
            gap: 2,
            padding: "4px",
            borderRadius: 999,
            background: "rgba(20, 20, 24, 0.68)",
            backdropFilter: "blur(12px)",
            WebkitBackdropFilter: "blur(12px)",
            border: "0.5px solid rgba(255, 255, 255, 0.16)",
            boxShadow: "0 6px 20px rgba(0, 0, 0, 0.34)",
          }}
        >
          <button
            type="button"
            aria-label="刷新"
            title="刷新"
            onClick={() => setIframeKey((k) => k + 1)}
            className="tp-tap"
            style={{
              width: 34,
              minWidth: 34,
              height: 32,
              minHeight: 32,
              borderRadius: 999,
              border: "none",
              background: "transparent",
              color: "#ffffff",
              fontSize: 16,
              lineHeight: 1,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            ↻
          </button>
          <button
            type="button"
            aria-label="退出全屏"
            title="退出全屏"
            onClick={() => setIsFullscreen(false)}
            className="tp-tap"
            style={{
              width: 34,
              minWidth: 34,
              height: 32,
              minHeight: 32,
              borderRadius: 999,
              border: "none",
              background: "transparent",
              color: "#ffffff",
              fontSize: 14,
              lineHeight: 1,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            ✕
          </button>
        </div>
      </div>
    );
    return typeof document !== "undefined"
      ? createPortal(fullscreenPortal, document.body)
      : fullscreenPortal;
  }

  return (
    <SwipeBackScreen onBack={onBack}>
      <div className="tp-safe-top tp-hairline-b" style={{ background: "var(--m-canvas)" }}>
        <div
          style={{
            height: 52,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 12px 0 8px",
            gap: 8,
          }}
        >
          <button
            type="button"
            onClick={onBack}
            className="tp-tap"
            aria-label="返回"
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
            <div
              style={{
                fontSize: 15.5,
                fontWeight: 700,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {app.name}
            </div>
            <div
              style={{
                fontSize: 11,
                color: "var(--m-ink-3)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {modeBadgeLabel} · {draftPerms.readDefaultAllow ? "读取默认放行" : "受限读取"} ·{" "}
              {draftPerms.writeRequiresConfirm ? "写入需确认卡" : "直接写入"}
            </div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {hasIframe && (
              <button
                type="button"
                onClick={() => setIsFullscreen((v) => !v)}
                className="tp-tap"
                aria-label={isFullscreen ? "退出全屏" : "全屏"}
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 9px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: isFullscreen ? "var(--m-capsule-bg)" : "var(--m-surface)",
                  color: isFullscreen ? "var(--m-capsule-ink)" : "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 600,
                  gap: 4,
                }}
              >
                {isFullscreen ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
                <span>全屏</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIframeKey((k) => k + 1)}
              className="tp-tap"
              aria-label="重新加载"
              style={{
                width: 30,
                minWidth: 30,
                height: 30,
                minHeight: 30,
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
              }}
            >
              <RefreshCw size={13} />
            </button>

            <button
              type="button"
              onClick={() => setShareSheetOpen(true)}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 600,
                gap: 4,
              }}
            >
              <Share2 size={12.5} />
              <span>共享</span>
            </button>

            <button
              type="button"
              onClick={() => setPermSheetOpen(true)}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 600,
                gap: 4,
              }}
            >
              <Shield size={12.5} />
              <span>权限</span>
            </button>
          </div>
        </div>
      </div>

      {/* Contextual Status / Control Bar */}
      {isLocalApp && (
        <div
          className="tp-hairline-b"
          style={{
            padding: "7px 14px",
            background: "var(--m-card-soft)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div
            style={{
              minWidth: 0,
              flex: 1,
              fontSize: 11.5,
              color: "var(--m-ink-2)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {statusNotice ?? (app.url ? `代理访问 ${app.url}` : "通过配对 Mac 反向代理访问")}
          </div>
          {hasLocalServiceControl && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                disabled={launching}
                onClick={() => void handleLaunchLocal()}
                className="tp-tap"
                style={{
                  height: 27,
                  minHeight: 27,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 11.5,
                  fontWeight: 600,
                  gap: 4,
                  opacity: launching ? 0.65 : 1,
                }}
              >
                {launching ? <Loader2 size={11.5} className="animate-spin" /> : <Play size={11} fill="currentColor" />}
                <span>{launching ? "启动中" : "启动服务"}</span>
              </button>
              <button
                type="button"
                disabled={stopping}
                onClick={() => void handleStopLocal()}
                className="tp-tap"
                style={{
                  height: 27,
                  minHeight: 27,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 11.5,
                  fontWeight: 550,
                  gap: 4,
                  opacity: stopping ? 0.65 : 1,
                }}
              >
                {stopping ? <Loader2 size={11.5} className="animate-spin" /> : <Square size={10} fill="currentColor" />}
                <span>停止</span>
              </button>
            </div>
          )}
        </div>
      )}

      {isExternalWebApp && (
        <div
          className="tp-hairline-b"
          style={{
            padding: "8px 14px",
            background: "var(--m-card-soft)",
            display: "flex",
            flexDirection: "column",
            gap: 7,
          }}
        >
          <button
            type="button"
            onClick={handleOpenExternalBrowser}
            className="tp-tap"
            style={{
              width: "100%",
              height: 36,
              minHeight: 36,
              padding: "0 14px",
              borderRadius: 11,
              border: "none",
              background: "var(--m-capsule-bg)",
              color: "var(--m-capsule-ink)",
              fontSize: 13,
              fontWeight: 650,
              gap: 6,
            }}
          >
            <ExternalLink size={14} />
            <span>在独立浏览器中打开（支持完整登录）</span>
          </button>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              fontSize: 11,
              color: "var(--m-ink-3)",
            }}
          >
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                fontFamily: "var(--font-mono)",
              }}
            >
              {app.url}
            </span>
            <span style={{ flexShrink: 0, fontWeight: 600, color: signedIn ? "var(--m-ink-2)" : "var(--m-ink-3)" }}>
              {signedIn ? "会话就绪" : "待验证"}
            </span>
          </div>
        </div>
      )}

      {/* Main Content Surface */}
      <div
        className="tp-safe-bottom"
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          overscrollBehavior: "none",
          background: "var(--m-canvas)",
        }}
      >
        {isHtmlApp ? (
          <iframe
            key={iframeKey}
            title={app.name}
            src={authedRenderUrl}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            style={{
              flex: 1,
              width: "100%",
              height: "100%",
              minHeight: 0,
              display: "block",
              border: "none",
              background: "var(--m-canvas)",
              overscrollBehavior: "none",
            }}
          />
        ) : isLocalApp ? (
          <iframe
            key={iframeKey}
            title={app.name}
            src={authedProxyUrl}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            style={{
              flex: 1,
              width: "100%",
              height: "100%",
              minHeight: 0,
              display: "block",
              border: "none",
              background: "var(--m-canvas)",
              overscrollBehavior: "none",
            }}
          />
        ) : isExternalWebApp && app.url ? (
          <iframe
            key={iframeKey}
            title={app.name}
            src={app.url}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            style={{
              flex: 1,
              width: "100%",
              height: "100%",
              minHeight: 0,
              display: "block",
              border: "none",
              background: "var(--m-canvas)",
              overscrollBehavior: "none",
            }}
          />
        ) : (
          <div className="tp-scroll-y" style={{ padding: 16 }}>
            <div className="tp-light-card" style={{ padding: 16 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Globe size={17} />
                <span style={{ fontSize: 15.5, fontWeight: 700 }}>{app.name}</span>
              </div>
              {app.description && (
                <div style={{ fontSize: 13.5, color: "var(--m-ink-2)", marginTop: 6, lineHeight: 1.5 }}>
                  {app.description}
                </div>
              )}
              <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", marginTop: 12, lineHeight: 1.55 }}>
                该小应用尚未配置页面地址或 HTML 内容，可在桌面端补充后在此预览。
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Permissions & Session Bottom Sheet */}
      {permSheetOpen && (
        <div className="tp-sheet-backdrop" onClick={() => setPermSheetOpen(false)}>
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
              <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <Shield size={16} />
                <span style={{ fontSize: 16, fontWeight: 600 }}>小应用权限与会话</span>
                {savingPerms && <Loader2 size={13} className="animate-spin" style={{ color: "var(--m-ink-3)" }} />}
              </div>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setPermSheetOpen(false)}
                aria-label="关闭"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  minWidth: 32,
                  minHeight: 32,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="tp-scroll-y" style={{ padding: "14px 16px 24px", display: "flex", flexDirection: "column", gap: 16 }}>
              {/* Permission Toggles */}
              <div
                style={{
                  borderRadius: 14,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  overflow: "hidden",
                }}
              >
                {[
                  {
                    key: "readDefaultAllow" as const,
                    label: "读取默认放行",
                    hint: "AI 读取该小应用状态或页面数据时无需每次弹窗确认",
                    checked: draftPerms.readDefaultAllow,
                  },
                  {
                    key: "writeRequiresConfirm" as const,
                    label: "写入需确认卡",
                    hint: "任何写入、提交或修改操作前弹出确认卡由你拍板",
                    checked: draftPerms.writeRequiresConfirm,
                  },
                  {
                    key: "isolateSession" as const,
                    label: "独立会话隔离",
                    hint: "使用独立 Cookie / 存储容器隔离登录态",
                    checked: draftPerms.isolateSession,
                  },
                ].map((item, idx) => (
                  <div
                    key={item.key}
                    className={idx > 0 ? "tp-hairline-t" : undefined}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      padding: "11px 13px",
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--m-ink)" }}>{item.label}</div>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2, lineHeight: 1.45 }}>
                        {item.hint}
                      </div>
                    </div>
                    <Switch
                      checked={item.checked}
                      onChange={(next) => void persistPermissions({ ...draftPerms, [item.key]: next })}
                    />
                  </div>
                ))}
              </div>

              {/* Allowed Bots Multi-Select */}
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--m-ink)" }}>允许访问的 Bot</span>
                  <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                    {!draftPerms.allowedBotIds || draftPerms.allowedBotIds.length === 0
                      ? "全部 Bot 可访问"
                      : `已选 ${draftPerms.allowedBotIds.length} 个`}
                  </span>
                </div>
                {selectableBots.length === 0 ? (
                  <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>暂无可配置的本地 Bot</div>
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                    {selectableBots.map((bot) => {
                      const selected = Boolean(draftPerms.allowedBotIds?.includes(bot.id));
                      return (
                        <button
                          key={bot.id}
                          type="button"
                          onClick={() => toggleAllowedBot(bot.id)}
                          className="tp-tap"
                          style={{
                            height: 34,
                            minHeight: 34,
                            padding: "0 10px 0 6px",
                            borderRadius: 999,
                            border: selected ? "1px solid var(--m-capsule-bg)" : "1px solid var(--m-border)",
                            background: selected ? "var(--m-capsule-bg)" : "var(--m-surface)",
                            color: selected ? "var(--m-capsule-ink)" : "var(--m-ink)",
                            fontSize: 12.5,
                            fontWeight: selected ? 600 : 500,
                            gap: 6,
                          }}
                        >
                          <BotAvatar bot={bot} size={22} staticOnly />
                          <span>{bot.name}</span>
                          {selected && <Check size={12} strokeWidth={2.4} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Session Controls */}
              <div
                style={{
                  borderRadius: 14,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-card-soft)",
                  padding: "12px 13px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600 }}>
                    <ShieldCheck size={15} />
                    <span>{signedIn ? "会话就绪" : "待验证登录"}</span>
                  </div>
                  <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                    {signedIn ? "Mac 浏览器 Cookie 已持久化" : "需完成一次登录验证"}
                  </span>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {signedIn ? (
                    <>
                      <button
                        type="button"
                        disabled={refreshing}
                        onClick={() => void handleRefreshSession()}
                        className="tp-tap"
                        style={{
                          flex: 1,
                          height: 36,
                          minHeight: 36,
                          borderRadius: 10,
                          border: "1px solid var(--m-border)",
                          background: "var(--m-surface)",
                          color: "var(--m-ink)",
                          fontSize: 12.5,
                          fontWeight: 600,
                          gap: 5,
                          opacity: refreshing ? 0.6 : 1,
                        }}
                      >
                        <RefreshCw size={13} className={refreshing ? "animate-spin" : undefined} />
                        <span>{refreshing ? "刷新中" : "刷新会话"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResetSession()}
                        className="tp-tap"
                        style={{
                          flex: 1,
                          height: 36,
                          minHeight: 36,
                          borderRadius: 10,
                          border: "1px solid var(--m-border)",
                          background: "transparent",
                          color: "var(--m-ink-2)",
                          fontSize: 12.5,
                          fontWeight: 550,
                          gap: 5,
                        }}
                      >
                        <LogOut size={13} />
                        <span>重新登录</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleMarkSignedIn()}
                      className="tp-tap"
                      style={{
                        width: "100%",
                        height: 36,
                        minHeight: 36,
                        borderRadius: 10,
                        border: "none",
                        background: "var(--m-capsule-bg)",
                        color: "var(--m-capsule-ink)",
                        fontSize: 12.5,
                        fontWeight: 600,
                        gap: 5,
                      }}
                    >
                      <CheckCircle2 size={13.5} />
                      <span>已完成登录</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <MobileShareSheet
        open={shareSheetOpen}
        resourceKind="mini_app"
        resourceId={app.id}
        resourceTitle={app.name}
        initialVisibility={app.visibility ?? "private"}
        initialGrants={app.accessGrants ?? []}
        friends={friends}
        projects={projects}
        api={api}
        onSaved={() => {
          showNotice("已更新小应用共享设置");
          void onRefresh?.();
        }}
        onClose={() => setShareSheetOpen(false)}
      />
    </SwipeBackScreen>
  );
}
