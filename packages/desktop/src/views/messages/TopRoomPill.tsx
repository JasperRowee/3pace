import {
  detectModelFamily,
  type AiEngineId,
  type AppBootstrapSnapshot,
  type Bot,
  type EngineAccountStatus,
  type Group,
  type MausState,
  type Project,
  type ThreadSummary,
} from "@3pace/shared";
import { BotAvatar, PersonAvatar, cn } from "@3pace/ui";
import { AtSign, Check, Monitor, MonitorPlay, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import {
  RemoteScreenControlModal,
  type RemoteScreenControlTarget,
} from "../RemoteScreenControlModal.tsx";
import { BrandLogo } from "../studio/BrandLogo.tsx";
import { SimpleModelMenu } from "./ComposerControls.tsx";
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
  composerActive?: boolean;
  onMentionBot: (botName: string) => void;
  onStopTurn: (botId?: string) => void;
  onOpenOverview: () => void;
  onOpenBotScreen: (bot: Bot) => void;
  onUpdateBot: (botId: string, patch: Partial<Bot>) => Promise<void>;
  onJumpToActiveTask?: () => void;
}

interface HoveredBotCardState {
  botId: string;
  left: number;
  top: number;
}

type QuickPlatformId =
  | "openai"
  | "claude"
  | "gemini"
  | "grok"
  | "deepseek"
  | "kimi"
  | "qwen"
  | "glm";

const ALL_PLATFORM_TABS: ReadonlyArray<{ id: QuickPlatformId; label: string; slug: string }> = [
  { id: "openai", label: "ChatGPT", slug: "chatgpt" },
  { id: "claude", label: "Claude", slug: "claude" },
  { id: "gemini", label: "Gemini", slug: "gemini" },
  { id: "grok", label: "Grok", slug: "grok" },
  { id: "deepseek", label: "DeepSeek", slug: "deepseek" },
  { id: "kimi", label: "Kimi", slug: "kimi" },
  { id: "qwen", label: "Qwen", slug: "qwen" },
  { id: "glm", label: "GLM", slug: "glm" },
];

function resolveQuickPlatformId(
  model?: string | null,
  engine?: AiEngineId | string | null,
): QuickPlatformId {
  const m = (model ?? "").trim().toLowerCase();
  const e = (engine ?? "").trim().toLowerCase();
  if (e === "grok" || /(grok|\bxai\b)/.test(m)) return "grok";
  if (e === "deepseek" || m.includes("deepseek")) return "deepseek";
  if (e === "kimi" || /(kimi|moonshot)/.test(m)) return "kimi";
  if (e === "qwen" || /(qwen|qwq|tongyi)/.test(m)) return "qwen";
  if (e === "glm" || /(\bglm\b|glm[-_\s.]?\d|chatglm|zhipu)/.test(m)) return "glm";
  if (e === "claude" || /(claude|opus|sonnet|haiku|fable)/.test(m)) return "claude";
  if (
    e === "gemini" ||
    e === "antigravity" ||
    e === "antigravity-acp" ||
    /(gemini|gemma|antigravity)/.test(m)
  ) {
    return "gemini";
  }
  return "openai";
}

const EFFORT_OPTIONS: ReadonlyArray<{
  value: NonNullable<Bot["effortLevel"]>;
  label: string;
}> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "最高" },
];

const HOVER_CARD_WIDTH = 348;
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
  onJumpToActiveTask,
}: TopRoomPillProps) {
  const [hoverCard, setHoverCard] = useState<HoveredBotCardState | null>(null);
  const [hoverPlatformTab, setHoverPlatformTab] = useState<QuickPlatformId>("openai");
  const [contextModelBot, setContextModelBot] = useState<{
    bot: Bot;
    anchor: { x: number; y: number };
  } | null>(null);
  const [rcTarget, setRcTarget] = useState<RemoteScreenControlTarget | null>(null);
  const hoverOpenTimerRef = useRef<number | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const hoverCardRef = useRef<HTMLDivElement | null>(null);
  const pillContainerRef = useRef<HTMLDivElement | null>(null);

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

  // Dismiss hoverCard cleanly on outside click or Escape (e.g. when opened by clicking DM bot name)
  useEffect(() => {
    if (!hoverCard) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (hoverCardRef.current?.contains(target) || pillContainerRef.current?.contains(target)) {
        return;
      }
      closeHoverCardImmediately();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeHoverCardImmediately();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoverCard]);

  // Reset transient hover/menu when switching rooms
  useEffect(() => {
    clearHoverOpenTimer();
    clearHoverCloseTimer();
    setHoverCard(null);
    setContextModelBot(null);
    setRcTarget(null);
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
      setHoverPlatformTab(resolveQuickPlatformId(bot.model, bot.engine));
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

  const threadLiveStatus = useMemo(() => {
    const threadMsgs = snapshot.messagesByThread[thread.id] ?? [];
    const threadNeeds = snapshot.needsYou.filter((n) => n.threadId === thread.id);
    const threadTasks = snapshot.taskLines.filter((t) => t.threadId === thread.id);

    const awaitingApprovalBotIds = new Set<string>();
    const runningTaskBotIds = new Set<string>();

    let approvalCount = 0;
    let blindPickCount = 0;
    let activeCardBotName = "";
    let activeSubtaskCount = 0;
    let activeStageText = "";

    for (const n of threadNeeds) {
      if (n.kind === "approval") {
        approvalCount += 1;
        if (n.botId) awaitingApprovalBotIds.add(n.botId);
      } else if (n.kind === "blind_pick") {
        blindPickCount += 1;
        if (n.botId) awaitingApprovalBotIds.add(n.botId);
      }
    }

    for (const m of threadMsgs) {
      const card = m.liveTaskCard;
      if (!card) continue;
      if (card.phase === "awaiting_approval") {
        if (card.leadBotId) awaitingApprovalBotIds.add(card.leadBotId);
        if (approvalCount === 0) approvalCount = 1;
      } else if (card.phase === "dispatching" || card.phase === "running" || card.phase === "summarizing") {
        if (card.leadBotId) runningTaskBotIds.add(card.leadBotId);
        const lead = snapshot.bots.find((b) => b.id === card.leadBotId);
        activeCardBotName = lead?.name ?? activeCardBotName;
        const workerCount =
          card.mode === "self_claim"
            ? (card.claimPool?.tasks.length ?? 0)
            : card.mode === "solo"
              ? (card.steps?.length ?? 0)
              : (card.workers?.length ?? 0);
        if (workerCount > activeSubtaskCount) activeSubtaskCount = workerCount;
        activeStageText = card.phase === "summarizing" ? "汇总中" : "执行中";
      }
    }

    for (const tl of threadTasks) {
      if (tl.status === "running") {
        if (tl.leadBotId) runningTaskBotIds.add(tl.leadBotId);
        if (!activeCardBotName) {
          const lead = snapshot.bots.find((b) => b.id === tl.leadBotId);
          activeCardBotName = lead?.name ?? "";
        }
        const subCount = tl.subagents.length || tl.steps.length;
        if (subCount > activeSubtaskCount) activeSubtaskCount = subCount;
        if (!activeStageText) activeStageText = "执行中";
      } else if (tl.status === "waiting_user") {
        if (tl.leadBotId) awaitingApprovalBotIds.add(tl.leadBotId);
      }
    }

    let badge: { tone: "amber" | "active"; label: string } | null = null;
    if (approvalCount > 0) {
      badge = { tone: "amber", label: `待你审批 · ${approvalCount} 项` };
    } else if (blindPickCount > 0) {
      badge = { tone: "amber", label: "待选盲选方案" };
    } else if (runningTaskBotIds.size > 0) {
      const prefix = activeCardBotName ? `${activeCardBotName} ` : "";
      const suffix = activeSubtaskCount > 0 ? ` · ${activeSubtaskCount} 个子任务` : "";
      badge = { tone: "active", label: `${prefix}${activeStageText || "执行中"}${suffix}` };
    } else {
      const activeBots = (group ? memberBots : dmBot ? [dmBot] : []).filter(
        (b) => b.busy || b.turnPhase === "thinking" || b.turnPhase === "starting",
      );
      if (activeBots.length > 0) {
        const names = activeBots.slice(0, 2).map((b) => b.name).join("、");
        badge = {
          tone: "active",
          label: activeBots.length > 2 ? `${names} 等执行中` : `${names} 思考中`,
        };
      }
    }

    return { awaitingApprovalBotIds, runningTaskBotIds, badge };
  }, [snapshot.messagesByThread, snapshot.needsYou, snapshot.taskLines, snapshot.bots, thread.id, group, memberBots, dmBot]);

  const hasConnectedEngine = useMemo(() => {
    if (liveEngines.length > 0) {
      return liveEngines.some(
        (eng) =>
          eng.available ||
          eng.apiKeyConfigured ||
          Boolean(eng.accounts?.some((a) => a.authenticated || a.apiKeyConfigured)),
      );
    }
    return modelOptions.some((opt) => opt.available);
  }, [liveEngines, modelOptions]);

  const openAiSettings = () => {
    closeHoverCardImmediately();
    window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }));
  };

  const renderBotAvatarUnit = (bot: Bot, isGroupStrip: boolean) => {
    const phase = deriveBotTurnPhase(bot, queuedBotIds.has(bot.id));
    const isRecipient = isGroupStrip && recipientBotIds.has(bot.id);
    const isAwaitingUser = threadLiveStatus.awaitingApprovalBotIds.has(bot.id);
    const isRunningTask =
      threadLiveStatus.runningTaskBotIds.has(bot.id) ||
      phase === "thinking" ||
      phase === "starting";
    const platformId = resolveQuickPlatformId(bot.model, bot.engine);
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
            isAwaitingUser && "ring-[1.5px] ring-amber-500",
            !isAwaitingUser && isRunningTask && "ring-[1.5px] ring-emerald-500/85 animate-pulse",
            !isAwaitingUser && !isRunningTask && phase === "queued" && "ring-1 ring-[var(--ink-muted)]",
            !isAwaitingUser && !isRunningTask && phase === "idle" && isRecipient && "ring-1 ring-black/15 dark:ring-white/20",
          )}
        >
          {/* Dashed ring overlay for queued phase */}
          {!isAwaitingUser && !isRunningTask && phase === "queued" ? (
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
          {!isAwaitingUser && phase === "starting" ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -inset-[2px] rounded-full border-[1.5px] border-transparent border-t-emerald-500 border-r-[var(--ink-primary)] animate-spin"
            />
          ) : null}

          {/* Amber corner indicator when awaiting approval / blind pick */}
          {isAwaitingUser ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -top-0.5 -left-0.5 z-10 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-[var(--bg-elevated)]"
            />
          ) : null}

          <BotAvatar bot={bot} size={28} state={mascotState} title={null} />

          {/* Model Brand Corner Badge — only when a real model is bound/connected */}
          {(hasConnectedEngine || bot.isRemoteFriendBot) && bot.model?.trim() ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-0.5 -bottom-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--bg-elevated)] shadow-xs"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              <BrandLogo slug={platformId === "openai" ? "chatgpt" : platformId} iconSize={9.5} bare />
            </span>
          ) : null}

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
              onStopTurn(bot.id);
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
  const hoveredBotPlatform: QuickPlatformId | null = hoveredBot
    ? resolveQuickPlatformId(hoveredBot.model, hoveredBot.engine)
    : null;

  const connectedPlatforms = useMemo(() => {
    const set = new Set<QuickPlatformId>();
    for (const eng of liveEngines) {
      if (!eng.available) continue;
      set.add(resolveQuickPlatformId(eng.defaultModel, eng.engine));
      for (const m of eng.models ?? []) {
        set.add(resolveQuickPlatformId(m.id, eng.engine));
      }
    }
    if (liveEngines.length === 0) {
      for (const opt of modelOptions) {
        if (opt.available) {
          set.add(resolveQuickPlatformId(opt.model, opt.engine));
        }
      }
    }
    return set;
  }, [liveEngines, modelOptions]);

  const visibleHoverPlatformTabs = useMemo(() => {
    if (!hoveredBot) return [];
    if (hoveredBot.isRemoteFriendBot) {
      const ownerModels = hoveredBot.ownerAvailableModels;
      if (Array.isArray(ownerModels) && ownerModels.length > 0) {
        const ownerPlatforms = new Set<QuickPlatformId>();
        for (const m of ownerModels) {
          ownerPlatforms.add(resolveQuickPlatformId(m.model, m.engine));
        }
        return ALL_PLATFORM_TABS.filter(
          (tab) => ownerPlatforms.has(tab.id) || tab.id === hoveredBotPlatform,
        );
      }
      // Fallback before first P2P profile sync: only primary 4 platforms (never GLM/DeepSeek/etc.)
      const PRIMARY_4: ReadonlySet<QuickPlatformId> = new Set<QuickPlatformId>(["openai", "claude", "gemini", "grok"]);
      return ALL_PLATFORM_TABS.filter(
        (tab) => PRIMARY_4.has(tab.id) || tab.id === hoveredBotPlatform,
      );
    }
    return ALL_PLATFORM_TABS.filter(
      (tab) => connectedPlatforms.has(tab.id) || tab.id === hoveredBotPlatform,
    );
  }, [hoveredBot, connectedPlatforms, hoveredBotPlatform]);

  const effectiveHoverPlatform: QuickPlatformId = visibleHoverPlatformTabs.some(
    (t) => t.id === hoverPlatformTab,
  )
    ? hoverPlatformTab
    : (hoveredBotPlatform ?? visibleHoverPlatformTabs[0]?.id ?? "openai");

  const hoverModelOptions = useMemo(() => {
    if (!hoveredBot) return [];
    const seen = new Set<string>();
    const list: QuickModelOption[] = [];

    const ownerModels = hoveredBot.isRemoteFriendBot ? hoveredBot.ownerAvailableModels : undefined;
    const hasOwnerModelSnapshot = Array.isArray(ownerModels) && ownerModels.length > 0;
    const PRIMARY_4: ReadonlySet<QuickPlatformId> = new Set<QuickPlatformId>(["openai", "claude", "gemini", "grok"]);
    const allowCatalogFallback =
      Boolean(hoveredBot.isRemoteFriendBot) && !hasOwnerModelSnapshot && PRIMARY_4.has(effectiveHoverPlatform);

    const pushIfMatching = (opt: QuickModelOption) => {
      if (resolveQuickPlatformId(opt.model, opt.engine) !== effectiveHoverPlatform) return;
      const isCurrent = opt.model.toLowerCase() === hoveredBot.model.toLowerCase();
      if (!allowCatalogFallback && !opt.available && !isCurrent) return;
      const key = opt.model.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push(opt);
    };

    if (hasOwnerModelSnapshot) {
      for (const m of ownerModels) {
        const modelId = m.model.trim();
        if (!modelId) continue;
        pushIfMatching({
          key: `${m.engine}:${modelId}`,
          engine: m.engine,
          family: detectModelFamily(modelId, m.engine),
          model: modelId,
          label: formatModelLabel(modelId, m.label),
          engineLabel: m.engine,
          available: true,
        });
      }
    } else {
      for (const opt of modelOptions) {
        pushIfMatching(opt);
      }

      // Include models directly from connected liveEngines (or primary 4 fallback before first sync)
      for (const eng of liveEngines) {
        if (!allowCatalogFallback && !eng.available) continue;
        const candidates =
          eng.models && eng.models.length > 0
            ? eng.models
            : eng.defaultModel
              ? [{ id: eng.defaultModel, label: eng.defaultModelLabel ?? formatModelLabel(eng.defaultModel) }]
              : [];
        for (const m of candidates) {
          const modelId = m.id.trim();
          if (!modelId) continue;
          pushIfMatching({
            key: `${eng.engine}:${modelId}`,
            engine: eng.engine,
            family: detectModelFamily(modelId, eng.engine),
            model: modelId,
            label: formatModelLabel(modelId, m.label),
            engineLabel: eng.label,
            available: true,
          });
        }
      }
    }

    // Preserve current bot model if it belongs to this platform
    if (
      hoveredBotPlatform === effectiveHoverPlatform &&
      hoveredBot.model &&
      !seen.has(hoveredBot.model.toLowerCase())
    ) {
      list.unshift({
        key: `${hoveredBot.engine}:${hoveredBot.model}`,
        engine: hoveredBot.engine,
        family: detectModelFamily(hoveredBot.model, hoveredBot.engine),
        model: hoveredBot.model,
        label: formatModelLabel(hoveredBot.model),
        engineLabel: hoveredBot.engine,
        available: true,
      });
    }

    return list;
  }, [hoveredBot, hoveredBotPlatform, effectiveHoverPlatform, modelOptions, liveEngines]);

  const hoveredEffort: NonNullable<Bot["effortLevel"]> = hoveredBot?.effortLevel ?? "medium";
  const groupFriends = useMemo(
    () => (group ? snapshot.friends.filter((f) => group.memberFriendIds.includes(f.id)) : []),
    [group, snapshot.friends],
  );
  const dmFriend = useMemo(
    () => (thread.kind === "friend_dm" ? snapshot.friends.find((f) => f.id === thread.targetId) : undefined),
    [thread.kind, thread.targetId, snapshot.friends],
  );
  // Keep `project` referenced cleanly for prop compatibility
  void project;

  return (
    <>
      <div
        ref={pillContainerRef}
        className="app-no-drag pointer-events-auto relative flex min-h-[42px] min-w-0 shrink items-center gap-2.5 rounded-full border-[0.5px] border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 py-1 shadow-[var(--shadow-float)]"
      >
        {group ? (
          <>
            {/* Group Top Bar: ONLY member avatars (H3 live status rings) — NO group name */}
            <div className="-my-1 flex min-w-0 shrink items-center gap-1.5 overflow-x-auto px-1 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {memberBots.map((bot) => renderBotAvatarUnit(bot, true))}
              {groupFriends.length > 0 && memberBots.length > 0 ? (
                <span className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--edge-hairline)]" aria-hidden="true" />
              ) : null}
              {groupFriends.map((fr) => (
                <button
                  key={fr.id}
                  type="button"
                  onMouseDown={(e) => {
                    if (composerActive) e.preventDefault();
                  }}
                  onClick={() => onMentionBot(fr.name)}
                  title={`${fr.name} (${fr.status === "online" ? "在线" : "离线"}) — 点击 @${fr.name}`}
                  className="tp-press relative flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 transition-transform hover:scale-105"
                >
                  <PersonAvatar
                    name={fr.name}
                    avatarUrl={fr.avatarUrl}
                    size={26}
                    online={fr.status === "online"}
                  />
                </button>
              ))}
              {memberBots.length === 0 && groupFriends.length === 0 ? (
                <span className="px-1.5 text-[12px] font-normal text-[var(--ink-tertiary)]">
                  暂无成员
                </span>
              ) : null}
            </div>
          </>
        ) : dmBot ? (
          <>
            {renderBotAvatarUnit(dmBot, false)}
            <span className="h-4 w-px shrink-0 bg-[var(--edge-hairline)]" aria-hidden="true" />
            <div
              className="flex min-w-0 shrink items-center gap-2"
              onMouseEnter={(e) => scheduleOpenHoverCardFor(dmBot, e.currentTarget)}
              onMouseLeave={scheduleCloseHoverCard}
              onContextMenu={(e) => handleBotAvatarContextMenu(e, dmBot)}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (hoverCard?.botId === dmBot.id) {
                    closeHoverCardImmediately();
                    return;
                  }
                  const r = e.currentTarget.getBoundingClientRect();
                  const pad = 10;
                  const rawLeft = r.left + r.width / 2 - HOVER_CARD_WIDTH / 2;
                  const clampedLeft =
                    typeof window !== "undefined"
                      ? Math.min(Math.max(pad, rawLeft), Math.max(pad, window.innerWidth - HOVER_CARD_WIDTH - pad))
                      : rawLeft;
                  clearHoverOpenTimer();
                  clearHoverCloseTimer();
                  setHoverPlatformTab(resolveQuickPlatformId(dmBot.model, dmBot.engine));
                  setHoverCard({
                    botId: dmBot.id,
                    left: clampedLeft,
                    top: r.bottom + 6,
                  });
                }}
                className="max-w-[160px] cursor-pointer truncate border-0 bg-transparent p-0 text-left outline-none"
                style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
              >
                {dmBot.name}
              </button>
              {dmBot.isRemoteFriendBot ? (
                <span
                  className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-normal text-[var(--ink-secondary)]"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  来自 {dmBot.ownerName || "好友"}
                </span>
              ) : !hasConnectedEngine ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openAiSettings();
                  }}
                  title="尚未连接任何模型账号，点击前往设置绑定"
                  className="tp-press inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer outline-none transition-colors"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span>未绑定模型</span>
                  <span className="font-medium text-[var(--ink-primary)]">前往连接</span>
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <div className="flex min-w-0 shrink items-center gap-2 px-0.5">
            <ThreadFace thread={thread} snapshot={snapshot} size={26} showOnline />
            <span
              className="max-w-[160px] truncate"
              style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
            >
              {dmFriend?.name ?? thread.title}
            </span>
            {dmFriend ? (
              <span className="text-[11px] font-normal text-[var(--ink-tertiary)]">
                {dmFriend.status === "online" ? "在线" : "离线"}
              </span>
            ) : null}
            {thread.kind === "friend_dm" && dmFriend ? (
              <>
                <span className="h-3.5 w-px shrink-0 bg-[var(--edge-hairline)]" aria-hidden="true" />
                <button
                  type="button"
                  disabled={dmFriend.status !== "online"}
                  title={
                    dmFriend.status === "online"
                      ? `远程控制 ${dmFriend.name} 的电脑`
                      : "好友当前离线，上线后可发起远程控制"
                  }
                  onClick={() => {
                    if (dmFriend.status !== "online") return;
                    setRcTarget({
                      mode: "peer",
                      friendId: dmFriend.id,
                      friendName: dmFriend.name || thread.title,
                    });
                  }}
                  className={cn(
                    "tp-press inline-flex h-[25px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium whitespace-nowrap transition-colors outline-none",
                    dmFriend.status === "online"
                      ? "cursor-pointer text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                      : "cursor-not-allowed text-[var(--ink-muted)] opacity-55",
                  )}
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Monitor size={12} strokeWidth={1.8} />
                  <span>远程控制</span>
                </button>
              </>
            ) : null}
          </div>
        )}

        {threadLiveStatus.badge ? (
          <>
            <span className="h-4 w-px shrink-0 bg-[var(--edge-hairline)]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => {
                if (onJumpToActiveTask) {
                  onJumpToActiveTask();
                } else {
                  onOpenOverview();
                }
              }}
              title={
                threadLiveStatus.badge.tone === "amber"
                  ? "点击跳转到待审批卡片或收件箱"
                  : "点击跳转到当前活跃任务卡片"
              }
              className="tp-press inline-flex h-[24px] max-w-[200px] shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer"
              style={
                threadLiveStatus.badge.tone === "amber"
                  ? {
                      background: "color-mix(in srgb, var(--status-warning) 13%, transparent)",
                      border: "0.5px solid color-mix(in srgb, var(--status-warning) 35%, transparent)",
                      color: "var(--status-warning)",
                    }
                  : {
                      background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                      border: "0.5px solid color-mix(in srgb, var(--status-online) 30%, transparent)",
                      color: "var(--ink-primary)",
                    }
              }
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 shrink-0 rounded-full",
                  threadLiveStatus.badge.tone === "active" && "animate-pulse",
                )}
                style={{
                  background:
                    threadLiveStatus.badge.tone === "amber"
                      ? "var(--status-warning)"
                      : "var(--status-online)",
                }}
              />
              <span className="truncate">{threadLiveStatus.badge.label}</span>
            </button>
          </>
        ) : null}
      </div>

      {/* Portal 348px Swiss Hover Card with Segmented Model Family Switcher & Effort Control */}
      {hoverCard && hoveredBot && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={hoverCardRef}
              role="dialog"
              aria-label={`${hoveredBot.name} 快捷卡片`}
              onMouseEnter={() => {
                clearHoverOpenTimer();
                clearHoverCloseTimer();
              }}
              onMouseLeave={scheduleCloseHoverCard}
              className="flex w-[348px] flex-col gap-2 rounded-[14px] p-2.5 select-none"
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

              {!hasConnectedEngine && !hoveredBot.isRemoteFriendBot ? (
                <button
                  type="button"
                  onClick={openAiSettings}
                  className="tp-press flex w-full flex-col items-center justify-center gap-1 rounded-[10px] border px-3 py-3 text-center cursor-pointer outline-none transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: "var(--bg-subtle)",
                    borderColor: "var(--edge-hairline)",
                  }}
                >
                  <span className="text-[12px] font-medium text-[var(--ink-primary)]">未绑定模型</span>
                  <span className="text-[11px] font-normal text-[var(--ink-tertiary)]">
                    尚未连接任何模型账号 · 点击前往设置绑定
                  </span>
                </button>
              ) : (
                <>
                  {hoveredBot.isRemoteFriendBot ? (
                    <div className="flex items-center justify-between gap-2 px-0.5 text-[11px]">
                      <span className="text-[var(--ink-tertiary)]">
                        来自 {hoveredBot.ownerName || "好友"} · 切换仅作用于你的对话
                      </span>
                    </div>
                  ) : null}
                  {/* Dynamic Connected Platform Segmented Tabs */}
                  {visibleHoverPlatformTabs.length > 1 ? (
                    <div
                      role="tablist"
                      aria-label="模型品牌切换"
                      className="flex flex-wrap gap-0.5 rounded-[9px] p-0.5"
                      style={{
                        background: "var(--bg-subtle)",
                      }}
                    >
                      {visibleHoverPlatformTabs.map((tab) => {
                        const active = effectiveHoverPlatform === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onMouseDown={(e) => {
                              if (composerActive) e.preventDefault();
                            }}
                            onClick={() => setHoverPlatformTab(tab.id)}
                            className={cn(
                              "tp-press flex h-[25px] flex-1 cursor-pointer items-center justify-center gap-1 rounded-[7px] border-0 px-2 text-[11.5px] whitespace-nowrap outline-none transition-all",
                              active
                                ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                                : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                            )}
                          >
                            <BrandLogo slug={tab.slug} iconSize={11} bare />
                            <span className="whitespace-nowrap">{tab.label}</span>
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
                                }).catch(() => {});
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
                            <BrandLogo slug={resolveQuickPlatformId(opt.model, opt.engine)} iconSize={12} bare />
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
                                void onUpdateBot(hoveredBot.id, { effortLevel: opt.value }).catch(() => {});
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
                </>
              )}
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

      {/* Friend DM 1-Click Remote Screen Control Modal */}
      <RemoteScreenControlModal target={rcTarget} onClose={() => setRcTarget(null)} />
    </>
  );
}
