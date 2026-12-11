import {
  detectModelFamily,
  type Bot,
  type ChatAttachment,
  type LiveTaskCardPayload,
  type ModelFamily,
  type ProposedWorkflowStepSpec,
  type ReviewDiffItem,
} from "@3pace/shared";
import { BotAvatar, botInk } from "@3pace/ui";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileText,
  GitBranch,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Undo2,
  UserPlus,
  X,
} from "lucide-react";
import type { CSSProperties } from "react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { copyItemsToSystemClipboard, desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { resolveAttachmentUrl } from "./ComposerAttachmentBar.tsx";
import { ModelBrandIcon } from "./ComposerControls.tsx";
import { buildLiveModelOptions, formatModelLabel } from "./modelHelpers.ts";

/* -------------------------------------------------------------------------- */
/* Real Workspace AI Members, Models (with Brand Logos), and Skills           */
/* -------------------------------------------------------------------------- */

interface MemberOption {
  id: string;
  name: string;
  source: "本群" | "其他群";
  badge?: string;
  bot?: Bot;
  defaultModel?: string;
  defaultModelId?: string;
}

interface LiveModelCatalogItem {
  id: string;
  label: string;
  family: ModelFamily;
  engine: string;
  tag?: string;
}

interface LiveSkillCatalogItem {
  id: string;
  name: string;
  desc: string;
}

const FALLBACK_MODEL_CATALOG: ReadonlyArray<LiveModelCatalogItem> = [
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", family: "gemini", engine: "gemini", tag: "主力" },
  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", family: "claude", engine: "claude", tag: "代码" },
  { id: "claude-opus-4-6", label: "Claude Opus 4.6", family: "claude", engine: "claude", tag: "深度" },
  { id: "gpt-5.4", label: "GPT 5.4", family: "gpt", engine: "codex", tag: "通用" },
  { id: "gemini-4-flash", label: "Gemini 4 Flash", family: "gemini", engine: "gemini", tag: "极速" },
];

function inferEngineFromFamily(family: ModelFamily): string {
  if (family === "claude") return "claude";
  if (family === "gpt") return "codex";
  if (family === "grok") return "grok";
  return "gemini";
}

function resolveModelBrand(
  labelOrId: string,
  catalog?: ReadonlyArray<LiveModelCatalogItem>,
): { family: ModelFamily; engine: string; id: string } {
  const normalized = labelOrId.trim().toLowerCase();
  const list = catalog && catalog.length > 0 ? catalog : FALLBACK_MODEL_CATALOG;
  const found = list.find(
    (m) => m.id.toLowerCase() === normalized || m.label.toLowerCase() === normalized,
  );
  if (found) return { family: found.family, engine: found.engine, id: found.id };

  const fallbackFound = FALLBACK_MODEL_CATALOG.find(
    (m) => m.id.toLowerCase() === normalized || m.label.toLowerCase() === normalized,
  );
  if (fallbackFound) {
    return { family: fallbackFound.family, engine: fallbackFound.engine, id: fallbackFound.id };
  }

  const family: ModelFamily = detectModelFamily(labelOrId);
  return { family, engine: inferEngineFromFamily(family), id: labelOrId };
}

const EFFORT_LEVELS = ["low", "medium", "high"] as const;
type EffortLevel = (typeof EFFORT_LEVELS)[number];

function normalizeEffortLevel(raw?: string | null): EffortLevel {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "off" || v === "minimal" || v === "low") return "low";
  if (v === "high" || v === "xhigh" || v === "max") return "high";
  return "medium";
}

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const remSec = totalSec % 60;
  if (hrs > 0) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

function formatClockElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatShortTimestamp(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/* -------------------------------------------------------------------------- */
/* Pure-White In-Bubble Workflow Types                                        */
/* -------------------------------------------------------------------------- */

export type StepStatus = "done" | "running" | "waiting_approval" | "paused" | "timeout" | "pending";
export type BubblePhase =
  | "proposed"
  | "running"
  | "waiting_approval"
  | "paused"
  | "timeout"
  | "completed"
  | "rejected";

export interface SubtaskItem {
  id: string;
  title: string;
  status: "done" | "running" | "paused" | "timeout" | "pending";
  detail?: string;
}

export interface BubbleFlowNode {
  id: string;
  kind: "spec" | "execute" | "converge" | "verify";
  title: string;
  modeTag: string;
  who: string;
  assigneeBotId?: string | null;
  isTemp?: boolean;
  model: string;
  modelId?: string;
  followMemberModel?: boolean;
  effort: EffortLevel;
  skills?: string[];
  prompt?: string;
  needsConfirm?: boolean;
  status: StepStatus;
  startedAt?: number;
  elapsed?: string;
  lockedBlind?: boolean;
  failLoopTag?: string;
  approvalSummary?: string;
  errorDetail?: string;
  subtasks: SubtaskItem[];
}

export type BubbleFlowStage =
  | { type: "single"; node: BubbleFlowNode }
  | { type: "branch"; label: string; isBlind?: boolean; lanes: BubbleFlowNode[] };

export interface BubbleWorkflowSpec {
  id: string;
  sectionTag: string;
  title: string;
  timestamp: string;
  elapsed?: string;
  phase: BubblePhase;
  leadText?: string;
  deliveryText?: string;
  stages: BubbleFlowStage[];
}

export interface UnifiedWorkflowBubbleCardProps {
  card: LiveTaskCardPayload;
  bot?: Bot;
  leadText?: string;
  onRefresh?: () => Promise<void>;
  onStop?: () => void;
  canApprove?: boolean;
  approverOwnerName?: string;
  reviewDiffs?: ReviewDiffItem[];
  attachments?: ChatAttachment[];
  onPreviewDiff?: (rev: ReviewDiffItem) => void;
  onResolveReview?: (id: string, decision: "accepted" | "reverted") => void;
  onOpenAttachment?: (att: ChatAttachment) => void;
}

/* -------------------------------------------------------------------------- */
/* Pure Adapter: LiveTaskCardPayload -> BubbleWorkflowSpec                    */
/* -------------------------------------------------------------------------- */

function mapCardPhaseToBubblePhase(card: LiveTaskCardPayload): BubblePhase {
  if (card.approvalGate?.status === "waiting") return "waiting_approval";
  switch (card.phase) {
    case "proposed":
      return "proposed";
    case "dispatching":
    case "running":
    case "summarizing":
      return "running";
    case "awaiting_approval":
      return "waiting_approval";
    case "completed":
      return "completed";
    case "cancelled":
      return "rejected";
    default:
      return (card.phase as string) === "failed" ? "rejected" : "running";
  }
}

function mapBackendItemStatus(
  status: "pending" | "running" | "claimed" | "done" | "blocked" | "failed" | "idle" | undefined,
  bubblePhase: BubblePhase,
): StepStatus {
  if (bubblePhase === "proposed") return "pending";
  if (status === "done") return "done";
  if (status === "running" || status === "claimed") return "running";
  if (status === "failed") return "timeout";
  if (status === "blocked") return "paused";
  return "pending";
}

function mapToolCallsToSubtasks(
  toolCalls?: Array<{ id: string; name: string; summary?: string; status: "running" | "done" }>,
): SubtaskItem[] {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) return [];
  return toolCalls.map((tc, idx) => ({
    id: tc.id || `tc_${idx}`,
    title: (tc.summary ?? "").trim() || tc.name,
    detail: (tc.summary ?? "").trim() ? tc.name : undefined,
    status: tc.status === "done" ? "done" : "running",
  }));
}

function isGateOrNotifyStep(step?: ProposedWorkflowStepSpec): boolean {
  if (!step) return false;
  const k = (step.nodeKind ?? "").toLowerCase().trim();
  return k === "approval_gate" || k === "silent_notify";
}

function inferNodeKindFromTitle(title: string, idx: number, total: number): BubbleFlowNode["kind"] {
  if (/规格|设计|规划|方案|spec|plan|design/i.test(title)) return "spec";
  if (/验收|评审|审查|测试|verify|review|test/i.test(title)) return "verify";
  if (/汇总|收敛|合并|summary|converge/i.test(title) && idx === total - 1 && total > 1) {
    return "converge";
  }
  return "execute";
}

function resolveBotByRef(
  bots: Bot[],
  botId?: string | null,
  botName?: string | null,
): Bot | undefined {
  if (botId) {
    const byId = bots.find((b) => b.id === botId);
    if (byId) return byId;
  }
  const clean = (botName ?? "").replace(/^@/, "").trim().toLowerCase();
  if (clean) {
    return bots.find((b) => b.name.trim().toLowerCase() === clean);
  }
  return undefined;
}

export function liveTaskCardToBubbleSpec(
  card: LiveTaskCardPayload,
  bots: Bot[],
  leadBot?: Bot,
): BubbleWorkflowSpec {
  const effectiveLeadBot = leadBot ?? resolveBotByRef(bots, card.leadBotId, null);
  const bubblePhase = mapCardPhaseToBubblePhase(card);
  const stages: BubbleFlowStage[] = [];

  const workers = card.workers ?? [];
  const rawSteps = card.steps ?? [];
  const proposedStepsAll = card.proposedWorkflow?.steps ?? [];
  const proposedSteps = proposedStepsAll.filter((s) => !isGateOrNotifyStep(s));
  const explicitApprovalSteps = proposedStepsAll.filter(
    (s) => (s.nodeKind ?? "").toLowerCase().trim() === "approval_gate",
  );

  // 1. Parallel / Blind workers
  if ((card.mode === "parallel" || card.mode === "blind") && workers.length > 0) {
    const isBlind = card.mode === "blind";
    const lanes: BubbleFlowNode[] = workers.map((w, idx) => {
      const matchedBot = resolveBotByRef(bots, null, w.role);
      const isTemp = !matchedBot;
      const elapsed =
        w.startedAt != null && w.completedAt != null
          ? formatDurationMs(w.completedAt - w.startedAt)
          : undefined;
      const subtasks = mapToolCallsToSubtasks(w.toolCalls);
      if (subtasks.length === 0 && w.summary?.trim()) {
        subtasks.push({
          id: `${w.id}_summary`,
          title: w.summary.trim(),
          status: w.status === "done" ? "done" : w.status === "failed" ? "timeout" : "running",
        });
      }
      return {
        id: w.id || `worker_${idx + 1}`,
        kind: "execute",
        title: w.role || `支线 ${idx + 1}`,
        modeTag: isBlind ? "盲选对比" : "并行执行",
        who: matchedBot?.name || w.role || "临时工",
        assigneeBotId: matchedBot?.id ?? null,
        isTemp,
        model: w.model ? formatModelLabel(w.model) : "默认模型",
        modelId: w.model || undefined,
        followMemberModel: false,
        effort: normalizeEffortLevel(w.effortLevel),
        prompt: w.task || undefined,
        status: mapBackendItemStatus(w.status, bubblePhase),
        startedAt: w.startedAt,
        elapsed,
        errorDetail: w.status === "failed" ? w.summary || w.output || undefined : undefined,
        subtasks,
      };
    });

    stages.push({
      type: "branch",
      label: isBlind ? `盲选 · ${lanes.length} 路` : `并行 · ${lanes.length} 路`,
      isBlind,
      lanes,
    });
  } else if (card.mode === "self_claim" && card.claimPool) {
    // 2. Self-claim pool
    const claimTasks = card.claimPool.tasks ?? [];
    const claimWorkers = card.claimPool.workers ?? [];
    const nodes: BubbleFlowNode[] = claimTasks.map((t, idx) => {
      const worker = claimWorkers.find((w) => w.id === t.claimedByWorkerId);
      const rawModel = worker?.model || effectiveLeadBot?.model || "";
      const elapsed =
        t.startedAt != null && t.completedAt != null
          ? formatDurationMs(t.completedAt - t.startedAt)
          : undefined;
      const subtasks: SubtaskItem[] = t.summary?.trim()
        ? [
            {
              id: `${t.id}_sum`,
              title: t.summary.trim(),
              status: t.status === "done" ? "done" : t.status === "failed" ? "timeout" : "running",
            },
          ]
        : [];
      return {
        id: t.id || `claim_${idx + 1}`,
        kind: "execute",
        title: t.title || `任务 ${idx + 1}`,
        modeTag: t.claimedByLabel ? "已认领" : "待认领",
        who: t.claimedByLabel || worker?.role || "临时工",
        isTemp: true,
        model: rawModel ? formatModelLabel(rawModel) : "默认模型",
        modelId: rawModel || undefined,
        effort: normalizeEffortLevel(worker?.effortLevel),
        prompt: t.prompt || undefined,
        status: mapBackendItemStatus(t.status, bubblePhase),
        startedAt: t.startedAt,
        elapsed,
        errorDetail: t.status === "failed" ? t.summary || t.output || undefined : undefined,
        subtasks,
      };
    });

    if (nodes.length > 1) {
      stages.push({
        type: "branch",
        label: `自领任务 · ${nodes.length} 项`,
        lanes: nodes,
      });
    } else if (nodes.length === 1) {
      stages.push({ type: "single", node: nodes[0]! });
    }
  } else {
    // 3. Steps from card.steps and/or card.proposedWorkflow.steps
    const totalCount = Math.max(rawSteps.length, proposedSteps.length);
    const mappedNodes: BubbleFlowNode[] = [];

    for (let idx = 0; idx < totalCount; idx++) {
      const cs = rawSteps[idx];
      const ps =
        (cs?.id ? proposedSteps.find((s) => s.id === cs.id) : undefined) ?? proposedSteps[idx];
      const stepId = cs?.id || ps?.id || `step_${idx + 1}`;
      const title = (cs?.title || ps?.title || `步骤 ${idx + 1}`).trim();

      const assigneeKind = cs?.assigneeKind ?? ps?.assigneeKind;
      const assigneeBotId = cs?.assigneeBotId ?? ps?.targetBotId ?? null;
      const rawAssigneeName = (
        cs?.assigneeName ||
        ps?.assigneeName ||
        ps?.targetBotName ||
        ps?.role ||
        ""
      )
        .replace(/^@/, "")
        .trim();

      const matchedBot =
        assigneeKind === "temp_worker"
          ? undefined
          : (resolveBotByRef(bots, assigneeBotId, rawAssigneeName) ??
            (!rawAssigneeName && !assigneeKind ? effectiveLeadBot : undefined));

      const isTemp = assigneeKind === "temp_worker" || (!matchedBot && Boolean(rawAssigneeName));
      const who = isTemp
        ? rawAssigneeName || "临时工"
        : matchedBot?.name || rawAssigneeName || effectiveLeadBot?.name || "执行者";

      const rawModel = (
        cs?.model ||
        ps?.model ||
        matchedBot?.model ||
        effectiveLeadBot?.model ||
        ""
      ).trim();

      const promptText = (
        cs?.description ||
        cs?.prompt ||
        ps?.description ||
        ps?.instruction ||
        ""
      ).trim();

      const elapsed =
        cs?.startedAt != null && cs?.completedAt != null
          ? formatDurationMs(cs.completedAt - cs.startedAt)
          : undefined;

      const modeTag =
        card.proposedWorkflow?.executeMode === "tdd"
          ? "TDD"
          : ps?.nodeKind === "script"
            ? "脚本"
            : ps?.nodeKind === "miniapp"
              ? "应用"
              : card.proposedWorkflow?.mode === "blind_arena"
                ? "盲选"
                : "执行";

      mappedNodes.push({
        id: stepId,
        kind: inferNodeKindFromTitle(title, idx, totalCount),
        title,
        modeTag,
        who,
        assigneeBotId: matchedBot?.id ?? assigneeBotId ?? null,
        isTemp,
        model: rawModel ? formatModelLabel(rawModel) : "默认模型",
        modelId: rawModel || undefined,
        followMemberModel: !isTemp && !cs?.model && !ps?.model,
        effort: normalizeEffortLevel(cs?.effort ?? ps?.effort),
        skills: ps?.skills && ps.skills.length > 0 ? [...ps.skills] : undefined,
        prompt: promptText && promptText !== title ? promptText : undefined,
        status: mapBackendItemStatus(cs?.status, bubblePhase),
        startedAt: cs?.startedAt,
        elapsed,
        subtasks: mapToolCallsToSubtasks(cs?.toolCalls),
      });
    }

    const proposedMode = card.proposedWorkflow?.mode;
    const isProposedParallel =
      (proposedMode === "parallel" ||
        proposedMode === "blind_arena" ||
        proposedMode === "multi_bot") &&
      mappedNodes.length > 1;

    if (isProposedParallel) {
      const isBlind = proposedMode === "blind_arena";
      stages.push({
        type: "branch",
        label: isBlind ? `盲选 · ${mappedNodes.length} 路` : `并行 · ${mappedNodes.length} 路`,
        isBlind,
        lanes: mappedNodes,
      });
    } else {
      for (const n of mappedNodes) {
        stages.push({ type: "single", node: n });
      }
    }
  }

  // Fallback node if no workers / claimPool / steps were present
  if (stages.length === 0) {
    const rawModel = effectiveLeadBot?.model ?? "";
    stages.push({
      type: "single",
      node: {
        id: `${card.taskLineId}_main`,
        kind: "execute",
        title: card.title || "执行任务",
        modeTag: "执行",
        who: effectiveLeadBot?.name || "执行者",
        assigneeBotId: effectiveLeadBot?.id ?? null,
        isTemp: !effectiveLeadBot,
        model: rawModel ? formatModelLabel(rawModel) : "默认模型",
        modelId: rawModel || undefined,
        followMemberModel: Boolean(effectiveLeadBot),
        effort: normalizeEffortLevel(effectiveLeadBot?.effortLevel),
        prompt: card.scopeSummary || card.proposedWorkflow?.summary || undefined,
        status:
          bubblePhase === "completed"
            ? "done"
            : bubblePhase === "running"
              ? "running"
              : "pending",
        startedAt: card.startedAt,
        subtasks: [],
      },
    });
  }

  // 4. Append verify / approval gate stage when reviewGate or approvalGate is active
  const revGate = card.reviewGate;
  const appGate = card.approvalGate;
  const hasReviewGate = Boolean(
    (revGate && revGate.mode !== "none") || card.proposedWorkflow?.verifyMode,
  );
  const hasApprovalGate = Boolean(
    appGate?.required ||
      appGate?.status === "waiting" ||
      card.proposedWorkflow?.approvalRequired ||
      explicitApprovalSteps.length > 0,
  );

  if (hasReviewGate || hasApprovalGate) {
    const isIndependent =
      revGate?.mode === "independent" || card.proposedWorkflow?.verifyMode === "independent";
    const rawReviewerName = (
      revGate?.reviewerName ||
      card.proposedWorkflow?.verifyBotName ||
      ""
    )
      .replace(/^@/, "")
      .trim();
    const reviewerBot = resolveBotByRef(bots, revGate?.reviewerBotId, rawReviewerName);
    const reviewerModelRaw = (
      revGate?.reviewerModel ||
      card.proposedWorkflow?.verifyModel ||
      reviewerBot?.model ||
      effectiveLeadBot?.model ||
      ""
    ).trim();

    const who =
      rawReviewerName ||
      reviewerBot?.name ||
      (reviewerModelRaw && isIndependent ? formatModelLabel(reviewerModelRaw) : "") ||
      (isIndependent ? "独立验收" : "执行者自检");

    const maxRetries =
      typeof revGate?.maxRetries === "number"
        ? revGate.maxRetries
        : typeof card.proposedWorkflow?.maxRetries === "number"
          ? card.proposedWorkflow.maxRetries
          : 0;
    const retryCount = revGate?.retryCount ?? 0;

    const failLoopTag =
      retryCount > 0 && maxRetries > 0
        ? `已返工 ${retryCount}/${maxRetries}`
        : maxRetries > 0
          ? `退回上限 ${maxRetries} 次`
          : undefined;

    let verifyStatus: StepStatus = "pending";
    if (appGate?.status === "waiting" || (bubblePhase === "waiting_approval" && hasApprovalGate)) {
      verifyStatus = "waiting_approval";
    } else if (revGate?.status === "running") {
      verifyStatus = "running";
    } else if (
      revGate?.status === "passed" ||
      appGate?.status === "approved" ||
      bubblePhase === "completed"
    ) {
      verifyStatus = "done";
    } else if (revGate?.status === "failed") {
      verifyStatus = "timeout";
    } else {
      verifyStatus = "pending";
    }

    const approvalSummary =
      appGate?.label?.trim() ||
      card.proposedWorkflow?.approvalPrompt?.trim() ||
      revGate?.summary?.trim() ||
      (verifyStatus === "waiting_approval" ? "执行与验收已完成，等待你确认并交付" : undefined);

    const verifySubtasks: SubtaskItem[] =
      revGate?.summary?.trim() && verifyStatus !== "waiting_approval"
        ? [
            {
              id: `${card.taskLineId}_verify_summary`,
              title: revGate.summary.trim(),
              status: verifyStatus === "done" ? "done" : verifyStatus === "timeout" ? "timeout" : "running",
            },
          ]
        : [];

    stages.push({
      type: "single",
      node: {
        id: `${card.taskLineId}_verify`,
        kind: "verify",
        title: hasReviewGate ? (isIndependent ? "独立验收" : "自检确认") : "人工审批",
        modeTag: isIndependent ? "独立评审" : hasReviewGate ? "自检" : "审批放行",
        who,
        assigneeBotId: reviewerBot?.id ?? revGate?.reviewerBotId ?? null,
        isTemp: isIndependent && !reviewerBot,
        model: reviewerModelRaw ? formatModelLabel(reviewerModelRaw) : "默认模型",
        modelId: reviewerModelRaw || undefined,
        effort: "medium",
        needsConfirm: hasApprovalGate,
        lockedBlind: card.mode === "blind" || card.proposedWorkflow?.mode === "blind_arena",
        failLoopTag,
        approvalSummary,
        status: verifyStatus,
        subtasks: verifySubtasks,
      },
    });
  }

  const elapsedMs =
    card.startedAt > 0 && card.updatedAt >= card.startedAt
      ? card.updatedAt - card.startedAt
      : 0;

  return {
    id: card.taskLineId,
    sectionTag: card.mode,
    title: card.title || card.proposedWorkflow?.title || "工作流任务",
    timestamp: formatShortTimestamp(card.updatedAt || card.startedAt),
    elapsed: bubblePhase !== "proposed" && elapsedMs > 0 ? formatClockElapsed(elapsedMs) : undefined,
    phase: bubblePhase,
    leadText: card.scopeSummary || card.proposedWorkflow?.summary || undefined,
    stages,
  };
}

/* -------------------------------------------------------------------------- */
/* Real 3-Control Popover Bar (AI Members Only / Model+Logo / Skills)         */
/* -------------------------------------------------------------------------- */

function NodeConfigPopoverBar({
  node,
  members,
  modelCatalog,
  skillCatalog,
  onChange,
}: {
  node: BubbleFlowNode;
  members: MemberOption[];
  modelCatalog: ReadonlyArray<LiveModelCatalogItem>;
  skillCatalog: ReadonlyArray<LiveSkillCatalogItem>;
  onChange: (patch: Partial<BubbleFlowNode>) => void;
}) {
  const [openMenu, setOpenMenu] = useState<"member" | "model" | "skill" | null>(null);
  const [search, setSearch] = useState("");
  const [memberTab, setMemberTab] = useState<"本群" | "其他群">("本群");
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
        setSearch("");
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [openMenu]);

  const matchedMember = !node.isTemp ? members.find((m) => m.name === node.who) : undefined;
  const brand = resolveModelBrand(node.modelId || node.model, modelCatalog);

  const filteredMembers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return members.filter((m) => {
      if (!q) return m.source === memberTab;
      return (
        m.name.toLowerCase().includes(q) ||
        (m.badge ?? "").toLowerCase().includes(q) ||
        m.source.includes(q)
      );
    });
  }, [members, search, memberTab]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return skillCatalog;
    return skillCatalog.filter(
      (s) =>
        s.id.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.desc.toLowerCase().includes(q),
    );
  }, [search, skillCatalog]);

  const fallbackDefaultModel = modelCatalog[0]?.label ?? FALLBACK_MODEL_CATALOG[0]!.label;
  const fallbackDefaultModelId = modelCatalog[0]?.id ?? FALLBACK_MODEL_CATALOG[0]!.id;

  return (
    <div ref={wrapRef} className="relative flex flex-wrap items-center gap-1.5 pt-0.5">
      {/* 1. AI Member Picker Trigger */}
      <div className="relative">
        <button
          type="button"
          onClick={() => {
            setSearch("");
            setOpenMenu((cur) => (cur === "member" ? null : "member"));
          }}
          className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[7px] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          {matchedMember?.bot ? (
            <BotAvatar bot={matchedMember.bot} size={13} staticOnly />
          ) : (
            <UserPlus size={11} className="text-[var(--ink-tertiary)]" />
          )}
          <span className="max-w-[78px] truncate">{node.isTemp ? "临时工" : node.who}</span>
          <ChevronDown size={10.5} className="text-[var(--ink-muted)]" />
        </button>

        {openMenu === "member" ? (
          <div
            className="absolute left-0 top-[28px] z-50 flex w-[252px] flex-col overflow-hidden rounded-[12px] bg-white shadow-xl"
            style={{ border: "0.5px solid var(--edge-strong)" }}
          >
            <div
              className="flex items-center gap-1.5 px-2.5 py-1.5"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <Search size={11.5} className="shrink-0 text-zinc-400" />
              <input
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索本群或其他群 AI 成员…"
                className="w-full border-0 bg-transparent text-[11.5px] text-zinc-900 outline-none placeholder:text-zinc-400"
              />
            </div>

            <div className="p-1" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
              <button
                type="button"
                onClick={() => {
                  onChange({
                    isTemp: true,
                    who: "临时工",
                    assigneeBotId: null,
                    followMemberModel: false,
                  });
                  setOpenMenu(null);
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-[7px] border-0 px-2 py-1.5 text-left text-[11.5px] hover:bg-zinc-100"
                style={{ background: node.isTemp ? "rgba(13,13,13,0.05)" : "transparent" }}
              >
                <span className="inline-flex items-center gap-1.5 font-medium text-zinc-900">
                  <UserPlus size={12} className="text-zinc-500" />
                  <span>临时工</span>
                  <span className="text-[10px] font-normal text-zinc-400">独立会话</span>
                </span>
                {node.isTemp ? <Check size={11.5} className="text-zinc-900" /> : null}
              </button>
            </div>

            {!search.trim() ? (
              <div className="flex items-center gap-1 px-2 pt-1.5">
                {(["本群", "其他群"] as const).map((tab) => {
                  const cnt = members.filter((m) => m.source === tab).length;
                  if (cnt === 0) return null;
                  const active = memberTab === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setMemberTab(tab)}
                      className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-full border-0 px-2 text-[10px] font-medium"
                      style={{
                        background: active ? "#0D0D0D" : "rgba(13,13,13,0.05)",
                        color: active ? "#FFFFFF" : "#52525B",
                      }}
                    >
                      <span>{tab}</span>
                      <span className="opacity-65">{cnt}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            <div className="max-h-[168px] overflow-y-auto p-1">
              {filteredMembers.length > 0 ? (
                filteredMembers.map((m) => {
                  const active = !node.isTemp && node.who === m.name;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        onChange({
                          isTemp: false,
                          who: m.name,
                          assigneeBotId: m.id,
                          followMemberModel: true,
                          model: m.defaultModel ?? node.model,
                          modelId: m.defaultModelId ?? node.modelId,
                        });
                        setOpenMenu(null);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] border-0 px-2 py-1.5 text-left text-[11.5px] hover:bg-zinc-100"
                      style={{ background: active ? "rgba(13,13,13,0.05)" : "transparent" }}
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        {m.bot ? <BotAvatar bot={m.bot} size={15} staticOnly /> : null}
                        <span className="truncate font-medium text-zinc-900">{m.name}</span>
                        {m.badge ? (
                          <span className="shrink-0 rounded bg-zinc-100 px-1 text-[9.5px] text-zinc-500">
                            {m.badge}
                          </span>
                        ) : null}
                      </span>
                      {active ? <Check size={11.5} className="shrink-0 text-zinc-900" /> : null}
                    </button>
                  );
                })
              ) : (
                <div className="py-3 text-center text-[11px] text-zinc-400">无匹配 AI 成员</div>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* 2. Real Model + Native Brand Logo + Effort Picker */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu((cur) => (cur === "model" ? null : "model"))}
          className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          <ModelBrandIcon family={brand.family} model={brand.id} engine={brand.engine} size={12.5} />
          <span className="max-w-[144px] truncate">
            {node.followMemberModel && !node.isTemp ? `默认 · ${node.model}` : node.model}
          </span>
          <span className="text-[10px] text-[var(--ink-muted)]">· {node.effort}</span>
          <ChevronDown size={10.5} className="text-[var(--ink-muted)]" />
        </button>

        {openMenu === "model" ? (
          <div
            className="absolute left-0 top-[28px] z-50 flex w-[244px] flex-col overflow-hidden rounded-[12px] bg-white p-1.5 shadow-xl"
            style={{ border: "0.5px solid var(--edge-strong)" }}
          >
            {!node.isTemp ? (
              <button
                type="button"
                onClick={() => {
                  onChange({
                    followMemberModel: true,
                    model: matchedMember?.defaultModel ?? fallbackDefaultModel,
                    modelId: matchedMember?.defaultModelId ?? fallbackDefaultModelId,
                  });
                  setOpenMenu(null);
                }}
                className="mb-1 flex w-full cursor-pointer items-center justify-between rounded-[7px] border-0 px-2 py-1.5 text-left text-[11.5px] hover:bg-zinc-100"
                style={{ background: node.followMemberModel ? "rgba(13,13,13,0.05)" : "transparent" }}
              >
                <span className="font-medium text-zinc-800">跟随成员默认</span>
                {node.followMemberModel ? <Check size={11.5} /> : null}
              </button>
            ) : null}

            <div className="flex max-h-[192px] flex-col gap-0.5 overflow-y-auto">
              {modelCatalog.map((m) => {
                const active =
                  (!node.followMemberModel || node.isTemp) &&
                  (node.modelId === m.id || node.model === m.label);
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      onChange({ model: m.label, modelId: m.id, followMemberModel: false });
                      setOpenMenu(null);
                    }}
                    className="flex w-full cursor-pointer items-center justify-between rounded-[7px] border-0 px-2 py-1.5 text-left text-[11.5px] hover:bg-zinc-100"
                    style={{ background: active ? "rgba(13,13,13,0.05)" : "transparent" }}
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <ModelBrandIcon family={m.family} model={m.id} engine={m.engine} size={13} />
                      <span className="truncate font-medium text-zinc-900">{m.label}</span>
                      {m.tag ? (
                        <span className="shrink-0 rounded bg-zinc-100 px-1 text-[9.5px] text-zinc-500">
                          {m.tag}
                        </span>
                      ) : null}
                    </span>
                    {active ? <Check size={11.5} className="shrink-0" /> : null}
                  </button>
                );
              })}
            </div>

            <div
              className="mt-1.5 flex items-center justify-between gap-2 pt-1.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <span className="pl-1 text-[10px] font-medium text-zinc-400">思考强度</span>
              <div className="inline-flex rounded-full bg-zinc-100 p-0.5">
                {EFFORT_LEVELS.map((lv) => (
                  <button
                    key={lv}
                    type="button"
                    onClick={() => onChange({ effort: lv })}
                    className="h-5 cursor-pointer rounded-full border-0 px-2 text-[10px] font-medium"
                    style={{
                      background: node.effort === lv ? "#0D0D0D" : "transparent",
                      color: node.effort === lv ? "#FFFFFF" : "#52525B",
                    }}
                  >
                    {lv}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* 3. Selected Skill Tags + Searchable Skill Popover */}
      {(node.skills ?? []).map((sk) => (
        <span
          key={sk}
          className="inline-flex h-[24px] items-center gap-1 rounded-[7px] bg-zinc-100 px-2 text-[10.5px] font-medium text-zinc-700"
        >
          <span>{sk}</span>
          <button
            type="button"
            onClick={() => onChange({ skills: (node.skills ?? []).filter((x) => x !== sk) })}
            className="flex h-3.5 w-3.5 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-900"
          >
            <X size={9} />
          </button>
        </span>
      ))}

      {skillCatalog.length > 0 ? (
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setOpenMenu((cur) => (cur === "skill" ? null : "skill"));
            }}
            className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-0.5 rounded-[7px] bg-white px-2 text-[10.5px] font-medium text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
            style={{ border: "0.5px dashed var(--edge-strong)" }}
          >
            <Plus size={10} />
            <span>Skill</span>
          </button>

          {openMenu === "skill" ? (
            <div
              className="absolute left-0 top-[28px] z-50 flex w-[240px] flex-col overflow-hidden rounded-[12px] bg-white shadow-xl"
              style={{ border: "0.5px solid var(--edge-strong)" }}
            >
              <div
                className="flex items-center gap-1.5 px-2.5 py-1.5"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <Search size={11.5} className="shrink-0 text-zinc-400" />
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索空间 Skill…"
                  className="w-full border-0 bg-transparent text-[11.5px] text-zinc-900 outline-none placeholder:text-zinc-400"
                />
              </div>
              <div className="max-h-[176px] overflow-y-auto p-1">
                {filteredSkills.length > 0 ? (
                  filteredSkills.map((sk) => {
                    const active = (node.skills ?? []).includes(sk.id);
                    return (
                      <button
                        key={sk.id}
                        type="button"
                        onClick={() => {
                          const cur = node.skills ?? [];
                          onChange({
                            skills: active ? cur.filter((x) => x !== sk.id) : [...cur, sk.id],
                          });
                        }}
                        className="flex w-full cursor-pointer items-start justify-between gap-2 rounded-[7px] border-0 px-2 py-1.5 text-left hover:bg-zinc-100"
                        style={{ background: active ? "rgba(13,13,13,0.05)" : "transparent" }}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[11.5px] font-medium text-zinc-900">
                            {sk.name}
                          </div>
                          {sk.desc ? (
                            <div className="truncate text-[10px] text-zinc-400">{sk.desc}</div>
                          ) : null}
                        </div>
                        {active ? <Check size={11.5} className="mt-0.5 shrink-0 text-zinc-900" /> : null}
                      </button>
                    );
                  })
                ) : (
                  <div className="py-3 text-center text-[11px] text-zinc-400">无匹配 Skill</div>
                )}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 4. Optional Human Confirmation Toggle */}
      <button
        type="button"
        onClick={() => onChange({ needsConfirm: !node.needsConfirm })}
        className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[10.5px] font-medium transition-colors"
        style={{
          background: node.needsConfirm ? "rgba(194,122,18,0.1)" : "white",
          color: node.needsConfirm ? "#B45309" : "var(--ink-tertiary)",
          border: node.needsConfirm
            ? "0.5px solid rgba(194,122,18,0.35)"
            : "0.5px dashed var(--edge-strong)",
        }}
      >
        <ShieldCheck size={10} />
        <span>{node.needsConfirm ? "需确认" : "免确认"}</span>
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Pure-White In-Bubble Flow Components                                       */
/* -------------------------------------------------------------------------- */

function FlowArrow({ active }: { active?: boolean }) {
  return (
    <div className="flex justify-center py-0.5">
      <svg width="12" height="14" viewBox="0 0 12 14" className="overflow-visible">
        <line
          x1="6"
          y1="0"
          x2="6"
          y2="11"
          stroke={active ? "rgba(31,157,85,0.65)" : "rgba(13,13,13,0.16)"}
          strokeWidth="1.25"
        />
        <path
          d="M 3.2 8.2 L 6 11.4 L 8.8 8.2"
          fill="none"
          stroke={active ? "rgba(31,157,85,0.75)" : "rgba(13,13,13,0.24)"}
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function LightFlowNodeCard({
  node,
  phase,
  members,
  modelCatalog,
  skillCatalog,
  expanded,
  onToggle,
  onUpdateNode,
  onResume,
  onRestart,
  onRetry,
  onApproveGate,
  onRejectGate,
  canApprove = true,
  approverOwnerName,
  gateBusy = null,
  accentColor,
  nowMs,
  compact = false,
}: {
  node: BubbleFlowNode;
  phase: BubblePhase;
  members: MemberOption[];
  modelCatalog: ReadonlyArray<LiveModelCatalogItem>;
  skillCatalog: ReadonlyArray<LiveSkillCatalogItem>;
  expanded: boolean;
  onToggle: () => void;
  onUpdateNode?: (patch: Partial<BubbleFlowNode>) => void;
  onResume?: () => void;
  onRestart?: () => void;
  onRetry?: (switchModel?: boolean) => void;
  onApproveGate?: (note: string) => void;
  onRejectGate?: (note: string) => void;
  canApprove?: boolean;
  approverOwnerName?: string;
  gateBusy?: "approve" | "rework" | null;
  accentColor: string;
  nowMs: number;
  compact?: boolean;
}) {
  const [gateNote, setGateNote] = useState("");
  const [editingPaused, setEditingPaused] = useState(false);

  const isProposed = phase === "proposed";
  const isRun = node.status === "running";
  const isWaitingApproval = node.status === "waiting_approval";
  const isPaused = node.status === "paused";
  const isTimeout = node.status === "timeout";
  const isDone = node.status === "done";
  const isPending = node.status === "pending" && !isProposed;
  const isVerify = node.kind === "verify";
  const doneCount = node.subtasks.filter((s) => s.status === "done").length;
  const brand = resolveModelBrand(node.modelId || node.model, modelCatalog);

  const liveRunElapsed =
    isRun && node.startedAt
      ? formatDurationMs(Math.max(0, nowMs - node.startedAt))
      : node.elapsed;

  const borderStyle = isTimeout
    ? "1px solid rgba(217,58,58,0.55)"
    : isWaitingApproval
      ? "1px solid rgba(194,122,18,0.65)"
      : isPaused
        ? "1px solid rgba(13,13,13,0.28)"
        : isRun
          ? `1px solid color-mix(in srgb, ${accentColor} 65%, transparent)`
          : isVerify && node.lockedBlind
            ? "1px solid rgba(217,119,6,0.35)"
            : isDone
              ? "0.5px solid rgba(31,157,85,0.26)"
              : "0.5px solid var(--edge-strong)";

  const shadowStyle = isTimeout
    ? "0 0 0 2.5px rgba(217,58,58,0.1)"
    : isWaitingApproval
      ? "0 0 0 2.5px rgba(194,122,18,0.12)"
      : isRun
        ? `0 0 0 2.5px color-mix(in srgb, ${accentColor} 12%, transparent)`
        : "none";

  const hasExpandableBody =
    isProposed ||
    isWaitingApproval ||
    isPaused ||
    isTimeout ||
    node.subtasks.length > 0 ||
    Boolean(node.prompt);

  const retryModelOption = modelCatalog[0] ?? FALLBACK_MODEL_CATALOG[0]!;

  return (
    <div
      className="w-full rounded-[11px] bg-white transition-all"
      style={{
        opacity: isPending && !expanded ? 0.62 : 1,
        border: borderStyle,
        boxShadow: shadowStyle,
      }}
    >
      <button
        type="button"
        onClick={onToggle}
        className={`flex w-full cursor-pointer flex-col gap-1 rounded-[11px] border-0 bg-white text-left transition-colors hover:bg-[var(--bg-hover)] ${
          compact ? "px-2.5 py-1.5" : "px-3 py-2"
        }`}
      >
        <div className="flex w-full items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {isTimeout ? (
              <Clock size={12.5} className="shrink-0 text-rose-600" />
            ) : isPaused ? (
              <Pause size={12} className="shrink-0 text-zinc-600" />
            ) : isWaitingApproval ? (
              <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500 animate-pulse" />
            ) : isDone ? (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
                <Check size={10} strokeWidth={2.5} />
              </span>
            ) : isRun ? (
              <Loader2 size={13} className="shrink-0 animate-spin" style={{ color: accentColor }} />
            ) : isVerify ? (
              <span className="inline-block h-2.5 w-2.5 shrink-0 rotate-45 rounded-[2px] border border-zinc-400 bg-white" />
            ) : (
              <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-zinc-300 bg-white" />
            )}

            <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
              {node.title}
            </span>
            <span className="shrink-0 text-[10.5px] text-[var(--ink-tertiary)]">{node.modeTag}</span>
            {node.lockedBlind ? <Lock size={10} className="shrink-0 text-amber-600" /> : null}
            {isPaused ? (
              <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 text-[9.5px] font-medium text-zinc-700">
                已暂停
              </span>
            ) : isTimeout ? (
              <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[9.5px] font-medium text-rose-600">
                异常
              </span>
            ) : isWaitingApproval ? (
              <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-700">
                待你确认
              </span>
            ) : node.needsConfirm ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[9.5px] font-medium text-zinc-600">
                <ShieldCheck size={8.5} />
                需确认
              </span>
            ) : null}
            {node.failLoopTag ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-rose-50 px-1.5 py-0.5 text-[9.5px] font-medium text-rose-600">
                <RotateCcw size={8.5} />
                {node.failLoopTag}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-[var(--ink-muted)]">
            {!isProposed && node.subtasks.length > 0 && !expanded ? (
              <span className="tabular-nums text-[var(--ink-tertiary)]">
                {doneCount}/{node.subtasks.length}
              </span>
            ) : null}
            <span className="max-w-[64px] truncate font-medium text-[var(--ink-secondary)]">
              {node.isTemp ? "临时工" : node.who}
            </span>
            {isProposed ? (
              <span className="hidden items-center gap-1 text-[10px] text-[var(--ink-muted)] sm:inline-flex">
                <ModelBrandIcon family={brand.family} model={brand.id} engine={brand.engine} size={11} />
                <span className="max-w-[110px] truncate">{node.model}</span>
              </span>
            ) : isRun && liveRunElapsed ? (
              <span className="tabular-nums font-medium" style={{ color: accentColor }}>
                {liveRunElapsed}
              </span>
            ) : node.elapsed ? (
              <span className="tabular-nums">{node.elapsed}</span>
            ) : null}
            {hasExpandableBody ? (
              expanded ? (
                <ChevronDown size={11.5} />
              ) : (
                <ChevronRight size={11.5} />
              )
            ) : null}
          </div>
        </div>

        {isProposed && !expanded && (node.prompt || (node.skills && node.skills.length > 0)) ? (
          <div className="flex w-full items-center justify-between gap-2 pl-4">
            <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--ink-tertiary)]">
              {node.prompt}
            </span>
            {node.skills && node.skills.length > 0 ? (
              <div className="flex shrink-0 items-center gap-1">
                {node.skills.map((sk) => (
                  <span
                    key={sk}
                    className="rounded-full bg-zinc-100 px-1.5 py-0.5 text-[9.5px] font-medium text-zinc-600"
                  >
                    {sk}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </button>

      {/* Body A: Proposed-Phase Micro-Editor */}
      {expanded && isProposed ? (
        <div
          className="flex flex-col gap-2 px-3 pb-2.5 pt-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <textarea
            rows={2}
            value={node.prompt ?? ""}
            onChange={(e) => onUpdateNode?.({ prompt: e.target.value })}
            placeholder="输入发给该节点 AI 成员/临时工的具体指令…"
            className="w-full resize-none rounded-[8px] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11.5px] leading-[1.45] text-[var(--ink-primary)] outline-none focus:ring-1 focus:ring-zinc-900"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          />
          <NodeConfigPopoverBar
            node={node}
            members={members}
            modelCatalog={modelCatalog}
            skillCatalog={skillCatalog}
            onChange={(patch) => onUpdateNode?.(patch)}
          />
        </div>
      ) : null}

      {/* Body B: Paused Node */}
      {expanded && isPaused ? (
        <div
          className="flex flex-col gap-2 px-3 pb-2.5 pt-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          {node.subtasks.map((st) => (
            <div key={st.id} className="flex items-start gap-2 py-0.5">
              <div className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                {st.status === "done" ? (
                  <Check size={10.5} className="text-emerald-600" strokeWidth={2.5} />
                ) : st.status === "paused" ? (
                  <Pause size={10} className="text-zinc-500" />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-zinc-300" />
                )}
              </div>
              <div className="min-w-0 flex-1 text-[11.5px] text-[var(--ink-secondary)]">
                {st.title}
                {st.detail ? (
                  <div className="truncate font-mono text-[10px] text-[var(--ink-muted)]">{st.detail}</div>
                ) : null}
              </div>
            </div>
          ))}

          {editingPaused ? (
            <div className="flex flex-col gap-1.5 pt-1">
              <textarea
                rows={2}
                value={node.prompt ?? ""}
                onChange={(e) => onUpdateNode?.({ prompt: e.target.value })}
                placeholder="补充或修改接下来的执行指令…"
                className="w-full resize-none rounded-[8px] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11.5px] text-[var(--ink-primary)] outline-none"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              />
              <NodeConfigPopoverBar
                node={node}
                members={members}
                modelCatalog={modelCatalog}
                skillCatalog={skillCatalog}
                onChange={(patch) => onUpdateNode?.(patch)}
              />
            </div>
          ) : null}

          {onResume || onRestart ? (
            <div className="flex items-center justify-between gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setEditingPaused((v) => !v)}
                className="tp-press inline-flex h-[25px] cursor-pointer items-center gap-1 rounded-[7px] bg-white px-2 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <SlidersHorizontal size={10} />
                <span>{editingPaused ? "收起调整" : "改指令/换人"}</span>
              </button>
              <div className="flex items-center gap-1.5">
                {onRestart ? (
                  <button
                    type="button"
                    onClick={onRestart}
                    className="tp-press inline-flex h-[25px] cursor-pointer items-center gap-1 rounded-[7px] bg-white px-2 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <RotateCcw size={10} />
                    <span>重启</span>
                  </button>
                ) : null}
                {onResume ? (
                  <button
                    type="button"
                    onClick={onResume}
                    className="tp-press inline-flex h-[25px] cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-canvas)] hover:opacity-90"
                  >
                    <Play size={10} fill="currentColor" />
                    <span>继续</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Body C: Timeout / Failed Node */}
      {expanded && isTimeout ? (
        <div
          className="flex flex-col gap-2 px-3 pb-2.5 pt-2"
          style={{ borderTop: "0.5px solid rgba(217,58,58,0.18)" }}
        >
          <div
            className="flex items-start gap-2 rounded-[8px] px-2.5 py-2 text-[11.5px] text-rose-700"
            style={{ background: "#FEF2F2", border: "0.5px solid rgba(217,58,58,0.2)" }}
          >
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <div className="font-medium">该步骤执行异常或未通过</div>
              {node.errorDetail ? (
                <div className="mt-0.5 line-clamp-3 font-mono text-[10.5px] opacity-80">
                  {node.errorDetail}
                </div>
              ) : null}
            </div>
          </div>
          {onRetry ? (
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => onRetry(true)}
                className="tp-press inline-flex h-[25px] cursor-pointer items-center gap-1 rounded-[7px] bg-white px-2.5 text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]"
                style={{ border: "0.5px solid var(--edge-strong)" }}
              >
                <ModelBrandIcon
                  family={retryModelOption.family}
                  model={retryModelOption.id}
                  engine={retryModelOption.engine}
                  size={11.5}
                />
                <span>换模型重试</span>
              </button>
              <button
                type="button"
                onClick={() => onRetry(false)}
                className="tp-press inline-flex h-[25px] cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-canvas)] hover:opacity-90"
              >
                <RotateCcw size={10.5} />
                <span>重试本步</span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Body D: Waiting-Approval Gate */}
      {expanded && isWaitingApproval ? (
        <div
          className="flex flex-col gap-2 px-3 pb-2.5 pt-2"
          style={{ borderTop: "0.5px solid rgba(194,122,18,0.18)" }}
        >
          {node.approvalSummary ? (
            <div
              className="rounded-[8px] px-2.5 py-2 text-[11.5px] leading-[1.5] text-[var(--ink-primary)]"
              style={{ background: "#FFFBEB", border: "0.5px solid rgba(217,119,6,0.22)" }}
            >
              {node.approvalSummary}
            </div>
          ) : null}

          {!canApprove ? (
            <div className="text-[11.5px] text-[var(--ink-tertiary)]">
              等待 {approverOwnerName || "任务发起人"} 审批交付…
            </div>
          ) : (
            <>
              <input
                value={gateNote}
                disabled={gateBusy !== null}
                onChange={(e) => setGateNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && gateNote.trim()) {
                    e.preventDefault();
                    onRejectGate?.(gateNote);
                  }
                }}
                placeholder="补充意见或打回原因（选填）…"
                className="h-[28px] w-full rounded-[8px] bg-[var(--bg-panel)] px-2.5 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)] focus:ring-1 focus:ring-zinc-900 disabled:opacity-50"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              />

              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  disabled={gateBusy !== null}
                  onClick={() => onRejectGate?.(gateNote)}
                  className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] bg-white px-2.5 text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                  style={{ border: "0.5px solid rgba(220,38,38,0.25)" }}
                >
                  {gateBusy === "rework" ? (
                    <Loader2 size={10.5} className="animate-spin" />
                  ) : (
                    <RotateCcw size={10.5} />
                  )}
                  <span>打回重做</span>
                </button>
                <button
                  type="button"
                  disabled={gateBusy !== null}
                  onClick={() => onApproveGate?.(gateNote)}
                  className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-3 text-[11px] font-medium text-[var(--bg-canvas)] hover:opacity-90 disabled:opacity-50"
                >
                  {gateBusy === "approve" ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <Check size={11} />
                  )}
                  <span>{node.kind === "verify" ? "批准并交付" : "确认并继续"}</span>
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* Body E: Running / Done Subtasks (or prompt details when expanded) */}
      {expanded &&
      !isProposed &&
      !isWaitingApproval &&
      !isPaused &&
      !isTimeout &&
      (node.subtasks.length > 0 || node.prompt) ? (
        <div
          className="flex flex-col gap-1 px-3 pb-2.5 pt-1"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          {node.subtasks.length > 0 ? (
            node.subtasks.map((st) => (
              <div key={st.id} className="flex items-start gap-2 py-0.5">
                <div className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                  {st.status === "done" ? (
                    <Check size={10.5} className="text-emerald-600" strokeWidth={2.5} />
                  ) : st.status === "running" ? (
                    <Loader2 size={10.5} className="animate-spin" style={{ color: accentColor }} />
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-zinc-300" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div
                    className={`text-[11.5px] leading-[1.45] ${
                      st.status === "done"
                        ? "text-[var(--ink-tertiary)]"
                        : st.status === "running"
                          ? "font-medium text-[var(--ink-primary)]"
                          : "text-[var(--ink-muted)]"
                    }`}
                  >
                    {st.title}
                  </div>
                  {st.detail ? (
                    <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--ink-muted)]">
                      {st.detail}
                    </div>
                  ) : null}
                </div>
              </div>
            ))
          ) : node.prompt ? (
            <div className="py-1 text-[11.5px] leading-[1.45] text-[var(--ink-secondary)]">
              {node.prompt}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PureWhiteBubbleWorkflow({
  stages,
  phase,
  members,
  modelCatalog,
  skillCatalog,
  accentColor,
  nowMs,
  canApprove,
  approverOwnerName,
  gateBusy,
  onUpdateNode,
  onResume,
  onRestart,
  onRetry,
  onApproveGate,
  onRejectGate,
}: {
  stages: BubbleFlowStage[];
  phase: BubblePhase;
  members: MemberOption[];
  modelCatalog: ReadonlyArray<LiveModelCatalogItem>;
  skillCatalog: ReadonlyArray<LiveSkillCatalogItem>;
  accentColor: string;
  nowMs: number;
  canApprove?: boolean;
  approverOwnerName?: string;
  gateBusy?: "approve" | "rework" | null;
  onUpdateNode?: (nodeId: string, patch: Partial<BubbleFlowNode>) => void;
  onResume?: (nodeId: string) => void;
  onRestart?: () => void;
  onRetry?: (nodeId: string, switchModel?: boolean) => void;
  onApproveGate?: (nodeId: string, note: string) => void;
  onRejectGate?: (nodeId: string, note: string) => void;
}) {
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const st of stages) {
      const check = (n: BubbleFlowNode) =>
        n.status === "running" ||
        n.status === "waiting_approval" ||
        n.status === "paused" ||
        n.status === "timeout";
      if (st.type === "single") {
        init[st.node.id] = check(st.node);
      } else {
        for (const lane of st.lanes) {
          init[lane.id] = check(lane);
        }
      }
    }
    return init;
  });

  // Automatically expand any node that transitions into waiting_approval / running
  useEffect(() => {
    setExpandedMap((prev) => {
      let changed = false;
      const next = { ...prev };
      const ensureOpen = (n: BubbleFlowNode) => {
        if (
          (n.status === "waiting_approval" || n.status === "timeout") &&
          next[n.id] !== true
        ) {
          next[n.id] = true;
          changed = true;
        }
      };
      for (const st of stages) {
        if (st.type === "single") ensureOpen(st.node);
        else st.lanes.forEach(ensureOpen);
      }
      return changed ? next : prev;
    });
  }, [stages]);

  const toggleNode = (id: string) => {
    setExpandedMap((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="flex flex-col bg-white">
      {stages.map((stage, idx) => {
        const prevStage = idx > 0 ? stages[idx - 1] : null;
        const prevDone =
          prevStage?.type === "single"
            ? prevStage.node.status === "done"
            : prevStage?.lanes.every((l) => l.status === "done");

        return (
          <div key={idx} className="flex flex-col">
            {idx > 0 ? <FlowArrow active={prevDone} /> : null}

            {stage.type === "single" ? (
              <LightFlowNodeCard
                node={stage.node}
                phase={phase}
                members={members}
                modelCatalog={modelCatalog}
                skillCatalog={skillCatalog}
                expanded={Boolean(expandedMap[stage.node.id])}
                onToggle={() => toggleNode(stage.node.id)}
                onUpdateNode={(patch) => onUpdateNode?.(stage.node.id, patch)}
                onResume={onResume ? () => onResume(stage.node.id) : undefined}
                onRestart={onRestart}
                onRetry={onRetry ? (sw) => onRetry(stage.node.id, sw) : undefined}
                onApproveGate={(note) => onApproveGate?.(stage.node.id, note)}
                onRejectGate={(note) => onRejectGate?.(stage.node.id, note)}
                canApprove={canApprove}
                approverOwnerName={approverOwnerName}
                gateBusy={gateBusy}
                accentColor={accentColor}
                nowMs={nowMs}
              />
            ) : (
              <div
                className="relative flex flex-col gap-1.5 rounded-[12px] bg-white px-2 pb-2 pt-3"
                style={{
                  border: stage.isBlind
                    ? "1px dashed rgba(217,119,6,0.42)"
                    : "1px dashed rgba(13,13,13,0.14)",
                }}
              >
                <span
                  className="absolute -top-2 left-2.5 inline-flex h-4 items-center gap-1 rounded-full border bg-white px-1.5 text-[9.5px] font-medium"
                  style={{
                    borderColor: stage.isBlind ? "#F59E0B" : "rgba(13,13,13,0.12)",
                    color: stage.isBlind ? "#B45309" : "#52525B",
                  }}
                >
                  <GitBranch size={8.5} />
                  {stage.label}
                </span>
                <div className="flex flex-col gap-1.5">
                  {stage.lanes.map((lane) => (
                    <LightFlowNodeCard
                      key={lane.id}
                      node={lane}
                      phase={phase}
                      members={members}
                      modelCatalog={modelCatalog}
                      skillCatalog={skillCatalog}
                      expanded={Boolean(expandedMap[lane.id])}
                      onToggle={() => toggleNode(lane.id)}
                      onUpdateNode={(patch) => onUpdateNode?.(lane.id, patch)}
                      onResume={onResume ? () => onResume(lane.id) : undefined}
                      onRestart={onRestart}
                      onRetry={onRetry ? (sw) => onRetry(lane.id, sw) : undefined}
                      onApproveGate={(note) => onApproveGate?.(lane.id, note)}
                      onRejectGate={(note) => onRejectGate?.(lane.id, note)}
                      canApprove={canApprove}
                      approverOwnerName={approverOwnerName}
                      gateBusy={gateBusy}
                      accentColor={accentColor}
                      nowMs={nowMs}
                      compact
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Dual-Mode Delivery Components (ChangedFilesStrip + OfficeArtifactCard)     */
/* -------------------------------------------------------------------------- */

const OFFICE_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i;

export function isOfficeOrPdfAttachment(att: ChatAttachment): boolean {
  if (OFFICE_EXT_RE.test(att.name ?? "")) return true;
  const mime = (att.mimeType ?? "").toLowerCase();
  return (
    mime === "application/pdf" ||
    mime.includes("officedocument") ||
    mime.includes("msword") ||
    mime.includes("ms-excel") ||
    mime.includes("ms-powerpoint")
  );
}

export function isImageArtifactAttachment(att: ChatAttachment): boolean {
  if (att.kind === "image") return true;
  const mime = (att.mimeType ?? "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  return IMAGE_EXT_RE.test(att.name ?? "");
}

function stripFileExt(name: string): string {
  return (name ?? "").trim().replace(/\.[^.]+$/, "").toLowerCase();
}

export function isDeliveredInWorkflowCard(att: ChatAttachment): boolean {
  return isOfficeOrPdfAttachment(att) || isImageArtifactAttachment(att);
}

/**
 * Filter bot attachments for the unified bottom delivery bar:
 * - Drops companion preview images (PNG/JPG/WebP) when a same-stem document/PDF exists in the same message.
 * - Keeps Office/PDF/ZIP/files and standalone image deliveries.
 */
export function filterDeliverableBotAttachments(attachments: ChatAttachment[]): ChatAttachment[] {
  if (!attachments || attachments.length === 0) return [];
  const docStems = new Set<string>();
  for (const att of attachments) {
    if (!isImageArtifactAttachment(att)) {
      const stem = stripFileExt(att.name ?? "");
      if (stem) docStems.add(stem);
    }
  }
  return attachments.filter((att) => {
    if (isImageArtifactAttachment(att)) {
      const stem = stripFileExt(att.name ?? "");
      if (stem && docStems.has(stem)) return false;
    }
    return true;
  });
}

function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getArtifactKindMeta(att: ChatAttachment): {
  label: string;
  badgeClass: string;
} {
  const lower = (att.name ?? "").toLowerCase();
  const mime = (att.mimeType ?? "").toLowerCase();
  if (lower.endsWith(".pdf") || mime === "application/pdf") {
    return { label: "PDF", badgeClass: "bg-rose-50 text-rose-600" };
  }
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls") || mime.includes("spreadsheet") || mime.includes("excel")) {
    return { label: "XLSX", badgeClass: "bg-emerald-50 text-emerald-600" };
  }
  if (lower.endsWith(".pptx") || lower.endsWith(".ppt") || mime.includes("presentation") || mime.includes("powerpoint")) {
    return { label: "PPTX", badgeClass: "bg-amber-50 text-amber-600" };
  }
  return { label: "DOCX", badgeClass: "bg-sky-50 text-sky-600" };
}

function buildCompactDiffPreviewLines(rev: ReviewDiffItem): string[] {
  const lines: string[] = [];
  const beforeLines = (rev.beforeText ?? "").split("\n").filter((l) => l.length > 0);
  const afterLines = (rev.afterText ?? "").split("\n").filter((l) => l.length > 0);
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  for (const l of beforeLines) {
    if (!afterSet.has(l) && lines.length < 6) lines.push(`- ${l}`);
  }
  for (const l of afterLines) {
    if (!beforeSet.has(l) && lines.length < 12) lines.push(`+ ${l}`);
  }
  if (lines.length === 0 && rev.summary?.trim()) {
    lines.push(rev.summary.trim());
  }
  return lines;
}

function ChangedFilesStrip({
  diffs,
  isolated,
  defaultOpen = false,
  onPreviewDiff,
  onResolveReview,
}: {
  diffs: ReviewDiffItem[];
  isolated?: boolean;
  defaultOpen?: boolean;
  onPreviewDiff?: (rev: ReviewDiffItem) => void;
  onResolveReview?: (id: string, decision: "accepted" | "reverted") => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [activeDiffId, setActiveDiffId] = useState<string | null>(null);

  const totalAdd = diffs.reduce((s, d) => s + (d.status === "reverted" ? 0 : d.additions), 0);
  const totalDel = diffs.reduce((s, d) => s + (d.status === "reverted" ? 0 : d.deletions), 0);

  if (diffs.length === 0) return null;

  return (
    <div
      className="overflow-hidden rounded-[9px] bg-[var(--bg-elevated)]"
      style={{
        border: isolated
          ? "0.5px solid rgba(217,119,6,0.32)"
          : "0.5px solid var(--edge-hairline)",
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <FileCode2
            size={12.5}
            className={`shrink-0 ${isolated ? "text-amber-600" : "text-[var(--ink-secondary)]"}`}
          />
          <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
            {isolated
              ? `隔离分支 · ${diffs.length} 个待合并文件`
              : `已合并 · ${diffs.length} 个变更文件`}
          </span>
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums">
            <span className="text-emerald-600">+{totalAdd}</span>{" "}
            <span className="text-rose-500">-{totalDel}</span>
          </span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
          <span>{open ? "收起" : isolated ? "审阅 Diff" : "查看变更"}</span>
          {open ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
        </span>
      </button>

      {open ? (
        <div
          className="flex flex-col"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          {diffs.map((rev, idx) => {
            const isReverted = rev.status === "reverted";
            const isAdded = rev.existedBefore === false;
            const isExpanded = activeDiffId === rev.id;
            const displayPath = rev.localFilePath || rev.targetTitle;
            const displayName =
              rev.targetTitle ||
              (rev.localFilePath ? rev.localFilePath.split("/").pop() || rev.localFilePath : "未命名文件");
            const previewLines = isExpanded ? buildCompactDiffPreviewLines(rev) : [];

            return (
              <div
                key={rev.id}
                style={{ borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined }}
              >
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 hover:bg-[var(--bg-hover)]">
                  <button
                    type="button"
                    onClick={() => {
                      if (onPreviewDiff) {
                        onPreviewDiff(rev);
                      } else {
                        setActiveDiffId(isExpanded ? null : rev.id);
                      }
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
                  >
                    <span
                      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[9.5px] font-semibold ${
                        isReverted
                          ? "bg-zinc-100 text-zinc-400"
                          : isAdded
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-zinc-100 text-zinc-600"
                      }`}
                    >
                      {isAdded ? "A" : "M"}
                    </span>
                    <span
                      className={`truncate font-mono text-[11px] ${
                        isReverted ? "text-zinc-400 line-through" : "text-[var(--ink-primary)]"
                      }`}
                    >
                      {displayName}
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-[10px] tabular-nums">
                      <span className="text-emerald-600">+{rev.additions}</span>{" "}
                      <span className="text-rose-500">-{rev.deletions}</span>
                    </span>
                    {!isolated && onResolveReview ? (
                      isReverted ? (
                        <span className="text-[10px] text-[var(--ink-muted)]">已回滚</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onResolveReview(rev.id, "reverted")}
                          title="回滚此文件"
                          className="inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-[5px] bg-[var(--bg-card)] px-1.5 text-[10px] text-[var(--ink-secondary)] hover:bg-rose-50 hover:text-rose-600"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          <Undo2 size={9.5} />
                          <span>回滚</span>
                        </button>
                      )
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setActiveDiffId(isExpanded ? null : rev.id)}
                      className="flex h-4 w-4 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-[var(--ink-muted)]"
                    >
                      {isExpanded ? <ChevronDown size={10.5} /> : <ChevronRight size={10.5} />}
                    </button>
                  </div>
                </div>
                {isExpanded ? (
                  <div
                    className="mx-2.5 mb-2 overflow-x-auto rounded-[7px] px-2.5 py-1.5 font-mono text-[10.5px] leading-[1.55]"
                    style={{
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="mb-1 text-[9.5px] text-[var(--ink-muted)]">{displayPath}</div>
                    {previewLines.length > 0 ? (
                      previewLines.map((line, li) => (
                        <div
                          key={li}
                          className={`whitespace-pre ${
                            line.startsWith("+")
                              ? "text-emerald-700"
                              : line.startsWith("-")
                                ? "text-rose-600"
                                : "text-[var(--ink-secondary)]"
                          }`}
                        >
                          {line}
                        </div>
                      ))
                    ) : (
                      <div className="text-[var(--ink-muted)]">点击文件名查看完整 Diff</div>
                    )}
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

export function OfficeArtifactDeliveryCard({
  attachments,
  onOpenAttachment,
}: {
  attachments: ChatAttachment[];
  onOpenAttachment?: (att: ChatAttachment) => void;
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  if (attachments.length === 0) return null;

  const handleCopyFile = async (att: ChatAttachment, resolvedUrl: string) => {
    try {
      let ok = false;
      const clipRes = await copyItemsToSystemClipboard({
        attachmentIds: [att.id],
        fileUrls: att.url ? [att.url] : undefined,
      });
      if (clipRes.ok) {
        ok = true;
      } else if (window.threePace?.copyAttachmentToClipboard) {
        ok = await window.threePace.copyAttachmentToClipboard({
          localPath: att.localPath,
          url: resolvedUrl,
          name: att.name,
        });
      } else if (att.localPath && window.threePace?.copyFileToClipboard) {
        ok = await window.threePace.copyFileToClipboard(att.localPath);
      } else if (resolvedUrl || att.name) {
        await navigator.clipboard.writeText(att.localPath || resolvedUrl || att.name);
        ok = true;
      }
      if (ok) {
        setCopiedId(att.id);
        window.setTimeout(() => {
          setCopiedId((cur) => (cur === att.id ? null : cur));
        }, 1600);
      }
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      {attachments.map((att) => {
        const meta = getArtifactKindMeta(att);
        const sizeLabel = formatAttachmentBytes(att.sizeBytes);
        const resolvedUrl = att.url ? resolveAttachmentUrl(att.url) : "";
        const isCopied = copiedId === att.id;

        return (
          <div
            key={att.id}
            className="overflow-hidden rounded-[10px] bg-[var(--bg-elevated)]"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex items-center justify-between gap-2.5 px-3 py-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] ${meta.badgeClass}`}
                >
                  <FileText size={16} strokeWidth={1.8} />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                      {att.name}
                    </span>
                    <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--ink-secondary)]">
                      {meta.label}
                    </span>
                  </div>
                  {sizeLabel ? (
                    <div className="mt-0.5 text-[10.5px] text-[var(--ink-muted)]">
                      {sizeLabel}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenAttachment) {
                      onOpenAttachment(att);
                    } else if (resolvedUrl) {
                      window.open(resolvedUrl, "_blank", "noopener,noreferrer");
                    }
                  }}
                  className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-canvas)] hover:opacity-90"
                >
                  <Eye size={11} />
                  <span>预览</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyFile(att, resolvedUrl)}
                  title="复制文件到剪贴板"
                  className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] bg-[var(--bg-elevated)] px-2 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  {isCopied ? <Check size={11} className="text-emerald-600" /> : <Copy size={11} />}
                  <span>{isCopied ? "已复制" : "复制"}</span>
                </button>
                {resolvedUrl ? (
                  <a
                    href={resolvedUrl}
                    download={att.name}
                    title="下载到本地"
                    className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[7px] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <Download size={11.5} />
                  </a>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ImageArtifactDeliveryStrip({
  attachments,
  onOpenAttachment,
}: {
  attachments: ChatAttachment[];
  onOpenAttachment?: (att: ChatAttachment) => void;
}) {
  if (attachments.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-2">
      {attachments.map((att) => {
        const resolvedUrl = att.url ? resolveAttachmentUrl(att.url) : "";
        return (
          <div
            key={att.id}
            className="group relative overflow-hidden rounded-[10px] bg-[var(--bg-card)]"
            style={{ border: "0.5px solid var(--edge-hairline)", width: attachments.length === 1 ? 220 : 168 }}
          >
            <button
              type="button"
              onClick={() => {
                if (onOpenAttachment) {
                  onOpenAttachment(att);
                } else if (resolvedUrl) {
                  window.open(resolvedUrl, "_blank", "noopener,noreferrer");
                }
              }}
              className="block w-full cursor-pointer border-0 bg-transparent p-0 text-left"
              title={`预览 ${att.name}`}
            >
              <div className="relative aspect-[4/3] w-full overflow-hidden bg-[var(--bg-subtle)]">
                {resolvedUrl ? (
                  <img
                    src={resolvedUrl}
                    alt={att.name}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                ) : null}
              </div>
              <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5">
                <span className="truncate text-[11px] font-medium text-[var(--ink-primary)]">
                  {att.name}
                </span>
              </div>
            </button>
            {resolvedUrl ? (
              <a
                href={resolvedUrl}
                download={att.name}
                title="下载到本地"
                onClick={(e) => e.stopPropagation()}
                className="tp-press absolute right-1.5 top-1.5 inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[7px] bg-black/55 text-white opacity-0 backdrop-blur-sm transition-opacity hover:bg-black/75 group-hover:opacity-100"
              >
                <Download size={11.5} />
              </a>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Real Production UnifiedWorkflowBubbleCard                                  */
/* -------------------------------------------------------------------------- */

function buildProposedPatchFromStages(
  card: LiveTaskCardPayload,
  stages: BubbleFlowStage[],
): Record<string, unknown> {
  const allNodes: BubbleFlowNode[] = [];
  for (const st of stages) {
    if (st.type === "single") allNodes.push(st.node);
    else allNodes.push(...st.lanes);
  }

  const workNodes = allNodes.filter((n) => n.kind !== "verify");
  const verifyNode = allNodes.find((n) => n.kind === "verify");
  const anyNeedsConfirm = allNodes.some((n) => Boolean(n.needsConfirm));

  const steps = workNodes.map((n) => ({
    id: n.id,
    title: n.title,
    instruction: n.prompt?.trim() || undefined,
    prompt: n.prompt?.trim() || undefined,
    description: n.prompt?.trim() || undefined,
    assigneeKind: n.isTemp ? "temp_worker" : "bot",
    assigneeName: n.isTemp ? n.who || "临时工" : n.who,
    botId: n.isTemp ? undefined : (n.assigneeBotId ?? undefined),
    botName: n.isTemp ? undefined : n.who,
    targetBotId: n.isTemp ? undefined : (n.assigneeBotId ?? undefined),
    targetBotName: n.isTemp ? undefined : n.who,
    model: n.followMemberModel && !n.isTemp ? undefined : (n.modelId || n.model || undefined),
    effort: n.effort,
    skills: n.skills && n.skills.length > 0 ? [...n.skills] : undefined,
  }));

  return {
    title: card.title || card.proposedWorkflow?.title || "工作流任务",
    steps,
    approvalRequired: anyNeedsConfirm,
    ...(verifyNode
      ? {
          verifyModel: verifyNode.modelId || verifyNode.model || undefined,
          verifyBotName: verifyNode.isTemp ? undefined : verifyNode.who,
        }
      : {}),
  };
}

export const UnifiedWorkflowBubbleCard = memo(function UnifiedWorkflowBubbleCard({
  card,
  bot,
  leadText,
  onRefresh,
  onStop,
  canApprove = true,
  approverOwnerName,
  reviewDiffs,
  attachments,
  onPreviewDiff,
  onResolveReview,
  onOpenAttachment,
}: UnifiedWorkflowBubbleCardProps) {
  const { snapshot } = useAppState();
  const allBots = snapshot?.bots ?? [];
  const allGroups = snapshot?.groups ?? [];

  const resolvedLeadBot = useMemo(
    () => bot ?? resolveBotByRef(allBots, card.leadBotId, null),
    [bot, allBots, card.leadBotId],
  );

  const botAccentColor = useMemo(
    () =>
      botInk(
        resolvedLeadBot ?? {
          id: card.leadBotId || "workflow",
          name: "Workflow",
        },
      ),
    [resolvedLeadBot, card.leadBotId],
  );

  const accentStyle = useMemo(
    () => ({ "--tp-bot-accent": botAccentColor }) as CSSProperties,
    [botAccentColor],
  );

  // Real workspace AI members (本群 AI + 其他群 AI)
  const realAiMembers = useMemo<MemberOption[]>(() => {
    const seen = new Set<string>();
    const list: MemberOption[] = [];

    if (resolvedLeadBot?.name) {
      seen.add(resolvedLeadBot.id);
      list.push({
        id: resolvedLeadBot.id,
        name: resolvedLeadBot.name,
        source: "本群",
        bot: resolvedLeadBot,
        defaultModel: resolvedLeadBot.model ? formatModelLabel(resolvedLeadBot.model) : undefined,
        defaultModelId: resolvedLeadBot.model || undefined,
      });
    }

    for (const g of allGroups) {
      const ids = g.memberBotIds ?? [];
      const isSameGroup = resolvedLeadBot ? ids.includes(resolvedLeadBot.id) : false;
      for (const bid of ids) {
        if (seen.has(bid)) continue;
        const b = allBots.find((x) => x.id === bid);
        if (!b?.name) continue;
        seen.add(b.id);
        list.push({
          id: b.id,
          name: b.name,
          source: isSameGroup ? "本群" : "其他群",
          badge: isSameGroup ? undefined : g.name.slice(0, 6),
          bot: b,
          defaultModel: b.model ? formatModelLabel(b.model) : undefined,
          defaultModelId: b.model || undefined,
        });
      }
    }

    for (const b of allBots) {
      if (!b.name || seen.has(b.id)) continue;
      seen.add(b.id);
      list.push({
        id: b.id,
        name: b.name,
        source: "其他群",
        badge: "空间",
        bot: b,
        defaultModel: b.model ? formatModelLabel(b.model) : undefined,
        defaultModelId: b.model || undefined,
      });
    }

    return list;
  }, [resolvedLeadBot, allBots, allGroups]);

  // Real connected model options from snapshot
  const modelCatalog = useMemo<LiveModelCatalogItem[]>(() => {
    const seen = new Set<string>();
    const items: LiveModelCatalogItem[] = [];

    const liveOptions = buildLiveModelOptions([], snapshot?.models ?? []);
    for (const opt of liveOptions) {
      const k = opt.model.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      items.push({
        id: opt.model,
        label: opt.label,
        family: opt.family,
        engine: opt.engine,
        tag: opt.engineLabel,
      });
    }

    for (const m of snapshot?.models ?? []) {
      const id = m.model?.trim();
      if (!id) continue;
      const k = id.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      const family = detectModelFamily(id, m.engine);
      items.push({
        id,
        label: formatModelLabel(id, m.displayName),
        family,
        engine: m.engine || inferEngineFromFamily(family),
      });
    }

    for (const b of allBots) {
      const id = b.model?.trim();
      if (!id) continue;
      const k = id.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      const family = detectModelFamily(id, b.engine);
      items.push({
        id,
        label: formatModelLabel(id),
        family,
        engine: b.engine || inferEngineFromFamily(family),
      });
    }

    return items.length > 0 ? items : [...FALLBACK_MODEL_CATALOG];
  }, [snapshot?.models, allBots]);

  // Real enabled/installed skills from snapshot
  const skillCatalog = useMemo<LiveSkillCatalogItem[]>(() => {
    const raw = snapshot?.skills ?? [];
    const installed = raw.filter((s) => s.installed);
    const list = installed.length > 0 ? installed : raw;
    return list.map((s) => ({
      id: s.slug || s.id,
      name: s.name || s.slug || s.id,
      desc: s.description || "",
    }));
  }, [snapshot?.skills]);

  const derivedSpec = useMemo(
    () => liveTaskCardToBubbleSpec(card, allBots, resolvedLeadBot),
    [card, allBots, resolvedLeadBot],
  );

  // Optimistic local stage overrides while editing proposed nodes
  const [localStages, setLocalStages] = useState<BubbleFlowStage[]>(derivedSpec.stages);
  const [coldExpanded, setColdExpanded] = useState(false);
  const [runningExpanded, setRunningExpanded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyAction, setBusyAction] = useState<"start" | "cancel" | "stop" | null>(null);
  const [gateBusy, setGateBusy] = useState<"approve" | "rework" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const patchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setLocalStages(derivedSpec.stages);
  }, [derivedSpec]);

  useEffect(() => {
    return () => {
      if (patchTimerRef.current !== null) {
        window.clearTimeout(patchTimerRef.current);
      }
    };
  }, []);

  const isRunning = derivedSpec.phase === "running";
  const isCold = derivedSpec.phase === "completed" || derivedSpec.phase === "rejected";

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  const headerElapsed = useMemo(() => {
    if (derivedSpec.phase === "proposed") return undefined;
    if (isRunning && card.startedAt > 0) {
      return formatClockElapsed(Math.max(0, nowMs - card.startedAt));
    }
    return derivedSpec.elapsed;
  }, [derivedSpec.phase, derivedSpec.elapsed, isRunning, card.startedAt, nowMs]);

  const persistProposedPatch = async (nextStages: BubbleFlowStage[]) => {
    try {
      const res = await desktopApi.patchProposedWorkflow(
        card.taskLineId,
        buildProposedPatchFromStages(card, nextStages),
      );
      if (!res.ok) {
        setErrorMsg(res.error ?? "保存方案修改失败");
        return;
      }
      setErrorMsg(null);
      await onRefresh?.();
    } catch {
      setErrorMsg("网络异常，保存失败");
    }
  };

  const handleUpdateNode = (nodeId: string, patch: Partial<BubbleFlowNode>) => {
    const nextStages = localStages.map((st) =>
      st.type === "single"
        ? st.node.id === nodeId
          ? { ...st, node: { ...st.node, ...patch } }
          : st
        : {
            ...st,
            lanes: st.lanes.map((l) => (l.id === nodeId ? { ...l, ...patch } : l)),
          },
    );
    setLocalStages(nextStages);

    if (derivedSpec.phase !== "proposed") return;

    const isTextOnlyEdit =
      Object.keys(patch).length === 1 && Object.prototype.hasOwnProperty.call(patch, "prompt");

    if (patchTimerRef.current !== null) {
      window.clearTimeout(patchTimerRef.current);
      patchTimerRef.current = null;
    }

    if (isTextOnlyEdit) {
      patchTimerRef.current = window.setTimeout(() => {
        patchTimerRef.current = null;
        void persistProposedPatch(nextStages);
      }, 450);
    } else {
      void persistProposedPatch(nextStages);
    }
  };

  const handleStartProposed = async () => {
    if (busyAction || !canApprove) return;
    setBusyAction("start");
    setErrorMsg(null);
    try {
      if (patchTimerRef.current !== null) {
        window.clearTimeout(patchTimerRef.current);
        patchTimerRef.current = null;
        await desktopApi.patchProposedWorkflow(
          card.taskLineId,
          buildProposedPatchFromStages(card, localStages),
        );
      }
      const res = await desktopApi.startProposedWorkflow(card.taskLineId);
      if (!res.ok) {
        setErrorMsg(res.error ?? "启动工作流失败，请重试");
        return;
      }
      await onRefresh?.();
    } catch {
      setErrorMsg("网络异常，启动失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelProposed = async () => {
    if (busyAction) return;
    setBusyAction("cancel");
    setErrorMsg(null);
    try {
      const res = await desktopApi.cancelTaskCard(card.taskLineId);
      if (!res.ok) {
        setErrorMsg(res.error ?? "取消方案失败");
        return;
      }
      await onRefresh?.();
    } catch {
      setErrorMsg("网络异常，取消失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveGate = async (decision: "approve" | "rework", note: string) => {
    if (gateBusy || !canApprove) return;
    setGateBusy(decision);
    setErrorMsg(null);
    try {
      const res = await desktopApi.resolveWorkflowGate(card.taskLineId, {
        decision,
        ...(note.trim() ? { feedback: note.trim() } : {}),
      });
      if (!res.ok) {
        setErrorMsg(res.error ?? "审批操作失败，请重试");
        return;
      }
      await onRefresh?.();
    } catch {
      setErrorMsg("网络异常，审批失败");
    } finally {
      setGateBusy(null);
    }
  };

  const handleStopWorkflow = async () => {
    if (busyAction) return;
    setBusyAction("stop");
    setErrorMsg(null);
    try {
      if (onStop) {
        onStop();
      } else {
        await desktopApi.stopTaskLine(card.taskLineId);
      }
      await onRefresh?.();
    } catch {
      setErrorMsg("停止工作流失败");
    } finally {
      setBusyAction(null);
    }
  };

  const displayLeadText = leadText?.trim() || undefined;
  const hasReviewDiffs = Boolean(reviewDiffs && reviewDiffs.length > 0);
  const flatSteps = useMemo(() => {
    const out: BubbleFlowNode[] = [];
    for (const st of localStages) {
      if (st.type === "single") out.push(st.node);
      else out.push(...st.lanes);
    }
    return out;
  }, [localStages]);

  if (isCold) {
    return (
      <div className="my-1 flex flex-col gap-2" style={accentStyle}>
        {derivedSpec.phase === "completed" && hasReviewDiffs && reviewDiffs ? (
          <ChangedFilesStrip
            diffs={reviewDiffs}
            isolated={false}
            onPreviewDiff={onPreviewDiff}
            onResolveReview={onResolveReview}
          />
        ) : null}

        <div
          className="overflow-hidden rounded-[9px] bg-[var(--bg-elevated)]"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          <button
            type="button"
            onClick={() => setColdExpanded((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {derivedSpec.phase === "completed" ? (
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
                  <Check size={10} strokeWidth={2.5} />
                </span>
              ) : (
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-zinc-500">
                  <X size={10} />
                </span>
              )}
              <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                {derivedSpec.title}
              </span>
              <span className="shrink-0 text-[10.5px] text-[var(--ink-tertiary)]">
                {derivedSpec.phase === "completed"
                  ? headerElapsed
                    ? `· 全部通过 · ${headerElapsed}`
                    : "· 全部通过"
                  : "· 已取消"}
              </span>
            </div>

            <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
              <span>{coldExpanded ? "收起工作流" : "展开工作流"}</span>
              {coldExpanded ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
            </span>
          </button>

          {coldExpanded ? (
            <div
              className="flex flex-col gap-1 bg-[var(--bg-elevated)] px-3 py-2 text-[11.5px] text-[var(--ink-secondary)]"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              {flatSteps.map((node) => (
                <div key={node.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate">
                    {node.status === "done" ? "✓ " : node.status === "timeout" ? "✕ " : "· "}
                    {node.title}
                    {node.who ? ` · ${node.who}` : ""}
                  </span>
                  {node.elapsed ? (
                    <span className="shrink-0 text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                      {node.elapsed}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  if (derivedSpec.phase === "running" && !runningExpanded) {
    const activeNode = flatSteps.find((n) => n.status === "running") ?? flatSteps[0];
    const doneCount = flatSteps.filter((n) => n.status === "done").length;
    const progressLabel = flatSteps.length > 1 ? `(${doneCount}/${flatSteps.length})` : "";
    const statusText = activeNode?.title && activeNode.title !== derivedSpec.title
      ? `${derivedSpec.title} · ${activeNode.title}`
      : activeNode?.title || derivedSpec.title;

    return (
      <div
        className="my-1 flex items-center justify-between gap-2 rounded-[9px] bg-[var(--bg-elevated)] px-2.5 py-1.5"
        style={{ ...accentStyle, border: "0.5px solid var(--edge-hairline)" }}
      >
        <button
          type="button"
          onClick={() => setRunningExpanded(true)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
        >
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse"
            style={{ background: botAccentColor }}
          />
          <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
            {statusText}
          </span>
          {progressLabel ? (
            <span className="shrink-0 text-[10.5px] tabular-nums text-[var(--ink-tertiary)]">
              {progressLabel}
            </span>
          ) : null}
          {headerElapsed ? (
            <span className="shrink-0 text-[10.5px] tabular-nums text-[var(--ink-muted)]">
              · {headerElapsed}
            </span>
          ) : null}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setRunningExpanded(true)}
            className="inline-flex h-[22px] cursor-pointer items-center gap-0.5 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <span>展开</span>
            <ChevronRight size={11} />
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleStopWorkflow()}
            title="停止任务"
            className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-1.5 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-rose-600 disabled:opacity-50"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            {busyAction === "stop" ? (
              <Loader2 size={9.5} className="animate-spin" />
            ) : (
              <Square size={8.5} fill="currentColor" />
            )}
            <span>停止</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col" style={accentStyle}>
      {displayLeadText ? (
        <div className="mb-2 text-[13px] leading-[1.55] text-[var(--ink-primary)]">
          {displayLeadText}
        </div>
      ) : null}

      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {derivedSpec.phase === "paused" ? (
            <Pause size={12} className="shrink-0 text-zinc-500" />
          ) : derivedSpec.phase === "timeout" ? (
            <Clock size={12} className="shrink-0 text-rose-600" />
          ) : (
            <span
              className="h-2 w-2 shrink-0 rounded-full animate-pulse"
              style={{
                background:
                  derivedSpec.phase === "waiting_approval" || derivedSpec.phase === "proposed"
                    ? "#c27a12"
                    : botAccentColor,
              }}
            />
          )}
          <span className="truncate text-[12.5px] font-semibold text-[var(--ink-primary)]">
            {derivedSpec.title}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {headerElapsed ? (
            <span className="text-[11px] tabular-nums text-[var(--ink-muted)]">
              {headerElapsed}
            </span>
          ) : null}
          {derivedSpec.phase === "running" ? (
            <>
              <button
                type="button"
                onClick={() => setRunningExpanded(false)}
                className="inline-flex h-[22px] cursor-pointer items-center gap-0.5 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <span>收起</span>
                <ChevronDown size={11} />
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleStopWorkflow()}
                className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-full bg-transparent px-2 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-rose-600 disabled:opacity-50"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                {busyAction === "stop" ? (
                  <Loader2 size={9.5} className="animate-spin" />
                ) : (
                  <Square size={8.5} fill="currentColor" />
                )}
                <span>停止</span>
              </button>
            </>
          ) : null}
        </div>
      </div>

      {/* Stages */}
      <PureWhiteBubbleWorkflow
        stages={localStages}
        phase={derivedSpec.phase}
        members={realAiMembers}
        modelCatalog={modelCatalog}
        skillCatalog={skillCatalog}
        accentColor={botAccentColor}
        nowMs={nowMs}
        canApprove={canApprove}
        approverOwnerName={approverOwnerName}
        gateBusy={gateBusy}
        onUpdateNode={handleUpdateNode}
        onApproveGate={(_nodeId, note) => void handleResolveGate("approve", note)}
        onRejectGate={(_nodeId, note) => void handleResolveGate("rework", note)}
      />

      {derivedSpec.phase === "waiting_approval" && hasReviewDiffs && reviewDiffs ? (
        <div className="mt-2">
          <ChangedFilesStrip
            diffs={reviewDiffs}
            isolated
            defaultOpen
            onPreviewDiff={onPreviewDiff}
            onResolveReview={onResolveReview}
          />
        </div>
      ) : null}

      {errorMsg ? (
        <div className="mt-2 rounded-[7px] bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-600">
          {errorMsg}
        </div>
      ) : null}

      {/* Proposed Footer Actions */}
      {derivedSpec.phase === "proposed" ? (
        <div
          className="mt-2.5 flex items-center justify-between gap-2 pt-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          {!canApprove ? (
            <span className="text-[11px] text-[var(--ink-tertiary)]">
              等待 {approverOwnerName || "任务发起人"} 批准执行…
            </span>
          ) : (
            <>
              <span className="text-[10.5px] text-[var(--ink-muted)]">
                点开任意节点可调指令、成员、模型与 Skill
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleCancelProposed()}
                  className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-transparent px-2 text-[11px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-rose-600 disabled:opacity-50"
                >
                  {busyAction === "cancel" ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <X size={11} />
                  )}
                  <span>不批准</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleStartProposed()}
                  className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-3 text-[11.5px] font-medium text-[var(--bg-canvas)] hover:opacity-90 disabled:opacity-50"
                >
                  {busyAction === "start" ? (
                    <Loader2 size={11.5} className="animate-spin" />
                  ) : (
                    <Check size={11.5} />
                  )}
                  <span>批准执行</span>
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
});
