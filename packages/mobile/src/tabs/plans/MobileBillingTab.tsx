import React, { useMemo, useState } from "react";
import { Calendar, ChevronRight, CreditCard, Pencil, RefreshCw, X } from "lucide-react";
import {
  clampPct,
  daysUntilDate,
  formatResetDisplay,
  getNextRenewalDate,
  parseResetTimestamp,
  type QuotaResetCardRow,
} from "./types.ts";

function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0";
  return amount % 1 === 0 ? `$${amount.toFixed(0)}` : `$${amount.toFixed(2)}`;
}

function getEffectiveMonthlyUsd(row: QuotaResetCardRow): number {
  if (typeof row.monthlyCostUsd !== "number" || !Number.isFinite(row.monthlyCostUsd) || row.monthlyCostUsd <= 0) {
    return 0;
  }
  return row.monthlyCostUsd;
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

export interface MobileBillingSummaryCardProps {
  quotaCards: QuotaResetCardRow[];
  nowMs: number;
  loading: boolean;
  onOpenBillingTab: () => void;
}

export function MobileBillingSummaryCard({
  quotaCards,
  nowMs,
  loading,
  onOpenBillingTab,
}: MobileBillingSummaryCardProps) {
  const totalMonthlyUsd = useMemo(
    () => quotaCards.reduce((sum, row) => sum + getEffectiveMonthlyUsd(row), 0),
    [quotaCards],
  );

  const nextRenewal = useMemo(() => {
    const withRenewal = quotaCards
      .filter((r): r is QuotaResetCardRow & { renewalDay: number } => Boolean(r.renewalDay))
      .map((r) => {
        const nextDate = getNextRenewalDate(r.renewalDay, nowMs);
        return { row: r, date: nextDate, daysLeft: daysUntilDate(nextDate, nowMs) };
      })
      .sort((a, b) => a.daysLeft - b.daysLeft);
    return withRenewal[0] ?? null;
  }, [quotaCards, nowMs]);

  const lowestQuota = useMemo(() => {
    let best: { engineTag: string; pct: number; label: string } | null = null;
    for (const r of quotaCards) {
      const candidates: Array<{ label: string; pct: number }> = [];
      if (r.fiveHourLeft !== null) candidates.push({ label: "5h", pct: r.fiveHourLeft });
      if (r.sevenDayLeft !== null) candidates.push({ label: "7d", pct: r.sevenDayLeft });
      const u = getUnifiedModelQuota(r);
      if (candidates.length === 0 && u) candidates.push({ label: "额度", pct: u.leftPct });
      for (const c of candidates) {
        if (!best || c.pct < best.pct) {
          best = { engineTag: r.engineTag, pct: c.pct, label: c.label };
        }
      }
    }
    return best;
  }, [quotaCards]);

  return (
    <button
      type="button"
      onClick={onOpenBillingTab}
      className="tp-tap"
      style={{
        width: "100%",
        padding: "11px 13px",
        borderRadius: 16,
        background: "var(--m-surface)",
        border: "0.5px solid var(--m-border)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        textAlign: "left",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
        <span
          style={{
            width: 32,
            height: 32,
            borderRadius: 10,
            background: "var(--m-subtle)",
            color: "var(--m-ink)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <CreditCard size={15} strokeWidth={1.8} />
        </span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--m-ink)" }}>订阅与重置</span>
            <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--m-ink)" }}>
              {formatUsd(totalMonthlyUsd)} / 月
            </span>
          </div>
          <div
            className="tp-tabular"
            style={{
              fontSize: 11.5,
              color: "var(--m-ink-3)",
              marginTop: 2,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {loading && quotaCards.length === 0
              ? "正在同步账号额度…"
              : nextRenewal
                ? `下次续费：${nextRenewal.row.accountName} ${nextRenewal.date.getMonth() + 1}/${nextRenewal.date.getDate()}（${nextRenewal.daysLeft === 0 ? "今天" : `${nextRenewal.daysLeft}天后`}）`
                : lowestQuota
                  ? `${lowestQuota.engineTag} ${lowestQuota.label} 剩余 ${lowestQuota.pct}%`
                  : `${quotaCards.length} 个已连接账号 · 点击设置续费日与月费`}
          </div>
        </div>
      </div>
      <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
    </button>
  );
}

function QuotaMeter({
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
        <span style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-2)" }}>{label}</span>
        <span
          className="tp-tabular"
          style={{
            fontSize: 12,
            fontWeight: 500,
            color: isLow ? "var(--status-warning, #D97706)" : "var(--m-ink)",
          }}
        >
          剩 {leftPct}%
          {resetInfo ? (
            <span style={{ fontWeight: 400, color: "var(--m-ink-3)" }}>
              {" "}
              · {resetInfo.countdown}
              {resetInfo.exact ? `（${resetInfo.exact}）` : ""}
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
            background: isLow ? "var(--status-warning, #D97706)" : "var(--m-ink)",
            transition: "width 240ms ease",
          }}
        />
      </div>
    </div>
  );
}

export interface MobileBillingTabProps {
  quotaCards: QuotaResetCardRow[];
  nowMs: number;
  loading: boolean;
  onRefresh: () => void;
  onSaveAccountBilling: (
    accountId: string,
    patch: {
      engine?: string;
      renewalDay: number | null;
      monthlyCostUsd: number | null;
      billingCycle: "monthly" | "yearly" | "payg" | null;
    },
  ) => Promise<boolean>;
}

export function MobileBillingTab({
  quotaCards,
  nowMs,
  loading,
  onRefresh,
  onSaveAccountBilling,
}: MobileBillingTabProps) {
  const [editingRow, setEditingRow] = useState<QuotaResetCardRow | null>(null);
  const [renewalDayDraft, setRenewalDayDraft] = useState("");
  const [costDraft, setCostDraft] = useState("");
  const [cycleDraft, setCycleDraft] = useState<"monthly" | "yearly" | "payg">("monthly");
  const [saving, setSaving] = useState(false);

  const totalMonthlyUsd = useMemo(
    () => quotaCards.reduce((sum, row) => sum + getEffectiveMonthlyUsd(row), 0),
    [quotaCards],
  );

  const billedCount = useMemo(
    () => quotaCards.filter((row) => getEffectiveMonthlyUsd(row) > 0).length,
    [quotaCards],
  );

  const upcomingRenewals = useMemo(
    () =>
      quotaCards
        .filter((r): r is QuotaResetCardRow & { renewalDay: number } => Boolean(r.renewalDay))
        .map((r) => {
          const nextDate = getNextRenewalDate(r.renewalDay, nowMs);
          return {
            row: r,
            date: nextDate,
            daysLeft: daysUntilDate(nextDate, nowMs),
          };
        })
        .sort((a, b) => a.daysLeft - b.daysLeft),
    [quotaCards, nowMs],
  );

  const openEditor = (row: QuotaResetCardRow) => {
    setEditingRow(row);
    setRenewalDayDraft(row.renewalDay ? String(row.renewalDay) : "");
    setCostDraft(typeof row.monthlyCostUsd === "number" ? String(row.monthlyCostUsd) : "");
    setCycleDraft(row.billingCycle ?? "monthly");
  };

  const handleSave = async () => {
    if (!editingRow || saving) return;
    setSaving(true);
    try {
      const parsedDay = renewalDayDraft.trim() ? Math.round(Number(renewalDayDraft.trim())) : null;
      const validDay = parsedDay !== null && Number.isFinite(parsedDay) && parsedDay >= 1 && parsedDay <= 31 ? parsedDay : null;

      const parsedCost = costDraft.trim() ? Number(costDraft.trim()) : null;
      const validCost = parsedCost !== null && Number.isFinite(parsedCost) && parsedCost >= 0 ? parsedCost : null;

      const ok = await onSaveAccountBilling(editingRow.accountId, {
        engine: editingRow.engine,
        renewalDay: validDay,
        monthlyCostUsd: validCost,
        billingCycle: cycleDraft,
      });
      if (ok) {
        setEditingRow(null);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Hero Summary Card */}
      <section
        style={{
          padding: "16px 16px 14px",
          borderRadius: 18,
          background: "var(--m-surface)",
          border: "0.5px solid var(--m-border)",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-3)" }}>预估月度订阅账单</div>
            <div
              className="tp-tabular"
              style={{
                fontSize: 28,
                fontWeight: 500,
                letterSpacing: "-0.03em",
                color: "var(--m-ink)",
                marginTop: 4,
                lineHeight: 1.1,
              }}
            >
              {formatUsd(totalMonthlyUsd)}
              <span style={{ fontSize: 13, fontWeight: 400, color: "var(--m-ink-3)", marginLeft: 4 }}>
                / 月
              </span>
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            aria-label="刷新配额与订阅"
            className="tp-tap"
            style={{
              height: 30,
              minHeight: 30,
              padding: "0 10px",
              borderRadius: 999,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-card-soft)",
              color: "var(--m-ink-2)",
              fontSize: 11.5,
              fontWeight: 500,
              gap: 4,
            }}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : undefined} />
            <span>刷新</span>
          </button>
        </div>

        <div
          className="tp-hairline-t"
          style={{
            paddingTop: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 12,
            color: "var(--m-ink-3)",
          }}
        >
          <span className="tp-tabular">
            已连接 {quotaCards.length} 个账号 · 已记账 {billedCount} 项
          </span>
          <span className="tp-tabular">
            {upcomingRenewals[0]
              ? `最近续费 ${upcomingRenewals[0].date.getMonth() + 1}/${upcomingRenewals[0].date.getDate()}`
              : "未设置续费日"}
          </span>
        </div>
      </section>

      {/* Upcoming Renewals Strip */}
      {upcomingRenewals.length > 0 && (
        <section
          style={{
            borderRadius: 16,
            background: "var(--m-surface)",
            border: "0.5px solid var(--m-border)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "10px 14px 8px",
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              fontWeight: 500,
              color: "var(--m-ink-3)",
            }}
          >
            <Calendar size={12.5} />
            <span>即将续费</span>
          </div>
          {upcomingRenewals.map(({ row, date, daysLeft }, idx) => (
            <div
              key={row.id}
              className="tp-hairline-t"
              style={{
                padding: "9px 14px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>{row.accountName}</span>
                <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginLeft: 7 }}>
                  每月 {row.renewalDay} 日
                </span>
              </div>
              <div className="tp-tabular" style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                {row.monthlyCostUsd !== null && row.monthlyCostUsd > 0 && (
                  <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--m-ink)" }}>
                    {formatUsd(row.monthlyCostUsd)}
                  </span>
                )}
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 500,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: daysLeft <= 3 ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                    color: daysLeft <= 3 ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                  }}
                >
                  {daysLeft === 0
                    ? "今天"
                    : `${date.getMonth() + 1}/${date.getDate()} · ${daysLeft}天后`}
                </span>
              </div>
            </div>
          ))}
        </section>
      )}

      {/* Per-Account Quotas & Billing Cards */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "2px 2px 0" }}>
        <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--m-ink-2)" }}>
          账号配额与账单
        </span>
        <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>点击编辑可设置续费日与月费</span>
      </div>

      {quotaCards.length === 0 ? (
        <div
          style={{
            padding: "28px 16px",
            borderRadius: 16,
            background: "var(--m-card-soft)",
            border: "0.5px solid var(--m-hairline)",
            textAlign: "center",
            fontSize: 13,
            color: "var(--m-ink-3)",
          }}
        >
          {loading ? "正在读取宿主机引擎账号…" : "暂无已连接的模型账号"}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {quotaCards.map((row) => {
            const fiveReset = formatResetDisplay(row.fiveHourResetsAt, nowMs, false);
            const sevenReset = formatResetDisplay(row.sevenDayResetsAt, nowMs, false);
            const unifiedModel = getUnifiedModelQuota(row);
            const hasFive = row.fiveHourLeft !== null;
            const hasSeven = row.sevenDayLeft !== null;

            return (
              <div
                key={row.id}
                style={{
                  padding: "13px 14px",
                  borderRadius: 16,
                  background: "var(--m-surface)",
                  border: "0.5px solid var(--m-border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                    <span
                      style={{
                        width: 6.5,
                        height: 6.5,
                        borderRadius: 999,
                        background: row.isLow ? "var(--status-warning, #D97706)" : "var(--status-online, #16A34A)",
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        fontSize: 14,
                        fontWeight: 500,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {row.accountName}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 500,
                        padding: "1px 6px",
                        borderRadius: 6,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink-3)",
                        flexShrink: 0,
                      }}
                    >
                      {row.planLabel || row.engineTag}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => openEditor(row)}
                    className="tp-tap"
                    style={{
                      height: 26,
                      minHeight: 26,
                      padding: "0 9px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "var(--m-ink-2)",
                      fontSize: 11.5,
                      fontWeight: 500,
                      gap: 4,
                      flexShrink: 0,
                    }}
                  >
                    <Pencil size={11} />
                    <span>编辑</span>
                  </button>
                </div>

                {/* Billing Metadata Strip */}
                <div
                  className="tp-tabular"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    fontSize: 12,
                    color: "var(--m-ink-2)",
                  }}
                >
                  <span>
                    {row.monthlyCostUsd !== null && row.monthlyCostUsd > 0
                      ? `${formatUsd(row.monthlyCostUsd)} / 月${row.costSource === "plan" ? " · 按套餐" : ""}`
                      : row.billingCycle === "payg"
                        ? "按量计费"
                        : "未填月费"}
                  </span>
                  <span style={{ color: "var(--m-ink-muted)" }}>·</span>
                  <span>
                    {row.renewalDay ? `每月 ${row.renewalDay} 日续费` : "未设续费日"}
                  </span>
                </div>

                {/* 5h & 7d Quota Progress Bars */}
                {(hasFive || hasSeven) && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {hasFive && row.fiveHourLeft !== null && (
                      <QuotaMeter label="5 小时窗口" leftPct={row.fiveHourLeft} resetInfo={fiveReset} />
                    )}
                    {hasSeven && row.sevenDayLeft !== null && (
                      <QuotaMeter label="7 天窗口" leftPct={row.sevenDayLeft} resetInfo={sevenReset} />
                    )}
                  </div>
                )}

                {!hasFive && !hasSeven && unifiedModel && (
                  <QuotaMeter
                    label="模型配额池"
                    leftPct={unifiedModel.leftPct}
                    resetInfo={formatResetDisplay(unifiedModel.resetsAt, nowMs, false)}
                  />
                )}

                {!hasFive && !hasSeven && !unifiedModel && (
                  <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                    {row.resetLabel || "已连接就绪 · 按量计费或无固定重置窗口"}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Inline Bottom Edit Sheet for renewalDay / monthlyCostUsd */}
      {editingRow && (
        <div className="tp-sheet-backdrop" onClick={() => setEditingRow(null)} style={{ zIndex: 110 }}>
          <div
            className="tp-sheet-panel tp-safe-bottom"
            onClick={(e) => e.stopPropagation()}
            style={{ padding: "16px 16px 24px", display: "flex", flexDirection: "column", gap: 14 }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div>
                <div style={{ fontSize: 15.5, fontWeight: 500, color: "var(--m-ink)" }}>
                  编辑订阅信息
                </div>
                <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2 }}>
                  {editingRow.accountName} · {editingRow.engineTag}
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setEditingRow(null)}
                className="tp-tap"
                style={{
                  width: 32,
                  minWidth: 32,
                  height: 32,
                  minHeight: 32,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Billing Cycle */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <label style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-3)" }}>计费方式</label>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
                {(
                  [
                    { id: "monthly", label: "按月订阅" },
                    { id: "yearly", label: "按年折月" },
                    { id: "payg", label: "按量计费" },
                  ] as const
                ).map((opt) => {
                  const active = cycleDraft === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCycleDraft(opt.id)}
                      style={{
                        height: 36,
                        borderRadius: 10,
                        border: active ? "none" : "0.5px solid var(--m-border)",
                        background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                        color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                        fontSize: 12.5,
                        fontWeight: 500,
                        cursor: "pointer",
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Monthly Cost USD */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <label style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-3)" }}>
                每月费用（USD，如 20 / 100 / 200）
              </label>
              <input
                type="number"
                inputMode="decimal"
                min={0}
                step="0.01"
                value={costDraft}
                onChange={(e) => setCostDraft(e.target.value)}
                placeholder="例如 20"
                style={{
                  width: "100%",
                  height: 40,
                  borderRadius: 11,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  padding: "0 12px",
                  fontSize: 14,
                  outline: "none",
                }}
              />
            </div>

            {/* Renewal Day */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <label style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-3)" }}>
                每月续费日期（1 – 31 号，留空表示清除）
              </label>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={31}
                value={renewalDayDraft}
                onChange={(e) => setRenewalDayDraft(e.target.value)}
                placeholder="例如 15"
                style={{
                  width: "100%",
                  height: 40,
                  borderRadius: 11,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  padding: "0 12px",
                  fontSize: 14,
                  outline: "none",
                }}
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="tp-tap"
                style={{
                  height: 38,
                  padding: "0 16px",
                  borderRadius: 11,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 13.5,
                  fontWeight: 500,
                }}
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="tp-tap"
                style={{
                  height: 38,
                  padding: "0 20px",
                  borderRadius: 11,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 13.5,
                  fontWeight: 500,
                }}
              >
                {saving ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
