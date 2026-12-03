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
} from "lucide-react";
import { useEffect, useMemo, useState, type DragEvent } from "react";
import { desktopApi } from "../../lib/api.ts";
import { ModelFamilyIcon } from "./ComposerControls.tsx";
import { formatEffortLabel, formatModelLabel, type QuickModelOption } from "./modelHelpers.ts";

const MODE_LABELS: Record<WorkflowExecutionMode, string> = {
  solo: "自己做",
  parallel: "并行派单",
  self_claim: "自领任务",
  blind: "盲选",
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

function StatusGlyph({
  status,
}: {
  status: "pending" | "running" | "claimed" | "done" | "failed" | "blocked" | "idle";
}) {
  if (status === "done") {
    return (
      <CheckCircle2
        size={12}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-online)" }}
      />
    );
  }
  if (status === "running" || status === "claimed") {
    return (
      <Loader2
        size={12}
        strokeWidth={2}
        className="shrink-0 animate-spin"
        style={{ color: "var(--ink-primary)" }}
      />
    );
  }
  if (status === "failed") {
    return (
      <AlertCircle
        size={12}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-danger)" }}
      />
    );
  }
  if (status === "blocked") {
    return (
      <AlertCircle
        size={12}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-warning)" }}
      />
    );
  }
  return (
    <Circle
      size={11}
      strokeWidth={1.7}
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

/* -------------------------------------------------------------------------- */
/* BlindResultFooter                                                          */
/* -------------------------------------------------------------------------- */

export interface BlindResultFooterProps {
  blindResult: LiveTaskBlindResult;
  taskLineId?: string | null;
  onRefresh?: () => Promise<void>;
}

export function BlindResultFooter({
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
      className="flex w-full max-w-[560px] flex-col gap-2.5 rounded-[14px] p-3"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-strong)",
        boxShadow: "var(--shadow-xs)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Trophy size={13} className="shrink-0 text-[var(--ink-secondary)]" />
          <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">盲选结果对比</span>
          {rankings.length > 0 ? (
            <span className="tp-tabular text-[11px] text-[var(--ink-muted)]">
              · {rankings.length} 个参赛模型
            </span>
          ) : null}
        </div>

        <button
          type="button"
          onClick={handleOpenLab}
          className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 text-[11.5px] font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer transition-colors"
          style={{
            background: "transparent",
            border: "0.5px solid var(--edge-strong)",
          }}
        >
          <ExternalLink size={11} />
          <span>进入模型实验室预览</span>
        </button>
      </div>

      {blindResult.summary ? (
        <div className="text-[12px] leading-[1.5] text-[var(--ink-secondary)]">
          {stripMarkdownFileLinks(blindResult.summary)}
        </div>
      ) : null}

      {rankings.length > 0 ? (
        <div className="flex flex-col gap-1.5">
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
                className="flex flex-col gap-1.5 rounded-[10px] px-2.5 py-2"
                style={{
                  background: isWinner
                    ? "color-mix(in srgb, var(--bg-subtle) 85%, transparent)"
                    : "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedWorkerId((prev) => (prev === item.workerId ? null : item.workerId))
                    }
                    className="flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left cursor-pointer"
                  >
                    <span className="tp-tabular shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
                      #{idx + 1}
                    </span>
                    <ModelFamilyIcon family={family} size={12} />
                    <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                      {formatModelLabel(item.model)}
                    </span>
                    {item.effortLevel ? (
                      <span
                        className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] text-[var(--ink-tertiary)]"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {formatEffortLabel(item.effortLevel)}
                      </span>
                    ) : null}
                    {item.role ? (
                      <span className="truncate text-[11px] text-[var(--ink-tertiary)]">
                        · {item.role}
                      </span>
                    ) : null}
                    {isWinner ? (
                      <span
                        className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-medium"
                        style={{
                          background: "var(--ink-primary)",
                          color: "var(--bg-canvas)",
                        }}
                      >
                        推荐
                      </span>
                    ) : null}
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    {typeof item.score === "number" ? (
                      <span className="tp-tabular text-[11.5px] font-medium text-[var(--ink-primary)]">
                        {item.score.toFixed(1)} 分
                      </span>
                    ) : null}
                    {typeof item.durationMs === "number" && item.durationMs > 0 ? (
                      <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
                        {(item.durationMs / 1000).toFixed(1)}s
                      </span>
                    ) : null}
                    {taskLineId ? (
                      <button
                        type="button"
                        disabled={Boolean(adoptingId) || isAdopted}
                        onClick={() => void handleAdopt(item.workerId)}
                        className={cn(
                          "tp-press inline-flex h-[24px] items-center gap-1 rounded-full border-0 px-2.5 text-[11px] cursor-pointer transition-colors",
                          isAdopted ? "opacity-80 cursor-default" : "",
                        )}
                        style={
                          isAdopted
                            ? {
                                background: "color-mix(in srgb, var(--status-online) 14%, transparent)",
                                color: "var(--status-online)",
                              }
                            : isWinner
                              ? {
                                  background: "var(--ink-primary)",
                                  color: "var(--bg-canvas)",
                                  fontWeight: 500,
                                }
                              : {
                                  background: "var(--bg-elevated)",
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
                  <div className="pl-5 text-[11.5px] leading-[1.45] text-[var(--ink-tertiary)]">
                    {stripMarkdownFileLinks(item.comment)}
                  </div>
                ) : null}

                {isExpanded && cleanOutput ? (
                  <div
                    className="mt-1 max-h-[200px] overflow-y-auto rounded-[8px] px-2.5 py-2 text-[11.5px] leading-[1.55] whitespace-pre-wrap text-[var(--ink-secondary)]"
                    style={{
                      background: "var(--bg-elevated)",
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
}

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

export function LiveTaskCard({ card, modelOptions, onRefresh }: LiveTaskCardProps) {
  const isApproval = card.phase === "awaiting_approval";
  const isActiveExecution = card.phase !== "completed" && card.phase !== "awaiting_approval";

  // ALL hooks declared unconditionally at top
  const [expanded, setExpanded] = useState<boolean>(isApproval);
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

  // Keep approval card expanded when entering awaiting_approval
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

  const progressSummary = useMemo(() => {
    if (card.mode === "solo") {
      const steps = card.steps ?? [];
      const done = steps.filter((s) => s.status === "done").length;
      const running = steps.filter((s) => s.status === "running").length;
      if (steps.length === 0) return card.phase === "completed" ? "已完成" : "执行中";
      if (running > 0) return `已完成 ${done}/${steps.length} · ${running} 步运行中`;
      return `已完成 ${done}/${steps.length}`;
    }
    if (card.mode === "self_claim") {
      const tasks = card.claimPool?.tasks ?? [];
      const done = tasks.filter((t) => t.status === "done" || t.status === "failed").length;
      const running = tasks.filter((t) => t.status === "claimed").length;
      if (tasks.length === 0) return card.phase === "completed" ? "已完成" : "准备中";
      if (running > 0) return `已完成 ${done}/${tasks.length} · ${running} 个运行中`;
      return `已完成 ${done}/${tasks.length}`;
    }
    const workers = card.workers ?? [];
    const done = workers.filter((w) => w.status === "done" || w.status === "failed").length;
    const running = workers.filter((w) => w.status === "running").length;
    if (workers.length === 0) return card.phase === "completed" ? "已完成" : "派单中";
    if (running > 0) return `已完成 ${done}/${workers.length} · ${running} 个运行中`;
    return `已完成 ${done}/${workers.length}`;
  }, [card]);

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
        setEditorError(appRes.error ?? "确认开工失败");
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
      // Reassign source's task onto target worker (swap tasks cleanly)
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
        className="h-6 max-w-[146px] rounded-[7px] px-1.5 text-[11px] text-[var(--ink-primary)] outline-none cursor-pointer"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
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
      className="h-6 rounded-[7px] px-1.5 text-[11px] text-[var(--ink-secondary)] outline-none cursor-pointer"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-strong)",
      }}
    >
      {EFFORT_SELECT_OPTIONS.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );

  const modeLabel = MODE_LABELS[card.mode] ?? "执行中";

  /* ======================================================================== */
  /* APPROVAL EDITOR MODE (phase === "awaiting_approval")                     */
  /* ======================================================================== */
  if (isApproval) {
    const defChoice = resolveDefaultModelChoice(selectableModels);

    return (
      <div
        className="flex w-full max-w-[560px] flex-col overflow-hidden rounded-[14px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-xs)",
        }}
      >
        {/* Header */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span
              className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
              style={{
                background: "color-mix(in srgb, var(--status-warning) 14%, transparent)",
                color: "var(--status-warning)",
              }}
            >
              待确认开工
            </span>
            <span
              className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {modeLabel}
            </span>
            {card.specEnabled ? (
              <span
                className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] text-[var(--ink-tertiary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                规格
              </span>
            ) : null}
          </div>
        </div>

        {/* Body */}
        <div className="flex flex-col gap-3 p-3.5">
          {/* Editable Task Title */}
          <input
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder="任务标题"
            className="w-full rounded-[8px] px-2.5 py-1.5 text-[13px] font-medium text-[var(--ink-primary)] outline-none"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          />

          {/* SOLO EDITOR */}
          {card.mode === "solo" ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--ink-muted)]">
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
                  className="tp-press inline-flex items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <Plus size={11.5} />
                  <span>添加步骤</span>
                </button>
              </div>

              {draftSteps.map((st, idx) => {
                const key = `solo:${st.id}`;
                const isOpen = expandedEditorKey === key;
                return (
                  <div
                    key={st.id}
                    className="flex flex-col gap-1.5 rounded-[10px] p-2"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="tp-tabular w-4 shrink-0 text-center text-[11px] text-[var(--ink-muted)]">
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
                        className="border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        {isOpen ? "收起提示词" : "编辑提示词"}
                      </button>
                      <button
                        type="button"
                        aria-label="删除步骤"
                        onClick={() =>
                          setDraftSteps((prev) => prev.filter((item) => item.id !== st.id))
                        }
                        className="border-0 bg-transparent p-1 text-[var(--ink-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>

                    {isOpen ? (
                      <div className="flex flex-col gap-1.5 pt-1">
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
                          className="w-full resize-y rounded-[8px] p-2 text-[12px] leading-[1.5] text-[var(--ink-primary)] outline-none"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-strong)",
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
                            className="tp-press inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-strong)",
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
          ) : null}

          {/* PARALLEL EDITOR */}
          {card.mode === "parallel" ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--ink-muted)]">
                  拖拽左侧手柄可将任务调配到其他模型行
                </span>
                <div className="flex items-center gap-1">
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
                    className="tp-press inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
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
                    className="tp-press inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <Plus size={11} />
                    <span>添加任务</span>
                  </button>
                </div>
              </div>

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
                      "flex flex-col gap-1.5 rounded-[10px] p-2 transition-colors",
                      isDropTarget && "ring-1 ring-[var(--ink-primary)]",
                    )}
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="cursor-grab text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                        title="拖拽以交换任务归属"
                      >
                        <GripVertical size={12.5} />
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
                        className="min-w-[84px] flex-1 border-0 bg-transparent text-[12px] font-medium text-[var(--ink-primary)] outline-none"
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
                        className="border-0 bg-transparent p-1 text-[var(--ink-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                      className="flex items-center justify-between gap-2 border-0 bg-transparent pl-4 text-left text-[11.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <span className="truncate">{w.task || "点击编辑完整提示词…"}</span>
                      <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                        {isOpen ? "收起" : "编辑提示词"}
                      </span>
                    </button>

                    {isOpen ? (
                      <div className="flex flex-col gap-1.5 pt-1 pl-4">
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
                          className="w-full resize-y rounded-[8px] p-2 text-[12px] leading-[1.5] text-[var(--ink-primary)] outline-none"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-strong)",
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
                            className="tp-press inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-strong)",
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
          ) : null}

          {/* SELF_CLAIM EDITOR */}
          {card.mode === "self_claim" ? (
            <div className="flex flex-col gap-3">
              {/* Task Pool */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--ink-muted)]">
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
                    className="tp-press inline-flex items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>添加任务</span>
                  </button>
                </div>

                {draftClaimTasks.map((t, idx) => {
                  const key = `claim:${t.id}`;
                  const isOpen = expandedEditorKey === key;
                  return (
                    <div
                      key={t.id}
                      className="flex flex-col gap-1.5 rounded-[10px] p-2"
                      style={{
                        background: "var(--bg-card)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="tp-tabular w-4 shrink-0 text-center text-[11px] text-[var(--ink-muted)]">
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
                          className="min-w-0 flex-1 border-0 bg-transparent text-[12px] text-[var(--ink-primary)] outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                          className="border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          {isOpen ? "收起" : "编辑提示词"}
                        </button>
                        <button
                          type="button"
                          aria-label="删除任务"
                          onClick={() =>
                            setDraftClaimTasks((prev) => prev.filter((item) => item.id !== t.id))
                          }
                          className="border-0 bg-transparent p-1 text-[var(--ink-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>

                      {isOpen ? (
                        <div className="flex flex-col gap-1.5 pt-1">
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
                            className="w-full resize-y rounded-[8px] p-2 text-[12px] leading-[1.5] text-[var(--ink-primary)] outline-none"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-strong)",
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
                              className="tp-press inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
                              style={{
                                background: "var(--bg-elevated)",
                                border: "0.5px solid var(--edge-strong)",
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
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                    临时工池 ({draftClaimWorkers.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftClaimWorkers((prev) => [
                        ...prev,
                        {
                          id: `cw-${Date.now()}-${prev.length + 1}`,
                          role: `临时工 ${prev.length + 1}`,
                          engine: defChoice.engine,
                          model: defChoice.model,
                          effortLevel: "medium",
                          status: "idle",
                        },
                      ])
                    }
                    className="tp-press inline-flex items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>添加临时工</span>
                  </button>
                </div>

                {draftClaimWorkers.map((cw) => (
                  <div
                    key={cw.id}
                    className="flex flex-wrap items-center gap-1.5 rounded-[10px] px-2.5 py-1.5"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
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
                      placeholder="临时工名称"
                      className="min-w-[80px] flex-1 border-0 bg-transparent text-[12px] text-[var(--ink-primary)] outline-none"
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
                      aria-label="移除临时工"
                      onClick={() =>
                        setDraftClaimWorkers((prev) => prev.filter((item) => item.id !== cw.id))
                      }
                      className="border-0 bg-transparent p-1 text-[var(--ink-muted)] hover:text-[var(--status-danger)] cursor-pointer"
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
            <div className="flex flex-col gap-2.5">
              {/* Shared Prompt */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--ink-muted)]">盲选统一题目</span>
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
                    className="tp-press inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-strong)",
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
                  className="w-full resize-y rounded-[9px] p-2.5 text-[12px] leading-[1.5] text-[var(--ink-primary)] outline-none"
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                />
              </div>

              {/* Contenders */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--ink-muted)]">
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
                    className="tp-press inline-flex items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>添加参赛模型</span>
                  </button>
                </div>

                {draftWorkers.map((w) => {
                  const key = `blind:${w.id}`;
                  const isOpen = expandedEditorKey === key;
                  return (
                    <div
                      key={w.id}
                      className="flex flex-col gap-1.5 rounded-[10px] p-2"
                      style={{
                        background: "var(--bg-card)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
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
                          className="min-w-[72px] flex-1 border-0 bg-transparent text-[12px] font-medium text-[var(--ink-primary)] outline-none"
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
                          className="border-0 bg-transparent px-1 py-0.5 text-[10.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          {isOpen ? "收起" : "独立提示词"}
                        </button>
                        <button
                          type="button"
                          aria-label="移除参赛模型"
                          onClick={() =>
                            setDraftWorkers((prev) => prev.filter((item) => item.id !== w.id))
                          }
                          className="border-0 bg-transparent p-1 text-[var(--ink-muted)] hover:text-[var(--status-danger)] cursor-pointer"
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
                            className="w-full resize-y rounded-[8px] p-2 text-[11.5px] leading-[1.5] text-[var(--ink-primary)] outline-none"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-strong)",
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
                              className="tp-press inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                              style={{
                                background: "var(--bg-elevated)",
                                border: "0.5px solid var(--edge-strong)",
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
            <div className="text-[11.5px] text-[var(--status-danger)]">{editorError}</div>
          ) : null}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-end gap-2 px-3.5 py-2.5"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={() => void handleCancel()}
            className="tp-press inline-flex h-7 items-center rounded-full px-3 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
            style={{
              background: "transparent",
              border: "0.5px solid var(--edge-strong)",
            }}
          >
            {submitting === "cancel" ? "取消中…" : "取消"}
          </button>
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={() => void handleApprove()}
            className="tp-press inline-flex h-7 items-center gap-1.5 rounded-full border-0 px-3.5 text-[12px] font-medium cursor-pointer disabled:opacity-50"
            style={{
              background: "var(--ink-primary)",
              color: "var(--bg-canvas)",
            }}
          >
            {submitting === "approve" ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Check size={12.5} strokeWidth={2.3} />
            )}
            <span>{submitting === "approve" ? "启动中…" : "确认开工"}</span>
          </button>
        </div>
      </div>
    );
  }

  /* ======================================================================== */
  /* EXECUTION MODE (collapsed by default)                                    */
  /* ======================================================================== */
  const parallelPhases: Array<{ id: LiveTaskCardPayload["phase"]; label: string }> = [
    { id: "dispatching", label: "派单中" },
    { id: "running", label: "并行执行中" },
    { id: "summarizing", label: "汇总中" },
  ];
  const currentPhaseRank =
    card.phase === "dispatching"
      ? 0
      : card.phase === "running"
        ? 1
        : card.phase === "summarizing"
          ? 2
          : 3;

  return (
    <div className="flex w-full max-w-[560px] flex-col gap-2">
      <div
        className="flex w-full flex-col overflow-hidden rounded-[14px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-xs)",
        }}
      >
        {/* Collapsed / Always-visible Header Row */}
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex w-full items-center justify-between gap-2.5 border-0 bg-transparent px-3.5 py-2.5 text-left cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <StatusGlyph status={card.phase === "completed" ? "done" : "running"} />
            <span
              className="shrink-0 rounded-full px-2 py-[1px] text-[10.5px] font-normal text-[var(--ink-secondary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {modeLabel}
            </span>
            {card.specEnabled ? (
              <span
                className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] text-[var(--ink-tertiary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                规格
              </span>
            ) : null}
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--ink-primary)]">
              {card.title}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-tertiary)]">
            <span className="tp-tabular">{progressSummary}</span>
            {totalToolCalls > 0 ? (
              <span className="tp-tabular inline-flex items-center gap-0.5 text-[var(--ink-muted)]">
                <Wrench size={10.5} />
                {totalToolCalls}
              </span>
            ) : null}
            <span className="tp-tabular text-[var(--ink-muted)]">{formatElapsed(elapsedMs)}</span>
            {expanded ? (
              <ChevronDown size={13} className="text-[var(--ink-muted)]" />
            ) : (
              <ChevronRight size={13} className="text-[var(--ink-muted)]" />
            )}
          </div>
        </button>

        {/* Expanded Details */}
        {expanded ? (
          <div
            className="flex flex-col gap-2.5 px-3.5 py-3"
            style={{
              borderTop: "0.5px solid var(--edge-hairline)",
              background: "color-mix(in srgb, var(--bg-subtle) 55%, transparent)",
            }}
          >
            {/* SOLO TIMELINE */}
            {card.mode === "solo" ? (
              <div className="flex flex-col gap-2">
                {(card.steps ?? []).length === 0 ? (
                  <div className="text-[12px] text-[var(--ink-muted)]">暂无步骤记录</div>
                ) : (
                  (card.steps ?? []).map((st) => {
                    const stepElapsed =
                      st.startedAt != null
                        ? Math.max(0, (st.completedAt ?? nowMs) - st.startedAt)
                        : null;
                    const tools = st.toolCalls ?? [];
                    const toolsOpen = Boolean(expandedToolStepIds[st.id]);
                    return (
                      <div key={st.id} className="flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <StatusGlyph status={st.status} />
                            <span
                              className={cn(
                                "truncate text-[12.5px]",
                                st.status === "done"
                                  ? "text-[var(--ink-secondary)]"
                                  : st.status === "running"
                                    ? "font-medium text-[var(--ink-primary)]"
                                    : "text-[var(--ink-tertiary)]",
                              )}
                            >
                              {st.title}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {tools.length > 0 ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedToolStepIds((prev) => ({
                                    ...prev,
                                    [st.id]: !prev[st.id],
                                  }))
                                }
                                className="inline-flex items-center gap-1 rounded-full border-0 bg-[var(--bg-elevated)] px-2 py-0.5 text-[10.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                              >
                                <Wrench size={10} />
                                <span className="tp-tabular">{tools.length}</span>
                                {toolsOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                              </button>
                            ) : null}
                            {stepElapsed !== null ? (
                              <span className="tp-tabular text-[11px] text-[var(--ink-muted)]">
                                {formatElapsed(stepElapsed)}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {toolsOpen && tools.length > 0 ? (
                          <div
                            className="ml-5 flex flex-col gap-1 rounded-[8px] px-2.5 py-1.5 text-[11px]"
                            style={{
                              background: "var(--bg-elevated)",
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

            {/* PARALLEL VIEW */}
            {card.mode === "parallel" ? (
              <div className="flex flex-col gap-2.5">
                {/* Phase Strip */}
                <div className="flex items-center gap-1.5 text-[11px]">
                  {parallelPhases.map((ph, idx) => {
                    const active = currentPhaseRank === idx;
                    const passed = currentPhaseRank > idx;
                    return (
                      <div key={ph.id} className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 transition-colors",
                            active
                              ? "font-medium text-[var(--ink-primary)]"
                              : passed
                                ? "text-[var(--ink-secondary)]"
                                : "text-[var(--ink-muted)]",
                          )}
                          style={{
                            background: active ? "var(--bg-elevated)" : "transparent",
                            border: active
                              ? "0.5px solid var(--edge-strong)"
                              : "0.5px solid transparent",
                          }}
                        >
                          {ph.label}
                        </span>
                        {idx < parallelPhases.length - 1 ? (
                          <span className="text-[var(--ink-muted)]">→</span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                {/* Worker Cards */}
                <div className="flex flex-col gap-1.5">
                  {(card.workers ?? []).map((w) => {
                    const isOpen = Boolean(expandedOutputIds[w.id]);
                    const wElapsed =
                      w.startedAt != null
                        ? Math.max(0, (w.completedAt ?? nowMs) - w.startedAt)
                        : null;
                    const cleanSummary = stripMarkdownFileLinks(w.summary);
                    const cleanOutput = stripMarkdownFileLinks(w.output);
                    const hasExpandable = Boolean(cleanOutput || (w.summary && w.summary.length > 60));
                    const family = detectModelFamily(w.model, w.engine);

                    return (
                      <div
                        key={w.id}
                        className="flex flex-col gap-1 rounded-[10px] px-2.5 py-2"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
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
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <StatusGlyph status={w.status} />
                            <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                              {w.role}
                            </span>
                            <span
                              className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[1px] text-[10px] text-[var(--ink-secondary)]"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              <ModelFamilyIcon family={family} size={10} />
                              <span>{formatModelLabel(w.model)}</span>
                              {w.effortLevel ? (
                                <span className="text-[var(--ink-muted)]">
                                  · {formatEffortLabel(w.effortLevel)}
                                </span>
                              ) : null}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5 text-[10.5px]">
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
                                ? "执行中"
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

                        {isOpen && (cleanOutput || cleanSummary) ? (
                          <div
                            className="mt-1 max-h-[220px] overflow-y-auto rounded-[8px] px-2.5 py-2 text-[11.5px] leading-[1.55] whitespace-pre-wrap text-[var(--ink-secondary)]"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {cleanOutput || cleanSummary}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* SELF_CLAIM VIEW */}
            {card.mode === "self_claim" ? (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--ink-secondary)]">
                  <span>
                    共 {card.claimPool?.tasks.length ?? 0} 个任务 ·{" "}
                    {card.claimPool?.workers.length ?? 0} 名临时工
                  </span>
                </div>

                {/* Worker Slots Row */}
                {(card.claimPool?.workers.length ?? 0) > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {(card.claimPool?.workers ?? []).map((cw) => {
                      const family = detectModelFamily(cw.model, cw.engine);
                      return (
                        <span
                          key={cw.id}
                          className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <StatusGlyph status={cw.status} />
                          <span className="font-medium text-[var(--ink-primary)]">{cw.role}</span>
                          <ModelFamilyIcon family={family} size={10} />
                          <span>{formatModelLabel(cw.model)}</span>
                          {cw.effortLevel ? (
                            <span className="text-[var(--ink-muted)]">
                              · {formatEffortLabel(cw.effortLevel)}
                            </span>
                          ) : null}
                        </span>
                      );
                    })}
                  </div>
                ) : null}

                {/* Grouped Tasks: Done / In-Progress / Pending */}
                {(
                  [
                    { label: "已完成", items: groupedClaimTasks.done },
                    { label: "进行中", items: groupedClaimTasks.claimed },
                    { label: "待领取", items: groupedClaimTasks.pending },
                  ] as const
                ).map((grp) => {
                  if (grp.items.length === 0) return null;
                  return (
                    <div key={grp.label} className="flex flex-col gap-1">
                      <div className="text-[10.5px] font-medium text-[var(--ink-muted)]">
                        {grp.label} ({grp.items.length})
                      </div>
                      {grp.items.map((t) => {
                        const isOpen = Boolean(expandedOutputIds[t.id]);
                        const tElapsed =
                          t.startedAt != null
                            ? Math.max(0, (t.completedAt ?? nowMs) - t.startedAt)
                            : null;
                        const cleanOut = stripMarkdownFileLinks(t.output || t.summary);
                        return (
                          <div
                            key={t.id}
                            className="flex flex-col gap-1 rounded-[9px] px-2.5 py-1.5"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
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
                              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                <StatusGlyph status={t.status} />
                                <span className="truncate text-[12px] text-[var(--ink-primary)]">
                                  {t.title}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-[var(--ink-muted)]">
                                {t.claimedByLabel ? <span>{t.claimedByLabel}</span> : null}
                                {tElapsed !== null ? (
                                  <span className="tp-tabular">{formatElapsed(tElapsed)}</span>
                                ) : null}
                              </div>
                            </button>
                            {isOpen && cleanOut ? (
                              <div
                                className="mt-1 max-h-[180px] overflow-y-auto rounded-[8px] px-2 py-1.5 text-[11px] leading-[1.5] whitespace-pre-wrap text-[var(--ink-secondary)]"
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
                      })}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {/* BLIND CONTENDERS VIEW */}
            {card.mode === "blind" ? (
              <div className="flex flex-col gap-1.5">
                {(card.workers ?? []).map((w) => {
                  const isOpen = Boolean(expandedOutputIds[w.id]);
                  const wElapsed =
                    w.startedAt != null
                      ? Math.max(0, (w.completedAt ?? nowMs) - w.startedAt)
                      : null;
                  const cleanOutput = stripMarkdownFileLinks(w.output || w.summary);
                  const family = detectModelFamily(w.model, w.engine);
                  return (
                    <div
                      key={w.id}
                      className="flex flex-col gap-1 rounded-[10px] px-2.5 py-2"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (!cleanOutput) return;
                          setExpandedOutputIds((prev) => ({ ...prev, [w.id]: !prev[w.id] }));
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 border-0 bg-transparent p-0 text-left",
                          cleanOutput ? "cursor-pointer" : "cursor-default",
                        )}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <StatusGlyph status={w.status} />
                          <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                            {w.role}
                          </span>
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[1px] text-[10px] text-[var(--ink-secondary)]"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            <ModelFamilyIcon family={family} size={10} />
                            <span>{formatModelLabel(w.model)}</span>
                            {w.effortLevel ? (
                              <span className="text-[var(--ink-muted)]">
                                · {formatEffortLabel(w.effortLevel)}
                              </span>
                            ) : null}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5 text-[10.5px]">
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
                              ? "盲跑中"
                              : w.status === "done"
                                ? "已完成"
                                : w.status === "failed"
                                  ? "失败"
                                  : "等待"}
                          </span>
                        </div>
                      </button>

                      {isOpen && cleanOutput ? (
                        <div
                          className="mt-1 max-h-[200px] overflow-y-auto rounded-[8px] px-2.5 py-2 text-[11.5px] leading-[1.55] whitespace-pre-wrap text-[var(--ink-secondary)]"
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
}
