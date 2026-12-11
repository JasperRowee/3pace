import { memo, useCallback, useMemo, type CSSProperties, type ReactElement } from "react";
import type { ChatAttachment, LiveTaskCardPayload, ReviewDiffItem } from "@3pace/shared";
import { botInk } from "@3pace/ui";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import type { QuickModelOption } from "./modelHelpers.ts";
import { BlindResultFooter, type BlindResultFooterProps } from "./BlindResultFooter.tsx";
import type { PureDeliveryItem } from "./PureDeliveryBar.tsx";
import { PureWorkflowStrip, type PureWorkflowStripProps, type WorkflowStripStatus, type WorkflowStripStep, type WorkflowStripStepState } from "./PureWorkflowStrip.tsx";
export { BlindResultFooter, type BlindResultFooterProps };

export function stripMarkdownFileLinks(text?: string | null): string {
  if (!text) return "";
  return text
    .replace(/\[([^\]]+)\]\((?:file|vscode|cursor|antigravity):\/\/[^)]+\)/gi, "$1")
    .replace(/\[([^\]]+)\]\(\/[^)\s]+\)/g, "$1")
    .trim();
}

export interface LiveTaskCardProps {
  card: LiveTaskCardPayload; modelOptions: QuickModelOption[]; onRefresh: () => Promise<void>; canApprove?: boolean;
  approverOwnerName?: string; createdAt?: number; reviewDiffs?: ReviewDiffItem[]; attachments?: ChatAttachment[];
  onPreviewDiff?: (rev: ReviewDiffItem) => void; onResolveReview?: (id: string, decision: "accepted" | "reverted") => void; onOpenAttachment?: (att: ChatAttachment) => void;
}

export function isUnifiedWorkflowCard(card: LiveTaskCardPayload): boolean {
  return (
    card.phase === "proposed" ||
    card.mode === "parallel" ||
    card.mode === "blind" ||
    card.mode === "self_claim" ||
    (card.steps?.length ?? 0) > 1 ||
    Boolean(card.reviewGate && card.reviewGate.mode !== "none") ||
    Boolean(card.approvalGate?.required || card.approvalGate?.status === "waiting") ||
    Boolean(card.specEnabled) ||
    Boolean(card.proposedWorkflow)
  );
}

export type LiveDeliveryItem = PureDeliveryItem & { readonly attachment: ChatAttachment };
export type WorkflowStripData = Pick<PureWorkflowStripProps, "run" | "steps" | "hot">;
type BotNameOf = (botId: string) => string | null;
type ApiResult = Promise<{ ok: boolean; error?: string }>;
const PHASE_STATUS: Readonly<Record<LiveTaskCardPayload["phase"], WorkflowStripStatus>> = { proposed: "proposed", awaiting_approval: "waiting_approval", dispatching: "queued", running: "running", summarizing: "running", completed: "completed", cancelled: "cancelled" };
const ITEM_STATE: Readonly<Record<string, WorkflowStripStepState>> = { pending: "queued", blocked: "queued", idle: "queued", claimed: "running", running: "running", done: "completed", failed: "failed" };
const TERMINAL: ReadonlySet<WorkflowStripStatus> = new Set(["completed", "failed", "cancelled", "interrupted"]);
const STAGE_PREFIX = /^\[[^\]]{1,40}\]\s*/;

function clean(text: string | null | undefined, max = 120): string | null {
  const t = stripMarkdownFileLinks(text).replace(/\s+/g, " ").trim();
  return !t ? null : t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
const itemState = (s: string): WorkflowStripStepState => ITEM_STATE[s] ?? "queued";
const step = (id: string, label: string, state: WorkflowStripStepState, botName: string | null, detail: string | null): WorkflowStripStep => ({ id, label, state, botName, detail, turnId: null });
function runStatusOf(card: LiveTaskCardPayload): WorkflowStripStatus {
  const base = PHASE_STATUS[card.phase] ?? "running";
  if ((base === "queued" || base === "running") && card.approvalGate?.status === "waiting") return "waiting_approval";
  const steps = card.steps ?? [];
  return base === "completed" && steps.length > 0 && steps.every((s) => s.status === "failed") ? "failed" : base;
}
function stepsOf(card: LiveTaskCardPayload, status: WorkflowStripStatus, nameOf: BotNameOf): WorkflowStripStep[] {
  const id = card.taskLineId, proposed = card.proposedWorkflow?.steps ?? [];
  if (status === "proposed" && proposed.length > 0) return proposed.map((s, i) => step(s.id ?? `${id}:p${i}`, clean(s.title.replace(STAGE_PREFIX, "")) ?? s.title, "queued", s.targetBotName ?? (s.targetBotId ? nameOf(s.targetBotId) : null), clean(s.instruction)));
  if (card.steps?.length) return card.steps.map((s) => step(s.id, clean(s.title.replace(STAGE_PREFIX, "")) ?? s.title, itemState(s.status), s.assigneeName ?? (s.assigneeBotId ? nameOf(s.assigneeBotId) : null), clean(s.description)));
  if (card.workers?.length) return card.workers.map((w) => step(w.id, clean(w.role) ?? clean(w.task) ?? w.id, itemState(w.status), null, clean(w.summary ?? w.task)));
  if (card.claimPool?.tasks.length) return card.claimPool.tasks.map((t) => step(t.id, clean(t.title) ?? t.id, itemState(t.status), t.claimedByLabel ?? null, clean(t.summary)));
  const solo: WorkflowStripStepState = status === "proposed" ? "queued" : status === "timeout" ? "failed" : status;
  return [step(`${id}:solo`, clean(card.title) ?? "任务", solo, nameOf(card.leadBotId), clean(card.activityHeartbeat ?? card.scopeSummary))];
}

export function toWorkflowStripProps(card: LiveTaskCardPayload, nameOf: BotNameOf = () => null): WorkflowStripData {
  const status = runStatusOf(card);
  return {
    run: { id: card.taskLineId, title: clean(card.proposedWorkflow?.title ?? card.title) ?? "任务", status, startedAt: status === "proposed" ? null : (card.startedAt ?? null), endedAt: TERMINAL.has(status) ? (card.updatedAt ?? null) : null },
    steps: stepsOf(card, status, nameOf), hot: status === "queued" || status === "running",
  };
}

export function toDeliverableItems(card: LiveTaskCardPayload, attachments: readonly ChatAttachment[] | null | undefined): LiveDeliveryItem[] {
  const seen = new Set<string>(), out: LiveDeliveryItem[] = [];
  (attachments ?? []).forEach((a, i) => {
    const path = a.localPath?.trim() || a.url?.trim() || "";
    if (!path || seen.has(path)) return;
    seen.add(path);
    out.push({ id: a.id || `${card.taskLineId}:att${i}`, name: a.name ?? "", path, sizeBytes: Number.isFinite(a.sizeBytes) ? a.sizeBytes : null, attachment: a });
  });
  return out;
}

export const LiveTaskCard = memo(function LiveTaskCard({ card, onRefresh, canApprove }: LiveTaskCardProps): ReactElement {
  const bots = useAppState().snapshot?.bots;
  const strip = useMemo(() => {
    const byId = new Map((bots ?? []).map((b) => [b.id, b] as const));
    return toWorkflowStripProps(card, (id) => byId.get(id)?.name ?? null);
  }, [card, bots]);
  const lead = useMemo(() => bots?.find((b) => b.id === card.leadBotId), [bots, card.leadBotId]);
  const accentStyle = useMemo<CSSProperties | undefined>(() => (lead ? ({ "--tp-bot-accent": botInk({ id: lead.id, name: lead.name, avatarColor: lead.avatarColor, avatarShape: lead.avatarShape }) } as CSSProperties) : undefined), [lead]);
  const { taskLineId } = card, { status } = strip.run;
  const settle = useCallback(async (p: ApiResult) => {
    const res = await p;
    if (!res.ok) throw new Error(res.error ?? "操作失败");
    await onRefresh();
  }, [onRefresh]);
  const isDeliveryGateWaiting = card.approvalGate?.status === "waiting";
  const onApprove = useMemo(() => {
    if (canApprove !== true) return undefined;
    if (status === "proposed") return () => settle(desktopApi.startProposedWorkflow(taskLineId));
    if (status === "waiting_approval") {
      return isDeliveryGateWaiting
        ? () => settle(desktopApi.resolveWorkflowGate(taskLineId, { decision: "approve" }))
        : () => settle(desktopApi.approveTaskCard(taskLineId));
    }
    return undefined;
  }, [canApprove, status, isDeliveryGateWaiting, taskLineId, settle]);
  const onStop = useCallback(() => settle(desktopApi.stopTaskLine(taskLineId)), [settle, taskLineId]);
  return (
    <div className="my-1 flex flex-col gap-2" style={accentStyle}>
      <PureWorkflowStrip {...strip} onApprove={onApprove} onStop={onStop} />
      {card.phase === "completed" && card.blindResult ? <BlindResultFooter blindResult={card.blindResult} taskLineId={taskLineId} onRefresh={onRefresh} /> : null}
    </div>
  );
});
