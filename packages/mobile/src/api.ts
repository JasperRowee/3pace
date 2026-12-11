import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  ApprovalReleasePolicy,
  ArenaContestantSpec,
  ArenaJudgeSpec,
  ArenaMediaKind,
  ArenaV2Session,
  AssistantHeartbeatConfig,
  Bot,
  BotCallPolicy,
  BotGuardrailRule,
  BrowserProfileInfo,
  ChatAttachment,
  CloudSyncConfig,
  DefaultResponderMode,
  DiscussionChannelState,
  DocItem,
  DocKind,
  EngineAccountStatus,
  FileAccessGrant,
  FileAccessLevel,
  FileContextCapsule,
  FriendRemoteControlPolicy,
  Group,
  GroupRecipientRouting,
  I18nStateSnapshot,
  InterviewSession,
  LiveBrowserActionPayload,
  LiveBrowserScreenshotResponse,
  LiveBrowserStatusResponse,
  LocalFileNode,
  Message,
  MiniAppItem,
  MountedFolder,
  ProjectContentPolicy,
  RemoteBotRuntimeSnapshot,
  RemoteDebugPolicy,
  RhythmDesignFirst,
  SheetTab,
  SheetSave,
  SkillItem,
  SkillSharePayload,
  TeamCustomPermission,
  ThreadReadReceipt,
  UsageHeatmapResponse,
  WorkflowNetDefinition,
  WorkflowNetRun,
  WorkflowTopMode,
} from "@3pace/shared";
import {
  type MobileCredentialVaultSyncResult,
  type OfflineDirectChatInput,
  type OfflineDirectChatResult,
  type OfflineVaultSummary,
  getOfflineVaultSummary,
  hydrateOfflineVaultFromNativeStorage,
  isOfflineBackupEnabled,
  saveLocalApiKey,
  sendOfflineDirectChat,
  setOfflineBackupEnabled,
  syncCredentialVaultFromMac,
} from "./lib/offline-api.ts";

export type {
  FileAccessLevel,
  MobileCredentialVaultSyncResult,
  OfflineDirectChatInput,
  OfflineDirectChatResult,
  OfflineVaultSummary,
  RhythmDesignFirst,
};
export {
  getOfflineVaultSummary,
  hydrateOfflineVaultFromNativeStorage,
  isOfflineBackupEnabled,
  saveLocalApiKey,
  sendOfflineDirectChat,
  setOfflineBackupEnabled,
  syncCredentialVaultFromMac,
};

export type MobilePermissionMode = "discuss" | "review_each" | "default" | "full_auto";

export function normalizeMobilePermissionMode(raw: unknown): MobilePermissionMode {
  if (raw === "discuss" || raw === "review_each" || raw === "default" || raw === "full_auto") {
    return raw;
  }
  if (raw === "approval") {
    return "default";
  }
  return "default";
}

export interface MobileModelLabResultItem {
  id: string;
  slot?: string;
  engine: string;
  model: string;
  label: string;
  effortLevel?: string | null;
  sourceBotName?: string | null;
  output: string;
  durationMs: number;
  charCount?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  ok: boolean;
  error?: string;
}

export interface MobileModelLabJudgeScoreItem {
  candidateId: string;
  label?: string;
  score: number;
  reason?: string;
}

export interface MobileModelLabJudgeResult {
  judgeModel?: string;
  winnerId?: string;
  winnerLabel?: string;
  summary?: string;
  scores?: MobileModelLabJudgeScoreItem[];
}

export interface MobileModelLabRun {
  id: string;
  createdAt: number;
  prompt: string;
  domain?: string;
  results: MobileModelLabResultItem[];
  judgeResults?: MobileModelLabJudgeResult[];
  bestScore?: number | null;
}

export interface MobileModelLabLeaderboardEntry {
  model: string;
  engine?: string;
  label?: string;
  elo?: number;
  wins?: number;
  losses?: number;
  draws?: number;
  totalRuns?: number;
  winRate?: number;
  avgScore?: number;
  avgLatencyMs?: number;
  intelligence?: number;
  coding?: number;
  speed?: number;
  domain?: string;
  domainScores?: Record<string, number>;
}

export interface MobileModelLabLeaderboardResponse {
  ok?: boolean;
  entries?: MobileModelLabLeaderboardEntry[];
  leaderboard?: MobileModelLabLeaderboardEntry[];
  updatedAt?: number;
}

export interface ArtifactPreviewMeta {
  ok: boolean;
  id?: string;
  title?: string;
  kind?: string;
  mimeType?: string;
  filePath?: string;
  sizeBytes?: number;
  textContent?: string;
  truncated?: boolean;
  rawUrl?: string;
  error?: string;
}

export type MobilePlanRepeatRule = "none" | "daily" | "weekdays" | "weekly";
export type MobilePlanPriority = "low" | "normal" | "high";
export type MobilePlanStatus = "todo" | "done";

export interface MobilePlanItem {
  id: string;
  title: string;
  note?: string;
  dueAt?: number | null;
  remindBeforeMin?: number | null;
  repeatRule?: MobilePlanRepeatRule;
  priority: MobilePlanPriority;
  status: MobilePlanStatus;
  linkedBotId?: string | null;
  linkedThreadId?: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt?: number | null;
}

export interface MobileCloudSyncServerStats {
  usedBytes: number;
  maxTotalStorageBytes: number;
  maxBlobBytes: number;
  activeTokens: number;
  envelopeCount: number;
  blobCount: number;
}

export type MobileCloudSyncConfig = CloudSyncConfig & {
  hasAdminSecret?: boolean;
};

export interface MobileCloudSyncTestResult {
  ok: boolean;
  reachable: boolean;
  latencyMs?: number;
  stats?: MobileCloudSyncServerStats;
  error?: string;
}

export interface MobileCloudSyncSyncNowResult {
  ok: boolean;
  pushedCount?: number;
  pulledCount?: number;
  lastSyncedAt?: number | null;
  error?: string;
}

export interface ThreePaceNativeConfig {
  apiBase?: string;
  pairToken?: string;
  isConnected?: boolean;
  duoSideEdge?: "trailing" | "leading" | "none";
  devCockpit?: boolean;
}

export type MobileBrowserActionPayload = LiveBrowserActionPayload & {
  button?: "left" | "right";
};

export type MobileBrowserActionResponse = LiveBrowserStatusResponse & {
  focusedEditable?: boolean;
};

export interface ResolveEmailCardPayload {
  action: "send" | "cancel";
  to?: string;
  cc?: string;
  subject?: string;
  body?: string;
  accountId?: string;
}

export interface SubmitLoginCardPayload {
  action?: "submit" | "cancel" | "fetch_email_otp";
  credentials?: Record<string, string>;
  values?: Record<string, string>;
  authorizeEmailOtp?: boolean;
}

export interface MobileStoreCatalogItem {
  slug: string;
  id?: string;
  name: string;
  shortDesc?: string;
  description?: string;
  category?: string;
  icon?: string;
  accent?: string;
  version?: string;
  permissions?: string[];
  defaultPinToNav?: boolean;
  installed?: boolean;
  installedAppId?: string | null;
}

export interface MobileInboxEmailThreadMessage {
  id: string;
  from: string;
  to?: string;
  subject?: string;
  date: string;
  timestampMs?: number;
  body: string;
  isSent?: boolean;
}

export interface MobileApiClient {
  baseUrl: string;
  buildAuthedUrl: (path: string) => string;
  fetchThreadMessages: (threadId: string, limit?: number) => Promise<Message[]>;
  sendMessage: (
    threadId: string,
    text: string,
    contextCapsule?: FileContextCapsule | null,
    attachments?: ChatAttachment[],
    options?: {
      replyToId?: string;
      workMode?: "chat" | "dispatch";
      workflowTopMode?: WorkflowTopMode;
      dispatchStrategy?: string;
      recipientRouting?: GroupRecipientRouting;
      permissionMode?: MobilePermissionMode;
      discussion?: DiscussionChannelState | null;
      rhythmId?: string | null;
      dispatchEffort?: string;
      designFirst?: RhythmDesignFirst;
      loopEnabled?: boolean;
      loopMaxRounds?: number | null;
      clientMsgId?: string;
    },
  ) => Promise<boolean>;
  stopThread: (threadId: string, botId?: string) => Promise<boolean>;
  continueBotMessage: (threadId: string, messageId: string, botId?: string) => Promise<boolean>;
  fetchBotRemoteDebug: (
    botId: string,
  ) => Promise<{ ok: boolean; runtime?: RemoteBotRuntimeSnapshot; error?: string; code?: string }>;
  stopBotRemoteTurn: (
    botId: string,
  ) => Promise<{ ok: boolean; stopped?: boolean; pendingApproval?: boolean; message?: string; error?: string; code?: string }>;
  execRemoteDebugCommand: (
    botId: string,
    command: string,
  ) => Promise<{
    ok: boolean;
    stdout?: string;
    stderr?: string;
    output?: string;
    exitCode?: number | null;
    pendingApproval?: boolean;
    approvalId?: string;
    message?: string;
    error?: string;
    code?: string;
  }>;
  resetRemoteBotSession: (
    botId: string,
  ) => Promise<{
    ok: boolean;
    reset?: boolean;
    pendingApproval?: boolean;
    approvalId?: string;
    message?: string;
    error?: string;
    code?: string;
  }>;
  fetchRemoteDebugLogs: (
    botId: string,
  ) => Promise<{
    ok: boolean;
    lines?: string[];
    logs?: string[];
    runtime?: RemoteBotRuntimeSnapshot;
    pendingApproval?: boolean;
    error?: string;
    code?: string;
  }>;
  fireWakeup: (wakeupId: string, triggerSummary?: string) => Promise<boolean>;
  cancelWakeup: (wakeupId: string) => Promise<boolean>;
  controlThreadLoop: (threadId: string, action: "pause" | "resume" | "stop") => Promise<boolean>;
  uploadAttachment: (file: File) => Promise<ChatAttachment | null>;
  lookupP2pProfile: (irohNodeId: string) => Promise<{ name?: string; avatarUrl?: string | null; online?: boolean } | null>;
  updateMe: (patch: {
    name?: string;
    avatarUrl?: string | null;
    bio?: string;
    presence?: "online" | "focus" | "busy";
    publicBotIds?: string[];
  }) => Promise<boolean>;
  fetchMyFriendCard: () => Promise<{
    ok?: boolean;
    shareCard?: string;
    nodeId?: string;
    friendQrUri?: string;
    friendQrSvg?: string;
  } | null>;
  updateThreadFlags: (
    threadId: string,
    patch: {
      hidden?: boolean;
      pinned?: boolean;
      muted?: boolean;
      markRead?: boolean;
      loopEnabled?: boolean;
      loopMaxRounds?: number | null;
    },
  ) => Promise<boolean>;
  markThreadRead: (threadId: string, lastReadMessageId?: string | null) => Promise<boolean>;
  resolveActionCard: (
    cardId: string,
    resolution: Exclude<ActionCardPayload["status"], "pending">,
  ) => Promise<boolean>;
  resolveEmailCard: (
    cardId: string,
    payload: ResolveEmailCardPayload,
  ) => Promise<{ ok: boolean; error?: string }>;
  submitLoginCard: (
    cardId: string,
    payload: SubmitLoginCardPayload,
  ) => Promise<{ ok: boolean; otp?: string; message?: string; error?: string }>;
  installSkill: (skillId: string) => Promise<boolean>;
  fetchStoreCatalog: () => Promise<{ ok: boolean; items: MobileStoreCatalogItem[]; error?: string }>;
  installStoreApp: (
    slug: string,
  ) => Promise<{ ok: boolean; app?: MiniAppItem; appId?: string; alreadyInstalled?: boolean; error?: string }>;
  importSharedSkill: (payload: {
    skillShare: SkillSharePayload;
    messageId?: string;
    threadId?: string;
  }) => Promise<{ ok: boolean; skill?: SkillItem; updated?: boolean; error?: string }>;
  forwardMessage: (payload: {
    targetThreadId: string;
    messageId?: string;
    sourceThreadId?: string;
    artifactId?: string;
    text?: string;
    attachments?: ChatAttachment[];
  }) => Promise<{ ok: boolean; error?: string }>;
  forwardMessagesBatch: (payload: {
    messageIds: string[];
    mode: "separate" | "merged";
    targetThreadId: string;
    sourceThreadId?: string;
  }) => Promise<{ ok: boolean; count?: number; error?: string }>;
  fetchArtifactContent: (id: string) => Promise<ArtifactPreviewMeta | null>;
  approveTaskCard: (taskLineId: string) => Promise<{ ok: boolean; error?: string }>;
  cancelTaskCard: (taskLineId: string) => Promise<{ ok: boolean; error?: string }>;
  stopTaskCard: (taskLineId: string) => Promise<{ ok: boolean; error?: string }>;
  addTaskToCard: (
    taskLineId: string,
    payload: { title: string; assigneeBotId?: string; description?: string },
  ) => Promise<{ ok: boolean; error?: string }>;
  answerInterview: (
    interviewId: string,
    answers: Array<{ questionId: string; answer: string | string[]; customText?: string }>,
  ) => Promise<{ ok: boolean; session?: InterviewSession; error?: string }>;
  cancelInterview: (
    interviewId: string,
  ) => Promise<{ ok: boolean; session?: InterviewSession; error?: string }>;
  adoptBlindContender: (taskLineId: string, workerId: string) => Promise<boolean>;
  saveBlindReference: (taskLineId: string) => Promise<{ ok: boolean; error?: string }>;
  respondIncomingRemoteSession: (
    sessionId: string,
    action: "approve" | "deny" | "disconnect",
  ) => Promise<{ ok: boolean; error?: string }>;
  requestPeerRemoteControl: (friendId: string) => Promise<{ ok: boolean; status?: string; sessionId?: string; error?: string }>;
  fetchPeerRemoteControlStatus: (
    friendId: string,
    sessionId: string,
  ) => Promise<{ ok: boolean; status?: string; sessionId?: string; error?: string }>;
  fetchPeerRemoteControlScreen: (
    friendId: string,
    sessionId: string,
    width?: number,
  ) => Promise<{
    ok: boolean;
    base64?: string;
    mimeType?: string;
    width?: number;
    displayWidth?: number;
    displayHeight?: number;
    error?: string;
  }>;
  sendPeerRemoteControlAction: (
    friendId: string,
    payload: Record<string, unknown>,
  ) => Promise<{ ok: boolean; error?: string }>;
  endPeerRemoteControl: (friendId: string, sessionId: string) => Promise<boolean>;
  toggleRemoteControl: (enabled: boolean) => Promise<boolean>;
  updateFriendRemoteControlPolicy: (friendId: string, policy: FriendRemoteControlPolicy) => Promise<boolean>;
  updateRemoteDebugGrants: (
    payload:
      | { friendId: string; policy: RemoteDebugPolicy }
      | { friendId: string; allowed: boolean }
      | { allowedFriendIds: string[] },
  ) => Promise<{
    ok: boolean;
    allowedFriendIds: string[];
    remoteDebugPolicies?: Record<string, RemoteDebugPolicy>;
  }>;
  getFriendRemoteControlPermission: (friendId: string) => Promise<{
    ok: boolean;
    allowIncomingControl: boolean;
    policy: FriendRemoteControlPolicy;
  }>;
  setFriendRemoteControlPermission: (
    friendId: string,
    allowIncomingControl: boolean,
  ) => Promise<{
    ok: boolean;
    allowIncomingControl: boolean;
    policy: FriendRemoteControlPolicy;
  }>;
  updateEngineAccountBilling: (
    accountId: string,
    patch: {
      engine?: string;
      renewalDay?: number | null;
      monthlyCostUsd?: number | null;
      billingCycle?: "monthly" | "yearly" | "payg" | null;
      currency?: string | null;
    },
  ) => Promise<boolean>;
  fetchUsageHeatmap: (
    scope: "all" | "3pace",
    days?: number,
    provider?: string | null,
    botId?: string | null,
  ) => Promise<UsageHeatmapResponse | null>;
  revertReviewDiff: (diffId: string, decision?: "reverted" | "accepted") => Promise<boolean>;
  updateGroupMembers: (
    groupId: string,
    patch: {
      name?: string;
      projectId?: string | null;
      memberFriendIds?: string[];
      memberBotIds?: string[];
      defaultResponder?: DefaultResponderMode;
      recipientRouting?: GroupRecipientRouting;
      activeRhythmId?: string | null;
      workflowMode?: Group["workflowMode"];
      workflowTopMode?: WorkflowTopMode;
      approvalPolicy?: ApprovalReleasePolicy;
      specEnabled?: boolean;
      requirePlanApproval?: boolean;
      loopEnabled?: boolean;
      loopMaxRounds?: number | null;
      muted?: boolean;
      notifyMode?: "all" | "mentions" | "muted";
      discussionState?: DiscussionChannelState | null;
    },
  ) => Promise<boolean>;
  updateGroupProject: (groupId: string, projectId: string | null) => Promise<boolean>;
  createGroup: (payload: {
    name: string;
    projectId?: string;
    memberBotIds: string[];
    memberFriendIds?: string[];
  }) => Promise<{ ok: boolean; threadId?: string }>;
  deleteGroup: (groupId: string) => Promise<boolean>;
  createBot: (payload: {
    name: string;
    title?: string;
    engine: string;
    model?: string;
    avatarShape?: string;
    avatarColor?: string;
    exclusiveProjectId?: string | null;
  }) => Promise<boolean>;
  deleteBot: (botId: string) => Promise<boolean>;
  updateProject: (
    projectId: string,
    patch: {
      sharedMarkdown?: string;
      contentPolicy?: ProjectContentPolicy;
      customPermissions?: TeamCustomPermission[];
      guardrailRules?: BotGuardrailRule[];
      memberFriendIds?: string[];
      botIds?: string[];
    },
  ) => Promise<boolean>;
  createGuardrailFromMistake: (payload: {
    botId?: string;
    projectId?: string;
    scope?: "bot" | "project";
    kind?: "hard_block" | "soft_rule";
    mistakeText: string;
    sourceMessageId?: string;
    policy?: BotGuardrailRule["policy"];
  }) => Promise<{ ok: boolean; rule?: BotGuardrailRule; error?: string }>;
  updateBotGuardrail: (
    botId: string,
    ruleId: string,
    patch: Partial<Pick<BotGuardrailRule, "enabled" | "policy" | "name" | "description" | "kind" | "pattern">>,
  ) => Promise<{ ok: boolean; rule?: BotGuardrailRule; error?: string }>;
  deleteBotGuardrail: (botId: string, ruleId: string) => Promise<{ ok: boolean; error?: string }>;
  updateProjectGuardrail: (
    projectId: string,
    ruleId: string,
    patch: Partial<Pick<BotGuardrailRule, "enabled" | "policy" | "name" | "description" | "kind" | "pattern">>,
  ) => Promise<{ ok: boolean; rule?: BotGuardrailRule; error?: string }>;
  deleteProjectGuardrail: (projectId: string, ruleId: string) => Promise<{ ok: boolean; error?: string }>;
  updateBotPolicy: (botId: string, callPolicy: BotCallPolicy) => Promise<boolean>;
  updateBot: (
    botId: string,
    patch: {
      name?: string;
      title?: string;
      autoPatrolEnabled?: boolean;
      maxConcurrency?: number;
      avatarShape?: string;
      avatarColor?: string;
      avatarUrl?: string | null;
      avatarCrop?: Bot["avatarCrop"];
      model?: string;
      engine?: string;
      effortLevel?: Bot["effortLevel"];
      systemPrompt?: string;
    },
  ) => Promise<boolean>;
  updateBotAppearance: (
    botId: string,
    patch: {
      avatarShape: string;
      avatarColor: string;
      avatarUrl?: string | null;
      avatarCrop?: Bot["avatarCrop"];
    },
  ) => Promise<boolean>;
  updateBotModel: (
    botId: string,
    model: string,
    engine?: string,
    effortLevel?: Bot["effortLevel"],
  ) => Promise<boolean>;
  updateBotEffort: (botId: string, effortLevel: Bot["effortLevel"]) => Promise<boolean>;
  updateBotSystemPrompt: (botId: string, systemPrompt: string) => Promise<boolean>;
  fetchDocsSlim: () => Promise<DocItem[] | null>;
  fetchModelLabRuns: () => Promise<MobileModelLabRun[]>;
  fetchModelLabLeaderboard: () => Promise<MobileModelLabLeaderboardResponse | null>;
  fetchArenaSessions: () => Promise<ArenaV2Session[]>;
  fetchArenaSession: (sessionId: string) => Promise<ArenaV2Session | null>;
  createArenaSession: (payload: {
    prompt: string;
    mediaKind?: ArenaMediaKind | "auto";
    contestants: ArenaContestantSpec[];
    judges: ArenaJudgeSpec[];
  }) => Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }>;
  submitArenaHumanScores: (
    sessionId: string,
    scores: Array<{ contestantId: string; score: number; comment?: string }>,
  ) => Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }>;
  revealArenaSession: (
    sessionId: string,
  ) => Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }>;
  addFriend: (payload: { name: string; irohNodeId: string; note?: string }) => Promise<boolean>;
  deleteFriend: (friendId: string) => Promise<boolean>;
  pickBotForMessage: (threadId: string, messageId: string, botId: string) => Promise<boolean>;
  clearThread: (threadId: string) => Promise<boolean>;
  compactThread: (threadId: string) => Promise<boolean>;
  togglePinMessage: (threadId: string, messageId: string, pinned: boolean) => Promise<boolean>;
  toggleMessageReaction: (threadId: string, msgId: string, emoji: string) => Promise<boolean>;
  deleteMessage: (threadId: string, messageId: string) => Promise<boolean>;
  markInboxRead: (itemId: string) => Promise<boolean>;
  markInboxReadBatch: (payload: {
    ids?: string[];
    bucket?: "reminders" | "mailbox" | "all";
  }) => Promise<boolean>;
  deleteInboxItem: (itemId: string) => Promise<boolean>;
  clearReadInbox: () => Promise<{ ok: boolean; removedCount?: number }>;
  respondInboxItem: (itemId: string, action: "accept" | "ignore") => Promise<boolean>;
  submitInboxFeedback: (
    itemId: string,
    feedback: "always" | "less",
    ruleText?: string,
  ) => Promise<{ ok: boolean; config?: AssistantHeartbeatConfig }>;
  replyToInboxEmail: (
    itemId: string,
    instruction: string,
  ) => Promise<{ ok: boolean; threadId?: string; error?: string }>;
  sendInboxEmailReply: (
    itemId: string,
    payload: { body: string; subject?: string; to?: string },
  ) => Promise<{ ok: boolean; messageId?: string; error?: string }>;
  fetchInboxEmailThread: (
    itemId: string,
  ) => Promise<{ ok: boolean; messages: MobileInboxEmailThreadMessage[]; error?: string }>;
  fetchAssistantHeartbeat: () => Promise<AssistantHeartbeatConfig | null>;
  updateAssistantHeartbeat: (
    patch: Partial<AssistantHeartbeatConfig>,
  ) => Promise<AssistantHeartbeatConfig | null>;
  runAssistantHeartbeat: () => Promise<{
    ok: boolean;
    config?: AssistantHeartbeatConfig;
    createdCount?: number;
    summary?: string;
  }>;
  fetchI18nState: () => Promise<I18nStateSnapshot | null>;
  setLocale: (locale: string) => Promise<I18nStateSnapshot | null>;
  installLanguagePack: (locale: string) => Promise<I18nStateSnapshot | null>;
  deleteLanguagePack: (locale: string) => Promise<I18nStateSnapshot | null>;
  fetchEngines: () => Promise<EngineAccountStatus[]>;
  fetchAiEngines: () => Promise<EngineAccountStatus[]>;
  fetchPlans: () => Promise<MobilePlanItem[]>;
  createPlan: (payload: {
    title: string;
    note?: string;
    dueAt?: number | null;
    remindBeforeMin?: number | null;
    priority?: MobilePlanPriority;
    repeatRule?: MobilePlanRepeatRule;
    linkedBotId?: string | null;
  }) => Promise<MobilePlanItem | null>;
  patchPlan: (
    planId: string,
    patch: {
      title?: string;
      note?: string;
      status?: MobilePlanStatus;
      priority?: MobilePlanPriority;
      dueAt?: number | null;
      remindBeforeMin?: number | null;
      repeatRule?: MobilePlanRepeatRule;
      linkedBotId?: string | null;
    },
  ) => Promise<MobilePlanItem | null>;
  deletePlan: (planId: string) => Promise<boolean>;
  dispatchPlan: (
    planId: string,
    payload?: { botId?: string },
  ) => Promise<{ ok: boolean; threadId?: string; plan?: MobilePlanItem }>;
  fetchDoc: (docId: string) => Promise<DocItem | null>;
  createDoc: (payload: {
    title: string;
    kind: DocKind;
    parentId?: string | null;
    category?: string;
    projectId?: string | null;
    groupId?: string | null;
    content?: string;
  }) => Promise<{ ok: boolean; doc?: DocItem; error?: string }>;
  /**
   * Explicit content save with the fingerprint of the server text it was edited from. `ok` only on an explicit
   * server success (`updatedAt` = new server version); `code: "DIFF_STALE"` when the server moved on.
   */
  saveDocContent: (
    docId: string,
    content: string,
    baseFingerprint: string,
  ) => Promise<{ ok: true; updatedAt?: number } | { ok: false; code?: string; error?: string }>;
  updateDoc: (
    docId: string,
    patch: { content?: string; sheets?: SheetTab[]; title?: string; parentId?: string | null; category?: string },
  ) => Promise<boolean>;
  /** base-carrying sheet save (per-cell patch / full workbook + base fingerprint); the merged workbook on success */
  saveSheet: (docId: string, save: SheetSave) => Promise<SheetSaveResult>;
  addDocCategory: (
    name: string,
  ) => Promise<{ ok: boolean; categories?: string[]; error?: string }>;
  deleteDocCategory: (
    name: string,
  ) => Promise<{ ok: boolean; categories?: string[]; error?: string }>;
  savePdfToDocs: (payload: {
    title: string;
    projectId?: string | null;
    groupId?: string | null;
    pdfUrl?: string | null;
    pdfAttachmentId?: string | null;
    pdfFileName?: string | null;
    pdfSizeBytes?: number | null;
    dataBase64?: string;
    fileName?: string;
  }) => Promise<{ ok: boolean; doc?: DocItem; error?: string }>;
  exportDocPdf: (
    docId: string,
    payload?: { html?: string; landscape?: boolean; filename?: string },
  ) => Promise<{ ok: boolean; filename?: string; url?: string; engine?: string; error?: string }>;
  exportSheetXlsx: (
    docId: string,
    fallbackTitle?: string,
  ) => Promise<{ ok: boolean; filename?: string; url?: string; blob?: Blob; error?: string }>;
  shareDoc: (
    docId: string,
    payload: { visibility: "private" | "shared"; accessGrants: FileAccessGrant[] },
  ) => Promise<{ ok: boolean; doc?: DocItem; error?: string }>;
  shareMiniApp: (
    appId: string,
    payload: { visibility: "private" | "shared"; accessGrants: FileAccessGrant[] },
  ) => Promise<{ ok: boolean; miniApp?: MiniAppItem; error?: string }>;
  transferDocOwner: (
    docId: string,
    payload: { newOwnerFriendId: string },
  ) => Promise<{ ok: boolean; doc?: DocItem; error?: string }>;
  transferMiniAppOwner: (
    appId: string,
    payload: { newOwnerFriendId: string },
  ) => Promise<{ ok: boolean; miniApp?: MiniAppItem; error?: string }>;
  runRoutine: (routineId: string) => Promise<boolean>;
  toggleRoutine: (routineId: string, enabled: boolean) => Promise<boolean>;
  patchRoutine: (routineId: string, patch: { enabled?: boolean; scheduleLabel?: string; cronExpr?: string; name?: string }) => Promise<boolean>;
  deleteRoutine: (routineId: string) => Promise<boolean>;
  toggleScriptRoutine: (routineId: string, enabled: boolean) => Promise<boolean>;
  runScriptRoutine: (
    routineId: string,
  ) => Promise<{ ok: boolean; exitCode?: number; outputSnippet?: string; error?: string }>;
  markMiniAppSignedIn: (appId: string, sessionSignedIn: boolean) => Promise<boolean>;
  updateMiniApp: (appId: string, patch: Record<string, unknown>) => Promise<boolean>;
  launchMiniApp: (appId: string) => Promise<{ ok: boolean; error?: string }>;
  stopMiniApp: (appId: string) => Promise<{ ok: boolean; error?: string }>;
  fetchMountedTree: (folderId: string) => Promise<LocalFileNode[]>;
  fetchLocalFileContent: (filePath: string, folderId?: string) => Promise<string | null>;
  getCloudSyncConfig: () => Promise<{ ok: boolean; config?: MobileCloudSyncConfig; error?: string }>;
  saveCloudSyncConfig: (
    patch: Partial<CloudSyncConfig>,
  ) => Promise<{ ok: boolean; config?: MobileCloudSyncConfig; error?: string }>;
  testCloudSyncConnection: (payload?: {
    cloudUrl?: string;
    adminSecret?: string;
  }) => Promise<MobileCloudSyncTestResult>;
  triggerCloudSyncNow: () => Promise<MobileCloudSyncSyncNowResult>;
  listWorkflowNets: () => Promise<WorkflowNetDefinition[]>;
  createWorkflowNet: (
    payload: Partial<WorkflowNetDefinition>,
  ) => Promise<{ ok: boolean; net?: WorkflowNetDefinition; error?: string }>;
  updateWorkflowNet: (
    id: string,
    patch: Partial<WorkflowNetDefinition>,
  ) => Promise<{ ok: boolean; net?: WorkflowNetDefinition; error?: string }>;
  deleteWorkflowNet: (id: string) => Promise<{ ok: boolean; error?: string }>;
  generateWorkflowNet: (payload: {
    prompt: string;
    threadId?: string | null;
    projectId?: string | null;
  }) => Promise<{ ok: boolean; net?: WorkflowNetDefinition; error?: string }>;
  runWorkflowNet: (
    id: string,
    payload: { threadId: string; inputText?: string; requesterName?: string },
  ) => Promise<{ ok: boolean; run?: WorkflowNetRun; error?: string }>;
  listWorkflowNetRuns: (threadId?: string) => Promise<WorkflowNetRun[]>;
  resolveWorkflowNetGate: (
    runId: string,
    decision: "approve" | "reject",
    comment?: string,
  ) => Promise<{ ok: boolean; run?: WorkflowNetRun; error?: string }>;
  cancelWorkflowNetRun: (runId: string) => Promise<{ ok: boolean; run?: WorkflowNetRun; error?: string }>;
  browserStatus: (roomId?: string) => Promise<LiveBrowserStatusResponse>;
  browserLaunch: (url?: string, roomId?: string, profileId?: string) => Promise<LiveBrowserStatusResponse>;
  browserNavigate: (url: string, roomId?: string, tabId?: string) => Promise<LiveBrowserStatusResponse>;
  browserScreenshot: (roomId?: string, tabId?: string) => Promise<LiveBrowserScreenshotResponse>;
  browserAction: (payload: MobileBrowserActionPayload) => Promise<MobileBrowserActionResponse>;
  browserProfiles: () => Promise<{ ok: boolean; profiles: BrowserProfileInfo[] }>;
  browserCreateProfile: (
    name: string,
  ) => Promise<{ ok: boolean; profile?: BrowserProfileInfo; profiles?: BrowserProfileInfo[] }>;
  greenlightThread: (
    threadId: string,
    options?: { autoTrigger?: boolean; prompt?: string },
  ) => Promise<{ ok: boolean; discussionState?: DiscussionChannelState; prompt?: string }>;
  syncCredentialVault: () => Promise<MobileCredentialVaultSyncResult>;
  saveApiKeyWithMacSync: (
    provider: string,
    apiKey: string,
    baseUrl?: string,
    options?: { defaultModel?: string; label?: string },
  ) => Promise<{ ok: boolean; syncedToMac: boolean; error?: string }>;
  sendOfflineDirectChat: (input: OfflineDirectChatInput) => Promise<OfflineDirectChatResult>;
}

const PAIR_TOKEN_STORAGE_KEY = "3pace-pair-token";
const ALT_API_URLS_STORAGE_KEY = "3pace-mobile-alt-api-urls-v1";
const CREDENTIAL_VAULT_SYNC_MIN_INTERVAL_MS = 60_000;

let lastCredentialVaultAutoSyncAt = 0;
let lastCredentialVaultAutoSyncBase = "";
let credentialVaultAutoSyncInflight: Promise<MobileCredentialVaultSyncResult> | null = null;

export function scheduleCredentialVaultSyncFromMac(apiBase: string): void {
  if (typeof window === "undefined") return;
  if (isDemoModeActive() || !isOfflineBackupEnabled()) return;
  const cleanBase = normalizeBaseUrl(apiBase);
  const now = Date.now();
  if (
    credentialVaultAutoSyncInflight ||
    (cleanBase === lastCredentialVaultAutoSyncBase &&
      now - lastCredentialVaultAutoSyncAt < CREDENTIAL_VAULT_SYNC_MIN_INTERVAL_MS)
  ) {
    return;
  }
  lastCredentialVaultAutoSyncAt = now;
  lastCredentialVaultAutoSyncBase = cleanBase;
  credentialVaultAutoSyncInflight = hydrateOfflineVaultFromNativeStorage()
    .then(() => syncCredentialVaultFromMac(cleanBase, getAuthHeaders()))
    .catch(() => ({ ok: false, error: "auto sync failed" }))
    .finally(() => {
      credentialVaultAutoSyncInflight = null;
    });
}

export interface StoredAlternateApiUrls {
  lanUrl?: string;
  tailscaleUrl?: string;
  tunnelUrl?: string;
  customUrl?: string;
  activeUrl?: string;
}

function normalizeBaseUrl(raw?: string | null): string {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (!/^https?:\/\//i.test(trimmed)) return "";
  return trimmed;
}

export function getStoredAlternateApiUrls(): StoredAlternateApiUrls {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(ALT_API_URLS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredAlternateApiUrls;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function isEphemeralLoopbackProxyUrl(raw?: string | null): boolean {
  const norm = normalizeBaseUrl(raw);
  if (!norm) return false;
  try {
    const parsed = new URL(norm);
    return (
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
      Boolean(parsed.port) &&
      parsed.port !== "19300" &&
      parsed.port !== "19310"
    );
  } catch {
    return false;
  }
}

export function recordAlternateApiUrls(patch: {
  lanUrl?: string | null;
  tailscaleUrl?: string | null;
  tunnelUrl?: string | null;
  customUrl?: string | null;
  activeUrl?: string | null;
}): void {
  if (typeof window === "undefined") return;
  try {
    const prev = getStoredAlternateApiUrls();
    const next: StoredAlternateApiUrls = {
      lanUrl: prev.lanUrl && !isEphemeralLoopbackProxyUrl(prev.lanUrl) ? prev.lanUrl : undefined,
      tailscaleUrl: prev.tailscaleUrl && !isEphemeralLoopbackProxyUrl(prev.tailscaleUrl) ? prev.tailscaleUrl : undefined,
      tunnelUrl: prev.tunnelUrl && !isEphemeralLoopbackProxyUrl(prev.tunnelUrl) ? prev.tunnelUrl : undefined,
      customUrl: prev.customUrl && !isEphemeralLoopbackProxyUrl(prev.customUrl) ? prev.customUrl : undefined,
      activeUrl: prev.activeUrl && !isEphemeralLoopbackProxyUrl(prev.activeUrl) ? prev.activeUrl : undefined,
    };
    const lan = normalizeBaseUrl(patch.lanUrl);
    const ts = normalizeBaseUrl(patch.tailscaleUrl);
    const tun = normalizeBaseUrl(patch.tunnelUrl);
    const custom = normalizeBaseUrl(patch.customUrl);
    const active = normalizeBaseUrl(patch.activeUrl);
    if (lan && !isEphemeralLoopbackProxyUrl(lan)) next.lanUrl = lan;
    if (ts && !isEphemeralLoopbackProxyUrl(ts)) next.tailscaleUrl = ts;
    if (tun && !isEphemeralLoopbackProxyUrl(tun)) next.tunnelUrl = tun;
    if (custom && !isEphemeralLoopbackProxyUrl(custom)) next.customUrl = custom;
    if (active && !isEphemeralLoopbackProxyUrl(active)) next.activeUrl = active;
    window.localStorage.setItem(ALT_API_URLS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export function getCandidateApiBases(currentBase: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const normCurrent = normalizeBaseUrl(currentBase);
  const normNativeBase = normalizeBaseUrl(getNativeConfig()?.apiBase);
  const push = (raw?: string | null, allowEphemeralLoopback = false) => {
    const norm = normalizeBaseUrl(raw);
    if (!norm || seen.has(norm)) return;
    // Never probe stale ephemeral tsnet loopback ports (127.0.0.1:<old_port>) from localStorage
    if (!allowEphemeralLoopback && isEphemeralLoopbackProxyUrl(norm) && norm !== normCurrent && norm !== normNativeBase) {
      return;
    }
    seen.add(norm);
    out.push(norm);
  };

  push(normCurrent, true);
  push(normNativeBase, true);
  const stored = getStoredAlternateApiUrls();
  push(stored.activeUrl);
  push(stored.lanUrl);
  push(stored.tailscaleUrl);
  push(stored.tunnelUrl);
  push(stored.customUrl);
  if (
    typeof window !== "undefined" &&
    (window.location.protocol === "http:" || window.location.protocol === "https:")
  ) {
    push(window.location.origin);
  }
  return out;
}

export async function probeApiHealth(
  baseUrl: string,
  timeoutMs = 3000,
  externalSignal?: AbortSignal,
): Promise<boolean> {
  if (externalSignal?.aborted) return false;
  const norm = normalizeBaseUrl(baseUrl);
  const target = norm ? `${norm}/api/health` : "/api/health";
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const onExternalAbort = () => controller?.abort();
  if (externalSignal && controller) {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer =
    controller && typeof window !== "undefined"
      ? window.setTimeout(() => controller.abort(), timeoutMs)
      : null;
  try {
    const res = await fetch(target, {
      method: "GET",
      headers: getAuthHeaders(),
      cache: "no-store",
      signal: controller?.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    if (timer !== null) window.clearTimeout(timer);
    if (externalSignal && controller) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function probeAndFailoverApiBase(
  currentBase: string,
  timeoutMs = 2200,
  externalSignal?: AbortSignal,
): Promise<{ ok: boolean; baseUrl: string; switched: boolean }> {
  const normCurrent = normalizeBaseUrl(currentBase);
  const candidates = getCandidateApiBases(normCurrent);
  if (candidates.length === 0) {
    const relativeOk = await probeApiHealth("", timeoutMs, externalSignal);
    return { ok: relativeOk, baseUrl: normCurrent, switched: false };
  }

  // Race all candidate URLs in parallel (LAN / Tailnet / tunnel) so failover completes
  // in the latency of the fastest healthy route instead of waiting sequentially.
  try {
    const winner = await Promise.any(
      candidates.map(async (candidate) => {
        const ok = await probeApiHealth(candidate, timeoutMs, externalSignal);
        if (!ok) throw new Error("unreachable");
        return candidate;
      }),
    );
    const switched = Boolean(normCurrent && winner !== normCurrent) || (!normCurrent && Boolean(winner));
    if (switched) {
      recordAlternateApiUrls({ activeUrl: winner });
    }
    scheduleCredentialVaultSyncFromMac(winner);
    return { ok: true, baseUrl: winner, switched };
  } catch {
    return { ok: false, baseUrl: normCurrent || candidates[0]!, switched: false };
  }
}

export function getNativeConfig(): ThreePaceNativeConfig | null {
  if (typeof window === "undefined") return null;
  const raw = (window as unknown as { __THREEPACE_NATIVE_CONFIG__?: ThreePaceNativeConfig })
    .__THREEPACE_NATIVE_CONFIG__;
  if (!raw || typeof raw !== "object") return null;
  return raw;
}

export function getStoredPairToken(): string {
  if (typeof window === "undefined") return "";
  try {
    const nativeToken = getNativeConfig()?.pairToken?.trim();
    if (nativeToken) {
      return nativeToken;
    }
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get("token")?.trim();
    if (fromQuery) {
      window.localStorage.setItem(PAIR_TOKEN_STORAGE_KEY, fromQuery);
      return fromQuery;
    }
    return window.localStorage.getItem(PAIR_TOKEN_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function getAuthHeaders(): Record<string, string> {
  const token = getStoredPairToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function appendAuthTokenToUrl(rawUrl: string): string {
  const token = getStoredPairToken();
  if (!token) return rawUrl;
  if (/[?&]token=/.test(rawUrl)) return rawUrl;
  const sep = rawUrl.includes("?") ? "&" : "?";
  return `${rawUrl}${sep}token=${encodeURIComponent(token)}`;
}

/**
 * Resolve any server-relative media/avatar URL (e.g. `/api/attachments/avatar-xxxx.jpg` or
 * `/api/files/...`) into an absolute URL with the active pair auth token appended so images load
 * reliably inside iOS standalone `WKWebView` (`file://`) over Tailscale/LAN.
 */
export function resolveAuthedMediaUrl(
  rawUrl: string | null | undefined,
  baseUrl?: string,
): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return trimmed;
  }
  const cleanBase = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (trimmed.startsWith("/")) {
    const resolved = cleanBase ? `${cleanBase}${trimmed}` : trimmed;
    return appendAuthTokenToUrl(resolved);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      // the pair token only goes to the paired server itself (same scheme + host + port), never to a third party
      const pairedOrigin = (() => {
        try {
          return new URL(cleanBase || window.location.origin).origin;
        } catch {
          return null;
        }
      })();
      if (
        pairedOrigin !== null &&
        parsed.origin === pairedOrigin &&
        (parsed.pathname.startsWith("/api/attachments/") || parsed.pathname.startsWith("/api/files/"))
      ) {
        return appendAuthTokenToUrl(trimmed);
      }
    } catch {
      // Fall through to returning trimmed URL as-is
    }
    return trimmed;
  }
  return trimmed;
}

export function normalizeMessageMediaUrls(msg: Message, baseUrl?: string): Message {
  const resolvedSenderAvatar = resolveAuthedMediaUrl(msg.senderAvatarUrl, baseUrl);
  if (resolvedSenderAvatar === (msg.senderAvatarUrl ?? null)) {
    return msg;
  }
  return {
    ...msg,
    senderAvatarUrl: resolvedSenderAvatar,
  };
}

export function normalizeThreadReadReceiptMediaUrls(
  receipt: ThreadReadReceipt,
  baseUrl?: string,
): ThreadReadReceipt {
  const recExt = receipt as ThreadReadReceipt & { avatarUrl?: string | null };
  const resolvedAvatar = resolveAuthedMediaUrl(recExt.avatar, baseUrl);
  const hasAvatarUrl = "avatarUrl" in recExt;
  const resolvedAvatarUrl = hasAvatarUrl
    ? resolveAuthedMediaUrl(recExt.avatarUrl, baseUrl)
    : undefined;
  const avatarChanged = resolvedAvatar !== (recExt.avatar ?? null);
  const avatarUrlChanged = hasAvatarUrl && resolvedAvatarUrl !== (recExt.avatarUrl ?? null);
  if (!avatarChanged && !avatarUrlChanged) {
    return receipt;
  }
  const next: ThreadReadReceipt & { avatarUrl?: string | null } = {
    ...recExt,
    avatar: resolvedAvatar,
  };
  if (hasAvatarUrl) {
    next.avatarUrl = resolvedAvatarUrl ?? null;
  }
  return next;
}

export function normalizeSnapshotMediaUrls(
  snap: AppBootstrapSnapshot,
  baseUrl?: string,
): AppBootstrapSnapshot {
  const cleanBase = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (cleanBase && snap?.me?.id) {
    scheduleCredentialVaultSyncFromMac(cleanBase);
  }

  const resolvedMeAvatar = resolveAuthedMediaUrl(snap.me?.avatarUrl, cleanBase);
  const nextMe =
    snap.me && resolvedMeAvatar !== (snap.me.avatarUrl ?? null)
      ? { ...snap.me, avatarUrl: resolvedMeAvatar }
      : snap.me;

  let friendsChanged = false;
  const nextFriends = Array.isArray(snap.friends)
    ? snap.friends.map((f) => {
        const resolved = resolveAuthedMediaUrl(f.avatarUrl, cleanBase);
        if (resolved === (f.avatarUrl ?? null)) return f;
        friendsChanged = true;
        return { ...f, avatarUrl: resolved };
      })
    : snap.friends;

  let botsChanged = false;
  const nextBots = Array.isArray(snap.bots)
    ? snap.bots.map((b) => {
        const resolved = resolveAuthedMediaUrl(b.avatarUrl, cleanBase);
        if (resolved === (b.avatarUrl ?? null)) return b;
        botsChanged = true;
        return { ...b, avatarUrl: resolved };
      })
    : snap.bots;

  let threadsChanged = false;
  const nextThreads = Array.isArray(snap.threads)
    ? snap.threads.map((t) => {
        if (!t.readReceipts) return t;
        let receiptsChanged = false;
        const nextReceipts: Record<string, ThreadReadReceipt> = {};
        for (const [key, rec] of Object.entries(t.readReceipts)) {
          const normRec = normalizeThreadReadReceiptMediaUrls(rec, cleanBase);
          if (normRec !== rec) receiptsChanged = true;
          nextReceipts[key] = normRec;
        }
        if (!receiptsChanged) return t;
        threadsChanged = true;
        return { ...t, readReceipts: nextReceipts };
      })
    : snap.threads;

  let inboxChanged = false;
  const nextInbox = Array.isArray(snap.inbox)
    ? snap.inbox.map((item) => {
        const resolved = resolveAuthedMediaUrl(item.fromAvatarUrl, cleanBase);
        if (resolved === (item.fromAvatarUrl ?? null)) return item;
        inboxChanged = true;
        return { ...item, fromAvatarUrl: resolved };
      })
    : snap.inbox;

  let messagesChanged = false;
  const nextMessagesByThread: Record<string, Message[]> = {};
  if (snap.messagesByThread && typeof snap.messagesByThread === "object") {
    for (const [tid, list] of Object.entries(snap.messagesByThread)) {
      if (!Array.isArray(list)) {
        nextMessagesByThread[tid] = list;
        continue;
      }
      let listChanged = false;
      const nextList = list.map((m) => {
        const normMsg = normalizeMessageMediaUrls(m, cleanBase);
        if (normMsg !== m) listChanged = true;
        return normMsg;
      });
      if (listChanged) messagesChanged = true;
      nextMessagesByThread[tid] = listChanged ? nextList : list;
    }
  }

  let docsChanged = false;
  const nextDocs = Array.isArray(snap.docs)
    ? snap.docs.map((doc) => {
        if (!doc.pdfUrl) return doc;
        const resolved = resolveAuthedMediaUrl(doc.pdfUrl, cleanBase);
        if (resolved === (doc.pdfUrl ?? null)) return doc;
        docsChanged = true;
        return { ...doc, pdfUrl: resolved };
      })
    : snap.docs;

  if (
    nextMe === snap.me &&
    !friendsChanged &&
    !botsChanged &&
    !threadsChanged &&
    !inboxChanged &&
    !messagesChanged &&
    !docsChanged
  ) {
    return snap;
  }

  return {
    ...snap,
    me: nextMe,
    friends: friendsChanged ? nextFriends : snap.friends,
    bots: botsChanged ? nextBots : snap.bots,
    threads: threadsChanged ? nextThreads : snap.threads,
    ...(snap.inbox !== undefined ? { inbox: inboxChanged ? nextInbox : snap.inbox } : {}),
    messagesByThread: messagesChanged ? nextMessagesByThread : snap.messagesByThread,
    docs: docsChanged ? nextDocs : snap.docs,
  };
}

function isDemoModeActive(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("demo") === "1";
}

function buildDemoRequestResponse<T>(url: string): { ok: boolean; data: T | null } {
  const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0] ?? "";
  if (path === "/api/usage/heatmap") {
    const today = new Date();
    const series: Array<{
      date: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      effectiveTokens: number;
      totalTokens: number;
      turns: number;
    }> = [];
    const activeOffsets = new Set([0, 1, 2, 4, 5, 7, 9, 12, 15, 19, 23, 28, 34, 41]);
    let totalEffective = 0;
    let totalCache = 0;
    let totalTurns = 0;
    for (let i = 139; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400_000);
      const date = d.toISOString().slice(0, 10);
      if (activeOffsets.has(i)) {
        const eff = 8_000 + ((i * 3_137) % 19_000);
        const cache = Math.round(eff * 0.25);
        const turns = 3 + (i % 7);
        totalEffective += eff;
        totalCache += cache;
        totalTurns += turns;
        series.push({
          date,
          inputTokens: Math.round(eff * 0.65),
          outputTokens: Math.round(eff * 0.35),
          cacheReadTokens: cache,
          effectiveTokens: eff,
          totalTokens: eff + cache,
          turns,
        });
      } else {
        series.push({
          date,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          effectiveTokens: 0,
          totalTokens: 0,
          turns: 0,
        });
      }
    }
    return {
      ok: true,
      data: {
        scope: "3pace",
        days: 140,
        series,
        summary: {
          activeDays: activeOffsets.size,
          effectiveTokens: totalEffective,
          cacheReadTokens: totalCache,
          totalTokens: totalEffective + totalCache,
          turns: totalTurns,
          last7dEffectiveTokens: Math.round(totalEffective * 0.45),
          last30dEffectiveTokens: Math.round(totalEffective * 0.85),
          cacheHitRate: 0.2,
          modelShares: [
            { model: "claude-sonnet-4-5", pct: 58, tokens: Math.round(totalEffective * 0.58), turns: Math.round(totalTurns * 0.58) },
            { model: "gpt-5.4", pct: 42, tokens: Math.round(totalEffective * 0.42), turns: Math.round(totalTurns * 0.42) },
          ],
        },
        byProvider: [],
      } as unknown as T,
    };
  }
  if (path === "/api/engines/status") {
    return {
      ok: true,
      data: {
        engines: [
          {
            engine: "claude",
            label: "Claude Code",
            installed: true,
            loggedIn: true,
            accountEmail: "演示空间 · 本地模拟",
            plan: "Demo",
            models: ["claude-sonnet-4-5"],
          },
          {
            engine: "codex",
            label: "Codex",
            installed: true,
            loggedIn: true,
            accountEmail: "演示空间 · 本地模拟",
            plan: "Demo",
            models: ["gpt-5.4"],
          },
        ],
      } as unknown as T,
    };
  }
  if (path === "/api/me/friend-card") {
    return {
      ok: true,
      data: {
        nodeId: "iroh-demo-local-workspace-node",
        shareCard: "iroh-demo-local-workspace-node",
        friendQrUri: "threepace://friend?node=iroh-demo-local-workspace-node",
        friendQrSvg: "",
      } as unknown as T,
    };
  }
  if (path === "/api/connect/mobile") {
    return { ok: true, data: { ok: true, demo: true } as unknown as T };
  }
  if (path === "/api/plans") {
    return { ok: true, data: { plans: [] } as unknown as T };
  }
  if (path === "/api/plugins") {
    return { ok: true, data: { plugins: [] } as unknown as T };
  }
  return { ok: false, data: null };
}

export type SheetSaveResult =
  | { ok: true; sheets: SheetTab[] | null }
  | { ok: false; conflict: boolean; reason: string; conflicts?: string[]; sheets?: SheetTab[] };

async function requestJson<T = unknown>(
  url: string,
  init?: RequestInit,
  timeoutMs = 15_000,
): Promise<{ ok: boolean; data: T | null }> {
  if (isDemoModeActive()) {
    return buildDemoRequestResponse<T>(url);
  }
  const ownController =
    !init?.signal && typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId = ownController ? setTimeout(() => ownController.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      cache: "no-store",
      ...init,
      ...(ownController ? { signal: ownController.signal } : {}),
      headers: {
        "Content-Type": "application/json",
        ...getAuthHeaders(),
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) return { ok: false, data: null };
    const text = await res.text();
    if (!text) return { ok: true, data: null };
    return { ok: true, data: JSON.parse(text) as T };
  } catch {
    return { ok: false, data: null };
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}

export function createMobileApi(
  apiBase = "http://127.0.0.1:19300",
  onRefresh?: () => Promise<void>,
  getMountedFolders?: () => MountedFolder[],
): MobileApiClient {
  const base = apiBase.replace(/\/+$/, "");

  const refresh = async () => {
    if (onRefresh) {
      try {
        await onRefresh();
      } catch {
        // Ignore transient refresh errors
      }
    }
  };

  return {
    baseUrl: base,

    buildAuthedUrl(path) {
      const normalized = path.startsWith("/") ? path : `/${path}`;
      return appendAuthTokenToUrl(`${base}${normalized}`);
    },

    async fetchThreadMessages(threadId, limit = 50) {
      const res = await requestJson<{ ok?: boolean; messages?: Message[] }>(
        `${base}/api/threads/${encodeURIComponent(threadId)}/messages?limit=${encodeURIComponent(String(limit))}`,
      );
      return res.ok && Array.isArray(res.data?.messages)
        ? res.data.messages.map((m) => normalizeMessageMediaUrls(m, base))
        : [];
    },

    async sendMessage(threadId, text, contextCapsule, attachments, options) {
      if (
        typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).get("demo") === "1"
      ) {
        window.dispatchEvent(
          new CustomEvent("3pace:demo-send-message", {
            detail: { threadId, text, clientMsgId: options?.clientMsgId },
          }),
        );
        return true;
      }
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          text,
          contextCapsule: contextCapsule ?? null,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          ...(options?.replyToId ? { replyToId: options.replyToId } : {}),
          ...(options?.workMode ? { workMode: options.workMode } : {}),
          ...(options?.workflowTopMode ? { workflowTopMode: options.workflowTopMode } : {}),
          ...(options?.dispatchStrategy ? { dispatchStrategy: options.dispatchStrategy } : {}),
          ...(options?.recipientRouting ? { recipientRouting: options.recipientRouting } : {}),
          ...(options?.permissionMode ? { permissionMode: options.permissionMode } : {}),
          ...(options && "discussion" in options ? { discussion: options.discussion } : {}),
          ...(options && "rhythmId" in options ? { rhythmId: options.rhythmId } : {}),
          ...(options?.dispatchEffort ? { dispatchEffort: options.dispatchEffort } : {}),
          ...(options?.designFirst ? { designFirst: options.designFirst } : {}),
          ...(typeof options?.loopEnabled === "boolean" ? { loopEnabled: options.loopEnabled } : {}),
          ...(options && "loopMaxRounds" in options ? { loopMaxRounds: options.loopMaxRounds } : {}),
          ...(options?.clientMsgId ? { clientMsgId: options.clientMsgId } : {}),
        }),
      });
      await refresh();
      return res.ok;
    },

    async stopThread(threadId, botId) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}/stop`, {
        method: "POST",
        body: JSON.stringify(botId ? { botId } : {}),
      });
      await refresh();
      return res.ok;
    },

    async continueBotMessage(threadId, messageId, botId) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}/continue`, {
        method: "POST",
        body: JSON.stringify({ messageId, ...(botId ? { botId } : {}) }),
      });
      await refresh();
      return res.ok;
    },

    async fetchBotRemoteDebug(botId) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), 15_000) : null;
      try {
        const res = await fetch(`${base}/api/bots/${encodeURIComponent(botId)}/remote-debug`, {
          method: "GET",
          cache: "no-store",
          ...(controller ? { signal: controller.signal } : {}),
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          runtime?: RemoteBotRuntimeSnapshot;
          error?: string;
          code?: string;
        } | null;
        if (res.ok && data?.ok !== false && data?.runtime) {
          return { ok: true, runtime: data.runtime };
        }
        const inferredCode =
          data?.code ??
          (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : res.status === 503 ? "PEER_OFFLINE" : undefined);
        return {
          ok: false,
          error:
            data?.error ??
            (res.status === 403
              ? "对方尚未为你开启远程调试权限"
              : `获取远程终端失败 (HTTP ${res.status})`),
          code: inferredCode,
        };
      } catch {
        return { ok: false, error: "无法连接本机服务", code: "NETWORK_ERROR" };
      } finally {
        if (timeoutId !== null) clearTimeout(timeoutId);
      }
    },

    async stopBotRemoteTurn(botId) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), 15_000) : null;
      try {
        const res = await fetch(`${base}/api/bots/${encodeURIComponent(botId)}/remote-stop`, {
          method: "POST",
          cache: "no-store",
          ...(controller ? { signal: controller.signal } : {}),
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: "{}",
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          stopped?: boolean;
          pendingApproval?: boolean;
          message?: string;
          error?: string;
          code?: string;
        } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return {
            ok: true,
            stopped: data?.stopped ?? !data?.pendingApproval,
            ...(data?.pendingApproval ? { pendingApproval: true } : {}),
            ...(data?.message ? { message: data.message } : {}),
          };
        }
        return {
          ok: false,
          stopped: false,
          ...(data?.pendingApproval ? { pendingApproval: true } : {}),
          error:
            data?.error ??
            (res.status === 403
              ? "对方尚未为你开启远程调试权限"
              : `远程停止任务失败 (HTTP ${res.status})`),
          code: data?.code ?? (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : undefined),
        };
      } catch {
        return { ok: false, stopped: false, error: "无法连接本机服务", code: "NETWORK_ERROR" };
      } finally {
        if (timeoutId !== null) clearTimeout(timeoutId);
      }
    },

    async execRemoteDebugCommand(botId, command) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), 30_000) : null;
      try {
        const res = await fetch(`${base}/api/bots/${encodeURIComponent(botId)}/remote-exec`, {
          method: "POST",
          cache: "no-store",
          ...(controller ? { signal: controller.signal } : {}),
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify({ command }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          stdout?: string;
          stderr?: string;
          output?: string;
          exitCode?: number | null;
          pendingApproval?: boolean;
          approvalId?: string;
          message?: string;
          error?: string;
          code?: string;
        } | null;
        if (data?.pendingApproval) {
          return {
            ok: false,
            pendingApproval: true,
            ...(data.approvalId ? { approvalId: data.approvalId } : {}),
            ...(data.message ? { message: data.message } : {}),
            ...(data.error ? { error: data.error } : {}),
            code: data.code ?? "PENDING_APPROVAL",
          };
        }
        if (res.ok && data?.ok !== false) {
          return {
            ok: true,
            stdout: data?.stdout,
            stderr: data?.stderr,
            output: data?.output,
            exitCode: data?.exitCode ?? null,
            ...(data?.message ? { message: data.message } : {}),
          };
        }
        return {
          ok: false,
          ...(data?.message ? { message: data.message } : {}),
          error:
            data?.error ??
            (res.status === 403
              ? "当前权限级别不允许远程执行命令"
              : res.status === 503
                ? "对方设备当前离线"
                : `远程执行失败 (HTTP ${res.status})`),
          code:
            data?.code ??
            (res.status === 403
              ? "REMOTE_DEBUG_NOT_ALLOWED"
              : res.status === 503
                ? "PEER_OFFLINE"
                : undefined),
        };
      } catch {
        return { ok: false, error: "无法连接本机服务", code: "NETWORK_ERROR" };
      } finally {
        if (timeoutId !== null) clearTimeout(timeoutId);
      }
    },

    async resetRemoteBotSession(botId) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), 15_000) : null;
      try {
        const res = await fetch(`${base}/api/bots/${encodeURIComponent(botId)}/remote-reset`, {
          method: "POST",
          cache: "no-store",
          ...(controller ? { signal: controller.signal } : {}),
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: "{}",
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          reset?: boolean;
          pendingApproval?: boolean;
          approvalId?: string;
          message?: string;
          error?: string;
          code?: string;
        } | null;
        if (data?.pendingApproval) {
          return {
            ok: false,
            reset: false,
            pendingApproval: true,
            ...(data.approvalId ? { approvalId: data.approvalId } : {}),
            ...(data.message ? { message: data.message } : {}),
            ...(data.error ? { error: data.error } : {}),
            code: data.code ?? "PENDING_APPROVAL",
          };
        }
        if (res.ok && data?.ok !== false) {
          await refresh();
          return {
            ok: true,
            reset: data?.reset ?? true,
            ...(data?.message ? { message: data.message } : {}),
          };
        }
        return {
          ok: false,
          reset: false,
          error:
            data?.error ??
            (res.status === 403
              ? "当前权限级别不允许远程重置会话"
              : `远程重置会话失败 (HTTP ${res.status})`),
          code: data?.code ?? (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : undefined),
        };
      } catch {
        return { ok: false, reset: false, error: "无法连接本机服务", code: "NETWORK_ERROR" };
      } finally {
        if (timeoutId !== null) clearTimeout(timeoutId);
      }
    },

    async fetchRemoteDebugLogs(botId) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), 15_000) : null;
      try {
        const res = await fetch(`${base}/api/bots/${encodeURIComponent(botId)}/remote-logs`, {
          method: "GET",
          cache: "no-store",
          ...(controller ? { signal: controller.signal } : {}),
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          lines?: string[];
          logs?: string[];
          runtime?: RemoteBotRuntimeSnapshot;
          pendingApproval?: boolean;
          error?: string;
          code?: string;
        } | null;
        if (data?.pendingApproval) {
          return {
            ok: false,
            lines: [],
            logs: [],
            pendingApproval: true,
            ...(data.error ? { error: data.error } : {}),
            code: data.code ?? "PENDING_APPROVAL",
          };
        }
        if (res.ok && data?.ok !== false) {
          const lines = Array.isArray(data?.lines)
            ? data.lines
            : Array.isArray(data?.logs)
              ? data.logs
              : Array.isArray(data?.runtime?.recentTerminalLines)
                ? data.runtime.recentTerminalLines
                : [];
          return {
            ok: true,
            lines,
            logs: lines,
            ...(data?.runtime ? { runtime: data.runtime } : {}),
          };
        }
        return {
          ok: false,
          error:
            data?.error ??
            (res.status === 403
              ? "对方尚未为你开启远程调试权限"
              : `获取远程日志失败 (HTTP ${res.status})`),
          code:
            data?.code ??
            (res.status === 403
              ? "REMOTE_DEBUG_NOT_ALLOWED"
              : res.status === 503
                ? "PEER_OFFLINE"
                : undefined),
        };
      } catch {
        return { ok: false, error: "无法连接本机服务", code: "NETWORK_ERROR" };
      } finally {
        if (timeoutId !== null) clearTimeout(timeoutId);
      }
    },

    async fireWakeup(wakeupId, triggerSummary) {
      const res = await requestJson(`${base}/api/wakeups/${encodeURIComponent(wakeupId)}/fire`, {
        method: "POST",
        body: JSON.stringify(triggerSummary ? { triggerSummary } : {}),
      });
      await refresh();
      return res.ok;
    },

    async cancelWakeup(wakeupId) {
      const res = await requestJson(`${base}/api/wakeups/${encodeURIComponent(wakeupId)}`, {
        method: "DELETE",
      });
      await refresh();
      return res.ok;
    },

    async controlThreadLoop(threadId, action) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}/loop/control`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      await refresh();
      return res.ok;
    },

    async uploadAttachment(file) {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      }).catch(() => "");
      if (!dataBase64) return null;
      const res = await requestJson<{ ok?: boolean; attachment?: ChatAttachment }>(`${base}/api/attachments`, {
        method: "POST",
        body: JSON.stringify({
          name: file.name,
          mimeType: file.type || "application/octet-stream",
          dataBase64,
        }),
      });
      return res.ok && res.data?.attachment ? res.data.attachment : null;
    },

    async lookupP2pProfile(irohNodeId) {
      const res = await requestJson<{
        ok?: boolean;
        profile?: { name?: string; avatarUrl?: string | null };
        name?: string;
        avatarUrl?: string | null;
        online?: boolean;
      }>(`${base}/api/p2p/profile/lookup`, {
        method: "POST",
        body: JSON.stringify({ irohNodeId }),
      });
      if (!res.ok || !res.data) return null;
      const p = res.data.profile ?? res.data;
      return {
        name: p.name,
        avatarUrl: resolveAuthedMediaUrl(p.avatarUrl, base),
        online: res.data.online,
      };
    },

    async updateMe(patch) {
      const res = await requestJson(`${base}/api/me`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async fetchMyFriendCard() {
      const res = await requestJson<{
        ok?: boolean;
        shareCard?: string;
        nodeId?: string;
        friendQrUri?: string;
        friendQrSvg?: string;
      }>(`${base}/api/p2p/my-card`);
      return res.ok && res.data ? res.data : null;
    },

    async updateThreadFlags(threadId, patch) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async markThreadRead(threadId, lastReadMessageId) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}/read`, {
        method: "POST",
        body: JSON.stringify(lastReadMessageId ? { lastReadMessageId } : {}),
      });
      return res.ok;
    },

    async resolveActionCard(cardId, resolution) {
      const res = await requestJson(
        `${base}/api/action-cards/${encodeURIComponent(cardId)}/resolve`,
        {
          method: "POST",
          body: JSON.stringify({ resolution, decision: resolution, status: resolution }),
        },
      );
      await refresh();
      return res.ok;
    },

    async resolveEmailCard(cardId, payload) {
      const res = await requestJson<{ ok?: boolean; error?: string }>(
        `${base}/api/cards/${encodeURIComponent(cardId)}/resolve-email`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      await refresh();
      if (res.ok && res.data?.ok !== false) {
        return { ok: true };
      }
      return { ok: false, error: res.data?.error ?? "操作失败" };
    },

    async submitLoginCard(cardId, payload) {
      const res = await requestJson<{ ok?: boolean; otp?: string; message?: string; error?: string }>(
        `${base}/api/cards/${encodeURIComponent(cardId)}/submit-login`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      if (payload.action !== "fetch_email_otp") {
        await refresh();
      }
      if (res.ok && res.data?.ok !== false) {
        return { ok: true, otp: res.data?.otp, message: res.data?.message };
      }
      return { ok: false, error: res.data?.error ?? "提交失败" };
    },

    async installSkill(skillId) {
      const res = await requestJson(`${base}/api/skills/${encodeURIComponent(skillId)}/install`, {
        method: "POST",
        body: JSON.stringify({ installed: true }),
      });
      await refresh();
      return res.ok;
    },

    async importSharedSkill(payload) {
      const res = await requestJson<{ ok?: boolean; skill?: SkillItem; updated?: boolean; error?: string }>(
        `${base}/api/skills/import-shared`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      if (res.ok && res.data?.ok !== false) {
        await refresh();
        return { ok: true, skill: res.data?.skill, updated: res.data?.updated };
      }
      return { ok: false, error: res.data?.error ?? "安装失败" };
    },

    async forwardMessage(payload) {
      try {
        const res = await fetch(`${base}/api/messages/forward`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true };
        }
        return { ok: false, error: data?.error ?? "转发失败" };
      } catch {
        return { ok: false, error: "网络异常，转发失败" };
      }
    },

    async forwardMessagesBatch(payload) {
      try {
        const res = await fetch(`${base}/api/messages/forward`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          count?: number;
          error?: string;
        } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true, count: data?.count };
        }
        return { ok: false, error: data?.error ?? "批量转发失败" };
      } catch {
        return { ok: false, error: "网络异常，批量转发失败" };
      }
    },

    async fetchArtifactContent(id) {
      const res = await requestJson<ArtifactPreviewMeta>(
        `${base}/api/artifacts/${encodeURIComponent(id)}/content`,
      );
      return res.ok && res.data ? res.data : null;
    },

    async approveTaskCard(taskLineId) {
      try {
        const res = await fetch(`${base}/api/task-cards/${encodeURIComponent(taskLineId)}/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({}),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true };
        }
        return { ok: false, error: data?.error ?? `确认启动失败（HTTP ${res.status}）` };
      } catch {
        return { ok: false, error: "网络异常，确认启动失败" };
      }
    },

    async cancelTaskCard(taskLineId) {
      try {
        const res = await fetch(`${base}/api/task-cards/${encodeURIComponent(taskLineId)}/cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({}),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true };
        }
        return { ok: false, error: data?.error ?? `取消任务失败（HTTP ${res.status}）` };
      } catch {
        return { ok: false, error: "网络异常，取消任务失败" };
      }
    },

    async stopTaskCard(taskLineId) {
      try {
        const res = await fetch(`${base}/api/task-cards/${encodeURIComponent(taskLineId)}/stop`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({}),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true };
        }
        return { ok: false, error: data?.error ?? `停止任务失败（HTTP ${res.status}）` };
      } catch {
        return { ok: false, error: "网络异常，停止任务失败" };
      }
    },

    async addTaskToCard(taskLineId, payload) {
      try {
        const res = await fetch(`${base}/api/task-cards/${encodeURIComponent(taskLineId)}/add-task`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true };
        }
        return { ok: false, error: data?.error ?? `追加任务失败（HTTP ${res.status}）` };
      } catch {
        return { ok: false, error: "网络异常，追加任务失败" };
      }
    },

    async answerInterview(interviewId, answers) {
      try {
        const res = await fetch(`${base}/api/interview/${encodeURIComponent(interviewId)}/answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({ answers }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          session?: InterviewSession;
          error?: string;
        } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true, session: data?.session };
        }
        return { ok: false, error: data?.error ?? `提交回答失败（HTTP ${res.status}）` };
      } catch {
        return { ok: false, error: "网络异常，提交回答失败" };
      }
    },

    async cancelInterview(interviewId) {
      try {
        const res = await fetch(`${base}/api/interview/${encodeURIComponent(interviewId)}/cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({}),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          session?: InterviewSession;
          error?: string;
        } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true, session: data?.session };
        }
        return { ok: false, error: data?.error ?? `取消访谈失败（HTTP ${res.status}）` };
      } catch {
        return { ok: false, error: "网络异常，取消访谈失败" };
      }
    },

    async adoptBlindContender(taskLineId, workerId) {
      const res = await requestJson(`${base}/api/task-cards/${encodeURIComponent(taskLineId)}/adopt-blind`, {
        method: "POST",
        body: JSON.stringify({ workerId }),
      });
      await refresh();
      return res.ok;
    },

    async saveBlindReference(taskLineId) {
      const res = await requestJson<{ ok?: boolean; error?: string }>(
        `${base}/api/task-cards/${encodeURIComponent(taskLineId)}/save-blind-reference`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      await refresh();
      if (res.ok && res.data?.ok !== false) {
        return { ok: true };
      }
      return { ok: false, error: res.data?.error ?? "保存失败" };
    },

    async respondIncomingRemoteSession(sessionId, action) {
      try {
        const res = await fetch(`${base}/api/remote-control/incoming/${encodeURIComponent(sessionId)}/respond`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({ action }),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true };
        }
        return { ok: false, error: data?.error ?? `处理远程控制请求失败（HTTP ${res.status}）` };
      } catch {
        return { ok: false, error: "网络异常，处理远程控制请求失败" };
      }
    },

    async requestPeerRemoteControl(friendId) {
      try {
        const res = await fetch(`${base}/api/remote-control/peers/${encodeURIComponent(friendId)}/request`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({}),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          status?: string;
          sessionId?: string;
          error?: string;
        } | null;
        return {
          ok: Boolean(res.ok && data?.ok !== false),
          status: data?.status,
          sessionId: data?.sessionId,
          error: data?.error,
        };
      } catch {
        return { ok: false, error: "无法连接好友节点" };
      }
    },

    async fetchPeerRemoteControlStatus(friendId, sessionId) {
      try {
        const qs = new URLSearchParams({ sessionId });
        const res = await fetch(
          `${base}/api/remote-control/peers/${encodeURIComponent(friendId)}/status?${qs.toString()}`,
          { headers: getAuthHeaders() },
        );
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          status?: string;
          sessionId?: string;
          error?: string;
        } | null;
        return {
          ok: Boolean(res.ok && data?.ok !== false),
          status: data?.status,
          sessionId: data?.sessionId,
          error: data?.error,
        };
      } catch {
        return { ok: false, error: "状态查询失败" };
      }
    },

    async fetchPeerRemoteControlScreen(friendId, sessionId, width = 960) {
      try {
        const qs = new URLSearchParams({ sessionId, width: String(width) });
        const res = await fetch(
          `${base}/api/remote-control/peers/${encodeURIComponent(friendId)}/screen?${qs.toString()}`,
          { headers: getAuthHeaders() },
        );
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          base64?: string;
          mimeType?: string;
          width?: number;
          displayWidth?: number;
          displayHeight?: number;
          error?: string;
        } | null;
        if (!res.ok || !data || data.ok === false) {
          return { ok: false, error: data?.error ?? "画面获取失败" };
        }
        return { ...data, ok: true };
      } catch {
        return { ok: false, error: "画面连接中断" };
      }
    },

    async sendPeerRemoteControlAction(friendId, payload) {
      try {
        const res = await fetch(`${base}/api/remote-control/peers/${encodeURIComponent(friendId)}/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        return {
          ok: Boolean(res.ok && data?.ok !== false),
          error: data?.error,
        };
      } catch {
        return { ok: false, error: "操作发送失败" };
      }
    },

    async endPeerRemoteControl(friendId, sessionId) {
      const res = await requestJson(`${base}/api/remote-control/peers/${encodeURIComponent(friendId)}/end`, {
        method: "POST",
        body: JSON.stringify({ sessionId }),
      });
      return res.ok;
    },

    async toggleRemoteControl(enabled) {
      const res = await requestJson(`${base}/api/connect/mobile/config`, {
        method: "POST",
        body: JSON.stringify({ remoteControlEnabled: enabled }),
      });
      await refresh();
      return res.ok;
    },

    async updateFriendRemoteControlPolicy(friendId, policy) {
      const res = await requestJson(
        `${base}/api/friends/${encodeURIComponent(friendId)}/remote-control-policy`,
        {
          method: "PATCH",
          body: JSON.stringify({ policy }),
        },
      );
      await refresh();
      return res.ok;
    },

    async updateRemoteDebugGrants(payload) {
      const res = await requestJson<{
        ok?: boolean;
        allowedFriendIds?: string[];
        remoteDebugPolicies?: Record<string, RemoteDebugPolicy>;
      }>(
        `${base}/api/p2p/remote-debug-grants`,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        allowedFriendIds: Array.isArray(res.data?.allowedFriendIds) ? res.data.allowedFriendIds : [],
        ...(res.data?.remoteDebugPolicies ? { remoteDebugPolicies: res.data.remoteDebugPolicies } : {}),
      };
    },

    async getFriendRemoteControlPermission(friendId) {
      const direct = await requestJson<{
        ok?: boolean;
        allowIncomingControl?: boolean;
        policy?: FriendRemoteControlPolicy;
      }>(`${base}/api/friends/${encodeURIComponent(friendId)}/remote-control-permission`);
      if (direct.ok && direct.data) {
        const policy: FriendRemoteControlPolicy =
          direct.data.policy ?? (direct.data.allowIncomingControl ? "ask" : "off");
        const allowIncomingControl =
          typeof direct.data.allowIncomingControl === "boolean"
            ? direct.data.allowIncomingControl
            : policy !== "off";
        return { ok: true, allowIncomingControl, policy };
      }
      const snap = await requestJson<{
        friends?: Array<{ id: string; remoteControlPolicy?: FriendRemoteControlPolicy }>;
      }>(`${base}/api/snapshot`);
      const friend = snap.ok ? snap.data?.friends?.find((f) => f.id === friendId) : undefined;
      const policy: FriendRemoteControlPolicy = friend?.remoteControlPolicy ?? "off";
      return {
        ok: Boolean(friend),
        allowIncomingControl: policy !== "off",
        policy,
      };
    },

    async setFriendRemoteControlPermission(friendId, allowIncomingControl) {
      const policy: FriendRemoteControlPolicy = allowIncomingControl ? "ask" : "off";
      const res = await requestJson<{
        ok?: boolean;
        policy?: FriendRemoteControlPolicy;
      }>(`${base}/api/friends/${encodeURIComponent(friendId)}/remote-control-policy`, {
        method: "PATCH",
        body: JSON.stringify({ policy }),
      });
      await refresh();
      const effectivePolicy: FriendRemoteControlPolicy = res.data?.policy ?? policy;
      return {
        ok: res.ok,
        allowIncomingControl: effectivePolicy !== "off",
        policy: effectivePolicy,
      };
    },

    async updateEngineAccountBilling(accountId, patch) {
      const res = await requestJson(`${base}/api/engines/accounts/${encodeURIComponent(accountId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async fetchUsageHeatmap(scope, days = 140, provider, botId) {
      const qs = new URLSearchParams({ scope, days: String(days) });
      if (provider && provider.trim()) {
        qs.set("provider", provider.trim());
      }
      if (botId && botId.trim()) {
        qs.set("botId", botId.trim());
      }
      const res = await requestJson<UsageHeatmapResponse>(
        `${base}/api/usage/heatmap?${qs.toString()}`,
        undefined,
        60_000,
      );
      return res.ok && res.data ? res.data : null;
    },

    async revertReviewDiff(diffId, decision = "reverted") {
      const action = decision === "reverted" ? "revert" : "accept";
      const res = await requestJson(`${base}/api/reviews/${encodeURIComponent(diffId)}/resolve`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      await refresh();
      return res.ok;
    },

    async updateGroupMembers(groupId, patch) {
      const res = await requestJson(`${base}/api/groups/${encodeURIComponent(groupId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async updateGroupProject(groupId, projectId) {
      const res = await requestJson(`${base}/api/groups/${encodeURIComponent(groupId)}`, {
        method: "PATCH",
        body: JSON.stringify({ projectId }),
      });
      await refresh();
      return res.ok;
    },

    async createGroup(payload) {
      const res = await requestJson<{ ok?: boolean; threadId?: string; group?: { threadId?: string } }>(
        `${base}/api/groups`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      await refresh();
      const threadId = res.data?.threadId ?? res.data?.group?.threadId;
      return {
        ok: Boolean(res.ok && (res.data?.ok ?? true)),
        ...(threadId ? { threadId } : {}),
      };
    },

    async deleteGroup(groupId) {
      const res = await requestJson(`${base}/api/groups/${encodeURIComponent(groupId)}`, {
        method: "DELETE",
      });
      await refresh();
      return res.ok;
    },

    async createBot(payload) {
      const res = await requestJson(`${base}/api/bots`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      await refresh();
      return res.ok;
    },

    async deleteBot(botId) {
      const res = await requestJson(`${base}/api/bots/${encodeURIComponent(botId)}`, {
        method: "DELETE",
      });
      await refresh();
      return res.ok;
    },

    async updateProject(projectId, patch) {
      const res = await requestJson(`${base}/api/projects/${encodeURIComponent(projectId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async updateBotPolicy(botId, callPolicy) {
      const res = await requestJson(`${base}/api/bots/${encodeURIComponent(botId)}`, {
        method: "PATCH",
        body: JSON.stringify({ callPolicy }),
      });
      await refresh();
      return res.ok;
    },

    async updateBot(botId, patch) {
      const res = await requestJson(`${base}/api/bots/${encodeURIComponent(botId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async updateBotAppearance(botId, patch) {
      const res = await requestJson(`${base}/api/bots/${encodeURIComponent(botId)}`, {
        method: "PATCH",
        body: JSON.stringify({
          avatarShape: patch.avatarShape,
          avatarColor: patch.avatarColor,
          avatarUrl: patch.avatarUrl ?? null,
          avatarCrop: patch.avatarCrop ?? "mascot",
        }),
      });
      await refresh();
      return res.ok;
    },

    async updateBotModel(botId, model, engine, effortLevel) {
      const res = await requestJson(`${base}/api/bots/${encodeURIComponent(botId)}`, {
        method: "PATCH",
        body: JSON.stringify({
          model,
          ...(engine ? { engine } : {}),
          ...(effortLevel !== undefined ? { effortLevel } : {}),
        }),
      });
      await refresh();
      return res.ok;
    },

    async updateBotEffort(botId, effortLevel) {
      const res = await requestJson(`${base}/api/bots/${encodeURIComponent(botId)}`, {
        method: "PATCH",
        body: JSON.stringify({ effortLevel }),
      });
      await refresh();
      return res.ok;
    },

    async updateBotSystemPrompt(botId, systemPrompt) {
      const res = await requestJson(`${base}/api/bots/${encodeURIComponent(botId)}`, {
        method: "PATCH",
        body: JSON.stringify({ systemPrompt }),
      });
      await refresh();
      return res.ok;
    },

    async fetchDocsSlim() {
      const res = await requestJson<{ ok?: boolean; docs?: DocItem[] } | DocItem[]>(
        `${base}/api/docs?slim=1`,
      );
      if (!res.ok || !res.data) return null;
      if (Array.isArray(res.data)) return res.data;
      if (Array.isArray(res.data.docs)) return res.data.docs;
      return null;
    },

    async fetchModelLabRuns() {
      const res = await requestJson<{ ok?: boolean; runs?: MobileModelLabRun[] } | MobileModelLabRun[]>(
        `${base}/api/model-lab/runs`,
      );
      if (!res.ok || !res.data) return [];
      if (Array.isArray(res.data)) return res.data;
      return Array.isArray(res.data.runs) ? res.data.runs : [];
    },

    async fetchModelLabLeaderboard() {
      const res = await requestJson<MobileModelLabLeaderboardResponse>(
        `${base}/api/model-lab/leaderboard`,
      );
      if (!res.ok || !res.data) return null;
      return res.data;
    },

    async fetchArenaSessions() {
      const res = await requestJson<{ ok?: boolean; sessions?: ArenaV2Session[] }>(
        `${base}/api/arena/sessions`,
      );
      return res.ok && Array.isArray(res.data?.sessions) ? res.data.sessions : [];
    },

    async fetchArenaSession(sessionId) {
      const res = await requestJson<{ ok?: boolean; session?: ArenaV2Session }>(
        `${base}/api/arena/sessions/${encodeURIComponent(sessionId)}`,
      );
      return res.ok && res.data?.session ? res.data.session : null;
    },

    async createArenaSession(payload) {
      const res = await requestJson<{ ok?: boolean; session?: ArenaV2Session; error?: string }>(
        `${base}/api/arena/sessions`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        ...(res.data?.session ? { session: res.data.session } : {}),
        ...(res.data?.error ? { error: res.data.error } : !res.ok ? { error: "发起盲评失败" } : {}),
      };
    },

    async submitArenaHumanScores(sessionId, scores) {
      const res = await requestJson<{ ok?: boolean; session?: ArenaV2Session; error?: string }>(
        `${base}/api/arena/sessions/${encodeURIComponent(sessionId)}/human-scores`,
        {
          method: "POST",
          body: JSON.stringify({ scores }),
        },
      );
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        ...(res.data?.session ? { session: res.data.session } : {}),
        ...(res.data?.error ? { error: res.data.error } : !res.ok ? { error: "提交投票失败" } : {}),
      };
    },

    async revealArenaSession(sessionId) {
      const res = await requestJson<{ ok?: boolean; session?: ArenaV2Session; error?: string }>(
        `${base}/api/arena/sessions/${encodeURIComponent(sessionId)}/reveal`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        ...(res.data?.session ? { session: res.data.session } : {}),
        ...(res.data?.error ? { error: res.data.error } : !res.ok ? { error: "揭晓身份失败" } : {}),
      };
    },

    async addFriend(payload) {
      const res = await requestJson(`${base}/api/friends`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      await refresh();
      return res.ok;
    },

    async deleteFriend(friendId) {
      const res = await requestJson(`${base}/api/friends/${encodeURIComponent(friendId)}`, {
        method: "DELETE",
      });
      await refresh();
      return res.ok;
    },

    async pickBotForMessage(threadId, messageId, botId) {
      const res = await requestJson(
        `${base}/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/pick`,
        {
          method: "POST",
          body: JSON.stringify({ botId }),
        },
      );
      await refresh();
      return res.ok;
    },

    async clearThread(threadId) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}/clear`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refresh();
      return res.ok;
    },

    async compactThread(threadId) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}/compact`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refresh();
      return res.ok;
    },

    async togglePinMessage(threadId, messageId, pinned) {
      const res = await requestJson(
        `${base}/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ pinned }),
        },
      );
      await refresh();
      return res.ok;
    },

    async toggleMessageReaction(threadId, msgId, emoji) {
      const res = await requestJson(
        `${base}/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(msgId)}/reactions`,
        {
          method: "POST",
          body: JSON.stringify({ emoji }),
        },
      );
      await refresh();
      return res.ok;
    },

    async deleteMessage(threadId, messageId) {
      const res = await requestJson(
        `${base}/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}`,
        {
          method: "DELETE",
        },
      );
      await refresh();
      return res.ok;
    },

    async markInboxRead(itemId) {
      const res = await requestJson(`${base}/api/inbox/mark-read`, {
        method: "POST",
        body: JSON.stringify({ ids: [itemId] }),
      });
      await refresh();
      return res.ok;
    },

    async markInboxReadBatch(payload) {
      const res = await requestJson(`${base}/api/inbox/mark-read`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      await refresh();
      return res.ok;
    },

    async deleteInboxItem(itemId) {
      const res = await requestJson(`${base}/api/inbox/${encodeURIComponent(itemId)}`, {
        method: "DELETE",
      });
      await refresh();
      return res.ok;
    },

    async clearReadInbox() {
      const res = await requestJson<{ ok?: boolean; removedCount?: number }>(
        `${base}/api/inbox/clear-read`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        ...(typeof res.data?.removedCount === "number" ? { removedCount: res.data.removedCount } : {}),
      };
    },

    async respondInboxItem(itemId, action) {
      const res = await requestJson(`${base}/api/inbox/${encodeURIComponent(itemId)}/respond`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      await refresh();
      return res.ok;
    },

    async submitInboxFeedback(itemId, feedback, ruleText) {
      const res = await requestJson<{ ok?: boolean; config?: AssistantHeartbeatConfig }>(
        `${base}/api/inbox/${encodeURIComponent(itemId)}/feedback`,
        {
          method: "POST",
          body: JSON.stringify({ feedback, ...(ruleText ? { ruleText } : {}) }),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        ...(res.data?.config ? { config: res.data.config } : {}),
      };
    },

    async replyToInboxEmail(itemId, instruction) {
      const res = await requestJson<{ ok?: boolean; threadId?: string; error?: string }>(
        `${base}/api/inbox/${encodeURIComponent(itemId)}/reply`,
        {
          method: "POST",
          body: JSON.stringify({ instruction }),
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        ...(res.data?.threadId ? { threadId: res.data.threadId } : {}),
        ...(res.data?.error
          ? { error: res.data.error }
          : !res.ok
            ? { error: "起草回复失败" }
            : {}),
      };
    },

    async sendInboxEmailReply(itemId, payload) {
      const res = await requestJson<{ ok?: boolean; messageId?: string; error?: string }>(
        `${base}/api/inbox/${encodeURIComponent(itemId)}/reply-email`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        ...(res.data?.messageId ? { messageId: res.data.messageId } : {}),
        ...(res.data?.error
          ? { error: res.data.error }
          : !res.ok
            ? { error: "发送邮件失败" }
            : {}),
      };
    },

    async fetchInboxEmailThread(itemId) {
      const res = await requestJson<{
        ok?: boolean;
        messages?: MobileInboxEmailThreadMessage[];
        error?: string;
      }>(`${base}/api/inbox/${encodeURIComponent(itemId)}/thread`);
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        messages: Array.isArray(res.data?.messages) ? res.data.messages : [],
        ...(res.data?.error
          ? { error: res.data.error }
          : !res.ok
            ? { error: "加载邮件上下文失败" }
            : {}),
      };
    },

    async fetchAssistantHeartbeat() {
      const res = await requestJson<{ ok?: boolean; config?: AssistantHeartbeatConfig }>(
        `${base}/api/assistant/heartbeat`,
      );
      return res.ok && res.data?.config ? res.data.config : null;
    },

    async updateAssistantHeartbeat(patch) {
      const res = await requestJson<{ ok?: boolean; config?: AssistantHeartbeatConfig }>(
        `${base}/api/assistant/heartbeat`,
        {
          method: "PATCH",
          body: JSON.stringify(patch),
        },
      );
      await refresh();
      return res.ok && res.data?.config ? res.data.config : null;
    },

    async runAssistantHeartbeat() {
      const res = await requestJson<{
        ok?: boolean;
        config?: AssistantHeartbeatConfig;
        createdCount?: number;
        summary?: string;
      }>(`${base}/api/assistant/heartbeat/run`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        ...(res.data?.config ? { config: res.data.config } : {}),
        ...(typeof res.data?.createdCount === "number" ? { createdCount: res.data.createdCount } : {}),
        ...(res.data?.summary ? { summary: res.data.summary } : {}),
      };
    },

    async fetchI18nState() {
      const res = await requestJson<{ ok?: boolean } & I18nStateSnapshot>(`${base}/api/i18n/state`);
      if (res.ok && res.data && typeof res.data.locale === "string") {
        return {
          locale: res.data.locale,
          packs: Array.isArray(res.data.packs) ? res.data.packs : [],
          activeStrings:
            res.data.activeStrings && typeof res.data.activeStrings === "object"
              ? res.data.activeStrings
              : {},
          ...(res.data.activeSystemPrompt ? { activeSystemPrompt: res.data.activeSystemPrompt } : {}),
          ...(res.data.activeSkills ? { activeSkills: res.data.activeSkills } : {}),
        };
      }
      return null;
    },

    async setLocale(locale) {
      const res = await requestJson<{ ok?: boolean } & I18nStateSnapshot>(`${base}/api/i18n/locale`, {
        method: "PATCH",
        body: JSON.stringify({ locale }),
      });
      await refresh();
      if (res.ok && res.data && typeof res.data.locale === "string") {
        return {
          locale: res.data.locale,
          packs: Array.isArray(res.data.packs) ? res.data.packs : [],
          activeStrings:
            res.data.activeStrings && typeof res.data.activeStrings === "object"
              ? res.data.activeStrings
              : {},
          ...(res.data.activeSystemPrompt ? { activeSystemPrompt: res.data.activeSystemPrompt } : {}),
          ...(res.data.activeSkills ? { activeSkills: res.data.activeSkills } : {}),
        };
      }
      return null;
    },

    async installLanguagePack(locale) {
      const res = await requestJson<{ ok?: boolean } & I18nStateSnapshot>(`${base}/api/i18n/packs/install`, {
        method: "POST",
        body: JSON.stringify({ locale }),
      });
      await refresh();
      if (res.ok && res.data && typeof res.data.locale === "string") {
        return {
          locale: res.data.locale,
          packs: Array.isArray(res.data.packs) ? res.data.packs : [],
          activeStrings:
            res.data.activeStrings && typeof res.data.activeStrings === "object"
              ? res.data.activeStrings
              : {},
          ...(res.data.activeSystemPrompt ? { activeSystemPrompt: res.data.activeSystemPrompt } : {}),
          ...(res.data.activeSkills ? { activeSkills: res.data.activeSkills } : {}),
        };
      }
      return null;
    },

    async deleteLanguagePack(locale) {
      const res = await requestJson<{ ok?: boolean } & I18nStateSnapshot>(
        `${base}/api/i18n/packs/${encodeURIComponent(locale)}`,
        { method: "DELETE" },
      );
      await refresh();
      if (res.ok && res.data && typeof res.data.locale === "string") {
        return {
          locale: res.data.locale,
          packs: Array.isArray(res.data.packs) ? res.data.packs : [],
          activeStrings:
            res.data.activeStrings && typeof res.data.activeStrings === "object"
              ? res.data.activeStrings
              : {},
          ...(res.data.activeSystemPrompt ? { activeSystemPrompt: res.data.activeSystemPrompt } : {}),
          ...(res.data.activeSkills ? { activeSkills: res.data.activeSkills } : {}),
        };
      }
      return null;
    },

    async fetchEngines() {
      const res = await requestJson<{ ok?: boolean; engines?: EngineAccountStatus[] } | EngineAccountStatus[]>(
        `${base}/api/engines/status`,
      );
      if (res.ok && res.data) {
        return Array.isArray(res.data) ? res.data : Array.isArray(res.data.engines) ? res.data.engines : [];
      }
      return [];
    },

    async fetchAiEngines() {
      const res = await requestJson<{ ok?: boolean; engines?: EngineAccountStatus[] } | EngineAccountStatus[]>(
        `${base}/api/engines/status`,
      );
      if (res.ok && res.data) {
        return Array.isArray(res.data) ? res.data : Array.isArray(res.data.engines) ? res.data.engines : [];
      }
      return [];
    },

    async fetchPlans() {
      const res = await requestJson<{ ok?: boolean; plans?: MobilePlanItem[] }>(`${base}/api/plans`);
      if (res.ok && res.data && Array.isArray(res.data.plans)) {
        return res.data.plans;
      }
      return [];
    },

    async createPlan(payload) {
      const res = await requestJson<{ ok?: boolean; plan?: MobilePlanItem }>(`${base}/api/plans`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      return res.ok && res.data?.plan ? res.data.plan : null;
    },

    async patchPlan(planId, patch) {
      const res = await requestJson<{ ok?: boolean; plan?: MobilePlanItem }>(
        `${base}/api/plans/${encodeURIComponent(planId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(patch),
        },
      );
      return res.ok && res.data?.plan ? res.data.plan : null;
    },

    async deletePlan(planId) {
      const res = await requestJson(`${base}/api/plans/${encodeURIComponent(planId)}`, {
        method: "DELETE",
      });
      return res.ok;
    },

    async dispatchPlan(planId, payload) {
      const res = await requestJson<{ ok?: boolean; threadId?: string; plan?: MobilePlanItem }>(
        `${base}/api/plans/${encodeURIComponent(planId)}/dispatch`,
        {
          method: "POST",
          body: JSON.stringify(payload ?? {}),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && (res.data?.ok ?? true)),
        ...(res.data?.threadId ? { threadId: res.data.threadId } : {}),
        ...(res.data?.plan ? { plan: res.data.plan } : {}),
      };
    },

    async fetchDoc(docId) {
      const res = await requestJson<{ ok?: boolean; doc?: DocItem } & Partial<DocItem>>(
        `${base}/api/docs/${encodeURIComponent(docId)}`,
      );
      if (!res.ok || !res.data) return null;
      if (res.data.doc && typeof res.data.doc === "object") {
        return res.data.doc;
      }
      if (typeof res.data.id === "string") {
        return res.data as DocItem;
      }
      return null;
    },

    async createDoc(payload) {
      const res = await requestJson<{ ok?: boolean; doc?: DocItem; error?: string }>(`${base}/api/docs`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!res.ok || res.data?.ok === false) {
        return {
          ok: false,
          error: res.data?.error ?? "创建文件失败",
        };
      }
      await refresh();
      return {
        ok: true,
        doc: res.data?.doc,
      };
    },

    async saveDocContent(docId, content, baseFingerprint) {
      if (isDemoModeActive()) return { ok: true };
      try {
        const res = await fetch(`${base}/api/docs/${encodeURIComponent(docId)}`, {
          method: "PATCH",
          cache: "no-store",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({ content, baseFingerprint }),
        });
        const text = await res.text();
        const data = (text ? JSON.parse(text) : {}) as { ok?: boolean; code?: string; error?: string; reason?: string; doc?: { updatedAt?: number } };
        if (!res.ok || data.ok !== true) {
          return { ok: false, code: data.code ?? (res.status === 409 ? "DIFF_STALE" : undefined), error: data.error ?? data.reason ?? `HTTP ${res.status}` };
        }
        void refresh();
        return { ok: true, ...(typeof data.doc?.updatedAt === "number" ? { updatedAt: data.doc.updatedAt } : {}) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "network" };
      }
    },

    async updateDoc(docId, patch) {
      const res = await requestJson<{ ok?: boolean }>(`${base}/api/docs/${encodeURIComponent(docId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      // confirmed only by the server: a 200 carrying `ok:false` (approval card / policy refusal) is not a save
      return res.ok && !(res.data && typeof res.data === "object" && (res.data as { ok?: unknown }).ok === false);
    },

    async saveSheet(docId, save) {
      if (isDemoModeActive()) return { ok: true, sheets: null };
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 15_000) : null;
      try {
        // not requestJson: a 409 conflict carries the server's current workbook, which the editor shows
        const res = await fetch(`${base}/api/docs/${encodeURIComponent(docId)}`, {
          method: "PATCH",
          cache: "no-store",
          ...(controller ? { signal: controller.signal } : {}),
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify(save),
        });
        const text = await res.text();
        const data = (text ? JSON.parse(text) : null) as { ok?: boolean; reason?: string; error?: string; message?: string; conflicts?: string[]; doc?: { sheets?: SheetTab[] } } | null;
        const sheets = Array.isArray(data?.doc?.sheets) ? data!.doc!.sheets! : undefined;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true, sheets: sheets ?? null };
        }
        const reason = data?.reason ?? data?.message ?? data?.error ?? `HTTP ${res.status}`;
        if (res.status === 409) return { ok: false, conflict: true, reason, ...(data?.conflicts ? { conflicts: data.conflicts } : {}), ...(sheets ? { sheets } : {}) };
        return { ok: false, conflict: false, reason };
      } catch (err) {
        return { ok: false, conflict: false, reason: err instanceof Error ? err.message : String(err) };
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    },

    async addDocCategory(name) {
      const res = await requestJson<
        { ok?: boolean; categories?: string[]; docCategories?: string[]; error?: string } | string[]
      >(`${base}/api/doc-categories`, {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      if (res.ok) await refresh();
      const cats = Array.isArray(res.data)
        ? res.data
        : (res.data?.categories ?? res.data?.docCategories);
      const errMsg = !Array.isArray(res.data) ? res.data?.error : undefined;
      return {
        ok: Boolean(res.ok && (Array.isArray(res.data) || res.data?.ok !== false)),
        ...(Array.isArray(cats) ? { categories: cats } : {}),
        ...(errMsg ? { error: errMsg } : !res.ok ? { error: "新建类别失败" } : {}),
      };
    },

    async deleteDocCategory(name) {
      const res = await requestJson<
        { ok?: boolean; categories?: string[]; docCategories?: string[]; error?: string } | string[]
      >(`${base}/api/doc-categories/${encodeURIComponent(name)}`, {
        method: "DELETE",
      });
      if (res.ok) await refresh();
      const cats = Array.isArray(res.data)
        ? res.data
        : (res.data?.categories ?? res.data?.docCategories);
      const errMsg = !Array.isArray(res.data) ? res.data?.error : undefined;
      return {
        ok: Boolean(res.ok && (Array.isArray(res.data) || res.data?.ok !== false)),
        ...(Array.isArray(cats) ? { categories: cats } : {}),
        ...(errMsg ? { error: errMsg } : !res.ok ? { error: "删除类别失败" } : {}),
      };
    },

    async savePdfToDocs(payload) {
      const res = await requestJson<{ ok?: boolean; doc?: DocItem; error?: string }>(`${base}/api/docs`, {
        method: "POST",
        body: JSON.stringify({
          ...payload,
          kind: "pdf",
        }),
      });
      if (!res.ok || res.data?.ok === false) {
        return {
          ok: false,
          error: res.data?.error ?? "保存 PDF 到文件失败",
        };
      }
      const rawDoc = res.data?.doc;
      const normalizedDoc =
        rawDoc && rawDoc.pdfUrl
          ? { ...rawDoc, pdfUrl: resolveAuthedMediaUrl(rawDoc.pdfUrl, base) }
          : rawDoc;
      await refresh();
      return {
        ok: true,
        doc: normalizedDoc,
      };
    },

    async exportDocPdf(docId, payload = {}) {
      const res = await requestJson<{
        ok?: boolean;
        filename?: string;
        url?: string;
        engine?: string;
        error?: string;
      }>(`${base}/api/docs/${encodeURIComponent(docId)}/export-pdf`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!res.ok || !res.data?.ok) {
        return { ok: false, error: res.data?.error ?? "导出 PDF 失败" };
      }
      const rawUrl = res.data.url ?? "";
      const fullUrl = rawUrl
        ? rawUrl.startsWith("http")
          ? rawUrl
          : appendAuthTokenToUrl(`${base}${rawUrl}`)
        : undefined;
      return {
        ok: true,
        filename: res.data.filename,
        url: fullUrl,
        engine: res.data.engine,
      };
    },

    async exportSheetXlsx(docId, fallbackTitle = "sheet") {
      try {
        const res = await fetch(`${base}/api/docs/${encodeURIComponent(docId)}/export-xlsx?download=1`, {
          method: "POST",
          headers: getAuthHeaders(),
        });
        if (!res.ok) {
          return { ok: false, error: `导出 .xlsx 失败 (HTTP ${res.status})` };
        }
        const ct = res.headers.get("content-type") ?? "";
        if (ct.includes("application/json")) {
          const data = (await res.json()) as { ok?: boolean; filename?: string; url?: string; error?: string };
          if (!data?.ok || !data.url) {
            return { ok: false, error: data?.error ?? "导出 .xlsx 失败" };
          }
          const fullUrl = data.url.startsWith("http") ? data.url : appendAuthTokenToUrl(`${base}${data.url}`);
          return { ok: true, filename: data.filename || `${fallbackTitle}.xlsx`, url: fullUrl };
        }
        const blob = await res.blob();
        return { ok: true, filename: `${fallbackTitle}.xlsx`, blob };
      } catch {
        return { ok: false, error: "导出 .xlsx 失败，无法连接本机服务" };
      }
    },

    async shareDoc(docId, payload) {
      const res = await requestJson<{ ok?: boolean; doc?: DocItem; error?: string }>(
        `${base}/api/docs/${encodeURIComponent(docId)}/share`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        doc: res.data?.doc,
        error: res.data?.error ?? (res.ok ? undefined : "更新文档共享设置失败"),
      };
    },

    async shareMiniApp(appId, payload) {
      const res = await requestJson<{ ok?: boolean; miniApp?: MiniAppItem; error?: string }>(
        `${base}/api/mini-apps/${encodeURIComponent(appId)}/share`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        miniApp: res.data?.miniApp,
        error: res.data?.error ?? (res.ok ? undefined : "更新小应用共享设置失败"),
      };
    },

    async transferDocOwner(docId, payload) {
      const res = await requestJson<{ ok?: boolean; doc?: DocItem; error?: string }>(
        `${base}/api/docs/${encodeURIComponent(docId)}/transfer-owner`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        doc: res.data?.doc,
        error: res.data?.error ?? (res.ok ? undefined : "移交文档主人失败"),
      };
    },

    async transferMiniAppOwner(appId, payload) {
      const res = await requestJson<{ ok?: boolean; miniApp?: MiniAppItem; error?: string }>(
        `${base}/api/mini-apps/${encodeURIComponent(appId)}/transfer-owner`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        miniApp: res.data?.miniApp,
        error: res.data?.error ?? (res.ok ? undefined : "移交小程序主人失败"),
      };
    },

    async createGuardrailFromMistake(payload) {
      const res = await requestJson<{ ok?: boolean; rule?: BotGuardrailRule; error?: string }>(
        `${base}/api/guardrails/from-mistake`,
        {
          method: "POST",
          body: JSON.stringify({
            ...payload,
            note: payload.mistakeText,
            messageId: payload.sourceMessageId,
          }),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        rule: res.data?.rule,
        error: res.data?.error ?? (res.ok ? undefined : "创建护栏失败"),
      };
    },

    async updateBotGuardrail(botId, ruleId, patch) {
      const res = await requestJson<{ ok?: boolean; rule?: BotGuardrailRule; error?: string }>(
        `${base}/api/bots/${encodeURIComponent(botId)}/guardrails/${encodeURIComponent(ruleId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(patch),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        rule: res.data?.rule,
        error: res.data?.error ?? (res.ok ? undefined : "更新 Bot 护栏失败"),
      };
    },

    async deleteBotGuardrail(botId, ruleId) {
      const res = await requestJson<{ ok?: boolean; error?: string }>(
        `${base}/api/bots/${encodeURIComponent(botId)}/guardrails/${encodeURIComponent(ruleId)}`,
        {
          method: "DELETE",
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        error: res.data?.error ?? (res.ok ? undefined : "删除 Bot 护栏失败"),
      };
    },

    async updateProjectGuardrail(projectId, ruleId, patch) {
      const res = await requestJson<{ ok?: boolean; rule?: BotGuardrailRule; error?: string }>(
        `${base}/api/projects/${encodeURIComponent(projectId)}/guardrails/${encodeURIComponent(ruleId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(patch),
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        rule: res.data?.rule,
        error: res.data?.error ?? (res.ok ? undefined : "更新项目护栏失败"),
      };
    },

    async deleteProjectGuardrail(projectId, ruleId) {
      const res = await requestJson<{ ok?: boolean; error?: string }>(
        `${base}/api/projects/${encodeURIComponent(projectId)}/guardrails/${encodeURIComponent(ruleId)}`,
        {
          method: "DELETE",
        },
      );
      await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        error: res.data?.error ?? (res.ok ? undefined : "删除项目护栏失败"),
      };
    },

    async runRoutine(routineId) {
      const res = await requestJson(`${base}/api/routines/${encodeURIComponent(routineId)}/run`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refresh();
      return res.ok;
    },

    async toggleRoutine(routineId, enabled) {
      const res = await requestJson(`${base}/api/routines/${encodeURIComponent(routineId)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      });
      await refresh();
      return res.ok;
    },

    async patchRoutine(routineId, patch) {
      const res = await requestJson(`${base}/api/routines/${encodeURIComponent(routineId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async deleteRoutine(routineId) {
      const res = await requestJson(`${base}/api/routines/${encodeURIComponent(routineId)}`, {
        method: "DELETE",
      });
      await refresh();
      return res.ok;
    },

    async toggleScriptRoutine(routineId, enabled) {
      const res = await requestJson(`${base}/api/script-routines/${encodeURIComponent(routineId)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      });
      await refresh();
      return res.ok;
    },

    async runScriptRoutine(routineId) {
      const res = await requestJson<{ ok?: boolean; exitCode?: number; outputSnippet?: string; error?: string }>(
        `${base}/api/script-routines/${encodeURIComponent(routineId)}/run`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      await refresh();
      return {
        ok: res.ok && res.data?.ok !== false,
        exitCode: res.data?.exitCode,
        outputSnippet: res.data?.outputSnippet,
        ...(typeof res.data?.error === "string" && res.data.error ? { error: res.data.error } : {}),
      };
    },

    async markMiniAppSignedIn(appId, sessionSignedIn) {
      const res = await requestJson(`${base}/api/mini-apps/${encodeURIComponent(appId)}`, {
        method: "PATCH",
        body: JSON.stringify({ sessionSignedIn }),
      });
      await refresh();
      return res.ok;
    },

    async updateMiniApp(appId, patch) {
      const res = await requestJson(`${base}/api/mini-apps/${encodeURIComponent(appId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async launchMiniApp(appId) {
      const res = await requestJson<{ ok?: boolean; error?: string }>(
        `${base}/api/mini-apps/${encodeURIComponent(appId)}/launch`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      await refresh();
      if (res.ok && res.data?.ok !== false) {
        return { ok: true };
      }
      return { ok: false, error: res.data?.error ?? "启动服务失败" };
    },

    async stopMiniApp(appId) {
      const res = await requestJson<{ ok?: boolean; error?: string }>(
        `${base}/api/mini-apps/${encodeURIComponent(appId)}/stop`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      await refresh();
      if (res.ok && res.data?.ok !== false) {
        return { ok: true };
      }
      return { ok: false, error: res.data?.error ?? "停止服务失败" };
    },

    async fetchMountedTree(folderId) {
      const res = await requestJson<{ tree?: LocalFileNode[]; nodes?: LocalFileNode[] }>(
        `${base}/api/folders/${encodeURIComponent(folderId)}/tree`,
      );
      if (!res.ok || !res.data) return [];
      return res.data.tree ?? res.data.nodes ?? [];
    },

    async fetchLocalFileContent(filePath, folderId) {
      const fetchFromFolder = async (fid: string, reqPath: string): Promise<string | null> => {
        const qs = new URLSearchParams({ path: reqPath });
        const res = await requestJson<{ content?: string }>(
          `${base}/api/folders/${encodeURIComponent(fid)}/file?${qs.toString()}`,
        );
        if (res.ok && res.data && typeof res.data.content === "string") {
          return res.data.content;
        }
        return null;
      };

      const cleanedPath = filePath.replace(/^file:\/\//i, "");
      if (folderId) {
        return fetchFromFolder(folderId, cleanedPath);
      }

      const folders = getMountedFolders?.() ?? [];
      if (folders.length === 0) {
        return null;
      }

      // Match longest rootPath prefix first for absolute paths
      const normalizedTarget = cleanedPath.replace(/\/+$/, "");
      const prefixMatches = folders
        .map((folder) => {
          const normRoot = (folder.rootPath ?? "").replace(/\/+$/, "");
          return { folder, normRoot };
        })
        .filter(
          ({ normRoot }) =>
            Boolean(normRoot) &&
            (normalizedTarget === normRoot || normalizedTarget.startsWith(`${normRoot}/`)),
        )
        .sort((a, b) => b.normRoot.length - a.normRoot.length);

      for (const { folder, normRoot } of prefixMatches) {
        const rel = normalizedTarget.slice(normRoot.length).replace(/^\/+/, "") || cleanedPath;
        const content = await fetchFromFolder(folder.id, rel);
        if (content !== null) return content;
      }

      // Fallback for relative paths: try mounted folders in order
      const tried = new Set(prefixMatches.map((m) => m.folder.id));
      for (const folder of folders) {
        if (tried.has(folder.id)) continue;
        const content = await fetchFromFolder(folder.id, cleanedPath);
        if (content !== null) return content;
      }

      return null;
    },

    async getCloudSyncConfig() {
      try {
        const res = await fetch(`${base}/api/cloud-sync/config`, {
          method: "GET",
          headers: { ...getAuthHeaders() },
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          config?: MobileCloudSyncConfig;
          error?: string;
        } | null;
        if (res.ok && data?.ok !== false && data?.config) {
          return { ok: true, config: data.config };
        }
        return { ok: false, error: data?.error ?? "读取云端同步配置失败" };
      } catch {
        return { ok: false, error: "网络异常，无法读取云端同步配置" };
      }
    },

    async saveCloudSyncConfig(patch) {
      try {
        const res = await fetch(`${base}/api/cloud-sync/config`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify(patch),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          config?: MobileCloudSyncConfig;
          error?: string;
        } | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return { ok: true, config: data?.config };
        }
        return { ok: false, error: data?.error ?? "保存云端同步配置失败" };
      } catch {
        return { ok: false, error: "网络异常，保存失败" };
      }
    },

    async testCloudSyncConnection(payload) {
      try {
        const res = await fetch(`${base}/api/cloud-sync/test`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify(payload ?? {}),
        });
        const data = (await res.json().catch(() => null)) as MobileCloudSyncTestResult | null;
        if (data) {
          return {
            ...data,
            ok: Boolean(res.ok && data.ok),
            reachable: Boolean(data.reachable),
          };
        }
        return { ok: false, reachable: false, error: `连接测试失败 (HTTP ${res.status})` };
      } catch {
        return { ok: false, reachable: false, error: "网络异常，无法连接服务端" };
      }
    },

    async triggerCloudSyncNow() {
      try {
        const res = await fetch(`${base}/api/cloud-sync/sync-now`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: "{}",
        });
        const data = (await res.json().catch(() => null)) as MobileCloudSyncSyncNowResult | null;
        if (res.ok && data?.ok !== false) {
          await refresh();
          return {
            ok: true,
            pushedCount: data?.pushedCount ?? 0,
            pulledCount: data?.pulledCount ?? 0,
            lastSyncedAt: data?.lastSyncedAt ?? null,
          };
        }
        return { ok: false, error: data?.error ?? "同步失败" };
      } catch {
        return { ok: false, error: "网络异常，同步失败" };
      }
    },

    async listWorkflowNets() {
      const res = await requestJson<{
        ok?: boolean;
        nets?: WorkflowNetDefinition[];
        workflowNets?: WorkflowNetDefinition[];
      }>(`${base}/api/workflow-nets`);
      const list = res.data?.workflowNets ?? res.data?.nets;
      return res.ok && Array.isArray(list) ? list : [];
    },

    async createWorkflowNet(payload) {
      const res = await requestJson<{ ok?: boolean; net?: WorkflowNetDefinition; error?: string }>(
        `${base}/api/workflow-nets`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        net: res.data?.net,
        error: res.data?.error ?? (!res.ok ? "创建工作流失败" : undefined),
      };
    },

    async updateWorkflowNet(id, patch) {
      const res = await requestJson<{ ok?: boolean; net?: WorkflowNetDefinition; error?: string }>(
        `${base}/api/workflow-nets/${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          body: JSON.stringify(patch),
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        net: res.data?.net,
        error: res.data?.error ?? (!res.ok ? "更新工作流失败" : undefined),
      };
    },

    async deleteWorkflowNet(id) {
      const res = await requestJson<{ ok?: boolean; error?: string }>(
        `${base}/api/workflow-nets/${encodeURIComponent(id)}`,
        {
          method: "DELETE",
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        error: res.data?.error ?? (!res.ok ? "删除工作流失败" : undefined),
      };
    },

    async generateWorkflowNet(payload) {
      const res = await requestJson<{ ok?: boolean; net?: WorkflowNetDefinition; error?: string }>(
        `${base}/api/workflow-nets/generate`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        net: res.data?.net,
        error: res.data?.error ?? (!res.ok ? "生成工作流失败" : undefined),
      };
    },

    async runWorkflowNet(id, payload) {
      const res = await requestJson<{ ok?: boolean; run?: WorkflowNetRun; error?: string }>(
        `${base}/api/workflow-nets/${encodeURIComponent(id)}/run`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        run: res.data?.run,
        error: res.data?.error ?? (!res.ok ? "启动工作流失败" : undefined),
      };
    },

    async listWorkflowNetRuns(threadId) {
      const qs = threadId ? `?threadId=${encodeURIComponent(threadId)}` : "";
      const res = await requestJson<{ ok?: boolean; runs?: WorkflowNetRun[] }>(
        `${base}/api/workflow-nets/runs${qs}`,
      );
      return res.ok && Array.isArray(res.data?.runs) ? res.data.runs : [];
    },

    async resolveWorkflowNetGate(runId, decision, comment) {
      const res = await requestJson<{ ok?: boolean; run?: WorkflowNetRun; error?: string }>(
        `${base}/api/workflow-nets/runs/${encodeURIComponent(runId)}/gate`,
        {
          method: "POST",
          body: JSON.stringify(comment !== undefined ? { decision, comment } : { decision }),
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        run: res.data?.run,
        error: res.data?.error ?? (!res.ok ? "审批操作失败" : undefined),
      };
    },

    async cancelWorkflowNetRun(runId) {
      const res = await requestJson<{ ok?: boolean; run?: WorkflowNetRun; error?: string }>(
        `${base}/api/workflow-nets/runs/${encodeURIComponent(runId)}/cancel`,
        {
          method: "POST",
          body: "{}",
        },
      );
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        run: res.data?.run,
        error: res.data?.error ?? (!res.ok ? "取消运行失败" : undefined),
      };
    },

    async browserStatus(roomId) {
      const qs = roomId ? `?roomId=${encodeURIComponent(roomId)}` : "";
      const res = await requestJson<LiveBrowserStatusResponse>(
        `${base}/api/browser/status${qs}`,
        { cache: "no-store" },
      );
      if (!res.ok || !res.data) {
        return {
          ok: false,
          running: false,
          url: "",
          title: "",
          tabs: [],
          roomId,
          error: res.data?.error ?? "获取电脑浏览器状态失败",
        };
      }
      return {
        ...res.data,
        ok: res.data.ok !== false,
        running: Boolean(res.data.running),
        url: res.data.url ?? "",
        title: res.data.title ?? "",
        tabs: Array.isArray(res.data.tabs) ? res.data.tabs : [],
      };
    },

    async browserLaunch(url, roomId, profileId) {
      const res = await requestJson<LiveBrowserStatusResponse>(`${base}/api/browser/launch`, {
        method: "POST",
        body: JSON.stringify({
          ...(url ? { url } : {}),
          ...(roomId ? { roomId } : {}),
          ...(profileId ? { profileId } : {}),
        }),
      });
      if (!res.ok || !res.data) {
        return {
          ok: false,
          running: false,
          url: url ?? "",
          title: "",
          tabs: [],
          roomId,
          profileId,
          error: res.data?.error ?? "启动电脑后台浏览器失败",
        };
      }
      return {
        ...res.data,
        ok: res.data.ok !== false,
        running: Boolean(res.data.running),
        url: res.data.url ?? "",
        title: res.data.title ?? "",
        tabs: Array.isArray(res.data.tabs) ? res.data.tabs : [],
      };
    },

    async browserNavigate(url, roomId, tabId) {
      const res = await requestJson<LiveBrowserStatusResponse>(`${base}/api/browser/navigate`, {
        method: "POST",
        body: JSON.stringify({
          url,
          ...(roomId ? { roomId } : {}),
          ...(tabId ? { tabId } : {}),
        }),
      });
      if (!res.ok || !res.data) {
        return {
          ok: false,
          running: false,
          url,
          title: "",
          tabs: [],
          roomId,
          error: res.data?.error ?? "打开网址失败",
        };
      }
      return {
        ...res.data,
        ok: res.data.ok !== false,
        running: Boolean(res.data.running),
        url: res.data.url ?? url,
        title: res.data.title ?? "",
        tabs: Array.isArray(res.data.tabs) ? res.data.tabs : [],
      };
    },

    async browserScreenshot(roomId, tabId) {
      const params = new URLSearchParams();
      if (roomId) params.set("roomId", roomId);
      if (tabId) params.set("tabId", tabId);
      params.set("format", "jpeg");
      params.set("quality", "78");
      const qs = params.toString();
      const res = await requestJson<LiveBrowserScreenshotResponse>(
        `${base}/api/browser/screenshot${qs ? `?${qs}` : ""}`,
        { cache: "no-store" },
      );
      if (!res.ok || !res.data) {
        return {
          ok: false,
          roomId,
          error: res.data?.error ?? "获取浏览器画面失败",
        };
      }
      return {
        ...res.data,
        ok: res.data.ok !== false,
      };
    },

    async browserAction(payload) {
      const res = await requestJson<MobileBrowserActionResponse>(`${base}/api/browser/action`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!res.ok || !res.data) {
        return {
          ok: false,
          running: false,
          url: "",
          title: "",
          tabs: [],
          roomId: payload.roomId,
          error: res.data?.error ?? "浏览器操作失败",
        };
      }
      return {
        ...res.data,
        ok: res.data.ok !== false,
        running: res.data.running ?? true,
        url: res.data.url ?? "",
        title: res.data.title ?? "",
        tabs: Array.isArray(res.data.tabs) ? res.data.tabs : [],
        ...(typeof res.data.focusedEditable === "boolean"
          ? { focusedEditable: res.data.focusedEditable }
          : {}),
      };
    },

    async browserProfiles() {
      const res = await requestJson<{ ok?: boolean; profiles?: BrowserProfileInfo[] }>(
        `${base}/api/browser/profiles`,
        { cache: "no-store" },
      );
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        profiles: Array.isArray(res.data?.profiles) ? res.data.profiles : [],
      };
    },

    async browserCreateProfile(name) {
      const res = await requestJson<{
        ok?: boolean;
        profile?: BrowserProfileInfo;
        profiles?: BrowserProfileInfo[];
      }>(`${base}/api/browser/profiles`, {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        profile: res.data?.profile,
        profiles: Array.isArray(res.data?.profiles) ? res.data.profiles : undefined,
      };
    },

    async greenlightThread(threadId, options) {
      const res = await requestJson<{
        ok?: boolean;
        discussionState?: DiscussionChannelState;
        prompt?: string;
      }>(`${base}/api/threads/${encodeURIComponent(threadId)}/greenlight`, {
        method: "POST",
        body: JSON.stringify({
          ...(options?.autoTrigger ? { autoTrigger: true } : {}),
          ...(options?.prompt ? { prompt: options.prompt } : {}),
        }),
      });
      if (res.ok) await refresh();
      return {
        ok: Boolean(res.ok && res.data?.ok !== false),
        discussionState: res.data?.discussionState,
        prompt: res.data?.prompt,
      };
    },

    async fetchStoreCatalog() {
      const res = await requestJson<{
        ok?: boolean;
        catalog?: MobileStoreCatalogItem[];
        items?: MobileStoreCatalogItem[];
        apps?: MobileStoreCatalogItem[];
        error?: string;
      } | MobileStoreCatalogItem[]>(`${base}/api/store/catalog`, { cache: "no-store" });
      if (!res.ok || !res.data) {
        return {
          ok: false,
          items: [],
          error:
            !Array.isArray(res.data) && res.data?.error
              ? res.data.error
              : "加载小程序商城失败",
        };
      }
      const rawList = Array.isArray(res.data)
        ? res.data
        : Array.isArray(res.data.catalog)
          ? res.data.catalog
          : Array.isArray(res.data.items)
            ? res.data.items
            : Array.isArray(res.data.apps)
              ? res.data.apps
              : [];
      const items: MobileStoreCatalogItem[] = rawList
        .filter((item) => item && typeof item === "object")
        .map((item) => {
          const slug = String(item.slug || item.id || "").trim();
          return {
            ...item,
            slug,
            name: String(item.name || slug),
            shortDesc: item.shortDesc ?? item.description ?? "",
            description: item.description ?? item.shortDesc ?? "",
            category: item.category ?? "other",
          };
        })
        .filter((item) => Boolean(item.slug));
      return { ok: true, items };
    },

    async installStoreApp(slug) {
      const res = await requestJson<{
        ok?: boolean;
        app?: MiniAppItem;
        miniApp?: MiniAppItem;
        appId?: string;
        id?: string;
        alreadyInstalled?: boolean;
        error?: string;
      }>(`${base}/api/store/install`, {
        method: "POST",
        body: JSON.stringify({ slug, id: slug }),
      });
      if (!res.ok || !res.data || res.data.ok === false) {
        return {
          ok: false,
          error: res.data?.error ?? "安装小程序失败",
        };
      }
      await refresh();
      const installedApp = res.data.app ?? res.data.miniApp;
      return {
        ok: true,
        app: installedApp,
        appId: installedApp?.id ?? res.data.appId ?? res.data.id,
        alreadyInstalled: Boolean(res.data.alreadyInstalled),
      };
    },

    async syncCredentialVault() {
      if (isDemoModeActive()) {
        return { ok: true, skipped: true };
      }
      return syncCredentialVaultFromMac(base, getAuthHeaders());
    },

    async saveApiKeyWithMacSync(provider, apiKey, baseUrl, options) {
      return saveLocalApiKey(provider, apiKey, baseUrl, {
        ...options,
        apiBase: base,
        headers: getAuthHeaders(),
      });
    },

    async sendOfflineDirectChat(input) {
      return sendOfflineDirectChat(input);
    },
  };
}
