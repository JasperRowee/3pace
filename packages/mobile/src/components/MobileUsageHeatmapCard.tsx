import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UsageHeatmapDay, UsageHeatmapResponse } from "@3pace/shared";
import { X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { BrandLogoIcon, brandDisplayName, engineToBrand } from "../lib/brandModels.tsx";
import { useMobileI18n } from "../lib/i18n.tsx";

type HeatmapTierLevel = 0 | 1 | 2 | 3 | 4 | 5;

function formatCompactTokens(n: number, isZh: boolean): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (isZh) {
    if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(n >= 10_000_000_000 ? 1 : 2)}亿`;
    if (n >= 10_000) return `${(n / 10_000).toFixed(n >= 1_000_000 ? 0 : 1)}万`;
    return String(Math.round(n));
  }
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function getFixedTierLevel(effectiveTokens: number): HeatmapTierLevel {
  if (!Number.isFinite(effectiveTokens) || effectiveTokens <= 0) return 0;
  if (effectiveTokens < 100_000) return 1; // <10万
  if (effectiveTokens < 1_000_000) return 2; // 10万~100万
  if (effectiveTokens < 5_000_000) return 3; // 100万~500万
  if (effectiveTokens < 20_000_000) return 4; // 500万~2000万
  return 5; // >2000万
}

const TIER_LABELS_ZH: Record<HeatmapTierLevel, string> = {
  0: "0",
  1: "<10万",
  2: "10万~100万",
  3: "100万~500万",
  4: "500万~2000万",
  5: ">2000万",
};

const TIER_LABELS_EN: Record<HeatmapTierLevel, string> = {
  0: "0",
  1: "<100K",
  2: "100K–1M",
  3: "1M–5M",
  4: "5M–20M",
  5: ">20M",
};

function formatCacheRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0%";
  const pct = rate <= 1 ? rate * 100 : rate;
  return `${Math.min(100, Math.round(pct))}%`;
}

function formatUsdCost(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}

function getEffectiveTokensForDay(day: UsageHeatmapDay): number {
  if (typeof day.effectiveTokens === "number" && Number.isFinite(day.effectiveTokens)) {
    return Math.max(0, day.effectiveTokens);
  }
  const io = (day.inputTokens ?? 0) + (day.outputTokens ?? 0);
  if (io > 0) return io;
  return Math.max(0, (day.totalTokens ?? 0) - (day.cacheReadTokens ?? 0));
}

function getProviderLabel(raw: string): string {
  const brand = engineToBrand(raw);
  if (brand) return brandDisplayName(brand);
  return raw;
}

function getLevelFill(level: HeatmapTierLevel): string {
  switch (level) {
    case 0:
      return "var(--m-subtle)";
    case 1:
      return "color-mix(in srgb, var(--m-ink) 16%, var(--m-subtle))";
    case 2:
      return "color-mix(in srgb, var(--m-ink) 34%, var(--m-subtle))";
    case 3:
      return "color-mix(in srgb, var(--m-ink) 54%, var(--m-subtle))";
    case 4:
      return "color-mix(in srgb, var(--m-ink) 76%, var(--m-subtle))";
    case 5:
      return "var(--m-ink)";
  }
}

export interface MobileUsageHeatmapCardProps {
  api?: MobileApiClient;
  refreshSignal?: number;
  provider?: string | null;
  providerLabel?: string | null;
  title?: string;
  fixedScope?: "all" | "3pace";
  onSelectProvider?: (provider: { key: string; label: string } | null) => void;
  onClearProvider?: () => void;
}

export function MobileUsageHeatmapCard({
  api,
  refreshSignal = 0,
  provider = null,
  providerLabel = null,
  title,
  fixedScope,
  onSelectProvider,
  onClearProvider,
}: MobileUsageHeatmapCardProps) {
  const { locale } = useMobileI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const tierLabels = isZh ? TIER_LABELS_ZH : TIER_LABELS_EN;
  const [scope, setScope] = useState<"all" | "3pace">(fixedScope ?? "3pace");
  const effectiveScope = fixedScope ?? scope;
  const normalizedProvider = provider?.trim() || null;
  const cacheKey = `3pace-mobile-heatmap-v1:${effectiveScope}:${normalizedProvider ?? "all"}`;
  const [data, setData] = useState<UsageHeatmapResponse | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const raw = window.localStorage.getItem(cacheKey);
      return raw ? (JSON.parse(raw) as UsageHeatmapResponse) : null;
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(false);
  const [selectedDay, setSelectedDay] = useState<UsageHeatmapDay | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const loadHeatmap = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    try {
      const res = await api.fetchUsageHeatmap(effectiveScope, 140, normalizedProvider);
      if (res) {
        setData(res);
        try {
          window.localStorage.setItem(cacheKey, JSON.stringify(res));
        } catch {
          // ignore quota
        }
        setSelectedDay((prev) => {
          if (prev) {
            const match = res.series.find((d) => d.date === prev.date);
            if (match) return match;
          }
          return null;
        });
      }
    } finally {
      setLoading(false);
    }
  }, [api, effectiveScope, normalizedProvider, cacheKey]);

  useEffect(() => {
    void loadHeatmap();
  }, [loadHeatmap, refreshSignal]);

  // Organize series into week columns (7 rows, Mon..Sun)
  const weeks = useMemo(() => {
    const series = data?.series ?? [];
    if (series.length === 0) return [] as Array<Array<UsageHeatmapDay | null>>;
    const first = series[0]!;
    const [y, m, d] = first.date.split("-").map(Number);
    const firstDate = new Date(y || 2026, (m || 1) - 1, d || 1);
    const leadingBlanks = (firstDate.getDay() + 6) % 7; // Mon=0 .. Sun=6

    const cells: Array<UsageHeatmapDay | null> = [
      ...Array.from({ length: leadingBlanks }, () => null),
      ...series,
    ];
    while (cells.length % 7 !== 0) {
      cells.push(null);
    }

    const cols: Array<Array<UsageHeatmapDay | null>> = [];
    for (let i = 0; i < cells.length; i += 7) {
      cols.push(cells.slice(i, i + 7));
    }
    return cols;
  }, [data?.series]);

  // Scroll to the latest week on the right when data arrives
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || weeks.length === 0) return;
    el.scrollLeft = el.scrollWidth;
  }, [weeks.length, effectiveScope, normalizedProvider]);

  const summary = data?.summary;

  const tokenMetrics = useMemo(() => {
    if (!summary) return null;
    const series = data?.series ?? [];
    const effectiveTokens =
      typeof summary.effectiveTokens === "number" && Number.isFinite(summary.effectiveTokens)
        ? summary.effectiveTokens
        : Math.max(0, summary.totalTokens - (summary.cacheReadTokens ?? 0));
    const cacheReadTokens =
      typeof summary.cacheReadTokens === "number" && Number.isFinite(summary.cacheReadTokens)
        ? summary.cacheReadTokens
        : Math.max(0, summary.totalTokens - effectiveTokens);

    const last7dEffective =
      typeof summary.last7dEffectiveTokens === "number" && Number.isFinite(summary.last7dEffectiveTokens)
        ? summary.last7dEffectiveTokens
        : series.length > 0
          ? series.slice(-7).reduce((sum, day) => sum + getEffectiveTokensForDay(day), 0)
          : summary.last7dTokens;

    const last30dEffective =
      typeof summary.last30dEffectiveTokens === "number" && Number.isFinite(summary.last30dEffectiveTokens)
        ? summary.last30dEffectiveTokens
        : series.length > 0
          ? series.slice(-30).reduce((sum, day) => sum + getEffectiveTokensForDay(day), 0)
          : summary.last30dTokens;

    return {
      effectiveTokens,
      cacheReadTokens,
      last7dEffective,
      last30dEffective,
      estimatedTotalUsd: summary.estimatedTotalUsd ?? 0,
      cacheHitRate: summary.cacheHitRate ?? 0,
    };
  }, [summary, data?.series]);

  const activeProviderBrand = normalizedProvider ? engineToBrand(normalizedProvider) : null;
  const displayProviderName =
    providerLabel || (normalizedProvider ? getProviderLabel(normalizedProvider) : null);

  const visibleProviders = useMemo(() => {
    if (normalizedProvider) return [];
    return (summary?.byProvider ?? []).filter((p) => p.totalTokens > 0 || p.turns > 0);
  }, [summary?.byProvider, normalizedProvider]);

  const headerTitle =
    title || (displayProviderName ? `${displayProviderName} 用量` : "每日 Token 用量");

  return (
    <section
      style={{
        borderRadius: 20,
        border: "0.5px solid rgba(0, 0, 0, 0.045)",
        background: "var(--m-surface)",
        boxShadow: "0 4px 20px rgba(0, 0, 0, 0.06), 0 1px 3px rgba(0, 0, 0, 0.03)",
        overflow: "hidden",
      }}
    >
      {/* Header + Scope Toggle */}
      <div
        style={{
          padding: "12px 15px 10px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            {activeProviderBrand && <BrandLogoIcon brand={activeProviderBrand} size={14} />}
            <span
              style={{
                fontSize: 13.5,
                fontWeight: 500,
                color: "var(--m-ink)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {headerTitle}
            </span>
            {normalizedProvider && (onClearProvider || onSelectProvider) && (
              <button
                type="button"
                onClick={() => {
                  onClearProvider?.();
                  onSelectProvider?.(null);
                }}
                className="tp-tap"
                style={{
                  height: 20,
                  minHeight: 20,
                  padding: "0 6px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                  fontSize: 10,
                  fontWeight: 500,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 2,
                  flexShrink: 0,
                }}
              >
                <span>全部</span>
                <X size={10} />
              </button>
            )}
          </div>
          <div className="tp-tabular" style={{ fontSize: 11, fontWeight: 400, color: "var(--m-ink-3)", marginTop: 1 }}>
            {summary
              ? `近 140 天 · 活跃 ${summary.activeDays} 天 · 连续 ${summary.currentStreak} 天`
              : loading
                ? "正在统计本机用量…"
                : "暂无用量数据"}
          </div>
        </div>

        {fixedScope ? (
          <span
            style={{
              height: 22,
              padding: "0 8px",
              borderRadius: 999,
              background: "var(--m-subtle)",
              border: "0.5px solid var(--m-hairline)",
              color: "var(--m-ink-3)",
              fontSize: 10.5,
              fontWeight: 500,
              display: "inline-flex",
              alignItems: "center",
              flexShrink: 0,
            }}
          >
            仅 3pace
          </span>
        ) : (
          <div
            style={{
              display: "inline-flex",
              padding: 2,
              borderRadius: 999,
              background: "var(--m-subtle)",
              border: "0.5px solid var(--m-hairline)",
              flexShrink: 0,
            }}
          >
            {(
              [
                { id: "all", label: "本机全部" },
                { id: "3pace", label: "仅 3pace" },
              ] as const
            ).map((opt) => {
              const active = effectiveScope === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setScope(opt.id)}
                  style={{
                    height: 24,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "none",
                    background: active ? "var(--m-capsule-bg)" : "transparent",
                    color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                    fontSize: 11,
                    fontWeight: active ? 500 : 400,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Effective Token (Input+Output) vs Cache Read Split */}
      <div
        className="tp-hairline-t"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
          padding: "10px 15px",
          gap: 10,
        }}
      >
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 12,
            background: "var(--m-card-soft)",
            border: "0.5px solid var(--m-hairline)",
          }}
        >
          <div style={{ fontSize: 10.5, fontWeight: 400, color: "var(--m-ink-3)" }}>
            有效 Token（输入+输出）
          </div>
          <div className="tp-tabular" style={{ fontSize: 15.5, fontWeight: 500, color: "var(--m-ink)", marginTop: 2 }}>
            {tokenMetrics ? formatCompactTokens(tokenMetrics.effectiveTokens, isZh) : "—"}
          </div>
          <div className="tp-tabular" style={{ fontSize: 10.5, fontWeight: 400, color: "var(--m-ink-3)", marginTop: 3 }}>
            {tokenMetrics
              ? `7天 ${formatCompactTokens(tokenMetrics.last7dEffective, isZh)} · 30天 ${formatCompactTokens(tokenMetrics.last30dEffective, isZh)}`
              : "7天 — · 30天 —"}
          </div>
        </div>

        <div
          style={{
            padding: "8px 10px",
            borderRadius: 12,
            background: "var(--m-card-soft)",
            border: "0.5px solid var(--m-hairline)",
          }}
        >
          <div style={{ fontSize: 10.5, fontWeight: 400, color: "var(--m-ink-3)" }}>
            缓存复用（Cache Read）
          </div>
          <div className="tp-tabular" style={{ fontSize: 15.5, fontWeight: 500, color: "var(--m-ink-2)", marginTop: 2 }}>
            {tokenMetrics ? formatCompactTokens(tokenMetrics.cacheReadTokens, isZh) : "—"}
          </div>
          <div className="tp-tabular" style={{ fontSize: 10.5, fontWeight: 400, color: "var(--m-ink-3)", marginTop: 3 }}>
            {tokenMetrics
              ? `命中率 ${formatCacheRate(tokenMetrics.cacheHitRate)} · 按 API 折算 ${formatUsdCost(tokenMetrics.estimatedTotalUsd)}`
              : "按 API 折算 —"}
          </div>
        </div>
      </div>

      {/* Horizontally Scrollable Heatmap Matrix */}
      <div className="tp-hairline-t" style={{ padding: "11px 15px 12px" }}>
        {weeks.length === 0 ? (
          <div style={{ padding: "14px 0", textAlign: "center", fontSize: 12, color: "var(--m-ink-3)" }}>
            {loading ? "正在加载热力图…" : "近 140 天暂无 Token 记录"}
          </div>
        ) : (
          <>
            <div
              ref={scrollerRef}
              className="tp-no-scrollbar"
              style={{
                overflowX: "auto",
                WebkitOverflowScrolling: "touch",
                paddingBottom: 2,
              }}
            >
              <div style={{ display: "inline-flex", gap: 3 }}>
                {weeks.map((col, colIdx) => (
                  <div key={colIdx} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    {col.map((cell, rowIdx) => {
                      if (!cell) {
                        return <span key={rowIdx} style={{ width: 10, height: 10 }} />;
                      }
                      const isSelected = selectedDay?.date === cell.date;
                      const dayEff = getEffectiveTokensForDay(cell);
                      const tierLevel = getFixedTierLevel(dayEff);
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          aria-label={`${cell.date}: 有效 ${formatCompactTokens(dayEff, isZh)} tokens`}
                          onClick={() => setSelectedDay((prev) => (prev?.date === cell.date ? null : cell))}
                          style={{
                            width: 10,
                            height: 10,
                            padding: 0,
                            borderRadius: 2.5,
                            border: isSelected ? "1px solid var(--m-ink)" : "none",
                            background: getLevelFill(tierLevel),
                            cursor: "pointer",
                            outline: "none",
                          }}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            {/* Footer: Selected Day Detail OR Legend */}
            <div
              style={{
                marginTop: 9,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                fontSize: 11,
                fontWeight: 400,
                color: "var(--m-ink-3)",
              }}
            >
              {selectedDay ? (
                <span className="tp-tabular" style={{ color: "var(--m-ink-2)", minWidth: 0 }}>
                  {selectedDay.date} · 有效 {formatCompactTokens(getEffectiveTokensForDay(selectedDay), isZh)} · 缓存复用{" "}
                  {formatCompactTokens(selectedDay.cacheReadTokens ?? 0, isZh)} · {selectedDay.turns} 轮 · 按 API 折算{" "}
                  {formatUsdCost(selectedDay.estimatedUsd)}
                </span>
              ) : (
                <span>轻点方格查看单日有效 Token 与缓存复用</span>
              )}

              <div style={{ display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                <span>少</span>
                {([0, 1, 2, 3, 4, 5] as const).map((lv) => (
                  <span
                    key={lv}
                    title={tierLabels[lv]}
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: getLevelFill(lv),
                    }}
                  />
                ))}
                <span>多</span>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Per-Provider Breakdown Pills (tap to drill into single-provider heatmap) */}
      {visibleProviders.length > 0 && (
        <div
          className="tp-hairline-t"
          style={{
            padding: "9px 15px 11px",
            display: "flex",
            flexDirection: "column",
            gap: 7,
          }}
        >
          <div style={{ fontSize: 10.5, fontWeight: 500, color: "var(--m-ink-3)" }}>
            按平台查看（按 API 折算）
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {visibleProviders.map((prov) => {
              const brand = engineToBrand(prov.provider);
              const label = getProviderLabel(prov.provider);
              const eff =
                typeof prov.effectiveTokens === "number" && Number.isFinite(prov.effectiveTokens)
                  ? prov.effectiveTokens
                  : Math.max(0, prov.totalTokens - (prov.cacheReadTokens ?? 0));
              const interactive = Boolean(onSelectProvider);
              return (
                <button
                  key={prov.provider}
                  type="button"
                  disabled={!interactive}
                  onClick={() => onSelectProvider?.({ key: prov.provider, label })}
                  className={interactive ? "tp-tap tp-tabular" : "tp-tabular"}
                  style={{
                    height: 26,
                    minHeight: 26,
                    padding: "0 8px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-card-soft)",
                    color: "var(--m-ink)",
                    fontSize: 11,
                    fontWeight: 400,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    cursor: interactive ? "pointer" : "default",
                  }}
                >
                  {brand && <BrandLogoIcon brand={brand} size={12} />}
                  <span style={{ fontWeight: 500 }}>{label}</span>
                  <span style={{ color: "var(--m-ink-3)" }}>{formatCompactTokens(eff, isZh)}</span>
                  <span style={{ color: "var(--m-ink-3)" }}>· {formatUsdCost(prov.estimatedUsd)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
