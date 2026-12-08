import type {
  AiEngineId,
  AppBootstrapSnapshot,
  EngineAccountProfile,
  EngineAccountStatus,
  EngineQuotaReading,
} from "@3pace/shared";
import { PersonAvatar, cn } from "@3pace/ui";
import {
  AppWindow,
  ArrowUpCircle,
  CalendarCheck2,
  Check,
  Copy,
  FileText,
  FlaskConical,
  Mail,
  MessageSquare,
  Moon,
  Puzzle,
  RefreshCw,
  RotateCw,
  Settings,
  Smartphone,
  Sun,
  User,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi, type InboxItemClient, type RuntimeActiveJobsResponse } from "../lib/api.ts";
import { RestartProtectionModal } from "./RestartProtectionModal.tsx";
import { useAppState, type NavSection } from "../state/AppStateContext.tsx";
import { useI18n } from "../state/I18nContext.tsx";
import { BrandLogo } from "../views/studio/BrandLogo.tsx";
import { deriveMiniAppMonogram } from "../views/miniapps/MiniAppIcon.tsx";
import {
  AccountDetailModal,
  clampQuotaPct,
  formatQuotaResetCountdown,
  formatQuotaUsageSummary,
  getPlatformLogoSlug,
  getPlatformName,
  hasLiveQuotaSignal,
  isGeminiFamilyEngine,
  normalizeAccountDisplayName,
  resolveUnifiedEngineQuota,
} from "./AccountDetailModal.tsx";

const RAIL_ITEMS: Array<{
  id: NavSection;
  labelKey: string;
  fallbackLabel: string;
  shortcut?: string;
  Icon: typeof MessageSquare;
}> = [
  { id: "messages", labelKey: "nav.messages", fallbackLabel: "消息", Icon: MessageSquare },
  { id: "inbox", labelKey: "nav.inbox", fallbackLabel: "收件箱", Icon: Mail },
  { id: "docs", labelKey: "nav.docs", fallbackLabel: "文档与代码", Icon: FileText },
  { id: "apps", labelKey: "nav.apps", fallbackLabel: "小程序", Icon: AppWindow },
  { id: "routines", labelKey: "nav.routines", fallbackLabel: "计划", Icon: CalendarCheck2 },
  { id: "contacts", labelKey: "nav.contacts", fallbackLabel: "通讯录", Icon: Users },
  { id: "modellab", labelKey: "nav.modellab", fallbackLabel: "模型实验室", Icon: FlaskConical },
  { id: "studio", labelKey: "nav.studio", fallbackLabel: "插件", Icon: Puzzle },
];

const ENGINE_DISPLAY_ORDER: ReadonlyArray<AiEngineId> = [
  "codex",
  "claude",
  "antigravity",
  "gemini",
  "antigravity-acp",
  "grok",
  "deepseek",
  "kimi",
  "qwen",
  "glm",
  "minimax",
  "muse",
  "step",
  "hunyuan",
  "doubao",
  "openai",
];

const UPDATER_SNOOZE_KEY = "3pace.updater.snoozeUntil";
const UPDATER_SNOOZE_MS = 4 * 3600 * 1000;

type UpdaterStatusWithReady = NonNullable<Awaited<ReturnType<typeof desktopApi.fetchUpdaterStatus>>> & {
  readyToRestart?: boolean;
  readyVersion?: string | null;
};

interface QuotaBarSlot {
  pct: number;
  secondary?: boolean;
}

interface QuotaRow {
  id: string;
  engine: EngineAccountStatus;
  account: EngineAccountProfile;
  accountName: string;
  engineTag: string;
  logoSlug: string;
  available: boolean;
  hasRealBars: boolean;
  summaryText: string;
  bars: QuotaBarSlot[];
  isLow: boolean;
  resetLines: string[];
}

function buildWindowMetrics(
  fiveHourLeft: number | null,
  sevenDayLeft: number | null,
  fallbackAvgLeft: number | null,
): { bars: QuotaBarSlot[]; summaryText: string | null; isLow: boolean } {
  const bars: QuotaBarSlot[] = [];
  if (fiveHourLeft !== null && sevenDayLeft !== null) {
    bars.push({ pct: fiveHourLeft }, { pct: sevenDayLeft, secondary: true });
  } else if (fiveHourLeft !== null) {
    bars.push({ pct: fiveHourLeft });
  } else if (sevenDayLeft !== null) {
    bars.push({ pct: sevenDayLeft });
  } else if (fallbackAvgLeft !== null) {
    bars.push({ pct: fallbackAvgLeft });
  }

  let summaryText: string | null = null;
  if (fiveHourLeft !== null && sevenDayLeft !== null) {
    summaryText = `5h ${fiveHourLeft}% · 7天 ${sevenDayLeft}%`;
  } else if (fiveHourLeft !== null) {
    summaryText = `5h ${fiveHourLeft}%`;
  } else if (sevenDayLeft !== null) {
    summaryText = `7天 ${sevenDayLeft}%`;
  } else if (fallbackAvgLeft !== null) {
    summaryText = `余 ${fallbackAvgLeft}%`;
  }

  const isLow =
    (fiveHourLeft !== null && fiveHourLeft < 20) ||
    (sevenDayLeft !== null && sevenDayLeft < 20) ||
    (fallbackAvgLeft !== null && fallbackAvgLeft < 20);

  return { bars, summaryText, isLow };
}

function buildResetLines(
  engine: AiEngineId,
  q: EngineQuotaReading | undefined,
): string[] {
  if (!q) return [];
  const lines: string[] = [];

  if (q.fiveHourAvailable && q.fiveHourResetsAt) {
    const formatted = formatQuotaResetCountdown(q.fiveHourResetsAt, { includeClock: false });
    if (formatted) lines.push(`5h：${formatted}`);
  }
  if (q.sevenDayAvailable && q.sevenDayResetsAt) {
    const formatted = formatQuotaResetCountdown(q.sevenDayResetsAt, { includeClock: false });
    if (formatted) lines.push(`7天：${formatted}`);
  }

  if (lines.length === 0 && q.modelQuotas && q.modelQuotas.length > 0) {
    const candidates = isGeminiFamilyEngine(engine)
      ? (() => {
          const gem = q.modelQuotas!.filter((m) => m.name.toLowerCase().includes("gemini"));
          return gem.length > 0 ? gem : q.modelQuotas!;
        })()
      : q.modelQuotas;

    for (const mq of candidates.slice(0, 3)) {
      const formatted = formatQuotaResetCountdown(mq.resetsAt, { includeClock: false });
      if (formatted) {
        lines.push(`${mq.name}：${formatted}`);
      }
    }
  }

  if (lines.length === 0 && q.resetLabel) {
    const formatted = formatQuotaResetCountdown(q.resetLabel, { includeClock: false });
    if (formatted) lines.push(formatted);
  }

  return lines;
}

function buildAccountQuotaRow(
  eng: EngineAccountStatus,
  acc: EngineAccountProfile,
  allEngines: readonly EngineAccountStatus[],
): QuotaRow {
  const unified = acc.isDefault ? resolveUnifiedEngineQuota(eng, allEngines).quota : undefined;
  const q = hasLiveQuotaSignal(acc.quota) ? acc.quota : (unified ?? acc.quota ?? (acc.isDefault ? eng.quota : undefined));
  const available = Boolean(
    acc.authenticated || acc.apiKeyConfigured || (acc.isDefault && eng.available) || hasLiveQuotaSignal(q),
  );
  const rawAccountName = (acc.label || (acc.isDefault ? eng.accountName : undefined) || eng.label || eng.engine).trim();
  const accountName = normalizeAccountDisplayName(eng.engine, rawAccountName, acc.isDefault);
  const engineTag = getPlatformName(eng.engine);
  const logoSlug = getPlatformLogoSlug(eng.engine);

  const fiveHourLeft = q?.fiveHourAvailable
    ? clampQuotaPct(q.fiveHourLeftPct ?? 100 - q.fiveHourUsedPct)
    : null;
  const sevenDayLeft = q?.sevenDayAvailable
    ? clampQuotaPct(q.sevenDayLeftPct ?? 100 - q.weeklyUsedPct)
    : null;

  const modelQuotas = q?.modelQuotas ?? [];
  const primaryModelQuotas = isGeminiFamilyEngine(eng.engine)
    ? modelQuotas.filter((item) => item.name.toLowerCase().includes("gemini"))
    : modelQuotas;
  const fallbackQuotas = primaryModelQuotas.length > 0 ? primaryModelQuotas : modelQuotas;
  const modelAvgLeft =
    fallbackQuotas.length > 0
      ? clampQuotaPct(fallbackQuotas.reduce((sum, item) => sum + item.leftPct, 0) / fallbackQuotas.length)
      : null;

  const metrics = buildWindowMetrics(fiveHourLeft, sevenDayLeft, modelAvgLeft);
  const tokensToday = q?.tokensToday ?? 0;
  const usageSummary = formatQuotaUsageSummary(q);
  const planLabel = q?.planLabel?.trim();

  let summaryText: string;
  if (!available && metrics.bars.length === 0) {
    summaryText = "已配置";
  } else if (metrics.summaryText) {
    summaryText = metrics.summaryText;
  } else if (usageSummary) {
    summaryText = usageSummary;
  } else if (tokensToday > 0) {
    summaryText =
      tokensToday >= 1000
        ? `今日 ${(tokensToday / 1000).toFixed(1)}k tok`
        : `今日 ${tokensToday} tok`;
  } else if (planLabel) {
    summaryText = `${planLabel} · 已就绪`;
  } else {
    summaryText = "已就绪";
  }

  const isLow = metrics.isLow || q?.status === "warning" || q?.status === "rerouted";
  const resetLines = buildResetLines(eng.engine, q);

  return {
    id: `${eng.engine}:${acc.id}`,
    engine: eng,
    account: acc,
    accountName,
    engineTag,
    logoSlug,
    available,
    hasRealBars: metrics.bars.length > 0,
    summaryText,
    bars: metrics.bars,
    isLow,
    resetLines,
  };
}

interface HoveredRailTooltip {
  label: string;
  shortcut?: string;
  centerY: number;
}

interface HoveredQuotaTooltip {
  lines: string[];
  left: number;
  centerY: number;
}

/** Permanent 72px leftmost navigation rail (centers macOS traffic lights cleanly inside the rail). */
export function LeftNavRail() {
  const { t } = useI18n();
  const {
    snapshot,
    serverConnected,
    theme,
    toggleTheme,
    activeSection,
    setActiveSection,
    activeMiniAppId,
    openMiniApp,
    closeMiniAppTab,
    sidebarCollapsed,
    setSidebarCollapsed,
    setSettingsOpen,
  } = useAppState();

  const [popoverPos, setPopoverPos] = useState<{ left: number; bottom: number } | null>(null);
  const [hoveredTip, setHoveredTip] = useState<HoveredRailTooltip | null>(null);
  const [hoveredQuotaTip, setHoveredQuotaTip] = useState<HoveredQuotaTooltip | null>(null);
  const [detailTarget, setDetailTarget] = useState<{ engineId: AiEngineId; accountId: string } | null>(null);
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [loadingQuota, setLoadingQuota] = useState(false);
  const [copiedNode, setCopiedNode] = useState(false);
  const [availableUpdateVersion, setAvailableUpdateVersion] = useState<string | null>(null);
  const [readyUpdateVersion, setReadyUpdateVersion] = useState<string | null>(null);
  const [readyToRestart, setReadyToRestart] = useState(false);
  const [downloadPhase, setDownloadPhase] = useState<string>("idle");
  const [downloadPercent, setDownloadPercent] = useState<number>(0);
  const [restartingUpdate, setRestartingUpdate] = useState(false);
  const [updaterSnoozeUntil, setUpdaterSnoozeUntil] = useState<number>(() => {
    try {
      const raw = window.localStorage.getItem(UPDATER_SNOOZE_KEY);
      const parsed = raw ? Number(raw) : 0;
      return Number.isFinite(parsed) ? parsed : 0;
    } catch {
      return 0;
    }
  });
  const [updaterNowMs, setUpdaterNowMs] = useState(() => Date.now());
  const [p2pStatus, setP2pStatus] = useState<{ online?: boolean; nodeId?: string; shareCard?: string } | null>(null);

  const avatarBtnRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const p2pOnline = (snapshot.me.p2pOnline || Boolean(p2pStatus?.online)) && serverConnected;
  const waitingCount = snapshot.needsYou.length;
  const inboxUnreadCount = useMemo(() => {
    const inbox = (snapshot as AppBootstrapSnapshot & { inbox?: InboxItemClient[] }).inbox ?? [];
    const unreadInbox = inbox.filter((item) => !item.read || item.status === "pending").length;
    return (snapshot.needsYou ?? []).length + unreadInbox;
  }, [snapshot]);
  const menuOpen = Boolean(popoverPos);
  const pinnedMiniApps = useMemo(
    () => snapshot.miniApps.filter((a) => a.pinnedToNav === true),
    [snapshot.miniApps],
  );
  const activePinnedMiniAppId =
    activeSection === "apps" && pinnedMiniApps.some((a) => a.id === activeMiniAppId)
      ? activeMiniAppId
      : null;

  const fetchP2pStatus = useCallback(async () => {
    try {
      const apiOrigin =
        typeof window !== "undefined" && window.location.protocol === "file:"
          ? "http://127.0.0.1:19300"
          : "";
      const res = await fetch(`${apiOrigin}/api/p2p/status`);
      if (!res.ok) return null;
      const data = (await res.json()) as { online?: boolean; nodeId?: string; shareCard?: string };
      setP2pStatus(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshQuotas = useCallback(async () => {
    setLoadingQuota(true);
    try {
      const res = await desktopApi.fetchEnginesStatus();
      if (res?.engines) {
        setEngines(res.engines);
      }
    } finally {
      setLoadingQuota(false);
    }
  }, []);

  useEffect(() => {
    void refreshQuotas();
    const onEnginesUpdated = () => {
      void refreshQuotas();
    };
    window.addEventListener("3pace:engines-updated", onEnginesUpdated);
    return () => {
      window.removeEventListener("3pace:engines-updated", onEnginesUpdated);
    };
  }, [refreshQuotas]);

  const applyUpdaterStatus = useCallback((status: UpdaterStatusWithReady | null) => {
    if (!status) return;
    const phase = status.downloadState?.phase ?? (status.readyToRestart ? "ready" : "idle");
    const pct = typeof status.downloadState?.percent === "number" ? Math.round(status.downloadState.percent) : 0;
    setDownloadPhase(phase);
    setDownloadPercent(pct);

    const isReady = Boolean(status.readyToRestart || phase === "ready");
    const nextReadyVer =
      status.readyVersion ||
      status.downloadState?.version ||
      status.latestRelease?.version ||
      null;
    setReadyToRestart(isReady);
    if (isReady && nextReadyVer) {
      setReadyUpdateVersion(nextReadyVer);
    } else if (!isReady) {
      setReadyUpdateVersion(null);
    }
    if (status.updateAvailable && status.latestRelease?.version) {
      setAvailableUpdateVersion(status.latestRelease.version);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const pollUpdaterStatus = async () => {
      try {
        const status = (await desktopApi.fetchUpdaterStatus()) as UpdaterStatusWithReady | null;
        if (cancelled || !status) return;
        applyUpdaterStatus(status);
      } catch {
        // silent background status check
      }
    };

    const onUpdaterSse = (e: Event) => {
      const detail = (e as CustomEvent<{
        updateAvailable?: boolean;
        readyToRestart?: boolean;
        version?: string | null;
        phase?: string;
        percent?: number;
      }>).detail;
      if (!detail) return;
      if (detail.phase) setDownloadPhase(detail.phase);
      if (typeof detail.percent === "number") setDownloadPercent(Math.round(detail.percent));
      if (detail.updateAvailable && detail.version) {
        setAvailableUpdateVersion(detail.version);
      }
      if (detail.readyToRestart || detail.phase === "ready") {
        setReadyToRestart(true);
        if (detail.version) setReadyUpdateVersion(detail.version);
      }
    };
    window.addEventListener("3pace:updater-status", onUpdaterSse);

    const bootTimer = window.setTimeout(() => {
      void pollUpdaterStatus();
      void desktopApi
        .checkUpdater()
        .then((res) => {
          if (!cancelled && res.ok && res.updateAvailable && res.latestRelease?.version) {
            setAvailableUpdateVersion(res.latestRelease.version);
          }
          if (!cancelled) {
            void pollUpdaterStatus();
          }
        })
        .catch(() => {
          // silent background check
        });
    }, 3000);

    const pollInterval = window.setInterval(() => {
      void pollUpdaterStatus();
    }, 15 * 60 * 1000);

    return () => {
      cancelled = true;
      window.removeEventListener("3pace:updater-status", onUpdaterSse);
      window.clearTimeout(bootTimer);
      window.clearInterval(pollInterval);
    };
  }, [applyUpdaterStatus]);

  // Fast 5s polling while actively downloading/verifying so ready state is reflected immediately
  useEffect(() => {
    if (downloadPhase !== "downloading" && downloadPhase !== "verifying") return;
    let cancelled = false;
    const fastTimer = window.setInterval(async () => {
      try {
        const status = (await desktopApi.fetchUpdaterStatus()) as UpdaterStatusWithReady | null;
        if (!cancelled && status) applyUpdaterStatus(status);
      } catch {
        // silent
      }
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(fastTimer);
    };
  }, [downloadPhase, applyUpdaterStatus]);

  const handleSnoozeUpdater = useCallback(() => {
    const until = Date.now() + UPDATER_SNOOZE_MS;
    setUpdaterSnoozeUntil(until);
    setUpdaterNowMs(Date.now());
    try {
      window.localStorage.setItem(UPDATER_SNOOZE_KEY, String(until));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  useEffect(() => {
    if (!readyToRestart || !readyUpdateVersion) return;
    const remaining = updaterSnoozeUntil - Date.now();
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => {
      setUpdaterNowMs(Date.now());
    }, Math.min(remaining + 500, 60 * 60 * 1000));
    return () => window.clearTimeout(timer);
  }, [readyToRestart, readyUpdateVersion, updaterSnoozeUntil, updaterNowMs]);

  const showUpdaterReminderPopup = Boolean(
    readyToRestart && readyUpdateVersion && updaterNowMs >= updaterSnoozeUntil,
  );

  const [restartModalJobs, setRestartModalJobs] = useState<RuntimeActiveJobsResponse | null>(null);

  const executeInstallAndRestart = useCallback(async () => {
    setRestartModalJobs(null);
    setRestartingUpdate(true);
    setHoveredTip(null);
    try {
      const res = await desktopApi.installAndRestartUpdater();
      if (!res.ok) {
        setRestartingUpdate(false);
        window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "general" } }));
      }
    } catch {
      setRestartingUpdate(false);
    }
  }, []);

  const handleInstallAndRestart = useCallback(async () => {
    if (restartingUpdate) return;
    setHoveredTip(null);
    const jobs = await desktopApi.fetchRuntimeActiveJobs();
    if (!jobs.safeToRestart) {
      setRestartModalJobs(jobs);
      return;
    }
    await executeInstallAndRestart();
  }, [restartingUpdate, executeInstallAndRestart]);

  useEffect(() => {
    if (!menuOpen) {
      setHoveredQuotaTip(null);
      return;
    }
    setHoveredTip(null);
    void refreshQuotas();
    void fetchP2pStatus();
  }, [menuOpen, refreshQuotas, fetchP2pStatus]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (popoverRef.current?.contains(target) || avatarBtnRef.current?.contains(target)) return;
      setPopoverPos(null);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setPopoverPos(null);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const connectedQuotaRows = useMemo<QuotaRow[]>(() => {
    const rows: QuotaRow[] = [];
    const byEngine = new Map<AiEngineId, EngineAccountStatus>();
    for (const eng of engines) {
      byEngine.set(eng.engine, eng);
    }

    const antigravityEng = byEngine.get("antigravity");
    const hasAntigravityConnected = Boolean(
      antigravityEng &&
        (antigravityEng.available ||
          antigravityEng.apiKeyConfigured ||
          hasLiveQuotaSignal(antigravityEng.quota) ||
          antigravityEng.accounts?.some((a) => a.authenticated || a.apiKeyConfigured || hasLiveQuotaSignal(a.quota))),
    );
    let hasUnifiedGeminiDefault = false;

    const orderedEngines: EngineAccountStatus[] = [];
    const seen = new Set<string>();
    for (const engId of ENGINE_DISPLAY_ORDER) {
      const found = byEngine.get(engId);
      if (found) {
        orderedEngines.push(found);
        seen.add(found.engine);
      }
    }
    for (const eng of engines) {
      if (!seen.has(eng.engine)) {
        orderedEngines.push(eng);
        seen.add(eng.engine);
      }
    }

    for (const eng of orderedEngines) {
      if (hasAntigravityConnected && eng.engine === "antigravity-acp") continue;

      const rawAccounts: EngineAccountProfile[] =
        eng.accounts && eng.accounts.length > 0
          ? eng.accounts
          : eng.available || eng.apiKeyConfigured || hasLiveQuotaSignal(eng.quota)
            ? [
                {
                  id: `default_${eng.engine}`,
                  engine: eng.engine,
                  label: eng.accountName || eng.label || eng.engine,
                  profileDir: "",
                  apiKeyConfigured: eng.apiKeyConfigured,
                  isDefault: true,
                  active: true,
                  authenticated: eng.available,
                  quota: eng.quota,
                  createdAt: 0,
                },
              ]
            : [];

      for (const acc of rawAccounts) {
        const isConnected = Boolean(
          acc.authenticated ||
            acc.apiKeyConfigured ||
            (acc.isDefault && eng.available) ||
            hasLiveQuotaSignal(acc.quota),
        );
        if (!isConnected) continue;

        // Deduplicate antigravity / antigravity-acp / gemini default accounts so Gemini only appears once
        if (isGeminiFamilyEngine(eng.engine) && acc.isDefault) {
          const isCustomApiKey = Boolean(acc.apiKeyConfigured || eng.apiKeyConfigured);
          if (!isCustomApiKey && hasUnifiedGeminiDefault) {
            continue;
          }
          if (!isCustomApiKey) {
            hasUnifiedGeminiDefault = true;
          }
        }

        rows.push(buildAccountQuotaRow(eng, acc, engines));
      }
    }

    return rows;
  }, [engines]);

  const activeDetailSelection = useMemo(() => {
    if (!detailTarget) return { engine: null, account: null };
    const matchedRow = connectedQuotaRows.find(
      (r) => r.engine.engine === detailTarget.engineId && r.account.id === detailTarget.accountId,
    );
    if (matchedRow) {
      return { engine: matchedRow.engine, account: matchedRow.account };
    }
    const eng = engines.find((e) => e.engine === detailTarget.engineId) ?? null;
    const acc = eng?.accounts?.find((a) => a.id === detailTarget.accountId) ?? null;
    return { engine: eng, account: acc };
  }, [detailTarget, connectedQuotaRows, engines]);

  const showRailTip = (el: HTMLElement, label: string, shortcut?: string) => {
    if (menuOpen) return;
    const r = el.getBoundingClientRect();
    setHoveredTip({
      label,
      shortcut,
      centerY: Math.round(r.top + r.height / 2),
    });
  };

  const closeAndRun = (fn: () => void) => {
    setPopoverPos(null);
    fn();
  };

  return (
    <nav
      aria-label="主导航"
      className="app-drag-region flex h-full w-[72px] shrink-0 flex-col items-center pb-3.5 pt-[48px] select-none"
      style={{
        background: "var(--bg-panel)",
      }}
    >
      {/* Primary navigation icons */}
      <div className="app-no-drag flex flex-col items-center gap-1.5">
        {RAIL_ITEMS.map(({ id, labelKey, fallbackLabel, shortcut, Icon }) => {
          const active = activeSection === id && !(id === "apps" && Boolean(activePinnedMiniAppId));
          const label = t(labelKey, fallbackLabel);
          const dynamicShortcut =
            id === "messages" && activeSection === "messages" && sidebarCollapsed ? "⌘\\" : shortcut;

          return (
            <button
              key={id}
              type="button"
              aria-label={label}
              aria-current={active ? "page" : undefined}
              onMouseEnter={(e) => showRailTip(e.currentTarget, label, dynamicShortcut)}
              onMouseLeave={() => setHoveredTip(null)}
              onFocus={(e) => showRailTip(e.currentTarget, label, dynamicShortcut)}
              onBlur={() => setHoveredTip(null)}
              onClick={() => {
                setHoveredTip(null);
                if (id === "messages" && activeSection === "messages") {
                  setSidebarCollapsed(false);
                }
                if (id === "apps" && activePinnedMiniAppId) {
                  closeMiniAppTab(activePinnedMiniAppId);
                }
                setActiveSection(id);
              }}
              className={cn(
                "tp-press relative flex h-[38px] w-[38px] items-center justify-center rounded-[11px] border-0 cursor-pointer outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-black/15 dark:focus-visible:ring-white/20 transition-all duration-150",
                active
                  ? "bg-[var(--ink-primary)] text-[var(--bg-canvas)] shadow-[var(--shadow-xs)]"
                  : "bg-transparent text-[var(--ink-secondary)] hover:bg-black/[0.065] hover:text-[var(--ink-primary)] dark:hover:bg-white/[0.09]",
              )}
            >
              <Icon size={18} strokeWidth={active ? 2 : 1.7} />
              {id === "messages" && waitingCount > 0 ? (
                <span
                  className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full"
                  style={{ background: active ? "var(--bg-canvas)" : "var(--ink-primary)" }}
                />
              ) : null}
              {id === "inbox" && inboxUnreadCount > 0 ? (
                <span
                  className="tp-tabular absolute top-0.5 right-0.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1"
                  style={{
                    fontSize: 9.5,
                    fontWeight: 500,
                    lineHeight: 1,
                    background: active ? "var(--bg-canvas)" : "var(--ink-primary)",
                    color: active ? "var(--ink-primary)" : "var(--bg-canvas)",
                    border: "1.5px solid var(--bg-panel)",
                  }}
                >
                  {inboxUnreadCount > 9 ? "9+" : inboxUnreadCount}
                </span>
              ) : null}
            </button>
          );
        })}

        {pinnedMiniApps.length > 0 ? (
          <>
            <div className="w-5 h-px bg-black/10 dark:bg-white/10 my-1.5" />
            <div className="flex max-h-[240px] flex-col items-center gap-1.5 overflow-y-auto">
              {pinnedMiniApps.map((app) => {
                const isPinnedActive = activeSection === "apps" && activeMiniAppId === app.id;
                const rawIcon = app.icon?.trim() ?? "";
                const isEmojiGlyph = Boolean(rawIcon) && !/^[a-z0-9-_]+$/i.test(rawIcon);
                const glyph = isEmojiGlyph ? rawIcon : deriveMiniAppMonogram(app.name);
                return (
                  <button
                    key={app.id}
                    type="button"
                    aria-label={app.name}
                    aria-current={isPinnedActive ? "page" : undefined}
                    onMouseEnter={(e) => showRailTip(e.currentTarget, app.name)}
                    onMouseLeave={() => setHoveredTip(null)}
                    onFocus={(e) => showRailTip(e.currentTarget, app.name)}
                    onBlur={() => setHoveredTip(null)}
                    onClick={() => {
                      setHoveredTip(null);
                      openMiniApp(app.id);
                    }}
                    className={cn(
                      "tp-press relative flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[11px] border-0 cursor-pointer outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-black/15 dark:focus-visible:ring-white/20 transition-all duration-150",
                      isPinnedActive
                        ? "bg-[var(--ink-primary)] text-[var(--bg-canvas)] shadow-[var(--shadow-xs)]"
                        : "bg-black/[0.04] text-[var(--ink-primary)] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.12]",
                    )}
                    style={{
                      fontSize: isEmojiGlyph ? 17 : 13.5,
                      fontWeight: 600,
                      lineHeight: 1,
                    }}
                  >
                    <span className="truncate max-w-[30px]">{glyph}</span>
                  </button>
                );
              })}
            </div>
          </>
        ) : null}
      </div>

      {/* Bottom utilities: silent update restart pill / downloading indicator + personal avatar */}
      <div className="app-no-drag mt-auto flex flex-col items-center gap-2">
        {readyToRestart && readyUpdateVersion ? (
          <button
            type="button"
            disabled={restartingUpdate}
            aria-label={`↑ v${readyUpdateVersion.replace(/^v/i, "")} 重启更新`}
            onMouseEnter={(e) =>
              showRailTip(
                e.currentTarget,
                `↑ v${readyUpdateVersion.replace(/^v/i, "")} 重启更新 · 点击立即生效`,
              )
            }
            onMouseLeave={() => setHoveredTip(null)}
            onFocus={(e) =>
              showRailTip(
                e.currentTarget,
                `↑ v${readyUpdateVersion.replace(/^v/i, "")} 重启更新 · 点击立即生效`,
              )
            }
            onBlur={() => setHoveredTip(null)}
            onClick={() => void handleInstallAndRestart()}
            className="tp-press relative flex flex-col items-center justify-center rounded-full border-0 px-2 py-1 cursor-pointer outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-black/15 dark:focus-visible:ring-white/20 transition-all duration-150 disabled:opacity-60"
            style={{
              background: "var(--ink-primary)",
              color: "var(--bg-canvas)",
              boxShadow: "var(--shadow-xs)",
              maxWidth: 62,
            }}
          >
            <span className="inline-flex items-center gap-0.5 text-[10px] font-medium leading-none whitespace-nowrap">
              {restartingUpdate ? (
                <RotateCw size={10} strokeWidth={2.2} className="animate-spin shrink-0" />
              ) : (
                <span aria-hidden="true">↑</span>
              )}
              <span>{restartingUpdate ? "重启" : "更新"}</span>
            </span>
            <span className="tp-tabular mt-0.5 max-w-[54px] truncate text-[8.5px] leading-none opacity-80">
              v{readyUpdateVersion.replace(/^v/i, "")}
            </span>
          </button>
        ) : downloadPhase === "downloading" || downloadPhase === "verifying" ? (
          <div
            role="status"
            aria-label={`正在后台下载更新 ${downloadPercent}%`}
            onMouseEnter={(e) =>
              showRailTip(
                e.currentTarget,
                downloadPhase === "verifying"
                  ? "正在校验更新包…"
                  : `正在后台下载更新 ${downloadPercent > 0 ? `${downloadPercent}%` : "…"}`,
              )
            }
            onMouseLeave={() => setHoveredTip(null)}
            className="flex h-6 items-center gap-1 rounded-full px-2 text-[10px] text-[var(--ink-tertiary)] select-none"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <span
              className="h-1.5 w-1.5 animate-pulse rounded-full"
              style={{ background: "var(--ink-primary)" }}
            />
            <span className="tp-tabular">{downloadPercent > 0 ? `${downloadPercent}%` : "…"}</span>
          </div>
        ) : null}

        <button
          ref={avatarBtnRef}
          type="button"
          aria-label="我的与设置"
          aria-expanded={menuOpen}
          onMouseEnter={(e) => showRailTip(e.currentTarget, `${snapshot.me.name || "我的"} · 额度与设置`)}
          onMouseLeave={() => setHoveredTip(null)}
          className={cn(
            "tp-press relative flex h-[38px] w-[38px] items-center justify-center rounded-[11px] border-0 bg-transparent p-0 cursor-pointer outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-black/15 dark:focus-visible:ring-white/20 transition-colors duration-150",
            menuOpen
              ? "bg-black/[0.065] dark:bg-white/[0.09]"
              : "hover:bg-black/[0.065] dark:hover:bg-white/[0.09]",
          )}
          onClick={(e) => {
            setHoveredTip(null);
            if (menuOpen) {
              setPopoverPos(null);
              return;
            }
            const r = e.currentTarget.getBoundingClientRect();
            const bottomOffset = Math.max(12, window.innerHeight - r.bottom);
            setPopoverPos({ left: Math.round(r.right + 8), bottom: Math.round(bottomOffset) });
          }}
        >
          <PersonAvatar name={snapshot.me.name || "我"} avatarUrl={snapshot.me.avatarUrl} size={30} />
          {availableUpdateVersion ? (
            <span
              title={`发现新版本 v${availableUpdateVersion}`}
              className="absolute top-0.5 right-0.5 h-2.5 w-2.5 rounded-full"
              style={{
                background: "var(--ink-primary)",
                border: "2px solid var(--bg-panel)",
              }}
            />
          ) : null}
          <span
            className="absolute right-0.5 bottom-0.5 h-2.5 w-2.5 rounded-full"
            style={{
              background: p2pOnline ? "var(--status-online)" : "var(--ink-muted)",
              border: "2px solid var(--bg-panel)",
            }}
          />
        </button>
      </div>

      {/* Instant Floating Left-Rail Tooltip */}
      {hoveredTip && !menuOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              role="tooltip"
              className="pointer-events-none fixed left-[62px] z-[9550] inline-flex -translate-y-1/2 items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap select-none"
              style={{
                top: hoveredTip.centerY,
                background: "var(--ink-primary)",
                color: "var(--bg-canvas)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <span>{hoveredTip.label}</span>
              {hoveredTip.shortcut ? (
                <span className="tp-tabular text-[10.5px] opacity-70">{hoveredTip.shortcut}</span>
              ) : null}
            </div>,
            document.body,
          )
        : null}

      {menuOpen && popoverPos && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={popoverRef}
              role="dialog"
              aria-label="个人菜单与账号实时额度"
              className="tp-popover flex w-[272px] flex-col overflow-hidden p-0 select-none"
              style={{
                position: "fixed",
                left: popoverPos.left,
                bottom: popoverPos.bottom,
                zIndex: 9500,
              }}
            >
              {/* Top: Dynamic Connected Account Quotas */}
              <div
                className="flex flex-col gap-2 px-3 pt-2.5 pb-2.5"
                style={{ background: "var(--bg-elevated)" }}
              >
                <div className="flex items-center justify-between">
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    账号额度
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshQuotas()}
                    title="刷新账号实时额度"
                    className="flex h-5 w-5 items-center justify-center rounded-md border-0 bg-transparent hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    <RefreshCw size={11} className={loadingQuota ? "animate-spin" : ""} />
                  </button>
                </div>

                <div className="flex max-h-[300px] flex-col gap-1.5 overflow-y-auto">
                  {connectedQuotaRows.length === 0 ? (
                    <div
                      className="flex items-center justify-between gap-2 rounded-[7px] px-1 py-1"
                      style={{ fontSize: 11.5 }}
                    >
                      <span style={{ color: "var(--ink-muted)" }}>暂未连接模型账号</span>
                      <button
                        type="button"
                        onClick={() =>
                          closeAndRun(() =>
                            window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } })),
                          )
                        }
                        className="shrink-0 border-0 bg-transparent p-0 cursor-pointer hover:underline outline-none focus:outline-none"
                        style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}
                      >
                        前往设置连接
                      </button>
                    </div>
                  ) : (
                    connectedQuotaRows.map((row) => (
                      <button
                        key={row.id}
                        type="button"
                        onMouseEnter={(e) => {
                          if (row.resetLines.length === 0) {
                            setHoveredQuotaTip(null);
                            return;
                          }
                          const r = e.currentTarget.getBoundingClientRect();
                          setHoveredQuotaTip({
                            lines: row.resetLines,
                            left: Math.round(r.right + 12),
                            centerY: Math.round(r.top + r.height / 2),
                          });
                        }}
                        onMouseLeave={() => setHoveredQuotaTip(null)}
                        onClick={() => {
                          setHoveredQuotaTip(null);
                          setPopoverPos(null);
                          setDetailTarget({ engineId: row.engine.engine, accountId: row.account.id });
                        }}
                        className="flex w-full flex-col gap-1 rounded-[7px] border-0 bg-transparent px-1.5 py-1 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                      >
                        {/* Row Line 1: Dot + Family Icon + Account Name + Engine Tag | Compact Tabular Quota */}
                        <div className="flex w-full items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{
                                background: !row.available
                                  ? "var(--edge-strong)"
                                  : row.isLow
                                    ? "var(--status-warning)"
                                    : "var(--status-online)",
                              }}
                            />
                            <BrandLogo slug={row.logoSlug} name={row.engineTag} iconSize={13} bare />
                            <span
                              className="truncate"
                              style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-primary)" }}
                            >
                              {row.accountName}
                            </span>
                            {row.accountName.toLowerCase() !== row.engineTag.toLowerCase() ? (
                              <span
                                className="shrink-0 rounded px-1 py-0.2"
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 500,
                                  background: "var(--bg-subtle)",
                                  color: "var(--ink-muted)",
                                }}
                              >
                                {row.engineTag}
                              </span>
                            ) : null}
                          </div>

                          {row.summaryText ? (
                            <span
                              title={row.summaryText}
                              className="tp-tabular max-w-[168px] shrink-0 truncate whitespace-nowrap"
                              style={{
                                fontSize: 10.5,
                                color: !row.available
                                  ? "var(--ink-muted)"
                                  : row.isLow
                                    ? "var(--status-warning)"
                                    : "var(--ink-tertiary)",
                                fontWeight: row.isLow ? 500 : 400,
                              }}
                            >
                              {row.summaryText}
                            </span>
                          ) : null}
                        </div>

                        {/* Row Line 2: Ultra-slim 2.5px micro-bar(s) — 2 bars when both 5h & 7d exist, 1 full-width bar otherwise */}
                        {row.bars.length > 0 ? (
                          <div className={cn("grid w-full gap-1.5", row.bars.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
                            {row.bars.map((bar, idx) => (
                              <div
                                key={idx}
                                className="h-[2.5px] w-full overflow-hidden rounded-full"
                                style={{ background: "var(--bg-subtle)" }}
                              >
                                <div
                                  className="h-full rounded-full transition-all duration-300"
                                  style={{
                                    width: `${bar.pct}%`,
                                    background:
                                      bar.pct < 20
                                        ? "var(--status-warning)"
                                        : bar.secondary
                                          ? "var(--ink-secondary)"
                                          : "var(--ink-primary)",
                                  }}
                                />
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </button>
                    ))
                  )}
                </div>
              </div>

              {/* Divider */}
              <div style={{ height: 0.5, background: "var(--edge-hairline)" }} />

              {/* Menu Actions */}
              <div className="flex flex-col p-1.5" style={{ background: "var(--bg-elevated)" }}>
                {readyToRestart ? (
                  <button
                    type="button"
                    disabled={restartingUpdate}
                    onClick={() => closeAndRun(() => void handleInstallAndRestart())}
                    className="tp-row mb-0.5 flex items-center justify-between gap-2 rounded-[8px] border-0 px-2.5 py-1.5 text-left cursor-pointer outline-none focus:outline-none disabled:opacity-60"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 500,
                      background: "var(--ink-primary)",
                      color: "var(--bg-canvas)",
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <RotateCw size={13.5} strokeWidth={2} className={restartingUpdate ? "animate-spin" : ""} />
                      <span className="tp-tabular">
                        {readyUpdateVersion ? `重启更新至 v${readyUpdateVersion}` : "重启以应用更新"}
                      </span>
                    </span>
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: "var(--status-online)" }}
                    />
                  </button>
                ) : availableUpdateVersion ? (
                  <button
                    type="button"
                    onClick={() =>
                      closeAndRun(() =>
                        window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "general" } })),
                      )
                    }
                    className="tp-row mb-0.5 flex items-center justify-between gap-2 rounded-[8px] border-0 px-2.5 py-1.5 text-left cursor-pointer outline-none focus:outline-none"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 500,
                      background: "var(--bg-subtle)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <ArrowUpCircle size={14} strokeWidth={1.8} />
                      <span className="tp-tabular">发现新版本 v{availableUpdateVersion}</span>
                    </span>
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: "var(--ink-primary)" }}
                    />
                  </button>
                ) : null}

                <button
                  type="button"
                  onClick={() =>
                    closeAndRun(() =>
                      window.dispatchEvent(new CustomEvent("3pace:open-profile", { detail: { mode: "me" } })),
                    )
                  }
                  className="tp-row flex items-center gap-2.5 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                  style={{ fontSize: 13, color: "var(--ink-primary)" }}
                >
                  <User size={14} strokeWidth={1.65} style={{ color: "var(--ink-tertiary)" }} />
                  <span>我的主页 / 名片</span>
                </button>

                <button
                  type="button"
                  onClick={() => closeAndRun(() => setSettingsOpen(true))}
                  className="tp-row flex items-center gap-2.5 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                  style={{ fontSize: 13, color: "var(--ink-primary)" }}
                >
                  <Settings size={14} strokeWidth={1.65} style={{ color: "var(--ink-tertiary)" }} />
                  <span>设置</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    closeAndRun(() =>
                      window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "connect" } })),
                    )
                  }
                  className="tp-row flex items-center gap-2.5 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                  style={{ fontSize: 13, color: "var(--ink-primary)" }}
                >
                  <Smartphone size={14} strokeWidth={1.65} style={{ color: "var(--ink-tertiary)" }} />
                  <span>连接手机 App</span>
                </button>

                <button
                  type="button"
                  onClick={() => closeAndRun(toggleTheme)}
                  className="tp-row flex items-center gap-2.5 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                  style={{ fontSize: 13, color: "var(--ink-primary)" }}
                >
                  {theme === "light" ? (
                    <Moon size={14} strokeWidth={1.65} style={{ color: "var(--ink-tertiary)" }} />
                  ) : (
                    <Sun size={14} strokeWidth={1.65} style={{ color: "var(--ink-tertiary)" }} />
                  )}
                  <span>{theme === "light" ? "深色模式" : "浅色模式"}</span>
                </button>

                <div className="my-1" style={{ height: 0.5, background: "var(--edge-hairline)" }} />

                <button
                  type="button"
                  onClick={async () => {
                    let card = p2pStatus?.shareCard || "";
                    if (!card) {
                      const fresh = await fetchP2pStatus();
                      card = fresh?.shareCard || fresh?.nodeId || "";
                    }
                    const toCopy = card || snapshot.me.irohNodeId;
                    if (toCopy) {
                      void navigator.clipboard.writeText(toCopy);
                      setCopiedNode(true);
                      window.setTimeout(() => {
                        setCopiedNode(false);
                        setPopoverPos(null);
                      }, 700);
                    } else {
                      setPopoverPos(null);
                    }
                  }}
                  className="tp-row flex items-center justify-between gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                  style={{ fontSize: 13, color: p2pOnline ? "var(--ink-primary)" : "var(--ink-tertiary)" }}
                >
                  <span className="flex items-center gap-2.5">
                    {copiedNode ? (
                      <Check size={14} strokeWidth={1.8} style={{ color: "var(--status-online)" }} />
                    ) : (
                      <Copy size={14} strokeWidth={1.65} style={{ color: "var(--ink-tertiary)" }} />
                    )}
                    <span>{copiedNode ? "已复制节点名片" : p2pOnline ? "复制节点名片" : "复制节点名片（离线）"}</span>
                  </span>
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* Minimal Custom Hover Tooltip for Account Quota Reset Times */}
      {menuOpen && hoveredQuotaTip && hoveredQuotaTip.lines.length > 0 && typeof document !== "undefined"
        ? createPortal(
            <div
              role="tooltip"
              className="pointer-events-none fixed z-[9560] flex -translate-y-1/2 flex-col gap-0.5 rounded-[9px] px-2.5 py-1.5 select-none"
              style={{
                left: hoveredQuotaTip.left,
                top: hoveredQuotaTip.centerY,
                background: "var(--ink-primary)",
                color: "var(--bg-canvas)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              {hoveredQuotaTip.lines.map((line, i) => (
                <span
                  key={i}
                  className="tp-tabular whitespace-nowrap"
                  style={{ fontSize: 11.5, fontWeight: 400, lineHeight: 1.45 }}
                >
                  {line}
                </span>
              ))}
            </div>,
            document.body,
          )
        : null}

      <AccountDetailModal
        open={Boolean(detailTarget && activeDetailSelection.engine && activeDetailSelection.account)}
        engine={activeDetailSelection.engine}
        account={activeDetailSelection.account}
        allEngines={engines}
        onClose={() => setDetailTarget(null)}
        onUpdated={refreshQuotas}
      />

      {/* Non-Blocking Timed Floating Auto-Updater Reminder Popup */}
      {showUpdaterReminderPopup && readyUpdateVersion && typeof document !== "undefined"
        ? createPortal(
            <div
              role="status"
              aria-live="polite"
              className="app-no-drag fixed right-5 bottom-5 z-[9990] flex w-[320px] flex-col gap-3 rounded-[14px] p-4"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <div className="flex items-start gap-2.5">
                <div
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-primary)",
                  }}
                >
                  <ArrowUpCircle size={16} strokeWidth={1.7} />
                </div>
                <div className="min-w-0 flex-1">
                  <div
                    className="tp-tabular"
                    style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)", lineHeight: 1.35 }}
                  >
                    新版本 v{readyUpdateVersion.replace(/^v/i, "")} 已在后台下载就绪
                  </div>
                  <div
                    className="mt-1"
                    style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)", lineHeight: 1.45 }}
                  >
                    重启应用即可完成更新，当前会话与数据会自动保留。
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={restartingUpdate}
                  onClick={handleSnoozeUpdater}
                  className="tp-btn tp-btn-ghost tp-btn-xs"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  稍后提醒
                </button>
                <button
                  type="button"
                  disabled={restartingUpdate}
                  onClick={() => void handleInstallAndRestart()}
                  className="tp-btn tp-btn-primary tp-btn-xs"
                >
                  <RotateCw size={11.5} className={restartingUpdate ? "animate-spin" : ""} />
                  <span>{restartingUpdate ? "正在重启…" : "立即重启更新"}</span>
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}

      <RestartProtectionModal
        open={Boolean(restartModalJobs)}
        activeJobs={restartModalJobs}
        onClose={() => setRestartModalJobs(null)}
        onProceedRestart={executeInstallAndRestart}
      />
    </nav>
  );
}
