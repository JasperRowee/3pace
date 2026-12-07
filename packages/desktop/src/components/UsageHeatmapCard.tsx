import type { UsageHeatmapDay, UsageHeatmapResponse } from "@3pace/shared";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useI18n } from "../state/I18nContext.tsx";
import { BrandLogo } from "../views/studio/BrandLogo.tsx";

export interface UsageHeatmapCardProps {
  defaultScope?: "all" | "3pace";
  days?: number;
  title?: string;
  compact?: boolean;
  provider?: string | null;
}

type HeatmapLevel = 0 | 1 | 2 | 3 | 4 | 5;

function formatCompactTokens(n: number, isEnglish: boolean): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (isEnglish) {
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 100_000_000 ? 1 : 2)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`;
    return String(Math.round(n));
  }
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

function resolveFixedTierLevel(tokens: number): HeatmapLevel {
  if (!Number.isFinite(tokens) || tokens <= 0) return 0;
  if (tokens <= 100_000) return 1;
  if (tokens <= 1_000_000) return 2;
  if (tokens <= 5_000_000) return 3;
  if (tokens <= 20_000_000) return 4;
  return 5;
}

function getLevelLegendLabel(level: HeatmapLevel, isEnglish: boolean): string {
  if (isEnglish) {
    switch (level) {
      case 0:
        return "0 tokens";
      case 1:
        return "1 – 100K tokens";
      case 2:
        return "100K – 1M tokens";
      case 3:
        return "1M – 5M tokens";
      case 4:
        return "5M – 20M tokens";
      case 5:
        return "> 20M tokens";
    }
  }
  switch (level) {
    case 0:
      return "0 Token";
    case 1:
      return "< 10万 Token";
    case 2:
      return "10万 ~ 100万 Token";
    case 3:
      return "100万 ~ 500万 Token";
    case 4:
      return "500万 ~ 2000万 Token";
    case 5:
      return "> 2000万 Token";
  }
}

function formatProviderMeta(raw: string): { label: string; slug: string } {
  const key = raw.trim().toLowerCase();
  if (key === "codex" || key === "chatgpt" || key === "openai") {
    return { label: "ChatGPT", slug: "chatgpt" };
  }
  if (key === "claude" || key === "anthropic") {
    return { label: "Claude", slug: "claude" };
  }
  if (key === "gemini" || key === "antigravity" || key === "antigravity-acp" || key === "google") {
    return { label: "Gemini", slug: "gemini" };
  }
  if (key === "grok" || key === "xai") {
    return { label: "Grok", slug: "grok" };
  }
  if (key === "deepseek") {
    return { label: "DeepSeek", slug: "deepseek" };
  }
  if (key === "kimi" || key === "moonshot") {
    return { label: "Kimi", slug: "kimi" };
  }
  if (key === "qwen" || key === "alibaba") {
    return { label: "Qwen", slug: "qwen" };
  }
  if (key === "glm" || key === "zhipu") {
    return { label: "GLM", slug: "glm" };
  }
  if (key === "minimax") {
    return { label: "MiniMax", slug: "minimax" };
  }
  if (key === "muse") {
    return { label: "Muse", slug: "muse" };
  }
  if (key === "step" || key === "stepfun") {
    return { label: "Step", slug: "step" };
  }
  if (key === "hunyuan" || key === "tencent") {
    return { label: "混元", slug: "hunyuan" };
  }
  if (key === "doubao" || key === "bytedance" || key === "volcengine") {
    return { label: "豆包", slug: "doubao" };
  }
  return { label: raw || "Other", slug: key || "openai" };
}

function resolveDayEffectiveTokens(day: UsageHeatmapDay): number {
  if (typeof day.effectiveTokens === "number" && Number.isFinite(day.effectiveTokens)) {
    return Math.max(0, day.effectiveTokens);
  }
  const io = (day.inputTokens ?? 0) + (day.outputTokens ?? 0);
  if (io > 0) return io;
  return Math.max(0, (day.totalTokens ?? 0) - (day.cacheReadTokens ?? 0));
}

function getLevelBackground(level: HeatmapLevel): string {
  switch (level) {
    case 0:
      return "var(--bg-subtle)";
    case 1:
      return "color-mix(in srgb, var(--ink-primary) 14%, var(--bg-subtle))";
    case 2:
      return "color-mix(in srgb, var(--ink-primary) 30%, var(--bg-subtle))";
    case 3:
      return "color-mix(in srgb, var(--ink-primary) 50%, var(--bg-subtle))";
    case 4:
      return "color-mix(in srgb, var(--ink-primary) 74%, var(--bg-subtle))";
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

  // Always span exactly `targetDays` ending today (or series last date)
  const endDate =
    series.length > 0
      ? new Date(`${series[series.length - 1]!.date}T00:00:00`)
      : new Date();
  endDate.setHours(0, 0, 0, 0);

  const totalDays = Math.max(7, targetDays);
  const startDate = new Date(endDate);
  startDate.setDate(endDate.getDate() - (totalDays - 1));

  // Align start back to Sunday so every column has 7 rows (Sun..Sat)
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

export function UsageHeatmapCard({
  defaultScope = "3pace",
  days = 182,
  title,
  compact = false,
  provider = null,
}: UsageHeatmapCardProps) {
  const { locale } = useI18n();
  const isEnglish = locale.toLowerCase().startsWith("en");
  const fmtTokens = (n: number) => formatCompactTokens(n, isEnglish);

  const [scope, setScope] = useState<"all" | "3pace">(defaultScope);
  const [data, setData] = useState<UsageHeatmapResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [hoveredDay, setHoveredDay] = useState<UsageHeatmapDay | null>(null);

  const normalizedProvider = provider?.trim() || null;
  const providerMeta = useMemo(
    () => (normalizedProvider ? formatProviderMeta(normalizedProvider) : null),
    [normalizedProvider],
  );
  const resolvedTitle = title ?? (providerMeta ? `${providerMeta.label} 活跃热力图` : "用量热力图");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setHoveredDay(null);
    void desktopApi
      .fetchUsageHeatmap({ scope, days, provider: normalizedProvider })
      .then((res) => {
        if (!cancelled) {
          setData(res);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, days, normalizedProvider]);

  const columns = useMemo(
    () => buildHeatmapColumns(data?.series ?? [], days),
    [data?.series, days],
  );

  const summary = data?.summary;
  const summaryEffectiveTokens = useMemo(() => {
    if (!summary) return 0;
    if (typeof summary.effectiveTokens === "number" && Number.isFinite(summary.effectiveTokens)) {
      return Math.max(0, summary.effectiveTokens);
    }
    return Math.max(0, (summary.totalTokens ?? 0) - (summary.cacheReadTokens ?? 0));
  }, [summary]);
  const summaryCacheReadTokens = summary?.cacheReadTokens ?? 0;
  const last7dEffective =
    typeof summary?.last7dEffectiveTokens === "number"
      ? summary.last7dEffectiveTokens
      : (summary?.last7dTokens ?? 0);
  const last30dEffective =
    typeof summary?.last30dEffectiveTokens === "number"
      ? summary.last30dEffectiveTokens
      : (summary?.last30dTokens ?? 0);

  const topModels = (summary?.topModels ?? []).slice(0, compact ? 3 : 4);
  const maxModelTokens = topModels.length > 0 ? Math.max(1, topModels[0]!.effectiveTokens ?? topModels[0]!.tokens) : 1;
  const providers = (summary?.byProvider ?? []).filter((p) => p.totalTokens > 0 || p.turns > 0);

  return (
    <div
      className="flex flex-col gap-3.5 rounded-[13px] p-4"
      style={{
        background: "var(--bg-panel)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Header + Scope Segmented Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {providerMeta ? (
            <BrandLogo slug={providerMeta.slug} name={providerMeta.label} size={18} iconSize={11.5} />
          ) : null}
          <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            {resolvedTitle}
          </span>
          <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
            {loading && !data
              ? "读取本机日志…"
              : `近 26 周 · 活跃 ${summary?.activeDays ?? 0} 天`}
          </span>
        </div>

        <div
          className="inline-flex items-center rounded-[8px] p-0.5"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {(
            [
              { id: "3pace", label: "仅 3pace" },
              { id: "all", label: "本机全部" },
            ] as const
          ).map((opt) => {
            const active = scope === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setScope(opt.id)}
                className="border-0 rounded-[6px] px-2.5 py-1 cursor-pointer transition-colors outline-none"
                style={{
                  fontSize: 11,
                  fontWeight: active ? 500 : 400,
                  background: active ? "var(--bg-elevated)" : "transparent",
                  color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  boxShadow: active ? "0 1px 2px rgba(13, 13, 13, 0.06)" : "none",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Codex / GitHub-style 7x26 Daily Square Matrix */}
      <div className="flex flex-col gap-1.5">
        <div className="overflow-x-auto pb-0.5">
          <div className="inline-flex flex-col gap-1" style={{ minWidth: "max-content" }}>
            {/* Month Labels Row */}
            <div className="flex items-end" style={{ gap: 2.5, height: 14 }}>
              {columns.map((col, idx) => (
                <div
                  key={idx}
                  className="relative"
                  style={{ width: 9, height: 12 }}
                >
                  {col.monthLabel ? (
                    <span
                      className="tp-tabular absolute left-0 top-0 whitespace-nowrap"
                      style={{
                        fontSize: 10,
                        lineHeight: "12px",
                        color: "var(--ink-muted)",
                      }}
                    >
                      {col.monthLabel}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>

            {/* 7 Rows x 26 Weeks Grid */}
            <div className="flex" style={{ gap: 2.5 }}>
              {columns.map((col, colIdx) => (
                <div key={colIdx} className="flex flex-col" style={{ gap: 2.5 }}>
                  {col.cells.map((cell, rowIdx) => {
                    if (!cell) {
                      return (
                        <span
                          key={rowIdx}
                          style={{ width: 9, height: 9, display: "block" }}
                        />
                      );
                    }
                    const isHovered = hoveredDay?.date === cell.date;
                    const effTokens = resolveDayEffectiveTokens(cell);
                    const cacheTokens = cell.cacheReadTokens ?? 0;
                    const tierTokens = effTokens > 0 ? effTokens : Math.max(0, cell.totalTokens ?? 0);
                    const fixedLevel = resolveFixedTierLevel(tierTokens);
                    const tooltipText = `${cell.date} · 有效 ${fmtTokens(effTokens)} · 缓存复用 ${fmtTokens(cacheTokens)} · ${cell.turns} 轮 · 按 API 折算价值 $${cell.estimatedUsd.toFixed(2)}`;
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        title={tooltipText}
                        aria-label={tooltipText}
                        onMouseEnter={() => setHoveredDay(cell)}
                        onMouseLeave={() => setHoveredDay((cur) => (cur?.date === cell.date ? null : cur))}
                        onFocus={() => setHoveredDay(cell)}
                        onBlur={() => setHoveredDay((cur) => (cur?.date === cell.date ? null : cur))}
                        className="block border-0 p-0 cursor-pointer outline-none transition-transform"
                        style={{
                          width: 9,
                          height: 9,
                          borderRadius: 2,
                          background: getLevelBackground(fixedLevel),
                          boxShadow: isHovered
                            ? "0 0 0 1px var(--ink-primary)"
                            : fixedLevel === 0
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

        {/* Hover Readout + Monochrome Scale Legend */}
        <div className="tp-tabular flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <span
            className="truncate"
            style={{
              fontSize: 11,
              color: hoveredDay ? "var(--ink-primary)" : "var(--ink-muted)",
              fontWeight: hoveredDay ? 500 : 400,
            }}
          >
            {hoveredDay
              ? `${hoveredDay.date} · 有效 ${fmtTokens(resolveDayEffectiveTokens(hoveredDay))} · 缓存复用 ${fmtTokens(hoveredDay.cacheReadTokens ?? 0)} · ${hoveredDay.turns} 轮 · 按 API 折算价值 $${hoveredDay.estimatedUsd.toFixed(2)}`
              : summary && (summaryEffectiveTokens > 0 || summaryCacheReadTokens > 0)
                ? `有效 ${fmtTokens(summaryEffectiveTokens)} · 缓存复用 ${fmtTokens(summaryCacheReadTokens)} · 按 API 折算价值 $${summary.estimatedTotalUsd.toFixed(2)}`
                : providerMeta
                  ? `暂无 ${providerMeta.label} 用量记录`
                  : "悬停任意日期方块查看单日用量"}
          </span>

          <div
            className="flex shrink-0 items-center gap-1"
            style={{ fontSize: 10.5, color: "var(--ink-muted)" }}
            title={isEnglish ? "Fixed daily token tiers: 0 / <100K / 100K–1M / 1M–5M / 5M–20M / >20M" : "固定单日用量梯度：0 / <10万 / 10万~100万 / 100万~500万 / 500万~2000万 / >2000万"}
          >
            <span>{isEnglish ? "Less" : "少"}</span>
            {([0, 1, 2, 3, 4, 5] as const).map((lvl) => {
              const label = getLevelLegendLabel(lvl, isEnglish);
              return (
                <span
                  key={lvl}
                  title={label}
                  aria-label={label}
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 2,
                    display: "inline-block",
                    background: getLevelBackground(lvl),
                    boxShadow: lvl === 0 ? "inset 0 0 0 0.5px var(--edge-hairline)" : "none",
                  }}
                />
              );
            })}
            <span>{isEnglish ? "More" : "多"}</span>
          </div>
        </div>
      </div>

      {/* 4-Column Metric Strip: Effective vs Cache Read + API-Equivalent Value */}
      <div
        className="grid grid-cols-2 gap-2.5 pt-3 sm:grid-cols-4"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-col gap-0.5">
          <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>有效 Token（输入+输出）</span>
          <span className="font-mono-code tp-tabular" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            {fmtTokens(summaryEffectiveTokens)}
          </span>
          <span className="tp-tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
            近 7 天 {fmtTokens(last7dEffective)}
          </span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>缓存复用（Cache Read）</span>
          <span className="font-mono-code tp-tabular" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            {fmtTokens(summaryCacheReadTokens)}
          </span>
          <span className="tp-tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
            命中率 {summary ? `${summary.cacheHitRate.toFixed(1)}%` : "0.0%"}
          </span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>按 API 折算价值</span>
          <span className="font-mono-code tp-tabular" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            ${(summary?.estimatedTotalUsd ?? 0).toFixed(2)}
          </span>
          <span className="tp-tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
            近 30 天 {fmtTokens(last30dEffective)}
          </span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>连续活跃 / 轮次</span>
          <span className="font-mono-code tp-tabular" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            {summary?.currentStreak ?? 0} 天 · {summary?.totalTurns ?? 0} 轮
          </span>
          <span className="tp-tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
            最长 {summary?.longestStreak ?? 0} 天
          </span>
        </div>
      </div>

      {/* Top Models Horizontal Breakdown */}
      {topModels.length > 0 ? (
        <div
          className="flex flex-col gap-2 pt-3"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
            主力模型分布
          </span>
          <div className="flex flex-col gap-1.5">
            {topModels.map((item) => {
              const displayTok = item.effectiveTokens ?? item.tokens;
              const pct = Math.max(4, Math.min(100, Math.round((displayTok / maxModelTokens) * 100)));
              return (
                <div key={item.model} className="flex items-center gap-2.5">
                  <span
                    className="font-mono-code w-[124px] shrink-0 truncate"
                    style={{ fontSize: 11, color: "var(--ink-secondary)" }}
                    title={item.model}
                  >
                    {item.model}
                  </span>
                  <div
                    className="h-[4px] flex-1 overflow-hidden rounded-full"
                    style={{ background: "var(--bg-subtle)" }}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${pct}%`,
                        background: "var(--ink-primary)",
                        opacity: 0.78,
                      }}
                    />
                  </div>
                  <span
                    className="font-mono-code tp-tabular shrink-0 text-right"
                    style={{ fontSize: 11, color: "var(--ink-tertiary)", minWidth: 82 }}
                  >
                    {fmtTokens(displayTok)} · {item.turns}轮
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Per-Provider Summary (only when showing global unfiltered view) */}
      {!normalizedProvider && providers.length > 0 ? (
        <div
          className="flex flex-col gap-2 pt-3"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}>
            按平台汇总（有效 Token · 按 API 折算价值）
          </span>
          <div className="flex flex-wrap gap-1.5">
            {providers.map((prov) => {
              const meta = formatProviderMeta(prov.provider);
              const provEff =
                typeof prov.effectiveTokens === "number"
                  ? prov.effectiveTokens
                  : Math.max(0, prov.totalTokens - (prov.cacheReadTokens ?? 0));
              return (
                <div
                  key={prov.provider}
                  className="tp-tabular inline-flex items-center gap-1.5 rounded-[8px] px-2 py-1"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 11,
                  }}
                  title={`${meta.label} · 有效 ${fmtTokens(provEff)} · 缓存复用 ${fmtTokens(prov.cacheReadTokens ?? 0)} · 按 API 折算价值 $${prov.estimatedUsd.toFixed(2)}`}
                >
                  <BrandLogo slug={meta.slug} name={meta.label} size={16} iconSize={10.5} />
                  <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>{meta.label}</span>
                  <span className="font-mono-code" style={{ color: "var(--ink-tertiary)" }}>
                    {fmtTokens(provEff)}
                  </span>
                  <span className="font-mono-code" style={{ color: "var(--ink-muted)" }}>
                    · ${prov.estimatedUsd.toFixed(2)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
