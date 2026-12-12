import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  BrowserProfileInfo,
  LiveBrowserScreenshotResponse,
  LiveBrowserStatusResponse,
} from "@3pace/shared";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  CornerDownLeft,
  Delete,
  Globe,
  Hand,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Send,
  X,
} from "lucide-react";
import { getAuthHeaders, type MobileApiClient, type MobileBrowserActionPayload } from "../api.ts";

export type LiveBrowserDriver = "ai" | "human" | "idle";

export interface PublicHandoffSnapshotDto {
  sessionId: string;
  roomId: string;
  stepIndex: number;
  nextAction: {
    tool: string;
    summary: string;
  };
  reason: string;
  takenAt: number;
}

export interface PublicHandoffStatusDto {
  sessionId: string;
  roomId: string;
  driver: LiveBrowserDriver;
  since: number;
  snapshot: PublicHandoffSnapshotDto | null;
}

export interface LiveFrameResponseDto {
  ok: boolean;
  running?: boolean;
  dataUrl?: string | null;
  url?: string;
  title?: string;
  width?: number;
  height?: number;
  driver?: LiveBrowserDriver;
  sessionId?: string | null;
  activeBotName?: string | null;
  handoff?: PublicHandoffStatusDto | null;
  updatedAt?: number;
  error?: string;
}

interface HandbackResponseDto {
  ok: boolean;
  error?: string;
  code?: string;
  result?: {
    ok: boolean;
    verificationPassed: boolean;
    actionAuthorized: boolean;
    requiresApproval: boolean;
    failures: string[];
    precondition?: {
      state: string;
      signal: string;
    };
    driver: LiveBrowserDriver;
  };
}

function formatHandbackFeedback(res: HandbackResponseDto): string {
  if (!res.ok) {
    return res.error || "交还给 AI 失败，请重试";
  }
  const r = res.result;
  if (!r) return "交还给 AI 失败";
  if (r.ok) {
    if (r.requiresApproval) {
      return "已交还给 AI，下一步涉及敏感操作，需在聊天中确认";
    }
    return "已验证通过，控制权已交还给 AI";
  }
  const preState = r.precondition?.state;
  if (preState === "captcha_required") {
    return "页面仍存在人机验证/验证码，请完成后再交还给 AI";
  }
  if (preState === "session_expired") {
    return "页面仍处于登录或会话失效状态，请完成登录后再交还";
  }
  if (preState === "load_failed") {
    return "当前页面加载异常，请刷新或恢复页面后再交还";
  }
  const failures = Array.isArray(r.failures) ? r.failures : [];
  if (failures.includes("dom_inspection_unavailable")) {
    return "页面尚未满足目标元素条件，请确认操作完成后重试";
  }
  if (failures.some((f) => f === "urlPattern" || f === "expectedUrlPattern")) {
    return "当前页面网址尚未到达预期目标页，请继续操作后再交还";
  }
  if (failures.includes("titleIncludes")) {
    return "当前页面标题未满足预期条件，请确认后再交还";
  }
  if (failures.length > 0) {
    return `校验未通过：${failures.join("、")}`;
  }
  return "尚未满足交还条件，请完成当前页面操作后再试";
}

export interface MobileBrowserScreenSheetProps {
  open: boolean;
  roomId: string;
  roomTitle?: string;
  api: MobileApiClient;
  onClose: () => void;
  onDriverChange?: (driver: LiveBrowserDriver) => void;
}

interface TapRipple {
  id: number;
  pctX: number;
  pctY: number;
  kind?: "left" | "right";
}

interface StageTouchState {
  mode: "idle" | "single" | "two-finger" | "long-pressed" | "cancelled";
  startX: number;
  startY: number;
  startTime: number;
  moved: boolean;
  lastTwoFingerY: number;
  pendingWheelDeltaY: number;
  lastWheelSentAt: number;
  longPressTimer: number | null;
}

const DEFAULT_VIEWPORT_W = 1280;
const DEFAULT_VIEWPORT_H = 800;
const LONG_PRESS_MS = 450;
const TAP_MAX_MOVE_PX = 10;
const TAP_MAX_DURATION_MS = 400;
const WHEEL_THROTTLE_MS = 90;

function isLandscapeViewport(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth > window.innerHeight && window.innerWidth >= 520;
}

function normalizeInputUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) || trimmed === "about:blank") {
    return trimmed;
  }
  return `https://${trimmed}`;
}

function compactTabLabel(title?: string, url?: string): string {
  const t = (title ?? "").trim();
  if (t && t !== "about:blank") return t;
  const u = (url ?? "").trim();
  if (!u || u === "about:blank") return "新标签页";
  try {
    const parsed = new URL(u);
    return parsed.hostname.replace(/^www\./, "") || u;
  } catch {
    return u;
  }
}

export function MobileBrowserScreenSheet({
  open,
  roomId,
  roomTitle,
  api,
  onClose,
  onDriverChange,
}: MobileBrowserScreenSheetProps) {
  const [status, setStatus] = useState<LiveBrowserStatusResponse | null>(null);
  const [screenshot, setScreenshot] = useState<LiveBrowserScreenshotResponse | null>(null);
  const [profiles, setProfiles] = useState<BrowserProfileInfo[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("default");

  const [driver, setDriver] = useState<LiveBrowserDriver>("idle");
  const [handoffSessionId, setHandoffSessionId] = useState<string | null>(null);
  const [handoffStatus, setHandoffStatus] = useState<PublicHandoffStatusDto | null>(null);
  const [liveTitle, setLiveTitle] = useState<string>("");
  const [liveUrl, setLiveUrl] = useState<string>("");
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffFeedback, setHandoffFeedback] = useState<{
    kind: "info" | "warn" | "success";
    text: string;
  } | null>(null);

  const [loadingInitial, setLoadingInitial] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [urlDraft, setUrlDraft] = useState("");
  const [urlFocused, setUrlFocused] = useState(false);
  const [launchUrlDraft, setLaunchUrlDraft] = useState("");
  const [typeDraft, setTypeDraft] = useState("");

  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [creatingProfile, setCreatingProfile] = useState(false);

  const [ripple, setRipple] = useState<TapRipple | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [keyboardActive, setKeyboardActive] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const hiddenKeyboardInputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const lastLandscapeRef = useRef(false);
  const lastTouchEndTimeRef = useRef(0);
  const driverRef = useRef<LiveBrowserDriver>("idle");
  const touchStateRef = useRef<StageTouchState>({
    mode: "idle",
    startX: 0,
    startY: 0,
    startTime: 0,
    moved: false,
    lastTwoFingerY: 0,
    pendingWheelDeltaY: 0,
    lastWheelSentAt: 0,
    longPressTimer: null,
  });
  const shotInFlightRef = useRef(false);
  const mountedRef = useRef(false);
  const rippleTimerRef = useRef<number | null>(null);
  const followUpTimerRef = useRef<number | null>(null);

  const updateDriver = useCallback(
    (next: LiveBrowserDriver) => {
      if (driverRef.current !== next) {
        driverRef.current = next;
        setDriver(next);
        onDriverChange?.(next);
      }
    },
    [onDriverChange],
  );

  const activeTab = useMemo(() => {
    const tabs = status?.tabs ?? [];
    return tabs.find((t) => t.active) ?? tabs[0] ?? null;
  }, [status?.tabs]);

  const activeTabId = activeTab?.id;

  const effectiveProfiles = useMemo<BrowserProfileInfo[]>(() => {
    const map = new Map<string, BrowserProfileInfo>();
    for (const p of profiles) {
      if (p?.id) map.set(p.id, p);
    }
    for (const p of status?.profiles ?? []) {
      if (p?.id && !map.has(p.id)) map.set(p.id, p);
    }
    if (map.size === 0) {
      map.set("default", { id: "default", name: "默认", builtIn: true });
    }
    return Array.from(map.values());
  }, [profiles, status?.profiles]);

  const currentProfileId = status?.profileId || selectedProfileId || effectiveProfiles[0]?.id || "default";
  const currentProfileName =
    effectiveProfiles.find((p) => p.id === currentProfileId)?.name ||
    (currentProfileId === "default" ? "默认" : currentProfileId);

  const activeBotName =
    screenshot?.activeBotName?.trim() ||
    status?.activeBotName?.trim() ||
    activeTab?.botName?.trim() ||
    null;

  const shotWidth =
    screenshot?.width && screenshot.width > 0 ? screenshot.width : DEFAULT_VIEWPORT_W;
  const shotHeight =
    screenshot?.height && screenshot.height > 0 ? screenshot.height : DEFAULT_VIEWPORT_H;

  const clearLongPressTimer = useCallback(() => {
    if (touchStateRef.current.longPressTimer !== null) {
      window.clearTimeout(touchStateRef.current.longPressTimer);
      touchStateRef.current.longPressTimer = null;
    }
  }, []);

  const focusRemoteKeyboard = useCallback(() => {
    const input = hiddenKeyboardInputRef.current;
    if (!input) return;
    try {
      input.focus({ preventScroll: true });
    } catch {
      input.focus();
    }
  }, []);

  const toggleRemoteKeyboard = useCallback(() => {
    const input = hiddenKeyboardInputRef.current;
    if (!input) return;
    if (typeof document !== "undefined" && document.activeElement === input) {
      input.blur();
    } else {
      focusRemoteKeyboard();
    }
  }, [focusRemoteKeyboard]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearLongPressTimer();
      if (rippleTimerRef.current !== null) window.clearTimeout(rippleTimerRef.current);
      if (followUpTimerRef.current !== null) window.clearTimeout(followUpTimerRef.current);
    };
  }, [clearLongPressTimer]);

  // Auto-enter fullscreen on landscape rotation (and allow toggling back anytime)
  useEffect(() => {
    if (!open) {
      setIsFullscreen(false);
      setKeyboardActive(false);
      clearLongPressTimer();
      return;
    }
    const initialLandscape = isLandscapeViewport();
    lastLandscapeRef.current = initialLandscape;
    if (initialLandscape) {
      setIsFullscreen(true);
    }

    let orientationTimer: number | null = null;
    const handleOrientationOrResize = () => {
      const nextLandscape = isLandscapeViewport();
      if (nextLandscape && !lastLandscapeRef.current) {
        setIsFullscreen(true);
      }
      lastLandscapeRef.current = nextLandscape;
    };
    const handleOrientationChange = () => {
      handleOrientationOrResize();
      if (orientationTimer !== null) window.clearTimeout(orientationTimer);
      orientationTimer = window.setTimeout(() => {
        orientationTimer = null;
        handleOrientationOrResize();
      }, 120);
    };

    window.addEventListener("resize", handleOrientationOrResize);
    window.addEventListener("orientationchange", handleOrientationChange);
    return () => {
      if (orientationTimer !== null) window.clearTimeout(orientationTimer);
      window.removeEventListener("resize", handleOrientationOrResize);
      window.removeEventListener("orientationchange", handleOrientationChange);
    };
  }, [open, clearLongPressTimer]);

  const syncUrlFromRemote = useCallback(
    (nextUrl?: string) => {
      if (!urlFocused && typeof nextUrl === "string" && nextUrl.trim()) {
        setUrlDraft(nextUrl);
      }
    },
    [urlFocused],
  );

  const refreshStatus = useCallback(async (): Promise<LiveBrowserStatusResponse | null> => {
    try {
      const next = await api.browserStatus(roomId);
      if (!mountedRef.current) return null;
      setStatus(next);
      if (next.profileId) setSelectedProfileId(next.profileId);
      if (Array.isArray(next.profiles) && next.profiles.length > 0) {
        setProfiles(next.profiles);
      }
      if (next.url) syncUrlFromRemote(next.url);
      if (next.ok) setErrorText(null);
      return next;
    } catch {
      return null;
    }
  }, [api, roomId, syncUrlFromRemote]);

  const refreshProfiles = useCallback(async () => {
    try {
      const res = await api.browserProfiles();
      if (!mountedRef.current) return;
      if (res.ok && res.profiles.length > 0) {
        setProfiles(res.profiles);
      }
    } catch {
      // ignore transient error
    }
  }, [api]);

  const refreshHandoffStatus = useCallback(async (): Promise<PublicHandoffStatusDto | null> => {
    try {
      const url = api.buildAuthedUrl(`/api/browser/handoff/status?roomId=${encodeURIComponent(roomId)}`);
      const res = await fetch(url, { headers: getAuthHeaders() });
      if (!res.ok) return null;
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: PublicHandoffStatusDto | null;
      } | null;
      if (!mountedRef.current) return null;
      const st = json?.status ?? null;
      setHandoffStatus(st);
      if (st?.sessionId) setHandoffSessionId(st.sessionId);
      if (st?.driver) updateDriver(st.driver);
      return st;
    } catch {
      return null;
    }
  }, [api, roomId, updateDriver]);

  const refreshScreenshot = useCallback(
    async (_tabIdOverride?: string) => {
      if (shotInFlightRef.current) return;
      shotInFlightRef.current = true;
      try {
        const frameUrl = api.buildAuthedUrl(
          `/api/browser/live-frame?roomId=${encodeURIComponent(roomId)}&quality=68`,
        );
        const httpRes = await fetch(frameUrl, { headers: getAuthHeaders() });
        if (!mountedRef.current) return;
        if (httpRes.ok) {
          const data = (await httpRes.json().catch(() => null)) as LiveFrameResponseDto | null;
          if (data) {
            if (data.driver) updateDriver(data.driver);
            if (data.sessionId) setHandoffSessionId(data.sessionId);
            if ("handoff" in data) setHandoffStatus(data.handoff ?? null);
            if (typeof data.url === "string" && data.url.trim()) {
              setLiveUrl(data.url);
              syncUrlFromRemote(data.url);
            }
            if (typeof data.title === "string") {
              setLiveTitle(data.title);
            }
            if (data.ok && data.dataUrl) {
              setScreenshot({
                ok: true,
                dataUrl: data.dataUrl,
                url: data.url ?? "",
                title: data.title ?? "",
                width: data.width,
                height: data.height,
                activeBotName: data.activeBotName ?? null,
              });
              setStatus((prev) =>
                prev
                  ? {
                      ...prev,
                      running: true,
                      url: data.url || prev.url,
                      title: data.title || prev.title,
                      activeBotName: data.activeBotName ?? prev.activeBotName,
                    }
                  : {
                      ok: true,
                      running: true,
                      url: data.url ?? "",
                      title: data.title ?? "",
                      tabs: [],
                      activeBotName: data.activeBotName ?? null,
                    },
              );
              setErrorText(null);
            } else if (data.error && !screenshot?.dataUrl) {
              setErrorText(data.error);
            }
            return;
          }
        }
        // Fallback to legacy screenshot endpoint if live-frame is unavailable on an older server
        const res = await api.browserScreenshot(roomId, _tabIdOverride ?? activeTabId);
        if (!mountedRef.current) return;
        if (res.ok && res.dataUrl) {
          setScreenshot(res);
          if (res.url) {
            setLiveUrl(res.url);
            syncUrlFromRemote(res.url);
          }
          if (res.title) setLiveTitle(res.title);
          setErrorText(null);
        } else if (res.error && !screenshot?.dataUrl) {
          setErrorText(res.error);
        }
      } catch {
        // ignore transient frame error
      } finally {
        shotInFlightRef.current = false;
      }
    },
    [api, roomId, activeTabId, screenshot?.dataUrl, syncUrlFromRemote, updateDriver],
  );

  const scheduleFreshCapture = useCallback(
    (tabIdOverride?: string) => {
      void refreshScreenshot(tabIdOverride);
      if (followUpTimerRef.current !== null) window.clearTimeout(followUpTimerRef.current);
      followUpTimerRef.current = window.setTimeout(() => {
        followUpTimerRef.current = null;
        if (mountedRef.current) {
          void refreshScreenshot(tabIdOverride);
        }
      }, 280);
    },
    [refreshScreenshot],
  );

  // Initial load when sheet opens or room changes; clear transient state on close
  useEffect(() => {
    if (!open) {
      setProfileMenuOpen(false);
      setHandoffFeedback(null);
      if (followUpTimerRef.current !== null) {
        window.clearTimeout(followUpTimerRef.current);
        followUpTimerRef.current = null;
      }
      return;
    }
    let cancelled = false;
    setLoadingInitial(true);
    setErrorText(null);
    setHandoffFeedback(null);
    void Promise.all([refreshStatus(), refreshProfiles(), refreshHandoffStatus()]).then(([st]) => {
      if (cancelled || !mountedRef.current) return;
      setLoadingInitial(false);
      if (st?.running) {
        if (st.url) setLiveUrl(st.url);
        if (st.title) setLiveTitle(st.title);
        const initialTabId = st.tabs.find((t) => t.active)?.id ?? st.tabs[0]?.id;
        void refreshScreenshot(initialTabId);
      } else {
        setScreenshot(null);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, roomId]);

  // Adaptive 350-600ms live-frame polling while open & running (pauses immediately on close)
  useEffect(() => {
    if (!open || !status?.running) return;
    let cancelled = false;
    let timer: number | null = null;

    const getAdaptiveIntervalMs = () => {
      const current = driverRef.current;
      return current === "human" || current === "ai" ? 380 : 580;
    };

    const tick = async () => {
      const startedAt = Date.now();
      await refreshScreenshot();
      if (cancelled) return;
      const elapsed = Date.now() - startedAt;
      const base = getAdaptiveIntervalMs();
      const nextDelay = Math.max(350, Math.min(600, base + (elapsed > 350 ? 120 : 0)));
      timer = window.setTimeout(() => {
        void tick();
      }, nextDelay);
    };

    timer = window.setTimeout(() => {
      void tick();
    }, 350);

    const statusTimer = window.setInterval(() => {
      if (!cancelled) {
        void refreshStatus();
      }
    }, 4000);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      window.clearInterval(statusTimer);
    };
  }, [open, status?.running, refreshScreenshot, refreshStatus]);

  const sendLiveHumanInput = useCallback(
    async (payload: {
      kind: "tap" | "type_text" | "scroll" | "key";
      nx?: number;
      ny?: number;
      button?: "left" | "right" | "middle";
      text?: string;
      deltaX?: number;
      deltaY?: number;
      key?: string;
    }): Promise<{ ok: boolean; focusedEditable?: boolean; error?: string }> => {
      setActionBusy(true);
      try {
        const res = await fetch(api.buildAuthedUrl("/api/browser/live-input"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify({
            roomId,
            ...(handoffSessionId ? { sessionId: handoffSessionId } : {}),
            ...(activeTabId ? { tabId: activeTabId } : {}),
            viewportWidth: shotWidth,
            viewportHeight: shotHeight,
            ...payload,
          }),
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          url?: string;
          title?: string;
          focusedEditable?: boolean;
          error?: string;
        } | null;
        if (!mountedRef.current) return { ok: false };
        if (res.ok && json?.ok) {
          if (json.url) {
            setLiveUrl(json.url);
            syncUrlFromRemote(json.url);
          }
          if (typeof json.title === "string") setLiveTitle(json.title);
          setErrorText(null);
          if (payload.kind === "tap" && json.focusedEditable === true) {
            focusRemoteKeyboard();
          }
          scheduleFreshCapture();
          return { ok: true, focusedEditable: json.focusedEditable };
        }
        const errMsg = json?.error || `操作失败 (HTTP ${res.status})`;
        setErrorText(errMsg);
        return { ok: false, error: errMsg };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (mountedRef.current) setErrorText(errMsg);
        return { ok: false, error: errMsg };
      } finally {
        if (mountedRef.current) setActionBusy(false);
      }
    },
    [
      api,
      roomId,
      handoffSessionId,
      activeTabId,
      shotWidth,
      shotHeight,
      syncUrlFromRemote,
      focusRemoteKeyboard,
      scheduleFreshCapture,
    ],
  );

  const handleTakeover = useCallback(async () => {
    if (handoffBusy) return;
    setHandoffBusy(true);
    setErrorText(null);
    setHandoffFeedback(null);
    const targetSessionId = handoffSessionId || `mobile_${roomId}`;
    try {
      const res = await fetch(api.buildAuthedUrl("/api/browser/handoff/takeover"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          sessionId: targetSessionId,
          roomId,
          reason: "user_takeover",
          nextAction: {
            tool: "browser_action",
            summary: "手机端人工接管操作",
          },
          successCriteria: {},
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        code?: string;
        status?: PublicHandoffStatusDto;
        error?: string;
      } | null;
      if (!mountedRef.current) return;
      if (res.ok && json?.ok) {
        setHandoffSessionId(json.status?.sessionId ?? targetSessionId);
        if (json.status) setHandoffStatus(json.status);
        updateDriver("human");
        setHandoffFeedback({
          kind: "info",
          text: "已接管浏览器，AI 自动化已暂停。轻点画面即可直接操作。",
        });
        scheduleFreshCapture();
      } else if (res.status === 409 && json?.code === "wrong_driver") {
        updateDriver("human");
        void refreshHandoffStatus();
      } else {
        setErrorText(json?.error || "接管操作失败，请重试");
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorText(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) setHandoffBusy(false);
    }
  }, [api, handoffBusy, handoffSessionId, roomId, updateDriver, scheduleFreshCapture, refreshHandoffStatus]);

  const handleHandback = useCallback(async () => {
    if (handoffBusy) return;
    setHandoffBusy(true);
    setErrorText(null);
    const targetSessionId = handoffSessionId || handoffStatus?.sessionId || `mobile_${roomId}`;
    const currentUrl = (liveUrl || screenshot?.url || status?.url || urlDraft || "about:blank").trim();
    const currentTitle = (liveTitle || screenshot?.title || status?.title || "").trim();
    try {
      const res = await fetch(api.buildAuthedUrl("/api/browser/handoff/handback"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          sessionId: targetSessionId,
          currentPageState: {
            url: currentUrl,
            ...(currentTitle ? { title: currentTitle } : {}),
          },
        }),
      });
      const json = (await res.json().catch(() => null)) as HandbackResponseDto | null;
      if (!mountedRef.current) return;
      if (json && json.ok && json.result) {
        updateDriver(json.result.driver);
        const msg = formatHandbackFeedback(json);
        setHandoffFeedback({
          kind: json.result.ok ? "success" : "warn",
          text: msg,
        });
        void refreshHandoffStatus();
        scheduleFreshCapture();
      } else {
        setHandoffFeedback({
          kind: "warn",
          text: json ? formatHandbackFeedback(json) : "交还给 AI 失败，请重试",
        });
      }
    } catch (err) {
      if (mountedRef.current) {
        setHandoffFeedback({
          kind: "warn",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      if (mountedRef.current) setHandoffBusy(false);
    }
  }, [
    api,
    handoffBusy,
    handoffSessionId,
    handoffStatus?.sessionId,
    roomId,
    liveUrl,
    liveTitle,
    screenshot?.url,
    screenshot?.title,
    status?.url,
    status?.title,
    urlDraft,
    updateDriver,
    refreshHandoffStatus,
    scheduleFreshCapture,
  ]);

  const dispatchAction = useCallback(
    async (
      partial: Omit<MobileBrowserActionPayload, "roomId">,
      opts?: { refreshAfter?: boolean; syncStatus?: boolean },
    ) => {
      if (driverRef.current === "human") {
        if (partial.action === "type" && typeof partial.text === "string") {
          const res = await sendLiveHumanInput({ kind: "type_text", text: partial.text });
          return {
            ok: res.ok,
            running: true,
            url: liveUrl,
            title: liveTitle,
            tabs: status?.tabs ?? [],
            ...(res.error ? { error: res.error } : {}),
          };
        }
        if (partial.action === "key" && typeof partial.key === "string") {
          const res = await sendLiveHumanInput({ kind: "key", key: partial.key });
          return {
            ok: res.ok,
            running: true,
            url: liveUrl,
            title: liveTitle,
            tabs: status?.tabs ?? [],
            ...(res.error ? { error: res.error } : {}),
          };
        }
        if (partial.action === "wheel") {
          const res = await sendLiveHumanInput({
            kind: "scroll",
            deltaY: typeof partial.deltaY === "number" ? partial.deltaY : 0,
          });
          return {
            ok: res.ok,
            running: true,
            url: liveUrl,
            title: liveTitle,
            tabs: status?.tabs ?? [],
            ...(res.error ? { error: res.error } : {}),
          };
        }
      }
      setActionBusy(true);
      try {
        const res = await api.browserAction({
          roomId,
          ...(activeTabId && !partial.tabId ? { tabId: activeTabId } : {}),
          ...partial,
        });
        if (!mountedRef.current) return res;
        if (res.ok) {
          setStatus((prev) => ({
            ...(prev ?? { ok: true, running: true, url: "", title: "", tabs: [] }),
            ...res,
            running: res.running ?? prev?.running ?? true,
            tabs: res.tabs.length > 0 ? res.tabs : prev?.tabs ?? [],
          }));
          if (res.url) {
            setLiveUrl(res.url);
            syncUrlFromRemote(res.url);
          }
          if (res.title) setLiveTitle(res.title);
          setErrorText(null);
          if (partial.action === "click" && res.focusedEditable === true) {
            focusRemoteKeyboard();
          }
          if (opts?.refreshAfter !== false) {
            const nextTabId =
              partial.action === "select_tab"
                ? partial.tabId
                : res.tabs.find((t) => t.active)?.id ?? activeTabId;
            scheduleFreshCapture(nextTabId);
          }
          if (opts?.syncStatus) {
            void refreshStatus();
          }
        } else if (res.error) {
          setErrorText(res.error);
        }
        return res;
      } finally {
        if (mountedRef.current) setActionBusy(false);
      }
    },
    [
      api,
      roomId,
      activeTabId,
      liveUrl,
      liveTitle,
      status?.tabs,
      sendLiveHumanInput,
      scheduleFreshCapture,
      refreshStatus,
      syncUrlFromRemote,
      focusRemoteKeyboard,
    ],
  );

  const handleLaunch = async () => {
    if (launching) return;
    setLaunching(true);
    setErrorText(null);
    try {
      const normalized = normalizeInputUrl(launchUrlDraft);
      const res = await api.browserLaunch(normalized || undefined, roomId, currentProfileId);
      if (!mountedRef.current) return;
      setStatus(res);
      if (res.ok && res.running) {
        if (res.url) setUrlDraft(res.url);
        const firstTab = res.tabs.find((t) => t.active)?.id ?? res.tabs[0]?.id;
        scheduleFreshCapture(firstTab);
      } else {
        setErrorText(res.error || "启动电脑后台浏览器失败，请确认宿主机已在线");
      }
    } finally {
      if (mountedRef.current) setLaunching(false);
    }
  };

  const handleNavigateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = normalizeInputUrl(urlDraft);
    if (!target) return;
    setUrlDraft(target);
    setActionBusy(true);
    setErrorText(null);
    try {
      const res = await api.browserNavigate(target, roomId, activeTabId);
      if (!mountedRef.current) return;
      if (res.ok) {
        setStatus((prev) => ({
          ...(prev ?? { ok: true, running: true, url: target, title: "", tabs: [] }),
          ...res,
          running: true,
        }));
        scheduleFreshCapture(activeTabId);
      } else {
        setErrorText(res.error || "打开网址失败");
      }
    } finally {
      if (mountedRef.current) setActionBusy(false);
    }
  };

  const triggerCanvasClick = useCallback(
    (clientX: number, clientY: number, button: "left" | "right" = "left") => {
      const stageEl = stageRef.current;
      if (!stageEl || !status?.running) return;
      const rect = stageEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const normX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const normY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const x = Math.round(normX * shotWidth);
      const y = Math.round(normY * shotHeight);

      const nextRipple: TapRipple = {
        id: Date.now(),
        pctX: normX * 100,
        pctY: normY * 100,
        kind: button,
      };
      setRipple(nextRipple);
      if (rippleTimerRef.current !== null) window.clearTimeout(rippleTimerRef.current);
      rippleTimerRef.current = window.setTimeout(() => {
        setRipple(null);
        rippleTimerRef.current = null;
      }, button === "right" ? 560 : 420);

      if (driverRef.current === "human") {
        void sendLiveHumanInput({
          kind: "tap",
          nx: normX,
          ny: normY,
          button,
        });
        return;
      }

      if (driverRef.current === "ai") {
        setHandoffFeedback({
          kind: "info",
          text: "当前由 AI 自动执行中，请先点击下方「接管操作」后再操作页面",
        });
        return;
      }

      void dispatchAction({
        action: "click",
        x,
        y,
        ...(button === "right" ? { button: "right" as const } : {}),
      });
    },
    [status?.running, shotWidth, shotHeight, sendLiveHumanInput, dispatchAction],
  );

  const handleStageTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!status?.running) return;
    const st = touchStateRef.current;

    if (e.touches.length === 1) {
      clearLongPressTimer();
      const t = e.touches[0]!;
      st.mode = "single";
      st.startX = t.clientX;
      st.startY = t.clientY;
      st.startTime = Date.now();
      st.moved = false;
      st.longPressTimer = window.setTimeout(() => {
        st.longPressTimer = null;
        if (st.mode === "single" && !st.moved && mountedRef.current) {
          st.mode = "long-pressed";
          try {
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              navigator.vibrate(15);
            }
          } catch {
            // ignore unsupported vibration
          }
          triggerCanvasClick(st.startX, st.startY, "right");
        }
      }, LONG_PRESS_MS);
    } else if (e.touches.length >= 2) {
      clearLongPressTimer();
      const t0 = e.touches[0]!;
      const t1 = e.touches[1]!;
      st.mode = "two-finger";
      st.moved = true;
      st.lastTwoFingerY = (t0.clientY + t1.clientY) / 2;
      st.pendingWheelDeltaY = 0;
    }
  };

  const handleStageTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!status?.running) return;
    const st = touchStateRef.current;

    if (st.mode === "single" && e.touches.length === 1) {
      const t = e.touches[0]!;
      const dist = Math.hypot(t.clientX - st.startX, t.clientY - st.startY);
      if (dist >= TAP_MAX_MOVE_PX) {
        st.moved = true;
        st.mode = "cancelled";
        clearLongPressTimer();
      }
      return;
    }

    if (e.touches.length >= 2) {
      clearLongPressTimer();
      const t0 = e.touches[0]!;
      const t1 = e.touches[1]!;
      const midY = (t0.clientY + t1.clientY) / 2;

      if (st.mode !== "two-finger") {
        st.mode = "two-finger";
        st.lastTwoFingerY = midY;
        st.pendingWheelDeltaY = 0;
        return;
      }

      const dy = st.lastTwoFingerY - midY;
      st.lastTwoFingerY = midY;
      st.pendingWheelDeltaY += dy * 2.6;

      if (e.cancelable) {
        e.preventDefault();
      }

      const now = Date.now();
      if (
        now - st.lastWheelSentAt >= WHEEL_THROTTLE_MS &&
        Math.abs(st.pendingWheelDeltaY) >= 12
      ) {
        const deltaToSend = Math.round(st.pendingWheelDeltaY);
        st.pendingWheelDeltaY = 0;
        st.lastWheelSentAt = now;
        void dispatchAction({ action: "wheel", deltaY: deltaToSend });
      }
    }
  };

  const handleStageTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    clearLongPressTimer();
    lastTouchEndTimeRef.current = Date.now();
    const st = touchStateRef.current;

    if (st.mode === "single" && !st.moved && e.changedTouches.length > 0) {
      const t = e.changedTouches[0]!;
      const elapsed = Date.now() - st.startTime;
      const dist = Math.hypot(t.clientX - st.startX, t.clientY - st.startY);
      if (elapsed < TAP_MAX_DURATION_MS && dist < TAP_MAX_MOVE_PX) {
        triggerCanvasClick(t.clientX, t.clientY, "left");
      }
    } else if (st.mode === "two-finger" && Math.abs(st.pendingWheelDeltaY) >= 10) {
      const deltaToSend = Math.round(st.pendingWheelDeltaY);
      st.pendingWheelDeltaY = 0;
      st.lastWheelSentAt = Date.now();
      void dispatchAction({ action: "wheel", deltaY: deltaToSend });
    }

    if (e.touches.length === 0) {
      st.mode = "idle";
      st.moved = false;
    }
  };

  const handleStageTouchCancel = () => {
    clearLongPressTimer();
    const st = touchStateRef.current;
    st.mode = "idle";
    st.moved = false;
    st.pendingWheelDeltaY = 0;
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // Avoid double-triggering right after onTouchEnd on mobile devices
    if (Date.now() - lastTouchEndTimeRef.current < 500) return;
    triggerCanvasClick(e.clientX, e.clientY, "left");
  };

  const handleSendText = async (withEnter = false) => {
    const text = typeDraft;
    if (!text) return;
    const typeRes = await dispatchAction({ action: "type", text }, { refreshAfter: !withEnter });
    if (!typeRes?.ok) {
      return;
    }
    if (mountedRef.current) {
      setTypeDraft((prev) => (prev === text ? "" : prev));
    }
    if (withEnter) {
      await dispatchAction({ action: "key", key: "Enter" }, { refreshAfter: true });
    }
  };

  const handleSelectProfile = async (profileId: string) => {
    setSelectedProfileId(profileId);
    setProfileMenuOpen(false);
    if (status?.running) {
      await dispatchAction({ action: "set_profile", profileId }, { syncStatus: true });
    }
  };

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newProfileName.trim();
    if (!trimmed || creatingProfile) return;
    setCreatingProfile(true);
    try {
      const res = await api.browserCreateProfile(trimmed);
      if (!mountedRef.current) return;
      if (res.ok) {
        if (Array.isArray(res.profiles) && res.profiles.length > 0) {
          setProfiles(res.profiles);
        } else if (res.profile) {
          setProfiles((prev) => [...prev, res.profile!]);
        }
        setNewProfileName("");
        if (res.profile?.id) {
          await handleSelectProfile(res.profile.id);
        } else {
          void refreshProfiles();
        }
      } else {
        setErrorText("创建 Profile 失败");
      }
    } finally {
      if (mountedRef.current) setCreatingProfile(false);
    }
  };

  if (!open) return null;

  const isRunning = Boolean(status?.running);
  const canEnterFullscreen = isRunning || loadingInitial || launching;
  const tabs = status?.tabs ?? [];
  const effectiveFullscreen = isFullscreen && canEnterFullscreen;

  const hiddenKeyboardInput = (
    <input
      ref={hiddenKeyboardInputRef}
      type="text"
      inputMode="text"
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      aria-label="远程键盘输入"
      className="fixed opacity-0 pointer-events-none"
      style={{
        position: "fixed",
        left: 0,
        top: 0,
        width: 1,
        height: 1,
        opacity: 0,
        pointerEvents: "none",
        border: "none",
        padding: 0,
        margin: 0,
        fontSize: 16,
        zIndex: -1,
      }}
      onFocus={() => setKeyboardActive(true)}
      onBlur={() => setKeyboardActive(false)}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={(e) => {
        composingRef.current = false;
        const val = e.currentTarget.value;
        if (val) {
          e.currentTarget.value = "";
          void dispatchAction({ action: "type", text: val });
        }
      }}
      onChange={(e) => {
        if (composingRef.current) return;
        const val = e.currentTarget.value;
        if (val) {
          e.currentTarget.value = "";
          void dispatchAction({ action: "type", text: val });
        }
      }}
      onKeyDown={(e) => {
        if (composingRef.current) return;
        if (e.key === "Enter") {
          e.preventDefault();
          const val = e.currentTarget.value;
          if (val) {
            const inputEl = e.currentTarget;
            void dispatchAction({ action: "type", text: val }, { refreshAfter: false }).then((res) => {
              if (!res?.ok) return;
              if (inputEl.value === val) {
                inputEl.value = "";
              }
              return dispatchAction({ action: "key", key: "Enter" });
            });
          } else {
            void dispatchAction({ action: "key", key: "Enter" });
          }
        } else if (e.key === "Backspace" && !e.currentTarget.value) {
          e.preventDefault();
          void dispatchAction({ action: "key", key: "Backspace" });
        }
      }}
    />
  );

  const renderStageCanvas = (fullscreenMode: boolean) => (
    <div
      ref={stageRef}
      onTouchStart={handleStageTouchStart}
      onTouchMove={handleStageTouchMove}
      onTouchEnd={handleStageTouchEnd}
      onTouchCancel={handleStageTouchCancel}
      onClick={handleStageClick}
      onContextMenu={(e) => e.preventDefault()}
      role="button"
      tabIndex={0}
      aria-label="电脑浏览器实时画面，轻点左键、长按右键、双指滚动"
      style={
        fullscreenMode
          ? {
              position: "relative",
              width: `min(100vw, calc(100dvh * ${shotWidth} / ${shotHeight}))`,
              height: `min(100dvh, calc(100vw * ${shotHeight} / ${shotWidth}))`,
              maxWidth: "100%",
              maxHeight: "100%",
              background: "#121212",
              overflow: "hidden",
              touchAction: "none",
              WebkitTouchCallout: "none",
              WebkitUserSelect: "none",
              userSelect: "none",
              cursor: "crosshair",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }
          : {
              position: "relative",
              width: "100%",
              maxHeight: "100%",
              aspectRatio: `${shotWidth} / ${shotHeight}`,
              borderRadius: 12,
              border: "0.5px solid var(--m-border-strong)",
              background: "var(--m-card-soft)",
              overflow: "hidden",
              touchAction: "none",
              WebkitTouchCallout: "none",
              WebkitUserSelect: "none",
              userSelect: "none",
              cursor: "crosshair",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }
      }
    >
      {screenshot?.dataUrl ? (
        <img
          src={screenshot.dataUrl}
          alt={status?.title || "电脑浏览器画面"}
          draggable={false}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "fill",
            display: "block",
            userSelect: "none",
            pointerEvents: "none",
          }}
        />
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 7,
            color: fullscreenMode ? "rgba(255,255,255,0.72)" : "var(--m-ink-3)",
            fontSize: 12,
          }}
        >
          <Loader2 size={18} className="tp-spin" />
          <span>正在获取电脑浏览器画面…</span>
        </div>
      )}

      {/* Crisp Tap / Long-Press Ripple Indicator */}
      {ripple && (
        <span
          key={ripple.id}
          aria-hidden="true"
          style={
            ripple.kind === "right"
              ? {
                  position: "absolute",
                  left: `${ripple.pctX}%`,
                  top: `${ripple.pctY}%`,
                  width: 36,
                  height: 36,
                  marginLeft: -18,
                  marginTop: -18,
                  borderRadius: 999,
                  border: "2.5px solid #38BDF8",
                  background: "rgba(56, 189, 248, 0.22)",
                  boxShadow: "0 0 0 5px rgba(56, 189, 248, 0.32)",
                  pointerEvents: "none",
                  animation: "tpPopIn 220ms cubic-bezier(0.22, 1, 0.36, 1)",
                }
              : {
                  position: "absolute",
                  left: `${ripple.pctX}%`,
                  top: `${ripple.pctY}%`,
                  width: 28,
                  height: 28,
                  marginLeft: -14,
                  marginTop: -14,
                  borderRadius: 999,
                  border: fullscreenMode ? "2px solid #ffffff" : "2px solid var(--m-ink)",
                  background: fullscreenMode ? "rgba(255, 255, 255, 0.24)" : "rgba(17, 19, 21, 0.16)",
                  boxShadow: fullscreenMode
                    ? "0 0 0 4px rgba(0, 0, 0, 0.45)"
                    : "0 0 0 4px rgba(255, 255, 255, 0.65)",
                  pointerEvents: "none",
                  animation: "tpPopIn 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                }
          }
        />
      )}
    </div>
  );

  if (effectiveFullscreen) {
    const fullscreenView = (
      <>
        {hiddenKeyboardInput}
        <div
          className="fixed inset-0 flex items-center justify-center"
          style={{
            position: "fixed",
            inset: 0,
            width: "100vw",
            height: "100dvh",
            zIndex: 9999,
            background: "#121212",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            touchAction: "none",
          }}
        >
          {renderStageCanvas(true)}

          {errorText && (
            <div
              style={{
                position: "fixed",
                top: "max(12px, env(safe-area-inset-top))",
                left: "max(12px, env(safe-area-inset-left))",
                maxWidth: "calc(100vw - 170px)",
                zIndex: 10000,
                padding: "6px 10px",
                borderRadius: 10,
                background: "rgba(220, 38, 38, 0.92)",
                color: "#ffffff",
                fontSize: 11.5,
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {errorText}
              </span>
              <button
                type="button"
                onClick={() => setErrorText(null)}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "#ffffff",
                  padding: 0,
                  display: "inline-flex",
                  cursor: "pointer",
                }}
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* Single Compact Translucent Floating Control Pill (Top-Right) */}
          <div
            className="backdrop-blur-md"
            style={{
              position: "fixed",
              top: "max(12px, env(safe-area-inset-top))",
              right: "max(12px, env(safe-area-inset-right))",
              zIndex: 10001,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "4px",
              borderRadius: 999,
              background: "rgba(20, 20, 24, 0.76)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "0.5px solid rgba(255, 255, 255, 0.16)",
              boxShadow: "0 6px 20px rgba(0, 0, 0, 0.38)",
            }}
          >
            {driver === "human" ? (
              <button
                type="button"
                disabled={handoffBusy}
                onClick={() => void handleHandback()}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "none",
                  background: "#1F9D55",
                  color: "#ffffff",
                  fontSize: 11.5,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  whiteSpace: "nowrap",
                }}
              >
                {handoffBusy ? <Loader2 size={12} className="tp-spin" /> : <CheckCircle2 size={12} />}
                <span>交还给 AI</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={handoffBusy}
                onClick={() => void handleTakeover()}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "none",
                  background: "rgba(255, 255, 255, 0.18)",
                  color: "#ffffff",
                  fontSize: 11.5,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  whiteSpace: "nowrap",
                }}
              >
                {handoffBusy ? <Loader2 size={12} className="tp-spin" /> : <Hand size={12} />}
                <span>接管操作</span>
              </button>
            )}
            <button
              type="button"
              aria-label="唤起或收起键盘"
              title="键盘"
              onClick={toggleRemoteKeyboard}
              className="tp-tap"
              style={{
                width: 34,
                minWidth: 34,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: keyboardActive ? "rgba(255, 255, 255, 0.24)" : "transparent",
                color: "#ffffff",
                fontSize: 15,
                lineHeight: 1,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              ⌨
            </button>
            <button
              type="button"
              aria-label="刷新画面"
              title="刷新"
              onClick={() => void refreshScreenshot()}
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
      </>
    );
    return typeof document !== "undefined"
      ? createPortal(fullscreenView, document.body)
      : fullscreenView;
  }

  const sheetOverlay = (
    <>
      {hiddenKeyboardInput}
      <div
        className="tp-sheet-backdrop"
        onClick={onClose}
        style={{ zIndex: 9998 }}
      >
      <div
        className="tp-sheet-panel tp-safe-bottom"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxHeight: "92%",
          height: isRunning ? "88%" : "auto",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Header: Title + Active Bot Badge + Shared Profile Pill + Close */}
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "12px 12px 10px 14px",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
            <Globe size={16} strokeWidth={1.9} style={{ color: "var(--m-ink)", flexShrink: 0 }} />
            <span
              style={{
                fontSize: 15.5,
                fontWeight: 650,
                letterSpacing: "-0.015em",
                color: "var(--m-ink)",
                whiteSpace: "nowrap",
              }}
            >
              电脑浏览器
            </span>
            {isRunning && (
              <span
                style={
                  driver === "human"
                    ? {
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        height: 22,
                        padding: "0 8px",
                        borderRadius: 999,
                        background: "rgba(194, 122, 18, 0.12)",
                        border: "0.5px solid rgba(194, 122, 18, 0.32)",
                        color: "var(--status-warning, #c27a12)",
                        fontSize: 11,
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                        flexShrink: 0,
                      }
                    : {
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4.5,
                        height: 22,
                        padding: "0 8px",
                        borderRadius: 999,
                        background: "rgba(31, 157, 85, 0.11)",
                        border: "0.5px solid rgba(31, 157, 85, 0.26)",
                        color: "var(--status-online, #1f9d55)",
                        fontSize: 11,
                        fontWeight: 600,
                        maxWidth: 132,
                        overflow: "hidden",
                        whiteSpace: "nowrap",
                        flexShrink: 1,
                      }
                }
              >
                {driver === "human" ? (
                  <>
                    <Hand size={11} strokeWidth={2.1} />
                    <span>人工接管中</span>
                  </>
                ) : (
                  <>
                    <span className="tp-m-live-dot" style={{ width: 5.5, height: 5.5 }} />
                    <Bot size={11} strokeWidth={2.1} style={{ flexShrink: 0 }} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                      {activeBotName ? `AI 执行中 · ${activeBotName}` : "AI 执行中"}
                    </span>
                  </>
                )}
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {canEnterFullscreen && (
              <button
                type="button"
                aria-label={isFullscreen ? "退出全屏" : "全屏"}
                onClick={() => setIsFullscreen((v) => !v)}
                className="tp-tap"
                style={{
                  height: 28,
                  minHeight: 28,
                  minWidth: 0,
                  padding: "0 9px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: isFullscreen ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                  color: isFullscreen ? "var(--m-capsule-ink)" : "var(--m-ink)",
                  fontSize: 11.5,
                  fontWeight: 550,
                  gap: 4,
                }}
              >
                {isFullscreen ? <Minimize2 size={11.5} /> : <Maximize2 size={11.5} />}
                <span>全屏</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setProfileMenuOpen((v) => !v)}
              className="tp-tap"
              style={{
                height: 28,
                minHeight: 28,
                minWidth: 0,
                padding: "0 9px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: profileMenuOpen ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                color: profileMenuOpen ? "var(--m-capsule-ink)" : "var(--m-ink)",
                fontSize: 11.5,
                fontWeight: 550,
                gap: 3.5,
                maxWidth: 112,
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {currentProfileName}
              </span>
              <ChevronDown size={11.5} style={{ flexShrink: 0, opacity: 0.75 }} />
            </button>

            <button
              type="button"
              aria-label="关闭电脑浏览器"
              onClick={onClose}
              className="tp-tap"
              style={{
                width: 30,
                minWidth: 30,
                height: 30,
                minHeight: 30,
                borderRadius: 999,
                border: "none",
                background: "transparent",
                color: "var(--m-ink-3)",
              }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Inline Shared Profile Picker Drawer */}
        {profileMenuOpen && (
          <div
            className="tp-hairline-b"
            style={{
              padding: "10px 14px",
              background: "var(--m-card-soft)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
              flexShrink: 0,
            }}
          >
            <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--m-ink-3)" }}>
              共享浏览器配置（Cookie 与登录态在电脑端持久化）
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {effectiveProfiles.map((p) => {
                const active = p.id === currentProfileId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void handleSelectProfile(p.id)}
                    className="tp-tap"
                    style={{
                      height: 29,
                      minHeight: 29,
                      minWidth: 0,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: active ? "0.5px solid var(--m-ink)" : "0.5px solid var(--m-border)",
                      background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                      color: active ? "var(--m-capsule-ink)" : "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: active ? 600 : 450,
                      gap: 4,
                    }}
                  >
                    <span>{p.name}</span>
                    {active && <Check size={11.5} strokeWidth={2.3} />}
                  </button>
                );
              })}
            </div>
            <form
              onSubmit={(e) => void handleCreateProfile(e)}
              style={{ display: "flex", alignItems: "center", gap: 6 }}
            >
              <input
                type="text"
                value={newProfileName}
                onChange={(e) => setNewProfileName(e.target.value)}
                placeholder="新建 Profile 名称（如 工作账号）"
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 32,
                  borderRadius: 9,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  padding: "0 10px",
                  fontSize: 12.5,
                  outline: "none",
                }}
              />
              <button
                type="submit"
                disabled={!newProfileName.trim() || creatingProfile}
                className="tp-tap"
                style={{
                  height: 32,
                  minHeight: 32,
                  minWidth: 0,
                  padding: "0 11px",
                  borderRadius: 9,
                  border: "none",
                  background: newProfileName.trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                  color: newProfileName.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                  fontSize: 12,
                  fontWeight: 550,
                  gap: 4,
                  flexShrink: 0,
                }}
              >
                {creatingProfile ? <Loader2 size={12} className="tp-spin" /> : <Plus size={12} />}
                <span>新建</span>
              </button>
            </form>
          </div>
        )}

        {/* Loading Initial State */}
        {loadingInitial && !status ? (
          <div
            style={{
              padding: "48px 20px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
              color: "var(--m-ink-3)",
              fontSize: 13,
            }}
          >
            <Loader2 size={20} className="tp-spin" />
            <span>正在连接电脑后台浏览器…</span>
          </div>
        ) : !isRunning ? (
          /* Stopped / Empty State: 1-Tap Launch */
          <div
            style={{
              padding: "28px 18px 26px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 14,
            }}
          >
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: 14,
                background: "var(--m-subtle)",
                border: "0.5px solid var(--m-border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--m-ink)",
              }}
            >
              <Globe size={22} strokeWidth={1.7} />
            </div>

            <div style={{ textAlign: "center", display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ fontSize: 15.5, fontWeight: 650, color: "var(--m-ink)" }}>
                电脑后台浏览器未启动
              </div>
              <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.5, maxWidth: 286 }}>
                {roomTitle ? `为「${roomTitle}」` : "为当前房间"}在宿主机后台启动浏览器，手机端可直接点按操作、登录站点或接管验证码。
              </div>
            </div>

            <input
              type="url"
              inputMode="url"
              value={launchUrlDraft}
              onChange={(e) => setLaunchUrlDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleLaunch();
                }
              }}
              placeholder="初始网址（可选，如 https://github.com）"
              style={{
                width: "100%",
                height: 40,
                borderRadius: 12,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-subtle)",
                color: "var(--m-ink)",
                padding: "0 12px",
                fontSize: 13.5,
                outline: "none",
                boxSizing: "border-box",
              }}
            />

            {errorText && (
              <div
                style={{
                  width: "100%",
                  padding: "8px 11px",
                  borderRadius: 10,
                  background: "rgba(220, 38, 38, 0.08)",
                  border: "0.5px solid rgba(220, 38, 38, 0.22)",
                  color: "#DC2626",
                  fontSize: 12,
                  lineHeight: 1.4,
                }}
              >
                {errorText}
              </div>
            )}

            <button
              type="button"
              disabled={launching}
              onClick={() => void handleLaunch()}
              className="tp-tap"
              style={{
                width: "100%",
                height: 42,
                minHeight: 42,
                borderRadius: 999,
                border: "none",
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
                fontSize: 14,
                fontWeight: 600,
                gap: 7,
                opacity: launching ? 0.7 : 1,
              }}
            >
              {launching ? <Loader2 size={15} className="tp-spin" /> : <Play size={14} fill="currentColor" />}
              <span>{launching ? "正在启动电脑后台浏览器…" : "启动电脑后台浏览器"}</span>
            </button>
          </div>
        ) : (
          /* Running State: Nav Bar + Multi-Tab Strip + Live Touch Canvas + Compact Controls */
          <>
            {/* URL + Navigation Bar */}
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                padding: "7px 10px",
                background: "var(--m-surface)",
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                aria-label="后退"
                disabled={actionBusy}
                onClick={() => void dispatchAction({ action: "back" })}
                className="tp-tap"
                style={{
                  width: 30,
                  minWidth: 30,
                  height: 30,
                  minHeight: 30,
                  borderRadius: 8,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-2)",
                  flexShrink: 0,
                }}
              >
                <ArrowLeft size={15} strokeWidth={2} />
              </button>
              <button
                type="button"
                aria-label="前进"
                disabled={actionBusy}
                onClick={() => void dispatchAction({ action: "forward" })}
                className="tp-tap"
                style={{
                  width: 30,
                  minWidth: 30,
                  height: 30,
                  minHeight: 30,
                  borderRadius: 8,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-2)",
                  flexShrink: 0,
                }}
              >
                <ArrowRight size={15} strokeWidth={2} />
              </button>
              <button
                type="button"
                aria-label="刷新页面"
                disabled={actionBusy}
                onClick={() => void dispatchAction({ action: "reload" })}
                className="tp-tap"
                style={{
                  width: 30,
                  minWidth: 30,
                  height: 30,
                  minHeight: 30,
                  borderRadius: 8,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-2)",
                  flexShrink: 0,
                }}
              >
                <RotateCw size={14} strokeWidth={2} />
              </button>

              <form
                onSubmit={(e) => void handleNavigateSubmit(e)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: "flex",
                  alignItems: "center",
                  height: 32,
                  borderRadius: 10,
                  background: "var(--m-subtle)",
                  border: "0.5px solid var(--m-border)",
                  padding: "0 4px 0 9px",
                  gap: 4,
                }}
              >
                <input
                  type="url"
                  inputMode="url"
                  enterKeyHint="go"
                  value={urlDraft}
                  onFocus={() => setUrlFocused(true)}
                  onBlur={() => setUrlFocused(false)}
                  onChange={(e) => setUrlDraft(e.target.value)}
                  placeholder="输入网址…"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink)",
                    fontSize: 12.5,
                    outline: "none",
                  }}
                />
                <button
                  type="submit"
                  disabled={!urlDraft.trim() || actionBusy}
                  className="tp-tap"
                  style={{
                    height: 24,
                    minHeight: 24,
                    minWidth: 0,
                    padding: "0 8px",
                    borderRadius: 7,
                    border: "none",
                    background: urlDraft.trim() ? "var(--m-capsule-bg)" : "transparent",
                    color: urlDraft.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                    fontSize: 11,
                    fontWeight: 600,
                    flexShrink: 0,
                  }}
                >
                  前往
                </button>
              </form>
            </div>

            {/* Multi-Tab Strip */}
            {tabs.length > 0 && (
              <div
                className="tp-hairline-b tp-no-scrollbar"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "6px 10px",
                  overflowX: "auto",
                  background: "var(--m-card-soft)",
                  flexShrink: 0,
                }}
              >
                {tabs.map((tab) => {
                  const isActive = tab.id === activeTabId;
                  return (
                    <div
                      key={tab.id}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        height: 26,
                        borderRadius: 999,
                        border: isActive ? "0.5px solid var(--m-border-strong)" : "0.5px solid var(--m-border)",
                        background: isActive ? "var(--m-surface)" : "transparent",
                        color: isActive ? "var(--m-ink)" : "var(--m-ink-3)",
                        paddingLeft: 9,
                        paddingRight: tabs.length > 1 ? 4 : 9,
                        gap: 4,
                        maxWidth: 152,
                        flexShrink: 0,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => void dispatchAction({ action: "select_tab", tabId: tab.id })}
                        style={{
                          border: "none",
                          background: "transparent",
                          color: "inherit",
                          padding: 0,
                          fontSize: 11.5,
                          fontWeight: isActive ? 600 : 450,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          cursor: "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          minWidth: 0,
                        }}
                      >
                        {tab.botName && (
                          <span
                            style={{
                              width: 5,
                              height: 5,
                              borderRadius: 999,
                              background: "#16A34A",
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {compactTabLabel(tab.title, tab.url)}
                        </span>
                      </button>
                      {tabs.length > 1 && (
                        <button
                          type="button"
                          aria-label={`关闭标签页 ${tab.title || ""}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void dispatchAction({ action: "close_tab", tabId: tab.id }, { syncStatus: true });
                          }}
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: 999,
                            border: "none",
                            background: "transparent",
                            color: "var(--m-ink-3)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            padding: 0,
                            cursor: "pointer",
                            flexShrink: 0,
                          }}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  );
                })}

                <button
                  type="button"
                  aria-label="新建标签页"
                  onClick={() => void dispatchAction({ action: "new_tab" }, { syncStatus: true })}
                  className="tp-tap"
                  style={{
                    width: 26,
                    minWidth: 26,
                    height: 26,
                    minHeight: 26,
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink-2)",
                    flexShrink: 0,
                  }}
                >
                  <Plus size={13} strokeWidth={2.1} />
                </button>
              </div>
            )}

            {/* Interactive Live Screen Canvas */}
            <div
              style={{
                flex: 1,
                minHeight: 180,
                padding: "10px",
                background: "var(--m-canvas)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
                position: "relative",
              }}
            >
              {errorText && (
                <div
                  style={{
                    position: "absolute",
                    top: 10,
                    left: 12,
                    right: 12,
                    zIndex: 4,
                    padding: "6px 10px",
                    borderRadius: 10,
                    background: "rgba(220, 38, 38, 0.92)",
                    color: "#ffffff",
                    fontSize: 11.5,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {errorText}
                  </span>
                  <button
                    type="button"
                    onClick={() => setErrorText(null)}
                    style={{
                      border: "none",
                      background: "transparent",
                      color: "#ffffff",
                      padding: 0,
                      display: "inline-flex",
                      cursor: "pointer",
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              {renderStageCanvas(false)}

              <div
                style={{
                  marginTop: 6,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  maxWidth: "100%",
                  fontSize: 11,
                  color: "var(--m-ink-3)",
                  textAlign: "center",
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {(liveTitle || status?.title) ? `${liveTitle || status?.title} · ` : ""}
                  {driver === "human"
                    ? `人工接管中 · 轻点页面直接操作 · ${shotWidth}×${shotHeight}`
                    : `AI 实时画面 · 点击下方「接管操作」可接管 · ${shotWidth}×${shotHeight}`}
                </span>
              </div>
            </div>

            {/* Handoff Verification Feedback Banner */}
            {handoffFeedback && (
              <div
                className="tp-hairline-t"
                style={{
                  padding: "8px 12px",
                  background:
                    handoffFeedback.kind === "warn"
                      ? "rgba(194, 122, 18, 0.10)"
                      : handoffFeedback.kind === "success"
                        ? "rgba(31, 157, 85, 0.10)"
                        : "var(--m-card-soft)",
                  color:
                    handoffFeedback.kind === "warn"
                      ? "var(--status-warning, #c27a12)"
                      : handoffFeedback.kind === "success"
                        ? "var(--status-online, #1f9d55)"
                        : "var(--m-ink-2)",
                  fontSize: 12,
                  lineHeight: 1.4,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  {handoffFeedback.kind === "warn" ? (
                    <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                  ) : handoffFeedback.kind === "success" ? (
                    <CheckCircle2 size={14} style={{ flexShrink: 0 }} />
                  ) : (
                    <Hand size={13} style={{ flexShrink: 0 }} />
                  )}
                  <span style={{ wordBreak: "break-word" }}>{handoffFeedback.text}</span>
                </div>
                <button
                  type="button"
                  aria-label="关闭提示"
                  onClick={() => setHandoffFeedback(null)}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "inherit",
                    padding: 0,
                    display: "inline-flex",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            )}

            {/* Bottom Controls: 1-Tap Takeover / Handback + Text Input + Scroll & Quick Keys */}
            <div
              className="tp-hairline-t"
              style={{
                padding: "8px 10px 6px",
                background: "var(--m-surface)",
                display: "flex",
                flexDirection: "column",
                gap: 7,
                flexShrink: 0,
              }}
            >
              {/* Primary Handoff CTA Row */}
              {driver === "human" ? (
                <button
                  type="button"
                  disabled={handoffBusy}
                  onClick={() => void handleHandback()}
                  className="tp-tap"
                  style={{
                    width: "100%",
                    height: 38,
                    minHeight: 38,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--status-online, #1f9d55)",
                    color: "#ffffff",
                    fontSize: 13.5,
                    fontWeight: 650,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    opacity: handoffBusy ? 0.72 : 1,
                  }}
                >
                  {handoffBusy ? (
                    <Loader2 size={14} className="tp-spin" />
                  ) : (
                    <CheckCircle2 size={15} strokeWidth={2.2} />
                  )}
                  <span>{handoffBusy ? "正在校验页面并交还…" : "操作完成，交还给 AI"}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={handoffBusy}
                  onClick={() => void handleTakeover()}
                  className="tp-tap"
                  style={{
                    width: "100%",
                    height: 38,
                    minHeight: 38,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 13.5,
                    fontWeight: 650,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    opacity: handoffBusy ? 0.72 : 1,
                  }}
                >
                  {handoffBusy ? (
                    <Loader2 size={14} className="tp-spin" />
                  ) : (
                    <Hand size={14.5} strokeWidth={2.1} />
                  )}
                  <span>{handoffBusy ? "正在接管浏览器…" : "接管操作"}</span>
                </button>
              )}

              {/* Compact Bottom Text Input + Send/Enter (active while in human mode or idle) */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSendText(true);
                }}
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                <input
                  type="text"
                  enterKeyHint="send"
                  value={typeDraft}
                  onChange={(e) => setTypeDraft(e.target.value)}
                  disabled={driver === "ai"}
                  placeholder={
                    driver === "human"
                      ? "输入文字或验证码，回车直接发送…"
                      : driver === "ai"
                        ? "点击上方「接管操作」后可输入文字…"
                        : "输入文本、账号或验证码发送到焦点框…"
                  }
                  style={{
                    flex: 1,
                    minWidth: 0,
                    height: 34,
                    borderRadius: 10,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-subtle)",
                    color: "var(--m-ink)",
                    padding: "0 10px",
                    fontSize: 13,
                    outline: "none",
                    opacity: driver === "ai" ? 0.6 : 1,
                  }}
                />
                <button
                  type="submit"
                  disabled={!typeDraft || actionBusy || driver === "ai"}
                  className="tp-tap"
                  style={{
                    height: 34,
                    minHeight: 34,
                    minWidth: 0,
                    padding: "0 12px",
                    borderRadius: 10,
                    border: "none",
                    background: typeDraft && driver !== "ai" ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                    color: typeDraft && driver !== "ai" ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                    fontSize: 12.5,
                    fontWeight: 600,
                    gap: 4.5,
                    flexShrink: 0,
                  }}
                >
                  <Send size={12.5} />
                  <span>发送</span>
                </button>
              </form>

              {/* Compact Quick Keys & Scroll Bar */}
              <div
                className="tp-no-scrollbar"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  overflowX: "auto",
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void dispatchAction({ action: "wheel", deltaY: -420 })}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      minWidth: 0,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 500,
                      gap: 4,
                      whiteSpace: "nowrap",
                    }}
                  >
                    <ArrowUp size={12.5} />
                    <span>上滑</span>
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void dispatchAction({ action: "wheel", deltaY: 420 })}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      minWidth: 0,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 500,
                      gap: 4,
                      whiteSpace: "nowrap",
                    }}
                  >
                    <ArrowDown size={12.5} />
                    <span>下滑</span>
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void dispatchAction({ action: "key", key: "Enter" })}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      minWidth: 0,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 500,
                      gap: 4,
                      whiteSpace: "nowrap",
                    }}
                  >
                    <CornerDownLeft size={12} />
                    <span>回车</span>
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void dispatchAction({ action: "key", key: "Backspace" })}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      minWidth: 0,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 500,
                      gap: 4,
                      whiteSpace: "nowrap",
                    }}
                  >
                    <Delete size={12} />
                    <span>退格</span>
                  </button>
                </div>

                <button
                  type="button"
                  aria-label="立即刷新画面"
                  onClick={() => void refreshScreenshot()}
                  className="tp-tap"
                  style={{
                    width: 30,
                    minWidth: 30,
                    height: 30,
                    minHeight: 30,
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink-2)",
                    flexShrink: 0,
                  }}
                >
                  <RefreshCw size={12.5} />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
      </div>
    </>
  );

  return typeof document !== "undefined"
    ? createPortal(sheetOverlay, document.body)
    : sheetOverlay;
}
