import type {
  BrowserProfileInfo,
  LiveBrowserScreenshotResponse,
  LiveBrowserTabInfo,
} from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  LogIn,
  PictureInPicture2,
  Play,
  Plus,
  RotateCw,
  ShieldAlert,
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
import { desktopApi } from "../../lib/api.ts";

const DEFAULT_PROFILE_LIST: BrowserProfileInfo[] = [
  { id: "default", name: "默认", builtIn: true },
];

const STRICT_OAUTH_HOSTS = new Set([
  "accounts.google.com",
  "login.microsoftonline.com",
  "appleid.apple.com",
]);

function isStrictOAuthUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (STRICT_OAUTH_HOSTS.has(host) || host.startsWith("accounts.google.")) {
      return true;
    }
    if (
      (host === "google.com" || host.endsWith(".google.com")) &&
      parsed.pathname.toLowerCase().startsWith("/signin")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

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

function isVisibleOverlayElement(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return true;
  if (el.hidden) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function hasBlockingModalInDom(): boolean {
  if (typeof document === "undefined") return false;
  if (document.visibilityState === "hidden") return true;
  if (document.querySelector(".tp-modal-backdrop")) return true;
  const dialogs = document.querySelectorAll('[role="dialog"]');
  for (const el of dialogs) {
    if (isVisibleOverlayElement(el)) return true;
  }
  const fixedOverlays = document.querySelectorAll(".fixed.inset-0");
  for (const el of fixedOverlays) {
    if (isVisibleOverlayElement(el)) return true;
  }
  return false;
}

export interface BrowserSplitPaneProps {
  roomId?: string;
  initialUrl?: string | null;
  onClose: () => void;
}

export function BrowserSplitPane({ roomId, initialUrl, onClose }: BrowserSplitPaneProps) {
  const hasNativeSplit =
    typeof window !== "undefined" && typeof window.threePace?.browserAttachSplit === "function";

  const [running, setRunning] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [openingSystemChrome, setOpeningSystemChrome] = useState(false);
  const [openingHeadedChrome, setOpeningHeadedChrome] = useState(false);
  const [syncingCookies, setSyncingCookies] = useState(false);
  const [headedLoginActive, setHeadedLoginActive] = useState(false);
  const [requiresHeadedLogin, setRequiresHeadedLogin] = useState(false);
  const [headedLoginTip, setHeadedLoginTip] = useState<string | null>(null);
  const [dismissedOAuthUrl, setDismissedOAuthUrl] = useState<string | null>(null);
  const [oauthStatusNotice, setOauthStatusNotice] = useState<string | null>(null);
  const [poppingOut, setPoppingOut] = useState(false);
  const [activeBotName, setActiveBotName] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState(initialUrl || "https://www.google.com");
  const [currentUrl, setCurrentUrl] = useState("");
  const [currentTitle, setCurrentTitle] = useState("");
  const [tabs, setTabs] = useState<LiveBrowserTabInfo[]>([]);
  const [profiles, setProfiles] = useState<BrowserProfileInfo[]>(DEFAULT_PROFILE_LIST);
  const [activeProfileId, setActiveProfileId] = useState<string>("default");
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [creatingProfileOpen, setCreatingProfileOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [screenshot, setScreenshot] = useState<LiveBrowserScreenshotResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overlayBlocking, setOverlayBlocking] = useState<boolean>(() => hasBlockingModalInDom());
  const [nativeAttached, setNativeAttached] = useState(false);

  const viewportContainerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const profileAreaRef = useRef<HTMLDivElement | null>(null);
  const urlFocusedRef = useRef(false);
  const pollingInFlightRef = useRef(false);
  const lastWheelAtRef = useRef(0);
  const attachedRef = useRef(false);
  const detachedRef = useRef(true);
  const currentUrlRef = useRef(currentUrl);
  currentUrlRef.current = currentUrl;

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

  const browserPartition = useMemo(() => {
    const safeId =
      (activeProfileId || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "default";
    return `persist:browser-${safeId}`;
  }, [activeProfileId]);

  const isOnStrictOAuth = useMemo(() => isStrictOAuthUrl(currentUrl), [currentUrl]);
  const showOAuthBanner =
    headedLoginActive ||
    ((isOnStrictOAuth || requiresHeadedLogin) && dismissedOAuthUrl !== (currentUrl || "__oauth__"));

  const applyStatusResponse = useCallback(
    (res: {
      running?: boolean;
      url?: string;
      title?: string;
      tabs?: LiveBrowserTabInfo[];
      profileId?: string;
      profiles?: BrowserProfileInfo[];
      activeBotName?: string | null;
      requiresHeadedLogin?: boolean;
      headedLoginTip?: string;
    }) => {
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
          setActiveBotName(null);
          setRequiresHeadedLogin(false);
          setHeadedLoginTip(null);
        }
      }
      if (Array.isArray(res.tabs)) setTabs(res.tabs);
      if (Array.isArray(res.profiles) && res.profiles.length > 0) setProfiles(res.profiles);
      if (res.profileId) setActiveProfileId(res.profileId);
      if (res.activeBotName !== undefined) setActiveBotName(res.activeBotName ?? null);
      if (res.url) {
        setCurrentUrl(res.url);
        if (!urlFocusedRef.current) setUrlInput(res.url);
      }
      if (res.title) setCurrentTitle(res.title);
    },
    [],
  );

  const syncStatus = useCallback(async () => {
    const res = await desktopApi.browserStatus(roomId);
    applyStatusResponse(res);
    if (!res.profiles || res.profiles.length === 0) {
      const profRes = await desktopApi.browserProfiles();
      if (profRes.ok && profRes.profiles.length > 0) {
        setProfiles(profRes.profiles);
      }
    }
    return res;
  }, [roomId, applyStatusResponse]);

  const detachNativeSplit = useCallback(
    (targetRoomId?: string) => {
      if (!hasNativeSplit) return;
      if (detachedRef.current && !attachedRef.current) return;
      detachedRef.current = true;
      attachedRef.current = false;
      setNativeAttached(false);
      void window.threePace?.browserDetachSplit?.({ roomId: targetRoomId ?? roomId });
    },
    [hasNativeSplit, roomId],
  );

  const readViewportBounds = useCallback(() => {
    const el = viewportContainerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width < 40 || height < 40) return null;
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width,
      height,
    };
  }, []);

  // Watch DOM for modals/dialogs or document visibility changes so native WebContentsView NEVER covers overlays
  useEffect(() => {
    if (!hasNativeSplit) return;
    const checkOverlay = () => {
      setOverlayBlocking(hasBlockingModalInDom());
    };
    checkOverlay();
    const observer = new MutationObserver(checkOverlay);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "aria-modal", "role", "style", "hidden"],
    });
    document.addEventListener("visibilitychange", checkOverlay);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", checkOverlay);
    };
  }, [hasNativeSplit]);

  // Close profile menu on outside click / Escape
  useEffect(() => {
    if (!profileMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (profileAreaRef.current?.contains(e.target as Node | null)) return;
      setProfileMenuOpen(false);
      setCreatingProfileOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setProfileMenuOpen(false);
        setCreatingProfileOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [profileMenuOpen]);

  // Ensure room browser is running & sync status on mount / room switch
  useEffect(() => {
    let cancelled = false;
    setError(null);
    setScreenshot(null);
    setProfileMenuOpen(false);
    setCreatingProfileOpen(false);
    setHeadedLoginActive(false);
    setRequiresHeadedLogin(false);
    setHeadedLoginTip(null);
    setDismissedOAuthUrl(null);
    setOauthStatusNotice(null);

    const init = async () => {
      const status = await syncStatus();
      if (cancelled) return;
      if (!status.running) {
        setLaunching(true);
        try {
          const targetUrl = normalizeNavUrl(initialUrl || urlInput || "https://www.google.com");
          const launchRes = await desktopApi.browserLaunch(targetUrl, roomId, activeProfileId);
          if (!cancelled) {
            if (launchRes.ok && launchRes.running) {
              applyStatusResponse(launchRes);
              setRunning(true);
            } else if (launchRes.error) {
              setError(launchRes.error);
            }
          }
        } finally {
          if (!cancelled) setLaunching(false);
        }
      }
    };

    void init();
    const statusTimer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void desktopApi.browserStatus(roomId).then((statusRes) => {
        if (!cancelled) applyStatusResponse(statusRes);
      });
    }, 3000);

    return () => {
      cancelled = true;
      window.clearInterval(statusTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  // Native Electron WebContentsView attach / bounds sync / detach lifecycle
  const shouldSuspendNative = overlayBlocking || profileMenuOpen;

  useEffect(() => {
    if (!hasNativeSplit) return;
    if (shouldSuspendNative) {
      if (attachedRef.current) {
        detachNativeSplit(roomId);
      }
      return;
    }

    let cancelled = false;
    let rafId = 0;

    const syncBounds = (isInitial: boolean) => {
      if (cancelled) return;
      const bounds = readViewportBounds();
      if (!bounds) return;

      if (isInitial || !attachedRef.current) {
        attachedRef.current = true;
        detachedRef.current = false;
        setNativeAttached(true);
        void window.threePace
          ?.browserAttachSplit?.({
            roomId,
            bounds,
            url: currentUrlRef.current || normalizeNavUrl(initialUrl || urlInput),
            profileId: activeProfileId,
          })
          .then((res) => {
            if (cancelled) return;
            if (res && res.ok === false) {
              attachedRef.current = false;
              detachedRef.current = true;
              setNativeAttached(false);
              if (res.error) setError(res.error);
            }
          })
          .catch(() => {
            if (!cancelled) {
              attachedRef.current = false;
              detachedRef.current = true;
              setNativeAttached(false);
            }
          });
      } else {
        void window.threePace?.browserUpdateSplitBounds?.({
          roomId,
          bounds,
        });
      }
    };

    const scheduleBoundsUpdate = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncBounds(false);
      });
    };

    // Initial attach on next frame so layout has settled
    rafId = window.requestAnimationFrame(() => {
      rafId = 0;
      syncBounds(true);
    });

    const el = viewportContainerRef.current;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleBoundsUpdate) : null;
    if (el && ro) ro.observe(el);
    window.addEventListener("resize", scheduleBoundsUpdate);

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", scheduleBoundsUpdate);
      detachNativeSplit(roomId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasNativeSplit, shouldSuspendNative, roomId, readViewportBounds, detachNativeSplit]);

  // Explicitly resync native WebContentsView bounds whenever top banners appear/disappear
  useEffect(() => {
    if (!hasNativeSplit || shouldSuspendNative || !attachedRef.current) return;
    let raf1 = 0;
    let raf2 = 0;
    const pushBounds = () => {
      if (!attachedRef.current) return;
      const bounds = readViewportBounds();
      if (!bounds) return;
      void window.threePace?.browserUpdateSplitBounds?.({ roomId, bounds });
    };
    raf1 = window.requestAnimationFrame(() => {
      pushBounds();
      raf2 = window.requestAnimationFrame(pushBounds);
    });
    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [
    hasNativeSplit,
    shouldSuspendNative,
    roomId,
    readViewportBounds,
    showOAuthBanner,
    oauthStatusNotice,
    error,
    headedLoginTip,
  ]);

  // Auto-dismiss transient cookie sync status notice
  useEffect(() => {
    if (!oauthStatusNotice) return;
    const timer = window.setTimeout(() => {
      setOauthStatusNotice(null);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [oauthStatusNotice]);

  // Fallback interactive JPEG preview polling when NOT using native WebContentsView (web mode or native suspended)
  useEffect(() => {
    if (!running || (hasNativeSplit && nativeAttached && !shouldSuspendNative)) return;

    let cancelled = false;
    const captureOnce = async () => {
      if (cancelled || pollingInFlightRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      pollingInFlightRef.current = true;
      try {
        const res = await desktopApi.browserScreenshot(roomId, activeTabId);
        if (cancelled) return;
        if (res.ok && res.dataUrl) {
          setScreenshot(res);
          if (res.url && res.url !== currentUrlRef.current) {
            setCurrentUrl(res.url);
            if (!urlFocusedRef.current) setUrlInput(res.url);
          }
          if (res.title) setCurrentTitle(res.title);
          if (res.activeBotName !== undefined) setActiveBotName(res.activeBotName ?? null);
          if (res.profileId) setActiveProfileId(res.profileId);
        }
      } finally {
        pollingInFlightRef.current = false;
      }
    };

    void captureOnce();
    const timer = window.setInterval(() => {
      void captureOnce();
    }, 650);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [running, hasNativeSplit, nativeAttached, shouldSuspendNative, roomId, activeTabId]);

  const handleLaunch = async (targetUrl?: string) => {
    if (launching) return;
    const url = normalizeNavUrl(targetUrl || urlInput || "https://www.google.com");
    setLaunching(true);
    setError(null);
    setUrlInput(url);
    try {
      const res = await desktopApi.browserLaunch(url, roomId, activeProfileId);
      if (res.ok && res.running) {
        applyStatusResponse(res);
        setRunning(true);
      } else if (res.error) {
        setError(res.error);
      }
    } finally {
      setLaunching(false);
    }
  };

  const handleNavigate = async (raw?: string) => {
    const url = normalizeNavUrl(raw ?? urlInput);
    setUrlInput(url);
    setError(null);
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
    if (!running) return;
    const res = await desktopApi.browserAction({ roomId, action, ...extra });
    applyStatusResponse(res);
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
        if (!urlFocusedRef.current) setUrlInput("https://www.google.com");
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
            setCurrentUrl(nextActive.url || "");
            setCurrentTitle(nextActive.title || "");
            if (!urlFocusedRef.current) setUrlInput(nextActive.url || "");
          }
        }
      }
    }
    if (running) {
      const res = await desktopApi.browserAction({ roomId, action: "close_tab", tabId });
      applyStatusResponse(res);
      if (!res.ok && res.error) setError(res.error);
    }
  };

  const handleSelectProfile = async (profileId: string) => {
    setActiveProfileId(profileId);
    setProfileMenuOpen(false);
    setCreatingProfileOpen(false);
    setError(null);
    if (running) {
      const res = await desktopApi.browserAction({ roomId, action: "set_profile", profileId });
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
      const res = await desktopApi.browserCreateProfile(name);
      let createdId: string | undefined;
      if (res.ok) {
        if (res.profiles && res.profiles.length > 0) {
          setProfiles(res.profiles);
        } else if (res.profile) {
          setProfiles((prev) =>
            prev.some((p) => p.id === res.profile!.id) ? prev : [...prev, res.profile!],
          );
        }
        createdId = res.profile?.id ?? res.profileId;
      } else if (res.error) {
        setError(res.error);
        return;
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

  const handleOpenHeadedChrome = async () => {
    if (openingHeadedChrome) return;
    setOpeningHeadedChrome(true);
    setError(null);
    setOauthStatusNotice(null);
    setDismissedOAuthUrl(null);
    setHeadedLoginActive(true);
    try {
      const targetUrl = normalizeNavUrl(currentUrl || "https://console.cloud.google.com/");
      const res = await desktopApi.openLiveBrowserHeaded(roomId, targetUrl, activeProfileId);
      if (res.ok) {
        applyStatusResponse(res);
        setHeadedLoginTip("已在真实 Chrome 打开，登录完成后点「同步登录态」");
      } else if (res.error) {
        setError(res.error);
      }
    } finally {
      setOpeningHeadedChrome(false);
    }
  };

  const handleSyncCookiesFromChrome = async () => {
    if (syncingCookies) return;
    setSyncingCookies(true);
    setError(null);
    setOauthStatusNotice(null);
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
      const syncFn =
        window.threePace?.syncBrowserCookies ?? window.threePaceDesktop?.syncBrowserCookies;
      let importedCount = res.cookies.length;
      if (typeof syncFn === "function") {
        const importedRes = await syncFn(browserPartition, res.cookies);
        if (!importedRes.ok) {
          setError(importedRes.error || "导入登录态到内置浏览器失败");
          return;
        }
        importedCount = importedRes.imported;
      }
      setHeadedLoginActive(false);
      setRequiresHeadedLogin(false);
      setHeadedLoginTip(null);
      setOauthStatusNotice(`已同步 ${importedCount} 条 Cookie，正在刷新页面…`);
      const reloadRes = await desktopApi.browserAction({ roomId, action: "reload" });
      applyStatusResponse(reloadRes);
      if (!reloadRes.ok && reloadRes.error) {
        setError(reloadRes.error);
      }
    } finally {
      setSyncingCookies(false);
    }
  };

  const handleOpenSystemChrome = async () => {
    if (openingSystemChrome) return;
    setOpeningSystemChrome(true);
    setError(null);
    try {
      const targetUrl = normalizeNavUrl(currentUrl || urlInput || "https://www.google.com");
      const res = await desktopApi.browserAction({
        roomId,
        action: "open_system_chrome",
        url: targetUrl,
        profileId: activeProfileId,
      });
      if (!res.ok && res.error) setError(res.error);
    } finally {
      setOpeningSystemChrome(false);
    }
  };

  const handlePopoutWindow = async () => {
    if (poppingOut) return;
    setPoppingOut(true);
    setError(null);
    try {
      detachNativeSplit(roomId);
      if (typeof window.threePace?.browserPopoutWindow === "function") {
        const res = await window.threePace.browserPopoutWindow({ roomId });
        if (res?.ok === false && res.error) {
          setError(res.error);
          return;
        }
      } else {
        const res = await desktopApi.browserAction({ roomId, action: "detach" });
        if (!res.ok && res.error) {
          setError(res.error);
          return;
        }
      }
      onClose();
    } finally {
      setPoppingOut(false);
    }
  };

  const handleCloseSplit = () => {
    detachNativeSplit(roomId);
    onClose();
  };

  // Fallback JPEG interaction handlers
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
    if (localX < 0 || localY < 0 || localX > renderW || localY > renderH) return null;
    return {
      x: Math.round((localX / renderW) * targetW),
      y: Math.round((localY / renderH) * targetH),
    };
  };

  const handleViewportClick = (e: ReactMouseEvent<HTMLImageElement>) => {
    if (!running) return;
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
    if (!running || (hasNativeSplit && nativeAttached)) return;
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
    if (!running || (hasNativeSplit && nativeAttached)) return;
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

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{
        background: "var(--bg-canvas)",
        borderLeft: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Row 1: Compact Tab Strip + Close */}
      <div
        className="flex h-[36px] shrink-0 items-center gap-1 px-2"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {activeBotName ? (
            <span
              className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full px-2 text-[10.5px] font-medium text-[var(--ink-primary)]"
              style={{
                background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-online) 30%, transparent)",
              }}
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse"
                style={{ background: "var(--status-online)" }}
              />
              <span className="max-w-[110px] truncate">{activeBotName}</span>
            </span>
          ) : null}

          {tabs.length > 0 ? (
            tabs.map((tab) => (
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
                  "group inline-flex h-[24px] max-w-[156px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-[11px] transition-colors",
                  tab.active
                    ? "bg-[var(--bg-subtle)] font-medium text-[var(--ink-primary)]"
                    : "text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                )}
              >
                <Globe size={11} strokeWidth={1.75} className="shrink-0 opacity-65" />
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
            ))
          ) : (
            <div className="inline-flex h-[24px] items-center gap-1.5 px-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)]">
              <Globe size={12} strokeWidth={1.75} className="shrink-0 opacity-70" />
              <span className="truncate">{currentTitle || "内置浏览器"}</span>
            </div>
          )}

          <button
            type="button"
            aria-label="新建标签页"
            title="新建标签页"
            disabled={!running}
            onClick={() => void sendSimpleAction("new_tab", { url: "https://www.google.com" })}
            className="inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
          >
            <Plus size={12} />
          </button>
        </div>

        <button
          type="button"
          onClick={handleCloseSplit}
          title="收起浏览器分屏"
          aria-label="收起"
          className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11px] font-medium text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          <span>收起</span>
          <X size={13} strokeWidth={1.85} />
        </button>
      </div>

      {/* Row 2: Nav Row (← → ↻ URL input | Profile | Chrome | Popout) */}
      <div
        className="relative flex h-[38px] shrink-0 items-center gap-1.5 px-2"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            disabled={!running}
            onClick={() => void sendSimpleAction("back")}
            title="后退"
            aria-label="后退"
            className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
          >
            <ArrowLeft size={13} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            disabled={!running}
            onClick={() => void sendSimpleAction("forward")}
            title="前进"
            aria-label="前进"
            className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
          >
            <ArrowRight size={13} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            disabled={!running}
            onClick={() => void sendSimpleAction("reload")}
            title="刷新"
            aria-label="刷新"
            className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
          >
            <RotateCw size={12.5} strokeWidth={1.8} />
          </button>
        </div>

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
          className="font-mono-code h-[26px] min-w-0 flex-1 rounded-[7px] bg-transparent px-2.5 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)] focus:bg-[var(--bg-subtle)]"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        />

        {/* Shared Profile Switcher */}
        <div ref={profileAreaRef} className="relative shrink-0">
          <button
            type="button"
            title={`当前账号身份：${activeProfile.name}（跨房共享登录态）`}
            onClick={() => setProfileMenuOpen((v) => !v)}
            className="tp-press inline-flex h-[26px] max-w-[110px] cursor-pointer items-center gap-1 rounded-[7px] bg-transparent px-2 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            <UserRound size={11.5} strokeWidth={1.85} className="shrink-0 text-[var(--ink-tertiary)]" />
            <span className="truncate">{activeProfile.name}</span>
            <ChevronDown size={10.5} className="shrink-0 opacity-60" />
          </button>

          {profileMenuOpen ? (
            <div
              role="dialog"
              aria-label="切换浏览器账号身份"
              className="absolute top-[32px] right-0 z-50 flex w-[224px] flex-col gap-1 rounded-[12px] p-1.5 select-none"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <div className="flex items-center justify-between px-2 pt-0.5 pb-1">
                <span className="text-[11px] font-medium text-[var(--ink-secondary)]">账号身份</span>
                <span className="text-[10px] text-[var(--ink-muted)]">跨房共享登录态</span>
              </div>

              <div className="flex max-h-[160px] flex-col gap-0.5 overflow-y-auto">
                {profiles.map((prof) => {
                  const selected = prof.id === activeProfile.id;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      onClick={() => void handleSelectProfile(prof.id)}
                      className={cn(
                        "tp-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border-0 px-2 py-1.5 text-left text-[12px]",
                        selected
                          ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                          : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      <span className="truncate">{prof.name}</span>
                      {selected ? <Check size={12} strokeWidth={2.2} className="shrink-0" /> : null}
                    </button>
                  );
                })}
              </div>

              <div className="my-0.5 h-[0.5px] w-full" style={{ background: "var(--edge-hairline)" }} />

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
                    placeholder="如：工作号"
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
                  className="tp-press flex w-full cursor-pointer items-center gap-1.5 rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <Plus size={12} />
                  <span>新建身份</span>
                </button>
              )}
            </div>
          ) : null}
        </div>

        {/* 在 Chrome 中登录（真实 Chrome OAuth + Cookie 同步） */}
        <button
          type="button"
          disabled={openingHeadedChrome}
          onClick={() => void handleOpenHeadedChrome()}
          title="用真实 Chrome 登录并同步登录态"
          aria-label="在 Chrome 中登录"
          className={cn(
            "tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium transition-colors disabled:opacity-45",
            showOAuthBanner
              ? "bg-[var(--bg-active)] text-[var(--ink-primary)]"
              : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
          )}
          style={{
            border: showOAuthBanner
              ? "0.5px solid var(--edge-strong)"
              : "0.5px solid var(--edge-hairline)",
          }}
        >
          {openingHeadedChrome ? (
            <Loader2 size={11.5} className="animate-spin" />
          ) : (
            <KeyRound size={11.5} strokeWidth={1.85} />
          )}
          <span className="hidden sm:inline">Chrome 登录</span>
        </button>

        {/* 系统 Chrome 打开 */}
        <button
          type="button"
          disabled={openingSystemChrome}
          onClick={() => void handleOpenSystemChrome()}
          title="用系统 Chrome 打开（适合 Google OAuth 登录等场景）"
          aria-label="系统 Chrome 打开"
          className="tp-press inline-flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          {openingSystemChrome ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <ExternalLink size={12} strokeWidth={1.8} />
          )}
        </button>

        {/* 弹出独立窗 */}
        <button
          type="button"
          disabled={poppingOut}
          onClick={() => void handlePopoutWindow()}
          title="弹出独立窗口"
          aria-label="弹出独立窗"
          className="tp-press inline-flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          {poppingOut ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <PictureInPicture2 size={12.5} strokeWidth={1.8} />
          )}
        </button>
      </div>

      {/* Inline Real-Chrome OAuth Login & Cookie Sync Banner */}
      {showOAuthBanner ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11.5px]"
          style={{
            borderBottom: "0.5px solid var(--edge-hairline)",
            background: "color-mix(in srgb, var(--bg-subtle) 88%, transparent)",
            color: "var(--ink-primary)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <ShieldAlert size={13} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate text-[11.5px] text-[var(--ink-secondary)]">
              {headedLoginTip ||
                "Google 等严格 OAuth 页面禁止内嵌窗口直接登录，可一键在正版 Chrome 登录并同步回来"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={openingHeadedChrome}
              onClick={() => void handleOpenHeadedChrome()}
              className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {openingHeadedChrome ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <LogIn size={11} />
              )}
              <span>真实 Chrome 登录</span>
            </button>
            <button
              type="button"
              disabled={syncingCookies}
              onClick={() => void handleSyncCookiesFromChrome()}
              className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2.5 text-[11px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{ border: "0.5px solid var(--edge-strong)" }}
            >
              {syncingCookies ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <RotateCw size={10.5} />
              )}
              <span>同步登录态</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setDismissedOAuthUrl(currentUrl || "__oauth__");
                setHeadedLoginActive(false);
                setHeadedLoginTip(null);
              }}
              aria-label="关闭登录提示"
              title="关闭提示"
              className="shrink-0 cursor-pointer border-0 bg-transparent p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <X size={12} />
            </button>
          </div>
        </div>
      ) : null}

      {oauthStatusNotice ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5 text-[11.5px]"
          style={{
            borderBottom: "0.5px solid var(--edge-hairline)",
            background: "color-mix(in srgb, var(--status-online) 10%, transparent)",
            color: "var(--ink-primary)",
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <Check size={12.5} strokeWidth={2.2} className="shrink-0 text-[var(--status-online)]" />
            <span className="truncate">{oauthStatusNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setOauthStatusNotice(null)}
            aria-label="关闭同步提示"
            className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X size={12} />
          </button>
        </div>
      ) : null}

      {error ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5 text-[11.5px]"
          style={{
            borderBottom: "0.5px solid var(--edge-hairline)",
            color: "var(--status-danger)",
          }}
        >
          <span className="truncate">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X size={12} />
          </button>
        </div>
      ) : null}

      {/* Viewport Container: Native WebContentsView overlays this rect in Electron; JPEG interactive preview in web mode */}
      <div
        ref={viewportContainerRef}
        tabIndex={0}
        onWheel={handleViewportWheel}
        onKeyDown={handleViewportKeyDown}
        className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden outline-none"
        style={{ background: "var(--bg-subtle)" }}
      >
        {hasNativeSplit && nativeAttached && !shouldSuspendNative ? (
          <div className="pointer-events-none flex flex-col items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
            <Globe size={18} strokeWidth={1.5} className="opacity-50" />
            <span>原生浏览器视图已挂载</span>
          </div>
        ) : running && screenshot?.dataUrl ? (
          <img
            ref={imgRef}
            src={screenshot.dataUrl}
            alt={currentTitle || currentUrl || "3pace 实时浏览器"}
            draggable={false}
            onClick={handleViewportClick}
            className="h-full w-full cursor-pointer object-contain select-none"
          />
        ) : launching ? (
          <div className="flex flex-col items-center gap-2 text-[12px] text-[var(--ink-tertiary)]">
            <Loader2 size={18} className="animate-spin text-[var(--ink-muted)]" />
            <span>正在启动房间浏览器…</span>
          </div>
        ) : !running ? (
          <div className="flex flex-col items-center gap-2.5 text-center">
            <Globe size={20} strokeWidth={1.6} className="text-[var(--ink-muted)]" />
            <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">
              浏览器尚未启动
            </span>
            <button
              type="button"
              onClick={() => void handleLaunch()}
              className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[8px] border-0 bg-[var(--ink-primary)] px-3 text-[12px] font-medium text-[var(--bg-canvas)]"
            >
              <Play size={10.5} fill="currentColor" />
              <span>启动浏览器</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1.5 text-[11.5px] text-[var(--ink-tertiary)]">
            <Loader2 size={16} className="animate-spin text-[var(--ink-muted)]" />
            <span>正在连接画面…</span>
          </div>
        )}
      </div>
    </div>
  );
}
