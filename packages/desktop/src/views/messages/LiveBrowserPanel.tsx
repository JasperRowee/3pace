import { cn } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Loader2,
  Play,
  Plus,
  RotateCw,
  Square,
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
import {
  desktopApi,
  type LiveBrowserScreenshotResponse,
  type LiveBrowserTabInfo,
} from "../../lib/api.ts";

const PRESET_URLS: ReadonlyArray<{ label: string; url: string }> = [
  { label: "Google", url: "https://www.google.com" },
  { label: "GitHub", url: "https://github.com" },
  { label: "localhost:19300", url: "http://127.0.0.1:19300" },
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
  /** Optional initial URL if launching from a specific context */
  initialUrl?: string | null;
  /** Whether the panel is currently visible (pauses screenshot polling when false) */
  active?: boolean;
  /** Optional compact styling when rendered inside the narrow right floating dock */
  compact?: boolean;
}

export function LiveBrowserPanel({
  initialUrl,
  active = true,
  compact = true,
}: LiveBrowserPanelProps) {
  const [running, setRunning] = useState(false);
  const [chromeAvailable, setChromeAvailable] = useState(true);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [urlInput, setUrlInput] = useState(initialUrl || "https://www.google.com");
  const [currentUrl, setCurrentUrl] = useState("");
  const [currentTitle, setCurrentTitle] = useState("");
  const [tabs, setTabs] = useState<LiveBrowserTabInfo[]>([]);
  const [screenshot, setScreenshot] = useState<LiveBrowserScreenshotResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewportFocused, setViewportFocused] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const urlFocusedRef = useRef(false);
  const pollingInFlightRef = useRef(false);
  const lastWheelAtRef = useRef(0);

  const syncStatus = useCallback(async () => {
    const res = await desktopApi.browserStatus();
    setLoadingStatus(false);
    setChromeAvailable(res.chromeAvailable !== false);
    setRunning(Boolean(res.running));
    setTabs(res.tabs ?? []);
    if (res.url) {
      setCurrentUrl(res.url);
      if (!urlFocusedRef.current) {
        setUrlInput(res.url);
      }
    }
    if (res.title) setCurrentTitle(res.title);
    if (!res.running) {
      setScreenshot(null);
    }
  }, []);

  useEffect(() => {
    void syncStatus();
  }, [syncStatus]);

  // Poll screenshots every ~450ms when running AND visible AND document is visible
  useEffect(() => {
    if (!running || !active) return;

    let cancelled = false;

    const captureOnce = async () => {
      if (cancelled || pollingInFlightRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      pollingInFlightRef.current = true;
      try {
        const res = await desktopApi.browserScreenshot();
        if (cancelled) return;
        if (res.ok && res.dataUrl) {
          setScreenshot(res);
          setError(null);
          if (res.url && res.url !== currentUrl) {
            setCurrentUrl(res.url);
            if (!urlFocusedRef.current) {
              setUrlInput(res.url);
            }
          }
          if (res.title) setCurrentTitle(res.title);
        } else if (res.error && /not running|未启动|stopped/i.test(res.error)) {
          setRunning(false);
          setScreenshot(null);
        }
      } finally {
        pollingInFlightRef.current = false;
      }
    };

    void captureOnce();
    const timer = window.setInterval(() => {
      void captureOnce();
    }, 450);

    const onVisChange = () => {
      if (document.visibilityState === "visible") {
        void captureOnce();
      }
    };
    document.addEventListener("visibilitychange", onVisChange);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisChange);
    };
  }, [running, active, currentUrl]);

  const handleLaunch = async (targetUrl?: string) => {
    if (launching) return;
    const url = normalizeNavUrl(targetUrl || urlInput || "https://www.google.com");
    setLaunching(true);
    setError(null);
    setUrlInput(url);
    try {
      const res = await desktopApi.browserLaunch(url);
      if (res.ok && res.running) {
        setRunning(true);
        setCurrentUrl(res.url || url);
        setCurrentTitle(res.title || "");
        setTabs(res.tabs ?? []);
        if (res.url) setUrlInput(res.url);
      } else {
        setError(res.error || "未能启动真 Chrome，请确认本机已安装 Google Chrome");
      }
    } finally {
      setLaunching(false);
    }
  };

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await desktopApi.browserStop();
      setRunning(false);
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
    const res = await desktopApi.browserNavigate(url);
    if (res.ok) {
      setCurrentUrl(res.url || url);
      if (res.title) setCurrentTitle(res.title);
      if (res.tabs) setTabs(res.tabs);
    } else if (res.error) {
      setError(res.error);
    }
  };

  const sendSimpleAction = async (
    action: "back" | "forward" | "reload" | "popout" | "new_tab" | "select_tab",
    extra?: { tabId?: string; url?: string },
  ) => {
    if (!running) return;
    const res = await desktopApi.browserAction({ action, ...extra });
    if (res.tabs) setTabs(res.tabs);
    if (res.url) {
      setCurrentUrl(res.url);
      if (!urlFocusedRef.current) setUrlInput(res.url);
    }
    if (res.title) setCurrentTitle(res.title);
    if (!res.ok && res.error) setError(res.error);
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
    void desktopApi.browserAction({ action: "click", x: pt.x, y: pt.y });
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
    void desktopApi.browserAction({ action: "wheel", x: pt.x, y: pt.y, deltaY });
  };

  const handleViewportKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!running) return;
    if (e.metaKey || e.ctrlKey) return;
    if (SPECIAL_KEYS.has(e.key)) {
      e.preventDefault();
      if (e.key === " ") {
        void desktopApi.browserAction({ action: "type", text: " " });
      } else {
        void desktopApi.browserAction({ action: "key", key: e.key });
      }
      return;
    }
    if (e.key.length === 1) {
      e.preventDefault();
      void desktopApi.browserAction({ action: "type", text: e.key });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Clean Flat Toolbar */}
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
          <>
            <button
              type="button"
              onClick={() => void sendSimpleAction("popout")}
              title="弹出真 Chrome 窗口（带完整登录态）"
              className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
            >
              <ExternalLink size={11} strokeWidth={1.8} />
              {!compact ? <span>弹出真 Chrome</span> : <span>真 Chrome</span>}
            </button>
            <button
              type="button"
              disabled={stopping}
              onClick={() => void handleStop()}
              title="停止实时浏览器"
              aria-label="停止实时浏览器"
              className="tp-press inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)]"
            >
              {stopping ? <Loader2 size={11.5} className="animate-spin" /> : <Square size={10.5} fill="currentColor" />}
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={launching}
            onClick={() => void handleLaunch()}
            title="启动实时浏览器"
            className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2 text-[10.5px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {launching ? <Loader2 size={11} className="animate-spin" /> : <Play size={10} fill="currentColor" />}
            <span>启动</span>
          </button>
        )}
      </div>

      {/* Multi-tab strip when multiple Chrome tabs are open */}
      {running && tabs.length > 1 ? (
        <div
          className="flex shrink-0 items-center gap-1 overflow-x-auto px-2 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          {tabs.map((tab) => (
            <div
              key={tab.id}
              onClick={() => void sendSimpleAction("select_tab", { tabId: tab.id })}
              className={cn(
                "group inline-flex h-[22px] max-w-[120px] shrink-0 cursor-pointer items-center gap-1 rounded-[5px] px-1.5 text-[10.5px] transition-colors",
                tab.active
                  ? "bg-[var(--bg-subtle)] font-medium text-[var(--ink-primary)]"
                  : "text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
              )}
            >
              <span className="truncate">{tab.title || tab.url || "新标签页"}</span>
              <button
                type="button"
                aria-label="关闭标签页"
                onClick={(e) => {
                  e.stopPropagation();
                  void desktopApi.browserAction({ action: "close_tab", tabId: tab.id }).then((res) => {
                    if (res.tabs) setTabs(res.tabs);
                  });
                }}
                className="inline-flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] opacity-0 hover:text-[var(--ink-primary)] group-hover:opacity-100"
              >
                <X size={9.5} />
              </button>
            </div>
          ))}
          <button
            type="button"
            aria-label="新建标签页"
            onClick={() => void sendSimpleAction("new_tab", { url: "https://www.google.com" })}
            className="inline-flex h-[22px] w-[22px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
          >
            <Plus size={11} />
          </button>
        </div>
      ) : null}

      {/* Subtle status line */}
      <div
        className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-1 text-[10.5px] text-[var(--ink-tertiary)]"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          <span
            className={cn("h-1.5 w-1.5 shrink-0 rounded-full", running && "animate-pulse")}
            style={{ background: running ? "var(--status-online)" : "var(--ink-muted)" }}
          />
          <span className="truncate">
            真 Chrome 持久化会话（自动记住登录态 · 不被 Google 拦截）
          </span>
        </span>
        {running && currentTitle ? (
          <span className="max-w-[90px] shrink-0 truncate text-[var(--ink-muted)]" title={currentTitle}>
            {currentTitle}
          </span>
        ) : null}
      </div>

      {/* Error banner if any */}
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

      {/* Live Interactive Viewport or Crisp Idle CTA */}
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
              <span>正在连接真 Chrome 实时画面…</span>
            </div>
          )}

          {running && screenshot?.dataUrl ? (
            <div
              className="pointer-events-none absolute right-2 bottom-2 rounded-full px-2 py-0.5 text-[10px] text-[var(--ink-secondary)]"
              style={{
                background: "color-mix(in srgb, var(--bg-elevated) 86%, transparent)",
                border: "0.5px solid var(--edge-hairline)",
                backdropFilter: "blur(6px)",
              }}
            >
              {viewportFocused ? "已聚焦 · 可直接键入 / 滚轮 / 点击" : "点击画面交互"}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-[210px] flex-1 flex-col items-center justify-center gap-3 px-4 py-6 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
            {loadingStatus ? <Loader2 size={18} className="animate-spin" /> : <Globe size={18} strokeWidth={1.6} />}
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">
              3pace 实时浏览器
            </span>
            <span className="max-w-[230px] text-[11px] leading-[1.5] text-[var(--ink-tertiary)]">
              直连本机真实 Chrome + 独立持久化 Profile，登录一次永久生效，支持点按、滚轮、键入与随时弹出真窗口。
            </span>
          </div>

          <button
            type="button"
            disabled={launching}
            onClick={() => void handleLaunch()}
            className="tp-press inline-flex h-[32px] cursor-pointer items-center gap-1.5 rounded-[9px] border-0 bg-[var(--ink-primary)] px-3.5 text-[12px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {launching ? <Loader2 size={13} className="animate-spin" /> : <Play size={11.5} fill="currentColor" />}
            <span>{launching ? "正在启动 Chrome…" : "启动 3pace 实时浏览器"}</span>
          </button>

          <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
            {PRESET_URLS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={launching}
                onClick={() => void handleLaunch(preset.url)}
                className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-full bg-transparent px-2.5 text-[11px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <span>{preset.label}</span>
              </button>
            ))}
          </div>

          {!chromeAvailable ? (
            <span className="text-[10.5px] text-[var(--status-warning)]">
              未检测到本机 Google Chrome，请先安装 Chrome 浏览器
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}
