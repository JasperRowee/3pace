import {
  BOT_TURN_PHASE_LABELS,
  isActiveBotTurnPhase,
  type Bot,
  type BotSlashCommand,
  type BotTurnPhase,
  type ChatAttachment,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
  type EngineAccountStatus,
  type EditorSelectionCapsule,
  type FileContextCapsule,
  type Friend,
  type Group,
  type GroupRecipientRouting,
  type InterviewSession,
  type Message,
  type ReviewDiffItem,
  type SkillItem,
  type WorkflowExecutionMode,
  type WorkflowNetDefinition,
  type WorkflowNetEdge,
  type WorkflowNetNode,
  type WorkflowTopMode,
  toLegacyCapsule,
} from "@3pace/shared";
import {
  BotAvatar,
  ContextCapsuleChip,
  ContextMenu,
  PersonAvatar,
  avatarStateForTurnPhase,
  botInk,
  cn,
} from "@3pace/ui";
import {
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  ChevronUp,
  Clock3,
  Copy,
  Eye,
  FolderOpen,
  Forward,
  Layers,
  Loader2,
  Mic,
  MoreHorizontal,
  PanelRight,
  Pin,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Users,
  X,
  Zap,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  COMPOSER_SHARE_STAGE_EVENT,
  drainStagedComposerShares,
} from "../../components/IncomingShareModal.tsx";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { BotScreenModal } from "./BotScreenModal.tsx";
import {
  BROWSER_AI_NAVIGATE_EVENT,
  BROWSER_PICK_ELEMENT_EVENT,
} from "./BrowserSplitPane.tsx";
import {
  ComposerAttachmentBar,
  ComposerDropOverlay,
  uploadFilesToAttachments,
} from "./ComposerAttachmentBar.tsx";
import {
  ComposerControls,
  buildGroupPatchForRhythm,
  parseModelRoutingKey,
  readThreadPermissionMode,
  resolveEffectiveRhythms,
  writeThreadPermissionMode,
  type ThreadPermissionMode,
} from "./ComposerControls.tsx";
import { ForwardMessageModal, type ForwardMessageTarget } from "./ForwardMessageModal.tsx";
import {
  LiveTaskStepsChecklist,
  MessageBubbleRow,
  UnifiedBotChainBubble,
  filterConcreteBotActivity,
  hasCompletedFrontDeskReply,
  isBotMessageActivelyRunning,
  isBotMessageHot,
} from "./MessageBubbleRow.tsx";
import {
  WorkflowBlockStudioModal,
  type TurnOverrideDraft,
} from "./WorkflowBlockStudioModal.tsx";
import { StatusHotBubble } from "./StatusHotBubble.tsx";
import {
  hasPendingInteractiveCard,
  isHardTerminalWorkflowStatus,
  partitionUnifiedChainForFrontDesk,
} from "./frontDeskStatus.ts";
import { focusTask } from "./RightFloatingDock.tsx";
import {
  buildLiveModelOptions,
  formatModelLabel,
  GROUP_ROUTING_CHANGED_EVENT,
  resolveAutoMatchedBot,
  resolveEffectiveGroupRouting,
} from "./modelHelpers.ts";
import {
  ATTACH_WORKFLOW_EVENT,
  getCachedThreadDiscussion,
  setCachedThreadDiscussion,
  THREAD_DISCUSSION_SYNC_EVENT,
} from "./RoomWorkflowPanel.tsx";
import type { InlineMemberEntity } from "./StreamingMarkdown.tsx";
import { isBotBusyElsewhere, TopRoomPill } from "./TopRoomPill.tsx";
import { useVoiceDraft } from "./useVoiceDraft.ts";

export interface ChatStreamProps {
  dockOpen: boolean;
  roomPanelOpen?: boolean;
  onToggleDock: () => void;
  menuOpen?: boolean;
  menuMuted?: boolean;
  onToggleMenu?: () => void;
  menuTriggerRef?: RefObject<HTMLButtonElement | null>;
  menuPendingCount?: number;
  menuHasActive?: boolean;
  rightFloatingInset?: number;
  onOpenRoomPanel?: (section?: "overview" | "members" | "skills" | "settings") => void;
  onOpenWorkflowPanel?: () => void;
  onFocusLiveSurface?: (
    surface: "file" | "terminal" | "web",
    opts?: { docId?: string | null; reviewId?: string | null; botId?: string | null },
  ) => void;
  onSendToTerminal?: (command: string) => void;
  onOpenThreadInfo?: (tab: "overview" | "members") => void;
  pendingInsert?: { id: number; text: string; mentionName?: string } | null;
  onConsumeInsert?: () => void;
}

/** The thread's reading column: fills a narrow pane, then centers cleanly with wide gutters. */
const COLUMN = "mx-auto w-full max-w-[46rem] px-6";
/** Native raw session centered reading column (780px optimal reading width). */
const NATIVE_COLUMN = "max-w-[780px] mx-auto w-full px-6";

const DEFAULT_DISCUSSION_STATE: DiscussionChannelState = {
  enabled: false,
  style: "free",
};

interface SlashSuggestion {
  key: string;
  bot?: Bot;
  label: string;
  description: string;
  showAvatar: boolean;
  isSkill?: boolean;
  apply: () => string;
}

interface MentionCandidateItem {
  id: string;
  name: string;
  subtitle: string;
  bot?: Bot;
  friend?: Friend;
  busyElsewhere?: boolean;
  busyElsewhereTitle?: string;
}

interface ComposerMentionAtom {
  start: number;
  end: number;
  raw: string;
  candidate: MentionCandidateItem;
}

const COMPOSER_MIRROR_LAYOUT_PROPS = [
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-stretch",
  "font-feature-settings",
  "font-variation-settings",
  "letter-spacing",
  "word-spacing",
  "line-height",
  "text-indent",
  "tab-size",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
] as const;

function findComposerMentionAtoms(
  text: string,
  candidates: readonly MentionCandidateItem[],
): ComposerMentionAtom[] {
  if (!text || !text.includes("@") || candidates.length === 0) return [];
  const byLower = new Map<string, MentionCandidateItem>();
  for (const c of candidates) {
    const clean = c.name.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, c);
  }
  if (byLower.size === 0) return [];

  const sortedNames = Array.from(byLower.values())
    .map((c) => c.name.trim())
    .sort((a, b) => b.length - a.length);
  const pattern = `@(${sortedNames.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
  const re = new RegExp(pattern, "gi");
  const atoms: ComposerMentionAtom[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index;
    const end = start + m[0].length;
    const matchedName = m[1] ?? "";
    const candidate = byLower.get(matchedName.toLowerCase());
    if (!candidate) continue;
    const prevChar = start > 0 ? text[start - 1]! : "";
    const nextChar = end < text.length ? text[end]! : "";
    const endsAsciiWord = /[A-Za-z0-9_]$/.test(candidate.name.trim());
    if (prevChar && /[A-Za-z0-9_.]/.test(prevChar)) {
      re.lastIndex = start + 1;
      continue;
    }
    if (endsAsciiWord && nextChar && /[A-Za-z0-9_-]/.test(nextChar)) {
      re.lastIndex = start + 1;
      continue;
    }
    atoms.push({ start, end, raw: m[0], candidate });
  }
  return atoms;
}

interface QueuedChatItem {
  id: string;
  threadId: string;
  text: string;
  rawDraft: string;
  replyTo: Message | null;
  attachments: ChatAttachment[];
  contextCapsule: FileContextCapsule | null;
  /** Structured file capsules staged from the file center (the only file-reference channel; never in `text`). */
  contextCapsules?: EditorSelectionCapsule[];
  workflowMode: "chat" | "orchestrated" | WorkflowExecutionMode;
  workflowTopMode?: WorkflowTopMode;
  targetBotIds: string[];
  recipientRouting?: GroupRecipientRouting;
  discussion?: DiscussionChannelState | null;
  permissionMode?: ThreadPermissionMode;
  rhythmId?: string | null;
  loopEnabled?: boolean;
  loopMaxRounds?: number | null;
  createdAt: number;
}

const DRAFT_STORAGE_PREFIX = "3pace-draft:";

type WorkflowFlowKind = "fixed" | "fluid";
type WorkflowTurnModelTier = "auto" | "fast" | "balanced" | "flagship";
type WorkflowTurnReasoningEffort = "default" | "low" | "medium" | "high" | "xhigh";

interface AttachedWorkflowTurnOverride {
  name?: string;
  netName?: string;
  workflowKind?: WorkflowFlowKind;
  nodes?: WorkflowNetNode[];
  edges?: WorkflowNetEdge[];
  fixedLaneCount?: number;
  summary?: string;
  [key: string]: unknown;
}

interface AttachedWorkflowState {
  netId?: string;
  ephemeral?: boolean;
  netName: string;
  flowKind?: WorkflowFlowKind;
  nodes?: WorkflowNetNode[];
  edges?: WorkflowNetEdge[];
  modelTier?: WorkflowTurnModelTier;
  reasoningEffort?: WorkflowTurnReasoningEffort;
  turnOverride?: AttachedWorkflowTurnOverride | null;
}

const WORKFLOW_TURN_MODEL_TIERS: ReadonlyArray<{ value: WorkflowTurnModelTier; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "fast", label: "极速" },
  { value: "balanced", label: "均衡" },
  { value: "flagship", label: "旗舰" },
];

const WORKFLOW_TURN_REASONING_EFFORTS: ReadonlyArray<{
  value: WorkflowTurnReasoningEffort;
  label: string;
}> = [
  { value: "default", label: "默认" },
  { value: "low", label: "low" },
  { value: "medium", label: "medium" },
  { value: "high", label: "high" },
  { value: "xhigh", label: "xhigh" },
];

function resolveWorkflowNetFlowKind(net?: WorkflowNetDefinition | null): WorkflowFlowKind {
  if (!net) return "fluid";
  const rec = net as unknown as Record<string, unknown>;
  const explicit = String(
    rec.flowKind ?? rec.flowType ?? rec.workflowKind ?? rec.workflowType ?? rec.style ?? "",
  )
    .trim()
    .toLowerCase();
  if (explicit === "fixed" || explicit === "standing" || explicit === "deterministic") {
    return "fixed";
  }
  if (
    explicit === "fluid" ||
    explicit === "dynamic" ||
    explicit === "adaptive" ||
    explicit === "modular"
  ) {
    return "fluid";
  }
  if (net.kind === "standing") return "fixed";
  return "fluid";
}

const DISCUSS_EXEC_INTENT_RE =
  /(?:修改|改动|改一下|改成|改掉|重构|修复|修一下|修好|实现|写一个|写代码|编写|新增|新建|创建文件|添加|加上|删除|删掉|移除|替换|部署|发布|提交|运行|执行|跑一下|安装|升级|初始化|生成代码|改文件|写文件|\bfix\b|\brefactor\b|\bimplement\b|\bedit\b|\bmodify\b|\bcreate\b|\bdelete\b|\bremove\b|\bdeploy\b|\brun\b|\bbuild\b|\bcommit\b|\binstall\b|\bwrite\s+(?:a|the|code|file))/i;

/**
 * Empty pre-response bot placeholder check:
 * Hide bot bubbles that have no text, no liveTaskCard, no actionCard, no attachments,
 * no toolCalls/toolTrace, and no other card content until the first real payload arrives.
 */
function isEmptyBotPlaceholder(msg: Message, matchedDiffsCount: number): boolean {
  if (msg.role !== "bot") return false;
  const raw = msg as Message & {
    isRemoteFriend?: boolean;
    senderFriendId?: string | null;
    toolCalls?: unknown[];
    toolTrace?: unknown[];
  };
  if (raw.isRemoteFriend || raw.senderFriendId) return false;
  const hasText = Boolean((msg.text || "").trim());
  const hasLiveTaskCard = Boolean(msg.liveTaskCard);
  const hasActionCard = Boolean(msg.actionCard);
  const hasAttachments = Boolean(msg.attachments && msg.attachments.length > 0);
  const hasToolCalls =
    (Array.isArray(raw.toolCalls) && raw.toolCalls.length > 0) ||
    (Array.isArray(raw.toolTrace) && raw.toolTrace.length > 0);
  const hasOtherCard = Boolean(
    msg.skillShare ||
      msg.blindResult ||
      msg.interviewSession ||
      (msg.workflowSteps?.length ?? 0) > 0 ||
      matchedDiffsCount > 0,
  );
  return (
    !hasText &&
    !hasLiveTaskCard &&
    !hasActionCard &&
    !hasAttachments &&
    !hasToolCalls &&
    !hasOtherCard
  );
}

/**
 * Confirm-Before-Render gate:
 * Suppress premature empty bot placeholders and early unconfirmed `task_card`s
 * (planning / dispatching with no confirmed workers, claim pool, or approval plan yet)
 * so the left side never jumps/flashes before real content is ready.
 */
function isUnconfirmedPendingMessage(msg: Message, matchedDiffsCount: number): boolean {
  if (msg.role !== "bot") return false;
  const raw = msg as Message & {
    isRemoteFriend?: boolean;
    senderFriendId?: string | null;
    toolCalls?: Array<{ name?: string }>;
    toolTrace?: unknown[];
  };
  if (raw.isRemoteFriend || raw.senderFriendId) return false;

  if (msg.kind === "task_card" && msg.liveTaskCard) {
    const card = msg.liveTaskCard;
    const stage = (card as unknown as { stage?: string }).stage;
    const cardPhase = String(card.phase ?? "");
    const cardStatus = String((card as unknown as { status?: string }).status ?? "");
    // Never treat terminal / rejected / cancelled / finished task cards as "still planning"
    if (
      cardPhase === "cancelled" ||
      cardPhase === "stopped" ||
      cardPhase === "completed" ||
      cardPhase === "done" ||
      cardPhase === "failed" ||
      cardStatus === "cancelled" ||
      cardStatus === "denied" ||
      cardStatus === "stopped" ||
      cardStatus === "completed" ||
      cardStatus === "done" ||
      cardStatus === "failed"
    ) {
      return false;
    }
    const hasWorkers = (card.workers?.length ?? 0) > 0;
    const hasClaimItems =
      (card.claimPool?.tasks?.length ?? 0) > 0 || (card.claimPool?.workers?.length ?? 0) > 0;
    const hasSteps = (card.steps?.length ?? 0) > 0;
    const hasBlindResult = Boolean(card.blindResult);

    if (stage === "planning" && !hasWorkers && !hasClaimItems && !hasSteps) {
      return true;
    }
    if (card.phase === "dispatching" && !hasWorkers && !hasClaimItems && !hasBlindResult) {
      return true;
    }
    if (card.approvalRequired && card.phase === "dispatching") {
      return true;
    }
    return false;
  }

  if (msg.kind === "text") {
    const hasText = Boolean(msg.text && msg.text.trim().length > 0);
    const hasToolCalls =
      (Array.isArray(raw.toolCalls) && raw.toolCalls.length > 0) ||
      (Array.isArray(raw.toolTrace) && raw.toolTrace.length > 0);
    const hasAttachments = (msg.attachments?.length ?? 0) > 0;
    const hasExtras = Boolean(
      msg.actionCard ||
        msg.skillShare ||
        msg.liveTaskCard ||
        msg.blindResult ||
        msg.interviewSession ||
        (msg.workflowSteps?.length ?? 0) > 0 ||
        matchedDiffsCount > 0,
    );
    if (!hasText && !hasToolCalls && !hasAttachments && !hasExtras) {
      return true;
    }
  }

  return false;
}

function readSessionDraft(map: Map<string, string>, threadId: string): string {
  if (!threadId) return "";
  const inMem = map.get(threadId);
  if (inMem !== undefined) return inMem;
  try {
    const saved =
      typeof window !== "undefined"
        ? window.sessionStorage.getItem(`${DRAFT_STORAGE_PREFIX}${threadId}`)
        : null;
    const val = saved ?? "";
    map.set(threadId, val);
    return val;
  } catch {
    return "";
  }
}

function persistSessionDraft(map: Map<string, string>, threadId: string, value: string): void {
  if (!threadId) return;
  map.set(threadId, value);
  try {
    if (typeof window === "undefined") return;
    const key = `${DRAFT_STORAGE_PREFIX}${threadId}`;
    if (value) {
      window.sessionStorage.setItem(key, value);
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Canonical helper for inserting `@Name ` into the composer draft at `selectionStart`.
 * Replaces any active `/@+[^\s@]*$/` (or bare `@+ ` trigger) immediately before the caret,
 * avoids doubling adjacent `@` or duplicate `@Name`, and returns the updated caret position.
 */
export function insertMentionIntoDraft(
  draft: string,
  selectionStart: number,
  name: string,
): { nextDraft: string; nextCaret: number } {
  const cleanName = name.trim().replace(/^@+/, "");
  const safeCaret = Math.min(
    Math.max(0, Number.isFinite(selectionStart) ? selectionStart : draft.length),
    draft.length,
  );
  if (!cleanName) {
    return { nextDraft: draft, nextCaret: safeCaret };
  }

  const beforeCaret = draft.slice(0, safeCaret);
  let afterCaret = draft.slice(safeCaret);

  // Strip an immediately following duplicate @name or stray @+ right at the cursor
  const escapedName = cleanName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const dupAfterRe = new RegExp(`^@+${escapedName}(?=$|\\s|[，,。.!！?？:：])`, "i");
  if (dupAfterRe.test(afterCaret)) {
    afterCaret = afterCaret.replace(dupAfterRe, "");
  } else if (/^@+/.test(afterCaret)) {
    afterCaret = afterCaret.replace(/^@+/, "");
  }

  // Case 1: Active mention trigger immediately before caret (e.g. "@", "@@", "@ad", "@@ad")
  const activeTriggerMatch = beforeCaret.match(/@+[^\s@]*$/);
  if (activeTriggerMatch) {
    const prefix = beforeCaret.slice(0, activeTriggerMatch.index ?? 0);
    const needsSpace = prefix.length > 0 && !/[\s/]$/.test(prefix);
    const inserted = `${needsSpace ? " " : ""}@${cleanName} `;
    const trimmedAfter = afterCaret.replace(/^[ \t]+/, "");
    const nextDraft = `${prefix}${inserted}${trimmedAfter}`;
    return { nextDraft, nextCaret: prefix.length + inserted.length };
  }

  // Case 2: Stray bare "@" or "@@" followed only by horizontal whitespace before caret (e.g. "hi @ ")
  const strayBareAtMatch = beforeCaret.match(/(^|\s)@+[ \t]+$/);
  if (strayBareAtMatch) {
    const leadingSep = strayBareAtMatch[1] ?? "";
    const prefix = beforeCaret.slice(0, (strayBareAtMatch.index ?? 0) + leadingSep.length);
    const inserted = `@${cleanName} `;
    const trimmedAfter = afterCaret.replace(/^[ \t]+/, "");
    const nextDraft = `${prefix}${inserted}${trimmedAfter}`;
    return { nextDraft, nextCaret: prefix.length + inserted.length };
  }

  // Case 3: Duplicate "@name" already immediately before caret — avoid doubling
  const dupBeforeRe = new RegExp(`(?:^|\\s|/)@${escapedName}[ \\t]*$`, "i");
  if (dupBeforeRe.test(beforeCaret)) {
    const hasTrailingSpace = /[ \t]$/.test(beforeCaret);
    const paddedBefore = hasTrailingSpace ? beforeCaret : `${beforeCaret} `;
    const trimmedAfter = afterCaret.replace(/^[ \t]+/, "");
    const nextDraft = `${paddedBefore}${trimmedAfter}`;
    return { nextDraft, nextCaret: paddedBefore.length };
  }

  // Case 4: General insertion at caret
  const needsSpace = beforeCaret.length > 0 && !/[\s/]$/.test(beforeCaret);
  const inserted = `${needsSpace ? " " : ""}@${cleanName} `;
  const trimmedAfter = afterCaret.replace(/^[ \t]+/, "");
  const nextDraft = `${beforeCaret}${inserted}${trimmedAfter}`;
  return { nextDraft, nextCaret: beforeCaret.length + inserted.length };
}

export function ChatStream({
  dockOpen,
  roomPanelOpen = false,
  onToggleDock,
  menuOpen = false,
  menuMuted = false,
  onToggleMenu,
  menuTriggerRef,
  menuPendingCount = 0,
  menuHasActive = false,
  rightFloatingInset = 0,
  onOpenRoomPanel,
  onOpenWorkflowPanel,
  onFocusLiveSurface,
  onSendToTerminal,
  onOpenThreadInfo,
  pendingInsert,
  onConsumeInsert,
}: ChatStreamProps) {
  const {
    snapshot,
    activeThreadId,
    sidebarCollapsed,
    setActiveSection,
    sendMessage,
    togglePinMessage,
    resolveActionCard,
    resolveReview,
    openDocInWorkspace,
    openMiniApp,
    openThread,
    refreshSnapshot,
    updateGroup,
    updateBot,
    updateThreadFlags,
  } = useAppState();

  const thread = snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0];
  const currentThreadId = thread?.id ?? "";

  const draftsMapRef = useRef<Map<string, string>>(new Map());
  const currentThreadIdRef = useRef<string>(currentThreadId);
  currentThreadIdRef.current = currentThreadId;

  const [draft, setDraftState] = useState<string>(() =>
    readSessionDraft(draftsMapRef.current, currentThreadId),
  );
  const draftRef = useRef<string>(draft);
  draftRef.current = draft;
  const [caretIndex, setCaretIndex] = useState<number>(0);
  const [composerFocused, setComposerFocused] = useState(false);

  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissedDraft, setSlashDismissedDraft] = useState<string | null>(null);

  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissedDraft, setMentionDismissedDraft] = useState<string | null>(null);

  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [attachedCapsule, setAttachedCapsule] = useState<FileContextCapsule | null>(null);
  const [attachedFileCapsules, setAttachedFileCapsules] = useState<EditorSelectionCapsule[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const [queuedMessages, setQueuedMessages] = useState<QueuedChatItem[]>([]);
  const [queueFlushTick, setQueueFlushTick] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [deletingRemovedThread, setDeletingRemovedThread] = useState(false);
  const [voiceHint, setVoiceHint] = useState<string | null>(null);

  // Bot Screen Modal target Bot ID
  const [screenModalBotId, setScreenModalBotId] = useState<string | null>(null);

  // Per-thread armed workflow rhythm ID, loop settings, & DM read-only discussion state
  const [armedRhythmByThread, setArmedRhythmByThread] = useState<Record<string, string | null>>({});
  const [loopOverrideByThread, setLoopOverrideByThread] = useState<
    Record<string, { loopEnabled: boolean; loopMaxRounds: number | null }>
  >({});
  const [dmDiscussionByThread, setDmDiscussionByThread] = useState<
    Record<string, DiscussionChannelState>
  >({});
  const [dmWorkflowTopModeByThread, setDmWorkflowTopModeByThread] = useState<
    Record<string, WorkflowTopMode>
  >({});
  const [singleTurnExecuteOverride, setSingleTurnExecuteOverride] = useState(false);
  const [conflictBannerDismissed, setConflictBannerDismissed] = useState(false);

  // Non-destructive Cmd+F Find Bar state
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState("");
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);

  // Pinned message jump cursor & flash highlight
  const [pinnedJumpCursor, setPinnedJumpCursor] = useState(0);
  const [flashMessageId, setFlashMessageId] = useState<string | null>(null);

  // Multi-select mode & batch actions
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedMessageIds, setSelectedMessageIds] = useState<Set<string>>(() => new Set());
  const [batchForwardTarget, setBatchForwardTarget] = useState<ForwardMessageTarget | null>(null);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [batchCopied, setBatchCopied] = useState(false);

  // 0ms instant Live Draft Bubble state immediately upon Send
  const [awaitingBotReply, setAwaitingBotReply] = useState<{
    threadId: string;
    botId?: string | null;
    at: number;
  } | null>(null);
  const [retryingMsgIds, setRetryingMsgIds] = useState<Set<string>>(() => new Set());
  const shownBotMessageIdsRef = useRef<Set<string>>(new Set());

  const lastMarkedReadRef = useRef<string>("");
  const lastSentGuardRef = useRef<{ threadId: string; text: string; at: number } | null>(null);
  const batchCopyTimerRef = useRef<number | null>(null);

  const [liveEngines, setLiveEngines] = useState<EngineAccountStatus[]>([]);

  const [plusMenu, setPlusMenu] = useState<{
    x: number;
    y: number;
    kind: "root" | "docs" | "mention" | "skills" | "presets";
  } | null>(null);
  const [threadMoreMenu, setThreadMoreMenu] = useState<{ x: number; y: number } | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesInnerRef = useRef<HTMLDivElement | null>(null);
  const rafScrollRef = useRef<number | null>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const prevThreadIdRef = useRef<string | undefined>(undefined);
  const prevMsgCountRef = useRef<number>(0);
  const prevLastMsgLenRef = useRef<number>(0);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const composerMirrorRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef<number>(0);
  const flushingQueueRef = useRef<boolean>(false);
  const isUnmountedRef = useRef<boolean>(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  const setDraft = useCallback((updater: string | ((prev: string) => string)) => {
    setDraftState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      persistSessionDraft(draftsMapRef.current, currentThreadIdRef.current, next);
      return next;
    });
  }, []);

  // Restore per-thread draft & clear transient composer attachments/capsules cleanly when switching threads
  useLayoutEffect(() => {
    if (!currentThreadId) return;
    const restored = readSessionDraft(draftsMapRef.current, currentThreadId);
    setDraftState(restored);
    setCaretIndex(restored.length);
    setReplyTo(null);
    setPendingAttachments([]);
    setAttachedCapsule(null);
    setAttachedFileCapsules([]);
    setSlashDismissedDraft(null);
    setMentionDismissedDraft(null);
    setPinnedJumpCursor(0);
    setScreenModalBotId(null);
    setMultiSelectMode(false);
    setSelectedMessageIds(new Set());
    setBatchForwardTarget(null);
  }, [currentThreadId]);

  // Fetch live engine models & quota on mount, on `3pace:engines-updated`, and when snapshot.models refreshes
  const snapshotModelsKey = useMemo(
    () => (snapshot.models ?? []).map((m) => m.id).join(","),
    [snapshot.models],
  );
  useEffect(() => {
    let cancelled = false;
    const loadEngines = () => {
      void desktopApi.fetchEnginesStatus().then((res) => {
        if (!cancelled && res?.engines) {
          setLiveEngines(res.engines);
        }
      });
    };
    loadEngines();
    window.addEventListener("3pace:engines-updated", loadEngines);
    return () => {
      cancelled = true;
      window.removeEventListener("3pace:engines-updated", loadEngines);
    };
  }, [snapshotModelsKey]);

  const insertMentionAtCaret = useCallback(
    (name: string) => {
      const currentDraft = draftRef.current;
      const el = inputRef.current;
      const liveCaret =
        el && document.activeElement === el && typeof el.selectionStart === "number"
          ? el.selectionStart
          : typeof el?.selectionStart === "number" && el.selectionStart > 0
            ? el.selectionStart
            : currentDraft.length;
      const { nextDraft, nextCaret } = insertMentionIntoDraft(currentDraft, liveCaret, name);
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      setCaretIndex(nextCaret);
      setMentionDismissedDraft(null);
      setMentionIndex(0);
      window.requestAnimationFrame(() => {
        const target = inputRef.current;
        if (target) {
          target.focus();
          target.setSelectionRange(nextCaret, nextCaret);
        }
      });
    },
    [setDraft],
  );

  // Consume staged external shares (macOS Share Extension / Finder) into composer draft & attachments
  const applyStagedComposerShares = useCallback(
    (targetId: string) => {
      if (!targetId) return;
      const items = drainStagedComposerShares(targetId);
      if (items.length === 0) return;
      const allAttachments: ChatAttachment[] = [];
      const textParts: string[] = [];
      const fileCaps: EditorSelectionCapsule[] = [];
      for (const item of items) {
        if (item.contextCapsules?.length) fileCaps.push(...item.contextCapsules);
        if (item.attachments && item.attachments.length > 0) {
          allAttachments.push(...item.attachments);
        }
        if (item.text?.trim()) {
          textParts.push(item.text.trim());
        }
      }
      if (allAttachments.length > 0) {
        setPendingAttachments((prev) => [...prev, ...allAttachments]);
      }
      if (fileCaps.length > 0) {
        setAttachedFileCapsules((prev) => [...prev, ...fileCaps]);
        setAttachedCapsule((curr) => curr ?? toLegacyCapsule(fileCaps[0]!));
      }
      if (textParts.length > 0) {
        const added = textParts.join("\n\n");
        setDraft((prev) => {
          const base = prev.trimEnd();
          const next = base ? `${base}\n\n${added}` : added;
          draftRef.current = next;
          setCaretIndex(next.length);
          return next;
        });
      }
      window.requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    },
    [setDraft],
  );

  useEffect(() => {
    if (!currentThreadId) return;
    applyStagedComposerShares(currentThreadId);
    const onStageShare = (e: Event) => {
      const detail = (e as CustomEvent<{ threadId?: string }>).detail;
      if (!detail?.threadId || detail.threadId === currentThreadId) {
        applyStagedComposerShares(currentThreadId);
      }
    };
    window.addEventListener(COMPOSER_SHARE_STAGE_EVENT, onStageShare);
    return () => window.removeEventListener(COMPOSER_SHARE_STAGE_EVENT, onStageShare);
  }, [currentThreadId, applyStagedComposerShares]);

  // Consume external text insertions (e.g. from RoomDetailSidebar @mention or RightDock)
  useEffect(() => {
    if (!pendingInsert) return;
    const mentionName =
      pendingInsert.mentionName ??
      pendingInsert.text.trim().match(/^@+([^\s@]+)$/)?.[1];
    if (mentionName) {
      insertMentionAtCaret(mentionName);
    } else {
      setDraft((prev) => {
        const base = prev.trimEnd();
        const next = base ? `${base} ${pendingInsert.text}` : pendingInsert.text;
        draftRef.current = next;
        setCaretIndex(next.length);
        return next;
      });
      window.requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    }
    onConsumeInsert?.();
  }, [pendingInsert, onConsumeInsert, insertMentionAtCaret, setDraft]);

  // Listen to Electron main browser:ai-navigate so AI browser_navigate automatically opens BrowserSplitPane
  useEffect(() => {
    const subscribe =
      window.threePace?.onBrowserAiNavigate ?? window.threePaceDesktop?.onBrowserAiNavigate;
    if (typeof subscribe !== "function") return;
    return subscribe((payload) => {
      if (!payload?.url) return;
      const targetRoom = (payload.roomId || "").trim();
      if (targetRoom && targetRoom !== "default" && currentThreadId && targetRoom !== currentThreadId) {
        return;
      }
      window.dispatchEvent(
        new CustomEvent(BROWSER_AI_NAVIGATE_EVENT, {
          detail: {
            roomId: targetRoom || currentThreadId || "default",
            url: payload.url,
            botName: payload.botName,
          },
        }),
      );
    });
  }, [currentThreadId]);

  // Listen to 🎯 指给 AI picked element fallback event when BrowserSplitPane is mounted without onPickElement
  useEffect(() => {
    const onPickedElement = (e: Event) => {
      const detail = (
        e as CustomEvent<{ roomId?: string; formattedRef?: string }>
      ).detail;
      const formattedRef = detail?.formattedRef?.trim();
      if (!formattedRef) return;
      if (detail?.roomId && currentThreadId && detail.roomId !== currentThreadId) return;
      setDraft((prev) => {
        const base = prev.trimEnd();
        const next = base ? `${base}\n${formattedRef}` : formattedRef;
        draftRef.current = next;
        setCaretIndex(next.length);
        return next;
      });
      window.requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    };
    window.addEventListener(BROWSER_PICK_ELEMENT_EVENT, onPickedElement);
    return () => window.removeEventListener(BROWSER_PICK_ELEMENT_EVENT, onPickedElement);
  }, [currentThreadId, setDraft]);

  // Bind Cmd+F / Ctrl+F inside ChatStream for non-destructive search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        if (document.querySelector(".tp-modal-backdrop")) return;
        e.preventDefault();
        setChatSearchOpen(true);
        window.requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Reset drag overlay if drag ends outside window
  useEffect(() => {
    const resetDrag = () => {
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
    };
    window.addEventListener("dragend", resetDrag);
    window.addEventListener("drop", resetDrag);
    return () => {
      window.removeEventListener("dragend", resetDrag);
      window.removeEventListener("drop", resetDrag);
    };
  }, []);

  const group = thread?.kind === "group" ? snapshot.groups.find((g) => g.id === thread.targetId) : undefined;
  const dmBot = thread?.kind === "bot_dm" ? snapshot.bots.find((b) => b.id === thread.targetId) : undefined;
  const dmFriend = thread?.kind === "friend_dm" ? snapshot.friends.find((f) => f.id === thread.targetId) : undefined;

  const isRemovedFriendDm = Boolean(
    thread?.kind === "friend_dm" &&
      (dmFriend as (Friend & { removedByPeer?: boolean }) | undefined)?.removedByPeer,
  );
  const isRemovedGroup = Boolean(
    thread?.kind === "group" &&
      (group as (Group & { removedByPeer?: boolean }) | undefined)?.removedByPeer,
  );
  const isRemovedByPeer = isRemovedFriendDm || isRemovedGroup;

  const resolvedProjectId = group?.projectId ?? thread?.projectId ?? null;
  const project = useMemo(
    () => (resolvedProjectId ? snapshot.projects.find((p) => p.id === resolvedProjectId) : undefined),
    [resolvedProjectId, snapshot.projects],
  );

  const messages = useMemo(
    () => (thread ? (snapshot.messagesByThread[thread.id] ?? []) : []),
    [snapshot.messagesByThread, thread],
  );

  const botMap = useMemo(
    () => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots],
  );

  const screenModalBot = useMemo(
    () => (screenModalBotId ? botMap.get(screenModalBotId) : undefined),
    [screenModalBotId, botMap],
  );

  const memberBots = useMemo(
    () =>
      group
        ? group.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b))
        : [],
    [group, botMap],
  );

  const effectiveRhythms = useMemo(
    () => resolveEffectiveRhythms(snapshot.coreWorkflows),
    [snapshot.coreWorkflows],
  );

  // Invalidate per-thread local armed rhythm override whenever the group's activeRhythmId or workflowMode changes externally
  const prevGroupRhythmSyncRef = useRef<{
    groupId?: string;
    activeRhythmId?: string | null;
    workflowMode?: Group["workflowMode"];
  }>({});
  useEffect(() => {
    const prev = prevGroupRhythmSyncRef.current;
    const nextGroupId = group?.id;
    const nextActiveRhythmId = group?.activeRhythmId ?? null;
    const nextWorkflowMode = group?.workflowMode;
    prevGroupRhythmSyncRef.current = {
      groupId: nextGroupId,
      activeRhythmId: nextActiveRhythmId,
      workflowMode: nextWorkflowMode,
    };
    if (
      nextGroupId &&
      prev.groupId === nextGroupId &&
      (prev.activeRhythmId !== nextActiveRhythmId || prev.workflowMode !== nextWorkflowMode) &&
      currentThreadId
    ) {
      setArmedRhythmByThread((curr) => {
        if (!Object.prototype.hasOwnProperty.call(curr, currentThreadId)) return curr;
        const copy = { ...curr };
        delete copy[currentThreadId];
        return copy;
      });
    }
  }, [currentThreadId, group?.id, group?.activeRhythmId, group?.workflowMode]);

  const armedRhythmId = useMemo<string | null>(() => {
    if (!currentThreadId) return null;
    if (Object.prototype.hasOwnProperty.call(armedRhythmByThread, currentThreadId)) {
      return armedRhythmByThread[currentThreadId] ?? null;
    }
    return group?.activeRhythmId ?? null;
  }, [currentThreadId, armedRhythmByThread, group?.activeRhythmId]);

  // Synchronously derive workflowMode from the newly selected rhythm so sends never pair a new rhythmId with a stale group.workflowMode
  const workflowMode = useMemo(() => {
    if (armedRhythmId) {
      const matched = effectiveRhythms.find((r) => r.id === armedRhythmId);
      if (matched) {
        return buildGroupPatchForRhythm(matched).workflowMode ?? "chat";
      }
    }
    return group?.workflowMode ?? "chat";
  }, [armedRhythmId, effectiveRhythms, group?.workflowMode]);

  const activeWorkflow = useMemo(() => {
    if (!group || workflowMode !== "orchestrated" || !group.activeWorkflowId) return undefined;
    return (snapshot.workflows ?? []).find((w) => w.id === group.activeWorkflowId);
  }, [group, workflowMode, snapshot.workflows]);

  const activeDiscussion = useMemo<DiscussionChannelState>(() => {
    if (group) {
      return group.discussionState ?? DEFAULT_DISCUSSION_STATE;
    }
    if (currentThreadId && dmDiscussionByThread[currentThreadId]) {
      return dmDiscussionByThread[currentThreadId]!;
    }
    const threadDisc = (
      thread as (typeof thread & { discussionState?: DiscussionChannelState | null }) | undefined
    )?.discussionState;
    if (threadDisc) {
      return threadDisc;
    }
    if (currentThreadId) {
      const cached = getCachedThreadDiscussion(currentThreadId);
      if (cached) return cached;
    }
    return DEFAULT_DISCUSSION_STATE;
  }, [group, currentThreadId, dmDiscussionByThread, thread]);

  const activeWorkflowTopMode = useMemo<WorkflowTopMode>(() => {
    if (group) {
      if (
        group.workflowTopMode === "none" ||
        group.workflowTopMode === "discuss" ||
        group.workflowTopMode === "execute"
      ) {
        return group.workflowTopMode;
      }
      if (group.discussionState?.enabled) return "discuss";
      if ((group.workflowMode && group.workflowMode !== "chat") || group.loopEnabled) {
        return "execute";
      }
      return "none";
    }
    if (currentThreadId && dmWorkflowTopModeByThread[currentThreadId]) {
      return dmWorkflowTopModeByThread[currentThreadId]!;
    }
    if (activeDiscussion.enabled) return "discuss";
    return "none";
  }, [group, currentThreadId, dmWorkflowTopModeByThread, activeDiscussion.enabled]);

  useEffect(() => {
    setSingleTurnExecuteOverride(false);
    setConflictBannerDismissed(false);
  }, [currentThreadId, activeWorkflowTopMode]);

  useEffect(() => {
    if (!draft.trim()) {
      setConflictBannerDismissed(false);
    }
  }, [draft]);

  const hasDiscussExecutionConflict = useMemo(() => {
    if (!activeDiscussion.enabled || activeDiscussion.oneShotWriteUnlocked) return false;
    const trimmed = draft.trim();
    if (trimmed.length < 3 || trimmed.startsWith("/")) return false;
    return DISCUSS_EXEC_INTENT_RE.test(trimmed);
  }, [activeDiscussion.enabled, activeDiscussion.oneShotWriteUnlocked, draft]);

  const handleChangeWorkflowTopMode = useCallback(
    (next: WorkflowTopMode) => {
      setSingleTurnExecuteOverride(false);
      setConflictBannerDismissed(false);
      if (group) {
        void updateGroup(group.id, {
          workflowTopMode: next,
          discussionState: {
            ...activeDiscussion,
            enabled: next === "discuss",
          },
        });
      } else if (currentThreadId) {
        const nextDisc: DiscussionChannelState = {
          ...activeDiscussion,
          enabled: next === "discuss",
        };
        setDmWorkflowTopModeByThread((prev) => ({ ...prev, [currentThreadId]: next }));
        setDmDiscussionByThread((prev) => ({
          ...prev,
          [currentThreadId]: nextDisc,
        }));
        setCachedThreadDiscussion(currentThreadId, nextDisc);
        window.dispatchEvent(
          new CustomEvent(THREAD_DISCUSSION_SYNC_EVENT, {
            detail: { threadId: currentThreadId, discussion: nextDisc },
          }),
        );
      }
    },
    [group, currentThreadId, activeDiscussion, updateGroup],
  );

  const handleChangeArmedRhythm = useCallback(
    (nextRhythmId: string | null, explicitRhythm?: CoreWorkflowRhythm) => {
      if (currentThreadId) {
        setArmedRhythmByThread((prev) => ({ ...prev, [currentThreadId]: nextRhythmId }));
      }
      if (group) {
        const rhythm =
          explicitRhythm ??
          (nextRhythmId ? effectiveRhythms.find((r) => r.id === nextRhythmId) : undefined);
        const patch: Partial<Group> = rhythm
          ? { ...buildGroupPatchForRhythm(rhythm), workflowTopMode: "execute" }
          : { activeRhythmId: nextRhythmId, workflowTopMode: "execute" };
        void updateGroup(group.id, patch);
      } else if (currentThreadId) {
        setDmWorkflowTopModeByThread((prev) => ({ ...prev, [currentThreadId]: "execute" }));
      }
    },
    [currentThreadId, group, effectiveRhythms, updateGroup],
  );

  const [greenlightingLatestBot, setGreenlightingLatestBot] = useState(false);

  const handleChangeDiscussion = useCallback(
    (next: DiscussionChannelState) => {
      const nextTopMode: WorkflowTopMode = next.enabled
        ? "discuss"
        : activeWorkflowTopMode === "discuss"
          ? "none"
          : activeWorkflowTopMode;
      if (currentThreadId) {
        setCachedThreadDiscussion(currentThreadId, next);
        window.dispatchEvent(
          new CustomEvent(THREAD_DISCUSSION_SYNC_EVENT, {
            detail: { threadId: currentThreadId, discussion: next },
          }),
        );
      }
      if (group) {
        void updateGroup(group.id, { discussionState: next, workflowTopMode: nextTopMode });
      } else if (currentThreadId) {
        setDmDiscussionByThread((prev) => ({ ...prev, [currentThreadId]: next }));
      }
    },
    [group, currentThreadId, activeWorkflowTopMode, updateGroup],
  );

  const [permissionModeByThread, setPermissionModeByThread] = useState<
    Record<string, ThreadPermissionMode>
  >({});

  const activePermissionMode = useMemo<ThreadPermissionMode>(() => {
    if (currentThreadId && permissionModeByThread[currentThreadId]) {
      return permissionModeByThread[currentThreadId]!;
    }
    return readThreadPermissionMode(currentThreadId, Boolean(activeDiscussion.enabled));
  }, [currentThreadId, permissionModeByThread, activeDiscussion.enabled]);

  const handleChangePermissionMode = useCallback(
    (nextMode: ThreadPermissionMode) => {
      if (currentThreadId) {
        writeThreadPermissionMode(currentThreadId, nextMode);
        setPermissionModeByThread((prev) => ({ ...prev, [currentThreadId]: nextMode }));
      }
      if (nextMode === "discuss") {
        handleChangeWorkflowTopMode("discuss");
        handleChangeDiscussion({
          ...activeDiscussion,
          enabled: true,
          style: "free",
          oneShotWriteUnlocked: false,
          unlockedAt: null,
        });
      } else {
        if (activeWorkflowTopMode === "discuss") {
          handleChangeWorkflowTopMode("none");
        }
        if (activeDiscussion.enabled) {
          handleChangeDiscussion({
            ...activeDiscussion,
            enabled: false,
            style: "free",
            oneShotWriteUnlocked: false,
            unlockedAt: null,
          });
        }
      }
    },
    [
      currentThreadId,
      activeDiscussion,
      activeWorkflowTopMode,
      handleChangeWorkflowTopMode,
      handleChangeDiscussion,
    ],
  );

  const [attachedWorkflowByThread, setAttachedWorkflowByThread] = useState<
    Record<string, AttachedWorkflowState | null>
  >({});
  const attachedWorkflow = currentThreadId
    ? (attachedWorkflowByThread[currentThreadId] ?? null)
    : null;

  const attachedWorkflowFlowKind = useMemo<WorkflowFlowKind>(() => {
    if (!attachedWorkflow) return "fluid";
    if (attachedWorkflow.flowKind) return attachedWorkflow.flowKind;
    if (attachedWorkflow.netId) {
      const matched = (snapshot.workflowNets ?? []).find((n) => n.id === attachedWorkflow.netId);
      if (matched) return resolveWorkflowNetFlowKind(matched);
    }
    return "fluid";
  }, [attachedWorkflow, snapshot.workflowNets]);

  const handleUpdateAttachedWorkflowPrefs = useCallback(
    (patch: Partial<Pick<AttachedWorkflowState, "modelTier" | "reasoningEffort">>) => {
      if (!currentThreadId) return;
      setAttachedWorkflowByThread((prev) => {
        const curr = prev[currentThreadId];
        if (!curr) return prev;
        return {
          ...prev,
          [currentThreadId]: {
            ...curr,
            ...patch,
          },
        };
      });
    },
    [currentThreadId],
  );

  useEffect(() => {
    const onAttachWorkflow = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          threadId?: string;
          netId?: string | null;
          detach?: boolean;
          ephemeral?: boolean;
          netName?: string;
          flowKind?: WorkflowFlowKind;
          nodes?: WorkflowNetNode[];
          edges?: WorkflowNetEdge[];
        }>
      ).detail;
      if (!detail?.threadId) return;
      if (detail.detach) {
        setAttachedWorkflowByThread((prev) => {
          if (!prev[detail.threadId!]) return prev;
          const next = { ...prev };
          delete next[detail.threadId!];
          return next;
        });
        return;
      }
      if (!detail.netName) return;
      const isEphemeral = Boolean(
        detail.ephemeral && Array.isArray(detail.nodes) && Array.isArray(detail.edges),
      );
      if (!isEphemeral && !detail.netId) return;
      const matchedNet = detail.netId
        ? (snapshot.workflowNets ?? []).find((n) => n.id === detail.netId)
        : undefined;
      const resolvedKind: WorkflowFlowKind =
        detail.flowKind ?? (matchedNet ? resolveWorkflowNetFlowKind(matchedNet) : "fluid");
      setAttachedWorkflowByThread((prev) => ({
        ...prev,
        [detail.threadId!]: isEphemeral
          ? {
              ephemeral: true,
              netName: detail.netName!,
              flowKind: resolvedKind,
              nodes: detail.nodes,
              edges: detail.edges,
              modelTier: "auto",
              reasoningEffort: "default",
              turnOverride: null,
            }
          : {
              netId: detail.netId!,
              netName: detail.netName!,
              flowKind: resolvedKind,
              modelTier: "auto",
              reasoningEffort: "default",
              turnOverride: null,
            },
      }));
      if (detail.threadId === currentThreadId) {
        window.requestAnimationFrame(() => inputRef.current?.focus());
      }
    };
    window.addEventListener(ATTACH_WORKFLOW_EVENT, onAttachWorkflow);
    return () => window.removeEventListener(ATTACH_WORKFLOW_EVENT, onAttachWorkflow);
  }, [currentThreadId, snapshot.workflowNets]);

  useEffect(() => {
    if (!currentThreadId) return;
    const onSync = (e: Event) => {
      const detail = (
        e as CustomEvent<{ threadId?: string; discussion?: DiscussionChannelState }>
      ).detail;
      if (detail?.threadId === currentThreadId && detail.discussion && !group) {
        setDmDiscussionByThread((prev) => ({ ...prev, [currentThreadId]: detail.discussion! }));
      }
    };
    window.addEventListener(THREAD_DISCUSSION_SYNC_EVENT, onSync);
    return () => window.removeEventListener(THREAD_DISCUSSION_SYNC_EVENT, onSync);
  }, [currentThreadId, group]);

  const [workflowEditorModal, setWorkflowEditorModal] = useState<{
    open: boolean;
    net: WorkflowNetDefinition | null;
    ephemeralMode: boolean;
    turnOverrideMode: boolean;
  }>({ open: false, net: null, ephemeralMode: true, turnOverrideMode: false });

  const handleOpenWorkflowEditor = useCallback(
    (opts?: { turnOverrideMode?: boolean; createNew?: boolean }) => {
      if (!currentThreadId) return;
      if (opts?.createNew) {
        setWorkflowEditorModal({
          open: true,
          net: null,
          ephemeralMode: false,
          turnOverrideMode: false,
        });
        return;
      }
      const isTurnOverride = Boolean(opts?.turnOverrideMode);
      if (attachedWorkflow) {
        const overrideNodes = attachedWorkflow.turnOverride?.nodes;
        const overrideEdges = attachedWorkflow.turnOverride?.edges;
        if (Array.isArray(overrideNodes) && Array.isArray(overrideEdges)) {
          const now = Date.now();
          setWorkflowEditorModal({
            open: true,
            net: {
              id: "",
              name: attachedWorkflow.turnOverride?.name || attachedWorkflow.netName,
              kind: attachedWorkflowFlowKind === "fixed" ? "standing" : "run",
              enabled: true,
              threadId: currentThreadId,
              projectId: resolvedProjectId ?? null,
              nodes: overrideNodes,
              edges: overrideEdges,
              createdAt: now,
              updatedAt: now,
            },
            ephemeralMode: !isTurnOverride && Boolean(attachedWorkflow.ephemeral),
            turnOverrideMode: isTurnOverride,
          });
          return;
        }
        if (
          attachedWorkflow.ephemeral &&
          Array.isArray(attachedWorkflow.nodes) &&
          Array.isArray(attachedWorkflow.edges)
        ) {
          const now = Date.now();
          setWorkflowEditorModal({
            open: true,
            net: {
              id: "",
              name: attachedWorkflow.netName,
              kind: attachedWorkflowFlowKind === "fixed" ? "standing" : "run",
              enabled: true,
              threadId: currentThreadId,
              projectId: resolvedProjectId ?? null,
              nodes: attachedWorkflow.nodes,
              edges: attachedWorkflow.edges,
              createdAt: now,
              updatedAt: now,
            },
            ephemeralMode: !isTurnOverride,
            turnOverrideMode: isTurnOverride,
          });
          return;
        }
        if (attachedWorkflow.netId) {
          const existingNet =
            (snapshot.workflowNets ?? []).find((n) => n.id === attachedWorkflow.netId) ?? null;
          setWorkflowEditorModal({
            open: true,
            net: isTurnOverride && existingNet ? { ...existingNet, id: "" } : existingNet,
            ephemeralMode: !isTurnOverride && !existingNet,
            turnOverrideMode: isTurnOverride,
          });
          return;
        }
      }
      setWorkflowEditorModal({
        open: true,
        net: null,
        ephemeralMode: !isTurnOverride,
        turnOverrideMode: isTurnOverride,
      });
    },
    [
      attachedWorkflow,
      attachedWorkflowFlowKind,
      currentThreadId,
      resolvedProjectId,
      snapshot.workflowNets,
    ],
  );

  const handleApplyWorkflowTurnOverride = useCallback(
    (override: TurnOverrideDraft | AttachedWorkflowTurnOverride | WorkflowNetDefinition) => {
      if (!currentThreadId) return;
      setAttachedWorkflowByThread((prev) => {
        const curr = prev[currentThreadId];
        if (!curr) return prev;
        const rec = override as Record<string, unknown>;
        const resolvedName =
          (typeof rec.netName === "string" && rec.netName.trim()) ||
          (typeof rec.name === "string" && rec.name.trim()) ||
          curr.netName;
        const resolvedFlowKind: WorkflowFlowKind | undefined =
          rec.workflowKind === "fixed" || rec.workflowKind === "fluid"
            ? rec.workflowKind
            : curr.flowKind;
        const normalized: AttachedWorkflowTurnOverride = {
          ...(rec as AttachedWorkflowTurnOverride),
          name: resolvedName,
          netName: resolvedName,
          ...(resolvedFlowKind ? { workflowKind: resolvedFlowKind } : {}),
          ...(Array.isArray(rec.nodes) ? { nodes: rec.nodes as WorkflowNetNode[] } : {}),
          ...(Array.isArray(rec.edges) ? { edges: rec.edges as WorkflowNetEdge[] } : {}),
        };
        return {
          ...prev,
          [currentThreadId]: {
            ...curr,
            ...(resolvedFlowKind ? { flowKind: resolvedFlowKind } : {}),
            turnOverride: normalized,
          },
        };
      });
      setWorkflowEditorModal((prev) => ({ ...prev, open: false }));
      window.requestAnimationFrame(() => inputRef.current?.focus());
    },
    [currentThreadId],
  );

  const handleWorkflowModalSaved = useCallback(
    (savedNet: WorkflowNetDefinition) => {
      if (!currentThreadId) return;
      if (workflowEditorModal.turnOverrideMode) {
        handleApplyWorkflowTurnOverride({
          name: savedNet.name,
          nodes: savedNet.nodes,
          edges: savedNet.edges,
        });
        return;
      }
      setAttachedWorkflowByThread((prev) => ({
        ...prev,
        [currentThreadId]: {
          netId: savedNet.id,
          netName: savedNet.name,
          flowKind: resolveWorkflowNetFlowKind(savedNet),
          modelTier: "auto",
          reasoningEffort: "default",
          turnOverride: null,
        },
      }));
      setWorkflowEditorModal((prev) => ({ ...prev, open: false }));
      window.requestAnimationFrame(() => inputRef.current?.focus());
    },
    [currentThreadId, handleApplyWorkflowTurnOverride, workflowEditorModal.turnOverrideMode],
  );

  const handleGreenlightAndLaunchFromBotMsg = useCallback(
    async (msg?: Message) => {
      if (greenlightingLatestBot || !currentThreadId) return;
      setGreenlightingLatestBot(true);
      try {
        const targetBotName = (
          (msg?.senderBotId ? botMap.get(msg.senderBotId)?.name : undefined) ??
          msg?.senderName ??
          ""
        ).trim();
        const res = await desktopApi.greenlightThread(currentThreadId, {
          ...(msg?.senderBotId ? { botId: msg.senderBotId } : {}),
          ...(targetBotName ? { botName: targetBotName } : {}),
          ...(msg?.id ? { messageId: msg.id } : {}),
        });
        if (res.ok) {
          if (!group) {
            const relockedDisc: DiscussionChannelState = {
              ...activeDiscussion,
              enabled: true,
              style: activeDiscussion.style ?? "free",
              oneShotWriteUnlocked: false,
              unlockedAt: null,
            };
            setDmDiscussionByThread((prev) => ({
              ...prev,
              [currentThreadId]: relockedDisc,
            }));
            setCachedThreadDiscussion(currentThreadId, relockedDisc);
            window.dispatchEvent(
              new CustomEvent(THREAD_DISCUSSION_SYNC_EVENT, {
                detail: { threadId: currentThreadId, discussion: relockedDisc },
              }),
            );
          }
          await refreshSnapshot();
        }
      } finally {
        setGreenlightingLatestBot(false);
      }
    },
    [greenlightingLatestBot, currentThreadId, group, activeDiscussion, botMap, refreshSnapshot],
  );

  void onOpenWorkflowPanel;

  // Sync per-thread loop override when group/thread snapshot updates externally
  const serverLoopEnabled = Boolean(group ? (group.loopEnabled ?? thread?.loopEnabled) : thread?.loopEnabled);
  const serverLoopMaxRounds: number | null =
    group && group.loopMaxRounds !== undefined
      ? group.loopMaxRounds
      : thread && thread.loopMaxRounds !== undefined
        ? thread.loopMaxRounds
        : 10;

  const activeLoopEnabled =
    currentThreadId && Object.prototype.hasOwnProperty.call(loopOverrideByThread, currentThreadId)
      ? loopOverrideByThread[currentThreadId]!.loopEnabled
      : serverLoopEnabled;

  const activeLoopMaxRounds: number | null =
    currentThreadId && Object.prototype.hasOwnProperty.call(loopOverrideByThread, currentThreadId)
      ? loopOverrideByThread[currentThreadId]!.loopMaxRounds
      : serverLoopMaxRounds;

  const handleChangeLoop = useCallback(
    (next: { loopEnabled: boolean; loopMaxRounds: number | null }) => {
      if (!currentThreadId) return;
      setLoopOverrideByThread((prev) => ({ ...prev, [currentThreadId]: next }));
      if (group) {
        void updateGroup(group.id, {
          loopEnabled: next.loopEnabled,
          loopMaxRounds: next.loopMaxRounds,
        });
      } else {
        void desktopApi
          .patchThread(currentThreadId, {
            loopEnabled: next.loopEnabled,
            loopMaxRounds: next.loopMaxRounds,
          })
          .then(() => refreshSnapshot())
          .catch(() => {});
      }
    },
    [currentThreadId, group, updateGroup, refreshSnapshot],
  );

  const handleEnterExecuteFromInterview = useCallback(
    (summaryMarkdown: string, _session: InterviewSession) => {
      handleChangeWorkflowTopMode("execute");
      if (!currentThreadId) return;
      const promptText = `请严格基于以上采访追问结论进入执行：\n\n${summaryMarkdown}`;
      void sendMessage(currentThreadId, promptText, {
        workflowMode: workflowMode === "chat" ? "solo" : workflowMode,
        workflowTopMode: "execute",
        discussion: { ...activeDiscussion, enabled: false },
        permissionMode: activePermissionMode === "discuss" ? "default" : activePermissionMode,
        rhythmId: armedRhythmId,
        loopEnabled: activeLoopEnabled,
        loopMaxRounds: activeLoopMaxRounds,
      });
    },
    [
      handleChangeWorkflowTopMode,
      currentThreadId,
      sendMessage,
      workflowMode,
      activeDiscussion,
      activePermissionMode,
      armedRhythmId,
      activeLoopEnabled,
      activeLoopMaxRounds,
    ],
  );

  const [groupRoutingTick, setGroupRoutingTick] = useState(0);

  useEffect(() => {
    const onRoutingChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ groupId?: string }>).detail;
      if (!group || !detail?.groupId || detail.groupId === group.id) {
        setGroupRoutingTick((t) => t + 1);
      }
    };
    window.addEventListener(GROUP_ROUTING_CHANGED_EVENT, onRoutingChanged);
    return () => window.removeEventListener(GROUP_ROUTING_CHANGED_EVENT, onRoutingChanged);
  }, [group?.id]);

  const effectiveGroupRouting = useMemo<GroupRecipientRouting>(() => {
    void groupRoutingTick;
    return resolveEffectiveGroupRouting(group);
  }, [group, groupRoutingTick]);

  const isBotBusyForInput = useCallback((b: Bot | undefined): boolean => {
    if (!b) return false;
    // Foreground has a single active turn slot: when b.busy is false, the foreground bot is idle
    // (background workers never lock foreground) and user messages must NEVER be trapped in "排队待发"
    // by a stale turnPhase.
    if (!b.busy) return false;
    if (b.turnPhase === "waiting_approval") return false;
    return true;
  }, []);

  const isBotActiveInThread = useCallback(
    (b: Bot | undefined, tid: string | undefined): boolean => {
      if (!b) return false;
      if (b.activeThreadId && tid && b.activeThreadId !== tid) return false;
      return isBotBusyForInput(b);
    },
    [isBotBusyForInput],
  );

  const isThreadBusy = useMemo(() => {
    if (dmBot) {
      return isBotActiveInThread(dmBot, currentThreadId);
    }
    return memberBots.some((b) => isBotActiveInThread(b, currentThreadId));
  }, [dmBot, memberBots, currentThreadId, isBotActiveInThread]);

  const isSpecificThreadBusy = useCallback(
    (tid: string): boolean => {
      const th = snapshot.threads.find((t) => t.id === tid);
      if (!th) return false;
      if (th.kind === "bot_dm") {
        const b = botMap.get(th.targetId);
        return isBotActiveInThread(b, tid);
      }
      if (th.kind === "group") {
        const g = snapshot.groups.find((gr) => gr.id === th.targetId);
        if (!g) return false;
        return g.memberBotIds.some((id) => {
          const b = botMap.get(id);
          return isBotActiveInThread(b, tid);
        });
      }
      return false;
    },
    [snapshot.threads, snapshot.groups, botMap, isBotActiveInThread],
  );

  const groupFriends = useMemo(
    () => (group ? snapshot.friends.filter((f) => group.memberFriendIds.includes(f.id)) : []),
    [group, snapshot.friends],
  );

  // Live Recipient Feedback calculation (works in group, friend_dm, and bot_dm)
  const explicitMentionBots = useMemo<Bot[]>(() => {
    if (!draft) return [];
    const pool = group ? memberBots : snapshot.bots;
    const matched: Bot[] = [];
    const lowerDraft = draft.toLowerCase();
    for (const b of pool) {
      const needle = b.name.toLowerCase();
      if (!needle) continue;
      const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?:^|\\s|\\/)@${escaped}(?:$|\\s|[，,。.!！?？:：])`, "i");
      if (re.test(lowerDraft)) {
        matched.push(b);
      }
    }
    return matched;
  }, [group, draft, memberBots, snapshot.bots]);

  const explicitMentionFriends = useMemo<Friend[]>(() => {
    if (!group || !draft || groupFriends.length === 0) return [];
    const matched: Friend[] = [];
    const lowerDraft = draft.toLowerCase();
    for (const f of groupFriends) {
      const needle = f.name.toLowerCase();
      if (!needle) continue;
      const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?:^|\\s|\\/)@${escaped}(?:$|\\s|[，,。.!！?？:：])`, "i");
      if (re.test(lowerDraft)) {
        matched.push(f);
      }
    }
    return matched;
  }, [group, draft, groupFriends]);

  const recipientBots = useMemo<Bot[]>(() => {
    if (!group) {
      if (explicitMentionBots.length > 0) return explicitMentionBots;
      return dmBot ? [dmBot] : [];
    }
    if (explicitMentionBots.length > 0) return explicitMentionBots;
    // If user only @mentioned human friend(s) in the group, no AI bot is targeted
    if (explicitMentionFriends.length > 0) return [];

    // Replying directly to a Bot's message takes precedence over auto/model routing
    if (replyTo?.senderBotId) {
      const replyBot = memberBots.find((b) => b.id === replyTo.senderBotId);
      if (replyBot) return [replyBot];
    }

    if (effectiveGroupRouting === "mention_only") {
      return [];
    }

    const isBotIdle = (b: Bot) => !isBotBusyForInput(b);

    if (effectiveGroupRouting.startsWith("model:")) {
      const parsed = parseModelRoutingKey(effectiveGroupRouting);
      if (!parsed) return [];
      const targetModel = parsed.modelId.trim().toLowerCase();
      const matchesModel = (b: Bot) =>
        b.model.trim().toLowerCase() === targetModel ||
        formatModelLabel(b.model).toLowerCase() === targetModel;

      let matchingModelBots: Bot[] = [];
      if (parsed.scope === "me") {
        matchingModelBots = memberBots.filter((b) => !b.isRemoteFriendBot && matchesModel(b));
      } else if (parsed.scope === "owner") {
        const targetOwner = (parsed.ownerId ?? "").trim().toLowerCase();
        matchingModelBots = memberBots.filter((b) => {
          if (!b.isRemoteFriendBot || !matchesModel(b)) return false;
          const bOwnerId = (b.ownerId ?? "").trim().toLowerCase();
          const bOwnerName = (b.ownerName ?? "").trim().toLowerCase();
          return (
            (bOwnerId !== "" && bOwnerId === targetOwner) ||
            (bOwnerName !== "" && bOwnerName === targetOwner)
          );
        });
      } else {
        // Legacy `model:<modelId>`: prefer own bots first, never routing to the wrong person's machine
        const ownMatches = memberBots.filter((b) => !b.isRemoteFriendBot && matchesModel(b));
        matchingModelBots =
          ownMatches.length > 0
            ? ownMatches
            : memberBots.filter((b) => b.isRemoteFriendBot && matchesModel(b));
      }

      if (matchingModelBots.length === 0) return [];
      const idleModelBot = matchingModelBots.find(isBotIdle);
      return idleModelBot ? [idleModelBot] : [matchingModelBots[0]!];
    }

    const hasFriendsInGroup =
      (group.memberFriendIds?.length ?? 0) > 0 ||
      memberBots.some((b) => b.isRemoteFriendBot);
    if (hasFriendsInGroup) {
      return [];
    }

    if (effectiveGroupRouting === "auto") {
      const idlePool = memberBots.filter(isBotIdle);
      const autoBot = resolveAutoMatchedBot(
        draft,
        idlePool.length > 0 ? idlePool : memberBots,
        snapshot.moduleRouting,
      );
      return autoBot ? [autoBot] : [];
    }

    // "by_member": @mention -> replyTo -> workflow step 0 -> defaultResponder
    if (workflowMode === "orchestrated" && activeWorkflow?.steps[0]?.botId) {
      const stepBot = botMap.get(activeWorkflow.steps[0].botId);
      if (stepBot) return [stepBot];
    }
    if (group.defaultResponder.kind === "bot") {
      const b = botMap.get(group.defaultResponder.botId) ?? memberBots[0];
      return b ? [b] : [];
    }
    if (group.defaultResponder.kind === "mention_only") {
      return [];
    }
    return memberBots[0] ? [memberBots[0]] : [];
  }, [
    group,
    dmBot,
    explicitMentionBots,
    explicitMentionFriends,
    effectiveGroupRouting,
    replyTo,
    workflowMode,
    activeWorkflow,
    botMap,
    memberBots,
    draft,
    snapshot.moduleRouting,
  ]);

  const recipientBotIds = useMemo(
    () => new Set<string>(recipientBots.map((b) => b.id)),
    [recipientBots],
  );

  const threadQueuedMessages = useMemo(
    () => (thread ? queuedMessages.filter((q) => q.threadId === thread.id) : []),
    [queuedMessages, thread],
  );

  const queuedBotIds = useMemo(() => {
    const ids = new Set<string>();
    for (const q of threadQueuedMessages) {
      for (const bid of q.targetBotIds) ids.add(bid);
    }
    return ids;
  }, [threadQueuedMessages]);

  const isQueuedItemBlocked = useCallback(
    (item: QueuedChatItem): boolean => {
      if (item.targetBotIds.length > 0) {
        return item.targetBotIds.some((id) => isBotBusyForInput(botMap.get(id)));
      }
      return isSpecificThreadBusy(item.threadId);
    },
    [botMap, isBotBusyForInput, isSpecificThreadBusy],
  );

  // Auto-flush next queued message strictly ONE AT A TIME serially when its target bots (or thread) become idle
  useEffect(() => {
    if (queuedMessages.length === 0 || flushingQueueRef.current) return;
    const readyItem = queuedMessages.find((item) => !isQueuedItemBlocked(item));
    if (!readyItem) return;

    flushingQueueRef.current = true;
    setQueuedMessages((prev) => prev.filter((q) => q.id !== readyItem.id));

    void sendMessage(readyItem.threadId, readyItem.text, {
      replyToId: readyItem.replyTo?.id ?? null,
      attachments: readyItem.attachments.length > 0 ? readyItem.attachments : undefined,
      contextCapsule: readyItem.contextCapsule,
      ...(readyItem.contextCapsules?.length ? { contextCapsules: readyItem.contextCapsules } : {}),
      workflowMode: readyItem.workflowMode,
      workflowTopMode: readyItem.workflowTopMode,
      targetBotId: readyItem.targetBotIds.length === 1 ? readyItem.targetBotIds[0] : undefined,
      recipientRouting: readyItem.recipientRouting,
      discussion: readyItem.discussion,
      permissionMode: readyItem.permissionMode,
      rhythmId: readyItem.rhythmId,
      loopEnabled: readyItem.loopEnabled,
      loopMaxRounds: readyItem.loopMaxRounds,
    })
      .catch(() => {
        if (!isUnmountedRef.current) {
          showVoiceHint("排队消息发送失败，请重试");
        }
      })
      .finally(() => {
        flushingQueueRef.current = false;
        if (!isUnmountedRef.current) {
          setQueueFlushTick((t) => t + 1);
        }
      });
  }, [queuedMessages, queueFlushTick, isQueuedItemBlocked, sendMessage]);

  const anyGroupBotActiveOrQueued = useMemo(
    () => memberBots.some((b) => isBotBusyForInput(b)),
    [memberBots, isBotBusyForInput],
  );

  const wakeMemberMessageIds = useMemo(() => {
    const ids = new Set<string>();
    if (!group || isRemovedByPeer || memberBots.length === 0) {
      return ids;
    }
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i];
      if (!m || m.role === "system") continue;
      ids.add(m.id);
    }
    return ids;
  }, [group, isRemovedByPeer, memberBots.length, messages]);

  const modelOptions = useMemo(
    () => buildLiveModelOptions(liveEngines, snapshot.models),
    [liveEngines, snapshot.models],
  );

  // Thinking Preset resolution
  const thinkingPresets = snapshot.thinkingPresets ?? [];
  const effectiveThinkingPresetId = useMemo(() => {
    if (group) {
      return group.thinkingPresetId !== undefined
        ? group.thinkingPresetId
        : (snapshot.activeThinkingPresetId ?? null);
    }
    return snapshot.activeThinkingPresetId ?? null;
  }, [group, snapshot.activeThinkingPresetId]);

  const activeThinkingPreset = useMemo(
    () =>
      effectiveThinkingPresetId && effectiveThinkingPresetId !== "none"
        ? thinkingPresets.find((p) => p.id === effectiveThinkingPresetId)
        : undefined,
    [effectiveThinkingPresetId, thinkingPresets],
  );

  const installedSkills = useMemo<SkillItem[]>(() => {
    const inst = snapshot.skills.filter((s) => s.installed);
    return inst.length > 0 ? inst : snapshot.skills;
  }, [snapshot.skills]);

  const lastMessageLength = messages[messages.length - 1]?.text.length ?? 0;

  const pinToBottom = useCallback(() => {
    if (rafScrollRef.current !== null) return;
    rafScrollRef.current = window.requestAnimationFrame(() => {
      rafScrollRef.current = null;
      const el = scrollContainerRef.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
    });
  }, []);

  // Instant Scroll-to-Latest on Thread Switch (frame 0, zero animation)
  useLayoutEffect(() => {
    if (rafScrollRef.current !== null) {
      window.cancelAnimationFrame(rafScrollRef.current);
      rafScrollRef.current = null;
    }
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
    isNearBottomRef.current = true;
    prevThreadIdRef.current = thread?.id;
    prevMsgCountRef.current = messages.length;
    prevLastMsgLenRef.current = lastMessageLength;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread?.id]);

  // Zero-flicker ResizeObserver auto-scroll: tracks streaming markdown, expanding task cards, and loading images
  useEffect(() => {
    const inner = messagesInnerRef.current;
    if (!inner || typeof ResizeObserver === "undefined") return;
    let prevHeight = inner.getBoundingClientRect().height;
    const ro = new ResizeObserver((entries) => {
      const nextHeight = entries[0]?.contentRect.height ?? inner.getBoundingClientRect().height;
      if (Math.abs(nextHeight - prevHeight) < 0.5) return;
      prevHeight = nextHeight;
      if (isNearBottomRef.current) {
        pinToBottom();
      }
    });
    ro.observe(inner);
    return () => {
      ro.disconnect();
      if (rafScrollRef.current !== null) {
        window.cancelAnimationFrame(rafScrollRef.current);
        rafScrollRef.current = null;
      }
    };
  }, [thread?.id, pinToBottom]);

  // Same-thread streaming deltas & newly arrived messages scroll handling (zero competing smooth scroll)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    if (prevThreadIdRef.current !== thread?.id) {
      prevThreadIdRef.current = thread?.id;
      prevMsgCountRef.current = messages.length;
      prevLastMsgLenRef.current = lastMessageLength;
      return;
    }

    const wasInitialEmpty = prevMsgCountRef.current === 0 && messages.length > 0;
    const isDeltaInSameMessage =
      messages.length === prevMsgCountRef.current && lastMessageLength !== prevLastMsgLenRef.current;
    const isNewMessage = messages.length > prevMsgCountRef.current;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const withinThreshold = isNearBottomRef.current || distanceFromBottom <= 160;

    if (wasInitialEmpty) {
      isNearBottomRef.current = true;
      el.scrollTop = el.scrollHeight;
    } else if (isDeltaInSameMessage) {
      if (withinThreshold) {
        pinToBottom();
      }
    } else if (isNewMessage) {
      const newest = messages[messages.length - 1];
      if (newest?.role === "user") {
        isNearBottomRef.current = true;
        pinToBottom();
      } else if (withinThreshold) {
        pinToBottom();
      }
    }

    prevMsgCountRef.current = messages.length;
    prevLastMsgLenRef.current = lastMessageLength;
  }, [thread?.id, messages, lastMessageLength, pinToBottom]);

  const handleStreamScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 160;
  }, []);

  const syncComposerMirror = useCallback(() => {
    const input = inputRef.current;
    const mirror = composerMirrorRef.current;
    if (!input || !mirror) return;
    const style = window.getComputedStyle(input);
    for (const prop of COMPOSER_MIRROR_LAYOUT_PROPS) {
      mirror.style.setProperty(prop, style.getPropertyValue(prop));
    }
    mirror.style.width = `${input.clientWidth}px`;
    mirror.scrollTop = input.scrollTop;
    mirror.scrollLeft = input.scrollLeft;
  }, []);

  // Auto-grow composer textarea & sync @mention mirror overlay
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(200, Math.max(24, el.scrollHeight))}px`;
    syncComposerMirror();
  }, [draft, syncComposerMirror]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let prevWidth = el.clientWidth;
    const ro = new ResizeObserver(() => {
      const nextWidth = el.clientWidth;
      if (nextWidth !== prevWidth) {
        prevWidth = nextWidth;
        el.style.height = "0px";
        el.style.height = `${Math.min(200, Math.max(24, el.scrollHeight))}px`;
      }
      syncComposerMirror();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncComposerMirror]);

  // Mention candidates for @ autocomplete & + menu (Humans ALWAYS first)
  const mentionCandidates = useMemo<MentionCandidateItem[]>(() => {
    const mapBotCandidate = (b: Bot): MentionCandidateItem => {
      const busyElsewhere = isBotBusyElsewhere(b, currentThreadId, snapshot.me.assistantBotId);
      const otherTitle =
        busyElsewhere && b.activeThreadId
          ? (snapshot.threads.find((t) => t.id === b.activeThreadId)?.title?.trim() || "其他对话")
          : undefined;
      return {
        id: b.id,
        name: b.name,
        subtitle: `${b.title || "AI"} · ${formatModelLabel(b.model)}`,
        bot: b,
        busyElsewhere,
        busyElsewhereTitle: otherTitle ? `正在「${otherTitle}」忙碌中` : undefined,
      };
    };
    if (group) {
      const friends = snapshot.friends.filter((f) => group.memberFriendIds.includes(f.id));
      return [
        ...friends.map((f) => ({
          id: f.id,
          name: f.name,
          subtitle: f.note || "好友",
          friend: f,
        })),
        ...memberBots.map(mapBotCandidate),
      ];
    }
    const list: MentionCandidateItem[] = [];
    if (dmFriend) {
      list.push({
        id: dmFriend.id,
        name: dmFriend.name,
        subtitle: dmFriend.note || "好友",
        friend: dmFriend,
      });
    }
    if (dmBot) {
      list.push(mapBotCandidate(dmBot));
    }
    return list;
  }, [group, memberBots, dmBot, dmFriend, snapshot.friends, snapshot.threads, snapshot.me.assistantBotId, currentThreadId]);

  // Current room member entities for inline [Avatar] Name chips in message bubbles
  const roomInlineMembers = useMemo<InlineMemberEntity[]>(() => {
    const list: InlineMemberEntity[] = [];
    const seen = new Set<string>();
    const add = (item: InlineMemberEntity) => {
      const key = item.name.trim().toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      list.push(item);
    };
    if (group) {
      for (const b of memberBots) {
        add({ id: b.id, name: b.name, kind: "bot", bot: b });
      }
      for (const f of groupFriends) {
        add({ id: f.id, name: f.name, kind: "human", avatarUrl: f.avatarUrl });
      }
    } else if (dmBot) {
      add({ id: dmBot.id, name: dmBot.name, kind: "bot", bot: dmBot });
    } else if (dmFriend) {
      add({ id: dmFriend.id, name: dmFriend.name, kind: "human", avatarUrl: dmFriend.avatarUrl });
    }
    if (snapshot.me?.name?.trim()) {
      add({
        id: snapshot.me.id || "me",
        name: snapshot.me.name,
        kind: "human",
        avatarUrl: snapshot.me.avatarUrl,
      });
    }
    return list;
  }, [group, memberBots, groupFriends, dmBot, dmFriend, snapshot.me]);

  const composerMentionAtoms = useMemo(
    () => findComposerMentionAtoms(draft, mentionCandidates),
    [draft, mentionCandidates],
  );

  const composerMirrorNodes = useMemo(() => {
    if (!draft) return null;
    if (composerMentionAtoms.length === 0) return draft;
    const nodes: ReactNode[] = [];
    let cursor = 0;
    for (const atom of composerMentionAtoms) {
      if (atom.start > cursor) {
        nodes.push(draft.slice(cursor, atom.start));
      }
      const chipInk = atom.candidate.bot ? botInk(atom.candidate.bot) : "var(--ink-primary)";
      nodes.push(
        <span
          key={`cm-${atom.start}`}
          className="tp-mention-editor-chip"
          style={{ "--tp-chip-ink": chipInk } as CSSProperties}
        >
          <span className="tp-mention-editor-chip-at">
            <span className="tp-mention-editor-chip-at-glyph" aria-hidden="true">
              {atom.raw[0]}
            </span>
            <span className="tp-mention-editor-chip-face">
              {atom.candidate.bot ? (
                <BotAvatar
                  bot={atom.candidate.bot}
                  size={14}
                  staticOnly
                  bleed
                  title={null}
                />
              ) : (
                <PersonAvatar
                  name={atom.candidate.name}
                  avatarUrl={atom.candidate.friend?.avatarUrl}
                  size={14}
                />
              )}
            </span>
          </span>
          <span>{atom.raw.slice(1)}</span>
        </span>,
      );
      cursor = atom.end;
    }
    if (cursor < draft.length) {
      nodes.push(draft.slice(cursor));
    }
    return nodes;
  }, [draft, composerMentionAtoms]);

  const slashSuggestions = useMemo<SlashSuggestion[]>(() => {
    if (!draft || slashDismissedDraft === draft) return [];

    const mapBotCmd = (
      bot: Bot,
      c: BotSlashCommand,
      label: string,
      showAvatar: boolean,
      applyStr: string,
    ): SlashSuggestion => ({
      key: `${bot.id}:${c.id}`,
      bot,
      label,
      description: c.description || c.promptTemplate,
      showAvatar,
      apply: () => applyStr,
    });

    const buildSkillItems = (q: string): SlashSuggestion[] =>
      installedSkills
        .filter((sk) => {
          const hay = `skill ${sk.slug} ${sk.name} ${sk.description}`.toLowerCase();
          return !q || hay.includes(q);
        })
        .map((sk) => ({
          key: `skill:${sk.id}`,
          label: `/${sk.slug}`,
          description: `${sk.name} · ${sk.description}`,
          showAvatar: false,
          isSkill: true,
          apply: () => `/${sk.slug} `,
        }));

    const atSlashMatch = draft.match(/^(.*)@([^\s]+)\s+\/([^\s]*)$/);
    if (atSlashMatch) {
      const prefix = atSlashMatch[1] ?? "";
      const botNameQuery = (atSlashMatch[2] ?? "").toLowerCase();
      const cmdQuery = (atSlashMatch[3] ?? "").toLowerCase();
      const pool = group ? memberBots : dmBot ? [dmBot] : snapshot.bots;
      const matchedBot =
        pool.find((b) => b.name.toLowerCase() === botNameQuery) ??
        snapshot.bots.find((b) => b.name.toLowerCase() === botNameQuery);
      if (!matchedBot?.slashCommands?.length) return [];
      return matchedBot.slashCommands
        .filter(
          (c) =>
            !cmdQuery ||
            c.command.toLowerCase().includes(cmdQuery) ||
            c.description.toLowerCase().includes(cmdQuery),
        )
        .map((c) =>
          mapBotCmd(matchedBot, c, `/${c.command}`, false, `${prefix}@${matchedBot.name} /${c.command} `),
        );
    }

    if (dmBot && !group) {
      const dmMatch = draft.match(/^\/([^\s]*)$/);
      if (!dmMatch) return [];
      const q = (dmMatch[1] ?? "").toLowerCase();
      const botCmds = (dmBot.slashCommands ?? [])
        .filter((c) => !q || c.command.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
        .map((c) => mapBotCmd(dmBot, c, `/${c.command}`, false, `/${c.command} `));
      return [...botCmds, ...buildSkillItems(q)];
    }

    if (group) {
      const slashAtCmdMatch = draft.match(/^\/@([^\s]+)\s+([^\s]*)$/);
      if (slashAtCmdMatch) {
        const botNameQuery = (slashAtCmdMatch[1] ?? "").toLowerCase();
        const cmdQuery = (slashAtCmdMatch[2] ?? "").replace(/^\/+/, "").toLowerCase();
        const matchedBot = memberBots.find((b) => b.name.toLowerCase() === botNameQuery);
        if (!matchedBot?.slashCommands?.length) return [];
        return matchedBot.slashCommands
          .filter(
            (c) =>
              !cmdQuery ||
              c.command.toLowerCase().includes(cmdQuery) ||
              c.description.toLowerCase().includes(cmdQuery),
          )
          .map((c) =>
            mapBotCmd(matchedBot, c, `/@${matchedBot.name} ${c.command}`, true, `/@${matchedBot.name} ${c.command} `),
          );
      }

      const groupSlashMatch = draft.match(/^\/([^\s]*)$/);
      if (groupSlashMatch) {
        const rawQ = (groupSlashMatch[1] ?? "").toLowerCase();
        const q = rawQ.replace(/^@/, "");
        const items: SlashSuggestion[] = [];
        for (const bot of memberBots) {
          if (!bot.slashCommands?.length) continue;
          for (const c of bot.slashCommands) {
            const hay = `${bot.name} ${c.command} ${c.description}`.toLowerCase();
            if (!q || hay.includes(q)) {
              items.push(mapBotCmd(bot, c, `/@${bot.name} ${c.command}`, true, `/@${bot.name} ${c.command} `));
            }
          }
        }
        return [...items, ...buildSkillItems(q)];
      }
    }

    const fallbackSlash = draft.match(/^\/([^\s]*)$/);
    if (fallbackSlash) {
      return buildSkillItems((fallbackSlash[1] ?? "").toLowerCase());
    }

    return [];
  }, [draft, slashDismissedDraft, group, memberBots, dmBot, snapshot.bots, installedSkills]);

  // Inline @ Mention Autocomplete detection
  const mentionQueryState = useMemo(() => {
    if (!draft || mentionDismissedDraft === draft || slashSuggestions.length > 0) return null;
    const safeCaret = Math.min(Math.max(0, caretIndex), draft.length);
    const beforeCaret = draft.slice(0, safeCaret);
    const match = beforeCaret.match(/(^|\s)@+([^\s@/]*)$/);
    if (!match) return null;

    const query = (match[2] ?? "").toLowerCase();
    const items = mentionCandidates.filter(
      (c) => !query || c.name.toLowerCase().includes(query) || c.subtitle.toLowerCase().includes(query),
    );
    if (items.length === 0) return null;

    return { items };
  }, [draft, caretIndex, mentionDismissedDraft, slashSuggestions.length, mentionCandidates]);

  const activeSlashIndex = slashSuggestions.length > 0 ? Math.min(slashIndex, slashSuggestions.length - 1) : 0;
  const activeMentionIndex = useMemo(() => {
    const items = mentionQueryState?.items ?? [];
    if (items.length === 0) return -1;
    const clamped = Math.min(Math.max(0, mentionIndex), items.length - 1);
    if (!items[clamped]?.busyElsewhere) return clamped;
    return items.findIndex((item) => !item.busyElsewhere);
  }, [mentionQueryState, mentionIndex]);

  useEffect(() => {
    setSlashIndex(0);
    setMentionIndex(0);
  }, [draft, thread?.id]);

  // Cleanup active voice recording & media stream cleanly on unmount
  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      try {
        const rec = mediaRecorderRef.current;
        if (rec) {
          rec.ondataavailable = null;
          rec.onstop = null;
          if (rec.state !== "inactive") {
            rec.stop();
          }
        }
      } catch {
        // ignore
      }
      mediaRecorderRef.current = null;
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
      audioChunksRef.current = [];
    };
  }, []);

  // Pre-match ReviewDiffItems to messages in this thread without duplicating across adjacent messages
  const reviewDiffsByMessageId = useMemo(() => {
    const map = new Map<string, ReviewDiffItem[]>();
    if (!thread) return map;
    const threadDiffs = snapshot.reviewDiffs.filter((r) => r.threadId === thread.id);
    if (threadDiffs.length === 0) return map;

    const botMessages = messages.filter((m) => m.role === "bot");
    for (const rev of threadDiffs) {
      let matchedMsg = botMessages.find((m) => m.reviewDiffIds?.includes(rev.id));
      if (!matchedMsg) {
        let bestDelta = Infinity;
        for (const m of botMessages) {
          if (m.senderBotId && m.senderBotId === rev.botId) {
            const delta = Math.abs(rev.createdAt - m.createdAt);
            if (delta <= 15_000 && delta < bestDelta) {
              bestDelta = delta;
              matchedMsg = m;
            }
          }
        }
      }
      if (matchedMsg) {
        const list = map.get(matchedMsg.id) ?? [];
        list.push(rev);
        map.set(matchedMsg.id, list);
      }
    }
    return map;
  }, [snapshot.reviewDiffs, thread, messages]);

  // Pinned messages in current thread
  const pinnedMessages = useMemo(() => messages.filter((m) => m.pinned), [messages]);

  // Non-destructive Cmd+F search matches (keeps ALL messages visible)
  const searchMatchIds = useMemo(() => {
    const q = chatSearchQuery.trim().toLowerCase();
    if (!chatSearchOpen || !q) return [];
    return messages
      .filter((m) => m.text.toLowerCase().includes(q) || (m.senderName ?? "").toLowerCase().includes(q))
      .map((m) => m.id);
  }, [messages, chatSearchOpen, chatSearchQuery]);

  const searchMatchSet = useMemo(() => new Set<string>(searchMatchIds), [searchMatchIds]);
  const safeSearchIndex =
    searchMatchIds.length > 0 ? Math.min(activeSearchIndex, searchMatchIds.length - 1) : 0;
  const activeSearchMatchId = searchMatchIds[safeSearchIndex] ?? null;

  const pendingJumpRef = useRef<{ threadId: string; messageId: string } | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const scrollToMessageById = useCallback((messageId: string, flash = false) => {
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(messageId)
      : messageId.replace(/"/g, '\\"');
    const el =
      document.querySelector<HTMLElement>(`[data-message-id="${escaped}"]`) ??
      document.getElementById(`msg-${messageId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (flash) {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      setFlashMessageId(null);
      window.requestAnimationFrame(() => {
        setFlashMessageId(messageId);
        flashTimerRef.current = window.setTimeout(() => {
          flashTimerRef.current = null;
          setFlashMessageId((curr) => (curr === messageId ? null : curr));
        }, 1550);
      });
    }
  }, []);

  useEffect(() => {
    const onJumpToMessage = (ev: Event) => {
      const detail = (ev as CustomEvent<{ threadId?: string; messageId?: string }>).detail;
      if (!detail?.messageId) return;
      if (detail.threadId && detail.threadId !== currentThreadIdRef.current) {
        pendingJumpRef.current = { threadId: detail.threadId, messageId: detail.messageId };
        openThread(detail.threadId);
        return;
      }
      scrollToMessageById(detail.messageId, true);
    };
    window.addEventListener("3pace:jump-to-message", onJumpToMessage);
    return () => {
      window.removeEventListener("3pace:jump-to-message", onJumpToMessage);
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, [openThread, scrollToMessageById]);

  useEffect(() => {
    const pending = pendingJumpRef.current;
    if (!pending || pending.threadId !== currentThreadId) return;
    pendingJumpRef.current = null;
    window.requestAnimationFrame(() => {
      scrollToMessageById(pending.messageId, true);
    });
  }, [currentThreadId, messages.length, scrollToMessageById]);

  // Jump to last match when search query changes
  useEffect(() => {
    if (!chatSearchOpen || searchMatchIds.length === 0) {
      setActiveSearchIndex(0);
      return;
    }
    const lastIdx = searchMatchIds.length - 1;
    setActiveSearchIndex(lastIdx);
    const targetId = searchMatchIds[lastIdx];
    if (targetId) {
      scrollToMessageById(targetId);
    }
  }, [chatSearchQuery, chatSearchOpen, searchMatchIds.length, scrollToMessageById]);

  const stepSearchMatch = (dir: -1 | 1) => {
    if (searchMatchIds.length === 0) return;
    const nextIdx = (safeSearchIndex + dir + searchMatchIds.length) % searchMatchIds.length;
    setActiveSearchIndex(nextIdx);
    const targetId = searchMatchIds[nextIdx];
    if (targetId) {
      scrollToMessageById(targetId);
    }
  };

  // Confirm-Before-Render partition + lookup maps (declared unconditionally before early return)
  const messageById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  const { visibleMessages, suppressedPendingMessages } = useMemo(() => {
    const rawVisible: Message[] = [];
    const suppressed: Message[] = [];
    for (const m of messages) {
      // Hide historical context compaction divider notices silently
      if (m.role === "system" && typeof m.text === "string" && m.text.includes("已压缩上下文以保持响应速度")) {
        continue;
      }
      // Hide internal bot-to-bot / workflow dispatch & completion relay messages
      const mFlags = m as Message & {
        visibility?: "public" | "internal";
        hiddenDispatch?: boolean;
        internalBotComm?: boolean;
      };
      if (mFlags.visibility === "internal") {
        continue;
      }
      if (mFlags.visibility !== "public") {
        // Legacy fallback for persisted records without structured `visibility`
        const isHiddenDispatch = mFlags.hiddenDispatch === true || mFlags.internalBotComm === true;
        const trimmedText = typeof m.text === "string" ? m.text.trim() : "";
        const isLegacyAssignmentRelay =
          m.role === "system" && /^-\s+\S+（已完成）[:：]/.test(trimmedText);
        if (
          isHiddenDispatch ||
          isLegacyAssignmentRelay ||
          (trimmedText.length > 0 && /^@\S+\s+\[工作流「/.test(trimmedText))
        ) {
          continue;
        }
      }
      const diffsCount = reviewDiffsByMessageId.get(m.id)?.length ?? 0;
      const isAlreadyShown = m.role === "bot" && shownBotMessageIdsRef.current.has(m.id);
      if (!isAlreadyShown && (isEmptyBotPlaceholder(m, diffsCount) || isUnconfirmedPendingMessage(m, diffsCount))) {
        suppressed.push(m);
      } else {
        rawVisible.push(m);
      }
    }

    // 1) Deduplicate task_card / liveTaskCard messages sharing the same liveTaskCard.taskLineId:
    //    keep the most terminal / latest one in place, dropping stale duplicate running cards.
    const terminalPhases = new Set(["completed", "failed", "cancelled"]);
    const taskCardScore = (m: Message, idx: number): number => {
      const card = m.liveTaskCard;
      const phase = String(card?.phase ?? "");
      const phaseRank = terminalPhases.has(phase)
        ? 3_000_000_000_000
        : phase === "summarizing"
          ? 2_000_000_000_000
          : 1_000_000_000_000;
      const updated = card?.updatedAt || m.createdAt || 0;
      return phaseRank + updated + idx;
    };
    const winnerIndexByTaskLineId = new Map<string, { idx: number; score: number }>();
    for (let i = 0; i < rawVisible.length; i += 1) {
      const m = rawVisible[i]!;
      const tlId = m.liveTaskCard?.taskLineId?.trim();
      if (!tlId) continue;
      const score = taskCardScore(m, i);
      const prev = winnerIndexByTaskLineId.get(tlId);
      if (!prev || score >= prev.score) {
        winnerIndexByTaskLineId.set(tlId, { idx: i, score });
      }
    }
    const dedupedVisible = rawVisible.filter((m, idx) => {
      const tlId = m.liveTaskCard?.taskLineId?.trim();
      if (!tlId) return true;
      return winnerIndexByTaskLineId.get(tlId)?.idx === idx;
    });

    // 2) Hide empty-text bot messages carrying only toolCalls/toolTrace (zero text, zero attachments,
    //    zero liveTaskCard) when followed by a task card or reply from the same bot within 2 minutes.
    const getBotIdentity = (m: Message): string | null => {
      const rm = m as Message & { isRemoteFriend?: boolean; senderFriendId?: string | null; botId?: string | null };
      if (m.role !== "bot" || rm.isRemoteFriend || rm.senderFriendId) return null;
      return (
        m.senderBotId?.trim() ||
        rm.botId?.trim() ||
        m.liveTaskCard?.leadBotId?.trim() ||
        m.senderName?.trim().toLowerCase() ||
        null
      );
    };
    const visible = dedupedVisible.filter((m, idx) => {
      const rm = m as Message & {
        streaming?: boolean;
        toolCalls?: unknown[];
        toolTrace?: unknown[];
        isRemoteFriend?: boolean;
        senderFriendId?: string | null;
      };
      if (m.role !== "bot" || rm.isRemoteFriend || rm.senderFriendId || rm.streaming) return true;
      const hasToolOnly =
        (Array.isArray(rm.toolCalls) && rm.toolCalls.length > 0) ||
        (Array.isArray(rm.toolTrace) && rm.toolTrace.length > 0);
      const isEmptyTextToolOnly =
        hasToolOnly &&
        !(m.text || "").trim() &&
        !(m.attachments && m.attachments.length > 0) &&
        !m.liveTaskCard &&
        !m.actionCard &&
        !m.blindResult &&
        !m.skillShare &&
        !m.interviewSession;
      if (!isEmptyTextToolOnly) return true;
      const myBotKey = getBotIdentity(m);
      if (!myBotKey) return true;
      for (let j = idx + 1; j < dedupedVisible.length; j += 1) {
        const next = dedupedVisible[j]!;
        const gapMs = (next.createdAt ?? 0) - (m.createdAt ?? 0);
        if (gapMs > 2 * 60_000) break;
        if (gapMs < 0) continue;
        const nextBotKey = getBotIdentity(next);
        if (nextBotKey && nextBotKey === myBotKey) {
          const nextHasCardOrReply =
            Boolean(next.liveTaskCard) ||
            next.kind === "task_card" ||
            Boolean((next.text || "").trim()) ||
            Boolean(next.attachments && next.attachments.length > 0);
          if (nextHasCardOrReply) return false;
        }
      }
      return true;
    });

    for (const m of visible) {
      if (m.role === "bot") {
        shownBotMessageIdsRef.current.add(m.id);
      }
    }
    if (shownBotMessageIdsRef.current.size > 1200) {
      const keep = new Set(visible.filter((m) => m.role === "bot").map((m) => m.id));
      shownBotMessageIdsRef.current = keep;
    }

    return { visibleMessages: visible, suppressedPendingMessages: suppressed };
  }, [messages, reviewDiffsByMessageId]);

  const triggeredByMeMsgIds = useMemo(() => {
    const set = new Set<string>();
    let lastHumanWasMe = false;
    for (const m of visibleMessages) {
      const rm = m as Message & {
        isRemoteFriend?: boolean;
        senderFriendId?: string | null;
        botId?: string | null;
        triggeredByUserId?: string | null;
      };
      const isMeHuman = m.role === "user" && !rm.isRemoteFriend && !rm.senderFriendId;
      const isRemoteHuman = Boolean(
        rm.isRemoteFriend ||
          rm.senderFriendId ||
          (!m.senderBotId &&
            !rm.botId &&
            !m.actionCard?.botId &&
            m.role !== "user" &&
            m.role !== "system"),
      );
      if (isMeHuman) {
        lastHumanWasMe = true;
      } else if (isRemoteHuman) {
        lastHumanWasMe = false;
      } else {
        let triggeredByMe = lastHumanWasMe;
        if (rm.triggeredByUserId === "me") {
          triggeredByMe = true;
        } else if (typeof rm.triggeredByUserId === "string" && rm.triggeredByUserId.trim()) {
          triggeredByMe = false;
        } else if (m.replyToId) {
          // Walk up replyToId chain (up to 6 hops) to find the originating human message if any
          let cursor: Message | undefined = messageById.get(m.replyToId);
          let hops = 0;
          while (cursor && hops < 6) {
            const rc = cursor as Message & {
              isRemoteFriend?: boolean;
              senderFriendId?: string | null;
              triggeredByUserId?: string | null;
            };
            if (rc.triggeredByUserId === "me") {
              triggeredByMe = true;
              break;
            }
            if (typeof rc.triggeredByUserId === "string" && rc.triggeredByUserId.trim()) {
              triggeredByMe = false;
              break;
            }
            if (cursor.role === "user" && !rc.isRemoteFriend && !rc.senderFriendId) {
              triggeredByMe = true;
              break;
            }
            if (rc.isRemoteFriend || rc.senderFriendId) {
              triggeredByMe = false;
              break;
            }
            cursor = cursor.replyToId ? messageById.get(cursor.replyToId) : undefined;
            hops += 1;
          }
        }
        if (triggeredByMe) {
          set.add(m.id);
        }
      }
    }
    return set;
  }, [visibleMessages, messageById]);

  const hasActiveSuppressedPlanning = useMemo(() => {
    if (suppressedPendingMessages.length === 0) return false;
    const lastMsg = messages[messages.length - 1];
    if (!lastMsg) return false;
    // Only show "正在规划与确认方案…" if the thread is actively busy OR the latest message itself
    // is a recent (< 3m) non-terminal pending message whose taskLine hasn't been cancelled/finished.
    return suppressedPendingMessages.some((m) => {
      const linkedTaskLine = m.liveTaskCard?.taskLineId
        ? snapshot.taskLines.find((tl) => tl.id === m.liveTaskCard?.taskLineId)
        : undefined;
      const tlStatus = String(linkedTaskLine?.status ?? "");
      if (
        linkedTaskLine &&
        (tlStatus === "cancelled" ||
          tlStatus === "stopped" ||
          tlStatus === "completed" ||
          tlStatus === "done" ||
          tlStatus === "failed")
      ) {
        return false;
      }
      if (isThreadBusy) return true;
      return m.id === lastMsg.id && Date.now() - (m.createdAt ?? 0) < 900_000;
    });
  }, [suppressedPendingMessages, messages, snapshot.taskLines, isThreadBusy]);

  const blindTaskLineIdByMsgId = useMemo(() => {
    const map = new Map<string, string | null>();
    if (!currentThreadId) return map;
    for (const msg of visibleMessages) {
      if (!msg.blindResult) continue;
      const matched =
        msg.liveTaskCard?.taskLineId ??
        snapshot.taskLines.find(
          (tl) =>
            tl.threadId === currentThreadId &&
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
  }, [visibleMessages, snapshot.taskLines, currentThreadId]);

  // Stabilized callbacks for React.memo(MessageBubbleRow) so SSE updates don't flash unrelated rows
  const focusLiveSurface = useCallback(
    (
      surface: "file" | "terminal" | "web",
      opts?: { docId?: string | null; reviewId?: string | null; botId?: string | null },
    ) => {
      if (onFocusLiveSurface) {
        onFocusLiveSurface(surface, opts);
      } else if (!dockOpen) {
        onToggleDock();
      }
    },
    [onFocusLiveSurface, dockOpen, onToggleDock],
  );

  const handleReplyMessage = useCallback((m: Message) => {
    setReplyTo(m);
    inputRef.current?.focus();
  }, []);

  const handleTogglePinMessage = useCallback(
    (m: Message) => {
      const tid = currentThreadIdRef.current;
      if (!tid) return;
      void togglePinMessage(tid, m.id, !m.pinned);
    },
    [togglePinMessage],
  );

  const handleEnterMultiSelect = useCallback((messageId: string) => {
    setMultiSelectMode(true);
    setSelectedMessageIds(new Set([messageId]));
  }, []);

  const handleToggleSelectMessage = useCallback((messageId: string) => {
    setSelectedMessageIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) {
        next.delete(messageId);
      } else {
        next.add(messageId);
      }
      return next;
    });
  }, []);

  const handleExitMultiSelect = useCallback(() => {
    setMultiSelectMode(false);
    setSelectedMessageIds(new Set());
  }, []);

  useEffect(() => {
    if (!multiSelectMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".tp-modal-backdrop")) {
        e.preventDefault();
        handleExitMultiSelect();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [multiSelectMode, handleExitMultiSelect]);

  useEffect(() => {
    return () => {
      if (batchCopyTimerRef.current !== null) {
        window.clearTimeout(batchCopyTimerRef.current);
        batchCopyTimerRef.current = null;
      }
    };
  }, []);

  // Mark friend_dm / group threads read when viewing & when new incoming messages arrive
  const latestMessageId = messages.length > 0 ? messages[messages.length - 1]!.id : null;
  useEffect(() => {
    if (!thread) return;
    if (thread.kind !== "friend_dm" && thread.kind !== "group") return;
    const threadId = thread.id;
    let timerId: number | null = null;

    const triggerRead = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      const key = `${threadId}:${latestMessageId ?? "empty"}`;
      if (lastMarkedReadRef.current === key) return;
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        timerId = null;
        if (typeof document !== "undefined" && document.hidden) return;
        lastMarkedReadRef.current = key;
        void desktopApi.markThreadRead(threadId, latestMessageId);
      }, 150);
    };

    triggerRead();
    const onVisibilityOrFocus = () => triggerRead();
    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
    };
  }, [thread?.id, thread?.kind, latestMessageId]);

  // Clear 0ms awaitingBotReply once a bot message appears or thread changes
  useEffect(() => {
    if (!awaitingBotReply) return;
    if (awaitingBotReply.threadId !== currentThreadId) {
      setAwaitingBotReply(null);
      return;
    }
    const lastVisible = visibleMessages[visibleMessages.length - 1] as
      | (Message & { streaming?: boolean; isRemoteFriend?: boolean; senderFriendId?: string | null })
      | undefined;
    if (
      lastVisible &&
      lastVisible.role === "bot" &&
      !lastVisible.isRemoteFriend &&
      !lastVisible.senderFriendId &&
      (lastVisible.streaming === true || (lastVisible.createdAt ?? 0) >= awaitingBotReply.at - 1000)
    ) {
      setAwaitingBotReply(null);
    }
  }, [awaitingBotReply, currentThreadId, visibleMessages]);

  const handleResolveCardCallback = useCallback(
    (
      cardId: string,
      decision: "approved_once" | "approved_always" | "denied" | "signed_in",
    ) => {
      void resolveActionCard(cardId, decision);
    },
    [resolveActionCard],
  );

  const handleResolveReviewCallback = useCallback(
    (reviewId: string, decision: "accepted" | "reverted") => {
      void resolveReview(reviewId, decision);
    },
    [resolveReview],
  );

  const handlePreviewDiffCallback = useCallback(
    (rev: ReviewDiffItem) => {
      focusLiveSurface("file", {
        docId: rev.docId ?? null,
        reviewId: rev.id,
        botId: rev.botId,
      });
    },
    [focusLiveSurface],
  );

  const handleOpenDocCallback = useCallback(
    (docId: string) => {
      const tid = currentThreadIdRef.current;
      openDocInWorkspace(docId, { summonThreadId: tid || undefined });
    },
    [openDocInWorkspace],
  );

  const handlePickBotCallback = useCallback(
    async (messageId: string, botId: string) => {
      const tid = currentThreadIdRef.current;
      if (!tid) return;
      const apiWithPick = desktopApi as typeof desktopApi & {
        pickMessageForBot?: (threadId: string, messageId: string, botId: string) => Promise<boolean>;
      };
      if (typeof apiWithPick.pickMessageForBot === "function") {
        await apiWithPick.pickMessageForBot(tid, messageId, botId);
      } else {
        const origin =
          typeof window !== "undefined" && window.location.protocol === "file:"
            ? "http://127.0.0.1:19300"
            : "";
        await fetch(
          `${origin}/api/threads/${encodeURIComponent(tid)}/messages/${encodeURIComponent(messageId)}/pick`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ botId }),
          },
        );
      }
      await refreshSnapshot();
    },
    [refreshSnapshot],
  );

  const showVoiceHint = (msg: string) => {
    setVoiceHint(msg);
    window.setTimeout(() => {
      setVoiceHint((prev) => (prev === msg ? null : prev));
    }, 3600);
  };

  const voiceDraft = useVoiceDraft({
    getCurrentDraft: () => draftRef.current,
    onDraftChange: (next) => {
      setDraft(next);
      setCaretIndex(next.length);
    },
    onFinalText: () => {
      inputRef.current?.focus();
    },
    onError: (msg) => {
      showVoiceHint(msg);
    },
  });

  const handleToggleVoice = async () => {
    setVoiceHint(null);
    await voiceDraft.toggleRecording();
  };

  const handleRetryFailedMessage = useCallback(
    async (failedMsg: Message) => {
      const targetThreadId = failedMsg.threadId || currentThreadIdRef.current;
      if (!targetThreadId || retryingMsgIds.has(failedMsg.id)) return;
      setRetryingMsgIds((prev) => {
        const next = new Set(prev);
        next.add(failedMsg.id);
        return next;
      });
      try {
        await sendMessage(targetThreadId, failedMsg.text ?? "", {
          clientMsgId: failedMsg.id,
          replyToId: failedMsg.replyToId ?? null,
          attachments: failedMsg.attachments,
          contextCapsule: failedMsg.contextCapsule ?? null,
          ...(failedMsg.contextCapsules?.length ? { contextCapsules: failedMsg.contextCapsules } : {}),
        });
      } catch {
        // Error state remains visible on the message bubble via AppStateContext
      } finally {
        if (!isUnmountedRef.current) {
          setRetryingMsgIds((prev) => {
            if (!prev.has(failedMsg.id)) return prev;
            const next = new Set(prev);
            next.delete(failedMsg.id);
            return next;
          });
        }
      }
    },
    [retryingMsgIds, sendMessage],
  );

  const [destroyingEphemeral, setDestroyingEphemeral] = useState(false);
  const [patchingNative, setPatchingNative] = useState(false);

  const handlePatchNativeSession = useCallback(
    async (patch: {
      nativeEphemeral?: boolean;
      nativeAttachMcp?: boolean;
      nativeEngine?: "claude" | "codex" | "antigravity-acp";
    }) => {
      if (!thread || patchingNative) return;
      setPatchingNative(true);
      try {
        const apiOrigin =
          typeof window !== "undefined" && window.location.protocol === "file:"
            ? "http://127.0.0.1:19300"
            : "";
        const res = await fetch(`${apiOrigin}/api/threads/${encodeURIComponent(thread.id)}/native`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (res.ok) {
          await refreshSnapshot();
        }
      } finally {
        if (!isUnmountedRef.current) {
          setPatchingNative(false);
        }
      }
    },
    [thread, patchingNative, refreshSnapshot],
  );

  const handleDestroyEphemeral = useCallback(async () => {
    if (!thread || destroyingEphemeral) return;
    const ephemeralId = thread.id;
    setDestroyingEphemeral(true);
    try {
      await desktopApi.deleteEphemeralThread(ephemeralId);
      const assistantBot = snapshot.bots.find((b) => b.id === snapshot.me.assistantBotId);
      const fallbackThreadId =
        assistantBot?.dmThreadId ||
        snapshot.threads.find((t) => t.id !== ephemeralId && !t.hidden)?.id ||
        "";
      await refreshSnapshot();
      if (fallbackThreadId) {
        openThread(fallbackThreadId);
      }
    } finally {
      if (!isUnmountedRef.current) {
        setDestroyingEphemeral(false);
      }
    }
  }, [
    thread,
    destroyingEphemeral,
    snapshot.bots,
    snapshot.me.assistantBotId,
    snapshot.threads,
    refreshSnapshot,
    openThread,
  ]);

  if (!thread) {
    return (
      <div className="flex flex-1 items-center justify-center" style={{ color: "var(--ink-tertiary)", fontSize: 13.5 }}>
        从左边选一个聊天
      </div>
    );
  }

  const openRoomSection = (section: "overview" | "members" | "skills" | "settings" = "overview") => {
    if (onOpenRoomPanel) {
      onOpenRoomPanel(section);
    } else {
      onOpenThreadInfo?.(section === "members" ? "members" : "overview");
    }
  };

  const applySlashSuggestion = (item: SlashSuggestion) => {
    const next = item.apply();
    setDraft(next);
    setCaretIndex(next.length);
    setSlashDismissedDraft(null);
    setSlashIndex(0);
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.length, next.length);
      }
    });
  };

  const applyMentionCandidate = (candidate: MentionCandidateItem) => {
    if (!mentionQueryState || candidate.busyElsewhere) return;
    insertMentionAtCaret(candidate.name);
  };

  const handleUploadFiles = async (files: FileList | File[]) => {
    const count = files.length;
    if (count === 0) return;
    const targetThreadId = currentThreadIdRef.current;
    setUploadingCount((c) => c + count);
    try {
      const uploaded = await uploadFilesToAttachments(files);
      if (uploaded.length > 0 && !isUnmountedRef.current && currentThreadIdRef.current === targetThreadId) {
        setPendingAttachments((prev) => [...prev, ...uploaded]);
        window.requestAnimationFrame(() => {
          inputRef.current?.focus();
        });
      }
    } finally {
      if (!isUnmountedRef.current) {
        setUploadingCount((c) => Math.max(0, c - count));
      }
    }
  };

  const handleSectionDragEnter = (e: ReactDragEvent<HTMLElement>) => {
    if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleSectionDragOver = (e: ReactDragEvent<HTMLElement>) => {
    if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "copy";
    }
  };

  const handleSectionDragLeave = (e: ReactDragEvent<HTMLElement>) => {
    if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleSectionDrop = (e: ReactDragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      void handleUploadFiles(files);
    }
  };

  const handleTextareaPaste = (e: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const pastedFiles: File[] = [];
    for (const item of items) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length === 0 && e.clipboardData?.files?.length) {
      pastedFiles.push(...Array.from(e.clipboardData.files));
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void handleUploadFiles(pastedFiles);
    }
  };

  const handleSend = async () => {
    const rawDraft = draft;
    const trimmed = rawDraft.trim();
    const atts = pendingAttachments;
    if (!trimmed && atts.length === 0) return;
    if (uploadingCount > 0) return;

    const sendThreadId = thread.id;
    const fallbackText =
      atts.length > 0
        ? atts.every((a) => a.kind === "image")
          ? "[图片]"
          : `[文件: ${atts.map((a) => a.name).join(", ")}]`
        : "";
    const finalText = trimmed || fallbackText;

    // Rapid double-submit guard (prevents accidental duplicate messages within 2s)
    const nowSendMs = Date.now();
    if (
      atts.length === 0 &&
      lastSentGuardRef.current &&
      lastSentGuardRef.current.threadId === sendThreadId &&
      lastSentGuardRef.current.text === finalText &&
      nowSendMs - lastSentGuardRef.current.at < 2000
    ) {
      return;
    }
    lastSentGuardRef.current = { threadId: sendThreadId, text: finalText, at: nowSendMs };

    const cap = attachedCapsule;
    const fileCaps = attachedFileCapsules;
    const rep = replyTo;
    const wf = attachedWorkflow;
    const targetIds = recipientBots.map((b) => b.id);
    const hasExplicitBotTarget =
      explicitMentionBots.length > 0 || Boolean(rep?.senderBotId);
    const isMentionOnlyRouting = Boolean(group && effectiveGroupRouting === "mention_only");
    const routingToSend = group ? effectiveGroupRouting : undefined;
    const effectiveTurnTopMode: WorkflowTopMode =
      activeWorkflowTopMode === "discuss" && singleTurnExecuteOverride
        ? "execute"
        : activeWorkflowTopMode;
    const permissionModeToSend: ThreadPermissionMode =
      activePermissionMode === "discuss" && singleTurnExecuteOverride
        ? "default"
        : activePermissionMode;
    const discussionToSend: DiscussionChannelState = {
      ...activeDiscussion,
      enabled: permissionModeToSend === "discuss",
    };
    const rhythmToSend = effectiveTurnTopMode === "execute" ? armedRhythmId : null;
    const modeToSend = effectiveTurnTopMode === "execute" ? workflowMode : "chat";
    const loopEnabledToSend = effectiveTurnTopMode === "execute" ? activeLoopEnabled : false;
    const loopMaxRoundsToSend = effectiveTurnTopMode === "execute" ? activeLoopMaxRounds : null;

    const consumedDmOneShotUnlock = Boolean(
      !group && activeDiscussion?.enabled && activeDiscussion?.oneShotWriteUnlocked,
    );

    setDraft("");
    setCaretIndex(0);
    setPendingAttachments([]);
    setAttachedCapsule(null);
    setAttachedFileCapsules([]);
    setReplyTo(null);
    if (wf) {
      setAttachedWorkflowByThread((prev) => ({ ...prev, [sendThreadId]: null }));
    }
    setSingleTurnExecuteOverride(false);
    setConflictBannerDismissed(false);
    if (consumedDmOneShotUnlock) {
      setDmDiscussionByThread((prev) => ({
        ...prev,
        [sendThreadId]: {
          ...activeDiscussion,
          enabled: true,
          oneShotWriteUnlocked: false,
          unlockedAt: null,
        },
      }));
    }
    isNearBottomRef.current = true;
    requestAnimationFrame(() => pinToBottom());

    const singleRoutedBotId =
      group && explicitMentionBots.length === 0
        ? rep?.senderBotId
          ? rep.senderBotId
          : !isMentionOnlyRouting &&
              (effectiveGroupRouting === "auto" || effectiveGroupRouting.startsWith("model:")) &&
              recipientBots[0]
            ? recipientBots[0].id
            : undefined
        : !group && explicitMentionBots.length === 1
          ? explicitMentionBots[0]!.id
          : undefined;

    const expectsBotReply =
      thread.kind === "bot_dm" ||
      (thread.kind === "friend_dm" && explicitMentionBots.length > 0) ||
      (thread.kind === "group" &&
        (isMentionOnlyRouting
          ? hasExplicitBotTarget
          : Boolean(singleRoutedBotId || targetIds.length > 0)));
    if (expectsBotReply) {
      setAwaitingBotReply({
        threadId: sendThreadId,
        botId: singleRoutedBotId ?? targetIds[0] ?? dmBot?.id ?? null,
        at: Date.now(),
      });
    }

    try {
      const wfModelTier = wf?.modelTier && wf.modelTier !== "auto" ? wf.modelTier : undefined;
      const wfReasoningEffort =
        wf?.reasoningEffort && wf.reasoningEffort !== "default" ? wf.reasoningEffort : undefined;
      const wfTurnOverride = wf?.turnOverride ?? undefined;
      const sendMessageWorkflowExtras: Record<string, unknown> = wf
        ? {
            ...(wf.netId ? { workflowNetId: wf.netId } : {}),
            ...(wfModelTier ? { modelTier: wfModelTier } : {}),
            ...(wfReasoningEffort ? { reasoningEffort: wfReasoningEffort } : {}),
            ...(wfTurnOverride ? { turnOverride: wfTurnOverride } : {}),
          }
        : {};
      await sendMessage(sendThreadId, finalText, {
        replyToId: rep?.id ?? null,
        attachments: atts.length > 0 ? atts : undefined,
        contextCapsule: cap,
        ...(fileCaps.length ? { contextCapsules: fileCaps } : {}),
        workflowMode: modeToSend,
        workflowTopMode: effectiveTurnTopMode,
        targetBotId: singleRoutedBotId,
        recipientRouting: routingToSend,
        discussion: discussionToSend,
        permissionMode: permissionModeToSend,
        rhythmId: rhythmToSend,
        loopEnabled: loopEnabledToSend,
        loopMaxRounds: loopMaxRoundsToSend,
        ...sendMessageWorkflowExtras,
      });
      if (wf) {
        const overrideNodes = wfTurnOverride?.nodes;
        const overrideEdges = wfTurnOverride?.edges;
        const hasGraphOverride = Array.isArray(overrideNodes) && Array.isArray(overrideEdges);
        const dispatchExtras: Record<string, unknown> = {
          ...(wfModelTier ? { modelTier: wfModelTier } : {}),
          ...(wfReasoningEffort ? { reasoningEffort: wfReasoningEffort } : {}),
          ...(wfTurnOverride ? { turnOverride: wfTurnOverride } : {}),
        };
        if ((wf.ephemeral && wf.nodes && wf.edges) || hasGraphOverride) {
          const ephemeralPayload: Parameters<typeof desktopApi.runEphemeralWorkflowNet>[0] &
            Record<string, unknown> = {
            threadId: sendThreadId,
            name: wfTurnOverride?.name || wf.netName,
            nodes: hasGraphOverride ? overrideNodes! : wf.nodes!,
            edges: hasGraphOverride ? overrideEdges! : wf.edges!,
            triggerInput: finalText,
            requesterName: snapshot.me.name,
            async: true,
            includeRecentContext: true,
            ...(wf.netId ? { sourceNetId: wf.netId } : {}),
            ...dispatchExtras,
          };
          void desktopApi.runEphemeralWorkflowNet(ephemeralPayload).then(() => refreshSnapshot());
        } else if (wf.netId) {
          const runPayload: Parameters<typeof desktopApi.runWorkflowNet>[1] &
            Record<string, unknown> = {
            threadId: sendThreadId,
            triggerInput: finalText,
            requesterName: snapshot.me.name,
            async: true,
            includeRecentContext: true,
            ...dispatchExtras,
          };
          void desktopApi.runWorkflowNet(wf.netId, runPayload).then(() => refreshSnapshot());
        }
      }
    } catch {
      setAwaitingBotReply(null);
      if (consumedDmOneShotUnlock && !isUnmountedRef.current) {
        setDmDiscussionByThread((prev) => ({
          ...prev,
          [sendThreadId]: activeDiscussion,
        }));
      }
      // Roll back draft, attachments, replyTo, and contextCapsule cleanly on failure
      if (!isUnmountedRef.current && currentThreadIdRef.current === sendThreadId) {
        setDraft((curr) => (curr ? curr : rawDraft));
        setCaretIndex(rawDraft.length);
        setPendingAttachments((curr) => (curr.length > 0 ? curr : atts));
        setAttachedCapsule((curr) => curr ?? cap);
        setAttachedFileCapsules((curr) => (curr.length > 0 ? curr : fileCaps));
        setReplyTo((curr) => curr ?? rep);
        if (wf) {
          setAttachedWorkflowByThread((prev) => ({ ...prev, [sendThreadId]: prev[sendThreadId] ?? wf }));
        }
        showVoiceHint("发送失败，已恢复草稿与附件");
      } else if (!isUnmountedRef.current) {
        persistSessionDraft(draftsMapRef.current, sendThreadId, rawDraft);
      }
    }
  };

  const handleSendQueuedNow = async (item: QueuedChatItem) => {
    setQueuedMessages((prev) => prev.filter((q) => q.id !== item.id));
    isNearBottomRef.current = true;
    requestAnimationFrame(() => pinToBottom());
    try {
      await sendMessage(item.threadId, item.text, {
        replyToId: item.replyTo?.id ?? null,
        attachments: item.attachments.length > 0 ? item.attachments : undefined,
        contextCapsule: item.contextCapsule,
        ...(item.contextCapsules?.length ? { contextCapsules: item.contextCapsules } : {}),
        workflowMode: item.workflowMode,
        workflowTopMode: item.workflowTopMode,
        targetBotId: item.targetBotIds.length === 1 ? item.targetBotIds[0] : undefined,
        recipientRouting: item.recipientRouting,
        discussion: item.discussion,
        permissionMode: item.permissionMode,
        rhythmId: item.rhythmId,
        loopEnabled: item.loopEnabled,
        loopMaxRounds: item.loopMaxRounds,
      });
    } catch {
      if (!isUnmountedRef.current) {
        setQueuedMessages((prev) => [item, ...prev]);
        showVoiceHint("发送失败，消息已退回队列");
      }
    }
  };

  const handleWithdrawQueued = (item: QueuedChatItem) => {
    setQueuedMessages((prev) => prev.filter((q) => q.id !== item.id));
    setDraft(item.rawDraft);
    setCaretIndex(item.rawDraft.length);
    setPendingAttachments(item.attachments);
    setReplyTo(item.replyTo);
    setAttachedCapsule(item.contextCapsule);
    setAttachedFileCapsules(item.contextCapsules ?? []);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  };

  const handleStop = async (botId?: string) => {
    if (stopping) return;
    setStopping(true);
    try {
      await desktopApi.stopThread(thread.id, botId);
      await refreshSnapshot();
    } finally {
      setStopping(false);
    }
  };

  const handleDeleteRemovedThread = async () => {
    if (deletingRemovedThread) return;
    setDeletingRemovedThread(true);
    try {
      if (isRemovedGroup && group) {
        await desktopApi.deleteGroup(group.id);
      } else {
        await desktopApi.clearOrCompactThread(thread.id, "clear");
        await updateThreadFlags(thread.id, { hidden: true });
      }
      await refreshSnapshot();
      const fallback = snapshot.threads.find((t) => t.id !== thread.id && !t.hidden);
      if (fallback) {
        openThread(fallback.id);
      }
    } finally {
      setDeletingRemovedThread(false);
    }
  };

  const handleSelectThinkingPreset = async (presetId: string | null) => {
    if (group) {
      await updateGroup(group.id, { thinkingPresetId: presetId ?? "none" });
    } else {
      await desktopApi.saveThinkingPresets({
        presets: snapshot.thinkingPresets,
        activeThinkingPresetId: presetId,
      });
      await refreshSnapshot();
    }
  };

  const invokeSkillInComposer = (sk: SkillItem) => {
    setDraft((prev) => {
      const prefix = prev.trimEnd();
      const token = `/${sk.slug} `;
      const next = prefix ? `${prefix} ${token}` : token;
      setCaretIndex(next.length);
      return next;
    });
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  };

  const mentionBot = (botName: string) => {
    insertMentionAtCaret(botName);
  };

  const canSend = (Boolean(draft.trim()) || pendingAttachments.length > 0) && uploadingCount === 0;

  const hasActiveTasksOrNeeds =
    snapshot.needsYou.some((n) => n.threadId === thread.id) ||
    snapshot.taskLines.some((tl) => tl.threadId === thread.id && tl.status === "running");

  const streamingMessageIds = (() => {
    const ids = new Set<string>();
    if (messages.length === 0) return ids;
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const candidate = messages[i] as (Message & { isRemoteFriend?: boolean }) | undefined;
      if (candidate?.role === "user" || candidate?.isRemoteFriend) {
        lastUserIdx = i;
        break;
      }
    }
    const seenBotIds = new Set<string>();
    for (let i = messages.length - 1; i > lastUserIdx; i -= 1) {
      const m = messages[i] as
        | (Message & {
            streaming?: boolean;
            isRemoteFriend?: boolean;
            senderFriendId?: string | null;
            toolCalls?: Array<{ status?: string }>;
          })
        | undefined;
      if (!m || m.role !== "bot" || m.isRemoteFriend || m.senderFriendId) continue;
      const hasRunningTool =
        Array.isArray(m.toolCalls) && m.toolCalls.some((tc) => tc?.status === "running");
      if (m.streaming === true || hasRunningTool) {
        ids.add(m.id);
      }
      const bid = m.senderBotId ?? (!group ? dmBot?.id : undefined);
      if (!bid || seenBotIds.has(bid)) continue;
      seenBotIds.add(bid);
      const b = botMap.get(bid);
      if (b && (b.busy || isActiveBotTurnPhase(b.turnPhase))) {
        ids.add(m.id);
      }
    }
    return ids;
  })();

  // Whisper-quiet recipient hint when typing in a group
  const latestPinned = pinnedMessages[pinnedMessages.length - 1];

  const orderedSelectedMessages = visibleMessages.filter((m) => selectedMessageIds.has(m.id));

  const handleBatchForward = (mode: "separate" | "merged") => {
    if (orderedSelectedMessages.length === 0) return;
    setBatchForwardTarget({
      sourceThreadId: thread.id,
      messageIds: orderedSelectedMessages.map((m) => m.id),
      mode,
    });
  };

  const handleBatchCopy = () => {
    if (orderedSelectedMessages.length === 0) return;
    const text = orderedSelectedMessages
      .map((m) => {
        const sender = m.senderName || (m.role === "user" ? snapshot.me.name || "我" : "AI");
        return `${sender}: ${m.text}`;
      })
      .join("\n\n");
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setBatchCopied(true);
        if (batchCopyTimerRef.current !== null) {
          window.clearTimeout(batchCopyTimerRef.current);
        }
        batchCopyTimerRef.current = window.setTimeout(() => {
          batchCopyTimerRef.current = null;
          setBatchCopied(false);
        }, 1200);
      })
      .catch(() => {});
  };

  const handleBatchDelete = async () => {
    if (orderedSelectedMessages.length === 0 || batchDeleting) return;
    setBatchDeleting(true);
    try {
      await Promise.all(
        orderedSelectedMessages.map((m) => desktopApi.deleteMessage(thread.id, m.id)),
      );
      await refreshSnapshot();
      handleExitMultiSelect();
    } finally {
      setBatchDeleting(false);
    }
  };

  const isAwaitingInstantDraft = Boolean(
    awaitingBotReply &&
      awaitingBotReply.threadId === thread.id &&
      Date.now() - awaitingBotReply.at < 120_000,
  );
  const lastVisibleMsg = visibleMessages[visibleMessages.length - 1] as
    | (Message & { isRemoteFriend?: boolean })
    | undefined;
  const lastVisibleIsHuman = Boolean(
    lastVisibleMsg && (lastVisibleMsg.role === "user" || lastVisibleMsg.isRemoteFriend),
  );
  const hasVisibleStreamingBot = visibleMessages.some((m) => {
    if (m.role !== "bot") return false;
    const raw = m as Message & {
      streaming?: boolean;
      isRemoteFriend?: boolean;
      senderFriendId?: string | null;
    };
    if (raw.isRemoteFriend || raw.senderFriendId) return false;
    return streamingMessageIds.has(m.id) || raw.streaming === true;
  });
  const showInstantLiveDraft =
    !hasVisibleStreamingBot &&
    (hasActiveSuppressedPlanning ||
      isAwaitingInstantDraft ||
      (isThreadBusy && lastVisibleIsHuman));

  const instantLiveDraftBot = (() => {
    const suppressedBotId = suppressedPendingMessages[suppressedPendingMessages.length - 1]?.senderBotId;
    if (suppressedBotId && botMap.has(suppressedBotId)) return botMap.get(suppressedBotId);
    if (awaitingBotReply?.botId && botMap.has(awaitingBotReply.botId)) {
      return botMap.get(awaitingBotReply.botId);
    }
    if (dmBot) return dmBot;
    return (
      memberBots.find((b) => isBotActiveInThread(b, currentThreadId)) ??
      memberBots[0]
    );
  })();

  const instantLiveBotActiveHere =
    !instantLiveDraftBot?.activeThreadId || instantLiveDraftBot.activeThreadId === currentThreadId;
  const instantLivePhase: BotTurnPhase =
    instantLiveDraftBot && instantLiveBotActiveHere && isActiveBotTurnPhase(instantLiveDraftBot.turnPhase)
      ? instantLiveDraftBot.turnPhase!
      : "thinking";
  const instantLivePhaseLabel = BOT_TURN_PHASE_LABELS[instantLivePhase];
  const instantLiveConcreteActivity = instantLiveBotActiveHere
    ? filterConcreteBotActivity(instantLiveDraftBot?.currentActivity, instantLivePhaseLabel)
    : null;
  const instantLiveAvatarState = avatarStateForTurnPhase(instantLivePhase) ?? "thinking";
  const instantLiveAccentColor = instantLiveDraftBot ? botInk(instantLiveDraftBot) : undefined;
  const instantLivePhaseDotColor =
    instantLiveAccentColor ??
    (instantLivePhase === "waiting_approval"
      ? "#f59e0b"
      : instantLivePhase === "delegating"
        ? "#6366f1"
        : instantLivePhase === "testing"
          ? "#10b981"
          : instantLivePhase === "editing"
            ? "var(--ink-secondary)"
            : "var(--ink-primary)");

  const instantLiveTaskLine = (() => {
    if (!currentThreadId) return null;
    const candidates = snapshot.taskLines.filter(
      (tl) =>
        tl.threadId === currentThreadId &&
        (tl.status === "running" || tl.status === "waiting_user") &&
        Array.isArray(tl.steps) &&
        tl.steps.length > 0,
    );
    if (candidates.length === 0) return null;
    if (instantLiveDraftBot?.id) {
      const byBot = candidates.find((tl) => tl.leadBotId === instantLiveDraftBot.id);
      if (byBot) return byBot;
    }
    return candidates.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0] ?? null;
  })();

  const isNativeRawSession = Boolean(thread.nativeRawSession);
  const isDarkIncognito = isNativeRawSession && Boolean(thread.nativeEphemeral);
  const incognitoThemeStyle: CSSProperties = isDarkIncognito
    ? ({
        colorScheme: "dark",
        background: "var(--bg-canvas)",
        color: "var(--ink-primary)",
        "--bg-canvas": "#0E1014",
        "--bg-panel": "#13161C",
        "--bg-elevated": "#171A21",
        "--bg-subtle": "#1C2029",
        "--bg-raised": "#222732",
        "--bg-card": "#161920",
        "--bg-hover": "rgba(255, 255, 255, 0.06)",
        "--bg-active": "#242936",
        "--bubble-user": "#222631",
        "--bubble-user-ink": "#F4F4F5",
        "--ink-primary": "#F4F4F5",
        "--ink-secondary": "#C4C8D0",
        "--ink-tertiary": "#8E95A2",
        "--ink-muted": "#636A77",
        "--edge-hairline": "rgba(255, 255, 255, 0.10)",
        "--edge-strong": "rgba(255, 255, 255, 0.16)",
        "--composer-ring": "rgba(255, 255, 255, 0.12)",
        "--accent": "#F4F4F5",
        "--accent-ink": "#0E1014",
        "--accent-text": "#F4F4F5",
        "--status-online": "#3FCF7F",
        "--status-warning": "#E6B85C",
        "--status-danger": "#FF6B6B",
        "--selection-bg": "rgba(244, 244, 245, 0.14)",
        "--shadow-xs": "0 1px 2px rgba(0, 0, 0, 0.45)",
        "--shadow-float": "0 1px 1px rgba(0, 0, 0, 0.35), 0 10px 28px -10px rgba(0, 0, 0, 0.65)",
        "--shadow-popover": "0 14px 36px -8px rgba(0, 0, 0, 0.65), 0 2px 8px rgba(0, 0, 0, 0.4)",
      } as CSSProperties)
    : { background: "var(--bg-canvas)" };

  return (
    <section
      data-theme={isDarkIncognito ? "dark" : undefined}
      onDragEnter={handleSectionDragEnter}
      onDragOver={handleSectionDragOver}
      onDragLeave={handleSectionDragLeave}
      onDrop={handleSectionDrop}
      className="relative flex h-full min-w-0 flex-1 flex-col transition-colors duration-200"
      style={incognitoThemeStyle}
    >
      {/* Hidden File Input for + Menu Upload */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleUploadFiles(e.target.files);
          }
          e.target.value = "";
        }}
      />

      {/* Drag & Drop Glass Overlay */}
      <ComposerDropOverlay visible={isDraggingFiles} />

      {/* H3-Authentic Single-Layer Floating Top Bar */}
      <header
        className="app-drag-region pointer-events-none absolute inset-x-0 top-0 z-40 flex h-[64px] items-start justify-between gap-2.5 pr-4 pt-3"
        style={{
          background: "linear-gradient(var(--bg-canvas) 48%, transparent)",
          paddingLeft: sidebarCollapsed ? 56 : 16,
        }}
      >
        <div className="min-w-0 flex-1" aria-hidden="true" />

        <div
          className="flex items-center gap-1.5 transition-transform duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            transform:
              rightFloatingInset > 0
                ? `translateX(-${Math.round(rightFloatingInset / 2)}px)`
                : "translateX(0px)",
          }}
        >
          {thread.nativeRawSession ? (
            <div
              className="app-no-drag pointer-events-auto flex h-[36px] items-center gap-1.5 rounded-full px-2 select-none"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-float)",
              }}
            >
              <span
                className="inline-flex items-center gap-1 pl-1 pr-0.5 text-[11.5px] font-medium"
                style={{ color: "var(--ink-tertiary)" }}
                title="纯原生 CLI 会话 · 零 3pace 系统提示词"
              >
                <Terminal size={12.5} strokeWidth={1.85} />
                <span>原生</span>
              </span>
              <div
                className="flex items-center rounded-full p-0.5"
                style={{ background: "var(--bg-subtle)" }}
                role="group"
                aria-label="原生引擎切换"
              >
                {(
                  [
                    { id: "claude", label: "Claude" },
                    { id: "codex", label: "Codex" },
                    { id: "antigravity-acp", label: "Antigravity" },
                  ] as const
                ).map((eng) => {
                  const activeEngine =
                    thread.nativeEngine ??
                    (dmBot?.engine === "codex" || dmBot?.engine === "antigravity-acp"
                      ? dmBot.engine
                      : "claude");
                  const selected = activeEngine === eng.id;
                  return (
                    <button
                      key={eng.id}
                      type="button"
                      disabled={patchingNative}
                      onClick={() => {
                        if (!selected) {
                          void handlePatchNativeSession({ nativeEngine: eng.id });
                        }
                      }}
                      className="tp-press cursor-pointer rounded-full px-2.5 py-0.5 text-[11.5px] transition-colors disabled:opacity-60"
                      style={{
                        background: selected ? "var(--bg-elevated)" : "transparent",
                        color: selected ? "var(--ink-primary)" : "var(--ink-tertiary)",
                        fontWeight: selected ? 600 : 500,
                        boxShadow: selected ? "var(--shadow-xs)" : "none",
                      }}
                    >
                      {eng.label}
                    </button>
                  );
                })}
              </div>
              <span
                className="h-3.5 w-[0.5px] shrink-0"
                style={{ background: "var(--edge-strong)" }}
                aria-hidden="true"
              />
              <button
                type="button"
                disabled={patchingNative}
                onClick={() =>
                  void handlePatchNativeSession({
                    nativeAttachMcp: thread.nativeAttachMcp === false,
                  })
                }
                title={
                  thread.nativeAttachMcp !== false
                    ? "已挂载 threepace_collab MCP（点击关闭）"
                    : "已断开 threepace_collab MCP（点击开启）"
                }
                className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1.5 rounded-full px-2 text-[11.5px] font-medium transition-colors disabled:opacity-60"
                style={{
                  background:
                    thread.nativeAttachMcp !== false ? "var(--bg-subtle)" : "transparent",
                  color:
                    thread.nativeAttachMcp !== false
                      ? "var(--ink-primary)"
                      : "var(--ink-muted)",
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    background:
                      thread.nativeAttachMcp !== false
                        ? "var(--status-online)"
                        : "var(--ink-muted)",
                  }}
                />
                <span>3pace MCP</span>
              </button>
            </div>
          ) : (
            <TopRoomPill
              thread={thread}
              snapshot={snapshot}
              group={group}
              dmBot={dmBot}
              project={project}
              memberBots={memberBots}
              recipientBotIds={recipientBotIds}
              queuedBotIds={queuedBotIds}
              modelOptions={modelOptions}
              liveEngines={liveEngines}
              stopping={stopping}
              composerActive={composerFocused || draft.trim().length > 0}
              onMentionBot={mentionBot}
              onStopTurn={(botId) => void handleStop(botId)}
              onOpenOverview={() => openRoomSection("overview")}
              onOpenBotScreen={(bot) => setScreenModalBotId(bot.id)}
              onUpdateBot={updateBot}
              onJumpToActiveTask={() => {
                const reversed = [...messages].reverse();
                const pendingApprovalMsg = reversed.find(
                  (m) =>
                    (m.kind === "action_card" && m.actionCard?.status === "pending") ||
                    m.liveTaskCard?.phase === "awaiting_approval" ||
                    Boolean(m.blindResult && !m.blindResult.winnerWorkerId),
                );
                const activeTaskMsg =
                  pendingApprovalMsg ??
                  reversed.find((m) => Boolean(m.liveTaskCard && m.liveTaskCard.phase !== "completed"));
                if (activeTaskMsg) {
                  scrollToMessageById(activeTaskMsg.id, true);
                } else {
                  setActiveSection("inbox");
                }
              }}
            />
          )}
          {thread.kind === "friend_dm" && dmFriend?.appVersion ? (
            <span
              className="app-no-drag pointer-events-auto tp-tabular inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium select-none"
              title={`对方客户端版本 v${dmFriend.appVersion}`}
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                color: "var(--ink-muted)",
              }}
            >
              {`v${dmFriend.appVersion}`}
            </span>
          ) : null}
        </div>

        {/* Top-Right Clean Icon Bar */}
        <div className="app-no-drag pointer-events-auto flex shrink-0 flex-1 items-center justify-end gap-1">
          {thread.nativeRawSession ? (
            <button
              type="button"
              disabled={patchingNative}
              aria-pressed={Boolean(thread.nativeEphemeral)}
              onClick={() =>
                void handlePatchNativeSession({
                  nativeEphemeral: !Boolean(thread.nativeEphemeral),
                })
              }
              title={
                thread.nativeEphemeral
                  ? "临时原生会话已开启：不保存长期记忆（点击关闭）"
                  : "切换为临时原生会话：不保存长期记忆"
              }
              className="tp-press inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-colors disabled:opacity-60"
              style={{
                background: thread.nativeEphemeral ? "var(--accent)" : "var(--bg-elevated)",
                color: thread.nativeEphemeral ? "var(--accent-ink)" : "var(--ink-secondary)",
                border: thread.nativeEphemeral
                  ? "0.5px solid transparent"
                  : "1px dashed var(--edge-strong)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="shrink-0"
                aria-hidden="true"
              >
                <path d="M10.1 2.182a10 10 0 0 1 3.8 0" />
                <path d="M13.9 21.818a10 10 0 0 1-3.8 0" />
                <path d="M17.609 3.721a10 10 0 0 1 2.69 2.7" />
                <path d="M2.182 13.9a10 10 0 0 1 0-3.8" />
                <path d="M20.279 17.609a10 10 0 0 1-2.7 2.69" />
                <path d="M21.818 10.1a10 10 0 0 1 0 3.8" />
                <path d="M3.721 6.391a10 10 0 0 1 2.7-2.69" />
                <path d="m2 21 3.2-1.1a10 10 0 0 1-2.1-2.1Z" />
              </svg>
              <span>临时</span>
            </button>
          ) : null}
          {chatSearchOpen ? (
            <div
              className="flex h-[32px] items-center gap-1 rounded-full pl-2.5 pr-1"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              <Search size={12.5} style={{ color: "var(--ink-tertiary)" }} className="shrink-0" />
              <input
                ref={searchInputRef}
                autoFocus
                value={chatSearchQuery}
                onChange={(e) => setChatSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setChatSearchQuery("");
                    setChatSearchOpen(false);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    stepSearchMatch(e.shiftKey ? -1 : 1);
                  }
                }}
                placeholder="查找消息 (⌘F)…"
                className="w-[126px] bg-transparent outline-none"
                style={{ fontSize: 12, color: "var(--ink-primary)" }}
              />
              {chatSearchQuery.trim() ? (
                <span
                  className="tp-tabular shrink-0 px-1 text-[11px]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {searchMatchIds.length > 0
                    ? `第 ${safeSearchIndex + 1} / ${searchMatchIds.length} 条`
                    : "0 条"}
                </span>
              ) : null}
              <button
                type="button"
                aria-label="上一条匹配"
                title="上一条 (⇧Enter)"
                disabled={searchMatchIds.length === 0}
                onClick={() => stepSearchMatch(-1)}
                className="tp-icon-btn"
                style={{ width: 20, height: 20 }}
              >
                <ChevronUp size={12.5} />
              </button>
              <button
                type="button"
                aria-label="下一条匹配"
                title="下一条 (Enter)"
                disabled={searchMatchIds.length === 0}
                onClick={() => stepSearchMatch(1)}
                className="tp-icon-btn"
                style={{ width: 20, height: 20 }}
              >
                <ChevronDown size={12.5} />
              </button>
              <button
                type="button"
                aria-label="关闭搜索"
                onClick={() => {
                  setChatSearchQuery("");
                  setChatSearchOpen(false);
                }}
                className="tp-icon-btn"
                style={{ width: 20, height: 20 }}
              >
                <X size={11.5} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              aria-label="搜索聊天记录"
              title="查找聊天记录 (⌘F)"
              onClick={() => setChatSearchOpen(true)}
              className="tp-icon-btn tp-icon-btn-md"
            >
              <Search size={15.5} strokeWidth={1.65} />
            </button>
          )}

          {typeof window !== "undefined" &&
          new URLSearchParams(window.location.search).get("devCockpit") === "1" ? (
            <button
              type="button"
              aria-label="连接手机与设置"
              title="连接手机与设置 (⌘,)"
              onClick={() =>
                window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "connect" } }))
              }
              className="tp-icon-btn tp-icon-btn-md"
            >
              <Smartphone size={15.5} strokeWidth={1.65} />
            </button>
          ) : null}

          <button
            ref={menuTriggerRef}
            type="button"
            aria-label={dockOpen || !menuMuted ? "收起右侧面板" : "展开右侧面板"}
            title={dockOpen || !menuMuted ? "收起右侧面板" : "展开右侧面板"}
            onClick={onToggleDock ?? onToggleMenu}
            className={cn(
              "tp-icon-btn tp-icon-btn-md relative",
              (dockOpen || menuOpen || !menuMuted) && "tp-is-active",
            )}
          >
            <PanelRight size={15.5} strokeWidth={1.65} />
            {menuPendingCount > 0 ? (
              <span
                className="tp-tabular absolute -top-0.5 -right-0.5 inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[9.5px] font-medium leading-none"
                style={{
                  background: "var(--accent)",
                  color: "var(--accent-ink)",
                }}
              >
                {menuPendingCount}
              </span>
            ) : menuHasActive && menuMuted ? (
              <span
                className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full animate-pulse"
                style={{ background: "var(--status-online)" }}
              />
            ) : null}
          </button>
        </div>
      </header>

      {/* Sleek Ephemeral Read-Only Session Banner */}
      {Boolean((thread as typeof thread & { ephemeral?: boolean }).ephemeral) ? (
        <div
          className="pointer-events-none absolute inset-x-0 top-[58px] z-15 flex justify-center px-6 transition-[padding-right] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ paddingRight: rightFloatingInset + 24 }}
        >
          <div
            className="pointer-events-auto flex h-[32px] w-full max-w-[43rem] items-center justify-between gap-2 rounded-full px-3.5"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "var(--shadow-xs)",
              fontSize: 12,
              color: "var(--ink-secondary)",
            }}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Eye size={12.5} strokeWidth={1.85} className="shrink-0 text-[var(--ink-tertiary)]" />
              <span className="truncate font-medium text-[var(--ink-primary)]">
                临时只读会话 · 仅可读查 · 关闭即销毁
              </span>
            </span>
            <button
              type="button"
              disabled={destroyingEphemeral}
              onClick={() => void handleDestroyEphemeral()}
              className="tp-press inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 px-2.5 text-[11.5px] font-medium outline-none transition-colors hover:opacity-90 disabled:opacity-50"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-strong)",
                color: "var(--ink-primary)",
              }}
            >
              <Trash2 size={11} strokeWidth={1.85} className="shrink-0" />
              <span>{destroyingEphemeral ? "销毁中…" : "结束并销毁"}</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Sleek 32px Pinned Message Banner below Top Bar */}
      {pinnedMessages.length > 0 && latestPinned ? (
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 z-15 flex justify-center px-6 transition-[padding-right] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
            Boolean((thread as typeof thread & { ephemeral?: boolean }).ephemeral)
              ? "top-[96px]"
              : "top-[58px]",
          )}
          style={{ paddingRight: rightFloatingInset + 24 }}
        >
          <button
            type="button"
            onClick={() => {
              const target =
                pinnedMessages[pinnedJumpCursor % pinnedMessages.length] ?? latestPinned;
              setPinnedJumpCursor((c) => c + 1);
              scrollToMessageById(target.id, true);
            }}
            className="tp-press pointer-events-auto flex h-[32px] w-full max-w-[43rem] items-center justify-between gap-2 rounded-full border-0 px-3.5 text-left cursor-pointer"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "var(--shadow-xs)",
              fontSize: 12,
              color: "var(--ink-secondary)",
            }}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Pin size={12} className="shrink-0 text-[var(--ink-tertiary)]" />
              <span className="shrink-0 font-medium text-[var(--ink-primary)]">
                {pinnedMessages.length} 条置顶消息：
              </span>
              <span className="truncate">{latestPinned.text.replace(/\s+/g, " ")}</span>
            </span>
            <span className="shrink-0 text-[11.5px] text-[var(--ink-tertiary)]">点击定位</span>
          </button>
        </div>
      ) : null}

      {/* Chat Message Stream (ALL messages always visible — non-destructive Cmd+F) */}
      <div
        ref={scrollContainerRef}
        onScroll={handleStreamScroll}
        className="flex-1 overflow-y-auto transition-[padding-right,background-color] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{ paddingRight: rightFloatingInset, background: "var(--bg-canvas)" }}
      >
        <div
          ref={messagesInnerRef}
          className={cn(
            isNativeRawSession ? NATIVE_COLUMN : COLUMN,
            "flex flex-col pb-10",
            isNativeRawSession
              ? "gap-5 [&_.tp-user-bubble]:max-w-[76%] [&_.tp-user-bubble]:rounded-[18px] [&_.tp-user-bubble]:px-3.5 [&_.tp-user-bubble]:py-1.5 [&_.tp-user-bubble]:text-[14px] [&_.tp-user-bubble]:leading-[1.55] [&_.tp-user-bubble]:shadow-none"
              : "gap-2.5",
            pinnedMessages.length > 0 ? "pt-[102px]" : isNativeRawSession ? "pt-[76px]" : "pt-[72px]",
          )}
        >
          {visibleMessages.length === 0 && suppressedPendingMessages.length === 0 ? (
            isNativeRawSession ? (
              <div className="flex flex-col items-center gap-2 py-28 text-center" style={{ color: "var(--ink-tertiary)" }}>
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={
                    isDarkIncognito
                      ? {
                          border: "1.5px dashed var(--ink-primary)",
                          background: "color-mix(in srgb, var(--ink-primary) 16%, transparent)",
                        }
                      : {
                          background: "var(--ink-muted)",
                          opacity: 0.65,
                        }
                  }
                />
                <span style={{ fontSize: 15, fontWeight: 550, letterSpacing: "-0.015em", color: "var(--ink-primary)" }}>
                  {thread.title}
                </span>
                <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                  {isDarkIncognito ? "临时无痕原生会话 · 不写入长期记忆" : "原生 CLI 会话 · 零系统提示词干扰"}
                </span>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-3 py-24" style={{ color: "var(--ink-tertiary)" }}>
                <ThreadFace thread={thread} snapshot={snapshot} size={56} />
                <span style={{ fontSize: 13.5 }}>和 {thread.title} 说点什么</span>
              </div>
            )
          ) : null}

          {(() => {
            // Only ProposedWorkflowCard renders its own inline 「▶ 开工」 & 「✎ 编辑工作流」 actions.
            // Never attach stray 「开工」 buttons on plain non-proposed discussion messages.
            const latestBotMsgId: string | null = null;

            // Group consecutive messages from the same bot ONLY when they genuinely belong to the same task/turn
            const getBotChainKey = (m: Message): string | null => {
              const rm = m as Message & {
                isRemoteFriend?: boolean;
                senderFriendId?: string | null;
                botId?: string | null;
              };
              if (m.role !== "bot" || rm.isRemoteFriend || rm.senderFriendId) return null;
              const botKey =
                m.senderBotId ||
                rm.botId ||
                m.actionCard?.botId ||
                m.liveTaskCard?.leadBotId ||
                (dmBot?.id ?? null);
              if (botKey) return `bot:${botKey}`;
              if (m.senderName) return `name:${m.senderName}`;
              return null;
            };

            const isCardMsg = (m: Message): boolean =>
              m.kind === "action_card" ||
              m.kind === "task_card" ||
              Boolean(m.actionCard) ||
              Boolean(m.liveTaskCard);

            const canMergeBotMessages = (prevMsg: Message, currMsg: Message): boolean => {
              const prevTaskId = prevMsg.liveTaskCard?.taskLineId?.trim() || "";
              const currTaskId = currMsg.liveTaskCard?.taskLineId?.trim() || "";
              if (prevTaskId && currTaskId && prevTaskId === currTaskId) {
                return true;
              }
              if (isCardMsg(prevMsg) || isCardMsg(currMsg)) {
                const gapMs = Math.abs((currMsg.createdAt ?? 0) - (prevMsg.createdAt ?? 0));
                if (gapMs < 3 * 60_000) {
                  const prevReplyId = prevMsg.replyToId?.trim() || "";
                  const currReplyId = currMsg.replyToId?.trim() || "";
                  if (prevReplyId && currReplyId && prevReplyId === currReplyId) {
                    return true;
                  }
                  if (prevTaskId && currTaskId && prevTaskId === currTaskId) {
                    return true;
                  }
                }
              }
              return false;
            };

            const chains: Array<{ key: string; botChainKey: string | null; items: Message[] }> = [];
            for (const msg of visibleMessages) {
              const bk = getBotChainKey(msg);
              const prev = chains[chains.length - 1];
              const prevLast = prev ? prev.items[prev.items.length - 1] : undefined;
              if (bk && prev && prev.botChainKey === bk && prevLast && canMergeBotMessages(prevLast, msg)) {
                prev.items.push(msg);
              } else {
                chains.push({ key: msg.id, botChainKey: bk, items: [msg] });
              }
            }

            const activeTaskLineIds = new Set<string>();
            const activeTaskLineCardMsgIds = new Set<string>();
            const runningTaskLineIds = new Set<string>();
            const runningTaskLineCardMsgIds = new Set<string>();
            const runningTaskLineByCardMsgId = new Map<string, (typeof snapshot.taskLines)[number]>();
            for (const tl of snapshot.taskLines) {
              if (tl.threadId !== thread.id) continue;
              if (tl.status === "running" || tl.status === "waiting_user") {
                activeTaskLineIds.add(tl.id);
                if (tl.cardMessageId) activeTaskLineCardMsgIds.add(tl.cardMessageId);
              }
              if (tl.status === "running") {
                runningTaskLineIds.add(tl.id);
                if (tl.cardMessageId) {
                  runningTaskLineCardMsgIds.add(tl.cardMessageId);
                  runningTaskLineByCardMsgId.set(tl.cardMessageId, tl);
                }
              }
            }

            const instantLiveBotKey = instantLiveDraftBot
              ? `bot:${instantLiveDraftBot.id}`
              : null;
            const lastChain = chains[chains.length - 1];
            const lastChainLastMsg = lastChain?.items[lastChain.items.length - 1];
            const lastChainIsRecentOrHot = Boolean(
              lastChainLastMsg &&
                (Date.now() - (lastChainLastMsg.createdAt ?? 0) < 3 * 60_000 ||
                  isBotMessageHot(
                    lastChainLastMsg,
                    streamingMessageIds.has(lastChainLastMsg.id),
                    instantLiveDraftBot?.busy,
                    activeTaskLineIds,
                  )),
            );
            const mergeInstantLiveIntoLastChain = Boolean(
              showInstantLiveDraft &&
                instantLiveBotKey &&
                lastChain &&
                lastChain.botChainKey === instantLiveBotKey &&
                lastChainIsRecentOrHot,
            );

            const instantLiveFocusTarget = instantLiveTaskLine?.id ?? null;
            const instantLiveRunMeta = {
              startedAt: instantLiveTaskLine?.createdAt ?? awaitingBotReply?.at ?? null,
              turnPhase: instantLiveBotActiveHere ? instantLiveDraftBot?.turnPhase : undefined,
            };

            const renderedChains = chains.map((chain, chainIdx) => {
              const isLastChain = chainIdx === chains.length - 1;
              const attachLiveTail = isLastChain && mergeInstantLiveIntoLastChain;
              const useUnifiedContainer =
                Boolean(chain.botChainKey) && (chain.items.length > 1 || attachLiveTail);

              const renderRow = (
                msg: Message,
                idx: number,
                inUnified: boolean,
                totalCount = chain.items.length,
              ) => {
                const isFirst = idx === 0;
                const isLast = idx === totalCount - 1;
                const rawQuoted = msg.replyToId ? messageById.get(msg.replyToId) : undefined;
                const resolvedMsgBotId =
                  msg.senderBotId ?? msg.actionCard?.botId ?? msg.liveTaskCard?.leadBotId;
                const resolvedMsgBot = resolvedMsgBotId ? botMap.get(resolvedMsgBotId) : dmBot;

                return (
                  <MessageBubbleRow
                    key={msg.id}
                    msg={msg}
                    cardless={isNativeRawSession}
                    quoted={inUnified ? undefined : rawQuoted}
                    bot={resolvedMsgBot}
                    friends={snapshot.friends}
                    groupBots={group && !isRemovedByPeer ? memberBots : undefined}
                    inlineMembers={roomInlineMembers}
                    skills={snapshot.skills}
                    reviewDiffs={reviewDiffsByMessageId.get(msg.id)}
                    modelOptions={modelOptions}
                    blindTaskLineId={blindTaskLineIdByMsgId.get(msg.id) ?? null}
                    isSearchMatch={searchMatchSet.has(msg.id)}
                    isActiveSearchMatch={activeSearchMatchId === msg.id}
                    isFlashHighlighted={flashMessageId === msg.id}
                    isStreaming={streamingMessageIds.has(msg.id)}
                    isTriggeredByMe={triggeredByMeMsgIds.has(msg.id)}
                    showWakeMember={wakeMemberMessageIds.has(msg.id)}
                    threadKind={thread.kind}
                    threadTargetId={thread.targetId}
                    projectId={resolvedProjectId}
                    readReceipts={thread.readReceipts}
                    multiSelectMode={multiSelectMode}
                    isSelected={selectedMessageIds.has(msg.id)}
                    onToggleSelect={handleToggleSelectMessage}
                    onEnterMultiSelect={handleEnterMultiSelect}
                    onReply={handleReplyMessage}
                    onTogglePin={handleTogglePinMessage}
                    onPickBot={group && !isRemovedByPeer ? handlePickBotCallback : undefined}
                    onMentionBot={insertMentionAtCaret}
                    onResolveCard={handleResolveCardCallback}
                    onResolveReview={handleResolveReviewCallback}
                    onPreviewDiff={handlePreviewDiffCallback}
                    onFocusLiveSurface={focusLiveSurface}
                    onStopRun={(botId) => handleStop(botId)}
                    onFocusTask={focusTask}
                    onSendToTerminal={onSendToTerminal}
                    onEnterExecuteFromInterview={handleEnterExecuteFromInterview}
                    launchActions={
                      !inUnified && latestBotMsgId === msg.id && !streamingMessageIds.has(msg.id)
                        ? {
                            onStartWork: () => void handleGreenlightAndLaunchFromBotMsg(msg),
                            onEditWorkflow: handleOpenWorkflowEditor,
                            launching: greenlightingLatestBot,
                          }
                        : undefined
                    }
                    unifiedChainMode={inUnified}
                    unifiedChainIsFirst={isFirst}
                    unifiedChainIsLast={isLast}
                    onOpenDoc={handleOpenDocCallback}
                    onRefresh={refreshSnapshot}
                  />
                );
              };

              if (!useUnifiedContainer) {
                const onlyMsg = chain.items[0]!;
                const failedMeta = onlyMsg as Message & { sendFailed?: boolean; sendError?: string };
                const isFailedUserMsg = onlyMsg.role === "user" && Boolean(failedMeta.sendFailed);
                const isRetrying = retryingMsgIds.has(onlyMsg.id);
                return (
                  <div key={onlyMsg.id} className="flex flex-col">
                    {renderRow(onlyMsg, 0, false)}
                    {isFailedUserMsg ? (
                      <div className="mt-1 flex justify-end pr-1">
                        <button
                          type="button"
                          disabled={isRetrying}
                          onClick={() => void handleRetryFailedMessage(onlyMsg)}
                          title={failedMeta.sendError || "发送失败，点击重试"}
                          className="tp-press inline-flex items-center gap-1 rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] cursor-pointer disabled:opacity-50"
                          style={{ color: "var(--status-danger)" }}
                        >
                          {isRetrying ? (
                            <>
                              <Loader2 size={11} className="animate-spin" />
                              <span>重试中…</span>
                            </>
                          ) : (
                            <span>发送失败 · 点击重试</span>
                          )}
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              }

              const firstMsg = chain.items[0]!;
              const lastMsg = chain.items[chain.items.length - 1]!;
              const chainBotId =
                firstMsg.senderBotId ??
                firstMsg.actionCard?.botId ??
                firstMsg.liveTaskCard?.leadBotId;
              const chainBot = chainBotId ? botMap.get(chainBotId) : dmBot;
              const firstRawQuoted = firstMsg.replyToId
                ? messageById.get(firstMsg.replyToId)
                : undefined;
              const isChainItemStreaming = (m: Message) => {
                const raw = m as Message & { streaming?: boolean };
                return streamingMessageIds.has(m.id) || raw.streaming === true;
              };
              const isChainItemCompletedReply = (m: Message) =>
                hasCompletedFrontDeskReply(m, streamingMessageIds.has(m.id));
              const isChainItemRunning = (m: Message) =>
                isBotMessageActivelyRunning(
                  m,
                  streamingMessageIds.has(m.id),
                  chainBot?.busy,
                  runningTaskLineIds,
                ) ||
                (!isHardTerminalWorkflowStatus(m.liveTaskCard?.phase) &&
                  !hasPendingInteractiveCard(m) &&
                  !isChainItemCompletedReply(m) &&
                  runningTaskLineCardMsgIds.has(m.id));
              const chainPartition = partitionUnifiedChainForFrontDesk(chain.items, {
                attachLiveTail,
                isItemRunning: isChainItemRunning,
                isItemPendingInteractive: (m) => hasPendingInteractiveCard(m),
                isItemStreaming: isChainItemStreaming,
                isItemCompletedReply: isChainItemCompletedReply,
              });
              const chainHasCompletedReply =
                !attachLiveTail &&
                !chain.items.some(isChainItemStreaming) &&
                chain.items.some(isChainItemCompletedReply);
              const chainIsHot =
                chainPartition.collapseToChainHotBubble ||
                (chainHasCompletedReply
                  ? chain.items.some((m) => hasPendingInteractiveCard(m))
                  : chain.items.some(
                      (m) =>
                        isBotMessageHot(
                          m,
                          streamingMessageIds.has(m.id),
                          chainBot?.busy,
                          activeTaskLineIds,
                        ) ||
                        (!isHardTerminalWorkflowStatus(m.liveTaskCard?.phase) &&
                          !isChainItemCompletedReply(m) &&
                          activeTaskLineCardMsgIds.has(m.id)),
                    ));
              const anyPinned = chain.items.some((m) => m.pinned);
              const showChainLaunchActions =
                !multiSelectMode &&
                !chainPartition.collapseToChainHotBubble &&
                latestBotMsgId === lastMsg.id &&
                !streamingMessageIds.has(lastMsg.id);

              let chainBody: ReactNode;
              let chainLiveTailFooter: ReactNode;
              if (chainPartition.collapseToChainHotBubble) {
                const runningChild =
                  [...chain.items].reverse().find(isChainItemRunning) ?? lastMsg;
                const runningTaskLine =
                  runningTaskLineByCardMsgId.get(runningChild.id) ?? null;
                const runningTaskLineId =
                  runningChild.liveTaskCard?.taskLineId ??
                  runningTaskLine?.id ??
                  instantLiveTaskLine?.id ??
                  null;
                const chainStartedAt =
                  runningChild.liveTaskCard?.startedAt ??
                  runningTaskLine?.createdAt ??
                  instantLiveTaskLine?.createdAt ??
                  (attachLiveTail ? awaitingBotReply?.at : null) ??
                  firstMsg.createdAt;
                const chainFocusTarget = runningTaskLineId ?? runningChild.id;
                const handleChainStop = () => {
                  if (runningTaskLineId) {
                    return desktopApi.stopTaskLine(runningTaskLineId).then(() => refreshSnapshot());
                  }
                  return handleStop(chainBot?.id);
                };
                const chainStatusHotBubble = (
                  <StatusHotBubble
                    frameless
                    cardless={isNativeRawSession}
                    bot={chainBot}
                    run={{
                      startedAt: chainStartedAt,
                      turnPhase:
                        chainBot?.turnPhase ??
                        (attachLiveTail ? instantLiveRunMeta.turnPhase : undefined),
                    }}
                    messageId={runningChild.id}
                    onStop={handleChainStop}
                    onInspect={() => focusTask(chainFocusTarget)}
                  />
                );
                if (chainPartition.visiblePendingInteractiveItems.length > 0) {
                  chainBody = chainPartition.visiblePendingInteractiveItems.map((msg, idx) =>
                    renderRow(
                      msg,
                      idx,
                      true,
                      chainPartition.visiblePendingInteractiveItems.length + 1,
                    ),
                  );
                  chainLiveTailFooter = chainStatusHotBubble;
                } else {
                  chainBody = chainStatusHotBubble;
                  chainLiveTailFooter = undefined;
                }
              } else if (chainHasCompletedReply) {
                const backgroundRunningPlaceholders = chain.items.filter(
                  (m) => !isChainItemCompletedReply(m) && isChainItemRunning(m),
                );
                const visibleChainItems =
                  backgroundRunningPlaceholders.length > 0
                    ? chain.items.filter(
                        (m) => !backgroundRunningPlaceholders.includes(m),
                      )
                    : chain.items;
                chainBody = visibleChainItems.map((msg, idx) =>
                  renderRow(msg, idx, true, visibleChainItems.length),
                );
                if (backgroundRunningPlaceholders.length > 0) {
                  const bgChild =
                    backgroundRunningPlaceholders[backgroundRunningPlaceholders.length - 1]!;
                  const bgTaskLine = runningTaskLineByCardMsgId.get(bgChild.id) ?? null;
                  const bgFocusTarget =
                    bgChild.liveTaskCard?.taskLineId ?? bgTaskLine?.id ?? bgChild.id;
                  const bgAccent = chainBot ? botInk(chainBot) : "var(--status-online)";
                  chainLiveTailFooter = (
                    <button
                      type="button"
                      onClick={() => focusTask(bgFocusTarget)}
                      className="tp-press inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[8px] px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse motion-reduce:animate-none"
                        style={{ background: bgAccent }}
                      />
                      <span>后台执行中 · 查看任务 →</span>
                    </button>
                  );
                } else {
                  chainLiveTailFooter = undefined;
                }
              } else {
                chainBody = chain.items.map((msg, idx) => renderRow(msg, idx, true));
                chainLiveTailFooter = undefined;
              }

              return (
                <UnifiedBotChainBubble
                  key={`chain-${chain.key}`}
                  firstMsg={firstMsg}
                  bot={chainBot}
                  cardless={isNativeRawSession}
                  quoted={firstRawQuoted}
                  inlineMembers={roomInlineMembers}
                  isHot={chainIsHot}
                  anyPinned={anyPinned}
                  liveTailFooter={chainLiveTailFooter}
                  launchActionsFooter={
                    showChainLaunchActions ? (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={greenlightingLatestBot}
                          onClick={() => void handleGreenlightAndLaunchFromBotMsg(lastMsg)}
                          className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11.5px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          {greenlightingLatestBot ? (
                            <Loader2 size={11} className="animate-spin" />
                          ) : (
                            <Play size={10} fill="currentColor" />
                          )}
                          <span>开工</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenWorkflowEditor()}
                          className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] bg-transparent px-2.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          <SlidersHorizontal size={11} strokeWidth={1.8} />
                          <span>编辑工作流</span>
                        </button>
                      </div>
                    ) : undefined
                  }
                >
                  {chainBody}
                </UnifiedBotChainBubble>
              );
            });

            return (
              <>
                {renderedChains}
                {/* 0ms Instant Live Thinking / Activity Bubble (standalone when not merged into last same-bot Hot Bubble) */}
                {showInstantLiveDraft && !mergeInstantLiveIntoLastChain ? (
                  isNativeRawSession ? (
                    <div className="flex w-full min-w-0 flex-col">
                      <StatusHotBubble
                        cardless
                        bot={instantLiveDraftBot}
                        run={instantLiveRunMeta}
                        onStop={isThreadBusy ? () => handleStop(instantLiveDraftBot?.id) : undefined}
                        onInspect={instantLiveFocusTarget ? () => focusTask(instantLiveFocusTarget) : undefined}
                      />
                    </div>
                  ) : (
                    <div className="flex w-full min-w-0 flex-col gap-1.5">
                      {instantLiveDraftBot ? (
                        <div className="flex items-center gap-2" style={{ paddingLeft: 36 }}>
                          <span className="text-[var(--ink-tertiary)]" style={{ fontSize: 12.5 }}>
                            {instantLiveDraftBot.name}
                          </span>
                        </div>
                      ) : null}
                      <div className="flex items-end gap-2">
                        <div className="shrink-0" style={{ width: 28 }}>
                          {instantLiveDraftBot ? (
                            <BotAvatar
                              bot={instantLiveDraftBot}
                              state={instantLiveAvatarState}
                              size={28}
                            />
                          ) : (
                            <div
                              className="flex h-[28px] w-[28px] items-center justify-center rounded-full text-[11px] font-medium text-[var(--ink-secondary)]"
                              style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                            >
                              AI
                            </div>
                          )}
                        </div>
                        <StatusHotBubble
                          cardless={isNativeRawSession}
                          bot={instantLiveDraftBot}
                          run={instantLiveRunMeta}
                          onStop={isThreadBusy ? () => handleStop(instantLiveDraftBot?.id) : undefined}
                          onInspect={instantLiveFocusTarget ? () => focusTask(instantLiveFocusTarget) : undefined}
                        />
                      </div>
                    </div>
                  )
                ) : null}
              </>
            );
          })()}
        </div>
      </div>

      {/* Composer Footer */}
      <footer
        className="shrink-0 pb-4 transition-[padding-right,background-color] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{ paddingRight: rightFloatingInset, background: "var(--bg-canvas)" }}
      >
        <div className={isNativeRawSession ? NATIVE_COLUMN : COLUMN}>
          {multiSelectMode ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-[18px] px-4 py-2.5"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-float)",
              }}
            >
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                  已选 {orderedSelectedMessages.length} 条
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={orderedSelectedMessages.length === 0}
                  onClick={() => handleBatchForward("separate")}
                  className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-full border-0 bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-45"
                >
                  <Forward size={13} />
                  <span>逐条转发</span>
                </button>
                <button
                  type="button"
                  disabled={orderedSelectedMessages.length === 0}
                  onClick={() => handleBatchForward("merged")}
                  className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-full border-0 bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-45"
                >
                  <Layers size={13} />
                  <span>合并转发</span>
                </button>
                <button
                  type="button"
                  disabled={orderedSelectedMessages.length === 0}
                  onClick={handleBatchCopy}
                  className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-full border-0 bg-[var(--bg-subtle)] px-3 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                >
                  {batchCopied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{batchCopied ? "已复制" : "复制"}</span>
                </button>
                <button
                  type="button"
                  disabled={orderedSelectedMessages.length === 0 || batchDeleting}
                  onClick={() => void handleBatchDelete()}
                  className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-full border-0 bg-[var(--bg-subtle)] px-3 text-[12px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-45"
                  style={{ color: "var(--status-danger)" }}
                >
                  <Trash2 size={13} />
                  <span>{batchDeleting ? "删除中…" : "删除"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleExitMultiSelect}
                  className="tp-press inline-flex h-[30px] items-center gap-1 rounded-full border-0 bg-transparent px-2.5 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <X size={13} />
                  <span>取消</span>
                </button>
              </div>
            </div>
          ) : isRemovedByPeer ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] px-4 py-3"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              <span
                className="min-w-0 flex-1 text-[13px]"
                style={{ color: "var(--ink-secondary)" }}
              >
                {isRemovedGroup && group
                  ? `你已被移出群聊「${group.name}」`
                  : "对方已与你解除好友关系"}
              </span>
              <button
                type="button"
                disabled={deletingRemovedThread}
                onClick={() => void handleDeleteRemovedThread()}
                className="tp-btn tp-btn-secondary tp-btn-sm shrink-0"
              >
                {deletingRemovedThread ? "删除中…" : "删除会话"}
              </button>
            </div>
          ) : (
            <>
              {/* Queued Messages Strip */}
          {threadQueuedMessages.length > 0 ? (
            <div className="mb-2 flex flex-col gap-1.5">
              {threadQueuedMessages.map((qItem) => (
                <div
                  key={qItem.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] px-3 py-2"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-strong)",
                    boxShadow: "var(--shadow-xs)",
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Clock3 size={13} className="shrink-0 text-[var(--ink-tertiary)]" />
                    <span className="shrink-0 text-[11.5px] font-medium text-[var(--ink-secondary)]">
                      排队待发 · 本轮结束后自动发送
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-tertiary)]">
                      「{qItem.text}」
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleWithdrawQueued(qItem)}
                      className="tp-press h-6 rounded-full border-0 bg-transparent px-2 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      撤回改写
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSendQueuedNow(qItem)}
                      className="tp-press h-6 rounded-full border-0 px-2.5 text-[11.5px] font-medium cursor-pointer"
                      style={{
                        background: "var(--bg-raised)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      立即发送(插话)
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div
            className="relative flex flex-col gap-2 px-3 pt-3 pb-2"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--composer-ring)",
              borderRadius: 22,
              boxShadow: "var(--shadow-float)",
            }}
          >
            {/* Composer Workflow Extension Bar — seamless top extension when a workflow is mounted */}
            {attachedWorkflow ? (() => {
              const displayName = attachedWorkflow.turnOverride?.name || attachedWorkflow.netName;
              const currentTier: WorkflowTurnModelTier = attachedWorkflow.modelTier ?? "auto";
              const currentEffort: WorkflowTurnReasoningEffort =
                attachedWorkflow.reasoningEffort ?? "default";
              return (
                <div
                  className="-mx-3 -mt-3 mb-0.5 flex flex-wrap items-center justify-between gap-2 rounded-t-[21.5px] px-3.5 py-2"
                  style={{
                    background: "var(--bg-panel)",
                    borderBottom: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {/* Left: Clean workflow name + 编辑本轮 + × unmount */}
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span
                      className="min-w-0 truncate text-[12px] font-medium text-[var(--ink-primary)]"
                      title={displayName}
                    >
                      {displayName}
                    </span>
                    {attachedWorkflow.turnOverride ? (
                      <span
                        className="inline-flex h-[17px] shrink-0 items-center rounded-full px-1.5 text-[10px] font-medium text-[var(--ink-secondary)]"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                        title="本轮已应用临时调整（不影响已保存模板）"
                      >
                        本轮已调优
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => handleOpenWorkflowEditor({ turnOverrideMode: true })}
                      title="自定义本轮工作流配置（不修改已保存模板）"
                      className="tp-press ml-0.5 inline-flex h-[21px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <SlidersHorizontal size={10.5} strokeWidth={1.9} />
                      <span>编辑本轮</span>
                    </button>
                    <button
                      type="button"
                      aria-label="卸载工作流"
                      title="取消挂载工作流"
                      onClick={() => {
                        setAttachedWorkflowByThread((prev) => ({
                          ...prev,
                          [thread.id]: null,
                        }));
                      }}
                      className="tp-press inline-flex h-[20px] w-[20px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <X size={11.5} strokeWidth={2} />
                    </button>
                  </div>

                  {/* Right: Flat inline selectors for 本轮模型档位 & 思考强度 (no nested white cards) */}
                  <div className="flex shrink-0 items-center gap-2.5">
                    <label
                      className="inline-flex h-[22px] cursor-pointer items-center gap-1 text-[11px] text-[var(--ink-tertiary)] transition-colors hover:text-[var(--ink-secondary)]"
                      title="本轮模型档位"
                    >
                      <span className="shrink-0 select-none">档位 ·</span>
                      <span className="relative inline-flex items-center">
                        <select
                          aria-label="本轮模型档位"
                          value={currentTier}
                          onChange={(e) =>
                            handleUpdateAttachedWorkflowPrefs({
                              modelTier: e.target.value as WorkflowTurnModelTier,
                            })
                          }
                          className="cursor-pointer appearance-none border-0 bg-transparent pr-3.5 text-[11px] font-medium text-[var(--ink-primary)] outline-none"
                        >
                          {WORKFLOW_TURN_MODEL_TIERS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          size={10}
                          strokeWidth={2}
                          className="pointer-events-none absolute right-0 text-[var(--ink-muted)]"
                        />
                      </span>
                    </label>

                    <span
                      className="h-3 w-[0.5px] shrink-0"
                      style={{ background: "var(--edge-hairline)" }}
                      aria-hidden="true"
                    />

                    <label
                      className="inline-flex h-[22px] cursor-pointer items-center gap-1 text-[11px] text-[var(--ink-tertiary)] transition-colors hover:text-[var(--ink-secondary)]"
                      title="本轮思考强度"
                    >
                      <span className="shrink-0 select-none">思考 ·</span>
                      <span className="relative inline-flex items-center">
                        <select
                          aria-label="本轮思考强度"
                          value={currentEffort}
                          onChange={(e) =>
                            handleUpdateAttachedWorkflowPrefs({
                              reasoningEffort: e.target.value as WorkflowTurnReasoningEffort,
                            })
                          }
                          className="cursor-pointer appearance-none border-0 bg-transparent pr-3.5 text-[11px] font-medium text-[var(--ink-primary)] outline-none"
                        >
                          {WORKFLOW_TURN_REASONING_EFFORTS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          size={10}
                          strokeWidth={2}
                          className="pointer-events-none absolute right-0 text-[var(--ink-muted)]"
                        />
                      </span>
                    </label>
                  </div>
                </div>
              );
            })() : null}

            {/* Slash Command & Skill Autocomplete */}
            {slashSuggestions.length > 0 ? (
              <div
                role="listbox"
                aria-label="命令与技能补全"
                className="absolute right-0 bottom-full left-0 z-40 mb-2 overflow-hidden rounded-[16px] p-1.5"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-popover)",
                  maxHeight: 260,
                  overflowY: "auto",
                }}
              >
                <div
                  className="flex items-center justify-between px-2.5 py-1"
                  style={{ fontSize: 11, color: "var(--ink-muted)" }}
                >
                  <span className="inline-flex items-center gap-1">
                    <Terminal size={11} />
                    斜杠命令与手动技能
                  </span>
                  <span>↑↓ 选择 · Enter / Tab 插入 · Esc 关闭</span>
                </div>
                {slashSuggestions.map((item, idx) => {
                  const active = idx === activeSlashIndex;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setSlashIndex(idx)}
                      onClick={() => applySlashSuggestion(item)}
                      className="flex w-full items-center gap-2.5 rounded-[10px] border-0 px-2.5 py-2 text-left cursor-pointer transition-colors"
                      style={{
                        background: active ? "var(--bg-raised)" : "transparent",
                      }}
                    >
                      {item.showAvatar && item.bot ? (
                        <BotAvatar bot={item.bot} size={18} staticOnly />
                      ) : null}
                      <span
                        className="font-mono-code shrink-0"
                        style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}
                      >
                        {item.label}
                      </span>
                      {item.isSkill ? (
                        <span
                          className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                            color: "var(--ink-tertiary)",
                          }}
                        >
                          Skill
                        </span>
                      ) : null}
                      <span
                        className="min-w-0 flex-1 truncate"
                        style={{ fontSize: 12, color: "var(--ink-tertiary)" }}
                      >
                        {item.description}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* Inline @ Mention Autocomplete */}
            {mentionQueryState && mentionQueryState.items.length > 0 ? (
              <div
                role="listbox"
                aria-label="提及成员补全"
                className="absolute right-0 bottom-full left-0 z-40 mb-2 overflow-hidden rounded-[16px] p-1.5"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-popover)",
                  maxHeight: 248,
                  overflowY: "auto",
                }}
              >
                <div
                  className="flex items-center justify-between px-2.5 py-1"
                  style={{ fontSize: 11, color: "var(--ink-muted)" }}
                >
                  <span className="inline-flex items-center gap-1">
                    <AtSign size={11} />
                    提及成员
                  </span>
                  <span>↑↓ 选择 · Enter / Tab 完成 · Esc 关闭</span>
                </div>
                {mentionQueryState.items.map((cand, idx) => {
                  const isDisabled = Boolean(cand.busyElsewhere);
                  const active = !isDisabled && idx === activeMentionIndex;
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      aria-disabled={isDisabled || undefined}
                      title={cand.busyElsewhereTitle}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => {
                        if (!isDisabled) setMentionIndex(idx);
                      }}
                      onClick={() => {
                        if (!isDisabled) applyMentionCandidate(cand);
                      }}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded-[10px] border-0 px-2.5 py-1.5 text-left transition-colors",
                        isDisabled ? "cursor-not-allowed" : "cursor-pointer",
                      )}
                      style={{
                        opacity: isDisabled ? 0.45 : undefined,
                        background: active ? "var(--bg-raised)" : "transparent",
                      }}
                    >
                      {cand.bot ? (
                        <BotAvatar bot={cand.bot} size={20} staticOnly />
                      ) : (
                        <PersonAvatar
                          name={cand.name}
                          avatarUrl={cand.friend?.avatarUrl}
                          size={20}
                        />
                      )}
                      <span
                        className="shrink-0"
                        style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}
                      >
                        @{cand.name}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate"
                        style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                      >
                        {cand.subtitle}
                      </span>
                      {isDisabled ? (
                        <span
                          className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-tertiary)]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          在别处忙碌
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* Reply & Doc Context Capsule Bar */}
            {replyTo || attachedCapsule ? (
              <div className="flex flex-wrap items-center gap-1.5 px-1">
                {replyTo ? (
                  <span
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full py-1 pr-1 pl-2.5"
                    style={{
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 12,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <span className="truncate">
                      回复 {replyTo.senderName ?? "消息"}：{replyTo.text}
                    </span>
                    <button
                      type="button"
                      aria-label="取消回复"
                      className="tp-icon-btn"
                      style={{ width: 18, height: 18 }}
                      onClick={() => setReplyTo(null)}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ) : null}
                {attachedCapsule ? (
                  <ContextCapsuleChip
                    capsule={attachedCapsule}
                    onRemove={() => {
                      setAttachedCapsule(null);
                      setAttachedFileCapsules([]);
                    }}
                  />
                ) : null}
              </div>
            ) : null}

            {/* Single-turn Discuss -> Execute Conflict Hint Banner */}
            {singleTurnExecuteOverride ? (
              <div
                className="mx-0.5 flex items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-[11.5px]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-strong)",
                  color: "var(--ink-primary)",
                }}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Play size={11.5} strokeWidth={2.2} className="shrink-0" style={{ color: "var(--ink-primary)" }} />
                  <span className="truncate font-medium">
                    仅本轮已切换为「执行」模式
                  </span>
                  <span className="hidden truncate text-[11px] text-[var(--ink-tertiary)] sm:inline">
                    · 发送后自动保持房间默认讨论模式
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setSingleTurnExecuteOverride(false)}
                  className="tp-press shrink-0 rounded-[6px] border-0 bg-transparent px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : hasDiscussExecutionConflict && !conflictBannerDismissed ? (
              <div
                className="mx-0.5 flex flex-wrap items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-[11.5px]"
                style={{
                  background: "color-mix(in srgb, rgba(217, 119, 6, 0.08) 100%, var(--bg-subtle))",
                  border: "0.5px solid rgba(217, 119, 6, 0.36)",
                  color: "var(--ink-primary)",
                }}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Sparkles size={12} strokeWidth={2} className="shrink-0 text-amber-600 dark:text-amber-400" />
                  <span className="truncate">
                    当前为「获准再动手」模式，检测到执行/修改请求
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={async () => {
                      if (!currentThreadId) return;
                      const res = await desktopApi.greenlightThread(currentThreadId);
                      if (res?.discussionState) {
                        handleChangeDiscussion(res.discussionState);
                      }
                      setConflictBannerDismissed(true);
                    }}
                    className="tp-press inline-flex h-[22px] items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-canvas)] hover:opacity-90 cursor-pointer"
                  >
                    <Play size={10} strokeWidth={2.2} />
                    <span>确认开工（放行本次）</span>
                  </button>
                  <button
                    type="button"
                    aria-label="忽略提示"
                    title="保持讨论模式"
                    onClick={() => setConflictBannerDismissed(true)}
                    className="tp-icon-btn"
                    style={{ width: 20, height: 20 }}
                  >
                    <X size={11} />
                  </button>
                </div>
              </div>
            ) : null}

            {/* Pending Image Thumbnails & File Chips */}
            <ComposerAttachmentBar
              attachments={pendingAttachments}
              uploadingCount={uploadingCount}
              onRemove={(id) =>
                setPendingAttachments((prev) => prev.filter((a) => a.id !== id))
              }
            />

            <div className="tp-mention-editor">
              <div
                ref={composerMirrorRef}
                aria-hidden="true"
                className="tp-mention-editor-mirror px-1.5"
                style={{ fontSize: 14.5, lineHeight: "24px" }}
              >
                {composerMirrorNodes}
                {"\n"}
              </div>
              <textarea
                ref={inputRef}
                rows={1}
                value={draft}
                onFocus={() => setComposerFocused(true)}
                onBlur={() => setComposerFocused(false)}
                onScroll={syncComposerMirror}
                onPaste={handleTextareaPaste}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setCaretIndex(e.target.selectionStart ?? e.target.value.length);
                  setSlashDismissedDraft(null);
                  setMentionDismissedDraft(null);
                }}
                onSelect={(e) => {
                  setCaretIndex(e.currentTarget.selectionStart ?? 0);
                }}
                onClick={(e) => {
                  setCaretIndex(e.currentTarget.selectionStart ?? 0);
                }}
                onKeyUp={(e) => {
                  setCaretIndex(e.currentTarget.selectionStart ?? 0);
                }}
                onKeyDown={(e) => {
                  if (slashSuggestions.length > 0 && !e.nativeEvent.isComposing) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setSlashIndex((i) => (i + 1) % slashSuggestions.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setSlashIndex(
                        (i) => (i - 1 + slashSuggestions.length) % slashSuggestions.length,
                      );
                      return;
                    }
                    if (
                      e.key === "Tab" ||
                      (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey)
                    ) {
                      e.preventDefault();
                      const picked = slashSuggestions[activeSlashIndex];
                      if (picked) applySlashSuggestion(picked);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setSlashDismissedDraft(draft);
                      return;
                    }
                  }

                  if (
                    mentionQueryState &&
                    mentionQueryState.items.length > 0 &&
                    !e.nativeEvent.isComposing
                  ) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      const items = mentionQueryState.items;
                      setMentionIndex((curr) => {
                        const base = activeMentionIndex >= 0 ? activeMentionIndex : curr;
                        for (let step = 1; step <= items.length; step += 1) {
                          const next = (base + step) % items.length;
                          if (!items[next]?.busyElsewhere) return next;
                        }
                        return curr;
                      });
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      const items = mentionQueryState.items;
                      setMentionIndex((curr) => {
                        const base = activeMentionIndex >= 0 ? activeMentionIndex : curr;
                        for (let step = 1; step <= items.length; step += 1) {
                          const next = (base - step + items.length) % items.length;
                          if (!items[next]?.busyElsewhere) return next;
                        }
                        return curr;
                      });
                      return;
                    }
                    if (
                      e.key === "Tab" ||
                      (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey)
                    ) {
                      e.preventDefault();
                      const picked =
                        activeMentionIndex >= 0
                          ? mentionQueryState.items[activeMentionIndex]
                          : undefined;
                      if (picked && !picked.busyElsewhere) {
                        applyMentionCandidate(picked);
                      }
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setMentionDismissedDraft(draft);
                      return;
                    }
                  }

                  // Atomic Backspace / Delete for @MemberName tokens
                  if (
                    !e.nativeEvent.isComposing &&
                    !e.shiftKey &&
                    !e.altKey &&
                    !e.metaKey &&
                    !e.ctrlKey &&
                    (e.key === "Backspace" || e.key === "Delete") &&
                    composerMentionAtoms.length > 0
                  ) {
                    const selStart = e.currentTarget.selectionStart ?? 0;
                    const selEnd = e.currentTarget.selectionEnd ?? 0;
                    if (selStart === selEnd) {
                      const atom =
                        e.key === "Backspace"
                          ? composerMentionAtoms.find(
                              (a) => selStart > a.start && selStart <= a.end,
                            )
                          : composerMentionAtoms.find(
                              (a) => selStart >= a.start && selStart < a.end,
                            );
                      if (atom) {
                        e.preventDefault();
                        const nextDraft = draft.slice(0, atom.start) + draft.slice(atom.end);
                        draftRef.current = nextDraft;
                        setDraft(nextDraft);
                        setCaretIndex(atom.start);
                        window.requestAnimationFrame(() => {
                          inputRef.current?.setSelectionRange(atom.start, atom.start);
                        });
                        return;
                      }
                    }
                  }

                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  const mode =
                    typeof window !== "undefined"
                      ? window.localStorage.getItem("3pace-send-key")
                      : "enter";
                  const shouldSend =
                    mode === "cmd_enter" ? e.metaKey || e.ctrlKey : !e.shiftKey;
                  if (shouldSend) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={
                  singleTurnExecuteOverride || (activeDiscussion.enabled && activeDiscussion.oneShotWriteUnlocked)
                    ? "已放行本次执行，发消息…"
                    : activePermissionMode === "discuss"
                      ? "讨论中，发消息…"
                      : thread.title?.trim()
                        ? `给 ${thread.title.trim()} 发消息`
                        : "发消息…"
                }
                className="block w-full resize-none border-0 bg-transparent px-1.5 outline-none"
                style={{ fontSize: 14.5, lineHeight: "24px" }}
              />
            </div>

            {/* Bottom Toolbar: + | Borderless H3 Controls | Mic | Stop | Send */}
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-label="发送图片文件、附带文档或调用技能"
                title="发送图片文件、附带文档或调用技能"
                className="tp-round-btn"
                style={{ width: 28, height: 28 }}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setPlusMenu({ x: r.left, y: r.top, kind: "root" });
                }}
              >
                <Plus size={15} strokeWidth={1.85} />
              </button>

              <ComposerControls
                threadId={thread.id}
                meName={snapshot.me.name}
                threadKind={thread.kind}
                group={group}
                dmBot={dmBot}
                memberBots={memberBots}
                recipientBots={recipientBots}
                explicitMentionBots={explicitMentionBots}
                explicitMentionFriendsCount={explicitMentionFriends.length}
                replyTargetBotId={replyTo?.senderBotId ?? null}
                effectiveGroupRouting={group ? effectiveGroupRouting : undefined}
                modelOptions={modelOptions}
                liveEngines={liveEngines}
                skills={snapshot.skills}
                coreWorkflows={effectiveRhythms}
                armedRhythmId={armedRhythmId}
                loopEnabled={activeLoopEnabled}
                loopMaxRounds={activeLoopMaxRounds}
                workflowTopMode={activeWorkflowTopMode}
                discussion={activeDiscussion}
                permissionMode={activePermissionMode}
                thinkingPresets={thinkingPresets}
                activeThinkingPreset={activeThinkingPreset}
                onChangeWorkflowTopMode={handleChangeWorkflowTopMode}
                onChangeArmedRhythm={handleChangeArmedRhythm}
                onChangeLoop={handleChangeLoop}
                onChangeDiscussion={handleChangeDiscussion}
                onChangePermissionMode={handleChangePermissionMode}
                onUpdateBot={updateBot}
                onUpdateGroup={updateGroup}
                onSelectThinkingPreset={handleSelectThinkingPreset}
                onInsertText={(token) => {
                  setDraft((prev) => {
                    const prefix = prev.trimEnd();
                    const next = prefix ? `${prefix} ${token}` : token;
                    setCaretIndex(next.length);
                    return next;
                  });
                  window.requestAnimationFrame(() => {
                    inputRef.current?.focus();
                  });
                }}
                onRefreshSnapshot={refreshSnapshot}
                onOpenWorkflowPanel={onOpenWorkflowPanel}
                onGreenlightSuccess={() => {
                  setConflictBannerDismissed(true);
                  window.requestAnimationFrame(() => {
                    inputRef.current?.focus();
                  });
                }}
              />

              <span className="flex-1" />

              {voiceDraft.voiceState !== "idle" || voiceHint || voiceDraft.lastRawVoiceDraft ? (
                <span
                  className="inline-flex items-center gap-1.5 px-2"
                  style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                >
                  {voiceDraft.isRecording ? (
                    <>
                      <span
                        className="inline-block h-1.5 w-1.5 rounded-full animate-pulse"
                        style={{ background: "var(--ink-primary)" }}
                      />
                      {voiceDraft.statusLabel || "正在聆听…"}
                    </>
                  ) : voiceDraft.isTranscribing || voiceDraft.isPolishing ? (
                    voiceDraft.statusLabel || "梳理润色中…"
                  ) : voiceHint ? (
                    voiceHint
                  ) : voiceDraft.lastRawVoiceDraft ? (
                    <button
                      type="button"
                      onClick={() => voiceDraft.restoreRawVoiceDraft()}
                      className="cursor-pointer border-0 bg-transparent p-0 underline decoration-black/20 underline-offset-2 hover:text-[var(--ink-primary)]"
                      style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                      title="恢复润色前的原始口语草稿"
                    >
                      已润色 · 恢复原稿
                    </button>
                  ) : null}
                </span>
              ) : null}

              <button
                type="button"
                aria-label={voiceDraft.isRecording ? "确认并梳理语音草稿" : "语音输入"}
                title={voiceDraft.isRecording ? "点击确认并自动梳理润色" : "实时语音输入（确认后自动润色）"}
                className={cn("tp-round-btn", voiceDraft.isRecording && "tp-is-active")}
                style={{ width: 30, height: 30 }}
                disabled={voiceDraft.isTranscribing || voiceDraft.isPolishing}
                onClick={() => void handleToggleVoice()}
              >
                {voiceDraft.isRecording ? (
                  <Square size={10.5} fill="currentColor" />
                ) : (
                  <Mic size={14.5} strokeWidth={1.8} />
                )}
              </button>

              <button
                type="button"
                aria-label="发送"
                title="发送（Enter）"
                className="tp-round-btn tp-round-btn-solid"
                style={{ width: 32, height: 32 }}
                disabled={!canSend}
                onClick={() => void handleSend()}
              >
                <ArrowUp size={15.5} strokeWidth={2.2} />
              </button>
            </div>
          </div>
            </>
          )}
        </div>
      </footer>

      {/* Dedicated Bot Live Screen Modal */}
      <BotScreenModal
        open={Boolean(screenModalBot)}
        bot={screenModalBot}
        threadId={thread.id}
        isGroupChat={Boolean(group)}
        project={project}
        snapshot={snapshot}
        queuedBotIds={queuedBotIds}
        modelOptions={modelOptions}
        liveEngines={liveEngines}
        onClose={() => setScreenModalBotId(null)}
        onSpeakToBot={(targetBot) => {
          if (group) {
            mentionBot(targetBot.name);
          } else {
            window.requestAnimationFrame(() => {
              inputRef.current?.focus();
            });
          }
        }}
        onPinToRightDock={(surface, botId) => {
          focusLiveSurface(surface, { botId });
        }}
        onUpdateBot={updateBot}
        onResolveReview={resolveReview}
        onOpenDocInWorkspace={(docId) => openDocInWorkspace(docId, { summonThreadId: thread.id })}
        onOpenMiniAppWorkspace={(appId) => openMiniApp(appId)}
        onRefreshSnapshot={refreshSnapshot}
      />

      {/* + Menu: Root */}
      <ContextMenu
        open={plusMenu?.kind === "root"}
        x={plusMenu?.x ?? 0}
        y={(plusMenu?.y ?? 0) - 196}
        onClose={() => setPlusMenu(null)}
        items={[
          {
            id: "upload-files",
            label: "发送图片或文件…",
            shortcut: "⌘V",
            onSelect: () => {
              window.requestAnimationFrame(() => {
                fileInputRef.current?.click();
              });
            },
          },
          {
            id: "thinking-presets",
            label: "技能方案 ▸",
            shortcut: activeThinkingPreset ? activeThinkingPreset.name : "无",
            separatorBefore: true,
            onSelect: () => setPlusMenu((m) => (m ? { ...m, kind: "presets" } : m)),
          },
          {
            id: "skills",
            label: "调用技能 (Manual Skill)…",
            shortcut: `${installedSkills.length}`,
            onSelect: () => setPlusMenu((m) => (m ? { ...m, kind: "skills" } : m)),
          },
          {
            id: "docs",
            label: "附上一份文档…",
            onSelect: () => setPlusMenu((m) => (m ? { ...m, kind: "docs" } : m)),
          },
          {
            id: "mention",
            label: "叫一个成员…",
            onSelect: () => setPlusMenu((m) => (m ? { ...m, kind: "mention" } : m)),
          },
        ]}
      />

      {/* + Menu: Skill / Thinking Scheme Presets */}
      <ContextMenu
        open={plusMenu?.kind === "presets"}
        x={plusMenu?.x ?? 0}
        y={(plusMenu?.y ?? 0) - Math.min(8, 1 + thinkingPresets.length) * 34 - 18}
        onClose={() => setPlusMenu(null)}
        items={[
          {
            id: "preset-none",
            label: "无",
            shortcut: !activeThinkingPreset ? "✓" : undefined,
            onSelect: () => {
              void handleSelectThinkingPreset(null);
            },
          },
          ...thinkingPresets.map((preset, idx) => ({
            id: `preset-${preset.id}`,
            label: preset.name,
            shortcut: activeThinkingPreset?.id === preset.id ? "✓" : undefined,
            separatorBefore: idx === 0,
            onSelect: () => {
              void handleSelectThinkingPreset(preset.id);
            },
          })),
        ]}
      />

      {/* + Menu: Manual Skills */}
      <ContextMenu
        open={plusMenu?.kind === "skills"}
        x={plusMenu?.x ?? 0}
        y={(plusMenu?.y ?? 0) - Math.min(8, Math.max(1, installedSkills.length)) * 33 - 16}
        onClose={() => setPlusMenu(null)}
        items={
          installedSkills.length > 0
            ? installedSkills.map((sk) => ({
                id: sk.id,
                label: sk.name,
                shortcut: `/${sk.slug}`,
                onSelect: () => invokeSkillInComposer(sk),
              }))
            : [
                {
                  id: "empty-skills",
                  label: "暂无已安装的技能",
                  onSelect: () => {},
                },
              ]
        }
      />

      {/* + Menu: Docs */}
      <ContextMenu
        open={plusMenu?.kind === "docs"}
        x={plusMenu?.x ?? 0}
        y={(plusMenu?.y ?? 0) - Math.min(8, Math.max(1, snapshot.docs.length)) * 33 - 12}
        onClose={() => setPlusMenu(null)}
        items={
          snapshot.docs.length > 0
            ? snapshot.docs.map((d) => ({
                id: d.id,
                label: d.title,
                onSelect: () =>
                  setAttachedCapsule({
                    targetKind: d.kind === "sheet" ? "sheet" : "doc",
                    targetId: d.id,
                    title: d.title,
                    selectionLabel: d.kind === "sheet" ? "A1:H8" : undefined,
                  }),
              }))
            : [
                {
                  id: "empty-docs",
                  label: "暂无文档",
                  onSelect: () => {},
                },
              ]
        }
      />

      {/* + Menu: Mention */}
      <ContextMenu
        open={plusMenu?.kind === "mention"}
        x={plusMenu?.x ?? 0}
        y={(plusMenu?.y ?? 0) - Math.min(8, Math.max(1, mentionCandidates.length)) * 33 - 12}
        onClose={() => setPlusMenu(null)}
        items={mentionCandidates.map((c) => ({
          id: c.id,
          label: `@${c.name}`,
          onSelect: () => mentionBot(c.name),
        }))}
      />

      {/* Top-Right ... Thread Menu */}
      <ContextMenu
        open={Boolean(threadMoreMenu)}
        x={threadMoreMenu?.x ?? 0}
        y={threadMoreMenu?.y ?? 0}
        onClose={() => setThreadMoreMenu(null)}
        items={[
          {
            id: "compact-thread",
            label: "压缩长对话上下文",
            onSelect: () => {
              void desktopApi.clearOrCompactThread(thread.id, "compact").then(() => refreshSnapshot());
            },
          },
          {
            id: "clear-thread",
            label: "清空当前对话记录",
            danger: true,
            separatorBefore: true,
            onSelect: () => {
              void desktopApi.clearOrCompactThread(thread.id, "clear").then(() => refreshSnapshot());
            },
          },
        ]}
      />
      <ForwardMessageModal
        target={batchForwardTarget}
        currentThreadId={thread.id}
        onClose={() => setBatchForwardTarget(null)}
        onForwarded={() => {
          handleExitMultiSelect();
        }}
      />
      <WorkflowBlockStudioModal
        open={workflowEditorModal.open}
        net={workflowEditorModal.net}
        ephemeralMode={workflowEditorModal.ephemeralMode}
        turnOverrideMode={workflowEditorModal.turnOverrideMode}
        onApplyTurnOverride={
          workflowEditorModal.turnOverrideMode ? handleApplyWorkflowTurnOverride : undefined
        }
        roomName={thread.title}
        roomBots={memberBots}
        threadId={thread.id}
        projectId={resolvedProjectId}
        onSaved={handleWorkflowModalSaved}
        onClose={() => setWorkflowEditorModal((prev) => ({ ...prev, open: false }))}
      />
    </section>
  );
}
