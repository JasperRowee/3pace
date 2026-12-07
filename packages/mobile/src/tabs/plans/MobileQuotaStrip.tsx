import React, { useState } from "react";
import { ChevronDown, ChevronUp, Gauge, RefreshCw } from "lucide-react";
import { BrandLogoIcon, engineToBrand } from "../../lib/brandModels.tsx";
import { clampPct, formatResetDisplay, parseResetTimestamp, type QuotaResetCardRow } from "./types.ts";

function getNamedModelQuotas(row: QuotaResetCardRow): Array<{ name: string; leftPct: number; resetsAt: string | null }> {
  if (row.modelQuotas.length === 0) return [];
  const geminiQuotas =
    row.engineTag === "Gemini"
      ? row.modelQuotas.filter((mq) => mq.name.toLowerCase().includes("gemini"))
      : row.modelQuotas;
  const pool = geminiQuotas.length > 0 ? geminiQuotas : row.modelQuotas;
  return pool
    .filter((mq) => mq.name && mq.name.trim().length > 0)
    .map((mq) => ({
      name: mq.name.trim(),
      leftPct: clampPct(mq.leftPct),
      resetsAt: mq.resetsAt ?? null,
    }));
}

function getModelTierColor(pct: number): { fg: string; bg: string; border: string; bar: string } {
  if (pct <= 20) {
    return {
      fg: "#DC2626",
      bg: "rgba(220, 38, 38, 0.10)",
      border: "rgba(220, 38, 38, 0.25)",
      bar: "#DC2626",
    };
  }
  if (pct <= 50) {
    return {
      fg: "#D97706",
      bg: "rgba(217, 119, 6, 0.10)",
      border: "rgba(217, 119, 6, 0.25)",
      bar: "#D97706",
    };
  }
  return {
    fg: "#16A34A",
    bg: "rgba(22, 163, 74, 0.10)",
    border: "rgba(22, 163, 74, 0.24)",
    bar: "#16A34A",
  };
}

function getUnifiedModelQuota(row: QuotaResetCardRow): { leftPct: number; resetsAt: string | null } | null {
  if (row.modelQuotas.length === 0) return null;
  const geminiQuotas =
    row.engineTag === "Gemini"
      ? row.modelQuotas.filter((mq) => mq.name.toLowerCase().includes("gemini"))
      : row.modelQuotas;
  const pool = geminiQuotas.length > 0 ? geminiQuotas : row.modelQuotas;

  let earliestTs: number | null = null;
  let earliestResetsAt: string | null = null;
  let minLeftPct = 100;
  for (const mq of pool) {
    const pct = clampPct(mq.leftPct);
    if (pct < minLeftPct) minLeftPct = pct;
    const ts = parseResetTimestamp(mq.resetsAt);
    if (ts && (earliestTs === null || ts < earliestTs)) {
      earliestTs = ts;
      earliestResetsAt = mq.resetsAt ?? null;
    }
  }
  return { leftPct: minLeftPct, resetsAt: earliestResetsAt };
}

interface MobileQuotaStripProps {
  quotaCards: QuotaResetCardRow[];
  nowMs: number;
  loading: boolean;
  onRefresh: () => void;
}

function QuotaProgressBar({
  label,
  leftPct,
  resetInfo,
}: {
  label: string;
  leftPct: number;
  resetInfo: { countdown: string; exact: string } | null;
}) {
  const isLow = leftPct < 20;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontSize: 11.5, color: "var(--m-ink-2)" }}>{label}</span>
        <span className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 550, color: isLow ? "#D97706" : "var(--m-ink)" }}>
          剩 {leftPct}%
          {resetInfo ? (
            <span style={{ fontWeight: 400, color: "var(--m-ink-3)" }}>
              {" "}
              · {resetInfo.exact || resetInfo.countdown}
            </span>
          ) : null}
        </span>
      </div>
      <div
        style={{
          height: 4,
          borderRadius: 999,
          background: "var(--m-subtle)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${leftPct}%`,
            height: "100%",
            borderRadius: 999,
            background: isLow ? "#D97706" : "var(--m-capsule-bg)",
            transition: "width 240ms ease",
          }}
        />
      </div>
    </div>
  );
}

export function MobileQuotaStrip({ quotaCards, nowMs, loading, onRefresh }: MobileQuotaStripProps) {
  const [expanded, setExpanded] = useState(false);

  if (quotaCards.length === 0) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "8px 12px",
          borderRadius: 14,
          background: "var(--m-card-soft)",
          border: "0.5px solid var(--m-hairline)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            minWidth: 0,
            fontSize: 12,
            color: "var(--m-ink-3)",
          }}
        >
          <Gauge size={13} strokeWidth={1.7} style={{ flexShrink: 0 }} />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {loading ? "正在获取模型额度状态…" : "连接模型账号后可在此追踪 7 天额度重置"}
          </span>
        </div>
        <button
          type="button"
          aria-label="刷新额度"
          disabled={loading}
          onClick={onRefresh}
          className="tp-tap"
          style={{
            width: 28,
            height: 28,
            minWidth: 28,
            minHeight: 28,
            borderRadius: 8,
            border: "none",
            background: "transparent",
            color: "var(--m-ink-3)",
            flexShrink: 0,
          }}
        >
          <RefreshCw size={12.5} className={loading ? "tp-spin" : undefined} />
        </button>
      </div>
    );
  }

  return (
    <section
      style={{
        borderRadius: 16,
        background: "var(--m-card-soft)",
        border: "0.5px solid var(--m-border)",
        overflow: "hidden",
      }}
    >
      {/* Compact horizontal scrollable bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "7px 8px 7px 11px",
        }}
      >
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            flex: 1,
            minWidth: 0,
            border: "none",
            background: "transparent",
            padding: 0,
            textAlign: "left",
            cursor: "pointer",
            WebkitTapHighlightColor: "transparent",
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 3.5,
              fontSize: 11,
              fontWeight: 550,
              color: "var(--m-ink-3)",
              flexShrink: 0,
            }}
          >
            <Gauge size={12.5} strokeWidth={1.8} />
            额度
          </span>

          <div
            className="tp-no-scrollbar"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 5,
              flex: 1,
              minWidth: 0,
              overflowX: "auto",
            }}
          >
            {quotaCards.map((row) => {
              const fiveReset = formatResetDisplay(row.fiveHourResetsAt, nowMs, true);
              const sevenReset = formatResetDisplay(row.sevenDayResetsAt, nowMs, true);
              const unifiedModel = getUnifiedModelQuota(row);
              const namedModels = getNamedModelQuotas(row);

              const windows: Array<{
                key: string;
                label: string;
                pct: number;
                reset: { countdown: string; exact: string; timestamp: number | null } | null;
              }> = [];

              if (row.fiveHourLeft !== null) {
                windows.push({ key: "5h", label: "5h", pct: row.fiveHourLeft, reset: fiveReset });
              }
              if (row.sevenDayLeft !== null) {
                windows.push({ key: "7d", label: "7d", pct: row.sevenDayLeft, reset: sevenReset });
              }
              if (windows.length === 0 && namedModels.length === 0 && unifiedModel) {
                windows.push({
                  key: "pool",
                  label: "池",
                  pct: unifiedModel.leftPct,
                  reset: formatResetDisplay(unifiedModel.resetsAt, nowMs, true),
                });
              }

              return (
                <React.Fragment key={row.id}>
                  <span
                    className="tp-tabular"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      flexShrink: 0,
                      padding: "3px 8px",
                      borderRadius: 999,
                      background: "var(--m-surface)",
                      border: "0.5px solid var(--m-hairline)",
                      fontSize: 11.5,
                      color: "var(--m-ink-2)",
                    }}
                  >
                    {(() => {
                      const brand = engineToBrand(row.engine);
                      return brand ? <BrandLogoIcon brand={brand} size={12} /> : null;
                    })()}
                    <span style={{ fontWeight: 500, color: "var(--m-ink)" }}>{row.engineTag}</span>
                    {windows.length > 0 ? (
                      windows.map((win) => {
                        const isLow = win.pct < 20;
                        return (
                          <React.Fragment key={win.key}>
                            <span style={{ color: "var(--m-ink-muted)" }}>·</span>
                            <span style={{ color: isLow ? "#D97706" : "var(--m-ink-2)", fontWeight: isLow ? 600 : 450 }}>
                              {win.label} {win.pct}%
                            </span>
                            {win.reset ? (
                              <span style={{ color: "var(--m-ink-3)", fontSize: 10.5 }}>
                                {win.reset.countdown}
                              </span>
                            ) : null}
                          </React.Fragment>
                        );
                      })
                    ) : namedModels.length > 0 ? (
                      <span style={{ color: "var(--m-ink-3)", fontSize: 10.5 }}>
                        {namedModels.length} 模型
                      </span>
                    ) : (
                      <span style={{ color: "var(--m-ink-3)" }}>已连接</span>
                    )}
                  </span>
                  {namedModels.map((mq) => {
                    const tier = getModelTierColor(mq.leftPct);
                    const mqReset = formatResetDisplay(mq.resetsAt, nowMs, true);
                    return (
                      <span
                        key={`${row.id}:m:${mq.name}`}
                        className="tp-tabular"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          flexShrink: 0,
                          padding: "3px 7px",
                          borderRadius: 999,
                          background: tier.bg,
                          border: `0.5px solid ${tier.border}`,
                          fontSize: 11,
                          color: "var(--m-ink-2)",
                        }}
                      >
                        <span
                          style={{
                            width: 5,
                            height: 5,
                            borderRadius: 999,
                            background: tier.bar,
                            flexShrink: 0,
                          }}
                        />
                        <span style={{ fontWeight: 500, color: "var(--m-ink)" }}>{mq.name}</span>
                        <span style={{ fontWeight: 600, color: tier.fg }}>{mq.leftPct}%</span>
                        {mqReset ? (
                          <span style={{ color: "var(--m-ink-3)", fontSize: 10 }}>
                            {mqReset.countdown}
                          </span>
                        ) : null}
                      </span>
                    );
                  })}
                </React.Fragment>
              );
            })}
          </div>
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: 1, flexShrink: 0 }}>
          <button
            type="button"
            aria-label="刷新额度状态"
            disabled={loading}
            onClick={onRefresh}
            className="tp-tap"
            style={{
              width: 28,
              height: 28,
              minWidth: 28,
              minHeight: 28,
              borderRadius: 8,
              border: "none",
              background: "transparent",
              color: "var(--m-ink-3)",
            }}
          >
            <RefreshCw size={12} className={loading ? "tp-spin" : undefined} />
          </button>
          <button
            type="button"
            aria-label={expanded ? "收起额度详情" : "展开额度详情"}
            onClick={() => setExpanded((v) => !v)}
            className="tp-tap"
            style={{
              width: 28,
              height: 28,
              minWidth: 28,
              minHeight: 28,
              borderRadius: 8,
              border: "none",
              background: "transparent",
              color: "var(--m-ink-3)",
            }}
          >
            {expanded ? <ChevronUp size={13.5} /> : <ChevronDown size={13.5} />}
          </button>
        </div>
      </div>

      {/* Expandable detail panel */}
      {expanded && (
        <div
          className="tp-panel-rise"
          style={{
            padding: "10px 11px 11px",
            borderTop: "0.5px solid var(--m-hairline)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          {quotaCards.map((row) => {
            const fiveReset = formatResetDisplay(row.fiveHourResetsAt, nowMs, false);
            const sevenReset = formatResetDisplay(row.sevenDayResetsAt, nowMs, false);
            const hasWindows = row.fiveHourLeft !== null || row.sevenDayLeft !== null;
            const unifiedModel = getUnifiedModelQuota(row);
            const namedModels = getNamedModelQuotas(row);

            return (
              <div
                key={row.id}
                style={{
                  padding: "10px 11px",
                  borderRadius: 12,
                  background: "var(--m-surface)",
                  border: "0.5px solid var(--m-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 999,
                        flexShrink: 0,
                        background: row.isLow ? "#D97706" : "#16A34A",
                      }}
                    />
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {row.accountName}
                    </span>
                    {row.accountName.toLowerCase() !== row.engineTag.toLowerCase() ? (
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 550,
                          padding: "1.5px 6px",
                          borderRadius: 5,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-3)",
                          flexShrink: 0,
                        }}
                      >
                        {row.engineTag}
                      </span>
                    ) : null}
                  </div>
                  {row.planLabel && (
                    <span style={{ fontSize: 10.5, color: "var(--m-ink-3)", flexShrink: 0 }}>{row.planLabel}</span>
                  )}
                </div>
                {row.email && (
                  <div
                    style={{
                      fontSize: 11,
                      color: "var(--m-ink-3)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      marginTop: -4,
                    }}
                  >
                    {row.email}
                  </div>
                )}

                {hasWindows && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    {row.fiveHourLeft !== null && (
                      <QuotaProgressBar label="5h 窗口" leftPct={row.fiveHourLeft} resetInfo={fiveReset} />
                    )}
                    {row.sevenDayLeft !== null && (
                      <QuotaProgressBar label="7 天窗口" leftPct={row.sevenDayLeft} resetInfo={sevenReset} />
                    )}
                  </div>
                )}

                {namedModels.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {namedModels.map((mq) => (
                      <QuotaProgressBar
                        key={mq.name}
                        label={mq.name}
                        leftPct={mq.leftPct}
                        resetInfo={formatResetDisplay(mq.resetsAt, nowMs, false)}
                      />
                    ))}
                  </div>
                )}

                {!hasWindows && namedModels.length === 0 && unifiedModel && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <QuotaProgressBar
                      label="额度池"
                      leftPct={unifiedModel.leftPct}
                      resetInfo={formatResetDisplay(unifiedModel.resetsAt, nowMs, false)}
                    />
                  </div>
                )}

                {!hasWindows && namedModels.length === 0 && !unifiedModel && (
                  <div style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                    {row.resetLabel || "已连接就绪 · 按量计费或无固定重置窗口"}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
