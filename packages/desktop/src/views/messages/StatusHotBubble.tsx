import { Square } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { botInk, cn } from "@3pace/ui";
import type { Bot } from "@3pace/shared";
import {
  deriveFrontDeskStatus,
  formatElapsedTimer,
  type FrontDeskRunLike,
} from "./frontDeskStatus.ts";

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
  readonly onStop?: () => void | Promise<void>;
  readonly onInspect?: () => void;
  readonly frameless?: boolean;
  readonly className?: string;
}

const STOP_BTN_STYLE: CSSProperties = {
  background: "transparent",
  color: "var(--ink-tertiary)",
  border: "0.5px solid var(--edge-hairline)",
};

export const StatusHotBubble = memo(function StatusHotBubble({
  bot,
  run,
  messageId,
  onStop,
  onInspect,
  frameless = false,
  className,
}: StatusHotBubbleProps): ReactElement {
  const status = deriveFrontDeskStatus(bot, run);
  const mountAtRef = useRef<number>(Date.now());
  const effectiveStartAt = status.startedAt ?? mountAtRef.current;

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [stopping, setStopping] = useState(false);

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
});
