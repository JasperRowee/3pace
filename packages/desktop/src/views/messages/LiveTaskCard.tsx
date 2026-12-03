import {
  detectModelFamily,
  type AiEngineId,
  type Bot,
  type LiveTaskBlindResult,
  type LiveTaskCardPayload,
  type LiveTaskClaimItem,
  type LiveTaskWorkerSlot,
  type WorkflowExecutionMode,
} from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  GripVertical,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Trophy,
  Wrench,
  X,
} from "lucide-react";
import { memo, useEffect, useMemo, useState, type DragEvent } from "react";
import { desktopApi } from "../../lib/api.ts";
import { ModelFamilyIcon } from "./ComposerControls.tsx";
import { formatEffortLabel, formatModelLabel, type QuickModelOption } from "./modelHelpers.ts";

const MODE_LABELS: Record<WorkflowExecutionMode, string> = {
  solo: "单人推进",
  parallel: "并行派单",
  self_claim: "自领任务",
  blind: "盲选对比",
};

const EFFORT_SELECT_OPTIONS: ReadonlyArray<{
  value: NonNullable<Bot["effortLevel"]>;
  label: string;
}> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "最高" },
];

export function stripMarkdownFileLinks(text?: string | null): string {
  if (!text) return "";
  return text
    .replace(/\[([^\]]+)\]\((?:file|vscode|cursor|antigravity):\/\/[^)]+\)/gi, "$1")
    .replace(/\[([^\]]+)\]\(\/[^)\s]+\)/g, "$1")
    .trim();
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function StatusDot({
  tone,
  pulse = false,
}: {
  tone: "warning" | "active" | "done" | "danger" | "muted";
  pulse?: boolean;
}) {
  const bg =
    tone === "warning"
      ? "var(--status-warning)"
      : tone === "done"
        ? "var(--status-online)"
        : tone === "danger"
          ? "var(--status-danger)"
          : tone === "active"
            ? "var(--ink-primary)"
            : "var(--ink-muted)";
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block h-[6px] w-[6px] shrink-0 rounded-full", pulse && "animate-pulse")}
      style={{ background: bg }}
    />
  );
}

function StatusGlyph({
  status,
}: {
  status: "pending" | "running" | "claimed" | "done" | "failed" | "blocked" | "idle";
}) {
  if (status === "done") {
    return (
      <CheckCircle2
        size={12}
        strokeWidth={1.85}
        className="shrink-0"
        style={{ color: "var(--status-online)" }}
      />
    );
  }
  if (status === "running" || status === "claimed") {
    return (
      <Loader2
        size={12}
        strokeWidth={1.9}
        className="shrink-0 animate-spin"
        style={{ color: "var(--ink-primary)" }}
      />
    );
  }
  if (status === "failed") {
    return (
      <AlertCircle
        size={12}
        strokeWidth={1.85}
        className="shrink-0"
        style={{ color: "var(--status-danger)" }}
      />
    );
  }
  if (status === "blocked") {
    return (
      <AlertCircle
        size={12}
        strokeWidth={1.85}
        className="shrink-0"
        style={{ color: "var(--status-warning)" }}
      />
    );
  }
  return (
    <Circle
      size={10.5}
      strokeWidth={1.65}
      className="shrink-0"
      style={{ color: "var(--ink-muted)" }}
    />
  );
}

function resolveDefaultModelChoice(modelOptions: QuickModelOption[]): {
  engine: AiEngineId;
  model: string;
} {
  const available = modelOptions.find((o) => o.available) ?? modelOptions[0];
  if (available) {
    return { engine: available.engine, model: available.model };
  }
  return { engine: "codex", model: "gpt-5.3-codex" };
}

function computeProgressRatio(card: LiveTaskCardPayload): {
  done: number;
  total: number;
  pct: number;
  label: string;
} {
  if (card.phase === "completed") {
    if (card.mode === "solo") {
      const total = card.steps?.length ?? 0;
      return { done: total, total, pct: 100, label: total > 0 ? `${total}/${total}` : "已完成" };
    }
    if (card.mode === "self_claim") {
      const total = card.claimPool?.tasks.length ?? 0;
      return { done: total, total, pct: 100, label: total > 0 ? `${total}/${total}` : "已完成" };
    }
    const total = card.workers?.length ?? 0;
    return { done: total, total, pct: 100, label: total > 0 ? `${total}/${total}` : "已完成" };
  }

  if (card.mode === "solo") {
    const steps = card.steps ?? [];
    const done = steps.filter((s) => s.status === "done").length;
    const running = steps.filter((s) => s.status === "running").length;
    const pct =
      steps.length > 0 ? Math.min(96, Math.round(((done + running * 0.35) / steps.length) * 100)) : 12;
    return {
      done,
      total: steps.length,
      pct: Math.max(8, pct),
      label: steps.length > 0 ? `${done}/${steps.length}` : "执行中",
    };
  }

  if (card.mode === "self_claim") {
    const tasks = card.claimPool?.tasks ?? [];
    const done = tasks.filter((t) => t.status === "done" || t.status === "failed").length;
    const claimed = tasks.filter((t) => t.status === "claimed").length;
    const pct =
      tasks.length > 0 ? Math.min(96, Math.round(((done + claimed * 0.35) / tasks.length) * 100)) : 12;
    return {
      done,
      total: tasks.length,
      pct: Math.max(8, pct),
      label: tasks.length > 0 ? `${done}/${tasks.length}` : "准备中",
    };
  }

  const workers = card.workers ?? [];
  const done = workers.filter((w) => w.status === "done" || w.status === "failed").length;
  const running = workers.filter((w) => w.status === "running").length;
  const pct =
    workers.length > 0
      ? Math.min(96, Math.round(((done + running * 0.35) / workers.length) * 100))
      : 12;
  return {
    done,
    total: workers.length,
    pct: Math.max(8, pct),
    label: workers.length > 0 ? `${done}/${workers.length}` : "派单中",
  };
}

/* -------------------------------------------------------------------------- */
/* BlindResultFooter                                                          */
/* -------------------------------------------------------------------------- */

export interface BlindResultFooterProps {
  blindResult: LiveTaskBlindResult;
  taskLineId?: string | null;
  onRefresh?: () => Promise<void>;
}

export const BlindResultFooter = memo(function BlindResultFooter({
  blindResult,
  taskLineId,
  onRefresh,
}: BlindResultFooterProps) {
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [adoptedId, setAdoptedId] = useState<string | null>(null);
  const [expandedWorkerId, setExpandedWorkerId] = useState<string | null>(null);

  const rankings = useMemo(() => blindResult.rankings ?? [], [blindResult.rankings]);

  const handleAdopt = async (workerId: string) => {
    if (!taskLineId || adoptingId) return;
    setAdoptingId(workerId);
    try {
      const res = await desktopApi.adoptBlindResult(taskLineId, workerId);
      if (res.ok) {
        setAdoptedId(workerId);
        if (onRefresh) await onRefresh();
      }
    } finally {
      setAdoptingId(null);
    }
  };

  const handleOpenLab = () => {
    window.dispatchEvent(
      new CustomEvent("3pace:open-model-lab-run", {
        detail: { runId: blindResult.labRunId ?? null },
      }),
    );
  };

  return (
    <div
      className="flex w-full max-w-[560px] flex-col overflow-hidden rounded-[13px]"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between gap-2 px-3.5 py-2.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Trophy size={13} strokeWidth={1.75} className="shrink-0 text-[var(--ink-secondary)]" />
          <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
            盲选对比
          </span>
          {rankings.length > 0 ? (
            <span className="tp-tabular shrink-0 text-[11.5px] text-[var(--ink-muted)]">
              · {rankings.length} 个模型
            </span>
          ) : null}
        </div>

        <button
          type="button"
          onClick={handleOpenLab}
          className="tp-press inline-flex h-[24px] shrink-0 items-center gap-1 rounded-md border-0 bg-transparent px-2 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer transition-colors"
        >
          <ExternalLink size={11} />
          <span>进入模型实验室预览</span>
        </button>
      </div>

      {blindResult.summary ? (
        <div
          className="px-3.5 py-2 text-[12px] leading-[1.55] text-[var(--ink-secondary)]"
          style={{ borderBottom: rankings.length > 0 ? "0.5px solid var(--edge-hairline)" : undefined }}
        >
          {stripMarkdownFileLinks(blindResult.summary)}
        </div>
      ) : null}

      {rankings.length > 0 ? (
        <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
          {rankings.map((item, idx) => {
            const isWinner =
              (blindResult.winnerWorkerId && blindResult.winnerWorkerId === item.workerId) ||
              (!blindResult.winnerWorkerId && idx === 0);
            const isAdopted = adoptedId === item.workerId;
            const isAdopting = adoptingId === item.workerId;
            const isExpanded = expandedWorkerId === item.workerId;
            const cleanOutput = stripMarkdownFileLinks(item.output);
            const family = detectModelFamily(item.model, null);

            return (
              <div
                key={item.workerId}
                className="flex flex-col gap-1.5 px-3.5 py-2.5 transition-colors hover:bg-[var(--bg-hover)]/40"
                style={{ borderColor: "var(--edge-hairline)" }}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedWorkerId((prev) => (prev === item.workerId ? null : item.workerId))
                    }
                    className="flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left cursor-pointer"
                  >
                    <span className="tp-tabular w-4 shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
                      #{idx + 1}
                    </span>
                    <ModelFamilyIcon family={family} size={12} />
                    <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                      {formatModelLabel(item.model)}
                    </span>
                    {item.effortLevel ? (
                      <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                        {formatEffortLabel(item.effortLevel)}
                      </span>
                    ) : null}
                    {isWinner ? (
                      <span className="shrink-0 text-[10.5px] font-medium text-[var(--ink-primary)]">
                        · 推荐
                      </span>
                    ) : null}
                  </button>

                  <div className="flex shrink-0 items-center gap-2.5">
                    {typeof item.score === "number" ? (
                      <span className="tp-tabular text-[11.5px] font-medium text-[var(--ink-primary)]">
                        {item.score.toFixed(1)}
                      </span>
                    ) : null}
                    {typeof item.durationMs === "number" && item.durationMs > 0 ? (
                      <span className="tp-tabular text-[11px] text-[var(--ink-muted)]">
                        {(item.durationMs / 1000).toFixed(1)}s
                      </span>
                    ) : null}
                    {taskLineId ? (
                      <button
                        type="button"
                        disabled={Boolean(adoptingId) || isAdopted}
                        onClick={() => void handleAdopt(item.workerId)}
                        className={cn(
                          "tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] transition-colors cursor-pointer",
                          isAdopted && "opacity-80 cursor-default",
                        )}
                        style={
                          isAdopted
                            ? {
                                background: "transparent",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--status-online)",
                              }
                            : isWinner
                              ? {
                                  background: "var(--ink-primary)",
                                  border: "none",
                                  color: "var(--bg-canvas)",
                                  fontWeight: 500,
                                }
                              : {
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-strong)",
                                  color: "var(--ink-primary)",
                                }
                        }
                      >
                        {isAdopting ? (
                          <Loader2 size={10.5} className="animate-spin" />
                        ) : isAdopted ? (
                          <Check size={10.5} />
                        ) : null}
                        <span>{isAdopted ? "已采用" : "一键采用"}</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {item.comment ? (
                  <div className="pl-6 text-[11.5px] leading-[1.5] text-[var(--ink-tertiary)]">
                    {stripMarkdownFileLinks(item.comment)}
                  </div>
                ) : null}

                {isExpanded && cleanOutput ? (
                  <div
                    className="mt-1 ml-6 max-h-[200px] overflow-y-auto rounded-[8px] px-2.5 py-2 text-[11.5px] leading-[1.55] whitespace-pre-wrap text-[var(--ink-secondary)]"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {cleanOutput}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
});

/* -------------------------------------------------------------------------- */
/* LiveTaskCard                                                               */
/* -------------------------------------------------------------------------- */

export interface LiveTaskCardProps {
  card: LiveTaskCardPayload;
  modelOptions: QuickModelOption[];
  onRefresh: () => Promise<void>;
}

type SoloStepDraft = NonNullable<LiveTaskCardPayload["steps"]>[number];
type ClaimWorkerDraft = NonNullable<LiveTaskCardPayload["claimPool"]>["workers"][number];

export const LiveTaskCard = memo(function LiveTaskCard({
  card,
  modelOptions,
  onRefresh,
}: LiveTaskCardProps) {
  const isApproval = card.phase === "awaiting_approval";
  const isActiveExecution = card.phase !== "completed" && card.phase !== "awaiting_approval";

  // ALL hooks declared unconditionally at top
  const [expanded, setExpanded] = useState<boolean>(isApproval || card.phase === "running");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [expandedOutputIds, setExpandedOutputIds] = useState<Record<string, boolean>>({});
  const [expandedToolStepIds, setExpandedToolStepIds] = useState<Record<string, boolean>>({});

  // Approval editor states
  const [draftTitle, setDraftTitle] = useState<string>(card.title);
  const [draftSteps, setDraftSteps] = useState<SoloStepDraft[]>(() => card.steps ?? []);
  const [draftWorkers, setDraftWorkers] = useState<LiveTaskWorkerSlot[]>(() => card.workers ?? []);
  const [draftClaimTasks, setDraftClaimTasks] = useState<LiveTaskClaimItem[]>(
    () => card.claimPool?.tasks ?? [],
  );
  const [draftClaimWorkers, setDraftClaimWorkers] = useState<ClaimWorkerDraft[]>(
    () => card.claimPool?.workers ?? [],
  );
  const [sharedBlindPrompt, setSharedBlindPrompt] = useState<string>(
    () => card.workers?.[0]?.task ?? "",
  );
  const [expandedEditorKey, setExpandedEditorKey] = useState<string | null>(null);
  const [rewritingKey, setRewritingKey] = useState<string | null>(null);
  const [dragWorkerId, setDragWorkerId] = useState<string | null>(null);
  const [dragOverWorkerId, setDragOverWorkerId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<"approve" | "cancel" | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);

  // Live 1s elapsed timer during active execution
  useEffect(() => {
    if (!isActiveExecution) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isActiveExecution]);

  // Expand cleanly on awaiting_approval; auto-collapse only if user didn't open it on completed
  useEffect(() => {
    if (card.phase === "awaiting_approval") {
      setExpanded(true);
    }
  }, [card.phase]);

  // Sync draft state when card identity/version updates in approval mode
  useEffect(() => {
    if (card.phase !== "awaiting_approval") return;
    setDraftTitle(card.title);
    setDraftSteps(card.steps ?? []);
    setDraftWorkers(card.workers ?? []);
    setDraftClaimTasks(card.claimPool?.tasks ?? []);
    setDraftClaimWorkers(card.claimPool?.workers ?? []);
    if (card.mode === "blind" && card.workers?.[0]?.task) {
      setSharedBlindPrompt(card.workers[0].task);
    }
  }, [card.taskLineId, card.updatedAt, card.phase]);

  const progress = useMemo(() => computeProgressRatio(card), [card]);

  const totalToolCalls = useMemo(() => {
    if (typeof card.toolCallCount === "number" && card.toolCallCount > 0) {
      return card.toolCallCount;
    }
    let count = 0;
    for (const st of card.steps ?? []) count += st.toolCalls?.length ?? 0;
    for (const w of card.workers ?? []) count += w.toolCalls?.length ?? 0;
    return count;
  }, [card.toolCallCount, card.steps, card.workers]);

  const elapsedMs = useMemo(() => {
    const end = card.phase === "completed" ? (card.updatedAt || nowMs) : nowMs;
    return Math.max(0, end - (card.startedAt || end));
  }, [card.phase, card.startedAt, card.updatedAt, nowMs]);

  const groupedClaimTasks = useMemo(() => {
    const tasks = card.claimPool?.tasks ?? [];
    return {
      done: tasks.filter((t) => t.status === "done" || t.status === "failed"),
      claimed: tasks.filter((t) => t.status === "claimed"),
      pending: tasks.filter((t) => t.status === "pending"),
    };
  }, [card.claimPool?.tasks]);

  const selectableModels = useMemo(() => {
    const seen = new Set<string>();
    const out: QuickModelOption[] = [];
    for (const opt of modelOptions) {
      const k = `${opt.engine}:${opt.model}`.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(opt);
    }
    return out;
  }, [modelOptions]);

  const handleRewritePrompt = async (
    key: string,
    draft: string,
    context: string,
    onApply: (rewritten: string) => void,
  ) => {
    const trimmed = draft.trim();
    if (!trimmed || rewritingKey) return;
    setRewritingKey(key);
    setEditorError(null);
    try {
      const res = await desktopApi.rewriteTaskCardPrompt(card.taskLineId, {
        draft: trimmed,
        context,
        botId: card.leadBotId,
      });
      if (res.ok && res.rewritten) {
        onApply(res.rewritten);
      } else {
        setEditorError(res.error ?? "提示词重写失败");
      }
    } finally {
      setRewritingKey(null);
    }
  };

  const handleApprove = async () => {
    if (submitting) return;
    setSubmitting("approve");
    setEditorError(null);
    try {
      const patch: Partial<LiveTaskCardPayload> = {
        title: draftTitle.trim() || card.title,
      };
      if (card.mode === "solo") {
        patch.steps = draftSteps;
      } else if (card.mode === "parallel" || card.mode === "blind") {
        patch.workers = draftWorkers;
      } else if (card.mode === "self_claim") {
        patch.claimPool = {
          tasks: draftClaimTasks,
          workers: draftClaimWorkers,
        };
      }
      const patchRes = await desktopApi.patchTaskCard(card.taskLineId, patch);
      if (!patchRes.ok) {
        setEditorError(patchRes.error ?? "保存修改失败");
        return;
      }
      const appRes = await desktopApi.approveTaskCard(card.taskLineId);
      if (!appRes.ok) {
        setEditorError(appRes.error ?? "启动执行失败");
        return;
      }
      await onRefresh();
    } finally {
      setSubmitting(null);
    }
  };

  const handleCancel = async () => {
    if (submitting) return;
    setSubmitting("cancel");
    setEditorError(null);
    try {
      const res = await desktopApi.cancelTaskCard(card.taskLineId);
      if (!res.ok) {
        setEditorError(res.error ?? "取消任务失败");
        return;
      }
      await onRefresh();
    } finally {
      setSubmitting(null);
    }
  };

  const handleWorkerDrop = (e: DragEvent<HTMLDivElement>, targetId: string) => {
    e.preventDefault();
    const sourceId = dragWorkerId || e.dataTransfer.getData("text/plain");
    setDragWorkerId(null);
    setDragOverWorkerId(null);
    if (!sourceId || sourceId === targetId) return;
    setDraftWorkers((prev) => {
      const srcIdx = prev.findIndex((w) => w.id === sourceId);
      const dstIdx = prev.findIndex((w) => w.id === targetId);
      if (srcIdx < 0 || dstIdx < 0) return prev;
      const src = prev[srcIdx]!;
      const dst = prev[dstIdx]!;
      return prev.map((w, idx) => {
        if (idx === srcIdx) return { ...w, task: dst.task };
        if (idx === dstIdx) return { ...w, task: src.task };
        return w;
      });
    });
  };

  const renderModelSelect = (
    engine: AiEngineId,
    model: string,
    onChange: (nextEngine: AiEngineId, nextModel: string) => void,
  ) => {
    const currentKey = `${engine}:${model}`;
    const hasCurrent = selectableModels.some(
      (o) => `${o.engine}:${o.model}`.toLowerCase() === currentKey.toLowerCase(),
    );
    return (
      <select
        value={currentKey}
        onChange={(e) => {
          const val = e.target.value;
          const idx = val.indexOf(":");
          if (idx > 0) {
            onChange(val.slice(0, idx) as AiEngineId, val.slice(idx + 1));
          }
        }}
        className="h-[24px] max-w-[144px] rounded-[6px] px-1.5 text-[11px] text-[var(--ink-secondary)] outline-none cursor-pointer transition-colors hover:text-[var(--ink-primary)]"
        style={{
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {!hasCurrent ? (
          <option value={currentKey}>{formatModelLabel(model)}</option>
        ) : null}
        {selectableModels.map((opt) => (
          <option key={opt.key} value={`${opt.engine}:${opt.model}`}>
            {opt.label}
          </option>
        ))}
      </select>
    );
  };

  const renderEffortSelect = (
    effort: Bot["effortLevel"] | undefined,
    onChange: (next: NonNullable<Bot["effortLevel"]>) => void,
  ) => (
    <select
      value={effort ?? "medium"}
      onChange={(e) => onChange(e.target.value as NonNullable<Bot["effortLevel"]>)}
      aria-label="思考强度"
      className="h-[24px] rounded-[6px] px-1.5 text-[11px] text-[var(--ink-tertiary)] outline-none cursor-pointer transition-colors hover:text-[var(--ink-primary)]"
      style={{
        background: "var(--bg-subtle)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {EFFORT_SELECT_OPTIONS.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );

  const modeLabel = MODE_LABELS[card.mode] ?? "执行方案";
  const stageLabel =
    card.phase === "awaiting_approval"
      ? "待你审批"
      : card.phase === "completed"
        ? card.mode === "blind" && card.blindResult
          ? "盲选对比"
          : "已完成"
        : card.phase === "summarizing"
          ? "汇总中"
          : "执行中";

  /* ======================================================================== */
  /* APPROVAL EDITOR MODE (phase === "awaiting_approval")                     */
  /* ======================================================================== */
  if (isApproval) {
    const defChoice = resolveDefaultModelChoice(selectableModels);

    return (
      <div
        className="flex w-full max-w-[560px] flex-col overflow-hidden rounded-[13px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
        }}
      >
        {/* Clean Single-Line Header */}
        <div
          className="flex items-center justify-between gap-2 px-4 py-2.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <StatusDot tone="warning" />
            <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
              {modeLabel}
            </span>
            <span className="shrink-0 text-[11.5px] text-[var(--ink-muted)]">·</span>
            <span
              className="shrink-0 text-[11.5px]"
              style={{ color: "var(--status-warning)" }}
            >
              {stageLabel}
            </span>
            {card.specEnabled ? (
              <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">· 规格</span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              aria-label={expanded ? "收起方案" : "展开方案"}
              onClick={() => setExpanded((v) => !v)}
              className="tp-icon-btn"
              style={{ width: 24, height: 24 }}
            >
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            <button
              type="button"
              aria-label="取消任务"
              title="取消任务"
              disabled={Boolean(submitting)}
              onClick={() => void handleCancel()}
              className="tp-icon-btn"
              style={{ width: 24, height: 24 }}
            >
              <X size={13} />
            </button>
          </div>
        </div>

        {/* Crisp Body */}
        {expanded ? (
          <div className="flex flex-col">
            {/* Editable Task Title */}
            <div
              className="px-4 py-2.5"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <input
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="任务标题"
                className="w-full border-0 bg-transparent text-[13.5px] font-medium text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
              />
            </div>

            {/* SOLO EDITOR */}
            {card.mode === "solo" ? (
              <div className="flex flex-col">
                <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5">
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    执行步骤 ({draftSteps.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftSteps((prev) => [
                        ...prev,
                        {
                          id: `step-${Date.now()}-${prev.length + 1}`,
                          title: `步骤 ${prev.length + 1}`,
                          prompt: "",
                          status: "pending",
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>添加步骤</span>
                  </button>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftSteps.map((st, idx) => {
                    const key = `solo:${st.id}`;
                    const isOpen = expandedEditorKey === key;
                    return (
                      <div
                        key={st.id}
                        className="group/row flex flex-col gap-2 px-4 py-2 transition-colors hover:bg-[var(--bg-hover)]/45"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="flex items-center gap-2">
                          <span className="tp-tabular w-4 shrink-0 text-[11px] text-[var(--ink-muted)]">
                            {idx + 1}
                          </span>
                          <input
                            value={st.title}
                            onChange={(e) =>
                              setDraftSteps((prev) =>
                                prev.map((item) =>
                                  item.id === st.id ? { ...item, title: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder="步骤标题"
                            className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                            className="shrink-0 border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            {isOpen ? "收起" : "提示词"}
                          </button>
                          <button
                            type="button"
                            aria-label="删除步骤"
                            onClick={() =>
                              setDraftSteps((prev) => prev.filter((item) => item.id !== st.id))
                            }
                            className="shrink-0 border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        {isOpen ? (
                          <div className="flex flex-col gap-1.5 pl-6">
                            <textarea
                              rows={3}
                              value={st.prompt ?? ""}
                              onChange={(e) =>
                                setDraftSteps((prev) =>
                                  prev.map((item) =>
                                    item.id === st.id ? { ...item, prompt: e.target.value } : item,
                                  ),
                                )
                              }
                              placeholder="输入该步骤的具体执行提示词…"
                              className="w-full resize-y rounded-[8px] p-2 text-[12px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            />
                            <div className="flex justify-end">
                              <button
                                type="button"
                                disabled={!(st.prompt || st.title).trim() || Boolean(rewritingKey)}
                                onClick={() =>
                                  void handleRewritePrompt(
                                    key,
                                    st.prompt?.trim() || st.title,
                                    `主任务：${draftTitle}\n步骤：${st.title}`,
                                    (rewritten) =>
                                      setDraftSteps((prev) =>
                                        prev.map((item) =>
                                          item.id === st.id ? { ...item, prompt: rewritten } : item,
                                        ),
                                      ),
                                  )
                                }
                                className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                                style={{
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {rewritingKey === key ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Sparkles size={11} />
                                )}
                                <span>AI 重写提示词</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* PARALLEL EDITOR */}
            {card.mode === "parallel" ? (
              <div className="flex flex-col">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-2.5 pb-1.5">
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    并行执行分配 ({draftWorkers.length}) · 拖拽左侧手柄可交换任务
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setDraftWorkers((prev) => [
                          ...prev,
                          {
                            id: `w-${Date.now()}-${prev.length + 1}`,
                            role: `执行代理 ${prev.length + 1}`,
                            engine: defChoice.engine,
                            model: defChoice.model,
                            effortLevel: "medium",
                            task: "",
                            status: "pending",
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Plus size={11} />
                      <span>添加模型</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const newId = `w-${Date.now()}-${draftWorkers.length + 1}`;
                        setDraftWorkers((prev) => [
                          ...prev,
                          {
                            id: newId,
                            role: `子任务 ${prev.length + 1}`,
                            engine: defChoice.engine,
                            model: defChoice.model,
                            effortLevel: "medium",
                            task: "请补充该子任务的具体目标与交付物",
                            status: "pending",
                          },
                        ]);
                        setExpandedEditorKey(`parallel:${newId}`);
                      }}
                      className="inline-flex items-center gap-1 border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Plus size={11} />
                      <span>添加任务</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftWorkers.map((w) => {
                    const key = `parallel:${w.id}`;
                    const isOpen = expandedEditorKey === key;
                    const isDropTarget = dragOverWorkerId === w.id && dragWorkerId !== w.id;
                    return (
                      <div
                        key={w.id}
                        draggable
                        onDragStart={(e) => {
                          setDragWorkerId(w.id);
                          e.dataTransfer.setData("text/plain", w.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          if (dragOverWorkerId !== w.id) setDragOverWorkerId(w.id);
                        }}
                        onDragLeave={() => {
                          if (dragOverWorkerId === w.id) setDragOverWorkerId(null);
                        }}
                        onDrop={(e) => handleWorkerDrop(e, w.id)}
                        onDragEnd={() => {
                          setDragWorkerId(null);
                          setDragOverWorkerId(null);
                        }}
                        className={cn(
                          "group/row flex flex-col gap-1.5 px-4 py-2.5 transition-colors hover:bg-[var(--bg-hover)]/45",
                          isDropTarget && "bg-[var(--bg-subtle)]",
                        )}
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="cursor-grab text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                            title="拖拽以交换任务归属"
                          >
                            <GripVertical size={12} />
                          </span>
                          <input
                            value={w.role}
                            onChange={(e) =>
                              setDraftWorkers((prev) =>
                                prev.map((item) =>
                                  item.id === w.id ? { ...item, role: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder="角色名"
                            className="min-w-[80px] flex-1 border-0 bg-transparent text-[12.5px] font-medium text-[var(--ink-primary)] outline-none"
                          />
                          {renderModelSelect(w.engine, w.model, (engine, model) =>
                            setDraftWorkers((prev) =>
                              prev.map((item) =>
                                item.id === w.id ? { ...item, engine, model } : item,
                              ),
                            ),
                          )}
                          {renderEffortSelect(w.effortLevel, (effortLevel) =>
                            setDraftWorkers((prev) =>
                              prev.map((item) =>
                                item.id === w.id ? { ...item, effortLevel } : item,
                              ),
                            ),
                          )}
                          <button
                            type="button"
                            aria-label="删除任务行"
                            onClick={() =>
                              setDraftWorkers((prev) => prev.filter((item) => item.id !== w.id))
                            }
                            className="border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                          className="flex items-center justify-between gap-2 border-0 bg-transparent pl-5 text-left text-[11.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          <span className="truncate">{w.task || "点击编辑完整提示词…"}</span>
                          <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                            {isOpen ? "收起" : "编辑"}
                          </span>
                        </button>

                        {isOpen ? (
                          <div className="flex flex-col gap-1.5 pt-1 pl-5">
                            <textarea
                              rows={3}
                              value={w.task}
                              onChange={(e) =>
                                setDraftWorkers((prev) =>
                                  prev.map((item) =>
                                    item.id === w.id ? { ...item, task: e.target.value } : item,
                                  ),
                                )
                              }
                              placeholder="输入交给该代理的完整提示词…"
                              className="w-full resize-y rounded-[8px] p-2 text-[12px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            />
                            <div className="flex justify-end">
                              <button
                                type="button"
                                disabled={!w.task.trim() || Boolean(rewritingKey)}
                                onClick={() =>
                                  void handleRewritePrompt(
                                    key,
                                    w.task,
                                    `主任务：${draftTitle}\n角色：${w.role}\n模型：${w.model}`,
                                    (rewritten) =>
                                      setDraftWorkers((prev) =>
                                        prev.map((item) =>
                                          item.id === w.id ? { ...item, task: rewritten } : item,
                                        ),
                                      ),
                                  )
                                }
                                className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                                style={{
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {rewritingKey === key ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Sparkles size={11} />
                                )}
                                <span>AI 重写提示词</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* SELF_CLAIM EDITOR */}
            {card.mode === "self_claim" ? (
              <div className="flex flex-col">
                <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5">
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    任务池 ({draftClaimTasks.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const newId = `ct-${Date.now()}-${draftClaimTasks.length + 1}`;
                      setDraftClaimTasks((prev) => [
                        ...prev,
                        {
                          id: newId,
                          title: `任务 ${prev.length + 1}`,
                          prompt: "",
                          status: "pending",
                        },
                      ]);
                      setExpandedEditorKey(`claim:${newId}`);
                    }}
                    className="inline-flex items-center gap-1 border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>添加任务</span>
                  </button>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftClaimTasks.map((t, idx) => {
                    const key = `claim:${t.id}`;
                    const isOpen = expandedEditorKey === key;
                    return (
                      <div
                        key={t.id}
                        className="group/row flex flex-col gap-1.5 px-4 py-2 transition-colors hover:bg-[var(--bg-hover)]/45"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="flex items-center gap-2">
                          <span className="tp-tabular w-4 shrink-0 text-[11px] text-[var(--ink-muted)]">
                            {idx + 1}
                          </span>
                          <input
                            value={t.title}
                            onChange={(e) =>
                              setDraftClaimTasks((prev) =>
                                prev.map((item) =>
                                  item.id === t.id ? { ...item, title: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder="任务标题"
                            className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                            className="shrink-0 border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            {isOpen ? "收起" : "提示词"}
                          </button>
                          <button
                            type="button"
                            aria-label="删除任务"
                            onClick={() =>
                              setDraftClaimTasks((prev) => prev.filter((item) => item.id !== t.id))
                            }
                            className="shrink-0 border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        {isOpen ? (
                          <div className="flex flex-col gap-1.5 pl-6">
                            <textarea
                              rows={3}
                              value={t.prompt}
                              onChange={(e) =>
                                setDraftClaimTasks((prev) =>
                                  prev.map((item) =>
                                    item.id === t.id ? { ...item, prompt: e.target.value } : item,
                                  ),
                                )
                              }
                              placeholder="输入任务完整提示词…"
                              className="w-full resize-y rounded-[8px] p-2 text-[12px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            />
                            <div className="flex justify-end">
                              <button
                                type="button"
                                disabled={!(t.prompt || t.title).trim() || Boolean(rewritingKey)}
                                onClick={() =>
                                  void handleRewritePrompt(
                                    key,
                                    t.prompt.trim() || t.title,
                                    `主任务：${draftTitle}\n子任务：${t.title}`,
                                    (rewritten) =>
                                      setDraftClaimTasks((prev) =>
                                        prev.map((item) =>
                                          item.id === t.id ? { ...item, prompt: rewritten } : item,
                                        ),
                                      ),
                                  )
                                }
                                className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                                style={{
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {rewritingKey === key ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Sparkles size={11} />
                                )}
                                <span>AI 重写提示词</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                {/* Worker Pool */}
                <div
                  className="flex items-center justify-between px-4 pt-3 pb-1.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    执行模型池 ({draftClaimWorkers.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftClaimWorkers((prev) => [
                        ...prev,
                        {
                          id: `cw-${Date.now()}-${prev.length + 1}`,
                          role: `执行者 ${prev.length + 1}`,
                          engine: defChoice.engine,
                          model: defChoice.model,
                          effortLevel: "medium",
                          status: "idle",
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>添加模型</span>
                  </button>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftClaimWorkers.map((cw) => (
                    <div
                      key={cw.id}
                      className="group/row flex flex-wrap items-center gap-2 px-4 py-2 transition-colors hover:bg-[var(--bg-hover)]/45"
                      style={{ borderColor: "var(--edge-hairline)" }}
                    >
                      <input
                        value={cw.role}
                        onChange={(e) =>
                          setDraftClaimWorkers((prev) =>
                            prev.map((item) =>
                              item.id === cw.id ? { ...item, role: e.target.value } : item,
                            ),
                          )
                        }
                        placeholder="执行者名称"
                        className="min-w-[80px] flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none"
                      />
                      {renderModelSelect(cw.engine, cw.model, (engine, model) =>
                        setDraftClaimWorkers((prev) =>
                          prev.map((item) =>
                            item.id === cw.id ? { ...item, engine, model } : item,
                          ),
                        ),
                      )}
                      {renderEffortSelect(cw.effortLevel, (effortLevel) =>
                        setDraftClaimWorkers((prev) =>
                          prev.map((item) =>
                            item.id === cw.id ? { ...item, effortLevel } : item,
                          ),
                        ),
                      )}
                      <button
                        type="button"
                        aria-label="移除执行者"
                        onClick={() =>
                          setDraftClaimWorkers((prev) => prev.filter((item) => item.id !== cw.id))
                        }
                        className="border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* BLIND EDITOR */}
            {card.mode === "blind" ? (
              <div className="flex flex-col">
                <div
                  className="flex flex-col gap-2 px-4 py-3"
                  style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[var(--ink-muted)]">盲选统一题目</span>
                    <button
                      type="button"
                      disabled={!sharedBlindPrompt.trim() || Boolean(rewritingKey)}
                      onClick={() =>
                        void handleRewritePrompt(
                          "blind:shared",
                          sharedBlindPrompt,
                          `盲选主题：${draftTitle}`,
                          (rewritten) => {
                            setSharedBlindPrompt(rewritten);
                            setDraftWorkers((prev) =>
                              prev.map((item) => ({ ...item, task: rewritten })),
                            );
                          },
                        )
                      }
                      className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                      style={{
                        background: "transparent",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {rewritingKey === "blind:shared" ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <Sparkles size={11} />
                      )}
                      <span>AI 重写提示词</span>
                    </button>
                  </div>
                  <textarea
                    rows={3}
                    value={sharedBlindPrompt}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSharedBlindPrompt(next);
                      setDraftWorkers((prev) => prev.map((item) => ({ ...item, task: next })));
                    }}
                    placeholder="输入所有参赛模型共同作答的完整提示词…"
                    className="w-full resize-y rounded-[8px] p-2.5 text-[12px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                    style={{
                      background: "var(--bg-canvas)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  />
                </div>

                <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5">
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    参赛模型 ({draftWorkers.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftWorkers((prev) => [
                        ...prev,
                        {
                          id: `b-${Date.now()}-${prev.length + 1}`,
                          role: `方案 ${String.fromCharCode(65 + prev.length)}`,
                          engine: defChoice.engine,
                          model: defChoice.model,
                          effortLevel: "medium",
                          task: sharedBlindPrompt,
                          status: "pending",
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>添加模型</span>
                  </button>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftWorkers.map((w) => {
                    const key = `blind:${w.id}`;
                    const isOpen = expandedEditorKey === key;
                    return (
                      <div
                        key={w.id}
                        className="group/row flex flex-col gap-1.5 px-4 py-2 transition-colors hover:bg-[var(--bg-hover)]/45"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            value={w.role}
                            onChange={(e) =>
                              setDraftWorkers((prev) =>
                                prev.map((item) =>
                                  item.id === w.id ? { ...item, role: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder="方案名"
                            className="min-w-[72px] flex-1 border-0 bg-transparent text-[12.5px] font-medium text-[var(--ink-primary)] outline-none"
                          />
                          {renderModelSelect(w.engine, w.model, (engine, model) =>
                            setDraftWorkers((prev) =>
                              prev.map((item) =>
                                item.id === w.id ? { ...item, engine, model } : item,
                              ),
                            ),
                          )}
                          {renderEffortSelect(w.effortLevel, (effortLevel) =>
                            setDraftWorkers((prev) =>
                              prev.map((item) =>
                                item.id === w.id ? { ...item, effortLevel } : item,
                              ),
                            ),
                          )}
                          <button
                            type="button"
                            onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                            className="border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            {isOpen ? "收起" : "独立提示词"}
                          </button>
                          <button
                            type="button"
                            aria-label="移除参赛模型"
                            onClick={() =>
                              setDraftWorkers((prev) => prev.filter((item) => item.id !== w.id))
                            }
                            className="border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        {isOpen ? (
                          <div className="flex flex-col gap-1.5 pt-1">
                            <textarea
                              rows={2}
                              value={w.task}
                              onChange={(e) =>
                                setDraftWorkers((prev) =>
                                  prev.map((item) =>
                                    item.id === w.id ? { ...item, task: e.target.value } : item,
                                  ),
                                )
                              }
                              className="w-full resize-y rounded-[8px] p-2 text-[11.5px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            />
                            <div className="flex justify-end">
                              <button
                                type="button"
                                disabled={!w.task.trim() || Boolean(rewritingKey)}
                                onClick={() =>
                                  void handleRewritePrompt(
                                    key,
                                    w.task,
                                    `盲选参赛者：${w.role} (${w.model})`,
                                    (rewritten) =>
                                      setDraftWorkers((prev) =>
                                        prev.map((item) =>
                                          item.id === w.id ? { ...item, task: rewritten } : item,
                                        ),
                                      ),
                                  )
                                }
                                className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                                style={{
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {rewritingKey === key ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Sparkles size={11} />
                                )}
                                <span>AI 重写提示词</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {editorError ? (
              <div className="px-4 py-2 text-[11.5px] text-[var(--status-danger)]">
                {editorError}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Clean Footer */}
        <div
          className="flex items-center justify-end gap-2 px-4 py-2.5"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={() => void handleCancel()}
            className="tp-press inline-flex h-[28px] items-center rounded-full border-0 bg-transparent px-3 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
          >
            {submitting === "cancel" ? "取消中…" : "取消"}
          </button>
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={() => void handleApprove()}
            className="tp-press inline-flex h-[28px] items-center gap-1.5 rounded-full border-0 px-3.5 text-[12px] font-medium cursor-pointer disabled:opacity-45"
            style={{
              background: "var(--ink-primary)",
              color: "var(--bg-canvas)",
            }}
          >
            {submitting === "approve" ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Check size={12} strokeWidth={2.2} />
            )}
            <span>{submitting === "approve" ? "启动中…" : "批准执行"}</span>
          </button>
        </div>
      </div>
    );
  }

  /* ======================================================================== */
  /* EXECUTION & COMPLETED MODE                                               */
  /* ======================================================================== */
  return (
    <div className="flex w-full max-w-[560px] flex-col gap-2">
      <div
        className="flex w-full flex-col overflow-hidden rounded-[13px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {/* Clean Single-Line Header */}
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex w-full items-center justify-between gap-3 border-0 bg-transparent px-3.5 py-2.5 text-left cursor-pointer transition-colors hover:bg-[var(--bg-hover)]/45"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <StatusDot
              tone={card.phase === "completed" ? "done" : "active"}
              pulse={isActiveExecution}
            />
            <span className="min-w-0 truncate text-[13px] font-medium text-[var(--ink-primary)]">
              {card.title || modeLabel}
            </span>
            <span className="shrink-0 text-[11.5px] text-[var(--ink-muted)]">·</span>
            <span className="shrink-0 text-[11.5px] text-[var(--ink-tertiary)]">
              {stageLabel}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2.5 text-[11px] text-[var(--ink-muted)]">
            <span className="tp-tabular text-[var(--ink-secondary)]">{progress.label}</span>
            {totalToolCalls > 0 ? (
              <span className="tp-tabular inline-flex items-center gap-0.5">
                <Wrench size={10} />
                {totalToolCalls}
              </span>
            ) : null}
            <span className="tp-tabular">{formatElapsed(elapsedMs)}</span>
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </div>
        </button>

        {/* Compact 2px Hairline Progress Bar */}
        {isActiveExecution ? (
          <div
            className="h-[2px] w-full overflow-hidden"
            style={{ background: "var(--edge-hairline)" }}
          >
            <div
              className="h-full transition-[width] duration-300 ease-out"
              style={{
                width: `${progress.pct}%`,
                background: "var(--ink-primary)",
              }}
            />
          </div>
        ) : null}

        {/* Expanded Body: Clean Rows Separated by 0.5px Hairlines */}
        {expanded ? (
          <div
            className="flex flex-col"
            style={{ borderTop: isActiveExecution ? undefined : "0.5px solid var(--edge-hairline)" }}
          >
            {/* SOLO STEPS */}
            {card.mode === "solo" ? (
              <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                {(card.steps ?? []).length === 0 ? (
                  <div className="px-3.5 py-2.5 text-[12px] text-[var(--ink-muted)]">暂无步骤记录</div>
                ) : (
                  (card.steps ?? []).map((st) => {
                    const stepElapsed =
                      st.startedAt != null
                        ? Math.max(0, (st.completedAt ?? nowMs) - st.startedAt)
                        : null;
                    const tools = st.toolCalls ?? [];
                    const toolsOpen = Boolean(expandedToolStepIds[st.id]);
                    return (
                      <div
                        key={st.id}
                        className="flex flex-col gap-1.5 px-3.5 py-2"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <StatusGlyph status={st.status} />
                            <span
                              className={cn(
                                "truncate text-[12.5px]",
                                st.status === "running"
                                  ? "font-medium text-[var(--ink-primary)]"
                                  : st.status === "done"
                                    ? "text-[var(--ink-secondary)]"
                                    : "text-[var(--ink-tertiary)]",
                              )}
                            >
                              {st.title}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                            {tools.length > 0 ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedToolStepIds((prev) => ({
                                    ...prev,
                                    [st.id]: !prev[st.id],
                                  }))
                                }
                                className="inline-flex items-center gap-0.5 border-0 bg-transparent px-1 py-0.5 text-[10.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                              >
                                <Wrench size={10} />
                                <span className="tp-tabular">{tools.length}</span>
                                {toolsOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                              </button>
                            ) : null}
                            {stepElapsed !== null ? (
                              <span className="tp-tabular">{formatElapsed(stepElapsed)}</span>
                            ) : null}
                          </div>
                        </div>

                        {toolsOpen && tools.length > 0 ? (
                          <div
                            className="ml-5 flex flex-col gap-1 rounded-[8px] px-2.5 py-1.5 text-[11px]"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {tools.map((tc) => (
                              <div key={tc.id} className="flex items-center gap-1.5">
                                <StatusGlyph status={tc.status} />
                                <span className="font-mono-code font-medium text-[var(--ink-primary)]">
                                  {tc.name}
                                </span>
                                {tc.summary ? (
                                  <span className="min-w-0 flex-1 truncate text-[var(--ink-tertiary)]">
                                    {stripMarkdownFileLinks(tc.summary)}
                                  </span>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            ) : null}

            {/* PARALLEL & BLIND WORKERS */}
            {card.mode === "parallel" || card.mode === "blind" ? (
              <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                {(card.workers ?? []).map((w) => {
                  const isOpen = Boolean(expandedOutputIds[w.id]);
                  const wElapsed =
                    w.startedAt != null
                      ? Math.max(0, (w.completedAt ?? nowMs) - w.startedAt)
                      : null;
                  const cleanSummary = stripMarkdownFileLinks(w.summary);
                  const cleanOutput = stripMarkdownFileLinks(w.output);
                  const expandableText = cleanOutput || cleanSummary;
                  const hasExpandable = Boolean(expandableText);
                  const family = detectModelFamily(w.model, w.engine);

                  return (
                    <div
                      key={w.id}
                      className="flex flex-col gap-1 px-3.5 py-2 transition-colors hover:bg-[var(--bg-hover)]/40"
                      style={{ borderColor: "var(--edge-hairline)" }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (!hasExpandable) return;
                          setExpandedOutputIds((prev) => ({ ...prev, [w.id]: !prev[w.id] }));
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 border-0 bg-transparent p-0 text-left",
                          hasExpandable ? "cursor-pointer" : "cursor-default",
                        )}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <StatusGlyph status={w.status} />
                          <ModelFamilyIcon family={family} size={11.5} />
                          <span className="shrink-0 text-[12px] font-medium text-[var(--ink-primary)]">
                            {formatModelLabel(w.model)}
                          </span>
                          {w.role ? (
                            <span className="min-w-0 truncate text-[11.5px] text-[var(--ink-tertiary)]">
                              · {w.role}
                            </span>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-2 text-[11px]">
                          {wElapsed !== null ? (
                            <span className="tp-tabular text-[var(--ink-muted)]">
                              {formatElapsed(wElapsed)}
                            </span>
                          ) : null}
                          <span
                            style={{
                              color:
                                w.status === "done"
                                  ? "var(--status-online)"
                                  : w.status === "failed"
                                    ? "var(--status-danger)"
                                    : "var(--ink-tertiary)",
                            }}
                          >
                            {w.status === "running"
                              ? card.mode === "blind"
                                ? "作答中"
                                : "执行中"
                              : w.status === "done"
                                ? "已完成"
                                : w.status === "failed"
                                  ? "失败"
                                  : "等待"}
                          </span>
                        </div>
                      </button>

                      {cleanSummary && !isOpen ? (
                        <div className="truncate pl-5 text-[11.5px] text-[var(--ink-tertiary)]">
                          {cleanSummary}
                        </div>
                      ) : null}

                      {isOpen && expandableText ? (
                        <div
                          className="mt-1 ml-5 max-h-[200px] overflow-y-auto rounded-[8px] px-2.5 py-2 text-[11.5px] leading-[1.55] whitespace-pre-wrap text-[var(--ink-secondary)]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {expandableText}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {/* SELF_CLAIM VIEW */}
            {card.mode === "self_claim" ? (
              <div className="flex flex-col">
                {(card.claimPool?.workers.length ?? 0) > 0 ? (
                  <div
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2 text-[11px] text-[var(--ink-tertiary)]"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    {(card.claimPool?.workers ?? []).map((cw) => {
                      const family = detectModelFamily(cw.model, cw.engine);
                      return (
                        <span key={cw.id} className="inline-flex items-center gap-1.5">
                          <StatusGlyph status={cw.status} />
                          <ModelFamilyIcon family={family} size={10.5} />
                          <span className="font-medium text-[var(--ink-primary)]">
                            {formatModelLabel(cw.model)}
                          </span>
                          <span className="text-[var(--ink-muted)]">{cw.role}</span>
                        </span>
                      );
                    })}
                  </div>
                ) : null}

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {[...groupedClaimTasks.claimed, ...groupedClaimTasks.pending, ...groupedClaimTasks.done].map(
                    (t) => {
                      const isOpen = Boolean(expandedOutputIds[t.id]);
                      const tElapsed =
                        t.startedAt != null
                          ? Math.max(0, (t.completedAt ?? nowMs) - t.startedAt)
                          : null;
                      const cleanOut = stripMarkdownFileLinks(t.output || t.summary);
                      return (
                        <div
                          key={t.id}
                          className="flex flex-col gap-1 px-3.5 py-2 transition-colors hover:bg-[var(--bg-hover)]/40"
                          style={{ borderColor: "var(--edge-hairline)" }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (!cleanOut) return;
                              setExpandedOutputIds((prev) => ({
                                ...prev,
                                [t.id]: !prev[t.id],
                              }));
                            }}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 border-0 bg-transparent p-0 text-left",
                              cleanOut ? "cursor-pointer" : "cursor-default",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <StatusGlyph status={t.status} />
                              <span className="truncate text-[12px] text-[var(--ink-primary)]">
                                {t.title}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                              {t.claimedByLabel ? <span>{t.claimedByLabel}</span> : null}
                              {tElapsed !== null ? (
                                <span className="tp-tabular">{formatElapsed(tElapsed)}</span>
                              ) : null}
                            </div>
                          </button>

                          {!isOpen && t.summary ? (
                            <div className="truncate pl-5 text-[11.5px] text-[var(--ink-tertiary)]">
                              {stripMarkdownFileLinks(t.summary)}
                            </div>
                          ) : null}

                          {isOpen && cleanOut ? (
                            <div
                              className="mt-1 ml-5 max-h-[180px] overflow-y-auto rounded-[8px] px-2.5 py-1.5 text-[11.5px] leading-[1.55] whitespace-pre-wrap text-[var(--ink-secondary)]"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              {cleanOut}
                            </div>
                          ) : null}
                        </div>
                      );
                    },
                  )}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {card.phase === "completed" && card.blindResult ? (
        <BlindResultFooter
          blindResult={card.blindResult}
          taskLineId={card.taskLineId}
          onRefresh={onRefresh}
        />
      ) : null}
    </div>
  );
});
