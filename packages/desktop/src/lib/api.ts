import {
  clampLimit,
  type LiteSnapshot,
  type LiveTurnsSnapshot,
  type TurnRun,
} from "@3pace/kernel";
import type {
  AboutMeMemoryItem,
  AccountQuotaGuard,
  AccountsRiskCheckResponse,
  ActionCardPayload,
  AiEngineId,
  AppBootstrapSnapshot,
  AppLocale,
  ApprovalReleasePolicy,
  ArenaContestantSpec,
  ArenaJudgeSpec,
  ArenaMediaKind,
  ArenaPromptBankItem,
  ArenaV2Session,
  AssistantHeartbeatConfig,
  Bot,
  BotGuardrailRule,
  BrowserProfileInfo,
  ChatAttachment,
  CloudSyncConfig,
  CloudSyncShareGrant,
  ComposioAccountSlot,
  CoreWorkflowRhythm,
  DiscussionChannelState,
  DocItem,
  EngineAccountProfile,
  EngineAccountStatus,
  EventTriggerRule,
  FileAccessGrant,
  FileAccessLevel,
  EditorSelectionCapsule,
  FileContextCapsule,
  Group,
  GroupRecipientRouting,
  GroupSharedScreenState,
  I18nStateSnapshot,
  ImPluginId,
  ImPluginStatus,
  InboxItem,
  InterviewSession,
  LanguagePackPayload,
  LiveBrowserActionPayload,
  LiveBrowserActionType,
  LiveBrowserScreenshotResponse,
  LiveBrowserStatusResponse,
  LiveBrowserTabInfo,
  SharedScreenKind,
  TeamPermissionsConfig,
  TeamRole,
  TerminalActivityItem,
  LiveTaskCardPayload,
  LocalFileNode,
  LoopRunState,
  McpServerItem,
  MacPermissionId,
  MacPermissionItem,
  Message,
  MiniAppItem,
  ModelBenchmarkEntry,
  ModelDomainPreferences,
  ModelTierId,
  ModelTierRoutingConfig,
  ModelTierSlot,
  ModuleRoutingRule,
  Project,
  RemoteBotRuntimeSnapshot,
  RemoteDebugPolicy,
  RhythmDesignFirst,
  RoutineItem,
  RuntimeEnvironmentStatus,
  SandboxSessionItem,
  ScoreboardDomainId,
  ScriptRoutineConfig,
  ServerEvent,
  SkillItem,
  SkillSharePayload,
  ThinkingModulePreset,
  ThreadReadReceipt,
  ThreadSummary,
  TierRoutingDomainId,
  TtsVoiceOption,
  UsageHeatmapResponse,
  WorkflowDefinition,
  WorkflowExecutionMode,
  WorkflowNetDefinition,
  WorkflowNetEdge,
  WorkflowNetNode,
  WorkflowNetRun,
  WorkflowTopMode,
} from "@3pace/shared";

export interface LiteSnapshotKernelState {
  readonly cursor: string;
  readonly live: LiveTurnsSnapshot;
  readonly activeTurns: readonly TurnRun[];
}

export type LiteBootstrapSnapshot = LiteSnapshot<AppBootstrapSnapshot> & {
  readonly kernel: LiteSnapshotKernelState;
  readonly omitted?: readonly string[];
};

export function isFieldOmitted(item: unknown, field: string): boolean {
  if (!item || typeof item !== "object") return false;
  const omitted = (item as { omitted?: unknown }).omitted;
  return Array.isArray(omitted) && omitted.includes(field);
}

export interface ThreadMessagesPage {
  ok: boolean;
  threadId: string;
  count: number;
  messages: Message[];
  hasMore: boolean;
  nextBefore: string | null;
  limit: number;
}

export interface StoreCatalogApp {
  slug: string;
  name: string;
  shortDesc: string;
  description?: string;
  category: string;
  icon?: string;
  iconPreset?: string;
  tags?: string[];
  installed?: boolean;
  installedAppId?: string | null;
  pinnedToNav?: boolean;
  version?: string;
  author?: string;
}

export interface ModelLabJudgeScoreItem {
  candidateId: string;
  score: number;
  comment?: string;
}

export interface ModelLabJudgeResult {
  judgeId: string;
  judgeLabel: string;
  engine: AiEngineId;
  model: string;
  ok: boolean;
  scores: ModelLabJudgeScoreItem[];
  error?: string;
}

export type ModelLabEffortLevel = "low" | "medium" | "high" | "max";
export type ModelLabSystemPromptMode = "none" | "default" | "bot" | "custom";

export type {
  AssistantHeartbeatConfig,
  BrowserProfileInfo,
  LiveBrowserActionPayload,
  LiveBrowserActionType,
  LiveBrowserScreenshotResponse,
  LiveBrowserStatusResponse,
  LiveBrowserTabInfo,
  ModelTierId,
  ModelTierRoutingConfig,
  ModelTierSlot,
  TierRoutingDomainId,
};

export interface ModelTierRoutingResponse {
  ok: boolean;
  config: ModelTierRoutingConfig | null;
  error?: string;
}

export interface ModelLabCandidateInput {
  id: string;
  engine: AiEngineId;
  model: string;
  label: string;
  accountProfileId?: string | null;
  skillIds?: string[];
  rhythmId?: string | null;
  effortLevel?: ModelLabEffortLevel | null;
  systemPromptMode?: ModelLabSystemPromptMode;
  customSystemPrompt?: string | null;
  sourceBotId?: string | null;
}

export interface ModelLabCandidateResult {
  id: string;
  engine: AiEngineId;
  model: string;
  label: string;
  compiledSkillPreview?: string;
  output: string;
  durationMs: number;
  charCount: number;
  ok: boolean;
  error?: string;
  effortLevel?: ModelLabEffortLevel | null;
  systemPromptMode?: ModelLabSystemPromptMode;
  customSystemPrompt?: string | null;
  sourceBotId?: string | null;
  sourceBotName?: string | null;
  skillIds?: string[];
  skillNames?: string[];
  rhythmId?: string | null;
  rhythmName?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  metricsEstimated?: boolean;
}

export interface EnginesStatusResponse {
  engines: EngineAccountStatus[];
  defaultEngine?: AiEngineId;
  telegram?: {
    botTokenConfigured?: boolean;
    chatId?: string;
    enabled?: boolean;
  };
}

export interface SaveEngineConfigPayload {
  engine?: AiEngineId;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  defaultEngine?: AiEngineId;
  telegramBotToken?: string;
  telegramChatId?: string;
}

export interface VoiceStatusResponse {
  ok?: boolean;
  ready: boolean;
  engine: string;
  pythonPath?: string;
  cliPath?: string;
  hasOpenAiFallback: boolean;
}

export interface VoiceTranscribeResponse {
  ok: boolean;
  text: string;
  engine: string;
  durationMs: number;
  error?: string;
}

export interface VoicePolishResponse {
  ok: boolean;
  text: string;
  rawText: string;
  polished: boolean;
  modelUsed: string | null;
  durationMs: number;
  error?: string;
}

export interface ReleaseManifest {
  version: string;
  downloadUrl: string;
  assetName?: string;
  assetSize?: number;
  htmlUrl?: string;
  sha256?: string;
  notes?: string;
  publishedAt?: string;
}

export type UpdaterDownloadPhase = "idle" | "downloading" | "verifying" | "ready" | "error";

export interface UpdaterDownloadState {
  ok?: boolean;
  phase: UpdaterDownloadPhase;
  version?: string;
  assetName?: string;
  filePath?: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  sha256Verified?: boolean;
  sha256?: string;
  error?: string;
}

export interface UpdaterStatusResponse {
  ok: boolean;
  currentVersion: string;
  channel: string;
  githubRepo: string;
  updateUrl: string | null;
  activeBundle: {
    version: string;
    bundleDir: string;
    appliedAt: number;
    sourceUrl?: string;
    sha256?: string;
  } | null;
  installedVersions: string[];
  lastCheckedAt: number | null;
  latestRelease: ReleaseManifest | null;
  updateAvailable: boolean;
  downloadState?: UpdaterDownloadState;
}

export type UpdaterStatus = UpdaterStatusResponse;

export interface UpdaterCheckResponse {
  ok: boolean;
  currentVersion: string;
  githubRepo?: string;
  updateAvailable: boolean;
  latestRelease: ReleaseManifest | null;
  checkedAt: number;
  offline?: boolean;
  message?: string;
  error?: string;
}

export interface UpdaterOpenInstallerResponse {
  ok: boolean;
  filePath?: string;
  revealed?: boolean;
  error?: string;
}

export interface UpdaterInstallRestartResponse {
  ok: boolean;
  message?: string;
  error?: string;
}

export interface UpdaterApplyResponse {
  ok: boolean;
  version?: string;
  bundleDir?: string;
  sha256?: string;
  restartRequired?: boolean;
  message?: string;
  error?: string;
}

export interface DocArchiveEntry {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  compressedSize: number;
  modifiedAt?: string | number | null;
}

export interface DocArchiveListResponse {
  ok: boolean;
  fileName?: string;
  totalFiles?: number;
  totalBytes?: number;
  entries?: DocArchiveEntry[];
  error?: string;
}

export interface BatchDocsResponse {
  ok: boolean;
  updated?: number;
  deleted?: number;
  error?: string;
}

export interface RemoteDebugExecResponse {
  ok: boolean;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  durationMs?: number;
  cwd?: string;
  pendingApproval?: boolean;
  approvalId?: string;
  error?: string;
  code?: string;
}

export interface RemoteDebugProcessItem {
  pid: number;
  name?: string;
  command?: string;
  botId?: string | null;
  botName?: string | null;
  elapsedMs?: number;
  status?: string;
  cpu?: string;
  mem?: string;
}

export interface RemoteDebugLogsResponse {
  ok: boolean;
  serverStatus?: {
    online?: boolean;
    uptimeSec?: number;
    version?: string;
    p2pOnline?: boolean;
    outboxCount?: number;
    activeBots?: number;
    port?: number;
    nodeId?: string;
  };
  outboxCount?: number;
  logs: string[];
  pendingApproval?: boolean;
  approvalId?: string;
  error?: string;
  code?: string;
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export function normalizeNodeId(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/^iroh:\/\//i, "")
    .split(/[?#]/)[0]!
    .trim()
    .toLowerCase();
}

async function reqJson<T = unknown>(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T | null }> {
  try {
    const res = await fetch(`${API_ORIGIN}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, data: text ? (JSON.parse(text) as T) : null };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

export const desktopApi = {
  async completeOnboarding(payload: { myName: string; assistant: { name: string; avatarShape: string; avatarColor: string } }) {
    const res = await reqJson<{ ok: boolean; error?: string; threadId?: string }>("/api/onboarding", { method: "POST", body: JSON.stringify(payload) });
    return res.data ?? { ok: false, error: "连不上本机服务" };
  },
  async fetchBootstrap(): Promise<AppBootstrapSnapshot | null> {
    const res = await reqJson<AppBootstrapSnapshot>("/api/bootstrap");
    return res.ok ? res.data : null;
  },

  async fetchLiteSnapshot(): Promise<LiteBootstrapSnapshot | null> {
    const res = await reqJson<LiteBootstrapSnapshot>("/api/snapshot/lite");
    return res.ok ? res.data : null;
  },

  async fetchThreadMessagesPage(
    threadId: string,
    opts?: { limit?: number; before?: string | null },
  ): Promise<ThreadMessagesPage | null> {
    if (!threadId) return null;
    const limit = clampLimit(opts?.limit);
    const params = new URLSearchParams({ limit: String(limit) });
    const before = opts?.before?.trim();
    if (before) params.set("before", before);
    const res = await reqJson<ThreadMessagesPage>(
      `/api/threads/${encodeURIComponent(threadId)}/messages?${params.toString()}`,
    );
    if (!res.ok || !res.data || res.data.ok === false || !Array.isArray(res.data.messages)) {
      return null;
    }
    return {
      ok: true,
      threadId: res.data.threadId ?? threadId,
      count: typeof res.data.count === "number" ? res.data.count : res.data.messages.length,
      messages: res.data.messages,
      hasMore: Boolean(res.data.hasMore),
      nextBefore: typeof res.data.nextBefore === "string" ? res.data.nextBefore : null,
      limit: typeof res.data.limit === "number" ? res.data.limit : limit,
    };
  },

  async fetchInboxItem(itemId: string): Promise<InboxItem | null> {
    if (!itemId) return null;
    const res = await reqJson<{ ok?: boolean; item?: InboxItem; error?: string }>(
      `/api/inbox/${encodeURIComponent(itemId)}`,
    );
    return res.ok && res.data?.ok !== false && res.data?.item ? res.data.item : null;
  },

  async fetchMiniAppById(id: string): Promise<MiniAppItem | null> {
    if (!id || id === "sdk.js") return null;
    const res = await reqJson<{ ok?: boolean; app?: MiniAppItem; error?: string }>(
      `/api/mini-apps/${encodeURIComponent(id)}`,
    );
    return res.ok && res.data?.ok !== false && res.data?.app ? res.data.app : null;
  },

  async fetchSkillById(skillId: string): Promise<SkillItem | null> {
    if (!skillId) return null;
    const res = await reqJson<{
      ok?: boolean;
      skill?: SkillItem;
      id?: string;
      name?: string;
      slug?: string;
      description?: string;
      contentMd?: string;
      error?: string;
    }>(`/api/skills/${encodeURIComponent(skillId)}`);
    if (!res.ok || !res.data || res.data.ok === false) return null;
    if (res.data.skill) return res.data.skill;
    if (res.data.id) {
      return {
        id: res.data.id,
        name: res.data.name ?? "",
        slug: res.data.slug ?? "",
        description: res.data.description ?? "",
        contentMd: res.data.contentMd ?? "",
      } as SkillItem;
    }
    return null;
  },

  async fetchBotById(botId: string): Promise<Bot | null> {
    if (!botId) return null;
    const res = await reqJson<{ ok?: boolean; bot?: Bot; error?: string }>(
      `/api/bots/${encodeURIComponent(botId)}`,
    );
    return res.ok && res.data?.ok !== false && res.data?.bot ? res.data.bot : null;
  },

  subscribeEvents(onEvent: (ev: ServerEvent) => void, onStatus?: (connected: boolean) => void): () => void {
    const es = new EventSource(`${API_ORIGIN}/api/events`);
    es.onopen = () => onStatus?.(true);
    es.onerror = () => onStatus?.(false);
    const handleRaw = (raw: string) => {
      try {
        const parsed = JSON.parse(raw) as ServerEvent;
        if (parsed && typeof parsed === "object" && "type" in parsed) onEvent(parsed);
      } catch {
        // heartbeat
      }
    };
    es.onmessage = (e) => handleRaw(e.data);
    for (const evtName of [
      "ready",
      "snapshot_updated",
      "message_created",
      "message_updated",
      "message",
      "stream_delta",
      "stream_done",
      "process_log",
      "mini_app_dom_cmd",
      "thread_read_receipt",
    ]) {
      es.addEventListener(evtName, (e) => handleRaw((e as MessageEvent<string>).data));
    }
    return () => es.close();
  },

  async sendMessage(payload: {
    clientMsgId?: string;
    threadId: string;
    text: string;
    replyToId?: string | null;
    attachments?: ChatAttachment[];
    contextCapsule?: FileContextCapsule | null;
    contextCapsules?: EditorSelectionCapsule[] | null;
    kind?: "text" | "skill_share";
    skillShare?: SkillSharePayload | null;
    workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
    workflowTopMode?: WorkflowTopMode;
    targetBotId?: string;
    recipientRouting?: GroupRecipientRouting;
    discussion?: DiscussionChannelState | null;
    permissionMode?: "discuss" | "review_each" | "default" | "full_auto" | "approval";
    rhythmId?: string | null;
    designFirst?: RhythmDesignFirst;
    loopEnabled?: boolean;
    loopMaxRounds?: number | null;
  }): Promise<boolean> {
    let res = await reqJson(`/api/threads/${encodeURIComponent(payload.threadId)}/messages`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!res.ok) res = await reqJson("/api/messages", { method: "POST", body: JSON.stringify(payload) });
    return res.ok;
  },

  async uploadAttachment(payload: {
    name: string;
    mimeType: string;
    sizeBytes?: number;
    dataBase64?: string;
    sourcePath?: string;
    /** upload FOR this doc: the server records the provenance (used to authorize inlining in bot renders) */
    docId?: string;
  }): Promise<ChatAttachment | null> {
    const res = await reqJson<{ ok?: boolean; attachment?: ChatAttachment } & ChatAttachment>("/api/attachments", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!res.ok || !res.data) return null;
    return res.data.attachment ?? res.data;
  },

  deleteMessage: (threadId: string, messageId: string) =>
    reqJson(`/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}`, {
      method: "DELETE",
    }).then((r) => r.ok),

  retryOrEditMessage: (threadId: string, messageId: string, text?: string) =>
    reqJson(`/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/retry`, {
      method: "POST",
      body: JSON.stringify(text !== undefined ? { text } : {}),
    }).then((r) => r.ok),

  continueBotMessage: (
    threadId: string,
    messageId: string,
    botId?: string,
    opts?: { reuseMessageId?: string; resumeMode?: "foreground" | "background" },
  ) =>
    reqJson<{ ok?: boolean; error?: string }>(
      `/api/threads/${encodeURIComponent(threadId)}/continue`,
      {
        method: "POST",
        body: JSON.stringify({
          messageId,
          botId,
          ...(opts?.reuseMessageId ? { reuseMessageId: opts.reuseMessageId } : {}),
          ...(opts?.resumeMode ? { resumeMode: opts.resumeMode } : {}),
        }),
      },
    ).then((r) => Boolean(r.ok && (r.data?.ok ?? true))),

  clearOrCompactThread: (threadId: string, mode: "clear" | "compact") =>
    reqJson(`/api/threads/${encodeURIComponent(threadId)}/${mode}`, {
      method: "POST",
      body: "{}",
    }).then((r) => r.ok),

  async syncAaScoreboard(aaApiKey?: string): Promise<{
    ok: boolean;
    models?: ModelBenchmarkEntry[];
    updatedAt?: string;
    source?: string;
    version?: string;
    hasApiKey?: boolean;
    error?: string;
  }> {
    const res = await reqJson<{
      ok: boolean;
      models?: ModelBenchmarkEntry[];
      updatedAt?: string;
      source?: string;
      version?: string;
      hasApiKey?: boolean;
      error?: string;
    }>("/api/model-lab/sync-aa", {
      method: "POST",
      body: JSON.stringify(aaApiKey !== undefined ? { aaApiKey } : {}),
    });
    return res.data ?? { ok: false };
  },

  saveAaApiKey: (aaApiKey: string) =>
    reqJson<{ ok: boolean; hasApiKey?: boolean }>("/api/model-lab/aa-key", {
      method: "POST",
      body: JSON.stringify({ aaApiKey }),
    }).then((r) => r.ok),

  saveModuleRouting: (moduleRouting: ModuleRoutingRule[]) =>
    reqJson("/api/model-lab/routing", {
      method: "POST",
      body: JSON.stringify({ moduleRouting }),
    }).then((r) => r.ok),

  async createEphemeralThread(
    botId?: string,
  ): Promise<{ ok: boolean; thread?: ThreadSummary; threadId?: string; error?: string }> {
    const res = await reqJson<{
      ok?: boolean;
      thread?: ThreadSummary;
      threadId?: string;
      error?: string;
    }>("/api/threads/ephemeral", {
      method: "POST",
      body: JSON.stringify(botId ? { botId } : {}),
    });
    const thread = res.data?.thread;
    const threadId = res.data?.threadId ?? thread?.id;
    return {
      ok: Boolean(res.ok && res.data?.ok !== false && threadId),
      thread,
      threadId,
      error: res.data?.error ?? (!res.ok ? `创建临时只读会话失败 (HTTP ${res.status})` : undefined),
    };
  },

  async deleteEphemeralThread(threadId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/threads/ephemeral/${encodeURIComponent(threadId)}`,
      {
        method: "DELETE",
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `销毁临时只读会话失败 (HTTP ${res.status})` : undefined),
    };
  },

  patchThread: (
    threadId: string,
    patch: {
      pinned?: boolean;
      hidden?: boolean;
      unreadCount?: number;
      markRead?: boolean;
      loopEnabled?: boolean;
      loopMaxRounds?: number | null;
    },
  ) =>
    reqJson(`/api/threads/${encodeURIComponent(threadId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  async controlThreadLoop(
    threadId: string,
    action: "pause" | "resume" | "stop",
  ): Promise<{ ok: boolean; loopState?: LoopRunState | null; error?: string }> {
    const res = await reqJson<{ ok?: boolean; loopState?: LoopRunState | null; error?: string }>(
      `/api/threads/${encodeURIComponent(threadId)}/loop/control`,
      {
        method: "POST",
        body: JSON.stringify({ action }),
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      loopState: res.data?.loopState,
      error: res.data?.error,
    };
  },

  async greenlightThread(
    threadId: string,
    payload?: { botId?: string; botName?: string; messageId?: string },
  ): Promise<{ ok: boolean; discussionState?: DiscussionChannelState | null; error?: string }> {
    const res = await reqJson<{
      ok?: boolean;
      discussionState?: DiscussionChannelState | null;
      error?: string;
    }>(`/api/threads/${encodeURIComponent(threadId)}/greenlight`, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      discussionState: res.data?.discussionState,
      error: res.data?.error ?? (!res.ok ? `放行执行失败 (HTTP ${res.status})` : undefined),
    };
  },

  async fireWakeup(wakeupId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/wakeups/${encodeURIComponent(wakeupId)}/fire`,
      {
        method: "POST",
        body: "{}",
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      error: res.data?.error,
    };
  },

  async cancelWakeup(wakeupId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/wakeups/${encodeURIComponent(wakeupId)}`,
      {
        method: "DELETE",
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      error: res.data?.error,
    };
  },

  markThreadRead: (threadId: string, lastReadMessageId?: string | null) =>
    reqJson<{ ok?: boolean; thread?: ThreadSummary; receipt?: ThreadReadReceipt }>(
      `/api/threads/${encodeURIComponent(threadId)}/read`,
      {
        method: "POST",
        body: JSON.stringify(
          lastReadMessageId !== undefined ? { lastReadMessageId } : {},
        ),
      },
    ).then((r) => r.ok),

  patchMessage: (threadId: string, messageId: string, patch: { pinned?: boolean; text?: string }) =>
    reqJson(`/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }).then((r) => r.ok),

  toggleMessageReaction: (threadId: string, msgId: string, emoji: string) =>
    reqJson(`/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(msgId)}/reactions`, {
      method: "POST",
      body: JSON.stringify({ emoji }),
    }).then((r) => r.ok),

  resolveActionCard: (cardId: string, decision: Exclude<ActionCardPayload["status"], "pending">) =>
    reqJson(`/api/action-cards/${encodeURIComponent(cardId)}/resolve`, {
      method: "POST",
      body: JSON.stringify({ decision, status: decision }),
    }).then((r) => r.ok),

  async resolveEmailCard(
    cardId: string,
    payload: {
      action: "send" | "cancel";
      approved: boolean;
      to?: string;
      cc?: string;
      subject?: string;
      body?: string;
      attachments?: string[];
      accountId?: string;
    },
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/cards/${encodeURIComponent(cardId)}/resolve-email`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `操作失败 (HTTP ${res.status})` : undefined),
    };
  },

  async submitLoginChallengeCard(
    cardId: string,
    payload: {
      action: "submit" | "fetch_email_otp" | "cancel";
      credentials?: Record<string, string>;
      authorizeEmailOtp?: boolean;
    },
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/cards/${encodeURIComponent(cardId)}/submit-login`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `登录提交失败 (HTTP ${res.status})` : undefined),
    };
  },

  async patchTaskCard(
    taskLineId: string,
    patch: Partial<LiveTaskCardPayload>,
  ): Promise<{ ok: boolean; card?: LiveTaskCardPayload; error?: string }> {
    const res = await reqJson<{ ok?: boolean; card?: LiveTaskCardPayload; error?: string }>(
      `/api/task-cards/${encodeURIComponent(taskLineId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      card: res.data?.card,
      error: res.data?.error,
    };
  },

  async approveTaskCard(
    taskLineId: string,
  ): Promise<{ ok: boolean; card?: LiveTaskCardPayload; error?: string }> {
    const res = await reqJson<{ ok?: boolean; card?: LiveTaskCardPayload; error?: string }>(
      `/api/task-cards/${encodeURIComponent(taskLineId)}/approve`,
      {
        method: "POST",
        body: "{}",
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      card: res.data?.card,
      error: res.data?.error,
    };
  },

  async cancelTaskCard(taskLineId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/task-cards/${encodeURIComponent(taskLineId)}/cancel`,
      {
        method: "POST",
        body: "{}",
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      error: res.data?.error,
    };
  },

  async startProposedWorkflow(
    taskLineId: string,
  ): Promise<{ ok: boolean; card?: LiveTaskCardPayload; error?: string }> {
    const res = await reqJson<{ ok?: boolean; card?: LiveTaskCardPayload; error?: string }>(
      `/api/workflows/proposed/${encodeURIComponent(taskLineId)}/start`,
      {
        method: "POST",
        body: "{}",
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      card: res.data?.card,
      error: res.data?.error ?? (!res.ok ? `启动工作流失败 (HTTP ${res.status})` : undefined),
    };
  },

  async patchProposedWorkflow(
    taskLineId: string,
    patch: Record<string, unknown>,
  ): Promise<{ ok: boolean; card?: LiveTaskCardPayload; error?: string }> {
    const res = await reqJson<{ ok?: boolean; card?: LiveTaskCardPayload; error?: string }>(
      `/api/workflows/proposed/${encodeURIComponent(taskLineId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      card: res.data?.card,
      error: res.data?.error ?? (!res.ok ? `保存工作流失败 (HTTP ${res.status})` : undefined),
    };
  },

  async resolveWorkflowGate(
    taskLineId: string,
    payload: { decision: "approve" | "rework"; feedback?: string },
  ): Promise<{ ok: boolean; card?: LiveTaskCardPayload; error?: string }> {
    const res = await reqJson<{
      ok?: boolean;
      card?: LiveTaskCardPayload;
      liveTaskCard?: LiveTaskCardPayload;
      error?: string;
    }>(`/api/workflows/${encodeURIComponent(taskLineId)}/resolve-gate`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      card: res.data?.card ?? res.data?.liveTaskCard,
      error:
        res.data?.error ??
        (!res.ok ? `处理工作流审批失败 (HTTP ${res.status})` : undefined),
    };
  },

  async rewriteTaskCardPrompt(
    taskLineId: string,
    body: { draft: string; context?: string; botId?: string },
  ): Promise<{ ok: boolean; rewritten?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; rewritten?: string; error?: string }>(
      `/api/task-cards/${encodeURIComponent(taskLineId)}/rewrite-prompt`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      rewritten: res.data?.rewritten,
      error: res.data?.error,
    };
  },

  async adoptBlindResult(
    taskLineId: string,
    workerId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/task-cards/${encodeURIComponent(taskLineId)}/adopt-blind`,
      {
        method: "POST",
        body: JSON.stringify({ workerId }),
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      error: res.data?.error,
    };
  },

  /** Atomic per-hunk resolve of a LOCAL file review (server compares the disk, merges, writes, settles). */
  async resolveLocalReview(
    reviewId: string,
    rejectHunkIds: string[],
    expectedSha256?: string,
  ): Promise<{ ok: true; decision: "accepted" | "reverted"; text: string } | { ok: false; code: string }> {
    const res = await reqJson(`/api/reviews/${encodeURIComponent(reviewId)}/resolve-local`, {
      method: "POST",
      body: JSON.stringify({ rejectHunkIds, ...(expectedSha256 ? { expectedSha256 } : {}) }),
    });
    const data = (res.data ?? {}) as { ok?: boolean; decision?: "accepted" | "reverted"; text?: string; code?: string };
    if (res.ok && data.ok && data.decision) return { ok: true, decision: data.decision, text: typeof data.text === "string" ? data.text : "" };
    return { ok: false, code: data.code ?? (res.status === 409 ? "DIFF_STALE" : "REQUEST_FAILED") };
  },

  async resolveReview(reviewId: string, decision: "accepted" | "reverted"): Promise<boolean> {
    const res = await reqJson(`/api/reviews/${encodeURIComponent(reviewId)}/resolve`, {
      method: "POST",
      body: JSON.stringify({ decision, status: decision, action: decision === "reverted" ? "revert" : "accept" }),
    });
    return res.ok;
  },

  execProcess: (payload: { command: string; cwd?: string; threadId?: string | null; title?: string }) =>
    reqJson("/api/processes/exec", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  async controlProcess(processId: string, action: "stop" | "restart"): Promise<boolean> {
    let res = await reqJson(`/api/processes/${encodeURIComponent(processId)}/${action}`, { method: "POST", body: "{}" });
    if (!res.ok) {
      res = await reqJson(`/api/processes/${encodeURIComponent(processId)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: action === "stop" ? "stopped" : "running", action }),
      });
    }
    return res.ok;
  },

  async createGroup(payload: { name: string; projectId?: string | null; memberFriendIds: string[]; memberBotIds: string[] }) {
    const res = await reqJson<{ group?: Group; threadId?: string }>("/api/groups", { method: "POST", body: JSON.stringify(payload) });
    return { ok: res.ok, threadId: res.data?.threadId ?? res.data?.group?.threadId };
  },

  patchGroup: (groupId: string, patch: Partial<Group> & { approvalPolicy?: ApprovalReleasePolicy }) =>
    reqJson(`/api/groups/${encodeURIComponent(groupId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  updateGroup: (groupId: string, patch: Partial<Group> & { approvalPolicy?: ApprovalReleasePolicy }) =>
    reqJson(`/api/groups/${encodeURIComponent(groupId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  updateGroupProject: (groupId: string, projectId: string | null) =>
    reqJson(`/api/groups/${encodeURIComponent(groupId)}`, {
      method: "PATCH",
      body: JSON.stringify({ projectId }),
    }).then((r) => r.ok),

  patchGroupSharedScreen: (
    groupId: string,
    payload: {
      activeKind: SharedScreenKind | null;
      computerUseEnabled?: boolean;
      browserUrl?: string | null;
      miniAppId?: string | null;
      openedBy?: string | null;
    },
  ) =>
    reqJson<{ ok?: boolean; sharedScreen?: GroupSharedScreenState | null }>(
      `/api/groups/${encodeURIComponent(groupId)}/shared-screen`,
      { method: "PATCH", body: JSON.stringify(payload) },
    ),

  deleteGroup: (groupId: string) =>
    reqJson(`/api/groups/${encodeURIComponent(groupId)}`, { method: "DELETE" }).then((r) => r.ok),

  async leaveGroup(groupId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/groups/${encodeURIComponent(groupId)}/leave`,
      { method: "POST", body: "{}" },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `退出群聊失败 (HTTP ${res.status})` : undefined),
    };
  },

  addFriend: (payload: {
    name: string;
    irohNodeId: string;
    note?: string;
    greeting?: string;
    avatarUrl?: string | null;
    bio?: string;
  }) => reqJson("/api/friends", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  deleteFriend: (friendId: string) =>
    reqJson(`/api/friends/${encodeURIComponent(friendId)}`, { method: "DELETE" }).then((r) => r.ok),

  async lookupPeerProfile(nodeId: string): Promise<PeerProfileLookupResult> {
    const res = await reqJson<PeerProfileLookupResult>("/api/p2p/profile/lookup", {
      method: "POST",
      body: JSON.stringify({ nodeId }),
    });
    if (res.data) return res.data;
    return { ok: false, online: false, error: res.status ? `查询失败 (HTTP ${res.status})` : "无法连接本机服务" };
  },

  async getMyFriendCard(): Promise<MyFriendCardClient | null> {
    const res = await reqJson<MyFriendCardClient>("/api/p2p/my-card");
    return res.ok && res.data?.ok ? res.data : null;
  },

  async updateMyProfile(payload: UpdateMyProfilePayload): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>("/api/me", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    return { ok: Boolean(res.ok && (res.data?.ok ?? true)), error: res.data?.error };
  },

  async respondInboxItem(
    id: string,
    action: "accept" | "ignore" | "read",
  ): Promise<{ ok: boolean; threadId?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; threadId?: string; error?: string }>(
      `/api/inbox/${encodeURIComponent(id)}/respond`,
      {
        method: "POST",
        body: JSON.stringify({ action }),
      },
    );
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      threadId: res.data?.threadId,
      error: res.data?.error,
    };
  },

  markAllInboxRead: () =>
    reqJson<{ ok?: boolean }>("/api/inbox/mark-all-read", {
      method: "POST",
      body: "{}",
    }).then((r) => r.ok),

  pickMessageForBot: (threadId: string, messageId: string, botId: string) =>
    reqJson<{ ok?: boolean }>(
      `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/pick`,
      {
        method: "POST",
        body: JSON.stringify({ botId }),
      },
    ).then((r) => r.ok),

  createProject: (payload: {
    name: string;
    description: string;
    sharedMarkdown?: string;
    memberFriendIds?: string[];
    memberBotIds?: string[];
    contentPolicy?: Partial<Project["contentPolicy"]>;
  }) => reqJson("/api/projects", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  patchProject: (projectId: string, patch: Partial<Project>) =>
    reqJson(`/api/projects/${encodeURIComponent(projectId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  updateProject: (projectId: string, patch: Partial<Project>) =>
    reqJson(`/api/projects/${encodeURIComponent(projectId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  deleteProject: (projectId: string) =>
    reqJson(`/api/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" }).then((r) => r.ok),

  createBot: (payload: Partial<Bot> & { name: string; title: string }) =>
    reqJson("/api/bots", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  async patchBot(
    botId: string,
    patch: Partial<Bot>,
  ): Promise<{ ok: boolean; bot?: Bot; error?: string }> {
    const res = await reqJson<{ ok?: boolean; bot?: Bot; error?: string }>(
      `/api/bots/${encodeURIComponent(botId)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      bot: res.data?.bot,
      error: res.data?.error,
    };
  },

  deleteBot: (botId: string) =>
    reqJson(`/api/bots/${encodeURIComponent(botId)}`, { method: "DELETE" }).then((r) => r.ok),

  async createDoc(
    payload: Omit<Partial<DocItem>, "kind" | "category" | "parentId"> & {
      title: string;
      kind: DocItem["kind"] | "file" | "folder";
      category?: string | null;
      parentId?: string | null;
      dataBase64?: string;
      fileName?: string;
      fileUrl?: string | null;
      fileAttachmentId?: string | null;
      fileSizeBytes?: number | null;
      fileMime?: string | null;
    },
  ): Promise<DocItem | null> {
    const res = await reqJson<{ doc?: DocItem } & DocItem>("/api/docs", { method: "POST", body: JSON.stringify(payload) });
    return res.ok && res.data ? (res.data.doc ?? res.data) : null;
  },

  async listDocArchive(docId: string): Promise<DocArchiveListResponse> {
    const res = await reqJson<DocArchiveListResponse>(
      `/api/docs/${encodeURIComponent(docId)}/archive`,
    );
    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.data?.error ?? (res.status ? `读取压缩包失败 (HTTP ${res.status})` : "无法连接本机服务"),
      };
    }
    return res.data;
  },

  buildDocArchiveEntryUrl(docId: string, entryPath: string, download?: boolean): string {
    return `${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/archive/entry?path=${encodeURIComponent(entryPath)}${download ? "&download=1" : ""}`;
  },

  async batchDocs(payload: {
    ids: string[];
    action: "move_category" | "move_folder" | "delete";
    category?: string | null;
    parentId?: string | null;
    deleteChildren?: boolean;
  }): Promise<BatchDocsResponse> {
    const res = await reqJson<BatchDocsResponse>("/api/docs/batch", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.data?.error ?? (res.status ? `批量操作失败 (HTTP ${res.status})` : "无法连接本机服务"),
      };
    }
    return res.data;
  },

  patchDoc: (
    docId: string,
    patch: Omit<Partial<DocItem>, "category" | "parentId"> & {
      category?: string | null;
      parentId?: string | null;
    },
  ) =>
    reqJson(`/api/docs/${encodeURIComponent(docId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  /** sheet save carrying its base (per-cell patch or full workbook + base fingerprint): full answer, incl. 409 */
  patchSheet: (docId: string, save: Record<string, unknown>) =>
    reqJson<{ ok?: boolean; code?: string; status?: string; reason?: string; error?: string; conflicts?: string[]; doc?: { sheets?: import("@3pace/shared").SheetTab[] } }>(
      `/api/docs/${encodeURIComponent(docId)}`,
      { method: "PATCH", body: JSON.stringify(save) },
    ).then((r) => ({ status: r.status, data: r.data })),

  updateDoc: (
    docId: string,
    patch: Omit<Partial<DocItem>, "category" | "parentId"> & {
      category?: string | null;
      parentId?: string | null;
    },
  ) =>
    reqJson(`/api/docs/${encodeURIComponent(docId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  async addDocCategory(name: string): Promise<string[] | null> {
    const res = await reqJson<{ ok?: boolean; categories?: string[]; docCategories?: string[] } | string[]>(
      "/api/doc-categories",
      {
        method: "POST",
        body: JSON.stringify({ name }),
      },
    );
    if (!res.ok || !res.data) return null;
    if (Array.isArray(res.data)) return res.data;
    return res.data.categories ?? res.data.docCategories ?? null;
  },

  async deleteDocCategory(name: string): Promise<string[] | null> {
    const res = await reqJson<{ ok?: boolean; categories?: string[]; docCategories?: string[] } | string[]>(
      `/api/doc-categories/${encodeURIComponent(name)}`,
      {
        method: "DELETE",
      },
    );
    if (!res.ok || !res.data) return null;
    if (Array.isArray(res.data)) return res.data;
    return res.data.categories ?? res.data.docCategories ?? null;
  },

  deleteDoc: (docId: string, opts?: { deleteChildren?: boolean }) => {
    const qs = opts?.deleteChildren ? "?deleteChildren=true" : "";
    return reqJson(`/api/docs/${encodeURIComponent(docId)}${qs}`, {
      method: "DELETE",
      ...(opts?.deleteChildren !== undefined
        ? { body: JSON.stringify({ deleteChildren: opts.deleteChildren }) }
        : {}),
    }).then((r) => r.ok);
  },

  async fetchFolderTree(folderId: string): Promise<LocalFileNode[]> {
    const res = await reqJson<{ tree?: LocalFileNode[]; nodes?: LocalFileNode[] } | LocalFileNode[]>(
      `/api/folders/${encodeURIComponent(folderId)}/tree`,
    );
    if (!res.ok || !res.data) return [];
    return Array.isArray(res.data) ? res.data : (res.data.tree ?? res.data.nodes ?? []);
  },

  /** One level of a mounted folder (direct children; sub directories come back unexpanded). Throws on failure. */
  async fetchFolderLevel(folderId: string, relativePath: string): Promise<LocalFileNode[]> {
    const res = await reqJson<{ tree?: LocalFileNode[]; nodes?: LocalFileNode[]; message?: string; error?: string }>(
      `/api/folders/${encodeURIComponent(folderId)}/tree?path=${encodeURIComponent(relativePath)}`,
    );
    if (!res.ok || !res.data) throw new Error(res.data?.message ?? res.data?.error ?? "读取文件夹失败");
    return res.data.tree ?? res.data.nodes ?? [];
  },

  async fetchFolderFile(folderId: string, relativePath: string): Promise<string> {
    const qs = new URLSearchParams({ path: relativePath });
    const res = await reqJson<{ content?: string }>(`/api/folders/${encodeURIComponent(folderId)}/file?${qs}`);
    return res.data?.content ?? "";
  },

  saveFolderFile: (folderId: string, relativePath: string, content: string) =>
    reqJson(`/api/folders/${encodeURIComponent(folderId)}/file`, {
      method: "PUT",
      body: JSON.stringify({ path: relativePath, content }),
    }).then((r) => r.ok),

  async renameFolderFile(
    folderId: string,
    oldPath: string,
    newPath: string,
  ): Promise<{ ok: boolean; from?: string; to?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; from?: string; to?: string; error?: string }>(
      `/api/folders/${encodeURIComponent(folderId)}/rename`,
      {
        method: "POST",
        body: JSON.stringify({ oldPath, newPath, fromPath: oldPath, toPath: newPath }),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      from: res.data?.from,
      to: res.data?.to,
      error: res.data?.error ?? (!res.ok ? `重命名失败 (HTTP ${res.status})` : undefined),
    };
  },

  async deleteFolderFile(
    folderId: string,
    relativePath: string,
  ): Promise<{ ok: boolean; deletedPath?: string; error?: string }> {
    const qs = new URLSearchParams({ path: relativePath });
    const res = await reqJson<{ ok?: boolean; deletedPath?: string; error?: string }>(
      `/api/folders/${encodeURIComponent(folderId)}/file?${qs.toString()}`,
      {
        method: "DELETE",
        body: JSON.stringify({ path: relativePath }),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      deletedPath: res.data?.deletedPath,
      error: res.data?.error ?? (!res.ok ? `删除失败 (HTTP ${res.status})` : undefined),
    };
  },

  async mountFolder(payload: { name: string; rootPath: string; projectId?: string | null }): Promise<boolean> {
    const res = await reqJson("/api/folders", { method: "POST", body: JSON.stringify(payload) });
    return res.ok;
  },

  async unmountFolder(folderId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/folders/${encodeURIComponent(folderId)}`,
      { method: "DELETE" },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error:
        res.data?.error ??
        (!res.ok
          ? res.status === 0
            ? "取消挂载失败，无法连接本机服务"
            : `取消挂载失败 (HTTP ${res.status})`
          : undefined),
    };
  },

  createMiniApp: (payload: Partial<MiniAppItem> & { name: string; kind: "url" | "html" }) =>
    reqJson("/api/mini-apps", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  patchMiniApp: (appId: string, patch: Partial<MiniAppItem>) =>
    reqJson(`/api/mini-apps/${encodeURIComponent(appId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  deleteMiniApp: (appId: string) =>
    reqJson(`/api/mini-apps/${encodeURIComponent(appId)}`, { method: "DELETE" }).then((r) => r.ok),

  async listStoreCatalog(): Promise<{ ok: boolean; apps: StoreCatalogApp[] }> {
    const res = await reqJson<{ ok?: boolean; apps?: StoreCatalogApp[] }>("/api/store/catalog");
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      apps: Array.isArray(res.data?.apps) ? res.data.apps : [],
    };
  },

  async installStoreApp(
    slug: string,
    pinToNav?: boolean,
  ): Promise<{ ok: boolean; app?: MiniAppItem; error?: string }> {
    const res = await reqJson<{ ok?: boolean; app?: MiniAppItem; error?: string }>("/api/store/install", {
      method: "POST",
      body: JSON.stringify({ slug, ...(typeof pinToNav === "boolean" ? { pinToNav } : {}) }),
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      app: res.data?.app,
      error: res.data?.error ?? (!res.ok ? `安装小程序失败 (HTTP ${res.status})` : undefined),
    };
  },

  async launchMiniApp(
    appId: string,
    opts?: { command?: string; cwd?: string },
  ): Promise<{
    ok: boolean;
    appId?: string;
    processId?: string;
    status?: string;
    pid?: number | null;
    url?: string | null;
    output?: string;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      appId?: string;
      processId?: string;
      status?: string;
      pid?: number | null;
      url?: string | null;
      output?: string;
      error?: string;
    }>(`/api/mini-apps/${encodeURIComponent(appId)}/launch`, {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      appId: res.data?.appId,
      processId: res.data?.processId,
      status: res.data?.status,
      pid: res.data?.pid ?? null,
      url: res.data?.url ?? null,
      output: res.data?.output,
      error: res.data?.error ?? (!res.ok ? `启动小程序失败 (HTTP ${res.status})` : undefined),
    };
  },

  async stopMiniApp(appId: string): Promise<{
    ok: boolean;
    appId?: string;
    processId?: string;
    status?: string;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      appId?: string;
      processId?: string;
      status?: string;
      error?: string;
    }>(`/api/mini-apps/${encodeURIComponent(appId)}/stop`, {
      method: "POST",
      body: "{}",
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      appId: res.data?.appId,
      processId: res.data?.processId,
      status: res.data?.status,
      error: res.data?.error ?? (!res.ok ? `停止小程序失败 (HTTP ${res.status})` : undefined),
    };
  },

  async fetchMiniAppFavicon(appId: string, refresh = false): Promise<{ ok: boolean; dataUrl?: string }> {
    const qs = refresh ? "?refresh=1" : "";
    const res = await reqJson<{ ok?: boolean; dataUrl?: string }>(
      `/api/mini-apps/${encodeURIComponent(appId)}/favicon${qs}`,
    );
    return { ok: Boolean(res.ok && res.data?.ok && res.data?.dataUrl), dataUrl: res.data?.dataUrl };
  },

  async resolveMiniAppFavicon(url: string, miniAppId?: string): Promise<{ ok: boolean; dataUrl?: string }> {
    const res = await reqJson<{ ok?: boolean; dataUrl?: string }>("/api/mini-apps/resolve-favicon", {
      method: "POST",
      body: JSON.stringify({ url, ...(miniAppId ? { miniAppId } : {}) }),
    });
    return { ok: Boolean(res.ok && res.data?.ok && res.data?.dataUrl), dataUrl: res.data?.dataUrl };
  },

  async runMiniAppAutomation(
    appId: string,
    autoId: string,
  ): Promise<{ ok: boolean; summary?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; summary?: string; error?: string }>(
      `/api/mini-apps/${encodeURIComponent(appId)}/automations/${encodeURIComponent(autoId)}/run`,
      { method: "POST", body: "{}" },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok),
      summary: res.data?.summary,
      error: res.data?.error,
    };
  },

  postMiniAppDomResult: (
    miniAppId: string,
    payload: { requestId: string; ok: boolean; result?: unknown; error?: string },
  ) =>
    reqJson(`/api/mini-apps/${encodeURIComponent(miniAppId)}/dom-result`, {
      method: "POST",
      body: JSON.stringify(payload),
    }).then((r) => r.ok),

  patchRoutine: (routineId: string, patch: Partial<RoutineItem>) =>
    reqJson(`/api/routines/${encodeURIComponent(routineId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  runRoutine: (routineId: string) =>
    reqJson(`/api/routines/${encodeURIComponent(routineId)}/run`, { method: "POST", body: "{}" }).then((r) => r.ok),

  createRoutine: (payload: Partial<RoutineItem> & { name: string; botId: string }) =>
    reqJson("/api/routines", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  async toggleSkill(skillId: string, installed: boolean): Promise<boolean> {
    let res = await reqJson(`/api/skills/${encodeURIComponent(skillId)}`, { method: "PATCH", body: JSON.stringify({ installed }) });
    if (!res.ok) {
      res = await reqJson(`/api/skills/${encodeURIComponent(skillId)}/install`, { method: "POST", body: JSON.stringify({ installed }) });
    }
    return res.ok;
  },

  createSkill: (payload: Partial<SkillItem> & { name: string; contentMd: string }) =>
    reqJson<{ ok?: boolean; skill?: SkillItem }>("/api/skills", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  patchSkill: (skillId: string, patch: Partial<SkillItem>) =>
    reqJson(`/api/skills/${encodeURIComponent(skillId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  deleteSkill: (skillId: string) =>
    reqJson(`/api/skills/${encodeURIComponent(skillId)}`, { method: "DELETE" }).then((r) => r.ok),

  saveThinkingPresets: (payload: {
    presets?: ThinkingModulePreset[];
    activeThinkingPresetId?: string | null;
    customThinkingCategories?: string[];
  }) =>
    reqJson("/api/thinking-presets", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  saveWorkflows: (payload: { workflows: WorkflowDefinition[] }) =>
    reqJson("/api/workflows", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  async fetchCoreWorkflows(): Promise<CoreWorkflowRhythm[]> {
    const res = await reqJson<{ ok?: boolean; coreWorkflows?: CoreWorkflowRhythm[] }>("/api/core-workflows");
    return res.data?.coreWorkflows ?? [];
  },

  saveCoreWorkflows: (coreWorkflows: CoreWorkflowRhythm[]) =>
    reqJson("/api/core-workflows", {
      method: "POST",
      body: JSON.stringify({ coreWorkflows }),
    }).then((r) => r.ok),

  async runModelLabArena(payload: {
    prompt: string;
    domain?: ScoreboardDomainId;
    skillId?: string | null;
    thinkingPresetId?: string | null;
    candidates: ModelLabCandidateInput[];
    judges?: ModelLabCandidateInput[];
  }): Promise<{
    ok: boolean;
    results: ModelLabCandidateResult[];
    judgeResults?: ModelLabJudgeResult[];
    error?: string;
  }> {
    const res = await reqJson<{
      ok: boolean;
      results: ModelLabCandidateResult[];
      judgeResults?: ModelLabJudgeResult[];
      error?: string;
    }>("/api/model-lab/arena", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return res.data ?? { ok: false, results: [], error: `请求失败 (HTTP ${res.status})` };
  },

  async fetchModelLabLeaderboard(domain?: string): Promise<{
    ok: boolean;
    entries: Array<{
      id?: string;
      model: string;
      displayName?: string;
      vendor?: string;
      engine?: string;
      elo: number;
      wins?: number;
      losses?: number;
      ties?: number;
      matches?: number;
      winRate?: number;
      avgLatencyMs?: number | null;
      domain?: string;
      delta?: number;
    }>;
  }> {
    const qs = domain && domain !== "all" && domain !== "overall"
      ? `?domain=${encodeURIComponent(domain)}`
      : "";
    const res = await reqJson<Record<string, unknown>>(`/api/model-lab/leaderboard${qs}`);
    if (!res.ok || !res.data) {
      return { ok: false, entries: [] };
    }
    const raw = res.data;
    const rawList =
      (Array.isArray(raw.entries) ? raw.entries : null) ??
      (Array.isArray(raw.leaderboard) ? raw.leaderboard : null) ??
      (Array.isArray(raw.rankings) ? raw.rankings : null) ??
      (Array.isArray(raw.models) ? raw.models : null) ??
      [];
    const entries = rawList
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => {
        const wins = Number(item.wins ?? 0) || 0;
        const losses = Number(item.losses ?? 0) || 0;
        const ties = Number(item.ties ?? 0) || 0;
        const matches = Number(item.matches ?? item.games ?? wins + losses + ties) || 0;
        const winRate =
          typeof item.winRate === "number"
            ? item.winRate
            : matches > 0
              ? Math.round(((wins + ties * 0.5) / matches) * 100)
              : 0;
        return {
          id: typeof item.id === "string" ? item.id : undefined,
          model: String(item.model ?? item.modelId ?? item.name ?? ""),
          displayName: typeof item.displayName === "string" ? item.displayName : (typeof item.label === "string" ? item.label : undefined),
          vendor: typeof item.vendor === "string" ? item.vendor : undefined,
          engine: typeof item.engine === "string" ? item.engine : undefined,
          elo: Number(item.elo ?? item.rating ?? item.score ?? 1500) || 1500,
          wins,
          losses,
          ties,
          matches,
          winRate,
          avgLatencyMs:
            typeof item.avgLatencyMs === "number"
              ? item.avgLatencyMs
              : typeof item.avgDurationMs === "number"
                ? item.avgDurationMs
                : null,
          domain: typeof item.domain === "string" ? item.domain : domain,
          delta: typeof item.delta === "number" ? item.delta : undefined,
        };
      })
      .filter((e) => e.model.length > 0);
    return { ok: true, entries };
  },

  async adoptModelLabRun(
    runId: string,
    payload?: {
      winnerContestantId?: string;
      winnerModel?: string;
      winnerEngine?: string;
      winnerOutput?: string;
      loserModel?: string;
      verdict?: "a" | "b" | "tie";
      reasons?: string[];
      domain?: string;
      threadId?: string | null;
    },
  ): Promise<{
    ok: boolean;
    eloDelta?: number;
    threadId?: string;
    docId?: string;
    message?: string;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      eloDelta?: number;
      delta?: number;
      threadId?: string;
      docId?: string;
      message?: string;
      error?: string;
    }>(`/api/model-lab/runs/${encodeURIComponent(runId)}/adopt`, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
    if (!res.ok) {
      return {
        ok: false,
        error: res.data?.error ?? `采纳失败 (HTTP ${res.status})`,
      };
    }
    return {
      ok: res.data?.ok !== false,
      eloDelta: res.data?.eloDelta ?? res.data?.delta,
      threadId: res.data?.threadId,
      docId: res.data?.docId,
      message: res.data?.message,
      error: res.data?.error,
    };
  },

  saveModelDomainPrefs: (prefs: ModelDomainPreferences) =>
    reqJson("/api/model-lab/domain-prefs", {
      method: "POST",
      body: JSON.stringify({ modelDomainPrefs: prefs }),
    }).then((r) => r.ok),

  async fetchModelTierRouting(): Promise<ModelTierRoutingResponse> {
    const res = await reqJson<
      | (ModelTierRoutingConfig & { ok?: boolean; error?: string })
      | {
          ok?: boolean;
          config?: ModelTierRoutingConfig | null;
          routing?: ModelTierRoutingConfig | null;
          tierRouting?: ModelTierRoutingConfig | null;
          error?: string;
        }
    >("/api/model-lab/tier-routing");
    if (!res.ok || !res.data) {
      return { ok: false, config: null, error: res.data?.error ?? `请求失败 (HTTP ${res.status})` };
    }
    const raw = res.data as Record<string, unknown>;
    const extracted =
      (raw.config as ModelTierRoutingConfig | undefined) ??
      (raw.routing as ModelTierRoutingConfig | undefined) ??
      (raw.tierRouting as ModelTierRoutingConfig | undefined) ??
      (raw.domains ? (raw as unknown as ModelTierRoutingConfig) : null);
    return {
      ok: Boolean(raw.ok ?? true) && Boolean(extracted),
      config: extracted ?? null,
      error: typeof raw.error === "string" ? raw.error : undefined,
    };
  },

  async saveModelTierRouting(config: ModelTierRoutingConfig): Promise<ModelTierRoutingResponse> {
    const res = await reqJson<
      | (ModelTierRoutingConfig & { ok?: boolean; error?: string })
      | {
          ok?: boolean;
          config?: ModelTierRoutingConfig | null;
          routing?: ModelTierRoutingConfig | null;
          tierRouting?: ModelTierRoutingConfig | null;
          error?: string;
        }
    >("/api/model-lab/tier-routing", {
      method: "PUT",
      body: JSON.stringify(config),
    });
    if (!res.ok) {
      return { ok: false, config: null, error: res.data?.error ?? `保存失败 (HTTP ${res.status})` };
    }
    const raw = (res.data ?? {}) as Record<string, unknown>;
    const extracted =
      (raw.config as ModelTierRoutingConfig | undefined) ??
      (raw.routing as ModelTierRoutingConfig | undefined) ??
      (raw.tierRouting as ModelTierRoutingConfig | undefined) ??
      (raw.domains ? (raw as unknown as ModelTierRoutingConfig) : config);
    return {
      ok: Boolean(raw.ok ?? true),
      config: extracted ?? config,
      error: typeof raw.error === "string" ? raw.error : undefined,
    };
  },

  async resetModelTierRouting(): Promise<ModelTierRoutingResponse> {
    const res = await reqJson<
      | (ModelTierRoutingConfig & { ok?: boolean; error?: string })
      | {
          ok?: boolean;
          config?: ModelTierRoutingConfig | null;
          routing?: ModelTierRoutingConfig | null;
          tierRouting?: ModelTierRoutingConfig | null;
          error?: string;
        }
    >("/api/model-lab/tier-routing/reset", {
      method: "POST",
      body: "{}",
    });
    if (!res.ok || !res.data) {
      return { ok: false, config: null, error: res.data?.error ?? `重置失败 (HTTP ${res.status})` };
    }
    const raw = res.data as Record<string, unknown>;
    const extracted =
      (raw.config as ModelTierRoutingConfig | undefined) ??
      (raw.routing as ModelTierRoutingConfig | undefined) ??
      (raw.tierRouting as ModelTierRoutingConfig | undefined) ??
      (raw.domains ? (raw as unknown as ModelTierRoutingConfig) : null);
    return {
      ok: Boolean(raw.ok ?? true) && Boolean(extracted),
      config: extracted ?? null,
      error: typeof raw.error === "string" ? raw.error : undefined,
    };
  },

  async fetchSystemPermissions(): Promise<{
    permissions: MacPermissionItem[];
    environments: RuntimeEnvironmentStatus[];
  }> {
    const res = await reqJson<{
      ok?: boolean;
      permissions?: MacPermissionItem[];
      environments?: RuntimeEnvironmentStatus[];
    }>("/api/system/permissions");
    return {
      permissions: res.data?.permissions ?? [],
      environments: res.data?.environments ?? [],
    };
  },

  async requestSystemPermission(permissionId: MacPermissionId): Promise<{
    ok: boolean;
    openedUrl?: string;
    permissions?: MacPermissionItem[];
  }> {
    const res = await reqJson<{
      ok?: boolean;
      openedUrl?: string;
      permissions?: MacPermissionItem[];
    }>("/api/system/permissions/request", {
      method: "POST",
      body: JSON.stringify({ permissionId }),
    });
    return { ok: res.ok, openedUrl: res.data?.openedUrl, permissions: res.data?.permissions };
  },

  async addEngineAccount(payload: {
    engine: AiEngineId;
    label: string;
    apiKey?: string;
    baseUrl?: string;
    defaultModel?: string;
    setDefault?: boolean;
  }): Promise<{ ok: boolean; account?: EngineAccountProfile; loginCommand?: string; error?: string }> {
    const res = await reqJson<{ ok: boolean; account?: EngineAccountProfile; loginCommand?: string; error?: string }>(
      "/api/engines/accounts",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return res.data ?? { ok: false, error: `创建账号失败 (HTTP ${res.status})` };
  },

  deleteEngineAccount: (accountId: string) =>
    reqJson(`/api/engines/accounts/${encodeURIComponent(accountId)}`, { method: "DELETE" }).then((r) => r.ok),

  async renameEngineAccount(
    accountId: string,
    label: string,
  ): Promise<{ ok: boolean; accountId?: string; label?: string; engines?: EngineAccountStatus[]; error?: string }> {
    const res = await reqJson<{
      ok?: boolean;
      accountId?: string;
      label?: string;
      engines?: EngineAccountStatus[];
      error?: string;
    }>(`/api/ai/accounts/${encodeURIComponent(accountId)}`, {
      method: "PATCH",
      body: JSON.stringify({ label }),
    });
    return {
      ok: Boolean(res.ok && (res.data?.ok ?? true)),
      accountId: res.data?.accountId,
      label: res.data?.label,
      engines: res.data?.engines,
      error: res.data?.error ?? (!res.ok ? `重命名账号失败 (HTTP ${res.status})` : undefined),
    };
  },

  async launchEngineAccountLogin(accountId: string): Promise<{ ok: boolean; command?: string; message?: string; error?: string }> {
    const res = await reqJson<{ ok: boolean; command?: string; message?: string; error?: string }>(
      `/api/engines/accounts/${encodeURIComponent(accountId)}/login`,
      { method: "POST", body: "{}" },
    );
    return res.data ?? { ok: false, error: `启动登录失败 (HTTP ${res.status})` };
  },

  setActiveEngineAccount: (engine: AiEngineId, accountId: string) =>
    reqJson("/api/engines/accounts/active", { method: "POST", body: JSON.stringify({ engine, accountId }) }).then((r) => r.ok),

  async getAccountsRiskCheck(opts?: { accountId?: string; engine?: AiEngineId; force?: boolean }): Promise<AccountsRiskCheckResponse | null> {
    const params = new URLSearchParams();
    if (opts?.accountId) params.set("accountId", opts.accountId);
    if (opts?.engine) params.set("engine", opts.engine);
    if (opts?.force) params.set("force", "1");
    const qs = params.toString() ? `?${params.toString()}` : "";
    const res = await reqJson<AccountsRiskCheckResponse>(`/api/engines/accounts/risk-check${qs}`);
    return res.ok && res.data ? res.data : null;
  },

  async runAccountsRiskCheck(opts?: { accountId?: string; engine?: AiEngineId }): Promise<AccountsRiskCheckResponse | null> {
    const res = await reqJson<AccountsRiskCheckResponse>("/api/engines/accounts/risk-check", {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    });
    return res.ok && res.data ? res.data : null;
  },

  createMcpServer: (payload: Partial<McpServerItem> & { name: string; commandOrUrl: string }) =>
    reqJson("/api/mcp-servers", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.ok),

  patchMcpServer: (serverId: string, patch: Partial<McpServerItem>) =>
    reqJson(`/api/mcp-servers/${encodeURIComponent(serverId)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.ok),

  stopThread: (threadId: string, botId?: string) =>
    reqJson(`/api/threads/${encodeURIComponent(threadId)}/stop`, {
      method: "POST",
      body: JSON.stringify(botId ? { botId } : {}),
    }).then((r) => r.ok),

  async fetchEnginesStatus(opts?: { force?: boolean }): Promise<EnginesStatusResponse | null> {
    const qs = opts?.force ? "?force=1" : "";
    const res = await reqJson<EnginesStatusResponse | EngineAccountStatus[]>(`/api/engines/status${qs}`);
    if (!res.ok || !res.data) return null;
    if (Array.isArray(res.data)) {
      return { engines: res.data };
    }
    return {
      engines: Array.isArray(res.data.engines) ? res.data.engines : [],
      defaultEngine: res.data.defaultEngine,
      telegram: res.data.telegram,
    };
  },

  async saveEngineConfig(payload: SaveEngineConfigPayload): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>("/api/engines/config", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return { ok: res.ok, error: res.data?.error };
  },

  async fetchVoiceStatus(): Promise<VoiceStatusResponse | null> {
    const res = await reqJson<VoiceStatusResponse>("/api/voice/status");
    return res.ok ? res.data : null;
  },

  async transcribeVoice(payload: { audioBase64: string; mimeType: string; language?: string }): Promise<VoiceTranscribeResponse> {
    const res = await reqJson<VoiceTranscribeResponse>("/api/voice/transcribe", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (res.data) return res.data;
    return {
      ok: false,
      text: "",
      engine: "none",
      durationMs: 0,
      error: res.status === 404 ? "语音听写接口尚未挂载" : `语音转文字请求失败 (HTTP ${res.status})`,
    };
  },

  async polishVoiceTranscript(payload: { text: string; model?: string }): Promise<VoicePolishResponse> {
    const res = await reqJson<VoicePolishResponse>("/api/voice/polish", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (res.data) return res.data;
    return {
      ok: false,
      text: payload.text,
      rawText: payload.text,
      polished: false,
      modelUsed: null,
      durationMs: 0,
      error: res.status ? `语音润色请求失败 (HTTP ${res.status})` : "连不上本机语音润色服务",
    };
  },

  async fetchUpdaterStatus(): Promise<UpdaterStatusResponse | null> {
    const res = await reqJson<UpdaterStatusResponse>("/api/updater/status");
    return res.ok ? res.data : null;
  },

  async checkForUpdates(): Promise<UpdaterCheckResponse> {
    const res = await reqJson<UpdaterCheckResponse>("/api/updater/check", {
      method: "POST",
      body: "{}",
    });
    if (res.data) return res.data;
    return {
      ok: false,
      currentVersion: "1.0.0",
      updateAvailable: false,
      latestRelease: null,
      checkedAt: Date.now(),
      offline: true,
      error: `检查更新失败 (HTTP ${res.status})`,
    };
  },

  async checkUpdater(): Promise<UpdaterCheckResponse> {
    return desktopApi.checkForUpdates();
  },

  async startUpdaterDownload(autoOpen = false): Promise<UpdaterDownloadState> {
    const res = await reqJson<UpdaterDownloadState>("/api/updater/download", {
      method: "POST",
      body: JSON.stringify({ autoOpen }),
    });
    if (res.data) return res.data;
    return {
      ok: false,
      phase: "error",
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      error: `启动下载失败 (HTTP ${res.status})`,
    };
  },

  async getUpdaterDownloadStatus(): Promise<UpdaterDownloadState | null> {
    const res = await reqJson<UpdaterDownloadState>("/api/updater/download-status");
    return res.ok ? res.data : null;
  },

  async installAndRestartUpdater(): Promise<UpdaterInstallRestartResponse> {
    const res = await reqJson<UpdaterInstallRestartResponse>("/api/updater/install-restart", {
      method: "POST",
      body: "{}",
    });
    if (res.data) return res.data;
    return { ok: false, error: `启动安装重启失败 (HTTP ${res.status})` };
  },

  async openUpdaterInstaller(reveal = false): Promise<UpdaterOpenInstallerResponse> {
    const res = await reqJson<UpdaterOpenInstallerResponse>("/api/updater/open-installer", {
      method: "POST",
      body: JSON.stringify({ reveal }),
    });
    if (res.data) return res.data;
    return { ok: false, error: `打开安装包失败 (HTTP ${res.status})` };
  },

  async applyUpdate(version?: string): Promise<UpdaterApplyResponse> {
    const res = await reqJson<UpdaterApplyResponse>("/api/updater/apply", {
      method: "POST",
      body: JSON.stringify(version ? { version } : {}),
    });
    if (res.data) return res.data;
    return { ok: false, error: `应用更新失败 (HTTP ${res.status})` };
  },

  async fetchSettings(): Promise<SettingsPayloadResponse | null> {
    const res = await reqJson<SettingsPayloadResponse>("/api/settings");
    return res.ok ? res.data : null;
  },

  async saveSettings(patch: Record<string, unknown>): Promise<{ ok: boolean; settings?: UserSettingsClient }> {
    const res = await reqJson<{ ok: boolean; settings?: UserSettingsClient }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
    return { ok: res.ok, settings: res.data?.settings };
  },

  async upsertVaultKey(name: string, value: string): Promise<{ ok: boolean; keys?: MaskedVaultKeyClient[]; error?: string }> {
    const res = await reqJson<{ ok?: boolean; keys?: MaskedVaultKeyClient[]; error?: string }>("/api/vault/keys", {
      method: "POST",
      body: JSON.stringify({ name, value }),
    });
    return { ok: res.ok, keys: res.data?.keys, error: res.data?.error };
  },

  async deleteVaultKey(id: string): Promise<{ ok: boolean; keys?: MaskedVaultKeyClient[] }> {
    const res = await reqJson<{ ok?: boolean; keys?: MaskedVaultKeyClient[] }>(`/api/vault/keys/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return { ok: res.ok, keys: res.data?.keys };
  },

  async fetchPairingInfo(): Promise<PairingInfoClient | null> {
    const res = await reqJson<PairingInfoClient>("/api/pairing/info");
    return res.ok ? res.data : null;
  },

  async fetchMobileConnect(): Promise<MobileConnectStatusClient | null> {
    const res = await reqJson<MobileConnectStatusClient>("/api/connect/mobile");
    return res.ok ? res.data : null;
  },

  async updateMobileConnectConfig(patch: {
    tunnelEnabled?: boolean;
    customDomain?: string;
    rotateToken?: boolean;
    revokeDevices?: boolean;
    requireLanAuth?: boolean;
    remoteControlEnabled?: boolean;
  }): Promise<MobileConnectStatusClient | null> {
    const res = await reqJson<MobileConnectStatusClient>("/api/connect/mobile/config", {
      method: "POST",
      body: JSON.stringify(patch),
    });
    return res.ok ? res.data : null;
  },

  async revokePairedMobileDevice(deviceId: string): Promise<{
    ok: boolean;
    revoked?: boolean;
    status?: MobileConnectStatusClient;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      revoked?: boolean;
      status?: MobileConnectStatusClient;
    }>(`/api/connect/mobile/devices/${encodeURIComponent(deviceId)}`, {
      method: "DELETE",
    });
    return {
      ok: Boolean(res.ok && res.data?.ok),
      revoked: res.data?.revoked,
      status: res.data?.status,
    };
  },

  async fetchRemoteControlStatus(): Promise<RemoteControlStatusClient | null> {
    const res = await reqJson<RemoteControlStatusClient>("/api/remote-control/status");
    return res.ok ? res.data : null;
  },

  async fetchP2pSyncStatus(): Promise<P2pSyncStatusClient | null> {
    const res = await reqJson<P2pSyncStatusClient>("/api/p2p/sync/status");
    return res.ok ? res.data : null;
  },

  async exportRedactedData(): Promise<Record<string, unknown> | null> {
    const res = await reqJson<Record<string, unknown>>("/api/export", {
      method: "POST",
      body: JSON.stringify({ includeMessages: true, includeDocs: true, includeBots: true, redactSecrets: true }),
    });
    return res.ok ? res.data : null;
  },

  async importThreePaceBackup(payload: Record<string, unknown>): Promise<ThreePaceBackupImportResult> {
    const res = await reqJson<ThreePaceBackupImportResult>("/api/data/import-backup", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!res.ok || !res.data) {
      return { ok: false, error: res.data?.error ?? `导入失败 (HTTP ${res.status})` };
    }
    return res.data;
  },

  async resetLocalData(): Promise<boolean> {
    const res = await reqJson<{ ok?: boolean }>("/api/data/reset", { method: "POST", body: "{}" });
    return res.ok;
  },

  async updateEngineAccount(
    accountId: string,
    patch: {
      engine?: AiEngineId;
      label?: string;
      renewalDay?: number | null;
      monthlyCostUsd?: number | null;
      currency?: string | null;
      billingCycle?: "monthly" | "yearly" | "payg" | null;
      quotaGuard?: AccountQuotaGuard | null;
    },
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/engines/accounts/${encodeURIComponent(accountId)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async fetchTtsVoices(): Promise<{ voices: TtsVoiceOption[]; defaultVoice: string } | null> {
    const res = await reqJson<{ ok: boolean; voices: TtsVoiceOption[]; defaultVoice: string }>("/api/voice/tts/voices");
    return res.ok && res.data ? { voices: res.data.voices, defaultVoice: res.data.defaultVoice } : null;
  },

  async synthesizeTts(payload: {
    text: string;
    voice?: string;
    rate?: number;
  }): Promise<{ ok: boolean; mimeType?: string; audioBase64?: string; voice?: string; provider?: string; error?: string }> {
    const res = await reqJson<{ ok: boolean; mimeType?: string; audioBase64?: string; voice?: string; provider?: string; error?: string }>(
      "/api/voice/tts",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return res.data ?? { ok: false, error: `TTS 合成失败 (HTTP ${res.status})` };
  },

  async fetchUsageHeatmap(opts?: {
    scope?: "all" | "3pace";
    days?: number;
    provider?: string | null;
    botId?: string | null;
  }): Promise<UsageHeatmapResponse | null> {
    const scope = opts?.scope ?? "3pace";
    const days = opts?.days ?? 182;
    const providerQuery = opts?.provider ? `&provider=${encodeURIComponent(opts.provider)}` : "";
    const botQuery = opts?.botId ? `&botId=${encodeURIComponent(opts.botId)}` : "";
    const res = await reqJson<UsageHeatmapResponse>(
      `/api/usage/heatmap?scope=${encodeURIComponent(scope)}&days=${encodeURIComponent(String(days))}${providerQuery}${botQuery}`,
    );
    return res.ok && res.data ? res.data : null;
  },

  async fetchSandboxStatus(): Promise<{
    ok: boolean;
    tier1: { mode: "worktree_ephemeral"; available: boolean; detail: string };
    tier2: { mode: "isolated_container"; available: boolean; runtime: string | null; detail: string; installGuide?: string; appleContainerNote?: string | null };
    sessions: SandboxSessionItem[];
  } | null> {
    const res = await reqJson<{
      ok: boolean;
      tier1: { mode: "worktree_ephemeral"; available: boolean; detail: string };
      tier2: { mode: "isolated_container"; available: boolean; runtime: string | null; detail: string; installGuide?: string; appleContainerNote?: string | null };
      sessions: SandboxSessionItem[];
    }>("/api/sandbox/status");
    return res.ok && res.data ? res.data : null;
  },

  async shareSkillToThread(skillId: string, threadId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/skills/${encodeURIComponent(skillId)}/share-to-thread`,
      { method: "POST", body: JSON.stringify({ threadId }) },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async importSharedSkill(payload: {
    messageId?: string;
    threadId?: string;
    skillShare?: SkillSharePayload;
  }): Promise<{ ok: boolean; skill?: SkillItem; error?: string }> {
    const res = await reqJson<{ ok?: boolean; skill?: SkillItem; error?: string }>(
      "/api/skills/import-shared",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return { ok: res.ok && res.data?.ok !== false, skill: res.data?.skill, error: res.data?.error };
  },

  async forwardMessage(payload: {
    targetThreadId: string;
    messageId?: string;
    messageIds?: string[];
    mode?: "separate" | "merged";
    sourceThreadId?: string;
    artifactId?: string;
    text?: string;
    attachments?: ChatAttachment[];
    localPath?: string;
  }): Promise<{ ok: boolean; count?: number; error?: string }> {
    const res = await reqJson<{ ok?: boolean; count?: number; error?: string }>(
      "/api/messages/forward",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return {
      ok: res.ok && res.data?.ok !== false,
      count: res.data?.count,
      error: res.data?.error,
    };
  },

  async fetchArtifactContent(artifactId: string): Promise<{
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
  }> {
    const res = await reqJson<{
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
    }>(`/api/artifacts/${encodeURIComponent(artifactId)}/content`);
    return res.data ?? { ok: false, error: `读取文件内容失败 (HTTP ${res.status})` };
  },

  async syncAttachment(attId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/p2p/attachments/${encodeURIComponent(attId)}/sync`,
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async stopTaskLine(taskLineId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/task-cards/${encodeURIComponent(taskLineId)}/stop`,
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async saveBlindReference(taskLineId: string): Promise<{ ok: boolean; labRunId?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; labRunId?: string; error?: string }>(
      `/api/task-cards/${encodeURIComponent(taskLineId)}/save-blind-reference`,
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, labRunId: res.data?.labRunId, error: res.data?.error };
  },

  async setFriendRemoteControlPolicy(
    friendId: string,
    policy: "off" | "ask" | "direct",
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/friends/${encodeURIComponent(friendId)}/remote-control-policy`,
      { method: "PATCH", body: JSON.stringify({ policy }) },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async updateRemoteDebugGrants(
    payload:
      | { friendId: string; policy: RemoteDebugPolicy }
      | { friendId: string; allowed: boolean }
      | { allowedFriendIds: string[] },
  ): Promise<{
    ok: boolean;
    allowedFriendIds: string[];
    remoteDebugPolicies?: Record<string, RemoteDebugPolicy>;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      allowedFriendIds?: string[];
      remoteDebugPolicies?: Record<string, RemoteDebugPolicy>;
      error?: string;
    }>("/api/p2p/remote-debug-grants", { method: "PATCH", body: JSON.stringify(payload) });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      allowedFriendIds: Array.isArray(res.data?.allowedFriendIds) ? res.data.allowedFriendIds : [],
      remoteDebugPolicies: res.data?.remoteDebugPolicies,
      error: res.data?.error,
    };
  },

  async fetchBotRemoteDebug(
    botId: string,
  ): Promise<{
    ok: boolean;
    runtime?: RemoteBotRuntimeSnapshot;
    pendingApproval?: boolean;
    approvalId?: string;
    error?: string;
    code?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      runtime?: RemoteBotRuntimeSnapshot;
      pendingApproval?: boolean;
      approvalId?: string;
      error?: string;
      code?: string;
    }>(`/api/bots/${encodeURIComponent(botId)}/remote-debug`);
    if (res.data?.pendingApproval) {
      return {
        ok: false,
        pendingApproval: true,
        approvalId: res.data.approvalId,
        error: res.data.error,
        code: res.data.code ?? "PENDING_APPROVAL",
      };
    }
    if (res.ok && res.data?.ok !== false && res.data?.runtime) {
      return { ok: true, runtime: res.data.runtime };
    }
    const inferredCode =
      res.data?.code ??
      (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : res.status === 503 ? "PEER_OFFLINE" : undefined);
    return {
      ok: false,
      error:
        res.data?.error ??
        (res.status === 403
          ? "对方尚未为你开启远程调试权限"
          : res.status === 0
            ? "无法连接本机服务"
            : `获取远程终端失败 (HTTP ${res.status})`),
      code: inferredCode,
    };
  },

  async stopBotRemoteTurn(
    botId: string,
  ): Promise<{
    ok: boolean;
    stopped?: boolean;
    pendingApproval?: boolean;
    approvalId?: string;
    error?: string;
    code?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      stopped?: boolean;
      pendingApproval?: boolean;
      approvalId?: string;
      error?: string;
      code?: string;
    }>(`/api/bots/${encodeURIComponent(botId)}/remote-stop`, {
      method: "POST",
      body: "{}",
    });
    if (res.data?.pendingApproval) {
      return {
        ok: false,
        stopped: false,
        pendingApproval: true,
        approvalId: res.data.approvalId,
        error: res.data.error,
        code: res.data.code ?? "PENDING_APPROVAL",
      };
    }
    if (res.ok && res.data?.ok !== false) {
      return { ok: true, stopped: res.data?.stopped ?? true };
    }
    return {
      ok: false,
      stopped: false,
      error:
        res.data?.error ??
        (res.status === 403
          ? "对方尚未为你开启远程调试权限"
          : res.status === 0
            ? "无法连接本机服务"
            : `远程停止任务失败 (HTTP ${res.status})`),
      code: res.data?.code ?? (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : undefined),
    };
  },

  async execRemoteDebugCommand(
    botId: string,
    command: string,
    cwd?: string,
  ): Promise<RemoteDebugExecResponse> {
    const res = await reqJson<RemoteDebugExecResponse>(
      `/api/bots/${encodeURIComponent(botId)}/remote-exec`,
      {
        method: "POST",
        body: JSON.stringify(cwd ? { command, cwd } : { command }),
      },
    );
    if (res.data?.pendingApproval) {
      return {
        ok: false,
        pendingApproval: true,
        approvalId: res.data.approvalId,
        error: res.data.error,
        code: res.data.code ?? "PENDING_APPROVAL",
      };
    }
    if (res.ok && res.data?.ok !== false) {
      return {
        ok: true,
        stdout: res.data?.stdout ?? "",
        stderr: res.data?.stderr ?? "",
        exitCode: res.data?.exitCode ?? 0,
        durationMs: res.data?.durationMs,
        cwd: res.data?.cwd,
      };
    }
    return {
      ok: false,
      stdout: res.data?.stdout,
      stderr: res.data?.stderr,
      exitCode: res.data?.exitCode,
      error:
        res.data?.error ??
        (res.status === 403
          ? "当前权限级别不允许远程执行命令"
          : res.status === 0
            ? "无法连接本机服务"
            : `远程执行命令失败 (HTTP ${res.status})`),
      code: res.data?.code ?? (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : undefined),
    };
  },

  async fetchRemoteDebugProcesses(botId: string): Promise<{
    ok: boolean;
    processes: RemoteDebugProcessItem[];
    pendingApproval?: boolean;
    approvalId?: string;
    error?: string;
    code?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      processes?: RemoteDebugProcessItem[];
      pendingApproval?: boolean;
      approvalId?: string;
      error?: string;
      code?: string;
    }>(`/api/bots/${encodeURIComponent(botId)}/remote-processes`);
    if (res.data?.pendingApproval) {
      return {
        ok: false,
        processes: [],
        pendingApproval: true,
        approvalId: res.data.approvalId,
        error: res.data.error,
        code: res.data.code ?? "PENDING_APPROVAL",
      };
    }
    if (res.ok && res.data?.ok !== false) {
      return {
        ok: true,
        processes: Array.isArray(res.data?.processes) ? res.data.processes : [],
      };
    }
    return {
      ok: false,
      processes: [],
      error:
        res.data?.error ??
        (res.status === 403
          ? "对方尚未为你开启远程调试权限"
          : res.status === 0
            ? "无法连接本机服务"
            : `获取远程进程列表失败 (HTTP ${res.status})`),
      code: res.data?.code ?? (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : undefined),
    };
  },

  async killRemoteDebugProcess(
    botId: string,
    pid: number,
  ): Promise<{
    ok: boolean;
    killed?: boolean;
    pendingApproval?: boolean;
    approvalId?: string;
    error?: string;
    code?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      killed?: boolean;
      pendingApproval?: boolean;
      approvalId?: string;
      error?: string;
      code?: string;
    }>(`/api/bots/${encodeURIComponent(botId)}/remote-kill-process`, {
      method: "POST",
      body: JSON.stringify({ pid }),
    });
    if (res.data?.pendingApproval) {
      return {
        ok: false,
        killed: false,
        pendingApproval: true,
        approvalId: res.data.approvalId,
        error: res.data.error,
        code: res.data.code ?? "PENDING_APPROVAL",
      };
    }
    if (res.ok && res.data?.ok !== false) {
      return { ok: true, killed: res.data?.killed ?? true };
    }
    return {
      ok: false,
      killed: false,
      error:
        res.data?.error ??
        (res.status === 403
          ? "当前权限级别不允许远程结束进程"
          : res.status === 0
            ? "无法连接本机服务"
            : `远程结束进程失败 (HTTP ${res.status})`),
      code: res.data?.code ?? (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : undefined),
    };
  },

  async fetchRemoteDebugLogs(botId: string): Promise<RemoteDebugLogsResponse> {
    const res = await reqJson<Partial<RemoteDebugLogsResponse>>(
      `/api/bots/${encodeURIComponent(botId)}/remote-logs`,
    );
    if (res.data?.pendingApproval) {
      return {
        ok: false,
        logs: [],
        pendingApproval: true,
        approvalId: res.data.approvalId,
        error: res.data.error,
        code: res.data.code ?? "PENDING_APPROVAL",
      };
    }
    if (res.ok && res.data?.ok !== false) {
      return {
        ok: true,
        serverStatus: res.data?.serverStatus,
        outboxCount: res.data?.outboxCount ?? res.data?.serverStatus?.outboxCount,
        logs: Array.isArray(res.data?.logs) ? res.data.logs : [],
      };
    }
    return {
      ok: false,
      logs: [],
      error:
        res.data?.error ??
        (res.status === 403
          ? "对方尚未为你开启远程调试权限"
          : res.status === 0
            ? "无法连接本机服务"
            : `获取远程服务日志失败 (HTTP ${res.status})`),
      code: res.data?.code ?? (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : undefined),
    };
  },

  async resetRemoteBotSession(botId: string): Promise<{
    ok: boolean;
    reset?: boolean;
    pendingApproval?: boolean;
    approvalId?: string;
    error?: string;
    code?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      reset?: boolean;
      pendingApproval?: boolean;
      approvalId?: string;
      error?: string;
      code?: string;
    }>(`/api/bots/${encodeURIComponent(botId)}/remote-reset`, {
      method: "POST",
      body: "{}",
    });
    if (res.data?.pendingApproval) {
      return {
        ok: false,
        reset: false,
        pendingApproval: true,
        approvalId: res.data.approvalId,
        error: res.data.error,
        code: res.data.code ?? "PENDING_APPROVAL",
      };
    }
    if (res.ok && res.data?.ok !== false) {
      return { ok: true, reset: res.data?.reset ?? true };
    }
    return {
      ok: false,
      reset: false,
      error:
        res.data?.error ??
        (res.status === 403
          ? "当前权限级别不允许远程重置会话"
          : res.status === 0
            ? "无法连接本机服务"
            : `远程重置会话失败 (HTTP ${res.status})`),
      code: res.data?.code ?? (res.status === 403 ? "REMOTE_DEBUG_NOT_ALLOWED" : undefined),
    };
  },

  async fetchIncomingRemoteSessions(): Promise<Array<{
    sessionId: string;
    friendId: string;
    friendName: string;
    status: "pending" | "active" | "denied" | "ended";
    policy: "ask" | "direct";
    createdAt: number;
  }>> {
    const res = await reqJson<{ ok?: boolean; sessions?: Array<{
      sessionId: string;
      friendId: string;
      friendName: string;
      status: "pending" | "active" | "denied" | "ended";
      policy: "ask" | "direct";
      createdAt: number;
    }> }>("/api/remote-control/incoming");
    return res.ok && Array.isArray(res.data?.sessions) ? res.data.sessions : [];
  },

  async respondIncomingRemoteSession(
    sessionId: string,
    action: "approve" | "deny" | "disconnect",
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/remote-control/incoming/${encodeURIComponent(sessionId)}/respond`,
      { method: "POST", body: JSON.stringify({ action }) },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async requestPeerRemoteControl(friendId: string): Promise<{ ok: boolean; status?: string; sessionId?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; status?: string; sessionId?: string; error?: string }>(
      `/api/remote-control/peers/${encodeURIComponent(friendId)}/request`,
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, status: res.data?.status, sessionId: res.data?.sessionId, error: res.data?.error };
  },

  async fetchPeerRemoteControlStatus(friendId: string, sessionId: string): Promise<{ ok: boolean; status?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; status?: string; error?: string }>(
      `/api/remote-control/peers/${encodeURIComponent(friendId)}/status?sessionId=${encodeURIComponent(sessionId)}`,
    );
    return { ok: res.ok && res.data?.ok !== false, status: res.data?.status, error: res.data?.error };
  },

  async fetchPeerRemoteControlScreen(
    friendId: string,
    sessionId: string,
    width = 960,
  ): Promise<{ ok: boolean; mimeType?: string; base64?: string; displayWidth?: number; displayHeight?: number; error?: string }> {
    const res = await reqJson<{ ok?: boolean; mimeType?: string; base64?: string; displayWidth?: number; displayHeight?: number; error?: string }>(
      `/api/remote-control/peers/${encodeURIComponent(friendId)}/screen?sessionId=${encodeURIComponent(sessionId)}&width=${width}`,
    );
    return { ok: res.ok && res.data?.ok !== false, ...res.data };
  },

  async sendPeerRemoteControlAction(
    friendId: string,
    payload: { sessionId: string; action: string; [key: string]: unknown },
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/remote-control/peers/${encodeURIComponent(friendId)}/action`,
      { method: "POST", body: JSON.stringify(payload) },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async endPeerRemoteControl(friendId: string, sessionId: string): Promise<{ ok: boolean }> {
    const res = await reqJson<{ ok?: boolean }>(
      `/api/remote-control/peers/${encodeURIComponent(friendId)}/end`,
      { method: "POST", body: JSON.stringify({ sessionId }) },
    );
    return { ok: res.ok };
  },

  async fetchApnsConfig(): Promise<{ ok: boolean; configured: boolean; keyId?: string; teamId?: string; bundleId?: string; keyExists?: boolean } | null> {
    const res = await reqJson<{ ok: boolean; configured: boolean; keyId?: string; teamId?: string; bundleId?: string; keyExists?: boolean }>(
      "/api/mobile/push/apns-config",
    );
    return res.ok && res.data ? res.data : null;
  },

  async fetchArenaV2Sessions(): Promise<ArenaV2Session[]> {
    const res = await reqJson<{ ok?: boolean; sessions?: ArenaV2Session[] }>("/api/arena/sessions");
    return res.ok && Array.isArray(res.data?.sessions) ? res.data.sessions : [];
  },

  async fetchArenaV2Session(sessionId: string): Promise<ArenaV2Session | null> {
    const res = await reqJson<{ ok?: boolean; session?: ArenaV2Session }>(`/api/arena/sessions/${encodeURIComponent(sessionId)}`);
    return res.ok && res.data?.session ? res.data.session : null;
  },

  async createArenaV2Session(payload: {
    prompt: string;
    mediaKind?: ArenaMediaKind | "auto";
    contestants: ArenaContestantSpec[];
    judges: ArenaJudgeSpec[];
  }): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
    const res = await reqJson<{ ok?: boolean; session?: ArenaV2Session; error?: string }>("/api/arena/sessions", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return { ok: res.ok && res.data?.ok !== false, session: res.data?.session, error: res.data?.error };
  },

  async approveArenaV2Contestant(sessionId: string, contestantId: string): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
    const res = await reqJson<{ ok?: boolean; session?: ArenaV2Session; error?: string }>(
      `/api/arena/sessions/${encodeURIComponent(sessionId)}/contestants/${encodeURIComponent(contestantId)}/approve`,
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, session: res.data?.session, error: res.data?.error };
  },

  async stopArenaV2Contestant(sessionId: string, contestantId: string): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
    const res = await reqJson<{ ok?: boolean; session?: ArenaV2Session; error?: string }>(
      `/api/arena/sessions/${encodeURIComponent(sessionId)}/contestants/${encodeURIComponent(contestantId)}/stop`,
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, session: res.data?.session, error: res.data?.error };
  },

  async submitArenaV2HumanScores(
    sessionId: string,
    scores: Array<{ contestantId: string; score: number; comment?: string }>,
  ): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
    const res = await reqJson<{ ok?: boolean; session?: ArenaV2Session; error?: string }>(
      `/api/arena/sessions/${encodeURIComponent(sessionId)}/human-scores`,
      { method: "POST", body: JSON.stringify({ scores }) },
    );
    return { ok: res.ok && res.data?.ok !== false, session: res.data?.session, error: res.data?.error };
  },

  async revealArenaV2Session(sessionId: string): Promise<{ ok: boolean; session?: ArenaV2Session; error?: string }> {
    const res = await reqJson<{ ok?: boolean; session?: ArenaV2Session; error?: string }>(
      `/api/arena/sessions/${encodeURIComponent(sessionId)}/reveal`,
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, session: res.data?.session, error: res.data?.error };
  },

  async deleteArenaV2Session(sessionId: string): Promise<boolean> {
    const res = await reqJson<{ ok?: boolean }>(`/api/arena/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
    return res.ok;
  },

  async fetchArenaPromptBank(): Promise<ArenaPromptBankItem[]> {
    const res = await reqJson<{ ok?: boolean; items?: ArenaPromptBankItem[] }>("/api/arena/prompt-bank");
    return res.ok && Array.isArray(res.data?.items) ? res.data.items : [];
  },

  async addArenaPromptBankItem(payload: {
    title: string;
    prompt: string;
    category?: string;
    difficulty?: "beginner" | "intermediate" | "hard" | "expert";
  }): Promise<{ ok: boolean; item?: ArenaPromptBankItem }> {
    const res = await reqJson<{ ok?: boolean; item?: ArenaPromptBankItem }>("/api/arena/prompt-bank", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return { ok: res.ok && res.data?.ok !== false, item: res.data?.item };
  },

  async deleteArenaPromptBankItem(id: string): Promise<boolean> {
    const res = await reqJson<{ ok?: boolean }>(`/api/arena/prompt-bank/${encodeURIComponent(id)}`, { method: "DELETE" });
    return res.ok;
  },

  async fetchAssistantHeartbeat(): Promise<AssistantHeartbeatConfig | null> {
    const res = await reqJson<{ ok?: boolean; config?: AssistantHeartbeatConfig }>("/api/assistant/heartbeat");
    return res.ok && res.data?.config ? res.data.config : null;
  },

  async updateAssistantHeartbeat(patch: Partial<AssistantHeartbeatConfig>): Promise<{ ok: boolean; config?: AssistantHeartbeatConfig }> {
    const res = await reqJson<{ ok?: boolean; config?: AssistantHeartbeatConfig }>("/api/assistant/heartbeat", {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    return { ok: res.ok && res.data?.ok !== false, config: res.data?.config };
  },

  async runAssistantHeartbeatNow(): Promise<{ ok: boolean; config?: AssistantHeartbeatConfig; createdCount?: number; summary?: string }> {
    const res = await reqJson<{ ok?: boolean; config?: AssistantHeartbeatConfig; createdCount?: number; summary?: string }>(
      "/api/assistant/heartbeat/run",
      { method: "POST", body: "{}" },
    );
    return {
      ok: res.ok && res.data?.ok !== false,
      config: res.data?.config,
      createdCount: res.data?.createdCount,
      summary: res.data?.summary,
    };
  },

  async submitInboxFeedback(itemId: string, feedback: "always" | "less"): Promise<{ ok: boolean; config?: AssistantHeartbeatConfig }> {
    const res = await reqJson<{ ok?: boolean; config?: AssistantHeartbeatConfig }>(
      `/api/inbox/${encodeURIComponent(itemId)}/feedback`,
      { method: "POST", body: JSON.stringify({ feedback }) },
    );
    return { ok: res.ok && res.data?.ok !== false, config: res.data?.config };
  },

  async replyToInboxEmail(
    itemId: string,
    instruction: string,
  ): Promise<{ ok: boolean; threadId?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; threadId?: string; error?: string }>(
      `/api/inbox/${encodeURIComponent(itemId)}/reply`,
      {
        method: "POST",
        body: JSON.stringify({ instruction }),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      threadId: res.data?.threadId,
      error: res.data?.error ?? (!res.ok ? `发起回复失败 (HTTP ${res.status})` : undefined),
    };
  },

  async sendInboxDirectEmailReply(
    itemId: string,
    payload: { body: string; subject?: string; to?: string },
  ): Promise<{ ok: boolean; messageId?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; messageId?: string; error?: string }>(
      `/api/inbox/${encodeURIComponent(itemId)}/reply-email`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      messageId: res.data?.messageId,
      error: res.data?.error ?? (!res.ok ? `发送邮件失败 (HTTP ${res.status})` : undefined),
    };
  },

  async fetchInboxEmailThread(itemId: string): Promise<{
    ok: boolean;
    messages: InboxEmailThreadMessage[];
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      messages?: InboxEmailThreadMessage[];
      error?: string;
    }>(`/api/inbox/${encodeURIComponent(itemId)}/thread`);
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      messages: Array.isArray(res.data?.messages) ? res.data.messages : [],
      error: res.data?.error ?? (!res.ok ? `加载邮件上下文失败 (HTTP ${res.status})` : undefined),
    };
  },

  async fetchFilePreviewHtml(params: {
    docId?: string;
    attachmentId?: string;
  }): Promise<{ ok: boolean; html?: string; title?: string; error?: string }> {
    const query = new URLSearchParams();
    if (params.docId) query.set("docId", params.docId);
    if (params.attachmentId) query.set("attachmentId", params.attachmentId);
    const res = await reqJson<{ ok?: boolean; html?: string; title?: string; error?: string }>(
      `/api/files/preview-html?${query.toString()}`,
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false && typeof res.data?.html === "string"),
      html: res.data?.html,
      title: res.data?.title,
      error: res.data?.error ?? (!res.ok ? `文档预览加载失败 (HTTP ${res.status})` : undefined),
    };
  },

  async markInboxRead(payload: { ids?: string[]; bucket?: "reminders" | "mailbox" | "all" }): Promise<boolean> {
    const res = await reqJson<{ ok?: boolean }>("/api/inbox/mark-read", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return res.ok;
  },

  async deleteInboxItem(itemId: string): Promise<boolean> {
    const res = await reqJson<{ ok?: boolean }>(
      `/api/inbox/${encodeURIComponent(itemId)}`,
      { method: "DELETE" },
    );
    return res.ok && res.data?.ok !== false;
  },

  async clearReadInbox(): Promise<{ ok: boolean; deletedCount?: number }> {
    const res = await reqJson<{ ok?: boolean; deletedCount?: number; removed?: number }>(
      "/api/inbox/clear-read",
      {
        method: "POST",
        body: "{}",
      },
    );
    return {
      ok: res.ok && res.data?.ok !== false,
      deletedCount: res.data?.deletedCount ?? res.data?.removed,
    };
  },

  async fetchImPlugins(): Promise<ImPluginStatus[]> {
    const res = await reqJson<{ ok?: boolean; plugins?: ImPluginStatus[] }>("/api/im-plugins");
    return res.ok && Array.isArray(res.data?.plugins) ? res.data.plugins : [];
  },

  async installImPlugin(id: ImPluginId): Promise<{ ok: boolean; plugin?: ImPluginStatus; output?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; plugin?: ImPluginStatus; output?: string; error?: string }>(
      `/api/im-plugins/${encodeURIComponent(id)}/install`,
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, plugin: res.data?.plugin, output: res.data?.output, error: res.data?.error };
  },

  async loginImPlugin(
    id: ImPluginId,
    payload?: {
      appId?: string;
      appSecret?: string;
      token?: string;
      apiId?: string;
      apiHash?: string;
      phone?: string;
      accountLabel?: string;
      credential?: string;
    },
  ): Promise<{
    ok: boolean;
    needsConfig?: boolean;
    plugin?: ImPluginStatus;
    loginUrl?: string | null;
    message?: string;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      needsConfig?: boolean;
      plugin?: ImPluginStatus;
      loginUrl?: string | null;
      message?: string;
      error?: string;
    }>(
      `/api/im-plugins/${encodeURIComponent(id)}/login`,
      { method: "POST", body: JSON.stringify(payload ?? {}) },
    );
    return {
      ok: res.ok && res.data?.ok !== false,
      needsConfig: res.data?.needsConfig,
      plugin: res.data?.plugin,
      loginUrl: res.data?.loginUrl ?? null,
      message: res.data?.message,
      error: res.data?.error,
    };
  },

  async updateProjectPermissions(
    projectId: string,
    permissions: TeamPermissionsConfig,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/permissions`,
      { method: "PATCH", body: JSON.stringify({ permissions }) },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async updateProjectMemberRole(
    projectId: string,
    memberKey: string,
    role: TeamRole,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/roles`,
      { method: "PATCH", body: JSON.stringify({ memberKey, role }) },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async scanSkillSecurity(skillId: string): Promise<{
    ok: boolean;
    report?: {
      score: number;
      riskLevel: "safe" | "low" | "medium" | "high" | "critical";
      scannedAt: number;
      summary: string;
      findings: Array<{ severity: string; category: string; title: string; evidence: string; line?: number }>;
    };
    error?: string;
  }> {
    const res = await reqJson<{ ok?: boolean; report?: any; error?: string }>(
      `/api/skills/${encodeURIComponent(skillId)}/scan`,
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, report: res.data?.report, error: res.data?.error };
  },

  async installSkill(payload: {
    url?: string;
    name?: string;
    description?: string;
    prompt?: string;
    presetId?: string;
    force?: boolean;
  }): Promise<{
    ok: boolean;
    blocked?: boolean;
    skill?: any;
    report?: {
      score: number;
      riskLevel: "safe" | "low" | "medium" | "high" | "critical";
      scannedAt: number;
      summary: string;
      findings: Array<{ severity: string; category: string; title: string; evidence: string; line?: number }>;
    };
    error?: string;
  }> {
    const res = await reqJson<{ ok?: boolean; blocked?: boolean; skill?: any; report?: any; error?: string }>(
      "/api/skills/install",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return {
      ok: res.ok && res.data?.ok !== false,
      blocked: res.data?.blocked,
      skill: res.data?.skill,
      report: res.data?.report,
      error: res.data?.error,
    };
  },

  async pingDesktopPresence(): Promise<void> {
    await reqJson("/api/desktop/presence", { method: "POST", body: "{}" }).catch(() => {});
  },

  async toggleImPlugin(id: ImPluginId, enabled: boolean): Promise<{ ok: boolean; plugin?: ImPluginStatus }> {
    const res = await reqJson<{ ok?: boolean; plugin?: ImPluginStatus }>(
      `/api/im-plugins/${encodeURIComponent(id)}/toggle`,
      { method: "POST", body: JSON.stringify({ enabled }) },
    );
    return { ok: res.ok && res.data?.ok !== false, plugin: res.data?.plugin };
  },

  async updateImPluginAuth(
    id: ImPluginId,
    payload: { accountLabel?: string | null; connected: boolean },
  ): Promise<{ ok: boolean; plugin?: ImPluginStatus }> {
    const res = await reqJson<{ ok?: boolean; plugin?: ImPluginStatus }>(
      `/api/im-plugins/${encodeURIComponent(id)}/auth`,
      { method: "POST", body: JSON.stringify(payload) },
    );
    return { ok: res.ok && res.data?.ok !== false, plugin: res.data?.plugin };
  },

  async fetchI18nState(): Promise<I18nStateSnapshot | null> {
    const res = await reqJson<{ ok?: boolean } & Partial<I18nStateSnapshot>>("/api/i18n/state");
    if (!res.ok || !res.data?.locale) return null;
    return {
      locale: res.data.locale,
      packs: res.data.packs ?? [],
      activeStrings: res.data.activeStrings ?? {},
      ...(res.data.activeSystemPrompt ? { activeSystemPrompt: res.data.activeSystemPrompt } : {}),
      ...(res.data.activeSkills ? { activeSkills: res.data.activeSkills } : {}),
    };
  },

  async setAppLocale(locale: AppLocale): Promise<I18nStateSnapshot | null> {
    const res = await reqJson<{ ok?: boolean } & Partial<I18nStateSnapshot>>("/api/i18n/locale", {
      method: "PATCH",
      body: JSON.stringify({ locale }),
    });
    if (!res.ok || !res.data?.locale) return null;
    return {
      locale: res.data.locale,
      packs: res.data.packs ?? [],
      activeStrings: res.data.activeStrings ?? {},
      ...(res.data.activeSystemPrompt ? { activeSystemPrompt: res.data.activeSystemPrompt } : {}),
      ...(res.data.activeSkills ? { activeSkills: res.data.activeSkills } : {}),
    };
  },

  async installLanguagePack(locale: string): Promise<I18nStateSnapshot | null> {
    const res = await reqJson<{ ok?: boolean } & Partial<I18nStateSnapshot>>("/api/i18n/packs/install", {
      method: "POST",
      body: JSON.stringify({ locale }),
    });
    if (!res.ok || !res.data?.locale) return null;
    return {
      locale: res.data.locale,
      packs: res.data.packs ?? [],
      activeStrings: res.data.activeStrings ?? {},
      ...(res.data.activeSystemPrompt ? { activeSystemPrompt: res.data.activeSystemPrompt } : {}),
      ...(res.data.activeSkills ? { activeSkills: res.data.activeSkills } : {}),
    };
  },

  async importLanguagePack(
    payload: LanguagePackPayload & { activate?: boolean },
  ): Promise<{ ok: boolean; state?: I18nStateSnapshot; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string } & Partial<I18nStateSnapshot>>("/api/i18n/packs/import", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return {
      ok: res.ok && res.data?.ok !== false,
      state: res.data?.locale
        ? {
            locale: res.data.locale,
            packs: res.data.packs ?? [],
            activeStrings: res.data.activeStrings ?? {},
            ...(res.data.activeSystemPrompt ? { activeSystemPrompt: res.data.activeSystemPrompt } : {}),
            ...(res.data.activeSkills ? { activeSkills: res.data.activeSkills } : {}),
          }
        : undefined,
      error: res.data?.error,
    };
  },

  async deleteLanguagePack(locale: string): Promise<I18nStateSnapshot | null> {
    const res = await reqJson<{ ok?: boolean } & Partial<I18nStateSnapshot>>(
      `/api/i18n/packs/${encodeURIComponent(locale)}`,
      { method: "DELETE" },
    );
    if (!res.ok || !res.data?.locale) return null;
    return {
      locale: res.data.locale,
      packs: res.data.packs ?? [],
      activeStrings: res.data.activeStrings ?? {},
      ...(res.data.activeSystemPrompt ? { activeSystemPrompt: res.data.activeSystemPrompt } : {}),
      ...(res.data.activeSkills ? { activeSkills: res.data.activeSkills } : {}),
    };
  },

  async fetchThreadTerminalActivity(threadId: string): Promise<TerminalActivityItem[]> {
    const res = await reqJson<{ ok?: boolean; activities?: TerminalActivityItem[] }>(
      `/api/threads/${encodeURIComponent(threadId)}/terminal-activity`,
    );
    return res.ok && Array.isArray(res.data?.activities) ? res.data.activities : [];
  },

  async fetchOpenCodeHarnessStatus(): Promise<{ installed: boolean; binaryPath: string | null; installing: boolean; lastError: string | null } | null> {
    const res = await reqJson<{ ok?: boolean; installed?: boolean; binaryPath?: string | null; installing?: boolean; lastError?: string | null }>(
      "/api/engines/harness/status",
    );
    if (!res.ok || !res.data) return null;
    return {
      installed: Boolean(res.data.installed),
      binaryPath: res.data.binaryPath ?? null,
      installing: Boolean(res.data.installing),
      lastError: res.data.lastError ?? null,
    };
  },

  async installOpenCodeHarness(): Promise<{ ok: boolean; installed?: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; installed?: boolean; error?: string }>(
      "/api/engines/harness/install",
      { method: "POST", body: "{}" },
    );
    return { ok: res.ok && res.data?.ok !== false, installed: res.data?.installed, error: res.data?.error };
  },

  async connectComposioAccount(payload: {
    appSlug: string;
    label?: string;
    createNewAccount?: boolean;
  }): Promise<{ ok: boolean; redirectUrl?: string; slot?: ComposioAccountSlot; error?: string }> {
    const res = await reqJson<{ ok?: boolean; redirectUrl?: string; slot?: ComposioAccountSlot; error?: string }>(
      "/api/composio/connect",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return { ok: res.ok && res.data?.ok !== false, redirectUrl: res.data?.redirectUrl, slot: res.data?.slot, error: res.data?.error };
  },

  async updateComposioAccountLabel(slotId: string, label: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/composio/accounts/${encodeURIComponent(slotId)}`,
      { method: "PATCH", body: JSON.stringify({ label }) },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async deleteComposioAccountSlot(slotId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/composio/accounts/${encodeURIComponent(slotId)}`,
      { method: "DELETE" },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async answerInterview(
    interviewId: string,
    answers: Array<{ questionId: string; answer: string | string[]; customText?: string }>,
  ): Promise<{ ok: boolean; session?: InterviewSession; error?: string }> {
    const res = await reqJson<{ ok?: boolean; session?: InterviewSession; error?: string }>(
      `/api/interview/${encodeURIComponent(interviewId)}/answer`,
      { method: "POST", body: JSON.stringify({ answers }) },
    );
    return { ok: res.ok && res.data?.ok !== false, session: res.data?.session, error: res.data?.error };
  },

  async cancelInterview(interviewId: string): Promise<{ ok: boolean; session?: InterviewSession; error?: string }> {
    const res = await reqJson<{ ok?: boolean; session?: InterviewSession; error?: string }>(
      `/api/interview/${encodeURIComponent(interviewId)}/cancel`,
      { method: "POST" },
    );
    return { ok: res.ok && res.data?.ok !== false, session: res.data?.session, error: res.data?.error };
  },

  async addTaskToCard(
    taskLineId: string,
    payload: { title: string; assigneeBotId?: string; description?: string },
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/task-cards/${encodeURIComponent(taskLineId)}/add-task`,
      { method: "POST", body: JSON.stringify(payload) },
    );
    return { ok: res.ok && res.data?.ok !== false, error: res.data?.error };
  },

  async fetchRuntimeActiveJobs(): Promise<RuntimeActiveJobsResponse> {
    const res = await reqJson<RuntimeActiveJobsResponse>("/api/runtime/active-jobs");
    if (res.ok && res.data) {
      return {
        activeLoops: Array.isArray(res.data.activeLoops) ? res.data.activeLoops : [],
        activeTaskLines: Array.isArray(res.data.activeTaskLines) ? res.data.activeTaskLines : [],
        activeRuns: Array.isArray(res.data.activeRuns) ? res.data.activeRuns : [],
        safeToRestart: typeof res.data.safeToRestart === "boolean" ? res.data.safeToRestart : true,
      };
    }
    return { activeLoops: [], activeTaskLines: [], activeRuns: [], safeToRestart: true };
  },

  async prepareRuntimeRestart(
    mode: "wait_round" | "checkpoint_now",
  ): Promise<{ ok: boolean; message?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; message?: string; error?: string }>(
      "/api/runtime/prepare-restart",
      { method: "POST", body: JSON.stringify({ mode }) },
    );
    return { ok: res.ok && res.data?.ok !== false, message: res.data?.message, error: res.data?.error };
  },

  async fetchScriptRoutines(): Promise<ScriptRoutineConfig[]> {
    const res = await reqJson<{ ok?: boolean; scriptRoutines?: ScriptRoutineConfig[]; items?: ScriptRoutineConfig[] } | ScriptRoutineConfig[]>(
      "/api/script-routines",
    );
    if (!res.ok || !res.data) return [];
    if (Array.isArray(res.data)) return res.data;
    return res.data.scriptRoutines ?? res.data.items ?? [];
  },

  async createScriptRoutine(
    payload: Omit<ScriptRoutineConfig, "id" | "createdAt" | "lastRunAt" | "lastExitCode" | "lastOutputSnippet">,
  ): Promise<{ ok: boolean; routine?: ScriptRoutineConfig; error?: string }> {
    const res = await reqJson<{ ok?: boolean; routine?: ScriptRoutineConfig; item?: ScriptRoutineConfig; error?: string }>(
      "/api/script-routines",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return {
      ok: res.ok && res.data?.ok !== false,
      routine: res.data?.routine ?? res.data?.item,
      error: res.data?.error,
    };
  },

  async updateScriptRoutine(
    id: string,
    patch: Partial<ScriptRoutineConfig>,
  ): Promise<{ ok: boolean; routine?: ScriptRoutineConfig; error?: string }> {
    const res = await reqJson<{ ok?: boolean; routine?: ScriptRoutineConfig; item?: ScriptRoutineConfig; error?: string }>(
      `/api/script-routines/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    );
    return {
      ok: res.ok && res.data?.ok !== false,
      routine: res.data?.routine ?? res.data?.item,
      error: res.data?.error,
    };
  },

  async deleteScriptRoutine(id: string): Promise<boolean> {
    const res = await reqJson<{ ok?: boolean }>(`/api/script-routines/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return res.ok && res.data?.ok !== false;
  },

  async runScriptRoutine(
    id: string,
  ): Promise<{ ok: boolean; exitCode?: number; outputSnippet?: string; routine?: ScriptRoutineConfig; error?: string }> {
    const res = await reqJson<{
      ok?: boolean;
      exitCode?: number;
      outputSnippet?: string;
      routine?: ScriptRoutineConfig;
      error?: string;
    }>(`/api/script-routines/${encodeURIComponent(id)}/run`, { method: "POST" });
    return {
      ok: res.ok && res.data?.ok !== false,
      exitCode: res.data?.exitCode,
      outputSnippet: res.data?.outputSnippet,
      routine: res.data?.routine,
      error: res.data?.error,
    };
  },

  async fetchEventTriggers(): Promise<EventTriggerRule[]> {
    const res = await reqJson<{ ok?: boolean; eventTriggers?: EventTriggerRule[]; items?: EventTriggerRule[] } | EventTriggerRule[]>(
      "/api/event-triggers",
    );
    if (!res.ok || !res.data) return [];
    if (Array.isArray(res.data)) return res.data;
    return res.data.eventTriggers ?? res.data.items ?? [];
  },

  async createEventTrigger(
    payload: Omit<EventTriggerRule, "id" | "createdAt" | "lastTriggeredAt">,
  ): Promise<{ ok: boolean; trigger?: EventTriggerRule; error?: string }> {
    const res = await reqJson<{ ok?: boolean; trigger?: EventTriggerRule; item?: EventTriggerRule; error?: string }>(
      "/api/event-triggers",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return {
      ok: res.ok && res.data?.ok !== false,
      trigger: res.data?.trigger ?? res.data?.item,
      error: res.data?.error,
    };
  },

  async updateEventTrigger(
    id: string,
    patch: Partial<EventTriggerRule>,
  ): Promise<{ ok: boolean; trigger?: EventTriggerRule; error?: string }> {
    const res = await reqJson<{ ok?: boolean; trigger?: EventTriggerRule; item?: EventTriggerRule; error?: string }>(
      `/api/event-triggers/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    );
    return {
      ok: res.ok && res.data?.ok !== false,
      trigger: res.data?.trigger ?? res.data?.item,
      error: res.data?.error,
    };
  },

  async deleteEventTrigger(id: string): Promise<boolean> {
    const res = await reqJson<{ ok?: boolean }>(`/api/event-triggers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return res.ok && res.data?.ok !== false;
  },

  async shareDoc(
    docId: string,
    payload: {
      visibility: "private" | "shared";
      accessGrants: Array<Omit<FileAccessGrant, "access"> & { access: FileAccessLevel }>;
    },
  ): Promise<{ ok: boolean; doc?: DocItem; error?: string }> {
    const res = await reqJson<{ ok?: boolean; doc?: DocItem; error?: string }>(
      `/api/docs/${encodeURIComponent(docId)}/share`,
      { method: "POST", body: JSON.stringify(payload) },
    );
    return { ok: res.ok && res.data?.ok !== false, doc: res.data?.doc, error: res.data?.error };
  },

  async shareMiniApp(
    appId: string,
    payload: {
      visibility: "private" | "shared";
      accessGrants: Array<Omit<FileAccessGrant, "access"> & { access: FileAccessLevel }>;
    },
  ): Promise<{ ok: boolean; miniApp?: MiniAppItem; error?: string }> {
    const res = await reqJson<{ ok?: boolean; miniApp?: MiniAppItem; error?: string }>(
      `/api/mini-apps/${encodeURIComponent(appId)}/share`,
      { method: "POST", body: JSON.stringify(payload) },
    );
    return { ok: res.ok && res.data?.ok !== false, miniApp: res.data?.miniApp, error: res.data?.error };
  },

  async transferDocOwner(
    docId: string,
    newOwnerFriendId: string,
  ): Promise<{ ok: boolean; doc?: DocItem; error?: string }> {
    const res = await reqJson<{ ok?: boolean; doc?: DocItem; error?: string }>(
      `/api/docs/${encodeURIComponent(docId)}/transfer-owner`,
      { method: "POST", body: JSON.stringify({ newOwnerFriendId }) },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      doc: res.data?.doc,
      error: res.data?.error ?? (!res.ok ? `移交文档主人失败 (HTTP ${res.status})` : undefined),
    };
  },

  async transferMiniAppOwner(
    id: string,
    newOwnerFriendId: string,
  ): Promise<{ ok: boolean; miniApp?: MiniAppItem; error?: string }> {
    const res = await reqJson<{ ok?: boolean; miniApp?: MiniAppItem; error?: string }>(
      `/api/mini-apps/${encodeURIComponent(id)}/transfer-owner`,
      { method: "POST", body: JSON.stringify({ newOwnerFriendId }) },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      miniApp: res.data?.miniApp,
      error: res.data?.error ?? (!res.ok ? `移交小应用主人失败 (HTTP ${res.status})` : undefined),
    };
  },

  async createGuardrailFromMistake(payload: {
    threadId?: string;
    messageId?: string;
    botId?: string;
    projectId?: string;
    note: string;
    scope?: "bot" | "project";
  }): Promise<{
    ok: boolean;
    rule?: BotGuardrailRule;
    kind?: "hard_block" | "soft_rule";
    activeSoftCount?: number;
    maxSoftCount?: number;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      rule?: BotGuardrailRule;
      kind?: "hard_block" | "soft_rule";
      activeSoftCount?: number;
      maxSoftCount?: number;
      error?: string;
    }>("/api/guardrails/from-mistake", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      rule: res.data?.rule,
      kind: res.data?.kind ?? res.data?.rule?.kind,
      activeSoftCount: res.data?.activeSoftCount,
      maxSoftCount: res.data?.maxSoftCount,
      error: res.data?.error ?? (!res.ok ? `沉淀护栏失败 (HTTP ${res.status})` : undefined),
    };
  },

  async updateBotGuardrail(
    botId: string,
    ruleId: string,
    patch: {
      enabled?: boolean;
      policy?: BotGuardrailRule["policy"];
      name?: string;
      description?: string;
    },
  ): Promise<{ ok: boolean; rule?: BotGuardrailRule; error?: string }> {
    const res = await reqJson<{ ok?: boolean; rule?: BotGuardrailRule; error?: string }>(
      `/api/bots/${encodeURIComponent(botId)}/guardrails/${encodeURIComponent(ruleId)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      rule: res.data?.rule,
      error: res.data?.error ?? (!res.ok ? `更新护栏失败 (HTTP ${res.status})` : undefined),
    };
  },

  async deleteBotGuardrail(
    botId: string,
    ruleId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/bots/${encodeURIComponent(botId)}/guardrails/${encodeURIComponent(ruleId)}`,
      { method: "DELETE" },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `删除护栏失败 (HTTP ${res.status})` : undefined),
    };
  },

  async updateProjectGuardrail(
    projectId: string,
    ruleId: string,
    patch: {
      enabled?: boolean;
      policy?: BotGuardrailRule["policy"];
      name?: string;
      description?: string;
    },
  ): Promise<{ ok: boolean; rule?: BotGuardrailRule; error?: string }> {
    const res = await reqJson<{ ok?: boolean; rule?: BotGuardrailRule; error?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/guardrails/${encodeURIComponent(ruleId)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      rule: res.data?.rule,
      error: res.data?.error ?? (!res.ok ? `更新项目护栏失败 (HTTP ${res.status})` : undefined),
    };
  },

  async deleteProjectGuardrail(
    projectId: string,
    ruleId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/guardrails/${encodeURIComponent(ruleId)}`,
      { method: "DELETE" },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `删除项目护栏失败 (HTTP ${res.status})` : undefined),
    };
  },

  async commitDesignSpec(payload: {
    threadId: string;
    botId: string;
    title: string;
    specMarkdown: string;
    projectId?: string | null;
    autoWakeExecution?: boolean;
  }): Promise<{ ok: boolean; doc?: DocItem; docId?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; doc?: DocItem; docId?: string; error?: string }>(
      "/api/design-spec/commit",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      doc: res.data?.doc,
      docId: res.data?.docId ?? res.data?.doc?.id,
      error: res.data?.error ?? (!res.ok ? `提交设计规格失败 (HTTP ${res.status})` : undefined),
    };
  },

  async getCloudSyncConfig(): Promise<{
    ok: boolean;
    config?: CloudSyncConfigClient;
    error?: string;
  }> {
    const res = await reqJson<{ ok?: boolean; config?: CloudSyncConfigClient; error?: string }>(
      "/api/cloud-sync/config",
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false && res.data?.config),
      config: res.data?.config,
      error: res.data?.error ?? (!res.ok ? `读取云端同步配置失败 (HTTP ${res.status})` : undefined),
    };
  },

  async saveCloudSyncConfig(
    patch: Partial<CloudSyncConfig>,
  ): Promise<{ ok: boolean; config?: CloudSyncConfigClient; error?: string }> {
    const res = await reqJson<{ ok?: boolean; config?: CloudSyncConfigClient; error?: string }>(
      "/api/cloud-sync/config",
      {
        method: "POST",
        body: JSON.stringify(patch),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      config: res.data?.config,
      error: res.data?.error ?? (!res.ok ? `保存云端同步配置失败 (HTTP ${res.status})` : undefined),
    };
  },

  async testCloudSyncConnection(payload?: {
    cloudUrl?: string;
    adminSecret?: string;
  }): Promise<CloudSyncTestResult> {
    const res = await reqJson<CloudSyncTestResult>("/api/cloud-sync/test", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
    if (res.data) {
      return {
        ...res.data,
        ok: Boolean(res.ok && res.data.ok),
        reachable: Boolean(res.data.reachable),
      };
    }
    return {
      ok: false,
      reachable: false,
      error: res.status ? `连接测试失败 (HTTP ${res.status})` : "无法连接本机服务",
    };
  },

  async shareCloudSync(payload: {
    targetKind: "friend" | "group" | "project";
    targetId: string;
    targetName: string;
  }): Promise<CloudSyncShareResult> {
    const res = await reqJson<CloudSyncShareResult>("/api/cloud-sync/share", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      grant: res.data?.grant,
      config: res.data?.config,
      error: res.data?.error ?? (!res.ok ? `颁发隔离 Token 失败 (HTTP ${res.status})` : undefined),
    };
  },

  async revokeCloudSyncShare(grantId: string): Promise<{
    ok: boolean;
    config?: CloudSyncConfigClient;
    error?: string;
  }> {
    const res = await reqJson<{ ok?: boolean; config?: CloudSyncConfigClient; error?: string }>(
      `/api/cloud-sync/share/${encodeURIComponent(grantId)}`,
      { method: "DELETE" },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      config: res.data?.config,
      error: res.data?.error ?? (!res.ok ? `吊销授权失败 (HTTP ${res.status})` : undefined),
    };
  },

  async triggerCloudSyncNow(): Promise<CloudSyncSyncNowResult> {
    const res = await reqJson<CloudSyncSyncNowResult>("/api/cloud-sync/sync-now", {
      method: "POST",
      body: "{}",
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      pushedCount: res.data?.pushedCount ?? 0,
      pulledCount: res.data?.pulledCount ?? 0,
      lastSyncedAt: res.data?.lastSyncedAt ?? null,
      error: res.data?.error ?? (!res.ok ? `同步失败 (HTTP ${res.status})` : undefined),
    };
  },

  // --- Orca IDE Stateful PTY Terminal ---
  async createIdeTerminalSession(cwd?: string): Promise<{
    ok: boolean;
    session?: IdeTerminalSessionInfo;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      session?: Partial<IdeTerminalSessionInfo>;
      id?: string;
      cwd?: string;
      alive?: boolean;
      cols?: number;
      rows?: number;
      error?: string;
    }>("/api/ide/terminal/sessions", {
      method: "POST",
      body: JSON.stringify(cwd ? { cwd } : {}),
    });
    const raw = res.data;
    const nested = raw?.session;
    const id =
      typeof nested?.id === "string" && nested.id
        ? nested.id
        : typeof raw?.id === "string" && raw.id
          ? raw.id
          : null;
    const session: IdeTerminalSessionInfo | undefined = id
      ? {
          id,
          cwd:
            typeof nested?.cwd === "string"
              ? nested.cwd
              : typeof raw?.cwd === "string"
                ? raw.cwd
                : cwd ?? "",
          alive:
            typeof nested?.alive === "boolean"
              ? nested.alive
              : typeof raw?.alive === "boolean"
                ? raw.alive
                : true,
          cols:
            typeof nested?.cols === "number"
              ? nested.cols
              : typeof raw?.cols === "number"
                ? raw.cols
                : undefined,
          rows:
            typeof nested?.rows === "number"
              ? nested.rows
              : typeof raw?.rows === "number"
                ? raw.rows
                : undefined,
        }
      : undefined;
    return {
      ok: Boolean(res.ok && raw?.ok !== false && session),
      session,
      error: raw?.error ?? (!res.ok ? `启动终端失败 (HTTP ${res.status})` : !session ? "终端会话创建返回格式无效" : undefined),
    };
  },

  async pollIdeTerminalOutput(
    sessionId: string,
    sinceSeq = 0,
  ): Promise<IdeTerminalOutputResponse> {
    const qs = new URLSearchParams({ sinceSeq: String(sinceSeq) });
    const res = await reqJson<IdeTerminalOutputResponse>(
      `/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}/output?${qs.toString()}`,
    );
    if (!res.ok || !res.data) {
      return {
        ok: false,
        alive: false,
        exitCode: null,
        chunks: [],
        latestSeq: sinceSeq,
        error: res.data?.error ?? `终端连接中断 (HTTP ${res.status})`,
      };
    }
    return {
      ok: res.data.ok !== false,
      alive: Boolean(res.data.alive),
      exitCode: res.data.exitCode ?? null,
      chunks: Array.isArray(res.data.chunks) ? res.data.chunks : [],
      latestSeq: typeof res.data.latestSeq === "number" ? res.data.latestSeq : sinceSeq,
      error: res.data.error,
    };
  },

  async writeIdeTerminal(sessionId: string, data: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}/write`,
      {
        method: "POST",
        body: JSON.stringify({ data }),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `写入终端失败 (HTTP ${res.status})` : undefined),
    };
  },

  async signalIdeTerminal(
    sessionId: string,
    signal: "SIGINT" | "SIGTERM",
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}/signal`,
      {
        method: "POST",
        body: JSON.stringify({ signal }),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `发送信号失败 (HTTP ${res.status})` : undefined),
    };
  },

  async closeIdeTerminalSession(sessionId: string): Promise<boolean> {
    const res = await reqJson<{ ok?: boolean }>(
      `/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
    );
    return Boolean(res.ok && res.data?.ok !== false);
  },

  // --- Orca Git Worktree Arena ---
  async listWorktrees(): Promise<{ ok: boolean; worktrees: WorktreeItemClient[]; error?: string }> {
    const res = await reqJson<{ ok?: boolean; worktrees?: WorktreeItemClient[]; error?: string }>(
      "/api/worktrees",
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      worktrees: Array.isArray(res.data?.worktrees) ? res.data.worktrees : [],
      error: res.data?.error ?? (!res.ok ? `获取 Worktree 列表失败 (HTTP ${res.status})` : undefined),
    };
  },

  async allocateWorktree(payload: {
    repoPath: string;
    taskId: string;
    label?: string;
  }): Promise<{ ok: boolean; worktree?: WorktreeItemClient; error?: string }> {
    const res = await reqJson<{ ok?: boolean; worktree?: WorktreeItemClient; error?: string }>(
      "/api/worktrees/allocate",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false && res.data?.worktree),
      worktree: res.data?.worktree,
      error: res.data?.error ?? (!res.ok ? `创建 Worktree 失败 (HTTP ${res.status})` : undefined),
    };
  },

  async getWorktreeDiff(id: string): Promise<WorktreeDiffResponse> {
    const res = await reqJson<WorktreeDiffResponse>(
      `/api/worktrees/${encodeURIComponent(id)}/diff`,
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      status: res.data?.status ?? "",
      diff: res.data?.diff ?? "",
      error: res.data?.error ?? (!res.ok ? `获取 Diff 失败 (HTTP ${res.status})` : undefined),
    };
  },

  async mergeWorktree(
    id: string,
    commitMessage?: string,
  ): Promise<{ ok: boolean; merged?: boolean; conflict?: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; merged?: boolean; conflict?: boolean; error?: string }>(
      `/api/worktrees/${encodeURIComponent(id)}/merge`,
      {
        method: "POST",
        body: JSON.stringify(commitMessage ? { commitMessage } : {}),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      merged: res.data?.merged,
      conflict: res.data?.conflict,
      error: res.data?.error ?? (!res.ok ? `合并分支失败 (HTTP ${res.status})` : undefined),
    };
  },

  async removeWorktree(id: string): Promise<{ ok: boolean; removedId?: string; error?: string }> {
    const res = await reqJson<{ ok?: boolean; removedId?: string; error?: string }>(
      `/api/worktrees/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      removedId: res.data?.removedId,
      error: res.data?.error ?? (!res.ok ? `清理 Worktree 失败 (HTTP ${res.status})` : undefined),
    };
  },

  // --- Live Browser (Electron background / Real Chrome CDP, per-room & shared Profiles) ---
  async browserStatus(roomId?: string): Promise<LiveBrowserStatusResponse> {
    const qs = roomId ? `?roomId=${encodeURIComponent(roomId)}` : "";
    const res = await reqJson<LiveBrowserStatusResponse>(`/api/browser/status${qs}`);
    if (!res.ok || !res.data) {
      return {
        ok: false,
        running: false,
        url: "",
        title: "",
        tabs: [],
        roomId,
        profileDir: "",
        chromeAvailable: false,
        error: res.data?.error ?? (!res.ok ? `获取浏览器状态失败 (HTTP ${res.status})` : undefined),
      };
    }
    return {
      ...res.data,
      ok: res.data.ok !== false,
      running: Boolean(res.data.running),
      tabs: Array.isArray(res.data.tabs) ? res.data.tabs : [],
      profiles: Array.isArray(res.data.profiles) ? res.data.profiles : undefined,
    };
  },

  async browserLaunch(
    url?: string,
    roomId?: string,
    profileId?: string,
  ): Promise<LiveBrowserStatusResponse> {
    const body: Record<string, string> = {};
    if (url) body.url = url;
    if (roomId) body.roomId = roomId;
    if (profileId) body.profileId = profileId;
    const res = await reqJson<LiveBrowserStatusResponse>("/api/browser/launch", {
      method: "POST",
      body: JSON.stringify(body),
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
        profileDir: "",
        chromeAvailable: false,
        error: res.data?.error ?? (!res.ok ? `启动实时浏览器失败 (HTTP ${res.status})` : undefined),
      };
    }
    return {
      ...res.data,
      ok: res.data.ok !== false,
      running: Boolean(res.data.running),
      tabs: Array.isArray(res.data.tabs) ? res.data.tabs : [],
      profiles: Array.isArray(res.data.profiles) ? res.data.profiles : undefined,
    };
  },

  async browserNavigate(
    url: string,
    roomId?: string,
    tabId?: string,
  ): Promise<LiveBrowserStatusResponse> {
    const body: Record<string, string> = { url };
    if (roomId) body.roomId = roomId;
    if (tabId) body.tabId = tabId;
    const res = await reqJson<LiveBrowserStatusResponse>("/api/browser/navigate", {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (!res.ok || !res.data) {
      return {
        ok: false,
        running: false,
        url,
        title: "",
        tabs: [],
        roomId,
        profileDir: "",
        chromeAvailable: true,
        error: res.data?.error ?? (!res.ok ? `跳转失败 (HTTP ${res.status})` : undefined),
      };
    }
    return {
      ...res.data,
      ok: res.data.ok !== false,
      running: Boolean(res.data.running),
      tabs: Array.isArray(res.data.tabs) ? res.data.tabs : [],
      profiles: Array.isArray(res.data.profiles) ? res.data.profiles : undefined,
    };
  },

  async browserScreenshot(
    roomId?: string,
    tabId?: string,
  ): Promise<LiveBrowserScreenshotResponse> {
    const params = new URLSearchParams();
    if (roomId) params.set("roomId", roomId);
    if (tabId) params.set("tabId", tabId);
    const qs = params.toString();
    const res = await reqJson<LiveBrowserScreenshotResponse>(
      `/api/browser/screenshot${qs ? `?${qs}` : ""}`,
    );
    if (!res.ok || !res.data) {
      return {
        ok: false,
        dataUrl: "",
        width: 1280,
        height: 840,
        url: "",
        title: "",
        roomId,
        error: res.data?.error ?? (!res.ok ? `获取画面失败 (HTTP ${res.status})` : undefined),
      };
    }
    return {
      ...res.data,
      ok: res.data.ok !== false,
    };
  },

  async browserAction(
    payload: LiveBrowserActionPayload & { activate?: boolean },
  ): Promise<{
    ok: boolean;
    url?: string;
    title?: string;
    tabs?: LiveBrowserTabInfo[];
    roomId?: string;
    profileId?: string;
    profile?: BrowserProfileInfo;
    profiles?: BrowserProfileInfo[];
    detached?: boolean;
    activeBotName?: string | null;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      url?: string;
      title?: string;
      tabs?: LiveBrowserTabInfo[];
      roomId?: string;
      profileId?: string;
      profile?: BrowserProfileInfo;
      profiles?: BrowserProfileInfo[];
      detached?: boolean;
      activeBotName?: string | null;
      error?: string;
    }>("/api/browser/action", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      url: res.data?.url,
      title: res.data?.title,
      tabs: Array.isArray(res.data?.tabs) ? res.data?.tabs : undefined,
      roomId: res.data?.roomId,
      profileId: res.data?.profileId,
      profile: res.data?.profile,
      profiles: Array.isArray(res.data?.profiles) ? res.data?.profiles : undefined,
      detached: res.data?.detached,
      activeBotName: res.data?.activeBotName,
      error: res.data?.error ?? (!res.ok ? `操作失败 (HTTP ${res.status})` : undefined),
    };
  },

  async openLiveBrowserHeaded(
    roomId?: string,
    url?: string,
    profileId?: string,
  ): Promise<LiveBrowserStatusResponse> {
    const body: Record<string, string> = {};
    if (roomId) body.roomId = roomId;
    if (url) body.url = url;
    if (profileId) body.profileId = profileId;
    const res = await reqJson<LiveBrowserStatusResponse>("/api/browser/open-headed", {
      method: "POST",
      body: JSON.stringify(body),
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
        profileDir: "",
        chromeAvailable: false,
        error: res.data?.error ?? (!res.ok ? `启动真实 Chrome 失败 (HTTP ${res.status})` : undefined),
      };
    }
    return {
      ...res.data,
      ok: res.data.ok !== false,
      running: Boolean(res.data.running),
      tabs: Array.isArray(res.data.tabs) ? res.data.tabs : [],
      profiles: Array.isArray(res.data.profiles) ? res.data.profiles : undefined,
    };
  },

  async browserStop(roomId?: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>("/api/browser/stop", {
      method: "POST",
      body: JSON.stringify(roomId ? { roomId } : {}),
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `停止浏览器失败 (HTTP ${res.status})` : undefined),
    };
  },

  async browserProfiles(): Promise<{
    ok: boolean;
    profiles: BrowserProfileInfo[];
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      profiles?: BrowserProfileInfo[];
      error?: string;
    }>("/api/browser/profiles");
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      profiles: Array.isArray(res.data?.profiles) ? res.data.profiles : [],
      error: res.data?.error ?? (!res.ok ? `获取账号身份失败 (HTTP ${res.status})` : undefined),
    };
  },

  async browserCookies(
    roomId?: string,
    profileId?: string,
  ): Promise<{
    ok: boolean;
    cookies: Array<{
      name: string;
      value: string;
      domain: string;
      path: string;
      secure?: boolean;
      httpOnly?: boolean;
      sameSite?: "no_restriction" | "lax" | "strict" | "unspecified";
      expirationDate?: number;
      url?: string;
    }>;
    count: number;
    error?: string;
  }> {
    const params = new URLSearchParams();
    if (roomId) params.set("roomId", roomId);
    if (profileId) params.set("profileId", profileId);
    const qs = params.toString();
    const res = await reqJson<{
      ok?: boolean;
      cookies?: Array<{
        name: string;
        value: string;
        domain: string;
        path: string;
        secure?: boolean;
        httpOnly?: boolean;
        sameSite?: "no_restriction" | "lax" | "strict" | "unspecified";
        expirationDate?: number;
        url?: string;
      }>;
      count?: number;
      error?: string;
    }>(`/api/browser/cookies${qs ? `?${qs}` : ""}`);
    const cookies = Array.isArray(res.data?.cookies) ? res.data.cookies : [];
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      cookies,
      count: typeof res.data?.count === "number" ? res.data.count : cookies.length,
      error: res.data?.error ?? (!res.ok ? `获取浏览器登录态失败 (HTTP ${res.status})` : undefined),
    };
  },

  async browserCreateProfile(name: string): Promise<{
    ok: boolean;
    profile?: BrowserProfileInfo;
    profileId?: string;
    profiles?: BrowserProfileInfo[];
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      profile?: BrowserProfileInfo;
      profileId?: string;
      profiles?: BrowserProfileInfo[];
      error?: string;
    }>("/api/browser/profiles", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      profile: res.data?.profile,
      profileId: res.data?.profileId,
      profiles: Array.isArray(res.data?.profiles) ? res.data.profiles : undefined,
      error: res.data?.error ?? (!res.ok ? `新建账号身份失败 (HTTP ${res.status})` : undefined),
    };
  },

  async listWorkflowNets(): Promise<WorkflowNetDefinition[]> {
    const res = await reqJson<{
      ok?: boolean;
      nets?: WorkflowNetDefinition[];
      workflowNets?: WorkflowNetDefinition[];
    }>("/api/workflow-nets");
    const list = res.data?.workflowNets ?? res.data?.nets;
    return res.ok && Array.isArray(list) ? list : [];
  },

  async createWorkflowNet(
    payload: Partial<WorkflowNetDefinition>,
  ): Promise<{ ok: boolean; net?: WorkflowNetDefinition; error?: string }> {
    const res = await reqJson<{ ok?: boolean; net?: WorkflowNetDefinition; error?: string }>(
      "/api/workflow-nets",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      net: res.data?.net,
      error: res.data?.error ?? (!res.ok ? `创建工作流网络失败 (HTTP ${res.status})` : undefined),
    };
  },

  async updateWorkflowNet(
    id: string,
    patch: Partial<WorkflowNetDefinition>,
  ): Promise<{ ok: boolean; net?: WorkflowNetDefinition; error?: string }> {
    const res = await reqJson<{ ok?: boolean; net?: WorkflowNetDefinition; error?: string }>(
      `/api/workflow-nets/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      net: res.data?.net,
      error: res.data?.error ?? (!res.ok ? `更新工作流网络失败 (HTTP ${res.status})` : undefined),
    };
  },

  async deleteWorkflowNet(id: string): Promise<{ ok: boolean; error?: string }> {
    const res = await reqJson<{ ok?: boolean; error?: string }>(
      `/api/workflow-nets/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      error: res.data?.error ?? (!res.ok ? `删除工作流网络失败 (HTTP ${res.status})` : undefined),
    };
  },

  async generateWorkflowNet(payload: {
    prompt: string;
    threadId?: string | null;
    projectId?: string | null;
  }): Promise<{ ok: boolean; net?: WorkflowNetDefinition; error?: string }> {
    const res = await reqJson<{ ok?: boolean; net?: WorkflowNetDefinition; error?: string }>(
      "/api/workflow-nets/generate",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      net: res.data?.net,
      error: res.data?.error ?? (!res.ok ? `生成工作流网络失败 (HTTP ${res.status})` : undefined),
    };
  },

  async distillWorkflowNet(payload: {
    threadId: string;
    name?: string;
    hint?: string;
  }): Promise<{ ok: boolean; net?: WorkflowNetDefinition; error?: string }> {
    const res = await reqJson<{ ok?: boolean; net?: WorkflowNetDefinition; error?: string }>(
      "/api/workflow-nets/distill",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      net: res.data?.net,
      error: res.data?.error ?? (!res.ok ? `沉淀工作流失败 (HTTP ${res.status})` : undefined),
    };
  },

  async runWorkflowNet(
    id: string,
    payload: {
      threadId: string;
      inputText?: string;
      triggerInput?: string;
      requesterName?: string;
      async?: boolean;
      includeRecentContext?: boolean;
    },
  ): Promise<{ ok: boolean; run?: WorkflowNetRun; error?: string }> {
    const res = await reqJson<{ ok?: boolean; run?: WorkflowNetRun; error?: string }>(
      `/api/workflow-nets/${encodeURIComponent(id)}/run`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      run: res.data?.run,
      error: res.data?.error ?? (!res.ok ? `运行工作流网络失败 (HTTP ${res.status})` : undefined),
    };
  },

  async runEphemeralWorkflowNet(payload: {
    threadId: string;
    name?: string;
    nodes: WorkflowNetNode[];
    edges: WorkflowNetEdge[];
    triggerInput?: string;
    requesterName?: string;
    async?: boolean;
    includeRecentContext?: boolean;
  }): Promise<{ ok: boolean; run?: WorkflowNetRun; error?: string }> {
    const res = await reqJson<{ ok?: boolean; run?: WorkflowNetRun; error?: string }>(
      "/api/workflow-nets/run-ephemeral",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      run: res.data?.run,
      error: res.data?.error ?? (!res.ok ? `运行临时工作流失败 (HTTP ${res.status})` : undefined),
    };
  },

  async listWorkflowNetRuns(threadId?: string): Promise<WorkflowNetRun[]> {
    const qs = threadId ? `?threadId=${encodeURIComponent(threadId)}` : "";
    const res = await reqJson<{ ok?: boolean; runs?: WorkflowNetRun[] }>(`/api/workflow-nets/runs${qs}`);
    return res.ok && Array.isArray(res.data?.runs) ? res.data.runs : [];
  },

  async resolveWorkflowNetGate(
    runId: string,
    decision: "approve" | "reject",
    comment?: string,
  ): Promise<{ ok: boolean; run?: WorkflowNetRun; error?: string }> {
    const res = await reqJson<{ ok?: boolean; run?: WorkflowNetRun; error?: string }>(
      `/api/workflow-nets/runs/${encodeURIComponent(runId)}/gate`,
      {
        method: "POST",
        body: JSON.stringify(comment !== undefined ? { decision, comment } : { decision }),
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      run: res.data?.run,
      error: res.data?.error ?? (!res.ok ? `审批操作失败 (HTTP ${res.status})` : undefined),
    };
  },

  async cancelWorkflowNetRun(runId: string): Promise<{ ok: boolean; run?: WorkflowNetRun; error?: string }> {
    const res = await reqJson<{ ok?: boolean; run?: WorkflowNetRun; error?: string }>(
      `/api/workflow-nets/runs/${encodeURIComponent(runId)}/cancel`,
      {
        method: "POST",
        body: "{}",
      },
    );
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      run: res.data?.run,
      error: res.data?.error ?? (!res.ok ? `取消运行失败 (HTTP ${res.status})` : undefined),
    };
  },

  async ingestSharedFiles(payload: {
    threadId: string;
    filePaths?: string[];
    text?: string;
    url?: string;
  }): Promise<{ ok: boolean; messageId?: string; ingestedCount?: number; error?: string }> {
    const res = await reqJson<{
      ok?: boolean;
      messageId?: string;
      message?: { id?: string };
      ingestedCount?: number;
      uploadedCount?: number;
      error?: string;
    }>("/api/share/ingest-files", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      messageId: res.data?.messageId ?? res.data?.message?.id,
      ingestedCount: res.data?.ingestedCount ?? res.data?.uploadedCount ?? 0,
      error: res.data?.error ?? (!res.ok ? `转发失败 (HTTP ${res.status})` : undefined),
    };
  },

  async getFriendRemoteControlPermission(friendId: string): Promise<{
    ok: boolean;
    allowIncomingControl: boolean;
    peerAllowsOutgoingControl: boolean | null;
    peerOnline?: boolean;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      allowIncomingControl?: boolean;
      peerAllowsOutgoingControl?: boolean | null;
      peerAllowsMyControl?: boolean | null;
      peerOnline?: boolean;
      error?: string;
    }>(`/api/friends/${encodeURIComponent(friendId)}/remote-control-permission`);
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      allowIncomingControl: Boolean(res.data?.allowIncomingControl),
      peerAllowsOutgoingControl:
        res.data?.peerAllowsOutgoingControl ?? res.data?.peerAllowsMyControl ?? null,
      peerOnline: res.data?.peerOnline,
      error: res.data?.error ?? (!res.ok ? `获取远程控制权限失败 (HTTP ${res.status})` : undefined),
    };
  },

  async setFriendRemoteControlPermission(
    friendId: string,
    allowIncomingControl: boolean,
  ): Promise<{
    ok: boolean;
    allowIncomingControl: boolean;
    peerAllowsOutgoingControl: boolean | null;
    peerOnline?: boolean;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      allowIncomingControl?: boolean;
      peerAllowsOutgoingControl?: boolean | null;
      peerAllowsMyControl?: boolean | null;
      peerOnline?: boolean;
      error?: string;
    }>(`/api/friends/${encodeURIComponent(friendId)}/remote-control-permission`, {
      method: "PATCH",
      body: JSON.stringify({ allowIncomingControl }),
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      allowIncomingControl:
        res.data?.allowIncomingControl !== undefined
          ? Boolean(res.data.allowIncomingControl)
          : allowIncomingControl,
      peerAllowsOutgoingControl:
        res.data?.peerAllowsOutgoingControl ?? res.data?.peerAllowsMyControl ?? null,
      peerOnline: res.data?.peerOnline,
      error: res.data?.error ?? (!res.ok ? `更新远程控制权限失败 (HTTP ${res.status})` : undefined),
    };
  },

  async triggerHeartbeatTestBriefing(): Promise<{
    ok: boolean;
    summary?: string;
    createdCount?: number;
    error?: string;
  }> {
    const res = await reqJson<{
      ok?: boolean;
      summary?: string;
      createdCount?: number;
      error?: string;
    }>("/api/assistant/heartbeat/test-briefing", {
      method: "POST",
      body: "{}",
    });
    return {
      ok: Boolean(res.ok && res.data?.ok !== false),
      summary: res.data?.summary,
      createdCount: res.data?.createdCount,
      error: res.data?.error ?? (!res.ok ? `测试简报发送失败 (HTTP ${res.status})` : undefined),
    };
  },

  async resolveClipboardFiles(payload: {
    docIds?: string[];
    attachmentIds?: string[];
    fileUrls?: string[];
  }): Promise<{ ok: boolean; filePaths: string[]; error?: string }> {
    return resolveClipboardFiles(payload);
  },

  async copyItemsToSystemClipboard(payload: {
    docIds?: string[];
    attachmentIds?: string[];
    fileUrls?: string[];
    fallbackText?: string;
  }): Promise<{ ok: boolean; count: number; error?: string }> {
    return copyItemsToSystemClipboard(payload);
  },

  getDocExportUrl(docId: string, format: "pdf" | "md" | "csv"): string {
    return getDocExportUrl(docId, format);
  },
};

export interface ResolveClipboardFilesPayload {
  docIds?: string[];
  attachmentIds?: string[];
  fileUrls?: string[];
}

export async function resolveClipboardFiles(
  payload: ResolveClipboardFilesPayload,
): Promise<{ ok: boolean; filePaths: string[]; error?: string }> {
  const res = await reqJson<{ ok?: boolean; filePaths?: string[]; error?: string }>(
    "/api/docs/resolve-clipboard-files",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  const filePaths = Array.isArray(res.data?.filePaths)
    ? res.data.filePaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
    : [];
  return {
    ok: Boolean(res.ok && res.data?.ok !== false && filePaths.length > 0),
    filePaths,
    error: res.data?.error,
  };
}

export async function copyItemsToSystemClipboard(
  payload: ResolveClipboardFilesPayload & { fallbackText?: string },
): Promise<{ ok: boolean; count: number; error?: string }> {
  const { fallbackText, ...resolvePayload } = payload;
  const resolved = await resolveClipboardFiles(resolvePayload);
  const filePaths = resolved.filePaths;

  if (filePaths.length > 0) {
    const copyMulti =
      window.threePaceDesktop?.copyFilesToClipboard ?? window.threePace?.copyFilesToClipboard;
    if (typeof copyMulti === "function") {
      try {
        const res = await copyMulti(filePaths);
        if (res?.ok) {
          return { ok: true, count: res.count ?? filePaths.length };
        }
      } catch {
        // Fall through to single-file or browser clipboard fallback
      }
    }
    if (filePaths.length === 1 && filePaths[0] && typeof window.threePace?.copyFileToClipboard === "function") {
      try {
        const ok = await window.threePace.copyFileToClipboard(filePaths[0]);
        if (ok) return { ok: true, count: 1 };
      } catch {
        // Fall through to browser clipboard fallback
      }
    }
  }

  // Graceful fallback in plain browser mode or when native file copy is unavailable
  const textCandidates = [
    fallbackText?.trim(),
    ...(payload.fileUrls ?? []).filter((u) => typeof u === "string" && u.trim().length > 0),
    ...filePaths,
  ].filter((v): v is string => Boolean(v));

  if (textCandidates.length > 0 && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      const textToCopy = fallbackText?.trim() ? fallbackText.trim() : textCandidates.join("\n");
      await navigator.clipboard.writeText(textToCopy);
      const count = Math.max(
        filePaths.length,
        payload.docIds?.length ?? 0,
        payload.attachmentIds?.length ?? 0,
        payload.fileUrls?.length ?? 0,
        1,
      );
      return { ok: true, count };
    } catch {
      // ignore
    }
  }

  return { ok: false, count: 0, error: resolved.error || "复制失败" };
}

export function getDocExportUrl(docId: string, format: "pdf" | "md" | "csv"): string {
  return `${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/export?format=${format}`;
}

export interface IdeTerminalSessionInfo {
  id: string;
  cwd: string;
  alive: boolean;
  cols?: number;
  rows?: number;
}

export interface IdeTerminalChunk {
  seq: number;
  data: string;
}

export interface IdeTerminalOutputResponse {
  ok: boolean;
  alive: boolean;
  exitCode: number | null;
  chunks: IdeTerminalChunk[];
  latestSeq: number;
  error?: string;
}

export interface WorktreeItemClient {
  id: string;
  repoPath: string;
  worktreePath: string;
  branchName: string;
  taskId: string;
  label?: string;
  createdAt?: number;
  exists?: boolean;
}

export interface WorktreeDiffResponse {
  ok: boolean;
  status: string;
  diff: string;
  error?: string;
}

export interface CloudSyncServerStatsClient {
  usedBytes: number;
  maxTotalStorageBytes: number;
  maxBlobBytes: number;
  activeTokens: number;
  envelopeCount: number;
  blobCount: number;
}

export type CloudSyncConfigClient = CloudSyncConfig & {
  hasAdminSecret?: boolean;
};

export interface CloudSyncTestResult {
  ok: boolean;
  reachable: boolean;
  latencyMs?: number;
  stats?: CloudSyncServerStatsClient;
  error?: string;
}

export interface CloudSyncShareResult {
  ok: boolean;
  grant?: CloudSyncShareGrant;
  config?: CloudSyncConfigClient;
  error?: string;
}

export interface CloudSyncSyncNowResult {
  ok: boolean;
  pushedCount?: number;
  pulledCount?: number;
  lastSyncedAt?: number | null;
  error?: string;
}

export interface RuntimeActiveJobsResponse {
  activeLoops: Array<{
    id: string;
    threadId?: string;
    botId?: string;
    title?: string;
    goalPrompt?: string;
    currentRound?: number;
    maxRounds?: number | null;
    status?: string;
  }>;
  activeTaskLines: Array<{
    id: string;
    threadId?: string;
    title?: string;
    phase?: string;
    status?: string;
  }>;
  activeRuns: Array<{
    id?: string;
    threadId?: string;
    botId?: string;
    botName?: string;
    label?: string;
  }>;
  safeToRestart: boolean;
}

export interface StorageAndUsageStatsClient {
  dbBytes: number;
  totalBytes: number;
  counts: {
    bots: number;
    groups: number;
    threads: number;
    messages: number;
    docs: number;
    miniApps: number;
    routines: number;
  };
  usage: {
    totalMessages: number;
    botMessages: number;
    activeBots: number;
  };
}

export interface ThreePaceBackupImportResult {
  ok: boolean;
  imported?: {
    bots: number;
    groups: number;
    docs: number;
    miniApps: number;
    routines: number;
    friends: number;
    projects: number;
  };
  error?: string;
}

export interface UserSettingsClient {
  profile: { name: string; aboutMe: string; aboutMeItems?: AboutMeMemoryItem[]; launchAtLogin: boolean };
  appearance: {
    theme: "light" | "dark";
    sendKey: "enter" | "cmd_enter";
    notifications: boolean;
    sound: boolean;
    chatWidth: "normal" | "wide";
    fontSize: "sm" | "md" | "lg";
    density: "compact" | "comfortable";
  };
  p2p: { relayFallback: boolean; remoteAccess: boolean };
  voice: {
    ttsEnabled: boolean;
    ttsAutoRead: boolean;
    ttsRate: number;
    ttsVoice: string;
    whisperPythonPath: string;
    polishEnabled?: boolean;
    polishModel?: string;
  };
  security: { readDefaultAllow: boolean; writeConfirmCard: boolean; shieldPrivateMem: boolean };
  ai: {
    fallbackModel: string;
    cadencePreview: boolean;
    groupTimeoutSec: number;
    maxConcurrency: number;
    turnTimeoutSec?: number;
    workerDefaultTier?: "T1" | "T2" | "T3" | "T4";
  };
}

export interface MaskedVaultKeyClient {
  id: string;
  name: string;
  hint: string;
  updatedAt: number;
}

export interface SettingsPayloadResponse {
  ok: boolean;
  settings: UserSettingsClient;
  vault: MaskedVaultKeyClient[];
  dataDir: string;
  stats?: StorageAndUsageStatsClient;
}

export interface PairingInfoClient {
  ok: boolean;
  lanIp: string;
  port: number;
  mobileUrl: string;
  localUrl: string;
  qrSvg: string;
  irohNodeId: string;
  p2pOnline: boolean;
  deviceName: string;
  pairedDevices: Array<{ id: string; name: string; platform: string; online: boolean; lastSeenAt: number }>;
}

export type TailscaleStateClient = "running" | "stopped" | "needs_login" | "missing";

export type TunnelStatusClient =
  | "disabled"
  | "starting"
  | "connected"
  | "custom_domain"
  | "tailscale_missing"
  | "tailscale_stopped"
  | "needs_login"
  | "error";

export interface PairedMobileDeviceClient {
  id: string;
  name: string;
  platform: "ios" | "android" | "mac" | "web" | string;
  createdAt?: number;
  lastSeenAt: number;
  online: boolean;
  channel?: "lan" | "tailscale" | "remote";
  tokenPreview?: string;
  credentialType?: "device" | "shared";
}

export interface MobileConnectStatusClient {
  ok: boolean;
  devCockpit?: boolean;
  lanUrl: string;
  tunnelEnabled: boolean;
  tunnelStatus: TunnelStatusClient;
  tunnelUrl: string | null;
  customDomain: string;
  pairToken: string;
  pairTokenCreatedAt?: number;
  pairTokenRotatedAt?: number | null;
  pairUri: string;
  pairQrSvg: string;
  requireLanAuth: boolean;
  remoteControlEnabled: boolean;
  tailscaleInstalled: boolean;
  tailscaleConnected?: boolean;
  tailscaleState: TailscaleStateClient;
  tailscaleIp: string | null;
  tailscaleDnsName: string | null;
  tailscaleMagicDns?: string | null;
  tailscaleUrl?: string | null;
  tailscaleAuthUrl: string | null;
  forwardedPorts?: number[];
  tailscaleInheritedFromProd?: boolean;
  tailscaleDevForwardReady?: boolean;
  prodTailscaleIp?: string | null;
  prodTailscaleDnsName?: string | null;
  pairedDevices?: PairedMobileDeviceClient[];
  deviceName: string;
  installHint?: string;
  lastError?: string | null;
}

export interface RemoteControlActionLogClient {
  id: string;
  action: string;
  detail: string;
  at: number;
  ok: boolean;
}

export interface RemoteControlStatusClient {
  ok: boolean;
  enabled: boolean;
  platform: string;
  hostname: string;
  uptimeSec: number;
  cpuLoad: [number, number, number];
  memory: {
    totalBytes: number;
    usedBytes: number;
    usedPct: number;
  };
  battery: {
    pct: number;
    charging: boolean;
  } | null;
  frontmostApp: string | null;
  caffeinateActive: boolean;
  recentActions: RemoteControlActionLogClient[];
}

export interface P2pSyncStatusClient {
  ok: boolean;
  nodeId: string;
  online: boolean;
  backgroundPullRunning: boolean;
  lastPullAt: number | null;
  deliveredCount: number;
  receivedCount: number;
  deduplicatedCount: number;
}

export type UserPresence = "online" | "focus" | "busy";

export interface PeerProfileData {
  nodeId?: string;
  irohNodeId?: string;
  name?: string;
  bio?: string;
  avatarUrl?: string | null;
  presence?: UserPresence;
  publicBots?: Array<{ id: string; name: string; title?: string; avatarUrl?: string | null }>;
}

export interface PeerProfileLookupResult {
  ok: boolean;
  online?: boolean;
  reachable?: boolean;
  nodeId?: string;
  irohNodeId?: string;
  shareCard?: string;
  name?: string;
  bio?: string;
  avatarUrl?: string | null;
  presence?: UserPresence;
  publicBots?: Array<{ id: string; name: string; title?: string; avatarUrl?: string | null }>;
  profile?: PeerProfileData | null;
  error?: string;
}

export interface MyFriendCardClient {
  ok: boolean;
  online?: boolean;
  nodeId: string;
  shareCard: string;
  name?: string;
  bio?: string;
  avatarUrl?: string | null;
  presence?: UserPresence;
  friendQrUri: string;
  friendQrSvg: string;
}

export interface UpdateMyProfilePayload {
  name?: string;
  bio?: string;
  avatarUrl?: string | null;
  presence?: UserPresence;
  publicBotIds?: string[];
}

export type InboxItemKind =
  | "friend_request"
  | "group_invite"
  | "resource_shared"
  | "friend_removed"
  | "group_removed";

export interface InboxEmailThreadMessage {
  id: string;
  from: string;
  to?: string;
  subject?: string;
  date: string;
  timestampMs?: number;
  body: string;
  isSent?: boolean;
}

export interface InboxItemClient {
  id: string;
  kind: InboxItemKind;
  status?: "pending" | "accepted" | "ignored" | "read";
  read?: boolean;
  createdAt: number;
  fromNodeId?: string;
  fromFriendId?: string;
  fromName?: string;
  fromAvatarUrl?: string | null;
  greeting?: string;
  groupId?: string;
  groupName?: string;
  threadId?: string;
  projectName?: string;
  docId?: string;
  docTitle?: string;
  miniAppId?: string;
  miniAppName?: string;
  resourceKind?: "doc" | "mini_app" | "project" | "folder";
  resourceId?: string;
  resourceTitle?: string;
  summary?: string;
  bucket?: "reminders" | "mailbox";
  sourceChannel?: "internal" | "gmail" | "feishu" | "lark" | "wechat" | "whatsapp" | "telegram" | "imessage" | "slack" | "discord";
  feedback?: "always" | "less" | null;
  syncedProjectCount?: number;
  syncedDocCount?: number;
  syncedMiniAppCount?: number;
  message?: string;
  category?: "program_push" | "invite" | "approval" | "email" | "proactive_push" | string;
  title?: string;
  body?: string;
  draftReply?: string;
  fromEmail?: string;
  emailSubject?: string;
  emailTo?: string;
}
