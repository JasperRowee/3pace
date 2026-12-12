import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Friend } from "@3pace/shared";
import {
  AlertCircle,
  ArrowLeft,
  Coffee,
  Keyboard,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  Power,
  RefreshCw,
  X,
} from "lucide-react";
import {
  appendAuthTokenToUrl,
  getAuthHeaders,
  getNativeConfig,
  type MobileApiClient,
  type ThreePaceNativeConfig,
} from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";

interface RemoteControlStatus {
  ok: boolean;
  enabled: boolean;
  hostname: string;
  frontmostApp: string | null;
  caffeinateActive: boolean;
}

interface ActionBannerError {
  code: string;
  message: string;
  retryPayload?: Record<string, unknown>;
}

export interface RemoteControlSheetProps {
  apiBase: string;
  api?: MobileApiClient;
  friends?: Friend[];
  initialTarget?: "self" | string;
  onClose: () => void;
}

const RTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
];
const RTC_CONNECT_TIMEOUT_MS = 4_500;
const RTC_DC_ALLOWED_ACTIONS = new Set([
  "click",
  "double_click",
  "right_click",
  "scroll",
  "hotkey",
  "type_text",
  "move",
]);
const MIN_ZOOM_SCALE = 1;
const MAX_ZOOM_SCALE = 3.5;

type MobileRtcState = "connecting" | "connected" | "fallback" | "closed";

interface ViewportZoomState {
  scale: number;
  tx: number;
  ty: number;
}

interface ViewportGestureState {
  mode: "one" | "pinch";
  stageEl: HTMLDivElement;
  startTime: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  totalMove: number;
  moved: boolean;
  panned: boolean;
  longPressFired: boolean;
  longPressTimer: number | null;
  pinchStartDist: number;
  pinchStartScale: number;
  pinchAnchorContentX: number;
  pinchAnchorContentY: number;
}

function preferH264RecvTransceiver(transceiver: RTCRtpTransceiver): void {
  try {
    if (typeof transceiver.setCodecPreferences !== "function") return;
    if (typeof RTCRtpReceiver === "undefined" || typeof RTCRtpReceiver.getCapabilities !== "function") return;
    const caps = RTCRtpReceiver.getCapabilities("video");
    if (!caps || !Array.isArray(caps.codecs) || caps.codecs.length === 0) return;
    const h264 = caps.codecs.filter((c) => c.mimeType.toLowerCase() === "video/h264");
    if (h264.length === 0) return;
    const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== "video/h264");
    transceiver.setCodecPreferences([...h264, ...rest]);
  } catch {
    // Ignore unsupported codec preference errors
  }
}

function clampZoomTransform(
  scale: number,
  tx: number,
  ty: number,
  stageW: number,
  stageH: number,
): ViewportZoomState {
  const clampedScale = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, scale));
  if (clampedScale <= 1.01 || stageW <= 0 || stageH <= 0) {
    return { scale: 1, tx: 0, ty: 0 };
  }
  const minTx = stageW * (1 - clampedScale);
  const minTy = stageH * (1 - clampedScale);
  return {
    scale: clampedScale,
    tx: Math.max(minTx, Math.min(0, tx)),
    ty: Math.max(minTy, Math.min(0, ty)),
  };
}

const MAC_FUNCTION_KEYS: ReadonlyArray<{ label: string; keys: string; ariaLabel: string }> = [
  { label: "Esc", keys: "escape", ariaLabel: "Escape" },
  { label: "Tab", keys: "tab", ariaLabel: "Tab" },
  { label: "⌘C", keys: "cmd+c", ariaLabel: "复制" },
  { label: "⌘V", keys: "cmd+v", ariaLabel: "粘贴" },
  { label: "⌫", keys: "backspace", ariaLabel: "退格" },
];

interface TrackpadTouchState {
  mode: "one" | "two" | "three" | "double_drag";
  startTime: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastTs: number;
  totalMove: number;
  moved: boolean;
  longPressFired: boolean;
  longPressTimer: number | null;
  twoFingerLastMidX: number;
  twoFingerLastMidY: number;
  twoFingerMoved: boolean;
  twoFingerTotalMove: number;
  twoFingerStartDist: number;
  pinchFired: boolean;
  lastPinchSentAt: number;
  threeFingerStartX: number;
  threeFingerStartY: number;
  threeFingerFired: boolean;
  accumScrollDx: number;
  accumScrollDy: number;
  lastScrollSentAt: number;
}

function classifyErrorHint(code: string | undefined, fallbackMessage?: string): string {
  switch (code) {
    case "remote_control_disabled":
      return fallbackMessage || "请先开启电脑端远程控制开关";
    case "accessibility_denied":
      return (
        fallbackMessage ||
        "需要授予 Mac「辅助功能」权限：系统设置 → 隐私与安全性 → 辅助功能 → 允许 3pace"
      );
    case "screen_recording_denied":
    case "screen_capture_failed":
      return (
        fallbackMessage ||
        "截屏失败：请在 Mac 上打开「系统设置 → 隐私与安全性 → 屏幕录制」允许 3pace"
      );
    case "unauthorized":
      return fallbackMessage || "配对令牌校验失败，请检查配对状态后重试";
    default:
      return fallbackMessage || "操作失败，请重试";
  }
}

export function RemoteControlSheet({ apiBase, api, friends = [], initialTarget, onClose }: RemoteControlSheetProps) {
  const [nativeConfig, setNativeConfig] = useState<ThreePaceNativeConfig>(() => getNativeConfig() ?? {});

  // Eligible online accepted friends for peer remote control
  const onlineFriends = useMemo(
    () => friends.filter((f) => !f.removedByPeer && f.status === "online"),
    [friends],
  );
  const [selectedTarget, setSelectedTarget] = useState<"self" | string>(initialTarget ?? "self");
  const [peerSessionId, setPeerSessionId] = useState<string | null>(null);
  const [peerState, setPeerState] = useState<"idle" | "requesting" | "pending" | "active" | "error">("idle");
  const [peerError, setPeerError] = useState<string | null>(null);
  const activePeerRef = useRef<{ friendId: string; sessionId: string } | null>(null);

  const selectedFriend = useMemo(
    () => (selectedTarget === "self" ? null : onlineFriends.find((f) => f.id === selectedTarget) ?? friends.find((f) => f.id === selectedTarget) ?? null),
    [selectedTarget, onlineFriends, friends],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onNativeConfig = (e: Event) => {
      const detail = (e as CustomEvent<ThreePaceNativeConfig | undefined>).detail;
      const latest = getNativeConfig();
      setNativeConfig({
        ...(latest ?? {}),
        ...(detail && typeof detail === "object" ? detail : {}),
      });
    };
    window.addEventListener("3pace:native-config", onNativeConfig);
    return () => window.removeEventListener("3pace:native-config", onNativeConfig);
  }, []);

  const canUseRelativeOrigin =
    typeof window !== "undefined" &&
    (window.location.protocol === "http:" || window.location.protocol === "https:");
  const resolvedBase = (nativeConfig.apiBase?.trim() || apiBase || "").replace(/\/+$/, "");

  const buildUrl = useCallback(
    (path: string, includeQueryToken = false): string | null => {
      if (!resolvedBase && !canUseRelativeOrigin) return null;
      const raw = resolvedBase ? `${resolvedBase}${path}` : path;
      return includeQueryToken ? appendAuthTokenToUrl(raw) : raw;
    },
    [resolvedBase, canUseRelativeOrigin],
  );

  const buildWsUrl = useCallback(
    (path: string): string | null => {
      const httpUrl = buildUrl(path, true);
      if (!httpUrl || typeof window === "undefined") return null;
      if (/^https?:\/\//i.test(httpUrl)) {
        return httpUrl.replace(/^http/i, "ws");
      }
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      return `${proto}//${window.location.host}${httpUrl.startsWith("/") ? httpUrl : `/${httpUrl}`}`;
    },
    [buildUrl],
  );

  const [status, setStatus] = useState<RemoteControlStatus | null>(null);
  const [statusError, setStatusError] = useState<{ code: string; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabling, setEnabling] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [actionError, setActionError] = useState<ActionBannerError | null>(null);

  const [screenBlobUrl, setScreenBlobUrl] = useState<string | null>(null);
  const [screenError, setScreenError] = useState<{ code: string; message: string } | null>(null);
  const [screenLoading, setScreenLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [powerMenuOpen, setPowerMenuOpen] = useState(false);

  // WebRTC H.264 viewer state + DataChannel ref (4.5s auto-fallback to sharp 1600/q=82 JPEG)
  const [rtcState, setRtcState] = useState<MobileRtcState>("connecting");
  const [rtcStream, setRtcStream] = useState<MediaStream | null>(null);
  const [rtcVideoReady, setRtcVideoReady] = useState(false);
  const rtcDcRef = useRef<RTCDataChannel | null>(null);
  const rtcFallbackTriggerRef = useRef<(() => void) | null>(null);
  const rtcFrameReadyTriggerRef = useRef<(() => void) | null>(null);
  const portraitVideoRef = useRef<HTMLVideoElement | null>(null);
  const fullscreenVideoRef = useRef<HTMLVideoElement | null>(null);
  const portraitImgRef = useRef<HTMLImageElement | null>(null);
  const fullscreenImgRef = useRef<HTMLImageElement | null>(null);

  const isRtcVideoActive = rtcState === "connected" && rtcStream !== null && rtcVideoReady;
  const isRtcVideoActiveRef = useRef(isRtcVideoActive);
  isRtcVideoActiveRef.current = isRtcVideoActive;

  // Smooth 2-finger pinch-to-zoom (1x..3.5x) + pan state for remote screen viewport
  const [zoom, setZoom] = useState<ViewportZoomState>({ scale: 1, tx: 0, ty: 0 });
  const zoomRef = useRef<ViewportZoomState>(zoom);
  zoomRef.current = zoom;
  const viewportGestureRef = useRef<ViewportGestureState | null>(null);
  const lastDirectTapRef = useRef<{ at: number; x: number; y: number } | null>(null);

  // Exact display/image aspect ratio so tap coordinates map 1:1 with zero letterboxing drift
  const [displayAspect, setDisplayAspect] = useState<number>(16 / 10);
  const screenStageRef = useRef<HTMLDivElement | null>(null);
  const fullscreenStageRef = useRef<HTMLDivElement | null>(null);

  // True Fullscreen Portal + Landscape Auto-Enter
  const [isFullscreen, setIsFullscreen] = useState(false);
  const manualExitLandscapeRef = useRef(false);
  const [viewportBottomInset, setViewportBottomInset] = useState(0);

  // Normalized cursor coordinate (0..1, 0..1) + always-visible iPadOS frosted glass pointer state
  const [cursor, setCursor] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const cursorRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const [isDraggingCursor, setIsDraggingCursor] = useState(false);
  const [clickPulse, setClickPulse] = useState(false);
  const lastMoveSentAtRef = useRef<number>(0);
  const [clickRipple, setClickRipple] = useState<{
    id: number;
    x: number;
    y: number;
    kind: "left" | "double" | "right";
  } | null>(null);
  const trackpadStateRef = useRef<TrackpadTouchState | null>(null);
  const lastSingleTapAtRef = useRef<number>(0);
  const lastTouchTapAtRef = useRef<number>(0);
  const clickRippleTimerRef = useRef<number | null>(null);
  const clickPulseTimerRef = useRef<number | null>(null);

  // Unified real-keyboard floating bar (shared by fullscreen and portrait modes)
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [keyboardMode, setKeyboardMode] = useState<"text" | "keys">("text");
  const [gestureHelpOpen, setGestureHelpOpen] = useState(false);
  const [keyboardInputValue, setKeyboardInputValue] = useState("");
  const realKeyboardInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const autoRefreshRef = useRef(autoRefresh);
  autoRefreshRef.current = autoRefresh;
  const blobUrlRef = useRef<string | null>(null);
  const revokeQueueRef = useRef<string[]>([]);
  const screenInFlightRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const pushFrameUrl = useCallback((nextUrl: string) => {
    if (blobUrlRef.current?.startsWith("blob:")) {
      revokeQueueRef.current.push(blobUrlRef.current);
      while (revokeQueueRef.current.length > 2) {
        const stale = revokeQueueRef.current.shift();
        if (stale) URL.revokeObjectURL(stale);
      }
    }
    blobUrlRef.current = nextUrl;
    setScreenBlobUrl(nextUrl);
    setScreenError(null);
  }, []);

  const clearBlobUrls = useCallback(() => {
    if (blobUrlRef.current?.startsWith("blob:")) {
      URL.revokeObjectURL(blobUrlRef.current);
    }
    blobUrlRef.current = null;
    for (const url of revokeQueueRef.current) {
      URL.revokeObjectURL(url);
    }
    revokeQueueRef.current = [];
  }, []);

  const handleScreenImgLoad = useCallback(
    (img: HTMLImageElement) => {
      const queue = revokeQueueRef.current;
      if (queue.length > 0) {
        const current = blobUrlRef.current;
        for (const url of queue) {
          if (url !== current) URL.revokeObjectURL(url);
        }
        revokeQueueRef.current = [];
      }
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        const nextAspect = img.naturalWidth / img.naturalHeight;
        if (Math.abs(nextAspect - displayAspect) > 0.01) {
          setDisplayAspect(nextAspect);
        }
      }
    },
    [displayAspect],
  );

  const sendRtcInput = useCallback((payload: Record<string, unknown>): boolean => {
    const dc = rtcDcRef.current;
    if (!dc || dc.readyState !== "open") return false;
    const rawAction = typeof payload.action === "string" ? payload.action.trim() : "";
    const normalized =
      rawAction === "type" ? { ...payload, action: "type_text" } : payload;
    const finalAction = typeof normalized.action === "string" ? normalized.action : "";
    if (!RTC_DC_ALLOWED_ACTIONS.has(finalAction)) return false;
    try {
      dc.send(JSON.stringify(normalized));
      return true;
    } catch {
      return false;
    }
  }, []);

  const updateCursor = useCallback((next: { x: number; y: number }, emitRemoteMove = false) => {
    const clamped = {
      x: Math.max(0, Math.min(1, next.x)),
      y: Math.max(0, Math.min(1, next.y)),
    };
    cursorRef.current = clamped;
    setCursor(clamped);
    if (emitRemoteMove) {
      const now = Date.now();
      if (now - lastMoveSentAtRef.current >= 45) {
        if (sendRtcInput({ action: "move", x: clamped.x, y: clamped.y })) {
          lastMoveSentAtRef.current = now;
          return;
        }
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          lastMoveSentAtRef.current = now;
          try {
            ws.send(JSON.stringify({ type: "action", payload: { action: "move", x: clamped.x, y: clamped.y } }));
          } catch {
            // ignore transient ws send error
          }
        }
      }
    }
  }, [sendRtcInput]);

  const showToast = useCallback((text: string, ok = true) => {
    setToast({ ok, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const endActivePeerSession = useCallback(async () => {
    const active = activePeerRef.current;
    if (!active) return;
    activePeerRef.current = null;
    try {
      if (api) {
        await api.endPeerRemoteControl(active.friendId, active.sessionId);
      } else {
        const url = buildUrl(`/api/remote-control/peers/${encodeURIComponent(active.friendId)}/end`);
        if (url) {
          await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...getAuthHeaders() },
            body: JSON.stringify({ sessionId: active.sessionId }),
          });
        }
      }
    } catch {
      // ignore teardown errors
    }
  }, [api, buildUrl]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (clickRippleTimerRef.current) window.clearTimeout(clickRippleTimerRef.current);
      if (clickPulseTimerRef.current) window.clearTimeout(clickPulseTimerRef.current);
      if (trackpadStateRef.current?.longPressTimer) {
        window.clearTimeout(trackpadStateRef.current.longPressTimer);
      }
      if (viewportGestureRef.current?.longPressTimer) {
        window.clearTimeout(viewportGestureRef.current.longPressTimer);
      }
      clearBlobUrls();
      void endActivePeerSession();
    };
  }, [clearBlobUrls, endActivePeerSession]);

  const handleClose = useCallback(() => {
    void endActivePeerSession();
    onClose();
  }, [endActivePeerSession, onClose]);

  const fetchPeerScreen = useCallback(
    async (friendId: string, sessionId: string) => {
      if (screenInFlightRef.current) return;
      screenInFlightRef.current = true;
      setScreenLoading(true);
      try {
        let data: {
          ok: boolean;
          base64?: string;
          mimeType?: string;
          displayWidth?: number;
          displayHeight?: number;
          error?: string;
        };
        if (api) {
          data = await api.fetchPeerRemoteControlScreen(friendId, sessionId, 1600);
        } else {
          const qs = new URLSearchParams({ sessionId, width: "1600", quality: "82" });
          const url = buildUrl(`/api/remote-control/peers/${encodeURIComponent(friendId)}/screen?${qs.toString()}`);
          if (!url) {
            data = { ok: false, error: "未连接到宿主机" };
          } else {
            const res = await fetch(url, { headers: getAuthHeaders(), cache: "no-store" });
            const json = (await res.json().catch(() => null)) as typeof data | null;
            data = res.ok && json && json.ok !== false ? { ...json, ok: true } : { ok: false, error: json?.error ?? "画面获取失败" };
          }
        }
        if (!data.ok || !data.base64) {
          setScreenError({ code: "peer_screen_failed", message: data.error || "无法获取好友屏幕画面" });
          return;
        }
        if (data.displayWidth && data.displayHeight && data.displayWidth > 0 && data.displayHeight > 0) {
          setDisplayAspect(data.displayWidth / data.displayHeight);
        }
        const mime = data.mimeType || "image/jpeg";
        pushFrameUrl(`data:${mime};base64,${data.base64}`);
      } catch {
        setScreenError({ code: "network_error", message: "无法获取好友屏幕画面" });
      } finally {
        screenInFlightRef.current = false;
        setScreenLoading(false);
      }
    },
    [api, buildUrl, pushFrameUrl],
  );

  const startPeerRequest = useCallback(
    async (friendId: string) => {
      await endActivePeerSession();
      setPeerSessionId(null);
      setPeerError(null);
      setScreenError(null);
      setActionError(null);
      clearBlobUrls();
      setScreenBlobUrl(null);
      setPeerState("requesting");

      try {
        let res: { ok: boolean; status?: string; sessionId?: string; error?: string };
        if (api) {
          res = await api.requestPeerRemoteControl(friendId);
        } else {
          const url = buildUrl(`/api/remote-control/peers/${encodeURIComponent(friendId)}/request`);
          if (!url) {
            res = { ok: false, error: "未连接到宿主机" };
          } else {
            const r = await fetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json", ...getAuthHeaders() },
              body: JSON.stringify({}),
            });
            const json = (await r.json().catch(() => null)) as typeof res | null;
            res = { ok: Boolean(r.ok && json?.ok !== false), ...json };
          }
        }
        if (!res.ok) {
          setPeerState("error");
          setPeerError(res.error || "对方未开启好友远程控制权限");
          return;
        }
        if (res.sessionId) {
          setPeerSessionId(res.sessionId);
          activePeerRef.current = { friendId, sessionId: res.sessionId };
        }
        if (res.status === "active" && res.sessionId) {
          setPeerState("active");
          void fetchPeerScreen(friendId, res.sessionId);
        } else if (res.status === "pending" && res.sessionId) {
          setPeerState("pending");
        } else {
          setPeerState("error");
          setPeerError(res.error || "未能建立远程控制会话");
        }
      } catch {
        setPeerState("error");
        setPeerError("连接好友节点失败，请稍后重试");
      }
    },
    [api, buildUrl, clearBlobUrls, endActivePeerSession, fetchPeerScreen],
  );

  const handleSelectTarget = useCallback(
    (nextTarget: "self" | string) => {
      if (nextTarget === selectedTarget) return;
      setSelectedTarget(nextTarget);
      setPowerMenuOpen(false);
      if (nextTarget === "self") {
        void endActivePeerSession();
        setPeerSessionId(null);
        setPeerState("idle");
        setPeerError(null);
        setScreenError(null);
        setActionError(null);
        clearBlobUrls();
        setScreenBlobUrl(null);
      } else {
        void startPeerRequest(nextTarget);
      }
    },
    [selectedTarget, clearBlobUrls, endActivePeerSession, startPeerRequest],
  );

  // Poll peer approval status while pending
  useEffect(() => {
    if (selectedTarget === "self" || peerState !== "pending" || !peerSessionId) return;
    let cancelled = false;
    const poll = async () => {
      try {
        let res: { ok: boolean; status?: string; error?: string };
        if (api) {
          res = await api.fetchPeerRemoteControlStatus(selectedTarget, peerSessionId);
        } else {
          const qs = new URLSearchParams({ sessionId: peerSessionId });
          const url = buildUrl(`/api/remote-control/peers/${encodeURIComponent(selectedTarget)}/status?${qs.toString()}`);
          if (!url) return;
          const r = await fetch(url, { headers: getAuthHeaders() });
          const json = (await r.json().catch(() => null)) as typeof res | null;
          res = { ok: Boolean(r.ok && json?.ok !== false), ...json };
        }
        if (cancelled) return;
        if (res.status === "active") {
          setPeerState("active");
          void fetchPeerScreen(selectedTarget, peerSessionId);
        } else if (res.status === "rejected" || res.status === "denied") {
          activePeerRef.current = null;
          setPeerState("error");
          setPeerError("对方拒绝了远程控制请求");
        } else if (res.status === "ended" || res.status === "disconnected") {
          activePeerRef.current = null;
          setPeerState("error");
          setPeerError("远程控制会话已结束");
        }
      } catch {
        // transient poll error
      }
    };
    const timer = window.setInterval(() => void poll(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedTarget, peerState, peerSessionId, api, buildUrl, fetchPeerScreen]);

  // Auto-refresh peer screen while active via HTTP fallback (only when WS and WebRTC are not active)
  useEffect(() => {
    if (selectedTarget === "self" || peerState !== "active" || !peerSessionId || wsConnected || isRtcVideoActive) return;
    let cancelled = false;
    let timer: number | null = null;
    const loop = async () => {
      const started = Date.now();
      await fetchPeerScreen(selectedTarget, peerSessionId);
      if (cancelled || !autoRefresh) return;
      const elapsed = Date.now() - started;
      const nextDelay = Math.max(420, Math.min(1200, Math.round(elapsed * 0.7)));
      timer = window.setTimeout(() => void loop(), nextDelay);
    };
    void loop();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [selectedTarget, peerState, peerSessionId, wsConnected, isRtcVideoActive, autoRefresh, fetchPeerScreen]);

  const fetchStatus = useCallback(async () => {
    const url = buildUrl("/api/remote-control/status");
    if (!url) {
      setStatusError({ code: "no_host", message: "未连接到电脑宿主机" });
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(url, {
        headers: { ...getAuthHeaders() },
      });
      const body = (await res.json().catch(() => null)) as
        | (RemoteControlStatus & { error?: string; message?: string })
        | null;

      if (res.status === 401) {
        setStatusError({
          code: "unauthorized",
          message: classifyErrorHint("unauthorized", body?.message),
        });
        return;
      }
      if (res.status === 403) {
        const code = body?.error || "remote_control_disabled";
        if (code === "remote_control_disabled") {
          setStatusError(null);
          setStatus({
            ok: true,
            enabled: false,
            hostname: "Mac",
            frontmostApp: null,
            caffeinateActive: false,
          });
          return;
        }
        setStatusError({ code, message: classifyErrorHint(code, body?.message) });
        return;
      }
      if (!res.ok || !body) {
        setStatusError({
          code: body?.error || `http_${res.status}`,
          message: classifyErrorHint(body?.error, body?.message || "无法读取电脑远程控制状态"),
        });
        return;
      }
      setStatusError(null);
      setStatus(body);
    } catch {
      setStatusError({
        code: "network_error",
        message: "无法连接到电脑宿主机，请检查局域网或 Tailscale 连接",
      });
    } finally {
      setLoading(false);
    }
  }, [buildUrl]);

  const fetchScreen = useCallback(async () => {
    const url = buildUrl(`/api/remote-control/screen?width=1600&quality=82&t=${Date.now()}`, true);
    if (!url || screenInFlightRef.current) return;
    screenInFlightRef.current = true;
    setScreenLoading(true);
    try {
      const res = await fetch(url, {
        headers: { ...getAuthHeaders() },
        cache: "no-store",
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as
          | { error?: string; message?: string }
          | null;
        if (res.status === 401) {
          setScreenError({
            code: "unauthorized",
            message: classifyErrorHint("unauthorized", errBody?.message),
          });
          return;
        }
        if (res.status === 403 && errBody?.error === "remote_control_disabled") {
          setStatus((prev) => (prev ? { ...prev, enabled: false } : prev));
          setScreenError(null);
          return;
        }
        const errCode =
          errBody?.error ||
          (res.status === 403 ? "screen_recording_denied" : "screen_capture_failed");
        setScreenError({
          code: errCode,
          message: classifyErrorHint(errCode, errBody?.message),
        });
        return;
      }

      // Check optional display/image dimension headers for exact aspect ratio
      const dispW = Number(res.headers.get("X-Display-Width") || res.headers.get("X-Image-Width") || "0");
      const dispH = Number(res.headers.get("X-Display-Height") || res.headers.get("X-Image-Height") || "0");
      if (Number.isFinite(dispW) && Number.isFinite(dispH) && dispW > 0 && dispH > 0) {
        setDisplayAspect(dispW / dispH);
      }

      const blob = await res.blob();
      if (blob.size === 0) {
        setScreenError({
          code: "screen_recording_denied",
          message: classifyErrorHint("screen_recording_denied"),
        });
        return;
      }
      pushFrameUrl(URL.createObjectURL(blob));
    } catch {
      setScreenError({
        code: "network_error",
        message: "无法获取 Mac 屏幕画面，请检查连接后重试",
      });
    } finally {
      screenInFlightRef.current = false;
      setScreenLoading(false);
    }
  }, [buildUrl, pushFrameUrl]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  // WebRTC hardware H.264 viewer + DataChannel("remote-input") with automatic 4.5s fallback to JPEG
  useEffect(() => {
    const isPeer = selectedTarget !== "self";
    const ready = isPeer ? peerState === "active" && Boolean(peerSessionId) : Boolean(status?.enabled);
    if (!ready) {
      rtcDcRef.current = null;
      rtcFallbackTriggerRef.current = null;
      rtcFrameReadyTriggerRef.current = null;
      setRtcStream(null);
      setRtcVideoReady(false);
      setRtcState("closed");
      return;
    }

    if (typeof RTCPeerConnection === "undefined") {
      setRtcState("fallback");
      return;
    }

    const signalBaseUrl = buildUrl("/api/remote-control/rtc-signal");
    if (!signalBaseUrl) {
      setRtcState("fallback");
      return;
    }

    const rtcSessionId = isPeer
      ? peerSessionId!
      : `mobile-rtc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const rtcTarget = isPeer ? "peer" : "local";
    const rtcFriendId = isPeer ? selectedTarget : undefined;

    let stopped = false;
    let videoFrameReady = false;
    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let connectTimer: number | null = null;
    let disconnectTimer: number | null = null;

    setRtcState("connecting");
    setRtcStream(null);
    setRtcVideoReady(false);

    const postSignal = async (payload: Record<string, unknown>): Promise<boolean> => {
      try {
        const res = await fetch(signalBaseUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({
            target: rtcTarget,
            ...(rtcFriendId ? { friendId: rtcFriendId } : {}),
            sessionId: rtcSessionId,
            role: "viewer",
            ...payload,
          }),
        });
        return res.ok;
      } catch {
        return false;
      }
    };

    const teardownPeer = () => {
      if (connectTimer !== null) {
        window.clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (disconnectTimer !== null) {
        window.clearTimeout(disconnectTimer);
        disconnectTimer = null;
      }
      if (rtcDcRef.current === dc) {
        rtcDcRef.current = null;
      }
      try {
        dc?.close();
      } catch {
        // ignore
      }
      dc = null;
      try {
        pc?.close();
      } catch {
        // ignore
      }
      pc = null;
    };

    const triggerFallback = () => {
      if (stopped) return;
      stopped = true;
      teardownPeer();
      setRtcStream(null);
      setRtcVideoReady(false);
      setRtcState("fallback");
      void postSignal({ kind: "bye" });
    };

    const notifyFrameReady = () => {
      if (stopped || videoFrameReady) return;
      videoFrameReady = true;
      if (connectTimer !== null) {
        window.clearTimeout(connectTimer);
        connectTimer = null;
      }
      setRtcVideoReady(true);
      setRtcState("connected");
    };

    rtcFallbackTriggerRef.current = triggerFallback;
    rtcFrameReadyTriggerRef.current = notifyFrameReady;

    connectTimer = window.setTimeout(() => {
      connectTimer = null;
      if (!stopped && !videoFrameReady) {
        triggerFallback();
      }
    }, RTC_CONNECT_TIMEOUT_MS);

    const startRtc = async () => {
      try {
        pc = new RTCPeerConnection({ iceServers: RTC_ICE_SERVERS });
        dc = pc.createDataChannel("remote-input", { ordered: true });
        rtcDcRef.current = dc;

        const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
        preferH264RecvTransceiver(transceiver);

        const remoteStream = new MediaStream();
        let streamEmitted = false;

        pc.ontrack = (evt) => {
          if (stopped) return;
          const stream = evt.streams?.[0] ?? remoteStream;
          if (!evt.streams?.[0] && evt.track) {
            remoteStream.addTrack(evt.track);
          }
          if (!streamEmitted) {
            streamEmitted = true;
            setRtcStream(stream);
            setScreenError(null);
          }
        };

        pc.onicecandidate = (evt) => {
          if (stopped || !evt.candidate) return;
          void postSignal({
            kind: "ice",
            candidate: evt.candidate.toJSON(),
          });
        };

        pc.oniceconnectionstatechange = () => {
          if (stopped || !pc) return;
          const iceState = pc.iceConnectionState;
          if (iceState === "connected" || iceState === "completed") {
            if (disconnectTimer !== null) {
              window.clearTimeout(disconnectTimer);
              disconnectTimer = null;
            }
            if (videoFrameReady) {
              if (connectTimer !== null) {
                window.clearTimeout(connectTimer);
                connectTimer = null;
              }
              setRtcState("connected");
            }
          } else if (iceState === "failed") {
            triggerFallback();
          } else if (iceState === "disconnected") {
            if (disconnectTimer === null) {
              disconnectTimer = window.setTimeout(() => {
                disconnectTimer = null;
                if (!stopped && pc && (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed")) {
                  triggerFallback();
                }
              }, 3000);
            }
          }
        };

        const offer = await pc.createOffer();
        if (stopped) return;
        await pc.setLocalDescription(offer);
        if (stopped) return;

        const offerOk = await postSignal({
          kind: "offer",
          sdp: offer.sdp,
        });
        if (!offerOk) {
          triggerFallback();
          return;
        }

        let sinceSeq = 0;
        let answerSet = false;
        const pendingCandidates: RTCIceCandidateInit[] = [];

        while (!stopped) {
          try {
            const qs = new URLSearchParams({
              sessionId: rtcSessionId,
              role: "viewer",
              since: String(sinceSeq),
              waitMs: "1500",
              target: rtcTarget,
            });
            if (rtcFriendId) qs.set("friendId", rtcFriendId);
            if (answerSet) qs.set("haveSdp", "1");

            const pollUrl = buildUrl(`/api/remote-control/rtc-signal?${qs.toString()}`);
            if (!pollUrl) {
              triggerFallback();
              break;
            }
            const res = await fetch(pollUrl, { headers: { ...getAuthHeaders() } });
            if (stopped) break;
            if (!res.ok) {
              if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
                triggerFallback();
                break;
              }
              await new Promise((r) => window.setTimeout(r, 500));
              continue;
            }

            const data = (await res.json().catch(() => null)) as {
              ok?: boolean;
              answer?: { sdp: string; type: "answer"; at: number } | null;
              candidates?: Array<{ seq: number; candidate: RTCIceCandidateInit }>;
              lastSeq?: number;
              closed?: boolean;
            } | null;

            if (!data || stopped) break;
            if (data.closed) {
              triggerFallback();
              break;
            }

            if (!answerSet && data.answer?.sdp && pc) {
              await pc.setRemoteDescription({ type: "answer", sdp: data.answer.sdp });
              answerSet = true;
              while (pendingCandidates.length > 0 && !stopped && pc) {
                const cand = pendingCandidates.shift()!;
                try {
                  await pc.addIceCandidate(new RTCIceCandidate(cand));
                } catch {
                  // ignore stale candidate
                }
              }
            }

            if (Array.isArray(data.candidates)) {
              for (const item of data.candidates) {
                if (typeof item.seq === "number" && item.seq > sinceSeq) {
                  sinceSeq = item.seq;
                }
                if (item.candidate && !stopped && pc) {
                  if (answerSet) {
                    try {
                      await pc.addIceCandidate(new RTCIceCandidate(item.candidate));
                    } catch {
                      // ignore stale candidate
                    }
                  } else {
                    pendingCandidates.push(item.candidate);
                  }
                }
              }
            }

            if (typeof data.lastSeq === "number" && data.lastSeq > sinceSeq) {
              sinceSeq = data.lastSeq;
            }
          } catch {
            if (stopped) break;
            await new Promise((r) => window.setTimeout(r, 500));
          }
        }
      } catch {
        triggerFallback();
      }
    };

    void startRtc();

    return () => {
      stopped = true;
      rtcFallbackTriggerRef.current = null;
      rtcFrameReadyTriggerRef.current = null;
      teardownPeer();
      setRtcStream(null);
      setRtcVideoReady(false);
      setRtcState("closed");
      void postSignal({ kind: "bye" });
    };
  }, [selectedTarget, peerState, peerSessionId, status?.enabled, buildUrl]);

  // Attach MediaStream to whichever <video> element is mounted (portrait or fullscreen)
  useEffect(() => {
    const videoEl = isFullscreen ? fullscreenVideoRef.current : portraitVideoRef.current;
    if (!videoEl || !rtcStream) return;
    if (videoEl.srcObject !== rtcStream) {
      videoEl.srcObject = rtcStream;
    }
    if (autoRefresh || !rtcVideoReady) {
      void videoEl.play().catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setRtcVideoReady(false);
        rtcFallbackTriggerRef.current?.();
      });
    } else {
      videoEl.pause();
    }
  }, [rtcStream, isFullscreen, autoRefresh, rtcVideoReady]);

  const handleRtcVideoReady = useCallback(
    (videoEl: HTMLVideoElement) => {
      if (videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) return;
      const nextAspect = videoEl.videoWidth / videoEl.videoHeight;
      if (Math.abs(nextAspect - displayAspect) > 0.01) {
        setDisplayAspect(nextAspect);
      }
      rtcFrameReadyTriggerRef.current?.();
    },
    [displayAspect],
  );

  const handleRtcVideoError = useCallback(() => {
    setRtcVideoReady(false);
    rtcFallbackTriggerRef.current?.();
  }, []);

  // Fast WebSocket binary JPEG stream + low-latency action channel (upgraded to 1600/q=82 fallback)
  useEffect(() => {
    const isPeer = selectedTarget !== "self";
    const ready = isPeer ? peerState === "active" && Boolean(peerSessionId) : Boolean(status?.enabled);
    if (!ready) {
      setWsConnected(false);
      return;
    }

    const params = new URLSearchParams({
      width: "1600",
      quality: "82",
    });
    if (isPeer && peerSessionId) {
      params.set("target", "peer");
      params.set("friendId", selectedTarget);
      params.set("sessionId", peerSessionId);
    } else {
      params.set("target", "local");
    }
    const wsUrl = buildWsUrl(`/api/remote-control/ws?${params.toString()}`);
    if (!wsUrl) return;

    let cancelled = false;
    let retryTimer: number | null = null;

    const connect = () => {
      if (cancelled) return;
      try {
        const ws = new WebSocket(wsUrl);
        ws.binaryType = "blob";
        wsRef.current = ws;

        ws.onopen = () => {
          if (cancelled) {
            ws.close();
            return;
          }
          setWsConnected(true);
          setScreenError(null);
          if (!autoRefreshRef.current || isRtcVideoActiveRef.current) {
            ws.send(JSON.stringify({ type: "config", paused: true }));
          }
        };

        ws.onmessage = (event) => {
          if (cancelled) return;
          if (event.data instanceof Blob) {
            if (event.data.size > 0) {
              pushFrameUrl(URL.createObjectURL(event.data));
            }
            return;
          }
          if (event.data instanceof ArrayBuffer) {
            if (event.data.byteLength > 0) {
              pushFrameUrl(URL.createObjectURL(new Blob([event.data], { type: "image/jpeg" })));
            }
            return;
          }
          if (typeof event.data === "string") {
            try {
              const msg = JSON.parse(event.data) as {
                type?: string;
                phase?: string;
                ok?: boolean;
                error?: string;
                message?: string;
                caffeinateActive?: boolean;
              };
              if (msg.type === "status") {
                if (msg.error === "remote_control_disabled") {
                  setStatus((prev) => (prev ? { ...prev, enabled: false } : prev));
                  setScreenError(null);
                } else if (msg.phase === "ended" || msg.error === "session_ended" || msg.error === "session_not_found") {
                  activePeerRef.current = null;
                  setPeerState("error");
                  setPeerError("远程控制会话已结束");
                } else if (msg.phase === "denied" || msg.phase === "rejected") {
                  activePeerRef.current = null;
                  setPeerState("error");
                  setPeerError("对方拒绝了远程控制请求");
                } else if (msg.error) {
                  setScreenError({
                    code: msg.error,
                    message: classifyErrorHint(msg.error, msg.message),
                  });
                }
              } else if (msg.type === "ack") {
                if (typeof msg.caffeinateActive === "boolean") {
                  setStatus((prev) =>
                    prev ? { ...prev, caffeinateActive: msg.caffeinateActive! } : prev,
                  );
                  showToast(msg.caffeinateActive ? "已开启防休眠" : "已关闭防休眠");
                }
                if (msg.ok === false && msg.error && msg.error !== "unknown_action") {
                  const code = msg.error;
                  const hint = classifyErrorHint(code, msg.message);
                  if (
                    code === "accessibility_denied" ||
                    code === "screen_recording_denied" ||
                    code === "remote_control_disabled"
                  ) {
                    setActionError({ code, message: hint });
                  } else {
                    showToast(hint, false);
                  }
                }
              }
            } catch {
              // ignore malformed JSON
            }
          }
        };

        ws.onerror = () => {
          // onclose handles HTTP fallback and reconnect
        };

        ws.onclose = () => {
          if (wsRef.current === ws) wsRef.current = null;
          if (cancelled) return;
          setWsConnected(false);
          retryTimer = window.setTimeout(connect, 5000);
        };
      } catch {
        setWsConnected(false);
        retryTimer = window.setTimeout(connect, 5000);
      }
    };

    connect();

    return () => {
      cancelled = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
      setWsConnected(false);
    };
  }, [selectedTarget, peerState, peerSessionId, status?.enabled, buildWsUrl, pushFrameUrl, showToast]);

  // Sync pause/resume state to active WS stream (pause JPEG frames whenever WebRTC H.264 is live)
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "config", paused: !autoRefresh || isRtcVideoActive }));
    }
  }, [autoRefresh, isRtcVideoActive, wsConnected]);

  // Automatic HTTP fallback polling for local Mac when WS and WebRTC are not active
  useEffect(() => {
    if (selectedTarget !== "self") return;
    if (!status?.enabled || wsConnected || isRtcVideoActive) return;
    let cancelled = false;
    let timer: number | null = null;
    const loop = async () => {
      const started = Date.now();
      await fetchScreen();
      if (cancelled || !autoRefresh) return;
      const elapsed = Date.now() - started;
      // Snappy adaptive cadence: ~110ms gap on fast LAN (~6-8 FPS), backs off gracefully on slow WAN
      const nextDelay = Math.max(110, Math.min(900, elapsed < 160 ? 120 : Math.round(elapsed * 0.65)));
      timer = window.setTimeout(() => {
        void loop();
      }, nextDelay);
    };
    void loop();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [selectedTarget, status?.enabled, wsConnected, isRtcVideoActive, autoRefresh, fetchScreen]);

  const handleToggleEnabled = async (next: boolean) => {
    const url = buildUrl("/api/connect/mobile/config");
    if (!url) {
      showToast("未连接到电脑宿主机", false);
      return;
    }
    setEnabling(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ remoteControlEnabled: next }),
      });
      if (res.ok) {
        showToast(next ? "已开启远程控制" : "已关闭远程控制");
        setActionError(null);
        setScreenError(null);
        await fetchStatus();
      } else {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        showToast(body?.message || "开启失败，请检查电脑端连接", false);
      }
    } catch {
      showToast("无法连接电脑端", false);
    } finally {
      setEnabling(false);
    }
  };

  const runAction = useCallback(
    async (payload: Record<string, unknown>, refreshAfter = false) => {
      // Ultra-fast path: send directly over WebRTC DataChannel (sub-15ms)
      if (sendRtcInput(payload)) {
        setActionError(null);
        return;
      }

      // Fast path: send directly over open WebSocket (sub-50ms)
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "action", payload }));
          setActionError(null);
          return;
        } catch {
          // fall through to HTTP fallback
        }
      }

      // Peer computer remote control action forwarding (HTTP fallback)
      if (selectedTarget !== "self") {
        if (!peerSessionId || peerState !== "active") {
          showToast("好友远程会话未就绪", false);
          return;
        }
        try {
          let res: { ok: boolean; error?: string };
          if (api) {
            res = await api.sendPeerRemoteControlAction(selectedTarget, {
              sessionId: peerSessionId,
              ...payload,
            });
          } else {
            const url = buildUrl(`/api/remote-control/peers/${encodeURIComponent(selectedTarget)}/action`);
            if (!url) {
              showToast("未连接到宿主机", false);
              return;
            }
            const r = await fetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json", ...getAuthHeaders() },
              body: JSON.stringify({ sessionId: peerSessionId, ...payload }),
            });
            const json = (await r.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
            res = { ok: Boolean(r.ok && json?.ok !== false), error: json?.error };
          }
          if (!res.ok) {
            showToast(res.error || "好友端操作未送达（可能已断开）", false);
            return;
          }
          setActionError(null);
          if (refreshAfter) {
            window.setTimeout(() => void fetchPeerScreen(selectedTarget, peerSessionId), 90);
          }
        } catch {
          showToast("网络异常，操作未送达", false);
        }
        return;
      }

      const url = buildUrl("/api/remote-control/action");
      if (!url) {
        showToast("未连接到电脑宿主机", false);
        return;
      }
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          message?: string;
          detail?: string;
          caffeinateActive?: boolean;
        };

        if (res.status === 401) {
          const msg = classifyErrorHint("unauthorized", data.message);
          setActionError({ code: "unauthorized", message: msg, retryPayload: payload });
          showToast(msg, false);
          return;
        }
        if (res.status === 403 && data.error === "remote_control_disabled") {
          setStatus((prev) => (prev ? { ...prev, enabled: false } : prev));
          setActionError(null);
          return;
        }
        if (!res.ok || !data.ok) {
          const code = data.error || `http_${res.status}`;
          const msg = classifyErrorHint(code, data.message);
          if (
            code === "accessibility_denied" ||
            code === "screen_recording_denied" ||
            code === "remote_control_disabled"
          ) {
            setActionError({ code, message: msg, retryPayload: payload });
          } else {
            showToast(msg, false);
          }
          return;
        }

        setActionError(null);
        if (typeof data.caffeinateActive === "boolean") {
          setStatus((prev) =>
            prev ? { ...prev, caffeinateActive: data.caffeinateActive! } : prev,
          );
          showToast(data.caffeinateActive ? "已开启防休眠" : "已关闭防休眠");
        }
        if (refreshAfter) {
          window.setTimeout(() => void fetchScreen(), 110);
        }
      } catch {
        showToast("网络异常，操作未送达", false);
      }
    },
    [selectedTarget, peerSessionId, peerState, api, buildUrl, fetchScreen, fetchPeerScreen, showToast, sendRtcInput],
  );

  const triggerClickAt = useCallback(
    (x: number, y: number, button: "left" | "double" | "right" = "left") => {
      setClickPulse(true);
      if (clickPulseTimerRef.current) window.clearTimeout(clickPulseTimerRef.current);
      clickPulseTimerRef.current = window.setTimeout(() => setClickPulse(false), 160);
      setClickRipple({ id: Date.now() + Math.random(), x, y, kind: button });
      if (clickRippleTimerRef.current) window.clearTimeout(clickRippleTimerRef.current);
      clickRippleTimerRef.current = window.setTimeout(() => setClickRipple(null), 420);
      void runAction({ action: "click", x, y, button }, true);
    },
    [runAction],
  );

  const resetZoom = useCallback(() => {
    setZoom({ scale: 1, tx: 0, ty: 0 });
  }, []);

  // Reset viewport zoom/pan when toggling fullscreen or switching remote target
  useEffect(() => {
    setZoom({ scale: 1, tx: 0, ty: 0 });
  }, [isFullscreen, selectedTarget]);

  // Accurately invert viewport zoom/pan + object-contain letterbox rect into normalized [0..1] screen coords
  const mapClientPointToNormalized = useCallback(
    (clientX: number, clientY: number, stageEl: HTMLDivElement | null): { x: number; y: number } | null => {
      if (!stageEl) return null;
      const rect = stageEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      const { scale, tx, ty } = zoomRef.current;
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const ux = (sx - tx) / scale;
      const uy = (sy - ty) / scale;

      const videoEl = isFullscreen ? fullscreenVideoRef.current : portraitVideoRef.current;
      const imgEl = isFullscreen ? fullscreenImgRef.current : portraitImgRef.current;
      let mediaW = displayAspect;
      let mediaH = 1;
      if (isRtcVideoActiveRef.current && videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        mediaW = videoEl.videoWidth;
        mediaH = videoEl.videoHeight;
      } else if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
        mediaW = imgEl.naturalWidth;
        mediaH = imgEl.naturalHeight;
      }

      const fitScale = Math.min(rect.width / mediaW, rect.height / mediaH);
      const renderedW = mediaW * fitScale;
      const renderedH = mediaH * fitScale;
      const offsetX = (rect.width - renderedW) / 2;
      const offsetY = (rect.height - renderedH) / 2;

      const relX = ux - offsetX;
      const relY = uy - offsetY;
      if (relX < 0 || relX > renderedW || relY < 0 || relY > renderedH) {
        return null;
      }
      return {
        x: Math.max(0, Math.min(1, relX / renderedW)),
        y: Math.max(0, Math.min(1, relY / renderedH)),
      };
    },
    [displayAspect, isFullscreen],
  );

  const handleScreenStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // Prevent double-firing from synthetic click following touchEnd on iOS
    if (Date.now() - lastTouchTapAtRef.current < 450) return;
    const stageEl = isFullscreen ? fullscreenStageRef.current : screenStageRef.current;
    const coords = mapClientPointToNormalized(e.clientX, e.clientY, stageEl);
    if (!coords) return;
    updateCursor(coords);
    triggerClickAt(coords.x, coords.y);
  };

  const handleViewportTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>, stageEl: HTMLDivElement | null) => {
      if (!stageEl) return;
      const prev = viewportGestureRef.current;
      if (prev?.longPressTimer) {
        window.clearTimeout(prev.longPressTimer);
        prev.longPressTimer = null;
      }

      // 2-finger pinch-to-zoom (1x..3.5x) + simultaneous pan around finger midpoint
      if (e.touches.length >= 2) {
        const t0 = e.touches[0]!;
        const t1 = e.touches[1]!;
        const rect = stageEl.getBoundingClientRect();
        const midX = (t0.clientX + t1.clientX) / 2 - rect.left;
        const midY = (t0.clientY + t1.clientY) / 2 - rect.top;
        const dist = Math.max(12, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
        const curZoom = zoomRef.current;
        viewportGestureRef.current = {
          mode: "pinch",
          stageEl,
          startTime: Date.now(),
          startX: midX,
          startY: midY,
          lastX: midX,
          lastY: midY,
          totalMove: 0,
          moved: true,
          panned: true,
          longPressFired: false,
          longPressTimer: null,
          pinchStartDist: dist,
          pinchStartScale: curZoom.scale,
          pinchAnchorContentX: (midX - curZoom.tx) / curZoom.scale,
          pinchAnchorContentY: (midY - curZoom.ty) / curZoom.scale,
        };
        return;
      }

      const t = e.touches[0];
      if (!t) return;
      const now = Date.now();
      const nextState: ViewportGestureState = {
        mode: "one",
        stageEl,
        startTime: now,
        startX: t.clientX,
        startY: t.clientY,
        lastX: t.clientX,
        lastY: t.clientY,
        totalMove: 0,
        moved: false,
        panned: false,
        longPressFired: false,
        longPressTimer: null,
        pinchStartDist: 0,
        pinchStartScale: zoomRef.current.scale,
        pinchAnchorContentX: 0,
        pinchAnchorContentY: 0,
      };

      const startClientX = t.clientX;
      const startClientY = t.clientY;
      nextState.longPressTimer = window.setTimeout(() => {
        const cur = viewportGestureRef.current;
        if (!cur || cur !== nextState || cur.moved || cur.totalMove >= 8) return;
        cur.longPressFired = true;
        cur.longPressTimer = null;
        const coords = mapClientPointToNormalized(startClientX, startClientY, stageEl);
        if (!coords) return;
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          try {
            navigator.vibrate(14);
          } catch {
            // ignore unsupported vibrate
          }
        }
        updateCursor(coords);
        triggerClickAt(coords.x, coords.y, "right");
      }, 450);

      viewportGestureRef.current = nextState;
    },
    [mapClientPointToNormalized, triggerClickAt, updateCursor],
  );

  const handleViewportTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const state = viewportGestureRef.current;
      if (!state) return;
      const rect = state.stageEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      if (state.mode === "pinch" && e.touches.length >= 2) {
        const t0 = e.touches[0]!;
        const t1 = e.touches[1]!;
        const midX = (t0.clientX + t1.clientX) / 2 - rect.left;
        const midY = (t0.clientY + t1.clientY) / 2 - rect.top;
        const dist = Math.max(12, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
        const nextScale = state.pinchStartScale * (dist / state.pinchStartDist);
        const clampedScale = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, nextScale));
        const rawTx = midX - state.pinchAnchorContentX * clampedScale;
        const rawTy = midY - state.pinchAnchorContentY * clampedScale;
        const nextZoom = clampZoomTransform(clampedScale, rawTx, rawTy, rect.width, rect.height);
        zoomRef.current = nextZoom;
        setZoom(nextZoom);
        return;
      }

      if (state.mode === "one" && e.touches.length === 1) {
        const t = e.touches[0];
        if (!t) return;
        const dx = t.clientX - state.lastX;
        const dy = t.clientY - state.lastY;
        state.lastX = t.clientX;
        state.lastY = t.clientY;
        state.totalMove += Math.hypot(dx, dy);
        if (state.totalMove >= 8) {
          state.moved = true;
          if (state.longPressTimer) {
            window.clearTimeout(state.longPressTimer);
            state.longPressTimer = null;
          }
        }
        if (zoomRef.current.scale > 1.02) {
          // Pan the zoomed remote viewport smoothly
          state.panned = true;
          const cur = zoomRef.current;
          const nextZoom = clampZoomTransform(cur.scale, cur.tx + dx, cur.ty + dy, rect.width, rect.height);
          zoomRef.current = nextZoom;
          setZoom(nextZoom);
        } else if (state.moved) {
          // At 1x scale, dragging directly on the screen glides the Mac cursor
          setIsDraggingCursor(true);
          updateCursor(
            {
              x: cursorRef.current.x + dx / Math.max(200, rect.width),
              y: cursorRef.current.y + dy / Math.max(140, rect.height),
            },
            true,
          );
        }
      }
    },
    [updateCursor],
  );

  const handleViewportTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const state = viewportGestureRef.current;
      if (!state) return;
      if (state.longPressTimer) {
        window.clearTimeout(state.longPressTimer);
        state.longPressTimer = null;
      }

      // If transitioning from 2 fingers back to 1 finger while zoomed in, seamlessly continue 1-finger pan
      if (e.touches.length === 1 && state.mode === "pinch") {
        const t = e.touches[0]!;
        viewportGestureRef.current = {
          mode: "one",
          stageEl: state.stageEl,
          startTime: Date.now(),
          startX: t.clientX,
          startY: t.clientY,
          lastX: t.clientX,
          lastY: t.clientY,
          totalMove: 99,
          moved: true,
          panned: true,
          longPressFired: false,
          longPressTimer: null,
          pinchStartDist: 0,
          pinchStartScale: zoomRef.current.scale,
          pinchAnchorContentX: 0,
          pinchAnchorContentY: 0,
        };
        return;
      }

      if (e.touches.length > 0) return;

      viewportGestureRef.current = null;
      setIsDraggingCursor(false);
      const now = Date.now();
      const elapsed = now - state.startTime;
      lastTouchTapAtRef.current = now;

      if (state.mode === "pinch" || state.longPressFired || state.moved || state.panned || elapsed >= 320) {
        return;
      }

      const coords = mapClientPointToNormalized(state.startX, state.startY, state.stageEl);
      if (!coords) return;

      const prevTap = lastDirectTapRef.current;
      const isDoubleTap =
        prevTap !== null &&
        now - prevTap.at < 300 &&
        Math.hypot(coords.x - prevTap.x, coords.y - prevTap.y) < 0.06;

      updateCursor(coords);
      if (isDoubleTap) {
        lastDirectTapRef.current = null;
        triggerClickAt(coords.x, coords.y, "double");
      } else {
        lastDirectTapRef.current = { at: now, x: coords.x, y: coords.y };
        triggerClickAt(coords.x, coords.y, "left");
      }
    },
    [mapClientPointToNormalized, triggerClickAt, updateCursor],
  );

  const handleViewportTouchCancel = useCallback(() => {
    const state = viewportGestureRef.current;
    if (state?.longPressTimer) {
      window.clearTimeout(state.longPressTimer);
      state.longPressTimer = null;
    }
    viewportGestureRef.current = null;
    setIsDraggingCursor(false);
  }, []);

  const triggerLightHaptic = useCallback((ms = 10) => {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try {
        navigator.vibrate(ms);
      } catch {
        // ignore unsupported vibrate
      }
    }
  }, []);

  const dismissKeyboard = useCallback(() => {
    setKeyboardOpen(false);
    setKeyboardMode("text");
    setKeyboardInputValue("");
    realKeyboardInputRef.current?.blur();
  }, []);

  const openKeyboard = useCallback(() => {
    if (keyboardOpen) {
      dismissKeyboard();
    } else {
      setKeyboardMode("text");
      setKeyboardOpen(true);
      // iOS WKWebView requires synchronous .focus() directly inside the user gesture handler
      realKeyboardInputRef.current?.focus();
    }
  }, [keyboardOpen, dismissKeyboard]);

  const sendHotkey = useCallback(
    (keys: string) => {
      void runAction({ action: "hotkey", keys }, true);
    },
    [runAction],
  );

  const flushScrollDelta = useCallback(
    (state: TrackpadTouchState) => {
      const dx = Math.round(state.accumScrollDx);
      const dy = Math.round(state.accumScrollDy);
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      state.accumScrollDx = 0;
      state.accumScrollDy = 0;
      state.lastScrollSentAt = Date.now();
      const x = Math.max(0, Math.min(1, cursorRef.current.x));
      const y = Math.max(0, Math.min(1, cursorRef.current.y));
      void runAction({ action: "scroll", dx, dy, x, y }, true);
    },
    [runAction],
  );

  const handleTrackpadTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const now = Date.now();
      const prev = trackpadStateRef.current;
      if (prev?.longPressTimer) {
        window.clearTimeout(prev.longPressTimer);
        prev.longPressTimer = null;
      }

      if (e.touches.length >= 3) {
        const t0 = e.touches[0]!;
        const t1 = e.touches[1]!;
        const t2 = e.touches[2]!;
        const midX = (t0.clientX + t1.clientX + t2.clientX) / 3;
        const midY = (t0.clientY + t1.clientY + t2.clientY) / 3;
        trackpadStateRef.current = {
          mode: "three",
          startTime: now,
          startX: midX,
          startY: midY,
          lastX: midX,
          lastY: midY,
          lastTs: now,
          totalMove: 0,
          moved: false,
          longPressFired: false,
          longPressTimer: null,
          twoFingerLastMidX: midX,
          twoFingerLastMidY: midY,
          twoFingerMoved: false,
          twoFingerTotalMove: 0,
          twoFingerStartDist: 0,
          pinchFired: false,
          lastPinchSentAt: 0,
          threeFingerStartX: midX,
          threeFingerStartY: midY,
          threeFingerFired: false,
          accumScrollDx: 0,
          accumScrollDy: 0,
          lastScrollSentAt: now,
        };
        return;
      }

      if (e.touches.length === 2) {
        const t0 = e.touches[0]!;
        const t1 = e.touches[1]!;
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        const startDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
        trackpadStateRef.current = {
          mode: "two",
          startTime: now,
          startX: midX,
          startY: midY,
          lastX: midX,
          lastY: midY,
          lastTs: now,
          totalMove: 0,
          moved: false,
          longPressFired: false,
          longPressTimer: null,
          twoFingerLastMidX: midX,
          twoFingerLastMidY: midY,
          twoFingerMoved: false,
          twoFingerTotalMove: 0,
          twoFingerStartDist: startDist,
          pinchFired: false,
          lastPinchSentAt: 0,
          threeFingerStartX: midX,
          threeFingerStartY: midY,
          threeFingerFired: false,
          accumScrollDx: 0,
          accumScrollDy: 0,
          lastScrollSentAt: now,
        };
        return;
      }

      const t = e.touches[0];
      if (!t) return;

      const isQuickSecondTap = now - lastSingleTapAtRef.current < 280;
      const mode: TrackpadTouchState["mode"] = isQuickSecondTap ? "double_drag" : "one";

      const nextState: TrackpadTouchState = {
        mode,
        startTime: now,
        startX: t.clientX,
        startY: t.clientY,
        lastX: t.clientX,
        lastY: t.clientY,
        lastTs: now,
        totalMove: 0,
        moved: false,
        longPressFired: false,
        longPressTimer: null,
        twoFingerLastMidX: t.clientX,
        twoFingerLastMidY: t.clientY,
        twoFingerMoved: false,
        twoFingerTotalMove: 0,
        twoFingerStartDist: 0,
        pinchFired: false,
        lastPinchSentAt: 0,
        threeFingerStartX: t.clientX,
        threeFingerStartY: t.clientY,
        threeFingerFired: false,
        accumScrollDx: 0,
        accumScrollDy: 0,
        lastScrollSentAt: now,
      };

      if (mode === "one") {
        nextState.longPressTimer = window.setTimeout(() => {
          const cur = trackpadStateRef.current;
          if (!cur || cur !== nextState || cur.moved || cur.totalMove >= 8) return;
          cur.longPressFired = true;
          cur.longPressTimer = null;
          if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
            try {
              navigator.vibrate(14);
            } catch {
              // ignore unsupported vibrate
            }
          }
          triggerClickAt(cursorRef.current.x, cursorRef.current.y, "right");
        }, 450);
      }

      trackpadStateRef.current = nextState;
    },
    [triggerClickAt],
  );

  const handleTrackpadTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const state = trackpadStateRef.current;
      if (!state) return;
      const now = Date.now();

      if (state.mode === "three" && e.touches.length >= 3) {
        if (state.threeFingerFired) return;
        const t0 = e.touches[0]!;
        const t1 = e.touches[1]!;
        const t2 = e.touches[2]!;
        const midX = (t0.clientX + t1.clientX + t2.clientX) / 3;
        const midY = (t0.clientY + t1.clientY + t2.clientY) / 3;
        const dx = midX - state.threeFingerStartX;
        const dy = midY - state.threeFingerStartY;
        if (Math.abs(dy) >= Math.abs(dx)) {
          if (dy < -48) {
            state.threeFingerFired = true;
            triggerLightHaptic(12);
            sendHotkey("ctrl+up");
          } else if (dy > 48) {
            state.threeFingerFired = true;
            triggerLightHaptic(12);
            sendHotkey("ctrl+down");
          }
        } else {
          if (dx < -55) {
            state.threeFingerFired = true;
            triggerLightHaptic(12);
            sendHotkey("ctrl+right");
          } else if (dx > 55) {
            state.threeFingerFired = true;
            triggerLightHaptic(12);
            sendHotkey("ctrl+left");
          }
        }
        return;
      }

      if (state.mode === "two" && e.touches.length >= 2) {
        const t0 = e.touches[0]!;
        const t1 = e.touches[1]!;
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
        const distDelta = dist - state.twoFingerStartDist;
        const midDelta = Math.hypot(midX - state.startX, midY - state.startY);

        // Two-finger pinch in/out (only when fingers spread/pinch faster than parallel scroll)
        if (Math.abs(distDelta) > 42 && Math.abs(distDelta) > midDelta * 1.15) {
          state.pinchFired = true;
          state.twoFingerMoved = true;
          state.accumScrollDx = 0;
          state.accumScrollDy = 0;
          if (now - state.lastPinchSentAt >= 350) {
            state.lastPinchSentAt = now;
            state.twoFingerStartDist = dist;
            triggerLightHaptic(10);
            sendHotkey(distDelta > 0 ? "cmd+=" : "cmd+-");
          }
          return;
        }
        if (state.pinchFired) return;

        const dx = midX - state.twoFingerLastMidX;
        const dy = midY - state.twoFingerLastMidY;
        state.twoFingerLastMidX = midX;
        state.twoFingerLastMidY = midY;
        state.twoFingerTotalMove += Math.hypot(dx, dy);
        if (state.twoFingerTotalMove >= 8) {
          state.twoFingerMoved = true;
        }
        state.accumScrollDx += dx * 2.4;
        state.accumScrollDy += dy * 2.4;
        if (state.twoFingerMoved && now - state.lastScrollSentAt >= 50) {
          flushScrollDelta(state);
        }
        return;
      }

      if ((state.mode === "one" || state.mode === "double_drag") && e.touches.length === 1) {
        const t = e.touches[0];
        if (!t) return;
        const dx = t.clientX - state.lastX;
        const dy = t.clientY - state.lastY;
        const dt = Math.max(4, now - state.lastTs);
        const stepDist = Math.hypot(dx, dy);
        state.lastX = t.clientX;
        state.lastY = t.clientY;
        state.lastTs = now;
        state.totalMove += stepDist;
        if (state.totalMove >= 8) {
          state.moved = true;
          setIsDraggingCursor(true);
          if (state.longPressTimer) {
            window.clearTimeout(state.longPressTimer);
            state.longPressTimer = null;
          }
        }
        // Smooth MacBook trackpad velocity acceleration curve
        const speed = stepDist / dt; // px/ms
        const accel = 0.85 + Math.min(1.85, Math.pow(speed, 1.35) * 0.95);
        const activeStage = isFullscreen ? fullscreenStageRef.current : screenStageRef.current;
        const stageW = Math.max(260, activeStage?.clientWidth ?? 340);
        const stageH = Math.max(170, activeStage?.clientHeight ?? 220);
        updateCursor(
          {
            x: cursorRef.current.x + (dx * accel) / stageW,
            y: cursorRef.current.y + (dy * accel) / stageH,
          },
          true,
        );
      }
    },
    [flushScrollDelta, isFullscreen, sendHotkey, triggerLightHaptic, updateCursor],
  );

  const handleTrackpadTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const state = trackpadStateRef.current;
      if (!state) return;
      if (state.longPressTimer) {
        window.clearTimeout(state.longPressTimer);
        state.longPressTimer = null;
      }
      if (e.touches.length > 0) {
        if (state.mode === "two" && state.twoFingerMoved && !state.pinchFired) {
          flushScrollDelta(state);
        }
        return;
      }

      trackpadStateRef.current = null;
      setIsDraggingCursor(false);
      const now = Date.now();
      const elapsed = now - state.startTime;
      lastTouchTapAtRef.current = now;

      if (state.mode === "three") {
        return;
      }

      if (state.mode === "two") {
        if (state.pinchFired) {
          return;
        }
        if (state.twoFingerMoved) {
          flushScrollDelta(state);
        } else if (elapsed < 280 && state.twoFingerTotalMove < 12) {
          triggerLightHaptic(10);
          triggerClickAt(cursorRef.current.x, cursorRef.current.y, "right");
        }
        return;
      }

      if (state.mode === "double_drag") {
        if (state.moved) {
          // Server has no raw drag action; cleanly land left-click at destination
          triggerClickAt(cursorRef.current.x, cursorRef.current.y, "left");
        } else if (elapsed < 280) {
          triggerClickAt(cursorRef.current.x, cursorRef.current.y, "double");
        }
        lastSingleTapAtRef.current = 0;
        return;
      }

      if (!state.longPressFired && !state.moved && state.totalMove < 8 && elapsed < 280) {
        lastSingleTapAtRef.current = now;
        triggerClickAt(cursorRef.current.x, cursorRef.current.y, "left");
      }
    },
    [flushScrollDelta, triggerClickAt, triggerLightHaptic],
  );

  const handleTrackpadTouchCancel = useCallback(() => {
    const state = trackpadStateRef.current;
    if (state?.longPressTimer) {
      window.clearTimeout(state.longPressTimer);
      state.longPressTimer = null;
    }
    trackpadStateRef.current = null;
    setIsDraggingCursor(false);
  }, []);

  const isPeerMode = selectedTarget !== "self";
  const isControlReady = isPeerMode ? peerState === "active" : Boolean(status?.enabled);

  const enterFullscreen = useCallback(() => {
    manualExitLandscapeRef.current = false;
    setIsFullscreen(true);
  }, []);

  const exitFullscreen = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth > window.innerHeight && window.innerWidth >= 520) {
      manualExitLandscapeRef.current = true;
    }
    setGestureHelpOpen(false);
    setIsFullscreen(false);
  }, []);

  // Auto-enter fullscreen on landscape rotation (with 120ms iOS orientation re-check)
  useEffect(() => {
    if (typeof window === "undefined") return;
    let recheckTimer: number | null = null;
    const syncOrientation = () => {
      const landscape = window.innerWidth > window.innerHeight && window.innerWidth >= 520;
      if (landscape) {
        if (isControlReady && !manualExitLandscapeRef.current) {
          setIsFullscreen(true);
        }
      } else {
        manualExitLandscapeRef.current = false;
      }
    };
    const onOrientationChange = () => {
      syncOrientation();
      if (recheckTimer !== null) window.clearTimeout(recheckTimer);
      recheckTimer = window.setTimeout(syncOrientation, 120);
    };
    syncOrientation();
    window.addEventListener("resize", syncOrientation);
    window.addEventListener("orientationchange", onOrientationChange);
    return () => {
      window.removeEventListener("resize", syncOrientation);
      window.removeEventListener("orientationchange", onOrientationChange);
      if (recheckTimer !== null) window.clearTimeout(recheckTimer);
    };
  }, [isControlReady]);

  // Exit fullscreen & close keyboard automatically if remote control becomes unavailable
  useEffect(() => {
    if (!isControlReady) {
      if (isFullscreen) setIsFullscreen(false);
      if (keyboardOpen) dismissKeyboard();
    }
  }, [isControlReady, isFullscreen, keyboardOpen, dismissKeyboard]);

  // Track iOS visualViewport keyboard height so floating real-keyboard bar sits cleanly above keyboard
  useEffect(() => {
    if ((!keyboardOpen && !isFullscreen) || typeof window === "undefined" || !window.visualViewport) {
      setViewportBottomInset(0);
      return;
    }
    const vv = window.visualViewport;
    const syncViewport = () => {
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setViewportBottomInset(inset);
    };
    syncViewport();
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
    return () => {
      vv.removeEventListener("resize", syncViewport);
      vv.removeEventListener("scroll", syncViewport);
    };
  }, [keyboardOpen, isFullscreen]);

  const handleRefreshScreen = useCallback(() => {
    if (isPeerMode && peerSessionId) {
      void fetchPeerScreen(selectedTarget, peerSessionId);
    } else {
      void fetchScreen();
    }
  }, [isPeerMode, peerSessionId, selectedTarget, fetchPeerScreen, fetchScreen]);

  const renderVirtualCursorOverlay = () => (
    <>
      {clickRipple && (
        <div
          key={clickRipple.id}
          style={{
            position: "absolute",
            left: `${clickRipple.x * 100}%`,
            top: `${clickRipple.y * 100}%`,
            width: 24,
            height: 24,
            marginLeft: -12,
            marginTop: -12,
            borderRadius: 999,
            border: `1.5px solid ${clickRipple.kind === "right" ? "#F59E0B" : "rgba(255,255,255,0.92)"}`,
            boxShadow: "0 0 8px rgba(0,0,0,0.35)",
            pointerEvents: "none",
            animation: "tpCursorRipple 340ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards",
          }}
        />
      )}
      {/* Always-visible ultra-delicate pointer dot */}
      <div
        style={{
          position: "absolute",
          left: `${cursor.x * 100}%`,
          top: `${cursor.y * 100}%`,
          width: 7,
          height: 7,
          marginLeft: -3.5,
          marginTop: -3.5,
          borderRadius: 999,
          background: "rgba(255,255,255,0.92)",
          border: "1px solid rgba(24,24,27,0.55)",
          boxShadow: "0 1px 3px rgba(0,0,0,0.35)",
          pointerEvents: "none",
          transform: clickPulse || isDraggingCursor ? "scale(1.45)" : "scale(1)",
          transition: "transform 110ms cubic-bezier(0.2, 0.8, 0.2, 1)",
          willChange: "left, top, transform",
          boxSizing: "border-box",
        }}
      />
    </>
  );

  const renderZoomResetBadge = () =>
    zoom.scale > 1.02 ? (
      <button
        type="button"
        aria-label="重置缩放至 1x"
        onTouchStart={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
        onTouchEnd={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          resetZoom();
        }}
        className="tp-tap"
        style={{
          position: "absolute",
          left: 10,
          top: 10,
          zIndex: 20,
          height: 26,
          minHeight: 26,
          padding: "0 10px",
          borderRadius: 999,
          border: "0.5px solid rgba(255,255,255,0.22)",
          background: "rgba(18,18,22,0.78)",
          backdropFilter: "blur(10px)",
          WebkitBackdropFilter: "blur(10px)",
          color: "#FFFFFF",
          fontSize: 11.5,
          fontWeight: 600,
          fontVariantNumeric: "tabular-nums",
          boxShadow: "0 4px 12px rgba(0,0,0,0.36)",
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
        }}
      >
        <span>{zoom.scale.toFixed(1)}x</span>
        <span style={{ opacity: 0.72 }}>· 1x</span>
      </button>
    ) : null;

  const renderFullscreenPortal = () => {
    if (!isFullscreen || !isControlReady || typeof document === "undefined" || !document.body) {
      return null;
    }
    const hasVisual = Boolean(screenBlobUrl || rtcStream);
    return createPortal(
      <div
        onTouchStart={(e) => {
          if (fullscreenStageRef.current) {
            handleViewportTouchStart(e, fullscreenStageRef.current);
          } else {
            handleTrackpadTouchStart(e);
          }
        }}
        onTouchMove={(e) => {
          if (viewportGestureRef.current) {
            handleViewportTouchMove(e);
          } else {
            handleTrackpadTouchMove(e);
          }
        }}
        onTouchEnd={(e) => {
          if (viewportGestureRef.current) {
            handleViewportTouchEnd(e);
          } else {
            handleTrackpadTouchEnd(e);
          }
        }}
        onTouchCancel={() => {
          handleViewportTouchCancel();
          handleTrackpadTouchCancel();
        }}
        style={{
          position: "fixed",
          inset: 0,
          width: "100vw",
          height: "100dvh",
          zIndex: 9999,
          background: "#0B0D0E",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          touchAction: "none",
          userSelect: "none",
          WebkitUserSelect: "none",
        }}
      >
        {/* Edge-to-edge fitted live Mac display with WebRTC H.264 + Pinch-to-Zoom + 1:1 virtual cursor */}
        {hasVisual ? (
          <div
            ref={fullscreenStageRef}
            onClick={handleScreenStageClick}
            style={{
              position: "relative",
              width: "100%",
              height: "100%",
              maxWidth: `min(100vw, calc(100dvh * ${displayAspect}))`,
              maxHeight: `min(100dvh, calc(100vw / ${displayAspect}))`,
              aspectRatio: String(displayAspect),
              overflow: "hidden",
            }}
          >
            <div
              style={{
                position: "relative",
                width: "100%",
                height: "100%",
                transformOrigin: "0 0",
                transform: `translate3d(${zoom.tx}px, ${zoom.ty}px, 0) scale(${zoom.scale})`,
                willChange: "transform",
              }}
            >
              {rtcStream && (
                <video
                  ref={fullscreenVideoRef}
                  autoPlay
                  playsInline
                  muted
                  onLoadedData={(e) => handleRtcVideoReady(e.currentTarget)}
                  onPlaying={(e) => handleRtcVideoReady(e.currentTarget)}
                  onError={handleRtcVideoError}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    display: "block",
                    position: isRtcVideoActive ? "relative" : "absolute",
                    inset: 0,
                    opacity: isRtcVideoActive ? 1 : 0,
                    userSelect: "none",
                    pointerEvents: "none",
                  }}
                />
              )}
              {!isRtcVideoActive && screenBlobUrl && (
                <img
                  ref={fullscreenImgRef}
                  src={screenBlobUrl}
                  alt="Mac 全屏画面"
                  draggable={false}
                  onLoad={(e) => handleScreenImgLoad(e.currentTarget)}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    display: "block",
                    userSelect: "none",
                    pointerEvents: "none",
                  }}
                />
              )}
              {renderVirtualCursorOverlay()}
            </div>
            {renderZoomResetBadge()}
          </div>
        ) : (
          <div style={{ color: "rgba(255,255,255,0.75)", fontSize: 13 }}>
            {screenError?.message || "正在加载 Mac 屏幕画面…"}
          </div>
        )}

        {/* Compact Translucent Top-Right Floating Pill: 手势 / ⌨ / ↻ / ✕ */}
        <div
          onTouchStart={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            top: "max(12px, env(safe-area-inset-top, 0px))",
            right: "max(12px, env(safe-area-inset-right, 0px))",
            zIndex: 10001,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 8,
          }}
        >
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 2,
              padding: "4px 6px",
              borderRadius: 999,
              background: "rgba(20,20,24,0.72)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "0.5px solid rgba(255,255,255,0.16)",
              boxShadow: "0 6px 20px rgba(0,0,0,0.42)",
            }}
          >
            <button
              type="button"
              aria-label="触控板手势说明"
              onClick={() => setGestureHelpOpen((v) => !v)}
              className="tp-tap"
              style={{
                height: 32,
                minHeight: 32,
                padding: "0 10px",
                borderRadius: 999,
                border: "none",
                background: gestureHelpOpen ? "rgba(255,255,255,0.22)" : "transparent",
                color: "#FFFFFF",
                fontSize: 11.5,
                fontWeight: 550,
                whiteSpace: "nowrap",
              }}
            >
              手势
            </button>
            <button
              type="button"
              aria-label="切换键盘"
              onClick={openKeyboard}
              className="tp-tap"
              style={{
                width: 34,
                minWidth: 34,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: keyboardOpen ? "rgba(255,255,255,0.22)" : "transparent",
                color: "#FFFFFF",
                fontSize: 15,
              }}
            >
              <Keyboard size={16} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              aria-label="刷新画面"
              onClick={handleRefreshScreen}
              className="tp-tap"
              style={{
                width: 34,
                minWidth: 34,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: "transparent",
                color: "#FFFFFF",
              }}
            >
              <RefreshCw size={15} strokeWidth={1.9} className={screenLoading ? "animate-spin" : undefined} />
            </button>
            <button
              type="button"
              aria-label="退出全屏"
              onClick={exitFullscreen}
              className="tp-tap"
              style={{
                width: 34,
                minWidth: 34,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: "transparent",
                color: "#FFFFFF",
              }}
            >
              <X size={16} strokeWidth={2.1} />
            </button>
          </div>

          {gestureHelpOpen && (
            <div
              style={{
                width: 248,
                padding: "10px 12px",
                borderRadius: 14,
                background: "rgba(18,18,22,0.88)",
                backdropFilter: "blur(16px)",
                WebkitBackdropFilter: "blur(16px)",
                border: "0.5px solid rgba(255,255,255,0.16)",
                boxShadow: "0 12px 32px rgba(0,0,0,0.5)",
                color: "#F3F4F6",
                fontSize: 11.5,
                lineHeight: 1.55,
                display: "flex",
                flexDirection: "column",
                gap: 5,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 650, color: "#FFFFFF", marginBottom: 2 }}>
                Mac 触控板手势
              </div>
              <div><strong style={{ color: "#FFFFFF" }}>单指</strong>：移动光标 / 轻点左键 / 长按右键</div>
              <div><strong style={{ color: "#FFFFFF" }}>双指轻点</strong>：右键菜单</div>
              <div><strong style={{ color: "#FFFFFF" }}>双指滑动</strong>：自然滚轮滚动</div>
              <div><strong style={{ color: "#FFFFFF" }}>双指捏合</strong>：缩放页面（⌘+ / ⌘-）</div>
              <div><strong style={{ color: "#FFFFFF" }}>三指上 / 下滑</strong>：调度中心 / 应用窗口</div>
              <div><strong style={{ color: "#FFFFFF" }}>三指左 / 右滑</strong>：切换桌面空间</div>
            </div>
          )}
        </div>

      </div>,
      document.body,
    );
  };

  const renderFloatingKeyboardPortal = () => {
    if (!isControlReady || typeof document === "undefined" || !document.body) {
      return null;
    }
    const isTextMode = keyboardMode === "text";
    return createPortal(
      <div
        onTouchStart={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
        onTouchEnd={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={
          keyboardOpen
            ? {
                position: "fixed",
                left: "50%",
                transform: "translateX(-50%)",
                bottom: `calc(${viewportBottomInset}px + max(10px, env(safe-area-inset-bottom, 0px)))`,
                zIndex: 10002,
                width: "min(440px, calc(100vw - 20px))",
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: isTextMode ? "6px 8px 6px 14px" : "6px 8px",
                borderRadius: 999,
                background: "rgba(24,24,27,0.88)",
                backdropFilter: "blur(18px)",
                WebkitBackdropFilter: "blur(18px)",
                border: "0.5px solid rgba(255,255,255,0.16)",
                boxShadow: "0 10px 30px rgba(0,0,0,0.38)",
                boxSizing: "border-box",
              }
            : {
                position: "fixed",
                left: 0,
                bottom: 0,
                width: 1,
                height: 1,
                opacity: 0,
                pointerEvents: "none",
                overflow: "hidden",
              }
        }
      >
        {/* Single Real Keyboard Input (always mounted so iOS synchronous .focus() works 100%) */}
        <input
          ref={realKeyboardInputRef}
          value={keyboardInputValue}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-label="远程键盘输入"
          placeholder="直接输入文字或按回车发送给电脑…"
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            isComposingRef.current = false;
            const committed = e.currentTarget.value;
            setKeyboardInputValue("");
            if (committed) {
              void runAction({ action: "type", text: committed }, true);
            }
          }}
          onChange={(e) => {
            const val = e.target.value;
            if (isComposingRef.current) {
              setKeyboardInputValue(val);
              return;
            }
            setKeyboardInputValue("");
            if (val) {
              void runAction({ action: "type", text: val }, true);
            }
          }}
          onKeyDown={(e) => {
            if (isComposingRef.current) return;
            if (e.key === "Enter") {
              e.preventDefault();
              sendHotkey("return");
            } else if (e.key === "Backspace" && !keyboardInputValue) {
              e.preventDefault();
              sendHotkey("backspace");
            } else if (e.key === "Escape") {
              e.preventDefault();
              sendHotkey("escape");
            } else if (e.key === "Tab") {
              e.preventDefault();
              sendHotkey("tab");
            }
          }}
          onBlur={() => {
            setKeyboardInputValue("");
          }}
          style={
            keyboardOpen && isTextMode
              ? {
                  flex: 1,
                  minWidth: 0,
                  height: 32,
                  background: "transparent",
                  border: "none",
                  outline: "none",
                  color: "#FFFFFF",
                  caretColor: "#FFFFFF",
                  fontSize: 16,
                  padding: 0,
                }
              : {
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: 1,
                  height: 1,
                  opacity: 0,
                  fontSize: 16,
                  border: "none",
                  outline: "none",
                  pointerEvents: "none",
                }
          }
        />

        {keyboardOpen && !isTextMode && (
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              alignItems: "center",
              gap: 5,
            }}
          >
            {MAC_FUNCTION_KEYS.map((hk) => (
              <button
                key={hk.keys}
                type="button"
                aria-label={hk.ariaLabel}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => sendHotkey(hk.keys)}
                className="tp-tap"
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 30,
                  minHeight: 30,
                  padding: "0 6px",
                  borderRadius: 999,
                  border: "0.5px solid rgba(255,255,255,0.16)",
                  background: "rgba(255,255,255,0.10)",
                  color: "#FFFFFF",
                  fontSize: 12,
                  fontWeight: 550,
                  whiteSpace: "nowrap",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {hk.label}
              </button>
            ))}
          </div>
        )}

        {keyboardOpen && (
          <>
            <button
              type="button"
              aria-label={isTextMode ? "切换到 Mac 功能键" : "切换到文字输入"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (isTextMode) {
                  setKeyboardMode("keys");
                } else {
                  setKeyboardMode("text");
                  realKeyboardInputRef.current?.focus();
                }
              }}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid rgba(255,255,255,0.18)",
                background: isTextMode ? "rgba(255,255,255,0.12)" : "#FFFFFF",
                color: isTextMode ? "#FFFFFF" : "#18181B",
                fontSize: 12,
                fontWeight: 600,
                whiteSpace: "nowrap",
                flexShrink: 0,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {isTextMode ? "⌘" : "键盘"}
            </button>
            <button
              type="button"
              aria-label="完成并收起键盘"
              onMouseDown={(e) => e.preventDefault()}
              onClick={dismissKeyboard}
              className="tp-tap"
              style={{
                width: 30,
                minWidth: 30,
                height: 30,
                minHeight: 30,
                borderRadius: 999,
                border: "none",
                background: "rgba(255,255,255,0.14)",
                color: "#FFFFFF",
                flexShrink: 0,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <X size={14} strokeWidth={2.2} />
            </button>
          </>
        )}
      </div>,
      document.body,
    );
  };

  return (
    <SwipeBackScreen onBack={handleClose}>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          background: "var(--m-canvas)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Minimal Header + Target Selector Pill */}
        <div
          className="tp-safe-top tp-hairline-b"
          style={{
            background: "var(--m-surface)",
            paddingLeft: 10,
            paddingRight: 14,
            paddingBottom: onlineFriends.length > 0 ? 8 : 6,
          }}
        >
          <div style={{ height: 46, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <button
                type="button"
                onClick={handleClose}
                aria-label="返回"
                className="tp-tap"
                style={{
                  width: 34,
                  minWidth: 34,
                  height: 34,
                  minHeight: 34,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                }}
              >
                <ArrowLeft size={19} strokeWidth={2.1} />
              </button>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 500, color: "var(--m-ink)" }}>
                  {isPeerMode ? `${selectedFriend?.name ?? "好友"} 的电脑` : "远程控制电脑"}
                </div>
                {!isPeerMode && status?.hostname ? (
                  <div
                    style={{
                      fontSize: 11,
                      color: "var(--m-ink-3)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {status.hostname}
                    {status.frontmostApp ? ` · ${status.frontmostApp}` : ""}
                  </div>
                ) : isPeerMode ? (
                  <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                    {peerState === "active"
                      ? "已连接 · 实时可控"
                      : peerState === "pending"
                        ? "等待对方同意…"
                        : peerState === "requesting"
                          ? "正在发起连接…"
                          : "未连接"}
                  </div>
                ) : null}
              </div>
            </div>

            {isControlReady && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => setAutoRefresh((v) => !v)}
                  className="tp-tap"
                  style={{
                    height: 28,
                    minHeight: 28,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "none",
                    background: autoRefresh ? "rgba(22,163,74,0.12)" : "var(--m-subtle)",
                    color: autoRefresh ? "#16A34A" : "var(--m-ink-3)",
                    fontSize: 11.5,
                    fontWeight: 500,
                  }}
                >
                  {autoRefresh ? (isRtcVideoActive ? "WebRTC" : wsConnected ? "极速" : "实时") : "暂停"}
                </button>
                <button
                  type="button"
                  onClick={handleRefreshScreen}
                  aria-label="刷新画面"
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
                  <RefreshCw size={13.5} className={screenLoading ? "animate-spin" : undefined} />
                </button>
              </div>
            )}
          </div>

          {/* Target Selector Pills: 我的电脑 + 在线好友电脑 */}
          <div
            className="tp-no-scrollbar"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              overflowX: "auto",
              paddingLeft: 4,
              paddingTop: 2,
            }}
          >
            <button
              type="button"
              onClick={() => handleSelectTarget("self")}
              className="tp-tap"
              style={{
                height: 28,
                minHeight: 28,
                padding: "0 11px",
                borderRadius: 999,
                border: selectedTarget === "self" ? "0.5px solid var(--m-capsule-bg)" : "0.5px solid var(--m-border)",
                background: selectedTarget === "self" ? "var(--m-capsule-bg)" : "var(--m-card-soft)",
                color: selectedTarget === "self" ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                fontSize: 12,
                fontWeight: 500,
                gap: 5,
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              <Monitor size={12} />
              <span>我的电脑</span>
            </button>
            {onlineFriends.map((friend) => {
              const active = selectedTarget === friend.id;
              return (
                <button
                  key={friend.id}
                  type="button"
                  onClick={() => handleSelectTarget(friend.id)}
                  className="tp-tap"
                  style={{
                    height: 28,
                    minHeight: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: active ? "0.5px solid var(--m-capsule-bg)" : "0.5px solid var(--m-border)",
                    background: active ? "var(--m-capsule-bg)" : "var(--m-card-soft)",
                    color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                    fontSize: 12,
                    fontWeight: 500,
                    gap: 5,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      background: active ? "#4ADE80" : "#16A34A",
                      flexShrink: 0,
                    }}
                  />
                  <span>{friend.name} 的电脑</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Transient Toast */}
        {toast && (
          <div
            style={{
              position: "fixed",
              top: "calc(max(var(--tp-safe-top, 0px), env(safe-area-inset-top, 0px), 0px) + 58px)",
              left: "50%",
              transform: "translateX(-50%)",
              zIndex: 95,
              maxWidth: "88vw",
              padding: "6px 14px",
              borderRadius: 999,
              background: toast.ok ? "var(--m-capsule-bg)" : "#DC2626",
              color: toast.ok ? "var(--m-capsule-ink)" : "#FFFFFF",
              fontSize: 12,
              fontWeight: 500,
              boxShadow: "0 8px 24px rgba(0,0,0,0.18)",
              textAlign: "center",
            }}
          >
            {toast.text}
          </div>
        )}

        {/* Content */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            padding:
              "12px 14px calc(14px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px))",
            gap: 10,
          }}
        >
          {isPeerMode && peerState !== "active" ? (
            <div
              style={{
                marginTop: 28,
                borderRadius: 20,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                padding: "26px 20px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 12,
                textAlign: "center",
              }}
            >
              {peerState === "requesting" || peerState === "pending" ? (
                <>
                  <Loader2 size={24} className="animate-spin" style={{ color: "var(--m-ink-2)" }} />
                  <div style={{ fontSize: 15.5, fontWeight: 500, color: "var(--m-ink)" }}>
                    {peerState === "pending" ? "等待对方同意…" : `正在连接 ${selectedFriend?.name ?? "好友"} 的电脑…`}
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.55 }}>
                    {peerState === "pending"
                      ? `已向 ${selectedFriend?.name ?? "好友"} 发送远程协助请求，对方同意后画面会自动显示。`
                      : "正在通过加密 P2P 通道协商远程控制会话…"}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectTarget("self")}
                    className="tp-tap"
                    style={{
                      marginTop: 4,
                      height: 36,
                      padding: "0 20px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "var(--m-ink-2)",
                      fontSize: 13,
                      fontWeight: 500,
                    }}
                  >
                    取消并返回我的电脑
                  </button>
                </>
              ) : (
                <>
                  <AlertCircle size={22} style={{ color: "var(--m-ink-2)" }} />
                  <div style={{ fontSize: 15, fontWeight: 500, color: "var(--m-ink)" }}>
                    无法控制 {selectedFriend?.name ?? "好友"} 的电脑
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.55 }}>
                    {peerError || "对方未开启好友远程控制权限或已断开连接"}
                  </div>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 8, marginTop: 4 }}>
                    <button
                      type="button"
                      onClick={() => handleSelectTarget("self")}
                      className="tp-tap"
                      style={{
                        height: 36,
                        padding: "0 16px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-card-soft)",
                        color: "var(--m-ink-2)",
                        fontSize: 13,
                        fontWeight: 500,
                      }}
                    >
                      切回我的电脑
                    </button>
                    <button
                      type="button"
                      onClick={() => void startPeerRequest(selectedTarget)}
                      className="tp-tap"
                      style={{
                        height: 36,
                        padding: "0 18px",
                        borderRadius: 999,
                        border: "none",
                        background: "var(--m-capsule-bg)",
                        color: "var(--m-capsule-ink)",
                        fontSize: 13,
                        fontWeight: 500,
                      }}
                    >
                      重试请求
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : !isPeerMode && loading ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 13.5,
                color: "var(--m-ink-3)",
              }}
            >
              正在连接 Mac…
            </div>
          ) : !isPeerMode && statusError ? (
            <div
              style={{
                marginTop: 28,
                borderRadius: 20,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                padding: "24px 20px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 12,
                textAlign: "center",
              }}
            >
              <AlertCircle size={22} style={{ color: "var(--m-ink-2)" }} />
              <div style={{ fontSize: 15, fontWeight: 500, color: "var(--m-ink)" }}>无法连接远程控制</div>
              <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.55 }}>
                {statusError.message}
              </div>
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  void fetchStatus();
                }}
                className="tp-tap"
                style={{
                  marginTop: 4,
                  height: 38,
                  padding: "0 22px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 13.5,
                  fontWeight: 500,
                }}
              >
                重新连接
              </button>
            </div>
          ) : !isPeerMode && !status?.enabled ? (
            <div
              style={{
                marginTop: 28,
                borderRadius: 20,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                padding: "26px 20px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 12,
                textAlign: "center",
              }}
            >
              <Power size={24} style={{ color: "var(--m-ink-2)" }} />
              <div style={{ fontSize: 15.5, fontWeight: 500, color: "var(--m-ink)" }}>
                电脑端远程控制未开启
              </div>
              <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.55 }}>
                开启后可直接在手机上查看 Mac 画面、触控板控光标并唤起键盘输入。
              </div>
              <button
                type="button"
                disabled={enabling}
                onClick={() => void handleToggleEnabled(true)}
                className="tp-tap"
                style={{
                  marginTop: 4,
                  height: 42,
                  padding: "0 24px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 14,
                  fontWeight: 500,
                }}
              >
                {enabling ? "正在开启…" : "一键开启"}
              </button>
            </div>
          ) : (
            <>
              {/* Actionable Permission / Error Banner (accessibility_denied / screen_recording_denied / unauthorized) */}
              {(actionError || (screenError && screenBlobUrl)) && (
                <div
                  style={{
                    padding: "10px 12px",
                    borderRadius: 13,
                    border: "0.5px solid var(--m-border-strong)",
                    background: "var(--m-surface)",
                    display: "flex",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 10,
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0, flex: 1 }}>
                    <AlertCircle size={15} style={{ color: "#D97706", marginTop: 1, flexShrink: 0 }} />
                    <div style={{ fontSize: 12, color: "var(--m-ink-2)", lineHeight: 1.5 }}>
                      {actionError?.message || screenError?.message}
                    </div>
                  </div>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => {
                        if (actionError?.retryPayload) {
                          void runAction(actionError.retryPayload, true);
                        } else if (isPeerMode && peerSessionId) {
                          void fetchPeerScreen(selectedTarget, peerSessionId);
                        } else {
                          void fetchScreen();
                        }
                      }}
                      style={{
                        height: 26,
                        padding: "0 9px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-card-soft)",
                        color: "var(--m-ink)",
                        fontSize: 11.5,
                        fontWeight: 500,
                        cursor: "pointer",
                      }}
                    >
                      重试
                    </button>
                    {actionError && (
                      <button
                        type="button"
                        aria-label="关闭提示"
                        onClick={() => setActionError(null)}
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 999,
                          border: "none",
                          background: "transparent",
                          color: "var(--m-ink-3)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* 1. Live Mac Screen with 1:1 Aspect-Ratio Stage & Virtual Cursor */}
              <div
                style={{
                  width: "100%",
                  borderRadius: 16,
                  background: "#0B0D0E",
                  border: "0.5px solid var(--m-border)",
                  overflow: "hidden",
                  flexShrink: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  maxHeight: "34vh",
                  touchAction: "none",
                }}
              >
                {screenBlobUrl || rtcStream ? (
                  <div
                    ref={screenStageRef}
                    onClick={handleScreenStageClick}
                    onTouchStart={(e) => handleViewportTouchStart(e, screenStageRef.current)}
                    onTouchMove={handleViewportTouchMove}
                    onTouchEnd={handleViewportTouchEnd}
                    onTouchCancel={handleViewportTouchCancel}
                    style={{
                      position: "relative",
                      width: "100%",
                      aspectRatio: String(displayAspect),
                      maxHeight: "34vh",
                      maxWidth: `calc(34vh * ${displayAspect})`,
                      cursor: "crosshair",
                      overflow: "hidden",
                      touchAction: "none",
                      userSelect: "none",
                      WebkitUserSelect: "none",
                    }}
                  >
                    <div
                      style={{
                        position: "relative",
                        width: "100%",
                        height: "100%",
                        transformOrigin: "0 0",
                        transform: `translate3d(${zoom.tx}px, ${zoom.ty}px, 0) scale(${zoom.scale})`,
                        willChange: "transform",
                      }}
                    >
                      {rtcStream && (
                        <video
                          ref={portraitVideoRef}
                          autoPlay
                          playsInline
                          muted
                          onLoadedData={(e) => handleRtcVideoReady(e.currentTarget)}
                          onPlaying={(e) => handleRtcVideoReady(e.currentTarget)}
                          onError={handleRtcVideoError}
                          style={{
                            width: "100%",
                            height: "100%",
                            objectFit: "contain",
                            display: "block",
                            position: isRtcVideoActive ? "relative" : "absolute",
                            inset: 0,
                            opacity: isRtcVideoActive ? 1 : 0,
                            userSelect: "none",
                            pointerEvents: "none",
                          }}
                        />
                      )}
                      {!isRtcVideoActive && screenBlobUrl && (
                        <img
                          ref={portraitImgRef}
                          src={screenBlobUrl}
                          alt="Mac 屏幕"
                          draggable={false}
                          onLoad={(e) => handleScreenImgLoad(e.currentTarget)}
                          style={{
                            width: "100%",
                            height: "100%",
                            objectFit: "contain",
                            display: "block",
                            userSelect: "none",
                            pointerEvents: "none",
                          }}
                        />
                      )}

                      {/* Touch Ripple Overlay (native macOS cursor is included in stream) */}
                      {renderVirtualCursorOverlay()}
                    </div>
                    {renderZoomResetBadge()}
                  </div>
                ) : (
                  <div
                    style={{
                      width: "100%",
                      aspectRatio: "16 / 10",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 10,
                      padding: 20,
                      textAlign: "center",
                      color: "rgba(255,255,255,0.8)",
                      fontSize: 12.5,
                      lineHeight: 1.5,
                    }}
                  >
                    <span>{screenError?.message || "正在加载 Mac 屏幕画面…"}</span>
                    {screenError && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isPeerMode && peerSessionId) {
                            void fetchPeerScreen(selectedTarget, peerSessionId);
                          } else {
                            void fetchScreen();
                          }
                        }}
                        style={{
                          padding: "6px 14px",
                          borderRadius: 999,
                          border: "1px solid rgba(255,255,255,0.32)",
                          background: "transparent",
                          color: "#fff",
                          fontSize: 12,
                          cursor: "pointer",
                        }}
                      >
                        重试截屏
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* 2. MacBook-Style Precision Trackpad (1-finger slide/tap/long-press/double-drag, 2-finger tap/scroll) */}
              <div
                onTouchStart={handleTrackpadTouchStart}
                onTouchMove={handleTrackpadTouchMove}
                onTouchEnd={handleTrackpadTouchEnd}
                onTouchCancel={handleTrackpadTouchCancel}
                onClick={() => {
                  // Prevent double-firing from synthetic click following touchEnd on iOS
                  if (Date.now() - lastTouchTapAtRef.current < 450) return;
                  triggerClickAt(cursorRef.current.x, cursorRef.current.y);
                }}
                style={{
                  flex: 1,
                  minHeight: 120,
                  borderRadius: 20,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-card-soft)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  touchAction: "none",
                  userSelect: "none",
                }}
              >
                <span style={{ fontSize: 12.5, color: "var(--m-ink-3)", fontWeight: 500 }}>
                  单指移动/轻点 · 双指滚动/右键
                </span>
              </div>

              {/* 3. Clean Minimal Control Bar: Fullscreen + Keyboard + Power/Lock Menu */}
              <div
                style={{
                  position: "relative",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                <button
                  type="button"
                  onClick={() => (isFullscreen ? exitFullscreen() : enterFullscreen())}
                  aria-label={isFullscreen ? "退出全屏" : "全屏"}
                  className="tp-tap"
                  style={{
                    height: 34,
                    minHeight: 34,
                    padding: "0 13px",
                    borderRadius: 999,
                    border: "none",
                    background: isFullscreen ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                    color: isFullscreen ? "var(--m-capsule-ink)" : "var(--m-ink)",
                    fontSize: 12.5,
                    fontWeight: 500,
                    gap: 5,
                  }}
                >
                  {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                  <span>全屏</span>
                </button>

                <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    onClick={openKeyboard}
                    className="tp-tap"
                    style={{
                      height: 34,
                      minHeight: 34,
                      padding: "0 13px",
                      borderRadius: 999,
                      border: "none",
                      background: keyboardOpen ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: keyboardOpen ? "var(--m-capsule-ink)" : "var(--m-ink)",
                      fontSize: 12.5,
                      fontWeight: 500,
                      gap: 5,
                    }}
                  >
                    <Keyboard size={15} />
                    <span>键盘</span>
                  </button>

                  {!isPeerMode && (
                    <button
                      type="button"
                      aria-label="电源与锁屏"
                      onClick={() => setPowerMenuOpen((v) => !v)}
                      className="tp-tap"
                      style={{
                        width: 34,
                        minWidth: 34,
                        height: 34,
                        minHeight: 34,
                        borderRadius: 999,
                        border: "none",
                        background: powerMenuOpen ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                        color: powerMenuOpen ? "var(--m-capsule-ink)" : "var(--m-ink)",
                      }}
                    >
                      <Power size={14.5} />
                    </button>
                  )}
                </div>

                {!isPeerMode && powerMenuOpen && (
                  <div
                    style={{
                      position: "absolute",
                      right: 0,
                      bottom: 42,
                      zIndex: 50,
                      minWidth: 148,
                      padding: 6,
                      borderRadius: 14,
                      border: "0.5px solid var(--m-border-strong)",
                      background: "var(--m-surface)",
                      boxShadow: "0 10px 28px rgba(0,0,0,0.18)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    {status && (
                      <button
                        type="button"
                        onClick={() => {
                          setPowerMenuOpen(false);
                          void runAction({
                            action: "toggle_caffeinate",
                            active: !status.caffeinateActive,
                          });
                        }}
                        className="tp-tap"
                        style={{
                          height: 34,
                          minHeight: 34,
                          padding: "0 10px",
                          borderRadius: 10,
                          border: "none",
                          background: status.caffeinateActive ? "var(--m-subtle)" : "transparent",
                          color: "var(--m-ink)",
                          fontSize: 12.5,
                          fontWeight: 500,
                          justifyContent: "flex-start",
                          gap: 8,
                        }}
                      >
                        <Coffee size={14} />
                        <span>{status.caffeinateActive ? "关闭防休眠" : "开启防休眠"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setPowerMenuOpen(false);
                        void runAction({ action: "lock_screen" });
                      }}
                      className="tp-tap"
                      style={{
                        height: 34,
                        minHeight: 34,
                        padding: "0 10px",
                        borderRadius: 10,
                        border: "none",
                        background: "transparent",
                        color: "var(--m-ink)",
                        fontSize: 12.5,
                        fontWeight: 500,
                        justifyContent: "flex-start",
                        gap: 8,
                      }}
                    >
                      <Lock size={14} />
                      <span>立即锁屏</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {renderFullscreenPortal()}
      {renderFloatingKeyboardPortal()}
    </SwipeBackScreen>
  );
}
