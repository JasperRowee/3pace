import { AlertCircle, Check, ChevronDown, ChevronRight, ExternalLink, FileCode2, FileText, GitBranch, Loader2, Play, Terminal, Wrench } from "lucide-react";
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

/** One pre-tool intermediate item (thinking/narration or tool call). */
export interface PureBotSegment {
  readonly id: string;
  readonly kind: "narration" | "tool";
  /** narration: thinking/reasoning prose; tool: tool name or human label. */
  readonly text: string;
  readonly toolName?: string;
  readonly status?: "running" | "done" | "error";
  readonly input?: unknown;
  readonly output?: unknown;
  readonly result?: unknown;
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
    readonly thinkingTrace?: string | null;
    readonly elapsedMs?: number | null;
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
  /** Native raw session ONLY: cardless full-width layout with collapsible thinking & tool feed. */
  readonly cardless?: boolean;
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

function formatSegmentPayload(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatThinkingSeconds(elapsedMs?: number | null): string | null {
  if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 500) return null;
  const secs = Math.max(1, Math.round(elapsedMs / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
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
    cardless = false,
  } = props;

  const [foldOpen, setFoldOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [workflowFooterOpen, setWorkflowFooterOpen] = useState(false);
  const [filesFooterOpen, setFilesFooterOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [seenGate, setSeenGate] = useState(needsStartApproval);
  if (seenGate !== needsStartApproval) {
    setSeenGate(needsStartApproval);
    setStarting(false);
  }
  const foldId = useId();
  const thinkingId = useId();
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

  const narrationSegments = useMemo(
    () => segments.filter((s) => s.kind === "narration" && s.text.trim().length > 0),
    [segments],
  );
  const toolSegments = useMemo(
    () => segments.filter((s) => s.kind === "tool"),
    [segments],
  );
  const fullThinkingText = useMemo(() => {
    const parts: string[] = [];
    if (typeof message.thinkingTrace === "string" && message.thinkingTrace.trim()) {
      parts.push(message.thinkingTrace.trim());
    }
    for (const seg of narrationSegments) {
      const t = seg.text.trim();
      if (t && !parts.includes(t)) parts.push(t);
    }
    return parts.join("\n\n");
  }, [message.thinkingTrace, narrationSegments]);
  const thinkingDurationLabel = formatThinkingSeconds(message.elapsedMs);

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
        cardless={cardless}
        thinkingText={cardless ? fullThinkingText || null : undefined}
        toolCalls={
          cardless
            ? toolSegments.map((s) => ({
                id: s.id,
                name: s.toolName || s.text,
                summary: s.toolName ? s.text : undefined,
                status: s.status ?? "done",
                input: s.input,
                result: s.result ?? s.output,
              }))
            : undefined
        }
        onStop={stopHandler}
        onInspect={onFocusTask ? () => onFocusTask(focusId) : undefined}
      />
    );
  }

  if (
    !effectiveHot &&
    !hasText &&
    (cardless ? !fullThinkingText && toolSegments.length === 0 : segments.length === 0) &&
    !hasCard
  ) {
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
        cardless
          ? "tp-msg-bubble-body flex w-full min-w-0 max-w-full flex-col gap-3 bg-transparent p-0"
          : "tp-msg-bubble-body flex min-w-0 max-w-full flex-col gap-2 rounded-[16px] rounded-bl-[5px] px-3 py-2",
        !cardless && (effectiveHot ? "tp-bot-bubble-live motion-reduce:animate-none" : "tp-bot-bubble"),
      )}
    >
      {cardless ? (
        <>
          {fullThinkingText ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <button
                type="button"
                aria-expanded={thinkingOpen}
                aria-controls={thinkingId}
                onClick={() => setThinkingOpen((open) => !open)}
                className="tp-press inline-flex h-[24px] w-fit cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11.5px] font-medium tabular-nums text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)]"
              >
                {thinkingOpen ? (
                  <ChevronDown size={11.5} className="shrink-0" aria-hidden />
                ) : (
                  <ChevronRight size={11.5} className="shrink-0" aria-hidden />
                )}
                <span>思考过程{thinkingDurationLabel ? ` · ${thinkingDurationLabel}` : ""}</span>
              </button>
              {thinkingOpen ? (
                <div
                  id={thinkingId}
                  className="max-h-[420px] overflow-y-auto whitespace-pre-wrap break-words border-l-[1.5px] pl-3 py-0.5 text-[12.5px] leading-[1.6] text-[var(--ink-tertiary)]"
                  style={{ borderColor: "var(--edge-strong)" }}
                >
                  {fullThinkingText}
                </div>
              ) : null}
            </div>
          ) : null}

          {toolSegments.length > 0 ? (
            <div className="flex min-w-0 flex-col gap-0.5">
              {toolSegments.map((s, index) => {
                const key = s.id || `tool-${index}`;
                const toolName = s.toolName || s.text;
                const summaryText = s.toolName && s.text !== s.toolName ? s.text : "";
                const inputText = formatSegmentPayload(s.input);
                const outputText = formatSegmentPayload(s.result ?? s.output);
                const hasInspectable = Boolean(inputText || outputText || summaryText);
                const isOpen = Boolean(expandedTools[key]);
                const isRunning = s.status === "running";
                const isError = s.status === "error";
                const isCommand =
                  toolName === "command_execution" || /bash|shell|command|terminal|exec/i.test(toolName);
                const isFileTool = /read|write|edit|file|view|diff|patch/i.test(toolName);
                return (
                  <div key={key} className="flex min-w-0 flex-col">
                    <button
                      type="button"
                      disabled={!hasInspectable}
                      aria-expanded={hasInspectable ? isOpen : undefined}
                      onClick={() =>
                        hasInspectable &&
                        setExpandedTools((prev) => ({ ...prev, [key]: !prev[key] }))
                      }
                      className={cn(
                        "inline-flex min-h-[26px] w-full min-w-0 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-1.5 py-0.5 text-left text-[11.5px] transition-colors",
                        hasInspectable && "cursor-pointer hover:bg-[var(--bg-hover)]",
                      )}
                    >
                      {isRunning ? (
                        <Loader2 size={11} className="shrink-0 animate-spin text-[var(--ink-tertiary)] motion-reduce:animate-none" aria-hidden />
                      ) : isError ? (
                        <AlertCircle size={11} className="shrink-0 text-[var(--status-danger)]" aria-hidden />
                      ) : (
                        <Check size={11} className="shrink-0 text-[var(--status-online)]" aria-hidden />
                      )}
                      {isCommand ? (
                        <Terminal size={11} className="shrink-0 text-[var(--ink-muted)]" aria-hidden />
                      ) : isFileTool ? (
                        <FileCode2 size={11} className="shrink-0 text-[var(--ink-muted)]" aria-hidden />
                      ) : (
                        <Wrench size={11} className="shrink-0 text-[var(--ink-muted)]" aria-hidden />
                      )}
                      <span className="shrink-0 font-[family-name:var(--font-mono)] text-[11.5px] font-medium text-[var(--ink-secondary)]">
                        {toolName}
                      </span>
                      {summaryText ? (
                        <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--ink-muted)]">
                          {summaryText}
                        </span>
                      ) : null}
                      {hasInspectable ? (
                        isOpen ? (
                          <ChevronDown size={11} className="ml-auto shrink-0 text-[var(--ink-muted)]" aria-hidden />
                        ) : (
                          <ChevronRight size={11} className="ml-auto shrink-0 text-[var(--ink-muted)]" aria-hidden />
                        )
                      ) : null}
                    </button>
                    {isOpen && hasInspectable ? (
                      <div
                        className="ml-4 mt-1 mb-1 flex flex-col gap-1.5 rounded-[8px] px-3 py-2 text-[11.5px]"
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
          ) : null}

          {hasText ? (
            <div className="min-w-0 text-[14.5px] leading-[1.68] text-[var(--ink-primary)]">
              <StreamingMarkdown text={displayText} isStreaming={false} {...markdown} />
            </div>
          ) : null}
        </>
      ) : (
        <>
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
