import {
  detectModelFamily,
  type AppBootstrapSnapshot,
  type Bot,
  type EngineAccountStatus,
  type Group,
  type MausState,
  type ModelFamily,
  type Project,
  type ThreadSummary,
} from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import { AtSign, Check, MonitorPlay, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import {
  buildDedupedFamilyModels,
  ModelFamilyIcon,
  resolveConnectedFamilies,
  SimpleModelMenu,
} from "./ComposerControls.tsx";
import type { QuickModelOption } from "./modelHelpers.ts";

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
  composerActive?: boolean;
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

const HOVER_FAMILY_TABS: ReadonlyArray<{ id: ModelFamily; label: string }> = [
  { id: "gpt", label: "OpenAI" },
  { id: "claude", label: "Claude" },
  { id: "gemini", label: "Gemini" },
];

const EFFORT_OPTIONS: ReadonlyArray<{
  value: NonNullable<Bot["effortLevel"]>;
  label: string;
}> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "最高" },
];

const HOVER_CARD_WIDTH = 272;
const HOVER_OPEN_DELAY_MS = 100;
const HOVER_CLOSE_DELAY_MS = 220;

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
  composerActive = false,
  onMentionBot,
  onStopTurn,
  onOpenOverview,
  onOpenBotScreen,
  onUpdateBot,
}: TopRoomPillProps) {
  const [hoverCard, setHoverCard] = useState<HoveredBotCardState | null>(null);
  const [hoverFamilyTab, setHoverFamilyTab] = useState<ModelFamily>("gpt");
  const [contextModelBot, setContextModelBot] = useState<{
    bot: Bot;
    anchor: { x: number; y: number };
  } | null>(null);
  const hoverOpenTimerRef = useRef<number | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);

  const clearHoverOpenTimer = () => {
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
  };

  const clearHoverCloseTimer = () => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  };

  const closeHoverCardImmediately = () => {
    clearHoverOpenTimer();
    clearHoverCloseTimer();
    setHoverCard(null);
  };

  const scheduleCloseHoverCard = () => {
    clearHoverOpenTimer();
    clearHoverCloseTimer();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null;
      setHoverCard(null);
    }, HOVER_CLOSE_DELAY_MS);
  };

  useEffect(() => {
    return () => {
      if (hoverOpenTimerRef.current !== null) {
        window.clearTimeout(hoverOpenTimerRef.current);
      }
      if (hoverCloseTimerRef.current !== null) {
        window.clearTimeout(hoverCloseTimerRef.current);
      }
    };
  }, []);

  // Reset transient hover/menu when switching rooms
  useEffect(() => {
    clearHoverOpenTimer();
    clearHoverCloseTimer();
    setHoverCard(null);
    setContextModelBot(null);
  }, [thread.id]);

  const scheduleOpenHoverCardFor = (bot: Bot, el: HTMLElement) => {
    clearHoverCloseTimer();
    clearHoverOpenTimer();

    const r = el.getBoundingClientRect();
    const pad = 10;
    const rawLeft = r.left + r.width / 2 - HOVER_CARD_WIDTH / 2;
    const clampedLeft =
      typeof window !== "undefined"
        ? Math.min(Math.max(pad, rawLeft), Math.max(pad, window.innerWidth - HOVER_CARD_WIDTH - pad))
        : rawLeft;
    const nextCard: HoveredBotCardState = {
      botId: bot.id,
      left: clampedLeft,
      top: r.bottom + 6,
    };

    // If already open for this exact bot, just keep it open without resetting user's selected tab
    if (hoverCard?.botId === bot.id) {
      setHoverCard(nextCard);
      return;
    }

    hoverOpenTimerRef.current = window.setTimeout(() => {
      hoverOpenTimerRef.current = null;
      setHoverFamilyTab(detectModelFamily(bot.model, bot.engine));
      setHoverCard(nextCard);
    }, HOVER_OPEN_DELAY_MS);
  };

  const handleBotAvatarClick = (e: ReactMouseEvent<HTMLButtonElement>, bot: Bot) => {
    e.preventDefault();
    e.stopPropagation();
    closeHoverCardImmediately();
    if (composerActive) {
      onMentionBot(bot.name);
      return;
    }
    onOpenBotScreen(bot);
  };

  const handleBotAvatarContextMenu = (e: ReactMouseEvent<HTMLElement>, bot: Bot) => {
    e.preventDefault();
    e.stopPropagation();
    closeHoverCardImmediately();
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
        onMouseEnter={(e) => scheduleOpenHoverCardFor(bot, e.currentTarget)}
        onMouseLeave={scheduleCloseHoverCard}
        onContextMenu={(e) => handleBotAvatarContextMenu(e, bot)}
      >
        <button
          type="button"
          onMouseDown={(e) => {
            if (composerActive) e.preventDefault();
          }}
          onClick={(e) => handleBotAvatarClick(e, bot)}
          aria-label={
            composerActive
              ? `${bot.name} (${phaseStatusLabel(phase)}) — 点击提及 @${bot.name}`
              : `${bot.name} (${phaseStatusLabel(phase)}) — 点击查看屏幕`
          }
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

          <BotAvatar bot={bot} size={28} state={mascotState} title={null} />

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
            className="tp-press absolute -top-0.5 -right-0.5 z-10 flex h-4 w-4 items-center justify-center rounded-full border-0 opacity-0 transition-opacity group-hover/bot:opacity-100 cursor-pointer"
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
  const hoveredBotFamily: ModelFamily | null = hoveredBot
    ? detectModelFamily(hoveredBot.model, hoveredBot.engine)
    : null;

  const connectedFamilies = useMemo(() => resolveConnectedFamilies(liveEngines), [liveEngines]);

  const visibleHoverFamilyTabs = useMemo(() => {
    if (!hoveredBot) return [];
    if (connectedFamilies.size === 0) return [...HOVER_FAMILY_TABS];
    return HOVER_FAMILY_TABS.filter(
      (tab) => connectedFamilies.has(tab.id) || tab.id === hoveredBotFamily,
    );
  }, [hoveredBot, connectedFamilies, hoveredBotFamily]);

  const effectiveHoverFamily: ModelFamily = visibleHoverFamilyTabs.some(
    (t) => t.id === hoverFamilyTab,
  )
    ? hoverFamilyTab
    : (hoveredBotFamily ?? visibleHoverFamilyTabs[0]?.id ?? "gpt");

  const hoverModelOptions = useMemo(() => {
    if (!hoveredBot) return [];
    const famConnected = connectedFamilies.has(effectiveHoverFamily);
    const deduped = buildDedupedFamilyModels(effectiveHoverFamily, modelOptions, liveEngines, {
      familyConnected: famConnected,
      preserveBot: hoveredBot,
    });
    const seen = new Set<string>();
    const list: QuickModelOption[] = [];
    for (const opt of deduped) {
      const isCurrent = opt.model.toLowerCase() === hoveredBot.model.toLowerCase();
      if (connectedFamilies.size > 0 && !opt.available && !isCurrent) continue;
      const key = `${opt.engine}:${opt.model.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(opt);
    }
    return list;
  }, [hoveredBot, effectiveHoverFamily, connectedFamilies, modelOptions, liveEngines]);

  const hoveredEffort: NonNullable<Bot["effortLevel"]> = hoveredBot?.effortLevel ?? "medium";

  return (
    <>
      <div className="app-no-drag pointer-events-auto relative flex min-h-[42px] min-w-0 shrink items-center gap-2.5 rounded-full border-[0.5px] border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 py-1 shadow-[var(--shadow-float)]">
        {group && memberBots.length > 0 ? (
          <>
            <div className="-my-1 flex min-w-0 shrink items-center gap-1.5 overflow-x-auto px-1.5 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
            style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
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

      {/* Portal 272px Swiss Hover Card with Segmented Model Family Switcher & Effort Control */}
      {hoverCard && hoveredBot && typeof document !== "undefined"
        ? createPortal(
            <div
              role="dialog"
              aria-label={`${hoveredBot.name} 快捷卡片`}
              onMouseEnter={() => {
                clearHoverOpenTimer();
                clearHoverCloseTimer();
              }}
              onMouseLeave={scheduleCloseHoverCard}
              className="flex w-[272px] flex-col gap-2 rounded-[14px] p-2.5 select-none"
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
              {/* Header: Name + Status + Quick @ / Screen Actions */}
              <div className="flex items-center justify-between gap-1.5 px-0.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                    {hoveredBot.name}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-[var(--ink-tertiary)]">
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
                    <span>{phaseStatusLabel(hoveredPhase)}</span>
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={`提及 @${hoveredBot.name}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      closeHoverCardImmediately();
                      onMentionBot(hoveredBot.name);
                    }}
                    className="tp-press inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                  >
                    <AtSign size={12} strokeWidth={1.9} />
                  </button>

                  <button
                    type="button"
                    aria-label={`查看 ${hoveredBot.name} 屏幕`}
                    onClick={() => {
                      closeHoverCardImmediately();
                      onOpenBotScreen(hoveredBot);
                    }}
                    className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[7px] border-0 px-1.5 text-[11px] font-medium transition-colors hover:opacity-90"
                    style={{
                      background: "var(--bg-subtle)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    <MonitorPlay size={11} strokeWidth={1.85} />
                    <span>屏幕</span>
                  </button>
                </div>
              </div>

              <div
                className="h-[0.5px] w-full shrink-0"
                style={{ background: "var(--edge-hairline)" }}
              />

              {/* Model Family Segmented Tabs */}
              {visibleHoverFamilyTabs.length > 1 ? (
                <div
                  role="tablist"
                  aria-label="模型品牌切换"
                  className="grid gap-0.5 rounded-[9px] p-0.5"
                  style={{
                    background: "var(--bg-subtle)",
                    gridTemplateColumns: `repeat(${visibleHoverFamilyTabs.length}, minmax(0, 1fr))`,
                  }}
                >
                  {visibleHoverFamilyTabs.map((tab) => {
                    const active = effectiveHoverFamily === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onMouseDown={(e) => {
                          if (composerActive) e.preventDefault();
                        }}
                        onClick={() => setHoverFamilyTab(tab.id)}
                        className={cn(
                          "tp-press flex h-[24px] cursor-pointer items-center justify-center gap-1 rounded-[7px] border-0 px-1.5 text-[11.5px] outline-none transition-all",
                          active
                            ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                            : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                        )}
                      >
                        <ModelFamilyIcon family={tab.id} size={11} />
                        <span className="truncate">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {/* Models List for Active Family */}
              {hoverModelOptions.length > 0 ? (
                <div className="flex max-h-[176px] flex-col gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {hoverModelOptions.map((opt) => {
                    const isCurrent =
                      opt.model.toLowerCase() === hoveredBot.model.toLowerCase();
                    return (
                      <button
                        key={`${opt.engine}:${opt.model}`}
                        type="button"
                        onMouseDown={(e) => {
                          if (composerActive) e.preventDefault();
                        }}
                        onClick={() => {
                          if (!isCurrent || opt.engine !== hoveredBot.engine) {
                            void onUpdateBot(hoveredBot.id, {
                              engine: opt.engine,
                              model: opt.model,
                            });
                          }
                        }}
                        className={cn(
                          "tp-press flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 px-2 py-1.5 text-left text-[12px] outline-none transition-colors focus:outline-none",
                          isCurrent
                            ? "font-medium text-[var(--ink-primary)]"
                            : "bg-transparent font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                        )}
                        style={
                          isCurrent
                            ? { background: "var(--bg-active)" }
                            : undefined
                        }
                      >
                        <ModelFamilyIcon family={opt.family} size={12} />
                        <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                        {isCurrent ? (
                          <Check
                            size={12}
                            strokeWidth={2.2}
                            className="shrink-0 text-[var(--ink-primary)]"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="px-2 py-2 text-center text-[11.5px] text-[var(--ink-muted)]">
                  暂无已连接模型
                </div>
              )}

              <div
                className="h-[0.5px] w-full shrink-0"
                style={{ background: "var(--edge-hairline)" }}
              />

              {/* Thinking Effort Segmented Control */}
              <div className="flex items-center justify-between gap-2 px-0.5">
                <span className="shrink-0 text-[11px] text-[var(--ink-tertiary)]">思考深度</span>
                <div
                  role="radiogroup"
                  aria-label="思考深度"
                  className="grid flex-1 grid-cols-4 gap-0.5 rounded-[8px] p-0.5"
                  style={{ background: "var(--bg-subtle)" }}
                >
                  {EFFORT_OPTIONS.map((opt) => {
                    const active = hoveredEffort === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onMouseDown={(e) => {
                          if (composerActive) e.preventDefault();
                        }}
                        onClick={() => {
                          if (hoveredEffort !== opt.value) {
                            void onUpdateBot(hoveredBot.id, { effortLevel: opt.value });
                          }
                        }}
                        className={cn(
                          "tp-press flex h-[22px] cursor-pointer items-center justify-center rounded-[6px] border-0 px-1 text-[11px] outline-none transition-all",
                          active
                            ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                            : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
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
