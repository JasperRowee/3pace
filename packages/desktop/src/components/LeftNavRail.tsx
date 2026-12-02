import type { AiEngineId, AppBootstrapSnapshot, EngineAccountStatus, EngineQuotaReading, ModelFamily } from "@3pace/shared";
import { PersonAvatar, cn } from "@3pace/ui";
import {
  ArrowUpCircle,
  Check,
  Clock,
  Copy,
  FileText,
  FlaskConical,
  LayoutGrid,
  Mail,
  MessageSquare,
  Moon,
  Puzzle,
  RefreshCw,
  Settings,
  Smartphone,
  Sun,
  User,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi, type InboxItemClient } from "../lib/api.ts";
import { useAppState, type NavSection } from "../state/AppStateContext.tsx";
import { ModelFamilyIcon } from "../views/messages/ComposerControls.tsx";

const RAIL_ITEMS: Array<{
  id: NavSection;
  label: string;
  shortcut?: string;
  Icon: typeof MessageSquare;
}> = [
  { id: "messages", label: "消息", Icon: MessageSquare },
  { id: "inbox", label: "收件箱", Icon: Mail },
  { id: "docs", label: "文档与代码", Icon: FileText },
  { id: "apps", label: "小程序", Icon: LayoutGrid },
  { id: "routines", label: "定时任务", Icon: Clock },
  { id: "contacts", label: "通讯录", Icon: Users },
  { id: "modellab", label: "模型实验室", Icon: FlaskConical },
  { id: "studio", label: "连接应用与技能", Icon: Puzzle },
];

interface UnifiedQuotaProviderSpec {
  id: "claude" | "codex" | "antigravity";
  label: string;
  sublabel?: string;
  family: ModelFamily;
  matchEngines: ReadonlyArray<AiEngineId>;
}

const UNIFIED_QUOTA_PROVIDERS: ReadonlyArray<UnifiedQuotaProviderSpec> = [
  {
    id: "claude",
    label: "Claude",
    family: "claude",
    matchEngines: ["claude"],
  },
  {
    id: "codex",
    label: "Codex",
    family: "gpt",
    matchEngines: ["codex", "openai"],
  },
  {
    id: "antigravity",
    label: "Antigravity",
    sublabel: "Gemini",
    family: "gemini",
    matchEngines: ["antigravity", "antigravity-acp", "gemini"],
  },
];

function clampPct(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function extractEffectiveQuota(eng: EngineAccountStatus): EngineQuotaReading | undefined {
  if (eng.activeAccountId && eng.accounts?.length) {
    const acc = eng.accounts.find((a) => a.id === eng.activeAccountId);
    if (acc?.quota) return acc.quota;
  }
  return eng.quota;
}

function hasLiveQuotaWindow(q: EngineQuotaReading | undefined): boolean {
  if (!q) return false;
  return Boolean(q.fiveHourAvailable || q.sevenDayAvailable || (q.modelQuotas && q.modelQuotas.length > 0));
}

function isEngineConnected(eng: EngineAccountStatus): boolean {
  if (eng.available || eng.apiKeyConfigured) return true;
  if (hasLiveQuotaWindow(extractEffectiveQuota(eng))) return true;
  return Boolean(
    eng.accounts?.some((a) => a.authenticated || a.apiKeyConfigured || hasLiveQuotaWindow(a.quota)),
  );
}

function inferModelFamily(eng: EngineAccountStatus): ModelFamily {
  const key = `${eng.engine} ${eng.label}`.toLowerCase();
  if (key.includes("claude") || key.includes("anthropic")) return "claude";
  if (key.includes("gemini") || key.includes("antigravity")) return "gemini";
  return "gpt";
}

interface QuotaRow {
  id: string;
  label: string;
  sublabel?: string;
  family: ModelFamily;
  available: boolean;
  hasRealBars: boolean;
  summaryText: string;
  leftBarPct: number | null;
  rightBarPct: number | null;
  isLow: boolean;
  tooltip: string;
}

function buildQuotaRow(
  id: string,
  label: string,
  family: ModelFamily,
  matched: EngineAccountStatus[],
  sublabel?: string,
): QuotaRow {
  const available = matched.some((e) => e.available);

  const candidatesWithQuota = matched.map((eng) => ({
    eng,
    quota: extractEffectiveQuota(eng),
  }));

  const chosen =
    candidatesWithQuota.find((c) => c.eng.available && hasLiveQuotaWindow(c.quota)) ??
    candidatesWithQuota.find((c) => hasLiveQuotaWindow(c.quota)) ??
    candidatesWithQuota.find((c) => c.eng.available && c.quota) ??
    candidatesWithQuota[0];

  const q = chosen?.quota;
  const fiveHourLeft = q?.fiveHourAvailable
    ? clampPct(q.fiveHourLeftPct ?? 100 - q.fiveHourUsedPct)
    : null;
  const sevenDayLeft = q?.sevenDayAvailable
    ? clampPct(q.sevenDayLeftPct ?? 100 - q.weeklyUsedPct)
    : null;

  const modelQuotas = q?.modelQuotas ?? [];
  const modelAvgLeft =
    modelQuotas.length > 0
      ? clampPct(modelQuotas.reduce((sum, item) => sum + item.leftPct, 0) / modelQuotas.length)
      : null;

  const tokensToday = candidatesWithQuota.reduce(
    (maxTok, c) => Math.max(maxTok, c.quota?.tokensToday ?? 0),
    0,
  );

  const hasRealBars = fiveHourLeft !== null || sevenDayLeft !== null || modelAvgLeft !== null;

  let summaryText: string;
  if (!available && !hasRealBars) {
    summaryText = "已配置";
  } else if (fiveHourLeft !== null && sevenDayLeft !== null) {
    summaryText = `5h ${fiveHourLeft}% · 7天 ${sevenDayLeft}%`;
  } else if (fiveHourLeft !== null) {
    summaryText = `5h ${fiveHourLeft}%`;
  } else if (sevenDayLeft !== null) {
    summaryText = `7天 ${sevenDayLeft}%`;
  } else if (modelAvgLeft !== null) {
    summaryText = `余 ${modelAvgLeft}%`;
  } else if (tokensToday > 0) {
    summaryText =
      tokensToday >= 1000
        ? `今日 ${(tokensToday / 1000).toFixed(1)}k tok`
        : `今日 ${tokensToday} tok`;
  } else {
    summaryText = "已就绪";
  }

  const leftBarPct =
    fiveHourLeft !== null
      ? fiveHourLeft
      : sevenDayLeft === null && modelQuotas.length > 0
        ? clampPct(modelQuotas[0]!.leftPct)
        : null;

  const rightBarPct =
    sevenDayLeft !== null
      ? sevenDayLeft
      : fiveHourLeft === null && modelQuotas.length > 0
        ? modelQuotas.length > 1
          ? clampPct(modelQuotas[1]!.leftPct)
          : modelAvgLeft
        : null;

  const isLow =
    (fiveHourLeft !== null && fiveHourLeft < 20) ||
    (sevenDayLeft !== null && sevenDayLeft < 20) ||
    (modelAvgLeft !== null && modelAvgLeft < 20) ||
    q?.status === "warning" ||
    q?.status === "rerouted";

  const tooltip = formatResetTooltip(
    sublabel ? `${label} (${sublabel})` : label,
    available,
    q,
  );

  return {
    id,
    label,
    sublabel,
    family,
    available,
    hasRealBars,
    summaryText,
    leftBarPct,
    rightBarPct,
    isLow,
    tooltip,
  };
}

function formatResetTooltip(
  label: string,
  available: boolean,
  q: EngineQuotaReading | undefined,
): string {
  if (!available && !hasLiveQuotaWindow(q)) {
    return `${label}：本机尚未连接或未登录`;
  }
  const parts: string[] = [label];
  if (q?.planLabel) parts.push(`套餐: ${q.planLabel}`);
  if (q?.fiveHourAvailable) {
    const left = clampPct(q.fiveHourLeftPct ?? 100 - q.fiveHourUsedPct);
    parts.push(`5h 剩余 ${left}%${q.fiveHourResetsAt ? ` (重置 ${q.fiveHourResetsAt})` : ""}`);
  }
  if (q?.sevenDayAvailable) {
    const left = clampPct(q.sevenDayLeftPct ?? 100 - q.weeklyUsedPct);
    parts.push(`7天 剩余 ${left}%${q.sevenDayResetsAt ? ` (重置 ${q.sevenDayResetsAt})` : ""}`);
  }
  if (q?.modelQuotas && q.modelQuotas.length > 0) {
    const mqText = q.modelQuotas
      .slice(0, 3)
      .map((m) => `${m.name} 余 ${clampPct(m.leftPct)}%${m.resetsAt ? ` (${m.resetsAt})` : ""}`)
      .join(" / ");
    parts.push(mqText);
  }
  if (q?.resetLabel && !q.fiveHourResetsAt && !q.sevenDayResetsAt) {
    parts.push(q.resetLabel);
  }
  if (parts.length === 1) {
    parts.push("本机引擎已就绪");
  }
  return parts.join(" · ");
}

interface HoveredRailTooltip {
  label: string;
  shortcut?: string;
  centerY: number;
}

/** Permanent 72px leftmost navigation rail (centers macOS traffic lights cleanly inside the rail). */
export function LeftNavRail() {
  const {
    snapshot,
    serverConnected,
    theme,
    toggleTheme,
    activeSection,
    setActiveSection,
    sidebarCollapsed,
    setSidebarCollapsed,
    setSettingsOpen,
  } = useAppState();

  const [popoverPos, setPopoverPos] = useState<{ left: number; bottom: number } | null>(null);
  const [hoveredTip, setHoveredTip] = useState<HoveredRailTooltip | null>(null);
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [loadingQuota, setLoadingQuota] = useState(false);
  const [copiedNode, setCopiedNode] = useState(false);
  const [availableUpdateVersion, setAvailableUpdateVersion] = useState<string | null>(null);
  const [p2pStatus, setP2pStatus] = useState<{ online?: boolean; nodeId?: string; shareCard?: string } | null>(null);

  const avatarBtnRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const p2pOnline = (snapshot.me.p2pOnline || Boolean(p2pStatus?.online)) && serverConnected;
  const waitingCount = snapshot.needsYou.length;
  const inboxUnreadCount = useMemo(() => {
    const inbox = (snapshot as AppBootstrapSnapshot & { inbox?: InboxItemClient[] }).inbox ?? [];
    return inbox.filter((item) => !item.read || item.status === "pending").length;
  }, [snapshot]);
  const menuOpen = Boolean(popoverPos);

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
  }, [refreshQuotas]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void desktopApi
        .checkUpdater()
        .then((res) => {
          if (!cancelled && res.ok && res.updateAvailable && res.latestRelease?.version) {
            setAvailableUpdateVersion(res.latestRelease.version);
          }
        })
        .catch(() => {
          // silent background check
        });
    }, 3000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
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
    const coveredEngines = new Set<string>();

    for (const spec of UNIFIED_QUOTA_PROVIDERS) {
      for (const engId of spec.matchEngines) {
        coveredEngines.add(engId);
      }

      const connectedMatched = spec.matchEngines
        .map((engId) => engines.find((e) => e.engine === engId))
        .filter((e): e is EngineAccountStatus => Boolean(e && isEngineConnected(e)));

      if (connectedMatched.length === 0) continue;

      const label =
        spec.id === "codex" && connectedMatched.every((e) => e.engine === "openai")
          ? connectedMatched[0]?.label || "OpenAI"
          : spec.label;

      rows.push(buildQuotaRow(spec.id, label, spec.family, connectedMatched, spec.sublabel));
    }

    for (const eng of engines) {
      if (coveredEngines.has(eng.engine) || !isEngineConnected(eng)) continue;
      rows.push(buildQuotaRow(eng.engine, eng.label || eng.engine, inferModelFamily(eng), [eng]));
    }

    return rows;
  }, [engines]);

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
        borderRight: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Primary navigation icons */}
      <div className="app-no-drag flex flex-col items-center gap-1.5">
        {RAIL_ITEMS.map(({ id, label, shortcut, Icon }) => {
          const active = activeSection === id;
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
                    fontWeight: 650,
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
      </div>

      {/* Bottom utilities: personal avatar */}
      <div className="app-no-drag mt-auto flex flex-col items-center gap-2.5">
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
              aria-label="个人菜单与引擎实时额度"
              className="tp-popover flex w-[252px] flex-col overflow-hidden p-0 select-none"
              style={{
                position: "fixed",
                left: popoverPos.left,
                bottom: popoverPos.bottom,
                zIndex: 9500,
              }}
            >
              {/* Top: Dynamic Connected Local Engine Quotas */}
              <div
                className="flex flex-col gap-2 px-3 pt-2.5 pb-2.5"
                style={{ background: "var(--bg-elevated)" }}
              >
                <div className="flex items-center justify-between">
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
                    本机引擎额度
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshQuotas()}
                    title="刷新引擎实时额度"
                    className="flex h-5 w-5 items-center justify-center rounded-md border-0 bg-transparent hover:bg-[var(--bg-hover)] cursor-pointer outline-none focus:outline-none"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    <RefreshCw size={11} className={loadingQuota ? "animate-spin" : ""} />
                  </button>
                </div>

                <div className="flex flex-col gap-1.5">
                  {connectedQuotaRows.length === 0 ? (
                    <div
                      className="flex items-center justify-between gap-2 rounded-[7px] px-1 py-1"
                      style={{ fontSize: 11.5 }}
                    >
                      <span style={{ color: "var(--ink-muted)" }}>暂未连接模型引擎</span>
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
                      <div
                        key={row.id}
                        title={row.tooltip}
                        className="flex flex-col gap-1 rounded-[7px] px-1 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        {/* Row Line 1: Dot + Family Icon + Provider Name | Compact Tabular Quota */}
                        <div className="flex items-center justify-between gap-1.5">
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
                            <ModelFamilyIcon family={row.family} size={11.5} />
                            <span
                              className="truncate"
                              style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-primary)" }}
                            >
                              {row.label}
                            </span>
                            {row.sublabel ? (
                              <span
                                className="shrink-0 text-[10px]"
                                style={{ color: "var(--ink-muted)" }}
                              >
                                {row.sublabel}
                              </span>
                            ) : null}
                          </div>

                          <span
                            className="tp-tabular shrink-0 whitespace-nowrap"
                            style={{
                              fontSize: 10.5,
                              color: !row.available
                                ? "var(--ink-muted)"
                                : row.isLow
                                  ? "var(--status-warning)"
                                  : "var(--ink-tertiary)",
                              fontWeight: row.isLow ? 550 : 440,
                            }}
                          >
                            {row.summaryText}
                          </span>
                        </div>

                        {/* Row Line 2: Ultra-slim 2.5px dual micro-bars ONLY when real window/model quotas exist */}
                        {row.hasRealBars ? (
                          <div className="grid grid-cols-2 gap-1.5">
                            <div
                              className="h-[2.5px] w-full overflow-hidden rounded-full"
                              style={{ background: "var(--bg-subtle)" }}
                            >
                              {row.leftBarPct !== null ? (
                                <div
                                  className="h-full rounded-full transition-all duration-300"
                                  style={{
                                    width: `${row.leftBarPct}%`,
                                    background:
                                      row.leftBarPct < 20
                                        ? "var(--status-warning)"
                                        : "var(--ink-primary)",
                                  }}
                                />
                              ) : null}
                            </div>

                            <div
                              className="h-[2.5px] w-full overflow-hidden rounded-full"
                              style={{ background: "var(--bg-subtle)" }}
                            >
                              {row.rightBarPct !== null ? (
                                <div
                                  className="h-full rounded-full transition-all duration-300"
                                  style={{
                                    width: `${row.rightBarPct}%`,
                                    background:
                                      row.rightBarPct < 20
                                        ? "var(--status-warning)"
                                        : "var(--ink-secondary)",
                                  }}
                                />
                              ) : null}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Divider */}
              <div style={{ height: 0.5, background: "var(--edge-hairline)" }} />

              {/* Menu Actions */}
              <div className="flex flex-col p-1.5" style={{ background: "var(--bg-elevated)" }}>
                {availableUpdateVersion ? (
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
                      fontWeight: 560,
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
    </nav>
  );
}
