import { ChevronRight, Play } from "lucide-react";
import { memo, useId, useMemo, useState, type CSSProperties, type ReactElement } from "react";
import { botInk, cn } from "@3pace/ui";
import type { Bot, Message } from "@3pace/shared";
import { filterDeliverables } from "@3pace/kernel/deliverables";
import { StreamingMarkdown, type StreamingMarkdownProps } from "./StreamingMarkdown.tsx";
import { PureWorkflowStrip, type WorkflowStripRun, type WorkflowStripStep } from "./PureWorkflowStrip.tsx";
import { PureDeliveryBar, type PureDeliveryActionResult, type PureDeliveryItem } from "./PureDeliveryBar.tsx";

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
  readonly message: Pick<Message, "id" | "threadId" | "text">;
  readonly bot: Pick<Bot, "id" | "name" | "avatarColor" | "avatarShape">;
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
    delivery,
    markdown,
  } = props;

  const [foldOpen, setFoldOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [seenGate, setSeenGate] = useState(needsStartApproval);
  if (seenGate !== needsStartApproval) {
    setSeenGate(needsStartApproval);
    setStarting(false);
  }
  const foldId = useId();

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

  const hasText = message.text.trim().length > 0;
  const start = canShowStart(props);
  const proposed = workflow?.run.status === "proposed";
  const stripApprove = proposed ? (start ? startApprove : undefined) : workflow?.onApprove;
  const showStartButton = start && !proposed;
  const hasDelivery = delivery !== undefined && visibleCount > 0;
  const hasCard = workflow !== null || hasDelivery || showStartButton;
  const showThinking = hot && !hasText && segments.length === 0 && !hasCard;

  if (!hot && !hasText && segments.length === 0 && !hasCard) {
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

  return (
    <article
      data-message-id={message.id}
      data-bot-id={bot.id}
      data-hot={hot ? "1" : "0"}
      aria-busy={hot}
      style={shellStyle}
      className={cn(
        "tp-msg-bubble-body flex min-w-0 max-w-full flex-col gap-2 rounded-[16px] rounded-bl-[5px] px-3 py-2",
        hot ? "tp-bot-bubble-live motion-reduce:animate-none" : "tp-bot-bubble",
      )}
    >
      {hasText ? (
        <StreamingMarkdown text={message.text} isStreaming={hot} {...markdown} />
      ) : showThinking ? (
        <span role="status" className="text-[13px] text-[var(--ink-tertiary)]">
          思考中…
        </span>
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
            {foldLabel(segments.length, hot)}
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

      {workflow !== null && (
        <PureWorkflowStrip
          run={workflow.run}
          steps={workflow.steps}
          hot={hot}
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

      {hasDelivery && delivery && (
        <PureDeliveryBar
          items={deliverables}
          onPreview={delivery.onPreview}
          onCopyFile={delivery.onCopyFile}
          onDownload={delivery.onDownload}
        />
      )}
    </article>
  );
}

export const PureBotBubble = memo(PureBotBubbleInner) as typeof PureBotBubbleInner;
