import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import {
  computeNextRenewal,
  extractQuotaMilestones,
  formatMoneyAmount,
  formatResetDisplay,
  summarizeBillingTotals,
  type QuotaResetCardRow,
} from "./types.ts";

interface QuotaResetStripProps {
  quotaCards: QuotaResetCardRow[];
  nowMs: number;
  loading: boolean;
  onRefresh: () => void;
  onOpenBillingTab: () => void;
}

export function QuotaResetStrip({
  quotaCards,
  nowMs,
  loading,
  onRefresh,
  onOpenBillingTab,
}: QuotaResetStripProps) {
  const summary = useMemo(() => {
    const totals = summarizeBillingTotals(quotaCards);

    let nearestRenewal: {
      accountName: string;
      dateLabel: string;
      countdownLabel: string;
      daysUntil: number;
    } | null = null;
    for (const row of quotaCards) {
      if (row.billingCycle === "payg") continue;
      const info = computeNextRenewal(row.renewalDay, nowMs);
      if (!info) continue;
      if (!nearestRenewal || info.daysUntil < nearestRenewal.daysUntil) {
        nearestRenewal = {
          accountName: row.accountName,
          dateLabel: info.dateLabel,
          countdownLabel: info.countdownLabel,
          daysUntil: info.daysUntil,
        };
      }
    }

    const milestones = extractQuotaMilestones(quotaCards, nowMs);
    const nearestReset = milestones[0] ?? null;
    const nearestResetDisplay = nearestReset ? formatResetDisplay(nearestReset.timestamp, nowMs, true) : null;

    return { totals, nearestRenewal, nearestReset, nearestResetDisplay };
  }, [quotaCards, nowMs]);

  if (quotaCards.length === 0 && !loading) {
    return (
      <div
        className="flex items-center justify-between gap-4 rounded-[14px] px-4 py-3"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <span style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
          连接模型账号后，可在此查看本月预计订阅金额、续费日与额度重置倒计时
        </span>
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }))
          }
          className="inline-flex shrink-0 items-center gap-1 rounded-full border-0 px-3 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 12,
            fontWeight: 500,
            color: "var(--ink-primary)",
          }}
        >
          连接账号
          <ArrowUpRight size={12} />
        </button>
      </div>
    );
  }

  return (
    <section
      className="group relative flex items-stretch overflow-hidden rounded-[14px] transition-colors hover:border-[var(--edge-strong)]"
      style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
    >
      <button
        type="button"
        onClick={onOpenBillingTab}
        title="查看订阅与额度重置详情"
        className="grid min-w-0 flex-1 grid-cols-1 border-0 bg-transparent p-0 text-left cursor-pointer outline-none sm:grid-cols-3"
      >
        {/* Metric 1: Estimated Monthly Payment */}
        <div
          className="flex flex-col justify-center gap-0.5 px-4 py-3"
          style={{ borderRight: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)", letterSpacing: "0.01em" }}>
            本月预计付款
          </span>
          <div className="tp-tabular flex items-baseline gap-1.5">
            <span style={{ fontSize: 15, fontWeight: 500, color: "var(--ink-primary)", letterSpacing: "-0.01em" }}>
              {summary.totals.totalUsd > 0 ? formatMoneyAmount(summary.totals.totalUsd, "USD") : "未设置"}
            </span>
            {summary.totals.totalUsd > 0 ? (
              <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                约 {formatMoneyAmount(summary.totals.totalCny, "CNY")}
              </span>
            ) : (
              <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>点击配置</span>
            )}
          </div>
        </div>

        {/* Metric 2: Nearest Renewal */}
        <div
          className="flex flex-col justify-center gap-0.5 px-4 py-3"
          style={{ borderRight: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)", letterSpacing: "0.01em" }}>
            最近续费
          </span>
          {summary.nearestRenewal ? (
            <div className="tp-tabular flex items-baseline gap-1.5 truncate">
              <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                {summary.nearestRenewal.dateLabel}
              </span>
              <span className="truncate" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                {summary.nearestRenewal.accountName} · {summary.nearestRenewal.countdownLabel}
              </span>
            </div>
          ) : (
            <span style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-muted)" }}>未设续费日</span>
          )}
        </div>

        {/* Metric 3: Nearest Quota Reset */}
        <div className="flex flex-col justify-center gap-0.5 px-4 py-3">
          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)", letterSpacing: "0.01em" }}>
            最近额度重置
          </span>
          {summary.nearestReset && summary.nearestResetDisplay ? (
            <div className="tp-tabular flex items-baseline gap-1.5 truncate">
              <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                {summary.nearestResetDisplay.countdown === "即将重置"
                  ? "即将重置"
                  : `${summary.nearestResetDisplay.countdown}后`}
              </span>
              <span className="truncate" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                {summary.nearestReset.accountName} · {summary.nearestResetDisplay.exact}
              </span>
            </div>
          ) : (
            <span style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-muted)" }}>
              {loading ? "读取中…" : `${quotaCards.length} 个账号已连接`}
            </span>
          )}
        </div>
      </button>

      {/* Right Quiet Actions */}
      <div
        className="flex shrink-0 items-center gap-0.5 px-2"
        style={{ borderLeft: "0.5px solid var(--edge-hairline)" }}
      >
        <button
          type="button"
          aria-label="刷新额度状态"
          title="刷新额度与订阅"
          disabled={loading}
          onClick={onRefresh}
          className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--ink-tertiary)" }}
        >
          <RefreshCw size={12.5} className={loading ? "animate-spin" : ""} />
        </button>
        <button
          type="button"
          aria-label="打开订阅与重置详情"
          title="展开全部订阅与重置"
          onClick={onOpenBillingTab}
          className="flex h-7 w-7 items-center justify-center rounded-[8px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--ink-tertiary)" }}
        >
          <ArrowUpRight size={13.5} />
        </button>
      </div>
    </section>
  );
}
