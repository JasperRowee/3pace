import { cn } from "@3pace/ui";
import { ChevronDown, ChevronUp, Gauge, RefreshCw, Settings2 } from "lucide-react";
import { useState } from "react";
import { ModelFamilyIcon } from "../messages/ComposerControls.tsx";
import { clampPct, formatResetDisplay, type QuotaResetCardRow } from "./types.ts";

interface QuotaResetStripProps {
  quotaCards: QuotaResetCardRow[];
  nowMs: number;
  loading: boolean;
  onRefresh: () => void;
}

export function QuotaResetStrip({ quotaCards, nowMs, loading, onRefresh }: QuotaResetStripProps) {
  const [expanded, setExpanded] = useState(false);

  const openAiSettings = () => {
    window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }));
  };

  if (quotaCards.length === 0) {
    return (
      <div
        className="flex items-center justify-between gap-3 rounded-[14px] px-3.5 py-2"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 items-center gap-2" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
          <Gauge size={13.5} strokeWidth={1.7} style={{ color: "var(--ink-muted)" }} />
          <span className="truncate">连接模型账号后，可在此与日历中实时追踪 5h / 7d 额度重置倒计时</span>
        </div>
        <button
          type="button"
          onClick={openAiSettings}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border-0 px-2.5 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
          style={{ background: "var(--bg-elevated)", fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}
        >
          <Settings2 size={12} />
          前往连接
        </button>
      </div>
    );
  }

  return (
    <section
      className="overflow-hidden rounded-[16px] transition-colors"
      style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
    >
      {/* Compact single-line glanceable bar */}
      <div className="flex items-center gap-2 px-3.5 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left cursor-pointer outline-none"
          aria-expanded={expanded}
        >
          <span
            className="inline-flex shrink-0 items-center gap-1"
            style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-muted)", letterSpacing: "0.01em" }}
          >
            <Gauge size={13} strokeWidth={1.8} />
            额度
          </span>

          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar">
            {quotaCards.map((row) => {
              const fiveReset = formatResetDisplay(row.fiveHourResetsAt, nowMs, true);
              const sevenReset = formatResetDisplay(row.sevenDayResetsAt, nowMs, true);
              const primaryPct =
                row.fiveHourLeft !== null
                  ? { label: "5h", pct: row.fiveHourLeft, reset: fiveReset }
                  : row.sevenDayLeft !== null
                    ? { label: "7d", pct: row.sevenDayLeft, reset: sevenReset }
                    : row.modelQuotas.length > 0
                      ? {
                          label: "池",
                          pct: Math.min(...row.modelQuotas.map((m) => clampPct(m.leftPct))),
                          reset: formatResetDisplay(row.modelQuotas[0]?.resetsAt, nowMs, true),
                        }
                      : null;

              const isLow = primaryPct !== null && primaryPct.pct < 20;

              return (
                <span
                  key={row.id}
                  className="tp-tabular inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 12,
                    color: "var(--ink-secondary)",
                  }}
                >
                  <ModelFamilyIcon family={row.family} size={12} />
                  <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>{row.engineTag}</span>
                  {primaryPct ? (
                    <>
                      <span style={{ color: "var(--ink-muted)" }}>·</span>
                      <span style={{ color: isLow ? "var(--status-warning)" : "var(--ink-secondary)" }}>
                        {primaryPct.label} 剩 {primaryPct.pct}%
                      </span>
                      {primaryPct.reset ? (
                        <>
                          <span style={{ color: "var(--ink-muted)" }}>·</span>
                          <span style={{ color: "var(--ink-tertiary)" }}>{primaryPct.reset.countdown}后重置</span>
                        </>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <span style={{ color: "var(--ink-muted)" }}>·</span>
                      <span style={{ color: "var(--ink-tertiary)" }}>已连接</span>
                    </>
                  )}
                </span>
              );
            })}
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label="刷新额度状态"
            disabled={loading}
            onClick={onRefresh}
            className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--ink-tertiary)" }}
          >
            <RefreshCw size={12.5} className={loading ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            aria-label={expanded ? "收起额度详情" : "展开额度详情"}
            onClick={() => setExpanded((v) => !v)}
            className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--ink-tertiary)" }}
          >
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      </div>

      {/* Expanded full detail panel */}
      {expanded ? (
        <div
          className="grid grid-cols-1 gap-2.5 px-3.5 pt-2.5 pb-3.5 md:grid-cols-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          {quotaCards.map((row) => {
            const fiveReset = formatResetDisplay(row.fiveHourResetsAt, nowMs, false);
            const sevenReset = formatResetDisplay(row.sevenDayResetsAt, nowMs, false);
            const hasWindows = row.fiveHourLeft !== null || row.sevenDayLeft !== null;

            return (
              <div
                key={row.id}
                className="flex flex-col gap-2.5 rounded-[12px] px-3.5 py-3"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex items-center justify-between gap-2">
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
                    <ModelFamilyIcon family={row.family} size={13} />
                    <span
                      className="truncate"
                      style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                    >
                      {row.accountName}
                    </span>
                    <span
                      className="shrink-0 rounded-[5px] px-1.5 py-0.5"
                      style={{ fontSize: 10.5, background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
                    >
                      {row.engineTag}
                    </span>
                  </div>
                  {row.tokensToday > 0 ? (
                    <span className="tp-tabular shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      今日{" "}
                      {row.tokensToday >= 1000
                        ? `${(row.tokensToday / 1000).toFixed(1)}k`
                        : `${row.tokensToday}`}
                    </span>
                  ) : null}
                </div>

                {hasWindows ? (
                  <div className="flex flex-col gap-2">
                    {row.fiveHourLeft !== null ? (
                      <div className="flex flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-2" style={{ fontSize: 11.5 }}>
                          <span style={{ color: "var(--ink-secondary)" }}>5 小时窗口</span>
                          <span
                            className="tp-tabular"
                            style={{
                              fontWeight: 500,
                              color: row.fiveHourLeft < 20 ? "var(--status-warning)" : "var(--ink-primary)",
                            }}
                          >
                            剩 {row.fiveHourLeft}%
                            {fiveReset ? (
                              <span style={{ fontWeight: 400, color: "var(--ink-muted)" }}>
                                {" "}
                                · {fiveReset.exact || fiveReset.countdown}
                              </span>
                            ) : null}
                          </span>
                        </div>
                        <div className="h-[4px] w-full overflow-hidden rounded-full" style={{ background: "var(--bg-subtle)" }}>
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${row.fiveHourLeft}%`,
                              background: row.fiveHourLeft < 20 ? "var(--status-warning)" : "var(--ink-primary)",
                            }}
                          />
                        </div>
                      </div>
                    ) : null}

                    {row.sevenDayLeft !== null ? (
                      <div className="flex flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-2" style={{ fontSize: 11.5 }}>
                          <span style={{ color: "var(--ink-secondary)" }}>7 天窗口</span>
                          <span
                            className="tp-tabular"
                            style={{
                              fontWeight: 500,
                              color: row.sevenDayLeft < 20 ? "var(--status-warning)" : "var(--ink-primary)",
                            }}
                          >
                            剩 {row.sevenDayLeft}%
                            {sevenReset ? (
                              <span style={{ fontWeight: 400, color: "var(--ink-muted)" }}>
                                {" "}
                                · {sevenReset.exact || sevenReset.countdown}
                              </span>
                            ) : null}
                          </span>
                        </div>
                        <div className="h-[4px] w-full overflow-hidden rounded-full" style={{ background: "var(--bg-subtle)" }}>
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${row.sevenDayLeft}%`,
                              background: row.sevenDayLeft < 20 ? "var(--status-warning)" : "var(--ink-secondary)",
                            }}
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {row.modelQuotas.length > 0 ? (
                  <div className={cn("flex flex-col gap-1.5", hasWindows && "pt-0.5")}>
                    {row.modelQuotas.map((mq) => {
                      const pct = clampPct(mq.leftPct);
                      const mqReset = formatResetDisplay(mq.resetsAt, nowMs, true);
                      return (
                        <div key={mq.name} className="flex flex-col gap-1">
                          <div className="flex items-center justify-between gap-2" style={{ fontSize: 11.5 }}>
                            <span className="truncate" style={{ color: "var(--ink-secondary)" }}>
                              {mq.name}
                            </span>
                            <span className="tp-tabular shrink-0" style={{ color: "var(--ink-primary)", fontWeight: 500 }}>
                              余 {pct}%
                              {mqReset ? (
                                <span style={{ fontWeight: 400, color: "var(--ink-muted)" }}>
                                  {" "}
                                  · {mqReset.exact || mqReset.countdown}
                                </span>
                              ) : null}
                            </span>
                          </div>
                          <div className="h-[3.5px] w-full overflow-hidden rounded-full" style={{ background: "var(--bg-subtle)" }}>
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${pct}%`,
                                background: pct < 20 ? "var(--status-warning)" : "var(--ink-primary)",
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                {!hasWindows && row.modelQuotas.length === 0 ? (
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    {row.resetLabel || "已连接就绪 · 按量计费或无固定重置窗口"}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
