import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isLocalMiniAppUrl,
  normalizeMiniAppPermissions,
  type Bot,
  type Friend,
  type MiniAppDuoLayoutPayload,
  type MiniAppDuoRailItem,
  type MiniAppItem,
  type MiniAppPermissions,
  type Project,
} from "@3pace/shared";
import { BotAvatar, Switch } from "@3pace/ui";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  LogOut,
  Maximize2,
  Minimize2,
  Play,
  RefreshCw,
  RotateCw,
  Share2,
  Shield,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { useDuoLayout } from "../useDuoLayout.ts";
import { MobileShareSheet } from "./MobileShareSheet.tsx";

export type MiniAppAccessPolicy = "normal" | "automation_only" | "readonly_locked";

type MiniAppPermsWithPolicy = MiniAppPermissions & {
  accessPolicy?: MiniAppAccessPolicy;
};

type MiniAppItemWithPolicy = MiniAppItem & {
  accessPolicy?: MiniAppAccessPolicy;
};

export interface MiniAppViewerScreenProps {
  app: MiniAppItem;
  bots?: Bot[];
  friends?: Friend[];
  projects?: Project[];
  signedInOverride?: boolean;
  isOffline?: boolean;
  api: MobileApiClient;
  onRefresh?: () => Promise<void>;
  onToggleSignedInLocal: (appId: string, signedIn: boolean) => void;
  onDuoRailItemsChange?: (items: MiniAppDuoRailItem[] | null, activeId?: string | null) => void;
  duoRailSelectEvent?: { seq: number; itemId: string } | null;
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

interface NativeOrientationBridge {
  postMessage?: (msg: { mode: "landscape" | "portrait" }) => void;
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

function postNativeOrientation(mode: "landscape" | "portrait"): void {
  if (typeof window === "undefined") return;
  try {
    const bridge = (
      window as unknown as {
        webkit?: { messageHandlers?: { threePaceOrientation?: NativeOrientationBridge } };
      }
    ).webkit?.messageHandlers?.threePaceOrientation;
    bridge?.postMessage?.({ mode });
  } catch {
    // Safe no-op on web
  }
}

function isLandscapeViewport(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth > window.innerHeight && window.innerWidth >= 520;
}

const MINIAPP_HTML_CACHE_PREFIX = "3pace_miniapp_html_";

function readCachedMiniAppHtml(appId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(`${MINIAPP_HTML_CACHE_PREFIX}${appId}`);
  } catch {
    return null;
  }
}

function writeCachedMiniAppHtml(appId: string, html: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${MINIAPP_HTML_CACHE_PREFIX}${appId}`, html);
  } catch {
    // Ignore storage quota errors
  }
}

function injectOfflineMobileHint(html: string): string {
  const hintScript =
    '<script>window.threePaceApp = Object.assign(window.threePaceApp || {}, { device: "mobile", isMobile: true, offline: true });</script>';
  if (/<head(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${hintScript}`);
  }
  if (/<html(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<html(\s[^>]*)?>/i, (m) => `${m}${hintScript}`);
  }
  return `${hintScript}${html}`;
}

function resolveAccessPolicy(app: MiniAppItem, perms: MiniAppPermissions): MiniAppAccessPolicy {
  const fromPerms = (perms as MiniAppPermsWithPolicy).accessPolicy;
  if (fromPerms === "automation_only" || fromPerms === "readonly_locked" || fromPerms === "normal") {
    return fromPerms;
  }
  const fromApp = (app as MiniAppItemWithPolicy).accessPolicy;
  if (fromApp === "automation_only" || fromApp === "readonly_locked" || fromApp === "normal") {
    return fromApp;
  }
  return "normal";
}

const ACCESS_POLICY_OPTIONS: ReadonlyArray<{
  value: MiniAppAccessPolicy;
  label: string;
  hint: string;
}> = [
  { value: "normal", label: "正常", hint: "按下方读写权限与确认卡策略运行" },
  { value: "automation_only", label: "仅允许自动化", hint: "仅定时任务/自动化可操作，对话 Bot 受限" },
  { value: "readonly_locked", label: "全局只读锁", hint: "禁止任何写入与修改，仅允许读取查看" },
];

export function MiniAppViewerScreen({
  app,
  bots = [],
  friends = [],
  projects = [],
  signedInOverride,
  isOffline = false,
  api,
  onRefresh,
  onToggleSignedInLocal,
  onDuoRailItemsChange,
  duoRailSelectEvent,
  onBack,
}: MiniAppViewerScreenProps) {
  const { isDuoWide, isSplitWide, railEdge, width, height } = useDuoLayout();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const onDuoRailItemsChangeRef = useRef(onDuoRailItemsChange);
  onDuoRailItemsChangeRef.current = onDuoRailItemsChange;

  const signedIn = signedInOverride ?? app.sessionSignedIn;
  const [iframeKey, setIframeKey] = useState(0);
  const [renderVersion, setRenderVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [permSheetOpen, setPermSheetOpen] = useState(false);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [savingPerms, setSavingPerms] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [orientationMode, setOrientationMode] = useState<"landscape" | "portrait">("portrait");
  const [navigatorOffline, setNavigatorOffline] = useState<boolean>(
    () => typeof navigator !== "undefined" && navigator.onLine === false,
  );
  const [cachedHtml, setCachedHtml] = useState<string | null>(() =>
    app.kind === "html" ? app.htmlContent || readCachedMiniAppHtml(app.id) : null,
  );

  // Fullscreen auto-collapsing & vertically draggable edge handle state
  const [edgeBarExpanded, setEdgeBarExpanded] = useState(false);
  const [edgeTopPct, setEdgeTopPct] = useState(38);
  const edgeCollapseTimerRef = useRef<number | null>(null);
  const edgeDragRef = useRef<{
    active: boolean;
    startY: number;
    startTopPct: number;
    moved: boolean;
  }>({ active: false, startY: 0, startTopPct: 38, moved: false });
  const manualExitFullscreenRef = useRef(false);
  const lastLandscapeRef = useRef(isLandscapeViewport());

  const normalizedPerms = useMemo(() => normalizeMiniAppPermissions(app), [app]);
  const [draftPerms, setDraftPerms] = useState<MiniAppPermsWithPolicy>(() => ({
    ...normalizedPerms,
    accessPolicy: resolveAccessPolicy(app, normalizedPerms),
  }));

  useEffect(() => {
    setDraftPerms({
      ...normalizedPerms,
      accessPolicy: resolveAccessPolicy(app, normalizedPerms),
    });
  }, [app, normalizedPerms]);

  // Cache HTML content for offline playback whenever available
  useEffect(() => {
    if (app.kind !== "html") {
      setCachedHtml(null);
      return;
    }
    if (app.htmlContent) {
      writeCachedMiniAppHtml(app.id, app.htmlContent);
      setCachedHtml(app.htmlContent);
    } else {
      setCachedHtml(readCachedMiniAppHtml(app.id));
    }
  }, [app.id, app.kind, app.htmlContent]);

  // Track browser online/offline state
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = () => setNavigatorOffline(false);
    const onOffline = () => setNavigatorOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  // Reset renderVersion only when switching to a different MiniApp
  useEffect(() => {
    setRenderVersion(0);
    setIframeKey(0);
    manualExitFullscreenRef.current = false;
  }, [app.id]);

  const effectiveOffline = isOffline || navigatorOffline;
  const effectiveHtmlContent = app.htmlContent || cachedHtml;
  const isHtmlApp = app.kind === "html" && Boolean(effectiveHtmlContent);
  const isLocalApp =
    !isHtmlApp && (isLocalMiniAppUrl(app.url) || Boolean(app.localPath) || Boolean(app.startCommand));
  const isExternalWebApp = !isHtmlApp && !isLocalApp && Boolean(app.url);
  const isHttpWebUrl = Boolean(app.url && /^https?:\/\//i.test(app.url.trim()));
  const hasMacServerConnection =
    !effectiveOffline &&
    (Boolean(api.baseUrl?.trim()) ||
      (typeof window !== "undefined" &&
        (window.location.protocol === "http:" || window.location.protocol === "https:")));
  const appKind = (app as MiniAppItem & { appKind?: string }).appKind;
  const shouldUseMacWebProxy =
    isExternalWebApp &&
    (appKind === "web" || app.kind === "url" || isHttpWebUrl) &&
    hasMacServerConnection;
  const hasLocalServiceControl = Boolean(app.startCommand?.trim() || app.localPath?.trim());
  const hasIframe = isHtmlApp || isLocalApp || (isExternalWebApp && Boolean(app.url));

  // Only auto-enter fullscreen on real orientation change (never on keyboard/tiny resize),
  // and respect manual fullscreen exit until orientation returns to portrait.
  useEffect(() => {
    if (!hasIframe || typeof window === "undefined") return;
    let orientationTimer: number | null = null;
    const syncOrientation = () => {
      const nextLandscape = isLandscapeViewport();
      if (!nextLandscape) {
        manualExitFullscreenRef.current = false;
      } else if (!lastLandscapeRef.current && !manualExitFullscreenRef.current) {
        setIsFullscreen(true);
      }
      lastLandscapeRef.current = nextLandscape;
    };
    const handleOrientationChange = () => {
      syncOrientation();
      if (orientationTimer !== null) window.clearTimeout(orientationTimer);
      orientationTimer = window.setTimeout(() => {
        orientationTimer = null;
        syncOrientation();
      }, 160);
    };
    window.addEventListener("orientationchange", handleOrientationChange);
    const screenOrientation = window.screen?.orientation;
    screenOrientation?.addEventListener?.("change", handleOrientationChange);
    return () => {
      if (orientationTimer !== null) window.clearTimeout(orientationTimer);
      window.removeEventListener("orientationchange", handleOrientationChange);
      screenOrientation?.removeEventListener?.("change", handleOrientationChange);
    };
  }, [hasIframe]);

  // Stabilized render URL: does NOT change on routine app.updatedAt snapshot ticks;
  // only changes when app.id changes or user explicitly taps refresh (renderVersion).
  const authedRenderUrl = useMemo(
    () =>
      api.buildAuthedUrl(
        `/api/mini-apps/${encodeURIComponent(app.id)}/render${renderVersion > 0 ? `?v=${renderVersion}` : ""}`,
      ),
    [api, app.id, renderVersion],
  );

  const authedProxyUrl = useMemo(
    () => api.buildAuthedUrl(`/api/mini-apps/${encodeURIComponent(app.id)}/proxy/`),
    [api, app.id],
  );

  const offlineSrcDoc = useMemo(() => {
    if (!isHtmlApp || !effectiveOffline || !effectiveHtmlContent) return null;
    return injectOfflineMobileHint(effectiveHtmlContent);
  }, [isHtmlApp, effectiveOffline, effectiveHtmlContent]);

  const iframeSrc = offlineSrcDoc
    ? undefined
    : isHtmlApp
      ? authedRenderUrl
      : isLocalApp || shouldUseMacWebProxy
        ? authedProxyUrl
        : app.url ?? "";

  const effectiveFullscreen = isFullscreen && hasIframe && Boolean(offlineSrcDoc || iframeSrc);

  const sendDuoLayoutToIframe = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const layout: MiniAppDuoLayoutPayload = {
      isDuo: isDuoWide,
      isSplitWide,
      railEdge,
      railWidth: isDuoWide ? 68 : 0,
      viewport: { width, height },
    };
    try {
      win.postMessage({ type: "3pace:duo:layout", layout }, "*");
    } catch {
      // Safe no-op if iframe window cannot accept messages yet
    }
  }, [isDuoWide, isSplitWide, railEdge, width, height]);

  // Push updated Duo layout metrics whenever viewport / rail state changes
  useEffect(() => {
    sendDuoLayoutToIframe();
  }, [sendDuoLayoutToIframe]);

  // Listen for MiniApp Duo bridge messages (ready / setRailItems / clearRailItems)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleMessage = (e: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow;
      if (iframeWin && e.source && e.source !== iframeWin) return;
      const data = e.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object" || typeof data.type !== "string") return;

      if (data.type === "3pace:duo:ready") {
        sendDuoLayoutToIframe();
        return;
      }

      if (data.type === "3pace:duo:clearRailItems") {
        onDuoRailItemsChangeRef.current?.(null, null);
        return;
      }

      if (data.type === "3pace:duo:setRailItems") {
        const rawItems = Array.isArray(data.items) ? data.items : [];
        const sanitized: MiniAppDuoRailItem[] = [];
        for (const raw of rawItems) {
          if (sanitized.length >= 6) break;
          if (!raw || typeof raw !== "object") continue;
          const rec = raw as Record<string, unknown>;
          const id = typeof rec.id === "string" ? rec.id.trim() : "";
          const label = typeof rec.label === "string" ? rec.label.trim() : "";
          if (!id || !label) continue;
          const icon = typeof rec.icon === "string" && rec.icon.trim() ? rec.icon.trim() : undefined;
          const badge =
            typeof rec.badge === "number" || (typeof rec.badge === "string" && rec.badge.trim())
              ? rec.badge
              : undefined;
          const active = typeof rec.active === "boolean" ? rec.active : undefined;
          sanitized.push({
            id,
            label,
            ...(icon !== undefined ? { icon } : {}),
            ...(badge !== undefined ? { badge } : {}),
            ...(active !== undefined ? { active } : {}),
          });
        }
        const explicitActiveId =
          typeof data.activeId === "string" && data.activeId.trim() ? data.activeId.trim() : null;
        const activeId =
          explicitActiveId ?? sanitized.find((item) => item.active)?.id ?? null;
        onDuoRailItemsChangeRef.current?.(sanitized.length > 0 ? sanitized : null, activeId);
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [sendDuoLayoutToIframe]);

  // Forward custom Duo rail selection events into the MiniApp iframe
  useEffect(() => {
    if (!duoRailSelectEvent?.itemId) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(
        { type: "3pace:duo:railSelect", itemId: duoRailSelectEvent.itemId },
        "*",
      );
    } catch {
      // ignore
    }
  }, [duoRailSelectEvent]);

  // Reset custom host rail items when switching apps or unmounting
  useEffect(() => {
    onDuoRailItemsChangeRef.current?.(null, null);
    return () => {
      onDuoRailItemsChangeRef.current?.(null, null);
    };
  }, [app.id]);

  // Video-like native landscape rotation on fullscreen enter/exit and unmount
  useEffect(() => {
    if (effectiveFullscreen) {
      setOrientationMode("landscape");
      postNativeOrientation("landscape");
    } else {
      setOrientationMode("portrait");
      postNativeOrientation("portrait");
    }
  }, [effectiveFullscreen]);

  useEffect(() => {
    return () => {
      postNativeOrientation("portrait");
      if (edgeCollapseTimerRef.current !== null) {
        window.clearTimeout(edgeCollapseTimerRef.current);
      }
    };
  }, []);

  // Auto-collapse fullscreen edge handle after 3 seconds
  const scheduleEdgeCollapse = () => {
    if (edgeCollapseTimerRef.current !== null) {
      window.clearTimeout(edgeCollapseTimerRef.current);
    }
    edgeCollapseTimerRef.current = window.setTimeout(() => {
      edgeCollapseTimerRef.current = null;
      setEdgeBarExpanded(false);
    }, 3000);
  };

  useEffect(() => {
    if (!effectiveFullscreen) {
      setEdgeBarExpanded(false);
      if (edgeCollapseTimerRef.current !== null) {
        window.clearTimeout(edgeCollapseTimerRef.current);
        edgeCollapseTimerRef.current = null;
      }
      return;
    }
    // Briefly show expanded controls when entering fullscreen, then auto-collapse after 3s
    setEdgeBarExpanded(true);
    scheduleEdgeCollapse();
  }, [effectiveFullscreen]);

  const handleToggleFullscreen = () => {
    setIsFullscreen((prev) => {
      const next = !prev;
      manualExitFullscreenRef.current = !next;
      return next;
    });
  };

  const handleExitFullscreen = () => {
    manualExitFullscreenRef.current = true;
    setIsFullscreen(false);
  };

  const handleExplicitReload = () => {
    setRenderVersion((v) => v + 1);
    setIframeKey((k) => k + 1);
  };

  const handleToggleOrientation = () => {
    const next = orientationMode === "landscape" ? "portrait" : "landscape";
    setOrientationMode(next);
    postNativeOrientation(next);
    scheduleEdgeCollapse();
  };

  const handleEdgePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    edgeDragRef.current = {
      active: true,
      startY: e.clientY,
      startTopPct: edgeTopPct,
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleEdgePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = edgeDragRef.current;
    if (!drag.active) return;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dy) > 6) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    const vh = Math.max(320, window.innerHeight || 700);
    const nextPct = Math.min(84, Math.max(12, drag.startTopPct + (dy / vh) * 100));
    setEdgeTopPct(nextPct);
  };

  const handleEdgePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = edgeDragRef.current;
    if (!drag.active) return;
    const wasDrag = drag.moved;
    drag.active = false;
    drag.moved = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (!wasDrag) {
      setEdgeBarExpanded((prev) => {
        const next = !prev;
        if (next) scheduleEdgeCollapse();
        return next;
      });
    }
  };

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
      handleExplicitReload();
      await api.markMiniAppSignedIn(app.id, true);
    } finally {
      setRefreshing(false);
    }
  };

  const handleMarkSignedIn = async () => {
    onToggleSignedInLocal(app.id, true);
    handleExplicitReload();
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
        window.setTimeout(() => handleExplicitReload(), 600);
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

  const persistPermissions = async (nextPerms: MiniAppPermsWithPolicy) => {
    setDraftPerms(nextPerms);
    setSavingPerms(true);
    try {
      const ok = await api.updateMiniApp(app.id, {
        permissions: nextPerms,
        accessPolicy: nextPerms.accessPolicy ?? "normal",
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
    const nextPerms: MiniAppPermsWithPolicy = {
      ...draftPerms,
      allowedBotIds: nextIds.length > 0 ? nextIds : undefined,
    };
    void persistPermissions(nextPerms);
  };

  const activeAccessPolicy: MiniAppAccessPolicy = draftPerms.accessPolicy ?? "normal";
  const accessLockBadgeLabel =
    activeAccessPolicy === "readonly_locked"
      ? "只读锁"
      : activeAccessPolicy === "automation_only"
        ? "仅自动化"
        : null;

  const modeBadgeLabel = isHtmlApp
    ? offlineSrcDoc
      ? "离线缓存"
      : "团队小应用"
    : isLocalApp
      ? "Mac 本地服务"
      : "Web 应用";

  return (
    <SwipeBackScreen
      onBack={onBack}
      disabled={effectiveFullscreen}
      style={effectiveFullscreen ? { zIndex: 9999, animation: "none" } : undefined}
    >
      {/* Top Navigation Bar (hidden via CSS in fullscreen so the iframe tree never unmounts) */}
      <div
        className="tp-safe-top tp-hairline-b"
        style={{
          background: "var(--m-canvas)",
          display: effectiveFullscreen ? "none" : undefined,
        }}
      >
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
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <span
                style={{
                  fontSize: 15.5,
                  fontWeight: 700,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {app.name}
              </span>
              {accessLockBadgeLabel && (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    padding: "1px 6px",
                    borderRadius: 999,
                    fontSize: 10,
                    fontWeight: 600,
                    flexShrink: 0,
                    background:
                      activeAccessPolicy === "readonly_locked"
                        ? "rgba(220, 38, 38, 0.1)"
                        : "rgba(217, 119, 6, 0.12)",
                    color: activeAccessPolicy === "readonly_locked" ? "#DC2626" : "#B45309",
                  }}
                >
                  <Lock size={9.5} strokeWidth={2.2} />
                  <span>{accessLockBadgeLabel}</span>
                </span>
              )}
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

          <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
            {isExternalWebApp && Boolean(app.url) && (
              <button
                type="button"
                onClick={handleOpenExternalBrowser}
                className="tp-tap"
                aria-label="在独立浏览器中打开"
                title="在独立浏览器中打开"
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
                <ExternalLink size={13} />
              </button>
            )}

            {hasIframe && (
              <button
                type="button"
                onClick={handleToggleFullscreen}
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
              onClick={handleExplicitReload}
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
              aria-label="共享"
              style={{
                width: 30,
                minWidth: 30,
                height: 30,
                minHeight: 30,
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
              }}
            >
              <Share2 size={13} />
            </button>

            <button
              type="button"
              onClick={() => setPermSheetOpen(true)}
              className="tp-tap"
              aria-label="权限"
              style={{
                width: 30,
                minWidth: 30,
                height: 30,
                minHeight: 30,
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: activeAccessPolicy !== "normal" ? "var(--m-capsule-bg)" : "var(--m-surface)",
                color: activeAccessPolicy !== "normal" ? "var(--m-capsule-ink)" : "var(--m-ink)",
              }}
            >
              <Shield size={13} />
            </button>
          </div>
        </div>
      </div>

      {/* Contextual Status / Control Bar for Local Mac Services */}
      {isLocalApp && (
        <div
          className="tp-hairline-b"
          style={{
            padding: "7px 14px",
            background: "var(--m-card-soft)",
            display: effectiveFullscreen ? "none" : "flex",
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

      {/* Single Persistent Main Content Surface (Zero-Reload Fullscreen via CSS Positioning) */}
      <div
        key="miniapp-iframe-stage"
        className={effectiveFullscreen ? undefined : "tp-safe-bottom"}
        style={
          effectiveFullscreen
            ? {
                position: "fixed",
                inset: 0,
                width: "100vw",
                height: "100dvh",
                zIndex: 9999,
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
                overscrollBehavior: "none",
                background: "var(--m-canvas)",
              }
            : {
                flex: 1,
                minHeight: 0,
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
                overscrollBehavior: "none",
                background: "var(--m-canvas)",
              }
        }
      >
        {hasIframe && (offlineSrcDoc || iframeSrc) ? (
          <iframe
            ref={iframeRef}
            key={iframeKey}
            title={app.name}
            src={offlineSrcDoc ? undefined : iframeSrc}
            srcDoc={offlineSrcDoc ?? undefined}
            onLoad={sendDuoLayoutToIframe}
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

        {/* Fullscreen Auto-Collapsing Draggable Edge Handle */}
        {effectiveFullscreen && (
          <>
            {edgeBarExpanded && (
              <div
                onClick={() => setEdgeBarExpanded(false)}
                style={{
                  position: "fixed",
                  inset: 0,
                  zIndex: 9999,
                  background: "transparent",
                }}
              />
            )}
            <div
              style={{
                position: "fixed",
                right: 0,
                top: `${edgeTopPct}%`,
                transform: "translateY(-50%)",
                zIndex: 10000,
                display: "inline-flex",
                alignItems: "center",
                touchAction: "none",
              }}
            >
              {edgeBarExpanded ? (
                <div
                  style={{
                    marginRight: "max(10px, env(safe-area-inset-right))",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "4px 6px",
                    borderRadius: 999,
                    background: "rgba(20, 20, 24, 0.76)",
                    backdropFilter: "blur(14px)",
                    WebkitBackdropFilter: "blur(14px)",
                    border: "0.5px solid rgba(255, 255, 255, 0.18)",
                    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.36)",
                  }}
                >
                  <button
                    type="button"
                    aria-label="刷新"
                    onClick={() => {
                      handleExplicitReload();
                      scheduleEdgeCollapse();
                    }}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      padding: "0 9px",
                      borderRadius: 999,
                      border: "none",
                      background: "transparent",
                      color: "#ffffff",
                      fontSize: 11.5,
                      fontWeight: 550,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <RefreshCw size={12.5} />
                    <span>刷新</span>
                  </button>
                  <button
                    type="button"
                    aria-label="旋转"
                    onClick={handleToggleOrientation}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      padding: "0 9px",
                      borderRadius: 999,
                      border: "none",
                      background: "transparent",
                      color: "#ffffff",
                      fontSize: 11.5,
                      fontWeight: 550,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <RotateCw size={12.5} />
                    <span>旋转</span>
                  </button>
                  <button
                    type="button"
                    aria-label="退出全屏"
                    onClick={handleExitFullscreen}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      padding: "0 9px",
                      borderRadius: 999,
                      border: "none",
                      background: "rgba(255, 255, 255, 0.14)",
                      color: "#ffffff",
                      fontSize: 11.5,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <Minimize2 size={12} />
                    <span>退出全屏</span>
                  </button>
                </div>
              ) : (
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="展开全屏控制条"
                  onPointerDown={handleEdgePointerDown}
                  onPointerMove={handleEdgePointerMove}
                  onPointerUp={handleEdgePointerUp}
                  onPointerCancel={handleEdgePointerUp}
                  style={{
                    width: 20,
                    height: 46,
                    borderRadius: "10px 0 0 10px",
                    background: "rgba(20, 20, 24, 0.44)",
                    backdropFilter: "blur(10px)",
                    WebkitBackdropFilter: "blur(10px)",
                    border: "0.5px solid rgba(255, 255, 255, 0.16)",
                    borderRight: "none",
                    color: "rgba(255, 255, 255, 0.86)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "grab",
                    boxShadow: "-2px 4px 12px rgba(0, 0, 0, 0.22)",
                  }}
                >
                  <ChevronLeft size={13} strokeWidth={2.2} />
                </div>
              )}
            </div>
          </>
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
              {/* MiniApp Access Policy Lock Selector */}
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12.5, fontWeight: 600, color: "var(--m-ink)" }}>
                    <Lock size={13} />
                    <span>访问锁策略</span>
                  </span>
                  {accessLockBadgeLabel && (
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: activeAccessPolicy === "readonly_locked" ? "#DC2626" : "#B45309",
                      }}
                    >
                      已开启 · {accessLockBadgeLabel}
                    </span>
                  )}
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                    gap: 4,
                    padding: 3,
                    borderRadius: 12,
                    background: "var(--m-subtle)",
                    border: "0.5px solid var(--m-border)",
                  }}
                >
                  {ACCESS_POLICY_OPTIONS.map((opt) => {
                    const selected = activeAccessPolicy === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() =>
                          void persistPermissions({
                            ...draftPerms,
                            accessPolicy: opt.value,
                          })
                        }
                        className="tp-tap"
                        style={{
                          height: 32,
                          minHeight: 32,
                          borderRadius: 9,
                          border: "none",
                          background: selected ? "var(--m-capsule-bg)" : "transparent",
                          color: selected ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                          fontSize: 12,
                          fontWeight: selected ? 600 : 500,
                          padding: "0 4px",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", lineHeight: 1.45 }}>
                  {ACCESS_POLICY_OPTIONS.find((o) => o.value === activeAccessPolicy)?.hint}
                </div>
              </div>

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
