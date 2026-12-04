import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Friend } from "@3pace/shared";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Coffee,
  CornerDownLeft,
  Keyboard,
  Loader2,
  Lock,
  Monitor,
  MousePointer2,
  Power,
  RefreshCw,
  Send,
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
  onClose: () => void;
}

const HOTKEY_SHORTCUTS: ReadonlyArray<{ label: string; keys: string }> = [
  { label: "Esc", keys: "escape" },
  { label: "退格", keys: "backspace" },
  { label: "回车", keys: "return" },
  { label: "空格", keys: "space" },
  { label: "⌘C", keys: "cmd+c" },
  { label: "⌘V", keys: "cmd+v" },
  { label: "⌘Z", keys: "cmd+z" },
  { label: "⌘W", keys: "cmd+w" },
  { label: "⌘Tab", keys: "cmd+tab" },
];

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

export function RemoteControlSheet({ apiBase, api, friends = [], onClose }: RemoteControlSheetProps) {
  const [nativeConfig, setNativeConfig] = useState<ThreePaceNativeConfig>(() => getNativeConfig() ?? {});

  // Eligible online accepted friends for peer remote control
  const onlineFriends = useMemo(
    () => friends.filter((f) => !f.removedByPeer && f.status === "online"),
    [friends],
  );
  const [selectedTarget, setSelectedTarget] = useState<"self" | string>("self");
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
  const [clickMode, setClickMode] = useState<"left" | "double" | "right">("left");

  // Exact display/image aspect ratio so tap coordinates map 1:1 with zero letterboxing drift
  const [displayAspect, setDisplayAspect] = useState<number>(16 / 10);
  const screenStageRef = useRef<HTMLDivElement | null>(null);

  // Normalized virtual cursor (0..1, 0..1)
  const [cursor, setCursor] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const cursorRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const [clickPulse, setClickPulse] = useState(false);
  const padDragRef = useRef<{ lastX: number; lastY: number; moved: boolean } | null>(null);
  const lastTouchTapAtRef = useRef<number>(0);

  // Keyboard & hotkeys bar
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [textDraft, setTextDraft] = useState("");
  const keyboardInputRef = useRef<HTMLInputElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const screenInFlightRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const updateCursor = useCallback((next: { x: number; y: number }) => {
    const clamped = {
      x: Math.max(0, Math.min(1, next.x)),
      y: Math.max(0, Math.min(1, next.y)),
    };
    cursorRef.current = clamped;
    setCursor(clamped);
  }, []);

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
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
      void endActivePeerSession();
    };
  }, [endActivePeerSession]);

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
          data = await api.fetchPeerRemoteControlScreen(friendId, sessionId, 960);
        } else {
          const qs = new URLSearchParams({ sessionId, width: "960" });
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
        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
          blobUrlRef.current = null;
        }
        setScreenBlobUrl(`data:${mime};base64,${data.base64}`);
        setScreenError(null);
      } catch {
        setScreenError({ code: "network_error", message: "无法获取好友屏幕画面" });
      } finally {
        screenInFlightRef.current = false;
        setScreenLoading(false);
      }
    },
    [api, buildUrl],
  );

  const startPeerRequest = useCallback(
    async (friendId: string) => {
      await endActivePeerSession();
      setPeerSessionId(null);
      setPeerError(null);
      setScreenError(null);
      setActionError(null);
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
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
    [api, buildUrl, endActivePeerSession, fetchPeerScreen],
  );

  const handleSelectTarget = useCallback(
    (nextTarget: "self" | string) => {
      if (nextTarget === selectedTarget) return;
      setSelectedTarget(nextTarget);
      if (nextTarget === "self") {
        void endActivePeerSession();
        setPeerSessionId(null);
        setPeerState("idle");
        setPeerError(null);
        setScreenError(null);
        setActionError(null);
        setScreenBlobUrl(null);
      } else {
        void startPeerRequest(nextTarget);
      }
    },
    [selectedTarget, endActivePeerSession, startPeerRequest],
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

  // Auto-refresh peer screen while active
  useEffect(() => {
    if (selectedTarget === "self" || peerState !== "active" || !peerSessionId) return;
    void fetchPeerScreen(selectedTarget, peerSessionId);
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void fetchPeerScreen(selectedTarget, peerSessionId);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [selectedTarget, peerState, peerSessionId, autoRefresh, fetchPeerScreen]);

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
    const url = buildUrl(`/api/remote-control/screen?width=960&t=${Date.now()}`, true);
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
      const nextUrl = URL.createObjectURL(blob);
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = nextUrl;
      setScreenBlobUrl(nextUrl);
      setScreenError(null);
    } catch {
      setScreenError({
        code: "network_error",
        message: "无法获取 Mac 屏幕画面，请检查连接后重试",
      });
    } finally {
      screenInFlightRef.current = false;
      setScreenLoading(false);
    }
  }, [buildUrl]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    if (selectedTarget !== "self") return;
    if (!status?.enabled) return;
    let cancelled = false;
    let timer: number | null = null;
    const loop = async () => {
      const started = Date.now();
      await fetchScreen();
      if (cancelled || !autoRefresh) return;
      const elapsed = Date.now() - started;
      // Adaptive cadence: ~420ms gap on fast LAN (~2-3 FPS), backs off gracefully on slow WAN
      const nextDelay = Math.max(360, Math.min(1400, elapsed < 250 ? 380 : elapsed));
      timer = window.setTimeout(() => {
        void loop();
      }, nextDelay);
    };
    void loop();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [selectedTarget, status?.enabled, autoRefresh, fetchScreen]);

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
      // Peer computer remote control action forwarding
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
            window.setTimeout(() => void fetchPeerScreen(selectedTarget, peerSessionId), 260);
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
    [selectedTarget, peerSessionId, peerState, api, buildUrl, fetchScreen, fetchPeerScreen, showToast],
  );

  const triggerClickAt = useCallback(
    (x: number, y: number, modeOverride?: "left" | "double" | "right") => {
      const btn = modeOverride ?? clickMode;
      setClickPulse(true);
      window.setTimeout(() => setClickPulse(false), 280);
      void runAction({ action: "click", x, y, button: btn }, true);
    },
    [clickMode, runAction],
  );

  const handleScreenStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const stageEl = screenStageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    updateCursor({ x, y });
    triggerClickAt(x, y);
  };

  const openKeyboard = () => {
    setKeyboardOpen((prev) => {
      const next = !prev;
      if (next) window.setTimeout(() => keyboardInputRef.current?.focus(), 40);
      return next;
    });
  };

  const sendDraftText = () => {
    const val = textDraft;
    if (!val) return;
    setTextDraft("");
    void runAction({ action: "type_text", text: val }, true);
  };

  const sendHotkey = (keys: string) => {
    void runAction({ action: "hotkey", keys }, true);
  };

  const isPeerMode = selectedTarget !== "self";
  const isControlReady = isPeerMode ? peerState === "active" : Boolean(status?.enabled);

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
                  {autoRefresh ? "实时" : "暂停"}
                </button>
                {!isPeerMode && status && (
                  <button
                    type="button"
                    onClick={() =>
                      void runAction({
                        action: "toggle_caffeinate",
                        active: !status.caffeinateActive,
                      })
                    }
                    aria-label="防休眠"
                    className="tp-tap"
                    style={{
                      width: 30,
                      minWidth: 30,
                      height: 30,
                      minHeight: 30,
                      borderRadius: 999,
                      border: "none",
                      background: status.caffeinateActive ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: status.caffeinateActive ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                    }}
                  >
                    <Coffee size={13.5} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (isPeerMode && peerSessionId) {
                      void fetchPeerScreen(selectedTarget, peerSessionId);
                    } else {
                      void fetchScreen();
                    }
                  }}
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
                {!isPeerMode && (
                  <button
                    type="button"
                    onClick={() => void runAction({ action: "lock_screen" })}
                    aria-label="锁屏"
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
                    <Lock size={13.5} />
                  </button>
                )}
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
                }}
              >
                {screenBlobUrl ? (
                  <div
                    ref={screenStageRef}
                    onClick={handleScreenStageClick}
                    style={{
                      position: "relative",
                      width: "100%",
                      aspectRatio: String(displayAspect),
                      maxHeight: "34vh",
                      maxWidth: `calc(34vh * ${displayAspect})`,
                      cursor: "crosshair",
                      overflow: "hidden",
                    }}
                  >
                    <img
                      src={screenBlobUrl}
                      alt="Mac 屏幕"
                      draggable={false}
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                          const nextAspect = img.naturalWidth / img.naturalHeight;
                          if (Math.abs(nextAspect - displayAspect) > 0.01) {
                            setDisplayAspect(nextAspect);
                          }
                        }
                      }}
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "fill",
                        display: "block",
                        userSelect: "none",
                      }}
                    />

                    {/* Virtual Cursor Overlay (aligned 1:1 to screenStageRef) */}
                    <div
                      style={{
                        position: "absolute",
                        left: `${cursor.x * 100}%`,
                        top: `${cursor.y * 100}%`,
                        transform: `translate(-2px, -2px) scale(${clickPulse ? 1.25 : 1})`,
                        transition: "transform 120ms ease",
                        pointerEvents: "none",
                        filter: "drop-shadow(0 1px 3px rgba(0,0,0,0.65))",
                      }}
                    >
                      <MousePointer2 size={18} fill="#FFFFFF" color="#111315" strokeWidth={1.8} />
                    </div>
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

              {/* 2. Precision Trackpad (slide to move cursor, tap to click without duplicate synthetic click) */}
              <div
                onTouchStart={(e) => {
                  const t = e.touches[0];
                  if (!t) return;
                  padDragRef.current = { lastX: t.clientX, lastY: t.clientY, moved: false };
                }}
                onTouchMove={(e) => {
                  const t = e.touches[0];
                  const state = padDragRef.current;
                  if (!t || !state) return;
                  const dx = t.clientX - state.lastX;
                  const dy = t.clientY - state.lastY;
                  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) state.moved = true;
                  state.lastX = t.clientX;
                  state.lastY = t.clientY;
                  updateCursor({
                    x: cursorRef.current.x + dx / 260,
                    y: cursorRef.current.y + dy / 170,
                  });
                }}
                onTouchEnd={() => {
                  const state = padDragRef.current;
                  padDragRef.current = null;
                  lastTouchTapAtRef.current = Date.now();
                  if (state && !state.moved) {
                    triggerClickAt(cursorRef.current.x, cursorRef.current.y);
                  }
                }}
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
                <MousePointer2 size={20} style={{ color: "var(--m-ink-3)", opacity: 0.6 }} />
                <span style={{ fontSize: 12.5, color: "var(--m-ink-3)", fontWeight: 500 }}>
                  滑动移动光标 · 轻点{clickMode === "left" ? "单击" : clickMode === "double" ? "双击" : "右键"}
                </span>
              </div>

              {/* 3. Quick Hotkeys Row */}
              <div
                className="tp-no-scrollbar"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  overflowX: "auto",
                  flexShrink: 0,
                }}
              >
                {HOTKEY_SHORTCUTS.map((hk) => (
                  <button
                    key={hk.keys}
                    type="button"
                    onClick={() => sendHotkey(hk.keys)}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      padding: "0 10px",
                      borderRadius: 9,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink-2)",
                      fontSize: 11.5,
                      fontWeight: 500,
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    {hk.label}
                  </button>
                ))}
              </div>

              {/* 4. Minimal Bottom Bar: Click Mode + Scroll + Keyboard Trigger */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexShrink: 0 }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  {(["left", "double", "right"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setClickMode(m)}
                      style={{
                        height: 34,
                        padding: "0 11px",
                        borderRadius: 11,
                        border: "none",
                        background: clickMode === m ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                        color: clickMode === m ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                        fontSize: 12,
                        fontWeight: 500,
                        cursor: "pointer",
                      }}
                    >
                      {m === "left" ? "单击" : m === "double" ? "双击" : "右键"}
                    </button>
                  ))}
                </div>

                <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    aria-label="上滚"
                    onClick={() => void runAction({ action: "scroll", dy: 300 }, true)}
                    className="tp-tap"
                    style={{
                      width: 34,
                      minWidth: 34,
                      height: 34,
                      minHeight: 34,
                      borderRadius: 11,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                    }}
                  >
                    <ArrowUp size={15} />
                  </button>
                  <button
                    type="button"
                    aria-label="下滚"
                    onClick={() => void runAction({ action: "scroll", dy: -300 }, true)}
                    className="tp-tap"
                    style={{
                      width: 34,
                      minWidth: 34,
                      height: 34,
                      minHeight: 34,
                      borderRadius: 11,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                    }}
                  >
                    <ArrowDown size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={openKeyboard}
                    className="tp-tap"
                    style={{
                      height: 34,
                      minHeight: 34,
                      padding: "0 13px",
                      borderRadius: 11,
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
                </div>
              </div>

              {/* 5. Native Keyboard Input Row */}
              {keyboardOpen && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                  <input
                    ref={keyboardInputRef}
                    value={textDraft}
                    onChange={(e) => setTextDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (textDraft) sendDraftText();
                        else sendHotkey("return");
                      }
                    }}
                    placeholder="输入内容直接发送到 Mac…"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      height: 40,
                      borderRadius: 12,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      padding: "0 12px",
                      fontSize: 14,
                      outline: "none",
                    }}
                  />
                  <button
                    type="button"
                    aria-label="发送回车"
                    onClick={() => sendHotkey("return")}
                    className="tp-tap"
                    style={{
                      width: 40,
                      minWidth: 40,
                      height: 40,
                      minHeight: 40,
                      borderRadius: 12,
                      border: "none",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                    }}
                  >
                    <CornerDownLeft size={15} />
                  </button>
                  <button
                    type="button"
                    disabled={!textDraft}
                    onClick={sendDraftText}
                    className="tp-tap"
                    style={{
                      width: 40,
                      minWidth: 40,
                      height: 40,
                      minHeight: 40,
                      borderRadius: 12,
                      border: "none",
                      background: textDraft ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: textDraft ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                    }}
                  >
                    <Send size={15} />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </SwipeBackScreen>
  );
}
