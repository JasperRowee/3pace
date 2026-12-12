import {
  BOT_TURN_PHASE_LABELS,
  isActiveBotTurnPhase,
  type BotTurnPhase,
} from "@3pace/shared";

export interface FrontDeskBotLike {
  readonly turnPhase?: BotTurnPhase | null;
  readonly busy?: boolean;
}

export interface FrontDeskRunLike {
  readonly startedAt?: number | null;
  readonly createdAt?: number | null;
  readonly turnPhase?: BotTurnPhase | null;
}

export interface FrontDeskStatus {
  readonly phase: BotTurnPhase;
  readonly label: string;
  readonly startedAt: number | null;
}

function isKnownPhase(value: unknown): value is BotTurnPhase {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(BOT_TURN_PHASE_LABELS, value);
}

function normalizeTimestamp(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

/**
 * Single source of truth for the minimal front-desk hot-bubble status.
 * Strictly derives the label from `turnPhase` + `BOT_TURN_PHASE_LABELS`;
 * never guesses or parses from `currentActivity` text.
 */
export function deriveFrontDeskStatus(
  bot: FrontDeskBotLike | null | undefined,
  run?: FrontDeskRunLike | null,
): FrontDeskStatus {
  let phase: BotTurnPhase = "thinking";
  if (bot && isKnownPhase(bot.turnPhase) && isActiveBotTurnPhase(bot.turnPhase)) {
    phase = bot.turnPhase;
  } else if (run && isKnownPhase(run.turnPhase) && isActiveBotTurnPhase(run.turnPhase)) {
    phase = run.turnPhase;
  }

  const startedAt = normalizeTimestamp(run?.startedAt) ?? normalizeTimestamp(run?.createdAt);
  return {
    phase,
    label: BOT_TURN_PHASE_LABELS[phase],
    startedAt,
  };
}

/**
 * Format elapsed duration since `startedAt` as a compact tabular timer string
 * (e.g. `04s`, `1m 05s`, `1h 02m`).
 */
export function formatElapsedTimer(startedAt: number | null | undefined, nowMs: number): string {
  const start = normalizeTimestamp(startedAt);
  if (start === null) return "";
  const totalSec = Math.max(0, Math.floor((nowMs - start) / 1000));
  if (totalSec < 60) {
    return `${String(totalSec).padStart(2, "0")}s`;
  }
  const mins = Math.floor((totalSec % 3600) / 60);
  if (totalSec < 3600) {
    return `${mins}m ${String(totalSec % 60).padStart(2, "0")}s`;
  }
  const hours = Math.floor(totalSec / 3600);
  return `${hours}h ${String(mins).padStart(2, "0")}m`;
}

const HARD_TERMINAL_WORKFLOW_STATUSES = new Set([
  "failed",
  "error",
  "cancelled",
  "canceled",
  "stopped",
  "interrupted",
]);

const FAILED_WORKFLOW_STATUSES = new Set(["failed", "error"]);

const TERMINAL_WORKFLOW_STATUSES = new Set([
  "completed",
  "done",
  ...HARD_TERMINAL_WORKFLOW_STATUSES,
]);

function normalizeStatusToken(status: string | null | undefined): string {
  return typeof status === "string" ? status.trim().toLowerCase() : "";
}

/**
 * Strictly terminal abort/error statuses (`failed`, `error`, `cancelled`, `stopped`, `interrupted`).
 * Must be checked BEFORE stale steps, loops, or streaming flags so failed/stopped workflows
 * NEVER stay hot or hide their error state inside `StatusHotBubble`.
 */
export function isHardTerminalWorkflowStatus(status: string | null | undefined): boolean {
  const norm = normalizeStatusToken(status);
  return norm.length > 0 && HARD_TERMINAL_WORKFLOW_STATUSES.has(norm);
}

/** True when a workflow/task status explicitly represents a failure/error. */
export function isFailedWorkflowStatus(status: string | null | undefined): boolean {
  const norm = normalizeStatusToken(status);
  return norm.length > 0 && FAILED_WORKFLOW_STATUSES.has(norm);
}

/** True for any terminal workflow status (completed/done or failed/error/cancelled/stopped/interrupted). */
export function isTerminalWorkflowStatus(status: string | null | undefined): boolean {
  const norm = normalizeStatusToken(status);
  return norm.length > 0 && TERMINAL_WORKFLOW_STATUSES.has(norm);
}

export function isFrontDeskWorkflowHardTerminal(
  workflowStatus?: string | null,
  taskLineStatus?: string | null,
): boolean {
  return (
    isHardTerminalWorkflowStatus(workflowStatus) ||
    isHardTerminalWorkflowStatus(taskLineStatus)
  );
}

export interface FrontDeskInteractiveCardLike {
  readonly actionCard?: { readonly status?: string | null } | null;
  readonly liveTaskCard?: {
    readonly phase?: string | null;
    readonly approvalGate?: { readonly status?: string | null } | null;
  } | null;
}

/**
 * True when a message carries a pending user-interactive card
 * (`login_challenge`, `permission_confirm`, `email_send_confirm`, workflow `proposed` / `awaiting_approval` / approval gate).
 */
export function hasPendingInteractiveCard(msg: FrontDeskInteractiveCardLike | null | undefined): boolean {
  if (!msg) return false;
  if (msg.actionCard?.status === "pending") return true;
  if (msg.liveTaskCard) {
    const phase = normalizeStatusToken(msg.liveTaskCard.phase);
    if (
      phase === "proposed" ||
      phase === "awaiting_approval" ||
      msg.liveTaskCard.approvalGate?.status === "waiting"
    ) {
      return true;
    }
  }
  return false;
}

const NON_RUNNING_WORKFLOW_STATUSES = new Set([
  "proposed",
  "awaiting_approval",
  "waiting_approval",
  "waiting_user",
  "idle",
  "pending_approval",
]);

/**
 * True when a workflow or taskLine status represents active background execution
 * (neither terminal nor paused awaiting user input/approval).
 */
export function isRunningBackgroundWorkflowStatus(status: string | null | undefined): boolean {
  const norm = normalizeStatusToken(status);
  if (!norm) return false;
  if (isTerminalWorkflowStatus(norm)) return false;
  if (NON_RUNNING_WORKFLOW_STATUSES.has(norm)) return false;
  return true;
}

export interface BackgroundTaskStatusInput {
  readonly workflowStatus?: string | null;
  readonly taskLineStatus?: string | null;
  readonly activeWorkflowStepCount?: number;
  readonly hasActiveLoop?: boolean;
  readonly isStopped?: boolean;
}

/**
 * True when a dispatched workflow / taskLine / loop is still actively running in the background
 * (used to show the subtle clickable `后台执行中 · 查看任务 →` footer chip on a cooled-down reply bubble).
 */
export function hasRunningBackgroundTask(input: BackgroundTaskStatusInput): boolean {
  if (input.isStopped) return false;
  if (isFrontDeskWorkflowHardTerminal(input.workflowStatus, input.taskLineStatus)) {
    return false;
  }
  return Boolean(
    isRunningBackgroundWorkflowStatus(input.workflowStatus) ||
      isRunningBackgroundWorkflowStatus(input.taskLineStatus) ||
      (input.activeWorkflowStepCount ?? 0) > 0 ||
      input.hasActiveLoop,
  );
}

export interface FrontDeskWorkflowEvaluationInput {
  readonly workflowStatus?: string | null;
  readonly taskLineStatus?: string | null;
  readonly isStreaming?: boolean;
  readonly hasRunningTool?: boolean;
  readonly activeWorkflowStepCount?: number;
  readonly hasActiveLoop?: boolean;
  readonly isStopped?: boolean;
  readonly hasPendingInteractiveCard?: boolean;
  /** True when the front-desk message already has a completed natural reply text (`!streaming && text.trim().length > 0`). */
  readonly hasCompletedReplyText?: boolean;
}

/**
 * Determine whether a bot message/workflow should render as a minimal `StatusHotBubble`.
 * - Evaluates hard-terminal statuses (`failed`/`error`/`cancelled`/`stopped`/`interrupted`)
 *   BEFORE stale steps, loops, or streaming flags.
 * - Keeps `StatusHotBubble` active while the front-desk turn itself is still streaming/thinking/dispatching.
 * - Once the front-desk bot finishes writing its natural reply (`!isStreaming && hasCompletedReplyText`),
 *   cools down immediately even if dispatched background workflows/taskLines are still running.
 */
export function shouldShowFrontDeskHotBubble(
  input: FrontDeskWorkflowEvaluationInput,
): boolean {
  if (input.isStopped) return false;
  if (isFrontDeskWorkflowHardTerminal(input.workflowStatus, input.taskLineStatus)) {
    return false;
  }
  if (input.hasPendingInteractiveCard) return false;
  if (input.isStreaming) return true;
  if (input.hasCompletedReplyText) return false;
  const workflowIsLive = isRunningBackgroundWorkflowStatus(input.workflowStatus);
  return Boolean(
    input.hasRunningTool ||
      (input.activeWorkflowStepCount ?? 0) > 0 ||
      input.hasActiveLoop ||
      workflowIsLive,
  );
}

export interface UnifiedChainPartition<T> {
  readonly collapseToChainHotBubble: boolean;
  readonly visiblePendingInteractiveItems: readonly T[];
}

/**
 * Partition a unified bot chain while a child is actively running:
 * collapse completed intermediate plan/narration children behind ONE chain-level `StatusHotBubble`,
 * while keeping any pending interactive cards (`login_challenge` / `permission_confirm` / approval) visible.
 *
 * When `isItemCompletedReply` is supplied and no item is actively streaming (and `attachLiveTail` is false),
 * a chain that already has a completed front-desk natural reply cools down immediately so the reply
 * is visible while background workflows continue in the right-side Tasks drawer.
 */
export function partitionUnifiedChainForFrontDesk<T>(
  items: readonly T[],
  options: {
    readonly attachLiveTail: boolean;
    readonly isItemRunning: (item: T) => boolean;
    readonly isItemPendingInteractive: (item: T) => boolean;
    readonly isItemStreaming?: (item: T) => boolean;
    readonly isItemCompletedReply?: (item: T) => boolean;
  },
): UnifiedChainPartition<T> {
  const anyStreaming = options.isItemStreaming
    ? items.some((item) => options.isItemStreaming!(item))
    : false;
  const hasCompletedReply =
    !options.attachLiveTail &&
    !anyStreaming &&
    Boolean(options.isItemCompletedReply && items.some((item) => options.isItemCompletedReply!(item)));

  const collapseToChainHotBubble = hasCompletedReply
    ? false
    : options.attachLiveTail || anyStreaming || items.some((item) => options.isItemRunning(item));
  if (!collapseToChainHotBubble) {
    return {
      collapseToChainHotBubble: false,
      visiblePendingInteractiveItems: [],
    };
  }
  return {
    collapseToChainHotBubble: true,
    visiblePendingInteractiveItems: items.filter((item) =>
      options.isItemPendingInteractive(item),
    ),
  };
}
