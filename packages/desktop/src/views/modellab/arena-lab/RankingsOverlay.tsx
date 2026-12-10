import React, { useMemo, useState } from "react";
import { BrandLogo } from "../../studio/BrandLogo.tsx";
import { ArrowLeft, Check, CheckCircle2, GripVertical, Plus, RotateCcw, Search, X } from "lucide-react";
import {
  cleanModelDisplayName,
  computeArenaModelStats,
  resetTierRoutingConfig,
  resolveBrandSlug,
  saveDomainPrefs,
  saveTierRoutingConfig,
  SCOREBOARD_DOMAINS,
  sortModelsForDomain,
  tierBadgeMeta,
  vendorBadgeMeta,
} from "./data";
import type {
  ArenaSession,
  ModelBenchmarkEntry,
  ModelDomainPrefs,
  ScoreboardDomainId,
  TierId,
  TierRoutingConfig,
  TierRoutingDomainId,
  TierSlot,
} from "./types";

const AA_MAX = 82;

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
  { id: "flagship", code: "T1", label: "旗舰", hint: "高难架构与深度推理", badgeColor: "#b45309", badgeBg: "#fef3c7" },
  { id: "sub_flagship", code: "T2", label: "次旗舰", hint: "高复杂度开发与评审", badgeColor: "#0369a1", badgeBg: "#e0f2fe" },
  { id: "mainstream", code: "T3", label: "主力", hint: "日常编码与中长对话", badgeColor: "#047857", badgeBg: "#d1fae5" },
  { id: "value", code: "T4", label: "性价比", hint: "轻量问答与高频自动化", badgeColor: "#6d28d9", badgeBg: "#ede9fe" },
];

export function RankingsOverlay({
  models,
  sessions = [],
  domainPrefs,
  tierRouting,
  onDomainPrefsChange,
  onTierRoutingChange,
  onClose,
}: {
  models: ModelBenchmarkEntry[];
  sessions?: ArenaSession[];
  domainPrefs: ModelDomainPrefs;
  tierRouting: TierRoutingConfig;
  onDomainPrefsChange: (next: ModelDomainPrefs) => void;
  onTierRoutingChange: (next: TierRoutingConfig) => void;
  onClose: () => void;
}) {
  const [activeTab, setActiveTab] = useState<"rankings" | "routing">("rankings");
  const [domain, setDomain] = useState<ScoreboardDomainId>("overall");
  const [routingDomain, setRoutingDomain] = useState<TierRoutingDomainId>("default");
  const [q, setQ] = useState("");
  const [onlyConnected, setOnlyConnected] = useState(false);

  // Drag state for Rankings tab
  const [dragRankModel, setDragRankModel] = useState<string | null>(null);
  const [dropRankModel, setDropRankModel] = useState<string | null>(null);

  // Drag state for Tier Routing tab (supports both intra-tier and cross-tier drag!)
  const [dragSlot, setDragSlot] = useState<{ tierId: TierId; slotId: string } | null>(null);
  const [dropSlotTarget, setDropSlotTarget] = useState<{ tierId: TierId; slotId?: string } | null>(null);

  const [addingTierId, setAddingTierId] = useState<TierId | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [syncStatus, setSyncStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");

  const fullDomainSorted = useMemo(
    () => sortModelsForDomain(models, domain, domainPrefs),
    [models, domain, domainPrefs],
  );

  const localArenaStats = useMemo(() => computeArenaModelStats(sessions), [sessions]);
  const rankedMatchCount = useMemo(
    () => sessions.filter((s) => s.phase === "revealed" && s.excludeFromRanking !== true).length,
    [sessions],
  );

  const sorted = useMemo(() => {
    const term = q.trim().toLowerCase();
    return fullDomainSorted.filter((m) => {
      if (onlyConnected && !m.connected) return false;
      if (!term) return true;
      return (
        m.displayName.toLowerCase().includes(term) ||
        m.model.toLowerCase().includes(term) ||
        (m.vendor ?? "").toLowerCase().includes(term) ||
        m.engine.toLowerCase().includes(term)
      );
    });
  }, [fullDomainSorted, q, onlyConnected]);

  const canDragRankings = !q.trim() && !onlyConnected;
  const top3 = sorted.slice(0, 3);
  const activeRoutingMap = tierRouting.domains[routingDomain] ?? {};
  const defaultRoutingMap = tierRouting.domains.default ?? {};
  const default5h = tierRouting.defaultThresholds?.fiveHourMinPct ?? 15;
  const default7d = tierRouting.defaultThresholds?.sevenDayMinPct ?? 10;

  const flashSaved = () => {
    setSyncStatus("saved");
    window.setTimeout(() => setSyncStatus((cur) => (cur === "saved" ? "idle" : cur)), 1600);
  };

  // Persist dragged ranking order to /api/model-lab/domain-prefs
  const handleDropRanking = async (targetModelSlug: string) => {
    if (!dragRankModel || dragRankModel === targetModelSlug) {
      setDragRankModel(null);
      setDropRankModel(null);
      return;
    }
    const order = fullDomainSorted.map((m) => m.model);
    const fromIdx = order.indexOf(dragRankModel);
    const toIdx = order.indexOf(targetModelSlug);
    if (fromIdx === -1 || toIdx === -1) {
      setDragRankModel(null);
      setDropRankModel(null);
      return;
    }
    const [moved] = order.splice(fromIdx, 1);
    order.splice(toIdx, 0, moved!);

    const nextPrefs: ModelDomainPrefs = {
      ...domainPrefs,
      customOrder: {
        ...(domainPrefs.customOrder ?? {}),
        [domain]: order,
      },
    };
    onDomainPrefsChange(nextPrefs);
    setDragRankModel(null);
    setDropRankModel(null);
    setSyncStatus("saving");
    const ok = await saveDomainPrefs(nextPrefs);
    if (ok) flashSaved();
    else setSyncStatus("error");
  };

  const persistRouting = async (next: TierRoutingConfig) => {
    onTierRoutingChange(next);
    setSyncStatus("saving");
    const res = await saveTierRoutingConfig(next);
    if (res.ok) {
      if (res.config) onTierRoutingChange(res.config);
      flashSaved();
    } else {
      setSyncStatus("error");
    }
  };

  const getEffectiveSlots = (tierId: TierId): TierSlot[] => {
    const custom = activeRoutingMap[tierId];
    if (custom && custom.length > 0) return custom;
    return defaultRoutingMap[tierId] ?? [];
  };

  const updateDomainTiers = (patch: Partial<Record<TierId, TierSlot[]>>) => {
    const nextConfig: TierRoutingConfig = {
      ...tierRouting,
      updatedAt: Date.now(),
      domains: {
        ...tierRouting.domains,
        [routingDomain]: {
          ...(tierRouting.domains[routingDomain] ?? {}),
          ...patch,
        },
      },
    };
    void persistRouting(nextConfig);
  };

  // Drag-and-drop inside a tier OR across tiers!
  const handleDropSlot = (targetTierId: TierId, targetSlotId?: string) => {
    if (!dragSlot) return;
    const { tierId: sourceTierId, slotId: sourceSlotId } = dragSlot;
    setDragSlot(null);
    setDropSlotTarget(null);

    if (sourceTierId === targetTierId) {
      if (!targetSlotId || sourceSlotId === targetSlotId) return;
      const list = [...getEffectiveSlots(sourceTierId)];
      const fromIdx = list.findIndex((s) => s.id === sourceSlotId);
      const toIdx = list.findIndex((s) => s.id === targetSlotId);
      if (fromIdx === -1 || toIdx === -1) return;
      const [moved] = list.splice(fromIdx, 1);
      list.splice(toIdx, 0, moved!);
      updateDomainTiers({ [sourceTierId]: list });
      return;
    }

    // Cross-tier move!
    const sourceList = [...getEffectiveSlots(sourceTierId)];
    const fromIdx = sourceList.findIndex((s) => s.id === sourceSlotId);
    if (fromIdx === -1) return;
    const [moved] = sourceList.splice(fromIdx, 1);
    const targetList = [...getEffectiveSlots(targetTierId)].filter(
      (s) => s.model.toLowerCase() !== moved!.model.toLowerCase(),
    );
    const relocated: TierSlot = {
      ...moved!,
      id: `tier_${routingDomain}_${targetTierId}_${Date.now()}_${moved!.model.replace(/[^a-zA-Z0-9_]/g, "_")}`,
    };
    if (targetSlotId) {
      const toIdx = targetList.findIndex((s) => s.id === targetSlotId);
      if (toIdx >= 0) targetList.splice(toIdx, 0, relocated);
      else targetList.push(relocated);
    } else {
      targetList.push(relocated);
    }
    updateDomainTiers({
      [sourceTierId]: sourceList,
      [targetTierId]: targetList,
    });
  };

  const handleRemoveSlot = (tierId: TierId, slotId: string) => {
    const list = getEffectiveSlots(tierId).filter((s) => s.id !== slotId);
    updateDomainTiers({ [tierId]: list });
  };

  const handleAddModelToTier = (tierId: TierId, m: ModelBenchmarkEntry) => {
    const list = [...getEffectiveSlots(tierId)];
    const newSlot: TierSlot = {
      id: `tier_${routingDomain}_${tierId}_${Date.now()}_${m.model.replace(/[^a-zA-Z0-9_]/g, "_")}`,
      engine: m.engine,
      model: m.model,
      label: m.displayName,
      accountProfileId: null,
      fiveHourMinPct: null,
      sevenDayMinPct: null,
    };
    list.push(newSlot);
    updateDomainTiers({ [tierId]: list });
    setAddingTierId(null);
    setPickerQuery("");
  };

  const handleResetRouting = async () => {
    setSyncStatus("saving");
    const res = await resetTierRoutingConfig();
    if (res.ok && res.config) {
      onTierRoutingChange(res.config);
      flashSaved();
    } else {
      setSyncStatus("error");
    }
  };

  return (
    <div
      style={{
        position: "relative",
        zIndex: 20,
        flex: 1,
        minHeight: 0,
        width: "100%",
        background: "transparent",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        padding: "16px 24px 20px",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          width: "min(960px, 100%)",
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          gap: 12,
          overflow: "hidden",
        }}
      >
        {/* Floating Translucent Top Bar directly over the original ambient background */}
        <div
          style={{
            padding: "10px 16px",
            borderRadius: 18,
            background: "rgba(255, 255, 255, 0.84)",
            backdropFilter: "blur(16px)",
            WebkitBackdropFilter: "blur(16px)",
            border: "1px solid rgba(15, 23, 42, 0.08)",
            boxShadow: "0 8px 28px rgba(15, 23, 42, 0.05)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                height: 32,
                padding: "0 12px",
                borderRadius: 999,
                border: "1px solid rgba(15, 23, 42, 0.09)",
                background: "rgba(255, 255, 255, 0.92)",
                color: "#18181b",
                fontSize: 12.5,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
              }}
            >
              <ArrowLeft size={13.5} />
              <span>返回大厅</span>
            </button>

            <div style={{ display: "inline-flex", padding: 3, borderRadius: 999, background: "rgba(244, 244, 245, 0.9)" }}>
              {(
                [
                  { id: "rankings" as const, label: "模型排名" },
                  { id: "routing" as const, label: "档位路由" },
                ] as const
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    style={{
                      height: 30,
                      padding: "0 14px",
                      borderRadius: 999,
                      border: "none",
                      background: active ? "#ffffff" : "transparent",
                      color: active ? "#18181b" : "#71717a",
                      boxShadow: active ? "0 1px 3px rgba(15, 23, 42, 0.08)" : "none",
                      fontSize: 13,
                      fontWeight: active ? 650 : 500,
                      cursor: "pointer",
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <span style={{ fontSize: 12, color: "#71717a", display: "inline-flex", alignItems: "center", gap: 5 }}>
              {syncStatus === "saving" ? (
                "正在同步…"
              ) : syncStatus === "saved" ? (
                <span style={{ color: "#10b981", display: "inline-flex", alignItems: "center", gap: 3 }}>
                  <Check size={12} /> 已同步到本机 3pace
                </span>
              ) : activeTab === "rankings" ? (
                `${sorted.length} 个模型${rankedMatchCount > 0 ? ` · 已计入 ${rankedMatchCount} 场实测` : ""} · 支持拖拽微调顺位`
              ) : (
                `支持同档/跨档拖拽 · 底线 5h ≥ ${default5h}% · 7d ≥ ${default7d}%`
              )}
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            style={{
              width: 30,
              height: 30,
              borderRadius: 999,
              border: "1px solid rgba(15, 23, 42, 0.08)",
              background: "rgba(255, 255, 255, 0.9)",
              color: "#71717a",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <X size={14} />
          </button>
        </div>

        {/* Translucent Content Surface floating directly over the original ambient background */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            borderRadius: 20,
            background: "rgba(255, 255, 255, 0.78)",
            backdropFilter: "blur(14px)",
            WebkitBackdropFilter: "blur(14px)",
            border: "1px solid rgba(15, 23, 42, 0.07)",
            boxShadow: "0 12px 36px rgba(15, 23, 42, 0.04)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >

        {activeTab === "rankings" ? (
          <>
            <div
              style={{
                padding: "11px 24px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
                borderBottom: "1px solid rgba(15, 23, 42, 0.05)",
              }}
            >
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                {SCOREBOARD_DOMAINS.map((d) => {
                  const active = domain === d.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setDomain(d.id)}
                      style={{
                        height: 28,
                        padding: "0 11px",
                        borderRadius: 999,
                        border: "none",
                        background: active ? "#18181b" : "transparent",
                        color: active ? "#ffffff" : "#71717a",
                        fontSize: 12,
                        fontWeight: active ? 600 : 500,
                        cursor: "pointer",
                      }}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  onClick={() => setOnlyConnected((v) => !v)}
                  style={{
                    height: 28,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: onlyConnected ? "1px solid #18181b" : "1px solid rgba(15, 23, 42, 0.08)",
                    background: onlyConnected ? "#18181b" : "#ffffff",
                    color: onlyConnected ? "#ffffff" : "#71717a",
                    fontSize: 11.5,
                    fontWeight: 500,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    cursor: "pointer",
                  }}
                >
                  <CheckCircle2 size={11.5} />
                  <span>已接入</span>
                </button>

                <div
                  style={{
                    height: 28,
                    width: 165,
                    borderRadius: 999,
                    border: "1px solid rgba(15, 23, 42, 0.08)",
                    background: "#fafafa",
                    padding: "0 10px",
                    display: "flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <Search size={12.5} style={{ color: "#a1a1aa" }} />
                  <input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="搜索模型…"
                    style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", color: "#18181b", fontSize: 12, outline: "none" }}
                  />
                </div>
              </div>
            </div>

            <div className="scroll-thin" style={{ flex: 1, overflowY: "auto", padding: "18px 24px 24px" }}>
              {top3.length > 0 && !q.trim() && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: `repeat(${top3.length}, minmax(0, 1fr))`,
                    gap: 10,
                    marginBottom: 16,
                  }}
                >
                  {top3.map((entry, idx) => {
                    const tier = tierBadgeMeta(entry.priceTier);
                    const vendor = vendorBadgeMeta(entry.vendor || entry.engine);
                    const score = entry.aaIntelligence ?? entry.aaCoding ?? 0;
                    return (
                      <div
                        key={entry.id}
                        style={{
                          padding: "14px 16px",
                          borderRadius: 16,
                          background: idx === 0 ? "#fafafa" : "#ffffff",
                          border: idx === 0 ? "1px solid rgba(24, 24, 27, 0.16)" : "1px solid rgba(15, 23, 42, 0.07)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <span style={{ fontSize: 11.5, fontWeight: 750, color: idx === 0 ? "#18181b" : "#a1a1aa" }}>
                            #{idx + 1}
                          </span>
                          <span style={{ fontSize: 10, fontWeight: 600, padding: "1px 6px", borderRadius: 6, color: tier.color, background: tier.bg }}>
                            {tier.code} {tier.label}
                          </span>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                          <BrandLogo
                            slug={resolveBrandSlug(entry.model, entry.engine, entry.vendor)}
                            name={entry.displayName}
                            size={18}
                            iconSize={15}
                            bare
                          />
                          <div style={{ fontSize: 14, fontWeight: 700, color: "#18181b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {cleanModelDisplayName(entry.displayName)}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginTop: 2 }}>
                          <span style={{ fontSize: 11, color: "#a1a1aa" }}>{vendor.label}</span>
                          <span style={{ fontSize: 20, fontWeight: 800, color: "#18181b", letterSpacing: "-0.02em" }}>
                            {score > 0 ? score : "—"}
                            <span style={{ fontSize: 10, fontWeight: 500, color: "#a1a1aa", marginLeft: 3 }}>AA</span>
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Draggable Hairline Leaderboard */}
              <div
                style={{
                  borderRadius: 14,
                  border: "1px solid rgba(15, 23, 42, 0.07)",
                  overflow: "hidden",
                  background: "#ffffff",
                }}
              >
                {sorted.map((entry, idx) => {
                  const vendor = vendorBadgeMeta(entry.vendor || entry.engine);
                  const tier = tierBadgeMeta(entry.priceTier);
                  const score = entry.aaIntelligence ?? entry.aaCoding ?? 0;
                  const pct = Math.min(100, Math.round((score / AA_MAX) * 100));
                  const isDragging = dragRankModel === entry.model;
                  const isDropTarget = dropRankModel === entry.model && dragRankModel !== entry.model;
                  return (
                    <div
                      key={entry.id}
                      draggable={canDragRankings}
                      onDragStart={(e) => {
                        if (!canDragRankings) return;
                        setDragRankModel(entry.model);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragOver={(e) => {
                        if (!canDragRankings || !dragRankModel) return;
                        e.preventDefault();
                        if (dropRankModel !== entry.model) setDropRankModel(entry.model);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        void handleDropRanking(entry.model);
                      }}
                      onDragEnd={() => {
                        setDragRankModel(null);
                        setDropRankModel(null);
                      }}
                      className={`drag-row ${isDragging ? "is-dragging" : ""} ${isDropTarget ? "is-drop-target" : ""}`}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: "11px 16px",
                        borderTop: idx === 0 ? "none" : "1px solid rgba(15, 23, 42, 0.05)",
                        cursor: canDragRankings ? "grab" : "default",
                      }}
                    >
                      {canDragRankings && (
                        <GripVertical size={13} style={{ color: "#d4d4d8", flexShrink: 0 }} />
                      )}
                      <span
                        style={{
                          width: 22,
                          fontSize: 12,
                          fontWeight: idx < 3 ? 750 : 500,
                          color: idx < 3 ? "#18181b" : "#a1a1aa",
                          textAlign: "center",
                          flexShrink: 0,
                        }}
                      >
                        {idx + 1}
                      </span>

                      <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 8 }}>
                        <BrandLogo
                          slug={resolveBrandSlug(entry.model, entry.engine, entry.vendor)}
                          name={entry.displayName}
                          size={18}
                          iconSize={15}
                          bare
                        />
                        <span style={{ fontSize: 13.5, fontWeight: 600, color: "#18181b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {cleanModelDisplayName(entry.displayName)}
                        </span>
                        <span style={{ fontSize: 10.5, color: "#a1a1aa", flexShrink: 0 }}>
                          {vendor.label}
                        </span>
                        <span style={{ fontSize: 10, fontWeight: 600, padding: "1px 6px", borderRadius: 5, color: tier.color, background: tier.bg, flexShrink: 0 }}>
                          {tier.code}
                        </span>
                        {entry.connected && (
                          <span style={{ width: 6, height: 6, borderRadius: 999, background: "#10b981", flexShrink: 0 }} title="已接入" />
                        )}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11.5, color: "#a1a1aa", flexShrink: 0 }}>
                        {(() => {
                          const stat = localArenaStats.get(entry.model.toLowerCase());
                          if (!stat || stat.matches === 0) return null;
                          return (
                            <span
                              title={`本机计分实测 ${stat.matches} 场 · 胜出 ${stat.wins} 场${stat.avgScore !== null ? ` · 均分 ${stat.avgScore}` : ""}`}
                              style={{
                                fontSize: 10.5,
                                fontWeight: 600,
                                padding: "1px 7px",
                                borderRadius: 999,
                                background: "#f4f4f5",
                                color: "#3f3f46",
                              }}
                            >
                              实测 {stat.matches}场{stat.avgScore !== null ? ` · ${stat.avgScore}分` : ""}
                            </span>
                          );
                        })()}
                        {entry.contextWindow && <span>{entry.contextWindow}</span>}
                        {typeof entry.pricePer1MUsd === "number" && entry.pricePer1MUsd > 0 && (
                          <span>${entry.pricePer1MUsd}/1M</span>
                        )}
                      </div>

                      <div style={{ width: 104, display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                        <div style={{ flex: 1, height: 4, borderRadius: 999, background: "#f4f4f5", overflow: "hidden" }}>
                          <div
                            style={{
                              width: `${Math.max(4, pct)}%`,
                              height: "100%",
                              borderRadius: 999,
                              background: idx < 3 ? "#18181b" : "#a1a1aa",
                            }}
                          />
                        </div>
                        <span style={{ width: 22, textAlign: "right", fontSize: 12.5, fontWeight: 750, color: "#18181b" }}>
                          {score > 0 ? score : "—"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <>
            <div
              style={{
                padding: "11px 24px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
                borderBottom: "1px solid rgba(15, 23, 42, 0.05)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                {ROUTING_DOMAINS.map((d) => {
                  const active = routingDomain === d.id;
                  const hasOverride = d.id !== "default" && Object.keys(tierRouting.domains[d.id] ?? {}).length > 0;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => {
                        setRoutingDomain(d.id);
                        setAddingTierId(null);
                      }}
                      style={{
                        height: 28,
                        padding: "0 11px",
                        borderRadius: 999,
                        border: "none",
                        background: active ? "#18181b" : "transparent",
                        color: active ? "#ffffff" : "#71717a",
                        fontSize: 12,
                        fontWeight: active ? 600 : 500,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        cursor: "pointer",
                      }}
                    >
                      <span>{d.label}</span>
                      {hasOverride && (
                        <span style={{ width: 5, height: 5, borderRadius: 999, background: active ? "#34d399" : "#10b981" }} />
                      )}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => void handleResetRouting()}
                style={{
                  height: 28,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "1px solid rgba(15, 23, 42, 0.08)",
                  background: "#fafafa",
                  color: "#71717a",
                  fontSize: 11.5,
                  fontWeight: 500,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  cursor: "pointer",
                }}
              >
                <RotateCcw size={11} />
                <span>恢复默认</span>
              </button>
            </div>

            {/* Drag-and-Drop 2x2 Tier Routing Grid (intra-tier + cross-tier!) */}
            <div
              className="scroll-thin"
              style={{
                flex: 1,
                overflowY: "auto",
                padding: "18px 24px 24px",
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
                gap: 12,
                alignContent: "start",
              }}
            >
              {ROUTING_TIERS.map((tier) => {
                const custom = activeRoutingMap[tier.id];
                const inherited = routingDomain !== "default" && (!custom || custom.length === 0);
                const slots = getEffectiveSlots(tier.id);
                const isAdding = addingTierId === tier.id;
                const isCardDropZone =
                  dropSlotTarget?.tierId === tier.id &&
                  !dropSlotTarget.slotId &&
                  dragSlot &&
                  dragSlot.tierId !== tier.id;
                const existingModelIds = new Set(slots.map((s) => s.model.toLowerCase()));
                const candidateModels = models.filter((m) => {
                  if (existingModelIds.has(m.model.toLowerCase())) return false;
                  const term = pickerQuery.trim().toLowerCase();
                  if (!term) return true;
                  return (
                    m.displayName.toLowerCase().includes(term) ||
                    m.model.toLowerCase().includes(term) ||
                    (m.vendor ?? "").toLowerCase().includes(term)
                  );
                });

                return (
                  <div
                    key={tier.id}
                    onDragOver={(e) => {
                      if (!dragSlot) return;
                      e.preventDefault();
                      if (!dropSlotTarget || dropSlotTarget.tierId !== tier.id) {
                        setDropSlotTarget({ tierId: tier.id });
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropSlot(tier.id);
                    }}
                    style={{
                      borderRadius: 16,
                      border: isCardDropZone ? "1.5px solid #18181b" : "1px solid rgba(15, 23, 42, 0.08)",
                      background: isCardDropZone ? "#fafafa" : "#ffffff",
                      padding: 15,
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                      transition: "border-color 0.14s ease, background 0.14s ease",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 750,
                            padding: "2px 7px",
                            borderRadius: 6,
                            color: tier.badgeColor,
                            background: tier.badgeBg,
                          }}
                        >
                          {tier.code}
                        </span>
                        <span style={{ fontSize: 14, fontWeight: 700, color: "#18181b" }}>{tier.label}</span>
                        <span style={{ fontSize: 11.5, color: "#a1a1aa" }}>{tier.hint}</span>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {inherited && <span style={{ fontSize: 10.5, color: "#a1a1aa" }}>继承全局</span>}
                        <button
                          type="button"
                          onClick={() => {
                            setAddingTierId(isAdding ? null : tier.id);
                            setPickerQuery("");
                          }}
                          style={{
                            height: 24,
                            padding: "0 8px",
                            borderRadius: 999,
                            border: "1px solid rgba(15, 23, 42, 0.1)",
                            background: isAdding ? "#18181b" : "#fafafa",
                            color: isAdding ? "#ffffff" : "#18181b",
                            fontSize: 11,
                            fontWeight: 600,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                            cursor: "pointer",
                          }}
                        >
                          <Plus size={11} />
                          <span>添加</span>
                        </button>
                      </div>
                    </div>

                    {isAdding && (
                      <div
                        style={{
                          padding: 10,
                          borderRadius: 12,
                          background: "#fafafa",
                          border: "1px solid rgba(15, 23, 42, 0.08)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            height: 28,
                            borderRadius: 999,
                            border: "1px solid rgba(15, 23, 42, 0.08)",
                            background: "#ffffff",
                            padding: "0 10px",
                            display: "flex",
                            alignItems: "center",
                            gap: 5,
                          }}
                        >
                          <Search size={12} style={{ color: "#a1a1aa" }} />
                          <input
                            value={pickerQuery}
                            onChange={(e) => setPickerQuery(e.target.value)}
                            placeholder="搜索要加入的模型…"
                            autoFocus
                            style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", color: "#18181b", fontSize: 11.5, outline: "none" }}
                          />
                        </div>
                        <div className="scroll-thin" style={{ maxHeight: 150, overflowY: "auto", display: "flex", flexDirection: "column", gap: 3 }}>
                          {candidateModels.slice(0, 14).map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => handleAddModelToTier(tier.id, m)}
                              style={{
                                width: "100%",
                                padding: "6px 8px",
                                borderRadius: 8,
                                border: "none",
                                background: "transparent",
                                color: "#18181b",
                                fontSize: 12,
                                textAlign: "left",
                                cursor: "pointer",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                              }}
                              onMouseEnter={(e) => {
                                e.currentTarget.style.background = "#ffffff";
                              }}
                              onMouseLeave={(e) => {
                                e.currentTarget.style.background = "transparent";
                              }}
                            >
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0, overflow: "hidden" }}>
                                <BrandLogo
                                  slug={resolveBrandSlug(m.model, m.engine, m.vendor)}
                                  name={m.displayName}
                                  size={16}
                                  iconSize={13}
                                  bare
                                />
                                <span style={{ fontWeight: 550, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {cleanModelDisplayName(m.displayName)}
                                </span>
                              </span>
                              <span style={{ fontSize: 10.5, color: "#a1a1aa", flexShrink: 0, marginLeft: 8 }}>
                                {vendorBadgeMeta(m.vendor || m.engine).label}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {slots.length === 0 ? (
                      <div style={{ padding: "14px 0", fontSize: 12, color: "#a1a1aa", textAlign: "center" }}>
                        拖入模型或点击右上角「添加」
                      </div>
                    ) : (
                      <div
                        style={{
                          borderRadius: 12,
                          border: "1px solid rgba(15, 23, 42, 0.055)",
                          overflow: "hidden",
                        }}
                      >
                        {slots.map((slot, idx) => {
                          const vendor = vendorBadgeMeta(slot.engine);
                          const isDragging = dragSlot?.tierId === tier.id && dragSlot.slotId === slot.id;
                          const isDropTarget =
                            dropSlotTarget?.tierId === tier.id &&
                            dropSlotTarget.slotId === slot.id &&
                            !isDragging;
                          return (
                            <div
                              key={slot.id}
                              draggable
                              onDragStart={(e) => {
                                setDragSlot({ tierId: tier.id, slotId: slot.id });
                                e.dataTransfer.effectAllowed = "move";
                              }}
                              onDragOver={(e) => {
                                if (!dragSlot) return;
                                e.preventDefault();
                                e.stopPropagation();
                                if (dropSlotTarget?.tierId !== tier.id || dropSlotTarget.slotId !== slot.id) {
                                  setDropSlotTarget({ tierId: tier.id, slotId: slot.id });
                                }
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleDropSlot(tier.id, slot.id);
                              }}
                              onDragEnd={() => {
                                setDragSlot(null);
                                setDropSlotTarget(null);
                              }}
                              className={`drag-row ${isDragging ? "is-dragging" : ""} ${isDropTarget ? "is-drop-target" : ""}`}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                                padding: "8px 10px",
                                borderTop: idx === 0 ? "none" : "1px solid rgba(15, 23, 42, 0.045)",
                                background: idx === 0 ? "#fafafa" : "#ffffff",
                                cursor: "grab",
                              }}
                            >
                              <GripVertical size={12.5} style={{ color: "#d4d4d8", flexShrink: 0 }} />
                              <span
                                style={{
                                  width: 16,
                                  fontSize: 11.5,
                                  fontWeight: idx === 0 ? 750 : 500,
                                  color: idx === 0 ? "#18181b" : "#a1a1aa",
                                  textAlign: "center",
                                  flexShrink: 0,
                                }}
                              >
                                {idx + 1}
                              </span>
                              <BrandLogo
                                slug={resolveBrandSlug(slot.model, slot.engine)}
                                name={slot.label || slot.model}
                                size={16}
                                iconSize={13}
                                bare
                              />
                              <span
                                style={{
                                  flex: 1,
                                  fontSize: 12.5,
                                  fontWeight: idx === 0 ? 650 : 500,
                                  color: "#18181b",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {cleanModelDisplayName(slot.label || slot.model)}
                              </span>
                              <span style={{ fontSize: 10.5, color: "#a1a1aa", flexShrink: 0 }}>
                                {vendor.label}
                              </span>
                              {idx === 0 && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    fontWeight: 600,
                                    padding: "1px 6px",
                                    borderRadius: 999,
                                    background: "#18181b",
                                    color: "#ffffff",
                                    flexShrink: 0,
                                  }}
                                >
                                  首发
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveSlot(tier.id, slot.id);
                                }}
                                title="移除"
                                style={{
                                  width: 20,
                                  height: 20,
                                  borderRadius: 6,
                                  border: "none",
                                  background: "transparent",
                                  color: "#c4c4cc",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  cursor: "pointer",
                                  flexShrink: 0,
                                }}
                              >
                                <X size={12} />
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
          </>
        )}
        </div>
      </div>
    </div>
  );
}
