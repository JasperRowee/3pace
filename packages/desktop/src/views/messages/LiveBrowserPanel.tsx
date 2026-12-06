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
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  RotateCw,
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
import { desktopApi } from "../../lib/api.ts";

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
  /** Whether the same-window split browser pane is currently open */
  splitBrowserOpen?: boolean;
}

export function LiveBrowserPanel({
  roomId,
  initialUrl,
  active = true,
  compact = true,
  onExpandSplitBrowser,
  splitBrowserOpen = false,
}: LiveBrowserPanelProps) {
  const [running, setRunning] = useState(false);
  const [detached, setDetached] = useState(false);
  const [activeBotName, setActiveBotName] = useState<string | null>(null);
  const [chromeAvailable, setChromeAvailable] = useState(true);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [togglingDetach, setTogglingDetach] = useState(false);
  const [openingSystemChrome, setOpeningSystemChrome] = useState(false);
  const [urlInput, setUrlInput] = useState(initialUrl || "https://www.google.com");
  const [currentUrl, setCurrentUrl] = useState("");
  const [currentTitle, setCurrentTitle] = useState("");
  const [tabs, setTabs] = useState<LiveBrowserTabInfo[]>([]);
  const [profiles, setProfiles] = useState<BrowserProfileInfo[]>(DEFAULT_PROFILE_LIST);
  const [activeProfileId, setActiveProfileId] = useState<string>("default");
  const [profileMenuAnchor, setProfileMenuAnchor] = useState<{ left: number; top: number } | null>(
    null,
  );
  const [creatingProfileOpen, setCreatingProfileOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [screenshot, setScreenshot] = useState<LiveBrowserScreenshotResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewportFocused, setViewportFocused] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const profileBtnRef = useRef<HTMLButtonElement | null>(null);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const urlFocusedRef = useRef(false);
  const pollingInFlightRef = useRef(false);
  const lastWheelAtRef = useRef(0);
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
      chromeAvailable?: boolean;
    }) => {
      if (res.chromeAvailable !== undefined) {
        setChromeAvailable(res.chromeAvailable !== false);
      }
      if (res.running !== undefined) {
        setRunning(Boolean(res.running));
        if (!res.running) {
          setScreenshot(null);
          setDetached(false);
          setActiveBotName(null);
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
      if (res.url) {
        setCurrentUrl(res.url);
        if (!urlFocusedRef.current) {
          setUrlInput(res.url);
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

  // Smart screenshot polling:
  // - Paused completely when !running, !active, or document is hidden
  // - 650ms when actively viewing small preview (!detached)
  // - 1500ms slow-poll while detached so CPU stays whisper-quiet
  useEffect(() => {
    if (!running || !active) return;

    let cancelled = false;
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
          if (res.profileId) setActiveProfileId(res.profileId);
        } else if (res.error && /not running|未启动|stopped/i.test(res.error)) {
          setRunning(false);
          setDetached(false);
          setActiveBotName(null);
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
  }, [running, active, detached, roomId, activeTabId, applyStatusResponse]);

  const handleLaunch = async (targetUrl?: string, overrideProfileId?: string): Promise<boolean> => {
    if (launching) return false;
    const url = normalizeNavUrl(targetUrl || urlInput || "https://www.google.com");
    const chosenProfile = overrideProfileId ?? activeProfileId;
    setLaunching(true);
    setError(null);
    setUrlInput(url);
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
      await desktopApi.browserStop(roomId);
      setRunning(false);
      setDetached(false);
      setActiveBotName(null);
      setScreenshot(null);
      setTabs([]);
    } finally {
      setStopping(false);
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

  const handleToggleDetach = async () => {
    if (togglingDetach) return;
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
      if (!res.ok && res.error) {
        setError(res.error);
      }
    } finally {
      setOpeningSystemChrome(false);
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

  const showTabOrBotBar = running && (tabs.length >= 2 || Boolean(activeBotName));

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Row 1: Compact Nav Bar (← → ↻ URL) */}
      <div
        className="flex shrink-0 items-center gap-1 px-2 py-1.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <button
          type="button"
          disabled={!running}
          onClick={() => void sendSimpleAction("back")}
          title="后退"
          aria-label="后退"
          className="tp-press inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-35"
        >
          <ArrowLeft size={12.5} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          disabled={!running}
          onClick={() => void sendSimpleAction("forward")}
          title="前进"
          aria-label="前进"
          className="tp-press inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-35"
        >
          <ArrowRight size={12.5} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          disabled={!running}
          onClick={() => void sendSimpleAction("reload")}
          title="刷新"
          aria-label="刷新"
          className="tp-press inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-35"
        >
          <RotateCw size={12} strokeWidth={1.8} />
        </button>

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
          className="font-mono-code h-[24px] min-w-0 flex-1 rounded-[6px] bg-transparent px-2 text-[11px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)] focus:bg-[var(--bg-subtle)]"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        />

        {running ? (
          <button
            type="button"
            disabled={stopping}
            onClick={() => void handleStop()}
            title="停止本房浏览器"
            aria-label="停止本房浏览器"
            className="tp-press inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)]"
          >
            {stopping ? (
              <Loader2 size={11.5} className="animate-spin" />
            ) : (
              <Square size={10} fill="currentColor" />
            )}
          </button>
        ) : (
          <button
            type="button"
            disabled={launching}
            onClick={() => void handleLaunch()}
            title="启动本房浏览器"
            className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2 text-[10.5px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {launching ? (
              <Loader2 size={10.5} className="animate-spin" />
            ) : (
              <Play size={9.5} fill="currentColor" />
            )}
            <span>启动</span>
          </button>
        )}
      </div>

      {/* Row 2: Compact Action Row (Profile Selector | 侧面展开/收进后台 | 系统 Chrome 打开) */}
      <div
        className="flex shrink-0 items-center justify-between gap-1.5 px-2 py-1.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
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
            setProfileMenuAnchor({ left, top: r.bottom + 6 });
          }}
          className="tp-press inline-flex h-[24px] max-w-[128px] min-w-0 cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-1.5 text-[11px] font-medium text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          <UserRound size={11} strokeWidth={1.85} className="shrink-0 text-[var(--ink-tertiary)]" />
          <span className="truncate">{activeProfile.name}</span>
          <ChevronDown size={10.5} className="shrink-0 opacity-60" />
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {/* Prominent 展开 / 收进后台 button */}
          <button
            type="button"
            disabled={togglingDetach || launching}
            onClick={() => void handleToggleDetach()}
            title={
              detached
                ? "收进后台小屏预览（保持页面与登录态）"
                : splitBrowserOpen
                  ? "浏览器已在右侧分屏展开"
                  : "在主窗口右侧展开分屏浏览器"
            }
            className={cn(
              "tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium outline-none transition-colors disabled:opacity-45",
              detached || splitBrowserOpen
                ? "bg-[var(--bg-active)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                : "border-0 bg-[var(--ink-primary)] text-[var(--bg-canvas)] hover:opacity-90",
            )}
            style={
              detached || splitBrowserOpen
                ? { border: "0.5px solid var(--edge-strong)" }
                : undefined
            }
          >
            {togglingDetach ? (
              <Loader2 size={11} className="animate-spin" />
            ) : detached || splitBrowserOpen ? (
              <PanelRightClose size={11.5} strokeWidth={1.85} />
            ) : (
              <PanelRightOpen size={11.5} strokeWidth={1.85} />
            )}
            <span>{detached ? "收进后台" : splitBrowserOpen ? "已展开" : "展开"}</span>
          </button>

          {/* Subtle icon button: 系统 Chrome 打开 (Google OAuth fallback) */}
          <button
            type="button"
            disabled={openingSystemChrome}
            onClick={() => void handleOpenSystemChrome()}
            title="用系统 Chrome 打开（适合 Google OAuth 登录等场景）"
            aria-label="系统 Chrome 打开"
            className="tp-press inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] bg-transparent text-[var(--ink-tertiary)] outline-none transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-45"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            {openingSystemChrome ? (
              <Loader2 size={11} className="animate-spin" />
            ) : (
              <ExternalLink size={11.5} strokeWidth={1.8} />
            )}
          </button>
        </div>
      </div>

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
              onClick={() => void sendSimpleAction("select_tab", { tabId: tab.id })}
              className={cn(
                "group inline-flex h-[21px] max-w-[116px] shrink-0 cursor-pointer items-center gap-1 rounded-[5px] px-1.5 text-[10.5px] transition-colors",
                tab.active
                  ? "bg-[var(--bg-subtle)] font-medium text-[var(--ink-primary)]"
                  : "text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
              )}
            >
              <span className="truncate">{tab.title || tab.url || "新标签页"}</span>
              {tabs.length > 1 ? (
                <button
                  type="button"
                  aria-label="关闭标签页"
                  onClick={(e) => {
                    e.stopPropagation();
                    void sendSimpleAction("close_tab", { tabId: tab.id });
                  }}
                  className="inline-flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] opacity-0 hover:text-[var(--ink-primary)] group-hover:opacity-100"
                >
                  <X size={9.5} />
                </button>
              ) : null}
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

      {/* Error Banner */}
      {error ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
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
            <X size={11} />
          </button>
        </div>
      ) : null}

      {/* Live Interactive Small-Screen Preview or Crisp Idle CTA */}
      {running ? (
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
      ) : (
        <div className="flex min-h-[210px] flex-1 flex-col items-center justify-center gap-3 px-4 py-6 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
            {loadingStatus ? (
              <Loader2 size={18} className="animate-spin" />
            ) : (
              <Globe size={18} strokeWidth={1.6} />
            )}
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">
              房间专属浏览器
            </span>
            <span className="max-w-[230px] text-[11px] leading-[1.5] text-[var(--ink-tertiary)]">
              小屏后台静默预览，支持点击、滚轮、键入与一键侧面展开；账号身份跨房共享登录态。
            </span>
          </div>

          <button
            type="button"
            disabled={launching}
            onClick={() => void handleLaunch()}
            className="tp-press inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[8px] border-0 bg-[var(--ink-primary)] px-3.5 text-[12px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {launching ? (
              <Loader2 size={12.5} className="animate-spin" />
            ) : (
              <Play size={11} fill="currentColor" />
            )}
            <span>{launching ? "正在启动…" : compact ? "启动浏览器" : "启动房间浏览器"}</span>
          </button>

          <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
            {PRESET_URLS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={launching}
                onClick={() => void handleLaunch(preset.url)}
                className="tp-press inline-flex h-[23px] cursor-pointer items-center gap-1 rounded-full bg-transparent px-2.5 text-[11px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <span>{preset.label}</span>
              </button>
            ))}
          </div>

          {!chromeAvailable ? (
            <span className="text-[10.5px] text-[var(--ink-muted)]">
              未检测到系统 Google Chrome（仍可使用内置后台浏览器）
            </span>
          ) : null}
        </div>
      )}

      {/* Portal Profile Selector Dropdown */}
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
                top: profileMenuAnchor.top,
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
