import {
  BOT_TURN_PHASE_LABELS,
  detectModelFamily,
  getNativeEffortOptions,
  isActiveBotTurnPhase,
  mapWorkflowEffortToNative,
  type AiEngineId,
  type AppBootstrapSnapshot,
  type Bot,
  type BotTurnPhase,
  type EngineAccountStatus,
  type Group,
  type GroupRecipientRouting,
  type MausState,
  type ModelFamily,
  type Project,
  type ThreadSummary,
} from "@3pace/shared";
import { BotAvatar, PersonAvatar, avatarStateForTurnPhase, cn } from "@3pace/ui";
import {
  AtSign,
  Bot as BotIcon,
  Check,
  ChevronDown,
  FileText,
  Globe,
  Monitor,
  Sparkles,
  Square,
  Terminal,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import { openBotProfile } from "../contacts/BotProfileModal.tsx";
import {
  RemoteScreenControlModal,
  type RemoteScreenControlTarget,
} from "../RemoteScreenControlModal.tsx";
import { RemoteBotDebugModal } from "./RemoteBotDebugModal.tsx";
import { BrandLogo } from "../studio/BrandLogo.tsx";
import { ModelBrandIcon, SimpleModelMenu } from "./ComposerControls.tsx";
import {
  formatModelLabel,
  GROUP_ROUTING_CHANGED_EVENT,
  resolveEffectiveGroupRouting,
  writeLocalGroupRouting,
  type QuickModelOption,
} from "./modelHelpers.ts";

export type BotTurnLifecyclePhase = BotTurnPhase;

export function isBotBusyElsewhere(
  bot: Bot,
  currentThreadId?: string | null,
  assistantBotId?: string | null,
): boolean {
  if (assistantBotId && bot.id === assistantBotId) return false;
  return Boolean(
    (bot.busy || isActiveBotTurnPhase(bot.turnPhase)) &&
      bot.activeThreadId &&
      currentThreadId &&
      bot.activeThreadId !== currentThreadId,
  );
}

export function deriveBotTurnPhase(
  bot: Bot,
  hasQueuedMessage: boolean,
  currentThreadId?: string,
): BotTurnLifecyclePhase {
  const activeHere = !bot.activeThreadId || !currentThreadId || bot.activeThreadId === currentThreadId;
  if (activeHere && isActiveBotTurnPhase(bot.turnPhase)) return bot.turnPhase!;
  if (activeHere && bot.busy) return "thinking";
  if (hasQueuedMessage) return "queued";
  return "idle";
}

function phaseStatusLabel(phase: BotTurnLifecyclePhase): string {
  if (phase === "idle") return "待命";
  return BOT_TURN_PHASE_LABELS[phase] ?? "思考中";
}

function mascotStateForPhase(phase: BotTurnLifecyclePhase): MausState {
  const mapped = avatarStateForTurnPhase(phase);
  if (mapped) return mapped;
  return "idle";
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

const HOVER_CARD_WIDTH = 348;
const ROUTING_POPOVER_WIDTH = 280;
const REMOTE_COLLAB_POPOVER_WIDTH = 280;
const HOVER_OPEN_DELAY_MS = 100;
const HOVER_CLOSE_DELAY_MS = 220;

function normalizePeerNodeId(raw?: string | null): string {
  return (raw ?? "").trim().replace(/^iroh:\/\//i, "").toLowerCase();
}

const TOP_ROUTING_MENU_OPTIONS: ReadonlyArray<{
  id: "mention_only" | "auto" | "by_member";
  label: string;
  subtitle: string;
}> = [
  {
    id: "mention_only",
    label: "仅提及时回复",
    subtitle: "不 @ 不打扰，适合多人聊天",
  },
  {
    id: "auto",
    label: "智能分配",
    subtitle: "自动挑最合适的成员回复",
  },
  {
    id: "by_member",
    label: "默认主理人",
    subtitle: "未 @ 时固定由默认成员响应",
  },
];

interface TopGroupedRoomModel {
  normKey: string;
  modelId: string;
  engine: AiEngineId;
  label: string;
  family: ModelFamily;
  bots: Bot[];
  idleCount: number;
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
  const [routingPopover, setRoutingPopover] = useState<{ left: number; top: number } | null>(null);
  const [optimisticHoverEffort, setOptimisticHoverEffort] = useState<{
    botId: string;
    value: string;
  } | null>(null);
  const [routingTick, setRoutingTick] = useState(0);
  const [rcTarget, setRcTarget] = useState<RemoteScreenControlTarget | null>(null);
  const [remoteDebugBot, setRemoteDebugBot] = useState<Bot | null>(null);
  const [remoteCollabPopover, setRemoteCollabPopover] = useState<{ left: number; top: number } | null>(null);
  const hoverOpenTimerRef = useRef<number | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const hoverCardRef = useRef<HTMLDivElement | null>(null);
  const routingPopoverRef = useRef<HTMLDivElement | null>(null);
  const routingTriggerRef = useRef<HTMLButtonElement | null>(null);
  const remoteCollabPopoverRef = useRef<HTMLDivElement | null>(null);
  const remoteCollabTriggerRef = useRef<HTMLButtonElement | null>(null);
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

  // Sync local group routing changes dispatched from other surfaces
  useEffect(() => {
    if (!group) return;
    const onRoutingChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ groupId?: string }>).detail;
      if (!detail?.groupId || detail.groupId === group.id) {
        setRoutingTick((t) => t + 1);
      }
    };
    window.addEventListener(GROUP_ROUTING_CHANGED_EVENT, onRoutingChanged);
    return () => window.removeEventListener(GROUP_ROUTING_CHANGED_EVENT, onRoutingChanged);
  }, [group?.id]);

  // Dismiss routing popover cleanly on outside click or Escape
  useEffect(() => {
    if (!routingPopover) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        routingPopoverRef.current?.contains(target) ||
        routingTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setRoutingPopover(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setRoutingPopover(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [routingPopover]);

  // Dismiss remote collab popover cleanly on outside click or Escape
  useEffect(() => {
    if (!remoteCollabPopover) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        remoteCollabPopoverRef.current?.contains(target) ||
        remoteCollabTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setRemoteCollabPopover(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setRemoteCollabPopover(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [remoteCollabPopover]);

  // Reset transient hover/menu when switching rooms
  useEffect(() => {
    clearHoverOpenTimer();
    clearHoverCloseTimer();
    setHoverCard(null);
    setContextModelBot(null);
    setRoutingPopover(null);
    setRemoteCollabPopover(null);
    setOptimisticHoverEffort(null);
    setRcTarget(null);
    setRemoteDebugBot(null);
  }, [thread.id]);

  const currentGroupRouting: GroupRecipientRouting = useMemo(() => {
    void routingTick;
    return resolveEffectiveGroupRouting(group);
  }, [group, routingTick]);

  const groupedRoomModels = useMemo<TopGroupedRoomModel[]>(() => {
    if (!group) return [];
    const map = new Map<string, TopGroupedRoomModel>();
    for (const bot of memberBots) {
      const raw = bot.model.trim();
      const normKey = raw.toLowerCase();
      if (!normKey) continue;
      const isIdle = !bot.busy && !isActiveBotTurnPhase(bot.turnPhase);
      const existing = map.get(normKey);
      if (existing) {
        existing.bots.push(bot);
        if (isIdle) existing.idleCount += 1;
      } else {
        const optMatch = modelOptions.find((o) => o.model.toLowerCase() === normKey);
        map.set(normKey, {
          normKey,
          modelId: raw,
          engine: bot.engine,
          label: optMatch ? optMatch.label : formatModelLabel(raw),
          family: detectModelFamily(raw, bot.engine),
          bots: [bot],
          idleCount: isIdle ? 1 : 0,
        });
      }
    }
    return [...map.values()];
  }, [group, memberBots, modelOptions]);

  const selectedModelRoutingLabel = useMemo(() => {
    if (!currentGroupRouting.startsWith("model:")) return null;
    const slug = currentGroupRouting.slice(6).trim();
    const norm = slug.toLowerCase();
    const inRoom = groupedRoomModels.find((m) => m.normKey === norm);
    if (inRoom) return inRoom.label;
    const inOpts = modelOptions.find((o) => o.model.toLowerCase() === norm);
    return inOpts ? inOpts.label : formatModelLabel(slug);
  }, [currentGroupRouting, groupedRoomModels, modelOptions]);

  const handleSelectGroupRouting = (nextRouting: GroupRecipientRouting) => {
    if (!group) return;
    writeLocalGroupRouting(group.id, nextRouting);
    setRoutingTick((t) => t + 1);
    setRoutingPopover(null);
  };

  const handleToggleRoutingPopover = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    closeHoverCardImmediately();
    if (routingPopover) {
      setRoutingPopover(null);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    const pad = 10;
    const rawLeft = r.left + r.width / 2 - ROUTING_POPOVER_WIDTH / 2;
    const clampedLeft =
      typeof window !== "undefined"
        ? Math.min(
            Math.max(pad, rawLeft),
            Math.max(pad, window.innerWidth - ROUTING_POPOVER_WIDTH - pad),
          )
        : rawLeft;
    setRoutingPopover({
      left: clampedLeft,
      top: r.bottom + 8,
    });
  };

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
    if (group) {
      onMentionBot(bot.name);
      return;
    }
    openBotProfile(bot.id);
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

    for (const n of threadNeeds) {
      if (n.kind === "approval") {
        approvalCount += 1;
        if (n.botId) awaitingApprovalBotIds.add(n.botId);
      } else if (n.kind === "blind_pick") {
        blindPickCount += 1;
        if (n.botId) awaitingApprovalBotIds.add(n.botId);
      }
    }

    const nowMs = Date.now();
    for (const m of threadMsgs) {
      const card = m.liveTaskCard;
      if (!card) continue;
      if (card.phase === "awaiting_approval") {
        if (card.leadBotId) awaitingApprovalBotIds.add(card.leadBotId);
        if (approvalCount === 0) approvalCount = 1;
      } else if (card.phase === "dispatching" || card.phase === "running" || card.phase === "summarizing") {
        const isStaleZombie = nowMs - (card.updatedAt || card.startedAt || 0) > 30 * 60_000;
        if (!isStaleZombie && card.leadBotId) runningTaskBotIds.add(card.leadBotId);
      }
    }

    for (const tl of threadTasks) {
      if (tl.status === "running") {
        const isStaleZombie = nowMs - (tl.updatedAt ?? tl.createdAt ?? 0) > 30 * 60_000;
        if (!isStaleZombie && tl.leadBotId) runningTaskBotIds.add(tl.leadBotId);
      } else if (tl.status === "waiting_user") {
        if (tl.leadBotId) awaitingApprovalBotIds.add(tl.leadBotId);
      }
    }

    let badge: { tone: "amber"; label: string } | null = null;
    if (approvalCount > 0) {
      badge = { tone: "amber", label: `待你审批 · ${approvalCount} 项` };
    } else if (blindPickCount > 0) {
      badge = { tone: "amber", label: "待选盲选方案" };
    }

    return { awaitingApprovalBotIds, runningTaskBotIds, badge };
  }, [snapshot.messagesByThread, snapshot.needsYou, snapshot.taskLines, thread.id]);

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

  const resolveOtherThreadTitle = (activeThreadId?: string | null): string => {
    if (!activeThreadId) return "其他对话";
    const other = snapshot.threads.find((t) => t.id === activeThreadId);
    return other?.title?.trim() || "其他对话";
  };

  const renderBotAvatarUnit = (bot: Bot) => {
    const busyElsewhere = isBotBusyElsewhere(bot, thread.id, snapshot.me.assistantBotId);
    const busyElsewhereTitle = busyElsewhere
      ? `正在「${resolveOtherThreadTitle(bot.activeThreadId)}」忙碌中`
      : null;
    const isBotActiveHere = !bot.activeThreadId || bot.activeThreadId === thread.id;
    const phase = deriveBotTurnPhase(bot, queuedBotIds.has(bot.id), thread.id);
    const isAwaitingUser = threadLiveStatus.awaitingApprovalBotIds.has(bot.id);
    const isRunningTask =
      !busyElsewhere &&
      (threadLiveStatus.runningTaskBotIds.has(bot.id) ||
        (isBotActiveHere && (phase === "thinking" || phase === "starting" || bot.busy)));
    const highlightAsActiveRecipient =
      !busyElsewhere &&
      Boolean(group) &&
      (currentGroupRouting === "by_member" || currentGroupRouting.startsWith("model:")) &&
      recipientBotIds.has(bot.id) &&
      !isAwaitingUser &&
      !isRunningTask;
    const mascotState: MausState =
      isRunningTask && phase !== "starting"
        ? "thinking"
        : mascotStateForPhase(phase);
    const activeSurfaceIcon =
      isRunningTask && bot.activeSurface === "web"
        ? Globe
        : isRunningTask && bot.activeSurface === "terminal"
          ? Terminal
          : isRunningTask && bot.activeSurface === "file"
            ? FileText
            : isRunningTask && bot.currentActivity?.trim()
              ? Monitor
              : null;
    const ActiveSurfaceIcon = activeSurfaceIcon;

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
          onClick={(e) => {
            if (busyElsewhere) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            handleBotAvatarClick(e, bot);
          }}
          title={busyElsewhereTitle ?? undefined}
          aria-disabled={busyElsewhere || undefined}
          aria-label={
            busyElsewhereTitle
              ? `${bot.name} (${busyElsewhereTitle})`
              : group
                ? `${bot.name} (${phaseStatusLabel(phase)}) — 点击提及 @${bot.name}`
                : `${bot.name} (${phaseStatusLabel(phase)}) — 点击查看详情`
          }
          style={busyElsewhere ? { opacity: 0.42 } : undefined}
          className={cn(
            "tp-press relative flex h-[30px] w-[30px] items-center justify-center rounded-full border-0 bg-transparent p-0 transition-transform",
            busyElsewhere ? "cursor-not-allowed" : "cursor-pointer hover:scale-105",
            isAwaitingUser &&
              "ring-2 ring-amber-500/75 ring-offset-1 ring-offset-[var(--bg-elevated)] animate-pulse",
            !isAwaitingUser &&
              isRunningTask &&
              "ring-2 ring-[var(--ink-primary)]/55 ring-offset-1 ring-offset-[var(--bg-elevated)] animate-pulse",
            highlightAsActiveRecipient &&
              "ring-[1.5px] ring-[var(--ink-primary)]/40 ring-offset-1 ring-offset-[var(--bg-elevated)]",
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

          <BotAvatar bot={bot} size={28} state={mascotState} title={null} />

          {/* Corner badge ONLY when actively using a live tool/browser/screen right now */}
          {ActiveSurfaceIcon ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-0.5 -bottom-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-xs"
              style={{ border: "0.5px solid var(--edge-strong)" }}
            >
              <ActiveSurfaceIcon size={8.5} strokeWidth={2.2} />
            </span>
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
    ? deriveBotTurnPhase(hoveredBot, queuedBotIds.has(hoveredBot.id), thread.id)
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

  const hoveredNativeEffortOptions = useMemo(
    () => (hoveredBot ? getNativeEffortOptions(hoveredBot.engine, hoveredBot.model) : []),
    [hoveredBot?.engine, hoveredBot?.model],
  );
  const hoveredEffortRaw =
    hoveredBot && optimisticHoverEffort?.botId === hoveredBot.id
      ? optimisticHoverEffort.value
      : hoveredBot?.effortLevel;
  const hoveredEffort = hoveredBot
    ? (mapWorkflowEffortToNative(hoveredEffortRaw, hoveredBot.engine, hoveredBot.model) ??
      hoveredNativeEffortOptions[Math.floor((hoveredNativeEffortOptions.length - 1) / 2)]?.value)
    : undefined;
  const groupFriends = useMemo(
    () => (group ? snapshot.friends.filter((f) => group.memberFriendIds.includes(f.id)) : []),
    [group, snapshot.friends],
  );
  const dmFriend = useMemo(
    () => (thread.kind === "friend_dm" ? snapshot.friends.find((f) => f.id === thread.targetId) : undefined),
    [thread.kind, thread.targetId, snapshot.friends],
  );
  const dmFriendBots = useMemo(() => {
    if (!dmFriend) return [];
    const targetNode = normalizePeerNodeId(dmFriend.irohNodeId);
    return snapshot.bots.filter((bot) => {
      if (!bot.isRemoteFriendBot) return false;
      if (bot.ownerId === dmFriend.id) return true;
      const botOwnerNode = normalizePeerNodeId(bot.ownerNodeId);
      if (targetNode && botOwnerNode && botOwnerNode === targetNode) return true;
      if (!botOwnerNode && bot.ownerName && dmFriend.name && bot.ownerName === dmFriend.name) {
        return true;
      }
      return false;
    });
  }, [dmFriend, snapshot.bots]);

  const handleToggleRemoteCollabPopover = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    closeHoverCardImmediately();
    if (remoteCollabPopover) {
      setRemoteCollabPopover(null);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    const pad = 10;
    const rawLeft = r.left + r.width / 2 - REMOTE_COLLAB_POPOVER_WIDTH / 2;
    const clampedLeft =
      typeof window !== "undefined"
        ? Math.min(
            Math.max(pad, rawLeft),
            Math.max(pad, window.innerWidth - REMOTE_COLLAB_POPOVER_WIDTH - pad),
          )
        : rawLeft;
    setRemoteCollabPopover({
      left: clampedLeft,
      top: r.bottom + 8,
    });
  };
  // Keep `project` and `onOpenBotScreen` referenced cleanly for prop compatibility
  void project;
  void onOpenBotScreen;

  useEffect(() => {
    if (!hoveredBot || !optimisticHoverEffort) return;
    if (optimisticHoverEffort.botId !== hoveredBot.id) return;
    if (hoveredBot.effortLevel === optimisticHoverEffort.value) {
      setOptimisticHoverEffort(null);
    }
  }, [hoveredBot?.id, hoveredBot?.effortLevel, optimisticHoverEffort]);

  const routingTooltip =
    currentGroupRouting === "mention_only"
      ? "仅提及时回复 · 点击切换"
      : currentGroupRouting === "auto"
        ? "智能分配 · 点击切换"
        : currentGroupRouting.startsWith("model:")
          ? `指定模型回复：${selectedModelRoutingLabel ?? ""} · 点击切换`
          : "默认主理人 · 点击切换";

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
              {memberBots.map((bot) => renderBotAvatarUnit(bot))}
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

            {/* Subtle 1×14 hairline + 28×28 circular monochrome group routing badge (Group chats ONLY) */}
            <span
              className="h-[14px] w-px shrink-0 bg-[var(--edge-hairline)]"
              aria-hidden="true"
            />
            <button
              ref={routingTriggerRef}
              type="button"
              title={routingTooltip}
              aria-label={routingTooltip}
              aria-expanded={Boolean(routingPopover)}
              onMouseDown={(e) => {
                if (composerActive) e.preventDefault();
              }}
              onClick={handleToggleRoutingPopover}
              className={cn(
                "tp-press relative flex h-[28px] w-[28px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 p-0 outline-none transition-colors",
                currentGroupRouting === "mention_only"
                  ? "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  : "bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
                Boolean(routingPopover) && "bg-[var(--bg-active)] text-[var(--ink-primary)]",
              )}
            >
              {currentGroupRouting === "mention_only" ? (
                <AtSign size={13} strokeWidth={1.9} />
              ) : currentGroupRouting === "auto" ? (
                <Sparkles size={13} strokeWidth={1.9} />
              ) : currentGroupRouting.startsWith("model:") ? (
                <>
                  <BotIcon size={13} strokeWidth={1.9} />
                  <span
                    aria-hidden="true"
                    className="absolute right-[5px] bottom-[5px] h-[4.5px] w-[4.5px] rounded-full bg-[var(--ink-primary)]"
                  />
                </>
              ) : (
                <Users size={13} strokeWidth={1.9} />
              )}
            </button>
          </>
        ) : dmBot ? (
          <>
            {renderBotAvatarUnit(dmBot)}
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
                <>
                  <span
                    className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-normal text-[var(--ink-secondary)]"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    来自 {dmBot.ownerName || "好友"}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeHoverCardImmediately();
                      setRemoteDebugBot(dmBot);
                    }}
                    title={`查看 ${dmBot.name} 的远程运行终端与停止任务`}
                    className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <Terminal size={11} strokeWidth={1.9} />
                    <span>远程终端</span>
                  </button>
                </>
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
                  ref={remoteCollabTriggerRef}
                  type="button"
                  aria-expanded={Boolean(remoteCollabPopover)}
                  title={`与 ${dmFriend.name} 发起远程控制或远程调试 Bot`}
                  onMouseDown={(e) => {
                    if (composerActive) e.preventDefault();
                  }}
                  onClick={handleToggleRemoteCollabPopover}
                  className={cn(
                    "tp-press inline-flex h-[25px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--ink-primary)] transition-colors outline-none hover:bg-[var(--bg-hover)]",
                    Boolean(remoteCollabPopover) && "bg-[var(--bg-active)]",
                  )}
                  style={{
                    background: remoteCollabPopover ? "var(--bg-active)" : "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Monitor size={12} strokeWidth={1.8} />
                  <span>远程协作</span>
                  <ChevronDown
                    size={11}
                    strokeWidth={2}
                    className={cn(
                      "transition-transform",
                      Boolean(remoteCollabPopover) && "rotate-180",
                    )}
                    style={{ color: "var(--ink-tertiary)" }}
                  />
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
              title="点击跳转到待审批卡片或收件箱"
              className="tp-press inline-flex h-[24px] max-w-[200px] shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer"
              style={{
                background: "color-mix(in srgb, var(--status-warning) 13%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-warning) 35%, transparent)",
                color: "var(--status-warning)",
              }}
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: "var(--status-warning)" }}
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
              {/* Header: Ultra-clean Name + Status (Model + Effort only in hover card) */}
              <div className="flex items-center justify-between gap-1.5 px-0.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                    {hoveredBot.name}
                  </span>
                  <span className="inline-flex min-w-0 items-center gap-1 text-[10.5px] text-[var(--ink-tertiary)]">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{
                        background: isBotBusyElsewhere(hoveredBot, thread.id, snapshot.me.assistantBotId)
                          ? "var(--status-warning)"
                          : hoveredPhase === "thinking" || hoveredPhase === "starting"
                            ? "var(--status-online)"
                            : hoveredPhase === "queued"
                              ? "var(--status-warning)"
                              : "var(--ink-muted)",
                      }}
                    />
                    <span className="truncate">
                      {isBotBusyElsewhere(hoveredBot, thread.id, snapshot.me.assistantBotId)
                        ? `正在「${resolveOtherThreadTitle(hoveredBot.activeThreadId)}」忙碌中`
                        : phaseStatusLabel(hoveredPhase)}
                    </span>
                  </span>
                </div>
                {hoveredBot.isRemoteFriendBot ? (
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      if (composerActive) e.preventDefault();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      const target = hoveredBot;
                      closeHoverCardImmediately();
                      setRemoteDebugBot(target);
                    }}
                    title={`查看 ${hoveredBot.name} 的远程终端日志或远程停止任务`}
                    className="tp-press inline-flex h-[23px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <Terminal size={11} strokeWidth={1.9} />
                    <span>远程终端</span>
                  </button>
                ) : null}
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

                  {hoveredNativeEffortOptions.length > 0 ? (
                    <>
                      <div
                        className="h-[0.5px] w-full shrink-0"
                        style={{ background: "var(--edge-hairline)" }}
                      />

                      {/* Model-Native Thinking Effort Segmented Control */}
                      <div className="flex items-center justify-between gap-2 px-0.5">
                        <span className="shrink-0 text-[11px] text-[var(--ink-tertiary)]">思考深度</span>
                        <div
                          role="radiogroup"
                          aria-label="思考深度"
                          className="grid flex-1 gap-0.5 rounded-[8px] p-0.5"
                          style={{
                            gridTemplateColumns: `repeat(${hoveredNativeEffortOptions.length}, minmax(0, 1fr))`,
                            background: "var(--bg-subtle)",
                          }}
                        >
                          {hoveredNativeEffortOptions.map((opt) => {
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
                                    setOptimisticHoverEffort({ botId: hoveredBot.id, value: opt.value });
                                    void onUpdateBot(hoveredBot.id, { effortLevel: opt.value }).catch(() => {
                                      setOptimisticHoverEffort(null);
                                    });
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
                  ) : null}
                </>
              )}
            </div>,
            document.body,
          )
        : null}

      {/* Portal Group Routing Popover (280px Apple/macOS flat hairline floating card) */}
      {group && routingPopover && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={routingPopoverRef}
              role="dialog"
              aria-label="群聊回复方式"
              className="flex w-[280px] flex-col gap-0.5 rounded-[14px] p-1.5 select-none"
              style={{
                position: "fixed",
                left: routingPopover.left,
                top: routingPopover.top,
                zIndex: 9560,
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <div className="px-2 pt-1 pb-1 text-[10.5px] font-medium text-[var(--ink-muted)]">
                群聊回复方式
              </div>
              {TOP_ROUTING_MENU_OPTIONS.map((opt) => {
                const selected = currentGroupRouting === opt.id;
                const Icon =
                  opt.id === "mention_only" ? AtSign : opt.id === "auto" ? Sparkles : Users;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onMouseDown={(e) => {
                      if (composerActive) e.preventDefault();
                    }}
                    onClick={() => handleSelectGroupRouting(opt.id)}
                    className={cn(
                      "tp-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 px-2 py-1.5 text-left outline-none transition-colors",
                      selected
                        ? "bg-[var(--bg-active)]"
                        : "bg-transparent hover:bg-[var(--bg-hover)]",
                    )}
                  >
                    <span className="flex min-w-0 items-start gap-2">
                      <Icon
                        size={13}
                        strokeWidth={1.9}
                        className={cn(
                          "mt-0.5 shrink-0",
                          selected ? "text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]",
                        )}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span
                          className={cn(
                            "text-[12px] text-[var(--ink-primary)]",
                            selected && "font-medium",
                          )}
                        >
                          {opt.label}
                        </span>
                        <span className="text-[10.5px] leading-[1.35] text-[var(--ink-tertiary)]">
                          {opt.subtitle}
                        </span>
                      </span>
                    </span>
                    <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                      {selected ? (
                        <Check size={12.5} strokeWidth={2.25} className="text-[var(--ink-primary)]" />
                      ) : null}
                    </span>
                  </button>
                );
              })}

              {groupedRoomModels.length > 0 ? (
                <>
                  <div
                    className="my-1 h-[0.5px] w-full shrink-0"
                    style={{ background: "var(--edge-hairline)" }}
                  />
                  <div className="px-2 py-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]">
                    指定模型回复
                  </div>
                  <div className="flex max-h-[180px] flex-col gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {groupedRoomModels.map((entry) => {
                      const selected =
                        currentGroupRouting.toLowerCase() === `model:${entry.normKey}`;
                      return (
                        <button
                          key={entry.normKey}
                          type="button"
                          onMouseDown={(e) => {
                            if (composerActive) e.preventDefault();
                          }}
                          onClick={() => handleSelectGroupRouting(`model:${entry.modelId}`)}
                          className={cn(
                            "tp-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 px-2 py-1.5 text-left outline-none transition-colors",
                            selected
                              ? "bg-[var(--bg-active)]"
                              : "bg-transparent hover:bg-[var(--bg-hover)]",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <ModelBrandIcon
                              family={entry.family}
                              model={entry.modelId}
                              engine={entry.engine}
                              size={12.5}
                            />
                            <span
                              className={cn(
                                "truncate text-[12px] text-[var(--ink-primary)]",
                                selected && "font-medium",
                              )}
                            >
                              {entry.label}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{
                                background:
                                  entry.idleCount > 0 ? "var(--status-online)" : "var(--ink-muted)",
                              }}
                              title={entry.idleCount > 0 ? `${entry.idleCount} 位空闲` : "忙碌中"}
                            />
                            {selected ? (
                              <Check
                                size={12.5}
                                strokeWidth={2.25}
                                className="text-[var(--ink-primary)]"
                              />
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : null}
            </div>,
            document.body,
          )
        : null}

      {/* Portal Friend DM Unified Remote Collaboration Popover */}
      {thread.kind === "friend_dm" && dmFriend && remoteCollabPopover && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={remoteCollabPopoverRef}
              role="dialog"
              aria-label="远程协作"
              className="flex w-[280px] flex-col gap-0.5 rounded-[14px] p-1.5 select-none"
              style={{
                position: "fixed",
                left: remoteCollabPopover.left,
                top: remoteCollabPopover.top,
                zIndex: 9560,
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <div className="px-2 pt-1 pb-1 text-[10.5px] font-medium text-[var(--ink-muted)]">
                远程协作 · {dmFriend.name}
              </div>

              <button
                type="button"
                disabled={dmFriend.status !== "online"}
                onMouseDown={(e) => {
                  if (composerActive) e.preventDefault();
                }}
                onClick={() => {
                  if (dmFriend.status !== "online") return;
                  setRemoteCollabPopover(null);
                  setRcTarget({
                    mode: "peer",
                    friendId: dmFriend.id,
                    friendName: dmFriend.name || thread.title,
                  });
                }}
                className={cn(
                  "tp-press flex w-full items-start gap-2.5 rounded-[9px] border-0 px-2 py-2 text-left outline-none transition-colors",
                  dmFriend.status === "online"
                    ? "cursor-pointer bg-transparent hover:bg-[var(--bg-hover)]"
                    : "cursor-not-allowed bg-transparent opacity-55",
                )}
              >
                <span
                  className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px]"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-primary)",
                  }}
                >
                  <Monitor size={13} strokeWidth={1.9} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[12px] font-medium text-[var(--ink-primary)]">
                    远程控制 TA 的电脑
                  </span>
                  <span className="text-[10.5px] leading-[1.35] text-[var(--ink-tertiary)]">
                    {dmFriend.status === "online"
                      ? "查看并操控对方桌面屏幕（需对方授权）"
                      : "好友当前离线，上线后可发起"}
                  </span>
                </span>
              </button>

              <div
                className="my-1 h-[0.5px] w-full shrink-0"
                style={{ background: "var(--edge-hairline)" }}
              />

              <div className="flex items-center justify-between px-2 py-0.5">
                <span className="text-[10.5px] font-medium text-[var(--ink-muted)]">
                  远程调试 TA 的 Bot
                </span>
                {dmFriendBots.length > 0 ? (
                  <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
                    {dmFriendBots.length} 个
                  </span>
                ) : null}
              </div>

              {dmFriendBots.length === 0 ? (
                <div className="px-2 py-2 text-[11px] text-[var(--ink-muted)]">
                  暂未发现 {dmFriend.name} 共享的 Bot
                </div>
              ) : (
                <div className="flex max-h-[210px] flex-col gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {dmFriendBots.map((bot) => {
                    const isBusy = Boolean(bot.busy || isActiveBotTurnPhase(bot.turnPhase));
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        onMouseDown={(e) => {
                          if (composerActive) e.preventDefault();
                        }}
                        onClick={() => {
                          setRemoteCollabPopover(null);
                          setRemoteDebugBot(bot);
                        }}
                        className="tp-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 bg-transparent px-2 py-1.5 text-left outline-none transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <BotAvatar bot={bot} size={22} title={null} />
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                              {bot.name}
                            </span>
                            <span className="flex items-center gap-1 truncate text-[10.5px] text-[var(--ink-tertiary)]">
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{
                                  background: isBusy ? "var(--status-online)" : "var(--ink-muted)",
                                }}
                              />
                              <span className="truncate">
                                {isBusy ? "运行中" : "待命"} · {formatModelLabel(bot.model)}
                              </span>
                            </span>
                          </span>
                        </span>
                        <span
                          className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <Terminal size={10.5} strokeWidth={2} />
                          <span>调试</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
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

      {/* Remote Friend Bot P2P Terminal & Stop Modal */}
      <RemoteBotDebugModal
        bot={remoteDebugBot}
        open={Boolean(remoteDebugBot)}
        onClose={() => setRemoteDebugBot(null)}
      />
    </>
  );
}
