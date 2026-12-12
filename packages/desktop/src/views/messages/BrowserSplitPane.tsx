import type {
  BrowserProfileInfo,
  LiveBrowserScreenshotResponse,
  LiveBrowserTabInfo,
} from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Crosshair,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  MoreHorizontal,
  PictureInPicture2,
  Play,
  Plus,
  RotateCw,
  Smartphone,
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
import type { ElectronWebviewElement } from "../../env.d.ts";
import { desktopApi } from "../../lib/api.ts";
import {
  BrowserHandbackBar,
  type CurrentPageState,
  type HandbackResult,
  type HandoffStatus,
} from "./BrowserHandbackBar.tsx";

const HANDOFF_API_ORIGIN =
  typeof window !== "undefined" && window.location?.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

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

type ExtendedWebviewElement = ElectronWebviewElement & {
  getTitle?: () => string;
  isLoading?: () => boolean;
};

interface WebviewTabState {
  id: string;
  initialUrl: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

interface WebviewNavigationEvent extends Event {
  url?: string;
  isMainFrame?: boolean;
}

interface WebviewTitleEvent extends Event {
  title?: string;
}

interface WebviewFailLoadEvent extends Event {
  errorCode?: number;
  errorDescription?: string;
  validatedURL?: string;
  isMainFrame?: boolean;
}

interface WebviewNewWindowEvent extends Event {
  url?: string;
}

let nextWebviewTabSeq = 1;
function createWebviewTab(url: string): WebviewTabState {
  const normalized = normalizeNavUrl(url);
  return {
    id: `wv-tab-${nextWebviewTabSeq++}`,
    initialUrl: normalized,
    url: normalized,
    title: "",
    loading: true,
    canGoBack: false,
    canGoForward: false,
  };
}

export const BROWSER_SPLIT_WIDTH_STORAGE_KEY = "3pace:browser-split-width";
export const BROWSER_PICK_ELEMENT_EVENT = "3pace:browser-pick-element";
export const BROWSER_AI_NAVIGATE_EVENT = "3pace:browser-ai-navigate";

const BROWSER_VIEWPORT_MODE_STORAGE_KEY = "3pace:browser-viewport-mode";
type BrowserViewportMode = "desktop" | "mobile";

function readSavedViewportMode(): BrowserViewportMode {
  if (typeof window === "undefined") return "desktop";
  try {
    const saved = window.localStorage.getItem(BROWSER_VIEWPORT_MODE_STORAGE_KEY);
    if (saved === "mobile" || saved === "desktop") return saved;
  } catch {
    // ignore storage errors
  }
  return "desktop";
}

export interface PickedBrowserElement {
  selector: string;
  tag: string;
  text: string;
  rect: { x: number; y: number; width: number; height: number };
  styles: {
    fontSize: string;
    color: string;
    backgroundColor: string;
    borderRadius: string;
    padding: string;
  };
  url: string;
  viewport?: { width: number; height: number; scrollX: number; scrollY: number; dpr: number };
  pageTitle?: string;
}

export interface LiveBrowserContextSnapshot {
  open: boolean;
  roomId: string;
  url: string;
  title: string;
}

const activeLiveBrowserContexts = new Map<string, LiveBrowserContextSnapshot>();

export function getActiveLiveBrowserContext(roomId?: string): LiveBrowserContextSnapshot | null {
  const key = (roomId || "").trim() || "default";
  const exact = activeLiveBrowserContexts.get(key);
  if (exact && exact.open) return exact;
  if (key === "default") {
    for (const ctx of activeLiveBrowserContexts.values()) {
      if (ctx.open) return ctx;
    }
  }
  return null;
}

function clampBrowserSplitWidth(rawWidth: number): number {
  const maxW =
    typeof window !== "undefined"
      ? Math.max(420, Math.min(Math.floor(window.innerWidth * 0.55), window.innerWidth - 76 - 460))
      : 720;
  return Math.max(380, Math.min(maxW, Math.round(rawWidth)));
}

function readSavedBrowserSplitWidth(): number {
  if (typeof window === "undefined") return 560;
  const saved = Number(window.localStorage.getItem(BROWSER_SPLIT_WIDTH_STORAGE_KEY));
  if (Number.isFinite(saved) && saved >= 380) {
    return clampBrowserSplitWidth(saved);
  }
  return clampBrowserSplitWidth(Math.min(Math.round(window.innerWidth * 0.46), 680));
}

function formatPickedElementReference(
  el: PickedBrowserElement,
  viewportMode: BrowserViewportMode = "desktop",
): string {
  const textSnippet = el.text ? ` "${el.text.slice(0, 80)}${el.text.length > 80 ? "…" : ""}"` : "";
  const lines = [
    `[指给 AI 的页面元素] <${el.tag}> \`${el.selector}\`${textSnippet}`,
    `页面: ${el.url}`,
    `尺寸位置: ${el.rect.width}×${el.rect.height} @ (${el.rect.x}, ${el.rect.y}) | 样式: fontSize=${el.styles.fontSize}, color=${el.styles.color}, bg=${el.styles.backgroundColor}, radius=${el.styles.borderRadius}, padding=${el.styles.padding}`,
  ];
  if (el.viewport) {
    lines.push(
      `视口: ${el.viewport.width}×${el.viewport.height} @scroll(${el.viewport.scrollX},${el.viewport.scrollY}) · ${viewportMode}`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

const ELEMENT_PICKER_INJECT_SCRIPT = `(() => {
  if (typeof window.__3pacePickerCleanup === "function") {
    try { window.__3pacePickerCleanup(); } catch {}
  }
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.id = "__3pace_picker_overlay";
    overlay.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:4px;box-sizing:border-box;transition:all 40ms ease;display:none;";
    const badge = document.createElement("div");
    badge.style.cssText = "position:absolute;top:-22px;left:0;background:#111318;color:#fff;font:11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;padding:2px 6px;border-radius:4px;white-space:nowrap;max-width:320px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 6px rgba(0,0,0,0.25);";
    overlay.appendChild(badge);
    document.documentElement.appendChild(overlay);

    const buildSelector = (el) => {
      if (!el || el.nodeType !== 1) return "";
      if (el.id && /^[A-Za-z_][\\w:-]*$/.test(el.id)) return "#" + el.id;
      const parts = [];
      let cur = el;
      let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 4) {
        let part = cur.tagName.toLowerCase();
        if (cur.id && /^[A-Za-z_][\\w:-]*$/.test(cur.id)) {
          parts.unshift("#" + cur.id);
          break;
        }
        const cls = typeof cur.className === "string"
          ? cur.className.trim().split(/\\s+/).filter((c) => c && !c.includes(":") && c.length < 32).slice(0, 2)
          : [];
        if (cls.length) part += "." + cls.join(".");
        const parent = cur.parentElement;
        if (parent) {
          const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
          if (sameTag.length > 1) {
            part += ":nth-of-type(" + (sameTag.indexOf(cur) + 1) + ")";
          }
        }
        parts.unshift(part);
        cur = parent;
        depth++;
      }
      return parts.join(" > ");
    };

    let finished = false;
    const prevCursor = document.documentElement.style.cursor;
    document.documentElement.style.cursor = "crosshair";

    const cleanup = () => {
      if (finished) return;
      finished = true;
      document.documentElement.style.cursor = prevCursor;
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
      try { overlay.remove(); } catch {}
      delete window.__3pacePickerCleanup;
    };

    window.__3pacePickerCleanup = () => {
      cleanup();
      resolve(null);
    };

    const onMove = (e) => {
      const target = document.elementFromPoint(e.clientX, e.clientY);
      if (!target || target === overlay || overlay.contains(target)) {
        overlay.style.display = "none";
        return;
      }
      const r = target.getBoundingClientRect();
      overlay.style.display = "block";
      overlay.style.left = r.left + "px";
      overlay.style.top = r.top + "px";
      overlay.style.width = r.width + "px";
      overlay.style.height = r.height + "px";
      badge.textContent = target.tagName.toLowerCase() + " · " + buildSelector(target);
      badge.style.top = r.top < 26 ? (r.height + 4) + "px" : "-22px";
    };

    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cleanup();
        resolve(null);
      }
    };

    const onClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const target = document.elementFromPoint(e.clientX, e.clientY);
      cleanup();
      if (!target) {
        resolve(null);
        return;
      }
      const r = target.getBoundingClientRect();
      const cs = window.getComputedStyle(target);
      resolve({
        selector: buildSelector(target),
        tag: target.tagName.toLowerCase(),
        text: (target.innerText || target.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 120),
        rect: {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
        styles: {
          fontSize: cs.fontSize || "",
          color: cs.color || "",
          backgroundColor: cs.backgroundColor || "",
          borderRadius: cs.borderRadius || "",
          padding: cs.padding || "",
        },
        url: location.href,
        viewport: {
          width: Math.round(window.innerWidth),
          height: Math.round(window.innerHeight),
          scrollX: Math.round(window.scrollX),
          scrollY: Math.round(window.scrollY),
          dpr: window.devicePixelRatio || 1,
        },
        pageTitle: document.title || "",
      });
    };

    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
  });
})()`;

interface WebviewTabFrameProps {
  tab: WebviewTabState;
  partition: string;
  active: boolean;
  isResizing?: boolean;
  zoomFactor?: number;
  onRegisterRef: (tabId: string, el: ExtendedWebviewElement | null) => void;
  onDomReady?: (tabId: string, el: ExtendedWebviewElement) => void;
  onUpdateTab: (tabId: string, patch: Partial<WebviewTabState>) => void;
  onFailLoad: (tabId: string, message: string) => void;
  onOpenNewTab: (url: string) => void;
}

function WebviewTabFrame({
  tab,
  partition,
  active,
  isResizing = false,
  zoomFactor = 1,
  onRegisterRef,
  onDomReady,
  onUpdateTab,
  onFailLoad,
  onOpenNewTab,
}: WebviewTabFrameProps) {
  const elRef = useRef<ExtendedWebviewElement | null>(null);
  const readyRef = useRef(false);
  const zoomFactorRef = useRef(zoomFactor);
  zoomFactorRef.current = zoomFactor;

  const applyZoomFactor = useCallback(() => {
    if (!readyRef.current) return;
    const el = elRef.current;
    if (!el) return;
    try {
      el.setZoomFactor?.(zoomFactorRef.current);
    } catch {
      // ignore if guest webContents is not ready yet
    }
  }, []);

  const setRef = useCallback(
    (node: HTMLElement | null) => {
      const wv = node as ExtendedWebviewElement | null;
      elRef.current = wv;
      if (wv) {
        // Ensure allowpopups is set as an HTML attribute (matching Electron <webview> spec)
        wv.setAttribute("allowpopups", "");
      }
      onRegisterRef(tab.id, wv);
    },
    [tab.id, onRegisterRef],
  );

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    readyRef.current = false;

    const readNavState = (fallbackUrl?: string) => {
      if (!readyRef.current) {
        return fallbackUrl ? { url: fallbackUrl } : {};
      }
      const patch: Partial<WebviewTabState> = {};
      try {
        const u = el.getURL?.();
        if (u) patch.url = u;
        else if (fallbackUrl) patch.url = fallbackUrl;
      } catch {
        if (fallbackUrl) patch.url = fallbackUrl;
      }
      try {
        const t = el.getTitle?.();
        if (typeof t === "string" && t) patch.title = t;
      } catch {
        // ignore
      }
      try {
        patch.canGoBack = Boolean(el.canGoBack?.());
        patch.canGoForward = Boolean(el.canGoForward?.());
      } catch {
        // ignore
      }
      try {
        if (typeof el.isLoading === "function") {
          patch.loading = Boolean(el.isLoading());
        }
      } catch {
        // ignore
      }
      return patch;
    };

    const handleDomReady = () => {
      readyRef.current = true;
      applyZoomFactor();
      onUpdateTab(tab.id, readNavState());
      onDomReady?.(tab.id, el);
    };

    const onDidNavigate = (event: Event) => {
      const navEvent = event as WebviewNavigationEvent;
      applyZoomFactor();
      onUpdateTab(tab.id, readNavState(navEvent.url));
    };

    const onDidNavigateInPage = (event: Event) => {
      const navEvent = event as WebviewNavigationEvent;
      if (navEvent.isMainFrame === false) return;
      onUpdateTab(tab.id, readNavState(navEvent.url));
    };

    const onDidStartLoading = () => {
      onUpdateTab(tab.id, { loading: true });
    };

    const onDidStopLoading = () => {
      onUpdateTab(tab.id, { ...readNavState(), loading: false });
    };

    const onPageTitleUpdated = (event: Event) => {
      const titleEvent = event as WebviewTitleEvent;
      if (typeof titleEvent.title === "string") {
        onUpdateTab(tab.id, { title: titleEvent.title });
      }
    };

    const onDidFailLoad = (event: Event) => {
      const failEvent = event as WebviewFailLoadEvent;
      // ERR_ABORTED (-3) happens normally on redirects or cancelled loads
      if (failEvent.errorCode === -3) return;
      if (failEvent.isMainFrame === false) return;
      onUpdateTab(tab.id, { loading: false });
      const desc = failEvent.errorDescription || `加载失败 (${failEvent.errorCode ?? "unknown"})`;
      onFailLoad(tab.id, desc);
    };

    const onNewWindow = (event: Event) => {
      const nwEvent = event as WebviewNewWindowEvent;
      const targetUrl = typeof nwEvent.url === "string" ? nwEvent.url.trim() : "";
      if (targetUrl && /^https?:\/\//i.test(targetUrl)) {
        onOpenNewTab(targetUrl);
      }
    };

    el.addEventListener("dom-ready", handleDomReady);
    el.addEventListener("did-navigate", onDidNavigate);
    el.addEventListener("did-navigate-in-page", onDidNavigateInPage);
    el.addEventListener("did-start-loading", onDidStartLoading);
    el.addEventListener("did-stop-loading", onDidStopLoading);
    el.addEventListener("page-title-updated", onPageTitleUpdated);
    el.addEventListener("did-fail-load", onDidFailLoad);
    el.addEventListener("new-window", onNewWindow);

    return () => {
      el.removeEventListener("dom-ready", handleDomReady);
      el.removeEventListener("did-navigate", onDidNavigate);
      el.removeEventListener("did-navigate-in-page", onDidNavigateInPage);
      el.removeEventListener("did-start-loading", onDidStartLoading);
      el.removeEventListener("did-stop-loading", onDidStopLoading);
      el.removeEventListener("page-title-updated", onPageTitleUpdated);
      el.removeEventListener("did-fail-load", onDidFailLoad);
      el.removeEventListener("new-window", onNewWindow);
    };
  }, [tab.id, partition, applyZoomFactor, onDomReady, onUpdateTab, onFailLoad, onOpenNewTab]);

  useEffect(() => {
    applyZoomFactor();
  }, [zoomFactor, applyZoomFactor]);

  // Do NOT pass `useragent` attribute — keep Electron's pure Chromium UA consistent with Sec-CH-UA.
  return (
    <webview
      ref={setRef}
      partition={partition}
      allowpopups={true}
      src={tab.initialUrl}
      style={{
        width: "100%",
        height: "100%",
        display: active ? "flex" : "none",
        background: "#ffffff",
        pointerEvents: isResizing ? "none" : "auto",
      }}
    />
  );
}

export interface BrowserSplitPaneProps {
  roomId?: string;
  initialUrl?: string | null;
  onClose: () => void;
  /** Callback invoked when user picks a DOM element with 🎯 指给 AI */
  onPickElement?: (element: PickedBrowserElement, formattedRef: string) => void;
  /** Optional external width callback when user drags the left-edge resize handle */
  onWidthChange?: (widthPx: number) => void;
  /** Whether the browser pane is expanded to fill the full Messages content area */
  fullscreen?: boolean;
  /** Toggle fullscreen mode */
  onToggleFullscreen?: () => void;
  /** Exit fullscreen mode (e.g. via Escape key) */
  onExitFullscreen?: () => void;
}

export function BrowserSplitPane({
  roomId,
  initialUrl,
  onClose,
  onPickElement,
  onWidthChange,
  fullscreen = false,
  onToggleFullscreen,
  onExitFullscreen,
}: BrowserSplitPaneProps) {
  const isElectronWebview =
    typeof window !== "undefined" &&
    (typeof window.threePace !== "undefined" ||
      typeof window.threePaceDesktop !== "undefined" ||
      /Electron/i.test(navigator.userAgent));

  // Web-mode fallback state
  const [running, setRunning] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [screenshot, setScreenshot] = useState<LiveBrowserScreenshotResponse | null>(null);
  const [remoteTabs, setRemoteTabs] = useState<LiveBrowserTabInfo[]>([]);

  // Electron DOM-embedded <webview> multi-tab state
  const [webviewTabs, setWebviewTabs] = useState<WebviewTabState[]>(() =>
    isElectronWebview ? [createWebviewTab(initialUrl || "https://www.google.com")] : [],
  );
  const [activeWebviewTabId, setActiveWebviewTabId] = useState<string | null>(() =>
    isElectronWebview ? webviewTabs[0]?.id ?? null : null,
  );

  // Shared UI & OAuth / Chrome sync state
  const [openingSystemChrome, setOpeningSystemChrome] = useState(false);
  const [openingHeadedChrome, setOpeningHeadedChrome] = useState(false);
  const [syncingCookies, setSyncingCookies] = useState(false);
  const [headedLoginActive, setHeadedLoginActive] = useState(false);
  const [requiresHeadedLogin, setRequiresHeadedLogin] = useState(false);
  const [loadErrorOccurred, setLoadErrorOccurred] = useState(false);
  const [headedLoginTip, setHeadedLoginTip] = useState<string | null>(null);
  const [dismissedOAuthUrl, setDismissedOAuthUrl] = useState<string | null>(null);
  const [oauthStatusNotice, setOauthStatusNotice] = useState<string | null>(null);
  const [poppingOut, setPoppingOut] = useState(false);
  const [activeBotName, setActiveBotName] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState(normalizeNavUrl(initialUrl || "https://www.google.com"));
  const [currentUrl, setCurrentUrl] = useState(
    isElectronWebview ? normalizeNavUrl(initialUrl || "https://www.google.com") : "",
  );
  const [currentTitle, setCurrentTitle] = useState("");
  const [profiles, setProfiles] = useState<BrowserProfileInfo[]>(DEFAULT_PROFILE_LIST);
  const [activeProfileId, setActiveProfileId] = useState<string>("default");
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [creatingProfileOpen, setCreatingProfileOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paneWidth, setPaneWidth] = useState<number>(() => readSavedBrowserSplitWidth());
  const [containerWidth, setContainerWidth] = useState<number>(() => readSavedBrowserSplitWidth());
  const [zoomMode, setZoomMode] = useState<"fit" | "native">("fit");
  const [isResizing, setIsResizing] = useState(false);
  const [pickMode, setPickMode] = useState(false);
  const [viewportMode, setViewportMode] = useState<BrowserViewportMode>(() =>
    readSavedViewportMode(),
  );
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [handoff, setHandoff] = useState<HandoffStatus | null>(null);

  const webviewRefs = useRef<Map<string, ExtendedWebviewElement>>(new Map());
  const readyTabIdsRef = useRef<Set<string>>(new Set());
  const registeredWcIdRef = useRef<number | null>(null);
  const paneRootRef = useRef<HTMLDivElement | null>(null);
  const viewportContainerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const profileAreaRef = useRef<HTMLDivElement | null>(null);
  const overflowAreaRef = useRef<HTMLDivElement | null>(null);
  const urlFocusedRef = useRef(false);
  const pollingInFlightRef = useRef(false);
  const lastWheelAtRef = useRef(0);
  const currentUrlRef = useRef(currentUrl);
  currentUrlRef.current = currentUrl;
  const activeWebviewTabIdRef = useRef(activeWebviewTabId);
  activeWebviewTabIdRef.current = activeWebviewTabId;
  const prevRoomIdRef = useRef(roomId);

  const activeWebviewTab = useMemo(
    () =>
      webviewTabs.find((t) => t.id === activeWebviewTabId) ??
      webviewTabs[0] ??
      null,
    [webviewTabs, activeWebviewTabId],
  );

  const activeRemoteTabId = useMemo(
    () => remoteTabs.find((t) => t.active)?.id ?? remoteTabs[0]?.id,
    [remoteTabs],
  );

  const displayTabs: LiveBrowserTabInfo[] = useMemo(() => {
    if (isElectronWebview) {
      return webviewTabs.map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title,
        active: t.id === (activeWebviewTab?.id ?? null),
      }));
    }
    return remoteTabs;
  }, [isElectronWebview, webviewTabs, activeWebviewTab?.id, remoteTabs]);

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

  const showOAuthBanner =
    headedLoginActive ||
    ((requiresHeadedLogin || loadErrorOccurred) &&
      dismissedOAuthUrl !== (currentUrl || "__oauth__"));

  const loadError = isElectronWebview && loadErrorOccurred ? error : null;
  const actionError = loadError ? null : error;

  const handleChangeViewportMode = useCallback((mode: BrowserViewportMode) => {
    setViewportMode(mode);
    try {
      window.localStorage.setItem(BROWSER_VIEWPORT_MODE_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  }, []);

  const isLoadingActive = isElectronWebview ? Boolean(activeWebviewTab?.loading) : launching;
  const canGoBack = isElectronWebview ? Boolean(activeWebviewTab?.canGoBack) : running;
  const canGoForward = isElectronWebview ? Boolean(activeWebviewTab?.canGoForward) : running;
  const canReload = isElectronWebview ? Boolean(activeWebviewTab) : running;
  const canNewTab = isElectronWebview ? true : running;

  const registerWebviewRef = useCallback((tabId: string, el: ExtendedWebviewElement | null) => {
    if (el) {
      webviewRefs.current.set(tabId, el);
    } else {
      webviewRefs.current.delete(tabId);
      readyTabIdsRef.current.delete(tabId);
    }
  }, []);

  const syncActiveWebviewWithMain = useCallback(
    (el: ExtendedWebviewElement | null) => {
      if (!isElectronWebview || !el) return;
      const registerFn =
        window.threePace?.registerBrowserWebview ?? window.threePaceDesktop?.registerBrowserWebview;
      if (typeof registerFn !== "function") return;
      try {
        const wcId = el.getWebContentsId?.();
        if (typeof wcId === "number" && Number.isFinite(wcId) && wcId > 0) {
          registeredWcIdRef.current = wcId;
          void registerFn(roomId || "default", wcId);
        }
      } catch {
        // webview may not be attached yet
      }
    },
    [isElectronWebview, roomId],
  );

  const handleWebviewDomReady = useCallback(
    (tabId: string, el: ExtendedWebviewElement) => {
      readyTabIdsRef.current.add(tabId);
      if (tabId === activeWebviewTabIdRef.current) {
        syncActiveWebviewWithMain(el);
      }
    },
    [syncActiveWebviewWithMain],
  );

  // Re-register active tab's webContentsId whenever active tab or roomId changes, and unregister on unmount
  useEffect(() => {
    if (!isElectronWebview) return;
    const activeId = activeWebviewTabId;
    if (activeId && readyTabIdsRef.current.has(activeId)) {
      const el = webviewRefs.current.get(activeId) ?? null;
      syncActiveWebviewWithMain(el);
    }
  }, [isElectronWebview, activeWebviewTabId, roomId, syncActiveWebviewWithMain]);

  useEffect(() => {
    if (!isElectronWebview) return;
    const boundRoom = roomId || "default";
    return () => {
      const unregisterFn =
        window.threePace?.unregisterBrowserWebview ?? window.threePaceDesktop?.unregisterBrowserWebview;
      if (typeof unregisterFn === "function") {
        void unregisterFn(boundRoom, registeredWcIdRef.current ?? undefined);
      }
      registeredWcIdRef.current = null;
    };
  }, [isElectronWebview, roomId]);

  // Poll browser handoff status for this room every 2s while mounted
  useEffect(() => {
    let cancelled = false;
    const effectiveRoom = (roomId || "").trim() || "default";

    const pollStatus = async () => {
      try {
        const res = await fetch(
          `${HANDOFF_API_ORIGIN}/api/browser/handoff/status?roomId=${encodeURIComponent(effectiveRoom)}`,
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          status?: HandoffStatus | null;
        } | null;
        if (!cancelled && data && "status" in data) {
          setHandoff(data.status ?? null);
        }
      } catch {
        // ignore transient polling errors
      }
    };

    void pollStatus();
    const timer = window.setInterval(() => {
      void pollStatus();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [roomId]);

  const getCurrentPageState = useCallback(async (): Promise<CurrentPageState> => {
    const fallbackUrl = currentUrlRef.current || "";
    const fallbackTitle = currentTitle || "";
    const selectorsToProbe = Array.from(
      new Set<string>([
        ...(handoff?.snapshot?.successCriteria?.selectorPresent ?? []),
        ...(handoff?.snapshot?.successCriteria?.selectorAbsent ?? []),
        ...(handoff?.snapshot?.expectedSelector ? [handoff.snapshot.expectedSelector] : []),
        'iframe[src*="recaptcha"]',
        'iframe[src*="hcaptcha"]',
        'iframe[src*="turnstile"]',
        "#captcha",
      ]),
    );

    const activeId = activeWebviewTabIdRef.current;
    const wv = activeId ? webviewRefs.current.get(activeId) : null;
    if (wv && typeof wv.executeJavaScript === "function") {
      try {
        const script = `(() => {
          const sels = ${JSON.stringify(selectorsToProbe)};
          const present = [];
          for (const s of sels) {
            try {
              if (document.querySelector(s)) present.push(s);
            } catch {}
          }
          const bodyText = (document.body && document.body.innerText ? document.body.innerText : "").slice(0, 2000);
          return {
            url: location.href || "",
            title: document.title || "",
            presentSelectors: present,
            bodyTextSample: bodyText,
          };
        })()`;
        const probed = (await wv.executeJavaScript(script)) as Partial<CurrentPageState> | null;
        if (probed && typeof probed === "object" && Array.isArray(probed.presentSelectors)) {
          return {
            url: typeof probed.url === "string" && probed.url ? probed.url : fallbackUrl,
            title: typeof probed.title === "string" ? probed.title : fallbackTitle,
            presentSelectors: probed.presentSelectors,
            ...(typeof probed.bodyTextSample === "string"
              ? { bodyTextSample: probed.bodyTextSample.slice(0, 2000) }
              : {}),
          };
        }
      } catch {
        // DOM inspection failed — report inspectionFailed without fabricating presentSelectors
      }
    }

    return {
      url: fallbackUrl,
      title: fallbackTitle,
      inspectionFailed: true,
    } as CurrentPageState;
  }, [currentTitle, handoff?.snapshot]);

  const handleHandedBack = useCallback((result: HandbackResult) => {
    setHandoff((prev) => (prev ? { ...prev, driver: result.driver, lastHandback: result } : null));
  }, []);

  // Publish live sidebar context so ChatStream can attach active URL & title when user sends a message
  useEffect(() => {
    const key = (roomId || "").trim() || "default";
    activeLiveBrowserContexts.set(key, {
      open: true,
      roomId: key,
      url: currentUrl || "",
      title: currentTitle || "",
    });
    return () => {
      activeLiveBrowserContexts.delete(key);
    };
  }, [roomId, currentUrl, currentTitle]);

  // Exit fullscreen on Escape (when not picking an element or typing in an input)
  useEffect(() => {
    if (!fullscreen || !onExitFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (pickMode || profileMenuOpen || overflowOpen) return;
      if (document.querySelector(".tp-modal-backdrop")) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      onExitFullscreen();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen, onExitFullscreen, pickMode, profileMenuOpen, overflowOpen]);

  // Measure browser viewport container width via ResizeObserver for proportional zoom fit
  useEffect(() => {
    const el = viewportContainerRef.current;
    if (!el) return;
    const syncWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setContainerWidth(Math.round(w));
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect.width;
      if (typeof nextWidth === "number" && nextWidth > 0) {
        setContainerWidth(Math.round(nextWidth));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keep paneWidth within [380px, clamped max] on window resize
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      setPaneWidth((prev) => {
        const next = clampBrowserSplitWidth(prev);
        onWidthChange?.(next);
        return next;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [onWidthChange]);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (fullscreen) return;
      e.preventDefault();
      e.stopPropagation();
      setIsResizing(true);

      const rightEdge =
        paneRootRef.current?.getBoundingClientRect().right ?? window.innerWidth;
      let latestWidth = clampBrowserSplitWidth(rightEdge - e.clientX);
      let rafId: number | null = null;

      const applyWidthFrame = () => {
        rafId = null;
        if (paneRootRef.current) {
          paneRootRef.current.style.width = `${latestWidth}px`;
        }
      };

      const onPointerMove = (moveEvt: PointerEvent) => {
        latestWidth = clampBrowserSplitWidth(rightEdge - moveEvt.clientX);
        if (rafId === null) {
          rafId = window.requestAnimationFrame(applyWidthFrame);
        }
      };

      const finishResize = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", finishResize);
        window.removeEventListener("pointercancel", finishResize);
        setIsResizing(false);
        setPaneWidth(latestWidth);
        onWidthChange?.(latestWidth);
        try {
          window.localStorage.setItem(BROWSER_SPLIT_WIDTH_STORAGE_KEY, String(latestWidth));
        } catch {
          // ignore storage errors
        }
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finishResize);
      window.addEventListener("pointercancel", finishResize);
    },
    [fullscreen, onWidthChange],
  );

  // 🎯 指给 AI (Element Picker)
  const stopElementPicker = useCallback(() => {
    setPickMode(false);
    const id = activeWebviewTabIdRef.current;
    const wv = id ? webviewRefs.current.get(id) : null;
    if (wv) {
      void wv.executeJavaScript("window.__3pacePickerCleanup?.()", false).catch(() => {});
    }
  }, []);

  const handleTogglePickMode = useCallback(async () => {
    if (!isElectronWebview) {
      setError("「指给 AI」元素拾取仅在桌面端实时浏览器中可用");
      return;
    }
    if (pickMode) {
      stopElementPicker();
      return;
    }
    const id = activeWebviewTabIdRef.current;
    const wv = id ? webviewRefs.current.get(id) : null;
    if (!wv) {
      setError("请先打开网页再使用「指给 AI」");
      return;
    }
    setError(null);
    setPickMode(true);
    try {
      const picked = await wv.executeJavaScript<PickedBrowserElement | null>(
        ELEMENT_PICKER_INJECT_SCRIPT,
        true,
      );
      setPickMode(false);
      if (!picked || !picked.selector) return;
      const formattedRef = formatPickedElementReference(picked, viewportMode);
      if (onPickElement) {
        onPickElement(picked, formattedRef);
      } else {
        window.dispatchEvent(
          new CustomEvent(BROWSER_PICK_ELEMENT_EVENT, {
            detail: { roomId, element: picked, formattedRef },
          }),
        );
      }
    } catch (err) {
      setPickMode(false);
      setError(err instanceof Error ? err.message : "元素拾取失败，请等待页面加载完成");
    }
  }, [isElectronWebview, pickMode, stopElementPicker, onPickElement, roomId, viewportMode]);

  useEffect(() => {
    return () => {
      const id = activeWebviewTabIdRef.current;
      const wv = id ? webviewRefs.current.get(id) : null;
      if (wv) {
        void wv.executeJavaScript("window.__3pacePickerCleanup?.()", false).catch(() => {});
      }
    };
  }, [activeWebviewTabId, roomId]);

  const handleUpdateWebviewTab = useCallback(
    (tabId: string, patch: Partial<WebviewTabState>) => {
      setWebviewTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, ...patch } : t)),
      );
      if (tabId === activeWebviewTabIdRef.current) {
        if (patch.url) {
          if (patch.url !== currentUrlRef.current) {
            setLoadErrorOccurred(false);
          }
          setCurrentUrl(patch.url);
          if (!urlFocusedRef.current) {
            setUrlInput(patch.url);
          }
        }
        if (patch.title !== undefined) {
          setCurrentTitle(patch.title);
        }
      }
    },
    [],
  );

  const handleWebviewFailLoad = useCallback((tabId: string, message: string) => {
    if (tabId === activeWebviewTabIdRef.current) {
      setError(message);
      setLoadErrorOccurred(true);
    }
  }, []);

  const handleOpenNewWebviewTab = useCallback((url = "https://www.google.com") => {
    const tab = createWebviewTab(url);
    setWebviewTabs((prev) => [...prev, tab]);
    setActiveWebviewTabId(tab.id);
    setCurrentUrl(tab.url);
    setCurrentTitle(tab.title);
    setError(null);
    setLoadErrorOccurred(false);
    if (!urlFocusedRef.current) {
      setUrlInput(tab.url);
    }
  }, []);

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
      if (Array.isArray(res.profiles) && res.profiles.length > 0) setProfiles(res.profiles);
      if (res.profileId) setActiveProfileId(res.profileId);
      if (res.activeBotName !== undefined) setActiveBotName(res.activeBotName ?? null);

      if (!isElectronWebview) {
        if (res.running !== undefined) {
          setRunning(Boolean(res.running));
          if (!res.running) {
            setScreenshot(null);
            setActiveBotName(null);
            setRequiresHeadedLogin(false);
            setHeadedLoginTip(null);
          }
        }
        if (Array.isArray(res.tabs)) setRemoteTabs(res.tabs);
        if (res.url) {
          setCurrentUrl(res.url);
          if (!urlFocusedRef.current) setUrlInput(res.url);
        }
        if (res.title) setCurrentTitle(res.title);
      }
    },
    [isElectronWebview],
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

  // Defensive cleanup: ensure no legacy floating native WebContentsView ever lingers over our DOM <webview>
  useEffect(() => {
    if (!isElectronWebview) return;
    void window.threePace?.browserDetachSplit?.({ roomId });
  }, [isElectronWebview, roomId]);

  // Reset webview tab when switching rooms
  useEffect(() => {
    if (!isElectronWebview) return;
    if (prevRoomIdRef.current === roomId) return;
    prevRoomIdRef.current = roomId;
    const freshTab = createWebviewTab(initialUrl || "https://www.google.com");
    setWebviewTabs([freshTab]);
    setActiveWebviewTabId(freshTab.id);
    setCurrentUrl(freshTab.url);
    setCurrentTitle("");
    if (!urlFocusedRef.current) setUrlInput(freshTab.url);
  }, [isElectronWebview, roomId, initialUrl]);

  // Close overflow / profile menu on outside click / Escape
  useEffect(() => {
    if (!overflowOpen && !profileMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        overflowAreaRef.current?.contains(target) ||
        profileAreaRef.current?.contains(target)
      ) {
        return;
      }
      setOverflowOpen(false);
      setProfileMenuOpen(false);
      setCreatingProfileOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOverflowOpen(false);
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
  }, [overflowOpen, profileMenuOpen]);

  // Sync profiles & room browser status (and launch remote browser only in non-Electron web mode)
  useEffect(() => {
    let cancelled = false;
    setError(null);
    setScreenshot(null);
    setOverflowOpen(false);
    setProfileMenuOpen(false);
    setCreatingProfileOpen(false);
    setHeadedLoginActive(false);
    setRequiresHeadedLogin(false);
    setLoadErrorOccurred(false);
    setHeadedLoginTip(null);
    setDismissedOAuthUrl(null);
    setOauthStatusNotice(null);

    const init = async () => {
      const status = await syncStatus();
      if (cancelled) return;
      if (!isElectronWebview && !status.running) {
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
    // Skip periodic 3s status polling in native Electron <webview> mode to keep idle CPU near zero
    const statusTimer = isElectronWebview
      ? null
      : window.setInterval(() => {
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
          void desktopApi.browserStatus(roomId).then((statusRes) => {
            if (!cancelled) applyStatusResponse(statusRes);
          });
        }, 3000);

    return () => {
      cancelled = true;
      if (statusTimer !== null) {
        window.clearInterval(statusTimer);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, isElectronWebview]);

  // Auto-dismiss transient cookie sync status notice
  useEffect(() => {
    if (!oauthStatusNotice) return;
    const timer = window.setTimeout(() => {
      setOauthStatusNotice(null);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [oauthStatusNotice]);

  // Auto-dismiss transient action error toast
  useEffect(() => {
    if (!actionError) return;
    const timer = window.setTimeout(() => {
      setError(null);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [actionError]);

  // Fallback interactive JPEG preview polling ONLY in non-Electron web mode
  useEffect(() => {
    if (isElectronWebview || !running) return;

    let cancelled = false;
    const captureOnce = async () => {
      if (cancelled || pollingInFlightRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      pollingInFlightRef.current = true;
      try {
        const res = await desktopApi.browserScreenshot(roomId, activeRemoteTabId);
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
  }, [isElectronWebview, running, roomId, activeRemoteTabId]);

  const getActiveWebview = (): ExtendedWebviewElement | null => {
    const id = activeWebviewTab?.id;
    if (!id) return null;
    return webviewRefs.current.get(id) ?? null;
  };

  const handleLaunch = async (targetUrl?: string) => {
    const url = normalizeNavUrl(targetUrl || urlInput || "https://www.google.com");
    if (isElectronWebview) {
      handleOpenNewWebviewTab(url);
      return;
    }
    if (launching) return;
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
    setLoadErrorOccurred(false);

    if (isElectronWebview) {
      const wv = getActiveWebview();
      if (!wv || !activeWebviewTab) {
        handleOpenNewWebviewTab(url);
        return;
      }
      setCurrentUrl(url);
      setWebviewTabs((prev) =>
        prev.map((t) => (t.id === activeWebviewTab.id ? { ...t, url, loading: true } : t)),
      );
      try {
        await wv.loadURL(url);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("ERR_ABORTED")) {
          setError(msg);
        }
      }
      return;
    }

    if (!running) {
      await handleLaunch(url);
      return;
    }
    const res = await desktopApi.browserNavigate(url, roomId, activeRemoteTabId);
    if (res.ok) {
      applyStatusResponse(res);
    } else if (res.error) {
      setError(res.error);
    }
  };

  const handleNavAction = async (
    action: "back" | "forward" | "reload" | "new_tab" | "select_tab",
    extra?: { tabId?: string; url?: string },
  ) => {
    setError(null);
    setLoadErrorOccurred(false);
    if (isElectronWebview) {
      if (action === "new_tab") {
        handleOpenNewWebviewTab(extra?.url || "https://www.google.com");
        return;
      }
      if (action === "select_tab" && extra?.tabId) {
        const target = webviewTabs.find((t) => t.id === extra.tabId);
        if (target) {
          setActiveWebviewTabId(target.id);
          setCurrentUrl(target.url);
          setCurrentTitle(target.title);
          if (!urlFocusedRef.current) setUrlInput(target.url);
        }
        return;
      }
      const wv = getActiveWebview();
      if (!wv) return;
      try {
        if (action === "back") {
          if (wv.canGoBack()) wv.goBack();
        } else if (action === "forward") {
          if (wv.canGoForward()) wv.goForward();
        } else if (action === "reload") {
          wv.reload();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (!running) return;
    const res = await desktopApi.browserAction({ roomId, action, ...extra });
    applyStatusResponse(res);
    if (!res.ok && res.error) setError(res.error);
  };

  const handleCloseTab = async (tabId: string) => {
    setError(null);
    setLoadErrorOccurred(false);
    if (isElectronWebview) {
      const idx = webviewTabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return;
      const remaining = webviewTabs.filter((t) => t.id !== tabId);
      webviewRefs.current.delete(tabId);
      setWebviewTabs(remaining);
      if (remaining.length === 0) {
        setActiveWebviewTabId(null);
        setCurrentUrl("");
        setCurrentTitle("");
        if (!urlFocusedRef.current) setUrlInput("https://www.google.com");
      } else if (tabId === activeWebviewTab?.id) {
        const nextIdx = Math.min(idx, remaining.length - 1);
        const nextActive = remaining[nextIdx]!;
        setActiveWebviewTabId(nextActive.id);
        setCurrentUrl(nextActive.url);
        setCurrentTitle(nextActive.title);
        if (!urlFocusedRef.current) setUrlInput(nextActive.url);
      }
      return;
    }

    const idx = remoteTabs.findIndex((t) => t.id === tabId);
    if (idx !== -1) {
      const remaining = remoteTabs.filter((t) => t.id !== tabId);
      if (remaining.length === 0) {
        setRemoteTabs([]);
        setCurrentUrl("");
        setCurrentTitle("");
        if (!urlFocusedRef.current) setUrlInput("https://www.google.com");
      } else {
        const closedWasActive = Boolean(remoteTabs[idx]?.active);
        const nextIdx = Math.min(idx, remaining.length - 1);
        const nextTabs = closedWasActive
          ? remaining.map((t, i) => ({ ...t, active: i === nextIdx }))
          : remaining;
        setRemoteTabs(nextTabs);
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
    setOverflowOpen(false);
    setProfileMenuOpen(false);
    setCreatingProfileOpen(false);
    setError(null);
    if (isElectronWebview) {
      // Preserve current URLs when remounting webviews under the new partition
      setWebviewTabs((prev) =>
        prev.map((t) => ({
          ...t,
          initialUrl: normalizeNavUrl(t.url || t.initialUrl),
          loading: true,
          canGoBack: false,
          canGoForward: false,
        })),
      );
      void desktopApi.browserAction({ roomId, action: "set_profile", profileId }).catch(() => {});
      return;
    }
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
      const targetUrl = normalizeNavUrl(currentUrl || urlInput || "https://console.cloud.google.com/");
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
      setLoadErrorOccurred(false);
      setHeadedLoginTip(null);
      setOauthStatusNotice(`已同步 ${importedCount} 条 Cookie，正在刷新页面…`);

      if (isElectronWebview) {
        try {
          getActiveWebview()?.reload();
        } catch {
          // ignore webview reload race
        }
      } else {
        const reloadRes = await desktopApi.browserAction({ roomId, action: "reload" });
        applyStatusResponse(reloadRes);
        if (!reloadRes.ok && reloadRes.error) {
          setError(reloadRes.error);
        }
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
      void window.threePace?.browserDetachSplit?.({ roomId });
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
    void window.threePace?.browserDetachSplit?.({ roomId });
    onClose();
  };

  // Fallback JPEG interaction handlers (non-Electron web mode)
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
    if (isElectronWebview || !running) return;
    const pt = translateCoords(e.clientX, e.clientY);
    if (!pt) return;
    void desktopApi.browserAction({
      roomId,
      tabId: activeRemoteTabId,
      action: "click",
      x: pt.x,
      y: pt.y,
    });
  };

  const handleViewportWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (isElectronWebview || !running) return;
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
      tabId: activeRemoteTabId,
      action: "wheel",
      x: pt.x,
      y: pt.y,
      deltaY,
    });
  };

  const handleViewportKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isElectronWebview || !running) return;
    if (e.metaKey || e.ctrlKey) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('button, input, textarea, [role="button"]')) return;
    if (SPECIAL_KEYS.has(e.key)) {
      e.preventDefault();
      if (e.key === " ") {
        void desktopApi.browserAction({ roomId, tabId: activeRemoteTabId, action: "type", text: " " });
      } else {
        void desktopApi.browserAction({ roomId, tabId: activeRemoteTabId, action: "key", key: e.key });
      }
      return;
    }
    if (e.key.length === 1) {
      e.preventDefault();
      void desktopApi.browserAction({ roomId, tabId: activeRemoteTabId, action: "type", text: e.key });
    }
  };

  const handleRetryLoad = () => {
    setError(null);
    setLoadErrorOccurred(false);
    const wv = getActiveWebview();
    if (wv) {
      try {
        wv.reload();
        return;
      } catch {
        // fallback below
      }
    }
    void handleNavAction("reload");
  };

  const closeOverflowMenu = () => {
    setOverflowOpen(false);
    setProfileMenuOpen(false);
    setCreatingProfileOpen(false);
  };

  const isMobileViewport = viewportMode === "mobile";
  const isNarrowDocked =
    !fullscreen && !isMobileViewport && containerWidth > 0 && containerWidth < 1024;
  const fitZoom = isNarrowDocked
    ? Math.max(0.35, Math.min(1, containerWidth / 1280))
    : 1;
  const effectiveZoom = isNarrowDocked && zoomMode === "fit" ? fitZoom : 1;
  const fitZoomPercent = Math.round(fitZoom * 100);
  const showViewportLabels = fullscreen || paneWidth >= 560;

  return (
    <div
      ref={paneRootRef}
      className={cn(
        "relative flex h-full flex-col overflow-hidden",
        fullscreen ? "w-full flex-1" : "shrink-0",
      )}
      style={
        fullscreen
          ? {
              background: "var(--bg-canvas)",
            }
          : {
              width: paneWidth,
              minWidth: 380,
              background: "var(--bg-canvas)",
              borderLeft: "0.5px solid var(--edge-hairline)",
            }
      }
    >
      {/* Sleek Left-Edge Vertical Resize Handle (hidden in fullscreen) */}
      {!fullscreen ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调整右侧浏览器宽度"
          onPointerDown={handleResizePointerDown}
          className={cn(
            "group absolute top-0 bottom-0 left-0 z-40 w-[5px] cursor-col-resize select-none transition-colors",
            isResizing
              ? "bg-[var(--ink-primary)]/30"
              : "bg-transparent hover:bg-[var(--ink-primary)]/18",
          )}
        />
      ) : null}
      {/* Row 1: Compact Tab Strip + Viewport Switcher + Fullscreen + Close */}
      <div
        className="flex h-[34px] shrink-0 items-center gap-1 px-2"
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

          {displayTabs.length > 0 ? (
            displayTabs.map((tab) => (
              <div
                key={tab.id}
                role="tab"
                tabIndex={0}
                aria-selected={Boolean(tab.active)}
                onClick={() => void handleNavAction("select_tab", { tabId: tab.id })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    void handleNavAction("select_tab", { tabId: tab.id });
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
            disabled={!canNewTab}
            onClick={() => void handleNavAction("new_tab", { url: "https://www.google.com" })}
            className="inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
          >
            <Plus size={12} />
          </button>
        </div>

        {/* Proportional Fit | 1:1 zoom toggle pill (shown when docked in narrow desktop side pane) */}
        {isElectronWebview && isNarrowDocked ? (
          <div
            role="group"
            aria-label="页面缩放模式"
            className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-[var(--bg-subtle)] p-[2px]"
          >
            <button
              type="button"
              aria-pressed={zoomMode === "fit"}
              title="等比例全景缩放整个桌面网页，不裁切边缘"
              onClick={() => setZoomMode("fit")}
              className={cn(
                "tp-tabular inline-flex h-[18px] cursor-pointer items-center whitespace-nowrap rounded-full px-1.5 text-[10px] font-medium transition-colors",
                zoomMode === "fit"
                  ? "bg-[var(--bg-canvas)] text-[var(--ink-primary)]"
                  : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
              )}
              style={{
                border:
                  zoomMode === "fit"
                    ? "0.5px solid var(--edge-hairline)"
                    : "0.5px solid transparent",
              }}
            >
              全景缩放 ({fitZoomPercent}%)
            </button>
            <button
              type="button"
              aria-pressed={zoomMode === "native"}
              title="恢复 1:1 原始比例"
              onClick={() => setZoomMode("native")}
              className={cn(
                "tp-tabular inline-flex h-[18px] cursor-pointer items-center whitespace-nowrap rounded-full px-1.5 text-[10px] font-medium transition-colors",
                zoomMode === "native"
                  ? "bg-[var(--bg-canvas)] text-[var(--ink-primary)]"
                  : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
              )}
              style={{
                border:
                  zoomMode === "native"
                    ? "0.5px solid var(--edge-hairline)"
                    : "0.5px solid transparent",
              }}
            >
              1:1
            </button>
          </div>
        ) : null}

        {/* Segmented Desktop | Mobile viewport switcher */}
        <div
          role="group"
          aria-label="视口模式"
          className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-[var(--bg-subtle)] p-[2px]"
        >
          <button
            type="button"
            aria-pressed={viewportMode === "desktop"}
            aria-label="桌面"
            title="桌面视口"
            onClick={() => handleChangeViewportMode("desktop")}
            className={cn(
              "inline-flex h-[18px] cursor-pointer items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium transition-colors",
              viewportMode === "desktop"
                ? "bg-[var(--bg-canvas)] text-[var(--ink-primary)]"
                : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
            )}
            style={{
              border:
                viewportMode === "desktop"
                  ? "0.5px solid var(--edge-hairline)"
                  : "0.5px solid transparent",
            }}
          >
            <Monitor size={11} strokeWidth={1.8} />
            {showViewportLabels ? <span>桌面</span> : null}
          </button>
          <button
            type="button"
            aria-pressed={viewportMode === "mobile"}
            aria-label="手机"
            title="手机视口 (390px)"
            onClick={() => handleChangeViewportMode("mobile")}
            className={cn(
              "inline-flex h-[18px] cursor-pointer items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium transition-colors",
              viewportMode === "mobile"
                ? "bg-[var(--bg-canvas)] text-[var(--ink-primary)]"
                : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
            )}
            style={{
              border:
                viewportMode === "mobile"
                  ? "0.5px solid var(--edge-hairline)"
                  : "0.5px solid transparent",
            }}
          >
            <Smartphone size={11} strokeWidth={1.8} />
            {showViewportLabels ? <span>手机</span> : null}
          </button>
        </div>

        {onToggleFullscreen ? (
          <button
            type="button"
            onClick={onToggleFullscreen}
            title={fullscreen ? "退出全屏 (Esc)" : "全屏浏览器"}
            aria-label={fullscreen ? "退出全屏" : "全屏浏览器"}
            className={cn(
              "tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 px-1.5 text-[11px] font-medium transition-colors",
              fullscreen
                ? "bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                : "bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
            )}
          >
            {fullscreen ? (
              <Minimize2 size={12} strokeWidth={1.85} />
            ) : (
              <Maximize2 size={12} strokeWidth={1.85} />
            )}
            <span>{fullscreen ? "退出全屏" : "全屏"}</span>
          </button>
        ) : null}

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

      {handoff?.driver === "human" ? (
        <BrowserHandbackBar
          roomId={roomId || handoff.roomId || "default"}
          sessionId={handoff.sessionId}
          snapshot={handoff.snapshot}
          getCurrentPageState={getCurrentPageState}
          onHandedBack={handleHandedBack}
        />
      ) : null}

      {/* Row 2: Nav Row (← → ↻ URL input | 指给 AI | ⋯) */}
      <div
        className="relative flex h-[36px] shrink-0 items-center gap-1.5 px-2"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            disabled={!canGoBack}
            onClick={() => void handleNavAction("back")}
            title="后退"
            aria-label="后退"
            className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
          >
            <ArrowLeft size={13} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={() => void handleNavAction("forward")}
            title="前进"
            aria-label="前进"
            className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
          >
            <ArrowRight size={13} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            disabled={!canReload}
            onClick={() => void handleNavAction("reload")}
            title="刷新"
            aria-label="刷新"
            className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35"
          >
            <RotateCw
              size={12.5}
              strokeWidth={1.8}
              className={isLoadingActive ? "animate-spin" : undefined}
            />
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

        {/* 🎯 指给 AI (Element Picker) */}
        <button
          type="button"
          onClick={() => void handleTogglePickMode()}
          title={pickMode ? "正在拾取页面元素（按 Esc 取消）" : "指给 AI：点击网页任意元素，将选择器与样式插入对话"}
          aria-label="指给 AI"
          aria-pressed={pickMode}
          className={cn(
            "tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium transition-colors",
            pickMode
              ? "bg-[var(--ink-primary)] text-[var(--bg-canvas)]"
              : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
          )}
          style={{
            border: pickMode
              ? "0.5px solid var(--ink-primary)"
              : "0.5px solid var(--edge-hairline)",
          }}
        >
          <Crosshair size={11.5} strokeWidth={1.9} className={pickMode ? "animate-pulse" : undefined} />
          <span>{pickMode ? "点选中…" : "指给 AI"}</span>
        </button>

        {/* Overflow Menu (⋯) */}
        <div ref={overflowAreaRef} className="relative shrink-0">
          <button
            type="button"
            aria-label="更多操作"
            aria-expanded={overflowOpen}
            aria-haspopup="menu"
            title="更多操作"
            onClick={() => {
              if (overflowOpen) {
                closeOverflowMenu();
              } else {
                setOverflowOpen(true);
              }
            }}
            className={cn(
              "tp-press relative inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[7px] transition-colors",
              overflowOpen
                ? "bg-[var(--bg-active)] text-[var(--ink-primary)]"
                : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
            )}
            style={{
              border: overflowOpen
                ? "0.5px solid var(--edge-strong)"
                : "0.5px solid var(--edge-hairline)",
            }}
          >
            <MoreHorizontal size={14} strokeWidth={1.8} />
            {showOAuthBanner ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-[3px] right-[3px] h-[6px] w-[6px] rounded-full"
                style={{ background: "var(--ink-secondary)" }}
              />
            ) : null}
          </button>

          {overflowOpen ? (
            <div
              ref={profileAreaRef}
              role="menu"
              aria-label="浏览器更多操作"
              className="absolute top-[32px] right-0 z-50 flex w-[232px] flex-col gap-0.5 rounded-[12px] p-1.5 select-none"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              {/* 1. Profile submenu trigger */}
              <button
                type="button"
                aria-expanded={profileMenuOpen}
                onClick={() => setProfileMenuOpen((v) => !v)}
                className={cn(
                  "tp-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border-0 px-2 py-1.5 text-left text-[12px]",
                  profileMenuOpen
                    ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <UserRound size={12} strokeWidth={1.85} className="shrink-0 text-[var(--ink-tertiary)]" />
                  <span className="truncate">身份 Profile · {activeProfile.name}</span>
                </span>
                <ChevronDown
                  size={11}
                  className={cn(
                    "shrink-0 opacity-65 transition-transform",
                    profileMenuOpen ? "rotate-180" : undefined,
                  )}
                />
              </button>

              {profileMenuOpen ? (
                <div className="my-0.5 flex flex-col gap-0.5 rounded-[8px] bg-[var(--bg-subtle)] p-1">
                  <div className="flex max-h-[148px] flex-col gap-0.5 overflow-y-auto">
                    {profiles.map((prof) => {
                      const selected = prof.id === activeProfile.id;
                      return (
                        <button
                          key={prof.id}
                          type="button"
                          onClick={() => void handleSelectProfile(prof.id)}
                          className={cn(
                            "tp-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[6px] border-0 px-2 py-1 text-left text-[11.5px]",
                            selected
                              ? "bg-[var(--bg-canvas)] font-medium text-[var(--ink-primary)]"
                              : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                          )}
                        >
                          <span className="truncate">{prof.name}</span>
                          {selected ? <Check size={11.5} strokeWidth={2.2} className="shrink-0" /> : null}
                        </button>
                      );
                    })}
                  </div>

                  <div className="my-0.5 h-[0.5px] w-full" style={{ background: "var(--edge-hairline)" }} />

                  {creatingProfileOpen ? (
                    <div className="flex items-center gap-1 px-0.5 py-0.5">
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
                            e.stopPropagation();
                            setCreatingProfileOpen(false);
                            setNewProfileName("");
                          }
                        }}
                        placeholder="如：工作号"
                        className="h-[24px] min-w-0 flex-1 rounded-[6px] bg-[var(--bg-canvas)] px-2 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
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
                      className="tp-press flex w-full cursor-pointer items-center gap-1.5 rounded-[6px] border-0 bg-transparent px-2 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <Plus size={11.5} />
                      <span>新建身份</span>
                    </button>
                  )}
                </div>
              ) : null}

              {/* 2. Divider */}
              <div className="my-1 h-[0.5px] w-full" style={{ background: "var(--edge-hairline)" }} />

              {/* 3. 真实 Chrome 登录 */}
              <button
                type="button"
                role="menuitem"
                disabled={openingHeadedChrome}
                onClick={() => {
                  closeOverflowMenu();
                  void handleOpenHeadedChrome();
                }}
                className="tp-press flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45"
              >
                {openingHeadedChrome ? (
                  <Loader2 size={12} className="shrink-0 animate-spin" />
                ) : (
                  <KeyRound size={12} strokeWidth={1.85} className="shrink-0 text-[var(--ink-tertiary)]" />
                )}
                <span>真实 Chrome 登录</span>
              </button>

              {/* 4. 同步登录态 */}
              <button
                type="button"
                role="menuitem"
                disabled={syncingCookies}
                onClick={() => {
                  closeOverflowMenu();
                  void handleSyncCookiesFromChrome();
                }}
                className="tp-press flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45"
              >
                {syncingCookies ? (
                  <Loader2 size={12} className="shrink-0 animate-spin" />
                ) : (
                  <RotateCw size={12} strokeWidth={1.8} className="shrink-0 text-[var(--ink-tertiary)]" />
                )}
                <span>同步登录态</span>
              </button>

              {/* 5. 外部浏览器打开 */}
              <button
                type="button"
                role="menuitem"
                disabled={openingSystemChrome}
                onClick={() => {
                  closeOverflowMenu();
                  void handleOpenSystemChrome();
                }}
                className="tp-press flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45"
              >
                {openingSystemChrome ? (
                  <Loader2 size={12} className="shrink-0 animate-spin" />
                ) : (
                  <ExternalLink size={12} strokeWidth={1.8} className="shrink-0 text-[var(--ink-tertiary)]" />
                )}
                <span>外部浏览器打开</span>
              </button>

              {/* 6. 分屏/侧栏 */}
              <button
                type="button"
                role="menuitem"
                disabled={poppingOut}
                onClick={() => {
                  closeOverflowMenu();
                  void handlePopoutWindow();
                }}
                className="tp-press flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45"
              >
                {poppingOut ? (
                  <Loader2 size={12} className="shrink-0 animate-spin" />
                ) : (
                  <PictureInPicture2 size={12} strokeWidth={1.8} className="shrink-0 text-[var(--ink-tertiary)]" />
                )}
                <span>分屏/侧栏</span>
              </button>

              {headedLoginTip ? (
                <>
                  <div className="my-1 h-[0.5px] w-full" style={{ background: "var(--edge-hairline)" }} />
                  <div className="px-2 py-1 text-[11px] leading-[1.4] text-[var(--ink-muted)]">
                    {headedLoginTip}
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* Viewport Container: DOM-embedded Electron <webview> (one per open tab); JPEG preview in web mode */}
      <div
        ref={viewportContainerRef}
        tabIndex={isElectronWebview ? -1 : 0}
        onWheel={handleViewportWheel}
        onKeyDown={handleViewportKeyDown}
        className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden outline-none"
        style={{ background: "var(--bg-subtle)" }}
      >
        {actionError || oauthStatusNotice ? (
          <div
            role={actionError ? "alert" : "status"}
            className="absolute top-2 left-1/2 z-30 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1.5 rounded-[10px] px-2.5 py-1.5 text-[11.5px]"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-strong)",
              boxShadow: "var(--shadow-popover)",
              color: actionError ? "var(--status-danger)" : "var(--ink-primary)",
            }}
          >
            {actionError ? (
              <AlertCircle size={12.5} className="shrink-0" />
            ) : (
              <Check size={12.5} strokeWidth={2.2} className="shrink-0 text-[var(--status-online)]" />
            )}
            <span className="truncate">{actionError || oauthStatusNotice}</span>
            <button
              type="button"
              onClick={() => (actionError ? setError(null) : setOauthStatusNotice(null))}
              aria-label="关闭提示"
              className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <X size={12} />
            </button>
          </div>
        ) : null}

        {isElectronWebview ? (
          webviewTabs.length > 0 ? (
            <div
              className={cn(
                "relative overflow-hidden bg-white",
                isMobileViewport
                  ? "my-2 h-full min-h-0 w-[390px] max-w-full mx-auto rounded-[12px]"
                  : "h-full w-full",
              )}
              style={
                isMobileViewport
                  ? { border: "0.5px solid var(--edge-strong)" }
                  : undefined
              }
            >
              {webviewTabs.map((tab) => (
                <WebviewTabFrame
                  key={`${tab.id}:${browserPartition}`}
                  tab={tab}
                  partition={browserPartition}
                  active={tab.id === (activeWebviewTab?.id ?? null)}
                  isResizing={isResizing}
                  zoomFactor={effectiveZoom}
                  onRegisterRef={registerWebviewRef}
                  onDomReady={handleWebviewDomReady}
                  onUpdateTab={handleUpdateWebviewTab}
                  onFailLoad={handleWebviewFailLoad}
                  onOpenNewTab={handleOpenNewWebviewTab}
                />
              ))}
              {loadError ? (
                <div className="absolute inset-0 z-20 flex items-center justify-center bg-[var(--bg-subtle)] p-4">
                  <div
                    className="flex w-[280px] max-w-full flex-col items-center gap-2.5 rounded-[12px] p-4 text-center"
                    style={{
                      background: "var(--bg-canvas)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <AlertCircle size={18} strokeWidth={1.75} className="text-[var(--ink-muted)]" />
                    <div className="text-[13px] font-medium text-[var(--ink-primary)]">
                      页面无法打开
                    </div>
                    <p className="m-0 line-clamp-2 break-words text-[11.5px] leading-[1.45] text-[var(--ink-tertiary)]">
                      {loadError.replace(/^net::/, "")}
                    </p>
                    <div className="mt-1 flex flex-col items-center gap-2">
                      <button
                        type="button"
                        onClick={handleRetryLoad}
                        className="tp-press inline-flex h-[28px] cursor-pointer items-center justify-center rounded-[8px] border-0 bg-[var(--ink-primary)] px-3.5 text-[12px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90"
                      >
                        重试
                      </button>
                      {requiresHeadedLogin ? (
                        <button
                          type="button"
                          disabled={openingHeadedChrome}
                          onClick={() => void handleOpenHeadedChrome()}
                          className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] text-[var(--ink-secondary)] underline underline-offset-2 hover:text-[var(--ink-primary)] disabled:opacity-45"
                        >
                          用真实 Chrome 登录
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
              {isResizing ? (
                <div className="pointer-events-auto absolute inset-0 z-30 cursor-col-resize bg-transparent" />
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2.5 text-center">
              <Globe size={20} strokeWidth={1.6} className="text-[var(--ink-muted)]" />
              <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                暂无打开的标签页
              </span>
              <button
                type="button"
                onClick={() => handleOpenNewWebviewTab("https://www.google.com")}
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[8px] border-0 bg-[var(--ink-primary)] px-3 text-[12px] font-medium text-[var(--bg-canvas)]"
              >
                <Plus size={12} />
                <span>新建标签页</span>
              </button>
            </div>
          )
        ) : running && screenshot?.dataUrl ? (
          <div
            className={cn(
              "relative overflow-hidden",
              isMobileViewport
                ? "my-2 h-full min-h-0 w-[390px] max-w-full mx-auto rounded-[12px]"
                : "h-full w-full",
            )}
            style={
              isMobileViewport
                ? { border: "0.5px solid var(--edge-strong)" }
                : undefined
            }
          >
            <img
              ref={imgRef}
              src={screenshot.dataUrl}
              alt={currentTitle || currentUrl || "3pace 实时浏览器"}
              draggable={false}
              onClick={handleViewportClick}
              className="h-full w-full cursor-pointer object-contain select-none"
            />
          </div>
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
