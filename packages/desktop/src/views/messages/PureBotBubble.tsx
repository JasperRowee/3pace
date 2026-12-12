import { ChevronRight, ExternalLink, FileText, GitBranch, Play } from "lucide-react";
import { memo, useId, useMemo, useState, type CSSProperties, type ReactElement } from "react";
import { botInk, cn } from "@3pace/ui";
import type { Bot, Message } from "@3pace/shared";
import { filterDeliverables } from "@3pace/kernel/deliverables";
import { StreamingMarkdown, type StreamingMarkdownProps } from "./StreamingMarkdown.tsx";
import { PureWorkflowStrip, type WorkflowStripRun, type WorkflowStripStep } from "./PureWorkflowStrip.tsx";
import { PureDeliveryBar, type PureDeliveryActionResult, type PureDeliveryItem } from "./PureDeliveryBar.tsx";
import { StatusHotBubble } from "./StatusHotBubble.tsx";
import {
  hasRunningBackgroundTask,
  isFailedWorkflowStatus,
  isHardTerminalWorkflowStatus,
} from "./frontDeskStatus.ts";

/** One pre-tool intermediate item; always folded, never shown inline. */
export interface PureBotSegment {
  readonly id: string;
  readonly kind: "narration" | "tool";
  /** narration: markdown prose; tool: one-line human label (e.g. "读取 report.pdf"). */
  readonly text: string;
}

export interface PureBotWorkflow {
  readonly run: WorkflowStripRun;
  readonly steps: readonly WorkflowStripStep[];
  readonly workflowRunId?: string | null;
  readonly workflowNetId?: string | null;
  readonly isWorkflow?: boolean;
  readonly assignmentId?: string | null;
  readonly delegated?: boolean;
  readonly workers?: readonly unknown[];
  /** Used for `waiting_approval` (批准) ONLY. `proposed` (开工) is always gated through onStart. */
  readonly onApprove?: (runId: string) => void | Promise<void>;
  readonly onStop?: (runId: string) => void | Promise<void>;
  readonly onOpenStep?: (step: WorkflowStripStep) => void;
}

export interface PureBotDelivery<T extends PureDeliveryItem = PureDeliveryItem> {
  readonly onPreview: (item: T) => void;
  readonly onCopyFile: (item: T) => PureDeliveryActionResult;
  readonly onDownload: (item: T) => PureDeliveryActionResult;
}

export type PureBotMarkdownHandlers = Pick<
  StreamingMarkdownProps,
  | "inlineMembers"
  | "onMentionBot"
  | "onPreviewLocalFile"
  | "onForwardLocalFile"
  | "onSendToTerminal"
  | "onInteractiveUiAction"
>;

export interface PureBotBubbleProps<T extends PureDeliveryItem = PureDeliveryItem> {
  readonly message: Pick<Message, "id" | "threadId" | "text"> & {
    readonly createdAt?: number;
    readonly streaming?: boolean;
  };
  readonly bot: Pick<Bot, "id" | "name" | "avatarColor" | "avatarShape"> & {
    readonly turnPhase?: Bot["turnPhase"];
    readonly busy?: boolean;
  };
  /** Authoritative: true while ANY turn/subtask/workflow under the root turn is live (from LiveTurns). */
  readonly hot: boolean;
  readonly segments: readonly PureBotSegment[];
  readonly workflow: PureBotWorkflow | null;
  /** FULL, unfiltered list for the whole root-turn chain. Never pre-slice. */
  readonly deliverables: readonly T[];
  readonly needsStartApproval: boolean;
  /** initiatorId === "me" of the root turn. */
  readonly triggeredByMe: boolean;
  readonly onStart?: () => void | Promise<void>;
  readonly onStop?: () => void | Promise<void>;
  readonly onFocusTask?: (runIdOrMsgId: string) => void;
  readonly delivery?: PureBotDelivery<T>;
  readonly markdown?: PureBotMarkdownHandlers;
}

export function canShowStart(
  p: Pick<PureBotBubbleProps, "needsStartApproval" | "triggeredByMe" | "onStart">,
): boolean {
  return p.needsStartApproval === true && p.triggeredByMe === true && typeof p.onStart === "function";
}

export function foldLabel(count: number, hot: boolean): string {
  return hot ? `查阅中 · ${count} 项` : `已完成 · 查阅 ${count} 项`;
}

const START_BUTTON_STYLE: CSSProperties = {
  background: "var(--accent)",
  color: "var(--accent-ink)",
};

const STOPPED_ONLY_LINE_RE =
  /^\s*(?:>\s*)+(?:[⏹■▪]\s*)?(?:[（(\[]\s*)?已手动停止(?:生成|该任务)?(?:[（(][^）)\r\n]*[）)])?(?:\s*[）)\]])?\s*$|^\s*[⏹■▪]\s*(?:[（(\[]\s*)?已手动停止(?:生成|该任务)?(?:[（(][^）)\r\n]*[）)])?(?:\s*[）)\]])?\s*$/;

function formatReadableStoppedLine(raw: string): string {
  let text = raw.trim();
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

function normalizePureBotDisplayText(
  rawText: string,
  workflowStatus?: string | null,
): { displayText: string; isStoppedMessage: boolean } {
  const trimmed = rawText.trim();
  if (trimmed && STOPPED_ONLY_LINE_RE.test(trimmed)) {
    return {
      displayText: formatReadableStoppedLine(trimmed),
      isStoppedMessage: true,
    };
  }
  const normStatus = typeof workflowStatus === "string" ? workflowStatus.trim().toLowerCase() : "";
  const isCancelled =
    normStatus === "cancelled" ||
    normStatus === "canceled" ||
    normStatus === "stopped" ||
    normStatus === "interrupted";
  if (!trimmed && isCancelled) {
    return {
      displayText: normStatus === "interrupted" ? "已中断" : "已手动停止",
      isStoppedMessage: true,
    };
  }
  return {
    displayText: rawText,
    isStoppedMessage: isCancelled,
  };
}

function hasNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * True ONLY when `workflow` / `message` represents a real dispatched assignment or workflow run
 * (matching the right-side Tasks drawer filter: `workflowRunId`, `isWorkflow`, `workers?.length > 0`,
 * `assignmentId`, or `delegated`). Ordinary front-desk chat turns MUST return false.
 */
function isRealDispatchedPureWorkflow(
  workflow: PureBotWorkflow | null,
  message: PureBotBubbleProps["message"],
): boolean {
  if (!workflow) return false;
  const wf = workflow as PureBotWorkflow & Record<string, unknown>;
  const run = workflow.run as WorkflowStripRun & Record<string, unknown>;
  const msg = message as PureBotBubbleProps["message"] & Record<string, unknown>;

  if (
    hasNonEmptyString(wf.workflowRunId) ||
    hasNonEmptyString(run.workflowRunId) ||
    hasNonEmptyString(msg.workflowRunId) ||
    hasNonEmptyString(wf.workflowNetId) ||
    hasNonEmptyString(run.workflowNetId) ||
    hasNonEmptyString(msg.workflowNetId)
  ) {
    return true;
  }
  if (wf.isWorkflow === true || run.isWorkflow === true || msg.isWorkflow === true) {
    return true;
  }
  if (
    hasNonEmptyString(wf.assignmentId) ||
    hasNonEmptyString(run.assignmentId) ||
    hasNonEmptyString(msg.assignmentId)
  ) {
    return true;
  }
  if (wf.delegated === true || run.delegated === true || msg.delegated === true) {
    return true;
  }
  if (
    (Array.isArray(wf.workers) && wf.workers.length > 0) ||
    (Array.isArray(run.workers) && run.workers.length > 0)
  ) {
    return true;
  }
  if (
    typeof run.id === "string" &&
    (run.id.startsWith("wfrun_") || run.id.startsWith("wf_"))
  ) {
    return true;
  }
  if (typeof message.id === "string" && message.id.startsWith("msg_wfcard_")) {
    return true;
  }
  return false;
}

function PureBotBubbleInner<T extends PureDeliveryItem>(
  props: PureBotBubbleProps<T>,
): ReactElement | null {
  const {
    message,
    bot,
    hot,
    segments,
    workflow,
    deliverables,
    needsStartApproval,
    onStart,
    onStop,
    onFocusTask,
    delivery,
    markdown,
  } = props;

  const [foldOpen, setFoldOpen] = useState(false);
  const [workflowFooterOpen, setWorkflowFooterOpen] = useState(false);
  const [filesFooterOpen, setFilesFooterOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [seenGate, setSeenGate] = useState(needsStartApproval);
  if (seenGate !== needsStartApproval) {
    setSeenGate(needsStartApproval);
    setStarting(false);
  }
  const foldId = useId();
  const workflowFooterId = useId();
  const filesFooterId = useId();

  const accent = useMemo(
    () => botInk({ id: bot.id, name: bot.name, avatarColor: bot.avatarColor, avatarShape: bot.avatarShape }),
    [bot.id, bot.name, bot.avatarColor, bot.avatarShape],
  );
  const shellStyle = useMemo(
    () => ({ "--tp-bot-accent": accent }) as CSSProperties,
    [accent],
  );
  const visibleCount = useMemo(() => filterDeliverables(deliverables).length, [deliverables]);
  const startApprove = useMemo(
    () => (typeof onStart === "function" ? () => onStart() : undefined),
    [onStart],
  );

  const { displayText, isStoppedMessage } = normalizePureBotDisplayText(
    message.text,
    workflow?.run.status,
  );
  const hasText = displayText.trim().length > 0;
  const start = canShowStart(props);
  const proposed = workflow?.run.status === "proposed";
  const waitingApproval = workflow?.run.status === "waiting_approval";
  const workflowHardTerminal = isHardTerminalWorkflowStatus(workflow?.run.status);
  const workflowFailed = isFailedWorkflowStatus(workflow?.run.status);
  const realDispatchedWorkflow = isRealDispatchedPureWorkflow(workflow, message);
  const isBackgroundWorkflowRunning = Boolean(
    workflow !== null &&
      !workflowHardTerminal &&
      !proposed &&
      !waitingApproval &&
      hasRunningBackgroundTask({ workflowStatus: workflow.run.status }),
  );
  // Front-desk reply finished while a dispatched background workflow is still running:
  // cool down the chat bubble immediately and show the reply + `后台执行中 · 查看任务 →` chip.
  const frontDeskFinishedWithBackground =
    hasText && !isStoppedMessage && message.streaming !== true && isBackgroundWorkflowRunning;
  // Failed / error / cancelled / stopped / interrupted workflows are strictly terminal:
  // never stay hot or hide their error state inside StatusHotBubble.
  const effectiveHot =
    hot && !isStoppedMessage && !workflowHardTerminal && !frontDeskFinishedWithBackground;
  const stripApprove = proposed ? (start ? startApprove : undefined) : workflow?.onApprove;
  const showStartButton = start && !proposed;
  const hasDelivery = delivery !== undefined && visibleCount > 0;
  const inlineInteractiveWorkflow =
    workflow !== null && (proposed || waitingApproval || workflowFailed);
  const showBackgroundRunningChip =
    frontDeskFinishedWithBackground && !inlineInteractiveWorkflow;
  const collapsibleWorkflow =
    workflow !== null &&
    realDispatchedWorkflow &&
    !inlineInteractiveWorkflow &&
    !showBackgroundRunningChip;
  const hasCard =
    inlineInteractiveWorkflow ||
    showBackgroundRunningChip ||
    collapsibleWorkflow ||
    hasDelivery ||
    showStartButton;

  // Minimal front-desk status hot bubble while running (unless paused on user approval/proposed plan)
  if (effectiveHot && !proposed && !waitingApproval) {
    const stopHandler =
      onStop ??
      (workflow?.onStop ? () => workflow.onStop!(workflow.run.id) : undefined);
    const focusId = workflow?.run.id || message.id;
    return (
      <StatusHotBubble
        bot={bot}
        run={{
          startedAt: workflow?.run.startedAt ?? message.createdAt ?? null,
          turnPhase: bot.turnPhase,
        }}
        messageId={message.id}
        onStop={stopHandler}
        onInspect={onFocusTask ? () => onFocusTask(focusId) : undefined}
      />
    );
  }

  if (!effectiveHot && !hasText && segments.length === 0 && !hasCard) {
    return null;
  }

  const handleStart = () => {
    if (starting || typeof onStart !== "function") return;
    setStarting(true);
    try {
      Promise.resolve(onStart()).catch(() => setStarting(false));
    } catch {
      setStarting(false);
    }
  };

  const workflowStepCount = workflow ? Math.max(workflow.steps.length, 1) : 0;
  const showColdFooter = showBackgroundRunningChip || collapsibleWorkflow || hasDelivery;
  const focusTargetId = workflow?.run.id || message.id;

  return (
    <article
      data-message-id={message.id}
      data-bot-id={bot.id}
      data-hot={effectiveHot ? "1" : "0"}
      aria-busy={effectiveHot}
      style={shellStyle}
      className={cn(
        "tp-msg-bubble-body flex min-w-0 max-w-full flex-col gap-2 rounded-[16px] rounded-bl-[5px] px-3 py-2",
        effectiveHot ? "tp-bot-bubble-live motion-reduce:animate-none" : "tp-bot-bubble",
      )}
    >
      {hasText ? (
        <StreamingMarkdown text={displayText} isStreaming={false} {...markdown} />
      ) : null}

      {segments.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={foldOpen}
            aria-controls={foldId}
            onClick={() => setFoldOpen((open) => !open)}
            className="tp-press inline-flex h-6 w-fit cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1 text-[12px] tabular-nums text-[var(--ink-tertiary)] hover:text-[var(--ink-secondary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)]"
          >
            {foldLabel(segments.length, effectiveHot)}
            <ChevronRight size={12} className={cn("transition-transform", foldOpen && "rotate-90")} aria-hidden />
          </button>
          {foldOpen && (
            <div
              id={foldId}
              className="flex flex-col gap-1.5 border-l-[0.5px] border-[var(--edge-hairline)] pl-2.5 text-[12.5px] text-[var(--ink-secondary)]"
            >
              {segments.map((s, index) => {
                const key = s.id || `seg-${index}`;
                return s.kind === "narration" ? (
                  <StreamingMarkdown key={key} text={s.text} isStreaming={false} {...markdown} />
                ) : (
                  <div key={key} className="truncate">
                    {s.text}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {inlineInteractiveWorkflow && workflow !== null && (
        <PureWorkflowStrip
          run={workflow.run}
          steps={workflow.steps}
          hot={effectiveHot}
          onApprove={stripApprove}
          onStop={workflow.onStop}
          onOpenStep={workflow.onOpenStep}
        />
      )}

      {showStartButton && (
        <div className="flex">
          <button
            type="button"
            disabled={starting}
            onClick={handleStart}
            className="tp-press inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border-0 px-3 text-[12.5px] font-medium focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
            style={START_BUTTON_STYLE}
          >
            <Play size={12} aria-hidden /> 开工
          </button>
        </div>
      )}

      {showColdFooter && (
        <div
          className="mt-1 flex flex-col gap-2 pt-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex flex-wrap items-center gap-2">
            {showBackgroundRunningChip && (
              <button
                type="button"
                onClick={onFocusTask ? () => onFocusTask(focusTargetId) : undefined}
                disabled={!onFocusTask}
                className="tp-press inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[8px] px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-default"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse motion-reduce:animate-none"
                  style={{ background: accent }}
                />
                <span>后台执行中 · 查看任务 →</span>
              </button>
            )}
            {collapsibleWorkflow && (
              <button
                type="button"
                aria-expanded={workflowFooterOpen}
                aria-controls={workflowFooterId}
                onClick={() => setWorkflowFooterOpen((v) => !v)}
                className="tp-press inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[12px] tabular-nums text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)]"
              >
                <GitBranch size={12} aria-hidden />
                <span>工作流 · {workflowStepCount} 步</span>
                <ChevronRight
                  size={12}
                  className={cn("transition-transform", workflowFooterOpen && "rotate-90")}
                  aria-hidden
                />
              </button>
            )}
            {hasDelivery && (
              <button
                type="button"
                aria-expanded={filesFooterOpen}
                aria-controls={filesFooterId}
                onClick={() => setFilesFooterOpen((v) => !v)}
                className="tp-press inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[12px] tabular-nums text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)]"
              >
                <FileText size={12} aria-hidden />
                <span>文件 · {visibleCount}</span>
                <ChevronRight
                  size={12}
                  className={cn("transition-transform", filesFooterOpen && "rotate-90")}
                  aria-hidden
                />
              </button>
            )}
            {collapsibleWorkflow && onFocusTask && (
              <button
                type="button"
                onClick={() => onFocusTask(focusTargetId)}
                className="tp-press ml-auto inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11.5px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)]"
              >
                <span>在右侧查看</span>
                <ExternalLink size={11} aria-hidden />
              </button>
            )}
          </div>

          {collapsibleWorkflow && workflowFooterOpen && workflow !== null && (
            <div id={workflowFooterId}>
              <PureWorkflowStrip
                run={workflow.run}
                steps={workflow.steps}
                hot={false}
                onApprove={stripApprove}
                onStop={workflow.onStop}
                onOpenStep={workflow.onOpenStep}
              />
            </div>
          )}

          {hasDelivery && filesFooterOpen && delivery && (
            <div id={filesFooterId}>
              <PureDeliveryBar
                items={deliverables}
                onPreview={delivery.onPreview}
                onCopyFile={delivery.onCopyFile}
                onDownload={delivery.onDownload}
              />
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export const PureBotBubble = memo(PureBotBubbleInner) as typeof PureBotBubbleInner;
