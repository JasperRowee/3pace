import type {
  Bot,
  GroupSharedScreenState,
  RuntimeEnvironmentStatus,
  SandboxSessionItem,
  SharedScreenKind,
} from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import { HtmlMiniAppFrame } from "./HtmlMiniAppFrame.tsx";
import {
  AppWindow,
  ArrowLeft,
  Box,
  Check,
  Globe,
  Laptop,
  Loader2,
  Minimize2,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { ElectronWebviewElement } from "../../env.d.ts";
import { desktopApi } from "../../lib/api.ts";
import { executeWebviewDomCommand } from "../../lib/webviewDomBridge.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { extractHostname, MiniAppIcon } from "../miniapps/MiniAppIcon.tsx";

export type ScreenDisplayMode = "dock" | "sidebar";

export const SHARED_SCREEN_OPTIONS: ReadonlyArray<{
  kind: SharedScreenKind;
  label: string;
  subtitle: string;
  Icon: typeof Monitor;
}> = [
  { kind: "cloud_computer", label: "后台电脑", subtitle: "独立后台桌面与自动化会话", Icon: Monitor },
  { kind: "sandbox", label: "隔离沙箱", subtitle: "Linux 容器与临时 Worktree", Icon: Box },
  { kind: "host_screen", label: "本机屏幕", subtitle: "本机实时直播 · Computer Use", Icon: Laptop },
  { kind: "miniapp", label: "小程序", subtitle: "纯净无导航栏应用画面", Icon: AppWindow },
  { kind: "browser", label: "浏览器", subtitle: "内置持久化共享浏览器", Icon: Globe },
];

export function getSharedScreenLabel(kind: SharedScreenKind): string {
  return SHARED_SCREEN_OPTIONS.find((o) => o.kind === kind)?.label ?? "共享屏幕";
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

const DEFAULT_BROWSER_URL = "https://www.google.com";

function normalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_BROWSER_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

interface SandboxTier1Payload {
  mode: "worktree_ephemeral";
  available: boolean;
  detail: string;
}

interface SandboxTier2Payload {
  mode: "isolated_container";
  available: boolean;
  runtime: string | null;
  detail: string;
  installGuide?: string;
  appleContainerNote?: string | null;
}

interface SandboxStatusPayload {
  ok: boolean;
  tier1: SandboxTier1Payload;
  tier2: SandboxTier2Payload;
  sessions: SandboxSessionItem[];
}

function normalizeSandboxStatus(raw: unknown): SandboxStatusPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const tiers =
    obj.tiers && typeof obj.tiers === "object"
      ? (obj.tiers as Record<string, unknown>)
      : null;

  const rawTier1 = (tiers?.worktree_ephemeral ?? obj.tier1) as
    | Partial<SandboxTier1Payload>
    | undefined;
  const rawTier2 = (tiers?.isolated_container ?? obj.tier2) as
    | Partial<SandboxTier2Payload>
    | undefined;
  const sessions = Array.isArray(obj.sessions)
    ? (obj.sessions as SandboxSessionItem[])
    : [];

  return {
    ok: obj.ok !== false,
    tier1: {
      mode: "worktree_ephemeral",
      available: Boolean(rawTier1?.available),
      detail:
        typeof rawTier1?.detail === "string" && rawTier1.detail.trim()
          ? rawTier1.detail
          : "基于 Git Worktree 的毫秒级临时代码隔离目录。",
    },
    tier2: {
      mode: "isolated_container",
      available: Boolean(rawTier2?.available),
      runtime:
        typeof rawTier2?.runtime === "string" && rawTier2.runtime.trim()
          ? rawTier2.runtime
          : null,
      detail:
        typeof rawTier2?.detail === "string" && rawTier2.detail.trim()
          ? rawTier2.detail
          : "Podman / Docker / OrbStack Linux 容器隔离环境。",
      installGuide:
        typeof rawTier2?.installGuide === "string" ? rawTier2.installGuide : undefined,
      appleContainerNote:
        typeof rawTier2?.appleContainerNote === "string"
          ? rawTier2.appleContainerNote
          : null,
    },
    sessions,
  };
}

/**
 * Scales a logical 16:9 desktop viewport (default 1280×720) proportionally
 * like `object-contain` to fit both container width and height without ever
 * cropping any edge.
 */
function ScaledViewport({
  logicalWidth = 1280,
  logicalHeight = 720,
  children,
}: {
  logicalWidth?: number;
  logicalHeight?: number;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        setSize({ width: rect.width, height: rect.height });
      }
    };
    syncSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && (rect.width > 0 || rect.height > 0)) {
        setSize({ width: rect.width, height: rect.height });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const scale =
    size.width > 0 && size.height > 0
      ? Math.min(size.width / logicalWidth, size.height / logicalHeight)
      : size.width > 0
        ? size.width / logicalWidth
        : 0.22;

  const scaledW = Math.round(logicalWidth * scale);
  const scaledH = Math.round(logicalHeight * scale);

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full items-center justify-center overflow-hidden"
      style={{ background: "var(--bg-subtle)" }}
    >
      <div
        className="relative shrink-0 overflow-hidden bg-white"
        style={{ width: scaledW, height: scaledH }}
      >
        <div
          className="pointer-events-none absolute top-0 left-0 overflow-hidden"
          style={{
            width: logicalWidth,
            height: logicalHeight,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * Applies proportional zoom (`containerWidth / 1280`) to an Electron `<webview>`
 * when docked in a narrow side panel or compact tile so the full desktop page
 * scales down cleanly instead of cropping a corner.
 */
function useProportionalWebviewZoom(
  containerRef: RefObject<HTMLDivElement | null>,
  webviewRef: RefObject<ElectronWebviewElement | null>,
  enabled: boolean,
  options?: { minZoom?: number; logicalWidth?: number; thresholdWidth?: number; depsKey?: string },
) {
  const minZoom = options?.minZoom ?? 0.35;
  const logicalWidth = options?.logicalWidth ?? 1280;
  const thresholdWidth = options?.thresholdWidth ?? 1024;
  const depsKey = options?.depsKey ?? "";
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const el = containerRef.current;
    if (!el) return;
    const syncWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setContainerWidth(Math.round(w));
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (typeof next === "number" && next > 0) {
        setContainerWidth(Math.round(next));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef, enabled, depsKey]);

  const zoom =
    enabled && containerWidth > 0 && containerWidth < thresholdWidth
      ? Math.max(minZoom, Math.min(1, containerWidth / logicalWidth))
      : 1;

  useEffect(() => {
    if (!enabled) return;
    const wv = webviewRef.current;
    if (!wv) return;
    const applyZoom = () => {
      try {
        wv.setZoomFactor?.(zoom);
      } catch {
        // ignore until guest webContents is ready
      }
    };
    applyZoom();
    wv.addEventListener("dom-ready", applyZoom);
    wv.addEventListener("did-navigate", applyZoom);
    return () => {
      wv.removeEventListener("dom-ready", applyZoom);
      wv.removeEventListener("did-navigate", applyZoom);
    };
  }, [webviewRef, enabled, zoom, depsKey]);

  return zoom;
}

export interface SharedScreenSurfaceProps {
  kind: SharedScreenKind;
  sharedScreen?: GroupSharedScreenState | null;
  memberBots: Bot[];
  compact?: boolean;
  onUpdateSharedScreen: (patch: {
    activeKind: SharedScreenKind | null;
    computerUseEnabled?: boolean;
    browserUrl?: string | null;
    miniAppId?: string | null;
  }) => void;
}

/* -------------------------------------------------------------------------- */
/* 1. 后台电脑 (cloud_computer)                                                */
/* -------------------------------------------------------------------------- */

function CloudComputerScreen({
  memberBots,
  compact,
}: {
  memberBots: Bot[];
  compact?: boolean;
}) {
  const { snapshot, updateBot } = useAppState();
  const isElectron = Boolean(typeof window !== "undefined" && window.threePace?.isElectron);
  const [bgMacEnv, setBgMacEnv] = useState<RuntimeEnvironmentStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const bgViewportRef = useRef<HTMLDivElement | null>(null);
  const bgWebviewRef = useRef<ElectronWebviewElement | null>(null);

  useProportionalWebviewZoom(bgViewportRef, bgWebviewRef, Boolean(!compact && isElectron));

  const loadEnv = useCallback(async () => {
    setLoading(true);
    try {
      const res = await desktopApi.fetchSystemPermissions();
      setBgMacEnv(res.environments.find((e) => e.id === "background_mac") ?? null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEnv();
  }, [loadEnv]);

  const ownBots = useMemo(
    () => (memberBots.length > 0 ? memberBots : snapshot.bots).filter((b) => !b.isRemoteFriendBot),
    [memberBots, snapshot.bots],
  );
  const activeBgBots = useMemo(
    () => ownBots.filter((b) => b.runtimeTarget === "background_mac"),
    [ownBots],
  );
  const fallbackUrl =
    snapshot.miniApps.find((m) => m.kind === "url" && m.url)?.url ?? "http://127.0.0.1:19300";

  if (compact) {
    return (
      <div
        className="flex h-full w-full flex-col justify-between p-2.5 select-none"
        style={{ background: "var(--bg-panel)", color: "var(--ink-primary)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-primary)]">
            <Monitor size={12} strokeWidth={1.75} className="text-[var(--ink-secondary)]" />
            <span>后台电脑</span>
          </span>
          <span
            className="inline-flex items-center gap-1 rounded-full px-1.5 py-[1px] text-[10px] font-normal"
            style={{
              background: "var(--bg-subtle)",
              color: bgMacEnv?.available ? "var(--status-online)" : "var(--ink-tertiary)",
            }}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                background: bgMacEnv?.available ? "var(--status-online)" : "var(--ink-muted)",
              }}
            />
            {loading ? "检测中" : bgMacEnv?.available ? "在线" : "独立会话"}
          </span>
        </div>

        <div className="text-[10.5px] leading-[1.45] text-[var(--ink-tertiary)] line-clamp-2">
          {bgMacEnv?.detail || "独立后台 macOS 目录与无焦点浏览器会话，不打断前台窗口。"}
        </div>

        <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--ink-muted)]">
          <span>
            {activeBgBots.length > 0
              ? `${activeBgBots.length} 位成员运行中`
              : "点击下方展开查看实时桌面"}
          </span>
          {activeBgBots.length > 0 ? (
            <span className="flex items-center -space-x-1">
              {activeBgBots.slice(0, 3).map((b) => (
                <BotAvatar key={b.id} bot={b} size={14} staticOnly />
              ))}
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
    >
      <div
        className="flex shrink-0 flex-col gap-2 px-3.5 py-2.5"
        style={{
          background: "var(--bg-panel)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Monitor size={13.5} strokeWidth={1.75} className="text-[var(--ink-secondary)]" />
            <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">后台电脑会话</span>
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-normal"
              style={{
                background: "var(--bg-subtle)",
                color: bgMacEnv?.available ? "var(--status-online)" : "var(--ink-tertiary)",
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  background: bgMacEnv?.available ? "var(--status-online)" : "var(--ink-muted)",
                }}
              />
              {loading ? "检测中" : bgMacEnv?.available ? "就绪" : "独立工作目录"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadEnv()}
            title="刷新状态"
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
        </div>

        {ownBots.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {ownBots.map((bot) => {
              const isBg = bot.runtimeTarget === "background_mac";
              return (
                <button
                  key={bot.id}
                  type="button"
                  onClick={() =>
                    void updateBot(bot.id, {
                      runtimeTarget: isBg ? "local_mac" : "background_mac",
                    })
                  }
                  className={cn(
                    "tp-press inline-flex h-[24px] cursor-pointer items-center gap-1.5 rounded-full px-2 text-[11px] transition-colors",
                    isBg
                      ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                      : "bg-[var(--bg-subtle)] font-normal text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                  )}
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <BotAvatar bot={bot} size={14} staticOnly />
                  <span className="max-w-[84px] truncate">{bot.name}</span>
                  {isBg ? <Check size={10} /> : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      <div
        ref={bgViewportRef}
        className="relative flex min-h-0 flex-1 flex-col bg-white dark:bg-[#111113]"
      >
        {isElectron ? (
          <webview
            ref={(node) => {
              bgWebviewRef.current = node as ElectronWebviewElement | null;
            }}
            src={fallbackUrl}
            partition="persist:3pace-background-mac"
            allowpopups={true}
            className="h-full w-full flex-1 bg-white"
          />
        ) : (
          <div
            className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center"
            style={{ background: "var(--bg-canvas)" }}
          >
            <Monitor size={22} strokeWidth={1.5} className="text-[var(--ink-muted)]" />
            <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
              后台电脑实时工作台
            </div>
            <div className="max-w-[300px] text-[11.5px] leading-[1.55] text-[var(--ink-tertiary)]">
              {bgMacEnv?.detail ||
                "独立后台 macOS 目录与无焦点浏览器会话，Bot 在后台执行构建与自动化时不打断前台操作。"}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. 隔离沙箱 (sandbox)                                                       */
/* -------------------------------------------------------------------------- */

function SandboxScreen({
  memberBots,
  compact,
}: {
  memberBots: Bot[];
  compact?: boolean;
}) {
  const { snapshot, updateBot } = useAppState();
  const [status, setStatus] = useState<SandboxStatusPayload | null>(null);
  const [loading, setLoading] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await desktopApi.fetchSandboxStatus();
      const normalized = normalizeSandboxStatus(res);
      if (normalized) setStatus(normalized);
    } catch {
      // Keep previous status gracefully if check fails transiently
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const ownBots = useMemo(
    () => (memberBots.length > 0 ? memberBots : snapshot.bots).filter((b) => !b.isRemoteFriendBot),
    [memberBots, snapshot.bots],
  );
  const runningSessions = useMemo(
    () => (status?.sessions ?? []).filter((s) => s.status === "running"),
    [status],
  );

  if (compact) {
    return (
      <div
        className="flex h-full w-full flex-col justify-between p-2.5 select-none"
        style={{ background: "var(--bg-panel)", color: "var(--ink-primary)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-primary)]">
            <Box size={12} strokeWidth={1.75} className="text-[var(--ink-secondary)]" />
            <span>隔离沙箱</span>
          </span>
          <span
            className="inline-flex items-center gap-1 rounded-full px-1.5 py-[1px] text-[10px]"
            style={{
              background: "var(--bg-subtle)",
              color:
                status?.tier2.available || status?.tier1.available
                  ? "var(--status-online)"
                  : "var(--ink-tertiary)",
            }}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                background:
                  status?.tier2.available || status?.tier1.available
                    ? "var(--status-online)"
                    : "var(--ink-muted)",
              }}
            />
            {loading
              ? "检测中"
              : status?.tier2.available
                ? status.tier2.runtime || "容器就绪"
                : status?.tier1.available
                  ? "Worktree"
                  : "待检测"}
          </span>
        </div>

        <div className="flex flex-col gap-1 text-[10.5px] text-[var(--ink-tertiary)]">
          <div className="flex items-center justify-between">
            <span>Tier 1 · Worktree</span>
            <span className="text-[var(--ink-secondary)]">
              {status?.tier1.available ? "可用" : "未就绪"}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>Tier 2 · Linux 容器</span>
            <span className="text-[var(--ink-secondary)]">
              {status?.tier2.available ? status.tier2.runtime || "已就绪" : "未安装"}
            </span>
          </div>
        </div>

        <div className="tp-tabular text-[10px] text-[var(--ink-muted)]">
          活跃容器会话：{runningSessions.length} / {status?.sessions.length ?? 0}
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex h-full w-full flex-col overflow-y-auto p-4 gap-3"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Box size={14} strokeWidth={1.75} className="text-[var(--ink-secondary)]" />
          <span className="text-[13px] font-medium text-[var(--ink-primary)]">
            双层 Linux 隔离沙箱
          </span>
        </div>
        <button
          type="button"
          onClick={() => void loadStatus()}
          className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          style={{ border: "0.5px solid var(--edge-hairline)", background: "var(--bg-elevated)" }}
        >
          <RefreshCw size={11} className={loading ? "animate-spin" : ""} />
          <span>刷新</span>
        </button>
      </div>

      {loading && !status ? (
        <div className="flex items-center justify-center gap-2 py-10 text-[12px] text-[var(--ink-tertiary)]">
          <Loader2 size={13} className="animate-spin" />
          <span>正在检测沙盒运行环境…</span>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div
              className="flex flex-col gap-1 rounded-[11px] p-3"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium">Tier 1 · Worktree</span>
                <span
                  className="text-[10.5px]"
                  style={{
                    color: status?.tier1.available ? "var(--status-online)" : "var(--ink-muted)",
                  }}
                >
                  {status?.tier1.available ? "可用" : "未就绪"}
                </span>
              </div>
              <div className="text-[11px] leading-[1.5] text-[var(--ink-tertiary)]">
                {status?.tier1.detail || "基于 Git Worktree 的毫秒级临时代码隔离目录。"}
              </div>
            </div>

            <div
              className="flex flex-col gap-1 rounded-[11px] p-3"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium">Tier 2 · Linux 容器</span>
                <span
                  className="text-[10.5px]"
                  style={{
                    color: status?.tier2.available ? "var(--status-online)" : "var(--ink-muted)",
                  }}
                >
                  {status?.tier2.available ? status.tier2.runtime || "已就绪" : "未安装"}
                </span>
              </div>
              <div className="text-[11px] leading-[1.5] text-[var(--ink-tertiary)]">
                {status?.tier2.detail || "Docker / OrbStack / Apple Container 隔离环境。"}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between px-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)]">
              <span>活跃沙盒会话</span>
              <span className="tp-tabular text-[var(--ink-muted)]">
                {status?.sessions.length ?? 0}
              </span>
            </div>
            {!status || status.sessions.length === 0 ? (
              <div
                className="rounded-[11px] px-3 py-6 text-center text-[11.5px] text-[var(--ink-tertiary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px dashed var(--edge-hairline)",
                }}
              >
                当前没有运行中的隔离沙盒会话
              </div>
            ) : (
              <div
                className="flex flex-col divide-y overflow-hidden rounded-[11px]"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  borderColor: "var(--edge-hairline)",
                }}
              >
                {status.sessions.map((sess) => (
                  <div
                    key={sess.id}
                    className="flex flex-col gap-0.5 px-3 py-2"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-code truncate text-[11.5px] font-medium">
                        {sess.runtime || sess.mode} · {sess.id.slice(0, 8)}
                      </span>
                      <span
                        className="text-[10.5px]"
                        style={{
                          color:
                            sess.status === "running"
                              ? "var(--status-online)"
                              : "var(--ink-tertiary)",
                        }}
                      >
                        {sess.status === "running"
                          ? "运行中"
                          : sess.status === "stopped"
                            ? "已停止"
                            : "已清理"}
                      </span>
                    </div>
                    <div className="font-mono-code truncate text-[10.5px] text-[var(--ink-tertiary)]">
                      {sess.workDir}
                      {(sess.port ?? (sess as SandboxSessionItem & { loopbackPort?: number }).loopbackPort)
                        ? ` · :${sess.port ?? (sess as SandboxSessionItem & { loopbackPort?: number }).loopbackPort}`
                        : ""}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {ownBots.length > 0 ? (
            <div
              className="flex flex-col gap-2 rounded-[11px] p-3"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                切换本群成员至 Linux 沙盒
              </span>
              <div className="flex flex-wrap gap-1.5">
                {ownBots.map((bot) => {
                  const active = bot.runtimeTarget === "linux_sandbox";
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() =>
                        void updateBot(bot.id, {
                          runtimeTarget: active ? "local_mac" : "linux_sandbox",
                        })
                      }
                      className={cn(
                        "tp-press inline-flex h-[24px] cursor-pointer items-center gap-1.5 rounded-full px-2 text-[11px] transition-colors",
                        active
                          ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                          : "bg-[var(--bg-subtle)] font-normal text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                      )}
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <BotAvatar bot={bot} size={14} staticOnly />
                      <span className="max-w-[84px] truncate">{bot.name}</span>
                      {active ? <Check size={10} /> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. 本机屏幕 (host_screen) — Live Mac feed + Computer Use badge/toggle       */
/* -------------------------------------------------------------------------- */

function buildLocalRemoteControlWsUrl(width: number, quality = 65): string | null {
  if (typeof window === "undefined") return null;
  const path = `/api/remote-control/ws?target=local&width=${width}&quality=${quality}`;
  if (API_ORIGIN) {
    return `${API_ORIGIN.replace(/^http/i, "ws")}${path}`;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${path}`;
}

function HostLiveScreen({
  computerUseEnabled,
  compact,
  onToggleComputerUse,
}: {
  computerUseEnabled: boolean;
  compact?: boolean;
  onToggleComputerUse: () => void;
}) {
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pausedFeed, setPausedFeed] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const pausedFeedRef = useRef(pausedFeed);
  pausedFeedRef.current = pausedFeed;
  const activeBlobUrlRef = useRef<string | null>(null);
  const revokeQueueRef = useRef<string[]>([]);

  const pushBlobFrame = useCallback((blob: Blob) => {
    if (blob.size === 0) return;
    const nextUrl = URL.createObjectURL(blob);
    if (activeBlobUrlRef.current?.startsWith("blob:")) {
      revokeQueueRef.current.push(activeBlobUrlRef.current);
      while (revokeQueueRef.current.length > 2) {
        const stale = revokeQueueRef.current.shift();
        if (stale) URL.revokeObjectURL(stale);
      }
    }
    activeBlobUrlRef.current = nextUrl;
    setFrameUrl(nextUrl);
    setErrorMsg(null);
  }, []);

  const handleFrameLoad = useCallback(() => {
    const queue = revokeQueueRef.current;
    if (queue.length === 0) return;
    const current = activeBlobUrlRef.current;
    for (const url of queue) {
      if (url !== current) URL.revokeObjectURL(url);
    }
    revokeQueueRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      if (activeBlobUrlRef.current?.startsWith("blob:")) {
        URL.revokeObjectURL(activeBlobUrlRef.current);
        activeBlobUrlRef.current = null;
      }
      for (const url of revokeQueueRef.current) {
        URL.revokeObjectURL(url);
      }
      revokeQueueRef.current = [];
    };
  }, []);

  // Fast WebSocket binary JPEG stream with automatic reconnect
  useEffect(() => {
    const width = compact ? 640 : 1280;
    const wsUrl = buildLocalRemoteControlWsUrl(width, 65);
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
          if (pausedFeedRef.current) {
            ws.send(JSON.stringify({ type: "config", paused: true }));
          }
        };

        ws.onmessage = (event) => {
          if (cancelled) return;
          if (event.data instanceof Blob) {
            pushBlobFrame(event.data);
            return;
          }
          if (event.data instanceof ArrayBuffer) {
            pushBlobFrame(new Blob([event.data], { type: "image/jpeg" }));
            return;
          }
          if (typeof event.data === "string") {
            try {
              const msg = JSON.parse(event.data) as {
                type?: string;
                error?: string;
                message?: string;
              };
              if (msg.type === "status" && msg.error) {
                setErrorMsg(msg.message || msg.error);
              }
            } catch {
              // ignore malformed JSON
            }
          }
        };

        ws.onerror = () => {
          // onclose handles fallback and reconnect scheduling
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
  }, [compact, pushBlobFrame]);

  // Sync paused state to active WebSocket stream
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "config", paused: pausedFeed }));
    }
  }, [pausedFeed]);

  const fetchFrame = useCallback(async () => {
    try {
      const width = compact ? 640 : 1280;
      const res = await fetch(
        `${API_ORIGIN}/api/remote-control/screen?width=${width}&format=json&t=${Date.now()}`,
      );
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        dataUrl?: string;
        error?: string;
        message?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.dataUrl) {
        setErrorMsg(data?.message || data?.error || "获取本机屏幕失败，请检查屏幕录制权限");
        return;
      }
      if (activeBlobUrlRef.current?.startsWith("blob:")) {
        revokeQueueRef.current.push(activeBlobUrlRef.current);
      }
      activeBlobUrlRef.current = data.dataUrl;
      setFrameUrl(data.dataUrl);
      setErrorMsg(null);
    } catch {
      setErrorMsg("连接本机屏幕流失败");
    }
  }, [compact]);

  // Automatic HTTP fallback polling when WebSocket is not connected
  useEffect(() => {
    if (wsConnected) return;
    void fetchFrame();
    if (pausedFeed) return;
    const timer = window.setInterval(() => {
      void fetchFrame();
    }, compact ? 1500 : 1000);
    return () => window.clearInterval(timer);
  }, [wsConnected, fetchFrame, pausedFeed, compact]);

  return (
    <div
      className="relative flex h-full w-full flex-col overflow-hidden"
      style={{ background: "#0d0d0f", color: "#f4f4f6" }}
    >
      {/* Live Video/Frame Viewport — full aspect ratio, object-contain (never cropped) */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {frameUrl ? (
          <img
            src={frameUrl}
            alt="本机实时屏幕"
            draggable={false}
            onLoad={handleFrameLoad}
            className="h-full w-full max-h-full max-w-full object-contain select-none"
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 px-4 text-center">
            {errorMsg ? (
              <>
                <span className="text-[11px] leading-[1.45] text-white/75">{errorMsg}</span>
                {!compact ? (
                  <button
                    type="button"
                    onClick={() => void desktopApi.requestSystemPermission("screen_recording")}
                    className="cursor-pointer rounded-full border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/20"
                  >
                    前往授予屏幕录制权限
                  </button>
                ) : null}
              </>
            ) : (
              <div className="flex items-center gap-1.5 text-[11px] text-white/60">
                <Loader2 size={12} className="animate-spin" />
                <span>正在连接本机画面…</span>
              </div>
            )}
          </div>
        )}

        {/* Subtle Top-Left Status Badge */}
        <div className="pointer-events-auto absolute top-2 left-2 flex items-center gap-1.5">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2 py-[3px] text-[10px] font-medium backdrop-blur-md"
            style={{
              background: "rgba(15, 15, 18, 0.72)",
              border: "0.5px solid rgba(255, 255, 255, 0.16)",
              color: "#f4f4f6",
            }}
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                computerUseEnabled ? "animate-pulse" : "",
              )}
              style={{
                background: computerUseEnabled ? "#34d399" : "#a1a1aa",
              }}
            />
            <span>
              {computerUseEnabled
                ? "本机直播 · Computer Use 已默认开启"
                : "本机直播 · Computer Use 已暂停"}
            </span>
          </span>

          {!compact ? (
            <>
              <button
                type="button"
                onClick={onToggleComputerUse}
                title={computerUseEnabled ? "暂停 Computer Use" : "恢复 Computer Use"}
                className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-full px-2 text-[10px] font-medium backdrop-blur-md transition-colors hover:bg-white/20"
                style={{
                  background: "rgba(15, 15, 18, 0.72)",
                  border: "0.5px solid rgba(255, 255, 255, 0.16)",
                  color: "#f4f4f6",
                }}
              >
                {computerUseEnabled ? <Pause size={9.5} /> : <Play size={9.5} />}
                <span>{computerUseEnabled ? "暂停操控" : "恢复操控"}</span>
              </button>
              <button
                type="button"
                onClick={() => setPausedFeed((p) => !p)}
                title={pausedFeed ? "恢复画面刷新" : "暂停画面刷新"}
                className="inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-full backdrop-blur-md transition-colors hover:bg-white/20"
                style={{
                  background: "rgba(15, 15, 18, 0.72)",
                  border: "0.5px solid rgba(255, 255, 255, 0.16)",
                  color: "#f4f4f6",
                }}
              >
                <RotateCw size={10} className={!pausedFeed ? "" : "opacity-50"} />
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. 小程序 (miniapp) — Menu-First Grid -> Pure Content Mode                  */
/* -------------------------------------------------------------------------- */

function MiniAppPureScreen({
  miniAppId,
  compact,
  onSelectMiniApp,
}: {
  miniAppId?: string | null;
  compact?: boolean;
  onSelectMiniApp: (id: string | null) => void;
}) {
  const { snapshot } = useAppState();
  const isElectron = Boolean(typeof window !== "undefined" && window.threePace?.isElectron);

  const chosen = useMemo(() => {
    if (!miniAppId) return null;
    return snapshot.miniApps.find((m) => m.id === miniAppId) ?? null;
  }, [snapshot.miniApps, miniAppId]);

  const sharedWebviewRef = useRef<ElectronWebviewElement | null>(null);
  const miniViewportRef = useRef<HTMLDivElement | null>(null);

  useProportionalWebviewZoom(
    miniViewportRef,
    sharedWebviewRef,
    Boolean(chosen && chosen.kind === "url" && isElectron),
    {
      minZoom: compact ? 0.2 : 0.35,
      depsKey: chosen?.id ?? "",
    },
  );

  useEffect(() => {
    if (!chosen || chosen.kind !== "url" || !isElectron) return;
    const appId = chosen.id;
    const unsubscribe = desktopApi.subscribeEvents((ev) => {
      if (ev.type !== "mini_app_dom_cmd" || ev.miniAppId !== appId) return;
      const el = sharedWebviewRef.current;
      if (!el) return;
      void executeWebviewDomCommand(el, ev).then((outcome) => {
        void desktopApi.postMiniAppDomResult(appId, {
          requestId: ev.requestId,
          ok: outcome.ok,
          result: outcome.result,
          error: outcome.error,
        });
      });
    });
    return unsubscribe;
  }, [chosen, isElectron]);

  // Menu-first flow: when no miniAppId is selected, display a clean MiniApp Menu Grid
  if (!chosen) {
    if (snapshot.miniApps.length === 0) {
      return (
        <div
          className="flex h-full w-full flex-col items-center justify-center gap-1.5 p-4 text-center"
          style={{ background: "var(--bg-panel)", color: "var(--ink-tertiary)" }}
        >
          <AppWindow size={18} strokeWidth={1.6} className="text-[var(--ink-muted)]" />
          <span className="text-[11.5px]">暂无已挂载的小程序</span>
        </div>
      );
    }

    return (
      <div
        className="flex h-full w-full flex-col overflow-y-auto"
        style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
      >
        <div
          className={cn(
            "flex shrink-0 items-center justify-between gap-2",
            compact ? "px-2.5 pt-2 pb-1" : "px-4 pt-4 pb-2",
          )}
        >
          <span
            className={cn(
              "font-medium text-[var(--ink-primary)]",
              compact ? "text-[11px]" : "text-[13px]",
            )}
          >
            选择小程序
          </span>
          <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
            {snapshot.miniApps.length} 个应用
          </span>
        </div>

        <div
          className={cn(
            "grid flex-1 content-start",
            compact ? "grid-cols-2 gap-1.5 px-2.5 pb-2.5" : "grid-cols-2 gap-2.5 px-4 pb-4 sm:grid-cols-3",
          )}
        >
          {snapshot.miniApps.map((app) => {
            const desc =
              app.description?.trim() ||
              extractHostname(app.url) ||
              (app.kind === "html" ? "本地 HTML 应用" : "内置 Web 应用");
            return (
              <button
                key={app.id}
                type="button"
                onClick={() => onSelectMiniApp(app.id)}
                className={cn(
                  "tp-press group/tile flex cursor-pointer items-center gap-2 rounded-[10px] text-left outline-none transition-colors hover:bg-[var(--bg-hover)]",
                  compact ? "p-1.5" : "flex-col items-start gap-2.5 p-3",
                )}
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <MiniAppIcon app={app} size={compact ? 24 : 34} />
                <div className="min-w-0 flex-1 w-full">
                  <div
                    className={cn(
                      "truncate font-medium text-[var(--ink-primary)]",
                      compact ? "text-[11px] leading-[1.3]" : "text-[12.5px] leading-[1.35]",
                    )}
                  >
                    {app.name}
                  </div>
                  <div
                    className={cn(
                      "truncate text-[var(--ink-tertiary)]",
                      compact ? "text-[9.5px] leading-[1.3]" : "mt-0.5 text-[11px] leading-[1.4]",
                    )}
                  >
                    {desc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const partition =
    (chosen as typeof chosen & { partition?: string }).partition ||
    (chosen.permissions?.isolateSession
      ? `persist:3pace-app-${chosen.id}`
      : "persist:3pace-shared");

  const isElectronUrlWebview = Boolean(isElectron && chosen.kind === "url" && chosen.url);

  const renderSurfaceContent = (scaled: boolean) => {
    const dimStyle = scaled ? { width: 1280, height: 720 } : undefined;
    if (chosen.kind === "url" && chosen.url) {
      return isElectron ? (
        <webview
          ref={(node) => {
            sharedWebviewRef.current = node as ElectronWebviewElement | null;
          }}
          key={`${chosen.id}:${partition}`}
          src={chosen.url}
          partition={partition}
          allowpopups={true}
          style={{ width: "100%", height: "100%", display: "flex" }}
          className="h-full w-full flex-1 bg-white"
        />
      ) : (
        <iframe
          key={chosen.id}
          title={chosen.name}
          src={chosen.url}
          style={dimStyle}
          className={scaled ? "block border-0 bg-white" : "h-full w-full flex-1 border-0 bg-white"}
        />
      );
    }
    if (chosen.kind === "html") {
      return (
        <HtmlMiniAppFrame
          app={chosen}
          style={dimStyle}
          className={scaled ? "block border-0 bg-white" : "h-full w-full flex-1 border-0 bg-white"}
        />
      );
    }
    return (
      <div
        className="flex h-full w-full items-center justify-center text-[11.5px]"
        style={{ background: "var(--bg-panel)", color: "var(--ink-tertiary)" }}
      >
        {chosen.name}
      </div>
    );
  };

  return (
    <div className="group/mini relative flex h-full w-full flex-col overflow-hidden bg-white">
      {/* Pure content mode: NO top switcher pill, NO navigation bar */}
      <div ref={miniViewportRef} className="relative flex min-h-0 flex-1 flex-col">
        {compact && !isElectronUrlWebview ? (
          <ScaledViewport logicalWidth={1280} logicalHeight={720}>
            {renderSurfaceContent(true)}
          </ScaledViewport>
        ) : (
          renderSurfaceContent(false)
        )}
      </div>

      {/* Subtle hover-only 返回菜单 pill in bottom-left corner (never overlaps macOS traffic lights) */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSelectMiniApp(null);
        }}
        title="返回小程序菜单"
        className={cn(
          "app-no-drag tp-press pointer-events-none absolute z-30 inline-flex cursor-pointer items-center gap-1 rounded-full border-0 font-medium opacity-0 backdrop-blur-md transition-opacity duration-150 group-hover/mini:pointer-events-auto group-hover/mini:opacity-100",
          compact ? "bottom-1.5 left-1.5 h-[22px] px-2 text-[10px]" : "bottom-3 left-3 h-[28px] px-2.5 text-[11.5px]",
        )}
        style={{
          background: "rgba(18, 18, 20, 0.76)",
          border: "0.5px solid rgba(255, 255, 255, 0.16)",
          color: "#ffffff",
        }}
      >
        <ArrowLeft size={compact ? 10 : 12} strokeWidth={1.9} />
        <span>返回菜单</span>
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. 浏览器 (browser) — Minimal URL bar + Electron <webview> / <iframe>       */
/* -------------------------------------------------------------------------- */

function BrowserSharedScreen({
  browserUrl,
  compact,
  onPersistUrl,
}: {
  browserUrl?: string | null;
  compact?: boolean;
  onPersistUrl: (nextUrl: string) => void;
}) {
  const isElectron = Boolean(typeof window !== "undefined" && window.threePace?.isElectron);
  const resolvedInitial = normalizeBrowserUrl(browserUrl || DEFAULT_BROWSER_URL);
  const [currentUrl, setCurrentUrl] = useState(resolvedInitial);
  const [urlInput, setUrlInput] = useState(resolvedInitial);
  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const browserViewportRef = useRef<HTMLDivElement | null>(null);

  useProportionalWebviewZoom(
    browserViewportRef,
    webviewRef,
    Boolean(!compact && isElectron),
    { depsKey: currentUrl },
  );

  useEffect(() => {
    const next = normalizeBrowserUrl(browserUrl || DEFAULT_BROWSER_URL);
    setCurrentUrl(next);
    setUrlInput(next);
  }, [browserUrl]);

  useEffect(() => {
    const el = webviewRef.current;
    if (!el || !isElectron) return;
    const syncUrl = () => {
      try {
        const next = el.getURL();
        if (next) setUrlInput(next);
      } catch {
        // ignore
      }
    };
    el.addEventListener("did-navigate", syncUrl);
    el.addEventListener("did-navigate-in-page", syncUrl);
    return () => {
      el.removeEventListener("did-navigate", syncUrl);
      el.removeEventListener("did-navigate-in-page", syncUrl);
    };
  }, [isElectron, currentUrl]);

  const handleNavigate = () => {
    const next = normalizeBrowserUrl(urlInput);
    setUrlInput(next);
    setCurrentUrl(next);
    onPersistUrl(next);
    try {
      void webviewRef.current?.loadURL(next);
    } catch {
      // handled via src prop
    }
  };

  if (compact) {
    return (
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-white">
        <ScaledViewport logicalWidth={1280} logicalHeight={720}>
          {isElectron ? (
            <webview
              ref={webviewRef}
              src={currentUrl}
              partition="persist:3pace-browser"
              allowpopups={true}
              style={{ width: 1280, height: 720 }}
              className="block bg-white"
            />
          ) : (
            <iframe
              title="共享浏览器"
              src={currentUrl}
              style={{ width: 1280, height: 720 }}
              className="block border-0 bg-white"
            />
          )}
        </ScaledViewport>
        <div
          className="pointer-events-none absolute bottom-1.5 left-1.5 z-10 inline-flex max-w-[68%] items-center gap-1 rounded-full px-2 py-[2px] text-[9.5px] opacity-0 backdrop-blur-md transition-opacity duration-150 group-hover/screen:opacity-100"
          style={{
            background: "rgba(18, 18, 20, 0.72)",
            border: "0.5px solid rgba(255, 255, 255, 0.14)",
            color: "#f4f4f6",
          }}
        >
          <Globe size={9.5} className="shrink-0 opacity-80" />
          <span className="font-mono-code truncate">
            {currentUrl.replace(/^https?:\/\//, "")}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
    >
      {/* Minimal URL bar */}
      <div
        className="flex h-[34px] shrink-0 items-center gap-1 px-2"
        style={{
          background: "var(--bg-panel)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <button
          type="button"
          disabled={!isElectron}
          title="后退"
          onClick={() => {
            try {
              webviewRef.current?.goBack();
            } catch {
              // ignore
            }
          }}
          className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40"
        >
          <ArrowLeft size={12} />
        </button>
        <button
          type="button"
          title="刷新"
          onClick={() => {
            if (isElectron) {
              try {
                webviewRef.current?.reload();
              } catch {
                // ignore
              }
            } else {
              setCurrentUrl((prev) => prev);
            }
          }}
          className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          <RotateCw size={11.5} />
        </button>
        <input
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleNavigate();
          }}
          placeholder="输入网址并回车…"
          className="font-mono-code min-w-0 flex-1 rounded-[6px] px-2 py-[3px] text-[11px] outline-none"
          style={{
            background: "var(--bg-canvas)",
            border: "0.5px solid var(--edge-hairline)",
            color: "var(--ink-primary)",
          }}
        />
      </div>

      <div ref={browserViewportRef} className="relative flex min-h-0 flex-1 flex-col bg-white">
        {isElectron ? (
          <webview
            ref={webviewRef}
            src={currentUrl}
            partition="persist:3pace-browser"
            allowpopups={true}
            className="h-full w-full flex-1 bg-white"
          />
        ) : (
          <iframe
            title="共享浏览器"
            src={currentUrl}
            className="h-full w-full flex-1 border-0 bg-white"
          />
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Unified SharedScreenSurface Dispatcher                                     */
/* -------------------------------------------------------------------------- */

export function SharedScreenSurface({
  kind,
  sharedScreen,
  memberBots,
  compact = false,
  onUpdateSharedScreen,
}: SharedScreenSurfaceProps) {
  const computerUseEnabled = sharedScreen?.computerUseEnabled ?? true;

  switch (kind) {
    case "cloud_computer":
      return <CloudComputerScreen memberBots={memberBots} compact={compact} />;
    case "sandbox":
      return <SandboxScreen memberBots={memberBots} compact={compact} />;
    case "host_screen":
      return (
        <HostLiveScreen
          computerUseEnabled={computerUseEnabled}
          compact={compact}
          onToggleComputerUse={() =>
            onUpdateSharedScreen({
              activeKind: "host_screen",
              computerUseEnabled: !computerUseEnabled,
            })
          }
        />
      );
    case "miniapp":
      return (
        <MiniAppPureScreen
          miniAppId={sharedScreen?.miniAppId}
          compact={compact}
          onSelectMiniApp={(id) =>
            onUpdateSharedScreen({
              activeKind: "miniapp",
              miniAppId: id,
            })
          }
        />
      );
    case "browser":
      return (
        <BrowserSharedScreen
          browserUrl={sharedScreen?.browserUrl}
          compact={compact}
          onPersistUrl={(nextUrl) =>
            onUpdateSharedScreen({
              activeKind: "browser",
              browserUrl: nextUrl,
            })
          }
        />
      );
  }
}

/* -------------------------------------------------------------------------- */
/* Pure Standalone Right Sidebar for Single Screen (ZERO tabs, ZERO toolbars) */
/* -------------------------------------------------------------------------- */

export function StandaloneScreenSidebar({
  kind,
  sharedScreen,
  memberBots,
  onUpdateSharedScreen,
  onReturnToDock,
  onCloseScreen,
}: {
  kind: SharedScreenKind;
  sharedScreen?: GroupSharedScreenState | null;
  memberBots: Bot[];
  onUpdateSharedScreen: SharedScreenSurfaceProps["onUpdateSharedScreen"];
  onReturnToDock: () => void;
  onCloseScreen: () => void;
}) {
  return (
    <div
      className="group/side relative flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
    >
      <SharedScreenSurface
        kind={kind}
        sharedScreen={sharedScreen}
        memberBots={memberBots}
        compact={false}
        onUpdateSharedScreen={onUpdateSharedScreen}
      />

      {/* Tiny floating/hover collapse & close pill — ZERO tabs, ZERO extra toolbars */}
      <div
        className="app-no-drag pointer-events-auto absolute top-2 right-2 z-30 flex items-center gap-0.5 rounded-full p-0.5 opacity-60 backdrop-blur-md transition-opacity duration-150 group-hover/side:opacity-100"
        style={{
          background: "rgba(18, 18, 20, 0.72)",
          border: "0.5px solid rgba(255, 255, 255, 0.16)",
        }}
      >
        <button
          type="button"
          title="收起"
          aria-label="收起"
          onClick={onReturnToDock}
          className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/85 transition-colors hover:bg-white/15 hover:text-white"
        >
          <Minimize2 size={11.5} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          title="关闭共享屏幕"
          aria-label="关闭共享屏幕"
          onClick={onCloseScreen}
          className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/85 transition-colors hover:bg-white/15 hover:text-white"
        >
          <X size={12} strokeWidth={1.9} />
        </button>
      </div>
    </div>
  );
}
