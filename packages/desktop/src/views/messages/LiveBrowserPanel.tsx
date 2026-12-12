import type {
  BrowserProfileInfo,
  LiveBrowserAiAction,
  LiveBrowserScreenshotResponse,
  LiveBrowserTabInfo,
} from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Globe,
  Loader2,
  LogIn,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  RotateCw,
  ShieldAlert,
  Square,
  UserRound,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import type { ElectronWebviewElement } from "../../env.d.ts";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";

const IS_ELECTRON =
  typeof window !== "undefined" &&
  Boolean(
    window.threePace?.isElectron ||
      (window as unknown as Record<string, unknown>).threePaceDesktop ||
      /Electron/i.test(navigator.userAgent),
  );

const CLEAN_CHROME_USER_AGENT =
  typeof navigator !== "undefined" && navigator.userAgent
    ? navigator.userAgent
        .replace(/\s*Electron\/[^\s]+/gi, "")
        .replace(/\s*3pace\/[^\s]+/gi, "")
        .trim()
    : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const PRESET_URLS: ReadonlyArray<{ label: string; url: string }> = [
  { label: "Google", url: "https://www.google.com" },
  { label: "GitHub", url: "https://github.com" },
  { label: "localhost:19300", url: "http://127.0.0.1:19300" },
];

const DEFAULT_PROFILE_LIST: BrowserProfileInfo[] = [
  { id: "default", name: "默认", builtIn: true },
];

const SPECIAL_KEYS = new Set([
  "Enter",
  "Backspace",
  "Tab",
  "Escape",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  " ",
]);

function normalizeNavUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "https://www.google.com";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (trimmed.includes(".") && !trimmed.includes(" ")) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

export interface LiveBrowserPanelProps {
  /** Room / thread ID for per-room isolated background browser instance */
  roomId?: string;
  /** Optional initial URL if launching from a specific context */
  initialUrl?: string | null;
  /** Whether the panel is currently visible (pauses screenshot polling when false) */
  active?: boolean;
  /** Optional compact styling when rendered inside the narrow right floating dock */
  compact?: boolean;
  /** Open same-window Antigravity-style right split-pane browser */
  onExpandSplitBrowser?: () => void;
  /** Close same-window split-pane browser and return to dock preview */
  onCloseSplitBrowser?: () => void;
  /** Whether the same-window split browser pane is currently open */
  splitBrowserOpen?: boolean;
}

export function LiveBrowserPanel({
  roomId,
  initialUrl,
  active = true,
  compact = true,
  onExpandSplitBrowser,
  onCloseSplitBrowser,
  splitBrowserOpen = false,
}: LiveBrowserPanelProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [running, setRunning] = useState(false);
  const [detached, setDetached] = useState(false);
  const [activeBotName, setActiveBotName] = useState<string | null>(null);
  const [lastAiAction, setLastAiAction] = useState<LiveBrowserAiAction | null>(null);
  const [stoppingAiTakeover, setStoppingAiTakeover] = useState(false);
  const [aiOverlayClock, setAiOverlayClock] = useState(() => Date.now());
  const [chromeAvailable, setChromeAvailable] = useState(true);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [togglingDetach, setTogglingDetach] = useState(false);
  const [openingHeadedChrome, setOpeningHeadedChrome] = useState(false);
  const [syncingCookies, setSyncingCookies] = useState(false);
  const [headedLoginActive, setHeadedLoginActive] = useState(false);
  const [cookieSyncNotice, setCookieSyncNotice] = useState<string | null>(null);
  const [webviewSrc, setWebviewSrc] = useState<string | null>(
    IS_ELECTRON && initialUrl ? normalizeNavUrl(initialUrl) : null,
  );
  const [requiresHeadedLogin, setRequiresHeadedLogin] = useState(false);
  const [headedLoginTip, setHeadedLoginTip] = useState<string | null>(null);
  const [headedBannerDismissed, setHeadedBannerDismissed] = useState(false);
  const [urlInput, setUrlInput] = useState(initialUrl || "https://www.google.com");
  const [currentUrl, setCurrentUrl] = useState("");
  const [currentTitle, setCurrentTitle] = useState("");
  const [tabs, setTabs] = useState<LiveBrowserTabInfo[]>([]);
  const [profiles, setProfiles] = useState<BrowserProfileInfo[]>(DEFAULT_PROFILE_LIST);
  const [activeProfileId, setActiveProfileId] = useState<string>("default");
  const [profileMenuAnchor, setProfileMenuAnchor] = useState<{
    left: number;
    bottom: number;
  } | null>(null);
  const [creatingProfileOpen, setCreatingProfileOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [screenshot, setScreenshot] = useState<LiveBrowserScreenshotResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewportFocused, setViewportFocused] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const webviewContainerRef = useRef<HTMLDivElement | null>(null);
  const [webviewContainerWidth, setWebviewContainerWidth] = useState(0);
  const profileBtnRef = useRef<HTMLButtonElement | null>(null);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const urlFocusedRef = useRef(false);
  const pollingInFlightRef = useRef(false);
  const lastWheelAtRef = useRef(0);
  const currentUrlRef = useRef(currentUrl);
  currentUrlRef.current = currentUrl;

  const useNativeWebview = IS_ELECTRON && !activeBotName && !detached;
  const isSurfaceActive = useNativeWebview ? Boolean(webviewSrc || running) : running;

  const webviewPartition = useMemo(() => {
    const safeId = (activeProfileId || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "default";
    return `persist:browser-${safeId}`;
  }, [activeProfileId]);
  const canSyncCookies =
    IS_ELECTRON &&
    typeof (window.threePace?.syncBrowserCookies ?? window.threePaceDesktop?.syncBrowserCookies) ===
      "function";
  const showHeadedLoginBanner =
    !headedBannerDismissed && (headedLoginActive || requiresHeadedLogin);

  const hasActiveBotTurnInRoom = useMemo(() => {
    if (!roomId) return false;
    return snapshot.bots.some((b) => {
      if (b.activeThreadId !== roomId) return false;
      if (b.turnPhase === "waiting_approval" && !b.busy) return false;
      return Boolean(b.busy || (b.turnPhase && b.turnPhase !== "idle"));
    });
  }, [snapshot.bots, roomId]);

  const showAiActionOverlay = Boolean(
    lastAiAction && aiOverlayClock - lastAiAction.at < 4500,
  );

  const showAiStopTakeover = Boolean(
    roomId &&
      running &&
      ((lastAiAction && aiOverlayClock - lastAiAction.at < 12_000) || hasActiveBotTurnInRoom),
  );

  // Tick clock only while a recent AI action overlay / stop window is active
  useEffect(() => {
    if (!lastAiAction) return;
    const age = Date.now() - lastAiAction.at;
    setAiOverlayClock(Date.now());
    if (age >= 12_500) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setAiOverlayClock(now);
      if (now - lastAiAction.at >= 12_500) {
        window.clearInterval(timer);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [lastAiAction]);

  const activeTabId = useMemo(
    () => tabs.find((t) => t.active)?.id ?? tabs[0]?.id,
    [tabs],
  );

  const activeProfile = useMemo(
    () =>
      profiles.find((p) => p.id === activeProfileId) ??
      profiles[0] ??
      DEFAULT_PROFILE_LIST[0]!,
    [profiles, activeProfileId],
  );

  const applyStatusResponse = useCallback(
    (res: {
      running?: boolean;
      url?: string;
      title?: string;
      tabs?: LiveBrowserTabInfo[];
      profileId?: string;
      profiles?: BrowserProfileInfo[];
      detached?: boolean;
      activeBotName?: string | null;
      lastAiAction?: LiveBrowserAiAction | null;
      chromeAvailable?: boolean;
      requiresHeadedLogin?: boolean;
      headedLoginTip?: string;
    }) => {
      if (res.chromeAvailable !== undefined) {
        setChromeAvailable(res.chromeAvailable !== false);
      }
      if (res.requiresHeadedLogin !== undefined) {
        setRequiresHeadedLogin(Boolean(res.requiresHeadedLogin));
        if (res.headedLoginTip) {
          setHeadedLoginTip(res.headedLoginTip);
        } else if (!res.requiresHeadedLogin) {
          setHeadedLoginTip(null);
        }
      }
      if (res.running !== undefined) {
        setRunning(Boolean(res.running));
        if (!res.running) {
          setScreenshot(null);
          setDetached(false);
          setActiveBotName(null);
          setLastAiAction(null);
          setRequiresHeadedLogin(false);
          setHeadedLoginTip(null);
        }
      }
      if (Array.isArray(res.tabs)) {
        setTabs(res.tabs);
      }
      if (Array.isArray(res.profiles) && res.profiles.length > 0) {
        setProfiles(res.profiles);
      }
      if (res.profileId) {
        setActiveProfileId(res.profileId);
      }
      if (res.detached !== undefined) {
        setDetached(Boolean(res.detached));
      }
      if (res.activeBotName !== undefined) {
        setActiveBotName(res.activeBotName ?? null);
      }
      if (res.lastAiAction !== undefined) {
        setLastAiAction(res.lastAiAction ?? null);
      }
      if (res.url) {
        setCurrentUrl(res.url);
        if (!urlFocusedRef.current) {
          setUrlInput(res.url);
        }
        if (/^https?:\/\//i.test(res.url)) {
          setWebviewSrc((prev) => (!prev || prev === "about:blank" ? res.url! : prev));
        }
      }
      if (res.title) {
        setCurrentTitle(res.title);
      }
    },
    [],
  );

  const syncStatus = useCallback(async () => {
    const res = await desktopApi.browserStatus(roomId);
    setLoadingStatus(false);
    applyStatusResponse(res);
    if (!res.profiles || res.profiles.length === 0) {
      const profRes = await desktopApi.browserProfiles();
      if (profRes.ok && profRes.profiles.length > 0) {
        setProfiles(profRes.profiles);
      }
    }
  }, [roomId, applyStatusResponse]);

  // Reset per-room view state & re-sync when switching rooms
  useEffect(() => {
    setLoadingStatus(true);
    setScreenshot(null);
    setLastAiAction(null);
    setError(null);
    setProfileMenuAnchor(null);
    setCreatingProfileOpen(false);
    setNewProfileName("");
    if (initialUrl) {
      setUrlInput(initialUrl);
    }
    void syncStatus();
  }, [roomId, syncStatus, initialUrl]);

  // Close profile dropdown on outside click or Escape
  useEffect(() => {
    if (!profileMenuAnchor) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        profileMenuRef.current?.contains(target) ||
        profileBtnRef.current?.contains(target)
      ) {
        return;
      }
      setProfileMenuAnchor(null);
      setCreatingProfileOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setProfileMenuAnchor(null);
        setCreatingProfileOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [profileMenuAnchor]);

  // Sync webviewSrc immediately whenever AI navigates this room's browser
  useEffect(() => {
    const onAiNav = (ev: Event) => {
      const detail = (ev as CustomEvent<{ roomId?: string; url?: string }>).detail;
      if (!detail?.url || !/^https?:\/\//i.test(detail.url)) return;
      const targetRoom = (detail.roomId || "").trim();
      if (targetRoom && targetRoom !== "default" && roomId && targetRoom !== roomId) return;
      setRunning(true);
      setWebviewSrc(detail.url);
      setCurrentUrl(detail.url);
      if (!urlFocusedRef.current) {
        setUrlInput(detail.url);
      }
      const el = webviewRef.current;
      if (el) {
        try {
          if (el.getURL?.() !== detail.url) {
            void el.loadURL?.(detail.url);
          }
        } catch {
          // webview may still be mounting; src prop handles initial load
        }
      }
    };
    window.addEventListener("3pace:browser-ai-navigate", onAiNav);
    return () => window.removeEventListener("3pace:browser-ai-navigate", onAiNav);
  }, [roomId]);

  // Reset headed-login banner dismissal when URL changes
  useEffect(() => {
    setHeadedBannerDismissed(false);
  }, [currentUrl]);

  // Sync Electron native <webview> navigation, title events & register live webContentsId with main
  useEffect(() => {
    if (!useNativeWebview || !isSurfaceActive || splitBrowserOpen) return;
    const el = webviewRef.current;
    if (!el) return;
    let registeredWcId: number | undefined;
    const boundRoom = roomId || "default";
    const registerFn =
      window.threePace?.registerBrowserWebview ?? window.threePaceDesktop?.registerBrowserWebview;
    const unregisterFn =
      window.threePace?.unregisterBrowserWebview ?? window.threePaceDesktop?.unregisterBrowserWebview;

    const applyProportionalZoom = () => {
      if (!compact) return;
      const w = webviewContainerRef.current?.getBoundingClientRect().width || webviewContainerWidth;
      if (!w || w <= 0) return;
      const zoom = w < 1024 ? Math.max(0.22, Math.min(1, Number((w / 1280).toFixed(3)))) : 1;
      try {
        el.setZoomFactor?.(zoom);
      } catch {
        // ignore webview readiness race
      }
    };

    const registerLiveWc = () => {
      applyProportionalZoom();
      if (!active || splitBrowserOpen || typeof registerFn !== "function") return;
      try {
        const wcId = el.getWebContentsId?.();
        if (typeof wcId === "number" && Number.isFinite(wcId) && wcId > 0) {
          registeredWcId = wcId;
          void registerFn(boundRoom, wcId);
        }
      } catch {
        // ignore webview readiness race
      }
    };

    const syncNav = () => {
      applyProportionalZoom();
      try {
        const nextUrl = el.getURL();
        if (nextUrl && nextUrl !== "about:blank") {
          setCurrentUrl(nextUrl);
          if (!urlFocusedRef.current) {
            setUrlInput(nextUrl);
          }
        }
      } catch {
        // ignore webview readiness race
      }
    };
    const onTitle = (ev: Event) => {
      const title = (ev as Event & { title?: string }).title;
      if (typeof title === "string" && title) {
        setCurrentTitle(title);
      }
    };
    el.addEventListener("dom-ready", registerLiveWc);
    el.addEventListener("did-finish-load", applyProportionalZoom);
    el.addEventListener("did-navigate", syncNav);
    el.addEventListener("did-navigate-in-page", syncNav);
    el.addEventListener("page-title-updated", onTitle);
    // Attempt immediate registration & proportional zoom if already ready
    registerLiveWc();
    return () => {
      el.removeEventListener("dom-ready", registerLiveWc);
      el.removeEventListener("did-finish-load", applyProportionalZoom);
      el.removeEventListener("did-navigate", syncNav);
      el.removeEventListener("did-navigate-in-page", syncNav);
      el.removeEventListener("page-title-updated", onTitle);
      if (registeredWcId !== undefined && typeof unregisterFn === "function") {
        void unregisterFn(boundRoom, registeredWcId);
      }
    };
  }, [useNativeWebview, isSurfaceActive, webviewSrc, active, splitBrowserOpen, roomId, compact, webviewContainerWidth]);

  // Observe compact preview container width so <webview> stays proportionally scaled on resize
  useEffect(() => {
    if (!compact || !useNativeWebview || !isSurfaceActive || splitBrowserOpen) return;
    const container = webviewContainerRef.current;
    if (!container) return;
    const syncWidth = () => {
      const w = Math.round(container.getBoundingClientRect().width);
      if (w > 0) setWebviewContainerWidth(w);
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWebviewContainerWidth(w);
    });
    obs.observe(container);
    return () => obs.disconnect();
  }, [compact, useNativeWebview, isSurfaceActive, splitBrowserOpen]);

  // Smart screenshot polling:
  // - Paused completely when !running, !active, splitBrowserOpen, document is hidden, or rendering native Electron <webview>
  // - 650ms when actively viewing small preview (!detached)
  // - 1500ms slow-poll while detached so CPU stays whisper-quiet
  useEffect(() => {
    if (!active || splitBrowserOpen) return;

    let cancelled = false;

    // Even in native Electron webview mode, keep a light status poll so AI-driven browser_navigate auto-switches cleanly
    if (useNativeWebview) {
      const lightTimer = window.setInterval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        void desktopApi.browserStatus(roomId).then((statusRes) => {
          if (!cancelled) applyStatusResponse(statusRes);
        });
      }, 4000);
      return () => {
        cancelled = true;
        window.clearInterval(lightTimer);
      };
    }

    if (!running) return;
    const pollMs = detached ? 1500 : 650;

    const captureOnce = async () => {
      if (cancelled || pollingInFlightRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      pollingInFlightRef.current = true;
      try {
        const res = await desktopApi.browserScreenshot(roomId, activeTabId);
        if (cancelled) return;
        if (res.ok && res.dataUrl) {
          setScreenshot(res);
          setError(null);
          if (res.url && res.url !== currentUrlRef.current) {
            setCurrentUrl(res.url);
            if (!urlFocusedRef.current) {
              setUrlInput(res.url);
            }
          }
          if (res.title) setCurrentTitle(res.title);
          if (res.detached !== undefined) setDetached(Boolean(res.detached));
          if (res.activeBotName !== undefined) setActiveBotName(res.activeBotName ?? null);
          if (res.lastAiAction !== undefined) setLastAiAction(res.lastAiAction ?? null);
          if (res.profileId) setActiveProfileId(res.profileId);
        } else if (res.error && /not running|未启动|stopped/i.test(res.error)) {
          setRunning(false);
          setDetached(false);
          setActiveBotName(null);
          setLastAiAction(null);
          setScreenshot(null);
        }
      } finally {
        pollingInFlightRef.current = false;
      }
    };

    void captureOnce();
    const timer = window.setInterval(() => {
      void captureOnce();
    }, pollMs);

    const statusTimer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void desktopApi.browserStatus(roomId).then((statusRes) => {
        if (!cancelled) applyStatusResponse(statusRes);
      });
    }, 4000);

    const onVisChange = () => {
      if (document.visibilityState === "visible") {
        void captureOnce();
      }
    };
    document.addEventListener("visibilitychange", onVisChange);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(statusTimer);
      document.removeEventListener("visibilitychange", onVisChange);
    };
  }, [running, active, splitBrowserOpen, detached, useNativeWebview, roomId, activeTabId, applyStatusResponse]);

  const handleLaunch = async (targetUrl?: string, overrideProfileId?: string): Promise<boolean> => {
    if (launching) return false;
    const url = normalizeNavUrl(targetUrl || urlInput || "https://www.google.com");
    const chosenProfile = overrideProfileId ?? activeProfileId;
    setError(null);
    setUrlInput(url);

    // In Electron native embedded mode, launch directly into crisp 60fps <webview>
    if (useNativeWebview) {
      setCurrentUrl(url);
      setWebviewSrc(url);
      try {
        void webviewRef.current?.loadURL(url);
      } catch {
        // initial src handles first load
      }
      return true;
    }

    setLaunching(true);
    try {
      const res = await desktopApi.browserLaunch(url, roomId, chosenProfile);
      if (res.ok && res.running) {
        applyStatusResponse(res);
        setRunning(true);
        if (!res.url) setCurrentUrl(url);
        return true;
      }
      setError(res.error || "未能启动浏览器，请稍后重试");
      return false;
    } finally {
      setLaunching(false);
    }
  };

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      setWebviewSrc(null);
      setRequiresHeadedLogin(false);
      setHeadedLoginTip(null);
      if (running) {
        await desktopApi.browserStop(roomId);
      }
      setRunning(false);
      setDetached(false);
      setActiveBotName(null);
      setLastAiAction(null);
      setScreenshot(null);
      setTabs([]);
    } finally {
      setStopping(false);
    }
  };

  const handleAiStopTakeover = async () => {
    if (!roomId || stoppingAiTakeover) return;
    setStoppingAiTakeover(true);
    try {
      await desktopApi.stopThread(roomId);
      setLastAiAction(null);
      await refreshSnapshot();
    } finally {
      setStoppingAiTakeover(false);
    }
  };

  const handleNavigate = async (raw?: string) => {
    const url = normalizeNavUrl(raw ?? urlInput);
    setUrlInput(url);
    setError(null);
    if (useNativeWebview) {
      setCurrentUrl(url);
      if (!webviewSrc) {
        setWebviewSrc(url);
      } else {
        try {
          void webviewRef.current?.loadURL(url);
        } catch {
          setWebviewSrc(url);
        }
      }
      return;
    }
    if (!running) {
      await handleLaunch(url);
      return;
    }
    const res = await desktopApi.browserNavigate(url, roomId, activeTabId);
    if (res.ok) {
      applyStatusResponse(res);
    } else if (res.error) {
      setError(res.error);
    }
  };

  const sendSimpleAction = async (
    action: "back" | "forward" | "reload" | "new_tab" | "select_tab" | "close_tab",
    extra?: { tabId?: string; url?: string },
  ) => {
    if (useNativeWebview && (action === "back" || action === "forward" || action === "reload")) {
      try {
        if (action === "back") webviewRef.current?.goBack();
        else if (action === "forward") webviewRef.current?.goForward();
        else webviewRef.current?.reload();
      } catch {
        // ignore
      }
      return;
    }
    if (action === "select_tab" && extra?.tabId) {
      const target = tabs.find((t) => t.id === extra.tabId);
      if (target) {
        setTabs((prev) => prev.map((t) => ({ ...t, active: t.id === extra.tabId })));
        if (target.url) {
          setCurrentUrl(target.url);
          if (!urlFocusedRef.current) setUrlInput(target.url);
          if (useNativeWebview && target.url !== "about:blank") {
            setWebviewSrc(target.url);
            try {
              void webviewRef.current?.loadURL(target.url);
            } catch {
              // ignore
            }
          }
        }
        if (target.title) setCurrentTitle(target.title);
      }
    }
    if (!running) {
      if (action === "new_tab" && useNativeWebview) {
        const nextUrl = normalizeNavUrl(extra?.url || "https://www.google.com");
        const nextId = `local-tab-${Date.now()}`;
        setTabs((prev) => [
          ...prev.map((t) => ({ ...t, active: false })),
          { id: nextId, title: "新标签页", url: nextUrl, active: true, botName: null },
        ]);
        setCurrentUrl(nextUrl);
        if (!urlFocusedRef.current) setUrlInput(nextUrl);
        setWebviewSrc(nextUrl);
        try {
          void webviewRef.current?.loadURL(nextUrl);
        } catch {
          // ignore
        }
      }
      return;
    }
    const res = await desktopApi.browserAction({ roomId, action, ...extra });
    applyStatusResponse(res);
    if (
      useNativeWebview &&
      res.ok &&
      (action === "select_tab" || action === "new_tab" || action === "close_tab") &&
      res.url &&
      res.url !== "about:blank"
    ) {
      setWebviewSrc(res.url);
      try {
        void webviewRef.current?.loadURL(res.url);
      } catch {
        // ignore
      }
    }
    if (!res.ok && res.error) setError(res.error);
  };

  const handleCloseTab = async (tabId: string) => {
    setError(null);
    const idx = tabs.findIndex((t) => t.id === tabId);
    if (idx !== -1) {
      const remaining = tabs.filter((t) => t.id !== tabId);
      if (remaining.length === 0) {
        setTabs([]);
        setCurrentUrl("");
        setCurrentTitle("");
        setUrlInput("https://www.google.com");
        if (useNativeWebview) {
          setWebviewSrc(null);
        }
      } else {
        const closedWasActive = Boolean(tabs[idx]?.active);
        const nextIdx = Math.min(idx, remaining.length - 1);
        const nextTabs = closedWasActive
          ? remaining.map((t, i) => ({ ...t, active: i === nextIdx }))
          : remaining;
        setTabs(nextTabs);
        if (closedWasActive) {
          const nextActive = nextTabs[nextIdx];
          if (nextActive) {
            const nextUrl =
              nextActive.url && nextActive.url !== "about:blank"
                ? nextActive.url
                : "https://www.google.com";
            setCurrentUrl(nextActive.url || "");
            setCurrentTitle(nextActive.title || "");
            if (!urlFocusedRef.current) {
              setUrlInput(nextActive.url || "");
            }
            if (useNativeWebview) {
              setWebviewSrc(nextUrl);
              try {
                void webviewRef.current?.loadURL(nextUrl);
              } catch {
                // src prop handles load
              }
            }
          }
        }
      }
    }
    if (running) {
      const res = await desktopApi.browserAction({ roomId, action: "close_tab", tabId });
      applyStatusResponse(res);
      if (useNativeWebview && res.ok && res.url && res.url !== "about:blank") {
        setWebviewSrc(res.url);
        try {
          void webviewRef.current?.loadURL(res.url);
        } catch {
          // ignore
        }
      }
      if (!res.ok && res.error) setError(res.error);
    }
  };

  const handleToggleDetach = async () => {
    if (togglingDetach) return;
    if (splitBrowserOpen && onCloseSplitBrowser) {
      onCloseSplitBrowser();
      return;
    }
    if (onExpandSplitBrowser && !detached) {
      setTogglingDetach(true);
      setError(null);
      try {
        if (!running) {
          const started = await handleLaunch();
          if (!started) return;
        }
        onExpandSplitBrowser();
      } finally {
        setTogglingDetach(false);
      }
      return;
    }
    setTogglingDetach(true);
    setError(null);
    try {
      if (!running) {
        const started = await handleLaunch();
        if (!started) return;
      }
      const nextAction = detached ? "dock_background" : "detach";
      const res = await desktopApi.browserAction({ roomId, action: nextAction });
      if (res.ok) {
        setDetached(res.detached !== undefined ? Boolean(res.detached) : nextAction === "detach");
        applyStatusResponse(res);
      } else if (res.error) {
        setError(res.error);
      }
    } finally {
      setTogglingDetach(false);
    }
  };

  const handleOpenHeadedChrome = async () => {
    if (openingHeadedChrome) return;
    setOpeningHeadedChrome(true);
    setError(null);
    setCookieSyncNotice(null);
    try {
      const targetUrl = normalizeNavUrl(currentUrl || urlInput || "https://www.google.com");
      const res = await desktopApi.openLiveBrowserHeaded(roomId, targetUrl, activeProfileId);
      if (res.ok) {
        applyStatusResponse(res);
        setHeadedLoginActive(true);
        setHeadedBannerDismissed(false);
        setHeadedLoginTip("已在真实 Chrome 中打开登录页，完成登录后点击「同步登录态」即可回到内置浏览器");
      } else if (res.error) {
        setError(res.error);
      }
    } finally {
      setOpeningHeadedChrome(false);
    }
  };

  const handleSyncCookiesFromChrome = async () => {
    if (syncingCookies) return;
    const syncFn = window.threePace?.syncBrowserCookies ?? window.threePaceDesktop?.syncBrowserCookies;
    if (typeof syncFn !== "function") {
      setError("当前环境不支持 Cookie 同步");
      return;
    }
    setSyncingCookies(true);
    setError(null);
    setCookieSyncNotice(null);
    try {
      const res = await desktopApi.browserCookies(roomId, activeProfileId);
      if (!res.ok) {
        setError(res.error || "未能从真实 Chrome 读取登录态，请确认已打开真实 Chrome 登录窗口");
        return;
      }
      if (res.cookies.length === 0) {
        setError("尚未检测到新的登录 Cookie，请先在真实 Chrome 中完成登录");
        return;
      }
      const importedRes = await syncFn(webviewPartition, res.cookies);
      if (!importedRes.ok) {
        setError(importedRes.error || "导入登录态到内置浏览器失败");
        return;
      }
      setHeadedLoginActive(false);
      setRequiresHeadedLogin(false);
      setHeadedLoginTip(null);
      setCookieSyncNotice(`已同步 ${importedRes.imported} 条登录态并刷新`);
      if (IS_ELECTRON) {
        const target = normalizeNavUrl(currentUrl || urlInput || "https://www.google.com");
        setWebviewSrc(target);
        try {
          if (webviewRef.current) {
            webviewRef.current.reload();
          }
        } catch {
          // ignore
        }
      }
    } finally {
      setSyncingCookies(false);
    }
  };

  const handleSelectProfile = async (profileId: string) => {
    setActiveProfileId(profileId);
    setProfileMenuAnchor(null);
    setCreatingProfileOpen(false);
    setError(null);
    if (running) {
      const res = await desktopApi.browserAction({
        roomId,
        action: "set_profile",
        profileId,
      });
      applyStatusResponse(res);
      if (!res.ok && res.error) setError(res.error);
    }
  };

  const handleCreateProfile = async () => {
    const name = newProfileName.trim();
    if (!name || savingProfile) return;
    setSavingProfile(true);
    setError(null);
    try {
      let createdId: string | undefined;
      const res = await desktopApi.browserCreateProfile(name);
      if (res.ok) {
        if (res.profiles && res.profiles.length > 0) {
          setProfiles(res.profiles);
        } else if (res.profile) {
          setProfiles((prev) =>
            prev.some((p) => p.id === res.profile!.id) ? prev : [...prev, res.profile!],
          );
        }
        createdId = res.profile?.id ?? res.profileId;
      } else {
        const fallback = await desktopApi.browserAction({
          roomId,
          action: "create_profile",
          profileName: name,
          activate: true,
        });
        if (fallback.ok) {
          applyStatusResponse(fallback);
          if (fallback.profile) {
            setProfiles((prev) =>
              prev.some((p) => p.id === fallback.profile!.id) ? prev : [...prev, fallback.profile!],
            );
          }
          createdId = fallback.profile?.id ?? fallback.profileId;
        } else if (fallback.error || res.error) {
          setError(fallback.error ?? res.error ?? "新建账号身份失败");
          return;
        }
      }
      setNewProfileName("");
      setCreatingProfileOpen(false);
      if (createdId) {
        await handleSelectProfile(createdId);
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const translateCoords = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const el = imgRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const targetW = screenshot?.width || 1280;
    const targetH = screenshot?.height || 840;
    const imgAspect = targetW / targetH;
    const boxAspect = rect.width / rect.height;
    let renderW: number;
    let renderH: number;
    let offsetX: number;
    let offsetY: number;
    if (boxAspect > imgAspect) {
      renderH = rect.height;
      renderW = renderH * imgAspect;
      offsetX = (rect.width - renderW) / 2;
      offsetY = 0;
    } else {
      renderW = rect.width;
      renderH = renderW / imgAspect;
      offsetX = 0;
      offsetY = (rect.height - renderH) / 2;
    }
    const localX = clientX - (rect.left + offsetX);
    const localY = clientY - (rect.top + offsetY);
    if (localX < 0 || localY < 0 || localX > renderW || localY > renderH) {
      return null;
    }
    return {
      x: Math.round((localX / renderW) * targetW),
      y: Math.round((localY / renderH) * targetH),
    };
  };

  const handleViewportClick = (e: ReactMouseEvent<HTMLImageElement>) => {
    if (!running) return;
    viewportRef.current?.focus();
    const pt = translateCoords(e.clientX, e.clientY);
    if (!pt) return;
    void desktopApi.browserAction({
      roomId,
      tabId: activeTabId,
      action: "click",
      x: pt.x,
      y: pt.y,
    });
  };

  const handleViewportWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (!running) return;
    const now = Date.now();
    if (now - lastWheelAtRef.current < 80) return;
    lastWheelAtRef.current = now;
    const pt = translateCoords(e.clientX, e.clientY) ?? {
      x: Math.round((screenshot?.width || 1280) / 2),
      y: Math.round((screenshot?.height || 840) / 2),
    };
    const deltaY = Math.max(-600, Math.min(600, Math.round(e.deltaY)));
    if (deltaY === 0) return;
    void desktopApi.browserAction({
      roomId,
      tabId: activeTabId,
      action: "wheel",
      x: pt.x,
      y: pt.y,
      deltaY,
    });
  };

  const handleViewportKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!running) return;
    if (e.metaKey || e.ctrlKey) return;
    if (SPECIAL_KEYS.has(e.key)) {
      e.preventDefault();
      if (e.key === " ") {
        void desktopApi.browserAction({ roomId, tabId: activeTabId, action: "type", text: " " });
      } else {
        void desktopApi.browserAction({ roomId, tabId: activeTabId, action: "key", key: e.key });
      }
      return;
    }
    if (e.key.length === 1) {
      e.preventDefault();
      void desktopApi.browserAction({ roomId, tabId: activeTabId, action: "type", text: e.key });
    }
  };

  const showTabOrBotBar = (running || isSurfaceActive) && (tabs.length >= 2 || Boolean(activeBotName));

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Top (flex-1): Room Browser Preview / Launch Canvas + Quiet Top-Right Expand Button */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <button
          type="button"
          disabled={togglingDetach || launching}
          onClick={() => void handleToggleDetach()}
          title={
            detached
              ? "收进后台小屏预览（保持页面与登录态）"
              : splitBrowserOpen
                ? "浏览器已在右侧分屏展开"
                : "展开分屏浏览器"
          }
          aria-label={detached ? "收进后台" : splitBrowserOpen ? "已展开" : "展开"}
          className={cn(
            "tp-press absolute top-2 right-2 z-20 inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[7px] outline-none transition-colors disabled:opacity-45",
            detached || splitBrowserOpen
              ? "text-[var(--ink-primary)]"
              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
          )}
          style={{
            background: "color-mix(in srgb, var(--bg-elevated) 86%, transparent)",
            border:
              detached || splitBrowserOpen
                ? "0.5px solid var(--edge-strong)"
                : "0.5px solid var(--edge-hairline)",
            backdropFilter: "blur(6px)",
          }}
        >
          {togglingDetach ? (
            <Loader2 size={12.5} className="animate-spin" />
          ) : detached || splitBrowserOpen ? (
            <PanelRightClose size={13} strokeWidth={1.85} />
          ) : (
            <PanelRightOpen size={13} strokeWidth={1.85} />
          )}
        </button>

        {splitBrowserOpen ? (
          <div className="flex min-h-[210px] flex-1 flex-col items-center justify-center gap-2.5 bg-[var(--bg-canvas)] px-4 py-6 text-center">
            <div
              className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Globe size={17} strokeWidth={1.65} />
            </div>
            <div className="flex max-w-full flex-col items-center gap-1">
              <span className="text-[12.5px] font-medium tracking-[-0.01em] text-[var(--ink-primary)]">
                已在右侧浏览器展开
              </span>
              {currentTitle || currentUrl ? (
                <span
                  title={currentUrl || currentTitle}
                  className="max-w-[230px] truncate text-[11px] text-[var(--ink-tertiary)]"
                >
                  {currentTitle || currentUrl}
                </span>
              ) : null}
            </div>
            {onCloseSplitBrowser ? (
              <button
                type="button"
                onClick={onCloseSplitBrowser}
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-full bg-transparent px-3.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <PanelRightClose size={12} strokeWidth={1.8} />
                <span>收起回到小屏</span>
              </button>
            ) : onExpandSplitBrowser ? (
              <button
                type="button"
                onClick={onExpandSplitBrowser}
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-full bg-transparent px-3.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <PanelRightOpen size={12} strokeWidth={1.8} />
                <span>聚焦右侧浏览器</span>
              </button>
            ) : null}
          </div>
        ) : isSurfaceActive ? (
        useNativeWebview ? (
          <div
            ref={webviewContainerRef}
            className="group/preview relative min-h-[260px] flex-1 overflow-hidden bg-white"
          >
            <webview
              ref={webviewRef}
              src={webviewSrc || currentUrl || "https://www.google.com"}
              partition={webviewPartition}
              useragent={CLEAN_CHROME_USER_AGENT}
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                display: "inline-flex",
                background: "#ffffff",
                pointerEvents: compact && onExpandSplitBrowser ? "none" : "auto",
              }}
            />
            {compact && onExpandSplitBrowser ? (
              <button
                type="button"
                onClick={onExpandSplitBrowser}
                title="点击拉起右侧浏览器进行操作"
                className="absolute inset-0 z-10 flex cursor-pointer items-end justify-center bg-transparent p-2.5 opacity-0 transition-opacity duration-150 group-hover/preview:opacity-100"
                style={{ border: "none" }}
              >
                <span
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium text-white shadow-sm backdrop-blur-md"
                  style={{ background: "rgba(18, 18, 20, 0.78)" }}
                >
                  <PanelRightOpen size={11.5} strokeWidth={1.85} />
                  <span>点击展开右侧浏览器</span>
                </span>
              </button>
            ) : null}
          </div>
        ) : (
        <div
          ref={viewportRef}
          tabIndex={0}
          onFocus={() => setViewportFocused(true)}
          onBlur={() => setViewportFocused(false)}
          onWheel={handleViewportWheel}
          onKeyDown={handleViewportKeyDown}
          className={cn(
            "relative flex min-h-[210px] flex-1 flex-col items-center justify-center overflow-hidden bg-black/5 outline-none",
            viewportFocused && "ring-1 ring-inset ring-[var(--ink-primary)]/25",
          )}
        >
          {screenshot?.dataUrl ? (
            <img
              ref={imgRef}
              src={screenshot.dataUrl}
              alt={currentTitle || currentUrl || "3pace 实时浏览器"}
              draggable={false}
              onClick={handleViewportClick}
              className="h-full w-full cursor-pointer object-contain select-none"
            />
          ) : (
            <div className="flex flex-col items-center gap-1.5 py-10 text-[11.5px] text-[var(--ink-tertiary)]">
              <Loader2 size={16} className="animate-spin text-[var(--ink-muted)]" />
              <span>{detached ? "已在侧面窗口运行" : "正在连接实时画面…"}</span>
            </div>
          )}

          {detached ? (
            <div
              className="pointer-events-none absolute top-2 left-2 rounded-full px-2 py-0.5 text-[10px] font-medium text-[var(--ink-primary)]"
              style={{
                background: "color-mix(in srgb, var(--bg-elevated) 88%, transparent)",
                border: "0.5px solid var(--edge-hairline)",
                backdropFilter: "blur(6px)",
              }}
            >
              已侧面展开 · 同步预览中
            </div>
          ) : null}

          {/* Real-Time AI Action Cursor Overlay + Floating Action Pill */}
          {showAiActionOverlay && lastAiAction ? (
            typeof lastAiAction.x === "number" && typeof lastAiAction.y === "number" ? (
              <div
                className="pointer-events-none absolute z-20 transition-all duration-300 ease-out"
                style={{
                  left: `${Math.max(4, Math.min(96, (lastAiAction.x / (lastAiAction.viewportWidth || screenshot?.width || 1280)) * 100))}%`,
                  top: `${Math.max(4, Math.min(96, (lastAiAction.y / (lastAiAction.viewportHeight || screenshot?.height || 840)) * 100))}%`,
                }}
              >
                <div className="relative -translate-x-1 -translate-y-1">
                  <span className="absolute -top-1.5 -left-1.5 h-5 w-5 rounded-full bg-[#111318]/25 animate-ping" />
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    className="relative drop-shadow-[0_2px_4px_rgba(0,0,0,0.35)]"
                  >
                    <path
                      d="M4 3L19.5 11.2L12.4 13.4L9.2 20L4 3Z"
                      fill="#111318"
                      stroke="#FFFFFF"
                      strokeWidth="1.75"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <div className="mt-1 ml-2.5 inline-flex max-w-[220px] items-center gap-1.5 rounded-full bg-[#111318] px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-white shadow-md">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                    <span className="truncate">
                      {lastAiAction.botName} · {lastAiAction.label}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 transition-all duration-300 ease-out">
                <div className="inline-flex max-w-[260px] items-center gap-1.5 rounded-full bg-[#111318] px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-white shadow-md">
                  <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-400" />
                  <span className="truncate">
                    {lastAiAction.botName} · {lastAiAction.label}
                  </span>
                </div>
              </div>
            )
          ) : null}

          {/* Centered Floating Red Stop Takeover Pill */}
          {showAiStopTakeover ? (
            <button
              type="button"
              disabled={stoppingAiTakeover}
              onClick={(e) => {
                e.stopPropagation();
                void handleAiStopTakeover();
              }}
              title="立即停止 AI 操作并接管浏览器"
              className="tp-press absolute bottom-3 left-1/2 z-30 inline-flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#e5484d] px-3.5 py-1.5 text-[11.5px] font-medium text-white shadow-lg transition-all hover:bg-[#d93d42] disabled:opacity-60"
            >
              {stoppingAiTakeover ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <Square size={9.5} fill="currentColor" />
              )}
              <span>{stoppingAiTakeover ? "停止中…" : "Stop"}</span>
            </button>
          ) : null}

          {running && screenshot?.dataUrl ? (
            <div
              className="pointer-events-none absolute right-2 bottom-2 rounded-full px-2 py-0.5 text-[10px] text-[var(--ink-secondary)]"
              style={{
                background: "color-mix(in srgb, var(--bg-elevated) 86%, transparent)",
                border: "0.5px solid var(--edge-hairline)",
                backdropFilter: "blur(6px)",
              }}
            >
              {viewportFocused ? "已聚焦 · 可键入 / 滚轮 / 点击" : "点击画面直接交互"}
            </div>
          ) : null}
        </div>
        )
      ) : (
        <div className="flex min-h-[210px] flex-1 flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] px-4 py-6 text-center">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)]"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {loadingStatus ? (
              <Loader2 size={17} className="animate-spin" />
            ) : (
              <Globe size={17} strokeWidth={1.65} />
            )}
          </div>
          <span className="text-[13px] font-medium tracking-[-0.01em] text-[var(--ink-primary)]">
            {compact ? "房间浏览器" : "房间专属浏览器"}
          </span>

          <button
            type="button"
            disabled={launching}
            onClick={() => void handleLaunch()}
            className="tp-press inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[var(--ink-primary)] px-4 text-[12px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {launching ? (
              <Loader2 size={12.5} className="animate-spin" />
            ) : (
              <Play size={10.5} fill="currentColor" />
            )}
            <span>{launching ? "正在启动…" : "启动"}</span>
          </button>

          <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
            {PRESET_URLS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={launching}
                onClick={() => void handleLaunch(preset.url)}
                className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-full bg-transparent px-2.5 text-[10.5px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <span>{preset.label}</span>
              </button>
            ))}
          </div>

          {!chromeAvailable ? (
            <span className="text-[10.5px] text-[var(--ink-muted)]">
              未检测到系统 Chrome（将使用内置后台浏览器）
            </span>
          ) : null}
        </div>
      )}
      </div>

      {/* Inline OAuth Headed-Chrome Login Banner */}
      {showHeadedLoginBanner ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
          style={{
            borderTop: "0.5px solid var(--edge-hairline)",
            background: "color-mix(in srgb, var(--bg-subtle) 85%, transparent)",
            color: "var(--ink-primary)",
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <ShieldAlert size={12.5} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate text-[11px] text-[var(--ink-secondary)]">
              {headedLoginTip || "检测到严格 OAuth 登录页，建议使用真实 Chrome 完成登录（自动共享登录态）"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {canSyncCookies ? (
              <button
                type="button"
                disabled={syncingCookies}
                onClick={() => void handleSyncCookiesFromChrome()}
                className="tp-press inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[5px] bg-transparent px-2 text-[10.5px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                {syncingCookies ? (
                  <Loader2 size={10.5} className="animate-spin" />
                ) : (
                  <RotateCw size={10} />
                )}
                <span>同步登录态</span>
              </button>
            ) : null}
            <button
              type="button"
              disabled={openingHeadedChrome}
              onClick={() => void handleOpenHeadedChrome()}
              className="tp-press inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[5px] border-0 bg-[var(--ink-primary)] px-2 text-[10.5px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {openingHeadedChrome ? (
                <Loader2 size={10.5} className="animate-spin" />
              ) : (
                <LogIn size={10.5} />
              )}
              <span>真实 Chrome 登录</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setHeadedBannerDismissed(true);
                setHeadedLoginActive(false);
              }}
              aria-label="关闭登录提示"
              className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <X size={11} />
            </button>
          </div>
        </div>
      ) : null}

      {cookieSyncNotice ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-1 text-[11px]"
          style={{
            borderTop: "0.5px solid var(--edge-hairline)",
            background: "color-mix(in srgb, var(--status-online) 10%, transparent)",
            color: "var(--ink-primary)",
          }}
        >
          <span className="truncate">{cookieSyncNotice}</span>
          <button
            type="button"
            onClick={() => setCookieSyncNotice(null)}
            aria-label="关闭同步提示"
            className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X size={11} />
          </button>
        </div>
      ) : null}

      {/* Error Banner */}
      {error ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
          style={{
            borderTop: "0.5px solid var(--edge-hairline)",
            color: "var(--status-danger)",
          }}
        >
          <span className="truncate">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X size={11} />
          </button>
        </div>
      ) : null}

      {/* Bottom: Pinned Compact Controls (Multi-Tab strip + URL Bar + Identity/Expand Row) */}
      <div
        className="flex shrink-0 flex-col bg-[var(--bg-elevated)]"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        {/* Multi-Tab & Active Bot Bar (when 2+ tabs or activeBotName present) */}
        {showTabOrBotBar ? (
          <div
            className="flex shrink-0 items-center gap-1 overflow-x-auto px-2 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {activeBotName ? (
              <span
                className="inline-flex h-[21px] shrink-0 items-center gap-1 rounded-full px-2 text-[10.5px] font-medium text-[var(--ink-primary)]"
                style={{
                  background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                  border: "0.5px solid color-mix(in srgb, var(--status-online) 30%, transparent)",
                }}
              >
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse"
                  style={{ background: "var(--status-online)" }}
                />
                <span className="max-w-[110px] truncate">{activeBotName} 正在操作</span>
              </span>
            ) : null}

            {tabs.map((tab) => (
              <div
                key={tab.id}
                role="tab"
                tabIndex={0}
                aria-selected={Boolean(tab.active)}
                onClick={() => void sendSimpleAction("select_tab", { tabId: tab.id })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    void sendSimpleAction("select_tab", { tabId: tab.id });
                  }
                }}
                className={cn(
                  "group inline-flex h-[21px] max-w-[132px] shrink-0 cursor-pointer items-center gap-1 rounded-[5px] px-1.5 text-[10.5px] transition-colors",
                  tab.active
                    ? "bg-[var(--bg-subtle)] font-medium text-[var(--ink-primary)]"
                    : "text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                )}
              >
                <span className="truncate">{tab.title || tab.url || "新标签页"}</span>
                <button
                  type="button"
                  aria-label="关闭标签页"
                  title="关闭标签页"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void handleCloseTab(tab.id);
                  }}
                  className={cn(
                    "inline-flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                    tab.active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-100",
                  )}
                >
                  <X size={9.5} />
                </button>
              </div>
            ))}

            <button
              type="button"
              aria-label="新建标签页"
              title="新建标签页"
              onClick={() => void sendSimpleAction("new_tab", { url: "https://www.google.com" })}
              className="inline-flex h-[21px] w-[21px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
            >
              <Plus size={11} />
            </button>
          </div>
        ) : null}

        {/* Middle: Clean Single Row (Profile Selector + URL Input Bar) */}
        <div className="flex shrink-0 items-center gap-1.5 px-2 py-1.5">
          {/* 账号身份 Profile Selector */}
          <button
            ref={profileBtnRef}
            type="button"
            title={`当前账号身份：${activeProfile.name}（跨房共享登录态）`}
            onClick={(e) => {
              if (profileMenuAnchor) {
                setProfileMenuAnchor(null);
                return;
              }
              const r = e.currentTarget.getBoundingClientRect();
              const width = 228;
              const pad = 10;
              const left =
                typeof window !== "undefined"
                  ? Math.min(Math.max(pad, r.left), Math.max(pad, window.innerWidth - width - pad))
                  : r.left;
              const bottom =
                typeof window !== "undefined" ? Math.max(pad, window.innerHeight - r.top + 6) : 64;
              setProfileMenuAnchor({ left, bottom });
            }}
            className="tp-press inline-flex h-[26px] max-w-[140px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2 text-[11px] font-medium whitespace-nowrap text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            <UserRound size={11} strokeWidth={1.85} className="shrink-0 text-[var(--ink-tertiary)]" />
            <span className="truncate">{activeProfile.name}</span>
            <ChevronDown size={10.5} className="shrink-0 opacity-60" />
          </button>

          {isSurfaceActive && !splitBrowserOpen ? (
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => void sendSimpleAction("back")}
                title="后退"
                aria-label="后退"
                className="tp-press inline-flex h-[24px] w-[20px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
              >
                <ArrowLeft size={11.5} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                onClick={() => void sendSimpleAction("forward")}
                title="前进"
                aria-label="前进"
                className="tp-press inline-flex h-[24px] w-[20px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
              >
                <ArrowRight size={11.5} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                onClick={() => void sendSimpleAction("reload")}
                title="刷新"
                aria-label="刷新"
                className="tp-press inline-flex h-[24px] w-[20px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
              >
                <RotateCw size={11} strokeWidth={1.8} />
              </button>
            </div>
          ) : null}

          <input
            type="text"
            value={urlInput}
            onFocus={() => {
              urlFocusedRef.current = true;
            }}
            onBlur={() => {
              urlFocusedRef.current = false;
            }}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleNavigate();
              }
            }}
            placeholder="输入网址或搜索词…"
            className="font-mono-code h-[26px] min-w-0 flex-1 rounded-[6px] bg-transparent px-2 text-[11px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)] focus:bg-[var(--bg-subtle)]"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          />

          {isSurfaceActive && !splitBrowserOpen ? (
            <button
              type="button"
              disabled={stopping}
              onClick={() => void handleStop()}
              title="停止本房浏览器"
              aria-label="停止本房浏览器"
              className="tp-press inline-flex h-[26px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)]"
            >
              {stopping ? (
                <Loader2 size={11.5} className="animate-spin" />
              ) : (
                <Square size={10} fill="currentColor" />
              )}
            </button>
          ) : null}
        </div>
      </div>

      {/* Portal Profile Selector Dropdown (opens upward above bottom control bar) */}
      {profileMenuAnchor && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={profileMenuRef}
              role="dialog"
              aria-label="选择浏览器账号身份"
              className="flex w-[228px] flex-col gap-1 rounded-[12px] p-1.5 select-none"
              style={{
                position: "fixed",
                left: profileMenuAnchor.left,
                bottom: profileMenuAnchor.bottom,
                zIndex: 9620,
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <div className="flex items-center justify-between px-2 pt-0.5 pb-1">
                <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                  账号身份
                </span>
                <span className="text-[10px] text-[var(--ink-muted)]">跨房共享登录态</span>
              </div>

              <div className="flex max-h-[160px] flex-col gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {profiles.map((prof) => {
                  const selected = prof.id === activeProfile.id;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      onClick={() => void handleSelectProfile(prof.id)}
                      className={cn(
                        "tp-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border-0 px-2 py-1.5 text-left text-[12px] outline-none transition-colors",
                        selected
                          ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                          : "bg-transparent font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      <span className="truncate">{prof.name}</span>
                      {selected ? (
                        <Check size={12} strokeWidth={2.25} className="shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <div
                className="my-0.5 h-[0.5px] w-full shrink-0"
                style={{ background: "var(--edge-hairline)" }}
              />

              {creatingProfileOpen ? (
                <div className="flex items-center gap-1 px-1 py-0.5">
                  <input
                    type="text"
                    autoFocus
                    value={newProfileName}
                    onChange={(e) => setNewProfileName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleCreateProfile();
                      } else if (e.key === "Escape") {
                        setCreatingProfileOpen(false);
                        setNewProfileName("");
                      }
                    }}
                    placeholder="如：工作号 / 运营号"
                    className="h-[24px] min-w-0 flex-1 rounded-[6px] bg-transparent px-2 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  />
                  <button
                    type="button"
                    disabled={savingProfile || !newProfileName.trim()}
                    onClick={() => void handleCreateProfile()}
                    className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center rounded-[6px] border-0 bg-[var(--ink-primary)] px-2 text-[11px] font-medium text-[var(--bg-canvas)] disabled:opacity-45"
                  >
                    {savingProfile ? <Loader2 size={10.5} className="animate-spin" /> : "创建"}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreatingProfileOpen(true)}
                  className="tp-press flex w-full cursor-pointer items-center gap-1.5 rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-left text-[11.5px] text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <Plus size={12} className="shrink-0" />
                  <span>新建身份</span>
                </button>
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
