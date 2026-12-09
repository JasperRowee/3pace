import type { LiveTaskCardPayload } from "@3pace/shared";
import { Bell, Check, Loader2, Pencil, Play, X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { formatModelLabel } from "./modelHelpers.ts";
import {
  BLIND_DECISION_OPTIONS,
  EFFORT_OPTIONS,
  EXECUTE_MODE_OPTIONS,
  formatDispatchModeLabel,
  PLAN_MODE_OPTIONS,
  proposedWorkflowToUnifiedDraft,
  UnifiedWorkflowEditor,
  unifiedDraftToProposedPatch,
  VERIFY_MODE_OPTIONS,
  type UnifiedProposedPayloadLike,
  type UnifiedProposedStepLike,
  type UnifiedWorkflowDraft,
} from "./UnifiedWorkflowEditor.tsx";

export type ProposedWorkflowMode =
  | "solo"
  | "parallel"
  | "self_claim"
  | "pipeline"
  | "blind"
  | "multi_bot";

export type ProposedWorkflowNodeKind =
  | "ai"
  | "agent"
  | "script"
  | "approval_gate"
  | "approval"
  | "silent_notify"
  | "notify";

export type ProposedWorkflowStep = UnifiedProposedStepLike;
export type ProposedWorkflowPayload = UnifiedProposedPayloadLike;

export type LiveTaskCardWithProposed = LiveTaskCardPayload & {
  phase: LiveTaskCardPayload["phase"] | "proposed";
  proposedWorkflow?: ProposedWorkflowPayload | null;
};

export interface ProposedWorkflowCardProps {
  card: LiveTaskCardWithProposed;
  onRefresh: () => Promise<void>;
  canApprove?: boolean;
  approverOwnerName?: string;
}

export const ProposedWorkflowCard = memo(function ProposedWorkflowCard({
  card,
  onRefresh,
  canApprove = true,
  approverOwnerName,
}: ProposedWorkflowCardProps) {
  const wf: ProposedWorkflowPayload = card.proposedWorkflow ?? {};
  const parsed = useMemo(
    () => proposedWorkflowToUnifiedDraft(wf, card),
    [wf, card.title, card.mode, card.steps, card.workers],
  );

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<UnifiedWorkflowDraft>(parsed);
  const [busyAction, setBusyAction] = useState<"start" | "save" | "save_start" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (editing) return;
    setDraft(parsed);
  }, [card.taskLineId, card.updatedAt, editing, parsed]);

  const handleStart = async () => {
    if (busyAction || !canApprove) return;
    setBusyAction("start");
    setErrorMsg(null);
    try {
      const res = await desktopApi.startProposedWorkflow(card.taskLineId);
      if (!res.ok) {
        setErrorMsg(res.error ?? "启动失败，请重试");
        return;
      }
      await onRefresh();
    } catch {
      setErrorMsg("网络异常，请重试");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSave = async (andStart: boolean) => {
    if (busyAction) return;
    setBusyAction(andStart ? "save_start" : "save");
    setErrorMsg(null);
    try {
      const patchRes = await desktopApi.patchProposedWorkflow(
        card.taskLineId,
        unifiedDraftToProposedPatch(draft),
      );
      if (!patchRes.ok) {
        setErrorMsg(patchRes.error ?? "保存失败，请重试");
        return;
      }
      if (andStart) {
        const startRes = await desktopApi.startProposedWorkflow(card.taskLineId);
        if (!startRes.ok) {
          setErrorMsg(startRes.error ?? "启动失败，请重试");
          return;
        }
      }
      setEditing(false);
      await onRefresh();
    } catch {
      setErrorMsg("网络异常，请重试");
    } finally {
      setBusyAction(null);
    }
  };

  const summaryTags = useMemo(() => {
    const tags: string[] = [];
    const planLabel = PLAN_MODE_OPTIONS.find((o) => o.value === parsed.planMode)?.label;
    if (planLabel && parsed.planMode !== "skip") tags.push(planLabel);
    const execLabel = EXECUTE_MODE_OPTIONS.find((o) => o.value === parsed.executeMode)?.label;
    if (execLabel) tags.push(execLabel);
    const verifyLabel = VERIFY_MODE_OPTIONS.find((o) => o.value === parsed.verifyMode)?.label;
    if (verifyLabel) {
      tags.push(
        parsed.verifyMode === "independent" && parsed.verifyModel
          ? `${verifyLabel} · ${formatModelLabel(parsed.verifyModel)}`
          : verifyLabel,
      );
    }
    if (parsed.dispatchMode === "blind") {
      const blindLabel = BLIND_DECISION_OPTIONS.find(
        (o) => o.value === parsed.blindDecisionMode,
      )?.label;
      if (blindLabel) tags.push(blindLabel);
    }
    if (parsed.maxRetries > 0) {
      tags.push(`退回上限 ${parsed.maxRetries} 次`);
    }
    return tags;
  }, [parsed]);

  return (
    <div
      className="my-1.5 overflow-hidden rounded-[12px]"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Flat Pure-White Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: "var(--ink-primary)" }}
          />
          <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
            {parsed.title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className="rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            {formatDispatchModeLabel(parsed.dispatchMode)}
          </span>
          <span className="text-[11px] text-[var(--ink-tertiary)]">待开工</span>
        </div>
      </div>

      {/* Body: Read View or Unified Minimalist Editor */}
      {!editing ? (
        <div className="flex flex-col">
          {wf.summary ? (
            <p
              className="m-0 px-3.5 py-2 text-[12px] leading-relaxed text-[var(--ink-secondary)]"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              {wf.summary}
            </p>
          ) : null}

          <ol className="m-0 list-none p-0">
            {parsed.branches.map((step, idx) => {
              const effortLabel = EFFORT_OPTIONS.find((e) => e.value === step.effort)?.label;
              const metaBits: string[] = [];
              if (step.model) metaBits.push(formatModelLabel(step.model));
              if (effortLabel && step.effort !== "medium") metaBits.push(`${effortLabel}思考`);
              if (step.targetBotName) metaBits.push(`@${step.targetBotName}`);
              if (step.skills && step.skills.length > 0) metaBits.push(step.skills.join(", "));
              return (
                <li
                  key={step.id || idx}
                  className="px-3.5 py-2"
                  style={{
                    borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="tp-tabular w-4 shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
                        {idx + 1}.
                      </span>
                      <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {step.title}
                      </span>
                    </div>
                    {metaBits.length > 0 ? (
                      <span className="truncate text-[11px] text-[var(--ink-tertiary)]">
                        {metaBits.join(" · ")}
                      </span>
                    ) : null}
                  </div>
                  {step.instruction ? (
                    <div className="mt-0.5 line-clamp-2 pl-6 text-[11.5px] leading-snug text-[var(--ink-tertiary)]">
                      {step.instruction}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>

          {summaryTags.length > 0 || parsed.notifyOnComplete ? (
            <div
              className="flex flex-wrap items-center gap-1.5 px-3.5 py-2"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              {summaryTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)]"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  {tag}
                </span>
              ))}
              {parsed.notifyOnComplete ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)]"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <Bell size={10} />
                  完成后静默提醒收件箱
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <UnifiedWorkflowEditor
          value={draft}
          onChange={setDraft}
          showTitleInput
          showNotifyToggle
          compact
        />
      )}

      {errorMsg ? (
        <div
          className="px-3.5 py-1.5 text-[11.5px]"
          style={{
            color: "var(--status-danger)",
            borderTop: "0.5px solid var(--edge-hairline)",
          }}
        >
          {errorMsg}
        </div>
      ) : null}

      {/* Flat Pure-White Footer Actions */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        {!canApprove ? (
          <span className="text-[11.5px] text-[var(--ink-tertiary)]">
            仅 {approverOwnerName || "任务发起人"} 可确认开工
          </span>
        ) : !editing ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleStart}
              className="tp-btn tp-btn-sm tp-btn-primary"
            >
              {busyAction === "start" ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Play size={11} fill="currentColor" />
              )}
              <span>开工</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => {
                setDraft(parsed);
                setEditing(true);
              }}
              className="tp-btn tp-btn-sm tp-btn-secondary"
            >
              <Pencil size={11.5} />
              <span>编辑工作流</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSave(true)}
              className="tp-btn tp-btn-sm tp-btn-primary"
            >
              {busyAction === "save_start" ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Play size={11} fill="currentColor" />
              )}
              <span>保存并开工</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSave(false)}
              className="tp-btn tp-btn-sm tp-btn-secondary"
            >
              {busyAction === "save" ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Check size={12} />
              )}
              <span>保存修改</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => {
                setEditing(false);
                setErrorMsg(null);
              }}
              className="tp-btn tp-btn-sm tp-btn-ghost"
            >
              <X size={12} />
              <span>取消</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
