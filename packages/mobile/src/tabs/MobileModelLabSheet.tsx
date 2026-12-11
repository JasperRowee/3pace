import React, { useEffect, useMemo, useState } from "react";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import {
  ArrowLeft,
  Check,
  FlaskConical,
  GripVertical,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trophy,
  X,
} from "lucide-react";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { BrandLogoIcon, resolveModelBrand } from "../lib/brandModels.tsx";
import { getAuthHeaders } from "../api.ts";

type ScoreboardDomainId = "overall" | "frontend" | "backend" | "mobile" | "debug" | "docs";
type TierRoutingDomainId = "default" | "frontend" | "backend" | "mobile" | "debug" | "docs";
type TierId = "flagship" | "sub_flagship" | "mainstream" | "value";

interface ModelEntry {
  id: string;
  model: string;
  displayName: string;
  cleanName: string;
  engine: string;
  vendor: string;
  connected: boolean;
  effortTier?: string;
  aaIntelligence?: number;
  aaCoding?: number;
}

interface ModelDomainPrefs {
  customOrder?: Record<string, string[]>;
}

interface TierSlot {
  id: string;
  engine: string;
  model: string;
  label?: string;
  accountProfileId?: string | null;
  fiveHourMinPct?: number | null;
  sevenDayMinPct?: number | null;
}

interface TierRoutingConfig {
  defaultThresholds?: {
    fiveHourMinPct?: number;
    sevenDayMinPct?: number;
  };
  domains: Partial<Record<TierRoutingDomainId, Partial<Record<TierId, TierSlot[]>>>>;
}

const RANKING_DOMAINS: ReadonlyArray<{ id: ScoreboardDomainId; label: string }> = [
  { id: "overall", label: "综合" },
  { id: "frontend", label: "前端" },
  { id: "backend", label: "后端" },
  { id: "mobile", label: "移动端" },
  { id: "debug", label: "排查调试" },
  { id: "docs", label: "文档写作" },
];

const ROUTING_DOMAINS: ReadonlyArray<{ id: TierRoutingDomainId; label: string }> = [
  { id: "default", label: "全局默认" },
  { id: "frontend", label: "前端" },
  { id: "backend", label: "后端" },
  { id: "mobile", label: "移动端" },
  { id: "debug", label: "排查调试" },
  { id: "docs", label: "文档写作" },
];

const ROUTING_TIERS: ReadonlyArray<{
  id: TierId;
  code: string;
  label: string;
  hint: string;
  badgeColor: string;
  badgeBg: string;
}> = [
  { id: "flagship", code: "T1", label: "旗舰", hint: "高难架构与深度推理", badgeColor: "#B45309", badgeBg: "#FEF3C7" },
  { id: "sub_flagship", code: "T2", label: "次旗舰", hint: "高复杂度开发与评审", badgeColor: "#0369A1", badgeBg: "#E0F2FE" },
  { id: "mainstream", code: "T3", label: "主力", hint: "日常编码与中长对话", badgeColor: "#047857", badgeBg: "#D1FAE5" },
  { id: "value", code: "T4", label: "性价比", hint: "轻量问答与高频自动化", badgeColor: "#6D28D9", badgeBg: "#EDE9FE" },
];

function cleanModelName(raw: string): string {
  return raw
    .replace(/\s*\((?:Max|Xhigh|High|Medium|Low|Minimal)\)\s*$/i, "")
    .trim();
}

const TIER_ROUTING_CACHE_KEY = "3pace-mobile-tier-routing-v1";

function parseRawModels(rawModels: Array<Record<string, unknown>>): ModelEntry[] {
  return rawModels.map((m, idx) => {
    const rawDisplay = String(m.displayName ?? m.label ?? m.name ?? m.model ?? m.id ?? `Model ${idx + 1}`);
    return {
      id: String(m.id ?? `m_${idx}`),
      model: String(m.model ?? m.id ?? `m_${idx}`),
      displayName: rawDisplay,
      cleanName: cleanModelName(rawDisplay),
      engine: String(m.engine ?? "3pace"),
      vendor: String(m.vendor ?? m.provider ?? "3pace"),
      connected: Boolean(m.connected),
      effortTier: typeof m.effortTier === "string" ? m.effortTier : undefined,
      aaIntelligence: typeof m.aaIntelligence === "number" ? m.aaIntelligence : undefined,
      aaCoding: typeof m.aaCoding === "number" ? m.aaCoding : undefined,
    };
  });
}

export function MobileModelLabSheet({
  apiBase,
  snapshot,
  onClose,
}: {
  apiBase: string;
  snapshot?: AppBootstrapSnapshot;
  onClose: () => void;
}) {
  const initialModels = useMemo(() => {
    const raw = (snapshot?.models ?? []) as unknown as Array<Record<string, unknown>>;
    return raw.length > 0 ? parseRawModels(raw) : [];
  }, [snapshot?.models]);

  const initialPrefs = useMemo<ModelDomainPrefs>(() => {
    const prefs = (snapshot as (AppBootstrapSnapshot & { modelDomainPrefs?: ModelDomainPrefs }) | undefined)?.modelDomainPrefs;
    return prefs && typeof prefs === "object" ? { customOrder: { ...(prefs.customOrder ?? {}) } } : { customOrder: {} };
  }, [snapshot]);

  const [tab, setTab] = useState<"ranking" | "routing">("ranking");
  const [loading, setLoading] = useState(initialModels.length === 0);
  const [models, setModels] = useState<ModelEntry[]>(initialModels);
  const [domainPrefs, setDomainPrefs] = useState<ModelDomainPrefs>(initialPrefs);
  const [tierRouting, setTierRouting] = useState<TierRoutingConfig>(() => {
    if (typeof window === "undefined") return { domains: {} };
    try {
      const cached = window.localStorage.getItem(TIER_ROUTING_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as TierRoutingConfig;
        if (parsed && typeof parsed === "object" && parsed.domains) return parsed;
      }
    } catch {
      // ignore
    }
    return { domains: {} };
  });

  const [rankDomain, setRankDomain] = useState<ScoreboardDomainId>("overall");
  const [onlyConnected, setOnlyConnected] = useState(false);

  const [routingDomain, setRoutingDomain] = useState<TierRoutingDomainId>("default");
  const [addingTierId, setAddingTierId] = useState<TierId | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{
    tierId: TierId;
    fromIdx: number;
    toIdx: number;
    startY: number;
    offsetY: number;
  } | null>(null);

  const flashNotice = (msg: string) => {
    setSavedNotice(msg);
    window.setTimeout(() => {
      setSavedNotice((cur) => (cur === msg ? null : cur));
    }, 1500);
  };

  useEffect(() => {
    let cancelled = false;
    const headers = getAuthHeaders();
    (async () => {
      try {
        // Only fetch bootstrap if snapshot didn't already supply models!
        const needBoot = initialModels.length === 0;
        const [bootRes, routingRes] = await Promise.all([
          needBoot
            ? fetch(`${apiBase}/api/bootstrap?slim=1`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
            : Promise.resolve(null),
          fetch(`${apiBase}/api/model-lab/tier-routing`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        ]);
        if (cancelled) return;

        if (bootRes) {
          const rawModels = (bootRes?.models ?? bootRes?.snapshot?.models ?? []) as Array<Record<string, unknown>>;
          if (Array.isArray(rawModels) && rawModels.length > 0) {
            setModels(parseRawModels(rawModels));
          }
          const prefs = (bootRes?.modelDomainPrefs ?? bootRes?.snapshot?.modelDomainPrefs) as ModelDomainPrefs | undefined;
          if (prefs && typeof prefs === "object") {
            setDomainPrefs({ customOrder: { ...(prefs.customOrder ?? {}) } });
          }
        }

        const cfg = (routingRes?.config ?? null) as TierRoutingConfig | null;
        if (cfg && typeof cfg === "object" && cfg.domains) {
          setTierRouting(cfg);
          try {
            window.localStorage.setItem(TIER_ROUTING_CACHE_KEY, JSON.stringify(cfg));
          } catch {
            // ignore
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiBase, initialModels.length]);

  // Sorted models for current ranking domain (matches desktop sortModelsForDomain)
  const sortedModels = useMemo(() => {
    const customOrder = domainPrefs.customOrder?.[rankDomain] ?? [];
    const orderIndex = new Map<string, number>();
    customOrder.forEach((modelKey, idx) => orderIndex.set(modelKey, idx));

    const list = [...models].sort((a, b) => {
      const ia = orderIndex.has(a.model) ? orderIndex.get(a.model)! : Number.MAX_SAFE_INTEGER;
      const ib = orderIndex.has(b.model) ? orderIndex.get(b.model)! : Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      if (a.connected !== b.connected) return a.connected ? -1 : 1;
      const sa = (rankDomain === "frontend" || rankDomain === "backend" || rankDomain === "debug")
        ? (a.aaCoding ?? a.aaIntelligence ?? 0)
        : (a.aaIntelligence ?? 0);
      const sb = (rankDomain === "frontend" || rankDomain === "backend" || rankDomain === "debug")
        ? (b.aaCoding ?? b.aaIntelligence ?? 0)
        : (b.aaIntelligence ?? 0);
      return sb - sa;
    });

    return onlyConnected ? list.filter((m) => m.connected) : list;
  }, [models, domainPrefs, rankDomain, onlyConnected]);

  const moveRank = async (modelKey: string, delta: -1 | 1) => {
    const baseOrder = sortedModels.map((m) => m.model);
    const idx = baseOrder.indexOf(modelKey);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= baseOrder.length) return;
    const copy = [...baseOrder];
    const [picked] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, picked!);

    const nextPrefs: ModelDomainPrefs = {
      customOrder: {
        ...(domainPrefs.customOrder ?? {}),
        [rankDomain]: copy,
      },
    };
    setDomainPrefs(nextPrefs);
    flashNotice("已同步排序");
    try {
      await fetch(`${apiBase}/api/model-lab/domain-prefs`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ modelDomainPrefs: nextPrefs }),
      });
    } catch {
      // keep optimistic order
    }
  };

  const activeRoutingMap = tierRouting.domains[routingDomain] ?? {};
  const defaultRoutingMap = tierRouting.domains.default ?? {};

  const getSlotsForTier = (tierId: TierId): { slots: TierSlot[]; inherited: boolean } => {
    const own = activeRoutingMap[tierId];
    if (routingDomain !== "default" && (!own || own.length === 0)) {
      return { slots: defaultRoutingMap[tierId] ?? [], inherited: true };
    }
    return { slots: own ?? [], inherited: false };
  };

  const persistTierRouting = async (nextConfig: TierRoutingConfig, notice: string) => {
    setTierRouting(nextConfig);
    flashNotice(notice);
    try {
      const res = await fetch(`${apiBase}/api/model-lab/tier-routing`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify(nextConfig),
      });
      if (res.ok) {
        const json = (await res.json()) as { config?: TierRoutingConfig };
        if (json.config?.domains) setTierRouting(json.config);
      }
    } catch {
      // keep optimistic
    }
  };

  const updateTierSlots = (tierId: TierId, nextSlots: TierSlot[], notice: string) => {
    const nextConfig: TierRoutingConfig = {
      ...tierRouting,
      domains: {
        ...tierRouting.domains,
        [routingDomain]: {
          ...(tierRouting.domains[routingDomain] ?? {}),
          [tierId]: nextSlots,
        },
      },
    };
    void persistTierRouting(nextConfig, notice);
  };

  const handleReorderSlot = (tierId: TierId, fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return;
    const { slots } = getSlotsForTier(tierId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= slots.length || toIdx >= slots.length) return;
    const copy = [...slots];
    const [picked] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, picked!);
    updateTierSlots(tierId, copy, "已调整备选优先级");
  };

  const handleRemoveSlot = (tierId: TierId, slotId: string) => {
    const { slots } = getSlotsForTier(tierId);
    updateTierSlots(
      tierId,
      slots.filter((s) => s.id !== slotId),
      "已移除备选模型",
    );
  };

  const handleAddSlot = (tierId: TierId, entry: ModelEntry) => {
    const { slots } = getSlotsForTier(tierId);
    if (slots.some((s) => s.model === entry.model && s.engine === entry.engine)) {
      setAddingTierId(null);
      return;
    }
    const newSlot: TierSlot = {
      id: `tier_${routingDomain}_${tierId}_${Date.now()}_${entry.model.replace(/[^a-z0-9]/gi, "_")}`,
      engine: entry.engine,
      model: entry.model,
      label: entry.cleanName,
      accountProfileId: null,
      fiveHourMinPct: null,
      sevenDayMinPct: null,
    };
    updateTierSlots(tierId, [...slots, newSlot], `已加入 ${entry.cleanName}`);
    setAddingTierId(null);
    setPickerQuery("");
  };

  const handleResetRouting = async () => {
    try {
      const res = await fetch(`${apiBase}/api/model-lab/tier-routing/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: "{}",
      });
      if (res.ok) {
        const json = (await res.json()) as { config?: TierRoutingConfig };
        if (json.config?.domains) {
          setTierRouting(json.config);
          flashNotice("已恢复默认档位路由");
        }
      }
    } catch {
      // ignore
    }
  };

  const pickerModels = useMemo(() => {
    const term = pickerQuery.trim().toLowerCase();
    return models.filter((m) => {
      if (!term) return true;
      return (
        m.cleanName.toLowerCase().includes(term) ||
        m.model.toLowerCase().includes(term) ||
        m.vendor.toLowerCase().includes(term) ||
        m.engine.toLowerCase().includes(term)
      );
    });
  }, [models, pickerQuery]);

  return (
    <SwipeBackScreen onBack={onClose}>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          background: "#FFFFFF",
          color: "#18181B",
        }}
      >
        {/* Top Bar with Authentic iOS Safe Area */}
        <div
          className="tp-safe-top"
          style={{
            borderBottom: "0.5px solid #F0F0F2",
            background: "#FFFFFF",
          }}
        >
          <div
            style={{
              height: 48,
              padding: "0 16px 0 12px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
          <button
            type="button"
            onClick={onClose}
            style={{
              width: 34,
              height: 34,
              borderRadius: 999,
              border: "none",
              background: "#F4F4F5",
              color: "#18181B",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <ArrowLeft size={16} />
          </button>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <FlaskConical size={15} style={{ color: "#18181B" }} />
            <span style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.02em" }}>模型实验室</span>
          </div>

          <div style={{ minWidth: 34, display: "flex", justifyContent: "flex-end" }}>
            {savedNotice ? (
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: "#059669",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 2,
                  whiteSpace: "nowrap",
                }}
              >
                <Check size={11} />
                {savedNotice}
              </span>
            ) : tab === "routing" ? (
              <button
                type="button"
                onClick={() => void handleResetRouting()}
                title="重置默认"
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 999,
                  border: "none",
                  background: "#F4F4F5",
                  color: "#52525B",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <RotateCcw size={13.5} />
              </button>
            ) : null}
          </div>
          </div>
        </div>

        {/* Mode Segmented Bar */}
        <div style={{ padding: "10px 16px 8px" }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              padding: 3,
              borderRadius: 12,
              background: "#F4F4F5",
            }}
          >
            {(
              [
                { id: "ranking" as const, label: "模型排名", icon: Trophy },
                { id: "routing" as const, label: "档位路由", icon: SlidersHorizontal },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  style={{
                    height: 34,
                    borderRadius: 9,
                    border: "none",
                    background: active ? "#FFFFFF" : "transparent",
                    color: active ? "#18181B" : "#71717A",
                    fontSize: 13,
                    fontWeight: active ? 650 : 500,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    boxShadow: active ? "0 1px 3px rgba(15,23,42,0.08)" : "none",
                    cursor: "pointer",
                  }}
                >
                  <Icon size={13.5} />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Domain Category Strip (6 Domains aligned with Desktop RankingsOverlay) */}
        <div
          style={{
            padding: "2px 16px 10px",
            display: "flex",
            alignItems: "center",
            gap: 6,
            overflowX: "auto",
            WebkitOverflowScrolling: "touch",
            scrollbarWidth: "none",
          }}
        >
          {(tab === "ranking" ? RANKING_DOMAINS : ROUTING_DOMAINS).map((d) => {
            const active = tab === "ranking" ? rankDomain === d.id : routingDomain === d.id;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  if (tab === "ranking") setRankDomain(d.id as ScoreboardDomainId);
                  else setRoutingDomain(d.id as TierRoutingDomainId);
                }}
                style={{
                  height: 28,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: active ? "none" : "0.5px solid #E4E4E7",
                  background: active ? "#18181B" : "#FFFFFF",
                  color: active ? "#FFFFFF" : "#52525B",
                  fontSize: 12,
                  fontWeight: active ? 600 : 500,
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                  cursor: "pointer",
                }}
              >
                {d.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "4px 16px calc(24px + var(--safe-bottom, 16px))",
          }}
        >
          {loading ? (
            <div style={{ padding: "56px 0", textAlign: "center", color: "#A1A1AA" }}>
              <Loader2 size={20} className="tp-spin" />
            </div>
          ) : tab === "ranking" ? (
            /* ============================================================ */
            /* TAB 1: 6-DOMAIN MODEL RANKING (NO ELO, REAL DISPLAY NAMES)   */
            /* ============================================================ */
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "0 2px 4px",
                }}
              >
                <span style={{ fontSize: 11.5, color: "#71717A" }}>
                  共 {sortedModels.length} 个模型 · 优先级请在「档位路由」中配置
                </span>
                <button
                  type="button"
                  onClick={() => setOnlyConnected((v) => !v)}
                  style={{
                    height: 24,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "none",
                    background: onlyConnected ? "#18181B" : "#F4F4F5",
                    color: onlyConnected ? "#FFFFFF" : "#52525B",
                    fontSize: 11,
                    fontWeight: 550,
                    cursor: "pointer",
                  }}
                >
                  仅已连接
                </button>
              </div>

              {sortedModels.map((m, idx) => {
                const brand = resolveModelBrand(m.model, m.engine, m.vendor);
                return (
                  <div
                    key={m.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "10px 12px",
                      borderRadius: 14,
                      background: "#FFFFFF",
                      border: "0.5px solid #EFEFF2",
                      boxShadow: "0 1px 6px rgba(15,23,42,0.03)",
                    }}
                  >
                    <span
                      className="tp-tabular"
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 7,
                        background: idx < 3 ? "#18181B" : "#F4F4F5",
                        color: idx < 3 ? "#FFFFFF" : "#71717A",
                        fontSize: 11.5,
                        fontWeight: 700,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {idx + 1}
                    </span>

                    <span
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 8,
                        background: "#F7F7F9",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {brand ? <BrandLogoIcon brand={brand} size={16} /> : <FlaskConical size={14} />}
                    </span>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 600,
                            color: "#18181B",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {m.cleanName}
                        </span>
                        {m.connected && (
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 999,
                              background: "#22C55E",
                              flexShrink: 0,
                            }}
                          />
                        )}
                      </div>
                      <div style={{ fontSize: 11, color: "#A1A1AA", marginTop: 1 }}>
                        {m.vendor} · {m.engine}
                        {m.effortTier ? ` · ${m.effortTier}` : ""}
                      </div>
                    </div>

                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 550,
                        color: m.connected ? "#059669" : "#A1A1AA",
                        flexShrink: 0,
                      }}
                    >
                      {m.connected ? "已连接" : "未连接"}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            /* ============================================================ */
            /* TAB 2: T1–T4 MULTI-SLOT TIER ROUTING POOLS (DESKTOP-ALIGNED) */
            /* ============================================================ */
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ fontSize: 11.5, color: "#71717A", padding: "0 2px" }}>
                按住左侧手柄拖动排序 · 配额低于 {tierRouting.defaultThresholds?.fiveHourMinPct ?? 15}% 时自动降级至下一模型
              </div>

              {ROUTING_TIERS.map((tier) => {
                const { slots, inherited } = getSlotsForTier(tier.id);
                return (
                  <div
                    key={tier.id}
                    style={{
                      padding: 13,
                      borderRadius: 16,
                      background: "#FFFFFF",
                      border: "0.5px solid #EAEAEF",
                      boxShadow: "0 2px 10px rgba(15,23,42,0.035)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 9,
                    }}
                  >
                    {/* Tier Header */}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                        <span
                          style={{
                            padding: "2px 7px",
                            borderRadius: 6,
                            background: tier.badgeBg,
                            color: tier.badgeColor,
                            fontSize: 11,
                            fontWeight: 700,
                            flexShrink: 0,
                          }}
                        >
                          {tier.code} {tier.label}
                        </span>
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "#71717A",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {tier.hint}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setPickerQuery("");
                          setAddingTierId(tier.id);
                        }}
                        style={{
                          height: 24,
                          padding: "0 8px",
                          borderRadius: 999,
                          border: "none",
                          background: "#F4F4F5",
                          color: "#18181B",
                          fontSize: 11,
                          fontWeight: 600,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          flexShrink: 0,
                          cursor: "pointer",
                        }}
                      >
                        <Plus size={11.5} />
                        添加
                      </button>
                    </div>

                    {inherited && slots.length > 0 && (
                      <div style={{ fontSize: 10.5, color: "#A1A1AA" }}>
                        当前继承自「全局默认」，编辑后将独立覆盖本分类
                      </div>
                    )}

                    {/* Fallback Slots */}
                    {slots.length === 0 ? (
                      <div
                        style={{
                          padding: "12px 0",
                          textAlign: "center",
                          fontSize: 12,
                          color: "#A1A1AA",
                          borderRadius: 10,
                          background: "#FAFAFB",
                        }}
                      >
                        暂无备选模型，点击右上角添加
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6, position: "relative" }}>
                        {slots.map((slot, sIdx) => {
                          const matched = models.find((m) => m.model === slot.model);
                          const label = slot.label || matched?.cleanName || slot.model;
                          const brand = resolveModelBrand(slot.model, slot.engine, matched?.vendor);
                          const isThisDragging = dragState?.tierId === tier.id && dragState.fromIdx === sIdx;
                          const isSameTierDragging = dragState?.tierId === tier.id;
                          let shiftY = 0;
                          if (isSameTierDragging && dragState && !isThisDragging) {
                            if (dragState.fromIdx < dragState.toIdx && sIdx > dragState.fromIdx && sIdx <= dragState.toIdx) {
                              shiftY = -48;
                            } else if (dragState.fromIdx > dragState.toIdx && sIdx >= dragState.toIdx && sIdx < dragState.fromIdx) {
                              shiftY = 48;
                            }
                          }
                          return (
                            <div
                              key={slot.id}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                                height: 42,
                                padding: "0 10px",
                                borderRadius: 11,
                                background: isThisDragging ? "#FFFFFF" : "#FAFAFB",
                                boxShadow: isThisDragging ? "0 8px 24px rgba(15,23,42,0.14), inset 0 0 0 1px #18181B" : "none",
                                position: "relative",
                                zIndex: isThisDragging ? 20 : 1,
                                transform: isThisDragging
                                  ? `translate3d(0, ${dragState.offsetY}px, 0) scale(1.02)`
                                  : `translate3d(0, ${shiftY}px, 0)`,
                                transition: isThisDragging ? "box-shadow 140ms ease" : "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                                userSelect: "none",
                              }}
                            >
                              {/* Drag Handle (Touch & Pointer Reorder) */}
                              <div
                                onPointerDown={(e) => {
                                  e.preventDefault();
                                  e.currentTarget.setPointerCapture(e.pointerId);
                                  setDragState({
                                    tierId: tier.id,
                                    fromIdx: sIdx,
                                    toIdx: sIdx,
                                    startY: e.clientY,
                                    offsetY: 0,
                                  });
                                }}
                                onPointerMove={(e) => {
                                  if (!dragState || dragState.tierId !== tier.id || dragState.fromIdx !== sIdx) return;
                                  const dy = e.clientY - dragState.startY;
                                  const nextIdx = Math.max(0, Math.min(slots.length - 1, sIdx + Math.round(dy / 48)));
                                  setDragState({ ...dragState, offsetY: dy, toIdx: nextIdx });
                                }}
                                onPointerUp={(e) => {
                                  if (!dragState || dragState.tierId !== tier.id || dragState.fromIdx !== sIdx) return;
                                  try {
                                    e.currentTarget.releasePointerCapture(e.pointerId);
                                  } catch {
                                    // ignore
                                  }
                                  const { fromIdx, toIdx } = dragState;
                                  setDragState(null);
                                  handleReorderSlot(tier.id, fromIdx, toIdx);
                                }}
                                onPointerCancel={() => setDragState(null)}
                                style={{
                                  width: 24,
                                  height: 36,
                                  marginLeft: -4,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  color: isThisDragging ? "#18181B" : "#A1A1AA",
                                  touchAction: "none",
                                  cursor: "grab",
                                  flexShrink: 0,
                                }}
                              >
                                <GripVertical size={14} />
                              </div>

                              <span
                                className="tp-tabular"
                                style={{
                                  width: 18,
                                  height: 18,
                                  borderRadius: 999,
                                  background: sIdx === 0 ? "#18181B" : "#E4E4E7",
                                  color: sIdx === 0 ? "#FFFFFF" : "#52525B",
                                  fontSize: 10,
                                  fontWeight: 700,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  flexShrink: 0,
                                }}
                              >
                                {sIdx + 1}
                              </span>

                              {brand && <BrandLogoIcon brand={brand} size={14} />}

                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div
                                  style={{
                                    fontSize: 12.5,
                                    fontWeight: 600,
                                    color: "#18181B",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {label}
                                </div>
                                <div style={{ fontSize: 10, color: "#A1A1AA" }}>{slot.engine}</div>
                              </div>

                              <button
                                type="button"
                                onClick={() => handleRemoveSlot(tier.id, slot.id)}
                                aria-label="移除模型"
                                style={{
                                  width: 24,
                                  height: 24,
                                  borderRadius: 7,
                                  border: "none",
                                  background: "transparent",
                                  color: "#A1A1AA",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  cursor: "pointer",
                                  flexShrink: 0,
                                }}
                              >
                                <X size={13} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Add Model Slot Picker Sheet */}
        {addingTierId && (
          <div
            onClick={() => setAddingTierId(null)}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 80,
              background: "rgba(15, 23, 42, 0.32)",
              display: "flex",
              alignItems: "flex-end",
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: "100%",
                maxHeight: "74%",
                borderTopLeftRadius: 22,
                borderTopRightRadius: 22,
                background: "#FFFFFF",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
                paddingBottom: "var(--safe-bottom, 16px)",
              }}
            >
              <div
                style={{
                  padding: "14px 16px 10px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  borderBottom: "0.5px solid #F0F0F2",
                }}
              >
                <span style={{ fontSize: 14.5, fontWeight: 700 }}>
                  添加到 {ROUTING_TIERS.find((t) => t.id === addingTierId)?.code}{" "}
                  {ROUTING_TIERS.find((t) => t.id === addingTierId)?.label}
                </span>
                <button
                  type="button"
                  onClick={() => setAddingTierId(null)}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    border: "none",
                    background: "#F4F4F5",
                    color: "#52525B",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <X size={14} />
                </button>
              </div>

              <div style={{ padding: "10px 16px 8px" }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "0 11px",
                    height: 36,
                    borderRadius: 10,
                    background: "#F4F4F5",
                  }}
                >
                  <Search size={14} style={{ color: "#A1A1AA" }} />
                  <input
                    value={pickerQuery}
                    onChange={(e) => setPickerQuery(e.target.value)}
                    placeholder="搜索模型名称或厂商…"
                    style={{
                      flex: 1,
                      border: "none",
                      outline: "none",
                      background: "transparent",
                      fontSize: 13,
                      color: "#18181B",
                    }}
                  />
                </div>
              </div>

              <div style={{ flex: 1, overflowY: "auto", padding: "0 16px 12px" }}>
                {pickerModels.map((entry) => {
                  const brand = resolveModelBrand(entry.model, entry.engine, entry.vendor);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => handleAddSlot(addingTierId, entry)}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: "10px 6px",
                        border: "none",
                        borderBottom: "0.5px solid #F4F4F5",
                        background: "transparent",
                        textAlign: "left",
                        cursor: "pointer",
                      }}
                    >
                      <span
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: 8,
                          background: "#F7F7F9",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        {brand ? <BrandLogoIcon brand={brand} size={15} /> : <FlaskConical size={13} />}
                      </span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}>
                          {entry.cleanName}
                        </div>
                        <div style={{ fontSize: 11, color: "#A1A1AA" }}>
                          {entry.vendor} · {entry.engine}
                          {entry.connected ? " · 已连接" : ""}
                        </div>
                      </div>
                      <Plus size={15} style={{ color: "#71717A" }} />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </SwipeBackScreen>
  );
}
