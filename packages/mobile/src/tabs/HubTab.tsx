import React, { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  FileAccessGrant,
  MiniAppItem,
  NeedsYouItem,
} from "@3pace/shared";
import { Switch } from "@3pace/ui";
import {
  BarChart2,
  Blocks,
  Bot as BotIcon,
  Check,
  ChevronRight,
  Clock,
  Code2,
  Download,
  ExternalLink,
  GitBranch,
  Globe,
  Layers,
  Loader2,
  MessageSquare,
  Pin,
  Play,
  Plug,
  RefreshCw,
  Search,
  Share2,
  Shield,
  Sparkles,
  Store,
  Terminal,
  X,
  Zap,
} from "lucide-react";
import {
  getAuthHeaders,
  type MobileApiClient,
  type MobileStoreCatalogItem,
} from "../api.ts";
import { useMobileI18n } from "../lib/i18n.tsx";
import { MobileRootHeader, type CapsuleOption, type ConnectionState } from "../MobileHeader.tsx";
import { MobileShareSheet } from "../screens/MobileShareSheet.tsx";
import { NeedsYouSheet } from "../screens/NeedsYouSheet.tsx";

export interface HubTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  connectionState?: ConnectionState;
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  miniAppSignedInOverrides: Record<string, boolean>;
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  onToggleRoutineLocal: (routineId: string, enabled: boolean) => void;
  onMarkRoutineRanLocal: (routineId: string) => void;
  onToggleMiniAppSignedInLocal: (appId: string, signedIn: boolean) => void;
  onResolveCardLocal: (
    cardId: string,
    status: Exclude<ActionCardPayload["status"], "pending">,
  ) => void;
  onOpenMiniApp: (appId: string) => void;
  onOpenThread?: (threadId: string) => void;
  onOpenMe?: () => void;
}

const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 12px))";

const STORE_CATEGORIES = [
  "全部",
  "个人生活",
  "学习知识",
  "职场办公",
  "内容创作",
  "商业协作",
  "开发极客",
] as const;

const FEATURED_STORE_SLUGS = [
  "smart-support-desk",
  "clip-organizer",
  "expense-tracker",
  "idea-inbox",
] as const;

function normalizeStoreCategory(raw?: string): string {
  const key = (raw || "").trim().toLowerCase();
  if (!key) return "个人生活";
  if (key === "life" || key === "health" || key === "finance" || key === "个人生活") return "个人生活";
  if (key === "learning" || key === "learn" || key === "study" || key === "学习知识") return "学习知识";
  if (key === "work" || key === "office" || key === "productivity" || key === "职场办公") return "职场办公";
  if (key === "creative" || key === "content" || key === "creation" || key === "内容创作") return "内容创作";
  if (key === "business" || key === "team" || key === "collab" || key === "商业协作") return "商业协作";
  if (key === "dev" || key === "developer" || key === "geek" || key === "code" || key === "开发极客") return "开发极客";
  return raw!.trim();
}

function renderMiniAppIcon(app: MiniAppItem) {
  if (app.cachedIconDataUrl) {
    return (
      <img
        src={app.cachedIconDataUrl}
        alt={app.name}
        style={{
          width: 30,
          height: 30,
          borderRadius: 8,
          objectFit: "cover",
          flexShrink: 0,
        }}
      />
    );
  }
  const preset = app.iconPreset;
  const iconNode =
    preset === "globe" ? (
      <Globe size={15} strokeWidth={1.75} />
    ) : preset === "terminal" ? (
      <Terminal size={15} strokeWidth={1.75} />
    ) : preset === "code" ? (
      <Code2 size={15} strokeWidth={1.75} />
    ) : preset === "bot" ? (
      <BotIcon size={15} strokeWidth={1.75} />
    ) : preset === "chart" ? (
      <BarChart2 size={15} strokeWidth={1.75} />
    ) : preset === "shield" ? (
      <Shield size={15} strokeWidth={1.75} />
    ) : preset === "zap" ? (
      <Zap size={15} strokeWidth={1.75} />
    ) : preset === "layers" ? (
      <Layers size={15} strokeWidth={1.75} />
    ) : null;

  const initial = app.name.trim().slice(0, 1).toUpperCase() || "A";

  return (
    <span
      style={{
        width: 30,
        height: 30,
        borderRadius: 8,
        border: "1px solid var(--m-border)",
        background: "var(--m-canvas)",
        color: "var(--m-ink)",
        fontSize: 12.5,
        fontWeight: 700,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      {iconNode ?? initial}
    </span>
  );
}

function renderCatalogBadge(item: MobileStoreCatalogItem, size = 36) {
  const accent = item.accent && /^#[0-9a-f]{3,8}$/i.test(item.accent) ? item.accent : undefined;
  const initial = item.name.trim().slice(0, 1).toUpperCase() || "A";
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: size >= 36 ? 11 : 9,
        border: "0.5px solid var(--m-border)",
        background: accent
          ? `color-mix(in srgb, ${accent} 14%, var(--m-canvas))`
          : "var(--m-canvas)",
        color: accent ?? "var(--m-ink)",
        fontSize: size >= 36 ? 15 : 13.5,
        fontWeight: 700,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      {item.icon && item.icon.length <= 2 ? item.icon : initial}
    </span>
  );
}

export function HubTab({
  snapshot,
  api,
  connectionState,
  routineEnabledOverrides,
  miniAppSignedInOverrides,
  cardStatusOverrides,
  onToggleRoutineLocal,
  onMarkRoutineRanLocal,
  onResolveCardLocal,
  onOpenMiniApp,
  onOpenThread,
  onOpenMe,
}: HubTabProps) {
  const { t } = useMobileI18n();
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);
  const [needsYouOpen, setNeedsYouOpen] = useState(false);
  const [routinesSheetOpen, setRoutinesSheetOpen] = useState(false);
  const [pluginsSheetOpen, setPluginsSheetOpen] = useState(false);
  const [pluginsTab, setPluginsTab] = useState<"skills" | "presets" | "mcp">("skills");
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [sharingSkillId, setSharingSkillId] = useState<string | null>(null);
  const [deletedSkillIds, setDeletedSkillIds] = useState<Record<string, boolean>>({});
  const [activePresetOverride, setActivePresetOverride] = useState<string | null>(null);
  const [installedSkillOverrides, setInstalledSkillOverrides] = useState<Record<string, boolean>>({});
  const [installingSkillId, setInstallingSkillId] = useState<string | null>(null);
  const [mcpEnabledOverrides, setMcpEnabledOverrides] = useState<Record<string, boolean>>({});
  const [pinnedAppOverrides, setPinnedAppOverrides] = useState<Record<string, boolean>>({});
  const [pinningAppId, setPinningAppId] = useState<string | null>(null);

  // Embedded Store Catalog state
  const [catalogItems, setCatalogItems] = useState<MobileStoreCatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [storeQuery, setStoreQuery] = useState("");
  const [storeCategory, setStoreCategory] = useState<string>("全部");
  const [installingSlug, setInstallingSlug] = useState<string | null>(null);
  const [localInstalledMap, setLocalInstalledMap] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<string | null>(null);

  const [shareTarget, setShareTarget] = useState<{
    id: string;
    title: string;
    visibility: "private" | "shared";
    grants: FileAccessGrant[];
    ownerName?: string | null;
    sharedByName?: string | null;
    isOwner?: boolean;
  } | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2200);
  }, []);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const res = await api.fetchStoreCatalog();
      if (res.ok) {
        setCatalogItems(res.items);
      } else {
        setCatalogError(res.error || "加载小程序商城失败");
      }
    } catch {
      setCatalogError("无法连接电脑宿主机");
    } finally {
      setCatalogLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const projectMap = useMemo(
    () => new Map(snapshot.projects.map((p) => [p.id, p.name])),
    [snapshot.projects],
  );

  const capsuleOptions = useMemo<CapsuleOption[]>(
    () => [
      { value: "all", label: "全部项目" },
      ...snapshot.projects.map((p) => ({ value: p.id, label: p.name })),
    ],
    [snapshot.projects],
  );
  const activeProjectLabel =
    projectFilter === "all" ? "全部项目" : (projectMap.get(projectFilter) ?? "全部项目");

  const activeNeedsYou = useMemo(
    () =>
      snapshot.needsYou.filter(
        (item) =>
          !item.actionCardId || (cardStatusOverrides[item.actionCardId] ?? "pending") === "pending",
      ),
    [snapshot.needsYou, cardStatusOverrides],
  );

  const scopedMiniApps = useMemo(() => {
    if (projectFilter === "all") return snapshot.miniApps;
    return snapshot.miniApps.filter((a) => !a.projectId || a.projectId === projectFilter);
  }, [snapshot.miniApps, projectFilter]);

  const isAppPinned = useCallback(
    (app: MiniAppItem) =>
      app.id in pinnedAppOverrides ? Boolean(pinnedAppOverrides[app.id]) : Boolean(app.pinnedToNav),
    [pinnedAppOverrides],
  );

  const pinnedMiniApps = useMemo(
    () => scopedMiniApps.filter((a) => isAppPinned(a)),
    [scopedMiniApps, isAppPinned],
  );

  const installedLookup = useMemo(() => {
    const byId = new Map<string, MiniAppItem>();
    const bySlug = new Map<string, MiniAppItem>();
    const byName = new Map<string, MiniAppItem>();
    for (const app of snapshot.miniApps) {
      byId.set(app.id, app);
      if (app.storeSlug) bySlug.set(app.storeSlug.trim().toLowerCase(), app);
      const cleanName = app.name.trim().toLowerCase();
      if (cleanName) byName.set(cleanName, app);
    }
    return { byId, bySlug, byName };
  }, [snapshot.miniApps]);

  const resolveInstalledAppId = useCallback(
    (item: MobileStoreCatalogItem): string | null => {
      if (localInstalledMap[item.slug]) return localInstalledMap[item.slug]!;
      if (item.installedAppId && installedLookup.byId.has(item.installedAppId)) {
        return item.installedAppId;
      }
      const matchedBySlug = installedLookup.bySlug.get(item.slug.trim().toLowerCase());
      if (matchedBySlug) return matchedBySlug.id;
      const slugCandidateIds = [item.slug, `store_${item.slug}`, `miniapp_${item.slug}`];
      for (const cid of slugCandidateIds) {
        if (installedLookup.byId.has(cid)) return cid;
      }
      const matchedByName = installedLookup.byName.get(item.name.trim().toLowerCase());
      if (matchedByName) return matchedByName.id;
      return item.installedAppId ?? null;
    },
    [localInstalledMap, installedLookup],
  );

  const featuredItems = useMemo(() => {
    if (catalogItems.length === 0) return [];
    const bySlug = new Map(catalogItems.map((it) => [it.slug, it]));
    const picked: MobileStoreCatalogItem[] = [];
    for (const slug of FEATURED_STORE_SLUGS) {
      const hit = bySlug.get(slug);
      if (hit) picked.push(hit);
    }
    if (picked.length < 4) {
      const seen = new Set(picked.map((p) => p.slug));
      for (const it of catalogItems) {
        if (picked.length >= 4) break;
        if (!seen.has(it.slug)) {
          seen.add(it.slug);
          picked.push(it);
        }
      }
    }
    return picked;
  }, [catalogItems]);

  const filteredStoreItems = useMemo(() => {
    const q = storeQuery.trim().toLowerCase();
    return catalogItems.filter((item) => {
      const normCat = normalizeStoreCategory(item.category);
      if (storeCategory !== "全部" && normCat !== storeCategory) return false;
      if (!q) return true;
      const hay = `${item.name} ${item.shortDesc ?? ""} ${item.description ?? ""} ${item.slug} ${normCat}`.toLowerCase();
      return hay.includes(q);
    });
  }, [catalogItems, storeCategory, storeQuery]);

  const visibleSkills = useMemo(
    () => snapshot.skills.filter((s) => !deletedSkillIds[s.id]),
    [snapshot.skills, deletedSkillIds],
  );

  const installedSkillsCount = useMemo(
    () => visibleSkills.filter((s) => installedSkillOverrides[s.id] ?? s.installed).length,
    [visibleSkills, installedSkillOverrides],
  );

  const scopedRoutines = useMemo(
    () =>
      snapshot.routines.filter((r) =>
        projectFilter === "all" ? true : r.projectId === projectFilter,
      ),
    [snapshot.routines, projectFilter],
  );

  const enabledRoutinesCount = useMemo(
    () => scopedRoutines.filter((r) => routineEnabledOverrides[r.id] ?? r.enabled).length,
    [scopedRoutines, routineEnabledOverrides],
  );

  const enabledMcpCount = useMemo(
    () => snapshot.mcpServers.filter((s) => mcpEnabledOverrides[s.id] ?? s.enabled).length,
    [snapshot.mcpServers, mcpEnabledOverrides],
  );

  const imPlugins = useMemo(() => snapshot.imPlugins ?? [], [snapshot.imPlugins]);
  const connectedImPluginsCount = useMemo(
    () => imPlugins.filter((p) => p.connected).length,
    [imPlugins],
  );

  const handleInstallStoreApp = async (item: MobileStoreCatalogItem) => {
    if (installingSlug) return;
    setInstallingSlug(item.slug);
    try {
      const res = await api.installStoreApp(item.slug);
      if (res.ok) {
        const resolvedId = res.appId || res.app?.id || `store_${item.slug}`;
        setLocalInstalledMap((prev) => ({ ...prev, [item.slug]: resolvedId }));
        showToast(res.alreadyInstalled ? `「${item.name}」已安装` : `已安装「${item.name}」`);
      } else {
        showToast(res.error || "安装失败");
      }
    } finally {
      setInstallingSlug((cur) => (cur === item.slug ? null : cur));
    }
  };

  const handleTogglePinMiniApp = async (app: MiniAppItem) => {
    if (pinningAppId === app.id) return;
    const nextPinned = !isAppPinned(app);
    setPinningAppId(app.id);
    setPinnedAppOverrides((prev) => ({ ...prev, [app.id]: nextPinned }));
    try {
      const ok = await api.updateMiniApp(app.id, { pinnedToNav: nextPinned });
      if (ok) {
        showToast(nextPinned ? `已将「${app.name}」置顶到快捷栏` : `已取消置顶「${app.name}」`);
      } else {
        setPinnedAppOverrides((prev) => ({ ...prev, [app.id]: !nextPinned }));
        showToast("更新置顶状态失败");
      }
    } catch {
      setPinnedAppOverrides((prev) => ({ ...prev, [app.id]: !nextPinned }));
      showToast("更新置顶状态失败");
    } finally {
      setPinningAppId((cur) => (cur === app.id ? null : cur));
    }
  };

  const handleRunRoutine = async (routineId: string) => {
    setRunningRoutineId(routineId);
    onMarkRoutineRanLocal(routineId);
    await api.runRoutine(routineId);
    window.setTimeout(() => {
      setRunningRoutineId((cur) => (cur === routineId ? null : cur));
    }, 900);
  };

  const handleToggleRoutine = async (routineId: string, next: boolean) => {
    onToggleRoutineLocal(routineId, next);
    await api.toggleRoutine(routineId, next);
  };

  const handleInstallSkill = async (skillId: string) => {
    setInstallingSkillId(skillId);
    setInstalledSkillOverrides((prev) => ({ ...prev, [skillId]: true }));
    try {
      await api.installSkill(skillId);
    } finally {
      setInstallingSkillId((cur) => (cur === skillId ? null : cur));
    }
  };

  const handleToggleMcp = async (serverId: string, next: boolean) => {
    const prevOverride = mcpEnabledOverrides[serverId];
    const revert = () => {
      setMcpEnabledOverrides((prev) => {
        const copy = { ...prev };
        if (prevOverride === undefined) {
          delete copy[serverId];
        } else {
          copy[serverId] = prevOverride;
        }
        return copy;
      });
    };
    setMcpEnabledOverrides((prev) => ({ ...prev, [serverId]: next }));
    try {
      const res = await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/mcp-servers/${encodeURIComponent(serverId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ enabled: next }),
      });
      if (!res.ok) {
        revert();
      }
    } catch {
      revert();
    }
  };

  const handleQuickResolveNeedsYou = async (
    item: NeedsYouItem,
    decision: Exclude<ActionCardPayload["status"], "pending">,
  ) => {
    if (item.actionCardId) {
      onResolveCardLocal(item.actionCardId, decision);
      await api.resolveActionCard(item.actionCardId, decision);
    } else if (item.routineId) {
      await api.runRoutine(item.routineId);
    }
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        background: "var(--m-canvas)",
      }}
    >
      <MobileRootHeader
        title={t("nav.studio", "插件")}
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        connectionState={connectionState}
        capsuleLabel={snapshot.projects.length > 0 ? activeProjectLabel : undefined}
        capsuleOptions={snapshot.projects.length > 0 ? capsuleOptions : undefined}
        capsuleValue={projectFilter}
        onSelectCapsule={setProjectFilter}
        onPressAvatar={onOpenMe}
      />

      <div
        className="tp-scroll-y tp-tab-content-pad tp-duo-readable-scroll"
        style={{ paddingBottom: TAB_SCROLL_PAD }}
      >
        {/* Slim 待拍板 pill banner ONLY when pending items exist */}
        {activeNeedsYou.length > 0 && (
          <div style={{ padding: "4px 16px 8px" }}>
            <button
              type="button"
              onClick={() => setNeedsYouOpen(true)}
              className="tp-tap"
              style={{
                width: "100%",
                minHeight: 40,
                padding: "8px 12px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                boxShadow: "var(--m-card-shadow)",
                color: "var(--m-ink)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                textAlign: "left",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    width: 6.5,
                    height: 6.5,
                    borderRadius: 999,
                    background: "var(--status-warning)",
                    flexShrink: 0,
                  }}
                />
                <span style={{ fontSize: 12.5, fontWeight: 650, flexShrink: 0 }}>
                  待拍板 · {activeNeedsYou.length}
                </span>
                <span
                  style={{
                    fontSize: 12,
                    color: "var(--m-ink-3)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {activeNeedsYou[0]?.summary}
                </span>
              </div>
              <ChevronRight size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            </button>
          </div>
        )}

        {/* Top 2-Column Compact Quick-Entry Row: 工作流 · 插件与技能 */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 10,
            padding: "6px 16px 14px",
          }}
        >
          <button
            type="button"
            onClick={() => setRoutinesSheetOpen(true)}
            className="tp-tap"
            style={{
              padding: "12px 13px",
              borderRadius: 14,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              boxShadow: "var(--m-card-shadow)",
              color: "var(--m-ink)",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: 8,
              textAlign: "left",
            }}
          >
            <div
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <GitBranch size={16} strokeWidth={1.8} style={{ color: "var(--m-ink)" }} />
              <ChevronRight size={14} style={{ color: "var(--m-ink-3)" }} />
            </div>
            <div style={{ width: "100%", minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 650, letterSpacing: "-0.01em" }}>工作流</div>
              <div
                className="tp-tabular"
                style={{
                  fontSize: 11.5,
                  color: "var(--m-ink-3)",
                  marginTop: 2,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {(snapshot.coreWorkflows ?? []).length} 个工作流 · {(snapshot.thinkingPresets ?? []).length} 个方案
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setPluginsTab("skills");
              setPluginsSheetOpen(true);
            }}
            className="tp-tap"
            style={{
              padding: "12px 13px",
              borderRadius: 14,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              boxShadow: "var(--m-card-shadow)",
              color: "var(--m-ink)",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: 8,
              textAlign: "left",
            }}
          >
            <div
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Blocks size={16} strokeWidth={1.8} style={{ color: "var(--m-ink)" }} />
              <ChevronRight size={14} style={{ color: "var(--m-ink-3)" }} />
            </div>
            <div style={{ width: "100%", minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 650, letterSpacing: "-0.01em" }}>技能与 MCP</div>
              <div
                className="tp-tabular"
                style={{
                  fontSize: 11.5,
                  color: "var(--m-ink-3)",
                  marginTop: 2,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {installedSkillsCount} 个技能 · {snapshot.mcpServers.length} 个 MCP
              </div>
            </div>
          </button>
        </div>

        {/* Section 1 — 精选推荐区 */}
        {featuredItems.length > 0 && (
          <div style={{ padding: "2px 0 16px" }}>
            <div
              style={{
                padding: "0 16px 10px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Sparkles size={13.5} strokeWidth={2} style={{ color: "var(--m-ink)" }} />
                <span style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)" }}>
                  精选推荐
                </span>
              </div>
              <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>一键安装 · 本地运行</span>
            </div>

            <div
              className="tp-scroll-x"
              style={{
                display: "flex",
                gap: 10,
                padding: "0 16px 4px",
              }}
            >
              {featuredItems.map((item) => {
                const installedId = resolveInstalledAppId(item);
                const isInstalled = Boolean(installedId || item.installed);
                const isInstalling = installingSlug === item.slug;
                return (
                  <div
                    key={`featured-${item.slug}`}
                    style={{
                      width: 206,
                      flexShrink: 0,
                      padding: "13px",
                      borderRadius: 16,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      boxShadow: "var(--m-card-shadow)",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          marginBottom: 9,
                        }}
                      >
                        {renderCatalogBadge(item, 36)}
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 550,
                            padding: "2px 7px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-3)",
                          }}
                        >
                          {normalizeStoreCategory(item.category)}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 14,
                          fontWeight: 650,
                          color: "var(--m-ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.name}
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--m-ink-3)",
                          marginTop: 3,
                          lineHeight: 1.4,
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                          minHeight: 32,
                        }}
                      >
                        {item.shortDesc || item.description || "本地运行 · 数据留在你的设备"}
                      </div>
                    </div>

                    {isInstalled && installedId ? (
                      <button
                        type="button"
                        onClick={() => onOpenMiniApp(installedId)}
                        className="tp-tap"
                        style={{
                          width: "100%",
                          height: 30,
                          minHeight: 30,
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-subtle)",
                          color: "var(--m-ink)",
                          fontSize: 12,
                          fontWeight: 600,
                          gap: 4,
                        }}
                      >
                        <ExternalLink size={12} />
                        <span>打开</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(installingSlug)}
                        onClick={() => void handleInstallStoreApp(item)}
                        className="tp-tap"
                        style={{
                          width: "100%",
                          height: 30,
                          minHeight: 30,
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          fontSize: 12,
                          fontWeight: 600,
                          gap: 4,
                          opacity: installingSlug && !isInstalling ? 0.55 : 1,
                        }}
                      >
                        {isInstalling ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                        <span>{isInstalling ? "安装中" : "安装"}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Section 2 — 我的小程序 */}
        <div style={{ padding: "2px 16px 18px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 10,
              gap: 8,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)" }}>
                我的小程序
              </span>
              <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                {scopedMiniApps.length}
              </span>
            </div>
            {pinnedMiniApps.length > 0 && (
              <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                已置顶 {pinnedMiniApps.length}
              </span>
            )}
          </div>

          {scopedMiniApps.length === 0 ? (
            <div
              style={{
                padding: "18px 14px",
                borderRadius: 14,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                textAlign: "center",
                fontSize: 12.5,
                color: "var(--m-ink-3)",
              }}
            >
              暂无已安装的小程序，从下方商城一键安装即可使用
            </div>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                gap: 10,
              }}
            >
              {scopedMiniApps.map((app) => {
                const signedIn = miniAppSignedInOverrides[app.id] ?? app.sessionSignedIn;
                const pinned = isAppPinned(app);
                return (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => onOpenMiniApp(app.id)}
                    className="tp-tap"
                    style={{
                      padding: "12px",
                      borderRadius: 14,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      boxShadow: "var(--m-card-shadow)",
                      color: "var(--m-ink)",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-start",
                      gap: 8,
                      textAlign: "left",
                      minWidth: 0,
                    }}
                  >
                    <div
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                      }}
                    >
                      {renderMiniAppIcon(app)}
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={pinned ? `取消置顶 ${app.name}` : `置顶 ${app.name}`}
                          title={pinned ? "取消置顶" : "置顶到快捷栏"}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleTogglePinMiniApp(app);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              void handleTogglePinMiniApp(app);
                            }
                          }}
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 999,
                            background: pinned ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                            color: pinned ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            cursor: "pointer",
                            opacity: pinningAppId === app.id ? 0.55 : 1,
                          }}
                        >
                          <Pin size={11.5} />
                        </span>
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={`共享 ${app.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setShareTarget({
                              id: app.id,
                              title: app.name,
                              visibility: app.visibility ?? "private",
                              grants: app.accessGrants ?? [],
                              ownerName: app.ownerName || snapshot.me.name,
                              sharedByName: app.sharedByName,
                              isOwner: !app.sharedByName && !app.sharedByFriendId,
                            });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              setShareTarget({
                                id: app.id,
                                title: app.name,
                                visibility: app.visibility ?? "private",
                                grants: app.accessGrants ?? [],
                                ownerName: app.ownerName || snapshot.me.name,
                                sharedByName: app.sharedByName,
                                isOwner: !app.sharedByName && !app.sharedByFriendId,
                              });
                            }
                          }}
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 999,
                            background: app.visibility === "shared" ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                            color: app.visibility === "shared" ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            cursor: "pointer",
                          }}
                        >
                          <Share2 size={11.5} />
                        </span>
                        <span
                          title={signedIn ? "会话就绪" : "待验证"}
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 999,
                            background: signedIn ? "var(--status-online)" : "var(--status-warning)",
                            flexShrink: 0,
                          }}
                        />
                      </div>
                    </div>
                    <div style={{ width: "100%", minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 650,
                          letterSpacing: "-0.01em",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {app.name}
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--m-ink-3)",
                          marginTop: 2,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {app.description || (app.kind === "html" ? "本地 HTML 小程序" : "Web 小程序")}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Section 3 — 内置 36 款小程序商城（直接内嵌） */}
        <div style={{ padding: "2px 16px 18px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 10,
              gap: 8,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Store size={14} strokeWidth={2} style={{ color: "var(--m-ink)" }} />
              <span style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)" }}>
                小程序商城
              </span>
              {catalogItems.length > 0 && (
                <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                  {catalogItems.length} 款内置
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={catalogLoading}
              onClick={() => void loadCatalog()}
              aria-label="刷新商城"
              className="tp-tap"
              style={{
                height: 26,
                minHeight: 26,
                padding: "0 9px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
                fontSize: 11.5,
                fontWeight: 550,
                gap: 4,
              }}
            >
              <RefreshCw size={11.5} className={catalogLoading ? "animate-spin" : undefined} />
              <span>刷新</span>
            </button>
          </div>

          {/* Embedded Search Input */}
          <div style={{ marginBottom: 10 }}>
            <div
              style={{
                height: 36,
                borderRadius: 12,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                padding: "0 11px",
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Search size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
              <input
                type="search"
                value={storeQuery}
                onChange={(e) => setStoreQuery(e.target.value)}
                placeholder="搜索 36 款内置小程序名称、功能或分类…"
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                  fontSize: 13,
                }}
              />
              {storeQuery && (
                <button
                  type="button"
                  onClick={() => setStoreQuery("")}
                  aria-label="清空搜索"
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink-3)",
                    padding: 2,
                    display: "inline-flex",
                    cursor: "pointer",
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {/* 6 Category Filter Pills */}
          <div
            className="tp-scroll-x"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              marginBottom: 10,
              paddingBottom: 2,
            }}
          >
            {STORE_CATEGORIES.map((cat) => {
              const active = storeCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setStoreCategory(cat)}
                  className="tp-tap"
                  style={{
                    height: 28,
                    minHeight: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: active ? "none" : "0.5px solid var(--m-border)",
                    background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                    color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                    fontSize: 12,
                    fontWeight: active ? 600 : 500,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          {/* Embedded Catalog List */}
          {catalogLoading && catalogItems.length === 0 ? (
            <div
              style={{
                padding: "28px 16px",
                borderRadius: 14,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 8,
                color: "var(--m-ink-3)",
                fontSize: 12.5,
              }}
            >
              <Loader2 size={18} className="animate-spin" />
              <span>正在加载内置小程序商城…</span>
            </div>
          ) : catalogError && catalogItems.length === 0 ? (
            <div
              style={{
                padding: "24px 16px",
                borderRadius: 14,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                textAlign: "center",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 10,
              }}
            >
              <span style={{ fontSize: 12.5, color: "var(--m-ink-3)" }}>{catalogError}</span>
              <button
                type="button"
                onClick={() => void loadCatalog()}
                className="tp-tap"
                style={{
                  height: 30,
                  padding: "0 14px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-canvas)",
                  color: "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                重试
              </button>
            </div>
          ) : filteredStoreItems.length === 0 ? (
            <div
              style={{
                padding: "24px 16px",
                borderRadius: 14,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                textAlign: "center",
                fontSize: 12.5,
                color: "var(--m-ink-3)",
              }}
            >
              没有匹配的小程序
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {filteredStoreItems.map((item) => {
                const installedId = resolveInstalledAppId(item);
                const isInstalled = Boolean(installedId || item.installed);
                const isInstalling = installingSlug === item.slug;
                return (
                  <div
                    key={item.slug}
                    style={{
                      padding: "11px 12px",
                      borderRadius: 14,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      boxShadow: "var(--m-card-shadow)",
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    {renderCatalogBadge(item, 36)}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 650,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.name}
                        </span>
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 550,
                            padding: "1px 6px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-3)",
                            flexShrink: 0,
                          }}
                        >
                          {normalizeStoreCategory(item.category)}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--m-ink-3)",
                          marginTop: 2,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.shortDesc || item.description || "本地运行 · 数据留在你的设备"}
                      </div>
                    </div>

                    {isInstalled && installedId ? (
                      <button
                        type="button"
                        onClick={() => onOpenMiniApp(installedId)}
                        className="tp-tap"
                        style={{
                          height: 30,
                          minHeight: 30,
                          padding: "0 11px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-subtle)",
                          color: "var(--m-ink)",
                          fontSize: 12,
                          fontWeight: 600,
                          gap: 4,
                          flexShrink: 0,
                        }}
                      >
                        <ExternalLink size={11.5} />
                        <span>打开</span>
                      </button>
                    ) : isInstalled ? (
                      <span
                        style={{
                          height: 30,
                          padding: "0 10px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-3)",
                          fontSize: 12,
                          fontWeight: 550,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          flexShrink: 0,
                        }}
                      >
                        <Check size={11.5} />
                        <span>已安装</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(installingSlug)}
                        onClick={() => void handleInstallStoreApp(item)}
                        className="tp-tap"
                        style={{
                          height: 30,
                          minHeight: 30,
                          padding: "0 11px",
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          fontSize: 12,
                          fontWeight: 600,
                          gap: 4,
                          flexShrink: 0,
                          opacity: installingSlug && !isInstalling ? 0.55 : 1,
                        }}
                      >
                        {isInstalling ? (
                          <Loader2 size={11.5} className="animate-spin" />
                        ) : (
                          <Download size={11.5} />
                        )}
                        <span>{isInstalling ? "安装中" : "安装"}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Section 4 — 已接入能力与插件概览 */}
        <div style={{ padding: "2px 16px 16px" }}>
          <div style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)", marginBottom: 10 }}>
            已接入能力与插件概览
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {/* Card 1: IM Plugins */}
            <div
              style={{
                padding: "13px 14px",
                borderRadius: 14,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                boxShadow: "var(--m-card-shadow)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  marginBottom: imPlugins.length > 0 ? 9 : 0,
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 8,
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <MessageSquare size={14} strokeWidth={1.85} />
                  </span>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)" }}>
                      外部 IM 插件
                    </div>
                    <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                      {connectedImPluginsCount} / {imPlugins.length} 已连接
                    </div>
                  </div>
                </div>
                <span
                  className="tp-tabular"
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background:
                      connectedImPluginsCount > 0 ? "rgba(22, 163, 74, 0.12)" : "var(--m-subtle)",
                    color:
                      connectedImPluginsCount > 0 ? "var(--status-online)" : "var(--m-ink-3)",
                  }}
                >
                  {connectedImPluginsCount > 0 ? "运行中" : "未连接"}
                </span>
              </div>

              {imPlugins.length > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {imPlugins.map((plugin) => (
                    <span
                      key={plugin.id}
                      style={{
                        height: 25,
                        padding: "0 9px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-canvas)",
                        color: "var(--m-ink-2)",
                        fontSize: 11.5,
                        fontWeight: 550,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                      }}
                    >
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 999,
                          background: plugin.connected
                            ? "var(--status-online)"
                            : plugin.enabled
                              ? "var(--status-warning)"
                              : "var(--m-ink-muted)",
                        }}
                      />
                      <span>{plugin.name}</span>
                    </span>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 6 }}>
                  可在桌面端连接 Telegram / 飞书 / iMessage 等 IM 插件
                </div>
              )}
            </div>

            {/* Card 2: MCP Servers */}
            <div
              style={{
                padding: "13px 14px",
                borderRadius: 14,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                boxShadow: "var(--m-card-shadow)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  marginBottom: snapshot.mcpServers.length > 0 ? 9 : 0,
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 8,
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Plug size={14} strokeWidth={1.85} />
                  </span>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)" }}>
                      MCP 工具服务
                    </div>
                    <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                      {enabledMcpCount} / {snapshot.mcpServers.length} 已启用
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPluginsTab("mcp");
                    setPluginsSheetOpen(true);
                  }}
                  className="tp-tap"
                  style={{
                    height: 26,
                    minHeight: 26,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-canvas)",
                    color: "var(--m-ink-2)",
                    fontSize: 11.5,
                    fontWeight: 600,
                    gap: 2,
                  }}
                >
                  <span>管理</span>
                  <ChevronRight size={12} />
                </button>
              </div>

              {snapshot.mcpServers.length > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {snapshot.mcpServers.slice(0, 6).map((srv) => {
                    const enabled = mcpEnabledOverrides[srv.id] ?? srv.enabled;
                    return (
                      <span
                        key={srv.id}
                        style={{
                          height: 25,
                          padding: "0 9px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-canvas)",
                          color: "var(--m-ink-2)",
                          fontSize: 11.5,
                          fontWeight: 550,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                        }}
                      >
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 999,
                            background: enabled ? "var(--status-online)" : "var(--m-ink-muted)",
                          }}
                        />
                        <span>{srv.name}</span>
                        <span className="tp-tabular" style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>
                          {srv.toolCount}
                        </span>
                      </span>
                    );
                  })}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 6 }}>
                  暂无已配置的 MCP 工具服务
                </div>
              )}
            </div>

            {/* Card 3: Active Automation Routines */}
            <div
              style={{
                padding: "13px 14px",
                borderRadius: 14,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                boxShadow: "var(--m-card-shadow)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  marginBottom: scopedRoutines.length > 0 ? 9 : 0,
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 8,
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Clock size={14} strokeWidth={1.85} />
                  </span>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)" }}>
                      自动化巡检
                    </div>
                    <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                      {enabledRoutinesCount} / {scopedRoutines.length} 运行中
                    </div>
                  </div>
                </div>
                <span
                  className="tp-tabular"
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background:
                      enabledRoutinesCount > 0 ? "rgba(22, 163, 74, 0.12)" : "var(--m-subtle)",
                    color: enabledRoutinesCount > 0 ? "var(--status-online)" : "var(--m-ink-3)",
                  }}
                >
                  {enabledRoutinesCount} 活跃
                </span>
              </div>

              {scopedRoutines.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {scopedRoutines.slice(0, 4).map((rt) => {
                    const enabled = routineEnabledOverrides[rt.id] ?? rt.enabled;
                    const running = runningRoutineId === rt.id;
                    return (
                      <div
                        key={rt.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "7px 9px",
                          borderRadius: 10,
                          background: "var(--m-canvas)",
                          border: "0.5px solid var(--m-border)",
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: 600,
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {rt.name}
                          </div>
                          <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                            {rt.scheduleLabel}
                          </div>
                        </div>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                          <button
                            type="button"
                            disabled={running}
                            onClick={() => void handleRunRoutine(rt.id)}
                            aria-label={`立即运行 ${rt.name}`}
                            className="tp-tap"
                            style={{
                              width: 26,
                              minWidth: 26,
                              height: 26,
                              minHeight: 26,
                              borderRadius: 999,
                              border: "0.5px solid var(--m-border)",
                              background: "var(--m-surface)",
                              color: "var(--m-ink)",
                            }}
                          >
                            {running ? <Loader2 size={11.5} className="animate-spin" /> : <Play size={11.5} />}
                          </button>
                          <Switch
                            checked={enabled}
                            onChange={(next) => void handleToggleRoutine(rt.id, next)}
                            label={rt.name}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 6 }}>
                  暂无自动化巡检任务，可在「计划」标签页创建
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Needs You Sheet */}
      {needsYouOpen && (
        <NeedsYouSheet
          items={activeNeedsYou}
          snapshot={snapshot}
          onClose={() => setNeedsYouOpen(false)}
          onResolve={(item, dec) => void handleQuickResolveNeedsYou(item, dec)}
          onOpenThread={(tid) => {
            setNeedsYouOpen(false);
            onOpenThread?.(tid);
          }}
        />
      )}

      {/* RoutinesSheet — 工作流与方案 */}
      {routinesSheetOpen && (
        <div className="tp-sheet-backdrop" onClick={() => setRoutinesSheetOpen(false)}>
          <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "14px 16px 12px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
                  工作流与方案
                </span>
                <span className="tp-tabular" style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                  {(snapshot.coreWorkflows ?? []).length} 个工作流
                </span>
              </div>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setRoutinesSheetOpen(false)}
                aria-label="关闭"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  minWidth: 32,
                  minHeight: 32,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="tp-scroll-y" style={{ paddingBottom: 16 }}>
              {(snapshot.coreWorkflows ?? []).length === 0 ? (
                <div
                  style={{
                    padding: "32px 20px",
                    textAlign: "center",
                    fontSize: 13.5,
                    color: "var(--m-ink-3)",
                  }}
                >
                  暂无已配置的工作流
                </div>
              ) : (
                (snapshot.coreWorkflows ?? []).map((wf) => (
                  <div
                    key={wf.id}
                    className="tp-hairline-b"
                    style={{
                      padding: "13px 16px",
                      background: "var(--m-canvas)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <GitBranch size={14} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                        <span
                          style={{
                            fontSize: 14,
                            fontWeight: 650,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {wf.name}
                        </span>
                      </div>
                    </div>
                    {wf.description && (
                      <div style={{ fontSize: 12, color: "var(--m-ink-3)", lineHeight: 1.45, paddingLeft: 22 }}>
                        {wf.description}
                      </div>
                    )}
                  </div>
                ))
              )}

              {(snapshot.thinkingPresets ?? []).length > 0 && (
                <>
                  <div
                    style={{
                      padding: "12px 16px 6px",
                      fontSize: 12,
                      fontWeight: 650,
                      color: "var(--m-ink-3)",
                    }}
                  >
                    思考方案
                  </div>
                  {(snapshot.thinkingPresets ?? []).map((preset) => {
                    const activeId =
                      activePresetOverride ??
                      (snapshot as unknown as { activeThinkingPresetId?: string }).activeThinkingPresetId ??
                      snapshot.thinkingPresets?.[0]?.id ??
                      null;
                    const isActive = preset.id === activeId;
                    return (
                      <div
                        key={preset.id}
                        className="tp-hairline-b"
                        style={{
                          padding: "12px 16px",
                          background: "var(--m-canvas)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 14, fontWeight: 620, color: "var(--m-ink)" }}>{preset.name}</div>
                          {preset.description && (
                            <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2 }}>
                              {preset.description}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            setActivePresetOverride(preset.id);
                            try {
                              await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/thinking-presets`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json", ...getAuthHeaders() },
                                body: JSON.stringify({ activeThinkingPresetId: preset.id }),
                              });
                            } catch {
                              // ignore
                            }
                          }}
                          className="tp-tap"
                          style={{
                            height: 28,
                            minHeight: 28,
                            padding: "0 11px",
                            borderRadius: 999,
                            border: isActive ? "1px solid var(--m-border)" : "none",
                            background: isActive ? "var(--m-surface)" : "var(--m-capsule-bg)",
                            color: isActive ? "var(--status-online)" : "var(--m-capsule-ink)",
                            fontSize: 11.5,
                            fontWeight: 620,
                            flexShrink: 0,
                          }}
                        >
                          {isActive ? "使用中" : "启用"}
                        </button>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* PluginsSheet — 技能 · 方案 · MCP */}
      {pluginsSheetOpen && (
        <div className="tp-sheet-backdrop" onClick={() => setPluginsSheetOpen(false)}>
          <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "14px 16px 12px",
              }}
            >
              <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
                技能与 MCP
              </span>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setPluginsSheetOpen(false)}
                aria-label="关闭"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  minWidth: 32,
                  minHeight: 32,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="tp-hairline-b" style={{ padding: "10px 16px" }}>
              <div
                className="tp-capsule-strip"
                style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr 1fr" }}
              >
                <button
                  type="button"
                  onClick={() => setPluginsTab("skills")}
                  className={`tp-capsule-pill ${pluginsTab === "skills" ? "is-active" : ""}`}
                  style={{ justifyContent: "center" }}
                >
                  <span>技能</span>
                  <span className="tp-tabular" style={{ fontSize: 11, opacity: 0.7 }}>
                    {visibleSkills.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setPluginsTab("presets")}
                  className={`tp-capsule-pill ${pluginsTab === "presets" ? "is-active" : ""}`}
                  style={{ justifyContent: "center" }}
                >
                  <span>方案</span>
                  <span className="tp-tabular" style={{ fontSize: 11, opacity: 0.7 }}>
                    {(snapshot.thinkingPresets ?? []).length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setPluginsTab("mcp")}
                  className={`tp-capsule-pill ${pluginsTab === "mcp" ? "is-active" : ""}`}
                  style={{ justifyContent: "center" }}
                >
                  <span>MCP</span>
                  <span className="tp-tabular" style={{ fontSize: 11, opacity: 0.7 }}>
                    {snapshot.mcpServers.length}
                  </span>
                </button>
              </div>
            </div>

            <div className="tp-scroll-y">
              {pluginsTab === "skills" && (
                <div>
                  {visibleSkills.length === 0 ? (
                    <div
                      style={{
                        padding: "40px 20px",
                        textAlign: "center",
                        fontSize: 13.5,
                        color: "var(--m-ink-3)",
                      }}
                    >
                      暂无可用技能
                    </div>
                  ) : (
                    visibleSkills.map((skill) => {
                      const installed = installedSkillOverrides[skill.id] ?? skill.installed;
                      const installing = installingSkillId === skill.id;
                      return (
                        <div
                          key={skill.id}
                          onClick={() => setSelectedSkillId(skill.id)}
                          className="tp-hairline-b"
                          style={{
                            padding: "12px 16px",
                            background: "var(--m-canvas)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                            cursor: "pointer",
                          }}
                        >
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span
                                style={{
                                  fontSize: 14,
                                  fontWeight: 600,
                                  color: "var(--m-ink)",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {skill.name}
                              </span>
                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 10.5,
                                  color: "var(--m-ink-3)",
                                  flexShrink: 0,
                                }}
                              >
                                v{skill.version}
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: 12,
                                color: "var(--m-ink-3)",
                                marginTop: 2,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {skill.description || skill.author}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={installed || installing}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleInstallSkill(skill.id);
                            }}
                            className="tp-tap"
                            style={{
                              height: 30,
                              minHeight: 30,
                              padding: "0 12px",
                              borderRadius: 999,
                              border: installed ? "1px solid var(--m-border)" : "none",
                              background: installed ? "var(--m-surface)" : "var(--m-capsule-bg)",
                              color: installed ? "var(--m-ink-3)" : "var(--m-capsule-ink)",
                              fontSize: 12,
                              fontWeight: 600,
                              gap: 4,
                              flexShrink: 0,
                            }}
                          >
                            {installed && <Check size={12} />}
                            <span>{installing ? "安装中" : installed ? "查看" : "安装"}</span>
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {pluginsTab === "presets" && (() => {
                const presets = snapshot.thinkingPresets ?? [];
                const activePresetId = activePresetOverride ?? snapshot.activeThinkingPresetId ?? null;
                if (presets.length === 0) {
                  return (
                    <div style={{ padding: "40px 20px", textAlign: "center", fontSize: 13.5, color: "var(--m-ink-3)" }}>
                      暂无思维方案
                    </div>
                  );
                }
                return (
                  <div>
                    {presets.map((preset) => {
                      const isActive = preset.id === activePresetId;
                      return (
                        <div
                          key={preset.id}
                          className="tp-hairline-b"
                          style={{
                            padding: "13px 16px",
                            background: "var(--m-canvas)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                          }}
                        >
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 14, fontWeight: 620, color: "var(--m-ink)" }}>
                              {preset.name}
                            </div>
                            {preset.description && (
                              <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2, lineHeight: 1.45 }}>
                                {preset.description}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              setActivePresetOverride(preset.id);
                              try {
                                await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/thinking-presets`, {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json", ...getAuthHeaders() },
                                  body: JSON.stringify({ activeThinkingPresetId: preset.id }),
                                });
                              } catch {
                                // ignore
                              }
                            }}
                            className="tp-tap"
                            style={{
                              height: 30,
                              minHeight: 30,
                              padding: "0 12px",
                              borderRadius: 999,
                              border: isActive ? "1px solid var(--m-border)" : "none",
                              background: isActive ? "var(--m-surface)" : "var(--m-capsule-bg)",
                              color: isActive ? "var(--status-online)" : "var(--m-capsule-ink)",
                              fontSize: 12,
                              fontWeight: 600,
                              flexShrink: 0,
                            }}
                          >
                            {isActive ? "使用中" : "启用"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {pluginsTab === "mcp" && (
                <div>
                  {snapshot.mcpServers.length === 0 ? (
                    <div
                      style={{
                        padding: "40px 20px",
                        textAlign: "center",
                        fontSize: 13.5,
                        color: "var(--m-ink-3)",
                      }}
                    >
                      暂无已配置的 MCP 服务
                    </div>
                  ) : (
                    snapshot.mcpServers.map((srv) => {
                      const enabled = mcpEnabledOverrides[srv.id] ?? srv.enabled;
                      return (
                        <div
                          key={srv.id}
                          className="tp-hairline-b"
                          style={{
                            padding: "12px 16px",
                            background: "var(--m-canvas)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                            <span
                              style={{
                                width: 32,
                                height: 32,
                                borderRadius: 9,
                                background: "var(--m-subtle)",
                                color: "var(--m-ink)",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                flexShrink: 0,
                              }}
                            >
                              <Plug size={15} strokeWidth={1.75} />
                            </span>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <span
                                  style={{
                                    fontSize: 14,
                                    fontWeight: 600,
                                    color: "var(--m-ink)",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {srv.name}
                                </span>
                                <span
                                  style={{
                                    fontSize: 10.5,
                                    padding: "1px 6px",
                                    borderRadius: 999,
                                    background: "var(--m-subtle)",
                                    color: "var(--m-ink-3)",
                                    flexShrink: 0,
                                  }}
                                >
                                  {srv.transport.toUpperCase()}
                                </span>
                              </div>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  fontSize: 11.5,
                                  color: "var(--m-ink-3)",
                                  marginTop: 2,
                                }}
                              >
                                <span
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                    color: enabled ? "var(--status-online)" : "var(--m-ink-3)",
                                    fontWeight: 550,
                                    flexShrink: 0,
                                  }}
                                >
                                  <span
                                    style={{
                                      width: 5.5,
                                      height: 5.5,
                                      borderRadius: 999,
                                      background: enabled
                                        ? "var(--status-online)"
                                        : "var(--m-ink-muted)",
                                    }}
                                  />
                                  {enabled ? "已连接" : "已停用"}
                                </span>
                                <span>·</span>
                                <span className="tp-tabular">{srv.toolCount} 个工具</span>
                              </div>
                            </div>
                          </div>

                          <Switch
                            checked={enabled}
                            onChange={(next) => void handleToggleMcp(srv.id, next)}
                            label={srv.name}
                          />
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Skill Detail Sheet */}
      {selectedSkillId && (() => {
        const skill = visibleSkills.find((s) => s.id === selectedSkillId);
        if (!skill) return null;
        const shareThreads = snapshot.threads.filter((t) => !t.hidden).slice(0, 8);
        return (
          <div
            className="tp-sheet-backdrop"
            style={{ zIndex: 70 }}
            onClick={() => {
              setSelectedSkillId(null);
              setSharingSkillId(null);
            }}
          >
            <div className="tp-sheet-panel tp-safe-bottom" style={{ maxHeight: "82vh" }} onClick={(e) => e.stopPropagation()}>
              <div
                className="tp-hairline-b"
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px 12px" }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "var(--m-ink)" }}>{skill.name}</div>
                  <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                    v{skill.version} · {skill.author || "本地技能"}
                  </div>
                </div>
                <button
                  type="button"
                  className="tp-tap"
                  onClick={() => {
                    setSelectedSkillId(null);
                    setSharingSkillId(null);
                  }}
                  style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 32, minHeight: 32 }}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="tp-scroll-y" style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
                {skill.description && (
                  <div style={{ fontSize: 13.5, color: "var(--m-ink-2)", lineHeight: 1.55 }}>
                    {skill.description}
                  </div>
                )}

                <pre
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: 14,
                    background: "var(--m-card-soft)",
                    border: "0.5px solid var(--m-border)",
                    fontSize: 12,
                    lineHeight: 1.55,
                    color: "var(--m-ink)",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    maxHeight: "38vh",
                    overflowY: "auto",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {skill.contentMd || "（该技能暂无详细内容）"}
                </pre>

                {sharingSkillId === skill.id ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 650, color: "var(--m-ink-2)" }}>选择要分享到的会话：</div>
                    {shareThreads.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={async () => {
                          try {
                            await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/skills/${encodeURIComponent(skill.id)}/share`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json", ...getAuthHeaders() },
                              body: JSON.stringify({ threadId: t.id }),
                            });
                          } catch {
                            // ignore
                          }
                          setSharingSkillId(null);
                          setSelectedSkillId(null);
                          setPluginsSheetOpen(false);
                          onOpenThread?.(t.id);
                        }}
                        className="tp-tap"
                        style={{
                          width: "100%",
                          padding: "9px 12px",
                          borderRadius: 12,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-surface)",
                          color: "var(--m-ink)",
                          fontSize: 13.5,
                          fontWeight: 550,
                          justifyContent: "flex-start",
                        }}
                      >
                        {t.title}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 8, paddingTop: 4 }}>
                    <button
                      type="button"
                      onClick={() => setSharingSkillId(skill.id)}
                      className="tp-tap"
                      style={{
                        flex: 1,
                        height: 40,
                        borderRadius: 12,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink)",
                        fontSize: 13.5,
                        fontWeight: 600,
                      }}
                    >
                      分享到会话
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setDeletedSkillIds((p) => ({ ...p, [skill.id]: true }));
                        setSelectedSkillId(null);
                        try {
                          await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/skills/${encodeURIComponent(skill.id)}`, {
                            method: "DELETE",
                            headers: { ...getAuthHeaders() },
                          });
                        } catch {
                          // ignore
                        }
                      }}
                      className="tp-tap"
                      style={{
                        height: 40,
                        padding: "0 18px",
                        borderRadius: 12,
                        border: "none",
                        background: "rgba(220, 38, 38, 0.1)",
                        color: "#DC2626",
                        fontSize: 13.5,
                        fontWeight: 620,
                      }}
                    >
                      删除
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {toast && (
        <div
          role="status"
          style={{
            position: "fixed",
            left: "50%",
            bottom: "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)) + 16px)",
            transform: "translateX(-50%)",
            zIndex: 95,
            padding: "8px 14px",
            borderRadius: 999,
            background: "var(--m-capsule-bg, #111315)",
            color: "var(--m-capsule-ink, #FFFFFF)",
            fontSize: 12.5,
            fontWeight: 550,
            boxShadow: "0 8px 22px rgba(0,0,0,0.18)",
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            whiteSpace: "nowrap",
            pointerEvents: "none",
          }}
        >
          <Sparkles size={13} />
          <span>{toast}</span>
        </div>
      )}

      {shareTarget && (
        <MobileShareSheet
          open={Boolean(shareTarget)}
          resourceKind="mini_app"
          resourceId={shareTarget.id}
          resourceTitle={shareTarget.title}
          initialVisibility={shareTarget.visibility}
          initialGrants={shareTarget.grants}
          ownerName={shareTarget.ownerName}
          sharedByName={shareTarget.sharedByName}
          isOwner={shareTarget.isOwner}
          friends={snapshot.friends}
          projects={snapshot.projects}
          api={api}
          onClose={() => setShareTarget(null)}
        />
      )}
    </div>
  );
}
