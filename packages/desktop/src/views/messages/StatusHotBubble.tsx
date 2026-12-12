import { AlertCircle, Check, ChevronDown, ChevronRight, Loader2, Square, Terminal, Wrench } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { botInk, cn } from "@3pace/ui";
import type { Bot } from "@3pace/shared";
import {
  deriveFrontDeskStatus,
  formatElapsedTimer,
  type FrontDeskRunLike,
} from "./frontDeskStatus.ts";

export interface StatusHotToolCall {
  readonly id?: string;
  readonly name: string;
  readonly summary?: string;
  readonly status?: "running" | "done" | "error";
  readonly input?: unknown;
  readonly result?: unknown;
  readonly output?: unknown;
}

export interface StatusHotBubbleProps {
  readonly bot:
    | (Pick<Bot, "id" | "name" | "avatarColor" | "avatarShape"> & {
        readonly turnPhase?: Bot["turnPhase"];
        readonly busy?: boolean;
      })
    | null
    | undefined;
  readonly run?: FrontDeskRunLike | null;
  readonly messageId?: string;
  readonly thinkingText?: string | null;
  readonly toolCalls?: readonly StatusHotToolCall[];
  readonly onStop?: () => void | Promise<void>;
  readonly onInspect?: () => void;
  readonly frameless?: boolean;
  /** Native raw session ONLY: cardless full-width layout with collapsible thinking & tool feed. */
  readonly cardless?: boolean;
  readonly className?: string;
}

const STOP_BTN_STYLE: CSSProperties = {
  background: "transparent",
  color: "var(--ink-tertiary)",
  border: "0.5px solid var(--edge-hairline)",
};

function formatPayloadText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export const StatusHotBubble = memo(function StatusHotBubble({
  bot,
  run,
  messageId,
  thinkingText,
  toolCalls,
  onStop,
  onInspect,
  frameless = false,
  cardless = false,
  className,
}: StatusHotBubbleProps): ReactElement {
  const status = deriveFrontDeskStatus(bot, run);
  const mountAtRef = useRef<number>(Date.now());
  const effectiveStartAt = status.startedAt ?? mountAtRef.current;

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [stopping, setStopping] = useState(false);
  const [thinkingExpanded, setThinkingExpanded] = useState(true);
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [effectiveStartAt]);

  const accent = useMemo(
    () =>
      bot
        ? botInk({
            id: bot.id,
            name: bot.name,
            avatarColor: bot.avatarColor,
            avatarShape: bot.avatarShape,
          })
        : "var(--ink-muted)",
    [bot?.id, bot?.name, bot?.avatarColor, bot?.avatarShape],
  );

  const shellStyle = useMemo(
    () => ({ "--tp-bot-accent": accent }) as CSSProperties,
    [accent],
  );

  const elapsed = formatElapsedTimer(effectiveStartAt, nowMs);
  const cleanThinking = typeof thinkingText === "string" ? thinkingText.trim() : "";
  const activeTools = Array.isArray(toolCalls) ? toolCalls : [];

  const handleStop = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (stopping || typeof onStop !== "function") return;
    setStopping(true);
    try {
      Promise.resolve(onStop()).catch(() => setStopping(false));
    } catch {
      setStopping(false);
    }
  };

  const toggleTool = (e: React.MouseEvent, key: string) => {
    e.stopPropagation();
    setExpandedToolIds((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  if (!cardless) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-hot="1"
        data-status-hot-bubble="1"
        data-turn-phase={status.phase}
        data-message-id={messageId}
        data-bot-id={bot?.id}
        style={shellStyle}
        onClick={onInspect}
        className={cn(
          frameless
            ? "inline-flex w-fit max-w-full items-center gap-2 motion-reduce:animate-none"
            : "tp-bot-bubble-live tp-msg-bubble-body inline-flex w-fit max-w-full items-center gap-2 rounded-[16px] rounded-bl-[5px] px-3 py-2 motion-reduce:animate-none",
          onInspect && "cursor-pointer",
          className,
        )}
      >
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full motion-reduce:animate-none"
          style={{
            background: "var(--tp-bot-accent, var(--ink-muted))",
            animation: "tp-bot-halo-breathe 2.4s var(--ease-out) infinite",
          }}
        />
        <span className="truncate text-[13px] font-medium leading-tight text-[var(--ink-primary)]">
          {status.label}
        </span>
        {elapsed ? (
          <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-tertiary)]">
            · {elapsed}
          </span>
        ) : null}
        {onStop ? (
          <button
            type="button"
            disabled={stopping}
            onClick={handleStop}
            aria-label="停止当前任务"
            style={STOP_BTN_STYLE}
            className="tp-press ml-1 inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-medium leading-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Square size={8.5} className="fill-current" aria-hidden="true" />
            <span>{stopping ? "停止中" : "停止"}</span>
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-hot="1"
      data-status-hot-bubble="1"
      data-turn-phase={status.phase}
      data-message-id={messageId}
      data-bot-id={bot?.id}
      style={shellStyle}
      onClick={onInspect}
      className={cn(
        "flex w-full min-w-0 max-w-full flex-col gap-2 bg-transparent p-0 motion-reduce:animate-none",
        !frameless && "py-0.5",
        onInspect && "cursor-pointer",
        className,
      )}
    >
      <div className="inline-flex w-fit max-w-full items-center gap-2">
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full motion-reduce:animate-none"
          style={{
            background: "var(--tp-bot-accent, var(--ink-muted))",
            animation: "tp-bot-halo-breathe 2.4s var(--ease-out) infinite",
          }}
        />
        <span className="truncate text-[13px] font-medium leading-tight text-[var(--ink-primary)]">
          {status.label}
        </span>
        {elapsed ? (
          <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-tertiary)]">
            · {elapsed}
          </span>
        ) : null}
        {onStop ? (
          <button
            type="button"
            disabled={stopping}
            onClick={handleStop}
            aria-label="停止当前任务"
            style={STOP_BTN_STYLE}
            className="tp-press ml-1 inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-medium leading-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Square size={8.5} className="fill-current" aria-hidden="true" />
            <span>{stopping ? "停止中" : "停止"}</span>
          </button>
        ) : null}
      </div>

      {cleanThinking ? (
        <div
          className="flex min-w-0 flex-col gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-expanded={thinkingExpanded}
            onClick={() => setThinkingExpanded((v) => !v)}
            className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1 py-0.5 text-[12px] tabular-nums text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-secondary)]"
          >
            {thinkingExpanded ? (
              <ChevronDown size={12} className="shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight size={12} className="shrink-0" aria-hidden="true" />
            )}
            <span>思考过程{elapsed ? ` · ${elapsed}` : ""}</span>
          </button>
          {thinkingExpanded ? (
            <div
              className="max-h-[360px] overflow-y-auto whitespace-pre-wrap break-words border-l-2 pl-3 text-[12.5px] leading-relaxed text-[var(--ink-tertiary)]"
              style={{ borderColor: "var(--edge-strong)" }}
            >
              {cleanThinking}
            </div>
          ) : null}
        </div>
      ) : null}

      {activeTools.length > 0 ? (
        <div
          className="flex min-w-0 flex-col gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          {activeTools.map((tool, idx) => {
            const key = tool.id || `${tool.name}-${idx}`;
            const isRunning = tool.status === "running";
            const isError = tool.status === "error";
            const inputText = formatPayloadText(tool.input);
            const outputText = formatPayloadText(tool.result ?? tool.output);
            const summaryText = tool.summary?.trim() || "";
            const hasDetails = Boolean(inputText || outputText || (summaryText && summaryText !== tool.name));
            const isOpen = Boolean(expandedToolIds[key]);
            const isCommand =
              tool.name === "command_execution" ||
              /bash|shell|command|terminal|exec/i.test(tool.name);
            return (
              <div key={key} className="flex min-w-0 flex-col">
                <button
                  type="button"
                  disabled={!hasDetails}
                  aria-expanded={hasDetails ? isOpen : undefined}
                  onClick={(e) => hasDetails && toggleTool(e, key)}
                  className={cn(
                    "inline-flex w-full min-w-0 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-1.5 py-1 text-left text-[12px] transition-colors",
                    hasDetails && "cursor-pointer hover:bg-[var(--bg-hover)]",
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
                  ) : (
                    <Wrench size={11} className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  )}
                  <span className="shrink-0 font-[family-name:var(--font-mono)] text-[11.5px] font-medium text-[var(--ink-primary)]">
                    {tool.name}
                  </span>
                  {summaryText && summaryText !== tool.name ? (
                    <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--ink-tertiary)]">
                      {summaryText}
                    </span>
                  ) : null}
                  {hasDetails ? (
                    isOpen ? (
                      <ChevronDown size={11.5} className="ml-auto shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                    ) : (
                      <ChevronRight size={11.5} className="ml-auto shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                    )
                  ) : null}
                </button>
                {isOpen && hasDetails ? (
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
      ) : null}
    </div>
  );
});
