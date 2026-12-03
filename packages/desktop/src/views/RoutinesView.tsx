import type { EngineAccountStatus } from "@3pace/shared";
import { Button, Modal, SelectMenu, cn } from "@3pace/ui";
import { Clock, ListChecks, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { MonthRoutinesTab } from "./plans/MonthRoutinesTab.tsx";
import { PlanEditorModal } from "./plans/PlanEditorModal.tsx";
import { QuotaResetStrip } from "./plans/QuotaResetStrip.tsx";
import {
  LOCAL_TZ,
  buildConnectedQuotaCards,
  extractQuotaMilestones,
  fromDateKey,
  type PlanDraft,
  type PlanItem,
  type PlanStatus,
  type PlansTab,
} from "./plans/types.ts";
import { WeekPlansTab } from "./plans/WeekPlansTab.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const ROUTINE_PRESETS = [
  { label: "工作日 09:00", cron: "0 9 * * 1-5" },
  { label: "每天 18:00", cron: "0 18 * * *" },
  { label: "每周一 09:30", cron: "30 9 * * 1" },
  { label: "每周五 17:00", cron: "0 17 * * 5" },
] as const;

export function RoutinesView() {
  const { snapshot, updateRoutine, refreshSnapshot, setActiveSection, openThread } = useAppState();
  const [activeTab, setActiveTab] = useState<PlansTab>("plans");
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Plans state
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [submittingQuick, setSubmittingQuick] = useState(false);
  const [savingPlanModal, setSavingPlanModal] = useState(false);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);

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

  // Routines modal & action state
  const [createRoutineOpen, setCreateRoutineOpen] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [deletingRoutineId, setDeletingRoutineId] = useState<string | null>(null);
  const [routineName, setRoutineName] = useState("");
  const [routineBotId, setRoutineBotId] = useState("");
  const [targetGroupId, setTargetGroupId] = useState("none");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [scheduleLabel, setScheduleLabel] = useState("工作日 09:00");
  const [channel, setChannel] = useState<"in_app" | "telegram" | "webhook">("in_app");
  const [prompt, setPrompt] = useState("");

  // Quota state
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [loadingQuotas, setLoadingQuotas] = useState(false);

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
    setLoadingQuotas(true);
    try {
      const res = await fetch(`${API_ORIGIN}/api/ai/engines`);
      if (!res.ok) return;
      const data = (await res.json()) as { engines?: EngineAccountStatus[] };
      if (Array.isArray(data.engines)) {
        setEngines(data.engines);
      }
    } catch {
      // ignore network error
    } finally {
      setLoadingQuotas(false);
    }
  }, []);

  useEffect(() => {
    void loadPlans();
    void loadEngines();
    const onEnginesUpdated = () => {
      void loadEngines();
    };
    window.addEventListener("3pace:engines-updated", onEnginesUpdated);
    return () => {
      window.removeEventListener("3pace:engines-updated", onEnginesUpdated);
    };
  }, [loadPlans, loadEngines]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (activeTab === "plans") {
      void loadPlans();
    }
  }, [activeTab, loadPlans]);

  const quotaCards = useMemo(() => buildConnectedQuotaCards(engines), [engines]);
  const quotaMilestones = useMemo(() => extractQuotaMilestones(quotaCards, nowMs), [quotaCards, nowMs]);
  const pendingTodoCount = useMemo(() => plans.filter((p) => p.status !== "done").length, [plans]);

  // ── Plan Handlers ──────────────────────────────────────────────────────────

  const handleQuickAddPlan = async (title: string, selectedDateKey: string | null) => {
    const clean = title.trim();
    if (!clean || submittingQuick) return;
    setSubmittingQuick(true);
    try {
      let dueAt: number | null = null;
      if (selectedDateKey) {
        const d = fromDateKey(selectedDateKey);
        d.setHours(18, 0, 0, 0);
        dueAt = d.getTime();
      }
      const res = await fetch(`${API_ORIGIN}/api/plans`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: clean,
          dueAt,
          remindBeforeMin: null,
          priority: "normal",
          repeatRule: "none",
          linkedBotId: defaultBotId || null,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; plan?: PlanItem };
        if (data.ok && data.plan) {
          setPlans((prev) => [data.plan!, ...prev]);
        }
      }
    } finally {
      setSubmittingQuick(false);
    }
  };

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
            // Preserve remindBeforeMin optimistically if server omits optional field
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
    setPlans((prev) => prev.filter((p) => p.id !== planId));
    try {
      await fetch(`${API_ORIGIN}/api/plans/${encodeURIComponent(planId)}`, { method: "DELETE" });
    } catch {
      void loadPlans();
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
  const canSaveRoutine = Boolean(routineName.trim() && prompt.trim());

  const handleRunNow = async (id: string) => {
    setRunningId(id);
    await desktopApi.runRoutine(id);
    await refreshSnapshot();
    setRunningId(null);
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
      }
    } finally {
      setDeletingRoutineId(null);
    }
  };

  const handleCreateRoutine = async () => {
    if (!canSaveRoutine) return;
    await desktopApi.createRoutine({
      name: routineName.trim(),
      botId: routineBotId || snapshot.me.assistantBotId || snapshot.bots[0]!.id,
      targetGroupId: targetGroupId === "none" ? null : targetGroupId,
      scheduleLabel,
      cronExpr,
      timezone: LOCAL_TZ,
      channel,
      prompt: prompt.trim(),
      enabled: true,
    });
    setRoutineName("");
    setPrompt("");
    setCreateRoutineOpen(false);
    await refreshSnapshot();
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Centered Header (window-draggable top strip) */}
      <header className="app-drag-region shrink-0 px-6 pt-7 pb-4">
        <div className="mx-auto flex w-full max-w-[840px] flex-col gap-4">
          <div className="flex items-end justify-between gap-4">
            <div className="min-w-0">
              <h1
                className="tp-title"
                style={{
                  fontSize: 24,
                  fontWeight: 550,
                  lineHeight: 1.15,
                  letterSpacing: "-0.02em",
                  color: "var(--ink-primary)",
                }}
              >
                计划
              </h1>
              <p className="mt-1.5" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                工作待办、Bot 定时任务与账号额度重置节奏
              </p>
            </div>

            <div className="app-no-drag flex shrink-0 items-center gap-2">
              {activeTab === "plans" ? (
                <Button size="sm" variant="primary" onClick={() => openNewPlanModal()}>
                  <Plus size={14} /> 新建待办
                </Button>
              ) : hasBots ? (
                <Button size="sm" variant="primary" onClick={() => setCreateRoutineOpen(true)}>
                  <Plus size={14} /> 新建定时任务
                </Button>
              ) : null}
            </div>
          </div>

          {/* 2-Tab Segmented Control */}
          <div className="app-no-drag flex items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="计划视图切换"
              className="inline-flex items-center gap-1 rounded-[12px] p-1"
              style={{ background: "var(--bg-subtle)" }}
            >
              {(
                [
                  { id: "plans" as const, label: "待办与提醒", count: pendingTodoCount, Icon: ListChecks },
                  { id: "routines" as const, label: "定时任务", count: snapshot.routines.length, Icon: Clock },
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
                      "flex items-center gap-1.5 rounded-[9px] border-0 px-3.5 py-1.5 cursor-pointer outline-none transition-all duration-150",
                      selected
                        ? "shadow-[var(--shadow-xs)]"
                        : "bg-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06]",
                    )}
                    style={{
                      background: selected ? "var(--bg-elevated)" : "transparent",
                      color: selected ? "var(--ink-primary)" : "var(--ink-secondary)",
                      fontSize: 13,
                      fontWeight: selected ? 500 : 400,
                    }}
                  >
                    <Icon size={14} strokeWidth={selected ? 1.9 : 1.6} />
                    <span>{label}</span>
                    {count > 0 ? (
                      <span
                        className="tp-tabular rounded-full px-1.5"
                        style={{
                          fontSize: 11,
                          background: selected ? "var(--bg-subtle)" : "transparent",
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
        </div>
      </header>

      {/* Centered Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-6 pb-12">
        <div className="mx-auto flex w-full max-w-[840px] flex-col gap-5">
          {/* External Compact Quota Reset Strip (visible across both tabs) */}
          <QuotaResetStrip
            quotaCards={quotaCards}
            nowMs={nowMs}
            loading={loadingQuotas}
            onRefresh={() => void loadEngines()}
          />

          {activeTab === "plans" ? (
            <WeekPlansTab
              plans={plans}
              plansLoading={plansLoading}
              nowMs={nowMs}
              bots={snapshot.bots}
              defaultBotId={defaultBotId}
              defaultBotName={defaultBotName}
              quotaMilestones={quotaMilestones}
              dispatchingId={dispatchingId}
              submittingQuick={submittingQuick}
              onQuickAdd={handleQuickAddPlan}
              onOpenNewModal={openNewPlanModal}
              onOpenEditModal={openEditPlanModal}
              onTogglePlan={handleTogglePlan}
              onDeletePlan={handleDeletePlan}
              onDispatchPlan={handleDispatchPlan}
            />
          ) : (
            <MonthRoutinesTab
              routines={snapshot.routines}
              bots={snapshot.bots}
              groups={snapshot.groups}
              nowMs={nowMs}
              quotaMilestones={quotaMilestones}
              runningId={runningId}
              deletingRoutineId={deletingRoutineId}
              onRunNow={handleRunNow}
              onToggleRoutine={handleToggleRoutine}
              onDeleteRoutine={handleDeleteRoutine}
              onOpenCreate={() => setCreateRoutineOpen(true)}
              onGoToMessages={() => setActiveSection("messages")}
            />
          )}
        </div>
      </div>

      {/* Create / Edit Plan Modal */}
      <PlanEditorModal
        open={planModalOpen}
        onClose={() => setPlanModalOpen(false)}
        initialDraft={planDraft}
        bots={snapshot.bots}
        saving={savingPlanModal}
        onSave={handleSavePlanDraft}
      />

      {/* Create Routine Modal */}
      <Modal
        open={createRoutineOpen}
        onClose={() => setCreateRoutineOpen(false)}
        title="新建定时任务"
        subtitle={`按 ${LOCAL_TZ} 时区自动运行并投递结果。`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateRoutineOpen(false)}>
              取消
            </Button>
            <Button variant="primary" disabled={!canSaveRoutine} onClick={() => void handleCreateRoutine()}>
              保存任务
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
                  onChange={(e) => setCronExpr(e.target.value)}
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
          </div>
        </div>
      </Modal>
    </div>
  );
}
