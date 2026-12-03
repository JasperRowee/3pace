import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UsageHeatmapDay, UsageHeatmapResponse } from "@3pace/shared";
import type { MobileApiClient } from "../api.ts";

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function formatCacheRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0%";
  const pct = rate <= 1 ? rate * 100 : rate;
  return `${Math.min(100, Math.round(pct))}%`;
}

function getLevelFill(level: 0 | 1 | 2 | 3 | 4): string {
  switch (level) {
    case 0:
      return "var(--m-subtle)";
    case 1:
      return "color-mix(in srgb, var(--m-ink) 20%, var(--m-subtle))";
    case 2:
      return "color-mix(in srgb, var(--m-ink) 44%, var(--m-subtle))";
    case 3:
      return "color-mix(in srgb, var(--m-ink) 72%, var(--m-subtle))";
    case 4:
      return "var(--m-ink)";
  }
}

export interface MobileUsageHeatmapCardProps {
  api?: MobileApiClient;
  refreshSignal?: number;
}

export function MobileUsageHeatmapCard({ api, refreshSignal = 0 }: MobileUsageHeatmapCardProps) {
  const [scope, setScope] = useState<"all" | "3pace">("all");
  const [data, setData] = useState<UsageHeatmapResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedDay, setSelectedDay] = useState<UsageHeatmapDay | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const loadHeatmap = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    try {
      const res = await api.fetchUsageHeatmap(scope, 140);
      if (res) {
        setData(res);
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
  }, [api, scope]);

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
  }, [weeks.length, scope]);

  const summary = data?.summary;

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
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>每日 Token 用量</div>
          <div className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
            {summary
              ? `近 140 天 · 活跃 ${summary.activeDays} 天 · 连续 ${summary.currentStreak} 天`
              : loading
                ? "正在统计本机用量…"
                : "暂无用量数据"}
          </div>
        </div>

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
            const active = scope === opt.id;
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
                  fontWeight: 500,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 3-Column Metrics Row: 7d / 30d / Cache Hit Rate */}
      <div
        className="tp-hairline-t"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
          padding: "10px 15px",
          gap: 8,
        }}
      >
        <div>
          <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>近 7 天</div>
          <div className="tp-tabular" style={{ fontSize: 15, fontWeight: 500, color: "var(--m-ink)", marginTop: 2 }}>
            {summary ? formatCompactTokens(summary.last7dTokens) : "—"}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>近 30 天</div>
          <div className="tp-tabular" style={{ fontSize: 15, fontWeight: 500, color: "var(--m-ink)", marginTop: 2 }}>
            {summary ? formatCompactTokens(summary.last30dTokens) : "—"}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>缓存命中率</div>
          <div className="tp-tabular" style={{ fontSize: 15, fontWeight: 500, color: "var(--m-ink)", marginTop: 2 }}>
            {summary ? formatCacheRate(summary.cacheHitRate) : "—"}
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
                  <div
                    key={colIdx}
                    style={{ display: "flex", flexDirection: "column", gap: 3 }}
                  >
                    {col.map((cell, rowIdx) => {
                      if (!cell) {
                        return <span key={rowIdx} style={{ width: 10, height: 10 }} />;
                      }
                      const isSelected = selectedDay?.date === cell.date;
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          aria-label={`${cell.date}: ${cell.totalTokens} tokens`}
                          onClick={() => setSelectedDay((prev) => (prev?.date === cell.date ? null : cell))}
                          style={{
                            width: 10,
                            height: 10,
                            padding: 0,
                            borderRadius: 2.5,
                            border: isSelected ? "1px solid var(--m-ink)" : "none",
                            background: getLevelFill(cell.level),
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
                color: "var(--m-ink-3)",
              }}
            >
              {selectedDay ? (
                <span className="tp-tabular" style={{ color: "var(--m-ink-2)" }}>
                  {selectedDay.date} · {formatCompactTokens(selectedDay.totalTokens)} tokens · {selectedDay.turns} 轮
                </span>
              ) : (
                <span>轻点方格查看单日明细</span>
              )}

              <div style={{ display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                <span>少</span>
                {([0, 1, 2, 3, 4] as const).map((lv) => (
                  <span
                    key={lv}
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
    </section>
  );
}
