import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  getNativeEffortOptions,
  normalizeDesignFirstMode,
  type ActionCardPayload,
  type AppBootstrapSnapshot,
  type Bot,
  type ChatAttachment,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
  type EngineAccountStatus,
  type FileContextCapsule,
  type Group,
  type GroupRecipientRouting,
  type Message,
  type MessageReaction,
  type ReviewDiffItem,
  type RhythmDesignFirst,
  type ServerEvent,
  type SkillSharePayload,
  type ThreadSummary,
  type WorkflowExecutionMode,
  type WorkflowTopMode,
} from "@3pace/shared";
import { BotAvatar, GroupAvatar, PersonAvatar, botInk } from "@3pace/ui";
import {
  AlertCircle,
  ArrowLeft,
  AtSign,
  Check,
  ChevronDown,
  Copy,
  Forward,
  GitBranch,
  Globe,
  Layers,
  MessageSquare,
  Repeat,
  Search,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import {
  appendAuthTokenToUrl,
  getAuthHeaders,
  resolveAuthedMediaUrl,
  type MobileApiClient,
  type MobilePermissionMode,
} from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { formatShortTime } from "../format.ts";
import {
  BrandLogoIcon,
  buildUnifiedBrandGroups,
  engineToBrand,
  type UnifiedBrandId,
} from "../lib/brandModels.tsx";
import { speakMessage, stopSpeaking, subscribeTts } from "../lib/tts.ts";
import {
  formatBotPhaseWithActivity,
  getBotTurnPhaseDotColor,
  getBotTurnPhaseLabel,
  isBotTurnActive,
} from "../lib/botTurnPhase.ts";
import {
  ChatComposerBar,
  type ExternalMentionInsert,
  type MentionCandidate,
  type MobileComposerWorkMode,
  type StagedComposerShare,
} from "./ChatComposerBar.tsx";
import { ChatInspectorSheet } from "./ChatInspectorSheet.tsx";
import {
  ChatMessageItem,
  MobileLiveStepsChecklist,
  formatLiveElapsedZh,
  type InlineMentionMember,
  type LiveStepItem,
} from "./ChatMessageItem.tsx";
import { MobileFilePreviewSheet, type MobileFilePreviewTarget } from "./MobileFilePreviewSheet.tsx";
import {
  buildMessageForwardSource,
  MobileForwardSheet,
  type ForwardSourcePayload,
} from "./MobileForwardSheet.tsx";
import { MobileRemoteBotDebugSheet } from "./MobileRemoteBotDebugSheet.tsx";
import { MobileWorkflowNetSheet } from "./MobileWorkflowNetSheet.tsx";
import { MobileBrowserScreenSheet, type LiveBrowserDriver } from "./MobileBrowserScreenSheet.tsx";
import { MobileBotProfileSheet, MobileFriendProfileSheet } from "../components/MobileBotProfileSheet.tsx";

interface LiveMobileStream {
  messageId: string;
  botId: string;
  text: string;
  startedAt: number;
}

type AbstractExecutionEffort = "auto" | "low" | "medium" | "high" | "max";

const EXECUTION_EFFORT_OPTIONS: ReadonlyArray<{
  value: AbstractExecutionEffort;
  label: string;
}> = [
  { value: "auto", label: "自动" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "最高" },
];

const DESIGN_FIRST_OPTIONS: ReadonlyArray<{
  value: RhythmDesignFirst;
  label: string;
}> = [
  { value: "auto", label: "自动" },
  { value: "off", label: "直接干" },
  { value: "self_design", label: "自主想透再干" },
  { value: "align_first", label: "先拍板再干" },
];

function readSavedGroupRouting(groupId: string): GroupRecipientRouting | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`3pace_group_routing_${groupId}`);
    if (!raw) return null;
    if (raw === "mention_only" || raw === "by_member" || raw === "auto" || raw.startsWith("model:")) {
      return raw as GroupRecipientRouting;
    }
    return null;
  } catch {
    return null;
  }
}

function writeSavedGroupRouting(groupId: string, value: GroupRecipientRouting): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`3pace_group_routing_${groupId}`, value);
  } catch {
    // Ignore storage errors
  }
}

const PERMISSION_MODE_OPTIONS: ReadonlyArray<{
  value: MobilePermissionMode;
  label: string;
  description: string;
  Icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
}> = [
  {
    value: "discuss",
    label: "讨论模式",
    description: "只读聊方案，成熟后出工作流卡",
    Icon: MessageSquare,
  },
  {
    value: "review_each",
    label: "每步必审",
    description: "每次非只读操作都需批准",
    Icon: ShieldAlert,
  },
  {
    value: "default",
    label: "默认",
    description: "常规自动跑，敏感操作询问",
    Icon: Shield,
  },
  {
    value: "full_auto",
    label: "完全放行",
    description: "全部操作直接放行",
    Icon: Zap,
  },
];

function readSavedPermissionMode(threadId: string): MobilePermissionMode | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`3pace.thread.permissionMode.${threadId}`);
    if (raw === "discuss" || raw === "review_each" || raw === "default" || raw === "full_auto") {
      return raw;
    }
    if (raw === "approval") {
      return "default";
    }
    return null;
  } catch {
    return null;
  }
}

function writeSavedPermissionMode(threadId: string, mode: MobilePermissionMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`3pace.thread.permissionMode.${threadId}`, mode);
  } catch {
    // Ignore storage errors
  }
}

function resolveAuthedAvatarUrl(raw: string | null | undefined, base: string): string | null {
  return resolveAuthedMediaUrl(raw, base);
}

const STALE_TASK_IDLE_MS = 30 * 60 * 1000;
const DEFAULT_VISIBLE_WINDOW_COUNT = 45;
const WINDOW_EXPAND_STEP = 40;

export interface ChatDetailScreenProps {
  thread: ThreadSummary;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  cachedEngines?: EngineAccountStatus[];
  isOffline?: boolean;
  localMessages: Message[];
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  installedSkillOverrides: Record<string, boolean>;
  diffStatusOverrides: Record<string, ReviewDiffItem["status"]>;
  pinnedOverride?: boolean;
  mutedOverride?: boolean;
  onTogglePinnedLocal?: (threadId: string, pinned: boolean) => void;
  onToggleMutedLocal?: (threadId: string, muted: boolean) => void;
  onOpenThread?: (threadId: string) => void;
  onAppendLocalMessage: (msg: Message) => void;
  onResolveCardLocal: (cardId: string, status: Exclude<ActionCardPayload["status"], "pending">) => void;
  onInstallSkillLocal: (skillId: string) => void;
  onUpdateDiffLocal: (diffId: string, status: ReviewDiffItem["status"]) => void;
  onOpenDoc: (docId: string) => void;
  onOpenLocalFile: (filePath: string, title: string) => void;
  pendingComposerShare?: StagedComposerShare | null;
  onConsumeComposerShare?: (seq: number) => void;
  onBack: () => void;
  inline?: boolean;
  headerLeftAccessory?: React.ReactNode;
}

export function ChatDetailScreen({
  thread,
  snapshot,
  api,
  cachedEngines,
  isOffline = false,
  localMessages,
  cardStatusOverrides,
  installedSkillOverrides,
  diffStatusOverrides,
  pinnedOverride,
  mutedOverride,
  onTogglePinnedLocal,
  onToggleMutedLocal,
  onOpenThread,
  onAppendLocalMessage,
  onResolveCardLocal,
  onInstallSkillLocal,
  onUpdateDiffLocal,
  onOpenDoc,
  onOpenLocalFile: _onOpenLocalFile,
  pendingComposerShare = null,
  onConsumeComposerShare,
  onBack,
  inline = false,
  headerLeftAccessory,
}: ChatDetailScreenProps) {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [composerPickerOpen, setComposerPickerOpen] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [pinnedMessageIds, setPinnedMessageIds] = useState<Record<string, boolean>>({});
  const [reactionOverrides, setReactionOverrides] = useState<Record<string, MessageReaction[]>>({});
  const [streamsByMsgId, setStreamsByMsgId] = useState<Record<string, LiveMobileStream>>({});
  const [stopping, setStopping] = useState(false);
  const [selectedHeaderBotId, setSelectedHeaderBotId] = useState<string | null>(null);
  const [headerBotsExpanded, setHeaderBotsExpanded] = useState(false);
  const [profileBotId, setProfileBotId] = useState<string | null>(null);
  const [profileFriendId, setProfileFriendId] = useState<string | null>(null);
  const [externalMentionInsert, setExternalMentionInsert] = useState<ExternalMentionInsert | null>(null);
  const [insertMentionSignal, setInsertMentionSignal] = useState<{ name: string; nonce: number } | null>(null);
  const [peerTyping, setPeerTyping] = useState<{ userId: string; userName: string; expiresAt: number } | null>(null);
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const [workMode, setWorkMode] = useState<MobileComposerWorkMode>("chat");
  const [clearedAfterTs, setClearedAfterTs] = useState<number>(0);
  const [hydratedMessages, setHydratedMessages] = useState<Message[]>([]);
  const hydratedThreadIdRef = useRef<string | null>(null);
  const [localEngines, setLocalEngines] = useState<EngineAccountStatus[]>([]);
  const engines = cachedEngines && cachedEngines.length > 0 ? cachedEngines : localEngines;
  const [modeSheet, setModeSheet] = useState<"workflow" | "mention" | "preset" | "slash" | null>(null);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [clearDraftSignal, setClearDraftSignal] = useState(0);
  const [activePresetOverride, setActivePresetOverride] = useState<string | null>(null);
  const [modelBrandTab, setModelBrandTab] = useState<UnifiedBrandId | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [botEffortOverrides, setBotEffortOverrides] = useState<Record<string, Bot["effortLevel"]>>({});
  const [localGroupRouting, setLocalGroupRouting] = useState<GroupRecipientRouting | null>(null);
  const [workflowTab, setWorkflowTab] = useState<WorkflowTopMode>("none");
  const [workflowNetSheetOpen, setWorkflowNetSheetOpen] = useState(false);
  const [browserSheetOpen, setBrowserSheetOpen] = useState(false);
  const [liveBrowserBanner, setLiveBrowserBanner] = useState<{
    active: boolean;
    driver: LiveBrowserDriver;
    title?: string;
    url?: string;
  } | null>(null);
  const [remoteDebugBot, setRemoteDebugBot] = useState<Bot | null>(null);
  const [greenlighting, setGreenlighting] = useState(false);
  const [localApprovalPolicy, setLocalApprovalPolicy] = useState<"auto_internal" | "strict" | null>(null);
  const [localDiscussionOverride, setLocalDiscussionOverride] = useState<DiscussionChannelState | null>(null);
  const [permissionMode, setPermissionMode] = useState<MobilePermissionMode>(
    () => readSavedPermissionMode(thread.id) ?? "default",
  );
  const [permissionSheetOpen, setPermissionSheetOpen] = useState(false);
  const [executionEffort, setExecutionEffort] = useState<AbstractExecutionEffort>("auto");
  const [designFirstMode, setDesignFirstMode] = useState<RhythmDesignFirst>("auto");
  const lastSentGuardRef = useRef<{ sig: string; at: number } | null>(null);
  const [previewTarget, setPreviewTarget] = useState<MobileFilePreviewTarget | null>(null);
  const [forwardSource, setForwardSource] = useState<ForwardSourcePayload | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedMsgIds, setSelectedMsgIds] = useState<Set<string>>(() => new Set());
  const [batchForwardMode, setBatchForwardMode] = useState<"separate" | "merged" | null>(null);
  const [batchForwardQuery, setBatchForwardQuery] = useState("");
  const [batchForwardFilter, setBatchForwardFilter] = useState<"all" | "friend_dm" | "group" | "bot_dm">("all");
  const [batchForwardSendingId, setBatchForwardSendingId] = useState<string | null>(null);
  const [batchForwardSentIds, setBatchForwardSentIds] = useState<Record<string, boolean>>({});
  const [batchForwardError, setBatchForwardError] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchToast, setBatchToast] = useState<string | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const batchToastTimerRef = useRef<number | null>(null);
  const lastMarkedReadKeyRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const streamContentRef = useRef<HTMLDivElement | null>(null);
  const topNavRef = useRef<HTMLDivElement | null>(null);
  const bottomDockRef = useRef<HTMLDivElement | null>(null);
  const userScrolledUpRef = useRef(false);
  const prevMsgCountRef = useRef(0);
  const [visibleWindowCount, setVisibleWindowCount] = useState(DEFAULT_VISIBLE_WINDOW_COUNT);
  const pendingScrollAnchorRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null);
  const expandingWindowRef = useRef(false);

  // Close top-bar drawer or composer drawer on outside tap (zero full-screen mask!)
  useEffect(() => {
    if (!peerTyping) return;
    const remaining = peerTyping.expiresAt - Date.now();
    if (remaining <= 0) {
      setPeerTyping(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setPeerTyping((prev) => (prev && prev.expiresAt <= Date.now() ? null : prev));
    }, remaining + 50);
    return () => window.clearTimeout(timer);
  }, [peerTyping]);

  // Keyboard Open/Close Scroll Reset via visualViewport
  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;
    let prevHeight = vv.height;
    let wasNearBottomBeforeKeyboard = true;
    let settleTimer: number | null = null;

    const isNearBottom = () => {
      const el = scrollRef.current;
      if (!el) return true;
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      return distFromBottom < 120;
    };

    const pinToBottom = () => {
      const el = scrollRef.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
      userScrolledUpRef.current = false;
    };

    const handleViewportChange = () => {
      const nextHeight = vv.height;
      const delta = nextHeight - prevHeight;
      if (delta < -60) {
        wasNearBottomBeforeKeyboard = isNearBottom();
      }
      if (delta > 60) {
        window.scrollTo(0, 0);
        if (wasNearBottomBeforeKeyboard) {
          requestAnimationFrame(() => {
            pinToBottom();
          });
          if (settleTimer !== null) window.clearTimeout(settleTimer);
          settleTimer = window.setTimeout(() => {
            settleTimer = null;
            window.scrollTo(0, 0);
            pinToBottom();
          }, 80);
        }
      }
      prevHeight = nextHeight;
    };

    vv.addEventListener("resize", handleViewportChange);
    vv.addEventListener("scroll", handleViewportChange);
    return () => {
      vv.removeEventListener("resize", handleViewportChange);
      vv.removeEventListener("scroll", handleViewportChange);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
    };
  }, []);

  useEffect(() => {
    if (!selectedHeaderBotId && !modeSheet) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (selectedHeaderBotId && topNavRef.current && !topNavRef.current.contains(target)) {
        setSelectedHeaderBotId(null);
      }
      if (modeSheet && bottomDockRef.current && !bottomDockRef.current.contains(target)) {
        setModeSheet(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [selectedHeaderBotId, modeSheet]);

  useEffect(() => {
    if (cachedEngines && cachedEngines.length > 0) return;
    void api.fetchEngines().then(setLocalEngines).catch(() => {});
  }, [api, cachedEngines]);

  const unifiedBrands = useMemo(() => buildUnifiedBrandGroups(engines), [engines]);
  const primaryCatalogBrands = useMemo(
    () =>
      buildUnifiedBrandGroups(engines, { includeDisconnected: true }).filter((g) =>
        g.brand === "chatgpt" || g.brand === "claude" || g.brand === "gemini" || g.brand === "grok",
      ),
    [engines],
  );

  // Auto-mark active thread read whenever new messages arrive while viewing this chat
  useEffect(() => {
    if (!thread.id || (thread.unreadCount ?? 0) <= 0) return;
    if (typeof document !== "undefined" && document.hidden) return;
    void api.updateThreadFlags(thread.id, { markRead: true });
  }, [api, thread.id, thread.unreadCount]);

  const localActorIds = useMemo(
    () => new Set([snapshot.me.id, snapshot.me.irohNodeId].filter((v): v is string => Boolean(v))),
    [snapshot.me.id, snapshot.me.irohNodeId],
  );

  const normalizedApiBase = useMemo(() => api.baseUrl.replace(/\/+$/, ""), [api.baseUrl]);

  const botMap = useMemo(() => {
    return new Map<string, Bot>(
      snapshot.bots.map((b) => {
        const avatarShape = b.avatarShape?.trim() || undefined;
        const avatarColor = b.avatarColor?.trim() || undefined;
        const avatarUrl = resolveAuthedAvatarUrl(b.avatarUrl, normalizedApiBase);
        return [
          b.id,
          {
            ...b,
            avatarShape,
            avatarColor,
            avatarUrl,
          },
        ];
      }),
    );
  }, [snapshot.bots, normalizedApiBase]);

  useEffect(() => {
    if (selectedHeaderBotId) {
      const b = botMap.get(selectedHeaderBotId);
      setModelBrandTab(b?.engine ? engineToBrand(b.engine) : null);
    }
  }, [selectedHeaderBotId, botMap]);

  const handleSlashQueryChange = React.useCallback((query: string | null) => {
    setSlashQuery(query);
    if (query !== null) {
      setModeSheet("slash");
    } else {
      setModeSheet((prev) => (prev === "slash" ? null : prev));
    }
  }, []);
  const targetBot = thread.kind === "bot_dm" ? botMap.get(thread.targetId) : undefined;
  const targetFriend = useMemo(
    () => (thread.kind === "friend_dm" ? snapshot.friends.find((f) => f.id === thread.targetId) : undefined),
    [snapshot.friends, thread.kind, thread.targetId],
  );
  const targetGroup = useMemo(
    () =>
      thread.kind === "group"
        ? snapshot.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id)
        : undefined,
    [snapshot.groups, thread.id, thread.kind, thread.targetId],
  );

  useEffect(() => {
    if (!targetGroup) {
      setLocalGroupRouting(null);
      setLocalDiscussionOverride(null);
      setWorkflowTab("none");
      return;
    }
    setLocalGroupRouting(readSavedGroupRouting(targetGroup.id));
    setLocalDiscussionOverride(null);
    const explicitTopMode = targetGroup.workflowTopMode;
    if (explicitTopMode === "none" || explicitTopMode === "discuss" || explicitTopMode === "execute") {
      setWorkflowTab(explicitTopMode);
    } else {
      const hasActiveRhythm = Boolean(targetGroup.activeRhythmId);
      const discussionEnabled = targetGroup.discussionState?.enabled === true;
      setWorkflowTab(hasActiveRhythm ? "execute" : discussionEnabled ? "discuss" : "none");
    }
  }, [targetGroup?.id, targetGroup?.workflowTopMode]);

  const effectiveGroupRouting = useMemo<GroupRecipientRouting>(() => {
    if (!targetGroup) return "by_member";
    if (localGroupRouting) return localGroupRouting;
    if ((targetGroup.memberFriendIds?.length ?? 0) > 0) return "mention_only";
    return targetGroup.recipientRouting ?? "by_member";
  }, [targetGroup, localGroupRouting]);

  useEffect(() => {
    const saved = readSavedPermissionMode(thread.id);
    if (saved) {
      setPermissionMode(saved);
    } else if (targetGroup?.discussionState?.enabled === true || targetGroup?.workflowTopMode === "discuss") {
      setPermissionMode("discuss");
    } else {
      setPermissionMode("default");
    }
  }, [thread.id, targetGroup?.id]);

  const effectiveDiscussionState = useMemo<DiscussionChannelState>(() => {
    const raw = localDiscussionOverride ?? targetGroup?.discussionState;
    const enabled = permissionMode === "discuss";
    return {
      enabled,
      style: "free",
      oneShotWriteUnlocked: enabled ? Boolean(raw?.oneShotWriteUnlocked) : false,
      unlockedAt: enabled ? (raw?.unlockedAt ?? null) : null,
    };
  }, [localDiscussionOverride, targetGroup, permissionMode]);

  const handleSelectPermissionMode = (nextMode: MobilePermissionMode) => {
    setPermissionMode(nextMode);
    writeSavedPermissionMode(thread.id, nextMode);
    const enabled = nextMode === "discuss";
    const nextState: DiscussionChannelState = {
      enabled,
      style: "free",
      oneShotWriteUnlocked: false,
      unlockedAt: null,
    };
    const nextTopMode: WorkflowTopMode = enabled
      ? "discuss"
      : targetGroup?.activeRhythmId
        ? "execute"
        : "none";
    setWorkflowTab(nextTopMode);
    setLocalDiscussionOverride(nextState);
    if (targetGroup) {
      const nextPolicy: "auto_internal" | "strict" =
        nextMode === "full_auto" || nextMode === "default" ? "auto_internal" : "strict";
      setLocalApprovalPolicy(nextPolicy);
      void api.updateGroupMembers(targetGroup.id, {
        workflowTopMode: nextTopMode,
        discussionState: nextState,
        approvalPolicy: nextPolicy,
      });
    }
  };

  const handleGreenlight = async (autoExecute = false) => {
    if (greenlighting || isRemovedByPeer || isOffline) return;
    setGreenlighting(true);
    try {
      const res = await api.greenlightThread(thread.id, { autoTrigger: autoExecute });
      if (res.ok) {
        const unlockedState: DiscussionChannelState = res.discussionState ?? {
          enabled: true,
          style: "free",
          oneShotWriteUnlocked: true,
          unlockedAt: Date.now(),
        };
        setLocalDiscussionOverride(unlockedState);
        if (autoExecute) {
          const promptText = res.prompt?.trim() || "按已确认的方案开工执行吧";
          const now = Date.now();
          const clientMsgId = `local-${now}-${Math.random().toString(36).slice(2, 6)}`;
          onAppendLocalMessage({
            id: clientMsgId,
            threadId: thread.id,
            role: "user",
            senderUserId: snapshot.me.id,
            senderName: snapshot.me.name,
            kind: "text",
            text: promptText,
            createdAt: now,
          });
          requestAnimationFrame(() => {
            scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
          });
          await api.sendMessage(thread.id, promptText, null, undefined, {
            clientMsgId,
            workMode,
            permissionMode,
            ...(targetGroup ? { recipientRouting: effectiveGroupRouting, workflowTopMode: workflowTab } : {}),
            discussion: unlockedState,
            ...(loopEnabled ? { loopEnabled: true, loopMaxRounds } : { loopEnabled: false }),
          });
          setLocalDiscussionOverride({
            enabled: true,
            style: "free",
            oneShotWriteUnlocked: false,
            unlockedAt: null,
          });
          showBatchToast("已开工 · 本轮放行写入");
        } else {
          showBatchToast("已确认开工 · 本轮放行写入");
        }
      } else {
        showBatchToast("放行失败，请检查宿主机连接");
      }
    } finally {
      setGreenlighting(false);
    }
  };
  const groupBots = useMemo(
    () => (targetGroup ? targetGroup.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b)) : []),
    [targetGroup, botMap],
  );

  const headerBots = useMemo(() => {
    if (targetGroup) return groupBots;
    if (targetBot) return [targetBot];
    return [];
  }, [targetGroup, groupBots, targetBot]);

  const selectedHeaderBot = useMemo(
    () => (selectedHeaderBotId ? botMap.get(selectedHeaderBotId) ?? null : null),
    [selectedHeaderBotId, botMap],
  );

  const activeRecipientBot = useMemo<Bot | null>(() => {
    if (thread.kind === "friend_dm") return null;
    if (thread.kind === "bot_dm") return targetBot ?? null;
    if (targetGroup) {
      return groupBots[0] ?? null;
    }
    return null;
  }, [thread.kind, targetBot, targetGroup, groupBots]);

  const isRemovedGroup = Boolean(targetGroup?.removedByPeer);
  const isRemovedFriend = Boolean(targetFriend?.removedByPeer);
  const isRemovedByPeer = isRemovedGroup || isRemovedFriend;

  const [loopEnabled, setLoopEnabled] = useState<boolean>(
    () => targetGroup?.loopEnabled ?? thread.loopEnabled ?? false,
  );
  const [loopMaxRounds, setLoopMaxRounds] = useState<number | null>(() => {
    if (targetGroup && targetGroup.loopMaxRounds !== undefined) return targetGroup.loopMaxRounds;
    if (thread.loopMaxRounds !== undefined) return thread.loopMaxRounds;
    return 10;
  });

  useEffect(() => {
    setLoopEnabled(targetGroup?.loopEnabled ?? thread.loopEnabled ?? false);
  }, [thread.id, thread.loopEnabled, targetGroup?.loopEnabled]);

  useEffect(() => {
    if (targetGroup && targetGroup.loopMaxRounds !== undefined) {
      setLoopMaxRounds(targetGroup.loopMaxRounds);
    } else if (thread.loopMaxRounds !== undefined) {
      setLoopMaxRounds(thread.loopMaxRounds);
    } else {
      setLoopMaxRounds(10);
    }
  }, [thread.id, thread.loopMaxRounds, targetGroup?.loopMaxRounds]);

  const handleToggleLoop = (nextEnabled: boolean) => {
    setLoopEnabled(nextEnabled);
    if (targetGroup) {
      void api.updateGroupMembers(targetGroup.id, {
        loopEnabled: nextEnabled,
        loopMaxRounds,
      });
    }
    void api.updateThreadFlags(thread.id, {
      loopEnabled: nextEnabled,
      loopMaxRounds,
    });
  };

  const handleSelectLoopMaxRounds = (nextMaxRounds: number | null) => {
    setLoopMaxRounds(nextMaxRounds);
    if (targetGroup) {
      void api.updateGroupMembers(targetGroup.id, {
        loopEnabled,
        loopMaxRounds: nextMaxRounds,
      });
    }
    void api.updateThreadFlags(thread.id, {
      loopEnabled,
      loopMaxRounds: nextMaxRounds,
    });
  };

  const handleJumpToMessage = (messageId: string) => {
    setInspectorOpen(false);
    const scrollToTarget = (allowExpand: boolean) => {
      const container = scrollRef.current;
      if (!container) return;
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(messageId)
          : messageId.replace(/["\\]/g, "\\$&");
      const targetEl = container.querySelector(`[data-message-id="${escaped}"]`);
      if (targetEl instanceof HTMLElement) {
        userScrolledUpRef.current = true;
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
        setHighlightedMsgId(null);
        requestAnimationFrame(() => {
          setHighlightedMsgId(messageId);
          if (highlightTimerRef.current !== null) {
            window.clearTimeout(highlightTimerRef.current);
          }
          highlightTimerRef.current = window.setTimeout(() => {
            setHighlightedMsgId(null);
            highlightTimerRef.current = null;
          }, 1500);
        });
      } else if (allowExpand) {
        setVisibleWindowCount((prev) => Math.max(prev, 10_000));
        window.setTimeout(() => scrollToTarget(false), 80);
      }
    };
    window.setTimeout(() => scrollToTarget(true), 60);
  };

  useEffect(() => {
    setSelectedHeaderBotId(null);
    setHeaderBotsExpanded(false);
    setProfileBotId(null);
    setProfileFriendId(null);
    setRemoteDebugBot(null);
    setBrowserSheetOpen(false);
    setLiveBrowserBanner(null);
    setLocalDiscussionOverride(null);
    setPermissionSheetOpen(false);
    setReplyingTo(null);
    setClearedAfterTs(0);
    setHydratedMessages([]);
    hydratedThreadIdRef.current = null;
    setReactionOverrides({});
    setMultiSelectMode(false);
    setSelectedMsgIds(new Set());
    setBatchForwardMode(null);
    setBatchForwardSentIds({});
    setBatchForwardError(null);
    lastMarkedReadKeyRef.current = null;
    setVisibleWindowCount(DEFAULT_VISIBLE_WINDOW_COUNT);
    pendingScrollAnchorRef.current = null;
    expandingWindowRef.current = false;
  }, [thread.id]);

  useEffect(() => {
    return () => {
      if (batchToastTimerRef.current !== null) {
        window.clearTimeout(batchToastTimerRef.current);
      }
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const showBatchToast = (msg: string) => {
    setBatchToast(msg);
    if (batchToastTimerRef.current !== null) {
      window.clearTimeout(batchToastTimerRef.current);
    }
    batchToastTimerRef.current = window.setTimeout(() => {
      setBatchToast(null);
      batchToastTimerRef.current = null;
    }, 2000);
  };

  useEffect(() => {
    const unsub = subscribeTts(setSpeakingMessageId);
    return () => {
      unsub();
      stopSpeaking();
    };
  }, [thread.id]);

  // Poll live AI browser / handoff status for the current room to show the floating banner pill
  useEffect(() => {
    if (isOffline || thread.kind === "friend_dm") {
      setLiveBrowserBanner(null);
      return;
    }
    let cancelled = false;
    const poll = async () => {
      try {
        const [handoffRes, browserRes] = await Promise.all([
          fetch(api.buildAuthedUrl(`/api/browser/handoff/status?roomId=${encodeURIComponent(thread.id)}`), {
            headers: getAuthHeaders(),
          })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
          api.browserStatus(thread.id).catch(() => null),
        ]);
        if (cancelled) return;
        const hStatus = (handoffRes as { status?: { driver?: LiveBrowserDriver } | null } | null)?.status ?? null;
        if (hStatus?.driver === "human") {
          setLiveBrowserBanner({
            active: true,
            driver: "human",
            title: browserRes?.title,
            url: browserRes?.url,
          });
          return;
        }
        if (
          hStatus?.driver === "ai" ||
          (browserRes?.running && (browserRes.activeBotName || browserRes.lastAiAction))
        ) {
          setLiveBrowserBanner({
            active: true,
            driver: "ai",
            title: browserRes?.title,
            url: browserRes?.url,
          });
          return;
        }
        setLiveBrowserBanner(null);
      } catch {
        // ignore transient network errors
      }
    };

    void poll();
    if (browserSheetOpen) {
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) {
        void poll();
      }
    }, 2600);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [api, thread.id, thread.kind, isOffline, browserSheetOpen]);

  useEffect(() => {
    setStreamsByMsgId({});
    setPeerTyping(null);
    if (typeof EventSource === "undefined") return;
    const eventsUrl = appendAuthTokenToUrl(`${api.baseUrl.replace(/\/+$/, "")}/api/events`);
    const BACKOFF_MS = [1000, 2000, 4000, 8000, 10000];
    let disposed = false;
    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let retryAttempt = 0;
    let lastSseActivityAt = Date.now();
    let hiddenSinceAt: number | null = null;

    const handleRaw = (raw: string) => {
      try {
        const ev = JSON.parse(raw) as ServerEvent;
        if (!ev || typeof ev !== "object" || !("type" in ev)) return;
        if (ev.type === "stream_delta" && ev.threadId === thread.id) {
          setStreamsByMsgId((prev) => {
            const existing = prev[ev.messageId];
            return {
              ...prev,
              [ev.messageId]: {
                messageId: ev.messageId,
                botId: ev.botId,
                text: `${existing?.text ?? ""}${ev.delta}`,
                startedAt: existing?.startedAt ?? ev.at,
              },
            };
          });
        } else if (ev.type === "stream_done" && ev.threadId === thread.id) {
          setStreamsByMsgId((prev) => {
            if (!(ev.messageId in prev)) return prev;
            const next = { ...prev };
            delete next[ev.messageId];
            return next;
          });
        } else if ((ev as { type?: string }).type === "peer_typing") {
          const typingEv = ev as unknown as {
            threadId?: string;
            userId?: string;
            userName?: string;
            expiresAt?: number;
          };
          if (
            typingEv.threadId === thread.id &&
            typingEv.userName &&
            (!typingEv.userId || !localActorIds.has(typingEv.userId))
          ) {
            setPeerTyping({
              userId: typingEv.userId ?? "",
              userName: typingEv.userName,
              expiresAt: typeof typingEv.expiresAt === "number" ? typingEv.expiresAt : Date.now() + 3500,
            });
          }
        }
      } catch {
        // Ignore heartbeat frames
      }
    };

    const closeEs = () => {
      if (es) {
        try {
          es.close();
        } catch {
          // ignore
        }
        es = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed || retryTimer !== null) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const delay = BACKOFF_MS[Math.min(retryAttempt, BACKOFF_MS.length - 1)] ?? 10000;
      retryAttempt = Math.min(retryAttempt + 1, BACKOFF_MS.length - 1);
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        if (!disposed) connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      closeEs();
      lastSseActivityAt = Date.now();
      const nextEs = new EventSource(eventsUrl);
      nextEs.onopen = () => {
        lastSseActivityAt = Date.now();
        retryAttempt = 0;
      };
      nextEs.onmessage = (e) => {
        lastSseActivityAt = Date.now();
        handleRaw(e.data);
      };
      nextEs.addEventListener("ping", () => {
        lastSseActivityAt = Date.now();
        retryAttempt = 0;
      });
      for (const evtName of ["stream_delta", "stream_done", "peer_typing"]) {
        nextEs.addEventListener(evtName, (e) => {
          lastSseActivityAt = Date.now();
          handleRaw((e as MessageEvent<string>).data);
        });
      }
      nextEs.onerror = () => {
        if (disposed) return;
        closeEs();
        scheduleReconnect();
      };
      es = nextEs;
    };

    connect();

    const watchdogTimer = window.setInterval(() => {
      if (disposed) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (Date.now() - lastSseActivityAt > 26_000) {
        retryAttempt = 0;
        closeEs();
        connect();
      }
    }, 8_000);

    let lastResumeAt = 0;
    const handleForeground = () => {
      if (disposed) return;
      const now = Date.now();
      if (now - lastResumeAt < 350) return;
      lastResumeAt = now;
      const wasHiddenMs = hiddenSinceAt ? now - hiddenSinceAt : 0;
      hiddenSinceAt = null;
      if (
        wasHiddenMs > 3000 ||
        now - lastSseActivityAt > 18_000 ||
        !es ||
        es.readyState !== EventSource.OPEN
      ) {
        retryAttempt = 0;
        closeEs();
        connect();
      }
    };

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        hiddenSinceAt = Date.now();
        return;
      }
      handleForeground();
    };

    const onResume = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      handleForeground();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    window.addEventListener("pageshow", onResume);
    window.addEventListener("online", onResume);
    window.addEventListener("focus", onResume);
    window.addEventListener("3pace:native-foreground", onResume);

    return () => {
      disposed = true;
      window.clearInterval(watchdogTimer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      closeEs();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      window.removeEventListener("pageshow", onResume);
      window.removeEventListener("online", onResume);
      window.removeEventListener("focus", onResume);
      window.removeEventListener("3pace:native-foreground", onResume);
    };
  }, [api.baseUrl, thread.id]);

  const activeStreams = useMemo(() => Object.values(streamsByMsgId), [streamsByMsgId]);
  const streamingBotIds = useMemo(() => new Set(activeStreams.map((s) => s.botId)), [activeStreams]);

  const localThreadIds = useMemo(
    () => new Set(snapshot.threads.map((t) => t.id)),
    [snapshot.threads],
  );

  const assistantBotId = snapshot.me.assistantBotId;

  const isBusyElsewhere = useCallback(
    (b: Bot): boolean => {
      if (assistantBotId && b.id === assistantBotId) return false;
      if (!isBotTurnActive(b)) return false;
      if (!b.activeThreadId) return false;
      if (b.activeThreadId === thread.id) return false;
      if (targetGroup && (b.activeThreadId === targetGroup.id || b.activeThreadId === targetGroup.threadId)) {
        return false;
      }
      if (b.isRemoteFriendBot === true && !localThreadIds.has(b.activeThreadId)) {
        return false;
      }
      return true;
    },
    [assistantBotId, thread.id, targetGroup, localThreadIds],
  );

  const busyBots = useMemo(() => {
    const matchesThisThread = (b: Bot) => {
      if (!isBotTurnActive(b)) return false;
      if (!b.activeThreadId || b.activeThreadId === thread.id) return true;
      if (targetGroup && (b.activeThreadId === targetGroup.id || b.activeThreadId === targetGroup.threadId)) {
        return true;
      }
      if (b.isRemoteFriendBot === true && !localThreadIds.has(b.activeThreadId)) {
        return true;
      }
      return false;
    };
    if (targetBot) return matchesThisThread(targetBot) ? [targetBot] : [];
    if (targetGroup) {
      return groupBots.filter(matchesThisThread);
    }
    return [];
  }, [groupBots, localThreadIds, targetBot, targetGroup, thread.id]);

  // Reset hydration marker when offline so reconnecting re-fetches latest messages for the open thread
  useEffect(() => {
    if (isOffline) {
      hydratedThreadIdRef.current = null;
    }
  }, [isOffline]);

  // On-demand thread message hydration when slim bootstrap has < 15 messages for this thread
  useEffect(() => {
    if (!thread.id || isOffline) return;
    if (hydratedThreadIdRef.current === thread.id) return;
    const existingCount = (snapshot.messagesByThread[thread.id] ?? []).length;
    if (existingCount >= 15) {
      hydratedThreadIdRef.current = thread.id;
      return;
    }
    hydratedThreadIdRef.current = thread.id;
    let cancelled = false;
    void api.fetchThreadMessages(thread.id, 50).then((fetched) => {
      if (cancelled || fetched.length === 0) return;
      setHydratedMessages(fetched);
    });
    return () => {
      cancelled = true;
    };
    // Intentionally omit snapshot.messagesByThread so hydration only runs once per thread open
  }, [thread.id, api, isOffline]);

  const shownBotMsgIdsRef = useRef<Set<string>>(new Set());
  const [failedSends, setFailedSends] = useState<
    Record<
      string,
      {
        text: string;
        capsule?: FileContextCapsule | null;
        attachments?: ChatAttachment[];
        replyToId?: string | null;
        workMode?: MobileComposerWorkMode;
        loopEnabled?: boolean;
        loopMaxRounds?: number | null;
      }
    >
  >({});
  const [retryingSendIds, setRetryingSendIds] = useState<Set<string>>(() => new Set());

  const messages = useMemo(() => {
    const isHiddenInternal = (m: Message): boolean => {
      const mFlags = m as Message & {
        visibility?: "public" | "internal";
        hiddenDispatch?: boolean;
        internalBotComm?: boolean;
      };
      if (mFlags.visibility === "internal") return true;
      if (mFlags.visibility !== "public") {
        if (mFlags.hiddenDispatch === true || mFlags.internalBotComm === true) return true;
        const trimmed = typeof m.text === "string" ? m.text.trim() : "";
        if (m.role === "system" && /^-\s+\S+（已完成）[:：]/.test(trimmed)) return true;
        if (trimmed.length > 0 && /^@\S+\s+\[工作流「/.test(trimmed)) return true;
      }
      return false;
    };

    const isEmptyBotPlaceholder = (m: Message): boolean => {
      if (m.role !== "bot") return false;
      const raw = m as Message & {
        isRemoteFriend?: boolean;
        senderFriendId?: string | null;
        toolCalls?: unknown[];
        toolTrace?: unknown[];
      };
      if (raw.isRemoteFriend || raw.senderFriendId) return false;
      const hasText = Boolean((m.text || "").trim());
      const hasLiveTaskCard = Boolean(m.liveTaskCard);
      const hasActionCard = Boolean(m.actionCard);
      const hasAttachments = Boolean(m.attachments && m.attachments.length > 0);
      const hasToolCalls =
        (Array.isArray(raw.toolCalls) && raw.toolCalls.length > 0) ||
        (Array.isArray(raw.toolTrace) && raw.toolTrace.length > 0);
      const hasOtherCard = Boolean(
        m.skillShare ||
          m.blindResult ||
          m.interviewSession ||
          (m.workflowSteps?.length ?? 0) > 0,
      );
      return (
        !hasText &&
        !hasLiveTaskCard &&
        !hasActionCard &&
        !hasAttachments &&
        !hasToolCalls &&
        !hasOtherCard
      );
    };

    const snapMsgs = snapshot.messagesByThread[thread.id] ?? [];
    const serverById = new Map<string, Message>();
    for (const m of hydratedMessages) {
      if (m.threadId === thread.id && m.createdAt > clearedAfterTs) {
        serverById.set(m.id, m);
      }
    }
    for (const m of snapMsgs) {
      const existing = serverById.get(m.id);
      if (
        existing?.liveTaskCard &&
        (!m.liveTaskCard || (existing.liveTaskCard.updatedAt ?? 0) > (m.liveTaskCard.updatedAt ?? 0))
      ) {
        serverById.set(m.id, { ...m, liveTaskCard: existing.liveTaskCard });
      } else {
        serverById.set(m.id, m);
      }
    }
    const serverMsgs = Array.from(serverById.values());
    const seen = new Set<string>();
    for (const m of serverMsgs) {
      seen.add(m.id);
      const cmid = (m as Message & { clientMsgId?: string }).clientMsgId;
      if (cmid) seen.add(cmid);
    }
    const claimedServerIds = new Set<string>();
    const extras = localMessages.filter((m) => {
      if (m.createdAt <= clearedAfterTs) return false;
      if (seen.has(m.id)) return false;
      // Fallback 1-to-1 dedupe when a server message arrives without echoing clientMsgId
      if (m.id.startsWith("local-") && m.role === "user") {
        const localText = (m.text ?? "").trim();
        const localAttCount = m.attachments?.length ?? 0;
        const matchedServer = serverMsgs.find(
          (sm) =>
            !claimedServerIds.has(sm.id) &&
            sm.role === "user" &&
            (sm.text ?? "").trim() === localText &&
            (sm.attachments?.length ?? 0) === localAttCount &&
            Math.abs(sm.createdAt - m.createdAt) < 15_000,
        );
        if (matchedServer) {
          claimedServerIds.add(matchedServer.id);
          return false;
        }
      }
      return true;
    });
    const merged = [...serverMsgs, ...extras].map((m) => {
      const live = streamsByMsgId[m.id];
      const overriddenReactions = reactionOverrides[m.id];
      const nextText = live && live.text.length >= m.text.length ? live.text : m.text;
      if (nextText !== m.text || overriddenReactions !== undefined) {
        return {
          ...m,
          text: nextText,
          ...(overriddenReactions !== undefined ? { reactions: overriddenReactions } : {}),
        };
      }
      return m;
    });
    const mergedIds = new Set(merged.map((m) => m.id));
    const streamOrphans: Message[] = activeStreams
      .filter((s) => !mergedIds.has(s.messageId))
      .map((s) => {
        const bot = botMap.get(s.botId);
        return {
          id: s.messageId,
          threadId: thread.id,
          role: "bot",
          senderBotId: s.botId,
          senderName: bot?.name ?? "AI",
          kind: "text",
          text: s.text,
          createdAt: s.startedAt,
        };
      });
    const combined = [...merged, ...streamOrphans]
      .filter((m) => {
        if (isHiddenInternal(m)) return false;
        if (m.role === "bot") {
          if (isEmptyBotPlaceholder(m) && !shownBotMsgIdsRef.current.has(m.id)) {
            return false;
          }
          shownBotMsgIdsRef.current.add(m.id);
        }
        return true;
      })
      .sort((a, b) => a.createdAt - b.createdAt);
    return combined;
  }, [snapshot.messagesByThread, thread.id, hydratedMessages, localMessages, clearedAfterTs, streamsByMsgId, activeStreams, botMap, reactionOverrides]);

  const hasActiveThreadMessage = useMemo(() => {
    const now = Date.now();
    const ACTIVE_PHASES = new Set(["planning", "dispatching", "running", "summarizing"]);
    const TEN_MIN_MS = 10 * 60 * 1000;
    return messages.some((m) => {
      if ((m as Message & { streaming?: boolean }).streaming === true) return true;
      const card = m.liveTaskCard;
      if (card && ACTIVE_PHASES.has(card.phase)) {
        const updatedAt = card.updatedAt ?? m.createdAt ?? 0;
        if (updatedAt > 0 && now - updatedAt <= TEN_MIN_MS) return true;
      }
      return false;
    });
  }, [messages]);

  const isBotBusy = busyBots.length > 0 || activeStreams.length > 0 || hasActiveThreadMessage;

  const liveThinkingBots = useMemo(() => {
    const streamingMsgBotIds = new Set<string>();
    for (const m of messages) {
      if (m.role === "bot" && m.senderBotId && (m as Message & { streaming?: boolean }).streaming === true) {
        streamingMsgBotIds.add(m.senderBotId);
      }
    }
    return busyBots.filter((b) => !streamingBotIds.has(b.id) && !streamingMsgBotIds.has(b.id));
  }, [busyBots, streamingBotIds, messages]);

  const botBusySinceRef = useRef<Map<string, number>>(new Map());
  const [liveNow, setLiveNow] = useState<number>(() => Date.now());

  useEffect(() => {
    const now = Date.now();
    const activeIds = new Set(busyBots.map((b) => b.id));
    for (const id of activeIds) {
      if (!botBusySinceRef.current.has(id)) {
        botBusySinceRef.current.set(id, now);
      }
    }
    for (const id of Array.from(botBusySinceRef.current.keys())) {
      if (!activeIds.has(id)) {
        botBusySinceRef.current.delete(id);
      }
    }
  }, [busyBots]);

  useEffect(() => {
    if (!isBotBusy) return;
    setLiveNow(Date.now());
    const timer = window.setInterval(() => {
      setLiveNow(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isBotBusy]);

  const activeTaskLineCandidates = useMemo(() => {
    return snapshot.taskLines
      .filter(
        (tl) =>
          tl.threadId === thread.id &&
          (tl.status === "running" || tl.status === "waiting_user") &&
          Array.isArray(tl.steps) &&
          tl.steps.length > 0,
      )
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [snapshot.taskLines, thread.id]);

  const activeTaskLineByBotId = useMemo(() => {
    const map = new Map<string, { startedAt: number; steps: LiveStepItem[] }>();
    for (const tl of activeTaskLineCandidates) {
      const steps: LiveStepItem[] = tl.steps.map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        assigneeName: s.assigneeName,
      }));
      const entry = { startedAt: tl.createdAt || tl.updatedAt || Date.now(), steps };
      if (tl.leadBotId && !map.has(tl.leadBotId)) {
        map.set(tl.leadBotId, entry);
      }
      if (!map.has("*")) {
        map.set("*", entry);
      }
    }
    return map;
  }, [activeTaskLineCandidates]);

  const matchActiveTaskLineStepsForMsg = (msg: Message): LiveStepItem[] | undefined => {
    if (!msg.senderBotId) return undefined;
    const msgTaskLineId =
      msg.liveTaskCard?.taskLineId ??
      (msg as Message & { taskLineId?: string | null }).taskLineId ??
      null;
    const msgCreatedAt = msg.createdAt || 0;
    for (const tl of activeTaskLineCandidates) {
      const directMatch =
        tl.cardMessageId === msg.id ||
        Boolean(msgTaskLineId && tl.id === msgTaskLineId);
      if (!directMatch) {
        if (msgCreatedAt <= 0) continue;
        if (tl.leadBotId && tl.leadBotId !== msg.senderBotId) continue;
        if (tl.cardMessageId) continue;
        if (tl.id.startsWith("tl_wf_")) continue;
        if ((tl.createdAt ?? 0) < msgCreatedAt - 2_000) continue;
      }
      return tl.steps.map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        assigneeName: s.assigneeName,
      }));
    }
    return undefined;
  };

  const messageById = useMemo(() => new Map<string, Message>(messages.map((m) => [m.id, m])), [messages]);

  const latestBotMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m && m.role === "bot") return m.id;
    }
    return null;
  }, [messages]);

  const coalescedMessageEntries = useMemo(() => {
    if (multiSelectMode) {
      return messages.map((msg) => ({
        msg,
        priorMessages: [] as Message[],
        botChainKey: null as string | null,
        taskLineId: null as string | null,
      }));
    }
    const COALESCE_CARD_WINDOW_MS = 3 * 60_000;
    const entries: Array<{
      msg: Message;
      priorMessages: Message[];
      botChainKey: string | null;
      taskLineId: string | null;
    }> = [];
    const getBotKey = (m: Message): string | null => {
      const rm = m as Message & {
        isRemoteFriend?: boolean;
        senderFriendId?: string | null;
        botId?: string | null;
      };
      if (m.role !== "bot" || rm.isRemoteFriend || rm.senderFriendId) return null;
      const botId = m.senderBotId || rm.botId || m.actionCard?.botId || m.liveTaskCard?.leadBotId;
      if (botId) return `bot:${botId}`;
      if (m.senderName) return `name:${m.senderName}`;
      return null;
    };
    const getTaskLineId = (m: Message): string | null => {
      const id = m.liveTaskCard?.taskLineId?.trim();
      return id ? id : null;
    };
    const isCardMessage = (m: Message): boolean =>
      m.kind === "action_card" || m.kind === "task_card" || Boolean(m.actionCard) || Boolean(m.liveTaskCard);

    for (const m of messages) {
      const botKey = getBotKey(m);
      const curTaskLineId = getTaskLineId(m);
      const prev = entries.length > 0 ? entries[entries.length - 1] : undefined;

      let shouldCoalesce = false;
      if (botKey && prev && prev.botChainKey === botKey) {
        const prevTaskLineId = prev.taskLineId || getTaskLineId(prev.msg);
        const sameTaskLineId = Boolean(prevTaskLineId && curTaskLineId && prevTaskLineId === curTaskLineId);
        if (sameTaskLineId) {
          shouldCoalesce = true;
        } else if (
          (isCardMessage(prev.msg) || isCardMessage(m)) &&
          Math.abs((m.createdAt ?? 0) - (prev.msg.createdAt ?? 0)) < COALESCE_CARD_WINDOW_MS
        ) {
          const prevReplyToId = prev.msg.replyToId?.trim() || "";
          const curReplyToId = m.replyToId?.trim() || "";
          const sameReplyToId = Boolean(prevReplyToId && curReplyToId && prevReplyToId === curReplyToId);
          if (sameReplyToId) {
            shouldCoalesce = true;
          }
        }
      }

      if (shouldCoalesce && prev) {
        prev.priorMessages.push(prev.msg);
        prev.msg = m;
        if (curTaskLineId && !prev.taskLineId) {
          prev.taskLineId = curTaskLineId;
        }
      } else {
        entries.push({ msg: m, priorMessages: [], botChainKey: botKey, taskLineId: curTaskLineId });
      }
    }
    return entries;
  }, [messages, multiSelectMode]);

  const totalEntryCount = coalescedMessageEntries.length;
  const windowStartIdx = Math.max(0, totalEntryCount - visibleWindowCount);
  const visibleMessageEntries = useMemo(
    () => (windowStartIdx > 0 ? coalescedMessageEntries.slice(windowStartIdx) : coalescedMessageEntries),
    [coalescedMessageEntries, windowStartIdx],
  );
  const hiddenOlderMessageCount = useMemo(() => {
    if (windowStartIdx <= 0) return 0;
    let count = 0;
    for (let i = 0; i < windowStartIdx; i++) {
      const entry = coalescedMessageEntries[i];
      if (entry) count += 1 + entry.priorMessages.length;
    }
    return count;
  }, [coalescedMessageEntries, windowStartIdx]);

  const expandVisibleWindow = useCallback(() => {
    if (windowStartIdx <= 0 || expandingWindowRef.current) return;
    const el = scrollRef.current;
    if (el) {
      pendingScrollAnchorRef.current = {
        prevScrollHeight: el.scrollHeight,
        prevScrollTop: el.scrollTop,
      };
    }
    expandingWindowRef.current = true;
    setVisibleWindowCount((prev) => prev + WINDOW_EXPAND_STEP);
  }, [windowStartIdx]);

  // Preserve exact scroll position when prepending older messages (zero jump)
  useLayoutEffect(() => {
    const anchor = pendingScrollAnchorRef.current;
    if (!anchor) return;
    pendingScrollAnchorRef.current = null;
    const el = scrollRef.current;
    if (el) {
      const delta = el.scrollHeight - anchor.prevScrollHeight;
      if (delta > 0) {
        el.scrollTop = anchor.prevScrollTop + delta;
      }
    }
    const raf = requestAnimationFrame(() => {
      expandingWindowRef.current = false;
    });
    return () => cancelAnimationFrame(raf);
  }, [visibleWindowCount]);

  const latestServerMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m && !m.id.startsWith("local-")) return m.id;
    }
    return null;
  }, [messages]);

  // Send human read receipt (POST /api/threads/:threadId/read) when viewing friend_dm / group
  // and whenever new incoming messages arrive (deduped by threadId + latestMsgId).
  useEffect(() => {
    if (!thread.id || (thread.kind !== "friend_dm" && thread.kind !== "group")) return;
    const markIfVisible = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      const key = `${thread.id}:${latestServerMsgId ?? "empty"}`;
      if (lastMarkedReadKeyRef.current === key && (thread.unreadCount ?? 0) <= 0) return;
      lastMarkedReadKeyRef.current = key;
      void api.markThreadRead(thread.id, latestServerMsgId);
    };
    markIfVisible();
    if (typeof document === "undefined") return;
    document.addEventListener("visibilitychange", markIfVisible);
    return () => document.removeEventListener("visibilitychange", markIfVisible);
  }, [api, thread.id, thread.kind, thread.unreadCount, latestServerMsgId]);

  const handleEnterMultiSelect = (msgId: string) => {
    setModeSheet(null);
    setSelectedHeaderBotId(null);
    setMultiSelectMode(true);
    setSelectedMsgIds(new Set([msgId]));
  };

  const handleToggleSelectMsg = (msgId: string) => {
    setSelectedMsgIds((prev) => {
      const next = new Set(prev);
      if (next.has(msgId)) next.delete(msgId);
      else next.add(msgId);
      return next;
    });
  };

  const handleExitMultiSelect = () => {
    setMultiSelectMode(false);
    setSelectedMsgIds(new Set());
    setBatchForwardMode(null);
    setBatchForwardSentIds({});
    setBatchForwardError(null);
  };

  const selectedOrderedMessages = useMemo(
    () => messages.filter((m) => selectedMsgIds.has(m.id)),
    [messages, selectedMsgIds],
  );

  const handleBatchCopy = async () => {
    if (selectedOrderedMessages.length === 0) return;
    const text =
      selectedOrderedMessages.length === 1
        ? (selectedOrderedMessages[0]?.text ?? "")
        : selectedOrderedMessages
            .map((m) => {
              const sender = m.senderName || (m.role === "user" ? snapshot.me.name || "我" : "AI");
              return `${sender}: ${m.text || (m.attachments?.length ? `[附件] ${m.attachments[0]?.name ?? ""}` : "")}`;
            })
            .join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      showBatchToast(`已复制 ${selectedOrderedMessages.length} 条消息`);
    } catch {
      showBatchToast("复制失败，请检查剪贴板权限");
    }
    handleExitMultiSelect();
  };

  const handleBatchDelete = async () => {
    if (selectedOrderedMessages.length === 0 || batchBusy) return;
    const serverIds = selectedOrderedMessages.map((m) => m.id).filter((id) => !id.startsWith("local-"));
    setBatchBusy(true);
    try {
      for (const id of serverIds) {
        await api.deleteMessage(thread.id, id);
      }
      showBatchToast(`已删除 ${serverIds.length || selectedOrderedMessages.length} 条消息`);
      handleExitMultiSelect();
    } finally {
      setBatchBusy(false);
    }
  };

  const handleOpenBatchForward = (mode: "separate" | "merged") => {
    if (selectedOrderedMessages.length === 0) return;
    setBatchForwardQuery("");
    setBatchForwardFilter("all");
    setBatchForwardSentIds({});
    setBatchForwardError(null);
    setBatchForwardMode(mode);
  };

  const handleSendBatchForwardTo = async (targetThreadId: string) => {
    if (!batchForwardMode || batchForwardSendingId || batchForwardSentIds[targetThreadId]) return;
    const serverIds = selectedOrderedMessages.map((m) => m.id).filter((id) => !id.startsWith("local-"));
    if (serverIds.length === 0) {
      setBatchForwardError("所选消息尚未同步完成，请稍后重试");
      return;
    }
    setBatchForwardSendingId(targetThreadId);
    setBatchForwardError(null);
    try {
      const res = await api.forwardMessagesBatch({
        messageIds: serverIds,
        mode: batchForwardMode,
        targetThreadId,
        sourceThreadId: thread.id,
      });
      if (res.ok) {
        setBatchForwardSentIds((prev) => ({ ...prev, [targetThreadId]: true }));
        showBatchToast(
          batchForwardMode === "merged"
            ? `已合并转发 ${serverIds.length} 条消息`
            : `已逐条转发 ${serverIds.length} 条消息`,
        );
      } else {
        setBatchForwardError(res.error ?? "批量转发失败");
      }
    } finally {
      setBatchForwardSendingId(null);
    }
  };

  const batchForwardCandidates = useMemo(() => {
    const q = (batchForwardQuery ?? "").trim().toLowerCase();
    return snapshot.threads
      .filter((t) => {
        if (batchForwardFilter !== "all" && t.kind !== batchForwardFilter) return false;
        if (q && !t.title.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        const rank = (k: string) => (k === "friend_dm" ? 0 : k === "group" ? 1 : 2);
        const rDiff = rank(a.kind) - rank(b.kind);
        if (rDiff !== 0) return rDiff;
        return b.lastMessageAt - a.lastMessageAt;
      });
  }, [snapshot.threads, batchForwardFilter, batchForwardQuery]);

  // Snap straight to the bottom on initial enter / thread switch (no visible scroll jump),
  // and re-pin briefly while Markdown/cards settle unless the user scrolls up.
  useLayoutEffect(() => {
    userScrolledUpRef.current = false;
    prevMsgCountRef.current = messages.length;
    const snapBottom = () => {
      const el = scrollRef.current;
      if (!el || userScrolledUpRef.current) return;
      el.scrollTop = el.scrollHeight;
    };
    snapBottom();
    const raf = requestAnimationFrame(snapBottom);
    const t1 = window.setTimeout(snapBottom, 90);
    const t2 = window.setTimeout(snapBottom, 240);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread.id]);

  // Keep pinned to bottom when new messages arrive if the user hasn't scrolled up.
  useEffect(() => {
    if (messages.length !== prevMsgCountRef.current) {
      prevMsgCountRef.current = messages.length;
      if (!userScrolledUpRef.current && scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    }
  }, [messages.length]);

  useEffect(() => {
    if (activeStreams.length > 0 && !userScrolledUpRef.current) {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
    }
  }, [activeStreams]);

  // Smooth ResizeObserver auto-scroll when task_cards expand, images load, or messages stream
  useEffect(() => {
    const contentEl = streamContentRef.current;
    if (!contentEl || typeof ResizeObserver === "undefined") return;
    let rafId: number | null = null;
    const ro = new ResizeObserver(() => {
      if (userScrolledUpRef.current) return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const scroller = scrollRef.current;
        if (scroller && !userScrolledUpRef.current) {
          scroller.scrollTop = scroller.scrollHeight;
        }
      });
    });
    ro.observe(contentEl);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [thread.id]);

  const handleStopGeneration = async (botId?: string) => {
    if (stopping) return;
    setStopping(true);
    const hasBusyRemoteBot = busyBots.some((b) => b.isRemoteFriendBot);
    try {
      await api.stopThread(thread.id, botId);
      setStreamsByMsgId({});
      if (hasBusyRemoteBot) {
        void api
          .fetchThreadMessages(thread.id, 50)
          .then((fetched) => {
            if (fetched.length > 0) setHydratedMessages(fetched);
          })
          .catch(() => {});
      }
    } catch {
      // Ignore network errors
    } finally {
      setStopping(false);
    }
  };

  const pendingDiffCount = snapshot.reviewDiffs.filter(
    (d) => d.threadId === thread.id && (diffStatusOverrides[d.id] ?? d.status) === "pending",
  ).length;
  const activeTaskCount = snapshot.taskLines.filter((t) => {
    if (t.threadId !== thread.id) return false;
    if (t.status !== "running" && t.status !== "waiting_user") return false;
    const cardPhase = t.liveTaskCard?.phase;
    if (cardPhase === "completed" || cardPhase === "cancelled") return false;
    const lastActiveAt = t.updatedAt ?? t.createdAt ?? 0;
    if (lastActiveAt > 0 && Date.now() - lastActiveAt > STALE_TASK_IDLE_MS) return false;
    return true;
  }).length;
  const pendingWakeupCount = (snapshot.wakeups ?? []).filter(
    (w) => w.threadId === thread.id && w.status === "pending",
  ).length;
  const inspectorBadge = pendingDiffCount + activeTaskCount + pendingWakeupCount;

  const handleSend = async (
    text: string,
    capsule: FileContextCapsule | null,
    attachments?: ChatAttachment[],
    opts?: {
      replyToId?: string | null;
      workMode?: MobileComposerWorkMode;
      loopEnabled?: boolean;
      loopMaxRounds?: number | null;
    },
  ) => {
    if (isRemovedByPeer || isOffline) return;
    const now = Date.now();
    const attSig = (attachments ?? []).map((a) => a.id).join(",");
    const submitSig = `${thread.id}::${text}::${attSig}`;
    if (
      lastSentGuardRef.current &&
      lastSentGuardRef.current.sig === submitSig &&
      now - lastSentGuardRef.current.at < 2000
    ) {
      return;
    }
    lastSentGuardRef.current = { sig: submitSig, at: now };

    const replyToId = opts?.replyToId ?? replyingTo?.id ?? null;
    const effectiveMode = opts?.workMode ?? workMode;
    const effectiveLoopEnabled = opts?.loopEnabled ?? loopEnabled;
    const effectiveLoopMaxRounds = opts && "loopMaxRounds" in opts ? opts.loopMaxRounds : loopMaxRounds;

    const clientMsgId = `local-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const optimistic: Message = {
      id: clientMsgId,
      threadId: thread.id,
      role: "user",
      senderUserId: snapshot.me.id,
      senderName: snapshot.me.name,
      kind: "text",
      text,
      replyToId,
      contextCapsule: capsule,
      attachments,
      createdAt: now,
    };
    onAppendLocalMessage(optimistic);
    setReplyingTo(null);
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    });

    try {
      const ok = await api.sendMessage(thread.id, text, capsule, attachments, {
        clientMsgId,
        ...(replyToId ? { replyToId } : {}),
        workMode: effectiveMode,
        permissionMode,
        ...(targetGroup ? { recipientRouting: effectiveGroupRouting, workflowTopMode: workflowTab } : {}),
        discussion: {
          enabled: permissionMode === "discuss",
          style: "free",
          oneShotWriteUnlocked: effectiveDiscussionState.oneShotWriteUnlocked,
          unlockedAt: effectiveDiscussionState.unlockedAt,
        },
        ...(permissionMode !== "discuss" && executionEffort !== "auto" ? { dispatchEffort: executionEffort } : {}),
        ...(permissionMode !== "discuss" ? { designFirst: designFirstMode } : {}),
        ...(effectiveLoopEnabled
          ? { loopEnabled: true, loopMaxRounds: effectiveLoopMaxRounds }
          : { loopEnabled: false }),
      });
      if (!ok) {
        setFailedSends((prev) => ({
          ...prev,
          [clientMsgId]: {
            text,
            capsule,
            attachments,
            replyToId,
            workMode: effectiveMode,
            loopEnabled: effectiveLoopEnabled,
            loopMaxRounds: effectiveLoopMaxRounds,
          },
        }));
      }
    } catch {
      setFailedSends((prev) => ({
        ...prev,
        [clientMsgId]: {
          text,
          capsule,
          attachments,
          replyToId,
          workMode: effectiveMode,
          loopEnabled: effectiveLoopEnabled,
          loopMaxRounds: effectiveLoopMaxRounds,
        },
      }));
    }
    if (effectiveDiscussionState.enabled && effectiveDiscussionState.oneShotWriteUnlocked) {
      setLocalDiscussionOverride({
        enabled: true,
        style: "free",
        oneShotWriteUnlocked: false,
        unlockedAt: null,
      });
    }
  };

  const handleRetryFailedSend = async (clientMsgId: string) => {
    const payload = failedSends[clientMsgId];
    if (!payload || retryingSendIds.has(clientMsgId)) return;
    setRetryingSendIds((prev) => {
      const next = new Set(prev);
      next.add(clientMsgId);
      return next;
    });
    try {
      const ok = await api.sendMessage(thread.id, payload.text, payload.capsule, payload.attachments, {
        clientMsgId,
        ...(payload.replyToId ? { replyToId: payload.replyToId } : {}),
        workMode: payload.workMode ?? workMode,
        permissionMode,
        ...(targetGroup ? { recipientRouting: effectiveGroupRouting, workflowTopMode: workflowTab } : {}),
        discussion: {
          enabled: permissionMode === "discuss",
          style: "free",
          oneShotWriteUnlocked: effectiveDiscussionState.oneShotWriteUnlocked,
          unlockedAt: effectiveDiscussionState.unlockedAt,
        },
        ...(permissionMode !== "discuss" && executionEffort !== "auto" ? { dispatchEffort: executionEffort } : {}),
        ...(permissionMode !== "discuss" ? { designFirst: designFirstMode } : {}),
        ...(payload.loopEnabled
          ? { loopEnabled: true, loopMaxRounds: payload.loopMaxRounds }
          : { loopEnabled: false }),
      });
      if (ok) {
        setFailedSends((prev) => {
          if (!(clientMsgId in prev)) return prev;
          const copy = { ...prev };
          delete copy[clientMsgId];
          return copy;
        });
      }
    } catch {
      // Keep marked as failed so user can retry again
    } finally {
      setRetryingSendIds((prev) => {
        const next = new Set(prev);
        next.delete(clientMsgId);
        return next;
      });
    }
  };

  const handlePickBot = async (messageId: string, botId: string) => {
    await api.pickBotForMessage(thread.id, messageId, botId);
  };

  const handleTogglePin = (msg: Message) => {
    const currentlyPinned = pinnedMessageIds[msg.id] ?? Boolean(msg.pinned);
    const nextPinned = !currentlyPinned;
    setPinnedMessageIds((p) => ({ ...p, [msg.id]: nextPinned }));
    if (!msg.id.startsWith("local-")) {
      void api.togglePinMessage(thread.id, msg.id, nextPinned);
    }
  };

  const handleToggleReaction = (msgId: string, emoji: string) => {
    if (msgId.startsWith("local-")) return;
    const targetMsg = messageById.get(msgId);
    const current = reactionOverrides[msgId] ?? targetMsg?.reactions ?? [];
    const alreadyMine = current.some((r) => r.emoji === emoji && localActorIds.has(r.userId));
    const next: MessageReaction[] = alreadyMine
      ? current.filter((r) => !(r.emoji === emoji && localActorIds.has(r.userId)))
      : [
          ...current,
          {
            emoji,
            userId: snapshot.me.id,
            userName: snapshot.me.name || "我",
            avatar: resolveAuthedAvatarUrl(snapshot.me.avatarUrl, normalizedApiBase),
            createdAt: Date.now(),
          },
        ];
    setReactionOverrides((prev) => ({ ...prev, [msgId]: next }));
    void api.toggleMessageReaction(thread.id, msgId, emoji).finally(() => {
      setReactionOverrides((prev) => {
        if (!(msgId in prev)) return prev;
        const copy = { ...prev };
        delete copy[msgId];
        return copy;
      });
    });
  };

  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    const toBotCandidate = (b: Bot): MentionCandidate => ({
      id: `bot-${b.id}`,
      name: b.name,
      subtitle: b.title || b.model || "AI",
      busyElsewhere: isBusyElsewhere(b),
      kind: "bot",
      bot: b,
    });
    const toFriendCandidate = (f: { id: string; name: string; avatarUrl?: string | null; note?: string | null }): MentionCandidate => ({
      id: `friend-${f.id}`,
      name: f.name,
      subtitle: f.note || "好友",
      kind: "friend",
      avatarUrl: resolveAuthedAvatarUrl(f.avatarUrl, normalizedApiBase),
    });

    if (targetGroup) {
      const friends = snapshot.friends
        .filter((f) => targetGroup.memberFriendIds.includes(f.id))
        .map(toFriendCandidate);
      const bots = groupBots.map(toBotCandidate);
      return [...friends, ...bots];
    }

    if (thread.kind === "friend_dm") {
      return targetFriend ? [toFriendCandidate(targetFriend)] : [];
    }

    if (thread.kind === "bot_dm") {
      return targetBot ? [toBotCandidate(targetBot)] : [];
    }

    return [];
  }, [targetGroup, groupBots, thread.kind, targetBot, snapshot.friends, targetFriend, isBusyElsewhere, normalizedApiBase]);

  const conversationMembers = useMemo<InlineMentionMember[]>(() => {
    const resolveAvatar = (raw?: string | null) => resolveAuthedAvatarUrl(raw, normalizedApiBase);
    const members: InlineMentionMember[] = [];
    const seen = new Set<string>();
    const pushMember = (member: InlineMentionMember) => {
      const trimmed = (member.name ?? "").trim();
      const key = trimmed.toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      members.push({ ...member, name: trimmed });
    };

    const bots = targetGroup
      ? groupBots
      : targetBot
        ? [targetBot, ...snapshot.bots.filter((b) => b.id !== targetBot.id)]
        : thread.kind === "friend_dm" || thread.kind === "bot_dm"
          ? snapshot.bots
          : [];
    for (const b of bots) {
      pushMember({ id: `bot-${b.id}`, kind: "bot", name: b.name, bot: b });
    }

    const threadFriends = targetGroup
      ? snapshot.friends.filter((f) => targetGroup.memberFriendIds.includes(f.id))
      : targetFriend
        ? [targetFriend]
        : [];
    for (const f of threadFriends) {
      pushMember({
        id: `friend-${f.id}`,
        kind: "human",
        name: f.name,
        avatarUrl: resolveAvatar(f.avatarUrl),
      });
    }

    if (snapshot.me.name?.trim()) {
      pushMember({
        id: `me-${snapshot.me.id}`,
        kind: "human",
        name: snapshot.me.name,
        avatarUrl: resolveAvatar(snapshot.me.avatarUrl),
      });
    }

    return members;
  }, [api.baseUrl, targetGroup, groupBots, thread.kind, targetBot, snapshot.bots, snapshot.friends, targetFriend, snapshot.me]);

  const handleResolveCard = async (
    cardId: string,
    decision: Exclude<ActionCardPayload["status"], "pending">,
  ) => {
    onResolveCardLocal(cardId, decision);
    await api.resolveActionCard(cardId, decision);
  };

  const handleResolveEmailCard: NonNullable<React.ComponentProps<typeof ChatMessageItem>["onResolveEmailCard"]> = async (
    cardId,
    payload,
  ) => {
    const res = await api.resolveEmailCard(cardId, payload);
    if (res.ok) {
      onResolveCardLocal(cardId, payload.action === "cancel" ? "denied" : "approved_once");
    }
    return res;
  };

  const handleSubmitLoginCard: NonNullable<React.ComponentProps<typeof ChatMessageItem>["onSubmitLoginCard"]> = async (
    cardId,
    payload,
  ) => {
    const res = await api.submitLoginCard(cardId, payload);
    if (res.ok && payload.action !== "fetch_email_otp") {
      onResolveCardLocal(cardId, payload.action === "cancel" ? "denied" : "signed_in");
    }
    return res;
  };

  const handleInstallSkill = async (skillId: string) => {
    onInstallSkillLocal(skillId);
    await api.installSkill(skillId);
  };

  const handleImportSharedSkill = async (skillShare: SkillSharePayload, msg: Message): Promise<boolean> => {
    const res = await api.importSharedSkill({
      skillShare,
      messageId: msg.id,
      threadId: msg.threadId,
    });
    if (res.ok) {
      onInstallSkillLocal(skillShare.skillId);
      return true;
    }
    return false;
  };

  const handleApproveTaskCard = async (taskLineId: string) => {
    return api.approveTaskCard(taskLineId);
  };

  const handleCancelTaskCard = async (taskLineId: string) => {
    return api.cancelTaskCard(taskLineId);
  };

  const handleStopTaskCard = async (taskLineId: string) => {
    return api.stopTaskCard(taskLineId);
  };

  const handleAddTaskCard = async (
    taskLineId: string,
    payload: { title: string; assigneeBotId?: string; description?: string },
  ) => {
    return api.addTaskToCard(taskLineId, payload);
  };

  const handleAnswerInterview = async (
    interviewId: string,
    answers: Array<{ questionId: string; answer: string | string[]; customText?: string }>,
  ) => {
    return api.answerInterview(interviewId, answers);
  };

  const handleCancelInterview = async (interviewId: string) => {
    return api.cancelInterview(interviewId);
  };

  const handleAdoptBlind = async (taskLineId: string, workerId: string) => {
    return api.adoptBlindContender(taskLineId, workerId);
  };

  const handleSaveBlindReference = async (taskLineId: string) => {
    return api.saveBlindReference(taskLineId);
  };

  const blindTaskLineIdByMsgId = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const msg of messages) {
      if (!msg.blindResult) continue;
      const matched =
        msg.liveTaskCard?.taskLineId ??
        (snapshot.taskLines ?? []).find(
          (tl) =>
            tl.threadId === thread.id &&
            tl.liveTaskCard?.mode === "blind" &&
            ((msg.blindResult?.labRunId &&
              tl.liveTaskCard?.blindResult?.labRunId === msg.blindResult.labRunId) ||
              tl.liveTaskCard?.workers?.some((w) =>
                msg.blindResult?.rankings?.some((r) => r.workerId === w.id),
              )),
        )?.id ??
        null;
      map.set(msg.id, matched);
    }
    return map;
  }, [messages, snapshot.taskLines, thread.id]);

  const openCapsule = (cap: FileContextCapsule) => {
    if (cap.targetKind === "local_file" && cap.targetId.includes("/")) {
      setPreviewTarget({ localFilePath: cap.targetId, title: cap.title });
    } else {
      onOpenDoc(cap.targetId);
    }
  };

  const handleOpenAttachment = (att: ChatAttachment, resolvedUrl: string): boolean => {
    setPreviewTarget({ attachment: att, resolvedUrl });
    return true;
  };

  const handleSavePdfToDocs = async (att: ChatAttachment): Promise<boolean> => {
    const cleanTitle = (att.name || "PDF 文档").replace(/\.pdf$/i, "").trim() || "PDF 文档";
    const res = await api.savePdfToDocs({
      title: cleanTitle,
      projectId: targetGroup?.projectId ?? null,
      groupId: targetGroup?.id ?? null,
      pdfUrl: att.url ?? null,
      pdfAttachmentId: att.id ?? null,
      pdfFileName: att.name ?? `${cleanTitle}.pdf`,
      pdfSizeBytes: att.sizeBytes ?? null,
    });
    showBatchToast(res.ok ? "已存入文件" : (res.error || "存入文件失败"));
    return res.ok;
  };

  const handleOpenLocalFileLink = (filePath: string, label: string) => {
    setPreviewTarget({ localFilePath: filePath, title: label });
  };

  const precedingUserMsgIsMeByMsgId = useMemo(() => {
    const map = new Map<string, boolean>();
    let lastHumanIsMe = false;
    for (const m of messages) {
      const isBotOrSystem = m.role === "system" || m.role === "bot" || Boolean(m.senderBotId);
      const isHumanMsg =
        !isBotOrSystem &&
        (m.role === "user" || Boolean(m.isRemoteFriend) || Boolean(m.senderFriendId));
      if (isHumanMsg) {
        lastHumanIsMe = m.role === "user" && !m.isRemoteFriend && !m.senderFriendId;
      }
      map.set(m.id, lastHumanIsMe);
    }
    return map;
  }, [messages]);

  const threadNeedsApproval = useMemo(() => {
    const hasNeedsYou = snapshot.needsYou.some(
      (n) => n.threadId === thread.id && (!n.actionCardId || !cardStatusOverrides[n.actionCardId]),
    );
    if (hasNeedsYou) return true;
    const findBot = (botId?: string | null): Bot | undefined => {
      if (!botId) return undefined;
      const exact = botMap.get(botId);
      if (exact) return exact;
      for (const candidate of botMap.values()) {
        if (candidate.id.endsWith(`:${botId}`) || botId.endsWith(`:${candidate.id}`)) {
          return candidate;
        }
      }
      return undefined;
    };
    return messages.some((m) => {
      if (m.actionCard && (cardStatusOverrides[m.actionCard.id] ?? m.actionCard.status) === "pending") {
        const cardBot = findBot(m.actionCard.botId) ?? findBot(m.senderBotId);
        if (cardBot?.isRemoteFriendBot) return false;
        return true;
      }
      if (m.liveTaskCard?.phase === "awaiting_approval") {
        const leadBot = findBot(m.liveTaskCard.leadBotId) ?? findBot(m.senderBotId);
        if (leadBot?.isRemoteFriendBot && !precedingUserMsgIsMeByMsgId.get(m.id)) {
          return false;
        }
        return true;
      }
      return false;
    });
  }, [snapshot.needsYou, thread.id, cardStatusOverrides, messages, botMap, precedingUserMsgIsMeByMsgId]);

  const liveMemberStatus = useMemo<{ dotColor: string; text: string } | null>(() => {
    if (threadNeedsApproval) {
      return { dotColor: "#D97706", text: "待你审批" };
    }
    if (busyBots.length > 0 || activeStreams.length > 0) {
      const primaryBot =
        busyBots[0] ?? (activeStreams[0] ? botMap.get(activeStreams[0].botId) : undefined);
      const firstName = primaryBot?.name ?? "AI";
      const phaseLabel = getBotTurnPhaseLabel(primaryBot);
      const detail = formatBotPhaseWithActivity(primaryBot);
      const primaryInk = primaryBot
        ? primaryBot.turnPhase === "waiting_approval"
          ? "#D97706"
          : botInk(primaryBot.avatarColor ?? primaryBot)
        : getBotTurnPhaseDotColor(primaryBot);
      return {
        dotColor: primaryInk,
        text:
          busyBots.length > 1
            ? `${firstName} 等 ${busyBots.length} 位 · ${phaseLabel}`
            : `${firstName} · ${detail}`,
      };
    }
    return null;
  }, [threadNeedsApproval, busyBots, activeStreams, botMap]);

  const contextHint = useMemo(() => {
    if (isBotBusy) {
      const primaryBot =
        busyBots[0] ?? (activeStreams[0] ? botMap.get(activeStreams[0].botId) : undefined);
      return `${primaryBot?.name ?? "AI"} · ${formatBotPhaseWithActivity(primaryBot, "实时输出中…")}`;
    }
    return thread.projectName ? thread.projectName : "";
  }, [isBotBusy, busyBots, activeStreams, botMap, thread.projectName]);

  const isSelectedBotBusy = Boolean(
    selectedHeaderBot &&
      ((isBotTurnActive(selectedHeaderBot) &&
        (!selectedHeaderBot.activeThreadId || selectedHeaderBot.activeThreadId === thread.id)) ||
        streamingBotIds.has(selectedHeaderBot.id)),
  );

  const screenContent = (
    <>
      {/* Unified Single Floating Glass Top Navigation Pill (with integrated downward-growing member drawer, zero backdrop mask) */}
      <div
        className="tp-safe-top"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 25,
          pointerEvents: "none",
        }}
      >
        <div
          ref={topNavRef}
          className="tp-chat-header"
          style={{
            padding: inline ? "4px 14px 4px" : "6px 12px 4px",
            pointerEvents: "auto",
          }}
        >
          <div
            style={{
              width: "100%",
              borderRadius: 20,
              border: "0.5px solid var(--m-floating-tab-border)",
              background: "var(--m-floating-tab-bg)",
              backdropFilter: "blur(26px) saturate(180%)",
              WebkitBackdropFilter: "blur(26px) saturate(180%)",
              boxShadow: selectedHeaderBot
                ? "0 14px 36px rgba(0, 0, 0, 0.14)"
                : "0 8px 24px rgba(0, 0, 0, 0.09)",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            <div
              className="tp-chat-header-row"
              style={{
                width: "100%",
                height: 54,
                padding: inline ? "0 8px 0 12px" : "0 8px",
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexShrink: 0,
              }}
            >
              {/* LEFT: Back button or optional inline accessory + Group/Thread Name & Status */}
              {!inline ? (
                <button
                  type="button"
                  onClick={onBack}
                  aria-label="返回会话列表"
                  className="tp-tap"
                  style={{
                    width: 36,
                    minWidth: 36,
                    height: 36,
                    minHeight: 36,
                    borderRadius: 12,
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink)",
                    flexShrink: 0,
                  }}
                >
                  <ArrowLeft size={19.5} strokeWidth={2.1} />
                </button>
              ) : (
                headerLeftAccessory ?? null
              )}

              {targetGroup && headerBotsExpanded ? (
                <div
                  className="tp-no-scrollbar"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "safe center",
                    gap: 6,
                    overflowX: "auto",
                    overflowY: "hidden",
                    padding: "2px 4px",
                  }}
                >
                  {headerBots.map((bot) => {
                    const busyElsewhere = isBusyElsewhere(bot);
                    const botBusyHere = Boolean(
                      (isBotTurnActive(bot) && !busyElsewhere) || streamingBotIds.has(bot.id),
                    );
                    const botDotColor = getBotTurnPhaseDotColor(bot);
                    const isSelected = selectedHeaderBotId === bot.id;
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        aria-label={`选择 ${bot.name} 模型与操作`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedHeaderBotId((prev) => (prev === bot.id ? null : bot.id));
                        }}
                        style={{
                          position: "relative",
                          width: 32,
                          height: 32,
                          borderRadius: 999,
                          padding: 0,
                          border: isSelected
                            ? "1.5px solid #18181B"
                            : botBusyHere
                              ? `1.5px solid ${botDotColor}`
                              : "1.5px solid var(--m-canvas)",
                          background: "var(--m-canvas)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                          opacity: busyElsewhere ? 0.55 : 1,
                          cursor: "pointer",
                        }}
                      >
                        <span style={{ display: "inline-flex", pointerEvents: "none" }}>
                          <BotAvatar bot={bot} size={28} showBusyDot={!busyElsewhere} />
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedHeaderBotId(null);
                    setInspectorOpen(true);
                  }}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    border: "none",
                    background: "transparent",
                    padding: "0 4px",
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    textAlign: "center",
                  }}
                >
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 6,
                      maxWidth: "100%",
                      minWidth: 0,
                    }}
                  >
                    <span style={{ position: "relative", display: "inline-flex", flexShrink: 0 }}>
                      {targetFriend ? (
                        <>
                          <PersonAvatar
                            name={targetFriend.name}
                            avatarUrl={resolveAuthedAvatarUrl(targetFriend.avatarUrl, normalizedApiBase)}
                            size={24}
                            online={false}
                          />
                          {targetFriend.status === "online" && (
                            <span
                              aria-label="在线"
                              style={{
                                position: "absolute",
                                right: -1,
                                bottom: -1,
                                width: 6,
                                height: 6,
                                borderRadius: 999,
                                background: "#16A34A",
                                border: "1.5px solid #FFFFFF",
                                boxSizing: "content-box",
                              }}
                            />
                          )}
                        </>
                      ) : targetBot ? (
                        <BotAvatar bot={targetBot} size={24} showBusyDot={!isBusyElsewhere(targetBot)} />
                      ) : targetGroup ? (
                        <GroupAvatar members={groupBots} size={24} label={thread.title} />
                      ) : null}
                    </span>
                    <span
                      style={{
                        fontSize: 15,
                        fontWeight: 600,
                        letterSpacing: "-0.015em",
                        color: "var(--m-ink)",
                        lineHeight: 1.2,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {thread.title}
                    </span>
                    {liveMemberStatus && (
                      <span
                        title={liveMemberStatus.text}
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 999,
                          background: liveMemberStatus.dotColor,
                          flexShrink: 0,
                        }}
                      />
                    )}
                  </span>
                </button>
              )}

              {/* RIGHT: Member Avatar Stack (Group Only) + Optional Remote Terminal + Settings */}
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  flexShrink: 0,
                  position: "relative",
                  zIndex: 5,
                  pointerEvents: "auto",
                }}
              >
                {Boolean(targetGroup) ? (
                  headerBotsExpanded ? (
                    <button
                      type="button"
                      aria-label="收起成员列表"
                      onClick={(e) => {
                        e.stopPropagation();
                        setHeaderBotsExpanded(false);
                        setSelectedHeaderBotId(null);
                      }}
                      className="tp-tap"
                      style={{
                        width: 30,
                        minWidth: 30,
                        height: 30,
                        minHeight: 30,
                        borderRadius: 999,
                        border: "none",
                        background: "#F4F4F5",
                        color: "#18181B",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 0,
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                    >
                      <X size={15} strokeWidth={2.1} />
                    </button>
                  ) : headerBots.length > 0 ? (
                    <div
                      className="tp-no-scrollbar"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        maxWidth: 144,
                        overflowX: "auto",
                        overflowY: "hidden",
                        padding: "2px 2px",
                      }}
                    >
                      {(headerBots.length <= 5 ? headerBots : headerBots.slice(0, 4)).map((bot, idx) => {
                        const busyElsewhere = isBusyElsewhere(bot);
                        const botBusyHere = Boolean(
                          (isBotTurnActive(bot) && !busyElsewhere) || streamingBotIds.has(bot.id),
                        );
                        const botDotColor = getBotTurnPhaseDotColor(bot);
                        const isSelected = selectedHeaderBotId === bot.id;
                        return (
                          <button
                            key={bot.id}
                            type="button"
                            aria-label={`选择 ${bot.name} 模型与操作`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedHeaderBotId((prev) => (prev === bot.id ? null : bot.id));
                            }}
                            style={{
                              position: "relative",
                              zIndex: isSelected ? 20 : 10 + idx,
                              pointerEvents: "auto",
                              marginLeft: idx === 0 ? 0 : -7,
                              width: 32,
                              height: 32,
                              borderRadius: 999,
                              padding: 0,
                              border: isSelected
                                ? "1.5px solid #18181B"
                                : botBusyHere
                                  ? `1.5px solid ${botDotColor}`
                                  : "1.5px solid var(--m-canvas)",
                              background: "var(--m-canvas)",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                              opacity: busyElsewhere ? 0.55 : 1,
                              cursor: "pointer",
                            }}
                          >
                            <span style={{ display: "inline-flex", pointerEvents: "none" }}>
                              <BotAvatar bot={bot} size={28} showBusyDot={!busyElsewhere} />
                            </span>
                          </button>
                        );
                      })}
                      {headerBots.length > 5 && (
                        <button
                          type="button"
                          aria-label={`展开其余 ${headerBots.length - 4} 位成员`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedHeaderBotId(null);
                            setHeaderBotsExpanded(true);
                          }}
                          style={{
                            position: "relative",
                            zIndex: 16,
                            marginLeft: -6,
                            width: 30,
                            height: 30,
                            borderRadius: 999,
                            border: "1.5px solid var(--m-canvas)",
                            background: "#F4F4F5",
                            color: "#18181B",
                            fontSize: 11,
                            fontWeight: 700,
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            padding: 0,
                            cursor: "pointer",
                            flexShrink: 0,
                          }}
                        >
                          +{headerBots.length - 4}
                        </button>
                      )}
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-label="查看群成员"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInspectorOpen(true);
                      }}
                      style={{
                        position: "relative",
                        zIndex: 10,
                        pointerEvents: "auto",
                        border: "none",
                        background: "transparent",
                        padding: 0,
                        display: "inline-flex",
                        cursor: "pointer",
                      }}
                    >
                      <GroupAvatar members={groupBots} size={30} label={thread.title} />
                    </button>
                  )
                ) : null}

                {targetBot?.isRemoteFriendBot && (
                  <button
                    type="button"
                    aria-label="远程终端"
                    title="远程终端"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedHeaderBotId(null);
                      setRemoteDebugBot(targetBot);
                    }}
                    className="tp-tap"
                    style={{
                      position: "relative",
                      width: 34,
                      minWidth: 34,
                      height: 34,
                      minHeight: 34,
                      borderRadius: 999,
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink)",
                      flexShrink: 0,
                    }}
                  >
                    <Terminal size={15.5} strokeWidth={1.9} />
                  </button>
                )}

                <button
                  type="button"
                  aria-label="会话详情与设置"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedHeaderBotId(null);
                    setInspectorOpen(true);
                  }}
                  className="tp-tap"
                  style={{
                    position: "relative",
                    width: 34,
                    minWidth: 34,
                    height: 34,
                    minHeight: 34,
                    borderRadius: 999,
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink)",
                    flexShrink: 0,
                  }}
                >
                  <SlidersHorizontal size={16} strokeWidth={2} />
                  {inspectorBadge > 0 && (
                    <span
                      className="tp-tabular"
                      style={{
                        position: "absolute",
                        top: 3,
                        right: 2,
                        minWidth: 14,
                        height: 14,
                        padding: "0 3.5px",
                        borderRadius: 999,
                        background: "var(--m-capsule-bg)",
                        color: "var(--m-capsule-ink)",
                        fontSize: 9,
                        fontWeight: 700,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {inspectorBadge}
                    </span>
                  )}
                </button>
              </div>
            </div>

            {/* Integrated Downward-Growing Compact Member Drawer (grows seamlessly from the top nav bar) */}
            {selectedHeaderBot && (() => {
              const remoteOwnerBrands =
                selectedHeaderBot.isRemoteFriendBot &&
                Array.isArray(selectedHeaderBot.ownerAvailableModels) &&
                selectedHeaderBot.ownerAvailableModels.length > 0
                  ? buildUnifiedBrandGroups(
                      Array.from(
                        selectedHeaderBot.ownerAvailableModels.reduce((acc, item) => {
                          const list = acc.get(item.engine) ?? [];
                          list.push({ id: item.model, label: item.label || item.model });
                          acc.set(item.engine, list);
                          return acc;
                        }, new Map<string, Array<{ id: string; label: string }>>()),
                      ).map(([engId, models]) => ({
                        engine: engId as Bot["engine"],
                        label: engId,
                        available: true,
                        defaultModel: models[0]?.id ?? "",
                        models,
                      })) as EngineAccountStatus[],
                    )
                  : null;
              const effectiveBrands = selectedHeaderBot.isRemoteFriendBot
                ? (remoteOwnerBrands && remoteOwnerBrands.length > 0
                    ? remoteOwnerBrands
                    : primaryCatalogBrands)
                : unifiedBrands;
              const activeBrandId: UnifiedBrandId | null =
                modelBrandTab && effectiveBrands.some((b) => b.brand === modelBrandTab)
                  ? modelBrandTab
                  : (effectiveBrands.find((b) => b.brand === engineToBrand(selectedHeaderBot.engine))?.brand ??
                    effectiveBrands[0]?.brand ??
                    null);
              const activeBrand = effectiveBrands.find((b) => b.brand === activeBrandId);
              const modelOptions = activeBrand?.models ?? [];

              return (
                <div
                  className="tp-hairline-t"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    background: "color-mix(in srgb, var(--m-surface) 92%, transparent)",
                  }}
                >
                  {/* Compact Bot Info + @提及 */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "10px 14px 8px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                      <BotAvatar bot={selectedHeaderBot} size={30} showBusyDot />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <span
                            style={{
                              fontSize: 14,
                              fontWeight: 700,
                              letterSpacing: "-0.015em",
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {selectedHeaderBot.name}
                          </span>
                          {isSelectedBotBusy ? (
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 620,
                                padding: "1.5px 6px",
                                borderRadius: 999,
                                background:
                                  selectedHeaderBot.turnPhase === "waiting_approval"
                                    ? "rgba(217, 119, 6, 0.14)"
                                    : "rgba(22, 163, 74, 0.12)",
                                color: getBotTurnPhaseDotColor(selectedHeaderBot),
                                flexShrink: 0,
                              }}
                            >
                              {getBotTurnPhaseLabel(selectedHeaderBot)}
                            </span>
                          ) : isBusyElsewhere(selectedHeaderBot) ? (
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 600,
                                padding: "1.5px 6px",
                                borderRadius: 999,
                                background: "var(--m-subtle)",
                                color: "var(--m-ink-3)",
                                flexShrink: 0,
                              }}
                            >
                              在别处忙碌
                            </span>
                          ) : null}
                        </div>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: "var(--m-ink-3)",
                            marginTop: 1,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {!selectedHeaderBot.isRemoteFriendBot &&
                          (unifiedBrands.length === 0 ||
                            !(selectedHeaderBot.model ?? "").trim() ||
                            /^gpt-6\.2/i.test((selectedHeaderBot.model ?? "").trim()))
                            ? "未绑定模型"
                            : selectedHeaderBot.model || selectedHeaderBot.engine}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                      {!isRemovedByPeer && (() => {
                        const selectedBusyElsewhere = isBusyElsewhere(selectedHeaderBot);
                        return (
                          <button
                            type="button"
                            disabled={selectedBusyElsewhere}
                            aria-disabled={selectedBusyElsewhere}
                            onClick={() => {
                              if (selectedBusyElsewhere) return;
                              setExternalMentionInsert({ id: Date.now(), name: selectedHeaderBot.name });
                              setSelectedHeaderBotId(null);
                            }}
                            className="tp-tap"
                            style={{
                              height: 28,
                              minHeight: 28,
                              padding: "0 11px",
                              borderRadius: 999,
                              border: "none",
                              background: "var(--m-capsule-bg)",
                              color: "var(--m-capsule-ink)",
                              fontSize: 11.5,
                              fontWeight: 620,
                              gap: 3.5,
                              flexShrink: 0,
                              opacity: selectedBusyElsewhere ? 0.42 : 1,
                              cursor: selectedBusyElsewhere ? "not-allowed" : "pointer",
                            }}
                          >
                            <AtSign size={11.5} />
                            <span>{selectedBusyElsewhere ? "在别处忙碌" : "提及"}</span>
                          </button>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Unified Logged-In Brands (or Catalog Brands for Remote Friend Bots) */}
                  {effectiveBrands.length > 0 ? (
                      <>
                        <div style={{ padding: "0 12px 8px" }}>
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: `repeat(${Math.min(effectiveBrands.length, 4)}, minmax(0, 1fr))`,
                              gap: 4,
                              padding: 3,
                              borderRadius: 12,
                              background: "var(--m-subtle)",
                            }}
                          >
                            {effectiveBrands.map((group) => {
                              const active = group.brand === activeBrandId;
                              return (
                                <button
                                  key={group.brand}
                                  type="button"
                                  onClick={() => setModelBrandTab(group.brand)}
                                  className="tp-tap"
                                  style={{
                                    height: 30,
                                    minHeight: 30,
                                    padding: "0 8px",
                                    borderRadius: 9,
                                    border: "none",
                                    background: active ? "var(--m-surface)" : "transparent",
                                    boxShadow: active ? "0 1px 4px rgba(0, 0, 0, 0.08)" : "none",
                                    color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                                    fontSize: 12,
                                    fontWeight: active ? 500 : 400,
                                    gap: 5,
                                    whiteSpace: "nowrap",
                                    justifyContent: "center",
                                  }}
                                >
                                  <BrandLogoIcon brand={group.brand} size={14} />
                                  <span>{group.displayName}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Compact Scrollable Model List (3-4 rows visible) */}
                        <div
                          style={{
                            maxHeight: 168,
                            overflowY: "auto",
                            overscrollBehavior: "contain",
                            WebkitOverflowScrolling: "touch",
                            padding: "0 10px 10px",
                            display: "flex",
                            flexDirection: "column",
                            gap: 2,
                          }}
                        >
                          {modelOptions.map((opt) => {
                            const isCurrent =
                              engineToBrand(selectedHeaderBot.engine) === activeBrandId &&
                              selectedHeaderBot.model === opt.id;
                            return (
                              <button
                                key={`${opt.engine}:${opt.id}`}
                                type="button"
                                disabled={switchingModel}
                                onClick={async () => {
                                  setSwitchingModel(true);
                                  try {
                                    await api.updateBotModel(selectedHeaderBot.id, opt.id, opt.engine);
                                    setSelectedHeaderBotId(null);
                                  } finally {
                                    setSwitchingModel(false);
                                  }
                                }}
                                className="tp-tap"
                                style={{
                                  width: "100%",
                                  minHeight: 38,
                                  padding: "7px 10px",
                                  borderRadius: 10,
                                  border: "none",
                                  background: isCurrent ? "var(--m-subtle)" : "transparent",
                                  color: "var(--m-ink)",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  textAlign: "left",
                                }}
                              >
                                <span
                                  style={{
                                    fontSize: 13,
                                    fontWeight: isCurrent ? 500 : 400,
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {opt.label || opt.id}
                                </span>
                                {isCurrent && <Check size={14} strokeWidth={2.2} style={{ flexShrink: 0 }} />}
                              </button>
                            );
                          })}
                        </div>

                        {/* Model-Native Thinking Effort Pills */}
                        {!selectedHeaderBot.isRemoteFriendBot && (() => {
                          const nativeEffortOpts = getNativeEffortOptions(
                            selectedHeaderBot.engine,
                            selectedHeaderBot.model,
                          );
                          if (nativeEffortOpts.length === 0) return null;
                          const activeEffort =
                            botEffortOverrides[selectedHeaderBot.id] ?? selectedHeaderBot.effortLevel;
                          return (
                            <div
                              className="tp-hairline-t"
                              style={{
                                padding: "8px 12px 10px",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                              }}
                            >
                              <span style={{ fontSize: 11.5, fontWeight: 550, color: "var(--m-ink-3)", flexShrink: 0 }}>
                                思考深度
                              </span>
                              <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                                {nativeEffortOpts.map((opt) => {
                                  const isSelected = activeEffort === opt.value;
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      disabled={switchingModel}
                                      onClick={async () => {
                                        setBotEffortOverrides((prev) => ({
                                          ...prev,
                                          [selectedHeaderBot.id]: opt.value,
                                        }));
                                        setSwitchingModel(true);
                                        try {
                                          await api.updateBotEffort(selectedHeaderBot.id, opt.value);
                                        } finally {
                                          setSwitchingModel(false);
                                        }
                                      }}
                                      className="tp-tap"
                                      style={{
                                        height: 25,
                                        minHeight: 25,
                                        padding: "0 9px",
                                        borderRadius: 999,
                                        border: isSelected
                                          ? "1px solid var(--m-ink)"
                                          : "1px solid var(--m-border)",
                                        background: isSelected ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                        color: isSelected ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                                        fontSize: 11.5,
                                        fontWeight: isSelected ? 600 : 450,
                                      }}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })()}
                      </>
                    ) : (
                      <div
                        style={{
                          margin: "0 12px 12px",
                          padding: "10px 12px",
                          borderRadius: 12,
                          background: "var(--m-subtle)",
                          border: "0.5px solid var(--m-hairline)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 3,
                        }}
                      >
                        <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--m-ink)" }}>
                          未绑定模型
                        </div>
                        <div style={{ fontSize: 11.5, fontWeight: 400, color: "var(--m-ink-3)", lineHeight: 1.45 }}>
                          当前宿主机未连接任何模型账号，请先在桌面端登录或配置 ChatGPT / Claude / Gemini / Grok 后再切换模型。
                        </div>
                      </div>
                    )}

                  {/* Footer Row: @Ta + 进入主页 */}
                  <div
                    className="tp-hairline-t"
                    style={{
                      padding: "9px 12px 10px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <button
                      type="button"
                      disabled={isRemovedByPeer || isBusyElsewhere(selectedHeaderBot)}
                      onClick={() => {
                        if (isRemovedByPeer || isBusyElsewhere(selectedHeaderBot)) return;
                        setInsertMentionSignal({ name: selectedHeaderBot.name, nonce: Date.now() });
                        setSelectedHeaderBotId(null);
                      }}
                      className="tp-tap"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        height: 32,
                        minHeight: 32,
                        padding: "0 12px",
                        borderRadius: 999,
                        border: "none",
                        background: "#18181B",
                        color: "#FFFFFF",
                        fontSize: 12.5,
                        fontWeight: 600,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 4,
                        opacity: isRemovedByPeer || isBusyElsewhere(selectedHeaderBot) ? 0.45 : 1,
                        cursor: isRemovedByPeer || isBusyElsewhere(selectedHeaderBot) ? "not-allowed" : "pointer",
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        @ {selectedHeaderBot.name}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const botId = selectedHeaderBot.id;
                        setSelectedHeaderBotId(null);
                        setProfileFriendId(null);
                        setProfileBotId(botId);
                      }}
                      className="tp-tap"
                      style={{
                        height: 32,
                        minHeight: 32,
                        padding: "0 12px",
                        borderRadius: 999,
                        border: "0.5px solid #E4E4E7",
                        background: "#F4F4F5",
                        color: "#18181B",
                        fontSize: 12,
                        fontWeight: 500,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                        cursor: "pointer",
                      }}
                    >
                      进入主页
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>

        {/* Floating Live AI Browser / Takeover Banner Pill (1-tap opens MobileBrowserScreenSheet) */}
        {liveBrowserBanner?.active && !selectedHeaderBot && (
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              padding: "4px 12px 0",
              pointerEvents: "none",
            }}
          >
            <button
              type="button"
              onClick={() => setBrowserSheetOpen(true)}
              className="tp-tap"
              style={
                liveBrowserBanner.driver === "human"
                  ? {
                      pointerEvents: "auto",
                      height: 32,
                      minHeight: 32,
                      padding: "0 14px",
                      borderRadius: 999,
                      border: "0.5px solid rgba(194, 122, 18, 0.36)",
                      background: "var(--m-floating-tab-bg)",
                      backdropFilter: "blur(20px) saturate(180%)",
                      WebkitBackdropFilter: "blur(20px) saturate(180%)",
                      boxShadow: "0 6px 18px rgba(0, 0, 0, 0.10)",
                      color: "var(--status-warning, #c27a12)",
                      fontSize: 12.5,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }
                  : {
                      pointerEvents: "auto",
                      height: 32,
                      minHeight: 32,
                      padding: "0 14px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-floating-tab-border)",
                      background: "var(--m-floating-tab-bg)",
                      backdropFilter: "blur(20px) saturate(180%)",
                      WebkitBackdropFilter: "blur(20px) saturate(180%)",
                      boxShadow: "0 6px 18px rgba(0, 0, 0, 0.09)",
                      color: "var(--m-ink)",
                      fontSize: 12.5,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }
              }
            >
              {liveBrowserBanner.driver === "human" ? (
                <span>🖐 浏览器等待接管 · 点击操作</span>
              ) : (
                <>
                  <span className="tp-m-live-dot" style={{ width: 6, height: 6 }} />
                  <span>🌐 浏览器执行中 · 观看直播</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Pure Airy Message Stream (glides smoothly beneath floating top nav) */}
      <div
        ref={scrollRef}
        className="tp-scroll-y"
        onScroll={(e) => {
          const el = e.currentTarget;
          const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          userScrolledUpRef.current = distFromBottom > 90;
          if (el.scrollTop < 180 && windowStartIdx > 0 && !expandingWindowRef.current) {
            expandVisibleWindow();
          }
        }}
        style={{
          padding: "calc(max(var(--tp-safe-top, 0px), env(safe-area-inset-top, 0px), 0px) + 78px) 16px 18px",
        }}
      >
        <div
          ref={streamContentRef}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 16,
          }}
        >
          {(() => {
            const busyBotIds = new Set(busyBots.map((b) => b.id));
            const lastEntry = coalescedMessageEntries[coalescedMessageEntries.length - 1];
            const absorbedThinkingBotId =
              lastEntry &&
              lastEntry.botChainKey &&
              lastEntry.botChainKey.startsWith("bot:") &&
              busyBotIds.has(lastEntry.botChainKey.slice(4))
                ? lastEntry.botChainKey.slice(4)
                : null;
            const standaloneThinkingBots = liveThinkingBots.filter((b) => b.id !== absorbedThinkingBotId);

            return (
              <>
          {hiddenOlderMessageCount > 0 && (
            <div style={{ display: "flex", justifyContent: "center", paddingTop: 2, paddingBottom: 4 }}>
              <button
                type="button"
                onClick={expandVisibleWindow}
                className="tp-tap"
                style={{
                  height: 28,
                  minHeight: 28,
                  padding: "0 12px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-card-soft)",
                  color: "var(--m-ink-3)",
                  fontSize: 11.5,
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                加载更早消息（还有 {hiddenOlderMessageCount} 条）
              </button>
            </div>
          )}
          {visibleMessageEntries.map(({ msg, priorMessages, botChainKey }, entryIdx) => {
            const isHighlighted =
              highlightedMsgId === msg.id || priorMessages.some((pm) => pm.id === highlightedMsgId);
            const chainMessages = priorMessages.length > 0 ? [...priorMessages, msg] : [msg];
            const chainMsgIds = priorMessages.length > 0 ? new Set(chainMessages.map((m) => m.id)) : null;
            let initialQuotedMsg: Message | undefined;
            for (const cm of chainMessages) {
              if (!cm.replyToId) continue;
              const candidate = messageById.get(cm.replyToId);
              if (!candidate) continue;
              const isSelf =
                cm.role === "bot" &&
                candidate.role === "bot" &&
                ((candidate.senderBotId && cm.senderBotId && candidate.senderBotId === cm.senderBotId) ||
                  Boolean(chainMsgIds?.has(candidate.id)));
              if (!isSelf) {
                initialQuotedMsg = candidate;
                break;
              }
            }
            const isChainStreaming =
              Boolean(streamsByMsgId[msg.id]) || priorMessages.some((pm) => Boolean(streamsByMsgId[pm.id]));
            const isTailChainEntry = entryIdx === visibleMessageEntries.length - 1;
            const isChainBotActive = Boolean(
              isTailChainEntry &&
                absorbedThinkingBotId &&
                botChainKey === `bot:${absorbedThinkingBotId}`,
            );
            const isOrphanedEmptyBotMessage =
              msg.role === "bot" &&
              priorMessages.length === 0 &&
              !isChainStreaming &&
              !isChainBotActive &&
              !(msg as Message & { streaming?: boolean }).streaming &&
              !msg.text?.trim() &&
              !(msg.attachments && msg.attachments.length > 0) &&
              !msg.liveTaskCard &&
              !msg.actionCard &&
              !msg.blindResult &&
              !msg.skillShare &&
              !msg.interviewSession &&
              !(msg.docRefs && msg.docRefs.length > 0);
            if (isOrphanedEmptyBotMessage) {
              return null;
            }
            const explicitNeedsStart = (msg as Message & { needsStartApproval?: boolean }).needsStartApproval;
            const needsStartApproval =
              explicitNeedsStart !== undefined
                ? explicitNeedsStart === true
                : effectiveDiscussionState.enabled && msg.id === latestBotMessageId;
            const triggeredByUserId = (msg as Message & { triggeredByUserId?: string | null }).triggeredByUserId;
            const isTriggeredByMe = triggeredByUserId
              ? localActorIds.has(triggeredByUserId)
              : (precedingUserMsgIsMeByMsgId.get(msg.id) ?? false);
            const showStartButton =
              msg.role === "bot" &&
              thread.kind !== "friend_dm" &&
              !isRemovedByPeer &&
              !isOffline &&
              !isChainStreaming &&
              !isChainBotActive &&
              needsStartApproval &&
              isTriggeredByMe;

            return (
            <div
              key={msg.id}
              data-message-id={msg.id}
              className={isHighlighted ? "tp-m-msg-jump-highlight" : undefined}
            >
              <ChatMessageItem
                msg={msg}
                coalescedPriorMessages={priorMessages}
                quotedMsg={initialQuotedMsg}
                apiBase={api.baseUrl}
                botMap={botMap}
                friends={snapshot.friends}
                groupBots={targetGroup ? groupBots : []}
                fallbackBot={targetBot}
                conversationMembers={conversationMembers}
                localActorIds={localActorIds}
                skills={snapshot.skills}
                cardStatusOverrides={cardStatusOverrides}
                installedSkillOverrides={installedSkillOverrides}
                isSpeaking={speakingMessageId === msg.id}
                isStreaming={isChainStreaming}
                isChainBotActive={isChainBotActive}
                isPinned={pinnedMessageIds[msg.id]}
                threadKind={thread.kind}
                threadTargetId={thread.targetId}
                readReceipts={thread.readReceipts}
                multiSelectMode={multiSelectMode}
                isSelected={selectedMsgIds.has(msg.id)}
                onToggleSelect={handleToggleSelectMsg}
                onEnterMultiSelect={handleEnterMultiSelect}
                onReply={isRemovedByPeer ? undefined : (m) => setReplyingTo(m)}
                onForward={(m) => setForwardSource(buildMessageForwardSource(m))}
                onPickBot={
                  isRemovedByPeer || !targetGroup
                    ? undefined
                    : (messageId, botId) => void handlePickBot(messageId, botId)
                }
                onToggleSpeak={(m) => speakMessage(m.id, m.text, { apiBase: api.baseUrl })}
                onTogglePin={() => handleTogglePin(msg)}
                onToggleReaction={isRemovedByPeer ? undefined : handleToggleReaction}
                onResolveCard={(id, dec) => void handleResolveCard(id, dec)}
                onResolveEmailCard={handleResolveEmailCard}
                onSubmitLoginCard={handleSubmitLoginCard}
                blindTaskLineId={blindTaskLineIdByMsgId.get(msg.id) ?? null}
                onApproveTaskCard={handleApproveTaskCard}
                onCancelTaskCard={handleCancelTaskCard}
                onStopTaskCard={handleStopTaskCard}
                onAddTaskCard={isRemovedByPeer ? undefined : handleAddTaskCard}
                onAnswerInterview={isRemovedByPeer ? undefined : handleAnswerInterview}
                onCancelInterview={isRemovedByPeer ? undefined : handleCancelInterview}
                onControlThreadLoop={(action) => api.controlThreadLoop(thread.id, action)}
                onAdoptBlind={handleAdoptBlind}
                onSaveBlindReference={handleSaveBlindReference}
                onInstallSkill={(id) => void handleInstallSkill(id)}
                onImportSharedSkill={handleImportSharedSkill}
                onOpenCapsule={openCapsule}
                onOpenDoc={onOpenDoc}
                onOpenAttachment={handleOpenAttachment}
                onSavePdfToDocs={handleSavePdfToDocs}
                onOpenLocalFileLink={handleOpenLocalFileLink}
                onOpenBotProfile={(botId) => {
                  setProfileFriendId(null);
                  setProfileBotId(botId);
                }}
                onOpenFriendProfile={(fid) => {
                  setProfileBotId(null);
                  setProfileFriendId(fid);
                }}
                projectId={targetGroup?.projectId ?? null}
                onCreateGuardrail={
                  isRemovedByPeer
                    ? undefined
                    : async (payload) =>
                        api.createGuardrailFromMistake({
                          botId: payload.scope === "bot" ? (payload.botId || targetBot?.id) : undefined,
                          projectId: payload.scope === "project" ? (targetGroup?.projectId ?? undefined) : undefined,
                          scope: payload.scope,
                          mistakeText: payload.mistakeText,
                          sourceMessageId: payload.sourceMessageId,
                        })
                }
                precedingUserMsgIsMe={precedingUserMsgIsMeByMsgId.get(msg.id) ?? false}
                activeTaskLineSteps={
                  isChainBotActive || isChainStreaming || (msg as Message & { streaming?: boolean }).streaming
                    ? matchActiveTaskLineStepsForMsg(msg)
                    : undefined
                }
                onStopGeneration={
                  isChainBotActive || isChainStreaming || (msg as Message & { streaming?: boolean }).streaming
                    ? () => void handleStopGeneration(msg.senderBotId ?? undefined)
                    : undefined
                }
                onContinueBotMessage={
                  !isRemovedByPeer && !isOffline && msg.role === "bot"
                    ? async (messageId, botId) => api.continueBotMessage(thread.id, messageId, botId)
                    : undefined
                }
                stopping={stopping}
                liveNow={isBotBusy ? liveNow : undefined}
              />
              {Boolean(failedSends[msg.id]) && (
                <div
                  style={{
                    display: "flex",
                    justifyContent: "flex-end",
                    marginTop: 4,
                    paddingRight: 2,
                  }}
                >
                  <button
                    type="button"
                    disabled={retryingSendIds.has(msg.id)}
                    onClick={() => void handleRetryFailedSend(msg.id)}
                    className="tp-tap"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      height: 24,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "0.5px solid #FECACA",
                      background: "#FEF2F2",
                      color: "#DC2626",
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: "pointer",
                      opacity: retryingSendIds.has(msg.id) ? 0.6 : 1,
                    }}
                  >
                    <span>{retryingSendIds.has(msg.id) ? "重发中…" : "发送失败 · 点此重试"}</span>
                  </button>
                </div>
              )}
              {showStartButton && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      marginTop: 6,
                      paddingLeft: 36,
                    }}
                  >
                    <button
                      type="button"
                      disabled={greenlighting}
                      onClick={() => void handleGreenlight(true)}
                      className="tp-tap"
                      style={{
                        height: 26,
                        minHeight: 26,
                        minWidth: 0,
                        padding: "0 11px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink)",
                        fontSize: 11.5,
                        fontWeight: 600,
                        gap: 4,
                        boxShadow: "0 1px 2px rgba(0, 0, 0, 0.04)",
                        opacity: greenlighting ? 0.6 : 1,
                      }}
                    >
                      <span>{greenlighting ? "开工中…" : "▶ 开工"}</span>
                    </button>
                  </div>
                )}
            </div>
            );
          })}

          {standaloneThinkingBots.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 2 }}>
              {standaloneThinkingBots.map((bot) => {
                const ink = botInk(bot.avatarColor ?? bot);
                const isWaitingApproval = bot.turnPhase === "waiting_approval";
                const dotColor = isWaitingApproval ? "#71717A" : ink;
                const statusText = formatBotPhaseWithActivity(bot);
                const taskLineInfo = activeTaskLineByBotId.get(bot.id) ?? (standaloneThinkingBots.length === 1 ? activeTaskLineByBotId.get("*") : undefined);
                const startedAt = taskLineInfo?.startedAt ?? botBusySinceRef.current.get(bot.id) ?? liveNow;
                const elapsedMs = Math.max(0, liveNow - startedAt);
                const elapsedText = !isWaitingApproval && elapsedMs >= 1000 ? formatLiveElapsedZh(elapsedMs) : null;
                return (
                  <div key={bot.id} className="tp-msg-row-bot">
                    <div style={{ paddingTop: 2, flexShrink: 0 }}>
                      <BotAvatar bot={bot} size={28} showBusyDot />
                    </div>
                    <div
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: 4,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6, paddingLeft: 2 }}>
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            color: "var(--m-ink-2)",
                            letterSpacing: "-0.01em",
                          }}
                        >
                          {bot.name}
                        </span>
                      </div>
                      <div
                        role="status"
                        aria-live="polite"
                        aria-busy="true"
                        style={{
                          display: "inline-flex",
                          flexDirection: "column",
                          gap: 6,
                          width: taskLineInfo && taskLineInfo.steps.length > 0 ? "100%" : "fit-content",
                          maxWidth: "100%",
                          padding: "7px 11px",
                          borderRadius: "6px 16px 16px 16px",
                          background: "#FFFFFF",
                          border: "0.5px solid rgba(15, 23, 42, 0.08)",
                          boxShadow: "0 1px 2px rgba(15, 23, 42, 0.04)",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            minHeight: 20,
                          }}
                        >
                          <div
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 7,
                              minWidth: 0,
                              flex: 1,
                            }}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                width: 6.5,
                                height: 6.5,
                                borderRadius: 999,
                                background: dotColor,
                                animation: "tp-m-live-pulse 2.2s ease-in-out infinite",
                                flexShrink: 0,
                              }}
                            />
                            <span
                              style={{
                                fontSize: 13,
                                fontWeight: 500,
                                lineHeight: 1.25,
                                color: "#18181B",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {statusText}
                            </span>
                            {elapsedText && (
                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 11.5,
                                  color: "#A1A1AA",
                                  flexShrink: 0,
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {elapsedMs >= 20_000 ? `· 已静默 ${elapsedText}` : `· ${elapsedText}`}
                              </span>
                            )}
                          </div>
                          {!isWaitingApproval && (
                            <button
                              type="button"
                              disabled={stopping}
                              onClick={() => void handleStopGeneration(bot.id)}
                              aria-label="停止当前任务"
                              className="tp-tap"
                              style={{
                                height: 22,
                                minHeight: 22,
                                minWidth: 0,
                                padding: "0 8px",
                                borderRadius: 999,
                                border: "0.5px solid rgba(15, 23, 42, 0.12)",
                                background: "transparent",
                                color: "#71717A",
                                fontSize: 11,
                                fontWeight: 500,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 3.5,
                                flexShrink: 0,
                                opacity: stopping ? 0.55 : 1,
                                cursor: "pointer",
                              }}
                            >
                              <Square size={8} fill="currentColor" aria-hidden="true" />
                              <span>{stopping ? "停止中" : "停止"}</span>
                            </button>
                          )}
                        </div>
                        {taskLineInfo && taskLineInfo.steps.length > 0 && (
                          <MobileLiveStepsChecklist steps={taskLineInfo.steps} accentColor={dotColor} />
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
              </>
            );
          })()}
        </div>
      </div>

      {/* Read-Only Banner when Removed by Peer */}
      {isRemovedByPeer && (
        <div
          className="tp-hairline-t"
          style={{
            padding: "9px 16px",
            background: "var(--m-card-soft)",
            color: "var(--m-ink-2)",
            fontSize: 12.5,
            display: "flex",
            alignItems: "center",
            gap: 7,
          }}
        >
          <AlertCircle size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
          <span>
            {isRemovedGroup
              ? "你已被移出该群聊，当前仅可查看历史记录。"
              : "对方已解除好友关系，当前仅可查看历史记录。"}
          </span>
        </div>
      )}

      {/* Unified Bottom Dock: Upward-Growing Drawer (above pills) + Mode Strip + Composer (zero white/gray mask) */}
      <div
        ref={bottomDockRef}
        style={{
          position: "relative",
          flexShrink: 0,
          background: "var(--m-canvas)",
        }}
      >
        {/* Integrated Upward-Growing Drawer above @ / Routing / Workflow / 方案 pills */}
        {!isRemovedByPeer && modeSheet && (
          <div
            style={{
              margin: "4px 12px 2px",
              borderRadius: 18,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              boxShadow: "0 -6px 24px rgba(0, 0, 0, 0.06)",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              animation: "tpSheetUp 140ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          >
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "7px 12px 6px",
              }}
            >
              <span style={{ fontSize: 11.5, fontWeight: 680, color: "var(--m-ink-3)" }}>
                {modeSheet === "mention"
                  ? "@ 提及成员"
                  : modeSheet === "workflow"
                    ? "工作流节奏"
                    : modeSheet === "preset"
                      ? "切换方案"
                      : "斜杠命令"}
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                {modeSheet === "workflow" && (() => {
                  const activeRun = (snapshot.workflowNetRuns ?? []).find(
                    (r) =>
                      (r.threadId === thread.id || !r.threadId) &&
                      (r.status === "waiting_gate" || r.status === "running"),
                  );
                  return (
                    <button
                      type="button"
                      className="tp-tap"
                      onClick={() => {
                        setModeSheet(null);
                        setWorkflowNetSheetOpen(true);
                      }}
                      style={{
                        height: 22,
                        minHeight: 22,
                        padding: "0 8px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink)",
                        fontSize: 11,
                        fontWeight: 560,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        cursor: "pointer",
                      }}
                    >
                      <GitBranch size={10.5} />
                      <span>工作流网络</span>
                      {activeRun && (
                        <span
                          style={{
                            width: 5.5,
                            height: 5.5,
                            borderRadius: 999,
                            background: activeRun.status === "waiting_gate" ? "#f43f5e" : "#3b82f6",
                          }}
                        />
                      )}
                    </button>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => setModeSheet(null)}
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-3)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            </div>

            <div
              style={{
                maxHeight: 184,
                overflowY: "auto",
                overscrollBehavior: "contain",
                WebkitOverflowScrolling: "touch",
                padding: "2px 6px 6px",
              }}
            >
              {modeSheet === "mention" &&
                mentionCandidates.map((c, idx) => {
                  const matchedBot = c.id.startsWith("bot-") ? botMap.get(c.id.slice(4)) : undefined;
                  const matchedFriend = c.id.startsWith("friend-")
                    ? snapshot.friends.find((f) => f.id === c.id.slice(7))
                    : undefined;
                  const busyElsewhere = Boolean(c.busyElsewhere);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      disabled={busyElsewhere}
                      aria-disabled={busyElsewhere}
                      onClick={() => {
                        if (busyElsewhere) return;
                        setExternalMentionInsert({ id: Date.now(), name: c.name });
                        setModeSheet(null);
                      }}
                      className={idx > 0 ? "tp-hairline-t tp-tap" : "tp-tap"}
                      style={{
                        width: "100%",
                        minHeight: 38,
                        padding: "6px 8px",
                        border: "none",
                        background: "transparent",
                        color: "var(--m-ink)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        opacity: busyElsewhere ? 0.45 : 1,
                        cursor: busyElsewhere ? "not-allowed" : "pointer",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        {matchedBot ? (
                          <BotAvatar bot={matchedBot} size={24} showBusyDot={!busyElsewhere} />
                        ) : (
                          <PersonAvatar
                            name={matchedFriend?.name ?? c.name}
                            avatarUrl={resolveAuthedAvatarUrl(matchedFriend?.avatarUrl, normalizedApiBase)}
                            size={24}
                            online={matchedFriend?.status === "online"}
                          />
                        )}
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 620,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {c.name}
                        </span>
                      </div>
                      {busyElsewhere ? (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 550,
                            color: "var(--m-ink-3)",
                            padding: "2px 7px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            flexShrink: 0,
                          }}
                        >
                          在别处忙碌
                        </span>
                      ) : (
                        <span style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>
                          {c.subtitle}
                        </span>
                      )}
                    </button>
                  );
                })}

              {modeSheet === "workflow" && (targetGroup || targetBot) && (() => {
                const roundOptions: Array<{ value: number | null; label: string }> = [
                  { value: 5, label: "5 轮" },
                  { value: 10, label: "10 轮" },
                  { value: 20, label: "20 轮" },
                  { value: null, label: "不限" },
                ];
                const rhythms = snapshot.coreWorkflows ?? [];
                const curRhythmId = targetGroup?.activeRhythmId ?? null;
                const buildGroupPatchForRhythm = (rhythm: CoreWorkflowRhythm | null) => {
                  if (!rhythm) {
                    return {
                      activeRhythmId: null,
                      workflowMode: "chat" as Group["workflowMode"],
                      specEnabled: false,
                      requirePlanApproval: false,
                    };
                  }
                  let resolvedWorkMode: "auto" | WorkflowExecutionMode = "auto";
                  if (
                    rhythm.workMode === "auto" ||
                    rhythm.workMode === "solo" ||
                    rhythm.workMode === "parallel" ||
                    rhythm.workMode === "self_claim" ||
                    rhythm.workMode === "blind"
                  ) {
                    resolvedWorkMode = rhythm.workMode;
                  } else if (rhythm.dispatchStrategy === "arena") {
                    resolvedWorkMode = "blind";
                  } else if (rhythm.dispatchStrategy === "pool") {
                    resolvedWorkMode = "self_claim";
                  } else if (rhythm.dispatchStrategy === "parallel") {
                    resolvedWorkMode = "parallel";
                  }
                  const workflowMode: Group["workflowMode"] =
                    resolvedWorkMode === "auto" ? "chat" : resolvedWorkMode;
                  const resolvedDesignFirst = normalizeDesignFirstMode(rhythm);
                  const specEnabled =
                    resolvedWorkMode === "self_claim"
                      ? true
                      : resolvedDesignFirst !== "off" &&
                        (resolvedDesignFirst === "self_design" ||
                          resolvedDesignFirst === "align_first" ||
                          rhythm.execution === "sdd");
                  const requirePlanApproval =
                    rhythm.approvalMode === "on" ||
                    (!rhythm.approvalMode &&
                      (rhythm.requirePlanApproval === true || rhythm.execution === "confirm_first"));
                  return {
                    activeRhythmId: rhythm.id,
                    workflowMode,
                    specEnabled,
                    requirePlanApproval,
                  };
                };

                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {/* 4-Tier Permission Switcher: 讨论模式 | 每步必审 | 默认 | 完全放行 */}
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(4, 1fr)",
                        gap: 4,
                        padding: 3,
                        borderRadius: 11,
                        background: "var(--m-subtle)",
                        marginBottom: 2,
                      }}
                    >
                      {PERMISSION_MODE_OPTIONS.map((opt) => {
                        const active = permissionMode === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => handleSelectPermissionMode(opt.value)}
                            className="tp-tap"
                            style={{
                              height: 30,
                              minHeight: 30,
                              padding: "0 4px",
                              borderRadius: 8.5,
                              border: "none",
                              background: active ? "var(--m-surface)" : "transparent",
                              boxShadow: active ? "0 1px 4px rgba(0,0,0,0.08)" : "none",
                              color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                              fontSize: 11.5,
                              fontWeight: active ? 650 : 500,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    {effectiveDiscussionState.enabled ? (
                      <div
                        style={{
                          padding: "10px 11px",
                          borderRadius: 12,
                          background: "var(--m-card-soft)",
                          border: "0.5px solid var(--m-border)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ fontSize: 12, lineHeight: 1.5, color: "var(--m-ink-2)" }}>
                          Bot 先讨论与梳理方案，不改文件不执行破坏性操作；点击「确认开工」后单轮放行写入。
                        </div>
                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                          <button
                            type="button"
                            disabled={greenlighting}
                            onClick={() => {
                              void handleGreenlight(true);
                              setModeSheet(null);
                            }}
                            className="tp-tap"
                            style={{
                              height: 28,
                              minHeight: 28,
                              padding: "0 12px",
                              borderRadius: 999,
                              border: "none",
                              background: "var(--m-capsule-bg)",
                              color: "var(--m-capsule-ink)",
                              fontSize: 12,
                              fontWeight: 600,
                              opacity: greenlighting ? 0.6 : 1,
                            }}
                          >
                            {greenlighting ? "开工中…" : "确认开工"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {/* Continuous Loop + Abstract Effort Tiers + Workflow Rhythms */}
                        <div
                          style={{
                            padding: "8px 9px",
                            borderRadius: 12,
                            background: "var(--m-card-soft)",
                            border: "0.5px solid var(--m-border)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 13, fontWeight: 620, color: "var(--m-ink)" }}>
                                <Repeat size={13} strokeWidth={2} />
                                <span>持续循环</span>
                              </div>
                              <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                                自动迭代优化直至达标或达到轮次上限
                              </div>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={loopEnabled}
                              aria-label="切换持续循环"
                              onClick={() => handleToggleLoop(!loopEnabled)}
                              style={{
                                width: 42,
                                height: 24,
                                borderRadius: 999,
                                border: "none",
                                padding: 2,
                                background: loopEnabled ? "var(--m-capsule-bg)" : "var(--m-border-strong)",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: loopEnabled ? "flex-end" : "flex-start",
                                cursor: "pointer",
                                flexShrink: 0,
                                transition: "background-color 150ms ease",
                              }}
                            >
                              <span
                                style={{
                                  width: 20,
                                  height: 20,
                                  borderRadius: 999,
                                  background: loopEnabled ? "var(--m-capsule-ink)" : "#ffffff",
                                  boxShadow: "0 1px 3px rgba(0, 0, 0, 0.18)",
                                }}
                              />
                            </button>
                          </div>

                          {loopEnabled && (
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                              <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0 }}>最大轮次</span>
                              <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                                {roundOptions.map((opt) => {
                                  const active = loopMaxRounds === opt.value;
                                  return (
                                    <button
                                      key={opt.label}
                                      type="button"
                                      onClick={() => handleSelectLoopMaxRounds(opt.value)}
                                      className="tp-tap"
                                      style={{
                                        height: 25,
                                        minHeight: 25,
                                        minWidth: 0,
                                        padding: "0 9px",
                                        borderRadius: 999,
                                        border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                                        background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                        color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                                        fontSize: 11.5,
                                        fontWeight: active ? 600 : 450,
                                      }}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Abstract Execution Effort Tiers */}
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0 }}>执行深度</span>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                              {EXECUTION_EFFORT_OPTIONS.map((opt) => {
                                const active = executionEffort === opt.value;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    onClick={() => setExecutionEffort(opt.value)}
                                    className="tp-tap"
                                    style={{
                                      height: 25,
                                      minHeight: 25,
                                      padding: "0 9px",
                                      borderRadius: 999,
                                      border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                                      background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                      color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                                      fontSize: 11.5,
                                      fontWeight: active ? 600 : 450,
                                    }}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* 先行设计 (Design-First Mode: 自动 / 直接干 / 自主想透再干 / 先拍板再干) */}
                          <div
                            className="tp-hairline-t"
                            style={{
                              paddingTop: 8,
                              display: "flex",
                              alignItems: "flex-start",
                              justifyContent: "space-between",
                              gap: 8,
                            }}
                          >
                            <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0, lineHeight: "25px" }}>
                              先行设计
                            </span>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                              {DESIGN_FIRST_OPTIONS.map((opt) => {
                                const active = designFirstMode === opt.value;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    onClick={() => setDesignFirstMode(opt.value)}
                                    className="tp-tap"
                                    style={{
                                      height: 25,
                                      minHeight: 25,
                                      padding: "0 9px",
                                      borderRadius: 999,
                                      border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                                      background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                      color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                                      fontSize: 11.5,
                                      fontWeight: active ? 600 : 450,
                                    }}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        {targetGroup &&
                          rhythms.map((r, idx) => {
                            const active = curRhythmId === r.id && !effectiveDiscussionState.enabled;
                            return (
                              <button
                                key={r.id}
                                type="button"
                                onClick={() => {
                                  const nextDisc: DiscussionChannelState = {
                                    ...effectiveDiscussionState,
                                    enabled: false,
                                  };
                                  setWorkflowTab("execute");
                                  setLocalDiscussionOverride(nextDisc);
                                  void api.updateGroupMembers(targetGroup.id, {
                                    ...buildGroupPatchForRhythm(r),
                                    workflowTopMode: "execute",
                                    discussionState: nextDisc,
                                  });
                                  setModeSheet(null);
                                }}
                                className={idx > 0 ? "tp-hairline-t tp-tap" : "tp-tap"}
                                style={{
                                  width: "100%",
                                  padding: "7px 8px",
                                  border: "none",
                                  background: "transparent",
                                  color: "var(--m-ink)",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  textAlign: "left",
                                }}
                              >
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontSize: 13, fontWeight: active ? 680 : 560 }}>{r.name}</div>
                                  {r.description && (
                                    <div
                                      style={{
                                        fontSize: 11,
                                        color: "var(--m-ink-3)",
                                        marginTop: 1,
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                        whiteSpace: "nowrap",
                                      }}
                                    >
                                      {r.description}
                                    </div>
                                  )}
                                </div>
                                {active && <Check size={14} strokeWidth={2.2} style={{ flexShrink: 0 }} />}
                              </button>
                            );
                          })}
                      </>
                    )}

                    {/* 放行策略 (approvalPolicy): 内部静默放行 vs 每步审批 */}
                    {targetGroup && (() => {
                      const effectivePolicy =
                        localApprovalPolicy ?? targetGroup.approvalPolicy ?? "auto_internal";
                      const selectPolicy = (next: "auto_internal" | "strict") => {
                        setLocalApprovalPolicy(next);
                        void api
                          .updateGroupMembers(targetGroup.id, { approvalPolicy: next })
                          .finally(() => setLocalApprovalPolicy(null));
                      };
                      return (
                        <div
                          className="tp-hairline-t"
                          style={{
                            marginTop: 4,
                            paddingTop: 8,
                            display: "flex",
                            flexDirection: "column",
                            gap: 6,
                          }}
                        >
                          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--m-ink-3)", paddingLeft: 2 }}>
                            放行策略
                          </div>
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: "1fr 1fr",
                              gap: 4,
                              padding: 3,
                              borderRadius: 10,
                              background: "var(--m-subtle)",
                            }}
                          >
                            {(
                              [
                                { id: "auto_internal" as const, label: "内部静默放行" },
                                { id: "strict" as const, label: "每步审批" },
                              ] as const
                            ).map((opt) => {
                              const active = effectivePolicy === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => selectPolicy(opt.id)}
                                  className="tp-tap"
                                  style={{
                                    height: 28,
                                    minHeight: 28,
                                    borderRadius: 7.5,
                                    border: "none",
                                    background: active ? "var(--m-surface)" : "transparent",
                                    boxShadow: active ? "0 1px 4px rgba(0,0,0,0.08)" : "none",
                                    color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                                    fontSize: 12,
                                    fontWeight: active ? 650 : 500,
                                  }}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                          <div style={{ fontSize: 10.5, color: "var(--m-ink-3)", paddingLeft: 2, lineHeight: 1.4 }}>
                            高危/对外操作及 Poteto 护栏始终受保护，不会被静默放行。
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                );
              })()}

              {modeSheet === "preset" && (() => {
                const presets = snapshot.thinkingPresets ?? [];
                const activePresetId =
                  activePresetOverride ??
                  (snapshot as unknown as { activeThinkingPresetId?: string }).activeThinkingPresetId ??
                  presets[0]?.id ??
                  null;
                if (presets.length === 0) {
                  return (
                    <div style={{ padding: "12px 8px", fontSize: 12, color: "var(--m-ink-3)", textAlign: "center" }}>
                      暂无可用方案，可在「插件 → 工作流」中查看
                    </div>
                  );
                }
                return presets.map((preset, idx) => {
                  const isActive = preset.id === activePresetId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={async () => {
                        setActivePresetOverride(preset.id);
                        setModeSheet(null);
                        try {
                          await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/thinking-presets`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json", ...getAuthHeaders() },
                            body: JSON.stringify({ activeThinkingPresetId: preset.id }),
                          });
                        } catch {
                          // ignore
                        }
                      }}
                      className={idx > 0 ? "tp-hairline-t tp-tap" : "tp-tap"}
                      style={{
                        width: "100%",
                        padding: "7px 8px",
                        border: "none",
                        background: "transparent",
                        color: "var(--m-ink)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        textAlign: "left",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: isActive ? 680 : 560 }}>{preset.name}</div>
                        {preset.description && (
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--m-ink-3)",
                              marginTop: 1,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {preset.description}
                          </div>
                        )}
                      </div>
                      {isActive && <Check size={14} strokeWidth={2.2} style={{ flexShrink: 0 }} />}
                    </button>
                  );
                });
              })()}

              {modeSheet === "slash" && (() => {
                const q = (slashQuery ?? "").toLowerCase();
                const baseCommands = [
                  {
                    cmd: "/compact",
                    title: "压缩上下文",
                    desc: "达到 75% 窗口自动压缩摘要，不删除聊天记录",
                    run: () => {
                      setClearDraftSignal((s) => s + 1);
                      void api.compactThread(thread.id);
                      setModeSheet(null);
                    },
                  },
                  {
                    cmd: "/clear",
                    title: "清空会话",
                    desc: "清空当前对话流记录",
                    run: () => {
                      setClearDraftSignal((s) => s + 1);
                      void api.clearThread(thread.id);
                      setClearedAfterTs(Date.now());
                      setStreamsByMsgId({});
                      setModeSheet(null);
                    },
                  },
                  ...(headerBots.length > 0
                    ? [
                        {
                          cmd: "/model",
                          title: "切换模型",
                          desc: "打开当前成员的模型切换面板",
                          run: () => {
                            setClearDraftSignal((s) => s + 1);
                            setModeSheet(null);
                            if (headerBots[0]) setSelectedHeaderBotId(headerBots[0].id);
                          },
                        },
                      ]
                    : []),
                  {
                    cmd: "/preset",
                    title: "切换方案",
                    desc: "选择推理与协作方案",
                    run: () => {
                      setClearDraftSignal((s) => s + 1);
                      setModeSheet("preset");
                    },
                  },
                  ...(targetGroup
                    ? [
                        {
                          cmd: "/workflow",
                          title: "切换工作流",
                          desc: "绑定或切换群聊工作流节奏",
                          run: () => {
                            setClearDraftSignal((s) => s + 1);
                            setModeSheet("workflow");
                          },
                        },
                      ]
                    : []),
                  ...(snapshot.skills ?? []).map((sk) => {
                    const slug = (sk.slug || sk.name || "").replace(/^\/+/, "").trim();
                    return {
                      cmd: `/${slug}`,
                      title: sk.name,
                      badge: "Skill",
                      desc: sk.description || "调用该技能执行任务",
                      run: () => {
                        setExternalMentionInsert({
                          id: Date.now(),
                          name: "",
                          rawText: `/${slug} `,
                          replaceDraft: true,
                        });
                        setModeSheet(null);
                      },
                    };
                  }),
                ];
                const filtered = baseCommands.filter(
                  (c) => !q || c.cmd.toLowerCase().includes(q) || c.title.toLowerCase().includes(q),
                );
                if (filtered.length === 0) {
                  return (
                    <div style={{ padding: "10px 8px", fontSize: 12, color: "var(--m-ink-3)", textAlign: "center" }}>
                      没有匹配的命令
                    </div>
                  );
                }
                return filtered.map((item, idx) => (
                  <button
                    key={`${item.cmd}-${idx}`}
                    type="button"
                    onClick={item.run}
                    className={idx > 0 ? "tp-hairline-t tp-tap" : "tp-tap"}
                    style={{
                      width: "100%",
                      padding: "7px 8px",
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      textAlign: "left",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 700, fontFamily: "var(--font-mono)" }}>
                          {item.cmd}
                        </span>
                        {"badge" in item && item.badge ? (
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-2)",
                              border: "0.5px solid var(--m-border)",
                            }}
                          >
                            {item.badge}
                          </span>
                        ) : null}
                        <span style={{ fontSize: 12, fontWeight: 560, color: "var(--m-ink-2)" }}>
                          {item.title}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          color: "var(--m-ink-3)",
                          marginTop: 1,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.desc}
                      </div>
                    </div>
                  </button>
                ));
              })()}
            </div>
          </div>
        )}

        {batchToast && (
          <div
            role="status"
            style={{
              position: "absolute",
              left: "50%",
              bottom: "calc(100% + 10px)",
              transform: "translateX(-50%)",
              padding: "6px 14px",
              borderRadius: 999,
              background: "var(--m-capsule-bg)",
              color: "var(--m-capsule-ink)",
              fontSize: 12,
              fontWeight: 550,
              whiteSpace: "nowrap",
              boxShadow: "0 8px 24px rgba(0, 0, 0, 0.18)",
              zIndex: 40,
              pointerEvents: "none",
            }}
          >
            {batchToast}
          </div>
        )}

        {multiSelectMode ? (
          <div
            className="tp-composer-safe-bottom tp-hairline-t"
            style={{
              paddingTop: 10,
              paddingLeft: 14,
              paddingRight: 14,
              background: "var(--m-surface)",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: "var(--m-ink)" }}>
                已选 {selectedMsgIds.size} 条
              </span>
              <button
                type="button"
                onClick={handleExitMultiSelect}
                className="tp-tap"
                style={{
                  height: 28,
                  minHeight: 28,
                  padding: "0 12px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                  fontSize: 12,
                  fontWeight: 550,
                }}
              >
                取消
              </button>
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                gap: 8,
              }}
            >
              <button
                type="button"
                disabled={selectedMsgIds.size === 0 || batchBusy}
                onClick={() => handleOpenBatchForward("separate")}
                className="tp-tap"
                style={{
                  height: 52,
                  minHeight: 52,
                  borderRadius: 13,
                  border: "none",
                  background: "var(--m-subtle)",
                  color: selectedMsgIds.size === 0 ? "var(--m-ink-muted)" : "var(--m-ink)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  opacity: selectedMsgIds.size === 0 ? 0.55 : 1,
                }}
              >
                <Forward size={16} strokeWidth={1.85} />
                <span style={{ fontSize: 11, fontWeight: 550, whiteSpace: "nowrap" }}>逐条转发</span>
              </button>
              <button
                type="button"
                disabled={selectedMsgIds.size === 0 || batchBusy}
                onClick={() => handleOpenBatchForward("merged")}
                className="tp-tap"
                style={{
                  height: 52,
                  minHeight: 52,
                  borderRadius: 13,
                  border: "none",
                  background: "var(--m-subtle)",
                  color: selectedMsgIds.size === 0 ? "var(--m-ink-muted)" : "var(--m-ink)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  opacity: selectedMsgIds.size === 0 ? 0.55 : 1,
                }}
              >
                <Layers size={16} strokeWidth={1.85} />
                <span style={{ fontSize: 11, fontWeight: 550, whiteSpace: "nowrap" }}>合并转发</span>
              </button>
              <button
                type="button"
                disabled={selectedMsgIds.size === 0 || batchBusy}
                onClick={() => void handleBatchCopy()}
                className="tp-tap"
                style={{
                  height: 52,
                  minHeight: 52,
                  borderRadius: 13,
                  border: "none",
                  background: "var(--m-subtle)",
                  color: selectedMsgIds.size === 0 ? "var(--m-ink-muted)" : "var(--m-ink)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  opacity: selectedMsgIds.size === 0 ? 0.55 : 1,
                }}
              >
                <Copy size={16} strokeWidth={1.85} />
                <span style={{ fontSize: 11, fontWeight: 550, whiteSpace: "nowrap" }}>复制</span>
              </button>
              <button
                type="button"
                disabled={selectedMsgIds.size === 0 || batchBusy}
                onClick={() => void handleBatchDelete()}
                className="tp-tap"
                style={{
                  height: 52,
                  minHeight: 52,
                  borderRadius: 13,
                  border: "none",
                  background: "rgba(220, 38, 38, 0.09)",
                  color: selectedMsgIds.size === 0 ? "var(--m-ink-muted)" : "#DC2626",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  opacity: selectedMsgIds.size === 0 ? 0.55 : 1,
                }}
              >
                <Trash2 size={16} strokeWidth={1.85} />
                <span style={{ fontSize: 11, fontWeight: 550, whiteSpace: "nowrap" }}>删除</span>
              </button>
            </div>
          </div>
        ) : (
          <>
        {/* Human Peer Typing Indicator */}
        {peerTyping && peerTyping.expiresAt > Date.now() && (
          <div
            style={{
              padding: "0 16px 6px",
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              fontWeight: 500,
              color: "#71717A",
              lineHeight: 1.3,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 999,
                background: "#18181B",
                opacity: 0.65,
                flexShrink: 0,
              }}
            />
            <span>{peerTyping.userName} 正在输入中…</span>
          </div>
        )}
        {/* Keyboard-Tight Floating Composer (clean input bar — routing/workflow settings live in ChatInspectorSheet) */}
        <ChatComposerBar
          threadId={thread.id}
          apiBase={api.baseUrl}
          threadTitle={thread.title}
          threadKind={thread.kind}
          contextHint={contextHint}
          docs={snapshot.docs}
          mentionCandidates={mentionCandidates}
          isBotBusy={isBotBusy}
          stopping={stopping}
          disabled={isRemovedByPeer || isOffline}
          disabledHint={
            isRemovedByPeer
              ? isRemovedGroup
                ? "你已被移出该群聊"
                : "对方已解除好友关系"
              : "未连接到电脑 · 仅可浏览历史消息"
          }
          pickerOpenExternal={composerPickerOpen}
          onPickerOpenChange={setComposerPickerOpen}
          externalMentionInsert={externalMentionInsert}
          onConsumeExternalMention={() => setExternalMentionInsert(null)}
          insertMentionSignal={insertMentionSignal}
          stagedShare={
            pendingComposerShare && pendingComposerShare.threadId === thread.id
              ? pendingComposerShare
              : null
          }
          onConsumeStagedShare={onConsumeComposerShare}
          replyingTo={replyingTo}
          onCancelReply={() => setReplyingTo(null)}
          workMode={workMode}
          onWorkModeChange={setWorkMode}
          permissionMode={permissionMode}
          onOpenPermissionSheet={
            thread.kind !== "friend_dm" && (targetGroup || targetBot)
              ? () => setPermissionSheetOpen(true)
              : undefined
          }
          loopEnabled={loopEnabled}
          loopMaxRounds={loopMaxRounds}
          onUploadAttachment={(file) => api.uploadAttachment(file)}
          onStop={() => void handleStopGeneration()}
          onSlashQueryChange={thread.kind === "friend_dm" ? undefined : handleSlashQueryChange}
          clearDraftSignal={clearDraftSignal}
          recipientBot={
            activeRecipientBot && thread.kind !== "friend_dm" && !isRemovedByPeer
              ? {
                  id: activeRecipientBot.id,
                  name:
                    targetGroup && effectiveGroupRouting === "mention_only"
                      ? "群内成员"
                      : activeRecipientBot.name,
                  modelLabel: activeRecipientBot.model || activeRecipientBot.engine,
                }
              : null
          }
          onPressRecipientModel={
            activeRecipientBot ? () => setSelectedHeaderBotId(activeRecipientBot.id) : undefined
          }
          onSend={(text, cap, atts, opts) => void handleSend(text, cap, atts, opts)}
        />
          </>
        )}
      </div>

      {permissionSheetOpen && (
        <div
          className="tp-sheet-backdrop"
          onClick={() => setPermissionSheetOpen(false)}
          style={{ zIndex: 120 }}
        >
          <div
            className="tp-sheet-panel tp-safe-bottom"
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#FFFFFF",
              borderTopLeftRadius: 20,
              borderTopRightRadius: 20,
              padding: "0 0 14px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "16px 16px 12px",
                borderBottom: "0.5px solid rgba(15, 23, 42, 0.08)",
              }}
            >
              <div>
                <div style={{ fontSize: 16, fontWeight: 700, color: "#0F172A", letterSpacing: "-0.015em" }}>
                  权限
                </div>
                <div style={{ fontSize: 12, color: "#64748B", marginTop: 2 }}>
                  控制当前会话中 AI 的执行边界
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭权限选择"
                onClick={() => setPermissionSheetOpen(false)}
                className="tp-tap"
                style={{
                  width: 30,
                  minWidth: 30,
                  height: 30,
                  minHeight: 30,
                  borderRadius: 999,
                  border: "none",
                  background: "#F1F5F9",
                  color: "#0F172A",
                }}
              >
                <X size={15} strokeWidth={2} />
              </button>
            </div>

            <div style={{ display: "flex", flexDirection: "column" }}>
              {PERMISSION_MODE_OPTIONS.map((opt, idx) => {
                const active = permissionMode === opt.value;
                const Icon = opt.Icon;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      handleSelectPermissionMode(opt.value);
                      setPermissionSheetOpen(false);
                    }}
                    className="tp-tap"
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      padding: "14px 16px",
                      border: "none",
                      borderTop: idx > 0 ? "0.5px solid rgba(15, 23, 42, 0.08)" : "none",
                      background: "#FFFFFF",
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <div
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 10,
                        background: active ? "#0F172A" : "#F8FAFC",
                        border: active ? "0.5px solid #0F172A" : "0.5px solid rgba(15, 23, 42, 0.08)",
                        color: active ? "#FFFFFF" : "#0F172A",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <Icon size={17} strokeWidth={1.85} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 14.5,
                          fontWeight: active ? 700 : 600,
                          color: "#0F172A",
                          lineHeight: 1.3,
                        }}
                      >
                        {opt.label}
                      </div>
                      <div
                        style={{
                          fontSize: 12.5,
                          color: "#64748B",
                          lineHeight: 1.4,
                          marginTop: 2,
                        }}
                      >
                        {opt.description}
                      </div>
                    </div>
                    {active && (
                      <Check size={17} strokeWidth={2.4} style={{ color: "#0F172A", flexShrink: 0 }} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {inspectorOpen && (
        <ChatInspectorSheet
          thread={thread}
          snapshot={snapshot}
          api={api}
          pinnedOverride={pinnedOverride}
          mutedOverride={mutedOverride}
          diffStatusOverrides={diffStatusOverrides}
          onTogglePinnedLocal={onTogglePinnedLocal}
          onToggleMutedLocal={onToggleMutedLocal}
          onUpdateDiffLocal={onUpdateDiffLocal}
          onOpenThread={(nextThreadId) => {
            setInspectorOpen(false);
            onOpenThread?.(nextThreadId);
          }}
          onJumpToMessage={handleJumpToMessage}
          onPreviewArtifact={(art) => {
            setInspectorOpen(false);
            setPreviewTarget({ artifact: art });
          }}
          groupRouting={targetGroup ? effectiveGroupRouting : undefined}
          onChangeGroupRouting={
            targetGroup
              ? (next) => {
                  setLocalGroupRouting(next);
                  writeSavedGroupRouting(targetGroup.id, next);
                  void api.updateGroupMembers(targetGroup.id, { recipientRouting: next });
                }
              : undefined
          }
          discussionEnabled={effectiveDiscussionState.enabled}
          onToggleDiscussion={
            thread.kind !== "friend_dm" && (targetGroup || targetBot)
              ? (enabled) => handleSelectPermissionMode(enabled ? "discuss" : "default")
              : undefined
          }
          onThreadCleared={() => {
            setClearedAfterTs(Date.now());
            setStreamsByMsgId({});
          }}
          onThreadHidden={() => {
            setInspectorOpen(false);
            onBack();
          }}
          onGroupDeleted={() => {
            setInspectorOpen(false);
            onBack();
          }}
          onClose={() => setInspectorOpen(false)}
        />
      )}

      {previewTarget && (
        <MobileFilePreviewSheet
          target={previewTarget}
          api={api}
          onForward={(t) => {
            const label =
              t.attachment?.name ||
              t.artifact?.title ||
              t.title ||
              (t.localFilePath ? t.localFilePath.split("/").pop() || "文件" : "文件");
            setForwardSource({
              label,
              fileName: label,
              ...(t.artifact?.id ? { artifactId: t.artifact.id } : {}),
              ...(t.attachment ? { attachments: [t.attachment], mimeType: t.attachment.mimeType } : {}),
              ...(t.resolvedUrl ? { rawUrl: t.resolvedUrl } : t.attachment?.url ? { rawUrl: t.attachment.url } : {}),
              ...(t.localFilePath ? { localFilePath: t.localFilePath } : {}),
              ...(t.localFilePath && !t.artifact && !t.attachment
                ? { text: `[${label}](${t.localFilePath})` }
                : {}),
            });
          }}
          onClose={() => setPreviewTarget(null)}
        />
      )}

      {forwardSource && (
        <MobileForwardSheet
          source={forwardSource}
          snapshot={snapshot}
          api={api}
          onClose={() => setForwardSource(null)}
        />
      )}

      <MobileBrowserScreenSheet
        open={browserSheetOpen}
        roomId={thread.id}
        roomTitle={thread.title}
        api={api}
        onClose={() => setBrowserSheetOpen(false)}
        onDriverChange={(nextDriver) => {
          setLiveBrowserBanner((prev) =>
            prev
              ? { ...prev, driver: nextDriver }
              : nextDriver === "human" || nextDriver === "ai"
                ? { active: true, driver: nextDriver }
                : null,
          );
        }}
      />

      {batchForwardMode && (
        <div
          className="tp-sheet-backdrop"
          onClick={() => setBatchForwardMode(null)}
          style={{ zIndex: 112 }}
        >
          <div
            className="tp-sheet-panel tp-safe-bottom"
            onClick={(e) => e.stopPropagation()}
            style={{ maxHeight: "82vh", display: "flex", flexDirection: "column" }}
          >
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "14px 14px 12px 16px",
                gap: 10,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 15.5, fontWeight: 550, color: "var(--m-ink)" }}>
                  {batchForwardMode === "merged" ? "合并转发至" : "逐条转发至"}
                </div>
                <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2 }}>
                  已选 {selectedOrderedMessages.length} 条消息
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭批量转发"
                onClick={() => setBatchForwardMode(null)}
                className="tp-tap"
                style={{
                  width: 32,
                  minWidth: 32,
                  height: 32,
                  minHeight: 32,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: "10px 16px 8px", display: "flex", flexDirection: "column", gap: 8 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  height: 36,
                  padding: "0 11px",
                  borderRadius: 11,
                  background: "var(--m-subtle)",
                }}
              >
                <Search size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                <input
                  type="text"
                  value={batchForwardQuery}
                  onChange={(e) => setBatchForwardQuery(e.target.value)}
                  placeholder="搜索好友或群聊…"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink)",
                    fontSize: 13.5,
                    outline: "none",
                  }}
                />
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {(
                  [
                    { id: "all", label: "全部" },
                    { id: "friend_dm", label: "好友" },
                    { id: "group", label: "群聊" },
                    { id: "bot_dm", label: "AI 助理" },
                  ] as const
                ).map((seg) => {
                  const active = batchForwardFilter === seg.id;
                  return (
                    <button
                      key={seg.id}
                      type="button"
                      onClick={() => setBatchForwardFilter(seg.id)}
                      style={{
                        height: 28,
                        padding: "0 11px",
                        borderRadius: 999,
                        border: "none",
                        background: active ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                        color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                        fontSize: 12,
                        fontWeight: 500,
                        cursor: "pointer",
                      }}
                    >
                      {seg.label}
                    </button>
                  );
                })}
              </div>

              {batchForwardError && (
                <div style={{ fontSize: 12, color: "var(--status-danger, #DC2626)" }}>
                  {batchForwardError}
                </div>
              )}
            </div>

            <div
              className="tp-scroll-y"
              style={{
                flex: 1,
                minHeight: 0,
                padding: "2px 16px 18px",
                display: "flex",
                flexDirection: "column",
              }}
            >
              {batchForwardCandidates.length === 0 ? (
                <div style={{ padding: "28px 0", textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>
                  没有找到匹配的会话
                </div>
              ) : (
                batchForwardCandidates.map((t, idx) => {
                  const friend = t.kind === "friend_dm" ? snapshot.friends.find((f) => f.id === t.targetId) : undefined;
                  const bot = t.kind === "bot_dm" ? botMap.get(t.targetId) : undefined;
                  const grp = t.kind === "group" ? snapshot.groups.find((g) => g.id === t.targetId) : undefined;
                  const grpBots = grp
                    ? grp.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b))
                    : [];
                  const isSending = batchForwardSendingId === t.id;
                  const isSent = Boolean(batchForwardSentIds[t.id]);

                  return (
                    <div
                      key={t.id}
                      className={idx > 0 ? "tp-hairline-t" : undefined}
                      style={{
                        padding: "10px 0",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                        {t.kind === "bot_dm" ? (
                          <BotAvatar bot={bot} size={34} />
                        ) : t.kind === "group" ? (
                          <GroupAvatar members={grpBots} size={34} label={t.title} />
                        ) : (
                          <PersonAvatar
                            name={friend?.name ?? t.title}
                            avatarUrl={resolveAuthedAvatarUrl(friend?.avatarUrl, normalizedApiBase)}
                            size={34}
                            online={friend?.status === "online"}
                          />
                        )}
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: 14,
                              fontWeight: 500,
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {t.title}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                            {t.kind === "friend_dm"
                              ? friend?.status === "online"
                                ? "好友 · 在线"
                                : "好友 · 离线"
                              : t.kind === "group"
                                ? `群聊 · ${(grp?.memberBotIds.length ?? 0) + (grp?.memberFriendIds.length ?? 0) + 1} 成员`
                                : "AI 助理"}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isSending || isSent}
                        onClick={() => void handleSendBatchForwardTo(t.id)}
                        className="tp-tap"
                        style={{
                          height: 30,
                          minHeight: 30,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: isSent ? "0.5px solid var(--m-border)" : "none",
                          background: isSent ? "var(--m-surface)" : "var(--m-capsule-bg)",
                          color: isSent ? "var(--m-ink-3)" : "var(--m-capsule-ink)",
                          fontSize: 12,
                          fontWeight: 500,
                          gap: 4,
                          flexShrink: 0,
                        }}
                      >
                        {isSent ? <Check size={12} /> : <Send size={11.5} />}
                        <span>{isSent ? "已转发" : isSending ? "发送中…" : "发送"}</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
      <MobileWorkflowNetSheet
        open={workflowNetSheetOpen}
        threadId={thread.id}
        projectId={targetGroup?.projectId ?? null}
        snapshot={snapshot}
        api={api}
        onClose={() => setWorkflowNetSheetOpen(false)}
      />
      <MobileRemoteBotDebugSheet
        bot={remoteDebugBot}
        open={Boolean(remoteDebugBot)}
        api={api}
        onClose={() => setRemoteDebugBot(null)}
      />
      {profileBotId && (() => {
        const resolvedBot = snapshot.bots.find((b) => b.id === profileBotId) ?? botMap.get(profileBotId) ?? null;
        if (!resolvedBot) return null;
        const isPersonalAssistant = Boolean(
          snapshot.me.assistantBotId && resolvedBot.id === snapshot.me.assistantBotId,
        );
        return (
          <MobileBotProfileSheet
            bot={resolvedBot}
            api={api}
            ownerName={snapshot.me.name}
            isPersonalAssistant={isPersonalAssistant}
            projects={snapshot.projects}
            groups={snapshot.groups}
            onOpenThread={(tid) => {
              setProfileBotId(null);
              onOpenThread?.(tid);
            }}
            onDeleteBot={
              resolvedBot.isRemoteFriendBot || isPersonalAssistant
                ? undefined
                : async (botId) => {
                    await api.deleteBot(botId);
                    setProfileBotId(null);
                  }
            }
            onClose={() => setProfileBotId(null)}
          />
        );
      })()}
      {profileFriendId && (() => {
        const resolvedFriend = snapshot.friends.find((f) => f.id === profileFriendId) ?? null;
        if (!resolvedFriend) return null;
        return (
          <MobileFriendProfileSheet
            friend={resolvedFriend}
            api={api}
            groups={snapshot.groups}
            engines={engines}
            onOpenThread={(tid) => {
              setProfileFriendId(null);
              onOpenThread?.(tid);
            }}
            onClose={() => setProfileFriendId(null)}
          />
        );
      })()}
    </>
  );

  if (inline) {
    return (
      <div
        className="tp-duo-inline-chat"
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          height: "100%",
          overflow: "hidden",
          background: "var(--m-canvas)",
          color: "var(--m-ink)",
        }}
      >
        {screenContent}
      </div>
    );
  }

  return (
    <SwipeBackScreen
      onBack={onBack}
      disabled={
        inspectorOpen ||
        Boolean(selectedHeaderBotId) ||
        Boolean(profileBotId) ||
        Boolean(profileFriendId) ||
        Boolean(previewTarget) ||
        Boolean(forwardSource) ||
        workflowNetSheetOpen ||
        Boolean(remoteDebugBot) ||
        multiSelectMode ||
        Boolean(batchForwardMode)
      }
    >
      {screenContent}
    </SwipeBackScreen>
  );
}
