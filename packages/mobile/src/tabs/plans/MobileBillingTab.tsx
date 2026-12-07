import React, { useMemo, useRef, useState } from "react";
import { Calendar, Check, ChevronDown, ChevronRight, Pencil, RefreshCw, X } from "lucide-react";
import { BrandLogoIcon, engineToBrand } from "../../lib/brandModels.tsx";
import {
  daysUntilDate,
  formatCurrencyAmount,
  formatMultiCurrencyTotals,
  formatResetDisplay,
  getEffectiveMonthlyUsd,
  getNextRenewalDate,
  type QuotaResetCardRow,
} from "./types.ts";

export interface MobileSubscriptionSheetProps {
  open: boolean;
  onClose: () => void;
  quotaCards: QuotaResetCardRow[];
  nowMs: number;
  loading: boolean;
  initialEditAccountId?: string | null;
  onRefresh: () => void;
  onSaveAccountBilling: (
    accountId: string,
    patch: {
      engine?: string;
      renewalDay?: number | null;
      monthlyCostUsd: number | null;
      billingCycle: "monthly" | "yearly" | "payg" | null;
    },
  ) => Promise<boolean>;
}

export function MobileSubscriptionSheet({
  open,
  onClose,
  quotaCards,
  nowMs,
  loading,
  initialEditAccountId,
  onRefresh,
  onSaveAccountBilling,
}: MobileSubscriptionSheetProps) {
  const [editingId, setEditingId] = useState<string | null>(initialEditAccountId ?? null);
  const [renewalDayDraft, setRenewalDayDraft] = useState("");
  const [manualRenewalOpen, setManualRenewalOpen] = useState(false);
  const [focusField, setFocusField] = useState<"cost" | "renewalDay">("cost");
  const [costDraft, setCostDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const appliedInitialEditRef = useRef<string | null>(null);

  const totalMonthlyLabel = useMemo(
    () => formatMultiCurrencyTotals(quotaCards),
    [quotaCards],
  );

  const startEdit = (row: QuotaResetCardRow, field: "cost" | "renewalDay" = "cost") => {
    setEditingId(row.accountId);
    setRenewalDayDraft(row.renewalDay ? String(row.renewalDay) : "");
    setManualRenewalOpen(false);
    setFocusField(field);
    setCostDraft(typeof row.monthlyCostUsd === "number" ? String(row.monthlyCostUsd) : "");
  };

  React.useEffect(() => {
    if (!open) {
      appliedInitialEditRef.current = null;
      setEditingId(null);
      setManualRenewalOpen(false);
      return;
    }
    if (initialEditAccountId && appliedInitialEditRef.current !== initialEditAccountId) {
      const target = quotaCards.find((r) => r.accountId === initialEditAccountId);
      if (target) {
        appliedInitialEditRef.current = initialEditAccountId;
        startEdit(target);
      }
    }
  }, [open, initialEditAccountId, quotaCards]);

  if (!open) return null;

  const handleSave = async (row: QuotaResetCardRow) => {
    if (saving) return;
    setSaving(true);
    try {
      const isAutoRenewal = row.renewalDaySource === "auto" && Boolean(row.renewalDay);
      const parsedDay = renewalDayDraft.trim() ? Math.round(Number(renewalDayDraft.trim())) : null;
      const validDay =
        parsedDay !== null && Number.isFinite(parsedDay) && parsedDay >= 1 && parsedDay <= 31 ? parsedDay : null;

      const parsedCost = costDraft.trim() ? Number(costDraft.trim()) : null;
      const validCost = parsedCost !== null && Number.isFinite(parsedCost) && parsedCost >= 0 ? parsedCost : null;

      const shouldSendRenewalDay = !isAutoRenewal || manualRenewalOpen;
      const ok = await onSaveAccountBilling(row.accountId, {
        engine: row.engine,
        ...(shouldSendRenewalDay ? { renewalDay: validDay } : {}),
        monthlyCostUsd: validCost,
        billingCycle: row.billingCycle ?? "monthly",
      });
      if (ok) {
        setEditingId(null);
        setManualRenewalOpen(false);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        background: "rgba(0, 0, 0, 0.36)",
        backdropFilter: "blur(3px)",
        WebkitBackdropFilter: "blur(3px)",
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "var(--m-canvas)",
          borderTopLeftRadius: 22,
          borderTopRightRadius: 22,
          borderTop: "0.5px solid var(--m-border)",
          maxHeight: "82vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          paddingBottom: "max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 16px)",
        }}
      >
        {/* Drag indicator */}
        <div style={{ display: "flex", justifyContent: "center", paddingTop: 8, paddingBottom: 4 }}>
          <span
            style={{
              width: 34,
              height: 4,
              borderRadius: 999,
              background: "var(--m-hairline)",
            }}
          />
        </div>

        {/* Sheet Header */}
        <div
          className="tp-hairline-b"
          style={{
            padding: "8px 16px 12px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div>
            <div style={{ fontSize: 16, fontWeight: 500, color: "var(--m-ink)", letterSpacing: "-0.01em" }}>
              订阅与续费设置
            </div>
            <div className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)", marginTop: 2 }}>
              本月订阅合计 {totalMonthlyLabel} · {quotaCards.length} 项订阅
            </div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              disabled={loading}
              onClick={onRefresh}
              aria-label="刷新订阅状态"
              className="tp-tap"
              style={{
                width: 32,
                minWidth: 32,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
              }}
            >
              <RefreshCw size={13.5} className={loading ? "animate-spin" : undefined} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="tp-tap"
              style={{
                width: 32,
                minWidth: 32,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: "var(--m-subtle)",
                color: "var(--m-ink-2)",
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Subscription List */}
        <div
          className="tp-scroll-y"
          style={{
            flex: 1,
            minHeight: 0,
            padding: "12px 16px 8px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {quotaCards.length === 0 ? (
            <div
              style={{
                padding: "32px 16px",
                borderRadius: 16,
                background: "var(--m-surface)",
                border: "0.5px solid var(--m-border)",
                textAlign: "center",
                fontSize: 13,
                color: "var(--m-ink-3)",
              }}
            >
              暂无已连接的订阅账号
            </div>
          ) : (
            quotaCards.map((row) => {
              const isEditing = editingId === row.accountId;
              const isPayg = row.billingCycle === "payg";
              const isAutoRenewal = row.renewalDaySource === "auto" && Boolean(row.renewalDay);
              const monthlyUsd = getEffectiveMonthlyUsd(row);
              const nextRenewal = !isPayg && row.renewalDay ? getNextRenewalDate(row.renewalDay, nowMs) : null;
              const daysLeft = nextRenewal ? daysUntilDate(nextRenewal, nowMs) : null;
              const sevenDisp = formatResetDisplay(row.sevenDayResetsAt, nowMs, true);

              return (
                <div
                  key={row.id}
                  style={{
                    borderRadius: 16,
                    background: "var(--m-surface)",
                    border: "0.5px solid var(--m-border)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      padding: "12px 14px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                        {(() => {
                          const brand = engineToBrand(row.engine);
                          return brand ? <BrandLogoIcon brand={brand} size={15} /> : null;
                        })()}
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
                        {row.planLabel && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 400,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-3)",
                              flexShrink: 0,
                            }}
                          >
                            {row.planLabel}
                          </span>
                        )}
                      </div>
                      {row.email && (
                        <div
                          style={{
                            marginTop: 2,
                            fontSize: 11.5,
                            color: "var(--m-ink-3)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {row.email}
                        </div>
                      )}
                      <div
                        className="tp-tabular"
                        style={{
                          marginTop: 4,
                          display: "flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 8,
                          fontSize: 12,
                          color: "var(--m-ink-3)",
                        }}
                      >
                        {isPayg ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 3.5 }}>
                            <Calendar size={11.5} />
                            按量计费
                          </span>
                        ) : row.renewalDay ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 3.5 }}>
                            <Calendar size={11.5} />
                            {`每月 ${row.renewalDay} 日续费${row.renewalDaySource === "auto" ? " · 自动识别" : ""}${daysLeft !== null ? `（${daysLeft === 0 ? "今天" : `${daysLeft}天后`}）` : ""}`}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => startEdit(row, "renewalDay")}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3.5,
                              border: "none",
                              background: "transparent",
                              padding: 0,
                              fontSize: 12,
                              fontWeight: 450,
                              color: "var(--m-ink-2)",
                              cursor: "pointer",
                              textDecoration: "underline",
                              textUnderlineOffset: 2,
                              WebkitTapHighlightColor: "transparent",
                            }}
                          >
                            <Calendar size={11.5} />
                            <span>未设置续费日 · 点击设置</span>
                          </button>
                        )}
                        {sevenDisp && (
                          <span>
                            7天重置 {sevenDisp.exact || sevenDisp.countdown}
                          </span>
                        )}
                      </div>
                    </div>

                    <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                      <span
                        className="tp-tabular"
                        style={{
                          fontSize: 14,
                          fontWeight: 500,
                          color: monthlyUsd > 0 ? "var(--m-ink)" : "var(--m-ink-3)",
                        }}
                      >
                        {monthlyUsd > 0 ? `${formatCurrencyAmount(monthlyUsd, row.currency)}/月` : "未定价"}
                      </span>
                      <button
                        type="button"
                        aria-label={`编辑 ${row.accountName}`}
                        onClick={() => (isEditing ? setEditingId(null) : startEdit(row))}
                        className="tp-tap"
                        style={{
                          width: 30,
                          minWidth: 30,
                          height: 30,
                          minHeight: 30,
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: isEditing ? "var(--m-capsule-bg)" : "var(--m-card-soft)",
                          color: isEditing ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                        }}
                      >
                        {isEditing ? <X size={13} /> : <Pencil size={12.5} />}
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <div
                      className="tp-hairline-t"
                      style={{
                        padding: "12px 14px 14px",
                        background: "var(--m-card-soft)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "1fr 1fr",
                          gap: 8,
                        }}
                      >
                        {isAutoRenewal && !manualRenewalOpen ? (
                          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>每月续费日（自动读取）</span>
                            <div
                              className="tp-tabular"
                              style={{
                                height: 36,
                                padding: "0 10px",
                                borderRadius: 10,
                                border: "0.5px solid var(--m-hairline)",
                                background: "var(--m-subtle)",
                                color: "var(--m-ink-2)",
                                fontSize: 13,
                                display: "flex",
                                alignItems: "center",
                                gap: 5,
                              }}
                            >
                              <Calendar size={12.5} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                              <span>{row.renewalDay ? `每月 ${row.renewalDay} 日` : "自动识别"}</span>
                            </div>
                          </div>
                        ) : (
                          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                              {row.renewalDaySource === "auto" ? "手动校准续费日 (1-31)" : "每月续费日 (选填 1-31)"}
                            </span>
                            <input
                              autoFocus={focusField === "renewalDay"}
                              type="number"
                              min={1}
                              max={31}
                              inputMode="numeric"
                              value={renewalDayDraft}
                              onChange={(e) => setRenewalDayDraft(e.target.value)}
                              placeholder="选填，如 15"
                              className="tp-tabular"
                              style={{
                                height: 36,
                                padding: "0 10px",
                                borderRadius: 10,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                fontSize: 13.5,
                                outline: "none",
                              }}
                            />
                          </label>
                        )}
                        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                          <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                            月费 ({(row.currency || "USD").toUpperCase()})
                          </span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            inputMode="decimal"
                            value={costDraft}
                            onChange={(e) => setCostDraft(e.target.value)}
                            placeholder="如 20 或 200"
                            className="tp-tabular"
                            style={{
                              height: 36,
                              padding: "0 10px",
                              borderRadius: 10,
                              border: "0.5px solid var(--m-border)",
                              background: "var(--m-surface)",
                              color: "var(--m-ink)",
                              fontSize: 13.5,
                              outline: "none",
                            }}
                          />
                        </label>
                      </div>

                      {isAutoRenewal && (
                        <button
                          type="button"
                          onClick={() => setManualRenewalOpen((v) => !v)}
                          style={{
                            alignSelf: "flex-start",
                            border: "none",
                            background: "transparent",
                            padding: 0,
                            color: "var(--m-ink-3)",
                            fontSize: 11.5,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            cursor: "pointer",
                          }}
                        >
                          {manualRenewalOpen ? <ChevronDown size={12.5} /> : <ChevronRight size={12.5} />}
                          <span>{manualRenewalOpen ? "恢复自动识别续费日" : "手动校准续费日"}</span>
                        </button>
                      )}

                      <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSave(row)}
                          className="tp-tap"
                          style={{
                            height: 32,
                            minHeight: 32,
                            padding: "0 14px",
                            borderRadius: 999,
                            border: "none",
                            background: "var(--m-capsule-bg)",
                            color: "var(--m-capsule-ink)",
                            fontSize: 12.5,
                            fontWeight: 500,
                            gap: 4,
                          }}
                        >
                          <Check size={13} strokeWidth={2.2} />
                          <span>{saving ? "保存中…" : "保存"}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
