import type { EngineAccountStatus, RoutineItem } from "@3pace/shared";
import { Button, Modal, SelectMenu, cn } from "@3pace/ui";
import { CalendarDays, CreditCard, Network, Plus, Terminal, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { EventTriggersTab } from "./plans/EventTriggersTab.tsx";
import { PlanEditorModal } from "./plans/PlanEditorModal.tsx";
import { ScriptRoutinesTab } from "./plans/ScriptRoutinesTab.tsx";
import { SubscriptionBillingModal } from "./plans/SubscriptionBillingModal.tsx";
import { UnifiedCalendarTab } from "./plans/UnifiedCalendarTab.tsx";
import { WorkflowNetworkTab } from "./plans/WorkflowNetworkTab.tsx";
import {
  LOCAL_TZ,
  buildConnectedQuotaCards,
  fromDateKey,
  startOfDay,
  toDateKey,
  type PlanDraft,
  type PlanItem,
  type PlanStatus,
} from "./plans/types.ts";

type ScheduleTab = "calendar" | "scripts" | "triggers" | "network";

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

function mapLegacyTab(raw?: string | null): ScheduleTab {
  if (raw === "scripts") return "scripts";
  if (raw === "triggers" || raw === "automations") return "triggers";
  if (raw === "network") return "network";
  return "calendar";
}

export function RoutinesView() {
  const { snapshot, updateRoutine, refreshSnapshot, setActiveSection, openThread } = useAppState();
  const [activeTab, setActiveTab] = useState<ScheduleTab>(() => {
    try {
      const initial = window.sessionStorage.getItem("3pace:routines-initial-tab");
      if (initial) {
        window.sessionStorage.removeItem("3pace:routines-initial-tab");
        return mapLegacyTab(initial);
      }
    } catch {
      // ignore storage error
    }
    return "calendar";
  });

  const [selectedDate, setSelectedDate] = useState<Date>(() => startOfDay(new Date()));
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Plans state
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [savingPlanModal, setSavingPlanModal] = useState(false);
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

  // Live engines & subscription billing state
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [enginesLoading, setEnginesLoading] = useState(true);
  const [billingModalOpen, setBillingModalOpen] = useState(false);
  const [billingModalFocusId, setBillingModalFocusId] = useState<string | null>(null);

  // Routine create/edit modal state
  const [routineModalOpen, setRoutineModalOpen] = useState(false);
  const [editingRoutineId, setEditingRoutineId] = useState<string | null>(null);
  const [savingRoutine, setSavingRoutine] = useState(false);
  const [routineError, setRoutineError] = useState<string | null>(null);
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
      const tab = (ev as CustomEvent<{ tab?: string }>).detail?.tab;
      if (tab) {
        setActiveTab(mapLegacyTab(tab));
      }
    };
    window.addEventListener("3pace:open-routines-tab", onOpenTab);
    return () => window.removeEventListener("3pace:open-routines-tab", onOpenTab);
  }, []);

  const quotaCards = useMemo(() => buildConnectedQuotaCards(engines), [engines]);

  const openBillingModal = (focusRowId?: string | null) => {
    setBillingModalFocusId(focusRowId ?? null);
    setBillingModalOpen(true);
  };

  // ── Plan Handlers ──────────────────────────────────────────────────────────

  const openNewPlanModal = (prefillDateKey: string | null = null) => {
    let dueAt: number | null = null;
    if (prefillDateKey) {
      const d = fromDateKey(prefillDateKey);
      d.setHours(10, 0, 0, 0);
      dueAt = d.getTime();
    }
    setPlanDraft({
      title: "",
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

  const handleQuickAddPlan = async (title: string, dateKey: string) => {
    const d = fromDateKey(dateKey);
    d.setHours(10, 0, 0, 0);
    const payload = {
      title,
      dueAt: d.getTime(),
      remindBeforeMin: null,
      repeatRule: "none" as const,
      priority: "normal" as const,
      linkedBotId: null,
    };
    try {
      const res = await fetch(`${API_ORIGIN}/api/plans`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; plan?: PlanItem };
        if (data.ok && data.plan) {
          setPlans((prev) => [data.plan!, ...prev]);
        } else {
          await loadPlans();
        }
      }
    } catch {
      await loadPlans();
    }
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
    setPlans((prev) => prev.filter((p) => p.id !== planId));
    try {
      const res = await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(planId)}`, { method: "DELETE" });
      if (!res.ok) {
        setPlans(prevPlans);
      }
    } catch {
      setPlans(prevPlans);
    }
  };

  // ── Routine & Script Handlers ──────────────────────────────────────────────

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

  const handleRunRoutineNow = async (id: string) => {
    setRunningId(id);
    try {
      await desktopApi.runRoutine(id);
      await refreshSnapshot();
    } finally {
      setRunningId(null);
    }
  };

  const handleToggleRoutine = async (id: string, enabled: boolean) => {
    await updateRoutine(id, { enabled });
  };

  const handleDeleteRoutine = async (id: string) => {
    setDeletingRoutineId(id);
    try {
      const res = await fetch(`${API_ORIGIN}/api/routines/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await refreshSnapshot();
        setRoutineModalOpen(false);
        setEditingRoutineId(null);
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

  const allScriptRoutines = snapshot.scriptRoutines ?? [];
  const allEventTriggers = snapshot.eventTriggers ?? [];

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
    >
      {/* Ultra-Clean 52px Top Bar */}
      <header
        className="app-drag-region flex h-[52px] shrink-0 items-center justify-between gap-4 px-6"
        style={{
          background: "var(--bg-canvas)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center gap-4">
          <h1
            className="select-none"
            style={{
              fontSize: 16,
              fontWeight: 600,
              letterSpacing: "-0.02em",
              color: "var(--ink-primary)",
            }}
          >
            日程
          </h1>

          {/* Clean Segmented Switcher: 日历 | 定时脚本 | 事件触发 | 工作流网 */}
          <div
            role="tablist"
            aria-label="日程视图切换"
            className="app-no-drag inline-flex items-center gap-0.5 rounded-[10px] p-0.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {(
              [
                { id: "calendar" as const, label: "日历", Icon: CalendarDays },
                { id: "scripts" as const, label: "定时脚本", Icon: Terminal },
                { id: "triggers" as const, label: "事件触发", Icon: Zap },
                { id: "network" as const, label: "工作流网", Icon: Network },
              ] as const
            ).map(({ id, label, Icon }) => {
              const selected = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-[8px] border-0 px-2.5 py-1 text-[12.5px] cursor-pointer outline-none transition-all duration-150",
                    selected
                      ? "shadow-xs font-medium"
                      : "bg-transparent font-normal hover:bg-black/[0.03] dark:hover:bg-white/[0.05]",
                  )}
                  style={{
                    background: selected ? "var(--bg-elevated)" : "transparent",
                    color: selected ? "var(--ink-primary)" : "var(--ink-secondary)",
                  }}
                >
                  <Icon size={13} strokeWidth={selected ? 1.9 : 1.5} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => openBillingModal(null)}
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-normal cursor-pointer transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
            style={{
              background: "transparent",
              border: "0.5px solid var(--edge-hairline)",
              color: "var(--ink-secondary)",
            }}
          >
            <CreditCard size={12.5} style={{ color: "var(--ink-muted)" }} />
            <span>订阅账单</span>
          </button>

          <button
            type="button"
            onClick={() => openNewPlanModal(toDateKey(selectedDate))}
            className="inline-flex h-8 items-center gap-1 rounded-full border-0 px-3.5 text-[12.5px] font-medium cursor-pointer transition-opacity hover:opacity-90"
            style={{
              background: "#18181B",
              color: "#FFFFFF",
            }}
          >
            <Plus size={13.5} strokeWidth={2.2} />
            <span>新建日程</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      {activeTab === "calendar" ? (
        <UnifiedCalendarTab
          plans={plans}
          plansLoading={plansLoading}
          routines={snapshot.routines}
          scriptRoutines={allScriptRoutines}
          bots={snapshot.bots}
          selectedDate={selectedDate}
          onSelectDate={setSelectedDate}
          runningId={runningId}
          onQuickAddPlan={handleQuickAddPlan}
          onOpenNewPlan={(dateKey) => openNewPlanModal(dateKey)}
          onEditPlan={openEditPlanModal}
          onTogglePlan={handleTogglePlan}
          onDeletePlan={handleDeletePlan}
          onOpenNewRoutine={hasBots ? openCreateRoutineModal : undefined}
          onEditRoutine={openEditRoutineModal}
          onToggleRoutine={handleToggleRoutine}
          onRunRoutineNow={handleRunRoutineNow}
          onToggleScript={handleToggleScript}
          onRunScriptNow={handleRunScript}
        />
      ) : (
        <div className="flex-1 overflow-y-auto px-8 py-6 pb-14" style={{ scrollbarGutter: "stable" }}>
          <div className="mx-auto flex w-full max-w-[1040px] min-w-0 flex-col">
            {activeTab === "scripts" ? (
              <ScriptRoutinesTab
                initialItems={allScriptRoutines}
                bots={snapshot.bots}
                groups={snapshot.groups}
                threads={snapshot.threads}
                onRefreshSnapshot={refreshSnapshot}
              />
            ) : activeTab === "triggers" ? (
              <EventTriggersTab
                initialItems={allEventTriggers}
                bots={snapshot.bots}
                groups={snapshot.groups}
                threads={snapshot.threads}
                skills={snapshot.skills}
                onRefreshSnapshot={refreshSnapshot}
              />
            ) : (
              <WorkflowNetworkTab
                routines={snapshot.routines}
                scriptRoutines={allScriptRoutines}
                eventTriggers={allEventTriggers}
                bots={snapshot.bots}
                groups={snapshot.groups}
                onJumpToTab={(t) => setActiveTab(t === "routines" ? "calendar" : "triggers")}
                onOpenThread={(threadId) => {
                  openThread(threadId);
                  setActiveSection("messages");
                }}
              />
            )}
          </div>
        </div>
      )}

      {/* Plan Editor Modal */}
      <PlanEditorModal
        open={planModalOpen}
        onClose={() => setPlanModalOpen(false)}
        initialDraft={planDraft}
        bots={snapshot.bots}
        saving={savingPlanModal}
        onSave={handleSavePlanDraft}
      />

      {/* Subscription Billing Modal */}
      <SubscriptionBillingModal
        open={billingModalOpen}
        onClose={() => setBillingModalOpen(false)}
        quotaCards={quotaCards}
        nowMs={nowMs}
        loading={enginesLoading}
        initialFocusRowId={billingModalFocusId}
        onRefresh={loadEngines}
      />

      {/* Create / Edit AI Routine Modal */}
      <Modal
        open={routineModalOpen}
        onClose={() => setRoutineModalOpen(false)}
        title={editingRoutineId ? "编辑定时例行" : "新建定时例行"}
        subtitle={`按 ${LOCAL_TZ} 时区自动运行并投递结果。`}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <div>
              {editingRoutineId ? (
                <Button
                  variant="ghost"
                  disabled={deletingRoutineId === editingRoutineId}
                  onClick={() => void handleDeleteRoutine(editingRoutineId)}
                >
                  {deletingRoutineId === editingRoutineId ? "删除中…" : "删除"}
                </Button>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => setRoutineModalOpen(false)}>
                取消
              </Button>
              <Button variant="primary" disabled={!canSaveRoutine} onClick={() => void handleSaveRoutine()}>
                {savingRoutine ? "保存中…" : editingRoutineId ? "保存修改" : "保存任务"}
              </Button>
            </div>
          </div>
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

          <div
            className="flex flex-col gap-3 rounded-[14px] p-3.5"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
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
                      background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                      color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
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
