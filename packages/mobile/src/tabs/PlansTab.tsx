import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { AppBootstrapSnapshot, EngineAccountStatus } from "@3pace/shared";
import { CalendarClock, CreditCard, ListChecks, Plus } from "lucide-react";
import type { MobileApiClient, MobilePlanItem, MobilePlanStatus } from "../api.ts";
import { useMobileI18n } from "../lib/i18n.tsx";
import { MobileRootHeader, type ConnectionState } from "../MobileHeader.tsx";
import { MobileSubscriptionSheet } from "./plans/MobileBillingTab.tsx";
import { MobileMonthRoutinesTab } from "./plans/MobileMonthRoutinesTab.tsx";
import { MobilePlanEditorSheet } from "./plans/MobilePlanEditorSheet.tsx";
import { MobileWeekPlansTab } from "./plans/MobileWeekPlansTab.tsx";
import {
  buildConnectedQuotaCards,
  formatMultiCurrencyTotals,
  fromDateKey,
  getEffectiveMonthlyUsd,
  type MobilePlanDraft,
  type PlansSubTab,
} from "./plans/types.ts";

export interface PlansTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  connectionState?: ConnectionState;
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  onToggleRoutineLocal: (routineId: string, enabled: boolean) => void;
  onMarkRoutineRanLocal: (routineId: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenMe?: () => void;
}

const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 92px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 12px))";

export function PlansTab({
  snapshot,
  api,
  connectionState,
  routineEnabledOverrides,
  routineLastRunOverrides,
  onToggleRoutineLocal,
  onMarkRoutineRanLocal,
  onOpenThread,
  onOpenMe,
}: PlansTabProps) {
  const { t } = useMobileI18n();
  const [subTab, setSubTab] = useState<PlansSubTab>("plans");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [subscriptionSheetOpen, setSubscriptionSheetOpen] = useState(false);
  const [subscriptionEditAccountId, setSubscriptionEditAccountId] = useState<string | null>(null);

  const [plans, setPlans] = useState<MobilePlanItem[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [engines, setEngines] = useState<EngineAccountStatus[]>(() => {
    try {
      const raw = window.localStorage.getItem("3pace_mobile_engines_cache_v1");
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as EngineAccountStatus[]) : [];
    } catch {
      return [];
    }
  });
  const [enginesLoading, setEnginesLoading] = useState(true);
  const [submittingQuick, setSubmittingQuick] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editorDraft, setEditorDraft] = useState<MobilePlanDraft>({
    title: "",
    note: "",
    dueAt: null,
    remindBeforeMin: null,
    repeatRule: "none",
    priority: "normal",
    linkedBotId: "",
  });

  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);
  const [runningScriptRoutineId, setRunningScriptRoutineId] = useState<string | null>(null);
  const [scriptEnabledOverrides, setScriptEnabledOverrides] = useState<Record<string, boolean>>({});
  const [scriptRunOverrides, setScriptRunOverrides] = useState<
    Record<string, { lastRunAt: number; lastExitCode?: number | null; lastOutputSnippet?: string | null }>
  >({});
  const [scriptRunErrors, setScriptRunErrors] = useState<Record<string, string>>({});
  const [routineScheduleOverrides, setRoutineScheduleOverrides] = useState<
    Record<string, { scheduleLabel: string; cronExpr: string }>
  >({});
  const [hiddenRoutineIds, setHiddenRoutineIds] = useState<Record<string, boolean>>({});

  const botMap = useMemo(() => new Map(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);

  const defaultBotId = useMemo(() => {
    if (snapshot.me.assistantBotId && botMap.has(snapshot.me.assistantBotId)) {
      return snapshot.me.assistantBotId;
    }
    const celine = snapshot.bots.find((b) => b.name.trim().toLowerCase() === "celine");
    return celine?.id ?? snapshot.bots[0]?.id ?? "";
  }, [snapshot.me.assistantBotId, snapshot.bots, botMap]);

  const loadPlans = useCallback(async () => {
    try {
      const list = await api.fetchPlans();
      setPlans(list);
    } finally {
      setPlansLoading(false);
    }
  }, [api]);

  const loadEngines = useCallback(async () => {
    setEnginesLoading(true);
    try {
      const list = await api.fetchEngines();
      if (list.length > 0) {
        setEngines(list);
        try {
          window.localStorage.setItem("3pace_mobile_engines_cache_v1", JSON.stringify(list));
        } catch {
          // ignore storage quota
        }
      }
    } finally {
      setEnginesLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadPlans();
    void loadEngines();
  }, [loadPlans, loadEngines]);

  // Auto-sync subscriptions & quotas when Desktop reconnects / snapshot updates or app returns to foreground
  useEffect(() => {
    void loadEngines();
  }, [snapshot, loadEngines]);

  useEffect(() => {
    const onResume = () => {
      if (document.visibilityState === "visible") {
        void loadEngines();
      }
    };
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [loadEngines]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (subTab === "plans") {
      void loadPlans();
    }
  }, [subTab, loadPlans]);

  const quotaCards = useMemo(() => buildConnectedQuotaCards(engines), [engines]);
  const totalMonthlyLabel = useMemo(
    () => formatMultiCurrencyTotals(quotaCards),
    [quotaCards],
  );

  const openSubscriptionSheet = (accountId?: string | null) => {
    setSubscriptionEditAccountId(accountId ?? null);
    setSubscriptionSheetOpen(true);
    void loadEngines();
  };

  const handleSaveAccountBilling = async (
    accountId: string,
    patch: {
      engine?: string;
      renewalDay?: number | null;
      monthlyCostUsd: number | null;
      billingCycle: "monthly" | "yearly" | "payg" | null;
    },
  ): Promise<boolean> => {
    const ok = await api.updateEngineAccountBilling(accountId, patch);
    if (ok) {
      await loadEngines();
    }
    return ok;
  };

  const todoCount = useMemo(() => plans.filter((p) => p.status !== "done").length, [plans]);
  const visibleRoutines = useMemo(
    () =>
      snapshot.routines
        .filter((r) => !hiddenRoutineIds[r.id])
        .map((r) => {
          const ov = routineScheduleOverrides[r.id];
          return ov ? { ...r, scheduleLabel: ov.scheduleLabel, cronExpr: ov.cronExpr } : r;
        }),
    [snapshot.routines, hiddenRoutineIds, routineScheduleOverrides],
  );

  const openNewSheet = (prefillTitle = "", prefillDateKey?: string | null) => {
    let dueAt: number | null = null;
    if (prefillDateKey) {
      const d = fromDateKey(prefillDateKey);
      d.setHours(10, 0, 0, 0);
      dueAt = d.getTime();
    }
    setEditorDraft({
      title: prefillTitle,
      note: "",
      dueAt,
      remindBeforeMin: dueAt ? 15 : null,
      repeatRule: "none",
      priority: "normal",
      linkedBotId: "",
    });
    setEditorOpen(true);
  };

  const openEditSheet = (plan: MobilePlanItem) => {
    setEditorDraft({
      id: plan.id,
      title: plan.title,
      note: plan.note ?? "",
      dueAt: plan.dueAt ?? null,
      remindBeforeMin: plan.remindBeforeMin ?? null,
      repeatRule: plan.repeatRule ?? "none",
      priority: plan.priority ?? "normal",
      linkedBotId: plan.linkedBotId ?? "",
    });
    setEditorOpen(true);
  };

  const handleQuickAdd = async (title: string, selectedDateKey: string | null) => {
    if (!title.trim() || submittingQuick) return;
    setSubmittingQuick(true);
    try {
      let dueAt: number | null = null;
      if (selectedDateKey) {
        const d = fromDateKey(selectedDateKey);
        d.setHours(18, 0, 0, 0);
        dueAt = d.getTime();
      }
      const created = await api.createPlan({
        title: title.trim(),
        dueAt,
        remindBeforeMin: null,
        priority: "normal",
        repeatRule: "none",
      });
      if (created) {
        setPlans((prev) => [created, ...prev]);
      }
    } finally {
      setSubmittingQuick(false);
    }
  };

  const handleSaveDraft = async (draft: MobilePlanDraft) => {
    if (savingDraft) return;
    setSavingDraft(true);
    try {
      const payload = {
        title: draft.title,
        note: draft.note,
        dueAt: draft.dueAt,
        remindBeforeMin: draft.dueAt ? draft.remindBeforeMin : null,
        repeatRule: draft.repeatRule,
        priority: draft.priority,
        linkedBotId: draft.linkedBotId || null,
      };
      if (draft.id) {
        const updated = await api.patchPlan(draft.id, payload);
        if (updated) {
          const merged: MobilePlanItem = {
            ...updated,
            remindBeforeMin:
              updated.remindBeforeMin !== undefined ? updated.remindBeforeMin : payload.remindBeforeMin,
          };
          setPlans((prev) => prev.map((p) => (p.id === draft.id ? merged : p)));
        } else {
          void loadPlans();
        }
      } else {
        const created = await api.createPlan(payload);
        if (created) {
          const merged: MobilePlanItem = {
            ...created,
            remindBeforeMin:
              created.remindBeforeMin !== undefined ? created.remindBeforeMin : payload.remindBeforeMin,
          };
          setPlans((prev) => [merged, ...prev]);
        }
      }
      setEditorOpen(false);
    } finally {
      setSavingDraft(false);
    }
  };

  const handleTogglePlan = async (plan: MobilePlanItem) => {
    const nextStatus: MobilePlanStatus = plan.status === "done" ? "todo" : "done";
    const now = Date.now();
    setPlans((prev) =>
      prev.map((p) =>
        p.id === plan.id
          ? { ...p, status: nextStatus, completedAt: nextStatus === "done" ? now : null, updatedAt: now }
          : p,
      ),
    );
    const updated = await api.patchPlan(plan.id, { status: nextStatus });
    if (updated) {
      setPlans((prev) =>
        prev.map((p) =>
          p.id === plan.id
            ? {
                ...updated,
                remindBeforeMin:
                  updated.remindBeforeMin !== undefined ? updated.remindBeforeMin : p.remindBeforeMin,
              }
            : p,
        ),
      );
    } else {
      void loadPlans();
    }
  };

  const handleDeletePlan = async (planId: string) => {
    setPlans((prev) => prev.filter((p) => p.id !== planId));
    const ok = await api.deletePlan(planId);
    if (!ok) {
      void loadPlans();
    }
  };

  const handleDispatchPlan = async (plan: MobilePlanItem) => {
    if (dispatchingId) return;
    setDispatchingId(plan.id);
    try {
      const targetBotId = plan.linkedBotId || defaultBotId;
      const res = await api.dispatchPlan(plan.id, targetBotId ? { botId: targetBotId } : undefined);
      if (res.plan) {
        setPlans((prev) => prev.map((p) => (p.id === plan.id ? res.plan! : p)));
      }
      if (res.threadId) {
        onOpenThread(res.threadId);
      }
    } finally {
      setDispatchingId(null);
    }
  };

  const handleRunRoutine = async (routineId: string) => {
    if (runningRoutineId) return;
    setRunningRoutineId(routineId);
    onMarkRoutineRanLocal(routineId);
    try {
      await api.runRoutine(routineId);
    } finally {
      setRunningRoutineId(null);
    }
  };

  const handleToggleRoutine = (routineId: string, enabled: boolean) => {
    onToggleRoutineLocal(routineId, enabled);
    void api.toggleRoutine(routineId, enabled);
  };

  const handleUpdateRoutineSchedule = (routineId: string, scheduleLabel: string, cronExpr: string) => {
    setRoutineScheduleOverrides((prev) => ({ ...prev, [routineId]: { scheduleLabel, cronExpr } }));
    void api.patchRoutine(routineId, { scheduleLabel, cronExpr });
  };

  const handleDeleteRoutine = async (routineId: string) => {
    setHiddenRoutineIds((prev) => ({ ...prev, [routineId]: true }));
    const ok = await api.deleteRoutine(routineId);
    if (!ok) {
      setHiddenRoutineIds((prev) => {
        const next = { ...prev };
        delete next[routineId];
        return next;
      });
    }
  };

  const handleToggleScriptRoutine = (routineId: string, enabled: boolean) => {
    setScriptEnabledOverrides((prev) => ({ ...prev, [routineId]: enabled }));
    void api.toggleScriptRoutine(routineId, enabled).then((ok) => {
      if (!ok) {
        setScriptEnabledOverrides((prev) => {
          const next = { ...prev };
          delete next[routineId];
          return next;
        });
      }
    });
  };

  const handleRunScriptRoutine = async (routineId: string) => {
    if (runningScriptRoutineId) return;
    setRunningScriptRoutineId(routineId);
    const clearError = () =>
      setScriptRunErrors((prev) => {
        if (!(routineId in prev)) return prev;
        const next = { ...prev };
        delete next[routineId];
        return next;
      });
    try {
      const res = await api.runScriptRoutine(routineId);
      if (!res.ok || typeof res.exitCode !== "number") {
        // Rejected/failed request: this is NOT a new run. Drop any optimistic override so the card falls
        // back to the server's persisted last-run state, and surface the failure explicitly instead of
        // re-stamping a previous success with the current time.
        setScriptRunOverrides((prev) => {
          if (!(routineId in prev)) return prev;
          const next = { ...prev };
          delete next[routineId];
          return next;
        });
        setScriptRunErrors((prev) => ({ ...prev, [routineId]: res.error || "运行请求失败，脚本未执行" }));
        return;
      }
      clearError();
      setScriptRunOverrides((prev) => ({
        ...prev,
        [routineId]: {
          lastRunAt: Date.now(),
          lastExitCode: res.exitCode,
          lastOutputSnippet: res.outputSnippet ?? null,
        },
      }));
    } catch (err) {
      setScriptRunErrors((prev) => ({
        ...prev,
        [routineId]: err instanceof Error && err.message ? err.message : "运行请求失败，脚本未执行",
      }));
    } finally {
      setRunningScriptRoutineId(null);
    }
  };

  const scriptRoutines = snapshot.scriptRoutines ?? [];

  const segments: Array<{ id: PlansSubTab; label: string; Icon: typeof ListChecks; count?: number }> = [
    { id: "plans", label: "待办", Icon: ListChecks, count: todoCount },
    {
      id: "routines",
      label: "定时",
      Icon: CalendarClock,
      count: visibleRoutines.length + scriptRoutines.length,
    },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: "var(--m-canvas)" }}>
      <MobileRootHeader
        title={t("nav.routines", "计划")}
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        connectionState={connectionState}
        onPressAvatar={onOpenMe}
        rightAction={
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              onClick={() => openSubscriptionSheet(null)}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
                fontSize: 11.5,
                fontWeight: 500,
                display: "inline-flex",
                alignItems: "center",
                gap: 4.5,
              }}
            >
              <CreditCard size={12} strokeWidth={1.85} />
              <span className="tp-tabular">
                {totalMonthlyLabel !== "$0" ? `本月订阅 ${totalMonthlyLabel}` : "订阅管理"}
              </span>
            </button>
            {subTab === "plans" && (
              <button
                type="button"
                onClick={() => openNewSheet()}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12,
                  fontWeight: 500,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <Plus size={13} strokeWidth={2.2} />
                <span>新建</span>
              </button>
            )}
          </div>
        }
      />

      {/* 2-Tab Segmented Pill: 待办 | 定时 */}
      <div className="tp-duo-plans-bar" style={{ padding: "2px 16px 10px", flexShrink: 0 }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: 4,
            padding: 3,
            borderRadius: 999,
            background: "var(--m-subtle)",
            border: "0.5px solid var(--m-hairline)",
          }}
        >
          {segments.map(({ id, label, Icon, count }) => {
            const active = subTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className="tp-tap"
                style={{
                  height: 34,
                  minHeight: 34,
                  borderRadius: 999,
                  border: "none",
                  background: active ? "var(--m-capsule-bg)" : "transparent",
                  color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                  fontSize: 12.5,
                  fontWeight: active ? 500 : 400,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4.5,
                  cursor: "pointer",
                  transition: "background-color 160ms ease, color 160ms ease",
                  whiteSpace: "nowrap",
                  padding: "0 6px",
                }}
              >
                <Icon size={13.5} strokeWidth={active ? 2 : 1.7} style={{ flexShrink: 0 }} />
                <span>{label}</span>
                {typeof count === "number" && count > 0 && (
                  <span
                    className="tp-tabular"
                    style={{
                      fontSize: 10.5,
                      opacity: active ? 0.8 : 0.65,
                    }}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Body */}
      <div
        className="tp-scroll-y tp-duo-plans-scroll"
        style={{
          flex: 1,
          minHeight: 0,
          padding: `0 16px ${TAB_SCROLL_PAD}`,
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {subTab === "plans" ? (
          <MobileWeekPlansTab
            plans={plans}
            plansLoading={plansLoading}
            nowMs={nowMs}
            bots={snapshot.bots}
            defaultBotId={defaultBotId}
            dispatchingId={dispatchingId}
            submittingQuick={submittingQuick}
            quotaCards={quotaCards}
            onQuickAdd={handleQuickAdd}
            onOpenNewSheet={openNewSheet}
            onOpenEditSheet={openEditSheet}
            onTogglePlan={handleTogglePlan}
            onDeletePlan={handleDeletePlan}
            onDispatchPlan={handleDispatchPlan}
            onOpenSubscriptionSheet={openSubscriptionSheet}
          />
        ) : (
          <MobileMonthRoutinesTab
            routines={visibleRoutines}
            scriptRoutines={scriptRoutines}
            bots={snapshot.bots}
            nowMs={nowMs}
            quotaCards={quotaCards}
            routineEnabledOverrides={routineEnabledOverrides}
            routineLastRunOverrides={routineLastRunOverrides}
            runningRoutineId={runningRoutineId}
            runningScriptRoutineId={runningScriptRoutineId}
            scriptEnabledOverrides={scriptEnabledOverrides}
            scriptRunOverrides={scriptRunOverrides}
            scriptRunErrors={scriptRunErrors}
            onRunRoutine={handleRunRoutine}
            onToggleRoutine={handleToggleRoutine}
            onUpdateRoutineSchedule={handleUpdateRoutineSchedule}
            onDeleteRoutine={handleDeleteRoutine}
            onRunScriptRoutine={handleRunScriptRoutine}
            onToggleScriptRoutine={handleToggleScriptRoutine}
            onOpenSubscriptionSheet={openSubscriptionSheet}
          />
        )}
      </div>

      {/* Bottom-Sheet Plan Editor Modal */}
      <MobilePlanEditorSheet
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        initialDraft={editorDraft}
        bots={snapshot.bots}
        saving={savingDraft}
        onSave={handleSaveDraft}
      />

      {/* Bottom-Sheet Subscription & Renewal Editor */}
      <MobileSubscriptionSheet
        open={subscriptionSheetOpen}
        onClose={() => setSubscriptionSheetOpen(false)}
        quotaCards={quotaCards}
        nowMs={nowMs}
        loading={enginesLoading}
        initialEditAccountId={subscriptionEditAccountId}
        onRefresh={() => void loadEngines()}
        onSaveAccountBilling={handleSaveAccountBilling}
      />
    </div>
  );
}
