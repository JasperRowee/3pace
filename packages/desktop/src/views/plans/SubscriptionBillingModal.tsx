import { Button, Modal } from "@3pace/ui";
import { Check, Pencil, RefreshCw, Settings2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { BrandLogo } from "../studio/BrandLogo.tsx";
import {
  computeNextRenewal,
  formatAccountCostLabel,
  formatMoneyAmount,
  formatResetDisplay,
  summarizeBillingTotals,
  type QuotaResetCardRow,
} from "./types.ts";

interface SubscriptionBillingModalProps {
  open: boolean;
  onClose: () => void;
  quotaCards: QuotaResetCardRow[];
  nowMs: number;
  loading: boolean;
  initialFocusRowId?: string | null;
  onRefresh: () => Promise<void> | void;
}

interface BillingEditDraft {
  renewalDay: string;
  monthlyCost: string;
  currency: "USD" | "CNY";
}

export function SubscriptionBillingModal({
  open,
  onClose,
  quotaCards,
  nowMs,
  loading,
  initialFocusRowId = null,
  onRefresh,
}: SubscriptionBillingModalProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<BillingEditDraft>({
    renewalDay: "",
    monthlyCost: "",
    currency: "USD",
  });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [manualRenewalForId, setManualRenewalForId] = useState<string | null>(null);
  const focusedOnceRef = useRef<string | null>(null);

  const totals = useMemo(() => summarizeBillingTotals(quotaCards), [quotaCards]);

  const startEdit = (row: QuotaResetCardRow) => {
    setSaveError(null);
    setEditingId(row.id);
    setManualRenewalForId(null);
    setDraft({
      renewalDay: row.renewalDay ? String(row.renewalDay) : "",
      monthlyCost:
        row.monthlyCostUsd !== null && row.monthlyCostUsd !== undefined ? String(row.monthlyCostUsd) : "",
      currency: row.currency,
    });
  };

  useEffect(() => {
    if (!open) {
      setEditingId(null);
      setManualRenewalForId(null);
      setSaveError(null);
      focusedOnceRef.current = null;
      return;
    }
    if (initialFocusRowId && focusedOnceRef.current !== initialFocusRowId) {
      const target = quotaCards.find((r) => r.id === initialFocusRowId);
      if (target) {
        focusedOnceRef.current = initialFocusRowId;
        startEdit(target);
      }
    }
  }, [open, initialFocusRowId, quotaCards]);

  const handleSave = async (row: QuotaResetCardRow) => {
    if (saving) return;
    setSaveError(null);

    const preserveAutoRenewal = row.renewalDaySource === "auto" && manualRenewalForId !== row.id;
    let renewalDay: number | null = null;
    if (!preserveAutoRenewal && draft.renewalDay.trim() !== "") {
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
        setSaveError("金额请输入有效数字");
        return;
      }
      monthlyCostUsd = Number(parsedCost.toFixed(2));
    }

    setSaving(true);
    try {
      const payload: Parameters<typeof desktopApi.updateEngineAccount>[1] = {
        engine: row.engine,
        monthlyCostUsd,
        currency: draft.currency,
        billingCycle: row.billingCycle ?? "monthly",
      };
      if (!preserveAutoRenewal) {
        payload.renewalDay = renewalDay;
      }
      const res = await desktopApi.updateEngineAccount(row.accountId, payload);
      if (!res.ok) {
        setSaveError(res.error || "保存失败，请重试");
        return;
      }
      setEditingId(null);
      setManualRenewalForId(null);
      await onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const openAiSettings = () => {
    onClose();
    window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }));
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="订阅周期与续费设置"
      subtitle="仅统计订阅制模型账号（Claude / Codex / Gemini / Grok），续费与周重置已自动同步至日历。"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <button
            type="button"
            onClick={openAiSettings}
            className="inline-flex items-center gap-1.5 border-0 bg-transparent p-0 cursor-pointer transition-colors hover:opacity-80"
            style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}
          >
            <Settings2 size={13} />
            前往模型账号设置
          </button>
          <Button variant="primary" size="sm" onClick={onClose}>
            完成
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Summary Strip */}
        <div
          className="flex items-center justify-between gap-3 rounded-[12px] px-4 py-3"
          style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex flex-col gap-0.5">
            <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
              本月预计订阅合计
            </span>
            <div className="tp-tabular flex items-baseline gap-2">
              <span style={{ fontSize: 18, fontWeight: 500, color: "var(--ink-primary)", letterSpacing: "-0.02em" }}>
                {totals.totalUsd > 0 ? formatMoneyAmount(totals.totalUsd, "USD") : "未设置金额"}
              </span>
              {totals.totalUsd > 0 ? (
                <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                  约 {formatMoneyAmount(totals.totalCny, "CNY")}
                </span>
              ) : null}
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void onRefresh()}
            className="inline-flex items-center gap-1.5 rounded-full border-0 px-3 py-1.5 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              fontSize: 12,
              fontWeight: 400,
              color: "var(--ink-secondary)",
            }}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            {loading ? "刷新中…" : "刷新额度"}
          </button>
        </div>

        {/* Subscription Accounts List */}
        {quotaCards.length === 0 ? (
          <div
            className="flex flex-col items-center gap-2 rounded-[14px] px-5 py-8 text-center"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            <span style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-secondary)" }}>
              尚未连接订阅制模型账号
            </span>
            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
              连接 Claude、Codex、Gemini 或 Grok 订阅后，可在此配置续费日与月费。
            </span>
          </div>
        ) : (
          <div
            className="flex flex-col overflow-hidden rounded-[14px]"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            {quotaCards.map((row, idx) => {
              const isEditing = editingId === row.id;
              const isPayg = row.billingCycle === "payg";
              const costLabel = formatAccountCostLabel(row);
              const nextRenewal = !isPayg ? computeNextRenewal(row.renewalDay, nowMs) : null;
              const sevenDisp = row.sevenDayResetsAt ? formatResetDisplay(row.sevenDayResetsAt, nowMs, true) : null;

              return (
                <div
                  key={row.id}
                  className="flex flex-col"
                  style={{
                    borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                    background: isEditing ? "var(--bg-subtle)" : "var(--bg-card)",
                  }}
                >
                  <div className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <BrandLogo slug={row.brandSlug} name={row.engineTag} size={30} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate"
                            style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {row.accountName}
                          </span>
                          {row.planLabel ? (
                            <span
                              className="rounded-full px-1.5 py-0.5"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 400,
                                background: "var(--bg-elevated)",
                                color: "var(--ink-tertiary)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              {row.planLabel}
                            </span>
                          ) : null}
                        </div>

                        <div
                          className="tp-tabular mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5"
                          style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                        >
                          {isPayg ? (
                            <span>不计入订阅日历</span>
                          ) : (
                            <>
                              <span>{costLabel ?? "未设置月费"}</span>
                              <span>·</span>
                              <span>
                                {nextRenewal
                                  ? row.renewalDaySource === "auto"
                                    ? `每月 ${row.renewalDay} 日续订 · 自动读取（${nextRenewal.countdownLabel}）`
                                    : `每月 ${row.renewalDay} 日续费（${nextRenewal.countdownLabel}）`
                                  : "由平台按周期自动重置"}
                              </span>
                            </>
                          )}
                          {sevenDisp && !isPayg ? (
                            <>
                              <span>·</span>
                              <span>
                                周额度{row.sevenDayLeft !== null ? `剩 ${row.sevenDayLeft}%` : ""} ·{" "}
                                {sevenDisp.exact} 重置
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(row))}
                      className="flex h-7 shrink-0 items-center gap-1 rounded-[8px] border-0 bg-transparent px-2 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                      style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
                    >
                      {isEditing ? (
                        <>
                          <X size={12.5} />
                          收起
                        </>
                      ) : (
                        <>
                          <Pencil size={12} />
                          编辑
                        </>
                      )}
                    </button>
                  </div>

                  {/* Inline Editor Drawer: Amount-First Compact Editor */}
                  {isEditing ? (
                    <div
                      className="flex flex-col gap-3 px-4 pt-1 pb-3.5"
                      style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1.4fr)_auto_minmax(0,1fr)]">
                        <label className="flex flex-col gap-1">
                          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>金额</span>
                          <input
                            autoFocus
                            type="number"
                            min={0}
                            step="0.01"
                            placeholder="如 200"
                            value={draft.monthlyCost}
                            onChange={(e) => setDraft((d) => ({ ...d, monthlyCost: e.target.value }))}
                            className="tp-input tp-tabular h-8 px-2.5"
                            style={{ fontSize: 12.5 }}
                          />
                        </label>

                        <div className="flex flex-col gap-1">
                          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>币种</span>
                          <div
                            className="inline-flex h-8 items-center rounded-[8px] p-0.5"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {(
                              [
                                { value: "USD", label: "USD $" },
                                { value: "CNY", label: "CNY ¥" },
                              ] as const
                            ).map((opt) => {
                              const active = draft.currency === opt.value;
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() => setDraft((d) => ({ ...d, currency: opt.value }))}
                                  className="h-full rounded-[6px] border-0 px-2.5 cursor-pointer transition-colors"
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: active ? 500 : 400,
                                    background: active ? "var(--ink-primary)" : "transparent",
                                    color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                                  }}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="flex flex-col gap-1">
                          <span className="flex items-center justify-between gap-1" style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                            <span>续费日</span>
                            {row.renewalDaySource === "auto" && row.renewalDay && manualRenewalForId !== row.id ? (
                              <button
                                type="button"
                                onClick={() => setManualRenewalForId(row.id)}
                                className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
                                style={{ fontSize: 10.5, color: "var(--ink-muted)" }}
                              >
                                手动校准
                              </button>
                            ) : manualRenewalForId === row.id ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setManualRenewalForId(null);
                                  setDraft((d) => ({ ...d, renewalDay: row.renewalDay ? String(row.renewalDay) : "" }));
                                }}
                                className="border-0 bg-transparent p-0 cursor-pointer hover:underline"
                                style={{ fontSize: 10.5, color: "var(--ink-muted)" }}
                              >
                                收起
                              </button>
                            ) : null}
                          </span>
                          {row.renewalDaySource === "auto" && row.renewalDay && manualRenewalForId !== row.id ? (
                            <div
                              className="tp-tabular flex h-8 items-center rounded-[8px] px-2.5"
                              style={{
                                background: "var(--bg-elevated)",
                                border: "0.5px solid var(--edge-hairline)",
                                fontSize: 11.5,
                                color: "var(--ink-secondary)",
                              }}
                            >
                              每月 {row.renewalDay} 日 · 自动读取
                            </div>
                          ) : !row.renewalDay && manualRenewalForId !== row.id ? (
                            <div
                              className="flex h-8 items-center justify-between gap-1.5 rounded-[8px] px-2.5"
                              style={{
                                background: "var(--bg-elevated)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              <span className="truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                                平台自动重置
                              </span>
                              <button
                                type="button"
                                onClick={() => setManualRenewalForId(row.id)}
                                className="shrink-0 border-0 bg-transparent p-0 cursor-pointer hover:underline"
                                style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-secondary)" }}
                              >
                                记录账单日
                              </button>
                            </div>
                          ) : (
                            <input
                              type="number"
                              min={1}
                              max={31}
                              placeholder="1-31"
                              value={draft.renewalDay}
                              onChange={(e) => setDraft((d) => ({ ...d, renewalDay: e.target.value }))}
                              className="tp-input tp-tabular h-8 px-2.5"
                              style={{ fontSize: 12 }}
                            />
                          )}
                        </div>
                      </div>

                      {saveError ? (
                        <div style={{ fontSize: 11.5, fontWeight: 400, color: "var(--status-danger)" }}>
                          {saveError}
                        </div>
                      ) : null}

                      <div className="flex items-center justify-end gap-2">
                        <Button size="xs" variant="ghost" onClick={() => setEditingId(null)}>
                          取消
                        </Button>
                        <Button
                          size="xs"
                          variant="primary"
                          disabled={saving}
                          onClick={() => void handleSave(row)}
                        >
                          <Check size={11.5} />
                          {saving ? "保存中…" : "保存"}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
