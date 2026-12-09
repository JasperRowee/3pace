import type { EngineAccountStatus, UsageHeatmapDay, UsageHeatmapResponse } from "@3pace/shared";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../lib/api.ts";

export interface ModelShareItem {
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

export interface ThreePaceActivitySectionProps {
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
  /** Number of days to show in the square matrix (default 140 = 20 weeks, fits cleanly in modal) */
  days?: number;
  /** Section title for heatmap */
  activityTitle?: string;
  /** Section title for model share */
  modelsTitle?: string;
}

type HeatmapLevel = 0 | 1 | 2 | 3 | 4 | 5;

const SHARE_BAR_COLORS = [
  "var(--ink-primary)",
  "color-mix(in srgb, var(--ink-primary) 68%, var(--bg-canvas))",
  "color-mix(in srgb, var(--ink-primary) 44%, var(--bg-canvas))",
  "color-mix(in srgb, var(--ink-primary) 26%, var(--bg-canvas))",
  "color-mix(in srgb, var(--ink-primary) 14%, var(--bg-canvas))",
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
      return "var(--bg-subtle)";
    case 1:
      return "color-mix(in srgb, var(--ink-primary) 16%, var(--bg-subtle))";
    case 2:
      return "color-mix(in srgb, var(--ink-primary) 32%, var(--bg-subtle))";
    case 3:
      return "color-mix(in srgb, var(--ink-primary) 52%, var(--bg-subtle))";
    case 4:
      return "color-mix(in srgb, var(--ink-primary) 76%, var(--bg-subtle))";
    case 5:
      return "var(--ink-primary)";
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
): ModelShareItem[] {
  const byKey = new Map<string, ModelShareItem>();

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

export function ThreePaceActivitySection({
  botId = null,
  showLoggedInModels = false,
  externalData = null,
  skipLocalFetch = false,
  days = 140,
  activityTitle = "3pace Token 活跃度",
  modelsTitle = "已登录模型与用量占比",
}: ThreePaceActivitySectionProps) {
  const [data, setData] = useState<UsageHeatmapResponse | null>(null);
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [loading, setLoading] = useState(!skipLocalFetch);
  const [hoveredDay, setHoveredDay] = useState<UsageHeatmapDay | null>(null);

  useEffect(() => {
    if (skipLocalFetch) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setHoveredDay(null);

    const tasks: Array<Promise<unknown>> = [
      desktopApi
        .fetchUsageHeatmap({ scope: "3pace", days, botId: botId || null })
        .then((res) => {
          if (!cancelled) setData(res);
        }),
    ];

    if (showLoggedInModels) {
      tasks.push(
        desktopApi
          .fetchEnginesStatus()
          .then((res) => {
            if (!cancelled && res?.engines) {
              setEngines(res.engines);
            }
          })
          .catch(() => {
            // ignore
          }),
      );
    }

    void Promise.all(tasks).finally(() => {
      if (!cancelled) setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [botId, days, showLoggedInModels, skipLocalFetch]);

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
    <div className="flex flex-col gap-3.5">
      {/* Section: 3pace Token Activity Squares */}
      <div
        className="flex flex-col gap-2.5 rounded-[14px] p-3.5"
        style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)" }}>
            {activityTitle}
          </span>
          <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
            {loading && !data
              ? "读取中…"
              : `活跃 ${activeDays} 天 · ${formatCompactTokens(effectiveTokens)} Token`}
          </span>
        </div>

        <div className="overflow-x-auto pb-0.5">
          <div className="inline-flex flex-col gap-1" style={{ minWidth: "max-content" }}>
            <div className="flex items-end" style={{ gap: 2.5, height: 13 }}>
              {columns.map((col, idx) => (
                <div key={idx} className="relative" style={{ width: 9, height: 11 }}>
                  {col.monthLabel ? (
                    <span
                      className="tp-tabular absolute top-0 left-0 whitespace-nowrap"
                      style={{ fontSize: 9.5, lineHeight: "11px", color: "var(--ink-muted)" }}
                    >
                      {col.monthLabel}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
            <div className="flex" style={{ gap: 2.5 }}>
              {columns.map((col, colIdx) => (
                <div key={colIdx} className="flex flex-col" style={{ gap: 2.5 }}>
                  {col.cells.map((cell, rowIdx) => {
                    if (!cell) {
                      return <span key={rowIdx} style={{ width: 9, height: 9, display: "block" }} />;
                    }
                    const isHovered = hoveredDay?.date === cell.date;
                    const tok = resolveDayTokens(cell);
                    const lvl = resolveTierLevel(tok > 0 ? tok : cell.totalTokens ?? 0);
                    const tip = `${cell.date} · ${formatCompactTokens(tok)} Token · ${cell.turns} 轮`;
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        title={tip}
                        aria-label={tip}
                        onMouseEnter={() => setHoveredDay(cell)}
                        onMouseLeave={() => setHoveredDay((cur) => (cur?.date === cell.date ? null : cur))}
                        className="block cursor-pointer border-0 p-0 outline-none"
                        style={{
                          width: 9,
                          height: 9,
                          borderRadius: 2,
                          background: getLevelBackground(lvl),
                          boxShadow: isHovered
                            ? "0 0 0 1px var(--ink-primary)"
                            : lvl === 0
                              ? "inset 0 0 0 0.5px var(--edge-hairline)"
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

        <div className="tp-tabular flex items-center justify-between gap-2">
          <span
            className="truncate"
            style={{
              fontSize: 11,
              color: hoveredDay ? "var(--ink-primary)" : "var(--ink-muted)",
              fontWeight: hoveredDay ? 500 : 400,
            }}
          >
            {hoveredDay
              ? `${hoveredDay.date} · ${formatCompactTokens(resolveDayTokens(hoveredDay))} Token · ${hoveredDay.turns} 轮`
              : "仅统计 3pace 内 Token 活跃"}
          </span>
          <div className="flex shrink-0 items-center gap-1" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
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
                  boxShadow: lvl === 0 ? "inset 0 0 0 0.5px var(--edge-hairline)" : "none",
                }}
              />
            ))}
            <span>多</span>
          </div>
        </div>
      </div>

      {/* Section: Logged-In Models & Usage Share */}
      <div
        className="flex flex-col gap-2.5 rounded-[14px] p-3.5"
        style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)" }}>
            {modelsTitle}
          </span>
          {modelShares.length > 0 ? (
            <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              {modelShares.length} 个模型
            </span>
          ) : null}
        </div>

        {modelShares.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
            {loading ? "读取中…" : "暂无 3pace 模型用量记录"}
          </div>
        ) : (
          <>
            {/* Stacked Share Bar */}
            {positiveShares.length > 0 ? (
              <div
                className="flex h-[7px] w-full overflow-hidden rounded-full"
                style={{ background: "var(--bg-subtle)" }}
              >
                {positiveShares.slice(0, 5).map((item, idx) => (
                  <div
                    key={item.model}
                    title={`${item.model} · ${item.pct}%`}
                    style={{
                      width: `${Math.max(2, item.pct)}%`,
                      background: SHARE_BAR_COLORS[idx % SHARE_BAR_COLORS.length],
                      borderRight: idx < positiveShares.length - 1 ? "1px solid var(--bg-panel)" : "none",
                    }}
                  />
                ))}
              </div>
            ) : null}

            {/* Clean Model Share List */}
            <div className="flex flex-col gap-1.5">
              {modelShares.slice(0, 6).map((item, idx) => (
                <div key={item.model} className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{
                        background:
                          item.pct > 0
                            ? SHARE_BAR_COLORS[idx % SHARE_BAR_COLORS.length]
                            : "var(--edge-strong)",
                      }}
                    />
                    <span
                      className="font-mono-code truncate"
                      style={{ fontSize: 12, color: "var(--ink-primary)" }}
                      title={item.model}
                    >
                      {item.model}
                    </span>
                  </div>
                  <span
                    className="font-mono-code tp-tabular shrink-0"
                    style={{ fontSize: 11.5, color: item.pct > 0 ? "var(--ink-secondary)" : "var(--ink-muted)" }}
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
