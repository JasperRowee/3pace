import type {
  Bot,
  LiveTaskCardPayload,
  ProposedWorkflowSpec,
  ProposedWorkflowStepSpec,
} from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import { Bell, Check, Loader2, Pencil, X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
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
  | "blind_arena"
  | "multi_bot";

export type ProposedWorkflowNodeKind =
  | "ai"
  | "agent"
  | "script"
  | "miniapp"
  | "emit_doc"
  | "approval_gate"
  | "approval"
  | "silent_notify"
  | "notify";

export type ProposedWorkflowStep = UnifiedProposedStepLike & Partial<ProposedWorkflowStepSpec>;

export type ProposedWorkflowPayload = Omit<
  UnifiedProposedPayloadLike,
  "steps" | "notifyOnComplete"
> &
  Partial<Omit<ProposedWorkflowSpec, "steps" | "notifyOnComplete">> & {
    steps?: ProposedWorkflowStep[];
    notifyOnComplete?:
      | UnifiedProposedPayloadLike["notifyOnComplete"]
      | ProposedWorkflowSpec["notifyOnComplete"];
  };

export type LiveTaskCardWithProposed = Omit<LiveTaskCardPayload, "proposedWorkflow"> & {
  phase: LiveTaskCardPayload["phase"] | "proposed";
  proposedWorkflow?: ProposedWorkflowPayload | ProposedWorkflowSpec | null;
};

export interface ProposedWorkflowCardProps {
  card: LiveTaskCardWithProposed;
  onRefresh: () => Promise<void>;
  canApprove?: boolean;
  approverOwnerName?: string;
}

function isGateOrNotifyRawStep(step: ProposedWorkflowStep): boolean {
  const kind = (step.nodeKind ?? step.kind ?? "").toLowerCase().trim();
  return (
    kind === "approval_gate" ||
    kind === "approval" ||
    kind === "gate" ||
    kind === "silent_notify" ||
    kind === "notify" ||
    kind === "inbox_notify"
  );
}

function isApprovalGateRawStep(step: ProposedWorkflowStep): boolean {
  const kind = (step.nodeKind ?? step.kind ?? "").toLowerCase().trim();
  return kind === "approval_gate" || kind === "approval" || kind === "gate";
}

function normalizeProposedForDraft(
  raw: ProposedWorkflowPayload | ProposedWorkflowSpec | null | undefined,
): UnifiedProposedPayloadLike {
  if (!raw) return {};
  const rawNotify = raw.notifyOnComplete;
  let notifyOnComplete: UnifiedProposedPayloadLike["notifyOnComplete"];
  if (typeof rawNotify === "boolean" || typeof rawNotify === "string" || rawNotify == null) {
    notifyOnComplete = rawNotify;
  } else if (typeof rawNotify === "object") {
    const rec = rawNotify as Record<string, unknown>;
    notifyOnComplete = Boolean(rec.inbox || rec.push || rec.group || rec.target || rec.mode);
  }
  return {
    title: raw.title,
    summary: raw.summary,
    mode: raw.mode,
    dispatchMode: (raw as ProposedWorkflowPayload).dispatchMode,
    blindDecisionMode: raw.blindDecisionMode,
    planMode: raw.planMode,
    executeMode: raw.executeMode,
    verifyMode: raw.verifyMode,
    verifyModel: raw.verifyModel,
    maxRetries: raw.maxRetries,
    steps: Array.isArray(raw.steps)
      ? raw.steps.map((s) => ({
          id: s.id,
          title: s.title,
          role: s.role,
          instruction: s.instruction,
          prompt: (s as UnifiedProposedStepLike).prompt,
          thinkingModules: s.thinkingModules,
          nodeKind: s.nodeKind,
          kind: (s as UnifiedProposedStepLike).kind,
          botId: (s as UnifiedProposedStepLike).botId ?? s.targetBotId ?? null,
          botName:
            (s as UnifiedProposedStepLike).botName ??
            s.assigneeName ??
            s.targetBotName ??
            null,
          targetBotId: s.targetBotId ?? (s as UnifiedProposedStepLike).botId ?? null,
          targetBotName:
            s.targetBotName ??
            s.assigneeName ??
            (s as UnifiedProposedStepLike).botName ??
            null,
          model: s.model,
          effort: s.effort,
          skills: s.skills,
        }))
      : undefined,
    notifyOnComplete,
  };
}

export const ProposedWorkflowCard = memo(function ProposedWorkflowCard({
  card,
  onRefresh,
  canApprove = true,
  approverOwnerName,
}: ProposedWorkflowCardProps) {
  const { snapshot } = useAppState();
  const bots = snapshot?.bots ?? [];

  const wfRaw = (card.proposedWorkflow ?? {}) as ProposedWorkflowPayload;
  const wfForDraft = useMemo(() => normalizeProposedForDraft(wfRaw), [wfRaw]);
  const parsed = useMemo(
    () => proposedWorkflowToUnifiedDraft(wfForDraft, card),
    [wfForDraft, card.title, card.mode, card.steps, card.workers],
  );

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<UnifiedWorkflowDraft>(parsed);
  const [busyAction, setBusyAction] = useState<"start" | "save" | "save_start" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (editing) return;
    setDraft(parsed);
  }, [card.taskLineId, card.updatedAt, editing, parsed]);

  const resolveBot = useMemo(() => {
    return (botId?: string | null, botName?: string | null): Bot | undefined => {
      if (botId) {
        const byId = bots.find((b) => b.id === botId);
        if (byId) return byId;
      }
      const cleanName = (botName ?? "").replace(/^@/, "").trim().toLowerCase();
      if (cleanName) {
        return bots.find((b) => b.name.trim().toLowerCase() === cleanName);
      }
      return undefined;
    };
  }, [bots]);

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

  const executionTags = useMemo(() => {
    const tags: string[] = [];
    const planLabel = PLAN_MODE_OPTIONS.find((o) => o.value === parsed.planMode)?.label;
    if (planLabel && parsed.planMode !== "skip") tags.push(`规划：${planLabel}`);
    const execLabel = EXECUTE_MODE_OPTIONS.find((o) => o.value === parsed.executeMode)?.label;
    if (execLabel) tags.push(`执行：${execLabel}`);
    if (parsed.dispatchMode === "blind") {
      const blindLabel = BLIND_DECISION_OPTIONS.find(
        (o) => o.value === parsed.blindDecisionMode,
      )?.label;
      if (blindLabel) tags.push(blindLabel);
    }
    return tags;
  }, [parsed.planMode, parsed.executeMode, parsed.dispatchMode, parsed.blindDecisionMode]);

  const nonGateWfSteps = useMemo(
    () => (Array.isArray(wfRaw.steps) ? wfRaw.steps.filter((s) => !isGateOrNotifyRawStep(s)) : []),
    [wfRaw.steps],
  );

  const displayRows = useMemo(() => {
    // If card only has workers (no wf steps and no card.steps), synthesize rows from card.workers
    if (
      nonGateWfSteps.length === 0 &&
      (card.steps?.length ?? 0) === 0 &&
      (card.workers?.length ?? 0) > 0
    ) {
      return card.workers!.map((w, idx) => {
        const matchedBot = resolveBot(null, w.role);
        return {
          id: w.id || `worker_${idx + 1}`,
          title: w.role || `支线 ${idx + 1}`,
          description: (w.task ?? "").trim(),
          assigneeKind: matchedBot ? ("bot" as const) : ("temp_worker" as const),
          assigneeName: w.role || "临时工",
          matchedBot,
          model: w.model,
          effort: w.effortLevel ?? "medium",
          skills: [] as string[],
        };
      });
    }

    return parsed.branches.map((branch, idx) => {
      const rawStep =
        (branch.id ? nonGateWfSteps.find((s) => s.id === branch.id) : undefined) ??
        nonGateWfSteps[idx];
      const cardStep =
        (branch.id ? card.steps?.find((s) => s.id === branch.id) : undefined) ??
        card.steps?.[idx];

      const assigneeKind = rawStep?.assigneeKind ?? cardStep?.assigneeKind;
      const assigneeBotId =
        branch.targetBotId ??
        rawStep?.targetBotId ??
        rawStep?.botId ??
        cardStep?.assigneeBotId ??
        null;
      const rawAssigneeName = (
        rawStep?.assigneeName ||
        cardStep?.assigneeName ||
        branch.targetBotName ||
        rawStep?.targetBotName ||
        rawStep?.botName ||
        rawStep?.role ||
        ""
      ).trim();

      const matchedBot =
        assigneeKind === "temp_worker" || assigneeKind === "human"
          ? undefined
          : (resolveBot(assigneeBotId, rawAssigneeName) ??
            (!rawAssigneeName && !assigneeKind && parsed.dispatchMode === "solo"
              ? resolveBot(card.leadBotId, null)
              : undefined));

      const fallbackAssigneeName =
        rawAssigneeName.replace(/^@/, "") ||
        matchedBot?.name ||
        (assigneeKind === "human"
          ? "人工成员"
          : assigneeKind === "temp_worker" || parsed.dispatchMode !== "solo"
            ? "临时工"
            : "");

      const description = (
        rawStep?.description ||
        cardStep?.description ||
        branch.instruction ||
        rawStep?.instruction ||
        cardStep?.prompt ||
        ""
      ).trim();

      const model =
        branch.model ||
        rawStep?.model ||
        (cardStep?.model ?? undefined) ||
        matchedBot?.model ||
        undefined;

      const effort = branch.effort || rawStep?.effort || (cardStep?.effort ?? undefined) || "medium";
      const skills = branch.skills ?? [];

      return {
        id: branch.id || `step_${idx + 1}`,
        title: branch.title,
        description: description !== branch.title.trim() ? description : "",
        assigneeKind,
        assigneeName: fallbackAssigneeName,
        matchedBot,
        model,
        effort,
        skills,
      };
    });
  }, [
    nonGateWfSteps,
    card.steps,
    card.workers,
    card.leadBotId,
    parsed.branches,
    parsed.dispatchMode,
    resolveBot,
  ]);

  const gatePreview = useMemo(() => {
    const reviewGate = card.reviewGate;
    const approvalGate = card.approvalGate;

    // 1. Who verifies
    const rawVerifyMode = reviewGate?.mode ?? wfRaw.verifyMode ?? parsed.verifyMode;
    const maxRetries =
      typeof reviewGate?.maxRetries === "number"
        ? reviewGate.maxRetries
        : typeof wfRaw.maxRetries === "number"
          ? wfRaw.maxRetries
          : parsed.maxRetries;

    let reviewerBot: Bot | undefined;
    let reviewerText = "";
    let reworkText = "";

    if (rawVerifyMode === "none") {
      reviewerText = "免自动验收（执行完直出）";
    } else if (rawVerifyMode === "independent") {
      const revName = (reviewGate?.reviewerName || wfRaw.verifyBotName || "").trim();
      reviewerBot = resolveBot(reviewGate?.reviewerBotId, revName);
      const revModel =
        reviewGate?.reviewerModel || wfRaw.verifyModel || parsed.verifyModel || reviewerBot?.model;
      const displayWho = revName.replace(/^@/, "") || reviewerBot?.name || "独立评审代理";
      reviewerText = revModel
        ? `${displayWho}（独立验收 · ${formatModelLabel(revModel)}）`
        : `${displayWho}（独立验收）`;
      reworkText =
        maxRetries > 0
          ? `未通过自动打回返工（最多 ${maxRetries} 次）`
          : "单次独立验收（不自动循环返工）";
    } else {
      const revName = (reviewGate?.reviewerName || wfRaw.verifyBotName || "").trim();
      reviewerBot =
        resolveBot(reviewGate?.reviewerBotId, revName) ?? resolveBot(card.leadBotId, null);
      const displayWho = revName.replace(/^@/, "") || reviewerBot?.name || "主责成员";
      reviewerText = `${displayWho}（本人自验）`;
      reworkText =
        maxRetries > 0
          ? `未通过自动返工（最多 ${maxRetries} 次）`
          : "单次自验（不自动循环返工）";
    }

    // 2. Which step requires human approval
    const explicitGateSteps = Array.isArray(wfRaw.steps)
      ? wfRaw.steps.filter((s) => isApprovalGateRawStep(s))
      : [];
    const isBlindHumanPick =
      parsed.dispatchMode === "blind" && parsed.blindDecisionMode === "human_preview";
    const approvalRequired = Boolean(
      approvalGate?.required ||
        (approvalGate && approvalGate.status !== "not_required") ||
        wfRaw.approvalRequired ||
        card.approvalRequired ||
        explicitGateSteps.length > 0 ||
        isBlindHumanPick,
    );

    let approvalText = "无需中途审批（验收通过后直接交付）";
    if (approvalRequired) {
      const customLabel = (approvalGate?.label || wfRaw.approvalPrompt || "").trim();
      if (customLabel) {
        approvalText = customLabel;
      } else if (explicitGateSteps.length > 0) {
        const titles = explicitGateSteps
          .map((s) => (s.title || "").trim())
          .filter(Boolean)
          .join("、");
        approvalText = titles ? `${titles}（需你拍板放行）` : "关键节点需你人工审批放行";
      } else if (isBlindHumanPick) {
        approvalText = "多路盲选方案产出后 · 需你预览择优拍板";
      } else {
        approvalText =
          rawVerifyMode === "none"
            ? "执行完成后 · 最终交付前需你人工审批"
            : "验收完成后 · 最终交付前需你人工审批";
      }
    }

    return {
      reviewerBot,
      reviewerText,
      reworkText,
      approvalRequired,
      approvalText,
    };
  }, [
    card.reviewGate,
    card.approvalGate,
    card.approvalRequired,
    card.leadBotId,
    wfRaw.verifyMode,
    wfRaw.verifyBotName,
    wfRaw.verifyModel,
    wfRaw.maxRetries,
    wfRaw.approvalRequired,
    wfRaw.approvalPrompt,
    wfRaw.steps,
    parsed.verifyMode,
    parsed.verifyModel,
    parsed.maxRetries,
    parsed.dispatchMode,
    parsed.blindDecisionMode,
    resolveBot,
  ]);

  const summaryText = (card.scopeSummary || wfRaw.scopeSummary || wfRaw.summary || "").trim();

  return (
    <div
      className="my-1 overflow-hidden rounded-[12px]"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Flat Monochrome Hairline Header */}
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
          {summaryText ? (
            <p
              className="m-0 px-3.5 py-2 text-[12px] leading-relaxed text-[var(--ink-secondary)]"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              {summaryText}
            </p>
          ) : null}

          <ol className="m-0 list-none p-0">
            {displayRows.map((row, idx) => {
              const effortNorm = (row.effort ?? "").toLowerCase();
              const effortLabel = EFFORT_OPTIONS.find((e) => e.value === effortNorm)?.label;
              const metaBits: string[] = [];
              if (row.model) metaBits.push(formatModelLabel(row.model));
              if (effortLabel && effortNorm !== "medium") metaBits.push(`${effortLabel}思考`);
              if (row.skills.length > 0) metaBits.push(row.skills.join(", "));

              const isTempBadge =
                !row.matchedBot &&
                row.assigneeKind !== "human" &&
                Boolean(row.assigneeName);
              const tempDisplayLabel =
                isTempBadge &&
                row.assigneeKind === "temp_worker" &&
                !row.assigneeName.includes("临时")
                  ? `临时工 · ${row.assigneeName}`
                  : row.assigneeName;

              return (
                <li
                  key={row.id || idx}
                  className="px-3.5 py-2"
                  style={{
                    borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="tp-tabular w-4 shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
                        {idx + 1}.
                      </span>
                      <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {row.title}
                      </span>

                      {row.matchedBot ? (
                        <span
                          className="inline-flex shrink-0 items-center gap-1 rounded-full py-0.5 pr-2 pl-1 text-[11px] font-medium text-[var(--ink-secondary)]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <BotAvatar bot={row.matchedBot} size={14} staticOnly />
                          <span className="max-w-[112px] truncate">
                            {row.assigneeName || row.matchedBot.name}
                          </span>
                        </span>
                      ) : row.assigneeName ? (
                        <span
                          className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ background: "var(--ink-muted)" }}
                          />
                          <span className="max-w-[120px] truncate">{tempDisplayLabel}</span>
                        </span>
                      ) : null}
                    </div>

                    {metaBits.length > 0 ? (
                      <span className="shrink-0 truncate text-[11px] text-[var(--ink-tertiary)]">
                        {metaBits.join(" · ")}
                      </span>
                    ) : null}
                  </div>

                  {row.description ? (
                    <div
                      title={row.description}
                      className="mt-0.5 truncate pl-6 text-[11.5px] leading-snug text-[var(--ink-tertiary)]"
                    >
                      {row.description}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>

          {executionTags.length > 0 ? (
            <div
              className="flex flex-wrap items-center gap-1.5 px-3.5 py-1.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              {executionTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)]"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  {tag}
                </span>
              ))}
            </div>
          ) : null}

          {/* Downstream Review & Approval Gates Preview */}
          <div
            className="flex flex-col gap-1.5 px-3.5 py-2.5 text-[11.5px]"
            style={{
              background: "var(--bg-subtle)",
              borderTop: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                后续验收与审批
              </span>
              {parsed.notifyOnComplete ? (
                <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--ink-tertiary)]">
                  <Bell size={10} />
                  <span>完成后静默提醒收件箱</span>
                </span>
              ) : null}
            </div>

            <div className="flex flex-col gap-1 leading-[1.45]">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="shrink-0 text-[var(--ink-tertiary)]">验收规则：</span>
                <span className="inline-flex items-center gap-1 font-medium text-[var(--ink-primary)]">
                  {gatePreview.reviewerBot ? (
                    <BotAvatar bot={gatePreview.reviewerBot} size={14} staticOnly />
                  ) : null}
                  <span>{gatePreview.reviewerText}</span>
                </span>
                {gatePreview.reworkText ? (
                  <>
                    <span className="text-[var(--ink-muted)]">·</span>
                    <span className="text-[var(--ink-secondary)]">{gatePreview.reworkText}</span>
                  </>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="shrink-0 text-[var(--ink-tertiary)]">人工审批：</span>
                <span
                  className={
                    gatePreview.approvalRequired
                      ? "font-medium text-[var(--ink-primary)]"
                      : "text-[var(--ink-tertiary)]"
                  }
                >
                  {gatePreview.approvalText}
                </span>
              </div>
            </div>
          </div>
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

      {/* Flat Monochrome Footer Actions */}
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
              title="批准执行（开工）"
              className="tp-btn tp-btn-sm tp-btn-primary"
            >
              {busyAction === "start" ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Check size={12} strokeWidth={2.2} />
              )}
              <span>批准执行</span>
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
                <Check size={12} strokeWidth={2.2} />
              )}
              <span>保存并批准执行</span>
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
