import { cn } from "@3pace/ui";
import {
  AlertCircle,
  CornerDownLeft,
  Keyboard,
  Loader2,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../lib/api.ts";
import {
  RemoteRtcViewerClient,
  type RemoteRtcQualityPreset,
  type RemoteRtcViewerState,
} from "../lib/remoteRtcViewer.ts";

export type RemoteScreenControlTarget =
  | { mode: "local"; title?: string }
  | { mode: "peer"; friendId: string; friendName: string };

export interface RemoteScreenControlModalProps {
  target: RemoteScreenControlTarget | null;
  onClose: () => void;
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

type PeerSessionPhase = "connecting" | "pending" | "active" | "denied" | "ended" | "error";

const SPECIAL_KEY_MAP: Record<string, string> = {
  Enter: "return",
  Backspace: "backspace",
  Delete: "forwarddelete",
  Tab: "tab",
  Escape: "escape",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  " ": "space",
};

const MODIFIER_ONLY_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock"]);

const QUALITY_PRESET_OPTIONS: ReadonlyArray<{ id: RemoteRtcQualityPreset; label: string }> = [
  { id: "2k", label: "原画 2K" },
  { id: "1080p", label: "清晰 1080p" },
  { id: "eco", label: "省流" },
];

function buildRemoteControlWsUrl(
  target: RemoteScreenControlTarget,
  sessionId: string | null,
  width = 1920,
  quality = 85,
): string | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams({
    width: String(width),
    quality: String(quality),
  });
  if (target.mode === "local") {
    params.set("target", "local");
  } else {
    if (!sessionId) return null;
    params.set("target", "peer");
    params.set("friendId", target.friendId);
    params.set("sessionId", sessionId);
  }
  const path = `/api/remote-control/ws?${params.toString()}`;
  if (API_ORIGIN) {
    return `${API_ORIGIN.replace(/^http/i, "ws")}${path}`;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${path}`;
}

function mapKeyEventToAction(
  e: ReactKeyboardEvent<HTMLElement>,
): { action: string; [key: string]: unknown } | null {
  if (e.nativeEvent.isComposing || e.key === "Process" || e.key === "Dead") return null;
  if (MODIFIER_ONLY_KEYS.has(e.key)) return null;

  const mods: string[] = [];
  if (e.metaKey) mods.push("cmd");
  if (e.ctrlKey) mods.push("ctrl");
  if (e.altKey) mods.push("alt");
  if (e.shiftKey) mods.push("shift");

  const special = SPECIAL_KEY_MAP[e.key];
  const isFnKey = /^F([1-9]|1[0-2])$/.test(e.key);
  const hasCommandMod = e.metaKey || e.ctrlKey || e.altKey;

  if (special) {
    const keys = mods.length > 0 ? `${mods.join("+")}+${special}` : special;
    return { action: "hotkey", keys };
  }
  if (isFnKey) {
    const fnKey = e.key.toLowerCase();
    const keys = mods.length > 0 ? `${mods.join("+")}+${fnKey}` : fnKey;
    return { action: "hotkey", keys };
  }
  if (hasCommandMod && e.key.length === 1) {
    const keys = `${mods.join("+")}+${e.key.toLowerCase()}`;
    return { action: "hotkey", keys };
  }
  if (e.key.length === 1) {
    return { action: "type_text", text: e.key };
  }
  return null;
}

export function RemoteScreenControlModal({ target, onClose }: RemoteScreenControlModalProps) {
  const [phase, setPhase] = useState<PeerSessionPhase>("connecting");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [screenUrl, setScreenUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [imeOpen, setImeOpen] = useState(false);
  const [textDraft, setTextDraft] = useState("");
  const [sendingAction, setSendingAction] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [cursorPulse, setCursorPulse] = useState<{ x: number; y: number } | null>(null);
  const [viewportFocused, setViewportFocused] = useState(false);
  const [rtcState, setRtcState] = useState<RemoteRtcViewerState>("connecting");
  const [rtcStream, setRtcStream] = useState<MediaStream | null>(null);
  const [rtcVideoReady, setRtcVideoReady] = useState(false);
  const [rtcFps, setRtcFps] = useState(0);
  const [qualityPreset, setQualityPreset] = useState<RemoteRtcQualityPreset>("2k");
  const qualityPresetRef = useRef<RemoteRtcQualityPreset>("2k");
  qualityPresetRef.current = qualityPreset;

  const imgRef = useRef<HTMLImageElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const rtcClientRef = useRef<RemoteRtcViewerClient | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const imeInputRef = useRef<HTMLInputElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const autoRefreshRef = useRef(autoRefresh);
  autoRefreshRef.current = autoRefresh;
  const activeBlobUrlRef = useRef<string | null>(null);
  const revokeQueueRef = useRef<string[]>([]);
  const activeSessionRef = useRef<{ friendId: string; sessionId: string } | null>(null);
  const sessionGenRef = useRef(0);
  const actionRefreshTimersRef = useRef<Set<number>>(new Set());
  const singleClickTimerRef = useRef<number | null>(null);
  const cursorPulseTimerRef = useRef<number | null>(null);
  const wheelAccumRef = useRef<{
    dx: number;
    dy: number;
    x: number;
    y: number;
    timer: number | null;
  }>({ dx: 0, dy: 0, x: 0.5, y: 0.5, timer: null });
  const sendActionRef = useRef<(payload: { action: string; [key: string]: unknown }) => Promise<void>>(
    async () => {},
  );

  const isPeer = target?.mode === "peer";
  const peerFriendId = target?.mode === "peer" ? target.friendId : null;
  const isRtcVideoActive = rtcState === "connected" && rtcStream !== null && rtcVideoReady;
  const isRtcVideoActiveRef = useRef(isRtcVideoActive);
  isRtcVideoActiveRef.current = isRtcVideoActive;
  const headerTitle = target
    ? target.mode === "peer"
      ? `远程控制 · ${target.friendName} 的电脑`
      : target.title || "远程控制 · 我的电脑"
    : "";

  const clearBlobUrls = useCallback(() => {
    if (activeBlobUrlRef.current?.startsWith("blob:")) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
    }
    activeBlobUrlRef.current = null;
    for (const url of revokeQueueRef.current) {
      URL.revokeObjectURL(url);
    }
    revokeQueueRef.current = [];
  }, []);

  const pushFrameUrl = useCallback((nextUrl: string) => {
    if (activeBlobUrlRef.current?.startsWith("blob:")) {
      revokeQueueRef.current.push(activeBlobUrlRef.current);
      while (revokeQueueRef.current.length > 2) {
        const stale = revokeQueueRef.current.shift();
        if (stale) URL.revokeObjectURL(stale);
      }
    }
    activeBlobUrlRef.current = nextUrl;
    setScreenUrl(nextUrl);
    setErrorMsg(null);
    setLastUpdatedAt(Date.now());
  }, []);

  const handleImgLoad = useCallback(() => {
    const queue = revokeQueueRef.current;
    if (queue.length === 0) return;
    const current = activeBlobUrlRef.current;
    for (const url of queue) {
      if (url !== current) URL.revokeObjectURL(url);
    }
    revokeQueueRef.current = [];
  }, []);

  const endPeerSessionIfAny = useCallback(() => {
    const active = activeSessionRef.current;
    if (!active) return;
    activeSessionRef.current = null;
    void desktopApi.endPeerRemoteControl(active.friendId, active.sessionId);
  }, []);

  const handleClose = useCallback(() => {
    endPeerSessionIfAny();
    onClose();
  }, [endPeerSessionIfAny, onClose]);

  const clearSessionTimers = useCallback(() => {
    for (const timerId of actionRefreshTimersRef.current) {
      window.clearTimeout(timerId);
    }
    actionRefreshTimersRef.current.clear();
    if (singleClickTimerRef.current !== null) {
      window.clearTimeout(singleClickTimerRef.current);
      singleClickTimerRef.current = null;
    }
    if (cursorPulseTimerRef.current !== null) {
      window.clearTimeout(cursorPulseTimerRef.current);
      cursorPulseTimerRef.current = null;
    }
    if (wheelAccumRef.current.timer !== null) {
      window.clearTimeout(wheelAccumRef.current.timer);
      wheelAccumRef.current.timer = null;
    }
    wheelAccumRef.current.dx = 0;
    wheelAccumRef.current.dy = 0;
  }, []);

  useEffect(() => {
    return () => {
      sessionGenRef.current += 1;
      clearSessionTimers();
      clearBlobUrls();
    };
  }, [clearBlobUrls, clearSessionTimers]);

  // Initialize session when target opens
  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    sessionGenRef.current += 1;
    clearSessionTimers();

    clearBlobUrls();
    setScreenUrl(null);
    setErrorMsg(null);
    setSessionId(null);
    setAutoRefresh(true);
    setWsConnected(false);
    setImeOpen(false);
    setTextDraft("");
    setSendingAction(false);
    setLastUpdatedAt(null);
    setCursorPulse(null);
    setRtcState("connecting");
    setRtcStream(null);
    setRtcVideoReady(false);
    setRtcFps(0);

    if (target.mode === "local") {
      setPhase("active");
      return () => {
        cancelled = true;
        sessionGenRef.current += 1;
        clearSessionTimers();
      };
    }

    setPhase("connecting");
    void desktopApi.requestPeerRemoteControl(target.friendId).then((res) => {
      if (cancelled) {
        if (res.sessionId) {
          void desktopApi.endPeerRemoteControl(target.friendId, res.sessionId).catch(() => {});
        }
        return;
      }
      if (!res.ok || !res.sessionId) {
        setPhase("error");
        setErrorMsg(res.error || "无法发起远程控制请求，请确认对方在线且允许连接");
        return;
      }
      setSessionId(res.sessionId);
      activeSessionRef.current = { friendId: target.friendId, sessionId: res.sessionId };
      if (res.status === "active") {
        setPhase("active");
      } else if (res.status === "denied") {
        setPhase("denied");
        setErrorMsg("对方已拒绝本次远程控制请求");
      } else {
        setPhase("pending");
      }
    });

    return () => {
      cancelled = true;
      sessionGenRef.current += 1;
      clearSessionTimers();
      endPeerSessionIfAny();
    };
  }, [target, clearBlobUrls, clearSessionTimers, endPeerSessionIfAny]);

  // Focus viewport automatically when session becomes active so direct keyboard pass-through works immediately
  useEffect(() => {
    if (phase === "active" && !imeOpen) {
      viewportRef.current?.focus();
    }
  }, [phase, imeOpen, screenUrl !== null, isRtcVideoActive]);

  // WebRTC hardware H.264 stream + DataChannel input (auto-fallback to JPEG WS after 4.5s)
  useEffect(() => {
    if (!target || phase !== "active") {
      setRtcStream(null);
      setRtcVideoReady(false);
      setRtcFps(0);
      return;
    }
    const rtcSessionId =
      target.mode === "peer"
        ? sessionId
        : `local-rtc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!rtcSessionId) return;

    setRtcState("connecting");
    setRtcStream(null);
    setRtcVideoReady(false);
    setRtcFps(0);

    const client = new RemoteRtcViewerClient({
      target: target.mode,
      sessionId: rtcSessionId,
      friendId: target.mode === "peer" ? target.friendId : undefined,
      quality: qualityPresetRef.current,
      onStream: (stream) => {
        setRtcStream(stream);
        setErrorMsg(null);
        setLastUpdatedAt(Date.now());
      },
      onStateChange: (nextState) => {
        setRtcState(nextState);
        if (nextState === "fallback" || nextState === "closed") {
          setRtcStream(null);
          setRtcVideoReady(false);
          setRtcFps(0);
        }
      },
      onStats: (stats) => {
        setRtcFps(stats.fps);
        setLastUpdatedAt(Date.now());
      },
    });
    rtcClientRef.current = client;
    void client.start();

    return () => {
      if (rtcClientRef.current === client) {
        rtcClientRef.current = null;
      }
      client.close();
      setRtcStream(null);
      setRtcVideoReady(false);
      setRtcFps(0);
    };
  }, [target, phase, sessionId]);

  const handleSelectQuality = useCallback((preset: RemoteRtcQualityPreset) => {
    setQualityPreset(preset);
    rtcClientRef.current?.setQuality(preset);
  }, []);

  const handleRtcVideoReady = useCallback(() => {
    const videoEl = videoRef.current;
    if (!videoEl || videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) return;
    setRtcVideoReady(true);
    rtcClientRef.current?.notifyVideoFrameReady();
  }, []);

  const handleRtcVideoError = useCallback(() => {
    setRtcVideoReady(false);
    rtcClientRef.current?.fallbackToJpeg();
  }, []);

  // Attach MediaStream to <video> element as soon as stream arrives (decode first frame before pausing JPEG)
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !rtcStream) return;
    if (videoEl.srcObject !== rtcStream) {
      videoEl.srcObject = rtcStream;
    }
    if (autoRefresh || !rtcVideoReady) {
      void videoEl.play().catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setRtcVideoReady(false);
        rtcClientRef.current?.fallbackToJpeg();
      });
    } else {
      videoEl.pause();
    }
  }, [rtcStream, autoRefresh, rtcVideoReady]);

  // Poll peer approval status while pending
  useEffect(() => {
    if (!isPeer || !peerFriendId || !sessionId || phase !== "pending") return;
    let cancelled = false;
    const poll = async () => {
      const res = await desktopApi.fetchPeerRemoteControlStatus(peerFriendId, sessionId);
      if (cancelled) return;
      if (!res.ok) {
        setPhase("error");
        setErrorMsg(res.error || "检查对方授权状态失败");
        return;
      }
      if (res.status === "active") {
        setPhase("active");
        setErrorMsg(null);
      } else if (res.status === "denied") {
        setPhase("denied");
        setErrorMsg("对方已拒绝你的远程控制请求");
      } else if (res.status === "ended") {
        setPhase("ended");
        setErrorMsg("远程控制会话已结束");
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isPeer, peerFriendId, sessionId, phase]);

  // Fast WebSocket binary JPEG stream + low-latency action channel with periodic retry
  useEffect(() => {
    if (!target || phase !== "active") return;
    const wsUrl = buildRemoteControlWsUrl(target, sessionId, 1920, 85);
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
          setErrorMsg(null);
          if (!autoRefreshRef.current || isRtcVideoActiveRef.current) {
            ws.send(JSON.stringify({ type: "pause" }));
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
              const blob = new Blob([event.data], { type: "image/jpeg" });
              pushFrameUrl(URL.createObjectURL(blob));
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
              };
              if (msg.type === "status") {
                if (msg.phase === "ended" || msg.error === "session_ended" || msg.error === "session_not_found") {
                  setPhase("ended");
                  setErrorMsg(msg.message || "对方已断开远程控制会话");
                  activeSessionRef.current = null;
                } else if (msg.phase === "denied") {
                  setPhase("denied");
                  setErrorMsg(msg.message || "对方已拒绝远程控制");
                  activeSessionRef.current = null;
                } else if (msg.error) {
                  setErrorMsg(msg.message || msg.error);
                }
              } else if (msg.type === "ack" && msg.ok === false && msg.error && msg.error !== "unknown_action") {
                if (msg.error === "session_ended" || msg.error === "session_not_found") {
                  setPhase("ended");
                  setErrorMsg("对方已断开远程控制会话");
                  activeSessionRef.current = null;
                } else {
                  setErrorMsg(msg.message || msg.error);
                }
              }
            } catch {
              // ignore malformed JSON frames
            }
          }
        };

        ws.onerror = () => {
          // onclose handles fallback and reconnect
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
  }, [target, phase, sessionId, pushFrameUrl]);

  // Sync paused state to active WS stream (pause JPEG loop whenever WebRTC video is live)
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (isRtcVideoActive || !autoRefresh) {
      ws.send(JSON.stringify({ type: "pause" }));
    } else {
      ws.send(JSON.stringify({ type: "resume" }));
    }
  }, [autoRefresh, isRtcVideoActive, wsConnected]);

  const fetchFrame = useCallback(async () => {
    if (!target || phase !== "active") return;
    const gen = sessionGenRef.current;
    try {
      if (target.mode === "local") {
        const res = await fetch(
          `${API_ORIGIN}/api/remote-control/screen?width=1920&quality=85&format=json&t=${Date.now()}`,
        );
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          dataUrl?: string;
          error?: string;
          message?: string;
        } | null;
        if (gen !== sessionGenRef.current) return;
        if (!res.ok || !data?.ok || !data.dataUrl) {
          setErrorMsg(data?.message || data?.error || "获取本机屏幕失败，请检查屏幕录制权限");
          return;
        }
        pushFrameUrl(data.dataUrl);
      } else if (sessionId) {
        const res = await desktopApi.fetchPeerRemoteControlScreen(target.friendId, sessionId, 1920);
        if (gen !== sessionGenRef.current) return;
        if (!res.ok || !res.base64) {
          if (res.error === "session_ended" || res.error === "session_not_found") {
            setPhase("ended");
            setErrorMsg("对方已断开远程控制会话");
            activeSessionRef.current = null;
          } else {
            setErrorMsg(res.error || "获取对方屏幕画面失败");
          }
          return;
        }
        const mime = res.mimeType || "image/jpeg";
        pushFrameUrl(`data:${mime};base64,${res.base64}`);
      }
    } catch {
      if (gen !== sessionGenRef.current) return;
      setErrorMsg("拉取屏幕画面时发生网络异常");
    }
  }, [target, phase, sessionId, pushFrameUrl]);

  // Automatic HTTP fallback polling when WS is not connected and WebRTC is not active
  useEffect(() => {
    if (!target || phase !== "active" || wsConnected || isRtcVideoActive) return;
    void fetchFrame();
    if (!autoRefresh) return;
    const intervalMs = target.mode === "peer" ? 1300 : 1000;
    const timer = window.setInterval(() => {
      void fetchFrame();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [target, phase, wsConnected, isRtcVideoActive, autoRefresh, fetchFrame]);

  // Global Shift+Esc always closes modal; plain Esc closes modal when viewport is not focused
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (e.shiftKey) {
        e.preventDefault();
        handleClose();
        return;
      }
      const activeEl = document.activeElement;
      const tag = (activeEl?.tagName ?? "").toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      if (viewportRef.current && activeEl === viewportRef.current && phase === "active") {
        return;
      }
      e.preventDefault();
      handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, phase, handleClose]);

  const sendAction = useCallback(
    async (payload: { action: string; [key: string]: unknown }) => {
      if (!target || phase !== "active") return;

      // Ultra-fast path: send directly over WebRTC DataChannel (sub-15ms)
      if (rtcClientRef.current?.sendInput(payload)) {
        return;
      }

      // Fast path: send directly over open WebSocket (sub-50ms)
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "action", payload }));
          return;
        } catch {
          // fall through to HTTP fallback
        }
      }

      const gen = sessionGenRef.current;
      setSendingAction(true);
      try {
        if (target.mode === "local") {
          const res = await fetch(`${API_ORIGIN}/api/remote-control/action`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            error?: string;
            message?: string;
          } | null;
          if (gen !== sessionGenRef.current) return;
          if (!res.ok || data?.ok === false) {
            setErrorMsg(data?.message || data?.error || "操作未能执行");
          }
        } else if (sessionId) {
          const res = await desktopApi.sendPeerRemoteControlAction(target.friendId, {
            sessionId,
            ...payload,
          });
          if (gen !== sessionGenRef.current) return;
          if (!res.ok) {
            if (res.error === "session_ended" || res.error === "session_not_found") {
              setPhase("ended");
              setErrorMsg("对方已断开远程控制会话");
              activeSessionRef.current = null;
            } else {
              setErrorMsg(res.error || "远程操作未能执行");
            }
          }
        }
        const refreshTimer = window.setTimeout(() => {
          actionRefreshTimersRef.current.delete(refreshTimer);
          if (gen !== sessionGenRef.current) return;
          void fetchFrame();
        }, 260);
        actionRefreshTimersRef.current.add(refreshTimer);
      } finally {
        if (gen === sessionGenRef.current) {
          setSendingAction(false);
        }
      }
    },
    [target, phase, sessionId, fetchFrame],
  );

  sendActionRef.current = sendAction;

  const triggerCursorPulse = useCallback((uiX: number, uiY: number) => {
    setCursorPulse({ x: uiX, y: uiY });
    if (cursorPulseTimerRef.current !== null) {
      window.clearTimeout(cursorPulseTimerRef.current);
    }
    cursorPulseTimerRef.current = window.setTimeout(() => {
      cursorPulseTimerRef.current = null;
      setCursorPulse(null);
    }, 320);
  }, []);

  const computeNormalizedCoords = (
    e: ReactMouseEvent<HTMLElement> | ReactWheelEvent<HTMLElement>,
  ): { x: number; y: number; uiX: number; uiY: number } | null => {
    const mediaEl = isRtcVideoActive ? videoRef.current : imgRef.current;
    if (!mediaEl) return null;
    const rect = mediaEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const mediaW =
      mediaEl instanceof HTMLVideoElement ? mediaEl.videoWidth : mediaEl.naturalWidth;
    const mediaH =
      mediaEl instanceof HTMLVideoElement ? mediaEl.videoHeight : mediaEl.naturalHeight;
    if (mediaW <= 0 || mediaH <= 0) return null;

    const scale = Math.min(rect.width / mediaW, rect.height / mediaH);
    const renderedW = mediaW * scale;
    const renderedH = mediaH * scale;
    const offsetX = (rect.width - renderedW) / 2;
    const offsetY = (rect.height - renderedH) / 2;

    const relX = e.clientX - (rect.left + offsetX);
    const relY = e.clientY - (rect.top + offsetY);
    if (relX < 0 || relX > renderedW || relY < 0 || relY > renderedH) {
      return null;
    }

    const x = Math.max(0, Math.min(1, relX / renderedW));
    const y = Math.max(0, Math.min(1, relY / renderedH));
    const uiX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const uiY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y, uiX, uiY };
  };

  const handleScreenClick = (e: ReactMouseEvent<HTMLElement>) => {
    viewportRef.current?.focus();
    if (e.detail >= 2) {
      if (singleClickTimerRef.current !== null) {
        window.clearTimeout(singleClickTimerRef.current);
        singleClickTimerRef.current = null;
      }
      return;
    }
    const coords = computeNormalizedCoords(e);
    if (!coords) return;
    if (singleClickTimerRef.current !== null) {
      window.clearTimeout(singleClickTimerRef.current);
    }
    const gen = sessionGenRef.current;
    singleClickTimerRef.current = window.setTimeout(() => {
      singleClickTimerRef.current = null;
      if (gen !== sessionGenRef.current) return;
      triggerCursorPulse(coords.uiX, coords.uiY);
      void sendActionRef.current({ action: "click", x: coords.x, y: coords.y, button: "left" });
    }, 220);
  };

  const handleScreenDoubleClick = (e: ReactMouseEvent<HTMLElement>) => {
    if (singleClickTimerRef.current !== null) {
      window.clearTimeout(singleClickTimerRef.current);
      singleClickTimerRef.current = null;
    }
    viewportRef.current?.focus();
    const coords = computeNormalizedCoords(e);
    if (!coords) return;
    triggerCursorPulse(coords.uiX, coords.uiY);
    void sendAction({ action: "click", x: coords.x, y: coords.y, button: "double" });
  };

  const handleScreenContextMenu = (e: ReactMouseEvent<HTMLElement>) => {
    e.preventDefault();
    if (singleClickTimerRef.current !== null) {
      window.clearTimeout(singleClickTimerRef.current);
      singleClickTimerRef.current = null;
    }
    viewportRef.current?.focus();
    const coords = computeNormalizedCoords(e);
    if (!coords) return;
    triggerCursorPulse(coords.uiX, coords.uiY);
    void sendAction({ action: "click", x: coords.x, y: coords.y, button: "right" });
  };

  const handleScreenWheel = (e: ReactWheelEvent<HTMLElement>) => {
    const coords = computeNormalizedCoords(e);
    if (!coords) return;
    const acc = wheelAccumRef.current;
    acc.dx += -e.deltaX;
    acc.dy += -e.deltaY;
    acc.x = Math.max(0, Math.min(1, coords.x));
    acc.y = Math.max(0, Math.min(1, coords.y));

    if (acc.timer === null) {
      acc.timer = window.setTimeout(() => {
        const current = wheelAccumRef.current;
        current.timer = null;
        const rawDx = current.dx;
        const rawDy = current.dy;
        const x = current.x;
        const y = current.y;
        current.dx = 0;
        current.dy = 0;

        const dx =
          Math.abs(rawDx) >= 2 ? Math.max(-480, Math.min(480, Math.round(rawDx))) : 0;
        const dy =
          Math.abs(rawDy) >= 2 ? Math.max(-480, Math.min(480, Math.round(rawDy))) : 0;
        if (dx === 0 && dy === 0) return;
        void sendActionRef.current({ action: "scroll", dx, dy, x, y });
      }, 45);
    }
  };

  const handleViewportKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (phase !== "active") return;
    if (e.key === "Escape" && e.shiftKey) {
      e.preventDefault();
      handleClose();
      return;
    }
    const actionPayload = mapKeyEventToAction(e);
    if (!actionPayload) return;
    e.preventDefault();
    e.stopPropagation();
    void sendAction(actionPayload);
  };

  const handleSendText = () => {
    const val = textDraft;
    if (!val) return;
    setTextDraft("");
    void sendAction({ action: "type_text", text: val });
  };

  if (!target || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="tp-modal-backdrop fixed inset-0 z-[9700] flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.48)", backdropFilter: "blur(4px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={headerTitle}
        className="flex h-[min(90vh,860px)] w-[min(94vw,1180px)] flex-col overflow-hidden rounded-[16px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-popover)",
          color: "var(--ink-primary)",
        }}
      >
        {/* Top Toolbar */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Monitor size={15} strokeWidth={1.75} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
              {headerTitle}
            </span>
            <span
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px]"
              style={{
                background: "var(--bg-subtle)",
                color:
                  phase === "active"
                    ? "var(--status-online)"
                    : phase === "pending" || phase === "connecting"
                      ? "var(--status-warning)"
                      : "var(--ink-tertiary)",
              }}
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  (phase === "active" || phase === "pending") && "animate-pulse",
                )}
                style={{
                  background:
                    phase === "active"
                      ? "var(--status-online)"
                      : phase === "pending" || phase === "connecting"
                        ? "var(--status-warning)"
                        : "var(--ink-muted)",
                }}
              />
              <span className="tabular-nums">
                {phase === "active"
                  ? isRtcVideoActive
                    ? `WebRTC · ${rtcFps}fps`
                    : rtcState === "fallback"
                      ? "JPEG 兜底"
                      : wsConnected
                        ? "极速直连"
                        : "已连接"
                  : phase === "pending"
                    ? "等待对方同意"
                    : phase === "connecting"
                      ? "连接中"
                      : phase === "denied"
                        ? "已拒绝"
                        : phase === "ended"
                          ? "已断开"
                          : "连接失败"}
              </span>
            </span>
            {lastUpdatedAt && phase === "active" && viewportFocused ? (
              <span className="hidden text-[11px] text-[var(--ink-muted)] sm:inline">
                键盘直通已激活
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {phase === "active" ? (
              <>
                <div
                  role="group"
                  aria-label="画质档位"
                  className="inline-flex h-[26px] items-center rounded-full p-0.5"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {QUALITY_PRESET_OPTIONS.map((opt) => {
                    const active = qualityPreset === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => handleSelectQuality(opt.id)}
                        className={cn(
                          "tp-press inline-flex h-[21px] items-center rounded-full px-2 text-[11px] transition-colors cursor-pointer",
                          active
                            ? "font-medium text-[var(--ink-primary)]"
                            : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                        )}
                        style={{
                          background: active ? "var(--bg-elevated)" : "transparent",
                          boxShadow: active ? "var(--shadow-xs)" : "none",
                          border: "none",
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => setAutoRefresh((v) => !v)}
                  className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {autoRefresh ? <Pause size={11} /> : <Play size={11} />}
                  <span>{autoRefresh ? "暂停画面" : "恢复画面"}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void fetchFrame()}
                  className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <RefreshCw size={11} />
                  <span>刷新</span>
                </button>
              </>
            ) : null}

            <button
              type="button"
              onClick={handleClose}
              className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium cursor-pointer"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                color: "var(--status-danger)",
              }}
            >
              <X size={12} />
              <span>{isPeer && phase === "active" ? "断开控制" : "关闭"}</span>
            </button>
          </div>
        </div>

        {/* Screen Canvas Stage (Focusable for Direct Keyboard Pass-Through) */}
        <div
          ref={viewportRef}
          tabIndex={phase === "active" ? 0 : -1}
          onKeyDown={handleViewportKeyDown}
          onFocus={() => setViewportFocused(true)}
          onBlur={() => setViewportFocused(false)}
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4 outline-none"
          style={{ background: "var(--bg-canvas)" }}
        >
          {phase === "connecting" || phase === "pending" ? (
            <div className="flex flex-col items-center gap-3 text-center">
              <Loader2 size={22} className="animate-spin text-[var(--ink-secondary)]" />
              <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                {phase === "pending" ? "等待对方同意…" : "正在建立端到端控制通道…"}
              </div>
              <div className="max-w-[360px] text-[12px] text-[var(--ink-tertiary)]">
                {phase === "pending"
                  ? `已向 ${target.mode === "peer" ? target.friendName : "对方"} 发送远程控制请求，对方点击同意后将立即展示实时屏幕。`
                  : "通过 Iroh P2P 加密直连通道握手，无需中转服务器。"}
              </div>
            </div>
          ) : phase === "denied" || phase === "ended" || phase === "error" ? (
            <div className="flex flex-col items-center gap-2.5 px-6 text-center">
              <AlertCircle size={22} className="text-[var(--ink-muted)]" />
              <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                {phase === "denied"
                  ? "对方拒绝了远程控制"
                  : phase === "ended"
                    ? "远程控制已断开"
                    : "无法连接远程屏幕"}
              </div>
              {errorMsg ? (
                <div className="max-w-[400px] text-[12px] text-[var(--ink-tertiary)]">
                  {errorMsg}
                </div>
              ) : null}
            </div>
          ) : (
            <>
              {rtcStream ? (
                <div
                  aria-hidden={!isRtcVideoActive}
                  className={
                    isRtcVideoActive
                      ? "relative flex max-h-full max-w-full items-center justify-center"
                      : "pointer-events-none absolute h-px w-px overflow-hidden opacity-0"
                  }
                >
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    onLoadedData={handleRtcVideoReady}
                    onPlaying={handleRtcVideoReady}
                    onError={handleRtcVideoError}
                    onClick={handleScreenClick}
                    onDoubleClick={handleScreenDoubleClick}
                    onContextMenu={handleScreenContextMenu}
                    onWheel={handleScreenWheel}
                    className="block max-h-[calc(90vh-140px)] max-w-full select-none rounded-[10px] object-contain cursor-default"
                    style={{
                      border: viewportFocused
                        ? "1px solid color-mix(in srgb, var(--ink-primary) 32%, transparent)"
                        : "0.5px solid var(--edge-strong)",
                      boxShadow: "var(--shadow-float)",
                    }}
                  />
                  {isRtcVideoActive && cursorPulse ? (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--ink-primary)] opacity-80 animate-ping"
                      style={{
                        left: `${cursorPulse.x * 100}%`,
                        top: `${cursorPulse.y * 100}%`,
                      }}
                    />
                  ) : null}
                </div>
              ) : null}

              {!isRtcVideoActive ? (
                screenUrl ? (
                  <div className="relative flex max-h-full max-w-full items-center justify-center">
                    <img
                      ref={imgRef}
                      src={screenUrl}
                      alt={headerTitle}
                      draggable={false}
                      onLoad={handleImgLoad}
                      onClick={handleScreenClick}
                      onDoubleClick={handleScreenDoubleClick}
                      onContextMenu={handleScreenContextMenu}
                      onWheel={handleScreenWheel}
                      className="block max-h-[calc(90vh-140px)] max-w-full select-none rounded-[10px] object-contain cursor-default"
                      style={{
                        border: viewportFocused
                          ? "1px solid color-mix(in srgb, var(--ink-primary) 32%, transparent)"
                          : "0.5px solid var(--edge-strong)",
                        boxShadow: "var(--shadow-float)",
                      }}
                    />
                    {cursorPulse ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--ink-primary)] opacity-80 animate-ping"
                        style={{
                          left: `${cursorPulse.x * 100}%`,
                          top: `${cursorPulse.y * 100}%`,
                        }}
                      />
                    ) : null}
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2.5 text-[12.5px] text-[var(--ink-tertiary)]">
                    <Loader2 size={18} className="animate-spin text-[var(--ink-muted)]" />
                    <span>正在加载屏幕画面…</span>
                    {errorMsg ? (
                      <span className="max-w-[420px] text-center text-[11.5px] text-[var(--status-danger)]">
                        {errorMsg}
                      </span>
                    ) : null}
                  </div>
                )
              ) : null}
            </>
          )}

          {errorMsg && phase === "active" && (screenUrl || isRtcVideoActive) ? (
            <div
              className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full px-3 py-1 text-[11.5px]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                color: "var(--status-danger)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              {errorMsg}
            </div>
          ) : null}
        </div>

        {/* Minimal Bottom Bar: Direct Control Hint + Optional Collapsible IME/Paste Input */}
        {phase === "active" ? (
          <div
            className="flex shrink-0 items-center justify-between gap-2 px-4 py-2"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            {imeOpen ? (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Keyboard size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                <input
                  ref={imeInputRef}
                  value={textDraft}
                  onChange={(e) => setTextDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      handleSendText();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setImeOpen(false);
                      viewportRef.current?.focus();
                    }
                  }}
                  placeholder="中文输入法 / 粘贴文本，按 Enter 发送…"
                  className="h-[28px] min-w-0 flex-1 rounded-[8px] px-2.5 text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                  style={{
                    background: "var(--bg-canvas)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                />
                <button
                  type="button"
                  disabled={!textDraft || sendingAction}
                  onClick={handleSendText}
                  className="tp-press inline-flex h-[28px] items-center gap-1 rounded-[8px] border-0 px-2.5 text-[11.5px] font-medium cursor-pointer disabled:opacity-45"
                  style={{
                    background: "var(--ink-primary)",
                    color: "var(--bg-canvas)",
                  }}
                >
                  <CornerDownLeft size={11} />
                  <span>发送</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImeOpen(false);
                    viewportRef.current?.focus();
                  }}
                  className="tp-press inline-flex h-[28px] items-center rounded-[8px] px-2 text-[11.5px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{ background: "transparent", border: "none" }}
                >
                  收起
                </button>
              </div>
            ) : (
              <>
                <span className="truncate text-[11.5px] text-[var(--ink-muted)]">
                  左键 / 双击 / 右键 / 滚轮与键盘直通 · Shift+Esc 退出
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setImeOpen(true);
                    window.setTimeout(() => imeInputRef.current?.focus(), 0);
                  }}
                  className="tp-press inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Keyboard size={12} />
                  <span>中文 / 粘贴输入</span>
                </button>
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
