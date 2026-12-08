import type { EngineAccountStatus, RoutineItem } from "@3pace/shared";
import { Button, Modal, SelectMenu, cn } from "@3pace/ui";
import { ChevronDown, Clock, ListChecks, Network, Plus, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { EventTriggersTab } from "./plans/EventTriggersTab.tsx";
import { MonthRoutinesTab } from "./plans/MonthRoutinesTab.tsx";
import { PlanEditorModal } from "./plans/PlanEditorModal.tsx";
import { SubscriptionBillingModal } from "./plans/SubscriptionBillingModal.tsx";
import { WorkflowNetworkTab } from "./plans/WorkflowNetworkTab.tsx";
import {
  LOCAL_TZ,
  buildConnectedQuotaCards,
  formatMoneyAmount,
  fromDateKey,
  summarizeBillingTotals,
  type PlanDraft,
  type PlanItem,
  type PlanStatus,
  type PlansTab,
} from "./plans/types.ts";
import { WeekPlansTab } from "./plans/WeekPlansTab.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const CRON_FIELD_RANGES: ReadonlyArray<{ label: string; min: number; max: number }> = [
  { label: "分钟", min: 0, max: 59 },
  { label: "小时", min: 0, max: 23 },
  { label: "日", min: 1, max: 31 },
  { label: "月", min: 1, max: 12 },
  { label: "星期", min: 0, max: 7 },
];

function validateCronExpr(raw: string): string | null {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 5) {
    return "Cron 表达式必须包含 5 段（分 时 日 月 星期），例如：0 9 * * 1-5";
  }
  for (let i = 0; i < 5; i += 1) {
    const field = parts[i]!;
    const spec = CRON_FIELD_RANGES[i]!;
    const tokens = field.split(",");
    for (const tok of tokens) {
      if (!tok) return `Cron 第 ${i + 1} 段（${spec.label}）语法无效`;
      const [base, stepStr, extra] = tok.split("/");
      if (extra !== undefined) return `Cron 第 ${i + 1} 段（${spec.label}）步长格式无效`;
      if (stepStr !== undefined) {
        const step = Number(stepStr);
        if (!/^\d+$/.test(stepStr) || !Number.isFinite(step) || step <= 0) {
          return `Cron 第 ${i + 1} 段（${spec.label}）步长必须为正整数`;
        }
      }
      if (!base || base === "*") continue;
      if (base.includes("-")) {
        const [aStr, bStr, extraRange] = base.split("-");
        if (extraRange !== undefined || !aStr || !bStr || !/^\d+$/.test(aStr) || !/^\d+$/.test(bStr)) {
          return `Cron 第 ${i + 1} 段（${spec.label}）区间格式无效`;
        }
        const a = Number(aStr);
        const b = Number(bStr);
        if (a < spec.min || b > spec.max || a > b) {
          return `Cron 第 ${i + 1} 段（${spec.label}）允许范围为 ${spec.min}–${spec.max}`;
        }
      } else {
        if (!/^\d+$/.test(base)) {
          return `Cron 第 ${i + 1} 段（${spec.label}）包含非法字符「${base}」`;
        }
        const v = Number(base);
        if (v < spec.min || v > spec.max) {
          return `Cron 第 ${i + 1} 段（${spec.label}）允许范围为 ${spec.min}–${spec.max}`;
        }
      }
    }
  }
  return null;
}

const ROUTINE_PRESETS = [
  { label: "工作日 09:00", cron: "0 9 * * 1-5" },
  { label: "每天 18:00", cron: "0 18 * * *" },
  { label: "每周一 09:30", cron: "30 9 * * 1" },
  { label: "每周五 17:00", cron: "0 17 * * 5" },
] as const;

export function RoutinesView() {
  const { snapshot, updateRoutine, refreshSnapshot, setActiveSection, openThread } = useAppState();
  const [activeTab, setActiveTab] = useState<PlansTab>(() => {
    try {
      const initial = window.sessionStorage.getItem("3pace:routines-initial-tab");
      if (initial === "routines" || initial === "plans" || initial === "automations" || initial === "network") {
        window.sessionStorage.removeItem("3pace:routines-initial-tab");
        return initial;
      }
    } catch {
      // ignore storage error
    }
    return "plans";
  });
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Plans state
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [savingPlanModal, setSavingPlanModal] = useState(false);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);

  // Live engines & subscription state (subscription-eligible engines only)
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [enginesLoading, setEnginesLoading] = useState(true);

  // Subscription billing quick-edit modal
  const [billingModalOpen, setBillingModalOpen] = useState(false);
  const [billingModalFocusId, setBillingModalFocusId] = useState<string | null>(null);

  // Plan editor modal state
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [planDraft, setPlanDraft] = useState<PlanDraft>({
    title: "",
    note: "",
    dueAt: null,
    remindBeforeMin: null,
    repeatRule: "none",
    priority: "normal",
    linkedBotId: "",
  });

  // Routines modal & action state (supports both create & edit)
  const [routineModalOpen, setRoutineModalOpen] = useState(false);
  const [editingRoutineId, setEditingRoutineId] = useState<string | null>(null);
  const [savingRoutine, setSavingRoutine] = useState(false);
  const [routineError, setRoutineError] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [deletingRoutineId, setDeletingRoutineId] = useState<string | null>(null);
  const [routineName, setRoutineName] = useState("");
  const [routineBotId, setRoutineBotId] = useState("");
  const [targetGroupId, setTargetGroupId] = useState("none");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [scheduleLabel, setScheduleLabel] = useState("工作日 09:00");
  const [channel, setChannel] = useState<"in_app" | "telegram" | "webhook">("in_app");
  const [prompt, setPrompt] = useState("");

  const defaultBotId = useMemo(() => {
    if (snapshot.me.assistantBotId && snapshot.bots.some((b) => b.id === snapshot.me.assistantBotId)) {
      return snapshot.me.assistantBotId;
    }
    const celine = snapshot.bots.find((b) => b.name.trim().toLowerCase() === "celine");
    return celine?.id ?? snapshot.bots[0]?.id ?? "";
  }, [snapshot.bots, snapshot.me.assistantBotId]);

  const defaultBotName = useMemo(
    () => snapshot.bots.find((b) => b.id === defaultBotId)?.name ?? "Bot",
    [snapshot.bots, defaultBotId],
  );

  const loadPlans = useCallback(async () => {
    try {
      const res = await fetch(`${API_ORIGIN}/api/plans`);
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; plans?: PlanItem[] };
      if (data.ok && Array.isArray(data.plans)) {
        setPlans(data.plans);
      }
    } catch {
      // ignore network error
    } finally {
      setPlansLoading(false);
    }
  }, []);

  const loadEngines = useCallback(async () => {
    setEnginesLoading(true);
    try {
      const res = await desktopApi.fetchEnginesStatus();
      if (res?.engines) {
        setEngines(res.engines);
      }
    } finally {
      setEnginesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlans();
    void loadEngines();
  }, [loadPlans, loadEngines]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onOpenTab = (ev: Event) => {
      const tab = (ev as CustomEvent<{ tab?: PlansTab }>).detail?.tab;
      if (tab === "routines" || tab === "plans" || tab === "automations" || tab === "network") {
        setActiveTab(tab);
      }
    };
    window.addEventListener("3pace:open-routines-tab", onOpenTab);
    return () => window.removeEventListener("3pace:open-routines-tab", onOpenTab);
  }, []);

  useEffect(() => {
    if (activeTab === "plans") {
      void loadPlans();
    }
  }, [activeTab, loadPlans]);

  const quotaCards = useMemo(() => buildConnectedQuotaCards(engines), [engines]);
  const billingTotals = useMemo(() => summarizeBillingTotals(quotaCards), [quotaCards]);
  const pendingTodoCount = useMemo(() => plans.filter((p) => p.status !== "done").length, [plans]);

  const openBillingModal = (focusRowId?: string | null) => {
    setBillingModalFocusId(focusRowId ?? null);
    setBillingModalOpen(true);
  };

  // ── Plan Handlers ──────────────────────────────────────────────────────────

  const openNewPlanModal = (prefillTitle = "", prefillDateKey: string | null = null) => {
    let dueAt: number | null = null;
    if (prefillDateKey) {
      const d = fromDateKey(prefillDateKey);
      d.setHours(10, 0, 0, 0);
      dueAt = d.getTime();
    }
    setPlanDraft({
      title: prefillTitle,
      note: "",
      dueAt,
      remindBeforeMin: dueAt ? 15 : null,
      repeatRule: "none",
      priority: "normal",
      linkedBotId: defaultBotId,
    });
    setPlanModalOpen(true);
  };

  const openEditPlanModal = (plan: PlanItem) => {
    setPlanDraft({
      id: plan.id,
      title: plan.title,
      note: plan.note ?? "",
      dueAt: plan.dueAt ?? null,
      remindBeforeMin: plan.remindBeforeMin ?? null,
      repeatRule: plan.repeatRule ?? "none",
      priority: plan.priority ?? "normal",
      linkedBotId: plan.linkedBotId ?? defaultBotId,
    });
    setPlanModalOpen(true);
  };

  const handleSavePlanDraft = async (draft: PlanDraft) => {
    if (!draft.title.trim() || savingPlanModal) return;
    setSavingPlanModal(true);
    try {
      const payload = {
        title: draft.title.trim(),
        note: draft.note.trim() || undefined,
        dueAt: draft.dueAt,
        remindBeforeMin: draft.dueAt ? draft.remindBeforeMin : null,
        repeatRule: draft.repeatRule,
        priority: draft.priority,
        linkedBotId: draft.linkedBotId || null,
      };

      if (draft.id) {
        const res = await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(draft.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          const data = (await res.json()) as { ok?: boolean; plan?: PlanItem };
          if (data.ok && data.plan) {
            const merged: PlanItem = {
              ...data.plan,
              remindBeforeMin:
                data.plan.remindBeforeMin !== undefined ? data.plan.remindBeforeMin : payload.remindBeforeMin,
            };
            setPlans((prev) => prev.map((p) => (p.id === draft.id ? merged : p)));
          }
          setPlanModalOpen(false);
        }
      } else {
        const res = await fetch(`${API_ORIGIN}/api/plans`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          const data = (await res.json()) as { ok?: boolean; plan?: PlanItem };
          if (data.ok && data.plan) {
            const merged: PlanItem = {
              ...data.plan,
              remindBeforeMin:
                data.plan.remindBeforeMin !== undefined ? data.plan.remindBeforeMin : payload.remindBeforeMin,
            };
            setPlans((prev) => [merged, ...prev]);
          }
          setPlanModalOpen(false);
        }
      }
    } finally {
      setSavingPlanModal(false);
    }
  };

  const handleTogglePlan = async (plan: PlanItem) => {
    const nextStatus: PlanStatus = plan.status === "done" ? "todo" : "done";
    const now = Date.now();
    setPlans((prev) =>
      prev.map((p) =>
        p.id === plan.id
          ? { ...p, status: nextStatus, completedAt: nextStatus === "done" ? now : null, updatedAt: now }
          : p,
      ),
    );
    try {
      const res = await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(plan.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; plan?: PlanItem };
        if (data.ok && data.plan) {
          setPlans((prev) =>
            prev.map((p) =>
              p.id === plan.id
                ? {
                    ...data.plan!,
                    remindBeforeMin:
                      data.plan!.remindBeforeMin !== undefined ? data.plan!.remindBeforeMin : p.remindBeforeMin,
                  }
                : p,
            ),
          );
        }
      }
    } catch {
      void loadPlans();
    }
  };

  const handleDeletePlan = async (planId: string) => {
    const prevPlans = plans;
    setPlanError(null);
    setPlans((prev) => prev.filter((p) => p.id !== planId));
    try {
      const res = await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(planId)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setPlans(prevPlans);
        setPlanError(data?.error ?? `删除计划失败 (HTTP ${res.status})`);
      }
    } catch {
      setPlans(prevPlans);
      setPlanError("删除计划失败，无法连接本机服务");
    }
  };

  const handleDispatchPlan = async (plan: PlanItem) => {
    if (dispatchingId) return;
    setDispatchingId(plan.id);
    try {
      const targetBot = plan.linkedBotId || defaultBotId;
      const res = await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(plan.id)}/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(targetBot ? { botId: targetBot } : {}),
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; threadId?: string; plan?: PlanItem };
        if (data.plan) {
          setPlans((prev) => prev.map((p) => (p.id === plan.id ? data.plan! : p)));
        }
        await refreshSnapshot();
        if (data.threadId) {
          openThread(data.threadId);
        }
      }
    } finally {
      setDispatchingId(null);
    }
  };

  // ── Routine Handlers ───────────────────────────────────────────────────────

  const hasBots = snapshot.bots.length > 0;
  const canSaveRoutine = Boolean(routineName.trim() && prompt.trim() && !savingRoutine);

  const openCreateRoutineModal = () => {
    setEditingRoutineId(null);
    setRoutineName("");
    setPrompt("");
    setRoutineBotId(defaultBotId);
    setTargetGroupId("none");
    setCronExpr("0 9 * * 1-5");
    setScheduleLabel("工作日 09:00");
    setChannel("in_app");
    setRoutineError(null);
    setRoutineModalOpen(true);
  };

  const openEditRoutineModal = (rt: RoutineItem) => {
    setEditingRoutineId(rt.id);
    setRoutineName(rt.name);
    setPrompt(rt.prompt);
    setRoutineBotId(rt.botId || defaultBotId);
    setTargetGroupId(rt.targetGroupId ?? "none");
    setCronExpr(rt.cronExpr);
    setScheduleLabel(rt.scheduleLabel);
    setChannel(rt.channel);
    setRoutineError(null);
    setRoutineModalOpen(true);
  };

  const handleRunNow = async (id: string) => {
    setRunningId(id);
    await desktopApi.runRoutine(id);
    await refreshSnapshot();
    setRunningId(null);
  };

  const handleToggleRoutine = async (id: string, enabled: boolean) => {
    await updateRoutine(id, { enabled });
  };

  const handleUpdateRoutine = async (id: string, patch: Partial<RoutineItem>) => {
    await updateRoutine(id, patch);
  };

  const handleBatchToggleRoutines = async (ids: string[], enabled: boolean) => {
    if (ids.length === 0) return;
    await Promise.all(ids.map((id) => desktopApi.patchRoutine(id, { enabled })));
    await refreshSnapshot();
  };

  const handleDeleteRoutine = async (id: string) => {
    setDeletingRoutineId(id);
    try {
      const res = await fetch(`${API_ORIGIN}/api/routines/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await refreshSnapshot();
      }
    } finally {
      setDeletingRoutineId(null);
    }
  };

  const handleSaveRoutine = async () => {
    if (!canSaveRoutine) return;
    const cronValidationError = validateCronExpr(cronExpr);
    if (cronValidationError) {
      setRoutineError(cronValidationError);
      return;
    }
    setRoutineError(null);
    setSavingRoutine(true);
    try {
      const resolvedBotId = routineBotId || snapshot.me.assistantBotId || snapshot.bots[0]?.id || "";
      const payload = {
        name: routineName.trim(),
        botId: resolvedBotId,
        targetGroupId: targetGroupId === "none" ? null : targetGroupId,
        scheduleLabel: scheduleLabel.trim() || cronExpr.trim(),
        cronExpr: cronExpr.trim(),
        timezone: LOCAL_TZ,
        channel,
        prompt: prompt.trim(),
      };

      const ok = editingRoutineId
        ? await desktopApi.patchRoutine(editingRoutineId, payload)
        : await desktopApi.createRoutine({
            ...payload,
            enabled: true,
          });
      if (!ok) {
        setRoutineError("保存定时任务失败，请检查本机服务连接后重试");
        return;
      }
      await refreshSnapshot();
      setRoutineModalOpen(false);
      setEditingRoutineId(null);
      setRoutineName("");
      setPrompt("");
      setRoutineError(null);
    } finally {
      setSavingRoutine(false);
    }
  };

  const allScriptRoutines = snapshot.scriptRoutines ?? [];
  const allEventTriggers = snapshot.eventTriggers ?? [];

  // Strict 2-category split:
  // 1) Scheduled (定时任务): ANY item with a trigger time / cron / interval
  const scheduledScripts = useMemo(
    () => allScriptRoutines.filter((s) => Boolean(s.schedule && s.schedule.trim())),
    [allScriptRoutines],
  );
  const scheduledTriggers = useMemo(
    () => allEventTriggers.filter((t) => t.source === "cron" && Boolean(t.matchFilter?.trim())),
    [allEventTriggers],
  );
  // 2) Automations (自动化): ALL non-scheduled items (event / email / manual scripts)
  const automationTriggers = useMemo(
    () => allEventTriggers.filter((t) => !(t.source === "cron" && Boolean(t.matchFilter?.trim()))),
    [allEventTriggers],
  );
  const manualScripts = useMemo(
    () => allScriptRoutines.filter((s) => !s.schedule || !s.schedule.trim()),
    [allScriptRoutines],
  );

  const scheduledTotalCount =
    snapshot.routines.length + scheduledScripts.length + scheduledTriggers.length;
  const automationsTotalCount = automationTriggers.length + manualScripts.length;

  const handleRunScript = async (id: string) => {
    setRunningId(id);
    try {
      await desktopApi.runScriptRoutine(id);
      await refreshSnapshot();
    } finally {
      setRunningId(null);
    }
  };

  const handleToggleScript = async (id: string, enabled: boolean) => {
    await desktopApi.updateScriptRoutine(id, { enabled });
    await refreshSnapshot();
  };

  const handleUpdateScriptNotifyMode = async (
    id: string,
    notifyMode: "inbox_only" | "chat_and_wake",
  ) => {
    await desktopApi.updateScriptRoutine(id, { notifyMode } as Parameters<typeof desktopApi.updateScriptRoutine>[1]);
    await refreshSnapshot();
  };

  const handleDeleteScript = async (id: string) => {
    setDeletingRoutineId(id);
    try {
      await desktopApi.deleteScriptRoutine(id);
      await refreshSnapshot();
    } finally {
      setDeletingRoutineId(null);
    }
  };

  const handleToggleTrigger = async (id: string, enabled: boolean) => {
    await desktopApi.updateEventTrigger(id, { enabled });
    await refreshSnapshot();
  };

  const handleDeleteTrigger = async (id: string) => {
    setDeletingRoutineId(id);
    try {
      await desktopApi.deleteEventTrigger(id);
      await refreshSnapshot();
    } finally {
      setDeletingRoutineId(null);
    }
  };

  const billingChipLabel =
    billingTotals.totalUsd > 0
      ? `订阅 · 本月预计 ${formatMoneyAmount(billingTotals.totalUsd, "USD")}`
      : quotaCards.length > 0
        ? `订阅 · ${quotaCards.length} 个账号`
        : "订阅设置";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Clean Editorial Header */}
      <header className="app-drag-region shrink-0 px-8 pt-7 pb-5">
        <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-5">
              <h1
                className="tp-title"
                style={{
                  fontSize: 22,
                  fontWeight: 500,
                  lineHeight: 1.15,
                  letterSpacing: "-0.025em",
                  color: "var(--ink-primary)",
                }}
              >
                计划
              </h1>

              {/* Crisp Swiss Segmented Switcher: 待办与提醒 / 定时任务 / 自动化 / 工作流网络 */}
              <div
                role="tablist"
                aria-label="计划视图切换"
                className="app-no-drag inline-flex items-center gap-0.5 rounded-[10px] p-0.5"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                {(
                  [
                    { id: "plans" as const, label: "待办与提醒", count: pendingTodoCount, Icon: ListChecks },
                    {
                      id: "routines" as const,
                      label: "定时任务",
                      count: scheduledTotalCount,
                      Icon: Clock,
                    },
                    {
                      id: "automations" as const,
                      label: "自动化",
                      count: automationsTotalCount,
                      Icon: Zap,
                    },
                    {
                      id: "network" as const,
                      label: "工作流网络",
                      count: 0,
                      Icon: Network,
                    },
                  ] as const
                ).map(({ id, label, count, Icon }) => {
                  const selected = activeTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveTab(id)}
                      className={cn(
                        "flex items-center gap-1.5 rounded-[8px] border-0 px-3 py-1.5 cursor-pointer outline-none transition-all duration-150",
                        selected
                          ? "shadow-[var(--shadow-xs)]"
                          : "bg-transparent hover:bg-black/[0.03] dark:hover:bg-white/[0.05]",
                      )}
                      style={{
                        background: selected ? "var(--bg-elevated)" : "transparent",
                        color: selected ? "var(--ink-primary)" : "var(--ink-secondary)",
                        fontSize: 13,
                        fontWeight: selected ? 500 : 400,
                      }}
                    >
                      <Icon size={13.5} strokeWidth={selected ? 1.8 : 1.5} />
                      <span>{label}</span>
                      {count > 0 ? (
                        <span
                          className="tp-tabular"
                          style={{
                            fontSize: 11,
                            fontWeight: 400,
                            color: "var(--ink-muted)",
                          }}
                        >
                          {count}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="app-no-drag flex shrink-0 items-center gap-2.5">
              {/* Single Inline Billing Summary Chip */}
              <button
                type="button"
                onClick={() => openBillingModal(null)}
                className="tp-tabular inline-flex h-8 items-center gap-1.5 rounded-full px-3 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: "transparent",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  fontWeight: 400,
                  color: "var(--ink-secondary)",
                }}
              >
                <span>{billingChipLabel}</span>
                <ChevronDown size={12.5} style={{ color: "var(--ink-muted)" }} />
              </button>

              {activeTab === "plans" ? (
                <Button size="sm" variant="primary" onClick={() => openNewPlanModal()}>
                  <Plus size={14} /> 新建待办
                </Button>
              ) : hasBots ? (
                <Button size="sm" variant="primary" onClick={openCreateRoutineModal}>
                  <Plus size={14} /> 新建定时任务
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </header>

      {/* Spacious Scrollable Body (stable scrollbar gutter prevents 5-row/6-row calendar jump) */}
      <div className="flex-1 overflow-y-auto px-8 pb-14" style={{ scrollbarGutter: "stable" }}>
        <div className="mx-auto flex w-full max-w-[1000px] min-w-0 flex-col">
          {planError ? (
            <div
              className="mb-3 flex items-center justify-between gap-2 rounded-[10px] px-3.5 py-2"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                color: "var(--status-danger)",
              }}
            >
              <span>{planError}</span>
              <button
                type="button"
                onClick={() => setPlanError(null)}
                className="border-0 bg-transparent p-0 text-[11.5px] cursor-pointer"
                style={{ color: "var(--ink-muted)" }}
              >
                关闭
              </button>
            </div>
          ) : null}
          {activeTab === "plans" ? (
            <WeekPlansTab
              plans={plans}
              plansLoading={plansLoading}
              quotaCards={quotaCards}
              nowMs={nowMs}
              bots={snapshot.bots}
              defaultBotId={defaultBotId}
              defaultBotName={defaultBotName}
              dispatchingId={dispatchingId}
              onOpenNewModal={openNewPlanModal}
              onOpenEditModal={openEditPlanModal}
              onTogglePlan={handleTogglePlan}
              onDeletePlan={handleDeletePlan}
              onDispatchPlan={handleDispatchPlan}
              onEditSubscription={openBillingModal}
            />
          ) : activeTab === "automations" ? (
            <div className="flex flex-col gap-6">
              <EventTriggersTab
                initialItems={automationTriggers}
                bots={snapshot.bots}
                groups={snapshot.groups}
                threads={snapshot.threads}
                skills={snapshot.skills}
                onRefreshSnapshot={refreshSnapshot}
              />
              {manualScripts.length > 0 ? (
                <section
                  className="flex flex-col gap-2 pt-4"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <h2 style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    手动 / 非定时脚本 ({manualScripts.length})
                  </h2>
                  <div className="flex flex-col" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
                    {manualScripts.map((sc) => (
                      <div
                        key={sc.id}
                        className="flex items-center justify-between gap-3 py-2.5"
                        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                      >
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">{sc.name}</div>
                          <div className="truncate font-mono-code text-[11.5px] text-[var(--ink-tertiary)]">
                            {sc.command}
                          </div>
                        </div>
                        <Button size="xs" variant="secondary" onClick={() => void handleRunScript(sc.id)}>
                          运行
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          ) : activeTab === "network" ? (
            <WorkflowNetworkTab
              routines={snapshot.routines}
              scriptRoutines={allScriptRoutines}
              eventTriggers={allEventTriggers}
              bots={snapshot.bots}
              groups={snapshot.groups}
              onJumpToTab={(tab) => setActiveTab(tab)}
              onOpenThread={(threadId) => openThread(threadId)}
            />
          ) : (
            <MonthRoutinesTab
              routines={snapshot.routines}
              scheduledScripts={scheduledScripts}
              scheduledTriggers={scheduledTriggers}
              quotaCards={quotaCards}
              bots={snapshot.bots}
              groups={snapshot.groups}
              nowMs={nowMs}
              runningId={runningId}
              deletingRoutineId={deletingRoutineId}
              onRunNow={handleRunNow}
              onToggleRoutine={handleToggleRoutine}
              onUpdateRoutine={handleUpdateRoutine}
              onBatchToggleRoutines={handleBatchToggleRoutines}
              onEditRoutine={openEditRoutineModal}
              onDeleteRoutine={handleDeleteRoutine}
              onOpenCreate={openCreateRoutineModal}
              onRunScript={handleRunScript}
              onToggleScript={handleToggleScript}
              onUpdateScriptNotifyMode={handleUpdateScriptNotifyMode}
              onDeleteScript={handleDeleteScript}
              onToggleTrigger={handleToggleTrigger}
              onDeleteTrigger={handleDeleteTrigger}
              onGoToMessages={() => setActiveSection("messages")}
              onEditSubscription={openBillingModal}
            />
          )}
        </div>
      </div>

      {/* Inline Subscription Manager Modal */}
      <SubscriptionBillingModal
        open={billingModalOpen}
        onClose={() => setBillingModalOpen(false)}
        quotaCards={quotaCards}
        nowMs={nowMs}
        loading={enginesLoading}
        initialFocusRowId={billingModalFocusId}
        onRefresh={loadEngines}
      />

      {/* Create / Edit Plan Modal */}
      <PlanEditorModal
        open={planModalOpen}
        onClose={() => setPlanModalOpen(false)}
        initialDraft={planDraft}
        bots={snapshot.bots}
        saving={savingPlanModal}
        onSave={handleSavePlanDraft}
      />

      {/* Create / Edit Routine Modal */}
      <Modal
        open={routineModalOpen}
        onClose={() => setRoutineModalOpen(false)}
        title={editingRoutineId ? "编辑定时任务" : "新建定时任务"}
        subtitle={`按 ${LOCAL_TZ} 时区自动运行并投递结果。`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRoutineModalOpen(false)}>
              取消
            </Button>
            <Button variant="primary" disabled={!canSaveRoutine} onClick={() => void handleSaveRoutine()}>
              {savingRoutine ? "保存中…" : editingRoutineId ? "保存修改" : "保存任务"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="tp-label">任务名称</span>
            <input
              className="tp-input"
              value={routineName}
              onChange={(e) => setRoutineName(e.target.value)}
              placeholder="例如：工作日晨间摘要"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="tp-label">让 Bot 做什么</span>
            <textarea
              className="tp-textarea"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="把昨天所有群里的进展整理成五条以内的要点，发给我。"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="tp-label">执行 Bot</span>
              <SelectMenu
                value={routineBotId || snapshot.me.assistantBotId || snapshot.bots[0]?.id || ""}
                onChange={setRoutineBotId}
                options={snapshot.bots.map((b) => ({ value: b.id, label: b.name }))}
                className="w-full"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="tp-label">结果投递</span>
              <SelectMenu
                value={targetGroupId}
                onChange={setTargetGroupId}
                options={[
                  { value: "none", label: "它和我的私聊" },
                  ...snapshot.groups.map((g) => ({ value: g.id, label: g.name })),
                ]}
                className="w-full"
              />
            </div>
          </div>

          {/* Schedule presets + custom Cron */}
          <div
            className="flex flex-col gap-3 rounded-[14px] p-3.5"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {ROUTINE_PRESETS.map((preset) => {
                const active = cronExpr === preset.cron;
                return (
                  <button
                    key={preset.cron}
                    type="button"
                    onClick={() => {
                      setCronExpr(preset.cron);
                      setScheduleLabel(preset.label);
                    }}
                    className="rounded-full border-0 px-2.5 py-1 cursor-pointer transition-colors"
                    style={{
                      background: active ? "var(--accent)" : "var(--bg-elevated)",
                      color: active ? "var(--accent-ink)" : "var(--ink-secondary)",
                      fontSize: 12,
                      fontWeight: active ? 500 : 400,
                    }}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="tp-label">显示标签</span>
                <input
                  className="tp-input"
                  value={scheduleLabel}
                  onChange={(e) => setScheduleLabel(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="tp-label">Cron 表达式</span>
                <input
                  className="tp-input font-mono-code"
                  value={cronExpr}
                  onChange={(e) => {
                    setCronExpr(e.target.value);
                    if (routineError) setRoutineError(null);
                  }}
                />
              </label>
              <div className="flex flex-col gap-1">
                <span className="tp-label">触发方式</span>
                <SelectMenu
                  value={channel}
                  onChange={setChannel}
                  options={[
                    { value: "in_app", label: "3pace 里" },
                    { value: "telegram", label: "Telegram" },
                    { value: "webhook", label: "Webhook" },
                  ]}
                  className="w-full"
                />
              </div>
            </div>
            {routineError ? (
              <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{routineError}</div>
            ) : null}
          </div>
        </div>
      </Modal>
    </div>
  );
}
