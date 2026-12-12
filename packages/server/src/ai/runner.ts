import { execFile } from "node:child_process";
import { renderPdfCapsuleForBot } from "../runtime/pdf-ai-context.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  type AiEngineId,
  type AppBootstrapSnapshot,
  BUILTIN_SKILL_I18N,
  type Bot,
  type BotTurnPhase,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
  type DocKind,
  type FileContextCapsule,
  type Group,
  type LiveTaskBlindResult,
  type LiveTaskCardPayload,
  type LiveTaskWorkerSlot,
  type Message,
  type MessageDocRef,
  type RemoteBotRuntimeSnapshot,
  type ReviewDiffItem,
  type RhythmApprovalMode,
  type RhythmDesignFirst,
  type RhythmEffort,
  type RhythmExecution,
  type RhythmModelTier,
  type RhythmSpecSplit,
  type RhythmVerification,
  SERVER_PORT,
  type ScoreboardDomainId,
  type SkillItem,
  type SubagentRun,
  type TaskLineItem,
  type TeamCustomPermission,
  type TeamPermissionDomain,
  type TeamPermissionsConfig,
  type ThinkingModulePreset,
  type WorkerDefaultTier,
  type WorkflowDefinition,
  type WorkflowExecutionMode,
  type WorkflowTopMode,
  normalizeDesignFirstMode,
  compileSkillForModel,
  mapWorkflowEffortToNative,
  DocItem,
} from "@3pace/shared";
import { saveUploadedAttachment } from "../attachments.ts";
import {
  clearOrCompactThread,
  pushBotTurnStatusToP2pIfRegistered,
  pushMessageToP2pIfRegistered,
  type P2pBotTurnStatusStep,
  type P2pBotTurnStatusToolCall,
} from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import { getActiveKernelBridge, type BridgeTurnEndOptions } from "../kernel-bridge.ts";
import { makeId } from "../permissions.ts";
import { evaluateDocAccess, resolveVaultActor, type VaultActor } from "../vault/doc-access.ts";
import { gateLegacyCapsule, renderResolvedCapsules, resolveExecutionCapsules } from "../file-center-guards.ts";
import { guardExecutionDirs, isLegacyWorkbenchPath } from "../legacy-paths.ts";
import { authorizeCapsuleRead, isPathInsideAnyRoot, renderDocSelectionForBot, renderSheetSelectionForBot, resolveCanonicalPathForBoundary } from "../tool-doc-ops.ts";
import {
  type WorkerCustomRunner,
  abortTaskLineWorkers,
  removeTaskNeedsYouInDraft,
  spawnWorkers,
  upsertTaskNeedsYouInDraft,
} from "../runtime/assignments.ts";
import {
  hasConnectedComposioEmailSync,
  resolveComposioEmailConnected,
} from "../runtime/composio.ts";
import { getActiveLanguagePack } from "../runtime/i18n-packs.ts";
import { isImPluginId, listImPlugins, queryImPluginMessages } from "../runtime/im-plugins.ts";
import { savePersistentMemory, type SaveMemoryAction, type SaveMemoryScope } from "../runtime/memory-ops.ts";
import {
  classifyMessagePushKind,
  notifyPairedMobiles,
  shouldSkipMutedGroupNotification,
} from "../runtime/push-notify.ts";
import { listVaultKeys, loadUserSettings } from "../runtime/settings-store.ts";
import { createWakeup } from "../runtime/wakeups.ts";
import {
  detectPromptScoreboardDomain,
  normalizeRhythmModelTierToId,
  resolveAdaptiveWorkerTier,
  resolveModelForTier,
  resolveTopModelsForTier,
} from "./aa-sync.ts";
import { isCadencePreviewEnabled, runCadencePreview } from "./cadence-preview.ts";
import {
  acquireEngineIpSlot,
  evaluateAccountQuotaGuard,
  findNextAvailableSameEngineAccount,
  getEngineStatuses,
  isAccountRateLimited,
  isRateLimitOrQuotaError,
  markAccountRateLimited,
  resolveAccountExecutionContext,
  resolveAntigravityAcpBinary,
  resolveApiCredentials,
  resolveBestAvailableAccountForModel,
  resolveCliBinary,
  resolveGrokCliBinary,
  resolveLocalEngineConfig,
  resolveOpenCodeBinary,
} from "./engines.ts";
import { issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { generateImage, generateVideo } from "./media-gen.ts";
import {
  type CliEngineId,
  type CliToolEvent,
  type LlmTokenUsage,
  type OpenAiToolDefinition,
  type OpenAiToolExecutor,
  type StreamRunHandle,
  dedupeRepeatedFinalText,
  deduplicateRepeatedBotReply,
  isApiOnlyHarnessEngine,
  isOpenAiCompatibleEngine,
  killChildProcessGroup,
  runCliEngine,
  runLocalOpenAiStream,
  runOllamaStream,
  runOpenAiStream,
  runOpenCodeHarness,
} from "./stream-exec.ts";
import {
  type ScopedDiscussionState,
  type TurnPermissionMode,
  buildTurnPolicyDirective,
  isApprovalTierPermissionMode,
  isNonDiscussPermissionMode,
  resolveTurnPolicy,
} from "../chat/turn-policy.ts";
import {
  type ThinkingHeartbeatHandle,
  computeEffectiveInputTokens,
  createTurnPidTracker,
  finalizeLiveTaskCardOnTurnEnd,
  isPreservedInteractiveCardPhase,
  resolveActiveTurnPid,
  resolveRecentThreadInputTokens,
  shouldSkipCliResumeForTurn,
  startThinkingHeartbeat,
} from "./turn-runtime.ts";

import {
  type CollabMcpBridgeConfig,
  type ResolvedChildNodeBinary,
  ensureAntigravityCollabMcpRegistered,
  ensureGeminiCollabMcpRegistered,
  prepareCollabMcpBridge,
  resolveEffectiveExecutionDirs,
  resolveNodeBinaryForChild,
  resolveThreadExecutionWorkspace,
} from "./mcp-bridge.ts";
import {
  MAX_RECORDED_TOOL_CALLS,
  MAX_TASK_LINES,
  type ParsedWorkflowPlan,
  attachToolCallsSnapshot,
  buildMandatoryWorkflowDirective,
  buildSilentPlanningPrompt,
  emitTurnCompleteOnce,
  ensureLiveTaskCardForP2pInDraft,
  finalizeMessageLiveTaskCard,
  hasActiveLiveWorkers,
  isReadOnlyQueryPrompt,
  isWorkflowOrchestratedTurn,
  markRunningSubagentStepsDoneInDraft,
  markRunningToolCallsDone,
  mirrorStepsToLiveTaskCardInDraft,
  normalizeSyncedToolName,
  parseStructuredWorkflowPlan,
  parseToolStatus,
  recordToolStatusOnRun,
  resolveBotAutoApprove,
  resolveEffectiveWorkflowTopMode,
  resolveTurnWorkflowSnapshot,
  settleLinkedLiveTaskCardMessagesInDraft,
  shouldEnforceWorkflowEngine,
  sweepMessageRunningToolCalls,
  syncAutoPhaseStepsInDraft,
  syncLiveTaskCardToolCallsInDraft,
  syncToolEventToTaskLineInDraft,
  updateTaskLineOnCompletion,
} from "./workflow-mirror.ts";
import {
  type CliSessionSlot,
  buildCrossEngineIncrementalSyncBlock,
  buildResumeTurnPrompt,
  clearBotCliSessions,
  clearBotCliSessionsForThread,
  clearCliSessionSlot,
  clearStaleAntigravityCliSessions,
  cliSessionKey,
  deleteCliSessionSlot,
  getCliSessionSlot,
  registerCliSessionsHost,
  setCliSessionSlot,
  supportsCliSessionResume,
  updateCliSessionLastSeen,
} from "./cli-sessions.ts";
import {
  AUTO_COMPACT_WATERMARK_RATIO,
  CODEX_EXECUTION_IRON_RULE,
  type SplitPromptContext,
  THREEPACE_PLATFORM_HANDBOOK,
  autoMatchRelevantSkills,
  buildDynamicTurnContext,
  buildLiveEmailCapabilityDirective,
  buildSplitPromptContext,
  buildSystemContext,
  extractRawUserRequest,
  getModelContextWindowTokens,
  recordSkillUsage,
  registerPromptContextHost,
  releaseLeadAfterTurnInDraft,
  resolveLocalServerPort,
  shouldAutoCompactContext,
} from "./prompt-context.ts";
import {
  BUILTIN_AGENTIC_TOOLS,
  EPHEMERAL_READONLY_ALLOWED_TOOLS,
  FRONT_DISALLOWED_HEAVY_TOOLS,
  createBuiltinAgenticToolExecutor,
  registerAgenticToolsHost,
} from "./agentic-tools.ts";

export {
  // mcp-bridge
  type CollabMcpBridgeConfig,
  type ResolvedChildNodeBinary,
  ensureAntigravityCollabMcpRegistered,
  ensureGeminiCollabMcpRegistered,
  prepareCollabMcpBridge,
  resolveEffectiveExecutionDirs,
  resolveNodeBinaryForChild,
  resolveThreadExecutionWorkspace,
  // workflow-mirror
  type ParsedWorkflowPlan,
  buildMandatoryWorkflowDirective,
  ensureLiveTaskCardForP2pInDraft,
  isReadOnlyQueryPrompt,
  isWorkflowOrchestratedTurn,
  mirrorStepsToLiveTaskCardInDraft,
  parseStructuredWorkflowPlan,
  resolveBotAutoApprove,
  resolveEffectiveWorkflowTopMode,
  resolveTurnWorkflowSnapshot,
  settleLinkedLiveTaskCardMessagesInDraft,
  shouldEnforceWorkflowEngine,
  syncToolEventToTaskLineInDraft,
  // cli-sessions
  type CliSessionSlot,
  buildCrossEngineIncrementalSyncBlock,
  clearBotCliSessions,
  clearBotCliSessionsForThread,
  clearCliSessionSlot,
  clearStaleAntigravityCliSessions,
  cliSessionKey,
  getCliSessionSlot,
  setCliSessionSlot,
  // prompt-context
  AUTO_COMPACT_WATERMARK_RATIO,
  CODEX_EXECUTION_IRON_RULE,
  type SplitPromptContext,
  THREEPACE_PLATFORM_HANDBOOK,
  autoMatchRelevantSkills,
  buildDynamicTurnContext,
  buildLiveEmailCapabilityDirective,
  buildSplitPromptContext,
  buildSystemContext,
  getModelContextWindowTokens,
  recordSkillUsage,
  releaseLeadAfterTurnInDraft,
  resolveLocalServerPort,
  shouldAutoCompactContext,
  // agentic-tools
  BUILTIN_AGENTIC_TOOLS,
  createBuiltinAgenticToolExecutor,
};

export { deduplicateRepeatedBotReply, runLocalOpenAiStream, runOllamaStream, type TurnPermissionMode };

const execFileAsync = promisify(execFile);

export interface RecordedToolCall {
  id: string;
  name: string;
  summary: string;
  status: "running" | "done";
  startedAt: number;
  finishedAt?: number;
}

export type MessageWithToolCalls = Message & {
  toolCalls?: RecordedToolCall[];
  narrationSegments?: string[];
  usage?: LlmTokenUsage;
};


export const CODEX_AUTO_CONTINUE_PROMPT =
  "检测到仍有未完成步骤或未完成验收，请不要停下询问，直接继续完成所有剩余工作并验证通过后给出最终结果。";

export const MAX_CODEX_AUTO_CONTINUE = 2;

const CODEX_EARLY_EXIT_PHRASING_RE =
  /(?:要不要我继续|需要我继续|是否继续|如果你愿意我可以继续|接下来你可以|剩余步骤.*由你|would you like me to continue|want me to proceed|shall i continue|should i continue)/i;

const CODEX_USER_INPUT_QUESTION_RE =
  /(?:[?？]\s*["'”’)\]]*$|请确认|请告知|请提供|请问|确认一下|麻烦确认|你希望|选哪[个种]|哪种方案|是否需要我先确认|could you (?:confirm|clarify|specify|share|provide)|please (?:confirm|clarify|specify|let me know)|which (?:option|one|branch|account|environment))/i;

const CODEX_VERIFICATION_TOOL_RE =
  /\b(?:test|vitest|jest|pytest|cargo\s+test|go\s+test|typecheck|tsc|build|lint|check|verify|playwright|cypress|npm\s+run\s+(?:test|check|lint|build|typecheck)|pnpm\s+(?:test|check|lint|build|typecheck))\b/i;


const RESUME_EMAIL_QUERY_RE =
  /(?:email|e-mail|mail|gmail|outlook|inbox|邮件|邮箱|收件箱|发件箱|回复|发件人|来信|信件|再看看|看看)/i;

export function shouldInjectEmailDirectiveOnResume(
  userText: string,
  recentThreadMessages: Array<{ text?: string }> = [],
): boolean {
  if (RESUME_EMAIL_QUERY_RE.test(userText ?? "")) return true;
  const tail = recentThreadMessages.slice(-6);
  return tail.some((m) => typeof m?.text === "string" && RESUME_EMAIL_QUERY_RE.test(m.text));
}

export function isShortUserInputQuestion(text: string): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed || trimmed.length > 400) return false;
  // Lazy "should I continue?" handoffs are still early-exit phrasing, not genuine clarifying questions
  if (CODEX_EARLY_EXIT_PHRASING_RE.test(trimmed)) return false;
  return CODEX_USER_INPUT_QUESTION_RE.test(trimmed);
}

export interface CodexEarlyExitCheckInput {
  finalText: string;
  taskLine?: TaskLineItem | null;
  toolCalls?: RecordedToolCall[];
  verifyOnComplete?: boolean;
  thinkingModules?: string[] | null;
  effectiveReadOnly?: boolean;
}

export interface CodexEarlyExitCheckResult {
  shouldContinue: boolean;
  reason: "pending_steps" | "early_exit_phrasing" | "missing_verification" | null;
}

export function detectCodexEarlyExit(input: CodexEarlyExitCheckInput): CodexEarlyExitCheckResult {
  if (input.effectiveReadOnly === true) {
    return { shouldContinue: false, reason: null };
  }
  if (isShortUserInputQuestion(input.finalText)) {
    return { shouldContinue: false, reason: null };
  }

  const tl = input.taskLine ?? null;
  // (a) Active TaskLine still has pending synced steps
  if (tl && Array.isArray(tl.steps)) {
    const hasPendingSyncedStep = tl.steps.some(
      (s) =>
        (s.id.startsWith("sync_step_") ||
          s.id.startsWith("sync_task_") ||
          s.id.startsWith("subagent_")) &&
        s.status === "pending",
    );
    if (hasPendingSyncedStep) {
      return { shouldContinue: true, reason: "pending_steps" };
    }
  }

  // (b) Reply ends with classic early-exit handoff phrasing while short (< 1800 chars)
  const trimmed = (input.finalText ?? "").trim();
  if (trimmed.length > 0 && trimmed.length < 1800) {
    const tail = trimmed.slice(-400);
    if (CODEX_EARLY_EXIT_PHRASING_RE.test(tail)) {
      return { shouldContinue: true, reason: "early_exit_phrasing" };
    }
  }

  // (c) Verification was requested on this taskLine / thinking modules, but 0 verification commands ran
  const tlProposedVerify = Boolean(
    (tl?.liveTaskCard?.proposedWorkflow as { verifyOnComplete?: boolean } | undefined)?.verifyOnComplete ||
      (tl as (TaskLineItem & { proposedWorkflow?: { verifyOnComplete?: boolean } }) | null)?.proposedWorkflow
        ?.verifyOnComplete,
  );
  const requiresVerification = Boolean(
    input.verifyOnComplete ||
      tlProposedVerify ||
      (Array.isArray(input.thinkingModules) && input.thinkingModules.includes("verification")),
  );
  if (requiresVerification) {
    const calls = Array.isArray(input.toolCalls) ? input.toolCalls : [];
    const hasVerificationRun = calls.some((tc) => {
      const hay = `${tc.name ?? ""} ${tc.summary ?? ""}`;
      return CODEX_VERIFICATION_TOOL_RE.test(hay);
    });
    if (!hasVerificationRun) {
      return { shouldContinue: true, reason: "missing_verification" };
    }
  }

  return { shouldContinue: false, reason: null };
}

export interface TurnCompleteInfo {
  threadId: string;
  bot: Bot;
  finalText: string;
  botMessageId: string;
  aborted: boolean;
  taskLineId?: string | null;
}

export interface TurnWorkflowSnapshot {
  workflowTopMode?: WorkflowTopMode;
  mode?: WorkflowExecutionMode | "auto";
  specSplit?: RhythmSpecSplit;
  designFirst?: RhythmDesignFirst;
  approvalMode?: RhythmApprovalMode;
  modelTier?: RhythmModelTier;
  effortLevel?: RhythmEffort;
  execution?: RhythmExecution;
  verification?: RhythmVerification;
  verifierModel?: string;
  domain?: ScoreboardDomainId;
  thinkingPresetId?: string | null;
  thinkingPreset?: ThinkingModulePreset | null;
  activeSkillIds?: string[];
}

export interface ActiveRun extends StreamRunHandle {
  botId: string;
  bot: Bot;
  /** verified initiator of this turn: P2P-verified friend id or the server-derived sender of the user message */
  requesterUserId?: string | null;
  threadId?: string;
  startedAt: number;
  sessionRole?: "worker" | "front";
  messageId: string;
  userPrompt: string;
  /** user-turn text WITHOUT any resolved capsule block (what a soft steer may merge back) */
  basePrompt?: string;
  /** user messages whose structured capsules this run carried (re-authorized on continuation, never re-used expanded) */
  capsuleMessages?: Message[];
  streamedText: string;
  toolCalls: RecordedToolCall[];
  docRefs: MessageDocRef[];
  taskLineId?: string | null;
  taskStepId?: string | null;
  workflowSnapshot?: TurnWorkflowSnapshot;
  onTurnComplete?: (info: TurnCompleteInfo) => void;
  turnCompleteEmitted?: boolean;
  steered?: boolean;
  aborted?: boolean;
  kernelTurnId?: string;
  kernelEpoch?: BridgeTurnEndOptions["epoch"];
  kernelEnded?: boolean;
  kernelStore?: ThreePaceStore;
}

function endKernelTurnForRun(
  store: ThreePaceStore | undefined,
  run: {
    botId: string;
    kernelTurnId?: string;
    kernelEpoch?: BridgeTurnEndOptions["epoch"];
    kernelEnded?: boolean;
  },
  opts?: Omit<BridgeTurnEndOptions, "epoch">,
): void {
  if (!store || !run.kernelTurnId || run.kernelEnded) return;
  run.kernelEnded = true;
  const bridge = getActiveKernelBridge(store);
  if (!bridge) return;
  bridge.markTurnEnded(run.kernelTurnId, {
    ...opts,
    ...(run.kernelEpoch !== undefined ? { epoch: run.kernelEpoch } : {}),
  });
  bridge.releaseRoomLock(run.botId, run.kernelTurnId);
}

const MAX_MESSAGE_DOC_REFS = 20;
const P2P_TASK_CARD_THROTTLE_MS = 900;
const MAX_BOT_DEBUG_LINES = 120;
const P2P_KEEPALIVE_INTERVAL_MS = 30_000;

interface ActiveBotTurnMeta {
  startedAt: number;
  activeThreadId: string;
  currentActivity?: string | null;
  pid?: number | null;
  activeToolCalls: Array<{ id: string; name: string; summary?: string; status: string }>;
}

export interface ActiveWorkerSnapshot {
  active: boolean;
  threadId: string | null;
  startedAt: number | null;
  currentActivity: string | null;
  recentTools: string[];
}

const botDebugLogBuffers = new Map<string, string[]>();
const activeBotTurnMeta = new Map<string, ActiveBotTurnMeta>();

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1B(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\)|[()][AB012]|[@-Z\\-_])/g;

export function sanitizeDebugLine(raw: string): string {
  if (typeof raw !== "string") return "";
  let clean = raw.replace(ANSI_ESCAPE_RE, "").replace(/[\r\n]+/g, " ").trim();
  if (!clean) return "";
  // Redact obvious secret patterns
  clean = clean
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 [REDACTED]")
    .replace(/\b(sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{8,}/g, "$1[REDACTED]")
    .replace(/\b(AIza)[A-Za-z0-9_-]{10,}/g, "$1[REDACTED]")
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}/g, "[REDACTED]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}/g, "[REDACTED]")
    .replace(
      /\b((?:access_|auth_|refresh_|api_)?(?:token|password|passwd|api_?key|secret))\s*([=:])\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,
      "$1$2[REDACTED]",
    );
  if (clean.length > 400) {
    clean = `${clean.slice(0, 397)}...`;
  }
  return clean;
}

export function appendBotDebugLog(botId: string, line: string): void {
  if (!botId) return;
  const sanitized = sanitizeDebugLine(line);
  if (!sanitized) return;
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const entry = `[${hh}:${mm}:${ss}] ${sanitized}`;
  let buf = botDebugLogBuffers.get(botId);
  if (!buf) {
    buf = [];
    botDebugLogBuffers.set(botId, buf);
  }
  buf.push(entry);
  if (buf.length > MAX_BOT_DEBUG_LINES) {
    buf.splice(0, buf.length - MAX_BOT_DEBUG_LINES);
  }
}

function syncActiveBotTurnMetaTools(botId: string, toolCalls: RecordedToolCall[]): void {
  const meta = activeBotTurnMeta.get(botId);
  if (!meta) return;
  meta.activeToolCalls = toolCalls.map((t) => ({
    id: t.id,
    name: t.name,
    ...(t.summary ? { summary: t.summary } : {}),
    status: t.status,
  }));
}

export function getActiveWorkerSnapshot(botId: string): ActiveWorkerSnapshot {
  let workerRun: ActiveRun | undefined;
  let workerRunKey: string | undefined;
  for (const [key, run] of activeRuns.entries()) {
    if (run.botId === botId && run.sessionRole !== "front") {
      workerRun = run;
      workerRunKey = key;
      break;
    }
  }
  const meta = activeBotTurnMeta.get(botId);
  if (!workerRun) {
    return {
      active: false,
      threadId: null,
      startedAt: null,
      currentActivity: null,
      recentTools: [],
    };
  }
  let threadId = meta?.activeThreadId ?? workerRun.threadId ?? null;
  if (!threadId && workerRunKey) {
    const sepIdx = workerRunKey.indexOf("::");
    threadId = sepIdx >= 0 ? workerRunKey.slice(0, sepIdx) : workerRunKey;
  }
  const rawTools =
    meta?.activeToolCalls && meta.activeToolCalls.length > 0
      ? meta.activeToolCalls
      : workerRun.toolCalls;
  const recentTools = rawTools
    .slice(-6)
    .map((t) => (t.summary ? `${t.name}: ${t.summary}` : t.name));
  return {
    active: true,
    threadId,
    startedAt: meta?.startedAt ?? null,
    currentActivity: meta?.currentActivity ?? null,
    recentTools,
  };
}

export function collectBotStatusTelemetry(
  store: ThreePaceStore,
  threadId: string,
  botId: string,
): {
  steps?: P2pBotTurnStatusStep[];
  toolCalls?: P2pBotTurnStatusToolCall[];
  startedAt?: number;
} {
  const snap = store.getSnapshotReadOnly();
  const activeTaskLine = (snap.taskLines ?? []).find(
    (t) => t.threadId === threadId && t.leadBotId === botId && t.status === "running",
  );
  const steps: P2pBotTurnStatusStep[] = (activeTaskLine?.steps ?? []).slice(0, 12).map((s) => ({
    id: s.id,
    title: s.title,
    status: s.status,
    ...(s.assigneeName ? { assigneeName: s.assigneeName } : {}),
  }));
  const meta = activeBotTurnMeta.get(botId);
  const toolCalls: P2pBotTurnStatusToolCall[] = (meta?.activeToolCalls ?? []).slice(-12).map((t) => ({
    id: t.id,
    name: t.name,
    ...(t.summary ? { summary: t.summary } : {}),
    status: t.status === "running" || t.status === "error" ? t.status : "done",
  }));
  return {
    ...(steps.length > 0 ? { steps } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(typeof meta?.startedAt === "number" && meta.startedAt > 0 ? { startedAt: meta.startedAt } : {}),
  };
}

export function getLocalBotRuntimeDebug(
  store: ThreePaceStore,
  botId: string,
): (RemoteBotRuntimeSnapshot & { pid: number | null }) | null {
  const snap = store.getSnapshotReadOnly();
  const bot = snap.bots.find((b) => b.id === botId);
  if (!bot) return null;

  const matchingRuns: Array<[string, ActiveRun]> = [];
  for (const [key, run] of activeRuns.entries()) {
    if (run.botId === botId) {
      matchingRuns.push([key, run]);
    }
  }

  const meta = activeBotTurnMeta.get(botId);
  const busy = Boolean(bot.busy || matchingRuns.length > 0);
  const startedAt = meta?.startedAt ?? null;
  const now = Date.now();
  const elapsedMs = busy && startedAt ? Math.max(0, now - startedAt) : 0;

  let activeThreadId: string | null = meta?.activeThreadId ?? bot.activeThreadId ?? null;
  if (!activeThreadId && matchingRuns.length > 0) {
    const firstKey = matchingRuns[0]![0];
    const sepIdx = firstKey.indexOf("::");
    activeThreadId = sepIdx >= 0 ? firstKey.slice(0, sepIdx) : firstKey;
  }

  const latestRun = matchingRuns[matchingRuns.length - 1]?.[1];
  const activeToolCalls =
    meta?.activeToolCalls && meta.activeToolCalls.length > 0
      ? meta.activeToolCalls.map((t) => ({ ...t }))
      : latestRun
        ? latestRun.toolCalls.map((t) => ({
            id: t.id,
            name: t.name,
            ...(t.summary ? { summary: t.summary } : {}),
            status: t.status,
          }))
        : [];

  let resolvedPid: number | null = null;
  let activeProcessCount = 0;
  for (let i = matchingRuns.length - 1; i >= 0; i -= 1) {
    const runPid = resolveActiveTurnPid(matchingRuns[i]![1], null);
    if (runPid !== null) {
      activeProcessCount += 1;
      if (resolvedPid === null) {
        resolvedPid = runPid;
      }
    }
  }
  if (resolvedPid === null) {
    resolvedPid = resolveActiveTurnPid(latestRun ?? null, meta ?? null);
    if (resolvedPid !== null && activeProcessCount === 0) {
      activeProcessCount = 1;
    }
  }

  const lines = botDebugLogBuffers.get(botId) ?? [];

  return {
    botId: bot.id,
    botName: bot.name,
    engine: bot.engine,
    model: bot.model,
    busy,
    turnPhase: bot.turnPhase ?? (matchingRuns.length > 0 ? "thinking" : "idle"),
    currentActivity: bot.currentActivity ?? null,
    activeThreadId,
    startedAt,
    elapsedMs,
    activeToolCalls,
    recentTerminalLines: lines.slice(-MAX_BOT_DEBUG_LINES),
    activeProcessCount,
    pid: resolvedPid,
    fetchedAt: now,
  };
}

export function stopLocalBotTurn(store: ThreePaceStore, botId: string): boolean {
  appendBotDebugLog(botId, "[remote-debug] 收到授权好友远程停止指令");
  const threadIds = new Set<string>();
  for (const [key, run] of activeRuns.entries()) {
    if (run.botId === botId) {
      const sepIdx = key.indexOf("::");
      const tid = sepIdx >= 0 ? key.slice(0, sepIdx) : key;
      if (tid) threadIds.add(tid);
    }
  }
  const meta = activeBotTurnMeta.get(botId);
  if (meta?.activeThreadId) {
    threadIds.add(meta.activeThreadId);
  }
  const botSnap = store.getSnapshotReadOnly().bots.find((b) => b.id === botId);
  if (botSnap?.activeThreadId) {
    threadIds.add(botSnap.activeThreadId);
  }
  const kernelBridgeForBot = getActiveKernelBridge(store);
  if (kernelBridgeForBot) {
    for (const entry of kernelBridgeForBot.kernel.liveTurns.snapshot().turns) {
      if (entry.botId === botId) {
        threadIds.add(entry.threadId);
      }
    }
  }

  let stopped = false;
  for (const tid of threadIds) {
    const res = stopThreadAiRun(store, tid, botId);
    if (res.stopped) stopped = true;
  }

  activeBotTurnMeta.delete(botId);

  if (!stopped && botSnap && (botSnap.busy || (botSnap.turnPhase && botSnap.turnPhase !== "idle"))) {
    store.mutate("ai_run_remote_stop_reconcile", (snap) => {
      const b = snap.bots.find((item) => item.id === botId);
      if (b) {
        b.busy = false;
        b.turnPhase = "idle";
        b.activeThreadId = null;
        b.activeSurface = null;
        b.currentActivity = null;
      }
    });
    stopped = true;
  }

  appendBotDebugLog(
    botId,
    stopped ? "[turn:aborted] stopped via remote-debug" : "[remote-debug] bot already idle",
  );
  return stopped;
}

const VALID_DOC_REF_KINDS = new Set<DocKind>([
  "doc",
  "sheet",
  "pdf",
  "pdf_template",
  "board",
  "slide",
  "design",
  "code",
  "media",
  "file",
  "folder",
]);

function normalizeSingleDocRef(raw: unknown): MessageDocRef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const docId = typeof rec.docId === "string" ? rec.docId.trim() : "";
  const title = typeof rec.title === "string" ? rec.title.trim() : "";
  const kind = typeof rec.kind === "string" && VALID_DOC_REF_KINDS.has(rec.kind as DocKind) ? (rec.kind as DocKind) : null;
  const action =
    rec.action === "created" || rec.action === "updated" || rec.action === "imported"
      ? rec.action
      : null;
  if (!docId || !title || !kind || !action) return null;
  return { docId, title, kind, action };
}

export function extractDocRefsFromToolResult(raw: unknown): MessageDocRef[] {
  if (raw === null || raw === undefined) return [];
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // Some CLIs wrap JSON inside prose; try to locate a JSON object containing docRef/docRefs
      const firstBrace = trimmed.indexOf("{");
      const lastBrace = trimmed.lastIndexOf("}");
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        try {
          parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
        } catch {
          return [];
        }
      } else {
        return [];
      }
    }
  }
  if (Array.isArray(parsed)) {
    const out: MessageDocRef[] = [];
    for (const item of parsed) {
      const direct = normalizeSingleDocRef(item);
      if (direct) {
        out.push(direct);
      } else if (item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string") {
        out.push(...extractDocRefsFromToolResult((item as Record<string, unknown>).text));
      }
      if (out.length >= MAX_MESSAGE_DOC_REFS) break;
    }
    return out.slice(0, MAX_MESSAGE_DOC_REFS);
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rec = parsed as Record<string, unknown>;
  const out: MessageDocRef[] = [];
  const single = normalizeSingleDocRef(rec.docRef);
  if (single) out.push(single);
  if (Array.isArray(rec.docRefs)) {
    for (const item of rec.docRefs) {
      const ref = normalizeSingleDocRef(item);
      if (ref) out.push(ref);
      if (out.length >= MAX_MESSAGE_DOC_REFS) break;
    }
  }
  if (rec.data && typeof rec.data === "object") {
    const nested = extractDocRefsFromToolResult(rec.data);
    for (const ref of nested) {
      out.push(ref);
      if (out.length >= MAX_MESSAGE_DOC_REFS) break;
    }
  }
  return mergeDocRefs([], out);
}

export function mergeDocRefs(existing: MessageDocRef[], incoming: MessageDocRef[]): MessageDocRef[] {
  const byId = new Map<string, MessageDocRef>();
  const order: string[] = [];
  const apply = (ref: MessageDocRef) => {
    const prev = byId.get(ref.docId);
    if (!prev) {
      if (order.length >= MAX_MESSAGE_DOC_REFS) return;
      byId.set(ref.docId, { ...ref });
      order.push(ref.docId);
      return;
    }
    const preferredAction: MessageDocRef["action"] =
      prev.action === "created" || prev.action === "imported"
        ? prev.action
        : ref.action;
    byId.set(ref.docId, {
      docId: ref.docId,
      title: ref.title || prev.title,
      kind: ref.kind || prev.kind,
      action: preferredAction,
    });
  };
  for (const r of existing) apply(r);
  for (const r of incoming) apply(r);
  return order.map((id) => byId.get(id)!);
}

function attachDocRefsSnapshot(msg: Message | undefined, docRefs: MessageDocRef[]): void {
  if (!msg || docRefs.length === 0) return;
  msg.docRefs = mergeDocRefs(msg.docRefs ?? [], docRefs);
}

const p2pTaskCardThrottleMap = new Map<
  string,
  {
    lastPushedAt: number;
    timer: ReturnType<typeof setTimeout> | null;
    latestMsg: Message;
    threadId: string;
  }
>();

export function scheduleP2pTaskCardPush(
  store: ThreePaceStore,
  threadId: string,
  cardMsg: Message,
  immediate = false,
): void {
  const now = Date.now();
  const snapshotCopy = structuredClone(cardMsg);
  const existing = p2pTaskCardThrottleMap.get(cardMsg.id);

  if (immediate || !existing || now - existing.lastPushedAt >= P2P_TASK_CARD_THROTTLE_MS) {
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }
    p2pTaskCardThrottleMap.set(cardMsg.id, {
      lastPushedAt: now,
      timer: null,
      latestMsg: snapshotCopy,
      threadId,
    });
    pushMessageToP2pIfRegistered(store, threadId, snapshotCopy);
    return;
  }

  existing.latestMsg = snapshotCopy;
  existing.threadId = threadId;
  if (!existing.timer) {
    const delay = Math.max(50, P2P_TASK_CARD_THROTTLE_MS - (now - existing.lastPushedAt));
    existing.timer = setTimeout(() => {
      const entry = p2pTaskCardThrottleMap.get(cardMsg.id);
      if (!entry) return;
      entry.timer = null;
      entry.lastPushedAt = Date.now();
      pushMessageToP2pIfRegistered(store, entry.threadId, entry.latestMsg);
    }, delay);
    existing.timer.unref?.();
  }
}


/**
 * Verified initiator of the bot turn running in `threadId` (a tool call bound to that bot + thread by a signed MCP
 * session acts on behalf of this user). null when no such run is active.
 */
export function activeRunRequester(threadId: string | null | undefined, botId: string | null | undefined): string | null {
  if (!threadId || !botId) return null;
  for (const run of activeRuns.values()) {
    if (run.botId === botId && run.threadId === threadId && !run.aborted) return run.requesterUserId ?? null;
  }
  return null;
}

export function recordDocRefsForActiveRun(
  store: ThreePaceStore,
  threadId: string | undefined,
  botId: string | undefined,
  incoming: MessageDocRef[],
): void {
  if (!threadId || !botId || incoming.length === 0) return;
  const run = activeRuns.get(`${threadId}::${botId}`);
  if (!run) return;
  run.docRefs = mergeDocRefs(run.docRefs, incoming);
  store.mutate("ai_doc_refs_updated", (snap, helpers) => {
    const msg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === run.messageId);
    if (msg) {
      attachDocRefsSnapshot(msg, run.docRefs);
      helpers.emitMessage(msg);
    }
  });
}


const activeRuns = new Map<string, ActiveRun>();

registerCliSessionsHost({
  getActiveRunKeys: () => activeRuns.keys(),
  appendBotDebugLog,
});
registerPromptContextHost({
  getActiveWorkerSnapshot,
});
registerAgenticToolsHost({
  appendBotDebugLog,
});

const STARTUP_WATCHDOG_MS = 120_000;
const DM_BURST_STEER_WINDOW_MS = 8_000;
const DM_BURST_DEDUPE_WINDOW_MS = 15_000;

interface CompletedDmTurnRecord {
  completedAt: number;
  seenUserMsgIds: Set<string>;
  latestSeenUserCreatedAt: number;
  botMessageId: string;
}

const lastCompletedDmTurnByKey = new Map<string, CompletedDmTurnRecord>();

const MAX_RUN_DURATION_MS = 15 * 60_000;
const STATUS_THROTTLE_MS = 500;

export function listActiveLocalBotProcesses(store: ThreePaceStore): Array<{
  botId: string;
  botName: string;
  threadId: string | null;
  pid: number | null;
  busy: boolean;
  turnPhase: string;
  startedAt: number | null;
}> {
  const snap = store.getSnapshotReadOnly();
  const pidByBotId = new Map<string, { pid: number | null; threadId: string }>();
  for (const [key, run] of activeRuns.entries()) {
    const threadId = key.includes("::") ? key.slice(0, key.indexOf("::")) : key;
    const resolvedPid = resolveActiveTurnPid(run, activeBotTurnMeta.get(run.botId));
    const prev = pidByBotId.get(run.botId);
    pidByBotId.set(run.botId, {
      pid: resolvedPid ?? prev?.pid ?? null,
      threadId,
    });
  }
  return snap.bots
    .filter((b) => !b.isRemoteFriendBot)
    .map((b) => {
      const runInfo = pidByBotId.get(b.id);
      const meta = activeBotTurnMeta.get(b.id);
      return {
        botId: b.id,
        botName: b.name,
        threadId: runInfo?.threadId ?? meta?.activeThreadId ?? b.activeThreadId ?? null,
        pid: runInfo?.pid ?? resolveActiveTurnPid(null, meta) ?? null,
        busy: Boolean(b.busy || runInfo),
        turnPhase: b.turnPhase ?? (b.busy ? "thinking" : "idle"),
        startedAt: meta?.startedAt ?? null,
      };
    });
}

const ghostBusyFirstSeenByStore = new WeakMap<ThreePaceStore, Map<string, number>>();
const DEFAULT_GHOST_BUSY_STALE_MS = 30_000;
const DEFAULT_GHOST_ACCEPTED_GRACE_MS = 5_000;

/**
 * Defensive watchdog/reconciler for ghost-busy local bots:
 * clears `busy: true` / `turnPhase: "accepted"` when no active runner exists in memory
 * so future messages never permanently queue behind a dead turn.
 */
export function reconcileGhostBusyBots(
  store: ThreePaceStore,
  opts?: {
    botId?: string;
    nowMs?: number;
    staleAfterMs?: number;
    acceptedGraceMs?: number;
    isBotActiveExternally?: (botId: string) => boolean;
  },
): string[] {
  if (store.isClosed) return [];
  const nowMs = opts?.nowMs ?? Date.now();
  const staleAfterMs = opts?.staleAfterMs ?? DEFAULT_GHOST_BUSY_STALE_MS;
  const acceptedGraceMs = opts?.acceptedGraceMs ?? DEFAULT_GHOST_ACCEPTED_GRACE_MS;
  let firstSeenMap = ghostBusyFirstSeenByStore.get(store);
  if (!firstSeenMap) {
    firstSeenMap = new Map<string, number>();
    ghostBusyFirstSeenByStore.set(store, firstSeenMap);
  }

  const snap = store.getSnapshotReadOnly();
  const botsToHeal: string[] = [];
  for (const bot of snap.bots) {
    if (bot.isRemoteFriendBot) continue;
    if (opts?.botId && bot.id !== opts.botId) continue;
    const isGhostCandidate = bot.busy === true || bot.turnPhase === "accepted";
    if (!isGhostCandidate || bot.turnPhase === "waiting_approval") {
      firstSeenMap.delete(bot.id);
      continue;
    }
    const hasActiveRun = isThreadAiRunActive(undefined, bot.id);
    const hasExternalActive = opts?.isBotActiveExternally?.(bot.id) === true;
    if (hasActiveRun || hasExternalActive) {
      firstSeenMap.delete(bot.id);
      continue;
    }
    let firstSeen = firstSeenMap.get(bot.id);
    if (firstSeen === undefined) {
      firstSeen = nowMs;
      firstSeenMap.set(bot.id, firstSeen);
    }
    const threshold = bot.turnPhase === "accepted" ? acceptedGraceMs : staleAfterMs;
    if (nowMs - firstSeen >= threshold) {
      botsToHeal.push(bot.id);
    }
  }

  for (const botId of botsToHeal) {
    firstSeenMap.delete(botId);
    activeBotTurnMeta.delete(botId);
    try {
      store.patchBotEntityFast(
        botId,
        (b) => {
          b.busy = false;
          b.turnPhase = "idle";
          b.activeThreadId = null;
          b.currentActivity = null;
        },
        { reason: "ghost_busy_reconciled" },
      );
      appendBotDebugLog(botId, "[watchdog] reconciled ghost busy/accepted state with no active runner");
    } catch {
      // Ignore if bot was deleted or store closed concurrently
    }
  }
  return botsToHeal;
}


export function isThreadAiRunActive(threadId?: string | null, botId?: string | null): boolean {
  if (threadId) {
    if (activeRuns.has(threadId)) return true;
    for (const [key, run] of activeRuns.entries()) {
      if (key.startsWith(`${threadId}::`) && (!botId || run.botId === botId)) {
        return true;
      }
    }
  }
  if (botId) {
    for (const run of activeRuns.values()) {
      if (run.botId === botId) return true;
    }
  }
  return false;
}

export function getActiveAiRunCount(botId?: string | null): number {
  let count = 0;
  for (const run of activeRuns.values()) {
    if (run.sessionRole === "front") continue;
    if (!botId || run.botId === botId) {
      count += 1;
    }
  }
  return count;
}

export function listActiveAiRuns(): Array<{
  runKey: string;
  threadId: string;
  botId: string;
  botName: string;
  messageId: string;
  taskLineId: string | null;
}> {
  const out: Array<{
    runKey: string;
    threadId: string;
    botId: string;
    botName: string;
    messageId: string;
    taskLineId: string | null;
  }> = [];
  for (const [runKey, run] of activeRuns.entries()) {
    const sepIdx = runKey.indexOf("::");
    const threadId = sepIdx >= 0 ? runKey.slice(0, sepIdx) : runKey;
    out.push({
      runKey,
      threadId,
      botId: run.botId,
      botName: run.bot.name,
      messageId: run.messageId,
      taskLineId: run.taskLineId ?? null,
    });
  }
  return out;
}

export function getActiveTurnWorkflowSnapshot(
  threadId?: string | null,
  botId?: string | null,
): TurnWorkflowSnapshot | undefined {
  if (threadId && botId) {
    const exact = activeRuns.get(`${threadId}::${botId}`);
    if (exact?.workflowSnapshot) return exact.workflowSnapshot;
  }
  if (threadId) {
    const single = activeRuns.get(threadId);
    if (single?.workflowSnapshot && (!botId || single.botId === botId)) {
      return single.workflowSnapshot;
    }
    for (const [key, run] of activeRuns.entries()) {
      if (key.startsWith(`${threadId}::`) && (!botId || run.botId === botId) && run.workflowSnapshot) {
        return run.workflowSnapshot;
      }
    }
  }
  return undefined;
}


function toCliEngineOrUndefined(eng: AiEngineId): CliEngineId | undefined {
  if (isOpenAiCompatibleEngine(eng) || eng === "ollama" || eng === "local_openai") return undefined;
  return eng === "antigravity" ? "antigravity-acp" : eng;
}

function parseFallbackSpec(spec: string): { engine?: AiEngineId; cliEngine?: CliEngineId; model?: string } {
  const raw = spec.trim();
  if (!raw) return {};
  const knownEngines = new Set<string>([
    "codex",
    "claude",
    "gemini",
    "openai",
    "antigravity",
    "antigravity-acp",
    "grok",
    "deepseek",
    "kimi",
    "qwen",
    "glm",
    "minimax",
    "muse",
    "step",
    "hunyuan",
    "doubao",
  ]);
  if (knownEngines.has(raw)) {
    const eng = raw as AiEngineId;
    return { engine: eng, cliEngine: toCliEngineOrUndefined(eng) };
  }
  const sepMatch = raw.match(/^([a-z0-9_-]+)[:/](.+)$/i);
  if (sepMatch && knownEngines.has(sepMatch[1]!.toLowerCase())) {
    const eng = sepMatch[1]!.toLowerCase() as AiEngineId;
    return { engine: eng, cliEngine: toCliEngineOrUndefined(eng), model: sepMatch[2]!.trim() };
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith("claude")) return { engine: "claude", cliEngine: "claude", model: raw };
  if (lower.startsWith("gemini")) return { engine: "gemini", cliEngine: "antigravity-acp", model: raw };
  if (lower.startsWith("gpt-") || lower.startsWith("o3") || lower.startsWith("o4")) {
    return { engine: "openai", cliEngine: "codex", model: raw };
  }
  if (lower.startsWith("grok")) return { engine: "grok", model: raw };
  if (lower.startsWith("deepseek")) return { engine: "deepseek", model: raw };
  if (lower.startsWith("kimi")) return { engine: "kimi", model: raw };
  if (lower.startsWith("qwen")) return { engine: "qwen", model: raw };
  if (lower.startsWith("glm")) return { engine: "glm", model: raw };
  if (lower.startsWith("minimax") || lower.startsWith("hailuo")) return { engine: "minimax", model: raw };
  if (lower.startsWith("muse")) return { engine: "muse", model: raw };
  if (lower.startsWith("step")) return { engine: "step", model: raw };
  if (lower.startsWith("hunyuan") || lower.startsWith("hy4")) return { engine: "hunyuan", model: raw };
  if (lower.startsWith("doubao") || lower.startsWith("seed")) return { engine: "doubao", model: raw };
  return { model: raw };
}

function isModelCompatibleWithCliEngine(eng: CliEngineId, model?: string): boolean {
  const m = (model ?? "").trim().toLowerCase();
  if (!m) return false;
  if (eng === "claude") {
    return m.startsWith("claude") || m === "sonnet" || m === "opus" || m === "haiku";
  }
  if (eng === "codex") {
    return m.startsWith("gpt-") || m.startsWith("o1") || m.startsWith("o3") || m.startsWith("o4") || m.includes("codex");
  }
  if (eng === "gemini") {
    return m.startsWith("gemini");
  }
  if (eng === "antigravity-acp") {
    return m.startsWith("gemini") || m.startsWith("claude") || m.startsWith("gpt-");
  }
  if (eng === "grok") {
    return m.startsWith("grok");
  }
  return false;
}

function resolveModelForCliCandidate(
  eng: CliEngineId,
  idx: number,
  primaryModel: string | undefined,
  fallbackSpec: ReturnType<typeof parseFallbackSpec>,
  store: ThreePaceStore,
): string | undefined {
  if (idx === 0) return primaryModel;
  if (fallbackSpec.cliEngine === eng && fallbackSpec.model) {
    return fallbackSpec.model;
  }
  if (fallbackSpec.model && isModelCompatibleWithCliEngine(eng, fallbackSpec.model)) {
    return fallbackSpec.model;
  }
  if (primaryModel && isModelCompatibleWithCliEngine(eng, primaryModel)) {
    return primaryModel;
  }
  const statuses = getEngineStatuses(store.dataDir, store);
  const statusForEng = statuses.find((s) => s.engine === eng || (eng === "antigravity-acp" && s.engine === "antigravity"));
  const candidateModel = statusForEng?.defaultModel || statusForEng?.models?.[0]?.id;
  if (candidateModel && isModelCompatibleWithCliEngine(eng, candidateModel)) {
    return candidateModel;
  }
  return undefined;
}


export async function runSinglePrompt(
  store: ThreePaceStore,
  opts: {
    bot: Bot;
    systemContext: string;
    dynamicContext?: string;
    resumeDynamicContext?: string;
    userPrompt: string;
    threadId?: string;
    userMessageId?: string;
    assistantMessageId?: string;
    cwd?: string;
    addDirs?: string[];
    autoApprove?: boolean;
    readOnly?: boolean;
    permissionMode?: TurnPermissionMode;
    sessionRole?: "worker" | "front";
    imagePaths?: string[];
    turnAttachments?: Message["attachments"];
    disableCollabMcp?: boolean;
    rawPromptMode?: boolean;
    resumeSessionId?: string;
    onSessionId?: (sessionId: string) => void;
    run?: StreamRunHandle;
    onDelta?: (d: string) => void;
    onResetStream?: () => void;
    onStatus?: (statusText: string) => void;
    onToolEvent?: (tool: CliToolEvent) => void;
    onUsage?: (usage: LlmTokenUsage) => void;
    onActivity?: () => void;
    onSpawnPid?: (pid: number | null) => void;
  },
): Promise<string> {
  // Never execute remote friend bots locally (owned by another peer, not this Mac)
  if (opts.bot.isRemoteFriendBot === true) {
    return "";
  }
  const run = opts.run ?? { controller: new AbortController() };
  const handleSpawnPid = createTurnPidTracker({
    run,
    getMeta: () => (opts.sessionRole !== "front" ? activeBotTurnMeta.get(opts.bot.id) : undefined),
    onPidChange: opts.onSpawnPid,
  });
  let latestTurnInputTokens = 0;
  const wrappedOnUsage = (usage: LlmTokenUsage) => {
    const eff = computeEffectiveInputTokens(usage);
    if (eff > latestTurnInputTokens) {
      latestTurnInputTokens = eff;
    }
    opts.onUsage?.(usage);
  };
  const rawOnDelta = opts.onDelta ?? (() => {});
  let attemptStreamedAny = false;
  const onDelta = (d: string) => {
    if (d) attemptStreamedAny = true;
    rawOnDelta(d);
  };
  const resetStreamBeforeRetry = () => {
    if (attemptStreamedAny) {
      attemptStreamedAny = false;
      opts.onResetStream?.();
    }
  };
  const settings = loadUserSettings(store);
  const fallbackSpec = parseFallbackSpec(settings.ai.fallbackModel);
  const snapNow = store.getSnapshot();
  const { cwd: effectiveCwd, addDirs: effectiveAddDirs } = resolveEffectiveExecutionDirs({
    dataDir: store.dataDir,
    snap: snapNow,
    bot: opts.bot,
    threadId: opts.threadId,
    cwd: opts.cwd,
    addDirs: opts.addDirs,
  });
  const isRealMembersOnlyAssistant = Boolean(
    snapNow.me.assistantBotId &&
      opts.bot.id === snapNow.me.assistantBotId &&
      opts.bot.dispatchScope === "real_members_only",
  );
  const threadForRo = opts.threadId ? snapNow.threads.find((t) => t.id === opts.threadId) : undefined;
  const groupForRo = opts.threadId
    ? snapNow.groups.find(
        (g) => g.threadId === opts.threadId || (threadForRo?.kind === "group" && g.id === threadForRo.targetId),
      )
    : undefined;
  const discState = groupForRo?.discussionState as ScopedDiscussionState | null | undefined;
  const singleTurnPolicy = resolveTurnPolicy({
    userText: opts.userPrompt,
    permissionMode: opts.permissionMode,
    groupWorkflowTopMode: groupForRo?.workflowTopMode ?? null,
    groupDiscussion: discState ?? null,
    groupApprovalPolicy: groupForRo?.approvalPolicy ?? null,
    readOnlyOverride: opts.readOnly,
    autoApproveOverride: opts.autoApprove,
    sessionRole: opts.sessionRole,
    ephemeral: Boolean(threadForRo?.ephemeral),
    threadReadOnly: Boolean(threadForRo?.readOnly),
    realMembersOnly: isRealMembersOnlyAssistant,
    botId: opts.bot.id,
  });
  const isEphemeralReadOnly = singleTurnPolicy.ephemeral;
  const effectiveAutoApprove =
    typeof singleTurnPolicy.autoApproveOverride === "boolean"
      ? singleTurnPolicy.autoApproveOverride
      : resolveBotAutoApprove(opts.bot, snapNow, opts.threadId);
  const effectiveReadOnly = singleTurnPolicy.readOnly;

  let effectiveSystemContext = opts.systemContext;
  if (!opts.rawPromptMode) {
    const aboutMe = settings.profile.aboutMe?.trim();
    if (aboutMe && !effectiveSystemContext.includes("[About the User")) {
      const userName = snapNow.me.name || "User";
      effectiveSystemContext = `${effectiveSystemContext}\n\n[About the User (${userName})]\n${aboutMe}`;
    }
  }

  const effectiveUserPrompt =
    !opts.rawPromptMode && opts.dynamicContext?.trim()
      ? `${opts.userPrompt}\n\n${opts.dynamicContext.trim()}`
      : opts.userPrompt;

  const fullPrompt = opts.rawPromptMode
    ? opts.userPrompt
    : `${effectiveSystemContext}\n\n[User Request]\n${effectiveUserPrompt}`;

  // 100% offline local models (Ollama & Local OpenAI-compatible MLX / LM Studio / vLLM)
  if (opts.bot.engine === "ollama" || opts.bot.engine === "local_openai") {
    const localEngine = opts.bot.engine;
    const localCfg = resolveLocalEngineConfig(store.dataDir, localEngine);
    const localAccCtx = resolveAccountExecutionContext(store.dataDir, localEngine, opts.bot.accountProfileId);
    const baseUrl = (localAccCtx.profile.baseUrl || localCfg.baseUrl).trim().replace(/\/+$/, "");
    const model = opts.bot.model?.trim() || localAccCtx.profile.defaultModel || localCfg.model;
    const apiKey = localAccCtx.apiCreds?.apiKey ?? localCfg.apiKey;
    try {
      if (localEngine === "ollama") {
        return await runOllamaStream(
          { baseUrl, model },
          effectiveSystemContext,
          effectiveUserPrompt,
          run.controller.signal,
          onDelta,
          opts.onActivity,
        );
      }
      return await runLocalOpenAiStream(
        { baseUrl, model, apiKey },
        effectiveSystemContext,
        effectiveUserPrompt,
        run.controller.signal,
        onDelta,
        opts.onActivity,
        {
          onStatus: opts.onStatus,
          onToolEvent: opts.onToolEvent,
          onUsage: opts.onUsage,
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return `当前未能连接本地模型服务 ${localEngine} (${baseUrl})：${msg}。请确认本地服务（Ollama / LM Studio / MLX）已启动且模型「${model}」已加载。`;
    }
  }

  // Zero-connected-model guard: never fabricate an active fallback model when 0 engines are connected
  const connectedEngines = getEngineStatuses(store.dataDir, store).filter((e) => e.available);
  if (connectedEngines.length === 0) {
    return "当前尚未连接任何 AI 模型账号。请前往「设置 → AI 引擎账号」登录本地 CLI（agy / codex / claude / gemini）或配置 API Key 后再试。";
  }

  // Per-account Quota Guard enforcement before executing a turn
  const initialAccountId = opts.bot.accountProfileId ?? null;
  const initialEngine = opts.bot.engine;
  let effectiveBot: Bot = opts.bot;
  let guardMaxSingleTurnTokens: number | null = null;
  const primaryGuard = evaluateAccountQuotaGuard(
    store.dataDir,
    effectiveBot.engine,
    effectiveBot.accountProfileId,
    store,
  );
  guardMaxSingleTurnTokens = primaryGuard.maxSingleTurnTokens ?? null;

  if (!primaryGuard.allowed) {
    if (primaryGuard.action === "block") {
      return `⚠️ 已触发账号配额护栏（已阻止本次执行）：${primaryGuard.reason ?? "达到配额上限"}。请前往「设置 → AI 引擎账号」调整配额护栏或切换其他账号。`;
    }
    if (primaryGuard.action === "fallback") {
      // 1) Prefer same-engine backup account first before falling back across engines
      const currentAccountId =
        (effectiveBot.accountProfileId && effectiveBot.accountProfileId.trim()) ||
        connectedEngines.find((e) => e.engine === effectiveBot.engine)?.activeAccountId ||
        `default_${effectiveBot.engine}`;
      const sameEngineAlt = findNextAvailableSameEngineAccount(
        store.dataDir,
        effectiveBot.engine,
        currentAccountId,
        store,
      );
      if (sameEngineAlt) {
        effectiveBot = {
          ...effectiveBot,
          accountProfileId: sameEngineAlt.id,
        };
        const fbGuard = evaluateAccountQuotaGuard(
          store.dataDir,
          effectiveBot.engine,
          effectiveBot.accountProfileId,
          store,
        );
        guardMaxSingleTurnTokens = fbGuard.maxSingleTurnTokens ?? null;
        opts.onStatus?.(`当前账号额度已满，已自动切换至同引擎备用账号「${sameEngineAlt.label}」`);
      } else {
        const promptDomain = detectPromptScoreboardDomain(opts.userPrompt);
        const tierCandidates = [
          ...resolveTopModelsForTier(store, promptDomain, "sub_flagship", 6),
          ...resolveTopModelsForTier(store, promptDomain, "mainstream", 6),
        ];
        const fallbackSlot = tierCandidates.find((slot) => {
          if (
            slot.engine === effectiveBot.engine &&
            (slot.accountProfileId ?? null) === (effectiveBot.accountProfileId ?? null)
          ) {
            return false;
          }
          const altGuard = evaluateAccountQuotaGuard(
            store.dataDir,
            slot.engine,
            slot.accountProfileId ?? null,
            store,
          );
          return altGuard.allowed;
        });
        if (fallbackSlot) {
          effectiveBot = {
            ...effectiveBot,
            engine: fallbackSlot.engine,
            model: fallbackSlot.model,
            accountProfileId: fallbackSlot.accountProfileId ?? null,
          };
          const fbGuard = evaluateAccountQuotaGuard(
            store.dataDir,
            effectiveBot.engine,
            effectiveBot.accountProfileId,
            store,
          );
          guardMaxSingleTurnTokens = fbGuard.maxSingleTurnTokens ?? null;
          opts.onStatus?.(`配额护栏触发，已自动切换至 ${fallbackSlot.label}`);
        } else {
          return `⚠️ 已触发账号配额护栏（尝试自动回退但暂无可用备选通道）：${primaryGuard.reason ?? "达到配额上限"}。请前往「设置 → AI 引擎账号」检查配额或切换账号。`;
        }
      }
    }
  } else if (primaryGuard.action === "warn" && primaryGuard.reason) {
    opts.onStatus?.(`⚠️ 配额护栏提醒：${primaryGuard.reason}`);
    console.warn(`[3pace quota-guard warn] ${primaryGuard.reason}`);
  }

  // Proactive low-quota same-engine account protection:
  // If 5h remaining < 10% or 7d remaining < 5% AND a healthier authenticated same-engine backup exists,
  // seamlessly switch before hitting a mid-run 429 error.
  {
    const engineStatus = connectedEngines.find((e) => e.engine === effectiveBot.engine);
    const accounts = engineStatus?.accounts ?? [];
    if (accounts.length > 1) {
      const currentAccountId =
        (effectiveBot.accountProfileId && effectiveBot.accountProfileId.trim()) ||
        engineStatus?.activeAccountId ||
        `default_${effectiveBot.engine}`;
      const currentAcc =
        accounts.find((a) => a.id === currentAccountId) ??
        accounts.find((a) => a.active) ??
        accounts[0];
      const q = currentAcc?.quota ?? engineStatus?.quota;
      const fiveHrLeft =
        q?.fiveHourAvailable && typeof q.fiveHourLeftPct === "number"
          ? q.fiveHourLeftPct
          : q?.fiveHourAvailable && typeof q.fiveHourUsedPct === "number"
            ? Math.max(0, 100 - q.fiveHourUsedPct)
            : null;
      const sevenDayLeft =
        q?.sevenDayAvailable && typeof q.sevenDayLeftPct === "number"
          ? q.sevenDayLeftPct
          : q?.sevenDayAvailable && typeof q.weeklyUsedPct === "number"
            ? Math.max(0, 100 - q.weeklyUsedPct)
            : null;
      const lowFiveHr = fiveHrLeft !== null && fiveHrLeft < 10;
      const lowSevenDay = sevenDayLeft !== null && sevenDayLeft < 5;
      if (lowFiveHr || lowSevenDay) {
        const sameEngineAlt = findNextAvailableSameEngineAccount(
          store.dataDir,
          effectiveBot.engine,
          currentAccountId,
          store,
        );
        if (sameEngineAlt && !isAccountRateLimited(effectiveBot.engine, sameEngineAlt.id).limited) {
          const altQ = sameEngineAlt.quota;
          const altHasLiveQuota = Boolean(altQ && (altQ.fiveHourAvailable || altQ.sevenDayAvailable));
          const primaryExhausted =
            (fiveHrLeft !== null && fiveHrLeft <= 0) ||
            (sevenDayLeft !== null && sevenDayLeft <= 0);
          const altFiveHrLeft =
            altQ?.fiveHourAvailable && typeof altQ.fiveHourLeftPct === "number"
              ? altQ.fiveHourLeftPct
              : altQ?.fiveHourAvailable && typeof altQ.fiveHourUsedPct === "number"
                ? Math.max(0, 100 - altQ.fiveHourUsedPct)
                : null;
          const altSevenDayLeft =
            altQ?.sevenDayAvailable && typeof altQ.sevenDayLeftPct === "number"
              ? altQ.sevenDayLeftPct
              : altQ?.sevenDayAvailable && typeof altQ.weeklyUsedPct === "number"
                ? Math.max(0, 100 - altQ.weeklyUsedPct)
                : null;
          // NEVER switch proactively to an uncached backup unless the primary is actually exhausted (<= 0%)
          const isBackupHealthier = primaryExhausted
            ? (altFiveHrLeft === null || altFiveHrLeft > 0) && (altSevenDayLeft === null || altSevenDayLeft > 0)
            : altHasLiveQuota &&
              ((lowFiveHr && altFiveHrLeft !== null && altFiveHrLeft > (fiveHrLeft ?? 0) + 5) ||
                (lowSevenDay && altSevenDayLeft !== null && altSevenDayLeft > (sevenDayLeft ?? 0) + 5));
          if (isBackupHealthier) {
            effectiveBot = {
              ...effectiveBot,
              accountProfileId: sameEngineAlt.id,
            };
            opts.onStatus?.(
              `主账号剩余额度偏低，已提前切至同引擎备用账号「${sameEngineAlt.label}」`,
            );
          }
        }
      }
    }
  }

  // Model-scoped multi-account failover (e.g. Claude Fable 7d exhausted -> switch to healthy Claude account)
  {
    const modelAccRes = resolveBestAvailableAccountForModel(
      store.dataDir,
      store,
      effectiveBot.engine,
      effectiveBot.accountProfileId,
      effectiveBot.model,
    );
    if (modelAccRes.switchedFrom && modelAccRes.accountId) {
      effectiveBot = {
        ...effectiveBot,
        accountProfileId: modelAccRes.accountId,
      };
      opts.onStatus?.(
        modelAccRes.reason ??
          `当前账号模型配额已耗尽，已自动切换至同引擎备用账号「${modelAccRes.accountLabel ?? modelAccRes.accountId}」`,
      );
    }
  }

  const cliCandidates: CliEngineId[] = [];
  if (
    effectiveBot.engine === "codex" ||
    effectiveBot.engine === "claude" ||
    effectiveBot.engine === "antigravity-acp"
  ) {
    cliCandidates.push(effectiveBot.engine);
  } else if (effectiveBot.engine === "gemini") {
    // Prefer native Antigravity CLI (agy) when installed for fast stream-json + session reuse,
    // falling back to standalone gemini CLI if agy is unavailable.
    if (resolveAntigravityAcpBinary()) {
      cliCandidates.push("antigravity-acp", "gemini");
    } else {
      cliCandidates.push("gemini");
    }
  } else if (effectiveBot.engine === "antigravity") {
    cliCandidates.push("antigravity-acp");
  } else if (effectiveBot.engine === "grok") {
    cliCandidates.push("grok");
  }
  if (fallbackSpec.cliEngine && !cliCandidates.includes(fallbackSpec.cliEngine)) {
    cliCandidates.push(fallbackSpec.cliEngine);
  }
  for (const fallback of ["antigravity-acp", "codex", "claude", "gemini"] as const) {
    if (!cliCandidates.includes(fallback)) cliCandidates.push(fallback);
  }

  const primaryAccountCtx = resolveAccountExecutionContext(
    store.dataDir,
    effectiveBot.engine,
    effectiveBot.accountProfileId,
  );
  const collabBridge =
    opts.disableCollabMcp || isEphemeralReadOnly
      ? null
      : prepareCollabMcpBridge(store.dataDir, opts.threadId, effectiveBot.id, undefined, {
          ...(isRealMembersOnlyAssistant ? { dispatchScope: "real_members_only" } : {}),
          turnReadOnly: effectiveReadOnly,
        });

  const errors: string[] = [];
  if (isOpenAiCompatibleEngine(effectiveBot.engine)) {
    const compatEngine = effectiveBot.engine;
    const triedCompatAccounts = new Set<string>();
    let currentCompatCtx = primaryAccountCtx;

    for (let accAttempt = 0; accAttempt < 4; accAttempt++) {
      if (run.controller.signal.aborted) return "";
      triedCompatAccounts.add(currentCompatCtx.profile.id);
      const creds = currentCompatCtx.apiCreds ?? resolveApiCredentials(store.dataDir, compatEngine);
      if (!creds) break;

      const primaryModel = effectiveBot.model || creds.model;
      const agenticCwdActive = Boolean(!opts.rawPromptMode && effectiveCwd && fs.existsSync(effectiveCwd));
      let hitRateLimit = false;
      let rateLimitReason = "";

      const releaseIpSlot = await acquireEngineIpSlot(
        compatEngine,
        currentCompatCtx.profile.id,
        currentCompatCtx.profile.proxyUrl,
      );
      try {
        // 1) OpenCode Harness for API-only engines when opencode CLI is installed & working directory is active
        if (agenticCwdActive && !effectiveReadOnly && isApiOnlyHarnessEngine(compatEngine)) {
          const openCodeBin = resolveOpenCodeBinary();
          if (openCodeBin && !run.controller.signal.aborted) {
            try {
              const openCodeEnv = collabBridge
                ? { ...currentCompatCtx.env, ...collabBridge.env }
                : { ...currentCompatCtx.env };
              const openCodeOut = await runOpenCodeHarness(
                openCodeBin,
                compatEngine,
                { ...creds, model: primaryModel },
                fullPrompt,
                run,
                onDelta,
                {
                  cwd: effectiveCwd,
                  env: openCodeEnv,
                  ...(collabBridge?.nodeCommand && collabBridge.collabMcpServerPath
                    ? {
                        collabMcp: {
                          nodeCommand: collabBridge.nodeCommand,
                          collabMcpServerPath: collabBridge.collabMcpServerPath,
                          usesElectronFallback: collabBridge.usesElectronFallback,
                        },
                      }
                    : {}),
                  onStatus: opts.onStatus,
                  onActivity: opts.onActivity,
                  onSpawnPid: handleSpawnPid,
                },
              );
              if (openCodeOut) return openCodeOut;
            } catch (ocErr) {
              errors.push(ocErr instanceof Error ? ocErr.message : String(ocErr));
              resetStreamBeforeRetry();
              if (isRateLimitOrQuotaError(ocErr)) {
                hitRateLimit = true;
                rateLimitReason = ocErr instanceof Error ? ocErr.message : String(ocErr);
              }
            }
          }
        }

        // 2) Built-in OpenAI-Compatible Agentic Tool-Use Loop (zero-dependency fallback)
        if (!hitRateLimit && !run.controller.signal.aborted) {
          const toolOptions = agenticCwdActive
            ? {
                tools: isEphemeralReadOnly
                  ? BUILTIN_AGENTIC_TOOLS.filter((t) => EPHEMERAL_READONLY_ALLOWED_TOOLS.has(t.function.name))
                  : opts.sessionRole === "front"
                    ? BUILTIN_AGENTIC_TOOLS.filter((t) => !FRONT_DISALLOWED_HEAVY_TOOLS.has(t.function.name))
                    : effectiveReadOnly
                      ? BUILTIN_AGENTIC_TOOLS.filter(
                          (t) => t.function.name !== "write_file" && t.function.name !== "run_command",
                        )
                      : BUILTIN_AGENTIC_TOOLS,
                toolExecutor: createBuiltinAgenticToolExecutor(store, effectiveCwd, effectiveAutoApprove, {
                  signal: run.controller.signal,
                  threadId: opts.threadId,
                  bot: effectiveBot,
                  addDirs: effectiveAddDirs,
                  readOnly: effectiveReadOnly,
                  ephemeral: isEphemeralReadOnly,
                  sessionRole: opts.sessionRole,
                }),
                maxToolIterations: 12,
                onStatus: opts.onStatus,
                onToolEvent: opts.onToolEvent,
              }
            : {};

          try {
            return await runOpenAiStream(
              { ...creds, model: primaryModel },
              effectiveSystemContext,
              effectiveUserPrompt,
              run.controller.signal,
              onDelta,
              opts.onActivity,
              {
                effortLevel:
                  mapWorkflowEffortToNative(effectiveBot.effortLevel, compatEngine, primaryModel) ??
                  effectiveBot.effortLevel,
                engine: compatEngine,
                maxTokens: guardMaxSingleTurnTokens,
                onUsage: opts.onUsage,
                ...toolOptions,
              },
            );
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
            resetStreamBeforeRetry();
            if (isRateLimitOrQuotaError(err)) {
              hitRateLimit = true;
              rateLimitReason = err instanceof Error ? err.message : String(err);
            } else if (fallbackSpec.model && fallbackSpec.model !== primaryModel && !run.controller.signal.aborted) {
              try {
                return await runOpenAiStream(
                  { ...creds, model: fallbackSpec.model },
                  effectiveSystemContext,
                  effectiveUserPrompt,
                  run.controller.signal,
                  onDelta,
                  opts.onActivity,
                  {
                    effortLevel:
                      mapWorkflowEffortToNative(effectiveBot.effortLevel, compatEngine, fallbackSpec.model) ??
                      effectiveBot.effortLevel,
                    engine: compatEngine,
                    maxTokens: guardMaxSingleTurnTokens,
                    onUsage: opts.onUsage,
                    ...toolOptions,
                  },
                );
              } catch (fbErr) {
                errors.push(fbErr instanceof Error ? fbErr.message : String(fbErr));
                resetStreamBeforeRetry();
                if (isRateLimitOrQuotaError(fbErr)) {
                  hitRateLimit = true;
                  rateLimitReason = fbErr instanceof Error ? fbErr.message : String(fbErr);
                }
              }
            }
          }
        }
      } finally {
        releaseIpSlot();
      }

      if (hitRateLimit && !run.controller.signal.aborted) {
        markAccountRateLimited(compatEngine, currentCompatCtx.profile.id, {
          reason: rateLimitReason || "HTTP 429 / quota exhausted",
        });
        const nextSameEngine = findNextAvailableSameEngineAccount(
          store.dataDir,
          compatEngine,
          triedCompatAccounts,
          store,
          primaryModel,
        );
        if (nextSameEngine) {
          opts.onStatus?.(`当前账号额度已满，已自动切换至同引擎备用账号「${nextSameEngine.label}」`);
          currentCompatCtx = resolveAccountExecutionContext(store.dataDir, compatEngine, nextSameEngine.id);
          resetStreamBeforeRetry();
          continue;
        }
      }
      break;
    }
  }

  for (let idx = 0; idx < cliCandidates.length; idx++) {
    const eng = cliCandidates[idx]!;
    if (run.controller.signal.aborted) return "";
    const bin =
      eng === "antigravity-acp" || eng === "antigravity"
        ? resolveAntigravityAcpBinary()
        : eng === "grok"
          ? resolveGrokCliBinary()
          : resolveCliBinary(eng);
    if (!bin) continue;

    if (idx > 0) {
      const fbGuard = evaluateAccountQuotaGuard(store.dataDir, eng, null, store);
      if (!fbGuard.allowed && fbGuard.action === "block") {
        errors.push(`${eng}: 配额护栏已阻止回退 (${fbGuard.reason ?? "达到配额上限"})`);
        continue;
      }
    }

    const triedEngAccounts = new Set<string>();
    const initialModelForEng = resolveModelForCliCandidate(eng, idx, effectiveBot.model, fallbackSpec, store);
    const initialAccForEng =
      idx === 0
        ? effectiveBot.accountProfileId
        : resolveBestAvailableAccountForModel(store.dataDir, store, eng, null, initialModelForEng).accountId;
    let currentCliCtx =
      idx === 0
        ? primaryAccountCtx
        : resolveAccountExecutionContext(store.dataDir, eng, initialAccForEng ?? undefined);

    for (let accAttempt = 0; accAttempt < 4; accAttempt++) {
      if (run.controller.signal.aborted) return "";
      triedEngAccounts.add(currentCliCtx.profile.id);
      resetStreamBeforeRetry();

      const cliEnv = collabBridge
        ? { ...currentCliCtx.env, ...collabBridge.env }
        : { ...currentCliCtx.env };
      if (collabBridge) {
        const isTestEnv = process.env.VITEST === "true" || process.env.THREE_PACE_TEST_MODE === "1";
        if (eng === "gemini") {
          const geminiHome = cliEnv.GEMINI_CLI_HOME || (!isTestEnv ? os.homedir() : "");
          if (geminiHome) {
            ensureGeminiCollabMcpRegistered(geminiHome);
          }
        } else if (eng === "antigravity-acp" || eng === "antigravity") {
          const agyDir =
            cliEnv.ANTIGRAVITY_APP_DATA_DIR ||
            (!isTestEnv ? path.join(cliEnv.HOME || os.homedir(), ".gemini", "antigravity") : "");
          if (agyDir) {
            ensureAntigravityCollabMcpRegistered(agyDir, undefined, {
              dataDir: store.dataDir,
              currentThreadId: opts.threadId,
            });
          }
        }
      }
      const primaryModelForEng = resolveModelForCliCandidate(eng, idx, effectiveBot.model, fallbackSpec, store);
      const usesNativeCliSystemPrompt =
        (eng === "claude" || eng === "codex") && !opts.rawPromptMode && Boolean(effectiveSystemContext.trim());
      const cliPromptForEng = usesNativeCliSystemPrompt ? effectiveUserPrompt : fullPrompt;
      const cliSystemPromptForEng = usesNativeCliSystemPrompt ? effectiveSystemContext : undefined;
      const activeAccountId = currentCliCtx.profile.id;
      const cliSessionBotId = opts.sessionRole === "front" ? `${opts.bot.id}::front` : opts.bot.id;
      const canSaveSession = Boolean(opts.threadId && supportsCliSessionResume(eng));
      const canResume = Boolean(accAttempt === 0 && canSaveSession);
      const onSessionId =
        canSaveSession || opts.onSessionId
          ? (sessionId: string) => {
              if (canSaveSession) {
                setCliSessionSlot(store.dataDir, opts.threadId!, cliSessionBotId, eng, sessionId, undefined, activeAccountId);
              }
              opts.onSessionId?.(sessionId);
            }
          : undefined;
      const markTurnLastSeen = () => {
        if (canSaveSession && (opts.assistantMessageId || latestTurnInputTokens > 0)) {
          updateCliSessionLastSeen(
            store.dataDir,
            opts.threadId!,
            cliSessionBotId,
            eng,
            opts.assistantMessageId,
            activeAccountId,
            latestTurnInputTokens > 0 ? latestTurnInputTokens : undefined,
          );
        }
      };

      let hitRateLimit = false;
      let rateLimitReason = "";
      const releaseIpSlot = await acquireEngineIpSlot(
        eng,
        currentCliCtx.profile.id,
        currentCliCtx.profile.proxyUrl,
      );
      try {
        const explicitResumeId =
          idx === 0 &&
          accAttempt === 0 &&
          effectiveBot.engine === initialEngine &&
          (effectiveBot.accountProfileId ?? null) === initialAccountId &&
          typeof opts.resumeSessionId === "string" &&
          opts.resumeSessionId.trim() &&
          supportsCliSessionResume(eng)
            ? opts.resumeSessionId.trim()
            : undefined;
        const existingSlot =
          !explicitResumeId && canResume
            ? getCliSessionSlot(store.dataDir, opts.threadId!, cliSessionBotId, eng, activeAccountId)
            : undefined;
        const previousInputTokens = Math.max(
          existingSlot?.lastInputTokens ?? 0,
          opts.threadId
            ? resolveRecentThreadInputTokens(snapNow.messagesByThread[opts.threadId], opts.bot.id)
            : 0,
        );
        const skipBloatedReadOnlyResume =
          !explicitResumeId &&
          Boolean(existingSlot?.sessionId) &&
          shouldSkipCliResumeForTurn({
            readOnly: effectiveReadOnly,
            sessionRole: opts.sessionRole,
            engine: eng,
            previousInputTokens,
          });
        if (skipBloatedReadOnlyResume) {
          appendBotDebugLog(
            opts.bot.id,
            `[session:skip-readonly-resume] skipped bloated ${eng} session (${previousInputTokens} input tokens > 220000) for fast read-only/front turn`,
          );
        }
        const resumeTargetSessionId = skipBloatedReadOnlyResume
          ? undefined
          : (explicitResumeId ?? existingSlot?.sessionId);
        if (resumeTargetSessionId && !run.controller.signal.aborted) {
          const excludeIds = new Set<string>(
            [opts.userMessageId, opts.assistantMessageId].filter((id): id is string => Boolean(id)),
          );
          const syncBlock =
            !explicitResumeId && opts.threadId
              ? buildCrossEngineIncrementalSyncBlock(
                  snapNow,
                  opts.threadId,
                  existingSlot?.lastSeenMessageId,
                  excludeIds,
                )
              : "";
          const concisePrompt = buildResumeTurnPrompt(
            opts.userPrompt,
            opts.turnAttachments,
            syncBlock,
            !opts.rawPromptMode ? opts.resumeDynamicContext : undefined,
          );
          const resumeController = new AbortController();
          const onParentAbortForResume = () => resumeController.abort();
          run.controller.signal.addEventListener("abort", onParentAbortForResume, { once: true });
          const resumeRun: typeof run = {
            ...run,
            controller: resumeController,
          };
          let resumeHasLiveness = false;
          let resumeStartupTimedOut = false;
          const markResumeLive = () => {
            if (resumeHasLiveness) return;
            resumeHasLiveness = true;
            if (resumeStartupTimer) {
              clearTimeout(resumeStartupTimer);
              resumeStartupTimer = null;
            }
          };
          let resumeStartupTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
            if (resumeHasLiveness || run.controller.signal.aborted) return;
            resumeStartupTimedOut = true;
            appendBotDebugLog(
              opts.bot.id,
              `[resume:auto-recover] stale ${eng} --resume produced 0 output for 45s; clearing session slot and retrying fresh`,
            );
            if (!explicitResumeId && opts.threadId) {
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng, activeAccountId);
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng);
            }
            resumeController.abort();
            try {
              resumeRun.child?.kill("SIGTERM");
            } catch {
              // ignore kill errors
            }
          }, 45_000);
          resumeStartupTimer.unref?.();

          try {
            const resumedText = await runCliEngine(eng, bin, concisePrompt, resumeRun, (delta) => {
              markResumeLive();
              onDelta(delta);
            }, {
              model: primaryModelForEng,
              effortLevel:
                mapWorkflowEffortToNative(opts.bot.effortLevel, eng === "antigravity" || eng === "antigravity-acp" ? "agy" : eng, primaryModelForEng) ??
                opts.bot.effortLevel,
              env: cliEnv,
              cwd: effectiveCwd,
              addDirs: effectiveAddDirs,
              autoApprove: effectiveAutoApprove,
              readOnly: effectiveReadOnly,
              sessionRole: opts.sessionRole,
              imagePaths: opts.imagePaths,
              resumeSessionId: resumeTargetSessionId,
              ...(cliSystemPromptForEng ? { systemPrompt: cliSystemPromptForEng } : {}),
              ...(collabBridge
                ? {
                    claudeMcpConfigPath: collabBridge.claudeMcpConfigPath,
                    codexConfigOverrides: collabBridge.codexConfigOverrides,
                  }
                : {}),
              onStatus: (st) => {
                markResumeLive();
                opts.onStatus?.(st);
              },
              onToolEvent: (ev) => {
                markResumeLive();
                opts.onToolEvent?.(ev);
              },
              onSessionId,
              onUsage: wrappedOnUsage,
              onActivity: () => {
                markResumeLive();
                opts.onActivity?.();
              },
              onSpawnPid: handleSpawnPid,
            });
            if (resumedText && !resumeStartupTimedOut) {
              markTurnLastSeen();
              return resumedText;
            }
            if (run.controller.signal.aborted) return "";
            if (!explicitResumeId && opts.threadId) {
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng, activeAccountId);
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng);
            }
          } catch (resumeErr) {
            if (run.controller.signal.aborted) return "";
            resetStreamBeforeRetry();
            if (!explicitResumeId && opts.threadId) {
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng, activeAccountId);
              deleteCliSessionSlot(store.dataDir, opts.threadId, cliSessionBotId, eng);
            }
            if (!resumeStartupTimedOut && isRateLimitOrQuotaError(resumeErr)) {
              const msg = resumeErr instanceof Error ? resumeErr.message : String(resumeErr);
              errors.push(`${eng}: ${msg}`);
              hitRateLimit = true;
              rateLimitReason = msg;
            }
          } finally {
            if (resumeStartupTimer) {
              clearTimeout(resumeStartupTimer);
              resumeStartupTimer = null;
            }
            run.controller.signal.removeEventListener("abort", onParentAbortForResume);
          }
        }

        if (!hitRateLimit && !run.controller.signal.aborted) {
          resetStreamBeforeRetry();
          try {
            const text = await runCliEngine(eng, bin, cliPromptForEng, run, onDelta, {
              model: primaryModelForEng,
              effortLevel:
                mapWorkflowEffortToNative(opts.bot.effortLevel, eng === "antigravity" || eng === "antigravity-acp" ? "agy" : eng, primaryModelForEng) ??
                opts.bot.effortLevel,
              env: cliEnv,
              cwd: effectiveCwd,
              addDirs: effectiveAddDirs,
              autoApprove: effectiveAutoApprove,
              readOnly: effectiveReadOnly,
              sessionRole: opts.sessionRole,
              imagePaths: opts.imagePaths,
              ...(cliSystemPromptForEng ? { systemPrompt: cliSystemPromptForEng } : {}),
              ...(collabBridge
                ? {
                    claudeMcpConfigPath: collabBridge.claudeMcpConfigPath,
                    codexConfigOverrides: collabBridge.codexConfigOverrides,
                  }
                : {}),
              onStatus: opts.onStatus,
              onToolEvent: opts.onToolEvent,
              onSessionId,
              onUsage: wrappedOnUsage,
              onActivity: opts.onActivity,
              onSpawnPid: handleSpawnPid,
            });
            if (text) {
              markTurnLastSeen();
              return text;
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`${eng}: ${msg}`);
            resetStreamBeforeRetry();
            if (isRateLimitOrQuotaError(err)) {
              hitRateLimit = true;
              rateLimitReason = msg;
            }
          }
        }

        if (
          !hitRateLimit &&
          idx === 0 &&
          accAttempt === 0 &&
          fallbackSpec.model &&
          fallbackSpec.model !== primaryModelForEng &&
          (!fallbackSpec.cliEngine || fallbackSpec.cliEngine === eng) &&
          isModelCompatibleWithCliEngine(eng, fallbackSpec.model) &&
          !run.controller.signal.aborted
        ) {
          resetStreamBeforeRetry();
          try {
            const fbText = await runCliEngine(eng, bin, cliPromptForEng, run, onDelta, {
              model: fallbackSpec.model,
              effortLevel:
                mapWorkflowEffortToNative(opts.bot.effortLevel, eng === "antigravity" || eng === "antigravity-acp" ? "agy" : eng, fallbackSpec.model) ??
                opts.bot.effortLevel,
              env: cliEnv,
              cwd: effectiveCwd,
              addDirs: effectiveAddDirs,
              autoApprove: effectiveAutoApprove,
              readOnly: effectiveReadOnly,
              sessionRole: opts.sessionRole,
              imagePaths: opts.imagePaths,
              ...(cliSystemPromptForEng ? { systemPrompt: cliSystemPromptForEng } : {}),
              ...(collabBridge
                ? {
                    claudeMcpConfigPath: collabBridge.claudeMcpConfigPath,
                    codexConfigOverrides: collabBridge.codexConfigOverrides,
                  }
                : {}),
              onStatus: opts.onStatus,
              onToolEvent: opts.onToolEvent,
              onSessionId,
              onUsage: wrappedOnUsage,
              onActivity: opts.onActivity,
              onSpawnPid: handleSpawnPid,
            });
            if (fbText) {
              markTurnLastSeen();
              return fbText;
            }
          } catch (fbErr) {
            const msg = fbErr instanceof Error ? fbErr.message : String(fbErr);
            errors.push(`${eng} (${fallbackSpec.model}): ${msg}`);
            resetStreamBeforeRetry();
            if (isRateLimitOrQuotaError(fbErr)) {
              hitRateLimit = true;
              rateLimitReason = msg;
            }
          }
        }
      } finally {
        releaseIpSlot();
      }

      if (hitRateLimit && !run.controller.signal.aborted) {
        markAccountRateLimited(eng, currentCliCtx.profile.id, {
          reason: rateLimitReason || "HTTP 429 / quota exhausted",
        });
        const nextSameEngine = findNextAvailableSameEngineAccount(
          store.dataDir,
          eng,
          triedEngAccounts,
          store,
          primaryModelForEng,
        );
        if (nextSameEngine) {
          opts.onStatus?.(`当前账号额度已满，已自动切换至同引擎备用账号「${nextSameEngine.label}」`);
          currentCliCtx = resolveAccountExecutionContext(store.dataDir, eng, nextSameEngine.id);
          resetStreamBeforeRetry();
          continue;
        }
      }
      break;
    }
  }

  const fallbackCreds =
    (fallbackSpec.engine ? resolveApiCredentials(store.dataDir, fallbackSpec.engine) : null) ??
    primaryAccountCtx.apiCreds ??
    resolveApiCredentials(store.dataDir, effectiveBot.engine);
  if (fallbackCreds && !run.controller.signal.aborted) {
    resetStreamBeforeRetry();
    const apiModel = fallbackSpec.model || fallbackCreds.model;
    try {
      return await runOpenAiStream(
        { ...fallbackCreds, model: apiModel },
        effectiveSystemContext,
        effectiveUserPrompt,
        run.controller.signal,
        onDelta,
        opts.onActivity,
        {
          effortLevel:
            mapWorkflowEffortToNative(effectiveBot.effortLevel, fallbackSpec.engine ?? effectiveBot.engine, apiModel) ??
            effectiveBot.effortLevel,
          maxTokens: guardMaxSingleTurnTokens,
          onUsage: opts.onUsage,
        },
      );
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return `当前未能连接到 ${effectiveBot.engine} 引擎${errors.length ? `（${errors[0]}）` : ""}。请前往「设置 → AI 引擎账号」检查本地 CLI（agy / codex / claude / gemini）登录状态或配置 API Key。`;
}

export function stopAiRunByTaskLineId(
  store: ThreePaceStore,
  taskLineId: string,
): boolean {
  const matchingEntries: Array<[string, ActiveRun]> = [];
  for (const [key, run] of activeRuns.entries()) {
    if (run.taskLineId === taskLineId) {
      matchingEntries.push([key, run]);
    }
  }
  if (matchingEntries.length === 0) return false;

  const now = Date.now();
  for (const [key, existing] of matchingEntries) {
    activeRuns.delete(key);
    activeBotTurnMeta.delete(existing.botId);
    appendBotDebugLog(existing.botId, `[turn:aborted] stopped by taskLine=${taskLineId}`);
    terminateRunGracefully(existing);
    endKernelTurnForRun(store, existing, { state: "cancelled", replyMessageId: existing.messageId });

    const threadId = key.includes("::") ? key.slice(0, key.indexOf("::")) : key;
    let finalText = "";
    store.mutate("ai_run_task_stopped", (snap) => {
      const botStillRunningElsewhere = Array.from(activeRuns.values()).some((r) => r.botId === existing.botId);
      if (!botStillRunningElsewhere) {
        const bot = snap.bots.find((b) => b.id === existing.botId);
        if (bot) {
          bot.busy = false;
          bot.turnPhase = "idle";
          bot.activeThreadId = null;
          bot.activeSurface = null;
          bot.currentActivity = null;
        }
      }
      const msg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === existing.messageId);
      if (msg) {
        markRunningToolCallsDone(existing.toolCalls, now);
        attachToolCallsSnapshot(msg, existing.toolCalls);
        sweepMessageRunningToolCalls(msg, now);
        if (!msg.text.trim()) {
          msg.text = existing.streamedText.trim()
            ? `${existing.streamedText.trim()}\n\n（已手动停止该任务）`
            : "（已手动停止该任务）";
        }
        finalText = msg.text;
      }
      updateTaskLineOnCompletion(snap, existing.taskLineId, existing.taskStepId, existing.botId, "failed", now, true);
    });
    store.broadcast({
      type: "stream_done",
      threadId,
      messageId: existing.messageId,
      botId: existing.botId,
      text: finalText,
      at: now,
    });
    emitTurnCompleteOnce(existing, {
      threadId,
      bot: existing.bot,
      finalText,
      botMessageId: existing.messageId,
      aborted: true,
      taskLineId: existing.taskLineId ?? null,
    });
  }
  return true;
}

const SILENT_SENTINEL_RE = /^\[?\s*(?:SILENT|NO_REPLY|SKIP)\s*\]?$/i;
const BARE_ACK_RE = /^(?:收到|好的|好|明白|了解|知道了|嗯|嗯嗯|ok|okay|ack|noted)[。！!.,，~～]*$/i;

export function isSilentSuppressedOutput(text: string): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return true;
  if (SILENT_SENTINEL_RE.test(trimmed)) return true;
  if (trimmed.length <= 6 && BARE_ACK_RE.test(trimmed)) return true;
  return false;
}

function isEmptyFinalizedBotMessage(msg: Message): boolean {
  const withTools = msg as MessageWithToolCalls;
  return (
    msg.role === "bot" &&
    !(msg.text || "").trim() &&
    !msg.actionCard &&
    !(msg.attachments && msg.attachments.length > 0) &&
    !msg.liveTaskCard &&
    !(withTools.toolCalls && withTools.toolCalls.length > 0)
  );
}

export function stopThreadAiRun(
  store: ThreePaceStore,
  threadId: string,
  targetBotId?: string,
): { ok: boolean; stopped: boolean } {
  const matchingEntries: Array<[string, ActiveRun]> = [];
  for (const [key, run] of activeRuns.entries()) {
    if (key === threadId || key.startsWith(`${threadId}::`)) {
      if (!targetBotId || run.botId === targetBotId) {
        matchingEntries.push([key, run]);
      }
    }
  }

  let stoppedAny = false;

  for (const [key, existing] of matchingEntries) {
    stoppedAny = true;
    activeRuns.delete(key);
    const startedAt = activeBotTurnMeta.get(existing.botId)?.startedAt ?? Date.now();
    activeBotTurnMeta.delete(existing.botId);
    appendBotDebugLog(existing.botId, `[turn:aborted] stopped in thread=${threadId}`);
    terminateRunGracefully(existing);
    endKernelTurnForRun(store, existing, { state: "cancelled", replyMessageId: existing.messageId });

    let finalText = "";
    const now = Date.now();
    store.mutate("ai_run_stopped", (snap, helpers) => {
      const bot = snap.bots.find((b) => b.id === existing.botId);
      if (bot) {
        bot.busy = false;
        bot.turnPhase = "idle";
        bot.activeThreadId = null;
        bot.activeSurface = null;
        bot.currentActivity = null;
      }
      const msg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === existing.messageId);
      if (msg) {
        markRunningToolCallsDone(existing.toolCalls, now);
        attachToolCallsSnapshot(msg, existing.toolCalls);
        sweepMessageRunningToolCalls(msg, now);
        const doneTools = existing.toolCalls.length;
        const elapsedSec = Math.max(0, Math.round((now - startedAt) / 1000));
        const stoppedNote = `> ⏹ 已手动停止（已完成 ${doneTools} 项操作 · 耗时 ${elapsedSec}s）`;
        const partial = existing.streamedText.trim() || msg.text.trim();
        if (partial && !partial.includes("⏹ 已手动停止")) {
          msg.text = `${partial}\n\n${stoppedNote}`;
        } else if (!partial) {
          msg.text = stoppedNote;
        }
        (msg as Message & { streaming?: boolean }).streaming = false;
        finalizeMessageLiveTaskCard(msg, "cancelled", now);
        helpers.emitMessage(msg);
        finalText = msg.text;
      }
      updateTaskLineOnCompletion(snap, existing.taskLineId, existing.taskStepId, existing.botId, "failed", now, true);
    });
    store.broadcast({ type: "stream_done", threadId, messageId: existing.messageId, botId: existing.botId, text: finalText, at: now });
    emitTurnCompleteOnce(existing, {
      threadId,
      bot: existing.bot,
      finalText,
      botMessageId: existing.messageId,
      aborted: true,
      taskLineId: existing.taskLineId ?? null,
    });
  }

  // Always sweep stale/orphaned busy bots, running taskLines, and empty bot placeholders
  // in this thread even if the underlying in-memory run already exited or was lost on restart.
  const now = Date.now();
  const staleBroadcasts: Array<{ messageId: string; botId: string; text: string }> = [];
  store.mutate("ai_run_stop_reconcile", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    const candidateBotIds = new Set<string>();
    if (targetBotId) {
      candidateBotIds.add(targetBotId);
    } else {
      if (thread?.kind === "bot_dm" && thread.targetId) {
        candidateBotIds.add(thread.targetId);
      } else if (thread?.kind === "group" && thread.targetId) {
        const grp = snap.groups.find((g) => g.id === thread.targetId);
        for (const id of grp?.memberBotIds ?? []) candidateBotIds.add(id);
      }
      for (const tl of snap.taskLines) {
        if (tl.threadId === threadId && (tl.status === "running" || tl.status === "waiting_user")) {
          if (tl.leadBotId) candidateBotIds.add(tl.leadBotId);
        }
      }
    }

    for (const bot of snap.bots) {
      if (!candidateBotIds.has(bot.id)) continue;
      if (bot.busy || (bot.turnPhase && bot.turnPhase !== "idle")) {
        bot.busy = false;
        bot.turnPhase = "idle";
        bot.activeThreadId = null;
        bot.activeSurface = null;
        bot.currentActivity = null;
        stoppedAny = true;
      }
    }

    for (const tl of snap.taskLines) {
      if (tl.threadId !== threadId) continue;
      if (targetBotId && tl.leadBotId !== targetBotId) continue;
      if (tl.status === "running" || tl.status === "waiting_user") {
        abortTaskLineWorkers(tl.id);
        removeTaskNeedsYouInDraft(snap, tl.id);
        tl.status = "failed";
        tl.completedAt = now;
        tl.updatedAt = now;
        if (tl.liveTaskCard) {
          tl.liveTaskCard.phase = "cancelled";
          tl.liveTaskCard.updatedAt = now;
          const tMsgs = snap.messagesByThread[threadId];
          if (tMsgs) {
            snap.messagesByThread[threadId] = tMsgs.filter(
              (m) => !(m.kind === "task_card" && m.liveTaskCard?.taskLineId === tl.id),
            );
          }
        }
        for (const st of tl.steps) {
          if (st.status === "running") st.status = "blocked";
        }
        stoppedAny = true;
      }
    }

    const msgs = snap.messagesByThread[threadId] ?? [];
    for (let i = Math.max(0, msgs.length - 6); i < msgs.length; i += 1) {
      const m = msgs[i] as (Message & { streaming?: boolean }) | undefined;
      if (!m || m.role !== "bot") continue;
      if (targetBotId && m.senderBotId !== targetBotId) continue;
      let touched = false;
      if (m.streaming === true || m.liveTaskCard?.phase === "running") {
        m.streaming = false;
        if (m.liveTaskCard?.phase === "running") {
          finalizeMessageLiveTaskCard(m, "cancelled", now);
        }
        touched = true;
      }
      if (sweepMessageRunningToolCalls(m, now)) {
        touched = true;
      }
      if (!m.text.trim() && !(m.attachments && m.attachments.length > 0) && !m.liveTaskCard && !m.actionCard) {
        m.text = "（已手动停止生成）";
        if (m.senderBotId) {
          staleBroadcasts.push({ messageId: m.id, botId: m.senderBotId, text: m.text });
        }
        touched = true;
      }
      if (touched) {
        helpers.emitMessage(m);
        stoppedAny = true;
      }
    }
  });

  for (const item of staleBroadcasts) {
    store.broadcast({
      type: "stream_done",
      threadId,
      messageId: item.messageId,
      botId: item.botId,
      text: item.text,
      at: now,
    });
  }

  const kernelBridgeForStop = getActiveKernelBridge(store);
  if (kernelBridgeForStop) {
    for (const entry of kernelBridgeForStop.kernel.liveTurns.snapshot().turns) {
      if (entry.threadId === threadId && (!targetBotId || entry.botId === targetBotId)) {
        kernelBridgeForStop.markTurnEnded(entry.turnId, { state: "cancelled" });
        kernelBridgeForStop.releaseRoomLock(entry.botId, entry.turnId);
        stoppedAny = true;
      }
    }
  }

  return { ok: true, stopped: stoppedAny };
}

function terminateRunGracefully(run: ActiveRun): void {
  run.aborted = true;
  run.controller.abort();
  killChildProcessGroup(run.child);
}

export function steerThreadAiRun(
  store: ThreePaceStore,
  threadId: string,
  steeringText: string,
  opts?: {
    taskLineId?: string;
    botId?: string;
    skipFront?: boolean;
    mergeOnlyForBotId?: string;
    silentSupersedeIfEmpty?: boolean;
  },
): { steered: boolean; mergedPrompt: string; previousPartial: string; previousCapsuleMessages: Message[] } {
  const skipFront = opts?.skipFront !== false;
  const matchesRun = (run: ActiveRun | undefined): boolean => {
    if (!run) return false;
    if (skipFront && run.sessionRole === "front") return false;
    if (opts?.taskLineId && run.taskLineId && run.taskLineId !== opts.taskLineId) return false;
    if (opts?.botId && run.botId !== opts.botId) return false;
    return true;
  };
  let matchedKey: string | null =
    activeRuns.has(threadId) && matchesRun(activeRuns.get(threadId)) ? threadId : null;
  if (!matchedKey) {
    const prefix = `${threadId}::`;
    for (const [key, run] of activeRuns.entries()) {
      if (key.startsWith(prefix) && matchesRun(run)) {
        matchedKey = key;
        break;
      }
    }
  }
  const prev = matchedKey ? activeRuns.get(matchedKey) : undefined;
  if (!prev || !matchedKey) {
    return { steered: false, mergedPrompt: steeringText, previousPartial: "", previousCapsuleMessages: [] };
  }
  prev.steered = true;
  activeRuns.delete(matchedKey);
  terminateRunGracefully(prev);
  endKernelTurnForRun(store, prev, { state: "cancelled", replyMessageId: prev.messageId });

  const now = Date.now();
  const partial = prev.streamedText.trim();
  const dropEmptySuperseded = Boolean(opts?.silentSupersedeIfEmpty && !partial);
  const finalPrevText = dropEmptySuperseded
    ? ""
    : partial
      ? `${partial}\n\n（已根据你的新指令调整方向）`
      : "（已根据你的新指令调整方向）";
  store.mutate("ai_run_steered", (snap) => {
    const prevBot = snap.bots.find((b) => b.id === prev.botId);
    if (prevBot) {
      prevBot.busy = false;
      prevBot.turnPhase = "idle";
      prevBot.activeThreadId = null;
      prevBot.currentActivity = null;
    }
    const threadMsgs = snap.messagesByThread[threadId] ?? [];
    if (dropEmptySuperseded) {
      const idx = threadMsgs.findIndex((m) => m.id === prev.messageId);
      if (idx >= 0) {
        threadMsgs.splice(idx, 1);
      }
    } else {
      const msg = threadMsgs.find((m) => m.id === prev.messageId);
      if (msg) {
        markRunningToolCallsDone(prev.toolCalls);
        attachToolCallsSnapshot(msg, prev.toolCalls);
        msg.text = finalPrevText;
      }
    }
    updateTaskLineOnCompletion(snap, prev.taskLineId, prev.taskStepId, prev.botId, "done", now);
  });
  store.broadcast({
    type: "stream_done",
    threadId,
    messageId: prev.messageId,
    botId: prev.botId,
    text: finalPrevText,
    at: now,
  });
  emitTurnCompleteOnce(prev, {
    threadId,
    bot: prev.bot,
    finalText: finalPrevText,
    botMessageId: prev.messageId,
    aborted: true,
    taskLineId: prev.taskLineId ?? null,
  });

  // Track 9 · a continuation for ANOTHER bot never inherits the previous bot's prompt; a continuation for the same
  // bot merges only the previous BASE text — capsule references are re-authorized by the caller, never re-used expanded.
  if (opts?.mergeOnlyForBotId && prev.botId !== opts.mergeOnlyForBotId) {
    return { steered: true, mergedPrompt: steeringText, previousPartial: "", previousCapsuleMessages: [] };
  }
  const partialSection = partial ? `\n\n[Partial Draft Before Steering]\n${partial.slice(0, 1200)}` : "";
  const mergedPrompt = `${prev.basePrompt ?? prev.userPrompt}${partialSection}\n\n[User Soft-Steer Interruption]\n${steeringText}`;
  return { steered: true, mergedPrompt, previousPartial: partial, previousCapsuleMessages: prev.capsuleMessages ?? [] };
}

/**
 * Who a turn's context capsule is read on behalf of: a P2P friend's message → that friend; a local message → the
 * local owner. A remote message without an identifiable sender resolves to "" (capsule reads are then denied).
 */
export function resolveCapsuleRequester(snap: AppBootstrapSnapshot, msg: Message | null | undefined): string {
  if (!msg) return "";
  if (msg.senderFriendId) return msg.senderFriendId;
  if (msg.isRemoteFriend) return msg.senderUserId && msg.senderUserId !== snap.me.id ? msg.senderUserId : "";
  return msg.senderUserId || snap.me.id;
}

export interface StartThreadAiRunParams {
  threadId: string;
  bot: Bot;
  userMsg: Message;
  promptText?: string;
  isGroup: boolean;
  contextCapsule?: FileContextCapsule | null;
  timeoutMs?: number;
  allowConcurrentInThread?: boolean;
  taskLineId?: string | null;
  taskStepId?: string | null;
  /** Type-2 in-task wakeup / stage advance: reuse this existing card/placeholder message ID in place (zero extra bubbles) */
  reuseCardMessageId?: string | null;
  /** In-place resume: reuse this exact existing stopped message ID (reset stopped state and stream directly into it) */
  reuseMessageId?: string | null;
  /** Preserve foreground vs background execution mode on resume ("foreground" never wraps into a task_card) */
  resumeMode?: "foreground" | "background";
  trackTaskLine?: boolean;
  /** Immediately create & persist a running liveTaskCard on the placeholder bubble so switching threads never loses the hot bubble */
  immediateLiveTaskCard?: boolean;
  omitReplyTo?: boolean;
  /** Allow silent suppression when a background proactive/heartbeat wakeup returns `[SILENT]`, empty text, or a bare ack */
  allowSilentSuppression?: boolean;
  workflowSnapshot?: TurnWorkflowSnapshot;
  /** Explicit physical CLI read-only override for this turn (used by 「获准再动手」 greenlight state machine) */
  readOnly?: boolean;
  /** Optional 3-mode per-turn permission override ("discuss" | "approval" | "full_auto") */
  permissionMode?: TurnPermissionMode;
  /** Optional explicit CLI auto-approve override for this turn */
  autoApprove?: boolean;
  /** Dual-session role: "worker" (default single-threaded execution) vs "front" (concurrent fast front-desk reply) */
  sessionRole?: "worker" | "front";
  /** Optional structured delivery semantics for the created placeholder/reply message */
  deliveryKind?: Message["deliveryKind"];
  /** For "front" sessions: indicates whether the user's message was queued as a steering note for the active Worker */
  steeringQueuedForWorker?: boolean;
  needsStartApproval?: boolean;
  triggeredByUserId?: string;
  isWorkflowDeliveryTurn?: boolean;
  blindResult?: LiveTaskBlindResult;
  customWorkerRunner?: WorkerCustomRunner;
  customRunner?: (ctx: {
    signal: AbortSignal;
    onDelta: (delta: string) => void;
    userPrompt: string;
    systemContext: string;
    dynamicContext?: string;
    readOnly?: boolean;
    autoApprove?: boolean;
    permissionMode?: TurnPermissionMode;
    sessionRole?: "worker" | "front";
    onSpawnPid?: (pid: number | null) => void;
  }) => Promise<string>;
  onTurnComplete?: (info: TurnCompleteInfo) => void;
}

function deriveCleanTaskTitle(rawText: string, fallback: string): string {
  const userMarkerMatch = rawText.match(/\[(?:用户消息|用户请求|User Request)\]\s*\n([\s\S]*)$/);
  const base = userMarkerMatch?.[1] ?? rawText;
  const cleaned = base
    .replace(/^\[[^\]]+\][^\n]*\n*/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:@[^\s@]+\s+)+/, "")
    .trim()
    .slice(0, 48);
  return cleaned || fallback;
}


const READ_TOOL_NAMES = new Set([
  "read_file",
  "read",
  "view_file",
  "grep",
  "grep_search",
  "ripgrep",
  "find_by_name",
  "find_files",
  "glob",
  "list_dir",
  "ls",
  "miniapp_read_page",
  "doc_read",
  "doc_list",
]);

const SEARCH_TOOL_NAMES = new Set([
  "search_web",
  "web_search",
  "search_emails",
  "search_files",
  "search_docs",
  "search",
  "query",
  "fetch",
  "web_fetch",
  "read_url_content",
]);

const OPERATING_TOOL_NAMES = new Set([
  "edit_file",
  "edit",
  "write_file",
  "write",
  "write_to_file",
  "multi_replace",
  "multi_replace_file_content",
  "replace_file_content",
  "apply_patch",
  "notebook_edit",
  "miniapp_action",
  "doc_create",
  "doc_update",
  "browser_action",
  "browser_navigate",
  "browser_screenshot",
  "os_control",
  "macos_ui_action",
  "macos_jxa_run",
  "macos_ui_tree",
]);

const DELEGATE_TOOL_NAMES = new Set([
  "invoke_subagent",
  "run_workflow_net",
  "run_ephemeral_workflow",
  "update_steps",
  "spawn_workers",
  "task",
  "dispatch",
  "delegate",
  "coordinate_bots",
  "dispatch_parallel_tasks",
]);

const TEST_CMD_RE = /\b(test|vitest|jest|tsc|typecheck|build|pytest|lint|eslint|cargo\s+test|go\s+test|check)\b/i;

function extractConciseToolTarget(summary: string | null | undefined, toolName: string): string | null {
  if (!summary) return null;
  const trimmed = summary.trim();
  if (!trimmed) return null;
  if (
    trimmed === toolName ||
    /^正在(?:调用工具|执行命令|读取文件|修改文件|搜索网页|思考|处理)[…\.。]?$/.test(trimmed)
  ) {
    return null;
  }
  const strippedPrefix = trimmed.replace(/^正在(?:调用工具|执行命令|读取文件|修改文件|搜索网页)[:：]\s*/, "").trim();
  if (!strippedPrefix || strippedPrefix.toLowerCase() === toolName.toLowerCase()) return null;
  // If it looks like a file path, extract basename
  if (/[/\\]/.test(strippedPrefix) && !/^https?:\/\//i.test(strippedPrefix) && !/\s/.test(strippedPrefix)) {
    const base = strippedPrefix.replace(/\/+$/, "").split(/[/\\]/).filter(Boolean).pop();
    if (base) return base.slice(0, 36);
  }
  return strippedPrefix.replace(/\s+/g, " ").slice(0, 36);
}

function extractConciseCommandTarget(summary: string | null | undefined): string | null {
  if (!summary) return null;
  const clean = summary.replace(/^正在执行命令[:：]\s*/, "").trim().replace(/\s+/g, " ");
  if (!clean || /^正在执行命令/.test(clean)) return null;
  const specificTestMatch = clean.match(/\b(vitest|jest|pytest|typecheck|tsc|eslint|cargo\s+test|go\s+test)\b/i);
  if (specificTestMatch?.[1]) {
    return specificTestMatch[1];
  }
  const genericTestMatch = clean.match(/\b(lint|build|test)\b/i);
  if (genericTestMatch?.[1]) {
    return genericTestMatch[1];
  }
  // Drop leading cd ... && prefix if present
  const afterCd = clean.replace(/^cd\s+[^&;]+&&\s*/i, "").trim();
  return (afterCd || clean).slice(0, 28);
}

export function classifyToolTurnPhase(
  toolName: string,
  summary?: string | null,
): { turnPhase: BotTurnPhase; currentActivity: string | null } {
  const normalized = toolName
    .trim()
    .toLowerCase()
    .replace(/^mcp__[^_]+__/, "")
    .replace(/^3pace__/, "");
  const target = extractConciseToolTarget(summary, normalized);
  if (!normalized) {
    return { turnPhase: "thinking", currentActivity: null };
  }
  if (
    DELEGATE_TOOL_NAMES.has(normalized) ||
    normalized.startsWith("dispatch") ||
    normalized.startsWith("delegate") ||
    normalized.startsWith("handoff_")
  ) {
    return { turnPhase: "delegating", currentActivity: target ? `派单 ${target}` : null };
  }
  if (
    normalized === "run_command" ||
    normalized === "bash" ||
    normalized === "shell" ||
    normalized === "exec" ||
    normalized === "terminal"
  ) {
    const cmdTarget = extractConciseCommandTarget(summary);
    if (summary && TEST_CMD_RE.test(summary)) {
      return { turnPhase: "testing", currentActivity: cmdTarget ? `运行 ${cmdTarget}` : null };
    }
    const isReadOnlyInspectionCmd =
      Boolean(summary) &&
      /\b(grep|rg|ripgrep|ls|find|cat|head|tail|wc|pwd|stat|file|tree|which|git\s+(status|log|diff|show|branch|rev-parse))\b/i.test(
        summary!,
      ) &&
      !/[>]|(\b(rm|mv|cp|mkdir|touch|sed\s+-i|tee|chmod|chown|git\s+(add|commit|push|reset|checkout|merge|rebase))\b)/i.test(
        summary!,
      );
    if (isReadOnlyInspectionCmd) {
      return { turnPhase: "reading", currentActivity: cmdTarget ? `查看 ${cmdTarget}` : null };
    }
    return { turnPhase: "operating", currentActivity: cmdTarget ? `运行 ${cmdTarget}` : null };
  }
  if (
    SEARCH_TOOL_NAMES.has(normalized) ||
    normalized.startsWith("mail_") ||
    normalized.startsWith("search_") ||
    normalized.startsWith("query_")
  ) {
    return { turnPhase: "searching", currentActivity: target ? `查询 ${target}` : null };
  }
  if (
    READ_TOOL_NAMES.has(normalized) ||
    normalized.startsWith("read_") ||
    normalized.startsWith("list_") ||
    normalized.startsWith("view_")
  ) {
    if (!target) {
      return { turnPhase: "reading", currentActivity: null };
    }
    if (normalized === "miniapp_read_page") {
      return { turnPhase: "reading", currentActivity: `查看 ${target}` };
    }
    if (normalized === "grep" || normalized === "grep_search" || normalized === "ripgrep") {
      return { turnPhase: "reading", currentActivity: `搜索 ${target}` };
    }
    return { turnPhase: "reading", currentActivity: `读取 ${target}` };
  }
  if (
    OPERATING_TOOL_NAMES.has(normalized) ||
    normalized.startsWith("browser_") ||
    normalized.startsWith("os_control") ||
    normalized.startsWith("macos_") ||
    normalized.startsWith("write_") ||
    normalized.startsWith("edit_")
  ) {
    if (!target) {
      return { turnPhase: "operating", currentActivity: null };
    }
    if (normalized.startsWith("browser_") || normalized === "miniapp_action") {
      return { turnPhase: "operating", currentActivity: `操作 ${target}` };
    }
    return { turnPhase: "operating", currentActivity: `编辑 ${target}` };
  }
  return { turnPhase: "thinking", currentActivity: target };
}

const STREAM_P2P_PUSH_INTERVAL_MS = 1_500;


/** Who sent the turn's capsules: the stored (server-stamped) user message, never a client-claimed field. */
function capsuleSenderForRun(store: ThreePaceStore, params: StartThreadAiRunParams): string {
  const snap = store.getSnapshotReadOnly();
  const msg = params.userMsg;
  if (msg?.role === "user") return msg.senderFriendId || msg.senderUserId || snap.me.id;
  return params.triggeredByUserId || snap.me.id;
}

export function authorizeCapsulesForRun(
  store: ThreePaceStore,
  params: Pick<StartThreadAiRunParams, "bot" | "userMsg" | "contextCapsule" | "triggeredByUserId">,
): { block: string; legacy: FileContextCapsule | null } {
  const capsules = params.userMsg?.contextCapsules ?? [];
  if (!capsules.length && !params.contextCapsule) return { block: "", legacy: null };
  const who = { senderUserId: capsuleSenderForRun(store, params as StartThreadAiRunParams), botId: params.bot.id };
  const block = capsules.length ? renderResolvedCapsules(resolveExecutionCapsules(store, who, capsules)) : "";
  return { block, legacy: gateLegacyCapsule(store, who, params.contextCapsule) };
}

export function startThreadAiRun(
  store: ThreePaceStore,
  params: StartThreadAiRunParams,
): Message {
  const sessionRole: "worker" | "front" = params.sessionRole ?? "worker";
  const isFrontSession = sessionRole === "front";
  // Track 9 · capsules are authorized per EXECUTING bot (sender identity from the stored message, this bot's read
  // policy, doc ACL); a target this bot may not read never reaches its prompt, dynamic context or reply record.
  const capsuleScope = authorizeCapsulesForRun(store, params);
  params = { ...params, contextCapsule: capsuleScope.legacy };
  const basePromptIn = params.promptText ?? params.userMsg.text;
  const isSystemAutomatedTurn = params.userMsg?.role === "system" || Boolean(params.isWorkflowDeliveryTurn);
  const dmBurstKey = `${params.threadId}::${params.bot.id}`;
  const isRegularDmUserTurn =
    !params.isGroup && !isFrontSession && !isSystemAutomatedTurn && !params.reuseMessageId && !params.reuseCardMessageId;

  // Short-interval DM burst duplicate-reply guard:
  // If a just-completed DM turn already saw and answered this user message in its context window,
  // never fire a duplicate second reply.
  if (isRegularDmUserTurn && params.userMsg?.id) {
    const recentCompleted = lastCompletedDmTurnByKey.get(dmBurstKey);
    const nowCheck = Date.now();
    if (
      recentCompleted &&
      nowCheck - recentCompleted.completedAt <= DM_BURST_DEDUPE_WINDOW_MS &&
      (recentCompleted.seenUserMsgIds.has(params.userMsg.id) ||
        (typeof params.userMsg.createdAt === "number" &&
          params.userMsg.createdAt <= recentCompleted.latestSeenUserCreatedAt))
    ) {
      const existingBotMsg = (store.getSnapshot().messagesByThread[params.threadId] ?? []).find(
        (m) => m.id === recentCompleted.botMessageId,
      );
      const dedupedMsg: Message = existingBotMsg ?? {
        id: recentCompleted.botMessageId,
        threadId: params.threadId,
        role: "bot",
        senderBotId: params.bot.id,
        senderName: params.bot.name,
        kind: "text",
        text: "",
        createdAt: recentCompleted.completedAt,
      };
      appendBotDebugLog(
        params.bot.id,
        `[dm-burst-guard] skipped duplicate second reply for userMsg=${params.userMsg.id} (already answered by ${recentCompleted.botMessageId})`,
      );
      params.onTurnComplete?.({
        threadId: params.threadId,
        bot: params.bot,
        finalText: dedupedMsg.text || "",
        botMessageId: dedupedMsg.id,
        aborted: false,
        taskLineId: null,
      });
      return dedupedMsg;
    }
  }

  // Also coalesce rapid 2-message DM bursts when an active DM turn started moments ago (even if allowConcurrentInThread=true)
  const hasRecentActiveDmBurstRun =
    isRegularDmUserTurn &&
    Array.from(activeRuns.values()).some(
      (r) =>
        r.threadId === params.threadId &&
        r.botId === params.bot.id &&
        r.sessionRole !== "front" &&
        !r.aborted &&
        r.toolCalls.length === 0 &&
        Date.now() - r.startedAt <= DM_BURST_STEER_WINDOW_MS,
    );

  const allowSilentSuppression =
    params.allowSilentSuppression ??
    (params.userMsg?.id === "" &&
      (params.userMsg?.role === "system" ||
        Boolean(params.omitReplyTo) ||
        params.trackTaskLine === false));
  const steer =
    isFrontSession || (params.allowConcurrentInThread && !hasRecentActiveDmBurstRun) || isSystemAutomatedTurn
      ? { steered: false, mergedPrompt: basePromptIn, previousPartial: "", previousCapsuleMessages: [] as Message[] }
      : steerThreadAiRun(store, params.threadId, basePromptIn, {
          botId: params.bot.id,
          mergeOnlyForBotId: params.bot.id,
          silentSupersedeIfEmpty: hasRecentActiveDmBurstRun,
        });
  // capsule references of the merged turns, re-resolved NOW for THIS bot under CURRENT permissions
  const capsuleMessages = [...steer.previousCapsuleMessages, ...(params.userMsg?.contextCapsules?.length ? [params.userMsg] : [])];
  const capsuleBlocks = [
    ...steer.previousCapsuleMessages.map((m) => authorizeCapsulesForRun(store, { bot: params.bot, userMsg: m, contextCapsule: null }).block),
    capsuleScope.block,
  ].filter((b, i, all) => b && all.indexOf(b) === i);
  const basePrompt = steer.mergedPrompt;
  const effectivePrompt = capsuleBlocks.length ? `${basePrompt}\n\n${capsuleBlocks.join("\n\n")}` : basePrompt;
  const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const baseConcurrentKey = `${params.threadId}::${params.bot.id}`;
  const runKey = isFrontSession
    ? `${params.threadId}::${params.bot.id}::front::${uniqueSuffix}`
    : params.allowConcurrentInThread
      ? activeRuns.has(baseConcurrentKey)
        ? `${baseConcurrentKey}::${uniqueSuffix}`
        : baseConcurrentKey
      : params.threadId;

  const cleanUserTitle = deriveCleanTaskTitle(params.userMsg.text, `${params.bot.name} 处理请求`);
  const rawUserRequest = extractRawUserRequest(params.userMsg.text, effectivePrompt);

  const startedAt = Date.now();
  const effectiveDeliveryKind = params.deliveryKind ?? (isFrontSession ? "ack" : undefined);
  // Plain DM chat turns must NEVER set needsStartApproval: true when not awaiting approval / discussion
  const isPlainDmChatTurn =
    !params.isGroup && !params.readOnly && params.permissionMode !== "discuss";
  const effectiveNeedsStartApproval =
    Boolean(params.needsStartApproval) && !isPlainDmChatTurn && params.permissionMode !== "full_auto";
  const placeholder: Message = {
    id: makeId("msg"), threadId: params.threadId, role: "bot", senderBotId: params.bot.id,
    senderName: params.bot.name, kind: "text", text: "",
    replyToId: params.omitReplyTo || !params.userMsg.id ? null : params.userMsg.id,
    contextCapsule: params.contextCapsule ?? null,
    ...(effectiveDeliveryKind ? { deliveryKind: effectiveDeliveryKind } : {}),
    ...(effectiveNeedsStartApproval ? { needsStartApproval: true } : {}),
    ...(params.triggeredByUserId ? { triggeredByUserId: params.triggeredByUserId } : {}),
    createdAt: startedAt,
  };

  const startState = store.mutate("ai_run_started", (snap, helpers) => {
    const isRealMembersOnlyAssistantStart = Boolean(
      snap.me.assistantBotId &&
        params.bot.id === snap.me.assistantBotId &&
        params.bot.dispatchScope === "real_members_only",
    );
    let rawWfSnap =
      params.workflowSnapshot ??
      resolveTurnWorkflowSnapshot(
        snap,
        params.threadId,
        params.permissionMode ? { permissionMode: params.permissionMode } : undefined,
      );
    if (isRealMembersOnlyAssistantStart) {
      rawWfSnap = {
        ...rawWfSnap,
        mode: "solo",
        specSplit: "off",
        approvalMode: "off",
        workflowTopMode: "none",
      };
    } else if (params.permissionMode === "discuss") {
      rawWfSnap = {
        ...rawWfSnap,
        workflowTopMode: "discuss",
        approvalMode: "auto",
      };
    } else if (isApprovalTierPermissionMode(params.permissionMode)) {
      rawWfSnap = {
        ...rawWfSnap,
        workflowTopMode: rawWfSnap.workflowTopMode === "discuss" ? "execute" : rawWfSnap.workflowTopMode,
        approvalMode: "on",
      };
    } else if (params.permissionMode === "full_auto") {
      rawWfSnap = {
        ...rawWfSnap,
        workflowTopMode: rawWfSnap.workflowTopMode === "discuss" ? "none" : rawWfSnap.workflowTopMode,
        approvalMode: "off",
      };
    }
    const isDeliveryTurn = Boolean(params.isWorkflowDeliveryTurn);
    const isPlainReadOnlyTurn =
      isFrontSession ||
      isRealMembersOnlyAssistantStart ||
      (!isDeliveryTurn &&
        params.permissionMode !== "review_each" &&
        isReadOnlyQueryPrompt(rawUserRequest) &&
        (rawWfSnap.mode === "solo" || rawWfSnap.mode === "auto"));
    const wfSnap: TurnWorkflowSnapshot =
      isPlainReadOnlyTurn && rawWfSnap.approvalMode === "on"
        ? { ...rawWfSnap, approvalMode: "off" }
        : rawWfSnap;
    const wfMode = wfSnap.mode;
    const isApprovalOn = wfSnap.approvalMode === "on";
    const wfTurn =
      !isFrontSession &&
      !isDeliveryTurn &&
      !isRealMembersOnlyAssistantStart &&
      isWorkflowOrchestratedTurn(wfSnap);
    const blindOrch = wfTurn && wfMode === "blind";
    const planOrch =
      wfTurn &&
      (wfMode === "parallel" ||
        wfMode === "self_claim" ||
        ((wfMode === "solo" || wfMode === "auto") && isApprovalOn));
    const resolvedPlanMode: WorkflowExecutionMode =
      wfMode === "parallel" || wfMode === "self_claim" || wfMode === "blind" || wfMode === "solo"
        ? wfMode
        : "solo";

    let taskLineId: string | null = null;
    let taskStepId: string | null = null;
    let suppressPlaceholder = false;
    let reusedExistingAnchor = false;
    let cardMessage: Message | null = null;

    const requestedReuseMsgId =
      typeof params.reuseMessageId === "string" && params.reuseMessageId.trim()
        ? params.reuseMessageId.trim()
        : typeof params.reuseCardMessageId === "string" && params.reuseCardMessageId.trim()
          ? params.reuseCardMessageId.trim()
          : null;
    const isExplicitInPlaceResume = Boolean(
      typeof params.reuseMessageId === "string" && params.reuseMessageId.trim(),
    );
    let inheritedTaskLineId: string | null = params.taskLineId ?? null;
    let forceForegroundResume = params.resumeMode === "foreground";
    if (requestedReuseMsgId) {
      const reuseTarget = (snap.messagesByThread[params.threadId] ?? []).find(
        (m) => m.id === requestedReuseMsgId,
      );
      if (reuseTarget) {
        const wasPlainForegroundBubble = reuseTarget.kind === "text" && !reuseTarget.liveTaskCard;
        if (isExplicitInPlaceResume && wasPlainForegroundBubble && params.resumeMode !== "background") {
          forceForegroundResume = true;
        }
        placeholder.id = reuseTarget.id;
        reusedExistingAnchor = true;
        (reuseTarget as Message & { streaming?: boolean }).streaming = true;
        if (isExplicitInPlaceResume) {
          reuseTarget.text = "";
          if (!effectiveNeedsStartApproval) {
            delete reuseTarget.needsStartApproval;
          }
        }
        if (reuseTarget.liveTaskCard && !forceForegroundResume) {
          reuseTarget.liveTaskCard.phase = "running";
          reuseTarget.liveTaskCard.updatedAt = startedAt;
          if (!inheritedTaskLineId && reuseTarget.liveTaskCard.taskLineId) {
            inheritedTaskLineId = reuseTarget.liveTaskCard.taskLineId;
          }
        }
        cardMessage = reuseTarget;
        if (isExplicitInPlaceResume) {
          helpers.emitMessage(reuseTarget);
        }
      }
    }

    const effectiveWfTurn = forceForegroundResume ? false : wfTurn;

    const bot = snap.bots.find((b) => b.id === params.bot.id);
    if (bot && !isFrontSession) {
      bot.busy = true;
      bot.turnPhase = "accepted";
      bot.activeThreadId = params.threadId;
      bot.currentActivity = steer.steered
        ? `正在调整方向：${cleanUserTitle.slice(0, 24)}`
        : blindOrch && effectiveWfTurn
          ? `正在筹备盲评候选：${cleanUserTitle.slice(0, 24)}`
          : planOrch && effectiveWfTurn
            ? `正在规划拆解任务：${cleanUserTitle.slice(0, 24)}`
            : null;
    }
    if (!isFrontSession && !isRealMembersOnlyAssistantStart && !forceForegroundResume && params.trackTaskLine !== false) {
      snap.taskLines ??= [];
      const existingTl = inheritedTaskLineId
        ? snap.taskLines.find((t) => t.id === inheritedTaskLineId)
        : requestedReuseMsgId
          ? snap.taskLines.find((t) => t.cardMessageId === requestedReuseMsgId)
          : undefined;
      if (existingTl) {
        existingTl.status = "running";
        existingTl.completedAt = null;
        existingTl.updatedAt = startedAt;
        const matchedStep =
          (params.taskStepId ? existingTl.steps.find((s) => s.id === params.taskStepId) : undefined) ??
          existingTl.steps.find((s) => s.assigneeName === params.bot.name && s.status !== "done") ??
          existingTl.steps.find((s) => s.status === "pending");
        if (matchedStep) {
          matchedStep.status = "running";
          taskStepId = matchedStep.id;
        } else {
          taskStepId = params.taskStepId ?? null;
        }
        const total = existingTl.steps.length;
        const done = existingTl.steps.filter((s) => s.status === "done").length;
        existingTl.progressPct = total > 0 ? Math.round((done / total) * 100) : 0;
        taskLineId = existingTl.id;
      } else {
        const taskTitle = cleanUserTitle;
        const newTlId = params.taskLineId || makeId("tl");
        const newStepId = params.taskStepId || makeId("st");
        const liveTaskLine: TaskLineItem = {
          id: newTlId,
          threadId: params.threadId,
          title: taskTitle,
          status: "running",
          leadBotId: params.bot.id,
          steps: [
            {
              id: newStepId,
              title: `${params.bot.name} · ${taskTitle.slice(0, 36)}`,
              status: "running",
              assigneeName: params.bot.name,
            },
          ],
          subagents: [],
          progressPct: 0,
          createdAt: startedAt,
          completedAt: null,
          source: "live",
          updatedAt: startedAt,
        };
        snap.taskLines.unshift(liveTaskLine);
        if (snap.taskLines.length > MAX_TASK_LINES) {
          let overflow = snap.taskLines.length - MAX_TASK_LINES;
          for (let i = snap.taskLines.length - 1; i >= 0 && overflow > 0; i -= 1) {
            if (snap.taskLines[i]?.status !== "running") {
              snap.taskLines.splice(i, 1);
              overflow -= 1;
            }
          }
        }
        taskLineId = newTlId;
        taskStepId = newStepId;
      }

      const targetTl = taskLineId
        ? snap.taskLines.find((t) => t.id === taskLineId)
        : undefined;

      // Instant Live Task Card: upsert single kind:"task_card" message right when bot accepts the turn
      if (targetTl && effectiveWfTurn) {
        const cardMode: WorkflowExecutionMode = resolvedPlanMode;
        const initialPhase: LiveTaskCardPayload["phase"] =
          cardMode === "parallel" || cardMode === "self_claim" || cardMode === "blind" || isApprovalOn
            ? "dispatching"
            : "running";
        if (!targetTl.liveTaskCard) {
          targetTl.liveTaskCard = {
            taskLineId: targetTl.id,
            mode: cardMode,
            specEnabled: wfSnap.specSplit === "on" || cardMode === "self_claim",
            approvalRequired: isApprovalOn,
            phase: initialPhase,
            leadBotId: params.bot.id,
            title: targetTl.title,
            startedAt: targetTl.createdAt ?? startedAt,
            updatedAt: startedAt,
            toolCallCount: 0,
            steps: targetTl.steps.map((s) => ({
              id: s.id,
              title: s.title,
              status: s.status,
              startedAt,
              toolCalls: [],
            })),
          };
        }
        const threadMsgs = (snap.messagesByThread[params.threadId] ??= []);
        const existingCardMsg =
          (requestedReuseMsgId ? threadMsgs.find((m) => m.id === requestedReuseMsgId) : undefined) ??
          (targetTl.cardMessageId ? threadMsgs.find((m) => m.id === targetTl.cardMessageId) : undefined) ??
          threadMsgs.find((m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === targetTl.id);
        if (existingCardMsg) {
          existingCardMsg.kind = "task_card";
          if (!existingCardMsg.text?.trim()) {
            existingCardMsg.text = targetTl.liveTaskCard.title;
          }
          existingCardMsg.liveTaskCard = structuredClone(targetTl.liveTaskCard);
          targetTl.cardMessageId = existingCardMsg.id;
          placeholder.id = existingCardMsg.id;
          reusedExistingAnchor = true;
          cardMessage = existingCardMsg;
          helpers.emitMessage(existingCardMsg);
        } else {
          const cardMsg: Message = {
            id: placeholder.id,
            threadId: params.threadId,
            role: "bot",
            senderBotId: params.bot.id,
            senderName: params.bot.name,
            kind: "task_card",
            text: targetTl.liveTaskCard.title,
            liveTaskCard: structuredClone(targetTl.liveTaskCard),
            createdAt: startedAt,
          };
          threadMsgs.push(cardMsg);
          helpers.emitMessage(cardMsg);
          targetTl.cardMessageId = cardMsg.id;
          cardMessage = cardMsg;
        }
      }

      // Suppress bottom placeholder bubble whenever a Live Task Card is active (planning, dispatching, running, or summarizing!)
      suppressPlaceholder =
        effectiveWfTurn || Boolean(isDeliveryTurn && targetTl?.liveTaskCard);
      if (!suppressPlaceholder && targetTl) {
        if (params.immediateLiveTaskCard) {
          if (!targetTl.liveTaskCard) {
            targetTl.liveTaskCard = {
              taskLineId: targetTl.id,
              mode: "solo",
              specEnabled: false,
              approvalRequired: false,
              phase: "running",
              leadBotId: params.bot.id,
              title: targetTl.title,
              startedAt: targetTl.createdAt ?? startedAt,
              updatedAt: startedAt,
              toolCallCount: 0,
              steps: targetTl.steps.map((s) => ({
                id: s.id,
                title: s.title,
                status: s.status,
                startedAt,
                toolCalls: [],
              })),
            };
          }
          placeholder.liveTaskCard = structuredClone(targetTl.liveTaskCard);
          (placeholder as Message & { streaming?: boolean }).streaming = true;
        }
        if (!targetTl.cardMessageId) {
          targetTl.cardMessageId = placeholder.id;
        }
      }
    }

    if (!suppressPlaceholder && !reusedExistingAnchor) {
      (snap.messagesByThread[params.threadId] ??= []).push(placeholder);
      helpers.emitMessage(placeholder);
    } else if (reusedExistingAnchor && cardMessage) {
      helpers.emitMessage(cardMessage);
    }

    return {
      resolvedTaskLineId: taskLineId,
      resolvedTaskStepId: taskStepId,
      effectiveWorkflowSnapshot: wfSnap,
      needsBlindOrchestration: blindOrch,
      needsPlanOrchestration: planOrch,
      planMode: resolvedPlanMode,
      suppressVisiblePlaceholder: suppressPlaceholder,
      createdCardMessage: cardMessage as Message | null,
    };
  });

  const {
    resolvedTaskLineId,
    resolvedTaskStepId,
    effectiveWorkflowSnapshot,
    needsBlindOrchestration,
    needsPlanOrchestration,
    planMode,
    suppressVisiblePlaceholder,
  } = startState;
  let createdCardMessage: Message | null = startState.createdCardMessage;

  const kernelBridge = !isFrontSession ? getActiveKernelBridge(store) : null;
  const kernelTurnId = !isFrontSession && params.bot.id && params.threadId ? makeId("turn") : undefined;
  let kernelEpoch: BridgeTurnEndOptions["epoch"] = undefined;
  let kernelTurnEnded = false;
  if (kernelBridge && kernelTurnId) {
    kernelBridge.claimRoomLock(params.bot.id, params.threadId, kernelTurnId);
    const startedEpoch = kernelBridge.markTurnStarted({
      turnId: kernelTurnId,
      threadId: params.threadId,
      botId: params.bot.id,
      kind: needsPlanOrchestration ? "plan" : "chat",
      initiatorId:
        params.triggeredByUserId || params.userMsg?.senderFriendId || params.userMsg?.senderUserId || "me",
      triggerMessageId: params.userMsg?.id || null,
    });
    if (startedEpoch !== null) {
      kernelEpoch = startedEpoch;
    }
  }

  const effectiveDomain =
    effectiveWorkflowSnapshot.domain ?? detectPromptScoreboardDomain(rawUserRequest);
  const effectiveEffort: Bot["effortLevel"] | undefined =
    effectiveWorkflowSnapshot.effortLevel && effectiveWorkflowSnapshot.effortLevel !== "auto"
      ? effectiveWorkflowSnapshot.effortLevel
      : undefined;
  const resolvedCustomWorkerRunner: WorkerCustomRunner | undefined =
    params.customWorkerRunner ??
    (params.customRunner
      ? async (wCtx) =>
          params.customRunner!({
            signal: wCtx.signal,
            onDelta: () => {},
            userPrompt: `[Worker ${wCtx.role} · ${wCtx.model}]\n${wCtx.task}`,
            systemContext: `Ephemeral worker ${wCtx.role} (${wCtx.engine}/${wCtx.model})`,
          })
      : undefined);

  // Server-Enforced Blind Mode Orchestrator: immediately resolve 2-3 distinct contenders & gate or dispatch!
  const connectedEnginesForBlind =
    params.customRunner || resolvedCustomWorkerRunner
      ? null
      : getEngineStatuses(store.dataDir, store).filter((e) => e.available);
  if (needsBlindOrchestration && (connectedEnginesForBlind === null || connectedEnginesForBlind.length > 0)) {
    const tierId = normalizeRhythmModelTierToId(effectiveWorkflowSnapshot.modelTier) ?? "sub_flagship";
    const resolvedContenders = resolveTopModelsForTier(store, effectiveDomain, tierId, 3);
    const altConnectedEngine = connectedEnginesForBlind?.find(
      (e) => e.engine !== (resolvedContenders[0]?.engine ?? params.bot.engine),
    );
    const contenderSpecs =
      resolvedContenders.length >= 2
        ? resolvedContenders.map((slot, idx) => ({
            role: `候选 ${String.fromCharCode(65 + idx)}`,
            engine: slot.engine,
            model: slot.model,
            ...(effectiveEffort ? { effortLevel: effectiveEffort } : {}),
            task: rawUserRequest,
          }))
        : connectedEnginesForBlind !== null
          ? [
              {
                role: "候选 A",
                engine: resolvedContenders[0]?.engine ?? connectedEnginesForBlind[0]!.engine,
                model: resolvedContenders[0]?.model ?? connectedEnginesForBlind[0]!.defaultModel,
                ...(effectiveEffort ? { effortLevel: effectiveEffort } : {}),
                task: rawUserRequest,
              },
              ...(altConnectedEngine
                ? [
                    {
                      role: "候选 B",
                      engine: altConnectedEngine.engine,
                      model: altConnectedEngine.defaultModel,
                      ...(effectiveEffort ? { effortLevel: effectiveEffort } : {}),
                      task: rawUserRequest,
                    },
                  ]
                : []),
            ]
          : [
              {
                role: "候选 A",
                engine: resolvedContenders[0]?.engine ?? params.bot.engine,
                model: resolvedContenders[0]?.model ?? params.bot.model,
                ...(effectiveEffort ? { effortLevel: effectiveEffort } : {}),
                task: rawUserRequest,
              },
              {
                role: "候选 B",
                engine: params.bot.engine === "claude" ? ("codex" as AiEngineId) : ("claude" as AiEngineId),
                model: params.bot.engine === "claude" ? "gpt-6.2-sol" : "claude-opus-5-5",
                ...(effectiveEffort ? { effortLevel: effectiveEffort } : {}),
                task: rawUserRequest,
              },
            ];

    const isApprovalOn = effectiveWorkflowSnapshot.approvalMode === "on";
    const shouldTriggerAsync =
      Boolean(resolvedCustomWorkerRunner || params.customRunner) ||
      (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST);

    let blindSpawnErr: unknown = null;
    try {
      spawnWorkers(store, {
        parentThreadId: params.threadId,
        fromBotId: params.bot.id,
        mode: "blind",
        title: `模型竞争 · ${cleanUserTitle.slice(0, 36)}`,
        specEnabled: false,
        approvalRequired: isApprovalOn,
        approved: !isApprovalOn,
        taskLineId: resolvedTaskLineId ?? undefined,
        workers: contenderSpecs,
        modelTier: effectiveWorkflowSnapshot.modelTier,
        domain: effectiveDomain,
        triggerAsync: shouldTriggerAsync,
        customWorkerRunner: resolvedCustomWorkerRunner,
        leadCustomRunner: params.customRunner,
      });
    } catch (err) {
      blindSpawnErr = err;
      throw err;
    } finally {
      if (kernelBridge && kernelTurnId && !kernelTurnEnded) {
        kernelTurnEnded = true;
        kernelBridge.markTurnEnded(kernelTurnId, {
          state: blindSpawnErr ? "failed" : isApprovalOn ? "waiting_approval" : "completed",
          ...(blindSpawnErr ? { error: blindSpawnErr } : {}),
          replyMessageId: createdCardMessage?.id ?? placeholder.id,
          ...(kernelEpoch !== undefined ? { epoch: kernelEpoch } : {}),
        });
        kernelBridge.releaseRoomLock(params.bot.id, kernelTurnId);
      }
    }

    if (params.onTurnComplete) {
      const cb = params.onTurnComplete;
      queueMicrotask(() => {
        try {
          cb({
            threadId: params.threadId,
            bot: params.bot,
            finalText: "",
            botMessageId: createdCardMessage?.id ?? placeholder.id,
            aborted: false,
            taskLineId: resolvedTaskLineId ?? null,
          });
        } catch {
          // isolate caller hook
        }
      });
    }

    return createdCardMessage ?? placeholder;
  }

  const runPromptForModel = needsPlanOrchestration
    ? buildSilentPlanningPrompt(
        planMode,
        effectiveWorkflowSnapshot.specSplit === "on" || planMode === "self_claim",
        effectivePrompt,
      )
    : effectivePrompt;

  const run: ActiveRun = {
    controller: new AbortController(),
    botId: params.bot.id,
    bot: params.bot,
    threadId: params.threadId,
    startedAt,
    sessionRole,
    messageId: placeholder.id,
    userPrompt: runPromptForModel,
    basePrompt,
    capsuleMessages,
    streamedText: "",
    toolCalls: [],
    docRefs: [],
    taskLineId: resolvedTaskLineId,
    taskStepId: resolvedTaskStepId,
    workflowSnapshot: effectiveWorkflowSnapshot,
    onTurnComplete: params.onTurnComplete,
    requesterUserId: params.userMsg?.senderFriendId || params.userMsg?.senderUserId || null,
    kernelTurnId,
    kernelEpoch,
    kernelEnded: kernelTurnEnded,
    kernelStore: store,
  };
  const isRunInactive = (): boolean => {
    if (run.aborted || run.controller.signal.aborted || activeRuns.get(runKey) !== run || run.kernelEnded) {
      return true;
    }
    if (run.kernelTurnId && run.kernelEpoch !== undefined) {
      const activeBridge = getActiveKernelBridge(store);
      if (activeBridge && !activeBridge.kernel.liveTurns.accept(run.kernelTurnId, run.kernelEpoch)) {
        return true;
      }
    }
    return false;
  };
  let setupClearWatchdogs: (() => void) | null = null;
  let setupClearP2pKeepalive: (() => void) | null = null;
  let setupClearPendingStatus: (() => void) | null = null;
  let setupClearThinkingHeartbeat: (() => void) | null = null;
  let setupOffStoreClose: (() => void) | null = null;
  try {
  activeRuns.set(runKey, run);
  if (!isFrontSession) {
    activeBotTurnMeta.set(params.bot.id, {
      startedAt,
      activeThreadId: params.threadId,
      currentActivity: null,
      pid: null,
      activeToolCalls: [],
    });
  }
  const handleTurnSpawnPid = createTurnPidTracker({
    run,
    getMeta: () => (!isFrontSession ? activeBotTurnMeta.get(params.bot.id) : undefined),
    onPidChange: (pid) => {
      if (pid !== null) {
        appendBotDebugLog(params.bot.id, `[proc:spawn] pid=${pid}`);
        if (run.kernelTurnId && !run.kernelEnded) {
          const activeBridge = getActiveKernelBridge(store);
          if (activeBridge?.kernel.turnStore.ready) {
            try {
              activeBridge.kernel.turnStore.attachPid(run.kernelTurnId, pid);
            } catch {
              // ignore if turn already transitioned
            }
          }
        }
      }
    },
  });
  appendBotDebugLog(
    params.bot.id,
    `[turn:start] role=${sessionRole} engine=${params.bot.engine} model=${params.bot.model} thread=${params.threadId}`,
  );
  const snapForCtx = store.getSnapshot();
  const activeThreadForTurn = snapForCtx.threads.find((t) => t.id === params.threadId);
  const groupForTurn = snapForCtx.groups.find(
    (g) => g.threadId === params.threadId || (activeThreadForTurn?.kind === "group" && g.id === activeThreadForTurn.targetId),
  );
  const isEphemeralReadOnlyTurn = Boolean(activeThreadForTurn?.ephemeral || activeThreadForTurn?.readOnly);
  const isRealMembersOnlyAssistant = Boolean(
    snapForCtx.me.assistantBotId &&
      params.bot.id === snapForCtx.me.assistantBotId &&
      params.bot.dispatchScope === "real_members_only",
  );
  const turnPolicy = resolveTurnPolicy({
    userText: rawUserRequest || effectivePrompt,
    permissionMode: params.permissionMode,
    workflowTopMode: effectiveWorkflowSnapshot.workflowTopMode,
    groupWorkflowTopMode: groupForTurn?.workflowTopMode ?? null,
    groupDiscussion: (groupForTurn?.discussionState as ScopedDiscussionState | null) ?? null,
    groupApprovalPolicy: groupForTurn?.approvalPolicy ?? null,
    requirePlanApproval: effectiveWorkflowSnapshot.approvalMode === "on",
    readOnlyOverride: params.readOnly,
    autoApproveOverride: params.autoApprove,
    sessionRole,
    ephemeral: Boolean(activeThreadForTurn?.ephemeral),
    threadReadOnly: Boolean(activeThreadForTurn?.readOnly),
    realMembersOnly: isRealMembersOnlyAssistant,
    botId: params.bot.id,
  });
  const turnReadOnly = turnPolicy.readOnly;
  const turnAutoApprove: boolean | undefined = turnPolicy.autoApproveOverride;
  const emailConnectedSync = hasConnectedComposioEmailSync(store);
  const splitCtx = buildSplitPromptContext(
    snapForCtx,
    params.threadId,
    params.bot,
    params.isGroup,
    params.contextCapsule,
    store,
    effectiveWorkflowSnapshot,
    effectivePrompt,
    {
      sessionRole,
      steeringQueuedForWorker: params.steeringQueuedForWorker,
      readOnly: turnReadOnly,
      ...(params.permissionMode ? { permissionMode: params.permissionMode } : {}),
      emailConnected: emailConnectedSync,
      requesterUserId: resolveCapsuleRequester(snapForCtx, params.userMsg),
    },
  );
  let systemContext = splitCtx.systemPrompt;
  if (splitCtx.autoMatchedSkillIds && splitCtx.autoMatchedSkillIds.length > 0) {
    recordSkillUsage(store, splitCtx.autoMatchedSkillIds);
  }

  const seenDmUserMsgIds = new Set<string>();
  let latestSeenDmUserCreatedAt = 0;
  if (!params.isGroup && !isFrontSession && !isSystemAutomatedTurn) {
    for (const m of snapForCtx.messagesByThread[params.threadId] ?? []) {
      if (m.role === "user") {
        if (m.id) seenDmUserMsgIds.add(m.id);
        if (typeof m.createdAt === "number" && m.createdAt > latestSeenDmUserCreatedAt) {
          latestSeenDmUserCreatedAt = m.createdAt;
        }
      }
    }
    if (params.userMsg?.id) seenDmUserMsgIds.add(params.userMsg.id);
    if (typeof params.userMsg?.createdAt === "number" && params.userMsg.createdAt > latestSeenDmUserCreatedAt) {
      latestSeenDmUserCreatedAt = params.userMsg.createdAt;
    }
  }

  const configuredTurnTimeoutSec = loadUserSettings(store).ai.turnTimeoutSec;
  const idleTimeoutMs =
    params.timeoutMs !== undefined
      ? params.timeoutMs
      : typeof configuredTurnTimeoutSec === "number" && configuredTurnTimeoutSec > 0
        ? configuredTurnTimeoutSec * 1000
        : 0;
  const maxDurationMs = idleTimeoutMs > 0 ? Math.max(MAX_RUN_DURATION_MS, idleTimeoutMs) : 0;
  let timedOut = false;
  let startupTimedOut = false;
  let hasStartupActivity = false;
  let forceUnblockTimeout: ((reason?: Error) => void) | null = null;
  const timeoutBarrier = new Promise<never>((_resolve, reject) => {
    forceUnblockTimeout = reject;
  });
  timeoutBarrier.catch(() => { /* prevent unhandled rejection if settled after work */ });

  let startupWatchdog: ReturnType<typeof setTimeout> | null = null;
  let idleWatchdog: ReturnType<typeof setTimeout> | null = null;
  let ceilingWatchdog: ReturnType<typeof setTimeout> | null = null;
  const inFlightToolIds = new Set<string>();
  let anonymousInFlightToolCount = 0;

  const getActiveToolCount = (): number => {
    let runningRecorded = 0;
    for (const tc of run.toolCalls) {
      if (tc.status === "running") runningRecorded += 1;
    }
    return Math.max(inFlightToolIds.size + anonymousInFlightToolCount, runningRecorded);
  };

  const clearWatchdogs = () => {
    if (startupWatchdog) {
      clearTimeout(startupWatchdog);
      startupWatchdog = null;
    }
    if (idleWatchdog) {
      clearTimeout(idleWatchdog);
      idleWatchdog = null;
    }
    if (ceilingWatchdog) {
      clearTimeout(ceilingWatchdog);
      ceilingWatchdog = null;
    }
  };
  setupClearWatchdogs = clearWatchdogs;

  const markStartupActivity = () => {
    if (hasStartupActivity) return;
    hasStartupActivity = true;
    if (startupWatchdog) {
      clearTimeout(startupWatchdog);
      startupWatchdog = null;
    }
  };

  const triggerTimeout = (reason: string) => {
    if (timedOut) return;
    timedOut = true;
    appendBotDebugLog(params.bot.id, `[timeout] ${reason}`);
    clearWatchdogs();
    run.controller.abort();
    terminateRunGracefully(run);
    const grace = setTimeout(() => {
      forceUnblockTimeout?.(new Error(reason));
    }, 30);
    grace.unref?.();
  };

  // DSH-style dead-hang startup watchdog (active EVEN when idleTimeoutMs === 0 / unlimited):
  // Cleared immediately on ANY underlying liveness signal (thinking stream, CLI stdout/handshake,
  // status update, text delta, or tool event). Only aborts if truly 0 bytes/events arrive for 120s.
  startupWatchdog = setTimeout(() => {
    if (hasStartupActivity || timedOut || run.controller.signal.aborted) return;
    startupTimedOut = true;
    const cliSessionBotId = sessionRole === "front" ? `${params.bot.id}::front` : params.bot.id;
    const engCandidates = [
      "claude",
      "codex",
      "gemini",
      "antigravity",
      "antigravity-acp",
    ] as const;
    for (const eng of engCandidates) {
      deleteCliSessionSlot(store.dataDir, params.threadId, cliSessionBotId, eng);
    }
    triggerTimeout("引擎长时间无响应（120s 无任何流输出），已自动中断并清理异常会话缓存，可点击继续重试");
  }, STARTUP_WATCHDOG_MS);
  startupWatchdog.unref?.();

  const resetIdleWatchdog = (isLiveSignal = false) => {
    if (isLiveSignal) {
      markStartupActivity();
    }
    if (idleTimeoutMs <= 0 || timedOut || run.controller.signal.aborted) return;
    if (idleWatchdog) clearTimeout(idleWatchdog);
    idleWatchdog = setTimeout(() => {
      const activeToolCount = getActiveToolCount();
      const elapsedMs = Date.now() - startedAt;
      if (activeToolCount > 0 && (maxDurationMs <= 0 || elapsedMs < maxDurationMs)) {
        appendBotDebugLog(
          params.bot.id,
          `[watchdog] auto-keepalive: ${activeToolCount} active tool(s) still running (${Math.round(elapsedMs / 1000)}s elapsed), extending idle timeout by ${idleTimeoutMs}ms`,
        );
        resetIdleWatchdog();
        return;
      }
      triggerTimeout(`AI run timed out after ${idleTimeoutMs}ms of inactivity`);
    }, idleTimeoutMs);
    idleWatchdog.unref?.();
  };

  resetIdleWatchdog();
  if (maxDurationMs > 0) {
    ceilingWatchdog = setTimeout(() => {
      triggerTimeout(`AI run exceeded max duration of ${maxDurationMs}ms`);
    }, maxDurationMs);
    ceilingWatchdog.unref?.();
  }

  let lastStatusText = "";
  let lastStatusAt = 0;
  let pendingStatusText: string | null = null;
  let pendingStatusTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPushedPhase: BotTurnPhase = "accepted";
  let lastPushedTelemetrySig = "";
  let lastPartialPushAt = 0;
  let lastPushedPartialLen = 0;

  const pushP2pPhase = (
    turnPhase: BotTurnPhase,
    currentActivity: string | null,
    opts?: { busy?: boolean; partialText?: string | null; errorText?: string | null; force?: boolean },
  ) => {
    if (isFrontSession) return;
    const busy = opts?.busy ?? (turnPhase !== "idle" && turnPhase !== "waiting_approval");
    const hasExtra = Boolean(opts?.partialText || opts?.errorText);
    const telemetry = busy ? collectBotStatusTelemetry(store, params.threadId, params.bot.id) : undefined;
    const telemetrySig = telemetry
      ? `${currentActivity ?? ""}|${(telemetry.steps ?? []).map((s) => `${s.id}:${s.status}`).join(",")}|${(telemetry.toolCalls ?? []).map((t) => `${t.id}:${t.status}`).join(",")}`
      : "";
    const telemetryChanged = Boolean(telemetry && telemetrySig !== lastPushedTelemetrySig);
    if (!opts?.force && !hasExtra && !telemetryChanged && turnPhase === lastPushedPhase) return;
    lastPushedPhase = turnPhase;
    if (telemetry) lastPushedTelemetrySig = telemetrySig;
    pushBotTurnStatusToP2pIfRegistered(store, {
      threadId: params.threadId,
      botId: params.bot.id,
      botName: params.bot.name,
      turnPhase,
      currentActivity,
      busy,
      messageId: suppressVisiblePlaceholder ? null : placeholder.id,
      ...(typeof opts?.partialText === "string" ? { partialText: opts.partialText } : {}),
      ...(typeof opts?.errorText === "string" ? { errorText: opts.errorText } : {}),
      ...(telemetry?.steps ? { steps: telemetry.steps } : {}),
      ...(telemetry?.toolCalls ? { toolCalls: telemetry.toolCalls } : {}),
      ...(telemetry?.startedAt ? { startedAt: telemetry.startedAt } : { startedAt }),
      at: Date.now(),
    });
  };

  // Push immediate "accepted" (已接单) state to remote peers
  pushP2pPhase("accepted", "已接单", { busy: true, force: true });

  // 30-second P2P keepalive heartbeat for P2P-shared threads (group with friends or friend_dm)
  // so remote peers' sweepStaleRemoteBots never falsely resets an actively running bot to idle.
  const isP2pSharedThread = (() => {
    const t = snapForCtx.threads.find((item) => item.id === params.threadId);
    if (!t) return false;
    if (t.kind === "friend_dm") return true;
    if (t.kind === "group" && t.targetId) {
      const g = snapForCtx.groups.find((grp) => grp.id === t.targetId);
      return Boolean(g && g.memberFriendIds.length > 0);
    }
    return false;
  })();

  let p2pKeepaliveTimer: ReturnType<typeof setInterval> | null = null;
  if (isP2pSharedThread) {
    p2pKeepaliveTimer = setInterval(() => {
      if (isRunInactive()) {
        if (p2pKeepaliveTimer) {
          clearInterval(p2pKeepaliveTimer);
          p2pKeepaliveTimer = null;
        }
        return;
      }
      const curBot = store.getSnapshotReadOnly().bots.find((b) => b.id === params.bot.id);
      const curPhase: BotTurnPhase =
        curBot?.turnPhase && curBot.turnPhase !== "idle" ? curBot.turnPhase : lastPushedPhase || "thinking";
      const elapsedMin = Math.floor((Date.now() - startedAt) / 60_000);
      const baseActivity = curBot?.currentActivity?.trim() || "处理中";
      const activityWithElapsed =
        elapsedMin >= 1 && !baseActivity.includes("已运行")
          ? `${baseActivity}（已运行 ${elapsedMin} 分钟）`
          : baseActivity;
      const telemetry = collectBotStatusTelemetry(store, params.threadId, params.bot.id);
      pushBotTurnStatusToP2pIfRegistered(store, {
        threadId: params.threadId,
        botId: params.bot.id,
        botName: params.bot.name,
        turnPhase: curPhase,
        currentActivity: activityWithElapsed,
        busy: true,
        messageId: suppressVisiblePlaceholder ? null : placeholder.id,
        ...(telemetry.steps ? { steps: telemetry.steps } : {}),
        ...(telemetry.toolCalls ? { toolCalls: telemetry.toolCalls } : {}),
        startedAt: telemetry.startedAt ?? startedAt,
        at: Date.now(),
      });
    }, P2P_KEEPALIVE_INTERVAL_MS);
    p2pKeepaliveTimer.unref?.();
  }

  const clearP2pKeepalive = () => {
    if (p2pKeepaliveTimer) {
      clearInterval(p2pKeepaliveTimer);
      p2pKeepaliveTimer = null;
    }
  };

  const clearPendingStatus = () => {
    if (pendingStatusTimer) {
      clearTimeout(pendingStatusTimer);
      pendingStatusTimer = null;
    }
    pendingStatusText = null;
  };
  setupClearP2pKeepalive = clearP2pKeepalive;
  setupClearPendingStatus = clearPendingStatus;

  let thinkingHeartbeat: ThinkingHeartbeatHandle | null = null;
  const clearThinkingHeartbeat = () => {
    if (thinkingHeartbeat) {
      thinkingHeartbeat.stop();
      thinkingHeartbeat = null;
    }
  };
  setupClearThinkingHeartbeat = clearThinkingHeartbeat;

  // Closing the store cancels this run first: every stream / status / watchdog callback then sees an aborted
  // run and returns before touching the (soon closed) database; the finally block skips finalization.
  const offStoreClose = store.onClose(() => {
    terminateRunGracefully(run);
    clearThinkingHeartbeat();
    clearP2pKeepalive();
    clearWatchdogs();
    clearPendingStatus();
    if (activeRuns.get(runKey) === run) activeRuns.delete(runKey);
    if (!isFrontSession && activeBotTurnMeta.get(params.bot.id)?.activeThreadId === params.threadId) {
      activeBotTurnMeta.delete(params.bot.id);
    }
    endKernelTurnForRun(store, run, { state: "interrupted" });
  });
  setupOffStoreClose = offStoreClose;

  const applyStatus = (statusText: string, explicitPhase?: { turnPhase: BotTurnPhase; currentActivity: string | null }) => {
    if (isRunInactive()) return;
    lastStatusText = statusText;
    lastStatusAt = Date.now();
    const parsedTool = explicitPhase ? null : parseToolStatus(statusText);
    const derived = explicitPhase ?? (parsedTool ? classifyToolTurnPhase(parsedTool.name, parsedTool.summary) : null);
    let nextPhase: BotTurnPhase | null = derived?.turnPhase ?? null;
    const isGenericStatusText = /^正在(?:思考|处理|调用工具|执行命令|读取文件|修改文件|搜索网页)[…\.。]?$|^思考中$/.test(statusText.trim());
    let nextActivity: string | null = derived
      ? derived.currentActivity
      : isGenericStatusText
        ? null
        : statusText;
    const roSnap = store.getSnapshotReadOnly();
    const hasRunningTaskLineForPhase = Boolean(
      nextPhase &&
        (roSnap.taskLines ?? []).some(
          (tl) =>
            tl.status === "running" &&
            ((run.taskLineId && tl.id === run.taskLineId) ||
              (tl.threadId === params.threadId && tl.leadBotId === params.bot.id)),
        ),
    );
    let statusCardToPush: Message | null = null;
    if (run.toolCalls.length === 0 && !hasRunningTaskLineForPhase) {
      if (!isFrontSession) {
        const curBot = roSnap.bots.find((item) => item.id === params.bot.id);
        if (curBot) {
          const computedPhase: BotTurnPhase = derived
            ? derived.turnPhase
            : curBot.turnPhase === "starting" || curBot.turnPhase === "accepted"
              ? "thinking"
              : (curBot.turnPhase ?? "thinking");
          if (!derived && (curBot.turnPhase === "starting" || curBot.turnPhase === "accepted")) {
            nextPhase = "thinking";
            nextActivity = null;
          }
          const computedActivity = derived ? derived.currentActivity : nextActivity;
          const meta = activeBotTurnMeta.get(params.bot.id);
          if (meta) {
            meta.currentActivity = computedActivity ?? null;
          }
          const changed =
            curBot.activeThreadId !== params.threadId ||
            curBot.turnPhase !== computedPhase ||
            (curBot.currentActivity ?? null) !== (computedActivity ?? null);
          if (changed) {
            store.patchBotEntityFast(
              params.bot.id,
              (b) => {
                b.activeThreadId = params.threadId;
                b.turnPhase = computedPhase;
                b.currentActivity = computedActivity;
              },
              { reason: "ai_stage" },
            );
          }
        }
      }
    } else {
      statusCardToPush = store.mutate("ai_stage", (snap) => {
        const b = snap.bots.find((item) => item.id === params.bot.id);
        if (b && !isFrontSession) {
          b.activeThreadId = params.threadId;
          if (derived) {
            b.turnPhase = derived.turnPhase;
            b.currentActivity = derived.currentActivity;
          } else {
            b.currentActivity = nextActivity;
            if (b.turnPhase === "starting" || b.turnPhase === "accepted") {
              b.turnPhase = "thinking";
              nextPhase = "thinking";
              nextActivity = null;
            }
          }
          const meta = activeBotTurnMeta.get(params.bot.id);
          if (meta) {
            meta.currentActivity = b.currentActivity ?? null;
          }
        }
        if (nextPhase) {
          syncAutoPhaseStepsInDraft(snap, params.threadId, run.taskLineId, params.bot.id, nextPhase);
        }
        let cardMsgToPush: Message | null = null;
        if (run.toolCalls.length > 0) {
          if (!suppressVisiblePlaceholder) {
            const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
            attachToolCallsSnapshot(msg, run.toolCalls, Boolean(run.aborted || run.controller.signal.aborted));
            if (msg && streamed.length > 0 && !msg.text) {
              msg.text = streamed;
            }
          }
          syncLiveTaskCardToolCallsInDraft(snap, params.threadId, run.taskLineId, run.toolCalls);
          if (run.taskLineId) {
            const foundCard = (snap.messagesByThread[params.threadId] ?? []).find(
              (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === run.taskLineId,
            );
            if (foundCard) cardMsgToPush = structuredClone(foundCard);
          }
        }
        return cardMsgToPush;
      });
    }
    if (nextPhase) {
      appendBotDebugLog(
        params.bot.id,
        `[stage] ${nextPhase}${nextActivity ? `: ${nextActivity}` : ""}`,
      );
      pushP2pPhase(nextPhase, nextActivity);
    }
    if (statusCardToPush) {
      scheduleP2pTaskCardPush(store, params.threadId, statusCardToPush, false);
    }
  };

  const preToolNarrationSegments: string[] = [];
  const stashPreToolNarrationIfAny = () => {
    const trimmed = streamed.trim();
    if (!trimmed) return;
    preToolNarrationSegments.push(trimmed);
    const nowMs = Date.now();
    run.toolCalls.push({
      id: makeId("tc"),
      name: "thinking",
      summary: trimmed.slice(0, 240),
      status: "done",
      startedAt: nowMs,
      finishedAt: nowMs,
    });
    if (run.toolCalls.length > MAX_RECORDED_TOOL_CALLS) {
      run.toolCalls.splice(0, run.toolCalls.length - MAX_RECORDED_TOOL_CALLS);
    }
    streamed = "";
    run.streamedText = "";
    lastPushedPartialLen = 0;
  };

  const countedReadSkillToolUseIds = new Set<string>();
  const onToolEvent = (tool: CliToolEvent) => {
    clearThinkingHeartbeat();
    markStartupActivity();
    const toolUseKey = typeof tool.toolUseId === "string" && tool.toolUseId.trim() ? tool.toolUseId.trim() : "";
    if (tool.state === "done" || tool.state === "error") {
      if (toolUseKey) {
        inFlightToolIds.delete(toolUseKey);
      } else if (anonymousInFlightToolCount > 0) {
        anonymousInFlightToolCount -= 1;
      }
      if (inFlightToolIds.size === 0 && anonymousInFlightToolCount === 0) {
        markRunningToolCallsDone(run.toolCalls);
      }
    } else {
      if (toolUseKey) {
        inFlightToolIds.add(toolUseKey);
      } else {
        anonymousInFlightToolCount += 1;
      }
    }
    resetIdleWatchdog();
    if (isRunInactive()) return;
    if (normalizeSyncedToolName(tool.name) === "read_skill" && tool.state !== "error") {
      const toolKey = typeof tool.toolUseId === "string" && tool.toolUseId.trim() ? tool.toolUseId.trim() : "";
      const shouldCount = toolKey
        ? !countedReadSkillToolUseIds.has(toolKey)
        : tool.state === "running";
      if (shouldCount) {
        const inputObj = (tool.input ?? {}) as Record<string, unknown>;
        const rawSkillKey =
          (typeof inputObj.skillId === "string" && inputObj.skillId.trim()) ||
          (typeof inputObj.slug === "string" && inputObj.slug.trim()) ||
          (typeof inputObj.id === "string" && inputObj.id.trim()) ||
          "";
        if (rawSkillKey) {
          if (toolKey) countedReadSkillToolUseIds.add(toolKey);
          recordSkillUsage(store, [rawSkillKey]);
        }
      }
    }
    appendBotDebugLog(
      params.bot.id,
      `[tool:${tool.state ?? "running"}] ${tool.name}${tool.summary ? ` — ${tool.summary}` : ""}`,
    );
    if (!isFrontSession) {
      syncActiveBotTurnMetaTools(params.bot.id, run.toolCalls);
    }
    if (tool.state === "running") {
      stashPreToolNarrationIfAny();
    }
    const extractedRefs =
      tool.state !== "error" && tool.result !== undefined
        ? extractDocRefsFromToolResult(tool.result)
        : [];
    if (extractedRefs.length > 0) {
      run.docRefs = mergeDocRefs(run.docRefs, extractedRefs);
    }
    const classified = tool.state === "done" || tool.state === "error"
      ? { turnPhase: "thinking" as BotTurnPhase, currentActivity: null }
      : classifyToolTurnPhase(tool.name, tool.summary);
    const toolSyncOut = store.mutate("ai_tool_step_sync", (snap, helpers) => {
      const b = snap.bots.find((item) => item.id === params.bot.id);
      if (b && !isFrontSession) {
        b.turnPhase = classified.turnPhase;
        b.activeThreadId = params.threadId;
        b.currentActivity = classified.currentActivity;
        const meta = activeBotTurnMeta.get(params.bot.id);
        if (meta) {
          meta.currentActivity = classified.currentActivity;
        }
      }
      if (extractedRefs.length > 0 && !suppressVisiblePlaceholder) {
        const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
        if (msg) {
          attachDocRefsSnapshot(msg, run.docRefs);
          helpers.emitMessage(msg);
        }
      }
      const hadCardBefore = Boolean(
        run.taskLineId &&
          (snap.messagesByThread[params.threadId] ?? []).some(
            (m) => m.liveTaskCard?.taskLineId === run.taskLineId,
          ),
      );
      const synced = syncToolEventToTaskLineInDraft(snap, params.threadId, run.taskLineId, params.bot.id, tool);
      if (synced && !run.taskLineId) {
        const autoTl = (snap.taskLines ?? []).find(
          (t) => t.threadId === params.threadId && t.leadBotId === params.bot.id && t.status === "running",
        );
        if (autoTl) run.taskLineId = autoTl.id;
      }
      syncAutoPhaseStepsInDraft(snap, params.threadId, run.taskLineId, params.bot.id, classified.turnPhase);
      const cardAfter = run.taskLineId
        ? (snap.messagesByThread[params.threadId] ?? []).find(
            (m) => m.liveTaskCard?.taskLineId === run.taskLineId,
          )
        : undefined;
      if (cardAfter && (synced || !hadCardBefore)) {
        helpers.emitMessage(cardAfter);
      }
      return {
        cardMsg: cardAfter && (synced || !hadCardBefore) ? structuredClone(cardAfter) : null,
        immediate: Boolean(cardAfter && !hadCardBefore),
      };
    });
    pushP2pPhase(classified.turnPhase, classified.currentActivity);
    if (toolSyncOut.cardMsg) {
      scheduleP2pTaskCardPush(store, params.threadId, toolSyncOut.cardMsg, toolSyncOut.immediate);
    }
  };

  const onStatus = (statusText: string) => {
    resetIdleWatchdog(true);
    if (isRunInactive()) return;
    const clean = statusText.trim();
    if (!clean) return;
    const toolChanged = recordToolStatusOnRun(run, clean);
    if (toolChanged) {
      clearThinkingHeartbeat();
      syncActiveBotTurnMetaTools(params.bot.id, run.toolCalls);
      stashPreToolNarrationIfAny();
    }
    if (clean !== lastStatusText) {
      appendBotDebugLog(params.bot.id, `[status] ${clean}`);
    }
    const parsedTool = parseToolStatus(clean);
    if (parsedTool) {
      clearThinkingHeartbeat();
    }
    if (parsedTool && normalizeSyncedToolName(parsedTool.name) === "invoke_subagent") {
      const subCardOut = store.mutate("ai_tool_step_sync", (snap, helpers) => {
        const hadCardBefore = Boolean(
          run.taskLineId &&
            (snap.messagesByThread[params.threadId] ?? []).some(
              (m) => m.liveTaskCard?.taskLineId === run.taskLineId,
            ),
        );
        const synced = syncToolEventToTaskLineInDraft(snap, params.threadId, run.taskLineId, params.bot.id, {
          name: parsedTool.name,
          state: "running",
          summary: parsedTool.summary,
        });
        if (synced && !run.taskLineId) {
          const autoTl = (snap.taskLines ?? []).find(
            (t) => t.threadId === params.threadId && t.leadBotId === params.bot.id && t.status === "running",
          );
          if (autoTl) run.taskLineId = autoTl.id;
        }
        const cardAfter = run.taskLineId
          ? (snap.messagesByThread[params.threadId] ?? []).find(
              (m) => m.liveTaskCard?.taskLineId === run.taskLineId,
            )
          : undefined;
        if (cardAfter && (synced || !hadCardBefore)) {
          helpers.emitMessage(cardAfter);
        }
        return {
          cardMsg: cardAfter ? structuredClone(cardAfter) : null,
          immediate: Boolean(cardAfter && !hadCardBefore),
        };
      });
      if (subCardOut.cardMsg) {
        scheduleP2pTaskCardPush(store, params.threadId, subCardOut.cardMsg, subCardOut.immediate);
      }
    }
    if (clean === lastStatusText && !pendingStatusText && !toolChanged) return;
    const elapsed = Date.now() - lastStatusAt;
    if (elapsed >= STATUS_THROTTLE_MS) {
      clearPendingStatus();
      applyStatus(clean);
      return;
    }
    pendingStatusText = clean;
    if (!pendingStatusTimer) {
      pendingStatusTimer = setTimeout(() => {
        pendingStatusTimer = null;
        const next = pendingStatusText;
        pendingStatusText = null;
        if (next && (next !== lastStatusText || run.toolCalls.length > 0)) {
          applyStatus(next);
        }
      }, STATUS_THROTTLE_MS - elapsed);
      pendingStatusTimer.unref?.();
    }
  };

  let markedWriting = false;
  const onDelta = (delta: string) => {
    if (delta) {
      clearThinkingHeartbeat();
      markStartupActivity();
    }
    anonymousInFlightToolCount = 0;
    resetIdleWatchdog();
    if (isRunInactive()) return;
    const finishedRunningTools = markRunningToolCallsDone(run.toolCalls);
    if (finishedRunningTools && !isFrontSession) {
      syncActiveBotTurnMetaTools(params.bot.id, run.toolCalls);
    }
    const hasTextDelta = delta.length > 0;
    const shouldSwitchToWriting =
      hasTextDelta && (!markedWriting || finishedRunningTools || lastPushedPhase !== "writing");
    if (shouldSwitchToWriting || finishedRunningTools) {
      if (hasTextDelta) markedWriting = true;
      const nextDeltaPhase: BotTurnPhase = hasTextDelta ? "writing" : "thinking";
      const nextDeltaLabel = hasTextDelta
        ? "撰写回复中"
        : needsPlanOrchestration
          ? "正在拆解执行计划…"
          : "思考中";
      clearPendingStatus();
      lastStatusText = nextDeltaLabel;
      lastStatusAt = Date.now();
      const deltaCardToPush = store.mutate("ai_run_thinking", (snap) => {
        const b = snap.bots.find((item) => item.id === params.bot.id);
        if (b && !isFrontSession) {
          b.turnPhase = nextDeltaPhase;
          b.activeThreadId = params.threadId;
          b.currentActivity = hasTextDelta
            ? null
            : needsPlanOrchestration
              ? "正在拆解执行计划…"
              : null;
        }
        if (run.toolCalls.length > 0) {
          if (!suppressVisiblePlaceholder) {
            const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
            attachToolCallsSnapshot(msg, run.toolCalls);
            if (msg && streamed.length > 0) {
              msg.text = streamed;
            }
          }
          syncLiveTaskCardToolCallsInDraft(snap, params.threadId, run.taskLineId, run.toolCalls);
          if (finishedRunningTools) {
            markRunningSubagentStepsDoneInDraft(snap, params.threadId, run.taskLineId, params.bot.id);
          }
          if (run.taskLineId) {
            const foundCard = (snap.messagesByThread[params.threadId] ?? []).find(
              (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === run.taskLineId,
            );
            if (foundCard) return structuredClone(foundCard);
          }
        }
        return null;
      });
      if (deltaCardToPush) {
        scheduleP2pTaskCardPush(store, params.threadId, deltaCardToPush, false);
      }
      pushP2pPhase(nextDeltaPhase, nextDeltaLabel);
    }
    streamed += delta;
    run.streamedText = streamed;
    if (!suppressVisiblePlaceholder) {
      const nowMs = Date.now();
      store.broadcast({ type: "stream_delta", threadId: params.threadId, messageId: placeholder.id, botId: params.bot.id, delta, at: nowMs });
      if (nowMs - lastPartialPushAt >= STREAM_P2P_PUSH_INTERVAL_MS && streamed.length > lastPushedPartialLen) {
        lastPartialPushAt = nowMs;
        lastPushedPartialLen = streamed.length;
        pushP2pPhase("writing", "撰写回复中", {
          busy: true,
          partialText: streamed.slice(0, 6000),
          force: true,
        });
      }
    }
  };

  let streamed = "";
  let turnUsage: LlmTokenUsage | null = null;
  const onUsage = (u: LlmTokenUsage) => {
    if (!turnUsage) {
      turnUsage = { ...u };
      return;
    }
    const inputTokens = Math.max(turnUsage.inputTokens, u.inputTokens);
    const outputTokens = Math.max(turnUsage.outputTokens, u.outputTokens);
    const cacheReadTokens = Math.max(turnUsage.cacheReadTokens, u.cacheReadTokens);
    const cacheCreationTokens = Math.max(turnUsage.cacheCreationTokens, u.cacheCreationTokens);
    const denom = Math.max(inputTokens, inputTokens + cacheReadTokens + cacheCreationTokens);
    const cacheHitRatio =
      u.cacheHitRatio > 0 && u.cacheReadTokens >= turnUsage.cacheReadTokens
        ? u.cacheHitRatio
        : denom > 0
          ? Math.min(1, Math.max(0, Number((cacheReadTokens / denom).toFixed(4))))
          : 0;
    turnUsage = { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, cacheHitRatio };
  };

  void (async () => {
    let finalOutput = "";
    let runErr: unknown = null;
    try {
      let emailReady = emailConnectedSync;
      if (!emailReady) {
        emailReady = await resolveComposioEmailConnected(store).catch(() => false);
        if (emailReady && !systemContext.includes("[3pace 实时邮箱读取已就绪]")) {
          systemContext = `${systemContext}\n\n${buildLiveEmailCapabilityDirective()}`;
        }
      }
      let effectiveRunPromptForModel = runPromptForModel;
      const isAssistantBot = Boolean(
        snapForCtx.me.assistantBotId && params.bot.id === snapForCtx.me.assistantBotId,
      );
      const isEmailResumeEligibleBot =
        params.bot.engine === "antigravity" ||
        params.bot.engine === "antigravity-acp" ||
        isAssistantBot;
      const botEngine = params.bot.engine;
      const isCliEngineForResume =
        botEngine === "claude" ||
        botEngine === "codex" ||
        botEngine === "gemini" ||
        botEngine === "antigravity" ||
        botEngine === "antigravity-acp";
      if (
        emailReady &&
        isEmailResumeEligibleBot &&
        isCliEngineForResume &&
        supportsCliSessionResume(botEngine)
      ) {
        const cliEng: CliEngineId = botEngine;
        const cliSessionBotId = sessionRole === "front" ? `${params.bot.id}::front` : params.bot.id;
        const accIdForSlot =
          params.bot.accountProfileId ??
          (cliEng === "antigravity-acp" ? "default_antigravity" : `default_${cliEng}`);
        const resumeSlot =
          getCliSessionSlot(store.dataDir, params.threadId, cliSessionBotId, cliEng, accIdForSlot) ??
          getCliSessionSlot(store.dataDir, params.threadId, cliSessionBotId, cliEng);
        if (
          resumeSlot?.sessionId &&
          !effectiveRunPromptForModel.includes("[3pace 实时邮箱读取已就绪]") &&
          shouldInjectEmailDirectiveOnResume(
            rawUserRequest || effectivePrompt,
            snapForCtx.messagesByThread[params.threadId] ?? [],
          )
        ) {
          effectiveRunPromptForModel = `${effectiveRunPromptForModel}\n\n${buildLiveEmailCapabilityDirective()}`;
        }
      }
      if (!isFrontSession && !store.isClosed && !run.aborted && !run.controller.signal.aborted) {
        try {
          const curBotBeforeSpawn = store.getSnapshotReadOnly().bots.find((b) => b.id === params.bot.id);
          if (
            curBotBeforeSpawn?.busy &&
            (curBotBeforeSpawn.turnPhase === "accepted" || curBotBeforeSpawn.turnPhase === "starting")
          ) {
            store.patchBotEntityFast(
              params.bot.id,
              (b) => {
                if (b.busy && (b.turnPhase === "accepted" || b.turnPhase === "starting")) {
                  b.turnPhase = "thinking";
                }
              },
              { reason: "ai_stage" },
            );
          }
        } catch {
          // ignore if bot missing or store closing
        }
        thinkingHeartbeat = startThinkingHeartbeat({
          store,
          botId: params.bot.id,
          startedAt,
          hasActiveToolCall: () => getActiveToolCount() > 0,
          isAborted: isRunInactive,
          onTick: (activity) => {
            const meta = activeBotTurnMeta.get(params.bot.id);
            if (meta) {
              meta.currentActivity = activity;
            }
          },
        });
      }
      const workPromise = params.customRunner
        ? params.customRunner({
            signal: run.controller.signal,
            onDelta,
            userPrompt: effectiveRunPromptForModel,
            systemContext,
            dynamicContext: splitCtx.dynamicContext,
            readOnly: turnReadOnly,
            ...(turnAutoApprove !== undefined ? { autoApprove: turnAutoApprove } : {}),
            ...(params.permissionMode ? { permissionMode: params.permissionMode } : {}),
            sessionRole,
            onSpawnPid: handleTurnSpawnPid,
          })
        : isCadencePreviewEnabled(store.dataDir)
          ? runCadencePreview({
              bot: params.bot,
              userPrompt: effectiveRunPromptForModel,
              capsule: params.contextCapsule,
              signal: run.controller.signal,
              onStage: (activity) => {
                resetIdleWatchdog();
                if (isRunInactive()) return;
                recordToolStatusOnRun(run, activity);
                const stageCardToPush = store.mutate("ai_stage", (snap) => {
                  const b = snap.bots.find((item) => item.id === params.bot.id);
                  if (b) b.currentActivity = activity;
                  if (run.toolCalls.length > 0) {
                    if (!suppressVisiblePlaceholder) {
                      const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
                      attachToolCallsSnapshot(msg, run.toolCalls);
                    }
                    syncLiveTaskCardToolCallsInDraft(snap, params.threadId, run.taskLineId, run.toolCalls);
                    if (run.taskLineId) {
                      const foundCard = (snap.messagesByThread[params.threadId] ?? []).find(
                        (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === run.taskLineId,
                      );
                      if (foundCard) return structuredClone(foundCard);
                    }
                  }
                  return null;
                });
                if (stageCardToPush) {
                  scheduleP2pTaskCardPush(store, params.threadId, stageCardToPush, false);
                }
              },
              onDelta,
            })
          : runSinglePrompt(store, {
              bot: effectiveEffort
                ? {
                    ...params.bot,
                    effortLevel:
                      mapWorkflowEffortToNative(
                        effectiveEffort,
                        params.bot.engine === "antigravity" || params.bot.engine === "antigravity-acp"
                          ? "agy"
                          : params.bot.engine,
                        params.bot.model,
                      ) ?? effectiveEffort,
                  }
                : params.bot,
              systemContext,
              dynamicContext: splitCtx.dynamicContext,
              resumeDynamicContext: splitCtx.resumeDynamicContext,
              userPrompt: effectiveRunPromptForModel,
              threadId: params.threadId,
              readOnly: turnReadOnly,
              ...(params.permissionMode ? { permissionMode: params.permissionMode } : {}),
              ...(turnAutoApprove !== undefined ? { autoApprove: turnAutoApprove } : {}),
              sessionRole,
              userMessageId: params.userMsg.id,
              assistantMessageId: suppressVisiblePlaceholder ? undefined : placeholder.id,
              imagePaths: (params.userMsg.attachments ?? [])
                .filter((a) => a.kind === "image" && a.localPath && fs.existsSync(a.localPath))
                .map((a) => a.localPath!),
              turnAttachments: params.userMsg.attachments,
              run,
              onDelta,
              onResetStream: () => {
                streamed = "";
                run.streamedText = "";
                if (!suppressVisiblePlaceholder) {
                  store.mutate("ai_stream_reset", (snap) => {
                    const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
                    if (msg) msg.text = "";
                  });
                }
              },
              onStatus,
              onToolEvent,
              onUsage,
              onActivity: () => resetIdleWatchdog(true),
              onSpawnPid: handleTurnSpawnPid,
            });
      workPromise.catch(() => { /* handled via Promise.race */ });
      const finalText = await Promise.race([workPromise, timeoutBarrier]);
      finalOutput = deduplicateRepeatedBotReply((finalText || streamed).trim());

      // Deterministic Auto-Continue Watchdog for Codex worker turns (reuses same Codex session & KV-Cache)
      const snapForWatchdog = store.getSnapshot();
      const groupForWatchdog = snapForWatchdog.groups.find((g) => g.threadId === params.threadId);
      const discStateForWatchdog = groupForWatchdog?.discussionState as ScopedDiscussionState | null | undefined;
      const watchdogEffectiveReadOnly = resolveTurnPolicy({
        permissionMode: params.permissionMode,
        workflowTopMode: effectiveWorkflowSnapshot.workflowTopMode,
        groupWorkflowTopMode: groupForWatchdog?.workflowTopMode ?? null,
        groupDiscussion: discStateForWatchdog ?? null,
        readOnlyOverride: turnReadOnly,
        sessionRole,
        ephemeral: isEphemeralReadOnlyTurn,
        realMembersOnly: isRealMembersOnlyAssistant,
        botId: params.bot.id,
      }).readOnly;

      if (
        params.bot.engine === "codex" &&
        !run.aborted &&
        !run.controller.signal.aborted &&
        !timedOut &&
        !watchdogEffectiveReadOnly &&
        !needsPlanOrchestration &&
        // Workflow delivery turns only summarize worker results; verification belongs to the workers,
        // so auto-continuing here would re-run the lead (real Codex CLI) and stall the card in "summarizing".
        !params.isWorkflowDeliveryTurn &&
        // an injected runner IS the whole turn: continuing would resume a real Codex CLI session it never started
        !params.customRunner
      ) {
        for (let attempt = 0; attempt < MAX_CODEX_AUTO_CONTINUE; attempt += 1) {
          if (run.aborted || run.controller.signal.aborted || timedOut) break;
          const postTurnSnap = store.getSnapshot();
          const ownTlNow = run.taskLineId
            ? (postTurnSnap.taskLines ?? []).find((t) => t.id === run.taskLineId)
            : undefined;
          if (
            ownTlNow &&
            (ownTlNow.status === "waiting_user" ||
              ownTlNow.liveTaskCard?.phase === "awaiting_approval" ||
              hasActiveLiveWorkers(ownTlNow))
          ) {
            break;
          }
          const activeThinkingModules = effectiveWorkflowSnapshot.thinkingPreset?.slotSkillMap
            ? Object.entries(effectiveWorkflowSnapshot.thinkingPreset.slotSkillMap)
                .filter(([, skillId]) => Boolean(skillId))
                .map(([slot]) => slot)
            : null;
          const earlyCheck = detectCodexEarlyExit({
            finalText: finalOutput,
            taskLine: ownTlNow ?? null,
            toolCalls: run.toolCalls,
            verifyOnComplete: Boolean(
              (ownTlNow?.liveTaskCard?.proposedWorkflow as { verifyOnComplete?: boolean } | undefined)
                ?.verifyOnComplete ||
                (effectiveWorkflowSnapshot.verification &&
                  effectiveWorkflowSnapshot.verification !== "none" &&
                  effectiveWorkflowSnapshot.verification !== "off"),
            ),
            thinkingModules: activeThinkingModules,
            effectiveReadOnly: watchdogEffectiveReadOnly,
          });
          if (!earlyCheck.shouldContinue) break;

          const activeCodexSessionId = getCliSessionSlot(
            store.dataDir,
            params.threadId,
            params.bot.id,
            "codex",
            params.bot.accountProfileId ?? undefined,
          )?.sessionId;
          appendBotDebugLog(
            params.bot.id,
            `[codex-watchdog] auto-continue #${attempt + 1} reason=${earlyCheck.reason} session=${activeCodexSessionId ? activeCodexSessionId.slice(0, 12) : "none"}`,
          );
          if (finalOutput.trim()) {
            preToolNarrationSegments.push(finalOutput.trim());
          }
          streamed = "";
          run.streamedText = "";
          lastPushedPartialLen = 0;

          const continuePromise = runSinglePrompt(store, {
            bot: effectiveEffort
              ? {
                  ...params.bot,
                  effortLevel:
                    mapWorkflowEffortToNative(effectiveEffort, "codex", params.bot.model) ??
                    effectiveEffort,
                }
              : params.bot,
            systemContext,
            dynamicContext: splitCtx.dynamicContext,
            resumeDynamicContext: splitCtx.resumeDynamicContext,
            userPrompt: CODEX_AUTO_CONTINUE_PROMPT,
            threadId: params.threadId,
            readOnly: isEphemeralReadOnlyTurn || isRealMembersOnlyAssistant ? true : false,
            ...(turnAutoApprove !== undefined ? { autoApprove: turnAutoApprove } : {}),
            sessionRole,
            userMessageId: params.userMsg.id,
            assistantMessageId: suppressVisiblePlaceholder ? undefined : placeholder.id,
            ...(activeCodexSessionId ? { resumeSessionId: activeCodexSessionId } : {}),
            run,
            onDelta,
            onResetStream: () => {
              streamed = "";
              run.streamedText = "";
              if (!suppressVisiblePlaceholder) {
                store.mutate("ai_stream_reset", (snap) => {
                  const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
                  if (msg) msg.text = "";
                });
              }
            },
            onStatus,
            onToolEvent,
            onUsage,
            onActivity: () => resetIdleWatchdog(true),
            onSpawnPid: handleTurnSpawnPid,
          });
          continuePromise.catch(() => { /* handled via Promise.race */ });
          const continuedText = await Promise.race([continuePromise, timeoutBarrier]);
          const cleanedContinued = deduplicateRepeatedBotReply((continuedText || streamed).trim());
          if (cleanedContinued) {
            finalOutput = cleanedContinued;
          }
        }
      }
    } catch (err) {
      runErr = err;
      appendBotDebugLog(
        params.bot.id,
        `[error] ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      try {
      clearThinkingHeartbeat();
      clearP2pKeepalive();
      clearWatchdogs();
      clearPendingStatus();
      offStoreClose();
      if (store.isClosed) {
        // The store went away mid-run (close() already cancelled us): nothing left to finalize or persist.
        if (activeRuns.get(runKey) === run) activeRuns.delete(runKey);
        endKernelTurnForRun(store, run, { state: "interrupted" });
        return;
      }
      if (activeRuns.get(runKey) === run) {
        activeRuns.delete(runKey);
        const hasOtherActiveRunsForBot = Array.from(activeRuns.values()).some(
          (r) => r.botId === params.bot.id,
        );
        const hasOtherActiveWorkerRunsForBot = Array.from(activeRuns.values()).some(
          (r) => r.botId === params.bot.id && r.sessionRole !== "front",
        );
        if (!isFrontSession && !hasOtherActiveWorkerRunsForBot) {
          activeBotTurnMeta.delete(params.bot.id);
        }
        const partial = streamed.trim();
        const fallbackText = startupTimedOut
          ? "启动无响应（45s），已自动中断，可点击继续重试"
          : timedOut
            ? `${partial ? `${partial}\n\n` : ""}（响应超时已自动终止，请重试或精简问题）`
            : runErr
              ? `${partial ? `${partial}\n\n` : ""}（生成中断：${runErr instanceof Error ? runErr.message : String(runErr)}）`
              : "（无输出）";
        const output = finalOutput || fallbackText;
        const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
        const finishedAt = Date.now();
        const isFailure = Boolean(runErr || timedOut);

        // Server-Enforced Planning Turn post-processing (Parallel / Self-Claim / Solo+Approval)
        if (needsPlanOrchestration && !isFailure && !run.controller.signal.aborted) {
          const postPlanSnap = store.getSnapshot();
          const ownTlNow = run.taskLineId
            ? (postPlanSnap.taskLines ?? []).find((t) => t.id === run.taskLineId)
            : undefined;
          const alreadyDispatchedOrGatedByMcp = Boolean(
            ownTlNow &&
              (ownTlNow.status === "waiting_user" ||
                ownTlNow.liveTaskCard?.phase === "awaiting_approval" ||
                hasActiveLiveWorkers(ownTlNow) ||
                (ownTlNow.liveTaskCard?.workers && ownTlNow.liveTaskCard.workers.length > 0) ||
                (ownTlNow.liveTaskCard?.claimPool?.tasks && ownTlNow.liveTaskCard.claimPool.tasks.length > 0)),
          );

          if (alreadyDispatchedOrGatedByMcp) {
            const mcpAwaitingApproval = Boolean(
              ownTlNow && (ownTlNow.status === "waiting_user" || ownTlNow.liveTaskCard?.phase === "awaiting_approval"),
            );
            store.mutate("plan_turn_mcp_honored", (draft) => {
              const threadMsgs = draft.messagesByThread[params.threadId];
              if (threadMsgs) {
                const ph = threadMsgs.find((m) => m.id === placeholder.id);
                if (ph && isEmptyFinalizedBotMessage(ph)) {
                  draft.messagesByThread[params.threadId] = threadMsgs.filter((m) => m.id !== placeholder.id);
                }
              }
              const tl = run.taskLineId ? (draft.taskLines ?? []).find((t) => t.id === run.taskLineId) : undefined;
              releaseLeadAfterTurnInDraft(draft, params.bot.id, params.threadId, {
                hasOtherActiveRuns: hasOtherActiveRunsForBot,
                awaitingApproval: tl?.status === "waiting_user" || tl?.liveTaskCard?.phase === "awaiting_approval",
                workersActive: hasActiveLiveWorkers(tl),
              });
            });
            endKernelTurnForRun(store, run, {
              state: mcpAwaitingApproval ? "waiting_approval" : "completed",
              replyMessageId: createdCardMessage?.id ?? placeholder.id,
            });
            emitTurnCompleteOnce(run, {
              threadId: params.threadId,
              bot: params.bot,
              finalText: "",
              botMessageId: createdCardMessage?.id ?? placeholder.id,
              aborted: false,
              taskLineId: run.taskLineId ?? null,
            });
            return;
          }

          // MCP did not dispatch — Server deterministically parses plan & enforces gate or dispatch!
          const parsedPlan = parseStructuredWorkflowPlan(output, planMode, cleanUserTitle, rawUserRequest);
          const explicitPlanTierId = normalizeRhythmModelTierToId(effectiveWorkflowSnapshot.modelTier);
          const workerBaselineTier = loadUserSettings(store).ai.workerDefaultTier ?? "T3";
          const tierId = resolveAdaptiveWorkerTier(workerBaselineTier, rawUserRequest, explicitPlanTierId);
          const tierResolution = resolveModelForTier(store, effectiveDomain, tierId);
          const defaultWorkerEngine: AiEngineId = tierResolution.slot?.engine ?? params.bot.engine;
          const defaultWorkerModel: string = tierResolution.slot?.model ?? params.bot.model;
          const isApprovalOn = effectiveWorkflowSnapshot.approvalMode === "on";
          const isSpecSplitOn =
            effectiveWorkflowSnapshot.specSplit === "on" || planMode === "self_claim";
          const shouldTriggerAsync =
            Boolean(resolvedCustomWorkerRunner || params.customRunner) ||
            (process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST);

          // same release rule as the MCP-dispatched branch above (`releaseLeadAfterTurnInDraft`)
          const releasePlanningTurnLead = () =>
            store.mutate("plan_turn_dispatched", (draft) => {
              const tl = run.taskLineId ? (draft.taskLines ?? []).find((t) => t.id === run.taskLineId) : undefined;
              releaseLeadAfterTurnInDraft(draft, params.bot.id, params.threadId, {
                hasOtherActiveRuns: hasOtherActiveRunsForBot,
                awaitingApproval: tl?.status === "waiting_user" || tl?.liveTaskCard?.phase === "awaiting_approval",
                workersActive: hasActiveLiveWorkers(tl),
              });
            });

          if (planMode === "parallel") {
            const resolvedWorkers = parsedPlan.workers.map((w) => {
              const workerDomain = detectPromptScoreboardDomain(w.task) || effectiveDomain;
              const perWorkerTierId = resolveAdaptiveWorkerTier(
                workerBaselineTier,
                `${w.role} ${w.task}`,
                explicitPlanTierId,
              );
              const perWorkerTier = !w.model
                ? resolveModelForTier(store, workerDomain, perWorkerTierId).slot
                : null;
              return {
                role: w.role,
                engine: w.engine ?? perWorkerTier?.engine ?? defaultWorkerEngine,
                model: w.model ?? perWorkerTier?.model ?? defaultWorkerModel,
                ...(effectiveEffort ? { effortLevel: effectiveEffort } : {}),
                task: w.task,
              };
            });
            spawnWorkers(store, {
              parentThreadId: params.threadId,
              fromBotId: params.bot.id,
              mode: "parallel",
              title: parsedPlan.title,
              specEnabled: isSpecSplitOn,
              approvalRequired: isApprovalOn,
              approved: !isApprovalOn,
              taskLineId: run.taskLineId ?? undefined,
              workers: resolvedWorkers,
              modelTier: effectiveWorkflowSnapshot.modelTier,
              domain: effectiveDomain,
              triggerAsync: shouldTriggerAsync,
              customWorkerRunner: resolvedCustomWorkerRunner,
              leadCustomRunner: params.customRunner,
            });
            releasePlanningTurnLead();
            endKernelTurnForRun(store, run, {
              state: isApprovalOn ? "waiting_approval" : "completed",
              replyMessageId: createdCardMessage?.id ?? placeholder.id,
            });
            emitTurnCompleteOnce(run, {
              threadId: params.threadId,
              bot: params.bot,
              finalText: "",
              botMessageId: createdCardMessage?.id ?? placeholder.id,
              aborted: false,
              taskLineId: run.taskLineId ?? null,
            });
            return;
          }

          if (planMode === "self_claim") {
            const poolWorkers = Array.from({ length: parsedPlan.workerCount }, (_, idx) => ({
              role: `Worker-${idx + 1}`,
              engine: defaultWorkerEngine,
              model: defaultWorkerModel,
              ...(effectiveEffort ? { effortLevel: effectiveEffort } : {}),
              task: "",
            }));
            spawnWorkers(store, {
              parentThreadId: params.threadId,
              fromBotId: params.bot.id,
              mode: "self_claim",
              title: parsedPlan.title,
              specEnabled: true,
              approvalRequired: isApprovalOn,
              approved: !isApprovalOn,
              taskLineId: run.taskLineId ?? undefined,
              workers: poolWorkers,
              claimTasks: parsedPlan.claimTasks,
              modelTier: effectiveWorkflowSnapshot.modelTier,
              domain: effectiveDomain,
              triggerAsync: shouldTriggerAsync,
              customWorkerRunner: resolvedCustomWorkerRunner,
              leadCustomRunner: params.customRunner,
            });
            releasePlanningTurnLead();
            endKernelTurnForRun(store, run, {
              state: isApprovalOn ? "waiting_approval" : "completed",
              replyMessageId: createdCardMessage?.id ?? placeholder.id,
            });
            emitTurnCompleteOnce(run, {
              threadId: params.threadId,
              bot: params.bot,
              finalText: "",
              botMessageId: createdCardMessage?.id ?? placeholder.id,
              aborted: false,
              taskLineId: run.taskLineId ?? null,
            });
            return;
          }

          // Solo with approvalMode === "on": FORCE awaiting_approval & STOP (zero bypass!)
          store.mutate("solo_plan_awaiting_approval", (draft, helpers) => {
            const existingMsgs = draft.messagesByThread[params.threadId];
            if (existingMsgs) {
              const ph = existingMsgs.find((m) => m.id === placeholder.id);
              if (ph && isEmptyFinalizedBotMessage(ph)) {
                draft.messagesByThread[params.threadId] = existingMsgs.filter((m) => m.id !== placeholder.id);
              }
            }
            const tl = run.taskLineId
              ? (draft.taskLines ?? []).find((t) => t.id === run.taskLineId)
              : undefined;
            if (tl) {
              const cardSteps = parsedPlan.steps.map((st) => ({
                id: makeId("st"),
                title: st.title,
                prompt: st.prompt,
                status: "pending" as const,
              }));
              tl.title = parsedPlan.title;
              tl.status = "waiting_user";
              tl.steps = cardSteps.map((s) => ({
                id: s.id,
                title: s.title,
                status: "pending" as const,
                assigneeName: params.bot.name,
              }));
              tl.updatedAt = finishedAt;
              const liveCard: LiveTaskCardPayload = {
                taskLineId: tl.id,
                mode: "solo",
                specEnabled: isSpecSplitOn,
                approvalRequired: true,
                phase: "awaiting_approval",
                leadBotId: params.bot.id,
                title: parsedPlan.title,
                startedAt: tl.createdAt ?? startedAt,
                updatedAt: finishedAt,
                steps: cardSteps,
              };
              tl.liveTaskCard = structuredClone(liveCard);
              const threadMsgs = (draft.messagesByThread[params.threadId] ??= []);
              const existingCard = threadMsgs.find(
                (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === tl.id,
              );
              if (existingCard) {
                existingCard.text = liveCard.title;
                existingCard.liveTaskCard = structuredClone(liveCard);
                createdCardMessage = existingCard;
              } else {
                const newCard: Message = {
                  id: makeId("msg"),
                  threadId: params.threadId,
                  role: "bot",
                  senderBotId: params.bot.id,
                  senderName: params.bot.name,
                  kind: "task_card",
                  text: liveCard.title,
                  liveTaskCard: structuredClone(liveCard),
                  createdAt: startedAt,
                };
                threadMsgs.push(newCard);
                helpers.emitMessage(newCard);
                createdCardMessage = newCard;
              }
              upsertTaskNeedsYouInDraft(draft, {
                taskLineId: tl.id,
                kind: "approval",
                threadId: params.threadId,
                botId: params.bot.id,
                botName: params.bot.name,
                title: liveCard.title,
                createdAt: finishedAt,
              });
            }
            const b = draft.bots.find((item) => item.id === params.bot.id);
            if (b) {
              b.busy = false;
              b.turnPhase = "waiting_approval";
              b.activeThreadId = params.threadId;
              b.activeSurface = null;
              b.currentActivity = "等你拍板";
            }
          });
          pushP2pPhase("waiting_approval", "等你拍板", { busy: false, force: true });
          if (createdCardMessage) {
            scheduleP2pTaskCardPush(store, params.threadId, createdCardMessage, true);
          }
          void notifyPairedMobiles(
            {
              kind: "approval",
              threadId: params.threadId,
              title: "任务待审批",
              body: parsedPlan.title,
            },
            { baseDir: store.dataDir },
          ).catch(() => {});
          endKernelTurnForRun(store, run, {
            state: "waiting_approval",
            replyMessageId: createdCardMessage?.id ?? placeholder.id,
          });
          emitTurnCompleteOnce(run, {
            threadId: params.threadId,
            bot: params.bot,
            finalText: "",
            botMessageId: createdCardMessage?.id ?? placeholder.id,
            aborted: false,
            taskLineId: run.taskLineId ?? null,
          });
          return;
        }

        // Standard completion OR Final Delivery Turn completion
        const rawFinalForSilentCheck = (
          finalOutput ||
          streamed ||
          preToolNarrationSegments.join("\n\n")
        ).trim();
        const silentSuppressed =
          allowSilentSuppression &&
          run.toolCalls.length === 0 &&
          !isFailure &&
          !run.controller.signal.aborted &&
          isSilentSuppressedOutput(rawFinalForSilentCheck);
        let resolvedText = silentSuppressed ? "" : output;
        let emittedDeliveryMessage = false;
        let completedTaskCardForP2p: Message | null = null;

        store.mutate(isFailure ? "ai_run_failed" : "ai_run_completed", (snap, helpers) => {
          const existingMsgPre = (snap.messagesByThread[params.threadId] ?? []).find(
            (m) => m.id === placeholder.id,
          );
          const linkedInteractiveTl = (snap.taskLines ?? []).find(
            (tl) =>
              tl.threadId === params.threadId &&
              (tl.cardMessageId === placeholder.id ||
                (existingMsgPre?.liveTaskCard?.taskLineId &&
                  tl.id === existingMsgPre.liveTaskCard.taskLineId)) &&
              isPreservedInteractiveCardPhase(tl.liveTaskCard?.phase),
          );
          const hasAttachedInteractiveCard = Boolean(
            isPreservedInteractiveCardPhase(existingMsgPre?.liveTaskCard?.phase) ||
              linkedInteractiveTl,
          );

          let ownTl = run.taskLineId
            ? (snap.taskLines ?? []).find((t) => t.id === run.taskLineId)
            : undefined;
          let ownHasActiveWorkers = params.isWorkflowDeliveryTurn ? false : hasActiveLiveWorkers(ownTl);

          // If `proposeWorkflow` (or an approval gate) attached a separate `proposed` / `awaiting_approval`
          // workflow card during this turn, clean up the unused auto-created solo `ownTl` so it never
          // clobbers the proposed card or leaves an empty duplicate taskLine behind.
          if (
            hasAttachedInteractiveCard &&
            ownTl &&
            (!linkedInteractiveTl || ownTl.id !== linkedInteractiveTl.id) &&
            ownTl.id !== existingMsgPre?.liveTaskCard?.taskLineId &&
            !isPreservedInteractiveCardPhase(ownTl.liveTaskCard?.phase) &&
            !ownHasActiveWorkers &&
            (!Array.isArray(ownTl.subagents) || ownTl.subagents.length === 0)
          ) {
            const abandonedTlId = ownTl.id;
            removeTaskNeedsYouInDraft(snap, abandonedTlId);
            snap.taskLines = (snap.taskLines ?? []).filter((t) => t.id !== abandonedTlId);
            const tMsgs = snap.messagesByThread[params.threadId];
            if (tMsgs) {
              snap.messagesByThread[params.threadId] = tMsgs.filter(
                (m) => !(m.kind === "task_card" && m.liveTaskCard?.taskLineId === abandonedTlId),
              );
            }
            run.taskLineId = linkedInteractiveTl?.id ?? existingMsgPre?.liveTaskCard?.taskLineId ?? null;
            ownTl = linkedInteractiveTl;
            ownHasActiveWorkers = false;
          }

          const ownAwaitingApproval = Boolean(
            ownTl &&
              (ownTl.status === "waiting_user" ||
                isPreservedInteractiveCardPhase(ownTl.liveTaskCard?.phase)),
          );
          const hasOtherActiveDispatchedCard = (snap.taskLines ?? []).some(
            (tl) =>
              tl.id !== run.taskLineId &&
              tl.threadId === params.threadId &&
              tl.leadBotId === params.bot.id &&
              tl.status === "running" &&
              hasActiveLiveWorkers(tl),
          );
          // workers keep running in the background; they never keep the lead busy (same rule as the dispatch branches)
          releaseLeadAfterTurnInDraft(snap, params.bot.id, params.threadId, {
            hasOtherActiveRuns: hasOtherActiveRunsForBot,
            awaitingApproval: Boolean(
              ownTl && (ownTl.status === "waiting_user" && ownTl.liveTaskCard?.phase !== "proposed" || ownTl.liveTaskCard?.phase === "awaiting_approval"),
            ),
            workersActive: ownHasActiveWorkers || hasOtherActiveDispatchedCard,
          });

          const hasRealSyncedSteps = Boolean(
            ownTl &&
              ((Array.isArray(ownTl.subagents) && ownTl.subagents.length > 0) ||
                ownTl.steps.some(
                  (s) =>
                    s.id.startsWith("sync_step_") ||
                    s.id.startsWith("sync_task_") ||
                    s.id.startsWith("subagent_"),
                )),
          );
          if (ownTl && !ownAwaitingApproval && !ownHasActiveWorkers) {
            if (!ownTl.liveTaskCard && hasRealSyncedSteps) {
              ownTl.liveTaskCard = {
                taskLineId: ownTl.id,
                mode: "solo",
                specEnabled: false,
                approvalRequired: false,
                phase: "completed",
                leadBotId: ownTl.leadBotId || params.bot.id,
                title: ownTl.title,
                startedAt: ownTl.createdAt ?? startedAt,
                updatedAt: finishedAt,
                toolCallCount: run.toolCalls.length,
                steps: [],
                workers: [],
              };
            }
            if (ownTl.liveTaskCard && hasRealSyncedSteps) {
              if (!ownTl.liveTaskCard.steps || ownTl.liveTaskCard.steps.length === 0) {
                mirrorStepsToLiveTaskCardInDraft(snap, params.threadId, ownTl, finishedAt);
              } else if (Array.isArray(ownTl.subagents) && ownTl.subagents.length > 0 && (!ownTl.liveTaskCard.workers || ownTl.liveTaskCard.workers.length === 0)) {
                mirrorStepsToLiveTaskCardInDraft(snap, params.threadId, ownTl, finishedAt);
              }
            }
          }

          if (ownTl?.liveTaskCard && !ownAwaitingApproval && !ownHasActiveWorkers) {
            removeTaskNeedsYouInDraft(snap, ownTl.id);
            ownTl.liveTaskCard.phase = "completed";
            ownTl.liveTaskCard.toolCallCount = run.toolCalls.length;
            ownTl.liveTaskCard.updatedAt = finishedAt;
            if (params.blindResult) {
              ownTl.liveTaskCard.blindResult = structuredClone(params.blindResult);
              if (!params.blindResult.winnerWorkerId && !isFailure) {
                upsertTaskNeedsYouInDraft(snap, {
                  taskLineId: ownTl.id,
                  kind: "blind_pick",
                  threadId: params.threadId,
                  botId: params.bot.id,
                  botName: params.bot.name,
                  title: ownTl.liveTaskCard.title || ownTl.title,
                  createdAt: finishedAt,
                });
              }
            }
            if (ownTl.liveTaskCard.steps) {
              for (const st of ownTl.liveTaskCard.steps) {
                if (st.status === "running" || st.status === "pending") {
                  st.status = isFailure ? "blocked" : "done";
                  st.completedAt = st.completedAt ?? finishedAt;
                }
              }
            }
            if (ownTl.liveTaskCard.workers) {
              for (const w of ownTl.liveTaskCard.workers) {
                if (w.status === "running" || w.status === "pending") {
                  w.status = isFailure ? "failed" : "done";
                  w.completedAt = w.completedAt ?? finishedAt;
                }
              }
            }
            // Capture completed task_card snapshot for P2P peers before removing transient local card
            const msgs = snap.messagesByThread[params.threadId];
            if (msgs) {
              const cardMsg = msgs.find(
                (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === ownTl.id,
              );
              if (cardMsg) {
                cardMsg.liveTaskCard = structuredClone(ownTl.liveTaskCard);
                completedTaskCardForP2p = structuredClone(cardMsg);
              }
              snap.messagesByThread[params.threadId] = msgs.filter(
                (m) => !(m.kind === "task_card" && m.liveTaskCard?.taskLineId === ownTl.id),
              );
            }
          }

          const stripLeadingNarration = (text: string): string => {
            if (run.toolCalls.length === 0 || preToolNarrationSegments.length === 0 || !text.trim()) {
              return text;
            }
            let cleaned = text;
            for (const seg of preToolNarrationSegments) {
              const tSeg = seg.trim();
              if (tSeg.length >= 4 && cleaned.trimStart().startsWith(tSeg)) {
                const after = cleaned.trimStart().slice(tSeg.length).trimStart();
                if (after.length > 0) {
                  cleaned = after;
                }
              }
            }
            return cleaned;
          };

          const cleanOutput = stripLeadingNarration(
            deduplicateRepeatedBotReply(
              dedupeRepeatedFinalText(
                output || preToolNarrationSegments.join("\n\n").trim(),
              ),
            ),
          );
          const preserveNarrationSegments =
            run.toolCalls.length > 0 && preToolNarrationSegments.length > 0
              ? preToolNarrationSegments.map((s) => s.trim()).filter(Boolean)
              : [];
          const finalizedLiveCardForMsg =
            !hasAttachedInteractiveCard && ownTl?.liveTaskCard && !ownAwaitingApproval && !ownHasActiveWorkers
              ? structuredClone(ownTl.liveTaskCard)
              : null;
          const existingMsg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
          if (silentSuppressed && !hasAttachedInteractiveCard) {
            const list = snap.messagesByThread[params.threadId];
            if (list) {
              const idx = list.findIndex((m) => m.id === placeholder.id);
              if (idx >= 0) {
                list.splice(idx, 1);
              }
            }
            const thread = snap.threads.find((t) => t.id === params.threadId);
            if (thread) {
              const remaining = snap.messagesByThread[params.threadId] ?? [];
              const lastMsg = remaining[remaining.length - 1];
              if (lastMsg) {
                thread.lastMessagePreview = (lastMsg.text || "").slice(0, 120);
                thread.lastMessageAt = lastMsg.createdAt;
              } else {
                thread.lastMessagePreview = "";
              }
            }
            resolvedText = "";
            emittedDeliveryMessage = false;
          } else if (existingMsg) {
            markRunningToolCallsDone(run.toolCalls);
            attachToolCallsSnapshot(existingMsg, run.toolCalls);
            attachDocRefsSnapshot(existingMsg, run.docRefs);
            if (preserveNarrationSegments.length > 0) {
              (existingMsg as MessageWithToolCalls).narrationSegments = preserveNarrationSegments;
            }
            const keepProposedFallbackText =
              hasAttachedInteractiveCard &&
              !finalOutput &&
              preToolNarrationSegments.length === 0 &&
              !isFailure &&
              Boolean(existingMsg.text.trim());
            if (!keepProposedFallbackText && (cleanOutput || !existingMsg.text.trim() || finalOutput)) {
              existingMsg.text = cleanOutput;
            }
            const toolDoneFallback =
              run.toolCalls.length > 0
                ? `已完成处理（共执行 ${run.toolCalls.length} 项操作）`
                : "";
            resolvedText = stripLeadingNarration(
              deduplicateRepeatedBotReply(
                dedupeRepeatedFinalText(
                  existingMsg.text || preToolNarrationSegments.join("\n\n").trim() || fallbackText || toolDoneFallback,
                ),
              ),
            );
            existingMsg.text = resolvedText;
            (existingMsg as Message & { streaming?: boolean }).streaming = false;
            if (
              !isPreservedInteractiveCardPhase(existingMsg.liveTaskCard?.phase) &&
              linkedInteractiveTl?.liveTaskCard
            ) {
              existingMsg.liveTaskCard = structuredClone(linkedInteractiveTl.liveTaskCard);
            } else if (finalizedLiveCardForMsg && !hasAttachedInteractiveCard) {
              existingMsg.liveTaskCard = structuredClone(finalizedLiveCardForMsg);
              if (ownTl) ownTl.cardMessageId = existingMsg.id;
            }
            finalizeMessageLiveTaskCard(existingMsg, "completed", finishedAt);
            autoAttachBotFileLinks(store, existingMsg);
            if (isEmptyFinalizedBotMessage(existingMsg)) {
              const list = snap.messagesByThread[params.threadId];
              if (list) {
                snap.messagesByThread[params.threadId] = list.filter((m) => m.id !== existingMsg.id);
              }
            } else {
              if (params.blindResult) {
                existingMsg.blindResult = structuredClone(params.blindResult);
              }
              if (turnUsage) {
                (existingMsg as MessageWithToolCalls).usage = { ...turnUsage };
              }
              const runReviews = (snap.reviewDiffs ?? [])
                .filter((r) => r.threadId === params.threadId && r.botId === params.bot.id && r.createdAt >= startedAt - 1000)
                .map((r) => r.id);
              if (runReviews.length > 0) {
                existingMsg.reviewDiffIds = Array.from(new Set([...(existingMsg.reviewDiffIds ?? []), ...runReviews]));
              }
              if (
                run.docRefs.length > 0 ||
                existingMsg.liveTaskCard ||
                preserveNarrationSegments.length > 0
              ) {
                helpers.emitMessage(existingMsg);
              }
              emittedDeliveryMessage = true;
            }
          } else if (!ownAwaitingApproval && !ownHasActiveWorkers) {
            // Live Task Card was suppressing the bottom placeholder (or placeholder was missing): emit Lead's ONE clean final delivery message!
            markRunningToolCallsDone(run.toolCalls);
            const toolDoneFallback =
              run.toolCalls.length > 0
                ? `已完成处理（共执行 ${run.toolCalls.length} 项操作）`
                : "";
            resolvedText = cleanOutput || fallbackText || toolDoneFallback;
            const deliveryMsg: MessageWithToolCalls = {
              ...placeholder,
              text: resolvedText,
              ...(preserveNarrationSegments.length > 0 ? { narrationSegments: preserveNarrationSegments } : {}),
              ...(finalizedLiveCardForMsg ? { liveTaskCard: structuredClone(finalizedLiveCardForMsg) } : {}),
              ...(params.blindResult ? { blindResult: structuredClone(params.blindResult) } : {}),
              ...(turnUsage ? { usage: { ...turnUsage } } : {}),
              createdAt: finishedAt,
            };
            if (finalizedLiveCardForMsg && ownTl) {
              ownTl.cardMessageId = deliveryMsg.id;
            }
            (deliveryMsg as Message & { streaming?: boolean }).streaming = false;
            finalizeMessageLiveTaskCard(deliveryMsg, "completed", finishedAt);
            autoAttachBotFileLinks(store, deliveryMsg);
            if (!isEmptyFinalizedBotMessage(deliveryMsg)) {
              markRunningToolCallsDone(run.toolCalls);
              attachToolCallsSnapshot(deliveryMsg, run.toolCalls);
              attachDocRefsSnapshot(deliveryMsg, run.docRefs);
              const runReviews = (snap.reviewDiffs ?? [])
                .filter((r) => r.threadId === params.threadId && r.botId === params.bot.id && r.createdAt >= startedAt - 1000)
                .map((r) => r.id);
              if (runReviews.length > 0) {
                deliveryMsg.reviewDiffIds = runReviews;
              }
              (snap.messagesByThread[params.threadId] ??= []).push(deliveryMsg);
              helpers.emitMessage(deliveryMsg);
              emittedDeliveryMessage = true;
            }
          }

          const thread = snap.threads.find((t) => t.id === params.threadId);
          if (thread && emittedDeliveryMessage) {
            thread.lastMessagePreview = resolvedText.slice(0, 120);
            thread.lastMessageAt = finishedAt;
            thread.unreadCount = (thread.unreadCount || 0) + 1;
          }

          if (!ownAwaitingApproval && !ownHasActiveWorkers && !hasAttachedInteractiveCard) {
            updateTaskLineOnCompletion(
              snap,
              run.taskLineId,
              run.taskStepId,
              params.bot.id,
              isFailure ? "failed" : "done",
              finishedAt,
            );
            if (run.taskLineId && emittedDeliveryMessage) {
              const settledLinked = settleLinkedLiveTaskCardMessagesInDraft(
                snap,
                params.threadId,
                run.taskLineId,
                "completed",
                finishedAt,
                helpers.emitMessage,
              );
              if (!completedTaskCardForP2p && settledLinked.length > 0) {
                completedTaskCardForP2p = structuredClone(settledLinked[0]!);
              }
            }
          }
          if (!isFailure) {
            const modelEntry =
              snap.models.find((m) => m.engine === params.bot.engine && m.model === params.bot.model) ??
              snap.models.find((m) => m.engine === params.bot.engine);
            if (modelEntry) {
              const prevCount = modelEntry.localTasksCount;
              modelEntry.localTasksCount = prevCount + 1;
              modelEntry.avgDurationSec = Number(((modelEntry.avgDurationSec * prevCount + elapsedSec) / (prevCount + 1)).toFixed(2));
            }
          }
        });

        if (completedTaskCardForP2p) {
          scheduleP2pTaskCardPush(store, params.threadId, completedTaskCardForP2p, true);
        }

        const postBot = store.getSnapshotReadOnly().bots.find((b) => b.id === params.bot.id);
        const terminalPhase: BotTurnPhase = postBot?.turnPhase ?? "idle";
        endKernelTurnForRun(store, run, {
          state:
            run.aborted || run.controller.signal.aborted
              ? "cancelled"
              : isFailure
                ? "failed"
                : terminalPhase === "waiting_approval"
                  ? "waiting_approval"
                  : "completed",
          ...(isFailure ? { error: runErr ?? (timedOut ? "timeout" : "unknown") } : {}),
          replyMessageId: emittedDeliveryMessage ? placeholder.id : null,
        });
        const terminalError =
          isFailure && runErr
            ? (runErr instanceof Error ? runErr.message : String(runErr)).slice(0, 240)
            : isFailure
              ? "执行失败，请稍后重试"
              : null;
        pushP2pPhase(terminalPhase, postBot?.currentActivity ?? null, {
          busy: Boolean(postBot?.busy),
          ...(terminalError ? { errorText: terminalError } : {}),
          force: true,
        });
        appendBotDebugLog(
          params.bot.id,
          run.controller.signal.aborted
            ? `[turn:aborted] elapsed=${elapsedSec.toFixed(1)}s`
            : isFailure
              ? `[turn:error] elapsed=${elapsedSec.toFixed(1)}s ${terminalError ?? "failed"}`
              : silentSuppressed
                ? `[turn:silent_suppressed] elapsed=${elapsedSec.toFixed(1)}s`
                : `[turn:done] elapsed=${elapsedSec.toFixed(1)}s phase=${terminalPhase}`,
        );

        if (emittedDeliveryMessage) {
          if (!isFailure && !run.controller.signal.aborted && !params.isGroup && !isFrontSession && !isSystemAutomatedTurn) {
            lastCompletedDmTurnByKey.set(dmBurstKey, {
              completedAt: finishedAt,
              seenUserMsgIds: seenDmUserMsgIds,
              latestSeenUserCreatedAt: latestSeenDmUserCreatedAt,
              botMessageId: placeholder.id,
            });
          }
          store.broadcast({
            type: "stream_done",
            threadId: params.threadId,
            messageId: placeholder.id,
            botId: params.bot.id,
            text: resolvedText,
            at: finishedAt,
          });
          if (!isFailure && !run.controller.signal.aborted) {
            const snapNow = store.getSnapshotReadOnly();
            const pushKind = classifyMessagePushKind(resolvedText, snapNow.me.name);
            if (!shouldSkipMutedGroupNotification(snapNow, params.threadId, resolvedText, pushKind)) {
              const pushThread = snapNow.threads.find((t) => t.id === params.threadId);
              const cleanPreview = resolvedText.replace(/\s+/g, " ").trim().slice(0, 90) || "回复已完成";
              const pushTitle =
                pushThread?.kind === "group" && pushThread.title
                  ? pushThread.title
                  : params.bot.name || "3pace";
              const pushBody =
                pushThread?.kind === "group" ? `${params.bot.name}：${cleanPreview}` : cleanPreview;
              void notifyPairedMobiles(
                { kind: pushKind, threadId: params.threadId, title: pushTitle, body: pushBody },
                { baseDir: store.dataDir },
              ).catch(() => {});
            }
          }
        }
        emitTurnCompleteOnce(run, {
          threadId: params.threadId,
          bot: params.bot,
          finalText: emittedDeliveryMessage ? resolvedText : "",
          botMessageId: placeholder.id,
          aborted: run.controller.signal.aborted || isFailure,
          taskLineId: run.taskLineId ?? null,
        });

        // Automatic non-destructive 75% context window watermark compaction (Claude Code style)
        const finalTurnUsage = turnUsage as LlmTokenUsage | null;
        if (!isFailure && !run.controller.signal.aborted && sessionRole !== "front" && finalTurnUsage) {
          const effectiveInputTokens =
            finalTurnUsage.cacheReadTokens + finalTurnUsage.cacheCreationTokens > finalTurnUsage.inputTokens
              ? finalTurnUsage.inputTokens + finalTurnUsage.cacheReadTokens + finalTurnUsage.cacheCreationTokens
              : finalTurnUsage.inputTokens;
          if (shouldAutoCompactContext(effectiveInputTokens, params.bot.model, params.bot.engine)) {
            const threadMsgsNow = store.getSnapshotReadOnly().messagesByThread[params.threadId] ?? [];
            if (threadMsgsNow.length > 6) {
              appendBotDebugLog(
                params.bot.id,
                `[auto-compact] inputTokens=${effectiveInputTokens} >= 75% watermark (${getModelContextWindowTokens(params.bot.model, params.bot.engine)}) -> compacting ${params.threadId}`,
              );
              queueMicrotask(() => {
                try {
                  clearOrCompactThread(store, params.threadId, "compact");
                } catch {
                  // Never throw from background auto-compaction
                }
              });
            }
          }
        }
      }
      } finally {
        endKernelTurnForRun(store, run, {
          state:
            run.aborted || run.controller.signal.aborted
              ? "cancelled"
              : runErr || timedOut
                ? "failed"
                : "completed",
          ...(runErr ? { error: runErr } : {}),
          replyMessageId: placeholder.id,
        });
      }
    }
  })();

  return suppressVisiblePlaceholder && createdCardMessage ? createdCardMessage : placeholder;
  } catch (setupErr) {
    setupClearThinkingHeartbeat?.();
    setupClearP2pKeepalive?.();
    setupClearWatchdogs?.();
    setupClearPendingStatus?.();
    setupOffStoreClose?.();
    if (activeRuns.get(runKey) === run) activeRuns.delete(runKey);
    endKernelTurnForRun(store, run, { state: "failed", error: setupErr });
    const hasOtherActiveWorkerRunsForBot = Array.from(activeRuns.values()).some(
      (r) => r.botId === params.bot.id && r.sessionRole !== "front",
    );
    if (!isFrontSession && !hasOtherActiveWorkerRunsForBot) {
      activeBotTurnMeta.delete(params.bot.id);
      if (!store.isClosed) {
        try {
          store.patchBotEntityFast(
            params.bot.id,
            (b) => {
              b.busy = false;
              b.turnPhase = "idle";
              b.activeThreadId = null;
              b.currentActivity = null;
            },
            { reason: "ai_run_setup_failed" },
          );
        } catch {
          // Ignore if bot no longer exists or store closed
        }
      }
    }
    throw setupErr;
  }
}

export {
  type ModelLabArenaCandidate,
  type ModelLabArenaInput,
  type ModelLabArenaResultItem,
  type ModelLabCandidateInput,
  type ModelLabJudgeResult,
  type ModelLabJudgeScoreItem,
  parseBlindJudgeScores,
  runModelLabArena,
} from "./model-lab-arena.ts";

const AUTO_ATTACH_BOT_MEDIA_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".pdf",
  ".html",
  ".htm",
]);
const AUTO_ATTACH_BOT_MEDIA_MAX_BYTES = 10 * 1024 * 1024;
const AUTO_ATTACH_BOT_MEDIA_MAX_COUNT = 4;

export function autoAttachBotFileLinks(store: ThreePaceStore, msg: Message): void {
  const text = msg.text || "";
  if (!text.includes("file://")) return;

  const existing = Array.isArray(msg.attachments) ? msg.attachments : [];
  const seenPaths = new Set<string>();
  const seenNameSize = new Set<string>();
  for (const att of existing) {
    if (att.localPath) {
      seenPaths.add(path.resolve(att.localPath));
    }
    if (att.name && typeof att.sizeBytes === "number") {
      seenNameSize.add(`${att.name}:${att.sizeBytes}`);
    }
  }

  const fileLinkRegex = /file:\/\/(\/[^\s)"'<>\]`]+)/gi;
  let added = 0;
  let match: RegExpExecArray | null;
  while ((match = fileLinkRegex.exec(text)) !== null && added < AUTO_ATTACH_BOT_MEDIA_MAX_COUNT) {
    let rawPath = (match[1] ?? "").replace(/[.,;:!?]+$/, "");
    if (!rawPath) continue;
    try {
      rawPath = decodeURIComponent(rawPath);
    } catch {
      // keep raw path if percent-decoding fails
    }
    const resolved = path.resolve(rawPath);
    if (seenPaths.has(resolved)) continue;

    const ext = path.extname(resolved).toLowerCase();
    if (!AUTO_ATTACH_BOT_MEDIA_EXTS.has(ext)) continue;

    try {
      if (!fs.existsSync(resolved)) continue;
      const stat = fs.statSync(resolved);
      if (!stat.isFile() || stat.size <= 0 || stat.size > AUTO_ATTACH_BOT_MEDIA_MAX_BYTES) continue;

      const baseName = path.basename(resolved);
      const nameSizeKey = `${baseName}:${stat.size}`;
      if (seenNameSize.has(nameSizeKey)) continue;

      const saved = saveUploadedAttachment(store, {
        name: baseName,
        sourcePath: resolved,
      });
      if (!msg.attachments) msg.attachments = [];
      msg.attachments.push(saved.attachment);
      seenPaths.add(resolved);
      seenNameSize.add(nameSizeKey);
      added += 1;
    } catch {
      // Ignore transient filesystem errors so bot reply finalization never fails
    }
  }
}

export function stopAllAiRuns(): void {
  for (const [, run] of activeRuns) {
    terminateRunGracefully(run);
    endKernelTurnForRun(run.kernelStore, run, { state: "cancelled", replyMessageId: run.messageId });
  }
  activeRuns.clear();
  activeBotTurnMeta.clear();
}
