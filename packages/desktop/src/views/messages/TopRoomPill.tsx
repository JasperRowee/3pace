import {
  detectModelFamily,
  type AppBootstrapSnapshot,
  type Bot,
  type EngineAccountStatus,
  type Group,
  type MausState,
  type Project,
  type ThreadSummary,
} from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import { AtSign, MonitorPlay, Square } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import { ModelFamilyIcon, SimpleModelMenu } from "./ComposerControls.tsx";
import { formatModelLabel, type QuickModelOption } from "./modelHelpers.ts";

export type BotTurnLifecyclePhase = "idle" | "queued" | "starting" | "thinking";

export function deriveBotTurnPhase(bot: Bot, hasQueuedMessage: boolean): BotTurnLifecyclePhase {
  if (bot.turnPhase === "starting") return "starting";
  if (bot.turnPhase === "thinking") return "thinking";
  if (bot.turnPhase === "queued") return "queued";
  if (bot.busy) return "thinking";
  if (hasQueuedMessage) return "queued";
  return "idle";
}

function phaseStatusLabel(phase: BotTurnLifecyclePhase): string {
  switch (phase) {
    case "queued":
      return "排队中";
    case "starting":
      return "准备中";
    case "thinking":
      return "思考中";
    default:
      return "待命";
  }
}

function mascotStateForPhase(bot: Bot, phase: BotTurnLifecyclePhase): MausState | undefined {
  if (phase === "starting") return "listening";
  if (phase === "thinking") return "thinking";
  if (phase === "queued") return "idle";
  return bot.mascotExpression ?? undefined;
}

export interface TopRoomPillProps {
  thread: ThreadSummary;
  snapshot: AppBootstrapSnapshot;
  group: Group | undefined;
  dmBot: Bot | undefined;
  project: Project | undefined;
  memberBots: Bot[];
  recipientBotIds: ReadonlySet<string>;
  queuedBotIds: ReadonlySet<string>;
  modelOptions: QuickModelOption[];
  liveEngines: EngineAccountStatus[];
  stopping: boolean;
  onMentionBot: (botName: string) => void;
  onStopTurn: () => void;
  onOpenOverview: () => void;
  onOpenBotScreen: (bot: Bot) => void;
  onUpdateBot: (botId: string, patch: Partial<Bot>) => Promise<void>;
}

interface HoveredBotCardState {
  botId: string;
  left: number;
  top: number;
}

export function TopRoomPill({
  thread,
  snapshot,
  group,
  dmBot,
  project,
  memberBots,
  recipientBotIds,
  queuedBotIds,
  modelOptions,
  liveEngines,
  stopping,
  onMentionBot,
  onStopTurn,
  onOpenOverview,
  onOpenBotScreen,
  onUpdateBot,
}: TopRoomPillProps) {
  const [hoverCard, setHoverCard] = useState<HoveredBotCardState | null>(null);
  const [contextModelBot, setContextModelBot] = useState<{
    bot: Bot;
    anchor: { x: number; y: number };
  } | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);

  const clearHoverCloseTimer = () => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  };

  const scheduleCloseHoverCard = () => {
    clearHoverCloseTimer();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setHoverCard(null);
    }, 130);
  };

  useEffect(() => {
    return () => {
      if (hoverCloseTimerRef.current !== null) {
        window.clearTimeout(hoverCloseTimerRef.current);
      }
    };
  }, []);

  // Reset transient hover/menu when switching rooms
  useEffect(() => {
    setHoverCard(null);
    setContextModelBot(null);
  }, [thread.id]);

  const openHoverCardFor = (bot: Bot, el: HTMLElement) => {
    clearHoverCloseTimer();
    const r = el.getBoundingClientRect();
    const cardW = 220;
    const pad = 10;
    const rawLeft = r.left + r.width / 2 - cardW / 2;
    const clampedLeft =
      typeof window !== "undefined"
        ? Math.min(Math.max(pad, rawLeft), Math.max(pad, window.innerWidth - cardW - pad))
        : rawLeft;
    setHoverCard({
      botId: bot.id,
      left: clampedLeft,
      top: r.bottom + 8,
    });
  };

  const handleBotAvatarClick = (e: ReactMouseEvent<HTMLButtonElement>, bot: Bot) => {
    e.preventDefault();
    e.stopPropagation();
    setHoverCard(null);
    onOpenBotScreen(bot);
  };

  const handleBotAvatarContextMenu = (e: ReactMouseEvent<HTMLElement>, bot: Bot) => {
    e.preventDefault();
    e.stopPropagation();
    setHoverCard(null);
    setContextModelBot({
      bot,
      anchor: { x: e.clientX, y: e.clientY },
    });
  };

  const renderBotAvatarUnit = (bot: Bot, isGroupStrip: boolean) => {
    const phase = deriveBotTurnPhase(bot, queuedBotIds.has(bot.id));
    const isRecipient = isGroupStrip && recipientBotIds.has(bot.id);
    const family = detectModelFamily(bot.model, bot.engine);
    const mascotState = mascotStateForPhase(bot, phase);

    return (
      <div
        key={bot.id}
        className="group/bot relative inline-flex shrink-0 items-center justify-center py-0.5"
        onMouseEnter={(e) => openHoverCardFor(bot, e.currentTarget)}
        onMouseLeave={scheduleCloseHoverCard}
        onContextMenu={(e) => handleBotAvatarContextMenu(e, bot)}
      >
        <button
          type="button"
          onClick={(e) => handleBotAvatarClick(e, bot)}
          aria-label={`${bot.name} (${phaseStatusLabel(phase)}) — 点击查看屏幕`}
          className={cn(
            "tp-press relative flex h-[30px] w-[30px] items-center justify-center rounded-full border-0 bg-transparent p-0 cursor-pointer transition-transform hover:scale-105",
            phase === "queued" && "ring-1 ring-[var(--ink-muted)]",
            phase === "thinking" && "ring-[1.5px] ring-[var(--ink-primary)] animate-pulse",
            phase === "idle" && isRecipient && "ring-1 ring-black/15 dark:ring-white/20",
          )}
        >
          {/* Dashed ring overlay for queued phase */}
          {phase === "queued" ? (
            <svg
              viewBox="0 0 34 34"
              className="pointer-events-none absolute -inset-[2px] h-[34px] w-[34px]"
              aria-hidden="true"
            >
              <circle
                cx="17"
                cy="17"
                r="15.5"
                fill="none"
                stroke="var(--ink-muted)"
                strokeWidth="1.15"
                strokeDasharray="2.5 2.5"
              />
            </svg>
          ) : null}

          {/* Animated spinning hairline ring for starting phase */}
          {phase === "starting" ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -inset-[2px] rounded-full border-[1.5px] border-transparent border-t-[var(--ink-primary)] border-r-[var(--ink-tertiary)] animate-spin"
            />
          ) : null}

          <BotAvatar bot={bot} size={28} state={mascotState} />

          {/* Model Family Corner Badge */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -right-0.5 -bottom-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--bg-elevated)] shadow-xs"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            <ModelFamilyIcon family={family} size={9.5} />
          </span>

          {/* Subtle bottom recipient dot in group chat */}
          {isRecipient ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-1 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-[var(--ink-primary)]"
            />
          ) : null}
        </button>

        {/* Thinking Stop Micro-Button at -top-1 -right-1 */}
        {phase === "thinking" ? (
          <button
            type="button"
            aria-label={`停止 ${bot.name}`}
            title={`停止 ${bot.name} 当前回合`}
            disabled={stopping}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onStopTurn();
            }}
            className="tp-press absolute -top-1 -right-1 z-10 flex h-4 w-4 items-center justify-center rounded-full border-0 opacity-0 transition-opacity group-hover/bot:opacity-100 cursor-pointer"
            style={{
              background: "var(--ink-primary)",
              color: "var(--bg-canvas)",
              boxShadow: "var(--shadow-xs)",
            }}
          >
            <Square size={7.5} fill="currentColor" />
          </button>
        ) : null}
      </div>
    );
  };

  const hoveredBot = hoverCard
    ? snapshot.bots.find((b) => b.id === hoverCard.botId)
    : undefined;
  const hoveredPhase = hoveredBot
    ? deriveBotTurnPhase(hoveredBot, queuedBotIds.has(hoveredBot.id))
    : "idle";
  const hoveredModelLabel = hoveredBot
    ? (modelOptions.find((o) => o.model.toLowerCase() === hoveredBot.model.toLowerCase())?.label ??
      formatModelLabel(hoveredBot.model))
    : "";

  return (
    <>
      <div className="app-no-drag pointer-events-auto relative flex min-h-[42px] min-w-0 shrink items-center gap-2.5 overflow-hidden rounded-full border-[0.5px] border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 py-1 shadow-[var(--shadow-float)]">
        {group && memberBots.length > 0 ? (
          <>
            <div className="flex min-w-0 shrink items-center gap-1.5 overflow-x-auto px-0.5 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {memberBots.map((bot) => renderBotAvatarUnit(bot, true))}
            </div>
            <span className="h-4 w-px shrink-0 bg-[var(--edge-hairline)]" aria-hidden="true" />
          </>
        ) : dmBot ? (
          <>
            {renderBotAvatarUnit(dmBot, false)}
            <span className="h-4 w-px shrink-0 bg-[var(--edge-hairline)]" aria-hidden="true" />
          </>
        ) : null}

        <button
          type="button"
          onClick={onOpenOverview}
          title="查看概览、成员与设置"
          className="tp-press flex min-w-0 shrink-0 items-center gap-2 border-0 bg-transparent p-0 cursor-pointer transition-opacity hover:opacity-80"
        >
          {!dmBot || group ? <ThreadFace thread={thread} snapshot={snapshot} size={26} /> : null}
          <span
            className="max-w-[160px] truncate"
            style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}
          >
            {thread.title}
          </span>
          {project && project.name !== thread.title ? (
            <span
              className="hidden max-w-[100px] shrink-0 truncate lg:inline"
              style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
            >
              · {project.name}
            </span>
          ) : null}
        </button>
      </div>

      {/* Portal 220px Hover Card */}
      {hoverCard && hoveredBot && typeof document !== "undefined"
        ? createPortal(
            <div
              role="tooltip"
              onMouseEnter={clearHoverCloseTimer}
              onMouseLeave={scheduleCloseHoverCard}
              className="flex w-[220px] flex-col gap-1.5 rounded-[13px] p-2.5"
              style={{
                position: "fixed",
                left: hoverCard.left,
                top: hoverCard.top,
                zIndex: 9550,
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                  {hoveredBot.name}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--ink-secondary)]">
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      background:
                        hoveredPhase === "thinking" || hoveredPhase === "starting"
                          ? "var(--status-online)"
                          : hoveredPhase === "queued"
                            ? "var(--status-warning)"
                            : "var(--ink-muted)",
                    }}
                  />
                  {phaseStatusLabel(hoveredPhase)}
                </span>
              </div>

              <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-tertiary)]">
                <ModelFamilyIcon
                  family={detectModelFamily(hoveredBot.model, hoveredBot.engine)}
                  size={11.5}
                />
                <span className="truncate">{hoveredModelLabel}</span>
              </div>

              <div className={cn("mt-1 grid gap-1.5", group ? "grid-cols-2" : "grid-cols-1")}>
                <button
                  type="button"
                  onClick={() => {
                    setHoverCard(null);
                    onOpenBotScreen(hoveredBot);
                  }}
                  className="tp-press flex items-center justify-center gap-1 rounded-[8px] border-0 px-2 py-1 text-[11.5px] font-medium cursor-pointer transition-colors hover:opacity-90"
                  style={{
                    background: "var(--bg-subtle)",
                    color: "var(--ink-primary)",
                  }}
                >
                  <MonitorPlay size={11.5} />
                  <span>查看屏幕</span>
                </button>

                {group ? (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setHoverCard(null);
                      onMentionBot(hoveredBot.name);
                    }}
                    className="tp-press flex items-center justify-center gap-1 rounded-[8px] border-0 px-2 py-1 text-[11.5px] font-medium cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: "transparent",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <AtSign size={11} />
                    <span>@提及 Ta</span>
                  </button>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* Right-Click Quick Model Switcher for Specific Bot */}
      <SimpleModelMenu
        open={Boolean(contextModelBot)}
        anchor={contextModelBot?.anchor ?? null}
        preferAbove={false}
        bot={contextModelBot?.bot ? (snapshot.bots.find((b) => b.id === contextModelBot.bot.id) ?? contextModelBot.bot) : undefined}
        modelOptions={modelOptions}
        liveEngines={liveEngines}
        onUpdateBot={onUpdateBot}
        onClose={() => setContextModelBot(null)}
      />
    </>
  );
}
