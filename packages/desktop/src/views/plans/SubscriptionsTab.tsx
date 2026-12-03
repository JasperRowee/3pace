import { Button } from "@3pace/ui";
import { Calendar, Check, Pencil, Settings2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState } from "../../components/Page.tsx";
import { desktopApi } from "../../lib/api.ts";
import { BrandLogo } from "../studio/BrandLogo.tsx";
import {
  BILLING_CYCLE_LABEL,
  computeNextRenewal,
  extractQuotaMilestones,
  formatAccountCostLabel,
  formatMoneyAmount,
  formatResetDisplay,
  getUnifiedModelQuota,
  summarizeBillingTotals,
  type BillingCycle,
  type QuotaResetCardRow,
} from "./types.ts";

interface SubscriptionsTabProps {
  quotaCards: QuotaResetCardRow[];
  nowMs: number;
  loading: boolean;
  onRefresh: () => Promise<void> | void;
}

interface BillingEditDraft {
  billingCycle: BillingCycle;
  renewalDay: string;
  monthlyCost: string;
  currency: "USD" | "CNY";
}

function QuotaProgressBar({ pct }: { pct: number }) {
  const isLow = pct < 20;
  return (
    <div
      className="h-[3px] w-full overflow-hidden rounded-full"
      style={{ background: "var(--bg-subtle)" }}
    >
      <div
        className="h-full rounded-full transition-all duration-300"
        style={{
          width: `${Math.max(2, pct)}%`,
          background: isLow ? "var(--status-warning)" : "var(--ink-primary)",
          opacity: isLow ? 1 : 0.78,
        }}
      />
    </div>
  );
}

export function SubscriptionsTab({
  quotaCards,
  nowMs,
  loading,
  onRefresh,
}: SubscriptionsTabProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<BillingEditDraft>({
    billingCycle: "monthly",
    renewalDay: "",
    monthlyCost: "",
    currency: "USD",
  });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const overview = useMemo(() => {
    const totals = summarizeBillingTotals(quotaCards);

    let nearestRenewal: {
      accountName: string;
      dateLabel: string;
      countdownLabel: string;
      costLabel: string | null;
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
          costLabel: formatAccountCostLabel(row),
          daysUntil: info.daysUntil,
        };
      }
    }

    const milestones = extractQuotaMilestones(quotaCards, nowMs);
    const nearestReset = milestones[0] ?? null;
    const nearestResetDisp = nearestReset ? formatResetDisplay(nearestReset.timestamp, nowMs, false) : null;

    return { totals, nearestRenewal, nearestReset, nearestResetDisp };
  }, [quotaCards, nowMs]);

  const startEdit = (row: QuotaResetCardRow) => {
    setSaveError(null);
    setEditingId(row.id);
    setDraft({
      billingCycle: row.billingCycle ?? "monthly",
      renewalDay: row.renewalDay ? String(row.renewalDay) : "",
      monthlyCost:
        row.monthlyCostUsd !== null && row.monthlyCostUsd !== undefined ? String(row.monthlyCostUsd) : "",
      currency: row.currency,
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setSaveError(null);
  };

  const handleSave = async (row: QuotaResetCardRow) => {
    if (saving) return;
    setSaveError(null);

    let renewalDay: number | null = null;
    if (draft.billingCycle !== "payg" && draft.renewalDay.trim() !== "") {
      const parsedDay = Number(draft.renewalDay.trim());
      if (!Number.isFinite(parsedDay) || parsedDay < 1 || parsedDay > 31) {
        setSaveError("续费日请填写 1 到 31 之间的数字");
        return;
      }
      renewalDay = Math.round(parsedDay);
    }

    let monthlyCostUsd: number | null = null;
    if (draft.monthlyCost.trim() !== "") {
      const parsedCost = Number(draft.monthlyCost.trim());
      if (!Number.isFinite(parsedCost) || parsedCost < 0) {
        setSaveError("预计金额请输入有效数字");
        return;
      }
      monthlyCostUsd = Number(parsedCost.toFixed(2));
    }

    setSaving(true);
    try {
      const res = await desktopApi.updateEngineAccount(row.accountId, {
        engine: row.engine,
        renewalDay,
        monthlyCostUsd,
        currency: draft.currency,
        billingCycle: draft.billingCycle,
      });
      if (!res.ok) {
        setSaveError(res.error || "保存失败，请重试");
        return;
      }
      setEditingId(null);
      await onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const openAiSettings = () => {
    window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }));
  };

  if (loading && quotaCards.length === 0) {
    return (
      <div className="py-16 text-center" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-muted)" }}>
        正在读取模型账号额度与订阅信息…
      </div>
    );
  }

  if (quotaCards.length === 0) {
    return (
      <EmptyState
        icon={<Settings2 size={22} strokeWidth={1.6} />}
        title="还没有已连接的模型账号"
        body="在设置中连接 Claude、Codex、Gemini 等账号后，这里会自动追踪 5 小时与 7 天额度重置时间，并统计每月订阅预计付款金额。"
        action={
          <Button size="sm" variant="primary" onClick={openAiSettings}>
            前往连接模型账号
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Editorial 3-Metric Financial & Quota Summary */}
      <section
        className="grid grid-cols-1 overflow-hidden rounded-[18px] sm:grid-cols-3"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div
          className="flex flex-col justify-between gap-2 px-5 py-4"
          style={{ borderRight: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>本月预计付款</span>
          <div className="tp-tabular flex flex-col gap-0.5">
            <span
              style={{
                fontSize: 24,
                fontWeight: 500,
                lineHeight: 1.15,
                letterSpacing: "-0.025em",
                color: "var(--ink-primary)",
              }}
            >
              {overview.totals.totalUsd > 0 ? formatMoneyAmount(overview.totals.totalUsd, "USD") : "$0"}
            </span>
            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
              {overview.totals.totalUsd > 0
                ? `折合 ${formatMoneyAmount(overview.totals.totalCny, "CNY")} · ${overview.totals.configuredCount}/${quotaCards.length} 个已设金额`
                : "点击下方账号可快速填写月费"}
            </span>
          </div>
        </div>

        <div
          className="flex flex-col justify-between gap-2 px-5 py-4"
          style={{ borderRight: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>下一次续费</span>
          {overview.nearestRenewal ? (
            <div className="tp-tabular flex flex-col gap-0.5">
              <div className="flex items-baseline gap-2">
                <span
                  style={{
                    fontSize: 20,
                    fontWeight: 500,
                    lineHeight: 1.2,
                    letterSpacing: "-0.02em",
                    color: "var(--ink-primary)",
                  }}
                >
                  {overview.nearestRenewal.dateLabel}
                </span>
                <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}>
                  {overview.nearestRenewal.countdownLabel}
                </span>
              </div>
              <span className="truncate" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                {overview.nearestRenewal.accountName}
                {overview.nearestRenewal.costLabel ? ` · ${overview.nearestRenewal.costLabel}` : ""}
              </span>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              <span style={{ fontSize: 16, fontWeight: 400, color: "var(--ink-muted)" }}>未配置</span>
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                设置续费日后将在日历同步标出
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-col justify-between gap-2 px-5 py-4">
          <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>最近额度重置</span>
          {overview.nearestReset && overview.nearestResetDisp ? (
            <div className="tp-tabular flex flex-col gap-0.5">
              <span
                style={{
                  fontSize: 20,
                  fontWeight: 500,
                  lineHeight: 1.2,
                  letterSpacing: "-0.02em",
                  color: "var(--ink-primary)",
                }}
              >
                {overview.nearestResetDisp.countdown}
              </span>
              <span className="truncate" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                {overview.nearestReset.accountName} · {overview.nearestResetDisp.exact}
              </span>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              <span style={{ fontSize: 16, fontWeight: 400, color: "var(--ink-muted)" }}>暂无倒计时</span>
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                按量计费账号无固定重置窗口
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Connected Accounts Ledger */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
            已连接模型账号 · {quotaCards.length}
          </span>
          <button
            type="button"
            onClick={openAiSettings}
            className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
            style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}
          >
            在设置中管理账号
          </button>
        </div>

        <div className="flex flex-col gap-3">
          {quotaCards.map((row) => {
            const fiveReset = formatResetDisplay(row.fiveHourResetsAt, nowMs, false);
            const sevenReset = formatResetDisplay(row.sevenDayResetsAt, nowMs, false);
            const unifiedModel = getUnifiedModelQuota(row);
            const unifiedReset = unifiedModel ? formatResetDisplay(unifiedModel.resetsAt, nowMs, false) : null;
            const renewalInfo = row.billingCycle === "payg" ? null : computeNextRenewal(row.renewalDay, nowMs);
            const costLabel = formatAccountCostLabel(row);
            const isEditing = editingId === row.id;

            const hasStandardWindows = row.fiveHourLeft !== null || row.sevenDayLeft !== null;

            return (
              <article
                key={row.id}
                className="flex flex-col overflow-hidden rounded-[16px] transition-colors"
                style={{
                  background: "var(--bg-card)",
                  border: isEditing ? "0.5px solid var(--edge-strong)" : "0.5px solid var(--edge-hairline)",
                }}
              >
                {/* Top Identity & Cost Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-3.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <BrandLogo slug={row.brandSlug} name={row.engineTag} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="truncate"
                          style={{
                            fontSize: 14.5,
                            fontWeight: 500,
                            color: "var(--ink-primary)",
                            letterSpacing: "-0.01em",
                          }}
                        >
                          {row.accountName}
                        </span>
                        {row.planLabel ? (
                          <span
                            className="shrink-0 rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              fontWeight: 400,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-secondary)",
                            }}
                          >
                            {row.planLabel}
                          </span>
                        ) : row.accountName.toLowerCase() !== row.engineTag.toLowerCase() ? (
                          <span
                            className="shrink-0 rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              fontWeight: 400,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-tertiary)",
                            }}
                          >
                            {row.engineTag}
                          </span>
                        ) : null}
                      </div>

                      <div
                        className="tp-tabular mt-0.5 flex flex-wrap items-center gap-2"
                        style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}
                      >
                        {renewalInfo ? (
                          <span className="inline-flex items-center gap-1">
                            <Calendar size={11} strokeWidth={1.7} />
                            每月 {row.renewalDay} 日 · {renewalInfo.countdownLabel}
                          </span>
                        ) : row.billingCycle === "payg" ? (
                          <span>按量付费 · 无固定续费日</span>
                        ) : (
                          <span>未设置续费日</span>
                        )}

                        {row.tokensToday > 0 ? (
                          <>
                            <span style={{ color: "var(--ink-muted)" }}>·</span>
                            <span>
                              今日用量{" "}
                              {row.tokensToday >= 1000
                                ? `${(row.tokensToday / 1000).toFixed(1)}k`
                                : `${row.tokensToday}`}
                            </span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {/* Right Price + Inline Edit Trigger */}
                  <div className="flex shrink-0 items-center gap-2.5">
                    <div className="tp-tabular text-right">
                      {costLabel ? (
                        <span style={{ fontSize: 14.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                          {costLabel}
                        </span>
                      ) : (
                        <span style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-muted)" }}>未设金额</span>
                      )}
                    </div>

                    <button
                      type="button"
                      aria-label={isEditing ? "收起订阅编辑" : `编辑「${row.accountName}」续费与金额`}
                      title="设置续费日与预计金额"
                      onClick={() => (isEditing ? cancelEdit() : startEdit(row))}
                      className="inline-flex h-7 items-center gap-1 rounded-[8px] border-0 px-2.5 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: isEditing ? "var(--bg-subtle)" : "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        fontSize: 11.5,
                        fontWeight: 400,
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {isEditing ? <X size={12} /> : <Pencil size={11.5} />}
                      <span>{isEditing ? "收起" : "编辑"}</span>
                    </button>
                  </div>
                </div>

                {/* Quota Windows Body */}
                <div
                  className="flex flex-col gap-3 px-5 py-3.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)", background: "var(--bg-elevated)" }}
                >
                  {hasStandardWindows ? (
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      {row.fiveHourLeft !== null ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}>
                              5 小时额度
                            </span>
                            <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                              剩余 {row.fiveHourLeft}%
                              {fiveReset ? (
                                <span style={{ fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                  {" "}
                                  · {fiveReset.countdown}重置
                                  {fiveReset.exact ? `（${fiveReset.exact}）` : ""}
                                </span>
                              ) : null}
                            </span>
                          </div>
                          <QuotaProgressBar pct={row.fiveHourLeft} />
                        </div>
                      ) : null}

                      {row.sevenDayLeft !== null ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}>
                              7 天周期额度
                            </span>
                            <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                              剩余 {row.sevenDayLeft}%
                              {sevenReset ? (
                                <span style={{ fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                  {" "}
                                  · {sevenReset.exact ? `${sevenReset.exact} 重置` : `${sevenReset.countdown}重置`}
                                </span>
                              ) : null}
                            </span>
                          </div>
                          <QuotaProgressBar pct={row.sevenDayLeft} />
                        </div>
                      ) : null}
                    </div>
                  ) : unifiedModel ? (
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}>
                          模型额度池
                        </span>
                        <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                          剩余 {unifiedModel.leftPct}%
                          {unifiedReset ? (
                            <span style={{ fontWeight: 400, color: "var(--ink-tertiary)" }}>
                              {" "}
                              · {unifiedReset.exact ? `${unifiedReset.exact} 重置` : `${unifiedReset.countdown}重置`}
                            </span>
                          ) : null}
                        </span>
                      </div>
                      <QuotaProgressBar pct={unifiedModel.leftPct} />
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                      {row.resetLabel || "已连接就绪 · 按量计费或无固定重置窗口"}
                    </div>
                  )}
                </div>

                {/* Inline Billing Quick-Edit Drawer */}
                {isEditing ? (
                  <div
                    className="tp-rise flex flex-col gap-3.5 px-5 py-4"
                    style={{
                      borderTop: "0.5px solid var(--edge-hairline)",
                      background: "var(--bg-subtle)",
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                        订阅与续费设置
                      </span>

                      {/* Billing Cycle Segmented Pills */}
                      <div
                        className="inline-flex items-center gap-0.5 rounded-[9px] p-0.5"
                        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                      >
                        {(["monthly", "yearly", "payg"] as const).map((cycle) => {
                          const active = draft.billingCycle === cycle;
                          return (
                            <button
                              key={cycle}
                              type="button"
                              onClick={() => setDraft((prev) => ({ ...prev, billingCycle: cycle }))}
                              className="rounded-[7px] border-0 px-2.5 py-1 cursor-pointer transition-colors"
                              style={{
                                background: active ? "var(--accent)" : "transparent",
                                color: active ? "var(--accent-ink)" : "var(--ink-secondary)",
                                fontSize: 11.5,
                                fontWeight: active ? 500 : 400,
                              }}
                            >
                              {BILLING_CYCLE_LABEL[cycle]}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="flex flex-col gap-1">
                        <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                          每月续费日（1–31）
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={31}
                          disabled={draft.billingCycle === "payg"}
                          value={draft.billingCycle === "payg" ? "" : draft.renewalDay}
                          onChange={(e) => setDraft((prev) => ({ ...prev, renewalDay: e.target.value }))}
                          placeholder={draft.billingCycle === "payg" ? "按量无需设置" : "例如 15"}
                          className="tp-input tp-tabular"
                        />
                      </label>

                      <label className="flex flex-col gap-1">
                        <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                          {draft.billingCycle === "payg" ? "每月预计消费" : "预计月费金额"}
                        </span>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={draft.monthlyCost}
                          onChange={(e) => setDraft((prev) => ({ ...prev, monthlyCost: e.target.value }))}
                          placeholder="例如 20 或 200"
                          className="tp-input tp-tabular"
                        />
                      </label>

                      <div className="flex flex-col gap-1">
                        <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>币种</span>
                        <div className="flex h-[34px] items-center gap-1.5">
                          {(["USD", "CNY"] as const).map((cur) => {
                            const active = draft.currency === cur;
                            return (
                              <button
                                key={cur}
                                type="button"
                                onClick={() => setDraft((prev) => ({ ...prev, currency: cur }))}
                                className="flex-1 rounded-[9px] py-1.5 cursor-pointer transition-colors"
                                style={{
                                  background: active ? "var(--accent)" : "var(--bg-elevated)",
                                  color: active ? "var(--accent-ink)" : "var(--ink-secondary)",
                                  border: active
                                    ? "0.5px solid var(--accent)"
                                    : "0.5px solid var(--edge-hairline)",
                                  fontSize: 12,
                                  fontWeight: active ? 500 : 400,
                                }}
                              >
                                {cur === "USD" ? "USD ($)" : "CNY (¥)"}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    {saveError ? (
                      <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{saveError}</div>
                    ) : null}

                    <div className="flex items-center justify-end gap-2">
                      <Button size="xs" variant="ghost" disabled={saving} onClick={cancelEdit}>
                        取消
                      </Button>
                      <Button
                        size="xs"
                        variant="primary"
                        disabled={saving}
                        onClick={() => void handleSave(row)}
                      >
                        <Check size={12} />
                        {saving ? "保存中…" : "保存设置"}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
