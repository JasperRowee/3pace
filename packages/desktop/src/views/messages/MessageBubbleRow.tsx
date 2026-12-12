import {
  BOT_TURN_PHASE_LABELS,
  isActiveBotTurnPhase,
  type ActionCardPayload,
  type Bot,
  type BotTurnPhase,
  type ChatAttachment,
  type DocItem,
  type DocKind,
  type Friend,
  type InterviewSession,
  type LiveTaskCardPayload,
  type LoopRunState,
  type Message,
  type MessageDocRef,
  type MessageReaction,
  type ReviewDiffItem,
  type SkillItem,
  type SkillSharePayload,
  type TaskLineItem,
  type ThreadReadReceipt,
  type ThreadSummary,
} from "@3pace/shared";
import {
  BotAvatar,
  Button,
  ContextCapsuleChip,
  FLUENT_EMOJI_LABELS,
  FLUENT_EMOJI_PICKER_LIST,
  FluentEmoji,
  PersonAvatar,
  QUICK_FLUENT_EMOJIS,
  avatarStateForTurnPhase,
  botInk,
  cn,
} from "@3pace/ui";
import {
  AlertCircle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  Forward,
  KeyRound,
  ListChecks,
  Loader2,
  MoreHorizontal,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Table2,
  Terminal,
  Trash2,
  Undo2,
  Volume2,
  Wrench,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { copyItemsToSystemClipboard, desktopApi } from "../../lib/api.ts";
import { InterviewCard } from "../../components/InterviewCard.tsx";
import { getSpeakingMessageId, isTtsSupported, subscribeTts, toggleSpeakMessage } from "../../lib/tts.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  formatFileSize,
  resolveAttachmentUrl,
} from "./ComposerAttachmentBar.tsx";
import { openBotProfile } from "../contacts/BotProfileModal.tsx";
import { FilePreviewModal, type FilePreviewTarget } from "./FilePreviewModal.tsx";
import { ForwardMessageModal, type ForwardMessageTarget } from "./ForwardMessageModal.tsx";
import { EmailSendConfirmCard, LoginChallengeCard } from "./InteractiveActionCards.tsx";
import { BlindResultFooter, isUnifiedWorkflowCard, LiveTaskCard } from "./LiveTaskCard.tsx";
import {
  filterDeliverableBotAttachments,
  OfficeArtifactDeliveryCard,
} from "./workflowBubbleHelpers.ts";
import type { QuickModelOption } from "./modelHelpers.ts";
import {
  StreamingMarkdown,
  renderTextWithInlineMembers,
  type InlineMemberEntity,
} from "./StreamingMarkdown.tsx";
import { StatusHotBubble } from "./StatusHotBubble.tsx";
import {
  hasPendingInteractiveCard,
  hasRunningBackgroundTask,
  isFailedWorkflowStatus,
  isFrontDeskWorkflowHardTerminal,
  isHardTerminalWorkflowStatus,
  isTerminalWorkflowStatus,
  shouldShowFrontDeskHotBubble,
} from "./frontDeskStatus.ts";
import { focusTask } from "./RightFloatingDock.tsx";

export interface MessageBubbleRowProps {
  msg: Message;
  quoted?: Message;
  bot?: Bot;
  friends?: Friend[];
  groupBots?: Bot[];
  inlineMembers?: InlineMemberEntity[];
  skills: SkillItem[];
  reviewDiffs?: ReviewDiffItem[];
  modelOptions?: QuickModelOption[];
  blindTaskLineId?: string | null;
  isSearchMatch?: boolean;
  isActiveSearchMatch?: boolean;
  isFlashHighlighted?: boolean;
  isStreaming?: boolean;
  isTriggeredByMe?: boolean;
  showWakeMember?: boolean;
  threadKind?: ThreadSummary["kind"];
  threadTargetId?: string;
  projectId?: string | null;
  readReceipts?: Record<string, ThreadReadReceipt>;
  multiSelectMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (messageId: string) => void;
  onEnterMultiSelect?: (messageId: string) => void;
  onReply: (msg: Message) => void;
  onTogglePin: (msg: Message) => void;
  onPickBot?: (messageId: string, botId: string) => void | Promise<void>;
  onMentionBot?: (name: string) => void;
  onResolveCard: (
    cardId: string,
    decision: "approved_once" | "approved_always" | "denied" | "signed_in",
  ) => void;
  onResolveReview?: (id: string, decision: "accepted" | "reverted") => void;
  onPreviewDiff?: (rev: ReviewDiffItem) => void;
  onFocusLiveSurface?: (
    surface: "file" | "terminal" | "web",
    opts?: { docId?: string | null; reviewId?: string | null; botId?: string | null },
  ) => void;
  onStopRun?: (botId?: string) => void | Promise<void>;
  onFocusTask?: (runIdOrMsgId: string) => void;
  onSendToTerminal?: (command: string) => void;
  onEnterExecuteFromInterview?: (summaryMarkdown: string, session: InterviewSession) => void;
  launchActions?: {
    onStartWork: () => void;
    onEditWorkflow: () => void;
    launching?: boolean;
  };
  /** Rendered as a segment inside a UnifiedBotChainBubble (no outer avatar/header/bubble shell) */
  unifiedChainMode?: boolean;
  unifiedChainIsFirst?: boolean;
  unifiedChainIsLast?: boolean;
  /** Native raw session ONLY: cardless full-width layout with collapsible thinking & tool feed. */
  cardless?: boolean;
  onOpenDoc: (docId: string) => void;
  onRefresh: () => Promise<void>;
}

const API_BASE =
  typeof window !== "undefined" && window.location.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

const BOT_AVATAR = 28;
const HUMAN_AVATAR = 36;

const GENERIC_PHASE_ACTIVITIES = new Set<string>([
  ...Object.values(BOT_TURN_PHASE_LABELS),
  "思考中",
  "正在思考",
  "正在查资料",
  "正在查资料 / 读代码",
  "查资料",
  "读代码",
  "处理中",
  "生成中",
  "执行中",
  "准备中",
  "草稿中",
  "正在生成回复",
  "正在编写",
]);

export function filterConcreteBotActivity(
  activity: string | null | undefined,
  phaseLabel: string | null | undefined,
): string | null {
  const trimmed = (activity ?? "").trim();
  if (!trimmed) return null;
  const normPhase = (phaseLabel ?? "").trim();
  if (normPhase && trimmed === normPhase) return null;
  if (GENERIC_PHASE_ACTIVITIES.has(trimmed)) return null;
  const noEllipsis = trimmed.replace(/[…\.]+$/, "").trim();
  if (normPhase && noEllipsis === normPhase) return null;
  if (GENERIC_PHASE_ACTIVITIES.has(noEllipsis)) return null;
  return trimmed;
}

export function LiveTaskStepsChecklist({
  steps,
  accentColor,
}: {
  steps: TaskLineItem["steps"];
  accentColor?: string;
}) {
  if (!steps || steps.length === 0) return null;

  return (
    <div
      className="flex flex-col gap-1 rounded-[10px] px-2.5 py-1.5"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
        minWidth: 210,
      }}
    >
      {steps.map((step) => {
        const isDone = step.status === "done";
        const isRunning = step.status === "running";
        const isBlocked = step.status === "blocked";
        const glyph = isDone ? "✓" : isRunning ? "◔" : isBlocked ? "!" : "○";
        const glyphColor = isDone
          ? "var(--status-online)"
          : isRunning
            ? (accentColor ?? "var(--ink-primary)")
            : isBlocked
              ? "var(--status-warning)"
              : "var(--ink-muted)";
        return (
          <div
            key={step.id}
            className="flex items-center justify-between gap-2.5 text-[11.5px] leading-[1.35]"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                className={cn(
                  "inline-flex w-3 shrink-0 items-center justify-center text-[11px] font-semibold leading-none",
                  isRunning && "animate-pulse",
                )}
                style={{ color: glyphColor }}
              >
                {glyph}
              </span>
              <span
                className={cn(
                  "truncate",
                  isDone
                    ? "text-[var(--ink-secondary)]"
                    : isRunning
                      ? "font-medium text-[var(--ink-primary)]"
                      : "text-[var(--ink-secondary)]",
                )}
              >
                {step.title}
              </span>
            </span>
            {step.assigneeName ? (
              <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                {step.assigneeName}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

const STOPPED_GENERATION_MARKER = "（已手动停止生成）";
const STOPPED_MARKER_LINE_RE =
  /(?:\r?\n)*\s*(?:>\s*)?(?:[⏹■▪]\s*)?(?:[（(\[]\s*)?已手动停止(?:生成|该任务)?(?:[（(][^）)\r\n]*[）)])?(?:\s*[）)\]])?\s*$/;

function formatReadableStoppedStatus(rawMarker: string): string {
  let text = rawMarker.trim();
  text = text.replace(/^(?:>\s*)+/, "").replace(/^[⏹■▪]\s*/, "").trim();
  if (
    (text.startsWith("（") && text.endsWith("）")) ||
    (text.startsWith("(") && text.endsWith(")")) ||
    (text.startsWith("[") && text.endsWith("]"))
  ) {
    const inner = text.slice(1, -1).trim();
    if (inner) text = inner;
  }
  return text || "已手动停止";
}

function isCancelledOrStoppedPhase(phase: string | null | undefined): boolean {
  const norm = typeof phase === "string" ? phase.trim().toLowerCase() : "";
  return (
    norm === "cancelled" ||
    norm === "canceled" ||
    norm === "stopped" ||
    norm === "interrupted"
  );
}

function detectStoppedMarker(trimmed: string): {
  isStopped: boolean;
  cleaned: string;
  stoppedStatusText: string | null;
} {
  if (!trimmed) return { isStopped: false, cleaned: trimmed, stoppedStatusText: null };
  const lineMatch = trimmed.match(STOPPED_MARKER_LINE_RE);
  if (lineMatch) {
    const idx = lineMatch.index ?? trimmed.length;
    return {
      isStopped: true,
      cleaned: trimmed.slice(0, idx).trimEnd(),
      stoppedStatusText: formatReadableStoppedStatus(lineMatch[0]),
    };
  }
  if (trimmed.endsWith(STOPPED_GENERATION_MARKER)) {
    return {
      isStopped: true,
      cleaned: trimmed.slice(0, -STOPPED_GENERATION_MARKER.length).trimEnd(),
      stoppedStatusText: formatReadableStoppedStatus(STOPPED_GENERATION_MARKER),
    };
  }
  if (trimmed.length <= 80 && trimmed.includes("已手动停止")) {
    const inlineMatch = trimmed.match(
      /(?:^|\r?\n)\s*(?:>\s*)?(?:[⏹■▪]\s*)?(?:[（(\[]\s*)?已手动停止[^\r\n]*/,
    );
    const cleaned = trimmed
      .replace(/(?:^|\r?\n)\s*(?:>\s*)?(?:[⏹■▪]\s*)?(?:[（(\[]\s*)?已手动停止[^\r\n]*/g, "")
      .trim();
    return {
      isStopped: true,
      cleaned,
      stoppedStatusText: formatReadableStoppedStatus(inlineMatch?.[0] ?? trimmed),
    };
  }
  return { isStopped: false, cleaned: trimmed, stoppedStatusText: null };
}

function hasNonEmptyStringField(obj: unknown, key: string): boolean {
  if (!obj || typeof obj !== "object") return false;
  const val = (obj as Record<string, unknown>)[key];
  return typeof val === "string" && val.trim().length > 0;
}

function hasTrueFlagField(obj: unknown, key: string): boolean {
  if (!obj || typeof obj !== "object") return false;
  return (obj as Record<string, unknown>)[key] === true;
}

/**
 * True ONLY when a message / liveTaskCard is linked to a real dispatched assignment or workflow run
 * (matching the right-side Tasks drawer filter: `workflowRunId`, `isWorkflow`, `workers?.length > 0`,
 * `assignmentId`, or `delegated`). Ordinary front-desk chat turns — including cancelled ones with
 * `steps: [...]` — MUST return false.
 */
function isRealDispatchedOrWorkflowCard(
  card: LiveTaskCardPayload | null | undefined,
  msg?: Message | null,
): boolean {
  if (card) {
    if (hasNonEmptyStringField(card, "workflowRunId")) return true;
    if (hasNonEmptyStringField(card, "workflowNetId")) return true;
    if (hasTrueFlagField(card, "isWorkflow")) return true;
    if (hasNonEmptyStringField(card, "assignmentId")) return true;
    if (hasTrueFlagField(card, "delegated")) return true;
    if (Array.isArray(card.workers) && card.workers.length > 0) return true;
    if (card.claimPool?.tasks && card.claimPool.tasks.length > 0) return true;
    if (card.blindResult) return true;
    if (card.proposedWorkflow) return true;
    if (card.loopState) return true;
    const cardMode = card.mode as string | undefined;
    if (
      cardMode === "parallel" ||
      cardMode === "self_claim" ||
      cardMode === "blind" ||
      cardMode === "pipeline"
    ) {
      return true;
    }
    if (
      typeof card.taskLineId === "string" &&
      (card.taskLineId.startsWith("wfrun_") || card.taskLineId.startsWith("wf_"))
    ) {
      return true;
    }
    const leadBotId = card.leadBotId || msg?.senderBotId || undefined;
    if (Array.isArray(card.steps)) {
      for (const step of card.steps) {
        if (!step) continue;
        if (step.assigneeKind === "temp_worker") return true;
        if (step.assigneeBotId && leadBotId && step.assigneeBotId !== leadBotId) return true;
      }
    }
  }
  if (msg) {
    if (hasNonEmptyStringField(msg, "workflowRunId")) return true;
    if (hasNonEmptyStringField(msg, "workflowNetId")) return true;
    if (hasTrueFlagField(msg, "isWorkflow")) return true;
    if (hasNonEmptyStringField(msg, "assignmentId")) return true;
    if (hasTrueFlagField(msg, "delegated")) return true;
    if (typeof msg.id === "string" && msg.id.startsWith("msg_wfcard_")) return true;
  }
  return false;
}

function isRealDispatchedOrWorkflowTaskLine(
  taskLine: TaskLineItem | null | undefined,
  card: LiveTaskCardPayload | null | undefined,
  msg?: Message | null,
): boolean {
  if (isRealDispatchedOrWorkflowCard(card, msg)) return true;
  if (!taskLine) return false;
  if (hasNonEmptyStringField(taskLine, "workflowRunId")) return true;
  if (hasNonEmptyStringField(taskLine, "workflowNetId")) return true;
  if (hasTrueFlagField(taskLine, "isWorkflow")) return true;
  if (hasNonEmptyStringField(taskLine, "assignmentId")) return true;
  if (hasTrueFlagField(taskLine, "delegated")) return true;
  const subagents = (taskLine as unknown as Record<string, unknown>).subagents;
  if (Array.isArray(subagents) && subagents.length > 0) return true;
  if (
    typeof taskLine.id === "string" &&
    (taskLine.id.startsWith("wfrun_") || taskLine.id.startsWith("wf_"))
  ) {
    return true;
  }
  if (
    typeof taskLine.cardMessageId === "string" &&
    taskLine.cardMessageId.startsWith("msg_wfcard_")
  ) {
    return true;
  }
  const leadBotId = taskLine.leadBotId || card?.leadBotId || msg?.senderBotId || undefined;
  if (Array.isArray(taskLine.steps)) {
    for (const step of taskLine.steps) {
      if (!step) continue;
      const stepRec = step as unknown as Record<string, unknown>;
      if (stepRec.assigneeKind === "temp_worker") return true;
      const stepBotId =
        typeof stepRec.assigneeBotId === "string" ? stepRec.assigneeBotId.trim() : "";
      if (stepBotId && leadBotId && stepBotId !== leadBotId) return true;
    }
  }
  return false;
}

function areAllTaskCardItemsDone(card: LiveTaskCardPayload | null | undefined): boolean {
  if (!card) return false;
  if (card.steps && card.steps.length > 0) {
    return card.steps.every((s) => s.status === "done");
  }
  if (card.workers && card.workers.length > 0) {
    return card.workers.every((w) => w.status === "done");
  }
  if (card.claimPool?.tasks && card.claimPool.tasks.length > 0) {
    return card.claimPool.tasks.every((t) => t.status === "done");
  }
  return false;
}

function isAutoGeneratedTaskCardFallbackText(
  text: string,
  card: LiveTaskCardPayload | null | undefined,
): boolean {
  if (!card) return false;
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("待开工工作流：") || trimmed.startsWith("待开工工作流:")) {
    return true;
  }
  const titles = [card.title, card.proposedWorkflow?.title]
    .map((t) => (t ?? "").trim())
    .filter((t) => t.length > 0);
  for (const title of titles) {
    if (trimmed === title) return true;
    if (trimmed.startsWith(`${title} — `)) return true;
  }
  return false;
}

/**
 * True when a bot message already carries a finished natural front-desk reply
 * (`!streaming`, non-empty visible text, not stopped, and not auto-generated task_card fallback text).
 */
export function hasCompletedFrontDeskReply(
  msg: Message,
  isStreaming: boolean,
): boolean {
  if (msg.role !== "bot") return false;
  const raw = msg as Message & {
    isRemoteFriend?: boolean;
    senderFriendId?: string | null;
    streaming?: boolean;
  };
  if (raw.isRemoteFriend || raw.senderFriendId) return false;
  if (isStreaming || raw.streaming === true) return false;
  const trimmed = (msg.text ?? "").trim();
  if (!trimmed) return false;
  if (detectStoppedMarker(trimmed).isStopped) return false;
  const visible = trimmed.replace(THINK_BLOCK_RE, "").trim();
  if (!visible) return false;
  if (isAutoGeneratedTaskCardFallbackText(visible, msg.liveTaskCard)) return false;
  return true;
}

export function isBotMessageHot(
  msg: Message,
  isStreaming: boolean,
  botBusy?: boolean,
  activeTaskLineIds?: ReadonlySet<string>,
): boolean {
  if (msg.role !== "bot") return false;
  const raw = msg as Message & {
    isRemoteFriend?: boolean;
    senderFriendId?: string | null;
    streaming?: boolean;
    toolCalls?: RecordedToolCall[];
  };
  if (raw.isRemoteFriend || raw.senderFriendId) return false;

  // Failed / error / cancelled / stopped / interrupted workflows and stopped messages
  // are strictly terminal — evaluate BEFORE stale steps, loops, or streaming flags.
  const trimmed = (msg.text ?? "").trim();
  const isStopped = detectStoppedMarker(trimmed).isStopped;
  if (isStopped) return false;
  if (isHardTerminalWorkflowStatus(msg.liveTaskCard?.phase)) return false;

  if (isStreaming || raw.streaming === true) return true;
  if (msg.actionCard?.status === "pending") return true;

  // Pending interactive workflow cards (proposed / awaiting_approval / approval gate) stay visible & highlighted.
  if (msg.liveTaskCard) {
    const card = msg.liveTaskCard;
    const phase = card.phase as string;
    if (
      phase === "proposed" ||
      phase === "awaiting_approval" ||
      card.approvalGate?.status === "waiting"
    ) {
      return true;
    }
  }

  // Front-desk reply finished -> cool down immediately even if dispatched background workflows/taskLines keep running.
  if (hasCompletedFrontDeskReply(msg, isStreaming)) {
    return false;
  }

  const toolCalls = Array.isArray(raw.toolCalls) ? raw.toolCalls : [];
  const hasRunningTool = toolCalls.some((t) => t && t.status === "running");
  if (hasRunningTool && (isStreaming || raw.streaming || botBusy || !trimmed)) {
    return true;
  }

  if ((msg.workflowSteps ?? []).some((s) => s.status === "running" || s.status === "pending")) {
    return true;
  }

  if (msg.liveTaskCard) {
    const card = msg.liveTaskCard;
    const phase = card.phase as string;
    const isTerminal = isTerminalWorkflowStatus(phase);
    if (isTerminal) return false;
    const isStaleZombie =
      Date.now() - (card.updatedAt || card.startedAt || msg.createdAt || 0) > 30 * 60_000;
    if (
      !isStaleZombie &&
      (phase === "dispatching" || phase === "running" || phase === "summarizing")
    ) {
      return true;
    }
    if (!isStaleZombie) return true;

    const loopState = card.loopState;
    if (
      loopState &&
      (loopState.status === "running" ||
        loopState.status === "waiting_process" ||
        loopState.status === "paused" ||
        loopState.status === "awaiting_approval")
    ) {
      return true;
    }

    if (
      activeTaskLineIds &&
      card.taskLineId &&
      activeTaskLineIds.has(card.taskLineId)
    ) {
      return true;
    }
  }

  if (
    !trimmed &&
    !(msg.attachments && msg.attachments.length > 0) &&
    !msg.actionCard &&
    !msg.blindResult &&
    !msg.liveTaskCard &&
    !msg.skillShare
  ) {
    return true;
  }

  return false;
}

/**
 * True when a bot message is actively executing work on the front-desk (streaming or running before a final reply),
 * as opposed to paused on a user interactive card (`proposed`, `awaiting_approval`, pending `actionCard`)
 * or already cooled down with a completed front-desk reply while background workflows continue.
 */
export function isBotMessageActivelyRunning(
  msg: Message,
  isStreaming: boolean,
  botBusy?: boolean,
  runningTaskLineIds?: ReadonlySet<string>,
): boolean {
  if (msg.role !== "bot") return false;
  const raw = msg as Message & {
    isRemoteFriend?: boolean;
    senderFriendId?: string | null;
    streaming?: boolean;
    toolCalls?: RecordedToolCall[];
  };
  if (raw.isRemoteFriend || raw.senderFriendId) return false;

  const trimmed = (msg.text ?? "").trim();
  if (detectStoppedMarker(trimmed).isStopped) return false;
  if (isHardTerminalWorkflowStatus(msg.liveTaskCard?.phase)) return false;
  if (hasPendingInteractiveCard(msg)) return false;

  if (isStreaming || raw.streaming === true) return true;
  if (hasCompletedFrontDeskReply(msg, isStreaming)) return false;

  const toolCalls = Array.isArray(raw.toolCalls) ? raw.toolCalls : [];
  const hasRunningTool = toolCalls.some((t) => t && t.status === "running");
  if (hasRunningTool && (isStreaming || raw.streaming || botBusy || !trimmed)) {
    return true;
  }

  if ((msg.workflowSteps ?? []).some((s) => s.status === "running" || s.status === "pending")) {
    return true;
  }

  if (msg.liveTaskCard) {
    const card = msg.liveTaskCard;
    const phase = card.phase as string;
    if (isTerminalWorkflowStatus(phase)) return false;
    const isStaleZombie =
      Date.now() - (card.updatedAt || card.startedAt || msg.createdAt || 0) > 30 * 60_000;
    if (
      !isStaleZombie &&
      (phase === "dispatching" || phase === "running" || phase === "summarizing")
    ) {
      return true;
    }
    if (!isStaleZombie) return true;

    const loopState = card.loopState;
    if (
      loopState &&
      (loopState.status === "running" ||
        loopState.status === "waiting_process" ||
        loopState.status === "paused")
    ) {
      return true;
    }

    if (
      runningTaskLineIds &&
      card.taskLineId &&
      runningTaskLineIds.has(card.taskLineId)
    ) {
      return true;
    }
  }

  if (
    !trimmed &&
    !(msg.attachments && msg.attachments.length > 0) &&
    !msg.actionCard &&
    !msg.blindResult &&
    !msg.liveTaskCard &&
    !msg.skillShare
  ) {
    return true;
  }

  return false;
}
const DIGEST_TOOLS_HEADER_RE = /^\s*\[digest\]\s*[·•|/-]?\s*tools?\s*[:：]\s*([^\n]+)(?:\r?\n+|$)/i;

interface RecordedToolCall {
  id: string;
  name: string;
  summary?: string;
  kind?: string;
  text?: string;
  status: "running" | "done" | "error";
  startedAt?: number;
  finishedAt?: number;
  input?: unknown;
  output?: unknown;
  result?: unknown;
}

interface TraceNarrationStep {
  id?: string;
  kind?: string;
  text?: string;
  summary?: string;
}

type MessageWithToolCalls = Message & {
  toolCalls?: RecordedToolCall[];
  preToolNarration?: string | string[] | null;
  narrationSegments?: string[] | null;
  thinkingTrace?: string | null;
  thinkingSteps?: Array<string | TraceNarrationStep> | null;
  traceSteps?: TraceNarrationStep[] | null;
};

const THINK_BLOCK_RE = /<(?:think|thinking|pre_tool_narration)>([\s\S]*?)<\/(?:think|thinking|pre_tool_narration)>/gi;

function parseBotMessagePresentation(msg: Message): {
  toolCalls: RecordedToolCall[];
  narrationSegments: string[];
  bodyText: string;
  isStopped: boolean;
  stoppedStatusText: string | null;
  isStoppedStatusOnlyBody: boolean;
} {
  const rawText = msg.text ?? "";
  const extMsg = msg as MessageWithToolCalls;
  const narrationSegments: string[] = [];
  const pushNarration = (val: unknown) => {
    if (typeof val === "string") {
      const t = val.trim();
      if (t) narrationSegments.push(t);
    }
  };

  if (typeof extMsg.preToolNarration === "string") {
    pushNarration(extMsg.preToolNarration);
  } else if (Array.isArray(extMsg.preToolNarration)) {
    for (const s of extMsg.preToolNarration) pushNarration(s);
  }
  if (Array.isArray(extMsg.narrationSegments)) {
    for (const s of extMsg.narrationSegments) pushNarration(s);
  }
  if (typeof extMsg.thinkingTrace === "string") {
    pushNarration(extMsg.thinkingTrace);
  }
  if (Array.isArray(extMsg.thinkingSteps)) {
    for (const step of extMsg.thinkingSteps) {
      if (typeof step === "string") pushNarration(step);
      else if (step && typeof step === "object") pushNarration(step.text ?? step.summary);
    }
  }
  if (Array.isArray(extMsg.traceSteps)) {
    for (const step of extMsg.traceSteps) {
      if (!step || typeof step !== "object") continue;
      const k = (step.kind ?? "").toLowerCase();
      if (k === "narration" || k === "thought" || k === "thinking" || k === "draft" || k === "pre_tool") {
        pushNarration(step.text ?? step.summary);
      }
    }
  }

  const rawRecorded = Array.isArray(extMsg.toolCalls) ? extMsg.toolCalls : [];
  const recorded: RecordedToolCall[] = [];
  for (const item of rawRecorded) {
    if (!item || typeof item.name !== "string" || !item.name.trim()) continue;
    const kind = (item.kind ?? "").toLowerCase();
    if (kind === "narration" || kind === "thought" || kind === "thinking" || kind === "draft") {
      pushNarration(item.text ?? item.summary);
      continue;
    }
    recorded.push(item);
  }

  let strippedText = rawText;
  let digestToolCalls: RecordedToolCall[] = [];

  const digestMatch = rawText.match(DIGEST_TOOLS_HEADER_RE);
  if (digestMatch) {
    strippedText = rawText.slice(digestMatch[0].length);
    const names = (digestMatch[1] ?? "")
      .split(/[,，/·•|]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    digestToolCalls = names.map((name, idx) => ({
      id: `digest-${idx}-${name}`,
      name,
      summary: `已调用 ${name}`,
      status: "done",
    }));
  }

  // Fold any inline <think> / <thinking> / <pre_tool_narration> blocks strictly into the drawer
  strippedText = strippedText
    .replace(THINK_BLOCK_RE, (_full, inner: string) => {
      pushNarration(inner);
      return "";
    })
    .replace(/^\s*\n+/, "");

  // If a recorded narration segment was mistakenly prepended verbatim into bodyText, strip it from bodyText
  if (narrationSegments.length > 0 && strippedText.trim()) {
    let cleaned = strippedText;
    for (const seg of narrationSegments) {
      const tSeg = seg.trim();
      if (tSeg.length >= 4 && cleaned.trimStart().startsWith(tSeg)) {
        const after = cleaned.trimStart().slice(tSeg.length).trimStart();
        if (after.length > 0) {
          cleaned = after;
        }
      }
    }
    strippedText = cleaned;
  }

  const trimmed = strippedText.trim();
  const stoppedMatch = detectStoppedMarker(trimmed);
  const cardCancelled = isCancelledOrStoppedPhase(msg.liveTaskCard?.phase);
  const isStopped = stoppedMatch.isStopped || cardCancelled;
  const fallbackCancelledLabel =
    typeof msg.liveTaskCard?.phase === "string" &&
    msg.liveTaskCard.phase.trim().toLowerCase() === "interrupted"
      ? "已中断"
      : "已手动停止";
  const stoppedStatusText =
    stoppedMatch.stoppedStatusText ?? (cardCancelled ? fallbackCancelledLabel : null);

  let bodyText: string;
  let isStoppedStatusOnlyBody = false;
  if (stoppedMatch.isStopped) {
    if (stoppedMatch.cleaned.trim().length > 0) {
      bodyText = stoppedMatch.cleaned;
    } else {
      bodyText = stoppedStatusText ?? fallbackCancelledLabel;
      isStoppedStatusOnlyBody = true;
    }
  } else if (
    cardCancelled &&
    (!trimmed || isAutoGeneratedTaskCardFallbackText(trimmed, msg.liveTaskCard))
  ) {
    bodyText = stoppedStatusText ?? fallbackCancelledLabel;
    isStoppedStatusOnlyBody = true;
  } else {
    bodyText = strippedText;
  }

  return {
    toolCalls: recorded.length > 0 ? recorded : digestToolCalls,
    narrationSegments,
    bodyText,
    isStopped,
    stoppedStatusText,
    isStoppedStatusOnlyBody,
  };
}

function formatBubbleTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatReadReceiptTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isToday) return `${hh}:${mm}`;
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mo}-${dd} ${hh}:${mm}`;
}

function ReadReceiptPopoverTrigger({
  readers,
  isGroup,
  ariaLabel,
  children,
}: {
  readers: ThreadReadReceipt[];
  isGroup: boolean;
  ariaLabel: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; placement: "above" | "below" } | null>(
    null,
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const computePos = () => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const r = el.getBoundingClientRect();
    const cardWidth = 228;
    const estimatedHeight = Math.min(240, 44 + readers.length * 34);
    const pad = 10;
    const rawLeft = r.right - cardWidth;
    const left = Math.min(
      Math.max(pad, rawLeft),
      Math.max(pad, window.innerWidth - cardWidth - pad),
    );
    const spaceAbove = r.top - pad;
    const placement: "above" | "below" =
      spaceAbove >= estimatedHeight || r.top > window.innerHeight - r.bottom ? "above" : "below";
    const top = placement === "above" ? r.top - 6 : r.bottom + 6;
    setPos({ left, top, placement });
  };

  const openPopover = () => {
    clearCloseTimer();
    computePos();
    setOpen(true);
  };

  const scheduleClose = () => {
    clearCloseTimer();
    if (pinned) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, 160);
  };

  useEffect(() => {
    return () => {
      clearCloseTimer();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setPinned(false);
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        onMouseEnter={openPopover}
        onMouseLeave={scheduleClose}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (open && pinned) {
            setPinned(false);
            setOpen(false);
          } else {
            computePos();
            setPinned(true);
            setOpen(true);
          }
        }}
        className="inline-flex cursor-pointer items-center gap-0.5 border-0 bg-transparent p-0 align-middle outline-none transition-opacity hover:opacity-100"
      >
        {children}
      </button>
      {open && pos && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={popoverRef}
              role="dialog"
              aria-label={ariaLabel}
              onMouseEnter={clearCloseTimer}
              onMouseLeave={scheduleClose}
              onClick={(e) => e.stopPropagation()}
              className="flex w-[228px] flex-col overflow-hidden rounded-[12px] py-1.5 select-none"
              style={{
                position: "fixed",
                left: pos.left,
                top: pos.top,
                transform: pos.placement === "above" ? "translateY(-100%)" : undefined,
                zIndex: 9600,
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <div
                className="flex items-center justify-between px-3 py-1 text-[11px] font-medium text-[var(--ink-tertiary)]"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <span>{isGroup ? `已读 (${readers.length})` : "已读回执"}</span>
              </div>
              <div className="flex max-h-[200px] flex-col overflow-y-auto px-1.5 py-1">
                {readers.map((reader) => {
                  const displayName = reader.userName?.trim() || "成员";
                  const readTime = formatReadReceiptTime(reader.lastReadAt);
                  return (
                    <div
                      key={reader.userId}
                      className="flex items-center gap-2 rounded-[8px] px-1.5 py-1 text-left"
                    >
                      <PersonAvatar
                        name={displayName}
                        avatarUrl={reader.avatar ?? undefined}
                        size={20}
                      />
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--ink-primary)]">
                        {displayName}
                      </span>
                      {readTime ? (
                        <span className="tp-tabular shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                          {readTime}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function canUseInlineTrailingTimestamp(text: string): boolean {
  const trimmed = text.trimEnd();
  if (!trimmed) return false;
  const lines = trimmed.replace(/\r\n/g, "\n").split("\n");
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
  }
  if (inFence) return false;
  const lastLine = lines[lines.length - 1] ?? "";
  if (/^\s*```/.test(lastLine)) return false;
  if (/^\s*(?:#{1,4}\s|>\s?|[-*+]\s|\d+[.)]\s|\|)/.test(lastLine)) return false;
  if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(lastLine)) return false;
  return true;
}

function MultiSelectCheckbox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full transition-colors"
      style={
        checked
          ? {
              background: "var(--ink-primary)",
              color: "var(--bg-canvas)",
              border: "1px solid var(--ink-primary)",
            }
          : {
              background: "var(--bg-elevated)",
              border: "1.5px solid var(--edge-strong)",
            }
      }
    >
      {checked ? <Check size={12} strokeWidth={2.6} /> : null}
    </span>
  );
}

function MessageReactionsBar({
  reactions,
  localActorIds,
  align,
  onToggle,
}: {
  reactions: MessageReaction[];
  localActorIds: ReadonlySet<string>;
  align: "start" | "end";
  onToggle: (emoji: string) => void;
}) {
  const [poppingKey, setPoppingKey] = useState<string | null>(null);
  const grouped = useMemo(() => {
    const map = new Map<
      string,
      { emoji: string; count: number; reactedByMe: boolean; reactors: MessageReaction[] }
    >();
    for (const r of reactions) {
      const emoji = r.emoji?.trim();
      if (!emoji) continue;
      let entry = map.get(emoji);
      if (!entry) {
        entry = { emoji, count: 0, reactedByMe: false, reactors: [] };
        map.set(emoji, entry);
      }
      entry.count += 1;
      entry.reactors.push(r);
      if (localActorIds.has(r.userId)) {
        entry.reactedByMe = true;
      }
    }
    return Array.from(map.values());
  }, [reactions, localActorIds]);

  if (grouped.length === 0) return null;

  return (
    <div
      className={cn(
        "mt-0.5 flex flex-wrap items-center gap-1",
        align === "end" ? "justify-end" : "justify-start",
      )}
    >
      {grouped.map((g) => {
        const namesTitle = g.reactors.map((r) => r.userName || "成员").join("、");
        const firstReactor = g.reactors[0];
        const isPopping = poppingKey === g.emoji;
        return (
          <button
            key={g.emoji}
            type="button"
            title={`${namesTitle} 回应了 ${g.emoji}`}
            onClick={() => {
              setPoppingKey(g.emoji);
              window.setTimeout(() => {
                setPoppingKey((curr) => (curr === g.emoji ? null : curr));
              }, 360);
              onToggle(g.emoji);
            }}
            className={cn(
              "tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2 text-[11.5px] leading-none transition-all cursor-pointer",
              isPopping && "tp-emoji-pop",
              g.reactedByMe
                ? "text-[var(--ink-primary)]"
                : "text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]",
            )}
            style={{
              background: g.reactedByMe
                ? "color-mix(in srgb, var(--ink-primary) 9%, var(--bg-elevated))"
                : "var(--bg-elevated)",
              border: g.reactedByMe
                ? "0.5px solid color-mix(in srgb, var(--ink-primary) 42%, transparent)"
                : "0.5px solid var(--edge-hairline)",
            }}
          >
            <FluentEmoji emoji={g.emoji} size={13.5} />
            {g.count === 1 && firstReactor ? (
              firstReactor.avatar ? (
                <img
                  src={firstReactor.avatar}
                  alt={firstReactor.userName}
                  className="h-3.5 w-3.5 rounded-full object-cover"
                />
              ) : (
                <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[9px] font-medium text-[var(--ink-secondary)]">
                  {(firstReactor.userName || "?").slice(0, 1).toUpperCase()}
                </span>
              )
            ) : (
              <span className="tp-tabular text-[11px] font-medium">{g.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function LoopStatusBar({
  loopState,
  threadId,
  onRefresh,
}: {
  loopState: LoopRunState;
  threadId: string;
  onRefresh: () => Promise<void>;
}) {
  const [busyAction, setBusyAction] = useState<"pause" | "resume" | "stop" | null>(null);

  const isRunning = loopState.status === "running" || loopState.status === "waiting_process";
  const isPaused = loopState.status === "paused";
  const isControllable =
    isRunning || isPaused || loopState.status === "awaiting_approval";

  const statusText = (() => {
    switch (loopState.status) {
      case "running":
        return "执行中";
      case "waiting_process":
        return loopState.waitingReason?.trim() || "等待进程";
      case "paused":
        return "已暂停";
      case "awaiting_approval":
        return "待审批";
      case "completed":
        return "已完成";
      case "stopped":
        return "已停止";
      default:
        return loopState.status;
    }
  })();

  const roundLabel =
    loopState.maxRounds !== null && loopState.maxRounds !== undefined
      ? `第 ${loopState.currentRound}/${loopState.maxRounds} 轮`
      : `第 ${loopState.currentRound} 轮`;

  const handleControl = async (action: "pause" | "resume" | "stop") => {
    if (busyAction) return;
    setBusyAction(action);
    try {
      await desktopApi.controlThreadLoop(loopState.threadId || threadId, action);
      await onRefresh();
    } finally {
      setBusyAction(null);
    }
  };

  const recentLedger = (loopState.ledger ?? []).slice(-6);

  return (
    <div
      className="flex w-full flex-col gap-1.5 rounded-[10px] px-2.5 py-2"
      style={{
        background: "var(--bg-subtle)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[11.5px]">
          <Repeat
            size={11.5}
            strokeWidth={2}
            className={cn(
              "shrink-0",
              isRunning
                ? "text-[var(--ink-primary)] animate-pulse"
                : isPaused
                  ? "text-[var(--status-warning)]"
                  : "text-[var(--ink-tertiary)]",
            )}
          />
          <span className="truncate font-medium text-[var(--ink-primary)]">
            持续循环 · {roundLabel}
          </span>
          <span className="text-[var(--ink-muted)]">·</span>
          <span
            className="truncate text-[11px]"
            style={{
              color:
                loopState.status === "completed"
                  ? "var(--status-online)"
                  : isPaused || loopState.status === "awaiting_approval"
                    ? "var(--status-warning)"
                    : "var(--ink-secondary)",
            }}
          >
            {statusText}
          </span>
        </div>

        {isControllable ? (
          <div className="flex shrink-0 items-center gap-1">
            {isPaused ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleControl("resume")}
                className="tp-press inline-flex h-[21px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-medium outline-none transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{
                  background: "var(--ink-primary)",
                  color: "var(--bg-canvas)",
                }}
              >
                <Play size={9.5} fill="currentColor" />
                <span>{busyAction === "resume" ? "继续中" : "继续"}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleControl("pause")}
                className="tp-press inline-flex h-[21px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-medium text-[var(--ink-primary)] outline-none transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <Pause size={9.5} />
                <span>{busyAction === "pause" ? "暂停中" : "暂停"}</span>
              </button>
            )}
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleControl("stop")}
              className="tp-press inline-flex h-[21px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-medium outline-none transition-colors disabled:opacity-50"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                color: "var(--status-danger)",
              }}
            >
              <Square size={8} fill="currentColor" />
              <span>{busyAction === "stop" ? "停止中" : "停止"}</span>
            </button>
          </div>
        ) : null}
      </div>

      {recentLedger.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {recentLedger.map((entry) => {
            const dotColor =
              entry.status === "passed"
                ? "var(--status-online)"
                : entry.status === "failed"
                  ? "var(--status-danger)"
                  : entry.status === "no_progress"
                    ? "var(--status-warning)"
                    : "var(--ink-primary)";
            return (
              <span
                key={`loop-r-${entry.round}`}
                title={`第 ${entry.round} 轮：${entry.summary}${entry.metric ? ` (${entry.metric})` : ""}`}
                className="inline-flex max-w-[168px] items-center gap-1 rounded-full px-2 py-[2px] text-[10.5px] leading-tight text-[var(--ink-secondary)]"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 shrink-0 rounded-full",
                    entry.status === "running" && "animate-pulse",
                  )}
                  style={{ background: dotColor }}
                />
                <span className="tp-tabular shrink-0 font-medium text-[var(--ink-primary)]">
                  R{entry.round}
                </span>
                {entry.metric ? (
                  <span className="truncate text-[var(--ink-tertiary)]">{entry.metric}</span>
                ) : entry.summary ? (
                  <span className="truncate text-[var(--ink-tertiary)]">{entry.summary}</span>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function formatToolPayload(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatThinkingDuration(elapsedMs?: number | null): string | null {
  if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 500) return null;
  const secs = Math.max(1, Math.round(elapsedMs / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function CollapsibleThinkingBlock({
  narrationSegments,
  elapsedMs,
}: {
  narrationSegments: string[];
  elapsedMs?: number | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const fullThinking = useMemo(
    () => narrationSegments.map((s) => s.trim()).filter(Boolean).join("\n\n"),
    [narrationSegments],
  );
  if (!fullThinking) return null;
  const durationLabel = formatThinkingDuration(elapsedMs);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="tp-press inline-flex h-6 w-fit cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1 text-[12px] tabular-nums text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
      >
        {expanded ? (
          <ChevronDown size={12} className="shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight size={12} className="shrink-0" aria-hidden="true" />
        )}
        <span>思考过程{durationLabel ? ` · ${durationLabel}` : ""}</span>
      </button>
      {expanded ? (
        <div
          className="max-h-[420px] overflow-y-auto whitespace-pre-wrap break-words border-l-2 pl-3 text-[12.5px] leading-relaxed text-[var(--ink-tertiary)]"
          style={{ borderColor: "var(--edge-strong)" }}
        >
          {fullThinking}
        </div>
      ) : null}
    </div>
  );
}

function CompleteToolExecutionFeed({ toolCalls }: { toolCalls: RecordedToolCall[] }) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  if (toolCalls.length === 0) return null;

  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      {toolCalls.map((step, idx) => {
        const key = step.id || `${step.name}-${idx}`;
        const isRunning = step.status === "running";
        const isError = step.status === "error";
        const summaryText =
          step.summary &&
          step.summary.trim() &&
          step.summary.trim() !== step.name &&
          step.summary.trim() !== `正在调用工具: ${step.name}`
            ? step.summary.trim()
            : "";
        const inputText = formatToolPayload(step.input);
        const outputText = formatToolPayload(step.result ?? step.output ?? step.text);
        const hasInspectable = Boolean(inputText || outputText || summaryText);
        const isOpen = Boolean(expandedIds[key]);
        const isCommand =
          step.name === "command_execution" || /bash|shell|command|terminal|exec/i.test(step.name);
        const isFileTool = /read|write|edit|file|view|diff|patch/i.test(step.name);

        return (
          <div key={key} className="flex min-w-0 flex-col">
            <button
              type="button"
              disabled={!hasInspectable}
              aria-expanded={hasInspectable ? isOpen : undefined}
              onClick={() =>
                hasInspectable &&
                setExpandedIds((prev) => ({ ...prev, [key]: !prev[key] }))
              }
              className={cn(
                "inline-flex w-full min-w-0 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-1.5 py-1 text-left text-[12px] transition-colors",
                hasInspectable && "cursor-pointer hover:bg-[var(--bg-hover)]",
              )}
            >
              {isRunning ? (
                <Loader2 size={11.5} className="shrink-0 animate-spin text-[var(--ink-tertiary)] motion-reduce:animate-none" aria-hidden="true" />
              ) : isError ? (
                <AlertCircle size={11.5} className="shrink-0 text-[var(--status-danger)]" aria-hidden="true" />
              ) : (
                <Check size={11.5} className="shrink-0 text-[var(--status-online)]" aria-hidden="true" />
              )}
              {isCommand ? (
                <Terminal size={11} className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
              ) : isFileTool ? (
                <FileCode2 size={11} className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
              ) : (
                <Wrench size={11} className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
              )}
              <span className="shrink-0 font-[family-name:var(--font-mono)] text-[11.5px] font-medium text-[var(--ink-primary)]">
                {step.name}
              </span>
              {summaryText ? (
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--ink-tertiary)]">
                  {summaryText}
                </span>
              ) : null}
              {hasInspectable ? (
                isOpen ? (
                  <ChevronDown size={11.5} className="ml-auto shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                ) : (
                  <ChevronRight size={11.5} className="ml-auto shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                )
              ) : null}
            </button>
            {isOpen && hasInspectable ? (
              <div
                className="ml-4 mt-1 flex flex-col gap-1.5 rounded-[8px] px-2.5 py-2 text-[11.5px]"
                style={{
                  background: "var(--bg-panel)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {inputText ? (
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[10.5px] font-medium text-[var(--ink-muted)]">输入</span>
                    <pre className="m-0 max-h-[360px] overflow-auto whitespace-pre-wrap break-words font-[family-name:var(--font-mono)] text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                      {inputText}
                    </pre>
                  </div>
                ) : null}
                {outputText ? (
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[10.5px] font-medium text-[var(--ink-muted)]">输出</span>
                    <pre className="m-0 max-h-[360px] overflow-auto whitespace-pre-wrap break-words font-[family-name:var(--font-mono)] text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                      {outputText}
                    </pre>
                  </div>
                ) : !inputText && summaryText ? (
                  <pre className="m-0 max-h-[360px] overflow-auto whitespace-pre-wrap break-words font-[family-name:var(--font-mono)] text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                    {summaryText}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function LiveToolTicker({ toolCalls }: { toolCalls: RecordedToolCall[] }) {
  const [expanded, setExpanded] = useState(false);

  if (toolCalls.length === 0) return null;

  const runningTool = [...toolCalls].reverse().find((t) => t.status === "running");
  const latestTool = runningTool ?? toolCalls[toolCalls.length - 1]!;
  const label = runningTool
    ? runningTool.summary && runningTool.summary.trim()
      ? runningTool.summary.trim()
      : `正在调用 ${runningTool.name}`
    : `${latestTool.name} · 已执行 ${toolCalls.length} 项`;

  return (
    <div className="flex w-full flex-col gap-1">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="inline-flex max-w-full items-center gap-1.5 rounded-[8px] border-0 bg-[var(--bg-subtle)]/75 px-2 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
      >
        {runningTool ? (
          <Loader2 size={11} className="shrink-0 animate-spin text-[var(--ink-tertiary)]" />
        ) : (
          <Wrench size={11} className="shrink-0 opacity-65" />
        )}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {expanded ? (
          <ChevronDown size={11.5} className="shrink-0 opacity-60" />
        ) : (
          <ChevronRight size={11.5} className="shrink-0 opacity-60" />
        )}
      </button>

      {expanded ? (
        <div
          className="flex flex-col gap-1 rounded-[8px] px-2.5 py-1.5 text-[11px]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {toolCalls.map((step, idx) => {
            const isRunning = step.status === "running";
            const summaryText =
              step.summary &&
              step.summary.trim() &&
              step.summary.trim() !== step.name &&
              step.summary.trim() !== `正在调用工具: ${step.name}`
                ? step.summary.trim()
                : "";
            return (
              <div
                key={step.id || `${step.name}-${idx}`}
                className="flex items-center gap-1.5 py-0.5 leading-snug"
              >
                {isRunning ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ink-tertiary)] animate-pulse" />
                ) : (
                  <Check size={10.5} className="shrink-0 text-[var(--status-online)]" />
                )}
                <span className="font-mono-code shrink-0 font-medium text-[var(--ink-primary)]">
                  {step.name}
                </span>
                {summaryText ? (
                  <span className="min-w-0 flex-1 truncate text-[var(--ink-tertiary)]">
                    {summaryText}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

const DOC_REF_KIND_LABEL: Record<DocKind, string> = {
  doc: "文档",
  sheet: "表格",
  pdf: "PDF",
  pdf_template: "PDF 模板",
  board: "白板",
  slide: "演示",
  design: "画布",
  code: "代码",
  media: "媒体",
  file: "文件",
  folder: "文件夹",
};

const DOC_REF_ACTION_LABEL: Record<MessageDocRef["action"], string> = {
  created: "已新建",
  updated: "已更新",
  imported: "已导入",
};

function deriveMessageDocRefs(
  msg: Message,
  toolCalls: RecordedToolCall[],
  docs: DocItem[],
): MessageDocRef[] {
  if (msg.role !== "bot") return [];
  const docById = new Map(docs.map((d) => [d.id, d]));
  const resultMap = new Map<string, MessageDocRef>();

  const explicitRefs = Array.isArray(msg.docRefs) ? msg.docRefs : [];
  for (const ref of explicitRefs) {
    if (!ref || typeof ref.docId !== "string" || !ref.docId.trim()) continue;
    const liveDoc = docById.get(ref.docId);
    resultMap.set(ref.docId, {
      docId: ref.docId,
      title: liveDoc?.title || ref.title || "未命名文档",
      kind: liveDoc?.kind ?? ref.kind ?? "doc",
      action: ref.action ?? "updated",
    });
  }

  // Fallback for legacy messages that called create_doc / update_doc / import_local_files_to_docs
  // before msg.docRefs persistence existed.
  if (resultMap.size === 0 && toolCalls.length > 0) {
    for (const tc of toolCalls) {
      const normName = (tc.name ?? "").toLowerCase();
      let action: MessageDocRef["action"] | null = null;
      if (normName.endsWith("create_doc") || normName === "create_doc") {
        action = "created";
      } else if (normName.endsWith("update_doc") || normName === "update_doc") {
        action = "updated";
      } else if (
        normName.endsWith("import_local_files_to_docs") ||
        normName === "import_local_files_to_docs"
      ) {
        action = "imported";
      }
      if (!action) continue;

      const rawBlob = [
        tc.summary ?? "",
        tc.text ?? "",
        typeof (tc as RecordedToolCall & { result?: unknown }).result === "string"
          ? ((tc as RecordedToolCall & { result?: string }).result ?? "")
          : "",
      ]
        .filter(Boolean)
        .join(" ");
      if (!rawBlob) continue;

      const foundIds = new Set<string>();
      const explicitIdRe = /\bdocId\s*[:=]\s*["']?([a-zA-Z0-9_-]{3,})["']?/gi;
      let m: RegExpExecArray | null;
      while ((m = explicitIdRe.exec(rawBlob)) !== null) {
        if (m[1]) foundIds.add(m[1]);
      }
      if (foundIds.size === 0) {
        const prefixIdRe = /\b(doc[-_][a-zA-Z0-9_-]{3,})\b/g;
        while ((m = prefixIdRe.exec(rawBlob)) !== null) {
          if (m[1]) foundIds.add(m[1]);
        }
      }
      if (foundIds.size === 0) {
        const quotedTitleMatch = rawBlob.match(/[《「"]([^《》「」"\n]{2,80})[》」"]/);
        if (quotedTitleMatch?.[1]) {
          const matchedDoc = docs.find((d) => d.title === quotedTitleMatch[1]);
          if (matchedDoc) foundIds.add(matchedDoc.id);
        }
      }

      for (const docId of foundIds) {
        const liveDoc = docById.get(docId);
        if (!liveDoc && !/^(?:doc[-_]|[a-z0-9]{6,})/i.test(docId)) continue;
        resultMap.set(docId, {
          docId,
          title: liveDoc?.title || docId,
          kind: liveDoc?.kind ?? "doc",
          action,
        });
      }
    }
  }

  return Array.from(resultMap.values());
}

function DocRefKindIcon({ kind }: { kind: DocKind }) {
  switch (kind) {
    case "sheet":
      return <Table2 size={12.5} strokeWidth={1.85} className="shrink-0 text-emerald-600/85 dark:text-emerald-400/85" />;
    case "folder":
      return <Folder size={12.5} strokeWidth={1.85} className="shrink-0" style={{ color: "var(--ink-tertiary)" }} />;
    case "file":
      return <FileArchive size={12.5} strokeWidth={1.85} className="shrink-0 text-indigo-600/85 dark:text-indigo-400/85" />;
    case "code":
      return <FileCode2 size={12.5} strokeWidth={1.85} className="shrink-0 text-[var(--ink-secondary)]" />;
    case "doc":
    case "pdf":
    case "pdf_template":
      return <FileText size={12.5} strokeWidth={1.85} className="shrink-0 text-[var(--ink-secondary)]" />;
    default:
      return <File size={12.5} strokeWidth={1.85} className="shrink-0 text-[var(--ink-secondary)]" />;
  }
}

function MessageDocRefPills({
  docRefs,
  botId,
  onFocusLiveSurface,
  onOpenDoc,
}: {
  docRefs: MessageDocRef[];
  botId?: string | null;
  onFocusLiveSurface?: (
    surface: "file" | "terminal" | "web",
    opts?: { docId?: string | null; reviewId?: string | null; botId?: string | null },
  ) => void;
  onOpenDoc?: (docId: string) => void;
}) {
  if (docRefs.length === 0) return null;

  return (
    <div className="mt-2 flex w-full flex-wrap items-center gap-1.5">
      {docRefs.map((ref) => {
        const kindLabel = DOC_REF_KIND_LABEL[ref.kind] ?? "文档";
        const actionLabel = DOC_REF_ACTION_LABEL[ref.action] ?? "已更新";
        return (
          <div
            key={ref.docId}
            className="group/docpill inline-flex max-w-full items-center overflow-hidden rounded-[9px] transition-colors"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <button
              type="button"
              onClick={() => {
                if (onFocusLiveSurface) {
                  onFocusLiveSurface("file", {
                    docId: ref.docId,
                    botId: botId ?? null,
                  });
                } else {
                  onOpenDoc?.(ref.docId);
                }
              }}
              title={`在右侧预览 ${ref.title}`}
              className="tp-press inline-flex h-[27px] min-w-0 max-w-[268px] cursor-pointer items-center gap-1.5 border-0 bg-transparent pl-2.5 pr-2 text-left text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <DocRefKindIcon kind={ref.kind} />
              <span className="shrink-0 text-[11px] text-[var(--ink-tertiary)]">{kindLabel}</span>
              <span className="shrink-0 text-[var(--ink-muted)]">·</span>
              <span className="truncate font-medium text-[var(--ink-primary)]">{ref.title}</span>
              <span
                className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-medium leading-tight"
                style={{
                  background:
                    ref.action === "created"
                      ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                      : "color-mix(in srgb, var(--ink-primary) 7%, transparent)",
                  color:
                    ref.action === "created"
                      ? "var(--status-online)"
                      : "var(--ink-tertiary)",
                }}
              >
                {actionLabel}
              </span>
            </button>
            {onOpenDoc ? (
              <button
                type="button"
                title="在文件中查看"
                aria-label={`在文件中查看 ${ref.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDoc(ref.docId);
                }}
                className="tp-press inline-flex h-[27px] w-[26px] shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                style={{
                  borderLeft: "0.5px solid var(--edge-hairline)",
                }}
              >
                <ArrowUpRight size={12.5} strokeWidth={1.85} />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function CompactDiffAttachments({
  diffs,
  onResolveReview,
  onPreviewDiff,
  onFocusLiveSurface,
  onOpenDoc,
  onRefresh,
}: {
  diffs: ReviewDiffItem[];
  onResolveReview?: (id: string, decision: "accepted" | "reverted") => void;
  onPreviewDiff?: (rev: ReviewDiffItem) => void;
  onFocusLiveSurface?: (
    surface: "file" | "terminal" | "web",
    opts?: { docId?: string | null; reviewId?: string | null; botId?: string | null },
  ) => void;
  onOpenDoc: (docId: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);

  if (diffs.length === 0) return null;

  const totalAdd = diffs.reduce((acc, d) => acc + d.additions, 0);
  const totalDel = diffs.reduce((acc, d) => acc + d.deletions, 0);
  const pendingCount = diffs.filter((d) => d.status === "pending").length;
  const label =
    diffs.length === 1
      ? `已修改 《${diffs[0]!.targetTitle}》`
      : `已修改 ${diffs.length} 个文件`;

  return (
    <div className="mt-2 flex w-full flex-col gap-2">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="tp-press inline-flex max-w-full items-center gap-1.5 self-start rounded-[9px] px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
        style={{
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <FileCode2 size={12.5} className="shrink-0 text-[var(--ink-tertiary)]" />
        <span className="truncate font-medium text-[var(--ink-primary)]">{label}</span>
        <span className="font-mono-code shrink-0 text-[11px]" style={{ color: "var(--status-online)" }}>
          +{totalAdd}
        </span>
        <span className="font-mono-code shrink-0 text-[11px]" style={{ color: "var(--status-danger)" }}>
          -{totalDel}
        </span>
        {pendingCount > 0 ? (
          <span className="shrink-0 text-[10.5px] text-[var(--ink-tertiary)]">
            · 待确认
          </span>
        ) : null}
        {expanded ? (
          <ChevronDown size={11.5} className="shrink-0 opacity-65" />
        ) : (
          <ChevronRight size={11.5} className="shrink-0 opacity-65" />
        )}
      </button>

      {expanded ? (
        <div className="flex w-full flex-col gap-2">
          {diffs.map((rev) => (
            <InlineChangeCard
              key={rev.id}
              rev={rev}
              onResolve={(decision) => {
                if (onResolveReview) {
                  onResolveReview(rev.id, decision);
                } else {
                  void desktopApi
                    .resolveReview(rev.id, decision)
                    .then(() => onRefresh())
                    .catch(() => {});
                }
              }}
              onPreview={() => {
                if (onPreviewDiff) {
                  onPreviewDiff(rev);
                } else if (onFocusLiveSurface) {
                  onFocusLiveSurface("file", {
                    docId: rev.docId ?? null,
                    reviewId: rev.id,
                    botId: rev.botId,
                  });
                } else if (rev.docId) {
                  onOpenDoc(rev.docId);
                }
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function formatElapsedCompact(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 500) return null;
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min}m${sec}s` : `${min}m`;
}

function QuietToolTraceHeader({
  toolCalls,
  fallbackCount = 0,
}: {
  toolCalls: RecordedToolCall[];
  fallbackCount?: number;
}) {
  const [open, setOpen] = useState(false);
  const count = toolCalls.length > 0 ? toolCalls.length : fallbackCount;
  if (count <= 0) return null;
  const canExpand = toolCalls.length > 0;
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        disabled={!canExpand}
        onClick={() => canExpand && setOpen((v) => !v)}
        className={cn(
          "inline-flex w-fit items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] text-[var(--ink-muted)] transition-colors",
          canExpand ? "cursor-pointer hover:text-[var(--ink-secondary)]" : "cursor-default",
        )}
      >
        <span>{`已查看 ${count} 项`}</span>
        {canExpand ? (
          open ? <ChevronDown size={11} className="shrink-0 opacity-70" /> : <ChevronRight size={11} className="shrink-0 opacity-70" />
        ) : null}
      </button>
      {open && toolCalls.length > 0 ? (
        <div
          className="flex flex-col gap-0.5 rounded-[8px] px-2.5 py-1.5 text-[11px] text-[var(--ink-tertiary)]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {toolCalls.map((step, idx) => (
            <div key={step.id || `${step.name}-${idx}`} className="flex items-center gap-1.5 truncate">
              <Check size={10} className="shrink-0 text-[var(--ink-muted)]" />
              <span className="truncate font-medium text-[var(--ink-secondary)]">{step.name}</span>
              {step.summary ? <span className="truncate text-[var(--ink-muted)]">{step.summary}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SettledScaffoldingFooter({
  toolCalls,
  narrationSegments = [],
  isStopped,
  stoppedStatusText = null,
  isStoppedStatusOnlyBody = false,
  hasBodyText = true,
  stepCount = 0,
  elapsedMs,
  foldedWorkflowNode,
  onContinue,
}: {
  toolCalls: RecordedToolCall[];
  narrationSegments?: string[];
  isStopped: boolean;
  stoppedStatusText?: string | null;
  isStoppedStatusOnlyBody?: boolean;
  hasBodyText?: boolean;
  stepCount?: number;
  elapsedMs?: number | null;
  foldedWorkflowNode?: ReactNode;
  onContinue?: () => void | Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [continuing, setContinuing] = useState(false);

  const narrationCount = narrationSegments.length;
  const totalToolCount = toolCalls.length;
  const hasFoldedWorkflow = Boolean(foldedWorkflowNode);

  if (
    totalToolCount === 0 &&
    narrationCount === 0 &&
    !hasFoldedWorkflow &&
    (!isStopped || (isStoppedStatusOnlyBody && !onContinue))
  ) {
    return null;
  }

  const canExpand = toolCalls.length > 0 || narrationCount > 0 || hasFoldedWorkflow;
  const durationLabel = elapsedMs ? formatElapsedCompact(elapsedMs) : null;

  const summaryParts: string[] = [];
  if (!isStopped) {
    summaryParts.push("已完成");
  }
  if (stepCount > 0) {
    summaryParts.push(`${stepCount} 步`);
  }
  if (totalToolCount > 0) {
    summaryParts.push(`${totalToolCount} 次操作`);
  }
  if (narrationCount > 0 && stepCount === 0 && totalToolCount === 0) {
    summaryParts.push(`${narrationCount} 段草稿`);
  } else if (narrationCount > 0 && (stepCount > 0 || totalToolCount > 0)) {
    summaryParts.push(`${narrationCount} 段草稿`);
  }
  if (durationLabel && (!isStopped || totalToolCount > 0)) {
    summaryParts.push(`耗时 ${durationLabel}`);
  }
  if (summaryParts.length === 0 && canExpand) {
    summaryParts.push(isStopped ? "查阅过程" : "已完成 · 查阅过程");
  }
  const summaryLabel = summaryParts.join(" · ");

  const handleContinueClick = async () => {
    if (!onContinue || continuing) return;
    setContinuing(true);
    try {
      await onContinue();
    } finally {
      setContinuing(false);
    }
  };

  return (
    <div
      className={cn(hasBodyText && "mt-2 pt-1.5")}
      style={hasBodyText ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
    >
      {isStopped ? (
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {!isStoppedStatusOnlyBody ? (
              <span className="text-[11.5px] font-normal text-[var(--ink-tertiary)]">
                {stoppedStatusText ||
                  (totalToolCount > 0 && durationLabel ? `已停止 · 耗时 ${durationLabel}` : "已停止")}
              </span>
            ) : null}
            {canExpand ? (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                aria-expanded={expanded}
                className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[11px] text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-secondary)] cursor-pointer"
              >
                <span>{summaryLabel || "查阅过程"}</span>
                {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              </button>
            ) : null}
          </div>
          {onContinue ? (
            <button
              type="button"
              disabled={continuing}
              onClick={() => void handleContinueClick()}
              className="tp-press ml-auto inline-flex h-[24px] shrink-0 items-center gap-1 rounded-full px-3 text-[11.5px] font-medium transition-colors cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                color: "var(--ink-primary)",
              }}
            >
              {continuing ? <Loader2 size={10.5} className="animate-spin" /> : null}
              <span>{continuing ? "继续中…" : "继续"}</span>
            </button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {canExpand ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[11px] text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-secondary)] cursor-pointer"
            >
              <span>{summaryLabel}</span>
              {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            </button>
          ) : (
            <span className="text-[11px] text-[var(--ink-muted)]">已完成</span>
          )}
        </div>
      )}

      {expanded && canExpand ? (
        <div className="mt-2 flex flex-col gap-2 text-[11.5px]">
          {foldedWorkflowNode ? (
            <div className="flex flex-col gap-2">{foldedWorkflowNode}</div>
          ) : null}
          {narrationSegments.length > 0 ? (
            <div
              className="flex flex-col gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[var(--ink-secondary)]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {narrationSegments.map((seg, idx) => (
                <div
                  key={`narration-${idx}`}
                  className="whitespace-pre-wrap break-words text-[11.5px] leading-relaxed text-[var(--ink-tertiary)]"
                >
                  {seg}
                </div>
              ))}
            </div>
          ) : null}
          {toolCalls.length > 0 ? (
            <div
              className="flex flex-col gap-1 rounded-[8px] px-2.5 py-1.5"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {toolCalls.map((step, idx) => (
                <div
                  key={step.id || `${step.name}-${idx}`}
                  className="flex items-center gap-1.5 leading-snug"
                >
                  <Check size={10.5} className="shrink-0 text-[var(--status-online)]" />
                  <span className="font-mono-code shrink-0 font-medium text-[var(--ink-primary)]">
                    {step.name}
                  </span>
                  {step.summary && step.summary.trim() !== step.name ? (
                    <span className="min-w-0 flex-1 truncate text-[var(--ink-tertiary)]">
                      {step.summary.trim()}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface DiffLine {
  kind: "context" | "add" | "del" | "skip";
  text: string;
}

function buildUnifiedDiffLines(beforeText: string, afterText: string): DiffLine[] {
  const oldLines = beforeText ? beforeText.split(/\r?\n/) : [];
  const newLines = afterText ? afterText.split(/\r?\n/) : [];

  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1;
  }

  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const prefixCtxStart = Math.max(0, start - 2);
  const suffixCtxEndOld = Math.min(oldLines.length - 1, oldEnd + 2);

  const result: DiffLine[] = [];
  if (prefixCtxStart > 0) {
    result.push({ kind: "skip", text: `… 省略前文 ${prefixCtxStart} 行 …` });
  }
  for (let i = prefixCtxStart; i < start; i += 1) {
    result.push({ kind: "context", text: oldLines[i] ?? "" });
  }

  const midOld = oldLines.slice(start, oldEnd + 1);
  const midNew = newLines.slice(start, newEnd + 1);

  if (midOld.length * midNew.length <= 16_000) {
    const m = midOld.length;
    const n = midNew.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) {
          dp[i]![j] = (dp[i + 1]?.[j + 1] ?? 0) + 1;
        } else {
          dp[i]![j] = Math.max(dp[i + 1]?.[j] ?? 0, dp[i]?.[j + 1] ?? 0);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        result.push({ kind: "context", text: midOld[i] ?? "" });
        i += 1;
        j += 1;
      } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
        result.push({ kind: "del", text: midOld[i] ?? "" });
        i += 1;
      } else {
        result.push({ kind: "add", text: midNew[j] ?? "" });
        j += 1;
      }
    }
    while (i < m) {
      result.push({ kind: "del", text: midOld[i] ?? "" });
      i += 1;
    }
    while (j < n) {
      result.push({ kind: "add", text: midNew[j] ?? "" });
      j += 1;
    }
  } else {
    for (const line of midOld.slice(0, 60)) {
      result.push({ kind: "del", text: line });
    }
    if (midOld.length > 60) {
      result.push({ kind: "skip", text: `… 其余 ${midOld.length - 60} 行移除 …` });
    }
    for (const line of midNew.slice(0, 60)) {
      result.push({ kind: "add", text: line });
    }
    if (midNew.length > 60) {
      result.push({ kind: "skip", text: `… 其余 ${midNew.length - 60} 行新增 …` });
    }
  }

  for (let i = oldEnd + 1; i <= suffixCtxEndOld; i += 1) {
    result.push({ kind: "context", text: oldLines[i] ?? "" });
  }
  const trailingRemaining = oldLines.length - 1 - suffixCtxEndOld;
  if (trailingRemaining > 0) {
    result.push({ kind: "skip", text: `… 省略后文 ${trailingRemaining} 行 …` });
  }

  return result.slice(0, 140);
}

type ExtendedSkillShare = SkillSharePayload & {
  category?: string | null;
  authorName?: string;
};

function SkillShareCard({
  messageId,
  threadId,
  skill,
  installed,
  onRefresh,
}: {
  messageId: string;
  threadId: string;
  skill: SkillSharePayload;
  installed: boolean;
  onRefresh: () => Promise<void>;
}) {
  const [installing, setInstalling] = useState(false);
  const [locallyInstalled, setLocallyInstalled] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const ext = skill as ExtendedSkillShare;
  const authorLabel = ext.authorName?.trim() || skill.author?.trim() || "好友";
  const categoryLabel = ext.category?.trim() || "";
  const isInstalled = installed || locallyInstalled;

  const handleInstall = async () => {
    if (installing || isInstalled) return;
    setInstalling(true);
    setErrorText(null);
    try {
      const res = await desktopApi.importSharedSkill({
        messageId,
        threadId,
        skillShare: skill,
      });
      if (res.ok) {
        setLocallyInstalled(true);
        await onRefresh();
      } else {
        setErrorText(res.error || "安装失败");
      }
    } catch {
      setErrorText("安装失败");
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div
      className="flex w-full max-w-[380px] flex-col overflow-hidden rounded-[13px] text-left"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      <div className="flex items-start gap-2.5 px-3.5 pt-3 pb-2.5">
        <div
          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <Sparkles size={14} strokeWidth={1.75} className="text-[var(--ink-secondary)]" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
              {skill.name}
            </span>
            {categoryLabel ? (
              <span
                className="shrink-0 rounded-full px-2 py-[1px] text-[10.5px] text-[var(--ink-tertiary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {categoryLabel}
              </span>
            ) : skill.version ? (
              <span className="tp-tabular shrink-0 text-[11px] text-[var(--ink-muted)]">
                v{skill.version}
              </span>
            ) : null}
          </div>
          {skill.description ? (
            <div className="line-clamp-2 text-[12px] leading-[1.5] text-[var(--ink-secondary)]">
              {skill.description}
            </div>
          ) : null}
        </div>
      </div>

      <div
        className="flex items-center justify-between gap-2 px-3.5 py-2"
        style={{
          borderTop: "0.5px solid var(--edge-hairline)",
          background: "color-mix(in srgb, var(--bg-subtle) 45%, transparent)",
        }}
      >
        <span className="min-w-0 truncate text-[11.5px] text-[var(--ink-tertiary)]">
          {errorText ? (
            <span style={{ color: "var(--status-danger)" }}>{errorText}</span>
          ) : (
            `作者 ${authorLabel}`
          )}
        </span>
        <button
          type="button"
          disabled={isInstalled || installing}
          onClick={() => void handleInstall()}
          className={cn(
            "tp-press inline-flex h-[26px] shrink-0 items-center gap-1 rounded-full px-3 text-[11.5px] transition-colors",
            isInstalled ? "cursor-default" : "cursor-pointer",
          )}
          style={
            isInstalled
              ? {
                  background: "transparent",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-tertiary)",
                }
              : {
                  background: "var(--ink-primary)",
                  border: "none",
                  color: "var(--bg-canvas)",
                  fontWeight: 500,
                }
          }
        >
          {installing ? (
            <Loader2 size={11.5} className="animate-spin" />
          ) : isInstalled ? (
            <Check size={11.5} />
          ) : (
            <Download size={11.5} />
          )}
          <span>{installing ? "安装中…" : isInstalled ? "已安装" : "一键安装"}</span>
        </button>
      </div>
    </div>
  );
}

function QuotePill({
  quoted,
  align,
  inlineMembers,
}: {
  quoted: Message;
  align: "start" | "end";
  inlineMembers?: InlineMemberEntity[];
}) {
  const cleanPreview = quoted.text.replace(/\s+/g, " ").trim();
  return (
    <div
      className="flex max-w-[260px] items-center gap-1.5 overflow-hidden rounded-full px-2.5 py-1 text-[11.5px] leading-snug sm:max-w-[300px]"
      style={{
        alignSelf: align === "end" ? "flex-end" : "flex-start",
        background: "var(--bg-card)",
        color: "var(--ink-tertiary)",
      }}
    >
      <CornerUpLeft size={11.5} className="shrink-0" />
      <span className="max-w-[96px] shrink-0 truncate" style={{ color: "var(--ink-primary)", fontWeight: 500 }}>
        {quoted.role === "user" ? "你" : (quoted.senderName ?? "消息")}
      </span>
      <span className="min-w-0 truncate">
        {inlineMembers && inlineMembers.length > 0 && cleanPreview
          ? renderTextWithInlineMembers(cleanPreview, `quote-${quoted.id}`, inlineMembers)
          : cleanPreview}
      </span>
    </div>
  );
}

function Tool({
  label,
  disabled,
  danger,
  active,
  activeColor,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  danger?: boolean;
  active?: boolean;
  activeColor?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active !== undefined ? active : undefined}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="tp-icon-btn"
      style={{
        width: 26,
        height: 26,
        color: active && activeColor ? activeColor : danger ? "var(--status-danger)" : undefined,
        background:
          active && activeColor
            ? `color-mix(in srgb, ${activeColor} 12%, transparent)`
            : undefined,
      }}
    >
      {children}
    </button>
  );
}

type ExtendedAttachment = ChatAttachment & {
  syncStatus?: "pending" | "synced" | "failed";
  p2pPending?: boolean;
};

function isAttachmentPendingP2pSync(att: ChatAttachment, isRemoteMessage: boolean): boolean {
  const ext = att as ExtendedAttachment;
  if (ext.syncStatus === "pending" || ext.syncStatus === "failed" || ext.p2pPending) {
    return true;
  }
  if (!isRemoteMessage) return false;
  if (!att.id || att.id.startsWith("local-att-")) return false;
  const hasInlineData = Boolean(
    att.url && (att.url.startsWith("data:") || att.url.startsWith("blob:")),
  );
  return !att.localPath && !hasInlineData;
}

function MessageAttachmentsList({
  attachments,
  align,
  isRemoteMessage = false,
  projectId,
  onOpenPreview,
  onForwardAttachment,
  onRefresh,
}: {
  attachments: ChatAttachment[];
  align: "start" | "end";
  isRemoteMessage?: boolean;
  projectId?: string | null;
  onOpenPreview: (att: ChatAttachment) => void;
  onForwardAttachment: (att: ChatAttachment) => void;
  onRefresh: () => Promise<void>;
}) {
  const [failedImgIds, setFailedImgIds] = useState<Record<string, boolean>>({});
  const [syncingIds, setSyncingIds] = useState<Record<string, boolean>>({});
  const [copiedAttId, setCopiedAttId] = useState<string | null>(null);
  const [savingPdfStatus, setSavingPdfStatus] = useState<Record<string, "saving" | "saved" | "error">>({});

  const handleSavePdfToDocs = async (att: ChatAttachment) => {
    if (savingPdfStatus[att.id] === "saving") return;
    setSavingPdfStatus((prev) => ({ ...prev, [att.id]: "saving" }));
    try {
      const created = await desktopApi.createDoc({
        title: att.name.replace(/\.pdf$/i, "") || att.name,
        kind: "pdf",
        projectId: projectId ?? null,
        pdfUrl: att.url,
        pdfAttachmentId: att.id,
        pdfFileName: att.name,
        pdfSizeBytes: att.sizeBytes,
      });
      if (!created) {
        setSavingPdfStatus((prev) => ({ ...prev, [att.id]: "error" }));
        window.setTimeout(() => {
          setSavingPdfStatus((prev) => {
            const next = { ...prev };
            if (next[att.id] === "error") delete next[att.id];
            return next;
          });
        }, 2400);
        return;
      }
      await onRefresh();
      setSavingPdfStatus((prev) => ({ ...prev, [att.id]: "saved" }));
      window.setTimeout(() => {
        setSavingPdfStatus((prev) => {
          const next = { ...prev };
          if (next[att.id] === "saved") delete next[att.id];
          return next;
        });
      }, 2800);
    } catch {
      setSavingPdfStatus((prev) => ({ ...prev, [att.id]: "error" }));
      window.setTimeout(() => {
        setSavingPdfStatus((prev) => {
          const next = { ...prev };
          if (next[att.id] === "error") delete next[att.id];
          return next;
        });
      }, 2400);
    }
  };

  if (attachments.length === 0) return null;
  const images = attachments.filter((a) => a.kind === "image");
  const files = attachments.filter((a) => a.kind !== "image");

  const handleCopyAttachment = async (att: ChatAttachment) => {
    try {
      const pendingSync = Boolean(failedImgIds[att.id]) || isAttachmentPendingP2pSync(att, isRemoteMessage);
      if (pendingSync && !syncingIds[att.id]) {
        await handleRetrySync(att.id);
      }
      const resolvedUrl = att.url ? resolveAttachmentUrl(att.url) : "";
      let ok = false;
      // Prefer multi-file native clipboard resolver (resolves attachmentIds/fileUrls -> real NSURL on macOS NSPasteboard)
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
      } else if (att.kind === "image" && resolvedUrl && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        const res = await fetch(resolvedUrl);
        if (res.ok) {
          const blob = await res.blob();
          const mime = blob.type && blob.type.startsWith("image/") ? blob.type : "image/png";
          await navigator.clipboard.write([new ClipboardItem({ [mime]: blob })]);
          ok = true;
        }
      } else if (resolvedUrl || att.name) {
        await navigator.clipboard.writeText(att.localPath || resolvedUrl || att.name);
        ok = true;
      }
      if (ok) {
        setCopiedAttId(att.id);
        window.setTimeout(() => {
          setCopiedAttId((cur) => (cur === att.id ? null : cur));
        }, 1600);
      }
    } catch {
      // ignore clipboard errors
    }
  };

  const handleRetrySync = async (attId: string) => {
    if (syncingIds[attId]) return;
    setSyncingIds((prev) => ({ ...prev, [attId]: true }));
    try {
      const res = await desktopApi.syncAttachment(attId);
      if (res.ok) {
        setFailedImgIds((prev) => ({ ...prev, [attId]: false }));
        await onRefresh();
      }
    } finally {
      setSyncingIds((prev) => ({ ...prev, [attId]: false }));
    }
  };

  return (
    <div
      className={cn(
        "flex max-w-full flex-col gap-1.5",
        align === "end" ? "items-end" : "items-start",
      )}
    >
      {images.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap gap-2",
            align === "end" ? "justify-end" : "justify-start",
          )}
        >
          {images.map((img) => {
            const imgFailed = Boolean(failedImgIds[img.id]);
            const pendingSync = imgFailed || isAttachmentPendingP2pSync(img, isRemoteMessage);
            const isSyncing = Boolean(syncingIds[img.id]);

            return (
              <div key={img.id} className="group/att relative flex flex-col items-start gap-1">
                {imgFailed ? (
                  <div
                    className="flex h-[96px] w-[220px] flex-col items-center justify-center gap-1.5 rounded-[12px] px-3 text-center"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <span className="max-w-full truncate text-[12px] text-[var(--ink-secondary)]">
                      {img.name}
                    </span>
                    <button
                      type="button"
                      disabled={isSyncing}
                      onClick={() => void handleRetrySync(img.id)}
                      className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-strong)",
                      }}
                    >
                      <RefreshCw size={11} className={isSyncing ? "animate-spin" : undefined} />
                      <span>{isSyncing ? "同步中…" : "重试同步"}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    title={`${img.name} · 点击预览`}
                    onClick={() => onOpenPreview(img)}
                    className="tp-press overflow-hidden rounded-[13px] border-0 bg-[var(--bg-subtle)] p-0 cursor-zoom-in"
                    style={{ boxShadow: "0 0 0 0.5px var(--edge-hairline)" }}
                  >
                    <img
                      src={resolveAttachmentUrl(img.url)}
                      alt={img.name}
                      onError={() =>
                        setFailedImgIds((prev) => ({ ...prev, [img.id]: true }))
                      }
                      className="block max-h-[220px] max-w-[280px] object-cover transition-transform hover:scale-[1.015]"
                    />
                  </button>
                )}

                <div
                  className={cn(
                    "pointer-events-auto absolute top-1.5 right-1.5 flex items-center gap-1 transition-opacity",
                    copiedAttId === img.id ? "opacity-100" : "opacity-0 group-hover/att:opacity-100",
                  )}
                >
                  {pendingSync && !imgFailed ? (
                    <button
                      type="button"
                      title="重试同步图片"
                      disabled={isSyncing}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRetrySync(img.id);
                      }}
                      className="inline-flex h-[24px] items-center gap-1 rounded-full border-0 px-2 text-[10.5px] text-[var(--ink-primary)] cursor-pointer"
                      style={{
                        background: "color-mix(in srgb, var(--bg-elevated) 92%, transparent)",
                        boxShadow: "0 0 0 0.5px var(--edge-strong)",
                      }}
                    >
                      <RefreshCw size={10.5} className={isSyncing ? "animate-spin" : undefined} />
                      <span>重试同步</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label="复制图片"
                    title={copiedAttId === img.id ? "已复制，可直接 ⌘V 粘贴" : "复制图片文件（可直接 ⌘V 粘贴）"}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCopyAttachment(img);
                    }}
                    className="inline-flex h-[24px] items-center gap-1 rounded-full border-0 px-2 text-[11px] font-medium cursor-pointer transition-colors"
                    style={{
                      background:
                        copiedAttId === img.id
                          ? "color-mix(in srgb, var(--status-online) 16%, var(--bg-elevated))"
                          : "color-mix(in srgb, var(--bg-elevated) 94%, transparent)",
                      color: copiedAttId === img.id ? "var(--status-online)" : "var(--ink-primary)",
                      boxShadow: "0 0 0 0.5px var(--edge-strong)",
                      backdropFilter: "blur(8px)",
                    }}
                  >
                    {copiedAttId === img.id ? <Check size={11} strokeWidth={2.2} /> : <Copy size={11} />}
                    <span>{copiedAttId === img.id ? "已复制" : "复制"}</span>
                  </button>
                  <button
                    type="button"
                    aria-label="转发图片"
                    title="转发"
                    onClick={(e) => {
                      e.stopPropagation();
                      onForwardAttachment(img);
                    }}
                    className="inline-flex h-[24px] w-[24px] items-center justify-center rounded-full border-0 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "color-mix(in srgb, var(--bg-elevated) 92%, transparent)",
                      boxShadow: "0 0 0 0.5px var(--edge-strong)",
                      backdropFilter: "blur(8px)",
                    }}
                  >
                    <Forward size={11.5} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {files.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap gap-1.5",
            align === "end" ? "justify-end" : "justify-start",
          )}
        >
          {files.map((file) => {
            const canReveal = Boolean(file.localPath && window.threePace?.revealInFinder);
            const pendingSync = isAttachmentPendingP2pSync(file, isRemoteMessage);
            const isSyncing = Boolean(syncingIds[file.id]);
            const isPdf = file.mimeType === "application/pdf" || /\.pdf$/i.test(file.name);
            const pdfSaveState = savingPdfStatus[file.id];
            return (
              <div
                key={file.id}
                className="group/file inline-flex max-w-[390px] items-center gap-2 rounded-[12px] px-3 py-2 transition-colors"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <button
                  type="button"
                  onClick={() => onOpenPreview(file)}
                  className="flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left cursor-pointer"
                >
                  <FileText size={15.5} className="shrink-0 text-[var(--ink-secondary)]" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                      {file.name}
                    </span>
                    <span className="tp-tabular text-[11px] text-[var(--ink-tertiary)]">
                      {formatFileSize(file.sizeBytes)}
                      {pendingSync ? " · 待同步" : " · 点击预览"}
                    </span>
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-0.5">
                  {isPdf && !pendingSync ? (
                    <button
                      type="button"
                      disabled={pdfSaveState === "saving"}
                      title="将此 PDF 存入文件工作区"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleSavePdfToDocs(file);
                      }}
                      className="inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                      style={{
                        background:
                          pdfSaveState === "saved" ? "rgba(22, 163, 74, 0.08)" : "transparent",
                        border:
                          pdfSaveState === "saved"
                            ? "0.5px solid rgba(22, 163, 74, 0.35)"
                            : "0.5px solid var(--edge-hairline)",
                        color:
                          pdfSaveState === "saved"
                            ? "var(--status-online)"
                            : pdfSaveState === "error"
                              ? "var(--status-danger)"
                              : "var(--ink-secondary)",
                      }}
                    >
                      {pdfSaveState === "saving" ? (
                        <Loader2 size={10.5} className="animate-spin" />
                      ) : pdfSaveState === "saved" ? (
                        <Check size={10.5} strokeWidth={2.2} />
                      ) : (
                        <FilePlus2 size={10.5} strokeWidth={1.75} />
                      )}
                      <span>
                        {pdfSaveState === "saving"
                          ? "存入中"
                          : pdfSaveState === "saved"
                            ? "已存入文件"
                            : pdfSaveState === "error"
                              ? "存入失败"
                              : "存入文件"}
                      </span>
                    </button>
                  ) : null}

                  {pendingSync ? (
                    <button
                      type="button"
                      disabled={isSyncing}
                      onClick={() => void handleRetrySync(file.id)}
                      className="inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <RefreshCw size={10} className={isSyncing ? "animate-spin" : undefined} />
                      <span>{isSyncing ? "同步中" : "重试同步"}</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    aria-label="复制文件"
                    title={copiedAttId === file.id ? "已复制，可直接 ⌘V 粘贴" : "复制文件（可直接 ⌘V 粘贴）"}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCopyAttachment(file);
                    }}
                    className="inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background:
                        copiedAttId === file.id
                          ? "rgba(22, 163, 74, 0.10)"
                          : "var(--bg-subtle)",
                      border:
                        copiedAttId === file.id
                          ? "0.5px solid rgba(22, 163, 74, 0.35)"
                          : "0.5px solid var(--edge-hairline)",
                      color:
                        copiedAttId === file.id
                          ? "var(--status-online)"
                          : "var(--ink-primary)",
                    }}
                  >
                    {copiedAttId === file.id ? (
                      <Check size={11} strokeWidth={2.2} />
                    ) : (
                      <Copy size={11} />
                    )}
                    <span>{copiedAttId === file.id ? "已复制" : "复制"}</span>
                  </button>

                  <button
                    type="button"
                    aria-label="转发文件"
                    title="转发"
                    onClick={(e) => {
                      e.stopPropagation();
                      onForwardAttachment(file);
                    }}
                    className="tp-icon-btn text-[var(--ink-tertiary)] opacity-70 transition-opacity hover:text-[var(--ink-primary)] hover:opacity-100 group-hover/file:opacity-100 focus:opacity-100"
                    style={{ width: 24, height: 24 }}
                  >
                    <Forward size={12} />
                  </button>

                  {canReveal ? (
                    <button
                      type="button"
                      aria-label="在访达中显示"
                      title="在访达中显示"
                      onClick={() => {
                        if (file.localPath) {
                          void window.threePace?.revealInFinder(file.localPath);
                        }
                      }}
                      className="tp-icon-btn"
                      style={{ width: 24, height: 24 }}
                    >
                      <FolderOpen size={12.5} />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function InlineChangeCard({
  rev,
  onResolve,
  onPreview,
}: {
  rev: ReviewDiffItem;
  onResolve: (decision: "accepted" | "reverted") => void;
  onPreview: () => void;
}) {
  const [expanded, setExpanded] = useState(false);

  const diffLines = useMemo(
    () => (expanded ? buildUnifiedDiffLines(rev.beforeText, rev.afterText) : []),
    [expanded, rev.beforeText, rev.afterText],
  );

  return (
    <div
      className="flex w-full max-w-[540px] flex-col overflow-hidden rounded-[14px]"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-strong)",
        boxShadow: "var(--shadow-xs)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left cursor-pointer"
        >
          {expanded ? (
            <ChevronDown size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
          ) : (
            <ChevronRight size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
          )}
          <FileCode2 size={14} className="shrink-0 text-[var(--ink-secondary)]" />
          <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
            已修改《{rev.targetTitle}》
          </span>
          <span
            className="font-mono-code shrink-0 text-[11.5px]"
            style={{ color: "var(--status-online)" }}
          >
            +{rev.additions}
          </span>
          <span
            className="font-mono-code shrink-0 text-[11.5px]"
            style={{ color: "var(--status-danger)" }}
          >
            -{rev.deletions}
          </span>
          {rev.status === "accepted" ? (
            <span
              className="shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px]"
              style={{
                background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                color: "var(--status-online)",
              }}
            >
              已接受
            </span>
          ) : rev.status === "reverted" ? (
            <span
              className="shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px]"
              style={{
                background: "var(--bg-subtle)",
                color: "var(--ink-tertiary)",
              }}
            >
              已撤回
            </span>
          ) : null}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onPreview}
            className="tp-press inline-flex h-6 items-center gap-1 rounded-md border-0 bg-transparent px-2 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <ExternalLink size={11.5} />
            在右栏预览
          </button>

          {rev.status === "pending" ? (
            <>
              <button
                type="button"
                onClick={() => onResolve("reverted")}
                className="tp-press inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] cursor-pointer"
                style={{
                  background: "transparent",
                  border: "0.5px solid var(--edge-strong)",
                  color: "var(--ink-secondary)",
                }}
              >
                <Undo2 size={11} />
                撤回
              </button>
              <button
                type="button"
                onClick={() => onResolve("accepted")}
                className="tp-press inline-flex h-6 items-center gap-1 rounded-full border-0 px-2.5 text-[11.5px] font-medium cursor-pointer"
                style={{
                  background: "var(--ink-primary)",
                  color: "var(--bg-canvas)",
                }}
              >
                <Check size={11.5} strokeWidth={2.3} />
                接受
              </button>
            </>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <div
          className="font-mono-code max-h-[260px] overflow-auto py-1.5 text-[11.5px] leading-[1.55]"
          style={{
            borderTop: "0.5px solid var(--edge-hairline)",
            background: "var(--bg-subtle)",
          }}
        >
          {diffLines.length === 0 ? (
            <div className="px-3 py-2 text-[var(--ink-tertiary)]">{rev.summary || "无可见行级差异"}</div>
          ) : (
            diffLines.map((line, idx) => {
              if (line.kind === "skip") {
                return (
                  <div
                    key={idx}
                    className="px-3 py-0.5 text-center text-[10.5px] text-[var(--ink-muted)]"
                  >
                    {line.text}
                  </div>
                );
              }
              const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
              return (
                <div
                  key={idx}
                  className="flex whitespace-pre px-2.5"
                  style={{
                    background:
                      line.kind === "add"
                        ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                        : line.kind === "del"
                          ? "color-mix(in srgb, var(--status-danger) 12%, transparent)"
                          : "transparent",
                    color:
                      line.kind === "add"
                        ? "var(--status-online)"
                        : line.kind === "del"
                          ? "var(--status-danger)"
                          : "var(--ink-secondary)",
                  }}
                >
                  <span className="mr-2 inline-block w-3 shrink-0 select-none opacity-75">
                    {prefix}
                  </span>
                  <span>{line.text || " "}</span>
                </div>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

const ACTION_STATUS_META: Record<
  ActionCardPayload["status"],
  { label: string; tone: "neutral" | "online" | "warning" | "danger" }
> = {
  pending: { label: "等你确认", tone: "warning" },
  approved_once: { label: "已批准", tone: "neutral" },
  approved_session: { label: "本会话已允许", tone: "online" },
  approved_always: { label: "已一直允许", tone: "online" },
  signed_in: { label: "已登录", tone: "online" },
  denied: { label: "已拒绝", tone: "danger" },
};

function ApprovalBubbleContent({
  card,
  localActorIds,
  isRemoteBot = false,
  ownerName,
  onResolve,
}: {
  card: ActionCardPayload;
  localActorIds: ReadonlySet<string>;
  isRemoteBot?: boolean;
  ownerName?: string;
  onResolve: (decision: "approved_once" | "approved_always" | "denied" | "signed_in") => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const isExecutionPlan = card.kind === "execution_plan";
  const KindIcon = isExecutionPlan
    ? ClipboardList
    : card.kind === "login_required"
      ? KeyRound
      : ShieldAlert;

  const requiredApprovals = card.requiredApprovals ?? 0;
  const isMultisig = requiredApprovals > 1;
  const currentApprovals = card.approvals?.length ?? 0;
  const isEligibleApprover =
    !card.eligibleApproverIds ||
    card.eligibleApproverIds.length === 0 ||
    card.eligibleApproverIds.some((id) => localActorIds.has(id));
  const isBusinessApproval = card.approvalScope === "business";
  const isLocalRequester = Boolean(
    card.requesterUserId && localActorIds.has(card.requesterUserId),
  );
  const waitingForBusinessRequester = Boolean(
    isBusinessApproval &&
      card.requesterName &&
      ((card.requesterUserId && !isLocalRequester) || !isEligibleApprover),
  );
  const waitingForRemoteOwner = Boolean(isRemoteBot && !isBusinessApproval);
  const hasLocalApproved = Boolean(
    card.approvals?.some((a) => localActorIds.has(a.actorId)),
  );
  const hasDetails = Boolean(
    (card.planSteps && card.planSteps.length > 0) ||
      (card.planDispatches && card.planDispatches.length > 0),
  );

  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <div className="flex items-start gap-2">
        <span
          className="mt-0.5 inline-flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-full"
          style={{
            background: "rgba(217, 119, 6, 0.14)",
            color: "#d97706",
          }}
        >
          <KindIcon size={11.5} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium leading-[1.35] text-[var(--ink-primary)]">
            <span>
              {card.kind === "login_required" ? `需要登录 · ${card.targetName}` : card.targetName}
            </span>
            {isMultisig ? (
              <span className="tp-tabular rounded-full bg-amber-500/12 px-1.5 py-[1px] text-[10.5px] font-normal text-amber-700 dark:text-amber-400">
                已同意 {currentApprovals} / {requiredApprovals}
              </span>
            ) : null}
          </div>
          {card.actionSummary ? (
            <div className="mt-0.5 line-clamp-2 text-[12.5px] leading-[1.45] text-[var(--ink-secondary)]">
              {card.actionSummary}
            </div>
          ) : null}
        </div>
      </div>

      {hasDetails ? (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => setDetailsOpen((v) => !v)}
            className="inline-flex items-center gap-1 self-start border-0 bg-transparent p-0 text-[11.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            {detailsOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
            <span>{detailsOpen ? "收起执行详情" : "查看执行详情"}</span>
          </button>

          {detailsOpen ? (
            <div
              className="flex flex-col gap-1.5 rounded-[10px] px-2.5 py-2"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {card.planSteps?.map((step, idx) => (
                <div
                  key={`${idx}-${step.slice(0, 24)}`}
                  className="flex items-start gap-1.5 text-[12px] leading-[1.45] text-[var(--ink-primary)]"
                >
                  <span className="tp-tabular min-w-[16px] shrink-0 pt-[1px] text-[11px] font-medium text-[var(--ink-tertiary)]">
                    {idx + 1}.
                  </span>
                  <span className="min-w-0 flex-1 break-words">{step}</span>
                </div>
              ))}
              {card.planDispatches?.map((dispatch, idx) => (
                <div
                  key={`${idx}-${dispatch.botName}`}
                  className="flex items-start gap-1.5 text-[11.5px] leading-[1.45] text-[var(--ink-secondary)]"
                >
                  <span className="shrink-0 font-medium text-[var(--ink-primary)]">
                    {dispatch.botName}
                  </span>
                  <span className="min-w-0 flex-1 break-words">{dispatch.task}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {waitingForBusinessRequester ? (
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-normal text-[var(--ink-secondary)]"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <span
              aria-hidden="true"
              className="inline-block h-[6px] w-[6px] shrink-0 rounded-full animate-pulse"
              style={{ background: "var(--status-warning)" }}
            />
            <span>等待派单人 {card.requesterName} 拍板中…</span>
          </span>
        ) : waitingForRemoteOwner ? (
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-normal text-[var(--ink-secondary)]"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <span
              aria-hidden="true"
              className="inline-block h-[6px] w-[6px] shrink-0 rounded-full animate-pulse"
              style={{ background: "var(--status-warning)" }}
            />
            <span>等待 {ownerName || "主人"} 审批中…</span>
          </span>
        ) : !isEligibleApprover ? (
          <span className="text-[11.5px] font-normal text-[var(--ink-tertiary)]">
            等待有权限成员审批
          </span>
        ) : isMultisig && hasLocalApproved ? (
          <span className="text-[11.5px] font-normal text-[var(--ink-tertiary)]">
            你已同意（{currentApprovals} / {requiredApprovals}），等待其他成员审批
          </span>
        ) : card.kind === "login_required" ? (
          <>
            <Button variant="primary" size="xs" onClick={() => onResolve("signed_in")}>
              已登录，继续
            </Button>
            <Button variant="ghost" size="xs" onClick={() => onResolve("denied")}>
              拒绝
            </Button>
          </>
        ) : isExecutionPlan ? (
          <>
            <Button variant="primary" size="xs" onClick={() => onResolve("approved_once")}>
              批准执行
            </Button>
            <Button variant="secondary" size="xs" onClick={() => onResolve("denied")}>
              拒绝
            </Button>
          </>
        ) : (
          <>
            <Button variant="primary" size="xs" onClick={() => onResolve("approved_once")}>
              批准执行
            </Button>
            <Button variant="secondary" size="xs" onClick={() => onResolve("approved_always")}>
              一直允许
            </Button>
            <Button variant="danger" size="xs" onClick={() => onResolve("denied")}>
              拒绝
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export interface UnifiedBotChainBubbleProps {
  firstMsg: Message;
  bot?: Bot;
  quoted?: Message;
  inlineMembers?: InlineMemberEntity[];
  isHot: boolean;
  anyPinned?: boolean;
  /** Native raw session ONLY: cardless full-width layout. */
  cardless?: boolean;
  children: ReactNode;
  liveTailFooter?: ReactNode;
  launchActionsFooter?: ReactNode;
}

export function UnifiedBotChainBubble({
  firstMsg,
  bot,
  quoted,
  inlineMembers,
  isHot,
  anyPinned = false,
  cardless = false,
  children,
  liveTailFooter,
  launchActionsFooter,
}: UnifiedBotChainBubbleProps) {
  const rawFirst = firstMsg as Message & {
    senderAvatarShape?: Bot["avatarShape"] | null;
    senderAvatarColor?: string | null;
  };
  const name = firstMsg.senderName ?? bot?.name ?? "AI";
  const rowGutter = BOT_AVATAR + 8;
  const botAccentColor = botInk(
    bot ?? {
      id: firstMsg.senderBotId ?? firstMsg.actionCard?.botId ?? firstMsg.id,
      name,
      avatarColor: rawFirst.senderAvatarColor ?? undefined,
    },
  );
  const avatarTurnPhase: BotTurnPhase | null = isHot
    ? bot && isActiveBotTurnPhase(bot.turnPhase)
      ? bot.turnPhase!
      : "thinking"
    : null;

  const chainBotId = bot?.id ?? firstMsg.senderBotId ?? firstMsg.actionCard?.botId ?? null;

  if (!cardless) {
    const avatarEl = (
      <BotAvatar
        bot={
          bot ?? {
            id: firstMsg.senderBotId ?? firstMsg.actionCard?.botId ?? firstMsg.id,
            name,
            avatarShape: rawFirst.senderAvatarShape ?? undefined,
            avatarColor: rawFirst.senderAvatarColor ?? undefined,
          }
        }
        state={avatarTurnPhase ? (avatarStateForTurnPhase(avatarTurnPhase) ?? undefined) : undefined}
        size={BOT_AVATAR}
      />
    );

    return (
      <div className="group/chain relative flex w-full min-w-0 flex-col gap-1.5 hover:z-30 focus-within:z-30">
        <div className="flex min-w-0 items-center gap-2" style={{ paddingLeft: rowGutter }}>
          <span className="shrink-0 text-[var(--ink-tertiary)]" style={{ fontSize: 12.5 }}>
            {name}
          </span>
          {anyPinned ? (
            <Pin size={11} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
          ) : null}
        </div>

        {quoted ? (
          <div style={{ paddingLeft: rowGutter }} className="flex min-w-0 max-w-full">
            <QuotePill quoted={quoted} align="start" inlineMembers={inlineMembers} />
          </div>
        ) : null}

        <div className="flex items-start gap-2">
          <div className="shrink-0" style={{ width: BOT_AVATAR }}>
            {chainBotId ? (
              <button
                type="button"
                aria-label={`查看 ${name} 的 Bot 名片`}
                title={`查看 ${name} 的 Bot 名片`}
                onClick={() => openBotProfile(chainBotId)}
                className="tp-press block cursor-pointer border-0 bg-transparent p-0"
              >
                {avatarEl}
              </button>
            ) : (
              avatarEl
            )}
          </div>

          <div
            className="flex min-w-0 flex-col items-start gap-1.5"
            style={{ maxWidth: `calc(100% - ${rowGutter}px)` }}
          >
            <div
              className={cn(
                "tp-msg-bubble-body relative flex max-w-full flex-col rounded-[16px] rounded-bl-[5px] px-3.5 py-2.5 break-words transition-all",
                isHot ? "tp-bot-bubble-live" : "tp-bot-bubble",
              )}
              style={
                {
                  fontSize: 14.5,
                  lineHeight: 1.55,
                  color: "var(--ink-primary)",
                  "--tp-bot-accent": botAccentColor,
                } as CSSProperties
              }
            >
              {children}
              {liveTailFooter ? (
                <div
                  className="mt-2.5 pt-2"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  {liveTailFooter}
                </div>
              ) : null}
            </div>

            {launchActionsFooter}
          </div>
        </div>
      </div>
    );
  }

  const chainTimeLabel = firstMsg.createdAt
    ? new Date(firstMsg.createdAt).toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "";
  const chainModelLabel = bot?.model?.trim() || "";
  const chainAvatarEl = (
    <BotAvatar
      bot={
        bot ?? {
          id: firstMsg.senderBotId ?? firstMsg.actionCard?.botId ?? firstMsg.id,
          name,
          avatarShape: rawFirst.senderAvatarShape ?? undefined,
          avatarColor: rawFirst.senderAvatarColor ?? undefined,
        }
      }
      state={avatarTurnPhase ? (avatarStateForTurnPhase(avatarTurnPhase) ?? undefined) : undefined}
      size={22}
    />
  );

  return (
    <div className="group/chain relative flex w-full min-w-0 flex-col gap-1.5 hover:z-30 focus-within:z-30">
      <div className="flex min-w-0 items-center gap-2">
        {chainBotId ? (
          <button
            type="button"
            aria-label={`查看 ${name} 的 Bot 名片`}
            title={`查看 ${name} 的 Bot 名片`}
            onClick={() => openBotProfile(chainBotId)}
            className="tp-press block shrink-0 cursor-pointer border-0 bg-transparent p-0"
          >
            {chainAvatarEl}
          </button>
        ) : (
          <div className="shrink-0">{chainAvatarEl}</div>
        )}
        <span className="shrink-0 font-medium text-[var(--ink-primary)]" style={{ fontSize: 13 }}>
          {name}
        </span>
        {chainModelLabel ? (
          <span className="truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)]">
            {chainModelLabel}
          </span>
        ) : null}
        {chainTimeLabel ? (
          <span className="tp-tabular shrink-0 text-[11px] text-[var(--ink-muted)] select-none">
            {chainTimeLabel}
          </span>
        ) : null}
        {anyPinned ? (
          <Pin size={11} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
        ) : null}
      </div>

      {quoted ? (
        <div className="flex min-w-0 max-w-full">
          <QuotePill quoted={quoted} align="start" inlineMembers={inlineMembers} />
        </div>
      ) : null}

      <div className="flex w-full min-w-0 flex-col items-start gap-1.5">
        <div
          className="tp-msg-bubble-body relative flex w-full min-w-0 max-w-full flex-col bg-transparent p-0 break-words"
          style={
            {
              fontSize: 14.5,
              lineHeight: 1.6,
              color: "var(--ink-primary)",
              "--tp-bot-accent": botAccentColor,
            } as CSSProperties
          }
        >
          {children}
          {liveTailFooter ? (
            <div
              className="mt-2.5 pt-2"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              {liveTailFooter}
            </div>
          ) : null}
        </div>

        {launchActionsFooter}
      </div>
    </div>
  );
}

export const MessageBubbleRow = memo(function MessageBubbleRow({
  msg,
  quoted,
  bot,
  friends,
  groupBots,
  inlineMembers,
  skills,
  reviewDiffs,
  modelOptions,
  blindTaskLineId,
  isSearchMatch = false,
  isActiveSearchMatch = false,
  isFlashHighlighted = false,
  isStreaming = false,
  isTriggeredByMe = false,
  showWakeMember = false,
  threadKind,
  threadTargetId,
  projectId,
  readReceipts,
  multiSelectMode = false,
  isSelected = false,
  onToggleSelect,
  onEnterMultiSelect,
  onReply,
  onTogglePin,
  onPickBot,
  onMentionBot,
  onResolveCard,
  onResolveReview,
  onPreviewDiff,
  onFocusLiveSurface,
  onStopRun,
  onFocusTask,
  onSendToTerminal,
  onEnterExecuteFromInterview,
  launchActions,
  unifiedChainMode = false,
  unifiedChainIsFirst = true,
  unifiedChainIsLast = true,
  cardless = false,
  onOpenDoc,
  onRefresh,
}: MessageBubbleRowProps) {
  const { snapshot } = useAppState();
  const [copied, setCopied] = useState(false);
  const [nearBottomEdge, setNearBottomEdge] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(msg.text);
  const [busyAction, setBusyAction] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<ChatAttachment | null>(null);
  const [previewLocalFile, setPreviewLocalFile] = useState<FilePreviewTarget | null>(null);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);
  const [pickOpen, setPickOpen] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [poppingEmoji, setPoppingEmoji] = useState<string | null>(null);
  const [pickingBotId, setPickingBotId] = useState<string | null>(null);
  const [guardrailOpen, setGuardrailOpen] = useState(false);
  const [guardrailNote, setGuardrailNote] = useState("");
  const [guardrailScope, setGuardrailScope] = useState<"bot" | "project">("bot");
  const [guardrailSaving, setGuardrailSaving] = useState(false);
  const [guardrailError, setGuardrailError] = useState<string | null>(null);
  const [coldWorkflowExpanded, setColdWorkflowExpanded] = useState(false);
  const [coldFilesExpanded, setColdFilesExpanded] = useState(false);
  const [guardrailBadge, setGuardrailBadge] = useState<string | null>(null);
  const emojiPopoverRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const pickPopoverRef = useRef<HTMLDivElement | null>(null);
  const guardrailPopoverRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const guardrailBadgeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (guardrailBadgeTimerRef.current !== null) {
        window.clearTimeout(guardrailBadgeTimerRef.current);
        guardrailBadgeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setGuardrailOpen(false);
    setGuardrailNote("");
    setGuardrailError(null);
    setGuardrailBadge(null);
    setMoreMenuOpen(false);
    setEmojiPickerOpen(false);
  }, [msg.id]);

  useEffect(() => {
    if (!emojiPickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (emojiPopoverRef.current?.contains(e.target as Node | null)) return;
      setEmojiPickerOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setEmojiPickerOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [emojiPickerOpen]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current?.contains(e.target as Node | null)) return;
      setMoreMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!guardrailOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (guardrailSaving) return;
      if (guardrailPopoverRef.current?.contains(e.target as Node | null)) return;
      setGuardrailOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !guardrailSaving) setGuardrailOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [guardrailOpen, guardrailSaving]);

  const speakingMessageId = useSyncExternalStore(subscribeTts, getSpeakingMessageId);
  const isSpeaking = speakingMessageId === msg.id;
  const ttsSupported = isTtsSupported();

  useEffect(() => {
    if (!pickOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (pickPopoverRef.current?.contains(e.target as Node | null)) return;
      setPickOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [pickOpen]);

  const rawMsg = msg as Message & {
    isRemoteFriend?: boolean;
    senderFriendId?: string | null;
    senderAvatarUrl?: string | null;
    senderId?: string | null;
    botId?: string | null;
    senderAvatarShape?: Bot["avatarShape"] | null;
    senderAvatarColor?: string | null;
  };

  const resolvedBot = useMemo(() => {
    const allBots = snapshot.bots;
    const candidateIds = [
      bot?.id,
      msg.senderBotId,
      rawMsg.senderId,
      rawMsg.botId,
      msg.actionCard?.botId,
    ].filter((id): id is string => Boolean(id && id.trim()));

    for (const id of candidateIds) {
      const found = allBots.find((b) => b.id === id);
      if (found) return found;
    }

    const candidateNames = [bot?.name, msg.senderName, msg.actionCard?.botName]
      .map((n) => n?.trim().toLowerCase())
      .filter((n): n is string => Boolean(n));

    for (const needle of candidateNames) {
      const matches = allBots.filter((b) => b.name.trim().toLowerCase() === needle);
      if (matches.length > 0) {
        return matches.find((b) => Boolean(b.avatarShape || b.avatarColor)) ?? matches[0];
      }
    }

    return bot;
  }, [
    snapshot.bots,
    bot,
    msg.senderBotId,
    msg.senderName,
    msg.actionCard?.botId,
    msg.actionCard?.botName,
    rawMsg.senderId,
    rawMsg.botId,
  ]);

  const liveTaskLeadBot = useMemo(() => {
    if (!msg.liveTaskCard) return resolvedBot;
    if (msg.liveTaskCard.leadBotId) {
      const found = snapshot.bots.find((b) => b.id === msg.liveTaskCard?.leadBotId);
      if (found) return found;
    }
    return resolvedBot;
  }, [msg.liveTaskCard, resolvedBot, snapshot.bots]);

  const isRemoteBot = Boolean(resolvedBot?.isRemoteFriendBot);
  const canApproveLiveTask = Boolean(isTriggeredByMe);

  const effectiveProjectId = useMemo(() => {
    if (projectId) return projectId;
    const matchedThread = snapshot.threads.find((t) => t.id === msg.threadId);
    if (matchedThread?.projectId) return matchedThread.projectId;
    const matchedGroup = snapshot.groups.find((g) => g.threadId === msg.threadId);
    return matchedGroup?.projectId ?? null;
  }, [projectId, snapshot.threads, snapshot.groups, msg.threadId]);

  const handleOpenGuardrail = (forceOpen?: boolean) => {
    setGuardrailError(null);
    setGuardrailOpen((prev) => {
      const next = forceOpen !== undefined ? forceOpen : !prev;
      if (next) {
        const hasBot = Boolean(resolvedBot?.id ?? msg.senderBotId ?? rawMsg.botId);
        setGuardrailScope(!hasBot && effectiveProjectId ? "project" : "bot");
      }
      return next;
    });
  };

  const handleSubmitGuardrail = async () => {
    const trimmed = guardrailNote.trim();
    if (!trimmed || guardrailSaving) return;
    const effectiveScope: "bot" | "project" = effectiveProjectId ? guardrailScope : "bot";
    const targetBotId = resolvedBot?.id ?? msg.senderBotId ?? rawMsg.botId ?? undefined;
    setGuardrailSaving(true);
    setGuardrailError(null);
    try {
      const res = await desktopApi.createGuardrailFromMistake({
        threadId: msg.threadId,
        messageId: msg.id,
        botId: targetBotId,
        projectId: effectiveProjectId ?? undefined,
        note: trimmed,
        scope: effectiveScope,
      });
      if (!res.ok) {
        setGuardrailError(res.error ?? "沉淀护栏失败，请重试");
        return;
      }
      setGuardrailOpen(false);
      setGuardrailNote("");
      const badge =
        res.kind === "hard_block"
          ? "已沉淀为硬拦截护栏"
          : `已写入工程铁律 · ${res.activeSoftCount ?? 1}/${res.maxSoftCount ?? 15}`;
      setGuardrailBadge(badge);
      if (guardrailBadgeTimerRef.current !== null) {
        window.clearTimeout(guardrailBadgeTimerRef.current);
      }
      guardrailBadgeTimerRef.current = window.setTimeout(() => {
        setGuardrailBadge(null);
        guardrailBadgeTimerRef.current = null;
      }, 8000);
      void onRefresh();
    } catch {
      setGuardrailError("无法连接本机服务，请重试");
    } finally {
      setGuardrailSaving(false);
    }
  };

  const localActorIds = useMemo(() => {
    const ids = new Set<string>(["me"]);
    if (snapshot.me?.id) ids.add(snapshot.me.id);
    if (snapshot.me?.irohNodeId) ids.add(snapshot.me.irohNodeId);
    return ids;
  }, [snapshot.me?.id, snapshot.me?.irohNodeId]);

  const isMatchedBotMessage = msg.role === "bot" && Boolean(resolvedBot);
  const isRemoteHuman =
    !isMatchedBotMessage &&
    Boolean(
      rawMsg.isRemoteFriend ||
        rawMsg.senderFriendId ||
        (!msg.senderBotId &&
          !rawMsg.botId &&
          !msg.actionCard?.botId &&
          msg.role !== "user" &&
          msg.role !== "system"),
    );

  const matchedFriend = useMemo(() => {
    if (!isRemoteHuman || !friends || friends.length === 0) return undefined;
    if (rawMsg.senderFriendId) {
      const byId = friends.find((f) => f.id === rawMsg.senderFriendId);
      if (byId) return byId;
    }
    if (msg.senderName) {
      const needle = msg.senderName.trim().toLowerCase();
      const byName = friends.find((f) => f.name.trim().toLowerCase() === needle);
      if (byName) return byName;
    }
    return undefined;
  }, [isRemoteHuman, friends, rawMsg.senderFriendId, msg.senderName]);

  const matchedDiffs = useMemo(() => {
    if (!reviewDiffs || reviewDiffs.length === 0 || msg.role !== "bot" || isRemoteHuman) return [];
    const explicitIds = new Set(msg.reviewDiffIds ?? []);
    return reviewDiffs.filter((rev) => {
      if (explicitIds.has(rev.id)) return true;
      if (msg.senderBotId && rev.botId === msg.senderBotId) {
        return Math.abs(rev.createdAt - msg.createdAt) <= 15_000;
      }
      return false;
    });
  }, [reviewDiffs, msg.role, isRemoteHuman, msg.reviewDiffIds, msg.senderBotId, msg.createdAt]);

  const effectiveInlineMembers = useMemo<InlineMemberEntity[]>(() => {
    if (inlineMembers && inlineMembers.length > 0) return inlineMembers;
    const items: InlineMemberEntity[] = [];
    const seen = new Set<string>();
    const add = (item: InlineMemberEntity) => {
      const key = item.name.trim().toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      items.push(item);
    };
    if (groupBots) {
      for (const gb of groupBots) {
        add({ id: gb.id, name: gb.name, kind: "bot", bot: gb });
      }
    } else if (resolvedBot) {
      add({ id: resolvedBot.id, name: resolvedBot.name, kind: "bot", bot: resolvedBot });
    }
    if (friends) {
      for (const f of friends) {
        add({ id: f.id, name: f.name, kind: "human", avatarUrl: f.avatarUrl });
      }
    }
    if (snapshot.me?.name?.trim()) {
      add({
        id: snapshot.me.id || "me",
        name: snapshot.me.name,
        kind: "human",
        avatarUrl: snapshot.me.avatarUrl,
      });
    }
    return items;
  }, [inlineMembers, groupBots, resolvedBot, friends, snapshot.me]);

  if (msg.role === "system") {
    return (
      <div id={`msg-${msg.id}`} data-message-id={msg.id} className="flex w-full justify-center">
        <span
          className={cn(
            "rounded-full px-3 py-1",
            (isActiveSearchMatch || isFlashHighlighted) && "ring-2 ring-[var(--ink-primary)]",
          )}
          style={{ fontSize: 12, color: "var(--ink-tertiary)", background: "var(--bg-card)" }}
        >
          {msg.text}
        </span>
      </div>
    );
  }

  const handleCopy = () => {
    const finishCopied = () => {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1200);
    };
    const textToCopy = (msg.text || "").trim();
    if (!textToCopy && (msg.attachments?.length ?? 0) > 0) {
      const atts = msg.attachments!;
      void copyItemsToSystemClipboard({
        attachmentIds: atts.map((a) => a.id),
        fileUrls: atts.map((a) => a.url).filter((u): u is string => Boolean(u)),
      })
        .then(async (res) => {
          if (res.ok) {
            finishCopied();
            return;
          }
          const firstAtt = atts[0]!;
          const resolvedUrl = firstAtt.url ? resolveAttachmentUrl(firstAtt.url) : "";
          if (window.threePace?.copyAttachmentToClipboard) {
            const ok = await window.threePace.copyAttachmentToClipboard({
              localPath: firstAtt.localPath,
              url: resolvedUrl,
              name: firstAtt.name,
            });
            if (ok) finishCopied();
          }
        })
        .catch(() => {});
      return;
    }
    void navigator.clipboard
      .writeText(msg.text)
      .then(finishCopied)
      .catch(() => {});
  };

  const handleDelete = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const ok = await desktopApi.deleteMessage(msg.threadId, msg.id);
      if (ok) await onRefresh();
    } catch {
      // ignore rejection
    } finally {
      setBusyAction(false);
    }
  };

  const handleRegenerate = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const ok = await desktopApi.retryOrEditMessage(msg.threadId, msg.id);
      if (ok) await onRefresh();
    } catch {
      // ignore rejection
    } finally {
      setBusyAction(false);
    }
  };

  const handleSubmitEdit = async () => {
    const trimmed = editDraft.trim();
    if (!trimmed || busyAction) return;
    setBusyAction(true);
    try {
      const ok = await desktopApi.retryOrEditMessage(msg.threadId, msg.id, trimmed);
      if (ok) {
        setEditing(false);
        await onRefresh();
      }
    } catch {
      // ignore rejection
    } finally {
      setBusyAction(false);
    }
  };

  const skill = msg.skillShare;
  const skillInstalled = skill
    ? skills.some((s) => (s.id === skill.skillId || s.slug === skill.slug) && s.installed)
    : false;
  const isRedundantSkillShareText = Boolean(
    msg.kind === "skill_share" &&
      skill &&
      msg.text.trim() === `分享技能：${skill.name}`,
  );

  const attachments = msg.attachments ?? [];
  const isSyntheticAttachmentText =
    attachments.length > 0 &&
    (msg.text === "[图片]" || /^\[文件:\s*.+\]$/.test(msg.text.trim()));

  const handleOpenForwardMessage = () => {
    setForwardTarget({
      sourceThreadId: msg.threadId,
      messageId: msg.id,
      text: msg.text,
      attachments: attachments.length > 0 ? attachments : undefined,
      title: skill ? `技能：${skill.name}` : undefined,
    });
  };

  const handleOpenForwardAttachment = (att: ChatAttachment) => {
    setForwardTarget({
      sourceThreadId: msg.threadId,
      attachments: [att],
      title: att.name,
    });
  };

  const buildLocalFileAttachment = (rawFilePath: string, label: string): ChatAttachment => {
    let filePath = rawFilePath.trim();
    if (/^file:\/\//i.test(filePath)) {
      const stripped = filePath.replace(/^file:\/\//i, "");
      try {
        filePath = decodeURIComponent(stripped);
      } catch {
        filePath = stripped;
      }
    }
    const fileName = filePath.split(/[\\/]/).pop() || "file";
    const cleanName = label.trim() || fileName;
    const extTarget = /\.[a-z0-9]+$/i.test(fileName) ? fileName.toLowerCase() : cleanName.toLowerCase();
    const isImage = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(extTarget);
    const mimeType = extTarget.endsWith(".pdf")
      ? "application/pdf"
      : extTarget.endsWith(".png")
        ? "image/png"
        : extTarget.endsWith(".jpg") || extTarget.endsWith(".jpeg")
          ? "image/jpeg"
          : extTarget.endsWith(".gif")
            ? "image/gif"
            : extTarget.endsWith(".webp")
              ? "image/webp"
              : extTarget.endsWith(".svg")
                ? "image/svg+xml"
                : extTarget.endsWith(".bmp")
                  ? "image/bmp"
                  : extTarget.endsWith(".avif")
                    ? "image/avif"
                    : extTarget.endsWith(".mp4") || extTarget.endsWith(".m4v")
                      ? "video/mp4"
                      : extTarget.endsWith(".mov")
                        ? "video/quicktime"
                        : extTarget.endsWith(".webm")
                          ? "video/webm"
                          : extTarget.endsWith(".md") || extTarget.endsWith(".markdown") || extTarget.endsWith(".mdx")
                            ? "text/markdown"
                            : extTarget.endsWith(".html") || extTarget.endsWith(".htm")
                              ? "text/html"
                              : extTarget.endsWith(".csv")
                                ? "text/csv"
                                : extTarget.endsWith(".tsv")
                                  ? "text/tab-separated-values"
                                  : extTarget.endsWith(".json")
                                    ? "application/json"
                                    : /\.(txt|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|c|cpp|h|hpp|css|scss|less|xml|yaml|yml|toml|sql|sh|zsh|bash|log|ini|env|conf|rb|php|lua)$/i.test(
                                          extTarget,
                                        )
                                      ? "text/plain"
                                      : "application/octet-stream";
    const isRemoteFileBot = Boolean(resolvedBot?.isRemoteFriendBot && resolvedBot.ownerNodeId);
    const previewUrl = isRemoteFileBot
      ? `${API_BASE}/api/files/raw?path=${encodeURIComponent(filePath)}&peerNodeId=${encodeURIComponent(resolvedBot!.ownerNodeId!)}&messageId=${encodeURIComponent(msg.id)}`
      : `${API_BASE}/api/files/raw?path=${encodeURIComponent(filePath)}`;
    return {
      id: `file-link-${msg.id}-${fileName}`,
      name: cleanName,
      mimeType,
      sizeBytes: 0,
      kind: isImage ? "image" : "file",
      url: previewUrl,
      localPath: resolvedBot?.isRemoteFriendBot ? undefined : filePath,
    };
  };

  const handlePreviewLocalFile = (filePath: string, label: string) => {
    const att = buildLocalFileAttachment(filePath, label);
    setPreviewAttachment(null);
    setPreviewLocalFile({
      name: att.name,
      mimeType: att.mimeType,
      url: att.url,
      localPath: att.localPath,
      attachment: att,
      sourceThreadId: msg.threadId,
      messageId: msg.id,
    });
  };

  const handleForwardLocalFile = (filePath: string, label: string) => {
    const att = buildLocalFileAttachment(filePath, label);
    setForwardTarget({
      sourceThreadId: msg.threadId,
      attachments: [att],
      title: att.name,
    });
  };

  const handleToggleReaction = async (emoji: string) => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const ok = await desktopApi.toggleMessageReaction(msg.threadId, msg.id, emoji);
      if (ok) await onRefresh();
    } catch {
      // ignore rejection
    } finally {
      setBusyAction(false);
    }
  };

  const bubbleTime = formatBubbleTime(msg.createdAt);
  const reactions = msg.reactions ?? [];

  const userReadReceiptNode = useMemo(() => {
    if (msg.role !== "user") return null;
    if (threadKind === "friend_dm") {
      const receipts = readReceipts ?? {};
      const peerReceipt =
        (threadTargetId ? receipts[threadTargetId] : undefined) ??
        Object.values(receipts).find((r) => !localActorIds.has(r.userId));
      const isRead = Boolean(
        peerReceipt &&
          (peerReceipt.lastReadAt >= msg.createdAt || peerReceipt.lastReadMessageId === msg.id),
      );
      return isRead && peerReceipt ? (
        <ReadReceiptPopoverTrigger
          readers={[peerReceipt]}
          isGroup={false}
          ariaLabel="查看已读回执"
        >
          <span className="inline-flex items-center text-emerald-600 dark:text-emerald-400">
            <CheckCheck size={12.5} strokeWidth={2.2} />
          </span>
        </ReadReceiptPopoverTrigger>
      ) : (
        <span title="已发送" className="inline-flex items-center opacity-50">
          <Check size={11.5} strokeWidth={2} />
        </span>
      );
    }
    if (threadKind === "group") {
      const readers = Object.values(readReceipts ?? {})
        .filter(
          (r) =>
            !localActorIds.has(r.userId) &&
            (r.lastReadAt >= msg.createdAt || r.lastReadMessageId === msg.id),
        )
        .sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));
      if (readers.length === 0) return null;
      return (
        <ReadReceiptPopoverTrigger
          readers={readers}
          isGroup={true}
          ariaLabel={`查看已读成员 (${readers.length}人)`}
        >
          <span className="text-[10px] font-medium text-emerald-700/80 hover:underline dark:text-emerald-300/85">
            {readers.length}人已读
          </span>
        </ReadReceiptPopoverTrigger>
      );
    }
    return null;
  }, [msg.role, msg.createdAt, msg.id, threadKind, threadTargetId, readReceipts, localActorIds]);

  const userMetaContent =
    bubbleTime || userReadReceiptNode ? (
      <>
        {bubbleTime ? <span className="tp-tabular opacity-55">{bubbleTime}</span> : null}
        {userReadReceiptNode}
      </>
    ) : null;

  const searchRingClass = isFlashHighlighted
    ? "tp-msg-jump-highlight"
    : isActiveSearchMatch
      ? "ring-2 ring-[var(--ink-primary)]"
      : isSearchMatch
        ? "ring-1 ring-[var(--edge-strong)]"
        : "";

  const triggerReactionPick = (emoji: string, closePopover: boolean) => {
    setPoppingEmoji(emoji);
    window.setTimeout(() => {
      setPoppingEmoji((curr) => (curr === emoji ? null : curr));
    }, 360);
    void handleToggleReaction(emoji);
    if (closePopover) setEmojiPickerOpen(false);
  };

  const canWakeMember = Boolean(showWakeMember && groupBots && groupBots.length > 0 && onPickBot);
  const isBotMsg = msg.role === "bot" && !isRemoteHuman;
  const menuAlignClass = "right-0";

  const tools = (
    <>
      {/* 1-3: Three quick Fluent Emoji Flat reactions */}
      <div ref={emojiPopoverRef} className="relative inline-flex items-center gap-0.5">
        {QUICK_FLUENT_EMOJIS.map((emoji) => {
          const label = FLUENT_EMOJI_LABELS[emoji] ?? emoji;
          const isPopping = poppingEmoji === emoji;
          return (
            <button
              key={emoji}
              type="button"
              disabled={busyAction}
              aria-label={`回应 ${label}`}
              title={label}
              onClick={(e) => {
                e.stopPropagation();
                triggerReactionPick(emoji, false);
              }}
              className="tp-press inline-flex h-[26px] w-[26px] items-center justify-center rounded-full border-0 bg-transparent p-0 transition-transform duration-150 hover:scale-125 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
            >
              <FluentEmoji
                emoji={emoji}
                size={15}
                className={isPopping ? "tp-emoji-pop" : undefined}
              />
            </button>
          );
        })}

        {/* 4: Compact + Fluent Emoji Flat 4x4 popover */}
        <button
          type="button"
          disabled={busyAction}
          aria-label="更多表情回应"
          title="更多表情"
          aria-expanded={emojiPickerOpen}
          onClick={(e) => {
            e.stopPropagation();
            setMoreMenuOpen(false);
            setPickOpen(false);
            setEmojiPickerOpen((v) => !v);
          }}
          className={cn(
            "tp-press inline-flex h-[24px] w-[24px] items-center justify-center rounded-full border-0 transition-colors cursor-pointer disabled:opacity-50",
            emojiPickerOpen
              ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
              : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
          )}
        >
          <Plus size={13.5} strokeWidth={2.2} />
        </button>

        {emojiPickerOpen ? (
          <div
            role="dialog"
            aria-label="选择表情回应"
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "tp-popover pointer-events-auto absolute bottom-full z-[60] mb-1.5 w-[272px] rounded-[12px] p-1.5",
              menuAlignClass,
            )}
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <div className="grid max-h-[210px] grid-cols-8 gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {FLUENT_EMOJI_PICKER_LIST.map((emoji) => {
                const label = FLUENT_EMOJI_LABELS[emoji] ?? emoji;
                const isPopping = poppingEmoji === emoji;
                return (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`回应 ${label}`}
                    title={label}
                    onClick={() => triggerReactionPick(emoji, true)}
                    className="tp-press inline-flex h-[30px] w-[30px] items-center justify-center rounded-[8px] border-0 bg-transparent p-0 transition-transform duration-150 hover:scale-120 hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <FluentEmoji
                      emoji={emoji}
                      size={17}
                      className={isPopping ? "tp-emoji-pop" : undefined}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      {/* Subtle 1px x 14px hairline divider */}
      <span className="mx-0.5 h-[14px] w-px shrink-0 bg-[var(--edge-hairline)]" aria-hidden="true" />

      {/* 5: Reply */}
      <Tool label="回复" onClick={() => onReply(msg)}>
        <CornerUpLeft size={13.5} />
      </Tool>

      {/* 6: Copy with brief Check feedback */}
      <Tool label={copied ? "已复制" : "复制"} onClick={handleCopy}>
        {copied ? <Check size={13.5} /> : <Copy size={13.5} />}
      </Tool>

      {/* 7: More dropdown menu */}
      <div ref={moreMenuRef} className="relative inline-flex items-center">
        <button
          type="button"
          aria-label="更多操作"
          title="更多"
          aria-haspopup="menu"
          aria-expanded={moreMenuOpen}
          onClick={(e) => {
            e.stopPropagation();
            setEmojiPickerOpen(false);
            setPickOpen(false);
            setMoreMenuOpen((v) => !v);
          }}
          className={cn(
            "tp-icon-btn",
            moreMenuOpen && "bg-[var(--bg-raised)] text-[var(--ink-primary)]",
          )}
          style={{ width: 26, height: 26 }}
        >
          <MoreHorizontal size={14} />
        </button>

        {moreMenuOpen ? (
          <div
            role="menu"
            aria-label="消息更多操作"
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "tp-popover pointer-events-auto absolute bottom-full z-[60] mb-1.5 min-w-[188px] overflow-hidden rounded-[12px] p-1",
              menuAlignClass,
            )}
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMoreMenuOpen(false);
                handleOpenForwardMessage();
              }}
              className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Forward size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
              <span>转发</span>
            </button>

            {onEnterMultiSelect ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onEnterMultiSelect(msg.id);
                }}
                className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ListChecks size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
                <span>多选</span>
              </button>
            ) : null}

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMoreMenuOpen(false);
                onTogglePin(msg);
              }}
              className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {msg.pinned ? (
                <PinOff size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
              ) : (
                <Pin size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
              )}
              <span>{msg.pinned ? "取消置顶" : "置顶"}</span>
            </button>

            {msg.text && ttsSupported ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  toggleSpeakMessage(msg.id, msg.text);
                }}
                className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                {isSpeaking ? (
                  <Square size={11.5} fill="currentColor" className="shrink-0 text-[var(--ink-secondary)]" />
                ) : (
                  <Volume2 size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
                )}
                <span>{isSpeaking ? "停止朗读" : "朗读"}</span>
              </button>
            ) : null}

            {canWakeMember ? (
              <button
                type="button"
                role="menuitem"
                disabled={busyAction || Boolean(pickingBotId)}
                onClick={() => {
                  setMoreMenuOpen(false);
                  setPickOpen(true);
                }}
                className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
              >
                <Sparkles size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
                <span>唤醒成员</span>
              </button>
            ) : null}

            {msg.role === "user" ? (
              <button
                type="button"
                role="menuitem"
                disabled={busyAction}
                onClick={() => {
                  setMoreMenuOpen(false);
                  setEditDraft(msg.text);
                  setEditing(true);
                }}
                className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
              >
                <Pencil size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
                <span>编辑重发</span>
              </button>
            ) : null}

            {isBotMsg ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  disabled={busyAction}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void handleRegenerate();
                  }}
                  className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw
                    size={13.5}
                    className={cn("shrink-0 text-[var(--ink-secondary)]", busyAction && "animate-spin")}
                  />
                  <span>重新生成</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleOpenGuardrail(true);
                  }}
                  className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Shield size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
                  <span className="whitespace-nowrap">立护栏（从失误生成规则）</span>
                </button>
              </>
            ) : null}

            <div className="my-1 h-[0.5px] bg-[var(--edge-hairline)]" role="separator" />

            <button
              type="button"
              role="menuitem"
              disabled={busyAction}
              onClick={() => {
                setMoreMenuOpen(false);
                void handleDelete();
              }}
              className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12.5px] transition-colors hover:bg-[color-mix(in_srgb,var(--status-danger)_8%,transparent)] cursor-pointer disabled:opacity-50"
              style={{ color: "var(--status-danger)" }}
            >
              <Trash2 size={13.5} className="shrink-0" />
              <span>删除</span>
            </button>
          </div>
        ) : null}

        {canWakeMember && pickOpen ? (
          <div
            ref={pickPopoverRef}
            role="menu"
            aria-label="选择要唤醒的 AI 成员"
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "tp-popover pointer-events-auto absolute bottom-full z-[60] mb-1.5 w-[196px] overflow-hidden rounded-[12px] p-1",
              menuAlignClass,
            )}
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <div
              className="px-2 py-1 text-[10.5px] font-medium"
              style={{ color: "var(--ink-muted)" }}
            >
              选择成员响应此消息
            </div>
            <div className="max-h-[210px] overflow-y-auto">
              {groupBots?.map((gb) => (
                <button
                  key={gb.id}
                  type="button"
                  role="menuitem"
                  disabled={Boolean(pickingBotId)}
                  onClick={async () => {
                    if (!onPickBot) return;
                    setPickingBotId(gb.id);
                    try {
                      await onPickBot(msg.id, gb.id);
                      setPickOpen(false);
                    } finally {
                      setPickingBotId(null);
                    }
                  }}
                  className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12px]"
                >
                  <BotAvatar bot={gb} size={18} staticOnly />
                  <span className="min-w-0 flex-1 truncate font-medium text-[var(--ink-primary)]">
                    {gb.name}
                  </span>
                  {gb.busy ? (
                    <span className="shrink-0 text-[10px] text-[var(--ink-muted)]">忙碌</span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </>
  );

  const keepToolsVisible = isSpeaking || pickOpen || emojiPickerOpen || moreMenuOpen || guardrailOpen;

  if (msg.role === "user") {
    const showUserTextBubble = !editing && !isSyntheticAttachmentText && !isRedundantSkillShareText;
    const userInlineTimestamp = showUserTextBubble && reactions.length === 0 && Boolean(userMetaContent);
    const userReactionsInsideBubble = showUserTextBubble && reactions.length > 0;

    return (
      <div
        id={`msg-${msg.id}`}
        data-message-id={msg.id}
        onClick={
          multiSelectMode
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                onToggleSelect?.(msg.id);
              }
            : undefined
        }
        onMouseEnter={(e) => {
          setNearBottomEdge(e.currentTarget.getBoundingClientRect().bottom > window.innerHeight - 130);
        }}
        className={cn(
          "group relative flex w-full items-start gap-2.5 overflow-visible transition-colors hover:z-20 focus-within:z-20",
          keepToolsVisible && "z-20",
          multiSelectMode && "cursor-pointer rounded-[14px] px-2 py-1.5 -mx-2 hover:bg-[var(--bg-hover)]/60",
          multiSelectMode && isSelected && "bg-[var(--bg-active)]/55",
        )}
      >
        {multiSelectMode ? (
          <div className="mt-2 shrink-0">
            <MultiSelectCheckbox checked={isSelected} />
          </div>
        ) : null}
        <div className={cn("relative flex min-w-0 flex-1 flex-col items-end gap-1", multiSelectMode && "pointer-events-none")}>
          {quoted ? <QuotePill quoted={quoted} align="end" /> : null}
          {msg.contextCapsule ? (
            <ContextCapsuleChip
              capsule={msg.contextCapsule}
              onClick={() => {
                if (msg.contextCapsule?.targetKind !== "local_file") {
                  onOpenDoc(msg.contextCapsule!.targetId);
                }
              }}
            />
          ) : null}

          {attachments.length > 0 ? (
            <div className="flex w-full items-center justify-end gap-1.5">
              <MessageAttachmentsList
                attachments={attachments}
                align="end"
                isRemoteMessage={false}
                projectId={effectiveProjectId}
                onOpenPreview={setPreviewAttachment}
                onForwardAttachment={handleOpenForwardAttachment}
                onRefresh={onRefresh}
              />
            </div>
          ) : null}

          {editing ? (
            <div
              className="flex w-full max-w-[82%] flex-col gap-2 rounded-[18px] p-3"
              style={{
                background: "var(--bg-elevated)",
                border: "1px solid var(--edge-strong)",
                boxShadow: "var(--shadow-float)",
              }}
            >
              <textarea
                autoFocus
                rows={Math.min(6, Math.max(2, editDraft.split("\n").length))}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setEditing(false);
                  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void handleSubmitEdit();
                  }
                }}
                className="w-full resize-none border-0 bg-transparent outline-none"
                style={{ fontSize: 14, lineHeight: 1.55, color: "var(--ink-primary)" }}
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button size="xs" variant="ghost" onClick={() => setEditing(false)} disabled={busyAction}>
                  取消
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  onClick={() => void handleSubmitEdit()}
                  disabled={busyAction || !editDraft.trim()}
                >
                  保存并重发
                </Button>
              </div>
            </div>
          ) : showUserTextBubble ? (
            <div className="flex w-full items-center justify-end gap-1.5">
              {msg.pinned ? <Pin size={12} style={{ color: "var(--ink-muted)" }} /> : null}
              <div
                className={cn(
                  "tp-user-bubble max-w-[80%] rounded-[16px] rounded-br-[5px] px-3.5 py-2 whitespace-pre-wrap break-words transition-shadow",
                  searchRingClass,
                )}
                style={{
                  fontSize: 14.5,
                  lineHeight: 1.55,
                }}
              >
                {userInlineTimestamp ? (
                  <div className="tp-inline-ts-wrap">
                    <span>
                      {effectiveInlineMembers.length > 0
                        ? renderTextWithInlineMembers(
                            msg.text,
                            `user-${msg.id}`,
                            effectiveInlineMembers,
                            onMentionBot,
                            "on-user-bubble",
                          )
                        : msg.text}
                    </span>
                    <span className="tp-inline-ts-spacer" aria-hidden="true">
                      {userMetaContent}
                    </span>
                    <span className="tp-inline-ts-badge">{userMetaContent}</span>
                  </div>
                ) : (
                  <>
                    <div>
                      {effectiveInlineMembers.length > 0
                        ? renderTextWithInlineMembers(
                            msg.text,
                            `user-${msg.id}`,
                            effectiveInlineMembers,
                            onMentionBot,
                            "on-user-bubble",
                          )
                        : msg.text}
                    </div>
                    {userReactionsInsideBubble ? (
                      <div className="mt-1.5 flex flex-wrap items-end justify-between gap-x-2.5 gap-y-1">
                        <MessageReactionsBar
                          reactions={reactions}
                          localActorIds={localActorIds}
                          align="start"
                          onToggle={(emoji) => void handleToggleReaction(emoji)}
                        />
                        {userMetaContent ? (
                          <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[10.5px] leading-none select-none">
                            {userMetaContent}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          ) : null}

          {skill ? (
            <SkillShareCard
              messageId={msg.id}
              threadId={msg.threadId}
              skill={skill}
              installed={skillInstalled}
              onRefresh={onRefresh}
            />
          ) : null}

          {!userReactionsInsideBubble && (reactions.length > 0 || (!showUserTextBubble && userMetaContent)) ? (
            <div className="mt-0.5 flex max-w-[80%] flex-wrap items-end justify-end gap-x-2.5 gap-y-1">
              {reactions.length > 0 ? (
                <MessageReactionsBar
                  reactions={reactions}
                  localActorIds={localActorIds}
                  align="end"
                  onToggle={(emoji) => void handleToggleReaction(emoji)}
                />
              ) : null}
              {!showUserTextBubble && userMetaContent ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] leading-none text-[var(--ink-muted)] select-none">
                  {userMetaContent}
                </span>
              ) : null}
            </div>
          ) : null}

          {!editing && !multiSelectMode ? (
            <div
              className={cn(
                "pointer-events-none absolute top-full right-2 z-20 max-w-full pt-1 transition-opacity",
                keepToolsVisible
                  ? "pointer-events-auto opacity-100"
                  : "opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100",
              )}
            >
              <div
                className="tp-hover-action-bar relative flex max-w-full flex-wrap items-center justify-end gap-0.5 rounded-[16px] px-1.5 py-0.5 text-[var(--ink-tertiary)]"
                style={{
                  background: "color-mix(in srgb, var(--bg-elevated) 96%, transparent)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "0 4px 14px rgba(0, 0, 0, 0.08)",
                  backdropFilter: "blur(10px)",
                }}
              >
                {tools}
              </div>
            </div>
          ) : null}
        </div>

        <FilePreviewModal
          target={
            previewAttachment
              ? {
                  attachment: previewAttachment,
                  sourceThreadId: msg.threadId,
                  messageId: msg.id,
                }
              : null
          }
          onClose={() => setPreviewAttachment(null)}
          onRefresh={onRefresh}
        />
        <ForwardMessageModal
          target={forwardTarget}
          currentThreadId={msg.threadId}
          onClose={() => setForwardTarget(null)}
        />
      </div>
    );
  }

  const name =
    msg.senderName ?? (isRemoteHuman ? matchedFriend?.name ?? "好友" : resolvedBot?.name ?? bot?.name ?? "AI");
  const remoteAvatarUrl = rawMsg.senderAvatarUrl || matchedFriend?.avatarUrl || undefined;
  const remoteFriendId = matchedFriend?.id ?? rawMsg.senderFriendId ?? null;
  const {
    toolCalls,
    narrationSegments,
    bodyText,
    isStopped,
    stoppedStatusText,
    isStoppedStatusOnlyBody,
  } = parseBotMessagePresentation(msg);
  const isRedundantTaskCardTitle = isAutoGeneratedTaskCardFallbackText(
    bodyText,
    msg.liveTaskCard,
  );
  const hasTextBody =
    Boolean(bodyText.trim()) &&
    !isSyntheticAttachmentText &&
    !isRedundantSkillShareText &&
    !isRedundantTaskCardTitle;

  const hasPendingActionCard = Boolean(msg.actionCard && msg.actionCard.status === "pending");
  const hasResolvedActionCard = Boolean(msg.actionCard && msg.actionCard.status !== "pending");
  const isWaitingApprovalGate = msg.liveTaskCard?.approvalGate?.status === "waiting";
  const isAwaitingApproval =
    !isRemoteHuman &&
    (hasPendingActionCard ||
      msg.liveTaskCard?.phase === "awaiting_approval" ||
      isWaitingApprovalGate);

  const effectiveBot = resolvedBot ?? bot;
  const msgTaskLineId =
    msg.liveTaskCard?.taskLineId ??
    (msg as Message & { taskLineId?: string | null }).taskLineId ??
    null;

  const matchedTaskLine = (() => {
    if (isRemoteHuman) return null;
    const threadLines = snapshot.taskLines.filter(
      (tl) => tl.threadId === msg.threadId && Array.isArray(tl.steps) && tl.steps.length > 0,
    );
    if (threadLines.length === 0) return null;
    // Direct link to this message (keep visible even after completion so subtasks never collapse/vanish)
    const byMsg = threadLines.find(
      (tl) =>
        tl.cardMessageId === msg.id ||
        (msgTaskLineId && tl.id === msgTaskLineId),
    );
    if (byMsg) return byMsg;
    const msgCreatedAt = msg.createdAt || 0;
    if (msgCreatedAt <= 0) return null;
    const activeCandidates = threadLines.filter(
      (tl) =>
        (tl.status === "running" || tl.status === "waiting_user") &&
        !tl.cardMessageId &&
        !tl.id.startsWith("tl_wf_") &&
        (tl.createdAt ?? 0) >= msgCreatedAt - 2_000,
    );
    if (activeCandidates.length === 0) return null;
    if (effectiveBot?.id) {
      const byBot = activeCandidates.find((tl) => tl.leadBotId === effectiveBot.id);
      if (byBot) return byBot;
    }
    return activeCandidates.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0] ?? null;
  })();

  const liveTaskPhase = (msg.liveTaskCard?.phase as string | undefined) ?? undefined;
  const isWorkflowHardTerminal = isFrontDeskWorkflowHardTerminal(
    liveTaskPhase,
    matchedTaskLine?.status,
  );
  const isLiveTaskTerminal = isTerminalWorkflowStatus(liveTaskPhase);
  const isFailedWorkflow =
    isFailedWorkflowStatus(liveTaskPhase) ||
    isFailedWorkflowStatus(matchedTaskLine?.status);

  const runningTool = [...toolCalls].reverse().find((t) => t.status === "running");
  const activeWorkflowStepCount = isWorkflowHardTerminal
    ? 0
    : (msg.workflowSteps ?? []).filter(
        (s) => s.status === "running" || s.status === "pending",
      ).length;
  const loopState = msg.liveTaskCard?.loopState ?? null;
  const hasActiveLoop = Boolean(
    !isWorkflowHardTerminal &&
      loopState &&
      (loopState.status === "running" ||
        loopState.status === "waiting_process" ||
        loopState.status === "paused"),
  );
  const msgRawStreaming = Boolean((msg as Message & { streaming?: boolean }).streaming);
  const isMessageLiveGenerating =
    !isRemoteHuman && !isWorkflowHardTerminal && (isStreaming || msgRawStreaming);
  const isExplicitActiveWorkflowPhase =
    liveTaskPhase === "proposed" ||
    liveTaskPhase === "awaiting_approval" ||
    liveTaskPhase === "dispatching" ||
    liveTaskPhase === "running" ||
    liveTaskPhase === "summarizing" ||
    isWaitingApprovalGate;
  const isStaleZombieLiveTask = Boolean(
    msg.liveTaskCard &&
      !isLiveTaskTerminal &&
      liveTaskPhase !== "awaiting_approval" &&
      liveTaskPhase !== "proposed" &&
      !isWaitingApprovalGate &&
      Date.now() - (msg.liveTaskCard.updatedAt || msg.liveTaskCard.startedAt || msg.createdAt || 0) >
        30 * 60_000,
  );
  const isAllDoneTerminalLiveTask = Boolean(
    msg.liveTaskCard &&
      !isExplicitActiveWorkflowPhase &&
      !isLiveTaskTerminal &&
      !isWorkflowHardTerminal &&
      hasTextBody &&
      !isMessageLiveGenerating &&
      !effectiveBot?.busy &&
      areAllTaskCardItemsDone(msg.liveTaskCard),
  );
  const effectiveLiveTaskCard: LiveTaskCardPayload | null | undefined =
    msg.liveTaskCard && isAllDoneTerminalLiveTask
      ? { ...msg.liveTaskCard, phase: "completed" }
      : msg.liveTaskCard;
  const hasActiveLiveTask = Boolean(
    msg.liveTaskCard &&
      !isWorkflowHardTerminal &&
      !isLiveTaskTerminal &&
      !isStaleZombieLiveTask &&
      !isAllDoneTerminalLiveTask &&
      liveTaskPhase !== "awaiting_approval" &&
      liveTaskPhase !== "proposed" &&
      !isWaitingApprovalGate,
  );
  const activeBotTurnPhase: BotTurnPhase | null = isMessageLiveGenerating
    ? effectiveBot && isActiveBotTurnPhase(effectiveBot.turnPhase)
      ? effectiveBot.turnPhase!
      : effectiveBot?.busy || msgRawStreaming
        ? "thinking"
        : null
    : null;
  const activeBotPhaseLabel = activeBotTurnPhase ? BOT_TURN_PHASE_LABELS[activeBotTurnPhase] : null;
  const activeBotPhaseActivity = activeBotTurnPhase
    ? filterConcreteBotActivity(effectiveBot?.currentActivity, activeBotPhaseLabel)
    : null;
  const activeBotPhaseDotColor =
    activeBotTurnPhase === "waiting_approval"
      ? "#f59e0b"
      : activeBotTurnPhase === "delegating"
        ? "#6366f1"
        : activeBotTurnPhase === "testing"
          ? "#10b981"
          : activeBotTurnPhase === "editing"
            ? "var(--ink-secondary)"
            : "var(--ink-primary)";

  const hasRunningToolLive = Boolean(runningTool) && !isStopped && isMessageLiveGenerating;
  const isCompletelyEmptyBotBubble =
    !isRemoteHuman &&
    !msg.text?.trim() &&
    !(msg.attachments && msg.attachments.length > 0) &&
    !msg.liveTaskCard &&
    !msg.actionCard &&
    !msg.blindResult &&
    !msg.skillShare &&
    !msg.interviewSession &&
    !(msg.workflowSteps && msg.workflowSteps.length > 0) &&
    toolCalls.length === 0 &&
    narrationSegments.length === 0 &&
    matchedDiffs.length === 0 &&
    !msgRawStreaming &&
    !isStreaming;
  const isEmptyPendingBotBubble =
    isCompletelyEmptyBotBubble &&
    !isAwaitingApproval &&
    !isStopped &&
    !isWorkflowHardTerminal &&
    Boolean(effectiveBot?.busy);
  const hasCompletedReplyText = Boolean(
    !isRemoteHuman &&
      !isMessageLiveGenerating &&
      !isStopped &&
      hasTextBody &&
      !isAutoGeneratedTaskCardFallbackText(bodyText, msg.liveTaskCard),
  );
  const isLiveDraft =
    !isRemoteHuman &&
    !isAwaitingApproval &&
    !isStopped &&
    !isWorkflowHardTerminal &&
    (isEmptyPendingBotBubble ||
      shouldShowFrontDeskHotBubble({
        workflowStatus: hasActiveLiveTask ? (liveTaskPhase ?? "running") : null,
        taskLineStatus: matchedTaskLine?.status ?? null,
        isStreaming: isMessageLiveGenerating,
        hasRunningTool: hasRunningToolLive,
        activeWorkflowStepCount,
        hasActiveLoop,
        isStopped,
        hasPendingInteractiveCard:
          hasPendingActionCard ||
          isWaitingApprovalGate ||
          liveTaskPhase === "proposed" ||
          liveTaskPhase === "awaiting_approval",
        hasCompletedReplyText,
      }));

  const liveDraftHeaderLabel = (() => {
    if (hasActiveLiveTask && msg.liveTaskCard) {
      const card = msg.liveTaskCard;
      if (card.activityHeartbeat?.trim()) {
        return card.activityHeartbeat.trim();
      }
      const activeWorkers =
        card.mode === "self_claim"
          ? (card.claimPool?.tasks.filter((t) => t.status === "claimed" || t.status === "pending").length ?? 0)
          : card.mode === "solo"
            ? (card.steps?.filter((s) => s.status === "running").length ?? 0)
            : (card.workers?.filter((w) => w.status === "running" || w.status === "pending").length ?? 0);
      if (card.phase === "summarizing") return "草稿中 · 正在汇总结果";
      if (activeWorkers > 0) return `协作中 · ${activeWorkers} 项执行中`;
      return "协作中 · 正在调度";
    }
    if (runningTool) {
      return runningTool.summary?.trim()
        ? `草稿中 · ${runningTool.summary.trim()}`
        : `草稿中 · ${runningTool.name}`;
    }
    if (activeWorkflowStepCount > 0) {
      return `协作中 · ${activeWorkflowStepCount} 项执行中`;
    }
    if (activeBotPhaseLabel) {
      return activeBotPhaseActivity && activeBotPhaseActivity !== activeBotPhaseLabel
        ? `${activeBotPhaseLabel} · ${activeBotPhaseActivity}`
        : activeBotPhaseLabel;
    }
    return "草稿中 · 正在思考";
  })();

  const isInteractiveLiveTaskCard = Boolean(
    msg.liveTaskCard &&
      (liveTaskPhase === "proposed" ||
        liveTaskPhase === "awaiting_approval" ||
        isWaitingApprovalGate),
  );
  // Foreground vs Background Hot Bubble Tiering:
  // Completed solo/read-only foreground replies (no workflow spec/gates, no background workers,
  // no claimPool, no blindResult, no loopState, and steps <= 1) render as a clean normal chat bubble.
  const isLightweightForegroundLiveCard = Boolean(
    effectiveLiveTaskCard &&
      effectiveLiveTaskCard.phase === "completed" &&
      hasTextBody &&
      !isInteractiveLiveTaskCard &&
      !isLiveDraft &&
      !effectiveLiveTaskCard.specEnabled &&
      !effectiveLiveTaskCard.proposedWorkflow &&
      !effectiveLiveTaskCard.reviewGate &&
      !effectiveLiveTaskCard.approvalGate &&
      !(effectiveLiveTaskCard.workers && effectiveLiveTaskCard.workers.length > 0) &&
      !(effectiveLiveTaskCard.claimPool?.tasks && effectiveLiveTaskCard.claimPool.tasks.length > 0) &&
      !effectiveLiveTaskCard.blindResult &&
      !effectiveLiveTaskCard.loopState &&
      (effectiveLiveTaskCard.steps?.length ?? 0) <= 1 &&
      (!effectiveLiveTaskCard.mode || effectiveLiveTaskCard.mode === "solo"),
  );
  const renderableLiveTaskCard: LiveTaskCardPayload | null | undefined =
    isLightweightForegroundLiveCard ? null : effectiveLiveTaskCard;

  const isTerminalFinishedWithBody = Boolean(
    !isRemoteHuman &&
      !isLiveDraft &&
      !isMessageLiveGenerating &&
      !hasActiveLiveTask &&
      hasTextBody,
  );
  // Keep LiveTaskCard rendered directly below prose in the same bubble across all phases
  // (proposed -> running -> awaiting_approval -> completed); LiveTaskCard natively collapses on completion.
  const shouldFoldLiveTaskCard = false;
  const botDeliverableAttachments = !isRemoteHuman
    ? filterDeliverableBotAttachments(attachments)
    : [];
  const topAttachments = !isRemoteHuman ? [] : attachments;
  const isRealDispatchedWorkflow = isRealDispatchedOrWorkflowTaskLine(
    matchedTaskLine,
    renderableLiveTaskCard,
    msg,
  );
  const hasUnifiedWorkflowBar = Boolean(
    !isRemoteHuman &&
      isRealDispatchedWorkflow &&
      renderableLiveTaskCard &&
      !shouldFoldLiveTaskCard &&
      isUnifiedWorkflowCard(renderableLiveTaskCard),
  );
  const shouldFoldWorkflowSteps = Boolean(
    isTerminalFinishedWithBody && msg.workflowSteps && msg.workflowSteps.length > 0,
  );

  const hasWorkflowSteps = Boolean(msg.workflowSteps && msg.workflowSteps.length > 0);
  const isDirectlyLinkedTaskLine = Boolean(
    matchedTaskLine &&
      (matchedTaskLine.cardMessageId === msg.id ||
        (msgTaskLineId && matchedTaskLine.id === msgTaskLineId)),
  );
  const hasVisibleTaskLineSteps = Boolean(
    !msg.liveTaskCard &&
      matchedTaskLine &&
      matchedTaskLine.steps.length > 0 &&
      (isLiveDraft || isDirectlyLinkedTaskLine || matchedTaskLine.status === "done"),
  );
  const shouldFoldTaskLineSteps = Boolean(
    isTerminalFinishedWithBody && hasVisibleTaskLineSteps,
  );

  const lightweightToolCount =
    toolCalls.length > 0
      ? toolCalls.length
      : isLightweightForegroundLiveCard
        ? (effectiveLiveTaskCard?.toolCallCount ?? 0)
        : 0;
  const useQuietForegroundToolHeader = Boolean(
    isTerminalFinishedWithBody &&
      !isStopped &&
      !renderableLiveTaskCard &&
      !shouldFoldWorkflowSteps &&
      !shouldFoldTaskLineSteps &&
      narrationSegments.length === 0 &&
      lightweightToolCount > 0,
  );

  const hasSettledScaffolding =
    !isRemoteHuman &&
    !useQuietForegroundToolHeader &&
    (toolCalls.length > 0 ||
      narrationSegments.length > 0 ||
      isStopped ||
      shouldFoldLiveTaskCard ||
      shouldFoldWorkflowSteps ||
      shouldFoldTaskLineSteps);

  const settledStepCount = (() => {
    if (shouldFoldLiveTaskCard && msg.liveTaskCard) {
      const card = msg.liveTaskCard;
      const count =
        card.mode === "self_claim"
          ? (card.claimPool?.tasks?.length ?? 0)
          : card.mode === "solo"
            ? (card.steps?.length ?? 0)
            : (card.workers?.length ?? 0) || (card.steps?.length ?? 0);
      if (count > 0) return count;
    }
    if (shouldFoldWorkflowSteps && msg.workflowSteps) {
      return msg.workflowSteps.length;
    }
    if (shouldFoldTaskLineSteps && matchedTaskLine) {
      return matchedTaskLine.steps.length;
    }
    return 0;
  })();

  const settledElapsedMs = (() => {
    if (msg.liveTaskCard?.startedAt && msg.liveTaskCard?.updatedAt) {
      const diff = msg.liveTaskCard.updatedAt - msg.liveTaskCard.startedAt;
      if (diff >= 500) return diff;
    }
    let minStart = Infinity;
    let maxEnd = 0;
    for (const tc of toolCalls) {
      if (typeof tc.startedAt === "number" && tc.startedAt < minStart) minStart = tc.startedAt;
      if (typeof tc.finishedAt === "number" && tc.finishedAt > maxEnd) maxEnd = tc.finishedAt;
    }
    if (minStart < Infinity && maxEnd > minStart) {
      return maxEnd - minStart;
    }
    return null;
  })();

  const shouldRenderBotBubble =
    !isRemoteHuman &&
    (isLiveDraft ||
      isAwaitingApproval ||
      hasTextBody ||
      botDeliverableAttachments.length > 0 ||
      matchedDiffs.length > 0 ||
      hasSettledScaffolding ||
      hasWorkflowSteps ||
      hasVisibleTaskLineSteps ||
      hasResolvedActionCard ||
      Boolean(msg.liveTaskCard) ||
      Boolean(loopState));

  // Hide orphaned completely-empty bot bubbles (no text, attachments, cards, or active stream)
  if (
    isCompletelyEmptyBotBubble &&
    !isLiveDraft &&
    !hasVisibleTaskLineSteps &&
    !hasResolvedActionCard
  ) {
    return null;
  }

  const botAccentColor = !isRemoteHuman
    ? botInk(
        resolvedBot ?? {
          id: msg.senderBotId ?? msg.actionCard?.botId ?? msg.id,
          name,
          avatarColor: rawMsg.senderAvatarColor ?? undefined,
        },
      )
    : undefined;

  const canHumanInlineTime =
    isRemoteHuman &&
    hasTextBody &&
    reactions.length === 0 &&
    Boolean(bubbleTime) &&
    canUseInlineTrailingTimestamp(bodyText);

  const msgUsage =
    !isRemoteHuman && msg.role === "bot"
      ? (
          msg as Message & {
            usage?: {
              inputTokens?: number;
              cacheReadTokens?: number;
              cacheHitRatio?: number;
            };
          }
        ).usage
      : undefined;
  const cacheReadTokens =
    typeof msgUsage?.cacheReadTokens === "number" && Number.isFinite(msgUsage.cacheReadTokens)
      ? msgUsage.cacheReadTokens
      : 0;
  const cacheHitRatio = (() => {
    if (cacheReadTokens <= 0) return null;
    if (
      typeof msgUsage?.cacheHitRatio === "number" &&
      Number.isFinite(msgUsage.cacheHitRatio) &&
      msgUsage.cacheHitRatio > 0
    ) {
      return Math.min(1, Math.max(0, msgUsage.cacheHitRatio));
    }
    const inputTokens =
      typeof msgUsage?.inputTokens === "number" && Number.isFinite(msgUsage.inputTokens)
        ? msgUsage.inputTokens
        : 0;
    const denom = inputTokens + cacheReadTokens;
    if (denom <= 0) return null;
    return Math.min(1, Math.max(0, cacheReadTokens / denom));
  })();
  const cacheHitBadge =
    !isLiveDraft && cacheReadTokens > 0 && cacheHitRatio !== null ? (
      <span
        title={`Prompt 缓存命中 ${Math.round(cacheHitRatio * 100)}%（复用 ${cacheReadTokens.toLocaleString()} tokens${
          typeof msgUsage?.inputTokens === "number" && msgUsage.inputTokens > 0
            ? ` · 输入 ${msgUsage.inputTokens.toLocaleString()} tokens`
            : ""
        }）`}
        className="tp-tabular inline-flex shrink-0 items-center rounded-full px-1.5 py-[1px] text-[10px] leading-tight text-[var(--ink-muted)] select-none"
        style={{
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {`缓存 ${Math.round(cacheHitRatio * 100)}%`}
      </span>
    ) : null;

  const isBackgroundWorkflowRunning = Boolean(
    !isRemoteHuman &&
      !isStopped &&
      !isWorkflowHardTerminal &&
      !isInteractiveLiveTaskCard &&
      (hasActiveLiveTask ||
        hasActiveLoop ||
        activeWorkflowStepCount > 0 ||
        hasRunningBackgroundTask({
          workflowStatus: liveTaskPhase,
          taskLineStatus: matchedTaskLine?.status,
          activeWorkflowStepCount,
          hasActiveLoop,
          isStopped,
        })),
  );
  const showBackgroundRunningChip = Boolean(
    !isLiveDraft &&
      !isInteractiveLiveTaskCard &&
      !hasPendingActionCard &&
      !isFailedWorkflow &&
      hasCompletedReplyText &&
      isBackgroundWorkflowRunning,
  );

  const canBotInlineTime =
    !unifiedChainMode &&
    !isRemoteHuman &&
    shouldRenderBotBubble &&
    !isLiveDraft &&
    !showBackgroundRunningChip &&
    !isAwaitingApproval &&
    !loopState &&
    !renderableLiveTaskCard &&
    !useQuietForegroundToolHeader &&
    !hasWorkflowSteps &&
    !hasVisibleTaskLineSteps &&
    !hasResolvedActionCard &&
    hasTextBody &&
    botDeliverableAttachments.length === 0 &&
    matchedDiffs.length === 0 &&
    !hasSettledScaffolding &&
    !cacheHitBadge &&
    reactions.length === 0 &&
    Boolean(bubbleTime) &&
    canUseInlineTrailingTimestamp(bodyText);

  const rowAvatarSize = isRemoteHuman ? HUMAN_AVATAR : BOT_AVATAR;
  const rowGutter = rowAvatarSize + 8;

  const humanReactionsInsideBubble = isRemoteHuman && hasTextBody && reactions.length > 0;
  const botReactionsInsideBubble = !isRemoteHuman && shouldRenderBotBubble && reactions.length > 0;
  const reactionsRenderedInsideBubble = humanReactionsInsideBubble || botReactionsInsideBubble;
  const hasRenderedOpponentBubble = (isRemoteHuman && hasTextBody) || shouldRenderBotBubble;

  const opponentTimeSpacer = bubbleTime ? (
    <span className="tp-inline-ts-spacer" aria-hidden="true">
      {bubbleTime}
    </span>
  ) : undefined;

  const isMinimalFrontDeskHot =
    isLiveDraft &&
    !isWorkflowHardTerminal &&
    !hasPendingActionCard &&
    !isWaitingApprovalGate &&
    effectiveLiveTaskCard?.phase !== "proposed" &&
    effectiveLiveTaskCard?.phase !== "awaiting_approval";

  const hasInteractiveInlineCard = Boolean(
    renderableLiveTaskCard &&
      (renderableLiveTaskCard.phase === "proposed" ||
        renderableLiveTaskCard.phase === "awaiting_approval" ||
        renderableLiveTaskCard.approvalGate?.status === "waiting" ||
        isFailedWorkflowStatus(renderableLiveTaskCard.phase)),
  );
  const showInlineFailedTaskLine = Boolean(
    !renderableLiveTaskCard &&
      isFailedWorkflow &&
      matchedTaskLine &&
      matchedTaskLine.steps.length > 0,
  );

  const coldWorkflowStepCount = (() => {
    if (
      !isRealDispatchedWorkflow ||
      isMinimalFrontDeskHot ||
      hasInteractiveInlineCard ||
      showInlineFailedTaskLine ||
      showBackgroundRunningChip
    ) {
      return 0;
    }
    if (renderableLiveTaskCard) {
      return Math.max(
        renderableLiveTaskCard.steps?.length ?? 0,
        renderableLiveTaskCard.workers?.length ?? 0,
        1,
      );
    }
    if (matchedTaskLine && matchedTaskLine.steps.length > 0) {
      return matchedTaskLine.steps.length;
    }
    if (msg.workflowSteps && msg.workflowSteps.length > 0) {
      return msg.workflowSteps.length;
    }
    return 0;
  })();

  const showColdDiffAttachments =
    matchedDiffs.length > 0 &&
    !(
      renderableLiveTaskCard &&
      !shouldFoldLiveTaskCard &&
      isUnifiedWorkflowCard(renderableLiveTaskCard) &&
      (renderableLiveTaskCard.phase === "completed" ||
        renderableLiveTaskCard.phase === "awaiting_approval" ||
        renderableLiveTaskCard.approvalGate?.status === "waiting")
    );
  const coldFileCount = isMinimalFrontDeskHot
    ? 0
    : botDeliverableAttachments.length + (showColdDiffAttachments ? matchedDiffs.length : 0);

  const coldFocusTargetId =
    effectiveLiveTaskCard?.taskLineId || matchedTaskLine?.id || msg.id;

  const handleHotStop = () => {
    if (effectiveLiveTaskCard?.taskLineId) {
      return desktopApi.stopTaskLine(effectiveLiveTaskCard.taskLineId).then(() => onRefresh());
    }
    if (onStopRun) {
      return onStopRun(effectiveBot?.id);
    }
    if (msg.threadId) {
      return desktopApi.stopThread(msg.threadId, effectiveBot?.id).then(() => onRefresh());
    }
  };

  const botBubbleInnerContent = isMinimalFrontDeskHot ? (
    <StatusHotBubble
      frameless
      cardless={cardless}
      bot={effectiveBot}
      run={{
        startedAt: effectiveLiveTaskCard?.startedAt ?? matchedTaskLine?.createdAt ?? msg.createdAt,
        turnPhase: effectiveBot?.turnPhase,
      }}
      messageId={msg.id}
      thinkingText={cardless && narrationSegments.length > 0 ? narrationSegments.join("\n\n") : undefined}
      toolCalls={cardless ? toolCalls : undefined}
      onStop={handleHotStop}
      onInspect={() => (onFocusTask ?? focusTask)(coldFocusTargetId)}
    />
  ) : !cardless && canBotInlineTime ? (
    <div className="tp-inline-ts-wrap">
      <StreamingMarkdown
        text={bodyText}
        isStreaming={false}
        trailingSpacer={opponentTimeSpacer}
        inlineMembers={effectiveInlineMembers}
        onMentionBot={onMentionBot}
        onPreviewLocalFile={handlePreviewLocalFile}
        onForwardLocalFile={handleForwardLocalFile}
        onSendToTerminal={onSendToTerminal}
      />
      <span className="tp-inline-ts-badge tp-tabular text-[var(--ink-muted)]">
        {bubbleTime}
      </span>
    </div>
  ) : (
    <div className={cn("flex flex-col gap-2", cardless && "w-full min-w-0")}>
      {loopState ? (
        <LoopStatusBar
          loopState={loopState}
          threadId={msg.threadId}
          onRefresh={onRefresh}
        />
      ) : null}

      {cardless && narrationSegments.length > 0 ? (
        <CollapsibleThinkingBlock
          narrationSegments={narrationSegments}
          elapsedMs={settledElapsedMs}
        />
      ) : null}

      {cardless && toolCalls.length > 0 ? (
        <CompleteToolExecutionFeed toolCalls={toolCalls} />
      ) : null}

      {hasTextBody ? (
        <StreamingMarkdown
          text={bodyText}
          isStreaming={false}
          inlineMembers={effectiveInlineMembers}
          onMentionBot={onMentionBot}
          onPreviewLocalFile={handlePreviewLocalFile}
          onForwardLocalFile={handleForwardLocalFile}
          onSendToTerminal={onSendToTerminal}
        />
      ) : null}

      {hasInteractiveInlineCard && renderableLiveTaskCard ? (
        <LiveTaskCard
          key={renderableLiveTaskCard.taskLineId || msg.id}
          card={renderableLiveTaskCard}
          modelOptions={modelOptions ?? []}
          onRefresh={onRefresh}
          canApprove={canApproveLiveTask}
          approverOwnerName={liveTaskLeadBot?.ownerName}
          reviewDiffs={matchedDiffs}
          attachments={msg.attachments}
          onPreviewDiff={onPreviewDiff}
          onResolveReview={onResolveReview}
          onOpenAttachment={setPreviewAttachment}
        />
      ) : null}

      {showInlineFailedTaskLine && matchedTaskLine ? (
        <LiveTaskStepsChecklist
          steps={matchedTaskLine.steps}
          accentColor={botAccentColor}
        />
      ) : null}

      {hasPendingActionCard && msg.actionCard ? (
        msg.actionCard.kind === "email_send_confirm" ? (
          <EmailSendConfirmCard card={msg.actionCard} onResolved={onRefresh} />
        ) : msg.actionCard.kind === "login_challenge" ? (
          <LoginChallengeCard card={msg.actionCard} onResolved={onRefresh} />
        ) : (
          <ApprovalBubbleContent
            card={msg.actionCard}
            localActorIds={localActorIds}
            isRemoteBot={isRemoteBot}
            ownerName={resolvedBot?.ownerName}
            onResolve={(decision) => onResolveCard(msg.actionCard!.id, decision)}
          />
        )
      ) : null}

      {hasResolvedActionCard &&
      msg.actionCard &&
      !(msg.actionCard.status === "approved_once" && (hasTextBody || Boolean(msg.liveTaskCard))) ? (
        msg.actionCard.status === "approved_once" ? (
          <div className="inline-flex max-w-full items-center gap-1.5 self-start text-[11.5px] text-[var(--ink-tertiary)]">
            {msg.actionCard.targetName ? (
              <span className="truncate font-medium text-[var(--ink-secondary)]">
                {msg.actionCard.targetName}
              </span>
            ) : null}
            {msg.actionCard.actionSummary && msg.actionCard.actionSummary !== msg.actionCard.targetName ? (
              <>
                {msg.actionCard.targetName ? <span className="shrink-0 text-[var(--ink-muted)]">·</span> : null}
                <span className="truncate">{msg.actionCard.actionSummary}</span>
              </>
            ) : null}
            {!msg.actionCard.targetName && !msg.actionCard.actionSummary ? (
              <span>{ACTION_STATUS_META.approved_once.label}</span>
            ) : null}
          </div>
        ) : (
          <div
            className="inline-flex max-w-full items-center gap-1.5 self-start rounded-[8px] px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)]"
            style={{
              background: "color-mix(in srgb, var(--bg-subtle) 82%, transparent)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {msg.actionCard.status === "denied" ? (
              <ShieldAlert size={11} className="shrink-0 text-[var(--status-danger)]" />
            ) : (
              <Check
                size={11}
                className={cn(
                  "shrink-0",
                  ACTION_STATUS_META[msg.actionCard.status]?.tone === "neutral"
                    ? "text-[var(--ink-tertiary)]"
                    : "text-[var(--status-online)]",
                )}
              />
            )}
            <span className="shrink-0 font-medium text-[var(--ink-primary)]">
              {ACTION_STATUS_META[msg.actionCard.status]?.label ?? "已处理"}
            </span>
            {msg.actionCard.targetName ? (
              <>
                <span className="shrink-0 text-[var(--ink-muted)]">·</span>
                <span className="truncate">{msg.actionCard.targetName}</span>
              </>
            ) : null}
            {msg.actionCard.actionSummary && msg.actionCard.actionSummary !== msg.actionCard.targetName ? (
              <span className="truncate text-[var(--ink-tertiary)]">
                {msg.actionCard.actionSummary}
              </span>
            ) : null}
          </div>
        )
      ) : null}

      {msg.role === "bot" ? (
        <MessageDocRefPills
          docRefs={deriveMessageDocRefs(msg, toolCalls, snapshot.docs)}
          botId={msg.senderBotId ?? null}
          onFocusLiveSurface={onFocusLiveSurface}
          onOpenDoc={onOpenDoc}
        />
      ) : null}

      {showBackgroundRunningChip || coldWorkflowStepCount > 0 || coldFileCount > 0 ? (
        <div
          className="mt-1 flex flex-col gap-2 pt-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex flex-wrap items-center gap-2">
            {showBackgroundRunningChip ? (
              <button
                type="button"
                onClick={() => (onFocusTask ?? focusTask)(coldFocusTargetId)}
                className="tp-press inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[8px] px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse motion-reduce:animate-none"
                  style={{ background: botAccentColor ?? "var(--status-online)" }}
                />
                <span>后台执行中 · 查看任务 →</span>
              </button>
            ) : null}
            {coldWorkflowStepCount > 0 ? (
              <button
                type="button"
                aria-expanded={coldWorkflowExpanded}
                onClick={() => setColdWorkflowExpanded((v) => !v)}
                className="tp-press inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[12px] tabular-nums text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <ListChecks size={12} aria-hidden="true" />
                <span>工作流 · {coldWorkflowStepCount} 步</span>
                <ChevronRight
                  size={12}
                  className={cn("transition-transform", coldWorkflowExpanded && "rotate-90")}
                  aria-hidden="true"
                />
              </button>
            ) : null}
            {coldFileCount > 0 ? (
              <button
                type="button"
                aria-expanded={coldFilesExpanded}
                onClick={() => setColdFilesExpanded((v) => !v)}
                className="tp-press inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[12px] tabular-nums text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <FileText size={12} aria-hidden="true" />
                <span>文件 · {coldFileCount}</span>
                <ChevronRight
                  size={12}
                  className={cn("transition-transform", coldFilesExpanded && "rotate-90")}
                  aria-hidden="true"
                />
              </button>
            ) : null}
            {coldWorkflowStepCount > 0 ? (
              <button
                type="button"
                onClick={() => (onFocusTask ?? focusTask)(coldFocusTargetId)}
                className="tp-press ml-auto inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11.5px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <span>在右侧查看</span>
                <ExternalLink size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {coldWorkflowExpanded && coldWorkflowStepCount > 0 ? (
            <div className="flex flex-col gap-2">
              {renderableLiveTaskCard ? (
                <LiveTaskCard
                  key={`cold-${renderableLiveTaskCard.taskLineId || msg.id}`}
                  card={renderableLiveTaskCard}
                  modelOptions={modelOptions ?? []}
                  onRefresh={onRefresh}
                  canApprove={canApproveLiveTask}
                  approverOwnerName={liveTaskLeadBot?.ownerName}
                  reviewDiffs={matchedDiffs}
                  attachments={msg.attachments}
                  onPreviewDiff={onPreviewDiff}
                  onResolveReview={onResolveReview}
                  onOpenAttachment={setPreviewAttachment}
                />
              ) : null}
              {!renderableLiveTaskCard && matchedTaskLine && matchedTaskLine.steps.length > 0 ? (
                <LiveTaskStepsChecklist
                  steps={matchedTaskLine.steps}
                  accentColor={botAccentColor}
                />
              ) : null}
              {!renderableLiveTaskCard && !matchedTaskLine && msg.workflowSteps && msg.workflowSteps.length > 0 ? (
                <div
                  className="flex flex-col gap-1 rounded-[10px] px-2.5 py-1.5"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    minWidth: 220,
                  }}
                >
                  {msg.workflowSteps.map((step) => (
                    <div
                      key={step.id}
                      className="flex items-center justify-between gap-3 text-[11.5px]"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Check size={10.5} className="shrink-0 text-[var(--status-online)]" />
                        <span className="truncate text-[var(--ink-secondary)]">
                          {step.title}
                        </span>
                      </span>
                      <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                        {step.botName}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {coldFilesExpanded && coldFileCount > 0 ? (
            <div className="flex flex-col gap-2">
              {botDeliverableAttachments.length > 0 ? (
                <OfficeArtifactDeliveryCard
                  attachments={botDeliverableAttachments}
                  onOpenAttachment={setPreviewAttachment}
                />
              ) : null}
              {showColdDiffAttachments ? (
                <CompactDiffAttachments
                  diffs={matchedDiffs}
                  onResolveReview={onResolveReview}
                  onPreviewDiff={onPreviewDiff}
                  onFocusLiveSurface={onFocusLiveSurface}
                  onOpenDoc={onOpenDoc}
                  onRefresh={onRefresh}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {!isLiveDraft && !isMessageLiveGenerating && !hasActiveLiveTask && !useQuietForegroundToolHeader && !hasUnifiedWorkflowBar ? (
        <SettledScaffoldingFooter
          toolCalls={cardless ? [] : toolCalls}
          narrationSegments={cardless ? [] : narrationSegments}
          isStopped={isStopped}
          stoppedStatusText={stoppedStatusText}
          isStoppedStatusOnlyBody={isStoppedStatusOnlyBody}
          hasBodyText={hasTextBody}
          stepCount={settledStepCount}
          elapsedMs={settledElapsedMs}
          foldedWorkflowNode={
            shouldFoldLiveTaskCard || shouldFoldWorkflowSteps || shouldFoldTaskLineSteps ? (
              <>
                {shouldFoldLiveTaskCard && renderableLiveTaskCard ? (
                  <LiveTaskCard
                    key={`folded-${renderableLiveTaskCard.taskLineId || msg.id}`}
                    card={renderableLiveTaskCard}
                    modelOptions={modelOptions ?? []}
                    onRefresh={onRefresh}
                    canApprove={canApproveLiveTask}
                    approverOwnerName={liveTaskLeadBot?.ownerName}
                    reviewDiffs={matchedDiffs}
                    attachments={msg.attachments}
                    onPreviewDiff={onPreviewDiff}
                    onResolveReview={onResolveReview}
                    onOpenAttachment={setPreviewAttachment}
                  />
                ) : null}
                {shouldFoldTaskLineSteps && matchedTaskLine ? (
                  <LiveTaskStepsChecklist
                    steps={matchedTaskLine.steps}
                    accentColor={botAccentColor}
                  />
                ) : null}
                {shouldFoldWorkflowSteps && msg.workflowSteps ? (
                  <div
                    className="flex flex-col gap-1 rounded-[10px] px-2.5 py-1.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      minWidth: 220,
                    }}
                  >
                    {msg.workflowSteps.map((step) => (
                      <div
                        key={step.id}
                        className="flex items-center justify-between gap-3 text-[11.5px]"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <Check size={10.5} className="shrink-0 text-[var(--status-online)]" />
                          <span className="truncate text-[var(--ink-secondary)]">
                            {step.title}
                          </span>
                        </span>
                        <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                          {step.botName}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            ) : undefined
          }
          onContinue={
            msg.role === "bot" && !isRemoteHuman
              ? async () => {
                  const targetBot = resolvedBot ?? bot;
                  if (msg.threadId) {
                    await desktopApi.continueBotMessage(msg.threadId, msg.id, targetBot?.id, {
                      reuseMessageId: msg.id,
                      resumeMode: msg.liveTaskCard ? "background" : "foreground",
                    });
                    await onRefresh();
                    return;
                  }
                  if (targetBot?.name && onMentionBot) {
                    onMentionBot(targetBot.name);
                  } else {
                    onReply(msg);
                  }
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );

  const guardrailComposerBlock =
    guardrailOpen && msg.role === "bot" && !isRemoteHuman ? (
      <div
        ref={guardrailPopoverRef}
        role="dialog"
        aria-label="沉淀护栏"
        className="mt-1 flex w-full max-w-[440px] flex-col gap-2 rounded-[12px] p-2.5"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-popover)",
        }}
      >
        <input
          type="text"
          autoFocus
          value={guardrailNote}
          disabled={guardrailSaving}
          placeholder="输入一句大白话，如：不要动 seed-studio.ts / 改完前端必须先跑验收"
          onChange={(e) => {
            setGuardrailNote(e.target.value);
            if (guardrailError) setGuardrailError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSubmitGuardrail();
            } else if (e.key === "Escape") {
              e.preventDefault();
              if (!guardrailSaving) setGuardrailOpen(false);
            }
          }}
          className="h-8 w-full rounded-[8px] px-2.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none focus:ring-1 focus:ring-[var(--ink-primary)]/20"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          {effectiveProjectId ? (
            <div
              role="group"
              aria-label="护栏作用范围"
              className="inline-flex items-center rounded-[7px] p-0.5"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <button
                type="button"
                disabled={guardrailSaving}
                onClick={() => setGuardrailScope("bot")}
                className={cn(
                  "h-6 rounded-[5.5px] border-0 px-2 text-[11px] transition-colors cursor-pointer outline-none",
                  guardrailScope === "bot"
                    ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                    : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                )}
              >
                仅此 Bot
              </button>
              <button
                type="button"
                disabled={guardrailSaving}
                onClick={() => setGuardrailScope("project")}
                className={cn(
                  "h-6 rounded-[5.5px] border-0 px-2 text-[11px] transition-colors cursor-pointer outline-none",
                  guardrailScope === "project"
                    ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                    : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                )}
              >
                当前项目
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
              <Shield size={11} />
              <span>仅此 Bot</span>
            </span>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={guardrailSaving}
              onClick={() => setGuardrailOpen(false)}
              className="h-6.5 rounded-[7px] border-0 bg-transparent px-2 text-[11.5px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none"
            >
              取消
            </button>
            <button
              type="button"
              disabled={guardrailSaving || !guardrailNote.trim()}
              onClick={() => void handleSubmitGuardrail()}
              className={cn(
                "tp-press inline-flex h-6.5 items-center gap-1 rounded-[7px] border-0 px-2.5 text-[11.5px] font-medium outline-none transition-opacity",
                guardrailSaving || !guardrailNote.trim()
                  ? "cursor-not-allowed bg-[var(--ink-primary)] text-[var(--bg-canvas)] opacity-45"
                  : "cursor-pointer bg-[var(--ink-primary)] text-[var(--bg-canvas)] hover:opacity-90",
              )}
            >
              {guardrailSaving ? (
                <Loader2 size={11.5} className="animate-spin" />
              ) : (
                <Shield size={11.5} />
              )}
              <span>沉淀护栏</span>
            </button>
          </div>
        </div>
        {guardrailError ? (
          <div className="text-[11px] text-red-500">{guardrailError}</div>
        ) : null}
      </div>
    ) : null;

  if (msg.isNotifier === true) {
    const notifierName = (msg.senderName || "").trim() || "通知器";
    const notifierBadgeText = (msg.notifierBadge || "").trim() || "通知器";
    return (
      <div
        id={`msg-${msg.id}`}
        data-message-id={msg.id}
        onClick={
          multiSelectMode
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                onToggleSelect?.(msg.id);
              }
            : undefined
        }
        onMouseEnter={(e) => {
          setNearBottomEdge(e.currentTarget.getBoundingClientRect().bottom > window.innerHeight - 130);
        }}
        className={cn(
          "group relative flex w-full min-w-0 items-start gap-2.5 overflow-visible transition-colors hover:z-20 focus-within:z-20",
          keepToolsVisible && "z-20",
          multiSelectMode && "cursor-pointer rounded-[14px] px-2 py-1.5 -mx-2 hover:bg-[var(--bg-hover)]/60",
          multiSelectMode && isSelected && "bg-[var(--bg-active)]/55",
        )}
      >
        {multiSelectMode ? (
          <div className="mt-7 shrink-0">
            <MultiSelectCheckbox checked={isSelected} />
          </div>
        ) : null}
        <div className={cn("relative flex min-w-0 flex-1 flex-col gap-1.5", multiSelectMode && "pointer-events-none")}>
          <div className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: rowGutter }}>
            <span className="shrink-0 font-medium text-[var(--ink-secondary)]" style={{ fontSize: 12.5 }}>
              {notifierName}
            </span>
            <span
              className="inline-flex h-[18px] shrink-0 items-center rounded-full px-2 text-[10.5px] font-medium"
              style={{
                background: "var(--bg-subtle)",
                color: "var(--ink-secondary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {notifierBadgeText}
            </span>
            {msg.pinned ? <Pin size={11} className="shrink-0" style={{ color: "var(--ink-muted)" }} /> : null}
          </div>

          <div className="flex items-end gap-2">
            <div className="shrink-0" style={{ width: rowAvatarSize }}>
              <div
                className="flex h-[28px] w-[28px] items-center justify-center rounded-full"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <Bell size={13.5} strokeWidth={1.85} />
              </div>
            </div>
            <div
              className="flex min-w-0 flex-col items-start gap-1.5"
              style={{ maxWidth: `calc(100% - ${rowGutter}px)` }}
            >
              {attachments.length > 0 ? (
                <div className="flex max-w-full items-start gap-2">
                  <MessageAttachmentsList
                    attachments={attachments}
                    align="start"
                    isRemoteMessage={false}
                    projectId={effectiveProjectId}
                    onOpenPreview={setPreviewAttachment}
                    onForwardAttachment={handleOpenForwardAttachment}
                    onRefresh={onRefresh}
                  />
                </div>
              ) : null}

              {hasTextBody ? (
                <div
                  className={cn(
                    "tp-msg-bubble-body max-w-full rounded-[16px] rounded-bl-[5px] px-3.5 py-2.5 break-words transition-shadow",
                    searchRingClass,
                  )}
                  style={{
                    fontSize: 14,
                    lineHeight: 1.55,
                    color: "var(--ink-primary)",
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <StreamingMarkdown
                    text={bodyText}
                    isStreaming={false}
                    inlineMembers={effectiveInlineMembers}
                    onMentionBot={onMentionBot}
                    onPreviewLocalFile={handlePreviewLocalFile}
                    onForwardLocalFile={handleForwardLocalFile}
                    onSendToTerminal={onSendToTerminal}
                  />
                  {reactions.length > 0 || bubbleTime ? (
                    <div className="mt-1.5 flex flex-wrap items-end justify-between gap-x-2.5 gap-y-1">
                      {reactions.length > 0 ? (
                        <MessageReactionsBar
                          reactions={reactions}
                          localActorIds={localActorIds}
                          align="start"
                          onToggle={(emoji) => void handleToggleReaction(emoji)}
                        />
                      ) : (
                        <span />
                      )}
                      {bubbleTime ? (
                        <span className="tp-tabular ml-auto shrink-0 text-[10.5px] leading-none text-[var(--ink-muted)] select-none">
                          {bubbleTime}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {!multiSelectMode ? (
            <div
              className={cn(
                "pointer-events-none absolute top-full left-10 z-30 pt-1 transition-opacity",
                keepToolsVisible
                  ? "pointer-events-auto opacity-100"
                  : "opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100",
              )}
            >
              <div
                className="tp-hover-action-bar relative flex items-center gap-0.5 rounded-[16px] px-1.5 py-0.5 text-[var(--ink-tertiary)]"
                style={{
                  background: "color-mix(in srgb, var(--bg-elevated) 96%, transparent)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "0 4px 14px rgba(0, 0, 0, 0.08)",
                  backdropFilter: "blur(10px)",
                }}
              >
                <Tool label="回复" onClick={() => onReply(msg)}>
                  <CornerUpLeft size={13.5} />
                </Tool>
                <Tool label={copied ? "已复制" : "复制"} onClick={handleCopy}>
                  {copied ? <Check size={13.5} /> : <Copy size={13.5} />}
                </Tool>
                <Tool label="转发" onClick={handleOpenForwardMessage}>
                  <Forward size={13.5} />
                </Tool>
                <Tool label={msg.pinned ? "取消置顶" : "置顶"} onClick={() => onTogglePin(msg)}>
                  {msg.pinned ? <PinOff size={13.5} /> : <Pin size={13.5} />}
                </Tool>
              </div>
            </div>
          ) : null}
        </div>

        <FilePreviewModal
          target={
            previewLocalFile
              ? previewLocalFile
              : previewAttachment
                ? {
                    attachment: previewAttachment,
                    sourceThreadId: msg.threadId,
                    messageId: msg.id,
                  }
                : null
          }
          onClose={() => {
            setPreviewAttachment(null);
            setPreviewLocalFile(null);
          }}
          onRefresh={onRefresh}
        />
        <ForwardMessageModal
          target={forwardTarget}
          currentThreadId={msg.threadId}
          onClose={() => setForwardTarget(null)}
        />
      </div>
    );
  }

  if (unifiedChainMode && !isRemoteHuman) {
    const showSegmentFooter =
      reactions.length > 0 || (unifiedChainIsLast && Boolean(bubbleTime || cacheHitBadge));

    return (
      <div
        id={`msg-${msg.id}`}
        data-message-id={msg.id}
        onClick={
          multiSelectMode
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                onToggleSelect?.(msg.id);
              }
            : undefined
        }
        onMouseEnter={(e) => {
          setNearBottomEdge(e.currentTarget.getBoundingClientRect().bottom > window.innerHeight - 130);
        }}
        className={cn(
          "flex w-full min-w-0 items-start gap-2 overflow-visible transition-colors",
          !unifiedChainIsFirst && "mt-2.5 border-t border-[var(--edge-hairline)]/65 pt-2.5",
          searchRingClass && "rounded-[10px] px-1.5 py-1 -mx-1.5",
          searchRingClass,
          multiSelectMode && "cursor-pointer rounded-[10px] px-1.5 py-1 -mx-1.5 hover:bg-[var(--bg-hover)]/60",
          multiSelectMode && isSelected && "bg-[var(--bg-active)]/55",
        )}
      >
        {multiSelectMode ? (
          <div className="mt-0.5 shrink-0">
            <MultiSelectCheckbox checked={isSelected} />
          </div>
        ) : null}

        <div className={cn("flex min-w-0 flex-1 flex-col gap-2", multiSelectMode && "pointer-events-none")}>
          {topAttachments.length > 0 ? (
            <div className="flex max-w-full items-start gap-2">
              <MessageAttachmentsList
                attachments={topAttachments}
                align="start"
                isRemoteMessage={false}
                projectId={effectiveProjectId}
                onOpenPreview={setPreviewAttachment}
                onForwardAttachment={handleOpenForwardAttachment}
                onRefresh={onRefresh}
              />
            </div>
          ) : null}

          {shouldRenderBotBubble ? botBubbleInnerContent : null}

          {msg.interviewSession ? (
            <InterviewCard
              session={msg.interviewSession}
              onRefresh={onRefresh}
              onEnterExecute={onEnterExecuteFromInterview}
            />
          ) : null}

          {msg.blindResult &&
          !(msg.liveTaskCard && msg.liveTaskCard.phase === "completed" && msg.liveTaskCard.blindResult) ? (
            <BlindResultFooter
              blindResult={msg.blindResult}
              taskLineId={msg.liveTaskCard?.taskLineId ?? blindTaskLineId ?? null}
              onRefresh={onRefresh}
            />
          ) : null}

          {skill ? (
            <SkillShareCard
              messageId={msg.id}
              threadId={msg.threadId}
              skill={skill}
              installed={skillInstalled}
              onRefresh={onRefresh}
            />
          ) : null}

          {showSegmentFooter ? (
            <div className="mt-0.5 flex flex-wrap items-end justify-between gap-x-2.5 gap-y-1">
              {reactions.length > 0 ? (
                <MessageReactionsBar
                  reactions={reactions}
                  localActorIds={localActorIds}
                  align="start"
                  onToggle={(emoji) => void handleToggleReaction(emoji)}
                />
              ) : (
                <span />
              )}
              {unifiedChainIsLast && (bubbleTime || cacheHitBadge) ? (
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  {cacheHitBadge}
                  {bubbleTime ? (
                    <span className="tp-tabular shrink-0 text-[10.5px] leading-none text-[var(--ink-muted)] select-none">
                      {bubbleTime}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {guardrailComposerBlock}

          {guardrailBadge ? (
            <div
              className="mt-0.5 inline-flex self-start items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Check size={11} style={{ color: "var(--status-online)" }} />
              <span>{guardrailBadge}</span>
            </div>
          ) : null}

          {!multiSelectMode && unifiedChainIsLast ? (
            <div
              className={cn(
                "pointer-events-none absolute top-full left-2 z-30 pt-1 transition-opacity",
                keepToolsVisible
                  ? "pointer-events-auto opacity-100"
                  : "opacity-0 group-hover/chain:pointer-events-auto group-hover/chain:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100",
              )}
            >
              <div
                className="tp-hover-action-bar relative flex max-w-full flex-wrap items-center gap-0.5 rounded-[16px] px-1.5 py-0.5 text-[var(--ink-tertiary)]"
                style={{
                  background: "color-mix(in srgb, var(--bg-elevated) 96%, transparent)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "0 4px 14px rgba(0, 0, 0, 0.08)",
                  backdropFilter: "blur(10px)",
                }}
              >
                {tools}
              </div>
            </div>
          ) : null}
        </div>

        <FilePreviewModal
          target={
            previewLocalFile
              ? previewLocalFile
              : previewAttachment
                ? {
                    attachment: previewAttachment,
                    sourceThreadId: msg.threadId,
                    messageId: msg.id,
                  }
                : null
          }
          onClose={() => {
            setPreviewAttachment(null);
            setPreviewLocalFile(null);
          }}
          onRefresh={onRefresh}
        />
        <ForwardMessageModal
          target={forwardTarget}
          currentThreadId={msg.threadId}
          onClose={() => setForwardTarget(null)}
        />
      </div>
    );
  }

  return (
    <div
      id={`msg-${msg.id}`}
      data-message-id={msg.id}
      onClick={
        multiSelectMode
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              onToggleSelect?.(msg.id);
            }
          : undefined
      }
      onMouseEnter={(e) => {
        setNearBottomEdge(e.currentTarget.getBoundingClientRect().bottom > window.innerHeight - 130);
      }}
      className={cn(
        "group relative flex w-full min-w-0 items-start gap-2.5 overflow-visible transition-colors hover:z-20 focus-within:z-20",
        keepToolsVisible && "z-20",
        multiSelectMode && "cursor-pointer rounded-[14px] px-2 py-1.5 -mx-2 hover:bg-[var(--bg-hover)]/60",
        multiSelectMode && isSelected && "bg-[var(--bg-active)]/55",
      )}
    >
      {multiSelectMode ? (
        <div className="mt-7 shrink-0">
          <MultiSelectCheckbox checked={isSelected} />
        </div>
      ) : null}
      <div className={cn("relative flex min-w-0 flex-1 flex-col gap-1.5", multiSelectMode && "pointer-events-none")}>
        {cardless && !isRemoteHuman ? (
          <>
            <div className="flex min-w-0 items-center gap-2">
              {(() => {
                const targetBotId =
                  resolvedBot?.id ?? msg.senderBotId ?? msg.actionCard?.botId ?? null;
                const botAvatarEl = (
                  <BotAvatar
                    bot={
                      resolvedBot ?? {
                        id: msg.senderBotId ?? msg.actionCard?.botId ?? msg.id,
                        name,
                        avatarShape: rawMsg.senderAvatarShape ?? undefined,
                        avatarColor: rawMsg.senderAvatarColor ?? undefined,
                      }
                    }
                    state={
                      activeBotTurnPhase
                        ? (avatarStateForTurnPhase(activeBotTurnPhase) ?? undefined)
                        : isLiveDraft || isAwaitingApproval || isInteractiveLiveTaskCard
                          ? (avatarStateForTurnPhase(
                              isAwaitingApproval || isInteractiveLiveTaskCard
                                ? "waiting_approval"
                                : "thinking",
                            ) ?? undefined)
                          : undefined
                    }
                    size={22}
                  />
                );
                return targetBotId ? (
                  <button
                    type="button"
                    aria-label={`查看 ${name} 的 Bot 名片`}
                    title={`查看 ${name} 的 Bot 名片`}
                    onClick={() => openBotProfile(targetBotId)}
                    className="tp-press block shrink-0 cursor-pointer border-0 bg-transparent p-0"
                  >
                    {botAvatarEl}
                  </button>
                ) : (
                  <div className="shrink-0">{botAvatarEl}</div>
                );
              })()}
              <span
                className="shrink-0 font-medium text-[var(--ink-primary)]"
                style={{ fontSize: 13 }}
              >
                {name}
              </span>
              {effectiveBot?.model ? (
                <span className="truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)]">
                  {effectiveBot.model}
                </span>
              ) : null}
              {bubbleTime ? (
                <span className="tp-tabular shrink-0 text-[11px] text-[var(--ink-muted)] select-none">
                  {bubbleTime}
                </span>
              ) : null}
              {cacheHitBadge}
              {msg.pinned ? <Pin size={11} className="shrink-0" style={{ color: "var(--ink-muted)" }} /> : null}
            </div>
            {quoted ? (
              <div className="flex min-w-0 max-w-full">
                <QuotePill quoted={quoted} align="start" inlineMembers={effectiveInlineMembers} />
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-2" style={{ paddingLeft: rowGutter }}>
              <span
                className={cn(
                  "shrink-0",
                  isRemoteHuman ? "font-medium text-[var(--ink-secondary)]" : "text-[var(--ink-tertiary)]",
                )}
                style={{ fontSize: 12.5 }}
              >
                {name}
              </span>
              {msg.pinned ? <Pin size={11} className="shrink-0" style={{ color: "var(--ink-muted)" }} /> : null}
            </div>
            {quoted ? (
              <div style={{ paddingLeft: rowGutter }} className="flex min-w-0 max-w-full">
                <QuotePill quoted={quoted} align="start" inlineMembers={effectiveInlineMembers} />
              </div>
            ) : null}
          </>
        )}

        <div className={cn("flex", cardless && !isRemoteHuman ? "w-full min-w-0 flex-col" : "items-end gap-2")}>
          {!(cardless && !isRemoteHuman) ? (
            <div className="shrink-0" style={{ width: rowAvatarSize }}>
              {isRemoteHuman ? (
                remoteFriendId ? (
                  <button
                    type="button"
                    aria-label={`查看 ${name} 的好友资料`}
                    title={`查看 ${name} 的好友资料`}
                    onClick={() =>
                      window.dispatchEvent(
                        new CustomEvent("3pace:open-profile", {
                          detail: { mode: "friend", friendId: remoteFriendId },
                        }),
                      )
                    }
                    className="tp-press block rounded-full border-0 bg-transparent p-0 cursor-pointer"
                  >
                    <PersonAvatar name={name} avatarUrl={remoteAvatarUrl} size={HUMAN_AVATAR} />
                  </button>
                ) : (
                  <PersonAvatar name={name} avatarUrl={remoteAvatarUrl} size={HUMAN_AVATAR} />
                )
              ) : (
                (() => {
                  const targetBotId =
                    resolvedBot?.id ?? msg.senderBotId ?? msg.actionCard?.botId ?? null;
                  const botAvatarEl = (
                    <BotAvatar
                      bot={
                        resolvedBot ?? {
                          id: msg.senderBotId ?? msg.actionCard?.botId ?? msg.id,
                          name,
                          avatarShape: rawMsg.senderAvatarShape ?? undefined,
                          avatarColor: rawMsg.senderAvatarColor ?? undefined,
                        }
                      }
                      state={
                        activeBotTurnPhase
                          ? (avatarStateForTurnPhase(activeBotTurnPhase) ?? undefined)
                          : isLiveDraft || isAwaitingApproval || isInteractiveLiveTaskCard
                            ? (avatarStateForTurnPhase(
                                isAwaitingApproval || isInteractiveLiveTaskCard
                                  ? "waiting_approval"
                                  : "thinking",
                              ) ?? undefined)
                            : undefined
                      }
                      size={BOT_AVATAR}
                    />
                  );
                  return targetBotId ? (
                    <button
                      type="button"
                      aria-label={`查看 ${name} 的 Bot 名片`}
                      title={`查看 ${name} 的 Bot 名片`}
                      onClick={() => openBotProfile(targetBotId)}
                      className="tp-press block cursor-pointer border-0 bg-transparent p-0"
                    >
                      {botAvatarEl}
                    </button>
                  ) : (
                    botAvatarEl
                  );
                })()
              )}
            </div>
          ) : null}
          <div
            className={cn(
              "flex min-w-0 flex-col items-start gap-1.5",
              cardless && !isRemoteHuman && "w-full",
            )}
            style={cardless && !isRemoteHuman ? undefined : { maxWidth: `calc(100% - ${rowGutter}px)` }}
          >
            {topAttachments.length > 0 ? (
              <div className="flex max-w-full items-start gap-2">
                <MessageAttachmentsList
                  attachments={topAttachments}
                  align="start"
                  isRemoteMessage={isRemoteHuman}
                  projectId={effectiveProjectId}
                  onOpenPreview={setPreviewAttachment}
                  onForwardAttachment={handleOpenForwardAttachment}
                  onRefresh={onRefresh}
                />
              </div>
            ) : null}

            {isRemoteHuman ? (
              hasTextBody ? (
                <div
                  className={cn(
                    "tp-human-bubble tp-msg-bubble-body max-w-full rounded-[16px] rounded-bl-[5px] px-3.5 py-2 break-words transition-shadow",
                    searchRingClass,
                  )}
                  style={{ fontSize: 14.5, lineHeight: 1.55, color: "var(--ink-primary)" }}
                >
                  {canHumanInlineTime ? (
                    <div className="tp-inline-ts-wrap">
                      <StreamingMarkdown
                        text={bodyText}
                        isStreaming={false}
                        trailingSpacer={opponentTimeSpacer}
                        inlineMembers={effectiveInlineMembers}
                        onMentionBot={onMentionBot}
                        onPreviewLocalFile={handlePreviewLocalFile}
                        onForwardLocalFile={handleForwardLocalFile}
                        onSendToTerminal={onSendToTerminal}
                      />
                      <span className="tp-inline-ts-badge tp-tabular text-[var(--ink-muted)]">
                        {bubbleTime}
                      </span>
                    </div>
                  ) : (
                    <>
                      <StreamingMarkdown
                        text={bodyText}
                        isStreaming={false}
                        inlineMembers={effectiveInlineMembers}
                        onMentionBot={onMentionBot}
                        onPreviewLocalFile={handlePreviewLocalFile}
                        onForwardLocalFile={handleForwardLocalFile}
                        onSendToTerminal={onSendToTerminal}
                      />
                      {humanReactionsInsideBubble ? (
                        <div className="mt-1.5 flex flex-wrap items-end justify-between gap-x-2.5 gap-y-1">
                          <MessageReactionsBar
                            reactions={reactions}
                            localActorIds={localActorIds}
                            align="start"
                            onToggle={(emoji) => void handleToggleReaction(emoji)}
                          />
                          {bubbleTime ? (
                            <span className="tp-tabular ml-auto shrink-0 text-[10.5px] leading-none text-[var(--ink-muted)] select-none">
                              {bubbleTime}
                            </span>
                          ) : null}
                        </div>
                      ) : bubbleTime ? (
                        <div className="mt-1 flex justify-end">
                          <span className="tp-tabular text-[10.5px] leading-none text-[var(--ink-muted)] select-none">
                            {bubbleTime}
                          </span>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              ) : null
            ) : shouldRenderBotBubble ? (
              isMinimalFrontDeskHot ? (
                <StatusHotBubble
                  bot={effectiveBot}
                  run={{
                    startedAt: effectiveLiveTaskCard?.startedAt ?? matchedTaskLine?.createdAt ?? msg.createdAt,
                    turnPhase: effectiveBot?.turnPhase,
                  }}
                  messageId={msg.id}
                  cardless={cardless}
                  thinkingText={cardless && narrationSegments.length > 0 ? narrationSegments.join("\n\n") : undefined}
                  toolCalls={cardless ? toolCalls : undefined}
                  onStop={handleHotStop}
                  onInspect={() => (onFocusTask ?? focusTask)(coldFocusTargetId)}
                  className={searchRingClass}
                />
              ) : (
              <div
                className={cn(
                  cardless
                    ? "tp-msg-bubble-body w-full min-w-0 max-w-full bg-transparent p-0 break-words"
                    : "tp-msg-bubble-body max-w-full rounded-[16px] rounded-bl-[5px] px-3.5 py-2.5 break-words transition-all",
                  !cardless &&
                    (isLiveDraft || isAwaitingApproval || isInteractiveLiveTaskCard
                      ? "tp-bot-bubble-live"
                      : "tp-bot-bubble"),
                  searchRingClass,
                )}
                style={
                  {
                    fontSize: 14.5,
                    lineHeight: cardless ? 1.6 : 1.55,
                    color: "var(--ink-primary)",
                    "--tp-bot-accent": botAccentColor,
                  } as CSSProperties
                }
              >
                {botBubbleInnerContent}

                {cardless ? (
                  botReactionsInsideBubble ? (
                    <div className="mt-1.5 flex flex-wrap items-end justify-between gap-x-2.5 gap-y-1">
                      <MessageReactionsBar
                        reactions={reactions}
                        localActorIds={localActorIds}
                        align="start"
                        onToggle={(emoji) => void handleToggleReaction(emoji)}
                      />
                    </div>
                  ) : null
                ) : !canBotInlineTime ? (
                  botReactionsInsideBubble ? (
                    <div className="mt-1.5 flex flex-wrap items-end justify-between gap-x-2.5 gap-y-1">
                      <MessageReactionsBar
                        reactions={reactions}
                        localActorIds={localActorIds}
                        align="start"
                        onToggle={(emoji) => void handleToggleReaction(emoji)}
                      />
                      <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        {cacheHitBadge}
                        {bubbleTime ? (
                          <span className="tp-tabular shrink-0 text-[10.5px] leading-none text-[var(--ink-muted)] select-none">
                            {bubbleTime}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  ) : bubbleTime || cacheHitBadge ? (
                    <div className="mt-1 flex items-center justify-end gap-1.5">
                      {cacheHitBadge}
                      {bubbleTime ? (
                        <span className="tp-tabular text-[10.5px] leading-none text-[var(--ink-muted)] select-none">
                          {bubbleTime}
                        </span>
                      ) : null}
                    </div>
                  ) : null
                ) : null}
              </div>
              )
            ) : null}

            {msg.interviewSession ? (
              <InterviewCard
                session={msg.interviewSession}
                onRefresh={onRefresh}
                onEnterExecute={onEnterExecuteFromInterview}
              />
            ) : null}

            {msg.blindResult && !(msg.liveTaskCard && msg.liveTaskCard.phase === "completed" && msg.liveTaskCard.blindResult) ? (
              <BlindResultFooter
                blindResult={msg.blindResult}
                taskLineId={msg.liveTaskCard?.taskLineId ?? blindTaskLineId ?? null}
                onRefresh={onRefresh}
              />
            ) : null}

            {skill ? (
              <SkillShareCard
                messageId={msg.id}
                threadId={msg.threadId}
                skill={skill}
                installed={skillInstalled}
                onRefresh={onRefresh}
              />
            ) : null}

            {!reactionsRenderedInsideBubble && (reactions.length > 0 || (!hasRenderedOpponentBubble && bubbleTime)) ? (
              <div className="mt-0.5 flex flex-wrap items-end gap-x-2.5 gap-y-1">
                {reactions.length > 0 ? (
                  <MessageReactionsBar
                    reactions={reactions}
                    localActorIds={localActorIds}
                    align="start"
                    onToggle={(emoji) => void handleToggleReaction(emoji)}
                  />
                ) : null}
                {!hasRenderedOpponentBubble && bubbleTime ? (
                  <span className="tp-tabular text-[10.5px] leading-none text-[var(--ink-muted)] select-none">
                    {bubbleTime}
                  </span>
                ) : null}
              </div>
            ) : null}

            {/* Poteto 1-Click Inline Guardrail Composer / Nudge / Confirmation */}
            {guardrailComposerBlock}

            {guardrailBadge ? (
              <div
                className="mt-0.5 inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <Check size={11} style={{ color: "var(--status-online)" }} />
                <span>{guardrailBadge}</span>
              </div>
            ) : null}
          </div>
        </div>

        {!multiSelectMode ? (
          launchActions ? (
            <div
              style={{ paddingLeft: rowGutter }}
              className="mt-1.5 flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                disabled={launchActions.launching}
                onClick={launchActions.onStartWork}
                className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11.5px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {launchActions.launching ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <Play size={10} fill="currentColor" />
                )}
                <span>开工</span>
              </button>
              <button
                type="button"
                onClick={launchActions.onEditWorkflow}
                className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] bg-transparent px-2.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <SlidersHorizontal size={11} strokeWidth={1.8} />
                <span>编辑工作流</span>
              </button>
              <div
                className={cn(
                  "relative z-20 transition-opacity",
                  keepToolsVisible
                    ? "pointer-events-auto opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100",
                )}
              >
                <div
                  className="tp-hover-action-bar relative flex max-w-full flex-wrap items-center gap-0.5 rounded-[16px] px-1.5 py-0.5 text-[var(--ink-tertiary)]"
                  style={{
                    background: "color-mix(in srgb, var(--bg-elevated) 96%, transparent)",
                    border: "0.5px solid var(--edge-strong)",
                    boxShadow: "0 4px 14px rgba(0, 0, 0, 0.08)",
                    backdropFilter: "blur(10px)",
                  }}
                >
                  {tools}
                </div>
              </div>
            </div>
          ) : (
            <div
              className={cn(
                "pointer-events-none absolute top-full left-10 z-20 max-w-full pt-1 transition-opacity",
                keepToolsVisible
                  ? "pointer-events-auto opacity-100"
                  : "opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100",
              )}
            >
              <div
                className="tp-hover-action-bar relative flex max-w-full flex-wrap items-center gap-0.5 rounded-[16px] px-1.5 py-0.5 text-[var(--ink-tertiary)]"
                style={{
                  background: "color-mix(in srgb, var(--bg-elevated) 96%, transparent)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "0 4px 14px rgba(0, 0, 0, 0.08)",
                  backdropFilter: "blur(10px)",
                }}
              >
                {tools}
              </div>
            </div>
          )
        ) : null}
      </div>

      <FilePreviewModal
        target={
          previewLocalFile
            ? previewLocalFile
            : previewAttachment
              ? {
                  attachment: previewAttachment,
                  sourceThreadId: msg.threadId,
                  messageId: msg.id,
                }
              : null
        }
        onClose={() => {
          setPreviewAttachment(null);
          setPreviewLocalFile(null);
        }}
        onRefresh={onRefresh}
      />
      <ForwardMessageModal
        target={forwardTarget}
        currentThreadId={msg.threadId}
        onClose={() => setForwardTarget(null)}
      />
    </div>
  );
});
