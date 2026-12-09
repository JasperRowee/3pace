import React, { useEffect, useMemo, useState } from "react";
import type { EngineAccountStatus, UsageHeatmapDay, UsageHeatmapResponse } from "@3pace/shared";
import type { MobileApiClient } from "../api.ts";

export interface MobileModelShareItem {
  model: string;
  pct: number;
  tokens: number;
  turns: number;
  loggedIn?: boolean;
}

type RawModelShare = {
  model?: string;
  name?: string;
  pct?: number;
  sharePct?: number;
  percentage?: number;
  share?: number;
  tokens?: number;
  effectiveTokens?: number;
  turns?: number;
};

type ExtendedHeatmapSummary = UsageHeatmapResponse["summary"] & {
  modelShares?: RawModelShare[];
};

export interface MobileThreePaceActivitySectionProps {
  api?: MobileApiClient;
  /** Scope heatmap & model shares to a specific bot (omitted = local user's 3pace usage) */
  botId?: string | null;
  /** Include all locally logged-in models from engines status (used on Personal Profile) */
  showLoggedInModels?: boolean;
  /** Optional pre-supplied heatmap/modelShares (e.g. synced from a remote friend) */
  externalData?: {
    series?: UsageHeatmapDay[];
    activeDays?: number;
    effectiveTokens?: number;
    totalTokens?: number;
    modelShares?: RawModelShare[];
  } | null;
  /** When true, do not fetch local user's heatmap (used on Friend Profile) */
  skipLocalFetch?: boolean;
  /** Number of days to show in the square matrix (default 140 = 20 weeks) */
  days?: number;
  activityTitle?: string;
  modelsTitle?: string;
}

type HeatmapLevel = 0 | 1 | 2 | 3 | 4 | 5;

const SHARE_BAR_COLORS = [
  "var(--m-ink)",
  "color-mix(in srgb, var(--m-ink) 68%, var(--m-canvas))",
  "color-mix(in srgb, var(--m-ink) 44%, var(--m-canvas))",
  "color-mix(in srgb, var(--m-ink) 26%, var(--m-canvas))",
  "color-mix(in srgb, var(--m-ink) 14%, var(--m-canvas))",
];

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 100_000_000) {
    const yi = n / 100_000_000;
    return `${yi >= 10 ? yi.toFixed(1) : yi.toFixed(2)}亿`;
  }
  if (n >= 10_000) {
    const wan = n / 10_000;
    return `${wan >= 100 ? wan.toFixed(0) : wan.toFixed(1)}万`;
  }
  return String(Math.round(n));
}

function resolveDayTokens(day: UsageHeatmapDay): number {
  if (typeof day.effectiveTokens === "number" && Number.isFinite(day.effectiveTokens)) {
    return Math.max(0, day.effectiveTokens);
  }
  const io = (day.inputTokens ?? 0) + (day.outputTokens ?? 0);
  if (io > 0) return io;
  return Math.max(0, (day.totalTokens ?? 0) - (day.cacheReadTokens ?? 0));
}

function resolveTierLevel(tokens: number): HeatmapLevel {
  if (!Number.isFinite(tokens) || tokens <= 0) return 0;
  if (tokens <= 100_000) return 1;
  if (tokens <= 1_000_000) return 2;
  if (tokens <= 5_000_000) return 3;
  if (tokens <= 20_000_000) return 4;
  return 5;
}

function getLevelBackground(level: HeatmapLevel): string {
  switch (level) {
    case 0:
      return "var(--m-subtle)";
    case 1:
      return "color-mix(in srgb, var(--m-ink) 16%, var(--m-subtle))";
    case 2:
      return "color-mix(in srgb, var(--m-ink) 32%, var(--m-subtle))";
    case 3:
      return "color-mix(in srgb, var(--m-ink) 52%, var(--m-subtle))";
    case 4:
      return "color-mix(in srgb, var(--m-ink) 76%, var(--m-subtle))";
    case 5:
      return "var(--m-ink)";
  }
}

interface MatrixColumn {
  cells: Array<UsageHeatmapDay | null>;
  monthLabel: string | null;
}

function buildHeatmapColumns(series: UsageHeatmapDay[], targetDays: number): MatrixColumn[] {
  const byDate = new Map<string, UsageHeatmapDay>();
  for (const item of series) {
    byDate.set(item.date, item);
  }

  const endDate =
    series.length > 0
      ? new Date(`${series[series.length - 1]!.date}T00:00:00`)
      : new Date();
  endDate.setHours(0, 0, 0, 0);

  const totalDays = Math.max(7, targetDays);
  const startDate = new Date(endDate);
  startDate.setDate(endDate.getDate() - (totalDays - 1));

  const alignedStart = new Date(startDate);
  alignedStart.setDate(startDate.getDate() - startDate.getDay());

  const columns: MatrixColumn[] = [];
  const cursor = new Date(alignedStart);
  let lastLabeledMonth = -1;
  let lastLabelCol = -10;

  while (cursor <= endDate) {
    const colIdx = columns.length;
    const cells: Array<UsageHeatmapDay | null> = [];
    let monthLabel: string | null = null;

    for (let row = 0; row < 7; row++) {
      const cellDate = new Date(cursor);
      cellDate.setDate(cursor.getDate() + row);

      if (cellDate < startDate || cellDate > endDate) {
        cells.push(null);
      } else {
        const y = cellDate.getFullYear();
        const m = String(cellDate.getMonth() + 1).padStart(2, "0");
        const d = String(cellDate.getDate()).padStart(2, "0");
        const iso = `${y}-${m}-${d}`;
        const existing = byDate.get(iso);
        cells.push(
          existing ?? {
            date: iso,
            totalTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            turns: 0,
            estimatedUsd: 0,
            level: 0,
          },
        );

        const monthNum = cellDate.getMonth() + 1;
        if (
          monthLabel === null &&
          monthNum !== lastLabeledMonth &&
          (cellDate.getDate() <= 7 || colIdx === 0) &&
          colIdx - lastLabelCol >= 3
        ) {
          monthLabel = `${monthNum}月`;
          lastLabeledMonth = monthNum;
          lastLabelCol = colIdx;
        }
      }
    }

    columns.push({ cells, monthLabel });
    cursor.setDate(cursor.getDate() + 7);
  }

  return columns;
}

function normalizeModelShares(
  rawShares: RawModelShare[] | undefined,
  topModels: Array<{ model: string; tokens: number; effectiveTokens?: number; turns: number }> | undefined,
  loggedInEngines: EngineAccountStatus[],
  includeLoggedInZero: boolean,
): MobileModelShareItem[] {
  const byKey = new Map<string, MobileModelShareItem>();

  if (Array.isArray(rawShares) && rawShares.length > 0) {
    for (const item of rawShares) {
      const model = (item.model || item.name || "").trim();
      if (!model) continue;
      const rawPct =
        typeof item.sharePct === "number"
          ? item.sharePct
          : typeof item.pct === "number"
            ? item.pct
            : typeof item.percentage === "number"
              ? item.percentage
              : typeof item.share === "number"
                ? item.share <= 1
                  ? item.share * 100
                  : item.share
                : 0;
      const tokens = item.effectiveTokens ?? item.tokens ?? 0;
      byKey.set(model.toLowerCase(), {
        model,
        pct: Math.max(0, Math.min(100, Math.round(rawPct * 10) / 10)),
        tokens,
        turns: item.turns ?? 0,
      });
    }
  } else if (Array.isArray(topModels) && topModels.length > 0) {
    const totalTok = topModels.reduce((acc, m) => acc + Math.max(0, m.effectiveTokens ?? m.tokens ?? 0), 0);
    for (const m of topModels) {
      const model = (m.model || "").trim();
      if (!model) continue;
      const tok = Math.max(0, m.effectiveTokens ?? m.tokens ?? 0);
      const pct = totalTok > 0 ? Math.round((tok / totalTok) * 1000) / 10 : 0;
      byKey.set(model.toLowerCase(), {
        model,
        pct,
        tokens: tok,
        turns: m.turns ?? 0,
      });
    }
  }

  if (includeLoggedInZero) {
    for (const eng of loggedInEngines) {
      const isLoggedIn = Boolean(
        eng.available ||
          eng.apiKeyConfigured ||
          (eng.accounts && eng.accounts.length > 0),
      );
      if (!isLoggedIn) continue;
      const modelId = (eng.defaultModel || eng.label || eng.engine).trim();
      if (!modelId) continue;
      const key = modelId.toLowerCase();
      const existing = byKey.get(key);
      if (existing) {
        existing.loggedIn = true;
      } else {
        byKey.set(key, {
          model: modelId,
          pct: 0,
          tokens: 0,
          turns: 0,
          loggedIn: true,
        });
      }
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    if (b.pct !== a.pct) return b.pct - a.pct;
    if (b.tokens !== a.tokens) return b.tokens - a.tokens;
    return a.model.localeCompare(b.model);
  });
}

const SECTION_CARD: React.CSSProperties = {
  borderRadius: 16,
  background: "var(--m-surface)",
  border: "0.5px solid var(--m-hairline)",
  padding: 14,
  display: "flex",
  flexDirection: "column",
  gap: 10,
};

export function MobileThreePaceActivitySection({
  api,
  botId = null,
  showLoggedInModels = false,
  externalData = null,
  skipLocalFetch = false,
  days = 140,
  activityTitle = "3pace Token 活跃度",
  modelsTitle = "已登录模型与用量占比",
}: MobileThreePaceActivitySectionProps) {
  const [data, setData] = useState<UsageHeatmapResponse | null>(null);
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [loading, setLoading] = useState(!skipLocalFetch && Boolean(api));
  const [selectedDay, setSelectedDay] = useState<UsageHeatmapDay | null>(null);

  useEffect(() => {
    if (skipLocalFetch || !api) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setSelectedDay(null);

    const tasks: Array<Promise<unknown>> = [
      api
        .fetchUsageHeatmap("3pace", days, null, botId || null)
        .then((res) => {
          if (!cancelled) setData(res);
        })
        .catch(() => {}),
    ];

    if (showLoggedInModels) {
      tasks.push(
        api
          .fetchEngines()
          .then((list) => {
            if (!cancelled && Array.isArray(list)) {
              setEngines(list);
            }
          })
          .catch(() => {}),
      );
    }

    void Promise.all(tasks).finally(() => {
      if (!cancelled) setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [api, botId, days, showLoggedInModels, skipLocalFetch]);

  const series = externalData?.series ?? data?.series ?? [];
  const summary = data?.summary as ExtendedHeatmapSummary | undefined;
  const activeDays = externalData?.activeDays ?? summary?.activeDays ?? 0;
  const effectiveTokens =
    externalData?.effectiveTokens ??
    externalData?.totalTokens ??
    summary?.effectiveTokens ??
    summary?.totalTokens ??
    0;

  const columns = useMemo(() => buildHeatmapColumns(series, days), [series, days]);

  const modelShares = useMemo(
    () =>
      normalizeModelShares(
        externalData?.modelShares ?? summary?.modelShares,
        summary?.topModels,
        engines,
        showLoggedInModels,
      ),
    [externalData?.modelShares, summary?.modelShares, summary?.topModels, engines, showLoggedInModels],
  );

  const positiveShares = useMemo(() => modelShares.filter((m) => m.pct > 0), [modelShares]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Section: 3pace Token Activity Squares */}
      <div style={SECTION_CARD}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--m-ink)" }}>
            {activityTitle}
          </span>
          <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
            {loading && !data
              ? "读取中…"
              : `活跃 ${activeDays} 天 · ${formatCompactTokens(effectiveTokens)} Token`}
          </span>
        </div>

        <div style={{ overflowX: "auto", paddingBottom: 2, WebkitOverflowScrolling: "touch" }}>
          <div style={{ display: "inline-flex", flexDirection: "column", gap: 4, minWidth: "max-content" }}>
            <div style={{ display: "flex", alignItems: "flex-end", gap: 2.5, height: 13 }}>
              {columns.map((col, idx) => (
                <div key={idx} style={{ position: "relative", width: 9, height: 11 }}>
                  {col.monthLabel ? (
                    <span
                      className="tp-tabular"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        whiteSpace: "nowrap",
                        fontSize: 9.5,
                        lineHeight: "11px",
                        color: "var(--m-ink-3)",
                      }}
                    >
                      {col.monthLabel}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 2.5 }}>
              {columns.map((col, colIdx) => (
                <div key={colIdx} style={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
                  {col.cells.map((cell, rowIdx) => {
                    if (!cell) {
                      return <span key={rowIdx} style={{ width: 9, height: 9, display: "block" }} />;
                    }
                    const isSelected = selectedDay?.date === cell.date;
                    const tok = resolveDayTokens(cell);
                    const lvl = resolveTierLevel(tok > 0 ? tok : cell.totalTokens ?? 0);
                    const tip = `${cell.date} · ${formatCompactTokens(tok)} Token · ${cell.turns} 轮`;
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        title={tip}
                        aria-label={tip}
                        onClick={() => setSelectedDay((cur) => (cur?.date === cell.date ? null : cell))}
                        style={{
                          display: "block",
                          width: 9,
                          height: 9,
                          padding: 0,
                          border: "none",
                          borderRadius: 2,
                          cursor: "pointer",
                          background: getLevelBackground(lvl),
                          boxShadow: isSelected
                            ? "0 0 0 1px var(--m-ink)"
                            : lvl === 0
                              ? "inset 0 0 0 0.5px var(--m-hairline)"
                              : "none",
                        }}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="tp-tabular" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span
            style={{
              fontSize: 11,
              color: selectedDay ? "var(--m-ink)" : "var(--m-ink-3)",
              fontWeight: selectedDay ? 500 : 400,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {selectedDay
              ? `${selectedDay.date} · ${formatCompactTokens(resolveDayTokens(selectedDay))} Token · ${selectedDay.turns} 轮`
              : "仅统计 3pace 内 Token 活跃"}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 3, fontSize: 10, color: "var(--m-ink-3)", flexShrink: 0 }}>
            <span>少</span>
            {([0, 1, 2, 3, 4, 5] as const).map((lvl) => (
              <span
                key={lvl}
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 2,
                  display: "inline-block",
                  background: getLevelBackground(lvl),
                  boxShadow: lvl === 0 ? "inset 0 0 0 0.5px var(--m-hairline)" : "none",
                }}
              />
            ))}
            <span>多</span>
          </div>
        </div>
      </div>

      {/* Section: Logged-In Models & Usage Share */}
      <div style={SECTION_CARD}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--m-ink)" }}>
            {modelsTitle}
          </span>
          {modelShares.length > 0 ? (
            <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
              {modelShares.length} 个模型
            </span>
          ) : null}
        </div>

        {modelShares.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
            {loading ? "读取中…" : "暂无 3pace 模型用量记录"}
          </div>
        ) : (
          <>
            {positiveShares.length > 0 ? (
              <div
                style={{
                  display: "flex",
                  height: 7,
                  width: "100%",
                  overflow: "hidden",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                }}
              >
                {positiveShares.slice(0, 5).map((item, idx) => (
                  <div
                    key={item.model}
                    title={`${item.model} · ${item.pct}%`}
                    style={{
                      width: `${Math.max(2, item.pct)}%`,
                      background: SHARE_BAR_COLORS[idx % SHARE_BAR_COLORS.length],
                      borderRight: idx < positiveShares.length - 1 ? "1px solid var(--m-surface)" : "none",
                    }}
                  />
                ))}
              </div>
            ) : null}

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {modelShares.slice(0, 6).map((item, idx) => (
                <div key={item.model} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 999,
                        flexShrink: 0,
                        background:
                          item.pct > 0
                            ? SHARE_BAR_COLORS[idx % SHARE_BAR_COLORS.length]
                            : "var(--m-border)",
                      }}
                    />
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 12,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {item.model}
                    </span>
                  </div>
                  <span
                    className="tp-tabular"
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: 11.5,
                      color: item.pct > 0 ? "var(--m-ink-2)" : "var(--m-ink-3)",
                      flexShrink: 0,
                    }}
                  >
                    {item.pct > 0 ? `${item.pct}%` : "已登录"}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
