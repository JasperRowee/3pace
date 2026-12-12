import type {
  Bot,
  LiveTaskCardPayload,
  WorkflowNetDefinition,
  WorkflowNetNodeRunState,
  WorkflowNetRun,
} from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Copy,
  Eye,
  FileText,
  FolderOpen,
  RotateCcw,
  Slash,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { formatModelLabel } from "../modelHelpers.ts";
import {
  formatDurationCompact,
  type DrawerFile,
  type DrawerTask,
  type StepStatus,
} from "./TasksDrawerModel.ts";

export interface WorkflowRunDetailModalProps {
  task: DrawerTask | null;
  workflowRun?: WorkflowNetRun | null;
  workflowNet?: WorkflowNetDefinition | null;
  liveCard?: LiveTaskCardPayload | null;
  nowMs: number;
  botById: Map<string, Bot>;
  isStopping?: boolean;
  isRetrying?: boolean;
  onClose: () => void;
  onStop?: (task: DrawerTask) => void;
  onRetry?: (task: DrawerTask) => void;
  onJumpToMessage?: (threadId: string, msgId?: string) => void;
  onPreviewFile?: (file: DrawerFile, task: DrawerTask) => void;
  onRevealFile?: (filePath: string) => void;
}

type DetailStageStatus = "pending" | "running" | "waiting_gate" | "done" | "failed" | "skipped";

interface DetailStage {
  id: string;
  title: string;
  kindLabel?: string;
  status: DetailStageStatus;
  botId?: string;
  botName?: string;
  model?: string;
  startedAt?: number;
  finishedAt?: number;
  reworkRound?: number;
  output?: string;
  summary?: string;
  prompt?: string;
  error?: string;
  reworkReason?: string;
  toolLines?: string[];
}

function asNonEmptyString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function asPositiveInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
}

function mapStepStatusToStage(status: StepStatus | string | undefined): DetailStageStatus {
  if (status === "done" || status === "completed" || status === "passed") return "done";
  if (status === "running" || status === "claimed" || status === "in_progress") return "running";
  if (status === "waiting_gate" || status === "waiting") return "waiting_gate";
  if (status === "failed" || status === "blocked" || status === "error" || status === "rework_requested") {
    return "failed";
  }
  if (status === "skipped") return "skipped";
  return "pending";
}

function mapTaskStatusToStage(status: DrawerTask["status"]): DetailStageStatus {
  if (status === "done") return "done";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "skipped";
  if (status === "awaiting_human" || status === "paused") return "waiting_gate";
  return "running";
}

function nodeTypeLabel(type?: string): string | undefined {
  switch (type) {
    case "agent":
      return "Agent";
    case "parallel":
      return "并行";
    case "loop":
      return "循环";
    case "gate":
      return "审批门禁";
    case "action":
      return "自动动作";
    case "trigger":
      return "触发器";
    default:
      return undefined;
  }
}

function extractExtraStateMeta(state: WorkflowNetNodeRunState | undefined): {
  reworkRound?: number;
  reworkReason?: string;
  model?: string;
  botId?: string;
  botName?: string;
  summary?: string;
} {
  if (!state) return {};
  const raw = state as unknown as Record<string, unknown>;
  const reworkRound =
    asPositiveInt(raw.reworkRound) ??
    asPositiveInt(raw.retryCount) ??
    (asPositiveInt(raw.round) && (raw.round as number) > 1 ? (raw.round as number) : undefined);
  const reworkReason =
    asNonEmptyString(raw.rejectionReason) ??
    asNonEmptyString(raw.reworkReason) ??
    asNonEmptyString(raw.feedback);
  return {
    reworkRound,
    reworkReason,
    model: asNonEmptyString(raw.model),
    botId: asNonEmptyString(raw.botId) ?? asNonEmptyString(raw.assigneeBotId),
    botName: asNonEmptyString(raw.botName) ?? asNonEmptyString(raw.assigneeName),
    summary: asNonEmptyString(raw.summary),
  };
}

function buildDetailStages(
  task: DrawerTask,
  workflowRun: WorkflowNetRun | null | undefined,
  workflowNet: WorkflowNetDefinition | null | undefined,
  liveCard: LiveTaskCardPayload | null | undefined,
): DetailStage[] {
  const stages: DetailStage[] = [];
  const liveStepById = new Map<string, NonNullable<LiveTaskCardPayload["steps"]>[number]>();
  const liveStepByTitle = new Map<string, NonNullable<LiveTaskCardPayload["steps"]>[number]>();
  if (Array.isArray(liveCard?.steps)) {
    for (const st of liveCard.steps) {
      liveStepById.set(st.id, st);
      if (st.title) liveStepByTitle.set(st.title.trim(), st);
    }
  }

  const drawerStepById = new Map(task.steps.map((s) => [s.id, s]));
  const drawerStepByTitle = new Map(task.steps.map((s) => [s.title.trim(), s]));

  const nodeStates = workflowRun?.nodeStates ?? {};
  const runOutputs = workflowRun?.outputs ?? {};
  const nodeStateEntries = Object.entries(nodeStates);

  // 1. WorkflowNetRun + WorkflowNetDefinition nodes
  if (workflowRun && (workflowNet?.nodes?.length || nodeStateEntries.length > 0)) {
    const visitedIds = new Set<string>();

    if (workflowNet?.nodes?.length) {
      for (const node of workflowNet.nodes) {
        const state = nodeStates[node.id];
        // Skip pure trigger node unless it has meaningful state or output
        if (
          node.type === "trigger" &&
          (!state || state.status === "pending") &&
          !runOutputs[node.id]
        ) {
          continue;
        }
        visitedIds.add(node.id);
        const extra = extractExtraStateMeta(state);
        const matchedLive = liveStepById.get(node.id) ?? liveStepByTitle.get(node.label.trim());
        const matchedDrawer = drawerStepById.get(node.id) ?? drawerStepByTitle.get(node.label.trim());
        const toolLines = matchedLive?.toolCalls?.length
          ? matchedLive.toolCalls.map((tc) => (tc.summary ? `${tc.name}: ${tc.summary}` : tc.name))
          : matchedDrawer?.toolLines;

        const output = asNonEmptyString(state?.output) ?? asNonEmptyString(runOutputs[node.id]);
        stages.push({
          id: node.id,
          title: node.label || matchedDrawer?.title || node.id,
          kindLabel: nodeTypeLabel(node.type),
          status: state
            ? mapStepStatusToStage(state.status)
            : matchedDrawer
              ? mapStepStatusToStage(matchedDrawer.status)
              : "pending",
          botId:
            extra.botId ??
            asNonEmptyString(node.config?.botId) ??
            asNonEmptyString(matchedLive?.assigneeBotId) ??
            matchedDrawer?.botId,
          botName:
            extra.botName ??
            asNonEmptyString(node.config?.botName) ??
            asNonEmptyString(matchedLive?.assigneeName) ??
            matchedDrawer?.assigneeName,
          model: extra.model ?? asNonEmptyString(matchedLive?.model) ?? matchedDrawer?.model,
          startedAt: state?.startedAt ?? matchedLive?.startedAt ?? matchedDrawer?.startedAt,
          finishedAt: state?.finishedAt ?? matchedLive?.completedAt ?? matchedDrawer?.completedAt,
          reworkRound: extra.reworkRound,
          output,
          summary: extra.summary ?? asNonEmptyString(matchedLive?.description),
          prompt: asNonEmptyString(node.config?.instruction) ?? asNonEmptyString(matchedLive?.prompt),
          error: asNonEmptyString(state?.error),
          reworkReason: extra.reworkReason,
          toolLines,
        });
      }
    }

    for (const [nodeId, state] of nodeStateEntries) {
      if (visitedIds.has(nodeId)) continue;
      visitedIds.add(nodeId);
      const extra = extractExtraStateMeta(state);
      const matchedLive = liveStepById.get(nodeId);
      const matchedDrawer = drawerStepById.get(nodeId);
      const toolLines = matchedLive?.toolCalls?.length
        ? matchedLive.toolCalls.map((tc) => (tc.summary ? `${tc.name}: ${tc.summary}` : tc.name))
        : matchedDrawer?.toolLines;

      stages.push({
        id: nodeId,
        title: matchedLive?.title ?? matchedDrawer?.title ?? nodeId,
        status: mapStepStatusToStage(state?.status),
        botId: extra.botId ?? asNonEmptyString(matchedLive?.assigneeBotId) ?? matchedDrawer?.botId,
        botName:
          extra.botName ?? asNonEmptyString(matchedLive?.assigneeName) ?? matchedDrawer?.assigneeName,
        model: extra.model ?? asNonEmptyString(matchedLive?.model) ?? matchedDrawer?.model,
        startedAt: state?.startedAt ?? matchedLive?.startedAt ?? matchedDrawer?.startedAt,
        finishedAt: state?.finishedAt ?? matchedLive?.completedAt ?? matchedDrawer?.completedAt,
        reworkRound: extra.reworkRound,
        output: asNonEmptyString(state?.output) ?? asNonEmptyString(runOutputs[nodeId]),
        summary: extra.summary ?? asNonEmptyString(matchedLive?.description),
        prompt: asNonEmptyString(matchedLive?.prompt),
        error: asNonEmptyString(state?.error),
        reworkReason: extra.reworkReason,
        toolLines,
      });
    }
  }

  // 2. LiveTaskCard steps & workers when no workflowRun nodeStates were available
  if (stages.length === 0 && liveCard) {
    if (Array.isArray(liveCard.steps) && liveCard.steps.length > 0) {
      for (const st of liveCard.steps) {
        const rawSt = st as unknown as Record<string, unknown>;
        const toolLines = st.toolCalls?.length
          ? st.toolCalls.map((tc) => (tc.summary ? `${tc.name}: ${tc.summary}` : tc.name))
          : undefined;
        stages.push({
          id: st.id,
          title: st.title || "执行步骤",
          kindLabel: st.assigneeKind === "temp_worker" ? "Worker" : st.assigneeKind === "human" ? "人工" : undefined,
          status: mapStepStatusToStage(st.status),
          botId: asNonEmptyString(st.assigneeBotId),
          botName: asNonEmptyString(st.assigneeName),
          model: asNonEmptyString(st.model),
          startedAt: st.startedAt,
          finishedAt: st.completedAt,
          reworkRound: asPositiveInt(rawSt.reworkRound) ?? asPositiveInt(rawSt.retryCount),
          output: asNonEmptyString(rawSt.output),
          summary: asNonEmptyString(st.description) ?? asNonEmptyString(rawSt.summary),
          prompt: asNonEmptyString(st.prompt),
          error: asNonEmptyString(rawSt.error),
          reworkReason: asNonEmptyString(rawSt.rejectionReason) ?? asNonEmptyString(rawSt.reworkReason),
          toolLines,
        });
      }
    }

    if (Array.isArray(liveCard.workers) && liveCard.workers.length > 0) {
      const existingIds = new Set(stages.map((s) => s.id));
      for (const w of liveCard.workers) {
        const wId = `worker_${w.id}`;
        if (existingIds.has(w.id) || existingIds.has(wId)) continue;
        const toolLines = w.toolCalls?.length
          ? w.toolCalls.map((tc) => (tc.summary ? `${tc.name}: ${tc.summary}` : tc.name))
          : undefined;
        stages.push({
          id: wId,
          title: w.role || "并行 Worker",
          kindLabel: "Worker",
          status: mapStepStatusToStage(w.status),
          model: asNonEmptyString(w.model),
          startedAt: w.startedAt,
          finishedAt: w.completedAt,
          output: asNonEmptyString(w.output),
          summary: asNonEmptyString(w.summary),
          prompt: asNonEmptyString(w.task),
          toolLines,
        });
      }
    }

    if (stages.length === 0 && Array.isArray(liveCard.claimPool?.tasks) && liveCard.claimPool.tasks.length > 0) {
      for (const item of liveCard.claimPool.tasks) {
        stages.push({
          id: item.id,
          title: item.title || "认领任务",
          kindLabel: "并行认领",
          status: mapStepStatusToStage(item.status),
          botName: asNonEmptyString(item.claimedByLabel),
          startedAt: item.startedAt,
          finishedAt: item.completedAt,
          output: asNonEmptyString(item.output),
          summary: asNonEmptyString(item.summary),
          prompt: asNonEmptyString(item.prompt),
        });
      }
    }
  }

  // 3. Append ReviewGate / ApprovalGate from liveCard if active
  if (liveCard?.reviewGate && liveCard.reviewGate.mode !== "none" && liveCard.reviewGate.status !== "skipped") {
    const rg = liveCard.reviewGate;
    const retryCount = rg.retryCount && rg.retryCount > 0 ? rg.retryCount : undefined;
    stages.push({
      id: "__review_gate__",
      title: rg.mode === "independent" ? "独立复核" : "自检复核",
      kindLabel: "复核门禁",
      status: mapStepStatusToStage(rg.status),
      botId: asNonEmptyString(rg.reviewerBotId),
      botName: asNonEmptyString(rg.reviewerName),
      model: asNonEmptyString(rg.reviewerModel),
      reworkRound: retryCount,
      summary: asNonEmptyString(rg.summary),
      error: rg.status === "failed" ? asNonEmptyString(rg.summary) ?? "复核未通过" : undefined,
      reworkReason:
        retryCount && rg.status !== "passed"
          ? asNonEmptyString(rg.summary) ?? `已触发第 ${retryCount} 轮返工`
          : undefined,
    });
  }

  if (liveCard?.approvalGate?.required) {
    const ag = liveCard.approvalGate;
    stages.push({
      id: "__approval_gate__",
      title: asNonEmptyString(ag.label) ?? "人工审批",
      kindLabel: "审批门禁",
      status: mapStepStatusToStage(ag.status),
      finishedAt: ag.decidedAt ?? undefined,
      summary: asNonEmptyString(ag.feedback),
      reworkReason:
        ag.status === "rework_requested"
          ? asNonEmptyString(ag.feedback) ?? "审批退回，要求返工"
          : undefined,
    });
  }

  // 4. Fallback to DrawerTask.steps / workers / synthesized stage
  if (stages.length === 0 && task.steps.length > 0) {
    for (const st of task.steps) {
      stages.push({
        id: st.id,
        title: st.title,
        status: mapStepStatusToStage(st.status),
        botId: st.botId,
        botName: st.assigneeName,
        model: st.model,
        startedAt: st.startedAt,
        finishedAt: st.completedAt,
        toolLines: st.toolLines,
      });
    }
  }

  if (stages.length === 0 && task.workers.length > 0) {
    task.workers.forEach((w, idx) => {
      stages.push({
        id: `task_worker_${idx}`,
        title: w.role || (w.model ? formatModelLabel(w.model) : `Worker ${idx + 1}`),
        kindLabel: "Worker",
        status: mapStepStatusToStage(w.status),
        botId: w.botId,
        model: w.model,
      });
    });
  }

  if (stages.length === 0) {
    stages.push({
      id: task.id,
      title: workflowRun?.netName || task.title,
      status: mapTaskStatusToStage(task.status),
      botId: task.leadBotId,
      startedAt: task.startedAt || undefined,
      finishedAt: task.endedAt,
      output: asNonEmptyString(workflowRun?.contextSummary) ?? asNonEmptyString(liveCard?.scopeSummary),
      error: task.error,
      toolLines: task.toolLines,
    });
  }

  // Attach loop round info if loopState is active and no stage has reworkRound yet
  if (liveCard?.loopState && liveCard.loopState.currentRound > 1) {
    const activeIdx = stages.findIndex((s) => s.status === "running");
    const targetIdx = activeIdx >= 0 ? activeIdx : stages.length - 1;
    if (targetIdx >= 0 && !stages[targetIdx]!.reworkRound) {
      stages[targetIdx] = {
        ...stages[targetIdx]!,
        reworkRound: liveCard.loopState.currentRound,
      };
    }
  }

  return stages;
}

function getHeaderStatusMeta(
  taskStatus: DrawerTask["status"],
  runStatus?: WorkflowNetRun["status"],
): { label: string; bg: string; color: string; border: string; pulse?: boolean } {
  const effective =
    runStatus === "failed" || taskStatus === "failed"
      ? "failed"
      : runStatus === "cancelled" || taskStatus === "cancelled"
        ? "cancelled"
        : runStatus === "completed" || taskStatus === "done"
          ? "done"
          : runStatus === "waiting_gate" || taskStatus === "awaiting_human"
            ? "waiting_gate"
            : "running";

  if (effective === "done") {
    return {
      label: "已完成",
      bg: "color-mix(in srgb, var(--status-online) 12%, transparent)",
      color: "var(--status-online)",
      border: "color-mix(in srgb, var(--status-online) 28%, transparent)",
    };
  }
  if (effective === "failed") {
    return {
      label: "已失败",
      bg: "color-mix(in srgb, var(--status-danger) 12%, transparent)",
      color: "var(--status-danger)",
      border: "color-mix(in srgb, var(--status-danger) 28%, transparent)",
    };
  }
  if (effective === "cancelled") {
    return {
      label: "已停止",
      bg: "var(--bg-subtle)",
      color: "var(--ink-tertiary)",
      border: "var(--edge-hairline)",
    };
  }
  if (effective === "waiting_gate") {
    return {
      label: "待审批",
      bg: "color-mix(in srgb, var(--status-warning) 14%, transparent)",
      color: "var(--status-warning)",
      border: "color-mix(in srgb, var(--status-warning) 30%, transparent)",
    };
  }
  return {
    label: "进行中",
    bg: "color-mix(in srgb, var(--accent) 12%, transparent)",
    color: "var(--accent-text)",
    border: "color-mix(in srgb, var(--accent) 24%, transparent)",
    pulse: true,
  };
}

function getStageStatusLabel(status: DetailStageStatus): string {
  switch (status) {
    case "done":
      return "已完成";
    case "running":
      return "进行中";
    case "waiting_gate":
      return "等待审批";
    case "failed":
      return "已失败";
    case "skipped":
      return "已跳过";
    default:
      return "待执行";
  }
}

function StageStatusGlyph({ status }: { status: DetailStageStatus }) {
  if (status === "done") {
    return (
      <span
        className="inline-flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-full"
        style={{
          background: "color-mix(in srgb, var(--status-online) 14%, transparent)",
          color: "var(--status-online)",
        }}
      >
        <Check size={10} strokeWidth={2.4} />
      </span>
    );
  }
  if (status === "running") {
    return (
      <span className="inline-flex h-[16px] w-[16px] shrink-0 items-center justify-center">
        <span
          className="tp-mission-pulse h-[7.5px] w-[7.5px] rounded-full"
          style={{ background: "var(--accent)" }}
        />
      </span>
    );
  }
  if (status === "waiting_gate") {
    return (
      <span
        className="inline-flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-full"
        style={{
          background: "color-mix(in srgb, var(--status-warning) 16%, transparent)",
          color: "var(--status-warning)",
        }}
      >
        <Clock size={10} strokeWidth={2.2} />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span
        className="inline-flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-full"
        style={{
          background: "color-mix(in srgb, var(--status-danger) 14%, transparent)",
          color: "var(--status-danger)",
        }}
      >
        <X size={10} strokeWidth={2.4} />
      </span>
    );
  }
  if (status === "skipped") {
    return (
      <span className="inline-flex h-[16px] w-[16px] shrink-0 items-center justify-center">
        <Slash size={11} strokeWidth={1.8} style={{ color: "var(--ink-muted)" }} />
      </span>
    );
  }
  return (
    <span className="inline-flex h-[16px] w-[16px] shrink-0 items-center justify-center">
      <Circle size={11} strokeWidth={1.75} style={{ color: "var(--ink-muted)" }} />
    </span>
  );
}

function formatStageDuration(stage: DetailStage, nowMs: number): string | null {
  if (!stage.startedAt || stage.startedAt <= 0) return null;
  const end = stage.finishedAt && stage.finishedAt >= stage.startedAt
    ? stage.finishedAt
    : stage.status === "running"
      ? nowMs
      : undefined;
  if (end === undefined) return null;
  return formatDurationCompact(Math.max(0, end - stage.startedAt));
}

export function WorkflowRunDetailModal({
  task,
  workflowRun,
  workflowNet,
  liveCard,
  nowMs,
  botById,
  isStopping,
  isRetrying,
  onClose,
  onStop,
  onRetry,
  onJumpToMessage,
  onPreviewFile,
  onRevealFile,
}: WorkflowRunDetailModalProps) {
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [copiedOutput, setCopiedOutput] = useState(false);

  const stages = useMemo(() => {
    if (!task) return [];
    return buildDetailStages(task, workflowRun, workflowNet, liveCard);
  }, [task, workflowRun, workflowNet, liveCard]);

  // Reset stage selection when switching to a different task
  const taskId = task?.id ?? null;
  useEffect(() => {
    setSelectedStageId(null);
    setCopiedOutput(false);
  }, [taskId]);

  // Auto-select best default stage when none selected or previous ID disappeared
  const resolvedStageId = useMemo(() => {
    if (stages.length === 0) return null;
    if (selectedStageId && stages.some((s) => s.id === selectedStageId)) {
      return selectedStageId;
    }
    if (workflowRun?.currentNodeId && stages.some((s) => s.id === workflowRun.currentNodeId)) {
      return workflowRun.currentNodeId;
    }
    const runningStage = stages.find((s) => s.status === "running" || s.status === "waiting_gate");
    if (runningStage) return runningStage.id;
    const failedStage = stages.find((s) => s.status === "failed");
    if (failedStage) return failedStage.id;
    return stages[0]!.id;
  }, [stages, selectedStageId, workflowRun?.currentNodeId]);

  const selectedStage = useMemo(
    () => stages.find((s) => s.id === resolvedStageId) ?? stages[0] ?? null,
    [stages, resolvedStageId],
  );

  // Close on Escape
  useEffect(() => {
    if (!task) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [task, onClose]);

  if (!task || typeof document === "undefined") return null;

  const isRunning =
    task.status === "running" ||
    task.status === "paused" ||
    task.status === "awaiting_human" ||
    workflowRun?.status === "running" ||
    workflowRun?.status === "waiting_gate";
  const isFailed = task.status === "failed" || workflowRun?.status === "failed";

  const headerTitle = workflowRun?.netName || workflowNet?.name || task.title || "工作流详情";
  const subtitleTaskTitle =
    workflowRun?.netName && task.title && workflowRun.netName !== task.title ? task.title : null;
  const statusMeta = getHeaderStatusMeta(task.status, workflowRun?.status);

  const startedAt = workflowRun?.startedAt ?? task.startedAt;
  const endedAt = workflowRun?.finishedAt ?? task.endedAt;
  const totalElapsedMs =
    startedAt && startedAt > 0
      ? Math.max(0, (isRunning ? nowMs : (endedAt ?? startedAt)) - startedAt)
      : 0;
  const totalElapsedLabel = startedAt > 0 ? formatDurationCompact(totalElapsedMs) : null;

  const leadBotId = workflowRun?.initiatorBotId ?? task.leadBotId;
  const leadBot = leadBotId ? botById.get(leadBotId) : undefined;

  const doneCount = stages.filter((s) => s.status === "done").length;

  const selectedBot = selectedStage?.botId ? botById.get(selectedStage.botId) : undefined;
  const selectedBotLabel = selectedBot?.name || selectedStage?.botName || null;
  const selectedModelLabel = selectedStage?.model ? formatModelLabel(selectedStage.model) : null;
  const selectedDuration = selectedStage ? formatStageDuration(selectedStage, nowMs) : null;

  const primaryOutputText =
    selectedStage?.output ||
    selectedStage?.summary ||
    (stages.length === 1 ? workflowRun?.contextSummary : undefined) ||
    "";

  const bannerMessage =
    selectedStage?.error ||
    selectedStage?.reworkReason ||
    (selectedStage?.status === "failed" ? task.error : undefined);
  const bannerIsRework = Boolean(
    selectedStage?.reworkReason && !selectedStage?.error && selectedStage.status !== "failed",
  );

  const stageToolLines =
    selectedStage?.toolLines && selectedStage.toolLines.length > 0
      ? selectedStage.toolLines
      : stages.length === 1 && task.toolLines?.length
        ? task.toolLines
        : [];

  const handleCopyOutput = () => {
    if (!primaryOutputText) return;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(primaryOutputText);
      setCopiedOutput(true);
      window.setTimeout(() => setCopiedOutput(false), 1500);
    }
  };

  const handleRevealFile = (filePath: string) => {
    if (onRevealFile) {
      onRevealFile(filePath);
    } else if (typeof window !== "undefined" && window.threePace?.revealInFinder) {
      void window.threePace.revealInFinder(filePath);
    }
  };

  const canRevealNative = Boolean(
    onRevealFile || (typeof window !== "undefined" && window.threePace?.revealInFinder),
  );

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.42)", backdropFilter: "blur(4px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`工作流详情：${headerTitle}`}
        className="flex h-[76vh] w-full max-w-[820px] flex-col overflow-hidden rounded-[20px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-modal)",
          color: "var(--ink-primary)",
        }}
      >
        {/* Header */}
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-5 py-3.5"
          style={{
            background: "var(--bg-elevated)",
            borderBottom: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <BotAvatar
              bot={leadBot ?? { id: leadBotId || task.id, name: "AI" }}
              size={24}
              staticOnly
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <h2
                  className="truncate text-[14.5px] font-semibold leading-[1.3] tracking-[-0.015em] text-[var(--ink-primary)]"
                  title={headerTitle}
                >
                  {headerTitle}
                </h2>
                <span
                  className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-[2px] text-[10.5px] font-medium"
                  style={{
                    background: statusMeta.bg,
                    color: statusMeta.color,
                    border: `0.5px solid ${statusMeta.border}`,
                  }}
                >
                  {statusMeta.pulse ? (
                    <span
                      className="tp-mission-pulse h-[5.5px] w-[5.5px] rounded-full"
                      style={{ background: "currentColor" }}
                    />
                  ) : null}
                  <span>{statusMeta.label}</span>
                </span>
                {totalElapsedLabel ? (
                  <span
                    className="tp-tabular shrink-0 rounded-full px-2 py-[2px] text-[10.5px] font-medium"
                    style={{
                      background: "var(--bg-subtle)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {totalElapsedLabel}
                  </span>
                ) : null}
              </div>
              {subtitleTaskTitle ? (
                <span className="truncate text-[11px] text-[var(--ink-tertiary)]">
                  {subtitleTaskTitle}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isRunning && onStop ? (
              <button
                type="button"
                disabled={isStopping}
                onClick={() => onStop(task)}
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-[11.5px] font-medium transition-colors disabled:opacity-45"
                style={{
                  background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                  color: "var(--status-danger)",
                  border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                }}
              >
                <Square size={9} fill="currentColor" />
                <span>{isStopping ? "停止中…" : "停止"}</span>
              </button>
            ) : null}

            {!isRunning && isFailed && onRetry ? (
              <button
                type="button"
                disabled={isRetrying}
                onClick={() => onRetry(task)}
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-[11.5px] font-medium transition-colors disabled:opacity-45"
                style={{
                  background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                  color: "var(--status-danger)",
                  border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                }}
              >
                <RotateCcw size={11} strokeWidth={2} />
                <span>{isRetrying ? "重试中…" : "重试"}</span>
              </button>
            ) : null}

            {onJumpToMessage && task.threadId ? (
              <button
                type="button"
                onClick={() => {
                  onJumpToMessage(task.threadId, task.msgId);
                  onClose();
                }}
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[8px] px-2.5 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: "var(--bg-elevated)",
                  color: "var(--ink-secondary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <ArrowUpRight size={12.5} strokeWidth={1.85} />
                <span>跳到对话</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭详情"
              title="关闭"
              className="tp-icon-btn"
              style={{ width: 28, height: 28 }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Two-Column Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Column (~260px): Stages / Nodes / Workers */}
          <aside
            className="flex w-[260px] shrink-0 flex-col overflow-hidden"
            style={{
              background: "var(--bg-panel)",
              borderRight: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div
              className="flex shrink-0 items-center justify-between px-3.5 py-2.5 text-[11px] font-medium text-[var(--ink-tertiary)]"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <span>执行阶段</span>
              <span className="tp-tabular text-[var(--ink-secondary)]">
                {doneCount}/{stages.length}
              </span>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
              {stages.map((stage, idx) => {
                const selected = stage.id === selectedStage?.id;
                const stageBot = stage.botId ? botById.get(stage.botId) : undefined;
                const badgeText =
                  stageBot?.name ||
                  stage.botName ||
                  (stage.model ? formatModelLabel(stage.model) : undefined);
                const dur = formatStageDuration(stage, nowMs);

                return (
                  <button
                    key={stage.id}
                    type="button"
                    onClick={() => {
                      setSelectedStageId(stage.id);
                      setCopiedOutput(false);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer flex-col gap-1 rounded-[10px] px-2.5 py-2 text-left outline-none transition-colors",
                      selected
                        ? "bg-[var(--bg-elevated)] shadow-[var(--shadow-xs)]"
                        : "bg-transparent hover:bg-[var(--bg-hover)]",
                    )}
                    style={{
                      border: selected
                        ? "0.5px solid var(--edge-strong)"
                        : "0.5px solid transparent",
                    }}
                  >
                    <div className="flex items-start gap-2">
                      <span className="mt-[1px]">
                        <StageStatusGlyph status={stage.status} />
                      </span>
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className={cn(
                              "truncate text-[12px] leading-[1.35]",
                              selected || stage.status === "running"
                                ? "font-medium text-[var(--ink-primary)]"
                                : stage.status === "failed"
                                  ? "font-medium text-[var(--status-danger)]"
                                  : stage.status === "done"
                                    ? "text-[var(--ink-secondary)]"
                                    : "text-[var(--ink-tertiary)]",
                            )}
                            title={stage.title}
                          >
                            {idx + 1}. {stage.title}
                          </span>
                          {dur ? (
                            <span className="tp-tabular shrink-0 text-[10px] text-[var(--ink-muted)]">
                              {dur}
                            </span>
                          ) : null}
                        </div>

                        {(badgeText || stage.kindLabel || stage.reworkRound) ? (
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            {badgeText ? (
                              <span
                                className="max-w-[130px] truncate rounded-[5px] px-1.5 py-[1px] text-[10px]"
                                style={{
                                  background: "var(--bg-subtle)",
                                  color: "var(--ink-secondary)",
                                }}
                                title={badgeText}
                              >
                                {badgeText}
                              </span>
                            ) : null}
                            {stage.kindLabel && stage.kindLabel !== badgeText ? (
                              <span className="text-[10px] text-[var(--ink-muted)]">
                                {stage.kindLabel}
                              </span>
                            ) : null}
                            {stage.reworkRound ? (
                              <span
                                className="tp-tabular rounded-[5px] px-1.5 py-[1px] text-[9.5px] font-medium"
                                style={{
                                  background:
                                    "color-mix(in srgb, var(--status-warning) 14%, transparent)",
                                  color: "var(--status-warning)",
                                }}
                              >
                                返工 #{stage.reworkRound}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Column: Scrollable Selected Stage Detail Pane */}
          <main
            className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-5"
            style={{ background: "var(--bg-canvas)" }}
          >
            {selectedStage ? (
              <>
                {/* Selected Stage Header */}
                <div
                  className="flex flex-col gap-2 pb-3.5"
                  style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <StageStatusGlyph status={selectedStage.status} />
                      <h3 className="truncate text-[14px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
                        {selectedStage.title}
                      </h3>
                      <span
                        className="rounded-full px-2 py-[1.5px] text-[10.5px] font-medium"
                        style={{
                          background: "var(--bg-subtle)",
                          color:
                            selectedStage.status === "done"
                              ? "var(--status-online)"
                              : selectedStage.status === "failed"
                                ? "var(--status-danger)"
                                : selectedStage.status === "waiting_gate"
                                  ? "var(--status-warning)"
                                  : "var(--ink-secondary)",
                        }}
                      >
                        {getStageStatusLabel(selectedStage.status)}
                      </span>
                    </div>

                    {selectedDuration ? (
                      <span className="tp-tabular text-[11.5px] text-[var(--ink-tertiary)]">
                        耗时 {selectedDuration}
                      </span>
                    ) : null}
                  </div>

                  {/* Meta Row: Bot / Model / Kind / Rework Round */}
                  {(selectedBotLabel ||
                    selectedModelLabel ||
                    selectedStage.kindLabel ||
                    selectedStage.reworkRound) ? (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-tertiary)]">
                      {selectedBotLabel ? (
                        <span
                          className="inline-flex items-center gap-1.5 rounded-[7px] px-2 py-0.5 text-[var(--ink-secondary)]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {selectedBot ? (
                            <BotAvatar bot={selectedBot} size={14} staticOnly />
                          ) : null}
                          <span>{selectedBotLabel}</span>
                        </span>
                      ) : null}

                      {selectedModelLabel ? (
                        <span
                          className="inline-flex items-center rounded-[7px] px-2 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {selectedModelLabel}
                        </span>
                      ) : null}

                      {selectedStage.kindLabel ? (
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          {selectedStage.kindLabel}
                        </span>
                      ) : null}

                      {selectedStage.reworkRound ? (
                        <span
                          className="tp-tabular inline-flex items-center rounded-[7px] px-2 py-0.5 text-[10.5px] font-medium"
                          style={{
                            background:
                              "color-mix(in srgb, var(--status-warning) 14%, transparent)",
                            color: "var(--status-warning)",
                          }}
                        >
                          返工第 {selectedStage.reworkRound} 轮
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {/* Error / Rejection Reason Banner */}
                {bannerMessage ? (
                  <div
                    className="flex items-start gap-2 rounded-[10px] px-3.5 py-2.5 text-[12px] leading-[1.55]"
                    style={
                      bannerIsRework
                        ? {
                            background:
                              "color-mix(in srgb, var(--status-warning) 10%, transparent)",
                            border:
                              "0.5px solid color-mix(in srgb, var(--status-warning) 30%, transparent)",
                            color: "var(--status-warning)",
                          }
                        : {
                            background:
                              "color-mix(in srgb, var(--status-danger) 9%, transparent)",
                            border:
                              "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                            color: "var(--status-danger)",
                          }
                    }
                  >
                    {bannerIsRework ? (
                      <AlertTriangle size={14} strokeWidth={2} className="mt-0.5 shrink-0" />
                    ) : (
                      <AlertCircle size={14} strokeWidth={2} className="mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                      <span className="mr-1.5 font-medium">
                        {bannerIsRework ? "退回 / 返工原因：" : "失败原因："}
                      </span>
                      {bannerMessage}
                    </div>
                  </div>
                ) : null}

                {/* Full Stage Output / Summary */}
                <section className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                      阶段输出与摘要
                    </span>
                    {primaryOutputText ? (
                      <button
                        type="button"
                        onClick={handleCopyOutput}
                        className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          background: "var(--bg-elevated)",
                          color: copiedOutput ? "var(--status-online)" : "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {copiedOutput ? (
                          <Check size={11} strokeWidth={2.2} />
                        ) : (
                          <Copy size={11} strokeWidth={1.8} />
                        )}
                        <span>{copiedOutput ? "已复制" : "复制"}</span>
                      </button>
                    ) : null}
                  </div>

                  {primaryOutputText ? (
                    <div
                      className="max-h-[300px] overflow-y-auto rounded-[12px] px-3.5 py-3 text-[12.5px] leading-[1.65] whitespace-pre-wrap break-words text-[var(--ink-primary)]"
                      style={{
                        background: "var(--bg-panel)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {primaryOutputText}
                    </div>
                  ) : selectedStage.status === "running" ? (
                    <div
                      className="flex items-center gap-2 rounded-[12px] px-3.5 py-4 text-[12px] text-[var(--ink-tertiary)]"
                      style={{
                        background: "var(--bg-panel)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <span
                        className="tp-mission-pulse h-[6.5px] w-[6.5px] rounded-full"
                        style={{ background: "var(--accent)" }}
                      />
                      <span>该阶段正在执行中，输出将随进度实时同步…</span>
                    </div>
                  ) : (
                    <div
                      className="rounded-[12px] px-3.5 py-4 text-[12px] text-[var(--ink-muted)]"
                      style={{
                        background: "var(--bg-panel)",
                        border: "0.5px dashed var(--edge-hairline)",
                      }}
                    >
                      {selectedStage.status === "pending"
                        ? "该阶段尚未开始执行"
                        : "该阶段暂无额外输出文本"}
                    </div>
                  )}
                </section>

                {/* Stage Instruction / Prompt (when present and distinct from output) */}
                {selectedStage.prompt && selectedStage.prompt !== primaryOutputText ? (
                  <section className="flex flex-col gap-1.5">
                    <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">
                      阶段指令
                    </span>
                    <div
                      className="max-h-[140px] overflow-y-auto rounded-[10px] px-3 py-2 text-[11.5px] leading-[1.55] whitespace-pre-wrap break-words text-[var(--ink-secondary)]"
                      style={{
                        background: "var(--bg-card)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {selectedStage.prompt}
                    </div>
                  </section>
                ) : null}

                {/* Tool Execution Log */}
                {stageToolLines.length > 0 ? (
                  <section className="flex flex-col gap-1.5">
                    <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)]">
                      <Terminal size={12} strokeWidth={1.8} />
                      <span>工具调用记录 ({stageToolLines.length})</span>
                    </span>
                    <div
                      className="flex max-h-[160px] flex-col gap-1 overflow-y-auto rounded-[10px] px-3 py-2"
                      style={{
                        background: "var(--bg-panel)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {stageToolLines.map((line, i) => (
                        <div
                          key={`${i}-${line.slice(0, 24)}`}
                          className="font-mono text-[11px] leading-[1.5] break-all text-[var(--ink-secondary)]"
                        >
                          {line}
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                {/* Produced / Modified Files */}
                {task.files.length > 0 ? (
                  <section className="flex flex-col gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                      产出与修改文件 ({task.files.length})
                    </span>
                    <div className="flex flex-col gap-1.5">
                      {task.files.map((file) => {
                        const revealPath = file.localPath || file.path;
                        const canReveal = Boolean(revealPath && canRevealNative);
                        return (
                          <div
                            key={file.id}
                            className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
                            style={{
                              background: "var(--bg-panel)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <FileText
                                size={13.5}
                                strokeWidth={1.8}
                                className="shrink-0 text-[var(--ink-tertiary)]"
                              />
                              <div className="flex min-w-0 flex-col">
                                <span
                                  className="truncate text-[12px] font-medium text-[var(--ink-primary)]"
                                  title={file.name}
                                >
                                  {file.name}
                                </span>
                                {revealPath ? (
                                  <span
                                    className="truncate font-mono text-[10px] text-[var(--ink-muted)]"
                                    title={revealPath}
                                  >
                                    {revealPath}
                                  </span>
                                ) : null}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              {onPreviewFile ? (
                                <button
                                  type="button"
                                  onClick={() => onPreviewFile(file, task)}
                                  className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{
                                    background: "var(--bg-elevated)",
                                    color: "var(--ink-secondary)",
                                    border: "0.5px solid var(--edge-hairline)",
                                  }}
                                >
                                  <Eye size={11.5} strokeWidth={1.8} />
                                  <span>预览</span>
                                </button>
                              ) : null}

                              {canReveal && revealPath ? (
                                <button
                                  type="button"
                                  onClick={() => handleRevealFile(revealPath)}
                                  title="在访达中显示"
                                  className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{
                                    background: "var(--bg-elevated)",
                                    color: "var(--ink-secondary)",
                                    border: "0.5px solid var(--edge-hairline)",
                                  }}
                                >
                                  <FolderOpen size={11.5} strokeWidth={1.8} />
                                  <span>访达</span>
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : null}
              </>
            ) : null}
          </main>
        </div>
      </div>
    </div>,
    document.body,
  );
}
